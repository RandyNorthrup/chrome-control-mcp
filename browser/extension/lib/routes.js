// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
// browser_route: which of a tab's requests are blocked or answered here instead of by the server,
// and with what. Nothing in this file talks to Chrome.

// The most rules one tab may have, and the most uses one may be limited to.
export const MAX_ROUTES = 50;
const MAX_ROUTE_TIMES = 1000;
const MAX_ROUTE_URL_CHARS = 2048;
const MAX_ROUTE_HEADERS = 50;
const MAX_ROUTE_HEADER_CHARS = 4096;
// The most preflights remembered as answered while the requests they were for are on their way.
const MAX_PROMISED = 100;
// How long after its preflight a request may still come. The page sends it at once, or never.
const PROMISE_MS = 5000;

// The tool's names for what a request loads, and Chrome's.
const ROUTE_RESOURCE_TYPES = new Map([
  ["document", "Document"],
  ["stylesheet", "Stylesheet"],
  ["image", "Image"],
  ["media", "Media"],
  ["font", "Font"],
  ["script", "Script"],
  ["xhr", "XHR"],
  ["fetch", "Fetch"],
  ["eventsource", "EventSource"],
  ["manifest", "Manifest"],
  ["ping", "Ping"],
  ["other", "Other"],
]);

// What a rule may answer. A document or a script would run in the site's own name with the user's
// sign-in, which no other tool here lets an agent do, so those can be blocked but never written;
// neither can the kinds Chrome does not name (a worker's script, a prefetched page).
const ANSWERABLE_TYPES = new Set([
  "Stylesheet",
  "Image",
  "Media",
  "Font",
  "XHR",
  "Fetch",
  "EventSource",
  "Manifest",
  "Ping",
]);
const CORS_TYPES = new Set(["XHR", "Fetch"]);

// Content a page could be led to run, for the same reason.
const ACTIVE_CONTENT = /html|javascript|ecmascript/;

// Headers that would outlive the answer (a cookie, a site-wide setting), or describe a transfer
// that does not take place.
const ROUTE_REFUSED_HEADERS = new Set([
  "clear-site-data",
  "content-encoding",
  "content-length",
  "refresh",
  "service-worker-allowed",
  "set-cookie",
  "set-cookie2",
  "strict-transport-security",
  "transfer-encoding",
]);
const ROUTE_HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
// Printable ASCII and tabs: no line break, which would start another header.
const ROUTE_HEADER_VALUE = /^[\t\x20-\x7e]*$/;
const ROUTE_METHOD = /^[A-Z]{1,16}$/;

// Whether @p text is @p pattern, in which every * stands for any run of characters. Written out
// rather than turned into a regular expression, whose worst case a pattern could reach for.
export function globMatches(pattern, text) {
  const parts = pattern.split("*");
  if (parts.length === 1) {
    return pattern === text;
  }
  const first = parts[0];
  const last = parts[parts.length - 1];
  if (
    text.length < first.length + last.length ||
    !text.startsWith(first) ||
    !text.endsWith(last)
  ) {
    return false;
  }
  const end = text.length - last.length;
  let at = first.length;
  for (const part of parts.slice(1, -1)) {
    const found = text.indexOf(part, at);
    if (found < 0 || found + part.length > end) {
      return false;
    }
    at = found + part.length;
  }
  return true;
}

function routeUrl(value) {
  const url = typeof value === "string" ? value.trim() : "";
  if (!url || url.length > MAX_ROUTE_URL_CHARS) {
    throw new Error(
      "browser_route needs a url of at most " +
        MAX_ROUTE_URL_CHARS +
        ' characters, e.g. "https://example.com/api/items" or "*/api/items*".',
    );
  }
  if (!url.startsWith("*") && !/^https?:\/\//i.test(url)) {
    throw new Error(
      "browser_route matches whole addresses: start the url with http://, https://, or * (e.g. " +
        JSON.stringify("*" + (url.startsWith("/") ? "" : "/") + url) +
        ").",
    );
  }
  if (url.includes("*")) {
    return url;
  }
  // Chrome names a request by its normalized address, without the fragment.
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return parsed.href;
  } catch (error) {
    throw new Error("browser_route url is not a valid address.", {
      cause: error,
    });
  }
}

function routeStatus(value) {
  const status = value === undefined ? 200 : value;
  const allowed =
    Number.isInteger(status) &&
    ((status >= 200 && status <= 299) || (status >= 400 && status <= 599));
  if (!allowed) {
    // A redirect would send the page's request, and what it carries, wherever the rule says.
    throw new Error(
      "browser_route status must be 200 to 299 or 400 to 599; it does not redirect.",
    );
  }
  return status;
}

function isJsonText(text) {
  try {
    JSON.parse(text);
    return true;
  } catch (_e) {
    return false;
  }
}

