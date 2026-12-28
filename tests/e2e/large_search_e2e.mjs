// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// A search of a large page, the short way and the long way, in a real Chrome.
//
// On a large page a search asks Chrome only about the elements that can have its words in their names,
// and reads the whole page only when those do not settle it. The two must never differ. So each page here
// is made at random, out of everything an element can get its name from and everything that can hide,
// move or double it, and is asked each question twice: right after a change, when nothing is known of
// it, and again once it has been read whole. Every reply has to be the same to the letter, refs included.
//
// A page is made from its number alone, so a difference can be looked at again: LARGE_SEARCH_FIRST is the
// number of the first page and LARGE_SEARCH_PAGES how many to go through. LARGE_SEARCH_VERBOSE=1 tells of
// every question, and LARGE_SEARCH_ASK='[["browser_find",{"query":"save"}]]' asks these in their place.
//
// Usage: node tests/e2e/large_search_e2e.mjs [path/to/chrome_control_mcp]
// Run it through isolated_run.mjs to drive a dedicated browser instead of the user's own.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  devtoolsEndpoint,
  evaluateIn,
  extensionWorker,
  targets,
} from "./devtools.mjs";
import { waitForExtensionAttached } from "./extension_attach.mjs";
import { McpClient } from "./mcp_client.mjs";

const EXPECTED_CHECKS = 25;
const PAGES = 12;
const QUESTIONS = 14;
// Of the questions, the least that must have been answered the short way: a suite in which the long way
// answers everything proves nothing.
const LEAST_SHORT = 0.2;
// On every third page the extension is told to look at this many places at most, so that it has to go
// by whole names there: elsewhere that takes more elements of one name than such a page has.
const FEW_PLACES = 3;
const goesByNames = (seed) => seed % 3 === 0;
// Enough for the extension to call the page large, and nothing to look at.
const FILLER = 160;
const ROWS = 4000;

// A generator of numbers from a seed (mulberry32), so that a page can be made again.
function random(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    below: (n) => Math.floor(next() * n),
    chance: (share) => next() < share,
    of: (list) => list[Math.floor(next() * list.length)],
  };
}

const WORDS = [
  ...["save", "Open", "Item", "draft", "note", "Blue", "RED", "7", "42", "box"],
  ...["Straße", "été", "the", "button", "settings", "image", "now", "a", "3"],
  "Details",
];

const escaped = (text) =>
  text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

