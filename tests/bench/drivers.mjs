// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// One driver per browser server: the same handful of verbs, each made of that server's own tools,
// called the way its own descriptions say to. Each verb takes a role and an accessible name -- what
// a model knows from the task -- never a CSS selector, which it could not know. Where a server
// documents a shorter route (one call that finds and clicks), its driver takes it.
//
// A verb a server has no tool for throws Unsupported, which the report keeps apart from a failure.
// Running page JavaScript to fake a missing tool is not a route: every server that has an eval
// tool could then "support" anything, untrusted events included.

import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { pathToFileURL } from "node:url";

import { waitForExtensionAttached } from "../e2e/extension_attach.mjs";
import {
  makeUserDataFolder,
  prepareIsolatedChrome,
} from "../e2e/isolated_chrome.mjs";

export class Unsupported extends Error {}
export class ToolError extends Error {}

const CALL_TIMEOUT_MS = 40_000;
const VIEWPORT = [1280, 720];

// A plain stdio MCP client that keeps a record of every call: its name, wall-clock time, and the
// bytes of request and reply a model would carry in its context.
class MeteredClient {
  constructor(command, args, { env = process.env, cwd } = {}) {
    this.child = spawn(command, args, {
      env,
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.pending = new Map();
    this.nextId = 0;
    this.stderr = "";
    this.calls = [];
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk) => {
      this.stderr = (this.stderr + chunk).slice(-4000);
    });
    const fail = (error) => {
      for (const waiter of this.pending.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(error);
      }
      this.pending.clear();
    };
    this.child.on("error", fail);
    this.child.on("exit", (code) => {
      fail(new Error(`server exited ${code}: ${this.stderr}`));
    });
    this.child.stdin.on("error", () => {});
    readline
      .createInterface({ input: this.child.stdout })
      .on("line", (line) => {
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          return;
        }
        // A server's own request (roots/list, sampling): answered empty, so it does not wait on us.
        if (message.method && message.id !== undefined) {
          this.child.stdin.write(
            `${JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "not supported" } })}\n`,
          );
          return;
        }
        const waiter = this.pending.get(message.id);
        if (waiter) {
          clearTimeout(waiter.timer);
          this.pending.delete(message.id);
          waiter.resolve(message);
        }
      });
  }

  request(method, params, timeoutMs = CALL_TIMEOUT_MS) {
    this.nextId += 1;
    const id = this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new ToolError(`${method} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
      );
    });
  }

  async initialize() {
    const reply = await this.request("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "bench", version: "1" },
    });
    this.child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
    );
    return { ...reply.result, catalog: await this.catalog() };
  }

  // What the server tells a model about itself before any work: its tools, as the client gets them.
  async catalog() {
    const tools = [];
    let cursor;
    do {
      const reply = await this.request("tools/list", cursor ? { cursor } : {});
      tools.push(...reply.result.tools);
      cursor = reply.result.nextCursor;
    } while (cursor);
    return {
      tools: tools.length,
      bytes: Buffer.byteLength(JSON.stringify(tools)),
    };
  }

  // One tool call, metered. An error reply is thrown unless @p allowError asks for it back.
  async call(name, args = {}, { allowError = false } = {}) {
    const started = performance.now();
    const record = {
      name,
      requestBytes: Buffer.byteLength(JSON.stringify(args)),
      replyBytes: 0,
      imageBytes: 0,
      ms: 0,
      error: false,
    };
    this.calls.push(record);
    try {
      const reply = await this.request("tools/call", { name, arguments: args });
      record.ms = performance.now() - started;
      if (reply.error) {
        record.error = true;
        throw new ToolError(`${name}: ${reply.error.message}`);
      }
      const content = reply.result.content ?? [];
      const text = content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("\n");
      const image = content.find((block) => block.type === "image");
      record.replyBytes = Buffer.byteLength(text);
      record.imageBytes = image ? image.data.length : 0;
      record.error = Boolean(reply.result.isError);
      if (record.error && !allowError) {
        throw new ToolError(`${name}: ${text.slice(0, 300)}`);
      }
      return { text, image, isError: record.error, result: reply.result };
    } catch (error) {
      record.ms = performance.now() - started;
      record.error = true;
      throw error;
    }
  }

  async close() {
    const exited = new Promise((resolve) => {
      this.child.once("exit", resolve);
    });
    this.child.stdin.end();
    const timer = setTimeout(() => this.child.kill("SIGKILL"), 4000);
    if (this.child.exitCode === null) {
      await exited;
    }
    clearTimeout(timer);
  }
}

const quoted = (name) => name.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The ref on the line that carries this role and this exact name, in any of the outline formats:
// `- button "Go" [ref=e5]`, `uid=1_4 button "Go"`, `- heading "Hi" [level=1, ref=e1]`.
function refIn(outline, role, name, pattern) {
  const line = outline
    .split("\n")
    .find((candidate) =>
      new RegExp(`\\b${role}\\b.*"${quoted(name)}\\s*"`, "i").test(candidate),
    );
  const match = line?.match(pattern);
  if (!match) {
    throw new ToolError(`no ref for ${role} "${name}" in the reply`);
  }
  return match[1];
}

class Driver {
  constructor(options) {
    this.options = options;
  }

  get calls() {
    return this.client.calls;
  }

  unsupported(what) {
    throw new Unsupported(`${this.constructor.label} has no tool to ${what}`);
  }
}

// ---- Chrome Control MCP -------------------------------------------------------------------------

export class ChromeControl extends Driver {
  static label = "chrome-control";

  async start() {
    const { chrome, executable, chromeArgs } = this.options;
    this.browser = await prepareIsolatedChrome({
      chrome,
      executable,
      windowSize: VIEWPORT,
      extraArgs: chromeArgs,
    });
    this.client = new MeteredClient(executable, [], { env: this.browser.env });
    this.info = await this.client.initialize();
    await this.browser.launch();
    await waitForExtensionAttached((name, args) =>
      this.client.call(name, args, { allowError: true }),
    );
    const opened = await this.client.call("browser_new_tab", {
      agent: "bench",
    });
    this.tab = JSON.parse(opened.text).tab_id;
    await this.client.call("browser_emulate", {
      tab_id: this.tab,
      width: VIEWPORT[0],
      height: VIEWPORT[1],
    });
  }

  tool(name, args = {}, options) {
    return this.client.call(name, { tab_id: this.tab, ...args }, options);
  }

  async open(url) {
    await this.tool("browser_navigate", { url });
  }

  async locate(role, name) {
    const { text } = await this.tool("browser_find", {
      text: name,
      role,
      max_results: 5,
    });
    return refIn(text, role, name, /\[ref=([^\]\s,]+)/);
  }

  async click(role, name) {
    return this.tool("browser_click", { ref: await this.locate(role, name) });
  }

  clickRef(ref) {
    return this.tool("browser_click", { ref }, { allowError: true });
  }

  async type(role, name, text) {
    await this.tool("browser_type", {
      ref: await this.locate(role, name),
      text,
    });
  }

  async form(fields, submit) {
    const { text } = await this.tool("browser_snapshot", {
      filter: "interactive",
    });
    const ref = (role, name) => refIn(text, role, name, /\[ref=([^\]\s,]+)/);
    await this.tool("browser_fill_form", {
      fields: fields.map(({ role, name, value }) => ({
        ref: ref(role, name),
        value: String(value),
      })),
      submit_ref: ref("button", submit),
    });
  }

  async drag(from, to) {
    const { text } = await this.tool("browser_snapshot", {
      filter: "interactive",
    });
    const ref = (name) => refIn(text, "button", name, /\[ref=([^\]\s,]+)/);
    await this.tool("browser_drag", { ref: ref(from), to_ref: ref(to) });
  }

  async uploadInput(name, file) {
    await this.tool("browser_upload", {
      ref: await this.locate("button", name),
      paths: [file],
    });
  }

  async uploadChooser(name, file) {
    await this.click("button", name);
    await this.tool("browser_upload", { paths: [file] });
  }

  async clickWithDialog(name, text) {
    await this.tool("browser_dialog", {
      action: "accept",
      ...(text === undefined ? {} : { text }),
    });
    await this.click("button", name);
  }

  async clickInPopup(link, button) {
    const { text } = await this.click("link", link);
    // The reply is JSON; words about the target that was found follow it.
    const reply = JSON.parse(text.split("\n")[0]);
    const opened = reply.changes?.opened_tabs ?? reply.opened_tabs ?? [];
    let popup = opened[0]?.tab_id ?? opened[0]?.id ?? opened[0];
    if (!popup) {
      const listed = JSON.parse((await this.tool("browser_tabs", {})).text);
      popup = listed.tabs.find((entry) => /\/p\/click/.test(entry.url))?.id;
    }
    const home = this.tab;
    this.tab = popup;
    try {
      await this.click("button", button);
    } finally {
      await this.tool("browser_close_tab", {}, { allowError: true });
      this.tab = home;
    }
  }

  async openWithAuth(url, username, password) {
    await this.tool("browser_http_auth", {
      username,
      password,
      origin: new URL(url).origin,
    });
    await this.open(url);
  }

  async read() {
    return (await this.tool("browser_read", {})).text;
  }

  async snapshot() {
    return (await this.tool("browser_snapshot", {})).text;
  }

  async waitText(text) {
    await this.tool("browser_wait_for", { text });
  }

  async hover(role, name) {
    await this.tool("browser_hover", { ref: await this.locate(role, name) });
  }

  async key(keys) {
    await this.tool("browser_press_key", { keys });
  }

  async consoleErrors() {
    return (await this.tool("browser_console", { level: "error" })).text;
  }

  async responseBody(urlPart) {
    const { text } = await this.tool("browser_network", {
      url_contains: urlPart,
    });
    // Oldest first, and it reaches back past the last navigation: the latest is this page's.
    const id = JSON.parse(text).requests?.at(-1)?.request_id;
    if (!id) {
      return text;
    }
    return (await this.tool("browser_network", { request_id: id })).text;
  }

  async screenshot() {
    return (await this.tool("browser_screenshot", {})).image;
  }

  async clickAt(x, y) {
    await this.screenshot();
    await this.tool("browser_click_at", { x, y });
  }

  async close() {
    await this.client?.close();
    await this.browser?.close();
  }
}

// Chrome Control also takes an element in words, the role and name a model already has: one call
// instead of two. Reported beside the find-then-act route, as the other servers' short routes are.
export class ChromeControlDirect extends ChromeControl {
  static label = "chrome-control-direct";

  async click(role, name) {
    return this.tool("browser_click", { target: `${name} ${role}` });
  }

  async type(role, name, text) {
    await this.tool("browser_type", { target: `${name} ${role}`, text });
  }

  async form(fields, submit) {
    await this.tool("browser_fill_form", {
      fields: fields.map(({ role, name, value }) => ({
        target: `${name} ${role}`,
        value: String(value),
      })),
      submit_target: `${submit} button`,
    });
  }

  async drag(from, to) {
    await this.tool("browser_drag", {
      target: `${from} button`,
      to_target: `${to} button`,
    });
  }

  async uploadInput(name, file) {
    await this.tool("browser_upload", {
      target: `${name} button`,
      paths: [file],
    });
  }

  async hover(role, name) {
    await this.tool("browser_hover", { target: `${name} ${role}` });
  }
}

// The same build under a second name: what the report says about the two is its own noise.
export class ChromeControlAgain extends ChromeControl {
  static label = "chrome-control-again";
}

// Another build of this server, named by --baseline: a release, to measure a change against.
export class ChromeControlBaseline extends ChromeControl {
  static label = "chrome-control-baseline";

  constructor(options) {
    super({ ...options, executable: path.resolve(options.baseline) });
  }
}

// The folder each rival's browser is given on Windows for its profile, in @p dir, or null elsewhere,
// where a server makes a new one itself (see makeUserDataFolder).
async function profileIn(dir) {
  if (process.platform !== "win32") {
    return null;
  }
  const folder = path.join(dir, "profile");
  await makeUserDataFolder(folder);
  return folder;
}

// The program behind a package's own command, and its first arguments. On Windows npm puts a batch
// file in node_modules/.bin, which cannot be started without a shell in between.
async function scriptOf(rivals, name, command) {
  const folder = path.join(rivals, "node_modules", name);
  const { bin } = JSON.parse(
    await readFile(path.join(folder, "package.json"), "utf8"),
  );
  return [process.execPath, path.join(folder, bin[command])];
}

// agent-browser's installer makes its command the native program itself, with no Node.js between.
async function agentBrowserProgram(rivals) {
  const folder = path.join(rivals, "node_modules/agent-browser");
  const { findNativeBinary, nativeTarget } = await import(
    pathToFileURL(path.join(folder, "scripts/native.js")).href
  );
  return findNativeBinary(folder, nativeTarget());
}

// ---- Playwright MCP -----------------------------------------------------------------------------

export class Playwright extends Driver {
  static label = "playwright";
  settings = [];

  async start() {
    const { chrome, rivals, chromeArgs } = this.options;
    this.dir = await mkdtemp(path.join(os.tmpdir(), "bench-pw-"));
    const profile = await profileIn(this.dir);
    const [node, script] = await scriptOf(
      rivals,
      "@playwright/mcp",
      "playwright-mcp",
    );
    this.client = new MeteredClient(
      node,
      [
        script,
        "--headless",
        ...(profile ? ["--user-data-dir", profile] : ["--isolated"]),
        "--executable-path",
        chrome,
        ...(chromeArgs.includes("--no-sandbox") ? ["--no-sandbox"] : []),
        "--viewport-size",
        VIEWPORT.join("x"),
        "--caps",
        "vision",
        "--allow-unrestricted-file-access",
        ...this.settings,
      ],
      { cwd: this.dir },
    );
    this.info = await this.client.initialize();
    await this.client.call("browser_navigate", { url: "about:blank" });
  }

  async open(url) {
    await this.client.call("browser_navigate", { url });
  }

  async locate(role, name) {
    const { text } = await this.client.call("browser_find", {
      text: name,
      maxResults: 5,
    });
    return refIn(text, role, name, /\[ref=([^\]\s,]+)/);
  }

  async click(role, name) {
    return this.client.call("browser_click", {
      target: await this.locate(role, name),
      element: name,
    });
  }

  clickRef(ref) {
    return this.client.call(
      "browser_click",
      { target: ref, element: "button" },
      { allowError: true },
    );
  }

  async type(role, name, text) {
    await this.client.call("browser_type", {
      target: await this.locate(role, name),
      element: name,
      text,
    });
  }

  async refs() {
    const { text } = await this.client.call("browser_snapshot", {});
    return (role, name) => refIn(text, role, name, /\[ref=([^\]\s,]+)/);
  }

  async form(fields, submit) {
    const ref = await this.refs();
    await this.client.call("browser_fill_form", {
      fields: fields.map(({ role, name, value }) => ({
        target: ref(role, name),
        name,
        type: role,
        value: String(value),
      })),
    });
    await this.client.call("browser_click", {
      target: ref("button", submit),
      element: submit,
    });
  }

  async drag(from, to) {
    const ref = await this.refs();
    await this.client.call("browser_drag", {
      startTarget: ref("button", from),
      startElement: from,
      endTarget: ref("button", to),
      endElement: to,
    });
  }

  async uploadInput(name, file) {
    await this.uploadChooser(name, file);
  }

  async uploadChooser(name, file) {
    await this.click("button", name);
    await this.client.call("browser_file_upload", { paths: [file] });
  }

  async clickWithDialog(name, text) {
    await this.click("button", name);
    await this.client.call("browser_handle_dialog", {
      accept: true,
      ...(text === undefined ? {} : { promptText: text }),
    });
  }

  async clickInPopup(link, button) {
    await this.click("link", link);
    await this.client.call("browser_tabs", { action: "select", index: 1 });
    try {
      await this.click("button", button);
    } finally {
      await this.client.call("browser_tabs", { action: "close", index: 1 });
    }
  }

  async openWithAuth(url, username, password) {
    const target = new URL(url);
    target.username = username;
    target.password = password;
    await this.open(target.href);
  }

  async snapshot() {
    return (await this.client.call("browser_snapshot", {})).text;
  }

  read() {
    return this.snapshot();
  }

  async waitText(text) {
    await this.client.call("browser_wait_for", { text });
  }

  async hover(role, name) {
    await this.client.call("browser_hover", {
      target: await this.locate(role, name),
      element: name,
    });
  }

  async key(key) {
    await this.client.call("browser_press_key", { key });
  }

  async consoleErrors() {
    return (
      await this.client.call("browser_console_messages", { level: "error" })
    ).text;
  }

  async responseBody(urlPart) {
    const { text } = await this.client.call("browser_network_requests", {
      static: false,
      filter: urlPart,
    });
    const index = Number(text.match(/^\s*\[?(\d+)[\].:]/m)?.[1]);
    return (
      await this.client.call("browser_network_request", {
        index,
        part: "response-body",
      })
    ).text;
  }

  async screenshot() {
    return (
      await this.client.call("browser_take_screenshot", {
        type: "png",
        scale: "css",
      })
    ).image;
  }

  async clickAt(x, y) {
    await this.screenshot();
    await this.client.call("browser_mouse_click_xy", { x, y });
  }

  async close() {
    await this.client?.close();
    await rm(this.dir, { recursive: true, force: true, maxRetries: 20 });
  }
}

// Playwright MCP also takes a selector as a target, and its role selector is the role and name a
// model already has: one call instead of two. Reported beside the documented find-then-act route.
export class PlaywrightDirect extends Playwright {
  static label = "playwright-direct";

  async locate(role, name) {
    return `role=${role}[name=${JSON.stringify(name)}]`;
  }
}

// After every action Playwright MCP waits 500 ms for what it set off, and as long again when the page
// asked for anything meanwhile, as the bench's pages do to say what they received. An option turns that
// off. These are the two routes with it off: Playwright at its fastest, though what comes of an action may
// then not be in the reply yet.
const NO_WAIT = ["--timeout-settle", "0"];
export class PlaywrightNoWait extends Playwright {
  static label = "playwright-nowait";
  settings = NO_WAIT;
}
export class PlaywrightDirectNoWait extends PlaywrightDirect {
  static label = "playwright-direct-nowait";
  settings = NO_WAIT;
}

// ---- Chrome DevTools MCP ------------------------------------------------------------------------

export class DevTools extends Driver {
  static label = "chrome-devtools";

  async start() {
    const { chrome, rivals, chromeArgs } = this.options;
    this.dir = await mkdtemp(path.join(os.tmpdir(), "bench-dt-"));
    const profile = await profileIn(this.dir);
    const [node, script] = await scriptOf(
      rivals,
      "chrome-devtools-mcp",
      "chrome-devtools-mcp",
    );
    this.client = new MeteredClient(node, [
      script,
      "--headless",
      ...(profile ? ["--user-data-dir", profile] : ["--isolated"]),
      "--executablePath",
      chrome,
      ...chromeArgs.map((arg) => `--chrome-arg=${arg}`),
      "--viewport",
      VIEWPORT.join("x"),
      "--no-usage-statistics",
      "--no-performance-crux",
      "--experimentalVision",
    ]);
    this.info = await this.client.initialize();
    const { text } = await this.client.call("list_pages", {});
    this.page = Number(text.match(/^(\d+):/m)[1]);
  }

  tool(name, args = {}, options) {
    return this.client.call(name, { pageId: this.page, ...args }, options);
  }

  async open(url) {
    await this.tool("navigate_page", { type: "url", url });
  }

  async refs(verbose = false) {
    const { text } = await this.tool(
      "take_snapshot",
      verbose ? { verbose } : {},
    );
    return (role, name) => refIn(text, role, name, /uid=(\S+)/);
  }

  // The plain snapshot leaves some elements out; its verbose one is where a model would look next.
  async locate(role, name) {
    const ref = await this.refs();
    try {
      return ref(role, name);
    } catch {
      return (await this.refs(true))(role, name);
    }
  }

  async click(role, name) {
    return this.tool("click", { uid: await this.locate(role, name) });
  }

  clickRef(uid) {
    return this.tool("click", { uid }, { allowError: true });
  }

  async type(role, name, text) {
    await this.tool("fill", {
      uid: await this.locate(role, name),
      value: text,
    });
  }

  async form(fields, submit) {
    const ref = await this.refs();
    await this.tool("fill_form", {
      elements: fields.map(({ role, name, value }) => ({
        uid: ref(role, name),
        value: String(value),
      })),
    });
    await this.tool("click", { uid: ref("button", submit) });
  }

  async drag(from, to) {
    const ref = await this.refs();
    await this.tool("drag", {
      from_uid: ref("button", from),
      to_uid: ref("button", to),
    });
  }

  async uploadInput(name, file) {
    await this.uploadChooser(name, file);
  }

  async uploadChooser(name, file) {
    await this.tool("upload_file", {
      uid: await this.locate("button", name),
      filePaths: [file],
    });
  }

  async clickWithDialog(name, text) {
    await this.click("button", name);
    await this.tool("handle_dialog", {
      action: "accept",
      ...(text === undefined ? {} : { promptText: text }),
    });
  }

  async clickInPopup(link, button) {
    await this.click("link", link);
    const { text } = await this.client.call("list_pages", {});
    const home = this.page;
    this.page = Number(text.match(/^(\d+):.*\/p\/click/m)?.[1]);
    try {
      await this.click("button", button);
    } finally {
      await this.tool("close_page", {}, { allowError: true });
      this.page = home;
    }
  }

  async openWithAuth(url, username, password) {
    const target = new URL(url);
    target.username = username;
    target.password = password;
    await this.open(target.href);
  }

  async snapshot() {
    return (await this.tool("take_snapshot", {})).text;
  }

  read() {
    return this.snapshot();
  }

  async waitText(text) {
    await this.tool("wait_for", { text: [text] });
  }

  async hover(role, name) {
    await this.tool("hover", { uid: await this.locate(role, name) });
  }

  async key(key) {
    await this.tool("press_key", { key });
  }

  async consoleErrors() {
    return (await this.tool("list_console_messages", { types: ["error"] }))
      .text;
  }

  async responseBody(urlPart) {
    const { text } = await this.tool("list_network_requests", {});
    const line = text.split("\n").find((entry) => entry.includes(urlPart));
    const reqid = Number(line?.match(/reqid=(\d+)/)?.[1]);
    return (await this.tool("get_network_request", { reqid })).text;
  }

  async screenshot() {
    return (await this.tool("take_screenshot", {})).image;
  }

  async clickAt(x, y) {
    await this.screenshot();
    await this.tool("click_at", { x, y });
  }

  async close() {
    await this.client?.close();
    await rm(this.dir, { recursive: true, force: true, maxRetries: 20 });
  }
}

// ---- agent-browser (MCP mode) -------------------------------------------------------------------

export class AgentBrowser extends Driver {
  static label = "agent-browser";

  async start() {
    const { chrome, rivals, chromeArgs } = this.options;
    this.session = `bench${process.pid}${Math.floor(Math.random() * 1e6)}`;
    this.dir = await mkdtemp(path.join(os.tmpdir(), "bench-ab-"));
    const profile = await profileIn(this.dir);
    this.client = new MeteredClient(
      await agentBrowserProgram(rivals),
      ["mcp", "--tools", "all"],
      {
        cwd: this.dir,
        env: {
          ...process.env,
          AGENT_BROWSER_EXECUTABLE_PATH: chrome,
          AGENT_BROWSER_ARGS: chromeArgs.join(","),
          ...(profile ? { AGENT_BROWSER_PROFILE: profile } : {}),
        },
      },
    );
    this.info = await this.client.initialize();
    await this.open("about:blank");
    await this.tool("agent_browser_set_viewport", {
      width: VIEWPORT[0],
      height: VIEWPORT[1],
    });
  }

  tool(name, args = {}, options) {
    return this.client.call(name, { session: this.session, ...args }, options);
  }

  async open(url) {
    await this.tool("agent_browser_open", { url });
  }

  async refs() {
    const { text } = await this.tool("agent_browser_snapshot", {});
    return (role, name) => `@${refIn(text, role, name, /\bref=([^\]\s,]+)/)}`;
  }

  async locate(role, name) {
    return (await this.refs())(role, name);
  }

  async click(role, name) {
    return this.tool("agent_browser_click", {
      selector: await this.locate(role, name),
    });
  }

  clickRef(selector) {
    return this.tool("agent_browser_click", { selector }, { allowError: true });
  }

  async type(role, name, text) {
    await this.tool("agent_browser_fill", {
      selector: await this.locate(role, name),
      text,
    });
  }

  async form(fields, submit) {
    const ref = await this.refs();
    for (const { role, name, value } of fields) {
      const selector = ref(role, name);
      if (role === "checkbox" || role === "radio") {
        await this.tool("agent_browser_check", { selector });
      } else if (role === "combobox") {
        await this.tool("agent_browser_select", { selector, values: [value] });
      } else {
        await this.tool("agent_browser_fill", { selector, text: value });
      }
    }
    await this.tool("agent_browser_click", { selector: ref("button", submit) });
  }

  async drag(from, to) {
    const ref = await this.refs();
    await this.tool("agent_browser_drag", {
      source: ref("button", from),
      target: ref("button", to),
    });
  }

  async uploadInput(name, file) {
    await this.uploadChooser(name, file);
  }

  async uploadChooser(name, file) {
    await this.tool("agent_browser_upload", {
      selector: await this.locate("button", name),
      files: [file],
    });
  }

  async clickWithDialog(name, text) {
    await this.click("button", name);
    await this.tool("agent_browser_dialog_accept", {
      ...(text === undefined ? {} : { text }),
    });
  }

  async clickInPopup(link, button) {
    await this.click("link", link);
    const { text } = await this.tool("agent_browser_tab_list", {});
    const popup = JSON.parse(text).data.tabs.find(({ url }) =>
      url.includes("/p/click"),
    );
    await this.tool("agent_browser_tab_switch", { tab: popup?.tabId ?? "" });
    try {
      await this.click("button", button);
    } finally {
      await this.tool("agent_browser_tab_close", {}, { allowError: true });
    }
  }

  async openWithAuth(url, username, password) {
    const target = new URL(url);
    target.username = username;
    target.password = password;
    await this.open(target.href);
  }

  async snapshot() {
    return (await this.tool("agent_browser_snapshot", { interactive: false }))
      .text;
  }

  async read() {
    return (await this.tool("agent_browser_read", {})).text;
  }

  async waitText(text) {
    await this.tool("agent_browser_wait_for_text", { text });
  }

  async hover(role, name) {
    await this.tool("agent_browser_hover", {
      selector: await this.locate(role, name),
    });
  }

  async key(key) {
    await this.tool("agent_browser_press", { key });
  }

  async consoleErrors() {
    return (await this.tool("agent_browser_console", {})).text;
  }

  async responseBody(urlPart) {
    const { text } = await this.tool("agent_browser_network_requests", {
      filter: urlPart,
    });
    // Those of the pages before this one are in it as well, oldest first.
    const asked = JSON.parse(text).data.requests.at(-1);
    return (
      await this.tool("agent_browser_network_request", {
        requestId: asked?.requestId ?? "",
      })
    ).text;
  }

  async screenshot() {
    return (
      await this.tool("agent_browser_screenshot", { screenshotDir: this.dir })
    ).image;
  }

  async clickAt(x, y) {
    await this.screenshot();
    await this.tool("agent_browser_mouse_move", { x, y });
    await this.tool("agent_browser_mouse_down", {});
    await this.tool("agent_browser_mouse_up", {});
  }

  async close() {
    await this.tool("agent_browser_close", {}, { allowError: true }).catch(
      () => {},
    );
    await this.client?.close();
    await rm(this.dir, { recursive: true, force: true, maxRetries: 20 });
  }
}

// agent-browser's own one-call route: a role locator with an action. It has no drag or upload by
// locator, so those stay as they are.
export class AgentBrowserDirect extends AgentBrowser {
  static label = "agent-browser-direct";

  act(action, role, name, text) {
    return this.tool("agent_browser_find", {
      locator: "role",
      value: role,
      name,
      exact: true,
      action,
      ...(text === undefined ? {} : { text }),
    });
  }

  async click(role, name) {
    return this.act("click", role, name);
  }

  async type(role, name, text) {
    await this.act("fill", role, name, text);
  }

  async hover(role, name) {
    await this.act("hover", role, name);
  }
}

export const DRIVERS = {
  "chrome-control": ChromeControl,
  "chrome-control-direct": ChromeControlDirect,
  "chrome-control-again": ChromeControlAgain,
  "chrome-control-baseline": ChromeControlBaseline,
  playwright: Playwright,
  "playwright-direct": PlaywrightDirect,
  "playwright-nowait": PlaywrightNoWait,
  "playwright-direct-nowait": PlaywrightDirectNoWait,
  "chrome-devtools": DevTools,
  "agent-browser": AgentBrowser,
  "agent-browser-direct": AgentBrowserDirect,
};
