// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// What browser_audit says of a page whose faults are known, one for each check, and of one that has none.
// Of accessibility the page itself is asked as well: it runs its own copy of axe-core, which has to find the
// same in the same number of places.
//
// Usage: node tests/e2e/audit_e2e.mjs [path/to/chrome_control_mcp]
// Run it through isolated_run.mjs to drive a dedicated browser instead of the user's own.

import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { waitForExtensionAttached } from "./extension_attach.mjs";
import { McpClient } from "./mcp_client.mjs";

const EXPECTED_CHECKS = 22;
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const AXE = readFileSync(
  path.join(root, "browser/extension/vendor/axe.min.js"),
);
const PIXEL_BITS = 24;

// A black picture of @p width by @p height pixels.
function bitmap(width, height) {
  const HEADER = 54;
  const row = Math.ceil((width * 3) / 4) * 4;
  const bytes = Buffer.alloc(HEADER + row * height);
  bytes.write("BM");
  bytes.writeUInt32LE(bytes.length, 2);
  bytes.writeUInt32LE(HEADER, 10);
  bytes.writeUInt32LE(40, 14);
  bytes.writeInt32LE(width, 18);
  bytes.writeInt32LE(height, 22);
  bytes.writeUInt16LE(1, 26);
  bytes.writeUInt16LE(PIXEL_BITS, 28);
  return bytes;
}

const html = (text, headers = {}) => ({
  headers: { "content-type": "text/html; charset=utf-8", ...headers },
  body: text,
});
const picture = (width, height) => ({
  headers: { "content-type": "image/bmp" },
  body: bitmap(width, height),
});

// What the page finds with axe itself, sent when its "Tell" button is clicked; and what became of the page
// meanwhile.
const TELL = `<button id="tell">Tell</button><script>
const changes=[];
// But for what is drawn on the page to show that it is controlled.
const ours=(n)=>Boolean(n.closest&&n.closest("[id^=__chrome_control_mcp]"));
const watch=new MutationObserver((l)=>note(l));
const note=(l)=>changes.push(...l.filter((m)=>!ours(m.target)&&![...m.addedNodes,...m.removedNodes].some(ours))
  .map((m)=>[m.type,m.target.nodeName,m.attributeName].join(" ")));
watch.observe(document,{subtree:true,childList:true,attributes:true,characterData:true});
document.getElementById("tell").addEventListener("click",async()=>{
  note(watch.takeRecords());watch.disconnect();
  const seen={changes,scroll:scrollY,axe:typeof window.axe};
  const script=document.createElement("script");script.src="/axe.js";
  await new Promise((done)=>{script.onload=done;document.head.append(script);});
  const found=await axe.run({exclude:[["script"],["[id^=__chrome]"]]},{preload:false,rules:{"target-size":{enabled:true}}});
  const told=(list)=>Object.fromEntries(list.map((r)=>[r.id,r.nodes.length]));
  await fetch("/own",{method:"POST",body:JSON.stringify({...seen,
    failed:told(found.violations),unsure:told(found.incomplete),passed:found.passes.length})});
  script.remove();delete window.axe;
});
</script>`;

