// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
//
// browser_route: requests blocked or answered in the server's place.
//
// The rules themselves are plain functions and are tested as such. What the worker does with them
// is tested against a model of the browser that plays the part of Chrome holding a request: one
// held and never answered hangs the page, and one answered in the wrong session is not answered.
//
// tests/e2e/routes_e2e.mjs checks the same promises against a real Chrome and a real server.

import { test } from "node:test";
import assert from "node:assert/strict";

import { framesDroppedFirst } from "../browser/extension/lib/utils.js";
import {
  globMatches,
  makeRoute,
  MAX_ROUTES,
  routePatterns,
  routeRequest,
  routeView,
} from "../browser/extension/lib/routes.js";
import { attachedBrowser, command } from "./browser_model.mjs";
import { settle } from "./extension_harness.mjs";

const plain = (value) => JSON.parse(JSON.stringify(value));
const base64 = (text) => Buffer.from(text, "utf8").toString("base64");
const respond = (args = {}, id = 1) =>
  makeRoute(
    { action: "respond", url: "https://a.test/api", body: "{}", ...args },
    id,
  );
const block = (args = {}, id = 1) =>
  makeRoute({ action: "block", url: "https://a.test/api", ...args }, id);
const held = (url, { method = "GET", type = "Fetch", headers = {} } = {}) => ({
  requestId: "held",
  networkId: "net",
  resourceType: type,
  request: { url, method, headers },
});
const preflight = (url, method, headers = {}) =>
  held(url, {
    method: "OPTIONS",
    type: "Preflight",
    headers: {
      Origin: "https://page.test",
      "Access-Control-Request-Method": method,
      ...headers,
    },
  });
const headersOf = (reply) =>
  Object.fromEntries(
    reply.params.responseHeaders.map(({ name, value }) => [name, value]),
  );

// -- which addresses a rule is about --------------------------------------------------------------

test("a * stands for any run of characters, and nothing else is special", () => {
  for (const [pattern, text, matches] of [
    ["https://a.test/x", "https://a.test/x", true],
    ["https://a.test/x", "https://a.test/x?y", false],
    ["*", "", true],
    ["*/api/items*", "https://a.test/api/items?page=2", true],
    ["*/api/items", "https://a.test/api/items?page=2", false],
    ["https://a.test/*/end", "https://a.test/end", false],
    ["https://a.test/*/end", "https://a.test//end", true],
    ["*a*a*", "a", false],
    ["*a*a*", "aa", true],
    ["ab*ba", "aba", false],
    ["https://a.test/q?id=*", "https://a.test/qXid=1", false],
    ["*.test/(x)", "https://a.test/(x)", true],
  ]) {
    assert.equal(globMatches(pattern, text), matches, `${pattern} ${text}`);
  }
});

test("matching agrees with a regular expression on random addresses", () => {
  let seed = 20261226;
  const random = (below) => {
    seed = (seed * 48271) % 2147483647;
    return seed % below;
  };
  const word = (letters, longest) =>
    Array.from(
      { length: random(longest + 1) },
      () => letters[random(letters.length)],
    ).join("");
  let matched = 0;
  for (let round = 0; round < 5000; round += 1) {
    const pattern = word("ab*", 7);
    const text = word("ab", 9);
    const expected = new RegExp("^" + pattern.replaceAll("*", ".*") + "$").test(
      text,
    );
    assert.equal(globMatches(pattern, text), expected, `${pattern} ${text}`);
    matched += expected ? 1 : 0;
  }
  assert.ok(matched > 500 && matched < 4500, `${matched} of 5000 matched`);
});

test("a pattern made to be slow is not", () => {
  const started = performance.now();
  assert.equal(globMatches("*a".repeat(1000) + "b", "a".repeat(2000)), false);
  assert.ok(performance.now() - started < 200);
});

test("an address is compared as Chrome writes it", () => {
  assert.equal(block({ url: "HTTPS://A.test" }).url, "https://a.test/");
  assert.equal(block({ url: "https://a.test/x#part" }).url, "https://a.test/x");
  assert.equal(block({ url: " */x " }).url, "*/x");
  for (const url of ["/api/items", "a.test/x", "", "ftp://a.test/", "file:*"]) {
    assert.throws(() => block({ url }), /browser_route/, url);
  }
  assert.throws(() => block({ url: "/api/items" }), /"\*\/api\/items"/);
});

