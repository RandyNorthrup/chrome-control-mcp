// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
// Pure URL, origin, cookie, profile, version, download-path, recording, and option-parsing helpers.

import {
  CONCRETE_HOST,
  COOKIE_SAME_SITE,
  DEFAULT_READ_CHARS,
  GROUP_COLORS,
  MAX_ENTRY_URL_CHARS,
  MAX_PROFILE_NAME_CHARS,
  MAX_READ_CHARS,
  RECORDING_SCREENCAST,
  REDACTED_NETWORK_HEADERS,
  WINDOWS_RESERVED_SEGMENT,
} from "./constants.js";

// Page text, bounded and flattened. Truncation is MARKED: a message that was cut and a message
// that happened to end there must not read the same.
export function boundedText(value, limit) {
  const text = value === undefined || value === null ? "" : String(value);
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? flat.slice(0, limit) + "\u2026" : flat;
}

// At most @p limit of these network entries, oldest first. The oldest go, and those of a frame of
// another site (frame_id) before any of the page's own: advertisements ask for more than the page.
export function framesDroppedFirst(entries, limit) {
  let excess = entries.length - limit;
  if (excess <= 0) {
    return entries;
  }
  const kept = entries.filter((entry) => {
    if (excess > 0 && entry.frame_id) {
      excess -= 1;
      return false;
    }
    return true;
  });
  return kept.slice(kept.length - limit);
}

// Push onto a ring, returning 1 if something had to be dropped to make room.
export function pushBounded(ring, entry, limit) {
  ring.push(entry);
  if (ring.length <= limit) {
    return 0;
  }
  ring.shift();
  return 1;
}

// One console argument as text. CDP gives a RemoteObject: a primitive carries `value`, and
// anything else carries a `description` or at least a type. Rendering an object as "[object
// Object]" would throw away the only useful part, so the description is preferred where there is
// one -- that is where a thrown Error's message and class live.
export function consoleArgText(argument) {
  if (!argument || typeof argument !== "object") {
    return "";
  }
  if (Object.prototype.hasOwnProperty.call(argument, "value")) {
    return String(argument.value);
  }
  if (typeof argument.description === "string") {
    return argument.description;
  }
  if (typeof argument.unserializableValue === "string") {
    return argument.unserializableValue;
  }
  return argument.type ? "[" + argument.type + "]" : "";
}

// Format one CDP stack callFrame as "[fn@]url:line", or null when it has no URL.
function formatStackFrame(frame) {
  if (!frame || !frame.url) {
    return null;
  }
  const loc =
    boundedText(frame.url, MAX_ENTRY_URL_CHARS) +
    ":" +
    ((Number(frame.lineNumber) || 0) + 1);
  const fn = frame.functionName ? boundedText(frame.functionName, 64) : "";
  return fn ? fn + "@" + loc : loc;
}

// Where a message came from, when CDP says. The top frame is kept in `at` for compact replies
// and backwards compatibility.
export function topFrameOf(stackTrace) {
  const frames =
    stackTrace && Array.isArray(stackTrace.callFrames)
      ? stackTrace.callFrames
      : [];
  const frame = frames.length > 0 ? frames[0] : null;
  if (!frame || !frame.url) {
    return null;
  }
  return (
    boundedText(frame.url, MAX_ENTRY_URL_CHARS) +
    ":" +
    ((Number(frame.lineNumber) || 0) + 1)
  );
}

// Up to `maxFrames` formatted call frames for stack traces on exceptions and console errors.
// Returns null when fewer than two frames have URLs (the top frame is already carried in `at`).
export function topFramesOf(stackTrace, maxFrames = 6) {
  const raw =
    stackTrace && Array.isArray(stackTrace.callFrames)
      ? stackTrace.callFrames
      : [];
  if (raw.length < 2) {
    return null;
  }
  const out = [];
  for (let i = 0; i < raw.length && out.length < maxFrames; i += 1) {
    const formatted = formatStackFrame(raw[i]);
    if (formatted) {
      out.push(formatted);
    }
  }
  return out.length > 1 ? out : null;
}

// Is this URL inline content rather than something fetched over the network?
//
// A data: or blob: URL is bytes the page already had: no connection, no server, no status worth
// reporting. They are also numerous -- the media element's own controls load dozens of data:
// icons for their buttons -- and logging them filled the ring and pushed out every request the
// page actually made. Measured in the live suite: a network log that was nothing but base64 SVG.
export function isInlineRequestUrl(url) {
  return /^(data|blob):/i.test(String(url || ""));
}

// True when two origins are the same scheme://host:port. Both inputs are normalized through URL
// so "https://host" and "https://host:443" compare equal; opaque origins ("null", e.g. file:,
// data:, about:blank) never match each other. Falls back to strict string equality only when
// either input is not a parseable URL.
export function originsMatch(a, b) {
  if (!a || !b || a === "null" || b === "null") {
    return false;
  }
  try {
    const oa = new URL(a).origin;
    const ob = new URL(b).origin;
    if (!oa || oa === "null" || !ob || ob === "null") {
      return false;
    }
    return oa === ob;
  } catch (_e) {
    return a === b;
  }
}

// The real origin of a document URL, or null when it has none to compare (unparseable, or an
// opaque origin such as file:/sandboxed, which serializes to the string "null" and would
// otherwise compare EQUAL to every other opaque origin).
export function originOf(url) {
  try {
    const origin = new URL(url).origin;
    return origin && origin !== "null" ? origin : null;
  } catch (_e) {
    return null;
  }
}

// The tab strip's rule -- no control, format or separator characters -- with runs of whitespace
// collapsed, as the server does with what it is sent.
export function cleanProfileName(value) {
  const text = typeof value === "string" ? value : "";
  return tabStripText(
    text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "").replace(/\s+/g, " "),
    MAX_PROFILE_NAME_CHARS,
  );
}

export function randomHex(byteCount) {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function generatedProfileName() {
  return "profile-" + randomHex(3);
}

// Negative, zero or positive as a is older than, the same as, or newer than b.
export function compareVersions(a, b) {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) {
      return left[i] - right[i];
    }
  }
  return 0;
}

