// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
// What a trace of a tab says of how fast it is: the times a visitor notices, and what each is owed to.
//
// The numbers are Chrome's own, taken from the events its DevTools draws a recording from. Nothing here
// is estimated: what the trace has no event for is left out of the report.
//
// To an extension Chrome gives only what the page's own process traced. Which frames the tab has, and what
// each of them asked the network for, comes from the debugger's events of the same time: both count from
// the same clock.

import { MAX_MEASURED_REQUESTS, REPORT_LIMITS } from "./constants.js";

const MS = 1000; // a trace counts in microseconds
const LONG_TASK_MS = 50;
// Shifts count together until a second goes by without one, and for five at most.
const SHIFT_GAP_MS = 1000;
const SHIFT_SPAN_MS = 5000;
// Of this many interactions the slowest is left out as an accident, and one more for as many again.
// Chrome rounds how long an event took to so many milliseconds.
const DURATION_STEP_MS = 8;

const INTERACTIONS_PER_ACCIDENT = 50;

// From where on a time is no longer good, and from where on it is poor, as web.dev has them.
const RATED = {
  ttfb_ms: [800, 1800],
  fcp_ms: [1800, 3000],
  lcp_ms: [2500, 4000],
  tbt_ms: [200, 600],
  inp_ms: [200, 500],
  cls: [0.1, 0.25],
};

// What the main thread is at while each of these goes on. Whatever else is told in one of them is a part
// of it.
const KINDS = new Map([
  ...["EvaluateScript", "FunctionCall", "v8.compile", "v8.compileModule"].map(
    (name) => [name, "script"],
  ),
  ...["v8.evaluateModule", "TimerFire", "RunMicrotasks", "EventDispatch"].map(
    (name) => [name, "script"],
  ),
  ...["FireAnimationFrame", "FireIdleCallback", "XHRReadyStateChange"].map(
    (name) => [name, "script"],
  ),
  ...["MinorGC", "MajorGC"].map((name) => [name, "garbage_collection"]),
  ...["UpdateLayoutTree", "Layout", "PrePaint", "HitTest"].map((name) => [
    name,
    "style_and_layout",
  ]),
  ...["Paint", "Layerize", "Commit", "UpdateLayer", "PaintImage"].map(
    (name) => [name, "paint"],
  ),
  ...["ParseHTML", "ParseAuthorStyleSheet"].map((name) => [name, "parse"]),
]);

const whole = (ms) => Math.round(ms);
const thousandths = (value) => Math.round(value * 1000) / 1000;
const kilobytes = (bytes) => Math.round(bytes / 102.4) / 10;
const dataOf = (event) => (event.args && event.args.data) || {};
const frameNamedBy = (event) =>
  dataOf(event).frame || (event.args && event.args.frame) || "";
const largestFirst = (key) => (a, b) => b[key] - a[key];

function rate(name, value) {
  const [good, poor] = RATED[name];
  return value <= good ? "good" : value <= poor ? "needs improvement" : "poor";
}

// -- what the debugger saw ----------------------------------------------------------------------------

const ADDRESS = /^(?:https?|file):/i;

// The frames of a tab and their requests while it is measured, filled by noteFrames and noteSeen.
export function newSightings() {
  return { main: "", frames: new Map(), requests: new Map(), lost: false };
}

function noteFrame(seen, id, parent, url) {
  if (!id) {
    return;
  }
  const frame = seen.frames.get(id) || { parent: "", urls: new Set() };
  frame.parent = parent || frame.parent;
  if (ADDRESS.test(url)) {
    frame.urls.add(url);
  }
  seen.frames.set(id, frame);
}

// @p tree is what Page.getFrameTree gives, of the page if @p isPage and of a frame in a process of its own
// otherwise.
export function noteFrames(seen, tree, isPage) {
  if (!tree || !tree.frame) {
    return;
  }
  const { frame, childFrames = [] } = tree;
  if (isPage) {
    seen.main = String(frame.id);
  }
  noteFrame(seen, String(frame.id), frame.parentId, String(frame.url || ""));
  for (const child of childFrames) {
    noteFrames(seen, child, false);
  }
}