// -- what a rule may say ----------------------------------------------------------------------------

test("a rule that would run, outlive its answer, or send the page elsewhere is refused", () => {
  for (const [args, reason] of [
    [{ content_type: "text/html" }, /could run it/],
    [{ content_type: "Application/JavaScript" }, /could run it/],
    [{ content_type: "application/xhtml+xml" }, /could run it/],
    [{ headers: { "Content-Type": "text/html" } }, /could run it/],
    [{ resource_type: "script" }, /would run as the site/],
    [{ resource_type: "document" }, /would run as the site/],
    [{ resource_type: "other" }, /would run as the site/],
    [{ headers: { "Set-Cookie": "a=b" } }, /set-cookie/],
    [{ headers: { "clear-site-data": "*" } }, /clear-site-data/],
    [{ headers: { a: "b\r\nset-cookie: c=d" } }, /one line/],
    [{ headers: { "a b": "c" } }, /header names/],
    [{ headers: { a: 1 } }, /text values/],
    [{ status: 302 }, /does not redirect/],
    [{ status: 304 }, /does not redirect/],
    [{ status: 101 }, /200 to 299/],
    [{ status: 200.5 }, /200 to 299/],
    [{ resource_type: "page" }, /must be one of/],
    [{ method: "GE T" }, /not an HTTP method/],
    [{ times: 0 }, /times must be/],
  ]) {
    assert.throws(() => respond(args), reason, JSON.stringify(args));
  }
  assert.equal(block({ resource_type: "script" }).type, "Script");
});

test("the content type is the caller's, or follows from the body", () => {
  const type = (args) => respond(args).headers.get("content-type");
  assert.equal(type({ body: '{"a":1}' }), "application/json");
  assert.equal(type({ body: "hello" }), "text/plain; charset=utf-8");
  assert.equal(type({ body: "" }), "text/plain; charset=utf-8");
  assert.equal(type({ content_type: "text/csv" }), "text/csv");
  assert.equal(type({ headers: { "Content-Type": "text/css" } }), "text/css");
});

// -- which rule decides, and how ----------------------------------------------------------------------

test("the newest rule that is about a request decides it, while it has uses left", () => {
  const state = {
    routes: [
      respond({ body: "old" }, 1),
      block({ times: 1 }, 2),
      respond({ method: "post", body: "posted" }, 3),
    ],
    promised: [],
  };
  const url = "https://a.test/api";
  assert.equal(
    routeRequest(state, held(url, { method: "POST" }), base64).params.body,
    base64("posted"),
  );
  assert.equal(routeRequest(state, held(url), base64).how, "blocked");
  assert.equal(
    routeRequest(state, held(url), base64).params.body,
    base64("old"),
  );
  assert.deepEqual(routeRequest(state, held(url + "/2"), base64), {
    how: "",
    method: "Fetch.continueRequest",
  });
  assert.deepEqual(
    state.routes.map((route) => [route.id, route.hits, route.remaining]),
    [
      [1, 1, null],
      [2, 1, 0],
      [3, 1, null],
    ],
  );
  assert.equal(routeView(state.routes[1]).times_left, 0);
});

test("documents, scripts and kinds Chrome does not name go on to the server", () => {
  const route = respond({ url: "*" });
  const state = { routes: [route], promised: [] };
  for (const type of ["Document", "Script", "Prefetch", "Other", ""]) {
    const reply = routeRequest(
      state,
      held("https://a.test/", { type }),
      base64,
    );
    assert.equal(reply.method, "Fetch.continueRequest", type);
  }
  assert.equal(route.hits, 0);
  assert.equal(routeView(route).not_answered, 5);
  const stopped = { routes: [block({ url: "*" })], promised: [] };
  assert.equal(
    routeRequest(stopped, held("https://a.test/", { type: "Script" }), base64)
      .method,
    "Fetch.failRequest",
  );
});

test("a page on another site may read the answer, and no other header says so", () => {
  const state = { routes: [respond()], promised: [] };
  const cross = routeRequest(
    state,
    held("https://a.test/api", { headers: { Origin: "https://page.test" } }),
    base64,
  );
  assert.equal(
    headersOf(cross)["access-control-allow-origin"],
    "https://page.test",
  );
  const same = routeRequest(state, held("https://a.test/api"), base64);
  assert.equal(headersOf(same)["access-control-allow-origin"], undefined);
  const own = {
    routes: [respond({ headers: { "Access-Control-Allow-Origin": "null" } })],
    promised: [],
  };
  assert.equal(
    headersOf(
      routeRequest(
        own,
        held("https://a.test/api", { headers: { origin: "https://b.test" } }),
        base64,
      ),
    )["access-control-allow-origin"],
    "null",
    "a rule that says who may read it is taken at its word",
  );
});

