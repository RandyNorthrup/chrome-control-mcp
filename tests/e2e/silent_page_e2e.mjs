// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// Pages that never answer, in a real Chrome. The server sends one command at a time, so a page that
// kept one waiting for good used to hold up every tab for three minutes and then cost the
// connection. Two kinds are met here: a page whose next address takes the connection and says
// nothing, and a page whose own script never ends.
//
// Every check is of what the agent can still do and how long that took: the other tab is read and
// clicked while the first one is stuck, and the site says whether the click arrived.
//
// Usage: node tests/e2e/silent_page_e2e.mjs [path/to/chrome_control_mcp]
// Run it through isolated_run.mjs to drive a dedicated browser instead of the user's own.

import { existsSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { waitForExtensionAttached } from "./extension_attach.mjs";
import { McpClient } from "./mcp_client.mjs";

const EXPECTED_CHECKS = 16;
// The longest a command may take over a page that is stuck when it meets it, and once that is known.
const FIRST_MS = 28000;
const AGAIN_MS = 6000;
// A page that is slow, not stuck: its server, and its script.
const SLOW_SERVER_MS = 6000;
const SLOW_SCRIPT_MS = 8000;

const LINKS = `<!doctype html><meta charset="utf-8"><title>Links</title><h1>Links</h1>
<a href="/stalled">Stalled link</a> <a href="/slow">Slow link</a>
<button id="spin">Spin for ever</button> <button id="busy">Busy a while</button>
<button id="hit">Count me</button>
<script>
const tell = (what) => navigator.sendBeacon("/event", what);
document.getElementById("spin").addEventListener("click", () => { for (;;); });
document.getElementById("busy").addEventListener("click", () => {
  const until = Date.now() + ${SLOW_SCRIPT_MS};
  while (Date.now() < until);
  document.getElementById("busy").textContent = "Done being busy";
});
document.getElementById("hit").addEventListener("click", () => tell("hit"));
</script>`;

async function startSite() {
  const events = [];
  let late = null;
  const server = http.createServer((request, response) => {
    const html = (body) => {
      response.writeHead(200, { "content-type": "text/html" });
      response.end(body);
    };
    const { port } = server.address();
    switch (request.url) {
      case "/event":
        request.on("data", (chunk) => events.push(String(chunk)));
        request.on("end", () => response.writeHead(204).end());
        return;
      case "/stalled":
        return;
      case "/late":
        late = () => html("<title>Late</title><h1>Here at last</h1>");
        return;
      case "/slow":
        setTimeout(
          () => html("<title>Slow</title><h1>Slow but here</h1>"),
          SLOW_SERVER_MS,
        );
        return;
      case "/advert":
        html(
          '<title>Advert</title><p>Buy</p><script>setTimeout(()=>{location.href="/stalled"},300)</script>',
        );
        return;
      case "/with-advert":
        html(
          `<title>News</title><h1>Headline</h1><iframe width="300" height="100" src="http://localhost:${port}/advert"></iframe>`,
        );
        return;
      default:
        html(LINKS);
    }
  });
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    events,
    answerLate: () => late?.(),
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}

async function main() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const executable = path.resolve(
    process.argv[2] ||
      path.join(
        here,
        "..",
        "..",
        "build",
        process.platform === "win32"
          ? path.join("Release", "chrome_control_mcp.exe")
          : "chrome_control_mcp",
      ),
  );
  if (!existsSync(executable)) {
    throw new Error(`MCP executable not found: ${executable}`);
  }
  const checks = [];
  const check = (condition, name, detail = "") => {
    checks.push({ name, ok: Boolean(condition) });
    process.stderr.write(
      `${condition ? "PASS" : "FAIL"} ${name}${condition ? "" : `: ${String(detail).slice(0, 1500)}`}\n`,
    );
  };
  const site = await startSite();
  const client = new McpClient(executable);
  let failure = null;
  // The reply to a call, how long it took, and the text of the failure when none came.
  const call = async (name, args) => {
    const started = Date.now();
    let reply;
    try {
      reply = await client.tool(name, args);
    } catch (error) {
      reply = { isError: true, text: String(error.message), lost: true };
    }
    return { ...reply, ms: Date.now() - started };
  };
  const said = (reply) => `${reply.ms} ms: ${reply.text}`;
  const press = async (tab_id, name) => {
    const found = await call("browser_find", { tab_id, text: name });
    const ref = found.text.match(/\[ref=(e\d+)\]/)?.[1];
    return call("browser_click", { tab_id, ref: ref ?? "e0" });
  };
  const open = async (page) =>
    (await client.json("browser_new_tab", { url: site.url + page })).tab_id;

  try {
    await client.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "chrome-control-mcp-silent-e2e", version: "1" },
    });
    await waitForExtensionAttached((name, args) => client.tool(name, args));
    const other = await open("/other");
    // The other tab, used in full: found, clicked, and the click seen by the site.
    const otherWorks = async () => {
      const started = Date.now();
      const before = site.events.length;
      const reply = await press(other, "Count me");
      await delay(150);
      return {
        ok: !reply.isError && site.events.length === before + 1,
        ms: Date.now() - started,
        text: reply.text,
      };
    };
    // A stuck tab taken elsewhere is a tab like any other.
    const leave = async (tab_id) => {
      const went = await call("browser_navigate", {
        tab_id,
        url: `${site.url}/fresh`,
      });
      const before = site.events.length;
      const pressed = await press(tab_id, "Count me");
      await delay(150);
      return {
        ok:
          !went.isError &&
          !pressed.isError &&
          site.events.length === before + 1 &&
          went.ms < AGAIN_MS + 2000,
        text: `${said(went)} / ${said(pressed)}`,
      };
    };

    // -- a server that says nothing ---------------------------------------------------------------
    const tab_id = await open("/links");
    let reply = await press(tab_id, "Stalled link");
    check(
      !reply.lost && reply.ms < FIRST_MS && /loading/.test(reply.text),
      "a click on a link whose server says nothing is answered, and says the tab is loading",
      said(reply),
    );
    let works = await otherWorks();
    check(
      works.ok && works.ms < 2000,
      "another tab is found in, clicked and heard from at once",
      said(works),
    );
    reply = await call("browser_snapshot", { tab_id });
    check(
      reply.isError &&
        /waiting for the server/.test(reply.text) &&
        reply.ms < AGAIN_MS,
      "a look at the stuck tab says what it is waiting for, without the wait",
      said(reply),
    );
    reply = await call("browser_wait_for", {
      tab_id,
      text: "Never",
      timeout_ms: 2000,
    });
    check(
      !reply.lost && /"timed_out":true/.test(reply.text) && reply.ms < 5000,
      "a wait on it ends when it said it would",
      said(reply),
    );
    let left = await leave(tab_id);
    check(left.ok, "navigating it elsewhere makes it work again", left.text);

    reply = await call("browser_navigate", {
      tab_id,
      url: `${site.url}/late`,
    });
    check(
      !reply.lost &&
        /"load_complete":false/.test(reply.text) &&
        reply.ms < FIRST_MS,
      "a navigation to such a server is answered, and not as loaded",
      said(reply),
    );
    const waiting = call("browser_wait_for", {
      tab_id,
      text: "Here at last",
      timeout_ms: 20000,
    });
    await delay(1500);
    site.answerLate();
    reply = await waiting;
    check(
      /"satisfied":true/.test(reply.text),
      "and a wait then sees the page once the server does answer",
      said(reply),
    );

    const started = Date.now();
    const opened = await client.json("browser_new_tab", {
      url: `${site.url}/stalled`,
    });
    check(
      Number.isInteger(opened.tab_id) &&
        opened.load_complete === false &&
        Date.now() - started < FIRST_MS,
      "so is a new tab, which has its id",
      JSON.stringify(opened),
    );
    reply = await call("browser_snapshot", { tab_id: opened.tab_id });
    left = await leave(opened.tab_id);
    check(
      !reply.lost && reply.ms < AGAIN_MS && left.ok,
      "and can be looked at, and taken elsewhere",
      `${said(reply)} / ${left.text}`,
    );

    // A frame of another site doing the same holds up only itself.
    await call("browser_navigate", { tab_id, url: `${site.url}/with-advert` });
    await delay(1200);
    const looks = [];
    for (let i = 0; i < 3; i += 1) {
      looks.push(await call("browser_snapshot", { tab_id }));
    }
    check(
      looks.every((look) => look.text.includes("Headline") && look.ms < 3000) &&
        looks.slice(1).every((look) => look.ms < 1000),
      "a frame that says nothing leaves the rest of its page readable, and quickly",
      looks.map(said).join(" / "),
    );

    // -- a script that never ends --------------------------------------------------------------------
    await call("browser_navigate", { tab_id, url: `${site.url}/links` });
    reply = await press(tab_id, "Spin for ever");
    check(
      !reply.lost && reply.isError && reply.ms < FIRST_MS,
      "a click that sets off an endless script is answered, as a page that does not",
      said(reply),
    );
    works = await otherWorks();
    check(
      works.ok && works.ms < 2000,
      "another tab goes on at once here too",
      said(works),
    );
    reply = await call("browser_snapshot", { tab_id });
    check(
      reply.isError &&
        /does not answer/.test(reply.text) &&
        reply.ms < AGAIN_MS,
      "a look at the stuck tab says so, without the wait",
      said(reply),
    );
    left = await leave(tab_id);
    check(left.ok, "navigating it elsewhere ends the script", left.text);

    // -- slow is not stuck -------------------------------------------------------------------------------
    await call("browser_navigate", { tab_id, url: `${site.url}/links` });
    reply = await press(tab_id, "Busy a while");
    const after = await call("browser_find", {
      tab_id,
      text: "Done being busy",
    });
    check(
      !reply.isError && /\[ref=e\d+\]/.test(after.text),
      "a script that takes long but ends is waited for",
      `${said(reply)} / ${said(after)}`,
    );
    reply = await press(tab_id, "Slow link");
    const arrived = await call("browser_find", {
      tab_id,
      text: "Slow but here",
    });
    check(
      !reply.isError &&
        /new document/.test(reply.text) &&
        arrived.text.includes("Slow but here") &&
        !arrived.isError,
      "so is a server that takes long but answers",
      `${said(reply)} / ${said(arrived)}`,
    );
    await client.tool("browser_release", {});
  } catch (error) {
    failure = error;
    process.stderr.write(`FAIL ${error.stack || error}\n`);
  } finally {
    await client.close();
    site.close();
  }
  const report = {
    ok:
      failure === null &&
      checks.length === EXPECTED_CHECKS &&
      checks.every((entry) => entry.ok),
    checks,
    error: failure ? String(failure.stack || failure) : null,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = report.ok ? 0 : 1;
  setTimeout(() => process.exit(), 500).unref();
}

await main();