// An event of the debugger's, from the page's own session if @p isPage.
export function noteSeen(seen, method, params, isPage) {
  if (method === "Page.frameAttached") {
    noteFrame(seen, params.frameId, params.parentFrameId, "");
  } else if (method === "Page.frameNavigated" && params.frame) {
    const { id, parentId, url } = params.frame;
    noteFrame(seen, id, parentId, String(url || ""));
    if (isPage && !parentId) {
      seen.main = id;
    }
  } else if (method.startsWith("Network.")) {
    noteRequest(seen, method.slice("Network.".length), params);
  }
}

function noteAnswer(request, response) {
  const { timing } = response;
  if (timing && timing.requestTime > 0) {
    request.from = timing.requestTime * MS * MS;
    request.answered =
      request.from +
      (timing.receiveHeadersStart || timing.receiveHeadersEnd || 0) * MS;
  }
  request.status = response.status;
}

function noteRequest(seen, what, params) {
  const { requests } = seen;
  const { requestId: id, timestamp } = params;
  const at = timestamp * MS * MS;
  const request = requests.get(id);
  if (what === "requestWillBeSent") {
    const { redirectResponse: redirect } = params;
    if (request && !redirect) {
      return; // told by the page's session and by the frame's
    }
    if (request) {
      noteAnswer(request, redirect);
      request.until = at;
      request.bytes = redirect.encodedDataLength;
      requests.set(`${id} ${requests.size}`, request);
      requests.delete(id);
    }
    const url = String((params.request && params.request.url) || "");
    if (!ADDRESS.test(url)) {
      return;
    }
    if (requests.size >= MAX_MEASURED_REQUESTS) {
      seen.lost = true;
      return;
    }
    requests.set(id, {
      url,
      type: String(params.type || ""),
      frame: String(params.frameId || ""),
      from: at,
    });
  } else if (!request) {
    return;
  } else if (what === "responseReceived") {
    noteAnswer(request, params.response);
  } else if (what === "loadingFinished") {
    request.until = at;
    request.bytes = params.encodedDataLength;
  } else if (what === "loadingFailed") {
    request.until = at;
    request.failed = true;
  }
}

// Whether what is said of frame @p id may be told: @p show is asked about every page it had, and about
// those around it. One that has no address of its own is of the page around it.
function isTold({ frames }, id, show) {
  const frame = frames.get(id);
  return (
    Boolean(frame) &&
    [...frame.urls].every((url) => show(url) !== null) &&
    (!frame.parent || isTold({ frames }, frame.parent, show))
  );
}

// The events of @p events that are of this tab, for whoever keeps them: DevTools can open those too.
// @p isAllowed says of an address whether the page there may be told of. If one of its frames' may not it is
// null, for much of a trace does not say whose it is.
export function eventsOfTab(events, seen, isAllowed) {
  const { frames } = seen;
  if ([...frames.values()].some(({ urls }) => ![...urls].every(isAllowed))) {
    return null;
  }
  const isOfOthers = (event) => {
    const frame = frameNamedBy(event);
    return Boolean(frame) && !frames.has(frame);
  };
  if (!events.some(isOfOthers)) {
    return events;
  }
  // Another tab shares the process. What says neither whose it is nor what it is about can stay.
  return events.filter((event) =>
    frameNamedBy(event)
      ? !isOfOthers(event)
      : !JSON.stringify(event.args || {}).includes("://"),
  );
}

// -- the times ------------------------------------------------------------------------------------

