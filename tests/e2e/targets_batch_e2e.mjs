// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// Acting on an element named in words (target), and several steps in one call (browser_batch), in
// a real Chrome. The page keeps the record of what reached it, and is asked over HTTP: a reply that
// says a button was clicked proves nothing about the button.
//
// Usage: node tests/e2e/targets_batch_e2e.mjs [path/to/chrome_control_mcp]
// Run it through isolated_run.mjs to drive a dedicated browser instead of the user's own.

import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { waitForExtensionAttached } from "./extension_attach.mjs";
import { McpClient } from "./mcp_client.mjs";

const EXPECTED_CHECKS = 13;

const PAGE = `<!doctype html><meta charset="utf-8"><title>Targets</title>
<h1>Orders</h1>
<section aria-label="Order 17"><button data-id="delete-17">Delete</button></section>
<section aria-label="Order 18"><button data-id="delete-18">Delete</button></section>
<button data-id="save">Save</button> <button data-id="save-as">Save as template</button>
<form>
  <label>Email <input name="email"></label>
  <label>Country <select name="country"><option>Chile<option>Peru</select></label>
  <label><input type="checkbox" name="terms"> I accept the terms</label>
  <button data-id="submit" type="submit">Create order</button>
</form>
<label>Attach report <input type="file"></label>
<div id="log" role="region" aria-label="Log lines" tabindex="0" style="height:60px;overflow:auto">
  <div style="height:900px">First line</div>
</div>
<button data-id="open">Open details</button>
<div id="later"></div>
<div style="height:3000px"></div>
<button data-id="bottom">Archive everything</button>
<iframe title="Payment" src="FRAME" width="400" height="80"></iframe>
<script>
const send = (event) => navigator.sendBeacon("/event", JSON.stringify(event));
document.addEventListener("click", (e) => {
  const id = e.target.dataset && e.target.dataset.id;
  if (id) send({ click: id, trusted: e.isTrusted });
});
document.querySelector("form").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = e.target;
  send({ submit: [f.email.value, f.country.value, f.terms.checked] });
});
document.querySelector('[type="file"]').addEventListener("change", async (e) => {
  const file = e.target.files[0];
  send({ file: [file.name, await file.text()] });
});
document.getElementById("log").addEventListener(
  "scroll",
  (e) => send({ scrolled: e.target.scrollTop > 0 }),
  { once: true },
);
document.querySelector('[data-id="open"]').addEventListener("click", () => {
  setTimeout(() => {
    document.getElementById("later").innerHTML =
      '<button data-id="confirm">Confirm shipment</button>';
  }, 700);
});
</script>`;
const FRAME = `<!doctype html><title>Pay</title><button>Pay now</button><script>
document.querySelector("button").addEventListener("click", (e) =>
  navigator.sendBeacon("/event", JSON.stringify({ click: "pay", trusted: e.isTrusted })));
</script>`;

// The page and its cross-site frame, and what they say happened to them, in order.
async function startSite() {
  const events = [];
  const server = http.createServer((request, response) => {
    if (request.url === "/event") {
      let body = "";
      request.on("data", (chunk) => {
        body += chunk;
      });
      request.on("end", () => {
        events.push(JSON.parse(body));
        response.writeHead(204).end();
      });
      return;
    }
    const { port } = server.address();
    response.writeHead(200, { "content-type": "text/html" });
    response.end(
      request.url === "/frame"
        ? FRAME
        : PAGE.replace("FRAME", `http://localhost:${port}/frame`),
    );
  });
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    // The events since the last call, once @p count have come or a second has passed.
    async since(count) {
      const deadline = Date.now() + 1000;
      while (events.length < count && Date.now() < deadline) {
        await delay(20);
      }
      return JSON.stringify(events.splice(0));
    },
    close: () => server.close(),
  };
}

