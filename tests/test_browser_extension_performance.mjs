// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
//
// browser_performance: what is made of a trace, with events whose times are set by hand so that what the
// report has to say of them is known, and how the worker takes one.
//
// tests/e2e/performance_e2e.mjs holds the same report against what a real page measures of itself.

import { test } from "node:test";
import assert from "node:assert/strict";
import { gunzipSync, gzipSync } from "node:zlib";

import {
  eventsOfTab,
  newSightings,
  noteFrames,
  noteSeen,
  traceReport,
} from "../browser/extension/lib/trace_report.js";
import { fastClock, settle } from "./extension_harness.mjs";
import { attachedBrowser } from "./browser_model.mjs";

const SITE = "https://shop.test";
const ADS = "https://ads.test";
const PAGE = { pid: 7, tid: 1 };
const START_MS = 9_000_000; // since the machine came up
const us = (ms) => Math.round((START_MS + ms) * 1000);
const seconds = (ms) => (START_MS + ms) / 1000;

const mark = (name, ms, data = {}, frame = "MAIN") => ({
  name,
  ph: "R",
  ...PAGE,
  ts: us(ms),
  args: { data, frame },
});
const span = (name, from, ms, data = {}) => ({
  name,
  ph: "X",
  ...PAGE,
  ts: us(from),
  dur: Math.round(ms * 1000),
  args: { data },
});
const NAMES = [
  {
    name: "thread_name",
    ph: "M",
    ...PAGE,
    ts: 0,
    args: { name: "CrRendererMain" },
  },
];
const navigated = (ms, url = `${SITE}/`) =>
  mark("navigationStart", ms, {
    documentLoaderURL: url,
    navigationId: "NAV",
    isOutermostMainFrame: true,
  });
const show = (url) => url;
const without = (site) => (url) => (url.startsWith(site) ? null : url);

// What the debugger saw: the page, and what @p more puts in.
function sightings(more = () => {}) {
  const seen = newSightings();
  noteFrames(seen, { frame: { id: "MAIN", url: `${SITE}/` } }, true);
  more({
    seen,
    note: (method, params, isPage = true) =>
      noteSeen(seen, method, params, isPage),
    asks: (
      id,
      url,
      from,
      { until, kb = 1, status = 200, frame = "MAIN", type = "Script" } = {},
    ) => {
      noteSeen(
        seen,
        "Network.requestWillBeSent",
        {
          requestId: id,
          timestamp: seconds(from),
          type,
          frameId: frame,
          request: { url },
        },
        true,
      );
      if (until === undefined) {
        return;
      }
      noteSeen(
        seen,
        "Network.responseReceived",
        {
          requestId: id,
          response: {
            status,
            timing: { requestTime: seconds(from), receiveHeadersStart: 5 },
          },
        },
        true,
      );
      noteSeen(
        seen,
        "Network.loadingFinished",
        {
          requestId: id,
          timestamp: seconds(until),
          encodedDataLength: kb * 1024,
        },
        true,
      );
    },
  });
  return seen;
}
const report = (events, seen = sightings(), tell = show) =>
  traceReport([...NAMES, ...events], seen, tell).report;

// A sample of what the thread is at, each millisecond, as V8 tells of them: @p stack is
// [name, url, line] from the outermost call to the innermost.
function profile(from, runs) {
  const nodes = [];
  const idOf = (stack) => {
    let parent;
    for (let depth = 1; depth <= stack.length; depth += 1) {
      const key = JSON.stringify(stack.slice(0, depth));
      let node = nodes.find((each) => each.key === key);
      if (!node) {
        const [functionName, url = "", line = 1] = stack[depth - 1];
        node = {
          key,
          id: nodes.length + 1,
          ...(parent ? { parent } : {}),
          callFrame: { functionName, url, lineNumber: line - 1 },
        };
        nodes.push(node);
      }
      parent = node.id;
    }
    return parent;
  };
  const samples = [];
  const timeDeltas = [];
  let last = from;
  for (const [ms, stack] of runs) {
    samples.push(idOf(stack));
    timeDeltas.push((ms - last) * 1000);
    last = ms;
  }
  return [
    {
      name: "Profile",
      ph: "P",
      id: "0x1",
      ...PAGE,
      ts: us(from),
      args: { data: { startTime: us(from) } },
    },
    {
      name: "ProfileChunk",
      ph: "P",
      id: "0x1",
      ...PAGE,
      tid: 99,
      ts: us(last),
      args: { data: { cpuProfile: { nodes, samples }, timeDeltas } },
    },
  ];
}
const every = (from, to, stack, step = 1) =>
  Array.from({ length: Math.ceil((to - from) / step) }, (_, i) => [
    from + i * step,
    stack,
  ]);