function largestPaint(events, navigation, t0) {
  const painted = events.filter(
    (event) =>
      event.name === "largestContentfulPaint::Candidate" &&
      dataOf(event).navigationId === navigation &&
      dataOf(event).isOutermostMainFrame,
  );
  const last = painted.at(-1);
  if (!last) {
    return null;
  }
  const data = dataOf(last);
  const at = (last.ts - t0) / MS;
  const image =
    data.type === "image"
      ? events.findLast(
          (event) =>
            event.name === "LargestImagePaint::Candidate" &&
            dataOf(event).DOMNodeId === data.nodeId,
        )
      : null;
  return {
    at,
    node: data.nodeId,
    element: String(data.nodeName || ""),
    url: image ? String(dataOf(image).imageUrl || "") : "",
    from: data.type === "image" ? data.imageLoadStart : undefined,
    until: data.type === "image" ? data.imageLoadEnd : undefined,
  };
}

// The worst run of shifts nobody asked for: { score, shifts }, each { at, score, nodes }.
function worstShifts(events, t0) {
  let worst = { score: 0, shifts: [] };
  let run = worst;
  let first = -Infinity;
  let last = -Infinity;
  for (const event of events) {
    const data = dataOf(event);
    if (
      event.name !== "LayoutShift" ||
      event.ts < t0 ||
      data.had_recent_input ||
      !(data.weighted_score_delta > 0)
    ) {
      continue;
    }
    const at = (event.ts - t0) / MS;
    if (at - last > SHIFT_GAP_MS || at - first > SHIFT_SPAN_MS) {
      run = { score: 0, shifts: [] };
      first = at;
    }
    last = at;
    run.score += data.weighted_score_delta;
    run.shifts.push({
      at,
      score: data.weighted_score_delta,
      nodes: (data.impacted_nodes || []).map((each) => each.node_id),
    });
    if (run.score > worst.score) {
      worst = run;
    }
  }
  return worst;
}

// Each click, tap and key press since @p t0, the slowest first, with where its time went. It is as slow as the
// slowest of its events: between a press and its release there may be any time, and that is the user's.
function interactionsOf(events, t0) {
  const byId = new Map();
  for (const event of events) {
    const data = dataOf(event);
    if (
      event.name !== "EventTiming" ||
      event.ph !== "b" ||
      !data.interactionId ||
      event.ts < t0
    ) {
      continue;
    }
    const known = byId.get(data.interactionId) || [];
    known.push({
      at: (event.ts - t0) / MS,
      from: data.timeStamp,
      ms: data.duration,
      start: data.processingStart,
      end: data.processingEnd,
      type: String(data.type),
      node: data.nodeId,
    });
    byId.set(data.interactionId, known);
  }
  return [...byId.values()]
    .map((all) => {
      const [slowest] = all.toSorted(largestFirst("ms"));
      const drawn = slowest.from + slowest.ms;
      // Those that the same picture answered had the thread one after the other.
      const together = all.filter(
        ({ from, ms }) => Math.abs(from + ms - drawn) <= DURATION_STEP_MS,
      );
      const [busiest] = together.toSorted(
        (one, other) => other.end - other.start - (one.end - one.start),
      );
      const start = Math.min(...together.map((each) => each.start));
      const end = Math.max(...together.map((each) => each.end));
      const waited = Math.max(0, start - slowest.from);
      const handlers = Math.max(0, end - start);
      return {
        type: busiest.type,
        node: busiest.node || all.find(({ node }) => node)?.node,
        at: slowest.at,
        ms: slowest.ms,
        waited,
        handlers,
        drawing: Math.max(0, slowest.ms - waited - handlers),
      };
    })
    .sort(largestFirst("ms"));
}

// -- the main thread --------------------------------------------------------------------------------