// The server never agreed to the request behind an answered preflight, so that request must not
// reach it, whatever becomes of the rule in the meantime.
test("a request whose preflight was answered here never reaches the server", () => {
  const url = "https://a.test/api";
  const route = respond({ method: "PUT", times: 1, body: "kept" });
  const state = { routes: [route], promised: [] };
  const first = routeRequest(
    state,
    preflight(url, "PUT", { "Access-Control-Request-Headers": "x-key" }),
    base64,
  );
  assert.equal(first.params.responseCode, 204);
  const headers = headersOf(first);
  assert.equal(headers["access-control-allow-origin"], "https://page.test");
  assert.equal(headers["access-control-allow-methods"], "PUT");
  assert.equal(headers["access-control-allow-headers"], "x-key");
  assert.equal(headers["access-control-max-age"], "0", "asked every time");
  // The one use is spoken for: a second preflight is the server's to answer.
  assert.equal(
    routeRequest(state, preflight(url, "PUT"), base64).method,
    "Fetch.continueRequest",
  );
  state.routes = [];
  const put = held(url, {
    method: "PUT",
    headers: { Origin: "https://page.test" },
  });
  assert.equal(
    routeRequest(state, put, base64).params.body,
    base64("kept"),
    "cleared in between, and answered all the same",
  );
  assert.equal(route.hits, 1);
  assert.equal(
    routeRequest(state, put, base64).method,
    "Fetch.continueRequest",
    "promised once",
  );
});

test("an answer promised to a request that never came is not given to a later one", (t) => {
  const url = "https://a.test/api";
  const put = held(url, {
    method: "PUT",
    headers: { Origin: "https://page.test" },
  });
  const state = {
    routes: [respond({ method: "PUT", body: "old" })],
    promised: [],
  };
  routeRequest(state, preflight(url, "PUT"), base64); // and the page gives up
  state.routes = [respond({ method: "PUT", body: "new" })];
  routeRequest(state, preflight(url, "PUT"), base64);
  assert.equal(
    routeRequest(state, put, base64).params.body,
    base64("new"),
    "the rule of its own preflight answers it",
  );
  state.routes = [];
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 60000 });
  assert.equal(
    routeRequest(state, put, base64).method,
    "Fetch.continueRequest",
    "the old promise is not kept for ever",
  );
});

test("blocking a request stops at its preflight", () => {
  const route = block({ method: "DELETE" });
  const state = { routes: [route], promised: [] };
  const url = "https://a.test/api";
  assert.equal(
    routeRequest(state, preflight(url, "DELETE"), base64).how,
    "blocked",
  );
  assert.equal(routeRequest(state, preflight(url, "PUT"), base64).how, "");
  // An OPTIONS request that is no preflight is a request like any other.
  assert.equal(
    routeRequest(
      { routes: [block({ method: "OPTIONS" })], promised: [] },
      held(url, { method: "OPTIONS" }),
      base64,
    ).how,
    "blocked",
  );
});

test("Chrome is asked to hold no more than the rules are about", () => {
  assert.deepEqual(routePatterns([]), []);
  assert.deepEqual(
    routePatterns([
      block({ url: "*/a" }),
      respond({ url: "*/a" }),
      block({ url: "*", resource_type: "image" }),
      respond({ url: "*/b\\c", resource_type: "fetch" }),
    ]),
    [
      { urlPattern: "*/a" },
      { urlPattern: "*", resourceType: "Image" },
      { urlPattern: "*/b\\\\c", resourceType: "Fetch" },
      { urlPattern: "*/b\\\\c", resourceType: "Preflight" },
    ],
  );
});

// -- in the worker ---------------------------------------------------------------------------------

const EXPORTED = ["setCurrentTab", "holdTab"];
const API = "https://a.test/api";

