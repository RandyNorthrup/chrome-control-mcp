// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// What browser_performance says of a page's memory, held against a page that keeps a known number of
// things and forgets a known number of others. What it is not to do is as much of the matter: report as
// lost what only the tool itself still holds, find growth where nothing was done, or be seen by the page.
//
// Usage: node tests/e2e/memory_e2e.mjs [path/to/chrome_control_mcp]
// Run it through isolated_run.mjs to drive a dedicated browser instead of the user's own.

import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { waitForExtensionAttached } from "./extension_attach.mjs";
import { McpClient } from "./mcp_client.mjs";

const EXPECTED_CHECKS = 22;
const START_MS = 120_000;
const MANY = 1_000_000;
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");

const SHOP = `<!doctype html><meta charset="utf-8"><title>Shop</title><h1>Shop</h1>
<button id="add">Add ten</button><button id="leak">Open and close</button><button id="clean">Open and forget</button>
<button id="listen">Listen</button><button id="log">Log</button><button id="shadow">Shadow</button>
<button id="nested">Nested</button><p id="gone">Going away <button>Inside</button></p><button id="remove">Remove</button><p id="said"></p>
<script>
class Cart { constructor(i) { this.i = i; } }
class Note { constructor(i) { this.i = i; } }
window.carts = Array.from({ length: 100 }, (_, i) => new Cart(i));
window.kept = [];
const said = (text) => { document.getElementById("said").textContent = text; };
const dialog = () => {
  const box = document.createElement("div");
  box.className = "dialog open wide";
  box.innerHTML = "<h2>Sure?</h2><button>Yes</button><button>No</button>";
  document.body.append(box);
  box.remove();
  return box;
};
const on = (id, fn) => { let n = 0; document.getElementById(id).addEventListener("click", () => { fn(); n += 1; said(id + " " + n); }); };
on("add", () => { for (let i = 0; i < 10; i += 1) carts.push(new Cart(i)); });
on("leak", () => { kept.push(dialog()); });
on("clean", () => { dialog(); });
on("listen", () => { for (let i = 0; i < 5; i += 1) document.addEventListener("shop", () => i); });
on("log", () => { console.log("a note", new Note(1)); });
on("shadow", () => { const host = document.createElement("x-card"); host.attachShadow({ mode: "closed" }).innerHTML = "<p>In <b>here</b></p>"; document.body.append(host); kept.push(host.shadowRoot || host); host.remove(); });
on("nested", () => {
  const list = document.createElement("x-list");
  list.attachShadow({ mode: "open" }).innerHTML = "<ul><li>One</li><li><x-item></x-item></li></ul>";
  list.shadowRoot.querySelector("x-item").attachShadow({ mode: "open" }).innerHTML = "<b>Two</b><i>Three</i>";
  document.body.append(list);
  kept.push(list);
  list.remove();
});
on("remove", () => { document.getElementById("gone").remove(); });
{
  const template = document.createElement("template");
  template.innerHTML = "<section class=never><p>Never in the page</p></section>";
  window.pattern = template.content.firstElementChild;
}
</script>`;

const pages = (other) => ({
  "/": SHOP,
  // A frame of this site in the page's own process, and one of another site in another.
  "/framed": `<!doctype html><title>Framed</title><iframe src="/inner"></iframe><iframe src="${other}/inner"></iframe>
<script>class Outside {} window.all = [new Outside()];</script>`,
  "/inner": `<!doctype html><title>Inner</title><p>Inner</p><script>class Inside {} window.all = [1, 2, 3].map(() => new Inside());</script>`,
  // It would learn of every object there is, if what counts them used what the page put there.
  "/curious": `<!doctype html><title>Curious</title><p id="said">Nothing</p><script>
class Secret {} window.all = [new Secret()]; window.seen = 0;
const own = Object.getPrototypeOf; Object.getPrototypeOf = (o) => { window.seen += o instanceof Secret ? 1 : 0; return own(o); };
const set = Map.prototype.set; Map.prototype.set = function (k, v) { window.seen += k === Secret.prototype ? 1 : 0; return set.call(this, k, v); };
const push = Array.prototype.push; Array.prototype.push = function (...all) { window.seen += all.some((o) => o instanceof Secret) ? 1 : 0; return push.apply(this, all); };
setInterval(() => { document.getElementById("said").textContent = "Seen " + window.seen; }, 100);
</script>`,
  "/many": `<!doctype html><title>Many</title><p>Many</p><script>class Line { constructor(i) { this.i = i; } }
window.lines = Array.from({ length: ${MANY} }, (_, i) => new Line(i));</script>`,
});

