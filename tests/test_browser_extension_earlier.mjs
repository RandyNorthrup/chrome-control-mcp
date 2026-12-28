// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
//
// What a page did before the session was attached to it, and while it was being: what its document says it had
// asked for, how that goes together with what the debugger tells, and that nothing said meanwhile is lost.
//
// tests/e2e/first_moments_e2e.mjs holds the same against a real server's log.

import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";

import {
  earlierRequestsFn,
  eventTime,
  missedRequests,
  requestedAt,
} from "../browser/extension/lib/earlier_requests.js";
import { attachedBrowser, command } from "./browser_model.mjs";
import { plain } from "./frames_model.mjs";
import { settle } from "./extension_harness.mjs";

const SITE = "https://shop.test";

// -- what a document says ------------------------------------------------------------------------------

// Has a document of @p entries, whose clock began at 1,000,000 and has run for @p ran ms, say what it asked for.
function toldBy(
  entries,
  { since, most = 200, chars = 512, ran = 5000, readyState = "complete" },
) {
  const zero = 1000000;
  const of = (kind) =>
    entries
      .filter(({ entryType }) => entryType === kind)
      .map((entry) => ({ redirectEnd: 0, responseStatus: 200, ...entry }));
  const performance = {
    timeOrigin: zero,
    now: () => ran,
    getEntriesByType: of,
  };
  const said = vm.runInNewContext(
    `(${earlierRequestsFn.toString()})(${since}, ${most}, ${chars})`,
    {
      performance,
      document: { readyState },
      location: { href: `${SITE}/shoes#red` },
      Date: { now: () => zero + ran },
    },
  );
  return JSON.parse(said);
}
const navigation = (more = {}) => ({
  entryType: "navigation",
  name: `${SITE}/shoes#red`,
  initiatorType: "navigation",
  startTime: 0,
  responseStart: 40,
  responseEnd: 60,
  ...more,
});
const resource = (name, startTime, more = {}) => ({
  entryType: "resource",
  name,
  initiatorType: "img",
  startTime,
  responseStart: startTime + 10,
  responseEnd: startTime + 15,
  ...more,
});

test("a document tells of what it asked for until it was watched, and of nothing that was no request", () => {
  const told = toldBy(
    [
      navigation(),
      resource(`${SITE}/one.png`, 100),
      resource(`${SITE}/frame`, 110, { initiatorType: "iframe" }),
      resource("blob:https://shop.test/1", 120),
      resource("https://cdn.test/far.png", 130, {
        responseStart: 0,
        responseStatus: 0,
      }),
      resource(`${SITE}/later.png`, 300),
    ],
    { since: 1000200 },
  );
  assert.equal(told.url, `${SITE}/shoes#red`);
  assert.deepEqual(
    told.made.map(({ url, status, start, took, end }) => [
      url,
      status,
      start - 1000000,
      took,
      end - 1000000,
    ]),
    [
      [`${SITE}/shoes`, 200, 0, 40, 40],
      [`${SITE}/one.png`, 200, 100, 10, 110],
      ["https://cdn.test/far.png", 0, 130, null, 145],
    ],
  );
  assert.equal(told.whole, true);
  const blank = toldBy([navigation({ name: "about:blank" })], {
    since: 1000200,
    readyState: "interactive",
  });
  assert.deepEqual([blank.made, blank.whole], [[], false]);
  const led = toldBy([navigation({ redirectEnd: 25 })], { since: 1000200 });
  assert.deepEqual([led.made[0].start, led.made[0].took], [1000025, 15]);
});

test("a document tells of no more than there is room for, the last of them", () => {
  const many = Array.from({ length: 9 }, (_, i) =>
    resource(`${SITE}/${i}?${"x".repeat(50)}`, i),
  );
  const { made } = toldBy(many, { since: 1001000, most: 3, chars: 21 });
  assert.deepEqual(
    made.map(({ url }) => url),
    [`${SITE}/6?x`, `${SITE}/7?x`, `${SITE}/8?x`],
  );
});

// -- with what the debugger told ------------------------------------------------------------------------

const made = (url, start, more = {}) => ({
  url,
  initiator: "img",
  contentType: "",
  status: 200,
  start,
  took: 10,
  end: start + 10,
  ...more,
});