export function validateRelativeDownloadFilename(trimmed, toolName) {
  const fail = () => {
    throw new Error(
      toolName + ' filename must be a relative name without "..".',
    );
  };
  if (
    /^([a-zA-Z]:|\\|\/)/.test(trimmed) ||
    /(\\|\/)$/.test(trimmed) ||
    trimmed.indexOf("..") >= 0 ||
    trimmed.indexOf(":") >= 0 ||
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(trimmed)
  ) {
    fail();
  }
  const segments = trimmed.split(/[\\/]/);
  for (const segment of segments) {
    if (
      segment.length === 0 ||
      segment === "." ||
      segment === ".." ||
      WINDOWS_RESERVED_SEGMENT.test(segment)
    ) {
      fail();
    }
  }
  return trimmed;
}

export function relativeName(name, fallback) {
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (trimmed.length === 0) {
    return fallback;
  }
  return validateRelativeDownloadFilename(trimmed, "browser_record_start");
}

export function recordingResolution(value) {
  const resolution = value === undefined ? "standard" : String(value);
  if (resolution !== "standard" && resolution !== "full") {
    throw new Error('resolution must be "standard" or "full".');
  }
  return resolution;
}

// The size of a recording's frames: the viewport's own shape, at up to 1280x800 ("standard") or at
// the device's own pixels ("full"), in even numbers, which the video encoder needs. A viewport that
// cannot be read records at the standard size.
export function recordingFrame(resolution, vp) {
  const deviceWidth = vp.ok ? vp.width * vp.dpr : 1280;
  const deviceHeight = vp.ok ? vp.height * vp.dpr : 800;
  const fit =
    resolution === "full"
      ? 1
      : Math.min(1, 1280 / deviceWidth, 800 / deviceHeight);
  const even = (n) => Math.max(2, Math.round(n / 2) * 2);
  return {
    width: even(deviceWidth * fit),
    height: even(deviceHeight * fit),
    quality: resolution === "full" ? 92 : RECORDING_SCREENCAST.quality,
  };
}

// Whether a page's window.open / link target and a new tab's address are the same request. A tab
// Chrome has only just created for a link often has no address yet (measured: a target=_blank link
// on a real site arrived blank, its navigation still to come), so a blank tab matches any request
// -- the caller has already required that one of the session's own commands is running.
export function popupUrlsMatch(requested, tab) {
  const created = String(tab.pendingUrl || tab.url || "");
  const blank = (url) => url === "" || url === "about:blank";
  return requested === created || blank(created);
}

// A [string, value] pair list read back from storage, keeping only well-formed pairs.
export function storedPairs(raw, valueOk) {
  return Array.isArray(raw)
    ? raw.filter(
        (pair) =>
          Array.isArray(pair) &&
          typeof pair[0] === "string" &&
          valueOk(pair[1]),
      )
    : [];
}

// A JavaScript dialog (alert/confirm/prompt/beforeunload) PAUSES the page until CDP answers
// it; with the Page domain enabled we must respond or every later command on the tab wedges.
// Default by type: alert only has OK (accept just closes it), and beforeunload accepts so a
// navigation the automation is driving is not blocked; confirm/prompt DISMISS (cancel) so a
// page can never auto-confirm a destructive action -- the model opts into acceptance per
// dialog via browser_dialog. A page cannot escalate through this: it only ever gets its own
// default, or an accept the model explicitly armed (an input-gated tool).
export function defaultDialogAccept(type) {
  return type === "alert" || type === "beforeunload";
}

// The read format the caller asked for. An unrecognized value is not a request for text: mapping
// "markdown" or "HTML" onto text silently answers a different question than the one asked.
export function readFormat(args) {
  if (!args || args.format === undefined || args.format === null) {
    return "text";
  }
  if (args.format !== "text" && args.format !== "html") {
    throw new Error('browser_read format must be "text" or "html".');
  }
  return args.format;
}

// The part of the page a read covers: the whole page, one element by ref, the first element a
// selector matches, or the page's main content. The server sends at most one of them.
export function readScope(args) {
  if (args && typeof args.backendNodeId === "number") {
    return "ref";
  }
  if (args && typeof args.selector === "string" && args.selector.trim()) {
    return "selector";
  }
  if (args && args.mode === "main") {
    return "main";
  }
  return "page";
}

// Which characters a read returns: from `offset`, at most `max_chars` of them, never more than one
// reply may carry. The server always sends both; the defaults are for a caller that did not.
export function readWindow(args) {
  const offset =
    args && Number.isInteger(args.offset) && args.offset >= 0 ? args.offset : 0;
  const asked =
    args && Number.isInteger(args.max_chars) && args.max_chars > 0
      ? args.max_chars
      : DEFAULT_READ_CHARS;
  return { offset, maxChars: Math.min(asked, MAX_READ_CHARS) };
}

// Does the live render still match the one a screenshot was taken against? Every field here
// moves pixels under a coordinate the model measured off that image: a scroll, zoom, or pinch, a
// navigation, a same-URL reload or SPA route change (which href alone cannot see -- hence the
// DOM generation), and a viewport resize.
export function shotMatchesRender(tab, shot, now) {
  return (
    now.ok &&
    now.dpr === shot.dpr &&
    now.scale === shot.scale &&
    now.offsetX === shot.offsetX &&
    now.offsetY === shot.offsetY &&
    now.href === shot.href &&
    now.scrollX === shot.scrollX &&
    now.scrollY === shot.scrollY &&
    now.width === shot.width &&
    now.height === shot.height &&
    tab.domEpoch === shot.epoch
  );
}

// Run a command with a bound on the wait. Resolves to {value} when it answers, {timedOut:true}
// when it does not; a command that fails outright still rejects, because that is an answer. The
// abandoned command keeps a catch of its own: it can still reject later (a detach mid-capture),
// and an unhandled rejection in the worker would take down a session whose call was already
// answered.
export function raceDeadline(promise, milliseconds) {
  let timer = null;
  const settledLate = promise.catch(() => undefined);
  return Promise.race([
    promise.then((value) => ({ value })),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve({ timedOut: true }), milliseconds);
    }),
  ]).finally(() => {
    clearTimeout(timer);
    void settledLate;
  });
}

// A read that could not be taken because the page was mid-navigation. It is NOT an answer --
// under `absent` an unreadable page must never count as "the thing is gone" -- but it is also
// not a reason to abandon the wait: an execution context torn down by an ordinary navigation is
// exactly what a wait is usually sitting through. Marked so the poll loop can tell it apart
// from a caller error (a mistyped selector) that should fail immediately.
export function transientReadError(message) {
  const error = new Error(message);
  error.transient = true;
  return error;
}

