// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
//
// browser_audit: what is made of what a page, axe-core and Chrome have to say, one fault at a time, and how
// the worker asks them.
//
// tests/e2e/audit_e2e.mjs has real pages audited, and holds the outcome against axe run by the page itself.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

import {
  accessibilityReport,
  groupOfCheck,
  issuesReport,
  pageChecks,
  readRobotsTxt,
} from "../browser/extension/lib/page_audit.js";
import { command, attachedBrowser } from "./browser_model.mjs";
import { settle } from "./extension_harness.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url));
const none = { count: 0, examples: [] };
const one = { count: 1, examples: ['a#x "X"'] };

// A page nothing is wrong with.
const GOOD = {
  url: "https://shop.test/shoes?size=9",
  title: "Shoes",
  status: 200,
  doctype: "html",
  quirks: false,
  charset: "UTF-8",
  descriptions: ["All our shoes"],
  robotsMeta: ["index, follow"],
  viewport: ["width=device-width"],
  canonicals: ["https://shop.test/shoes"],
  languages: [
    { code: "en-US", href: "https://shop.test/shoes" },
    { code: "de", href: "https://shop.test/de/schuhe" },
    { code: "x-default", href: "https://shop.test/shoes" },
  ],
  policies: [],
  data: [null],
  insecure: [],
  uncrawlable: none,
  vague: none,
  broken: none,
  distorted: none,
  blurred: none,
  oversized: none,
};
const SEEN = {
  headers: {
    "content-security-policy":
      "script-src 'self' 'nonce-abc'; frame-ancestors 'none'",
    "strict-transport-security": "max-age=31536000",
    "x-content-type-options": "nosniff",
  },
  errors: 0,
  robots: {
    status: 200,
    type: "text/plain",
    text: "User-agent: *\nDisallow: /cart",
  },
};
const SEARCH = [
  "document-title",
  "meta-description",
  "http-status-code",
  "is-crawlable",
  "robots-txt",
  "crawlable-anchors",
  "link-text",
  "canonical",
  "hreflang",
  "structured-data",
];
const PRACTICES = [
  "is-on-https",
  "doctype",
  "charset",
  "viewport",
  "image-broken",
  "image-aspect-ratio",
  "image-size-responsive",
  "image-oversized",
  "errors-in-console",
  "csp-xss",
  "clickjacking",
  "content-type-options",
  "has-hsts",
];

const headers = (changes) => ({
  headers: { ...SEEN.headers, ...changes },
});
const robots = (changes) => ({ robots: { ...SEEN.robots, ...changes } });
const csp = (policy) =>
  headers({ "content-security-policy": `frame-ancestors 'none'; ${policy}` });