// One page. Few words, so that they meet everywhere. Everything it says is put into @p said.
function pageOf(seed, apart, said = []) {
  const rng = random(seed);
  const ids = [];
  let made = 0;
  const words = (most = 3) => {
    const some = Array.from({ length: 1 + rng.below(most) }, () =>
      rng.of(WORDS),
    );
    said.push(some.join(" "));
    return some.join(rng.of([" ", " ", " ", "  ", "\n", "&nbsp;", "-", ", "]));
  };
  const plain = (most) => escaped(words(most).replace("&nbsp;", "\u00a0"));
  // Words as text, now and then written in pieces.
  const text = () => {
    const some = words();
    if (!rng.chance(0.2) || some.length < 4 || some.includes("&")) {
      return some;
    }
    const at = 1 + rng.below(some.length - 2);
    const join = rng.of([
      (a, b) => `${a}<b>${b}</b>`,
      (a, b) => `${a}<wbr>${b}`,
      (a, b) => `${a}&shy;${b}`,
      (a, b) => `${a}<!-- - -->${b}`,
      (a, b) => `${a}<span hidden>x</span>${b}`,
      (a, b) => `${a}<span aria-hidden="true">x</span>${b}`,
      (a, b) => `<i>${a}</i><i>${b}</i>`,
    ]);
    return join(some.slice(0, at), some.slice(at));
  };
  // What makes a page one that is always read whole is in few of them.
  const closed = rng.chance(0.15);
  const styled = rng.chance(0.3);
  const mapped = rng.chance(0.1);
  // Parts that Chrome puts off drawing until they are scrolled near.
  const puts = rng.chance(0.4);
  const attributes = () => {
    const out = [];
    if (rng.chance(0.3)) {
      made += 1;
      ids.push(`i${made}`);
      out.push(`id="i${made}"`);
    }
    if (rng.chance(0.08)) {
      out.push(`aria-label="${plain()}"`);
    }
    if (rng.chance(0.08)) {
      out.push(`title="${plain()}"`);
    }
    if (rng.chance(0.05)) {
      out.push(`aria-labelledby="i${1 + rng.below(40)} i${1 + rng.below(40)}"`);
    }
    if (rng.chance(0.03)) {
      out.push(`aria-hidden="${rng.of(["true", "true", "false"])}"`);
    }
    if (rng.chance(0.05)) {
      out.push(`tabindex="${rng.of(["0", "-1"])}"`);
    }
    if (rng.chance(0.06)) {
      out.push(rng.of(["data-click", "data-press", "onmouseenter=''"]));
    }
    if (rng.chance(0.16)) {
      out.push(
        `class="${rng.of([
          ...["gone", "unseen", "shown", "clear", "tiny", "clip", "parked"],
          ...["contents", "upper", "hand", "tall", "turned", "sr"],
          ...(styled ? ["white", "before", "after", "item", "alt"] : []),
          ...(styled ? ["mark", "item mark", "bare"] : []),
          ...(puts ? ["later", "later", "later", "kept"] : []),
        ])}"`,
      );
    }
    return out.join(" ");
  };
  const inside = (depth, most = 4) =>
    Array.from({ length: 1 + rng.below(most) }, () => part(depth + 1)).join(
      rng.of(["", " ", "\n"]),
    );
  const control = () =>
    rng.of([
      () => `<input ${attributes()} value="${plain()}">`,
      () => `<input ${attributes()} placeholder="${plain()}">`,
      () => `<input type="checkbox" ${attributes()}>`,
      () => `<input type="radio" name="r" ${attributes()}>`,
      () => `<input type="submit" ${attributes()}>`,
      () => `<input type="submit" value="${plain()}" ${attributes()}>`,
      () => `<input type="button" value="${plain()}" ${attributes()}>`,
      () => `<input type="file" name="${plain(1)}" ${attributes()}>`,
      () => `<input type="file" name="${plain(1)}" hidden>`,
      () => `<input type="password" value="${plain()}" ${attributes()}>`,
      () =>
        `<input type="number" value="${rng.of(["7", "42"])}" ${attributes()}>`,
      () => `<input type="range" value="42" ${attributes()}>`,
      () => `<textarea ${attributes()}>${plain()}</textarea>`,
      () =>
        `<select ${attributes()}><option>${plain()}</option><option selected>${plain()}</option><optgroup label="${plain()}"><option label="${plain()}">x</option></optgroup></select>`,
      () =>
        `<select size="3" ${attributes()}><option>${plain()}</option><option>${plain()}</option></select>`,
      () => `<progress value="0.42" ${attributes()}></progress>`,
    ])();
  const part = (depth) => {
    if (depth > 6 || rng.chance(0.3)) {
      return text();
    }
    const more = attributes();
    const kind = rng.below(40);
    if (kind < 6) {
      const tag = rng.of(["div", "div", "span", "p", "section", "article"]);
      return `<${tag} ${more}>${inside(depth)}</${tag}>`;
    }
    if (kind < 11) {
      return `<button ${more}>${inside(depth, 2)}</button>`;
    }
    if (kind < 15) {
      return `<a ${rng.chance(0.8) ? 'href="#x"' : ""} ${more}>${inside(depth, 2)}</a>`;
    }
    if (kind < 19) {
      return control();
    }
    if (kind < 21) {
      return `<label ${rng.chance(0.5) ? `for="i${1 + rng.below(40)}"` : ""} ${more}>${text()} ${rng.chance(0.5) ? control() : ""}</label>`;
    }
    if (kind < 23) {
      const tag = rng.of(["ul", "ol"]);
      const mark = styled && rng.chance(0.3) ? 'class="mark"' : "";
      return `<${tag} ${more}><li ${mark}>${inside(depth, 2)}</li><li ${attributes()}>${text()}</li></${tag}>`;
    }
    if (kind < 25) {
      return `<table ${more}><caption>${text()}</caption><tr><th>${text()}</th><td ${attributes()}>${inside(depth, 2)}</td></tr></table>`;
    }
    if (kind < 27) {
      const tag = rng.of(["h1", "h2", "h3"]);
      return `<${tag} ${more}>${text()}</${tag}>`;
    }
    if (kind < 29) {
      const role = rng.of([
        ...["button", "group", "listbox", "option", "tab", "link", "img"],
        ...["dialog", "region", "treeitem", "row", "slider", "none", "textbox"],
      ]);
      return `<div role="${role}" ${rng.chance(0.2) ? `aria-valuetext="${plain()}"` : ""} ${more}>${inside(depth, 2)}</div>`;
    }
    return rng.of([
      () => `<img alt="${plain()}" width="20" height="20" ${more}>`,
      () =>
        `<svg width="20" height="20" ${more}><title>${plain()}</title><path d="M0 0h9v9z"/></svg>`,
      () =>
        `<button ${more}><svg width="20" height="20"><use href="#sprite${rng.below(2)}"/></svg></button>`,
      () =>
        `<svg width="90" height="20"><a href="#x"><text y="15">${plain()}</text></a></svg>`,
      () =>
        `<details ${rng.chance(0.5) ? "open" : ""} ${more}><summary>${text()}</summary>${inside(depth, 2)}</details>`,
      () => `<details>${inside(depth, 2)}</details>`,
      // Closed, and showing what it holds; open, and showing nothing of it.
      () =>
        `<details class="ever" ${rng.chance(0.5) ? 'data-measured=""' : ""}><summary>${text()}</summary>${inside(depth, 2)}</details>`,
      () =>
        `<details class="never" open><summary>${text()}</summary>${inside(depth, 2)}</details>`,
      () =>
        mapped
          ? `<img usemap="#map${depth}" alt="${plain()}" width="60" height="60"><map name="map${depth}"><area href="#x" shape="rect" coords="0,0,30,30" alt="${plain()}"></map>`
          : text(),
      () =>
        `<fieldset ${rng.chance(0.3) ? "disabled" : ""} ${more}><legend>${text()}</legend>${inside(depth, 2)}</fieldset>`,
      () =>
        `<figure ${more}><img alt="" width="9" height="9"><figcaption>${text()}</figcaption></figure>`,
      () =>
        `<div contenteditable="true" ${more}>${text()} <i>${text()}</i></div>`,
      () =>
        `<div data-shadow="open" ${more}>${text()}<template>${text()} <slot></slot> <button>${text()}</button></template></div>`,
      () =>
        `<div data-shadow="${closed ? "closed" : "open"}" ${more}><template>${text()} <button>${text()}</button></template></div>`,
      () =>
        `<x-named data-name="${plain()}" ${more}>${rng.chance(0.5) ? text() : ""}</x-named>`,
      () => `<div hidden="until-found" ${more}>${inside(depth, 2)}</div>`,
      // Not of something put off: Chrome itself takes a while to say whose that is.
      () => {
        const owns = `aria-owns="i${1 + rng.below(40)}"`;
        return `<div ${puts ? "" : owns} ${more}>${text()}</div>`;
      },
      () =>
        `<iframe srcdoc="<p>${escaped(rng.chance(0.5) ? plain() : "other")}</p>" width="${rng.of(["80", "1"])}" height="40" title="${plain()}"></iframe>`,
      () =>
        `<iframe src="${apart}/inner?${rng.below(3)}" width="${rng.of(["120", "1"])}" height="50"></iframe>`,
    ])();
  };
  const body = Array.from({ length: 12 }, () => {
    const gap = rng.chance(0.3) ? '<p style="height:300px"></p>' : "";
    const later = puts && rng.chance(0.5) ? '<div class="later"' : "<div";
    // A list that listens for all that is in it.
    const all = rng.chance(0.06) ? " data-click" : "";
    return `${later}${all}><div ${attributes()}>${inside(1)}</div></div>${gap}`;
  }).join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${plain()}</title><style>
    .gone { display: none } .unseen { visibility: hidden } .shown { visibility: visible }
    .clear { opacity: 0 } .tiny { font-size: 0 } .clip { clip-path: inset(50%) }
    .parked { position: absolute; left: -5000px } .white { color: #fff } .contents { display: contents }
    .upper { text-transform: uppercase } .hand { cursor: pointer }
    .before::before { content: "Blue " } .after::after { content: " " attr(id) " draft" }
    .mark::marker { content: "Blue " attr(id) } .bare::marker { content: none }
    .ever::details-content { content-visibility: visible } .never::details-content { content-visibility: hidden }
    .item { display: list-item; list-style: "42 " inside } .alt::before { content: url(/none.png) / "note" }
    .tall { height: 900px } .turned { transform: rotate(20deg) }
    .sr { position: absolute; width: 1px; height: 1px; overflow: hidden }
    .later { content-visibility: auto; contain-intrinsic-size: auto 90px } .kept { content-visibility: hidden }
  </style></head><body ${rng.chance(0.4) ? "data-click" : ""}>
  <svg style="display:none"><symbol id="sprite0"><title>${plain()}</title><path d="M0 0h9v9z"/></symbol><symbol id="sprite1"><path d="M0 0h9v9z"/></symbol></svg>
  ${body}
  <div hidden>${"<b></b>".repeat(FILLER)}</div>
  <script>
    customElements.define("x-named", class extends HTMLElement {
      constructor() { super(); this.held = this.attachInternals(); }
      connectedCallback() { this.held.role = "button"; this.held.ariaLabel = this.dataset.name; }
    });
    for (const host of document.querySelectorAll("[data-shadow]")) {
      const root = host.attachShadow({ mode: host.dataset.shadow });
      root.append(host.querySelector("template").content);
    }
    for (const e of document.querySelectorAll("[data-click]")) e.addEventListener("click", () => {});
    for (const e of document.querySelectorAll("[data-press]")) e.addEventListener("mousedown", () => {});
    // What is folded away has a place from here on, for having been asked for it.
    for (const e of document.querySelectorAll("details *")) e.getBoundingClientRect();
  </script></body></html>`;
}

// What is asked of the page: half of it for what the page says somewhere, and where whole names are to
// be gone by, all of it for one element of such a name.
function questionsOf(seed) {
  const said = [];
  pageOf(seed, "", said);
  const rng = random(seed ^ 0x5bd1e995);
  const roles = ["button", "link", "field", "image", "heading", "option"];
  if (goesByNames(seed)) {
    return Array.from({ length: QUESTIONS }, () => {
      const name = rng.of(said);
      const target = rng.of([name, name, `the ${name}`, `"${name}"`]);
      return ["browser_box", { target }];
    });
  }
  return Array.from({ length: QUESTIONS }, () => {
    const words = rng.chance(0.5)
      ? rng.of(said)
      : Array.from({ length: 1 + rng.below(3) }, () => rng.of(WORDS)).join(" ");
    const phrase = rng.of([
      () => words,
      () => words,
      () => `${words} ${rng.of(roles)}`,
      () => `the ${words} ${rng.of(roles)}`,
      () => `${rng.of(roles)} "${words}"`,
      () => words.slice(0, Math.max(2, words.length - 2)),
    ])();
    return rng.of([
      () => ["browser_find", { query: phrase }],
      () => ["browser_find", { query: phrase, max_results: 3 }],
      () => ["browser_find", { text: words }],
      () => ["browser_find", { text: words, role: rng.of(roles) }],
      () => ["browser_find", { queries: [phrase, rng.of(WORDS)] }],
      () => ["browser_box", { target: phrase }],
      () => ["browser_box", { target: phrase }],
    ])();
  });
}

const PARTS = 200;
const ROWS_IN_A_PART = 20;
const row = (i) =>
  `<div class="row"><span>Invoice ${i} for customer ${(i * 7919) % 10007}</span> <button data-i="${i}">Open invoice ${i}</button></div>`;

async function startSite() {
  let port = 0;
  const pressed = [];
  const at = (host) => `http://${host}:${port}`;
  const server = http.createServer((request, response) => {
    const { pathname, search } = new URL(request.url, "http://localhost");
    if (pathname === "/pressed") {
      pressed.push(search.slice(1));
      response.end();
      return;
    }
    response.setHeader("content-type", "text/html; charset=utf-8");
    if (pathname === "/page") {
      response.end(pageOf(Number(search.slice(1)), at("other.localhost")));
    } else if (pathname === "/inner") {
      response.end(
        `<!doctype html><title>Inner</title><button>${WORDS[Number(search.slice(1))]} apart</button>`,
      );
    } else if (pathname === "/rows") {
      const rows = Array.from({ length: ROWS }, (_row, i) => row(i)).join("\n");
      response.end(
        `<!doctype html><title>Rows</title><body><h1>Rows</h1><div style="width:60%">${rows}</div><script>
          document.querySelector("div").addEventListener("click", (e) => {
            if (e.isTrusted && e.target.dataset.i) fetch("/pressed?" + e.target.dataset.i, { method: "POST" });
          });
          setTimeout(() => {
            document.querySelector("button").insertAdjacentHTML("afterend", '<button data-i="late">Late arrival</button>');
          }, 1500);
        </script>`,
      );
    } else if (pathname === "/folds") {
      const rows = Array.from({ length: PARTS }, (_row, i) => row(i));
      response.end(
        `<!doctype html><title>Folds</title><style>
          .ever::details-content { content-visibility: visible } .mark::marker { content: "Chapter heading " }
        </style><body>${rows.join("\n")}<ul><li class="mark">Listed</li></ul>
        <details class="ever"><summary>Always there</summary><button data-i="ever">Kept on show</button>
          <iframe srcdoc="<button>Kept within</button>" width="200" height="60"></iframe></details>
        <details><summary>Closed</summary><button data-i="shut">Put away</button>
          <iframe srcdoc="<button>Put within</button>" width="200" height="60"></iframe></details><script>
          for (const e of document.querySelectorAll("details *")) e.getBoundingClientRect();
          document.body.addEventListener("click", (e) => {
            if (e.isTrusted && e.target.dataset.i) fetch("/pressed?" + e.target.dataset.i, { method: "POST" });
          });
        </script>`,
      );
    } else if (pathname === "/map") {
      const rows = Array.from({ length: PARTS }, (_row, i) => row(i));
      response.end(
        `<!doctype html><title>Map</title><body><button>North wing tour</button>${rows.join("\n")}<p><img usemap="#plan" alt="Floor plan" width="200" height="200"
          style="border: 3px solid; padding: 5px 30px; margin: 60px; transform: rotate(30deg)"
          src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"></p>
        <map name="plan"><area shape="default" href="#grounds" alt="Open grounds">
        <area shape="rect" coords="100,100,180,180" href="#north" alt="North wing">
        <area shape="poly" coords="10,10 90,10 90,18 18,18 18,90 10,90" href="#hall" alt="Corner hall">
        <area shape="circle" coords="140,50,20" href="#tower" alt="Round tower"></map>${rows.slice(0, 40).join("\n")}<script>
          for (const area of document.querySelectorAll("area")) area.addEventListener("click", (e) => {
            if (e.isTrusted) fetch("/pressed?" + area.alt.split(" ")[1], { method: "POST" });
          });
        </script>`,
      );
    } else if (pathname === "/parts") {
      const parts = Array.from(
        { length: PARTS },
        (_part, p) =>
          `<section>${Array.from({ length: ROWS_IN_A_PART }, (_row, i) => row(p * ROWS_IN_A_PART + i)).join("\n")}</section>`,
      );
      response.end(
        `<!doctype html><title>Parts</title><style>section { content-visibility: auto; contain-intrinsic-size: auto 500px }</style><body>${parts.join("\n")}<script>
          document.body.addEventListener("click", (e) => {
            if (e.isTrusted && e.target.dataset.i) fetch("/pressed?part" + e.target.dataset.i, { method: "POST" });
          });
        </script>`,
      );
    } else {
      response.statusCode = 404;
      response.end();
    }
  });
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  ({ port } = server.address());
  return { at, pressed, close: () => server.close() };
}

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const executable = path.resolve(
  process.argv.slice(2).find((a) => !a.startsWith("--")) ||
    path.join(root, "build", "chrome_control_mcp"),
);
assert.ok(existsSync(executable), `no server at ${executable}`);

const pages = Number(process.env.LARGE_SEARCH_PAGES || PAGES);
const first = Number(process.env.LARGE_SEARCH_FIRST || 1);
const site = await startSite();
const client = new McpClient(executable);
const checks = [];
let failure = null;
const reasons = new Map();
const check = (passed, what, detail = "") => {
  checks.push({
    check: what,
    status: passed ? "passed" : "failed",
    ...(passed ? {} : { detail }),
  });
  process.stderr.write(
    passed ? `PASS ${what}\n` : `FAIL ${what} -- ${detail}\n`,
  );
};

try {
  await client.request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "large-search", version: "1" },
  });
  await waitForExtensionAttached((name, args) => client.tool(name, args));
  const endpoint = await devtoolsEndpoint();
  const worker = await extensionWorker(endpoint);
  // How often a page has been read whole: what tells the short way from the long one.
  const inWorker = (code) => evaluateIn(worker.webSocketDebuggerUrl, code);
  await inWorker(`(() => {
    globalThis.wholeReadings = 0;
    globalThis.scans = 0;
    globalThis.byWholeName = 0;
    globalThis.fewPlaces = false;
    const send = chrome.debugger.sendCommand.bind(chrome.debugger);
    chrome.debugger.sendCommand = (target, method, params) => {
      if (method === "DOMSnapshot.captureSnapshot" && !target.sessionId) globalThis.wholeReadings += 1;
      if (method === "DOM.performSearch") globalThis.scans += 1;
      if (method === "Runtime.evaluate" && /"places":[0-9]+/.test(params.expression)) {
        const expression = globalThis.fewPlaces
          ? params.expression.replace(/"places":[0-9]+/, '"places":${FEW_PLACES}')
          : params.expression;
        return send(target, method, { ...params, expression }).then((reply) => {
          if (/exactly[^0-9a-z]+[0-9]/.test(JSON.stringify(reply))) globalThis.byWholeName += 1;
          return reply;
        });
      }
      return send(target, method, params);
    };
  })()`);
  const wholeReadings = () => inWorker("globalThis.wholeReadings");
  const byWholeName = () => inWorker("globalThis.byWholeName");
  // Why the last search by words was given up, for whoever has to find out.
  const why = () =>
    inWorker(
      "[...sessions].flatMap((s) => [...s.tabs.values()]).map((t) => t.unscannable?.why || '').join('')",
    );
  const { tab_id } = await client.json("browser_new_tab", {});
  const tool = (name, args = {}) => client.tool(name, { tab_id, ...args });

  // From here on the page is read whole for every question.
  const onlyWhole = () =>
    inWorker(`(() => {
      for (const session of sessions) for (const tab of session.tabs.values())
        tab.unscannable = { why: "the suite says so", epoch: tab.domEpoch, until: Infinity };
    })()`);

  let asked = 0;
  let short = 0;
  let named = 0;
  const differing = [];
  for (let seed = first; seed < first + pages; seed += 1) {
    const url = `${site.at("app.localhost")}/page?${seed}`;
    await tool("browser_navigate", { url });
    const page = (await targets(endpoint)).find((entry) => entry.url === url);
    // Where the page stands, and how large it is: what is on screen is part of an answer.
    const stance = () =>
      evaluateIn(
        page.webSocketDebuggerUrl,
        "[scrollX, scrollY, innerWidth, innerHeight, document.documentElement.scrollHeight].join()",
      );
    let changes = 0;
    const change = () => {
      changes += 1;
      return evaluateIn(
        page.webSocketDebuggerUrl,
        `document.body.setAttribute("data-changes", "${changes}"); scrollTo(0, 0)`,
      );
    };
    await inWorker(
      `globalThis.fewPlaces = ${goesByNames(seed)}; for (const s of sessions) for (const t of s.tabs.values()) t.unscannable = null`,
    );
    const questions = process.env.LARGE_SEARCH_ASK
      ? JSON.parse(process.env.LARGE_SEARCH_ASK)
      : questionsOf(seed);
    const answers = [];
    for (const [name, args] of questions) {
      await inWorker(
        "for (const s of sessions) for (const t of s.tabs.values()) if (t.unscannable) t.unscannable.why = ''",
      );
      await change();
      const before = await wholeReadings();
      const namesBefore = await byWholeName();
      const started = performance.now();
      const answer = await tool(name, args);
      const took = performance.now() - started;
      answers.push({
        answer,
        short: (await wholeReadings()) === before,
        stance: await stance(),
      });
      const wholly = (await byWholeName()) > namesBefore;
      named += answers.at(-1).short && wholly ? 1 : 0;
      const reason = answers.at(-1).short
        ? `short${wholly ? ", by whole names" : ""}`
        : (await why()) || "unsettled";
      reasons.set(reason, (reasons.get(reason) || 0) + 1);
      if (process.env.LARGE_SEARCH_VERBOSE) {
        console.error(
          `page ${seed} ${took.toFixed(0)} ms ${reason} ${name} ${JSON.stringify(args)} -> ${answer.text.slice(0, 100)}`.replace(
            /\n|\r/g,
            "",
          ),
        );
      }
    }
    await onlyWhole();
    const scans = await inWorker("globalThis.scans");
    for (const [i, [name, args]] of questions.entries()) {
      const { answer, short: wasShort } = answers[i];
      if (!wasShort) {
        continue;
      }
      asked += 1;
      await evaluateIn(page.webSocketDebuggerUrl, "scrollTo(0, 0)");
      const whole = await tool(name, args);
      if (whole.text !== answer.text || whole.isError !== answer.isError) {
        differing.push(
          `page ${seed}, ${name} ${JSON.stringify(args)}\n--- the short way\n${answer.text}\n--- the long way\n${whole.text}\n--- ${answers[i].stance} / ${await stance()}`,
        );
      }
    }
    short += answers.filter((each) => each.short).length;
    assert.equal(
      await inWorker("globalThis.scans"),
      scans,
      "the second time was to be the long way",
    );
  }
  check(
    differing.length === 0,
    `${asked} of ${pages * QUESTIONS} questions about ${pages} pages were answered the short way, each as the long way answers it`,
    differing.join("\n\n"),
  );
  check(
    short >= LEAST_SHORT * pages * QUESTIONS,
    "and those are enough of them to say so",
    `${short} of ${pages * QUESTIONS}`,
  );
  check(
    named > 0,
    `${named} of them by whole names, on pages where too much has the words`,
  );
  await inWorker("globalThis.fewPlaces = false");

  // -- a page of twelve thousand elements ----------------------------------------------------------
  await tool("browser_navigate", { url: `${site.at("app.localhost")}/rows` });
  let read = await wholeReadings();
  const click = await tool("browser_click", { target: "Open invoice 3217" });
  await new Promise((resolve) => {
    setTimeout(resolve, 300);
  });
  check(
    site.pressed.join() === "3217",
    "a button on a page of twelve thousand elements is pressed by its name",
    `${site.pressed.join()} / ${click.text}`,
  );
  check(
    (await wholeReadings()) === read,
    "without the page being read whole",
    click.text,
  );
  // Every one of these has its words in many others: 170 to 179, 1700 to 1799, and so on.
  for (const target of ["Open invoice 17", "the Open invoice 40 button"]) {
    const [number] = /\d+/.exec(target);
    const reply = await tool("browser_click", { target });
    await new Promise((resolve) => {
      setTimeout(resolve, 300);
    });
    check(
      site.pressed.at(-1) === number && (await wholeReadings()) === read,
      `so is "${target}", whose words are in many other names`,
      `${site.pressed.join()} / ${reply.text}`,
    );
  }
  const late = await tool("browser_click", { target: "Late arrival" });
  await new Promise((resolve) => {
    setTimeout(resolve, 300);
  });
  check(
    site.pressed.at(-1) === "late",
    "and one that is not there yet is waited for",
    `${site.pressed.join()} / ${late.text}`,
  );
  read = await wholeReadings();
  const none = await tool("browser_find", { query: "nothing like that" });
  check(
    /^No element matches/m.test(none.text) &&
      (await wholeReadings()) === read + 1,
    "that the page has nothing of a name is only said once it has been read whole",
    none.text,
  );

  // -- what a style sheet has the last word on -------------------------------------------------------
  await tool("browser_navigate", { url: `${site.at("app.localhost")}/folds` });
  read = await wholeReadings();
  const marker = await tool("browser_find", { text: "Chapter heading" });
  check(
    /Chapter heading/.test(marker.text.split("\n").slice(1).join()) &&
      (await wholeReadings()) === read,
    "a list marker that a style sheet writes is found",
    marker.text,
  );
  const shown = await tool("browser_click", { target: "Kept on show" });
  await new Promise((resolve) => {
    setTimeout(resolve, 300);
  });
  check(
    site.pressed.at(-1) === "ever" && (await wholeReadings()) === read,
    "a button is pressed in a closed <details> that shows what it holds",
    `${site.pressed.join()} / ${shown.text}`,
  );
  await onlyWhole();
  const again = await tool("browser_click", { target: "Kept on show" });
  await new Promise((resolve) => {
    setTimeout(resolve, 300);
  });
  check(
    site.pressed.slice(-2).join() === "ever,ever" &&
      (await wholeReadings()) > read,
    "also when the whole page is read for it",
    `${site.pressed.join()} / ${again.text}`,
  );
  const within = await tool("browser_find", { text: "Kept within" });
  check(
    /button "Kept within"/.test(within.text),
    "what is in a frame in it is found",
    within.text,
  );
  const shut = await tool("browser_find", {
    queries: ["Put away", "Put within"],
  });
  check(
    !/button "Put/.test(shut.text),
    "and what is folded away is not there, though it has been measured",
    shut.text,
  );
  await tool("browser_navigate", { url: `${site.at("app.localhost")}/map` });
  const area = await tool("browser_find", { text: "North wing" });
  check(
    /link "North wing"/.test(area.text) &&
      /button "North wing tour"/.test(area.text),
    "a link in a picture is found, also where something else has its words",
    area.text,
  );
  await tool("browser_reveal", { target: "Corner hall" });
  const hall = await tool("browser_box", { target: "Corner hall" });
  check(
    /"laid_out":true/.test(hall.text) &&
      /"in_viewport":true/.test(hall.text) &&
      /"occluded":false/.test(hall.text),
    "it can be brought into view, and where it is told",
    hall.text,
  );
  // The middle of the hall is not in it, and that of the grounds is another's.
  for (const target of [
    "North wing",
    "Corner hall",
    "Round tower",
    "Open grounds",
  ]) {
    const reply = await tool("browser_click", { target });
    await new Promise((resolve) => {
      setTimeout(resolve, 300);
    });
    check(
      site.pressed.at(-1) === target.split(" ")[1],
      `and pressed where its shape is: ${target}`,
      `${site.pressed.join()} / ${reply.text}`,
    );
  }

  // -- the same, all but the first screen of it put off by Chrome ------------------------------------
  const url = `${site.at("app.localhost")}/parts`;
  await tool("browser_navigate", { url });
  const page = (await targets(endpoint)).find((entry) => entry.url === url);
  const looks = () =>
    evaluateIn(
      page.webSocketDebuggerUrl,
      "[scrollX, scrollY, document.documentElement.scrollHeight, document.getAnimations().length].join()",
    );
  const before = await looks();
  read = await wholeReadings();
  const far = await tool("browser_find", { text: "Open invoice 3777" });
  check(
    /button "Open invoice 3777"/.test(far.text) &&
      (await wholeReadings()) === read,
    "what the page has not drawn yet is found, without the page being read whole",
    far.text,
  );
  check(
    (await looks()) === before,
    "and the page is as it was",
    `${before} / ${await looks()}`,
  );
  await onlyWhole();
  const whole = await tool("browser_find", { text: "Open invoice 3777" });
  check(
    whole.text === far.text && (await wholeReadings()) > read,
    "a reading of the whole page has it too",
    whole.text,
  );
  check(
    (await looks()) === before,
    "and leaves the page as it was",
    `${before} / ${await looks()}`,
  );
  const pressed = await tool("browser_click", { target: "Open invoice 3777" });
  await new Promise((resolve) => {
    setTimeout(resolve, 300);
  });
  check(
    site.pressed.at(-1) === "part3777",
    "and it is pressed by its name",
    `${site.pressed.join()} / ${pressed.text}`,
  );
  await tool("browser_release", {});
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
    checks.every(({ status }) => status === "passed"),
  checks,
  // How the questions were answered, or why the short way was given up.
  answers: Object.fromEntries(reasons),
  error: failure ? String(failure.stack || failure) : null,
};
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
process.exitCode = report.ok ? 0 : 1;
setTimeout(() => process.exit(), 500).unref();
