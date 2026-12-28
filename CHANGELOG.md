# Changelog

All notable changes are documented here. Project follows [Semantic Versioning](https://semver.org/).

Every release, newest first, with the day it shipped. A version jumps to its entry below; an
entry's heading opens its GitHub release page and downloads. To hear about new releases, use
**Watch → Custom → Releases** on GitHub, or the [releases feed](https://github.com/RandyNorthrup/chrome-control-mcp/releases.atom).

| Version                      | Released   | What it is                                                              |
| ---------------------------- | ---------- | ----------------------------------------------------------------------- |
| [1.18.3](#1183---2026-12-09) | 2026-12-09 | Relay timeout deadlock fix, cancel propagation, and wakeup race fix     |
| [1.18.2](#1182---2026-12-04) | 2026-12-04 | Scoped tab release, OAuth popup cleanup, and tab-tracking hardening     |
| [1.18.1](#1181---2026-12-04) | 2026-12-04 | Multi-agent tab isolation, snapshot nesting, OOPIF, and CSP fixes       |
| [1.18.0](#1180---2026-12-04) | 2026-12-04 | MCP 2025, cross-origin iframes, enterprise policy, and multi-browser    |
| [1.17.0](#1170---2026-12-03) | 2026-12-03 | Leaner prompts, faster browser loops, and hardened builds               |
| [1.16.0](#1160---2026-11-18) | 2026-11-18 | One extension for Chrome Control MCP and S.A.K. Utility                 |
| [1.15.0](#1150---2026-11-08) | 2026-11-08 | Actions say what they changed, and forms fill in one call               |
| [1.14.0](#1140---2026-11-08) | 2026-11-08 | Faster actions, and screenshots the size a model uses                   |
| [1.13.0](#1130---2026-11-07) | 2026-11-07 | The extension goes to the Chrome Web Store                              |
| [1.12.0](#1120---2026-11-07) | 2026-11-07 | Find an element without reading the whole page                          |
| [1.11.1](#1111---2026-11-07) | 2026-11-07 | A managed install no longer reports a registration mismatch             |
| [1.11.0](#1110---2026-11-01) | 2026-11-01 | Large uploads                                                           |
| [1.10.0](#1100---2026-11-01) | 2026-11-01 | Chrome profiles, chosen per call                                        |
| [1.9.0](#190---2026-10-31)   | 2026-10-31 | A clipboard for every agent                                             |
| [1.8.2](#182---2026-10-31)   | 2026-10-31 | browser_release closes everything an agent opened                       |
| [1.8.1](#181---2026-10-31)   | 2026-10-31 | Fixes from a day of multi-agent use                                     |
| [1.8.0](#180---2026-10-31)   | 2026-10-31 | Agents share one browser without touching each other's tabs             |
| [1.7.0](#170---2026-09-27)   | 2026-09-27 | Scroll and ref fixes; the extension stops starting processes while idle |
| [1.6.1](#161---2026-09-25)   | 2026-09-25 | Fixes from a clean-install test of every tool                           |
| [1.6.0](#160---2026-09-24)   | 2026-09-24 | Agents can read the console and network; live tests on Windows          |
| [1.5.5](#155---2026-09-23)   | 2026-09-23 | A failed drag no longer stops the session answering                     |
| [1.5.4](#154---2026-09-23)   | 2026-09-23 | A ref acts on the element named, never the one beside it                |
| [1.5.3](#153---2026-09-23)   | 2026-09-23 | Recording and README text corrected; no change in behaviour             |
| [1.5.2](#152---2026-09-23)   | 2026-09-23 | Fixes navigation, recording, and two editors sharing one browser        |
| [1.5.1](#151---2026-09-23)   | 2026-09-23 | Windows: the bridge attaches again                                      |
| [1.5.0](#150---2026-09-23)   | 2026-09-23 | Several agents at once, and tab recording                               |
| [1.4.0](#140---2026-09-22)   | 2026-09-22 | The server updates itself, and installs from the VS Code Marketplace    |
| [1.3.1](#131---2026-09-22)   | 2026-09-22 | A clear message when the browser cannot be reached                      |
| [1.3.0](#130---2026-09-22)   | 2026-09-22 | Uploads work on sites that hide the file input                          |
| [1.2.2](#122---2026-09-22)   | 2026-09-22 | 1.2.0's file uploads on a build that passes every check                 |
| [1.2.1](#121---2026-09-22)   | 2026-09-22 | 1.2.0 rebuilt to pass clang-tidy; no change in behaviour                |
| [1.2.0](#120---2026-09-22)   | 2026-09-22 | File uploads                                                            |
| [1.1.2](#112---2026-09-22)   | 2026-09-22 | 1.1.1 rebuilt to pass the format check; no change in behaviour          |
| [1.1.1](#111---2026-09-22)   | 2026-09-22 | A screenshot of a background tab no longer ends the session             |
| [1.1.0](#110---2026-09-21)   | 2026-09-21 | The agent works in a tab of its own                                     |
| [1.0.1](#101---2026-09-16)   | 2026-09-16 | The bridge recovers when another server takes or removes its record     |
| [1.0.0](#100---2026-08-20)   | 2026-08-20 | First public release                                                    |

## Unreleased

An element can be named in words and several steps sent in one call; an action can answer with just
what it changed; requests can be blocked or answered; frames of other sites and the far end of long
pages are found; what is in an iframe is seen, acted on and waited for like the rest of the page; words
the user cannot see are marked; and the server speaks the newest MCP revision.

### Added

- `target` on the tools that act on or inspect one element, and on `browser_upload`, `browser_scroll` and
  `browser_clipboard`; `to_target` on `browser_drag`; and `target` / `submit_target` in
  `browser_fill_form`: the element in words (`"Save button"`, or `button "Save"` as an outline spells it),
  without a find first. One that names several elements lists them and does nothing; one the page has not drawn
  yet is waited for, up to 3 seconds.
- `browser_batch`: up to 25 calls in one, each held to the same policies as alone, ending at the first
  that fails.
- `snapshot_filter: "changes"` (and `filter: "changes"` on `browser_snapshot`): the lines that are new,
  changed or gone since the last look, instead of the page.
- `profile: "clean"` on `browser_new_tab` and `browser_window`: a separate browser on an empty profile, with
  nothing of the user's in it, that the server starts, drives like the user's own and deletes when its last tab
  is closed. `clean:<name>` keeps up to four apart. It is the browser already installed, started
  with no debugging port open.
- `profile: "saved:<name>"`: a separate browser that keeps its profile, so what was signed in to there is still
  signed in the next time. `browser_release` with `delete_saved` deletes one.
- `browser_performance`: how fast a page loads, or answers while it is used: Core Web Vitals and what each is
  owed to, down to the element, the request and the function, with the trace for DevTools on request.
- `browser_performance` with `action: "memory"`: what the page keeps in memory: the heap, its objects by class,
  elements that are no longer in the page but are still held, and what of all that has come on top since the last
  look. In a separate browser, `save` writes a heap snapshot for DevTools.
- `browser_audit`: what is wrong with the page as it is: accessibility by the rules of axe-core, in frames and
  shadow roots too, what search engines and good practice ask of it, and Chrome's own issues, with the elements.
- `browser_console` has what a page logged and threw before the session attached to its tab, as when
  `browser_new_tab` opened it.
- `browser_network` has what a page asked for before the session attached to its tab, and
  `browser_wait_for` finds a `response_url` among it: the page itself and its first files were missing whenever
  the server was quick.
- `browser_route`: block a tab's requests by address, or answer them with data in the server's place.
  Documents and scripts can be blocked but never answered.
- `browser_network` lists what frames of other sites ask for, and `browser_console` what they log and
  throw, marked with their `frame_id`.
- MCP `2026-07-28`, the revision without a handshake, beside `2025-11-25` and the three before it.
- Snapshots and finds mark text the user cannot see as `(invisible)` and drop Unicode tag characters.
- `browser_cookies` takes `include_values`.
- `ControlOrMeta` in the keys and modifiers of an action: Command where the browser runs on macOS,
  Control anywhere else.
- `http_status` in the reply to a navigation when the server answered with an error page (400 or above).

### Changed

- `browser_cookies` withholds the values of `HttpOnly` cookies unless `include_values: true` is passed,
  and a password field's text is reported by its length alone, also where a page keeps a copy of it in its
  markup.
- Arguments a tool cannot take come back as a tool error the model can read and correct, and a tool
  that does not exist as a protocol error, as MCP `2025-11-25` asks.
- An address that cannot be loaded is an error that gives Chrome's reason, such as
  `net::ERR_CONNECTION_REFUSED`. From `browser_new_tab` it stays a result, which has to name the tab that was
  opened, with `load_complete: false` and the reason as `load_error`.
- `browser_wait_for` with `text` alone looks in every frame shown in the page that the origin policy
  allows, not in the page's own document alone, and `changes` counts what changed in them.
- The extension needs Chrome 125 or later. Cross-site frames never worked below it.
- What `browser_dialog` was told to answer waits for the action it is meant for: `browser_route`,
  `browser_emulate`, `browser_http_auth`, `browser_print` and `browser_record_start` no longer use it up.
- The times in `browser_network` are Chrome's own, not those at which its events came to be heard of, which on a
  busy computer was a second and more later.
- `browser_upload` has Chrome open the files itself where it lets the extension: with "Allow access to file
  URLs" on, and no `CHROME_CONTROL_MCP_UPLOAD_ROOTS` set. 40 MB took 0.13 seconds and not 11, and 300 MiB a
  tenth of a second and not a minute and a half. Where it does not, the pieces a file is sent in overlap, which
  takes about a third less time, and the first slow upload says how to have the fast way.
- Clicks, typing, hovers and shortcuts ask the page their questions together where they do not depend on each
  other: a click takes five round trips to the page and not eight. A screenshot wakes a tab in the
  background while it asks how large the page is, and of a window behind another it no longer waits a third of
  a second for a frame that may not come.
- On a page of 150 elements or more, `browser_find` and `target` ask the page which elements can have the
  words and read those, not the whole page. On GitHub's Linux machines a search of 485 elements went from 51 to
  75 milliseconds down to 15 to 20, one of 1,205 from 126 to 172 down to 23 to 31, and one of 3,005 from 313 to
  402 down to 37 to 45. One the page cannot settle that way reads all of it as before, 3 to 11 milliseconds later.
- `browser_wait_for`, and an action on a `target` that is not there yet, are told by the page when it changes and
  look then, not 5 to 10 times a second. In a test page, text that appeared was noticed 8 to 9 milliseconds later
  and not 86 to 127, in a frame 12 to 13 and not 88 to 140, and a button was clicked 41 to 44 milliseconds after
  it came and not 116 to 130 (medians). A page that changes all the time is looked at no more often than before.
- Chrome builds no accessibility tree while a page loads, only when something is read from it. A page of
  12,000 elements loaded in 459 milliseconds and not 943.
- Built with Qt 6.12.1, and the Linux archives carry only the ICU libraries Qt loads.

### Fixed

- A navigation to a server that is down, a name that does not exist or an address the browser blocks was
  reported as a page that had loaded.
- One page that stopped answering, because the server of its next address said nothing or a script of its own
  never ended, stopped every tab for about three minutes and then the connection to Chrome. The command that
  meets it now fails after 15 to 45 seconds and says why, later ones on that tab within about two, other tabs
  are not held up, and `browser_navigate` takes the tab elsewhere.
- A tab that showed the New Tab page, another of Chrome's own, or a certificate warning could not be taken
  anywhere else: `browser_navigate` was refused with the advice to navigate the tab elsewhere.
- `browser_back` and `browser_forward` passed over every page nobody had clicked or typed in, as Chrome's
  own buttons do, and failed when there was no other. An agent that only reads leaves such pages behind
  it. A step is one page now, and one past either end of the history says so.
- `browser_http_auth` refused a blank tab even when given the `origin`, so credentials could not be armed
  before the first page of a new tab.
- After a step back or forward to a page that Chrome had kept whole, the frames of other sites in it were
  missing.
- A page that opened a dialog the moment it loaded could freeze a new tab: Chrome showed the dialog to a user who
  was not looking, before the session had asked to be told of it. The tab was of no use until somebody
  closed it by hand. In 10 tabs opened on a quick server it happened 7 times; it no longer does.
- Navigating to a file, or to an address that answers with nothing, took 15 seconds and called the page
  unfinished. It now answers at once and says that the address opened no page.
- Frames of other sites were missing from a tab that had loaded before the debugger attached to it: a
  new tab opened on an address, or one of the user's own.
- A page's cross-site frames were not in its snapshot or searchable at all without a `frame_id`.
- A file picker that a frame of another site opened was not caught: Chrome canceled it, or in the tab in
  front showed its own dialog, which an agent can neither see nor answer. `browser_upload` by `ref` failed in such a frame, and
  `showOpenFilePicker` in every frame, and in a page that a click had led to less than two seconds before.
- A frame that asked for a file after the page had, or after another frame, took away the picker of the one
  before it, even a frame the origin policy blocks. Each keeps its own now, and `browser_upload` with a
  `frame_id` answers that frame's.
- When the user ended control within about two seconds of an agent's click, or went back to a page such a click
  had led away from, the page's next `showOpenFilePicker` was never answered.
- `browser_upload` could fail with `No node with given id found` after a click that opened a file picker. A
  page often makes the input for that one click and keeps no hold of it, and Chrome could throw it away
  before the files came.
- The content of an iframe from the page's own site, which shares the page's process, was in no snapshot
  or find. With its `frame_id` the snapshot had it, but not the frames inside it; `browser_scroll` and
  `browser_wait_for` acted on the page instead; and a frame inside a frame of another site could not be
  named at all.
- A click on something in an iframe that changed only the iframe, sent it to another page or gave it the
  focus was reported as having changed nothing.
- On a page with two or more frames of other sites, about one click in seven into a field of one that had
  just loaded was answered as done while the field lost the focus again at once, so what was typed or
  pasted next went nowhere.
- A list that scrolls inside a web component was reported as having scrolled by nothing.
- Copy and cut by key took nothing from a frame of another site, and a paste there never gave the page its
  `paste` event, so files and formatted text were lost.
- A ref to an element in a frame of another site could act on whatever had taken its place once that frame
  had loaded another page. It is refused now.
- When the user, or the page itself, took the tab to another page between two looks, an element of the new
  page could get the ref of an old one that Chrome had given the same number.
- `browser_find` missed elements past the 2,000 a snapshot shows; it now looks through 50,000.
- With `browser_http_auth` armed, a page stopped loading for good if one of its requests was made while a
  command was inside a frame of another site.
- `browser_network` answered a request whose body Chrome had dropped with Chrome's own error; it now says
  why, and names the newest request for the same address.
- Looking at the page used up an answer armed with `browser_dialog`, so the dialog it was for was
  dismissed.
- An action that led to a page the origin policy blocks replied with that page's address and title.
- `browser_wait_for` could ask what a blocked frame held, `browser_console` gave the messages of
  blocked frames and of blocked pages the tab had been on, `browser_network` their requests, headers
  and response bodies, and `browser_dialog` and `changes` what they said in a dialog. The console and
  the network list now count what they withhold as `blocked_by_policy`; of a dialog the kind and the
  answer are left.
- What a page puts off drawing until it is scrolled to, with `content-visibility: auto`, was in no snapshot
  or find, so the far part of many long pages could not be found or clicked.
- `browser_wait_for` took words in a closed `<details>`, in a part folded away with
  `content-visibility: hidden` or at no opacity for shown, and with `visible: true` an element in one.
  `browser_read` gave the folded words like any others; it now marks them `[invisible: ...]`.
- An element folded away was given a place on the page, where something else is.
- A link in a picture, an `<area>` of an image map, was listed but could not be clicked, hovered, measured or
  brought into view: it has no box, only a shape on the picture. It is now acted on where that shape is.
- A form sent by a click or with Enter, and at times a link, was reported as having changed nothing when the
  server took its time to answer. The reply waits for the next page now, as it mostly did for a link, up to 15
  seconds, and then has `loading: true`; a link that leads to a file or to nothing is told as soon as that is known.
- The `title` an action reported for the page it led to could be the page's address, read before its title.
- A click that scrolled answered before a busy machine had drawn the page, so the page read next was
  one frame old. On one too busy to draw it in three seconds, whoever looks at the page next waits for it.
- A screenshot failed with `Unable to capture screenshot` while Chrome's GPU process was starting again, as it
  does after a driver reset or when a computer wakes up.
- An element that the page had replaced was scrolled to and waited for before it was refused, and the refusal
  did not say that it had been replaced.
- A value a page put in a field could be mistaken for part of a snapshot's own notation.
- On a page that loaded quickly the frame, badge and pointer that show an agent at work were drawn without
  their style: no frame around the page, and the badge's text at the end of the page's own, where a
  screenshot showed it. In 40 loads of a small local page it happened 34 times; it no longer does.
- Copying a whole page took the text of the badge drawn on it as well.
- The frame, badge and pointer were pink for every agent, whatever the color of its tab group, and a page's
  own styles could hide them. Each has its group's color now, and no style of a page's outranks theirs.
- A scroll with the wheel that took a slow machine more than two seconds was reported before it had ended. The
  reply waits for the page to say that it has, for up to 5 seconds.
- A scroll with the wheel over an iframe reported 0 and room left, whether the iframe had moved or what is
  around it. The reply says what moved, with the `frame_id` or as `page_scrolled`.
- A command that was canceled in the middle could still do the rest of what it was sent for, clicks,
  keys, field values, uploads and storage writes, by then on whatever the next command had on the page.
- A drag whose press Chrome did not confirm in time left the page with the button held down.
- `browser_frames` gave the frames of other sites no `name`.
- `browser_upload` and `browser_clipboard` did not say which element a `target` had turned out to be.
- `docs/TOOLS.md` named arguments that do not exist.

### Security

- PCRE2's just-in-time compiler is off, which closes
  [GHSA-46fg-xrp3-pq67](https://github.com/PCRE2Project/pcre2/security/advisories/GHSA-46fg-xrp3-pq67)
  in the copy Qt carries. The server compiles patterns that a model writes.

## [1.18.3] - 2026-12-09

Fixed a native-messaging relay deadlock on mid-exchange pipe drops, eliminated a relay wakeup
busy-spin race, propagated cancellation directly into slow extension snapshot and navigation waits,
and preserved `goneTabIds` across dropped post-disconnect replies.

### Fixed

- Bounded `runRawRelayLoop()` reader drain wait to `kRelayAbandonTimeout` (2 s) with heap-owned
  `RawRelayState` on Windows and POSIX, best-effort `CancelSynchronousIo()` on Windows, and prompt
  `flushStdoutAndExitNow()` exit before `watcher.stop()` when detached so Chrome fires
  `port.onDisconnect` and reconnects instead of wedging forever.
- Moved `replied.set()` / `replied.wake()` inside `state->mutex` (plus a POSIX wake-pipe drain guard
  and `stop` checks between progress beats in `readRawBrowserReplyPastProgress()`) to prevent a
  100% CPU busy-spin race across consecutive commands.
- Added `cancelWaiters` / `raceWithCancel()` in the extension so `{ type: "cancel" }` and port
  disconnects immediately abort wedged `captureSnapshot` / `settledSnapshot` (including OOPIF and
  same-process iframe snapshots) and `waitForNavigation` / `waitForComplete` calls.
- Skipped `stampReply()` in `handleCommand` when `session.port` is already disconnected so
  `session.goneTabIds` survives for `resumeParkedSession` instead of being cleared into a dropped
  reply.

## [1.18.2] - 2026-12-04

Scoped `browser_release { tab_id }` to release only the named tab and its popups without disturbing
its opener or sibling tabs, fixed session-opened OAuth popup windows being kept open on release, and
hardened held-tab tracking across tab-group transitions and `tabs.onReplaced` swaps.

### Fixed

- Scoped `browser_release { tab_id }` (`releaseScope`) to that tab and popups transitively opened
  from it rather than sweeping sibling or opener tabs sharing the same `agent` name (keeping
  `browser_release { agent }` for full agent-group release); releasing the current popup restores
  `currentTabId` and `sessionWindowId` back to its still-held opener.
- Updated `userIsLookingAt` and `releaseTabs` so auto-focused `type: "popup"` windows and
  click-spawned popups (`openedFrom`) close on `browser_release` unless `keep_open: true` is passed,
  preserving normal watched-tab and browser last-tab protections.
- Hardened `onTabGroupChanged`, `syncSessionGroups`, and `chrome.tabs.onReplaced` so pre-grouping or
  stale `groupId: -1` events cannot evict a newly created tab before it joins the session group, and
  tabs whose ID is swapped during redirects/prerenders remain tracked and releasable via their
  original `tab_id` with persisted leases.
- Learned multi-profile tab ownership from `opened_tabs` in `BrowserControl::learnFromReply` and
  propagated `other_agents_tabs_held` across multi-profile `browser_release` fan-out.

## [1.18.1] - 2026-12-04

Field-test reliability fixes across multi-agent tab isolation, large-page snapshot capture and
nesting, `browser_find` matching, nested cross-origin OOPIF screenshots and clicks, SPA navigation,
shadow-piercing `browser_read`, and CSP-safe top-frame-only presence overlays.

### Added

- Optional `agent` scoping on `browser_tabs` (`your_tabs`, `other_agent_tabs`,
  `held_by_other_agent`, `shared_session_agents`) and `browser_release` so sibling agents sharing
  one MCP server can inspect and release only their own tabs and refs.
- Optional `all: true` on `browser_read` with `selector`, `include: ["href"]` and role-only search
  on `browser_find`, `full_urls: true` on `browser_frames`, `case_sensitive` / `exclude_editable` /
  combined `selector` + `text` on `browser_wait_for`, and `all_history: true` on `browser_console`.
- Actionable viewport-clipping edge notes on clipped ref screenshots, `browser_wait_for` timeout
  diagnostics (`result: "timeout"`, live `url`/`title`, `conditions`, `inflight_requests`), and
  post-`browser_type` target-replacement / focus-shift notices.

### Fixed

- Enforced ref-to-`tab_id` ownership binding before staleness checks in `BrowserBridgeSession` so
  cross-tab stale refs report the tab mismatch rather than telling a caller to re-snapshot another
  agent's tab; updated stale-ref errors to recommend `browser_find or browser_snapshot`.
- Prioritized on-screen nodes and their ancestor chains inside `MAX_CAPTURE_NODES`, extracted
  `placeholder` and `href` directly from `DOMSnapshot`, tracked kept ancestors across dropped
  containers in both JS and C++ to eliminate sibling mis-nesting, and reported accurate subtree
  line/ref counts on `browser_snapshot { ref }`.
- Upgraded `browser_find` to match `editable` generics as textboxes/`editor`, match descendant
  visible `statictext` inside `aria-label` controls, preserve single-digit query tokens while
  dropping weak partial overlaps, add `near:` context for duplicate controls, quote `value="..."`
  when commas or parentheses appear, and drop HTML-entity noise from closest-name suggestions.
- Fixed nested OOPIF element screenshots (translating coordinates onto the top-level target instead
  of failing with CDP `-32000`), in-frame OOPIF click/change tracking with dual top-level +
  frame-local coordinates, `browser_frames` URL trimming, missing `parent_frame_id` backfill,
  `about:srcdoc`/`about:blank` inherited origins, and blank `title:` headers on untitled frames.
- Preserved `domEpoch` and live refs across SPA `Page.navigatedWithinDocument` (`dom: "some"` +
  `url`), added lazy-feed settle and `loading: true` on `browser_scroll { to: "bottom" }` (omitting
  spurious center `hit`), added brief post-`js_click` settle, added shadow-piercing `browser_media`
  container fallback, added dual screenshot/CSS coordinates on scaled clicks, preserved paragraphs
  on `contentEditable` via `innerText`, and scoped `browser_console` to the current document with
  3-frame stack trimming.
- Replaced `browser_read` extraction with a shadow-piercing visible-text walker that strips
  `<script>`/`<style>`/`aria-hidden`/clip-hidden spam and zero-width chars, collapses repeated
  one-word filler runs, prefers visible selector matches, and explains empty `mode: "main"` reads.
- Moved presence overlay styling to top-frame-only `chrome.scripting.insertCSS({ allFrames: false })`
  with zero `<style>` or inline `style.cssText` mutations, guarded all overlay scripts with
  `window !== window.top`, and filtered extension-overlay CSP errors from `browser_console`.

## [1.18.0] - 2026-12-04

MCP `2025-06-18` with full tool annotations, progress, and cancellation; cross-origin OOPIF iframe
support and `browser_frames`; enterprise origin/tool policies and JSONL audit logging; Edge, Brave,
and Chromium support; CLI `--doctor`/`--uninstall`/`--system`; VS Code settings UI; Chrome toolbar
popup; and further browser loop speedups.

### Added

- MCP `2025-06-18` protocol negotiation (with `2024-11-05` fallback), per-tool MCP `annotations`
  (`title`, `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) on all 56 tools,
  live `notifications/progress` forwarding, and `notifications/cancelled` handling.
- Read-only `browser_frames` tool (56 total tools, 16 read-only), flattened CDP OOPIF auto-attach
  (`Target.setAutoAttach`), `<iframe>` element refs, optional `frame_id` targeting on
  `browser_snapshot`, `browser_read`, `browser_wait_for`, `browser_scroll`, `browser_press_key`, and
  `browser_upload`, per-frame ref preservation, and automatic ref-bound frame routing.
- Automation completeness: `browser_wait_for` (`any`, `visible`, `url_regex`, `response_url`,
  `response_status`), `browser_scroll` (`left`/`right`, `to: "top" | "bottom"`), `browser_press_key`
  (`state: "press" | "down" | "up"`), `browser_type` (`delay_ms`), `browser_upload` (folder uploads),
  `browser_download` (`list`/`wait`/`cancel`), `browser_emulate` (`media_features`, `offline`,
  `network_throttle`, `cpu_throttle`), `browser_print` (full page layout options), `browser_console`
  (`source` filter and top-frame stack traces), `browser_network` (`detail` and request filters), and
  open Shadow DOM piercing.
- Enterprise policies in `browser_policy.{h,cpp}` and `managed_schema.json`:
  `CHROME_CONTROL_MCP_ALLOWED_ORIGINS`, `CHROME_CONTROL_MCP_BLOCKED_ORIGINS` (intersected with Chrome
  Managed Policy across navigations, redirects, live tab URLs, and OOPIFs),
  `CHROME_CONTROL_MCP_ALLOW_TOOLS`, `CHROME_CONTROL_MCP_DENY_TOOLS`,
  `CHROME_CONTROL_MCP_DISABLE_UPDATES`, and secret-redacted, symlink-safe JSONL audit logging via
  `CHROME_CONTROL_MCP_AUDIT_LOG` (`0600` on POSIX).
- Multi-browser support (Chrome, Edge, Brave, Chromium) across native-messaging registration and
  relay ancestor checks, plus CLI `--help`, `--doctor`, `--uninstall`, and
  `--install --system --browser=...`.
- VS Code Settings UI (12 configuration settings with live refresh) and `Chrome Control MCP: Run Doctor`
  command, plus Chrome extension toolbar popup (`popup.html` / `popup.js`) with live session/tab
  visibility, pause switch, policy summary, and release controls.

### Changed

- Single-wave `DOMSnapshot` extraction of media, hidden file inputs, and iframes; early
  `InlineTextBox`, hidden, and zero-area pruning before `MAX_CAPTURE_NODES`; stripped wire `bounds`
  (~45% smaller snapshot IPC JSON); 20 s verified snapshot cache TTL with visibility-style mutation
  tracking; pipelined mouse/action dispatch; fused `resolveActionTarget` and `scrollOffsetsAndContext`;
  and HiDPI `fromSurface` screenshot downscaling with overlapped overlay restore.
- Re-verified background-tab frame-forcing live via `action_latency_e2e.mjs` and defaulted
  `WARM_FRAMES_LEASE_MS = 0` so every framed action triggers a fresh Chromium background compositor
  frame (~7–30 ms click, zero 1 s background-tab throttle stalls).

## [1.17.0] - 2026-12-03

Leaner tool schemas and observations, major browser round-trip speedups, turn-saving compound
options, modularized MV3 service worker, and hardened CI/release provenance.

### Added

- Opt-in `CHROME_CONTROL_MCP_TOOLSET=core` policy exposing the 22 core browsing tools (16,075 B
  combined with `instructions`, -66.4% vs full; 6 tools / 5,834 B with `read_only`; unrecognized
  non-empty values fail closed to `core`).
- Turn-saving compound parameters: `browser_type` (`clear: true`), `browser_fill_form` (`submit` /
  `submit_ref`, same-tab bound), `browser_navigate` and `browser_new_tab` (`wait_until`: `"load"`,
  `"domcontentloaded"`, `"commit"`), `browser_new_tab` (`snapshot: true`), `browser_screenshot`
  (`format`: `"png"`, `"jpeg"`, `"webp"`; `quality`: `1..100`, lossy refused for `"presentation"`),
  and server-side `snapshot_filter` (`"all"`, `"interactive"`, `"viewport"`) on all action tools.
- JSON Schema `enum` constraints across 14 fixed-choice parameters in the MCP tool catalog.
- Sigstore SLSA build provenance attestations (`actions/attest-build-provenance`) on release
  archives and `.vsix` packages, plus CMake precompiled headers, Release LTO, and Linux `ccache`.

### Changed

- Compacted the full 55-tool MCP catalog and `initialize.instructions` from 47,871 B to 32,635 B
  (-31.8%, ~3,809 tokens saved per session) and `read_only` from 13,813 B to 8,857 B (-35.9%) with
  zero tool or argument renames.
- Slimmed snapshot, find, and read outputs: bottom-up O(N) pruning of 0- and 1-child bare wrappers,
  ancestor-aware repeated `statictext` suppression across bare wrappers, unnamed `list`/`tree`
  containers excluded from `[ref=eN]`, consecutive `in:` context deduplication in `browser_find`,
  empty iframe metadata omitted from `browser_read`, and a 30,000-char cap on embedded action
  snapshots.
- Eliminated extension latency traps: 120 ms edge-scroll timeout when `scrollRoom === 0` (down from
  2,000–2,600 ms), 2 s epoch+mutation-verified snapshot cache dropping repeat `browser_find` and
  filtered snapshots on settled pages from 149–407 ms to 13–21 ms, 350 ms unfocused-window
  screenshot fallback (down from 4,000 ms), `optimizeForSpeed` and parallel pre-capture queries on
  `browser_screenshot`, parallel `captureSnapshot` CDP waves, 24-byte PNG IHDR fast path, single-call
  `TreeWalker` `selectorPresent`, parallel `handleRead` and `handleFillForm` node resolution,
  dirty-flag `releaseCdpObjects`, cached control-presence updates, in-page boolean `bodyContainsText`
  with adaptive `[50, 100, 150, 200] ms` `browser_wait_for` backoff, macOS-gated scrollbar retries,
  and event-driven `chrome.downloads.onChanged` wakeups.
- Optimized C++ IPC and native-messaging relay: zero-parse raw frame passthrough
  (`relayPumpOnceRaw`), reused Windows `OVERLAPPED` events, `std::condition_variable` wakeups
  replacing polling, and deduplicated Windows/POSIX pipe server state machine in
  `src/browser_bridge_pipe_common.cpp`.
- Modularized `browser/extension/background.js` into six zero-cycle ES modules under
  `browser/extension/lib/` with `"type": "module"` in `manifest.json`.

### Fixed

- Replaced blocking `std::fread` in `BufferedLineReader` (`src/mcp_entry.cpp`) with unbuffered OS
  `read`/`_read` so interactive MCP clients keeping stdin open receive responses immediately instead
  of stalling until 64 KiB or EOF; permanently guarded in `scripts/mcp_smoke.mjs`.

### Security

- Replaced `Math.random()` generated profile suffixes with CSPRNG `crypto.getRandomValues()`.
- Hardened ReDoS regex guards, expanded escaped-JSON/compound-key secret redaction, tightened
  recording filename validation, and attained OpenSSF Best Practices Passing.

## [1.16.0] - 2026-11-18

The Chrome Web Store extension serves S.A.K. Utility as well as Chrome Control MCP, each through
its own native host, when an administrator turns that on; and three calls no longer do what they
did not ask for.

### Added

- **A second native host, S.A.K. Utility's** (`com.sak.browsercontrol`), reached only while
  Chrome's policy for this extension holds `sakHostEnabled: true` (`chrome.storage.managed`, from
  the new `managed_schema.json`). That policy is writable by administrators only, so a program
  running as the user that registers a host of that name gets nothing. S.A.K. Utility sets it when
  its Browser Control is turned on and removes it when it is turned off; removed while Chrome runs,
  every S.A.K. session ends and its tabs go back to the user, and so do tabs an earlier worker had
  parked for S.A.K. when a new one finds the policy off. A command still running when its session
  ends holds, groups and attaches to no tab afterwards. No permission is added: `storage` already
  covers it.
- Each host's sessions see only that host's sessions and tabs. Tabs the other host holds are left
  out of `browser_tabs`, its count and its numbering (an index is the tab's place among the tabs
  the session may see), a window holding only them is not listed, and window tab counts leave them
  out. A command naming one by id is refused in the words used for an id that names no tab;
  grouping or ungrouping the active tab, focusing a window whose active tab it is, and closing a
  window holding one (or a tab another session of the same host holds) are refused; asked whether
  such a tab exists, the extension answers as for no tab, field for field. Every frame is answered
  on the port it came in on and nothing passes between hosts. The profile's identity (its account
  email) goes to Chrome Control MCP only, in no field of the extension's to S.A.K. (an unrenamed
  profile is named to S.A.K. by its generated name); a tab's title is page content, and a page that
  puts the email in its title shows it to either. S.A.K.'s tab groups are titled "S.A.K. ...". The
  toolbar switch pauses both.
- While one host holds a tab on a site (by the address it shows or the one it is loading), the
  other host's `browser_cookies` and `browser_permission` calls for that site, a domain above it or
  one below it are refused, a trailing dot on either name making no difference. For any other site,
  a cookie also sent to the held site (a sign-in cookie of the domain above it) is left out of a
  get, which says how many it left out (`withheld`), and removing or setting a cookie of that name
  is refused. Otherwise the profile's cookies and site settings are shared between the two, as
  PRIVACY.md and SECURITY.md say.
- `tests/test_browser_extension_hosts.mjs`: two hosts at once; their isolation both ways for every
  command that names a tab, an index or a window; the email in no S.A.K. frame; the policy; the
  shared site state; the toolbar switch; and the S.A.K. host missing, unable to start, or idle.

### Changed

- S.A.K.'s host is optional. When it is not installed, or Chrome cannot start the program its
  registration names, the extension asks for it at startup, then after ten minutes, doubling to six
  hours, and logs nothing about it; the wait is kept in session storage, so a browser restart, a
  toolbar click or the host answering ends it. When it is installed but S.A.K. is not running, it
  is asked again on the usual doubling interval up to ten minutes, also silently. Chrome Control
  MCP's own reconnect timing and messages are unchanged.
- A reload for a server that speaks a newer bridge protocol now waits, like the reload for a newer
  install, until no session of either host is using the extension.
- A relay's server id containing ":" is ignored, so a Chrome Control MCP server can never be taken
  for S.A.K.'s server of the same number.
- The manifest's description names both programs.

### Fixed

- `browser_window` focus/close with `window_id: null` addressed window 0 (and was refused as "not
  in the listing"); it now asks for a window id.
- `browser_download` with `timeout_ms: null` took a one-second budget instead of the 30 s default.
- `browser_group_tabs` with an unknown colour grouped the tabs before refusing; the colour is now
  checked first.

## [1.15.0] - 2026-11-08

Actions say what they changed, a form fills in one call, and a page that has not changed answers
in one line.

### Added

- **Every action says what it changed.** The replies of `browser_click`, `browser_click_at`,
  `browser_js_click`, `browser_type`, `browser_press_key`, `browser_select`, `browser_set_value`,
  `browser_fill_form`, `browser_hover`, `browser_drag`, `browser_upload`, `browser_scroll`,
  `browser_navigate`, `browser_back`, `browser_forward` and `browser_reload` carry `changes`: `dom`
  (`"none"`, `"some"`, `"many"` or `"new document"`), and `url`, `title`, `dialog`,
  `console_errors` and `focus` when they happened. An agent that sees `dom: "none"` has nothing new
  to read, where it used to take a whole snapshot to find out. No waiting is added.
- **`snapshot: true`** on each of those tools returns the page in the same call, once it has made
  no change for 100 ms (at most 1.5 s), and its refs work at once: one call and one turn instead of
  two.
- **`browser_fill_form`** fills text fields, selects (by option text), checkboxes and radios in one
  call, in order, and stops at the first field that cannot take its value, naming it and saying how
  many before it were filled. A text field is set through the element's own value setter, so React's
  controlled inputs see the change.
- **`if_changed: true`** on `browser_snapshot` answers in one line when the tab's outline is the same
  as its last snapshot's, and otherwise marks the refs that are new with a `*`.
- A live suite, `tests/e2e/action_changes_e2e.mjs`, for each kind of change, the snapshot in the same
  call, the unchanged page and the form, run by the release's live job.

### Changed

- The server's instructions tell agents that actions report what they changed and that
  `snapshot: true` returns the page; `browser_hover`'s description no longer tells them to take a
  fresh snapshot.
- The tool catalog's byte budget rose from 43,500 to 46,000 bytes for the new tool and arguments;
  it is 45,624 bytes for 55 tools.

## [1.14.0] - 2026-11-08

Actions in a background tab take milliseconds, not seconds, and screenshots are the size a model
can use.

### Changed

- **Actions no longer wait for a background tab's frame.** Chrome draws a tab that is not in front
  about once a second, and acknowledges a mouse event or a scroll only when it draws -- and the
  agent's tab is behind the user's by design. While an action runs (click, hover, drag, type,
  select, keys, scroll, upload, clipboard keys) the extension keeps the tab drawing with a
  one-pixel screencast. Measured on Linux in the tab behind the user's: a scroll by ref took 2.0 to
  3.1 s and now takes under 100 ms, a click at worst 1.06 s and now under 60 ms. A new live suite,
  `tests/e2e/action_latency_e2e.mjs`, holds every scroll, click and hover under half a second.
- A click or hover on an element already wholly in view no longer scrolls it into view and waits
  for the scroll to settle first.
- Replies from the browser reach the server as soon as they arrive. The relay used to look for one
  every 25 ms, so even a listing took 26 ms; `browser_tabs` now takes about 2.
- **`browser_screenshot` returns a view**: one image pixel per CSS pixel, long edge at most 1,568 --
  the size Claude shrinks any larger image to before reading it. A 2x display's viewport is a
  quarter of the bytes it was. A full-page view keeps one pixel per CSS pixel within 8,000 px.
- Screenshot coordinates follow the view: `browser_click_at`, `browser_hover`'s `x`/`y` and
  `browser_drag`'s points are view pixels and may be fractions, and `browser_box`'s
  `screenshot_center` is in view pixels to a tenth. Coordinates outside 0 to 16,384 are refused.
- Recordings keep the viewport's shape instead of being stretched to 1280x800.

### Added

- **Zoom**: `browser_screenshot` with `ref`, or `x`/`y`/`width`/`height` in view pixels, returns
  that part of the page at up to the device's own pixels. A zoom never scrolls the page.
- **`purpose: "presentation"`**: the device's own pixels, lossless, saved as a PNG beside
  `browser_print`'s PDFs; the reply is the path, not the image. The read-only profile refuses it.
- `browser_record_start` takes `resolution`: `"standard"` (the default, within 1280x800) or
  `"full"` (the device's own pixels).
- `CHROME_CONTROL_MCP_OUTPUT_DIR` names the folder for PDFs and presentation screenshots. The live
  suites use it, so their files no longer land in the Downloads folder.

### Fixed

- A screenshot of a tab that was being recorded stopped the recording's frames: the screenshot's
  own screencast replaced the recording's. A recorded tab is already drawing, so its screenshot now
  uses that.
- A full-page screenshot of a document past Chrome's 16,384-pixel limit holds only its top-left
  slice. The extension said so, but the note was dropped on the way to the agent; the reply now
  gives the document's size and the slice's.
- A recording whose page changed shape part-way through stretched the later frames; they are
  fitted on black instead.
- A popup one agent's click opened could be taken by another agent, the one whose tab the user had
  in front, if that agent had clicked within the last two seconds. Chrome names the tab in front as
  the opener of a link opened from a background tab. The browser's record of which page opened a
  tab is now the only one believed. Found by the multi-agent live suite on this release's run,
  where the faster replies brought two agents' clicks within two seconds of each other.

## [1.13.0] - 2026-11-07

The extension goes to the Chrome Web Store.

### Added

- The Chrome extension is published to the Chrome Web Store as `mbkacllnbffbadcajpkkpelifdkfgcbd`
  ([listing](https://chromewebstore.google.com/detail/mbkacllnbffbadcajpkkpelifdkfgcbd)): one-click
  install and automatic updates, beside the unpacked folder every archive still carries. Google
  reviews each version before the store offers it. Use one or the other in a profile, not both.
- `browser_extension_status` reports the store build's ID as `store_extension_id`, and
  `browser_extension_install` names the store listing beside the folder.
- The extension has an icon (16, 32, 48 and 128 px).
- Each release builds the store package (`scripts/store_package.mjs`: the extension folder without
  the manifest's `key`, refusing a manifest the store would refuse) and uploads and submits it
  through the Chrome Web Store API (`scripts/cws_publish.mjs`); the Chrome Web Store check
  workflow, run by hand, checks the credentials.
- A privacy policy, [docs/PRIVACY.md](docs/PRIVACY.md), and the store listing's record,
  [docs/CHROME_WEB_STORE.md](docs/CHROME_WEB_STORE.md).

### Changed

- The server answers to both builds of the extension and to no other: the native-messaging
  registration lists both origins, and the relay accepts a launch from either. A registration that
  lists anything else is not current; `--install`, `browser_extension_install` and the server's
  own start rewrite it (the start only when the registration names that same executable), so an
  update applied by a 1.12 server is repaired when the new server starts.
- The server's instructions give agents an order for looking at a page: `browser_find` for an
  element they can name, `browser_screenshot` to see the layout, and a whole `browser_snapshot`
  only for the full structure.
- The extension's description is 127 characters, within the store's 132.
- The live suites can load the extension under the store's key (`isolated_run.mjs --store-key`),
  and run the version suite that way on every platform, with a find and a click.

### Fixed

- `browser_new_tab` replies, and `browser_tabs` lists, only once a just-held tab is in its agent's
  group under the group's name. On a page that loads in milliseconds, as a local one does, the reply
  could go out first, and a `browser_tabs` straight after listed the new tab with no group. Found by
  the multi-agent live suite while this release was verified.

## [1.12.0] - 2026-11-07

Find an element without reading the whole page, and snapshots a third the size.

### Added

- **`browser_find`** returns only the elements that match -- by visible text or name (`text`), by a
  phrase whose role words filter (`query`, such as "Send message button"), or by `regex`,
  optionally within a `role` -- in the snapshot's own line format with the same refs, best match
  first, each followed by the dialog or landmark it sits in, and with the closest names when
  nothing matches. Agents had been calling a `browser_find` that did not exist: models arrive
  expecting one. Its refs act on every element tool at once; a find and a snapshot install refs the
  same way. Matching is code, not a model. Measured: 1.3 KB, where a snapshot of Wikipedia's "Web
  browser" article is 38 KB.
- `browser_snapshot` takes `ref` (one element's subtree -- landmarks, dialogs, forms, tables, lists
  and articles now carry refs for this), `depth`, `filter` (`"interactive"`, `"viewport"`) and
  `max_chars`, which collapses the largest off-screen regions to one line each, naming the ref that
  reads them, instead of cutting the outline at its end.
- `browser_read` pages a long page: `offset`, and `total` and `next_offset` in its JSON reply.
  `ref`, `selector` and `mode: "main"` read one element or the page's main content.
- A meter, `tests/e2e/meter_e2e.mjs`, records the bytes, lines and time of the tool catalog and of
  every observation tool on the fixture pages and three public pages.

### Changed

- Snapshots leave out repetition: a text line that repeats its parent's name (a link's own label,
  Chrome's inline text runs), wrappers around a single line, and indentation for nesting that is
  not shown. The line format is unchanged. Measured whole snapshots: Wikipedia's "Web browser"
  article 113 KB to 38 KB, Hacker News 71 KB to 18 KB, a GitHub repository page 138 KB to 48 KB --
  all three now under the 50,000 characters past which Claude Code saves a reply to a file rather
  than showing it.
- `browser_read` returns 30,000 characters by default where it returned up to 200,000 (`max_chars`
  goes up to 200,000), and says where to continue.
- The tool catalog is 42,951 bytes for 54 tools, from 44,965 for 53: the `tab_id` description every
  tab-scoped schema repeats is one short clause, and the longest descriptions are shorter. The
  server's instructions tell agents to find an element before taking a whole snapshot.
- The full profile has 54 tools and the read-only profile 15 (`browser_find` is read-only). A
  client with an explicit tool allow-list sees `browser_find` once it is added there.
- An extension older than 1.12.0 keeps working; `filter: "viewport"` and read's `ref`, `selector`
  and `mode` ask to reload it.

## [1.11.1] - 2026-11-07

### Fixed

- On a managed install -- the one `--install`, the VS Code extension or `browser_update_apply` puts
  in place -- a browser tool called before the extension had attached said Chrome's
  native-messaging host was registered to a different server, and told the agent to call
  `browser_extension_install` to re-register. Reported from another machine right after
  installing 1.11.0. The registration names the install's stable `current` link, the server
  reported the version folder it runs from, and the note compared the two paths as text; they are
  the same file. Re-registering wrote the same link again and cleared nothing. The note now
  compares the files the paths lead to -- on Windows through the directory junction a managed
  install uses, which Qt's own path resolution does not follow. A registration that names a
  missing file, or a different copy of the server, is still reported.
- The server did not build from source with GCC 16 and Qt 6.12. GCC suspected the PNG header
  reader screenshots use of reading past an empty buffer, on a path its size check already rules
  out, and `-Werror` stopped the build. The reader now goes through Qt's bounded operations.
  Released binaries, built with Qt 6.10, were not affected.
- Two test files contained an invisible bidirectional character, which newer GCC refuses
  (`-Wbidi-chars`), so the tests did not build there. They now build the character from its code
  point, and a pre-commit hook refuses those characters in any tracked text file.
- The source passes the checks clang-tidy 23 adds: poll() results and descriptor flags are tested
  as unsigned bits, and values that were copied where they could move are moved. CI analysis runs
  an older clang-tidy and passed before as well.

## [1.11.0] - 2026-11-01

Uploads of any size an agent needs: a channel's videos, not just documents.

### Changed

- **`browser_upload` carries files up to 2 GiB.** It was bounded at 16 MiB, because the server read
  a whole file, the extension's service worker held every piece of it, and the page was handed it
  in one DevTools call. Now the server reads a file a piece at a time as it sends it, and each
  piece goes straight into the page it is for, gathering into a `Blob` there until the file is
  assigned exactly as before -- by ref to an input or drop zone, to an input picker the page
  opened, or as a `showOpenFilePicker` answer. Neither side holds a whole file. Measured: a 300 MiB
  file reaches the page byte for byte.
- **`CHROME_CONTROL_MCP_UPLOAD_MAX_MB`** sets the bound, in whole MiB from 1 to 8192. Any other
  value fails closed to 16 MiB and the refusal says so; a file over the bound is refused before
  any of it is sent.
- A page that navigates, or a tab let go, while a file is arriving gets nothing, and the reply says
  why; the next upload works. A file that changes on disk while it is being sent is refused rather
  than sent half old and half new.
- An extension older than 1.11.0 keeps the old way and its 16 MiB bound, and a larger file is
  refused with a note to reload it. Files put on a clipboard stay at 16 MiB: a clipboard holds them
  whole until a paste.
- `browser_navigate` says which URLs it refuses: `javascript:`, `data:` and `file:`, as before.
- A new live suite, `large_upload_e2e`, uploads a 300 MiB file and three 40 MiB ones every way a
  page takes them, reloads a page mid-delivery and checks the operator's bound, on all three
  platforms.
- **CI runs in tiers.** Every push runs formatting, lint, the secret scan and dependency audit,
  static analysis, builds and unit tests on Windows, Linux and macOS, and both sanitizers -- about
  five minutes; a push of documents alone builds nothing. The live browser suites, ten to twenty
  minutes a platform, run with each release, which now publishes only once they pass: 1.10.0
  published while one of them was failing.

### Fixed

- **A relay could end itself in the middle of a session, on Linux and macOS.** Its check for Chrome
  having closed the port asks whether stdin is readable and then how many bytes wait, and the pump
  thread can read them all in between -- which looks exactly like a closed pipe. Measured on a busy
  pipe: one look in 2,000 called it closed, and the relay looked four times a second. That was the
  "relay closed the connection" failure seen once in 1.9.0's runs and once in 1.10.0's, and it cut
  long uploads short. The relay now ends only after three closed looks in a row.

## [1.10.0] - 2026-11-01

Agents work in every Chrome profile, and choose which.

### Added

- **One server serves every Chrome profile at once.** Chrome gives each profile its own instance of
  the extension, each with its own relay, and the server took exactly one relay -- so it served
  whichever profile's extension reached it first, and refused the rest, which backed off for up to
  half an hour. It now takes up to eight, one per profile, each handshaken and served on a thread of
  its own; one connecting, reloading or leaving touches nothing of another's tabs, refs or calls.
- **`profile` on `browser_new_tab`**, and on `browser_window` (to open a window),
  `browser_cookies` and `browser_permission`: a profile's name or account email, without regard to
  case. Named nowhere, a new tab opens in the profile whose window the user last focused; with one
  profile, exactly where it always did. A name that matches no connected profile is refused with the
  names that are.
- **Calls follow their tab.** A call with a `tab_id`, or a ref, goes to the profile holding that tab
  -- one the server has never seen is looked for in every profile -- and a call naming no tab goes to
  the profile the last call went to.
- **Every profile in the listings.** `browser_tabs` and `browser_windows` merge every profile's
  entries, each naming its `profile`; `browser_release` without a `tab_id` lets go in every
  profile. A profile that fails to answer is named in the reply, and the others are still listed.
- **Profiles have names.** The signed-in Google account's email, or a name given on the extension's
  new options page (work, personal), which takes effect at once; a profile with neither gets a
  generated name that stays the same. `browser_extension_status` lists every connected profile with
  its name, email and versions, and version notes say which profile they are about.
- The MCP `instructions` tell every client's agents to open their tab in the right profile.

### Changed

- The extension asks for the `identity` and `identity.email` permissions, to name a profile by its
  account; that email reaches agents. Measured live: an extension reloading itself into these
  permissions comes back enabled, so the update needs nothing from the user.
- A relay from a second, still-running Chrome -- another install, or another user data directory --
  is refused while one Chrome is served, saying why: tab ids are unique only within one Chrome. A
  Chrome that has exited no longer counts, so after a restart the new one is admitted at once.
- A relay the server refuses now gets to read why before its pipe is disconnected; Windows discarded
  the reason when the instance was torn down straight after it was written.
- A port of the extension that has no server to attach to -- every server already has one of its
  ports, as when it probes for new ones -- now connects nowhere; its relay used to connect it to the
  newest server anyway, which took one relay and turned it away. A relay older than 1.10.0 still
  does, so it is served only alone from its Chrome, as before.
- The live harness can run a headed Chrome under Xvfb with a second profile, and stage the extension
  without chosen permissions. A new live suite, `profiles_e2e`, runs two profiles on Linux and the
  update into the new permissions on all three platforms.
- The live harness waits for the tab it turns Developer mode on in to close before a suite starts;
  one suite reading the active tab at once was handed that closing tab (the harness since 1.9.0;
  met in two of four full display-matrix runs here, one configuration each). The display matrix now
  says which tab was in front when that check fails.

## [1.9.0] - 2026-10-31

Every agent gets a clipboard of its own.

### Added

- **Per-agent clipboards.** Agents shared the operating system's one clipboard with each other and
  with the user: one agent's Ctrl+V pasted another's copy, or the user's, and its copy replaced
  theirs. Each agent -- per server and agent name, like its tab group -- now has its own, held by
  the extension in memory and emptied when the agent lets go of its last tab, its server exits, or
  the user pauses the bridge. Nothing an agent does reads or writes the system clipboard.
- **Copy, cut and paste keys** (`browser_press_key` with Control or Meta and C, X, V; Control+Insert,
  Shift+Insert, Shift+Delete; Control/Meta+Shift+V for text only) are answered from the agent's
  clipboard instead of being sent to Chrome. A copy runs the page's own `copy` handlers, as a real
  one does, and otherwise takes the selection as text and HTML. A paste gives the focused element a
  real `paste` event with `text/plain`, `text/html` and files, then `beforeinput insertFromPaste`,
  and types the text in only if the page took neither -- whole into a field, line by line with
  Shift+Enter elsewhere, so a paste never sends a chat message.
- **`browser_clipboard`**: write text, HTML and files (by path, read like `browser_upload`'s), read,
  clear, copy, cut, and paste (into the focused element or a ref; `plain` for text only). 53 tools.
- The MCP `instructions` tell every client about it, and steer agents away from shell clipboard
  commands, which every agent and the user share.
- **The server says when Chrome is running an older or newer extension.** Server and extension
  compared only the bridge protocol, so after an update that kept it -- most do -- Chrome went on
  running the old extension until someone pressed reload, and nothing said so: the 1.8.2
  `browser_release` fix, which lives in the extension, stayed unfixed for users who updated, and a
  1.9.0 server beside a 1.8.x extension has no clipboard to offer. The extension now reports its
  version when it attaches, and the relay passes it to the server with the installed version. The
  first browser reply on a connection whose versions disagree carries one more text block naming
  them and the one fix -- reload the extension, restart the server, or install this build -- in any
  MCP client, and `browser_extension_status` reports them under `running`. A command an older
  extension does not know says why it failed.
- **The extension reloads itself for a newer installed copy**, once per version, and only when no
  agent holds a tab, no command is running and none has run for 10 s, so it never cuts an agent
  off. A copy loaded from a folder that was not updated reloads once, comes back as it was, and
  stays.

### Fixed

- A page's copy button clicked by an agent wrote the user's clipboard. Agent tabs run under focus
  emulation, so a background page believed it was focused, and Chrome lets a focused page write.
  In a held tab, `navigator.clipboard` and `document.execCommand('copy' | 'cut')` now use the
  agent's clipboard, only while the agent's own input reaches that tab (and for 2 s after); a page
  asking at any other time is refused. A tab handed back gets the browser's own functions again.
- `Shift+Insert` and `Control+Insert` were refused as an unsupported key.
- A `browser_upload` that the contract then rejected (a stale ref, say) had already sent its files,
  which stayed in the extension's buffer until the session ended. Arguments are now checked before
  any file is read or sent.

### Changed

- A command whose connection to the browser broke is told why. The server reported every failed
  read as "browser did not reply within 30000 ms (connection reset)" -- also when the browser's
  relay closed the connection a moment after the command went out, or sent something unreadable --
  so a stalled browser could not be told from a broken bridge. Silence keeps that wording; a closed
  connection now says "the browser's relay closed the connection N ms into <command>", and an
  unreadable reply says so.
- When a display-matrix screenshot fails, the suite asks Chrome over its own DevTools whether it
  still answers, so the intermittent Windows 4K-capture stall can be placed: in Chrome, or in the
  path through the extension.
- **Release pages say what each release is.** Every release was titled "Chrome Control MCP v1.x.y"
  and nothing more, so a list of two dozen told nobody which did what, and a rebuild that changed
  one comment looked like the release that added uploads. Every release page, the 23 before this one
  included, is now titled with what the release does, opens with the day it shipped, and ends with a
  Downloads table saying which file is the server for which platform and which is the VS Code
  package. This changelog opens with the same titles and dates for every release, its headings link
  to the release pages, and the README has a What's new section. `test_release_versions` keeps all
  four in step, and the release workflow refuses a changelog date that is not the tagged commit's.
- Two changelog dates were the day the entry was written, not the day the release shipped: 1.5.5
  shipped on 2026-09-23 and 1.7.0 on 2026-09-27.
- The live suites' dedicated browser runs with Developer mode on, as every Chrome that can load this
  extension does. Without it Chrome disabled the extension on its own reload, as an "unsupported
  developer extension", so no self-reload -- the protocol one included -- had ever been testable
  there. A new live suite, `extension_version_e2e`, runs in three cases on all three platforms: the
  same version (nothing said), an older one (told once per connection; reloads itself once, after
  its quiet period, and never loops), and the released 1.8.2 extension against this server.
- Each live suite in CI runs whatever the ones before it did, as long as the browser was installed.
  A failure used to skip every suite after it, and an intermittent Windows display-matrix stall --
  now shown to be Chrome itself stopping, not the bridge -- hid the clipboard and extension-version
  results that way. The job still fails if any suite does.

## [1.8.2] - 2026-10-31

### Fixed

- `browser_release` left an agent's tabs open behind it. Reported from daily use: two tabs an
  agent had opened were still open after it released. Release by `tab_id` -- which every agent
  sharing a server is told to use -- let go of that one tab only, so the popups its clicks had
  opened, and its other tabs, stayed open and held for as long as its server ran (greyed after ten
  idle minutes, never closed). It now releases the agent's tabs: that tab, every tab opened from it
  (a popup records the tab that opened it, across a worker restart too), and, for an agent that
  gave itself a name, every tab under that name. Other agents' tabs are untouched.
- A tab Chrome refused to close -- it refuses while the user is dragging a tab -- was reported as
  closed and left open in an AI group with nothing holding it. The close is now checked and
  retried; a tab still open after that is handed back, listed in `not_closed`, and never reported
  as closed.

## [1.8.1] - 2026-10-31

### Fixed

- `browser_upload` reported a successful upload as `files: []` on pages that read the file and then
  empty their input -- GitHub's uploaders do exactly that. The reply now lists what was delivered,
  read before the page's own handlers run, and says `page_cleared_input: true` when the page reset
  it. Found uploading this repository's social preview through the tool itself.
- An agent named in anything but ASCII lost its name. The server accepts any printable name, but
  the extension kept only ASCII, so `café` was titled `caf` and a name with no ASCII at all put
  that agent's tabs in the session's shared group. Names in any script are kept; control and format
  characters are still dropped, and the length is counted in characters, not UTF-16 units.
- The MCP `instructions` every client receives said held tabs carry a pink frame. Since 1.8.0 the
  frame is in the colour of the tab's group.
- The Semgrep gate had stopped running. The Qt install step switched the analysis job to the newest
  Python, 3.15, under which `semgrep-core` crashes at start-up ("failed to create domain backup
  thread"); reproduced locally, and the same scan under the job's pinned 3.12 is clean. The job now
  keeps its own Python.
- Two JavaScript suites ran only under `npm run test:js`, which CI never calls:
  `test_browser_extension_tabs` (most of 1.8.0's tab handling) and `test_release_versions`. ctest,
  and so CI on all three platforms, now runs both.
- A relay test failed once on the macOS runner with nothing wrong: its beats were 250 ms apart
  against a 400 ms silence budget, so one late wake-up was enough. The budget is now outlasted by
  half again rather than by a quarter, and the assertion that names the server's reason comes
  first, so a real failure says why.

### Changed

- Agents' tab-group colours are handed out pink, cyan, orange, blue, green, yellow, red, then
  purple. Purple used to come second, and beside the first agent's pink it was the hardest pair to
  tell apart.
- The README, the VS Code Marketplace page and the docs are rewritten for 1.8: a new banner and
  social preview, screenshots of three agents from two clients in one window, setup for any MCP
  client, tools grouped by job, and current verification figures. The Marketplace listing gains a
  matching description, keywords and gallery colour.
- Dev-only tooling pins `minimatch` and `glob` past advisories published since 1.7.0.

## [1.8.0] - 2026-10-31

Several agents in one browser, each in its own tabs, and nothing left behind when they are done.
Every item below was reported from daily use; the design record is in
[docs/MULTI_SESSION.md](docs/MULTI_SESSION.md).

### Fixed

- A second editor's server could go hours without reaching the browser. Measured: two servers
  running, one relay. The server held its single pipe instance for a relay that had died with
  Chrome, and only noticed when it next sent a command; every relay in between was refused with
  `ERROR_PIPE_BUSY`. An idle server now checks its connection every 250 ms and listens again as
  soon as the relay is gone. Relays offer only servers that are running.
- A server that starts while another is attached is found in about a second. The attached relay
  reports changes to the set of running servers (`bridge_servers`) from its own directory check,
  which starts no process; it used to wait for a probe on a thirty-second alarm.
- Opening a tab yourself -- Ctrl+T, the new-tab button, a middle-click -- while an AI tab was in
  front pulled the new tab into the AI group and moved the assistant onto it. Chrome names the tab
  you were looking at as the new tab's opener, and the extension took that to mean the assistant
  opened it. A tab is now the assistant's only if it opened it, its own command's page opened it,
  it was given it, or you dragged it into the AI group; Chrome's own grouping of your tab is undone.
- Agents sharing one server retargeted each other. The server kept one current tab and one set of
  element refs, so one agent's `browser_new_tab` or snapshot moved the other's next click. Refs are
  now bound to the tab they came from and never reused, and every tab-scoped tool takes `tab_id`.
- Closing the tab the assistant was driving left the rest of its group unmarked, and the frame
  could vanish after a navigation. Every held tab is now attached and marked, and the frame is
  drawn into each new document as it is created rather than re-drawn after it raced the page.
- When a session ended only the tab it was driving was ungrouped, so tabs Chrome had added to the
  group kept an "AI CONTROL" group with nobody behind it, and tabs the assistant opened stayed open.
- An upload button whose script creates and clicks a file input could not be used: the input is in
  no document, so no ref could name it, and Chrome cancels the file dialog in a tab that is not in
  front (measured on Chrome 153). File pickers a page opens during an agent's command are now
  caught instead of shown, and `browser_upload` with no ref fills them.
- Opening an editor rolled an update back. The VS Code extension installs the build it bundles on
  every editor start, and that install repointed the managed `current` link at itself even when a
  newer version was already current -- leaving Chrome on an extension newer than the server its
  relay now launched. An older build now leaves a newer install in place and says so.
- The control highlight broke on pages that enforce Trusted Types -- YouTube, Gmail, Google Docs,
  Chrome's own error pages. The cursor was built with `innerHTML`, which those pages refuse, so it
  was never drawn, and the exception it threw landed in the page's console, where
  `browser_console` reported it to the agent as the page's own error. It is built node by node now.
- A link that opens a new tab (`target=_blank`) left that tab behind as a stray, in front of the
  user. Such a link opens with no opener Chrome names to an extension, so the tab was never matched
  to the agent whose click opened it, and Chrome switched the user's window to it. The tab is now
  matched through the browser's own record of where it was opened from (and, failing that, the
  page's own request to open it), joins the agent's group, and the tab the user had in front is put
  back in front. Found on the-internet.herokuapp.com; covered by the live suite.
- A page Chrome will not let an extension control -- its own "Privacy error" and other warning
  pages, the browser's pages, another extension's -- answered every command with a bare
  "Cannot attach to this target." The reply now says what the page is and what to do.

### Added

- `browser_release`: the agent saying it is done. Tabs it opened are closed, tabs it borrowed are
  handed back (never closed), and its group and marking are removed. `tab_id` releases one tab;
  `keep_open` hands opened tabs over instead of closing them. The tab you are looking at and the
  browser's last tab are never closed.
- Cleanup without being asked: when a server exits its tabs are released the same way; after ten
  minutes without a command a session is stood down (debugger detached, which removes Chrome's
  debugging bar, marking removed, group greyed and titled "idle") and its next command resumes it.
  A relay that drops and comes back resumes its tabs instead.
- `tab_id` on every tab-scoped tool, `tab_id` in `browser_new_tab`, `browser_select_tab` and
  `browser_close_tab` replies, and `your_tabs` in `browser_tabs`.
- `agent` on `browser_new_tab` and `browser_select_tab`: each agent's tabs get their own group,
  titled for it, in a colour no other group has; the frame and badge on the page use the same
  colour and name.
- `browser_upload` delivers files by drag and drop to a drop zone with no input, and answers a
  page's `showOpenFilePicker`. Folder pickers are not supported yet.
- MCP `instructions` telling any client how to share the browser: its own tab, `tab_id`, refs bound
  to tabs, uploads without a dialog, and `browser_release` when done.
- `tests/e2e/multi_agent_e2e.mjs`: two servers and two agents in one live browser, run in CI.

### Changed

- Bridge protocol 2. The extension and the server must be the same release; a mismatch says which
  side to update. A Chrome still running an older copy of the extension reloads it once by itself.
- `browser_new_tab` with no `url` opens `about:blank` rather than the new-tab page, which the
  debugger cannot attach to.
- The extension requests two new permissions: `scripting`, used only to take the frame off a page
  whose debugger attachment has already ended, and `webNavigation`, used only to learn which tab a
  new tab was opened from.
- With a relay attached, the extension's background probe for new servers runs every five minutes
  instead of every thirty seconds, and a server that refuses it is set aside on a doubling interval
  -- fewer processes started than before, not more.
- One server still carries one command at a time: two agents sharing a server are isolated, not
  concurrent. Separate servers run in parallel.

## [1.7.0] - 2026-09-27

The three things 1.6.1 shipped without fixing, and the reason each one had survived: none of them
had a test that could fail.

### Fixed

- `browser_scroll` aimed at a ref inside a nested scroll container reported `scrolled 0` while the
  element visibly moved. The two reads either side of the wheel matched scrollers by a name that
  counted ancestors up from whatever element the point landed on -- a property of the CONTENT, not
  of the container. Scrolling the content out from under the point renamed the very scroller that
  had moved, so nothing matched and the distance came back as zero; the in-page rest-detector
  compared the same list and saw a change that was only the renaming. Scrollers are named by their
  path from the document root now. The live fixture's scroll region gained rows of differing depth
  so the rename actually happens there, and the suite checks the reported distance against the
  measured movement of an element inside it.
- An element the page wires up itself -- a div with a click handler, a card with `cursor: pointer`
  -- earned no ref. To the accessibility tree it is `generic` with no name, which the capture
  dropped, so the model was shown scenery where the page had a button and the only way to reach it
  was `browser_click_at` with a pixel read off a screenshot. The capture now reads three signals
  out of the DOMSnapshot it already takes: Chrome's own `isClickable` (which covers an inline
  `onclick` and an `addEventListener` wiring alike -- measured against a real Chrome, not assumed),
  the page's own pointer-handler attributes, and the computed cursor. `cursor` is inherited, so a
  card only counts when its parent does not: promoting on the computed value alone turned one
  clickable card into a ref for every part of it. The outline says which signal earned the ref --
  `(clickable)`, `(hoverable)`, `(pointer)`.
- `browser did not reply within 30000 ms (connection reset)` was a silence budget being spent as a
  work budget. Handlers are allowed far longer than 30 s by design (`browser_download` polls to
  120 s), so a slow page, a big download or a loaded machine surfaced as a transport failure and a
  reset connection for work that was proceeding normally. The extension now reports progress every
  5 s while a command runs; the relay forwards those beats without mistaking one for the reply, and
  each restarts the server's deadline. Silence still fails in 30 s. A command that beats but never
  finishes is abandoned at 180 s with a refusal that names it and says it ran too long, rather than
  blaming the connection. The beat also keeps the MV3 service worker alive while it works, which is
  the other half of why long commands died.

- A reply too big to cross the pipe inside one budget failed as a timeout while it was arriving
  perfectly well. The read loop handed every chunk the same shrinking deadline, so the budget
  bounded the whole TRANSFER rather than a gap in it -- and the progress beats cannot help there,
  because once the extension starts posting the reply there are no more beats to send. Found by a
  CI run that lost a 5120x2880 screenshot to
  `browser did not reply within 30000 ms (connection reset)`, which is the exact message this
  release exists to stop printing for work that is going fine. A chunk that moved bytes now
  restarts the budget, bounded by the ceiling on the whole exchange.
- `browser_wait_for` silently clamped `timeout_ms` to 25 s. That cap was there to dodge the very
  budget above -- its comment said so -- and a caller asking for 60 s got 25 and was told nothing.
  The budget restarts on a beat now, so the cap is the same 120 s ceiling `browser_download`
  already uses, and the description states it.
- `browser_scroll` reported `settled` for a wheel that had not been acted on yet. "Nothing moved"
  was treated as "an edge already reached" -- true at an edge, wrong when the scroll simply has not
  begun, which on a heavily zoomed page is the common case: at 25% zoom a request of 200 is 800 CSS
  px of animated travel. The reply then said `scrolled 0, settled true` and the page went on moving,
  so the next call read a position it had already left and the scroll after that over-reported by
  the difference. Reported twice by CI, on two platforms and two configurations. `room` already
  distinguished the two cases and was already in the reply: nothing moved with room left now waits
  to find out, and nothing moved with no room is still answered at once.
- The in-page rest detector reported a scroll as settled when the serialized offsets merely looked
  different. The chain under the point changes composition as content moves, so a scroller entering
  or leaving it read as movement -- while `scrollDistance`, which matches only the names present in
  both reads, correctly reported 0. So `browser_scroll` could answer "settled, scrolled 0" and the
  page would go on moving after the reply, leaving the next call to read a stale position. Both now
  measure by one rule.
- The extension asked for a bridge that was not there every couple of seconds, for as long as the
  browser was open. Every attempt starts a process -- `connectNative` makes Chrome launch the native
  host, which looks for a published server, finds none, says so and exits -- and the 2 s retry was
  re-armed by its own disconnect, with one further attempt on every `tabs.onUpdated` and
  `tabs.onActivated`. So a machine with the extension installed and no editor running spawned host
  processes continuously, faster while its owner was browsing. Reported from a machine where it was
  disruptive enough to interfere with unrelated work, and the only way out was to disable the
  extension. The interval now doubles while nothing answers, from 2 s to a 2-minute ceiling, and
  resets the moment a bridge does answer -- so a server that is running is still found within two
  seconds. The waiting applies to the tab events and the alarm as well, which were the paths that
  made the old interval moot.

### Added

- `tools/backoff_probe.mjs`, which measures the reconnect cadence in a real browser rather than
  against mocked timers: it loads the extension with no server to find and counts the attempts. On
  a 75-second watch it records 6, where the retry it replaced would have made at least 37.
- A pause switch on the toolbar button, because backing off is not the same as being able to stop.
  Clicking it while the bridge is connected pauses it: the open ports are closed, the browser is
  released, and nothing reaches for it again until it is resumed. Clicking while paused resumes and
  connects at once; clicking while it is merely not connected retries immediately rather than
  waiting out the interval. The badge reads `off` while paused and nothing at all otherwise, and the
  state survives a browser restart -- somebody who turned it off because it was in their way must
  not find it back on tomorrow. This needs the `storage` permission, which is new.
- `browser_extension_uninstall` has live coverage for the first time, driven through the built
  server against a real registration. Nothing had ever run it: the live suite cannot remove the
  registration it is using, and the unit tests stop at the installer class. What made it
  untestable on Windows was the registration being one fixed key per user -- POSIX has had
  `CHROME_CONTROL_MCP_NATIVE_HOST_DIR` from the beginning and Windows had no equivalent, so the
  only key to test against was the user's own. `CHROME_CONTROL_MCP_NATIVE_HOST_KEY` and
  `CHROME_CONTROL_MCP_DATA_DIR` are that missing half. Chrome still reads only the fixed key.

### Changed

- `browser_extension_uninstall` says when there was nothing to remove. Removing a registration that
  was never there succeeds at the system-call level on both platforms -- a missing key and a
  missing file are not errors -- and the reply said "Browser extension bridge unregistered" for a
  machine it had not changed. It now answers "Nothing to unregister", and the summary for a real
  removal is unchanged.

## [1.6.1] - 2026-09-25

Everything a fresh-install run on a clean Windows 11 VM turned up: 50 of the 51 tools driven
against live sites, each checked by its effect rather than its reply.

### Fixed

- `browser_network` dropped redirects. A redirect re-fires `requestWillBeSent` under the same
  request id, and the pending entry was overwritten without being logged -- so a form POST that
  302s appeared only as the GET that followed, the opposite of what the tool is for. Both hops are
  logged now, the first with its status and a `redirected_to`.
- `browser_select` could not match a label copied out of the snapshot. Pages write `&nbsp;` for
  alignment, which puts U+00A0 in `option.text` while the snapshot shows an ordinary space; `===`
  made those different strings. Both the single and multi paths compare with whitespace collapsed.
- `browser_permission` passed `ask` to Chrome for `javascript`, `images` and `popups`, which the
  API rejects -- those are on-or-off. The error named neither the tool, the permission, nor what
  would have worked. It is checked per type now, and says all three. Chrome's extension API cannot
  return one site to the browser default; the refusal says so rather than implying it can.
- `browser_media` could not reach a `<video>` that draws its own controls: not focusable, no
  accessibility value, so no ref. `video` and `audio` are interactable roles now.
- `browser_hover` could not reach an element with no ref -- a link with no `href`, a div with only
  an `onmouseenter` handler. It takes `x`/`y` like `browser_click_at`, refused unless the
  screenshot they came from still matches the live render, and refuses both at once.
- The recording timeline's field is `cmd`, not the `name` the description claimed.
- `browser_back` can fail after a `browser_navigate` nobody clicked on, because Chrome creates no
  history entry without user interaction. The description says so instead of leaving it looking
  like a fault.
- `browser_extension_install` told every caller to load the extension by hand even when it was
  already loaded and connected.
- A live-suite failure reported `SyntaxError: Unexpected token 'b'` when a tool answered with
  prose instead of JSON. It now reports what the tool actually said.
- The live suites' attach budget was 90 s, which two Windows configurations exceeded under the
  matrix's two-at-a-time browser startup and both passed on a re-run. A deadline sitting on the
  edge manufactures failures rather than finding them; it is 180 s, and the extra is spent only
  when an attach is actually slow.

## [1.6.0] - 2026-09-24

### Added

- `browser_console`: the page's own console output, its uncaught exceptions and unhandled
  rejections, and what the browser said about the page (a blocked mixed-content load, a CSP
  violation, a subresource that failed) -- that last group never reaches the page's console API.
  An agent that clicked a button and saw nothing happen had no way to learn that the page threw.
- `browser_network`: the requests the page made -- method, URL, resource type, status, MIME type,
  and the milliseconds until the response arrived. A request that never got a response carries the
  browser's error text instead of a status. The Network domain was already enabled for
  `wait_for network_idle`; none of it had ever been surfaced.
- Both are bounded rings of bounded entries, separate `omitted` (what the reply left out) from
  `dropped` (what the buffer discarded), and are in the read-only profile: neither can change what
  the page does or what the user sees.
- The live browser suites run on Windows. They ran on macOS alone, and Windows is where the
  versioned install layout lives -- the junction identity fault shipped there in 1.4.0 and again
  in 1.5.0 with green unit tests throughout, because nothing drove a live browser there.
- Live coverage for `browser_record_start` / `browser_record_stop`, which shipped in 1.5.0 with
  none. Nothing in the suite's `NOT_EXERCISED_HERE` now reads "not written yet".

### Fixed

- The network log filled with the `data:` icons the media element's controls load, crowding out
  every request the page actually made. Inline content is counted for `network_idle` and left out
  of the log.
- A request was logged when its body finished loading, which lost the document's own request every
  time -- that request completes the navigation which drops anything still awaiting a response --
  and never logged a `fetch()` whose body nobody reads. Entries are written when the response
  arrives; `ms` is what the server took rather than what the body cost to stream.
- The Windows live job configured with `-G Ninja` and no MSVC environment, so CMake took MinGW
  from the runner's PATH and the build failed on warnings MSVC does not raise.

### Changed

- The control cursor is 24px rather than 32px. At that size its SVG renders at scale 1, so the
  arrow's tip lands on exact integers rather than the rounding 32px needed.
- No JavaScript evaluation tool, written down in `docs/TOOLS.md` and `docs/SECURITY.md` as a
  decision rather than an omission: an eval would bypass the isolated-world storage checks, the
  dialog policy, the freshness gating on ref and coordinate actions and the refusal of
  `javascript:` URLs, and could delete the control overlay. There is no read-only
  `Runtime.evaluate`, so a "read-only eval" would be a promise the code could not keep.

## [1.5.5] - 2026-09-23

### Fixed

- A drag that failed part-way could stop the session answering. Every step's commands are sent
  before any is awaited (awaiting each in turn costs 8.9 s in a background tab), so a command that
  rejected while an earlier step was still being awaited had no handler attached yet -- and V8
  raises `unhandledrejection` for that, which a service worker runtime may tear the worker down
  over. The bridge then reported `browser did not reply within 30000 ms (connection reset)`,
  naming the transport for a fault in the handler. Each in-flight command is now marked handled as
  it is created, and a real failure still stops the drag where it stopped.
- A drag re-sent the whole cursor-overlay script on every step -- three element lookups, two
  `cssText` assignments and an `innerHTML` that reparses an SVG, up to 60 times, to move a cursor
  by two numbers. A position-only nudge now moves a cursor that is already there, with the full
  build kept as the fallback.
- Both `package-lock.json` files said 1.3.1 while the project shipped 1.4.0 through 1.5.4. `npm
ci` validates dependencies against the lock, not the root version, so nothing had ever noticed.

### Added

- `tests/test_release_versions.mjs`: every file that states a version must state the same one
  (CMake, both `package.json`s, both lockfiles, the extension manifest, the installer header), and
  the version being shipped must have a changelog entry and a release note. The release checklist
  was a person remembering six files; it is now run by the gate.

## [1.5.4] - 2026-09-23

### Fixed

- A `[ref]` named a position in the snapshot rather than a node. Refs were numbered by document
  order and renumbered on every snapshot, so an element that gained a ref-worthy sibling above it
  answered to a different ref the next time the page was captured -- and every ref a model still
  held went on resolving, silently, to the element beside the one it named. `browser_snapshot`
  advertises "a stable [ref]"; it now is one. The previous index is carried forward by
  `backendNodeId`, so a node keeps the ref it was issued and only a new node takes a new number.
  This reached `browser_click`, `browser_type`, `browser_drag` and `browser_scroll` alike: an
  action could land on the wrong element and report success.
- An action could be aimed at where an element used to be. Bringing an element into view moves the
  page, and that move is not always finished when the command that asked for it returns, so the
  box could be read while the page was still settling. The page is now allowed to come to rest
  first. Shared by click, hover, drag and reveal.
- A scroll by `[ref]` now verifies that its point still lands on that element, re-reads the box
  once if it has slipped, and is refused -- naming what it hit -- rather than wheeling a stranger
  and reporting the element that was asked for. The hit test climbs shadow boundaries, which
  `elementFromPoint` and `Node.contains` do not.

### Added

- `browser_scroll` reports `point`, `hit` and `room` alongside `scrolled`. `scrolled` 0 with
  `room` 0 is an edge already reached; `scrolled` 0 with room left means the wheel never reached
  the scroller, which is a fault rather than an answer.
- `tools/scroll_probe.mjs`, a pure-CDP diagnostic that needs no MCP server, extension or build, so
  it can answer in about two minutes wherever a platform disagrees about input.

## [1.5.3] - 2026-09-23

### Fixed

- `browser_record_start` told assistants that "Chrome shows its own recording indicator while this
  runs". It does not, and never did on the path that shipped: the note survived from the
  `tabCapture` design that was ruled out before any code was written. Frames come from the debugger
  the session already holds, so there is no separate recording indicator -- what Chrome shows is the
  debugging banner that is up for the whole session, recording or not. `docs/SECURITY.md` had this
  right; the tool description a model reads did not.

### Changed

- README: the claim that a session "never takes your OS focus" is now what the code actually
  promises -- it never asks for focus, and `browser_window new` reports `took_os_focus` when a
  compositor focuses the new window regardless, which `docs/VERIFICATION.md` has recorded on
  Hyprland since 2026-09-18. Recording and multi-session gained the tool names and behaviour the
  capability table only alluded to, and the two screenshots were retaken -- concurrently, by two
  servers, which is what makes them evidence of multi-session rather than two separate captures.

## [1.5.2] - 2026-09-23

Three faults that only a real browser could find. 1.5.1 fixed the identity
check that stopped the bridge attaching; with it attaching, the first things it
tried were broken.

### Fixed

- **`browser_navigate` did nothing but report that your URL was not http(s).**
  `dispatchCommand` passes the session it is acting for as every handler's first
  argument, and `handleNavigate` was still declared `(tabId, args)`. It read
  `args.url` off a tab id, found `undefined`, and refused a perfectly good URL.
  Broken since 1.5.0, when the session was threaded through the worker.

  ESLint could not see it. `no-undef` made that refactor verifiable by failing
  on any function that USED a binding it no longer had, and `handleNavigate`
  never mentions `session` -- a missing parameter is silent in JavaScript. All
  41 handlers that the command table names directly were audited the same way;
  `navigate` was the only one. A test now compares every entry's declared arity
  against what the dispatcher passes it.

- **Recording never worked.** `browser_record_start` failed on its first real
  start with "canvas.captureStream is not a function": the offscreen document
  built an `OffscreenCanvas`, and `captureStream()` exists on
  `HTMLCanvasElement` only. Having a DOM is the entire reason that document
  exists, so it now creates a canvas element.

  `browser/extension/offscreen.js` was the one shipped file no test loaded --
  the recording suite stubs the document out and tests the worker's side of the
  conversation. It has a suite of its own now, whose harness gives the context
  an `OffscreenCanvas` with no `captureStream`, exactly as Chrome does.

- **A second session could neither list tabs nor open one of its own while the
  first held the tab in front.** `sessionWindow()` answers which window a
  session is working in, and every caller of it -- listing tabs, resolving an
  index, opening a tab -- wants only the id. It got one by calling
  `activeTab()`, which ADOPTS the user's active tab as the session's and
  refuses when another session already holds it. So a second editor was told
  "that tab is being driven by another Chrome Control MCP session", and advised
  to open a new tab, which failed the same way. Asking which window now reads
  the window and takes no tab from anyone.

  This is the case multi-session exists for, and it worked only while the first
  session happened not to hold the tab in front.

- **An orphaned relay left the bridge unreachable until it was killed by hand.**
  Reloading the extension closes the relay's port, but the relay spends nearly
  all its life blocked reading the pipe, where that is invisible. It stayed
  alive holding its end of a pipe created with `nMaxInstances = 1`, so every
  relay Chrome started afterwards was refused with `ERROR_PIPE_BUSY`.

  The relay now watches its own standard input and ends the process when Chrome
  lets go. The check peeks and never consumes, because the pump reads the same
  descriptor on another thread; only a definite hangup counts, so a relay run
  from a console is not killed by a check that cannot interpret its stdin.

### Changed

- `--install` reports whether it copied anything. It is a no-op when the version
  is already installed and already current -- which is right, because the VS
  Code extension calls it on every activation -- but it answered `ok` either
  way, so a rebuilt tree of the same version looked installed when nothing had
  moved.

## [1.5.1] - 2026-09-23

### Fixed

- **The bridge could not attach on a Windows managed install.** Every relay refused every server
  with "The bridge is served by ...\versions\1.5.0\chrome_control_mcp.exe, but this relay is
  ...\current\chrome_control_mcp.exe", and no browser tool worked.

  Both processes were the same file. `current` is a directory junction onto `versions/<version>`,
  and the two halves of the identity check asked different questions: a process asked about ITSELF
  with `GetModuleFileNameW`, which reports the path it was launched through, and about its PEER
  with `QueryFullProcessImageNameW`, which reports what that path resolves to. Under a junction
  those are two names for one file, so each side called the other a foreign image and closed the
  connection.

  The POSIX half already canonicalized both sides, with a comment naming `current/` as the reason.
  The Windows half never got that fix, and the copies of it in the pipe server and the relay had no
  way to disagree visibly -- so both are now one module, `windows_process_identity`, which asks
  about itself and about a peer through the same call and canonicalizes the answer.

  The same comparison decides whether another server's rendezvous record is live, so the fault also
  made every peer's record look abandoned: servers swept each other's records and republished their
  own, and the multi-session support released in 1.5.0 quietly worked against itself.

  Latent since the versioned install layout landed; it became reachable when 1.5.0's self-update
  first put both the MCP command path and the native-host registration behind `current`.

### Changed

- `docs/TOOLS.md` counted 43 live browser tools out of 49; the 49 is right and the breakdown was
  not -- it is 41 browser tools plus the 2 recording tools added in 1.5.0. README now lists
  multi-session and recording among the capabilities, states that a new build needs the MCP server
  restarted and the extension reloaded before it takes effect, and no longer implies the two
  `browser_record_*` tools are part of the 44/44 live-Chrome figure.

## [1.5.0] - 2026-09-23

### Added

- **More than one agent can drive the browser at once.** Two editors on two projects each got an
  MCP server, but only one of them got the browser: the second stood down and served its native
  tools with browser control off. Now each server gets a session of its own.

  The extension holds one native port per server and one session per port, and the sessions are
  kept apart by a lease: a tab one session is driving is refused to another, by name, so "busy"
  reads differently from "gone". Tabs held elsewhere are marked in `browser_tabs` rather than
  hidden -- the operator sees the whole window either way, and a listing that gave no reason for
  the refusal would read as a bug.

  Chrome enforces one debugger client per tab, which covers the DevTools half; the lease is what
  covers `chrome.tabs`, `chrome.windows`, cookies and downloads, where Chrome would happily let two
  sessions collide.

- **`browser_record_start` and `browser_record_stop` record a tab to a `.webm`.** Video only; no
  audio. Stop returns the saved path, never the bytes -- the bridge is one command, one reply, with
  hard caps on the reply, so a recording could not fit through it.

  Beside the video it writes `<name>.timeline.json`: every command that ran while recording, with
  its id, its name, its offset in milliseconds, and the DOM generation at that moment. That is what
  lets the frames be read against what drove them.

  Frames come from the DevTools protocol (`Page.startScreencast`), not `chrome.tabCapture`. Chrome
  requires the `activeTab` grant for tab capture, and that grant comes only from a user invoking the
  extension on that specific tab, so an agent-driven start could not obtain one. The only permission
  recording adds is `offscreen`, for a hidden page to run the encoder in -- `MediaRecorder` needs a
  DOM and the service worker has none. `debugger` was already held and is strictly more powerful.

  Two refusals rather than silent substitutions: a second start for a session is refused instead of
  replacing the first, and changing tabs is refused while recording instead of ending it. A session
  that ends mid-recording discards the encoder and the partial bytes rather than writing a truncated
  file that would read as a finished one.

### Changed

- Rendezvous records are named for the process that published them
  (`browser_bridge-<pid>.json`), so several servers can advertise at once. Records left by servers
  that have exited are swept when a server starts, which a single shared record never needed because
  it was simply overwritten.

- The relay is told which server to attach to instead of computing one path. It offers the published
  servers to the extension and connects to the one it names; a server the extension asked for that is
  no longer published yields no connection rather than a substitute.

- The full profile advertises 49 tools; the read-only profile still advertises 12. Recording is
  absent from read-only.

- The bridge's Windows and POSIX halves no longer keep byte-identical copies of the same code. The
  relay's stdio, frame decode, handshake, and pump are the same everywhere and now live in one
  translation unit, leaving only connecting and watching an endpoint per platform. The pipe server's
  constructors, rendezvous publishing, and state accessors likewise. Peer credentials and process
  images -- three copies between the Linux and macOS halves of two units -- are one unit. Four
  copies of `setError` are one definition, and the frame header size is defined beside the codec
  that reads it rather than once per reader.

- `BrowserBridgePipeServer::Options::protocol` defaults to `kBrowserBridgeProtocol` instead of a
  literal `1` beside a comment claiming the two match, which is how a bumped protocol ends up
  announced on one side only.

### Fixed

- A browser-initiated detach now releases what a deliberate one does. `detachAll` cleared thirteen
  things and the `onDetach` listener cleared ten; the three it forgot were the three with no symptom
  at the moment they went wrong -- a polling handler kept driving a tab nothing was attached to, a
  User-Agent captured from a page the session no longer drove could be restored over the next one,
  and a half-delivered upload survived into the next session.

- **Two installs running at once can no longer corrupt each other.** Every step that changes what is
  installed read the tree and then acted on what it read, with nothing holding the two together. Two
  updaters would have shared one staging directory name and overwritten each other's partial
  download -- so the checksum that proved the first could have been checked against the second --
  and one could have deleted the version directory the other was about to link. An exclusive,
  cross-process lock on the install root now spans each whole check-and-change. It is an open handle
  on `<root>/.install.lock`, so the operating system releases it if the holder crashes and there is
  no stale lock to clear by hand.

  `pointCurrentAtVersion`, `pruneInstalledVersions`, and `installStagedRelease` require that lock and
  refuse to run without it, which is checked rather than assumed: a lock released early fails loudly
  instead of quietly reopening the race. A second install does not wait out the first's download; it
  reports that one is in progress.

### Removed

- The native-messaging handshake unit (`native_host.cpp`). It answered a `ping` with a `pong` and
  carried a comment promising later message types. It was compiled only into its own test, was
  absent from the shipping binary, and nothing on either side of the bridge ever sent a `ping`. The
  real framing and relay behaviour live in the bridge relay, which is tested where it runs.

- The `ancestorChainContainsImageForTesting` wrapper. It existed only because the function it called
  was file-local; that function is now declared where its callers can reach it, and the tests call
  it directly.

## [1.4.0] - 2026-09-22

### Added

- **Chrome Control MCP is a VS Code extension.** It publishes to the marketplace as four
  platform-specific packages, each carrying the build for that platform, so installing it needs no
  download afterwards and no path to configure. On activation it installs the server into the
  managed layout and registers it with the editor through the MCP server provider API. Two commands
  cover the rest: one repairs the install and its native-host registration, the other copies and
  opens the folder Chrome has to be pointed at.

  Marketplace updates and the server updating itself land in the same managed install, so they do
  not fight: whichever version is newer is the one that runs.

- `--install` puts a copy of this program into the managed layout, registers the native host, and
  prints the command path and the Chrome extension folder as one line of JSON. It is how an
  unpacked release archive becomes an install without first configuring an MCP client, and running
  it on a copy that is already installed repairs a registration another copy overwrote. `--version`
  prints the build.

- **This server can update itself, and the update no longer fights the operating system.** The
  files it would have to replace are the ones it is executing, and Windows does not allow that, so
  updating meant closing the client, replacing files by hand, and repairing whatever the new path
  broke. Three tools replace that:
  - `browser_update_status` answers where this build is installed, which versions are present, and
    what the stable link points at. No network.
  - `browser_update_check` asks GitHub which release is newest.
  - `browser_update_apply` installs it.

  Nothing locked is ever written. Each version is installed into `<root>/versions/<version>` and a
  `current` link -- a directory junction on Windows, a symbolic link on Linux and macOS -- is
  repointed at it. Repointing that link is proven to work while a server launched through it keeps
  serving, and that server exits cleanly afterwards; the new build takes effect the next time the
  client starts one.

- **An update no longer invalidates the three things that point at this program.** The MCP client's
  command, Chrome's unpacked-extension folder, and the native-messaging registration now all name a
  path under `current`, so a new version changes none of them. Previously each of those named a
  version-stamped directory, and every upgrade silently broke all three at once -- including the one
  that costs a trip through `chrome://extensions`.

- A copy running from a build tree or an unpacked download is moved into the managed layout by the
  first `browser_update_apply`, which then installs the newest release on top of it. That move is
  the only time the client's command path changes.

- Install root is `%LOCALAPPDATA%\Programs\ChromeControlMCP` on Windows, and under the per-user
  data directory on Linux and macOS. `CHROME_CONTROL_MCP_INSTALL_ROOT` overrides it. Nothing needs
  administrator rights: a junction is used rather than a symbolic link precisely because Windows
  asks for elevation or Developer Mode for the latter.

- Downloads are verified against the SHA-256 published beside them in the same release, and a
  mismatch is discarded rather than installed. That is transport integrity, not a signature --
  archive and checksum come from one origin -- and this project still ships no signing key.

### Fixed

- `browser_update_*` would have been routed to the browser bridge, because everything named
  `browser_*` was. A question about this program's own install would have answered "the extension
  is not attached", which is exactly the state someone is in when they reach for it.

### Changed

- Releases now publish a `.vsix` per platform beside the archives, and the checksums file covers
  them too.
- Release archives now carry the Qt Network runtime and the platform's Qt TLS backend, which the
  update path needs to reach the release host. The SPDX inventory is unchanged: both come from the
  qtbase source already recorded.
- The version number has one home. The server, the updater, and the packaged archive all read the
  CMake project version instead of keeping separate copies that can drift -- a stale copy in an
  updater being the one place that silently does the wrong thing.

## [1.3.1] - 2026-09-22

### Fixed

- A bridge refused because Chrome starts a DIFFERENT copy of this program now says so. Two copies
  are easy to end up with -- a build directory beside an installed one -- and Chrome starts
  whichever executable its native-messaging registration names. When that is not the copy serving
  MCP, the relay refuses the bridge, correctly, and every browser tool answered "the extension is
  not attached": true, and impossible to act on. The refusal now names the registered executable,
  names the one serving, explains that Chrome starts the registered one, and says to call
  `browser_extension_install` on the server that is running.
- The relay's own message said "not the Chrome Control MCP binary" about a process that often WAS
  that binary, just another copy of it, which sends the reader hunting for an impostor. It now
  names both images, or, when the serving process cannot be read at all, says that instead of
  claiming a mismatch it did not observe.

## [1.3.0] - 2026-09-22

### Changed

- `browser_upload` works on pages that hide their file input, which is nearly all of them. The
  real `<input type="file">` is set to display:none and a styled button, label, or menu item is
  put in front of it; a hidden element has no box and no accessibility node, so it had no ref, and
  the tool that exists to give it a file could not be aimed at it. Two halves fix that, and either
  one is enough on its own:
  - A ref may now name **the control a person would click**. The page-side search runs outward
    from it: the element itself, the input a label points at, one inside it, the input of an
    enclosing label, then the single file input of the nearest ancestor that has exactly one. A
    scope holding several is reported as ambiguous rather than guessed at, so a file is never
    attached to an input the caller did not name.
  - **The snapshot names file inputs whether or not the page shows them**, collected from the DOM
    after the accessibility pass and listed as `filechooser "name" [ref=eN] (hidden)`. They are
    kept for naming only -- they carry no box, so no coordinate path can act on one -- and the
    scan is capped like the media scan, reporting truncation rather than hiding it.

  Proved against the shape the web actually uses: the E2E fixture now hides an input behind a
  button, and the suite uploads through the button and by naming the input directly, each time
  asserting what the PAGE read back rather than what the tool reported.

## [1.2.2] - 2026-09-22

### Fixed

- The roots test in `browser_uploads.cpp` searched with a raw loop, which `cppcheck` reads as a
  `std::any_of` waiting to happen, and which failed the analysis gate on the 1.2.1 commit. It now
  says what it does: whether any configured root contains this path. No behaviour changes; 1.2.0,
  1.2.1 and 1.2.2 are the same program.

## [1.2.1] - 2026-09-22

### Fixed

- The loop that reads `browser_upload`'s paths bound a `QJsonValueConstRef` to a
  `const QJsonValue &`, converting through a temporary on every element and failing the
  `clang-tidy` gate on the 1.2.0 commit. No behaviour changes; 1.2.0 and 1.2.1 are the same
  program.

## [1.2.0] - 2026-09-22

### Added

- `browser_upload` attaches local files to a page's file input, which is the last thing a person
  still had to do by hand in a browser an assistant was otherwise driving. The page receives real
  `File` objects and runs its own `input`/`change` handlers, so a site that reads `files[0]` or
  submits the form sees exactly what the user's own picker would have given it.

  It was left out before on the grounds that it could not be done: CDP's `DOM.setFileInputFiles`
  answers "Not allowed" to an extension's debugger session. It can be done, just not that way. The
  bytes are delivered to the page and a function running IN the page builds the `File` and assigns
  it through a `DataTransfer`, which is ordinary web platform behaviour needing no privileged API.
  Files cross the bridge in pieces because Chrome carries at most 1 MiB in one message from a
  native host; the extension holds them only until the upload is applied and drops them whenever
  the session ends.

  This is the one tool that reads the user's disk. It is absent from the read-only profile, refuses
  a relative path or a path outside `CHROME_CONTROL_MCP_UPLOAD_ROOTS` when that is set, bounds a
  file at 16 MiB and a call at 8 files, and sends no path to the extension or the page --
  canonicalising first, so a symlink or a `..` cannot point inside a root and read outside it.

## [1.1.2] - 2026-09-22

### Fixed

- The comment wrapping in `browser_extension_installer.cpp` that failed the `clang-format` gate
  on the 1.1.1 commit. No behaviour changes; 1.1.1 and 1.1.2 are the same program.

## [1.1.1] - 2026-09-22

### Fixed

- `browser_screenshot` no longer hangs, and no longer takes the session down with it, when the
  tab it captures is not the one Chrome is drawing. Chrome answers `Page.captureScreenshot` only
  once the tab produces a compositor frame, and a background tab -- which is where this session
  works by design -- produces none: the capture never returned, the app waited out its whole
  transport deadline, and the reset that followed detached the extension and ended the session
  over one screenshot. A capture of a tab that is not on screen now runs with a one-pixel
  screencast that makes Chrome composite it, and every capture path is bounded well inside the
  transport deadline, so a screenshot that truly cannot be taken is one failed call on a live
  bridge. Measured on the E2E fixture in a background tab: no reply in 30 s and a dead bridge
  before, 1.3 to 1.8 s and byte-identical output after.

### Changed

- The live suites' dedicated browser runs on Windows. It refused to, because Windows keeps
  native-messaging registrations in the registry rather than per profile, and a profile-local
  install was assumed to be the only way to leave the user's own Chrome alone. It is not: the
  registration already names the executable under test, and `CHROME_CONTROL_MCP_RUNTIME_DIR` is
  what keeps each browser to its own server. The run now asserts that the user's registration
  names the executable under test and proceeds, so `display_matrix_e2e.mjs` -- every pointer tool
  across display scales, window sizes, zoom levels, and pinches -- covers Windows too.
- `browser_extension_install` says plainly, in its description and in its reply, that loading the
  unpacked extension is a one-time manual step that cannot be automated, and why. README and
  `docs/TOOLS.md` say the same. An assistant reading only the tool's own text now has what it
  needs to hand the step to the user instead of looking for a workaround that does not exist.

## [1.1.0] - 2026-09-21

### Changed

- Control stays inside the browser. Session pins its own tab instead of re-resolving "active tab
  of last focused window" on every command, so a user switching Chrome tabs or windows mid-session
  no longer redirects the assistant's next click, keystroke, or snapshot onto the user's page. A
  foreground tab opened by the session's own page is followed. `browser_tabs`, tab indices, and
  `browser_new_tab` resolve in session's window.
- The session never changes which tab the user is looking at. `browser_new_tab` opens in the
  background and `browser_select_tab` retargets the session without activating the tab, so the
  assistant works in its own tab while the user keeps reading theirs. A closed session tab is not
  replaced by a neighbour -- every neighbour is a tab the user may be using -- so the session says
  it has no tab until given one.
- The tab under control is marked in the tab strip: a pink `AI CONTROL` tab group, the same pink as
  the frame and badge drawn on the page, so the user can see which tab the assistant is working in
  without opening it. It is never collapsed, it follows the session, and a tab the user already
  grouped is left in their group.
- `browser_scroll` replies once the scroll has come to rest, with `scrolled`: how far the content
  actually moved (0 at an edge). A wheel scroll is animated, and the page was still moving when
  the reply arrived, so a screenshot taken on it could catch the page mid-flight.
- Control never takes OS focus. `browser_select_tab` no longer raises its window, `browser_window`
  `new` opens with `focused: false`, and `focus` retargets session without raising window. CDP
  focus emulation keeps focus-gated pages working while Chrome is in background. When a compositor
  focuses a new window anyway (Hyprland), reply reports `took_os_focus: true`.

### Fixed

- `browser_drag`'s `from_x`/`from_y`/`to_x`/`to_y` are screenshot pixels, converted exactly as
  `browser_click_at` converts them and bound to the same screenshot. They were dispatched as CSS
  pixels while the only place a model reads coordinates from is a screenshot, so a drag missed its
  target by the display scale, zoom, and pinch on every display but an unzoomed 100% one.
- Coordinates under a trackpad pinch. A pinch moves every pixel on screen without changing the
  scroll offset, zoom, or viewport size a screenshot was bound to, so a coordinate click after one
  landed at the unpinched position; `browser_box`'s `screenshot_center` ignored the pinch; and the
  occlusion hit test read the visual viewport's coordinates as the layout viewport's, refusing
  clicks on elements nothing covered. The render fingerprint now carries the pinch's scale and
  offset, and every conversion goes through it.
- Full-page screenshots at any browser zoom but 100%. Chrome reads the capture clip in DIPs, not
  CSS pixels: the capture came out twice the document at 50% zoom, cut the document short at 110%
  and above, and failed outright on a small window at 25%. It also cut the last device-pixel row
  off a document whose height is fractional, because Chrome's `cssContentSize` truncates.
- A full-page screenshot of a pinch-zoomed page is refused instead of resetting the user's pinch:
  capturing beyond the viewport returns the page at 1x with the pinch's offset folded into the
  scroll, and nothing can put it back.
- `browser_click` by ref no longer refuses an element whose centre alone is covered. It tries
  points around the centre, as a user clicks the part of a button they can see, and waits up to a
  second for a macOS overlay scrollbar -- which the element's own scroll into view brings up over
  the page's edge -- to fade. When no point of the element takes a click it says that, rather than
  naming `<html>`.
- An unreadable scroll offset or pinch no longer reads as zero in the render fingerprint, which
  would have moved every hit test and coordinate conversion onto the unscrolled position.
- Every wait about the page is timed by the page, not by the extension's service worker. Chrome
  coalesces a background worker's timers into seconds: measured on a tab the user was not looking
  at, a 100 ms hover dwell answered in 6.3 s, a 150 ms drag hold took 10.2 s, `browser_wait_for`
  overran its own 1.5 s timeout to 10.3 s, `browser_download` reported failure for a file that had
  downloaded (its poll slept past its deadline), and `browser_window` `new` took 10.9 s watching
  for a focus that never comes. The same page's own timers kept time to the millisecond there.
- A drag's interpolated moves are sent in order and awaited together. Chrome answers a mouse move
  at a frame and draws a background tab rarely, so awaiting each move in turn cost 8.9 s for one
  drag against 0.23 s in a foreground tab; Chrome coalesces a real mouse the same way.
- A wait about the page cannot outlive its own deadline: the evaluate that times it carries one,
  so a page that blocks its main thread fails the wait instead of holding the command open for
  ever. `browser_download` attaches before timing its poll, and a wait whose page cannot time
  anything gives up rather than spinning.
- A coordinate read off a screenshot must be inside it, and an element that could not be brought
  on screen is refused rather than clicked at a point off the viewport: both reported `ok` before.
- A hit test that named no node no longer reads as "nothing is in the way": it is refused, as the
  fail-closed rule everywhere else in that path requires.
- `browser_scroll`'s `scrolled` counts each scroller once and matches them by name, so a page whose
  root is its own scroller is no longer reported as having moved twice as far, and a scroll chain
  that changes under the pointer cannot subtract one scroller's offset from another's.
- A drag that fails halfway releases where the pointer actually got to, not at the destination.
- `browser_window` `new` attaches before watching for OS focus, so `took_os_focus` is measured
  rather than answered instantly by a page that could not be asked.
- `browser_click` re-measures the element each time it waits out a scrollbar: the page is moving
  while that scrollbar shows, and the box it first measured no longer names the element.
- The controlled tab's pink group is created one at a time and orphans are cleared, so two pins in
  quick succession or a reloaded worker can no longer leave a marked tab nobody is driving.
- A screenshot says whether the control overlay is in the image, instead of repeating the request:
  a hide that did not take left the frame and badge in a capture described as free of them.
- `browser_http_auth` `clear` surfaces a failure to stop intercepting instead of reporting a clear
  that did not happen, which would leave every request in the page paused.
- `browser_hover`'s `duration_ms` and `browser_drag`'s `steps`/`hold_ms` refuse what they cannot
  honour rather than silently becoming the default, and `browser_drag` refuses an endpoint given as
  both a ref and coordinates instead of quietly preferring one.
- `browser_box` and `browser_scroll` use Chrome's CSS viewport metrics only; the other members are
  device pixels, and reading them as CSS put the wheel outside the viewport on a scaled display.
- `browser_download` says which state a download ended in. A reply carrying only `ok: false`
  reached the model as "the browser reported failure", with the one fact that explains it dropped.
- Coordinate clicks at non-100% display scale. `browser_box` reports CSS px while
  `browser_click_at` takes screenshot px; they differ on 125%/150% desktops, Retina, and zoomed
  pages. `browser_box` now adds `screenshot_center`, and tool descriptions name each unit.
- `browser_emulate` accepts fractional `device_scale_factor` (1.25, 1.5, 1.75); integer-only
  schema refused most common Windows scales.
- `browser_window` `focus` reported failure on Wayland/macOS when activation landed after
  `windows.update` resolved; focus no longer depends on OS activation.

### Tests

- New `tests/e2e/display_matrix_e2e.mjs`: every pointer tool across 35 combinations of display
  scale (1× to 3×, including 1.25×, 1.5×, 1.75×, 2.5×), window size (390×844 to 3840×2160),
  browser zoom (every one of Chrome's steps, 25% to 500%), trackpad pinch (1.5×, 2×, 3×), and both
  a scrollbar drawn over the page and one that takes layout space. The plan states what it covers
  and the suite asserts that before a browser starts, so a step that fits nowhere is a failure
  rather than a silent gap. Nothing trusts the arithmetic
  under test: a coordinate is proven by where its click landed on the fixture, and a screenshot by
  the pixels of its solid-colour targets measured against the page's own `getBoundingClientRect`.
- New `tests/e2e/isolated_chrome.mjs` and `isolated_run.mjs`: the live suites run against a
  dedicated Chrome for Testing -- its own profile, its own bridge, headless -- so they never touch
  the user's Chrome, its tabs, its focus, or its native-messaging registration, and can run the
  browser at any display scale, window size, and zoom. `CHROME_CONTROL_MCP_RUNTIME_DIR` names the
  bridge's rendezvous directory so a server and that browser pair only with each other.
- Full E2E asserts the user's tab is still the one in front after every call, and that a scroll's
  reply matches how far an element's box actually moved.
- First live macOS certification, every call in a background tab: 43/43 tools, 151 cases, with the
  per-call timings of a tab nobody is looking at recorded in `docs/VERIFICATION.md`.
- The interference suite drives the dedicated browser through its own DevTools endpoint (a second
  process cannot hand a URL to a headless Chrome) and now also checks that the user's tab stays in
  front while the session types, scrolls, and clicks, and that the session opens no windows.
- Full E2E adds display-scale matrix (1×–3×, 360–1280 px viewports) with independent PNG-size
  check, and asserts OS focus never moves.
- New `tests/e2e/user_interference_e2e.mjs` drives user tab/window changes from outside Chrome on
  Linux, macOS, and Windows and requires session to stay on its own tab.
- First live Linux certification (Hyprland/Wayland, 150% scale).

## [1.0.1] - 2026-09-16

### Fixed

- Browser bridge heals a lost rendezvous record without a restart. The stand-down
  below closed the case where the transient instance started _after_ the
  persistent server, but not the race where both start within the same instant:
  each passed the live-owner check before either had written the record, the
  transient one wrote last and — naming its own pid — removed the record on exit,
  and the persistent server was left listening on a pipe nothing could find, with
  no retry, for the life of the session. `BrowserBridgePipeServer::ensurePublished`
  now re-publishes the record when it is missing or names a server that has
  exited, and refuses when another live server of the same image owns it;
  `BrowserControl::invoke` retries the bridge start when the server stood down
  at launch and calls `ensurePublished` before each browser tool call while no
  relay is connected; the browser tools stay listed when the bridge could not
  start, and each call reports the reason (including the owning pid). The
  extension re-arms the native bridge from a 30-second `chrome.alarms` alarm so a
  service worker Chrome has retired still reconnects once a server publishes its
  record (`alarms` permission added). Three pipe-server tests cover the lost
  record, a record left by an exited server, and a server that is not running.
- Browser bridge no longer orphaned by a concurrent short-lived server. The
  rendezvous record lives at a fixed path while the pipe/socket name is
  per-process random, so a second, transient invocation (`mcp list`/`get`, a
  health probe, or any non-relay process) used to overwrite that record and, on
  exit, delete it — leaving the persistent server's pipe alive but undiscoverable
  and the extension reporting "not attached." A late instance now stands down
  (serving native tools with browser control off) when a live server of the same
  image already owns the bridge, and `stop()` only removes the rendezvous record
  when it still advertises the exiting process. Windows and POSIX backends both
  covered, with pipe-server unit tests.

## [1.0.0] - 2026-08-20

### Added

- Initial standalone MIT-licensed Chrome Control MCP release.
- 43 MCP tools, unpacked MV3 extension, visible control presence, and full live Chrome E2E coverage.
- Linux and macOS Unix-domain bridge backends with owner-only runtime state and peer credentials.
- Cross-platform Chrome native-host manifest lifecycle.
- Windows, Linux, and macOS build/test matrix.
- Unsigned Windows x64, Linux x64, macOS ARM64, and macOS x64 release archives with checksums.
- Separate AddressSanitizer + UndefinedBehaviorSanitizer and ThreadSanitizer gates.
- Cross-platform Node build, MCP smoke, and extension lifecycle commands.
- Modern README with verified overlay screenshots and UI Test Automation Playground credit.

### Changed

- Native API and documentation now use platform-neutral names.
- C++ warnings are errors under MSVC, GCC, and Clang.
- MCP/relay logs use standalone project identity.
- Quality gates now include strict lint, static analysis, full-history secret scanning, and locked
  dependency audit.

### Removed

- Unused JSON-RPC client payload helpers and obsolete test-only native-host loop.
- Redundant quality branch; development and delivery now happen directly on `main`.

[1.18.3]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.18.3
[1.18.2]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.18.2
[1.18.1]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.18.1
[1.18.0]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.18.0
[1.17.0]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.17.0
[1.16.0]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.16.0
[1.15.0]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.15.0
[1.14.0]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.14.0
[1.13.0]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.13.0
[1.12.0]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.12.0
[1.11.1]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.11.1
[1.11.0]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.11.0
[1.10.0]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.10.0
[1.9.0]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.9.0
[1.8.2]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.8.2
[1.8.1]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.8.1
[1.8.0]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.8.0
[1.7.0]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.7.0
[1.6.1]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.6.1
[1.6.0]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.6.0
[1.5.5]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.5.5
[1.5.4]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.5.4
[1.5.3]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.5.3
[1.5.2]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.5.2
[1.5.1]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.5.1
[1.5.0]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.5.0
[1.4.0]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.4.0
[1.3.1]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.3.1
[1.3.0]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.3.0
[1.2.2]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.2.2
[1.2.1]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.2.1
[1.2.0]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.2.0
[1.1.2]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.1.2
[1.1.1]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.1.1
[1.1.0]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.1.0
[1.0.1]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.0.1
[1.0.0]: https://github.com/RandyNorthrup/chrome-control-mcp/releases/tag/v1.0.0
