// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { promisify } from "node:util";
import * as vscode from "vscode";

const execFileAsync = promisify(execFile);

const PROVIDER_ID = "chrome-control-mcp";
const SERVER_LABEL = "Chrome Control MCP";

/** What `chrome_control_mcp --install` prints on its single output line. */
interface InstallReport {
  ok: boolean;
  error?: string;
  note?: string;
  version?: string;
  command?: string;
  extension_path?: string;
  native_host?: string;
}

function parseInstallReport(raw: unknown): InstallReport | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "ok" in parsed &&
      typeof (parsed as { ok: unknown }).ok === "boolean"
    ) {
      return parsed as InstallReport;
    }
  } catch {
    // Non-JSON output falls back to the process error message.
  }
  return null;
}

/**
 * The binary shipped inside this extension, for the platform this VSIX targets.
 *
 * The marketplace serves a platform-specific VSIX, so exactly one binary is
 * present and there is nothing to choose between. A universal VSIX installed by
 * hand on the wrong platform has none, which is worth a clear message rather
 * than a spawn failure.
 */
function bundledExecutable(context: vscode.ExtensionContext): string {
  const name =
    process.platform === "win32"
      ? "chrome_control_mcp.exe"
      : "chrome_control_mcp";
  return path.join(context.extensionUri.fsPath, "bin", name);
}

/**
 * A VSIX is a zip, and the executable bit does not reliably survive the trip
 * through it on Linux and macOS. Setting it is cheap and idempotent; failing to
 * set it is not fatal on its own, because the file may already be executable.
 */
async function ensureExecutable(file: string): Promise<void> {
  if (process.platform === "win32") {
    return;
  }
  try {
    await fs.chmod(file, 0o755);
  } catch {
    // Reported later by the spawn itself, with a message that names the cause.
  }
}

async function fileExists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Put the bundled build into the managed install layout and return where it
 * landed.
 *
 * The extension deliberately does not compute the install root itself. That
 * root, the version directory under it, and the stable link are the server's
 * own rules, and a second copy of those rules here would be free to drift from
 * them without anything failing loudly. Asking the binary keeps one answer.
 *
 * Installing is idempotent: when the bundled version is already installed and
 * already current, the server says so without copying anything, so this is
 * cheap enough to run on every activation.
 */
async function ensureInstalled(
  executable: string,
  log: vscode.LogOutputChannel,
  signal?: AbortSignal,
): Promise<InstallReport> {
  if (!(await fileExists(executable))) {
    const reason =
      `No server binary is bundled for ${process.platform}. Install the ` +
      `Chrome Control MCP extension from the marketplace, which serves a ` +
      `build for your platform.`;
    log.error(reason);
    return { ok: false, error: reason };
  }

  await ensureExecutable(executable);
  try {
    const { stdout } = await execFileAsync(executable, ["--install"], {
      timeout: 120000,
      windowsHide: true,
      ...(signal ? { signal } : {}),
    });
    const report = parseInstallReport(stdout);
    if (!report) {
      const reason = `Unexpected output from ${executable} --install`;
      log.error(reason);
      return { ok: false, error: reason };
    }
    if (report.ok) {
      log.info(
        `Chrome Control MCP ${report.version} ready at ${report.command}`,
      );
      if (report.note) {
        log.info(report.note);
      }
    } else {
      log.error(`Install failed: ${report.error ?? "no reason given"}`);
    }
    return report;
  } catch (error) {
    // `chrome_control_mcp --install` prints its structured JSON report on stdout
    // even when it exits non-zero; preserve `report.error` instead of losing it
    // behind Node's generic "Command failed" message.
    const report = parseInstallReport(
      error && typeof error === "object" && "stdout" in error
        ? (error as { stdout?: unknown }).stdout
        : undefined,
    );
    if (report) {
      log.error(`Install failed: ${report.error ?? "no reason given"}`);
      return report;
    }
    const reason = error instanceof Error ? error.message : String(error);
    log.error(`Could not run ${executable}: ${reason}`);
    return { ok: false, error: reason };
  }
}