test("a load is told by Chrome's own marks, counted from where the page set off", () => {
  const seen = sightings(({ asks }) => {
    asks("NAV", `${SITE}/`, 102, { until: 260, type: "Document" });
    asks("7.2", `${SITE}/hero.png`, 270, { until: 640, kb: 50, type: "Image" });
  });
  const told = report(
    [
      navigated(100),
      mark("firstContentfulPaint", 600, { navigationId: "NAV" }),
      mark("largestContentfulPaint::Candidate", 600, {
        navigationId: "NAV",
        isOutermostMainFrame: true,
        nodeId: 4,
        nodeName: "H1",
        type: "text",
      }),
      mark("LargestImagePaint::Candidate", 700, {
        DOMNodeId: 8,
        imageUrl: `${SITE}/hero.png`,
      }),
      mark("largestContentfulPaint::Candidate", 700, {
        navigationId: "NAV",
        isOutermostMainFrame: true,
        nodeId: 8,
        nodeName: "IMG",
        type: "image",
        imageLoadStart: 170,
        imageLoadEnd: 540,
      }),
      // What a frame paints is not the page's paint.
      mark("largestContentfulPaint::Candidate", 900, {
        navigationId: "OTHER",
        isOutermostMainFrame: false,
        nodeId: 9,
        type: "text",
      }),
      mark("domContentLoadedEventEnd", 650),
      mark("loadEventEnd", 2700),
    ],
    seen,
  );
  assert.deepEqual(told.metrics, {
    ttfb_ms: 7,
    fcp_ms: 500,
    lcp_ms: 600,
    dom_content_loaded_ms: 550,
    load_ms: 2600,
    cls: 0,
    tbt_ms: 0,
  });
  assert.deepEqual(told.largest_paint, {
    element: "IMG",
    url: `${SITE}/hero.png`,
    phases: {
      ttfb_ms: 7,
      load_delay_ms: 163,
      load_ms: 370,
      render_delay_ms: 60,
    },
  });
  assert.equal(told.over_ms, 2600);
});

test("a time is rated by the bounds web.dev gives", () => {
  const rated = (fcp) =>
    report([
      navigated(0),
      mark("firstContentfulPaint", fcp, { navigationId: "NAV" }),
    ]).ratings.fcp;
  assert.deepEqual([1800, 1801, 3000, 3001].map(rated), [
    "good",
    "needs improvement",
    "needs improvement",
    "poor",
  ]);
});

test("shifts count by the worst run of them, and not what the user brought about", () => {
  const shift = (ms, score, more = {}) =>
    mark("LayoutShift", ms, {
      weighted_score_delta: score,
      had_recent_input: false,
      impacted_nodes: [{ node_id: Math.round(ms) }],
      ...more,
    });
  const cls = (...shifts) => report([navigated(0), ...shifts]).metrics.cls;
  assert.equal(cls(shift(100, 0.05), shift(900, 0.05)), 0.1);
  assert.equal(
    cls(shift(100, 0.05), shift(1101, 0.06)),
    0.06,
    "a second apart",
  );
  assert.equal(
    cls(shift(100, 0.05), shift(500, 0.4, { had_recent_input: true })),
    0.05,
  );
  assert.equal(
    cls(
      ...[0, 900, 1800, 2700, 3600, 4500, 5400].map((ms) => shift(ms + 1, 0.1)),
    ),
    0.6,
    "five seconds of them at most",
  );
  const { layout_shifts: told } = report([
    navigated(0),
    shift(100, 0.01),
    shift(900, 0.05),
  ]);
  assert.deepEqual(told, [
    { at_ms: 900, score: 0.05 },
    { at_ms: 100, score: 0.01 },
  ]);
  const { nodes } = traceReport(
    [...NAMES, navigated(0), shift(100, 0.01)],
    sightings(),
    show,
  );
  assert.deepEqual(
    nodes.map(({ node }) => node),
    [100],
  );
});

