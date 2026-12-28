# Architecture

## Decision

Browser control is an MCP server, not a skill. MCP supplies callable tools, image content,
persistent state, and native transport. Optional skills can add workflows without owning browser
execution.

## Process topology

```text
MCP client (one or more agents)            another MCP client
    | MCP JSON-RPC over stdio                  | MCP JSON-RPC over stdio
    v                                          v
chrome_control_mcp  (server A)             chrome_control_mcp  (server B)
    | BrowserControl, refs bound per tab       |
    | Windows: protected named pipe            |
    | Linux/macOS: protected Unix socket       |
    v                                          v
chrome_control_mcp  (relay for A)          chrome_control_mcp  (relay for B)
    |  Chrome native messaging, length-prefixed JSON, one port per server
    v
Chrome Control MCP extension service worker: one session per port
    | chrome.debugger / Chrome DevTools Protocol, one attachment per held tab
    v
the tabs each session holds
```

One executable serves both roles. Normal launch serves MCP. Chrome supplies the pinned extension
origin when it launches the native host, which selects relay mode. Any number of servers can drive
one browser at once; each has exactly one relay, and Chrome starts one relay process per port the
extension opens.

## Platform backends

| Concern             | Windows                                                     | Linux / macOS                                    |
| ------------------- | ----------------------------------------------------------- | ------------------------------------------------ |
| Bridge transport    | Named pipe                                                  | Unix-domain socket                               |
| Endpoint protection | Current-user DACL + Medium-integrity no-write-up label      | Private runtime directory + mode `0600` socket   |
| Peer identity       | Process token, session, image path, Chrome ancestor         | Peer UID/PID, image path, Chrome ancestor        |
| Rendezvous          | `%LOCALAPPDATA%/ChromeControlMCP/browser_bridge-<pid>.json` | Private runtime directory, same per-pid name     |
| Native-host install | HKCU Chrome NativeMessagingHosts key + generated manifest   | Chrome `NativeMessagingHosts` manifest directory |

Linux uses `SO_PEERCRED`. macOS uses `getpeereid` plus `LOCAL_PEERPID`. Both sides require the same
effective user, the recorded process, the same executable image, the nonce token, and the bridge
protocol version (2 since 1.8.0). The server also requires a Chrome process among the relay's
ancestors; that check is on in production and relaxed only by the unit tests.

## Servers, relays, and ports

Each server publishes its own rendezvous record, named for the process that published it
(`browser_bridge-<pid>.json`), so several can advertise at once. `stop()` removes a record only
while it still names the exiting process, and a server sweeps records left by processes that are
gone when it starts. `ensurePublished` re-publishes this server's record before a browser tool call
while no relay is connected, so a record lost to anything short of the server exiting heals without
a restart.

The Chrome-launched relay cannot be told which server it is for on argv, so it asks. It lists the
records of servers that are still running, sends them to the extension as `bridge_offers`, and
connects to the one the extension names in `attach_session`. Only running servers are offered
because a crashed server's record stays on disk until another server starts and sweeps it, and the
extension cannot tell a dead pid from a live one. The relay speaks first because the extension has
no filesystem access and so has no server to name until it is offered one. A server the extension
asks for that is no longer published yields no connection rather than a substitute.

The frames on the relay's stdio, in the order they can appear:

| Frame                                                            | Direction         | When                                                       |
| ---------------------------------------------------------------- | ----------------- | ---------------------------------------------------------- |
| `bridge_offers {protocol, servers}`                              | relay → extension | first, before anything else                                |
| `attach_session {session, version, profile_name, profile_email}` | extension → relay | only in answer to `bridge_offers`                          |
| `bridge_ready {protocol, version}`                               | relay → extension | the chosen server welcomed the relay; pumping starts       |
| `bridge_unavailable {error}`                                     | relay → extension | instead of `bridge_ready`, after which the relay exits     |
| `bridge_servers {servers}`                                       | relay → extension | while pumping, whenever the set of running servers changes |
| `command`, `cancel`                                              | relay → extension | forwarded from the server                                  |
| `progress`, then one `result` or `error`                         | extension → relay | only in answer to a `command`                              |