test("a request both tell of is told of once, and one that is repeated as often as it was made", () => {
  const poll = `${SITE}/poll`;
  const logged = [
    { url: poll, timestamp_ms: 1030, ms: 25, type: "Fetch" },
    { url: `${SITE}/else`, timestamp_ms: 505, ms: 5, type: "Fetch" },
  ];
  const missed = missedRequests(
    [500, 800, 1000, 1600].map((at) =>
      made(poll, at, { initiator: "fetch", took: 20, end: at + 20 }),
    ),
    logged,
  );
  assert.deepEqual(
    missed.map(({ timestamp_ms: at }) => at),
    [520, 820, 1620],
  );
  assert.deepEqual(missed[0], {
    url: poll,
    type: "Fetch",
    status: 200,
    ms: 20,
    timestamp_ms: 520,
    earlier: true,
  });
});

test("the nearest in time is the same one, and one long after is another", () => {
  const url = `${SITE}/a`;
  const after = [{ url, timestamp_ms: 1300, ms: 0 }];
  assert.equal(missedRequests([made(url, 1000)], after).length, 1);
  const logged = [{ url, timestamp_ms: 1200, ms: 0 }];
  const missed = missedRequests([made(url, 1190), made(url, 1000)], logged);
  assert.deepEqual(
    missed.map(({ timestamp_ms: at }) => at),
    [1010],
  );
});

test("one that was wanted long before it was sent is the same, if its answer came after", () => {
  const url = `${SITE}/`;
  const sent = (at) => [{ url, timestamp_ms: at + 30, ms: 30 }];
  const document = made(url, 1000, { took: 900, end: 1900 });
  assert.deepEqual(missedRequests([document], sent(1700)), []);
  assert.deepEqual(missedRequests([document], sent(2100)), []);
  assert.equal(missedRequests([document], sent(2200)).length, 1);
  assert.equal(missedRequests([document], sent(700)).length, 1);
});

test("a kind the debugger could not tell is told by the document", () => {
  const entries = ["Other", "XHR"].map((type, i) => ({
    url: `${SITE}/${i}`,
    timestamp_ms: 110,
    ms: 10,
    type,
  }));
  const account = [0, 1].map((i) =>
    made(`${SITE}/${i}`, 100, { initiator: "fetch" }),
  );
  assert.deepEqual(missedRequests(account, entries), []);
  assert.deepEqual(
    entries.map(({ type }) => type),
    ["Fetch", "XHR"],
  );
});

test("each kind has the name the debugger has for it, and what is not known is left out", () => {
  const kinds = [
    ["navigation", "text/html", "/", "Document"],
    ["script", "", "/a", "Script"],
    ["image", "", "/a", "Image"],
    ["video", "", "/a", "Media"],
    ["track", "", "/a", "TextTrack"],
    ["xmlhttprequest", "text/css", "/a", "XHR"],
    ["beacon", "", "/a", "Ping"],
    ["link", "text/css; charset=utf-8", "/a", "Stylesheet"],
    ["css", "font/woff2", "/a", "Font"],
    ["link", "", "/a.css?v=1.png", "Stylesheet"],
    ["css", "", "/a.woff2#x", "Font"],
    ["other", "", "/favicon.ico", "Image"],
    ["link", "", "/b.mjs", "Script"],
    ["link", "", "/a.css/b", "Other"],
  ];
  for (const [initiator, contentType, path, type] of kinds) {
    const [entry] = missedRequests(
      [made(SITE + path, 1, { initiator, contentType, status: 0, took: null })],
      [],
    );
    assert.equal(entry.type, type, `${initiator} ${contentType} ${path}`);
    assert.ok(!("status" in entry) && !("ms" in entry));
  }
});

test("when a request was made is known from its answer, if that says so", () => {
  const response = { timing: { requestTime: 99.5 } };
  assert.equal(requestedAt({ timestamp: 100, response }, 2000), 1500);
  assert.ok(Number.isNaN(requestedAt({ timestamp: 100, response: {} }, 2000)));
});