test("the slowest interaction is told with its parts, and one in fifty is let off", () => {
  const timing = (id, at, duration, more = {}) => ({
    ...mark("EventTiming", at),
    ph: "b",
    args: {
      frame: "MAIN",
      data: {
        interactionId: id,
        type: "click",
        nodeId: 5,
        timeStamp: at,
        processingStart: at + 10,
        processingEnd: at + 70,
        duration,
        ...more,
      },
    },
  });
  const told = report([
    navigated(0),
    timing(1, 300, 200),
    // The same press: its other events take their part of the time and add none.
    timing(1, 290, 208, {
      type: "pointerdown",
      processingStart: 291,
      processingEnd: 292,
    }),
    timing(0, 400, 900), // not an interaction
  ]);
  assert.equal(told.metrics.inp_ms, 208);
  assert.deepEqual(told.interactions, [
    {
      type: "click",
      at_ms: 290,
      ms: 208,
      input_delay_ms: 1,
      handlers_ms: 79,
      drawing_ms: 128,
    },
  ]);
  // A button held for a second is not a page at work for a second.
  const handled = (start) => ({
    processingStart: start,
    processingEnd: start + 5,
  });
  const held = report([
    navigated(0),
    timing(1, 300, 32, { type: "pointerdown", ...handled(302) }),
    timing(1, 1300, 40, { type: "pointerup", ...handled(1301) }),
    timing(1, 1301, 40, { type: "click", ...handled(1307) }),
  ]);
  assert.deepEqual(held.interactions, [
    {
      type: "pointerup",
      at_ms: 1300,
      ms: 40,
      input_delay_ms: 1,
      handlers_ms: 11,
      drawing_ms: 28,
    },
  ]);
  // The click that led to the page was the last one's.
  const later = report([
    navigated(1000),
    timing(1, 200, 640),
    timing(2, 1500, 32, handled(1501)),
  ]);
  assert.equal(later.metrics.inp_ms, 32);
  assert.deepEqual(
    later.interactions.map(({ at_ms: at }) => at),
    [500],
  );
  const many = (count) =>
    report([
      navigated(0),
      ...Array.from({ length: count }, (_, i) =>
        timing(i + 1, i * 1000, 1000 - i),
      ),
    ]).metrics.inp_ms;
  assert.deepEqual([49, 50, 100].map(many), [1000, 999, 998]);
});

test("the main thread's time is each kind's own, and its long tasks block by what is over 50 ms", () => {
  const told = report([
    navigated(0),
    mark("firstContentfulPaint", 200, { navigationId: "NAV" }),
    span("RunTask", 10, 90), // before anything is painted nobody is kept waiting
    span("RunTask", 160, 100), // 60 ms of it after the paint: 10 over
    span("RunTask", 300, 120),
    span("FunctionCall", 301, 100, {
      url: `${SITE}/app.js`,
      functionName: "go",
    }),
    span("Layout", 320, 30), // asked for by the script: layout, not script
    span("RunTask", 500, 49),
    // Another thread's.
    { ...span("RunTask", 600, 500), tid: 2 },
  ]);
  assert.equal(told.metrics.tbt_ms, 80);
  assert.equal(told.main_thread.busy_ms, 359);
  assert.equal(told.main_thread.long_tasks, 3);
  assert.deepEqual(told.main_thread.by_kind_ms, {
    other: 259,
    script: 70,
    style_and_layout: 30,
  });
  assert.deepEqual(told.scripts, [
    { url: `${SITE}/app.js`, ms: 70, functions: ["go:0 70 ms"] },
  ]);
  assert.deepEqual(told.main_thread.longest[0], {
    at_ms: 300,
    ms: 120,
    script: `${SITE}/app.js`,
    function: "go:0",
  });
});