function routeHeaders(args, body) {
  const given =
    args.headers && typeof args.headers === "object"
      ? Object.entries(args.headers)
      : [];
  if (given.length > MAX_ROUTE_HEADERS) {
    throw new Error(
      "browser_route takes at most " + MAX_ROUTE_HEADERS + " headers.",
    );
  }
  const headers = new Map();
  for (const [name, value] of given) {
    const key = name.toLowerCase();
    if (!ROUTE_HEADER_NAME.test(name) || typeof value !== "string") {
      throw new Error(
        "browser_route headers must be header names with text values; " +
          JSON.stringify(name.slice(0, 64)) +
          " is not.",
      );
    }
    if (ROUTE_REFUSED_HEADERS.has(key)) {
      throw new Error("browser_route does not send a " + key + " header.");
    }
    if (
      value.length > MAX_ROUTE_HEADER_CHARS ||
      !ROUTE_HEADER_VALUE.test(value)
    ) {
      throw new Error(
        "browser_route header " +
          key +
          " must be one line of ASCII, at most " +
          MAX_ROUTE_HEADER_CHARS +
          " characters.",
      );
    }
    headers.set(key, value);
  }
  if (typeof args.content_type === "string" && args.content_type.trim()) {
    const type = args.content_type.trim();
    if (
      type.length > MAX_ROUTE_HEADER_CHARS ||
      !ROUTE_HEADER_VALUE.test(type)
    ) {
      throw new Error("browser_route content_type is not a content type.");
    }
    headers.set("content-type", type);
  }
  if (!headers.has("content-type")) {
    headers.set(
      "content-type",
      isJsonText(body) ? "application/json" : "text/plain; charset=utf-8",
    );
  }
  const type = headers.get("content-type").toLowerCase();
  if (ACTIVE_CONTENT.test(type)) {
    throw new Error(
      "browser_route does not answer with " +
        type +
        ": a page could run it. Use a data type such as application/json or text/plain.",
    );
  }
  return headers;
}

// The rule @p args describe, under @p id. Throws, saying what is wrong, when they describe none.
export function makeRoute(args, id) {
  const route = {
    id,
    action: args.action,
    url: routeUrl(args.url),
    method: "",
    type: "",
    remaining: null,
    hits: 0,
    leftAlone: 0,
  };
  if (typeof args.method === "string" && args.method.trim()) {
    route.method = args.method.trim().toUpperCase();
    if (!ROUTE_METHOD.test(route.method)) {
      throw new Error("browser_route method is not an HTTP method.");
    }
  }
  if (typeof args.resource_type === "string" && args.resource_type.trim()) {
    const type = ROUTE_RESOURCE_TYPES.get(
      args.resource_type.trim().toLowerCase(),
    );
    if (!type) {
      throw new Error(
        "browser_route resource_type must be one of " +
          [...ROUTE_RESOURCE_TYPES.keys()].join(", ") +
          ".",
      );
    }
    route.type = type;
  }
  if (args.times !== undefined) {
    if (
      !Number.isInteger(args.times) ||
      args.times < 1 ||
      args.times > MAX_ROUTE_TIMES
    ) {
      throw new Error(
        "browser_route times must be 1 to " + MAX_ROUTE_TIMES + ".",
      );
    }
    route.remaining = args.times;
  }
  if (route.action === "respond") {
    if (route.type && !ANSWERABLE_TYPES.has(route.type)) {
      throw new Error(
        "browser_route can block a " +
          args.resource_type +
          " but not answer one: what it says would run as the site. Answer the data it asks for.",
      );
    }
    const body = typeof args.body === "string" ? args.body : "";
    route.status = routeStatus(args.status);
    route.headers = routeHeaders(args, body);
    route.body = body;
  }
  return route;
}

// A rule as browser_route lists it.
export function routeView(route) {
  const view = { route_id: route.id, action: route.action, url: route.url };
  if (route.method) {
    view.method = route.method;
  }
  if (route.type) {
    view.resource_type = route.type.toLowerCase();
  }
  if (route.action === "respond") {
    view.status = route.status;
    view.content_type = route.headers.get("content-type");
    view.body_chars = route.body.length;
  }
  view.hits = route.hits;
  if (route.remaining !== null) {
    view.times_left = route.remaining;
  }
  if (route.leftAlone > 0) {
    view.not_answered = route.leftAlone;
  }
  return view;
}

// What Chrome is asked to hold for these rules. Only a preflight of a matching address says what
// the request behind it will be, so it is held whenever that request would be.
export function routePatterns(routes) {
  const patterns = [];
  const seen = new Set();
  const add = (pattern) => {
    const key = JSON.stringify(pattern);
    if (!seen.has(key)) {
      seen.add(key);
      patterns.push(pattern);
    }
  };
  for (const route of routes) {
    // Chrome reads ? as any one character and \ as an escape. The first only holds more than is
    // asked for, which globMatches then lets go.
    const urlPattern = route.url.replace(/\\/g, "\\\\");
    if (!route.type) {
      add({ urlPattern });
      continue;
    }
    add({ urlPattern, resourceType: route.type });
    if (CORS_TYPES.has(route.type)) {
      add({ urlPattern, resourceType: "Preflight" });
    }
  }
  return patterns;
}

