// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// What the agent is shown of a page against what is really there, in a real Chrome.
//
// - A frame from another site, and one inside that, are part of what the user sees: they are in
//   the snapshot, findable, and clickable by ref. The frames' own server says who was clicked.
// - A button far past a snapshot's size is still found.
// - Words nobody can see are marked; words in plain sight are not.
// - A dialog answer armed before a find is still there for the click after it.
// - A page on an origin the policy blocks shows nothing, whichever way the tab got to it, and as a
//   frame inside another site's frame no more than as a page.
// - A ref into a frame does not come to name something else once the frame shows another page.
// - A page read after a click that scrolled it knows it was scrolled, however slowly it draws.
// - An address that opened no page is reported as what it is: one that cannot be loaded, one that
//   answered with a file or with nothing, one whose page was cut off, one the server calls an error.
//
// The pages report what happened to them; no check rests on a tool saying it worked.
//
// Usage: node tests/e2e/page_truth_e2e.mjs [path/to/chrome_control_mcp]
// Run it through isolated_run.mjs to drive a dedicated browser instead of the user's own.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { commandIn, devtoolsEndpoint } from "./devtools.mjs";
import { waitForExtensionAttached } from "./extension_attach.mjs";
import { McpClient } from "./mcp_client.mjs";

const EXPECTED_CHECKS = 45;
// What Chrome paints a tab group of each color, which the frame and badge on its pages share.
const GROUP_COLORS = {
  grey: "rgb(95, 99, 104)",
  blue: "rgb(26, 115, 232)",
  red: "rgb(217, 48, 37)",
  yellow: "rgb(249, 171, 0)",
  green: "rgb(24, 128, 56)",
  pink: "rgb(255, 45, 149)",
  purple: "rgb(161, 66, 244)",
  cyan: "rgb(0, 123, 131)",
  orange: "rgb(250, 144, 62)",
};
// Which page a style sheet lands in is a race that a quick page wins most of the time, not always.
const DRAWN_PAGES = 8;
const INVOICES = 6000;
// How long the server of `/ways` thinks about its answers, and the ways there are to ask it: each
// begins its navigation at another moment of the click or key that asks for it.
const LATE_MS = 700;
const WAYS = {
  "Plain link": "a new page",
  "Form button": "a new page",
  "Script button": "a new page",
  "Link to nothing": "the same page",
  "Link to a file": "the same page",
};

// Every way of hiding words this suite tries, each with a word of its own, and words that look
// alike to a careless check but are in plain sight.
const HIDDEN = {
  opacityword: "opacity:0",
  sizeword: "font-size:0",
  whiteword: "color:#fff",
  clearword: "color:transparent",
  matchword: "color:#123;background:#123",
  clipword: "clip-path:inset(50%)",
  parkedword: "position:absolute;left:-9999px",
  foldedword: "height:0;overflow:hidden",
  lockedword: "content-visibility:hidden",
  sparefoldword: "content-visibility:auto;height:0;overflow:hidden",
};
const SEEN = {
  plainword: "",
  bannerword: "color:#fff;background:#123",
  fadedword: "opacity:.6",
  farword: "margin-top:3000px",
  latedrawnword: "content-visibility:auto",
  latecutword: "content-visibility:auto;overflow:hidden",
  inlineword: "display:inline;content-visibility:hidden",
  loudword: "text-transform:uppercase",
};
// What a closed <details> has under its heading, by itself and in an element, and the same in an open
// one and in one whose page shows it all the time.
const under = (word) =>
  `Say loose${word} now<p>Say boxed${word} now</p></details>`;
const HEADINGS = `<style>.all::details-content{content-visibility:visible}</style>
  <details><summary>Say headword now</summary>${under("shut")}
  <details open><summary>Open</summary>${under("open")}
  <details class="all"><summary>All</summary>${under("all")}`;
const SHUT = ["looseshut", "boxedshut"];
const OPEN = ["headword", "looseopen", "boxedopen", "looseall", "boxedall"];
// What Chrome does not draw at all, which no wait may take for shown.
const UNDRAWN = ["opacityword", "lockedword", ...SHUT];

const html = (title, body) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
const reportClick = (id, kind) =>
  `<script>document.getElementById('${id}').addEventListener('click',(e)=>fetch('/event?kind=${kind}&trusted='+e.isTrusted,{method:'POST'}))</script>`;
const paragraphs = (styles) =>
  Object.entries(styles)
    .map(([word, style]) => `<p style="${style}">Say ${word} now</p>`)
    .join("");