test("a script's time is the trace's, however seldom the thread was looked at", () => {
  const app = `${SITE}/app.js`;
  const lib = `${SITE}/lib.js`;
  const run = [
    navigated(0),
    span("RunTask", 100, 80),
    span("EvaluateScript", 100, 80, { url: app }),
  ];
  const inApp = ["start", app, 3];
  const inLib = ["render", lib, 40];
  const scripts = (runs) => report([...run, ...profile(50, runs)]).scripts;
  const half = [
    { url: app, ms: 40, functions: ["start:3 40 ms"] },
    { url: lib, ms: 40, functions: ["render:40 40 ms"] },
  ];
  assert.deepEqual(
    scripts([
      ...every(100, 140, [inApp]),
      ...every(140, 180, [inApp, inLib]),
      [180, [["(idle)"]]],
    ]),
    half,
  );
  // Looked at four times, the last one long before the next: 60 ms after it returned.
  assert.deepEqual(
    scripts([
      [100, [inApp]],
      [120, [inApp]],
      [140, [inApp, inLib]],
      [160, [inApp, inLib]],
      [240, [["(idle)"]]],
    ]),
    half,
  );
  // Nor at first, for as long as half of it took.
  assert.deepEqual(
    scripts([
      [140, [inApp]],
      [160, [inApp, inLib]],
      [180, [["(idle)"]]],
    ]),
    half,
  );
  // Not looked at at all.
  assert.deepEqual(
    scripts([
      [50, [["(idle)"]]],
      [300, [["(idle)"]]],
    ]),
    [{ url: app, ms: 80, functions: ["(anonymous):0 80 ms"] }],
  );
  // What the browser does for a script is the script's: told by the function that asked for it.
  assert.deepEqual(
    scripts([
      ...every(100, 180, [inApp, ["querySelectorAll"]]),
      [180, [["(program)"]]],
    ]),
    [{ url: app, ms: 80, functions: ["start:3 80 ms"] }],
  );
});

test("requests are the debugger's: each hop, each failure, once, and none of the page before", () => {
  const seen = sightings(({ asks, note }) => {
    asks("OLD", `${SITE}/before.js`, 50, { until: 160 });
    asks("NAV", `${SITE}/old-address`, 99, { type: "Document" });
    note("Network.requestWillBeSent", {
      requestId: "NAV",
      timestamp: seconds(140),
      type: "Document",
      frameId: "MAIN",
      request: { url: `${SITE}/` },
      redirectResponse: {
        status: 302,
        encodedDataLength: 512,
        timing: { requestTime: seconds(100), receiveHeadersStart: 39 },
      },
    });
    asks("NAV", `${SITE}/`, 140, { until: 200, type: "Document" });
    asks("7.1", `${SITE}/slow.css`, 210, {
      until: 510,
      kb: 4,
      type: "Stylesheet",
    });
    asks("7.1", `${SITE}/slow.css`, 211); // by the frame's session as well
    asks("7.3", `${ADS}/ad.js`, 220);
    note("Network.loadingFailed", {
      requestId: "7.3",
      timestamp: seconds(230),
    });
    asks("7.4", `${SITE}/gone.js`, 230, { until: 240, status: 404 });
    asks("7.5", "data:image/png;base64,AAAA", 230);
    asks("7.6", `${SITE}/endless`, 250);
  });
  const { network } = report(
    [
      navigated(100),
      mark("ResourceSendRequest", 210, {
        requestId: "7.1",
        frame: "MAIN",
        url: `${SITE}/slow.css`,
        renderBlocking: "blocking",
      }),
      mark("ResourceSendRequest", 230, {
        requestId: "7.4",
        frame: "MAIN",
        url: `${SITE}/gone.js`,
        renderBlocking: "non_blocking",
      }),
      mark("loadEventEnd", 600),
    ],
    seen,
  );
  assert.equal(network.requests, 6);
  assert.equal(network.kb, 6.5);
  const css = {
    url: `${SITE}/slow.css`,
    type: "stylesheet",
    from_ms: 110,
    ms: 300,
    kb: 4,
  };
  assert.deepEqual(network.render_blocking, [css]);
  assert.deepEqual(network.slowest, [
    css,
    { url: `${SITE}/`, type: "document", from_ms: 40, ms: 60, kb: 1 },
    {
      url: `${SITE}/old-address`,
      type: "document",
      from_ms: 0,
      ms: 40,
      kb: 0.5,
    },
    {
      url: `${ADS}/ad.js`,
      type: "script",
      from_ms: 120,
      ms: 10,
      kb: 0,
      status: "failed",
    },
    {
      url: `${SITE}/gone.js`,
      type: "script",
      from_ms: 130,
      ms: 10,
      kb: 1,
      status: 404,
    },
  ]);
  assert.deepEqual(network.by_host, [
    { host: "shop.test", requests: 5, kb: 6.5 },
    { host: "ads.test", requests: 1, kb: 0 },
  ]);
});

test("more requests than are kept are said to be so", () => {
  const seen = sightings(({ asks }) => {
    for (let i = 0; i <= 5000; i += 1) {
      asks(`7.${i}`, `${SITE}/${i}`, 10 + i / 100);
    }
  });
  assert.deepEqual([seen.requests.size, seen.lost], [5000, true]);
});