function routeHeaderOf(headers, name) {
  for (const [key, value] of Object.entries(headers || {})) {
    if (key.toLowerCase() === name) {
      return String(value);
    }
  }
  return "";
}

function pickRoute(routes, url, method, typeAllowed) {
  // The newest rule that says anything about a request decides it.
  for (let i = routes.length - 1; i >= 0; i--) {
    const route = routes[i];
    if (
      route.remaining !== 0 &&
      (!route.method || route.method === method) &&
      typeAllowed(route) &&
      globMatches(route.url, url)
    ) {
      return route;
    }
  }
  return null;
}

function countUse(route) {
  route.hits += 1;
  if (route.remaining !== null) {
    route.remaining -= 1;
  }
}

const ROUTE_LET_GO = Object.freeze({
  how: "",
  method: "Fetch.continueRequest",
});
const ROUTE_BLOCKED = Object.freeze({
  how: "blocked",
  method: "Fetch.failRequest",
  params: { errorReason: "BlockedByClient" },
});

function routeHeaderList(headers) {
  return [...headers].map(([name, value]) => ({ name, value }));
}

function routeCorsHeaders(origin) {
  return [
    ["access-control-allow-origin", origin],
    ["access-control-allow-credentials", "true"],
  ];
}

// Answer a preflight for a request a rule will answer. The server never sees either, so it has not
// allowed the request itself: that one is promised the rule's answer whatever happens to the rule
// in between, and is counted against it now.
function answerPreflight(state, route, request, method, origin) {
  countUse(route);
  state.promised.push({ route, url: request.url, method, at: Date.now() });
  if (state.promised.length > MAX_PROMISED) {
    state.promised.shift();
  }
  const headers = new Map(routeCorsHeaders(origin));
  headers.set("access-control-allow-methods", method);
  // Asked again for every request: one remembered would let a later request through to a server
  // that never agreed to it.
  headers.set("access-control-max-age", "0");
  headers.set("vary", "Origin");
  const asked = routeHeaderOf(
    request.headers,
    "access-control-request-headers",
  );
  if (asked) {
    headers.set("access-control-allow-headers", asked);
  }
  return {
    how: "answered",
    method: "Fetch.fulfillRequest",
    params: { responseCode: 204, responseHeaders: routeHeaderList(headers) },
  };
}

function answerRequest(route, origin, encode) {
  const headers = new Map(route.headers);
  if (origin && !headers.has("access-control-allow-origin")) {
    for (const [name, value] of routeCorsHeaders(origin)) {
      headers.set(name, value);
    }
    headers.set("vary", "Origin");
  }
  const params = {
    responseCode: route.status,
    responseHeaders: routeHeaderList(headers),
  };
  if (route.body) {
    params.body = encode(route.body);
  }
  return { how: "answered", method: "Fetch.fulfillRequest", params };
}

// What to do with a request Chrome holds: the command to send and its parameters, and `how` it was
// dealt with ("" when it goes on to the server untouched). @p state is { routes, promised }, whose
// counts this keeps; @p encode turns text into base64.
export function routeRequest(state, paused, encode) {
  const request = (paused && paused.request) || {};
  const url = String(request.url || "");
  const method = String(request.method || "").toUpperCase();
  const type = String((paused && paused.resourceType) || "");
  const origin = routeHeaderOf(request.headers, "origin");
  const asks = routeHeaderOf(
    request.headers,
    "access-control-request-method",
  ).toUpperCase();
  if (method === "OPTIONS" && asks && origin) {
    const route = pickRoute(
      state.routes,
      url,
      asks,
      (rule) => !rule.type || CORS_TYPES.has(rule.type),
    );
    if (!route) {
      return ROUTE_LET_GO;
    }
    if (route.action === "block") {
      countUse(route);
      return ROUTE_BLOCKED;
    }
    return answerPreflight(state, route, request, asks, origin);
  }
  // The newest of them: an older one is for a request the page gave up.
  const promised = state.promised.findLastIndex(
    (entry) =>
      entry.url === url &&
      entry.method === method &&
      Date.now() - entry.at < PROMISE_MS,
  );
  if (promised >= 0) {
    const [{ route }] = state.promised.splice(promised, 1);
    return answerRequest(route, origin, encode);
  }
  const route = pickRoute(
    state.routes,
    url,
    method,
    (rule) => !rule.type || rule.type === type,
  );
  if (!route) {
    return ROUTE_LET_GO;
  }
  if (route.action === "block") {
    countUse(route);
    return ROUTE_BLOCKED;
  }
  if (!ANSWERABLE_TYPES.has(type)) {
    route.leftAlone += 1;
    return ROUTE_LET_GO;
  }
  countUse(route);
  return answerRequest(route, origin, encode);
}