// How long the thread was at each kind of work, its long tasks, and each time it ran a script, from the
// outermost call to its return: { busy, kinds, tasks, runs }. A run is { ts, end, own, url, fn }, where own is
// what of it was the script's and not, say, the layout it asked for.
function workOf(events, pid, tid, t0) {
  const kinds = new Map();
  const tasks = [];
  const runs = [];
  let busy = 0;
  const open = []; // the events around the one looked at, the innermost last
  const close = (until) => {
    while (open.length > 0 && open.at(-1).end <= until) {
      const { kind, own, run } = open.pop();
      if (kind) {
        kinds.set(kind, (kinds.get(kind) || 0) + own);
      }
      if (run && kind === "script") {
        run.own += own;
      }
    }
  };
  for (const event of events) {
    if (
      event.pid !== pid ||
      event.tid !== tid ||
      event.ph !== "X" ||
      event.ts < t0
    ) {
      continue;
    }
    close(event.ts);
    const { dur = 0 } = event;
    const around = open.at(-1);
    const isTask = event.name === "RunTask";
    if (isTask && !around) {
      busy += dur;
      if (dur >= LONG_TASK_MS * MS) {
        tasks.push({ ts: event.ts, dur });
      }
    }
    if (around) {
      around.own -= dur;
    }
    const kind =
      KINDS.get(event.name) ||
      (around && around.kind) ||
      (isTask ? "other" : "");
    const end = event.ts + dur;
    let run = around ? around.run : null;
    if (!run && kind === "script") {
      const { url = "", functionName: fn = "", lineNumber } = dataOf(event);
      run = { ts: event.ts, end, own: 0, url, fn, line: lineNumber || 0 };
      runs.push(run);
    } else if (run && !run.url && kind === "script") {
      run.url = dataOf(event).url || "";
    }
    open.push({ end, own: dur, kind, run });
  }
  close(Infinity);
  return { busy, kinds, tasks, runs };
}

// What V8 saw the thread run, as [{ ts, dur, fn, url, line }], a sample each: the function on top, and
// the script it is in or was called from.
function samplesOf(events, pid, tid) {
  const profiles = new Map();
  for (const event of events) {
    if (event.name === "Profile" && event.pid === pid && event.tid === tid) {
      const { startTime = event.ts } = dataOf(event);
      profiles.set(event.id, { at: startTime, nodes: new Map(), samples: [] });
    }
  }
  for (const event of events) {
    const profile =
      event.name === "ProfileChunk" && event.pid === pid
        ? profiles.get(event.id)
        : null;
    if (!profile) {
      continue;
    }
    const { cpuProfile = {}, timeDeltas = [] } = dataOf(event);
    for (const { id, parent, callFrame = {} } of cpuProfile.nodes || []) {
      const above = profile.nodes.get(parent);
      const { functionName = "", url = "", lineNumber = 0 } = callFrame;
      const own = /^\((?:root|program|idle)\)$/.test(functionName);
      profile.nodes.set(id, {
        fn: functionName,
        nothing: own,
        // A function of the browser's is told by the script that called it.
        url: url || (above ? above.url : ""),
        line: url ? lineNumber + 1 : above ? above.line : 0,
        native: !url && !own,
        caller: above,
      });
    }
    (cpuProfile.samples || []).forEach((id, i) => {
      profile.at += timeDeltas[i] || 0;
      profile.samples.push({ ts: profile.at, node: profile.nodes.get(id) });
    });
  }
  const out = [];
  for (const { samples } of profiles.values()) {
    samples.forEach(({ ts, node }, i) => {
      const next = samples[i + 1];
      if (node && !node.nothing && next) {
        const shown = node.native && node.caller ? node.caller : node;
        out.push({
          ts,
          dur: next.ts - ts,
          fn: shown.fn,
          url: node.url,
          line: node.line,
        });
      }
    });
  }
  return out.sort((a, b) => a.ts - b.ts);
}