// A page with an ad in its own process, and one with another tab in it.
const SHARED = [
  navigated(0),
  mark("firstContentfulPaint", 100, { navigationId: "NAV" }),
  mark(
    "ResourceSendRequest",
    20,
    { requestId: "7.9", frame: "AD", url: `${SITE}/cdn/ad.js` },
    "AD",
  ),
  // Read by the browser before it is run: whose it is, that does not say.
  span("v8.compile", 190, 5, { url: `${SITE}/cdn/ad.js` }),
  span("RunTask", 200, 100),
  {
    ...span("EvaluateScript", 200, 100, {
      url: `${SITE}/cdn/ad.js`,
      frame: "AD",
    }),
  },
  mark("LayoutShift", 300, { weighted_score_delta: 0.5, frame: "AD" }, "AD"),
  span("RunTask", 400, 60),
  span("EvaluateScript", 400, 60, { url: `${SITE}/cdn/app.js`, frame: "MAIN" }),
  ...profile(150, [
    ...every(200, 300, [["show", `${SITE}/cdn/ad.js`, 1]]),
    ...every(400, 460, [["app", `${SITE}/cdn/app.js`, 1]]),
    [460, [["(idle)"]]],
  ]),
];
const withAd = () =>
  sightings(({ note, asks }) => {
    note("Page.frameAttached", { frameId: "AD", parentFrameId: "MAIN" });
    note("Page.frameNavigated", {
      frame: { id: "AD", parentId: "MAIN", url: `${ADS}/` },
    });
    asks("7.9", `${SITE}/cdn/ad.js`, 20, { until: 30, frame: "AD" });
    asks("7.8", `${SITE}/cdn/app.js`, 21, { until: 30 });
  });

test("a frame the policy blocks has nothing told of it", () => {
  const open = report(SHARED, withAd());
  assert.deepEqual(
    open.scripts.map(({ ms }) => ms),
    [105, 60],
  );
  assert.equal(open.metrics.cls, 0.5);
  const told = report(SHARED, withAd(), without(ADS));
  assert.ok(!JSON.stringify(told).includes("ad.js"), JSON.stringify(told));
  assert.deepEqual(told.scripts, [
    { url: `${SITE}/cdn/app.js`, ms: 60, functions: ["app:1 60 ms"] },
  ]);
  assert.equal(told.metrics.cls, 0);
  assert.deepEqual(
    [told.network.requests, told.network.blocked_by_policy],
    [2, 1],
  );
  assert.equal(
    eventsOfTab(SHARED, withAd(), (url) => new URL(url).origin !== ADS),
    null,
  );
  assert.equal(
    eventsOfTab(SHARED, withAd(), () => true),
    SHARED,
  );
});

test("a frame inside a blocked one, or one that was elsewhere before, is as blocked", () => {
  for (const more of [
    ({ note }) => {
      note("Page.frameAttached", { frameId: "OUT", parentFrameId: "MAIN" });
      note("Page.frameNavigated", {
        frame: { id: "OUT", parentId: "MAIN", url: `${ADS}/` },
      });
      note("Page.frameAttached", { frameId: "AD", parentFrameId: "OUT" });
      note("Page.frameNavigated", {
        frame: { id: "AD", parentId: "OUT", url: `${SITE}/fine` },
      });
    },
    ({ note }) => {
      for (const url of [`${ADS}/`, `${SITE}/fine`]) {
        note("Page.frameNavigated", {
          frame: { id: "AD", parentId: "MAIN", url },
        });
      }
    },
    ({ note }) => {
      note("Page.frameNavigated", {
        frame: { id: "OUT", parentId: "MAIN", url: `${ADS}/` },
      });
      note("Page.frameNavigated", {
        frame: { id: "AD", parentId: "OUT", url: "about:srcdoc" },
      });
    },
  ]) {
    assert.equal(report(SHARED, sightings(more)).metrics.cls, 0.5);
    assert.equal(report(SHARED, sightings(more), without(ADS)).metrics.cls, 0);
  }
});

test("a tab that was at a blocked page while it was measured is not told of", () => {
  const seen = sightings(({ note }) =>
    note("Page.frameNavigated", { frame: { id: "MAIN", url: `${ADS}/` } }),
  );
  assert.throws(
    () => report(SHARED, seen, without(ADS)),
    /origin policy blocks/,
  );
});

