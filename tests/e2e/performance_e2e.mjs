// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// What browser_performance says of a page, held against what the page itself measured with the
// browser's own PerformanceObserver and against what the server knows of how it served it: a tool that
// reports times nobody checks may as well make them up.
//
// The page is slow in known ways: a style sheet that takes 300 ms, a picture that takes 400, a script
// that computes for 130 ms, another site's that does for 70, a frame of another site that does for 60 in
// a process of its own, a banner that pushes everything down at 900 ms, and a button whose handler takes
// 90 ms.
//
// Usage: node tests/e2e/performance_e2e.mjs [path/to/chrome_control_mcp]
// Run it through isolated_run.mjs to drive a dedicated browser instead of the user's own.

import { existsSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import { waitForExtensionAttached } from "./extension_attach.mjs";
import { McpClient } from "./mcp_client.mjs";

const EXPECTED_CHECKS = 22;
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");

const HTML_MS = 150;
const SHEET_MS = 300;
const PICTURE_MS = 400;
const SCRIPT_MS = 130;
const WIDGET_MS = 70;
const HANDLER_MS = 90;
const LATE_MS = 700;
// Chrome gives a page its paint times in steps of 4 ms and the length of an event in steps of 8, to the
// frame that showed it; the trace has them as they were.
const TOLERANCE_MS = 10;
const BADGE = "__chrome_control_mcp_control_badge__";

const compute = (name, ms) =>
  `function ${name}(){const t=performance.now();let s=0;while(performance.now()-t<${ms})s+=Math.random();return s;}`;
// What the page knows of itself, sent when its "Tell" button is clicked.
const TELL = `<button id="tell">Tell</button><script>
const events=[];
new PerformanceObserver((l)=>events.push(...l.getEntries())).observe({type:"event",durationThreshold:16,buffered:true});
const kept=(type)=>new Promise((done)=>{const all=[];const o=new PerformanceObserver((l)=>all.push(...l.getEntries()));
  o.observe({type,buffered:true});setTimeout(()=>{all.push(...o.takeRecords());o.disconnect();done(all);},100);});
document.getElementById("tell").addEventListener("click",async()=>{
  const [lcp,shifts,tasks]=await Promise.all(["largest-contentful-paint","layout-shift","longtask"].map(kept));
  const [nav]=performance.getEntriesByType("navigation");
  await fetch("/own",{method:"POST",body:JSON.stringify({
    ttfb:nav.responseStart,dcl:nav.domContentLoadedEventEnd,load:nav.loadEventEnd,
    fcp:performance.getEntriesByName("first-contentful-paint")[0]?.startTime,
    lcp:lcp.map((e)=>({at:e.startTime,id:e.element&&e.element.id,url:e.url})),
    shifts:shifts.filter((e)=>!e.hadRecentInput).map((e)=>({at:e.startTime,value:e.value})),
    tasks:tasks.map((e)=>({at:e.startTime,ms:e.duration})),
    clicks:events.filter((e)=>e.interactionId&&e.target&&e.target.id==="go").map((e)=>e.duration),
    early:window.early,badge:Boolean(document.getElementById("${BADGE}"))})});
});
</script>`;
const pages = (other) => ({
  "/": [
    HTML_MS,
    "text/html",
    `<!doctype html><meta charset="utf-8"><title>Slow shop</title>
<link rel="stylesheet" href="/slow.css"><h1>Shop</h1>
<img id="hero" alt="Red boots" src="/hero.png" width="700" height="420">
<button id="go">Go</button><p id="said"></p>${TELL}
<script src="/app.js"></script><script async src="${other}/widget.js"></script>
<iframe src="${other}/frame"></iframe>
<script>setTimeout(()=>{const d=document.createElement("div");d.id="banner";d.style.height="120px";document.body.prepend(d);},900)</script>`,
  ],
  "/slow.css": [SHEET_MS, "text/css", "h1{color:#a00}"],
  "/hero.png": [
    PICTURE_MS,
    "image/png",
    readFileSync(path.join(root, "browser/extension/icons/icon128.png")),
  ],
  "/app.js": [
    0,
    "text/javascript",
    `${compute("priceEverything", SCRIPT_MS)}\npriceEverything();\n${compute("addToCart", HANDLER_MS)}
document.getElementById("go").addEventListener("click",()=>{addToCart();document.getElementById("said").textContent="Added";});`,
  ],
  "/widget.js": [
    0,
    "text/javascript",
    `${compute("drawWidget", WIDGET_MS)}\ndrawWidget();`,
  ],
  "/frame": [
    0,
    "text/html",
    `<!doctype html><p>Ad</p><script>${compute("inTheFrame", 60)}\ninTheFrame();</script>`,
  ],
  // Nothing to see until its script has run, as with many an application.
  "/late": [
    0,
    "text/html",
    `<!doctype html><meta charset="utf-8"><title>Late</title><div id="app"></div>
<script>setTimeout(()=>{window.early=Boolean(document.getElementById("${BADGE}"));},${LATE_MS - 100});
setTimeout(()=>{document.getElementById("app").innerHTML="<h1>Welcome back</h1>";},${LATE_MS});</script>
<div style="opacity:0">${TELL}</div>`,
  ],
  "/elsewhere": [
    0,
    "text/html",
    `<!doctype html><title>Elsewhere</title><script>setInterval(function privateMatter(){fetch("/ping?private-matter")},100)</script>`,
  ],
});

async function startSite() {
  const asked = [];
  const told = [];
  const server = http.createServer((request, response) => {
    const { port } = server.address();
    const [where] = request.url.split("?");
    if (where === "/own") {
      let body = "";
      request.on("data", (chunk) => {
        body += chunk;
      });
      request.on("end", () => {
        told.push(JSON.parse(body));
        response.writeHead(204).end();
      });
      return;
    }
    if (where !== "/ping") {
      asked.push(where);
    }
    const [wait, type, body] = pages(`http://localhost:${port}`)[where] || [
      0,
      "text/plain",
      "",
    ];
    setTimeout(() => {
      response.writeHead(200, {
        "content-type": type,
        "cache-control": "max-age=600",
      });
      response.end(body);
    }, wait);
  });
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    asked,
    told,
    close: () => server.close(),
  };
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
  const checks = [];
  let measuringCost = null;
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
  const near = (a, b, by = TOLERANCE_MS) =>
    Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= by;
  const site = await startSite();
  const client = new McpClient(executable);
  let failure = null;
  try {
    await client.request("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "chrome-control-mcp-performance-e2e", version: "1" },
    });
    await waitForExtensionAttached((name, args) => client.tool(name, args));
    const elsewhere = await client.json("browser_new_tab", {
      url: `${site.url}/elsewhere`,
    });
    const opened = await client.json("browser_new_tab", {
      url: `${site.url}/`,
    });
    const tab_id = opened.tab_id ?? opened.tabId;
    const call = (name, args = {}) => client.tool(name, { tab_id, ...args });
    const measure = (args = {}) =>
      client.json("browser_performance", { tab_id, ...args });
    // What the page says of itself, once it is asked.
    const own = async () => {
      const before = site.told.length;
      const reply = await call("browser_click", { target: "Tell button" });
      const until = Date.now() + 5000;
      while (site.told.length === before && Date.now() < until) {
        await new Promise((resolve) => {
          setTimeout(resolve, 20);
        });
      }
      if (site.told.length === before) {
        throw new Error(`The page told nothing: ${reply.text}`);
      }
      return site.told.at(-1);
    };

    // -- a load -----------------------------------------------------------------------------------
    site.asked.length = 0;
    const load = await measure({ save_trace: true });
    const served = [...site.asked];
    let page = await own();
    const { metrics } = load;
    check(
      near(metrics.ttfb_ms, page.ttfb) && metrics.ttfb_ms >= HTML_MS,
      "the first byte came when the page and the server say",
      [metrics, page.ttfb],
    );
    check(
      near(metrics.fcp_ms, page.fcp) && metrics.fcp_ms >= HTML_MS + SHEET_MS,
      "the first paint is the page's own, held up by its style sheet",
      [metrics, page.fcp],
    );
    const last = page.lcp.at(-1);
    check(
      near(metrics.lcp_ms, last.at) && last.id === "hero",
      "the largest paint is at the page's own time",
      [metrics, page.lcp],
    );
    check(
      near(metrics.dom_content_loaded_ms, page.dcl) &&
        near(metrics.load_ms, page.load),
      "the document was ready and loaded when the page says",
      [metrics, page.dcl, page.load],
    );
    const shifted = page.shifts.reduce((sum, { value }) => sum + value, 0);
    check(
      near(metrics.cls, shifted, 0.001) && shifted > 0.01,
      "the shifts add up to the page's own",
      [metrics, page.shifts],
    );
    const long = page.tasks.filter(({ at }) => at < load.over_ms);
    const blocks = (tasks) =>
      tasks.reduce((sum, { at, ms }) => {
        const from = Math.max(at, page.fcp);
        return sum + Math.max(0, at + ms - from - 50);
      }, 0);
    // A page is not told of a task that no document of its had a part in, which holds it up as well.
    const { longest = [] } = load.main_thread;
    const seenByBoth = ({ at_ms, ms }) =>
      long.some((task) => near(task.at, at_ms) && near(task.ms, ms));
    const others = longest
      .filter((task) => !seenByBoth(task))
      .map(({ at_ms: at, ms }) => ({ at, ms }));
    check(
      long.length > 0 &&
        longest.length - others.length === long.length &&
        near(
          metrics.tbt_ms,
          blocks([...long, ...others]),
          TOLERANCE_MS * longest.length,
        ),
      "the long tasks are the ones the page saw, and block for as long",
      [metrics, load.main_thread, page.tasks],
    );
    const paint = load.largest_paint;
    const phases = Object.values(paint.phases).reduce((a, b) => a + b, 0);
    check(
      /^img#hero "Red boots"$/.test(paint.element) &&
        paint.url.endsWith("/hero.png") &&
        paint.phases.load_ms >= PICTURE_MS &&
        near(phases, metrics.lcp_ms, 3),
      "the largest paint names its picture, and its phases add up to its time",
      paint,
    );
    const script = load.scripts.find(({ url }) => url.endsWith("/app.js"));
    const widget = load.scripts.find(({ url }) => url.endsWith("/widget.js"));
    check(
      near(script?.ms, SCRIPT_MS, SCRIPT_MS * 0.2) &&
        script.functions[0].startsWith("priceEverything:") &&
        near(widget?.ms, WIDGET_MS, WIDGET_MS * 0.3) &&
        widget.functions[0].startsWith("drawWidget:"),
      "each script's time is its own, by the function that took it",
      load.scripts,
    );
    check(
      !JSON.stringify([load.scripts, load.main_thread]).includes("inTheFrame"),
      "what another site's frame computed in a process of its own is not the page's",
      load.scripts,
    );
    const { network } = load;
    check(
      network.requests === served.length,
      "every request the server got is counted, and no other",
      [network.requests, served],
    );
    check(
      network.slowest[0].url.endsWith("/hero.png") &&
        network.slowest[0].ms >= PICTURE_MS &&
        near(network.slowest[0].ms, PICTURE_MS, 60) &&
        network.render_blocking.some(
          ({ url, ms }) => url.endsWith("/slow.css") && near(ms, SHEET_MS, 60),
        ),
      "the slowest request and what blocked the paint took as long as the server let them",
      network,
    );
    check(page.badge, "the control frame is back when it is over", page.badge);

    // -- what measuring costs -------------------------------------------------------------------------
    // The page's own times when nobody measures it, and when it is measured. For the record: how much it may
    // be depends on the machine.
    const unmeasured = [];
    const measuredToo = [];
    for (let i = 0; i < 5; i += 1) {
      await call("browser_reload", { ignore_cache: true });
      await call("browser_wait_for", { network_idle: true });
      unmeasured.push(await own());
      await measure();
      measuredToo.push(await own());
    }
    const middle = (all, of) => {
      const sorted = all.map(of).sort((a, b) => a - b);
      return Math.round(sorted[Math.floor(sorted.length / 2)] * 10) / 10;
    };
    measuringCost = Object.fromEntries(
      [
        ["first_paint", (each) => each.fcp - each.ttfb],
        ["largest_paint", (each) => each.lcp.at(-1).at - each.ttfb],
        ["load", (each) => each.load - each.ttfb],
      ].map(([name, of]) => [
        name,
        { without: middle(unmeasured, of), measured: middle(measuredToo, of) },
      ]),
    );

    // -- the trace itself ---------------------------------------------------------------------------
    let trace = "";
    if (load.trace) {
      trace = gunzipSync(readFileSync(load.trace)).toString("utf8");
      await rm(load.trace);
    }
    check(
      trace !== "" &&
        JSON.parse(trace).traceEvents.some(
          ({ name }) => name === "largestContentfulPaint::Candidate",
        ),
      "the trace is saved for DevTools",
      load.trace ?? load.trace_not_saved,
    );
    check(
      trace.includes("priceEverything") &&
        !trace.includes("private-matter") &&
        !trace.includes("privateMatter") &&
        !trace.includes("/elsewhere"),
      "nothing of another tab is in it",
      `${trace.length} characters`,
    );

    // -- the cache ----------------------------------------------------------------------------------
    site.asked.length = 0;
    const cached = await measure({ keep_cache: true });
    check(
      !site.asked.includes("/hero.png") &&
        cached.metrics.lcp_ms < metrics.lcp_ms &&
        !("trace" in cached),
      "with the cache kept the picture is not asked for again, and is there sooner",
      [site.asked, cached.metrics],
    );

    // -- a page in use --------------------------------------------------------------------------------
    await measure({ action: "start" });
    const twice = await call("browser_performance", { action: "start" });
    check(
      twice.isError && /measured already/.test(twice.text),
      "a tab is measured once at a time",
      twice.text,
    );
    const clicked = await call("browser_click", { target: "Go button" });
    const used = await measure({ action: "stop" });
    page = await own();
    const [slowest] = used.interactions || [];
    check(
      slowest &&
        slowest.type === "click" &&
        slowest.element === 'button#go "Go"' &&
        near(slowest.ms, Math.max(...page.clicks)) &&
        near(used.metrics.inp_ms, slowest.ms, 1) &&
        slowest.handlers_ms >= HANDLER_MS,
      "a click is as slow as the page felt it, and says in which part",
      [used, page.clicks, clicked.text],
    );
    const handler = (used.scripts || []).find(({ url }) =>
      url.endsWith("/app.js"),
    );
    check(
      near(handler?.ms, HANDLER_MS, HANDLER_MS * 0.2) &&
        handler.functions[0].startsWith("addToCart:"),
      "what its handler computed is all there",
      used.scripts,
    );
    check(
      used.metrics.lcp_ms === undefined && used.metrics.ttfb_ms === undefined,
      "no load is told of where there was none",
      used.metrics,
    );
    const nothing = await call("browser_performance", { action: "stop" });
    check(
      nothing.isError && /Nothing is being measured/.test(nothing.text),
      "nothing to end is said to be so",
      nothing.text,
    );

    // -- a page that comes up empty ---------------------------------------------------------------------
    await call("browser_navigate", { url: `${site.url}/late` });
    await call("browser_wait_for", { text: "Welcome back" });
    const plain = await own();
    const late = await measure();
    page = await own();
    check(
      plain.early === true && page.early === false && page.badge === true,
      "the control frame, drawn into every page, is kept out of one that is measured",
      [plain, page],
    );
    check(
      near(late.metrics.fcp_ms, page.fcp) && late.metrics.fcp_ms >= LATE_MS,
      "so its first paint is its own",
      [late.metrics, page.fcp, `with the frame: ${plain.fcp}`],
    );
    await client.tool("browser_release", { tab_id });
    await client.tool("browser_release", {
      tab_id: elsewhere.tab_id ?? elsewhere.tabId,
    });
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
    // Milliseconds after the first byte, the middle one of five loads each.
    cost: measuringCost,
    error: failure ? String(failure.stack || failure) : null,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = report.ok ? 0 : 1;
  setTimeout(() => process.exit(), 500).unref();
}

await main();
