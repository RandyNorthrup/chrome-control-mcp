// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
// Shared protocol, limit, keyboard, and DOM constants for the MV3 service worker.

// The CDP roles we treat as actionable (get a ref the model can act on). Kept lower-cased
// for a case-insensitive match against the accessibility tree's role values.
export const INTERACTABLE_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "checkbox",
  "radio",
  "combobox",
  "listbox",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "tab",
  "switch",
  "slider",
  "spinbutton",
  "treeitem",
  "gridcell",
  "scrollbar",
  // Media elements. browser_media exists to drive these, and without a ref it cannot be aimed at
  // one: a <video> whose controls the page draws itself is not focusable and carries no AX value,
  // so it was emitted as scenery the model could see and not touch. Measured on a direct .mp4 in
  // Chrome's own viewer and on one of two videos on the same page -- the other happened to be
  // focusable, which is why this looked arbitrary.
  "video",
  "audio",
]);

// Inline handler attributes that say the page wired this element to the pointer itself.
//
// Chrome's own DOMSnapshot isClickable covers click, and covers it properly: measured against a
// real Chrome, it flags a div with an inline onclick AND one wired with addEventListener, which
// no attribute scan could see. What it does not flag is hover -- an element with only
// onmouseenter comes back false -- and browser_hover has to be able to reach what it is aimed at.
// mousedown/pointerdown are here for the same reason: custom controls are routinely built on them
// and never fire a click listener for Chrome to notice.
export const POINTER_HANDLER_ATTRS = new Set([
  "onmouseenter",
  "onmouseover",
  "onmousedown",
  "onmouseup",
  "onpointerenter",
  "onpointerover",
  "onpointerdown",
  "onpointerup",
]);

// Roles that are pure structure -- not interactable on their own even when focusable.
export const STRUCTURAL_ROLES = new Set([
  "generic",
  "none",
  "presentation",
  "group",
  "genericcontainer",
]);

// Hard caps so a hostile or enormous page cannot blow up the worker or the frame.
export const MAX_CAPTURE_NODES = 2000;

// How many a search may look through. A snapshot is text for a model to read, so it is kept
// short; a search returns a handful of matches whatever it looked at, and one that stops at the
// snapshot's cap reports a button that is on the page as not being there.
export const MAX_SEARCH_NODES = 50000;

// Out-of-process iframes captured along with the page that holds them: how many, how deeply
// nested, the smallest box worth a capture (tracking frames are 0 or 1 px, and an <iframe> has a
// border of 2 px a side unless told otherwise), and how long one may
// take before the page is reported without it.
export const MAX_INLINE_FRAMES = 20;
export const MAX_INLINE_FRAME_DEPTH = 4;
export const MIN_INLINE_FRAME_PX = 10;
export const INLINE_FRAME_CAPTURE_MS = 1500;
// The same for one that has not answered since it was last given that long.
export const SILENT_FRAME_CAPTURE_MS = 100;

// The computed styles a capture asks DOMSnapshot for, in the order every styles array has them:
// the cursor says what the page wired to the pointer, the last two whether Chrome draws what
// is in it at all (see uncover.js), and the rest whether a person looking at the page can see its text.
export const SNAPSHOT_STYLES = [
  "cursor",
  "opacity",
  "font-size",
  "color",
  "background-color",
  "background-image",
  "clip-path",
  "overflow-y",
  "color-scheme",
  "content-visibility",
  "display",
];

// The kinds of box that `content-visibility` has no say over, as their computed `display` names them.
export const ALWAYS_DRAWN = [
  "contents",
  "inline",
  "inline list-item",
  "table",
  "inline-table",
  "table-caption",
  "table-row",
  "table-row-group",
  "table-header-group",
  "table-footer-group",
  "ruby",
  "ruby-base",
  "ruby-text",
  "ruby-base-container",
  "ruby-text-container",
];

// What a part drawn for a reading is given as its `clip-path` when it has no size to be seen in until
// then: a shape that cuts nothing away, which no page has a reason to ask for.
export const DRAWN_FOR_READING = "inset(0px -1px -1px 0px)";

export const MAX_READ_CHARS = 200000;

// What one read returns when the caller names no size: a page at a time, under the size at
// which clients stop showing a reply inline.
export const DEFAULT_READ_CHARS = 30000;

export const NAV_TIMEOUT_MS = 15000;
// How long a navigation the page asked for may take to begin, and how long after a frame has stopped
// loading a page Chrome had kept whole may take to be there.
export const NAV_START_MS = 1000;
export const NAV_STOPPED_MS = 50;

export const DEFAULT_SCROLL_PX = 400;

// How many omitted cross-origin frame URLs a reply LISTS; a hostile page could otherwise spawn
// thousands of iframes. A page hiding fifty frames must not read as one hiding twenty, so when the
// cap bites the reply carries omittedFramesTruncated alongside the list. That flag is what the
// renderer reports, rather than inferring truncation from the array's length: a length convention
// silently couples this constant to the renderer's own cap, and raising either one alone would
// turn a cut list back into an apparently complete one.
export const MAX_OMITTED_FRAMES = 20;

// How much of a control's live value the accessibility capture carries. A value longer than
// this is cut and flagged with value_truncated rather than silently shortened, so a clipped
// entry is never mistaken for the control's full contents.
export const AX_VALUE_MAX_CHARS = 80;

// Skia caps a single raster surface at 16384 DEVICE px per edge; a full-page clip past
// that fails the capture. Chrome reads the clip in DIPs and rasterizes it at the display's
// scale, so the clip is clamped to this cap divided by that scale (below).
export const MAX_SHOT_EDGE_PX = 16384;

// The largest base64 image/PDF payload a reply may carry. These mirror kMaxScreenshotBase64 and
// kMaxPdfBase64 on the bridge side: past them the bridge refuses the payload, and past the
// relay's own frame cap the frame does not parse at all and the connection is torn down -- the
// caller then sees a transport reset rather than a size error it could act on. Refusing here
// keeps an oversized capture an honest, recoverable error.
export const MAX_SHOT_BASE64 = 16 * 1024 * 1024;