test("another tab in the same process is neither in the report nor in the trace that is kept", () => {
  const seen = sightings(({ asks }) =>
    asks("7.8", `${SITE}/cdn/app.js`, 21, { until: 30 }),
  );
  const told = report(SHARED, seen);
  assert.ok(!JSON.stringify(told).includes("ad.js"), JSON.stringify(told));
  assert.equal(told.metrics.cls, 0);
  const kept = eventsOfTab([...NAMES, ...SHARED], seen, () => true);
  assert.ok(!JSON.stringify(kept).includes("ad.js"));
  assert.ok(JSON.stringify(kept).includes("app.js"));
  assert.ok(kept.some(({ name }) => name === "thread_name"));
  assert.ok(kept.some(({ name }) => name === "RunTask"));
});

test("a page in use has no load told of it", () => {
  const seen = sightings(({ asks }) =>
    asks("7.8", `${SITE}/more.json`, 21, { until: 30 }),
  );
  const told = report(
    [
      mark("SetLayerTreeId", 5),
      span("RunTask", 400, 60),
      span("FunctionCall", 400, 60, {
        url: `${SITE}/app.js`,
        functionName: "go",
      }),
    ],
    seen,
  );
  assert.deepEqual(told.metrics, { cls: 0 });
  assert.equal(told.over_ms, 455);
  assert.equal(told.main_thread.long_tasks, 1);
  assert.deepEqual(told.scripts, [
    { url: `${SITE}/app.js`, ms: 60, functions: ["go:0 60 ms"] },
  ]);
  assert.equal(told.network.requests, 1);
});

// -- the worker ---------------------------------------------------------------------------------------

const TRACE = [
  ...NAMES,
  navigated(0),
  mark("firstContentfulPaint", 100, { navigationId: "NAV" }),
  mark("LayoutShift", 200, {
    weighted_score_delta: 0.02,
    impacted_nodes: [{ node_id: 5 }],
  }),
];

// A tab at a page, whose trace is @p events; @p answer has the first word on what the debugger is asked.
async function measuredTab({
  events = TRACE,
  answer = () => undefined,
  reload,
} = {}) {
  const packed = gzipSync(JSON.stringify({ traceEvents: events }));
  let read = 0;
  let scripts = 0;
  const clock = fastClock(50);
  const b = await attachedBrowser("100", {
    exported: ["setCurrentTab"],
    live: "sessions",
    globals: clock.globals,
    cdp: (tabId, method, params) => {
      const own = answer(method, params, b);
      if (own !== undefined) {
        return own;
      }
      switch (method) {
        case "Page.addScriptToEvaluateOnNewDocument":
          return { identifier: String(++scripts) };
        case "Page.getFrameTree":
          return { frameTree: { frame: { id: "MAIN", url: `${SITE}/` } } };
        case "Tracing.start":
          read = 0;
          return {};
        case "Tracing.end":
          setTimeout(() => {
            b.fire("debugger.onEvent", { tabId }, "Tracing.tracingComplete", {
              dataLossOccurred: false,
              stream: "7",
            });
          }, 5);
          return {};
        case "IO.read": {
          const piece = packed.subarray(read, read + 100);
          read += piece.length;
          return {
            base64Encoded: true,
            data: piece.toString("base64"),
            eof: read === packed.length,
          };
        }
        case "DOM.resolveNode":
          return { object: { objectId: `node ${params.backendNodeId}` } };
        case "Runtime.callFunctionOn":
          return { result: { value: `div#${params.objectId}` } };
        default:
          return undefined;
      }
    },
    overrides: {
      "tabs.reload": async (id, options) => {
        b.reloads.push({ ...options });
        await (reload ? reload(b) : undefined);
        const tab = b.tabs.get(id);
        const { url } = tab;
        const now = (event, props) => {
          Object.assign(tab, props);
          if (event === "onUpdated") {
            b.fire("tabs.onUpdated", id, props, b.copy(tab));
          } else {
            const details = { tabId: id, frameId: 0, url };
            b.fire(`webNavigation.${event}`, details);
          }
        };
        now("onUpdated", { status: "loading" });
        void clock.sleep(20).then(() => {
          now("onBeforeNavigate");
          now("onCommitted");
          now("onUpdated", { status: "complete" });
        });
      },
    },
  });
  b.reloads = [];
  const tab = b.addTab({ url: `${SITE}/`, title: "Shop", status: "complete" });
  b.worker.setCurrentTab(b.session, b.copy(tab));
  await settle();
  let asked = 0;
  const measure = async (args = {}) => {
    const id = `p-${++asked}`;
    b.port.emit({
      type: "command",
      id,
      cmd: "performance",
      tab_id: tab.id,
      ...args,
    });
    for (;;) {
      const reply = b.port.posted.find(
        (frame) => frame.id === id && frame.type !== "progress",
      );
      if (reply) {
        return reply.type === "error"
          ? { error: String(reply.error.message || reply.error) }
          : JSON.parse(JSON.stringify(reply.payload));
      }
      await clock.sleep(20);
    }
  };
  const asks = () => b.calls.cdp.map(({ method }) => method);
  // The scripts Chrome puts into each new document that draw the control frame.
  const drawn = () => {
    const added = b.calls.cdp.filter(
      ({ method, params }) =>
        method === "Page.addScriptToEvaluateOnNewDocument" &&
        params.source.includes("control_badge"),
    ).length;
    return (
      added -
      asks().filter(
        (method) => method === "Page.removeScriptToEvaluateOnNewDocument",
      ).length
    );
  };
  return { b, tab, measure, asks, drawn, clock };
}