// Each fault alone: what of the page or of what was seen of it is other than it should be, the one check that
// is to fail, and what it is to say.
const FAULTS = [
  ["document-title", { title: "" }, /none/],
  ["meta-description", { descriptions: [] }, /none/],
  ["meta-description", { descriptions: [""] }, /none/],
  ["http-status-code", { status: 404 }, /404/],
  ["is-crawlable", { robotsMeta: ["noindex, follow"] }, /noindex/],
  ["is-crawlable", { robotsMeta: ["none"] }, /none/],
  [
    "is-crawlable",
    {},
    /otherbot: noindex/,
    headers({ "x-robots-tag": "otherbot: noindex" }),
  ],
  [
    "is-crawlable",
    {},
    /robots\.txt/,
    robots({ text: "User-agent: *\nDisallow: /sho" }),
  ],
  ["robots-txt", {}, /line 1: is no rule/, robots({ text: "Hello" })],
  ["robots-txt", {}, /503/, robots({ status: 503, text: "" })],
  ["robots-txt", {}, /web page/, robots({ type: "text/html" })],
  ["crawlable-anchors", { uncrawlable: one }, /1 element/],
  ["link-text", { vague: { ...one, count: 4 } }, /4 elements/],
  ["canonical", { canonicals: ["/shoes"] }, /no full address/],
  [
    "canonical",
    { canonicals: ["https://a.test/", "https://b.test/"] },
    /several/,
  ],
  ["canonical", { canonicals: ["https://shop.test/"] }, /front page/],
  [
    "hreflang",
    { languages: [{ code: "en", href: "/en" }] },
    /en has no full address/,
  ],
  ...[
    ["xx", /no such language/],
    ["en-ZZ", /no such region/],
    ["e", /no language code/],
    ["", /no language code/],
  ].map(([code, says]) => [
    "hreflang",
    { languages: [{ code, href: "https://shop.test/en" }] },
    says,
  ]),
  ["structured-data", { data: [null, "Unexpected token }"] }, /Unexpected/],
  ["is-on-https", { insecure: ["http://cdn.test/a.js"] }, /cdn\.test/],
  ["doctype", { quirks: true, doctype: null }, /none/],
  ["doctype", { quirks: true }, /old/],
  ["charset", { charset: "windows-1252" }, /windows-1252/],
  ["viewport", { viewport: [] }, /phones/],
  ["viewport", { viewport: ["user-scalable=yes"] }, /no width/],
  ["image-broken", { broken: one }, /1 element/],
  ["image-aspect-ratio", { distorted: one }, /1 element/],
  ["image-size-responsive", { blurred: one }, /1 element/],
  ["image-oversized", { oversized: one }, /1 element/],
  ["errors-in-console", {}, /3 logged/, { errors: 3 }],
  [
    "csp-xss",
    {},
    /it has none/,
    headers({
      "content-security-policy": undefined,
      "x-frame-options": "DENY",
    }),
  ],
  ["csp-xss", {}, /nothing of scripts/, csp("img-src 'self'")],
  ["csp-xss", {}, /unsafe-inline/, csp("default-src 'self' 'unsafe-inline'")],
  ["csp-xss", {}, /any site run \(https:\)/, csp("script-src https:")],
  ["csp-xss", {}, /any site run \(\*\)/, csp("script-src *")],
  [
    "clickjacking",
    {},
    /neither/,
    headers({ "content-security-policy": "script-src 'self'" }),
  ],
  [
    "content-type-options",
    {},
    /not set/,
    headers({ "x-content-type-options": undefined }),
  ],
  [
    "has-hsts",
    {},
    /not set/,
    headers({ "strict-transport-security": "max-age=0" }),
  ],
];

test("a page without a fault passes every check there is", () => {
  for (const [group, checks] of [
    ["search", SEARCH],
    ["practices", PRACTICES],
  ]) {
    assert.deepEqual(pageChecks(group, GOOD, SEEN), {
      failed: [],
      passed: checks.length,
    });
    for (const check of checks) {
      assert.equal(groupOfCheck(check), group);
      assert.deepEqual(pageChecks(group, GOOD, SEEN, check), {
        failed: [],
        passed: 1,
      });
    }
  }
  assert.equal(groupOfCheck("image-alt"), "");
});

test("each fault fails the one check it is for, which says what it is", () => {
  for (const [check, facts, says, seen = {}] of FAULTS) {
    const page = { ...GOOD, ...facts };
    const all = ["search", "practices"].flatMap(
      (group) => pageChecks(group, page, { ...SEEN, ...seen }).failed,
    );
    const told = JSON.stringify([check, facts, seen, all]);
    assert.deepEqual(
      all.map((each) => each.check),
      [check],
      told,
    );
    assert.match(all[0].found, says, told);
    assert.ok(all[0].help, told);
  }
  assert.deepEqual(
    [...new Set(FAULTS.map(([check]) => check))].sort(),
    [...SEARCH, ...PRACTICES].sort(),
    "every check has a fault here",
  );
});