// A held tab, and what Chrome is told about it: the commands of one kind since the last look.
async function routedTab({ url = "https://page.test/", ...options } = {}) {
  const b = await attachedBrowser("100", {
    exported: EXPORTED,
    live: "sessions",
    ...options,
  });
  const tab = b.addTab({ url, title: "Page" });
  b.worker.setCurrentTab(b.session, b.copy(tab));
  await settle();
  const send = (cmd, args = {}) =>
    command(b.port, cmd, { tab_id: tab.id, ...args });
  const event = (method, params, sessionId) =>
    b.fire("debugger.onEvent", { tabId: tab.id, sessionId }, method, params);
  const told = (pattern) =>
    plain(
      b.calls.cdp
        .splice(0)
        .filter((call) => !pattern || pattern.test(call.method))
        .map(({ tabId: _tabId, ...rest }) => rest),
    );
  told();
  return { ...b, tab, send, event, told, state: b.session.tabs.get(tab.id) };
}

const FRAME = {
  sessionId: "frame-session",
  targetInfo: {
    type: "iframe",
    targetId: "FRAME",
    url: "https://other.test/",
  },
};

test("a held request is answered in the session that holds it", async () => {
  const b = await routedTab();
  await b.send("route", { action: "respond", url: API, body: "{}" });
  b.event("Target.attachedToTarget", FRAME);
  await settle();
  // A command is acting inside the frame: what it sends goes there unless told otherwise. A
  // request of the page answered there was never let go (1.18.3 and before, for browser_http_auth).
  b.state.activeCdpSessionId = "frame-session";
  b.told(/^/);
  b.event("Fetch.requestPaused", held("https://page.test/logo.png"));
  b.event("Fetch.requestPaused", held(API));
  b.event(
    "Fetch.requestPaused",
    { ...held(API), requestId: "in-frame" },
    "frame-session",
  );
  assert.deepEqual(
    b
      .told(/^Fetch/)
      .map(({ method, params, sessionId }) => [
        method,
        params.requestId,
        sessionId,
      ]),
    [
      ["Fetch.continueRequest", "held", undefined],
      ["Fetch.fulfillRequest", "held", undefined],
      ["Fetch.fulfillRequest", "in-frame", "frame-session"],
    ],
  );
  b.event("Fetch.authRequired", { requestId: "asks", authChallenge: {} });
  const [auth] = b.told(/^Fetch/);
  assert.equal(auth.method, "Fetch.continueWithAuth");
  assert.equal(auth.sessionId, undefined);
});

// How Chrome is told to answer a server at @p origin that asks for a password.
async function asked(b, origin) {
  b.told(/^/);
  b.event("Fetch.authRequired", {
    requestId: "asks",
    authChallenge: { source: "Server", origin },
  });
  const [answer] = b.told(/^Fetch\.continueWithAuth$/);
  return answer.params.authChallengeResponse;
}

test("credentials armed in a blank tab are for the site the caller names, and no other", async () => {
  const b = await routedTab({ url: "about:blank" });
  const armed = await b.send("httpAuth", {
    username: "agent",
    password: "s3cret",
    origin: "https://a.test/private",
  });
  assert.equal(armed.payload.origin, "https://a.test");
  assert.doesNotMatch(JSON.stringify(armed), /s3cret/);
  assert.deepEqual(await asked(b, "https://b.test"), { response: "Default" });
  assert.deepEqual(await asked(b, "https://a.test"), {
    response: "ProvideCredentials",
    username: "agent",
    password: "s3cret",
  });
});

test("credentials are not armed without a site, nor for one the tab does not show", async () => {
  for (const [url, origin, why] of [
    ["about:blank", undefined, /in a blank tab, pass its origin/],
    ["about:blank", "a.test", /in a blank tab, pass its origin/],
    ["about:blank", "about:blank", /in a blank tab, pass its origin/],
    ["file:///C:/page.html", "https://a.test", /Open the site first/],
    ["https://page.test/", "https://a.test", /is https:\/\/page\.test, not/],
  ]) {
    const b = await routedTab({ url });
    const reply = await b.send("httpAuth", {
      username: "agent",
      password: "s3cret",
      origin,
    });
    assert.match(reply.error, why, `${url} ${origin}`);
    assert.equal(b.state.httpAuthCreds, null, `${url} ${origin}`);
    assert.deepEqual(b.told(/^Fetch/), [], `${url} ${origin}`);
  }
});