function buildServerEnv(): Record<string, string> {
  const cfg = vscode.workspace.getConfiguration("chromeControlMcp");
  const env: Record<string, string> = {};
  if (cfg.get<boolean>("readOnly", false)) {
    env.CHROME_CONTROL_MCP_SECURITY_PROFILE = "read_only";
  }
  const toolset = cfg.get<string>("toolset", "full").trim();
  if (toolset === "core") {
    env.CHROME_CONTROL_MCP_TOOLSET = "core";
  }
  if (cfg.get<boolean>("redactSensitiveOutput", false)) {
    env.CHROME_CONTROL_MCP_REDACT_SENSITIVE_OUTPUT = "true";
  }
  if (cfg.get<boolean>("disableUpdates", false)) {
    env.CHROME_CONTROL_MCP_DISABLE_UPDATES = "true";
  }
  const joinCsv = (key: string): string =>
    cfg
      .get<string[]>(key, [])
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .join(",");
  const allowedOrigins = joinCsv("allowedOrigins");
  if (allowedOrigins) {
    env.CHROME_CONTROL_MCP_ALLOWED_ORIGINS = allowedOrigins;
  }
  const blockedOrigins = joinCsv("blockedOrigins");
  if (blockedOrigins) {
    env.CHROME_CONTROL_MCP_BLOCKED_ORIGINS = blockedOrigins;
  }
  const allowTools = joinCsv("allowTools");
  if (allowTools) {
    env.CHROME_CONTROL_MCP_ALLOW_TOOLS = allowTools;
  }
  const denyTools = joinCsv("denyTools");
  if (denyTools) {
    env.CHROME_CONTROL_MCP_DENY_TOOLS = denyTools;
  }
  const uploadRoots = cfg
    .get<string[]>("uploadRoots", [])
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .join(path.delimiter);
  if (uploadRoots) {
    env.CHROME_CONTROL_MCP_UPLOAD_ROOTS = uploadRoots;
  }
  const uploadMaxMb = cfg.get<number>("uploadMaxMb");
  if (
    typeof uploadMaxMb === "number" &&
    Number.isFinite(uploadMaxMb) &&
    uploadMaxMb > 0 &&
    uploadMaxMb !== 50
  ) {
    env.CHROME_CONTROL_MCP_UPLOAD_MAX_MB = String(Math.round(uploadMaxMb));
  }
  const outputDir = cfg.get<string>("outputDir", "").trim();
  if (outputDir) {
    env.CHROME_CONTROL_MCP_OUTPUT_DIR = outputDir;
  }
  const auditLog = cfg.get<string>("auditLog", "").trim();
  if (auditLog) {
    env.CHROME_CONTROL_MCP_AUDIT_LOG = auditLog;
  }
  return env;
}

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel("Chrome Control MCP", {
    log: true,
  });
  context.subscriptions.push(log);

  const abortController = new AbortController();
  context.subscriptions.push({
    dispose: () => {
      abortController.abort();
    },
  });

  const executable = bundledExecutable(context);
  const didChange = new vscode.EventEmitter<void>();
  context.subscriptions.push(didChange);

  let installed: InstallReport | null = null;
  let inFlight: Promise<InstallReport> | null = null;

  const runInstall = (force: boolean): Promise<InstallReport> => {
    if (!force && inFlight) {
      return inFlight;
    }
    const start = async (): Promise<InstallReport> => {
      if (inFlight) {
        await inFlight;
      }
      const report = await ensureInstalled(
        executable,
        log,
        abortController.signal,
      );
      installed = report;
      if (!abortController.signal.aborted) {
        didChange.fire();
      }
      return report;
    };
    const promise = start().finally(() => {
      if (inFlight === promise) {
        inFlight = null;
      }
    });
    inFlight = promise;
    return promise;
  };

  // Start installation in the background so editor startup is never blocked,
  // while both the MCP provider and commands wait on the same in-flight result.
  void runInstall(false);

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("chromeControlMcp")) {
        didChange.fire();
      }
    }),
  );

  context.subscriptions.push(
    vscode.lm.registerMcpServerDefinitionProvider(PROVIDER_ID, {
      onDidChangeMcpServerDefinitions: didChange.event,
      provideMcpServerDefinitions: async () => {
        const current = installed ?? (await runInstall(false));
        if (!current.ok || !current.command) {
          return [];
        }
        // The command is the stable link, never a version directory, so this
        // definition keeps naming the right binary after the server updates
        // itself. `version` changes when it does, which is the editor's cue to
        // refresh the tool list.
        return [
          new vscode.McpStdioServerDefinition(
            SERVER_LABEL,
            current.command,
            [],
            buildServerEnv(),
            current.version,
          ),
        ];
      },
      resolveMcpServerDefinition: (server) => server,
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("chromeControlMcp.repair", async () => {
      const report = await runInstall(true);
      if (report.ok) {
        void vscode.window.showInformationMessage(
          `Chrome Control MCP ${report.version} is installed at ${report.command}.`,
        );
      } else {
        void vscode.window.showErrorMessage(
          `Chrome Control MCP could not be installed: ${report.error ?? "no reason given"}`,
        );
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand(
      "chromeControlMcp.openExtensionFolder",
      async () => {
        const current = installed ?? (await runInstall(false));
        if (!current.ok || !current.extension_path) {
          void vscode.window.showErrorMessage(
            "Chrome Control MCP is not installed yet. Run “Chrome Control MCP: Repair install” first.",
          );
          return;
        }
        const manifestPath = path.join(current.extension_path, "manifest.json");
        if (!(await fileExists(manifestPath))) {
          void vscode.window.showErrorMessage(
            `Extension folder is missing at ${current.extension_path}. Run “Chrome Control MCP: Repair install” first.`,
          );
          return;
        }
        // Chrome cannot be made to load an unpacked extension from the outside:
        // branded Chrome 137 and later ignore --load-extension, and policy
        // installation needs a Web Store listing. Opening the folder and saying
        // the three clicks is the whole of what can be done from here.
        try {
          await vscode.env.clipboard.writeText(current.extension_path);
        } catch (error) {
          log.warn(
            `Could not copy extension path to clipboard: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        void vscode.window.showInformationMessage(
          `Folder path copied. In Chrome open chrome://extensions, turn on Developer mode, choose Load unpacked, and pick ${current.extension_path}. This is a one-time step; updates reuse the same folder.`,
        );
        try {
          await vscode.commands.executeCommand(
            "revealFileInOS",
            vscode.Uri.file(manifestPath),
          );
        } catch (error) {
          log.warn(
            `Could not reveal extension folder in OS file manager: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      },
    ),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("chromeControlMcp.doctor", async () => {
      const current = installed ?? (await runInstall(false));
      const target =
        current.ok && current.command ? current.command : executable;
      if (!(await fileExists(target))) {
        void vscode.window.showErrorMessage(
          "Chrome Control MCP binary not found. Run “Chrome Control MCP: Repair install” first.",
        );
        return;
      }
      await ensureExecutable(target);
      try {
        const { stdout } = await execFileAsync(target, ["--doctor"], {
          timeout: 30000,
          windowsHide: true,
          env: { ...process.env, ...buildServerEnv() },
        });
        log.info(`Doctor report:\n${stdout.trim()}`);
        log.show(true);
        const parsed = JSON.parse(stdout.trim()) as {
          ok?: boolean;
          version?: string;
          any_browser_prepared?: boolean;
        };
        if (parsed.ok) {
          void vscode.window.showInformationMessage(
            `Chrome Control MCP ${parsed.version ?? ""} doctor check passed (details in Output panel).`,
          );
        } else {
          void vscode.window.showWarningMessage(
            "Chrome Control MCP doctor reported issues (see Output panel).",
          );
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        log.error(`Doctor check failed: ${msg}`);
        log.show(true);
        void vscode.window.showErrorMessage(
          `Chrome Control MCP doctor check failed: ${msg}`,
        );
      }
    }),
  );
}

export function deactivate(): void {
  // The server is a child of the editor's MCP host, which stops it. Nothing
  // installed on disk is removed here: an uninstall of this extension should
  // not take away a server the user may also have configured by hand.
}