Protocol 2 command frames may name the tab they act on (`tab_id`), and replies say which tab they
acted on (`tabId`, with that tab's own `domEpoch`) and which tabs the session stopped holding
(`goneTabIds`). A protocol-1 extension would ignore `tab_id` and act on its single current tab --
the wrong page, silently -- which is why this is a version and not an optional field. A mismatch
refuses every command and says which side to update. When the server's protocol is the newer one,
the extension reloads itself once for that protocol, since Chrome does not reload an unpacked
extension when its files change.

Versions travel with the handshake too (1.9.0 and later). `attach_session` carries the running
extension's manifest version; the relay passes it to the server in its hello as
`extension_version`, with its own as `relay_version` -- the relay is started from the installed
copy, so that is the installed version -- and the server's welcome and the relay's `bridge_ready`
each carry their sender's `version`. Every field is optional on every hop and must be
`major.minor.patch`, so an older peer ignores them and a missing one means "older than 1.9.0".
From these the server tells the agent, once per connection and in a reply block of its own, when the
extension, the installed copy and the server disagree and what fixes it, and
`browser_extension_status` reports them under `running`. The extension reloads itself once per
newer installed version, but only when no session holds a tab, no command is running and none has
run for 10 s, so an update that keeps the protocol no longer leaves Chrome running the old extension
until someone reloads it by hand. The design is in
[plans/extension-version.md](plans/extension-version.md).

**Several relays per server, one per Chrome profile (1.10.0).** Chrome gives each profile its own
instance of the extension, each with its own relay. The server's acceptor hands every relay that
connects to a thread of its own, which handshakes, verifies and serves it with the same silence
budget, progress beats, idle checks and cancel the single connection had; up to eight are admitted,
and the ninth is refused with a reason. On Windows each connection gets its own pipe instance (the
first created with `FILE_FLAG_FIRST_PIPE_INSTANCE`, the rest joining it); on POSIX each is an
accepted socket. `attach_session` carries the profile's name and email, which the relay passes on
as `profile_name` and `profile_email` and the server cleans as untrusted text. Tab and window ids are
unique only within one Chrome process, so a relay from a second, still-running Chrome -- found the
same way the server already finds the Chrome above each relay -- is refused while another is
served. A port the extension has no server for -- every offered server already has one of its
ports -- answers the offer with no session, and its relay connects nowhere; a relay older than
1.10.0 connected it to the newest server anyway, so such a relay is served only alone from its
Chrome. `BrowserControl` keeps, per connection, its name and which tabs and windows it holds,
learned from every reply; it routes each call by its tab, its ref's tab, the `profile` it names, or
the current profile, fans listings and release out to every connection and merges them, and
asks each extension `profileState` (name, focus) and `findTab` when it has to. A connection that
goes away takes the refs and routing of its own tabs only. The design is in
[plans/chrome-profiles.md](plans/chrome-profiles.md).

`bridge_servers` is how a server started later is found. A relay offers its list once, so before it
existed a second editor opening was noticed only when the extension's 30 s alarm next opened a port.
While it pumps, the relay lists the running servers again every second and sends the whole set,
newest first, whenever it differs from the set it last reported -- which starts as the offer. Order
alone is not a change: a server re-publishing its record moves it to the front of the listing
without anything having started or stopped. The frame asks for no answer and must not get one,
because nothing ever travels from the extension to the relay unprompted -- an older relay would read
such a frame as the reply to a command it had not sent. An extension that predates the frame logs an
unexpected type and ignores it. Every frame the relay writes -- the pump's, a forwarded cancel, this
notice, and the exit path's last flush -- goes out under one lock, so two threads can never
interleave a frame.

The extension holds one native port per server and one session per port -- Chrome starts a separate
host process per port, and the relay behind it attaches to exactly one server. Each port's listeners
close over their session, so an arriving frame never has to be matched back to one; only the
browser's own events need routing, because they name a tab and nothing else.

Every port is a process, so how often the extension opens one is rationed:

- With nothing attached, a failed attempt waits before the next, doubling from 2 s to a 2-minute
  ceiling, and the wait resets the moment a bridge answers. Tab events and a 30 s alarm also re-arm
  the connection, and obey the same wait.
- With a relay attached, new servers arrive through `bridge_servers`, which starts no process. The
  alarm opens a probe port only as a five-minute safety net, or when a server that refused the
  extension is due to be tried again; a refusing server is set aside on a doubling interval from one
  minute to thirty.
- The toolbar button pauses the bridge: open ports close, the browser is released, and nothing
  reaches for a server until it is resumed. The paused state survives a browser restart.

A server serves one relay at a time on an endpoint with a single instance, so a relay that has gone
must be let go promptly or the next one is turned away -- `ERROR_PIPE_BUSY` on Windows, parked
unanswered in the listen backlog elsewhere. The relay speaks on the pipe only to answer a command,
so while it is idle the server looks at the connection every 250 ms without reading from it: a
hangup ends the connection, and so do bytes arriving with no command outstanding, which a relay
keeping to the protocol never sends and which would otherwise be read as the reply to the next
command. Before this check a server whose relay died between commands -- Chrome restarting, the
extension reloading -- held the endpoint until a command happened along to fail; one was observed
unreachable for a whole day.

The extension reaches two native hosts: this project's, and S.A.K. Utility's
(`com.sak.browsercontrol`), the other application the extension serves. Each is a hub in
`background.js` with its own ports, sessions, server ids (S.A.K.'s are kept as `sak:<pid>` so equal
pids never collide), reconnect interval and tab-group names. A session of one hub sees nothing of
the other's: its tabs are left out of every listing and refused by every command, and every frame
goes back on the port it came in on. S.A.K.'s hub requires an administrator's policy
(`sakHostEnabled` in `chrome.storage.managed`, `managed_schema.json`): without it the hub never
opens a port, and the policy's removal while Chrome runs ends its sessions. It is optional as well;
while it is not installed it is asked for after ten minutes, doubling up to six hours, and never
logged. A listing's indices count only the tabs the asking session may see (`visibleTabs`).

## Sessions, tabs, and agents

A session is one server's port. It holds tabs, not one tab: those it opened (`browser_new_tab`,
`browser_window new`, a popup its own command's page opened) and those it was given (the user's
active tab on its first call, one it took with `browser_select_tab`, one the user dragged into its
tab group). Every held tab has its own debugger attachment and its own page state -- snapshot
generation, screenshot transform, dialog arm, console and network logs, emulation, HTTP-auth
credentials, caught file picker -- so working in one tab never disturbs another.