// The scripts that ran in @p runs, the longest first: [{ url, ms, functions }]. How long each run took the
// trace says; the samples taken meanwhile only say what share of it each function had, for a thread that
// is short of time is not looked at every millisecond.
function scriptsOf(runs, samples) {
  const byUrl = new Map();
  const add = (url, name, us) => {
    const script = byUrl.get(url) || { url, us: 0, functions: new Map() };
    script.us += us;
    script.functions.set(name, (script.functions.get(name) || 0) + us);
    byUrl.set(url, script);
  };
  let next = 0;
  for (const { ts, end, own, url, fn, line } of runs) {
    while (next < samples.length && samples[next].ts < ts) {
      next += 1;
    }
    const inside = [];
    for (; next < samples.length && samples[next].ts < end; next += 1) {
      const { ts: at, dur, ...where } = samples[next];
      inside.push({ ...where, us: Math.min(dur, end - at) });
    }
    const all = inside.reduce((sum, { us }) => sum + us, 0);
    if (all === 0) {
      add(url, `${fn || "(anonymous)"}:${line}`, own);
    }
    for (const each of inside) {
      const name = `${each.fn || "(anonymous)"}:${each.line}`;
      add(each.url, name, all > 0 ? (own * each.us) / all : 0);
    }
  }
  byUrl.delete(""); // the browser's own, or typed into it
  return [...byUrl.values()]
    .map(({ url, us, functions }) => ({
      url,
      ms: us / MS,
      functions: [...functions]
        .map(([name, own]) => ({ name, ms: own / MS }))
        .sort(largestFirst("ms")),
    }))
    .sort(largestFirst("ms"));
}

// -- the report -------------------------------------------------------------------------------------

