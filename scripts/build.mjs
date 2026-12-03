// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDirectory, "..");
const args = new Set(process.argv.slice(2));
const VALID_CONFIGS = new Set(["Debug", "Release", "RelWithDebInfo"]);
function flagValue(prefix) {
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : undefined;
}
const configuration = flagValue("--configuration=") || "Release";
if (!VALID_CONFIGS.has(configuration)) {
  throw new Error(
    `Invalid --configuration=${configuration}; expected one of ${[...VALID_CONFIGS].join(", ")}`,
  );
}
const buildDirectory = path.resolve(
  repoRoot,
  flagValue("--build-dir=") || "build",
);

const spawnOptions = {
  cwd: repoRoot,
  env: process.env,
  stdio: "inherit",
  windowsHide: true,
};

function requireSuccess(result) {
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

const configureArgs = [
  "-S",
  repoRoot,
  "-B",
  buildDirectory,
  "-DBUILD_TESTING=ON",
];
if (process.platform === "win32") {
  configureArgs.push("-A", "x64");
} else {
  configureArgs.push(`-DCMAKE_BUILD_TYPE=${configuration}`);
}

requireSuccess(spawnSync("cmake", configureArgs, spawnOptions));
requireSuccess(
  spawnSync(
    "cmake",
    ["--build", buildDirectory, "--config", configuration, "--parallel"],
    spawnOptions,
  ),
);
if (!args.has("--skip-tests")) {
  requireSuccess(
    spawnSync(
      "ctest",
      [
        "--test-dir",
        buildDirectory,
        "-C",
        configuration,
        "--output-on-failure",
      ],
      spawnOptions,
    ),
  );
}

const executable =
  process.platform === "win32"
    ? path.join(buildDirectory, configuration, "chrome_control_mcp.exe")
    : path.join(buildDirectory, "chrome_control_mcp");
console.log(`MCP server: ${executable}`);