test("an event counts from when it happened, however late it is heard of", () => {
  const clock = {};
  // Nothing says how far the clocks are apart yet: the quickest to arrive is closest.
  assert.equal(eventTime(clock, { timestamp: 10 }, 50000), 50000);
  assert.equal(eventTime(clock, { timestamp: 11 }, 53000), 51000);
  assert.equal(eventTime(clock, { timestamp: 12 }, 51500), 51500);
  assert.equal(eventTime(clock, { timestamp: 11 }, 60000), 50500);
  // A request says so, and nothing that is heard of later changes that but the next request.
  const request = { timestamp: 13, wallTime: 52.25 };
  assert.equal(eventTime(clock, request, 54000), 52250);
  assert.equal(eventTime(clock, { timestamp: 14 }, 53000), 53250);
  const later = { timestamp: 15, wallTime: 80 };
  assert.equal(eventTime(clock, later, 80010), 80000);
  assert.equal(eventTime(clock, { timestamp: 16 }, 81700), 81000);
  assert.equal(eventTime(clock, {}, 82000), 82000);
});

// -- the worker -----------------------------------------------------------------------------------------

// A tab whose page is loading as it is attached to. @p during is called as Chrome is asked for the page's
// requests, @p account is what its documents say they made, by frame.
async function opened({
  during = () => {},
  account = {},
  answer,
  attach,
  overrides = {},
} = {}) {
  const asked = [];
  const worlds = new Map();
  let b = null;
  const event = (method, params, sessionId) =>
    b.fire(
      "debugger.onEvent",
      { tabId: event.tabId, ...(sessionId ? { sessionId } : {}) },
      method,
      params,
    );
  b = await attachedBrowser("100", {
    exported: ["setCurrentTab"],
    live: "sessions",
    overrides: {
      ...overrides,
      ...(attach ? { "debugger.attach": (at) => attach(at, b) } : {}),
    },
    cdp: (tabId, method, params, sessionId) => {
      event.tabId = tabId;
      const own = answer && answer(method, params, sessionId);
      if (own !== undefined) {
        return own;
      }
      if (method === "Page.getFrameTree") {
        const id = sessionId ? "FAR" : "MAIN";
        return { frameTree: { frame: { id, url: `${SITE}/`, loaderId: "L" } } };
      }
      if (method === "Network.enable") {
        during(event, sessionId);
      }
      if (method === "Page.createIsolatedWorld") {
        worlds.set(worlds.size + 100, params.frameId);
        return { executionContextId: worlds.size + 99 };
      }
      if (params?.expression?.includes("earlierRequestsFn")) {
        const frame = worlds.get(params.contextId);
        asked.push(frame);
        const list = account[frame] || [];
        const value = {
          url: `${SITE}/`,
          whole: list.whole !== false,
          made: list.map((each) => ({ id: each.start, ...each })),
        };
        return { result: { value: JSON.stringify(value) } };
      }
      return undefined;
    },
  });
  const { payload } = await command(b.port, "newTab", {});
  const tab_id = payload.tab_id;
  const ask = async (cmd, args = {}) => {
    const reply = await command(b.port, cmd, { tab_id, ...args });
    return reply.type === "error"
      ? { error: String(reply.error.message || reply.error) }
      : plain(reply.payload);
  };
  await b.session.tabs.get(tab_id).attaching;
  await settle();
  const listed = async (args) =>
    (await ask("network", args)).requests.map(({ url, type, status }) => [
      url.slice(SITE.length),
      type,
      status,
    ]);
  return {
    b,
    tab_id,
    event,
    ask,
    listed,
    asked,
    tab: b.session.tabs.get(tab_id),
  };
}
const request = (id, url, type = "Image") => ({
  requestId: id,
  loaderId: "L",
  frameId: "MAIN",
  type,
  documentURL: `${SITE}/`,
  request: { url: SITE + url, method: "GET", headers: {} },
});
const response = (id, url, type = "Image", more = {}) => ({
  requestId: id,
  loaderId: "L",
  frameId: "MAIN",
  type,
  timestamp: 50,
  response: {
    url: SITE + url,
    status: 200,
    mimeType: "image/png",
    headers: {},
    timing: { requestTime: 49.9 },
    ...more,
  },
});

test("what Chrome tells while the attachment is made counts: requests, dialogs, where the page went", async () => {
  const at = await opened({
    during: (event) => {
      event("Page.frameNavigated", {
        frame: { id: "MAIN", loaderId: "L", url: `${SITE}/there` },
      });
      event("Network.requestWillBeSent", request("1", "/a.png"));
      event("Network.requestWillBeSent", request("2", "/slow.png"));
      event("Network.responseReceived", response("1", "/a.png"));
      event("Page.javascriptDialogOpening", {
        type: "alert",
        message: "At once",
        url: `${SITE}/there`,
      });
    },
  });
  assert.deepEqual(await at.listed(), [["/a.png", "Image", 200]]);
  assert.equal(at.tab.pageUrl, `${SITE}/there`);
  assert.equal(at.tab.mainFrameId, "MAIN");
  assert.deepEqual([...at.tab.inflightRequests], ["1", "2"]);
  const { method, params } = at.b.calls.cdp.find((call) =>
    /handleJavaScriptDialog/.test(call.method),
  );
  assert.ok(method && params.accept);
});