test("what is no fault is not taken for one", () => {
  const fine = [
    [{ url: "http://localhost:3000/a", canonicals: [], insecure: [] }, {}],
    [{ url: "http://app.localhost/a", canonicals: [] }, {}],
    [
      { canonicals: ["https://shop.test/shoes", "https://shop.test/shoes"] },
      {},
    ],
    [{ policies: ["script-src 'self'"] }, csp("img-src 'self'")],
    [{}, csp("script-src 'unsafe-inline' 'nonce-abc'")],
    [{}, csp("script-src 'strict-dynamic' https: 'unsafe-inline'")],
    [{}, headers({ "x-frame-options": "SAMEORIGIN" })],
    [{}, robots({ status: 404, text: "" })],
    [{}, { robots: null }],
    [{ status: 0 }, {}],
  ];
  for (const [facts, seen] of fine) {
    for (const group of ["search", "practices"]) {
      const { failed } = pageChecks(
        group,
        { ...GOOD, ...facts },
        { ...SEEN, ...seen },
      );
      assert.deepEqual(failed, [], JSON.stringify([facts, seen]));
    }
  }
});

test("what could not be seen is not counted as in order", () => {
  const blind = pageChecks("practices", GOOD, { ...SEEN, headers: null });
  assert.equal(blind.passed, PRACTICES.length - 4);
  assert.match(blind.not_checked, /security headers.*browser_reload/);
  const quiet = pageChecks(
    "search",
    { ...GOOD, status: 0 },
    { ...SEEN, robots: null },
  );
  assert.equal(quiet.passed, SEARCH.length - 2);
});

test("robots.txt is read as crawlers read it", () => {
  const disallows = (text, path) => readRobotsTxt(text, path).disallows;
  const all = (rules) => "User-agent: *\n" + rules;
  for (const [rules, path, expected] of [
    ["Disallow: /", "/a", true],
    ["Disallow:", "/a", false],
    ["Disallow: /a\nAllow: /a/b", "/a/b/c", false],
    ["Disallow: /a\nAllow: /a/b", "/a/c", true],
    ["Allow: /a\nDisallow: /a/b", "/a/b/c", true],
    ["Disallow: /page\nAllow: /page", "/page", false],
    ["Disallow: /*.pdf$", "/x/y.pdf", true],
    ["Disallow: /*.pdf$", "/x/y.pdf?z", false],
    ["Disallow: /a*b*c", "/a1b2c3", true],
    ["Disallow: /a*b*c", "/a1c2b3", false],
    ["Disallow: /exact$", "/exactly", false],
    ["Disallow: *shop", "/my/shop", true],
    ["DISALLOW : /up # why", "/up", true],
  ]) {
    assert.equal(disallows(all(rules), path), expected, `${rules} | ${path}`);
  }
  // Rules are of the crawlers named right before them.
  const groups =
    "User-agent: a\nUser-agent: *\nDisallow: /both\n\nUser-agent: b\nDisallow: /only-b";
  assert.equal(disallows(groups, "/both"), true);
  assert.equal(disallows(groups, "/only-b"), false);
  assert.equal(
    disallows("User-agent: *\nUser-agent: a\nDisallow: /both", "/both"),
    true,
  );
  assert.deepEqual(
    readRobotsTxt(
      "\ufeffDisallow: /early\n# a remark\nUser-agent: *\nDisallow: private\nSitemap: /map.xml\nSitemap: https://a.test/map.xml\nCrawl-delay: 5\nWhatever: 1\nNonsense",
      "/",
    ).problems,
    [
      "line 1: disallow comes before any user-agent",
      'line 4: disallow has to begin with "/" or "*"',
      "line 5: a sitemap needs a full address",
      "line 8: unknown rule whatever",
      "line 9: is no rule: Nonsense",
    ],
  );
});

const broken = (rule, impact, tags, examples, elements = examples.length) => ({
  rule,
  impact,
  tags,
  elements,
  help: `Help for ${rule}`,
  help_url: `https://help.test/${rule}`,
  examples,
});

