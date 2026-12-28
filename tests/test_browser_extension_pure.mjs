// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
//
// Unit tests for the pure decision functions inside the browser-control service worker.
//
// WHY THIS EXISTS
// browser/extension/background.js drives a real user's browser over the DevTools protocol,
// parses page-controlled data, and holds every fail-closed guard in the browser surface --
// and until this file existed, NO gate had ever seen it. clang-format, clang-tidy, cppcheck
// and lizard are all wired to C/C++ by construction, and there was no test harness of any
// kind, so ~3300 lines of privileged JavaScript rested entirely on review (R5-G21-9).
//
// The worker is loaded and evaluated AS SHIPPED rather than split into a testable module.
// Extracting the pure functions into their own file would have meant changing the artifact
// that is staged and loaded, and then testing the copy instead of the thing that
// runs. background.js only touches chrome at top level to register listeners and to call
// connect(), so a recording stub satisfies it and every top-level function becomes callable.
// The consequence worth stating: these tests exercise the exact bytes that ship.
//
// Scope is deliberately the PURE functions -- the ones that decide something without asking
// Chrome. Those are where the refusals live (an unnamed pointer button, a non-http URL, a
// navigation that has not actually landed), and a refusal that silently becomes a default is
// the failure mode this repo cares most about.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  loadWorker as loadWorkerFrom,
  makeFakePort,
  workerSource,
} from "./extension_harness.mjs";

// The names pulled out of the worker's scope. Anything not listed here stays private to the
// worker, which keeps this file from quietly becoming a second copy of its API.
const EXPORTED = [
  "summarizeChanges",
  "domChangeLevel",
  "describeFocus",
  "fillFieldFn",
  "fillFormBatchFn",
  "handleFillForm",
  "handleScreenshot",
  "handleClick",
  "occlusionAt",
  "scrollOffsetsAndContextFn",
  "scrollEndScript",
  "CHANGE_COMMANDS",
  "whollyInViewFn",
  "areaRegionFn",
  "viewFactor",
  "fullPageViewFactor",
  "zoomCrop",
  "zoomFactor",
  "screenshotRequest",
  "recordingResolution",
  "recordingFrame",
  "pngSize",
  "reshapePng",
  "selectorPresent",
  "generatedProfileName",
  "base64ToBytes",
  "bytesToBase64",
  "screenshotPoint",
  "tabStateOf",
  "normalizeUrl",
  "tabSettledAt",
  "stripFragment",
  "sameProcessUrls",
  "capFrameUrls",
  "collectFrameUrls",
  "countFrames",
  "parseModifiers",
  "parseChord",
  "mouseButton",
  "clickCountOf",
  "documentHitPoint",
  "quadPoint",
  "quadCenter",
  "scrollDistance",
  "scrollRoom",
  "handleScroll",
  "pointLandsOnFn",
  "cursorNudgeScript",
  "controlPresenceScript",
  "boundedText",
  "pushBounded",
  "isInlineRequestUrl",
  "selectOptionFn",
  "SETTINGS_BY_PERMISSION",
  "INTERACTABLE_ROLES",
  "consoleArgText",
  "topFrameOf",
  "topFramesOf",
  "recordConsole",
  "cookieView",
  "handleCookies",
  "handleStorage",
  "handleConsole",
  "handleNetwork",
  "extractSnapshotMediaAndFileInputs",
  "flattenFrameTree",
  "filterSnapshotToFrame",
  "buildPlaceholderMap",
  "shortenFrameUrl",
  "axRootTitle",
  "parseOriginPolicy",
  "mergeOriginPolicies",
  "checkOriginPolicy",
  "SNAPSHOT_CACHE_TTL_MS",
  "handleDrag",
  "scrollContextFn",
  "scrollOffsetsFn",
  "boundedMs",
  "boundedCount",
  "CLICK_SAMPLES",
  "shotMatchesRender",
  "makeTabState",
  "scrollAmountPx",
  "selectCallArgs",
  "originsMatch",
  "defaultDialogAccept",
  "transientReadError",
  "isEditableRole",
  "axValue",
  "MAX_OMITTED_FRAMES",
  "COMMAND_TABLE",
  "dispatchCommand",
  "axNodeToCapture",
  "indexProps",
  "AX_VALUE_MAX_CHARS",
  "printPageOptions",
  "buildBoundsMap",
  "buildNodes",
  "MAX_CAPTURE_NODES",
  "MAC_EDITING_COMMANDS",
  "macEditingCommands",
  "keyDownEvent",
  "raceDeadline",
  "tabIsOnScreen",
  "tabScreenState",
  "captureScreenshotWithFrames",
  "SCROLL_EDGE_TIMEOUT_MS",
  "NEW_WINDOW_FOCUS_SETTLE_MS",
  "handleType",
  "navigationWaitUntil",
  "waitForNavigation",
  "captureSnapshot",
  "releaseCdpObjects",
  "globalThis",
  "FRAME_FORCING_SCREENCAST",
  "handleUploadChunk",
  "assembleUpload",
  "clearUploads",
  "MAX_UPLOAD_CHUNKS",
  "resolveFileInputFrom",
  "collectFileInputs",
  "MAX_FILE_INPUT_NODES",
  "MAX_UPLOADS_IN_FLIGHT",
  "makeSession",
  "scrollerPathFn",
  "SCROLLER_PATH_SOURCE",
  "scrollMovedFn",
  "scrollEndScript",
  "buildActionableMap",
  "hasPointerHandlerAttr",
  "hasUsableBox",
  "handleCommand",
  "startProgressBeat",
  "stopProgressBeat",
  "PROGRESS_BEAT_MS",
  "readScope",
  "readWindow",
  "pageReadFn",
  "DEFAULT_READ_CHARS",
  "markOffscreen",
  "placedBackends",
  "visibleRect",
  "sanitizeHeaders",
  "compileSafeUrlRegex",
  "scrollEdge",
  "scrollToEdgeFn",
  "keystrokeDefinition",
  "handleDownloadCreated",
  "reportSideEffects",
  "handleWaitFor",
  "handleNetwork",
  "handleBox",
  "handleGetAttribute",
  "handleEmulate",
  "handlePressKey",
  "handleScroll",
  "handleReload",
  "handleListTabs",
  "handleGroupTabs",
  "handleWindow",
  "handleClipboard",
  "handleDownload",
  "awaitChangeFn",
  "domChangesFn",
  "KEY_DEFS",
  "scrollRoom",
  "scrollDirection",
];

function loadWorker(overrides = {}) {
  return loadWorkerFrom(EXPORTED, overrides);
}

const w = loadWorker();

// A tab the session holds with the debugger on it, as the dispatcher leaves it before a handler
// runs: a handler only ever acts on a tab its session holds.
function holdAttached(session, tabId) {
  const tab = w.makeTabState(tabId, "opened");
  tab.attached = true;
  session.tabs.set(tabId, tab);
  return tab;
}