test("an answer Chrome refuses fails the request instead of asking the server", async () => {
  const b = await routedTab({
    cdp: (_tabId, method) =>
      method === "Fetch.fulfillRequest"
        ? Promise.reject(new Error("Invalid header"))
        : undefined,
  });
  await b.send("route", { action: "respond", url: API, body: "{}" });
  b.told(/^/);
  b.event("Fetch.requestPaused", held(API));
  await settle();
  assert.deepEqual(
    b.told(/^Fetch/).map((call) => call.method),
    ["Fetch.fulfillRequest", "Fetch.failRequest"],
  );
  const list = await b.send("route", { action: "list" });
  assert.match(list.payload.last_fetch_error, /Invalid header/);
});

test("a frame that waits is let go only once the rules are in place in it", async () => {
  const b = await routedTab();
  const order = async (params) => {
    b.told(/^/);
    b.event("Target.attachedToTarget", { ...FRAME, ...params });
    await settle();
    return b
      .told(/^(Fetch|Runtime\.runIfWaiting)/)
      .filter((call) => call.sessionId === FRAME.sessionId)
      .map((call) => call.method);
  };
  assert.deepEqual(await order({}), [], "without rules it is left alone");
  await b.send("route", { action: "block", url: API });
  assert.deepEqual(await order({ waitingForDebugger: true }), [
    "Fetch.enable",
    "Runtime.runIfWaitingForDebugger",
  ]);
  b.told(/^/);
  await b.send("route", { action: "clear" });
  assert.deepEqual(
    b
      .told(/^Fetch/)
      .map((call) => `${call.method} ${call.sessionId || "page"}`)
      .sort(),
    ["Fetch.disable frame-session", "Fetch.disable page"],
  );
});

test("a frame is let go even when it would not take the rules", async () => {
  const b = await routedTab({
    cdp: (_tabId, method, _params, sessionId) =>
      sessionId && method === "Fetch.enable"
        ? Promise.reject(new Error("no Fetch here"))
        : undefined,
  });
  await b.send("route", { action: "block", url: API });
  b.told(/^/);
  b.event("Target.attachedToTarget", { ...FRAME, waitingForDebugger: true });
  await settle();
  assert.equal(b.told(/runIfWaiting/).length, 1);
  const list = await b.send("route", { action: "list" });
  assert.match(list.payload.last_fetch_error, /no Fetch here/);
});

// Chrome stops workers at the start along with frames; one nobody lets go never runs.
test("a worker is let go, and is not mistaken for a frame", async () => {
  const b = await routedTab();
  await b.send("route", { action: "block", url: API });
  b.told(/^/);
  b.event("Target.attachedToTarget", {
    sessionId: "worker-session",
    waitingForDebugger: true,
    targetInfo: { type: "worker", targetId: "W", url: "https://page.test/w" },
  });
  await settle();
  assert.deepEqual(b.told(/^/), [
    {
      sessionId: "worker-session",
      method: "Runtime.runIfWaitingForDebugger",
      params: {},
    },
    {
      method: "Target.detachFromTarget",
      params: { sessionId: "worker-session" },
    },
  ]);
  assert.equal(b.state.childSessions.size, 0);
});

test("rules outlast a navigation, and credentials do not", async () => {
  const b = await routedTab();
  await b.send("route", { action: "block", url: API });
  b.told(/^/);
  await b.send("httpAuth", { username: "u", password: "p" });
  const enabled = (calls) => calls.map((call) => call.params);
  assert.deepEqual(enabled(b.told(/^Fetch/)), [
    { handleAuthRequests: true, patterns: [{ urlPattern: "*" }] },
  ]);
  b.event("Page.frameNavigated", { frame: { id: "MAIN" } });
  await settle();
  assert.deepEqual(enabled(b.told(/^Fetch/)), [
    { handleAuthRequests: false, patterns: [{ urlPattern: API }] },
  ]);
  b.event("Page.frameNavigated", { frame: { id: "MAIN" } });
  await settle();
  assert.deepEqual(b.told(/^Fetch/), [], "with nothing armed nothing is sent");
});