function hostIn(url) {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

// What @p events, the trace of a tab, and @p seen, what the debugger saw of it meanwhile, say of it. @p show
// gives an address as it may be shown, or null for one that may not be. The report names elements by their nodes' numbers in `nodes`, for the caller to look
// up: [{ node, put }], where `put` takes the element's name.
export function traceReport(events, seen, show) {
  const { main } = seen;
  const shown = new Set(
    [...seen.frames.keys()].filter((id) => isTold(seen, id, show)),
  );
  if (!shown.has(main)) {
    throw new Error(
      "The tab was at a page the origin policy blocks, so nothing of it is told.",
    );
  }
  const timed = events.filter(({ ph }) => ph !== "M");
  const ordered = timed
    .filter((event) => !frameNamedBy(event) || shown.has(frameNamedBy(event)))
    .sort((a, b) => a.ts - b.ts || (b.dur || 0) - (a.dur || 0));
  // What only others had to do with is not told: frames that may not be told of, and tabs that share the
  // process.
  const about = [
    ...timed.map((event) => [frameNamedBy(event), dataOf(event).url]),
    ...[...seen.requests.values()].map(({ frame, url }) => [frame, url]),
  ].filter(([frame, url]) => frame && url);
  const hidden = new Set(
    about.filter(([frame]) => !shown.has(frame)).map(([, url]) => url),
  );
  for (const [frame, url] of about) {
    if (shown.has(frame)) {
      hidden.delete(url);
    }
  }
  const tell = (url) => (hidden.has(url) ? null : show(url));
  const nodes = [];
  const naming = (into, node) => {
    if (node) {
      nodes.push({
        node,
        put: (name) => {
          into.element = name;
        },
      });
    }
  };
  // The last page the tab went to while it was looked at, if any.
  const start = ordered.findLast(
    (event) =>
      event.name === "navigationStart" &&
      frameNamedBy(event) === main &&
      /^https?:|^file:/.test(dataOf(event).documentLoaderURL || ""),
  );
  const t0 = start ? start.ts : ordered.length > 0 ? ordered[0].ts : 0;
  const end = ordered.reduce(
    (latest, event) => Math.max(latest, event.ts + (event.dur || 0)),
    t0,
  );
  const thread = start
    ? { pid: start.pid, tid: start.tid }
    : mainThreadOf(events, main);
  const metrics = {};
  const report = { over_ms: whole((end - t0) / MS), metrics };
  const { limit, functions: functionLimit } = REPORT_LIMITS;

  // What the page before asked for is not this one's.
  const requests = new Map(
    [...seen.requests].filter(([, { from }]) => from >= t0),
  );
  if (start) {
    addLoad({ ordered, start, t0, main, requests, report, naming, tell });
  }

  const worst = worstShifts(ordered, t0);
  metrics.cls = thousandths(worst.score);
  if (worst.shifts.length > 0) {
    report.layout_shifts = worst.shifts
      .toSorted(largestFirst("score"))
      .slice(0, limit)
      .map(({ at, score, nodes: moved }) => {
        const shift = { at_ms: whole(at), score: thousandths(score) };
        naming(shift, moved[0]);
        return shift;
      });
  }

  const interactions = interactionsOf(ordered, t0);
  if (interactions.length > 0) {
    const left = Math.floor(interactions.length / INTERACTIONS_PER_ACCIDENT);
    metrics.inp_ms = whole(interactions[left].ms);
    report.interactions = interactions.slice(0, limit).map((each) => {
      const told = {
        type: each.type,
        at_ms: whole(each.at),
        ms: whole(each.ms),
        input_delay_ms: whole(each.waited),
        handlers_ms: whole(each.handlers),
        drawing_ms: whole(each.drawing),
      };
      naming(told, each.node);
      return told;
    });
  }

  if (thread) {
    const { pid, tid } = thread;
    const work = workOf(ordered, pid, tid, t0);
    const samples = samplesOf(ordered, pid, tid);
    const scripts = scriptsOf(work.runs, samples);
    if (start && metrics.fcp_ms !== undefined) {
      const painted = t0 + metrics.fcp_ms * MS;
      const blocked = work.tasks.reduce((sum, { ts, dur }) => {
        const from = Math.max(ts, painted);
        return sum + Math.max(0, ts + dur - from - LONG_TASK_MS * MS);
      }, 0);
      metrics.tbt_ms = whole(blocked / MS);
    }
    report.main_thread = {
      busy_ms: whole(work.busy / MS),
      by_kind_ms: Object.fromEntries(
        [...work.kinds]
          .map(([kind, us]) => [kind, whole(us / MS)])
          .filter(([, ms]) => ms > 0)
          .sort((a, b) => b[1] - a[1]),
      ),
      long_tasks: work.tasks.length,
    };
    if (work.tasks.length > 0) {
      report.main_thread.longest = work.tasks
        .toSorted(largestFirst("dur"))
        .slice(0, limit)
        .map(({ ts, dur }) => {
          const told = { at_ms: whole((ts - t0) / MS), ms: whole(dur / MS) };
          const [script] = scriptsOf(
            work.runs.filter((run) => run.ts >= ts && run.ts < ts + dur),
            samples,
          );
          const url = script && tell(script.url);
          return url
            ? { ...told, script: url, function: script.functions[0].name }
            : told;
        });
    }
    report.scripts = scripts
      .map(({ url, ms, functions }) => ({
        url: tell(url),
        ms: whole(ms),
        functions: functions
          .slice(0, functionLimit)
          .map(({ name, ms: own }) => `${name} ${whole(own)} ms`),
      }))
      .filter(({ url, ms }) => url && ms > 0)
      .slice(0, limit);
  }
  const blocking = ordered.filter(
    (event) =>
      event.name === "ResourceSendRequest" &&
      dataOf(event).renderBlocking === "blocking",
  );
  addNetwork({
    requests: [...requests.values()].map((each) => ({
      ...each,
      told: shown.has(each.frame) ? tell(each.url) : null,
    })),
    blocking: new Set(blocking.map((event) => dataOf(event).requestId)),
    ids: [...requests.keys()],
    t0,
    report,
  });
  report.ratings = Object.fromEntries(
    Object.keys(RATED)
      .filter((name) => metrics[name] !== undefined)
      .map((name) => [name.replace(/_ms$/, ""), rate(name, metrics[name])]),
  );
  return { report, nodes };
}

// The thread that runs @p main, of a tab that went nowhere while it was looked at.
function mainThreadOf(events, main) {
  const names = events.filter(
    (event) =>
      event.name === "thread_name" && event.args.name === "CrRendererMain",
  );
  const own = events.find(
    (event) =>
      frameNamedBy(event) === main &&
      names.some(({ pid }) => pid === event.pid),
  );
  return own ? names.find(({ pid }) => pid === own.pid) : null;
}

// What there is to say of how a page came up.
function addLoad({ ordered, start, t0, main, requests, report, naming, tell }) {
  const { metrics } = report;
  const { navigationId } = dataOf(start);
  const since = (event) => (event ? (event.ts - t0) / MS : undefined);
  const put = (name, ms) => {
    if (ms !== undefined && ms >= 0) {
      metrics[name] = whole(ms);
    }
  };
  const page = requests.get(navigationId);
  const answered =
    page && page.answered ? (page.answered - t0) / MS : undefined;
  put("ttfb_ms", answered);
  put(
    "fcp_ms",
    since(
      ordered.find(
        (event) =>
          event.name === "firstContentfulPaint" &&
          dataOf(event).navigationId === navigationId,
      ),
    ),
  );
  const largest = largestPaint(ordered, navigationId, t0);
  put("lcp_ms", largest ? largest.at : undefined);
  for (const [name, mark] of [
    ["dom_content_loaded_ms", "domContentLoadedEventEnd"],
    ["load_ms", "loadEventEnd"],
  ]) {
    put(
      name,
      since(
        ordered.find(
          (event) =>
            event.name === mark &&
            event.ts >= t0 &&
            frameNamedBy(event) === main,
        ),
      ),
    );
  }
  if (!largest) {
    return;
  }
  const told = { element: largest.element };
  naming(told, largest.node);
  const url = largest.url && tell(largest.url);
  if (url) {
    told.url = url;
  }
  if (answered !== undefined) {
    const phases = { ttfb_ms: whole(answered) };
    if (largest.until > 0) {
      const from = Math.max(answered, largest.from);
      phases.load_delay_ms = whole(from - answered);
      phases.load_ms = whole(Math.max(0, largest.until - from));
    }
    const ready = Math.max(answered, largest.until || 0);
    phases.render_delay_ms = whole(Math.max(0, largest.at - ready));
    told.phases = phases;
  }
  report.largest_paint = told;
}

function addNetwork({ requests, blocking: blockers, ids, t0, report }) {
  const { limit } = REPORT_LIMITS;
  const all = requests.map((each, i) => ({
    ...each,
    blocks: blockers.has(ids[i]),
    ms: each.until ? (each.until - each.from) / MS : 0,
    bytes: each.bytes || 0,
  }));
  if (all.length === 0) {
    return;
  }
  const line = ({ told, type, from, ms, bytes, status, failed }) => ({
    url: told,
    type: type.toLowerCase(),
    from_ms: whole((from - t0) / MS),
    ms: whole(ms),
    kb: kilobytes(bytes),
    ...(failed || status >= 400 ? { status: failed ? "failed" : status } : {}),
  });
  const known = all.filter(({ told }) => told);
  const list = (some) => some.slice(0, limit).map(line);
  const network = {
    requests: all.length,
    kb: kilobytes(all.reduce((sum, { bytes }) => sum + bytes, 0)),
  };
  const blocking = known
    .filter(({ blocks }) => blocks)
    .sort(largestFirst("ms"));
  if (blocking.length > 0) {
    network.render_blocking = list(blocking);
  }
  network.slowest = list(known.toSorted(largestFirst("ms")));
  network.largest = known
    .toSorted(largestFirst("bytes"))
    .filter(({ bytes }) => bytes > 0)
    .slice(0, limit)
    .map(({ told, bytes }) => ({ url: told, kb: kilobytes(bytes) }));
  const hosts = new Map();
  for (const { told, bytes } of known) {
    const host = hostIn(told);
    const sum = hosts.get(host) || { host, requests: 0, bytes: 0 };
    sum.requests += 1;
    sum.bytes += bytes;
    hosts.set(host, sum);
  }
  if (hosts.size > 1) {
    network.by_host = [...hosts.values()]
      .sort(largestFirst("bytes"))
      .slice(0, limit)
      .map(({ host, requests: count, bytes }) => ({
        host,
        requests: count,
        kb: kilobytes(bytes),
      }));
  }
  const withheld = all.length - known.length;
  if (withheld > 0) {
    network.blocked_by_policy = withheld;
  }
  report.network = network;
}