test("what axe finds is told worst first, with what is the same about all elements said once", () => {
  const { report, elements } = accessibilityReport({
    version: "4.14.1",
    failed: [
      broken(
        "region",
        "moderate",
        ["cat.keyboard", "best-practice"],
        [{ target: ["p"], any: ["Not in a landmark"], all: [] }],
      ),
      broken(
        "odd",
        null,
        ["wcag2a", "wcag111"],
        [{ target: ["#odd"], any: [], all: [] }],
      ),
      broken(
        "image-alt",
        "critical",
        ["wcag2a", "wcag111", "section508"],
        [
          { target: ["#a"], any: ["No alt", "No title"], all: ["Bad"] },
          {
            target: ["#frame", ["#host", "img"]],
            any: ["No alt", "No title"],
            all: ["Bad"],
          },
        ],
        7,
      ),
      broken(
        "color-contrast",
        "serious",
        ["wcag2aa", "wcag143", "wcag1412"],
        [
          { target: ["#b"], any: ["2.8, needs 4.5"], all: [] },
          { target: ["#c"], any: ["3.1, needs 4.5"], all: [] },
        ],
      ),
    ],
    unsure: [],
    passed: ["a", "b"],
    not_applicable: 60,
  });
  assert.deepEqual(
    report.failed.map(({ rule }) => rule),
    ["image-alt", "color-contrast", "region", "odd"],
  );
  const [images, contrast, region, odd] = report.failed;
  assert.deepEqual(images, {
    rule: "image-alt",
    impact: "critical",
    help: "Help for image-alt",
    wcag: ["1.1.1 A"],
    elements: 7,
    why: "Bad; needs one of: No alt; No title",
    examples: [
      { selector: "#a" },
      { selector: "#host >>> img", in_frame: "#frame" },
    ],
  });
  assert.deepEqual(contrast.wcag, ["1.4.3 AA", "1.4.12 AA"]);
  assert.equal(contrast.why, undefined);
  assert.deepEqual(
    contrast.examples.map(({ why }) => why),
    ["2.8, needs 4.5", "3.1, needs 4.5"],
  );
  assert.equal(region.best_practice, true);
  assert.equal(odd.impact, undefined);
  assert.equal(report.passed, 2);
  // The examples are handed out to be named.
  elements[0].example.element = "img#a";
  assert.equal(images.examples[0].element, "img#a");
  assert.equal(elements.length, 6);
});

test("Chrome's issues are counted by what they are, and kept back where a policy says so", () => {
  const issue = (code, details, session = null) => ({
    issue: { code: `${code}Issue`, details: { [`${code}Details`]: details } },
    session,
  });
  const heard = [
    ...[1, 2, 3, 4, 5].map((n) =>
      issue("Deprecation", {
        type: "SyncXhr",
        sourceCodeLocation: { url: `https://a.test/${n}.js`, lineNumber: 9 },
      }),
    ),
    issue("Generic", { errorType: "FormLabel", violatingNodeId: 12 }, "S1"),
    issue("Generic", {
      errorType: "NavigationEntryMarkedSkippable",
      request: { url: "https://a.test/before" },
    }),
    issue("Cookie", {
      cookie: { name: "sid", domain: "a.test" },
      cookieExclusionReasons: ["ExcludeSameSiteNoneInsecure"],
      cookieWarningReasons: [],
      request: { url: "https://a.test/login" },
      siteForCookies: "https://top.test/",
    }),
    issue("Cors", {
      corsErrorStatus: { corsError: "MissingAllowOriginHeader" },
      request: { url: "https://blocked.test/data" },
    }),
    issue("QuirksMode", { frameId: "BLOCKED", url: "https://a.test/" }),
  ];
  const { issues, hidden, nodes } = issuesReport(heard, {
    address: (url) => url.startsWith("https://blocked.test/"),
    frame: (id) => id === "BLOCKED",
  });
  assert.equal(hidden, 2);
  assert.deepEqual(issues[0], {
    issue: "Deprecation",
    kind: "SyncXhr",
    count: 5,
    examples: [1, 2, 3].map((n) => ({ at: `https://a.test/${n}.js:10` })),
  });
  assert.deepEqual(
    issues.find((each) => each.issue === "Cookie"),
    {
      issue: "Cookie",
      kind: "ExcludeSameSiteNoneInsecure",
      count: 1,
      examples: [{ url: "https://a.test/login", cookie: "sid" }],
    },
  );
  assert.equal(issues.length, 3, "how the tab was navigated is no issue");
  assert.deepEqual(
    nodes.map(({ node, session }) => [node, session]),
    [[12, "S1"]],
  );
  nodes[0].put("label");
  const [form] = issues.filter((each) => each.issue === "Generic");
  assert.deepEqual(form.examples, [{ element: "label" }]);
});