// A wait duration the caller stated, bounded by `cap`. `Number(x) || fallback` rewrites an
// explicit 0 -- "check once, do not wait" -- into the default, answering a different question
// than the one asked; and a negative or non-numeric duration is not a wait this can honor at all.
export function waitDurationMs(raw, name, fallback, cap) {
  if (raw === undefined || raw === null) {
    return Math.min(cap, fallback);
  }
  const ms = Number(raw);
  if (!Number.isFinite(ms) || ms < 0) {
    throw new Error(
      "browser_wait_for " +
        name +
        " must be a non-negative number of milliseconds.",
    );
  }
  return Math.min(cap, ms);
}

// How many bytes a piece of base64 carries, or -1 when it is not base64 a page could decode.
export function base64ByteLength(data) {
  if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
    return -1;
  }
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return (data.length / 4) * 3 - padding;
}

export function boundedTail(entries, limit) {
  const count = Math.max(1, Math.min(limit, entries.length));
  return entries.slice(entries.length - count);
}

// Is the frame that opened a dialog the document the response was armed against? A real origin
// compares as an origin (a same-origin subframe is still the same document's script); an opaque
// origin has none, so the exact document URL must match instead.
export function dialogSourceMatches(frameUrl, armedOrigin) {
  if (!frameUrl || !armedOrigin) {
    return false;
  }
  const frameOrigin = originOf(frameUrl);
  return frameOrigin ? frameOrigin === armedOrigin : frameUrl === armedOrigin;
}

export function normalizeUrl(raw) {
  const url = String(raw || "").trim();
  if (
    !url ||
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u001f\u007f\s]/.test(url)
  ) {
    return null;
  }
  // Only http(s): never let the model drive the tab to javascript:/data:/file:.
  let candidate = null;
  if (/^https?:\/\//i.test(url)) {
    candidate = url;
  } else if (/^[\w.-]+\.[a-z]{2,}(\/|$|:)/i.test(url)) {
    candidate = "https://" + url;
  }
  if (!candidate) {
    return null;
  }
  try {
    const parsed = new URL(candidate);
    if (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.hostname.length > 0
    ) {
      return candidate;
    }
  } catch (_e) {
    return null;
  }
  return null;
}

// Whether a tab read AFTER the listener attached shows the requested navigation already finished.
// "complete" on its own is not enough: between asking for a navigation and reading the tab, the
// browser may not have started it yet, and the old document is "complete" too -- settling on that
// reports the page the caller navigated AWAY from as the loaded new one. So a pending navigation
// disqualifies the read, and the url must no longer be the pre-navigation one. priorUrl null means
// a freshly created tab, which has no previous document to be confused with; there any non-empty
// url is the requested navigation having landed.
export function tabSettledAt(tab, priorUrl) {
  if (!tab || tab.status !== "complete" || tab.pendingUrl) {
    return false;
  }
  if (priorUrl === null) {
    return typeof tab.url === "string" && tab.url.length > 0;
  }
  // The previous document could not be read, so "this is no longer it" cannot be established.
  // The listener still covers the load; only this shortcut is withheld.
  if (typeof priorUrl !== "string") {
    return false;
  }
  return tab.url !== priorUrl;
}

// Write one capped, page-controlled string onto an entry, marking the cut when it bites -- a
// silently sliced title or URL reads to the model as the whole thing.
export function capField(entry, key, raw, cap) {
  const s = String(raw || "");
  entry[key] = s.length > cap ? s.slice(0, cap) : s;
  if (s.length > cap) {
    entry[key + "_truncated"] = true;
  }
}

// Pure: the title and color a browser_group_tabs call asks for, decided BEFORE anything is
// grouped. A color Chrome does not know is not a color it silently keeps: ignoring it would leave
// the group whatever shade Chrome picked while the caller believes it named one. And refusing it
// only after chrome.tabs.group() had run left the tabs regrouped while the call reported failure
// -- a half-applied action the caller was told did not happen.
export function groupUpdateFrom(args) {
  const update = {};
  if (args && typeof args.title === "string" && args.title.length > 0) {
    const clean = tabStripText(args.title, 64);
    if (clean.length > 0) {
      update.title = clean;
    }
  }
  if (args && typeof args.color === "string") {
    if (!GROUP_COLORS.has(args.color)) {
      throw new Error(
        "browser_group_tabs color must be one of: " +
          Array.from(GROUP_COLORS).join(", ") +
          ".",
      );
    }
    update.color = args.color;
  }
  return update;
}

// Text bound for the tab strip, by the server's own rule for agent names: control and format
// characters (a bidi override would reorder the title), unassigned code points, lone surrogates
// and line or paragraph separators are dropped, and the length is counted in code points, so a cut
// never splits a surrogate pair. Any script survives: stripping to ASCII turned "café" into "caf"
// and a name with no ASCII at all into none, which put that agent's tabs in the shared group.
export function tabStripText(text, maxChars) {
  return Array.from(text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "").trim())
    .slice(0, maxChars)
    .join("")
    .trim();
}

// The agent name a tool call gave, as the group key it becomes, or undefined when none was given.
// The server validates it; this is the second, local bound on what reaches the tab strip.
export function agentArg(args) {
  if (!args || typeof args.agent !== "string") {
    return undefined;
  }
  return tabStripText(args.agent, 24) || undefined;
}

// Pure: read a number the caller actually SUPPLIED, or NaN. Number() alone is not enough --
// Number(null), Number(""), Number("   ") and Number([]) are ALL 0, a plausible-looking value
// nobody asked for. Two real defects came from that: a browser_window focus/close with no
// window_id addressed window 0 (and was then refused downstream as "not in the listing", which
// is not what went wrong), and a browser_download with timeout_ms:null took 0 -> clamped to a
// ONE-SECOND budget instead of the 30s default, so any slower download reported that it could
// not be tracked. A numeric string stays usable; everything else is "not supplied".
export function suppliedNumber(raw) {
  if (typeof raw === "number") {
    return raw;
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    return Number(raw);
  }
  return NaN;
}

// -- device emulation (Emulation domain) -------------------------------------
//
// Was this argument SUPPLIED? Distinguishing "absent" from "present but unusable" is what lets a
// malformed value be refused instead of quietly treated as though it had never been sent.
export function argProvided(v) {
  return v !== undefined && v !== null;
}