export const MAX_PDF_BASE64 = 24 * 1024 * 1024;
// How much of each kind a report on a page's speed names, the worst first.
export const REPORT_LIMITS = { limit: 5, functions: 3 };
export const MAX_REPORT_URL_CHARS = 200;
export const MAX_MEASURED_REQUESTS = 5000;
// What of a page is traced for such a report. DevTools draws its recordings from these as well.
export const TRACE_CATEGORIES = [
  "devtools.timeline",
  "loading",
  "blink.user_timing",
  "disabled-by-default-devtools.timeline",
  "disabled-by-default-v8.cpu_profiler",
];
// A page is measured until nothing was loaded for this long after it was up, and for no longer than that.
export const MEASURED_QUIET_MS = 1000;
export const MEASURED_CAP_MS = 10000;
// Before a measuring that watched a page in use ends: the page has this long to draw what came of the last
// thing done to it, and then this much passes. An input's event is told only when that is on the screen,
// and what the scripts did only by the hundred samples, a millisecond each.
export const MEASURED_DRAWN_MS = 5000;
export const MEASURED_TAIL_MS = 250;
export const TRACE_END_MS = 15000;
// How much of each kind a report on a page's memory names, the most first.
export const MEMORY_LIMIT = 10;
export const MEMORY_NAME_CHARS = 80;
// How many kinds of objects are told apart in one document, how many documents are gone over and within what
// time, and how long the search for lost elements in one may take. The page stands still meanwhile.
export const MAX_COUNTED_KINDS = 1000;
export const MAX_COUNTED_FRAMES = 20;
export const COUNTING_MS = 15000;
export const DETACHED_MS = 3000;
// Chrome makes a list of all objects to count them, and goes over the whole heap for it.
export const MAX_COUNTED_HEAP_BYTES = 1024 * 1024 * 1024;
// How much browser_audit tells: of each thing wrong the first few elements, and all it can of one that was
// asked for.
export const AUDIT_LIMITS = {
  examples: 3,
  detailed: 50,
  why: 300,
  selector: 200,
  url: 200,
  robotsLine: 40,
};
export const MAX_AUDITED_FRAMES = 32;
// The script world of ours that a page is audited in.
export const AUDIT_WORLD = "chrome_control_mcp_audit";
// Rules of axe-core's that are off unless asked for: this one is of WCAG 2.2 AA, the others of AAA.
export const AUDIT_RULES_AA = ["target-size"];
export const AUDIT_RULES_AAA = [
  "color-contrast-enhanced",
  "identical-links-same-purpose",
  "meta-refresh-no-exceptions",
];
// What the page is asked for its own checks, and how much of each it gives.
export const AUDIT_FACTS = {
  examples: AUDIT_LIMITS.examples,
  chars: 300,
  urlChars: 2000,
  languages: 200,
  // The words of a link that say nothing of where it goes.
  vague: (
    "click here|click this|continue|details|go|here|info|learn more|link|more|more info|" +
    "more information|read more|right here|see more|start|this|this page|view|" +
    "aquí|haga clic aquí|leer más|más|más información|ver más|" +
    "hier|hier klicken|klicken sie hier|mehr|mehr erfahren|weiter|weiterlesen|" +
    "cliquez ici|en savoir plus|ici|lire la suite|plus|voir plus|" +
    "aqui|clique aqui|leia mais|mais|saiba mais|clicca qui|leggi tutto|qui|scopri di più|" +
    "klik hier|lees meer|meer|här|klicka här|läs mer|こちら|詳細"
  ).split("|"),
};
// The headers of the page itself that a check looks at, whole: a policy is longer than what is kept of others.
export const AUDITED_HEADERS = [
  "content-security-policy",
  "strict-transport-security",
  "x-content-type-options",
  "x-frame-options",
  "x-robots-tag",
];
export const MAX_AUDITED_HEADER_CHARS = 16 * 1024;
// As much of robots.txt as search engines read.
export const MAX_ROBOTS_TXT_CHARS = 500 * 1024;
export const ROBOTS_TXT_MS = 5000;
export const MAX_KEPT_DOCUMENTS = 20;
export const MAX_HEARD_ISSUES = 2000;
export const MAX_AUDIT_ERROR_CHARS = 300;
// How much of a trace is taken, as Chrome sends it, packed: some eight times that once it is read.
export const MAX_TRACE_BYTES = 24 * 1024 * 1024;
// And how much of it is handed over to be saved.
export const MAX_SAVED_TRACE_BASE64 = 24 * 1024 * 1024;

// What an agent is shown. A model is billed for an image by its pixels, and Claude scales any
// image whose long edge passes 1,568 px down to it anyway, so a view screenshot is taken at one
// image pixel per CSS pixel and no larger than that: about a thousand image tokens for a desktop
// viewport, where a 2x display's device pixels are four times the bytes for detail that is shrunk
// away before the model sees it. A zoom (ref, or a region) gives detail where it is wanted, up to the device's own
// pixels. A full-page view keeps one pixel per CSS pixel and fits both edges within 8,000 px, the
// largest image the API accepts. purpose "presentation" is untouched: the device's own pixels,
// lossless, saved to a file for people rather than shown to the model.
export const VIEW_MAX_EDGE_PX = 1568;

export const FULL_PAGE_VIEW_MAX_EDGE_PX = 8000;

