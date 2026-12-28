// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
//
// What a document asked for before Chrome was asked to tell of its requests. The debugger tells of a
// request as it is made and never again, so the first ones of a page that was already there, or that was
// quicker than the attachment, are only in the document's own account of its loading: the address, the
// kind, when it was and, unless another site keeps that to itself, the status.

// Two records of one request are at most this far apart: the document notes when it asked, the debugger's
// events are noted as they arrive.
export const SAME_REQUEST_MS = 250;

// What the kinds are called in the debugger's events, by what a document says asked for it.
const TYPE_OF_INITIATOR = {
  navigation: "Document",
  script: "Script",
  img: "Image",
  image: "Image",
  input: "Image",
  video: "Media",
  audio: "Media",
  track: "TextTrack",
  xmlhttprequest: "XHR",
  fetch: "Fetch",
  beacon: "Ping",
  ping: "Ping",
};

// The others ask for more than one kind: a <link> or a style sheet for the next one, a picture or a font.
const TYPE_OF_CONTENT = [
  [/^text\/css\b/i, "Stylesheet"],
  [/^image\//i, "Image"],
  [/^(?:font\/|application\/(?:x-)?font)/i, "Font"],
  [/^(?:text|application)\/(?:x-)?javascript\b/i, "Script"],
  [/^(?:audio|video)\//i, "Media"],
];
const TYPE_OF_NAME = [
  [/\.css$/i, "Stylesheet"],
  [/\.(?:avif|gif|ico|jpe?g|png|svg|webp)$/i, "Image"],
  [/\.(?:otf|ttf|woff2?)$/i, "Font"],
  [/\.m?js$/i, "Script"],
];

function typeOfRequest(initiator, contentType, url) {
  const known = TYPE_OF_INITIATOR[initiator];
  if (known) {
    return known;
  }
  const [path] = url.split(/[?#]/, 1);
  const [, type] =
    TYPE_OF_CONTENT.find(([pattern]) => pattern.test(contentType)) ||
    TYPE_OF_NAME.find(([pattern]) => pattern.test(path)) ||
    [];
  return type || "Other";
}

// Runs in the document, in a world its scripts cannot reach. The last @p most requests that it made before
// @p since. The document of a frame is in the frame's own account, not in that of the page around it.
export function earlierRequestsFn(since, most, urlChars) {
  // A clock that stood still while the computer slept is wrong about what was before that, not about now.
  const zero = Date.now() - performance.now();
  const made = [
    ...performance.getEntriesByType("navigation"),
    ...performance.getEntriesByType("resource"),
  ]
    .filter(
      ({ name, initiatorType, startTime }) =>
        !/^(?:about|blob|data|javascript):/i.test(name) &&
        !/^i?frame$/.test(initiatorType) &&
        zero + startTime < since,
    )
    .slice(-most)
    .map((entry) => {
      const { startTime, responseStart, responseEnd } = entry;
      // A document that was led elsewhere was asked for anew.
      const begun =
        entry.entryType === "navigation"
          ? Math.max(startTime, entry.redirectEnd)
          : startTime;
      return {
        id: performance.timeOrigin + startTime,
        url: entry.name.split("#", 1)[0].slice(0, urlChars),
        initiator: entry.initiatorType,
        contentType: String(entry.contentType || "").slice(0, 64),
        status: entry.responseStatus || 0,
        start: Math.round(zero + begun),
        took: responseStart > 0 ? Math.round(responseStart - begun) : null,
        end: Math.round(zero + (responseStart || responseEnd || begun)),
      };
    });
  return JSON.stringify({
    url: location.href.slice(0, urlChars),
    // What is under way is in no account yet, nor will the debugger tell of all of it.
    whole: document.readyState === "complete",
    made,
  });
}

// Whether an entry of the log is there on a document's word alone.
const isOfDocument = ({ earlier, request_id: id }) => Boolean(earlier && !id);

// The entry of @p logged that each of @p made, a document's account, is of, by its place in that: the nearest in
// time that has its address, and one is of one at most, for a page can ask for the same thing again and again.
// The debugger notes a request when it is sent, and the document when it was wanted: on a busy computer that
// is long before, a new document's most of all, but the answer is always after both.
function entriesOf(made, logged) {
  const starts = new Map();
  for (const entry of logged) {
    const start = entry.timestamp_ms - (entry.ms || 0);
    starts.set(entry.url, [...(starts.get(entry.url) || []), { entry, start }]);
  }
  const pairs = made
    .flatMap(({ url, start, end }, place) =>
      (starts.get(url) || []).map((other) => ({
        place,
        entry: other.entry,
        apart: Math.abs(other.start - start),
        outside: Math.max(start - other.start, other.start - end),
      })),
    )
    .filter(({ outside }) => outside <= SAME_REQUEST_MS)
    .sort((one, other) => one.apart - other.apart);
  const found = new Map();
  const taken = new Set();
  for (const { place, entry } of pairs) {
    if (!found.has(place) && !taken.has(entry)) {
      found.set(place, entry);
      taken.add(entry);
    }
  }
  return found;
}

// Entries for those of @p made, a document's account, that @p logged does not have already. One it has whose
// kind the debugger could not tell, for want of having seen it made, is given that. One that another document
// has told of is that one's own.
export function missedRequests(made, logged) {
  const known = entriesOf(
    made,
    logged.filter((entry) => !isOfDocument(entry)),
  );
  const missed = [];
  for (const [place, request] of made.entries()) {
    const { url, initiator, contentType, status, took, end } = request;
    const type = typeOfRequest(initiator, contentType, url);
    const entry = known.get(place);
    if (entry) {
      if (entry.type === "Other") {
        entry.type = type;
      }
      continue;
    }
    missed.push({
      url,
      type,
      ...(status > 0 ? { status } : {}),
      ...(took === null ? {} : { ms: took }),
      timestamp_ms: end,
      earlier: true,
    });
  }
  return missed;
}

// The one of @p logged that is a document's account of the request that @p entry is of, if the debugger tells of
// it only now: an <iframe>'s request is told of by the page's process, and by the frame's own document.
export function toldByDocument(entry, logged) {
  const accounts = logged.filter(
    (each) => isOfDocument(each) && each.url === entry.url,
  );
  const made = accounts.map(({ url, timestamp_ms: end, ms = 0 }) => ({
    url,
    start: end - ms,
    end,
  }));
  const [place] = entriesOf(made, [entry]).keys();
  return accounts[place];
}

// When a Network event happened, in the milliseconds documents count in. It says so by a clock of its own, and
// it is heard of late where the processor is busy: by a second and more, which makes two of one request. A
// request says what the time was by both clocks. Until one has, the quickest event to arrive is closest to it.
export function eventTime(clock, { timestamp, wallTime }, now) {
  if (!Number.isFinite(timestamp)) {
    return now;
  }
  const at = timestamp * 1000;
  if (Number.isFinite(wallTime)) {
    clock.apart = wallTime * 1000 - at;
    clock.told = true;
  } else if (!clock.told) {
    clock.apart = Math.min(clock.apart ?? Infinity, now - at);
  }
  return Math.round(at + clock.apart);
}

// When the request was made that a response came for, which happened at @p answered: NaN when Chrome does not
// say.
export function requestedAt({ timestamp, response }, answered) {
  const { requestTime } = (response && response.timing) || {};
  return answered - (timestamp - requestTime) * 1000;
}