test("a page is measured as it loads anew, with nothing of ours drawn into it", async () => {
  const during = [];
  let ran = false;
  const at = await measuredTab({
    reload: (b) => {
      const { calls } = b;
      const since = calls.cdp.findIndex(
        ({ method }) => method === "Tracing.start",
      );
      ran = calls.cdp
        .slice(since)
        .some(({ method }) => method === "Runtime.evaluate");
      during.push(at.drawn(), b.session.tabs.get(at.tab.id).trace !== null);
      calls.casting = calls.cdp
        .map(({ method }) => method)
        .filter((m) => /Screencast/.test(m));
    },
  });
  const told = await at.measure();
  assert.equal(told.error, undefined);
  assert.deepEqual(during, [0, true]);
  assert.ok(ran, "the profiler starts in a script of ours");
  assert.deepEqual(at.b.reloads, [{ bypassCache: true }]);
  assert.deepEqual(
    at.b.calls.casting,
    ["Page.startScreencast"],
    "a page nobody sees is drawn",
  );
  assert.equal(at.drawn(), 1, "the frame is drawn into the next page again");
  await at.clock.sleep(200);
  assert.ok(at.asks().includes("Page.stopScreencast"));
  assert.equal(told.metrics.fcp_ms, 100);
  assert.equal(told.load_complete, true);
  assert.deepEqual(told.layout_shifts, [
    { at_ms: 200, score: 0.02, element: "div#node 5" },
  ]);
  assert.ok(!("trace_data" in told));
  assert.ok(at.asks().includes("IO.close"));
  const order = at.asks();
  assert.ok(
    order.indexOf("Page.removeScriptToEvaluateOnNewDocument") <
      order.indexOf("Tracing.start"),
  );
  await at.measure({ keep_cache: true });
  assert.deepEqual(at.b.reloads[1], { bypassCache: false });
});

test("a page in use is measured from start to stop, once at a time", async () => {
  const at = await measuredTab();
  assert.match(
    (await at.measure({ action: "stop" })).error,
    /Nothing is being measured/,
  );
  assert.deepEqual(
    [await at.measure({ action: "start" })].map(({ ok, measuring }) => [
      ok,
      measuring,
    ]),
    [[true, true]],
  );
  assert.equal(at.drawn(), 0);
  // The page came up, and an action went by: either has the frame drawn again otherwise.
  const draws = () =>
    at.b.calls.cdp.filter(
      ({ method, params }) =>
        method === "Runtime.evaluate" &&
        params.expression.includes("control_badge"),
    ).length;
  const before = draws();
  at.b.fire(
    "debugger.onEvent",
    { tabId: at.tab.id },
    "Page.loadEventFired",
    {},
  );
  await settle();
  assert.equal(draws(), before);
  assert.match(
    (await at.measure({ action: "start" })).error,
    /measured already/,
  );
  assert.match((await at.measure()).error, /measured already/);
  const told = await at.measure({ action: "stop", save_trace: true });
  assert.equal(told.metrics.cls, 0.02);
  assert.equal(at.drawn(), 1);
  assert.ok(draws() > before, "and is there when it is over");
  assert.deepEqual(at.b.reloads, []);
  const kept = JSON.parse(
    gunzipSync(Buffer.from(told.trace_data, "base64")).toString(),
  );
  assert.deepEqual(kept.traceEvents, TRACE);
  // Two empty frames, for the page to have drawn what came of the last thing done to it.
  const order = at.b.calls.cdp;
  const waited = order.findIndex(({ params }) =>
    /requestAnimationFrame\(done\)/.test(params?.expression),
  );
  assert.ok(
    waited > 0 &&
      waited < order.findIndex(({ method }) => method === "Tracing.end"),
  );
});