test("storage uses debugger-allowed domains, never blocked DOMStorage", () => {
  assert.doesNotMatch(workerSource, /["']DOMStorage\./);
  assert.match(workerSource, /Page\.createIsolatedWorld/);
});

// Values the worker returns are built with the vm realm's intrinsics, so an array it
// created has a different Array.prototype than one written here. deepStrictEqual compares
// prototypes and rejects them as unequal even when every element matches -- which reads
// like a real failure and invites "fixing" it by weakening the assertion to a loose
// compare. Round-tripping through JSON re-creates the value with this realm's intrinsics,
// so the comparison stays strict and only the realm boundary is removed. Safe here because
// every asserted shape is plain strings, numbers and arrays.
function crossRealm(value) {
  return JSON.parse(JSON.stringify(value));
}

test("normalizeUrl refuses every scheme that is not http(s)", () => {
  // The model must not be able to drive the tab to a script or a local file. These are
  // refusals, not sanitizations: there is no "safe" rewrite of javascript: to fall back to.
  for (const hostile of [
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///C:/Windows/System32/config/SAM",
    "chrome://settings",
    "vbscript:msgbox(1)",
    "  JAVASCRIPT:alert(1)  ",
  ]) {
    assert.equal(w.normalizeUrl(hostile), null, `must refuse ${hostile}`);
  }
});

test("normalizeUrl accepts http(s) and upgrades a bare host", () => {
  assert.equal(
    w.normalizeUrl("https://example.com/a"),
    "https://example.com/a",
  );
  assert.equal(w.normalizeUrl("HTTP://example.com"), "HTTP://example.com");
  assert.equal(w.normalizeUrl("example.com"), "https://example.com");
  assert.equal(w.normalizeUrl("example.com/path"), "https://example.com/path");
  assert.equal(w.normalizeUrl(""), null);
  assert.equal(w.normalizeUrl(null), null);
  assert.equal(w.normalizeUrl("not a url"), null);
});

test("tabSettledAt does not mistake the PREVIOUS document for the new one", () => {
  // The bug this guards: between requesting a navigation and reading the tab, the browser
  // may not have started it, and the old document is "complete" too. Settling on that
  // reports the page the caller navigated AWAY from as the freshly loaded one.
  const prior = "https://old.example/page";
  assert.equal(
    w.tabSettledAt({ status: "complete", url: prior }, prior),
    false,
  );
  assert.equal(
    w.tabSettledAt({ status: "complete", url: "https://new.example/" }, prior),
    true,
  );
  // A pending navigation disqualifies the read regardless of status.
  assert.equal(
    w.tabSettledAt(
      {
        status: "complete",
        url: "https://new.example/",
        pendingUrl: "https://x/",
      },
      prior,
    ),
    false,
  );
  assert.equal(
    w.tabSettledAt({ status: "loading", url: "https://new.example/" }, prior),
    false,
  );
  assert.equal(w.tabSettledAt(null, prior), false);
});

test("tabSettledAt treats an unreadable prior url as unresolved, not as settled", () => {
  // priorUrl null means a tab created for this navigation: no previous document exists to
  // be confused with, so any non-empty url is the navigation having landed.
  assert.equal(
    w.tabSettledAt({ status: "complete", url: "https://new.example/" }, null),
    true,
  );
  assert.equal(w.tabSettledAt({ status: "complete", url: "" }, null), false);
  // A prior url that is neither a string nor null cannot establish "this is no longer it",
  // so the shortcut is withheld rather than guessed at.
  assert.equal(
    w.tabSettledAt(
      { status: "complete", url: "https://new.example/" },
      undefined,
    ),
    false,
  );
  assert.equal(
    w.tabSettledAt({ status: "complete", url: "https://new.example/" }, 42),
    false,
  );
});

test("mouseButton refuses an unrecognized button instead of defaulting to left", () => {
  // A right-click silently downgraded to a left-click opens no context menu and reports
  // success for an action that never happened.
  assert.equal(w.mouseButton(undefined), "left");
  assert.equal(w.mouseButton(""), "left");
  assert.equal(w.mouseButton("RIGHT"), "right");
  assert.equal(w.mouseButton("middle"), "middle");
  assert.throws(() => w.mouseButton("side"), /Unknown button/);
  assert.throws(() => w.mouseButton("leftt"), /Unknown button/);
});

test("clickCountOf refuses a count that is not a real click gesture", () => {
  assert.equal(w.clickCountOf(undefined), 1);
  assert.equal(w.clickCountOf(2), 2);
  assert.equal(w.clickCountOf("3"), 3);
  assert.throws(() => w.clickCountOf(4), /click_count/);
  assert.throws(() => w.clickCountOf(0), /click_count/);
  assert.throws(() => w.clickCountOf("many"), /click_count/);
});

test("documentHitPoint converts visual-viewport coordinates through pinch and scroll", () => {
  const at = (scrollX, scrollY, offsetX = 0, offsetY = 0) => ({
    ok: true,
    scrollX,
    scrollY,
    offsetX,
    offsetY,
  });
  assert.deepEqual(crossRealm(w.documentHitPoint(1075, 380, at(9, 142))), {
    x: 1084,
    y: 522,
  });
  assert.deepEqual(crossRealm(w.documentHitPoint(10.6, 20.4, at(0, 0))), {
    x: 11,
    y: 20,
  });
  // Measured in Chrome 153 at a 1.5x pinch: the box-model quad centre of a target at client
  // (466, 284) was (332.8, 200.8), the visual viewport sitting at (133.18, 83.18) in the layout
  // viewport -- and DOM.getNodeForLocation named the target only at the client point.
  assert.deepEqual(
    crossRealm(w.documentHitPoint(332.8, 200.8, at(0, 0, 133.18, 83.18))),
    { x: 466, y: 284 },
  );
  assert.deepEqual(
    crossRealm(w.documentHitPoint(332.8, 200.8, at(10, 200, 133.18, 83.18))),
    { x: 476, y: 484 },
  );
  assert.equal(w.documentHitPoint(1, 2, { ...at(0, 0), ok: false }), null);
  assert.equal(w.documentHitPoint(NaN, 2, at(0, 0)), null);
  // A pinch offset the page did not report is not zero.
  assert.equal(
    w.documentHitPoint(1, 2, { ok: true, scrollX: 0, scrollY: 0 }),
    null,
  );
});

test("quadPoint samples inside axis-aligned and rotated boxes", () => {
  const box = [10, 20, 50, 20, 50, 60, 10, 60];
  assert.deepEqual(crossRealm(w.quadCenter(box)), { x: 30, y: 40 });
  assert.deepEqual(
    crossRealm(w.quadPoint(box, 0.5, 0.5)),
    crossRealm(w.quadCenter(box)),
  );
  assert.deepEqual(crossRealm(w.quadPoint(box, 0.25, 0.75)), { x: 20, y: 50 });
  // A square turned 45 degrees: corners clockwise from the one that was top-left.
  const diamond = [30, 0, 60, 30, 30, 60, 0, 30];
  assert.deepEqual(crossRealm(w.quadPoint(diamond, 0.5, 0.5)), {
    x: 30,
    y: 30,
  });
  assert.deepEqual(crossRealm(w.quadPoint(diamond, 1, 0)), { x: 60, y: 30 });
  assert.deepEqual(crossRealm(w.quadPoint(diamond, 0, 1)), { x: 0, y: 30 });
});

test("CLICK_SAMPLES tries the centre first and stays inside the box", () => {
  assert.deepEqual(crossRealm(w.CLICK_SAMPLES[0]), [0.5, 0.5]);
  const keys = new Set(w.CLICK_SAMPLES.map(([u, v]) => `${u},${v}`));
  assert.equal(keys.size, w.CLICK_SAMPLES.length);
  for (const [u, v] of w.CLICK_SAMPLES) {
    assert.ok(u > 0 && u < 1 && v > 0 && v < 1, `${u},${v} is on the edge`);
  }
});

test("shotMatchesRender sees a pinch, not only a scroll or zoom", () => {
  const shot = {
    dpr: 2,
    scale: 1,
    offsetX: 0,
    offsetY: 0,
    scrollX: 0,
    scrollY: 10,
    href: "https://example.test/",
    width: 800,
    height: 600,
    epoch: 0,
  };
  const now = { ...shot, ok: true };
  // A screenshot's coordinates are meaningful only against the DOM generation
  // it was captured at, so the check is against the tab it was taken of.
  const tab = w.makeTabState(1, "opened");
  assert.equal(w.shotMatchesRender(tab, shot, now), true);
  assert.equal(w.shotMatchesRender(tab, shot, { ...now, scale: 1.5 }), false);
  assert.equal(w.shotMatchesRender(tab, shot, { ...now, offsetX: 133 }), false);
  assert.equal(w.shotMatchesRender(tab, shot, { ...now, offsetY: 76 }), false);
  assert.equal(w.shotMatchesRender(tab, shot, { ...now, dpr: 2.2 }), false);
  assert.equal(w.shotMatchesRender(tab, shot, { ...now, ok: false }), false);
  // A navigation since the capture retires it, whatever the geometry says.
  tab.domEpoch += 1;
  assert.equal(w.shotMatchesRender(tab, shot, now), false);
});

// A DOM just real enough for the naming walk: tag, id, parent, and the sibling links it counts
// through. Nothing here is a scroller or has a size -- the question is only what an element is
// CALLED, which is the whole of the bug below.
function fakeTree(spec, parent = null) {
  const node = {
    tagName: spec.tag,
    id: spec.id || "",
    parentElement: parent,
    children: [],
    getRootNode() {
      return { host: null };
    },
  };
  node.children = (spec.kids || []).map((kid) => fakeTree(kid, node));
  node.firstElementChild = node.children[0] || null;
  for (let i = 0; i < node.children.length; i++) {
    node.children[i].nextElementSibling = node.children[i + 1] || null;
  }
  return node;
}
const findByTag = (root, tag) => {
  if (root.tagName === tag) {
    return root;
  }
  for (const kid of root.children) {
    const hit = findByTag(kid, tag);
    if (hit) {
      return hit;
    }
  }
  return null;
};

// Found on a real page: browser_scroll aimed at a ref inside a nested scroll container reported
// "scrolled 0" while the element visibly moved.
//
// The scrollers were named by counting ancestors up from whatever the point landed on
// ("scroller-2:DIV"). That count belongs to the CONTENT under the point, not to the scroller:
// scroll the content and the point lands on a different element inside the same container, so the
// same container comes back under a different name. scrollDistance matches by name, found no
// entry from before, and reported 0 for a scroll it had just performed.
test("a scroller is named by where it sits, not by what is under the point", () => {
  const page = fakeTree({
    tag: "HTML",
    kids: [
      {
        tag: "BODY",
        kids: [
          {
            tag: "DIV",
            id: "list",
            kids: [{ tag: "P", kids: [{ tag: "SPAN" }] }, { tag: "ARTICLE" }],
          },
        ],
      },
    ],
  });
  const scroller = findByTag(page, "DIV");
  // The point started on the SPAN two levels inside the scroller and, after the wheel, landed
  // straight on the scroller itself. The old name moved with it; the path does not.
  const name = w.scrollerPathFn(scroller);
  assert.equal(
    name,
    w.scrollerPathFn(scroller),
    "the same element, the same name",
  );
  assert.match(name, /DIV#list/);
  // Two different scrollers must not collide, or one's offset counts as the other's distance.
  assert.notEqual(
    w.scrollerPathFn(findByTag(page, "ARTICLE")),
    w.scrollerPathFn(findByTag(page, "P")),
  );
  // And the name is what scrollDistance matches on: same name, real movement reported.
  assert.deepEqual(
    crossRealm(
      w.scrollDistance(
        [
          ["visual-viewport", 0, 0],
          [name, 0, 0],
        ],
        [
          ["visual-viewport", 0, 0],
          [name, 0, 260],
        ],
      ),
    ),
    { x: 0, y: 260 },
  );
});

test("the naming walk crosses a shadow boundary and terminates", () => {
  const host = fakeTree({ tag: "BODY", kids: [{ tag: "MY-WIDGET" }] });
  const widget = findByTag(host, "MY-WIDGET");
  // An element inside the widget's shadow root: no parentElement, reached through .host.
  const inner = {
    tagName: "DIV",
    id: "",
    parentElement: null,
    children: [],
    getRootNode: () => ({ host: widget }),
  };
  const name = w.scrollerPathFn(inner);
  assert.match(name, /shadow/, "the boundary is part of the identity");
  assert.match(name, /MY-WIDGET/, "and so is the host it sits in");
  // A getRootNode that answers with itself would spin forever without the guard.
  const loop = { tagName: "DIV", id: "", parentElement: null, children: [] };
  loop.getRootNode = () => ({ host: loop });
  assert.equal(typeof w.scrollerPathFn(loop), "string");
});

// Found on a real page: an element a page wires up itself -- a div with a click handler, a card
// with cursor:pointer -- reaches the accessibility tree as "generic" with no name, which the
// capture dropped. The model was shown scenery where the page had a button, and the only way to
// reach it was a pixel read off a screenshot.
//
// The signals here were measured against a real Chrome before being relied on, and the fixture
// below is that measurement written down: isClickable covers an inline onclick AND an
// addEventListener wiring, and covers neither a hover-only handler nor a styled card.
test("the elements a page wires to the pointer earn a ref", () => {
  const strings = [
    "id",
    "onclick",
    "onmouseenter",
    "cursor",
    "pointer",
    "auto",
    "card",
  ];
  const snapshot = {
    strings,
    documents: [
      {
        nodes: {
          // 0 body, 1 click-wired div, 2 hover-only div, 3 pointer card, 4 its child, 5 plain
          parentIndex: [-1, 0, 0, 0, 3, 0],
          backendNodeId: [10, 11, 12, 13, 14, 15],
          attributes: [[], [1, 5], [2, 5], [], [], []],
          isClickable: { index: [1] },
        },
        layout: {
          nodeIndex: [0, 1, 2, 3, 4, 5],
          styles: [[5], [5], [5], [4], [4], [5]],
        },
      },
    ],
  };
  const wired = crossRealm(
    Object.fromEntries(w.buildActionableMap(snapshot).entries()),
  );
  assert.equal(wired["11"], "click", "Chrome's own isClickable is the signal");
  assert.equal(wired["12"], "hover", "a hover handler is nothing else's job");
  assert.equal(wired["13"], "pointer", "the card is what a click belongs on");
  // cursor is INHERITED: the child of a pointer card computes "pointer" too, and promoting on
  // the computed value alone would turn one clickable card into a ref for every part of it.
  assert.equal(wired["14"], undefined, "not the child inside the card");
  assert.equal(wired["15"], undefined, "and not plain scenery");
});

test("a wired element still needs a box worth aiming at", () => {
  const bounds = new Map([
    [11, { x: 0, y: 0, width: 80, height: 24 }],
    [12, { x: 0, y: 0, width: 0, height: 0 }],
  ]);
  assert.equal(w.hasUsableBox(bounds, 11), true);
  assert.equal(w.hasUsableBox(bounds, 12), false, "laid out to nothing");
  assert.equal(w.hasUsableBox(bounds, 99), false, "no layout at all");
  assert.equal(w.hasUsableBox(bounds, null), false, "no backend id");

  const node = (backend) => ({
    role: { value: "generic" },
    name: { value: "" },
    properties: [],
    backendDOMNodeId: backend,
  });
  const wired = new Map([
    [11, "click"],
    [12, "click"],
  ]);
  const shown = crossRealm(w.axNodeToCapture(node(11), 0, bounds, wired));
  assert.equal(shown.interactable, true);
  assert.equal(shown.wired, "click", "the renderer says why it carries a ref");
  // Sized to nothing: no tool could aim at it, so it stays dropped as it was before.
  assert.equal(w.axNodeToCapture(node(12), 0, bounds, wired), null);
  // And a role that was never wired is untouched by any of this.
  assert.equal(w.axNodeToCapture(node(99), 0, bounds, wired), null);
});

test("a role that already earns a ref is not re-labelled as wired", () => {
  const bounds = new Map([[21, { x: 0, y: 0, width: 60, height: 20 }]]);
  const button = {
    role: { value: "button" },
    name: { value: "Save" },
    properties: [],
    backendDOMNodeId: 21,
  };
  const rec = crossRealm(
    w.axNodeToCapture(button, 0, bounds, new Map([[21, "click"]])),
  );
  assert.equal(rec.interactable, true);
  assert.equal(rec.wired, undefined, "a button is a button, not a wired div");
});

test("only real handler attributes count as wiring", () => {
  const strings = [
    "onmouseenter",
    "x",
    "onload",
    "data-onclick",
    "ONMOUSEDOWN",
  ];
  assert.equal(w.hasPointerHandlerAttr([0, 1], strings), true);
  assert.equal(
    w.hasPointerHandlerAttr([4, 1], strings),
    true,
    "case-insensitive",
  );
  assert.equal(
    w.hasPointerHandlerAttr([2, 1], strings),
    false,
    "onload is not a pointer",
  );
  assert.equal(
    w.hasPointerHandlerAttr([3, 1], strings),
    false,
    "nor an attribute merely named so",
  );
  assert.equal(w.hasPointerHandlerAttr(undefined, strings), false);
});

// The host's reply budget was being spent as a work budget: 30 s of silence on the pipe tore the
// connection down, while handlers are allowed far longer by design (browser_download polls to
// 120 s). A slow page or a loaded machine therefore surfaced as "browser did not reply within
// 30000 ms (connection reset)" -- a transport failure reported for work that was going fine.
//
// The beat is what tells silence and slowness apart. Its two rules are that it only speaks to a
// host that asked (an older server would read an unknown frame type as the reply to the command
// it is waiting for) and that it NEVER speaks after the reply (the host has moved on, and a late
// beat would answer whatever command comes next).
test("a command that is still working beats, only when the host asked", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  // Loaded after the timers are mocked: the harness hands the worker the globals it has then.
  const worker = loadWorker();
  const session = worker.makeSession();
  session.port = makeFakePort();

  const beat = worker.startProgressBeat(session, {
    progress: true,
    id: "b-7",
    cmd: "download",
  });
  assert.notEqual(beat, null);
  t.mock.timers.tick(worker.PROGRESS_BEAT_MS * 3 + 1);
  const beats = session.port.posted.filter((f) => f.type === "progress");
  assert.equal(beats.length, 3);
  // Addressed like every other frame: the host correlates it to the command it is waiting on.
  assert.equal(beats[0].id, "b-7");
  assert.equal(beats[0].cmd, "download");
  assert.equal(typeof beats[0].elapsed_ms, "number");

  worker.stopProgressBeat(beat);
  t.mock.timers.tick(worker.PROGRESS_BEAT_MS * 5);
  assert.equal(
    session.port.posted.filter((f) => f.type === "progress").length,
    3,
    "not one beat after the command stopped",
  );

  // A host that did not ask is one that would not understand the answer.
  const quiet = worker.makeSession();
  quiet.port = makeFakePort();
  assert.equal(
    worker.startProgressBeat(quiet, { id: "b-8", cmd: "read" }),
    null,
  );
  t.mock.timers.tick(worker.PROGRESS_BEAT_MS * 4);
  assert.deepEqual(quiet.port.posted, []);
  // And stopping a beat that was never started is not a crash.
  worker.stopProgressBeat(null);
});

test("a command that fails still leaves no beat running behind it", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const worker = loadWorker();
  const session = worker.makeSession();
  session.port = makeFakePort();

  // An unknown command fails inside runCommand. The reply is built in a catch and sent after the
  // beat has been stopped -- sending it inside the try would leave a window in which the interval
  // can still fire, which is the one thing this must never do.
  await worker.handleCommand(session, {
    type: "command",
    id: "b-9",
    cmd: "no-such-command",
    progress: true,
  });
  assert.equal(session.port.posted.length, 1);
  assert.equal(session.port.lastPosted().type, "error");
  assert.equal(session.port.lastPosted().id, "b-9");
  t.mock.timers.tick(worker.PROGRESS_BEAT_MS * 6);
  assert.equal(
    session.port.posted.length,
    1,
    "the failure path clears the interval too",
  );
});

// From a CI failure at 200% zoom under a pinch: browser_scroll answered "settled, scrolled 0" and
// the page then moved 100px more, so the next step read a stale position and the scroll after it
// over-reported by exactly that 100.
//
// One mismatch produced both halves. The in-page rest detector resolved when the serialized offsets
// DIFFERED from the ones read before the wheel -- and the chain under the point changes composition
// as content moves, so a scroller entering or leaving it makes a different string without anything
// having moved. scrollDistance, which matches only the names present in both reads, correctly
// reported 0. So the wheel was declared at rest before it had moved anything.
test("rest means a scroller moved, not that the list looks different", () => {
  const before = [
    ["visual-viewport", 0, 0],
    ["BODY/DIV[0]#list", 0, 100],
    ["page", 0, 613],
  ];

  // Nothing moved: not rest, whatever else changed about the list.
  assert.equal(w.scrollMovedFn(before, before), false);

  // A scroller that was not under the point before is now, and one that was has gone. No offset
  // that both reads can see has changed -- which is precisely the case that used to read as rest.
  const shuffled = [
    ["visual-viewport", 0, 0],
    ["BODY/DIV[1]#other", 0, 4000],
    ["page", 0, 613],
  ];
  assert.equal(
    w.scrollMovedFn(before, shuffled),
    false,
    "a different chain is not a moved page",
  );
  // And scrollDistance agrees, which is the point: one rule, two callers.
  assert.deepEqual(crossRealm(w.scrollDistance(before, shuffled)), {
    x: 0,
    y: 0,
  });

  // Real movement, of any scroller in the chain, is rest.
  assert.equal(
    w.scrollMovedFn(before, [
      ["visual-viewport", 0, 0],
      ["BODY/DIV[0]#list", 0, 340],
      ["page", 0, 613],
    ]),
    true,
    "the inner scroller moved",
  );
  assert.equal(
    w.scrollMovedFn(before, [
      ["visual-viewport", 0, 0],
      ["BODY/DIV[0]#list", 0, 100],
      ["page", 0, 0],
    ]),
    true,
    "the page moved",
  );
  // The pinched viewport panning counts too: it is what the wheel spent.
  assert.equal(
    w.scrollMovedFn(before, [
      ["visual-viewport", 0, 100],
      ["BODY/DIV[0]#list", 0, 100],
      ["page", 0, 613],
    ]),
    true,
    "the visual viewport panned",
  );
});

// The watcher is a string built for the page, so what matters is that the page can run it and that
// it carries everything it calls. A missing prelude is a ReferenceError inside a listener, where
// nothing would report it -- the scroll would simply never settle.
test("the rest detector carries every function it calls", () => {
  const script = w.scrollEndScript(10, 20, [["page", 0, 0]]);
  for (const needed of ["scrollerPathFn", "scrollMovedFn"]) {
    assert.ok(
      script.includes("var " + needed + "="),
      needed + " must travel with the script",
    );
  }
  // Runnable in a realm that has none of the worker's scope: the page is exactly that.
  const run = new Function(
    "window",
    "document",
    "getComputedStyle",
    "addEventListener",
    "removeEventListener",
    "setTimeout",
    "return " + script,
  );
  const ends = [];
  const promise = run(
    { visualViewport: { offsetLeft: 0, offsetTop: 0 } },
    { elementFromPoint: () => null, scrollingElement: null },
    () => ({ overflowX: "visible", overflowY: "visible" }),
    (_type, fn) => ends.push(fn),
    () => {},
    (fn) => {
      // The page's own give-up timer. Called at once here so the promise settles.
      fn();
    },
  );
  assert.ok(promise instanceof Promise);
  assert.equal(ends.length, 1, "it listens for exactly one scrollend");
});

test("scrollDistance matches scrollers by name, and counts each once", () => {
  const before = [
    ["visual-viewport", 0, 0],
    ["scroller-2:DIV#list", 0, 100],
    ["page", 0, 500],
  ];
  // The page scroller moved 200; the inner one did not.
  assert.deepEqual(
    crossRealm(
      w.scrollDistance(before, [
        ["visual-viewport", 0, 0],
        ["scroller-2:DIV#list", 0, 100],
        ["page", 0, 700],
      ]),
    ),
    { x: 0, y: 200 },
  );
  // The chain under the point changed: the inner scroller is gone and another is in its place.
  // Only what can be matched counts; a stranger's offset is not somebody else's distance.
  assert.deepEqual(
    crossRealm(
      w.scrollDistance(before, [
        ["visual-viewport", 0, 0],
        ["scroller-2:DIV#other", 0, 4000],
        ["page", 0, 700],
      ]),
    ),
    { x: 0, y: 200 },
  );
  // A page whose root is its own scroller appears in the chain AND as the page scroller; counting
  // it twice would report double the distance the content actually moved.
  assert.deepEqual(
    crossRealm(
      w.scrollDistance(
        [
          ["visual-viewport", 0, 0],
          ["page", 0, 0],
        ],
        [
          ["visual-viewport", 0, 0],
          ["page", 0, 300],
        ],
      ),
    ),
    { x: 0, y: 300 },
  );
});

// The reply's own diagnosis. A scroll that moved nothing is either an edge already reached or a
// wheel that never landed on the scroller, and before `room` the reply said "scrolled 0" for both.
test("scrollRoom counts the travel left the way the wheel is pushing", () => {
  // [name, scrollTop, maximum scrollTop]
  const context = {
    hit: "DIV#region",
    scrollers: [
      ["scroller-0:DIV#region", 40, 600],
      ["page", 200, 1000],
    ],
  };
  // Downwards (positive delta) what is left is max - top, summed over the chain.
  assert.equal(w.scrollRoom(context, 180), 560 + 800);
  // Upwards it is what has already been scrolled past.
  assert.equal(w.scrollRoom(context, -180), 40 + 200);
  // At the bottom of everything, a downward wheel has nowhere to go -- and THAT is what makes
  // "scrolled 0" an answer rather than a fault.
  assert.equal(
    w.scrollRoom(
      { hit: null, scrollers: [["scroller-0:DIV#region", 600, 600]] },
      180,
    ),
    0,
  );
  // An overscrolled offset (a rubber-band, a stale read) must not report negative room and
  // cancel out another scroller's real travel.
  assert.equal(
    w.scrollRoom(
      {
        hit: null,
        scrollers: [
          ["scroller-0:DIV#over", 700, 600],
          ["page", 0, 300],
        ],
      },
      180,
    ),
    300,
  );
  // Nothing scrollable under the point at all.
  assert.equal(w.scrollRoom({ hit: "BODY", scrollers: [] }, 180), 0);
});

// scrollContextFn is serialized into the page, so it is tested against a DOM shaped like the one
// it meets there rather than against the worker's globals.
test("scrollContextFn names what the wheel lands on and the chain under it", () => {
  const make = (tag, id, overflow, scrollTop, scrollHeight, clientHeight) => ({
    tagName: tag,
    id,
    overflow,
    scrollTop,
    scrollHeight,
    clientHeight,
    scrollLeft: 0,
    scrollWidth: 0,
    clientWidth: 0,
    parentElement: null,
    getRootNode: () => null,
  });
  const region = make("DIV", "region", "auto", 40, 756, 142);
  const outer = make("DIV", "", "visible", 0, 100, 100);
  const body = make("BODY", "", "visible", 0, 100, 100);
  const page = make("HTML", "", "visible", 200, 2000, 800);
  region.parentElement = outer;
  outer.parentElement = body;
  body.parentElement = null;

  const sandbox = {
    window: { visualViewport: { offsetLeft: 0, offsetTop: 0 } },
    document: {
      elementFromPoint: () => region,
      scrollingElement: page,
    },
    getComputedStyle: (e) => ({ overflowX: e.overflow, overflowY: e.overflow }),
  };
  // Built exactly as the worker builds it for the page: the naming walk is a separate function,
  // and an injected function cannot call one that stayed behind in the worker. Using the SAME
  // constant the product uses is the point -- a prelude that stops being sent would fail here
  // with the ReferenceError the page would throw, rather than passing on a copy.
  const run = new Function(
    "window",
    "document",
    "getComputedStyle",
    `${w.SCROLLER_PATH_SOURCE}` +
      `return (${w.scrollContextFn.toString()})(10, 20);`,
  );
  const context = crossRealm(
    run(sandbox.window, sandbox.document, sandbox.getComputedStyle),
  );
  assert.equal(context.hit, "DIV#region");
  // The scrollable region under the point, and the page scroller, each once; the non-scrolling
  // ancestors in between are not scrollers and must not appear. The region is named by where it
  // sits in the document -- not by how far it was from the point, which is what used to rename it
  // mid-scroll and cost the reply its distance.
  assert.deepEqual(context.scrollers, [
    ["BODY/DIV[0]/DIV#region", 40, 756 - 142, 0, 0],
    ["page", 200, 2000 - 800, 0, 0],
  ]);
  // The wheel moved the content, so the point now lands on the region itself rather than on
  // something inside it. The chain is shorter by one -- and the region must still come back under
  // the name it had, or scrollDistance matches nothing and reports a scroll that happened as 0.
  const inner = make("SPAN", "", "visible", 0, 10, 10);
  inner.parentElement = region;
  const deeper = crossRealm(
    run(
      sandbox.window,
      { elementFromPoint: () => inner, scrollingElement: page },
      sandbox.getComputedStyle,
    ),
  );
  assert.equal(
    deeper.scrollers[0][0],
    context.scrollers[0][0],
    "the same container, whatever the point landed on",
  );
  // A point over nothing at all still reports the page, and says it hit nothing.
  const empty = crossRealm(
    run(
      sandbox.window,
      { elementFromPoint: () => null, scrollingElement: page },
      sandbox.getComputedStyle,
    ),
  );
  assert.equal(empty.hit, null);
  assert.deepEqual(empty.scrollers, [["page", 200, 1200, 0, 0]]);
});

// From the outside, everything in a shadow root is its host: a list scrolled there was reported as
// "scrolled 0", and a frame in one was not known to be a frame.
test("what the wheel meets in a shadow root is seen there", () => {
  const make = (tag, rest = {}) => ({
    tagName: tag,
    id: "",
    parentElement: null,
    firstElementChild: null,
    getRootNode: () => ({}),
    overflow: "visible",
    scrollTop: 0,
    scrollLeft: 0,
    scrollWidth: 100,
    clientWidth: 100,
    scrollHeight: 100,
    clientHeight: 100,
    ...rest,
  });
  const page = make("HTML", { scrollHeight: 2000 });
  const body = make("BODY", { parentElement: page });
  const outer = make("MY-APP", { parentElement: body });
  const inner = make("MY-LIST", { getRootNode: () => ({ host: outer }) });
  const beside = make("NAV");
  const list = make("DIV", {
    overflow: "auto",
    scrollHeight: 900,
    getRootNode: () => ({ host: inner, firstElementChild: beside }),
  });
  beside.nextElementSibling = list;
  outer.shadowRoot = { elementFromPoint: () => inner };
  inner.shadowRoot = { elementFromPoint: () => list };
  const look = (name) =>
    crossRealm(
      new Function(
        "window",
        "document",
        "getComputedStyle",
        `${w.SCROLLER_PATH_SOURCE}return (${w[name].toString()})(10, 20);`,
      )({}, { elementFromPoint: () => outer, scrollingElement: page }, (e) => ({
        overflowX: e.overflow,
        overflowY: e.overflow,
      })),
    );
  const seen = look("scrollContextFn");
  assert.equal(seen.hit, "MY-APP", "the page's own word for what is there");
  assert.equal(seen.frame, false);
  assert.deepEqual(
    seen.scrollers.map(([name, , room]) => [name, room]),
    [
      ["HTML/BODY[0]/MY-APP[0]/shadow/MY-LIST[0]/shadow/DIV[1]", 800],
      ["page", 1900],
    ],
  );
  // The reader before the wheel and the one after it call the list the same.
  list.scrollTop = 260;
  assert.deepEqual(look("scrollOffsetsFn"), [
    ["visual-viewport", 0, 0],
    [seen.scrollers[0][0], 0, 260],
    ["page", 0, 0],
  ]);
  // A frame there is one, and a root with nothing of its own at the point is its host.
  inner.shadowRoot = {
    elementFromPoint: () =>
      make("IFRAME", { getRootNode: () => ({ host: inner }) }),
  };
  assert.equal(look("scrollContextFn").frame, true);
  inner.shadowRoot = { elementFromPoint: () => inner };
  assert.equal(look("scrollContextFn").frame, false);
  outer.shadowRoot = { elementFromPoint: () => null };
  assert.deepEqual(
    look("scrollContextFn").scrollers.map(([name]) => name),
    ["page"],
  );
});

// A scroll aimed at a named element must land ON that element. Bringing it into view moves the
// page, and until this guard existed the box could be read while the page was still settling: the
// point stayed put in the viewport, the element slid out from under it, and the wheel scrolled
// whatever had moved into that spot while the reply named the element the caller asked for. On the
// macOS runner that was DIV#shadow-host, a different section of the page.
function scrollWorker(
  hitAnswers,
  scrollers = [["BODY/DIV[0]#scroll-region", 0, 600]],
  { whollyVisible = false, moving = null } = {},
) {
  const calls = [];
  const hits = hitAnswers.slice();
  const sendCommand = (_target, method, params) => {
    calls.push({ method, params });
    if (method === "DOM.getBoxModel") {
      return Promise.resolve({
        model: { content: [10, 20, 40, 20, 40, 60, 10, 60] },
      });
    }
    if (method === "DOM.resolveNode") {
      return Promise.resolve({ object: { objectId: "target-1" } });
    }
    if (method === "Runtime.callFunctionOn") {
      // The check that skips the scroll into view for an element already on screen. Most cases
      // here are about the scroll that check would skip, so it answers "not in view" unless the
      // case says otherwise.
      if (
        String(params.functionDeclaration).startsWith("function whollyInViewFn")
      ) {
        return Promise.resolve({ result: { value: whollyVisible } });
      }
      const answer = hits.shift();
      return Promise.resolve({ result: { value: answer } });
    }
    if (method === "Runtime.evaluate") {
      const expression = String(params.expression || "");
      // viewportState, which decides whether the element's centre is on screen. Tested before
      // the settle read because its expression mentions window.scrollX too.
      if (expression.includes("dpr:")) {
        return Promise.resolve({
          result: {
            value: {
              dpr: 1,
              sx: 0,
              sy: 0,
              href: "https://example.test/",
              iw: 1280,
              ih: 800,
              vs: 1,
              vl: 0,
              vt: 0,
            },
          },
        });
      }
      // settleScroll's offsets: the same answer twice means the page has stopped.
      if (expression.includes("window.scrollX")) {
        return Promise.resolve({ result: { value: [0, 0, 0, 0] } });
      }
      // armScrollEnd and every page-timed wait. Answering null is "no scrollend arrived",
      // which is what a scroll that moves nothing produces. Matched before the offset reads
      // because the scrollend script carries scrollOffsetsFn's source inside it.
      if (expression.includes("new Promise")) {
        return moving
          ? moving(expression)
          : Promise.resolve({ result: { value: null } });
      }
      // scrollOffsetsAndContextFn: the offsets before the wheel, what it lands on, and the travel
      // left under it.
      if (expression.includes("function scrollContextFn")) {
        return Promise.resolve({
          result: {
            value: {
              offsets: [
                ["visual-viewport", 0, 0],
                ["page", 0, 0],
              ],
              context: { hit: "DIV#scroll-region", scrollers },
            },
          },
        });
      }
      // scrollOffsetsFn: the offsets before and after the wheel.
      if (expression.includes("visual-viewport")) {
        return Promise.resolve({
          result: {
            value: [
              ["visual-viewport", 0, 0],
              ["page", 0, 0],
            ],
          },
        });
      }
      // The scrollend race, and the page-timed waits, resolve immediately as "nothing moved".
      return Promise.resolve({ result: { value: null } });
    }
    return Promise.resolve({});
  };
  const worker = loadWorker({
    "debugger.sendCommand": sendCommand,
    "tabs.get": () => Promise.resolve({ id: 1, url: "https://example.test/" }),
  });
  return { worker, calls };
}

// Reported twice by CI, on two platforms and two configurations: browser_scroll answered
// `scrolled 0, settled true` and the page then moved. At 25% zoom a request of 200 is 800 CSS px
// of travel and the scroll is animated, so nothing had happened yet when the reply was built. The
// reply called that rest -- on the reasoning that a wheel which moved nothing has nothing to come
// to rest, which is true at an edge and wrong when the wheel simply has not been acted on. The
// next call then read a position the page had already left.
//
// `room` is what tells the two apart, and it was already in the reply.
test("nothing moved with room left is waited out, not called rest", async () => {
  // Offsets never change and no scrollend arrives: the shape of a wheel whose scroll has not
  // begun. Room remains, so this is not an edge.
  const pending = scrollWorker(
    [{ hit: "DIV#scroll-region", target: "DIV#scroll-region", onTarget: true }],
    [["BODY/DIV[0]#scroll-region", 0, 600]],
  );
  const session = pending.worker.makeSession();
  holdAttached(session, 1);
  session.tabs.get(1).lastSnapshotEpoch = session.tabs.get(1).domEpoch;
  const reply = crossRealm(
    await pending.worker.handleScroll(session, 1, {
      backendNodeId: 7,
      direction: "down",
      amount: 180,
    }),
  );
  assert.equal(reply.ok, true);
  assert.equal(reply.room, 600, "the chain still had somewhere to go");
  assert.deepEqual(reply.scrolled, { x: 0, y: 0 });
  // It waited for the page before answering: the reads that did that are the evidence, because a
  // reply built straight from the first read is exactly what shipped.
  const offsetReads = pending.calls.filter(
    (call) =>
      call.method === "Runtime.evaluate" &&
      String(call.params.expression).includes("visual-viewport") &&
      !String(call.params.expression).includes("new Promise"),
  ).length;
  assert.ok(
    offsetReads > 2,
    `the reply was built without waiting for the page (${offsetReads} offset reads)`,
  );
});

// A macOS runner took 2.2 s over the animation of one wheel. The reply went out at 2 s: `settled`
// false and half a pixel short of where the page then stopped. The page's own listener was still
// waiting for the end, so the reply waits for it too.
test("a wheel's scroll still on its way is waited out for as long as the page listens", async () => {
  const offsetsAt = (y) => [
    ["visual-viewport", 0, 0],
    ["page", 0, y],
  ];
  const scroll = async (end) => {
    const slow = scrollWorker(
      [
        {
          hit: "DIV#scroll-region",
          target: "DIV#scroll-region",
          onTarget: true,
        },
      ],
      [["BODY/DIV[0]#scroll-region", 0, 600]],
      {
        moving: (expression) => {
          if (expression.includes("scrollend")) {
            return end();
          }
          // The wait that gives up first: the page has moved most of the way.
          const value = expression.includes("settled:false")
            ? { settled: false, offsets: offsetsAt(179) }
            : null;
          return Promise.resolve({ result: { value } });
        },
      },
    );
    const session = slow.worker.makeSession();
    holdAttached(session, 1);
    session.tabs.get(1).lastSnapshotEpoch = session.tabs.get(1).domEpoch;
    return crossRealm(
      await slow.worker.handleScroll(session, 1, {
        backendNodeId: 7,
        direction: "down",
        amount: 180,
      }),
    );
  };
  const laterWith = (value) => () =>
    new Promise((resolve) => {
      setTimeout(() => resolve({ result: { value } }), 40);
    });

  const arrived = await scroll(laterWith(offsetsAt(180)));
  assert.equal(arrived.settled, true, JSON.stringify(arrived));
  assert.deepEqual(arrived.scrolled, { x: 0, y: 180 });

  // One that never came to rest while the page listened is not called settled.
  const never = await scroll(laterWith(null));
  assert.equal(never.settled, false, JSON.stringify(never));
});

test("nothing moved with nowhere to go is answered at once", async () => {
  // At the bottom: top === max, so a downward wheel has no room. Nothing moving IS the answer
  // here, and waiting for it would only make every edge scroll slower.
  const atEdge = scrollWorker(
    [{ hit: "DIV#scroll-region", target: "DIV#scroll-region", onTarget: true }],
    [["BODY/DIV[0]#scroll-region", 600, 600]],
  );
  const session = atEdge.worker.makeSession();
  holdAttached(session, 1);
  session.tabs.get(1).lastSnapshotEpoch = session.tabs.get(1).domEpoch;
  const reply = crossRealm(
    await atEdge.worker.handleScroll(session, 1, {
      backendNodeId: 7,
      direction: "down",
      amount: 180,
    }),
  );
  assert.equal(reply.ok, true);
  assert.equal(reply.room, 0, "an edge already reached");
  assert.equal(reply.settled, true);
  assert.deepEqual(reply.scrolled, { x: 0, y: 0 });
  const offsetReads = atEdge.calls.filter(
    (call) =>
      call.method === "Runtime.evaluate" &&
      String(call.params.expression).includes("visual-viewport") &&
      !String(call.params.expression).includes("new Promise"),
  ).length;
  assert.ok(
    offsetReads <= 2,
    `an edge should not be waited out (${offsetReads} offset reads)`,
  );
});

test("a scroll whose point misses its element is refused, not aimed at a stranger", async () => {
  // Off target both times: the page is moving under the point, and no wheel should be sent.
  const missed = scrollWorker([
    { hit: "DIV#shadow-host", target: "DIV#scroll-region", onTarget: false },
    { hit: "DIV#shadow-host", target: "DIV#scroll-region", onTarget: false },
  ]);
  const session = missed.worker.makeSession();
  holdAttached(session, 1);
  // requireSnapshotTab: the ref must come from a snapshot of THIS tab, at the DOM the page is
  // still on.
  session.tabs.get(1).lastSnapshotEpoch = session.tabs.get(1).domEpoch;
  await assert.rejects(
    () =>
      missed.worker.handleScroll(session, 1, {
        backendNodeId: 7,
        direction: "down",
        amount: 180,
      }),
    // It names what it hit instead: without that, the reply said "scrolled 0" and the cause
    // was invisible.
    /aimed at DIV#scroll-region: the point on it \(\d+, \d+\) lands on DIV#shadow-host/,
  );
  assert.equal(
    missed.calls.some((c) => c.params && c.params.type === "mouseWheel"),
    false,
    "no wheel may be dispatched once the point is known to miss",
  );
  // Aimed twice: once, then again after the point is found to have slipped off.
  assert.equal(
    missed.calls.filter((c) => c.method === "DOM.scrollIntoViewIfNeeded")
      .length,
    2,
  );
});

test("a point that slips once is re-resolved and the scroll goes ahead", async () => {
  const recovered = scrollWorker([
    { hit: "DIV#shadow-host", target: "DIV#scroll-region", onTarget: false },
    { hit: "DIV#scroll-region", target: "DIV#scroll-region", onTarget: true },
  ]);
  const session = recovered.worker.makeSession();
  holdAttached(session, 1);
  // requireSnapshotTab: the ref must come from a snapshot of THIS tab, at the DOM the page is
  // still on.
  session.tabs.get(1).lastSnapshotEpoch = session.tabs.get(1).domEpoch;
  const reply = crossRealm(
    await recovered.worker.handleScroll(session, 1, {
      backendNodeId: 7,
      direction: "down",
      amount: 180,
    }),
  );
  assert.equal(reply.ok, true);
  assert.equal(
    recovered.calls.some((c) => c.params && c.params.type === "mouseWheel"),
    true,
    "the second point is on the element, so the wheel is sent",
  );
  // The box was taken again after the first point was found to have slipped: without that the
  // wheel would go to the same stale point a second time and miss in exactly the same way.
  assert.equal(
    recovered.calls.filter((c) => c.method === "DOM.scrollIntoViewIfNeeded")
      .length,
    2,
  );
  // And the wheel went to the re-read point, not the first one.
  const wheel = recovered.calls.find(
    (c) => c.params && c.params.type === "mouseWheel",
  );
  assert.equal(
    recovered.calls.filter(
      (c) =>
        c.method === "Runtime.callFunctionOn" &&
        !String(c.params.functionDeclaration).startsWith(
          "function whollyInViewFn",
        ),
    ).length,
    2,
    "the element is asked again after the box is re-read",
  );
  assert.ok(wheel.params.deltaY > 0, "a down scroll pushes the content down");
});

// Bringing an element into view moves the page and waits for it to settle -- a page-timed pause
// that was most of a click on an element already on screen. One wholly in view is acted on where
// it stands; one that is not is scrolled to first, as before.
test("an element wholly in view is acted on where it stands; one that is not is scrolled to first", async () => {
  const onTarget = {
    hit: "DIV#scroll-region",
    target: "DIV#scroll-region",
    onTarget: true,
  };
  const run = async (whollyVisible) => {
    const { worker, calls } = scrollWorker(
      [onTarget],
      [["BODY/DIV[0]#scroll-region", 0, 600]],
      { whollyVisible },
    );
    const session = worker.makeSession();
    holdAttached(session, 1);
    session.tabs.get(1).lastSnapshotEpoch = session.tabs.get(1).domEpoch;
    const reply = crossRealm(
      await worker.handleScroll(session, 1, {
        backendNodeId: 7,
        direction: "down",
        amount: 180,
      }),
    );
    assert.equal(reply.ok, true);
    return calls;
  };
  const visible = await run(true);
  assert.equal(
    visible.some((c) => c.method === "DOM.scrollIntoViewIfNeeded"),
    false,
    "an element already in view is not scrolled into view",
  );
  assert.equal(
    visible.some((c) => c.params && c.params.type === "mouseWheel"),
    true,
    "and the action still happens",
  );
  const hidden = await run(false);
  assert.equal(
    hidden.some((c) => c.method === "DOM.scrollIntoViewIfNeeded"),
    true,
    "an element not wholly in view is scrolled into view first",
  );
});

// document.elementFromPoint reports the HOST for a point inside a shadow tree, and Node.contains
// stops at the shadow boundary. A guard built on contains() alone therefore calls every element
// in a shadow root a miss -- including the fixture's own shadow button.
test("the hit test climbs out of a shadow tree instead of calling it a miss", () => {
  const host = { tagName: "DIV", id: "shadow-host", parentNode: null };
  const shadowRoot = { host, parentNode: null };
  const button = {
    tagName: "BUTTON",
    id: "shadow-button",
    parentNode: shadowRoot,
  };
  const elsewhere = { tagName: "DIV", id: "far-away", parentNode: null };

  const run = (target, hit) => {
    const call = new Function(
      "window",
      "document",
      "target",
      `return (${w.pointLandsOnFn.toString()}).call(target, 10, 20);`,
    );
    return crossRealm(
      call(
        { visualViewport: { offsetLeft: 0, offsetTop: 0 } },
        { elementFromPoint: () => hit },
        target,
      ),
    );
  };

  // The point is inside the shadow tree, so the page reports the host. The button is still what
  // the wheel will reach.
  const inShadow = run(button, host);
  assert.equal(inShadow.onTarget, true);
  assert.equal(inShadow.hit, "DIV#shadow-host");
  assert.equal(inShadow.target, "BUTTON#shadow-button");

  // The ordinary case: the point lands on the element itself.
  assert.equal(run(button, button).onTarget, true);

  // And a genuine miss is still a miss -- the climb must not make everything match.
  const missed = run(button, elsewhere);
  assert.equal(missed.onTarget, false);
  assert.equal(missed.hit, "DIV#far-away");

  // Nothing under the point at all.
  const nothing = run(button, null);
  assert.equal(nothing.onTarget, false);
  assert.equal(nothing.hit, null);
  assert.equal(nothing.target, "BUTTON#shadow-button");
});

// The per-step cursor update. The full overlay script reparses an SVG and rewrites three
// elements' styles; a 60-step drag ran that 60 times, and a drag has already come within the
// bridge's 30 s reply budget on a loaded runner.
test("the cursor nudge moves an existing cursor and admits when there is none", () => {
  const script = w.cursorNudgeScript(120, 80);
  // Only the two numbers are interpolated, and both arrive already rounded. The arrow's tip is at
  // (2,1) in its 24-unit viewBox, rendered at 24px, so the offsets are exactly -2 and -1.
  assert.ok(script.includes("118"), "x is offset to the arrow's tip");
  assert.ok(script.includes("79"), "y is offset to the arrow's tip");
  // The nudge and the full build MUST place the tip identically, or the cursor jumps by a couple
  // of pixels depending on which path happened to draw it -- and which one runs depends only on
  // whether the overlay already existed.
  const full = w.controlPresenceScript(120, 80);
  assert.ok(
    full.includes("118") && full.includes("79"),
    "the full overlay build uses the same tip offset as the nudge",
  );
  // A Trusted Types page (YouTube, Gmail, Chrome's error pages) refuses an innerHTML assignment and
  // throws, which left the cursor undrawn and put an exception the extension caused into the page's
  // console. The overlay is built node by node instead.
  assert.ok(
    !full.includes("innerHTML"),
    "the overlay must not use innerHTML; Trusted Types pages reject it",
  );
  // It must not rebuild anything: those are the costs it exists to avoid.
  for (const expensive of ["innerHTML", "cssText", "svg", "@keyframes"]) {
    assert.ok(
      !script.includes(expensive),
      `the nudge must not ${expensive}; that is the full overlay's job`,
    );
  }

  const run = (cursor) =>
    new Function("document", "window", `return ${script};`)(
      { getElementById: () => cursor },
      { visualViewport: { offsetLeft: 0, offsetTop: 0 } },
    );

  // Nothing to move: it says so, and the caller builds the overlay instead of assuming it moved.
  assert.equal(run(null), false);

  // A cursor that is there gets positioned, and the script confirms it.
  const cursor = { style: {} };
  assert.equal(run(cursor), true);
  assert.equal(cursor.style.transform, "translate(118px,79px)");

  // A non-finite point is coerced rather than injected as code.
  const nonsense = w.cursorNudgeScript(Number.NaN, Number.POSITIVE_INFINITY);
  assert.ok(nonsense.includes("-2"), "a NaN x becomes 0, then the tip offset");
  assert.ok(!/NaN|Infinity/.test(nonsense));
});

// A drag fires every step's commands before it awaits any of them. A rejection arriving while an
// earlier step is still being awaited has no handler attached yet, and V8 raises
// unhandledrejection at the next microtask checkpoint -- which in a service worker is something
// the runtime may tear the worker down over. The drag then stops answering and the bridge blames
// the transport: "browser did not reply within 30000 ms (connection reset)".
test("a drag that fails mid-path raises no unhandled rejection", async () => {
  const seen = [];
  const onUnhandled = (reason) => seen.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    let moves = 0;
    const sendCommand = (_target, method, params) => {
      if (
        method === "Input.dispatchMouseEvent" &&
        params.type === "mouseMoved"
      ) {
        moves += 1;
        // Everything after the second step fails, as a detach mid-drag would.
        if (moves > 2) {
          return Promise.reject(new Error("Detached while handling command."));
        }
      }
      if (method === "DOM.getBoxModel") {
        return Promise.resolve({
          model: { content: [10, 20, 40, 20, 40, 60, 10, 60] },
        });
      }
      if (method === "Runtime.evaluate") {
        const expression = String(params.expression || "");
        if (expression.includes("dpr:")) {
          return Promise.resolve({
            result: {
              value: {
                dpr: 1,
                sx: 0,
                sy: 0,
                href: "https://example.test/",
                iw: 1280,
                ih: 800,
                vs: 1,
                vl: 0,
                vt: 0,
              },
            },
          });
        }
        // The cursor nudge: report the overlay present so no rebuild is needed.
        if (expression.includes("getElementById")) {
          return Promise.resolve({ result: { value: true } });
        }
        return Promise.resolve({ result: { value: [0, 0, 0, 0] } });
      }
      return Promise.resolve({});
    };
    const worker = loadWorker({
      "debugger.sendCommand": sendCommand,
      "tabs.get": () =>
        Promise.resolve({ id: 1, url: "https://example.test/" }),
    });
    const session = worker.makeSession();
    holdAttached(session, 1);
    session.tabs.get(1).lastSnapshotEpoch = session.tabs.get(1).domEpoch;

    await assert.rejects(() =>
      worker.handleDrag(session, 1, {
        backendNodeId: 7,
        to_backendNodeId: 8,
        steps: 10,
      }),
    );

    // Let every microtask settle; an unhandled rejection would be reported by now.
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
    assert.deepEqual(
      seen.map((error) => String(error && error.message)),
      [],
      "a drag's in-flight commands must be handled the moment they are created",
    );
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

// Everything in a console entry is written by the PAGE. A message is text the site chose, and a
// request URL is a string the site chose; both arrive unbounded.
test("page text is bounded, flattened, and says when it was cut", () => {
  assert.equal(w.boundedText("  hello\n  world  ", 100), "hello world");
  assert.equal(w.boundedText(null, 100), "");
  assert.equal(w.boundedText(undefined, 100), "");
  // A message that was cut and one that happened to end there must not read the same.
  const long = w.boundedText("x".repeat(50), 10);
  assert.equal(long.length, 11);
  assert.ok(long.endsWith("\u2026"), "truncation is marked");
  assert.ok(!w.boundedText("x".repeat(10), 10).endsWith("\u2026"));
});

test("a ring drops the oldest and reports that it had to", () => {
  const ring = [];
  assert.equal(w.pushBounded(ring, 1, 3), 0);
  assert.equal(w.pushBounded(ring, 2, 3), 0);
  assert.equal(w.pushBounded(ring, 3, 3), 0);
  // Full: the next push costs the oldest entry, and says so.
  assert.equal(w.pushBounded(ring, 4, 3), 1);
  assert.deepEqual(crossRealm(ring), [2, 3, 4]);
});

// CDP hands console arguments as RemoteObjects. Rendering one as "[object Object]" throws away
// the only useful part -- an Error's class and message live in its description.
test("a console argument keeps the part worth reading", () => {
  assert.equal(w.consoleArgText({ type: "string", value: "hi" }), "hi");
  assert.equal(w.consoleArgText({ type: "number", value: 42 }), "42");
  assert.equal(
    w.consoleArgText({
      type: "object",
      className: "TypeError",
      description: "TypeError: x is not a function",
    }),
    "TypeError: x is not a function",
  );
  assert.equal(
    w.consoleArgText({ type: "number", unserializableValue: "NaN" }),
    "NaN",
  );
  assert.equal(w.consoleArgText({ type: "undefined" }), "[undefined]");
  assert.equal(w.consoleArgText(null), "");
  // A value that IS falsy is still a value, not an absent one.
  assert.equal(w.consoleArgText({ type: "boolean", value: false }), "false");
});

test("a stack trace reports its top frame, one-based, or nothing", () => {
  assert.equal(
    w.topFrameOf({
      callFrames: [
        { url: "https://x.test/a.js", lineNumber: 41 },
        { url: "https://x.test/b.js", lineNumber: 7 },
      ],
    }),
    "https://x.test/a.js:42",
  );
  // CDP counts lines from zero and humans do not.
  assert.equal(
    w.topFrameOf({
      callFrames: [{ url: "https://x.test/a.js", lineNumber: 0 }],
    }),
    "https://x.test/a.js:1",
  );
  assert.equal(w.topFrameOf({ callFrames: [] }), null);
  assert.equal(w.topFrameOf(null), null);
  assert.equal(w.topFrameOf({ callFrames: [{ lineNumber: 3 }] }), null);
});

function readerWorker() {
  const worker = loadWorker({
    "debugger.sendCommand": () => Promise.resolve({}),
    "tabs.get": () => Promise.resolve({ id: 1, url: "https://example.test/" }),
  });
  const session = worker.makeSession();
  holdAttached(session, 1);
  return { worker, session };
}

// An empty list has two very different meanings, and a reply that cannot tell them apart is worse
// than useless: "the page logged nothing" and "the errors scrolled off" lead somewhere different.
test("browser_console separates silence from lost history", async () => {
  const { worker, session } = readerWorker();
  for (let i = 0; i < 5; i += 1) {
    session.tabs.get(1).consoleEntries.push({
      level: "log",
      text: "m" + i,
      source: "console",
      at: null,
      from: [],
    });
  }
  session.tabs.get(1).consoleEntries.push({
    level: "error",
    text: "TypeError: x is not a function",
    source: "exception",
    at: "https://x.test/a.js:42",
    from: [],
  });
  session.tabs.get(1).consoleDropped = 7;

  const all = crossRealm(await worker.handleConsole(session, 1, {}));
  assert.equal(all.total, 6);
  assert.equal(all.entries.length, 6);
  assert.equal(all.omitted, 0);
  // The buffer had already thrown 7 away before this call; saying nothing about that would let a
  // model conclude the page was quiet.
  assert.equal(all.dropped, 7);

  // Newest last, and a limit takes the NEWEST, not the first ones recorded.
  const tail = crossRealm(await worker.handleConsole(session, 1, { limit: 2 }));
  assert.equal(tail.entries.length, 2);
  assert.equal(tail.entries[1].text, "TypeError: x is not a function");
  assert.equal(tail.omitted, 4);

  const errors = crossRealm(
    await worker.handleConsole(session, 1, { level: "error" }),
  );
  assert.equal(errors.entries.length, 1);
  assert.equal(errors.entries[0].source, "exception");

  // A level that is not a level is refused: answering with everything would silently answer a
  // different question.
  await assert.rejects(
    () => worker.handleConsole(session, 1, { level: "catastrophe" }),
    /level must be one of/,
  );

  const drained = crossRealm(
    await worker.handleConsole(session, 1, { clear: true }),
  );
  assert.equal(drained.cleared, true);
  assert.equal(session.tabs.get(1).consoleEntries.length, 0);
  assert.equal(session.tabs.get(1).consoleDropped, 0);
});

// The media element's own controls load dozens of data: icons. Logging them filled the ring and
// pushed out every request the page actually made -- the live suite saw a network log that was
// nothing but base64 SVG. They are still counted as activity, because network_idle must wait for
// them; they are only kept out of the log.
test("inline content is not a network request", () => {
  assert.equal(w.isInlineRequestUrl("data:image/svg+xml;base64,AAAA"), true);
  assert.equal(w.isInlineRequestUrl("blob:https://x.test/abc"), true);
  // Case is not a promise the page makes.
  assert.equal(w.isInlineRequestUrl("DATA:text/plain,hi"), true);
  assert.equal(w.isInlineRequestUrl("https://x.test/real.png"), false);
  assert.equal(w.isInlineRequestUrl("http://x.test/"), false);
  // A scheme that merely STARTS with the letters is a different scheme.
  assert.equal(w.isInlineRequestUrl("database://x.test/"), false);
  assert.equal(w.isInlineRequestUrl(""), false);
  assert.equal(w.isInlineRequestUrl(null), false);
  assert.equal(w.isInlineRequestUrl(undefined), false);
});

test("browser_network reports failures, and what is still in flight", async () => {
  const { worker, session } = readerWorker();
  session.tabs.get(1).networkEntries.push(
    {
      method: "GET",
      url: "https://x.test/ok",
      type: "Document",
      status: 200,
      mime_type: "text/html",
      failed: false,
      error: null,
      ms: 12,
    },
    {
      method: "POST",
      url: "https://x.test/save",
      type: "XHR",
      status: 500,
      mime_type: "application/json",
      failed: false,
      error: null,
      ms: 40,
    },
    {
      method: "GET",
      url: "https://x.test/gone",
      type: "Image",
      status: null,
      mime_type: null,
      failed: true,
      error: "net::ERR_NAME_NOT_RESOLVED",
      ms: 3,
    },
  );
  session.tabs.get(1).networkPending.set("req-9", {
    method: "GET",
    url: "https://x.test/slow",
    startedMs: Date.now(),
  });

  const all = crossRealm(await worker.handleNetwork(session, 1, {}));
  assert.equal(all.requests.length, 3);
  // A list of completed requests says nothing about the one still running; without this an empty
  // reply reads as "the page asked for nothing".
  assert.equal(all.in_flight, 1);

  // Both kinds of "went wrong": a transport failure with no status, and a status the server sent.
  const bad = crossRealm(
    await worker.handleNetwork(session, 1, { failed_only: true }),
  );
  assert.equal(bad.requests.length, 2);
  assert.deepEqual(
    bad.requests.map((r) => r.url),
    ["https://x.test/save", "https://x.test/gone"],
  );
  // A failed request has no status; reporting 0 would read as a server answering 0.
  assert.equal(bad.requests[1].status, null);
  assert.equal(bad.requests[1].error, "net::ERR_NAME_NOT_RESOLVED");

  const drained = crossRealm(
    await worker.handleNetwork(session, 1, { clear: true }),
  );
  assert.equal(drained.cleared, true);
  assert.equal(session.tabs.get(1).networkEntries.length, 0);
});

// Found on a Windows VM driving real sites: a label copied out of the snapshot did not select
// the option it named. Plenty of pages write &nbsp; between words for alignment, which puts
// U+00A0 in option.text while the snapshot renders an ordinary space, and a === comparison makes
// those two different strings.
test("an option label matches across the whitespace the page chose", () => {
  const options = [
    { value: "ny", text: "New York", label: "New York" },
    { value: "la", text: "Los\u00a0Angeles", label: "Los\u00a0Angeles" },
  ];
  const makeSelect = (multiple) => ({
    tagName: "SELECT",
    multiple,
    options,
    selectedIndex: -1,
    dispatchEvent() {},
  });

  // The function is built in THIS realm because it constructs Event, which the page has and the
  // worker's realm does not. Same source either way -- it is read off the shipped worker.
  class FakeEvent {
    constructor(type) {
      this.type = type;
    }
  }
  const select = new Function(
    "Event",
    `return (${w.selectOptionFn.toString()});`,
  )(FakeEvent);
  const pick = (mode, value, label, index, values) =>
    crossRealm(
      select.call(makeSelect(false), mode, value, label, index, values),
    );

  // The label as the snapshot shows it selects the option the page spells with a NBSP.
  const chosen = pick("label", undefined, "Los Angeles", undefined, undefined);
  assert.equal(chosen.ok, true, JSON.stringify(chosen));
  // An ordinary label still matches, and a label that names nothing still fails.
  assert.equal(pick("label", undefined, "New York").ok, true);
  assert.equal(pick("label", undefined, "Boston").ok, false);

  // Multi-select matches by the same rule, or the same label works singly and not in a list.
  const many = crossRealm(
    select.call(makeSelect(true), "values", undefined, undefined, undefined, [
      "Los Angeles",
    ]),
  );
  assert.equal(many.ok, true, JSON.stringify(many));
  assert.equal(many.selected.length, 1);
});

// Chrome takes a different set of values per permission type. Passing one it does not take came
// back as "Invalid invocation: Error at property 'setting': Value must be one of allow, block",
// which names neither the tool, the permission, nor what would have worked.
test("the per-permission setting table says what Chrome accepts", () => {
  const table = crossRealm(w.SETTINGS_BY_PERMISSION);
  // These three are on-or-off: there is no prompt to show, so "ask" is rejected by the API
  // rather than treated as a default.
  for (const type of ["javascript", "images", "popups"]) {
    assert.deepEqual(table[type], ["allow", "block"], type);
    assert.equal(table[type].includes("ask"), false, type + " cannot ask");
  }
  // Anything not listed falls back to the full set, which is what a prompt-capable permission
  // like geolocation needs.
  assert.equal(table.location, undefined);
  assert.equal(table.notifications, undefined);
});

// browser_media exists to drive these, and without a ref it cannot be aimed at one. A <video>
// whose controls the page draws itself is not focusable and carries no AX value, so it was shown
// to the model as scenery it could see and not touch.
test("media elements are interactable enough to earn a ref", () => {
  const roles = crossRealm([...w.INTERACTABLE_ROLES]);
  assert.ok(
    roles.includes("video"),
    "a video must be reachable by browser_media",
  );
  assert.ok(roles.includes("audio"), "and so must an audio element");
  // The set is still about things you act on, not scenery.
  for (const scenery of ["generic", "paragraph", "image", "main"]) {
    assert.equal(
      roles.includes(scenery),
      false,
      scenery + " is not interactable",
    );
  }
});

test("boundedMs and boundedCount refuse what they cannot honour", () => {
  assert.equal(w.boundedMs(undefined, 40, 5000, "dwell"), 40);
  assert.equal(w.boundedMs(0, 40, 5000, "dwell"), 0); // a given 0 is not the default
  assert.equal(w.boundedMs(250, 40, 5000, "dwell"), 250);
  assert.throws(() => w.boundedMs("soon", 40, 5000, "dwell"), /dwell/);
  assert.throws(() => w.boundedMs(-1, 40, 5000, "dwell"), /dwell/);
  assert.throws(() => w.boundedMs(5001, 40, 5000, "dwell"), /dwell/);
  assert.equal(w.boundedCount(undefined, 12, 2, 60, "steps"), 12);
  assert.equal(w.boundedCount(2, 12, 2, 60, "steps"), 2);
  assert.throws(() => w.boundedCount(1, 12, 2, 60, "steps"), /steps/);
  assert.throws(() => w.boundedCount(2.5, 12, 2, 60, "steps"), /steps/);
  assert.throws(() => w.boundedCount("lots", 12, 2, 60, "steps"), /steps/);
});

test("parseModifiers refuses an unknown modifier rather than dropping it", () => {
  // A dropped modifier turns ctrl+click into a plain click: a different action, reported
  // as the one that was asked for.
  assert.equal(w.parseModifiers(undefined), 0);
  assert.equal(w.parseModifiers(""), 0);
  const ctrl = w.parseModifiers("ctrl");
  const shift = w.parseModifiers("shift");
  assert.ok(ctrl > 0 && shift > 0);
  assert.equal(w.parseModifiers("ctrl+shift"), ctrl | shift);
  assert.equal(w.parseModifiers("CTRL + SHIFT"), ctrl | shift);
  assert.throws(() => w.parseModifiers("hyper"), /Unknown modifier/);
  assert.throws(() => w.parseModifiers("ctrl+hyper"), /Unknown modifier/);
});

test("ControlOrMeta is Command on macOS and Control anywhere else", () => {
  const [control, meta, shift] = [2, 4, 8];
  assert.equal(w.parseModifiers("ControlOrMeta", true), meta);
  assert.equal(w.parseModifiers("ControlOrMeta", false), control);
  assert.equal(w.parseModifiers("shift+controlormeta", true), meta | shift);
  // The keys that are named are the keys that are pressed.
  assert.equal(w.parseModifiers("Control", true), control);
  assert.equal(w.parseModifiers("Meta", false), meta);
  const selectAll = (isMac) => {
    const { def, modifiers } = w.parseChord("ControlOrMeta+A", isMac);
    return { modifiers, event: w.keyDownEvent(def, modifiers, isMac) };
  };
  assert.equal(selectAll(true).modifiers, meta);
  assert.deepEqual(crossRealm(selectAll(true).event.commands), ["selectAll"]);
  assert.equal(selectAll(false).modifiers, control);
  assert.equal(selectAll(false).event.commands, undefined);
  assert.throws(() => w.parseChord("ControlOrAlt+A", true), /Unknown modifier/);
});

test("scrollAmountPx refuses a non-positive or non-finite distance", () => {
  assert.ok(w.scrollAmountPx(undefined) > 0);
  assert.equal(w.scrollAmountPx(120), 120);
  assert.throws(() => w.scrollAmountPx(0), /positive/);
  assert.throws(() => w.scrollAmountPx(-40), /positive/);
  assert.throws(() => w.scrollAmountPx("lots"), /positive/);
  assert.throws(() => w.scrollAmountPx(Infinity), /positive/);
});

test("selectCallArgs requires exactly one selection criterion", () => {
  assert.throws(() => w.selectCallArgs({}), /needs one of/);
  assert.throws(
    () => w.selectCallArgs({ value: "", label: "" }),
    /needs one of/,
  );
  assert.throws(
    () => w.selectCallArgs({ value: "a", index: 2 }),
    /exactly one/,
  );
  assert.throws(
    () => w.selectCallArgs({ label: "a", values: ["b"] }),
    /exactly one/,
  );

  assert.deepEqual(crossRealm(w.selectCallArgs({ value: "a" })), [
    "value",
    "a",
    "",
    -1,
    [],
  ]);
  assert.deepEqual(crossRealm(w.selectCallArgs({ label: "L" })), [
    "label",
    "",
    "L",
    -1,
    [],
  ]);
  // index 0 is a real choice and must not be read as "absent".
  assert.deepEqual(crossRealm(w.selectCallArgs({ index: 0 })), [
    "index",
    "",
    "",
    0,
    [],
  ]);
  assert.deepEqual(crossRealm(w.selectCallArgs({ values: ["x", 2] })), [
    "values",
    "",
    "",
    -1,
    ["x", "2"],
  ]);
});

test("capFrameUrls reports truncation explicitly instead of just returning fewer frames", () => {
  // A caller that cannot tell a complete list from a capped one treats "these are the
  // frames" and "these are some of the frames" as the same answer.
  const cap = w.MAX_OMITTED_FRAMES;
  const many = [];
  for (let i = 0; i < cap + 5; i++) {
    many.push(`https://f${i}.example/`);
  }

  const capped = w.capFrameUrls(many, null);
  assert.equal(capped.frames.length, cap);
  assert.equal(capped.truncated, true);

  const few = w.capFrameUrls(
    ["https://a.example/", "https://b.example/"],
    null,
  );
  assert.equal(few.frames.length, 2);
  assert.equal(few.truncated, false);
});

test("capFrameUrls drops non-http, already-covered and duplicate frames", () => {
  const covered = new Set(["https://covered.example/"]);
  const out = w.capFrameUrls(
    [
      "https://covered.example/", // already captured
      "https://covered.example/#anchor", // same document, fragment only
      "about:blank", // not http(s)
      "data:text/html,x", // not http(s)
      "https://kept.example/",
      "https://kept.example/", // duplicate
    ],
    covered,
  );
  assert.deepEqual(crossRealm(out.frames), ["https://kept.example/"]);
  assert.equal(out.truncated, false);
});

test("frame tree walking counts and collects every nested frame", () => {
  const tree = {
    frame: { url: "https://root.example/" },
    childFrames: [
      {
        frame: { url: "https://a.example/" },
        childFrames: [{ frame: { url: "https://a1.example/" } }],
      },
      { frame: { url: "https://b.example/" } },
    ],
  };
  assert.equal(w.countFrames(tree), 4);
  assert.equal(w.countFrames(null), 0);

  const urls = []; // built here, so this one is already same-realm
  w.collectFrameUrls(tree, urls);
  assert.deepEqual(urls, [
    "https://root.example/",
    "https://a.example/",
    "https://a1.example/",
    "https://b.example/",
  ]);
});

test("sameProcessUrls resolves documentURL through the shared string table", () => {
  // DOMSnapshot stores documentURL as an INDEX into snapshot.strings, not as a string.
  const snapshot = {
    strings: ["https://one.example/page#frag", "https://two.example/"],
    documents: [
      { documentURL: 0 },
      { documentURL: 1 },
      { documentURL: 99 },
      {},
    ],
  };
  const urls = w.sameProcessUrls(snapshot);
  assert.ok(urls.has("https://one.example/page")); // fragment stripped
  assert.ok(urls.has("https://two.example/"));
  assert.equal(urls.size, 2); // out-of-range index and missing key contribute nothing
  assert.equal(w.sameProcessUrls(null).size, 0);
});

test("originsMatch compares origins, and falls back to equality only when unparseable", () => {
  assert.equal(
    w.originsMatch("https://x.example/a", "https://x.example/b"),
    true,
  );
  assert.equal(
    w.originsMatch("https://x.example/", "http://x.example/"),
    false,
  );
  assert.equal(
    w.originsMatch("https://x.example/", "https://y.example/"),
    false,
  );
  assert.equal(w.originsMatch("", "https://x.example/"), false);
  assert.equal(w.originsMatch(null, null), false);
  assert.equal(w.originsMatch("not-a-url", "not-a-url"), true);
  // Opaque origins serialize to the string "null" and must never match each other.
  assert.equal(w.originsMatch("file:///a", "file:///b"), false);
  assert.equal(w.originsMatch("data:text/html,a", "about:blank"), false);
});

test("defaultDialogAccept only auto-accepts dialogs with nothing to decide", () => {
  // alert and beforeunload have no meaningful "cancel"; confirm and prompt do, and
  // answering those on the user's behalf is a decision the extension must not make.
  assert.equal(w.defaultDialogAccept("alert"), true);
  assert.equal(w.defaultDialogAccept("beforeunload"), true);
  assert.equal(w.defaultDialogAccept("confirm"), false);
  assert.equal(w.defaultDialogAccept("prompt"), false);
});

// A CDP accessibility node, in the shape Chrome actually sends: role/name are wrapped
// values, and properties is a list of {name, value:{value}} rather than a plain object.
function axNode(role, name, properties, extra) {
  return {
    role: { value: role },
    name: { value: name },
    properties: properties.map(([n, v]) => ({ name: n, value: { value: v } })),
    ...(extra || {}),
  };
}

test("indexProps cannot have its prototype set by a property name", () => {
  // The keys are property names from the accessibility tree and the values are read back by
  // name. On a plain object literal, "__proto__" would set the map's prototype instead of
  // becoming a key, and a later lookup for a state the page never set would resolve through
  // an object the page chose.
  const evil = [
    { name: "__proto__", value: { value: { disabled: true } } },
    { name: "focusable", value: { value: true } },
  ];
  const props = indexPropsOf(evil);
  assert.equal(
    Object.getPrototypeOf(props),
    null,
    "props must have no prototype",
  );
  assert.equal(
    props.disabled,
    undefined,
    "a state the page never set must not resolve",
  );
  assert.equal(props.focusable, true);
});

function indexPropsOf(properties) {
  return w.indexProps(properties);
}

test("axNodeToCapture reports ARIA mixed as its own state, never as a boolean", () => {
  // "mixed" is a partially-checked control. Collapsing it to true or false states something
  // about the control that is not true.
  const mixed = w.axNodeToCapture(
    axNode("checkbox", "Select all", [["checked", "mixed"]]),
    0,
    new Map(),
  );
  assert.equal(mixed.mixed, true);
  assert.equal(
    "checked" in mixed,
    false,
    "mixed must not also claim a checked boolean",
  );

  const checked = w.axNodeToCapture(
    axNode("checkbox", "A", [["checked", true]]),
    0,
    new Map(),
  );
  assert.equal(checked.checked, true);
  assert.equal("mixed" in checked, false);

  const unchecked = w.axNodeToCapture(
    axNode("checkbox", "B", [["checked", false]]),
    0,
    new Map(),
  );
  assert.equal(unchecked.checked, false);

  // A control with no checked property must claim neither.
  const plain = w.axNodeToCapture(axNode("button", "Go", []), 0, new Map());
  assert.equal("checked" in plain, false);
  assert.equal("mixed" in plain, false);
});

test("axNodeToCapture flags a truncated value instead of silently shortening it", () => {
  const long = "x".repeat(w.AX_VALUE_MAX_CHARS + 25);
  const rec = w.axNodeToCapture(
    axNode("textbox", "Notes", [], { value: { value: long } }),
    0,
    new Map(),
  );
  assert.equal(rec.value.length, w.AX_VALUE_MAX_CHARS);
  assert.equal(rec.value_truncated, true);

  const short = w.axNodeToCapture(
    axNode("textbox", "Notes", [], { value: { value: "abc" } }),
    0,
    new Map(),
  );
  assert.equal(short.value, "abc");
  assert.equal("value_truncated" in short, false);
});

test("axNodeToCapture omits a state the page never reported", () => {
  // Absent and false are different facts. A fabricated false would tell the model the page
  // said something it did not.
  const rec = w.axNodeToCapture(
    axNode("button", "Go", [["focusable", true]]),
    3,
    new Map(),
  );
  for (const never of [
    "disabled",
    "readonly",
    "required",
    "busy",
    "selected",
    "pressed",
    "invalid",
    "expanded",
    "editable",
  ]) {
    assert.equal(
      never in rec,
      false,
      `${never} must be absent when unreported`,
    );
  }
  assert.equal(rec.depth, 3);
  assert.equal(rec.interactable, true);
  assert.equal(rec.visible, true);
});

test("axNodeToCapture applies the state table and drops ignored nodes", () => {
  const rec = w.axNodeToCapture(
    axNode("textbox", "Email", [
      ["disabled", true],
      ["required", true],
      ["invalid", "spelling"],
      ["selected", "true"],
      ["expanded", false],
      ["busy", false],
    ]),
    0,
    new Map(),
  );
  assert.equal(rec.disabled, true);
  assert.equal(rec.required, true);
  assert.equal(
    rec.invalid,
    true,
    "invalid carries a reason string, not just true",
  );
  assert.equal(rec.selected, true);
  assert.equal(
    rec.expanded,
    false,
    "a collapsed control is not the same as no state",
  );
  assert.equal("busy" in rec, false, "an explicit false must not set the flag");
  assert.equal(rec.editable, true, "textbox is editable by role");

  assert.equal(w.axNodeToCapture({ ignored: true }, 0, new Map()), null);
});

test("axNodeToCapture attaches geometry only for a real backend node id", () => {
  const bounds = { x: 1, y: 2, w: 3, h: 4 };
  const withId = w.axNodeToCapture(
    axNode("button", "Go", [], { backendDOMNodeId: 7 }),
    0,
    new Map([[7, bounds]]),
  );
  assert.equal(withId.backendNodeId, 7);
  assert.deepEqual(crossRealm(withId.bounds), bounds);

  // Known id, no bounds recorded: the id is still reported, bounds are simply absent.
  const noBounds = w.axNodeToCapture(
    axNode("button", "Go", [], { backendDOMNodeId: 9 }),
    0,
    new Map(),
  );
  assert.equal(noBounds.backendNodeId, 9);
  assert.equal("bounds" in noBounds, false);

  const noId = w.axNodeToCapture(axNode("button", "Go", []), 0, new Map());
  assert.equal("backendNodeId" in noId, false);
});

test("the command table cannot be reached through the prototype chain", async () => {
  // cmd arrives from the native-messaging relay, so the lookup must only ever find keys
  // that were deliberately put in the table. Written as an object literal instead of a Map,
  // every one of these names would resolve to an inherited value, pass the "known command?"
  // test, and then be invoked.
  for (const inherited of [
    "constructor",
    "toString",
    "valueOf",
    "hasOwnProperty",
    "__proto__",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toLocaleString",
  ]) {
    assert.equal(
      w.COMMAND_TABLE.get(inherited),
      undefined,
      `${inherited} must not resolve to a command`,
    );
    await assert.rejects(
      () => w.dispatchCommand(inherited, {}),
      /Unknown command/,
      `${inherited} must be refused`,
    );
  }
  await assert.rejects(
    () => w.dispatchCommand("nosuchcommand", {}),
    /Unknown command/,
  );
});

test("every command table entry declares a callable handler", () => {
  assert.ok(w.COMMAND_TABLE.size >= 40, "the table lost entries");
  for (const [name, entry] of w.COMMAND_TABLE) {
    assert.equal(typeof entry.fn, "function", `${name} has no handler`);
    assert.equal(typeof entry.tab, "boolean", `${name} does not declare tab`);
    assert.equal(typeof entry.args, "boolean", `${name} does not declare args`);
  }
});

test("small pure helpers behave at their edges", () => {
  assert.equal(
    w.stripFragment("https://x.example/a#b#c"),
    "https://x.example/a",
  );
  assert.equal(w.stripFragment("https://x.example/a"), "https://x.example/a");

  assert.equal(w.isEditableRole("textbox"), true);
  assert.equal(w.isEditableRole("searchbox"), true);
  assert.equal(w.isEditableRole("button"), false);

  assert.equal(w.axValue({ value: "v" }), "v");
  assert.equal(w.axValue({ value: 0 }), "0");
  assert.equal(w.axValue({ value: null }), "");
  assert.equal(w.axValue(undefined), "");

  const err = w.transientReadError("try again");
  assert.equal(err.transient, true);
  assert.equal(err.message, "try again");
});

test("printPageOptions maps only recognized fields and pins the safe defaults", () => {
  // An empty request prints with the fixed transfer mode and backgrounds on; nothing else leaks.
  assert.deepEqual(crossRealm(w.printPageOptions({})), {
    transferMode: "ReturnAsBase64",
    printBackground: true,
  });
  // print_background is on unless EXACTLY false (a missing/true/truthy value stays on).
  assert.equal(
    w.printPageOptions({ print_background: false }).printBackground,
    false,
  );
  assert.equal(
    w.printPageOptions({ print_background: true }).printBackground,
    true,
  );
  assert.equal(
    w.printPageOptions({ print_background: "no" }).printBackground,
    true,
  );
  // landscape is copied only when it is a real boolean.
  assert.equal(w.printPageOptions({ landscape: true }).landscape, true);
  assert.equal("landscape" in w.printPageOptions({ landscape: "yes" }), false);
});

test("printPageOptions enforces the scale and paper-size bounds", () => {
  assert.equal(w.printPageOptions({ scale: 1.5 }).scale, 1.5);
  assert.equal(w.printPageOptions({ scale: 0.1 }).scale, 0.1); // inclusive lower bound
  assert.equal(w.printPageOptions({ scale: 2 }).scale, 2); // inclusive upper bound
  assert.equal("scale" in w.printPageOptions({ scale: null }), false);
  for (const bad of [0.05, 2.5, "abc", NaN, Infinity]) {
    assert.throws(
      () => w.printPageOptions({ scale: bad }),
      /scale must be between 0.1 and 2/,
    );
  }
  // Paper dimensions must be a finite positive number of inches.
  const opts = w.printPageOptions({ paper_width: 8.5, paper_height: 11 });
  assert.equal(opts.paperWidth, 8.5);
  assert.equal(opts.paperHeight, 11);
  assert.equal(
    "paperWidth" in w.printPageOptions({ paper_width: null }),
    false,
  );
  for (const bad of [0, -1, "x", NaN]) {
    assert.throws(
      () => w.printPageOptions({ paper_width: bad }),
      /paper_width must be a positive number of inches/,
    );
  }
});

test("buildBoundsMap rounds each node's layout box and skips unusable entries", () => {
  const snapshot = {
    documents: [
      {
        nodes: { backendNodeId: [100, 200, 300] },
        layout: {
          nodeIndex: [0, 1, 2],
          bounds: [[1.4, 2.6, 3.5, 4.5], [10, 20, 30, 40], null],
        },
      },
      null, // a null document is skipped
      { nodes: { backendNodeId: [9] } }, // no layout -> skipped
    ],
  };
  const map = w.buildBoundsMap(snapshot);
  // 100 and 200 carve out; 300's bounds were null, so it is dropped, not defaulted to zeros.
  assert.equal(map.size, 2);
  assert.deepEqual(crossRealm(map.get(100)), {
    x: 1,
    y: 3,
    width: 4,
    height: 5,
  });
  assert.deepEqual(crossRealm(map.get(200)), {
    x: 10,
    y: 20,
    width: 30,
    height: 40,
  });
  assert.equal(map.get(300), undefined);
  // A missing/empty snapshot yields an empty map, never a throw.
  assert.equal(w.buildBoundsMap(null).size, 0);
  assert.equal(w.buildBoundsMap({}).size, 0);
});

test("buildBoundsMap drops a node whose backend id is undefined", () => {
  // nodeIndex points past the backendNodeId array: the entry has no stable id, so it must be
  // dropped rather than keyed on undefined.
  const snapshot = {
    documents: [
      {
        nodes: { backendNodeId: [42] },
        layout: {
          nodeIndex: [0, 7],
          bounds: [
            [0, 0, 1, 1],
            [5, 5, 5, 5],
          ],
        },
      },
    ],
  };
  const map = w.buildBoundsMap(snapshot);
  assert.equal(map.size, 1);
  assert.deepEqual(crossRealm(map.get(42)), {
    x: 0,
    y: 0,
    width: 1,
    height: 1,
  });
});

// A named node always survives axNodeToCapture (only unnamed structural filler is dropped), so a
// button with a name and an id makes every fixture node emit and isolates buildNodes' walk order.
function walkNode(id, name, childIds) {
  return axNode("button", name, [], { nodeId: id, childIds });
}

test("buildNodes walks the AX tree in pre-order with correct depth", () => {
  const axTree = {
    nodes: [
      walkNode("root", "R", ["a", "b"]),
      walkNode("a", "A", ["a1"]),
      walkNode("b", "B", []),
      walkNode("a1", "A1", []),
    ],
  };
  const { nodes, truncated } = w.buildNodes(axTree, new Map());
  // Depth-first, document order: the whole of a's subtree comes before sibling b.
  assert.deepEqual(crossRealm(nodes.map((n) => [n.name, n.depth])), [
    ["R", 0],
    ["A", 1],
    ["A1", 2],
    ["B", 1],
  ]);
  assert.equal(truncated, false);
});

test("buildNodes emits a shared descendant once and never loops", () => {
  // "shared" is a child of both x and y (a DAG); the seen-set must emit it once and the walk must
  // terminate. An empty tree and a missing tree yield an empty, non-truncated result.
  const axTree = {
    nodes: [
      walkNode("root", "R", ["x", "y"]),
      walkNode("x", "X", ["shared"]),
      walkNode("y", "Y", ["shared"]),
      walkNode("shared", "S", []),
    ],
  };
  const { nodes } = w.buildNodes(axTree, new Map());
  assert.equal(nodes.filter((n) => n.name === "S").length, 1);
  assert.deepEqual(crossRealm(nodes.map((n) => n.name)), ["R", "X", "S", "Y"]);
  assert.deepEqual(crossRealm(w.buildNodes({ nodes: [] }, new Map())), {
    nodes: [],
    truncated: false,
  });
  assert.deepEqual(crossRealm(w.buildNodes(null, new Map())), {
    nodes: [],
    truncated: false,
  });
});

test("buildNodes caps the emitted set at MAX_CAPTURE_NODES and reports truncation", () => {
  // A wide tree past the cap: the output stops at MAX_CAPTURE_NODES and truncated flags the drop,
  // so the caller never presents a partial outline as the whole page.
  const childIds = [];
  const nodesArr = [walkNode("root", "R", childIds)];
  for (let i = 0; i < w.MAX_CAPTURE_NODES + 200; i++) {
    const id = "c" + i;
    childIds.push(id);
    nodesArr.push(walkNode(id, "N" + i, []));
  }
  const { nodes, truncated } = w.buildNodes({ nodes: nodesArr }, new Map());
  assert.equal(nodes.length, w.MAX_CAPTURE_NODES);
  assert.equal(truncated, true);
});

// -- macOS editing commands ----------------------------------------------------
// On macOS a synthetic key event never passes through the operating system's key bindings, so
// Command+A reaches the page and selects nothing unless the keyDown names the command. These
// tests hold the chord -> command mapping to Chromium's macOS bindings, and keep it OFF the
// other platforms, where the renderer maps chords itself.

test("macEditingCommands names the macOS command for Command chords", () => {
  const meta = 4;
  const shift = 8;
  assert.deepEqual(crossRealm(w.macEditingCommands("KeyA", meta)), [
    "selectAll",
  ]);
  assert.deepEqual(crossRealm(w.macEditingCommands("KeyC", meta)), ["copy"]);
  assert.deepEqual(crossRealm(w.macEditingCommands("KeyV", meta)), ["paste"]);
  assert.deepEqual(crossRealm(w.macEditingCommands("KeyZ", meta)), ["undo"]);
  assert.deepEqual(crossRealm(w.macEditingCommands("KeyZ", meta | shift)), [
    "redo",
  ]);
  assert.deepEqual(crossRealm(w.macEditingCommands("Backspace", 0)), [
    "deleteBackward",
  ]);
});

test("macEditingCommands gives Control+A its macOS meaning, not Windows' select-all", () => {
  const control = 2;
  assert.deepEqual(crossRealm(w.macEditingCommands("KeyA", control)), [
    "moveToBeginningOfParagraph",
  ]);
});

test("macEditingCommands drops text-inserting commands and unbound chords", () => {
  const control = 2;
  // insertNewline: the key's own text inserts the newline
  assert.deepEqual(crossRealm(w.macEditingCommands("Enter", 0)), []);
  // ['insertNewlineIgnoringFieldEditor:', 'moveBackward:'] keeps only the second
  assert.deepEqual(crossRealm(w.macEditingCommands("KeyO", control)), [
    "moveBackward",
  ]);
  assert.deepEqual(crossRealm(w.macEditingCommands("KeyA", 0)), []);
  assert.deepEqual(crossRealm(w.macEditingCommands("KeyQ", 4)), []);
});

test("keyDownEvent carries editing commands on macOS only", () => {
  const def = { key: "a", code: "KeyA", keyCode: 65, text: "a" };
  const onMac = w.keyDownEvent(def, 4, true);
  assert.deepEqual(crossRealm(onMac.commands), ["selectAll"]);
  assert.equal(onMac.text, undefined); // a Command chord types nothing
  const offMac = w.keyDownEvent(def, 2, false);
  assert.equal(offMac.commands, undefined);
  assert.equal(offMac.modifiers, 2);
  assert.equal(offMac.code, "KeyA");
  const plain = w.keyDownEvent(def, 0, true);
  assert.equal(plain.commands, undefined);
  assert.equal(plain.text, "a");
});

test("MAC_EDITING_COMMANDS is Chromium's macOS table, entry for entry", () => {
  const table = w.MAC_EDITING_COMMANDS;
  // Prototype-less, like every other caller-indexed table in the worker
  assert.equal(Object.getPrototypeOf(table), null);
  assert.equal(Object.keys(table).length, 114);
  for (const [chord, binding] of Object.entries(table)) {
    const selectors = Array.isArray(binding) ? binding : [binding];
    for (const selector of selectors) {
      assert.match(selector, /^[a-z][A-Za-z]*:$/, `${chord} -> ${selector}`);
    }
  }
});

// -- capturing a tab Chrome is not drawing ----------------------------------
//
// Chrome answers Page.captureScreenshot only once the tab produces a compositor frame, and the
// tab this session works in is ordinarily not the one in front. A capture that waits on a frame
// that never comes used to run out the app's transport deadline, which reset the bridge and ended
// the session; these tests hold the shape of the fix: force frames when the tab is not on screen,
// bound every wait, and never leave a screencast running.

function captureHarness({ tab, window: windowInfo, capture }) {
  const calls = [];
  const overrides = {
    "tabs.get": async (tabId) => {
      calls.push({ method: "tabs.get", tabId });
      if (!tab) {
        throw new Error("no such tab");
      }
      return { id: tabId, ...tab };
    },
    "windows.get": async (windowId) => {
      calls.push({ method: "windows.get", windowId });
      if (!windowInfo) {
        throw new Error("no such window");
      }
      return { id: windowId, ...windowInfo };
    },
    "debugger.sendCommand": async (_target, method, params) => {
      calls.push({ method, params });
      if (method === "Page.captureScreenshot") {
        return capture();
      }
      return {};
    },
  };
  return { calls, worker: loadWorker(overrides) };
}

const methodsOf = (calls) => calls.map((call) => call.method);

test("raceDeadline reports the value when the command answers", async () => {
  const raced = await w.raceDeadline(Promise.resolve("answered"), 1000);
  // Field by field: the worker's own realm builds this object, and a literal out here is never
  // deep-equal to one of its objects.
  assert.equal(raced.value, "answered");
  assert.equal(raced.timedOut, undefined);
});

test("raceDeadline reports a timeout instead of waiting forever", async () => {
  const raced = await w.raceDeadline(new Promise(() => {}), 10);
  assert.equal(raced.timedOut, true);
  assert.equal(raced.value, undefined);
});

test("raceDeadline still fails when the command itself fails", async () => {
  await assert.rejects(
    () => w.raceDeadline(Promise.reject(new Error("detached")), 1000),
    /detached/,
  );
});

test("raceDeadline leaves no unhandled rejection behind an abandoned command", async () => {
  const rejections = [];
  const record = (reason) => rejections.push(reason);
  process.on("unhandledRejection", record);
  try {
    let fail = null;
    const abandoned = new Promise((_resolve, reject) => {
      fail = reject;
    });
    assert.equal((await w.raceDeadline(abandoned, 10)).timedOut, true);
    fail(new Error("the debugger detached after we gave up"));
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
  } finally {
    process.off("unhandledRejection", record);
  }
  assert.deepEqual(rejections, []);
});

test("a tab in front of a normal window counts as on screen", async () => {
  const { worker } = captureHarness({
    tab: { active: true, windowId: 7 },
    window: { state: "normal" },
    capture: () => ({ data: "png" }),
  });
  assert.equal(await worker.tabIsOnScreen(1), true);
});

test("a background tab, a minimized window, and a vanished tab are not on screen", async () => {
  const background = captureHarness({
    tab: { active: false, windowId: 7 },
    window: { state: "normal" },
    capture: () => ({ data: "png" }),
  });
  assert.equal(await background.worker.tabIsOnScreen(1), false);

  const minimized = captureHarness({
    tab: { active: true, windowId: 7 },
    window: { state: "minimized" },
    capture: () => ({ data: "png" }),
  });
  assert.equal(await minimized.worker.tabIsOnScreen(1), false);

  const gone = captureHarness({
    tab: null,
    window: null,
    capture: () => ({ data: "png" }),
  });
  assert.equal(await gone.worker.tabIsOnScreen(1), false);
});

test("a tab on screen is captured directly, with no screencast", async () => {
  const { calls, worker } = captureHarness({
    tab: { active: true, windowId: 7 },
    window: { state: "normal" },
    capture: () => ({ data: "on-screen" }),
  });
  const shot = await worker.captureScreenshotWithFrames(1, { format: "png" });
  assert.deepEqual(shot, { data: "on-screen" });
  assert.deepEqual(
    methodsOf(calls).filter((method) => method.startsWith("Page.")),
    ["Page.captureScreenshot"],
  );
});

test("a tab that is not on screen is captured with frames forced, and the cast is stopped", async () => {
  const { calls, worker } = captureHarness({
    tab: { active: false, windowId: 7 },
    window: { state: "normal" },
    capture: () => ({ data: "forced" }),
  });
  const shot = await worker.captureScreenshotWithFrames(1, { format: "png" });
  assert.deepEqual(shot, { data: "forced" });
  assert.deepEqual(
    methodsOf(calls).filter((method) => method.startsWith("Page.")),
    ["Page.startScreencast", "Page.captureScreenshot", "Page.stopScreencast"],
  );
  const cast = calls.find((call) => call.method === "Page.startScreencast");
  // One pixel: nothing reads these frames, they exist only to make Chrome composite the tab.
  assert.equal(cast.params.maxWidth, 1);
  assert.equal(cast.params.maxHeight, 1);
  // Same realm on both sides: the worker runs in its own vm context, and an object from it
  // never deep-equals a literal built out here.
  assert.deepEqual(cast.params, worker.FRAME_FORCING_SCREENCAST);
});

test("a window behind another gets its frames forced from the start", async () => {
  const { calls, worker } = captureHarness({
    tab: { active: true, windowId: 7 },
    window: { state: "normal", focused: false },
    capture: () => ({ data: "forced" }),
  });
  await worker.captureScreenshotWithFrames(1, { format: "png" });
  assert.deepEqual(
    methodsOf(calls).filter((method) => method.startsWith("Page.")),
    ["Page.startScreencast", "Page.captureScreenshot", "Page.stopScreencast"],
  );
});

test("a capture is asked for again while Chrome has no GPU process, and only then", async () => {
  // What Chrome says until the process has started again, @p times over.
  const capturing = async (times, message = "Unable to capture screenshot") => {
    let left = times;
    const { calls, worker } = captureHarness({
      tab: { active: false, windowId: 7 },
      window: { state: "normal" },
      capture: () => {
        left -= 1;
        if (left >= 0) {
          throw new Error(message);
        }
        return { data: "drawn" };
      },
    });
    const shot = await worker
      .captureScreenshotWithFrames(1, { format: "png" })
      .catch((error) => error);
    const asked = methodsOf(calls).filter(
      (method) => method === "Page.captureScreenshot",
    ).length;
    return [shot.data || shot.message, asked];
  };
  const [back, other, never] = await Promise.all([
    capturing(3),
    capturing(1, "Not attached to an active page"),
    capturing(Infinity),
  ]);
  assert.deepEqual(back, ["drawn", 4]);
  assert.deepEqual(other, ["Not attached to an active page", 1]);
  assert.equal(never[0], "Unable to capture screenshot");
});

test("a capture that fails is not left with a screencast running", async () => {
  const { calls, worker } = captureHarness({
    tab: { active: false, windowId: 7 },
    window: { state: "normal" },
    capture: () => {
      throw new Error("Session is not attached to the target");
    },
  });
  await assert.rejects(
    () => worker.captureScreenshotWithFrames(1, { format: "png" }),
    /not attached/,
  );
  assert.equal(
    methodsOf(calls).includes("Page.stopScreencast"),
    true,
    "the cast must be stopped even when the capture fails",
  );
});

// -- the bytes of an upload, in pieces --------------------------------------
//
// A file crosses the bridge in pieces because Chrome carries at most 1 MiB in
// one message from a host. These hold the part that decides whether the page
// gets the user's file or a corrupted imitation of it: pieces reassemble in
// order whatever order they arrive in, a missing piece is reported rather than
// papered over, and nothing unbounded is ever held here.

const base64Of = (text) => Buffer.from(text, "utf8").toString("base64");

test("pieces reassemble in order, whatever order they arrive in", async () => {
  const w2 = loadWorker();
  const uploadSession = w2.makeSession();
  const whole = base64Of("the whole file, in three parts");
  const pieces = [whole.slice(0, 10), whole.slice(10, 22), whole.slice(22)];
  // Deliberately out of order: the sequence number decides, not arrival.
  for (const seq of [2, 0, 1]) {
    await w2.handleUploadChunk(uploadSession, {
      upload_id: "u-1",
      seq,
      total: 3,
      data: pieces[seq],
    });
  }
  assert.equal(w2.assembleUpload(uploadSession, "u-1"), whole);
});

test("a missing piece assembles to nothing rather than a hole", async () => {
  const w2 = loadWorker();
  const uploadSession = w2.makeSession();
  await w2.handleUploadChunk(uploadSession, {
    upload_id: "u-2",
    seq: 0,
    total: 2,
    data: base64Of("first"),
  });
  assert.equal(w2.assembleUpload(uploadSession, "u-2"), null);
  assert.equal(w2.assembleUpload(uploadSession, "never-sent"), null);
});

test("an upload's pieces must agree on how many there are", async () => {
  const w2 = loadWorker();
  const uploadSession = w2.makeSession();
  await w2.handleUploadChunk(uploadSession, {
    upload_id: "u-3",
    seq: 0,
    total: 2,
    data: "AA",
  });
  await assert.rejects(
    () =>
      w2.handleUploadChunk(uploadSession, {
        upload_id: "u-3",
        seq: 1,
        total: 5,
        data: "BB",
      }),
    /disagree/,
  );
});

test("an out-of-range or unnamed piece is refused", async () => {
  const w2 = loadWorker();
  const uploadSession = w2.makeSession();
  await assert.rejects(
    () =>
      w2.handleUploadChunk(uploadSession, {
        upload_id: "",
        seq: 0,
        total: 1,
        data: "AA",
      }),
    /upload_id/,
  );
  await assert.rejects(
    () =>
      w2.handleUploadChunk(uploadSession, {
        upload_id: "u-4",
        seq: 3,
        total: 2,
        data: "AA",
      }),
    /out of range/,
  );
  await assert.rejects(
    () =>
      w2.handleUploadChunk(uploadSession, {
        upload_id: "u-4",
        seq: 0,
        total: w2.MAX_UPLOAD_CHUNKS + 1,
        data: "AA",
      }),
    /too many pieces/,
  );
});

test("the worker holds only so many uploads at once", async () => {
  const w2 = loadWorker();
  const uploadSession = w2.makeSession();
  for (let i = 0; i < w2.MAX_UPLOADS_IN_FLIGHT; i += 1) {
    await w2.handleUploadChunk(uploadSession, {
      upload_id: `u-${i}`,
      seq: 0,
      total: 1,
      data: "AA",
    });
  }
  await assert.rejects(
    () =>
      w2.handleUploadChunk(uploadSession, {
        upload_id: "one-too-many",
        seq: 0,
        total: 1,
        data: "AA",
      }),
    /in flight/,
  );
});

test("ending the session drops every buffered piece", async () => {
  const w2 = loadWorker();
  const uploadSession = w2.makeSession();
  await w2.handleUploadChunk(uploadSession, {
    upload_id: "u-5",
    seq: 0,
    total: 1,
    data: base64Of("bytes of a file the next session must never see"),
  });
  assert.notEqual(w2.assembleUpload(uploadSession, "u-5"), null);
  w2.clearUploads(uploadSession);
  assert.equal(w2.assembleUpload(uploadSession, "u-5"), null);
});

// That teardown actually calls clearUploads() was asserted here by slicing the text of
// detachAll and looking for the call. test_browser_extension_session.mjs now drives both ways
// an attachment can end and checks the buffer is empty afterwards, which is the same guarantee
// established by observation rather than by reading the source -- and it covers the browser
// detaching for us, which the text search never did.

// -- finding the file input behind the control a person clicks ---------------
//
// The input a page shows is almost never the one it uses: the real <input type=file> is hidden
// and a button, label, or menu item stands in front of it. resolveFileInputFrom runs IN the page
// (its source is inlined into the upload call), so these tests build the shapes the web actually
// uses out of plain objects and hold the search to them -- including the one case it must refuse
// rather than guess.

// A DOM small enough to read and real enough to resolve against: parentElement chains,
// querySelector(All) scoped to a subtree, closest by tag, and a label's `control`.
function el(tag, props = {}, children = []) {
  const node = {
    tagName: tag.toUpperCase(),
    children,
    parentElement: null,
    ...props,
  };
  const descendants = () => {
    const out = [];
    const walk = (n) => {
      for (const child of n.children || []) {
        out.push(child);
        walk(child);
      }
    };
    walk(node);
    return out;
  };
  const isFile = (n) =>
    n.tagName === "INPUT" && (n.type || "").toLowerCase() === "file";
  node.querySelector = (selector) =>
    selector === 'input[type="file"]'
      ? descendants().find(isFile) || null
      : null;
  node.querySelectorAll = (selector) =>
    selector === 'input[type="file"]' ? descendants().filter(isFile) : [];
  node.closest = (tagName) => {
    let scope = node;
    while (scope) {
      if (scope.tagName === tagName.toUpperCase()) {
        return scope;
      }
      scope = scope.parentElement;
    }
    return null;
  };
  for (const child of children) {
    child.parentElement = node;
  }
  return node;
}

const fileInput = (props = {}) => el("input", { type: "file", ...props });

test("a ref naming the file input itself resolves to it", () => {
  const input = fileInput();
  assert.equal(w.resolveFileInputFrom(input).input, input);
});

test("a label resolves to the input it controls, by property or by htmlFor", () => {
  const input = fileInput();
  assert.equal(
    w.resolveFileInputFrom(el("label", { control: input })).input,
    input,
  );

  // The other half of the same pattern: a label with `for` and the input elsewhere.
  const byId = fileInput({ id: "pick" });
  const label = el("label", {
    htmlFor: "pick",
    ownerDocument: { getElementById: (id) => (id === "pick" ? byId : null) },
  });
  assert.equal(w.resolveFileInputFrom(label).input, byId);
});

test("a button wrapping a hidden input resolves to the input", () => {
  const input = fileInput({ hidden: true });
  const button = el("button", {}, [el("span", {}, []), input]);
  assert.equal(w.resolveFileInputFrom(button).input, input);
});

test("a menu item beside a hidden input resolves through their container", () => {
  // The social preview form, in miniature: the input is a sibling of the menu, not inside it.
  const input = fileInput({ id: "repo-image-file-input" });
  const item = el("span", {}, []);
  el("form", {}, [input, el("details", {}, [el("menu", {}, [item])])]);
  assert.equal(w.resolveFileInputFrom(item).input, input);
});

test("several file inputs in scope is refused, never guessed", () => {
  const first = fileInput({ id: "a" });
  const second = fileInput({ id: "b" });
  const item = el("span", {}, []);
  el("form", {}, [first, second, el("div", {}, [item])]);
  const found = w.resolveFileInputFrom(item);
  assert.equal(found.input, undefined);
  assert.match(found.error, /several file inputs/);
});

test("a control that opens nothing says so, and nothing says no element", () => {
  const lonely = el("button", {}, []);
  el("div", {}, [lonely]);
  assert.match(w.resolveFileInputFrom(lonely).error, /does not open one/);
  assert.match(w.resolveFileInputFrom(null).error, /no element/);
});

// -- naming a file input the page hides --------------------------------------

test("hidden file inputs are collected, named, and flagged", async () => {
  const nodes = [
    { backendNodeId: 11, role: "button", name: "Upload an image" },
  ];
  const attrs = {
    7: ["type", "file", "id", "repo-image-file-input", "multiple", ""],
    9: ["type", "file", "aria-label", "Attach receipts", "accept", "image/*"],
  };
  const worker = loadWorker({
    "debugger.sendCommand": async (_target, method, params) => {
      if (method === "DOM.getDocument") {
        return { root: { nodeId: 1 } };
      }
      if (method === "DOM.querySelectorAll") {
        assert.equal(params.selector, 'input[type="file"]');
        return { nodeIds: [7, 9] };
      }
      if (method === "DOM.describeNode") {
        return {
          node: {
            backendNodeId: params.nodeId,
            nodeName: "INPUT",
            attributes: attrs[params.nodeId],
          },
        };
      }
      return {};
    },
  });
  const collected = await worker.collectFileInputs(1, nodes);
  assert.equal(collected.truncated, false);
  assert.equal(collected.nodes.length, 2);
  const [first, second] = collected.nodes;
  // Named by what the page gives: id when there is nothing better, aria-label when there is.
  assert.equal(first.name, "repo-image-file-input");
  assert.equal(first.role, "filechooser");
  assert.equal(first.hidden_input, true);
  assert.equal(first.multiple, true);
  assert.equal(second.name, "Attach receipts");
  assert.equal(second.accepts, "image/*");
  assert.equal(second.multiple, false);
});

test("an input the accessibility pass already named is not named twice", async () => {
  const worker = loadWorker({
    "debugger.sendCommand": async (_target, method) => {
      if (method === "DOM.getDocument") {
        return { root: { nodeId: 1 } };
      }
      if (method === "DOM.querySelectorAll") {
        return { nodeIds: [42] };
      }
      if (method === "DOM.describeNode") {
        return {
          node: {
            backendNodeId: 42,
            nodeName: "INPUT",
            attributes: ["type", "file"],
          },
        };
      }
      return {};
    },
  });
  // 42 is already in the capture: the page shows this one, and the pass that saw it knows its
  // label and its box. A second entry would be the same control under two refs.
  const collected = await worker.collectFileInputs(1, [
    { backendNodeId: 42, role: "button", name: "Choose file" },
  ]);
  assert.deepEqual(crossRealm(collected.nodes), []);
});

test("a page full of file inputs is capped, and says it was", async () => {
  const many = Array.from(
    { length: w.MAX_FILE_INPUT_NODES + 5 },
    (_, i) => i + 1,
  );
  const worker = loadWorker({
    "debugger.sendCommand": async (_target, method, params) => {
      if (method === "DOM.getDocument") {
        return { root: { nodeId: 1 } };
      }
      if (method === "DOM.querySelectorAll") {
        return { nodeIds: many };
      }
      if (method === "DOM.describeNode") {
        return {
          node: {
            backendNodeId: params.nodeId,
            nodeName: "INPUT",
            attributes: ["type", "file"],
          },
        };
      }
      return {};
    },
  });
  const collected = await worker.collectFileInputs(1, []);
  assert.equal(collected.nodes.length, w.MAX_FILE_INPUT_NODES);
  assert.equal(collected.truncated, true);
});

test("a page that exposes no document fails the scan instead of reporting none", async () => {
  const worker = loadWorker({
    "debugger.sendCommand": async () => ({}),
  });
  await assert.rejects(
    () => worker.collectFileInputs(1, []),
    /no document node/,
  );
});

// -- lean observations: positions and paged, scoped reads -------------------------------------

test("only records whose place is known, wholly outside the visible rect, are marked off-screen", () => {
  const worker = loadWorker();
  const main = worker.placedBackends({
    documents: [
      { nodes: { backendNodeId: [1, 2, 3, 4] } },
      { nodes: { backendNodeId: [9] } },
    ],
  });
  assert.deepEqual([...main.keys()].sort(), [1, 2, 3, 4]);
  assert.equal(worker.placedBackends(null).size, 0);
  const rect = worker.visibleRect({
    scrollX: 0,
    scrollY: 1000,
    offsetX: 0,
    offsetY: 0,
    width: 1280,
    height: 720,
    scale: 1,
  });
  const box = (y) => ({ x: 10, y, width: 100, height: 20 });
  const nodes = [
    { backendNodeId: 1, bounds: box(1100) }, // on screen
    { backendNodeId: 2, bounds: box(100) }, // above
    { backendNodeId: 3, bounds: box(5000) }, // below
    { backendNodeId: 4, bounds: box(990) }, // straddles the top edge
    { backendNodeId: 9, bounds: box(5000) }, // a subframe's: its own coordinates
    { backendNodeId: 1 }, // no box
  ];
  worker.markOffscreen(nodes, main, rect);
  assert.deepEqual(
    nodes.map((n) => n.offscreen === true),
    [false, true, true, false, false, false],
  );
});

test("a pinch narrows the visible rect to the part of the page magnified", () => {
  const worker = loadWorker();
  const rect = crossRealm(
    worker.visibleRect({
      scrollX: 100,
      scrollY: 200,
      offsetX: 50,
      offsetY: 25,
      width: 1000,
      height: 800,
      scale: 2,
    }),
  );
  assert.deepEqual(rect, { x: 150, y: 225, width: 500, height: 400 });
});

test("a read's scope and window come from its arguments, bounded", () => {
  const worker = loadWorker();
  assert.equal(worker.readScope({ backendNodeId: 5 }), "ref");
  assert.equal(worker.readScope({ selector: "#a" }), "selector");
  assert.equal(worker.readScope({ selector: "  " }), "page");
  assert.equal(worker.readScope({ mode: "main" }), "main");
  assert.equal(worker.readScope({}), "page");
  assert.deepEqual(crossRealm(worker.readWindow({})), {
    offset: 0,
    maxChars: worker.DEFAULT_READ_CHARS,
  });
  assert.deepEqual(
    crossRealm(worker.readWindow({ offset: 40, max_chars: 10 ** 9 })),
    { offset: 40, maxChars: 200000 },
  );
  assert.deepEqual(
    crossRealm(worker.readWindow({ offset: -3, max_chars: 0 })),
    {
      offset: 0,
      maxChars: worker.DEFAULT_READ_CHARS,
    },
  );
});

// The page function, rebuilt from its source in this realm -- exactly how it reaches a page -- and
// run against a small fake document.
function fakeElement(innerText, outerHTML) {
  return { innerText, outerHTML };
}
function runPageRead(worker, document, thisArg, args) {
  const fn = new Function(`return (${worker.pageReadFn.toString()});`)();
  const saved = globalThis.document;
  globalThis.document = document;
  try {
    return fn.apply(thisArg, args);
  } finally {
    globalThis.document = saved;
  }
}

test("a page's markup is read without the password it keeps a copy of", () => {
  const field = (value) => ({
    outerHTML: `<input type="password" value="${value}">`,
    cloneNode: () => {
      const copy = field(value);
      copy.setAttribute = (name, given) => {
        assert.equal(name, "value");
        copy.outerHTML = field(given).outerHTML;
      };
      return copy;
    },
  });
  const TYPED = "input[type=password][value]";
  const holding = (markup, fields) => ({
    ...fakeElement("", markup),
    nodeType: 1,
    matches: () => false,
    querySelectorAll: (selector) => (selector === TYPED ? fields : []),
  });
  const secret = field("hunter2");
  const page = holding(`<html>${secret.outerHTML}<p>hunter</p></html>`, [
    secret,
  ]);
  // A form in a shadow root, which nothing that asks the document finds.
  const shadowed = field("opensesame");
  const form = holding(`<form>${shadowed.outerHTML}</form>`, [shadowed]);
  const document = {
    body: fakeElement("", ""),
    documentElement: page,
    getElementById: () => null,
    querySelectorAll: page.querySelectorAll,
  };
  const read = (scope, element) =>
    runPageRead(loadWorker(), document, element, [
      "html",
      scope,
      "",
      0,
      1000,
      [],
    ]).content;
  assert.equal(
    read("page", null),
    '<html><input type="password" value="(withheld)"><p>hunter</p></html>',
  );
  const withheld = '<input type="password" value="(withheld)">';
  assert.equal(read("ref", form), `<form>${withheld}</form>`);
  // The field itself.
  const alone = Object.assign(shadowed, {
    nodeType: 1,
    matches: (selector) => selector === TYPED,
    querySelectorAll: () => [],
  });
  assert.equal(read("ref", alone), withheld);
});

test("the page read returns the window asked for and the whole text's length", () => {
  const worker = loadWorker();
  const overlay = { parentNode: null };
  const body = fakeElement("abcdefghijklmnopqrstuvwxyz", "<body>...</body>");
  const article = fakeElement(
    "the article text",
    "<article>the article text</article>",
  );
  const short = fakeElement("nav", "<nav>nav</nav>");
  const removed = [];
  overlay.parentNode = {
    removeChild: (node) => removed.push(node),
    insertBefore: (node) => removed.splice(removed.indexOf(node), 1),
  };
  const document = {
    body,
    documentElement: fakeElement("", "<html>whole</html>"),
    getElementById: (id) => (id === "presence" ? overlay : null),
    querySelector: (selector) => (selector === "#story" ? article : null),
    querySelectorAll: (selector) =>
      selector.startsWith("input") ? [] : [short, article],
  };
  const page = runPageRead(worker, document, null, [
    "text",
    "page",
    "",
    5,
    4,
    ["presence"],
  ]);
  assert.deepEqual(page, { total: 26, content: "fghi" });
  assert.deepEqual(removed, [], "the overlay is put back after the read");

  assert.deepEqual(
    runPageRead(worker, document, null, [
      "text",
      "selector",
      "#story",
      0,
      100,
      [],
    ]),
    { total: 16, content: "the article text" },
  );
  assert.deepEqual(
    runPageRead(worker, document, null, [
      "text",
      "selector",
      "#none",
      0,
      100,
      [],
    ]),
    { missing: true },
  );
  assert.deepEqual(
    runPageRead(worker, document, null, ["text", "main", "", 0, 100, []])
      .content,
    "the article text",
  );
  assert.deepEqual(
    runPageRead(worker, document, fakeElement("just me", ""), [
      "text",
      "ref",
      "",
      0,
      3,
      [],
    ]),
    { total: 7, content: "jus" },
  );
  assert.deepEqual(
    runPageRead(worker, document, null, ["html", "page", "", 0, 100, []])
      .content,
    "<html>whole</html>",
  );
});

// An element already wholly on screen is not scrolled into view, so nothing waits for a scroll to
// settle -- 24 of the ~30 ms a click on a visible element spent in the page. The check has to say
// no wherever bringing the element into view would have moved something: past an edge of the
// viewport, clipped by a scrolling container (across a shadow root), in a frame, or on a
// pinch-zoomed page.
const PAGE_BODY = { tag: "BODY" };

function inView(element, { top = true, vv = {} } = {}) {
  const page = {
    visualViewport: { scale: 1, offsetLeft: 0, offsetTop: 0, ...vv },
    innerWidth: 1000,
    innerHeight: 800,
  };
  page.top = top ? page : {};
  const doc = {
    documentElement: { clientWidth: 1000, clientHeight: 800 },
    body: PAGE_BODY,
  };
  const check = new Function(
    "window",
    "document",
    "getComputedStyle",
    `return (${w.whollyInViewFn.toString()});`,
  )(page, doc, (node) => ({
    overflowX: node.overflow || "visible",
    overflowY: node.overflow || "visible",
  }));
  return check.call(element);
}

function boxed(rect, parentElement = PAGE_BODY, extra = {}) {
  return {
    parentElement,
    getRootNode: () => ({ host: null }),
    getBoundingClientRect: () => ({
      ...rect,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
    }),
    ...extra,
  };
}

test("an element wholly on screen is not scrolled; one past an edge, in a frame or on a pinched page is", () => {
  const box = { left: 10, top: 10, width: 100, height: 20 };
  assert.equal(
    inView(boxed(box)),
    true,
    "in the viewport, nothing clipping it",
  );
  assert.equal(
    inView(boxed({ ...box, top: 790 })),
    false,
    "past the bottom edge",
  );
  assert.equal(
    inView(boxed({ ...box, left: -5 })),
    false,
    "past the left edge",
  );
  assert.equal(
    inView(boxed({ ...box, width: 0, height: 0 })),
    false,
    "no box to aim at",
  );
  assert.equal(
    inView(boxed(box), { top: false }),
    false,
    "in a frame, itself maybe off screen",
  );
  assert.equal(
    inView(boxed(box), { vv: { scale: 2 } }),
    false,
    "on a pinch-zoomed page",
  );
});

test("an element a scrolling container clips is scrolled, even across a shadow root", () => {
  const scroller = boxed(
    { left: 0, top: 0, width: 300, height: 100 },
    PAGE_BODY,
    {
      overflow: "auto",
    },
  );
  assert.equal(
    inView(boxed({ left: 10, top: 150, width: 100, height: 20 }, scroller)),
    false,
    "below its scroller's box",
  );
  assert.equal(
    inView(boxed({ left: 10, top: 40, width: 100, height: 20 }, scroller)),
    true,
    "inside its scroller's box",
  );
  // An element in a shadow tree reaches the shadow root's host through getRootNode.
  const host = boxed({ left: 0, top: 0, width: 300, height: 100 }, PAGE_BODY, {
    overflow: "hidden",
  });
  const inShadow = boxed({ left: 10, top: 150, width: 100, height: 20 }, null, {
    getRootNode: () => ({ host }),
  });
  assert.equal(inView(inShadow), false, "clipped by its shadow host");
});

// -- What an action changed ------------------------------------------------------------------
//
// Every action's reply says what it changed: dom ("none", "some", "many", "new document"), and
// url, title, dialog, console_errors and focus only when they happened.

const baseline = (extra = {}) => ({
  epoch: 1,
  url: "https://site.test/",
  title: "Site",
  errors: 2,
  dialogs: 0,
  page: { count: 10, quietMs: 500, elements: 1000, focusId: 3, focus: null },
  ...extra,
});

test("an action that changed nothing says dom: none and nothing else", () => {
  assert.deepEqual(crossRealm(w.summarizeChanges(baseline(), baseline())), {
    dom: "none",
  });
});

test("an action's reply names each change it caused, and only those", () => {
  const after = baseline({
    url: "https://site.test/next",
    title: "Next",
    errors: 4,
    dialogs: 1,
    lastDialog: { type: "confirm", message: "Sure?", accepted: false },
    page: {
      count: 14,
      quietMs: 0,
      elements: 1000,
      focusId: 5,
      focus: { role: "textbox", name: "Email" },
    },
  });
  assert.deepEqual(crossRealm(w.summarizeChanges(baseline(), after)), {
    url: "https://site.test/next",
    title: "Next",
    dialog: { type: "confirm", message: "Sure?", accepted: false },
    console_errors: 2,
    dom: "some",
    focus: 'textbox "Email"',
  });
});

test("a replaced document says new document, and nothing about the old one's focus", () => {
  const after = baseline({
    epoch: 2,
    url: "https://site.test/other",
    page: {
      count: 0,
      quietMs: 0,
      elements: 40,
      focusId: 1,
      focus: { role: "link" },
    },
  });
  assert.deepEqual(crossRealm(w.summarizeChanges(baseline(), after)), {
    url: "https://site.test/other",
    dom: "new document",
  });
});

test("a page whose counter cannot be read says nothing about its DOM", () => {
  const changes = crossRealm(
    w.summarizeChanges(baseline({ page: null }), baseline({ page: null })),
  );
  assert.equal("dom" in changes, false);
});

test("many is a share of the page, and never fewer than twenty changes", () => {
  assert.equal(w.domChangeLevel(0, 1000), "none");
  assert.equal(w.domChangeLevel(49, 1000), "some", "under 5% of 1,000");
  assert.equal(w.domChangeLevel(50, 1000), "many", "5% of 1,000");
  assert.equal(w.domChangeLevel(19, 40), "some", "a small page still needs 20");
  assert.equal(w.domChangeLevel(20, 40), "many");
});

test("the focused element reads as its role and its name, bounded", () => {
  assert.equal(
    w.describeFocus({ role: "button", name: " Send  now " }),
    'button "Send now"',
  );
  assert.equal(w.describeFocus({ role: "textbox", name: "" }), "textbox");
  assert.equal(
    w.describeFocus({ role: "link", name: "x".repeat(200) }).length,
    'link ""'.length + 80,
  );
});

// -- A form in one call --------------------------------------------------------------------

// fillFieldFn runs in the page with the element as `this`, so it is called here with stand-ins
// for the page's element classes: a value setter on the prototype, as the real ones have.
function fieldRunner() {
  class Element {
    constructor(props) {
      Object.assign(this, { nodeType: 1, events: [] }, props);
    }
    dispatchEvent(event) {
      this.events.push(event.type);
    }
  }
  class HTMLInputElement extends Element {}
  class HTMLTextAreaElement extends Element {}
  for (const Kind of [HTMLInputElement, HTMLTextAreaElement]) {
    Object.defineProperty(Kind.prototype, "value", {
      get() {
        return this._value ?? "";
      },
      set(v) {
        // A number input keeps only what parses as a number, as Chrome's does.
        this._value =
          this.type === "number" && !/^-?\d*\.?\d*$/.test(v) ? "" : v;
      },
    });
  }
  const run = new Function(
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "Event",
    `return (${w.fillFieldFn.toString()});`,
  )(
    HTMLInputElement,
    HTMLTextAreaElement,
    class {
      constructor(type) {
        this.type = type;
      }
    },
  );
  return {
    input: (props) => new HTMLInputElement({ tagName: "INPUT", ...props }),
    textarea: (props) =>
      new HTMLTextAreaElement({ tagName: "TEXTAREA", ...props }),
    other: (props) => new Element(props),
    fill: (field, value) => crossRealm(run.call(field, value)),
  };
}

test("a select takes the option's visible text, or its value, and refuses one it lacks", () => {
  const { other, fill } = fieldRunner();
  const options = [
    { label: "Small", text: "Small", value: "s" },
    { label: "Large", text: "Large", value: "l" },
    { label: "Gone", text: "Gone", value: "g", disabled: true },
  ];
  const select = other({ tagName: "SELECT", options });
  assert.deepEqual(fill(select, " Large "), { ok: true, kind: "select" });
  assert.equal(options[1].selected, true);
  assert.equal(options[0].selected, false);
  assert.deepEqual(select.events, ["input", "change"]);
  assert.equal(fill(select, "s").ok, true, "by value too");
  assert.match(fill(select, "Huge").error, /has no option "Huge"/);
  assert.match(fill(select, "Gone").error, /that option is disabled/);
});

test("a checkbox or radio is clicked to the state asked for, and a refusal is reported", () => {
  const { input, fill } = fieldRunner();
  const box = input({
    type: "checkbox",
    checked: false,
    click() {
      this.checked = !this.checked;
    },
  });
  assert.deepEqual(fill(box, "true"), { ok: true, kind: "checkbox" });
  assert.equal(box.checked, true);
  assert.equal(fill(box, "true").ok, true, "already checked: no click");
  assert.equal(box.checked, true);
  const stuck = input({ type: "checkbox", checked: false, click() {} });
  assert.match(fill(stuck, "true").error, /the page kept it unchecked/);
  assert.match(fill(box, "maybe").error, /takes "true" or "false"/);
  const radio = input({ type: "radio", checked: false, click() {} });
  assert.match(fill(radio, "false").error, /choosing another/);
});

test("a text field is set through its own value setter, with input and change", () => {
  const { input, textarea, fill } = fieldRunner();
  const name = input({ type: "text" });
  assert.deepEqual(fill(name, "Ada"), { ok: true, kind: "text" });
  assert.equal(name.value, "Ada");
  assert.deepEqual(name.events, ["input", "change"]);
  assert.equal(fill(textarea({}), "notes").ok, true);
  assert.match(
    fill(input({ type: "number" }), "abc").error,
    /took "" instead \(its type is number\)/,
  );
  assert.match(
    fill(input({ type: "text", readOnly: true }), "x").error,
    /read-only/,
  );
  assert.match(
    fill(input({ type: "text", disabled: true }), "x").error,
    /disabled/,
  );
  assert.match(fill(input({ type: "file" }), "x").error, /not a text field/);
});

test("a text field is set past a framework's own value property, as React's controlled inputs need", () => {
  // React puts a value property on the element itself to track what it last rendered; a write
  // through it is taken as React's own and the page's state never hears of it. Only the
  // prototype's setter changes the field the way typing does.
  const { input, fill } = fieldRunner();
  const tracked = input({ type: "text" });
  let trackerWrites = 0;
  Object.defineProperty(tracked, "value", {
    configurable: true,
    get() {
      return this._value ?? "";
    },
    set() {
      trackerWrites += 1;
    },
  });
  assert.deepEqual(fill(tracked, "Ada"), { ok: true, kind: "text" });
  assert.equal(tracked._value, "Ada", "the field holds the text");
  assert.equal(trackerWrites, 0, "and the framework's tracker was not written");
});

test("contenteditable takes the text; anything else is refused", () => {
  const { other, fill } = fieldRunner();
  const editor = other({ tagName: "DIV", isContentEditable: true, focus() {} });
  assert.deepEqual(fill(editor, "hello"), { ok: true, kind: "text" });
  assert.equal(editor.textContent, "hello");
  assert.match(fill(other({ tagName: "DIV" }), "x").error, /not a text field/);
});

test("a form stops at the first field that cannot be filled, and says which and how far it got", async () => {
  const answers = [
    { ok: true, kind: "text" },
    { ok: false, error: "it is disabled" },
    { ok: true, kind: "select" },
  ];
  const worker = loadWorker({
    "debugger.sendCommand": (_target, method) => {
      if (method === "DOM.resolveNode") {
        return Promise.resolve({ object: { objectId: "node" } });
      }
      if (method === "Runtime.callFunctionOn") {
        return Promise.resolve({ result: { value: answers.shift() } });
      }
      return Promise.resolve({});
    },
  });
  const session = worker.makeSession();
  const tab = worker.makeTabState(1, "opened");
  tab.attached = true;
  tab.lastSnapshotEpoch = tab.domEpoch;
  session.tabs.set(1, tab);
  await assert.rejects(
    () =>
      worker.handleFillForm(session, 1, {
        fields: [
          { ref: "e1", backendNodeId: 11, value: "Ada" },
          { ref: "e2", backendNodeId: 12, value: "x" },
          { ref: "e3", backendNodeId: 13, value: "Large" },
        ],
      }),
    /^Error: field 2 \(e2\): it is disabled\. The 1 field before it was filled\.$/,
  );
  assert.equal(answers.length, 1, "the third field was never tried");
});

test("every command that delivers input or loads a document reports its changes", () => {
  assert.deepEqual([...w.CHANGE_COMMANDS].sort(), [
    "back",
    "click",
    "clickAt",
    "drag",
    "fillForm",
    "forward",
    "hover",
    "jsClick",
    "navigate",
    "pressKey",
    "reload",
    "scroll",
    "select",
    "setValue",
    "type",
    "upload",
  ]);
});

// -- Screenshots shaped for what they are for --------------------------------------------------
//
// A view is one image pixel per CSS pixel with its long edge capped at 1,568 (Claude scales larger
// images down anyway, and bills by pixels); a zoom is up to the device's own pixels; a full-page
// view fits within the API's 8,000 px; and browser_click_at reads coordinates back through the
// same factor the view was shrunk by.

test("a view is one image pixel per CSS pixel, its long edge within 1568, never enlarged", () => {
  const vp = (dpr, width, height) => ({ dpr, width, height });
  assert.equal(
    w.viewFactor(vp(1, 1280, 800)),
    1,
    "a 1x desktop is already CSS pixels",
  );
  assert.equal(
    w.viewFactor(vp(2, 1280, 800)),
    0.5,
    "a 2x display: half its device pixels",
  );
  assert.equal(
    w.viewFactor(vp(1, 2560, 1440)),
    1568 / 2561,
    "a wide 1x window: the cap, allowing for the CSS pixel a capture can run past the viewport",
  );
  // Measured: a 1706-pixel viewport at 2.25 captured 3840 device pixels. The view must still fit.
  const fractional = w.viewFactor(vp(2.25, 1706, 864));
  assert.ok(
    Math.round(3840 * fractional) <= 1568,
    `a capture a CSS pixel past the viewport stays within the cap (${3840 * fractional})`,
  );
  assert.equal(w.viewFactor(vp(0.5, 1280, 800)), 1, "50% zoom: never enlarged");
  assert.equal(
    w.viewFactor(vp(3, 1920, 1080)),
    Math.min(1 / 3, 1568 / 5763),
    "a 3x display: whichever shrinks more",
  );
  assert.equal(
    w.fullPageViewFactor(2, 2560, 40000),
    8000 / 40000,
    "a tall page fits 8,000 px",
  );
  assert.equal(
    w.fullPageViewFactor(2, 2560, 4000),
    0.5,
    "otherwise CSS pixels",
  );
});

test("a zoom crops the device-pixel capture, clamped to it, at up to its own pixels", () => {
  assert.deepEqual(
    crossRealm(
      w.zoomCrop({ x: 100, y: 50, width: 200, height: 100 }, 0.5, 2560, 1600),
    ),
    { x: 200, y: 100, width: 400, height: 200 },
  );
  assert.deepEqual(
    crossRealm(
      w.zoomCrop({ x: 1200, y: 700, width: 400, height: 400 }, 0.5, 2560, 1600),
    ),
    { x: 2400, y: 1400, width: 160, height: 200 },
    "the part past the image's edge is cut off",
  );
  assert.equal(
    w.zoomCrop({ x: 1300, y: 0, width: 50, height: 50 }, 1, 1280, 800),
    null,
  );
  assert.equal(
    w.zoomFactor({ width: 400, height: 200 }),
    1,
    "a small crop at its own pixels",
  );
  assert.equal(
    w.zoomFactor({ width: 3000, height: 1000 }),
    1568 / 3000,
    "a large one capped",
  );
});

test("a screenshot request is a view unless asked otherwise, and a bad one is refused", () => {
  assert.equal(w.screenshotRequest({}).purpose, "view");
  assert.equal(
    w.screenshotRequest({ purpose: "presentation" }).purpose,
    "presentation",
  );
  assert.throws(
    () => w.screenshotRequest({ purpose: "print" }),
    /purpose must be/,
  );
  assert.throws(
    () => w.screenshotRequest({ x: 1, y: 2 }),
    /all of x, y, width and height/,
  );
  assert.throws(
    () =>
      w.screenshotRequest({
        backendNodeId: 7,
        x: 0,
        y: 0,
        width: 5,
        height: 5,
      }),
    /a ref or to a region, not both/,
  );
  assert.throws(
    () => w.screenshotRequest({ full_page: true, backendNodeId: 7 }),
    /cannot be combined with full_page/,
  );
  assert.throws(
    () => w.screenshotRequest({ x: -1, y: 0, width: 5, height: 5 }),
    /at least 0/,
  );
  const zoom = w.screenshotRequest({ x: 10, y: 20, width: 30, height: 40 });
  assert.deepEqual(crossRealm(zoom.zoomRegion), {
    x: 10,
    y: 20,
    width: 30,
    height: 40,
  });
});

test("a recording is standard unless asked for full, and nothing else", () => {
  assert.equal(w.recordingResolution(undefined), "standard");
  assert.equal(w.recordingResolution("standard"), "standard");
  assert.equal(w.recordingResolution("full"), "full");
  assert.throws(() => w.recordingResolution("4k"), /"standard" or "full"/);
});

test("a recording's frames keep the viewport's shape, in even pixels", () => {
  const vp = (width, height, dpr) => ({ ok: true, width, height, dpr });
  // Standard fits 1280x800 without stretching: a 2x 1440x900 viewport is 2880x1800 device
  // pixels, fitted to 1280x800.
  const standard = w.recordingFrame("standard", vp(1440, 900, 2));
  assert.equal(standard.width, 1280);
  assert.equal(standard.height, 800);
  assert.equal(standard.quality, 80);
  // A tall narrow page keeps its shape rather than filling 1280x800.
  const tall = w.recordingFrame("standard", vp(390, 844, 3));
  assert.equal(tall.height, 800);
  assert.equal(tall.width, Math.round((1170 * (800 / 2532)) / 2) * 2);
  // A small viewport is never scaled up.
  const small = w.recordingFrame("standard", vp(640, 480, 1));
  assert.equal(small.width, 640);
  assert.equal(small.height, 480);
  // Full is the device's own pixels, rounded to even, at a higher quality.
  const full = w.recordingFrame("full", vp(1097, 617, 1.75));
  assert.equal(full.width, Math.round((1097 * 1.75) / 2) * 2);
  assert.equal(full.height, Math.round((617 * 1.75) / 2) * 2);
  assert.equal(full.width % 2, 0);
  assert.equal(full.height % 2, 0);
  assert.equal(full.quality, 92);
  // A viewport that cannot be read records at the standard size.
  const unknown = w.recordingFrame("full", { ok: false });
  assert.equal(unknown.width, 1280);
  assert.equal(unknown.height, 800);
});

test("a PNG's size is read from its header, and base64 round-trips its bytes", () => {
  const header = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.write("IHDR", 12, "latin1");
  header.writeUInt32BE(3840, 16);
  header.writeUInt32BE(2160, 20);
  const bytes = w.base64ToBytes(header.toString("base64"));
  assert.deepEqual(crossRealm(w.pngSize(bytes)), { width: 3840, height: 2160 });
  assert.equal(
    w.pngSize(w.base64ToBytes(Buffer.from("GIF89a....").toString("base64"))),
    null,
  );
  const big = Buffer.alloc(100000, 7);
  assert.equal(
    w.bytesToBase64(w.base64ToBytes(big.toString("base64"))),
    big.toString("base64"),
  );
});

test("browser_click_at reads a view's pixels back through the factor it was shrunk by", async () => {
  const live = {
    dpr: 2,
    sx: 0,
    sy: 0,
    href: "https://example.test/",
    iw: 1280,
    ih: 800,
    vs: 1,
    vl: 0,
    vt: 0,
  };
  const worker = loadWorker({
    "debugger.sendCommand": (_target, method) =>
      Promise.resolve(
        method === "Runtime.evaluate" ? { result: { value: live } } : {},
      ),
  });
  const session = worker.makeSession();
  const tab = worker.makeTabState(3, "opened");
  tab.attached = true;
  session.tabs.set(3, tab);
  tab.lastShot = {
    tabId: 3,
    fullPage: false,
    dpr: 2,
    scale: 1,
    factor: 0.5,
    offsetX: 0,
    offsetY: 0,
    scrollX: 0,
    scrollY: 0,
    href: "https://example.test/",
    width: 1280,
    height: 800,
    epoch: tab.domEpoch,
  };
  // A 2x display shown at half: one image pixel is one CSS pixel.
  assert.deepEqual(
    crossRealm(
      await worker.screenshotPoint(session, 3, 640, 400, "browser_click_at"),
    ),
    { x: 640, y: 400 },
  );
  // The image is 1280 wide, not the 2560 device pixels it was taken from.
  await assert.rejects(
    worker.screenshotPoint(session, 3, 1300, 10, "browser_click_at"),
    /outside the 1280x800 screenshot/,
  );
});

test("reshapePng 1x uncropped fast path reads only the PNG header without full decode", async () => {
  // 24-byte PNG signature + IHDR (320x240) followed by a huge tail that does not need decoding.
  const header = new Uint8Array(24);
  header.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  header.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8);
  header.set([0x00, 0x00, 0x01, 0x40, 0x00, 0x00, 0x00, 0xf0], 16);
  const full = w.bytesToBase64(header) + "AAAA".repeat(1024);
  const out = await w.reshapePng(full, null, 1);
  assert.equal(out.data, full);
  assert.equal(out.width, 320);
  assert.equal(out.height, 240);
  await assert.rejects(
    () => w.reshapePng(w.bytesToBase64(new Uint8Array(24)), null, 1),
    /not a PNG/,
  );
});

test("selectorPresent uses a single Runtime.evaluate call without retaining RemoteObjects", async () => {
  const methods = [];
  const worker = loadWorker({
    "debugger.sendCommand": async (_target, method, params) => {
      methods.push({ method, returnByValue: params.returnByValue });
      if (params.expression.includes('"#hit"')) {
        return { result: { value: { matched: true } } };
      }
      if (params.expression.includes('"#bad[')) {
        return { exceptionDetails: { text: "SyntaxError" } };
      }
      if (params.expression.includes('"#nav"')) {
        return { result: {} };
      }
      return { result: { value: { matched: false } } };
    },
  });
  assert.equal(await worker.selectorPresent(1, "#hit"), true);
  assert.equal(await worker.selectorPresent(1, "#miss"), false);
  await assert.rejects(
    () => worker.selectorPresent(1, "#bad["),
    /Invalid selector/,
  );
  await assert.rejects(
    () => worker.selectorPresent(1, "#nav"),
    /Could not read the page/,
  );
  assert.equal(methods.length, 4);
  assert.ok(
    methods.every(
      (m) => m.method === "Runtime.evaluate" && m.returnByValue === true,
    ),
  );
});

test("generatedProfileName produces a 6-hex-character CSPRNG suffix", () => {
  const seen = new Set();
  for (let i = 0; i < 8; i += 1) {
    const name = w.generatedProfileName();
    assert.match(name, /^profile-[0-9a-f]{6}$/);
    seen.add(name);
  }
  assert.ok(seen.size > 1);
});

test("screenshotRequest validates format and quality and refuses lossy presentation", () => {
  const def = w.screenshotRequest({});
  assert.equal(def.format, "png");
  assert.equal(def.quality, 80);

  const webp = w.screenshotRequest({ format: "webp", quality: 72 });
  assert.equal(webp.format, "webp");
  assert.equal(webp.quality, 72);

  const jpeg = w.screenshotRequest({ format: "jpeg", quality: 90 });
  assert.equal(jpeg.format, "jpeg");
  assert.equal(jpeg.quality, 90);

  assert.throws(
    () => w.screenshotRequest({ format: "gif" }),
    /png.*jpeg.*webp/,
  );
  assert.throws(
    () => w.screenshotRequest({ purpose: "presentation", format: "webp" }),
    /lossless format "png"/,
  );
  assert.throws(
    () => w.screenshotRequest({ format: "jpeg", quality: 0 }),
    /between 1 and 100/,
  );
  assert.throws(
    () => w.screenshotRequest({ format: "jpeg", quality: 101 }),
    /between 1 and 100/,
  );
});

test("tabScreenState distinguishes focused vs unfocused on-screen windows", async () => {
  const unfocused = captureHarness({
    tab: { active: true, windowId: 7 },
    window: { state: "normal", focused: false },
    capture: () => ({ data: "ok" }),
  });
  const st = await unfocused.worker.tabScreenState(1);
  assert.equal(st.onScreen, true);
  assert.equal(st.focused, false);
  assert.ok(w.SCROLL_EDGE_TIMEOUT_MS <= 200);
  assert.ok(w.NEW_WINDOW_FOCUS_SETTLE_MS <= 250);
});

test("handleType with clear selects existing contents and deletes before inserting text", async () => {
  const cdpCalls = [];
  const worker = loadWorker({
    "runtime.getPlatformInfo": async () => ({ os: "win" }),
    "debugger.sendCommand": async (_target, method, params) => {
      cdpCalls.push({ method, params });
      if (method === "Page.getLayoutMetrics") {
        return { cssVisualViewport: { clientWidth: 1280, clientHeight: 720 } };
      }
      if (method === "DOM.getBoxModel") {
        return { model: { content: [10, 10, 90, 10, 90, 30, 10, 30] } };
      }
      if (method === "DOM.resolveNode") {
        return { object: { objectId: "obj-1" } };
      }
      if (method === "Runtime.callFunctionOn") {
        return { result: { value: true } };
      }
      if (method === "Runtime.evaluate") {
        if ((params.expression || "").includes("devicePixelRatio")) {
          return {
            result: {
              value: {
                dpr: 1,
                sx: 0,
                sy: 0,
                href: "https://a.test/",
                iw: 1280,
                ih: 720,
                vs: 1,
                vl: 0,
                vt: 0,
              },
            },
          };
        }
        return { result: { value: true } };
      }
      return {};
    },
  });
  const session = worker.makeSession();
  const tab = worker.makeTabState(1, "opened");
  tab.attached = true;
  tab.lastSnapshotEpoch = tab.domEpoch;
  session.tabs.set(1, tab);

  const res = await worker.handleType(session, 1, {
    backendNodeId: 11,
    text: "replacement",
    clear: true,
    submit: true,
  });
  assert.equal(res.ok, true);
  assert.equal(res.cleared, true);
  assert.equal(res.submitted, true);
  assert.equal(res.typed, "replacement".length);
  const keys = cdpCalls
    .filter(
      (c) =>
        c.method === "Input.dispatchKeyEvent" &&
        (c.params.type === "rawKeyDown" || c.params.type === "keyDown"),
    )
    .map((c) => c.params.key);
  assert.deepEqual(keys, ["Backspace", "Enter"]);
  assert.ok(
    cdpCalls.some(
      (c) => c.method === "Input.insertText" && c.params.text === "replacement",
    ),
  );
});

test("handleFillForm supports submit:true after parallel node resolution", async () => {
  const cdpCalls = [];
  const worker = loadWorker({
    "runtime.getPlatformInfo": async () => ({ os: "win" }),
    "debugger.sendCommand": async (_target, method, params) => {
      cdpCalls.push({ method, params });
      if (method === "DOM.resolveNode") {
        return { object: { objectId: "node-" + params.backendNodeId } };
      }
      if (method === "Runtime.callFunctionOn") {
        return { result: { value: { ok: true, kind: "text" } } };
      }
      return {};
    },
  });
  const session = worker.makeSession();
  const tab = worker.makeTabState(1, "opened");
  tab.attached = true;
  tab.lastSnapshotEpoch = tab.domEpoch;
  session.tabs.set(1, tab);

  const res = await worker.handleFillForm(session, 1, {
    fields: [
      { ref: "e1", backendNodeId: 11, value: "Ada" },
      { ref: "e2", backendNodeId: 12, value: "Lovelace" },
    ],
    submit: true,
  });
  assert.equal(res.ok, true);
  assert.equal(res.filled, 2);
  assert.equal(res.submitted, true);
  assert.ok(
    cdpCalls.some(
      (c) =>
        c.method === "Input.dispatchKeyEvent" &&
        (c.params.type === "rawKeyDown" || c.params.type === "keyDown") &&
        c.params.key === "Enter",
    ),
  );
});

test("waitForNavigation honors domcontentloaded and commit via webNavigation", async () => {
  assert.equal(w.navigationWaitUntil({}), "load");
  assert.equal(
    w.navigationWaitUntil({ wait_until: "domcontentloaded" }),
    "domcontentloaded",
  );
  assert.equal(w.navigationWaitUntil({ wait_until: "commit" }), "commit");
  assert.throws(
    () => w.navigationWaitUntil({ wait_until: "networkidle" }),
    /wait_until must be/,
  );

  let dclListener = null;
  const worker = loadWorker({
    "tabs.get": async () => ({
      id: 5,
      status: "loading",
      url: "https://a.test/",
    }),
    "webNavigation.onDOMContentLoaded.addListener": (fn) => {
      dclListener = fn;
    },
    "webNavigation.onDOMContentLoaded.removeListener": () => {
      dclListener = null;
    },
  });
  const pending = worker.waitForNavigation(
    5,
    "https://old.test/",
    "domcontentloaded",
  );
  await new Promise((r) => {
    setTimeout(r, 10);
  });
  assert.equal(typeof dclListener, "function");
  dclListener({ tabId: 5, frameId: 0 });
  assert.equal(await pending, true);
  assert.equal(dclListener, null, "listener cleaned up after firing");
});

test("captureSnapshot caches unchanged single-document captures and invalidates on mutation", async () => {
  let fullCaptureCount = 0;
  let domChangeCount = 3;
  let styleChangeCount = 0;
  let pageTitle = "Page A";
  let domGetDocCount = 0;
  const worker = loadWorker({
    "tabs.get": async () => ({
      id: 1,
      url: "https://a.test/",
      title: pageTitle,
    }),
    "debugger.sendCommand": async (_target, method, params) => {
      if (method === "DOMSnapshot.captureSnapshot") {
        fullCaptureCount += 1;
        return {
          documents: [
            {
              nodes: {
                nodeName: [0, 1],
                backendNodeId: [101, 102],
                attributes: [[], [2, 3, 4, 5]],
              },
              layout: {
                nodeIndex: [0],
                bounds: [[10, 20, 100, 40]],
                styles: [[]],
              },
            },
          ],
          strings: ["VIDEO", "INPUT", "type", "file", "aria-label", "Resume"],
        };
      }
      if (method === "Accessibility.getFullAXTree") {
        return {
          nodes: [
            {
              nodeId: "n1",
              role: { value: "button" },
              name: { value: "Submit" },
              backendDOMNodeId: 101,
            },
            {
              nodeId: "n2",
              role: { value: "InlineTextBox" },
              name: { value: "Submit" },
            },
          ],
        };
      }
      if (method === "Page.getFrameTree") {
        return { frameTree: { frame: { id: "1", url: "https://a.test/" } } };
      }
      if (method === "DOM.getDocument") {
        domGetDocCount += 1;
        return { root: { nodeId: 1 } };
      }
      if (method === "DOM.querySelectorAll") {
        return { nodeIds: [] };
      }
      if (method === "Runtime.evaluate") {
        const expr = params.expression || "";
        if (expr.includes("ready:document.readyState")) {
          return {
            result: {
              value: {
                count: domChangeCount,
                styleCount: styleChangeCount,
                href: "https://a.test/",
                title: pageTitle,
                dpr: 1,
                sx: 0,
                sy: 0,
                vl: 0,
                vt: 0,
                iw: 1280,
                ih: 720,
                vs: 1,
                ready: "complete",
              },
            },
          };
        }
        if (expr.includes("devicePixelRatio")) {
          return {
            result: {
              value: {
                dpr: 1,
                sx: 0,
                sy: 0,
                href: "https://a.test/",
                title: pageTitle,
                iw: 1280,
                ih: 720,
                vs: 1,
                vl: 0,
                vt: 0,
                count: domChangeCount,
                styleCount: styleChangeCount,
              },
            },
          };
        }
        return { result: { value: null } };
      }
      return {};
    },
  });
  const session = worker.makeSession();
  const tab = worker.makeTabState(1, "opened");
  tab.attached = true;
  session.tabs.set(1, tab);

  const first = crossRealm(await worker.captureSnapshot(session, 1));
  assert.equal(fullCaptureCount, 1);
  // Media and hidden file inputs come straight out of DOMSnapshot with zero DOM.getDocument calls.
  assert.equal(domGetDocCount, 0);
  // InlineTextBox dropped, bounds stripped after markOffscreen, hidden file input extracted.
  assert.equal(
    first.nodes.some((n) => n.role === "inlinetextbox"),
    false,
  );
  assert.equal(
    first.nodes.every((n) => !("bounds" in n)),
    true,
  );
  assert.equal(
    first.nodes.some(
      (n) => n.role === "filechooser" && n.name === "Resume" && n.hidden_input,
    ),
    true,
  );
  // Second capture with identical mutation & style counts hits the verified 20 s cache.
  await worker.captureSnapshot(session, 1);
  assert.equal(fullCaptureCount, 1);
  // Visibility-style mutation invalidates the cache immediately.
  styleChangeCount = 1;
  await worker.captureSnapshot(session, 1);
  assert.equal(fullCaptureCount, 2);
  // Title change invalidates the cache immediately.
  pageTitle = "Page B";
  await worker.captureSnapshot(session, 1);
  assert.equal(fullCaptureCount, 3);
  // DOM mutation invalidates the cache immediately.
  domChangeCount = 4;
  await worker.captureSnapshot(session, 1);
  assert.equal(fullCaptureCount, 4);
});

test("axNodeToCapture filters InlineTextBox, hidden, and zero-area layout boxes", () => {
  const bounds = new Map([
    [1, { x: 0, y: 0, width: 0, height: 20 }],
    [2, { x: 0, y: 0, width: 40, height: 20 }],
  ]);
  assert.equal(
    w.axNodeToCapture(
      axNode("InlineTextBox", "line 1", []),
      0,
      bounds,
      new Map(),
    ),
    null,
  );
  assert.equal(
    w.axNodeToCapture(
      axNode("button", "Hidden", [["hidden", true]]),
      0,
      bounds,
      new Map(),
    ),
    null,
  );
  assert.equal(
    w.axNodeToCapture(
      axNode("button", "Zero", [], { backendDOMNodeId: 1 }),
      0,
      bounds,
      new Map(),
    ),
    null,
  );
  const ok = w.axNodeToCapture(
    axNode("button", "Visible", [], { backendDOMNodeId: 2 }),
    0,
    bounds,
    new Map(),
  );
  assert.equal(ok.name, "Visible");
});

test("Batch 1 diagnostics: console coalescing, stack frames, filters, network filters, cookies, and storage cache", async () => {
  assert.equal(w.SNAPSHOT_CACHE_TTL_MS, 20000);
  // Stack trace formatting keeps up to 6 frames when >= 2 exist, null on single frame.
  assert.equal(
    w.topFramesOf({
      callFrames: [{ url: "https://a.test/a.js", lineNumber: 0 }],
    }),
    null,
  );
  const frames = crossRealm(
    w.topFramesOf({
      callFrames: [
        { functionName: "inner", url: "https://a.test/a.js", lineNumber: 4 },
        { functionName: "outer", url: "https://a.test/b.js", lineNumber: 9 },
      ],
    }),
  );
  assert.deepEqual(frames, [
    "inner@https://a.test/a.js:5",
    "outer@https://a.test/b.js:10",
  ]);

  // Console coalescing + text/source filtering.
  const { worker, session } = readerWorker();
  const tab = session.tabs.get(1);
  worker.recordConsole(tab, {
    level: "warning",
    text: "dup warn",
    timestamp_ms: 1,
  });
  worker.recordConsole(tab, {
    level: "warning",
    text: "dup warn",
    timestamp_ms: 2,
  });
  worker.recordConsole(tab, {
    level: "error",
    text: "TypeError: boom",
    source: "exception",
    at: "https://a.test/app.js:10",
    timestamp_ms: 3,
  });
  worker.recordConsole(tab, {
    level: "error",
    text: "Failed to load resource",
    source: "network",
    timestamp_ms: 4,
  });
  const allConsole = crossRealm(await worker.handleConsole(session, 1, {}));
  assert.equal(allConsole.entries.length, 3);
  assert.equal(allConsole.entries[0].count, 2);
  assert.equal(tab.consoleErrors, 2);
  const bySource = crossRealm(
    await worker.handleConsole(session, 1, { source: "browser" }),
  );
  assert.equal(bySource.entries.length, 1);
  assert.equal(bySource.entries[0].source, "network");
  const byText = crossRealm(
    await worker.handleConsole(session, 1, { text: "boom" }),
  );
  assert.equal(byText.entries.length, 1);
  assert.equal(byText.entries[0].source, "exception");

  // Network url_contains, resource_type, and method filters.
  tab.networkEntries.push(
    {
      method: "GET",
      url: "https://a.test/api/users",
      type: "Fetch",
      status: 200,
      ms: 5,
    },
    {
      method: "POST",
      url: "https://a.test/api/users",
      type: "Fetch",
      status: 201,
      ms: 9,
    },
    {
      method: "GET",
      url: "https://a.test/logo.png",
      type: "Image",
      status: 200,
      ms: 2,
    },
  );
  const filteredNet = crossRealm(
    await worker.handleNetwork(session, 1, {
      url_contains: "/api/",
      resource_type: "fetch",
      method: "post",
    }),
  );
  assert.equal(filteredNet.requests.length, 1);
  assert.equal(filteredNet.requests[0].status, 201);

  // cookieView omits false/null defaults.
  const slimCookie = crossRealm(
    w.cookieView({
      name: "theme",
      value: "dark",
      domain: "a.test",
      path: "/",
      secure: false,
      httpOnly: false,
      session: false,
    }),
  );
  assert.deepEqual(slimCookie, {
    name: "theme",
    value: "dark",
    domain: "a.test",
    path: "/",
  });
  const signIn = {
    name: "sid",
    value: "x".repeat(4100),
    domain: "a.test",
    path: "/",
    secure: true,
    httpOnly: true,
    sameSite: "lax",
    session: true,
    expirationDate: 12345,
  };
  const withheld = crossRealm(w.cookieView(signIn));
  assert.equal(withheld.value, undefined);
  assert.equal(withheld.value_withheld, true);
  assert.equal(withheld.http_only, true);
  const flagsCookie = crossRealm(w.cookieView(signIn, true));
  assert.equal(flagsCookie.value_withheld, undefined);
  assert.equal(flagsCookie.value_truncated, true);
  assert.equal(flagsCookie.secure, true);
  assert.equal(flagsCookie.http_only, true);
  assert.equal(flagsCookie.same_site, "lax");
  assert.equal(flagsCookie.session, true);
  assert.equal(flagsCookie.expires, 12345);

  // Storage isolated-world context caching & prefix filtering.
  let worldsCreated = 0;
  const storageWorker = loadWorker({
    "tabs.get": async () => ({ id: 1, url: "https://a.test/", title: "A" }),
    "debugger.sendCommand": async (_target, method, params) => {
      if (method === "Page.getFrameTree") {
        return { frameTree: { frame: { id: "f1" } } };
      }
      if (method === "Page.createIsolatedWorld") {
        worldsCreated += 1;
        return { executionContextId: 77 };
      }
      if (method === "Runtime.callFunctionOn") {
        const prefix = params.arguments[8]?.value || "";
        const keys = ["app_a", "app_b", "other"].filter((k) =>
          k.startsWith(prefix),
        );
        return {
          result: {
            value: {
              ok: true,
              keys,
              count: keys.length,
              capped: false,
              keys_truncated: false,
            },
          },
        };
      }
      return {};
    },
  });
  const sSess = storageWorker.makeSession();
  const sTab = storageWorker.makeTabState(1, "opened");
  sTab.attached = true;
  sSess.tabs.set(1, sTab);
  const firstKeys = crossRealm(
    await storageWorker.handleStorage(sSess, 1, {
      action: "keys",
      prefix: "app_",
    }),
  );
  assert.deepEqual(firstKeys.keys, ["app_a", "app_b"]);
  assert.equal(worldsCreated, 1);
  // Second call on same domEpoch reuses cached isolated world context.
  await storageWorker.handleStorage(sSess, 1, { action: "keys" });
  assert.equal(worldsCreated, 1);
  // Navigation bumps domEpoch, triggering a fresh isolated world.
  sTab.domEpoch += 1;
  await storageWorker.handleStorage(sSess, 1, { action: "keys" });
  assert.equal(worldsCreated, 2);
});

test("releaseCdpObjects skips CDP round-trip when no RemoteObjects were created", async () => {
  const released = [];
  const worker = loadWorker({
    "debugger.sendCommand": async (_target, method, params) => {
      if (method === "Runtime.releaseObjectGroup") {
        released.push(params.objectGroup);
      }
      return {};
    },
  });
  const session = worker.makeSession();
  const tab = worker.makeTabState(1, "opened");
  tab.attached = true;
  session.tabs.set(1, tab);
  session.actedTabId = 1;

  await worker.releaseCdpObjects(session);
  assert.equal(released.length, 0);

  tab.dirtyObjectGroup = true;
  await worker.releaseCdpObjects(session);
  assert.equal(released.length, 1);
  assert.equal(tab.dirtyObjectGroup, false);
});

test("module service worker exposes sessions and probeForServers on globalThis for E2E inspection", () => {
  const nativeCalls = [];
  const worker = loadWorker({
    "runtime.connectNative": (host) => {
      nativeCalls.push(host);
      return {
        onMessage: { addListener() {} },
        onDisconnect: { addListener() {} },
        postMessage() {},
        disconnect() {},
      };
    },
  });
  assert.equal(typeof worker.globalThis.sessions.size, "number");
  assert.equal(typeof worker.globalThis.probeForServers, "function");
  const before = nativeCalls.length;
  worker.globalThis.probeForServers({ force: true });
  assert.ok(nativeCalls.length > before, "forced probe opens a native port");
});

test("a link in a picture is clicked where its shape is, and where no other link is", () => {
  const map = { areas: [], querySelectorAll: () => map.areas };
  const area = (shape, coords) => {
    const made = {
      getAttribute: (name) => (name === "shape" ? shape : coords),
      closest: () => map,
    };
    map.areas.push(made);
    return made;
  };
  const picture = { offsetWidth: 200, offsetHeight: 100 };
  const region = (of) =>
    JSON.parse(JSON.stringify(w.areaRegionFn.call(picture, of)));
  const rest = area("default", null);
  const block = area(null, "60, 80 20,40"); // its corners the wrong way round
  const round = area("circle", "150,50,20");
  const bent = area("poly", "0,0 90,0 90,8 8,8 8,90 0,90");
  const under = area("rect", "20,40,60,80");
  const beyond = area("rect", "300,10,320,30");
  const nameless = area("rect", "");

  assert.deepEqual(region(block), {
    ...{ left: 0.1, top: 0.4, right: 0.3, bottom: 0.8, x: 0.2, y: 0.6 },
    rect: { x: 20, y: 40, width: 40, height: 40 },
  });
  assert.deepEqual([region(round).x, region(round).y], [0.75, 0.5]);
  // The middle of what is bent is not in it, and the point is no nearer its edge than it must be.
  const { x, y } = region(bent);
  const [px, py] = [x * 200, y * 100];
  assert.ok(
    (px >= 2 && px <= 6 && py <= 88) || (py >= 2 && py <= 6 && px <= 88),
    `${px}, ${py}`,
  );
  // One that is said to have the rest has what no other has, wherever it stands among them.
  const free = region(rest);
  const inBlock = free.x > 0.1 && free.x < 0.3 && free.y > 0.4 && free.y < 0.8;
  assert.deepEqual(
    [free.left, free.top, free.right, free.bottom],
    [0, 0, 1, 1],
  );
  assert.ok(!inBlock && Math.hypot(free.x * 200 - 150, free.y * 100 - 50) > 20);
  // Under another, off the picture, or nowhere at all.
  for (const none of [under, beyond, nameless]) {
    assert.equal(region(none), null);
  }
});

test("Batch 2: whollyInViewFn(true) returns viewport alongside inView, scrollOffsetsAndContextFn fuses offsets and room", () => {
  const fn = new Function(
    "window",
    "document",
    "getComputedStyle",
    `return (${w.whollyInViewFn.toString()});`,
  );
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    scrollX: 10,
    scrollY: 20,
    devicePixelRatio: 2,
    visualViewport: { scale: 1, offsetLeft: 0, offsetTop: 0 },
  };
  win.top = win;
  const doc = {
    documentElement: { clientWidth: 1280, clientHeight: 720 },
    body: {},
  };
  const targetEl = {
    getBoundingClientRect: () => ({
      left: 50,
      top: 60,
      right: 150,
      bottom: 90,
      width: 100,
      height: 30,
    }),
    parentElement: doc.body,
  };
  const prevLocation = globalThis.location;
  globalThis.location = { href: "https://batch2.test/" };
  try {
    const check = fn(win, doc, () => ({
      overflowX: "visible",
      overflowY: "visible",
    }));
    assert.equal(check.call(targetEl), true);
    const detailed = check.call(targetEl, true);
    assert.equal(detailed.inView, true);
    assert.equal(detailed.view.ok, true);
    assert.equal(detailed.view.dpr, 2);
    assert.equal(detailed.view.width, 1280);
    assert.equal(detailed.view.scrollY, 20);
  } finally {
    globalThis.location = prevLocation;
  }

  const page = {
    tagName: "HTML",
    scrollLeft: 0,
    scrollTop: 120,
    scrollHeight: 2000,
    clientHeight: 800,
    scrollWidth: 1280,
    clientWidth: 1280,
    parentElement: null,
    getRootNode: () => ({ host: null }),
  };
  const panel = {
    tagName: "DIV",
    id: "feed",
    scrollLeft: 15,
    scrollTop: 40,
    scrollHeight: 900,
    clientHeight: 300,
    scrollWidth: 400,
    clientWidth: 400,
    parentElement: page,
    getRootNode: () => ({ host: null }),
  };
  const fused = new Function(
    "window",
    "document",
    "getComputedStyle",
    `${w.SCROLLER_PATH_SOURCE}var scrollContextFn=${w.scrollContextFn.toString()};` +
      `return (${w.scrollOffsetsAndContextFn.toString()});`,
  )(
    { visualViewport: { offsetLeft: 0, offsetTop: 0 } },
    { scrollingElement: page, elementFromPoint: () => panel },
    () => ({ overflowX: "hidden", overflowY: "auto" }),
  )(100, 100);
  assert.equal(fused.context.hit, "DIV#feed");
  assert.deepEqual(fused.offsets, [
    ["visual-viewport", 0, 0],
    ["HTML/DIV#feed", 15, 40],
    ["page", 0, 120],
  ]);
  assert.deepEqual(fused.context.scrollers, [
    ["HTML/DIV#feed", 40, 600, 15, 0],
    ["page", 120, 1200, 0, 0],
  ]);
  const scriptWithTimeout = w.scrollEndScript(
    10,
    20,
    [["visual-viewport", 0, 0]],
    150,
  );
  assert.ok(scriptWithTimeout.includes("{settled:false,offsets:read("));
  assert.ok(scriptWithTimeout.includes(",150)"));
});

test("Batch 2: handleFillForm executes same-frame fields in 1 callFunctionOn batch and falls back on cross-frame error", async () => {
  const cdpCalls = [];
  const worker = loadWorker({
    "debugger.sendCommand": async (_target, method, params) => {
      cdpCalls.push({ method, params });
      if (method === "DOM.resolveNode") {
        return { object: { objectId: "node-" + params.backendNodeId } };
      }
      if (method === "Runtime.callFunctionOn") {
        if (String(params.functionDeclaration).includes("fillFormBatchFn")) {
          return {
            result: {
              value: [
                { ok: true, kind: "text" },
                { ok: true, kind: "select" },
                { ok: true, kind: "checkbox" },
              ],
            },
          };
        }
        return { result: { value: { ok: true, kind: "text" } } };
      }
      return {};
    },
  });
  const session = worker.makeSession();
  const tab = worker.makeTabState(1, "opened");
  tab.attached = true;
  tab.lastSnapshotEpoch = tab.domEpoch;
  session.tabs.set(1, tab);

  const res = crossRealm(
    await worker.handleFillForm(session, 1, {
      fields: [
        { ref: "e1", backendNodeId: 1, value: "Ada" },
        { ref: "e2", backendNodeId: 2, value: "Admin" },
        { ref: "e3", backendNodeId: 3, value: "true" },
      ],
    }),
  );
  assert.equal(res.filled, 3);
  assert.equal(
    cdpCalls.filter((c) => c.method === "Runtime.callFunctionOn").length,
    1,
    "all 3 same-frame fields filled in 1 CDP call",
  );

  // Cross-frame fallback: batch rejects (different JS world) -> serial calls succeed for each field.
  const crossCalls = [];
  const crossWorker = loadWorker({
    "debugger.sendCommand": async (_target, method, params) => {
      crossCalls.push({ method, params });
      if (method === "DOM.resolveNode") {
        return { object: { objectId: "node-" + params.backendNodeId } };
      }
      if (method === "Runtime.callFunctionOn") {
        if (String(params.functionDeclaration).includes("fillFormBatchFn")) {
          throw new Error(
            "Argument should belong to the same JavaScript world",
          );
        }
        return { result: { value: { ok: true, kind: "text" } } };
      }
      return {};
    },
  });
  const crossSess = crossWorker.makeSession();
  const crossTab = crossWorker.makeTabState(1, "opened");
  crossTab.attached = true;
  crossTab.lastSnapshotEpoch = crossTab.domEpoch;
  crossSess.tabs.set(1, crossTab);
  const crossRes = crossRealm(
    await crossWorker.handleFillForm(crossSess, 1, {
      fields: [
        { ref: "e1", backendNodeId: 1, value: "Ada" },
        { ref: "e2", backendNodeId: 2, value: "Lovelace" },
      ],
    }),
  );
  assert.equal(crossRes.filled, 2);
  assert.equal(
    crossCalls.filter((c) => c.method === "Runtime.callFunctionOn").length,
    3,
    "1 failed batch + 2 serial fallbacks",
  );
});

test("Batch 2: handleScreenshot uses native CDP clip.scale on unpinched 100%-zoom HiDPI viewports and keeps presenceKey", async () => {
  const cdpCalls = [];
  // Minimal valid 1280x720 PNG header (24 bytes: signature + IHDR length/type/w/h).
  const fakePng = Buffer.alloc(32);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(
    fakePng,
    0,
  );
  fakePng.writeUInt32BE(13, 8);
  fakePng.write("IHDR", 12, "ascii");
  fakePng.writeUInt32BE(1280, 16);
  fakePng.writeUInt32BE(720, 20);
  const fakePngB64 = fakePng.toString("base64");

  const worker = loadWorker({
    "tabs.get": async (id) => ({
      id,
      active: true,
      windowId: 1,
      url: "https://hidpi.test/",
      title: "HiDPI",
    }),
    "windows.get": async (id) => ({ id, state: "normal", focused: true }),
    "debugger.sendCommand": async (_target, method, params) => {
      cdpCalls.push({ method, params });
      if (method === "Page.getLayoutMetrics") {
        return {
          cssVisualViewport: { zoom: 1, clientWidth: 1280, clientHeight: 720 },
        };
      }
      if (method === "Runtime.evaluate") {
        if (String(params.expression).includes("devicePixelRatio")) {
          return {
            result: {
              value: {
                dpr: 2,
                sx: 0,
                sy: 50,
                href: "https://hidpi.test/",
                iw: 1280,
                ih: 720,
                vs: 1,
                vl: 0,
                vt: 0,
              },
            },
          };
        }
        return { result: { value: true } };
      }
      if (method === "Page.captureScreenshot") {
        return { data: params.format === "webp" ? "UklGRg==" : fakePngB64 };
      }
      return {};
    },
  });
  const session = worker.makeSession();
  const tab = worker.makeTabState(1, "opened");
  tab.attached = true;
  tab.presenceKey = "initial-key";
  tab.lastPresenceGen = session.commandGeneration;
  session.tabs.set(1, tab);

  const webp = crossRealm(
    await worker.handleScreenshot(session, 1, { format: "webp", quality: 75 }),
  );
  assert.equal(webp.mimeType, "image/webp");
  assert.equal(
    tab.presenceKey,
    "initial-key",
    "successful hide/show preserves presenceKey",
  );
  const cap = cdpCalls.find((c) => c.method === "Page.captureScreenshot");
  assert.equal(cap.params.format, "webp");
  assert.equal(cap.params.quality, 75);
  assert.equal(cap.params.optimizeForSpeed, true);
  assert.deepEqual(crossRealm(cap.params.clip), {
    x: 0,
    y: 50,
    width: 1280,
    height: 720,
    scale: 0.5,
  });
});

test("Batch 2: occlusionAt fuses containment, root, and tag inspection into 1 callFunctionOn and skips viewportState when passed", async () => {
  const cdpCalls = [];
  const worker = loadWorker({
    "debugger.sendCommand": async (_target, method, params) => {
      cdpCalls.push({ method, params });
      if (method === "DOM.getNodeForLocation") {
        return { backendNodeId: 99 };
      }
      if (method === "DOM.resolveNode") {
        return { object: { objectId: "hit-99" } };
      }
      if (method === "Runtime.callFunctionOn") {
        return {
          result: { value: { contained: false, root: false, tag: "div" } },
        };
      }
      return {};
    },
  });
  const occ = crossRealm(
    await worker.occlusionAt(1, 50, 50, 42, {
      view: {
        ok: true,
        dpr: 1,
        scale: 1,
        offsetX: 0,
        offsetY: 0,
        scrollX: 0,
        scrollY: 0,
      },
      targetObj: "target-42",
    }),
  );
  assert.equal(occ.occluded, true);
  assert.equal(occ.by.tag, "div");
  assert.equal(occ.by.root, false);
  assert.equal(
    cdpCalls.some((c) => c.method === "Runtime.evaluate"),
    false,
    "reuses passed view without calling viewportState",
  );
  assert.equal(
    cdpCalls.some((c) => c.method === "DOM.describeNode"),
    false,
    "skips DOM.describeNode when fused call returns tag and root",
  );
  assert.equal(
    cdpCalls.filter((c) => c.method === "DOM.resolveNode").length,
    1,
    "reuses targetObj and only resolves hit node",
  );
});

test("Batch 4: KEY_DEFS, keystrokeDefinition, horizontal scroll, sanitizeHeaders, compileSafeUrlRegex, and print options", () => {
  // F1-F12, CapsLock, ContextMenu in KEY_DEFS + keystrokeDefinition.
  assert.equal(w.KEY_DEFS.f1.key, "F1");
  assert.equal(w.KEY_DEFS.f12.keyCode, 123);
  assert.equal(w.KEY_DEFS.capslock.code, "CapsLock");
  assert.equal(w.KEY_DEFS.contextmenu.keyCode, 93);
  const upper = w.keystrokeDefinition("A");
  assert.equal(upper.def.text, "A");
  assert.ok(upper.modifiers > 0);
  assert.equal(w.keystrokeDefinition("\n").def.key, "Enter");
  assert.equal(w.keystrokeDefinition("\u{1F600}"), null);

  // Horizontal scroll direction, edge parsing, and scrollRoom along X/Y.
  assert.equal(w.scrollDirection("LEFT"), "left");
  assert.equal(w.scrollDirection("right"), "right");
  assert.equal(w.scrollEdge("TOP"), "top");
  assert.equal(w.scrollEdge("right"), "right");
  const ctx = { scrollers: [["page", 100, 500, 50, 300]] };
  assert.equal(w.scrollRoom(ctx, 200, 0), 400);
  assert.equal(w.scrollRoom(ctx, 0, 100), 250);
  assert.equal(w.scrollRoom(ctx, 0, -100), 50);

  // Header sanitization redacts sensitive auth/cookie/token headers.
  const clean = crossRealm(
    w.sanitizeHeaders({
      Authorization: "Bearer super-secret",
      Cookie: "sid=abc",
      "Set-Cookie": "sid=xyz",
      "X-API-Key": "k-123",
      "X-CSRF-Token": "tok",
      "Content-Type": "application/json",
    }),
  );
  assert.equal(clean.Authorization, "[redacted]");
  assert.equal(clean.Cookie, "[redacted]");
  assert.equal(clean["Set-Cookie"], "[redacted]");
  assert.equal(clean["X-API-Key"], "[redacted]");
  assert.equal(clean["X-CSRF-Token"], "[redacted]");
  assert.equal(clean["Content-Type"], "application/json");

  // ReDoS-safe linear-time Thompson NFA url_regex validation & matching.
  const re = w.compileSafeUrlRegex("/items/[0-9]+$");
  assert.equal(re.test("https://a.test/items/42"), true);
  assert.equal(re.test("https://a.test/ITEMS/999"), true);
  assert.equal(re.test("https://a.test/items/42/edit"), false);
  const anchored = w.compileSafeUrlRegex(
    "^https://(?:app|api)\\.example\\.com/v\\d+/orders/[^/]{2,6}\\?ok=1$",
  );
  assert.equal(
    anchored.test("https://API.example.com/v2/orders/ab12?ok=1"),
    true,
  );
  assert.equal(
    anchored.test(
      "https://evil.test/?next=https://app.example.com/v1/orders/ab?ok=1",
    ),
    false,
  );
  assert.equal(
    anchored.test("https://app.example.com/v1/orders/abcdefg?ok=1"),
    false,
  );
  assert.throws(() => w.compileSafeUrlRegex("(a+)+$"), /nested quantifiers/i);
  assert.throws(() => w.compileSafeUrlRegex("(a)\\1"), /backreferences/i);
  assert.throws(() => w.compileSafeUrlRegex("(?=foo)"), /Invalid url_regex/i);
  assert.throws(() => w.compileSafeUrlRegex("[a-z"), /Invalid url_regex/i);
  assert.throws(() => w.compileSafeUrlRegex("a{1,200}"), /Invalid url_regex/i);

  // Print options: margins, header/footer templates, prefer_css_page_size.
  const printOpts = crossRealm(
    w.printPageOptions({
      margin_top: 0.5,
      margin_bottom: 0.75,
      margin_left: 0.25,
      margin_right: 0.25,
      display_header_footer: true,
      header_template: "<span>Header</span>",
      footer_template: "<span>Footer</span>",
      prefer_css_page_size: true,
    }),
  );
  assert.equal(printOpts.marginTop, 0.5);
  assert.equal(printOpts.marginBottom, 0.75);
  assert.equal(printOpts.displayHeaderFooter, true);
  assert.equal(printOpts.preferCSSPageSize, true);
});

test("Batch 4: open Shadow DOM piercing in pageReadFn, resolveFileInputFrom, and domChangesFn", () => {
  // 1. resolveFileInputFrom finds a file input inside a child shadowRoot and climbs across a host.
  const hiddenFileInput = { tagName: "INPUT", type: "file" };
  const innerShadow = {
    querySelectorAll: (sel) =>
      sel === 'input[type="file"]' ? [hiddenFileInput] : [],
  };
  const buttonInShadow = {
    tagName: "BUTTON",
    parentElement: null,
    getRootNode: () => ({ host: shadowHost }),
    querySelectorAll: () => [],
  };
  const shadowHost = {
    tagName: "MY-UPLOADER",
    shadowRoot: innerShadow,
    parentElement: null,
    getRootNode: () => ({ host: null }),
    querySelectorAll: () => [],
  };
  const foundFromHost = w.resolveFileInputFrom(shadowHost);
  assert.equal(foundFromHost.input, hiddenFileInput);
  const foundFromChild = w.resolveFileInputFrom(buttonInShadow);
  assert.equal(foundFromChild.input, hiddenFileInput);

  // 2. pageReadFn pierces open shadow roots for selector and mode:"main".
  const shadowArticle = {
    innerText: "Shadow article body",
    outerHTML: "<article>Shadow</article>",
  };
  const hostEl = {
    shadowRoot: {
      querySelector: (s) => (s === ".inside-shadow" ? shadowArticle : null),
      querySelectorAll: (s) => (s.includes("article") ? [shadowArticle] : []),
    },
  };
  const fakeDoc = {
    body: { innerText: "Light" },
    documentElement: { outerHTML: "<html>Light</html>" },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createTreeWalker: (root) => {
      let sent = false;
      return {
        nextNode: () => {
          if (root === fakeDoc && !sent) {
            sent = true;
            return hostEl;
          }
          return null;
        },
      };
    },
  };
  const runRead = new Function(
    "document",
    "NodeFilter",
    `return (${w.pageReadFn.toString()});`,
  )(fakeDoc, { SHOW_ELEMENT: 1 });
  const selRes = crossRealm(
    runRead("text", "selector", ".inside-shadow", 0, 1000, []),
  );
  assert.equal(selRes.content, "Shadow article body");
  const mainRes = crossRealm(runRead("text", "main", "", 0, 1000, []));
  assert.equal(mainRes.content, "Shadow article body");

  // 3. domChangesFn observes both document and existing open shadow roots.
  const observedTargets = [];
  // Not through `children`, which would leave the page a collection for each element.
  const element = (inside = [], shadowRoot = null) => {
    inside.forEach((each, i) => {
      each.nextElementSibling = inside[i + 1] || null;
    });
    return {
      id: "",
      shadowRoot,
      firstElementChild: inside[0] || null,
      get children() {
        throw new Error("a collection was made");
      },
    };
  };
  const innermostShadow = element();
  const existingShadow = element([element(), element([], innermostShadow)]);
  const fakeWin = {};
  const fakeChangesDoc = {
    documentElement: element([element(), element([], existingShadow)]),
    activeElement: null,
    getElementsByTagName: () => [],
  };
  class FakeObserver {
    constructor(cb) {
      this.cb = cb;
    }
    observe(target) {
      observedTargets.push(target);
    }
  }
  new Function(
    "window",
    "document",
    "performance",
    "MutationObserver",
    `(${w.domChangesFn.toString()})();`,
  )(fakeWin, fakeChangesDoc, { now: () => 100 }, FakeObserver);
  assert.equal(observedTargets.includes(fakeChangesDoc), true);
  assert.equal(observedTargets.includes(existingShadow), true);
  assert.equal(observedTargets.includes(innermostShadow), true);
});

test("a pause in the page ends with the next change in it, and not before it has rested", async () => {
  let now = 0;
  let timers = [];
  const pass = async (ms) => {
    const until = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      if (!timers.length || timers[0].at > until) {
        now = until;
        break;
      }
      const { at, run } = timers.shift();
      now = at;
      run();
    }
    await Promise.resolve();
  };
  const page = () => {
    let changed = null;
    const window = {};
    const element = (style) => ({
      id: "",
      parentNode: null,
      host: null,
      style,
    });
    new Function(
      "window",
      "document",
      "performance",
      "MutationObserver",
      `(${w.domChangesFn.toString()})();`,
    )(window, { documentElement: null }, { now: () => now }, function (heard) {
      changed = heard;
      this.observe = () => {};
    });
    const text = { type: "characterData", target: element(null) };
    return {
      window,
      write: () => changed([text]),
      // An element shown by its style, which does not count as a change of the page.
      show: () => {
        const target = element({ display: "block" });
        changed([{ type: "attributes", attributeName: "style", target }]);
      },
      // What the pause ended with, and after how long, once @p ms have passed.
      pause: (...args) => {
        const began = now;
        const got = {};
        new Function(
          "window",
          "setTimeout",
          `return (${w.awaitChangeFn.toString()})(${JSON.stringify(args).slice(1, -1)});`,
        )(window, (run, ms) => timers.push({ at: now + ms, run })).then(
          (said) => Object.assign(got, said, { after: now - began }),
        );
        return got;
      },
    };
  };
  const p = page();
  // Nothing changes: the whole of it.
  let got = p.pause(200, 10, null);
  await pass(199);
  assert.deepEqual(got, {});
  await pass(1);
  assert.deepEqual(got, { total: 0, changed: false, after: 200 });
  for (const change of [p.write, p.show]) {
    // A change ends it, and one that came before it ends it once it has rested.
    const { total } = got;
    got = p.pause(200, 10, total);
    await pass(60);
    change();
    await pass(0);
    assert.deepEqual(got, { total: total + 1, changed: true, after: 60 });
    got = p.pause(200, 40, total);
    await pass(39);
    assert.deepEqual(got, {});
    await pass(1);
    assert.deepEqual(got, { total: total + 1, changed: true, after: 40 });
  }
  // What the last pause was to be told of is not told to the next, nor kept.
  timers = [];
  const first = p.pause(1000, 0, 2);
  const second = p.pause(1000, 0, 2);
  await pass(0);
  p.write();
  await pass(0);
  assert.deepEqual([first.changed, second.changed], [undefined, true]);
  // A page that has no counter, or one of its own making, is given the whole of the time.
  for (const own of [
    undefined,
    {},
    { total: () => "?", changedSince: (_seen, tell) => tell() },
  ]) {
    timers = [];
    const odd = page();
    Object.defineProperty(odd, "window", { value: {} });
    const got2 = {};
    new Function(
      "window",
      "setTimeout",
      `return (${w.awaitChangeFn.toString()})(50, 10, null);`,
    )({ __chrome_control_mcp_changes__: own }, (run, ms) =>
      timers.push({ at: now + ms, run }),
    ).then((said) => Object.assign(got2, said));
    await pass(49);
    assert.deepEqual(got2, {});
    await pass(1);
    assert.deepEqual(got2, { total: null, changed: false });
  }
});

