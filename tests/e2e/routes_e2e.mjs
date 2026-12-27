// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// Requests blocked or answered in the server's place (browser_route), and what a page's change is
// reported as (snapshot_filter "changes"), in a real Chrome. The site keeps the record of every
// request that reached it, and the page tells it what it was handed instead: a rule that says it
// was used proves neither.
//
// Usage: node tests/e2e/routes_e2e.mjs [path/to/chrome_control_mcp]
// Run it through isolated_run.mjs to drive a dedicated browser instead of the user's own.

import { existsSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { waitForExtensionAttached } from "./extension_attach.mjs";
import { McpClient } from "./mcp_client.mjs";

const EXPECTED_CHECKS = 24;
const TICKS = 150;
// 1x1 GIF.
const PIXEL = Buffer.from(
  "R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==",
  "base64",
);

const SCRIPT = `
const tell = (event) => navigator.sendBeacon("/event", JSON.stringify(event));
const ask = async (name, url, options) => {
  let got;
  try {
    const response = await fetch(url, options);
    got = response.status + " " + (await response.text());
    const total = response.headers.get("x-total");
    if (total) got += " of " + total;
  } catch (error) {
    got = error.name;
  }
  tell({ [name]: got });
  return got;
};
const on = (id, act) => document.getElementById(id)?.addEventListener("click", act);
on("items", () => ask("items", "/api/items"));
on("add", () => ask("add", "/api/items", { method: "POST", body: "one more" }));
on("remote", () =>
  ask("remote", OTHER + "/api/remote", {
    method: "PUT", headers: { "x-key": "1" }, body: "secret" }));
on("ticks", async () => {
  let done = 0;
  for (let i = 0; i < ${TICKS}; i++) {
    if ((await (await fetch("/api/tick?" + i)).text()) === "ticked") done++;
  }
  tell({ ticks: done });
});
on("worker", () => {
  new Worker("/ask.js").onmessage = (e) => tell({ worker: e.data });
});
on("clock", () => setInterval(() => fetch("/api/clock").catch(() => {}), 50));
on("notice", () => {
  document.getElementById("status").textContent = "Order saved";
  document.getElementById("draft").remove();
});
`;
const page = (body) =>
  `<!doctype html><meta charset="utf-8"><title>Routes</title>${body}<script src="/page.js"></script>`;
const PAGE = page(`<h1>Orders</h1>
<button id="items">Load items</button> <button id="add">Add item</button>
<button id="remote">Save remotely</button>
<button id="worker">Ask in a worker</button>
<button id="ticks">Tick</button> <button id="clock">Start clock</button>
<main><button id="notice">Save order</button><p id="status">Not saved</p>
<section id="draft" aria-label="Draft"><button>Discard draft</button></section></main>
<ul>${Array.from({ length: 60 }, (_, i) => `<li><a href="#${i}">Order ${i}</a></li>`).join("")}</ul>
<iframe title="Payment" src="FRAME" width="400" height="80"></iframe>`);
const GALLERY = `<!doctype html><title>Gallery</title><img src="/picture.gif">
<script>const OTHER = "";${SCRIPT}
onload = () => tell({ picture: document.images[0].naturalWidth ? "shown" : "missing" });</script>`;
const FRAME = `<!doctype html><title>Pay</title><button>Pay now</button>
<button id="again">Ask again</button>
<script>const OTHER = "";${SCRIPT} ask("frame", "/api/frame");
on("again", () => ask("frame", "/api/frame"));</script>`;
const WORKER_PAGE = `<!doctype html><title>Worker</title><button id="items">Load items</button>
<script>const OTHER = "";${SCRIPT}
navigator.serviceWorker.addEventListener("controllerchange", () => tell({ worker: "ready" }));
navigator.serviceWorker.register("/worker/sw.js");</script>`;
const WORKER = `
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(clients.claim()));
self.addEventListener("fetch", (e) => {
  if (e.request.url.includes("/api/")) e.respondWith(new Response("from the worker"));
});`;

// The site, on two names that are two sites to Chrome. What reached it, and what its pages say.
async function startSite() {
  const events = [];
  const asked = [];
  const server = http.createServer((request, response) => {
    const { port } = server.address();
    const { pathname } = new URL(request.url, "http://a");
    const other = `http://localhost:${port}`;
    const send = (status, type, body, headers = {}) =>
      response
        .writeHead(status, { "content-type": type, ...headers })
        .end(body);
    if (pathname === "/event") {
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
    asked.push(`${request.method} ${pathname}`);
    request.resume();
    if (pathname === "/") {
      send(200, "text/html", PAGE.replace("FRAME", `${other}/frame`));
    } else if (pathname === "/page.js") {
      send(200, "text/javascript", `const OTHER = "${other}";${SCRIPT}`);
    } else if (pathname === "/ask.js") {
      // A worker of a worker, so both are held to the rules and neither is left waiting.
      send(
        200,
        "text/javascript",
        'new Worker("/ask-inner.js").onmessage = (e) => postMessage(e.data);',
      );
    } else if (pathname === "/ask-inner.js") {
      send(
        200,
        "text/javascript",
        'fetch("/api/worker").then((r) => r.text()).then(postMessage);',
      );
    } else if (pathname === "/frame") {
      send(200, "text/html", FRAME);
    } else if (pathname === "/gallery") {
      send(200, "text/html", GALLERY);
    } else if (pathname === "/worker/") {
      send(200, "text/html", WORKER_PAGE);
    } else if (pathname === "/worker/sw.js") {
      send(200, "text/javascript", WORKER);
    } else if (pathname === "/picture.gif") {
      send(200, "image/gif", PIXEL, { "cache-control": "max-age=3600" });
    } else if (pathname === "/private") {
      if (request.headers.authorization) {
        send(
          200,
          "text/html",
          page('<h1>Private area</h1><button id="items">Load items</button>'),
        );
      } else {
        send(401, "text/plain", "no", {
          "www-authenticate": 'Basic realm="r"',
        });
      }
    } else if (pathname === "/api/tick") {
      send(200, "text/plain", "ticked");
    } else {
      send(200, "text/plain", "from the server");
    }
  });
  await new Promise((resolve) => {
    server.listen(0, resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    other: `http://localhost:${server.address().port}`,
    // What the page has said since the last call, once it has said something about @p name.
    async told(name, wait = 5000) {
      const deadline = Date.now() + wait;
      while (!events.some((event) => name in event) && Date.now() < deadline) {
        await delay(20);
      }
      const found = events.find((event) => name in event);
      events.length = 0;
      return found ? found[name] : "(nothing)";
    },
    // The requests for @p part of an address that got here since the last call.
    reached(part) {
      const found = asked.filter((entry) => entry.includes(part));
      asked.length = 0;
      return found.join(", ");
    },
    close: () => {
      server.closeAllConnections();
      server.close();
    },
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
  const client = new McpClient(executable);
  let failure = null;
  try {
    await client.request("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "chrome-control-mcp-routes-e2e", version: "1" },
    });
    await waitForExtensionAttached((name, args) => client.tool(name, args));
    const opened = await client.json("browser_new_tab", { url: site.url });
    const tab_id = opened.tab_id ?? opened.tabId;
    const call = (name, args) => client.tool(name, { tab_id, ...args });
    const route = async (args) => {
      const reply = await call("browser_route", args);
      if (reply.isError) {
        throw new Error(`browser_route ${JSON.stringify(args)}: ${reply.text}`);
      }
      return JSON.parse(reply.text);
    };
    const press = (target) => call("browser_click", { target });
    const reload = () => call("browser_reload", {});
    await site.told("frame");

    // Nothing is in the way before a rule is made.
    await press("Load items");
    let told = await site.told("items");
    let reached = site.reached("/api/items");
    check(
      told === "200 from the server" && reached === "GET /api/items",
      "without a rule the server answers",
      `${told} | ${reached}`,
    );

    await route({
      action: "respond",
      url: "*/api/items",
      method: "GET",
      status: 503,
      body: '{"error":"busy"}',
      headers: { "x-total": "9" },
    });
    await press("Load items");
    told = await site.told("items");
    reached = site.reached("/api/");
    check(
      told === '503 {"error":"busy"} of 9' && reached === "",
      "a rule answers the page with its status, body and headers, and the server is not asked",
      `${told} | ${reached}`,
    );
    const log = (await call("browser_network", { url_contains: "/api/items" }))
      .text;
    check(
      JSON.parse(log).requests.at(-1).routed === "answered" &&
        JSON.parse(log).requests.at(-1).status === 503 &&
        !JSON.parse(log).requests[0].routed,
      "the network log says which answers were not the server's",
      log,
    );
    await press("Add item");
    told = await site.told("add");
    reached = site.reached("/api/items");
    check(
      told === "200 from the server" && reached === "POST /api/items",
      "a rule for GET leaves a POST to the same address alone",
      `${told} | ${reached}`,
    );

    // The newest rule decides, for as many uses as it was given.
    await route({ action: "block", url: `${site.url}/api/items`, times: 1 });
    await press("Load items");
    const first = await site.told("items");
    await press("Load items");
    told = await site.told("items");
    check(
      first === "TypeError" && told.startsWith("503") && !site.reached("/api/"),
      "a newer rule comes first and stops after the times it was given",
      `${first} | ${told}`,
    );

    await press("Ask in a worker");
    const beside = await site.told("worker");
    await route({ action: "respond", url: "*/api/worker", body: "by rule" });
    site.reached("");
    await press("Ask in a worker");
    told = await site.told("worker");
    reached = site.reached("/api/worker");
    check(
      beside === "from the server" && told === "by rule" && reached === "",
      "a worker runs as ever beside a rule, and is held to one about what it asks for",
      `${beside} | ${told} | ${reached}`,
    );

    // Across sites a browser asks leave first; the server must see neither request.
    await route({
      action: "respond",
      url: `${site.other}/api/remote`,
      method: "PUT",
      body: '{"saved":true}',
    });
    await press("Save remotely");
    told = await site.told("remote");
    reached = site.reached("/api/remote");
    check(
      told === '200 {"saved":true}' && reached === "",
      "a request to another site is answered along with its preflight",
      `${told} | ${reached}`,
    );

    // Documents and scripts are never written, and rules outlast the page.
    await route({ action: "respond", url: "*", body: "no" });
    site.reached("");
    await reload();
    reached = site.reached("");
    let rules = await route({ action: "list" });
    check(
      reached.includes("GET /,") &&
        reached.includes("GET /page.js") &&
        reached.includes("GET /frame") &&
        rules.routes.at(-1).not_answered >= 3,
      "a rule for everything leaves documents and scripts to the server, and says so",
      `${reached} | ${JSON.stringify(rules)}`,
    );
    await route({ action: "clear", route_id: rules.routes.at(-1).route_id });
    // The page's own reports of what it got are requests too, so not for these.
    await route({ action: "respond", url: "*/api/frame", body: "by rule" });
    const framed = [];
    for (let i = 0; i < 5; i += 1) {
      await reload();
      framed.push(await site.told("frame"));
    }
    reached = site.reached("/api/frame");
    check(
      framed.every((got) => got === "200 by rule") && reached === "",
      "a frame of another site is held to the rules from its first request",
      `${framed} | ${reached}`,
    );
    await press("Load items");
    told = await site.told("items");
    check(
      told.startsWith("503"),
      "rules outlast a reload, and one is cleared without the others",
      told,
    );

    const logged = JSON.parse(
      (await call("browser_network", { url_contains: "/api/frame" })).text,
    ).requests.at(-1);
    check(
      logged?.routed === "answered" && Boolean(logged.frame_id),
      "the network log has what a frame of another site asked for",
      JSON.stringify(logged),
    );

    rules = await route({ action: "clear" });
    await reload();
    const frame_again = await site.told("frame");
    await press("Load items");
    told = await site.told("items");
    reached = site.reached("/api/");
    check(
      rules.active === 0 &&
        told === "200 from the server" &&
        frame_again === "200 from the server" &&
        reached.includes("GET /api/items"),
      "once cleared, everything reaches the server again",
      `${told} | ${frame_again} | ${reached}`,
    );

    const { frames: shown_frames } = JSON.parse(
      (await call("browser_frames", {})).text,
    );
    const pay = shown_frames.find((entry) => entry.url.includes("/frame"));
    await call("browser_click", { target: "Ask again" });
    await site.told("frame");
    const asked = JSON.parse(
      (await call("browser_network", { url_contains: "/api/frame" })).text,
    ).requests.at(-1);
    const whole = (
      await call("browser_network", { request_id: asked.request_id })
    ).text;
    check(
      asked.frame_id === pay.frame_id && whole.includes("from the server"),
      "and the answer it got, with no rule about it",
      `${JSON.stringify(asked)} | ${whole}`,
    );

    // A picture Chrome has in its cache, on a page that shows it by itself. No rule was there when
    // it was loaded.
    const gallery = async (visit) => {
      await call("browser_navigate", { url: `${site.url}/gallery?${visit}` });
      return site.told("picture");
    };
    await gallery(1);
    const cached = await gallery(2);
    await route({ action: "block", url: "*", resource_type: "image" });
    site.reached("");
    told = await gallery(3);
    check(
      cached === "shown" && told === "missing" && !site.reached("picture"),
      "a blocked picture is not shown, though Chrome had it cached",
      `${cached} | ${told}`,
    );
    await route({ action: "clear" });

    // What would let a rule do more than answer data.
    const refusals = [];
    for (const [args, reason] of [
      [{ body: "<script>1</script>", content_type: "text/html" }, "could run"],
      [{ body: "1", content_type: "text/javascript" }, "could run"],
      [{ body: "1", resource_type: "script" }, "would run as the site"],
      [{ body: "1", resource_type: "document" }, "would run as the site"],
      [{ headers: { "Set-Cookie": "a=1" } }, "set-cookie"],
      [{ headers: { a: "1\r\nset-cookie: b=1" } }, "one line"],
      [{ status: 302, headers: { location: "https://evil.test" } }, "redirect"],
    ]) {
      const reply = await call("browser_route", {
        action: "respond",
        url: "*/api/items",
        ...args,
      });
      if (!reply.isError || !reply.text.includes(reason)) {
        refusals.push(`${JSON.stringify(args)}: ${reply.text}`);
      }
    }
    rules = await route({ action: "list" });
    check(
      refusals.length === 0 && rules.routes.length === 0,
      "a rule cannot send a page something to run, a cookie, or a redirect",
      refusals.join("\n"),
    );

    // A page whose service worker answers for it.
    await call("browser_navigate", { url: `${site.url}/worker/` });
    await site.told("worker");
    await press("Load items");
    const worker = await site.told("items");
    await route({ action: "respond", url: "*/api/items", body: "by rule" });
    await press("Load items");
    told = await site.told("items");
    await route({ action: "clear" });
    await press("Load items");
    const worker_again = await site.told("items");
    check(
      worker === "200 from the worker" &&
        told === "200 by rule" &&
        worker_again === "200 from the worker",
      "rules hold on a page with a service worker, which has it back afterwards",
      `${worker} | ${told} | ${worker_again}`,
    );

    // Rules beside armed credentials, which end with the page they were for.
    await route({ action: "respond", url: "*/api/items", body: "by rule" });
    await call("browser_http_auth", {
      username: "u",
      password: "p",
      origin: site.url,
    });
    const went = await call("browser_navigate", { url: `${site.url}/private` });
    const shown = (await call("browser_read", {})).text;
    await press("Load items");
    told = await site.told("items");
    check(
      shown.includes("Private area") && told === "200 by rule",
      "rules and HTTP credentials work side by side",
      `${went.text} | ${shown} | ${told}`,
    );
    await route({ action: "clear" });

    // Credentials given before anything is open, as an agent does that knows where it is going.
    const blank = (await client.json("browser_new_tab", {})).tab_id;
    const early = await client.tool("browser_http_auth", {
      tab_id: blank,
      username: "u",
      password: "p",
      origin: site.url,
    });
    await client.tool("browser_navigate", {
      tab_id: blank,
      url: `${site.url}/private`,
    });
    const area = await client.tool("browser_read", { tab_id: blank });
    check(
      !early.isError && area.text.includes("Private area"),
      "a blank tab takes credentials for the site it is about to open",
      `${early.text} | ${area.text}`,
    );
    await client.tool("browser_close_tab", { tab_id: blank });

    // Every request is held, and let go, while a command is inside a frame of another site.
    await call("browser_navigate", { url: site.url });
    await site.told("frame");
    const frames = JSON.parse((await call("browser_frames", {})).text);
    const frame_id = frames.frames.find((entry) =>
      entry.url.includes("/frame"),
    )?.frame_id;
    await call("browser_http_auth", { username: "u", password: "p" });
    await press("Tick");
    let looks = 0;
    const ticking = site.told("ticks", 20000);
    while ((await Promise.race([ticking, delay(1)])) === undefined) {
      const reply = await call("browser_snapshot", { frame_id });
      looks += reply.text.includes("Pay now") ? 1 : 0;
    }
    told = await ticking;
    check(
      told === TICKS && looks > 3,
      "no request is left hanging while a frame of another site is looked at",
      `${told} of ${TICKS}, ${looks} looks`,
    );
    await call("browser_http_auth", { clear: true });

    // What changed.
    await call("browser_snapshot", {});
    let reply = await call("browser_click", {
      target: "Save order",
      snapshot: true,
      snapshot_filter: "changes",
    });
    check(
      !reply.isError &&
        reply.text.includes("Order saved") &&
        /^- region "Draft" \[ref=e\d+\] and 1 in it$/m.test(reply.text) &&
        !reply.text.includes("Order 7") &&
        reply.text.length < 700,
      "a click says what it changed, and nothing else",
      reply.text,
    );
    reply = await call("browser_snapshot", { filter: "changes" });
    check(
      reply.text.includes("nothing changed since the last look"),
      "a second look at the same page finds no change",
      reply.text,
    );
    await reload();
    await site.told("frame");
    reply = await call("browser_snapshot", { filter: "changes" });
    check(
      reply.text.includes("Order 7") &&
        !reply.text.includes("since the last look"),
      "a page loaded anew is shown whole",
      reply.text,
    );

    // The tab goes back to the user as it was.
    await route({ action: "respond", url: "*/api/clock", body: "stopped" });
    await press("Start clock");
    await delay(500);
    reached = site.reached("/api/clock");
    rules = await route({ action: "list" });
    check(
      reached === "" && rules.routes[0].hits > 3,
      "a rule is counted every time it is used",
      `${reached} | ${JSON.stringify(rules)}`,
    );
    await client.tool("browser_release", { tab_id, keep_open: true });
    // A page nobody is looking at has its timers run once a second.
    await delay(3000);
    reached = site.reached("/api/clock");
    check(
      reached.split(", ").length >= 2,
      "a tab handed back asks its server again",
      reached,
    );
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