// Chrome answers Page.captureScreenshot only once the tab produces a compositor frame, and a tab
// that is not the front tab of an on-screen window produces none: the capture then never returns.
// The session works in a tab of its own, beside the user's, so that is the ORDINARY case here --
// left alone the wait runs out the app's whole transport deadline, which resets the bridge and
// ends the session over one screenshot. A screencast makes Chrome composite a tab that is not on
// screen, so the capture is taken with one running; its frames are bounded to a single pixel
// because nothing reads them, and it is always stopped again.
export const FRAME_FORCING_SCREENCAST = {
  format: "jpeg",
  quality: 1,
  maxWidth: 1,
  maxHeight: 1,
  everyNthFrame: 1,
};

// A capture of a tab that IS on screen answers in milliseconds; this is the patience for one
// before the frame-forcing path is tried instead, long enough that a large full-page raster on a
// slow machine is not abandoned mid-way. Only a window in front is given it: one behind an IDE
// often gets no frames of its own, so its capture forces them from the start.
export const ON_SCREEN_CAPTURE_DEADLINE_MS = 4000;

// How long a snapshot remains reusable when a live in-page probe confirms zero DOM mutations,
// zero visibility-style mutations, same URL, same title, same scroll/visual viewport offset,
// same viewport size/scale/DPR, and same domEpoch. Eliminates redundant 200-400 ms full AX +
// DOMSnapshot captures across back-to-back browser_find / snapshot calls while still refreshing
// immediately on any page change.
export const SNAPSHOT_CACHE_TTL_MS = 20000;

// Default warm screencast lease duration after an interactive command finishes.
// Kept at 0 by default: live background-tab measurements (action_latency_e2e.mjs)
// show Chromium only pumps an immediate refresh frame on a fresh Page.startScreencast,
// while holding a warm 1x1 cast open across commands can hit Chromium's 1 Hz
// background-tab throttle (~1,020 ms). Starting/stopping per command costs ~1-2 ms
// (click completes in ~7-13 ms) with zero 1 s spikes. Tests can still override via
// setWarmFramesLeaseMs().
export const WARM_FRAMES_LEASE_MS = 0;

// Chrome draws nothing, and refuses a capture, while its GPU process starts again: after a driver
// reset, a computer that wakes up, or a crash of it. Measured at 0.2 s; asked again until this is over.
export const GPU_RESTART_MS = 3000;
export const GPU_RESTART_POLL_MS = 100;

// The bound on a forced capture. Every path here must end well inside the app's transport
// deadline so a screenshot that cannot be taken is one failed tool call, not a dead bridge.
export const FORCED_CAPTURE_DEADLINE_MS = 15000;

// CDP Input.dispatchKeyEvent modifier bitmask (Alt=1, Control=2, Meta=4, Shift=8).
// These tables are indexed by a caller-supplied token, so they carry NO prototype: a plain object
// literal answers "constructor"/"toString"/"valueOf" with an inherited member, and a lookup that
// treats a truthy hit as a real definition would accept a modifier or key that was never declared.
export const MODIFIER_BITS = Object.assign(Object.create(null), {
  alt: 1,
  control: 2,
  ctrl: 2,
  meta: 4,
  command: 4,
  cmd: 4,
  shift: 8,
});

// Named non-printable keys the model may press, mapped to their DOM code + legacy
// keyCode (needed so browser shortcuts like Control+A actually register).
export const KEY_DEFS = Object.assign(Object.create(null), {
  enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  tab: { key: "Tab", code: "Tab", keyCode: 9 },
  escape: { key: "Escape", code: "Escape", keyCode: 27 },
  esc: { key: "Escape", code: "Escape", keyCode: 27 },
  backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  delete: { key: "Delete", code: "Delete", keyCode: 46 },
  insert: { key: "Insert", code: "Insert", keyCode: 45 },
  space: { key: " ", code: "Space", keyCode: 32, text: " " },
  arrowup: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  home: { key: "Home", code: "Home", keyCode: 36 },
  end: { key: "End", code: "End", keyCode: 35 },
  pageup: { key: "PageUp", code: "PageUp", keyCode: 33 },
  pagedown: { key: "PageDown", code: "PageDown", keyCode: 34 },
  f1: { key: "F1", code: "F1", keyCode: 112 },
  f2: { key: "F2", code: "F2", keyCode: 113 },
  f3: { key: "F3", code: "F3", keyCode: 114 },
  f4: { key: "F4", code: "F4", keyCode: 115 },
  f5: { key: "F5", code: "F5", keyCode: 116 },
  f6: { key: "F6", code: "F6", keyCode: 117 },
  f7: { key: "F7", code: "F7", keyCode: 118 },
  f8: { key: "F8", code: "F8", keyCode: 119 },
  f9: { key: "F9", code: "F9", keyCode: 120 },
  f10: { key: "F10", code: "F10", keyCode: 121 },
  f11: { key: "F11", code: "F11", keyCode: 122 },
  f12: { key: "F12", code: "F12", keyCode: 123 },
  capslock: { key: "CapsLock", code: "CapsLock", keyCode: 20 },
  contextmenu: { key: "ContextMenu", code: "ContextMenu", keyCode: 93 },
});

// OEM punctuation -> [DOM code, Windows virtual key code]. ASCII charCodeAt is NOT the
// virtual key (e.g. '.' is 46 = VK_DELETE), so a chord like Control+/ needs the real VK.
export const OEM_KEYS = Object.assign(Object.create(null), {
  ";": ["Semicolon", 186],
  ":": ["Semicolon", 186],
  "=": ["Equal", 187],
  "+": ["Equal", 187],
  ",": ["Comma", 188],
  "<": ["Comma", 188],
  "-": ["Minus", 189],
  _: ["Minus", 189],
  ".": ["Period", 190],
  ">": ["Period", 190],
  "/": ["Slash", 191],
  "?": ["Slash", 191],
  "`": ["Backquote", 192],
  "~": ["Backquote", 192],
  "[": ["BracketLeft", 219],
  "{": ["BracketLeft", 219],
  "\\": ["Backslash", 220],
  "|": ["Backslash", 220],
  "]": ["BracketRight", 221],
  "}": ["BracketRight", 221],
  "'": ["Quote", 222],
  '"': ["Quote", 222],
});