test("browser_network says why a body is gone, and which request replaced it", async () => {
  let failure =
    '{"code":-32000,"message":"No resource with given identifier found"}';
  const worker = loadWorker({
    "debugger.sendCommand": async (_target, method) => {
      if (method === "Network.getResponseBody") {
        throw new Error(failure);
      }
      return {};
    },
  });
  const session = worker.makeSession();
  holdAttached(session, 1);
  const tab = session.tabs.get(1);
  const sent = (request_id, url, method = "GET") => ({
    request_id,
    url,
    method,
    status: 200,
  });
  tab.networkEntries.push(
    sent("1.1", "https://shop.test/api/cart"),
    sent("1.2", "https://shop.test/api/user"),
    sent("2.1", "https://shop.test/api/cart"),
    sent("2.2", "https://shop.test/api/cart", "POST"),
  );
  const ask = async (request_id) =>
    crossRealm(await worker.handleNetwork(session, 1, { request_id }));

  const replaced = await ask("1.1");
  assert.match(replaced.body_unavailable, /no longer holds this body/);
  assert.equal(replaced.newest_request_id, "2.1");
  assert.equal(replaced.body, undefined);
  // Nothing newer to point at, and another method is another request.
  assert.equal((await ask("1.2")).newest_request_id, undefined);
  assert.equal((await ask("2.1")).newest_request_id, undefined);
  // Any other reason is passed on as Chrome gave it.
  failure = "Request content was evicted";
  assert.equal((await ask("1.2")).body_unavailable, failure);
});

