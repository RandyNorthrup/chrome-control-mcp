// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// How often does the extension actually reach for a bridge that is not there?
//
// The unit tests assert the cadence with mocked timers. This measures it in a real browser, which
// is where the complaint came from: a machine with the extension installed and no editor running
// spawned native-host processes continuously. No native-messaging manifest is installed here, so
// every connectNative fails at once -- which is exactly the shape of "no server is running" from
// the extension's side, and each attempt logs one "host disconnected".
//
// Also checks the service worker loads clean, which matters because this release adds the
// `storage` permission: a manifest mistake there would break the extension for everyone.
//
// Usage: node backoff_probe.mjs <chrome binary> <unpacked extension dir> [seconds]
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const chrome = process.argv[2];
const extension = process.argv[3];
const seconds = Number(process.argv[4] || 75);
if (!chrome || !extension || !Number.isFinite(seconds) || seconds <= 0) {
  console.error(
    "Usage: node backoff_probe.mjs <chrome binary> <unpacked extension dir> [seconds > 0]",
  );
  process.exit(2);
}
const sleep = (ms) =>
  new Promise((r) => {
    setTimeout(r, ms);
  });

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.events = [];
    this.onAttached = null;
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(e.data);
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) {
          reject(new Error(JSON.stringify(m.error)));
        } else {
          resolve(m.result ?? {});
        }
        return;
      }
      if (m.method) {
        this.events.push(m);
        if (m.method === "Target.attachedToTarget" && this.onAttached) {
          this.onAttached(m);
        }
      }
    });
    const failAll = (reason) => {
      for (const { reject } of this.pending.values()) {
        reject(reason);
      }
      this.pending.clear();
    };
    ws.addEventListener("error", () => {
      failAll(new Error("CDP WebSocket error"));
    });
    ws.addEventListener("close", () => {
      failAll(new Error("CDP WebSocket closed"));
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    this.ws.send(
      JSON.stringify({
        id,
        method,
        params,
        ...(sessionId ? { sessionId } : {}),
      }),
    );
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
  }
}

const profile = mkdtempSync(path.join(os.tmpdir(), "backoff-"));
const child = spawn(
  chrome,
  [
    `--user-data-dir=${profile}`,
    `--load-extension=${extension}`,
    `--disable-extensions-except=${extension}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-search-engine-choice-screen",
    "--remote-debugging-port=0",
    "--headless=new",
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "pipe"] },
);
const exited = new Promise((resolve) => {
  child.once("exit", resolve);
});
let stderr = "";
child.stderr.setEncoding("utf8");
child.stderr.on("data", (c) => {
  stderr += c;
});

let ws = null;
try {
  let wsUrl = null;
  for (let i = 0; i < 120 && !wsUrl; i++) {
    await sleep(250);
    try {
      const text = readFileSync(
        path.join(profile, "DevToolsActivePort"),
        "utf8",
      );
      const [rawPort, rawPath] = text.split(/\r?\n/);
      const port = Number.parseInt(rawPort, 10);
      if (
        Number.isInteger(port) &&
        port > 0 &&
        port <= 65535 &&
        /^\/devtools\/browser\/[A-Za-z0-9_-]+$/.test(rawPath ?? "")
      ) {
        wsUrl = `ws://127.0.0.1:${port}${rawPath}`;
      }
    } catch {
      // not written yet
    }
  }
  if (!wsUrl) {
    throw new Error(`chrome did not start: ${stderr.slice(-800)}`);
  }

  ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener(
      "error",
      () => {
        reject(new Error("WebSocket failed to open"));
      },
      { once: true },
    );
  });
  const cdp = new Cdp(ws);
  const enabled = new Set();
  const enableWorker = (event) => {
    const info = event.params.targetInfo;
    if (
      info.type === "service_worker" &&
      String(info.url).startsWith("chrome-extension://") &&
      !enabled.has(event.params.sessionId)
    ) {
      enabled.add(event.params.sessionId);
      cdp.send("Runtime.enable", {}, event.params.sessionId).catch(() => {});
    }
  };
  cdp.onAttached = enableWorker;

  await cdp.send("Target.setDiscoverTargets", { discover: true });
  await cdp.send("Target.setAutoAttach", {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
  });
  await sleep(3000);

  if (enabled.size === 0) {
    const attached = cdp.events.filter(
      (e) => e.method === "Target.attachedToTarget",
    );
    throw new Error(
      `no extension service worker attached; targets: ${JSON.stringify(attached.map((e) => e.params.targetInfo.type))}`,
    );
  }

  const started = Date.now();
  await sleep(seconds * 1000);

  const lines = cdp.events
    .filter((e) => e.method === "Runtime.consoleAPICalled")
    .map((e) =>
      (e.params.args || []).map((a) => String(a.value ?? "")).join(" "),
    );
  // Both shapes of a failed attempt: a port that opened and dropped, and a connectNative that
  // threw outright (which is what happens with no native-messaging manifest at all).
  const disconnects = lines.filter((l) =>
    /host disconnected|connectNative threw/i.test(l),
  );
  const errors = cdp.events
    .filter((e) => e.method === "Runtime.exceptionThrown")
    .map((e) => e.params.exceptionDetails?.text ?? "");

  const elapsedMs = Math.max(1, Date.now() - started);
  console.log(
    JSON.stringify(
      {
        watched_seconds: Math.round(elapsedMs / 1000),
        connect_attempts: disconnects.length,
        attempts_per_minute: Number(
          ((disconnects.length * 60000) / elapsedMs).toFixed(1),
        ),
        worker_exceptions: errors.slice(0, 5),
        worker_sessions_seen: enabled.size,
        sample: lines.filter((l) => /ChromeControlMCP/.test(l)).slice(0, 4),
        // A flat 2 s retry plus one attempt per tab event is what this replaced.
        old_behaviour_would_be_at_least: Math.floor((seconds * 1000) / 2000),
      },
      null,
      2,
    ),
  );
} finally {
  ws?.close();
  child.kill();
  await Promise.race([exited, sleep(3000)]);
  rmSync(profile, { recursive: true, force: true, maxRetries: 10 });
}