test("the axe-core that ships is the published file of the version the notices name", () => {
  const shipped = read("../browser/extension/vendor/axe.min.js");
  const wanted = JSON.parse(read("../package.json")).devDependencies[
    "axe-core"
  ];
  const [, version] = /^\/\*! axe v(\S+)/.exec(
    shipped.subarray(0, 40).toString(),
  );
  assert.equal(version, wanted);
  assert.ok(
    read("../THIRD_PARTY_NOTICES.md").includes(`axe-core ${version}`),
    "THIRD_PARTY_NOTICES.md names another version",
  );
  const published = new URL(
    "../node_modules/axe-core/axe.min.js",
    import.meta.url,
  );
  if (existsSync(published)) {
    assert.ok(
      shipped.equals(readFileSync(published)),
      "copy node_modules/axe-core/axe.min.js to browser/extension/vendor/",
    );
  }
});

const SITE = "https://shop.test";

// A worker at a page with a frame of its own process ("NEAR"), one of another site ("FAR", in the session
// "far") and one nothing is heard from ("DEAF", in "deaf"). @p answers has what each script put to them gives.
async function audited({ answers = {}, policy, args = {}, robotsTxt } = {}) {
  const asked = [];
  const fetched = [];
  let worlds = 0;
  const frameOf = new Map();
  const place = (id, url) => ({ id, url, loaderId: `load ${id}` });
  const frames = { near: "NEAR", far: "FAR", deaf: "DEAF" };
  const kind = (expression) =>
    ["runPartial", "finishRun", "delete globalThis.axe", "shadowSelect"].find(
      (word) => expression.includes(word),
    ) || (expression.includes("descriptions") ? "facts" : "load");
  const b = await attachedBrowser("100", {
    exported: ["setCurrentTab"],
    live: "sessions",
    globals: {
      AbortSignal,
      fetch: async (url, options) => {
        const { href } = new URL(url, "chrome-extension://self/");
        fetched.push([href, options]);
        if (href.endsWith("axe.min.js")) {
          return new Response("window.axe = {};");
        }
        if (!robotsTxt) {
          throw new TypeError("Failed to fetch");
        }
        return new Response(robotsTxt, {
          headers: { "content-type": "text/plain" },
        });
      },
    },
    overrides: {
      "runtime.getURL": (path) => `chrome-extension://self/${path}`,
    },
    cdp: (_tab, method, params, session = null) => {
      if (session === "deaf" && method !== "Runtime.enable") {
        return new Promise(() => {});
      }
      if (method === "Page.getFrameTree") {
        const tree = {
          far: { frame: place("FAR", "https://far.test/") },
          null: {
            frame: place("MAIN", `${SITE}/`),
            childFrames: [{ frame: place("NEAR", `${SITE}/near`) }],
          },
        }[session];
        return { frameTree: tree };
      }
      if (method === "Page.createIsolatedWorld") {
        worlds += 1;
        frameOf.set(worlds, params.frameId);
        return { executionContextId: worlds };
      }
      if (method === "DOM.describeNode") {
        return { node: { frameId: frames[params.objectId] } };
      }
      if (
        method !== "Runtime.evaluate" ||
        !frameOf.has(params.contextId) ||
        params.expression.includes("earlierRequestsFn") // each frame is asked that as it comes
      ) {
        return undefined;
      }
      const what = kind(params.expression);
      const frame = frameOf.get(params.contextId);
      asked.push([what, frame, session, params.expression]);
      const own = answers[what] && answers[what](frame);
      if (own instanceof Error) {
        return {
          exceptionDetails: { exception: { description: own.message } },
        };
      }
      if (own !== undefined) {
        return { result: { value: JSON.stringify(own) } };
      }
      if (what === "shadowSelect") {
        const [found] = /near|far|deaf/.exec(params.expression) || [];
        return {
          result: found
            ? { className: "HTMLIFrameElement", objectId: found }
            : { value: [] },
        };
      }
      return { result: {} };
    },
  });
  const tab = b.addTab({ url: `${SITE}/` });
  await command(b.port, "newTab", {}).catch(() => {});
  const id = [...b.tabs.keys()].at(-1);
  b.tabs.get(id).url = `${SITE}/`;
  void tab;
  const event = (method, params, session) =>
    b.fire(
      "debugger.onEvent",
      { tabId: id, ...(session ? { sessionId: session } : {}) },
      method,
      params,
    );
  await command(b.port, "getValue", { tab_id: id, selector: "x" }).catch(
    () => {},
  );
  for (const [sessionId, targetId] of [
    ["far", "FAR"],
    ["deaf", "DEAF"],
  ]) {
    event("Target.attachedToTarget", {
      sessionId,
      waitingForDebugger: false,
      targetInfo: {
        type: "iframe",
        targetId,
        parentFrameId: "MAIN",
        url: `https://${sessionId}.test/`,
      },
    });
  }
  await settle();
  const reply = await command(b.port, "audit", {
    tab_id: id,
    ...args,
    ...(policy ? { origin_policy: policy } : {}),
  });
  return { b, id, event, reply, report: reply.payload || {}, asked, fetched };
}