test("Batch 4: handleWaitFor (any, response_url, url_regex, visible), handleNetwork detail, handleEmulate extended, handlePressKey state, and downloads", async () => {
  const cdpCalls = [];
  const dlCalls = [];
  const worker = loadWorker({
    "debugger.sendCommand": async (_target, method, params) => {
      cdpCalls.push({ method, params });
      if (method === "Network.getResponseBody") {
        return { body: '{"ok":true}', base64Encoded: false };
      }
      if (method === "Runtime.evaluate") {
        if (String(params.expression).includes("activeElement")) {
          return { result: { value: { tag: "input", id: "q" } } };
        }
        return { result: { value: { matched: false } } };
      }
      return {};
    },
    "tabs.get": async (id) => ({
      id,
      windowId: 1,
      index: 0,
      url: "https://shop.test/orders/99",
      title: "Order 99",
      active: true,
    }),
    "downloads.search": async ({ id }) => [
      {
        id,
        state: "complete",
        filename: "C:\\Downloads\\export.csv",
        fileSize: 512,
        url: "https://shop.test/export.csv",
        mime: "text/csv",
      },
    ],
    "downloads.download": async (opts) => {
      dlCalls.push(opts);
      return 77;
    },
  });
  const session = worker.makeSession();
  const tab = worker.makeTabState(10, "opened");
  tab.attached = true;
  tab.networkInstrumented = true;
  tab.lastActionStartedMs = Date.now() - 500;
  tab.networkEntries.push({
    request_id: "req-9",
    method: "POST",
    url: "https://shop.test/api/checkout",
    type: "Fetch",
    status: 201,
    ms: 42,
    timestamp_ms: Date.now(),
  });
  tab.networkDetails.set("req-9", {
    request_headers: {
      Authorization: "[redacted]",
      Accept: "application/json",
    },
    response_headers: { "Content-Type": "application/json" },
    status_text: "Created",
    protocol: "h2",
  });
  session.tabs.set(10, tab);

  // 1. wait_for any([...]) matches response_url + response_status immediately.
  const waitAny = crossRealm(
    await worker.handleWaitFor(session, 10, {
      any: [
        { selector: ".missing", visible: true },
        { response_url: "/api/checkout", response_status: 201 },
      ],
      timeout_ms: 500,
    }),
  );
  assert.equal(waitAny.satisfied, true);
  assert.equal(waitAny.matched_index, 1);

  // 2. wait_for url_regex matches tab URL.
  const waitRegex = crossRealm(
    await worker.handleWaitFor(session, 10, {
      url_regex: "/orders/[0-9]+$",
      timeout_ms: 500,
    }),
  );
  assert.equal(waitRegex.satisfied, true);

  // 3. handleNetwork(request_id) returns sanitized headers and body.
  const netDetail = crossRealm(
    await worker.handleNetwork(session, 10, { request_id: "req-9" }),
  );
  assert.equal(netDetail.ok, true);
  assert.equal(netDetail.request_headers.Authorization, "[redacted]");
  assert.equal(netDetail.body, '{"ok":true}');

  // 4. handleEmulate extended overrides + clean reset of every enabled flag.
  const emu = crossRealm(
    await worker.handleEmulate(session, 10, {
      color_scheme: "dark",
      reduced_motion: "reduce",
      media: "print",
      geolocation: { latitude: 40.7, longitude: -74.0, accuracy: 50 },
      timezone_id: "America/New_York",
      locale: "en-US",
      network_preset: "slow_3g",
      cpu_throttle: 4,
    }),
  );
  assert.equal(emu.ok, true);
  assert.equal(emu.applied.color_scheme, "dark");
  assert.equal(emu.applied.cpu_throttle, 4);
  const reset = crossRealm(
    await worker.handleEmulate(session, 10, { reset: true }),
  );
  assert.equal(reset.reset, true);
  assert.ok(
    cdpCalls.some((c) => c.method === "Emulation.clearGeolocationOverride"),
  );
  assert.ok(
    cdpCalls.some(
      (c) =>
        c.method === "Emulation.setCPUThrottlingRate" && c.params.rate === 1,
    ),
  );

  // 5. handlePressKey state:"down" tracks heldKeys and state:"up" clears it.
  const downRes = crossRealm(
    await worker.handlePressKey(session, 10, { keys: "F5", state: "down" }),
  );
  assert.equal(downRes.state, "down");
  assert.equal(tab.heldKeys.has("F5"), true);
  const upRes = crossRealm(
    await worker.handlePressKey(session, 10, { keys: "F5", state: "up" }),
  );
  assert.equal(upRes.state, "up");
  assert.equal(tab.heldKeys.has("F5"), false);

  // 6. Session-scoped download tracking: list + wait + reject untracked IDs.
  session.trackedDownloads.set(55, {
    id: 55,
    url: "https://shop.test/export.csv",
    filename: "export.csv",
    mime: "text/csv",
    state: "in_progress",
    startedAt: Date.now(),
  });
  const dlList = crossRealm(
    await worker.handleDownload(session, 10, { action: "list" }),
  );
  assert.equal(dlList.downloads.length, 1);
  assert.equal(dlList.downloads[0].id, 55);
  const dlWait = crossRealm(
    await worker.handleDownload(session, 10, {
      action: "wait",
      download_id: 55,
    }),
  );
  assert.equal(dlWait.ok, true);
  assert.equal(dlWait.path, "C:\\Downloads\\export.csv");
  await assert.rejects(
    () =>
      worker.handleDownload(session, 10, { action: "wait", download_id: 999 }),
    /not a download tracked by this session/i,
  );
  assert.equal(dlCalls.length, 0);
});