// The character a printable key produces while Shift is HELD (US layout). A chord dispatches the
// unshifted token as its `text` otherwise, so "Shift+1" would insert "1" where the caller asked
// for "!" -- the wrong character, reported as the chord that was sent.
export const SHIFTED_KEYS = Object.assign(Object.create(null), {
  1: "!",
  2: "@",
  3: "#",
  4: "$",
  5: "%",
  6: "^",
  7: "&",
  8: "*",
  9: "(",
  0: ")",
  ";": ":",
  "=": "+",
  ",": "<",
  "-": "_",
  ".": ">",
  "/": "?",
  "`": "~",
  "[": "{",
  "\\": "|",
  "]": "}",
  "'": '"',
});

// macOS: the editing command each key chord means there. On Windows and Linux Chrome's own
// renderer turns Control+A into Select All; on macOS those bindings live in the operating
// system's key-binding table (Cocoa's NSStandardKeyBindingResponding), which a DevTools
// Input.dispatchKeyEvent never passes through -- so a synthetic Command+A, Backspace or
// Option+ArrowLeft reaches the page and edits nothing. The keyDown must carry the command
// itself, in Input.dispatchKeyEvent's `commands` field.
//
// Keyed by the modifiers in the fixed order Shift, Control, Alt, Meta, then the DOM `code`.
// Ported entry for entry from Playwright's macEditingCommands.ts (microsoft/playwright,
// packages/playwright-core/src/server/macEditingCommands.ts; Copyright 2017 Google Inc.,
// modifications copyright Microsoft Corporation; Apache License 2.0 -- see
// THIRD_PARTY_NOTICES.md), which transcribes Chromium's default macOS key bindings. Values keep
// the Cocoa selector spelling (trailing ':'); macEditingCommands() turns them into Chromium
// command names.
export const MAC_EDITING_COMMANDS = Object.assign(Object.create(null), {
  Backspace: "deleteBackward:",
  Enter: "insertNewline:",
  NumpadEnter: "insertNewline:",
  Escape: "cancelOperation:",
  ArrowUp: "moveUp:",
  ArrowDown: "moveDown:",
  ArrowLeft: "moveLeft:",
  ArrowRight: "moveRight:",
  F5: "complete:",
  Delete: "deleteForward:",
  Home: "scrollToBeginningOfDocument:",
  End: "scrollToEndOfDocument:",
  PageUp: "scrollPageUp:",
  PageDown: "scrollPageDown:",
  "Shift+Backspace": "deleteBackward:",
  "Shift+Enter": "insertNewline:",
  "Shift+NumpadEnter": "insertNewline:",
  "Shift+Escape": "cancelOperation:",
  "Shift+ArrowUp": "moveUpAndModifySelection:",
  "Shift+ArrowDown": "moveDownAndModifySelection:",
  "Shift+ArrowLeft": "moveLeftAndModifySelection:",
  "Shift+ArrowRight": "moveRightAndModifySelection:",
  "Shift+F5": "complete:",
  "Shift+Delete": "deleteForward:",
  "Shift+Home": "moveToBeginningOfDocumentAndModifySelection:",
  "Shift+End": "moveToEndOfDocumentAndModifySelection:",
  "Shift+PageUp": "pageUpAndModifySelection:",
  "Shift+PageDown": "pageDownAndModifySelection:",
  "Shift+Numpad5": "delete:",
  "Control+Tab": "selectNextKeyView:",
  "Control+Enter": "insertLineBreak:",
  "Control+NumpadEnter": "insertLineBreak:",
  "Control+Quote": "insertSingleQuoteIgnoringSubstitution:",
  "Control+KeyA": "moveToBeginningOfParagraph:",
  "Control+KeyB": "moveBackward:",
  "Control+KeyD": "deleteForward:",
  "Control+KeyE": "moveToEndOfParagraph:",
  "Control+KeyF": "moveForward:",
  "Control+KeyH": "deleteBackward:",
  "Control+KeyK": "deleteToEndOfParagraph:",
  "Control+KeyL": "centerSelectionInVisibleArea:",
  "Control+KeyN": "moveDown:",
  "Control+KeyO": ["insertNewlineIgnoringFieldEditor:", "moveBackward:"],
  "Control+KeyP": "moveUp:",
  "Control+KeyT": "transpose:",
  "Control+KeyV": "pageDown:",
  "Control+KeyY": "yank:",
  "Control+Backspace": "deleteBackwardByDecomposingPreviousCharacter:",
  "Control+ArrowUp": "scrollPageUp:",
  "Control+ArrowDown": "scrollPageDown:",
  "Control+ArrowLeft": "moveToLeftEndOfLine:",
  "Control+ArrowRight": "moveToRightEndOfLine:",
  "Shift+Control+Enter": "insertLineBreak:",
  "Shift+Control+NumpadEnter": "insertLineBreak:",
  "Shift+Control+Tab": "selectPreviousKeyView:",
  "Shift+Control+Quote": "insertDoubleQuoteIgnoringSubstitution:",
  "Shift+Control+KeyA": "moveToBeginningOfParagraphAndModifySelection:",
  "Shift+Control+KeyB": "moveBackwardAndModifySelection:",
  "Shift+Control+KeyE": "moveToEndOfParagraphAndModifySelection:",
  "Shift+Control+KeyF": "moveForwardAndModifySelection:",
  "Shift+Control+KeyN": "moveDownAndModifySelection:",
  "Shift+Control+KeyP": "moveUpAndModifySelection:",
  "Shift+Control+KeyV": "pageDownAndModifySelection:",
  "Shift+Control+Backspace": "deleteBackwardByDecomposingPreviousCharacter:",
  "Shift+Control+ArrowUp": "scrollPageUp:",
  "Shift+Control+ArrowDown": "scrollPageDown:",
  "Shift+Control+ArrowLeft": "moveToLeftEndOfLineAndModifySelection:",
  "Shift+Control+ArrowRight": "moveToRightEndOfLineAndModifySelection:",
  "Alt+Backspace": "deleteWordBackward:",
  "Alt+Enter": "insertNewlineIgnoringFieldEditor:",
  "Alt+NumpadEnter": "insertNewlineIgnoringFieldEditor:",
  "Alt+Escape": "complete:",
  "Alt+ArrowUp": ["moveBackward:", "moveToBeginningOfParagraph:"],
  "Alt+ArrowDown": ["moveForward:", "moveToEndOfParagraph:"],
  "Alt+ArrowLeft": "moveWordLeft:",
  "Alt+ArrowRight": "moveWordRight:",
  "Alt+Delete": "deleteWordForward:",
  "Alt+PageUp": "pageUp:",
  "Alt+PageDown": "pageDown:",
  "Shift+Alt+Backspace": "deleteWordBackward:",
  "Shift+Alt+Enter": "insertNewlineIgnoringFieldEditor:",
  "Shift+Alt+NumpadEnter": "insertNewlineIgnoringFieldEditor:",
  "Shift+Alt+Escape": "complete:",
  "Shift+Alt+ArrowUp": "moveParagraphBackwardAndModifySelection:",
  "Shift+Alt+ArrowDown": "moveParagraphForwardAndModifySelection:",
  "Shift+Alt+ArrowLeft": "moveWordLeftAndModifySelection:",
  "Shift+Alt+ArrowRight": "moveWordRightAndModifySelection:",
  "Shift+Alt+Delete": "deleteWordForward:",
  "Shift+Alt+PageUp": "pageUp:",
  "Shift+Alt+PageDown": "pageDown:",
  "Control+Alt+KeyB": "moveWordBackward:",
  "Control+Alt+KeyF": "moveWordForward:",
  "Control+Alt+Backspace": "deleteWordBackward:",
  "Shift+Control+Alt+KeyB": "moveWordBackwardAndModifySelection:",
  "Shift+Control+Alt+KeyF": "moveWordForwardAndModifySelection:",
  "Shift+Control+Alt+Backspace": "deleteWordBackward:",
  "Meta+NumpadSubtract": "cancel:",
  "Meta+Backspace": "deleteToBeginningOfLine:",
  "Meta+ArrowUp": "moveToBeginningOfDocument:",
  "Meta+ArrowDown": "moveToEndOfDocument:",
  "Meta+ArrowLeft": "moveToLeftEndOfLine:",
  "Meta+ArrowRight": "moveToRightEndOfLine:",
  "Shift+Meta+NumpadSubtract": "cancel:",
  "Shift+Meta+Backspace": "deleteToBeginningOfLine:",
  "Shift+Meta+ArrowUp": "moveToBeginningOfDocumentAndModifySelection:",
  "Shift+Meta+ArrowDown": "moveToEndOfDocumentAndModifySelection:",
  "Shift+Meta+ArrowLeft": "moveToLeftEndOfLineAndModifySelection:",
  "Shift+Meta+ArrowRight": "moveToRightEndOfLineAndModifySelection:",
  "Meta+KeyA": "selectAll:",
  "Meta+KeyC": "copy:",
  "Meta+KeyX": "cut:",
  "Meta+KeyV": "paste:",
  "Meta+KeyZ": "undo:",
  "Shift+Meta+KeyZ": "redo:",
});