// Validate a device metrics request before sending any CDP commands so an invalid combination
// cannot leave another override (like user_agent or touch) partially applied.
export function validateDeviceMetrics(args) {
  if (
    !argProvided(args.width) &&
    !argProvided(args.height) &&
    !argProvided(args.device_scale_factor)
  ) {
    return null;
  }
  const w = Number(args.width);
  const h = Number(args.height);
  const dsf = Number(args.device_scale_factor);
  if (!(Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0)) {
    throw new Error(
      "browser_emulate needs both width and height as positive integers.",
    );
  }
  if (
    argProvided(args.device_scale_factor) &&
    !(Number.isFinite(dsf) && dsf > 0)
  ) {
    throw new Error(
      "browser_emulate device_scale_factor must be a positive number.",
    );
  }
  return {
    width: Math.round(w),
    height: Math.round(h),
    deviceScaleFactor: Number.isFinite(dsf) && dsf > 0 ? dsf : 1,
    hasDsf: argProvided(args.device_scale_factor),
    dsf,
    mobile: args.mobile === true,
  };
}

// -- print to PDF (Page.printToPDF) ------------------------------------------
//
// Render the active tab to a PDF at the browser level (no OS print dialog, no printer).
// The base64 PDF rides back in the reply; the bridge decodes it, size-caps it, and writes
// the file to disk -- the extension never touches the filesystem. Backgrounds print by
// default (technicians usually want the page as it looks). Only well-formed numeric/enum
// options are forwarded, so a page can neither steer the output path nor inject options.
// A print option that is out of range is a request this layer cannot honor -- and it is the only
// layer that range-checks, since the C++ contract only type-checks. Dropping one renders the PDF
// at Chrome's default instead, which is a different document than the one that was asked for.
// Parse a numeric print option, throwing `err` unless it is finite and passes `isValid`. Pulling
// the finite/range check out keeps printPageOptions itself under the complexity limit.
export function printNumber(value, isValid, err) {
  const n = Number(value);
  if (!Number.isFinite(n) || !isValid(n)) {
    throw new Error(err);
  }
  return n;
}