async function startSite() {
  const server = http.createServer((request, response) => {
    const { port } = server.address();
    const body = pages(`http://localhost:${port}`)[request.url];
    response.writeHead(body ? 200 : 404, { "content-type": "text/html" });
    response.end(body || "");
  });
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => server.close(),
  };
}

// How many objects of the class @p name a heap snapshot has.
function countInSnapshot(file, name) {
  const { snapshot, nodes, strings } = JSON.parse(readFileSync(file, "utf8"));
  const { node_fields: fields, node_types: types } = snapshot.meta;
  const typeAt = fields.indexOf("type");
  const nameAt = fields.indexOf("name");
  let count = 0;
  for (let at = 0; at < nodes.length; at += fields.length) {
    if (
      types[typeAt][nodes[at + typeAt]] === "object" &&
      strings[nodes[at + nameAt]] === name
    ) {
      count += 1;
    }
  }
  return count;
}

async function main() {
  const executable = path.resolve(
    process.argv[2] ||
      (process.platform === "win32"
        ? path.join(root, "build", "Release", "chrome_control_mcp.exe")
        : path.join(root, "build", "chrome_control_mcp")),
  );
  if (!existsSync(executable)) {
    throw new Error(`Server executable not found: ${executable}`);
  }
  const output = await mkdtemp(
    path.join(
      process.platform === "win32" ? os.tmpdir() : "/tmp",
      "ccm-memory-",
    ),
  );
  const checks = [];
  const timings = {};
  const check = (condition, name, detail) => {
    const text =
      typeof detail === "string" ? detail : JSON.stringify(detail ?? null);
    checks.push({
      check: name,
      status: condition ? "passed" : "failed",
      detail: text.slice(0, condition ? 300 : 3000),
    });
    if (!condition) {
      process.stderr.write(`FAIL ${name}: ${text}\n`);
    }
  };
  const site = await startSite();
  const client = new McpClient(executable, {
    ...process.env,
    CHROME_CONTROL_MCP_OUTPUT_DIR: output,
    CHROME_CONTROL_MCP_CLEAN_BROWSER:
      process.env.CHROME_CONTROL_MCP_CLEAN_BROWSER || "headless",
  });
  let failure = null;
  try {
    await client.request("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "chrome-control-mcp-memory-e2e", version: "1" },
    });
    await waitForExtensionAttached((name, args) => client.tool(name, args));
    const open = async (where, args = {}) => {
      const opened = await client.json(
        "browser_new_tab",
        { url: `${site.url}${where}`, ...args },
        START_MS,
      );
      return opened.tab_id;
    };
    const look = (tab_id, args = {}) =>
      client.json(
        "browser_performance",
        { tab_id, action: "memory", ...args },
        START_MS,
      );
    const countOf = (told, name) =>
      told.classes.find((each) => each.class === name)?.count;
    const moreOf = (told, name) =>
      told.since_last_look.classes.find((each) => each.class === name)?.more;

    // -- a page of known things -------------------------------------------------------------------------
    const tab_id = await open("/");
    const times = async (button, n) => {
      for (let i = 1; i <= n; i += 1) {
        await client.json("browser_click", {
          tab_id,
          target: `${button} button`,
        });
      }
    };
    const first = await look(tab_id);
    check(
      countOf(first, "Cart") === 100 &&
        first.objects > 100 &&
        first.heap_mb > 0 &&
        first.nodes > 10 &&
        first.listeners >= 7 &&
        first.documents >= 1 &&
        !("since_last_look" in first),
      "the first look counts what there is",
      first,
    );
    check(
      first.detached.trees === 0 && first.detached.elements === 0,
      "what a template holds was never in the page, and is not lost from it",
      first.detached,
    );

    // The control: nothing was done, so nothing may have come on top.
    const idle = (await look(tab_id)).since_last_look;
    check(
      idle.classes.length === 0 &&
        idle.built_in.length === 0 &&
        idle.objects <= 0,
      "where nothing was done no object is new",
      idle,
    );
    check(
      idle.nodes <= 0 &&
        idle.listeners <= 0 &&
        idle.documents <= 0 &&
        idle.detached.length === 0 &&
        Math.abs(idle.heap_mb) <= 0.2,
      "nor an element, a listener or a document",
      idle,
    );

    await times("Add ten", 3);
    const added = await look(tab_id);
    check(
      countOf(added, "Cart") === 130 && moreOf(added, "Cart") === 30,
      "thirty more of a class are thirty more",
      added,
    );

    await times("Open and close", 4);
    const leaked = await look(tab_id);
    check(
      leaked.detached.trees === 4 && leaked.detached.elements === 16,
      "elements taken out of the page and kept are counted, with all in them",
      leaked.detached,
    );
    const [largest, ...rest] = leaked.detached.largest;
    const [grew, ...others] = leaked.since_last_look.detached;
    check(
      largest.element === "div.dialog.open" &&
        largest.trees === 4 &&
        largest.elements === 16 &&
        grew.element === "div.dialog.open" &&
        grew.more_elements === 16 &&
        rest.length + others.length === 0,
      "and are told by the outermost of them",
      leaked,
    );

    await times("Open and forget", 5);
    const clean = await look(tab_id);
    check(
      clean.detached.elements === 16 &&
        clean.since_last_look.detached.length === 0 &&
        clean.since_last_look.nodes <= 0,
      "those that the page forgot are not",
      clean,
    );

    await times("Listen", 2);
    const listening = await look(tab_id);
    check(
      listening.since_last_look.listeners === 10,
      "listeners that are added and not removed are counted",
      listening.since_last_look,
    );

    await times("Shadow", 1);
    const shadow = await look(tab_id);
    check(
      shadow.since_last_look.detached.some(
        ({ element, more_elements }) =>
          element === "x-card" && more_elements >= 1,
      ),
      "a kept element with a shadow root is told by its host",
      shadow.since_last_look.detached,
    );

    // The list, three elements and an item in its shadow root, and two in the item's own.
    await times("Nested", 2);
    const nested = await look(tab_id);
    check(
      nested.since_last_look.detached.some(
        ({ element, more_elements }) =>
          element === "x-list" && more_elements === 14,
      ) &&
        nested.detached.elements === shadow.detached.elements + 14 &&
        nested.since_last_look.detached.length === 1,
      "with all that is in its shadow root, and in the shadow roots in there",
      [nested.since_last_look.detached, nested.detached],
    );

    // -- what only the tool holds -----------------------------------------------------------------------
    const found = await client.tool("browser_snapshot", { tab_id });
    const [, ref] = /"Inside"[^\n]*\[ref=(e\d+)\]/.exec(found.text) || [];
    await client.json("browser_hover", { tab_id, ref });
    await times("Remove", 1);
    const removed = await look(tab_id);
    check(
      Boolean(ref) &&
        !removed.detached.largest.some(({ element }) => /gone/.test(element)),
      "an element that a snapshot named, that was acted on and that the page dropped is gone",
      [ref, removed.detached],
    );
    await times("Log", 3);
    const logged = await look(tab_id);
    const { entries } = await client.json("browser_console", { tab_id });
    check(
      !moreOf(logged, "Note") &&
        entries.some(({ text, count }) => /a note/.test(text) && count === 3),
      "what the page logged and dropped is not held by its being watched",
      [logged.since_last_look, entries],
    );

    await client.json("browser_performance", { tab_id, action: "start" });
    const busy = await client.tool("browser_performance", {
      tab_id,
      action: "memory",
    });
    await client.json("browser_performance", { tab_id, action: "stop" });
    check(
      busy.isError && /being measured/.test(busy.text),
      "it does not stop a page whose speed is being measured",
      busy.text,
    );
    await client.json("browser_reload", { tab_id });
    const again = await look(tab_id);
    check(
      countOf(again, "Cart") === 100 && !("since_last_look" in again),
      "a page that was loaded anew is not compared with the one before",
      again,
    );

    // -- frames -----------------------------------------------------------------------------------------
    const framed = await open("/framed");
    await client.json("browser_wait_for", { tab_id: framed, text: "Inner" });
    const inside = await look(framed);
    check(
      countOf(inside, "Inside") === 3 && countOf(inside, "Outside") === 1,
      "the objects of a frame in the page's process are among them",
      inside.classes,
    );
    check(
      inside.frames_not_counted === 1,
      "and that another site's are not is said",
      inside,
    );

    // -- a page that would look on ----------------------------------------------------------------------
    const curious = await open("/curious");
    await client.json("browser_wait_for", { tab_id: curious, text: "Seen" });
    const { text: seenBefore } = await client.tool("browser_read", {
      tab_id: curious,
    });
    const refused = await look(curious);
    await client.tool("browser_wait_for", {
      tab_id: curious,
      text: "no such text",
      timeout_ms: 500,
    });
    const { text: seenAfter } = await client.tool("browser_read", {
      tab_id: curious,
    });
    const seen = (text) => /Seen \d+/.exec(text)?.[0];
    check(
      refused.heap_mb > 0 &&
        /replaced/.test(refused.objects_not_counted) &&
        !("classes" in refused) &&
        Boolean(seen(seenAfter)) &&
        seen(seenBefore) === seen(seenAfter),
      "a page is not handed its objects by functions it put in the way",
      [seenBefore, refused, seenAfter],
    );

    // -- a page of a million ----------------------------------------------------------------------------
    const many = await open("/many");
    const began = Date.now();
    const counted = await look(many);
    timings.look_at_a_million_ms = Date.now() - began;
    check(
      counted.objects > MANY && countOf(counted, "Line") === MANY,
      "a million are counted",
      [timings, counted],
    );
    const small = Date.now();
    await look(tab_id);
    timings.look_at_the_shop_ms = Date.now() - small;

    // -- the whole of it, in a file ---------------------------------------------------------------------
    const own = await client.tool("browser_performance", {
      tab_id,
      action: "memory",
      save: true,
    });
    check(
      own.isError && /profile "clean"/.test(own.text),
      "a browser that somebody else started gives no snapshot, and what does is said",
      own.text,
    );
    const apart = await open("/", { profile: "clean" });
    const saving = Date.now();
    const { result } = await client.tool(
      "browser_performance",
      { tab_id: apart, action: "memory", save: true },
      START_MS,
    );
    timings.snapshot_ms = Date.now() - saving;
    const told = result.content.map(({ text }) => text || "").join("\n");
    const [, file] = /DevTools: (.*\.heapsnapshot)$/m.exec(told) || [];
    check(
      Boolean(file) && existsSync(file),
      "a separate browser's is saved",
      told,
    );
    check(
      Boolean(file) && countInSnapshot(file, "Cart") === 100,
      "and has as many of the class as the page made",
      file ? countInSnapshot(file, "Cart") : "",
    );
    await client.tool("browser_release", {}, START_MS);
  } catch (error) {
    failure = error;
    process.stderr.write(`FAIL ${error.stack || error}\n`);
  } finally {
    await client.close();
    site.close();
    await rm(output, { recursive: true, force: true, maxRetries: 10 });
  }

  const failed = checks.filter((entry) => entry.status !== "passed");
  const report = {
    ok:
      failure === null &&
      failed.length === 0 &&
      checks.length === EXPECTED_CHECKS,
    checks,
    timings,
    error: failure ? String(failure.stack || failure) : null,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = report.ok ? 0 : 1;
  setTimeout(() => process.exit(), 500).unref();
}

await main();