test("Batch 5 v1.18: flattenFrameTree, filterSnapshotToFrame, and iframe ref extraction", () => {
  const snapshot = {
    strings: [
      "",
      "MAIN-FRAME",
      "SUB-FRAME",
      "IFRAME",
      "title",
      "Checkout Widget",
      "src",
      "https://pay.test/form",
    ],
    documents: [
      {
        frameId: 1,
        nodes: {
          nodeName: [3],
          backendNodeId: [401],
          attributes: [[4, 5, 6, 7]],
        },
      },
      {
        frameId: 2,
        nodes: {
          nodeName: [],
          backendNodeId: [],
          attributes: [],
        },
      },
    ],
  };
  const extracted = w.extractSnapshotMediaAndFileInputs(snapshot, []);
  assert.equal(extracted.iframeNodes.length, 1);
  assert.equal(extracted.iframeNodes[0].role, "iframe");
  assert.equal(extracted.iframeNodes[0].name, "Checkout Widget");
  assert.equal(extracted.iframeNodes[0].backendNodeId, 401);

  const filtered = w.filterSnapshotToFrame(snapshot, "SUB-FRAME");
  assert.equal(filtered.documents.length, 1);
  assert.equal(filtered.documents[0].frameId, 2);

  const rootTree = {
    frame: {
      id: "MAIN-FRAME",
      url: "https://app.test/",
      securityOrigin: "https://app.test",
    },
    childFrames: [
      {
        frame: {
          id: "SAME-FRAME",
          parentId: "MAIN-FRAME",
          url: "https://app.test/embed",
          securityOrigin: "https://app.test",
          name: "sidebar",
        },
        childFrames: [],
      },
      {
        frame: {
          id: "OOPIF-1",
          parentId: "MAIN-FRAME",
          url: "https://pay.test/form",
          securityOrigin: "https://pay.test",
          name: "payment",
        },
        childFrames: [],
      },
    ],
  };
  const childSessions = new Map([
    [
      "OOPIF-1",
      {
        sessionId: "sess-oopif-1",
        frameId: "OOPIF-1",
        url: "https://pay.test/form",
        origin: "https://pay.test",
      },
    ],
  ]);
  const listed = w.flattenFrameTree(rootTree, childSessions, null, 100);
  assert.equal(listed.count, 3);
  assert.equal(listed.frames[0].cross_origin, false);
  assert.equal(listed.frames[0].oopif, false);
  assert.equal(listed.frames[1].frame_id, "SAME-FRAME");
  assert.equal(listed.frames[1].cross_origin, false);
  assert.equal(listed.frames[1].oopif, false);
  assert.equal(listed.frames[2].frame_id, "OOPIF-1");
  assert.equal(listed.frames[2].cross_origin, true);
  assert.equal(listed.frames[2].oopif, true);
  assert.equal(listed.frames[2].name, "payment");
});