// Sanitize a CDP request/response headers object before storing or returning it:
// caps header count (40) and value length (256), and redacts sensitive auth/cookie/token headers.
export function sanitizeHeaders(headersObj) {
  if (!headersObj || typeof headersObj !== "object") {
    return {};
  }
  const out = {};
  let count = 0;
  for (const [rawKey, rawVal] of Object.entries(headersObj)) {
    if (count >= 40) {
      break;
    }
    const key = String(rawKey).slice(0, 80);
    const lower = key.toLowerCase();
    const sensitive =
      REDACTED_NETWORK_HEADERS.has(lower) ||
      lower.includes("authorization") ||
      lower.includes("cookie") ||
      lower.includes("token") ||
      lower.includes("secret") ||
      lower.includes("api-key");
    const value = sensitive ? "[redacted]" : boundedText(rawVal, 256);
    Object.defineProperty(out, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
    count += 1;
  }
  return out;
}

function isAsciiDigit(ch) {
  return ch >= "0" && ch <= "9";
}

function isAsciiWord(ch) {
  return (ch >= "a" && ch <= "z") || (ch >= "0" && ch <= "9") || ch === "_";
}

function isWhitespaceChar(ch) {
  return (
    ch === " " ||
    ch === "\t" ||
    ch === "\n" ||
    ch === "\r" ||
    ch === "\f" ||
    ch === "\v"
  );
}

function escapePredicate(code) {
  switch (code) {
    case "d":
      return isAsciiDigit;
    case "D":
      return (ch) => !isAsciiDigit(ch);
    case "w":
      return isAsciiWord;
    case "W":
      return (ch) => !isAsciiWord(ch);
    case "s":
      return isWhitespaceChar;
    case "S":
      return (ch) => !isWhitespaceChar(ch);
    case "t":
      return (ch) => ch === "\t";
    case "n":
      return (ch) => ch === "\n";
    case "r":
      return (ch) => ch === "\r";
    case "f":
      return (ch) => ch === "\f";
    case "v":
      return (ch) => ch === "\v";
    default: {
      const lit = code.toLowerCase();
      return (ch) => ch === lit;
    }
  }
}

function escapeLiteralChar(code) {
  switch (code) {
    case "t":
      return "\t";
    case "n":
      return "\n";
    case "r":
      return "\r";
    case "f":
      return "\f";
    case "v":
      return "\v";
    default:
      return code.toLowerCase();
  }
}

// Parse a caller-supplied URL regex into a small AST for linear-time Thompson NFA execution
// (no dynamic RegExp construction, immune to catastrophic backtracking).
function parseSafeRegexAst(pattern) {
  const MAX_GROUP_DEPTH = 16;
  const MAX_REPEAT_BOUND = 64;
  let pos = 0;

  function parseCharClass() {
    pos += 1; // consume '['
    let negated = false;
    if (pos < pattern.length && pattern[pos] === "^") {
      negated = true;
      pos += 1;
    }
    const preds = [];
    let closed = false;
    while (pos < pattern.length) {
      if (pattern[pos] === "]" && preds.length > 0) {
        pos += 1;
        closed = true;
        break;
      }
      let startChar = null;
      let startPred = null;
      if (pattern[pos] === "\\") {
        if (pos + 1 >= pattern.length) {
          throw new Error("trailing backslash in character class.");
        }
        const esc = pattern[pos + 1];
        pos += 2;
        if ("dDwWsS".includes(esc)) {
          startPred = escapePredicate(esc);
        } else {
          startChar = escapeLiteralChar(esc);
        }
      } else {
        startChar = pattern[pos].toLowerCase();
        pos += 1;
      }
      if (
        startChar !== null &&
        pos + 1 < pattern.length &&
        pattern[pos] === "-" &&
        pattern[pos + 1] !== "]"
      ) {
        pos += 1; // consume '-'
        let endChar;
        if (pattern[pos] === "\\") {
          if (pos + 1 >= pattern.length) {
            throw new Error("trailing backslash in character range.");
          }
          const esc = pattern[pos + 1];
          if ("dDwWsS".includes(esc)) {
            throw new Error("shorthand class cannot be a range endpoint.");
          }
          endChar = escapeLiteralChar(esc);
          pos += 2;
        } else {
          endChar = pattern[pos].toLowerCase();
          pos += 1;
        }
        if (startChar.charCodeAt(0) > endChar.charCodeAt(0)) {
          throw new Error("reversed character range.");
        }
        const lo = startChar.charCodeAt(0);
        const hi = endChar.charCodeAt(0);
        preds.push((ch) => {
          const code = ch.charCodeAt(0);
          return code >= lo && code <= hi;
        });
      } else if (startPred !== null) {
        preds.push(startPred);
      } else {
        const lit = startChar;
        preds.push((ch) => ch === lit);
      }
    }
    if (!closed) {
      throw new Error("unclosed character class.");
    }
    const pred = (ch) => {
      for (let i = 0; i < preds.length; i += 1) {
        if (preds[i](ch)) {
          return !negated;
        }
      }
      return negated;
    };
    return { type: "pred", pred };
  }

  function parseBraceQuantifier() {
    pos += 1; // consume '{'
    const startDigits = pos;
    while (pos < pattern.length && isAsciiDigit(pattern[pos])) {
      pos += 1;
    }
    if (pos === startDigits) {
      throw new Error("malformed repeat quantifier.");
    }
    const min = Number(pattern.slice(startDigits, pos));
    let max = min;
    if (pos < pattern.length && pattern[pos] === ",") {
      pos += 1;
      const maxStart = pos;
      while (pos < pattern.length && isAsciiDigit(pattern[pos])) {
        pos += 1;
      }
      max = pos === maxStart ? Infinity : Number(pattern.slice(maxStart, pos));
    }
    if (pos >= pattern.length || pattern[pos] !== "}") {
      throw new Error("unclosed repeat quantifier.");
    }
    pos += 1; // consume '}'
    if (
      min > MAX_REPEAT_BOUND ||
      (max !== Infinity && (max > MAX_REPEAT_BOUND || max < min))
    ) {
      throw new Error("repeat quantifier out of range.");
    }
    return { min, max };
  }

  function parseAtom(depth) {
    const ch = pattern[pos];
    if (ch === "^" || ch === "$") {
      pos += 1;
      return { type: "anchor", where: ch };
    }
    if (ch === ".") {
      pos += 1;
      return { type: "pred", pred: (c) => c !== "\n" && c !== "\r" };
    }
    if (ch === "[") {
      return parseCharClass();
    }
    if (ch === "\\") {
      if (pos + 1 >= pattern.length) {
        throw new Error("trailing backslash.");
      }
      const esc = pattern[pos + 1];
      pos += 2;
      return { type: "pred", pred: escapePredicate(esc) };
    }
    if (ch === "(") {
      if (depth >= MAX_GROUP_DEPTH) {
        throw new Error("group nesting is too deep.");
      }
      pos += 1;
      if (pos < pattern.length && pattern[pos] === "?") {
        if (pos + 1 < pattern.length && pattern[pos + 1] === ":") {
          pos += 2;
        } else {
          throw new Error("unsupported group syntax.");
        }
      }
      const inner = parseAlternation(depth + 1);
      if (pos >= pattern.length || pattern[pos] !== ")") {
        throw new Error("unclosed group.");
      }
      pos += 1;
      return inner;
    }
    if (ch === "*" || ch === "+" || ch === "?" || ch === "{") {
      throw new Error("nothing to repeat.");
    }
    pos += 1;
    const lit = ch.toLowerCase();
    return { type: "pred", pred: (c) => c === lit };
  }

  function parseBranch(depth) {
    const items = [];
    while (pos < pattern.length) {
      const ch = pattern[pos];
      if (ch === "|" || ch === ")") {
        break;
      }
      let node = parseAtom(depth);
      if (pos < pattern.length) {
        const next = pattern[pos];
        let quant = null;
        if (next === "*") {
          pos += 1;
          quant = { min: 0, max: Infinity };
        } else if (next === "+") {
          pos += 1;
          quant = { min: 1, max: Infinity };
        } else if (next === "?") {
          pos += 1;
          quant = { min: 0, max: 1 };
        } else if (next === "{") {
          quant = parseBraceQuantifier();
        }
        if (quant !== null) {
          if (node.type === "anchor") {
            throw new Error("cannot quantify an anchor.");
          }
          // Non-greedy modifier does not change boolean match existence.
          if (pos < pattern.length && pattern[pos] === "?") {
            pos += 1;
          }
          if (
            pos < pattern.length &&
            (pattern[pos] === "*" ||
              pattern[pos] === "+" ||
              pattern[pos] === "?" ||
              pattern[pos] === "{")
          ) {
            throw new Error("stacked quantifiers are not supported.");
          }
          node = { type: "repeat", node, min: quant.min, max: quant.max };
        }
      }
      items.push(node);
    }
    if (items.length === 0) {
      return { type: "empty" };
    }
    return items.length === 1 ? items[0] : { type: "seq", items };
  }

  function parseAlternation(depth) {
    const branches = [parseBranch(depth)];
    while (pos < pattern.length && pattern[pos] === "|") {
      pos += 1;
      branches.push(parseBranch(depth));
    }
    return branches.length === 1 ? branches[0] : { type: "alt", branches };
  }

  const ast = parseAlternation(0);
  if (pos < pattern.length) {
    throw new Error("unmatched ')'.");
  }
  return ast;
}

function buildThompsonNfa(ast) {
  const MAX_NFA_STATES = 1024;
  const states = [{ kind: "match" }];

  function addState(state) {
    if (states.length >= MAX_NFA_STATES) {
      throw new Error("pattern expands beyond maximum NFA state budget.");
    }
    const id = states.length;
    states.push(state);
    return id;
  }

  function compile(node, nextId) {
    switch (node.type) {
      case "empty":
        return nextId;
      case "anchor":
        return addState({ kind: "anchor", where: node.where, out1: nextId });
      case "pred":
        return addState({ kind: "atom", pred: node.pred, out1: nextId });
      case "seq": {
        let cur = nextId;
        for (let i = node.items.length - 1; i >= 0; i -= 1) {
          cur = compile(node.items[i], cur);
        }
        return cur;
      }
      case "alt": {
        let cur = compile(node.branches[node.branches.length - 1], nextId);
        for (let i = node.branches.length - 2; i >= 0; i -= 1) {
          const left = compile(node.branches[i], nextId);
          cur = addState({ kind: "split", out1: left, out2: cur });
        }
        return cur;
      }
      case "repeat": {
        let tail = nextId;
        if (node.max === Infinity) {
          const splitId = addState({ kind: "split", out1: -1, out2: nextId });
          states[splitId].out1 = compile(node.node, splitId);
          tail = splitId;
        } else {
          for (let i = 0; i < node.max - node.min; i += 1) {
            const body = compile(node.node, tail);
            tail = addState({ kind: "split", out1: body, out2: nextId });
          }
        }
        for (let i = 0; i < node.min; i += 1) {
          tail = compile(node.node, tail);
        }
        return tail;
      }
      default:
        throw new Error("unknown regex AST node.");
    }
  }

  const start = compile(ast, 0);
  return { states, start };
}

function testThompsonNfa(nfa, rawText) {
  const input = String(rawText ?? "").toLowerCase();
  const len = input.length;
  const states = nfa.states;
  const visited = new Int32Array(states.length);
  let stepId = 0;
  let current = [];
  const stack = [];

  function expand(seeds, pos, outAtoms) {
    stepId += 1;
    stack.length = 0;
    stack.push(nfa.start);
    for (let i = 0; i < seeds.length; i += 1) {
      stack.push(seeds[i]);
    }
    while (stack.length > 0) {
      const id = stack.pop();
      if (visited[id] === stepId) {
        continue;
      }
      visited[id] = stepId;
      const st = states[id];
      if (st.kind === "match") {
        return true;
      }
      if (st.kind === "split") {
        stack.push(st.out2, st.out1);
      } else if (st.kind === "anchor") {
        if (
          (st.where === "^" && pos === 0) ||
          (st.where === "$" && pos === len)
        ) {
          stack.push(st.out1);
        }
      } else if (st.kind === "atom") {
        outAtoms.push(id);
      }
    }
    return false;
  }

  for (let pos = 0; pos <= len; pos += 1) {
    const atoms = [];
    if (expand(current, pos, atoms)) {
      return true;
    }
    if (pos === len) {
      break;
    }
    const ch = input[pos];
    const next = [];
    for (let i = 0; i < atoms.length; i += 1) {
      const st = states[atoms[i]];
      if (st.pred(ch)) {
        next.push(st.out1);
      }
    }
    current = next;
  }
  return false;
}

// Compile a caller-supplied url_regex for browser_wait_for into a linear-time
// Thompson NFA matcher (O(states * input.length)), eliminating dynamic RegExp
// construction and catastrophic backtracking (ReDoS).
export function compileSafeUrlRegex(pattern) {
  if (typeof pattern !== "string" || pattern.length === 0) {
    throw new Error("url_regex must be a non-empty string.");
  }
  if (pattern.length > 200) {
    throw new Error("url_regex takes at most 200 characters.");
  }
  const groupQuant = [];
  let inClass = false;
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "\\") {
      const next = pattern[i + 1] || "";
      if (!inClass && /^[1-9gk]$/.test(next)) {
        throw new Error("url_regex backreferences are not supported.");
      }
      i += 1;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      continue;
    }
    if (ch === "]" && inClass) {
      inClass = false;
      continue;
    }
    if (inClass) {
      continue;
    }
    if (ch === "(") {
      groupQuant.push(false);
    } else if (ch === ")") {
      const inner = groupQuant.length > 0 ? groupQuant.pop() : false;
      const next = pattern[i + 1] || "";
      const nextIsQuant = next === "+" || next === "*" || next === "{";
      if (inner && nextIsQuant) {
        throw new Error("url_regex cannot use nested quantifiers.");
      }
      if ((inner || nextIsQuant) && groupQuant.length > 0) {
        groupQuant[groupQuant.length - 1] = true;
      }
    } else if (
      (ch === "+" || ch === "*" || ch === "{") &&
      groupQuant.length > 0
    ) {
      groupQuant[groupQuant.length - 1] = true;
    }
  }
  try {
    const nfa = buildThompsonNfa(parseSafeRegexAst(pattern));
    return {
      source: pattern,
      flags: "i",
      test(value) {
        return testThompsonNfa(nfa, value);
      },
    };
  } catch (error) {
    throw new Error(
      "Invalid url_regex: " + (error && error.message ? error.message : error),
      { cause: error },
    );
  }
}