test("a measurement that is canceled before it began does nothing to the tab", async () => {
  for (const [action, held] of [
    ["load", "Page.getFrameTree"],
    ["load", "Tracing.start"],
    ["start", "Page.getFrameTree"],
    ["start", "Tracing.start"],
  ]) {
    let letGo = null;
    const at = await measuredTab({
      answer: (method) => {
        if (method !== held || letGo !== null || !at?.b.reloads) {
          return undefined;
        }
        return new Promise((resolve) => {
          letGo = () =>
            resolve(
              held === "Tracing.start"
                ? {}
                : { frameTree: { frame: { id: "MAIN", url: `${SITE}/` } } },
            );
        });
      },
    });
    const what = `${action}, at ${held}`;
    const { tab_id } = { tab_id: at.tab.id };
    at.b.port.emit({
      type: "command",
      id: "c-1",
      cmd: "performance",
      tab_id,
      action,
    });
    await settle();
    assert.equal(typeof letGo, "function", what);
    at.b.port.emit({ type: "cancel" });
    letGo();
    const tab = at.b.session.tabs.get(at.tab.id);
    for (let i = 0; i < 100 && (i < 5 || tab.trace !== null); i += 1) {
      await at.clock.sleep(100);
    }
    assert.deepEqual(at.b.reloads, [], what);
    assert.equal(
      at.asks().includes("Tracing.start"),
      held === "Tracing.start",
      what,
    );
    assert.equal(tab.trace, null, what);
    assert.equal(at.drawn(), 1, what);
    letGo = () => {};
    assert.equal((await at.measure()).error, undefined, what);
  }
});

test("what does not work out leaves the tab as it was", async () => {
  const cases = [
    [
      {
        answer: (method) =>
          method === "Tracing.start"
            ? Promise.reject(new Error("Tracing has already been started"))
            : undefined,
      },
      /would not start measuring \(Tracing has already been started\)/,
    ],
    [
      { reload: () => Promise.reject(new Error("No tab with id")) },
      /No tab with id/,
    ],
    [
      {
        answer: (method) =>
          method === "IO.read"
            ? Promise.reject(new Error("Invalid stream handle"))
            : undefined,
      },
      /Invalid stream handle/,
    ],
    [
      { answer: (method) => (method === "Tracing.end" ? {} : undefined) },
      /did not hand over/,
    ],
  ];
  for (const [options, says] of cases) {
    const at = await measuredTab(options);
    assert.match((await at.measure()).error, says);
    assert.equal(at.drawn(), 1, String(says));
    assert.equal(at.b.session.tabs.get(at.tab.id).trace, null);
    await at.clock.sleep(200);
    const casts = at.asks().filter((method) => /Screencast/.test(method));
    assert.deepEqual(
      casts,
      ["Page.startScreencast", "Page.stopScreencast"],
      String(says),
    );
  }
});

test("a tab the debugger lost while it was measured can be measured again", async () => {
  const at = await measuredTab();
  await at.measure({ action: "start" });
  at.b.fire("debugger.onDetach", { tabId: at.tab.id }, "target_closed");
  await settle();
  assert.match(
    (await at.measure({ action: "stop" })).error,
    /Nothing is being measured/,
  );
  assert.equal((await at.measure()).metrics.fcp_ms, 100);
});

test("a trace with a blocked frame in it is not handed over, and that is said", async () => {
  const frames = {
    frameTree: {
      frame: { id: "MAIN", url: `${SITE}/` },
      childFrames: [{ frame: { id: "AD", parentId: "MAIN", url: `${ADS}/` } }],
    },
  };
  const at = await measuredTab({
    answer: (method) => (method === "Page.getFrameTree" ? frames : undefined),
  });
  const policy = { blocked: [ADS] };
  const told = await at.measure({ save_trace: true, origin_policy: policy });
  assert.equal(told.metrics.fcp_ms, 100);
  assert.ok(!("trace_data" in told));
  assert.match(told.trace_not_saved, /origin policy blocks/);
  assert.ok("trace_data" in (await at.measure({ save_trace: true })));
});