const pages = (here_, other) => ({
  // One thing wrong for every check there is, and nothing said of its characters or its language.
  "/broken": html(
    `<head><meta name="robots" content="noindex, follow"><link rel="canonical" href="/broken">
<link rel="alternate" hreflang="xx-ZZ" href="${here_}/fr"><script type="application/ld+json">{"@type": "Shop",}</script></head>
<div id="note" style="background:#fff;color:#999">Pale words on white</div>
<button id="empty"></button><input id="nameless">
${Array.from({ length: 5 }, (_, i) => `<img id="bare${i}" src="/small.bmp" width="20" height="20">`).join("")}
<img id="gone" alt="Gone" src="/gone.bmp">
<img id="flat" alt="Flat" src="/square.bmp" width="200" height="50">
<img id="blurred" alt="Blurred" src="/small.bmp" width="200" height="200">
<img id="huge" alt="Huge" src="/huge.bmp" width="60" height="60">
<p><a href="/elsewhere">Click here</a> <a id="nowhere">Nowhere</a> <a id="script" href="javascript:void 0">Script</a></p>
<form><label for="missing">Lost</label></form>
<script>console.error("boom");const r=new XMLHttpRequest();r.open("GET","/small.bmp",false);r.send();</script>
<div style="height:3000px"></div>${TELL}`,
    { "content-type": "text/html; charset=windows-1252" },
  ),
  "/good": html(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>A good page</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="description" content="All as it should be">
<link rel="canonical" href="${here_}/good"><link rel="alternate" hreflang="en-US" href="${here_}/good">
<link rel="alternate" hreflang="x-default" href="${here_}/good"><script type="application/ld+json">{"@type":"Shop"}</script></head>
<body><main><h1>Good</h1><p>Dark words.</p><p id="mid" style="color:#666">Grayer words. <a href="/elsewhere">Our opening hours</a></p>
<img alt="A square" src="/square.bmp" width="100" height="100"><label for="name">Name</label> <input id="name" autocomplete="name">
</main></body></html>`,
    {
      "content-security-policy":
        "default-src 'self'; object-src 'none'; base-uri 'none'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
      "x-content-type-options": "nosniff",
    },
  ),
  "/frames": html(
    `<!doctype html><html lang="en"><title>Frames</title><main><h1>Frames</h1>
<iframe id="same" title="Same" src="/framed?same"></iframe><div id="host"></div>
<iframe id="other" title="Other" src="${other}/framed?other"></iframe></main>
<script>document.getElementById("host").attachShadow({mode:"open"}).innerHTML='<img class="inshadow" src="/small.bmp">';</script></html>`,
  ),
  "/framed": html(
    `<!doctype html><html lang="en"><title>Framed</title><img class="inframe" src="/small.bmp"></html>`,
  ),
  "/hidden": html(
    `<!doctype html><html lang="en"><title>Hidden</title><h1>Hidden</h1></html>`,
  ),
  "/elsewhere": html(
    "<!doctype html><title>Elsewhere</title><h1>Elsewhere</h1>",
  ),
  "/robots.txt": {
    headers: { "content-type": "text/plain" },
    body: "User-agent: *\nDisallow: /hidden\nAllow: /\nNonsense\n",
  },
  "/small.bmp": picture(10, 10),
  "/square.bmp": picture(100, 100),
  "/huge.bmp": picture(800, 800),
  "/axe.js": { headers: { "content-type": "text/javascript" }, body: AXE },
  "/favicon.ico": picture(16, 16),
});

async function startSite() {
  const told = [];
  let served = {};
  const server = http.createServer((request, response) => {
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
    const page = served[where];
    response.writeHead(page ? 200 : 404, page ? page.headers : {});
    response.end(page ? page.body : "");
  });
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}`;
  const other = `http://localhost:${port}`;
  served = pages(url, other);
  return { url, other, told, close: () => server.close() };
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
  const check = (condition, name, detail) => {
    const text =
      typeof detail === "string" ? detail : JSON.stringify(detail ?? null);
    checks.push({
      check: name,
      status: condition ? "passed" : "failed",
      detail: text.slice(0, condition ? 300 : 6000),
    });
    if (!condition) {
      process.stderr.write(`FAIL ${name}: ${text}\n`);
    }
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const site = await startSite();
  const client = new McpClient(executable);
  let failure = null;
  let took = null;
  try {
    await client.request("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "chrome-control-mcp-audit-e2e", version: "1" },
    });
    await waitForExtensionAttached((name, args) => client.tool(name, args));
    const opened = await client.json("browser_new_tab", {
      url: `${site.url}/broken`,
    });
    const tab_id = opened.tab_id ?? opened.tabId;
    const call = (name, args = {}) => client.tool(name, { tab_id, ...args });
    const audit = (args = {}) =>
      client.json("browser_audit", { tab_id, ...args });
    const go = (where) => call("browser_navigate", { url: site.url + where });
    // What the page finds itself, once it is asked.
    const own = async () => {
      const before = site.told.length;
      const reply = await call("browser_js_click", { target: "Tell button" });
      const until = Date.now() + 20000;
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
    const counts = (rules) =>
      Object.fromEntries(
        rules
          .map(({ rule, elements }) => [rule, elements])
          .sort(([a], [b]) => (a < b ? -1 : 1)),
      );
    const sorted = (told) =>
      Object.fromEntries(
        Object.entries(told).sort(([a], [b]) => (a < b ? -1 : 1)),
      );

    // -- everything wrong ---------------------------------------------------------------------------
    await call("browser_wait_for", { text: "Pale words" });
    const early = await audit({ only: "practices" });
    check(
      early.practices.failed.find((each) => each.check === "errors-in-console")
        ?.found === "2 logged",
      "what a page logged while it was being opened is counted",
      early.practices,
    );
    await call("browser_reload");
    const from = performance.now();
    const all = await audit();
    took = Math.round(performance.now() - from);
    const page = await own();
    check(
      page.changes.length === 0 &&
        page.scroll === 0 &&
        page.axe === "undefined",
      "an audit leaves the page as it was, and nothing of its own for the page to see",
      page,
    );
    check(
      same(counts(all.accessibility.failed), sorted(page.failed)) &&
        Object.keys(page.failed).length >= 5,
      "the rules broken, and how often, are those axe finds when the page runs it",
      [counts(all.accessibility.failed), page.failed],
    );
    check(
      same(counts(all.accessibility.check_by_hand), sorted(page.unsure)) &&
        all.accessibility.passed === page.passed,
      "so are those a person has to look at, and how many hold",
      [
        counts(all.accessibility.check_by_hand),
        page.unsure,
        all.accessibility.passed,
        page.passed,
      ],
    );
    const pale = all.accessibility.failed.find(
      ({ rule }) => rule === "color-contrast",
    );
    check(
      pale?.examples[0].selector === "#note" &&
        pale.examples[0].element === 'div#note "Pale words on white"' &&
        /2\.84.*#999999.*#ffffff/.test(pale.why) &&
        same(pale.wcag, ["1.4.3 AA"]) &&
        pale.impact === "serious",
      "a rule says which element, what about it, and which criterion that is",
      pale,
    );
    const bare = all.accessibility.failed.find(
      ({ rule }) => rule === "image-alt",
    );
    check(
      bare?.elements === 5 && bare.examples.length === 3,
      "of many elements a few are shown",
      bare,
    );
    const every = await audit({ rule: "image-alt" });
    check(
      same(
        every.accessibility.failed[0].examples.map(({ selector }) => selector),
        ["#bare0", "#bare1", "#bare2", "#bare3", "#bare4"],
      ) &&
        every.accessibility.failed.length === 1 &&
        every.search === undefined &&
        every.issues === undefined,
      "and all of them when the rule is asked for",
      every,
    );
    const failing = ({ failed }) => failed.map((each) => each.check).sort();
    check(
      same(failing(all.search), [
        "canonical",
        "crawlable-anchors",
        "document-title",
        "hreflang",
        "is-crawlable",
        "link-text",
        "meta-description",
        "robots-txt",
        "structured-data",
      ]) && all.search.passed === 1,
      "every check for search engines finds its fault, and the status is as it should be",
      all.search,
    );
    const links = all.search.failed.find(
      (each) => each.check === "crawlable-anchors",
    );
    check(
      same(links?.examples, ['a#nowhere "Nowhere"', 'a#script "Script"']) ||
        links?.found === "1 element",
      "a check says which elements",
      links,
    );
    check(
      same(failing(all.practices), [
        "charset",
        "clickjacking",
        "content-type-options",
        "csp-xss",
        "doctype",
        "errors-in-console",
        "image-aspect-ratio",
        "image-broken",
        "image-oversized",
        "image-size-responsive",
        "viewport",
      ]) && all.practices.passed === 1,
      "so does every check of good practice; only this machine's own address needs no HTTPS",
      all.practices,
    );
    const picturesOf = (name) =>
      all.practices.failed.find((each) => each.check === name)?.examples;
    check(
      same(
        [
          picturesOf("image-broken"),
          picturesOf("image-aspect-ratio"),
          picturesOf("image-size-responsive"),
          picturesOf("image-oversized"),
        ],
        [
          ['img#gone "Gone"'],
          ['img#flat "Flat"'],
          ['img#blurred "Blurred"'],
          ['img#huge "Huge"'],
        ],
      ),
      "a picture is told of for what is wrong with it alone",
      all.practices,
    );
    const issue = (name) => all.issues.find((each) => each.issue === name);
    check(
      issue("QuirksMode") !== undefined,
      "what Chrome itself has against the page is in it",
      all.issues,
    );
    check(
      /XMLHttpRequest/.test(issue("Deprecation")?.kind) &&
        issue("Deprecation").examples[0].at !== undefined,
      "a deprecated call is told of with its place",
      all.issues,
    );
    const unknown = await call("browser_audit", { rule: "no-such-rule" });
    check(
      unknown.isError && /no-such-rule/.test(unknown.text),
      "a rule there is not is said to be so",
      unknown.text,
    );

    // -- nothing wrong ------------------------------------------------------------------------------
    await go("/good");
    const good = await audit();
    check(
      good.accessibility.failed.length === 0 && good.accessibility.passed > 10,
      "a page without a fault breaks no rule",
      good.accessibility,
    );
    check(
      same(failing(good.search), ["robots-txt"]) &&
        good.practices.failed.length === 0 &&
        good.practices.passed === 12,
      "nor fails a check, but for the site's robots.txt",
      [good.search, good.practices],
    );
    check(
      good.issues.length === 0,
      "and Chrome has nothing against it",
      good.issues,
    );
    const strict = await audit({ only: "accessibility", level: "AAA" });
    check(
      same(
        strict.accessibility.failed.map(({ rule, examples }) => [
          rule,
          examples[0].selector,
        ]),
        [["color-contrast-enhanced", "#mid"]],
      ) && strict.practices === undefined,
      "level AAA asks for more",
      strict.accessibility.failed,
    );
    await go("/hidden");
    const hidden = await audit({ only: "search" });
    check(
      /robots\.txt disallows/.test(
        hidden.search.failed.find((each) => each.check === "is-crawlable")
          ?.found,
      ) && hidden.accessibility === undefined,
      "a page robots.txt keeps crawlers from is told of",
      hidden,
    );

    // -- frames -------------------------------------------------------------------------------------
    await go("/frames");
    const framed = await audit({ rule: "image-alt" });
    const places = framed.accessibility.failed[0]?.examples
      .map(({ in_frame = "", selector, element }) =>
        [in_frame, selector, element].join(" | "),
      )
      .sort();
    check(
      same(places, [
        " | #host >>> img | img.inshadow (" + site.url + "/small.bmp)",
        "#other | img | img.inframe (" + site.other + "/small.bmp)",
        "#same | img | img.inframe (" + site.url + "/small.bmp)",
      ]),
      "what is in frames is found, of this site and another, and in shadow roots",
      framed,
    );
    check(
      framed.accessibility.frames_not_checked === undefined,
      "with no frame left out",
      framed.accessibility,
    );
    await client.tool("browser_release", { tab_id });

    // -- a frame that is not to be read -----------------------------------------------------------------
    const guarded = new McpClient(executable, {
      ...process.env,
      CHROME_CONTROL_MCP_BLOCKED_ORIGINS: site.other,
    });
    try {
      await guarded.request("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "chrome-control-mcp-audit-guard", version: "1" },
      });
      await waitForExtensionAttached((name, args) => guarded.tool(name, args));
      const tab = await guarded.json("browser_new_tab", {
        url: `${site.url}/frames`,
      });
      const kept = await guarded.json("browser_audit", {
        tab_id: tab.tab_id ?? tab.tabId,
      });
      check(
        kept.accessibility.frames_blocked_by_policy === 1 &&
          kept.accessibility.failed.find(({ rule }) => rule === "image-alt")
            ?.elements === 2 &&
          !JSON.stringify(kept).includes(site.other),
        "a frame of a site that is blocked is not looked into, and said to be so",
        kept.accessibility,
      );
      await guarded.tool("browser_release", {
        tab_id: tab.tab_id ?? tab.tabId,
      });
    } finally {
      await guarded.close();
    }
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
    took_ms: took,
    error: failure ? String(failure.stack || failure) : null,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = report.ok ? 0 : 1;
  setTimeout(() => process.exit(), 500).unref();
}

await main();