export function printPageOptions(args) {
  const opts = { transferMode: "ReturnAsBase64" };
  if (typeof args.landscape === "boolean") {
    opts.landscape = args.landscape;
  }
  opts.printBackground = args.print_background !== false;
  if (typeof args.display_header_footer === "boolean") {
    opts.displayHeaderFooter = args.display_header_footer;
  }
  if (typeof args.prefer_css_page_size === "boolean") {
    opts.preferCSSPageSize = args.prefer_css_page_size;
  }
  if (typeof args.header_template === "string") {
    if (args.header_template.length > 4096) {
      throw new Error("browser_print header_template exceeds 4096 characters.");
    }
    opts.headerTemplate = args.header_template;
  }
  if (typeof args.footer_template === "string") {
    if (args.footer_template.length > 4096) {
      throw new Error("browser_print footer_template exceeds 4096 characters.");
    }
    opts.footerTemplate = args.footer_template;
  }
  if (args.scale !== undefined && args.scale !== null) {
    opts.scale = printNumber(
      args.scale,
      (n) => n >= 0.1 && n <= 2,
      "browser_print scale must be between 0.1 and 2.",
    );
  }
  const paper = [
    ["paper_width", "paperWidth"],
    ["paper_height", "paperHeight"],
  ];
  for (const [argName, optName] of paper) {
    if (args[argName] === undefined || args[argName] === null) {
      continue;
    }
    opts[optName] = printNumber(
      args[argName],
      (n) => n > 0,
      "browser_print " + argName + " must be a positive number of inches.",
    );
  }
  const margins = [
    ["margin_top", "marginTop"],
    ["margin_bottom", "marginBottom"],
    ["margin_left", "marginLeft"],
    ["margin_right", "marginRight"],
  ];
  for (const [argName, optName] of margins) {
    if (args[argName] === undefined || args[argName] === null) {
      continue;
    }
    opts[optName] = printNumber(
      args[argName],
      (n) => n >= 0 && n <= 20,
      "browser_print " + argName + " must be between 0 and 20 inches.",
    );
  }
  return opts;
}