const FRAMES = (frame) =>
  frame === "MAIN"
    ? {
        frames: ["near", "far", "deaf"].map((name) => ({
          selector: name,
          steps: [`#${name}`],
          context: { of: name },
        })),
        partial: null,
      }
    : { frames: [], partial: { of: frame } };
const FOUND = {
  version: "4.14.1",
  failed: [
    broken(
      "image-alt",
      "critical",
      ["wcag2a", "wcag111"],
      [{ target: ["#far", "img"], any: ["No alt"], all: [] }],
    ),
  ],
  unsure: [],
  passed: ["a"],
  not_applicable: 1,
};

test("axe is run in every frame that answers, and what they found is put together in order", async () => {
  const { reply, report, asked } = await audited({
    args: { only: "accessibility" },
    answers: { runPartial: FRAMES, finishRun: () => FOUND },
  });
  const { accessibility } = report;
  assert.ok(accessibility, JSON.stringify(reply));
  assert.equal(accessibility.frames_not_checked, 1);
  assert.equal(accessibility.frames_blocked_by_policy, undefined);
  assert.deepEqual(
    asked.filter(([what]) => what === "runPartial").map(([, frame]) => frame),
    ["MAIN", "NEAR", "FAR"],
  );
  const finish = asked.find(([what]) => what === "finishRun");
  assert.equal(finish[1], "MAIN");
  assert.ok(
    finish[3].includes(
      JSON.stringify([
        JSON.stringify({ of: "NEAR" }),
        JSON.stringify({ of: "FAR" }),
        null,
      ]),
    ),
    finish[3].slice(-600),
  );
  assert.ok(finish[3].includes('"target-size":{"enabled":true}'));
  assert.ok(!finish[3].includes("color-contrast-enhanced"));
  const forgotten = asked
    .filter(([what]) => what.startsWith("delete"))
    .map(([, frame]) => frame);
  assert.deepEqual(forgotten.sort(), ["FAR", "MAIN", "NEAR"]);
});

test("a frame the policy blocks is not looked into", async () => {
  const { report, asked } = await audited({
    args: { only: "accessibility", level: "AAA" },
    policy: { blocked: ["https://far.test"] },
    answers: { runPartial: FRAMES, finishRun: () => FOUND },
  });
  assert.equal(report.accessibility.frames_blocked_by_policy, 1);
  assert.ok(!asked.some(([, frame]) => frame === "FAR"));
  assert.ok(
    asked
      .find(([what]) => what === "finishRun")[3]
      .includes('"color-contrast-enhanced":{"enabled":true}'),
  );
});