test("a tab attached again has its rules before the command that attached it", async () => {
  let refuse = false;
  const b = await routedTab({
    cdp: (_tabId, method) =>
      refuse && method === "Fetch.enable"
        ? Promise.reject(new Error("not now"))
        : undefined,
  });
  await b.send("route", { action: "block", url: API });
  b.fire("debugger.onDetach", { tabId: b.tab.id }, "canceled_by_user");
  await settle();
  b.told(/^/);
  assert.equal((await b.send("route", { action: "list" })).type, "result");
  assert.deepEqual(
    b.told(/^Fetch/).map((call) => call.params.patterns),
    [[{ urlPattern: API }]],
  );
  b.fire("debugger.onDetach", { tabId: b.tab.id }, "canceled_by_user");
  await settle();
  refuse = true;
  const reply = await b.send("route", { action: "list" });
  assert.equal(
    reply.type,
    "error",
    "without them the page would ask its server, so there is no attachment",
  );
});

test("a request held while the tab is being attached is answered", async () => {
  let b = null;
  let enabled = null;
  b = await routedTab({
    cdp: (tabId, method) => {
      if (method !== "Fetch.enable" || enabled === null) {
        return undefined;
      }
      // Chrome holds the first request before it has answered this.
      b.fire("debugger.onEvent", { tabId }, "Fetch.requestPaused", held(API));
      return new Promise((resolve) => {
        enabled = resolve;
      });
    },
  });
  await b.send("route", { action: "block", url: API });
  b.fire("debugger.onDetach", { tabId: b.tab.id }, "canceled_by_user");
  await settle();
  b.told(/^/);
  enabled = () => {};
  const listing = b.send("route", { action: "list" });
  await settle();
  assert.equal(b.state.attached, false, "it is still being attached");
  assert.deepEqual(
    b.told(/^Fetch\.(?!enable)/).map((call) => call.method),
    ["Fetch.failRequest"],
  );
  enabled({});
  assert.equal((await listing).type, "result");
});

test("answers promised to a page are not kept past it, or past the rules", async () => {
  const asksFirst = { ...preflight(API, "PUT"), requestId: "p" };
  for (const end of [
    (b) =>
      b.event("Page.frameNavigated", {
        frame: { id: "MAIN", url: "https://page.test/2" },
      }),
    (b) => b.send("route", { action: "clear" }),
  ]) {
    const b = await routedTab();
    await b.send("route", { action: "respond", url: API, body: "{}" });
    b.event("Fetch.requestPaused", asksFirst);
    assert.equal(b.state.promised.length, 1);
    await end(b);
    assert.equal(b.state.promised.length, 0);
  }
});

test("a rule's pattern is not taken for an address the policy has to allow", async () => {
  const b = await routedTab();
  const origin_policy = { allowed: ["https://page.test"] };
  for (const url of ["*/api/items*", "*://ads.test/*", API]) {
    const reply = await b.send("route", {
      action: "block",
      url,
      origin_policy,
    });
    assert.equal(reply.type, "result", JSON.stringify(reply));
  }
});

test("a rule that could not be put in place is not kept", async () => {
  let refuse = true;
  const b = await routedTab({
    cdp: (_tabId, method) =>
      refuse && method === "Fetch.enable"
        ? Promise.reject(new Error("not now"))
        : undefined,
  });
  const reply = await b.send("route", { action: "block", url: API });
  assert.equal(reply.type, "error");
  refuse = false;
  assert.deepEqual(
    plain((await b.send("route", { action: "list" })).payload.routes),
    [],
  );
});

test("rules are listed, cleared one by one, and limited in number", async () => {
  const b = await routedTab();
  const add = () => b.send("route", { action: "block", url: API });
  const first = (await add()).payload;
  assert.deepEqual([first.route_id, first.active], [1, 1]);
  for (let id = 2; id < MAX_ROUTES; id += 1) {
    b.state.routes.push({ ...b.state.routes[0], id });
  }
  b.state.lastRouteId = MAX_ROUTES - 1;
  assert.equal((await add()).payload.active, MAX_ROUTES);
  const full = await b.send("route", { action: "block", url: API });
  assert.match(full.error, /clear some first/);
  const missing = await b.send("route", { action: "clear", route_id: 999 });
  assert.match(missing.error, /no route 999/);
  const one = await b.send("route", { action: "clear", route_id: 7 });
  assert.equal(one.payload.active, MAX_ROUTES - 1);
  const all = await b.send("route", { action: "clear" });
  assert.equal(all.payload.active, 0);
  const next = await b.send("route", { action: "block", url: API });
  assert.equal(next.payload.route_id, MAX_ROUTES + 1, "a number is used once");
});

// -- the network log -------------------------------------------------------------------------------