// Reduce an origin or full URL to an origin match pattern ("https://host:port/*"); returns
// null for anything that is not http(s) on a single concrete host.
export function originPattern(origin) {
  let parsed;
  try {
    parsed = new URL(origin);
  } catch (_error) {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  if (!CONCRETE_HOST.test(parsed.hostname)) {
    return null;
  }
  return parsed.protocol + "//" + parsed.host + "/*";
}

// -- the profile's shared site state ---------------------------------------------------------
//
// Cookies and site settings belong to the Chrome profile, not to a tab or a session, so both
// applications this extension serves reach the same ones. While a session of the other host holds
// a tab on a site, a browser_cookies or browser_permission call for that site is refused: reading
// its cookies would hand over the other application's signed-in session, and changing them or its
// settings would change that session's page under it. "That site" is the host name of a tab the
// other host holds, a domain above it, or one below it, compared on both the address the tab shows
// and the one it is loading (a tab still loading shows about:blank).
//
// A sibling is not "that site", but its cookies can be: a cookie of a parent domain is sent to every
// host below it, so the .google.com sign-in cookies of a tab on mail.google.com are also among
// accounts.google.com's. So a browser_cookies call for any site is checked cookie by cookie: a get
// leaves out every cookie that is sent to a host the other application holds a tab on, and a remove
// or set is refused when a cookie of that name for the url is. Anything else is shared, and the docs
// say so (PRIVACY.md, SECURITY.md).
export function relatedHosts(a, b) {
  return a === b || a.endsWith("." + b) || b.endsWith("." + a);
}

// A host name or a cookie's domain as the two are compared: lower case, with one trailing dot taken
// off ("mail.google.com." is the fully qualified spelling of mail.google.com, and reaches the same
// cookies).
export function bareHost(name) {
  const host = String(name || "").toLowerCase();
  return host.endsWith(".") ? host.slice(0, -1) : host;
}

export function hostOf(url) {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
    return bareHost(host) || null;
  } catch (_e) {
    return null;
  }
}

// Whether a cookie whose domain is @p domain is sent to @p host: the domain is the host, or a domain
// above it. A host-only cookie is held to the same rule, which can only leave out more.
export function cookieReaches(domain, host) {
  const bare = bareHost(String(domain || "").replace(/^\./, ""));
  return bare.length > 0 && (host === bare || host.endsWith("." + bare));
}

// Whether @p cookie is sent to any of @p sites.
export function cookieReachesAny(cookie, sites) {
  return sites.some((site) => cookieReaches(cookie && cookie.domain, site));
}

// Name the storage area by the attached page's own security origin. An opaque origin
// (sandboxed, file:) has no area to address, so it fails closed rather than resolving to
// something else's store.
export function storageIdFor(url, area) {
  const origin = originOf(url);
  if (!origin) {
    throw new Error(
      "This page has no addressable storage origin (it is sandboxed or has an opaque origin).",
    );
  }
  return { securityOrigin: origin, isLocalStorage: area !== "session" };
}

// One cookie as a reply shows it.
//
// An HttpOnly value is a credential its own site keeps from page scripts, so it is left out unless
// the caller asked for values: a name and its flags answer "am I signed in?" without putting a
// session token in the conversation.
export function cookieView(c, withValues = false) {
  const withheld = Boolean(c.httpOnly) && !withValues;
  // A value long enough to be sliced is not the value the caller reads back. Chrome's own ~4096
  // byte cookie limit makes the cut rare, but a cap that is silent is a cap that misreports the
  // day it does bite -- every other capped field in this file says so. False/null defaults are
  // omitted to keep cookie jar replies compact.
  const overCap = Boolean(c.value && c.value.length > 4096);
  const view = {
    name: c.name,
    value: overCap ? c.value.slice(0, 4096) : c.value,
    domain: c.domain,
    path: c.path,
  };
  if (withheld) {
    delete view.value;
    view.value_withheld = true;
    view.value_length = String(c.value || "").length;
  } else if (overCap) {
    view.value_truncated = true;
  }
  if (c.secure) {
    view.secure = true;
  }
  if (c.httpOnly) {
    view.http_only = true;
  }
  if (c.sameSite) {
    view.same_site = c.sameSite;
  }
  if (c.session) {
    view.session = true;
  }
  if (c.expirationDate) {
    view.expires = c.expirationDate;
  }
  return view;
}

// A cookie attribute that cannot be honored is not an attribute that may be dropped: scope
// (path), cross-site exposure (same_site), and lifetime (expires_days) are the whole point of
// asking for them, and Chrome's default for each is a DIFFERENT cookie than the one requested.
export function cookieDetails(url, args) {
  const details = { url, name: String(args.name), value: args.value };
  if (args.path !== undefined && args.path !== null) {
    if (typeof args.path !== "string" || args.path.length === 0) {
      throw new Error("browser_cookies path must be a non-empty string.");
    }
    details.path = args.path;
  }
  if (typeof args.secure === "boolean") {
    details.secure = args.secure;
  }
  if (typeof args.http_only === "boolean") {
    details.httpOnly = args.http_only;
  }
  if (args.same_site !== undefined && args.same_site !== null) {
    const ss =
      typeof args.same_site === "string"
        ? COOKIE_SAME_SITE[args.same_site.toLowerCase()]
        : null;
    if (!ss) {
      throw new Error(
        "browser_cookies same_site must be one of: " +
          Object.keys(COOKIE_SAME_SITE).join(", ") +
          ".",
      );
    }
    details.sameSite = ss;
  }
  if (args.expires_days !== undefined && args.expires_days !== null) {
    const days = Number(args.expires_days);
    if (!Number.isFinite(days) || days <= 0) {
      throw new Error(
        "browser_cookies expires_days must be a positive number.",
      );
    }
    details.expirationDate =
      Math.floor(Date.now() / 1000) + Math.round(days * 86400);
  }
  return details;
}

// -- Enterprise origin allowlist / denylist policy ---------------------------

function defaultPortForScheme(scheme) {
  if (scheme === "http") {
    return 80;
  }
  if (scheme === "https") {
    return 443;
  }
  return -1;
}