test("the first commands go right behind the attachment", async () => {
  const before = [];
  const at = await opened({
    attach: async (_target, b) => {
      await settle(); // Chrome takes its time to answer
      before.push(...b.calls.cdp.map(({ method }) => method));
    },
  });
  assert.deepEqual(before.slice(0, 2), ["Page.enable", "Network.enable"]);
  assert.equal(
    at.b.calls.cdp.filter(({ method }) => method === "Page.enable").length,
    1,
  );
});

test("an attachment an earlier worker left is taken over, and what Chrome says twice for that is told once", async () => {
  let tries = 0;
  let theirs = 0;
  const at = await opened({
    overrides: {
      "runtime.id": "self",
      "debugger.getTargets": async () => [
        { tabId: theirs, attached: true, extensionId: "self" },
      ],
    },
    attach: ({ tabId }) => {
      theirs = tabId;
      tries += 1;
      return tries === 1
        ? Promise.reject(new Error("Another debugger is already attached"))
        : Promise.resolve();
    },
    during: (event) => {
      event("Log.entryAdded", {
        entry: { level: "error", source: "network", text: "once" },
      });
    },
  });
  const { entries } = await at.ask("console");
  assert.equal(tries, 2);
  assert.deepEqual(
    entries.map(({ text, count = 1 }) => [text, count]),
    [["once", 1]],
  );
});

test("an attachment that is refused says why, whatever became of the commands behind it", async () => {
  const at = await opened({
    attach: () => Promise.reject(new Error("No tab with given id 7")),
    answer: () => Promise.reject(new Error("Debugger is not attached")),
  });
  assert.match(
    (await at.ask("network")).error,
    /Cannot attach to the tab: No tab with given id/,
  );
  assert.equal(at.tab.attached, false);
});

test("what a page had asked for before is in the log, in its place, and is asked for once", async () => {
  const start = Date.now() - 5000;
  const account = {
    MAIN: [
      made(`${SITE}/`, start, { initiator: "navigation" }),
      made(`${SITE}/gone.png`, start + 50, { status: 404 }),
    ],
  };
  const at = await opened({ account });
  at.event("Network.requestWillBeSent", request("9", "/new.png"));
  at.event("Network.responseReceived", response("9", "/new.png"));
  assert.deepEqual(await at.listed(), [
    ["/", "Document", 200],
    ["/gone.png", "Image", 404],
    ["/new.png", "Image", 200],
  ]);
  assert.deepEqual(await at.listed({ failed_only: true }), [
    ["/gone.png", "Image", 404],
  ]);
  assert.deepEqual(await at.listed({ method: "GET" }), [
    ["/new.png", "Image", 200],
  ]);
  const found = await at.ask("waitFor", {
    response_url: "/gone.png",
    timeout_ms: 1000,
  });
  assert.equal(found.satisfied, true, JSON.stringify(found));
  assert.deepEqual(at.asked, ["MAIN"]);
  await at.ask("network", { clear: true });
  // One whose answer was there before Chrome was asked is whole now: the page is asked again.
  at.event("Network.loadingFinished", { requestId: "77" });
  assert.deepEqual(await at.listed(), []);
  assert.deepEqual(at.asked, ["MAIN", "MAIN"]);
  account.MAIN.push(made(`${SITE}/large.json`, start + 60));
  at.event("Network.loadingFinished", { requestId: "78" });
  const large = await at.ask("waitFor", {
    response_url: "/large.json",
    timeout_ms: 300,
  });
  assert.equal(large.satisfied, true, "a wait asks as well");
});

test("what is known of a page's requests keeps to the origin policy", async () => {
  const start = Date.now() - 5000;
  const at = await opened({
    account: {
      MAIN: [
        made(`${SITE}/`, start, { initiator: "navigation" }),
        made("https://ads.test/ad.png", start + 50),
      ],
    },
  });
  const told = await at.ask("network", {
    origin_policy: { blocked: ["https://ads.test"] },
  });
  assert.deepEqual(
    told.requests.map(({ url }) => url),
    [`${SITE}/`],
  );
  assert.equal(told.blocked_by_policy, 1);
});