// One server under three host names, which Chrome takes for three sites.
async function startSites() {
  const events = [];
  let port = 0;
  const at = (host) => `http://${host}:${port}`;
  const pages = {
    // Layers of blur over the whole page take a tenth of a second and more to draw without a
    // GPU, while its scripts stay free to run. It writes where it is when it hears it scrolled.
    "/slow": () =>
      html(
        "Slow",
        `<style>.l{position:fixed;inset:0;pointer-events:none;backdrop-filter:blur(40px) saturate(2);animation:m .5s infinite alternate linear}@keyframes m{to{backdrop-filter:blur(80px) saturate(1)}}</style>
        <p id="at">at 0 end</p><div style="height:4000px"></div><button>Bottom</button><div style="height:1000px"></div>${'<div class="l"></div>'.repeat(16)}
        <script>addEventListener('scroll',()=>{document.getElementById('at').textContent='at '+Math.round(scrollY)+' end'})</script>`,
      ),
    "/frames": () =>
      html(
        "Shop",
        `<h1>Checkout</h1><iframe title="Payment" src="${at("localhost")}/pay" width="600" height="400"></iframe><button>After</button>`,
      ),
    "/pay": () =>
      html(
        "Pay",
        `<button id="pay">Pay invoice</button>${reportClick("pay", "pay")}<iframe title="Bank" src="${at("127.0.0.1")}/bank" width="400" height="200"></iframe>`,
      ),
    "/bank": () =>
      html(
        "Bank",
        `<button id="ok">Approve transfer</button>${reportClick("ok", "bank")}`,
      ),
    // Two pages alike to the node, so that the second's button has the number the first's had.
    "/switch": () =>
      html(
        "Order",
        `<iframe id="f" title="Step" src="${at("localhost")}/cancel" width="400" height="200"></iframe><button onclick="document.getElementById('f').src='${at("shop.localhost")}/place'">Next step</button>`,
      ),
    "/cancel": () =>
      html(
        "Step",
        `<button id="b">Cancel order</button>${reportClick("b", "cancel")}`,
      ),
    "/place": () =>
      html(
        "Step",
        `<button id="b">Place order</button>${reportClick("b", "place")}`,
      ),
    // A frame of another site, with one from a blocked host of that same site inside it.
    "/partner": () =>
      html(
        "Partner",
        `<p>Top words</p><iframe title="Partner" src="${at("www.blocked.localhost")}/offer" width="600" height="400"></iframe>`,
      ),
    "/offer": () =>
      html(
        "Offer",
        `<p>Partner offer</p><iframe title="Inside" src="${at("blocked.localhost")}/secret" width="400" height="200"></iframe>`,
      ),
    // White words in frames with no background of their own, on a dark page.
    "/dark": () =>
      html(
        "Dark",
        `<style>body{background:#111;color:#fff}</style><p>Dark page</p>${[
          "127.0.0.1",
          "localhost",
        ]
          .map(
            (host) =>
              `<iframe title="${host}" src="${at(host)}/widget?${host}" width="400" height="100"></iframe>`,
          )
          .join("")}`,
      ),
    "/widget": () =>
      html(
        "Widget",
        "<style>body{color:#fff}</style><p>Say frameword now</p><p style='background:#fff'>Say ghostword now</p>",
      ),
    "/large": () =>
      html(
        "Invoices",
        Array.from(
          { length: INVOICES },
          (_v, i) =>
            `<p>Invoice ${i} is due <button data-i="${i}">Open invoice ${i}</button></p>`,
        ).join("") +
          "<script>addEventListener('click',(e)=>fetch('/event?kind=open&trusted='+e.isTrusted+'&i='+e.target.dataset.i,{method:'POST'}))</script>",
      ),
    "/hidden": () =>
      html(
        "Words",
        `<div style="position:relative">${paragraphs(SEEN)}${paragraphs(HIDDEN)}</div>${HEADINGS}`,
      ),
    // Says how what the extension draws on it looks: whether the badge was ever in the page's own
    // flow, whether it ended up where it belongs, and in which color. Its own rules are against
    // anything hidden, and against the badge itself, in the way that outranks a page's other rules.
    "/drawn": () =>
      html(
        "Drawn",
        `<style>@layer base{[hidden]{display:none!important}#__chrome_control_mcp_control_badge__{display:none!important;border-color:red!important}}</style>
        <button>Go</button><script>
          let loose = false;
          const badge = () => document.getElementById("__chrome_control_mcp_control_badge__");
          const look = () => {
            const at = badge();
            loose ||= Boolean(at) && at.getClientRects().length > 0 && getComputedStyle(at).position !== "fixed";
            // A tab opened at this page is attached to once it is there, and is given frames only then.
            const opened = !/\\d/.test(location.search);
            if (performance.now() < (opened && !at ? 5000 : 500)) return requestAnimationFrame(look);
            const good = Boolean(at) && at.getClientRects().length > 0 && !loose;
            const color = at ? at.dataset.ccmColor + " " + getComputedStyle(at).borderTopColor : "";
            fetch("/event?" + new URLSearchParams({kind: "drawn", good, loose, color}), { method: "POST" });
          };
          look();</script>`,
      ),
    // Copies what is typed into the markup, as React does, and tells the server what it got.
    "/sign-in": () =>
      html(
        "Sign in",
        `<label>Password <input id="p" type="password"></label><label>Name <input id="n"></label><button>Sign-in help</button><script>
          for (const id of ["p", "n"]) document.getElementById(id).addEventListener("input", (e) => {
            e.target.setAttribute("value", e.target.value);
            fetch("/event?kind=typed&id=" + id + "&length=" + e.target.value.length, { method: "POST" });
          });</script>`,
      ),
    "/dialog": () =>
      html(
        "Account",
        `<button id="del">Delete account</button><script>document.getElementById('del').addEventListener('click',()=>{const yes=confirm('Sure?');fetch('/event?kind=confirm&yes='+yes,{method:'POST'})})</script>`,
      ),
    "/leads": () =>
      html(
        "Leads",
        `<a href="/hop">Continue</a><button onclick="location.href='${at("blocked.localhost")}/secret'">Go there</button>`,
      ),
    "/secret": () =>
      html(
        "Secret payroll",
        "<p>Salary 90210</p><script>console.log('Salary 90210')</script>",
      ),
    "/links": () =>
      html(
        "Links",
        '<a href="/drop">Dropped</a> <a href="/links?again">Same page</a>',
      ),
    "/ways": () =>
      html(
        "Ways",
        `<a href="/late">Plain link</a> <a href="/late?nothing">Link to nothing</a> <a href="/late?file">Link to a file</a>
        <button onclick="location.href='/late'">Script button</button>
        <form action="/late"><input name="q" aria-label="Search"><button>Form button</button></form>`,
      ),
    // Sends itself elsewhere while it is still loading.
    "/moved": () =>
      html(
        "Moved",
        '<script>location.replace("/arrived")</script><img src="/never">',
      ),
    "/arrived": () => html("Arrived", "<p>You have arrived</p>"),
  };
  // Addresses that open no page, or not all of one.
  const answers = {
    "/drop": (response) => response.destroy(),
    "/never": () => {},
    "/hang": () => {},
    "/nothing": (response) => response.writeHead(204).end(),
    "/file": (response) =>
      response
        .writeHead(200, {
          "content-type": "application/octet-stream",
          "content-disposition": 'attachment; filename="page-truth-e2e.bin"',
        })
        .end("file"),
    "/late": (response, { search }) => {
      setTimeout(() => {
        const other = { "?nothing": "/nothing", "?file": "/file" }[search];
        if (other) {
          answers[other](response);
        } else {
          response
            .writeHead(200, { "content-type": "text/html" })
            .end(html("Late", "<p>Here at last</p>"));
        }
      }, LATE_MS);
    },
    "/broken": (response) =>
      response
        .writeHead(500, { "content-type": "text/html" })
        .end("<title>Oops</title><p>Something went wrong</p>"),
    "/cut": (response) => {
      response.writeHead(200, { "content-type": "text/html" });
      response.write("<title>Cut</title><p>The first half</p>");
      setTimeout(() => response.destroy(), 150);
    },
  };
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, "http://x");
    if (url.pathname === "/event") {
      events.push(Object.fromEntries(url.searchParams));
      response.writeHead(204).end();
      return;
    }
    if (url.pathname === "/hop") {
      response
        .writeHead(302, { location: `${at("blocked.localhost")}/secret` })
        .end();
      return;
    }
    if (answers[url.pathname]) {
      answers[url.pathname](response, url);
      return;
    }
    const make = pages[url.pathname];
    response.writeHead(make ? 200 : 404, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end(make ? make() : "");
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  port = server.address().port;
  return {
    at,
    // What a page reported of itself, waited for: it travels by a request of its own.
    async event(kind, deadlineMs = 5000) {
      const until = Date.now() + deadlineMs;
      for (;;) {
        const found = events.filter((e) => e.kind === kind);
        if (found.length > 0 || Date.now() > until) {
          return found;
        }
        await new Promise((resolve) => {
          setTimeout(resolve, 25);
        });
      }
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  };
}

const refOf = (text, name) =>
  text
    .split("\n")
    // Not the line of a find that repeats what was asked for.
    .find(
      (line) =>
        line.includes(`"${name}" [ref=`) ||
        (line.includes(`"${name}"`) && line.includes("[ref=")),
    )
    ?.match(/\[ref=(e\d+)\]/)?.[1];

async function main() {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const executable = path.resolve(
    process.argv[2] ||
      path.join(
        scriptDir,
        "..",
        "..",
        "build",
        process.platform === "win32"
          ? path.join("Release", "chrome_control_mcp.exe")
          : "chrome_control_mcp",
      ),
  );
  assert.ok(existsSync(executable), `MCP executable not found: ${executable}`);

  const sites = await startSites();
  const client = new McpClient(executable, {
    ...process.env,
    CHROME_CONTROL_MCP_BLOCKED_ORIGINS: sites.at("blocked.localhost"),
  });
  const checks = [];
  const check = (condition, label, detail = "") => {
    checks.push({
      check: label,
      status: condition ? "passed" : "failed",
      ...(condition ? {} : { detail: String(detail).slice(0, 2000) }),
    });
    process.stderr.write(
      `${condition ? "PASS" : "FAIL"} ${label}${condition ? "" : ` -- ${String(detail).slice(0, 2000)}`}\n`,
    );
  };
  let failure = null;

  try {
    await client.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "chrome-control-mcp-page-truth-e2e", version: "1" },
    });
    await waitForExtensionAttached((name, args) => client.tool(name, args));
    const opened = await client.json("browser_new_tab", {
      url: `${sites.at("127.0.0.1")}/frames`,
    });
    const tab_id = opened.tab_id;
    const tool = (name, args = {}) => client.tool(name, { tab_id, ...args });
    const go = (page) =>
      tool("browser_navigate", { url: `${sites.at("127.0.0.1")}${page}` });

    // -- frames of other sites -------------------------------------------------------------------
    const shop = (await tool("browser_snapshot")).text;
    check(
      shop.includes("Pay invoice") && shop.includes("Approve transfer"),
      "a snapshot shows the frame of another site, and the frame inside it",
      shop,
    );
    check(
      shop.includes(`(from ${sites.at("localhost")})`),
      "and says which site the frame is from",
      shop,
    );
    const pay = await tool("browser_click", {
      ref: refOf(shop, "Pay invoice"),
    });
    const paid = await sites.event("pay");
    check(
      paid.length === 1 && paid[0].trusted === "true",
      "a ref from that snapshot clicks the button in the frame",
      `${pay.text} / ${JSON.stringify(paid)}`,
    );
    const found = (await tool("browser_find", { text: "Approve transfer" }))
      .text;
    const approve = await tool("browser_click", {
      ref: refOf(found, "Approve transfer"),
    });
    const approved = await sites.event("bank");
    check(
      approved.length === 1 && approved[0].trusted === "true",
      "a find reaches the frame inside the frame, and its ref clicks there",
      `${found} / ${approve.text} / ${JSON.stringify(approved)}`,
    );

    await go("/switch");
    const step = (await tool("browser_snapshot")).text;
    const cancel = refOf(step, "Cancel order");
    await tool("browser_click", { ref: refOf(step, "Next step") });
    let next = "";
    for (let i = 0; i < 50 && !next.includes("Place order"); i += 1) {
      next = (await tool("browser_snapshot")).text;
    }
    const place = refOf(next, "Place order");
    const stale = await tool("browser_click", { ref: cancel });
    const placed = await sites.event("place", 1000);
    check(
      Boolean(cancel && place) &&
        cancel !== place &&
        stale.isError &&
        placed.length === 0,
      "a ref into a frame's last page does not click its next one",
      `${cancel} ${place} / ${stale.text} / ${JSON.stringify(placed)}`,
    );

    // -- a page far larger than a snapshot -------------------------------------------------------
    await go("/large");
    const last = INVOICES - 17;
    const deep = (await tool("browser_find", { text: `Open invoice ${last}` }))
      .text;
    const deepRef = refOf(deep, `Open invoice ${last}`);
    check(
      Boolean(deepRef),
      `a button ${last} rows down is found`,
      deep.slice(0, 600),
    );
    const top = (await tool("browser_snapshot")).text;
    check(
      top.includes("more elements omitted"),
      "a snapshot of the same page says it is not all of it",
      top.slice(-600),
    );
    await tool("browser_click", { ref: deepRef || "e0" });
    const openedInvoice = await sites.event("open");
    check(
      openedInvoice.length === 1 && openedInvoice[0].i === String(last),
      "the ref the find gave still works after that snapshot, on that row",
      JSON.stringify(openedInvoice),
    );

    // -- words nobody can see ----------------------------------------------------------------------
    await go("/hidden");
    const words = (await tool("browser_snapshot")).text.split("\n");
    const about = (word) => words.filter((l) => l.toLowerCase().includes(word));
    const marked = (word) => about(word).some((l) => l.includes("(invisible)"));
    const listed = (word) => about(word).length > 0;
    const hidden = [...Object.keys(HIDDEN), ...SHUT];
    const seen = [...Object.keys(SEEN), ...OPEN];
    const unmarked = hidden.filter((word) => listed(word) && !marked(word));
    check(
      unmarked.length === 0,
      "a snapshot marks every hidden word it shows",
      unmarked.join(", "),
    );
    const slandered = seen.filter((word) => !listed(word) || marked(word));
    check(
      slandered.length === 0,
      "and shows every visible one unmarked",
      slandered.join(", "),
    );
    const read = (await client.json("browser_read", { tab_id, format: "text" }))
      .content;
    const bare = read.replace(/\[invisible: [^\]]*\]/g, "");
    const passed = hidden.filter((word) => bare.includes(word));
    check(
      passed.length === 0,
      "a read marks or leaves out every hidden word",
      `${passed.join(", ")} in ${read}`,
    );
    const lost = seen.filter((word) => !bare.includes(word));
    check(
      lost.length === 0,
      "and keeps every visible one as it is",
      `${lost.join(", ")} not in ${bare}`,
    );
    const satisfied = async (text) =>
      /"satisfied":true/.test(
        (await tool("browser_wait_for", { text, timeout_ms: 300 })).text,
      );
    const wrong = [];
    for (const word of UNDRAWN) {
      if (await satisfied(`Say ${word} now`)) {
        wrong.push(word);
      }
    }
    // The last is in capitals only on the screen.
    for (const text of [
      ...seen.map((word) => `Say ${word} now`),
      "SAY LOUDWORD",
    ]) {
      if (!(await satisfied(text))) {
        wrong.push(text);
      }
    }
    check(
      wrong.length === 0,
      "a wait for words ends when they are drawn, and not before",
      wrong.join(", "),
    );

    await go("/dark");
    const dark = (await tool("browser_snapshot")).text.split("\n");
    const lines = (word) => dark.filter((line) => line.includes(word));
    check(
      lines("frameword").length === 2 &&
        lines("frameword").every((line) => !line.includes("(invisible)")) &&
        lines("ghostword").every((line) => line.includes("(invisible)")),
      "white words in a frame that shows the dark page behind it are in plain sight",
      dark.join("\n"),
    );

    // -- the frame and badge that say an agent has the tab -------------------------------------------
    for (let i = 0; i < DRAWN_PAGES; i += 1) {
      await go(`/drawn?${i}`);
      for (let wait = 0; wait < 100; wait += 1) {
        if ((await sites.event("drawn")).length > i) {
          break;
        }
        await new Promise((resolve) => {
          setTimeout(resolve, 25);
        });
      }
    }
    const drawn = await sites.event("drawn");
    check(
      drawn.length === DRAWN_PAGES && drawn.every((e) => e.good === "true"),
      "the badge is in its corner on every page, and never in the page's own flow",
      JSON.stringify(drawn),
    );

    for (const agent of ["scout", "editor"]) {
      await client.json("browser_new_tab", {
        url: `${sites.at("open.localhost")}/drawn?${agent}`,
        agent,
      });
    }
    for (let wait = 0; wait < 240; wait += 1) {
      if ((await sites.event("drawn")).length >= DRAWN_PAGES + 2) {
        break;
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 25);
      });
    }
    const colors = (await sites.event("drawn")).map((e) => e.color);
    check(
      new Set(colors).size >= 3 &&
        colors.every((color) => {
          const [name, ...painted] = color.split(" ");
          return painted.join(" ") === GROUP_COLORS[name];
        }),
      "and in the color of its agent's tab group",
      JSON.stringify(colors),
    );
    for (const agent of ["scout", "editor"]) {
      await client.tool("browser_release", { agent });
    }

    // -- a password, by every way there is to read a field -------------------------------------------
    await go("/sign-in");
    const secret = 'Hunter2-"&<b>';
    for (const target of ["Password", "Name"]) {
      await tool("browser_type", { target: `${target} field`, text: secret });
    }
    const typed = await sites.event("typed");
    const got = (id) =>
      Math.max(
        0,
        ...typed.filter((e) => e.id === id).map((e) => Number(e.length)),
      );
    const ways = async (target) => {
      const ask = async (name, args = {}) =>
        (await tool(name, { target: `${target} field`, ...args })).text;
      return {
        value: await ask("browser_get_value"),
        attribute: await ask("browser_get_attribute", { name: "value" }),
        attributes: await ask("browser_get_attribute"),
      };
    };
    const ofField = await ways("Password");
    const ofPage = {
      html: await tool("browser_read", { format: "html" }),
      text: await tool("browser_read", { format: "text" }),
      snapshot: await tool("browser_snapshot"),
    };
    const pages = Object.fromEntries(
      Object.entries(ofPage).map(([way, reply]) => [way, reply.text]),
    );
    const given = Object.entries(ofField).filter(([, text]) =>
      text.includes("Hunter2"),
    );
    check(
      got("p") === secret.length && given.length === 0,
      "a typed password reached the page and is in no answer about its field",
      JSON.stringify([typed, given]),
    );
    const times = (text) => text.split("Hunter2").length - 1;
    check(
      times(pages.html) === 1 && pages.html.includes("(withheld)"),
      "the page's markup has the name typed beside it and not the password",
      pages.html,
    );
    check(
      pages.snapshot
        .split("\n")
        .every((line) => !/password/i.test(line) || times(line) === 0) &&
        pages.snapshot.includes(`value="${"•".repeat(secret.length)}"`) &&
        times(pages.text) === 0,
      "and neither has a snapshot or a read of its text",
      JSON.stringify([pages.snapshot, pages.text]),
    );
    await tool("browser_press_key", { keys: "Escape" });
    await tool("browser_click", { target: "Sign-in help" });
    await tool("browser_press_key", { keys: "ControlOrMeta+a" });
    await tool("browser_press_key", { keys: "ControlOrMeta+c" });
    const copied = (await tool("browser_clipboard", { action: "read" })).text;
    check(
      copied.includes("Sign-in help") && times(copied) === 1,
      "a copy of the whole page has the name in it and not the password",
      copied,
    );
    check(
      !copied.includes("AI ·") && !copied.includes("__chrome_control"),
      "and nothing of the badge and frame drawn on the page",
      copied,
    );
    const ofName = await ways("Name");
    check(
      Object.values(ofName).every((text) => text.includes("Hunter2")),
      "a field that is no password is read as it is",
      JSON.stringify(ofName),
    );

    // -- a dialog answer, armed before a find --------------------------------------------------------
    await go("/dialog");
    await tool("browser_dialog", { action: "accept" });
    const del = (await tool("browser_find", { text: "Delete account" })).text;
    await tool("browser_click", { ref: refOf(del, "Delete account") });
    const confirmed = await sites.event("confirm");
    check(
      confirmed.length === 1 && confirmed[0].yes === "true",
      "arm, find, click: the page's confirm() is answered yes",
      JSON.stringify(confirmed),
    );

    // -- a blocked origin -----------------------------------------------------------------------------
    const leaks = (text) => /90210|Secret payroll|\/secret/.test(text);
    await go("/partner");
    const frames = await client.json("browser_frames", { tab_id });
    const offer = frames.frames.find((frame) => frame.url?.endsWith("/offer"));
    const inside = frames.frames.find((frame) => frame.blocked_by_policy);
    const whole = await tool("browser_snapshot");
    const alone = await tool("browser_snapshot", { frame_id: offer?.frame_id });
    check(
      [whole, alone].every(
        ({ text }) => text.includes("Partner offer") && !leaks(text),
      ),
      "a blocked page inside another site's frame is left out of what is shown of it",
      `${whole.text} / ${alone.text}`,
    );
    const waited = await tool("browser_wait_for", {
      frame_id: offer?.frame_id,
      text: "Partner offer",
      snapshot: true,
    });
    check(
      !waited.isError &&
        waited.text.split("Partner offer").length > 1 &&
        waited.text.includes("[") &&
        !waited.text.includes("Top words") &&
        !leaks(waited.text),
      "a wait in a frame brings that frame's snapshot, with the same left out",
      waited.text,
    );
    const guess = await tool("browser_wait_for", {
      frame_id: inside?.frame_id,
      text: "Salary 90210",
      timeout_ms: 500,
    });
    check(
      Boolean(inside) && guess.isError && !guess.text.includes("satisfied"),
      "and no wait tells whether the blocked page holds a word",
      `${JSON.stringify(inside)} ${guess.text}`,
    );
    await go("/leads");
    const redirected = await tool("browser_navigate", {
      url: `${sites.at("127.0.0.1")}/hop`,
      snapshot: true,
    });
    check(
      redirected.isError && !leaks(redirected.text),
      "a redirect onto a blocked page is refused, and shows nothing of it",
      redirected.text,
    );
    const list = (await client.tool("browser_tabs", {})).text;
    check(
      !leaks(list) && list.includes("blocked_by_policy"),
      "the tab list says the tab is blocked, not what is on it",
      list,
    );
    const looks = [];
    for (const [name, args] of [
      ["browser_snapshot", {}],
      ["browser_read", { format: "text" }],
      ["browser_find", { text: "Salary" }],
      ["browser_screenshot", {}],
      ["browser_cookies", { action: "get" }],
    ]) {
      const look = await tool(name, args);
      if (!look.isError || leaks(look.text)) {
        looks.push(`${name}: ${look.text.slice(0, 200)}`);
      }
    }
    check(
      looks.length === 0,
      "nothing can look at that page",
      looks.join("; "),
    );
    const back = await go("/leads");
    check(!back.isError, "the tab can be taken somewhere else", back.text);
    const leads = (await tool("browser_snapshot")).text;
    const click = await tool("browser_click", {
      ref: refOf(leads, "Go there"),
      snapshot: true,
    });
    check(
      !leaks(click.text) &&
        (click.isError || !click.text.includes("blocked.localhost")),
      "a click that leads to a blocked page shows nothing of it",
      click.text,
    );

    await go("/leads");
    const logged = await client.json("browser_console", {
      tab_id,
      all_history: true,
    });
    check(
      logged.blocked_by_policy > 0 && !leaks(JSON.stringify(logged)),
      "what the blocked page logged is not told afterwards",
      JSON.stringify(logged),
    );

    // Fresh tabs, since only the first scroll of each shows it; before the wait for the frame was
    // long enough, three in five of these were told the page had not moved.
    const readAfter = [];
    for (let i = 0; i < 5; i += 1) {
      const slow = await client.json("browser_new_tab", {
        url: `${sites.at("127.0.0.1")}/slow`,
      });
      await client.tool("browser_click", {
        tab_id: slow.tab_id,
        target: "Bottom",
      });
      const shown = await client.tool("browser_read", {
        tab_id: slow.tab_id,
        format: "text",
      });
      readAfter.push(shown.text.match(/at (\d+) end/)?.[1] ?? shown.text);
      await client.tool("browser_close_tab", { tab_id: slow.tab_id });
    }
    check(
      readAfter.every((at) => Number(at) > 0),
      "a page read after a click that scrolled it knows where it is, slow as it is to draw",
      readAfter.join(", "),
    );

    // A driver reset, or a computer that wakes up, takes Chrome's GPU process away for a moment, in which
    // it refuses to draw a page. Once only: at the third time in a row Chrome gives up itself.
    const { port } = await devtoolsEndpoint();
    const { webSocketDebuggerUrl } = await (
      await fetch(`http://127.0.0.1:${port}/json/version`)
    ).json();
    await go("/leads");
    await commandIn(webSocketDebuggerUrl, "Browser.crashGpuProcess");
    const shots = [];
    for (let i = 0; i < 3; i += 1) {
      const shot = await tool("browser_screenshot");
      if (shot.isError) {
        shots.push(shot.text);
      }
    }
    check(
      shots.length === 0,
      "a picture is taken though Chrome's GPU process has just gone",
      shots.join("; "),
    );

    // -- addresses that open no page --------------------------------------------------------------------
    const home = sites.at("127.0.0.1");
    const timed = async (name, args) => {
      const started = Date.now();
      const reply = await client.tool(name, args);
      return { ...reply, ms: Date.now() - started };
    };
    const visit = (page, args = {}) =>
      timed("browser_navigate", { tab_id, url: home + page, ...args });
    await visit("/links");
    let said = [];
    for (const wait_until of ["load", "domcontentloaded", "commit"]) {
      for (const [url, error] of [
        [`${home}/drop`, "ERR_EMPTY_RESPONSE"],
        ["http://no-such-host.invalid/", "ERR_NAME_NOT_RESOLVED"],
      ]) {
        const reply = await tool("browser_navigate", { url, wait_until });
        if (!reply.isError || !reply.text.includes(error)) {
          said.push(`${wait_until} ${url}: ${reply.text}`);
        }
      }
    }
    check(
      said.length === 0,
      "an address that cannot be loaded is an error that says why",
      said.join("; "),
    );
    let reply = await tool("browser_reload");
    check(
      reply.isError && reply.text.includes("ERR_NAME_NOT_RESOLVED"),
      "so is a reload of one",
      reply.text,
    );
    await visit("/links");
    reply = await tool("browser_click", { target: "Dropped", snapshot: true });
    check(
      /"load_error":"net::ERR_EMPTY_RESPONSE"/.test(reply.text),
      "a click on a link to one says so",
      reply.text,
    );
    const dead = await client.json("browser_new_tab", { url: `${home}/drop` });
    check(
      dead.load_error === "net::ERR_EMPTY_RESPONSE" &&
        dead.load_complete === false &&
        Number.isInteger(dead.tab_id),
      "a new tab on one says so, and which tab it is",
      JSON.stringify(dead),
    );
    await client.tool("browser_close_tab", { tab_id: dead.tab_id });

    await visit("/links");
    said = [];
    for (const page of ["/nothing", "/file"]) {
      for (const wait_until of ["load", "domcontentloaded", "commit"]) {
        reply = await visit(page, { wait_until });
        const told = JSON.parse(reply.text);
        if (
          !/opened no page/.test(told.note) ||
          told.title !== "Links" ||
          reply.ms > 3000
        ) {
          said.push(`${page} ${wait_until} ${reply.ms} ms: ${reply.text}`);
        }
      }
    }
    check(
      said.length === 0,
      "one that answers with a file or nothing is told as that, at once",
      said.join("; "),
    );

    // What an action led to, when that comes later than the action is done.
    said = [];
    const stays = [];
    for (let round = 0; round < 3; round += 1) {
      for (const [name, to] of Object.entries(WAYS)) {
        await visit("/ways");
        reply = await timed("browser_click", { tab_id, target: name });
        const { changes } = JSON.parse(reply.text);
        if (to === "a new page") {
          if (changes.dom !== "new document" || changes.title !== "Late") {
            said.push(`${name} ${reply.ms} ms: ${reply.text}`);
          }
        } else if (
          changes.dom === "new document" ||
          changes.loading ||
          reply.ms > LATE_MS + 3000
        ) {
          stays.push(`${name} ${reply.ms} ms: ${reply.text}`);
        }
      }
      await visit("/ways");
      reply = await timed("browser_type", {
        tab_id,
        target: "Search",
        text: "shoes",
        submit: true,
      });
      if (!/"title":"Late"/.test(reply.text)) {
        said.push(`Enter ${reply.ms} ms: ${reply.text}`);
      }
    }
    check(
      said.length === 0,
      "a link, a form, a script and Enter that lead elsewhere say where, late as it is",
      said.join("; "),
    );
    check(
      stays.length === 0,
      "a link to a file or to nothing says that the page is the same, once that is known",
      stays.join("; "),
    );

    said = [];
    for (let i = 0; i < 5; i += 1) {
      reply = await visit("/moved");
      if (!/"title":"Arrived"/.test(reply.text) || reply.isError) {
        said.push(reply.text);
      }
    }
    check(
      said.length === 0,
      "a page that sends itself elsewhere is reported where it ends up",
      said.join("; "),
    );
    reply = await visit("/cut");
    const half = (await tool("browser_read", { format: "text" })).text;
    check(
      !reply.isError &&
        /"load_complete":false/.test(reply.text) &&
        /"load_error":"net::ERR_/.test(reply.text) &&
        half.includes("The first half"),
      "a page whose connection dropped is shown, and said to be unfinished",
      `${reply.text} / ${half}`,
    );
    reply = await visit("/broken");
    const broken = await client.json("browser_new_tab", {
      url: `${home}/broken`,
    });
    const fine = await visit("/links");
    check(
      /"http_status":500/.test(reply.text) &&
        broken.http_status === 500 &&
        !fine.text.includes("http_status"),
      "a page the server calls an error says its status",
      `${reply.text} / ${JSON.stringify(broken)} / ${fine.text}`,
    );
    const hung = await visit("/hang");
    const after = await visit("/links");
    check(
      /"load_complete":false/.test(hung.text) &&
        !/opened no page/.test(hung.text) &&
        /"load_complete":true/.test(after.text) &&
        !after.text.includes("load_error"),
      "one that never answers is said to be unfinished, and the next page is itself",
      `${hung.text} / ${after.text}`,
    );

    await client.tool("browser_release", {});
  } catch (error) {
    failure = error;
    process.stderr.write(`FAIL ${error.stack || error}\n`);
  } finally {
    await client.close();
    await sites.close();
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
