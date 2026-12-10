import {
  AGENT_CURSOR_ID,
  ALLOWED_COMPUTED_STYLES,
  CLICK_SAMPLES,
  CLIPBOARD_BINDING,
  CLIPBOARD_STATE_KEY,
  CONTROL_BADGE_ID,
  CONTROL_FRAME_ID,
  FORCED_CAPTURE_DEADLINE_MS,
  FRAME_FORCING_SCREENCAST,
  KEY_DEFS,
  MAX_CAPTURE_NODES,
  MAX_CONSOLE_ENTRIES,
  MAX_ENTRY_TEXT_CHARS,
  MAX_ENTRY_URL_CHARS,
  MAX_FILE_INPUT_NODES,
  MAX_LIST_FRAMES,
  MAX_LIST_TABS,
  MAX_MEDIA_NODES,
  MAX_NETWORK_BODY_CHARS,
  MAX_NETWORK_ENTRIES,
  MAX_PDF_BASE64,
  MAX_PENDING_REQUESTS,
  MAX_SHOT_BASE64,
  MAX_SHOT_EDGE_PX,
  MAX_STAGED_UPLOADS_IN_FLIGHT,
  MAX_STAGED_UPLOAD_BYTES,
  MAX_STAGE_PIECE_BASE64,
  MAX_STORAGE_KEYS,
  MAX_STORAGE_KEY_CHARS,
  MAX_STORAGE_VALUE_CHARS,
  MAX_TAB_TITLE_CHARS,
  MAX_TAB_URL_CHARS,
  MAX_TIMELINE_ENTRIES,
  MAX_TRACKED_DOWNLOADS,
  MAX_UNTIMED_POLLS,
  MAX_UPLOADS_IN_FLIGHT,
  MAX_UPLOAD_BASE64,
  MAX_UPLOAD_CHUNKS,
  MODIFIER_BITS,
  MOUSE_BUTTONS,
  NAV_TIMEOUT_MS,
  NETWORK_PRESETS,
  NEW_WINDOW_FOCUS_SETTLE_MS,
  ON_SCREEN_CAPTURE_DEADLINE_MS,
  PAGE_DELAY_GRACE_MS,
  PARKED_CURSOR,
  PERMISSION_SETTINGS,
  PERMISSION_TYPES,
  PICKER_BINDING,
  PICKER_STATE_KEY,
  PRESENCE_IDS,
  RECORDING_SCREENCAST,
  SCROLLBAR_FADE_MS,
  SCROLLBAR_POLL_MS,
  SCROLL_EDGE_TIMEOUT_MS,
  SCROLL_END_TIMEOUT_MS,
  SCROLL_SETTLE_POLLS,
  SCROLL_SETTLE_STEP_MS,
  SCROLL_START_GRACE_MS,
  SETTINGS_BY_PERMISSION,
  SNAPSHOT_CACHE_TTL_MS,
  SNAPSHOT_QUIET_MS,
  SNAPSHOT_SETTLE_CAP_MS,
  SNAPSHOT_SETTLE_POLL_MS,
  STAGE_FOLD_BYTES,
  UNFOCUSED_CAPTURE_DEADLINE_MS,
  UPLOAD_TTL_MS,
  VERSION_PATTERN,
  VIEW_MAX_EDGE_PX,
  WARM_FRAMES_LEASE_MS,
} from "./lib/constants.js";
import {
  PRESENCE_OVERLAY_CSS,
  REMOVE_PRESENCE_SCRIPT,
  SCROLLER_PATH_SOURCE,
  agentCopyFn,
  agentPasteFn,
  clipboardCaptureFn,
  clipboardChord,
  clipboardRestoreFn,
  clipboardStandInScript,
  clipboardTargetFn,
  cursorNudgeScript,
  describeFocus,
  domChangesScript,
  filePickerArmScript,
  filePickerRestoreScript,
  filePickerShimScript,
  fillFieldFn,
  fillFormBatchFn,
  filledSoFar,
  pageReadFn,
  pointLandsOnFn,
  presenceFreeReadScript,
  presenceVisibilityScript,
  resolveFileInputFrom,
  scrollContextFn,
  scrollDistance,
  scrollEndScript,
  scrollMovedFn,
  scrollOffsetsAndContextFn,
  scrollOffsetsFn,
  scrollRoom,
  scrollToEdgeFn,
  selectCallArgs,
  selectOptionFn,
  stageAppendFn,
  summarizeChanges,
  whollyInViewFn,
} from "./lib/dom_scripts.js";
import {
  boundedCount,
  boundedMs,
  clickCountOf,
  documentHitPoint,
  keyDownEvent,
  keyEventBase,
  keystrokeDefinition,
  mouseButton,
  parseChord,
  parseModifiers,
  quadCenter,
  quadPoint,
  quadRect,
  scrollAmountPx,
  scrollDirection,
  scrollEdge,
} from "./lib/input_keys.js";
import {
  base64ToBytes,
  bytesToBase64,
  fullPageViewFactor,
  pngSize,
  reshapePng,
  screenshotRequest,
  viewFactor,
  zoomCrop,
  zoomFactor,
} from "./lib/png.js";
import {
  axRootTitle,
  buildActionableMap,
  buildBoundsMap,
  buildHrefMap,
  buildNodes,
  buildPlaceholderMap,
  capFrameUrls,
  collectFrameUrls,
  collectOmittedFrames,
  countFrames,
  extractSnapshotMediaAndFileInputs,
  filterSnapshotToFrame,
  flattenFrameTree,
  mainDocumentBackends,
  markOffscreen,
  visibleRect,
} from "./lib/snapshot_tree.js";
import {
  agentArg,
  base64ByteLength,
  boundedTail,
  boundedText,
  capField,
  checkOriginPolicy,
  cleanProfileName,
  compareVersions,
  compileSafeUrlRegex,
  consoleArgText,
  cookieDetails,
  cookieReachesAny,
  cookieView,
  defaultDialogAccept,
  dialogSourceMatches,
  generatedProfileName,
  groupUpdateFrom,
  hostOf,
  isInlineRequestUrl,
  mergeOriginPolicies,
  normalizeUrl,
  originOf,
  originPattern,
  originsMatch,
  parseOriginPolicy,
  popupUrlsMatch,
  printPageOptions,
  pushBounded,
  raceDeadline,
  randomHex,
  readFormat,
  readScope,
  readWindow,
  recordingFrame,
  recordingResolution,
  relatedHosts,
  relativeName,
  sanitizeHeaders,
  shotMatchesRender,
  storageIdFor,
  storedPairs,
  suppliedNumber,
  tabSettledAt,
  tabStripText,
  topFrameOf,
  topFramesOf,
  transientReadError,
  validateDeviceMetrics,
  validateRelativeDownloadFilename,
  waitDurationMs,
} from "./lib/utils.js";

// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
//
// Chrome Control MCP -- background service worker.
//
// Unit 6 scope: the DOM READ path. The extension connects to the native host over
// Chrome native messaging (the chrome_control_mcp relay), waits for the bridge to come up,
// then answers command frames forwarded from the Chrome Control MCP assistant:
//   - snapshot  : attach the DevTools protocol to the active tab and build the filtered
//                 DOM capture the model reads (roles/names from the accessibility tree,
//                 geometry from a DOM snapshot, joined by backendNodeId).
//   - read      : return the active tab's text or html.
//   - navigate / back / forward / reload : drive history via chrome.tabs.
//   - listTabs / selectTab / newTab / closeTab : tab management via chrome.tabs.
//   - click / type / pressKey / scroll : input injected over CDP Input (unit 7).
//   - screenshot : a PNG of the active tab via CDP Page.captureScreenshot (unit 8).
//   - clickAt : coordinate click at screenshot pixels, dpr-converted to CSS px (unit 9).
//   - dialog : arm the next JS dialog's response + report the last one (unit 10); dialogs
//              are auto-answered by an onEvent handler so the page never wedges.
//
// PROTOCOL: the native host is a thin relay in strict request/reply. For every
// {type:"command", id, cmd, ...} frame this worker replies EXACTLY ONCE with
// {type:"result", id, cmd, payload} or {type:"error", id, cmd, error}. It NEVER sends
// an unsolicited frame (that would desync the relay's one-op pump). The relay's own
// {type:"bridge_ready"|"bridge_unavailable"} frames are informational. A {type:"cancel"} frame
// retires whatever command is in flight -- the polling handlers stop and that command answers
// with its own error -- and is itself never replied to, so the pump stays in step.
//
// SECURITY: page content is untrusted DATA. The worker never eval()s page-controlled
// strings, never lets a page decide what is permitted, and only navigates to http(s).
// The real control against a hostile page is the assistant-side confirmation gate.

const HOST_NAME = "com.chromecontrolmcp.browser";

// Bridge protocol version the extension speaks; must match kBrowserBridgeProtocol on
// the native side. A mismatch is surfaced rather than silently tolerated.
//
// 2: command frames may name the tab they act on (`tab_id`), replies say which tab they acted on
// (`tabId`, with that tab's own `domEpoch`) and which tabs the session stopped holding
// (`goneTabIds`). A protocol-1 extension would ignore `tab_id` and act on whatever its single
// current tab was -- the wrong page, silently -- which is why this is a version and not a field.
const BRIDGE_PROTOCOL = 2;

function isExtensionOverlayCspError(entry) {
  if (!entry || typeof entry.text !== "string") {
    return false;
  }
  return (
    entry.text.includes("__chrome_control_mcp_") &&
    /Content Security Policy/i.test(entry.text)
  );
}

function recordConsole(tab, entry) {
  if (isExtensionOverlayCspError(entry)) {
    return;
  }
  if (entry && entry.epoch === undefined) {
    entry.epoch = tab.domEpoch;
  }
  if (entry && Array.isArray(entry.frames) && entry.frames.length > 3) {
    entry.frames = entry.frames.slice(0, 3);
  }
  if (entry && entry.level === "error") {
    tab.consoleErrors += 1;
  }
  // Coalesce consecutive identical log entries (e.g. repeated framework warnings in a render
  // loop) into a single record carrying `count` so the ring and model context stay readable.
  const prev =
    tab.consoleEntries.length > 0
      ? tab.consoleEntries[tab.consoleEntries.length - 1]
      : null;
  if (
    prev &&
    entry &&
    prev.level === entry.level &&
    prev.text === entry.text &&
    (prev.source || "console") === (entry.source || "console") &&
    (prev.at || null) === (entry.at || null)
  ) {
    prev.count = (prev.count || 1) + 1;
    if (entry.timestamp_ms !== undefined) {
      prev.timestamp_ms = entry.timestamp_ms;
    }
    return;
  }
  tab.consoleDropped += pushBounded(
    tab.consoleEntries,
    entry,
    MAX_CONSOLE_ENTRIES,
  );
}

function recordNetwork(tab, entry, detail = null) {
  const dropped = pushBounded(tab.networkEntries, entry, MAX_NETWORK_ENTRIES);
  tab.networkDropped += dropped;
  if (detail && entry.request_id) {
    tab.networkDetails.set(entry.request_id, detail);
    if (tab.networkDetails.size > MAX_NETWORK_ENTRIES) {
      const oldest = tab.networkDetails.keys().next();
      if (!oldest.done) {
        tab.networkDetails.delete(oldest.value);
      }
    }
  }
}

// Everything one assistant session owns that is not about one particular page.
//
// A session is one MCP server: one native port, one relay, one server process. Several agents can
// sit behind one server -- sub-agents, parallel tasks of the same client -- and the server cannot
// tell them apart. So nothing about a PAGE lives here: that is on the tab (makeTabState), and a
// command names the tab it means. When this record held one "current tab" with one snapshot, one
// screenshot transform and one debugger attachment, agent B opening a tab silently moved agent A,
// and switching between two tabs detached the first and wiped its logs, refs and dialog arm.
function makeSession(hub = CC_HUB) {
  return {
    // The native host this session's port belongs to (see "Native hosts"). Every session of one
    // host is invisible to every session of the other.
    hub,

    // Whether the relay behind this port has sent anything yet (see anyPortOpen).
    heardFrom: false,

    port: null,

    // The recording this session is making, or null. Holding it here rather
    // than in the offscreen document is what makes a session's death able to
    // clean it up: releaseAttachedState finds it because it is session state
    // like any other.
    //
    // { id, tabId, startedAt, filename, timeline: [...] }
    recording: null,

    // True when this port was opened to look for a server and every one that
    // was offered is already held. Losing such a port must not start the
    // reconnect cycle, which would open a surplus port every two seconds.
    surplus: false,

    // True for a port opened only to look for a server nothing holds yet (the alarm's probe, or a
    // relay saying a new server has published). Its loss must clear the probe flag, or no further
    // probe is ever made -- which is how a second editor went unattached for a whole day.
    probe: false,

    // Which server this port is attached to, as the pid string the relay
    // offered, or "" before any offer has been answered. A session identifies
    // its server by this rather than by anything it could look up itself.
    serverId: "",

    health: { connected: false, bridge: null, error: null },

    // True only while the host has completed the bridge_ready handshake AND declared the exact
    // protocol this worker speaks. Command frames are privileged (input injection, cookies, web
    // storage, permissions), so they run only against a bridge that announced itself and agrees on
    // the frame shape: a detected protocol skew has to STOP something to be a check at all, and an
    // unannounced host must not get a command executed on its say-so. Cleared on
    // bridge_unavailable and on port loss.
    bridgeReady: false,

    // The tabs this session holds, by Chrome tab id. A tab is held from the moment the session
    // adopts it (the user's tab it was handed, or one it picked with browser_select_tab), opens it
    // (browser_new_tab, browser_window new), or a page it is driving opens it during one of its
    // commands (a target=_blank link, window.open) -- until the tab closes, the user takes it back
    // by dragging it out of the AI group, or the session releases it. Holding is exclusive: no
    // other session may act on a held tab.
    tabs: new Map(),

    // The tab a command acts on when it names none. Only ever a tab this session holds. When it
    // closes, the session moves to another tab it holds; with none left it says so rather than
    // taking over a tab the user is using -- Chrome activates a neighbour on close, and that
    // neighbour is the user's.
    currentTabId: null,

    // The window the session works in: where tab listings, tab indices and new tabs resolve. It
    // outlives the current tab, so a new tab still opens beside the work after that tab closes.
    sessionWindowId: null,

    // The session's tab groups, one per agent per window, keyed by groupKey(windowId, agent). A
    // tab group belongs to exactly one window, so an agent working in two windows has two.
    groups: new Map(),
    groupSyncQueued: false,

    // What this session's groups are called and coloured. `label` is the MCP client's own name as
    // the server forwards it; `colors` maps each agent name ("" for unnamed) to the group colour it
    // was given, chosen so no two live groups share one.
    label: "",
    colors: new Map(),

    // When the session's port went away (it is then parked in pendingLeases), and whether it has
    // been let go of for good, after which nothing may mark tabs on its behalf.
    parkedAt: 0,
    ended: false,

    // Tabs this session stopped holding since its last reply, so the server can drop every ref it
    // bound to them. Reported once, on the next reply, then forgotten.
    goneTabIds: new Set(),

    // Chrome tab-id forwarding from chrome.tabs.onReplaced (removedTabId -> addedTabId), so callers
    // holding the original tab_id returned before a prerender/redirect swap can still act on or
    // release the live tab.
    replacedTabIds: new Map(),

    // The tab the command in flight acted on, for its reply's tabId and domEpoch.
    actedTabId: null,

    // What the command in flight caused: tabs its page opened, a file chooser its page asked
    // for, and page-triggered downloads started during an opener command.
    openedDuringCommand: [],
    chooserDuringCommand: null,
    downloadsDuringCommand: [],
    trackedDownloads: new Map(),

    // Windows this session's pages asked to open (Page.windowOpen) in the last few seconds, waiting
    // to be matched to the tab Chrome creates for each: {url, at, opener}.
    windowOpens: [],

    // Until when a tab opened from one of this session's pages counts as this session's own doing:
    // Infinity while a command that can open one is running, a short grace after it ends. A tab
    // opened from the session's page OUTSIDE that window -- the user middle-clicking a link in it,
    // pressing Ctrl+T while looking at it -- is the user's, and never joins the session.
    openerUntil: 0,

    // When this session last ran a command, and whether it went quiet long enough for its tabs to
    // be stood down (debugger detached, highlight off, group greyed). Its next command resumes.
    lastCommandAt: Date.now(),
    idle: false,

    // Monotonic counter of command frames accepted. A handler that polls (browser_wait_for) holds
    // the generation it started under; the moment a newer command arrives -- or the session is torn
    // down -- its generation is stale and the loop must abandon rather than keep driving the page
    // and eventually post a reply into a relay that has already been reset.
    commandGeneration: 0,

    // Active cancellation waiters registered by long-running awaits (snapshots, navigation waits)
    // so an incoming {type:"cancel"} or port disconnect aborts them immediately instead of sitting
    // behind a slow CDP call until the server drops the pipe.
    cancelWaiters: new Set(),

    reconnectTimer: null,

    // Whether this port ever reached a bridge. What separates "no server is running" from "the
    // server went away", which want different retry intervals.
    everReady: false,

    // The tab listing browser_tabs last returned: the window it was taken from and the tab id at
    // each index. A tab index is POSITIONAL -- it shifts whenever a tab opens, closes, or moves, and
    // "the last focused window" can resolve to a DIFFERENT window than the one that was listed -- so
    // an index names a tab only while it still names the tab the model read at that index. Null when
    // no listing is outstanding (nothing was listed, or an action shifted the positions).
    lastTabListing: null,

    // The window ids browser_windows last reported (and the ones this session opened itself), as a
    // Set. A window id is a bare small integer with no shape of its own, so a stale id from an earlier
    // listing -- or one the model simply guessed -- names a live window just as well as a real one,
    // and focus/close would then act on a window the operator never saw listed. Null until a listing
    // is taken.
    lastWindowListing: null,

    // A file's bytes, in base64, keyed by the upload id the app minted for it. One entry per file in
    // flight; entries go as soon as the upload is applied, abandoned, or the session ends.
    uploadChunks: new Map(),

    // Each agent's clipboard, keyed by agent name ("" for the session's shared group): text,
    // markup and files, in this worker's memory only. See "Agent clipboards".
    clipboards: new Map(),

    // What a page in one of this session's tabs did with the agent's clipboard during (or just
    // after) the last command, reported on the next reply and then cleared.
    clipboardDuringCommand: null,
  };
}

// Everything a session knows about one page it holds.
//
// Each of these is a correctness guard whose failure is silent, and each is about ONE page: a
// snapshot's refs, a screenshot's transform, an armed dialog answer, the network-idle count. Kept
// per tab, two agents working two tabs of one session cannot invalidate each other's -- and the
// debugger stays attached to every held tab, so moving between them loses nothing.
function makeTabState(tabId, origin) {
  return {
    id: tabId,

    // "opened": this session created it, so it is closed when the session releases it or ends.
    // "adopted": the user's tab -- the one it was handed, or one the user dragged into the AI group.
    // Handed back when the session is done, never closed.
    origin,

    // The agent this tab is for, as a tool call named it ("" when none did). Decides which of the
    // session's groups the tab sits in, and so its colour.
    agent: "",

    // The held tab whose page opened this one (a popup, a target=_blank link), or null. Releasing a
    // tab releases what it opened too: an agent that says it is done with its tab is done with the
    // pages its clicks spawned, and those were left open behind it.
    openedFrom: null,

    // The Chrome tab-group id this worker last confirmed the tab inside, or null until grouped.
    // Prevents an onUpdated({ groupId: -1 }) fired before initial grouping settles from being
    // misread as the user dragging the tab out of the AI group.
    groupedIn: null,

    // True while this session's debugger is attached to the tab, and the attach in progress if
    // one is, so a command and a background attach never race each other into two attaches.
    attached: false,
    attaching: null,

    lastUsedAt: Date.now(),

    // Until when a page in this tab may use the agent's clipboard: Infinity while one of the
    // agent's input commands on this tab runs, a moment after one ends, 0 otherwise. A page asking
    // outside it is refused, as a page with no clipboard permission is.
    inputUntil: 0,

    // Where this tab's agent cursor last went, so a redraw after a navigation re-parks it there.
    cursor: { x: PARKED_CURSOR.x, y: PARKED_CURSOR.y },

    // A monotonic DOM-generation counter, reported on every reply that acted on this tab. It moves
    // whenever the DOM the server's refs were captured against goes away under us -- a top-frame
    // navigation, an in-document (SPA) route change, or a detach (tab close / DevTools). The server
    // compares it across replies and retires this tab's refs when it moves, so an external
    // navigation cannot leave a stale ref addressable. Per tab: a navigation in one agent's tab
    // must not retire another agent's refs.
    domEpoch: 0,
    spaNavCount: 0,
    presenceCssEpoch: -1,

    // The domEpoch the last snapshot of this tab was captured at, or null with none outstanding.
    // Blink allocates backendNodeIds from a per-renderer counter, so after a cross-site navigation a
    // live id names an arbitrary node of the NEW document. The server's epoch check is post-hoc by
    // construction -- it reads the marker off the REPLY, i.e. after the click already landed -- so
    // the generation is pinned here too and checked BEFORE dispatching.
    lastSnapshotEpoch: null,

    // Cached snapshot result verified by domEpoch, TTL, single-document check, and an in-page
    // probe confirming zero DOM mutations and identical URL/scroll/viewport.
    lastCapture: null,

    // True when a command resolved at least one CDP RemoteObject in CDP_OBJECT_GROUP on this tab.
    dirtyObjectGroup: false,

    // Flattened CDP child sessions for cross-origin OOPIFs on this tab:
    // frameId -> { sessionId, targetId, frameId, parentFrameId, url, origin, domEpoch, lastSnapshotEpoch }
    childSessions: new Map(),
    sessionToFrame: new Map(),
    dirtyChildObjectGroups: new Set(),
    activeCdpSessionId: null,
    activeFrameId: "",
    mainFrameId: "",

    // Last drawn control-presence fingerprint (domEpoch|rgb|label|x,y), avoiding redundant
    // Runtime.evaluate(controlPresenceScript) + chrome.action IPC on back-to-back commands.
    presenceKey: null,

    // Cached isolated-world executionContextId for browser_storage, keyed to domEpoch so
    // back-to-back storage reads/writes skip Page.getFrameTree + Page.createIsolatedWorld.
    storageContext: null,

    // Fingerprint of the render the most recent screenshot of this tab captured: {fullPage, dpr,
    // scale, offsetX, offsetY, scrollX, scrollY, href, epoch, ...}. A coordinate the model reads off
    // that image (browser_click_at, browser_drag's x/y) is meaningful only against it, so it converts
    // with THIS transform (not a re-read) and refuses if the zoom, pinch, scroll, or document changed
    // since -- a full-page shot is document-space, not click-space. null when no valid screenshot is
    // outstanding.
    lastShot: null,

    // Live network-activity tracking for browser_wait_for network_idle: the IDS of the in-flight
    // requests and the timestamp of the last request start/finish. Fed by the CDP Network domain
    // events; reset on navigation/detach so a stalled request cannot wedge idle. Ids rather than a
    // counter, because a redirect re-fires Network.requestWillBeSent for the SAME requestId and
    // still reports only one completion: counting events ratchets the total upward, and a single
    // redirected subresource would keep network_idle from ever holding again.
    inflightRequests: new Set(),
    lastNetworkActivityMs: 0,

    // True only while the Network domain is actually instrumenting the tab. The idle predicate is
    // read entirely off the events above, so without them it reports a quiet page having observed
    // nothing at all -- a statement about the page made from no evidence.
    networkInstrumented: false,

    // What the page said, and what it asked the network for, since the session attached.
    //
    // An agent that clicks a button and sees nothing happen has, until now, had no way to learn
    // that the page threw "TypeError: x is not a function" -- the one fact that explains it. Both
    // of these are RINGS with a hard cap: every field in them is page-controlled, and a page that
    // logs in a loop must cost a bounded amount of memory and a bounded reply, not an unbounded
    // one. What falls off the back is counted rather than forgotten, because "the oldest entries
    // are gone" and "there were none" are different answers.
    consoleEntries: [],
    consoleDropped: 0,
    // How many error entries the page has logged since the session attached, whether or not the
    // ring still holds them: an action's reply says how many it caused (see changesSince).
    consoleErrors: 0,

    // Keyed by requestId so a response can be paired with the method and URL that asked for it;
    // CDP reports those on two different events. Bounded for the same reason, and pruned when a
    // request completes so a long-lived page does not accumulate one entry per subresource.
    networkPending: new Map(),
    networkEntries: [],
    networkDetails: new Map(),
    networkDropped: 0,

    // Timestamp when the last action command started on this tab, letting
    // browser_wait_for(response_url) match responses triggered by the preceding action
    // without matching stale requests from earlier turns.
    lastActionStartedMs: 0,

    // Keys currently held down via browser_press_key(state:"down"), auto-released on nav/detach.
    heldKeys: new Map(),

    // Which optional emulation overrides are currently active so reset clears all of them cleanly.
    emulationFlags: {
      media: false,
      geolocation: false,
      timezone: false,
      locale: false,
      network: false,
      cpu: false,
    },

    // The tab's real User-Agent, captured before any browser_emulate override so reset can restore
    // it. Null until first captured; cleared on detach.
    originalUserAgent: null,

    // Credentials armed for HTTP auth challenges via browser_http_auth. Null = disarmed (no Fetch
    // interception). When set, it is { username, password, origin } and the Fetch domain is enabled;
    // the onEvent handler answers an auth challenge with these ONLY when the challenge origin matches
    // the armed origin. Cleared on detach and on top-frame navigation (Fetch is per-attachment, so it
    // auto-disables on detach too).
    httpAuthCreds: null,

    // The last failure answering a request Fetch paused, or null when none has happened. A
    // urlPattern:"*" interception pauses EVERY request, so a continue/continueWithAuth that never
    // lands leaves that resource stalled and the page hanging on it. The handler is an event callback
    // with no caller to fail, so the failure is recorded instead of discarded: browser_http_auth
    // reports it back, which is the only way a stalled interception is visible at all.
    lastFetchError: null,

    // A one-shot response armed for the NEXT JavaScript dialog by browser_dialog, e.g.
    // {accept:true, text:"..."}. It is scoped to the single command that follows the arm (see
    // runCommand): consumed if that command's action opens a dialog, otherwise dropped when the
    // command finishes -- so an armed "accept" can never linger and auto-confirm an unrelated
    // later dialog. Also cleared on navigation and teardown.
    pendingDialogPolicy: null,

    // True only while a command that could open a dialog is executing on this tab. Clearing the arm
    // when that command finishes still leaves it live through the gap BEFORE the command arrives --
    // an arbitrary idle window in which a page's own setTimeout confirm() consumes the accept meant
    // for the next tool call. The arm is only visible to the handler while a dispatch is in flight.
    dialogArmActive: false,

    // The most recent dialog handled on this tab: {type, message, accepted}. Reported by
    // browser_dialog so the model can see what an auto-dismissed alert/confirm said.
    lastDialog: null,
    // How many dialogs the page has opened since the session attached, and the last one as it
    // opened -- an action's reply says when it caused one (see changesSince). lastDialog above is
    // only written once the answer lands, after the reply may already have gone.
    dialogsOpened: 0,
    lastDialogOpened: null,

    // A file picker the page asked for during one of this session's commands, which was caught
    // instead of shown: {kind: "input"|"picker", backendNodeId?, multiple, directory, at}. Chrome
    // refuses a native file dialog to a tab that is not in front, and shows one over the user's work
    // when it is, so an agent never gets a native dialog. browser_upload with no ref fills this.
    fileChooser: null,

    // Whether the page's file pickers are being caught right now, and the timer that stops catching
    // them a moment after the command that may have opened one.
    pickersArmed: false,
    disarmTimer: null,

    // Whether the CDP Fetch domain is currently enabled on this tab for HTTP auth interception,
    // and which requestIds have already been answered with credentials (prevents infinite 401 loops).
    fetchEnabled: false,
    authAttempted: new Set(),

    // The session.commandGeneration at which the control presence overlay was last refreshed on
    // this tab, so repeated ensureAttached() calls within one command skip redundant CDP evals.
    lastPresenceGen: -1,
  };
}

// Every assistant session this worker is serving. One per native port, and one
// port per MCP server that published a bridge record, so two editors driving
// two servers get a session each instead of contending for one.
//
// A Set rather than a map keyed by server id: a session exists from the moment
// its port opens, which is before the relay has offered it a server to attach
// to, so there is a window in which it has no id to be keyed by.
const sessions = new Set();

// Which session holds a tab, and its record of it, or null. A browser event names only a tab, so
// this is how one is routed to the session it concerns -- the one place a session is searched for.
//
// A session whose port went away still holds its tabs until its server is known to be gone (see
// pendingLeases), so another session cannot take them in the meantime.
function holderOf(tabId) {
  if (typeof tabId !== "number") {
    return null;
  }
  for (const session of sessions) {
    const tab = session.tabs.get(tabId);
    if (tab) {
      return { session, tab };
    }
  }
  for (const session of pendingLeases.values()) {
    const tab = session.tabs.get(tabId);
    if (tab) {
      return { session, tab };
    }
  }
  return null;
}

// The same, only while the session's debugger is attached to it: the debugger's own events name a
// target, and one the session is no longer attached to is none of its business.
function attachedHolderOf(tabId) {
  const held = holderOf(tabId);
  return held && held.tab.attached ? held : null;
}

// When the probe now open was opened, or 0 when none is.
//
// A relay offers its list once, at startup, so a session that is already up
// never hears about a server that started later -- a second editor opening.
// The probe is how that is noticed: it opens a port, reads a fresh offer, and
// either takes a server nothing holds or finds none and goes away.
//
// A timestamp rather than a flag because a flag that is set and never cleared stops discovery for
// the life of the worker -- which is exactly what happened when a probe port could not be opened,
// or was lost before its offer arrived. A probe older than this is presumed lost. Kept per host
// (hub.probeOpenedAt): each host's servers are looked for on that host's ports.
const PROBE_STALE_MS = 15000;

function probeInFlight(hub) {
  return (
    hub.probeOpenedAt !== 0 && Date.now() - hub.probeOpenedAt < PROBE_STALE_MS
  );
}

// Open a port to look for servers nothing holds, unless one is already looking.
//
// Every probe STARTS A PROCESS (connectNative launches the native host), so what calls this is
// rationed: the alarm's safety net is not forced and so obeys the reconnect backoff, and only a
// relay's own report that a server nothing holds has published -- an event, not a timer -- may
// skip the wait.
function probeForServers(hub, { force = false } = {}) {
  if (probeInFlight(hub)) {
    return;
  }
  hub.probeOpenedAt = Date.now();
  const opened = connect(hub, { force });
  if (!opened) {
    hub.probeOpenedAt = 0;
    return;
  }
  for (const session of sessions) {
    if (session.port === opened) {
      session.probe = true;
    }
  }
}

// A session is attached to at most one server; these say what the worker holds.
//
// A port to an optional host counts only once its relay has spoken: until then it may be a port
// Chrome is about to report the host missing on, and the toolbar must not call that "connected".
function anyPortOpen() {
  for (const session of sessions) {
    if (session.port && (!session.hub.optional || session.heardFrom)) {
      return true;
    }
  }
  return false;
}

// Only a session with a port holds its server: one whose port went away is waiting to be picked
// back up, and counting it as held would keep every port from attaching to that server again.
function heldServers() {
  return [...sessions]
    .filter((session) => session.port)
    .map((session) => session.serverId)
    .filter((id) => id !== "");
}

// The servers in `offered` that no session has taken. One port per server is
// the whole point: a second port onto a server already held would give two
// sessions the same browser authority.
//
// A server whose session was lost a moment ago and whose tabs are waiting to be picked back up is
// put first, so a relay that dropped and came back resumes the work it was doing rather than
// leaving those tabs to be cleaned up while it attaches to some other server.
function unheldServers(offered) {
  const held = new Set(heldServers());
  const free = offered
    .map(String)
    .filter((id) => id !== "" && !held.has(id) && !serverRefused(id));
  return [
    ...free.filter((id) => pendingLeases.has(id)),
    ...free.filter((id) => !pendingLeases.has(id)),
  ];
}

// Servers that refused this worker, and until when they are left alone.
//
// A server that will not take a relay -- an older version speaking another protocol, a copy of
// the program the registration does not name -- refuses every attempt the same way. Picking it
// again on every offer is a process started for a known answer, and with the relay telling the
// worker about servers as they appear it could be picked as fast as offers arrive. So a refusal
// sets that server aside on a doubling interval, and only for this worker's lifetime: a server
// that was updated or restarted gets a new pid, and is a different server.
const refusedServers = new Map();
const REFUSED_MIN_MS = 60000;
const REFUSED_MAX_MS = 30 * 60000;

function serverRefused(id) {
  const entry = refusedServers.get(id);
  return Boolean(entry) && Date.now() < entry.until;
}

function noteServerRefused(id) {
  if (!id) {
    return;
  }
  const previous = refusedServers.get(id);
  const wait = previous
    ? Math.min(previous.wait * 2, REFUSED_MAX_MS)
    : REFUSED_MIN_MS;
  refusedServers.set(id, { wait, until: Date.now() + wait });
}

// The session other than @p session that holds @p tabId, or null.
//
// Two sessions driving one tab would each invalidate the other's snapshot, ref index and
// screenshot transform without anything failing, so the second one to reach for it is refused.
//
// Chrome enforces the same thing for the CDP half by allowing one debugger
// client per target, but that does not cover chrome.tabs, chrome.windows,
// cookies or downloads -- which is why this exists rather than being left to
// the browser.
function leaseHolder(tabId, session) {
  const held = holderOf(tabId);
  return held && held.session !== session ? held.session : null;
}

// Refuse a tab another session is driving, naming which one, so the operator
// can tell "busy" from "gone".
function requireUnleasedTab(session, tab) {
  const holder = tab && leaseHolder(tab.id, session);
  if (holder && otherHost(session, holder)) {
    // Held by the other application this extension serves: refused like any held tab, but nothing
    // about who holds it is said -- that application's sessions are not this one's business.
    throw new Error(
      "That tab is in use by another application connected to this browser. Choose a different " +
        "tab, or open one with browser_new_tab.",
    );
  }
  if (holder) {
    throw new Error(
      "That tab is being driven by another " +
        session.hub.sessionName +
        (holder.label ? " (" + holder.label + ")" : "") +
        (holder.serverId
          ? " (server " + relayServerId(holder.hub, holder.serverId) + ")"
          : "") +
        ". Choose a different tab, or open one with browser_new_tab.",
    );
  }
}

// -- Native messaging port ---------------------------------------------------
//
// How often a bridge that is not there gets asked for again.
//
// Every attempt STARTS A PROCESS. connectNative makes Chrome launch the native host, which looks
// for a published server, finds none, says so and exits. That is cheap once and ruinous in a loop,
// and it was a loop: a 2 s retry armed by its own disconnect, plus one attempt on every tab event.
// A browser with no MCP server running therefore spawned a host process every couple of seconds
// for as long as it was open, and faster than that while the user was browsing. Reported from a
// machine where it was loud enough to interfere with unrelated work, and the way out was to
// disable the extension -- which is the right instinct and the wrong thing to have to do.
//
// So the interval grows while nothing answers and resets the moment something does: a bridge that
// IS there is still found within two seconds, and one that is not is asked for every two minutes.
const RECONNECT_MIN_MS = 2000;
const RECONNECT_MAX_MS = 120000;

// The interval and the next allowed attempt are kept per native host (hub.reconnectDelayMs,
// hub.nextAttemptAt), not on a session: the point is to remember across the sessions that keep
// failing, each of which is a fresh record. Chrome retires this worker after ~30 s idle, so both
// values are mirrored into session storage -- a backoff that forgets every 30 s is not a backoff.

// Whether the user has switched the bridge off from the toolbar. Remembered where the browser
// keeps it across a restart: somebody who turned it off because it was in their way must not find
// it back on tomorrow.
let bridgePaused = false;

// Whether the pause has been decided by something other than the startup read -- a toolbar click
// on a worker that has only just woken. The read is asynchronous and finishes after module
// evaluation, so without this it would put such a decision back to whatever storage happened to
// say, and a user's click would be undone by a race they cannot see.
let bridgePauseDecided = false;

// The same for the interval (hub.backoffTouched): once an attempt has failed, the live values are
// the truth and a seed that arrives afterwards is stale.

const BRIDGE_PAUSED_KEY = "chrome_control_mcp.paused";
const BACKOFF_KEY = "chrome_control_mcp.backoff";

// -- Native hosts -------------------------------------------------------------------------------
//
// The extension serves two applications, each through a native host of its own: Chrome Control
// MCP's, and S.A.K. Utility's. Each host is a hub: its own ports, its own sessions, its own server
// ids, its own reconnect interval and its own tab-group names. The hubs never meet. A session sees
// only its own host's sessions; a tab a session of the other host holds is left out of every
// listing and refused by every command; and every frame is answered on the port it came in on, so
// nothing one application sends can reach the other.
//
// What the hubs share is the user's: the toolbar switch pauses both, and a tab held by either is
// held -- no session of the other may take it.
const SAK_HOST_NAME = "com.sak.browsercontrol";

// S.A.K.'s host is optional: most Chrome Control MCP users do not have S.A.K. installed, and for
// them its host is simply not registered. Asking Chrome for a host that is not there starts no
// process, but it is still an attempt that fails the same way every time, so after the first one
// it is asked for again only after a long wait, doubling: ten minutes, then up to six hours. The
// wait is kept in session storage, so it ends when the browser restarts -- and the moment the host
// answers. Nothing is logged for it: a missing optional host is not a fault.
const OPTIONAL_HOST_MISSING_MIN_MS = 10 * 60000;
const OPTIONAL_HOST_MISSING_MAX_MS = 6 * 3600000;

// S.A.K.'s host when it IS there but its program is not running: the relay starts, finds no server
// to offer and exits, and the port closes without ever reaching a bridge. That is the ordinary state
// of a portable tool between uses, so it is not logged, and it is asked for again on the usual
// doubling interval but up to ten minutes rather than two. The toolbar switch, turned off and on
// again, asks at once.
const OPTIONAL_HOST_IDLE_MAX_MS = 10 * 60000;

// S.A.K.'s host is reached only when an administrator has turned it on for this extension, through
// Chrome's policy for it (chrome.storage.managed; managed_schema.json). The name of a native host is
// claimed by whoever registers it, and a program running as the user can register one under the
// user's own registry key; the policy keys under Software\Policies are writable by administrators
// alone. So a program that registers com.sak.browsercontrol without an administrator's say gets
// nothing: the extension never opens a port to it. S.A.K. Utility, run as an administrator, sets
// this value when its Browser Control is turned on and removes it when it is turned off.
const SAK_HOST_POLICY = "sakHostEnabled";
const MANAGED_POLICY_KEYS = [
  SAK_HOST_POLICY,
  "allowedOrigins",
  "blockedOrigins",
  "disableUpdates",
];
let managedOriginPolicy = parseOriginPolicy(null);
let managedDisableUpdates = false;

function makeHub(fields) {
  return {
    probeOpenedAt: 0,
    reconnectDelayMs: RECONNECT_MIN_MS,
    reconnectMaxMs: RECONNECT_MAX_MS,
    // A host that needs an administrator's policy (requiresPolicy) is reached only while it is on.
    requiresPolicy: false,
    policyEnabled: false,
    policyTouched: false,
    nextAttemptAt: 0,
    backoffTouched: false,
    // Until the stored interval has been read back, an optional host is not asked for at all: a
    // worker that wakes every thirty seconds would otherwise make a fresh attempt each time.
    backoffLoaded: !fields.optional,
    // How long the optional host is being waited for after it was last found missing, or 0.
    missingDelayMs: 0,
    lastOfferedServers: new Set(),
    offersSeen: false,
    lastSafetyProbeAt: Date.now(),
    ...fields,
  };
}

const CC_HUB = makeHub({
  id: "chrome_control_mcp",
  hostName: HOST_NAME,
  // Chrome Control MCP's server ids go unprefixed, as they always have, so what it stores
  // (holdings, the interval) is exactly what it stored before there were two hosts.
  serverPrefix: "",
  backoffKey: BACKOFF_KEY,
  groupTitle: "AI CONTROL",
  groupPrefix: "AI \u00b7 ",
  logTag: "[ChromeControlMCP]",
  // What this host's agents are told the other sessions, the extension and their own program are.
  sessionName: "Chrome Control MCP session",
  badgeText: "AI",
  badgeTitle: "Chrome Control MCP assistant is controlling this tab",
  optional: false,
  // The profile's account email names the profile to Chrome Control MCP; nobody else is told it.
  shareProfileEmail: true,
  // This host installs the extension's files beside its server, so a newer copy it reports is one
  // Chrome should reload to pick up. S.A.K. installs from the Chrome Web Store, which updates the
  // extension itself.
  reportsInstalledCopy: true,
});

const SAK_HUB = makeHub({
  id: "sak",
  hostName: SAK_HOST_NAME,
  serverPrefix: "sak:",
  backoffKey: "chrome_control_mcp.sak.backoff",
  groupTitle: "S.A.K. CONTROL",
  groupPrefix: "S.A.K. \u00b7 ",
  logTag: "[ChromeControlMCP:S.A.K.]",
  sessionName: "S.A.K. assistant session",
  badgeText: "SAK",
  badgeTitle: "S.A.K. assistant is controlling this tab",
  optional: true,
  reconnectMaxMs: OPTIONAL_HOST_IDLE_MAX_MS,
  requiresPolicy: true,
  shareProfileEmail: false,
  reportsInstalledCopy: false,
});

const HUBS = [CC_HUB, SAK_HUB];

// A server id as this worker keys it: the relay's pid string, prefixed with the hub's own prefix,
// so two hosts' servers can never be taken for one another. "" stays "".
function qualifyServer(hub, id) {
  return id === "" ? "" : hub.serverPrefix + id;
}

// The id the relay offered, as it is sent back to that relay.
function relayServerId(hub, id) {
  return hub.serverPrefix && id.startsWith(hub.serverPrefix)
    ? id.slice(hub.serverPrefix.length)
    : id;
}

// The hub a stored server key belongs to.
function hubForServer(id) {
  return (
    HUBS.find((hub) => hub.serverPrefix && id.startsWith(hub.serverPrefix)) ||
    CC_HUB
  );
}

// Whether @p other is a session of another host than @p session's: everything about it is then
// none of @p session's business.
function otherHost(session, other) {
  return Boolean(session && other && other.hub !== session.hub);
}

// Whether a session of another host than @p session's holds @p tabId.
function heldByOtherHost(session, tabId) {
  const held = holderOf(tabId);
  return Boolean(held) && otherHost(session, held.session);
}

// Whether any of @p hub's sessions has a port open.
function hubPortOpen(hub) {
  for (const session of sessions) {
    if (session.port && session.hub === hub) {
      return true;
    }
  }
  return false;
}

// Storage is best-effort throughout. It can be absent (the unit harness stubs `chrome` without
// it), and a bridge that refuses to work because it could not save a preference would be a worse
// failure than forgetting one.
function rememberBackoff(hub) {
  const saved = {
    delayMs: hub.reconnectDelayMs,
    nextAttemptAt: hub.nextAttemptAt,
  };
  if (hub.optional) {
    saved.missingDelayMs = hub.missingDelayMs;
  }
  try {
    void chrome.storage.session.set({ [hub.backoffKey]: saved });
  } catch (_e) {
    // Nothing to do: the in-memory values above still hold for this worker.
  }
}

function growReconnectDelay(hub) {
  hub.backoffTouched = true;
  hub.reconnectDelayMs = Math.min(hub.reconnectDelayMs * 2, hub.reconnectMaxMs);
  rememberBackoff(hub);
}

// A bridge answered, so the next one that does not gets the short interval again. Without this the
// backoff would be a one-way ratchet: an editor restarted after a long quiet spell would be found
// two minutes later rather than two seconds.
function resetReconnectDelay(hub) {
  hub.backoffTouched = true;
  hub.backoffLoaded = true; // what is set now is the truth; a stored seed read later is stale
  hub.reconnectDelayMs = RECONNECT_MIN_MS;
  hub.nextAttemptAt = 0;
  hub.missingDelayMs = 0;
  rememberBackoff(hub);
}

// An optional host Chrome could not find: not registered, or registered without this extension
// among its allowed origins. Chrome says so on the port's lastError. A host Chrome could not START
// is the same for an optional one: its registration names a program that is gone (a portable
// folder deleted or moved without turning browser control off), and that answer does not change
// from one attempt to the next.
const HOST_MISSING_PATTERN =
  /native messaging host not found|access to the specified native messaging host is forbidden|failed to start native messaging host/i;

function hostMissingError(message) {
  return typeof message === "string" && HOST_MISSING_PATTERN.test(message);
}

// The optional host is not there: wait long before asking again, longer each time, and say nothing.
function noteOptionalHostMissing(hub) {
  hub.backoffTouched = true;
  hub.missingDelayMs = hub.missingDelayMs
    ? Math.min(hub.missingDelayMs * 2, OPTIONAL_HOST_MISSING_MAX_MS)
    : OPTIONAL_HOST_MISSING_MIN_MS;
  hub.nextAttemptAt = Date.now() + hub.missingDelayMs;
  rememberBackoff(hub);
}

// Whether an attempt may be made now.
//
// The window this consults is opened by a FAILED attempt, and it holds off the callers that have no
// schedule of their own: the tab events and the alarm, which fire without limit and were the paths
// that made the old 2 s interval moot. The scheduled retry is already spaced by its own timer, and
// passes `force` to say so -- without that it could be refused a millisecond early and arm nothing
// further, which would stop the retrying altogether.
//
// `force` never overrides the pause. Pausing is the one state the extension does not get to talk
// itself out of.
function connectAttemptAllowed(hub, force) {
  if (bridgePaused) {
    return false;
  }
  // Nor is it the extension's to override an administrator's policy: without it, a host that
  // requires one is never asked for, forced, clicked for or not.
  if (hub.requiresPolicy && !hub.policyEnabled) {
    return false;
  }
  // An optional host is never asked for on a guess: not before its stored wait is known, and,
  // once it has been found missing, not before that wait is over -- forced or not. Only a user's
  // own click (onActionClicked) or the host answering clears it.
  if (hub.optional && (!hub.backoffLoaded || hub.missingDelayMs > 0)) {
    return hub.backoffLoaded && Date.now() >= hub.nextAttemptAt;
  }
  return force || Date.now() >= hub.nextAttemptAt;
}

// What the toolbar icon says. Only the paused state gets a badge: an extension that decorates
// itself while it is working normally is its own kind of noise, and "no server running" is the
// ordinary state on a machine where the editor is simply closed.
function showBridgeState() {
  try {
    if (bridgePaused) {
      void chrome.action.setBadgeText({ text: "off" });
      void chrome.action.setBadgeBackgroundColor({ color: "#8a8a8a" });
      void chrome.action.setTitle({
        title: "Chrome Control MCP: paused. Click to resume.",
      });
      return;
    }
    void chrome.action.setBadgeText({ text: "" });
    void chrome.action.setTitle({
      title: anyPortOpen()
        ? "Chrome Control MCP: connected. Click to pause."
        : "Chrome Control MCP: no server found. Click to retry now.",
    });
  } catch (_e) {
    // No action surface (the unit harness). The state above is what matters.
  }
}

// Turn the bridge off, or back on, and remember which.
//
// Pausing closes the open ports as well as stopping the attempts: a user who switches this off
// while it is connected means "stop driving my browser", not "stop trying to reconnect later".
async function setBridgePaused(paused) {
  bridgePauseDecided = true;
  bridgePaused = paused;
  showBridgeState();
  try {
    void chrome.storage.local.set({ [BRIDGE_PAUSED_KEY]: paused });
  } catch (_e) {
    // Not remembered across a restart, but honoured for this one.
  }
  if (!paused) {
    return;
  }
  for (const hub of HUBS) {
    // Everything goes back to the user as it stands: nothing is closed, because pausing says
    // "stop driving my browser", not "throw away what you were doing" -- the user may well want to
    // look at it. Live and parked tabs alike leave the AI group and lose the highlight.
    standDownHub(hub);
  }
}

// Close @p session's port and hand its tabs back to the user as they stand.
//
// A command of the session's can still be running when it ends (the user paused the bridge, or the
// administrator turned the host off, mid-command), and nothing it does afterwards is anyone's: so
// the session is marked ended first, and holdTab, ensureAttached and the group sync refuse it. Left
// unmarked, a tab that command opened was held, grouped and attached by a session nobody can reach.
function endSession(session) {
  session.ended = true;
  if (session.reconnectTimer) {
    clearTimeout(session.reconnectTimer);
    session.reconnectTimer = null;
  }
  if (session.probe) {
    session.hub.probeOpenedAt = 0;
  }
  if (session.serverId && pendingLeases.get(session.serverId) === session) {
    pendingLeases.delete(session.serverId);
  }
  const port = session.port;
  session.port = null;
  void standDown(session, { closeOpened: false });
  sessions.delete(session);
  if (port) {
    try {
      port.disconnect();
    } catch (_e) {
      // Already gone, which is the state we wanted.
    }
  }
}

// Whether the administrator's policy turns S.A.K.'s host on: exactly true, nothing else. A value of
// another type, an unreadable policy store, or none at all leaves it off.
function hostPolicyOn(managed) {
  return Boolean(managed) && managed[SAK_HOST_POLICY] === true;
}

function applyManagedEnterprisePolicy(managed) {
  if (!managed || typeof managed !== "object") {
    managedOriginPolicy = parseOriginPolicy(null);
    managedDisableUpdates = false;
    return;
  }
  managedOriginPolicy = parseOriginPolicy({
    allowedOrigins: managed.allowedOrigins,
    blockedOrigins: managed.blockedOrigins,
  });
  managedDisableUpdates = managed.disableUpdates === true;
}

async function loadHostPolicy() {
  let managed = null;
  try {
    managed = await chrome.storage.managed.get(MANAGED_POLICY_KEYS);
  } catch (_e) {
    // No policy store (the unit harness, or a browser without one): the host stays off.
  }
  applyManagedEnterprisePolicy(managed);
  for (const hub of HUBS) {
    if (hub.requiresPolicy && !hub.policyTouched) {
      hub.policyEnabled = hostPolicyOn(managed);
    }
  }
}

// The administrator changed the policy while the browser runs (Chrome rereads it on its own
// schedule, or at once from chrome://policy's Reload; a value written to the registry is not
// noticed before that). Turned on: the host is asked for now, its waits
// forgotten. Turned off: every session of it ends, its ports close and its tabs go back to the user,
// and nothing is asked of it again.
//
// Off is applied whatever this worker last believed: a worker that read the policy as off at start
// (loadHostPolicy) and then hears it turned off has still to stand down what it holds.
function noteHostPolicy(changes, area) {
  if (area !== "managed" || !changes) {
    return;
  }
  if (
    changes.allowedOrigins ||
    changes.blockedOrigins ||
    changes.disableUpdates
  ) {
    void chrome.storage.managed
      .get(MANAGED_POLICY_KEYS)
      .then((managed) => applyManagedEnterprisePolicy(managed))
      .catch(() => {});
  }
  if (!changes[SAK_HOST_POLICY]) {
    return;
  }
  const on = changes[SAK_HOST_POLICY].newValue === true;
  for (const hub of HUBS) {
    if (!hub.requiresPolicy) {
      continue;
    }
    const was = hub.policyEnabled;
    hub.policyTouched = true;
    hub.policyEnabled = on;
    if (!on) {
      standDownHub(hub);
    } else if (!was) {
      resetReconnectDelay(hub);
      connect(hub, { force: true });
    }
  }
}

// End every session of @p hub, live or parked, and hand its tabs back to the user as they stand.
function standDownHub(hub) {
  let ended = false;
  for (const session of [...sessions]) {
    if (session.hub === hub) {
      endSession(session);
      ended = true;
    }
  }
  for (const [serverId, parked] of [...pendingLeases]) {
    if (parked.hub === hub) {
      pendingLeases.delete(serverId);
      if (parked.reconnectTimer) {
        clearTimeout(parked.reconnectTimer);
        parked.reconnectTimer = null;
      }
      parked.ended = true;
      void standDown(parked, { closeOpened: false });
      ended = true;
    }
  }
  if (ended) {
    persistLeases();
  }
}

// Once a new worker knows both the policy and what an earlier worker held: holdings of a host whose
// policy is off are stood down now. The policy may have been removed while no worker ran (Chrome
// retires one after ~30 s idle), and then no change event ever comes: without this, the tabs that
// earlier worker had parked for S.A.K. came back parked, hidden from Chrome Control MCP's sessions,
// for up to PARKED_MAX_MS, held for a host that is never asked for again.
function standDownHostsWithoutPolicy() {
  for (const hub of HUBS) {
    if (hub.requiresPolicy && !hub.policyEnabled) {
      standDownHub(hub);
    }
  }
}

// Read back what the user chose before this worker existed. Chrome retires the worker every ~30 s,
// so this runs often; it must not start an attempt of its own, only decide whether one is allowed.
async function loadBridgeState() {
  const readPaused = async () => {
    try {
      const stored = await chrome.storage.local.get(BRIDGE_PAUSED_KEY);
      if (!bridgePauseDecided) {
        bridgePaused = Boolean(stored && stored[BRIDGE_PAUSED_KEY] === true);
      }
    } catch (_e) {
      // Running is the safe default: the bridge is what the extension is for.
    }
  };
  await Promise.all([
    readPaused(),
    loadHostPolicy(),
    ...HUBS.map((hub) => loadHubBackoff(hub)),
  ]);
  if (bridgePaused) {
    for (const hub of HUBS) {
      standDownHub(hub);
    }
  }
  showBridgeState();
}

async function loadHubBackoff(hub) {
  try {
    const stored = hub.backoffTouched
      ? null
      : await chrome.storage.session.get(hub.backoffKey);
    const saved = stored && stored[hub.backoffKey];
    if (saved && typeof saved.delayMs === "number") {
      hub.reconnectDelayMs = Math.min(
        Math.max(saved.delayMs, RECONNECT_MIN_MS),
        hub.reconnectMaxMs,
      );
    }
    if (saved && typeof saved.nextAttemptAt === "number") {
      hub.nextAttemptAt = saved.nextAttemptAt;
    }
    if (
      hub.optional &&
      saved &&
      typeof saved.missingDelayMs === "number" &&
      saved.missingDelayMs >= 0
    ) {
      hub.missingDelayMs = Math.min(
        saved.missingDelayMs,
        OPTIONAL_HOST_MISSING_MAX_MS,
      );
    }
  } catch (_e) {
    // A forgotten interval costs one extra attempt, which is the old behaviour once.
  }
  hub.backoffLoaded = true;
}

// What a session says when its server speaks another bridge protocol, in terms of what to do --
// and what to do depends on the program: Chrome Control MCP installs the extension's files beside
// its server, S.A.K. Utility has Chrome install it from the Chrome Web Store.
function protocolMismatchText(hostProtocol, hub = CC_HUB) {
  const newer = Number(hostProtocol) > BRIDGE_PROTOCOL;
  return (
    "Bridge protocol mismatch: host " +
    hostProtocol +
    ", extension " +
    BRIDGE_PROTOCOL +
    ". " +
    (hub.optional
      ? sakProtocolAdvice(newer)
      : chromeControlProtocolAdvice(newer))
  );
}

function chromeControlProtocolAdvice(newer) {
  return newer
    ? "The Chrome Control MCP extension loaded in Chrome is older than the server: reload it " +
        "at chrome://extensions (or restart Chrome) so Chrome loads the copy installed with the server."
    : "The server is older than this extension: restart the editor or agent that started it so " +
        "it runs the installed version.";
}

function sakProtocolAdvice(newer) {
  return newer
    ? "The browser extension loaded in Chrome is older than S.A.K. Utility: restart Chrome so it " +
        "updates the extension from the Chrome Web Store."
    : "S.A.K. Utility is older than this browser extension: update S.A.K. Utility, then start " +
        "its assistant again.";
}

// A server newer than this extension means the files on disk were updated and Chrome is still
// running the old ones -- Chrome does not reload an unpacked extension when its files change.
// Reloading picks the new ones up. Once per protocol, remembered across the reload, so an
// extension loaded from a folder that was NOT updated (the files really are old) cannot loop.
const RELOADED_FOR_KEY = "chrome_control_mcp.reloadedForProtocol";

//
// A reload ends every session of every host, so, like the reload for a newer install below, it waits
// until nobody is using the extension: the server that asked is refused until then, but another
// application's agent mid-task -- S.A.K.'s, or another editor's -- is never cut off for it. The
// look is repeated after each command and on the reconnect alarm (reloadWhenIdle).
async function reloadForNewerHost(hostProtocol) {
  if (!(Number(hostProtocol) > BRIDGE_PROTOCOL)) {
    return;
  }
  versionReload.protocol = hostProtocol;
  if (versionReload.inFlight || extensionInUse()) {
    return;
  }
  versionReload.inFlight = true;
  try {
    const stored = await chrome.storage.local.get(RELOADED_FOR_KEY);
    const before = stored ? stored[RELOADED_FOR_KEY] : undefined;
    if (before === hostProtocol) {
      versionReload.protocol = null;
      return;
    }
    await chrome.storage.local.set({ [RELOADED_FOR_KEY]: hostProtocol });
    // Asked again with nothing awaited between the answer and the reload, as below.
    if (extensionInUse()) {
      await chrome.storage.local.set({ [RELOADED_FOR_KEY]: before ?? null });
      return;
    }
    chrome.runtime.reload();
  } catch (_e) {
    // Not reloaded: the session's error already tells the user how to do it by hand.
  } finally {
    versionReload.inFlight = false;
  }
}

// -- Chrome profile identity ------------------------------------------------------------------
//
// Chrome gives every profile (work, personal, each person's) its own instance of this extension,
// and each reaches the server through a relay of its own. Agents choose a profile by name, so each
// instance says which profile it is: the name the user gave it on the options page, else the
// signed-in account's email, else a name generated once and kept in the profile. Chrome tells an
// extension nothing about its profile's own name.
const PROFILE_NAME_KEY = "chrome_control_mcp.profileName";
const PROFILE_GENERATED_KEY = "chrome_control_mcp.profileGenerated";
const PROFILE_FOCUSED_KEY = "chrome_control_mcp.profileFocusedAt";
// The longest a port's attach waits for the profile's name to be read at worker start.
const PROFILE_IDENTITY_WAIT_MS = 2000;
const profileIdentity = {
  custom: "",
  customTouched: false,
  email: "",
  generated: "",
  // When one of this profile's windows last took focus, from this or an earlier worker.
  focusedAt: 0,
  // Whether this worker has read the above yet.
  loaded: false,
};

// The profile's name as @p hub's server is told it. The account email names an unrenamed profile
// only to a host that is told the email anyway (Chrome Control MCP's): S.A.K.'s gets the name the
// user gave the profile, else the generated one, so it never learns the email under another field.
function profileName(hub = CC_HUB) {
  return (
    profileIdentity.custom ||
    (hub.shareProfileEmail ? profileIdentity.email : "") ||
    profileIdentity.generated
  );
}

// The profile as @p hub's server is told it. The account email only ever goes to a host that
// names profiles by it (Chrome Control MCP's); S.A.K.'s never learns it, in any field.
function profileFields(hub = CC_HUB) {
  const fields = { profile_name: profileName(hub) };
  if (profileIdentity.email && hub.shareProfileEmail) {
    fields.profile_email = profileIdentity.email;
  }
  return fields;
}

async function loadProfileIdentity() {
  const readLocal = async () => {
    try {
      const stored = await chrome.storage.local.get([
        PROFILE_NAME_KEY,
        PROFILE_GENERATED_KEY,
      ]);
      if (!profileIdentity.customTouched) {
        profileIdentity.custom = cleanProfileName(
          stored && stored[PROFILE_NAME_KEY],
        );
      }
      let generated = cleanProfileName(stored && stored[PROFILE_GENERATED_KEY]);
      if (!/^profile-[0-9a-f]{6}$/.test(generated)) {
        // Unique enough to tell a household's profiles apart; nothing about it is secret.
        generated = generatedProfileName();
        await chrome.storage.local.set({ [PROFILE_GENERATED_KEY]: generated });
      }
      profileIdentity.generated = generated;
    } catch (_e) {
      // Storage unavailable: a name from this worker's life only, still unique enough to choose by.
      profileIdentity.generated ||= generatedProfileName();
    }
  };
  const readEmail = async () => {
    try {
      const info = await chrome.identity.getProfileUserInfo({
        accountStatus: "ANY",
      });
      const email =
        info && typeof info.email === "string" ? info.email.trim() : "";
      profileIdentity.email = /^[^@\s]+@[^@\s]+$/.test(email)
        ? email.slice(0, 254)
        : "";
    } catch (_e) {
      profileIdentity.email = "";
    }
  };
  const readFocused = async () => {
    try {
      const stored = await chrome.storage.session.get(PROFILE_FOCUSED_KEY);
      if (profileIdentity.focusedAt === 0) {
        profileIdentity.focusedAt =
          Number((stored && stored[PROFILE_FOCUSED_KEY]) || 0) || 0;
      }
    } catch (_e) {
      // Not known: never focused, as far as choosing goes.
    }
  };
  await Promise.all([readLocal(), readEmail(), readFocused()]);
  profileIdentity.loaded = true;
}

// A rename on the options page takes effect at once: the next listing and the next profileState
// say the new name, and that is where the server learns it.
function noteProfileStorage(changes, area) {
  if (area === "local" && changes && changes[PROFILE_NAME_KEY]) {
    profileIdentity.customTouched = true;
    profileIdentity.custom = cleanProfileName(
      changes[PROFILE_NAME_KEY].newValue,
    );
  }
}

// One of this profile's windows took focus. A window of another profile taking it reaches only
// that profile's instance, so each knows only its own last time -- which is all the server needs
// to find the profile the user last used.
function noteWindowFocus(windowId) {
  if (
    typeof windowId !== "number" ||
    windowId === chrome.windows.WINDOW_ID_NONE
  ) {
    return;
  }
  profileIdentity.focusedAt = Date.now();
  try {
    void chrome.storage.session.set({
      [PROFILE_FOCUSED_KEY]: profileIdentity.focusedAt,
    });
  } catch (_e) {
    // Kept in memory for this worker; a later one starts not knowing.
  }
}

// Which profile this is, and whether and when the user was last in it: what the server asks every
// profile when an agent's new tab names none.
async function handleProfileState(session) {
  const last = await chrome.windows.getLastFocused().catch(() => null);
  return {
    ...profileFields(session.hub),
    focused: Boolean(last && last.focused),
    focused_at: profileIdentity.focusedAt,
  };
}

// Whether this profile has tab @p tab_id: how the server finds the profile of a tab it has not
// seen, before sending the call that names it. The reply for a tab the session may not see (the
// other host's) is the reply for one that does not exist, field for field: a reply shaped any
// differently would tell the other host's tab ids from unused ones.
async function handleFindTab(session, args) {
  const tabId = Number(args && args.tab_id);
  const none = { exists: false, held: false };
  if (!Number.isInteger(tabId) || heldByOtherHost(session, tabId)) {
    return none;
  }
  const resolvedId = resolveHeldTabId(session, tabId);
  if (heldByOtherHost(session, resolvedId)) {
    return none;
  }
  const tab = await chrome.tabs.get(resolvedId).catch(() => null);
  return tab ? { exists: true, held: session.tabs.has(resolvedId) } : none;
}

const profileIdentityLoad = loadProfileIdentity();
if (chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener(noteProfileStorage);
  chrome.storage.onChanged.addListener(noteHostPolicy);
}
if (chrome.windows && chrome.windows.onFocusChanged) {
  chrome.windows.onFocusChanged.addListener(noteWindowFocus);
}

// The version Chrome is running: the manifest it loaded, which stays what it was until the
// extension is reloaded, whatever the files on disk now say.
function extensionVersion() {
  try {
    const version = chrome.runtime.getManifest().version;
    return typeof version === "string" && VERSION_PATTERN.test(version)
      ? version
      : "";
  } catch (_e) {
    return "";
  }
}

// An installed copy newer than the one Chrome is running means the files on disk were updated and
// Chrome is still running the old ones. The protocol reload above catches that only when the update
// changed the protocol, which most do not: so after most updates the extension stayed old until the
// user happened to press reload, and nothing said so. The relay -- started from the installed copy
// -- reports the installed version in bridge_ready, and this reloads to pick it up.
//
// Only while nobody is using the extension: no session holds a tab, no command is running, and none
// has run for RELOAD_QUIET_MS. A reload takes every debugger, highlight and group off the tabs, so
// an agent mid-task must never meet one, and the quiet period is what keeps an agent that lets go of
// its last tab and at once opens another from landing in the second the reload takes. Checked when
// the report arrives, after each command, and on the reconnect alarm -- each a quiet period later.
//
// Once per installed version, remembered across the reload like the protocol one, so a copy loaded
// from a folder that was NOT updated comes back still old and does not reload again for it.
const RELOADED_FOR_VERSION_KEY = "chrome_control_mcp.reloadedForVersion";
const RELOAD_QUIET_MS = 10000;
const versionReload = {
  // The newest installed version a relay has reported that is newer than this extension, or null.
  newer: null,
  // A bridge protocol newer than this extension's that a server answered with, or null: the reload
  // for it (reloadForNewerHost) waits for the same quiet.
  protocol: null,
  commandsRunning: 0,
  lastCommandEndedAt: 0,
  timer: null,
  inFlight: false,
};

function noteInstalledVersion(version) {
  if (typeof version !== "string" || !VERSION_PATTERN.test(version)) {
    return;
  }
  const running = extensionVersion();
  if (running === "" || compareVersions(version, running) <= 0) {
    return;
  }
  if (
    versionReload.newer === null ||
    compareVersions(version, versionReload.newer) > 0
  ) {
    versionReload.newer = version;
  }
  scheduleVersionReload();
}

// Whether anything could be cut off by a reload now.
function extensionInUse() {
  if (versionReload.commandsRunning > 0) {
    return true;
  }
  if (Date.now() - versionReload.lastCommandEndedAt < RELOAD_QUIET_MS) {
    return true;
  }
  return [...sessions, ...pendingLeases.values()].some(
    (session) => session.tabs.size > 0,
  );
}

// Look again a quiet period from now, replacing any look already due: after a command the period
// runs from that command's end.
function scheduleVersionReload() {
  if (versionReload.newer === null && versionReload.protocol === null) {
    return;
  }
  if (versionReload.timer !== null) {
    clearTimeout(versionReload.timer);
  }
  versionReload.timer = setTimeout(() => {
    versionReload.timer = null;
    void reloadWhenIdle();
  }, RELOAD_QUIET_MS);
}

// Whichever reload is waiting, if nobody is using the extension now: the protocol's first, since a
// server that speaks a newer protocol is refused until it happens.
async function reloadWhenIdle() {
  if (versionReload.protocol !== null) {
    await reloadForNewerHost(versionReload.protocol);
    return;
  }
  await reloadForNewerInstall();
}

async function reloadForNewerInstall() {
  const version = versionReload.newer;
  if (version === null || versionReload.inFlight || extensionInUse()) {
    return;
  }
  versionReload.inFlight = true;
  try {
    const stored = await chrome.storage.local.get(RELOADED_FOR_VERSION_KEY);
    const before = stored ? stored[RELOADED_FOR_VERSION_KEY] : undefined;
    if (before === version) {
      // Reloaded for it already and still older: the folder Chrome loads was not updated.
      versionReload.newer = null;
      return;
    }
    await chrome.storage.local.set({ [RELOADED_FOR_VERSION_KEY]: version });
    // Asked again with nothing awaited between the answer and the reload: a command that started
    // while storage answered is never cut off. Put back, so a later look can still reload for it.
    if (extensionInUse()) {
      await chrome.storage.local.set({
        [RELOADED_FOR_VERSION_KEY]: before ?? null,
      });
      return;
    }
    chrome.runtime.reload();
  } catch (_e) {
    // Not reloaded: the server's notice tells the agent, and through it the user, to do it by hand.
  } finally {
    versionReload.inFlight = false;
  }
}

function scheduleReconnect(session) {
  if (session.reconnectTimer) {
    return;
  }
  session.reconnectTimer = setTimeout(() => {
    session.reconnectTimer = null;
    // The session this timer belonged to is finished: reconnecting means asking
    // for a fresh one, not reviving this record.
    sessions.delete(session);
    // Forced because THIS is the interval: the timer above already waited it out.
    connect(session.hub, { force: true });
  }, session.hub.reconnectDelayMs);
}

function onDisconnect(session) {
  const hub = session.hub;
  const err = chrome.runtime.lastError;
  session.health.connected = false;
  session.health.error = err ? err.message : "port closed";
  session.bridgeReady = false; // the next host must handshake again before it can command us
  session.port = null;
  bumpCommandGeneration(session);
  if (session.probe) {
    hub.probeOpenedAt = 0; // this probe is over, whatever it found; the next one may go
  }
  if (hub.optional && hostMissingError(session.health.error)) {
    // Not installed on this machine, which for an optional host is the ordinary case: no session
    // to keep, nothing to retry soon, and nothing to say.
    sessions.delete(session);
    noteOptionalHostMissing(hub);
    showBridgeState();
    return;
  }
  // An optional host whose relay never reached a bridge is there with nothing to attach to (its
  // program is not running): the interval below grows for it, up to its own longer cap, and it is
  // not a fault worth a log line.
  if (!(hub.optional && !session.everReady)) {
    console.warn("%s host disconnected:", hub.logTag, session.health.error);
  }
  // Losing the port is not, by itself, the server going away: a relay can drop while its server
  // runs on. The session's tabs are parked rather than dropped -- debugger detached, highlight off,
  // group and holdings kept -- and the next offer decides: the server is still offered, so a port
  // attaches to it and picks its tabs back up; or it is not, and the session has ended, so its tabs
  // are cleaned up the way a release would.
  parkSession(session);
  if (session.surplus) {
    sessions.delete(session); // it had no server; there is nothing to retry for
    showBridgeState();
    return;
  }
  // A port that never reached a bridge is the case the interval is for. One that DID reach one and
  // then lost it is a different fact -- the server went away, and it may well come straight back --
  // so it keeps the short interval it earned.
  // The window opens here, where the failure is known. Until an attempt has actually failed there
  // is nothing to hold off, which is why two editors can each open a port at once.
  hub.nextAttemptAt = Date.now() + hub.reconnectDelayMs;
  rememberBackoff(hub);
  scheduleReconnect(session);
  // Longer NEXT time, not this time: a server that has only just gone (or that was a moment from
  // starting) is still picked up at the short interval, and it is the run of failures after that
  // which earns the waiting. A port that reached a bridge and then lost it keeps the short
  // interval outright -- the server going away is a different fact from one never being there.
  if (!session.everReady) {
    growReconnectDelay(hub);
  }
  showBridgeState();
}

// Open one native port and give it a session of its own.
//
// Chrome starts a separate host process per port, so a port IS a session: the
// relay behind it attaches to exactly one server. The session is closed over by
// this port's listeners, which is why no frame ever has to be matched back to a
// session by searching -- the closure already knows.
function connect(hub, { force = false } = {}) {
  if (!connectAttemptAllowed(hub, force)) {
    return null;
  }
  const session = makeSession(hub);
  try {
    session.port = chrome.runtime.connectNative(hub.hostName);
  } catch (e) {
    session.health.connected = false;
    session.health.error = String(e);
    if (hub.optional && hostMissingError(session.health.error)) {
      noteOptionalHostMissing(hub);
      return null;
    }
    console.error("%s connectNative threw:", hub.logTag, e);
    scheduleReconnect(session);
    return null;
  }
  sessions.add(session);
  session.port.onMessage.addListener((msg) => onHostMessage(session, msg));
  session.port.onDisconnect.addListener(() => onDisconnect(session));
  return session.port;
}

function send(session, reply) {
  if (!session.port) {
    console.warn(
      "%s no port to reply on; dropping",
      session.hub.logTag,
      reply && reply.id,
    );
    return;
  }
  try {
    session.port.postMessage(reply);
  } catch (e) {
    // The reply IS the exchange: a frame that never reaches the relay leaves the app waiting out
    // its whole I/O deadline and then reporting a transport reset for a delivery failure already
    // known here. Posting a second frame down the same port cannot work either, so the port is
    // torn down at once -- the app fails in milliseconds with the connection gone, and the next
    // command arrives only after a fresh handshake.
    console.error("%s postMessage threw:", session.hub.logTag, e);
    const dead = session.port;
    session.port = null;
    if (session.probe) {
      session.hub.probeOpenedAt = 0;
    }
    try {
      dead.disconnect();
    } catch (_e) {
      // Already gone; the local state below is what matters.
    }
    session.health.connected = false;
    session.health.error =
      "reply could not be delivered: " +
      (e && e.message ? e.message : String(e));
    session.bridgeReady = false; // a reconnected host must handshake again before it can command us
    // Same as a lost port: the tabs wait, parked, for the next offer to say whether the server is
    // still there to pick them back up.
    parkSession(session);
    scheduleReconnect(session);
    showBridgeState();
  }
}

// -- Recording ---------------------------------------------------------------

// Chrome allows exactly one offscreen document per extension, so this is shared
// by every session; the recorders inside it are keyed by session id.
const OFFSCREEN_PATH = "offscreen.html";
const OFFSCREEN_TARGET = "chrome_control_mcp.offscreen";

let offscreenReady = null;

async function ensureOffscreen() {
  if (!offscreenReady) {
    offscreenReady = (async () => {
      const existing = await chrome.runtime
        .getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })
        .catch(() => []);
      if (!existing || existing.length === 0) {
        await chrome.offscreen.createDocument({
          url: OFFSCREEN_PATH,
          reasons: ["USER_MEDIA"],
          justification:
            "Encoding a tab recording to webm, which needs a DOM the service worker does not have.",
        });
      }
    })().finally(() => {
      // Clear once settled: deduplicates concurrent creations while still
      // re-checking getContexts() later in case Chrome reaped an idle document.
      offscreenReady = null;
    });
  }
  return offscreenReady;
}

async function toOffscreen(message) {
  await ensureOffscreen();
  const reply = await chrome.runtime.sendMessage({
    ...message,
    target: OFFSCREEN_TARGET,
  });
  if (!reply || reply.ok !== true) {
    throw new Error((reply && reply.error) || "The recorder did not answer.");
  }
  return reply;
}

// A screencast frame for a session that is recording. Acknowledged either way:
// CDP stops sending frames until the last one is acked, so a dropped ack stalls
// the capture rather than merely losing a frame.
async function onScreencastFrame(session, tabId, params) {
  const recording = session.recording;
  const active = recording && recording.tabId === tabId ? recording : null;
  const sessionId = active ? active.id : null;
  try {
    if (sessionId && params && params.data) {
      const drawPromise = toOffscreen({
        type: "record.frame",
        session: sessionId,
        data: params.data,
      });
      active.inFlight = drawPromise;
      const drawn = await drawPromise;
      if (drawn && drawn.ok) {
        active.frames = (active.frames || 0) + 1;
      }
    }
  } catch (_e) {
    // A frame that could not be drawn is a gap in the video, not a reason to
    // tear the session down.
  }
  if (params && typeof params.sessionId === "number") {
    await sendCdp(
      tabId,
      "Page.screencastFrameAck",
      {
        sessionId: params.sessionId,
      },
      null,
    ).catch(() => undefined);
  }
}

// Every command that runs while recording, with the moment it ran and the DOM
// generation it ran against. This is the machine-readable half of a recording:
// it needs no second encoder, and it is what lets the video be read against
// what drove it.
function noteCommandForRecording(session, id, cmd) {
  const recording = session.recording;
  if (!recording || recording.timeline.length >= MAX_TIMELINE_ENTRIES) {
    return;
  }
  const recorded = session.tabs.get(recording.tabId);
  recording.timeline.push({
    id,
    cmd,
    offset_ms: Date.now() - recording.startedAt,
    dom_epoch: recorded ? recorded.domEpoch : null,
  });
}

// A recording is of ONE tab, so a command that would move the session off it is
// refused while recording rather than silently ending the video.
//
// The involuntary cases are different and are not routed here: a tab that
// closes, or DevTools detaching us, ends the attachment and there is nothing
// left to record, so those discard. What must not happen is losing a recording
// to an action the operator could simply have done in the other order.
function requireNotRecording(session, what) {
  if (session.recording) {
    throw new Error(
      what +
        " is refused while this session is recording: a recording follows one " +
        "tab. Call browser_record_stop first.",
    );
  }
}

async function handleRecordStart(session, tabId, args) {
  if (session.recording) {
    // Refused rather than restarted: a start that silently discarded the first
    // recording would lose work with no way to tell it had happened.
    throw new Error(
      "This session is already recording. Call browser_record_stop first.",
    );
  }
  await ensureAttached(session, tabId);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const filename = relativeName(
    args && args.filename,
    "chrome-control-mcp/recording-" + stamp + ".webm",
  );
  if (!/\.webm$/i.test(filename)) {
    throw new Error("browser_record_start filename must end in .webm.");
  }
  const resolution = recordingResolution(args && args.resolution);
  const frame = recordingFrame(resolution, await viewportState(tabId));
  const id = "rec-" + stamp + "-" + randomHex(4);
  // The encoder's canvas is the frame's own size. It used to be 1280x800 whatever the page's
  // shape, and every frame was stretched to fill it.
  await toOffscreen({
    type: "record.start",
    session: id,
    width: frame.width,
    height: frame.height,
  });
  session.recording = {
    id,
    tabId,
    startedAt: Date.now(),
    filename,
    quality: frame.quality,
    frames: 0,
    inFlight: Promise.resolve(),
    timeline: [],
  };
  await stopWarmFrames(tabId);
  try {
    await sendCdp(tabId, "Page.startScreencast", {
      ...RECORDING_SCREENCAST,
      quality: frame.quality,
      maxWidth: frame.width,
      maxHeight: frame.height,
    });
  } catch (e) {
    // The encoder is already up; leaving it running with nothing feeding it
    // would leak it for the life of the worker.
    discardRecording(session);
    throw e;
  }
  return {
    ok: true,
    recording: true,
    filename,
    resolution,
    width: frame.width,
    height: frame.height,
  };
}

async function handleRecordStop(session) {
  const recording = session.recording;
  if (!recording) {
    throw new Error("This session is not recording.");
  }
  session.recording = null;
  // Let any screencast frame currently being decoded/drawn in the offscreen encoder finish first.
  await (recording.inFlight || Promise.resolve()).catch(() => undefined);
  // Headless VP9 encoders need at least two frame timestamps to emit a non-empty WebM cluster.
  // If a static page or slow headless compositor produced fewer than 2 screencast frames before
  // stop, capture a closing still frame while the recording's screencast is still keeping the tab
  // compositing so MediaRecorder flushes a valid clip instead of zero bytes.
  if ((recording.frames || 0) < 2) {
    const still = await raceDeadline(
      sendCdp(
        recording.tabId,
        "Page.captureScreenshot",
        { format: "jpeg", quality: recording.quality || 70 },
        null,
      ).catch(() => null),
      3000,
    );
    const data = !still.timedOut && still.value && still.value.data;
    if (typeof data === "string" && data.length > 0) {
      const drawsNeeded = (recording.frames || 0) === 0 ? 2 : 1;
      for (let i = 0; i < drawsNeeded; i += 1) {
        const drawn = await toOffscreen({
          type: "record.frame",
          session: recording.id,
          data,
        }).catch(() => null);
        if (!drawn || !drawn.ok) {
          break;
        }
        recording.frames = (recording.frames || 0) + 1;
        await new Promise((resolve) => {
          setTimeout(resolve, 150);
        });
      }
    }
  }
  await sendCdp(recording.tabId, "Page.stopScreencast", {}, null).catch(
    () => undefined,
  );
  const finished = await toOffscreen({
    type: "record.stop",
    session: recording.id,
  });
  const durationMs = Date.now() - recording.startedAt;
  const videoPath = await saveRecordingFile(finished.url, recording.filename);
  const timelineName = recording.filename.replace(/\.webm$/i, ".timeline.json");
  const timeline = {
    recording: recording.id,
    started_at: new Date(recording.startedAt).toISOString(),
    duration_ms: durationMs,
    commands: recording.timeline,
  };
  const timelinePath = await saveRecordingFile(
    "data:application/json;base64," +
      bytesToBase64(
        new TextEncoder().encode(JSON.stringify(timeline, null, 2)),
      ),
    timelineName,
  );
  return {
    ok: true,
    path: videoPath,
    bytes: finished.bytes,
    duration_ms: durationMs,
    commands: recording.timeline.length,
    timeline_path: timelinePath,
  };
}

// Download IDs created internally by saveRecordingFile so chrome.downloads.onCreated does not
// misattribute recording saves as page-triggered downloads.
const internalDownloadIds = new Set();

function recordTrackedDownload(session, item, announce = false) {
  if (!session || !item || typeof item.id !== "number") {
    return;
  }
  const summary = {
    id: item.id,
    url: boundedText(item.finalUrl || item.url || "", MAX_ENTRY_URL_CHARS),
    filename: boundedText(item.filename || "", 256),
    mime: boundedText(item.mime || "", 64),
    state: item.state || "in_progress",
    startedAt: Date.now(),
  };
  if (
    !session.trackedDownloads.has(item.id) &&
    session.trackedDownloads.size >= MAX_TRACKED_DOWNLOADS
  ) {
    const oldest = session.trackedDownloads.keys().next();
    if (!oldest.done) {
      session.trackedDownloads.delete(oldest.value);
    }
  }
  session.trackedDownloads.set(item.id, summary);
  if (announce) {
    session.downloadsDuringCommand.push({
      id: summary.id,
      url: summary.url,
      filename: summary.filename,
      mime: summary.mime,
      state: summary.state,
    });
  }
}

function handleDownloadCreated(item) {
  if (!item || typeof item.id !== "number") {
    return;
  }
  if (internalDownloadIds.has(item.id)) {
    return;
  }
  for (const s of sessions) {
    if (s.trackedDownloads && s.trackedDownloads.has(item.id)) {
      return;
    }
  }
  const now = Date.now();
  const active = [...sessions].filter(
    (s) => !s.ended && s.openerUntil > now && s.tabs.size > 0,
  );
  if (active.length === 0) {
    return;
  }
  let matched = null;
  if (typeof item.tabId === "number" && item.tabId >= 0) {
    matched = active.find((s) => s.tabs.has(item.tabId)) || null;
  }
  if (!matched && active.length === 1) {
    matched = active[0];
  }
  if (matched) {
    recordTrackedDownload(matched, item, true);
  }
}

if (
  typeof chrome !== "undefined" &&
  chrome.downloads &&
  chrome.downloads.onCreated &&
  typeof chrome.downloads.onCreated.addListener === "function"
) {
  chrome.downloads.onCreated.addListener(handleDownloadCreated);
}

// Land a data: url on disk and report where it went. The video never comes back
// through a tool reply: the bridge is one command, one reply, with hard caps on
// the reply, so a path is the only thing a video can be reported as.
async function saveRecordingFile(url, filename) {
  const id = await chrome.downloads.download({
    url,
    filename,
    conflictAction: "uniquify",
    saveAs: false,
  });
  if (typeof id !== "number") {
    throw new Error("The recording could not be saved.");
  }
  internalDownloadIds.add(id);
  try {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const [item] = await chrome.downloads.search({ id });
      if (item && item.state === "complete") {
        return item.filename;
      }
      if (item && item.state === "interrupted") {
        throw new Error(
          "Saving the recording was interrupted: " + (item.error || "unknown"),
        );
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
    }
    throw new Error("Saving the recording did not finish in time.");
  } finally {
    internalDownloadIds.delete(id);
  }
}

// -- Frame dispatch ----------------------------------------------------------

// The server ids a relay listed, as this worker keys them for that relay's host. A relay's ids are
// process ids; one holding the ":" that separates a host's prefix from an id is not one, and is
// dropped: unprefixed, Chrome Control MCP's "sak:5" would be the very key S.A.K.'s server 5 has,
// and the two hosts' servers -- and the holdings stored under them -- would be taken for one another.
function offeredServers(hub, servers) {
  return Array.isArray(servers)
    ? servers
        .map(String)
        .filter((id) => !id.includes(":"))
        .map((id) => qualifyServer(hub, id))
    : [];
}

function onHostMessage(session, msg) {
  if (!msg || typeof msg !== "object") {
    return;
  }
  if (
    session.ended ||
    bridgePaused ||
    (session.hub.requiresPolicy && !session.hub.policyEnabled)
  ) {
    return;
  }
  session.heardFrom = true;
  if (msg.type === "bridge_offers") {
    // The relay lists the servers publishing a bridge record and asks which one
    // this port should attach to. This worker cannot discover them by itself --
    // it has no filesystem access -- so the offer is the only way it learns
    // that any exist, which is why the relay asks rather than being told.
    //
    // Answering is the ONLY circumstance in which this worker speaks first on
    // this channel. A frame sent unprompted would be read by an older relay as
    // the reply to a command it had not yet sent, putting every later exchange
    // one step out of phase.
    const hub = session.hub;
    const offered = offeredServers(hub, msg.servers);
    if (session.probe) {
      hub.probeOpenedAt = 0;
    }
    noteOfferedServers(hub, offered);
    // One port per server: this port takes a server nothing else holds. If every
    // offered server is already taken, this port has no work -- it answers with
    // no session, and the relay reports the bridge unavailable and exits rather
    // than being left waiting.
    const available = unheldServers(offered);
    session.serverId = available.length > 0 ? available[0] : "";
    // With this extension's version, which the relay passes on to the server: an update that keeps
    // the protocol leaves Chrome running the old extension, and the server is what can tell the
    // agent. An older relay reads only the session.
    const attach = () =>
      send(session, {
        type: "attach_session",
        session: relayServerId(hub, session.serverId),
        version: extensionVersion(),
        ...profileFields(hub),
      });
    if (profileIdentity.loaded) {
      attach();
    } else {
      // A port opened as the worker starts can be offered servers before the profile's name has
      // been read from storage; told then, the server would know the profile by no name at all.
      void Promise.race([
        profileIdentityLoad,
        new Promise((resolve) => {
          setTimeout(resolve, PROFILE_IDENTITY_WAIT_MS);
        }),
      ]).then(attach);
    }
    if (session.serverId === "") {
      // Every offered server is already held, so this port has nothing to do.
      // Mark it so losing it does not start the reconnect cycle: retrying would
      // open another surplus port every two seconds forever. An offer listing
      // NO servers is different -- nothing is running yet, and that is exactly
      // the case the reconnect cycle exists for.
      session.surplus = offered.length > 0;
      return;
    }
    // Another editor is running and nothing is attached to its server yet. One
    // more port is opened here; its own offer opens the next if more remain, so
    // the chain converges without this having to loop over an answer that has
    // not arrived yet.
    if (available.length > 1) {
      // Not a retry: this port's own offer named a server nothing holds, so the next port has
      // somewhere to go. The waiting interval is about bridges that are NOT there.
      connect(hub, { force: true });
    }
    return;
  }
  if (msg.type === "bridge_servers") {
    // An attached relay saying the set of live servers changed: an editor started, or one
    // went away. It is the relay's own directory check, so hearing it costs no process --
    // unlike the alarm's probe, which has to start one to ask. A server nothing holds gets a
    // port now rather than up to a probe interval later; one that went away settles the
    // tabs its session left parked. Never answered: the relay does not wait for anything.
    const live = offeredServers(session.hub, msg.servers);
    noteOfferedServers(session.hub, live);
    if (unheldServers(live).length > 0) {
      probeForServers(session.hub, { force: true });
    }
    return;
  }
  if (msg.type === "bridge_ready") {
    session.health.connected = true;
    session.health.bridge = "ready";
    session.health.error = null;
    session.everReady = true;
    resetReconnectDelay(session.hub);
    showBridgeState();
    session.bridgeReady = msg.protocol === BRIDGE_PROTOCOL;
    if (!session.bridgeReady) {
      session.health.error = protocolMismatchText(msg.protocol, session.hub);
      noteServerRefused(session.serverId);
      if (session.hub.reportsInstalledCopy) {
        void reloadForNewerHost(msg.protocol);
      }
    } else {
      // A server whose relay dropped and came back finds its tabs where it left them.
      resumeParkedSession(session);
    }
    // The relay's own version is the installed one: newer than this means the files were updated.
    // Only a host that installs the extension's files has such a copy to report.
    if (session.hub.reportsInstalledCopy) {
      noteInstalledVersion(msg.version);
    }
    console.info("%s bridge ready, protocol", session.hub.logTag, msg.protocol);
    return;
  }
  if (msg.type === "bridge_unavailable") {
    session.health.connected = false;
    session.health.bridge = "unavailable";
    session.health.error = msg.error || "bridge unavailable";
    session.bridgeReady = false;
    // The server this port asked for would not take it. Asked again at once it would refuse
    // again, and each asking is a process: set it aside for a while instead.
    noteServerRefused(session.serverId);
    console.warn(
      "%s bridge unavailable:",
      session.hub.logTag,
      session.health.error,
    );
    return;
  }
  if (msg.type === "cancel") {
    // The host abandoning an exchange (its own I/O deadline elapsed or MCP caller cancelled) has
    // no other way to stop a polling or slow-CDP handler: wait_for, download, navigation waits,
    // and snapshots watch commandGeneration / cancelWaiters and reject immediately so handleCommand
    // stops its progress beat and returns its single error reply without wedging the relay. A
    // cancel is not a command frame and is never replied to directly.
    bumpCommandGeneration(session);
    return;
  }
  if (msg.type === "command") {
    // A command frame has to be addressable and dispatchable before any of it runs: the id is
    // what correlates the single reply, the cmd is what selects the handler, and neither can be
    // inferred from the rest of the frame. A frame with no usable id cannot even be told so.
    if (typeof msg.id !== "string" || msg.id.length === 0) {
      console.warn(
        "[ChromeControlMCP] command frame with no usable id; dropping",
      );
      return;
    }
    if (typeof msg.cmd !== "string" || msg.cmd.length === 0) {
      send(session, {
        type: "error",
        id: msg.id,
        cmd: "",
        error: "The command frame carries no command name.",
      });
      return;
    }
    // The relay writes bridge_ready before it pumps a single command, so a command that
    // arrives without one comes from a host that never handshook -- or from one whose
    // protocol we already know we do not speak. Refuse it (still exactly one reply per
    // command frame, so the relay's one-op pump stays in step).
    if (!session.bridgeReady) {
      send(session, {
        type: "error",
        id: msg.id,
        cmd: msg.cmd,
        error:
          session.health.error ||
          "The bridge has not completed its readiness handshake.",
      });
      return;
    }
    handleCommand(session, msg);
    return;
  }
  console.warn("[ChromeControlMCP] unexpected frame type:", msg.type);
}

// How often a command that is still running says so.
//
// The host's reply budget was a SILENCE budget being spent as a work budget: 30 s with no frame
// on the pipe tore the connection down, while handlers are allowed far longer than that by
// design (browser_download runs to 120 s). A slow page, a big download or a loaded machine
// therefore surfaced as "browser did not reply within 30000 ms (connection reset)" -- a
// transport failure reported for work that was proceeding normally, and a connection reset for
// a browser that was fine. A beat inside the budget is what tells those two apart: the host
// restarts its deadline on each one and keeps a cap on the total, so silence still fails fast
// and progress no longer does.
//
// It earns its keep a second time in MV3. Chrome retires an idle service worker, and posting on
// the port is activity -- so the same beat that reports the work also keeps the worker that is
// doing it alive.
const PROGRESS_BEAT_MS = 5000;

// Beat for as long as `msg` is being handled, or null if the host did not ask for one.
//
// Only for a host that asked. An older server never sets the flag, and it would read a frame
// type it does not know as the reply to the command it is waiting for -- so the flag is what
// keeps a new extension safe in front of an old server.
function startProgressBeat(session, msg) {
  if (msg.progress !== true) {
    return null;
  }
  const started = Date.now();
  return setInterval(() => {
    send(session, {
      type: "progress",
      id: msg.id,
      cmd: msg.cmd,
      elapsed_ms: Date.now() - started,
    });
  }, PROGRESS_BEAT_MS);
}

function stopProgressBeat(beat) {
  if (beat !== null) {
    clearInterval(beat);
  }
}

// Advance session.commandGeneration and immediately wake any in-flight await registered via
// raceWithCancel (e.g. a slow DOMSnapshot/AXTree CDP call or navigation wait).
function bumpCommandGeneration(session) {
  if (!session) {
    return;
  }
  session.commandGeneration++;
  if (session.cancelWaiters && session.cancelWaiters.size > 0) {
    const waiters = [...session.cancelWaiters];
    session.cancelWaiters.clear();
    for (const notify of waiters) {
      try {
        notify();
      } catch (_e) {
        // Waiter cleanup errors must never abort cancel delivery.
      }
    }
  }
}

// Race @p promise against session.commandGeneration moving past @p gen (on {type:"cancel"}, a
// newer command, disconnect, or standDown). Always unregisters its waiter once @p promise settles
// and silences late rejections from an abandoned promise so no unhandledRejection surfaces.
function raceWithCancel(session, gen, promise, reason = "Command cancelled.") {
  if (!session || typeof gen !== "number") {
    return promise;
  }
  if (session.commandGeneration !== gen) {
    Promise.resolve(promise).catch(() => {});
    return Promise.reject(new Error(reason));
  }
  if (!session.cancelWaiters) {
    session.cancelWaiters = new Set();
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const onCancel = () => {
      if (settled) {
        return;
      }
      settled = true;
      session.cancelWaiters.delete(onCancel);
      reject(new Error(reason));
    };
    session.cancelWaiters.add(onCancel);
    Promise.resolve(promise).then(
      (value) => {
        if (settled) {
          return;
        }
        settled = true;
        session.cancelWaiters.delete(onCancel);
        resolve(value);
      },
      (err) => {
        if (settled) {
          return;
        }
        settled = true;
        session.cancelWaiters.delete(onCancel);
        reject(err);
      },
    );
  });
}

async function handleCommand(session, msg) {
  const id = msg.id;
  const cmd = msg.cmd;
  // Every arriving frame retires whatever came before it. Polling and long-CDP handlers capture
  // this generation and abort via cancelWaiters, so a command whose relay moved on stops promptly.
  bumpCommandGeneration(session);
  // Counted before anything awaits, so a reload that looks now sees this command.
  versionReload.commandsRunning += 1;
  beginCommand(session, msg);
  // A recording is a video of commands running, so the commands are recorded
  // too -- before the work, so the offset is when it started rather than when
  // it finished.
  noteCommandForRecording(session, id, cmd);
  const beat = startProgressBeat(session, msg);
  // The reply is built first and sent after the beat has stopped. Sending inside the try would
  // leave a window where the interval can still fire, and a progress frame AFTER the reply is
  // the one thing this must never do: the host has moved on, and it would read as the answer to
  // whatever command comes next.
  let reply;
  try {
    reply = {
      type: "result",
      id,
      cmd,
      payload: reportSideEffects(session, await runCommand(session, cmd, msg)),
    };
  } catch (e) {
    reply = {
      type: "error",
      id,
      cmd,
      error: e && e.message ? e.message : String(e),
    };
  } finally {
    stopProgressBeat(beat);
    endCommand(session, cmd);
    versionReload.commandsRunning -= 1;
    versionReload.lastCommandEndedAt = Date.now();
  }
  // If the port disconnected while this command was in flight, do not call stampReply -- that
  // would drain session.goneTabIds into a dropped reply instead of preserving them for
  // resumeParkedSession to forward on reconnect.
  if (!session.port) {
    scheduleVersionReload();
    return;
  }
  stampReply(session, reply);
  send(session, reply);
  scheduleVersionReload();
}

// What a command needs settled before it runs: who is asking, that the session is awake, and a
// clean slate for what this command will report about itself.
function beginCommand(session, msg) {
  session.lastCommandAt = Date.now();
  session.actedTabId = null;
  // openedDuringCommand and chooserDuringCommand are NOT reset here: a tab or picker a page opened
  // in the grace after the previous command replied is still news, and goes on this reply.
  // The server names its MCP client so the group can say whose tabs these are. Page- and
  // model-free (it is the client's own self-description, forwarded by the server), but still
  // bounded and stripped to printable text before it reaches the tab strip.
  if (typeof msg.client === "string") {
    const label = tabStripText(msg.client, 32);
    if (label !== session.label) {
      session.label = label;
      queueGroupSync(session);
    }
  }
  if (OPENER_COMMANDS.has(msg.cmd)) {
    session.openerUntil = Infinity;
  }
}

// How long after a command that can open things a page's new tab or file picker still counts as
// that command's doing. A click handler that opens its popup or picker after an await, a timer or
// a fetch lands a little after the click itself returns.
const OPENER_GRACE_MS = 2000;

// The commands whose page can, as a result, open a tab or a file picker: everything that delivers
// input or loads a document. A tab opened from the session's page while anything ELSE is running --
// a screenshot, a snapshot, a wait -- is the user's (middle-click, Ctrl+T), not the agent's.
const OPENER_COMMANDS = new Set([
  "click",
  "clickAt",
  "jsClick",
  "hover",
  "drag",
  "type",
  "pressKey",
  "select",
  "setValue",
  "media",
  "navigate",
  "back",
  "forward",
  "reload",
  "upload",
  "fillForm",
]);

function endCommand(session, cmd) {
  if (OPENER_COMMANDS.has(cmd)) {
    session.openerUntil = Date.now() + OPENER_GRACE_MS;
    scheduleFilePickerDisarm(session);
  }
}

// -- What an action changed ---------------------------------------------------------------------
//
// An agent that clicks and then cannot tell whether anything happened takes a whole snapshot to
// find out -- the most expensive look there is, and most often for nothing: on Mind2Web 52.9% of
// within-page steps changed nothing. So every action's reply says what it changed, as seen by the
// time the reply goes: `changes` with `url` and `title` when they changed, `dialog` when one
// opened, `console_errors` when the page logged new errors, `focus` when focus moved, and `dom` --
// "none", "some", "many", or "new document". It costs two reads of the page, no waiting.

// The commands whose replies say what they changed: everything that delivers input or loads a
// document.
const CHANGE_COMMANDS = new Set([
  "click",
  "clickAt",
  "jsClick",
  "type",
  "pressKey",
  "select",
  "setValue",
  "hover",
  "drag",
  "upload",
  "scroll",
  "navigate",
  "back",
  "forward",
  "reload",
  "fillForm",
]);

// The page's counter, read: {count, quietMs, elements, focusId, focus}, or null for a page that
// has none (one that was loaded before the session attached and refused the evaluate, or a page
// the counter could not reach).
async function readPageChanges(
  tabId,
  withFocus,
  sessionIdOverride = undefined,
) {
  const res = await sendCdp(
    tabId,
    "Runtime.evaluate",
    {
      expression:
        "(function(){var c=window.__chrome_control_mcp_changes__;" +
        "return c?c.read(" +
        (withFocus ? "true" : "false") +
        "):null;})()",
      returnByValue: true,
    },
    sessionIdOverride,
  ).catch(() => null);
  const value = res && res.result ? res.result.value : null;
  return value && Number.isFinite(value.count) ? value : null;
}

async function changeBaseline(session, tabId, frameTarget = null) {
  const tab = tabStateOf(session, tabId);
  await ensureAttached(session, tabId);
  const child = frameTarget && frameTarget.child ? frameTarget.child : null;
  const sessionId =
    frameTarget && frameTarget.sessionId ? frameTarget.sessionId : undefined;
  const [info, page] = await Promise.all([
    tabInfo(tabId).catch(() => null),
    readPageChanges(tabId, false, sessionId),
  ]);
  return {
    epoch: tab.domEpoch,
    spaNavCount: tab.spaNavCount || 0,
    frameId: child ? child.frameId : "",
    frameEpoch: child ? child.domEpoch : null,
    frameSpaNavCount: child ? child.spaNavCount || 0 : null,
    url: info ? info.url : undefined,
    title: info ? info.title : undefined,
    errors: tab.consoleErrors,
    dialogs: tab.dialogsOpened,
    page,
  };
}

async function changesSince(session, tabId, before, frameTarget = null) {
  const tab = session.tabs.get(tabId);
  if (!tab) {
    return { changes: {}, page: null }; // the action let the tab go; nothing about it is the agent's to report
  }
  const child = before.frameId ? tab.childSessions.get(before.frameId) : null;
  const sessionId =
    frameTarget && frameTarget.sessionId
      ? frameTarget.sessionId
      : child
        ? child.sessionId
        : undefined;
  const frameNavigated =
    Boolean(before.frameId) && (!child || child.domEpoch !== before.frameEpoch);
  const initiallyNavigated = tab.domEpoch !== before.epoch || frameNavigated;
  let [info, page] = await Promise.all([
    tabInfo(tabId).catch(() => null),
    // summarizeChanges returns immediately with dom: "new document" when domEpoch moved;
    // skip the wasted Runtime.evaluate against the outgoing/incoming document.
    initiallyNavigated
      ? Promise.resolve(null)
      : readPageChanges(tabId, true, sessionId),
  ]);
  // A same-document SPA route change (history.pushState/replaceState) keeps the same DOM and
  // backendNodeIds; refresh live location.href/title once if chrome.tabs.get has not caught up.
  if (
    !initiallyNavigated &&
    (tab.spaNavCount || 0) !== (before.spaNavCount || 0) &&
    (!info || info.url === before.url)
  ) {
    const doc = await sendCdp(
      tabId,
      "Runtime.evaluate",
      {
        expression:
          "({url:String(location.href||''),title:String(document.title||'')})",
        returnByValue: true,
      },
      null,
    ).catch(() => null);
    const val = doc && doc.result ? doc.result.value : null;
    if (val && typeof val === "object") {
      info = {
        url: val.url || (info ? info.url : ""),
        title: val.title || (info ? info.title : ""),
      };
    }
  }
  // A fast click that triggers a navigation can bump domEpoch just as tabInfo reads the
  // outgoing URL/title, or before the new document's <title> parses. Re-read briefly so
  // changes.url and changes.title are reported reliably alongside dom: "new document".
  if (tab.domEpoch !== before.epoch) {
    page = null;
    if (!info || info.url === before.url || info.title === before.title) {
      const deadline = Date.now() + 400;
      for (;;) {
        const raw = await chrome.tabs.get(tabId).catch(() => null);
        if (raw && typeof raw.url === "string") {
          info = {
            url: raw.url,
            title: typeof raw.title === "string" ? raw.title : "",
          };
        }
        const urlChanged = Boolean(info && info.url && info.url !== before.url);
        const titleReady = Boolean(
          info &&
          info.title &&
          info.title !== before.title &&
          info.title !== info.url,
        );
        if (
          (urlChanged && titleReady) ||
          (raw && raw.status === "complete" && urlChanged) ||
          Date.now() >= deadline
        ) {
          break;
        }
        await new Promise((resolve) => {
          setTimeout(resolve, 15);
        });
      }
      if (!info || info.url === before.url || info.title === before.title) {
        const doc = await sendCdp(
          tabId,
          "Runtime.evaluate",
          {
            expression:
              "({url:String(location.href||''),title:String(document.title||'')})",
            returnByValue: true,
          },
          null,
        ).catch(() => null);
        const val = doc && doc.result ? doc.result.value : null;
        if (val && typeof val === "object") {
          info = {
            url: val.url || (info ? info.url : ""),
            title: val.title || (info ? info.title : ""),
          };
        }
      }
    }
  }
  const effectiveEpoch =
    frameNavigated && tab.domEpoch === before.epoch
      ? before.epoch + 1
      : tab.domEpoch;
  const changes = summarizeChanges(before, {
    epoch: effectiveEpoch,
    spaNavCount: before.frameId
      ? child
        ? child.spaNavCount || 0
        : before.frameSpaNavCount || 0
      : tab.spaNavCount || 0,
    url: info ? info.url : undefined,
    title: info ? info.title : undefined,
    errors: tab.consoleErrors,
    dialogs: tab.dialogsOpened,
    lastDialog: tab.lastDialogOpened,
    page,
  });
  return { changes, page };
}

// The snapshot an action was asked to return: taken once the page has made no change for
// SNAPSHOT_QUIET_MS, or after SNAPSHOT_SETTLE_CAP_MS whatever it is doing. The extension's own
// clock does the waiting -- a page's timers in a tab behind the user's run once a second. The
// document generation rides along, so the server can tell a snapshot of a page that has since
// been replaced from one it can bind refs to.
async function settledSnapshot(
  session,
  tabId,
  initialPage = null,
  frameId = "",
  frameSessionId = undefined,
) {
  const tab = tabStateOf(session, tabId);
  const startGen =
    session && typeof session.commandGeneration === "number"
      ? session.commandGeneration
      : null;
  const giveUp = Date.now() + SNAPSHOT_SETTLE_CAP_MS;
  let page = initialPage;
  for (;;) {
    if (startGen !== null && session.commandGeneration !== startGen) {
      throw new Error("Snapshot cancelled.");
    }
    if (!page) {
      page = await raceWithCancel(
        session,
        startGen,
        readPageChanges(tabId, false, frameSessionId),
        "Snapshot cancelled.",
      );
    }
    if (!page || page.quietMs >= SNAPSHOT_QUIET_MS || Date.now() >= giveUp) {
      break;
    }
    page = null;
    await raceWithCancel(
      session,
      startGen,
      new Promise((resolve) => {
        setTimeout(resolve, SNAPSHOT_SETTLE_POLL_MS);
      }),
      "Snapshot cancelled.",
    );
  }
  const captured = await captureSnapshot(
    session,
    tabId,
    frameId ? { frame_id: frameId } : {},
  );
  return { ...captured, domEpoch: tab.domEpoch };
}

// Run an action and add what it changed to its reply, and the snapshot it was asked for. A
// snapshot that cannot be taken does not undo an action that happened: the reply says why instead.
async function withChanges(
  session,
  tabId,
  args,
  run,
  baselinePromise = null,
  frameTarget = null,
) {
  const before = baselinePromise
    ? await baselinePromise
    : await changeBaseline(session, tabId, frameTarget);
  const result = await run();
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return result;
  }
  const after = await changesSince(session, tabId, before, frameTarget);
  result.changes = after.changes;
  if (args && args.snapshot === true && session.tabs.has(tabId)) {
    const startGen =
      session && typeof session.commandGeneration === "number"
        ? session.commandGeneration
        : null;
    const frameId =
      typeof args.frame_id === "string" ? args.frame_id.trim() : "";
    const frameSessionId =
      frameTarget && frameTarget.sessionId ? frameTarget.sessionId : undefined;
    try {
      result.snapshot = await settledSnapshot(
        session,
        tabId,
        after.page,
        frameId,
        frameSessionId,
      );
    } catch (error) {
      if (startGen !== null && session.commandGeneration !== startGen) {
        throw error;
      }
      result.snapshot_error = String(
        error && error.message ? error.message : error,
      );
    }
  }
  return result;
}

// Fold what the command caused into its answer, when the answer has room for it. A payload that
// is not a plain object (none today) is left exactly as the handler built it.
function reportSideEffects(session, payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return payload;
  }
  if (session.openedDuringCommand.length > 0) {
    payload.opened_tabs = session.openedDuringCommand.map((entry) => ({
      tab_id: entry.tab_id,
      url: entry.url,
      current: entry.tab_id === session.currentTabId,
    }));
    session.openedDuringCommand = [];
  }
  if (session.chooserDuringCommand) {
    payload.file_chooser = session.chooserDuringCommand;
    session.chooserDuringCommand = null;
  }
  // A copy or paste button the agent clicked used the agent's clipboard; say so, or the agent
  // cannot tell that the page's "Copied!" put anything anywhere.
  if (session.clipboardDuringCommand) {
    payload.page_clipboard = session.clipboardDuringCommand;
    session.clipboardDuringCommand = null;
  }
  if (session.downloadsDuringCommand.length > 0) {
    payload.downloads = session.downloadsDuringCommand;
    session.downloadsDuringCommand = [];
  }
  return payload;
}

// The reply says which tab it acted on and that tab's DOM generation, so the server checks the
// refs bound to THAT tab -- and which tabs this session let go of, so it drops theirs. A command
// that touched no tab says nothing about any, rather than repeating some other tab's epoch.
//
// A command that acted on a tab always names it -- even one it just closed or let go of, and a
// user's tab it closed by index -- because the server reads a tab-scoped reply naming no tab as a
// change it cannot place, and retires EVERY tab's refs: one agent closing its own tab would
// silently invalidate every other agent's snapshot. A tab the session no longer holds carries a
// generation of 0; the server holds no refs for it worth checking, and drops it via goneTabIds.
function stampReply(session, reply) {
  if (session.actedTabId === null) {
    if (session.goneTabIds.size > 0) {
      reply.goneTabIds = [...session.goneTabIds];
      session.goneTabIds.clear();
    }
    return;
  }
  const acted = session.tabs.get(session.actedTabId);
  reply.tabId = session.actedTabId;
  reply.domEpoch = acted ? acted.domEpoch : 0;
  if (session.goneTabIds.size > 0) {
    reply.goneTabIds = [...session.goneTabIds];
    session.goneTabIds.clear();
  }
}

async function runCommand(session, cmd, args) {
  try {
    return await dispatchCommand(session, cmd, args);
  } finally {
    // The handles this command resolved end with it; nothing outlives the dispatch that made them.
    // Fire-and-forget so Runtime.releaseObjectGroup does not sit on the reply's critical path
    // (CDP guarantees command ordering on the session pipe).
    void releaseCdpObjects(session);
  }
}

// The command table. Each entry declares what its handler needs rather than repeating a
// call shape for every command: `tab` means the handler is given the active tab id, `args` means it
// is given the command's arguments.
//
// This is a Map, NOT an object literal, and that is a security property rather than a
// style choice. `cmd` arrives from the native-messaging relay, so an object literal would
// resolve inherited names -- COMMAND_TABLE["constructor"] and ["toString"] are truthy on
// any plain object, so a frame naming one would pass the "is this a known command?" test
// and then be called. A Map has no prototype chain to walk, so only keys put here match.
const COMMAND_TABLE = new Map([
  ["snapshot", { fn: captureSnapshot, tab: true, args: true }],
  ["read", { fn: handleRead, tab: true, args: true }],
  ["listFrames", { fn: handleListFrames, tab: true, args: true }],
  ["navigate", { fn: handleNavigate, tab: true, args: true }],
  [
    "back",
    {
      fn: (session, tabId) => handleHistory(session, tabId, "back"),
      tab: true,
      args: false,
    },
  ],
  [
    "forward",
    {
      fn: (session, tabId) => handleHistory(session, tabId, "forward"),
      tab: true,
      args: false,
    },
  ],
  ["reload", { fn: handleReload, tab: true, args: true }],
  ["listTabs", { fn: handleListTabs, tab: false, args: true }],
  // The server's own questions, never a tool: which profile this is, and whether it has a tab.
  ["profileState", { fn: handleProfileState, tab: false, args: false }],
  ["findTab", { fn: handleFindTab, tab: false, args: true }],
  ["selectTab", { fn: handleSelectTab, tab: false, args: true }],
  ["newTab", { fn: handleNewTab, tab: false, args: true }],
  ["closeTab", { fn: handleCloseTab, tab: false, args: true }],
  // frames: the command sends input or waits on the page moving, and so is run with the tab kept
  // compositing (see withFrames).
  ["click", { fn: handleClick, tab: true, args: true, frames: true }],
  ["clickAt", { fn: handleClickAt, tab: true, args: true, frames: true }],
  ["hover", { fn: handleHover, tab: true, args: true, frames: true }],
  ["drag", { fn: handleDrag, tab: true, args: true, frames: true }],
  ["dialog", { fn: handleDialog, tab: true, args: true }],
  ["type", { fn: handleType, tab: true, args: true, frames: true }],
  ["select", { fn: handleSelect, tab: true, args: true, frames: true }],
  ["setValue", { fn: handleSetValue, tab: true, args: true }],
  ["fillForm", { fn: handleFillForm, tab: true, args: true }],
  ["media", { fn: handleMedia, tab: true, args: true }],
  ["pressKey", { fn: handlePressKey, tab: true, args: true, frames: true }],
  ["scroll", { fn: handleScroll, tab: true, args: true, frames: true }],
  ["screenshot", { fn: handleScreenshot, tab: true, args: true }],
  ["groupTabs", { fn: handleGroupTabs, tab: false, args: true }],
  ["ungroupTabs", { fn: handleUngroupTabs, tab: false, args: true }],
  ["waitFor", { fn: handleWaitFor, tab: true, args: true }],
  ["console", { fn: handleConsole, tab: true, args: true }],
  ["network", { fn: handleNetwork, tab: true, args: true }],
  ["getValue", { fn: handleGetValue, tab: true, args: true }],
  ["getAttribute", { fn: handleGetAttribute, tab: true, args: true }],
  ["box", { fn: handleBox, tab: true, args: true }],
  ["focus", { fn: handleFocus, tab: true, args: true }],
  ["reveal", { fn: handleReveal, tab: true, args: true }],
  ["jsClick", { fn: handleJsClick, tab: true, args: true }],
  ["listWindows", { fn: handleListWindows, tab: false, args: false }],
  ["window", { fn: handleWindow, tab: false, args: true }],
  ["emulate", { fn: handleEmulate, tab: true, args: true }],
  ["print", { fn: handlePrint, tab: true, args: true }],
  ["permission", { fn: handlePermission, tab: false, args: true }],
  ["storage", { fn: handleStorage, tab: true, args: true }],
  ["cookies", { fn: handleCookies, tab: false, args: true }],
  // Given the tab so its poll is timed by that page's clock, not this worker's.
  ["download", { fn: handleDownload, tab: true, args: true }],
  ["recordStart", { fn: handleRecordStart, tab: true, args: true }],
  ["recordStop", { fn: handleRecordStop, tab: false, args: false }],
  ["httpAuth", { fn: handleHttpAuth, tab: true, args: true }],
  // Carries bytes only: it names no element and touches no page, so it needs no tab.
  [
    "uploadChunk",
    {
      fn: (session, args) => handleUploadChunk(session, args),
      tab: false,
      args: true,
    },
  ],
  // A piece of a file the page will hold: given the tab, which it must hold, because the bytes go
  // into that page (1.11.0).
  ["uploadStage", { fn: handleUploadStage, tab: true, args: true }],
  ["upload", { fn: handleUpload, tab: true, args: true, frames: true }],
  ["clipboard", { fn: handleClipboard, tab: true, args: true, frames: true }],
  ["release", { fn: handleRelease, tab: false, args: true }],
]);

async function dispatchCommand(session, cmd, args) {
  if (
    (session && session.ended) ||
    bridgePaused ||
    (session &&
      session.hub &&
      session.hub.requiresPolicy &&
      !session.hub.policyEnabled)
  ) {
    throw new Error("This session has ended.");
  }
  const entry = COMMAND_TABLE.get(cmd);
  if (!entry) {
    throw new Error("Unknown command: " + cmd);
  }
  // A session that went quiet had its tabs stood down; any command picks them back up first, so
  // the agent finds its tabs exactly as it left them, highlighted and grouped again.
  if (session.idle) {
    resumeSession(session);
  }
  // Every handler takes the session it is acting for as its first argument,
  // then the tab and the arguments it asked for. Nothing reaches session state
  // except through what it was handed.
  const params = [session];
  let tab = null;
  let tabId = null;
  if (entry.tab) {
    tabId = await commandTabId(session, args);
    tab = session.tabs.get(tabId) || null;
    params.push(tabId);
  }
  if (entry.args) {
    params.push(args);
  }
  // Enforce merged Chrome Managed Policy + server-forwarded origin allowlist/denylist.
  const effectiveOriginPolicy = mergeOriginPolicies(
    managedOriginPolicy,
    args && args.origin_policy,
  );
  if (effectiveOriginPolicy.active) {
    if (args && typeof args.url === "string" && args.url.trim()) {
      const denied = checkOriginPolicy(args.url, effectiveOriginPolicy);
      if (denied) {
        throw new Error(denied);
      }
    }
    if (args && typeof args.origin === "string" && args.origin.trim()) {
      const denied = checkOriginPolicy(args.origin, effectiveOriginPolicy);
      if (denied) {
        throw new Error(denied);
      }
    }
    const checkCurrentTab =
      tabId !== null &&
      cmd !== "navigate" &&
      cmd !== "closeTab" &&
      cmd !== "selectTab" &&
      cmd !== "release" &&
      cmd !== "back" &&
      cmd !== "forward";
    if (checkCurrentTab) {
      const liveTab = await chrome.tabs.get(tabId).catch(() => null);
      const liveUrl =
        liveTab && typeof liveTab.url === "string" ? liveTab.url : "";
      if (liveUrl && /^https?:\/\//i.test(liveUrl)) {
        const denied = checkOriginPolicy(liveUrl, effectiveOriginPolicy);
        if (denied) {
          throw new Error(denied);
        }
      }
    }
  }
  // Scope an armed dialog response to the SINGLE command meant to trigger the dialog, on the tab
  // it was armed on: if that command runs without the dialog firing (which would consume the arm
  // in the onEvent handler), drop the arm so it can never persist and auto-answer an unrelated
  // later dialog. The arming command itself ("dialog") is excluded so it can set the policy.
  // Capture the exact policy object and clear only if it is STILL that object -- so a fresh arm
  // placed by a later command is never clobbered, only the one scoped here.
  // An upload's pieces are not that command either: they arrive between the arming and the click.
  const scopedPolicy =
    tab && cmd !== "dialog" && cmd !== "uploadStage"
      ? tab.pendingDialogPolicy
      : null;
  // Expose the arm to the dialog handler only for the duration of this dispatch, so a dialog the
  // page fires on its own schedule (between tool calls) cannot consume it.
  if (scopedPolicy !== null) {
    tab.dialogArmActive = true;
  }
  // A page that asks for a file during this command gets the agent's answer, not a native dialog
  // Chrome would refuse to a background tab -- or show over the user's work for a foreground one.
  if (tab && OPENER_COMMANDS.has(cmd)) {
    await armFilePickers(session, tab);
  }
  // The page in this tab may use the agent's clipboard while the agent's own input reaches it,
  // and for a moment after -- a click handler that copies after an await lands just past the click.
  const opensClipboard = Boolean(tab) && CLIPBOARD_COMMANDS.has(cmd);
  if (opensClipboard) {
    tab.inputUntil = Infinity;
  }
  if (tab && (OPENER_COMMANDS.has(cmd) || CHANGE_COMMANDS.has(cmd))) {
    tab.lastActionStartedMs = Date.now();
  }
  // Read-only commands that cannot mutate DOM state preserve the verified snapshot cache;
  // every other tab-scoped command invalidates it immediately.
  if (
    tab &&
    cmd !== "snapshot" &&
    cmd !== "read" &&
    cmd !== "listFrames" &&
    cmd !== "console" &&
    cmd !== "network" &&
    cmd !== "getValue" &&
    cmd !== "getAttribute" &&
    cmd !== "box" &&
    cmd !== "screenshot" &&
    cmd !== "waitFor"
  ) {
    tab.lastCapture = null;
  }
  const requestedFrame =
    tab &&
    args &&
    typeof args.frame_id === "string" &&
    args.frame_id.trim() !== "" &&
    cmd !== "snapshot" &&
    cmd !== "read" &&
    cmd !== "waitFor" &&
    cmd !== "listFrames" &&
    cmd !== "screenshot"
      ? args.frame_id.trim()
      : "";
  try {
    let frameTarget = null;
    if (requestedFrame) {
      await ensureAttached(session, tabId);
      frameTarget = await resolveFrameTarget(session, tabId, requestedFrame);
      enforceFrameOriginPolicy(frameTarget, args);
      if (frameTarget.sessionId) {
        await scrollFrameOwnerIntoView(tab, tabId, frameTarget.frameId);
      }
    }
    const runTarget = async () => {
      if (frameTarget && frameTarget.sessionId) {
        return await withFrameSession(
          tab,
          frameTarget.sessionId,
          frameTarget.frameId,
          () => entry.fn(...params),
        );
      }
      return await entry.fn(...params);
    };
    if (entry.frames && tabId !== null) {
      // Attached first: the cast is a debugger command, and the handler's own attach would
      // come after it. Start Page.startScreencast in parallel with changeBaseline so Chromium's
      // compositor begins waking the background tab before the action's input events arrive.
      await ensureAttached(session, tabId);
      if (CHANGE_COMMANDS.has(cmd)) {
        const baselinePromise = changeBaseline(session, tabId, frameTarget);
        baselinePromise.catch(() => {});
        return await withFrames(
          tabId,
          () =>
            withChanges(
              session,
              tabId,
              args,
              runTarget,
              baselinePromise,
              frameTarget,
            ),
          { warm: true },
        );
      }
      return await withFrames(tabId, runTarget, { warm: true });
    }
    if (tabId !== null && CHANGE_COMMANDS.has(cmd)) {
      return await withChanges(
        session,
        tabId,
        args,
        runTarget,
        null,
        frameTarget,
      );
    }
    return await runTarget();
  } catch (error) {
    throw await explainUnreachablePage(tab, error);
  } finally {
    if (opensClipboard) {
      tab.inputUntil = Date.now() + OPENER_GRACE_MS;
    }
    if (tab) {
      tab.dialogArmActive = false;
      if (scopedPolicy !== null && tab.pendingDialogPolicy === scopedPolicy) {
        tab.pendingDialogPolicy = null;
      }
    }
  }
}

// Chrome answers "Cannot attach to this target." when the page in a tab is one no extension may
// drive: its own error and security-warning pages (an expired certificate shows "Privacy error"),
// and pages that belong to the browser or to another extension. Passed on bare, it reads as a
// fault in the bridge. Say what the page is, by the title Chrome gave it, and what to do instead.
async function explainUnreachablePage(tab, error) {
  const message = String(error && error.message ? error.message : error);
  if (
    !tab ||
    !/Cannot attach to this target|Cannot access a chrome/i.test(message)
  ) {
    return error;
  }
  const shown = await chrome.tabs.get(tab.id).catch(() => null);
  const title = shown && shown.title ? shown.title : "";
  return new Error(
    "Chrome will not let an extension control the page tab " +
      tab.id +
      " is showing" +
      (title ? ' ("' + title.slice(0, 120) + '")' : "") +
      ". That is usually a Chrome error or security warning -- an expired or invalid " +
      'certificate shows "Privacy error" -- or a page that belongs to the browser or another ' +
      "extension. Navigate the tab to an ordinary web page, or use a different site.",
    { cause: error },
  );
}

// -- Tabs a session holds -----------------------------------------------------
//
// A session holds every tab it works in, not one: the tab it was handed, the ones it opened, the
// ones its own clicks opened. They are all marked the same way -- in the session's tab group, with
// the frame and badge drawn on the page and the toolbar chip -- so the user can see at a glance
// which tabs are the assistant's, and every one of them stays the assistant's until it closes,
// the user takes it back, or the session lets it go.
//
// The tab strip's mark is a group per AGENT: each session's tabs, split further by the agent name a
// tool call gave (several agents can share one server, and the server cannot otherwise tell them
// apart). Each group gets a colour no other live group has, and the frame and badge drawn on the
// page use that same colour, so a page can be matched to its group -- and so to its agent -- at a
// glance. Titled with the agent's name, else the MCP client's, else "AI CONTROL". The group is never
// collapsed by us, so no held tab is ever hidden from the user. A tab the user had already put in a
// group of their own stays there: pulling it out would rearrange their tab strip.
const CONTROL_GROUP_TITLE = "AI CONTROL";
const IDLE_GROUP_SUFFIX = " (idle)";
// In the order groups are given them. Pink first, the colour the page frame always had; then the
// colours that sit furthest from it and from each other, so two or three agents side by side are
// told apart at a glance. Purple is last: next to pink it is the hardest pair to tell apart.
const SESSION_COLORS = [
  "pink",
  "cyan",
  "orange",
  "blue",
  "green",
  "yellow",
  "red",
  "purple",
];

// The colours Chrome draws its tab groups in, so the frame on the page matches the group exactly.
const GROUP_COLOR_HEX = Object.freeze({
  grey: "#5f6368",
  blue: "#1a73e8",
  red: "#d93025",
  yellow: "#f9ab00",
  green: "#188038",
  pink: "#ff2d95",
  purple: "#a142f4",
  cyan: "#007b83",
  orange: "#fa903e",
});

// What a session's group (and the frame on its pages) is called: its host's prefix and the
// agent's or client's name, else its host's own title. Chrome Control MCP's sessions keep "AI";
// S.A.K.'s say "S.A.K.", so the user can tell the two applications' tabs apart at a glance.
function hostLabel(hub, agent, clientLabel) {
  if (agent) {
    return hub.groupPrefix + agent;
  }
  if (clientLabel) {
    return hub.groupPrefix + clientLabel;
  }
  return hub.groupTitle;
}

function groupTitle(session, agent) {
  const base = hostLabel(session.hub, agent, session.label);
  return session.idle ? base + IDLE_GROUP_SUFFIX : base;
}

// One group per agent per window: tab groups belong to exactly one window.
function groupKey(windowId, agent) {
  return windowId + "|" + (agent || "");
}

// The colour of an agent's group: the one it already has, or one no other live group is using.
// The first group anyone gets is pink, the colour the page frame always had.
function agentColor(session, agent) {
  const key = agent || "";
  const known = session.colors.get(key);
  if (known) {
    return known;
  }
  const used = new Set();
  for (const other of [...sessions, ...pendingLeases.values()]) {
    for (const color of other.colors.values()) {
      used.add(color);
    }
  }
  const color =
    SESSION_COLORS.find((candidate) => !used.has(candidate)) ||
    SESSION_COLORS[session.colors.size % SESSION_COLORS.length];
  session.colors.set(key, color);
  return color;
}

// The hex colour to draw a held tab's frame and badge in.
function presenceColorFor(tabId) {
  const held = holderOf(tabId);
  if (!held) {
    return GROUP_COLOR_HEX.pink;
  }
  if (held.session.idle) {
    return GROUP_COLOR_HEX.grey;
  }
  return (
    GROUP_COLOR_HEX[agentColor(held.session, held.tab.agent)] ||
    GROUP_COLOR_HEX.pink
  );
}

// Whether a group title is one this extension writes. Used only to recognise groups left behind
// by a worker that no longer remembers them, which are then ungrouped -- never closed.
function isControlGroupTitle(title) {
  return (
    typeof title === "string" &&
    HUBS.some(
      (hub) =>
        title.startsWith(hub.groupTitle) || title.startsWith(hub.groupPrefix),
    )
  );
}

// Group changes this worker is making itself, by tab id, until when. Chrome reports our own
// group/ungroup calls through the same tabs.onUpdated the user's drags arrive on, and a drag OUT
// of the AI group means "this tab is mine again" -- so our own moves have to be recognisable or
// the worker would read every regrouping as the user taking the tab back.
const expectedGroupChanges = new Map();
const GROUP_CHANGE_SETTLE_MS = 1500;

function expectGroupChange(tabIds) {
  const until = Date.now() + GROUP_CHANGE_SETTLE_MS;
  for (const id of tabIds) {
    expectedGroupChanges.set(id, until);
  }
}

function groupChangeExpected(tabId) {
  const until = expectedGroupChanges.get(tabId);
  if (until === undefined) {
    return false;
  }
  if (Date.now() > until) {
    expectedGroupChanges.delete(tabId);
    return false;
  }
  return true;
}

// When each recent tab was created, and which tabs are moving between windows. Chrome puts a tab
// opened from a grouped tab straight into that group, so a tab that turns up in an AI group moments
// after it was created was put there by Chrome, not by the user; and a tab dragged to another window
// leaves its group because groups are per window, not because the user took it back.
const tabCreatedAt = new Map();
const tabsMovingWindows = new Map();
const AUTO_GROUP_WINDOW_MS = 3000;

function createdRecently(tabId) {
  const at = tabCreatedAt.get(tabId);
  return at !== undefined && Date.now() - at < AUTO_GROUP_WINDOW_MS;
}

function movingWindows(tabId) {
  const at = tabsMovingWindows.get(tabId);
  return at !== undefined && Date.now() - at < AUTO_GROUP_WINDOW_MS;
}

// Markings run one at a time. Two in quick succession -- a tab the session's page opened while
// the previous one's group was still being created -- would otherwise both find no group and
// create one each, leaving the first on the user's tab strip with nothing tracking it.
let markingQueue = Promise.resolve();

// How long a reply waits for the queued markings to land. Grouping and labelling a tab are a few
// Chrome calls that take milliseconds; the bound only keeps a call Chrome never answers from
// holding a reply.
const GROUPS_SETTLE_MS = 2000;

// Resolves once every marking queued so far has run, or after GROUPS_SETTLE_MS. A reply that
// reports or lists tabs waits for it: holding a tab queues its grouping, and without the wait
// browser_new_tab could reply, and an immediate browser_tabs list the tab, before Chrome had put it
// in its agent's group or named the group -- on a page that loads fast, as a local one does.
async function groupsSettled() {
  let timer = null;
  const bound = new Promise((resolve) => {
    timer = setTimeout(resolve, GROUPS_SETTLE_MS);
  });
  try {
    await Promise.race([markingQueue, bound]);
  } finally {
    clearTimeout(timer);
  }
}

function queueGroupSync(session) {
  if (session.groupSyncQueued) {
    return markingQueue;
  }
  session.groupSyncQueued = true;
  markingQueue = markingQueue.then(async () => {
    session.groupSyncQueued = false;
    await syncSessionGroups(session).catch((e) => {
      console.warn("[ChromeControlMCP] could not mark the session's tabs:", e);
    });
  });
  return markingQueue;
}

// The live or parked session whose group this is, and the agent it is for, or null.
function groupOwner(groupId) {
  if (typeof groupId !== "number" || groupId < 0) {
    return null;
  }
  for (const session of [...sessions, ...pendingLeases.values()]) {
    for (const [key, id] of session.groups) {
      if (id === groupId) {
        return { session, agent: key.slice(key.indexOf("|") + 1) };
      }
    }
  }
  return null;
}

function sessionOwningGroup(groupId) {
  const owner = groupOwner(groupId);
  return owner ? owner.session : null;
}

// Put every tab the session holds into its group in that tab's window, and give each group the
// session's title and colour. Idempotent: run it after anything that changes what the session
// holds, and it converges on the right picture.
async function syncSessionGroups(session) {
  if (!chrome.tabGroups || session.ended) {
    return; // grouping unavailable, or nothing left to mark: the page frame and badge still show
  }
  const byGroup = new Map();
  for (const [id, state] of [...session.tabs]) {
    const tab = await chrome.tabs.get(id).catch(() => null);
    if (!tab || tab.pinned) {
      continue; // closing (onRemoved drops it), or pinned -- Chrome cannot group a pinned tab
    }
    const key = groupKey(tab.windowId, state.agent);
    const ours = session.groups.get(key);
    const grouped = typeof tab.groupId === "number" && tab.groupId >= 0;
    if (grouped && tab.groupId !== ours) {
      const owner = groupOwner(tab.groupId);
      const group = owner
        ? null
        : await chrome.tabGroups.get(tab.groupId).catch(() => null);
      // A group of the user's own: leave their arrangement alone. This session's group for
      // another agent (the tab was renamed to this one), or a group this extension left behind
      // with nobody tracking it, is not the user's -- the tab moves to the right group.
      const ownGroup = owner !== null && owner.session === session;
      const orphan =
        owner === null && group !== null && isControlGroupTitle(group.title);
      if (!ownGroup && !orphan) {
        continue;
      }
    }
    if (!byGroup.has(key)) {
      byGroup.set(key, {
        windowId: tab.windowId,
        agent: state.agent,
        tabs: [],
      });
    }
    byGroup.get(key).tabs.push(tab);
  }
  for (const [key, { windowId, agent, tabs }] of byGroup) {
    let groupId = session.groups.get(key);
    if (groupId !== undefined) {
      const group = await chrome.tabGroups.get(groupId).catch(() => null);
      if (!group || group.windowId !== windowId) {
        session.groups.delete(key); // emptied and removed by Chrome, or moved away
        groupId = undefined;
      }
    }
    const loose = tabs.filter((tab) => tab.groupId !== groupId);
    const created = groupId === undefined;
    if (loose.length > 0) {
      const ids = loose.map((tab) => tab.id);
      expectGroupChange(ids);
      // In the tabs' OWN window: a group created without one lands in "the current window", which
      // MOVES the tab there -- and a window whose only tab left closes with it.
      const made = await chrome.tabs
        .group(
          created
            ? { tabIds: ids, createProperties: { windowId } }
            : { tabIds: ids, groupId },
        )
        .catch((e) => {
          console.warn("[ChromeControlMCP] could not group a held tab:", e);
          return null;
        });
      if (typeof made !== "number") {
        continue;
      }
      // Refresh the settle window after Chrome finishes the grouping call so slow tab-strip
      // updates cannot outlive the window and look like a user ungroup.
      expectGroupChange(ids);
      groupId = made;
      session.groups.set(key, groupId);
      session.lastTabListing = null; // grouping moves tabs together: every index after is unproven
    }
    for (const tab of tabs) {
      const heldState = session.tabs.get(tab.id);
      if (heldState) {
        heldState.groupedIn = groupId;
      }
    }
    const update = {
      title: groupTitle(session, agent),
      color: session.idle ? "grey" : agentColor(session, agent),
    };
    if (created) {
      update.collapsed = false; // a collapsed group would hide the tab; after that it is the user's call
    }
    await chrome.tabGroups.update(groupId, update).catch((e) => {
      console.warn(
        "[ChromeControlMCP] could not label the session's group:",
        e,
      );
    });
  }
  // A group the session holds nothing in any more: Chrome removes an emptied group itself, so only
  // the bookkeeping goes.
  for (const key of [...session.groups.keys()]) {
    if (!byGroup.has(key)) {
      session.groups.delete(key);
    }
  }
  persistLeases();
}

// Take these tabs out of the session's groups, leaving them where they are in the tab strip. Only
// tabs actually in one of the session's groups are touched: a tab in the user's own group stays.
async function ungroupFromSession(session, tabIds) {
  const ours = new Set(session.groups.values());
  const ids = [];
  for (const id of tabIds) {
    const tab = await chrome.tabs.get(id).catch(() => null);
    if (tab && ours.has(tab.groupId)) {
      ids.push(id);
    }
  }
  if (ids.length > 0) {
    expectGroupChange(ids);
    await chrome.tabs.ungroup(ids).catch(() => {});
    session.lastTabListing = null;
  }
}

// Start holding a tab, or note that a held one was used. Returns the session's record of it.
// @p agent, when given, is the agent the tab is for, which decides its group; a held tab given a
// new agent name moves to that agent's group.
function holdTab(session, tab, origin, agent) {
  if (session.ended) {
    // Its command outlived it (endSession): the tab stays the user's, unmarked.
    throw new Error("This session has ended.");
  }
  let state = session.tabs.get(tab.id);
  if (state && typeof agent === "string" && agent !== state.agent) {
    state.agent = agent;
    const targetGroup = session.groups.get(groupKey(tab.windowId, agent));
    state.groupedIn =
      typeof tab.groupId === "number" &&
      targetGroup !== undefined &&
      tab.groupId === targetGroup
        ? targetGroup
        : null;
    void refreshControlPresence(tab.id, true); // its frame takes the new group's colour
  }
  if (!state) {
    state = makeTabState(tab.id, origin);
    state.agent = typeof agent === "string" ? agent : "";
    session.tabs.set(tab.id, state);
    session.goneTabIds.delete(tab.id);
    // Every held tab is marked, not only the one a command is acting on: attaching is what draws
    // the frame and badge, so a tab the session holds but has not touched yet is marked too.
    attachInBackground(session, tab.id);
  }
  state.lastUsedAt = Date.now();
  if (session.sessionWindowId === null && typeof tab.windowId === "number") {
    session.sessionWindowId = tab.windowId;
  }
  queueGroupSync(session);
  persistLeases();
  return state;
}

// Make a tab the one the session's commands act on when they name none.
function setCurrentTab(session, tab, agent) {
  const held = session.tabs.get(tab.id);
  holdTab(session, tab, held ? held.origin : "adopted", agent);
  session.currentTabId = tab.id;
  session.sessionWindowId = tab.windowId;
}

function attachInBackground(session, tabId) {
  if (session.idle || !session.port) {
    return;
  }
  ensureAttached(session, tabId).catch(() => {
    // A page the debugger may not attach to (chrome://, the Web Store) is still held and still
    // grouped; it is simply not drawn on.
  });
}

// Stop holding one tab. @p closed says the tab is gone, so nothing is sent to it. The server is
// told on the next reply, so it drops the refs it bound to this tab.
async function dropTab(session, tabId, { closed = false } = {}) {
  const state = session.tabs.get(tabId);
  if (!state) {
    return;
  }
  session.tabs.delete(tabId);
  session.goneTabIds.add(tabId);
  session.lastTabListing = null;
  await detachTab(session, state, { closed });
  persistLeases();
}

// End control of one tab: retire everything known about its page, take the drawing off it, and
// detach the debugger. The tab itself is left exactly where it is.
async function detachTab(session, state, { closed = false } = {}) {
  const wasAttached = state.attached;
  const hadFetch = state.fetchEnabled;
  const heldToRelease =
    state.heldKeys && state.heldKeys.size > 0
      ? [...state.heldKeys.values()]
      : [];
  // Cleared BEFORE the detach, so the onDetach listener this detach fires does not find the tab
  // still attached and release it a second time.
  state.attached = false;
  releaseTabState(session, state);
  if (closed) {
    setTabControlBadge(state.id, false);
    return;
  }
  // The page's own clipboard functions go back before the debugger does: the next document gets no
  // stand-in once the attachment ends, but the live one keeps it until it is taken off.
  await restorePageClipboard(state.id, { attached: wasAttached });
  if (wasAttached) {
    await Promise.all([
      ...heldToRelease.map((held) =>
        sendCdp(
          state.id,
          "Input.dispatchKeyEvent",
          Object.assign(
            { type: "keyUp" },
            keyEventBase(held.def, held.modifiers),
          ),
        ).catch(() => {}),
      ),
      sendCdp(state.id, "Runtime.evaluate", {
        expression: filePickerRestoreScript(),
      }).catch(() => {}),
      hadFetch
        ? sendCdp(state.id, "Fetch.disable").catch(() => {})
        : Promise.resolve(),
      removeControlPresence(state.id),
    ]);
    await chrome.debugger.detach({ tabId: state.id }).catch(() => {
      // Already gone (tab closed / user detached); nothing to do.
    });
  } else {
    await removeControlPresenceWithoutDebugger(state.id);
  }
}

// The tab the session used most recently that is still open, or null.
async function mostRecentHeldTab(session) {
  const states = [...session.tabs.values()].sort(
    (a, b) => b.lastUsedAt - a.lastUsedAt,
  );
  for (const state of states) {
    const tab = await chrome.tabs.get(state.id).catch(() => null);
    if (tab) {
      return tab;
    }
    await dropTab(session, state.id, { closed: true });
  }
  return null;
}

// The tab a command acts on when it names none.
//
// The first command adopts the active tab of the last focused window -- the page the user was
// looking at when they handed over -- and every later command stays on the session's tab whatever
// the user does next: they may switch to another tab or window and go on working, and the session
// keeps driving its own tab in the background over the debugger protocol, never bringing it forward.
//
// If that tab closes or the user takes it back, the session moves to another tab it holds. With
// none left it does NOT fall back to some other tab: every neighbour is a tab the user may be
// using -- Chrome activates one of them on close -- and taking it over would be exactly the
// interference this worker must never commit. It says so until it is given one.
async function activeTab(session) {
  if (session.currentTabId !== null && session.tabs.has(session.currentTabId)) {
    const current = await chrome.tabs
      .get(session.currentTabId)
      .catch(() => null);
    if (current) {
      session.sessionWindowId = current.windowId; // the user may have dragged it to another window
      return current;
    }
    await dropTab(session, session.currentTabId, { closed: true });
  }
  const fallback = await mostRecentHeldTab(session);
  if (fallback) {
    setCurrentTab(session, fallback);
    return fallback;
  }
  if (session.currentTabId !== null) {
    throw new Error(
      "The session's tab has closed or been taken back by the user, and it holds no other. Open " +
        "a new one with browser_new_tab, choose one with browser_select_tab, or -- if its window " +
        "has closed as well, which leaves those two nothing to resolve against -- take a window " +
        "with browser_window new or focus. The session never takes over a tab it was not given.",
    );
  }
  const tabs = await chrome.tabs.query({
    active: true,
    lastFocusedWindow: true,
  });
  if (!tabs || !tabs.length) {
    throw new Error("No active tab.");
  }
  // Adopting the user's active tab is the one place a session takes a tab it
  // was not given, so it is also where it could take one another session is
  // already driving.
  requireUnleasedTab(session, tabs[0]);
  setCurrentTab(session, tabs[0]);
  return tabs[0];
}

// Follow chrome.tabs.onReplaced forwarding when Chrome swapped a held tab's id (e.g. prerender or
// redirect swap) after the caller was handed the original tab_id.
function resolveHeldTabId(session, tabId) {
  if (!session || session.tabs.has(tabId) || !session.replacedTabIds) {
    return tabId;
  }
  let current = tabId;
  const seen = new Set([current]);
  while (session.replacedTabIds.has(current)) {
    const next = session.replacedTabIds.get(current);
    if (seen.has(next)) {
      break;
    }
    seen.add(next);
    current = next;
    if (session.tabs.has(current)) {
      return current;
    }
  }
  return tabId;
}

// A tab this session holds, by id, as the browser has it now. A tab another session of this host
// holds is refused naming that session; one nobody holds is refused saying how to take it -- and
// so is one the other host holds, word for word as an id that names no tab at all, so that an id
// cannot be probed for whether the other application is using it.
async function heldTab(session, tabId) {
  const resolvedId = resolveHeldTabId(session, tabId);
  if (!session.tabs.has(resolvedId)) {
    if (!heldByOtherHost(session, tabId)) {
      requireUnleasedTab(session, { id: tabId });
    }
    throw new Error(
      "Tab " +
        tabId +
        " is not one of this session's tabs. Open one with browser_new_tab, or take this one " +
        "with browser_select_tab.",
    );
  }
  const tab = await chrome.tabs.get(resolvedId).catch(() => null);
  if (!tab) {
    await dropTab(session, resolvedId, { closed: true });
    throw new Error("Tab " + tabId + " has closed.");
  }
  return tab;
}

// The tab a tab-scoped command acts on: the one it names, or the session's current tab. Naming
// a tab does not make it current -- an agent addressing its own tab must not move another agent
// that relies on the current one.
async function commandTabId(session, args) {
  const named = args ? args.tab_id : undefined;
  let tab;
  if (named !== undefined && named !== null) {
    if (!Number.isInteger(named) || named <= 0) {
      throw new Error("tab_id must be a positive integer.");
    }
    tab = await heldTab(session, named);
  } else {
    tab = await activeTab(session);
  }
  session.actedTabId = tab.id;
  const state = session.tabs.get(tab.id);
  if (state) {
    state.lastUsedAt = Date.now();
  }
  return tab.id;
}

// The window the session works in: where tab listings, tab indices, and new tabs resolve. It
// outlives the session's tab: after that tab closes, a listing or a new tab still belongs in the
// window the session was working in.
async function sessionWindow(session) {
  if (session.currentTabId !== null && session.tabs.has(session.currentTabId)) {
    const current = await chrome.tabs
      .get(session.currentTabId)
      .catch(() => null);
    if (current) {
      session.sessionWindowId = current.windowId;
      return current.windowId;
    }
  }
  if (session.sessionWindowId !== null) {
    const win = await chrome.windows
      .get(session.sessionWindowId)
      .catch(() => null);
    if (win) {
      return win.id;
    }
  }
  // A window id is all any caller wants here: which window to list, to resolve
  // an index against, or to open a tab in. Going through activeTab() would
  // ADOPT the user's active tab as this session's, and refuse when another
  // session is already driving it -- so a second session could neither list
  // tabs nor open one of its own while the first held the tab in front, and
  // the refusal advised opening a new tab, which failed the same way. Reading
  // the window costs no tab and takes nothing from anyone.
  const front = await chrome.tabs.query({
    active: true,
    lastFocusedWindow: true,
  });
  if (front && front.length) {
    const winId = front[0].windowId;
    if (
      !heldByOtherHost(session, front[0].id) ||
      (await visibleTabs(session, winId).catch(() => [])).length > 0
    ) {
      return winId;
    }
    const allWins = await chrome.windows
      .getAll({ populate: true })
      .catch(() => []);
    for (const win of Array.isArray(allWins) ? allWins : []) {
      const tabs = Array.isArray(win.tabs) ? win.tabs : [];
      if (tabs.some((tab) => !heldByOtherHost(session, tab.id))) {
        return win.id;
      }
    }
  }
  const lastFocused = await chrome.windows.getLastFocused().catch(() => null);
  if (lastFocused && typeof lastFocused.id === "number") {
    return lastFocused.id;
  }
  throw new Error("No active tab.");
}

// -- Telling the agent's tabs from the user's ---------------------------------

// Whether a new tab opened from one of @p session's pages is that session's doing.
//
// Chrome gives a tab an opener for more than the page opening it: Ctrl+T and the new-tab button
// name the tab the user was looking at, and a middle-clicked link names the page it was in. So the
// opener alone says nothing about WHO opened it, and following it is how the user's own new tab
// used to be pulled into the AI group with the session moved onto it. The session claims a tab
// only while one of its own commands that can open one is running (or just finished), and never
// the browser's new-tab page, which no page's click can open.
function openedBySession(session, tab) {
  if (Date.now() > session.openerUntil) {
    return false;
  }
  const url = String(tab.pendingUrl || tab.url || "");
  return !/^(chrome|chrome-search|edge):\/\/(newtab|new-tab-page)/i.test(url);
}

// Which tab each window showed before the one it shows now. A page the agent drives in the
// background can still open a FOREGROUND tab -- a target=_blank link opens in front -- and that
// would change what the user is looking at; this is what lets the worker put it back.
const activeByWindow = new Map();

// What every window shows as this worker starts: a window nobody has switched tabs in since would
// otherwise have nothing on record to put back.
async function seedActiveTabs() {
  const fronts = await chrome.tabs.query({ active: true }).catch(() => []);
  for (const front of Array.isArray(fronts) ? fronts : []) {
    if (
      typeof front.windowId === "number" &&
      !activeByWindow.has(front.windowId)
    ) {
      activeByWindow.set(front.windowId, { current: front.id, previous: null });
    }
  }
}
void seedActiveTabs();

chrome.tabs.onActivated.addListener((info) => {
  if (!info || typeof info.windowId !== "number") {
    return;
  }
  const seen = activeByWindow.get(info.windowId);
  activeByWindow.set(info.windowId, {
    current: info.tabId,
    previous: seen ? seen.current : null,
  });
});

if (chrome.windows && chrome.windows.onRemoved) {
  chrome.windows.onRemoved.addListener((windowId) => {
    activeByWindow.delete(windowId);
  });
}

// How long a page's request to open a window, and a new tab nobody has claimed, wait to be matched
// to each other. Chrome reports them on two unconnected channels and in either order.
const POPUP_MATCH_MS = 5000;

// Tabs created recently that no session claimed, so a Page.windowOpen arriving after the tab can
// still claim it.
const unclaimedTabs = [];

function pruneByAge(list, now) {
  while (list.length > 0 && now - list[0].at > POPUP_MATCH_MS) {
    list.shift();
  }
}

// The browser's own record of which tab a link or script opened a tab from. It names the source
// for every kind of opening -- a no-opener target=_blank link included -- so it is the first way a
// popup is matched to the session whose page opened it; Page.windowOpen above is the fallback for
// a browser without it.
//
// Where it exists it is also the only opener believed. A tab's openerTabId is not the page that
// opened it: for a link opened from a tab in the background, Chrome names the window's ACTIVE tab.
// Measured on the Linux runner: the user had one agent's tab in front, a second agent's click in
// its own background tab opened a popup, and the popup -- its openerTabId the tab in front -- was
// taken by the first agent, whose own click had finished a second before.
const NAVIGATION_TARGETS_REPORTED = Boolean(
  chrome.webNavigation &&
  chrome.webNavigation.onCreatedNavigationTarget &&
  typeof chrome.webNavigation.onCreatedNavigationTarget.addListener ===
    "function",
);
if (NAVIGATION_TARGETS_REPORTED) {
  chrome.webNavigation.onCreatedNavigationTarget.addListener((details) => {
    const opener = holderOf(details && details.sourceTabId);
    if (!opener || !opener.session.port) {
      return;
    }
    void (async () => {
      const tab = await chrome.tabs.get(details.tabId).catch(() => null);
      if (!tab || holderOf(tab.id) || !openedBySession(opener.session, tab)) {
        return;
      }
      const index = unclaimedTabs.findIndex((entry) => entry.tab.id === tab.id);
      if (index >= 0) {
        unclaimedTabs.splice(index, 1);
      }
      claimPopup(opener.session, opener.tab, tab);
    })();
  });
}

// Where the session's own action led: it holds the tab, as one it opened, in the group of the
// agent whose page opened it, and a foreground one (a target=_blank link) becomes its current tab,
// as the page that click navigated to. Chrome put that tab in front of the user, though, and the
// assistant never changes which tab the user is looking at -- so the tab they had is put back.
function claimPopup(session, openerState, tab) {
  if (session.tabs.has(tab.id)) {
    return;
  }
  const state = holdTab(
    session,
    tab,
    "opened",
    openerState ? openerState.agent : undefined,
  );
  state.openedFrom = openerState ? openerState.id : null;
  persistLeases();
  if (tab.active) {
    setCurrentTab(session, tab);
  }
  // Whether Chrome brings it to the front is not settled yet when it is claimed: the browser can
  // report the new tab before activating it (measured on a real profile). So every claimed popup is
  // watched for a moment, not only one already in front.
  void restoreUserForeground(tab, session);
  session.openedDuringCommand.push({
    tab_id: tab.id,
    url: String(tab.pendingUrl || tab.url || ""),
  });
}

// Popups put back behind the user's tab, by popup tab id: {previous, until}. Chrome activates a new
// foreground tab on its own schedule -- before or after the worker claims it -- so the user's tab is
// put back at once if the popup is already in front, and again if the popup takes the front within
// a moment of being claimed.
const foregroundRestores = new Map();
const FOREGROUND_RESTORE_MS = 1500;

async function putUserTabBack(popupId, previous) {
  const popup = await chrome.tabs.get(popupId).catch(() => null);
  const users = await chrome.tabs.get(previous).catch(() => null);
  if (popup && users && popup.active && users.windowId === popup.windowId) {
    await chrome.tabs.update(previous, { active: true }).catch(() => {});
  }
}

async function restoreUserForeground(tab, session) {
  const seen = activeByWindow.get(tab.windowId);
  let previous =
    seen && seen.current === tab.id ? seen.previous : seen && seen.current;
  if (typeof previous !== "number") {
    // Nothing switched tabs in this window since the worker started, so ask the browser which tab
    // is in front -- while the popup is not yet, that is the user's.
    const [front] = await chrome.tabs
      .query({ active: true, windowId: tab.windowId })
      .catch(() => []);
    previous = front && front.id !== tab.id ? front.id : null;
  }
  if (typeof previous !== "number" || previous === tab.id) {
    return; // a new window, or nothing known to go back to
  }
  const now = await chrome.tabs.get(tab.id).catch(() => null);
  if (now && now.active) {
    followPopup(session, now);
    await putUserTabBack(tab.id, previous); // Chrome has already put it in front
    return;
  }
  // Not in front yet: catch it when Chrome does put it there, and only for a moment -- a user who
  // clicks the popup themselves later is choosing to look at it.
  const nowMs = Date.now();
  for (const [id, entry] of foregroundRestores) {
    if (nowMs > entry.until) {
      foregroundRestores.delete(id);
    }
  }
  foregroundRestores.set(tab.id, {
    previous,
    session,
    until: nowMs + FOREGROUND_RESTORE_MS,
  });
}

// A popup opened in front is where the agent's click led, so the session moves to it -- as it
// always has -- even though the user's own tab is put back in front of their eyes.
function followPopup(session, tab) {
  if (session && session.tabs.has(tab.id) && session.currentTabId !== tab.id) {
    setCurrentTab(session, tab);
  }
}

chrome.tabs.onActivated.addListener((info) => {
  const pending = info ? foregroundRestores.get(info.tabId) : null;
  if (!pending) {
    return;
  }
  foregroundRestores.delete(info.tabId);
  if (Date.now() <= pending.until) {
    void chrome.tabs
      .get(info.tabId)
      .then((tab) => followPopup(pending.session, tab))
      .catch(() => {});
    void putUserTabBack(info.tabId, pending.previous);
  }
});

// A page the session is driving asked to open a window (CDP Page.windowOpen): a target=_blank link,
// window.open, a form with a target. Chrome does not always name the opener on the new tab --
// a link that opens without an opener (the default for target=_blank) arrives with none -- so the
// request is remembered and matched to the tab by address, whichever of the two arrives first.
function noteWindowOpen(session, tab, url) {
  const now = Date.now();
  pruneByAge(unclaimedTabs, now);
  const requested = String(url || "");
  const index = unclaimedTabs.findIndex(
    (entry) =>
      !holderOf(entry.tab.id) &&
      popupUrlsMatch(requested, entry.tab) &&
      openedBySession(session, entry.tab),
  );
  if (index >= 0) {
    const [entry] = unclaimedTabs.splice(index, 1);
    claimPopup(session, tab, entry.tab);
    return;
  }
  session.windowOpens = (session.windowOpens || []).filter(
    (entry) => now - entry.at <= POPUP_MATCH_MS,
  );
  session.windowOpens.push({ url: requested, at: now, opener: tab });
}

chrome.tabs.onCreated.addListener((tab) => {
  if (typeof tab.id !== "number") {
    return;
  }
  const now = Date.now();
  tabCreatedAt.set(tab.id, now);
  // Only without the browser's record of the source: openerTabId can name the tab in front rather
  // than the page that opened this one (see NAVIGATION_TARGETS_REPORTED).
  const opener = NAVIGATION_TARGETS_REPORTED ? null : holderOf(tab.openerTabId);
  if (opener && opener.session.port && openedBySession(opener.session, tab)) {
    claimPopup(opener.session, opener.tab, tab);
    return;
  }
  // No opener Chrome would name: match it to a window a session's page asked to open.
  for (const session of sessions) {
    if (!session.port || !openedBySession(session, tab)) {
      continue;
    }
    const opens = (session.windowOpens || []).filter(
      (entry) => now - entry.at <= POPUP_MATCH_MS,
    );
    const index = opens.findIndex((entry) => popupUrlsMatch(entry.url, tab));
    if (index >= 0) {
      const [entry] = opens.splice(index, 1);
      session.windowOpens = opens;
      claimPopup(session, entry.opener, tab);
      return;
    }
  }
  // The user's, as far as anything here knows. Chrome may already have put it in the AI group of
  // the tab it was opened from; and a page's open request may yet arrive to claim it.
  pruneByAge(unclaimedTabs, now);
  unclaimedTabs.push({ tab, at: now });
  void expelFromControlGroup(tab.id, tab.groupId);
});

// Take a tab nobody holds out of a session's group it was put into without the user asking.
function expelFromControlGroup(tabId, groupId) {
  markingQueue = markingQueue.then(async () => {
    if (holderOf(tabId) || !sessionOwningGroup(groupId)) {
      return;
    }
    expectGroupChange([tabId]);
    await chrome.tabs.ungroup([tabId]).catch(() => {});
  });
  return markingQueue;
}

// A tab changing group is how the user hands a tab to the assistant or takes one back:
//   - a tab the session holds dragged OUT of its group is the user's again: the session lets go of
//     it (never closing it) and stops drawing on it;
//   - a tab nobody holds dragged INTO a session's group is the user handing it over: the session
//     holds it as a borrowed tab, handed back -- never closed -- when the session is done;
//   - a tab Chrome put into the group on its own, moments after it was created from a grouped
//     tab, is neither, and is taken back out.
// Our own grouping calls, and a tab leaving its group because it was dragged to another window,
// are none of these.
async function onTabGroupChanged(tabId, groupId) {
  if (groupChangeExpected(tabId)) {
    return;
  }
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) {
    return;
  }
  const held = holderOf(tabId);
  if (held) {
    const session = held.session;
    const ours = session.groups.get(groupKey(tab.windowId, held.tab.agent));
    const liveGroupId = typeof tab.groupId === "number" ? tab.groupId : groupId;
    // Only treat leaving the group as "the user dragged it back" when the tab had actually been
    // placed in our group and is now outside it. Stale groupId:-1 events arriving before initial
    // grouping finishes (or after the tab already settled into ours) must never evict a held tab.
    if (
      liveGroupId === ours ||
      movingWindows(tabId) ||
      ours === undefined ||
      held.tab.groupedIn !== ours
    ) {
      queueGroupSync(session);
      return;
    }
    const moved = groupOwner(liveGroupId);
    if (moved && moved.session === session) {
      // Dragged into another of this session's agent groups: it is that agent's tab now.
      holdTab(session, tab, held.tab.origin, moved.agent);
      return;
    }
    // Out of the AI group -- into no group, or into one of the user's: the user has taken it back.
    // The session lets go of it without closing it. A command that names no tab then moves to
    // another tab the session holds, or says it has none; it never follows this one back.
    await dropTab(session, tabId);
    return;
  }
  const owner = groupOwner(groupId);
  if (!owner) {
    return;
  }
  if (createdRecently(tabId) || !owner.session.port) {
    await expelFromControlGroup(tabId, groupId);
    return;
  }
  holdTab(owner.session, tab, "adopted", owner.agent);
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo && typeof changeInfo.groupId === "number") {
    void onTabGroupChanged(tabId, changeInfo.groupId);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabCreatedAt.delete(tabId);
  tabsMovingWindows.delete(tabId);
  expectedGroupChanges.delete(tabId);
  foregroundRestores.delete(tabId);
  const held = holderOf(tabId);
  if (held) {
    void dropTab(held.session, tabId, { closed: true });
  }
});

// Chrome swaps a tab's contents for a prerendered or restored one under a NEW id. The tab the user
// sees is the same one, so the session keeps holding it -- under its new id, and detached, since the
// debugger was attached to the page that was swapped out.
chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
  tabCreatedAt.delete(removedTabId);
  tabsMovingWindows.delete(removedTabId);
  expectedGroupChanges.delete(removedTabId);
  foregroundRestores.delete(removedTabId);
  const held = holderOf(removedTabId);
  if (!held) {
    return;
  }
  const { session, tab: state } = held;
  session.tabs.delete(removedTabId);
  session.goneTabIds.add(removedTabId);
  if (!session.replacedTabIds) {
    session.replacedTabIds = new Map();
  }
  session.replacedTabIds.set(removedTabId, addedTabId);
  state.attached = false;
  state.groupedIn = null;
  releaseTabState(session, state);
  state.id = addedTabId;
  session.tabs.set(addedTabId, state);
  for (const other of session.tabs.values()) {
    if (other.openedFrom === removedTabId) {
      other.openedFrom = addedTabId;
    }
  }
  if (session.currentTabId === removedTabId) {
    session.currentTabId = addedTabId;
  }
  if (session.actedTabId === removedTabId) {
    session.actedTabId = addedTabId;
  }
  attachInBackground(session, addedTabId);
  queueGroupSync(session);
  persistLeases();
});

chrome.tabs.onDetached.addListener((tabId) => {
  tabsMovingWindows.set(tabId, Date.now());
  const held = holderOf(tabId);
  if (held) {
    held.tab.groupedIn = null;
  }
});

chrome.tabs.onAttached.addListener((tabId, attachInfo) => {
  tabsMovingWindows.set(tabId, Date.now());
  const held = holderOf(tabId);
  if (!held) {
    return;
  }
  if (held.session.currentTabId === tabId && attachInfo) {
    held.session.sessionWindowId = attachInfo.newWindowId;
  }
  // Groups are per window: the tab joins the session's group in the window it landed in.
  queueGroupSync(held.session);
});

// -- When a session lets go -------------------------------------------------------

// Whether the user is looking at this tab right now: the active tab of the focused normal Chrome
// window. That tab is never closed out from under them, even one the session opened. A popup window
// (type "popup", e.g. an OAuth popup) only has one tab and Chrome auto-focuses it on open, so it
// is not treated as a normal tab the user switched to.
async function userIsLookingAt(tabId) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || !tab.active) {
    return false;
  }
  const win = await chrome.windows.getLastFocused().catch(() => null);
  if (!win || !win.focused || win.id !== tab.windowId) {
    return false;
  }
  return win.type !== "popup";
}

// Let go of @p states: close the tabs the session opened (when @p closeOpened), hand back the
// rest. Handing back means the tab leaves the AI group and loses the frame and badge, and is left
// open exactly where it is. Two tabs are never closed whatever the session opened: a normal tab
// the user is looking at, and the browser's last tab -- Chrome would quit with it. Click-spawned
// popups (openedFrom) and popup windows always close unless keep_open is passed (or last tab).
async function releaseTabs(session, states, { closeOpened }) {
  let toClose = [];
  if (closeOpened) {
    for (const state of states) {
      if (
        state.origin === "opened" &&
        (state.openedFrom !== null || !(await userIsLookingAt(state.id)))
      ) {
        toClose.push(state.id);
      }
    }
    const everyTab = await chrome.tabs.query({}).catch(() => []);
    if (everyTab.length > 0) {
      const openIds = new Set(everyTab.map((tab) => tab.id));
      toClose = toClose.filter((id) => openIds.has(id));
      if (toClose.length > 0 && toClose.length >= everyTab.length) {
        toClose.pop();
      }
    }
  }
  const closing = new Set(toClose);
  const releasedIds = new Set(states.map((s) => s.id));
  const releasedCurrent =
    session.currentTabId !== null && releasedIds.has(session.currentTabId)
      ? states.find((s) => s.id === session.currentTabId) || null
      : null;
  const result = { closed: [], handed_back: [], kept_open: [] };
  const leaving = [];
  for (const state of states) {
    session.tabs.delete(state.id);
    session.goneTabIds.add(state.id);
    await detachTab(session, state, { closed: closing.has(state.id) });
    if (closing.has(state.id)) {
      result.closed.push(state.id);
      continue;
    }
    leaving.push(state.id);
    (state.origin === "opened" ? result.kept_open : result.handed_back).push(
      state.id,
    );
  }
  if (session.replacedTabIds && session.replacedTabIds.size > 0) {
    for (const [oldId, newId] of [...session.replacedTabIds]) {
      if (releasedIds.has(oldId) || releasedIds.has(newId)) {
        session.replacedTabIds.delete(oldId);
      }
    }
  }
  await ungroupFromSession(session, leaving);
  if (toClose.length > 0) {
    const stuck = await closeTabs(toClose);
    if (stuck.length > 0) {
      // Still open after every attempt: handed back like a borrowed tab -- out of the AI group, with
      // nothing marking it -- and reported as open, never as closed.
      await ungroupFromSession(session, stuck);
      result.closed = result.closed.filter((id) => !stuck.includes(id));
      result.kept_open.push(...stuck);
      result.not_closed = stuck;
    }
  }
  if (session.tabs.size === 0) {
    session.groups.clear();
    session.colors.clear();
  } else {
    const activeAgents = new Set();
    for (const state of session.tabs.values()) {
      activeAgents.add(state.agent || "");
    }
    for (const agent of [...session.colors.keys()]) {
      if (!activeAgents.has(agent)) {
        session.colors.delete(agent);
      }
    }
    // If releasing a popup (or other current tab) left sibling/opener tabs held, restore current
    // targeting to its still-held opener (or most recent held tab) so follow-up calls and new tabs
    // do not stay pointed at a closed or released popup window.
    if (releasedCurrent) {
      const opener =
        releasedCurrent.openedFrom !== null &&
        session.tabs.has(releasedCurrent.openedFrom)
          ? session.tabs.get(releasedCurrent.openedFrom)
          : null;
      const nextState =
        opener ||
        [...session.tabs.values()].sort(
          (a, b) => b.lastUsedAt - a.lastUsedAt,
        )[0];
      if (nextState) {
        session.currentTabId = nextState.id;
        const nextTab = await chrome.tabs.get(nextState.id).catch(() => null);
        if (nextTab && typeof nextTab.windowId === "number") {
          session.sessionWindowId = nextTab.windowId;
        }
      }
    }
  }
  // An agent that let go of its last tab let go of its clipboard with it.
  forgetReleasedClipboards(session);
  session.lastTabListing = null;
  persistLeases();
  return result;
}

// Let go of everything: the session's work is over (its server went away, the agent released all
// of it, or the user paused the bridge). Afterwards nothing in the browser is marked as its own.
async function standDown(session, { closeOpened }) {
  const result = await releaseTabs(session, [...session.tabs.values()], {
    closeOpened,
  });
  session.currentTabId = null;
  bumpCommandGeneration(session);
  if (session.replacedTabIds) {
    session.replacedTabIds.clear();
  }
  clearUploads(session);
  discardRecording(session);
  session.clipboards.clear();
  session.clipboardDuringCommand = null;
  return result;
}

// Expand @p seedIds to include every held tab transitively opened from them (popups spawned by a
// tab's clicks), so releasing a parent tab never strands its popups open in an AI group.
function withOpenedDescendants(session, seedIds) {
  const ids = new Set(seedIds);
  for (let grew = true; grew;) {
    grew = false;
    for (const other of session.tabs.values()) {
      if (
        !ids.has(other.id) &&
        other.openedFrom !== null &&
        ids.has(other.openedFrom)
      ) {
        ids.add(other.id);
        grew = true;
      }
    }
  }
  return [...ids].map((id) => session.tabs.get(id)).filter(Boolean);
}

// What an agent lets go of when it passes tab_id: that tab and every popup transitively opened
// from it -- never its opener, and never sibling tabs that share the same agent name. Pass
// browser_release { agent } to release an entire agent group.
function releaseScope(session, state) {
  return withOpenedDescendants(session, [state.id]);
}

// Close @p tabIds, and report the ones still open afterwards. Chrome refuses a removal while the
// user is dragging a tab ("Tabs cannot be edited right now"), and that refusal used to be logged
// and forgotten: the reply said "closed", and the tab stayed open in an AI group nobody held.
// Each attempt is checked against what is actually still open, and retried a few times.
const CLOSE_RETRY_DELAYS_MS = [250, 750, 1500];

async function closeTabs(tabIds) {
  let remaining = tabIds;
  for (let attempt = 0; ; attempt += 1) {
    await chrome.tabs.remove(remaining).catch((e) => {
      console.warn("[ChromeControlMCP] could not close a released tab:", e);
    });
    const open = [];
    for (const id of remaining) {
      if (await chrome.tabs.get(id).catch(() => null)) {
        open.push(id);
      }
    }
    remaining = open;
    if (remaining.length === 0 || attempt >= CLOSE_RETRY_DELAYS_MS.length) {
      return remaining;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, CLOSE_RETRY_DELAYS_MS[attempt]);
    });
  }
}

// browser_release: the agent saying it is done -- with its tabs (see releaseScope), or with
// everything.
async function handleRelease(session, args) {
  const closeOpened = !(args && args.keep_open === true);
  const named = args ? args.tab_id : undefined;
  const targetAgent =
    args && typeof args.agent === "string" ? args.agent.trim() : "";
  if (named !== undefined && named !== null) {
    if (!Number.isInteger(named) || named <= 0) {
      throw new Error("tab_id must be a positive integer.");
    }
    const resolvedId = resolveHeldTabId(session, named);
    const state = session.tabs.get(resolvedId);
    if (!state) {
      throw new Error(
        "Tab " +
          named +
          " is not one of this session's tabs; nothing was released.",
      );
    }
    const releasedAgent = state.agent || "";
    const result = await releaseTabs(session, releaseScope(session, state), {
      closeOpened,
    });
    if (releasedAgent) {
      let ownRemaining = 0;
      for (const s of session.tabs.values()) {
        if ((s.agent || "") === releasedAgent) {
          ownRemaining += 1;
        }
      }
      const otherRemaining = session.tabs.size - ownRemaining;
      return Object.assign({ ok: true }, result, {
        tabs_still_held: ownRemaining,
        ...(otherRemaining > 0
          ? { other_agents_tabs_held: otherRemaining }
          : {}),
      });
    }
    return Object.assign({ ok: true }, result, {
      tabs_still_held: session.tabs.size,
    });
  }
  if (targetAgent) {
    const seedIds = [...session.tabs.values()]
      .filter((s) => (s.agent || "") === targetAgent)
      .map((s) => s.id);
    const owned = withOpenedDescendants(session, seedIds);
    const result = await releaseTabs(session, owned, { closeOpened });
    const otherRemaining = session.tabs.size;
    return Object.assign({ ok: true }, result, {
      tabs_still_held: 0,
      ...(otherRemaining > 0 ? { other_agents_tabs_held: otherRemaining } : {}),
    });
  }
  const result = await standDown(session, { closeOpened });
  return Object.assign({ ok: true }, result, { tabs_still_held: 0 });
}

// -- Sessions whose port went away ----------------------------------------------

// Sessions whose port went away, by server id, until an offer says whether that server is still
// running: resumed if it is, released if it is not. Their tabs stay held (no other session may
// take them) but are not attached -- nothing could answer a dialog on them in the meantime.
const pendingLeases = new Map();

// How long a parked session waits for an answer before its tabs are released anyway. Only reached
// when no relay can be started at all to ask.
const PARKED_MAX_MS = 10 * 60000;

function parkSession(session) {
  for (const state of session.tabs.values()) {
    void detachTab(session, state);
  }
  if (!session.serverId || session.tabs.size === 0) {
    return;
  }
  session.parkedAt = Date.now();
  pendingLeases.set(session.serverId, session);
  persistLeases();
}

// A port that reached a server some parked session belonged to takes that session's tabs back.
function resumeParkedSession(session) {
  const parked = pendingLeases.get(session.serverId);
  if (!parked || parked === session) {
    return;
  }
  pendingLeases.delete(session.serverId);
  sessions.delete(parked);
  if (parked.reconnectTimer) {
    clearTimeout(parked.reconnectTimer);
    parked.reconnectTimer = null;
  }
  session.tabs = parked.tabs;
  session.groups = parked.groups;
  session.currentTabId = parked.currentTabId;
  session.sessionWindowId = parked.sessionWindowId;
  session.label = parked.label;
  session.colors = parked.colors;
  for (const id of parked.goneTabIds) {
    session.goneTabIds.add(id);
  }
  for (const id of session.tabs.keys()) {
    attachInBackground(session, id);
  }
  queueGroupSync(session);
  persistLeases();
}

// The live servers some relay of @p hub just listed (hub.lastOfferedServers). A parked session of
// that hub whose server is not among them has ended: its tabs are released the way the agent's own
// release would -- the ones it opened are closed, the ones it borrowed are handed back. A relay
// lists only its own host's servers, so it says nothing about the other host's parked sessions.
let legacyGroupsSwept = false;

// Settles once the holdings an earlier worker saved have been read back (loadLeases). Until then
// a group this extension made may look like nobody's, and must not be ungrouped as an orphan.
let leasesLoaded = Promise.resolve();

function noteOfferedServers(hub, live) {
  hub.lastOfferedServers = new Set(live);
  hub.offersSeen = true;
  for (const [serverId, parked] of [...pendingLeases]) {
    if (parked.hub === hub && !hub.lastOfferedServers.has(serverId)) {
      pendingLeases.delete(serverId);
      sessions.delete(parked);
      void standDown(parked, { closeOpened: true }).then(() => {
        parked.ended = true;
      });
    }
  }
  if (!legacyGroupsSwept) {
    legacyGroupsSwept = true;
    void releaseLegacyControlGroups();
  }
}

// Groups this extension left behind with nothing tracking them: from a browser restart (Chrome
// restores groups under new ids), a crashed worker, or a version that did not record them. The
// tabs in them are the user's now; they are ungrouped, never closed.
async function releaseLegacyControlGroups() {
  if (!chrome.tabGroups) {
    return;
  }
  await leasesLoaded;
  const groups = await chrome.tabGroups.query({}).catch(() => []);
  for (const group of Array.isArray(groups) ? groups : []) {
    if (!isControlGroupTitle(group.title) || sessionOwningGroup(group.id)) {
      continue;
    }
    const tabs = await chrome.tabs.query({ groupId: group.id }).catch(() => []);
    const ids = tabs
      .map((tab) => tab.id)
      .filter((id) => typeof id === "number" && !holderOf(id));
    if (ids.length > 0) {
      expectGroupChange(ids);
      await chrome.tabs.ungroup(ids).catch(() => {});
    }
  }
}

// -- Going quiet ------------------------------------------------------------------

// How long a session may go without a command before its tabs are stood down. The tabs stay open,
// held and grouped (the group turns grey and says "idle"); the debugger detaches, which takes
// Chrome's "started debugging this browser" bar away with it, and the frame and badge come off.
// The session's next command puts all of it back.
const IDLE_RELEASE_MS = 10 * 60000;

function sweepIdleSessions() {
  const now = Date.now();
  for (const session of sessions) {
    if (
      !session.port ||
      session.idle ||
      session.tabs.size === 0 ||
      session.recording ||
      now - session.lastCommandAt < IDLE_RELEASE_MS
    ) {
      continue;
    }
    void standDownIdle(session);
  }
  for (const [serverId, parked] of [...pendingLeases]) {
    if (now - parked.parkedAt > PARKED_MAX_MS) {
      pendingLeases.delete(serverId);
      if (parked.reconnectTimer) {
        clearTimeout(parked.reconnectTimer);
        parked.reconnectTimer = null;
      }
      parked.ended = true;
      sessions.delete(parked);
      void standDown(parked, { closeOpened: true });
    }
  }
}

async function standDownIdle(session) {
  session.idle = true;
  for (const state of session.tabs.values()) {
    await detachTab(session, state);
  }
  queueGroupSync(session);
}

function resumeSession(session) {
  session.idle = false;
  for (const id of session.tabs.keys()) {
    attachInBackground(session, id);
  }
  queueGroupSync(session);
}

// -- Remembering holdings across a worker restart ----------------------------------

// Chrome retires and restarts this worker, and an extension reload replaces it. What the sessions
// hold is mirrored into session storage (cleared when the browser exits) so the next worker can
// tell a tab the assistant opened from one the user did -- and close or hand back each correctly --
// rather than leaving AI groups on the tab strip with nobody tracking them.
const LEASES_KEY = "chrome_control_mcp.leases";
let persistTimer = null;

function leaseRecord(session) {
  return {
    tabs: [...session.tabs.values()].map((state) => [
      state.id,
      state.origin,
      state.agent,
      state.openedFrom,
    ]),
    groups: [...session.groups],
    colors: [...session.colors],
    current: session.currentTabId,
    window: session.sessionWindowId,
    label: session.label,
  };
}

function persistLeases() {
  if (persistTimer !== null) {
    return;
  }
  persistTimer = setTimeout(() => {
    persistTimer = null;
    const record = {};
    for (const session of [...sessions, ...pendingLeases.values()]) {
      if (session.serverId && session.tabs.size > 0 && !session.ended) {
        record[session.serverId] = leaseRecord(session);
      }
    }
    try {
      void Promise.resolve(
        chrome.storage.session.set({ [LEASES_KEY]: record }),
      ).catch(() => {});
    } catch (_e) {
      // Not remembered across a restart; this worker still knows.
    }
  }, 250);
}

// Read back what an earlier worker held. Each server's holdings wait, parked, for the next offer to
// say whether that server is still running.
async function loadLeases() {
  let record;
  try {
    const stored = await chrome.storage.session.get(LEASES_KEY);
    record = stored ? stored[LEASES_KEY] : null;
  } catch (_e) {
    return;
  }
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    return;
  }
  for (const [serverId, entry] of Object.entries(record)) {
    if (
      pendingLeases.has(serverId) ||
      heldServers().includes(serverId) ||
      !entry ||
      !Array.isArray(entry.tabs)
    ) {
      continue;
    }
    const session = makeSession(hubForServer(serverId));
    session.serverId = serverId;
    for (const pair of entry.tabs) {
      const [id, origin, agent, openedFrom] = Array.isArray(pair) ? pair : [];
      const liveTab =
        Number.isInteger(id) && (origin === "opened" || origin === "adopted")
          ? await chrome.tabs.get(id).catch(() => null)
          : null;
      if (liveTab) {
        const state = makeTabState(id, origin);
        state.agent = typeof agent === "string" ? agent : "";
        state.openedFrom = Number.isInteger(openedFrom) ? openedFrom : null;
        if (typeof liveTab.groupId === "number" && liveTab.groupId >= 0) {
          state.groupedIn = liveTab.groupId;
        }
        session.tabs.set(id, state);
      }
    }
    for (const [key, groupId] of storedPairs(entry.groups, Number.isInteger)) {
      session.groups.set(key, groupId);
    }
    for (const [agent, color] of storedPairs(entry.colors, (value) =>
      SESSION_COLORS.includes(value),
    )) {
      session.colors.set(agent, color);
    }
    session.currentTabId = Number.isInteger(entry.current)
      ? entry.current
      : null;
    session.sessionWindowId = Number.isInteger(entry.window)
      ? entry.window
      : null;
    session.label = typeof entry.label === "string" ? entry.label : "";
    session.parkedAt = Date.now();
    if (
      session.tabs.size > 0 &&
      !pendingLeases.has(serverId) &&
      !heldServers().includes(serverId)
    ) {
      pendingLeases.set(serverId, session);
    }
  }
  // An offer that arrived while these were being read could not settle them; settle them now,
  // so a server that is gone has its tabs cleaned up at once rather than at the next offer.
  for (const hub of HUBS) {
    if (hub.offersSeen) {
      noteOfferedServers(hub, [...hub.lastOfferedServers]);
    }
  }
}

async function armFilePickers(session, tab) {
  try {
    await ensureAttached(session, tab.id);
  } catch (_e) {
    return; // a page the debugger cannot attach to has no picker this can catch
  }
  if (tab.disarmTimer) {
    clearTimeout(tab.disarmTimer);
    tab.disarmTimer = null;
  }
  if (tab.pickersArmed) {
    return;
  }
  tab.pickersArmed = true;
  await Promise.all([
    sendCdp(tab.id, "Page.setInterceptFileChooserDialog", {
      enabled: true,
    }).catch((e) => {
      console.warn(
        "[ChromeControlMCP] file chooser interception unavailable:",
        e,
      );
    }),
    sendCdp(tab.id, "Runtime.evaluate", {
      expression: filePickerArmScript(true),
    }).catch(() => {}),
  ]);
}

function scheduleFilePickerDisarm(session) {
  for (const tab of session.tabs.values()) {
    if (!tab.pickersArmed || tab.disarmTimer) {
      continue;
    }
    tab.disarmTimer = setTimeout(() => {
      tab.disarmTimer = null;
      void disarmFilePickers(tab);
    }, OPENER_GRACE_MS);
  }
}

async function disarmFilePickers(tab) {
  if (!tab.pickersArmed) {
    return;
  }
  tab.pickersArmed = false;
  if (!tab.attached) {
    return; // detaching ended the interception with the attachment
  }
  await Promise.all([
    sendCdp(tab.id, "Page.setInterceptFileChooserDialog", {
      enabled: false,
    }).catch(() => {}),
    sendCdp(tab.id, "Runtime.evaluate", {
      expression: filePickerArmScript(false),
    }).catch(() => {}),
  ]);
}

// A page asked for a file and was caught. Kept on the tab for browser_upload to answer, and
// reported on the reply of the command that caused it.
function noteFileChooser(session, tab, chooser) {
  tab.fileChooser = Object.assign({ at: Date.now() }, chooser);
  session.chooserDuringCommand = {
    tab_id: tab.id,
    kind: chooser.kind,
    multiple: chooser.multiple,
    folder: chooser.directory,
    note: chooser.directory
      ? "The page asked for a folder. Folder uploads are not supported yet."
      : "The page asked for a file and no dialog was shown. Call browser_upload with paths " +
        "(no ref needed) to give it the file" +
        (chooser.multiple ? "s." : "."),
  };
}

// What one clipboard may hold. Text and markup are each bounded on their own; files share the
// upload ceiling, since they cross the bridge the same way.
const MAX_CLIPBOARD_TEXT_CHARS = 2 * 1024 * 1024;
const MAX_CLIPBOARD_HTML_CHARS = 2 * 1024 * 1024;
const MAX_CLIPBOARD_FILES = 10;
const MAX_CLIPBOARD_TYPE_CHARS = 128;
// The commands during which (and for OPENER_GRACE_MS after) a page in that tab may use the
// agent's clipboard: everything that delivers the agent's input, as a user's click or key press
// would give the page activation, and the agent's own clipboard commands -- a page's paste handler
// may itself read the clipboard.
const CLIPBOARD_COMMANDS = new Set([...OPENER_COMMANDS, "clipboard"]);

function clipboardOf(session, agent) {
  return session.clipboards.get(agent || "") || null;
}

// Store @p clip as @p agent's clipboard, or refuse it whole. A clipboard cut down to fit would be
// pasted as though it were what was copied.
function setClipboard(session, agent, clip) {
  const text = typeof clip.text === "string" ? clip.text : "";
  const html = typeof clip.html === "string" ? clip.html : "";
  const files = Array.isArray(clip.files) ? clip.files : [];
  if (text.length > MAX_CLIPBOARD_TEXT_CHARS) {
    throw new Error(
      "The text is larger than a clipboard holds (" +
        MAX_CLIPBOARD_TEXT_CHARS / (1024 * 1024) +
        " MiB).",
    );
  }
  if (html.length > MAX_CLIPBOARD_HTML_CHARS) {
    throw new Error(
      "The HTML is larger than a clipboard holds (" +
        MAX_CLIPBOARD_HTML_CHARS / (1024 * 1024) +
        " MiB).",
    );
  }
  if (files.length > MAX_CLIPBOARD_FILES) {
    throw new Error(
      "A clipboard holds at most " + MAX_CLIPBOARD_FILES + " files.",
    );
  }
  let bytes = 0;
  for (const file of files) {
    bytes += file.data.length;
  }
  if (bytes > MAX_UPLOAD_BASE64) {
    throw new Error("The files are larger than a clipboard holds.");
  }
  if (!text && !html && files.length === 0) {
    throw new Error("There is nothing to put on the clipboard.");
  }
  session.clipboards.set(agent || "", {
    text,
    html,
    files,
    source: clip.source,
    at: Date.now(),
  });
}

// What a reply says about a clipboard: never its content, which only `read` returns.
function clipboardSummary(clip) {
  if (!clip) {
    return { empty: true };
  }
  return {
    empty: false,
    text_length: clip.text.length,
    html_length: clip.html.length,
    files: clip.files.map((file) => ({
      name: file.name,
      type: file.type,
      size: file.size,
    })),
    source: clip.source,
  };
}

// An agent that holds no tab any more has let go of its clipboard too. Called after tabs are
// released; an agent still holding a tab keeps its clipboard, and so does every other agent.
function forgetReleasedClipboards(session) {
  const holding = new Set();
  for (const state of session.tabs.values()) {
    holding.add(state.agent || "");
  }
  for (const agent of [...session.clipboards.keys()]) {
    if (!holding.has(agent)) {
      session.clipboards.delete(agent);
    }
  }
}

// Put the page's own clipboard functions back. With the debugger still attached, through it;
// after it has gone, through chrome.scripting, which needs none. Best effort either way: a page
// scripts may not run on had no stand-in to take off.
async function restorePageClipboard(tabId, { attached }) {
  if (attached) {
    await sendCdp(tabId, "Runtime.evaluate", {
      expression:
        "(" +
        clipboardRestoreFn.toString() +
        ")(" +
        JSON.stringify(CLIPBOARD_STATE_KEY) +
        ")",
    }).catch(() => {});
    return;
  }
  try {
    if (
      chrome.scripting &&
      typeof chrome.scripting.executeScript === "function"
    ) {
      await Promise.resolve(
        chrome.scripting.executeScript({
          target: { tabId, allFrames: true },
          world: "MAIN",
          func: clipboardRestoreFn,
          args: [CLIPBOARD_STATE_KEY],
        }),
      ).catch(() => {});
    }
  } catch (_e) {
    // chrome://, the Web Store: no stand-in was ever there.
  }
}

// The page's document, as a handle the copy and paste functions are called on, so what they are
// given travels as call arguments and is never spliced into code.
async function pageDocumentObjectId(tabId) {
  const res = await sendCdp(tabId, "Runtime.evaluate", {
    expression: "document",
    objectGroup: CDP_OBJECT_GROUP,
  });
  const objectId = res && res.result && res.result.objectId;
  if (!objectId) {
    throw new Error("Could not reach the page to use the clipboard.");
  }
  return objectId;
}

async function callOnPage(tabId, fnSource, args) {
  const call = await sendCdp(tabId, "Runtime.callFunctionOn", {
    objectId: await pageDocumentObjectId(tabId),
    functionDeclaration: fnSource,
    arguments: (args || []).map((v) => ({ value: v })),
    returnByValue: true,
  });
  if (!call || call.exceptionDetails || !call.result) {
    const detail =
      call && call.exceptionDetails
        ? call.exceptionDetails.exception &&
          call.exceptionDetails.exception.description
        : "";
    throw new Error(
      "The page could not be reached to use the clipboard" +
        (detail ? ": " + String(detail).slice(0, 200) : "."),
    );
  }
  return call.result.value;
}

// The agent's copy or cut, from wherever the page has focus. Nothing selected leaves the clipboard
// as it was, as a real copy does.
async function copyForAgent(session, tabId, cut) {
  const tab = tabStateOf(session, tabId);
  const got =
    (await callOnPage(
      tabId,
      "function(cut,maxText,maxHtml){return (" +
        agentCopyFn.toString() +
        ")(" +
        clipboardTargetFn.toString() +
        "," +
        clipboardCaptureFn.toString() +
        ",cut,maxText,maxHtml);}",
      [cut, MAX_CLIPBOARD_TEXT_CHARS, MAX_CLIPBOARD_HTML_CHARS],
    )) || {};
  const op = cut ? "cut" : "copy";
  if (got.crossFrame) {
    return {
      [op]: false,
      note:
        "Focus is inside a frame from another site, which cannot be copied from. Select text " +
        "in the page itself, or use browser_read for its text.",
    };
  }
  if (got.password) {
    return { [op]: false, note: "A password field's contents are not copied." };
  }
  if (got.tooLarge) {
    return {
      [op]: false,
      note: "The selection is larger than a clipboard holds; nothing was copied.",
    };
  }
  if (!got.text && !got.html) {
    return {
      [op]: false,
      note: "Nothing was selected, so nothing was copied; the clipboard is as it was.",
    };
  }
  setClipboard(session, tab.agent, {
    text: got.text,
    html: got.html,
    files: [],
    source: op,
  });
  let removed = false;
  if (cut && got.editable && got.from === "selection") {
    // The page did not handle the cut itself, so the selection goes as a trusted key would take
    // it -- through the page's own beforeinput, like any deletion.
    await dispatchKey(tabId, KEY_DEFS.backspace, 0);
    removed = true;
  }
  return Object.assign(
    { [op]: true, from: got.from, removed: cut ? removed : undefined },
    clipboardSummary(clipboardOf(session, tab.agent)),
  );
}

// Insert @p text as typed input. A text field takes it in one piece, line breaks and all. A rich
// region gets it line by line with Shift+Enter between: a plain Enter is "send" in every chat box,
// and pasting must never send anything.
async function insertPastedText(tabId, text, field) {
  if (field) {
    await sendCdp(tabId, "Input.insertText", { text });
    return;
  }
  const lines = text.split(/\r\n|\r|\n/);
  for (let i = 0; i < lines.length; i += 1) {
    if (i > 0) {
      await dispatchKey(tabId, KEY_DEFS.enter, MODIFIER_BITS.shift);
    }
    if (lines[i]) {
      await sendCdp(tabId, "Input.insertText", { text: lines[i] });
    }
  }
}

// The agent's paste, into whatever the page has focus. @p plain drops markup and files, as
// "paste without formatting" does.
async function pasteForAgent(session, tabId, plain) {
  const tab = tabStateOf(session, tabId);
  const clip = clipboardOf(session, tab.agent);
  if (!clip) {
    return {
      pasted: false,
      note:
        "This agent's clipboard is empty, so nothing was pasted. Copy something first, or put " +
        "it there with browser_clipboard write.",
    };
  }
  const offered = {
    text: clip.text,
    html: plain ? "" : clip.html,
    files: plain
      ? []
      : clip.files.map((file) => ({
          name: file.name,
          type: file.type,
          data: file.data,
        })),
  };
  const got =
    (await callOnPage(
      tabId,
      "function(clip){return (" +
        agentPasteFn.toString() +
        ")(" +
        clipboardTargetFn.toString() +
        ",clip);}",
      [offered],
    )) || {};
  const where = got.target ? { target: got.target } : {};
  if (got.handled === "page") {
    return Object.assign(
      { pasted: true, taken_by: "page", via: got.via },
      where,
    );
  }
  if (got.editable && offered.text) {
    await insertPastedText(tabId, offered.text, got.field === true);
    return Object.assign(
      {
        pasted: true,
        taken_by: "inserted",
        // A frame from another site cannot be looked into, so whether its focused element took the
        // text is not known here; the reply says only what was done.
        note: got.crossFrame
          ? "Focus is inside a frame from another site, which cannot be looked into: the text " +
            "was typed into whatever has focus there (formatting and files cannot reach it). " +
            "Check the result with browser_screenshot."
          : undefined,
      },
      where,
    );
  }
  return Object.assign(
    {
      pasted: false,
      note: got.editable
        ? "The page took nothing from the paste, and the clipboard holds no text to type in."
        : "Nothing editable has focus and the page did not take the paste. Focus a field first " +
          "(browser_click or browser_focus), or pass its ref.",
    },
    where,
  );
}

async function runClipboardOp(session, tabId, op) {
  switch (op) {
    case "copy":
      return copyForAgent(session, tabId, false);
    case "cut":
      return copyForAgent(session, tabId, true);
    case "paste":
      return pasteForAgent(session, tabId, false);
    case "pastePlain":
      return pasteForAgent(session, tabId, true);
    default:
      throw new Error("Unknown clipboard operation: " + op);
  }
}

// Select a ref'd element's contents, so copy and cut take that element rather than whatever
// happened to be selected.
async function selectForClipboard(tabId, backendNodeId) {
  const objectId = await resolveNodeObjectId(tabId, backendNodeId);
  const selected = await callOnNode(tabId, objectId, function () {
    const el = this;
    const win = el.ownerDocument.defaultView;
    if (
      el.tagName === "TEXTAREA" ||
      (el.tagName === "INPUT" && typeof el.select === "function")
    ) {
      el.focus();
      el.select();
      return true;
    }
    if (typeof el.focus === "function") {
      el.focus();
    }
    const range = el.ownerDocument.createRange();
    range.selectNodeContents(el);
    const selection = win.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
  });
  if (!selected) {
    throw new Error("Could not select the element; take a fresh snapshot.");
  }
}

// browser_clipboard. The clipboard is always the agent's that holds the tab.
async function handleClipboard(session, tabId, args) {
  const tab = tabStateOf(session, tabId);
  const agent = tab.agent || "";
  const action = String(args.action || "");
  if (action === "write") {
    const manifest = Array.isArray(args.files) ? args.files : [];
    try {
      const files = [];
      for (const entry of manifest) {
        const data = assembleUpload(session, entry.upload_id);
        if (data === null) {
          throw new Error(
            "Part of " +
              String(entry.name) +
              " never arrived; nothing was written.",
          );
        }
        files.push({
          name: String(entry.name || "file"),
          type:
            String(entry.mime || "application/octet-stream").slice(
              0,
              MAX_CLIPBOARD_TYPE_CHARS,
            ) || "application/octet-stream",
          size: Number(entry.size) || 0,
          data,
        });
      }
      setClipboard(session, agent, {
        text: typeof args.text === "string" ? args.text : "",
        html: typeof args.html === "string" ? args.html : "",
        files,
        source: "tool",
      });
    } finally {
      for (const entry of manifest) {
        session.uploadChunks.delete(entry.upload_id);
      }
    }
    return Object.assign(
      { ok: true, action },
      clipboardSummary(clipboardOf(session, agent)),
    );
  }
  if (action === "read") {
    const clip = clipboardOf(session, agent);
    const out = Object.assign(
      { ok: true, action },
      clipboardSummary(clip),
      clip ? { text: clip.text, html: clip.html } : {},
    );
    if (args.include_image === true && clip && Array.isArray(clip.files)) {
      const img = clip.files.find(
        (f) =>
          f &&
          (f.type === "image/png" ||
            f.type === "image/jpeg" ||
            f.type === "image/webp") &&
          typeof f.data === "string" &&
          f.data.length > 0 &&
          f.data.length <= MAX_SHOT_BASE64,
      );
      if (img) {
        out.image_data = img.data;
        out.image_mime = img.type;
        out.image_name = img.name;
      } else {
        out.has_image = false;
      }
    }
    return out;
  }
  if (action === "clear") {
    const had = session.clipboards.delete(agent);
    return { ok: true, action, cleared: had };
  }
  await ensureAttached(session, tabId);
  if (typeof args.backendNodeId === "number") {
    requireSnapshotTab(session, tabId);
    if (action === "paste") {
      await handleFocus(session, tabId, args);
    } else {
      await selectForClipboard(tabId, args.backendNodeId);
    }
  }
  if (action === "copy" || action === "cut") {
    return Object.assign(
      { ok: true, action },
      await runClipboardOp(session, tabId, action),
    );
  }
  if (action === "paste") {
    return Object.assign(
      { ok: true, action },
      await runClipboardOp(
        session,
        tabId,
        args.plain === true ? "pastePlain" : "paste",
      ),
    );
  }
  throw new Error(
    "browser_clipboard action must be write, read, clear, copy, cut, or paste.",
  );
}

// A page's clipboard call, through the stand-in's binding. Page-callable, so nothing it says is
// trusted beyond what it asks for: honoured only inside the agent's own command window on this
// tab, against this tab's agent's clipboard, and bounded like every other write.
async function answerPageClipboard(session, tab, params) {
  let call;
  try {
    call = JSON.parse(String(params.payload));
  } catch (_e) {
    return;
  }
  const id = call && Number.isInteger(call.id) ? call.id : null;
  if (id === null || !Number.isInteger(params.executionContextId)) {
    return;
  }
  const settle = (ok, value) =>
    sendCdp(tab.id, "Runtime.callFunctionOn", {
      executionContextId: params.executionContextId,
      functionDeclaration:
        "function(key,id,ok,value){var s=window[key];if(s){s.settle(id,ok,value);}}",
      arguments: [
        { value: CLIPBOARD_STATE_KEY },
        { value: id },
        { value: ok },
        { value: value === undefined ? null : value },
      ],
    }).catch(() => {});
  if (!(tab.inputUntil > Date.now()) || !session.tabs.has(tab.id)) {
    return settle(false);
  }
  const agent = tab.agent || "";
  if (call.op === "read") {
    const clip = clipboardOf(session, agent);
    session.clipboardDuringCommand = Object.assign(
      {},
      session.clipboardDuringCommand,
      { page_read: true },
    );
    return settle(
      true,
      clip
        ? {
            text: clip.text,
            html: clip.html,
            files: clip.files.map((file) => ({
              type: file.type,
              data: file.data,
            })),
          }
        : { text: "", html: "", files: [] },
    );
  }
  if (call.op !== "write") {
    return settle(false);
  }
  const rawFiles = Array.isArray(call.files) ? call.files : [];
  if (rawFiles.length > MAX_CLIPBOARD_FILES) {
    return settle(false);
  }
  const files = [];
  let totalBase64 = 0;
  for (const file of rawFiles) {
    if (!file || typeof file.data !== "string") {
      return settle(false);
    }
    totalBase64 += file.data.length;
    if (totalBase64 > MAX_UPLOAD_BASE64) {
      return settle(false);
    }
    const byteLength = base64ByteLength(file.data);
    if (byteLength < 0) {
      return settle(false);
    }
    files.push({
      name: String(file.name || "clipboard").slice(0, 120),
      type: String(file.type || "application/octet-stream").slice(
        0,
        MAX_CLIPBOARD_TYPE_CHARS,
      ),
      size: byteLength,
      data: file.data,
    });
  }
  try {
    setClipboard(session, agent, {
      text: typeof call.text === "string" ? call.text : "",
      html: typeof call.html === "string" ? call.html : "",
      files,
      source: "page",
    });
  } catch (_e) {
    return settle(false);
  }
  session.clipboardDuringCommand = Object.assign(
    {},
    session.clipboardDuringCommand,
    { page_wrote: clipboardSummary(clipboardOf(session, agent)) },
  );
  return settle(true, null);
}

// The url/title nearly every reply in this file names its target by. A url the browser did not
// give us is an unidentified page, and reporting it as "" would put that page's snapshot, read,
// print, or navigation on record as a page with no address -- an observation nobody made. The
// title is genuinely optional (a loading tab has none), so only the url fails the command.
async function tabInfo(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (typeof tab.url !== "string") {
    throw new Error(
      "Could not read the tab's URL (the tab is gone, or the host permission for it is absent).",
    );
  }
  return {
    url: tab.url,
    title: typeof tab.title === "string" ? tab.title : "",
  };
}

// -- CDP attach lifecycle ----------------------------------------------------

function markCdpObjectGroupDirty(tabId, sessionId = null) {
  for (const session of sessions) {
    const state = session.tabs.get(tabId);
    if (state) {
      if (sessionId) {
        state.dirtyChildObjectGroups.add(sessionId);
      } else {
        state.dirtyObjectGroup = true;
      }
    }
  }
}

function sendCdp(tabId, method, params, sessionIdOverride = undefined) {
  let sessionId = null;
  if (sessionIdOverride !== undefined) {
    sessionId = sessionIdOverride || null;
  } else {
    const held = holderOf(tabId);
    if (held && held.tab && held.tab.activeCdpSessionId) {
      sessionId = held.tab.activeCdpSessionId;
    }
  }
  if (
    method !== "Runtime.releaseObjectGroup" &&
    params &&
    params.objectGroup === CDP_OBJECT_GROUP
  ) {
    markCdpObjectGroupDirty(tabId, sessionId);
  }
  const target = sessionId ? { tabId, sessionId } : { tabId };
  return chrome.debugger.sendCommand(target, method, params || {});
}

// Every objectId CDP hands back is a RETAINED handle: it pins the JS wrapper -- and the DOM node
// it names, detached or not -- in the renderer until the execution context is destroyed. The
// handles here are all short-lived (one command resolves a ref, hit-tests a point, or polls a
// selector and is done), so they are tagged with one group name and the whole group is released
// when the command ends. Without that a single wait_for polling every 250ms, or a long session of
// clicks each running an occlusion test, accumulates thousands of handles on one document.
const CDP_OBJECT_GROUP = "chrome_control_mcp";

// Drop the handles the command that just finished resolved. This is cleanup AFTER the answer is
// computed: the two ways it can fail (the session detached, the context was destroyed) have both
// already freed every handle in the group, so failing the completed command over it would report
// an error about work that succeeded. It is logged rather than swallowed.
async function releaseCdpObjects(session) {
  const state =
    session.actedTabId !== null ? session.tabs.get(session.actedTabId) : null;
  if (!state || !state.attached) {
    return;
  }
  const tasks = [];
  if (state.dirtyObjectGroup) {
    state.dirtyObjectGroup = false;
    tasks.push(
      sendCdp(
        state.id,
        "Runtime.releaseObjectGroup",
        { objectGroup: CDP_OBJECT_GROUP },
        null,
      ).catch((e) => {
        console.warn("[ChromeControlMCP] releaseObjectGroup failed:", e);
      }),
    );
  }
  if (state.dirtyChildObjectGroups && state.dirtyChildObjectGroups.size > 0) {
    const childIds = [...state.dirtyChildObjectGroups];
    state.dirtyChildObjectGroups.clear();
    for (const childSessionId of childIds) {
      tasks.push(
        sendCdp(
          state.id,
          "Runtime.releaseObjectGroup",
          { objectGroup: CDP_OBJECT_GROUP },
          childSessionId,
        ).catch(() => {}),
      );
    }
  }
  if (tasks.length > 0) {
    await Promise.all(tasks);
  }
}

async function enableChildFrameDomains(tabId, sessionId) {
  if (!sessionId) {
    return;
  }
  const changesShim = domChangesScript();
  await Promise.all([
    sendCdp(tabId, "DOM.enable", {}, sessionId).catch(() => {}),
    sendCdp(tabId, "Accessibility.enable", {}, sessionId).catch(() => {}),
    sendCdp(tabId, "Page.enable", {}, sessionId).catch(() => {}),
    sendCdp(tabId, "Runtime.enable", {}, sessionId).catch(() => {}),
    sendCdp(
      tabId,
      "Page.addScriptToEvaluateOnNewDocument",
      { source: changesShim },
      sessionId,
    ).catch(() => {}),
    sendCdp(
      tabId,
      "Runtime.evaluate",
      { expression: changesShim, returnByValue: true },
      sessionId,
    ).catch(() => {}),
    sendCdp(
      tabId,
      "Target.setAutoAttach",
      {
        autoAttach: true,
        waitForDebuggerOnStart: false,
        flatten: true,
        filter: [{ type: "iframe", exclude: false }],
      },
      sessionId,
    ).catch(() => {}),
  ]);
}

async function withFrameSession(tab, sessionId, frameId, fn) {
  const prevSession = tab.activeCdpSessionId;
  const prevFrame = tab.activeFrameId;
  tab.activeCdpSessionId = sessionId || null;
  tab.activeFrameId = frameId || "";
  try {
    return await fn();
  } finally {
    tab.activeCdpSessionId = prevSession;
    tab.activeFrameId = prevFrame;
  }
}

function findFrameInTree(rootTree, frameId) {
  if (!rootTree || !frameId) {
    return null;
  }
  const stack = [rootTree];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || !node.frame) {
      continue;
    }
    if (String(node.frame.id) === frameId) {
      return node.frame;
    }
    const children = node.childFrames || [];
    for (let i = children.length - 1; i >= 0; i -= 1) {
      stack.push(children[i]);
    }
  }
  return null;
}

async function resolveFrameTarget(session, tabId, rawFrameId) {
  const frameId = typeof rawFrameId === "string" ? rawFrameId.trim() : "";
  if (!frameId) {
    return {
      isRoot: true,
      frameId: "",
      sessionId: null,
      child: null,
      sameProcess: false,
      frame: null,
    };
  }
  const tab = tabStateOf(session, tabId);
  const child = tab.childSessions.get(frameId);
  if (child && child.sessionId) {
    return {
      isRoot: false,
      frameId,
      sessionId: child.sessionId,
      child,
      sameProcess: false,
      frame: null,
    };
  }
  const treeRes = await sendCdp(tabId, "Page.getFrameTree", {}, null).catch(
    () => null,
  );
  const rootTree = treeRes && treeRes.frameTree ? treeRes.frameTree : null;
  if (rootTree && rootTree.frame && String(rootTree.frame.id) === frameId) {
    return {
      isRoot: true,
      frameId: "",
      sessionId: null,
      child: null,
      sameProcess: false,
      frame: rootTree.frame,
    };
  }
  const matched = findFrameInTree(rootTree, frameId);
  if (matched) {
    return {
      isRoot: false,
      frameId,
      sessionId: null,
      child: null,
      sameProcess: true,
      frame: matched,
    };
  }
  throw new Error(
    "Unknown or detached frame_id " +
      JSON.stringify(frameId) +
      "; call browser_frames to list live frames.",
  );
}

function enforceFrameOriginPolicy(frameTarget, args) {
  const framePolicy = mergeOriginPolicies(
    managedOriginPolicy,
    args && args.origin_policy,
  );
  if (!framePolicy.active) {
    return;
  }
  const frameUrl =
    (frameTarget.child && frameTarget.child.url) ||
    (frameTarget.frame && frameTarget.frame.url) ||
    "";
  if (frameUrl && /^https?:\/\//i.test(frameUrl)) {
    const denied = checkOriginPolicy(frameUrl, framePolicy);
    if (denied) {
      throw new Error(denied);
    }
  }
}

// Build the ancestor chain [{ frameId, ownerSessionId }, ...] from the target OOPIF up to the
// top-level document (innermost first), bounded to guard against malformed parent cycles.
function frameChainToRoot(tab, frameId) {
  const chain = [];
  const seen = new Set();
  let cur = frameId;
  while (cur && !seen.has(cur) && chain.length < 16) {
    seen.add(cur);
    const child = tab.childSessions.get(cur);
    const parentId = (child && child.parentFrameId) || "";
    const parentChild = parentId ? tab.childSessions.get(parentId) : null;
    const ownerSessionId =
      parentChild && parentChild.sessionId ? parentChild.sessionId : null;
    chain.push({ frameId: cur, ownerSessionId });
    if (!parentChild) {
      break;
    }
    cur = parentId;
  }
  return chain;
}

// Read the content box of the <iframe> element owning `childFrameId` in `ownerSessionId`, in
// the owner session's visual-viewport CSS pixels.
async function frameOwnerBox(tabId, ownerSessionId, childFrameId) {
  try {
    const owner = await sendCdp(
      tabId,
      "DOM.getFrameOwner",
      { frameId: childFrameId },
      ownerSessionId,
    );
    const backendNodeId = owner && owner.backendNodeId;
    if (typeof backendNodeId !== "number") {
      return null;
    }
    const model = await sendCdp(
      tabId,
      "DOM.getBoxModel",
      { backendNodeId },
      ownerSessionId,
    );
    const quad = model && model.model && model.model.content;
    if (!quad || quad.length < 8) {
      return null;
    }
    const xs = [quad[0], quad[2], quad[4], quad[6]];
    const ys = [quad[1], quad[3], quad[5], quad[7]];
    const left = Math.min(...xs);
    const top = Math.min(...ys);
    const right = Math.max(...xs);
    const bottom = Math.max(...ys);
    return {
      left,
      top,
      right,
      bottom,
      width: Math.max(0, right - left),
      height: Math.max(0, bottom - top),
    };
  } catch (_e) {
    return null;
  }
}

// Walk the OOPIF ancestor chain to obtain both the cumulative top-level viewport offset and
// every enclosing iframe's content box (innermost first) for coordinate translation and clipping.
async function resolveFrameViewportOffset(tab, tabId, frameId) {
  const chain = frameChainToRoot(tab, frameId);
  if (chain.length === 0) {
    return { ok: false, x: 0, y: 0, boxes: [] };
  }
  const boxes = [];
  let x = 0;
  let y = 0;
  for (const step of chain) {
    const box = await frameOwnerBox(tabId, step.ownerSessionId, step.frameId);
    if (!box) {
      return { ok: false, x: 0, y: 0, boxes: [] };
    }
    boxes.push(box);
    x += box.left;
    y += box.top;
  }
  return { ok: true, x, y, boxes };
}

// Translate an element's CSS quad from its innermost OOPIF viewport through each enclosing
// iframe content box into top-level visual-viewport CSS coordinates, returning null if clipped
// completely outside any ancestor iframe viewport.
function translateQuadToTopViewport(quad, boxes) {
  const xs = [quad[0], quad[2], quad[4], quad[6]];
  const ys = [quad[1], quad[3], quad[5], quad[7]];
  let left = Math.min(...xs);
  let top = Math.min(...ys);
  let right = Math.max(...xs);
  let bottom = Math.max(...ys);
  for (const box of boxes) {
    left = Math.max(0, left);
    top = Math.max(0, top);
    right = Math.min(box.width, right);
    bottom = Math.min(box.height, bottom);
    if (right <= left || bottom <= top) {
      return null;
    }
    left += box.left;
    right += box.left;
    top += box.top;
    bottom += box.top;
  }
  return [left, top, right, top, right, bottom, left, bottom];
}

async function scrollFrameOwnerIntoView(tab, tabId, frameId) {
  if (!frameId) {
    return;
  }
  const chain = tab
    ? frameChainToRoot(tab, frameId)
    : [{ frameId, ownerSessionId: null }];
  // Scroll outermost iframe first, then nested iframes inward so each child owner is reachable.
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const step = chain[i];
    try {
      const owner = await sendCdp(
        tabId,
        "DOM.getFrameOwner",
        { frameId: step.frameId },
        step.ownerSessionId,
      );
      const backendNodeId = owner && owner.backendNodeId;
      if (typeof backendNodeId === "number") {
        await sendCdp(
          tabId,
          "DOM.scrollIntoViewIfNeeded",
          { backendNodeId },
          step.ownerSessionId,
        ).catch(() => {});
      }
    } catch (_e) {
      // Frame may have detached or belong to an unattached intermediate frame.
    }
  }
}

// The domains a controlled tab cannot run without. getFullAXTree needs DOM + Accessibility;
// Page backs getFrameTree, the javascriptDialogOpening auto-answer (without it a confirm() PAUSES
// the tab and every later command blocks to the transport deadline), and the navigation events
// that raise domEpoch -- the sole signal that retires a stale ref. Network backs the in-flight
// tracking browser_wait_for reads for network_idle. A domain that failed to enable is a safety
// mechanism silently switched off, so it takes the whole attach down rather than leaving a tab
// that looks controlled and is not. enable is idempotent.
async function enableSessionDomains(session, state) {
  const tabId = state.id;
  state.networkInstrumented = false;
  // Wave 1: required CDP domains enabled in parallel (any failure aborts attach).
  // Runtime carries console calls and uncaught exceptions; Log carries browser-level
  // diagnostics (blocked mixed-content, CSP violations, failed subresources). Both are read-only.
  await Promise.all([
    sendCdp(tabId, "DOM.enable"),
    sendCdp(tabId, "Accessibility.enable"),
    sendCdp(tabId, "Page.enable"),
    sendCdp(tabId, "Network.enable"),
    sendCdp(tabId, "Runtime.enable"),
    sendCdp(tabId, "Log.enable"),
  ]);
  state.networkInstrumented = true;
  state.inflightRequests.clear();
  state.lastNetworkActivityMs = Date.now();
  // Wave 2: optional focus emulation, bindings, init scripts, and current-document installs in
  // parallel (10 independent CDP calls -> 1 round-trip wave).
  const pickerShim = filePickerShimScript();
  const clipboardShim = clipboardStandInScript();
  const changesShim = domChangesScript();
  await Promise.all([
    sendCdp(tabId, "Emulation.setFocusEmulationEnabled", {
      enabled: true,
    }).catch((e) => {
      console.warn("[ChromeControlMCP] focus emulation unavailable:", e);
    }),
    sendCdp(tabId, "Page.addScriptToEvaluateOnNewDocument", {
      source: presenceOnNewDocumentScript(tabId),
    }).catch((e) => {
      console.warn("[ChromeControlMCP] presence registration unavailable:", e);
    }),
    sendCdp(tabId, "Runtime.addBinding", { name: PICKER_BINDING }).catch(
      () => {},
    ),
    sendCdp(tabId, "Page.addScriptToEvaluateOnNewDocument", {
      source: pickerShim,
    }).catch(() => {}),
    sendCdp(tabId, "Runtime.evaluate", {
      expression: pickerShim,
    }).catch(() => {}),
    sendCdp(tabId, "Runtime.addBinding", { name: CLIPBOARD_BINDING }).catch(
      () => {},
    ),
    sendCdp(tabId, "Page.addScriptToEvaluateOnNewDocument", {
      source: clipboardShim,
    }).catch((e) => {
      console.warn("[ChromeControlMCP] clipboard stand-in unavailable:", e);
    }),
    sendCdp(tabId, "Runtime.evaluate", {
      expression: clipboardShim,
    }).catch(() => {}),
    sendCdp(tabId, "Page.addScriptToEvaluateOnNewDocument", {
      source: changesShim,
    }).catch((e) => {
      console.warn("[ChromeControlMCP] change counter unavailable:", e);
    }),
    sendCdp(tabId, "Runtime.evaluate", {
      expression: changesShim,
    }).catch(() => {}),
    sendCdp(
      tabId,
      "Target.setAutoAttach",
      {
        autoAttach: true,
        waitForDebuggerOnStart: false,
        flatten: true,
        filter: [{ type: "iframe", exclude: false }],
      },
      null,
    ).catch(() => {}),
    ensurePresenceCss(tabId),
  ]);
}

async function ensureAttached(session, tabId) {
  if (session.ended) {
    // A command that outlived its session (endSession) attaches to nothing and draws nothing: the
    // stand-down is handing its tabs back, and may not have reached this one yet.
    throw new Error("This session has ended.");
  }
  const state = session.tabs.get(tabId);
  if (!state) {
    throw new Error("Tab " + tabId + " is not one of this session's tabs.");
  }
  if (!state.attached) {
    // One attach per tab at a time: a command and a background attach for the same tab share it
    // rather than racing into "Another debugger is already attached".
    if (!state.attaching) {
      state.attaching = attachTab(session, state).finally(() => {
        state.attaching = null;
      });
    }
    await state.attaching;
  }
  // Keep the control presence visible on every command (and re-created after a page wiped it),
  // deduplicating repeated ensureAttached calls within the same command generation.
  if (state.lastPresenceGen !== session.commandGeneration) {
    state.lastPresenceGen = session.commandGeneration;
    await refreshControlPresence(tabId);
  }
}

async function attachTab(session, state) {
  const tabId = state.id;
  try {
    await chrome.debugger.attach({ tabId }, "1.3");
  } catch (error) {
    const m = String(error && error.message ? error.message : error);
    if (!m.includes("Another debugger") || !(await ownStaleAttachment(tabId))) {
      if (m.includes("Another debugger")) {
        throw new Error(
          "Cannot inspect the tab: DevTools (or another debugger) is attached.",
          { cause: error },
        );
      }
      throw new Error("Cannot attach to the tab: " + m, { cause: error });
    }
    // Our own attachment from a worker that no longer exists: take it over.
    await chrome.debugger.detach({ tabId }).catch(() => {});
    await chrome.debugger.attach({ tabId }, "1.3");
  }
  // Claim the tab only once initialization has fully succeeded. Marking it attached first makes a
  // failed enable PERMANENT: every later command finds the tab already attached, skips this, and
  // never retries the domain -- so the tab runs on with its dialog auto-answer and its epoch
  // invalidation quietly absent, reporting success throughout.
  try {
    await enableSessionDomains(session, state);
  } catch (error) {
    await chrome.debugger.detach({ tabId }).catch(() => {});
    throw new Error(
      "Cannot prepare the tab for control: " +
        String(error && error.message ? error.message : error),
      { cause: error },
    );
  }
  if (!session.tabs.has(tabId) || session.ended || session.idle) {
    // Let go of (or went idle) while the attach was in flight: do not leave the debugger attached.
    await chrome.debugger.detach({ tabId }).catch(() => {});
    throw new Error("Tab " + tabId + " is no longer held.");
  }
  state.attached = true;
}

// Whether this extension already holds a debugger attachment to the tab that no live record knows
// about. Chrome keeps an extension's attachments when its worker is retired and restarted, so the
// new worker finds "another debugger" on a tab that is in fact its own.
async function ownStaleAttachment(tabId) {
  const targets = await chrome.debugger.getTargets().catch(() => []);
  return (Array.isArray(targets) ? targets : []).some(
    (target) =>
      target.tabId === tabId &&
      target.attached &&
      target.extensionId === chrome.runtime.id,
  );
}

// Everything known about one tab's page that stops being true once the debugger is off it.
//
// The attachment ends two ways -- this worker detaches on purpose, or the browser detaches for us
// when the user closes the tab or opens DevTools -- and the tab is in the same state afterwards
// either way, because what is no longer true does not depend on who ended it. This existed as two
// lists that had drifted: the onDetach path did not retire the command generation, did not clear
// the captured User-Agent, and did not drop a half-delivered upload. None of those has a visible
// symptom at the moment it goes wrong, which is why the divergence survived.
function releaseTabState(session, state) {
  // Retire whatever a polling handler (browser_wait_for, browser_download) is watching, so it
  // abandons instead of driving a tab nothing is attached to any more. Wake cancelWaiters if this
  // tab is the one the in-flight command is acting on.
  if (session.actedTabId === state.id) {
    bumpCommandGeneration(session);
  } else {
    session.commandGeneration++;
  }
  // The DOM every outstanding ref was captured against is gone. Raising the generation is what
  // makes the server retire this tab's refs rather than hold refs that now name nodes in another
  // renderer.
  state.domEpoch++;
  // A file staged in this page went with it; what the worker holds for other uploads stays.
  for (const [id, entry] of session.uploadChunks) {
    if (entry && entry.staged && entry.tabId === state.id) {
      session.uploadChunks.delete(id);
    }
  }
  state.lastSnapshotEpoch = null; // and its DOM generation no longer names a live document
  state.lastCapture = null;
  state.dirtyObjectGroup = false;
  state.childSessions.clear();
  state.sessionToFrame.clear();
  state.dirtyChildObjectGroups.clear();
  state.activeCdpSessionId = null;
  state.activeFrameId = "";
  state.presenceKey = null;
  state.storageContext = null;
  state.lastShot = null; // and any screenshot coordinates are against a dead render
  state.pendingDialogPolicy = null; // an armed dialog response does not carry across attachments
  state.dialogArmActive = false;
  state.lastDialog = null; // nor does a prior page's dialog report
  state.inflightRequests.clear(); // network-idle tracking does not carry across attachments
  state.consoleEntries = []; // what a page we no longer drive said is not this session's record
  state.consoleDropped = 0;
  state.networkEntries = [];
  state.networkDetails.clear();
  state.networkDropped = 0;
  state.networkPending.clear();
  state.heldKeys.clear();
  state.emulationFlags = {
    media: false,
    geolocation: false,
    timezone: false,
    locale: false,
    network: false,
    cpu: false,
  };
  state.networkInstrumented = false; // nor does the Network domain: the next attach enables its own
  state.originalUserAgent = null; // emulation overrides end with the attachment; recapture next time
  state.httpAuthCreds = null; // armed HTTP-auth credentials do not carry across attachments
  state.fetchEnabled = false;
  state.authAttempted.clear();
  state.lastFetchError = null; // nor does an interception failure from a page we no longer drive
  state.fileChooser = null; // a caught picker was the detached page's
  state.pickersArmed = false; // the interception ended with the attachment
  state.lastPresenceGen = -1;
  stopWarmFrames(state.id, { sendStop: false });
  if (state.disarmTimer) {
    clearTimeout(state.disarmTimer);
    state.disarmTimer = null;
  }
  if (session.recording && session.recording.tabId === state.id) {
    discardRecording(session); // an unfinished video is not a video
  }
}

// Drop a recording without producing a file.
//
// A session whose attachment ended cannot finish what it was recording: the
// frames stop arriving, and the bytes already encoded cover only part of what
// was asked for. Writing them out as a .webm would hand back a file that looks
// complete and is not, so the encoder is released and the partial bytes go.
//
// Fire-and-forget by construction: this runs on teardown paths that cannot
// wait, including one the browser initiated. The offscreen document answers
// "nothing to discard" when there was no recording, so calling it always is
// safe.
function discardRecording(session) {
  if (!session.recording) {
    return;
  }
  const id = session.recording.id;
  session.recording = null;
  toOffscreen({ type: "record.discard", session: id }).catch(() => {
    // The document may already be gone, which is the same outcome.
  });
}

// The user opening DevTools, cancelling Chrome's "started debugging this browser" bar, or the tab
// closing, detaches us. The tab stays held -- the next command that needs it attaches again -- but
// everything known about its page is released now, exactly as a deliberate detach releases it.
chrome.debugger.onDetach.addListener((source) => {
  if (!source) {
    return;
  }
  // The listener fires for every target this extension is attached to, including tabs other
  // sessions hold. Reacting to one this session never held would retire a live command generation
  // and blank a snapshot that is still valid, so the detach is routed to its holder or ignored.
  const held = attachedHolderOf(source.tabId);
  if (held) {
    held.tab.attached = false;
    setTabControlBadge(source.tabId, false); // control ended; clear the toolbar badge
    releaseTabState(held.session, held.tab);
    // The frame drawn on the page outlives the attachment; take it off without one. So does the
    // clipboard stand-in, which has nothing to answer it now.
    void removeControlPresenceWithoutDebugger(source.tabId);
    void restorePageClipboard(source.tabId, { attached: false });
  }
});

// A paused request that could not be resumed stalls the page on that resource. Keep the newest
// such failure so browser_http_auth can surface it; discarding it leaves a hung page with nothing
// anywhere that explains why.
function recordFetchError(tab, e) {
  tab.lastFetchError = String(e && e.message ? e.message : e);
}

// The dialog kinds Chrome reports on Page.javascriptDialogOpening. A value outside this set is
// metadata we could not read, and an unreadable dialog must not be answered as an "alert" --
// that default ACCEPTS. Anything unrecognized is normalized to a type that dismisses.
const DIALOG_TYPES = new Set(["alert", "confirm", "prompt", "beforeunload"]);
// How much of a dialog's page-written message an action's reply carries.
const MAX_DIALOG_MESSAGE_CHARS = 200;

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (!source) {
    return;
  }
  // Same routing as onDetach: the event belongs to whichever session holds that
  // attachment, and to that session's record of the tab. Resolved once here and used for the
  // whole body, including the callbacks below that run after this listener has returned.
  const held = attachedHolderOf(source.tabId);
  if (!held) {
    return;
  }
  const { session, tab } = held;
  if (method === "Target.attachedToTarget") {
    const targetInfo = params && params.targetInfo;
    const childSessionId =
      params && typeof params.sessionId === "string" ? params.sessionId : "";
    if (
      childSessionId &&
      targetInfo &&
      targetInfo.type === "iframe" &&
      typeof targetInfo.targetId === "string" &&
      targetInfo.targetId
    ) {
      const frameId = targetInfo.targetId;
      const parentFrameId =
        source.sessionId && tab.sessionToFrame.has(source.sessionId)
          ? tab.sessionToFrame.get(source.sessionId)
          : tab.mainFrameId || "";
      const url = typeof targetInfo.url === "string" ? targetInfo.url : "";
      tab.childSessions.set(frameId, {
        sessionId: childSessionId,
        targetId: frameId,
        frameId,
        parentFrameId,
        url,
        origin: originOf(url),
        domEpoch: 0,
        spaNavCount: 0,
        presenceCssEpoch: -1,
        lastSnapshotEpoch: null,
      });
      tab.sessionToFrame.set(childSessionId, frameId);
      void enableChildFrameDomains(source.tabId, childSessionId);
    }
    return;
  }
  if (method === "Target.detachedFromTarget") {
    const childSessionId =
      params && typeof params.sessionId === "string" ? params.sessionId : "";
    const targetId =
      params && typeof params.targetId === "string" ? params.targetId : "";
    const frameId =
      (childSessionId && tab.sessionToFrame.get(childSessionId)) || targetId;
    if (childSessionId) {
      tab.sessionToFrame.delete(childSessionId);
      tab.dirtyChildObjectGroups.delete(childSessionId);
    }
    if (frameId) {
      const existing = tab.childSessions.get(frameId);
      if (existing && existing.sessionId) {
        tab.sessionToFrame.delete(existing.sessionId);
        tab.dirtyChildObjectGroups.delete(existing.sessionId);
      }
      tab.childSessions.delete(frameId);
    }
    return;
  }
  if (method === "Target.targetInfoChanged") {
    const targetInfo = params && params.targetInfo;
    const frameId =
      targetInfo && typeof targetInfo.targetId === "string"
        ? targetInfo.targetId
        : "";
    const child = frameId ? tab.childSessions.get(frameId) : null;
    if (child && typeof targetInfo.url === "string") {
      child.url = targetInfo.url;
      child.origin = originOf(targetInfo.url);
    }
    return;
  }
  if (source.sessionId) {
    const childFrameId = tab.sessionToFrame.get(source.sessionId) || "";
    const child = childFrameId ? tab.childSessions.get(childFrameId) : null;
    if (child) {
      const childTopNav =
        method === "Page.frameNavigated" &&
        (!params ||
          !params.frame ||
          !params.frame.parentId ||
          params.frame.id === childFrameId);
      if (childTopNav) {
        child.domEpoch += 1;
        child.lastSnapshotEpoch = null;
        const nextUrl =
          (params && params.frame && params.frame.url) ||
          (params && params.url) ||
          "";
        if (typeof nextUrl === "string" && nextUrl) {
          child.url = nextUrl;
          child.origin = originOf(nextUrl);
        }
      } else if (method === "Page.navigatedWithinDocument") {
        // Same-document pushState/hash navigation in an OOPIF keeps the same DOM and
        // backendNodeIds; update the cached URL without invalidating live refs.
        child.spaNavCount = (child.spaNavCount || 0) + 1;
        const nextUrl = (params && params.url) || "";
        if (typeof nextUrl === "string" && nextUrl) {
          child.url = nextUrl;
          child.origin = originOf(nextUrl);
        }
      }
    }
    if (method === "Page.fileChooserOpened") {
      if (params && Number.isInteger(params.backendNodeId)) {
        noteFileChooser(session, tab, {
          kind: "input",
          backendNodeId: params.backendNodeId,
          frameId: childFrameId,
          multiple: params.mode === "selectMultiple",
          directory: params.mode === "uploadFolder",
        });
      }
    } else if (method === "Page.javascriptDialogOpening") {
      const rawChildType =
        params && typeof params.type === "string" ? params.type : "";
      const childType = DIALOG_TYPES.has(rawChildType)
        ? rawChildType
        : "unknown";
      const childAccept = defaultDialogAccept(childType);
      void sendCdp(
        source.tabId,
        "Page.handleJavaScriptDialog",
        { accept: childAccept },
        source.sessionId,
      ).catch(() => {});
    }
    return;
  }
  // Screencast frames feed a recording, and nothing else: a frame arriving for
  // a session that is not recording is still acknowledged, because CDP holds
  // the next one until the last is acked.
  if (method === "Page.screencastFrame") {
    void onScreencastFrame(session, source.tabId, params);
    return;
  }
  // The page asked for a file while its pickers were being caught (see armFilePickers).
  if (method === "Page.fileChooserOpened") {
    if (params && Number.isInteger(params.backendNodeId)) {
      noteFileChooser(session, tab, {
        kind: "input",
        backendNodeId: params.backendNodeId,
        multiple: params.mode === "selectMultiple",
        directory: params.mode === "uploadFolder",
      });
    }
    return;
  }
  if (method === "Runtime.bindingCalled") {
    if (params && params.name === CLIPBOARD_BINDING) {
      void answerPageClipboard(session, tab, params);
      return;
    }
    if (params && params.name === PICKER_BINDING) {
      // Only honour the binding while pickers are actively armed during an agent command:
      // an unsolicited page call outside that window must not overwrite tab.fileChooser.
      if (!tab.pickersArmed) {
        return;
      }
      let multiple;
      try {
        multiple = JSON.parse(String(params.payload)).multiple === true;
      } catch (_e) {
        multiple = false;
      }
      noteFileChooser(session, tab, {
        kind: "picker",
        multiple,
        directory: false,
      });
    }
    return;
  }
  // The driven page asked to open a window; the tab it becomes is claimed for the session.
  if (method === "Page.windowOpen") {
    noteWindowOpen(session, tab, params && params.url);
    return;
  }
  // A page that rebuilt its body after loading took the frame with it; put it back once the page
  // has finished loading. Documents get the frame as they are created (enableSessionDomains), so
  // this is only for pages that remove it themselves.
  if (method === "Page.loadEventFired") {
    tab.lastCapture = null;
    tab.presenceKey = null;
    void refreshControlPresence(source.tabId, true);
    return;
  }
  // Network-activity tracking for browser_wait_for network_idle. A request starting records its
  // id; finishing/failing drops it. Set semantics are what make a REDIRECT harmless: the hop
  // re-sends requestWillBeSent under the same requestId and only one completion ever arrives, so
  // a count would keep a phantom request in flight for the life of the document. An event without
  // an id is not recorded -- an entry nothing can ever remove would wedge idle permanently.
  if (method === "Network.requestWillBeSent") {
    if (params && params.requestId) {
      if (tab.inflightRequests.size >= 2048) {
        const oldestReq = tab.inflightRequests.values().next();
        if (!oldestReq.done) {
          tab.inflightRequests.delete(oldestReq.value);
        }
      }
      tab.inflightRequests.add(params.requestId);
      const requestUrl = params.request ? String(params.request.url || "") : "";
      // Inline content is not network activity, and there is a lot of it: the media element's
      // own controls alone load dozens of data: URLs for their icons, which filled the whole ring
      // and pushed out every request the page actually made. A data: or blob: URL is bytes the
      // page already had -- no connection, no server, no status worth reporting -- so it is
      // tracked for network_idle above (it does complete, and idle must wait for it) and left out
      // of the log below.
      if (isInlineRequestUrl(requestUrl)) {
        tab.lastNetworkActivityMs = Date.now();
        return;
      }
      // A redirect re-fires this event for the SAME requestId, carrying the response that
      // redirected. Overwriting the pending entry here lost that hop entirely: a form POST that
      // 302s was logged only as the GET that followed, which defeats the one thing the tool is
      // for -- confirming that a form actually posted. Log the hop before replacing it.
      const redirect = params.redirectResponse;
      const superseded = tab.networkPending.get(params.requestId);
      if (redirect && superseded) {
        const mime = boundedText(redirect.mimeType, 64);
        const entry = {
          method: superseded.method,
          url: superseded.url,
          type: superseded.type,
          status: Number(redirect.status) || 0,
          // Where it went. Without this a 302 is a status with no destination, and the entry
          // that follows looks like an unrelated request to a different URL.
          redirected_to: boundedText(requestUrl, MAX_ENTRY_URL_CHARS),
          ms: Math.max(0, Date.now() - superseded.startedMs),
          timestamp_ms: Date.now(),
        };
        if (mime) {
          entry.mime_type = mime;
        }
        recordNetwork(tab, entry);
      }
      // Held until the response arrives, because CDP reports the method and URL here and the
      // status there. Capped: a page that starts requests it never finishes must not grow this
      // map for ever, and the oldest pending entry is the one least likely to still complete.
      if (tab.networkPending.size >= MAX_PENDING_REQUESTS) {
        const oldest = tab.networkPending.keys().next();
        if (!oldest.done) {
          tab.networkPending.delete(oldest.value);
        }
      }
      tab.networkPending.set(params.requestId, {
        requestId: boundedText(params.requestId, 64),
        method: boundedText(params.request ? params.request.method : "", 16),
        url: boundedText(
          params.request ? params.request.url : "",
          MAX_ENTRY_URL_CHARS,
        ),
        type: boundedText(params.type, 32),
        requestHeaders: sanitizeHeaders(
          params.request && params.request.headers,
        ),
        startedMs: Date.now(),
      });
    }
    tab.lastNetworkActivityMs = Date.now();
    return;
  }
  // A request is logged when its RESPONSE arrives, not when its body finishes loading. Two
  // measured reasons, both of which produced an empty log:
  //
  // The document's own request completes the navigation it caused, and the navigation clears the
  // pending map -- so waiting for loadingFinished lost the single most useful entry in the log,
  // every time.
  //
  // A fetch() whose body is never read never finishes loading at all. The response arrives, the
  // status is known, and loadingFinished does not come; the request sat in flight for the life of
  // the session. The fixture's own 404 probe is exactly that shape.
  //
  // `ms` is therefore time-to-response rather than time-to-last-byte, which is the number worth
  // having anyway: it is what the server took, not what the body cost to stream.
  if (method === "Network.responseReceived") {
    const pending =
      params && params.requestId
        ? tab.networkPending.get(params.requestId)
        : null;
    if (pending && params.response) {
      tab.networkPending.delete(params.requestId);
      const mime = boundedText(params.response.mimeType, 64);
      const entry = {
        request_id: pending.requestId || boundedText(params.requestId, 64),
        method: pending.method,
        url: pending.url,
        type: pending.type,
        status: Number(params.response.status) || 0,
        ms: Math.max(0, Date.now() - pending.startedMs),
        timestamp_ms: Date.now(),
      };
      if (mime) {
        entry.mime_type = mime;
      }
      recordNetwork(tab, entry, {
        request_headers: pending.requestHeaders || {},
        response_headers: sanitizeHeaders(params.response.headers),
        status_text: boundedText(params.response.statusText || "", 128),
        protocol: boundedText(params.response.protocol || "", 32),
      });
    }
    return;
  }
  if (
    method === "Network.loadingFinished" ||
    method === "Network.loadingFailed"
  ) {
    if (params && params.requestId) {
      tab.inflightRequests.delete(params.requestId);
      // A request still pending here never got a response: it failed outright (DNS, refused,
      // blocked). One that did get a response was logged and removed at that point, so reaching
      // this with an entry still in the map IS the failure case.
      const pending = tab.networkPending.get(params.requestId);
      if (pending) {
        tab.networkPending.delete(params.requestId);
        if (method === "Network.loadingFailed") {
          recordNetwork(
            tab,
            {
              request_id:
                pending.requestId || boundedText(params.requestId, 64),
              method: pending.method,
              url: pending.url,
              type: pending.type,
              // A request that never got a response has no status; saying 0 would read as a server
              // answering 0. The error text is the answer in that case.
              status: null,
              failed: true,
              error:
                boundedText(params.errorText, MAX_ENTRY_TEXT_CHARS) || "failed",
              ms: Math.max(0, Date.now() - pending.startedMs),
              timestamp_ms: Date.now(),
            },
            {
              request_headers: pending.requestHeaders || {},
              response_headers: {},
            },
          );
        }
      }
    }
    tab.lastNetworkActivityMs = Date.now();
    return;
  }
  // What the page's own script logged.
  if (method === "Runtime.consoleAPICalled") {
    const args = Array.isArray(params && params.args) ? params.args : [];
    const at = topFrameOf(params && params.stackTrace);
    const frames = topFramesOf(params && params.stackTrace);
    const entry = {
      level: boundedText(params && params.type, 16) || "log",
      text: boundedText(
        args.map(consoleArgText).filter(Boolean).join(" "),
        MAX_ENTRY_TEXT_CHARS,
      ),
      timestamp_ms: Date.now(),
    };
    if (at) {
      entry.at = at;
    }
    if (frames) {
      entry.frames = frames;
    }
    recordConsole(tab, entry);
    return;
  }
  // An uncaught exception or an unhandled promise rejection. This is the one an agent most needs:
  // a click that "did nothing" usually did throw.
  if (method === "Runtime.exceptionThrown") {
    const details = (params && params.exceptionDetails) || {};
    const thrown = details.exception || {};
    const at =
      topFrameOf(details.stackTrace) ||
      (details.url
        ? boundedText(details.url, MAX_ENTRY_URL_CHARS) +
          ":" +
          ((Number(details.lineNumber) || 0) + 1)
        : null);
    const frames = topFramesOf(details.stackTrace);
    const entry = {
      level: "error",
      // The exception's own description carries the class and message ("TypeError: x is not a
      // function"); details.text is usually just "Uncaught".
      text: boundedText(
        thrown.description || details.text || "uncaught exception",
        MAX_ENTRY_TEXT_CHARS,
      ),
      source: "exception",
      timestamp_ms: Date.now(),
    };
    if (at) {
      entry.at = at;
    }
    if (frames) {
      entry.frames = frames;
    }
    recordConsole(tab, entry);
    return;
  }
  // What the BROWSER says about the page: a blocked mixed-content load, a CSP violation, a
  // subresource that 404ed. None of this reaches the page's console API, so without it an agent
  // sees a page that simply does not work and no reason why.
  if (method === "Log.entryAdded") {
    const raw = (params && params.entry) || {};
    const at = raw.url
      ? boundedText(raw.url, MAX_ENTRY_URL_CHARS) +
        ":" +
        ((Number(raw.lineNumber) || 0) + 1)
      : null;
    const frames = topFramesOf(raw.stackTrace);
    const entry = {
      level: boundedText(raw.level, 16) || "info",
      text: boundedText(raw.text, MAX_ENTRY_TEXT_CHARS),
      source: boundedText(raw.source, 32) || "browser",
      timestamp_ms: Date.now(),
    };
    if (at) {
      entry.at = at;
    }
    if (frames) {
      entry.frames = frames;
    }
    recordConsole(tab, entry);
    return;
  }
  // HTTP-auth interception (browser_http_auth). While Fetch is enabled we MUST answer every
  // paused request or the page wedges: an auth challenge gets the armed credentials (or the
  // browser default when disarmed), and every other paused request is continued untouched.
  if (method === "Fetch.authRequired") {
    // Only hand the armed credentials to a Server challenge from the SAME origin they were
    // armed for (never a Proxy challenge), and at most once per requestId so wrong credentials
    // cancel cleanly instead of triggering an infinite 401 retry loop.
    const challenge = params && params.authChallenge;
    const isServer =
      !challenge || !challenge.source || challenge.source === "Server";
    const challengeOrigin = challenge ? challenge.origin : null;
    const originMatches =
      isServer &&
      tab.httpAuthCreds &&
      originsMatch(challengeOrigin, tab.httpAuthCreds.origin);
    let response = { response: "Default" };
    if (originMatches) {
      const reqId = params && params.requestId;
      if (reqId && tab.authAttempted.has(reqId)) {
        response = { response: "CancelAuth" };
      } else {
        if (reqId) {
          if (tab.authAttempted.size >= 256) {
            const oldest = tab.authAttempted.values().next();
            if (!oldest.done) {
              tab.authAttempted.delete(oldest.value);
            }
          }
          tab.authAttempted.add(reqId);
        }
        response = {
          response: "ProvideCredentials",
          username: tab.httpAuthCreds.username,
          password: tab.httpAuthCreds.password,
        };
      }
    }
    sendCdp(source.tabId, "Fetch.continueWithAuth", {
      requestId: params.requestId,
      authChallengeResponse: response,
    }).catch((e) => recordFetchError(tab, e));
    return;
  }
  if (method === "Fetch.requestPaused") {
    sendCdp(source.tabId, "Fetch.continueRequest", {
      requestId: params.requestId,
    }).catch((e) => recordFetchError(tab, e));
    return;
  }
  // A real document swap (top-frame Page.frameNavigated) replaces the renderer document and
  // restarts backendNodeIds, so every prior ref must be retired. By contrast, a same-document
  // SPA route change (Page.navigatedWithinDocument, i.e. history.pushState/replaceState/hash)
  // keeps the same document and backendNodeIds: clear the snapshot cache and record the SPA
  // navigation so `changes` reports `dom: "some"` + `url`, while keeping attached refs alive.
  const topFrameNav =
    method === "Page.frameNavigated" &&
    params &&
    params.frame &&
    !params.frame.parentId;
  if (method === "Page.navigatedWithinDocument") {
    tab.spaNavCount = (tab.spaNavCount || 0) + 1;
    tab.lastCapture = null;
    tab.pendingDialogPolicy = null;
    // An in-document route change keeps the document, but a framework re-rendering the page may
    // have taken the frame with it.
    void refreshControlPresence(source.tabId, true);
    return;
  }
  if (topFrameNav) {
    tab.domEpoch++; // the document changed: any prior ref_index is stale
    tab.lastCapture = null;
    tab.presenceKey = null;
    tab.presenceCssEpoch = -1;
    tab.pendingDialogPolicy = null;
    tab.mainFrameId = params.frame.id ? String(params.frame.id) : "";
    tab.storageContext = null;
    tab.childSessions.clear();
    tab.sessionToFrame.clear();
    tab.dirtyChildObjectGroups.clear();
    // A new document: any in-flight request from the old page is moot -- reset so a request
    // that never reported completion cannot keep network_idle from ever resolving.
    tab.inflightRequests.clear();
    // A request the old document started and that never answered will never answer now, so its
    // pending entry would sit in the map for the life of the session and be counted as in
    // flight for ever. Anything that DID answer was already logged when its response arrived,
    // including the document request that caused this navigation. The completed log is kept:
    // what the last page loaded is still true, and every entry names its own URL.
    tab.networkPending.clear();
    tab.lastNetworkActivityMs = Date.now();
    // Armed HTTP-auth credentials were meant for the page being left; disarm them and disable
    // Fetch interception so the new document does not pay urlPattern:"*" overhead or leak creds.
    tab.httpAuthCreds = null;
    tab.authAttempted.clear();
    if (tab.fetchEnabled) {
      tab.fetchEnabled = false;
      void sendCdp(source.tabId, "Fetch.disable").catch(() => {});
    }
    // Release any keys held via browser_press_key(state:"down") before navigation clears them.
    if (tab.heldKeys && tab.heldKeys.size > 0) {
      for (const heldKey of tab.heldKeys.values()) {
        void sendCdp(
          source.tabId,
          "Input.dispatchKeyEvent",
          Object.assign(
            { type: "keyUp" },
            keyEventBase(heldKey.def, heldKey.modifiers),
          ),
        ).catch(() => {});
      }
      tab.heldKeys.clear();
    }
    // A file input the old document asked to fill is gone with it.
    tab.fileChooser = null;
    // Inject extension overlay CSS (CSP-exempt, top-frame only) into the new document.
    void ensurePresenceCss(source.tabId);
    // The new document draws its own frame as it is created (enableSessionDomains). Re-drawing
    // from here raced it, landing in the old document or before the new one could take it.
    return;
  }
  if (method !== "Page.javascriptDialogOpening") {
    return;
  }
  const rawType = params && typeof params.type === "string" ? params.type : "";
  const type = DIALOG_TYPES.has(rawType) ? rawType : "unknown";
  const message =
    params && typeof params.message === "string" ? params.message : "";
  const frameUrl = params && typeof params.url === "string" ? params.url : "";
  const boundedMessage = boundedText(message, 1024);
  const boundedFrameUrl = boundedText(frameUrl, MAX_ENTRY_URL_CHARS);
  let accept = defaultDialogAccept(type);
  let promptText;
  tab.dialogsOpened += 1;
  // An arm belongs to the document it was armed against, and to the command it was armed for.
  // Page.javascriptDialogOpening reports the frame that opened the dialog, and a page can embed a
  // third-party iframe -- or simply wait for the gap between tool calls -- to fire a confirm()
  // that would otherwise consume an accept armed for the top document's next action. A dialog
  // that matches neither gets the type default and leaves the arm in place for its own dialog.
  if (
    tab.pendingDialogPolicy &&
    tab.dialogArmActive &&
    dialogSourceMatches(frameUrl, tab.pendingDialogPolicy.origin)
  ) {
    accept = tab.pendingDialogPolicy.accept;
    promptText = tab.pendingDialogPolicy.text;
    tab.pendingDialogPolicy = null; // one-shot: never carry an armed response to a later dialog
  }
  const answer = { accept };
  tab.lastDialogOpened = {
    type,
    message: message.slice(0, MAX_DIALOG_MESSAGE_CHARS),
    accepted: accept,
  };
  if (accept && typeof promptText === "string") {
    answer.promptText = promptText;
  }
  // The record follows the ANSWER, never the intent. Page.handleJavaScriptDialog can reject (the
  // dialog was already gone, the session detached mid-answer), and the page then stays PAUSED --
  // every later command on the tab blocks to the transport deadline. Reporting that dialog as
  // handled would hide the one fact that explains it, and the one-shot arm is already spent.
  sendCdp(source.tabId, "Page.handleJavaScriptDialog", answer, null).then(
    () => {
      tab.lastDialog = {
        type,
        message: boundedMessage,
        accepted: accept,
        url: boundedFrameUrl,
      };
    },
    (e) => {
      tab.lastDialog = {
        type,
        message: boundedMessage,
        accepted: null,
        url: boundedFrameUrl,
        answer_failed: boundedText(
          String(e && e.message ? e.message : e),
          MAX_ENTRY_TEXT_CHARS,
        ),
      };
    },
  );
});

// The session's record of a tab a command is acting on. Every tab-scoped command reaches its
// handler through commandTabId, which only ever yields a held tab, so a miss here is a tab let go
// of while the command ran -- refused rather than acted on as nobody's.
function tabStateOf(session, tabId) {
  const state = session.tabs.get(tabId);
  if (!state) {
    throw new Error(
      "Tab " + tabId + " is no longer one of this session's tabs.",
    );
  }
  return state;
}

// Refs are valid only on the tab their snapshot was taken from AND only against the DOM
// generation it was captured at. The server binds every ref to its tab and sends the command to
// that tab, so what is checked here is the generation: refuse a ref action when the page moved
// under it (a navigation the page itself drove, a detach), or when this tab was never snapshotted.
function requireSnapshotTab(session, tabId, frameId = "") {
  const tab = tabStateOf(session, tabId);
  const effectiveFrame = frameId || tab.activeFrameId || "";
  if (effectiveFrame && tab.childSessions.has(effectiveFrame)) {
    const child = tab.childSessions.get(effectiveFrame);
    if (child.lastSnapshotEpoch === null) {
      throw new Error(
        "There is no snapshot of frame " +
          JSON.stringify(effectiveFrame) +
          " to act on; call browser_snapshot with frame_id before acting on an element.",
      );
    }
    if (child.domEpoch !== child.lastSnapshotEpoch) {
      throw new Error(
        "The iframe changed since its last snapshot; call browser_snapshot with frame_id " +
          JSON.stringify(effectiveFrame) +
          " again before acting on an element.",
      );
    }
    return;
  }
  if (tab.lastSnapshotEpoch === null) {
    throw new Error(
      "There is no snapshot of tab " +
        tabId +
        " to act on; call browser_snapshot on it before acting on an element.",
    );
  }
  if (tab.domEpoch !== tab.lastSnapshotEpoch) {
    throw new Error(
      "The page changed since the last capture; call browser_find or browser_snapshot again " +
        "before acting on an element.",
    );
  }
}

// -- snapshot: accessibility roles/names joined with DOM-snapshot geometry ----

async function collectMediaNodes(tabId, existing, rootNodeId = null) {
  const have = new Set(
    existing
      .filter((n) => typeof n.backendNodeId === "number")
      .map((n) => n.backendNodeId),
  );
  const out = [];
  // A scan that FAILED and a page that genuinely has no media produce the same empty list, and
  // the model reads the empty one as an absence of <audio>/<video>. The scan reads therefore
  // propagate: an unusable media pass fails the snapshot, so the caller re-takes it, rather than
  // stating an absence nothing observed.
  let root = rootNodeId;
  if (!root) {
    const doc = await sendCdp(tabId, "DOM.getDocument", { depth: 0 });
    root = doc && doc.root && doc.root.nodeId;
  }
  if (!root) {
    throw new Error(
      "The page exposed no document node to scan for media elements.",
    );
  }
  const found = await sendCdp(tabId, "DOM.querySelectorAll", {
    nodeId: root,
    selector: "audio,video",
  });
  const all = (found && found.nodeIds) || [];
  const budget = Math.max(
    0,
    Math.min(MAX_MEDIA_NODES, MAX_CAPTURE_NODES - existing.length),
  );
  let truncated = all.length > budget;
  const describedList = await Promise.all(
    all.slice(0, budget).map((nodeId) =>
      // One element that went away between the query and the describe is a node this capture could
      // not cover -- not a failed scan. It counts as partiality, which the snapshot already reports,
      // instead of silently shortening the list.
      sendCdp(tabId, "DOM.describeNode", { nodeId }).catch(() => null),
    ),
  );
  for (const d of describedList) {
    const node = d && d.node;
    if (!node) {
      truncated = true;
      continue;
    }
    if (
      typeof node.backendNodeId !== "number" ||
      have.has(node.backendNodeId)
    ) {
      continue;
    }
    const attrs = {};
    const a = node.attributes || [];
    for (let i = 0; i + 1 < a.length; i += 2) {
      attrs[a[i]] = a[i + 1];
    }
    const role =
      (node.nodeName || "").toLowerCase() === "video" ? "video" : "audio";
    const name = attrs["aria-label"] || attrs["title"] || role;
    out.push({
      role,
      name,
      depth: 0,
      interactable: true,
      visible: true,
      backendNodeId: node.backendNodeId,
    });
    have.add(node.backendNodeId);
  }
  return { nodes: out, truncated };
}

// Every file input on the page, whether or not the page shows it.
//
// This is the one control the web hides on purpose: `<input type="file">` is set to display:none
// and a styled button, label, or menu item is put in front of it. A hidden input has no box and
// no accessibility node, so the ordinary pass cannot see it, and browser_upload -- the tool whose
// whole job is to give that element a file -- would have nothing to name on any real page. So
// they are collected directly from the DOM and merged in, marked `hidden_input` when the page is
// not showing them, and the outline flags them so a model knows what it is looking at. They are
// named only: nothing computes a click point from a node with no box.
async function collectFileInputs(tabId, existing, rootNodeId = null) {
  const have = new Set(
    existing
      .filter((n) => typeof n.backendNodeId === "number")
      .map((n) => n.backendNodeId),
  );
  const out = [];
  let root = rootNodeId;
  if (!root) {
    const doc = await sendCdp(tabId, "DOM.getDocument", { depth: 0 });
    root = doc && doc.root && doc.root.nodeId;
  }
  if (!root) {
    throw new Error(
      "The page exposed no document node to scan for file inputs.",
    );
  }
  const found = await sendCdp(tabId, "DOM.querySelectorAll", {
    nodeId: root,
    selector: 'input[type="file"]',
  });
  const all = (found && found.nodeIds) || [];
  const budget = Math.max(
    0,
    Math.min(MAX_FILE_INPUT_NODES, MAX_CAPTURE_NODES - existing.length),
  );
  let truncated = all.length > budget;
  const describedList = await Promise.all(
    all.slice(0, budget).map((nodeId) =>
      sendCdp(tabId, "DOM.describeNode", {
        nodeId,
      }).catch(() => null),
    ),
  );
  for (const described of describedList) {
    const node = described && described.node;
    if (!node) {
      truncated = true;
      continue;
    }
    if (
      typeof node.backendNodeId !== "number" ||
      have.has(node.backendNodeId)
    ) {
      continue; // already named by the accessibility pass: the page shows this one
    }
    const attrs = {};
    const pairs = node.attributes || [];
    for (let i = 0; i + 1 < pairs.length; i += 2) {
      attrs[pairs[i]] = pairs[i + 1];
    }
    // Named by whatever the page gives, in the order a person would recognise it.
    const name =
      attrs["aria-label"] ||
      attrs["title"] ||
      attrs["name"] ||
      attrs["id"] ||
      "file input";
    out.push({
      role: "filechooser",
      name,
      depth: 0,
      interactable: true,
      visible: true,
      hidden_input: true,
      accepts: attrs["accept"] || "",
      multiple: Object.prototype.hasOwnProperty.call(attrs, "multiple"),
      backendNodeId: node.backendNodeId,
    });
    have.add(node.backendNodeId);
  }
  return { nodes: out, truncated };
}

async function snapshotCacheProbe(tabId) {
  const res = await sendCdp(tabId, "Runtime.evaluate", {
    expression:
      "(function(){var c=window.__chrome_control_mcp_changes__;" +
      "var r=c?c.read(false):null;" +
      "var vv=window.visualViewport;" +
      "return {count:r&&Number.isFinite(r.count)?r.count:null," +
      "styleCount:r&&Number.isFinite(r.styleCount)?r.styleCount:0," +
      "href:location.href,title:document.title,dpr:window.devicePixelRatio," +
      "sx:window.scrollX,sy:window.scrollY," +
      "iw:window.innerWidth,ih:window.innerHeight," +
      "vs:vv?vv.scale:1,vl:vv?vv.offsetLeft:0,vt:vv?vv.offsetTop:0," +
      "ready:document.readyState};})()",
    returnByValue: true,
  }).catch(() => null);
  return res && res.result && res.result.value ? res.result.value : null;
}

// Single Runtime.evaluate fusing viewportState + readPageChanges(false) for captureSnapshot's
// Wave 1, saving one CDP round-trip per cold snapshot.
async function viewportAndChangesState(tabId) {
  const res = await sendCdp(tabId, "Runtime.evaluate", {
    expression:
      "(function(){var c=window.__chrome_control_mcp_changes__;" +
      "var r=c?c.read(false):null;" +
      "var vv=window.visualViewport;" +
      "return {dpr:window.devicePixelRatio,sx:window.scrollX,sy:window.scrollY," +
      "href:location.href,title:document.title," +
      "iw:window.innerWidth,ih:window.innerHeight," +
      "vs:vv?vv.scale:1,vl:vv?vv.offsetLeft:0,vt:vv?vv.offsetTop:0," +
      "count:r&&Number.isFinite(r.count)?r.count:null," +
      "styleCount:r&&Number.isFinite(r.styleCount)?r.styleCount:0};})()",
    returnByValue: true,
  }).catch(() => null);
  const v = res && res.result && res.result.value ? res.result.value : null;
  const shown =
    !v ||
    typeof v.href !== "string" ||
    !Number.isFinite(v.dpr) ||
    v.dpr <= 0 ||
    !Number.isFinite(v.iw) ||
    !Number.isFinite(v.ih) ||
    v.iw <= 0 ||
    v.ih <= 0 ||
    !Number.isFinite(v.sx) ||
    !Number.isFinite(v.sy) ||
    !Number.isFinite(v.vs) ||
    v.vs <= 0 ||
    !Number.isFinite(v.vl) ||
    !Number.isFinite(v.vt)
      ? {
          ok: false,
          dpr: 1,
          scale: 1,
          offsetX: 0,
          offsetY: 0,
          scrollX: 0,
          scrollY: 0,
          href: "",
          title: "",
          width: 0,
          height: 0,
        }
      : {
          ok: true,
          dpr: v.dpr,
          scale: v.vs,
          offsetX: v.vl,
          offsetY: v.vt,
          scrollX: v.sx,
          scrollY: v.sy,
          href: v.href,
          title: typeof v.title === "string" ? v.title : "",
          width: Math.round(v.iw),
          height: Math.round(v.ih),
        };
  const pageChange =
    v && Number.isFinite(v.count)
      ? {
          count: v.count,
          styleCount: Number.isFinite(v.styleCount) ? v.styleCount : 0,
        }
      : null;
  return { shown, pageChange };
}

function collectFrameParentMap(tree, map) {
  if (!tree || !tree.frame) {
    return;
  }
  const id = String(tree.frame.id || "");
  for (const child of tree.childFrames || []) {
    if (child && child.frame && child.frame.id) {
      map.set(String(child.frame.id), id);
    }
    collectFrameParentMap(child, map);
  }
}

async function handleListFrames(session, tabId, args) {
  await ensureAttached(session, tabId);
  const tab = tabStateOf(session, tabId);
  const rootRes = await sendCdp(tabId, "Page.getFrameTree", {}, null);
  const rootTree = rootRes && rootRes.frameTree ? rootRes.frameTree : null;
  const mainFrameId =
    rootTree && rootTree.frame && rootTree.frame.id
      ? String(rootTree.frame.id)
      : "";
  if (mainFrameId) {
    tab.mainFrameId = mainFrameId;
  }
  const childTrees = new Map();
  if (tab.childSessions.size > 0) {
    const entries = [...tab.childSessions.entries()];
    const nested = await Promise.all(
      entries.map(([, child]) =>
        sendCdp(tabId, "Page.getFrameTree", {}, child.sessionId).catch(
          () => null,
        ),
      ),
    );
    for (let i = 0; i < entries.length; i += 1) {
      const [frameId] = entries[i];
      const tree = nested[i] && nested[i].frameTree;
      if (tree) {
        childTrees.set(frameId, tree);
      }
    }
  }
  const parentMap = new Map();
  collectFrameParentMap(rootTree, parentMap);
  for (const tree of childTrees.values()) {
    collectFrameParentMap(tree, parentMap);
  }
  for (const [frameId, child] of tab.childSessions) {
    if (!child.parentFrameId) {
      child.parentFrameId = parentMap.get(frameId) || mainFrameId || "";
    }
  }
  const fullUrls = Boolean(args && args.full_urls === true);
  const listed = flattenFrameTree(
    rootTree,
    tab.childSessions,
    childTrees,
    MAX_LIST_FRAMES,
    { fullUrls },
  );
  return {
    frames: listed.frames,
    count: listed.count,
    ...(listed.truncated ? { truncated: true } : {}),
    ...(listed.urlsShortened ? { urls_shortened: true } : {}),
  };
}

async function captureOopifSnapshot(session, tab, frameTarget) {
  const tabId = tab.id;
  const { frameId, sessionId, child } = frameTarget;
  const startGen =
    session && typeof session.commandGeneration === "number"
      ? session.commandGeneration
      : null;
  const startTabEpoch = tab.domEpoch;
  const startFrameEpoch = child.domEpoch;
  const [snapshot, axTree, shown, frameTree] = await raceWithCancel(
    session,
    startGen,
    withFrameSession(tab, sessionId, frameId, () =>
      Promise.all([
        sendCdp(tabId, "DOMSnapshot.captureSnapshot", {
          computedStyles: ["cursor"],
        }),
        sendCdp(tabId, "Accessibility.getFullAXTree", {}),
        viewportState(tabId),
        sendCdp(tabId, "Page.getFrameTree", {}).catch(() => null),
      ]),
    ),
    "Snapshot cancelled.",
  );
  const boundsByBackend = buildBoundsMap(snapshot);
  const wiredByBackend = buildActionableMap(snapshot);
  const placeholderByBackend = buildPlaceholderMap(snapshot);
  const hrefByBackend = buildHrefMap(snapshot);
  const mainBackends = mainDocumentBackends(snapshot);
  const viewportArg =
    shown && shown.ok ? { rect: visibleRect(shown), mainBackends } : null;
  const built = buildNodes(
    axTree,
    boundsByBackend,
    wiredByBackend,
    viewportArg,
    placeholderByBackend,
    hrefByBackend,
  );
  const extracted = extractSnapshotMediaAndFileInputs(snapshot, built.nodes);
  const nodes =
    extracted !== null
      ? built.nodes.concat(
          extracted.mediaNodes,
          extracted.fileNodes,
          extracted.iframeNodes || [],
        )
      : built.nodes;
  const truncated =
    built.truncated || Boolean(extracted && extracted.truncated);
  if (shown && shown.ok) {
    markOffscreen(nodes, mainBackends, visibleRect(shown));
  }
  for (let i = 0; i < nodes.length; i += 1) {
    delete nodes[i].bounds;
  }
  let iframesOmitted = false;
  let omittedFrames = [];
  let omittedFramesTruncated = false;
  const sameProcessDocs = ((snapshot && snapshot.documents) || []).length;
  if (frameTree && frameTree.frameTree) {
    const cut = collectOmittedFrames(snapshot, frameTree.frameTree);
    omittedFrames = cut.frames;
    omittedFramesTruncated = cut.truncated;
    const totalFrames = countFrames(frameTree.frameTree);
    iframesOmitted = omittedFrames.length > 0 || totalFrames > sameProcessDocs;
  }
  if (
    tab.domEpoch !== startTabEpoch ||
    child.domEpoch !== startFrameEpoch ||
    !tab.childSessions.has(frameId)
  ) {
    throw new Error(
      "The iframe navigated while the snapshot was being taken; take another snapshot.",
    );
  }
  child.lastSnapshotEpoch = child.domEpoch;
  const frameUrl =
    (shown && shown.ok && shown.href) ||
    (frameTree && frameTree.frameTree && frameTree.frameTree.frame.url) ||
    child.url ||
    "";
  const frameTitle =
    (shown && shown.ok && shown.title) ||
    axRootTitle(axTree) ||
    (frameTree && frameTree.frameTree && frameTree.frameTree.frame.name) ||
    "";
  return {
    frameId,
    url: frameUrl,
    title: frameTitle,
    nodes,
    truncated,
    iframesOmitted,
    omittedFrames,
    omittedFramesTruncated,
    ...(shown && shown.ok
      ? {
          viewport: {
            scrollX: shown.scrollX,
            scrollY: shown.scrollY,
            width: shown.width,
            height: shown.height,
            scale: shown.scale,
          },
        }
      : {}),
  };
}

async function captureSameProcessFrameSnapshot(session, tab, frameTarget) {
  const tabId = tab.id;
  const { frameId, frame } = frameTarget;
  const startGen =
    session && typeof session.commandGeneration === "number"
      ? session.commandGeneration
      : null;
  const startEpoch = tab.domEpoch;
  const [rawSnapshot, axTree, info] = await raceWithCancel(
    session,
    startGen,
    Promise.all([
      sendCdp(tabId, "DOMSnapshot.captureSnapshot", {
        computedStyles: ["cursor"],
      }),
      sendCdp(tabId, "Accessibility.getFullAXTree", { frameId }),
      tabInfo(tabId),
    ]),
    "Snapshot cancelled.",
  );
  const snapshot = filterSnapshotToFrame(rawSnapshot, frameId);
  const boundsByBackend = buildBoundsMap(snapshot);
  const wiredByBackend = buildActionableMap(snapshot);
  const placeholderByBackend = buildPlaceholderMap(snapshot);
  const hrefByBackend = buildHrefMap(snapshot);
  const built = buildNodes(
    axTree,
    boundsByBackend,
    wiredByBackend,
    null,
    placeholderByBackend,
    hrefByBackend,
  );
  const extracted = extractSnapshotMediaAndFileInputs(snapshot, built.nodes);
  const nodes =
    extracted !== null
      ? built.nodes.concat(
          extracted.mediaNodes,
          extracted.fileNodes,
          extracted.iframeNodes || [],
        )
      : built.nodes;
  const truncated =
    built.truncated || Boolean(extracted && extracted.truncated);
  for (let i = 0; i < nodes.length; i += 1) {
    delete nodes[i].bounds;
  }
  if (tab.domEpoch !== startEpoch) {
    throw new Error(
      "The page navigated while the snapshot was being taken; take another snapshot.",
    );
  }
  tab.lastSnapshotEpoch = tab.domEpoch;
  return {
    frameId,
    url: (frame && frame.url) || info.url,
    title: axRootTitle(axTree) || (frame && frame.name) || "",
    nodes,
    truncated,
    iframesOmitted: false,
    omittedFrames: [],
    omittedFramesTruncated: false,
  };
}

async function captureSnapshot(session, tabId, args) {
  const tab = tabStateOf(session, tabId);
  await ensureAttached(session, tabId);
  const requestedFrame =
    args && typeof args.frame_id === "string" ? args.frame_id.trim() : "";
  if (requestedFrame) {
    const frameTarget = await resolveFrameTarget(
      session,
      tabId,
      requestedFrame,
    );
    const framePolicy = mergeOriginPolicies(
      managedOriginPolicy,
      args && args.origin_policy,
    );
    if (framePolicy.active) {
      const frameUrl =
        (frameTarget.child && frameTarget.child.url) ||
        (frameTarget.frame && frameTarget.frame.url) ||
        "";
      if (frameUrl && /^https?:\/\//i.test(frameUrl)) {
        const denied = checkOriginPolicy(frameUrl, framePolicy);
        if (denied) {
          throw new Error(denied);
        }
      }
    }
    if (frameTarget.sessionId) {
      return await captureOopifSnapshot(session, tab, frameTarget);
    }
    if (frameTarget.sameProcess) {
      return await captureSameProcessFrameSnapshot(session, tab, frameTarget);
    }
  }
  // The capture runs independent CDP reads concurrently in one wave. A top-frame navigation part
  // way through does not throw -- it silently leaves geometry and AX nodes from document A joined
  // to the url/title (and stamped with the epoch) of document B, and backendNodeIds restart across
  // a cross-process navigation, so a ref minted from A can resolve to an unrelated element in B.
  // The bridge treats a snapshot reply as a NEW baseline rather than a check, so it would adopt
  // that mixed capture as the ref_index of record: the comparison has to happen here.
  const startGen =
    session && typeof session.commandGeneration === "number"
      ? session.commandGeneration
      : null;
  const startEpoch = tab.domEpoch;
  // Fast reuse path for back-to-back read-only snapshot/find calls on an unchanged single-document
  // page: verify via one 2 ms in-page probe that zero DOM or visibility-style mutations, scrolls,
  // resizes, pinches, DPR changes, title changes, or URL changes occurred since the cached capture.
  const cached = tab.lastCapture;
  if (
    cached &&
    cached.epoch === startEpoch &&
    cached.changeCount !== null &&
    cached.sameProcessDocs <= 1 &&
    Date.now() - cached.at <= SNAPSHOT_CACHE_TTL_MS
  ) {
    const probe = await snapshotCacheProbe(tabId);
    if (
      probe &&
      probe.ready === "complete" &&
      probe.count === cached.changeCount &&
      probe.styleCount === cached.styleCount &&
      probe.href === cached.href &&
      probe.title === cached.title &&
      probe.dpr === cached.dpr &&
      probe.sx === cached.scrollX &&
      probe.sy === cached.scrollY &&
      probe.vl === cached.offsetX &&
      probe.vt === cached.offsetY &&
      Math.round(probe.iw) === cached.width &&
      Math.round(probe.ih) === cached.height &&
      probe.vs === cached.scale &&
      tab.domEpoch === startEpoch
    ) {
      tab.lastSnapshotEpoch = tab.domEpoch;
      return { ...cached.result };
    }
  }
  // Single concurrent wave: DOMSnapshot, AX tree, fused viewport+changes state, tab info, and
  // frame tree. Media and hidden file inputs are extracted directly from DOMSnapshot when
  // available, avoiding a second wave of DOM.getDocument / querySelectorAll / describeNode calls.
  // Raced against session.commandGeneration so an incoming {type:"cancel"} aborts a wedged
  // massive-DOM capture promptly instead of leaving the relay waiting until timeout.
  const [snapshot, axTree, vpAndChanges, info, frameTree] =
    await raceWithCancel(
      session,
      startGen,
      Promise.all([
        sendCdp(tabId, "DOMSnapshot.captureSnapshot", {
          // cursor is what tells a styled div apart from scenery; it rides along with the geometry
          // read rather than costing a call of its own.
          computedStyles: ["cursor"],
        }),
        sendCdp(tabId, "Accessibility.getFullAXTree", {}),
        viewportAndChangesState(tabId),
        tabInfo(tabId),
        sendCdp(tabId, "Page.getFrameTree", {}).catch(() => null),
      ]),
      "Snapshot cancelled.",
    );
  const { shown, pageChange } = vpAndChanges;
  const boundsByBackend = buildBoundsMap(snapshot);
  const wiredByBackend = buildActionableMap(snapshot);
  const placeholderByBackend = buildPlaceholderMap(snapshot);
  const hrefByBackend = buildHrefMap(snapshot);
  const mainBackends = mainDocumentBackends(snapshot);
  const viewportArg = shown.ok
    ? { rect: visibleRect(shown), mainBackends }
    : null;
  const built = buildNodes(
    axTree,
    boundsByBackend,
    wiredByBackend,
    viewportArg,
    placeholderByBackend,
    hrefByBackend,
  );
  const extracted = extractSnapshotMediaAndFileInputs(snapshot, built.nodes);
  let nodes;
  let truncated;
  if (extracted !== null) {
    nodes = built.nodes.concat(
      extracted.mediaNodes,
      extracted.fileNodes,
      extracted.iframeNodes || [],
    );
    truncated = built.truncated || extracted.truncated;
  } else {
    // Fallback for minimal mock snapshots that omit DOMSnapshot documents[*].nodes.nodeName.
    const doc = await sendCdp(tabId, "DOM.getDocument", { depth: 0 });
    const rootNodeId = doc && doc.root && doc.root.nodeId;
    const [media, fileInputs] = await Promise.all([
      collectMediaNodes(tabId, built.nodes, rootNodeId),
      collectFileInputs(tabId, built.nodes, rootNodeId),
    ]);
    const withMedia = built.nodes.concat(media.nodes);
    const remainingBudget = Math.max(0, MAX_CAPTURE_NODES - withMedia.length);
    const keptFileInputs =
      fileInputs.nodes.length > remainingBudget
        ? fileInputs.nodes.slice(0, remainingBudget)
        : fileInputs.nodes;
    nodes = withMedia.concat(keptFileInputs);
    truncated =
      built.truncated ||
      media.truncated ||
      fileInputs.truncated ||
      keptFileInputs.length < fileInputs.nodes.length;
  }
  // Where the viewport is, and which elements are wholly outside it: browser_snapshot's viewport
  // filter, browser_find's ordering and the elision of long outlines read these. A capture whose
  // viewport could not be read carries none, and is read as an older extension's.
  if (shown.ok) {
    markOffscreen(nodes, mainBackends, visibleRect(shown));
  }
  // Zero-area nodes were already filtered in axNodeToCapture and offscreen status was already
  // computed above; stripping `bounds` cuts ~45% of wire JSON serialized over native messaging.
  for (let i = 0; i < nodes.length; i += 1) {
    delete nodes[i].bounds;
  }
  // getFullAXTree + DOMSnapshot cover the main frame and its SAME-process subframes.
  // Cross-origin (out-of-process) iframes live in separate targets this single pass does
  // not reach, so their content is absent. Detect that (more frames exist than
  // same-process documents) and flag it, so the model is told the capture is partial
  // instead of concluding those elements do not exist.
  let iframesOmitted;
  let omittedFrames = [];
  let omittedFramesTruncated = false;
  const sameProcessDocs = ((snapshot && snapshot.documents) || []).length;
  if (frameTree && frameTree.frameTree) {
    const cut = collectOmittedFrames(snapshot, frameTree.frameTree);
    omittedFrames = cut.frames;
    omittedFramesTruncated = cut.truncated;
    const totalFrames = countFrames(frameTree.frameTree);
    // Flag omission from either signal: the named http(s) frames, or a frame-count excess
    // (covers non-http frames the URL list intentionally skips).
    iframesOmitted = omittedFrames.length > 0 || totalFrames > sameProcessDocs;
  } else {
    // If the frame tree is unavailable, do not claim completeness we cannot verify.
    iframesOmitted = true;
  }
  if (startGen !== null && session.commandGeneration !== startGen) {
    throw new Error("Snapshot cancelled.");
  }
  if (tab.domEpoch !== startEpoch) {
    throw new Error(
      "The page navigated while the snapshot was being taken; take another snapshot.",
    );
  }
  // Stamp the snapshot ONLY after the capture fully succeeded: a throw in any await above
  // (DOMSnapshot/getFullAXTree/tabInfo) or the generation check just made leaves the stamp
  // untouched, so requireSnapshotTab keeps failing closed on refs the model never received.
  tab.lastSnapshotEpoch = tab.domEpoch; // refs are valid only against the generation captured
  const result = {
    url: info.url,
    title: info.title,
    nodes,
    truncated,
    iframesOmitted,
    omittedFrames,
    omittedFramesTruncated,
    ...(shown.ok
      ? {
          viewport: {
            scrollX: shown.scrollX,
            scrollY: shown.scrollY,
            width: shown.width,
            height: shown.height,
            scale: shown.scale,
          },
        }
      : {}),
  };
  tab.lastCapture =
    shown.ok && pageChange && Number.isFinite(pageChange.count)
      ? {
          epoch: tab.domEpoch,
          at: Date.now(),
          changeCount: pageChange.count,
          styleCount: pageChange.styleCount,
          sameProcessDocs,
          href: shown.href,
          title: shown.title,
          dpr: shown.dpr,
          scrollX: shown.scrollX,
          scrollY: shown.scrollY,
          offsetX: shown.offsetX,
          offsetY: shown.offsetY,
          width: shown.width,
          height: shown.height,
          scale: shown.scale,
          result,
        }
      : null;
  return { ...result };
}

// -- read --------------------------------------------------------------------

// The subframes the read did NOT cover. innerText/outerHTML are properties of the MAIN document,
// so an iframe's content is absent from both -- and for embedded apps (docs viewers, chat
// widgets, payment frames) that is where the content lives. Reporting the omission is what keeps
// a partial read from being read as "the page has nothing on it". http(s) frames are named so the
// model can navigate to one; a frame tree we could not read claims no completeness at all.
async function readOmittedFrames(tabId) {
  let tree;
  try {
    tree = await sendCdp(tabId, "Page.getFrameTree", {});
  } catch (_e) {
    return {
      iframesOmitted: true,
      omittedFrames: [],
      omittedFramesTruncated: false,
    };
  }
  const urls = [];
  // Count the frames structurally rather than inferring from the URL list: a frame with no
  // reportable url (about:blank, srcdoc) still holds content this read did not cover.
  let subframes = 0;
  for (const child of (tree && tree.frameTree && tree.frameTree.childFrames) ||
    []) {
    subframes += countFrames(child);
    collectFrameUrls(child, urls);
  }
  // No same-process document covers a read, so every subframe URL is omitted from it.
  const cut = capFrameUrls(urls, null);
  return {
    iframesOmitted: subframes > 0,
    omittedFrames: cut.frames,
    omittedFramesTruncated: cut.truncated,
  };
}

async function handleRead(session, tabId, args) {
  const format = readFormat(args);
  const scope = readScope(args);
  const { offset, maxChars } = readWindow(args);
  await ensureAttached(session, tabId);
  const tab = tabStateOf(session, tabId);
  const requestedFrame =
    args && typeof args.frame_id === "string" ? args.frame_id.trim() : "";
  const frameTarget = requestedFrame
    ? await resolveFrameTarget(session, tabId, requestedFrame)
    : null;
  const runRead = async () => {
    const startEpoch = tab.domEpoch;
    const startFrameEpoch =
      frameTarget && frameTarget.child ? frameTarget.child.domEpoch : 0;
    if (scope === "ref") {
      requireSnapshotTab(
        session,
        tabId,
        frameTarget ? frameTarget.frameId : "",
      );
    }
    const callArgs = [
      format,
      scope,
      scope === "selector" ? args.selector : "",
      offset,
      maxChars,
      PRESENCE_IDS,
      Boolean(args && args.all === true),
    ];
    let contextId;
    if (frameTarget && frameTarget.sameProcess && scope !== "ref") {
      const world = await sendCdp(
        tabId,
        "Page.createIsolatedWorld",
        {
          frameId: frameTarget.frameId,
          worldName: "chrome_control_mcp_read",
        },
        null,
      );
      contextId = world && world.executionContextId;
    }
    const evalParams = {
      expression:
        "(" +
        pageReadFn.toString() +
        ").apply(null, " +
        JSON.stringify(callArgs) +
        ")",
      returnByValue: true,
    };
    if (typeof contextId === "number") {
      evalParams.contextId = contextId;
    }
    const readPromise =
      scope === "ref"
        ? resolveNodeObjectId(tabId, args.backendNodeId).then((objectId) =>
            sendCdp(tabId, "Runtime.callFunctionOn", {
              objectId,
              functionDeclaration: pageReadFn.toString(),
              arguments: callArgs.map((value) => ({ value })),
              returnByValue: true,
            }),
          )
        : sendCdp(tabId, "Runtime.evaluate", evalParams);
    // Overlap tabInfo and Page.getFrameTree with the page read so all three complete in 1 wave.
    const [res, prefetchedInfo, frames] = await Promise.all([
      readPromise,
      tabInfo(tabId).catch(() => null),
      frameTarget && frameTarget.sameProcess
        ? Promise.resolve({
            iframesOmitted: false,
            omittedFrames: [],
            omittedFramesTruncated: false,
          })
        : readOmittedFrames(tabId),
    ]);
    const value = res && res.result ? res.result.value : null;
    if (value && value.missing === true) {
      throw new Error(
        "No element matches the selector " +
          JSON.stringify(args.selector) +
          "; check it, or read by ref from browser_find.",
      );
    }
    if (
      !res ||
      res.exceptionDetails ||
      !value ||
      typeof value.content !== "string" ||
      !Number.isInteger(value.total)
    ) {
      throw new Error(
        "Could not read the page content; take a fresh snapshot and try again.",
      );
    }
    if (
      scope === "ref" &&
      (tab.domEpoch !== startEpoch ||
        (frameTarget &&
          frameTarget.child &&
          frameTarget.child.domEpoch !== startFrameEpoch))
    ) {
      throw new Error(
        "The page navigated while reading the element; take a fresh snapshot and try again.",
      );
    }
    const info =
      prefetchedInfo && tab.domEpoch === startEpoch
        ? prefetchedInfo
        : await tabInfo(tabId);
    const isSubframe = Boolean(frameTarget && !frameTarget.isRoot);
    const frameUrl = isSubframe
      ? (typeof value.url === "string" && value.url) ||
        (frameTarget.child && frameTarget.child.url) ||
        (frameTarget.frame && frameTarget.frame.url) ||
        info.url
      : info.url;
    const frameTitle = isSubframe
      ? typeof value.title === "string"
        ? value.title
        : ""
      : info.title;
    const effectiveScope = isSubframe && scope === "page" ? "frame" : scope;
    const reply = {
      format,
      content: value.content,
      truncated: value.total > offset + value.content.length,
      offset,
      total: value.total,
      scope: effectiveScope,
      url: frameUrl,
      title: frameTitle,
      ...(frameTarget && frameTarget.frameId
        ? { frame_id: frameTarget.frameId }
        : {}),
      iframesOmitted: frames.iframesOmitted,
      omittedFrames: frames.omittedFrames,
      omittedFramesTruncated: frames.omittedFramesTruncated,
    };
    if (typeof value.matched === "number") {
      reply.matched = value.matched;
      if (typeof value.visible_matched === "number") {
        reply.visible_matched = value.visible_matched;
      }
    }
    if (value.closed_shadow_roots_possible === true) {
      reply.shadow_roots_closed_possible = true;
    }
    if (
      format === "text" &&
      (value.total === 0 || (scope === "main" && value.total < 40)) &&
      (value.total === 0 ||
        tab.inflightRequests.size > 0 ||
        (value.readyState && value.readyState !== "complete"))
    ) {
      reply.note =
        scope === "main"
          ? "Main region is empty or minimal; the page may still be rendering (try browser_wait_for)."
          : "Page text is empty; the page may still be rendering (try browser_wait_for).";
    }
    return reply;
  };
  if (frameTarget && frameTarget.sessionId) {
    return await withFrameSession(
      tab,
      frameTarget.sessionId,
      frameTarget.frameId,
      runRead,
    );
  }
  return await runRead();
}

// -- screenshot (vision): a PNG of the active tab over CDP --------------------
//
// Page.captureScreenshot rasterizes at the browser level (no getUserMedia / display
// prompt, no OS screen capture), so it sees only the tab -- never other windows or the
// desktop. full_page uses captureBeyondViewport with a clip sized to the document, capped
// at the Skia edge limit. The base64 PNG rides back in the reply payload; the bridge caps
// its size and returns it as an MCP image content block.
// The live tab's render fingerprint in one evaluate: devicePixelRatio (the display's scale times
// the browser zoom, so below 1 on a zoomed-out page), the visual viewport's pinch scale and its
// offset inside the layout viewport, the scroll offset, the document URL, and the layout viewport
// size. dpr bounds the screenshot clip in the DEVICE pixels Skia rasters, and the whole tuple
// binds a screenshot to the exact render a later coordinate click must match. The viewport size
// is part of it because browser_emulate can relay the whole page out at a new width/height
// without moving href, dpr, or scroll; the pinch is part of it because a trackpad pinch moves
// every pixel on screen without moving any of those.
// `ok` is false when the page could not be read: callers must fail closed on it rather than
// trust the placeholder values, so that two failed reads (shot + click) can never compare
// equal and wave a blind coordinate click through.
async function viewportState(tabId) {
  const res = await sendCdp(tabId, "Runtime.evaluate", {
    expression:
      "({dpr: window.devicePixelRatio, sx: window.scrollX, sy: window.scrollY, href: location.href," +
      " title: document.title, iw: window.innerWidth, ih: window.innerHeight," +
      " vs: visualViewport.scale, vl: visualViewport.offsetLeft, vt: visualViewport.offsetTop})",
    returnByValue: true,
  }).catch(() => null);
  const v = res && res.result && res.result.value ? res.result.value : null;
  // A scroll offset or pinch the page did not report is not zero: taken as zero, it would move
  // every hit test and coordinate conversion onto whatever sits at the unscrolled, unpinched spot.
  if (
    !v ||
    typeof v.href !== "string" ||
    !Number.isFinite(v.dpr) ||
    v.dpr <= 0 ||
    !Number.isFinite(v.iw) ||
    !Number.isFinite(v.ih) ||
    v.iw <= 0 ||
    v.ih <= 0 ||
    !Number.isFinite(v.sx) ||
    !Number.isFinite(v.sy) ||
    !Number.isFinite(v.vs) ||
    v.vs <= 0 ||
    !Number.isFinite(v.vl) ||
    !Number.isFinite(v.vt)
  ) {
    return {
      ok: false,
      dpr: 1,
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      scrollX: 0,
      scrollY: 0,
      href: "",
      title: "",
      width: 0,
      height: 0,
    };
  }
  return {
    ok: true,
    dpr: v.dpr,
    scale: v.vs,
    offsetX: v.vl,
    offsetY: v.vt,
    scrollX: v.sx,
    scrollY: v.sy,
    href: v.href,
    title: typeof v.title === "string" ? v.title : "",
    width: Math.round(v.iw),
    height: Math.round(v.ih),
  };
}

// A tab Chrome is not drawing -- in the background, in a minimized window, under another window --
// composites about once a second, and every step that waits on a frame waits for that tick: an
// input event's acknowledgement, a wheel's scroll animation and its scrollend, hover styles.
// Measured on Linux (Chrome for Testing 153) in an agent's background tab: a hover 1,056 ms, a
// click straight after a scroll 1,057 ms, a scroll by ref 2,036-3,092 ms -- the time spent inside
// Input.dispatchMouseEvent waiting for its acknowledgement, and then waiting for scrollend. With a
// screencast of the smallest frame running while the command acts, the same steps took 51 ms,
// 51 ms and 76-101 ms, at about two frames a command. The page still reports itself hidden;
// nothing it can observe changes.
//
// One cast per tab, shared by whatever overlaps on it. A tab a recording is filming is left alone:
// the recording's own screencast already composites it, and starting another would replace its
// frame size while stopping one would end the video.
const framesForced = new Map(); // tabId -> { count, started, stopping, idleTimer }
let warmFramesLeaseMs = WARM_FRAMES_LEASE_MS;

export function setWarmFramesLeaseMs(ms) {
  warmFramesLeaseMs = Math.max(0, Number(ms) || 0);
}

function tabIsRecorded(tabId) {
  for (const session of sessions) {
    if (session.recording && session.recording.tabId === tabId) {
      return true;
    }
  }
  for (const session of pendingLeases.values()) {
    if (session.recording && session.recording.tabId === tabId) {
      return true;
    }
  }
  return false;
}

function stopFramesEntry(tabId, entry) {
  if (entry.idleTimer !== null) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }
  if (!entry.stopping) {
    entry.stopping = entry.started
      .then((on) =>
        on && !tabIsRecorded(tabId)
          ? sendCdp(tabId, "Page.stopScreencast", {}, null).catch(
              () => undefined,
            )
          : undefined,
      )
      .finally(() => {
        if (framesForced.get(tabId) === entry) {
          framesForced.delete(tabId);
        }
      });
  }
  return entry.stopping;
}

async function stopWarmFrames(tabId, { sendStop = true } = {}) {
  const entry = framesForced.get(tabId);
  if (!entry) {
    return;
  }
  if (entry.idleTimer !== null) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }
  if (!sendStop) {
    if (framesForced.get(tabId) === entry) {
      framesForced.delete(tabId);
    }
    return;
  }
  if (entry.count === 0) {
    await stopFramesEntry(tabId, entry);
  }
}

// Run fn while the tab is kept compositing, and stop the cast once nothing on the tab needs it.
// When `warm` is true (interactive command dispatch), keep the 1x1 cast alive briefly after
// success so back-to-back click/type/scroll/screenshot commands skip repeated start/stop cycles;
// errors, recordings, and detaches stop it immediately. A browser that refuses the cast runs fn
// all the same, at the slower pace.
async function withFrames(tabId, fn, { warm = false } = {}) {
  if (tabIsRecorded(tabId)) {
    return fn();
  }
  let entry = framesForced.get(tabId);
  if (entry && !entry.stopping) {
    if (entry.idleTimer !== null) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
  } else {
    // A cast still being stopped is let finish first, or its stop would land after this start.
    const prior = entry ? entry.stopping : Promise.resolve();
    entry = { count: 0, started: null, stopping: null, idleTimer: null };
    framesForced.set(tabId, entry);
    entry.started = prior
      .then(() =>
        sendCdp(tabId, "Page.startScreencast", FRAME_FORCING_SCREENCAST, null),
      )
      .then(
        () => true,
        () => false,
      );
  }
  entry.count += 1;
  await entry.started;
  let failed = false;
  try {
    return await fn();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    entry.count -= 1;
    if (entry.count === 0 && !entry.stopping) {
      if (
        warm &&
        !failed &&
        warmFramesLeaseMs > 0 &&
        framesForced.get(tabId) === entry &&
        !tabIsRecorded(tabId)
      ) {
        const leased = entry;
        leased.idleTimer = setTimeout(() => {
          leased.idleTimer = null;
          if (
            leased.count === 0 &&
            !leased.stopping &&
            framesForced.get(tabId) === leased
          ) {
            void stopFramesEntry(tabId, leased);
          }
        }, warmFramesLeaseMs);
        if (leased.idleTimer && typeof leased.idleTimer.unref === "function") {
          leased.idleTimer.unref();
        }
      } else {
        await stopFramesEntry(tabId, entry);
      }
    }
  }
}

// Whether this tab is active in a non-minimized window and whether that window is focused.
// Only a compositing tab answers a plain Page.captureScreenshot; an unfocused window sitting
// occluded behind an IDE often pauses compositing, so it gets a short deadline before falling
// back to frame-forcing.
async function tabScreenState(tabId) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || !tab.active) {
    return { onScreen: false, focused: false };
  }
  const home = await chrome.windows.get(tab.windowId).catch(() => null);
  const onScreen = Boolean(home) && home.state !== "minimized";
  return { onScreen, focused: onScreen && home.focused !== false };
}

// Is this tab the one Chrome is actually drawing? Only the active tab of a window that is not
// minimized composites, and only a compositing tab answers a plain capture. Unknowable state
// (the tab or window is gone from under us) counts as not on screen: the forced path works
// either way, where the plain one can wait forever.
export async function tabIsOnScreen(tabId) {
  return (await tabScreenState(tabId)).onScreen;
}

// Capture the tab, forcing the frames Chrome needs when it is not drawing the tab itself. An
// on-screen tab is captured directly and falls back if that does not answer -- a window can be
// fully covered by another, which stops its frames as surely as a background tab does, and
// nothing in the extension can see that from here.
async function captureScreenshotWithFrames(tabId, params) {
  const active = framesForced.get(tabId);
  if (active && !active.stopping) {
    // Warm compositor lease is already running from a recent input command: reuse it directly to
    // avoid the unfocused-window capture timeout and redundant start/stopScreencast round-trips.
    const warm = await withFrames(
      tabId,
      () =>
        raceDeadline(
          sendCdp(tabId, "Page.captureScreenshot", params),
          FORCED_CAPTURE_DEADLINE_MS,
        ),
      { warm: true },
    );
    if (warm.timedOut) {
      throw new Error(
        "The screenshot timed out: the tab produced no frame within " +
          FORCED_CAPTURE_DEADLINE_MS / 1000 +
          " s. A tab whose window is minimized cannot be captured; restore the window, or use " +
          "browser_read for the page's text.",
      );
    }
    return warm.value;
  }
  const screen = await tabScreenState(tabId);
  if (screen.onScreen) {
    const deadline = screen.focused
      ? ON_SCREEN_CAPTURE_DEADLINE_MS
      : UNFOCUSED_CAPTURE_DEADLINE_MS;
    const direct = await raceDeadline(
      sendCdp(tabId, "Page.captureScreenshot", params),
      deadline,
    );
    if (!direct.timedOut) {
      return direct.value;
    }
  }
  // The cast ends with the capture (withFrames stops it): a cast left running keeps compositing a
  // tab nobody is looking at. On a tab a recording is filming, the recording's own cast serves,
  // and is neither restarted at a single pixel nor stopped from here -- which once ended the video.
  const forced = await withFrames(tabId, () =>
    raceDeadline(
      sendCdp(tabId, "Page.captureScreenshot", params),
      FORCED_CAPTURE_DEADLINE_MS,
    ),
  );
  if (forced.timedOut) {
    throw new Error(
      "The screenshot timed out: the tab produced no frame within " +
        FORCED_CAPTURE_DEADLINE_MS / 1000 +
        " s. A tab whose window is minimized cannot be captured; restore the window, or use " +
        "browser_read for the page's text.",
    );
  }
  return forced.value;
}

// Resolve the element's top-level viewport quad for browser_screenshot ref=..., translating
// OOPIF element coordinates through any enclosing iframe owners so Page.captureScreenshot
// always runs on the top-level target instead of failing inside a child OOPIF session.
async function resolveScreenshotZoomQuad(session, tab, tabId, args) {
  const requestedFrame =
    args && typeof args.frame_id === "string" ? args.frame_id.trim() : "";
  if (requestedFrame) {
    const frameTarget = await resolveFrameTarget(
      session,
      tabId,
      requestedFrame,
    );
    enforceFrameOriginPolicy(frameTarget, args);
    if (frameTarget.sessionId) {
      requireSnapshotTab(session, tabId, frameTarget.frameId);
      const localQuad = await withFrameSession(
        tab,
        frameTarget.sessionId,
        frameTarget.frameId,
        () => boxModelQuad(tabId, args.backendNodeId),
      );
      if (!localQuad) {
        throw new Error(
          "The element is not laid out (hidden or gone); take a fresh snapshot.",
        );
      }
      const offset = await resolveFrameViewportOffset(
        tab,
        tabId,
        frameTarget.frameId,
      );
      if (!offset.ok) {
        throw new Error(
          "Could not locate the element's iframe in the page viewport; take a fresh snapshot.",
        );
      }
      const topQuad = translateQuadToTopViewport(localQuad, offset.boxes);
      if (!topQuad) {
        throw new Error(
          "The element is off screen; bring it into view (browser_reveal or browser_scroll) " +
            "and zoom again.",
        );
      }
      return topQuad;
    }
  }
  requireSnapshotTab(session, tabId);
  const quad = await boxModelQuad(tabId, args.backendNodeId);
  if (!quad) {
    throw new Error(
      "The element is not laid out (hidden or gone); take a fresh snapshot.",
    );
  }
  return quad;
}

async function handleScreenshot(session, tabId, args) {
  const tab = tabStateOf(session, tabId);
  await ensureAttached(session, tabId);
  const startEpoch = tab.domEpoch;
  const request = screenshotRequest(args);
  const fullPage = request.fullPage;
  const presentation = request.purpose === "presentation";
  const outputMime = "image/" + request.format;
  const includeControlOverlay = Boolean(
    args && args.include_control_overlay === true,
  );
  // A zoom to an element takes its box where it stands: a screenshot never moves the page (it is
  // a read-only tool), so an element off screen is reported as such rather than scrolled to.
  let zoomQuad = null;
  if (request.byRef) {
    zoomQuad = await resolveScreenshotZoomQuad(session, tab, tabId, args);
  }
  // Run independent pre-capture queries in parallel (layout metrics, viewport state, tab info,
  // and hiding the control overlay) to eliminate 2-3 serial round-trips before rasterization.
  const wantMetrics =
    fullPage || (!presentation && !zoomQuad && !request.zoomRegion);
  const [metrics, state, hidden, prefetchedInfo] = await Promise.all([
    wantMetrics
      ? sendCdp(tabId, "Page.getLayoutMetrics", {}).catch(() => null)
      : Promise.resolve(null),
    viewportState(tabId),
    includeControlOverlay
      ? Promise.resolve(true)
      : setPresenceVisible(tabId, false),
    tabInfo(tabId).catch(() => null),
  ]);
  const viewK = state.ok ? viewFactor(state) : 1;
  const pageZoom =
    metrics && metrics.cssVisualViewport && metrics.cssVisualViewport.zoom;
  // On unpinched 100%-zoom integer-DPR HiDPI viewports that fit within VIEW_MAX_EDGE_PX (e.g.
  // 2x Retina 1440x900), let Chrome scale and encode directly in Skia via clip.scale instead of
  // pulling a full-resolution PNG through JS base64 + OffscreenCanvas. Fractional DPRs and wide
  // clamped viewports keep reshapePng so unpinched and pinched dimensions match to the exact pixel.
  const directNativeScaled =
    !presentation &&
    !fullPage &&
    !zoomQuad &&
    !request.zoomRegion &&
    state.ok &&
    viewK < 1 &&
    Number.isInteger(state.dpr) &&
    state.width <= VIEW_MAX_EDGE_PX &&
    state.height <= VIEW_MAX_EDGE_PX &&
    Math.abs(state.scale - 1) <= 0.001 &&
    pageZoom > 0 &&
    Math.abs(pageZoom - 1) <= 0.001;
  const directLossy =
    !presentation &&
    !zoomQuad &&
    !request.zoomRegion &&
    !fullPage &&
    request.format !== "png" &&
    state.ok &&
    viewK >= 1;
  const directNative = directNativeScaled || directLossy;
  const params = {
    format: directNative ? request.format : "png",
    captureBeyondViewport: fullPage,
    ...(presentation ? {} : { optimizeForSpeed: true }),
    ...(directNative && request.format !== "png"
      ? { quality: request.quality }
      : {}),
  };
  if (directNativeScaled) {
    params.clip = {
      x: state.scrollX,
      y: state.scrollY,
      width: state.width,
      height: state.height,
      scale: viewK,
    };
  }
  const clipped = { applied: false };
  let restorePresence = Promise.resolve(true);
  let res;
  try {
    if (fullPage) {
      // The document's size in CSS px. cssContentSize is TRUNCATED to whole pixels (Chrome reports
      // 1876 for a 1876.8px document), which cuts the last device row off a page whose height is
      // fractional; the device-pixel contentSize over the page's dpr is the exact size (measured
      // equal to the root element's getBoundingClientRect at 1.25x, 2x at 110%, 1.5x at 67%, and 1x
      // at 33%). Without the metrics there is no document-sized clip, and the capture would silently
      // fall back to captureBeyondViewport with no bounds -- a different image than the full page
      // that was asked for, returned as though it were it.
      const device = metrics && metrics.contentSize;
      const zoom =
        metrics && metrics.cssVisualViewport && metrics.cssVisualViewport.zoom;
      if (
        !state.ok ||
        !device ||
        !(device.width > 0) ||
        !(device.height > 0) ||
        !(zoom > 0)
      ) {
        throw new Error(
          "Cannot capture the full page: the browser did not report the document's layout metrics.",
        );
      }
      // Capturing beyond the viewport relays the page out at its full size and back, and a pinch
      // does not survive it: Chrome returns the page at 1x with the pinch's vertical offset folded
      // into the scroll and its horizontal offset gone (measured: 1.7x at (123.6, 82.2) came back
      // 1x, scrolled 82px further). Nothing puts the pinch's offset back, so on a tab the user has
      // pinched this would undo their zoom and move their page. A desktop pinch never goes below
      // 1x; the thousandth is float noise.
      if (Math.abs(state.scale - 1) > 0.001) {
        throw new Error(
          "The page is pinch-zoomed (" +
            state.scale.toFixed(2) +
            "x), and a full-page screenshot would reset that zoom and move the page. Take a " +
            "viewport screenshot (full_page: false) instead.",
        );
      }
      const contentWidth = device.width / state.dpr;
      const contentHeight = device.height / state.dpr;
      // Chrome reads the clip in DIPs -- CSS px times the browser zoom -- not CSS px: a clip of the
      // document's CSS size captured twice the document at 50% zoom and cut it short at 110%. It
      // also truncates the clip to whole DIPs before scaling it (a 1876.8 clip captured 1876), so
      // round UP: the image holds the whole document and less than one DIP of the page's background
      // past its end. The thousandth absorbs the float noise of a dpr like 2.200000047683716, which
      // would otherwise round an exact size up a whole pixel.
      const wholeDips = (css) => Math.ceil(css * zoom - 0.001);
      // Bound the clip so the DEVICE raster (DIPs x the display's scale) stays within Skia's 16384
      // cap; a plain clamp would let a tall page overflow the surface and fail the capture on any
      // scaled display (Windows scaling, Retina).
      const displayScale = state.dpr / zoom;
      const maxDipEdge = Math.max(
        1,
        Math.floor(MAX_SHOT_EDGE_PX / displayScale),
      );
      params.clip = {
        x: 0,
        y: 0,
        width: Math.min(wholeDips(contentWidth), maxDipEdge),
        height: Math.min(wholeDips(contentHeight), maxDipEdge),
        scale: 1,
      };
      // A document taller (or wider) than Skia's raster cap is CLIPPED, and the image then shows
      // the top slice of a long page. Say so: the model otherwise reasons about "the full page"
      // from a fraction of it. The sizes are the document's and the capture's, in CSS px.
      clipped.applied =
        wholeDips(contentWidth) > maxDipEdge ||
        wholeDips(contentHeight) > maxDipEdge;
      clipped.content_width = Math.round(contentWidth);
      clipped.content_height = Math.round(contentHeight);
      clipped.captured_width = Math.round(params.clip.width / zoom);
      clipped.captured_height = Math.round(params.clip.height / zoom);
    }
    res = await captureScreenshotWithFrames(tabId, params);
  } finally {
    if (!includeControlOverlay) {
      // Overlap restoring the overlay with post-capture reshapePng/validation, awaiting it before
      // handleScreenshot returns or throws.
      restorePresence = setPresenceVisible(tabId, true);
    }
  }
  let shaped;
  let factor = 1;
  let zoom = null;
  try {
    const captured = res && typeof res.data === "string" ? res.data : "";
    if (!captured) {
      throw new Error("Screenshot capture returned no image data.");
    }
    // Shaped for its purpose: a view at one image pixel per CSS pixel within its cap, a zoom at up
    // to the device's pixels, a presentation untouched. factor is the view's image pixels per
    // device pixel, which browser_click_at reads coordinates back through.
    if (directNative) {
      factor = viewK;
      if (request.format === "png") {
        const capturedSize = pngSize(base64ToBytes(captured.slice(0, 64)));
        if (!capturedSize) {
          throw new Error(
            "Screenshot capture returned an image that is not a PNG.",
          );
        }
        shaped = {
          data: captured,
          width: capturedSize.width,
          height: capturedSize.height,
        };
      } else {
        shaped = {
          data: captured,
          width: Math.round(state.width * state.dpr * viewK),
          height: Math.round(state.height * state.dpr * viewK),
        };
      }
    } else {
      const capturedSize = pngSize(base64ToBytes(captured.slice(0, 64)));
      if (!capturedSize) {
        throw new Error(
          "Screenshot capture returned an image that is not a PNG.",
        );
      }
      if (zoomQuad || request.zoomRegion) {
        if (!state.ok) {
          throw new Error(
            "Cannot zoom the screenshot: the browser did not report the page's viewport geometry.",
          );
        }
        const k = viewK;
        let region = request.zoomRegion;
        if (zoomQuad) {
          // The element's box, from visual-viewport CSS px into view-screenshot px.
          const per = state.dpr * state.scale * k;
          const xs = [zoomQuad[0], zoomQuad[2], zoomQuad[4], zoomQuad[6]];
          const ys = [zoomQuad[1], zoomQuad[3], zoomQuad[5], zoomQuad[7]];
          const left = Math.min(...xs) * per;
          const top = Math.min(...ys) * per;
          region = {
            x: left,
            y: top,
            width: Math.max(...xs) * per - left,
            height: Math.max(...ys) * per - top,
          };
        }
        const crop = zoomCrop(
          region,
          k,
          capturedSize.width,
          capturedSize.height,
        );
        if (!crop && zoomQuad) {
          throw new Error(
            "The element is off screen; bring it into view (browser_reveal or browser_scroll) " +
              "and zoom again.",
          );
        }
        if (!crop) {
          throw new Error(
            "The zoom region (" +
              [region.x, region.y, region.width, region.height]
                .map((n) => Math.round(n))
                .join(", ") +
              ") is outside the " +
              Math.round(capturedSize.width * k) +
              "x" +
              Math.round(capturedSize.height * k) +
              " screenshot.",
          );
        }
        shaped = await reshapePng(
          captured,
          crop,
          presentation ? 1 : zoomFactor(crop),
          outputMime,
          request.quality / 100,
        );
        const clippedEdges = [];
        if (zoomQuad) {
          const viewW = capturedSize.width * k;
          const viewH = capturedSize.height * k;
          if (region.y < -1) {
            clippedEdges.push("top");
          }
          if (region.y + region.height > viewH + 1) {
            clippedEdges.push("bottom");
          }
          if (region.x < -1) {
            clippedEdges.push("left");
          }
          if (region.x + region.width > viewW + 1) {
            clippedEdges.push("right");
          }
        }
        zoom = {
          x: Math.round(crop.x * k),
          y: Math.round(crop.y * k),
          width: Math.round(crop.width * k),
          height: Math.round(crop.height * k),
          pixels_per_screenshot_pixel:
            Math.round((shaped.width / (crop.width * k)) * 100) / 100,
          ...(clippedEdges.length > 0
            ? { clipped: true, clipped_edges: clippedEdges }
            : {}),
        };
      } else if (presentation) {
        shaped = {
          data: captured,
          width: capturedSize.width,
          height: capturedSize.height,
        };
      } else {
        factor = fullPage
          ? fullPageViewFactor(
              state.dpr,
              capturedSize.width,
              capturedSize.height,
            )
          : viewK;
        shaped = await reshapePng(
          captured,
          null,
          factor,
          outputMime,
          request.quality / 100,
        );
      }
    }
  } finally {
    await restorePresence;
  }
  const data = shaped.data;
  if (data.length > MAX_SHOT_BASE64) {
    throw new Error(
      fullPage
        ? "The captured image is too large to return; capture the viewport instead of the full page."
        : "The captured image is too large to return; reduce the window or the page's zoom.",
    );
  }
  // Bind a view of the viewport or the page to the exact render, so a later browser_click_at can
  // convert with the same dpr and factor and refuse if the tab, dpr, scroll, or document moved.
  // Only when the fingerprint was read successfully; otherwise no binding, so a coordinate click
  // fails closed ("no current screenshot") rather than trusting placeholder values. A zoom and a
  // presentation are other images: the coordinates stay those of the last view.
  if (!presentation && !zoom) {
    tab.lastShot =
      state.ok && tab.domEpoch === startEpoch
        ? {
            tabId,
            fullPage,
            dpr: state.dpr,
            scale: state.scale,
            factor,
            offsetX: state.offsetX,
            offsetY: state.offsetY,
            scrollX: state.scrollX,
            scrollY: state.scrollY,
            href: state.href,
            width: state.width,
            height: state.height,
            epoch: startEpoch,
          }
        : null;
  }
  const info =
    prefetchedInfo && tab.domEpoch === startEpoch
      ? prefetchedInfo
      : await tabInfo(tabId);
  // Dimensions are read authoritatively from the PNG header on the bridge side, so they
  // reflect the real device pixels regardless of dpr/clip. What the header cannot show is that a
  // full-page capture was CUT to the raster cap -- the image looks whole -- so the document's own
  // size rides along whenever the clamp bit.
  const payload = {
    data,
    mimeType: outputMime,
    url: info.url,
    title: info.title,
    // What the image HOLDS, not what was asked for: a hide that did not take leaves the frame,
    // badge, and cursor in the capture, and saying otherwise would describe an image nobody took.
    control_overlay_included: includeControlOverlay || !hidden,
    purpose: request.purpose,
  };
  if (zoom) {
    payload.zoom = zoom;
  }
  if (clipped.applied) {
    payload.clipped = true;
    payload.content_width = clipped.content_width;
    payload.content_height = clipped.content_height;
    payload.captured_width = clipped.captured_width;
    payload.captured_height = clipped.captured_height;
  }
  return payload;
}

// -- input: browser-level injection (the user's OS cursor is never touched) ---
//
// Every action here is driven by the assistant through the code-verified bridge and
// gated by the app's confirmation policy before it arrives; a page can neither initiate
// input nor supply the target (backendNodeId comes from our own validated snapshot,
// text/keys from the model). Actions are dispatched over CDP Input, so they land in the
// page at the browser level and the user's real mouse/keyboard are untouched.

async function resolveActionPoint(tabId, backendNodeId, opts = {}) {
  return (await resolveActionTarget(tabId, backendNodeId, null, opts)).point;
}

async function settleScroll(tabId, flushFrameMs = 250) {
  const compositing = framesForced.has(tabId) || tabIsRecorded(tabId);
  let previous = null;
  let flushedFrame = false;
  for (let poll = 0; poll < SCROLL_SETTLE_POLLS; poll += 1) {
    const read = await sendCdp(tabId, "Runtime.evaluate", {
      expression:
        "(function(){var v=window.visualViewport;" +
        "return [window.scrollX, window.scrollY, v.offsetLeft, v.offsetTop];})()",
      returnByValue: true,
    }).catch(() => null);
    const now = read && read.result ? read.result.value : null;
    // A page that will not answer where it is cannot be waited for; the caller's own guards
    // (the on-screen check, and the hit test before a scroll) still apply.
    if (!Array.isArray(now)) {
      return;
    }
    if (previous && now.every((value, index) => value === previous[index])) {
      return;
    }
    previous = now;
    if (compositing && !flushedFrame && flushFrameMs > 0) {
      // Wait for one animation frame on the first settle step while withFrames keeps the tab
      // compositing: Blink dispatches pending window/visualViewport scroll events before
      // requestAnimationFrame callbacks, so agreeing across that frame proves both that an
      // instant scroll stopped and that scroll-driven DOM updates ran. Capped once by flushFrameMs
      // so pointer/scroll actions stay responsive while clicks wait for scroll-driven DOM updates.
      flushedFrame = true;
      const capMs = Math.max(1, Math.round(flushFrameMs));
      await raceDeadline(
        sendCdp(tabId, "Runtime.evaluate", {
          expression:
            `new Promise(function(resolve){var done=false;function fin(){if(!done){done=true;resolve(true);}}` +
            `requestAnimationFrame(fin);setTimeout(fin,${capMs});})`,
          awaitPromise: true,
          returnByValue: true,
          timeout: capMs + 50,
        }).catch(() => null),
        capMs + 25,
      );
    } else {
      await pageDelay(tabId, SCROLL_SETTLE_STEP_MS).catch(() => {});
    }
  }
}

// Wait for a scroll to start, and then for it to finish; answer with the offsets last read.
//
// settleScroll alone cannot serve here: it waits for the offsets to stop changing, and before a
// scroll has begun they already have -- its first two reads agree and it returns at once, having
// measured nothing. So the start is waited for first, and only then the rest.
async function awaitScrollStart(tabId, x, y, before) {
  const giveUp = Date.now() + SCROLL_START_GRACE_MS;
  let latest = before;
  while (Date.now() < giveUp) {
    await pageDelay(tabId, SCROLL_SETTLE_STEP_MS).catch(() => {});
    latest = await scrollOffsets(tabId, x, y).catch(() => latest);
    if (scrollMovedFn(before, latest)) {
      await settleScroll(tabId);
      return await scrollOffsets(tabId, x, y).catch(() => latest);
    }
  }
  return latest; // the grace expired with nothing moving: the wheel never landed
}

async function whollyInView(tabId, backendNodeId, existingObjectId = null) {
  let objectId = existingObjectId;
  if (!objectId) {
    const resolved = await sendCdp(tabId, "DOM.resolveNode", {
      backendNodeId,
      objectGroup: CDP_OBJECT_GROUP,
    }).catch(() => null);
    objectId = resolved && resolved.object && resolved.object.objectId;
  }
  if (!objectId) {
    return { inView: false, view: null, objectId: null };
  }
  const answer = await sendCdp(tabId, "Runtime.callFunctionOn", {
    objectId,
    functionDeclaration: whollyInViewFn.toString(),
    arguments: [{ value: true }],
    returnByValue: true,
  }).catch(() => null);
  const value = answer && answer.result ? answer.result.value : null;
  if (value && typeof value === "object") {
    return {
      inView: value.inView === true,
      view: value.view && value.view.ok ? value.view : null,
      objectId,
    };
  }
  return { inView: value === true, view: null, objectId };
}

// Scroll the element into view and return its content quad, centre point, viewport state, and
// resolved objectId so callers (occlusionAt, handleType, handleSelect, handleScroll) can reuse
// them without redundant DOM.resolveNode / viewportState round-trips.
async function resolveActionTarget(
  tabId,
  backendNodeId,
  existingObjectId = null,
  opts = {},
) {
  if (typeof backendNodeId !== "number") {
    throw new Error(
      "This action needs a valid element ref from the latest snapshot.",
    );
  }
  // An element already wholly on screen is not scrolled, and so not waited on to settle: that
  // settle's page-timed pause was 24 of the ~30 ms a click on a visible element spent in the page.
  const check = await whollyInView(tabId, backendNodeId, existingObjectId);
  let view = check.view;
  if (!check.inView) {
    view = null;
    await sendCdp(tabId, "DOM.scrollIntoViewIfNeeded", { backendNodeId }).catch(
      () => {},
    );
    await settleScroll(
      tabId,
      typeof opts.flushFrameMs === "number" ? opts.flushFrameMs : 250,
    );
  }
  // Overlap DOM.getBoxModel with viewportState whenever whollyInView did not already return view.
  const viewPromise = view ? Promise.resolve(view) : viewportState(tabId);
  viewPromise.catch(() => {});
  let model;
  try {
    model = await sendCdp(tabId, "DOM.getBoxModel", { backendNodeId });
  } catch (error) {
    throw new Error(
      "The element is not laid out (hidden or gone); take a fresh snapshot.",
      { cause: error },
    );
  }
  const quad = model && model.model && model.model.content;
  if (!quad || quad.length < 8) {
    throw new Error("The element has no visible box; take a fresh snapshot.");
  }
  // Scrolling it into view can fail (a scroll container that cannot reach it, a fixed element
  // pushed off screen), and its quad then sits outside what is on screen. Dispatching there
  // reports a click at a point no one can see, so it is refused.
  const currentView = await viewPromise;
  const centre = quadCenter(quad);
  const viewWidth = currentView.ok
    ? currentView.width / (currentView.scale || 1)
    : 0;
  const viewHeight = currentView.ok
    ? currentView.height / (currentView.scale || 1)
    : 0;
  if (
    !currentView.ok ||
    centre.x < 0 ||
    centre.y < 0 ||
    centre.x > viewWidth ||
    centre.y > viewHeight
  ) {
    throw new Error(
      "The element could not be brought on screen (its centre is at " +
        Math.round(centre.x) +
        ", " +
        Math.round(centre.y) +
        "); scroll it into view first.",
    );
  }
  return { quad, point: centre, view: currentView, objectId: check.objectId };
}

// Build the control-presence overlay (frame + badge + prominent pulsing cursor) and position the
// cursor at (x,y). The whole markup is CONSTANT; only x/y are interpolated, coerced to finite
// integers -- nothing page- or model-controlled is ever injected as code. Every element is
// pointer-events:none (cosmetic; never intercepts input or hit-testing) and idempotent (reuses
// an existing node), so it is cheap to call on every action and after a navigation.
// Every element is also aria-hidden: this overlay is the assistant's own furniture, not something
// the site rendered, and an accessibility node for it would reach the model as an element of the
// PAGE -- the badge as an "AI CONTROL" static text it could reason from or act on. aria-hidden
// marks the whole subtree ignored, and an ignored node is what axNodeToCapture drops.
//
// @p look is {rgb: "r,g,b", hex: "#rrggbb", label}: the tab's group colour and the name on its
// badge, so the page can be matched to its group -- and its agent -- at a glance. Every part of it
// comes from presenceLook below: the colour from a fixed table, the label from the agent or client
// name the server already stripped to printable text, and it reaches the page only as a JSON
// string literal assigned to textContent, never as markup or code.
function presenceColorNameFor(tabId) {
  const held = tabId === null ? null : holderOf(tabId);
  if (!held) {
    return "pink";
  }
  if (held.session.idle) {
    return "grey";
  }
  const color = agentColor(held.session, held.tab.agent);
  return GROUP_COLOR_HEX[color] ? color : "pink";
}

// Inject the static presence overlay stylesheet via chrome.scripting.insertCSS (top frame only,
// exempt from page Content-Security-Policy style-src directives), cached once per document epoch.
async function ensurePresenceCss(tabId) {
  if (!chrome.scripting || typeof chrome.scripting.insertCSS !== "function") {
    return;
  }
  const held = holderOf(tabId);
  if (held && held.tab.presenceCssEpoch === held.tab.domEpoch) {
    return;
  }
  try {
    await Promise.resolve(
      chrome.scripting.insertCSS({
        target: { tabId, allFrames: false },
        css: PRESENCE_OVERLAY_CSS,
      }),
    );
    if (held) {
      held.tab.presenceCssEpoch = held.tab.domEpoch;
    }
  } catch (_e) {
    // Restricted URLs (chrome://, Web Store) disallow scripting; skip silently.
  }
}

function controlPresenceScript(x, y, look) {
  const { label, colorName } = look || presenceLook(null);
  const safeColor =
    typeof colorName === "string" && GROUP_COLOR_HEX[colorName]
      ? colorName
      : "pink";
  // The arrow's tip is at (2,1) in the 24-unit viewBox, rendered at 24px: scale exactly 1, so the
  // tip is at (2,1) in page pixels and the offset that puts it on the action point is exact
  // rather than the rounding the old 32px render needed.
  const px = (Number.isFinite(x) ? Math.round(x) : 0) - 2;
  const py = (Number.isFinite(y) ? Math.round(y) : 0) - 1;
  // Top-frame only (never draw inside same-origin child iframes such as ad cards) and zero
  // inline CSS / <style> tags (strict CSP style-src 'self' / 'none' safe; styling lives in
  // PRESENCE_OVERLAY_CSS injected via chrome.scripting.insertCSS).
  return (
    "(function(){if(typeof window.top==='object'&&window.top&&window!==window.top){return;}" +
    "var NS='http://www.w3.org/2000/svg';" +
    "function mk(id,tag,ns){var e=document.getElementById(id);if(!e){" +
    "e=ns?document.createElementNS(ns,tag):document.createElement(tag);" +
    "e.id=id;(document.body||document.documentElement).appendChild(e);}" +
    "e.setAttribute('aria-hidden','true');e.setAttribute('role','presentation');" +
    "e.setAttribute('data-ccm-color'," +
    JSON.stringify(safeColor) +
    ");return e;}" +
    "mk('" +
    CONTROL_FRAME_ID +
    "','div',null);" +
    "var b=mk('" +
    CONTROL_BADGE_ID +
    "','div',null);" +
    "b.textContent=" +
    JSON.stringify(label) +
    ";" +
    "var c=mk('" +
    AGENT_CURSOR_ID +
    "','svg',NS);" +
    "var g=c.firstChild;if(!g||g.nodeName!=='g'){" +
    "while(c.firstChild){c.removeChild(c.firstChild);}" +
    "g=document.createElementNS(NS,'g');" +
    "var h=document.createElementNS(NS,'circle');" +
    "[['class','ccm-halo'],['cx','6'],['cy','6'],['r','13']].forEach(function(a){h.setAttribute(a[0],a[1]);});" +
    "var p=document.createElementNS(NS,'path');" +
    "[['class','ccm-arrow'],['d','M2 1 L2 19 L7 14 L10.5 21 L13.6 19.6 L10.1 13 L17 13 Z']," +
    "['fill','#ffffff'],['stroke','#12001a'],['stroke-width','1.3'],['stroke-linejoin','round']]" +
    ".forEach(function(a){p.setAttribute(a[0],a[1]);});" +
    "g.appendChild(h);g.appendChild(p);c.appendChild(g);}" +
    "g.setAttribute('class','ccm-cursor');" +
    "var v=window.visualViewport||{offsetLeft:0,offsetTop:0};" +
    "g.setAttribute('transform','translate('+(" +
    px +
    "+v.offsetLeft)+','+(" +
    py +
    "+v.offsetTop)+')');})();"
  );
}

// How a held tab's frame and badge look: its group's colour and its agent's (or client's) name.
function presenceLook(tabId) {
  const held = tabId === null ? null : holderOf(tabId);
  const colorName = presenceColorNameFor(tabId);
  const hex = tabId === null ? GROUP_COLOR_HEX.pink : presenceColorFor(tabId);
  const label = held
    ? hostLabel(held.session.hub, held.tab.agent, held.session.label)
    : CONTROL_GROUP_TITLE;
  const rgb = [1, 3, 5]
    .map((at) => parseInt(hex.slice(at, at + 2), 16))
    .join(",");
  return { rgb, hex, label, colorName };
}

// Where a held tab's cursor is, so a redraw puts it back where it was.
function cursorOf(tabId) {
  const held = holderOf(tabId);
  return held ? held.tab.cursor : PARKED_CURSOR;
}

// The presence, drawn into a document as the browser creates it: at once when there is already
// something to draw into, otherwise as soon as the document has a body. Registered per attachment
// (enableSessionDomains), so every page the tab loads while controlled shows it from the start.
function presenceOnNewDocumentScript(tabId) {
  const cursor = cursorOf(tabId);
  return (
    "(function(){if(typeof window.top==='object'&&window.top&&window!==window.top){return;}" +
    "var draw=function(){" +
    controlPresenceScript(cursor.x, cursor.y, presenceLook(tabId)) +
    "};if(document.readyState==='loading'){" +
    "document.addEventListener('DOMContentLoaded',draw,{once:true});}else{draw();}})();"
  );
}

function presenceStateKey(tab, x, y, look) {
  return tab.domEpoch + "|" + look.rgb + "|" + look.label + "|" + x + "," + y;
}

async function moveAgentCursor(tabId, x, y) {
  const held = holderOf(tabId);
  if (held && held.tab && held.tab.activeCdpSessionId) {
    // Local coordinates inside an OOPIF do not map 1:1 to the root document viewport.
    return;
  }
  const look = presenceLook(tabId);
  if (held) {
    held.tab.cursor = { x, y };
  }
  // The overlay is usually already on this document, so try the cheap move first and build it
  // only when the nudge reports there is nothing to move (a fresh document, or a page that wiped
  // it). Cosmetic either way: a cursor that cannot be drawn must never fail the action it is
  // decorating, which is why both paths swallow their errors.
  const nudged = await sendCdp(
    tabId,
    "Runtime.evaluate",
    {
      expression: cursorNudgeScript(x, y),
      returnByValue: true,
    },
    null,
  ).catch(() => null);
  if (nudged && nudged.result && nudged.result.value === true) {
    if (held) {
      held.tab.presenceKey = presenceStateKey(held.tab, x, y, look);
    }
    return;
  }
  await sendCdp(
    tabId,
    "Runtime.evaluate",
    {
      expression: controlPresenceScript(x, y, look),
    },
    null,
  ).catch(() => {});
  if (held) {
    held.tab.presenceKey = presenceStateKey(held.tab, x, y, look);
  }
}

// Ensure the control presence (frame + badge + parked cursor) is on the page and mark the tab in
// the toolbar with an "AI" badge. Called on attach, on every command, and when a page finishes
// loading; skips redundant CDP + badge IPC when the tab's epoch, colour/label, and cursor match.
async function refreshControlPresence(tabId, force = false) {
  const held = holderOf(tabId);
  const cursor = held ? held.tab.cursor : PARKED_CURSOR;
  const look = presenceLook(tabId);
  const key = held
    ? presenceStateKey(held.tab, cursor.x, cursor.y, look)
    : null;
  if (!force && held && key !== null && held.tab.presenceKey === key) {
    return;
  }
  await Promise.all([
    ensurePresenceCss(tabId),
    sendCdp(
      tabId,
      "Runtime.evaluate",
      {
        expression: controlPresenceScript(cursor.x, cursor.y, look),
      },
      null,
    ).catch(() => {}),
  ]);
  setTabControlBadge(tabId, true);
  if (held) {
    held.tab.presenceKey = key;
  }
}

// Remove the on-page overlay and clear the toolbar badge when control of the tab ends.
async function removeControlPresence(tabId) {
  const held = holderOf(tabId);
  if (held) {
    held.tab.presenceKey = null;
  }
  await sendCdp(
    tabId,
    "Runtime.evaluate",
    {
      expression: REMOVE_PRESENCE_SCRIPT,
    },
    null,
  ).catch(() => {});
  setTabControlBadge(tabId, false);
}

// The same for a tab the debugger is already off -- the user cancelled Chrome's debugging bar, or
// opened DevTools -- where the frame would otherwise stay drawn on a page nothing controls any
// more, until it reloaded. Needs the scripting permission; without it, the badge still clears.
async function removeControlPresenceWithoutDebugger(tabId) {
  setTabControlBadge(tabId, false);
  try {
    if (
      chrome.scripting &&
      typeof chrome.scripting.executeScript === "function"
    ) {
      await Promise.resolve(
        chrome.scripting.executeScript({
          target: { tabId, allFrames: false },
          func: (ids) => {
            for (const id of ids) {
              const node = document.getElementById(id);
              if (node) {
                node.remove();
              }
            }
          },
          args: [PRESENCE_IDS],
        }),
      ).catch(() => {});
    }
  } catch (_e) {
    // A page scripts may not run on (chrome://, the Web Store) had no frame drawn on it either.
  }
}

async function setPresenceVisible(tabId, visible) {
  const res = await sendCdp(
    tabId,
    "Runtime.evaluate",
    {
      expression: presenceVisibilityScript(visible),
    },
    null,
  ).catch(() => null);
  const ok = Boolean(res && !res.exceptionDetails);
  if (visible && !ok) {
    // Only invalidate presenceKey if restoring visibility failed; a normal screenshot hide/show
    // cycle leaves the overlay intact so the next command skips re-injecting controlPresenceScript.
    const held = holderOf(tabId);
    if (held) {
      held.tab.presenceKey = null;
    }
  }
  return ok;
}

// Per-tab toolbar badge: only the controlled tab shows the pink "AI" chip, so the user can tell
// which tab (and page) the assistant is driving from the tab strip / toolbar.
function setTabControlBadge(tabId, on) {
  // Called with no callback, the MV3 chrome.action methods return PROMISES. A synchronous catch
  // never sees their rejection -- and "No tab with id N" is the routine one, since control ends
  // precisely when a tab is closing -- so without settling each promise the intended silent no-op
  // becomes an unhandled rejection in the worker.
  const ignore = () => {};
  const settle = (p) => {
    Promise.resolve(p).catch(ignore);
  };
  // The chip and its tooltip say which program is driving the tab.
  const held = holderOf(tabId);
  const hub = held ? held.session.hub : CC_HUB;
  try {
    if (on) {
      settle(chrome.action.setBadgeText({ tabId, text: hub.badgeText }));
      settle(
        chrome.action.setBadgeBackgroundColor({
          tabId,
          color: presenceColorFor(tabId), // the tab's group colour, as on the page
        }),
      );
      settle(
        chrome.action.setTitle({
          tabId,
          title: hub.badgeTitle,
        }),
      );
    } else {
      settle(chrome.action.setBadgeText({ tabId, text: "" }));
      settle(chrome.action.setTitle({ tabId, title: "" }));
    }
  } catch (_e) {
    // chrome.action is unavailable in some contexts; the on-page overlay still signals control.
  }
}

async function dispatchMouse(tabId, type, x, y, extra) {
  await sendCdp(
    tabId,
    "Input.dispatchMouseEvent",
    Object.assign({ type, x, y }, extra || {}),
  );
}

// A click at a CSS-pixel viewport point with button/count/modifiers. For clickCount > 1 the
// press/release pair repeats with an incrementing clickCount, which is how Chrome derives
// dblclick (2) and tripleclick (3). The agent cursor is moved there first. All events are
// pipelined in order on the CDP session so the click lands in 1 round-trip wave instead of 4.
async function clickAt(tabId, x, y, opts) {
  opts = opts || {};
  // Through the same refusing helpers its callers use, rather than a third private copy of the
  // rule that quietly answered an unnamed button with a left click.
  const button = mouseButton(opts.button);
  const mask = MOUSE_BUTTONS[button] || 1;
  const clickCount = clickCountOf(opts.clickCount);
  const modifiers = opts.modifiers || 0;
  const sent = [
    moveAgentCursor(tabId, x, y),
    dispatchMouse(tabId, "mouseMoved", x, y, { modifiers }),
  ];
  for (let c = 1; c <= clickCount; c++) {
    sent.push(
      dispatchMouse(tabId, "mousePressed", x, y, {
        button,
        buttons: mask,
        clickCount: c,
        modifiers,
      }),
      dispatchMouse(tabId, "mouseReleased", x, y, {
        button,
        buttons: 0,
        clickCount: c,
        modifiers,
      }),
    );
  }
  for (const pending of sent) {
    pending.catch(() => {});
  }
  await Promise.all(sent);
}

async function occlusionAt(tabId, x, y, targetBackendId, opts = {}) {
  try {
    const view = opts.view || (await viewportState(tabId));
    const point = documentHitPoint(x, y, view);
    if (!point) {
      return {
        occluded: true,
        unknown: true,
        by: { tag: "", backendNodeId: null },
      };
    }
    const hit = await sendCdp(tabId, "DOM.getNodeForLocation", {
      x: point.x,
      y: point.y,
      includeUserAgentShadowDOM: false,
    });
    const hitBackend = hit && hit.backendNodeId;
    if (typeof hitBackend !== "number") {
      // The reply named no node: nothing was established, and "not occluded" would assert exactly
      // what the hit test failed to show.
      return {
        occluded: true,
        unknown: true,
        by: { tag: "", backendNodeId: null },
      };
    }
    if (hitBackend === targetBackendId) {
      return { occluded: false };
    }
    // The hit node may be a descendant of the target (e.g. clicking a button lands on its inner
    // <span>); that is not occlusion. Resolve both handles in parallel (reusing targetObj when
    // already resolved) and fuse containment + root + tag inspection into one callFunctionOn.
    const [targetObj, hitResolved] = await Promise.all([
      opts.targetObj
        ? Promise.resolve(opts.targetObj)
        : resolveNodeObjectId(tabId, targetBackendId).catch(() => null),
      sendCdp(tabId, "DOM.resolveNode", {
        backendNodeId: hitBackend,
        objectGroup: CDP_OBJECT_GROUP,
      }).catch(() => null),
    ]);
    const hitObj =
      hitResolved && hitResolved.object && hitResolved.object.objectId;
    if (targetObj && hitObj) {
      const call = await sendCdp(tabId, "Runtime.callFunctionOn", {
        objectId: targetObj,
        functionDeclaration:
          "function(other){var ok=this===other||this.contains(other);" +
          "if(!ok){for(var n=other;n;n=n.parentNode||n.host||null){if(n===this){ok=true;break;}}}" +
          "if(ok){return {contained:true};}" +
          "return {contained:false," +
          "root:other===document.documentElement||other===document.scrollingElement," +
          "tag:other&&other.tagName?String(other.tagName).toLowerCase():''};}",
        arguments: [{ objectId: hitObj }],
        returnByValue: true,
      });
      const val = call && call.result ? call.result.value : null;
      if (val === true || (val && val.contained === true)) {
        return { occluded: false };
      }
      if (val && val.contained === false) {
        return {
          occluded: true,
          by: {
            tag: typeof val.tag === "string" ? val.tag : "",
            backendNodeId: hitBackend,
            root: val.root === true,
          },
        };
      }
    }
    const [d, isRoot] = await Promise.all([
      sendCdp(tabId, "DOM.describeNode", {
        backendNodeId: hitBackend,
      }).catch(() => null),
      hitObj
        ? sendCdp(tabId, "Runtime.callFunctionOn", {
            objectId: hitObj,
            functionDeclaration:
              "function(){return this===document.documentElement||this===document.scrollingElement;}",
            returnByValue: true,
          }).catch(() => null)
        : Promise.resolve(null),
    ]);
    const node = d && d.node;
    const tag = node ? String(node.nodeName || "").toLowerCase() : "";
    // The document's own root on top of a point inside the element: nothing in the page is drawn
    // there over it, so either the page's scrollbar is (an overlay scrollbar shows over content
    // while the page scrolls, and a pinch-zoomed page's scrollbars sit over its edges) or the
    // element takes no pointer events there.
    const root = Boolean(
      isRoot && isRoot.result && isRoot.result.value === true,
    );
    return { occluded: true, by: { tag, backendNodeId: hitBackend, root } };
  } catch (_e) {
    // The hit-test is the only evidence that the click will land on the intended element.
    // Reporting "not occluded" because the test itself failed asserts exactly what could not
    // be established, so an unusable hit-test blocks the click instead of waving it through.
    return {
      occluded: true,
      unknown: true,
      by: { tag: "", backendNodeId: null },
    };
  }
}

// The first sample point of the element's box where the element itself (or a descendant) is the
// topmost thing, or -- when none is -- the centre's occlusion, which says what covers it.
async function reachablePoint(tabId, backendNodeId) {
  const deadline = Date.now() + SCROLLBAR_FADE_MS;
  let first = true;
  let knownObjectId = null;
  for (;;) {
    // Resolved again each pass: the overlay scrollbar this waits out is over the page's edge
    // because the page is MOVING, and a box measured before it settled names a point the element
    // has since left.
    const target = await resolveActionTarget(
      tabId,
      backendNodeId,
      knownObjectId,
    );
    knownObjectId = target.objectId;
    const quad = target.quad;
    // The whole box the first time; after that the centre alone, which is what clearing costs a
    // round trip to prove -- nine samples a pass would spend a background tab's whole budget.
    const samples = first ? CLICK_SAMPLES : [CLICK_SAMPLES[0]];
    first = false;
    let centre = null;
    let onlyRoot = true;
    for (const [u, v] of samples) {
      const point = quadPoint(quad, u, v);
      const occ = await occlusionAt(tabId, point.x, point.y, backendNodeId, {
        view: target.view,
        targetObj: knownObjectId,
      });
      if (!occ.occluded) {
        return { point };
      }
      centre = centre || occ;
      onlyRoot = onlyRoot && Boolean(occ.by && occ.by.root);
      if (occ.unknown) {
        return { occlusion: occ }; // no hit test could be taken: no other point is proven either
      }
    }
    // Overlay scrollbars that transiently cover content and fade out are a macOS behavior;
    // on Windows/Linux a root hit means non-interactive/occluded right away rather than fading.
    if (
      !onlyRoot ||
      Date.now() >= deadline ||
      !(await isMacPlatform().catch(() => false))
    ) {
      return { occlusion: centre, onlyRoot };
    }
    await pageDelay(tabId, SCROLLBAR_POLL_MS);
  }
}

async function formatActionCoords(tab, tabId, point) {
  const localX = Math.round(point.x);
  const localY = Math.round(point.y);
  if (!tab || !tab.activeCdpSessionId || !tab.activeFrameId) {
    return { x: localX, y: localY };
  }
  const offset = await resolveFrameViewportOffset(
    tab,
    tabId,
    tab.activeFrameId,
  );
  if (offset.ok) {
    return {
      x: Math.round(point.x + offset.x),
      y: Math.round(point.y + offset.y),
      frame_x: localX,
      frame_y: localY,
    };
  }
  return { frame_x: localX, frame_y: localY };
}

async function handleClick(session, tabId, args) {
  const tab = tabStateOf(session, tabId);
  await ensureAttached(session, tabId);
  requireSnapshotTab(session, tabId);
  const button = mouseButton(args.button);
  const clickCount = clickCountOf(args.click_count);
  const modifiers = parseModifiers(args.modifiers);
  const {
    point,
    occlusion: occ,
    onlyRoot,
  } = await reachablePoint(tabId, args.backendNodeId);
  if (occ) {
    // DOM.getNodeForLocation honours pointer-events, so a node it returns over the target is a
    // node a real user click would hit instead. Dispatching anyway would drive a cookie banner
    // or modal the model cannot see and report ok:true for an action on the wrong element.
    if (occ.unknown) {
      throw new Error(
        "Could not verify what is at the element's click point; re-snapshot and try again.",
      );
    }
    if (onlyRoot) {
      throw new Error(
        "No point of the element takes a click: the page's scrollbar is over it, or the element " +
          "does not take pointer events. Scroll it away from the page's edge, or use " +
          "browser_js_click.",
      );
    }
    throw new Error(
      "The element is covered by <" +
        (occ.by && occ.by.tag ? occ.by.tag : "another element") +
        ">; dismiss the overlay or use browser_js_click.",
    );
  }
  const coordsPromise = formatActionCoords(tab, tabId, point).catch(() => ({
    frame_x: Math.round(point.x),
    frame_y: Math.round(point.y),
  }));
  await clickAt(tabId, point.x, point.y, { button, clickCount, modifiers });
  const coords = await coordsPromise;
  const reply = {
    ok: true,
    ...coords,
    button,
    click_count: clickCount,
  };
  if (
    !tab.activeCdpSessionId &&
    tab.lastShot &&
    !tab.lastShot.fullPage &&
    tab.lastShot.tabId === tabId
  ) {
    const perCss =
      tab.lastShot.dpr *
      tab.lastShot.scale *
      (tab.lastShot.factor > 0 ? tab.lastShot.factor : 1);
    if (Number.isFinite(perCss) && Math.abs(perCss - 1) > 0.01) {
      reply.screenshot_x = Math.round(point.x * perCss);
      reply.screenshot_y = Math.round(point.y * perCss);
    }
  }
  return reply;
}

// Move-only pointer over a target so :hover/mouseenter UI (menus, tooltips) reveals; the model
// then re-snapshots to read what appeared. Optional dwell lets hover-intent JS settle.
async function handleHover(session, tabId, args) {
  const tab = tabStateOf(session, tabId);
  await ensureAttached(session, tabId);
  // Not every hoverable thing gets a ref. An <a> with no href, or a <div> with only an
  // onmouseenter handler, has no accessibility role that says "interactable", so the snapshot
  // shows it without one. browser_click_at already answers that for clicks by taking a pixel of
  // the last screenshot; hover had no such path, which left those elements reachable by click
  // and not by hover. The coordinate is converted exactly as browser_click_at converts it, and
  // is refused unless the screenshot it came from still matches the live render.
  const byPoint =
    args.x !== undefined &&
    args.x !== null &&
    args.y !== undefined &&
    args.y !== null;
  if (byPoint && typeof args.backendNodeId === "number") {
    throw new Error("browser_hover takes EITHER a ref or x/y, not both.");
  }
  let point;
  if (byPoint) {
    point = await screenshotPoint(
      session,
      tabId,
      Number(args.x),
      Number(args.y),
      "browser_hover",
    );
  } else {
    requireSnapshotTab(session, tabId);
    point = await resolveActionPoint(tabId, args.backendNodeId, {
      flushFrameMs: 35,
    });
  }
  const coordsPromise = byPoint
    ? Promise.resolve({ x: Math.round(point.x), y: Math.round(point.y) })
    : formatActionCoords(tab, tabId, point).catch(() => ({
        frame_x: Math.round(point.x),
        frame_y: Math.round(point.y),
      }));
  // Ordered on the CDP channel: move cursor overlay first, then dispatch mouseMoved in one wave
  // (matching clickAt and handleScroll) so hover does not wait an extra round-trip behind cursor
  // commit while still queueing a compositor frame ahead of the pointer event.
  const hoverWave = [
    moveAgentCursor(tabId, point.x, point.y),
    dispatchMouse(tabId, "mouseMoved", point.x, point.y, {
      modifiers: parseModifiers(args.modifiers),
    }),
  ];
  for (const pending of hoverWave) {
    pending.catch(() => {});
  }
  await Promise.all(hoverWave);
  const dwell = boundedMs(
    args.duration_ms,
    0,
    5000,
    "browser_hover duration_ms",
  );
  if (dwell > 0) {
    await pageDelay(tabId, dwell);
  }
  const coords = await coordsPromise;
  return { ok: true, ...coords };
}

// Drag from a source (ref or x,y) to a target (ref or x,y) with interpolated moves so drag
// thresholds trigger. hold_ms pauses after press (long-press pickup for sortables/kanban).
async function handleDrag(session, tabId, args) {
  await ensureAttached(session, tabId);
  // Both endpoints take a ref, and this was the one ref-taking handler that never checked the
  // snapshot. Either ref alone is enough to land the drag on a tab or a document the model
  // never saw, so the gate is keyed on either being present -- matching the bridge, which
  // refuses a stale-snapshot command carrying ref OR to_ref.
  if (
    typeof args.backendNodeId === "number" ||
    typeof args.to_backendNodeId === "number"
  ) {
    requireSnapshotTab(session, tabId);
  }
  // A point given as x/y is a pixel of the most recent screenshot -- the only place a model reads
  // raw coordinates from -- converted exactly as browser_click_at converts it. Taken as CSS
  // pixels, it lands at the pixel's position times the display scale, zoom, and pinch: off
  // target everywhere but an unzoomed 100% display.
  const fromRef = typeof args.backendNodeId === "number";
  const toRef = typeof args.to_backendNodeId === "number";
  const pixel = (x, y) => [x, y].every((v) => v !== undefined && v !== null);
  if (
    (!fromRef && !pixel(args.from_x, args.from_y)) ||
    (!toRef && !pixel(args.to_x, args.to_y))
  ) {
    throw new Error(
      "browser_drag needs a from (ref or from_x/from_y) and a to (to_ref or to_x/to_y).",
    );
  }
  // An endpoint named twice is a contradiction: honouring the ref and dropping the coordinates
  // would perform a drag from somewhere the caller also named, without saying which it used.
  if (
    (fromRef && pixel(args.from_x, args.from_y)) ||
    (toRef && pixel(args.to_x, args.to_y))
  ) {
    throw new Error(
      "browser_drag takes each end EITHER as a ref or as x/y, not both.",
    );
  }
  const fromPixel = fromRef
    ? null
    : await screenshotPoint(
        session,
        tabId,
        Number(args.from_x),
        Number(args.from_y),
        "browser_drag",
      );
  const toPixel = toRef
    ? null
    : await screenshotPoint(
        session,
        tabId,
        Number(args.to_x),
        Number(args.to_y),
        "browser_drag",
      );
  const from =
    fromPixel || (await resolveActionPoint(tabId, args.backendNodeId));
  const to =
    toPixel || (await resolveActionPoint(tabId, args.to_backendNodeId));
  // Resolving a ref scrolls its element into view, and a scroll moves the page under a pixel
  // read before it. A drag that mixes the two is proven only if the render held still.
  if ((fromPixel || toPixel) && (fromRef || toRef)) {
    await currentShot(session, tabId, "browser_drag");
  }
  const steps = boundedCount(args.steps, 12, 2, 60, "browser_drag steps");
  const hold = boundedMs(args.hold_ms, 0, 5000, "browser_drag hold_ms");
  await Promise.all([
    moveAgentCursor(tabId, from.x, from.y),
    dispatchMouse(tabId, "mouseMoved", from.x, from.y, {}),
  ]);
  await dispatchMouse(tabId, "mousePressed", from.x, from.y, {
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
  // The button is DOWN from here. Anything that throws mid-drag would otherwise leave the page
  // holding a pressed button forever -- every later hover reads as a drag and the next click
  // completes a drag the model never asked for -- so the release always runs.
  // Release where the pointer actually got to, not at the intended destination: a drag that
  // failed halfway must not drop its payload on the target as though it had arrived.
  let atX = from.x;
  let atY = from.y;
  try {
    if (hold > 0) {
      await pageDelay(tabId, hold);
    }
    // Sent in order, awaited together. A mouse move is a CONTINUOUS event: Chrome coalesces it
    // and answers at a frame, and a tab the user is not looking at is drawn rarely -- awaiting
    // each move in turn cost 8.9 s for one drag there, against 0.23 s in a foreground tab. The
    // debugger delivers commands in the order they are sent, so the page still sees the path in
    // order, coalesced exactly as it coalesces a real mouse.
    const moves = [];
    for (let i = 1; i <= steps; i++) {
      const x = from.x + ((to.x - from.x) * i) / steps;
      const y = from.y + ((to.y - from.y) * i) / steps;
      const sent = [
        moveAgentCursor(tabId, x, y),
        dispatchMouse(tabId, "mouseMoved", x, y, {
          button: "left",
          buttons: 1,
        }),
      ];
      // Every one of these is in flight before any of them is awaited. A promise that rejects
      // while the loop below is still waiting on an earlier step has no handler attached yet, and
      // V8 reports that as an unhandledrejection at the next microtask checkpoint -- in a service
      // worker, one the runtime may tear down over. The drag would then stop answering and the
      // bridge would report it as "browser did not reply", naming the transport for a fault that
      // was here. Attaching a no-op catch marks each one handled NOW; the originals are still
      // awaited in order below, so a real failure still stops the drag where it stopped.
      for (const pending of sent) {
        pending.catch(() => {});
      }
      moves.push({ x, y, sent });
    }
    // Awaited in the order they were sent, so atX/atY name the last step that actually landed: a
    // drag that failed halfway then releases where the pointer got to, not at the destination.
    for (const move of moves) {
      await Promise.all(move.sent);
      atX = move.x;
      atY = move.y;
    }
  } finally {
    await dispatchMouse(tabId, "mouseReleased", atX, atY, {
      button: "left",
      buttons: 0,
      clickCount: 1,
    }).catch(() => {});
  }
  return {
    ok: true,
    from: { x: Math.round(from.x), y: Math.round(from.y) },
    to: { x: Math.round(to.x), y: Math.round(to.y) },
  };
}

// The viewport point under pixel (sx, sy) of the most recent viewport screenshot, in the CSS
// pixels Input.dispatchMouseEvent and DOM.getBoxModel share. The screenshot is the VISUAL
// viewport -- the part of the page on screen, which a pinch magnifies -- in device pixels, so one
// CSS pixel spans dpr x pinch-scale image pixels and the image's origin is the visual viewport's.
// The transform is the one captured WITH the screenshot (not a re-read), so the two can never
// disagree. Fails CLOSED if the render moved since: a zoom or pinch would mis-scale the
// conversion, a scroll would make the pixel point elsewhere, a navigation (or a same-URL reload,
// which only the DOM generation shows) would put it on a different document, and a viewport
// resize would relay the page out under it. A pixel names a point only in the image it was read
// from.
async function screenshotPoint(session, tabId, sx, sy, tool) {
  if (!Number.isFinite(sx) || !Number.isFinite(sy) || sx < 0 || sy < 0) {
    throw new Error(tool + " needs non-negative x and y in screenshot pixels.");
  }
  const shot = await currentShot(session, tabId, tool);
  // The view's own scale: image pixels per device pixel (one per CSS pixel, within its cap).
  const factor = shot.factor > 0 ? shot.factor : 1;
  const perCssPixel = shot.dpr * shot.scale * factor;
  // Inside the image it was read from. A pixel past its edge is off the page on screen, and
  // dispatching there would report a click at coordinates nothing was ever drawn at.
  const width = shot.width * shot.dpr * factor;
  const height = shot.height * shot.dpr * factor;
  if (sx > width || sy > height) {
    throw new Error(
      tool +
        " was given (" +
        Math.round(sx) +
        ", " +
        Math.round(sy) +
        "), outside the " +
        Math.round(width) +
        "x" +
        Math.round(height) +
        " screenshot it must be read from.",
    );
  }
  return { x: sx / perCssPixel, y: sy / perCssPixel };
}

// The most recent screenshot, if it is a viewport screenshot of this tab and the page still shows
// what it captured; otherwise the refusal that says which.
async function currentShot(session, tabId, tool) {
  const tab = tabStateOf(session, tabId);
  const shot = tab.lastShot;
  if (!shot || shot.tabId !== tabId) {
    throw new Error(
      "No current screenshot for the active tab; call browser_screenshot before " +
        tool +
        " so the coordinates match what you see.",
    );
  }
  if (shot.fullPage) {
    throw new Error(
      "The last screenshot was full-page (document coordinates); take a viewport " +
        "screenshot (full_page:false) before " +
        tool +
        " so x/y map to the visible page.",
    );
  }
  const now = await viewportState(tabId);
  if (!shotMatchesRender(tab, shot, now)) {
    tab.lastShot = null;
    throw new Error(
      "The page moved (scrolled, zoomed, pinched, resized, reloaded, or navigated) since the " +
        "screenshot; take a fresh browser_screenshot before " +
        tool +
        ".",
    );
  }
  return shot;
}

async function handleClickAt(session, tabId, args) {
  await ensureAttached(session, tabId);
  const sx = Number(args.x);
  const sy = Number(args.y);
  const point = await screenshotPoint(
    session,
    tabId,
    sx,
    sy,
    "browser_click_at",
  );
  const button = mouseButton(args.button);
  const clickCount = clickCountOf(args.click_count);
  await clickAt(tabId, point.x, point.y, {
    button,
    clickCount,
    modifiers: parseModifiers(args.modifiers),
  });
  const roundedSx = Math.round(sx);
  const roundedSy = Math.round(sy);
  const cssX = Math.round(point.x);
  const cssY = Math.round(point.y);
  return {
    ok: true,
    x: roundedSx,
    y: roundedSy,
    ...(cssX !== roundedSx || cssY !== roundedSy
      ? { css_x: cssX, css_y: cssY }
      : {}),
    button,
    click_count: clickCount,
  };
}

// Is the ref'd node (or something inside it) what the page has focused RIGHT NOW? Asked on the
// ref-resolved node through a CONSTANT function body, so no page content is ever evaluated.
async function nodeHasFocus(tabId, backendNodeId) {
  const objectId = await resolveNodeObjectId(tabId, backendNodeId);
  const focusFn = function () {
    // Walk the focus chain from the outermost activeElement inward, testing at EVERY level.
    // Descending first and testing only the innermost gets delegatesFocus exactly backwards:
    // for <my-input> with attachShadow({delegatesFocus:true}), DOM.focus on the host succeeds
    // and document.activeElement IS the host, but the real focus sits on an input inside the
    // shadow root -- and Node.contains does NOT cross a shadow boundary, so host.contains(inner)
    // is false and the node we just focused would read as "focus moved away". Testing each
    // level also covers the mirror case, where the ref names a node inside the shadow root.
    let node = document.activeElement;
    while (node) {
      if (node === this || this.contains(node)) {
        return true;
      }
      if (node.shadowRoot && node.shadowRoot.activeElement) {
        node = node.shadowRoot.activeElement;
        continue;
      }
      return false;
    }
    return false;
  };
  return (await callOnNode(tabId, objectId, focusFn, [])) === true;
}

// Detect whether a live typeahead/framework (e.g. Wikipedia's Codex search swap) replaced the
// target input or moved focus to a different control while typing, so the agent knows why
// browser_get_value on the old ref will not reflect the full typed string.
async function detectPostTypeFocusChange(tabId, objectId) {
  if (!objectId) {
    return null;
  }
  const checkFn = function () {
    const el = this;
    const connected = Boolean(el && el.isConnected);
    let node = document.activeElement;
    let stillFocused = false;
    while (node) {
      if (node === el || (el && el.contains(node))) {
        stillFocused = true;
        break;
      }
      if (node.shadowRoot && node.shadowRoot.activeElement) {
        node = node.shadowRoot.activeElement;
        continue;
      }
      break;
    }
    if (connected && stillFocused) {
      return { replaced: false, focus_moved: false };
    }
    const c = window.__chrome_control_mcp_changes__;
    const snap = c ? c.read(true) : null;
    return {
      replaced: !connected,
      focus_moved: !stillFocused,
      active_focus: snap && snap.focus ? snap.focus : null,
    };
  };
  const post = await callOnNode(tabId, objectId, checkFn, []).catch(() => null);
  if (!post || typeof post !== "object") {
    return null;
  }
  if (post.replaced !== true && post.focus_moved !== true) {
    return null;
  }
  const activeDesc = post.active_focus
    ? describeFocus(post.active_focus)
    : "another element";
  const out = {};
  if (post.replaced === true) {
    out.target_replaced = true;
    out.note =
      "Target element was replaced during typing; subsequent keystrokes went to " +
      activeDesc +
      ". Take a fresh snapshot to get its ref.";
  } else {
    out.focus_moved = true;
    out.note =
      "Focus moved off the target element during typing; subsequent keystrokes went to " +
      activeDesc +
      ". Take a fresh snapshot to get its ref.";
  }
  if (post.active_focus) {
    out.focused = activeDesc;
  }
  return out;
}

async function handleType(session, tabId, args) {
  await ensureAttached(session, tabId);
  requireSnapshotTab(session, tabId);
  const text = typeof args.text === "string" ? args.text : "";
  // A validated ref is required: typing into the page-focused element would let page
  // content (element.focus()/autofocus) redirect the model's text into a field the
  // bridge never chose. Focus the snapshot-resolved node, and abort (never silently type
  // into the wrong place) if that node cannot be focused.
  if (typeof args.backendNodeId !== "number") {
    throw new Error(
      "This action needs a valid element ref from the latest snapshot.",
    );
  }
  const target = await resolveActionTarget(tabId, args.backendNodeId);
  const cursorMove = moveAgentCursor(tabId, target.point.x, target.point.y);
  cursorMove.catch(() => {});
  try {
    await sendCdp(tabId, "DOM.focus", { backendNodeId: args.backendNodeId });
  } catch (error) {
    await cursorMove.catch(() => {});
    throw new Error(
      "Could not focus the target element (it may not be focusable); take a " +
        "fresh snapshot and target an input.",
      { cause: error },
    );
  }
  await cursorMove;
  // Input.insertText lands wherever focus IS, and the focus/focusin handler the DOM.focus above
  // just ran can move it (a page can call another field's focus() synchronously). The ref only
  // pins the target if the focus it asked for actually stuck, so it is re-read on the node
  // itself before a single character is inserted. When clear:true, select existing contents in
  // the same round-trip on the already-resolved objectId.
  const objectId =
    target.objectId || (await resolveNodeObjectId(tabId, args.backendNodeId));
  const focusAndClearFn = function (shouldClear) {
    let node = document.activeElement;
    let focused = false;
    while (node) {
      if (node === this || this.contains(node)) {
        focused = true;
        break;
      }
      if (node.shadowRoot && node.shadowRoot.activeElement) {
        node = node.shadowRoot.activeElement;
        continue;
      }
      break;
    }
    if (!focused) {
      return { focused: false, selected: false };
    }
    if (!shouldClear) {
      return { focused: true, selected: false };
    }
    const el = this;
    if (!el) {
      return { focused: true, selected: false };
    }
    if (typeof el.select === "function") {
      el.select();
      return { focused: true, selected: true };
    }
    if (typeof el.setSelectionRange === "function" && "value" in el) {
      try {
        el.setSelectionRange(0, String(el.value || "").length);
        return { focused: true, selected: true };
      } catch (_e) {
        // Some input types (email/number) disallow setSelectionRange; fall through.
      }
    }
    if (el.isContentEditable) {
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = window.getSelection();
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(range);
      }
      return { focused: true, selected: true };
    }
    return { focused: true, selected: false };
  };
  const checked = await callOnNode(tabId, objectId, focusAndClearFn, [
    args.clear === true,
  ]);
  const isFocused =
    checked === true ||
    (checked && typeof checked === "object" && checked.focused === true);
  if (!isFocused) {
    throw new Error(
      "The page moved focus off the target element; take a fresh snapshot and " +
        "type into the element that is focused.",
    );
  }
  const shouldDelete =
    args.clear === true &&
    (checked === true || (checked && checked.selected === true));
  const shouldSubmit = args.submit === true;
  const delayMs =
    typeof args.delay_ms === "number" && Number.isFinite(args.delay_ms)
      ? Math.max(0, Math.min(200, Math.round(args.delay_ms)))
      : 0;
  const useKeystroke = args.keystroke === true || delayMs > 0;
  const isMac =
    shouldDelete || shouldSubmit || useKeystroke
      ? await isMacPlatform()
      : false;
  if (useKeystroke) {
    if (shouldDelete) {
      await dispatchKey(tabId, KEY_DEFS.backspace, 0);
    }
    const chars = Array.from(text);
    for (let i = 0; i < chars.length; i += 1) {
      const ch = chars[i];
      const mapped = keystrokeDefinition(ch);
      if (mapped) {
        await dispatchKey(tabId, mapped.def, mapped.modifiers);
      } else {
        await sendCdp(tabId, "Input.dispatchKeyEvent", {
          type: "char",
          text: ch,
        });
      }
      if (delayMs > 0 && i + 1 < chars.length) {
        await pageDelay(tabId, delayMs);
      }
    }
    if (shouldSubmit) {
      await dispatchKey(tabId, KEY_DEFS.enter, 0);
    }
    const shift =
      !shouldSubmit && text.length > 0
        ? await detectPostTypeFocusChange(tabId, objectId)
        : null;
    return {
      ok: true,
      typed: text.length,
      keystroke: true,
      ...(shift || {}),
    };
  }
  const inputWave = [];
  if (shouldDelete) {
    inputWave.push(
      sendCdp(
        tabId,
        "Input.dispatchKeyEvent",
        keyDownEvent(KEY_DEFS.backspace, 0, isMac),
      ),
      sendCdp(
        tabId,
        "Input.dispatchKeyEvent",
        Object.assign({ type: "keyUp" }, keyEventBase(KEY_DEFS.backspace, 0)),
      ),
    );
  }
  if (text.length > 0) {
    inputWave.push(sendCdp(tabId, "Input.insertText", { text }));
  }
  if (shouldSubmit) {
    inputWave.push(
      sendCdp(
        tabId,
        "Input.dispatchKeyEvent",
        keyDownEvent(KEY_DEFS.enter, 0, isMac),
      ),
      sendCdp(
        tabId,
        "Input.dispatchKeyEvent",
        Object.assign({ type: "keyUp" }, keyEventBase(KEY_DEFS.enter, 0)),
      ),
    );
  }
  if (inputWave.length > 0) {
    for (const pending of inputWave) {
      pending.catch(() => {});
    }
    await Promise.all(inputWave);
  }
  const shift =
    !shouldSubmit && text.length > 0
      ? await detectPostTypeFocusChange(tabId, objectId)
      : null;
  const reply = {
    ok: true,
    typed: text.length,
    submitted: args.submit === true,
    ...(shift || {}),
  };
  if (args.clear === true) {
    reply.cleared = true;
  }
  return reply;
}

// Select an <option> in a <select> by value, visible label, or index. The matching runs
// inside the page via Runtime.callFunctionOn on the ref-resolved node -- the function body
// is a CONSTANT string and value/label/index are passed as CDP argument VALUES (never
// interpolated into code), so there is no page-content injection surface.
async function handleSelect(session, tabId, args) {
  await ensureAttached(session, tabId);
  requireSnapshotTab(session, tabId);
  if (typeof args.backendNodeId !== "number") {
    throw new Error(
      "This action needs a valid <select> element ref from the latest snapshot.",
    );
  }
  const callArgs = selectCallArgs(args);
  const target = await resolveActionTarget(tabId, args.backendNodeId);
  const objectId =
    target.objectId || (await resolveNodeObjectId(tabId, args.backendNodeId));
  const [, result] = await Promise.all([
    moveAgentCursor(tabId, target.point.x, target.point.y),
    callOnNode(tabId, objectId, selectOptionFn, callArgs),
  ]);
  if (!result || !result.ok) {
    throw new Error((result && result.error) || "browser_select failed");
  }
  if (result.multiple) {
    return { ok: true, multiple: true, selected: result.selected };
  }
  return {
    ok: true,
    selectedIndex: result.selectedIndex,
    value: result.value,
    label: result.label,
  };
}

// Resolve a snapshot ref to a JS object handle for a constant callFunctionOn. Shared by the
// value/media setters, which act via a fixed function body (no page content is ever eval'd).
async function resolveNodeObjectId(tabId, backendNodeId) {
  if (typeof backendNodeId !== "number") {
    throw new Error(
      "This action needs a valid element ref from the latest snapshot.",
    );
  }
  const resolved = await sendCdp(tabId, "DOM.resolveNode", {
    backendNodeId,
    objectGroup: CDP_OBJECT_GROUP,
  });
  const objectId = resolved && resolved.object && resolved.object.objectId;
  if (!objectId) {
    throw new Error("Could not resolve the element; take a fresh snapshot.");
  }
  return objectId;
}

// awaitPromise lets a caller whose function body returns a promise (media playback) have CDP
// resolve it before the result comes back, so the outcome is the real one and not "a promise was
// created". It stays opt-in: the other callers are synchronous and must not pay for it.
async function callOnNode(tabId, objectId, fn, args, awaitPromise) {
  const call = await sendCdp(tabId, "Runtime.callFunctionOn", {
    objectId,
    functionDeclaration: fn.toString(),
    arguments: (args || []).map((v) => ({ value: v })),
    returnByValue: true,
    awaitPromise: awaitPromise === true,
  });
  return call && call.result && call.result.value;
}

// Set a control's value or checked state and fire input/change. Works for range sliders,
// date/time/color/number inputs, checkboxes/radios, contenteditable, and hidden or custom
// controls (no visible box needed -- it acts on the ref'd node via a CONSTANT function; the
// value/checked come in as CDP argument values, never interpolated as code).
async function handleSetValue(session, tabId, args) {
  await ensureAttached(session, tabId);
  requireSnapshotTab(session, tabId);
  const hasChecked = typeof args.checked === "boolean";
  const hasValue = typeof args.value === "string";
  if (!hasChecked && !hasValue) {
    throw new Error("browser_set_value needs a value or checked.");
  }
  // Preferring one over the other would silently drop half of a contradictory request.
  if (hasChecked && hasValue) {
    throw new Error(
      "browser_set_value takes either value or checked, not both.",
    );
  }
  const objectId = await resolveNodeObjectId(tabId, args.backendNodeId);
  const target = await resolveActionTarget(
    tabId,
    args.backendNodeId,
    objectId,
  ).catch(() => null);
  const setFn = function (mode, value, checked) {
    const el = this;
    if (!el) {
      return { ok: false, error: "no element" };
    }
    if (el.disabled) {
      return { ok: false, error: "element is disabled" };
    }
    const type = (el.type || "").toLowerCase();
    if (mode === "checked") {
      // A checked request aimed at anything else is a mis-identified control (a text input, a
      // <select>, a custom element with a value property). Falling through to the value branch
      // would assign it the empty string this path carries -- wiping the control -- and report
      // success for a checkbox action that never happened.
      if (type !== "checkbox" && type !== "radio") {
        return {
          ok: false,
          error: "checked only applies to a checkbox or radio",
        };
      }
      el.checked = checked;
    } else if ("value" in el) {
      if (el.readOnly) {
        return { ok: false, error: "element is read-only" };
      }
      const proto =
        el.tagName === "TEXTAREA"
          ? HTMLTextAreaElement.prototype
          : el.tagName === "SELECT"
            ? HTMLSelectElement.prototype
            : el.tagName === "INPUT"
              ? HTMLInputElement.prototype
              : null;
      const desc = proto
        ? Object.getOwnPropertyDescriptor(proto, "value")
        : null;
      if (desc && typeof desc.set === "function") {
        desc.set.call(el, value);
      } else {
        el.value = value;
      }
    } else if (el.isContentEditable) {
      el.textContent = value;
    } else {
      return { ok: false, error: "element has no settable value" };
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    const rawValue = String("value" in el ? el.value : el.textContent || "");
    const out = {
      ok: true,
      value: rawValue.length > 5000 ? rawValue.slice(0, 5000) : rawValue,
      checked: Boolean(el.checked),
    };
    if (rawValue.length > 5000) {
      out.value_truncated = true;
    }
    return out;
  };
  const mode = hasChecked ? "checked" : "value";
  const [, r] = await Promise.all([
    target
      ? moveAgentCursor(tabId, target.point.x, target.point.y)
      : Promise.resolve(),
    callOnNode(tabId, objectId, setFn, [
      mode,
      hasValue ? args.value : "",
      hasChecked ? args.checked : false,
    ]),
  ]);
  if (!r || !r.ok) {
    throw new Error((r && r.error) || "browser_set_value failed");
  }
  const reply = { ok: true, value: r.value, checked: r.checked };
  if (r.value_truncated) {
    reply.value_truncated = true;
  }
  return reply;
}

// browser_fill_form: a form's fields in one call, in order, stopping at the first that cannot take
// its value. Each field is a ref and a string: a text field takes the text, a <select> the option's
// visible text (or its value), a checkbox "true" or "false", a radio "true". The page sees what a
// person filling it would produce -- input and change events, and a real click on a checkbox or
// radio -- and a text field is set through the element's own value setter, so frameworks that
// track the value (React's controlled inputs) see the change.
async function handleFillForm(session, tabId, args) {
  await ensureAttached(session, tabId);
  requireSnapshotTab(session, tabId);
  const fields = Array.isArray(args.fields) ? args.fields : [];
  if (fields.length === 0) {
    throw new Error("browser_fill_form needs at least one field.");
  }
  // Resolve all target DOM nodes concurrently in 1 CDP wave, then apply values strictly in order
  // so partial-failure diagnostics and side-effect ordering remain deterministic.
  const resolved = await Promise.allSettled(
    fields.map((field) => resolveNodeObjectId(tabId, field.backendNodeId)),
  );
  const filled = [];
  const labelOf = (index) =>
    "field " +
    (index + 1) +
    (fields[index].ref ? " (" + fields[index].ref + ")" : "");
  const recordFieldResult = (index, r) => {
    if (!r || !r.ok) {
      throw new Error(
        labelOf(index) +
          ": " +
          ((r && r.error) || "it could not be filled") +
          "." +
          filledSoFar(filled),
      );
    }
    filled.push({ ref: fields[index].ref, kind: r.kind });
  };
  let startIndex = 0;
  // Batch the leading same-frame prefix of >= 2 resolved fields into 1 Runtime.callFunctionOn
  // round-trip; falls back cleanly to serial execution for cross-frame forms.
  let prefixCount = 0;
  while (
    prefixCount < fields.length &&
    resolved[prefixCount].status === "fulfilled"
  ) {
    prefixCount += 1;
  }
  if (prefixCount >= 2) {
    const batchDecl = String(fillFormBatchFn).replace(
      "fillFieldFn.call(",
      `(${String(fillFieldFn)}).call(`,
    );
    const batchCall = await sendCdp(tabId, "Runtime.callFunctionOn", {
      objectId: resolved[0].value,
      functionDeclaration: batchDecl,
      arguments: [
        {
          value: fields
            .slice(0, prefixCount)
            .map((field) => String(field.value)),
        },
        ...resolved
          .slice(1, prefixCount)
          .map((outcome) => ({ objectId: outcome.value })),
      ],
      returnByValue: true,
    }).catch(() => null);
    const batchVal =
      batchCall && !batchCall.exceptionDetails && batchCall.result
        ? batchCall.result.value
        : null;
    if (Array.isArray(batchVal) && batchVal.length > 0) {
      for (let i = 0; i < batchVal.length; i += 1) {
        recordFieldResult(i, batchVal[i]);
      }
      startIndex = batchVal.length;
    } else if (batchVal && typeof batchVal === "object" && "ok" in batchVal) {
      // Single-field mock reply: consume field 0 and continue serially from field 1.
      recordFieldResult(0, batchVal);
      startIndex = 1;
    }
  }
  for (let index = startIndex; index < fields.length; index += 1) {
    const field = fields[index];
    const outcome = resolved[index];
    if (outcome.status !== "fulfilled") {
      throw new Error(
        labelOf(index) +
          ": the element is gone; take a fresh snapshot." +
          filledSoFar(filled),
        { cause: outcome.reason },
      );
    }
    const r = await callOnNode(tabId, outcome.value, fillFieldFn, [
      String(field.value),
    ]);
    recordFieldResult(index, r);
  }
  let submitted = false;
  if (typeof args.submit_backendNodeId === "number") {
    await withFrames(tabId, () =>
      handleClick(session, tabId, { backendNodeId: args.submit_backendNodeId }),
    );
    submitted = true;
  } else if (args.submit === true) {
    await withFrames(tabId, () => dispatchKey(tabId, KEY_DEFS.enter, 0));
    submitted = true;
  }
  const reply = { ok: true, filled: filled.length, fields: filled };
  if (submitted) {
    reply.submitted = true;
  }
  return reply;
}

// Control an <audio>/<video> element: play/pause/mute/unmute/seek/volume/rate. Returns the
// resulting media state. Constant function body; the numeric argument arrives as a value.
async function handleMedia(session, tabId, args) {
  await ensureAttached(session, tabId);
  requireSnapshotTab(session, tabId);
  const action = String(args.action || "").toLowerCase();
  const num =
    args.value !== undefined && args.value !== null && String(args.value) !== ""
      ? Number(args.value)
      : NaN;
  // A seek/volume/rate without a usable number is a request this cannot carry out. Doing nothing
  // and answering ok:true reports an action that never happened, and the caller is left believing
  // the media moved to a position it never went to. Checked before the page is touched at all.
  if (
    (action === "seek" || action === "volume" || action === "rate") &&
    !Number.isFinite(num)
  ) {
    throw new Error("browser_media " + action + " needs a numeric value.");
  }
  // Clamping is a silent substitution: volume 5 becomes 1 and is reported as done. The valid
  // range is the caller's to respect.
  if (action === "volume" && (num < 0 || num > 1)) {
    throw new Error("browser_media volume must be between 0 and 1.");
  }
  if (action === "seek" && num < 0) {
    throw new Error("browser_media seek must be a non-negative number.");
  }
  if (action === "rate" && num <= 0) {
    throw new Error("browser_media rate must be a positive number.");
  }
  const objectId = await resolveNodeObjectId(tabId, args.backendNodeId);
  const mediaFn = async function (requestedAction, numericValue) {
    let el = this;
    // Accept a player container ref (e.g. YouTube's "YouTube Video Player" wrapper) when it
    // encloses a <video> or <audio> element (piercing open shadow roots).
    if (el && el.tagName !== "VIDEO" && el.tagName !== "AUDIO") {
      const findMedia = (root) => {
        if (!root || typeof root.querySelectorAll !== "function") {
          return [];
        }
        const found = Array.prototype.slice.call(
          root.querySelectorAll("video, audio"),
        );
        if (typeof document.createTreeWalker === "function") {
          const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
          for (let cur = tw.nextNode(); cur; cur = tw.nextNode()) {
            if (cur.shadowRoot) {
              found.push.apply(found, findMedia(cur.shadowRoot));
            }
          }
        }
        return found;
      };
      const nested = findMedia(el);
      if (nested.length === 1) {
        el = nested[0];
      } else if (nested.length > 1) {
        el =
          nested.find((m) => !m.paused) ||
          nested.find((m) => m.readyState > 0) ||
          nested[0];
      }
    }
    if (!el || (el.tagName !== "VIDEO" && el.tagName !== "AUDIO")) {
      return {
        ok: false,
        error: "the ref is not an <audio> or <video> element",
      };
    }
    try {
      // play() is asynchronous and REJECTS when the browser refuses it (autoplay policy, no user
      // gesture). Sampling el.paused right after the call reads the state before the refusal has
      // landed, so a blocked play reports paused:false -- playing -- for silence.
      if (requestedAction === "play") {
        await el.play();
      } else if (requestedAction === "pause") {
        el.pause();
      } else if (requestedAction === "mute") {
        el.muted = true;
      } else if (requestedAction === "unmute") {
        el.muted = false;
      } else if (requestedAction === "seek") {
        el.currentTime = numericValue;
      } else if (requestedAction === "volume") {
        el.volume = numericValue;
      } else if (requestedAction === "rate") {
        el.playbackRate = numericValue;
      } else {
        return {
          ok: false,
          error: "unknown media action: " + requestedAction,
        };
      }
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
    return {
      ok: true,
      paused: el.paused,
      muted: el.muted,
      currentTime: el.currentTime,
      duration: isFinite(el.duration) ? el.duration : null,
      volume: el.volume,
      rate: el.playbackRate,
    };
  };
  const callPromise = callOnNode(
    tabId,
    objectId,
    mediaFn,
    [action, Number.isFinite(num) ? num : 0],
    true,
  );
  const settled =
    action === "play"
      ? await raceDeadline(callPromise, 10000)
      : { value: await callPromise };
  if (settled.timedOut) {
    throw new Error("browser_media play did not settle in time.");
  }
  const r = settled.value;
  if (!r || !r.ok) {
    throw new Error((r && r.error) || "browser_media failed");
  }
  return r;
}

// -- inspection + robustness (mostly read-only) ------------------------------

// A wait timed by the PAGE, not by this worker. Chrome coalesces a background service worker's
// timers hard: measured on a tab the user was not looking at, a 100 ms timer answered in 6.3 s, a
// 150 ms drag hold took 10.2 s, and browser_wait_for overran its own 1.5 s timeout to 10.3 s --
// while the same page's own timers kept time there to the millisecond (50 ms -> 86, 100 -> 101,
// 250 -> 281, 1000 -> 1003). Every wait about the page is therefore timed by the page.
async function pageDelay(tabId, ms) {
  const wait = Math.max(0, Math.round(Number(ms) || 0));
  await sendCdp(tabId, "Runtime.evaluate", {
    expression: `new Promise(function(done){setTimeout(done, ${wait});})`,
    awaitPromise: true,
    // Its own deadline, so a page that blocks its main thread cannot hold the command open for
    // ever: the evaluate is terminated and the wait fails instead of never answering. Generous
    // against the wait itself, since a busy page also delays its own timers.
    timeout: wait + PAGE_DELAY_GRACE_MS,
  });
}

// Does `selector` currently match an element in the tab? Injection-safe: the selector rides as
// a CDP DOM.querySelector PARAMETER, never interpolated into evaluated code. Throws on an
// invalid selector so a mistyped condition fails fast instead of polling until timeout.
async function selectorPresent(tabId, selector, visibleOnly = false) {
  // Deep match that PIERCES open shadow DOM (plain DOM.querySelector stops at a shadow
  // boundary). Single CDP round-trip with returnByValue (no retained RemoteObject handles) and a
  // TreeWalker instead of querySelectorAll("*"). The selector is serialized via JSON.stringify,
  // never interpolated raw. An invalid selector throws inside querySelector and surfaces fast.
  const expression =
    "((sel, visOnly) => {" +
    "  if (typeof document === 'undefined' || !document) return { transient: true };" +
    "  function isVisible(el) {" +
    "    if (!el || typeof el.getBoundingClientRect !== 'function') return false;" +
    "    const r = el.getBoundingClientRect();" +
    "    if (!(r.width > 0 && r.height > 0)) return false;" +
    "    const s = getComputedStyle(el);" +
    "    if (!s || s.display === 'none' || s.visibility === 'hidden' || s.visibility === 'collapse') return false;" +
    "    if (parseFloat(s.opacity) <= 0) return false;" +
    "    return true;" +
    "  }" +
    "  function walk(root) {" +
    "    if (!visOnly) { if (root.querySelector(sel)) return true; }" +
    "    else { const list = root.querySelectorAll(sel); for (let i = 0; i < list.length; i += 1) { if (isVisible(list[i])) return true; } }" +
    "    const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);" +
    "    for (let el = tw.nextNode(); el; el = tw.nextNode()) {" +
    "      if (el.shadowRoot && walk(el.shadowRoot)) return true;" +
    "    }" +
    "    return false;" +
    "  }" +
    "  return { matched: walk(document) };" +
    "})(" +
    JSON.stringify(selector) +
    "," +
    (visibleOnly ? "true" : "false") +
    ")";
  const call = await sendCdp(tabId, "Runtime.evaluate", {
    expression,
    returnByValue: true,
  });
  if (call && call.exceptionDetails) {
    throw new Error("Invalid selector for browser_wait_for: " + selector);
  }
  const val = call && call.result && call.result.value;
  // No object value means the page could not be read at all (an execution context destroyed mid
  // navigation), which establishes nothing about the selector. Answering "not present" turns that
  // failed read into a fact -- and under `absent` that fact reads as the wait being satisfied.
  if (!val || typeof val !== "object" || val.transient) {
    throw transientReadError(
      "Could not read the page to test the selector; it may be navigating.",
    );
  }
  return val.matched === true;
}

// Check whether visible page text OR visible accessible labels (aria-label/alt/title) match
// `needle` inside the renderer, piercing open shadow roots and skipping hidden/script subtrees.
// Optionally scopes to elements matching `selector` (and `visible`), folds case when
// `caseSensitive` is false, and skips editable controls when `excludeEditable` is true.
async function bodyContainsText(tabId, needle, opts = {}) {
  const caseSensitive = opts.caseSensitive !== false;
  const excludeEditable = opts.excludeEditable === true;
  const selector =
    typeof opts.selector === "string" && opts.selector.length > 0
      ? opts.selector
      : null;
  const visibleOnly = opts.visible === true;
  const checkFn = function (q, cs, exEdit, sel, visOnly) {
    if (typeof document === "undefined" || !document) {
      return { transient: true };
    }
    const target = cs ? q : q.toLowerCase();
    const matchesStr = (s) => {
      if (!s) {
        return false;
      }
      const clean = String(s).replace(/[\u200B-\u200D\uFEFF\u2060]/g, "");
      return (cs ? clean : clean.toLowerCase()).includes(target);
    };
    const isVis = (el) => {
      if (!el || typeof el.getBoundingClientRect !== "function") {
        return true;
      }
      const r = el.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) {
        return false;
      }
      if (typeof getComputedStyle === "function") {
        const st = getComputedStyle(el);
        if (
          !st ||
          st.display === "none" ||
          st.visibility === "hidden" ||
          st.visibility === "collapse" ||
          parseFloat(st.opacity) <= 0
        ) {
          return false;
        }
      }
      return true;
    };
    const SKIP = {
      SCRIPT: 1,
      STYLE: 1,
      NOSCRIPT: 1,
      TEMPLATE: 1,
      HEAD: 1,
      TITLE: 1,
      META: 1,
      LINK: 1,
    };
    const isEditableEl = (el) => {
      if (!el || el.nodeType !== 1) {
        return false;
      }
      const t = String(el.tagName || "").toUpperCase();
      return (
        t === "INPUT" ||
        t === "TEXTAREA" ||
        Boolean(el.isContentEditable) ||
        el.getAttribute("contenteditable") === "true" ||
        el.getAttribute("contenteditable") === ""
      );
    };
    const walkHasText = (node) => {
      if (!node) {
        return false;
      }
      if (node.nodeType === 3) {
        return matchesStr(node.nodeValue);
      }
      if (node.nodeType === 11) {
        for (let c = node.firstChild; c; c = c.nextSibling) {
          if (walkHasText(c)) {
            return true;
          }
        }
        return false;
      }
      if (node.nodeType !== 1) {
        return false;
      }
      const tag = String(node.tagName || "").toUpperCase();
      if (SKIP[tag] || node.hidden) {
        return false;
      }
      if (exEdit && isEditableEl(node)) {
        return false;
      }
      if (typeof getComputedStyle === "function") {
        const st = getComputedStyle(node);
        if (
          st &&
          (st.display === "none" ||
            st.visibility === "hidden" ||
            st.visibility === "collapse" ||
            parseFloat(st.opacity) <= 0)
        ) {
          return false;
        }
      }
      // Match accessible labels (aria-label / alt / title) on visible elements just like browser_find.
      if (
        matchesStr(node.getAttribute("aria-label")) ||
        matchesStr(node.getAttribute("alt")) ||
        matchesStr(node.getAttribute("title"))
      ) {
        if (isVis(node)) {
          return true;
        }
      }
      if (node.shadowRoot && walkHasText(node.shadowRoot)) {
        return true;
      }
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (walkHasText(c)) {
          return true;
        }
      }
      return false;
    };
    if (sel) {
      const roots = [];
      const collect = (r) => {
        if (!r || typeof r.querySelectorAll !== "function") {
          return;
        }
        const list = r.querySelectorAll(sel);
        for (let i = 0; i < list.length; i += 1) {
          if (!visOnly || isVis(list[i])) {
            roots.push(list[i]);
          }
        }
        if (typeof document.createTreeWalker === "function") {
          const tw = document.createTreeWalker(r, NodeFilter.SHOW_ELEMENT);
          for (let cur = tw.nextNode(); cur; cur = tw.nextNode()) {
            if (cur.shadowRoot) {
              collect(cur.shadowRoot);
            }
          }
        }
      };
      collect(document);
      for (let i = 0; i < roots.length; i += 1) {
        if (walkHasText(roots[i])) {
          return { matched: true };
        }
      }
      return { matched: false };
    }
    const root = document.body || document.documentElement;
    if (!root) {
      return { matched: false };
    }
    if (walkHasText(root)) {
      return { matched: true };
    }
    if (
      !exEdit &&
      typeof root.innerText === "string" &&
      matchesStr(root.innerText)
    ) {
      return { matched: true };
    }
    return { matched: false };
  };
  const res = await sendCdp(tabId, "Runtime.evaluate", {
    expression: presenceFreeReadScript(
      "(" +
        checkFn.toString() +
        ")(" +
        JSON.stringify(needle) +
        "," +
        (caseSensitive ? "true" : "false") +
        "," +
        (excludeEditable ? "true" : "false") +
        "," +
        JSON.stringify(selector) +
        "," +
        (visibleOnly ? "true" : "false") +
        ")",
    ),
    returnByValue: true,
  });
  if (res && res.exceptionDetails) {
    if (selector) {
      throw new Error("Invalid selector for browser_wait_for: " + selector);
    }
    throw transientReadError(
      "Could not read the page text; it may be navigating.",
    );
  }
  const val = res && res.result ? res.result.value : undefined;
  if (typeof val === "boolean") {
    return val;
  }
  if (!val || typeof val !== "object" || val.transient) {
    throw transientReadError(
      "Could not read the page text; it may be navigating.",
    );
  }
  return val.matched === true;
}

const WAIT_POLL_BACKOFF_MS = [50, 100, 150, 200];

function parseWaitCondition(spec) {
  const absent = spec.absent === true;
  const text =
    typeof spec.text === "string" && spec.text.length > 0 ? spec.text : null;
  const caseSensitive = spec.case_sensitive !== false;
  const excludeEditable = spec.exclude_editable === true;
  const urlSub =
    typeof spec.url_contains === "string" && spec.url_contains.length > 0
      ? spec.url_contains
      : null;
  const urlRegexRaw =
    typeof spec.url_regex === "string" && spec.url_regex.length > 0
      ? spec.url_regex
      : null;
  const urlRegex = urlRegexRaw ? compileSafeUrlRegex(urlRegexRaw) : null;
  const selector =
    typeof spec.selector === "string" && spec.selector.length > 0
      ? spec.selector
      : null;
  const visible = spec.visible === true;
  const responseUrl =
    typeof spec.response_url === "string" && spec.response_url.length > 0
      ? spec.response_url
      : null;
  const responseStatus =
    Number.isInteger(spec.response_status) &&
    spec.response_status >= 100 &&
    spec.response_status <= 599
      ? spec.response_status
      : null;
  const netIdle = spec.network_idle === true;
  const count =
    (text ? 1 : 0) +
    (urlSub ? 1 : 0) +
    (urlRegex ? 1 : 0) +
    (selector ? 1 : 0) +
    (responseUrl ? 1 : 0) +
    (netIdle ? 1 : 0);
  const selectorWithText = count === 2 && Boolean(selector) && Boolean(text);
  if (count !== 1 && !selectorWithText) {
    throw new Error(
      "browser_wait_for needs exactly one of text, url_contains, url_regex, selector (optionally with text), response_url, or network_idle.",
    );
  }
  const idleMs = waitDurationMs(spec.idle_ms, "idle_ms", 500, 30000);
  return {
    absent,
    text,
    caseSensitive,
    excludeEditable,
    urlSub,
    urlRegex,
    urlRegexRaw,
    selector,
    visible,
    responseUrl,
    responseStatus,
    netIdle,
    idleMs,
  };
}

function describeWaitCondition(cond) {
  const out = {};
  if (cond.selector) {
    out.selector = cond.selector;
    if (cond.visible) {
      out.visible = true;
    }
  }
  if (cond.text) {
    out.text = cond.text;
    if (!cond.caseSensitive) {
      out.case_sensitive = false;
    }
    if (cond.excludeEditable) {
      out.exclude_editable = true;
    }
  } else if (cond.urlSub) {
    out.url_contains = cond.urlSub;
  } else if (cond.urlRegexRaw) {
    out.url_regex = cond.urlRegexRaw;
  } else if (cond.responseUrl) {
    out.response_url = cond.responseUrl;
    if (cond.responseStatus !== null) {
      out.response_status = cond.responseStatus;
    }
  } else if (cond.netIdle) {
    out.network_idle = true;
    out.idle_ms = cond.idleMs;
  }
  if (cond.absent) {
    out.absent = true;
  }
  return out;
}

// Gather live page/frame state on wait_for timeout so agents immediately see why a regex,
// selector, or `any` entry failed instead of receiving a bare timed_out: true.
async function waitTimeoutDiagnostics(
  tab,
  tabId,
  frameTarget,
  conditions,
  isAny,
) {
  let url;
  let title;
  if (frameTarget && frameTarget.sessionId) {
    const res = await sendCdp(
      tabId,
      "Runtime.evaluate",
      {
        expression:
          "({url:String(location.href||''),title:String(document.title||'')})",
        returnByValue: true,
      },
      frameTarget.sessionId,
    ).catch(() => null);
    const val = res && res.result ? res.result.value : null;
    url =
      (val && typeof val.url === "string" && val.url) ||
      (frameTarget.child && frameTarget.child.url) ||
      "";
    title = val && typeof val.title === "string" ? val.title : "";
  } else {
    const info = await tabInfo(tabId).catch(() => null);
    url = info && typeof info.url === "string" ? info.url : "";
    title = info && typeof info.title === "string" ? info.title : "";
  }
  const diag = {};
  if (url) {
    diag.url = url.length > 512 ? url.slice(0, 512) + "\u2026" : url;
  }
  if (title) {
    diag.title = title.length > 160 ? title.slice(0, 160) + "\u2026" : title;
  }
  if (isAny) {
    diag.conditions = conditions.map((cond, index) => ({
      index,
      matched: false,
      ...describeWaitCondition(cond),
    }));
  }
  if (conditions.some((c) => c.netIdle)) {
    diag.inflight_requests = tab.inflightRequests.size;
  }
  return diag;
}

async function evaluateWaitCondition(tab, tabId, cond, sinceMs) {
  if (cond.netIdle) {
    if (!tab.networkInstrumented) {
      throw new Error(
        "network_idle is unavailable: the Network domain is not instrumenting this tab.",
      );
    }
    return (
      tab.inflightRequests.size === 0 &&
      Date.now() - tab.lastNetworkActivityMs >= cond.idleMs
    );
  }
  if (cond.responseUrl) {
    if (!tab.networkInstrumented) {
      throw new Error(
        "response_url is unavailable: the Network domain is not instrumenting this tab.",
      );
    }
    for (let i = tab.networkEntries.length - 1; i >= 0; i -= 1) {
      const entry = tab.networkEntries[i];
      if (!entry || (entry.timestamp_ms || 0) < sinceMs) {
        continue;
      }
      if (!String(entry.url || "").includes(cond.responseUrl)) {
        continue;
      }
      if (
        cond.responseStatus !== null &&
        entry.status !== cond.responseStatus
      ) {
        continue;
      }
      return true;
    }
    return false;
  }
  let hit;
  try {
    if (cond.text) {
      hit = await bodyContainsText(tabId, cond.text, {
        caseSensitive: cond.caseSensitive,
        excludeEditable: cond.excludeEditable,
        selector: cond.selector,
        visible: cond.visible,
      });
    } else if (cond.urlSub || cond.urlRegex) {
      let currentUrl;
      if (tab.activeCdpSessionId) {
        const res = await sendCdp(tabId, "Runtime.evaluate", {
          expression: "String(location.href || '')",
          returnByValue: true,
        }).catch(() => null);
        const child = tab.activeFrameId
          ? tab.childSessions.get(tab.activeFrameId)
          : null;
        currentUrl =
          (res && res.result && typeof res.result.value === "string"
            ? res.result.value
            : "") || (child ? child.url : "");
      } else {
        currentUrl = (await tabInfo(tabId)).url;
      }
      hit = cond.urlSub
        ? currentUrl.includes(cond.urlSub)
        : cond.urlRegex.test(currentUrl);
    } else {
      hit = await selectorPresent(tabId, cond.selector, cond.visible);
    }
  } catch (e) {
    // A page that could not be read this poll establishes NOTHING, so the condition does not
    // hold -- in either polarity. Returning false rather than !hit prevents `absent` from
    // succeeding on a failed read. Caller errors (invalid selector) still fail immediately.
    if (e && e.transient === true) {
      return false;
    }
    throw e;
  }
  return cond.absent ? !hit : hit;
}

// Poll until one condition (or any condition in `any`) holds or the timeout elapses. Read-only:
// never mutates the page. Supports optional `snapshot: true` to return a settled snapshot in the
// same round-trip.
async function handleWaitFor(session, tabId, args) {
  const tab = tabStateOf(session, tabId);
  await ensureAttached(session, tabId);
  const requestedFrame =
    args && typeof args.frame_id === "string" ? args.frame_id.trim() : "";
  const frameTarget = requestedFrame
    ? await resolveFrameTarget(session, tabId, requestedFrame)
    : null;
  const gen = session.commandGeneration;
  const timeout = waitDurationMs(args.timeout_ms, "timeout_ms", 8000, 120000);
  const isAny = Array.isArray(args.any);
  const conditions = isAny
    ? args.any.map((sub) => parseWaitCondition(sub || {}))
    : [parseWaitCondition(args)];
  if (isAny && (conditions.length === 0 || conditions.length > 6)) {
    throw new Error("browser_wait_for any must hold 1 to 6 conditions.");
  }
  const started = Date.now();
  // Match responses from the preceding action (if any) onward so a fast API response arriving
  // between an agent's click turn and wait turn is not missed, while stale prior turns are ignored.
  const sinceMs = tab.lastActionStartedMs || 0;
  const attachSnap = async (result) => {
    if (args && args.snapshot === true && session.tabs.has(tabId)) {
      try {
        result.snapshot = await settledSnapshot(
          session,
          tabId,
          null,
          frameTarget ? frameTarget.frameId : "",
        );
      } catch (error) {
        result.snapshot_error = String(
          error && error.message ? error.message : error,
        );
      }
    }
    return result;
  };
  const evalCondition = (cond) =>
    frameTarget && frameTarget.sessionId
      ? withFrameSession(tab, frameTarget.sessionId, frameTarget.frameId, () =>
          evaluateWaitCondition(tab, tabId, cond, sinceMs),
        )
      : evaluateWaitCondition(tab, tabId, cond, sinceMs);
  let untimed = 0;
  let pollAttempt = 0;
  for (;;) {
    if (gen !== session.commandGeneration) {
      throw new Error(
        "The wait was superseded by a newer command (or the tab session ended).",
      );
    }
    for (let idx = 0; idx < conditions.length; idx += 1) {
      if (await evalCondition(conditions[idx])) {
        const res = {
          ok: true,
          satisfied: true,
          waited_ms: Date.now() - started,
        };
        if (isAny) {
          res.matched_index = idx;
        }
        return await attachSnap(res);
      }
    }
    const elapsed = Date.now() - started;
    if (elapsed >= timeout) {
      const diag = await waitTimeoutDiagnostics(
        tab,
        tabId,
        frameTarget,
        conditions,
        isAny,
      );
      return await attachSnap({
        ok: true,
        result: "timeout",
        satisfied: false,
        timed_out: true,
        waited_ms: elapsed,
        ...diag,
      });
    }
    const step =
      WAIT_POLL_BACKOFF_MS[
        Math.min(pollAttempt, WAIT_POLL_BACKOFF_MS.length - 1)
      ];
    pollAttempt += 1;
    try {
      await pageDelay(tabId, Math.min(step, Math.max(10, timeout - elapsed)));
      untimed = 0;
    } catch (error) {
      untimed += 1;
      if (untimed > MAX_UNTIMED_POLLS) {
        throw error;
      }
    }
  }
}

// Read the live state of a control by ref (value, checked, selected options, contenteditable
// text, disabled). Read-only; constant function body. Everything read here is page-controlled
// data of unbounded size, so each string and the option list are capped -- and a cap that BIT is
// reported, because a silently truncated value reads as the whole value to the model.
async function handleGetValue(session, tabId, args) {
  await ensureAttached(session, tabId);
  requireSnapshotTab(session, tabId);
  const objectId = await resolveNodeObjectId(tabId, args.backendNodeId);
  const getFn = function () {
    const el = this;
    if (!el) {
      return { ok: false, error: "no element" };
    }
    const cap = function (s, n) {
      return s.length > n ? s.slice(0, n) : s;
    };
    const out = { ok: true, tag: String(el.tagName || "").toLowerCase() };
    if ("value" in el) {
      const v = String(el.value);
      out.value = cap(v, 5000);
      if (v.length > 5000) {
        out.value_truncated = true;
      }
    }
    if (typeof el.checked === "boolean") {
      out.checked = el.checked;
    }
    if (el.tagName === "SELECT") {
      out.multiple = Boolean(el.multiple);
      const picked = el.selectedOptions || [];
      out.selected = Array.prototype.slice
        .call(picked, 0, 200)
        .map(function (o) {
          return {
            value: cap(String(o.value), 2048),
            label: cap(String(o.text), 2048),
          };
        });
      out.selected_capped = picked.length > 200;
    }
    if (el.isContentEditable) {
      // innerText preserves paragraph/block breaks (e.g. Lexical, ProseMirror, Threads)
      // whereas textContent collapses adjacent <p>/<div> blocks together with no newline.
      const t = String(
        el.innerText !== undefined ? el.innerText : el.textContent || "",
      );
      out.text = cap(t, 5000);
      if (t.length > 5000) {
        out.text_truncated = true;
      }
    }
    out.disabled = Boolean(el.disabled);
    return out;
  };
  const r = await callOnNode(tabId, objectId, getFn, []);
  if (!r || !r.ok) {
    throw new Error((r && r.error) || "browser_get_value failed");
  }
  return r;
}

// Read one attribute (name given) or all attributes of a ref. Read-only; values and the attribute
// LIST are page-derived and unbounded (hundreds of data-* attributes, a 2 MB data: URI in src), so
// both are capped -- and a cap that bit is reported, because a href cut at exactly 2048 chars
// reads back as a complete URL the model may then navigate to.
async function handleGetAttribute(session, tabId, args) {
  await ensureAttached(session, tabId);
  requireSnapshotTab(session, tabId);
  const objectId = await resolveNodeObjectId(tabId, args.backendNodeId);
  const name = typeof args.name === "string" ? args.name : "";
  const attrFn = function (attributeName) {
    const el = this;
    if (!el || !el.getAttribute) {
      return { ok: false, error: "element has no attributes" };
    }
    const cap = function (v) {
      return String(v).slice(0, 2048);
    };
    const bit = function (v) {
      return String(v).length > 2048;
    };
    if (attributeName) {
      const lower = attributeName.toLowerCase();
      if (lower === "validationmessage") {
        const msg =
          "validationMessage" in el ? String(el.validationMessage || "") : null;
        return {
          ok: true,
          name: attributeName,
          value: msg === null ? null : cap(msg),
        };
      }
      if (lower === "validity") {
        const v = el.validity;
        if (!v) {
          return { ok: true, name: attributeName, value: null };
        }
        const summary = { valid: Boolean(v.valid) };
        const keys = [
          "valueMissing",
          "typeMismatch",
          "patternMismatch",
          "tooLong",
          "tooShort",
          "rangeUnderflow",
          "rangeOverflow",
          "stepMismatch",
          "badInput",
          "customError",
        ];
        for (let k = 0; k < keys.length; k += 1) {
          if (v[keys[k]]) {
            summary[keys[k]] = true;
          }
        }
        return { ok: true, name: attributeName, value: summary };
      }
      const one = el.getAttribute(attributeName);
      if (one === null) {
        if (lower === "visibility" || lower === "pointer-events") {
          const cs = getComputedStyle(el);
          return {
            ok: true,
            name: attributeName,
            value: cs ? cap(cs.getPropertyValue(lower)) : null,
          };
        }
        return { ok: true, name: attributeName, value: null };
      }
      const out = { ok: true, name: attributeName, value: cap(one) };
      if (bit(one)) {
        out.value_truncated = true;
      }
      return out;
    }
    const all = {};
    const cut = [];
    const total = el.attributes.length;
    const shown = total > 200 ? 200 : total;
    for (let i = 0; i < shown; i++) {
      const a = el.attributes[i];
      // defineProperty, not all[a.name] = v: an attribute named __proto__ is a legal attribute,
      // and plain assignment of a string to it sets nothing at all. The attribute would then be
      // missing from a listing whose count still claims it -- the page choosing which of its own
      // attributes the model gets to see.
      Object.defineProperty(all, a.name, {
        value: cap(a.value),
        writable: true,
        enumerable: true,
        configurable: true,
      });
      if (bit(a.value)) {
        cut.push(a.name);
      }
    }
    return {
      ok: true,
      attributes: all,
      count: total,
      capped: total > shown,
      truncated_attributes: cut,
    };
  };
  const r = await callOnNode(tabId, objectId, attrFn, [name]);
  if (!r || !r.ok) {
    throw new Error((r && r.error) || "browser_get_attribute failed");
  }
  return r;
}

// The element's content quad, or null when the page genuinely has no box for it (display:none,
// an unrendered subtree). DOM.getBoxModel also fails for reasons that are NOT facts about the
// layout -- a ref that no longer names a node, a dead session, a transport error -- and those
// must surface as the errors they are: reporting laid_out:false for them tells the model the
// element exists but is hidden, when what actually happened is that nothing could be read.
async function boxModelQuad(tabId, backendNodeId) {
  let model;
  try {
    model = await sendCdp(tabId, "DOM.getBoxModel", { backendNodeId });
  } catch (error) {
    const m = String(error && error.message ? error.message : error);
    if (/could not compute box model/i.test(m)) {
      return null;
    }
    throw new Error(
      "The element's box could not be read (" + m + "); take a fresh snapshot.",
      { cause: error },
    );
  }
  const quad = model && model.model && model.model.content;
  return quad && quad.length >= 8 ? quad : null;
}

async function readComputedStyles(tabId, backendNodeId, props) {
  const objectId = await resolveNodeObjectId(tabId, backendNodeId);
  const styleFn = function (names) {
    const el = this;
    if (!el || typeof getComputedStyle !== "function") {
      return {};
    }
    const cs = getComputedStyle(el);
    const out = {};
    for (let i = 0; i < names.length; i += 1) {
      const prop = names[i];
      Object.defineProperty(out, prop, {
        value: String(cs.getPropertyValue(prop) || "").slice(0, 256),
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    return out;
  };
  return (await callOnNode(tabId, objectId, styleFn, [props])) || {};
}

// Report a ref's geometry, whether it is inside the viewport, and whether an overlay covers its
// center (occlusion). Read-only; scrolls-into-view are not performed here so the box reflects
// where the element actually sits right now. Optional `computed_styles` reads allowlisted CSS
// properties even when the element is unlaid-out (e.g. display:none).
async function handleBox(session, tabId, args) {
  await ensureAttached(session, tabId);
  requireSnapshotTab(session, tabId);
  if (typeof args.backendNodeId !== "number") {
    throw new Error(
      "This action needs a valid element ref from the latest snapshot.",
    );
  }
  let requestedStyles = null;
  if (Array.isArray(args.computed_styles) && args.computed_styles.length > 0) {
    if (args.computed_styles.length > 16) {
      throw new Error("computed_styles takes at most 16 properties.");
    }
    requestedStyles = args.computed_styles.map((p) => {
      const prop = String(p || "")
        .trim()
        .toLowerCase();
      if (!ALLOWED_COMPUTED_STYLES.has(prop)) {
        throw new Error(
          "computed_styles property '" +
            prop +
            "' is not in the read-only allowlist.",
        );
      }
      return prop;
    });
  }
  const [quad, vp, metrics, styles] = await Promise.all([
    boxModelQuad(tabId, args.backendNodeId),
    viewportState(tabId),
    sendCdp(tabId, "Page.getLayoutMetrics", {}).catch(() => null),
    requestedStyles
      ? readComputedStyles(tabId, args.backendNodeId, requestedStyles)
      : Promise.resolve(null),
  ]);
  if (!quad) {
    const unlaid = { ok: true, laid_out: false };
    if (styles) {
      unlaid.computed_styles = styles;
    }
    return unlaid;
  }
  const xs = [quad[0], quad[2], quad[4], quad[6]];
  const ys = [quad[1], quad[3], quad[5], quad[7]];
  const left = Math.min.apply(null, xs),
    top = Math.min.apply(null, ys);
  const right = Math.max.apply(null, xs),
    bottom = Math.max.apply(null, ys);
  const center = quadCenter(quad);
  // Geometry is in CSS px, but browser_click_at takes SCREENSHOT px (device px = CSS px x dpr).
  // They coincide only at dpr 1; on a 125%/150% desktop, a Retina Mac, or a zoomed page, feeding
  // the CSS center to click_at lands the click short of the target. screenshot_center (below)
  // carries the conversion so a caller never has to do it.
  const out = {
    ok: true,
    laid_out: true,
    x: Math.round(left),
    y: Math.round(top),
    width: Math.round(right - left),
    height: Math.round(bottom - top),
    center: { x: Math.round(center.x), y: Math.round(center.y) },
  };
  const view = metrics && metrics.cssVisualViewport;
  if (view) {
    const vw = view.clientWidth || 0,
      vh = view.clientHeight || 0;
    out.in_viewport = left >= 0 && top >= 0 && right <= vw && bottom <= vh;
  } else {
    // Only the CSS metrics answer this: the other members are device pixels, and comparing a CSS
    // box against them would call every element on a 2x display in view.
    out.viewport_unknown = true;
  }
  // viewportState's contract: a failed read returns placeholders behind ok:false, so the dpr is
  // only a real measurement when ok. Emitting the placeholder 1 would state a scale factor the
  // page never reported, which a caller converting device pixels would act on.
  if (vp.ok) {
    out.dpr = vp.dpr;
    // Where the center falls in a viewport browser_screenshot taken at this scroll position and
    // pinch: the quad is in visual-viewport CSS px, and the view spans dpr x pinch-scale device
    // pixels per CSS pixel from the visual viewport's origin, shrunk by the view's own factor.
    // To a tenth of a pixel: a view can be smaller than the page's CSS pixels (a wide viewport
    // shrunk to its cap), where a whole screenshot pixel spans several of them.
    const per = vp.dpr * vp.scale * viewFactor(vp);
    const tenth = (n) => Math.round(n * 10) / 10;
    out.screenshot_center = {
      x: tenth(center.x * per),
      y: tenth(center.y * per),
    };
  } else {
    out.dpr_unknown = true;
  }
  const occ = await occlusionAt(tabId, center.x, center.y, args.backendNodeId, {
    view: vp,
  });
  out.occluded = occ.occluded;
  if (occ.unknown) {
    out.occlusion_unknown = true;
  }
  if (occ.occluded) {
    out.occluded_by = occ.by;
  }
  if (styles) {
    out.computed_styles = styles;
  }
  return out;
}

// Focus a ref (fires the page's focus events, like a real tab-into). Pointer-adjacent and
// non-destructive; used to prepare an element for browser_press_key without a click.
async function handleFocus(session, tabId, args) {
  await ensureAttached(session, tabId);
  requireSnapshotTab(session, tabId);
  if (typeof args.backendNodeId !== "number") {
    throw new Error(
      "This action needs a valid element ref from the latest snapshot.",
    );
  }
  try {
    await sendCdp(tabId, "DOM.focus", { backendNodeId: args.backendNodeId });
  } catch (error) {
    throw new Error(
      "Could not focus the element (it may not be focusable); take a fresh snapshot.",
      { cause: error },
    );
  }
  // DOM.focus resolving is not the element HAVING focus: the focus/focusin handler it just ran
  // can move focus elsewhere synchronously. Reporting ok on the call alone is what would send the
  // next browser_press_key into a control the model never chose, so the post-condition is read
  // back on the node itself.
  if (!(await nodeHasFocus(tabId, args.backendNodeId))) {
    throw new Error(
      "The page moved focus off the element (or it cannot hold focus); take a " +
        "fresh snapshot and target the element that is focused.",
    );
  }
  return { ok: true, focused: true };
}

// Scroll a ref into view (bring an off-screen element on-screen before a screenshot or
// coordinate click). Viewport-only change, like browser_scroll.
async function handleReveal(session, tabId, args) {
  await ensureAttached(session, tabId);
  requireSnapshotTab(session, tabId);
  if (typeof args.backendNodeId !== "number") {
    throw new Error(
      "This action needs a valid element ref from the latest snapshot.",
    );
  }
  try {
    await sendCdp(tabId, "DOM.scrollIntoViewIfNeeded", {
      backendNodeId: args.backendNodeId,
    });
  } catch (error) {
    throw new Error(
      "The element is not laid out (hidden or gone); take a fresh snapshot.",
      { cause: error },
    );
  }
  const target = await resolveActionTarget(tabId, args.backendNodeId).catch(
    () => null,
  );
  if (target) {
    await moveAgentCursor(tabId, target.point.x, target.point.y);
    return { ok: true, laid_out: true, box: quadRect(target.quad) };
  }
  // This tool exists to GUARANTEE the element is on screen before a screenshot or a coordinate
  // click, so the reply carries where it actually landed. A bare ok would be the caller's own
  // request echoed back, with nothing to check the next coordinate against.
  const quad = await boxModelQuad(tabId, args.backendNodeId);
  if (!quad) {
    return { ok: true, laid_out: false };
  }
  return { ok: true, laid_out: true, box: quadRect(quad) };
}

// Names each staged upload's own DevTools object group: the handles a command resolves are
// released when it ends (runCommand), and a staged file has to outlive the piece that began it.
let stagedUploadCount = 0;

// Drop every buffered chunk. Called when the session ends, the bridge drops, or CDP detaches: a
// half-delivered file belongs to a session that no longer exists, and keeping it would carry the
// user's bytes into the next one.
function clearUploads(session) {
  for (const entry of session.uploadChunks.values()) {
    releaseStagedUpload(entry);
  }
  session.uploadChunks.clear();
}

// Let the page drop a staged file's bytes. Fire-and-forget: it runs on teardown paths, and a page
// that has navigated or detached dropped them already.
function releaseStagedUpload(entry) {
  if (!entry || !entry.staged) {
    return;
  }
  void sendCdp(entry.tabId, "Runtime.releaseObjectGroup", {
    objectGroup: entry.group,
  }).catch(() => {});
}

// Drop the uploads a call named, wherever their bytes are: the call is over either way.
function forgetUploads(session, files) {
  for (const file of files) {
    releaseStagedUpload(session.uploadChunks.get(file.upload_id));
    session.uploadChunks.delete(file.upload_id);
  }
}

function evictStaleUploads(session) {
  const cutoff = Date.now() - UPLOAD_TTL_MS;
  for (const [id, entry] of session.uploadChunks) {
    if (
      entry &&
      typeof entry.createdAt === "number" &&
      entry.createdAt < cutoff
    ) {
      releaseStagedUpload(entry);
      session.uploadChunks.delete(id);
    }
  }
}

// One piece of a file. Pieces may arrive in any order; sequence numbers put them back together,
// and a piece that would push this upload past its bounds is refused rather than truncated --
// a truncated file uploaded as though whole is worse than no upload at all.
async function handleUploadChunk(session, args) {
  const id = typeof args.upload_id === "string" ? args.upload_id : "";
  const seq = Number(args.seq);
  const total = Number(args.total);
  const data = typeof args.data === "string" ? args.data : "";
  if (!id || !Number.isInteger(seq) || !Number.isInteger(total) || total < 1) {
    throw new Error("An upload chunk needs upload_id, seq, and total.");
  }
  if (total > MAX_UPLOAD_CHUNKS) {
    throw new Error("The upload has too many pieces.");
  }
  if (seq < 0 || seq >= total) {
    throw new Error("The upload chunk is out of range.");
  }
  evictStaleUploads(session);
  let entry = session.uploadChunks.get(id);
  if (entry && entry.staged) {
    throw new Error("That upload_id is already in use by a staged upload.");
  }
  if (!entry) {
    if (session.uploadChunks.size >= MAX_UPLOADS_IN_FLIGHT) {
      throw new Error("Too many uploads are in flight.");
    }
    entry = { total, pieces: new Map(), bytes: 0, createdAt: Date.now() };
    session.uploadChunks.set(id, entry);
  }
  if (entry.total !== total) {
    throw new Error("The upload's pieces disagree about how many there are.");
  }
  const previous = entry.pieces.get(seq);
  const nextBytes =
    entry.bytes - (previous ? previous.length : 0) + data.length;
  if (nextBytes > MAX_UPLOAD_BASE64) {
    throw new Error("The upload is larger than this bridge carries.");
  }
  entry.pieces.set(seq, data);
  entry.bytes = nextBytes;
  return { ok: true, received: entry.pieces.size, total: entry.total };
}

// Make the object a file's pieces gather in, in the realm of what the file is for -- the element a
// ref names, the input of the picker the page opened, or the window that called
// showOpenFilePicker -- because the final assignment runs on that very object and DevTools passes
// objects only within one realm. It is reachable only through this extension's DevTools handle:
// no page script holds a reference to it.
async function beginStagedUpload(session, tabId, args, total, size) {
  await ensureAttached(session, tabId);
  const tab = tabStateOf(session, tabId);
  const startEpoch = tab.domEpoch;
  stagedUploadCount += 1;
  const group = "ccmcp-upload-" + stagedUploadCount;
  const chooser = tab.fileChooser;
  let anchor;
  if (Number.isInteger(args.backendNodeId)) {
    const resolved = await sendCdp(tabId, "DOM.resolveNode", {
      backendNodeId: args.backendNodeId,
      objectGroup: group,
    });
    anchor = resolved && resolved.object && resolved.object.objectId;
  } else if (chooser && chooser.kind === "picker") {
    const windowObject = await sendCdp(tabId, "Runtime.evaluate", {
      expression: "window",
      objectGroup: group,
    });
    anchor =
      windowObject && windowObject.result && windowObject.result.objectId;
  } else if (chooser && Number.isInteger(chooser.backendNodeId)) {
    const resolved = await sendCdp(tabId, "DOM.resolveNode", {
      backendNodeId: chooser.backendNodeId,
      objectGroup: group,
    });
    anchor = resolved && resolved.object && resolved.object.objectId;
  } else {
    throw new Error(
      "browser_upload needs a ref, or a file picker the page has opened -- and none is open on " +
        "tab " +
        tabId +
        ". Click the page's upload control first (no dialog will appear), or pass the ref of the " +
        "file input or drop zone.",
    );
  }
  if (!anchor) {
    throw new Error("Could not resolve the element; take a fresh snapshot.");
  }
  const created = await sendCdp(tabId, "Runtime.callFunctionOn", {
    objectId: anchor,
    functionDeclaration:
      "function () { return { blob: new Blob([]), pending: [], pendingBytes: 0, bytes: 0 }; }",
    returnByValue: false,
    objectGroup: group,
  });
  const objectId =
    created && !created.exceptionDetails && created.result
      ? created.result.objectId
      : null;
  const entry = {
    staged: true,
    tabId,
    domEpoch: startEpoch,
    createdAt: Date.now(),
    group,
    objectId,
    total,
    size,
    next: 0,
    bytes: 0,
  };
  if (!objectId || tab.domEpoch !== startEpoch) {
    releaseStagedUpload(entry);
    throw new Error("The page could not take the file; nothing was assigned.");
  }
  return entry;
}

// One piece of a file the page will hold (browser_upload, 1.11.0). Pieces come in order, each is
// handed to the page at once, and the worker keeps a count -- so a file is never whole here, and
// its size is bounded by the page and the disk rather than by this worker. A piece that breaks the
// order or the bounds ends the upload: what the page gathered is released, and nothing is assigned.
async function handleUploadStage(session, tabId, args) {
  const id = typeof args.upload_id === "string" ? args.upload_id : "";
  const seq = Number(args.seq);
  const total = Number(args.total);
  const size = Number(args.size);
  const data = typeof args.data === "string" ? args.data : "";
  if (
    !id ||
    !Number.isInteger(seq) ||
    !Number.isInteger(total) ||
    total < 1 ||
    !Number.isSafeInteger(size) ||
    size < 0
  ) {
    throw new Error("An upload piece needs upload_id, seq, total, and size.");
  }
  if (size > MAX_STAGED_UPLOAD_BYTES) {
    throw new Error(
      "The file is larger than this extension delivers (" +
        MAX_STAGED_UPLOAD_BYTES / (1024 * 1024 * 1024) +
        " GiB).",
    );
  }
  if (data.length > MAX_STAGE_PIECE_BASE64) {
    throw new Error("An upload piece is larger than one bridge message.");
  }
  if (seq < 0 || seq >= total) {
    throw new Error("The upload piece is out of range.");
  }
  const bytes = base64ByteLength(data);
  if (bytes < 0) {
    throw new Error("The upload piece is not base64.");
  }
  evictStaleUploads(session);
  let entry = session.uploadChunks.get(id);
  if (!entry && seq === 0) {
    if (session.uploadChunks.size >= MAX_STAGED_UPLOADS_IN_FLIGHT) {
      throw new Error("Too many uploads are in flight.");
    }
    entry = await beginStagedUpload(session, tabId, args, total, size);
    session.uploadChunks.set(id, entry);
  }
  const outOfOrder = new Error(
    "The upload's pieces arrived out of order; nothing was assigned. Send it again.",
  );
  if (!entry || !entry.staged) {
    throw outOfOrder;
  }
  const tab = tabStateOf(session, tabId);
  if (entry.tabId !== tabId || entry.total !== total || entry.size !== size) {
    forgetUploads(session, [{ upload_id: id }]);
    throw new Error(
      "The upload's pieces disagree about their tab or file; nothing was assigned.",
    );
  }
  if (entry.domEpoch !== tab.domEpoch) {
    forgetUploads(session, [{ upload_id: id }]);
    throw new Error(
      "The page changed while the file was being delivered; nothing was assigned. Send the upload again.",
    );
  }
  if (seq !== entry.next) {
    forgetUploads(session, [{ upload_id: id }]);
    throw outOfOrder;
  }
  if (entry.bytes + bytes > entry.size) {
    forgetUploads(session, [{ upload_id: id }]);
    throw new Error(
      "The upload's pieces carry more than the file's size; nothing was assigned.",
    );
  }
  try {
    const appended = await sendCdp(tabId, "Runtime.callFunctionOn", {
      objectId: entry.objectId,
      functionDeclaration: String(stageAppendFn),
      arguments: [{ value: data }, { value: STAGE_FOLD_BYTES }],
      returnByValue: true,
    });
    if (appended && appended.exceptionDetails) {
      throw new Error(
        (appended.exceptionDetails.exception &&
          appended.exceptionDetails.exception.description) ||
          appended.exceptionDetails.text ||
          "stage append threw",
      );
    }
  } catch (error) {
    forgetUploads(session, [{ upload_id: id }]);
    throw new Error(
      "The page changed while the file was being delivered (" +
        (error && error.message ? error.message : String(error)) +
        "); nothing was assigned. Send the upload again.",
      { cause: error },
    );
  }
  entry.next += 1;
  entry.bytes += bytes;
  return { ok: true, received: entry.next, total: entry.total };
}

// Put an upload back together, or say it cannot be. Returns null when a piece never arrived,
// which the caller reports rather than assigning a file with a hole in it.
function assembleUpload(session, id) {
  const entry = session.uploadChunks.get(id);
  if (!entry) {
    return null;
  }
  const ordered = [];
  for (let seq = 0; seq < entry.total; seq += 1) {
    const piece = entry.pieces.get(seq);
    if (typeof piece !== "string") {
      return null;
    }
    ordered.push(piece);
  }
  return ordered.join("");
}

// Assign the delivered files to a file input, as the user's own choice would. GATED like every
// other tool that changes the page.
async function handleUpload(session, tabId, args) {
  await ensureAttached(session, tabId);
  const tab = tabStateOf(session, tabId);
  // With no ref, the files answer the picker the page itself asked for (see armFilePickers): the
  // input a script created and clicked -- which is in no document, so no ref could ever name it --
  // or a File System Access picker. With a ref, the element named, as before.
  const byRef = Number.isInteger(args.backendNodeId);
  const chooser = byRef ? null : tab.fileChooser;
  if (byRef) {
    requireSnapshotTab(session, tabId);
  } else if (!chooser) {
    throw new Error(
      "browser_upload needs a ref, or a file picker the page has opened -- and none is open on " +
        "tab " +
        tabId +
        ". Click the page's upload control first (no dialog will appear), or pass the ref of the " +
        "file input or drop zone.",
    );
  }
  const files = Array.isArray(args.files) ? args.files : [];
  if (!files.length) {
    throw new Error("browser_upload needs at least one file.");
  }
  // Each file is either staged in the page (uploadStage), passed by its handle, or held here in
  // pieces (uploadChunk, from an app older than 1.11.0), passed as base64.
  const payload = [];
  const stages = [];
  for (const file of files) {
    const name = typeof file.name === "string" ? file.name : "file";
    const mime = typeof file.mime === "string" ? file.mime : "";
    const relPath =
      typeof file.rel_path === "string" && file.rel_path.length > 0
        ? file.rel_path
        : "";
    const entry = session.uploadChunks.get(file.upload_id);
    if (entry && entry.staged) {
      if (
        entry.tabId !== tabId ||
        entry.domEpoch !== tab.domEpoch ||
        entry.next !== entry.total ||
        entry.bytes !== entry.size
      ) {
        forgetUploads(session, files);
        throw new Error(
          entry.domEpoch !== tab.domEpoch
            ? "The page changed while the file was being delivered; nothing was assigned. Send the upload again."
            : "The file did not arrive whole; nothing was assigned. Send the upload again.",
        );
      }
      const item = { stage: stages.length, name, mime, size: entry.size };
      if (relPath) {
        item.rel_path = relPath;
      }
      payload.push(item);
      stages.push(entry.objectId);
      continue;
    }
    const data = assembleUpload(session, file.upload_id);
    if (data === null) {
      forgetUploads(session, files);
      throw new Error(
        "The file did not arrive whole; nothing was assigned. Send the upload again.",
      );
    }
    const item = { data, name, mime };
    if (relPath) {
      item.rel_path = relPath;
    }
    payload.push(item);
  }
  const backendNodeId = chooser ? chooser.backendNodeId : args.backendNodeId;
  if (chooser && chooser.kind === "picker") {
    try {
      return await answerFilePicker(tabId, payload, stages);
    } finally {
      tab.fileChooser = null;
      forgetUploads(session, files);
    }
  }
  if (chooser && files.length > 1 && !chooser.multiple && !chooser.directory) {
    forgetUploads(session, files);
    throw new Error(
      "The page's file picker takes one file; it was given " +
        files.length +
        ". Nothing was assigned.",
    );
  }
  let result;
  try {
    const objectId = await resolveNodeObjectId(tabId, backendNodeId);
    const point = await resolveActionPoint(tabId, backendNodeId).catch(
      () => null,
    );
    if (point) {
      await moveAgentCursor(tabId, point.x, point.y);
    }
    // Runs in the page: the File and the DataTransfer are the page's own, which is why this works
    // where the protocol's own file API does not. The resolver's source is inlined into the
    // declaration rather than duplicated, so the page runs the very function the tests exercise.
    const assignFn = function (delivered, ...staged) {
      const transfer = new DataTransfer();
      for (const item of delivered) {
        let content;
        if (typeof item.stage === "number") {
          const stage = staged[item.stage];
          content = new Blob([stage.blob, ...stage.pending]);
        } else {
          const binary = atob(item.data);
          content = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i += 1) {
            content[i] = binary.charCodeAt(i);
          }
        }
        const constructed = new File(
          [content],
          item.name,
          item.mime ? { type: item.mime } : undefined,
        );
        if (typeof item.rel_path === "string" && item.rel_path.length > 0) {
          Object.defineProperty(constructed, "webkitRelativePath", {
            value: item.rel_path,
            enumerable: true,
          });
        }
        transfer.items.add(constructed);
      }
      const found = resolveFileInputFrom(this);
      if (found.error && !found.none) {
        return { ok: false, error: found.error };
      }
      if (found.error) {
        // No file input anywhere near it: a drop zone, which takes files only by drag and drop.
        // Deliver them the way a drag from the desktop would. A drop zone accepts a drag by
        // cancelling dragover; an element that does not was never going to take files, and saying
        // "uploaded" for a drop nothing caught would be a claim about the page nobody observed.
        const drag = (type) =>
          new DragEvent(type, {
            bubbles: true,
            cancelable: true,
            composed: true,
            dataTransfer: transfer,
          });
        this.dispatchEvent(drag("dragenter"));
        const accepted = !this.dispatchEvent(drag("dragover"));
        if (!accepted) {
          this.dispatchEvent(drag("dragleave"));
          return {
            ok: false,
            error:
              found.error + ", and it does not accept dropped files either",
          };
        }
        this.dispatchEvent(drag("drop"));
        const dropped = [];
        for (const file of transfer.files) {
          const entry = { name: file.name, size: file.size, type: file.type };
          if (file.webkitRelativePath) {
            entry.relative_path = file.webkitRelativePath;
          }
          dropped.push(entry);
        }
        return { ok: true, files: dropped, delivered_by: "drop" };
      }
      const el = found.input;
      if (delivered.length > 1 && !el.multiple && !el.webkitdirectory) {
        return {
          ok: false,
          error: "that file input takes one file; it is not marked multiple",
        };
      }
      if (el.disabled) {
        return { ok: false, error: "that file input is disabled" };
      }
      el.files = transfer.files;
      // What the input holds is read BEFORE the page hears about it: many sites read the file in
      // their change handler and then empty the input (GitHub does), and a list read afterwards
      // reported a successful upload as no files at all.
      const assigned = [];
      for (const file of el.files) {
        const entry = { name: file.name, size: file.size, type: file.type };
        if (file.webkitRelativePath) {
          entry.relative_path = file.webkitRelativePath;
        }
        assigned.push(entry);
      }
      // A page learns about a user's choice through these two events; a site listening for only one
      // of them would otherwise never see the file.
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      const reply = { ok: true, files: assigned, delivered_by: "input" };
      if (el.files.length === 0 && assigned.length > 0) {
        reply.page_cleared_input = true; // the page took the files and reset its input, as sites do
      }
      return reply;
    };
    // The page gets one self-contained declaration: the resolver's own source in place of the name
    // the worker knows it by. Nothing is re-implemented for the page, so what runs there and what
    // the unit tests call are the same function.
    const declaration = String(assignFn).replace(
      "resolveFileInputFrom(this)",
      `(${String(resolveFileInputFrom)})(this)`,
    );
    result = await sendCdp(tabId, "Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: declaration,
      arguments: [
        { value: payload },
        ...stages.map((handle) => ({ objectId: handle })),
      ],
      returnByValue: true,
      objectGroup: CDP_OBJECT_GROUP,
    });
  } finally {
    // The bytes have served their purpose either way, and holding them past the call keeps the
    // user's file in a worker -- or a page -- for no reason.
    forgetUploads(session, files);
  }
  const value = result && result.result && result.result.value;
  if (!value || !value.ok) {
    throw new Error(
      (value && value.error) || "The file could not be assigned.",
    );
  }
  if (chooser) {
    tab.fileChooser = null; // answered; the page has its files
  }
  const reply = {
    ok: true,
    files: value.files,
    delivered_by: value.delivered_by,
  };
  // The page's own change handler took the files and emptied its input, as most upload widgets
  // do. Said so the model does not read an input that is empty again as an upload that failed.
  if (value.page_cleared_input === true) {
    reply.page_cleared_input = true;
  }
  return reply;
}

// Answer a File System Access picker the page is waiting on (see filePickerShimScript) with the
// agent's files, as handles the page reads them through. Runs in the page; closes over nothing.
async function answerFilePicker(tabId, payload, stages = []) {
  const windowObject = await sendCdp(tabId, "Runtime.evaluate", {
    expression: "window",
    objectGroup: CDP_OBJECT_GROUP,
  });
  const objectId =
    windowObject && windowObject.result && windowObject.result.objectId;
  if (!objectId) {
    throw new Error("The page could not be reached to answer its file picker.");
  }
  const answerFn = function (delivered, stateKey, ...staged) {
    const state = this[stateKey];
    if (!state || !state.pending) {
      return {
        ok: false,
        error:
          "no file picker is waiting on this page any more (it was answered, cancelled, or " +
          "timed out); click the page's upload control again",
      };
    }
    if (delivered.length > 1 && !state.pending.multiple) {
      return { ok: false, error: "the page's file picker takes one file" };
    }
    const handles = delivered.map((item) => {
      let content;
      if (typeof item.stage === "number") {
        const stage = staged[item.stage];
        content = new Blob([stage.blob, ...stage.pending]);
      } else {
        const binary = atob(item.data);
        content = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) {
          content[i] = binary.charCodeAt(i);
        }
      }
      const file = new File(
        [content],
        item.name,
        item.mime ? { type: item.mime } : undefined,
      );
      // What a page does with an opened handle: read its name and kind, get the file, check or ask
      // for permission. Writing back (createWritable) is a save picker's job and is not offered.
      const handle = {
        kind: "file",
        name: file.name,
        getFile: () => Promise.resolve(file),
        queryPermission: () => Promise.resolve("granted"),
        requestPermission: () => Promise.resolve("granted"),
        isSameEntry: (other) => Promise.resolve(other === handle),
      };
      if (typeof FileSystemFileHandle === "function") {
        Object.setPrototypeOf(handle, FileSystemFileHandle.prototype);
      }
      return handle;
    });
    const pending = state.pending;
    state.pending = null;
    pending.resolve(handles);
    return {
      ok: true,
      files: delivered.map((item, i) => ({
        name: item.name,
        size: !handles[i]
          ? 0
          : typeof item.stage === "number"
            ? item.size
            : atob(item.data).length,
        type: item.mime || "",
      })),
    };
  };
  const result = await sendCdp(tabId, "Runtime.callFunctionOn", {
    objectId,
    functionDeclaration: String(answerFn),
    arguments: [
      { value: payload },
      { value: PICKER_STATE_KEY },
      ...stages.map((handle) => ({ objectId: handle })),
    ],
    returnByValue: true,
    objectGroup: CDP_OBJECT_GROUP,
  });
  const value = result && result.result && result.result.value;
  if (!value || !value.ok) {
    throw new Error(
      (value && value.error) || "The file picker was not answered.",
    );
  }
  return { ok: true, files: value.files, delivered_by: "picker" };
}

// Programmatic el.click() in-page, as a fallback when a real pointer click cannot land (target
// occluded by an overlay, zero-box but present, or a control that ignores synthetic pointer
// events). GATED like browser_click. Constant function body.
async function handleJsClick(session, tabId, args) {
  const tab = tabStateOf(session, tabId);
  await ensureAttached(session, tabId);
  requireSnapshotTab(session, tabId);
  const startEpoch = tab.domEpoch;
  const objectId = await resolveNodeObjectId(tabId, args.backendNodeId);
  const target = await resolveActionTarget(
    tabId,
    args.backendNodeId,
    objectId,
  ).catch(() => null);
  const clickFn = function () {
    const el = this;
    if (!el || typeof el.click !== "function") {
      return { ok: false, error: "element is not clickable" };
    }
    // click() on a DISABLED control dispatches nothing at all, so returning ok would report a
    // click no handler ever saw -- and a submit button gated until a form validates is exactly
    // where the model would believe it had acted.
    if (el.disabled === true) {
      return {
        ok: false,
        error: "the element is disabled; nothing was clicked",
      };
    }
    el.click();
    return {
      ok: true,
      tag: String(el.tagName || "")
        .toLowerCase()
        .slice(0, 40),
    };
  };
  const [, r] = await Promise.all([
    target
      ? moveAgentCursor(tabId, target.point.x, target.point.y)
      : Promise.resolve(),
    callOnNode(tabId, objectId, clickFn, []),
  ]);
  if (!r || !r.ok) {
    throw new Error((r && r.error) || "browser_js_click failed");
  }
  // Give async framework click handlers (React MessageChannel / rAF dialog renders) a brief
  // tick to commit DOM updates before withChanges reads the mutation counter.
  if (tab.domEpoch === startEpoch) {
    await pageDelay(tabId, 45).catch(() => {});
  }
  return { ok: true, tag: r.tag || "" };
}

// Whether this browser runs on macOS, asked of Chrome once. A failed lookup is not treated as
// "not macOS": that would quietly send key chords that edit nothing, so the error fails the
// command instead and the next call asks again.
let macPlatform = null;
async function isMacPlatform() {
  if (macPlatform === null) {
    const info = await chrome.runtime.getPlatformInfo();
    macPlatform = info.os === "mac";
  }
  return macPlatform;
}

async function dispatchKey(tabId, def, modifiers) {
  const isMac = await isMacPlatform();
  const sent = [
    sendCdp(
      tabId,
      "Input.dispatchKeyEvent",
      keyDownEvent(def, modifiers, isMac),
    ),
    sendCdp(
      tabId,
      "Input.dispatchKeyEvent",
      Object.assign({ type: "keyUp" }, keyEventBase(def, modifiers)),
    ),
  ];
  for (const pending of sent) {
    pending.catch(() => {});
  }
  await Promise.all(sent);
}

// Where a global key press is about to land: the page's view of document.activeElement, reduced
// to a short descriptor. This is REPORTING, not a boundary (the page owns its focus and can move
// it), and it exists so a key that went somewhere the model did not expect is visible in the
// reply instead of invisible. A failed read is not reported as "nothing focused" -- it fails the
// command, because an unattributable key press is exactly what this is meant to prevent.
async function focusedElementInfo(tabId) {
  const res = await sendCdp(tabId, "Runtime.evaluate", {
    expression:
      "(function(){var e=document.activeElement;" +
      "while(e&&e.shadowRoot&&e.shadowRoot.activeElement){e=e.shadowRoot.activeElement;}" +
      "if(!e){return null;}" +
      "return {tag:String(e.tagName||'').toLowerCase().slice(0,40)," +
      "id:String(e.id||'').slice(0,120),name:String(e.name||'').slice(0,120)," +
      "type:String(e.type||'').slice(0,40)};})()",
    returnByValue: true,
  });
  const value = res && res.result ? res.result.value : undefined;
  if (value === undefined) {
    throw new Error(
      "Could not read which element has focus; take a fresh snapshot.",
    );
  }
  return value;
}

async function handlePressKey(session, tabId, args) {
  await ensureAttached(session, tabId);
  const tab = tabStateOf(session, tabId);
  const { modifiers, def } = parseChord(args.keys);
  const state =
    args && typeof args.state === "string" && args.state.length > 0
      ? args.state.toLowerCase()
      : "press";
  if (state !== "press" && state !== "down" && state !== "up") {
    throw new Error(
      'browser_press_key state must be "press", "down", or "up".',
    );
  }
  // The key goes to whatever the page has focused -- which the page itself can move between a
  // browser_click/browser_focus and this call. Read the target first so the reply says WHERE the
  // key went, not only what was sent.
  const focus = await focusedElementInfo(tabId);
  if (state === "down") {
    const isMac = await isMacPlatform();
    await sendCdp(
      tabId,
      "Input.dispatchKeyEvent",
      keyDownEvent(def, modifiers, isMac),
    );
    if (tab.heldKeys.size < 16) {
      tab.heldKeys.set(def.code, { def, modifiers });
    }
    return { ok: true, keys: String(args.keys), state: "down", focus };
  }
  if (state === "up") {
    await sendCdp(
      tabId,
      "Input.dispatchKeyEvent",
      Object.assign({ type: "keyUp" }, keyEventBase(def, modifiers)),
    );
    tab.heldKeys.delete(def.code);
    return { ok: true, keys: String(args.keys), state: "up", focus };
  }
  // Copy, cut and paste are the agent's own clipboard's, never the system's: answered here and
  // not sent to Chrome as keys, which is what would read or write the clipboard every agent and
  // the user share (see "Agent clipboards").
  const clipboardOp = clipboardChord(def, modifiers);
  if (clipboardOp) {
    const clipboard = await runClipboardOp(session, tabId, clipboardOp);
    return { ok: true, keys: String(args.keys), focus, clipboard };
  }
  await dispatchKey(tabId, def, modifiers);
  return { ok: true, keys: String(args.keys), focus };
}

// Wait `ms` in the page after a wheel event and return `{ settled: false, offsets }` in one
// CDP round-trip so an edge or timed-out scroll does not need a second scrollOffsets read.
function scrollTimeoutOffsets(tabId, x, y, ms) {
  const wait = Math.max(0, Math.round(Number(ms) || 0));
  return sendCdp(tabId, "Runtime.evaluate", {
    expression:
      `new Promise(function(done){` +
      SCROLLER_PATH_SOURCE +
      `var read=${scrollOffsetsFn.toString()};` +
      `setTimeout(function(){done({settled:false,offsets:read(${Number(x)}, ${Number(y)})});},${wait});})`,
    awaitPromise: true,
    returnByValue: true,
    timeout: wait + PAGE_DELAY_GRACE_MS,
  }).then(
    (res) => (res && res.result ? res.result.value : null),
    () => null,
  );
}

// A promise for the offsets the page comes to rest at, away from `before`; null if it never does
// (or `{ settled, offsets }` when `timeoutMs` is passed, avoiding extra pageDelay/scrollOffsets).
function armScrollEnd(tabId, x, y, before, timeoutMs) {
  const params = {
    expression: scrollEndScript(x, y, before, timeoutMs),
    awaitPromise: true,
    returnByValue: true,
  };
  if (typeof timeoutMs === "number") {
    params.timeout = Math.max(0, Math.round(timeoutMs)) + PAGE_DELAY_GRACE_MS;
  }
  return sendCdp(tabId, "Runtime.evaluate", params).then(
    (res) => (res && res.result ? res.result.value : null),
    () => null,
  );
}

// Does the point still land on the element the caller named, or on something inside it? Asked of
// the element itself, so it survives a page that moved between the box read and this question --
// which is the whole reason it is asked. A wheel dispatched at a point that misses its element
// scrolls a stranger and reports the element the caller asked for.
async function pointLandsOn(
  tabId,
  backendNodeId,
  x,
  y,
  existingObjectId = null,
) {
  let objectId = existingObjectId;
  if (!objectId) {
    const resolved = await sendCdp(tabId, "DOM.resolveNode", {
      backendNodeId,
      // Tagged so the handle this pins is released with the rest of the command's group; an
      // untagged one would pin the node in the renderer for the life of the document.
      objectGroup: CDP_OBJECT_GROUP,
    }).catch(() => null);
    objectId = resolved && resolved.object && resolved.object.objectId;
  }
  if (!objectId) {
    return { known: false, onTarget: true, hit: null, target: null };
  }
  const answer = await sendCdp(tabId, "Runtime.callFunctionOn", {
    objectId,
    functionDeclaration: `(${pointLandsOnFn.toString()})`,
    arguments: [{ value: Number(x) }, { value: Number(y) }],
    returnByValue: true,
  }).catch(() => null);
  const value = answer && answer.result ? answer.result.value : null;
  // An unanswerable hit test must not refuse a scroll that would have worked.
  if (!value || typeof value.onTarget !== "boolean") {
    return { known: false, onTarget: true, hit: null, target: null };
  }
  return {
    known: true,
    onTarget: value.onTarget,
    hit: value.hit,
    target: value.target,
  };
}

// Single-pass scroll offsets + room/hit context read (1 CDP call instead of 2). Falls back cleanly
// when a unit-test harness mocks the separate scrollContextFn / scrollOffsetsFn shapes.
async function scrollOffsetsAndContext(tabId, x, y) {
  const read = await sendCdp(tabId, "Runtime.evaluate", {
    expression:
      `(function(){${SCROLLER_PATH_SOURCE}` +
      `return (${scrollOffsetsAndContextFn.toString()})(${Number(x)}, ${Number(y)});})()`,
    returnByValue: true,
  }).catch(() => null);
  const value = read && read.result && read.result.value;
  if (
    value &&
    Array.isArray(value.offsets) &&
    value.context &&
    Array.isArray(value.context.scrollers)
  ) {
    return { before: value.offsets, context: value.context };
  }
  const before = await scrollOffsets(tabId, x, y);
  const context =
    value && Array.isArray(value.scrollers)
      ? value
      : await scrollContext(tabId, x, y);
  return { before, context };
}

// The context above, read in the page. Never throws the scroll away: a context that cannot be
// read leaves the reply's diagnosis blank rather than failing a scroll that otherwise worked.
async function scrollContext(tabId, x, y) {
  const read = await sendCdp(tabId, "Runtime.evaluate", {
    expression:
      `(function(){${SCROLLER_PATH_SOURCE}` +
      `return (${scrollContextFn.toString()})(${Number(x)}, ${Number(y)});})()`,
    returnByValue: true,
  }).catch(() => null);
  const value = read && read.result && read.result.value;
  return value && Array.isArray(value.scrollers)
    ? value
    : { hit: null, scrollers: [] };
}

async function scrollOffsets(tabId, x, y) {
  const read = await sendCdp(tabId, "Runtime.evaluate", {
    expression:
      `(function(){${SCROLLER_PATH_SOURCE}` +
      `return (${scrollOffsetsFn.toString()})(${Number(x)}, ${Number(y)});})()`,
    returnByValue: true,
  });
  const offsets = read && read.result && read.result.value;
  if (!Array.isArray(offsets)) {
    throw new Error("Could not read the page's scroll position.");
  }
  return offsets;
}

async function handleScroll(session, tabId, args) {
  await ensureAttached(session, tabId);
  const toEdge =
    args && typeof args.to === "string" && args.to.trim().length > 0
      ? scrollEdge(args.to)
      : null;
  const amount = toEdge ? 0 : scrollAmountPx(args.amount);
  const dir = toEdge ? null : scrollDirection(args.direction);
  const deltaX = dir === "left" ? -amount : dir === "right" ? amount : 0;
  const deltaY = dir === "up" ? -amount : dir === "down" ? amount : 0;
  let point;
  if (typeof args.backendNodeId === "number") {
    requireSnapshotTab(session, tabId);
    let target = await resolveActionTarget(tabId, args.backendNodeId, null, {
      flushFrameMs: 35,
    });
    point = target.point;
    // The box is read after the page has settled, but a page can move for reasons of its own
    // between that read and this wheel. Ask the element, and take the box once more if it says
    // the point has slipped off it.
    let landing = await pointLandsOn(
      tabId,
      args.backendNodeId,
      point.x,
      point.y,
      target.objectId,
    );
    if (landing.known && !landing.onTarget) {
      target = await resolveActionTarget(
        tabId,
        args.backendNodeId,
        target.objectId,
        { flushFrameMs: 35 },
      );
      point = target.point;
      landing = await pointLandsOn(
        tabId,
        args.backendNodeId,
        point.x,
        point.y,
        target.objectId,
      );
    }
    if (landing.known && !landing.onTarget) {
      throw new Error(
        "The scroll could not be aimed at " +
          (landing.target || "that element") +
          ": the point on it (" +
          Math.round(point.x) +
          ", " +
          Math.round(point.y) +
          ") lands on " +
          (landing.hit || "nothing") +
          " instead. Something is drawn over it, or the page is still moving " +
          "under it; take a fresh snapshot and try again.",
      );
    }
  } else {
    // The point decides WHICH scroller receives the wheel event, so a made-up one scrolls a
    // container the caller never named. A viewport that cannot be read is not a viewport of
    // 800x600 sitting at (200,200); it is an unknown, and the scroll cannot be placed.
    const metrics = await sendCdp(tabId, "Page.getLayoutMetrics", {});
    // The CSS metrics only: the other members are device pixels, and placing the wheel at those
    // coordinates would put it outside the viewport on any scaled display.
    const vp = metrics && metrics.cssVisualViewport;
    if (!vp || !(vp.clientWidth > 0) || !(vp.clientHeight > 0)) {
      throw new Error(
        "Could not read the viewport to place the scroll; take a fresh snapshot.",
      );
    }
    point = { x: vp.clientWidth / 2, y: vp.clientHeight / 2 };
  }
  // Read offsets and room before scrolling in one DOM walk.
  const { before, context } = await scrollOffsetsAndContext(
    tabId,
    point.x,
    point.y,
  );
  if (toEdge) {
    const tab = tabStateOf(session, tabId);
    const hasTargetRef = typeof args.backendNodeId === "number";
    await moveAgentCursor(tabId, point.x, point.y);
    const jumped = await sendCdp(tabId, "Runtime.evaluate", {
      expression: `(${scrollToEdgeFn.toString()})(${Number(point.x)}, ${Number(point.y)}, ${JSON.stringify(toEdge)})`,
      returnByValue: true,
    });
    const jumpVal = jumped && jumped.result && jumped.result.value;
    let after = await scrollOffsets(tabId, point.x, point.y);
    const scrolled = scrollDistance(before, after);
    let atEdge = Boolean(jumpVal && jumpVal.at_edge);
    let remainingRoom =
      jumpVal && typeof jumpVal.room === "number" ? jumpVal.room : 0;
    let moreLoaded = false;
    let loading = false;
    // Infinite/virtualized feeds (X, Threads, Facebook) append or swap rows asynchronously after
    // reaching the bottom; wait briefly so IntersectionObserver/scroll listeners can run and
    // never report at_edge:true while a fetch is still pending.
    if (toEdge === "bottom" && (scrolled.y > 0 || atEdge)) {
      await pageDelay(tabId, 120).catch(() => {});
      if (tab.inflightRequests && tab.inflightRequests.size > 0) {
        await pageDelay(tabId, 180).catch(() => {});
      }
      const post = await scrollOffsetsAndContext(tabId, point.x, point.y).catch(
        () => null,
      );
      if (post && post.context) {
        const postRoom = scrollRoom(post.context, 1, 0);
        if (postRoom > remainingRoom) {
          remainingRoom = postRoom;
          atEdge = false;
          moreLoaded = true;
        }
        if (Array.isArray(post.before)) {
          after = post.before;
        }
      }
      if (atEdge && tab.inflightRequests && tab.inflightRequests.size > 0) {
        atEdge = false;
        loading = true;
      }
    }
    const edgeReply = {
      ok: true,
      to: toEdge,
      scrolled: scrollDistance(before, after),
      at_edge: atEdge,
      settled: !loading,
      point: { x: Math.round(point.x), y: Math.round(point.y) },
      room: remainingRoom,
    };
    if (hasTargetRef && context.hit) {
      edgeReply.hit = context.hit;
    }
    if (moreLoaded) {
      edgeReply.more_content_loaded = true;
    }
    if (loading) {
      edgeReply.loading = true;
    }
    return edgeReply;
  }
  const room = scrollRoom(context, deltaY, deltaX);
  const waitTimeoutMs =
    room > 0 ? SCROLL_END_TIMEOUT_MS : SCROLL_EDGE_TIMEOUT_MS;
  // Ordered on the CDP channel: move cursor, arm in-page scrollend listener (with the full
  // leak-cleanup timeout SCROLL_END_PAGE_TIMEOUT_MS so it never expires while a large wheel is
  // still being acknowledged), then dispatch the wheel event. Overlapping avoids stalling the
  // wheel behind a cold cursor-overlay commit while preserving the full post-wheel timeout.
  const cursorMove = moveAgentCursor(tabId, point.x, point.y);
  cursorMove.catch(() => {});
  const ended = armScrollEnd(tabId, point.x, point.y, before);
  ended.catch(() => {});
  await dispatchMouse(tabId, "mouseWheel", point.x, point.y, {
    deltaX,
    deltaY,
  });
  await cursorMove;
  const started = Date.now();
  const outcome = await Promise.race([
    ended,
    scrollTimeoutOffsets(tabId, point.x, point.y, waitTimeoutMs),
  ]);
  let after;
  let settled;
  if (
    outcome &&
    typeof outcome === "object" &&
    !Array.isArray(outcome) &&
    Array.isArray(outcome.offsets)
  ) {
    after = outcome.offsets;
    settled = outcome.settled === true;
  } else if (Array.isArray(outcome)) {
    after = outcome;
    settled = true;
  } else {
    after = await scrollOffsets(tabId, point.x, point.y);
    settled = false;
  }
  // Matched name by name, as scrollDistance and the in-page watcher are: the chain under the point
  // changes composition as content moves, and an entry appearing or leaving is not movement.
  const moved = scrollMovedFn(before, after);
  if (!settled && !moved && room > 0) {
    // Nothing moved, and there WAS somewhere to go that way -- so this is not an edge. Either the
    // wheel has not been acted on yet (a big delta on a heavily zoomed page is animated) or it
    // never reached the scroller. Waiting tells those apart, where reporting rest here told the
    // caller the page had finished moving when it had not started.
    //
    // Whichever it was, the page is at rest by the time this returns: it either moved and then
    // settled, or the grace expired with nothing moving. `scrolled` is measured from the offsets
    // below, so the distance follows whatever actually happened.
    after = await awaitScrollStart(tabId, point.x, point.y, before);
    settled = true;
  } else if (!settled) {
    // Nothing moved and nowhere to go: an edge already reached, which IS rest, and `scrolled` and
    // `room` together say so.
    settled = !moved;
  }
  const reply = {
    ok: true,
    deltaY,
    scrolled: scrollDistance(before, after),
    settled,
    waited_ms: Date.now() - started,
    // What the wheel was aimed at and what it had to work with. scrolled 0 with room left is a
    // wheel that never reached the scroller; scrolled 0 with no room is an edge already reached.
    point: { x: Math.round(point.x), y: Math.round(point.y) },
    hit: context.hit,
    room,
  };
  if (deltaX !== 0) {
    reply.deltaX = deltaX;
  }
  return reply;
}

// -- what the page said, and what it fetched -----------------------------------
//
// Both are read-only: they report what was already recorded by the event handler above and change
// nothing about the page. They exist because the alternative an agent reaches for is arbitrary
// JavaScript evaluation, which would void most of this project's defenses at once -- an eval can
// read storage outside the isolated world, redefine window.confirm past the dialog policy, click
// without any of the freshness gating, and delete the AI CONTROL overlay that is the user's only
// signal that a session is driving. These answer the questions eval is usually asked for, without
// handing the page's own capabilities to the model.

async function handleConsole(session, tabId, args) {
  const tab = tabStateOf(session, tabId);
  await ensureAttached(session, tabId);
  const limit = boundedCount(
    args && args.limit,
    50,
    1,
    MAX_CONSOLE_ENTRIES,
    "browser_console limit",
  );
  const levels =
    args && args.level !== undefined && args.level !== null
      ? String(args.level).trim().toLowerCase()
      : "";
  // A level the caller names but that nothing produces is not an error; it is an empty answer.
  // A level that is not a level at all IS an error: silently returning everything would answer a
  // different question than the one asked.
  const known = ["error", "warning", "info", "log", "debug"];
  if (levels !== "" && known.indexOf(levels) < 0) {
    throw new Error(
      "browser_console level must be one of: " + known.join(", ") + ".",
    );
  }
  const sourceFilter =
    args && args.source !== undefined && args.source !== null
      ? String(args.source).trim().toLowerCase()
      : "";
  const knownSources = ["console", "exception", "browser"];
  if (sourceFilter !== "" && knownSources.indexOf(sourceFilter) < 0) {
    throw new Error(
      "browser_console source must be one of: " + knownSources.join(", ") + ".",
    );
  }
  const textFilter =
    args && typeof args.text === "string" && args.text.length > 0
      ? args.text.toLowerCase()
      : "";
  const allHistory = Boolean(args && args.all_history === true);
  let priorPagesOmitted = 0;
  const matching = tab.consoleEntries.filter((entry) => {
    if (
      !allHistory &&
      entry &&
      typeof entry.epoch === "number" &&
      entry.epoch !== tab.domEpoch
    ) {
      priorPagesOmitted += 1;
      return false;
    }
    if (levels && entry.level !== levels) {
      return false;
    }
    if (sourceFilter) {
      const src = entry.source || "console";
      if (sourceFilter === "browser") {
        if (src === "console" || src === "exception") {
          return false;
        }
      } else if (src !== sourceFilter) {
        return false;
      }
    }
    if (
      textFilter &&
      !String(entry.text || "")
        .toLowerCase()
        .includes(textFilter)
    ) {
      return false;
    }
    return true;
  });
  const shown = boundedTail(matching, limit).map((entry) => {
    if (!entry || entry.epoch === undefined) {
      return entry;
    }
    const { epoch: _epoch, ...rest } = entry;
    return rest;
  });
  const reply = {
    ok: true,
    entries: shown,
    // What is being left out, said plainly in both directions: older entries this reply did not
    // carry, and entries the ring had already discarded. "No errors" and "the errors scrolled
    // off" must never read the same.
    total: matching.length,
    omitted: Math.max(0, matching.length - shown.length),
    dropped: tab.consoleDropped,
    ...(priorPagesOmitted > 0
      ? { prior_pages_omitted: priorPagesOmitted }
      : {}),
  };
  if (args && args.clear === true) {
    tab.consoleEntries = [];
    tab.consoleDropped = 0;
    reply.cleared = true;
  }
  return reply;
}

async function handleNetwork(session, tabId, args) {
  const tab = tabStateOf(session, tabId);
  await ensureAttached(session, tabId);
  if (
    args &&
    typeof args.request_id === "string" &&
    args.request_id.trim().length > 0
  ) {
    const reqId = args.request_id.trim();
    const entry =
      [...tab.networkEntries]
        .reverse()
        .find((item) => item && item.request_id === reqId) || null;
    if (!entry) {
      throw new Error(
        "No buffered network request with request_id " +
          JSON.stringify(reqId) +
          " on this tab; call browser_network to list current request_ids.",
      );
    }
    const detail = tab.networkDetails.get(reqId) || {};
    const out = {
      ok: true,
      request: entry,
      request_headers: detail.request_headers || {},
      response_headers: detail.response_headers || {},
    };
    if (detail.status_text) {
      out.status_text = detail.status_text;
    }
    if (detail.protocol) {
      out.protocol = detail.protocol;
    }
    try {
      const bodyRes = await sendCdp(tabId, "Network.getResponseBody", {
        requestId: reqId,
      });
      const raw =
        bodyRes && typeof bodyRes.body === "string" ? bodyRes.body : "";
      if (bodyRes && bodyRes.base64Encoded) {
        out.base64_encoded = true;
        out.body_bytes = Math.floor((raw.length * 3) / 4);
        out.body_omitted = true;
      } else {
        out.body = raw.slice(0, MAX_NETWORK_BODY_CHARS);
        if (raw.length > MAX_NETWORK_BODY_CHARS) {
          out.body_truncated = true;
          out.body_total_chars = raw.length;
        }
      }
    } catch (error) {
      out.body_unavailable = String(
        error && error.message ? error.message : error,
      ).slice(0, 200);
    }
    return out;
  }
  const limit = boundedCount(
    args && args.limit,
    50,
    1,
    MAX_NETWORK_ENTRIES,
    "browser_network limit",
  );
  const onlyFailed = Boolean(args && args.failed_only === true);
  const urlContains =
    args &&
    typeof args.url_contains === "string" &&
    args.url_contains.length > 0
      ? args.url_contains.toLowerCase()
      : "";
  const resourceType =
    args &&
    typeof args.resource_type === "string" &&
    args.resource_type.trim().length > 0
      ? args.resource_type.trim().toLowerCase()
      : "";
  const methodFilter =
    args && typeof args.method === "string" && args.method.trim().length > 0
      ? args.method.trim().toUpperCase()
      : "";
  const matching = tab.networkEntries.filter((entry) => {
    if (
      onlyFailed &&
      !entry.failed &&
      !(
        entry.status !== null &&
        entry.status !== undefined &&
        entry.status >= 400
      )
    ) {
      return false;
    }
    if (
      urlContains &&
      !String(entry.url || "")
        .toLowerCase()
        .includes(urlContains)
    ) {
      return false;
    }
    if (
      resourceType &&
      String(entry.type || "").toLowerCase() !== resourceType
    ) {
      return false;
    }
    if (
      methodFilter &&
      String(entry.method || "").toUpperCase() !== methodFilter
    ) {
      return false;
    }
    return true;
  });
  const shown = boundedTail(matching, limit);
  const reply = {
    ok: true,
    requests: shown,
    total: matching.length,
    omitted: Math.max(0, matching.length - shown.length),
    dropped: tab.networkDropped,
    // Requests that have not answered yet. Without this, a reply listing nothing reads as "the
    // page asked for nothing" when it may simply still be waiting.
    in_flight: tab.networkPending.size,
  };
  if (args && args.clear === true) {
    tab.networkEntries = [];
    tab.networkDetails.clear();
    tab.networkDropped = 0;
    reply.cleared = true;
  }
  return reply;
}

// -- dialogs -----------------------------------------------------------------
//
// Dialogs are answered automatically by the onEvent handler above so the page never wedges.
// This tool ARMS the response for the NEXT dialog (one-shot) -- use action "accept" before
// the action that pops a confirm()/prompt() you want accepted (with optional text for a
// prompt) -- and reports the last dialog the extension handled. An arm is bound to the document
// it was armed against, so an embedded third-party frame cannot consume it.

async function handleDialog(session, tabId, args) {
  const tab = tabStateOf(session, tabId);
  await ensureAttached(session, tabId);
  // "dismiss" is the documented default, but an unrecognized action is a request we do not
  // understand -- answering it as a dismiss would silently substitute a different answer.
  const action =
    args && args.action !== undefined && args.action !== null
      ? String(args.action)
      : "dismiss";
  if (action !== "accept" && action !== "dismiss") {
    throw new Error('browser_dialog action must be "accept" or "dismiss".');
  }
  const text = args && typeof args.text === "string" ? args.text : undefined;
  // Bind the arm to the document being driven so a third-party iframe in the same tab cannot
  // consume it (see dialogSourceMatches).
  const info = await tabInfo(tabId);
  if (!info.url) {
    throw new Error(
      "browser_dialog could not identify the tab's document to bind the response " +
        "to; take a fresh snapshot.",
    );
  }
  tab.pendingDialogPolicy = {
    accept: action === "accept",
    text,
    origin: originOf(info.url) || info.url,
  };
  return {
    ok: true,
    armed: action,
    last_dialog: tab.lastDialog,
  };
}

// -- navigation + tabs (via chrome.tabs, no debugger banner) ------------------

// Wait for a navigation just requested on tabId to finish. priorUrl is the url the tab showed
// before the request (null for a tab created for this navigation); see tabSettledAt.
//
// Resolves TRUE when the tab reported a completed load, FALSE when the navigation timeout ran out
// first. The two outcomes are not the same fact, and a caller that cannot tell them apart reports
// a load that never finished exactly like one that did. Rejects when the tab itself cannot be
// read, which is neither outcome.
function waitForComplete(tabId, priorUrl, session = null, gen = null) {
  if (session && typeof gen === "number" && session.commandGeneration !== gen) {
    return Promise.reject(new Error("Navigation cancelled."));
  }
  return new Promise((resolve, reject) => {
    let done = false;
    let trackedTabId = tabId;
    // The deadline timer is held so a completed load can cancel it. Left running, every navigate,
    // back/forward and reload pins its listener and this closure alive for the rest of the
    // 15 s window -- in a service worker that is also a keepalive nothing asked for.
    let timer = null;
    const hasOnReplaced = Boolean(
      chrome.tabs &&
      chrome.tabs.onReplaced &&
      typeof chrome.tabs.onReplaced.addListener === "function" &&
      typeof chrome.tabs.onReplaced.removeListener === "function",
    );
    const settle = (fn, value) => {
      if (done) {
        return;
      }
      done = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (onCancel && session && session.cancelWaiters) {
        session.cancelWaiters.delete(onCancel);
      }
      chrome.tabs.onUpdated.removeListener(listener);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      if (hasOnReplaced) {
        chrome.tabs.onReplaced.removeListener(onReplaced);
      }
      fn(value);
    };
    const finish = (completed) => settle(resolve, completed);
    const onCancel =
      session && typeof gen === "number"
        ? () => settle(reject, new Error("Navigation cancelled."))
        : null;
    const listener = (id, info) => {
      if (id === trackedTabId && info.status === "complete") {
        finish(true);
      }
    };
    const onRemoved = (id) => {
      if (id === trackedTabId) {
        settle(reject, new Error("The tab closed while navigating."));
      }
    };
    const onReplaced = (addedTabId, removedTabId) => {
      if (removedTabId === trackedTabId) {
        trackedTabId = addedTabId;
        chrome.tabs.get(trackedTabId).then(
          (tab) => {
            if (tabSettledAt(tab, priorUrl)) {
              finish(true);
            }
          },
          () => {},
        );
      }
    };
    if (onCancel) {
      if (!session.cancelWaiters) {
        session.cancelWaiters = new Set();
      }
      session.cancelWaiters.add(onCancel);
    }
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.onRemoved.addListener(onRemoved);
    if (hasOnReplaced) {
      chrome.tabs.onReplaced.addListener(onReplaced);
    }
    // On this worker's clock, which Chrome coalesces while it is in the background: the page
    // that would keep better time is the one being replaced by this very navigation, so there is
    // none to ask. A late deadline only reports a load that never completed later than it could.
    timer = setTimeout(() => finish(false), NAV_TIMEOUT_MS);
    // A load that finished between the caller requesting it and this listener attaching fires no
    // further event, so the listener alone would sit out the whole 15 s window and then report
    // load_complete:false for a page that IS loaded -- a false statement about the page, not a
    // slow one. Reading the tab once the listener is attached closes that window from the other
    // side: the listener covers everything completing from here on, this read covers anything
    // that completed before it, and neither can miss it.
    chrome.tabs.get(tabId).then(
      (tab) => {
        if (tabSettledAt(tab, priorUrl)) {
          finish(true);
        }
      },
      // A tab that cannot be read (closed mid-navigation) will never complete either. Waiting out
      // the deadline to then call it "did not finish loading" describes the page; the tab being
      // gone is what actually happened, so it is what the caller is told.
      (e) => settle(reject, e instanceof Error ? e : new Error(String(e))),
    );
  });
}

function navigationWaitUntil(args) {
  if (!args || args.wait_until === undefined || args.wait_until === null) {
    return "load";
  }
  const mode = String(args.wait_until).toLowerCase();
  if (mode !== "load" && mode !== "domcontentloaded" && mode !== "commit") {
    throw new Error(
      'wait_until must be "load", "domcontentloaded", or "commit".',
    );
  }
  return mode;
}

// Wait for a navigation to reach waitUntil ("load", "domcontentloaded", or "commit").
// "load" uses waitForComplete verbatim; "domcontentloaded" and "commit" listen on
// chrome.webNavigation (falling back to tabs.onUpdated when unavailable) so slow third-party
// images/trackers do not stall interactive automation.
function waitForNavigation(
  tabId,
  priorUrl,
  waitUntil,
  session = null,
  gen = null,
) {
  if (!waitUntil || waitUntil === "load") {
    return waitForComplete(tabId, priorUrl, session, gen);
  }
  if (session && typeof gen === "number" && session.commandGeneration !== gen) {
    return Promise.reject(new Error("Navigation cancelled."));
  }
  return new Promise((resolve, reject) => {
    let done = false;
    let trackedTabId = tabId;
    let timer = null;
    const webNav = chrome.webNavigation;
    const navEvent =
      waitUntil === "commit"
        ? webNav && webNav.onCommitted
        : webNav && webNav.onDOMContentLoaded;
    const hasNavEvent = Boolean(
      navEvent &&
      typeof navEvent.addListener === "function" &&
      typeof navEvent.removeListener === "function",
    );
    const hasOnReplaced = Boolean(
      chrome.tabs &&
      chrome.tabs.onReplaced &&
      typeof chrome.tabs.onReplaced.addListener === "function" &&
      typeof chrome.tabs.onReplaced.removeListener === "function",
    );
    const settle = (fn, value) => {
      if (done) {
        return;
      }
      done = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (onCancel && session && session.cancelWaiters) {
        session.cancelWaiters.delete(onCancel);
      }
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      if (hasNavEvent) {
        navEvent.removeListener(onNavEvent);
      }
      if (hasOnReplaced) {
        chrome.tabs.onReplaced.removeListener(onReplaced);
      }
      fn(value);
    };
    const finish = (completed) => settle(resolve, completed);
    const onCancel =
      session && typeof gen === "number"
        ? () => settle(reject, new Error("Navigation cancelled."))
        : null;
    const onNavEvent = (details) => {
      if (details && details.tabId === trackedTabId && details.frameId === 0) {
        finish(true);
      }
    };
    const onUpdated = (id, info) => {
      if (id !== trackedTabId) {
        return;
      }
      if (info.status === "complete") {
        finish(true);
      } else if (
        waitUntil === "commit" &&
        info.url &&
        info.url !== priorUrl &&
        info.url !== "about:blank"
      ) {
        finish(true);
      }
    };
    const onRemoved = (id) => {
      if (id === trackedTabId) {
        settle(reject, new Error("The tab closed while navigating."));
      }
    };
    const onReplaced = (addedTabId, removedTabId) => {
      if (removedTabId === trackedTabId) {
        trackedTabId = addedTabId;
        chrome.tabs.get(trackedTabId).then(
          (tab) => {
            if (tabSettledAt(tab, priorUrl)) {
              finish(true);
            } else if (
              waitUntil === "commit" &&
              tab &&
              tab.url &&
              tab.url !== priorUrl &&
              tab.url !== "about:blank"
            ) {
              finish(true);
            }
          },
          () => {},
        );
      }
    };
    if (onCancel) {
      if (!session.cancelWaiters) {
        session.cancelWaiters = new Set();
      }
      session.cancelWaiters.add(onCancel);
    }
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    if (hasNavEvent) {
      navEvent.addListener(onNavEvent);
    }
    if (hasOnReplaced) {
      chrome.tabs.onReplaced.addListener(onReplaced);
    }
    timer = setTimeout(() => finish(false), NAV_TIMEOUT_MS);
    chrome.tabs.get(tabId).then(
      (tab) => {
        if (tabSettledAt(tab, priorUrl)) {
          finish(true);
        } else if (
          waitUntil === "commit" &&
          tab &&
          tab.url &&
          tab.url !== priorUrl &&
          tab.url !== "about:blank"
        ) {
          finish(true);
        }
      },
      (e) => settle(reject, e instanceof Error ? e : new Error(String(e))),
    );
  });
}

// Takes the session it is acting for like every other handler, even though it
// needs nothing from it: dispatchCommand passes it positionally, so a handler
// that omits it receives the session as its tabId and the tab id as its args.
// That is not a type error in JavaScript -- it surfaces as args.url being
// undefined, and the caller is told its perfectly good URL is not http(s).
async function handleNavigate(session, tabId, args) {
  const url = normalizeUrl(args && args.url);
  if (!url) {
    throw new Error(
      "navigate takes an http(s) URL; javascript:, data: and file: URLs are refused.",
    );
  }
  const startGen =
    session && typeof session.commandGeneration === "number"
      ? session.commandGeneration
      : null;
  const waitUntil = navigationWaitUntil(args);
  // Read the outgoing document before asking for the new one, so the wait can tell "the new page
  // is already up" from "the old page is still up because the navigation has not started".
  const before = await chrome.tabs.get(tabId);
  await chrome.tabs.update(tabId, { url });
  // load_complete carries whether the page actually finished loading. Without it a hung or very
  // slow navigation is indistinguishable from a completed one, and the model reads a partial
  // page as the final one.
  const loaded = await waitForNavigation(
    tabId,
    before.url,
    waitUntil,
    session,
    startGen,
  );
  const liveTabId = resolveHeldTabId(session, tabId);
  const info = await tabInfo(liveTabId);
  return { ok: true, url: info.url, title: info.title, load_complete: loaded };
}

async function handleHistory(session, tabId, direction) {
  const startGen =
    session && typeof session.commandGeneration === "number"
      ? session.commandGeneration
      : null;
  const tab = await chrome.tabs.get(tabId);
  if (direction === "back") {
    await chrome.tabs.goBack(tab.id);
  } else {
    await chrome.tabs.goForward(tab.id);
  }
  const loaded = await waitForComplete(tab.id, tab.url, session, startGen);
  const info = await tabInfo(tab.id);
  return { ok: true, url: info.url, title: info.title, load_complete: loaded };
}

async function handleReload(session, tabId, args) {
  const startGen =
    session && typeof session.commandGeneration === "number"
      ? session.commandGeneration
      : null;
  const tab = await chrome.tabs.get(tabId);
  const waitUntil = navigationWaitUntil(args);
  const bypassCache = Boolean(args && args.ignore_cache === true);
  if (bypassCache) {
    await chrome.tabs.reload(tab.id, { bypassCache: true });
  } else {
    await chrome.tabs.reload(tab.id);
  }
  // A reload lands on the same url it started from, so the pre-navigation url never stops
  // matching and the wait rests entirely on the completion event -- which a reload always fires.
  const loaded = await waitForNavigation(
    tab.id,
    tab.url,
    waitUntil,
    session,
    startGen,
  );
  const info = await tabInfo(tab.id);
  return { ok: true, url: info.url, title: info.title, load_complete: loaded };
}

// The tabs of window @p windowId that @p session may see, in tab-strip order: every tab but those
// a session of the other host holds. What a session is told a tab's index is its place in THIS
// list, not Chrome's: Chrome's would leave a gap where the other host's tab sits, and the gap
// alone says that the other application has a tab there.
async function visibleTabs(session, windowId) {
  return (await chrome.tabs.query({ windowId }))
    .filter((t) => !heldByOtherHost(session, t.id))
    .sort((a, b) => a.index - b.index);
}

// @p tab's index as @p session is shown it (see visibleTabs), or -1 when it is not among them.
async function shownIndex(session, tab) {
  const tabs = await visibleTabs(session, tab.windowId);
  return tabs.findIndex((t) => t.id === tab.id);
}

async function handleListTabs(session, args) {
  // Groups a just-held tab is still being put in would list it ungrouped or under no name.
  await groupsSettled();
  const allWindows = Boolean(args && args.all_windows === true);
  const filterAgent =
    args && typeof args.agent === "string" ? args.agent.trim() : "";
  const windowId = allWindows ? null : await sessionWindow(session);
  const groupTitles = new Map();
  const [visible, windowGroups] = await Promise.all([
    allWindows
      ? chrome.tabs
          .query({})
          .then((all) =>
            all
              .filter((t) => !heldByOtherHost(session, t.id))
              .sort((a, b) => a.windowId - b.windowId || a.index - b.index),
          )
      : visibleTabs(session, windowId),
    chrome.tabGroups && typeof chrome.tabGroups.query === "function"
      ? chrome.tabGroups.query(allWindows ? {} : { windowId }).catch(() => [])
      : Promise.resolve([]),
  ]);
  for (const g of windowGroups || []) {
    if (g && typeof g.id === "number") {
      groupTitles.set(g.id, g.title || "");
    }
  }
  const visibleById = new Map();
  for (const t of visible) {
    visibleById.set(t.id, t);
  }
  const namedAgents = new Set();
  for (const st of session.tabs.values()) {
    if (st.agent) {
      namedAgents.add(st.agent);
    }
  }
  const scopedCurrentTabId = (() => {
    if (!filterAgent) {
      return session.currentTabId;
    }
    const cur = session.currentTabId
      ? session.tabs.get(session.currentTabId)
      : null;
    if (cur && (cur.agent || "") === filterAgent) {
      return cur.id;
    }
    let best = null;
    for (const st of session.tabs.values()) {
      if (
        (st.agent || "") === filterAgent &&
        (!best || (st.lastUsedAt || 0) > (best.lastUsedAt || 0))
      ) {
        best = st;
      }
    }
    return best ? best.id : null;
  })();
  const list = [];
  for (const [shown, t] of visible.slice(0, MAX_LIST_TABS).entries()) {
    const entry = {
      index: shown,
      id: t.id,
      tab_id: t.id, // the name every tab-scoped tool's tab_id takes; `id` is kept for older callers
      active: Boolean(t.active),
    };
    if (allWindows) {
      entry.window_id = t.windowId;
    }
    // Say which tabs are this session's (or this agent's when `agent` is passed), and which
    // another session or sibling agent is driving so callers sharing one MCP server never mistake
    // a sibling agent's tab for their own.
    const own = session.tabs.get(t.id);
    if (own) {
      if (filterAgent && (own.agent || "") !== filterAgent) {
        entry.held_by_other_agent = own.agent || "(unnamed)";
      } else {
        entry.held = true;
        entry.opened_by_session = own.origin === "opened";
        if (own.agent) {
          entry.agent = own.agent;
        }
        if (t.id === scopedCurrentTabId) {
          entry.current = true;
        }
      }
    } else if (leaseHolder(t.id, session)) {
      entry.controlled_by_other_session = true;
    }
    capField(entry, "title", t.title, MAX_TAB_TITLE_CHARS);
    capField(entry, "url", t.url, MAX_TAB_URL_CHARS);
    if (typeof t.groupId === "number" && t.groupId >= 0) {
      entry.group_id = t.groupId;
      if (!groupTitles.has(t.groupId)) {
        try {
          const g = await chrome.tabGroups.get(t.groupId);
          groupTitles.set(t.groupId, g.title || "");
        } catch (_e) {
          groupTitles.set(t.groupId, "");
        }
      }
      capField(entry, "group", groupTitles.get(t.groupId), MAX_TAB_TITLE_CHARS);
    }
    list.push(entry);
  }
  // Remember which tab each index named in single-window mode, so an index-addressed action can
  // prove it still names that same tab. In all_windows mode indices span windows, so callers use
  // tab_id and we leave any existing single-window listing untouched.
  if (!allWindows) {
    session.lastTabListing = {
      windowId,
      entries: list.map((e) => ({ index: e.index, id: e.id })),
    };
  }
  // Every tab the session holds, wherever it is: an agent working in two windows still sees its
  // own tabs from either one, by the tab_id it acts on them with. When `agent` is supplied,
  // separate sibling agents' tabs into `other_agent_tabs` so `your_tabs` stays strictly scoped.
  const heldStates = Array.from(session.tabs.values());
  const resolvedHeld = await Promise.all(
    heldStates.map((state) =>
      visibleById.has(state.id)
        ? Promise.resolve(visibleById.get(state.id))
        : chrome.tabs.get(state.id).catch(() => null),
    ),
  );
  const yours = [];
  const otherAgentTabs = [];
  for (let i = 0; i < heldStates.length; i += 1) {
    const state = heldStates[i];
    const tab = resolvedHeld[i];
    if (!tab) {
      continue;
    }
    const entry = { tab_id: tab.id, window_id: tab.windowId };
    if (state.agent) {
      entry.agent = state.agent;
    }
    capField(entry, "title", tab.title, MAX_TAB_TITLE_CHARS);
    capField(entry, "url", tab.url || tab.pendingUrl, MAX_TAB_URL_CHARS);
    if (filterAgent && (state.agent || "") !== filterAgent) {
      otherAgentTabs.push(entry);
    } else {
      if (tab.id === scopedCurrentTabId) {
        entry.current = true;
      }
      yours.push(entry);
    }
  }
  // Counted from the tabs this session may see: the window's whole count, less the listed ones,
  // would number the other host's tabs.
  return {
    tabs: list,
    count: visible.length,
    capped: visible.length > MAX_LIST_TABS,
    your_tabs: yours,
    ...(otherAgentTabs.length > 0 ? { other_agent_tabs: otherAgentTabs } : {}),
    ...(!filterAgent && namedAgents.size > 0
      ? { shared_session_agents: [...namedAgents].sort() }
      : {}),
    // Which Chrome profile this listing is from: the server merges every profile's.
    profile: profileName(session.hub),
  };
}

// An index-addressed tab action is meaningful only against the listing the model read. A tab id
// is the tab's stable identity for its whole lifetime, so compare THAT: if the tab now sitting
// at the index is a different tab -- or the query resolved a different window than the one that
// was listed -- the index no longer names what the operator confirmed. @p index is the index as the
// session was shown it (see visibleTabs), at which @p tab now sits.
function requireListedTab(session, tab, index) {
  if (
    !session.lastTabListing ||
    session.lastTabListing.windowId !== tab.windowId
  ) {
    throw new Error(
      "There is no current tab listing for this window; call browser_tabs before acting on a " +
        "tab index.",
    );
  }
  const listed = session.lastTabListing.entries.find((e) => e.index === index);
  if (!listed || typeof tab.id !== "number" || listed.id !== tab.id) {
    throw new Error(
      "The tabs moved since the last listing (index " +
        index +
        " is a different tab now); " +
        "call browser_tabs again before acting on a tab index.",
    );
  }
}

// The tab at index @p index of the session's window, as the session was shown the window
// (visibleTabs), proved to be the tab the last listing showed there.
async function listedTabAt(session, tabs, index) {
  const tab = tabs[index];
  if (!tab) {
    throw new Error("No tab at index " + index + ".");
  }
  requireListedTab(session, tab, index);
  return tab;
}

// Resolve a comma-separated zero-based tab-index spec to tab ids; default to the active tab. Every
// tab it resolves to is one no other session -- of this host or the other -- is driving: grouping
// or ungrouping one would take it out of that session's group under it.
async function tabIdsFromIndices(session, spec) {
  const windowId = await sessionWindow(session);
  if (spec === undefined || spec === null || String(spec).trim() === "") {
    const [active] = await chrome.tabs.query({ windowId, active: true });
    if (!active) {
      throw new Error("No active tab to group.");
    }
    requireUnleasedTab(session, active);
    return [active.id];
  }
  const tabs = await visibleTabs(session, windowId);
  // Every token has to name a tab. Dropping the ones that do not parse would act on a SUBSET of
  // what was confirmed, and an empty token is worse than that: Number("") is 0, so "0,,1" or a
  // trailing comma would fabricate tab index 0 -- a tab the caller never named.
  const indices = String(spec)
    .split(",")
    .map((token) => {
      const trimmed = token.trim();
      const n = Number(trimmed);
      if (trimmed === "" || !Number.isInteger(n) || n < 0) {
        throw new Error(
          'tab_indices must be comma-separated non-negative integers, e.g. "0,1" (got "' +
            trimmed +
            '").',
        );
      }
      return n;
    });
  const ids = [];
  for (const idx of indices) {
    const t = await listedTabAt(session, tabs, idx);
    requireUnleasedTab(session, t);
    ids.push(t.id);
  }
  return ids;
}

async function tabIdsFromIds(session, rawIds) {
  if (!Array.isArray(rawIds) || rawIds.length === 0) {
    throw new Error("tab_ids must be a non-empty array of positive integers.");
  }
  const ids = [];
  const seen = new Set();
  for (const raw of rawIds) {
    if (!Number.isInteger(raw) || raw <= 0) {
      throw new Error("tab_ids must contain positive integer tab ids.");
    }
    if (seen.has(raw)) {
      continue;
    }
    const tab = heldByOtherHost(session, raw)
      ? null
      : await chrome.tabs.get(raw).catch(() => null);
    if (!tab) {
      throw new Error("There is no tab " + raw + ".");
    }
    requireUnleasedTab(session, tab);
    seen.add(raw);
    ids.push(tab.id);
  }
  return ids;
}

async function handleGroupTabs(session, args) {
  const update = groupUpdateFrom(args);
  const tabIds =
    args && Array.isArray(args.tab_ids)
      ? await tabIdsFromIds(session, args.tab_ids)
      : await tabIdsFromIndices(session, args && args.tab_indices);
  expectGroupChange(tabIds); // the agent arranging tabs is not the user taking one back
  const groupId = await chrome.tabs.group({ tabIds });
  session.lastTabListing = null; // grouping moves tabs together: every index after this is unproven
  if (Object.keys(update).length > 0) {
    await chrome.tabGroups.update(groupId, update);
  }
  // The group's title/color are reported as BROWSER state, so they have to come from the browser.
  // Falling back to the requested values on a failed read would echo the request back as if it
  // had been observed, which is the one thing a read-back exists to rule out.
  const group = await chrome.tabGroups.get(groupId);
  return {
    ok: true,
    group_id: groupId,
    title: group.title || "",
    color: group.color || "",
    tab_count: tabIds.length,
  };
}

async function handleUngroupTabs(session, args) {
  const tabIds =
    args && Array.isArray(args.tab_ids)
      ? await tabIdsFromIds(session, args.tab_ids)
      : await tabIdsFromIndices(session, args && args.tab_indices);
  expectGroupChange(tabIds); // the agent arranging tabs is not the user taking one back
  await chrome.tabs.ungroup(tabIds);
  session.lastTabListing = null; // ungrouping moves tabs out of the group: the indices are unproven
  return { ok: true, ungrouped: tabIds.length };
}

async function tabByIndex(session, index) {
  const tabs = await visibleTabs(session, await sessionWindow(session));
  return await listedTabAt(session, tabs, index);
}

async function handleSelectTab(session, args) {
  requireNotRecording(session, "browser_select_tab");
  const named = args ? args.tab_id : undefined;
  let tab;
  if (named !== undefined && named !== null) {
    if (!Number.isInteger(named) || named <= 0) {
      throw new Error("tab_id must be a positive integer.");
    }
    // A tab the other host holds is, to this session, no tab at all: the same words as an id that
    // names none, so the answer says nothing about the other application.
    tab = heldByOtherHost(session, named)
      ? null
      : await chrome.tabs.get(named).catch(() => null);
    if (!tab) {
      throw new Error("There is no tab " + named + ".");
    }
  } else {
    tab = await tabByIndex(session, suppliedNumber(args && args.index));
  }
  requireUnleasedTab(session, tab);
  // Retarget the session -- and nothing else. The tab is NOT activated: its window shows the tab
  // the user chose to look at, and the session drives this one in the background over the
  // debugger protocol. Neither the tab nor its window is brought forward. The tab is held from
  // here on (a tab of the user's is borrowed, and handed back when the session is done).
  setCurrentTab(session, tab, agentArg(args));
  session.actedTabId = tab.id;
  const info = await tabInfo(tab.id);
  const reply = {
    ok: true,
    index: await shownIndex(session, tab),
    tab_id: tab.id,
    url: info.url,
    title: info.title,
  };
  if (args && args.snapshot === true && session.tabs.has(tab.id)) {
    const startGen =
      session && typeof session.commandGeneration === "number"
        ? session.commandGeneration
        : null;
    try {
      await ensureAttached(session, tab.id);
      reply.snapshot = await settledSnapshot(session, tab.id);
    } catch (error) {
      if (startGen !== null && session.commandGeneration !== startGen) {
        throw error;
      }
      reply.snapshot_error = String(
        error && error.message ? error.message : error,
      );
    }
  }
  return reply;
}

async function handleNewTab(session, args) {
  requireNotRecording(session, "browser_new_tab");
  // A supplied url must be usable. Letting a blank one through opens a blank tab under the guise
  // of having honored the request, which is not the tab the caller asked for.
  if (args && typeof args.url === "string" && args.url.trim().length === 0) {
    throw new Error("newTab url must be http(s).");
  }
  const url = args && args.url ? normalizeUrl(args.url) : null;
  if (args && args.url && !url) {
    throw new Error("newTab url must be http(s).");
  }
  const waitUntil = navigationWaitUntil(args);
  // Open it in the session's window, in the BACKGROUND, and make it the session's tab. The tab
  // the user is looking at stays in front; the session drives this one over the debugger
  // protocol without it ever being shown. Creating it without a window would put it in whichever
  // window the user focused last.
  //
  // With no url it opens on about:blank rather than Chrome's new-tab page: the debugger may not
  // attach to the new-tab page, so a tab opened there could be neither marked as the assistant's
  // nor driven until it had been navigated somewhere else first.
  const tab = await chrome.tabs.create({
    windowId: await sessionWindow(session),
    active: false,
    url: url || "about:blank",
  });
  // Held as one the session opened -- so it is closed when the session is done with it -- in the
  // group of the agent that asked for it.
  holdTab(session, tab, "opened", agentArg(args));
  setCurrentTab(session, tab);
  session.actedTabId = tab.id;
  session.lastTabListing = null; // a new tab shifts what an index names
  // chrome.tabs.create resolves the moment the tab EXISTS -- the target is still in pendingUrl
  // and url is empty. Reporting the requested url here would state that the tab is at a page no
  // load has been attempted for, so wait for the load and report what the tab actually shows
  // (a redirect, an interstitial, or a failed navigation all say so on their own).
  const startGen =
    session && typeof session.commandGeneration === "number"
      ? session.commandGeneration
      : null;
  let loaded = true;
  if (url) {
    // null: a tab created for this navigation has no previous document, so any settled url is
    // this load having landed. waitForNavigation re-reads the tab after attaching its listener,
    // which is what makes a load that finished before the wait began report as complete instead
    // of sitting out the navigation timeout and then denying it loaded.
    loaded = await waitForNavigation(
      tab.id,
      null,
      waitUntil,
      session,
      startGen,
    );
  }
  // The tab is in its agent's group, under its name, before the reply says it is open: grouping
  // can also move it, so its index is read after. Follow onReplaced if Chrome swapped the tab id
  // during initial load/redirect.
  await groupsSettled();
  const liveTabId = resolveHeldTabId(session, tab.id);
  session.actedTabId = liveTabId;
  const now = await chrome.tabs.get(liveTabId);
  const reply = {
    ok: true,
    tab_id: liveTabId,
    index: await shownIndex(session, now),
    url: now.url || now.pendingUrl || "",
    title: now.title || "",
    load_complete: loaded,
  };
  if (args && args.snapshot === true && session.tabs.has(liveTabId)) {
    try {
      reply.snapshot = await settledSnapshot(session, liveTabId);
    } catch (error) {
      if (startGen !== null && session.commandGeneration !== startGen) {
        throw error;
      }
      reply.snapshot_error = String(
        error && error.message ? error.message : error,
      );
    }
  }
  return reply;
}

// Close the tab named by tab_id (one this session holds), by index (from the last listing), or the
// session's current tab. Never a tab another session is driving.
async function handleCloseTab(session, args) {
  const named = args ? args.tab_id : undefined;
  let tab;
  if (named !== undefined && named !== null) {
    if (!Number.isInteger(named) || named <= 0) {
      throw new Error("tab_id must be a positive integer.");
    }
    tab = await heldTab(session, named);
  } else if (args && args.index !== undefined && args.index !== null) {
    tab = await tabByIndex(session, suppliedNumber(args.index));
    requireUnleasedTab(session, tab);
  } else {
    tab = await activeTab(session);
  }
  session.actedTabId = tab.id;
  const index = await shownIndex(session, tab); // where it was, as this session was shown it
  await chrome.tabs.remove(tab.id);
  // Let go of it now rather than when tabs.onRemoved gets round to it, so THIS reply already tells
  // the server to drop the refs bound to it.
  await dropTab(session, tab.id, { closed: true });
  session.lastTabListing = null; // every index after the closed one has shifted
  return { ok: true, index, tab_id: tab.id };
}

// -- browser windows (chrome.windows) ----------------------------------------
//
// A model-opened link can spawn a popup or a new window; browser_windows lists them (and
// browser_tabs lists the tabs inside) so nothing opened off-screen is invisible. window CRUD
// mutates the browser (opening/closing windows), so it is gated at the normal-confirm tier.

async function handleListWindows(session) {
  const wins = await chrome.windows.getAll({ populate: true });
  // Only what the browser actually supplied. A missing type reported as "normal" is a claim about
  // a window nobody read, and an absent tabs array reported as tab_count 0 describes a populated
  // window as empty -- the operator then closes what looks like an empty window.
  //
  // A window whose every tab the other host holds is that application's alone and is not listed:
  // this session could do nothing in it but see that it is there. Its tab count, like every count
  // here, leaves the other host's tabs out.
  const list = [];
  for (const w of wins) {
    const tabs = Array.isArray(w.tabs) ? w.tabs : null;
    if (
      tabs &&
      tabs.length > 0 &&
      tabs.every((t) => heldByOtherHost(session, t.id))
    ) {
      continue;
    }
    const entry = {
      window_id: w.id,
      focused: Boolean(w.focused),
      incognito: Boolean(w.incognito),
    };
    if (typeof w.type === "string") {
      entry.type = w.type;
    }
    if (typeof w.state === "string") {
      entry.state = w.state;
    }
    if (tabs) {
      entry.tab_count = tabs.filter(
        (t) => !heldByOtherHost(session, t.id),
      ).length;
    }
    list.push(entry);
  }
  // Remember which ids were actually shown, so a focus/close can prove the id it was given names
  // a window the caller was told about rather than one it produced on its own.
  session.lastWindowListing = new Set(list.map((w) => w.window_id));
  return { windows: list, profile: profileName(session.hub) };
}

// The Chrome window holding OS focus, or null when the user is working in another application.
async function osFocusedWindowId() {
  const wins = await chrome.windows.getAll().catch(() => []);
  const focused = wins.find((w) => w.focused);
  return focused ? focused.id : null;
}

// Whether windowId takes OS focus within timeoutMs. Focus arrives asynchronously on Wayland and
// macOS, so a single read straight after create() would miss it. Timed by the new window's own
// page where there is one: this worker's clock, coalesced in the background, drew the watch out
// to eleven seconds on a Mac where the answer is always no.
function windowGainsOsFocus(windowId, timeoutMs, tabId) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      chrome.windows.onFocusChanged.removeListener(listener);
      resolve(value);
    };
    const listener = (focusedId) => {
      if (focusedId === windowId) {
        finish(true);
      }
    };
    let timer = null;
    if (typeof tabId === "number") {
      pageDelay(tabId, timeoutMs).then(
        () => finish(false),
        () => finish(false), // the page went away; it cannot be watched any longer either
      );
    } else {
      timer = setTimeout(() => finish(false), timeoutMs);
    }
    chrome.windows.onFocusChanged.addListener(listener);
    // It may already hold focus by the time the listener is attached.
    chrome.windows
      .get(windowId)
      .then((w) => {
        if (w && w.focused) {
          finish(true);
        }
      })
      .catch(() => {});
  });
}

// A window action is meaningful only against a window the caller has been shown. Chrome window
// ids are small sequential integers, so an invented or stale one readily names somebody's live
// window -- and "close" takes it and its tabs down.
function requireListedWindow(session, windowId) {
  if (!session.lastWindowListing || !session.lastWindowListing.has(windowId)) {
    throw new Error(
      "Window " +
        windowId +
        " is not in the current window listing; call " +
        "browser_windows before acting on a window id.",
    );
  }
}

// The window as it exists right now, so the reply attributes the action to something observed
// rather than to the bare integer that was confirmed. Its tab count, as in the listing, leaves out
// the other host's tabs; its tabs (null when the browser did not say) are what a close would take.
async function windowFacts(session, windowId) {
  const win = await chrome.windows.get(windowId, { populate: true });
  const facts = {};
  if (typeof win.type === "string") {
    facts.type = win.type;
  }
  const tabs = Array.isArray(win.tabs) ? win.tabs : null;
  if (tabs) {
    facts.tab_count = tabs.filter(
      (t) => !heldByOtherHost(session, t.id),
    ).length;
  }
  return { facts, tabs };
}

// Closing a window closes every tab in it, so one holding a tab that any other session is driving
// -- of this host or the other -- is not closed: that would end the other agent's work under it.
// A window whose tabs the browser did not report is not closed either: nobody could say what it
// would take with it.
function requireClosableWindow(session, windowId, tabs) {
  if (!tabs) {
    throw new Error(
      "Window " +
        windowId +
        "'s tabs could not be read, so it was not closed. Close this session's own tabs " +
        "with browser_close_tab instead.",
    );
  }
  if (tabs.some((t) => leaseHolder(t.id, session))) {
    throw new Error(
      "Window " +
        windowId +
        " has a tab that another session or application connected to this browser is using, " +
        "so it was not closed. Close this session's own tabs with browser_close_tab instead.",
    );
  }
}

async function handleWindow(session, args) {
  const action = String((args && args.action) || "").toLowerCase();
  if (
    action !== "new" &&
    action !== "focus" &&
    action !== "close" &&
    action !== "resize" &&
    action !== "state"
  ) {
    throw new Error(
      "browser_window action must be new, focus, close, resize, or state.",
    );
  }
  if (action === "new" || action === "focus") {
    // new and focus both retarget the session; close/resize/state do not.
    requireNotRecording(session, "browser_window " + action);
  }
  if (action === "new") {
    // A standard browser window (Chrome's extension API does not reliably honor a popup type
    // for a navigated window, so we do not expose one). An optional URL opens it there.
    const url = args && args.url ? normalizeUrl(args.url) : null;
    if (args && args.url && !url) {
      throw new Error("browser_window new url must be http(s).");
    }
    // focused:false -- the window opens without taking OS focus from whatever the user is
    // working in. It becomes the session's window all the same. Windows, macOS, and X11 honor
    // that; a Wayland compositor decides focus itself, and some (Hyprland by default) focus every
    // newly mapped window regardless, so the outcome is observed and reported, never assumed.
    const osFocusBefore = await osFocusedWindowId();
    // about:blank rather than the new-tab page when no url is given, for the reason handleNewTab
    // gives: the debugger may not attach to the new-tab page.
    const createOpts = {
      focused: false,
      url: url || "about:blank",
    };
    for (const key of ["width", "height", "left", "top"]) {
      if (args && Number.isInteger(args[key])) {
        createOpts[key] = args[key];
      }
    }
    const win = await chrome.windows.create(createOpts);
    const firstTab = (win.tabs && win.tabs[0]) || null;
    // The window and its tab are the session's own: held as opened, so they close when the session
    // is done with them, and made current.
    if (firstTab) {
      holdTab(session, firstTab, "opened", agentArg(args));
      setCurrentTab(session, firstTab);
      session.actedTabId = firstTab.id;
    }
    // Attached first: the watch below is timed by this page, and an unattached tab cannot time it --
    // the watch would collapse to nothing and report a focus nobody waited for.
    const watched =
      firstTab &&
      (await ensureAttached(session, firstTab.id).then(
        () => true,
        () => false,
      ))
        ? firstTab.id
        : null;
    const tookOsFocus =
      osFocusBefore !== win.id &&
      (await windowGainsOsFocus(win.id, NEW_WINDOW_FOCUS_SETTLE_MS, watched));
    // A window this session just opened is one the caller has been told about, so it can be
    // named next without a re-listing.
    if (!session.lastWindowListing) {
      session.lastWindowListing = new Set();
    }
    session.lastWindowListing.add(win.id);
    const created = {
      ok: true,
      window_id: win.id,
      tab_index: firstTab ? firstTab.index : null,
      took_os_focus: tookOsFocus,
    };
    if (typeof win.type === "string") {
      created.type = win.type;
    } // never a fabricated "normal"
    return created;
  }
  const windowId = suppliedNumber(args && args.window_id);
  if (!Number.isInteger(windowId)) {
    throw new Error(
      "browser_window needs window_id for " +
        action +
        " (see browser_windows).",
    );
  }
  requireListedWindow(session, windowId);
  if (action === "resize") {
    const update = {};
    for (const key of ["width", "height", "left", "top"]) {
      if (args && Number.isInteger(args[key])) {
        update[key] = args[key];
      }
    }
    if (Object.keys(update).length === 0) {
      throw new Error(
        "browser_window resize requires at least one of width, height, left, or top.",
      );
    }
    const updated = await chrome.windows.update(windowId, update);
    return {
      ok: true,
      window_id: windowId,
      width: updated && updated.width,
      height: updated && updated.height,
      left: updated && updated.left,
      top: updated && updated.top,
      state: updated && updated.state,
    };
  }
  if (action === "state") {
    const st = String((args && args.state) || "").toLowerCase();
    if (
      st !== "normal" &&
      st !== "minimized" &&
      st !== "maximized" &&
      st !== "fullscreen"
    ) {
      throw new Error(
        "browser_window state must be normal, minimized, maximized, or fullscreen.",
      );
    }
    const updated = await chrome.windows.update(windowId, { state: st });
    return {
      ok: true,
      window_id: windowId,
      state: (updated && updated.state) || st,
    };
  }
  const { facts, tabs } = await windowFacts(session, windowId);
  if (action === "focus") {
    // Make this window the session's working window: its active tab becomes the target of every
    // later command. It is deliberately NOT raised or given OS focus -- that would pull the user's
    // keyboard away from whatever they are doing -- and none is needed: the session drives the tab
    // over the debugger protocol, with focus emulated for the page (enableSessionDomains).
    const [tab] = await chrome.tabs.query({ active: true, windowId });
    if (!tab || typeof tab.id !== "number") {
      throw new Error("Window " + windowId + " has no active tab to control.");
    }
    requireUnleasedTab(session, tab);
    setCurrentTab(session, tab);
    session.actedTabId = tab.id;
    session.lastTabListing = null; // indices from another window's listing name nothing here
    return Object.assign(
      { ok: true, window_id: windowId, session_window: true },
      facts,
    );
  }
  requireClosableWindow(session, windowId, tabs); // action === "close"
  if (
    session.recording &&
    Array.isArray(tabs) &&
    tabs.some((tab) => tab.id === session.recording.tabId)
  ) {
    requireNotRecording(session, "browser_window close");
  }
  await chrome.windows.remove(windowId);
  if (Array.isArray(tabs)) {
    for (const tab of tabs) {
      if (session.tabs.has(tab.id)) {
        await dropTab(session, tab.id, { closed: true });
      }
    }
  }
  session.lastWindowListing.delete(windowId); // that window is gone; it can never be named again
  return Object.assign({ ok: true, window_id: windowId, closed: true }, facts);
}

// Emulate a device viewport / user-agent / touch for the active tab (responsive testing, UA
// gating, mobile layouts). Overrides are per-CDP-session, so they clear automatically when we
// detach (tab switch / disconnect); reset clears them explicitly and restores the real UA.
// Undo every override this tool can install. A clear that failed leaves the tab emulating -- a
// fake viewport, touch input, or a spoofed identity -- for the rest of the session. Swallowing
// that and answering ok:true reports the one state the caller must never be told without it being
// true, so let the failure surface.
async function resetEmulation(session, tabId) {
  const tab = tabStateOf(session, tabId);
  await sendCdp(tabId, "Emulation.clearDeviceMetricsOverride");
  await sendCdp(tabId, "Emulation.setTouchEmulationEnabled", {
    enabled: false,
  });
  if (tab.originalUserAgent) {
    await sendCdp(tabId, "Emulation.setUserAgentOverride", {
      userAgent: tab.originalUserAgent,
    });
  }
  const flags = tab.emulationFlags || {};
  if (flags.media) {
    await sendCdp(tabId, "Emulation.setEmulatedMedia", {
      media: "",
      features: [],
    });
  }
  if (flags.geolocation) {
    await sendCdp(tabId, "Emulation.clearGeolocationOverride");
  }
  if (flags.timezone) {
    await sendCdp(tabId, "Emulation.setTimezoneOverride", { timezoneId: "" });
  }
  if (flags.locale) {
    await sendCdp(tabId, "Emulation.setLocaleOverride", { locale: "" });
  }
  if (flags.network) {
    await sendCdp(
      tabId,
      "Network.emulateNetworkConditions",
      NETWORK_PRESETS.none,
    );
  }
  if (flags.cpu) {
    await sendCdp(tabId, "Emulation.setCPUThrottlingRate", { rate: 1 });
  }
  tab.emulationFlags = {
    media: false,
    geolocation: false,
    timezone: false,
    locale: false,
    network: false,
    cpu: false,
  };
  tab.lastShot = null; // clearing the metrics relays the page out from under any screenshot
  // False only when no real UA was ever captured -- in which case no override could have been
  // installed either (see applyUserAgentOverride), so there is nothing left spoofed.
  return {
    ok: true,
    reset: true,
    user_agent_restored: Boolean(tab.originalUserAgent),
  };
}

async function applyDeviceMetrics(tabId, metrics, applied) {
  if (!metrics) {
    return;
  }
  await sendCdp(tabId, "Emulation.setDeviceMetricsOverride", {
    width: metrics.width,
    height: metrics.height,
    deviceScaleFactor: metrics.deviceScaleFactor,
    mobile: metrics.mobile,
  });
  applied.width = metrics.width;
  applied.height = metrics.height;
  applied.mobile = metrics.mobile;
  if (metrics.hasDsf) {
    applied.device_scale_factor = metrics.dsf;
  }
}

async function applyUserAgentOverride(session, tabId, args, applied) {
  const tab = tabStateOf(session, tabId);
  if (typeof args.user_agent !== "string" || args.user_agent.length === 0) {
    return;
  }
  // An override with no captured original cannot be undone; refuse it rather than pin an
  // identity on the tab that reset has no real value to restore.
  if (!tab.originalUserAgent) {
    throw new Error(
      "Cannot override the user agent: the browser's real user agent could not " +
        "be read, so the override could not be undone.",
    );
  }
  await sendCdp(tabId, "Emulation.setUserAgentOverride", {
    userAgent: args.user_agent,
  });
  // The full string is what was applied; the echo is capped. A silent slice reads back as the
  // whole override, so mark it the way every other capped field in this file does.
  applied.user_agent = args.user_agent.slice(0, 120);
  if (args.user_agent.length > 120) {
    applied.user_agent_truncated = true;
    applied.user_agent_length = args.user_agent.length;
  }
}

async function applyExtendedEmulation(tab, tabId, args, applied) {
  const hasMedia =
    typeof args.media === "string" ||
    typeof args.color_scheme === "string" ||
    typeof args.reduced_motion === "string";
  if (hasMedia) {
    const features = [];
    if (typeof args.color_scheme === "string") {
      features.push({
        name: "prefers-color-scheme",
        value: args.color_scheme,
      });
      applied.color_scheme = args.color_scheme;
    }
    if (typeof args.reduced_motion === "string") {
      features.push({
        name: "prefers-reduced-motion",
        value: args.reduced_motion,
      });
      applied.reduced_motion = args.reduced_motion;
    }
    const params = { features };
    if (typeof args.media === "string") {
      params.media = args.media;
      applied.media = args.media;
    }
    await sendCdp(tabId, "Emulation.setEmulatedMedia", params);
    tab.emulationFlags.media = true;
  }
  if (args.geolocation && typeof args.geolocation === "object") {
    const geo = {
      latitude: Number(args.geolocation.latitude),
      longitude: Number(args.geolocation.longitude),
      accuracy:
        typeof args.geolocation.accuracy === "number"
          ? args.geolocation.accuracy
          : 100,
    };
    await sendCdp(tabId, "Emulation.setGeolocationOverride", geo);
    tab.emulationFlags.geolocation = true;
    applied.geolocation = geo;
  }
  if (typeof args.timezone_id === "string" && args.timezone_id.length > 0) {
    await sendCdp(tabId, "Emulation.setTimezoneOverride", {
      timezoneId: args.timezone_id,
    });
    tab.emulationFlags.timezone = true;
    applied.timezone_id = args.timezone_id;
  }
  if (typeof args.locale === "string" && args.locale.length > 0) {
    await sendCdp(tabId, "Emulation.setLocaleOverride", {
      locale: args.locale,
    });
    tab.emulationFlags.locale = true;
    applied.locale = args.locale;
  }
  if (
    typeof args.network_preset === "string" ||
    typeof args.offline === "boolean"
  ) {
    const base =
      typeof args.network_preset === "string"
        ? NETWORK_PRESETS[args.network_preset]
        : NETWORK_PRESETS.none;
    if (!base) {
      throw new Error("Unknown network_preset: " + args.network_preset);
    }
    const net = Object.assign({}, base);
    if (typeof args.offline === "boolean") {
      net.offline = args.offline;
      if (args.offline) {
        net.downloadThroughput = 0;
        net.uploadThroughput = 0;
      }
      applied.offline = args.offline;
    }
    if (typeof args.network_preset === "string") {
      applied.network_preset = args.network_preset;
    }
    await sendCdp(tabId, "Network.emulateNetworkConditions", net);
    tab.emulationFlags.network = true;
  }
  if (
    typeof args.cpu_throttle === "number" &&
    Number.isFinite(args.cpu_throttle)
  ) {
    await sendCdp(tabId, "Emulation.setCPUThrottlingRate", {
      rate: args.cpu_throttle,
    });
    tab.emulationFlags.cpu = true;
    applied.cpu_throttle = args.cpu_throttle;
  }
}

async function handleEmulate(session, tabId, args) {
  const tab = tabStateOf(session, tabId);
  await ensureAttached(session, tabId);
  if (tab.originalUserAgent === null) {
    // The real UA comes from THIS worker's own context, never from the page: navigator.userAgent
    // read in the page world is a value a hostile page can redefine, and reset would then install
    // that attacker-chosen string as a genuine override for the rest of the session.
    const ua =
      typeof navigator !== "undefined" &&
      navigator &&
      typeof navigator.userAgent === "string"
        ? navigator.userAgent
        : "";
    if (ua.length > 0) {
      tab.originalUserAgent = ua;
    }
  }
  if (args.reset === true) {
    return await resetEmulation(session, tabId);
  }
  const metrics = validateDeviceMetrics(args);
  const wantsUa =
    typeof args.user_agent === "string" && args.user_agent.length > 0;
  const wantsTouch = typeof args.touch === "boolean";
  const wantsExtended =
    typeof args.color_scheme === "string" ||
    typeof args.reduced_motion === "string" ||
    typeof args.media === "string" ||
    Boolean(args.geolocation && typeof args.geolocation === "object") ||
    (typeof args.timezone_id === "string" && args.timezone_id.length > 0) ||
    (typeof args.locale === "string" && args.locale.length > 0) ||
    typeof args.offline === "boolean" ||
    typeof args.network_preset === "string" ||
    typeof args.cpu_throttle === "number";
  if (!metrics && !wantsUa && !wantsTouch && !wantsExtended) {
    throw new Error(
      "browser_emulate needs width+height, user_agent, touch, media/scheme, geolocation, timezone_id, locale, network/offline, cpu_throttle, or reset.",
    );
  }
  if (wantsUa && !tab.originalUserAgent) {
    throw new Error(
      "Cannot override the user agent: the browser's real user agent could not " +
        "be read, so the override could not be undone.",
    );
  }
  const applied = {};
  try {
    await applyDeviceMetrics(tabId, metrics, applied);
    await applyUserAgentOverride(session, tabId, args, applied);
    if (wantsTouch) {
      // maxTouchPoints makes navigator.maxTouchPoints reflect touch live (the 'ontouchstart' in
      // window feature flag is fixed at page load, so it only flips after a reload).
      await sendCdp(tabId, "Emulation.setTouchEmulationEnabled", {
        enabled: args.touch,
        maxTouchPoints: args.touch ? 5 : 0,
      });
      applied.touch = args.touch;
    }
    if (wantsExtended) {
      await applyExtendedEmulation(tab, tabId, args, applied);
    }
  } finally {
    // Emulation relays the page out (a new viewport, a UA-gated variant): even if a later
    // override failed, an earlier one may already have applied, so retire any screenshot.
    if (Object.keys(applied).length > 0) {
      tab.lastShot = null;
    }
  }
  return { ok: true, applied };
}

async function handlePrint(session, tabId, args) {
  const tab = tabStateOf(session, tabId);
  await ensureAttached(session, tabId);
  const opts = printPageOptions(args);
  if (
    typeof args.page_ranges === "string" &&
    args.page_ranges.trim().length > 0
  ) {
    const ranges = args.page_ranges.trim();
    // Truncating a range spec prints a valid-but-DIFFERENT set of pages (a cut mid-token still
    // parses), and the reply would call that a success.
    if (ranges.length > 100) {
      throw new Error(
        "browser_print page_ranges is too long (max 100 characters).",
      );
    }
    opts.pageRanges = ranges;
  }
  // The document the operator approved printing is the one that was in front of them. A
  // meta-refresh, a JS redirect, or an ad frame navigating the top frame between that
  // confirmation and this round trip renders a DIFFERENT page into the file, and the reply would
  // present it as the print that was asked for. Bind the capture to the generation it started
  // against, the same way a snapshot is.
  const startEpoch = tab.domEpoch;
  const res = await sendCdp(tabId, "Page.printToPDF", opts);
  if (tab.domEpoch !== startEpoch) {
    throw new Error(
      "The page navigated while it was being printed; print it again.",
    );
  }
  const data = res && typeof res.data === "string" ? res.data : "";
  if (!data) {
    throw new Error("The browser returned an empty PDF.");
  }
  // Bound the payload where it is produced. A reply past the relay's frame cap does not come
  // back as an error at all: it fails the frame parse, tears the relay down, and the caller sees
  // a transport reset instead of the real reason. Mirror the bridge's own PDF cap so an
  // oversized print is reported as what it is, with the way out.
  if (data.length > MAX_PDF_BASE64) {
    throw new Error(
      "The printed PDF is too large to return; narrow it with page_ranges.",
    );
  }
  const info = await tabInfo(tabId);
  return { data, url: info.url, title: info.title };
}

// The host names of every tab a session of another host than @p session's holds, live or parked.
async function otherHostSites(session) {
  const hosts = new Set();
  for (const holder of [...sessions, ...pendingLeases.values()]) {
    if (!otherHost(session, holder)) {
      continue;
    }
    for (const tabId of holder.tabs.keys()) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      for (const address of tab ? [tab.url, tab.pendingUrl] : []) {
        const host = address ? hostOf(address) : null;
        if (host) {
          hosts.add(host);
        }
      }
    }
  }
  return [...hosts];
}

function siteRefusal(tool) {
  return new Error(
    tool +
      " was refused: another application connected to this browser is working on that site, " +
      "and its cookies and site settings are the profile's, shared with it. Try again when it " +
      "is done there.",
  );
}

// Throws for @p url on or beside a site the other host is working on; else returns that host's
// sites, for the cookie-by-cookie check.
async function requireSiteNotOtherHosts(session, url, tool) {
  const host = hostOf(url);
  const sites = await otherHostSites(session);
  if (
    sites.length > 0 &&
    (!host || sites.some((site) => relatedHosts(host, site)))
  ) {
    throw siteRefusal(tool);
  }
  return sites;
}

// A remove or set of the cookie @p name for @p url, refused when a cookie of that name for that url
// is sent to one of the other host's @p sites: removing it would sign that application out, and
// setting it would put a value beside the one that application's page reads.
async function requireCookieNotOtherHosts(url, name, sites, action) {
  if (sites.length === 0) {
    return;
  }
  const same = await chrome.cookies.getAll({ url, name });
  if ((same || []).some((cookie) => cookieReachesAny(cookie, sites))) {
    throw new Error(
      "browser_cookies " +
        action +
        " was refused: a cookie named " +
        JSON.stringify(name) +
        " for that url is also sent to a site another application connected to this browser is " +
        "working on, and the profile's cookies are shared with it. Try again when it is done there.",
    );
  }
}

async function handlePermission(session, args) {
  const typeKey =
    PERMISSION_TYPES[String((args && args.name) || "").toLowerCase()];
  if (!typeKey) {
    throw new Error(
      "browser_permission name must be one of: " +
        Object.keys(PERMISSION_TYPES).join(", ") +
        ".",
    );
  }
  const setting = String((args && args.setting) || "").toLowerCase();
  if (!PERMISSION_SETTINGS.includes(setting)) {
    throw new Error("browser_permission setting must be allow, block, or ask.");
  }
  let origin = args && args.origin ? String(args.origin) : null;
  // A grant is persistent, origin-scoped, and outlives the session, and the human approves the
  // ARGUMENTS -- with the origin omitted nobody in the chain can see which site is being handed
  // the camera. Only the restrictive settings may name the site by "whatever is in front of us".
  if (!origin && setting === "allow") {
    throw new Error(
      "browser_permission allow needs an explicit http(s) origin, so the site being granted the " +
        "permission is named in the request.",
    );
  }
  let ambientTab = null;
  if (!origin) {
    ambientTab = await activeTab(session);
    origin = ambientTab && ambientTab.url ? ambientTab.url : null;
  }
  const pattern = origin ? originPattern(origin) : null;
  if (!pattern) {
    throw new Error(
      "browser_permission needs a valid http(s) origin (or an active http(s) tab).",
    );
  }
  await requireSiteNotOtherHosts(session, origin, "browser_permission");
  const store = chrome.contentSettings[typeKey];
  if (!store || typeof store.set !== "function") {
    throw new Error(
      "This browser cannot set the '" + args.name + "' permission.",
    );
  }
  // The ambient origin was read before the store lookup; a tab switch or a navigation in between
  // would redirect the setting to a site nobody named. Prove the same tab still shows the same
  // origin immediately before the write.
  if (ambientTab !== null) {
    const now = await activeTab(session);
    if (now.id !== ambientTab.id || originPattern(now.url || "") !== pattern) {
      throw new Error(
        "The active tab changed while applying the permission; name the origin explicitly.",
      );
    }
  }
  // Chrome accepts a different set of values per type, and passing one it does not take comes
  // back as "Invalid invocation: Error at property 'setting': Value must be one of allow,
  // block" -- which names neither the tool, the permission, nor what WOULD have worked. The
  // check moves here so the refusal can say all three.
  const allowed = SETTINGS_BY_PERMISSION[typeKey] || PERMISSION_SETTINGS;
  if (allowed.indexOf(setting) < 0) {
    throw new Error(
      "Chrome does not accept '" +
        setting +
        "' for the '" +
        String(args.name).toLowerCase() +
        "' permission; it takes " +
        allowed.join(" or ") +
        ". Chrome's extension API cannot return one site to the browser default -- " +
        "clear that in chrome://settings/content.",
    );
  }
  await store.set({ primaryPattern: pattern, setting });
  return { ok: true, name: String(args.name).toLowerCase(), setting, pattern };
}

async function getStorageContextId(tabId, tab) {
  if (
    tab &&
    tab.storageContext &&
    tab.storageContext.domEpoch === tab.domEpoch &&
    Number.isInteger(tab.storageContext.contextId)
  ) {
    return { contextId: tab.storageContext.contextId, cached: true };
  }
  const tree = await sendCdp(tabId, "Page.getFrameTree", {});
  const frameId =
    tree && tree.frameTree && tree.frameTree.frame && tree.frameTree.frame.id;
  if (!frameId) {
    throw new Error(
      "Could not identify the active document for browser_storage.",
    );
  }
  const world = await sendCdp(tabId, "Page.createIsolatedWorld", {
    frameId,
    worldName: "ChromeControlMCPStorage",
    grantUniveralAccess: false,
  });
  const contextId = world && world.executionContextId;
  if (!Number.isInteger(contextId)) {
    throw new Error("Could not create an isolated storage context.");
  }
  if (tab) {
    tab.storageContext = { contextId, domEpoch: tab.domEpoch };
  }
  return { contextId, cached: false };
}

async function storageOperation(
  tabId,
  storageId,
  area,
  action,
  key,
  value,
  tab = null,
  prefix = "",
) {
  const operation = function (
    storageArea,
    storageAction,
    storageKey,
    storageValue,
    expectedOrigin,
    maxValue,
    maxKeys,
    maxKey,
    keyPrefix,
  ) {
    try {
      if (location.origin !== expectedOrigin) {
        return {
          ok: false,
          error: "The document origin changed before the storage operation.",
        };
      }
      const store =
        storageArea === "session"
          ? globalThis.sessionStorage
          : globalThis.localStorage;
      const proto = globalThis.Storage.prototype;
      const get = function (k) {
        return proto.getItem.call(store, k);
      };
      const length = function () {
        return Object.getOwnPropertyDescriptor(proto, "length").get.call(store);
      };
      if (storageAction === "get") {
        const got = get(storageKey);
        if (got === null) {
          return { ok: true, present: false, value: null };
        }
        const text = String(got);
        return text.length > maxValue
          ? {
              ok: true,
              present: true,
              value: text.slice(0, maxValue),
              truncated: true,
            }
          : { ok: true, present: true, value: text };
      }
      if (storageAction === "keys") {
        const total = length();
        const names = [];
        let matched = 0;
        let cut = false;
        const filterPrefix = typeof keyPrefix === "string" ? keyPrefix : "";
        for (let i = 0; i < total; i++) {
          let raw = String(proto.key.call(store, i));
          if (filterPrefix && !raw.startsWith(filterPrefix)) {
            continue;
          }
          matched += 1;
          if (names.length < maxKeys) {
            if (raw.length > maxKey) {
              cut = true;
              raw = raw.slice(0, maxKey);
            }
            names.push(raw);
          }
        }
        return {
          ok: true,
          keys: names,
          count: matched,
          capped: matched > maxKeys,
          keys_truncated: cut,
        };
      }
      if (storageAction === "set") {
        proto.setItem.call(store, storageKey, storageValue);
        if (get(storageKey) !== storageValue) {
          return {
            ok: false,
            error:
              "The value was not stored (the area rejected or dropped the write).",
          };
        }
        return { ok: true, stored: true };
      }
      if (storageAction === "remove") {
        const existed = get(storageKey) !== null;
        proto.removeItem.call(store, storageKey);
        if (get(storageKey) !== null) {
          return {
            ok: false,
            error: "The key is still present after the remove.",
          };
        }
        return { ok: true, removed: existed };
      }
      const before = length();
      proto.clear.call(store);
      const after = length();
      if (after > 0) {
        return {
          ok: false,
          error:
            "The storage area still holds " +
            after +
            " entries after the clear.",
        };
      }
      return { ok: true, cleared: before };
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
  };
  const invoke = async (contextId) =>
    await sendCdp(tabId, "Runtime.callFunctionOn", {
      executionContextId: contextId,
      functionDeclaration: operation.toString(),
      arguments: [
        { value: area },
        { value: action },
        { value: key },
        { value },
        { value: storageId.securityOrigin },
        { value: MAX_STORAGE_VALUE_CHARS },
        { value: MAX_STORAGE_KEYS },
        { value: MAX_STORAGE_KEY_CHARS },
        { value: prefix },
      ],
      returnByValue: true,
    });
  let ctx = await getStorageContextId(tabId, tab);
  let call;
  try {
    call = await invoke(ctx.contextId);
  } catch (err) {
    if (!ctx.cached) {
      if (tab) {
        tab.storageContext = null;
      }
      throw err;
    }
    if (tab) {
      tab.storageContext = null;
    }
    ctx = await getStorageContextId(tabId, tab);
    call = await invoke(ctx.contextId);
  }
  const result = call && call.result && call.result.value;
  if (call && call.exceptionDetails) {
    throw new Error(
      "The isolated storage operation threw before returning a result.",
    );
  }
  if (!result || result.ok !== true) {
    throw new Error(
      (result && result.error) ||
        "browser_storage failed in its isolated context.",
    );
  }
  return result;
}

async function handleStorage(session, tabId, args) {
  const tab = tabStateOf(session, tabId);
  await ensureAttached(session, tabId);
  const action = String((args && args.action) || "").toLowerCase();
  if (["get", "set", "remove", "clear", "keys"].indexOf(action) < 0) {
    throw new Error(
      "browser_storage action must be get, set, remove, clear, or keys.",
    );
  }
  const area = String((args && args.area) || "local").toLowerCase();
  if (area !== "local" && area !== "session") {
    throw new Error("browser_storage area must be local or session.");
  }
  if (
    (action === "get" || action === "set" || action === "remove") &&
    (typeof args.key !== "string" || args.key.length === 0)
  ) {
    throw new Error("browser_storage " + action + " needs a key.");
  }
  if (action === "set" && typeof args.value !== "string") {
    throw new Error("browser_storage set needs a string value.");
  }
  // The command carries no site of its own: it acts on whichever tab is active when the frame
  // executes. Resolve that origin BEFORE touching anything, so a caller that states which site
  // it meant is refused on a mismatch rather than reading (or clearing) another site's tokens,
  // and so the reply names the origin the operation actually touched.
  const info = await tabInfo(tabId);
  if (
    args &&
    typeof args.expect_origin === "string" &&
    args.expect_origin.length > 0 &&
    !originsMatch(info.url, args.expect_origin)
  ) {
    throw new Error(
      "The active tab is " +
        (info.url || "an unknown page") +
        ", not " +
        args.expect_origin +
        "; browser_storage will not touch another site's storage.",
    );
  }
  const storageId = storageIdFor(info.url, area);
  if (area === "local") {
    await requireSiteNotOtherHosts(session, info.url, "browser_storage");
  }
  const prefix =
    action === "keys" && args && typeof args.prefix === "string"
      ? args.prefix
      : "";
  const result = await storageOperation(
    tabId,
    storageId,
    area,
    action,
    args.key || "",
    action === "set" ? args.value : "",
    tab,
    prefix,
  );
  return Object.assign({ url: info.url }, result);
}

async function cookieStoreIdFor(session, tab) {
  let targetTab = tab;
  if (!targetTab && session.currentTabId !== null) {
    targetTab = await chrome.tabs.get(session.currentTabId).catch(() => null);
  }
  if (!targetTab || !targetTab.incognito) {
    return undefined;
  }
  const stores = await chrome.cookies.getAllCookieStores().catch(() => []);
  if (!Array.isArray(stores)) {
    return undefined;
  }
  const match = stores.find(
    (store) =>
      Array.isArray(store.tabIds) && store.tabIds.includes(targetTab.id),
  );
  return match && typeof match.id === "string" ? match.id : undefined;
}

async function cookiesSet(url, args, storeId) {
  if (typeof args.value !== "string") {
    throw new Error("browser_cookies set needs a string value.");
  }
  const details = cookieDetails(url, args);
  if (storeId !== undefined) {
    details.storeId = storeId;
  }
  const cookie = await chrome.cookies.set(details);
  if (!cookie) {
    throw new Error(
      "browser_cookies set failed (the browser rejected the cookie).",
    );
  }
  // Report the cookie the browser actually installed, not the one that was asked for: Chrome
  // adjusts path, domain, sameSite and lifetime on its own rules, and a caller that cannot see
  // the difference cannot tell a session cookie from the persistent one it requested. The value
  // is the caller's own and is left out -- a set is not a reason to put a token in the reply.
  const view = cookieView(cookie);
  delete view.value;
  delete view.value_truncated;
  return Object.assign({ ok: true, url, set: true }, view);
}

async function handleCookies(session, args) {
  const action = String((args && args.action) || "").toLowerCase();
  if (["get", "set", "remove"].indexOf(action) < 0) {
    throw new Error("browser_cookies action must be get, set, or remove.");
  }
  // A url that was SUPPLIED must be usable. Letting an empty or blank one fall through to the
  // active tab answers a different question than the one that was asked -- and the answer is a
  // site's cookies, which can be its session tokens.
  if (
    args &&
    args.url !== undefined &&
    args.url !== null &&
    (typeof args.url !== "string" || args.url.trim().length === 0)
  ) {
    throw new Error("browser_cookies url must be a non-empty http(s) url.");
  }
  let url = args && args.url ? String(args.url).trim() : null;
  let sourceTab = null;
  if (!url) {
    sourceTab = await activeTab(session);
    url = sourceTab && sourceTab.url ? sourceTab.url : null;
  }
  if (!url || !/^https?:/i.test(url)) {
    throw new Error(
      "browser_cookies needs a valid http(s) url (or an active http(s) tab).",
    );
  }
  const sites = await requireSiteNotOtherHosts(session, url, "browser_cookies");
  const storeId = await cookieStoreIdFor(session, sourceTab);
  const storeQuery = storeId !== undefined ? { url, storeId } : { url };
  if (action === "get") {
    // Every cookie sent to a site the other application is working on is left out, and the reply
    // says how many were: a list that silently came back shorter would read as the whole jar.
    const rawEvery = await chrome.cookies.getAll(storeQuery);
    const nameFilter =
      args && typeof args.name === "string" && args.name.length > 0
        ? args.name
        : "";
    const every = nameFilter
      ? rawEvery.filter((cookie) => cookie.name === nameFilter)
      : rawEvery;
    const all = every.filter((cookie) => !cookieReachesAny(cookie, sites));
    const reply = {
      ok: true,
      url,
      count: all.length,
      capped: all.length > 100,
      cookies: all.slice(0, 100).map(cookieView),
    };
    if (all.length < every.length) {
      reply.withheld = every.length - all.length;
      reply.withheld_reason =
        "Cookies also sent to a site another application connected to this browser is working " +
        "on are left out; the profile's cookies are shared with it.";
    }
    return reply;
  }
  if (!args || typeof args.name !== "string" || args.name.length === 0) {
    throw new Error("browser_cookies " + action + " needs a name.");
  }
  await requireCookieNotOtherHosts(url, String(args.name), sites, action);
  if (action === "remove") {
    const removeOpts = { url, name: String(args.name) };
    if (storeId !== undefined) {
      removeOpts.storeId = storeId;
    }
    const removed = await chrome.cookies.remove(removeOpts);
    return {
      ok: true,
      url,
      name: String(args.name),
      removed: Boolean(removed),
    };
  }
  return await cookiesSet(url, args, storeId);
}

// -- downloads (chrome.downloads) --------------------------------------------
//
// Download a url to disk via the native chrome.downloads API and wait for it to finish,
// returning the real saved path + byte size. The op writes a file, so it is gated. filename
// is optional and must be RELATIVE with no ".." (chrome.downloads rejects absolute/parent
// paths anyway; we reject early with a clear message), so a page cannot steer the write
// outside the browser's download tree. Poll to completion under a bounded timeout.
async function pollDownload(session, tabId, id, timeoutMs, gen) {
  const deadline = Date.now() + timeoutMs;
  const onChanged =
    chrome.downloads &&
    chrome.downloads.onChanged &&
    typeof chrome.downloads.onChanged.addListener === "function"
      ? chrome.downloads.onChanged
      : null;
  let wakeup = null;
  const listener = (delta) => {
    if (
      delta &&
      delta.id === id &&
      delta.state &&
      delta.state.current !== "in_progress" &&
      wakeup
    ) {
      const fn = wakeup;
      wakeup = null;
      fn();
    }
  };
  if (onChanged) {
    onChanged.addListener(listener);
  }
  let item = null;
  try {
    while (Date.now() < deadline) {
      // The command this poll belongs to is retired the moment a newer frame arrives, the host
      // cancels, or the session is torn down. Polling on past that keeps working for a reply
      // nothing is waiting for, and finally posts it into a relay that has already been reset.
      if (gen !== session.commandGeneration) {
        throw new Error("The download wait was superseded by a newer command.");
      }
      const found = await chrome.downloads.search({ id });
      item = found && found[0];
      if (item && item.state !== "in_progress") {
        return item;
      }
      const step = Math.min(250, Math.max(10, deadline - Date.now()));
      if (onChanged) {
        await Promise.race([
          new Promise((resolve) => {
            wakeup = resolve;
          }),
          pageDelay(tabId, step).catch(() => {}),
        ]);
        wakeup = null;
      } else {
        await pageDelay(tabId, step);
      }
    }
  } finally {
    if (onChanged) {
      onChanged.removeListener(listener);
    }
  }
  return item;
}

function downloadBytesOf(item) {
  if (item && typeof item.fileSize === "number" && item.fileSize >= 0) {
    return item.fileSize;
  }
  if (item && typeof item.totalBytes === "number" && item.totalBytes >= 0) {
    return item.totalBytes;
  }
  return 0;
}

async function handleDownload(session, tabId, args) {
  const action =
    args && typeof args.action === "string" && args.action.length > 0
      ? args.action
      : "download";
  if (action !== "download" && action !== "list" && action !== "wait") {
    throw new Error(
      'browser_download action must be "download", "list", or "wait".',
    );
  }
  if (action === "list") {
    const downloads = [];
    for (const tracked of session.trackedDownloads.values()) {
      const found = await chrome.downloads
        .search({ id: tracked.id })
        .catch(() => []);
      const item = found && found[0];
      downloads.push({
        id: tracked.id,
        state: (item && item.state) || tracked.state,
        path: (item && item.filename) || tracked.filename || null,
        bytes: item ? downloadBytesOf(item) : 0,
        url: (item && (item.finalUrl || item.url)) || tracked.url,
        mime: (item && item.mime) || tracked.mime || "",
      });
    }
    return { ok: true, downloads };
  }
  // Attached because the poll below is timed by this tab's page, as every wait here is.
  await ensureAttached(session, tabId);
  // The generation this download wait belongs to, captured before anything can supersede it.
  const gen = session.commandGeneration;
  let timeoutMs = suppliedNumber(args && args.timeout_ms);
  if (!Number.isFinite(timeoutMs)) {
    timeoutMs = 30000;
  }
  timeoutMs = Math.min(120000, Math.max(1000, timeoutMs));
  let id;
  let url;
  if (action === "wait") {
    const requested = suppliedNumber(args && args.download_id);
    if (Number.isInteger(requested) && requested > 0) {
      if (!session.trackedDownloads.has(requested)) {
        throw new Error(
          "Download " +
            requested +
            ' is not a download tracked by this session; call browser_download with action:"list".',
        );
      }
      id = requested;
    } else {
      const ids = [...session.trackedDownloads.keys()];
      if (ids.length === 0) {
        throw new Error(
          "No session-triggered downloads to wait on; trigger a download first or pass a url.",
        );
      }
      id = ids[ids.length - 1];
    }
    const tracked = session.trackedDownloads.get(id);
    url = (tracked && tracked.url) || "";
  } else {
    url = args && args.url ? String(args.url) : "";
    if (!/^https?:/i.test(url)) {
      throw new Error("browser_download needs a valid http(s) url.");
    }
    await requireSiteNotOtherHosts(session, url, "browser_download");
    const opts = { url, conflictAction: "uniquify", saveAs: false };
    if (typeof args.filename === "string" && args.filename.trim().length > 0) {
      opts.filename = validateRelativeDownloadFilename(
        args.filename.trim(),
        "browser_download",
      );
    }
    id = await chrome.downloads.download(opts);
    if (typeof id !== "number") {
      throw new Error("browser_download failed to start.");
    }
    recordTrackedDownload(session, { id, url, state: "in_progress" }, false);
  }
  const item = await pollDownload(session, tabId, id, timeoutMs, gen);
  if (!item) {
    throw new Error("browser_download could not track the download.");
  }
  if (item.state !== "complete") {
    // Say which state, in the error itself: a reply carrying only ok:false reaches the model as
    // "the browser reported failure", with the one fact that explains it left behind.
    return {
      ok: false,
      id,
      state: item.state,
      error: item.error
        ? `The download ${item.state} (${item.error}).`
        : `The download is ${item.state} and did not finish in time.`,
      path: item.filename || null,
    };
  }
  return {
    ok: true,
    id,
    state: item.state,
    path: item.filename || null,
    bytes: downloadBytesOf(item),
    url: item.finalUrl || item.url || url,
  };
}

// -- HTTP auth (Fetch domain) ------------------------------------------------
//
// Arm credentials to auto-answer HTTP Basic/Digest 401 challenges on the active tab, so
// automation can reach password-protected pages without a native auth dialog wedging the
// browser. Enables the Fetch domain (handleAuthRequests); the onEvent handler answers each
// challenge and continues every other paused request. clear:true (or a tab switch/detach)
// disarms + disables Fetch. The password is used only to answer challenges and is never
// echoed back in the result.
// Carry any interception failure back on the reply. While Fetch is on, every request in the tab
// is paused, so a continue that failed is a resource the page is still waiting on -- the operator
// sees only a slow page unless the arm/disarm reply says so.
function fetchStateReply(tab, reply) {
  if (tab.lastFetchError !== null) {
    reply.last_fetch_error = tab.lastFetchError;
  }
  return reply;
}

async function handleHttpAuth(session, tabId, args) {
  const tab = tabStateOf(session, tabId);
  await ensureAttached(session, tabId);
  if (args && args.clear === true) {
    tab.httpAuthCreds = null;
    tab.authAttempted.clear();
    // Not swallowed: while Fetch is still enabled every request stays paused for a handler that no
    // longer answers them, and the page wedges. Saying "cleared" then would be a false report.
    await sendCdp(tabId, "Fetch.disable");
    tab.fetchEnabled = false;
    return fetchStateReply(tab, { ok: true, armed: false });
  }
  const username =
    args && typeof args.username === "string" ? args.username : "";
  const password =
    args && typeof args.password === "string" ? args.password : "";
  if (!username) {
    throw new Error(
      "browser_http_auth needs a username (or clear:true to disarm).",
    );
  }
  // Bind the credentials to the current tab's origin so the onEvent handler only ever hands
  // them to a same-origin challenge. Fail closed if the tab has no resolvable origin.
  let origin = null;
  try {
    const current = await chrome.tabs.get(tabId);
    if (current && current.url) {
      origin = new URL(current.url).origin;
    }
  } catch (_e) {
    origin = null;
  }
  if (!origin || origin === "null") {
    throw new Error(
      "browser_http_auth could not resolve the tab's origin to bind the credentials to.",
    );
  }
  // The origin comes from whichever tab is active when the frame executes, which need not be the
  // site the password was confirmed for. When the caller states the origin it means, the arm
  // happens only if the tab is still that origin.
  if (
    args &&
    typeof args.origin === "string" &&
    args.origin.length > 0 &&
    !originsMatch(args.origin, origin)
  ) {
    throw new Error(
      "The active tab is " +
        origin +
        ", not " +
        args.origin +
        "; browser_http_auth will not arm credentials for a different origin.",
    );
  }
  tab.httpAuthCreds = { username, password, origin };
  tab.authAttempted.clear();
  await sendCdp(tabId, "Fetch.enable", {
    handleAuthRequests: true,
    patterns: [{ urlPattern: "*" }],
  });
  tab.fetchEnabled = true;
  return fetchStateReply(tab, { ok: true, armed: true, username, origin });
}

// -- Bring the bridge up -----------------------------------------------------

// Connect when the extension loads, when the browser starts, and on demand from the
// toolbar button (which also re-arms after a disconnect).
// Each opens a port only when none of its host's is up. connect() now creates a session per
// call, so wiring it directly as a listener would spawn a surplus host process
// every time the toolbar button was pressed.
const connectIfIdle = () => {
  for (const hub of HUBS) {
    if (!hubPortOpen(hub)) {
      connect(hub);
    }
  }
};
chrome.runtime.onInstalled.addListener(connectIfIdle);
chrome.runtime.onStartup.addListener(connectIfIdle);

// The toolbar button fixes whatever the current state is, which is also what the title says it
// will do. Paused -> resume and connect. Connected -> pause. Neither -> the user can see it is not
// connected and is asking for an attempt now, so the waiting interval does not apply to it.
//
// An attempt the user asks for is made to every host at once, an optional one too: the click is
// the user's, so the long wait for a host that was missing does not apply to it.
function reconnectEveryHost() {
  for (const hub of HUBS) {
    resetReconnectDelay(hub);
    if (!hubPortOpen(hub)) {
      connect(hub, { force: true });
    }
  }
}

let actionClickChain = Promise.resolve();

const onActionClicked = () => {
  actionClickChain = actionClickChain
    .then(async () => {
      if (bridgePaused) {
        await setBridgePaused(false);
        reconnectEveryHost();
        return;
      }
      if (anyPortOpen()) {
        await setBridgePaused(true);
        return;
      }
      reconnectEveryHost();
    })
    .catch(() => {});
  return actionClickChain;
};
chrome.action.onClicked.addListener(() => {
  void onActionClicked();
});

// Before anything decides whether to connect. A pause the user set yesterday has to be in force
// for the listeners below, which fire as soon as the browser starts moving.
const bridgeStateLoad = loadBridgeState();

// What an earlier worker held, parked until the first offer says whose servers are still there.
leasesLoaded = loadLeases().catch(() => {});

// And once both are known, what was held for a host whose policy is now off is let go of.
void Promise.all([bridgeStateLoad, leasesLoaded]).then(
  standDownHostsWithoutPolicy,
);

// Ordinary browsing re-arms the bridge too. The 2 s timer below lives only as long as this
// worker, and Chrome coalesces a background worker's timers into seconds, so a bridge that came up
// after the browser did would otherwise wait on the alarm -- up to a minute of the user's time.
// Every tab event is a moment the worker is awake anyway: a connect attempt then costs nothing and
// is refused in microseconds while the port is already up.
const reconnectOnActivity = connectIfIdle;
chrome.tabs.onUpdated.addListener(reconnectOnActivity);
chrome.tabs.onActivated.addListener(reconnectOnActivity);

// A standing alarm re-arms the bridge when nothing else does. The 2 s reconnect
// timer above only lives as long as this service worker, and Chrome retires an
// MV3 worker after ~30 s idle: a host that was not there at startup (no MCP
// server yet, or one that had lost its rendezvous record) would otherwise stay
// unreachable until the browser restarted or the toolbar button was pressed.
// An alarm fires whether or not the worker is alive, so the bridge comes up
// within a minute of the server publishing its record. Guarded: the pure unit
// harness stubs `chrome` without alarms.
const RECONNECT_ALARM = "chrome_control_mcp.reconnect";
const PROBE_SAFETY_NET_MS = 5 * 60000;

// One host's part of the alarm.
function reconnectHub(hub) {
  // With nothing attached this is the reconnect it always was.
  if (!hubPortOpen(hub)) {
    connect(hub);
    return;
  }
  // With something attached, the attached relays report new servers themselves
  // (bridge_servers) by reading their own directory, which starts no process. A probe -- which
  // does start one -- is only the safety net: for a relay too old to report, and for a server
  // that was set aside after refusing and whose wait is now over. It used to run on every
  // tick, one host process every thirty seconds for as long as an editor was open.
  const held = new Set(heldServers());
  const refusalOver = [...hub.lastOfferedServers].some(
    (id) => !held.has(id) && refusedServers.has(id) && !serverRefused(id),
  );
  if (
    refusalOver ||
    Date.now() - hub.lastSafetyProbeAt >= PROBE_SAFETY_NET_MS
  ) {
    hub.lastSafetyProbeAt = Date.now();
    probeForServers(hub);
  }
}

if (chrome.alarms) {
  const ensureReconnectAlarm = () => {
    chrome.alarms.create(RECONNECT_ALARM, { periodInMinutes: 0.5 });
  };
  if (typeof chrome.alarms.get === "function") {
    Promise.resolve(chrome.alarms.get(RECONNECT_ALARM))
      .then((existing) => {
        if (!existing || existing.name !== RECONNECT_ALARM) {
          ensureReconnectAlarm();
        }
      })
      .catch(ensureReconnectAlarm);
  } else {
    ensureReconnectAlarm();
  }
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== RECONNECT_ALARM) {
      return;
    }
    // Sessions that went quiet are stood down, and parked ones nobody came back for released.
    sweepIdleSessions();
    // A reload waiting for nobody to be using this (a newer install, or a server speaking a newer
    // protocol): a tab let go of, or a server gone.
    void reloadWhenIdle();
    for (const hub of HUBS) {
      reconnectHub(hub);
    }
  });
}

// Expose the last health snapshot to a popup / options page later.
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (
    sender &&
    ((chrome.runtime.id && sender.id !== chrome.runtime.id) || sender.tab)
  ) {
    return false;
  }
  if (request && request.type === "chrome_control_mcp.getHealth") {
    connectIfIdle();
    // One worker now serves several sessions, so health is a list. The first
    // entry is the oldest session, which is the one a single-server install
    // has.
    sendResponse({
      sessions: [...sessions].map((entry) => ({
        host: entry.hub.hostName,
        server: entry.serverId,
        tabs: entry.tabs.size,
        idle: entry.idle,
        ...entry.health,
      })),
    });
    return false;
  }
  if (request && request.type === "chrome_control_mcp.popupStatus") {
    connectIfIdle();
    sendResponse({
      paused: bridgePaused,
      managedPolicy: {
        active: managedOriginPolicy.active,
        allowedCount: managedOriginPolicy.allowed.length,
        blockedCount: managedOriginPolicy.blocked.length,
        disableUpdates: managedDisableUpdates,
      },
      sessions: [...sessions]
        .filter(
          (entry) =>
            Boolean(entry.serverId) ||
            entry.tabs.size > 0 ||
            Boolean(entry.health && entry.health.connected),
        )
        .map((entry) => ({
          key: qualifyServer(entry.hub, entry.serverId),
          label: entry.label || entry.hub.sessionName,
          host: entry.hub.id,
          serverId: entry.serverId,
          idle: entry.idle,
          tabs: entry.tabs.size,
        })),
    });
    return false;
  }
  if (request && request.type === "chrome_control_mcp.popupTogglePause") {
    void (async () => {
      try {
        if (bridgePaused) {
          await setBridgePaused(false);
          reconnectEveryHost();
        } else {
          await setBridgePaused(true);
        }
        sendResponse({ ok: true, paused: bridgePaused });
      } catch (e) {
        sendResponse({
          ok: false,
          error: String(e && e.message ? e.message : e),
        });
      }
    })();
    return true;
  }
  if (request && request.type === "chrome_control_mcp.popupReleaseSession") {
    const key =
      typeof request.sessionKey === "string" ? request.sessionKey : "";
    const target = [...sessions].find(
      (entry) => qualifyServer(entry.hub, entry.serverId) === key,
    );
    if (!target) {
      sendResponse({ ok: false, error: "Session not found." });
      return false;
    }
    void standDown(target, { closeOpened: false })
      .then(() => sendResponse({ ok: true }))
      .catch((e) =>
        sendResponse({
          ok: false,
          error: String(e && e.message ? e.message : e),
        }),
      );
    return true;
  }
  if (request && request.type === "chrome_control_mcp.popupReleaseAll") {
    void Promise.all(
      [...sessions].map((entry) =>
        standDown(entry, { closeOpened: false }).catch(() => {}),
      ),
    ).then(() => sendResponse({ ok: true }));
    return true;
  }
  return false;
});

// Expose session state and the server probe on globalThis so DevTools and live E2E
// inspection reach them under MV3 "type": "module" just as under classic workers.
// Capture the original function binding first so classic-script harnesses (where
// function declarations also live on globalThis) never recurse on themselves.
const _probeForServers = probeForServers;
globalThis.sessions = sessions;
globalThis.probeForServers = (hubOrOpts, opts) =>
  hubOrOpts && typeof hubOrOpts.hostName === "string"
    ? _probeForServers(hubOrOpts, opts)
    : _probeForServers(CC_HUB, hubOrOpts);

connect(CC_HUB);
// An optional host is first asked for once its stored wait has been read back, so a worker that
// wakes every thirty seconds does not ask again each time.
void bridgeStateLoad.then(() => {
  for (const hub of HUBS) {
    if (hub.optional && !hubPortOpen(hub)) {
      connect(hub);
    }
  }
});