test("an answer to a request nobody saw made is told of, if it was made before", async () => {
  const at = await opened();
  const { watchedSince } = at.tab;
  const ago = (ms) => ({
    timing: { requestTime: 50 - (Date.now() - watchedSince + ms) / 1000 },
  });
  at.event(
    "Network.responseReceived",
    response("L", "/", "Document", {
      ...ago(40),
      headers: { "X-Frame-Options": "DENY" },
    }),
  );
  at.event(
    "Network.responseReceived",
    response("5", "/data", "Other", ago(20)),
  );
  at.event(
    "Network.responseReceived",
    response("5", "/data", "Other", ago(20)),
  );
  at.event(
    "Network.responseReceived",
    response("6", "/other", "XHR", ago(-900)),
  );
  at.event(
    "Network.responseReceived",
    response("7", "/when", "XHR", { timing: null }),
  );
  const inline = response("8", "", "Image", ago(20));
  inline.response.url = "data:image/png,x";
  at.event("Network.responseReceived", inline);
  const { requests } = await at.ask("network");
  assert.deepEqual(
    requests.map(({ url, type, earlier, request_id: id, method }) => [
      url.slice(SITE.length),
      type,
      earlier,
      id,
      method,
    ]),
    [
      ["/", "Document", true, "L", undefined],
      ["/data", "Other", true, "5", undefined],
    ],
  );
  assert.ok(requests[1].ms >= 20, JSON.stringify(requests));
  assert.deepEqual(plain(at.tab.documentHeaders.get("L")), {
    "x-frame-options": "DENY",
  });
});

test("a frame of another site tells of its own, once it answers", async () => {
  const start = Date.now() - 5000;
  let ready = null;
  const at = await opened({
    account: { FAR: [made(`${SITE}/far.png`, start)] },
    answer: (method, _params, sessionId) =>
      sessionId === "far" && method === "Page.enable"
        ? new Promise((resolve) => {
            ready = () => resolve({});
          })
        : undefined,
  });
  at.event("Target.attachedToTarget", {
    sessionId: "far",
    waitingForDebugger: false,
    targetInfo: { type: "iframe", targetId: "FAR", url: "https://far.test/" },
  });
  await settle();
  assert.deepEqual(at.asked, ["MAIN"]);
  const told = at.ask("network");
  await settle();
  ready();
  const { requests } = await told;
  assert.deepEqual(
    requests.map(({ url, frame_id: frame }) => [url, frame]),
    [[`${SITE}/far.png`, "FAR"]],
  );
});

test("a document that could not say, or was not whole, is asked again when somebody looks", async () => {
  const start = Date.now() - 5000;
  let between = true;
  const account = {
    FAR: Object.assign([made(`${SITE}/`, start + 20)], { whole: false }),
    MAIN: [made(`${SITE}/`, start)],
  };
  const at = await opened({
    account,
    answer: (method, _params, sessionId) =>
      sessionId === "far" && method === "Page.createIsolatedWorld" && between
        ? Promise.reject(new Error("No frame for given id found"))
        : undefined,
  });
  at.event("Target.attachedToTarget", {
    sessionId: "far",
    waitingForDebugger: false,
    targetInfo: { type: "iframe", targetId: "FAR", url: "https://far.test/" },
  });
  await settle();
  assert.deepEqual(at.asked, ["MAIN"]);
  between = false;
  const of = ["/", "Image", 200];
  assert.deepEqual(await at.listed(), [of, of]);
  account.FAR = [...account.FAR, made(`${SITE}/slow.png`, start + 30)];
  const all = [of, of, ["/slow.png", "Image", 200]];
  assert.deepEqual(await at.listed(), all);
  assert.deepEqual(await at.listed(), all);
  assert.deepEqual(
    at.asked,
    ["MAIN", "MAIN", "FAR", "MAIN", "FAR"],
    "and then no more",
  );
});