test("an audit that fails says why, and leaves nothing of axe behind", async () => {
  const { reply, asked } = await audited({
    args: { rule: "no-such-rule" },
    answers: {
      runPartial: () => new Error("unknown rule `no-such-rule`"),
    },
  });
  assert.match(reply.error, /could not be audited: unknown rule/);
  assert.ok(asked.some(([what]) => what.startsWith("delete")));
  const [, , , run] = asked.find(([what]) => what === "runPartial");
  assert.ok(run.includes('{"type":"rule","values":["no-such-rule"]}'));
});

test("the extension asks for robots.txt itself, without the user's cookies, and only when it is wanted", async () => {
  const facts = () => ({ ...GOOD, url: `${SITE}/cart/1` });
  const first = await audited({
    args: { only: "search" },
    answers: { facts },
    robotsTxt: "User-agent: *\nDisallow: /cart",
  });
  assert.deepEqual(
    Array.from(first.report.search.failed, (each) => each.check),
    ["is-crawlable"],
    JSON.stringify(first.reply),
  );
  assert.equal(first.report.practices, undefined);
  assert.equal(first.report.accessibility, undefined);
  const [[url, options], ...others] = first.fetched;
  assert.equal(url, `${SITE}/robots.txt`);
  assert.equal(options.credentials, "omit");
  assert.equal(options.redirect, "error");
  assert.deepEqual(others, []);
  const second = await audited({
    args: { only: "practices" },
    answers: { facts },
  });
  assert.deepEqual(second.fetched, []);
  assert.match(second.report.practices.not_checked, /security headers/);
  const lone = await audited({
    args: { rule: "canonical" },
    answers: { facts },
  });
  assert.equal(lone.report.search.passed, 1);
  assert.equal(lone.report.search.failed.length, 0);
});

test("what a page said before the debugger was attached to it is in its console, as nobody's doing", async () => {
  const said = (text, executionContextId, timestamp) => ({
    type: "error",
    args: [{ type: "string", value: text }],
    executionContextId,
    timestamp,
  });
  let b = null;
  const tell = (tabId, method, params) =>
    b.fire("debugger.onEvent", { tabId }, method, params);
  b = await attachedBrowser("100", {
    exported: ["setCurrentTab"],
    live: "sessions",
    // Chrome tells what it has kept while the domain is being enabled, before it says that it is.
    cdp: (tabId, method) => {
      if (method === "Page.getFrameTree") {
        return { frameTree: { frame: { id: "MAIN", url: `${SITE}/` } } };
      }
      if (method === "Runtime.enable") {
        tell(tabId, "Runtime.executionContextCreated", {
          context: {
            id: 3,
            origin: SITE,
            name: "",
            auxData: { isDefault: true, frameId: "MAIN" },
          },
        });
        tell(tabId, "Runtime.consoleAPICalled", said("early", 3, 1234.6));
        tell(tabId, "Runtime.consoleAPICalled", said("of another page", 2, 1));
        tell(tabId, "Runtime.exceptionThrown", {
          timestamp: 2,
          exceptionDetails: { text: "thrown in it", executionContextId: 2 },
        });
      }
      if (method === "Log.enable") {
        tell(tabId, "Log.entryAdded", {
          entry: { level: "error", source: "network", text: "404" },
        });
      }
      return undefined;
    },
  });
  const opened = await command(b.port, "newTab", {});
  const tab_id = opened.payload.tab_id;
  const ask = async (args = {}) =>
    (await command(b.port, "console", { tab_id, ...args })).payload;
  const first = await ask();
  assert.deepEqual(Array.from(first.entries, ({ text }) => text).sort(), [
    "404",
    "early",
  ]);
  const early = first.entries.find(({ text }) => text === "early");
  assert.equal(early.timestamp_ms, 1235);
  const [session] = b.worker.sessions;
  assert.equal(session.tabs.get(tab_id).consoleErrors, 0);
  // Said from now on, it counts.
  tell(tab_id, "Runtime.consoleAPICalled", said("later", 3, 2000));
  assert.equal((await ask()).total, 3);
  assert.equal(session.tabs.get(tab_id).consoleErrors, 1);
});