// The assistant's on-page CONTROL PRESENCE: a page-injected overlay so the user SEES that the
// assistant is driving this tab and where its pointer is -- distinct from their untouched OS
// cursor. It is a prominent neon-pink pointer (with a pulsing halo), a viewport frame, and an
// "AI CONTROL" badge. Cosmetic only (never a security boundary): a hostile page can hide it but
// cannot use it to drive input. It is auto-hidden while a screenshot is captured so it never
// bleeds into the image the model reads (and does not obscure page media in a capture).
// How much of what the page says is kept, and how much of any one thing it says.
//
// Both are page-controlled: the text of a console message and the URL of a request are written by
// the site, not by us. A cap on each entry keeps one enormous string from filling a reply, and a
// cap on the ring keeps a page that logs in a loop from growing the worker without bound.
export const MAX_CONSOLE_ENTRIES = 200;

export const MAX_NETWORK_ENTRIES = 200;

export const MAX_PENDING_REQUESTS = 500;

// Of how many frames in the page's process the requests from before the attachment are asked for, and how
// long whoever wants to see them waits for the answers. A page that is free answers in a few milliseconds.
export const MAX_EARLIER_FRAMES = 20;

export const EARLIER_REQUESTS_MS = 1000;

export const MAX_ENTRY_TEXT_CHARS = 512;

export const MAX_ENTRY_URL_CHARS = 512;

export const AGENT_CURSOR_ID = "__chrome_control_mcp_agent_cursor__";

export const CONTROL_STYLE_ID = "__chrome_control_mcp_control_style__";

export const CONTROL_FRAME_ID = "__chrome_control_mcp_control_frame__";

export const CONTROL_BADGE_ID = "__chrome_control_mcp_control_badge__";

// The ids the presence overlay owns, for bulk hide/remove.
export const PRESENCE_IDS = [
  CONTROL_STYLE_ID,
  CONTROL_FRAME_ID,
  CONTROL_BADGE_ID,
  AGENT_CURSOR_ID,
];

// Where a tab's agent cursor is parked until the first real pointer action moves it.
export const PARKED_CURSOR = Object.freeze({ x: 24, y: 24 });

// Three short numbers and nothing else, as every release has been called.
export const VERSION_PATTERN = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;

export const MAX_PROFILE_NAME_CHARS = 64;

// Enough for a long run; a cap because the timeline is held in memory and a
// runaway loop must not be able to grow it without bound.
export const MAX_TIMELINE_ENTRIES = 5000;