test("a request told of long after it was made is still the one its document tells of", async () => {
  const start = Date.now() - 5000;
  const account = {
    MAIN: [made(`${SITE}/one.png`, start, { took: 900, end: start + 900 })],
  };
  const at = await opened({ account });
  const told = (id, path, type) => {
    at.event("Network.requestWillBeSent", {
      ...request(id, path, type),
      timestamp: 50,
      wallTime: (start + 5) / 1000,
    });
    at.event("Network.responseReceived", {
      ...response(id, path, type),
      timestamp: 50.8,
    });
  };
  // The document said it first...
  told("9", "/one.png", "Other");
  // ...and is asked again after the debugger said another.
  told("10", "/two.png", "Image");
  account.MAIN.push(made(`${SITE}/two.png`, start + 1, { end: start + 820 }));
  // One is asked for twice in a row, and of one only the answer is told.
  told("11", "/again.png", "Image");
  told("12", "/again.png", "Image");
  at.event("Network.responseReceived", {
    ...response("13", "/three.png", "Image", { timing: { requestTime: 49 } }),
    timestamp: 49.6,
  });
  at.event("Network.loadingFinished", { requestId: "77", timestamp: 51 });
  const { requests } = await at.ask("network");
  const of = ({ url, type, ms, timestamp_ms: answered, request_id: id }) => [
    url.slice(SITE.length),
    type,
    ms,
    answered - start,
    id,
  ];
  assert.deepEqual(requests.map(of), [
    ["/three.png", "Image", 600, -395, "13"],
    ["/one.png", "Image", 800, 805, "9"],
    ["/two.png", "Image", 800, 805, "10"],
    ["/again.png", "Image", 800, 805, "11"],
    ["/again.png", "Image", 800, 805, "12"],
  ]);
  assert.deepEqual(at.asked, ["MAIN", "MAIN"]);
});

test("a document too busy to say keeps one caller waiting, and no other", async () => {
  const start = Date.now() - 5000;
  const account = { MAIN: Object.assign([], { whole: false }) };
  let answers = null;
  const at = await opened({
    account,
    answer: (method, params) =>
      answers && params?.expression?.includes("earlierRequestsFn")
        ? new Promise((resolve) => {
            answers.push(resolve);
          })
        : undefined,
  });
  const took = async () => {
    const began = Date.now();
    const told = await at.listed();
    return [Date.now() - began, told];
  };
  answers = [];
  const [first] = await took();
  assert.ok(first >= 900, `${first} ms`);
  for (let i = 0; i < 3; i += 1) {
    at.event("Network.loadingFinished", { requestId: "77" });
    const [again] = await took();
    assert.ok(again < 500, `${again} ms`);
  }
  assert.equal(answers.length, 1, "it is asked nothing more meanwhile");
  const [answer] = answers;
  answers = null;
  const value = { url: `${SITE}/`, whole: false, made: [] };
  answer({ result: { value: JSON.stringify(value) } });
  await settle();
  account.MAIN = [made(`${SITE}/slow.png`, start)];
  const [, told] = await took();
  assert.deepEqual(told, [["/slow.png", "Image", 200]], "and then it is again");
});

test("two documents that ask for the same thing at once have both asked for it", async () => {
  const start = Date.now() - 5000;
  const own = () => [made(`${SITE}/shared.js`, start, { end: start + 40 })];
  const at = await opened({ account: { MAIN: own(), FAR: own() } });
  // The debugger tells of the page's, and the frame's document of its own.
  const told = (id, frameId) => {
    const path = "/shared.js";
    const by = { frameId, timestamp: 50, wallTime: (start + 5) / 1000 };
    at.event("Network.requestWillBeSent", { ...request(id, path), ...by });
    const answer = { ...response(id, path), frameId, timestamp: 50.03 };
    at.event("Network.responseReceived", answer);
  };
  const attach = (frame) =>
    at.event("Target.attachedToTarget", {
      sessionId: frame.toLowerCase(),
      waitingForDebugger: false,
      targetInfo: { type: "iframe", targetId: frame, url: "https://far.test/" },
    });
  told("9", "MAIN");
  attach("FAR");
  await settle();
  const listed = async () =>
    (await at.ask("network")).requests.map(
      ({ request_id: id, frame_id: frame }) => [id, frame],
    );
  assert.deepEqual(await listed(), [
    ["9", undefined],
    [undefined, "FAR"],
  ]);
  // Of a third the debugger tells while the others are in the log.
  told("10", "NEAR");
  assert.deepEqual(
    (await listed()).map(([id]) => id),
    ["9", undefined, "10"],
  );
});
