// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const TIMEOUT_MS = 30_000;
const operations = new Set(["status", "install", "uninstall"]);
const operation = process.argv[2] || "status";
if (!operations.has(operation)) {
  throw new Error("Operation must be status, install, or uninstall.");
}

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDirectory, "..");
const executable = path.resolve(
  process.argv[3] ||
    (process.platform === "win32"
      ? path.join(repoRoot, "build", "Release", "chrome_control_mcp.exe")
      : path.join(repoRoot, "build", "chrome_control_mcp")),
);

const child = spawn(executable, [], {
  env: { ...process.env },
  stdio: ["pipe", "pipe", "pipe"],
  windowsHide: true,
});
let stderr = "";
let response;
let parseError = null;
child.stderr.setEncoding("utf8");
child.stderr.on("data", (chunk) => {
  stderr += chunk;
});
child.stdin.on("error", (error) => {
  if (error.code !== "EPIPE") {
    parseError = error;
  }
});
const lines = readline.createInterface({ input: child.stdout });
lines.once("line", (line) => {
  try {
    response = JSON.parse(line);
  } catch (error) {
    parseError = error;
  }
});

child.stdin.end(
  `${JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: `browser_extension_${operation}`, arguments: {} },
  })}\n`,
);

const exitCode = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => {
    child.kill();
    reject(new Error(`MCP server timed out after ${TIMEOUT_MS} ms`));
  }, TIMEOUT_MS);
  child.once("error", (error) => {
    clearTimeout(timer);
    reject(error);
  });
  child.once("close", (code) => {
    clearTimeout(timer);
    resolve(code);
  });
});
lines.close();

if (parseError) {
  throw new Error(
    `Failed to communicate with MCP server (${parseError.message}): ${stderr}`,
    { cause: parseError },
  );
}
assert.equal(exitCode, 0, `MCP server failed: ${stderr}`);
assert.ok(response, "MCP server returned no response");
if (response.error) {
  throw new Error(response.error.message);
}
if (response.result.isError) {
  throw new Error(response.result.content[0].text);
}
console.log(
  JSON.stringify(JSON.parse(response.result.content[0].text), null, 2),
);