export const WINDOWS_RESERVED_SEGMENT =
  /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

// Screencast settings for a recording, as opposed to the single-frame forcing
// used by screenshots: JPEG because it is what the protocol offers, and a
// bounded size so a large page does not make every frame enormous.
export const RECORDING_SCREENCAST = {
  format: "jpeg",
  quality: 80,
  maxWidth: 1280,
  maxHeight: 800,
  everyNthFrame: 1,
};

// "many" starts at this share of the page's elements, and never below this many changes.
export const DOM_MANY_SHARE = 0.05;

export const DOM_MANY_MIN = 20;

// An opted-in snapshot waits until the page has made no change for this long, at most this long.
export const SNAPSHOT_QUIET_MS = 100;

export const SNAPSHOT_SETTLE_CAP_MS = 1500;

export const SNAPSHOT_SETTLE_POLL_MS = 25;

// How much of the focused element's name a reply carries.
export const MAX_FOCUS_NAME_CHARS = 80;

// -- File pickers -----------------------------------------------------------------
//
// Chrome refuses a native file dialog to a tab that is not the active tab of its window (measured:
// the input's chooser is cancelled and the page gets a `cancel` event), and shows one over whatever
// the user is doing when it is -- and an agent could not operate it either way. So while one of the
// session's commands that can make a page ask for a file is running (and for a moment after), the
// page's request is caught instead of shown: an <input type=file> through CDP's own file-chooser
// interception, and the File System Access picker (showOpenFilePicker) through a stand-in the page
// is given while the debugger is attached. browser_upload with no ref then answers it with the
// agent's files. Outside that window nothing is caught: the user's own clicks on an upload button,
// even in a tab the assistant holds, open the ordinary dialog.
export const PICKER_STATE_KEY = "__chrome_control_mcp_picker__";

export const PICKER_BINDING = "__chrome_control_mcp_picker_opened__";

// How long a page's showOpenFilePicker call waits for the agent before it is answered the way a
// dismissed dialog would be (AbortError). A dialog left open forever would leave the page's button
// stuck.
export const PICKER_ABANDON_MS = 5 * 60000;

// -- Agent clipboards ---------------------------------------------------------------
//
// The operating system has one clipboard, and every agent and the user shared it: an agent's
// Ctrl+V pasted whatever was last copied anywhere on the machine -- the user's own copy, or another
// agent's -- and its copy replaced the user's. A page's own copy button was worse: agent tabs run
// under focus emulation, so a background page believes it is focused, and Chrome lets a focused
// page write the system clipboard. Chrome has no clipboard per tab or per extension, so each agent
// gets one here instead, and nothing an agent does reaches the system clipboard at all.
//
// One per agent, keyed like its tab group: this session plus the agent name its tab was opened
// with ("" for the session's shared group). Held in this worker's memory only -- never in
// chrome.storage, never on disk -- bounded, and cleared when the agent lets go of its last tab or
// the session is stood down (its server exited, or the user paused the bridge).
//
// Three ways in, one store:
//   - the agent's own copy, cut and paste chords, which handlePressKey answers here instead of
//     sending to Chrome as keys (which is what would read or write the system clipboard);
//   - browser_clipboard, which writes, reads, clears, copies, cuts and pastes;
//   - the page's clipboard API in a held tab, through a stand-in that asks this worker, honoured
//     only while one of the agent's own input commands on that tab runs and for 2 s after.
export const CLIPBOARD_STATE_KEY = "__chrome_control_mcp_clipboard__";

export const CLIPBOARD_BINDING = "__chrome_control_mcp_clipboard_call__";

// How long a page's clipboard call waits for this worker before it is refused, so a page whose
// tab was let go of mid-call is not left with a promise that never settles.
export const CLIPBOARD_PAGE_CALL_MS = 10000;

// <audio>/<video> elements are frequently absent or unnamed in the AX tree (no native
// controls), so the model gets no ref to drive browser_media. Surface them directly from
// the DOM (by tag) as ref'd capture nodes, deduped against what the AX pass already emitted.
// Each element costs its own serial DOM.describeNode round trip and the list is page-controlled,
// so it is capped twice: at a fixed ceiling (a page can trivially carry 50,000 <video> tags, and
// 50,000 round trips outlive the bridge's I/O deadline and tear the connection down) and at
// whatever is left of the snapshot's node budget. A cap that bit is reported, never hidden.
export const MAX_MEDIA_NODES = 100;

// The same ceiling, for the same reason, on the file inputs collected below: each costs a serial
// round trip and the count is the page's to choose. Lower, because a page with more than a few
// dozen file inputs is not a page anyone is uploading to by name.
export const MAX_FILE_INPUT_NODES = 50;

export const MAX_IFRAME_NODES = 50;

export const MAX_LIST_FRAMES = 100;

// Bringing an element into view moves the page, and the move is not always finished when the
// command that asked for it returns. A box read while the page is still settling describes where
// the element WAS: the point taken from it stays fixed in the viewport while the element slides
// out from under it, and the action then lands on whatever has moved into that spot. Measured on
// the macOS runner, a scroll aimed at the fixture's scroll region was dispatched at a point that
// hit DIV#shadow-host -- a different section of the page, with nothing scrollable under it.
//
// The page's own offsets say when it has stopped. Two consecutive reads that agree is the answer
// in the common case where the scroll was instant, and costs two round trips; a page still moving
// is given a short budget to come to rest and is not waited on beyond it, because an action at a
// slightly stale point is still better than no action at all.
export const SCROLL_SETTLE_POLLS = 8;

export const SCROLL_SETTLE_STEP_MS = 24;

// How long to keep watching for a wheel to take effect when nothing has moved yet and the chain
// under the point still had somewhere to go. Long enough for a heavily zoomed page's animated
// scroll to begin, short enough that a wheel which genuinely missed its scroller does not hold the
// reply for noticeably longer than it already waits.
export const SCROLL_START_GRACE_MS = 600;