Holding is exclusive. A second session that reaches for a held tab is refused, naming the holder.
Chrome already allows one debugger client per target, which covers the DevTools protocol; the lease
covers `chrome.tabs`, `chrome.windows`, cookies and downloads, where Chrome would let two sessions
collide without complaint.

Several agents can share one server -- sub-agents, parallel tasks of one client -- and the server
cannot tell them apart, because they arrive over one MCP connection. So the tab is addressed per
call: every tab-scoped tool takes `tab_id`, and every element ref is bound to the tab its snapshot
came from and is never reused. An agent that names itself (`agent`) gets its own tab group and
color. One server still carries one command at a time, so agents behind it are isolated from each
other, not concurrent; separate servers run in parallel.

Tabs are let go of when the agent calls `browser_release`, when its server exits, and -- partly --
after ten minutes without a command. [MULTI_SESSION.md](MULTI_SESSION.md) describes which tabs
count as the assistant's, how popups are claimed, what each kind of release does, and the design
record behind all of it.

## Separate browsers

A tab asked for with `profile: "clean"` opens in a browser of the server's own
([TOOLS.md](TOOLS.md#a-separate-empty-browser)). `CleanBrowser` starts the installed browser on a
folder made for it and removed after it, and from then on it is one more connection: the same
extension, a relay the browser starts, the same checks on both sides. What differs:

- **The extension is loaded over the debugging pipe.** Chrome no longer takes `--load-extension`, but
  `Extensions.loadUnpacked` works on `--remote-debugging-pipe`: two anonymous pipes that only the server
  and the browser hold. No port is opened. The pipe carries that one command, a count of the tabs every
  two seconds, and `Browser.close`; pages are driven through the extension like any other.
- **The browser meets this server alone.** It is started with a rendezvous directory of its own
  (`CHROME_CONTROL_MCP_RUNTIME_DIR` in its environment, which its relay inherits), where only this server
  publishes a record. Its relay is admitted because the browser's process is the one the server started,
  beside the one browser of the user's it serves.
- **Its native host is this server.** On Linux and macOS Chrome reads the registration from inside the
  profile's folder, so it is written there. Windows has one registration per user, so the server first
  checks that it names this program, and says what to do when it does not.
- **It ends with the server.** Chrome quits when its debugging pipe closes, which the system does for a
  server that was killed; on Windows it is also in a job object that ends with the server. A folder left
  behind is removed by the next server to start.
- **It ends with its last tab.** Started this way Chrome goes on running after its last window closes.
  A thread asks it for its tabs, and one that has none twice in a row is closed.

The folder is in `CHROME_CONTROL_MCP_DATA_DIR` where that is set, else in `ChromeControlMCP` in the
user's cache directory, and is named for the server's process: `clean-<pid>-<random>`. The server holds
a lock beside it, `clean-<pid>-<random>.lock`, for as long as it runs. That is how the next server knows
a folder left behind from one in use, also by a server of another version.

A `saved:<name>` browser has the same folder for its run and its log, and its profile elsewhere:
`saved-browsers/saved-<name>` in the data directory, with a lock of its own beside it and a note of the program
it was made in, which another browser could not read the cookies for. `--restore-last-session` has Chrome keep
the cookies that would end with it; having no window at the start, it brings back no tab. When its server was
killed, the next may find the browser still writing its last, and starts it again until that is over.

## Extension preparation

`browser_extension_install` verifies the staged extension files and executable, then installs only
the current-user Chrome native-host registration:

- Windows: generated manifest plus HKCU registration
- Linux: `${XDG_CONFIG_HOME:-~/.config}/google-chrome/NativeMessagingHosts`
- macOS: `~/Library/Application Support/Google/Chrome/NativeMessagingHosts`

`chrome_control_mcp --install` does the same from a shell, after first putting the copy into the
managed install layout (see [TOOLS.md](TOOLS.md#updating-this-server)); the VS Code extension runs
it on every editor start. A build older than the version already current leaves that version in
place and says so, so starting an editor cannot roll an update back.

For isolated tests, `CHROME_CONTROL_MCP_NATIVE_HOST_DIR` overrides the Unix manifest directory, and
`CHROME_CONTROL_MCP_NATIVE_HOST_KEY` and `CHROME_CONTROL_MCP_DATA_DIR` give Windows the same
separation. Chrome itself reads only the fixed registration.

The committed extension manifest contains public identity material so unpacked loads keep a stable
ID. There is no private key, package signing, browser-store dependency, or enterprise-policy write.

## Request path

1. Assistant sends `tools/call` over MCP stdio.
2. MCP dispatch validates the JSON-RPC envelope, security profile, arguments, and schema.
3. `BrowserBridgeSession` translates the tool call. An element ref resolves only against the latest
   snapshot of the tab it came from, and the command is sent to that tab; a `tab_id` that names a
   different tab is refused.
4. The platform bridge sends one correlated command to the authenticated relay.
5. The relay forwards it through native messaging (Chrome, Edge, Brave, or Chromium).
6. The extension acts through CDP -- routing main-frame commands on the root session and OOPIF
   subframe commands on flattened child sessions attached via `Target.setAutoAttach` -- and returns
   exactly one result or error, beating `progress` every 5 s while it works (forwarded as MCP
   `notifications/progress` when the client supplied `_meta.progressToken`, and abortable via
   `notifications/cancelled`).
7. The bridge correlates the reply, updates that tab and frame's snapshot and ref state, drops refs
   bound to tabs the session let go of, records an optional JSONL audit entry, and returns MCP text
   or image content.

## Browser model

- `browser_snapshot` joins the accessibility tree and DOM geometry into filtered roles, names,
  values, and `[ref=eN]` handles in a single concurrent CDP wave (extracting `<audio>`, `<video>`,
  hidden `<input type="file">`, and `<iframe>` nodes directly from `DOMSnapshot`, stripping wire
  `bounds`, and discarding `InlineTextBox`/hidden/zero-area nodes before `MAX_CAPTURE_NODES`).
  Repeat queries on settled single-document pages reuse the cached capture for up to 20 s after a
  live in-page mutation/style/scroll/viewport probe. A ref is bound to its tab and frame, and a ref
  name is never reused for the life of the server; inspecting a subframe via `frame_id` preserves
  refs from other frames on the same tab. The server renders the capture once into lines, leaving
  out text that repeats its parent and wrappers around one line, and shows them whole, scoped to a
  ref, filtered, capped by collapsing regions, or -- for `browser_find` -- as the matching lines
  only; a find installs the capture's refs exactly as a snapshot does. The extension marks
  main-document elements outside the viewport so the viewport filter and the cap know what is on
  screen.
- Ref actions use CDP `Input`; the user's operating-system mouse and keyboard remain free.
- A call that names no tab acts on the session's current tab. Only the session's own actions move
  it: `browser_new_tab`, `browser_select_tab`, `browser_window new`/`focus`, and a foreground tab its
  own page opened. The first such call, with nothing held yet, adopts the active tab of the last
  focused window. If the current tab closes or the user takes it back, the session moves to another
  tab it holds, and with none left it refuses rather than take over a tab the user is using. The
  user switching tabs or windows never redirects the next click or keystroke.
- Control never raises a window, takes OS focus, or changes which tab is in front:
  `browser_new_tab` opens in the background, `browser_select_tab` retargets the session without
  activating the tab, new windows request `focused: false`, and window `focus` only retargets the
  session. A popup the agent's page brings to the front is put back behind the tab the user had in
  front. CDP focus emulation keeps focus-gated pages working in the background. A compositor that
  focuses new windows anyway (Hyprland) is observed and reported as `took_os_focus`.
- `browser_screenshot` returns a native MCP image block: a view at one image pixel per CSS pixel,
  long edge at most 1,568, resized in the extension's own canvas; a zoom (ref or region) at up to
  device pixels. `purpose: "presentation"` returns the device-pixel PNG to the server, which writes
  it to the output folder and replies with the path only. Control presence is hidden by default and
  can be included for user-facing documentation.
- Every action's reply carries `changes`: the extension reads the tab's URL, title, console-error and
  dialog counts, and a page-side mutation counter before and after the action. The counter is a
  MutationObserver registered with the other new-document scripts; it counts nodes, text and
  attributes (not `style`, not the extension's own overlay) and numbers focused elements, and keeps
  no records. With `snapshot: true` the extension waits for the counter to go quiet, captures a
  snapshot and returns it with the document generation it was taken in; the bridge installs its refs
  through the same path as `browser_snapshot`, and only when that generation is the reply's.
- A tab is attached to as soon as it is held, which for a new one is while it loads. The commands that have
  Chrome tell of dialogs, requests and the console go right behind the attachment, without waiting to hear that
  it was made, and every event counts from then on. The requests from before are read from each document's own
  performance timeline, in an isolated world, and matched by address and time with those the debugger told of.
- `browser_snapshot`'s `if_changed` is answered by the bridge: it keeps a digest of each tab's last
  outline as shown, with the options it was shown under, and marks refs new since that snapshot.
- `browser_click_at`, `browser_hover` and `browser_drag`'s x/y are pixels of the latest view, bound
  to its tab, URL, DPR, pinch scale and offset, scroll, view factor, and viewport fingerprint; stale
  geometry fails closed. One view pixel is one CSS px × DPR × pinch scale × the view's factor,
  measured from the visual viewport's origin; `browser_box` reports CSS geometry plus
  `screenshot_center` so coordinate clicks land at any display scale, browser zoom, and pinch.
- Local and session storage run inside an isolated world bound to the verified active-frame origin,
  using pristine Storage methods.
- A file picker the page opens during one of the agent's input or navigation commands is caught
  rather than shown, and `browser_upload` fills it.
- The same transport handles tabs, windows, emulation, permissions, cookies, downloads, print, HTTP
  auth, media, dialogs, and recording.

## Control presence and accessibility

Every held tab is marked, not only the one being driven: it sits in its agent's tab group, the
page carries a frame, a badge and an agent cursor, and the toolbar icon shows an `AI` badge for that
tab. Clicking the toolbar icon opens the extension popup (`popup.html` / `popup.js`) displaying live
connection status, active clients, held tabs, managed policy summary, a pause toggle, and one-click
release controls. The group, frame, badge and toolbar badge share one color -- a color no other
live group has -- and the group and badge share one name: `AI · <agent>`, `AI · <client>`, or
`AI CONTROL`. A session stood down for idleness loses the frame and badge, and its groups turn gray.

The frame, badge and cursor are registered with `Page.addScriptToEvaluateOnNewDocument`, so each new
document draws them as it is created. They are built node by node, never through `innerHTML`, so a
page that enforces Trusted Types draws them too and nothing lands in the page's console. They use
`pointer-events: none`, so they do not intercept page input or hit testing, and the overlay subtree
is `aria-hidden`, so it does not contaminate the assistant-facing accessibility snapshot. When a
tab's debugger attachment has already ended -- the user canceled Chrome's debugging bar or opened
DevTools -- the overlay is removed through `chrome.scripting` instead. While `browser_performance` measures a
tab, new documents get none of it, for the badge would be counted as the page's own first paint; the tab group,
the toolbar badge and Chrome's debugging bar go on showing whose the tab is.

## Speed reports

`browser_performance` takes a DevTools trace (`Tracing.start`, over `chrome.debugger`), which Chrome cuts down to
the page's own process for an extension: no browser process, and none of a frame of another site. Which frames
the tab has and what each asked for therefore comes from the `Page` and `Network` events of the same time, which
count from the same clock. `lib/trace_report.js` makes the report from the two, in the extension: a trace is some
hundred times the size of what there is to say of it. Two things it does that a sum over the trace would not:

- **Script time is the trace's, shared out by the samples.** V8 looks at the thread every millisecond, but on a
  busy machine not always; a script that ran for 70 milliseconds came out at 45 and at 127 by its samples alone.
  How long each run took is known exactly, so the samples only say which function had what share of it.
- **What another tab does in the same process is left out**, as is what a frame does whose origin is blocked,
  by the frame each event names.

## Memory reports

The `HeapProfiler` domain is closed to extensions, but `Runtime.queryObjects` is not: given `Object.prototype`, it
has Chrome collect the garbage and list every object of a document. What is made of the list is made in the page,
where the objects are, so `lib/page_memory.js` keeps the page's own code from getting at them. `countKindsFn`
goes by each object, so it runs as any script does, but looks nothing up: the four functions it calls are given
to it, after Chrome has described each as native code, which no function of a page's can be made to read like. The
others are called with `throwOnSideEffect`, with which Chrome ends a script at the first thing it would change; that
costs some five microseconds for each call, which for a million objects would be five seconds and not a tenth of one.

A class is known by its prototype, and named by the constructor's own `name` property or, for the browser's, by Chrome.
Lost elements are sought before the objects are counted, because climbing from an element to the outermost one
around it has Chrome make script objects for those between, which would look new the next time.

A heap snapshot is taken by the server, over the debugging pipe of a separate browser (`CleanBrowser::saveHeapSnapshot`),
and written to the file as it comes. The extension says which target the tab is.

## Audits

`browser_audit` runs axe-core (`vendor/axe.min.js`, read only when it is asked for) in a script world of its own in
each frame, where neither the page nor our other scripts see it, and removes it after. A frame cannot be
reached from the one around it when they are of different sites, so it is run in parts: `axe.runPartial` in every
frame, over the frame's own debugger session, and `axe.finishRun` in the page with what they found, in the order
of the document and with `null` for a frame that was not looked at. `lib/page_audit.js` has the functions that run
in the page, and what is made of their answers. The issues are Chrome's: it keeps those of a page and tells them
all when `Audits` is enabled, so that is done for a moment only.

## Repository layout

```text
browser/  unpacked extension and native-host resources
include/  public C++ headers under chrome_control_mcp namespace
src/      browser engine, MCP dispatch, platform bridges, updater, entrypoint
tests/    C++, service-worker, sanitizer, and live E2E suites (including a dedicated-browser
          harness that never touches the user's own Chrome)
scripts/  cross-platform build, smoke, and extension lifecycle helpers
tools/    measurement probes run against a real browser (reconnect cadence, scrolling)
vscode/   the VS Code Marketplace extension that installs and registers the server
docs/     architecture, security, tools, quality, verification, and release notes
```