async function main() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const root = path.resolve(here, "../..");
  const executable = path.resolve(
    process.argv[2] ||
      (process.platform === "win32"
        ? path.join(root, "build", "Release", "chrome_control_mcp.exe")
        : path.join(root, "build", "chrome_control_mcp")),
  );
  if (!existsSync(executable)) {
    throw new Error(`Server executable not found: ${executable}`);
  }
  const checks = [];
  const check = (condition, name, detail) => {
    checks.push({
      check: name,
      status: condition ? "passed" : "failed",
      ...(condition ? {} : { detail: String(detail).slice(0, 2000) }),
    });
    if (!condition) {
      process.stderr.write(`FAIL ${name}: ${detail}\n`);
    }
  };
  const site = await startSite();
  const since = (count) => site.since(count);
  const client = new McpClient(executable);
  let failure = null;
  try {
    await client.request("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "chrome-control-mcp-targets-e2e", version: "1" },
    });
    await waitForExtensionAttached((name, args) => client.tool(name, args));
    const opened = await client.json("browser_new_tab", { url: site.url });
    const tab_id = opened.tab_id ?? opened.tabId;
    const call = (name, args) => client.tool(name, { tab_id, ...args });

    let reply = await call("browser_click", { target: "Save button" });
    let seen = await since(1);
    check(
      !reply.isError && seen === '[{"click":"save","trusted":true}]',
      "a click by name reaches the one button with that name, as the user's would",
      `${reply.text} ${seen}`,
    );

    // A model names an element as the outline did.
    const outline = (await call("browser_snapshot", {})).text;
    const line = outline.match(/button "Save as template"/)?.[0];
    reply = await call("browser_click", { target: line });
    seen = await since(1);
    check(
      seen === '[{"click":"save-as","trusted":true}]',
      "the words of an outline's own line name its element",
      `${line}: ${reply.text} ${seen}`,
    );

    const directory = await mkdtemp(path.join(os.tmpdir(), "targets-"));
    try {
      const file = path.join(directory, "report.txt");
      await writeFile(file, "42 orders");
      reply = await call("browser_upload", {
        target: "Attach report",
        paths: [file],
      });
      seen = await since(1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
    check(
      seen === '[{"file":["report.txt","42 orders"]}]',
      "a file goes into the input named by its label",
      `${reply.text} ${seen}`,
    );

    reply = await call("browser_scroll", {
      target: "Log lines",
      direction: "down",
    });
    seen = await since(1);
    check(
      seen === '[{"scrolled":true}]',
      "a scrolling box inside the page is scrolled by its name",
      `${reply.text} ${seen}`,
    );

    reply = await call("browser_click", { target: "Delete" });
    seen = await since(1);
    check(
      reply.isError &&
        seen === "[]" &&
        reply.text.includes("Order 17") &&
        reply.text.includes("Order 18"),
      "two buttons of one name are listed with where they are, and neither is clicked",
      `${reply.text} ${seen}`,
    );
    const second = reply.text.match(
      /button "Delete" \[ref=(e\d+)\]\n[^\n]*Order 18/,
    )?.[1];
    reply = await call("browser_click", { ref: second });
    seen = await since(1);
    check(
      seen === '[{"click":"delete-18","trusted":true}]',
      "a ref from that list clicks the one it stands beside",
      `${second} ${reply.text} ${seen}`,
    );

    reply = await call("browser_click", { target: "Archive everything" });
    seen = await since(1);
    check(
      seen === '[{"click":"bottom","trusted":true}]',
      "a target below the fold is scrolled to and clicked",
      `${reply.text} ${seen}`,
    );

    reply = await call("browser_click", { target: "Pay now" });
    seen = await since(1);
    check(
      seen === '[{"click":"pay","trusted":true}]',
      "a target inside a cross-site iframe is clicked",
      `${reply.text} ${seen}`,
    );

    reply = await call("browser_fill_form", {
      fields: [
        { target: "Email", value: "ana@example.test" },
        { target: "Country", value: "Peru" },
        { target: "I accept the terms", value: "true" },
      ],
      submit_target: "Create order",
    });
    seen = await since(2);
    check(
      seen.includes('{"submit":["ana@example.test","Peru",true]}'),
      "a form is filled and sent by its labels in one call",
      `${reply.text} ${seen}`,
    );

    // What the first step brings up is what the second is for, 700 ms later.
    reply = await call("browser_batch", {
      steps: [
        { tool: "browser_click", arguments: { target: "Open details" } },
        { tool: "browser_click", arguments: { target: "Confirm shipment" } },
        { tool: "browser_read", arguments: { format: "text" } },
      ],
    });
    seen = await since(2);
    check(
      !reply.isError &&
        seen ===
          '[{"click":"open","trusted":true},{"click":"confirm","trusted":true}]',
      "a batch acts on what its own earlier step brings up",
      `${reply.text} ${seen}`,
    );

    reply = await call("browser_batch", {
      steps: [
        { tool: "browser_click", arguments: { target: "Save button" } },
        { tool: "browser_click", arguments: { target: "Delete" } },
        { tool: "browser_click", arguments: { target: "Archive everything" } },
      ],
    });
    seen = await since(2);
    check(
      reply.isError && seen === '[{"click":"save","trusted":true}]',
      "a batch stops at the step that fails",
      `${reply.text} ${seen}`,
    );

    reply = await call("browser_batch", {
      steps: [
        { tool: "browser_click", arguments: { target: "Save button" } },
        { tool: "browser_clik", arguments: {} },
      ],
    });
    seen = await since(1);
    check(
      reply.isError && seen === "[]",
      "a batch with a step that could never work does none of it",
      `${reply.text} ${seen}`,
    );

    const started = Date.now();
    reply = await call("browser_click", { target: "Refund order" });
    const waited = Date.now() - started;
    seen = await since(1);
    check(
      reply.isError && seen === "[]" && waited > 2500 && waited < 8000,
      "a target the page never shows is given up on in seconds, naming the nearest",
      `${waited} ms: ${reply.text} ${seen}`,
    );
    await client.tool("browser_release", { tab_id });
  } catch (error) {
    failure = error;
    process.stderr.write(`FAIL ${error.stack || error}\n`);
  } finally {
    await client.close();
    site.close();
  }

  const failed = checks.filter((entry) => entry.status !== "passed");
  const report = {
    ok:
      failure === null &&
      failed.length === 0 &&
      checks.length === EXPECTED_CHECKS,
    checks,
    error: failure ? String(failure.stack || failure) : null,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = report.ok ? 0 : 1;
  setTimeout(() => process.exit(), 500).unref();
}

await main();