export const MOUSE_BUTTONS = { left: 1, right: 2, middle: 4 };

// Where in its box a ref click aims: the centre first, then points around it. Something drawn
// over the centre -- a macOS overlay scrollbar, which appears over the page's right edge whenever
// the page scrolls (the element's own scroll into view included), a sticky header over its top
// -- covers only part of the element, and a user clicks the part they can see.
export const CLICK_SAMPLES = [
  [0.5, 0.5],
  [0.25, 0.5],
  [0.5, 0.25],
  [0.5, 0.75],
  [0.75, 0.5],
  [0.25, 0.25],
  [0.25, 0.75],
  [0.75, 0.25],
  [0.75, 0.75],
];

// A macOS overlay scrollbar shows over the page's edge while the page scrolls -- the element's own
// scroll into view included -- and fades about 0.75 s after it stops (measured). An element that
// only the scrollbar covers is given that long to come clear, re-tested every poll.
export const SCROLLBAR_FADE_MS = 1000;

export const SCROLLBAR_POLL_MS = 100;

// How much longer than the wait itself a page may take to answer it before the evaluate is
// terminated: a page under load runs its own timers late.
export const PAGE_DELAY_GRACE_MS = 5000;

// How soon after a look at a page that is waited on a change in it may bring the next (see
// PausesUntilChange). It doubles with each pause that a change ended, up to the length of one that none
// did, so a page that never stops changing is not looked at more often than one that never does.
export const WAIT_REST_MS = 10;

// How many frames of a page tell of their changes while words are waited for in all of them. In more
// than that a change is found by the next look.
export const MAX_WATCHED_FRAMES = 16;

// How many polls in a row may go untimed (the page could not run a timer) before a wait gives up
// rather than spinning through its deadline.
export const MAX_UNTIMED_POLLS = 5;

// -- file upload ------------------------------------------------------------
//
// CDP's own file API (DOM.setFileInputFiles) answers "Not allowed" to a chrome.debugger session,
// so a file is handed to the page the way the page itself would build one: the bytes arrive here
// over the bridge, and a function running IN the page makes a File out of them and assigns it
// through a DataTransfer. That is ordinary web platform behaviour and needs no privileged API.
// The input then holds a real File -- name, size, type, and contents -- and the page's own change
// handler runs, so a site that reads files[0] or submits the form sees exactly what the user's
// own choice would have given it.
//
// The bytes arrive in pieces because they must: Chrome caps one native-messaging message from a
// host at 1 MiB, so the app sends a file as a series of uploadChunk commands and then one upload
// command naming the element and the files to assign. Chunks are held here only between those
// calls, are bounded in size and number, and are dropped whenever the session ends.
//
// This tool can put any file the user can read onto any page the session is on. That is the point
// of it and also its risk: it is a mutating tool, absent from the read-only profile, and the app
// refuses a path outside CHROME_CONTROL_MCP_UPLOAD_ROOTS when that is set.
// Bounds on what may be held here at once. The app enforces the same ceiling before it sends
// anything; this is the side that must not be talked into holding more than it should.
export const MAX_UPLOAD_BASE64 = 24 * 1024 * 1024;

export const MAX_UPLOAD_CHUNKS = 64;

export const MAX_UPLOADS_IN_FLIGHT = 8;

// Page-staged uploads hold bytes inside the page (not the service worker), so folder uploads
// (webkitdirectory) can stage up to 200 files without increasing service worker RAM.
export const MAX_STAGED_UPLOADS_IN_FLIGHT = 200;

// Maximum session-tracked page-triggered downloads retained per session.
export const MAX_TRACKED_DOWNLOADS = 50;

// Maximum response body characters returned by browser_network(request_id).
export const MAX_NETWORK_BODY_CHARS = 32768;

// Header names whose values are always redacted before leaving Chrome.
export const REDACTED_NETWORK_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "x-auth-token",
  "x-csrf-token",
  "x-xsrf-token",
  "x-session-token",
  "api-key",
  "apikey",
]);

// Read-only CSS properties allowed on browser_box(computed_styles).
export const ALLOWED_COMPUTED_STYLES = new Set([
  "display",
  "visibility",
  "opacity",
  "pointer-events",
  "position",
  "z-index",
  "overflow",
  "overflow-x",
  "overflow-y",
  "color",
  "background-color",
  "font-size",
  "font-weight",
  "font-family",
  "line-height",
  "text-align",
  "text-decoration",
  "cursor",
  "width",
  "height",
  "min-width",
  "max-width",
  "min-height",
  "max-height",
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "border",
  "border-radius",
  "box-sizing",
  "flex-direction",
  "justify-content",
  "align-items",
  "gap",
  "grid-template-columns",
  "transform",
  "transition",
  "animation-name",
  "content-visibility",
  "user-select",
  "white-space",
  "text-overflow",
]);

// Network throttling presets for browser_emulate(network_preset).
export const NETWORK_PRESETS = Object.assign(Object.create(null), {
  none: {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  },
  offline: {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  },
  slow_3g: {
    offline: false,
    latency: 400,
    downloadThroughput: 50 * 1024,
    uploadThroughput: 50 * 1024,
  },
  fast_3g: {
    offline: false,
    latency: 150,
    downloadThroughput: 180 * 1024,
    uploadThroughput: 84 * 1024,
  },
  "4g": {
    offline: false,
    latency: 20,
    downloadThroughput: 4 * 1024 * 1024,
    uploadThroughput: 3 * 1024 * 1024,
  },
});

// A browser_upload's pieces go straight into the page as they arrive (1.11.0, uploadStage), so the
// worker holds only a count. These bound what one upload may claim, whatever the app says: the
// file's size, and one piece -- what one bridge message carries.
export const MAX_STAGED_UPLOAD_BYTES = 8 * 1024 * 1024 * 1024;