test("Batch 5 v1.18: OOPIF Target.attachedToTarget, listFrames, snapshot, read, and child-session routing", async () => {
  const cdpCalls = [];
  let debuggerEventListener = null;
  const worker = loadWorkerFrom(
    [
      "makeSession",
      "makeTabState",
      "globalThis",
      "handleListFrames",
      "captureSnapshot",
      "handleRead",
      "dispatchCommand",
    ],
    {
      "tabs.get": async (id) => ({
        id,
        windowId: 1,
        url: "https://app.test/",
        title: "App",
      }),
      "debugger.onEvent.addListener": (fn) => {
        debuggerEventListener = fn;
      },
      "debugger.sendCommand": async (target, method, params) => {
        cdpCalls.push({
          tabId: target.tabId,
          sessionId: target.sessionId || null,
          method,
          params,
        });
        if (method === "Page.getFrameTree") {
          if (target.sessionId === "sess-pay") {
            return {
              frameTree: {
                frame: {
                  id: "OOPIF-PAY",
                  url: "https://pay.test/card",
                  securityOrigin: "https://pay.test",
                  name: "card-frame",
                },
                childFrames: [],
              },
            };
          }
          return {
            frameTree: {
              frame: {
                id: "MAIN-1",
                url: "https://app.test/",
                securityOrigin: "https://app.test",
              },
              childFrames: [
                {
                  frame: {
                    id: "OOPIF-PAY",
                    parentId: "MAIN-1",
                    url: "https://pay.test/card",
                    securityOrigin: "https://pay.test",
                    name: "card-frame",
                  },
                  childFrames: [],
                },
              ],
            },
          };
        }
        if (method === "DOMSnapshot.captureSnapshot") {
          return {
            strings: ["", "BUTTON"],
            documents: [
              {
                documentURL: 0,
                nodes: {
                  nodeName: [1],
                  backendNodeId: [501],
                  attributes: [[]],
                  parentIndex: [-1],
                },
                layout: {
                  nodeIndex: [0],
                  bounds: [[10, 10, 120, 36]],
                  styles: [[]],
                },
              },
            ],
          };
        }
        if (method === "Accessibility.getFullAXTree") {
          return {
            nodes: [
              {
                nodeId: "1",
                role: { value: "button" },
                name: { value: "Confirm Payment" },
                backendDOMNodeId: 501,
                properties: [],
              },
            ],
          };
        }
        if (method === "Runtime.evaluate") {
          if (params.expression.includes("visualViewport")) {
            return {
              result: {
                value: {
                  dpr: 1,
                  sx: 0,
                  sy: 0,
                  href: "https://pay.test/card",
                  iw: 400,
                  ih: 200,
                  vs: 1,
                  vl: 0,
                  vt: 0,
                },
              },
            };
          }
          return {
            result: { value: { content: "Card number input", total: 17 } },
          };
        }
        if (method === "DOM.resolveNode") {
          return { object: { objectId: "obj-501" } };
        }
        if (method === "Runtime.callFunctionOn") {
          return { result: { value: { ok: true, value: "4111" } } };
        }
        return {};
      },
    },
  );
  const session = worker.makeSession();
  const tab = worker.makeTabState(20, "opened");
  tab.attached = true;
  tab.lastPresenceGen = session.commandGeneration;
  session.tabs.set(20, tab);
  session.currentTabId = 20;
  worker.globalThis.sessions.add(session);

  // Simulate Chrome attaching a cross-origin OOPIF target.
  assert.equal(typeof debuggerEventListener, "function");
  debuggerEventListener({ tabId: 20 }, "Target.attachedToTarget", {
    sessionId: "sess-pay",
    targetInfo: {
      targetId: "OOPIF-PAY",
      type: "iframe",
      url: "https://pay.test/card",
    },
  });
  assert.equal(tab.childSessions.has("OOPIF-PAY"), true);

  // 1. browser_frames reports both main and attached OOPIF frames.
  const framesRes = crossRealm(await worker.handleListFrames(session, 20));
  assert.equal(framesRes.count, 2);
  assert.equal(framesRes.frames[1].frame_id, "OOPIF-PAY");
  assert.equal(framesRes.frames[1].oopif, true);
  assert.equal(framesRes.frames[1].cross_origin, true);

  // 2. Snapshot targeting OOPIF-PAY routes CDP calls with sessionId:"sess-pay".
  const snapRes = crossRealm(
    await worker.captureSnapshot(session, 20, { frame_id: "OOPIF-PAY" }),
  );
  assert.equal(snapRes.frameId, "OOPIF-PAY");
  assert.equal(snapRes.url, "https://pay.test/card");
  assert.equal(snapRes.nodes.length, 1);
  assert.equal(snapRes.nodes[0].name, "Confirm Payment");
  assert.ok(
    cdpCalls.some(
      (c) =>
        c.sessionId === "sess-pay" &&
        c.method === "Accessibility.getFullAXTree",
    ),
  );

  // 3. browser_read(frame_id:"OOPIF-PAY") evaluates inside the OOPIF session.
  const readRes = crossRealm(
    await worker.handleRead(session, 20, { frame_id: "OOPIF-PAY" }),
  );
  assert.equal(readRes.frame_id, "OOPIF-PAY");
  assert.equal(readRes.content, "Card number input");

  // 4. dispatchCommand for getValue with frame_id routes through child session.
  const valRes = crossRealm(
    await worker.dispatchCommand(session, "getValue", {
      tab_id: 20,
      frame_id: "OOPIF-PAY",
      backendNodeId: 501,
    }),
  );
  assert.equal(valRes.ok, true);
  assert.ok(
    cdpCalls.some(
      (c) => c.sessionId === "sess-pay" && c.method === "DOM.resolveNode",
    ),
  );

  // 5. OOPIF navigation bumps only child.domEpoch and fails closed on stale ref.
  debuggerEventListener(
    { tabId: 20, sessionId: "sess-pay" },
    "Page.frameNavigated",
    { frame: { id: "OOPIF-PAY", url: "https://pay.test/done" } },
  );
  assert.equal(tab.domEpoch, 0, "main frame epoch unchanged");
  await assert.rejects(
    () =>
      worker.dispatchCommand(session, "getValue", {
        tab_id: 20,
        frame_id: "OOPIF-PAY",
        backendNodeId: 501,
      }),
    /iframe changed|no snapshot of frame/i,
  );

  // 6. Detaching the OOPIF cleans up childSessions and rejects unknown frame_id.
  debuggerEventListener({ tabId: 20 }, "Target.detachedFromTarget", {
    sessionId: "sess-pay",
    targetId: "OOPIF-PAY",
  });
  assert.equal(tab.childSessions.has("OOPIF-PAY"), false);
});

