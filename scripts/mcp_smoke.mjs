// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const TIMEOUT_MS = 30_000;
const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDirectory, "..");
const readOnly = process.argv.includes("--read-only");
const positional = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
const executable = path.resolve(
  positional ||
    (process.platform === "win32"
      ? path.join(repoRoot, "build", "Release", "chrome_control_mcp.exe")
      : path.join(repoRoot, "build", "chrome_control_mcp")),
);

const child = spawn(executable, [], {
  env: {
    ...process.env,
    CHROME_CONTROL_MCP_REDACT_SENSITIVE_OUTPUT: "true",
    ...(readOnly ? { CHROME_CONTROL_MCP_SECURITY_PROFILE: "read_only" } : {}),
  },
  stdio: ["pipe", "pipe", "pipe"],
  windowsHide: true,
});
let stderr = "";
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

const responses = [];
const lines = readline.createInterface({ input: child.stdout });
let onFirstResponse = null;
const firstResponse = new Promise((resolve) => {
  onFirstResponse = resolve;
});
lines.on("line", (line) => {
  try {
    responses.push(JSON.parse(line));
    if (onFirstResponse) {
      const wake = onFirstResponse;
      onFirstResponse = null;
      wake();
    }
  } catch (error) {
    parseError ??= error;
  }
});

const requests = [
  {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "chrome-control-mcp-smoke", version: "1" },
    },
  },
  { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
  {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "browser_extension_status", arguments: {} },
  },
];
// Verify interactive stdio framing: initialize must be answered while stdin is still open
// (guards against buffered reads such as fread() that block until EOF).
child.stdin.write(`${JSON.stringify(requests[0])}\n`);
await Promise.race([
  firstResponse,
  new Promise((_, reject) => {
    setTimeout(
      () =>
        reject(
          new Error(
            "MCP server did not answer initialize while stdin stayed open",
          ),
        ),
      10_000,
    ).unref();
  }),
]);
for (const request of requests.slice(1)) {
  child.stdin.write(`${JSON.stringify(request)}\n`);
}
child.stdin.end();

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
    `Failed to parse MCP server output (${parseError.message}): ${stderr}`,
    { cause: parseError },
  );
}
assert.equal(exitCode, 0, `MCP server failed: ${stderr}`);
assert.equal(responses.length, 3, "Expected three MCP responses");

const initialize = responses.find(({ id }) => id === 1);
assert.equal(initialize.result.serverInfo.name, "chrome-control-mcp");
assert.equal(initialize.result.protocolVersion, "2025-06-18");
const catalog = responses.find(({ id }) => id === 2);
// Pinned like the catalog tests, and for the same reason: a build that shipped a different set
// of tools than the one that was reviewed is exactly what this check is here to stop. These two
// numbers move with tests/test_browser_mcp_server.cpp, which asserts the same thing against the
// library rather than against a packaged binary.
assert.equal(catalog.result.tools.length, readOnly ? 16 : 56);
for (const tool of catalog.result.tools) {
  assert.equal(typeof tool.annotations?.title, "string", tool.name);
  assert.equal(typeof tool.annotations?.readOnlyHint, "boolean", tool.name);
  assert.equal(typeof tool.annotations?.destructiveHint, "boolean", tool.name);
  assert.equal(typeof tool.annotations?.idempotentHint, "boolean", tool.name);
  assert.equal(typeof tool.annotations?.openWorldHint, "boolean", tool.name);
}
const statusResponse = responses.find(({ id }) => id === 3);
assert.equal(statusResponse.result.isError, false);
const status = JSON.parse(statusResponse.result.content[0].text);
assert.equal(status.extension_id, "iojehhmnaigcejfcpmilpclmeljhlkaa");
assert.equal(status.extension_present, true);

console.log(
  JSON.stringify(
    {
      server: initialize.result.serverInfo.name,
      protocol: initialize.result.protocolVersion,
      security_profile: readOnly ? "read_only" : "full",
      tool_count: catalog.result.tools.length,
      extension_state: status.state,
      extension_present: status.extension_present,
    },
    null,
    2,
  ),
);