export const MAX_STAGE_PIECE_BASE64 = 512 * 1024;

// The pieces of one file on their way into the page at once. The next one crosses the bridge meanwhile.
export const MAX_STAGE_PIECES_UNDERWAY = 3;

// How much the page gathers before folding it into a Blob, which Chrome keeps outside the page's
// heap and spills to disk when large: a large file never sits in the page as arrays of bytes.
export const STAGE_FOLD_BYTES = 8 * 1024 * 1024;

// Files Chrome opens by their path are copied into the page up to this many bytes a call, so what is
// done to them on the disk afterwards does not matter. Larger ones the page reads from the disk when
// it wants them, as it would after a person's own choice.
export const MAX_COPIED_UPLOAD_BYTES = 32 * 1024 * 1024;

export const UPLOAD_TTL_MS = 10 * 60000;

// How long to wait for that scrollend. A scroll that moves nothing -- an edge already reached,
// nothing scrollable under the pointer -- never fires one, and that is the answer: it moved 0.
// When scrollRoom(context, deltaY) is already 0 before dispatching the wheel, use the shorter
// edge timeout so edge scrolls return in ~120 ms instead of sitting out the full 2,000 ms.
export const SCROLL_END_TIMEOUT_MS = 2000;
export const SCROLL_EDGE_TIMEOUT_MS = 120;

// The page's own listener gives up later than that, so an end that arrives just after this race
// was abandoned still clears the listener rather than leaving it on the page.
export const SCROLL_END_PAGE_TIMEOUT_MS = 5000;

// Caps for the tab listing. Titles and URLs are page-controlled (history.pushState rewrites both
// at will) and this tool is read-only, so its reply reaches the model with no confirmation: an
// uncapped listing puts unbounded page-chosen strings into that context and can outgrow the
// relay's frame. The per-string caps mirror kMaxUrlChars/kMaxTitleChars on the C++ side.
export const MAX_LIST_TABS = 100;

export const MAX_TAB_TITLE_CHARS = 300;

export const MAX_TAB_URL_CHARS = 2048;

export const GROUP_COLORS = new Set([
  "grey",
  "blue",
  "red",
  "yellow",
  "green",
  "pink",
  "purple",
  "cyan",
  "orange",
]);

// How long a new window is watched for a compositor-granted focus. The window maps and the
// compositor answers within roughly a frame or two; a focus that lands after this is attributed to
// the user rather than to the window being opened.
export const NEW_WINDOW_FOCUS_SETTLE_MS = 200;

// -- site permissions (chrome.contentSettings) -------------------------------
//
// Grant/block/reset a site permission (geolocation, notifications, camera, mic, ...) for an
// origin, so automation can pre-answer the permission prompts that would otherwise block a
// flow. Uses the native, origin-scoped contentSettings API rather than a tab-attached CDP
// Browser.* call (which is unreliable through chrome.debugger). Only a fixed allowlist of
// content types and settings is accepted and the origin is reduced to a validated http(s)
// pattern, so a page can neither widen its own grants nor steer the pattern.
export const PERMISSION_TYPES = {
  geolocation: "location",
  notifications: "notifications",
  camera: "camera",
  microphone: "microphone",
  images: "images",
  javascript: "javascript",
  popups: "popups",
  automatic_downloads: "automaticDownloads",
};

export const PERMISSION_SETTINGS = ["allow", "block", "ask"];

// What Chrome actually accepts, per type. "ask" is meaningful only where there is a prompt to
// show: javascript, images and popups are on-or-off, and asking for "ask" on them is rejected by
// the API rather than treated as a default. Anything not listed takes the full set.
export const SETTINGS_BY_PERMISSION = {
  javascript: ["allow", "block"],
  images: ["allow", "block"],
  popups: ["allow", "block"],
};

// A single concrete host: a dotted name, or a bracketed IPv6 literal. "*" is NOT a forbidden
// host code point in the URL standard, so `new URL("https://*")` parses with host "*" -- and
// that host would reach chrome.contentSettings as the pattern "https://*/*", which grants the
// permission on EVERY https origin in the profile. A permission is scoped to one site by
// definition, so anything that is not one host is refused rather than widened.
export const CONCRETE_HOST =
  /^(\[[0-9a-f:.]+\]|[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*)$/i;

// -- web storage (localStorage / sessionStorage) -----------------------------
//
// Read or write the active tab's local/session storage: get/set/remove/clear/keys. Chrome's
// extension debugger transport does NOT expose the CDP DOMStorage domain, even though raw CDP
// defines it. Run instead in a named ISOLATED WORLD: it shares the document's storage area but
// has its own pristine global/prototypes, so page code cannot shadow localStorage or replace
// Storage.prototype methods to forge reads/no-op writes. The function also compares the live
// origin before touching anything. Returned keys and values are capped so a huge store cannot
// flood the transport.
export const MAX_STORAGE_VALUE_CHARS = 20000;

export const MAX_STORAGE_KEYS = 500;

// A key NAME is page-controlled too, and the count cap alone bounds nothing: 500 names of a
// megabyte each is a half-gigabyte reply that never parses as a frame.
export const MAX_STORAGE_KEY_CHARS = 512;

// -- cookies (chrome.cookies) ------------------------------------------------
//
// Read/set/remove cookies for an origin via the native chrome.cookies API (reliable + covers
// httpOnly cookies a page's document.cookie cannot). SENSITIVE: get returns cookie VALUES,
// which can include session tokens, and set can install a session cookie -- the tool is gated
// (confirmed each call) and its scope is bound to a validated http(s) url; a set is confined by
// the API to that url's domain, so it cannot forge a cookie for an unrelated site. Values and
// the returned list are capped so a large jar cannot flood the transport.
export const COOKIE_SAME_SITE = {
  no_restriction: "no_restriction",
  lax: "lax",
  strict: "strict",
};