test("Batch 6 v1.18: origin policy matching, intersective managed+server merge, and popup message handlers", async () => {
  const managed = w.parseOriginPolicy({
    allowedOrigins: ["https://*.corp.test", "http://localhost:*"],
    blockedOrigins: ["https://vault.corp.test"],
  });
  const merged = w.mergeOriginPolicies(managed, {
    allowed: ["https://app.corp.test", "https://other.example.com"],
  });
  // Intersection of allowlists permits only https://app.corp.test.
  assert.equal(w.checkOriginPolicy("https://app.corp.test/dash", merged), null);
  assert.match(
    w.checkOriginPolicy("https://api.corp.test/v1", merged),
    /allowlist/i,
  );
  assert.match(
    w.checkOriginPolicy("https://vault.corp.test/keys", merged),
    /blocked/i,
  );
  // Malformed managed rule fails closed.
  const bad = w.parseOriginPolicy({ allowedOrigins: ["https://*"] });
  assert.equal(bad.failClosed, true);
  assert.match(
    w.checkOriginPolicy("https://app.corp.test", w.mergeOriginPolicies(bad)),
    /failing closed/i,
  );

  // Runtime message listener serves popupStatus, popupTogglePause, popupReleaseAll,
  // and dispatchCommand enforces managed + server origin_policy.
  let messageListener = null;
  const worker = loadWorkerFrom(
    ["makeSession", "makeTabState", "globalThis", "dispatchCommand"],
    {
      "runtime.id": "test-ext-id",
      "storage.managed.get": () =>
        Promise.resolve({
          allowedOrigins: ["https://allowed.test"],
          blockedOrigins: ["https://blocked.test"],
          disableUpdates: true,
        }),
      "storage.local.set": () => Promise.resolve(),
      "runtime.onMessage.addListener": (fn) => {
        messageListener = fn;
      },
      "tabs.get": async (id) => ({
        id,
        windowId: 1,
        url:
          id === 31 ? "https://blocked.test/secret" : "https://allowed.test/",
        title: "Test",
      }),
    },
  );
  await new Promise((r) => {
    setTimeout(r, 20);
  });
  assert.equal(typeof messageListener, "function");

  const session = worker.makeSession();
  session.serverId = "4242";
  session.label = "Cursor";
  const blockedTab = worker.makeTabState(31, "opened");
  blockedTab.attached = true;
  session.tabs.set(31, blockedTab);
  session.currentTabId = 31;
  worker.globalThis.sessions.add(session);

  // Navigate to blocked origin and snapshot of already-open blocked tab are both refused.
  await assert.rejects(
    () =>
      worker.dispatchCommand(session, "navigate", {
        tab_id: 31,
        url: "https://blocked.test/login",
      }),
    /blocked/i,
  );
  await assert.rejects(
    () => worker.dispatchCommand(session, "snapshot", { tab_id: 31 }),
    /blocked/i,
  );

  // Popup status reports connected session, tab count, and managed policy flags.
  const status = await new Promise((resolve) => {
    messageListener(
      { type: "chrome_control_mcp.popupStatus" },
      { id: "test-ext-id" },
      resolve,
    );
  });
  assert.equal(status.paused, false);
  assert.equal(status.managedPolicy.active, true);
  assert.equal(status.managedPolicy.allowedCount, 1);
  assert.equal(status.managedPolicy.blockedCount, 1);
  assert.equal(status.managedPolicy.disableUpdates, true);
  assert.equal(status.sessions.length, 1);
  assert.equal(status.sessions[0].label, "Cursor");
  assert.equal(status.sessions[0].tabs, 1);

  // Popup pause toggle pauses and resumes cleanly.
  const toggled = await new Promise((resolve) => {
    messageListener(
      { type: "chrome_control_mcp.popupTogglePause" },
      { id: "test-ext-id" },
      resolve,
    );
  });
  assert.equal(toggled.ok, true);
  assert.equal(toggled.paused, true);
});

test("v1.18.1 P1 & P2: viewport-first capture budget, placeholder extraction, and sibling nesting after dropped containers", () => {
  // P2: Siblings whose wrapper containers are dropped must keep identical depth (never nest under
  // the preceding sibling even when the second sibling sits deeper in the raw AX tree).
  const p2Ax = {
    nodes: [
      {
        nodeId: "root",
        role: { value: "RootWebArea" },
        name: { value: "MDN" },
        childIds: ["logoWrap", "navOuter"],
      },
      {
        nodeId: "logoWrap",
        role: { value: "generic" },
        name: { value: "" },
        childIds: ["logoLink"],
      },
      {
        nodeId: "logoLink",
        role: { value: "link" },
        name: { value: "MDN" },
        backendDOMNodeId: 10,
        childIds: [],
      },
      {
        nodeId: "navOuter",
        role: { value: "generic" },
        name: { value: "" },
        childIds: ["navInner"],
      },
      {
        nodeId: "navInner",
        role: { value: "generic" },
        name: { value: "" },
        childIds: ["nav"],
      },
      {
        nodeId: "nav",
        role: { value: "navigation" },
        name: { value: "Main" },
        backendDOMNodeId: 11,
        childIds: ["navLink"],
      },
      {
        nodeId: "navLink",
        role: { value: "link" },
        name: { value: "HTML" },
        backendDOMNodeId: 12,
        childIds: [],
      },
    ],
  };
  const p2Bounds = new Map([
    [10, { x: 10, y: 10, width: 60, height: 24 }],
    [11, { x: 100, y: 10, width: 400, height: 24 }],
    [12, { x: 110, y: 10, width: 50, height: 24 }],
  ]);
  const p2Built = crossRealm(w.buildNodes(p2Ax, p2Bounds, new Map()));
  const byName = new Map(p2Built.nodes.map((n) => [n.name, n]));
  const rootNode = p2Built.nodes.find((n) => n.role === "rootwebarea");
  assert.equal(rootNode.depth, 0);
  // logoLink ("MDN" link) and nav ("Main") are both depth 1 children of root; nav must NOT be depth 2.
  const mdnLink = p2Built.nodes.find(
    (n) => n.role === "link" && n.name === "MDN",
  );
  assert.equal(mdnLink.depth, 1);
  assert.equal(byName.get("Main").depth, mdnLink.depth);
  assert.equal(byName.get("HTML").depth, 2);

  // P1: On a large page exceeding MAX_CAPTURE_NODES, visible elements late in DOM order (e.g.
  // MDN's left sidebar filter input) and their placeholder + landmark ancestor are preserved first.
  const childIds = [];
  const axNodes = [
    {
      nodeId: "root",
      role: { value: "RootWebArea" },
      name: { value: "Docs" },
      childIds,
    },
  ];
  const bounds = new Map();
  const placed = new Map();
  const offCount = w.MAX_CAPTURE_NODES + 400;
  for (let i = 0; i < offCount; i += 1) {
    const id = "off-" + i;
    const backend = 1000 + i;
    childIds.push(id);
    axNodes.push({
      nodeId: id,
      role: { value: "link" },
      name: { value: "Offscreen Item " + i },
      backendDOMNodeId: backend,
      childIds: [],
    });
    bounds.set(backend, { x: 300, y: 3000 + i * 24, width: 120, height: 20 });
    placed.set(backend, null);
  }
  childIds.push("sidebar");
  axNodes.push(
    {
      nodeId: "sidebar",
      role: { value: "complementary" },
      name: { value: "Sidebar" },
      backendDOMNodeId: 9001,
      childIds: ["filterInput", "sidebarItem"],
    },
    {
      nodeId: "filterInput",
      role: { value: "textbox" },
      name: { value: "" },
      backendDOMNodeId: 9002,
      childIds: [],
    },
    {
      nodeId: "sidebarItem",
      role: { value: "link" },
      name: { value: "<iframe>" },
      backendDOMNodeId: 9003,
      childIds: [],
    },
  );
  bounds.set(9001, { x: 0, y: 80, width: 260, height: 600 });
  bounds.set(9002, { x: 16, y: 100, width: 220, height: 32 });
  bounds.set(9003, { x: 16, y: 150, width: 220, height: 24 });
  placed.set(9001, null);
  placed.set(9002, null);
  placed.set(9003, null);

  const placeholderSnapshot = {
    strings: ["", "placeholder", "Filter"],
    documents: [
      {
        nodes: {
          backendNodeId: [9002],
          attributes: [[1, 2]],
        },
      },
    ],
  };
  const placeholders = w.buildPlaceholderMap(placeholderSnapshot);
  assert.equal(placeholders.get(9002), "Filter");

  const viewport = {
    rect: { x: 0, y: 0, width: 1567, height: 704 },
    placed,
  };
  const built = crossRealm(
    w.buildNodes({ nodes: axNodes }, bounds, new Map(), viewport, placeholders),
  );
  assert.equal(built.truncated, true);
  assert.equal(built.nodes.length, w.MAX_CAPTURE_NODES);
  const filterNode = built.nodes.find((n) => n.backendNodeId === 9002);
  assert.ok(
    filterNode,
    "on-screen sidebar filter input must survive truncation",
  );
  assert.equal(filterNode.placeholder, "Filter");
  const sidebarNode = built.nodes.find((n) => n.backendNodeId === 9001);
  assert.ok(sidebarNode, "ancestor landmark of visible input must survive");
  assert.equal(filterNode.depth, sidebarNode.depth + 1);
  assert.ok(
    built.nodes.some((n) => n.backendNodeId === 9003),
    "visible sidebar link must survive truncation",
  );
});

test("v1.18.1 P4 & P5: browser_frames URL shortening, full_urls, parent_frame_id fallback, and srcdoc inherited origin", () => {
  const longQuery = "state=" + "A".repeat(650);
  const longUrl = "https://abc.mdnplay.dev/runner.html?" + longQuery;
  const shortened = crossRealm(w.shortenFrameUrl(longUrl, false));
  assert.equal(shortened.shortened, true);
  assert.ok(
    shortened.url.startsWith("https://abc.mdnplay.dev/runner.html?state="),
  );
  assert.ok(shortened.url.endsWith("\u2026"));
  assert.ok(shortened.url.length < 130);

  const full = crossRealm(w.shortenFrameUrl(longUrl, true));
  assert.equal(full.shortened, false);
  assert.equal(full.url, longUrl);

  const rootTree = {
    frame: {
      id: "MAIN-1",
      url: "https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe",
      securityOrigin: "https://developer.mozilla.org",
    },
    childFrames: [
      {
        frame: {
          id: "SRCDOC-MAIN",
          parentId: "MAIN-1",
          url: "about:srcdoc",
          securityOrigin: "://",
        },
        childFrames: [],
      },
    ],
  };
  const childSessions = new Map([
    [
      "RUNNER-1",
      {
        sessionId: "sess-runner",
        frameId: "RUNNER-1",
        parentFrameId: "", // simulates top-level OOPIF attached without parentFrameId
        url: longUrl,
        origin: "https://abc.mdnplay.dev",
      },
    ],
  ]);
  const childTrees = new Map([
    [
      "RUNNER-1",
      {
        frame: {
          id: "RUNNER-1",
          url: longUrl,
          securityOrigin: "https://abc.mdnplay.dev",
        },
        childFrames: [
          {
            frame: {
              id: "SRCDOC-RUNNER",
              parentId: "RUNNER-1",
              url: "about:srcdoc",
              securityOrigin: "://",
            },
            childFrames: [],
          },
        ],
      },
    ],
  ]);
  // Add SRCDOC-RUNNER under childSessions? No, it is a child inside RUNNER-1's frameTree.
  // When RUNNER-1 is not in rootTree.childFrames, flattenFrameTree appends RUNNER-1 from childSessions.
  const listed = crossRealm(
    w.flattenFrameTree(rootTree, childSessions, childTrees, 100, {
      fullUrls: false,
    }),
  );
  assert.equal(listed.urlsShortened, true);
  const byId = new Map(listed.frames.map((f) => [f.frame_id, f]));
  assert.equal(byId.get("MAIN-1").parent_frame_id, undefined);
  assert.equal(byId.get("SRCDOC-MAIN").parent_frame_id, "MAIN-1");
  assert.equal(byId.get("SRCDOC-MAIN").origin, "https://developer.mozilla.org");
  assert.equal(byId.get("SRCDOC-MAIN").cross_origin, false);
  // Top-level OOPIF missing parentId inherits MAIN-1 as its parent_frame_id.
  assert.equal(byId.get("RUNNER-1").parent_frame_id, "MAIN-1");
  assert.ok(byId.get("RUNNER-1").url.endsWith("\u2026"));

  const listedFull = crossRealm(
    w.flattenFrameTree(rootTree, childSessions, childTrees, 100, {
      fullUrls: true,
    }),
  );
  assert.equal(listedFull.urlsShortened, false);
  const runnerFull = listedFull.frames.find((f) => f.frame_id === "RUNNER-1");
  assert.equal(runnerFull.url, longUrl);
});