const asks = (requestId, url, type = "Fetch") => ({
  requestId,
  type,
  request: { url, method: "GET", headers: {} },
});
const answers = (requestId, status = 200) => ({
  requestId,
  response: { status, mimeType: "application/json", headers: {} },
});

test("the log says which requests the server never saw", async () => {
  const b = await routedTab();
  await b.send("route", { action: "respond", url: API, body: "{}" });
  await b.send("route", { action: "block", url: "https://a.test/ad" });
  for (const [id, url] of [
    ["1", API],
    ["2", "https://a.test/ad"],
    ["3", "https://a.test/real"],
  ]) {
    b.event("Network.requestWillBeSent", asks(id, url));
    b.event("Fetch.requestPaused", { ...held(url), networkId: id });
  }
  b.event("Network.responseReceived", answers("1"));
  b.event("Network.loadingFailed", { requestId: "2", errorText: "blocked" });
  b.event("Network.responseReceived", answers("3"));
  const { payload } = await b.send("network");
  assert.deepEqual(
    plain(payload.requests).map((entry) => [entry.request_id, entry.routed]),
    [
      ["1", "answered"],
      ["2", "blocked"],
      ["3", undefined],
    ],
  );
  assert.equal(payload.routes, 2);
});

test("what a frame of another site asks for is logged, and not waited for", async () => {
  const b = await routedTab({
    cdp: (_tabId, method, _params, sessionId) =>
      method === "Network.getResponseBody"
        ? { body: `from ${sessionId || "the page"}` }
        : undefined,
  });
  b.event("Target.attachedToTarget", FRAME);
  b.event("Network.requestWillBeSent", asks("p1", API));
  b.event("Network.responseReceived", answers("p1"));
  b.event("Network.loadingFinished", { requestId: "p1" });
  const quiet_since = b.state.lastNetworkActivityMs;
  await new Promise((resolve) => {
    setTimeout(resolve, 5);
  });
  const url = "https://other.test/api";
  b.event("Network.requestWillBeSent", asks("f1", url), "frame-session");
  b.event("Network.responseReceived", answers("f1"), "frame-session");
  b.event("Network.requestWillBeSent", asks("f2", url), "frame-session");
  assert.equal(b.state.inflightRequests.size, 0);
  assert.equal(b.state.lastNetworkActivityMs, quiet_since);

  const { payload } = await b.send("network");
  assert.deepEqual(
    plain(payload.requests).map((entry) => [entry.request_id, entry.frame_id]),
    [
      ["p1", undefined],
      ["f1", "FRAME"],
    ],
  );
  assert.equal(payload.in_flight, 1);
  for (const [request_id, body] of [
    ["p1", "from the page"],
    ["f1", "from frame-session"],
  ]) {
    const one = await b.send("network", { request_id });
    assert.equal(one.payload.body, body);
  }
  b.event("Target.detachedFromTarget", { sessionId: "frame-session" });
  assert.equal((await b.send("network")).payload.in_flight, 0);
});

test("a request still listed keeps its details, whatever the frames ask for", async () => {
  const b = await routedTab();
  b.event("Target.attachedToTarget", FRAME);
  const ask = (id, sessionId) => {
    b.event("Network.requestWillBeSent", asks(id, API), sessionId);
    b.event("Network.responseReceived", answers(id), sessionId);
    b.event("Network.loadingFinished", { requestId: id }, sessionId);
  };
  ask("page");
  for (let i = 0; i < 700; i += 1) {
    ask("f" + i, "frame-session");
  }
  const { networkEntries, networkDetails, networkDropped } = b.state;
  assert.ok(networkDropped > 0, "more than the log holds");
  const listed = networkEntries.map((entry) => entry.request_id);
  assert.equal(listed[0], "page");
  assert.deepEqual([...networkDetails.keys()].sort(), plain(listed).sort());
});

test("when there are too many, a frame's requests go before the page's", () => {
  const entries = [1, 2, 3, 4, 5, 6].map((id) =>
    id % 2 ? { id } : { id, frame_id: "F" },
  );
  const ids = (limit) => framesDroppedFirst(entries, limit).map(({ id }) => id);
  assert.deepEqual(ids(6), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(ids(5), [1, 3, 4, 5, 6]);
  assert.deepEqual(ids(3), [1, 3, 5]);
  assert.deepEqual(ids(2), [3, 5]);
});