function parseOriginRuleJs(raw) {
  if (typeof raw !== "string") {
    return null;
  }
  const token = raw.trim();
  if (!token || token.length > 256) {
    return null;
  }
  const sep = token.indexOf("://");
  if (sep <= 0) {
    return null;
  }
  const scheme = token.slice(0, sep).toLowerCase();
  if (scheme !== "http" && scheme !== "https" && scheme !== "*") {
    return null;
  }
  let rest = token.slice(sep + 3);
  if (rest.endsWith("/")) {
    rest = rest.slice(0, -1);
  }
  if (!rest || /[/?#@]/.test(rest)) {
    return null;
  }
  let host;
  let port = -1;
  if (rest.startsWith("[")) {
    const close = rest.indexOf("]");
    if (close < 0) {
      return null;
    }
    host = rest.slice(0, close + 1).toLowerCase();
    if (close + 1 < rest.length) {
      if (rest[close + 1] !== ":") {
        return null;
      }
      const p = rest.slice(close + 2);
      if (p === "*") {
        port = 0;
      } else if (/^\d+$/.test(p) && Number(p) >= 1 && Number(p) <= 65535) {
        port = Number(p);
      } else {
        return null;
      }
    }
  } else {
    const colon = rest.lastIndexOf(":");
    if (colon >= 0) {
      host = rest.slice(0, colon).toLowerCase();
      const p = rest.slice(colon + 1);
      if (p === "*") {
        port = 0;
      } else if (/^\d+$/.test(p) && Number(p) >= 1 && Number(p) <= 65535) {
        port = Number(p);
      } else {
        return null;
      }
    } else {
      host = rest.toLowerCase();
    }
  }
  if (host.endsWith(".")) {
    host = host.slice(0, -1);
  }
  if (!host || host === "*" || host.length > 253) {
    return null;
  }
  if (host.startsWith("[")) {
    if (!/^\[[0-9a-f:.]+\]$/.test(host)) {
      return null;
    }
  } else {
    let check = host;
    if (check.startsWith("*.")) {
      check = check.slice(2);
      if (!check || !check.includes(".")) {
        return null;
      }
    }
    if (
      !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(
        check,
      )
    ) {
      return null;
    }
  }
  return { raw: token, scheme, host, port };
}

function matchOriginRuleJs(rule, scheme, host, port) {
  if (rule.scheme !== "*" && rule.scheme !== scheme) {
    return false;
  }
  if (rule.host.startsWith("*.")) {
    const suffix = rule.host.slice(1);
    if (!host.endsWith(suffix) || host.length <= suffix.length) {
      return false;
    }
  } else if (rule.host !== host) {
    return false;
  }
  if (rule.port === 0) {
    return true;
  }
  if (rule.port > 0) {
    return port === rule.port;
  }
  return port === defaultPortForScheme(scheme);
}

export function parseOriginPolicy(raw) {
  const empty = {
    active: false,
    hasAllowlist: false,
    failClosed: false,
    allowed: [],
    blocked: [],
  };
  if (!raw || typeof raw !== "object") {
    return empty;
  }
  const allowedRaw = Array.isArray(raw.allowed)
    ? raw.allowed
    : Array.isArray(raw.allowedOrigins)
      ? raw.allowedOrigins
      : null;
  const blockedRaw = Array.isArray(raw.blocked)
    ? raw.blocked
    : Array.isArray(raw.blockedOrigins)
      ? raw.blockedOrigins
      : null;
  const policy = {
    active: false,
    hasAllowlist: Boolean(allowedRaw && allowedRaw.length > 0),
    failClosed: raw.fail_closed === true,
    allowed: [],
    blocked: [],
  };
  if (allowedRaw) {
    for (const item of allowedRaw) {
      const rule = parseOriginRuleJs(item);
      if (!rule) {
        policy.failClosed = true;
      } else {
        policy.allowed.push(rule);
      }
    }
  }
  if (blockedRaw) {
    for (const item of blockedRaw) {
      const rule = parseOriginRuleJs(item);
      if (!rule) {
        policy.failClosed = true;
      } else {
        policy.blocked.push(rule);
      }
    }
  }
  policy.active =
    policy.hasAllowlist || policy.blocked.length > 0 || policy.failClosed;
  return policy;
}

// Merge managed Chrome policy and server-side policy intersectively:
// both allowlists must agree when both are set, and any blocked rule from either
// source denies the origin.
export function mergeOriginPolicies(managedPolicy, serverRaw) {
  const a =
    managedPolicy && typeof managedPolicy === "object"
      ? managedPolicy
      : parseOriginPolicy(null);
  const b = parseOriginPolicy(serverRaw);
  const active = a.active || b.active;
  const failClosed = a.failClosed || b.failClosed;
  const blocked = [...(a.blocked || []), ...(b.blocked || [])];
  const allowSets = [];
  if (a.hasAllowlist) {
    allowSets.push(a.allowed || []);
  }
  if (b.hasAllowlist) {
    allowSets.push(b.allowed || []);
  }
  return { active, failClosed, blocked, allowSets };
}

export function checkOriginPolicy(rawUrl, mergedPolicy) {
  if (!mergedPolicy || !mergedPolicy.active) {
    return null;
  }
  if (mergedPolicy.failClosed) {
    return "Origin policy is misconfigured; failing closed.";
  }
  const text = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!text) {
    return "Origin policy blocked empty URL.";
  }
  let parsed;
  try {
    parsed = new URL(text.includes("://") ? text : "https://" + text);
  } catch (_e) {
    return "Origin policy blocked invalid URL.";
  }
  const scheme = parsed.protocol.replace(/:$/, "").toLowerCase();
  if (scheme !== "http" && scheme !== "https") {
    return `Origin policy blocked non-http(s) URL (${scheme}:).`;
  }
  let host = parsed.hostname.toLowerCase();
  if (host.endsWith(".")) {
    host = host.slice(0, -1);
  }
  const port = parsed.port ? Number(parsed.port) : defaultPortForScheme(scheme);
  const originLabel =
    port === defaultPortForScheme(scheme)
      ? `${scheme}://${host}`
      : `${scheme}://${host}:${port}`;
  if (
    (mergedPolicy.blocked || []).some((rule) =>
      matchOriginRuleJs(rule, scheme, host, port),
    )
  ) {
    return `Origin '${originLabel}' is blocked by origin policy.`;
  }
  for (const allowList of mergedPolicy.allowSets || []) {
    if (
      !allowList.some((rule) => matchOriginRuleJs(rule, scheme, host, port))
    ) {
      return `Origin '${originLabel}' is not permitted by origin allowlist policy.`;
    }
  }
  return null;
}