test("v1.18.1 P3, P6, P7: nested OOPIF element screenshot, translated click coords & in-frame changes, and frame headers", async () => {
  // Minimal 1x1 valid PNG (base64) for Page.captureScreenshot mock.
  const tinyPngBase64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  // Build a valid 600x400 PNG header (only PNG IHDR dimensions are read by pngSize; reshapePng mocked below).
  const pngHeader = Buffer.from(tinyPngBase64, "base64");
  const fakePng = Buffer.from(pngHeader);
  fakePng.writeUInt32BE(800, 16);
  fakePng.writeUInt32BE(600, 20);
  const fakeShotBase64 = fakePng.toString("base64");

  const cdpCalls = [];
  let debuggerEventListener = null;
  let osmChangesCount = 5;
  const worker = loadWorkerFrom(
    [
      "makeSession",
      "makeTabState",
      "globalThis",
      "captureSnapshot",
      "handleRead",
      "dispatchCommand",
    ],
    {
      "tabs.get": async (id) => ({
        id,
        windowId: 1,
        active: true,
        url: "https://developer.mozilla.org/iframe",
        title: "<iframe>: The Inline Frame element - MDN",
      }),
      "windows.get": async () => ({ id: 1, state: "normal", focused: true }),
      "debugger.onEvent.addListener": (fn) => {
        debuggerEventListener = fn;
      },
      "debugger.sendCommand": async (target, method, params) => {
        const sid = target.sessionId || null;
        cdpCalls.push({ sessionId: sid, method, params });
        if (method === "Page.getFrameTree") {
          if (sid === "sess-osm") {
            return {
              frameTree: {
                frame: {
                  id: "OSM-1",
                  url: "https://www.openstreetmap.org/export/embed.html",
                  securityOrigin: "https://www.openstreetmap.org",
                },
                childFrames: [],
              },
            };
          }
          return {
            frameTree: {
              frame: {
                id: "MAIN-1",
                url: "https://developer.mozilla.org/iframe",
                securityOrigin: "https://developer.mozilla.org",
              },
              childFrames: [],
            },
          };
        }
        if (method === "DOM.getFrameOwner") {
          if (sid === null && params.frameId === "RUNNER-1") {
            return { backendNodeId: 1001 };
          }
          if (sid === "sess-runner" && params.frameId === "OSM-1") {
            return { backendNodeId: 2001 };
          }
        }
        if (method === "DOM.getBoxModel") {
          if (sid === null && params.backendNodeId === 1001) {
            // Runner iframe sits at (100, 120) size 400x300 in top-level viewport.
            return {
              model: { content: [100, 120, 500, 120, 500, 420, 100, 420] },
            };
          }
          if (sid === "sess-runner" && params.backendNodeId === 2001) {
            // OSM iframe sits at (20, 30) size 320x220 inside Runner.
            return { model: { content: [20, 30, 340, 30, 340, 250, 20, 250] } };
          }
          if (sid === "sess-osm" && params.backendNodeId === 899) {
            // Zoom Out button at (240, 40) size 20x28 inside OSM (center: 250, 54).
            return { model: { content: [240, 40, 260, 40, 260, 68, 240, 68] } };
          }
        }
        if (method === "DOM.resolveNode") {
          return { object: { objectId: "obj-" + params.backendNodeId } };
        }
        if (method === "DOM.getNodeForLocation") {
          return { backendNodeId: 899 };
        }
        if (method === "Runtime.callFunctionOn") {
          return { result: { value: true } };
        }
        if (method === "Input.dispatchMouseEvent") {
          if (sid === "sess-osm" && params.type === "mouseReleased") {
            osmChangesCount += 3;
          }
          return {};
        }
        if (method === "Page.captureScreenshot") {
          if (sid !== null) {
            throw new Error(
              '{"code":-32000,"message":"Command can only be executed on top-level targets"}',
            );
          }
          return { data: fakeShotBase64 };
        }
        if (method === "DOMSnapshot.captureSnapshot") {
          return {
            strings: ["", "BUTTON"],
            documents: [
              {
                documentURL: 0,
                nodes: {
                  nodeName: [1],
                  backendNodeId: [899],
                  attributes: [[]],
                  parentIndex: [-1],
                },
                layout: {
                  nodeIndex: [0],
                  bounds: [[240, 40, 20, 28]],
                  styles: [[]],
                },
              },
            ],
          };
        }
        if (method === "Accessibility.getFullAXTree") {
          return {
            nodes: [
              {
                nodeId: "root",
                role: { value: "RootWebArea" },
                name: { value: "" },
                childIds: ["btn"],
              },
              {
                nodeId: "btn",
                role: { value: "button" },
                name: { value: "Zoom Out" },
                backendDOMNodeId: 899,
                properties: [],
              },
            ],
          };
        }
        if (method === "Runtime.evaluate") {
          const expr = String(params.expression || "");
          if (expr.includes("__chrome_control_mcp_changes__")) {
            if (sid === "sess-osm") {
              const withFocus = expr.includes("read(true)");
              return {
                result: {
                  value: {
                    count: osmChangesCount,
                    styleCount: 0,
                    quietMs: 500,
                    elements: 40,
                    focusId: withFocus ? 2 : 1,
                    focus: withFocus
                      ? { role: "button", name: "Zoom Out" }
                      : null,
                  },
                },
              };
            }
            // Outer top-level page saw zero mutations and focused the runner iframe.
            return {
              result: {
                value: {
                  count: 0,
                  styleCount: 0,
                  quietMs: 500,
                  elements: 500,
                  focusId: 1,
                  focus: { role: "iframe", name: "runner" },
                },
              },
            };
          }
          if (expr.includes("visualViewport")) {
            return {
              result: {
                value: {
                  dpr: 1,
                  sx: 0,
                  sy: 0,
                  href:
                    sid === "sess-osm"
                      ? "https://www.openstreetmap.org/export/embed.html"
                      : "https://developer.mozilla.org/iframe",
                  title: sid === "sess-osm" ? "" : "MDN",
                  iw: sid === "sess-osm" ? 320 : 800,
                  ih: sid === "sess-osm" ? 220 : 600,
                  vs: 1,
                  vl: 0,
                  vt: 0,
                },
              },
            };
          }
          if (expr.includes("pageReadFn")) {
            return {
              result: {
                value: {
                  content: "OpenStreetMap contributors",
                  total: 26,
                  title: "",
                  url: "https://www.openstreetmap.org/export/embed.html",
                },
              },
            };
          }
          return { result: { value: true } };
        }
        return {};
      },
    },
  );
  const session = worker.makeSession();
  const tab = worker.makeTabState(40, "opened");
  tab.attached = true;
  tab.mainFrameId = "MAIN-1";
  tab.lastPresenceGen = session.commandGeneration;
  session.tabs.set(40, tab);
  session.currentTabId = 40;
  worker.globalThis.sessions.add(session);

  // Attach RUNNER-1 under root, then nested OSM-1 under RUNNER-1.
  debuggerEventListener({ tabId: 40 }, "Target.attachedToTarget", {
    sessionId: "sess-runner",
    targetInfo: {
      targetId: "RUNNER-1",
      type: "iframe",
      url: "https://abc.mdnplay.dev/runner.html",
    },
  });
  debuggerEventListener(
    { tabId: 40, sessionId: "sess-runner" },
    "Target.attachedToTarget",
    {
      sessionId: "sess-osm",
      targetInfo: {
        targetId: "OSM-1",
        type: "iframe",
        url: "https://www.openstreetmap.org/export/embed.html",
      },
    },
  );
  assert.equal(tab.childSessions.get("RUNNER-1").parentFrameId, "MAIN-1");
  assert.equal(tab.childSessions.get("OSM-1").parentFrameId, "RUNNER-1");
  // P6: enableChildFrameDomains installs domChangesScript into child OOPIF sessions.
  assert.ok(
    cdpCalls.some(
      (c) =>
        c.sessionId === "sess-osm" &&
        c.method === "Page.addScriptToEvaluateOnNewDocument" &&
        String(c.params.source || "").includes(
          "__chrome_control_mcp_changes__",
        ),
    ),
  );

  // P7: Snapshot of OOPIF with no <title> reports empty title, NOT the 170-char URL.
  const snap = crossRealm(
    await worker.captureSnapshot(session, 40, { frame_id: "OSM-1" }),
  );
  assert.equal(snap.title, "");
  assert.equal(snap.url, "https://www.openstreetmap.org/export/embed.html");

  // P7: browser_read on OOPIF reports scope:"frame" and frame's own title (not top-level MDN title).
  const readRes = crossRealm(
    await worker.handleRead(session, 40, { frame_id: "OSM-1" }),
  );
  assert.equal(readRes.scope, "frame");
  assert.equal(readRes.title, "");
  assert.equal(readRes.url, "https://www.openstreetmap.org/export/embed.html");

  // P6: Clicking inside nested OOPIF reports top-level x/y + frame_x/frame_y, in-frame dom change,
  // and in-frame focused element (not outer "iframe runner").
  const clickRes = crossRealm(
    await worker.dispatchCommand(session, "click", {
      tab_id: 40,
      frame_id: "OSM-1",
      backendNodeId: 899,
    }),
  );
  assert.equal(clickRes.ok, true);
  assert.equal(clickRes.frame_x, 250);
  assert.equal(clickRes.frame_y, 54);
  assert.equal(clickRes.x, 370); // 250 + 20 (OSM in runner) + 100 (runner in page)
  assert.equal(clickRes.y, 204); // 54 + 30 (OSM in runner) + 120 (runner in page)
  assert.equal(clickRes.changes.dom, "some");
  assert.equal(clickRes.changes.focus, 'button "Zoom Out"');

  // P3: Element screenshot inside nested OOPIF captures on top-level target (sessionId: null)
  // and translates crop coordinates through both enclosing iframes.
  const shotCallsBefore = cdpCalls.filter(
    (c) => c.method === "Page.captureScreenshot",
  ).length;
  // Stub OffscreenCanvas / createImageBitmap minimally? No: Node has no createImageBitmap,
  // so verify captureScreenshot runs on top-level target (sessionId: null) without throwing -32000.
  try {
    await worker.dispatchCommand(session, "screenshot", {
      tab_id: 40,
      frame_id: "OSM-1",
      backendNodeId: 899,
      purpose: "presentation",
    });
  } catch (err) {
    // In Node (without OffscreenCanvas/createImageBitmap), reshapePng fails AFTER top-level
    // Page.captureScreenshot succeeds — assert it NEVER fails with CDP -32000 top-level error!
    assert.doesNotMatch(
      String(err.message || err),
      /top-level targets|-32000/i,
    );
  }
  const shotCalls = cdpCalls.filter(
    (c) => c.method === "Page.captureScreenshot",
  );
  assert.equal(shotCalls.length, shotCallsBefore + 1);
  assert.equal(shotCalls[shotCalls.length - 1].sessionId, null);
});

test("v1.18.1 P8 & P9: browser_wait_for timeout diagnostics and handleType target replacement notice", async () => {
  const worker = loadWorkerFrom(
    [
      "makeSession",
      "makeTabState",
      "globalThis",
      "handleWaitFor",
      "handleType",
    ],
    {
      "runtime.getPlatformInfo": async () => ({ os: "win" }),
      "tabs.get": async (id) => ({
        id,
        windowId: 1,
        url: "https://news.ycombinator.com/?p=2",
        title: "Hacker News",
      }),
      "debugger.sendCommand": async (_target, method, params) => {
        if (method === "Page.getLayoutMetrics") {
          return {
            cssVisualViewport: { clientWidth: 1280, clientHeight: 720 },
          };
        }
        if (method === "DOM.getBoxModel") {
          return { model: { content: [10, 10, 210, 10, 210, 40, 10, 40] } };
        }
        if (method === "DOM.resolveNode") {
          return { object: { objectId: "obj-search" } };
        }
        if (method === "Runtime.callFunctionOn") {
          const decl = String(params.functionDeclaration || "");
          if (decl.includes("isConnected")) {
            return {
              result: {
                value: {
                  replaced: true,
                  focus_moved: true,
                  active_focus: { role: "combobox", name: "Search Wikipedia" },
                },
              },
            };
          }
          return { result: { value: { focused: true, selected: false } } };
        }
        if (method === "Runtime.evaluate") {
          const expr = String(params.expression || "");
          if (expr.includes("devicePixelRatio")) {
            return {
              result: {
                value: {
                  dpr: 1,
                  sx: 0,
                  sy: 0,
                  href: "https://en.wikipedia.org/wiki/Main_Page",
                  title: "Wikipedia",
                  iw: 1280,
                  ih: 720,
                  vs: 1,
                  vl: 0,
                  vt: 0,
                },
              },
            };
          }
          // bodyContainsText returns false so wait_for times out.
          return { result: { value: false } };
        }
        return {};
      },
    },
  );
  const session = worker.makeSession();
  const tab = worker.makeTabState(50, "opened");
  tab.attached = true;
  tab.lastSnapshotEpoch = tab.domEpoch;
  session.tabs.set(50, tab);
  session.currentTabId = 50;
  worker.globalThis.sessions.add(session);

  // P8: Timeout includes live url, title, and per-entry any condition status.
  const waitRes = crossRealm(
    await worker.handleWaitFor(session, 50, {
      any: [{ url_regex: "news\\?p=2" }, { text: "Nonexistent Banner" }],
      timeout_ms: 40,
    }),
  );
  assert.equal(waitRes.ok, true);
  assert.equal(waitRes.satisfied, false);
  assert.equal(waitRes.timed_out, true);
  assert.equal(waitRes.url, "https://news.ycombinator.com/?p=2");
  assert.equal(waitRes.title, "Hacker News");
  assert.deepEqual(waitRes.conditions, [
    { index: 0, matched: false, url_regex: "news\\?p=2" },
    { index: 1, matched: false, text: "Nonexistent Banner" },
  ]);

  // P9: Typing into an input that swaps out during typing reports target_replaced and new focus.
  const typeRes = crossRealm(
    await worker.handleType(session, 50, {
      backendNodeId: 1243,
      text: "Rust programming",
      keystroke: true,
    }),
  );
  assert.equal(typeRes.ok, true);
  assert.equal(typeRes.typed, 16);
  assert.equal(typeRes.target_replaced, true);
  assert.equal(typeRes.focused, 'combobox "Search Wikipedia"');
  assert.match(typeRes.note, /replaced during typing.*Search Wikipedia/i);
});

test("v1.18.1 Report #2 & #4: agent-scoped tabs/release and SPA navigation preserves domEpoch and refs", async () => {
  let debuggerEventListener = null;
  const closedTabs = [];
  const tabsList = [
    {
      id: 10,
      windowId: 1,
      index: 0,
      active: false,
      url: "https://x.com/home",
      title: "X",
    },
    {
      id: 20,
      windowId: 1,
      index: 1,
      active: true,
      url: "https://bsky.app/",
      title: "Bluesky",
    },
    {
      id: 30,
      windowId: 1,
      index: 2,
      active: false,
      url: "https://example.com/",
      title: "User Tab",
    },
  ];
  const worker = loadWorkerFrom(
    [
      "makeSession",
      "makeTabState",
      "globalThis",
      "handleListTabs",
      "handleRelease",
      "summarizeChanges",
    ],
    {
      "debugger.onEvent.addListener": (fn) => {
        debuggerEventListener = fn;
      },
      "tabs.query": async () =>
        tabsList.filter((t) => !closedTabs.includes(t.id)),
      "tabs.get": async (id) =>
        tabsList.find((t) => t.id === id && !closedTabs.includes(t.id)) || null,
      "tabs.remove": async (ids) => {
        for (const id of Array.isArray(ids) ? ids : [ids]) {
          closedTabs.push(id);
        }
      },
      "windows.getLastFocused": async () => ({ id: 1, focused: true }),
    },
  );
  const session = worker.makeSession();
  session.sessionWindowId = 1;
  const tabAlpha = worker.makeTabState(10, "opened");
  tabAlpha.agent = "alpha";
  tabAlpha.attached = true;
  tabAlpha.domEpoch = 3;
  const tabBeta = worker.makeTabState(20, "opened");
  tabBeta.agent = "beta";
  tabBeta.attached = true;
  session.tabs.set(10, tabAlpha);
  session.tabs.set(20, tabBeta);
  session.currentTabId = 20;
  worker.globalThis.sessions.add(session);

  // #2: browser_tabs({ agent: "alpha" }) partitions own vs sibling agent tabs;
  // unscoped browser_tabs({}) lists shared_session_agents.
  const listed = crossRealm(
    await worker.handleListTabs(session, { agent: "alpha" }),
  );
  assert.deepEqual(
    listed.your_tabs.map((t) => t.tab_id),
    [10],
  );
  assert.deepEqual(
    listed.other_agent_tabs.map((t) => t.tab_id),
    [20],
  );
  const betaRow = listed.tabs.find((t) => t.id === 20);
  assert.equal(betaRow.held_by_other_agent, "beta");

  const unscoped = crossRealm(await worker.handleListTabs(session, {}));
  assert.deepEqual(unscoped.shared_session_agents, ["alpha", "beta"]);

  // #4: SPA Page.navigatedWithinDocument increments spaNavCount, NOT domEpoch.
  assert.equal(tabAlpha.spaNavCount, 0);
  debuggerEventListener({ tabId: 10 }, "Page.navigatedWithinDocument", {
    frameId: "MAIN",
    url: "https://x.com/explore",
  });
  assert.equal(tabAlpha.domEpoch, 3);
  assert.equal(tabAlpha.spaNavCount, 1);
  // summarizeChanges reports dom:"some" + url (NOT "new document").
  const spaChanges = crossRealm(
    worker.summarizeChanges(
      {
        epoch: 3,
        spaNavCount: 0,
        url: "https://x.com/home",
        title: "X",
        dialogs: 0,
        errors: 0,
        page: { count: 0, elements: 200, focusId: 1 },
      },
      {
        epoch: 3,
        spaNavCount: 1,
        url: "https://x.com/explore",
        title: "X",
        dialogs: 0,
        errors: 0,
        page: { count: 0, elements: 200, focusId: 1 },
      },
    ),
  );
  assert.equal(spaChanges.dom, "some");
  assert.equal(spaChanges.url, "https://x.com/explore");

  // #2: browser_release({ agent: "alpha" }) releases ONLY alpha's tab and keeps beta's tab held.
  const released = crossRealm(
    await worker.handleRelease(session, { agent: "alpha" }),
  );
  assert.equal(released.ok, true);
  assert.deepEqual(released.closed, [10]);
  assert.equal(released.tabs_still_held, 0);
  assert.equal(released.other_agents_tabs_held, 1);
  assert.equal(session.tabs.has(10), false);
  assert.equal(session.tabs.has(20), true);
});

test("v1.18.1 Report #6, #7a, #24a, #25a, #25b, #25d: scroll loading, js_click settle, coords, contentEditable, console epoch", async () => {
  const cdpCalls = [];
  const worker = loadWorkerFrom(
    [
      "makeSession",
      "makeTabState",
      "globalThis",
      "handleScroll",
      "handleJsClick",
      "handleClick",
      "handleClickAt",
      "handleGetValue",
      "handleConsole",
      "recordConsole",
    ],
    {
      "runtime.getPlatformInfo": async () => ({ os: "win" }),
      "tabs.get": async (id) => ({
        id,
        windowId: 1,
        url: "https://app.test/",
        title: "App",
      }),
      "debugger.sendCommand": async (_target, method, params) => {
        cdpCalls.push({ method, params });
        if (method === "DOM.resolveNode") {
          return { object: { objectId: "obj-1" } };
        }
        if (method === "DOM.getNodeForLocation") {
          return { backendNodeId: 15 };
        }
        if (method === "DOM.getBoxModel") {
          return { model: { content: [100, 50, 200, 50, 200, 90, 100, 90] } };
        }
        if (method === "Page.getLayoutMetrics") {
          return {
            cssVisualViewport: { clientWidth: 1200, clientHeight: 800 },
          };
        }
        if (method === "Runtime.callFunctionOn") {
          const decl = String(params.functionDeclaration || "");
          if (decl.includes("isContentEditable")) {
            return {
              result: {
                value: {
                  ok: true,
                  value: "First paragraph\n\nSecond paragraph",
                  tag: "div",
                  contenteditable: true,
                },
              },
            };
          }
          if (decl.includes("click(")) {
            return {
              result: { value: { ok: true, clicked: true, tag: "button" } },
            };
          }
          return { result: { value: true } };
        }
        if (method === "Runtime.evaluate") {
          const expr = String(params.expression || "");
          if (expr.includes("scrollOffsetsAndContextFn")) {
            return {
              result: {
                value: {
                  offsets: [["document", 0, 1200]],
                  context: {
                    hit: "div.feed-card",
                    scrollers: [["document", 1200, 1200, 0, 0]],
                  },
                },
              },
            };
          }
          if (expr.includes("scrollToEdgeFn")) {
            return { result: { value: { at_edge: true, room: 0 } } };
          }
          if (expr.includes("scrollOffsetsFn")) {
            return {
              result: { value: [["document", 0, 1200]] },
            };
          }
          if (
            expr.includes("devicePixelRatio") ||
            expr.includes("visualViewport")
          ) {
            return {
              result: {
                value: {
                  dpr: 1,
                  sx: 0,
                  sy: 0,
                  href: "https://app.test/",
                  title: "App",
                  iw: 1200,
                  ih: 800,
                  vs: 1,
                  vl: 0,
                  vt: 0,
                },
              },
            };
          }
          return { result: { value: { ok: true } } };
        }
        return {};
      },
    },
  );
  const session = worker.makeSession();
  const tab = worker.makeTabState(60, "opened");
  tab.attached = true;
  tab.domEpoch = 2;
  tab.lastSnapshotEpoch = 2;
  // Simulate a 0.5x scaled screenshot (1200x800 CSS -> 600x400 image) for #24a.
  tab.lastShot = {
    tabId: 60,
    fullPage: false,
    dpr: 1,
    scale: 1,
    factor: 0.5,
    offsetX: 0,
    offsetY: 0,
    scrollX: 0,
    scrollY: 0,
    width: 1200,
    height: 800,
    href: "https://app.test/",
    epoch: 2,
  };
  session.tabs.set(60, tab);
  session.currentTabId = 60;
  worker.globalThis.sessions.add(session);

  // #6 & #25d: to:"bottom" while a feed fetch is inflight sets at_edge:false, loading:true,
  // and omits spurious center-point `hit`.
  tab.inflightRequests.add("req-feed");
  const scrollRes = crossRealm(
    await worker.handleScroll(session, 60, { to: "bottom" }),
  );
  tab.inflightRequests.clear();
  assert.equal(scrollRes.ok, true);
  assert.equal(scrollRes.at_edge, false);
  assert.equal(scrollRes.loading, true);
  assert.equal(scrollRes.hit, undefined);

  // #7a: handleJsClick executes el.click() and settles briefly.
  const jsClickRes = crossRealm(
    await worker.handleJsClick(session, 60, { backendNodeId: 15 }),
  );
  assert.equal(jsClickRes.ok, true);
  assert.equal(jsClickRes.tag, "button");

  // #24a: handleClick reports screenshot_x/y when lastShot was scaled; handleClickAt reports css_x/y.
  const clickRes = crossRealm(
    await worker.handleClick(session, 60, { backendNodeId: 15 }),
  );
  assert.equal(clickRes.x, 150);
  assert.equal(clickRes.y, 70);
  assert.equal(clickRes.screenshot_x, 75);
  assert.equal(clickRes.screenshot_y, 35);

  const clickAtRes = crossRealm(
    await worker.handleClickAt(session, 60, {
      x: 100,
      y: 50,
      coordinate_space: "screenshot",
    }),
  );
  assert.equal(clickAtRes.x, 100);
  assert.equal(clickAtRes.y, 50);
  assert.equal(clickAtRes.css_x, 200);
  assert.equal(clickAtRes.css_y, 100);

  // #25a: handleGetValue on contentEditable preserves paragraph breaks via innerText.
  const valRes = crossRealm(
    await worker.handleGetValue(session, 60, { backendNodeId: 15 }),
  );
  assert.equal(valRes.value, "First paragraph\n\nSecond paragraph");
  assert.equal(valRes.contenteditable, true);

  // #25b: recordConsole stamps epoch and trims frames to 3; handleConsole filters prior pages by default.
  tab.domEpoch = 1;
  worker.recordConsole(tab, {
    level: "error",
    text: "Old page error",
    source: "console",
  });
  tab.domEpoch = 2;
  worker.recordConsole(tab, {
    level: "error",
    text: "Current error",
    source: "console",
    frames: [
      "a (app.js:1)",
      "b (app.js:2)",
      "c (app.js:3)",
      "d (app.js:4)",
      "e (app.js:5)",
    ],
  });
  const conCurrent = crossRealm(await worker.handleConsole(session, 60, {}));
  assert.equal(conCurrent.entries.length, 1);
  assert.equal(conCurrent.prior_pages_omitted, 1);
  assert.match(conCurrent.entries[0].text, /Current error/);
  assert.equal(conCurrent.entries[0].frames.length, 3);

  const conAll = crossRealm(
    await worker.handleConsole(session, 60, { all_history: true }),
  );
  assert.equal(conAll.entries.length, 2);
  assert.equal(conAll.prior_pages_omitted, undefined);
});

test("v1.18.1 Report #8, #13, #14, #15, #16, #17, #19, #20d: shadow-piercing pageReadFn, empty note, wait_for, media fallback", async () => {
  // Exercise pageReadFn directly against a realistic minimal DOM with shadowRoot, <script>,
  // aria-hidden, sr-only spam, zero-width chars, repeated single-word lines, and hidden+visible selectors.
  const linkChildren = (parent, kids) => {
    parent.childNodes = kids;
    parent.firstChild = kids[0] || null;
    for (let i = 0; i < kids.length; i += 1) {
      kids[i].nextSibling = kids[i + 1] || null;
    }
    return parent;
  };
  const makeNode = (opts) => {
    const node = {
      nodeType: 1,
      tagName: (opts.tag || "DIV").toUpperCase(),
      shadowRoot: opts.shadowRoot || null,
      getAttribute: (k) =>
        opts.attrs && k in opts.attrs ? opts.attrs[k] : null,
      getBoundingClientRect: () =>
        opts.rect || { width: 200, height: 24, top: 0, left: 0 },
      innerHTML: opts.innerHTML || "",
      outerHTML: opts.outerHTML || "",
      _style: opts.style || {},
    };
    return linkChildren(node, opts.children || []);
  };
  const textNode = (v) => ({ nodeType: 3, nodeValue: v, nextSibling: null });

  const shadowPost = makeNode({
    tag: "DIV",
    children: [textNode("Inside Shadow Post")],
  });
  const shadowHost = makeNode({
    tag: "SHREDDIT-POST",
    shadowRoot: linkChildren({ nodeType: 11 }, [shadowPost]),
  });
  const scriptEl = makeNode({
    tag: "SCRIPT",
    children: [textNode("window.__secret_bundle = 123;")],
  });
  const hiddenSpam = makeNode({
    tag: "SPAN",
    attrs: { "aria-hidden": "true" },
    children: [textNode("Aria Hidden Noise")],
  });
  const srOnlySpam = makeNode({
    tag: "SPAN",
    rect: { width: 1, height: 1 },
    style: { position: "absolute", overflow: "hidden" },
    children: [textNode("Facebook")],
  });
  const repeatedLines = Array.from({ length: 6 }, () =>
    makeNode({ tag: "P", children: [textNode("Facebook\u200B")] }),
  );
  const hiddenMatch = makeNode({
    tag: "ARTICLE",
    rect: { width: 0, height: 0 },
    style: { display: "none" },
    children: [textNode("Hidden stale match")],
  });
  const visibleMatch1 = makeNode({
    tag: "ARTICLE",
    children: [textNode("Visible match 1")],
  });
  const visibleMatch2 = makeNode({
    tag: "ARTICLE",
    children: [textNode("Visible match 2")],
  });
  const multilineStatus = makeNode({
    tag: "P",
    children: [textNode("rich: text=alpha one\nalpha two|files=dot.png")],
  });
  const preBlock = makeNode({
    tag: "PRE",
    style: { whiteSpace: "pre" },
    children: [textNode("pre line 1\npre line 2")],
  });
  const bodyEl = makeNode({
    tag: "BODY",
    children: [
      scriptEl,
      hiddenSpam,
      srOnlySpam,
      shadowHost,
      multilineStatus,
      preBlock,
      ...repeatedLines,
      hiddenMatch,
      visibleMatch1,
      visibleMatch2,
    ],
  });

  const fakeGetComputedStyle = (targetEl) => ({
    display: targetEl._style?.display || "block",
    visibility: targetEl._style?.visibility || "visible",
    opacity: targetEl._style?.opacity || "1",
    position: targetEl._style?.position || "static",
    overflow: targetEl._style?.overflow || "visible",
    clip: targetEl._style?.clip || "auto",
    clipPath: targetEl._style?.clipPath || "none",
    fontSize: targetEl._style?.fontSize || "14px",
    whiteSpace: targetEl._style?.whiteSpace || "normal",
  });
  const fakeDocument = {
    nodeType: 9,
    title: "Test Feed",
    readyState: "complete",
    body: bodyEl,
    documentElement: bodyEl,
    getElementById: () => null,
    querySelector: (sel) => (sel === "main" ? null : null),
    querySelectorAll: (sel) =>
      sel === "article" ? [hiddenMatch, visibleMatch1, visibleMatch2] : [],
  };
  const worker = loadWorkerFrom(
    [
      "pageReadFn",
      "makeSession",
      "makeTabState",
      "globalThis",
      "handleRead",
      "handleWaitFor",
      "handleMedia",
    ],
    {
      "tabs.get": async (id) => ({
        id,
        windowId: 1,
        url: "https://feed.test/",
        title: "Feed",
      }),
      "debugger.sendCommand": async (_target, method, params) => {
        if (method === "Runtime.evaluate") {
          const expr = String(params.expression || "");
          if (expr.includes("pageReadFn") || expr.includes("presenceIds")) {
            return {
              result: {
                value: {
                  content: "",
                  total: 0,
                  title: "Feed",
                  url: "https://feed.test/",
                  readyState: "complete",
                },
              },
            };
          }
          return { result: { value: false } };
        }
        if (method === "DOM.resolveNode") {
          return { object: { objectId: "obj-container" } };
        }
        if (method === "Runtime.callFunctionOn") {
          // #20d: handleMedia container fallback resolves nested <video>.
          assert.match(String(params.functionDeclaration || ""), /shadowRoot/);
          return {
            result: {
              value: {
                ok: true,
                paused: false,
                currentTime: 12.5,
                duration: 60,
                muted: false,
                volume: 1,
                rate: 1,
              },
            },
          };
        }
        return {};
      },
    },
  );
  worker.globalThis.document = fakeDocument;
  worker.globalThis.getComputedStyle = fakeGetComputedStyle;

  // #8, #13, #16: full read pierces shadowRoot, drops <script>/aria-hidden/sr-only,
  // strips zero-width chars, collapses repeated filler lines, collapses inline newlines under
  // white-space:normal (matching innerText), and preserves newlines inside <pre>.
  const full = crossRealm(
    worker.pageReadFn("text", "full", "", 0, 8000, [], false),
  );
  assert.match(full.content, /Inside Shadow Post/);
  assert.match(full.content, /rich: text=alpha one alpha two\|files=dot\.png/);
  assert.match(full.content, /pre line 1\npre line 2/);
  assert.doesNotMatch(full.content, /__secret_bundle/);
  assert.doesNotMatch(full.content, /Aria Hidden Noise/);
  assert.doesNotMatch(full.content, /\u200B/);
  const fbMatches = full.content.match(/Facebook/g) || [];
  assert.equal(fbMatches.length, 1);

  // #14: selector prefers visible match over hidden match and reports matched/visible_matched.
  const single = crossRealm(
    worker.pageReadFn("text", "selector", "article", 0, 8000, [], false),
  );
  assert.equal(single.matched, 3);
  assert.equal(single.visible_matched, 2);
  assert.match(single.content, /Visible match 1/);
  assert.doesNotMatch(single.content, /Hidden stale match/);

  // #14: all:true joins all visible matches.
  const allRes = crossRealm(
    worker.pageReadFn("text", "selector", "article", 0, 8000, [], true),
  );
  assert.match(allRes.content, /Visible match 1/);
  assert.match(allRes.content, /Visible match 2/);

  // #15: handleRead emits an actionable note when mode:"main" returns empty content.
  const session = worker.makeSession();
  const tab = worker.makeTabState(70, "opened");
  tab.attached = true;
  tab.lastSnapshotEpoch = tab.domEpoch;
  session.tabs.set(70, tab);
  session.currentTabId = 70;
  worker.globalThis.sessions.add(session);

  const emptyRead = crossRealm(
    await worker.handleRead(session, 70, { mode: "main" }),
  );
  assert.equal(emptyRead.content, "");
  assert.match(emptyRead.note, /empty or minimal|still be rendering/i);

  // #19: handleWaitFor network_idle timeout includes result:"timeout" and inflight_requests.
  tab.networkInstrumented = true;
  tab.inflightRequests.add("req-stream-1");
  const idleTimeout = crossRealm(
    await worker.handleWaitFor(session, 70, {
      network_idle: true,
      timeout_ms: 40,
    }),
  );
  tab.inflightRequests.clear();
  assert.equal(idleTimeout.timed_out, true);
  assert.equal(idleTimeout.result, "timeout");
  assert.equal(idleTimeout.inflight_requests, 1);

  // #20d: handleMedia succeeds when given a container ref wrapping a shadow <video>.
  const mediaRes = crossRealm(
    await worker.handleMedia(session, 70, {
      backendNodeId: 901,
      action: "state",
    }),
  );
  assert.equal(mediaRes.ok, true);
  assert.equal(mediaRes.paused, false);
  assert.equal(mediaRes.currentTime, 12.5);
});

test("v1.18.1 Report #12 & #12b: presence overlay is top-frame-only, CSP-safe via insertCSS, and filters overlay CSP errors", async () => {
  const insertedCss = [];
  const worker = loadWorkerFrom(
    [
      "PRESENCE_OVERLAY_CSS",
      "controlPresenceScript",
      "presenceOnNewDocumentScript",
      "cursorNudgeScript",
      "presenceVisibilityScript",
      "ensurePresenceCss",
      "makeTabState",
      "recordConsole",
    ],
    {
      "scripting.insertCSS": async (opts) => {
        insertedCss.push(opts);
      },
    },
  );

  // #12b: Static CSS sheet keeps cursor compact (24x24, never 100vw/100vh) with drop-shadow on
  // static .ccm-arrow (not wrapping the animated .ccm-halo) so 4K/HiDPI screens never re-blur at 60 FPS.
  assert.match(worker.PRESENCE_OVERLAY_CSS, /data-ccm-hidden/);
  assert.match(worker.PRESENCE_OVERLAY_CSS, /data-ccm-color=['"]blue['"]/);
  assert.doesNotMatch(worker.PRESENCE_OVERLAY_CSS, /100vw|100vh/);
  assert.match(worker.PRESENCE_OVERLAY_CSS, /\.ccm-arrow\{filter:/);

  // #12 & #12b: Presence scripts bail out inside iframes and inject ZERO <style> or inline cssText.
  const presenceJs = worker.controlPresenceScript(120, 80, {
    color: "blue",
    label: "AI",
  });
  const onNewDocJs = worker.presenceOnNewDocumentScript(1);
  const nudgeJs = worker.cursorNudgeScript(200, 150);
  const visJs = worker.presenceVisibilityScript(true);

  for (const script of [presenceJs, onNewDocJs, nudgeJs, visJs]) {
    assert.match(script, /window\.top/);
    assert.doesNotMatch(script, /createElement\(['"]style['"]\)/);
    assert.doesNotMatch(script, /style\.cssText/);
  }
  assert.match(presenceJs, /data-ccm-color/);
  assert.match(visJs, /data-ccm-hidden/);

  // #12 & #12b: ensurePresenceCss injects into top frame ONLY (allFrames: false) via chrome.scripting.insertCSS.
  await worker.ensurePresenceCss(99);
  assert.equal(insertedCss.length, 1);
  assert.deepEqual(crossRealm(insertedCss[0].target), {
    tabId: 99,
    allFrames: false,
  });
  assert.equal(insertedCss[0].css, worker.PRESENCE_OVERLAY_CSS);

  // #12b: recordConsole drops any CSP error triggered by the extension overlay id, keeping real page errors.
  const tab = worker.makeTabState(99, "opened");
  worker.recordConsole(tab, {
    level: "error",
    text: "Refused to apply inline style because it violates the following Content Security Policy directive: style-src 'self' (__chrome_control_mcp_presence_)",
    source: "security",
  });
  worker.recordConsole(tab, {
    level: "error",
    text: "TypeError: Cannot read properties of null",
    source: "exception",
  });
  assert.equal(tab.consoleEntries.length, 1);
  assert.match(tab.consoleEntries[0].text, /TypeError/);
});
