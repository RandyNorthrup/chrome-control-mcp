# Tool catalog

The full profile advertises 60 tools: 53 browser tools, which reach Chrome through the extension,
and 7 the server answers itself -- 3 to set up the extension's native-messaging host, 3 to update the
server, and `browser_batch`. The [read-only profile](#read-only-profile) advertises 17.

Every tool advertises strict JSON Schema with `additionalProperties: false`. Exact descriptions,
argument types, enums, bounds, and defaults come from live `tools/list`; this page explains how the
tools fit together rather than duplicating a large schema that could drift from source.

## Sharing the browser: tabs, agents, and `tab_id`

One server serves one MCP client, and several agents can share that client: sub-agents, parallel
tasks. The server cannot tell them apart. A call that names no tab acts on the session's _current
tab_, which every agent on the server shares, so an agent that leans on it is one other agent's
`browser_new_tab` away from acting on the wrong page. The initialize result's standard MCP
`instructions` tell every client this, and the tools are built around it:

- **`tab_id` on every tab-scoped tool.** Each tool whose command acts on one tab takes an optional
  positive integer `tab_id`; omitted, the call uses the session's current tab. An agent opens its
  own tab with `browser_new_tab` -- the reply carries its `tab_id` -- and passes it on every call.
  Naming a tab does not make it current, so it never moves another agent. The set of tools that take
  it is generated from the command list, not written into each schema, and a test pins it.
  `browser_select_tab` takes exactly one of `tab_id` or `index`; `browser_close_tab` takes either or
  neither (neither closes the session's current tab). Both reply with the `tab_id` they acted on.
- **`browser_new_tab` opens in the background.** With no `url` it opens `about:blank` rather than
  Chrome's new-tab page, which the debugger cannot attach to.
- **Refs are bound to their tab.** A ref acts on the tab its snapshot came from, whatever tab is
  current; the snapshot text carries a `tab_id:` line after the title. A call whose own `tab_id`
  names a different tab than its ref is refused naming both, and a `browser_drag` whose `ref` and
  `to_ref` came from two tabs is refused. Staleness is per tab: one agent's page navigating leaves
  every other tab's refs live.
- **Ref names are never reused.** New elements are numbered above every ref the server has issued,
  on any tab, for its whole life. A ref from before a navigation, a reconnect, or a closed tab
  answers "Unknown element ref" instead of silently naming whatever took its number.
- **A tab another session holds is refused**, naming that session. `browser_tabs` lists every tab in
  the session's window and marks which are the session's (`held`, `current`, `agent`,
  `opened_by_session`) and which another session holds (`controlled_by_other_session`); its
  `your_tabs` lists every tab the session holds, in any window.
- **`agent` on `browser_new_tab` and `browser_select_tab`.** A short name for the agent doing the
  work: 1-24 printable characters after trimming; anything else is refused, not cleaned up. Tabs
  with the same name share one tab group (one per window), titled `AI · <name>`, so the user can
  tell agents apart; tabs a page opens from them join the same group. Omitted, the tab joins the
  session's shared group. Any script works: `café` and `研究` are titled as given (before 1.8.1 the
  extension kept only ASCII, so `café` became `caf` and a name with no ASCII joined the shared
  group).
- **What a command caused is in its reply.** A tab the command's page opened is listed in
  `opened_tabs` (with its `tab_id`, its URL, and whether it became current), and a file picker the
  page asked for in `file_chooser`. See [MULTI_SESSION.md](MULTI_SESSION.md#popups) for how a popup
  is told apart from a tab the user opened.
- **`browser_release` when the task is done.** Tabs the session opened are closed; tabs it borrowed
  from the user are handed back, never closed; the tab group and highlight are removed. Normal tabs
  the user is looking at and the browser's last tab are never closed (click-spawned popups and popup
  windows still close unless `keep_open: true` is passed). `tab_id` releases only that tab and any
  popups transitively opened from it (leaving its opener and sibling tabs of the same agent held).
  `agent` releases every tab belonging to that agent (and popups opened from them), leaving other
  agents untouched. Omitting both stands down the whole session. `keep_open: true` hands the tabs it
  opened to the user instead of closing them. The reply lists what was `closed`, `handed_back`, and
  `kept_open`; a tab Chrome would not close (it refuses while the user drags a tab) is retried, and
  one still open after that is handed back and listed in `not_closed`, never reported as closed.

An agent that never calls `browser_release` is still cleaned up: when its server exits its tabs are
released the same way, and after ten minutes without a command its tabs are stood down -- left open
and held, but with the debugger detached and the group greyed -- until its next command.
[MULTI_SESSION.md](MULTI_SESSION.md#letting-go) has the full table.

Each group is titled with the agent's name when one was given, otherwise with the MCP client's
`clientInfo.name` from `initialize` (`AI · <client>`), otherwise `AI CONTROL`. The client name is
sent on every command frame, with control and format characters dropped and cut to at most 32
characters. Each group gets a
color no other live group has; the first is pink. The frame and badge drawn on the page and the
toolbar badge use the same color and name, so a page can be matched to its agent at a glance.

### Chrome profiles

One server serves every Chrome profile the extension is loaded in -- up to eight, one connection
each -- and every call goes to one of them, or to all:

| Call                                                     | Goes to                                                            |
| -------------------------------------------------------- | ------------------------------------------------------------------ |
| a call naming a `tab_id`, or a `ref`                     | the profile holding that tab; one never seen is looked for in each |
| `browser_new_tab`, `browser_window` with `action: "new"` | `profile` if given, else the profile whose window was last focused |
| `browser_window` focus or close with `window_id`         | the profile holding that window                                    |
| `browser_cookies`, `browser_permission`                  | `profile` if given, else the current profile                       |
| `browser_tabs`, `browser_windows`                        | every profile, merged, each entry naming its `profile`             |
| `browser_release` without `tab_id`                       | every profile                                                      |
| anything else naming no tab                              | the current profile: the one the last routed call went to          |

`profile` is a profile's name or its account email, without regard to case; one that matches no
connected profile is refused with the names that are. With one profile connected, every call goes to
it and nothing changes. A profile is called by the name given on the extension's options page, else
its signed-in account's email, else a generated name that stays the same. When no window has ever
had focus the oldest connection counts as last focused, and a profile whose extension is older than
1.10.0 is called `unnamed` and never counts as focused. Index-addressed calls (`browser_close_tab`
by `index`, `browser_group_tabs`) act in the current profile, whose listing the indices
come from -- prefer `tab_id`.

### A separate, empty browser

`profile: "clean"` on `browser_new_tab`, or on `browser_window` with `action: "new"`, opens the tab
in a browser the server starts for it: the same Chrome, Edge, Brave or Chromium the user has, on an
empty profile, with none of their sign-ins, cookies, history or tabs in it. Nothing done there
reaches the user's own profile. Every tool works in it as it does in the user's browser, and calls
with its `tab_id` go to it.

- `clean:<name>` keeps several apart -- two accounts of one site side by side, say. A name has 1 to 20
  letters, digits, `-` or `_`. The same name is the same browser until it closes; four can be open at
  once.
- It closes, and its profile is deleted, when its last tab is closed or released, when the user closes
  its windows, or when the server ends in any way. The reply that closed it says so. `browser_release`
  with `keep_open: true` leaves it to the user until the server ends.
- Naming one that has closed or crashed opens a new one, and the reply says that the tabs and sign-ins
  of the last are gone. Only a call that opens a tab starts one; any other that names one which is not
  open is refused.
- The first tab in one takes as long as the browser takes to start: 0.3 seconds on GitHub's Linux machines,
  1 to 4 on its macOS ones and 2 to 6 on its Windows ones. Later tabs take what any tab does.
- `browser_tabs` gives `clean` as the `profile` of its tabs, and `browser_extension_status` lists it with
  `separate_browser: true`.
- A profile of the user's that is itself called `clean` is reached by its account email, or by giving it
  another name on the extension's options page.

`profile: "saved:<name>"` is the same with one difference: its profile is kept. What was signed in to
there, by the agent or by the user in its window, is signed in the next time that name is opened, by
whichever server, and also where the site's cookie lasts only until the browser closes. The tabs of the
last time do not come back.

- The first call that names one makes it, and its reply says that it is new and empty.
- One server has it open at a time. In another, a call that names it is refused until it is closed.
- `browser_release` with `delete_saved: "saved:<name>"`, and nothing else, deletes one that is not open.
  `browser_extension_status` lists what there is as `saved_browsers`.
- It stays with the browser it was made in, also when the user is running another one later. When that
  one is gone from the computer, a call that names it is refused, and what is kept is left alone.
- What is kept is a whole browser profile, sign-ins included, in a folder only the user can enter
  ([SECURITY.md](SECURITY.md#separate-browsers) has where).

On Windows the server has to be registered first (`browser_extension_install`); the extension itself
needs no loading into it anywhere. These environment variables of the server decide the rest:

| Variable                                | Meaning                                                                                                                      |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `CHROME_CONTROL_MCP_CLEAN_BROWSER`      | `visible` (the default), `headless` (the default on Linux without a display), or `off`. Always off in the read-only profile. |
| `CHROME_CONTROL_MCP_CLEAN_BROWSER_PATH` | The browser to start, by its full path. Otherwise the one the user is running, else the first one found installed.           |
| `CHROME_CONTROL_MCP_CLEAN_BROWSER_ARGS` | More switches for its command line, separated by spaces.                                                                     |

## Navigation and capture

- `browser_navigate`
- `browser_snapshot`
- `browser_find`
- `browser_back`
- `browser_forward`
- `browser_reload`
- `browser_read`
- `browser_screenshot`

### Screenshots: a view for the agent, a presentation for people

A model is billed for an image by its pixels, and Claude shrinks any image whose long edge passes
1,568 px to that size before it reads it. So by default `browser_screenshot` returns a **view**: one
image pixel per CSS pixel, long edge at most 1,568 -- the detail a model can use. A 1440×900
viewport on a 2x Retina panel comes back as 1440×900 (about 1,700 image tokens), not as 2880×1800,
four times the bytes to send for detail that is shrunk away before the model sees it. A full-page
view keeps one pixel per CSS pixel, both edges within 8,000 px.

- **Zoom for detail.** `ref` crops the screenshot to that element; `x`, `y`, `width` and `height`
  crop it to a region given in view pixels. A zoom is shown at up to the device's own pixels
  (long edge still at most 1,568), and its reply says which part of the view it shows and at what
  magnification. A zoom never moves the page: an element off screen is refused, not scrolled to.
- **`purpose: "presentation"`** is for people: the device's own pixels, lossless, saved as a PNG
  beside `browser_print`'s PDFs. The reply is the file's path, size and dimensions -- the image never
  enters the model's context. The read-only security profile refuses it, since it writes a file.
- `browser_click_at`, `browser_hover` and `browser_drag` read coordinates off the last view, and
  `browser_box`'s `screenshot_center` is in view pixels too. A zoom or a presentation does not
  replace the view those coordinates belong to. See
  [Coordinates, display scale, zoom, and pinch](#coordinates-display-scale-zoom-and-pinch).
- A full-page capture of a document past Chrome's 16,384-pixel raster limit holds only its top-left
  slice. The reply says so, with the document's size and the slice's, in the view's text and in a
  presentation's reply alike.

Files go to `ChromeControlMCP` in the user's Downloads folder, or to the folder named by the
`CHROME_CONTROL_MCP_OUTPUT_DIR` environment variable when it is set.

`browser_screenshot` hides the control frame, badge, and agent cursor by default so they do not
obscure model-facing captures. Set `include_control_overlay: true` for user-facing documentation
that should show the exact control presence visible in Chrome.

`browser_navigate` and `browser_new_tab` open `http` and `https` URLs only; a bare host such as
`example.com` is read as `https://example.com`. `javascript:`, `data:` and `file:` URLs are refused,
so an agent cannot make a page out of its own text or open the user's files in a tab.

### What a navigation came to

`browser_navigate`, `browser_back`, `browser_forward` and `browser_reload` reply with the `url` and
`title` the tab ended on, and `browser_new_tab` with the tab as well. How the load went is told apart:

| What happened                                   | The reply                                                                   |
| ----------------------------------------------- | --------------------------------------------------------------------------- |
| The page loaded                                 | `load_complete: true`                                                       |
| The server answered with an error page          | the same, with `http_status` (400 or above)                                 |
| The address could not be loaded                 | an error with Chrome's reason: `… did not load: net::ERR_NAME_NOT_RESOLVED` |
| The same, from `browser_new_tab`                | `load_complete: false` and `load_error`; the tab is open and named          |
| The page opened, and the rest of it was cut off | `load_complete: false` and `load_error`                                     |
| The address was a file, or answered nothing     | `load_complete: false` and a `note`; the tab shows the page it was on       |
| The page was still loading after 15 seconds     | `load_complete: false`                                                      |
| Nothing had answered after 15 seconds           | `load_complete: false` and a `note`; Chrome is still waiting                |

A click or a key press that leads to an address that cannot be loaded says so in
[`changes.load_error`](#what-an-action-changed).

`browser_back` and `browser_forward` go one page, whether or not anybody clicked or typed in it; Chrome's own
buttons pass over a page nobody touched. A step past either end of the tab's history is an error, and so is
one onto a page the origin policy blocks, which is not loaded.

Chrome lets no extension control its own pages, such as the New Tab page, or a certificate warning. Nothing
can be read or clicked there, but these four tools leave such a page like any other. `browser_back` and
`browser_forward` have only Chrome's own way to do it, and say so when that finds no page. A tab with
[rules](#blocking-requests-or-answering-them) leaves such a page by `browser_navigate` alone, and by way of an empty page,
so that they hold from the first request on.

### A page that does not answer

Chrome answers nothing about a page while the server of the tab's next address has not answered, or
while a script of the page's own keeps it busy. A command that meets such a page fails and says
which of the two it is: after 15 seconds for a server, after 20 for a script, and after 45 for a
command that reads or draws the whole page, such as a snapshot or a screenshot. A page known to be
silent is tried again by every later command, which gives up within about two seconds. What was asked
of a busy page may still happen once it is free.

Other tabs work as before. `browser_wait_for` waits as long as it is told to, `browser_navigate` takes
the tab elsewhere, which also ends the script, and `browser_close_tab` closes it.

### A page that has not changed

`browser_snapshot` with `if_changed: true` answers in one line when the tab's outline, under the
same options, is the same as its last snapshot's: `unchanged since snapshot 3 (41 elements); its
refs still work`. When it has changed, the whole outline comes back with a `*` before each ref the
earlier snapshot did not have, such as `- button "Undo" *[ref=e57]`. The comparison is per tab and
leaves the url and title out, so a clock in the title does not count as a change. The first snapshot
of a page, or the first after it navigated, has nothing to compare with and is shown whole and
unmarked. It is opt-in: an agent whose earlier snapshot has been dropped from its context has
nothing an "unchanged" reply could point to.

### Only what changed

`snapshot_filter: "changes"` on an action with `snapshot: true`, and `filter: "changes"` on
`browser_snapshot`, answer with the lines that differ from the tab's last capture, whichever tool
took it (a snapshot, a find, or the look a `target` takes before it acts):

```text
changed since the last look at it: 1 new (+), 1 changed (~), 2 gone (-)
in main [ref=e4]:
~ status "Order saved" [ref=e9]
- region "Draft" [ref=e12] and 1 in it
in list "Orders" [ref=e20]:
+ link "Order 61" [ref=e88]
```

Each group is headed by the element that stood still around it. Something new is listed with all it
holds; something gone is one line that counts what went with it. The refs of lines that did not change
still act. Nothing to compare with -- a first look, a page that navigated, a different `frame_id` --
or more than about 6,000 characters of changes brings the outline whole, as without the filter. On a
page larger than one capture, only the part both captures reached is compared, and the reply says so.

### Finding an element without reading the whole page

An element's ref comes from the page's outline. `browser_snapshot` gives the whole outline;
`browser_find` gives only the lines that match, in the same format and with the same refs, so the
usual step -- find the button, then click it -- costs a few hundred bytes instead of the page.
Measured on public pages: a whole snapshot of Wikipedia's "Web browser" article is 38 KB, a find
1.3 KB.

- **`browser_find`** takes `text` (words in an element's name or value, any case), `query` (the
  same as a phrase, where a role word such as "button", "link", "field", "checkbox", "tab", "menu"
  or "heading" becomes a role filter: `"Send message button"`), or `regex`; optionally `role` and
  `max_results` (1 to 20, default 10). Matches rank exact name first, then a name that starts with
  the words, a whole word, the words anywhere, and for a phrase how many of its words a name has;
  elements with refs and elements on screen come first among equals. Each result is followed by
  the dialog, landmark or article it sits in, and `off-screen` when it is. With no match, the reply
  names the three closest names on the page. Matching is code, not a model: the same query on the
  same page always gives the same answer.
- On a large page a search does not read all of it. The page is asked which elements can have the words,
  in their text or in whatever else names them, and Chrome is asked about those. When they do not settle
  the search, because too many have the words, none does, or a name is one only Chrome can work out, the
  whole page is read after all. The answer is the same either way.
- What a page puts off drawing until it is scrolled to (`content-visibility: auto`) is on it all the same:
  snapshots and finds have it, off screen, and an action on it scrolls there first.
- A find takes the same capture as a snapshot and installs its refs the same way, so the two are
  interchangeable for every later call: a ref from either acts on any element tool, belongs to its
  tab, and is refused after the page navigates.
- **`browser_snapshot`** takes `ref` (one element's subtree: a dialog, form, region or list --
  landmarks, dialogs, forms, tables, lists and articles carry refs for this), `depth` (levels below
  the root), `filter` (`"interactive"`: elements with refs, plus headings; `"viewport"`: what is on
  screen, with a count of the rest; `"changes"`: [only what changed](#only-what-changed)) and
  `max_chars`. Over `max_chars`, the outline is not cut at
  its end: everything on screen and every landmark and heading line stays, and the largest regions
  holding none of that collapse to one line each, naming the ref that reads them. With no options a
  snapshot is the whole outline, as before, up to its 2,000-element capture.
- Every outline leaves out repetition: a text line that repeats its parent's name (a link's own
  label, Chrome's inline text runs), wrappers that hold a single line, and indentation for nesting
  that is not shown. The line format -- `- role "name" [ref=eN] (flags)` -- is unchanged.
- **`browser_read`** returns 30,000 characters at a time by default (`max_chars` up to 200,000);
  a longer page's reply carries `next_offset`, which `offset` takes to continue, and `total`.
  `ref` or `selector` reads one element; `mode: "main"` reads the page's main content. The reply
  stays the JSON it has always been.
- An extension older than 1.12.0 does not say where elements are: `filter: "viewport"`, and read's
  `ref`, `selector` and `mode`, then say to reload the extension at chrome://extensions. Find,
  the other options and paging work with it.

### Words the user cannot see

A page can hold text nobody looking at it can read: transparent, tiny, the color of what is behind
it, clipped away, parked off the page. It reaches an agent like any other text, and is where
instructions meant for the agent and not the user get hidden. Snapshots and finds mark such lines
`(invisible)`, and `browser_read` puts such words in `[invisible: ...]`. The Unicode tag characters, which
no font draws, are left out altogether. The check reads each element's computed style and position. It is a
hint, not a guarantee: a page can hide text in ways it does not know, under an image for one.

What is folded away, in a closed `<details>` for one, is not in a snapshot or a find until it is opened.
`browser_read` has it, marked the same way. `browser_wait_for` does not take words for shown that are
folded away or fully transparent.

## Input and page interaction

### Naming an element in words, and several steps in one call

An element can be named by `target`, words, instead of a `ref` from an earlier snapshot or find:
`browser_click` with `target: "Save button"`. It is on every tool that acts on one element or
reads something of it, as `to_target` on `browser_drag`, and in `browser_fill_form` on each field (its
label) and as `submit_target`. Three tools show a part of the page and take that part's `ref` alone:
`browser_snapshot`, `browser_read` and `browser_screenshot`.

The words match as `browser_find`'s `query` does, with a stricter end: the target must name one
element. A role may go with the name, in everyday words or as an outline spells it: `Country
dropdown`, `the Country combobox` and `combobox "Country"` are the same. Two that match equally well
are listed with where they are, and nothing is done; a name that shares only some of the words is
offered, not used. A target the page does not show yet is waited for, up to 3 seconds. The reply says
which element it was.

`browser_batch` runs up to 25 calls in one: `steps`, each a `tool` and its `arguments`, and a `tab_id`
for all that name none. Every step is held to the same policies, checks and audit log as the call
would be alone, and all are checked before the first runs. It ends at the first step that fails and
says which. The replies come back in order.

```json
{
  "tab_id": 12,
  "steps": [
    { "tool": "browser_click", "arguments": { "target": "New issue" } },
    {
      "tool": "browser_fill_form",
      "arguments": {
        "fields": [{ "target": "Title", "value": "Crash on start" }],
        "submit_target": "Create"
      }
    },
    { "tool": "browser_snapshot", "arguments": { "filter": "interactive" } }
  ]
}
```

- `browser_batch`
- `browser_click`
- `browser_type`
- `browser_press_key`
- `browser_scroll`
- `browser_dialog`
- `browser_click_at`
- `browser_hover`
- `browser_drag`
- `browser_select`
- `browser_set_value`
- `browser_fill_form`
- `browser_upload`
- `browser_clipboard`
- `browser_media`
- `browser_js_click`

### What an action changed

Every action -- `browser_click`, `browser_click_at`, `browser_js_click`, `browser_type`,
`browser_press_key`, `browser_select`, `browser_set_value`, `browser_fill_form`, `browser_hover`,
`browser_drag`, `browser_upload`, `browser_scroll`, `browser_navigate`, `browser_back`,
`browser_forward` and `browser_reload` -- says in its reply what it changed, as seen by the time the
reply went: an object `changes` with

- `dom`: `"none"`, `"some"`, `"many"` (5% of the page's elements or more, and at least 20 changes),
  or `"new document"` when the tab loaded a different page;
- `url` and `title`, when they changed;
- `load_error`: Chrome's reason, when it led to an address that could not be loaded;
- `loading`: `true` when the tab was still waiting for its next address. A link, a form or a script that the
  action set off to another page is waited for, up to 15 seconds; one that opens no page, such as a
  download, only until that is known;
- `dialog`: `{type, message, accepted}` when the page opened one (answered as usual; see
  `browser_dialog`). One of a frame the origin policy blocks has `blocked_by_policy: true` in place of
  its message;
- `console_errors`: how many errors the page logged;
- `focus`: the role and name of the element that took focus, such as `textbox "Email"`.

Each key is there only when its change happened, except `dom`. `"none"` is the useful answer: the
page shows nothing new, so there is nothing to read again. The count comes from a mutation counter
in each document, those of the frames shown in the page included, that skips the extension's own frame,
badge and cursor and `style` changes (an animation rewrites those every frame). It runs in the page, so a page can make its own count
wrong; it is a hint about the page, not a guarantee. A change the page makes after the reply -- a
response that arrives later -- is not in it.

**`snapshot: true`** on any of those tools returns the page in the same call: the action's JSON,
then a snapshot taken once the page has made no change for 100 ms (at most 1.5 s), whose refs work
at once, as a `browser_snapshot`'s would. If the tab's document was replaced between the snapshot
and the reply, no snapshot is shown and the reply says to take one. A snapshot that could not be
taken is reported as `snapshot_error`; the action still happened.

### Filling a form

`browser_fill_form` takes `fields`, an array of `{ref, value}` or `{target, value}` -- at most 50, every value a string --
and fills them in order: a text field or textarea takes the text, a `<select>` the option's
visible text (or its value), a checkbox `"true"` or `"false"`, a radio `"true"`. The page sees
what a person would produce: `input` and `change` events, and a real click on a checkbox or radio.
A text field is set through the element's own value setter, so frameworks that track it (React's
controlled inputs) see the change. All the fields must be on one tab. It stops at the first field
that cannot take its value -- disabled, read-only, an option the select does not have, a number
field given text -- and the error names the field by position and ref, and says how many before it
were filled.

### Clipboards

Every agent has a clipboard of its own, and nothing an agent does reaches the system clipboard --
the one the user and every other program share. Chrome has no clipboard per tab or per extension,
so the extension keeps one per agent: per session (MCP server) and agent name, exactly like the
agent's tab group, or the session's shared one when no name was given. It lives in the extension's
memory only, is never written anywhere, and is emptied when the agent lets go of its last tab, when
its server exits, and when the user pauses the bridge.

Three things use it:

- **Copy, cut and paste keys.** `browser_press_key` with Control or Meta and C, X or V (and
  Control+Insert, Shift+Insert, Shift+Delete; Control/Meta+Shift+V pastes without formatting) is
  answered from the agent's clipboard instead of being sent to Chrome as a key. The reply carries
  what happened under `clipboard`.
- **`browser_clipboard`.** `write` puts `text`, `html` and/or files (`paths`, absolute, read by the
  server exactly as for `browser_upload`) on it; `read` returns it; `clear` empties it; `copy` and
  `cut` take the selection, or with a `ref` that element's contents; `paste` pastes into the focused
  element, or into the `ref`, with `plain: true` for text only. Text and HTML may be at most 512 KiB
  together in one write (Chrome accepts at most 1 MiB in one message from the server); larger text
  goes in a file.
- **The page's own copy and paste buttons.** In a tab an agent holds, `navigator.clipboard` and
  `document.execCommand('copy' | 'cut')` use that agent's clipboard. A page may use it only while
  one of the agent's own input commands on that tab is running and for 2 s after -- the moment a
  person's click would give it -- and is refused outside it, as a page without clipboard permission
  is. A reply says when the page wrote or read the agent's clipboard (`page_clipboard`). When the
  tab is handed back the page gets the browser's own functions again.

A copy is what a real copy is: the page's `copy` event runs first, and data a page puts there (a
"read more" footer, rich formats) is what is copied; otherwise the selection is, as text and HTML.
Nothing selected leaves the clipboard as it was, and a password field gives nothing. A paste is what
a real paste is: a `paste` event carrying `text/plain`, `text/html` and `File`s -- where nearly every
editor and every "paste an image anywhere" page reads one -- then, for an editable region whose page
did not take it, a `beforeinput` of type `insertFromPaste` with the same data. If the page took
neither, the text is typed in: whole into a text field, line by line with Shift+Enter elsewhere (a
plain Enter sends a message in every chat box). HTML only ever reaches the page's own paste handler,
which sanitizes it as it would a real paste. The reply's `taken_by` says which happened.

Copy, cut and paste by key work in whichever frame has the focus, of any site the origin policy
allows. Limits: the copy and paste buttons of a page inside a frame from another site do not reach the
agent's clipboard. A shell command an agent runs outside the browser (`Set-Clipboard`, `pbcopy`) still uses the system
clipboard; the MCP instructions steer agents to `browser_clipboard` instead. On Linux, selecting
text still sets the primary selection, as every selection in Chrome does. A clipboard does not
survive the extension's service worker restarting.

### Uploads

`browser_upload` gives a page local files as the user's own picker would: the page receives real
`File` objects and runs its own handlers. It can reach the page three ways:

- **A picker the page opened.** While one of the agent's input or navigation commands is running,
  and for 2 s after, a file picker the page opens on that tab is caught instead of shown -- an
  `<input type="file">` and `showOpenFilePicker` alike -- and the command's reply says so in
  `file_chooser`. `browser_upload` with `paths` and no `ref` then fills it. This is the only way to
  reach an input a script creates and clicks without adding it to the document, which no ref could
  name. A `showOpenFilePicker` answer is a read-only file handle. Pickers of the frames in the page are
  caught as well: `file_chooser` then has the `frame_id`, and the files go to that frame. A `frame_id` passed
  without a `ref` has to be that of the picker that is open, or nothing is assigned. Of a picker in a frame
  the origin policy blocks the reply says only `blocked_by_policy: true`.
- **A ref to the input, or to the control that opens it.** Nearly every page hides the real
  `<input type="file">` behind a styled button, label, or menu item, so either may be named. Hidden
  inputs are listed in the snapshot as `filechooser "name" [ref=eN] (hidden)`. A control with several
  file inputs in scope is refused rather than guessed at. The input gets the files and its `input`
  and `change` events.
- **A ref to a drop zone.** An element with no file input near it gets the files as a drag and drop.
  If it does not accept the drag, the call fails rather than report an upload nobody saw.

The reply lists the `files` delivered (name, size and type) and how: `delivered_by` is `input`,
`drop` or `picker`. `page_cleared_input: true` means the page's own handler took the files and
emptied its input, as many upload widgets do; the files were delivered, and an empty input afterwards
is not a failed upload.

A file can be up to 2 GiB, or what `CHROME_CONTROL_MCP_UPLOAD_MAX_MB` sets (whole MiB, 1 to 8192); a
larger one is refused before any of it is sent, saying so. How it gets to the page depends on what
Chrome lets the extension do:

- **Chrome opens the file itself**, where "Allow access to file URLs" is on for the extension (under
  Details in `chrome://extensions`). It takes about as long for a video as for a letter: 300 MiB
  took a tenth of a second. The page has files of up to 32 MiB in one upload as copies, and larger ones as Chrome gives
  it any file the user chooses: read from the disk when the page reads them, so changing or deleting one
  before the page is done with it is an error in the page.
- **In pieces**, where that is off, which it is after an install from the Chrome Web Store until the user
  turns it on; where `CHROME_CONTROL_MCP_UPLOAD_ROOTS` is set; and where Chrome does not see the same
  disk as this server, as a Snap or Flatpak package may not. Each piece goes straight from the disk
  into the page that will use it, so neither this server nor the extension holds the file whole. Delivery
  runs at the pace of Chrome's extension debugger channel -- measured at 2 to 8 MB/s -- so a 390 MB
  video takes one to three minutes, and the call holds this server meanwhile, as every call does; a client
  that times calls out sooner than that needs a longer timeout for large files. The first slow upload
  says how the user can have the fast way.

If the page navigates
or the tab is let go while a file is arriving, nothing is assigned and the reply says why. An
extension older than 1.11.0 carries at most 16 MiB a file, and a larger file is refused with a note
to reload it; files put on a clipboard (`browser_clipboard`) are held whole and stay at 16 MiB.

More than one file needs an input or picker that takes several. A folder named in `paths` is sent as
the files in it; a page that opens a folder picker of its own (`showDirectoryPicker`) is told that is
not supported, and nothing is assigned. Outside the command window above
nothing is caught, so the user's own clicks on an upload button open the ordinary dialog, even in a
tab the assistant holds. The window exists because Chrome cancels a file dialog in a tab that is not
the active tab of its window and shows one over the user's work when it is (measured on Chrome
153). See [`SECURITY.md`](SECURITY.md#uploads) for the limits and `CHROME_CONTROL_MCP_UPLOAD_ROOTS`.

### Controls the page wires up itself

A real page builds most of its controls out of plain elements: a `<div>` with a click handler, a
card that is clickable because it is styled `cursor: pointer`. None of that reaches the
accessibility tree -- those arrive as `generic` with no name and nothing saying they can be acted
on -- so a snapshot built from roles alone shows the model scenery where the page has a button.

The capture reads three signals out of the DOM snapshot it already takes, and an element that has a
box and matches one of them earns a ref with the reason attached:

| Flag          | What it means                                                                                   |
| ------------- | ----------------------------------------------------------------------------------------------- |
| `(clickable)` | Chrome's own `isClickable`: a click handler, whether inline or added with `addEventListener`    |
| `(hoverable)` | the element carries a pointer handler attribute (`onmouseenter`, `onpointerdown`, and the rest) |
| `(pointer)`   | its computed cursor is `pointer` and its parent's is not                                        |

`cursor` is an inherited property, which is why the parent is part of the last rule: a card and
everything drawn inside it all compute `pointer`, and the ref belongs on the card. An element laid
out to nothing gets no ref however it is wired -- there is nothing to aim at.

These flags are descriptive. A ref is a ref: `browser_click`, `browser_hover` and the rest take
them exactly as they take a button's.

## Tabs and windows

- `browser_tabs`
- `browser_select_tab`
- `browser_new_tab`
- `browser_close_tab`
- `browser_group_tabs`
- `browser_ungroup_tabs`
- `browser_windows`
- `browser_window`
- `browser_release`

## Inspection and synchronization

- `browser_frames`
- `browser_wait_for`
- `browser_get_value`
- `browser_get_attribute`
- `browser_box`
- `browser_focus`
- `browser_reveal`
- `browser_console`
- `browser_network`

### Iframes and `frame_id`

`browser_frames` lists the main frame, the subframes that share its process (those of the page's own
site), and the out-of-process iframes (OOPIFs) of other sites, with the frames inside them
(`frame_id`, `parent_frame_id`, `url`, `origin`, `name`, `cross_origin`, `oopif`). A frame the origin
policy blocks is listed with `blocked_by_policy: true` and without its `url` and `name`. One too busy to
say which frames are inside it has `unanswered: true`, and those are missing from the list. Snapshots
also mint `[ref=eN]` handles for `<iframe>` elements so agents can inspect or scroll a frame's bounding
box before entering it.

A snapshot or a find of the page shows all of these where they stand, frames inside frames too, so a
button in a payment frame is found and clicked like any other. A frame the origin policy blocks is
left out and counted, with every frame inside it and whatever is written into it (`srcdoc`,
`about:blank`, a sandbox). One smaller than 10 pixels either way is passed over as a tracker, one that
does not answer in time is named as left out, and the words of one that nobody can see are marked
`(invisible)`.

What an action reports covers the frames as well: `changes` counts what changed in those shown in the
page, and names the element inside a frame that took the focus. A `browser_wait_for` with `text`
alone looks in the page and in every frame shown in it that the policy allows; one with a
`selector`, an address or a `frame_id` is about the page, or that frame, alone. A wait in one frame
follows it to its next page, and ends when it was to though the frame is too busy to answer. Text is not
said to be gone (`absent: true`) while a frame that may show it does not answer. A wait that runs out,
for text or for its absence, names the frames that did not answer in `unanswered_frames`: the text may
be in one of those.
`browser_read` reads one document and names the frames it left out.

Pass `frame_id` to `browser_snapshot`, `browser_read`, `browser_wait_for`, `browser_scroll`,
`browser_press_key`, or `browser_upload` to inspect or drive a specific subframe. Element refs
minted from a subframe snapshot carry their owning `frame_id` automatically: subsequent ref-based
actions route to that frame without repeating `frame_id`, per-frame refs stay valid when switching
between frames on the same tab, and cross-frame drags, form fills, or mismatched `frame_id` values
are refused. A ref to something in a frame stops working when that frame loads another page.
`browser_scroll` with a `frame_id` turns the wheel in the middle of that frame. Wherever the wheel
turns over a frame it is the frame's, and the reply says what moved in there, with its `frame_id`; a
frame with nowhere left to go lets what is around it have the wheel, be it a box that scrolls, another
frame or the page, and `page_scrolled` says how far that moved. It says so for a `ref` or a `frame_id`
in a frame within frames too. Over a frame the origin policy blocks, a `note` says only that.

### Automation options and open Shadow DOM

- `browser_wait_for` supports `any` (first-matching condition array), `visible` (wait until a ref
  or selector is laid out and visible), `url_regex` (ReDoS-guarded), and `response_url` /
  `response_status` network response waits. A condition that is known without asking the page, such as a
  response, is told of though the page is too busy to answer the others in `any`. It looks again as soon as
  the page changes, in its frames as well, and about five times a second besides, for what no script changes,
  such as an animation.
- `browser_scroll` supports horizontal `left` / `right` scrolling and `to: "top" | "bottom"`.
- `ControlOrMeta` in `keys` and `modifiers` is Command where the browser runs on macOS and Control
  anywhere else, as in Playwright: `ControlOrMeta+A` selects all on every system, while `Control+A`
  on macOS goes to the start of the line.
- `browser_press_key` accepts `state: "press" | "down" | "up"` for held modifier/key flows, and
  `browser_type` accepts `delay_ms` for keystroke pacing.
- `browser_upload` takes a folder in `paths` as it takes a file: every file in it is sent.
- `browser_download` supports `action: "download" | "list" | "wait"` for starting downloads and
  following them.
- `browser_emulate` takes `color_scheme`, `reduced_motion`, `media` (`screen` or `print`), `offline`,
  `network_preset` (`slow_3g`, `fast_3g`, `4g`, `offline`, `none`), and `cpu_throttle` (`1..20`).
- `browser_print` exposes `landscape`, `scale`, `paper_width`/`paper_height`, margins,
  `display_header_footer`, `header_template`/`footer_template`, `page_ranges`, and
  `prefer_css_page_size`.
- `browser_console` adds `source` (`console`, `exception`, `browser`) and multi-frame stack traces;
  `browser_network` adds `request_id` (one request in full, with a bounded response preview),
  `url_contains`, `failed_only`, `method`, and `resource_type`. The list is oldest first and goes back
  past the last navigation, but Chrome drops a page's response bodies once it is left: asking for
  one then says so, with the `newest_request_id` for the same address if there is one.
- `browser_read`, `browser_wait_for`, hidden file input discovery, and DOM mutation tracking pierce
  open Shadow DOM roots automatically.

All 60 tools publish MCP `annotations` (`title`, `readOnlyHint`, `destructiveHint`,
`idempotentHint`, `openWorldHint`), emit `notifications/progress` when the client provides
`_meta.progressToken`, and honor `notifications/cancelled`. The server speaks MCP `2026-07-28`, the
revision without a handshake, and `2025-11-25`, `2025-06-18`, `2025-03-26` and `2024-11-05` with one.

### What the page said, and what it fetched

`browser_console` reports the page's own console messages, its uncaught exceptions and unhandled
rejections, and what the browser said about the page -- a blocked mixed-content load, a CSP
violation, a subresource that failed. That last group never reaches the page's console API, so
without it a page that simply does not work gives no reason why. What Chrome still has of the time before
the session attached to the tab is in it too: the errors a page threw as it was opened, say. It covers the page and the frames that
share its process; for a frame of another site the failed requests are in `browser_network`.

A message of a frame from another site carries its `frame_id`. Its errors do not add to the
`console_errors` an action replies with, unless the action was done in that frame: an advertisement
throws whenever it likes.

Read it when an action appeared to do nothing. A click that changed nothing usually threw, and
until this existed nothing in the toolset could see that.

`browser_network` reports the requests the page made: method, URL, resource type, status, MIME type, and
the milliseconds until the response arrived. A request
that never got a response carries the browser's error text instead of a status, because a transport
failure has no status and reporting `0` would read as a server answering `0`. `failed_only: true`
narrows to failures and `4xx`/`5xx`.

Chrome tells of a request as it is made, to whoever is attached to the tab, and never again. A tab the
session opens is attached to while its page loads, so little escapes; what did, and all that a tab taken over
later had asked for, is in the page's own account of its loading and comes from there, with `earlier: true`.
Such an entry has no `request_id`, so no headers or body, and no method; no status when the server of another
site keeps that to itself; of a redirect it has only where it ended; and one whose answer the page never
read is not in that account at all. A request that was under way at the time has `earlier` and everything but
the method, and is of type `Other` if the page never read the answer. `browser_wait_for` with `response_url` finds them as well.

A redirect is two hops under one request id, and both are logged: the hop that redirected carries
its own status (302) and `redirected_to`, and the request it landed on is its own entry. Without
that, a form POST that redirects appeared only as the GET which followed -- the opposite of what
the tool is for.

Under an origin policy both tools leave out, and count as `blocked_by_policy`, what a blocked frame
logged or asked for, whatever address the request went to, and what a blocked page before this one
did; asking for such a request by its `request_id`, or waiting for its `response_url`, gets nothing
either. The question a browser puts to a server before a cross-origin request (`OPTIONS`) goes with the
request it is for. A redirect from an allowed address to a blocked one has `redirected_to_blocked: true`
in place of `redirected_to`. What the browser itself says about a request is of the frame that made it.
Its other lines name no frame, so they are judged by the addresses in them, those of the scripts behind
them included. Where Chrome does not say which of the frames that share a process it was, as when a script
throws something that is no `Error`, the entry is told only if all of those are allowed. An entry of a
frame that is gone, whose document had no address of its own (`about:blank`, say), is left out and counted
too.

An entry is written when the response arrives, not when the body finishes loading. That is
deliberate, and both reasons were measured: the document's own request completes the navigation it
caused, and the navigation drops anything still awaiting a response -- so waiting for the body lost
the single most useful entry in the log every time. And a `fetch()` whose body is never read never
finishes loading at all, so it would sit in flight for the life of the session. `ms` is therefore
what the server took, not what the body cost to stream.

Requests of a frame from another site carry its `frame_id`. They are not part of what
`browser_wait_for` `network_idle` waits for, since an advertisement can go on asking for ever, and when
there are too many entries they make way before the page's own. Such a frame is attached to as it comes, and
its first few can be `earlier` ones too, unless a `browser_route` rule is in place, which holds the frame
until it is.

Both are per-tab rings with a hard cap, because every field in them is written by the site. Each
reply says what it left out in two different senses, and they mean different things:

- `omitted` -- entries this reply did not carry, because `limit` was smaller than the buffer.
- `dropped` -- entries the buffer itself discarded to stay bounded.

An empty list with `dropped: 0` is silence. An empty list with `dropped` above zero is lost
history. `browser_network` also reports `in_flight`, so an empty list is not mistaken for a page
that asked for nothing when it is still waiting.

### How fast a page is

`browser_performance` loads the tab's page anew and says how that went: the times a visitor notices, and what
each is owed to. With `action: "start"`, and `"stop"` once the page has been used, it measures that instead.

| In the reply             | What it says                                                                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `metrics`, `ratings`     | First byte, first and largest contentful paint, document ready, load, layout shift, blocking time and, of a page in use, interaction to next paint; and how web.dev rates them |
| `largest_paint`          | The element, its picture, and the four parts its time is made of: first byte, until the picture was asked for, its download, until it was drawn                                |
| `layout_shifts`          | The largest of the worst run, each with the element that moved                                                                                                                 |
| `interactions`           | The slowest clicks, taps and keys: how long until the handlers ran, how long they took, and how long the page then took to draw                                                |
| `main_thread`, `scripts` | What the thread was at, its longest tasks, and which script and function each is owed to                                                                                       |
| `network`                | What held up the first paint, the slowest and the largest requests, and what each host sent                                                                                    |

The numbers are Chrome's own, from the trace its DevTools draws a recording from, and only the worst five of
each kind are named. The live suite holds them against what the page measures of itself: the paints, the
load and an interaction agree within 10 milliseconds, and the layout shift within a thousandth.

- **The cache is passed over**, as on a first visit; `keep_cache: true` measures a return. `browser_emulate`'s
  `cpu_throttle` and `network_preset` hold while a page is measured.
- **Nothing of ours is drawn into the page meanwhile.** The control frame would be the first thing painted on a
  page that comes up empty: on one that shows its first words after 0.7 seconds, Chrome gave 0.1 seconds, and
  the frame's badge as its largest paint.
- **`save: true`** writes the trace beside `browser_print`'s PDFs, for the Performance panel of DevTools.
  It names nothing of other tabs, and is not written when a frame's origin is blocked.
- What frames of other sites compute goes on in processes of their own, and is not in the main thread's numbers;
  their requests are in `network`. Workers' are not.
- A tab is measured once at a time, and Chrome takes one trace at a time in the whole browser.

One measurement is one visit. Times differ from load to load, so compare several before calling a change an
improvement.

### What a page keeps in memory

`browser_performance` with `action: "memory"` counts what the page holds on to once Chrome has collected the
garbage, and says what has come on top since the last look at the same document. So a leak is found by looking,
doing the thing that is suspected, such as opening a dialog and closing it, a few times over, and looking again:
what grows by as many as it was done is not let go of.

| In the reply                                | What it says                                                                                               |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `heap_mb`                                   | What the scripts of the page's process keep                                                                |
| `nodes`, `listeners`, `documents`           | How many of each there are, in the page or not                                                             |
| `objects`, `classes`, `built_in`            | All objects, and the ten classes with the most: the page's own, and the browser's                          |
| `detached`                                  | Elements in no document that a script still holds, with all that is in them, by their outermost element    |
| `since_last_look`                           | The difference of each, and the classes and elements there are more of                                     |
| `objects_not_counted`, `frames_not_counted` | Why there are no classes, and how many frames were left out: of other sites, blocked, or not to be counted |

- **Nothing on the page changes, and none of its code runs.** A page that has replaced what counting uses, such
  as `Map.prototype.set`, would be handed every object there is by it. Its objects are not counted then, and
  the reply says so.
- **What a page logs, Chrome keeps**, watched or not: the last thousand messages and all that was in them. The
  look has Chrome drop that first, or whatever is logged would seem to leak. `browser_console` still has the
  messages; a console that is opened later does not.
- The page stands still meanwhile: for a tenth of a second or two as a rule, for one to three seconds with a
  million objects. A heap over 1 GB is told by its size alone.
- The first action in a page adds some built-in functions of its own, so compare from the second time on.
- **`save: true`** also writes a heap snapshot, which says who holds what, for the Memory panel of DevTools.
  Chrome gives one to whoever started it and to no extension, so this takes a
  [separate browser](#a-separate-empty-browser): `profile: "clean"`. All text the page has is in that file.

### What is wrong with a page

`browser_audit` looks at the page as it is now, menus and dialogs that are open included, and says what is
wrong with it. It reloads nothing and changes nothing.

| `only`          | What is checked                                                                                                                                                                                                                   |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `accessibility` | The rules of [axe-core](https://github.com/dequelabs/axe-core), the ones Lighthouse uses, in the page, its shadow roots and its frames: WCAG 2.0 to 2.2, A and AA, and axe's best practices. `level: "AAA"` adds those of AAA     |
| `search`        | Title, description, status, whether the page may be indexed (robots meta tag, `X-Robots-Tag`, robots.txt), robots.txt itself, links a crawler cannot follow or whose words say nothing, canonical address, translations, JSON-LD  |
| `practices`     | HTTPS and mixed content, doctype, charset, viewport, pictures that did not load, are out of shape, too coarse or far too large, errors in the console, and the headers against injected scripts, framing, sniffing and downgrades |
| `issues`        | What Chrome's own Issues panel has: deprecated calls, blocked cookies and requests, policy violations, broken forms, quirks mode                                                                                                  |

Without `only` it is all four. Of each thing wrong the reply has the rule, what it asks, how many elements
break it and the first three, by selector and in words; `rule: "image-alt"` lists up to 50 of one rule.
`check_by_hand` is what axe could not settle, such as text on a picture. How many rules hold is a number.

- **No score.** Lighthouse makes one from weights of its own; here the list is what counts. The live suite has
  the page run axe itself and holds the two outcomes against each other, rule by rule and number by number.
- **A frame whose origin is blocked is not looked into**, and counted in `frames_blocked_by_policy`;
  `frames_not_checked` counts those that gave no answer. Selectors of an element in a frame go with `in_frame`.
- **The extension asks the site for robots.txt**, without cookies. Nothing else is asked of anyone, and nothing of
  the page leaves the computer.
- The security headers come with the page, so `not_checked` says when it had come before the session
  was attached to the tab, as it can in a new one when the server is on the same computer. `browser_reload`
  first, then.
- Speed is `browser_performance`'s. What a page looks like on a phone is audited after `browser_emulate`.

An audit finds what a program can: 57% of WCAG issues on average, by the word of axe-core's makers. It can tell
that a label is there, not that it makes sense.

### Blocking requests, or answering them

`browser_route` puts a rule on one tab: `action: "block"` fails the requests it matches, as an ad
blocker would, and `action: "respond"` answers them with a `status`, `body`, `content_type` and
`headers` of the caller's, without the server being asked. It shows a page failing, waiting on nothing,
or holding data that is hard to arrange, without touching the server.

```json
{
  "action": "respond",
  "url": "*/api/orders*",
  "status": 503,
  "body": "{\"error\":\"busy\"}"
}
```

- `url` is the whole address, where `*` stands for anything. `method` and `resource_type`
  (`document`, `stylesheet`, `image`, `media`, `font`, `script`, `xhr`, `fetch`, `eventsource`,
  `manifest`, `ping`, `other`) narrow it, and `times` ends it after that many uses. The newest rule that
  matches decides.
- Rules are about requests made from then on, so a page that is already loaded needs `browser_reload`.
  They hold across navigation, in frames of other sites and in web workers, until `action: "clear"`
  (one `route_id`, or all), or until the tab is released. `action: "list"` shows them with their `hits`.
- **Documents and scripts are never answered, only blocked**, and an answer cannot be HTML or JavaScript,
  set a cookie, or redirect. Any of those would run code as the site, with the user's sign-in, which is
  what [the next section](#why-there-is-no-javascript-evaluation-tool) rules out. A rule that would have
  answered one counts it in `not_answered`.
- A request to another site is answered along with its CORS preflight, and never reaches that server.
- `browser_network` marks what a rule dealt with as `routed: "answered"` or `"blocked"`, and says how
  many rules (`routes`) the tab has: with several agents on one tab, another may have set them.
- While a tab has rules, Chrome's cache and the site's service worker are passed over in it, or they
  would answer first. What a service worker or a shared worker asks for on its own, a WebSocket, and a
  tab the page opens are outside the rules.

### Why there is no JavaScript evaluation tool

An arbitrary-JavaScript tool would void most of the defenses in [`SECURITY.md`](SECURITY.md) in a
single call: it reads and writes storage outside the isolated world that verifies the live origin,
it redefines `window.confirm` past the dialog policy, it clicks without any of the freshness gating
that `[ref]` and coordinate actions require, `browser_navigate` refuses `javascript:` URLs and this
would be the same thing through another door, and it can delete the control frame and badge that
are the user's only on-page signal that a session is driving the tab.

It also cannot be made safe by narrowing it: there is no read-only `Runtime.evaluate`, so a
"read-only eval" would be a promise the code could not keep. `browser_console` and
`browser_network` answer what evaluation is usually reached for. `browser_js_click` remains the
one narrow escape hatch, for an element that will not take a real click.

## Browser state and advanced operations

`browser_cookies` returns cookie values except those of `HttpOnly` cookies, which are withheld with a
count unless the call passes `include_values: true`: they are mostly sign-ins, and a page's own
scripts cannot read them either. The text in a password field is never returned, only its length, nor
is the copy of it that some pages keep in the field's `value` attribute.

- `browser_emulate`
- `browser_print`
- `browser_performance`
- `browser_audit`
- `browser_permission`
- `browser_storage`
- `browser_cookies`
- `browser_download`
- `browser_record_start`
- `browser_record_stop`
- `browser_http_auth`
- `browser_route`

## Recording

`browser_record_start` records one tab -- the one `tab_id` names, or the session's current tab -- to
a `.webm`; `browser_record_stop` ends it and returns where it was saved. Video only -- no audio is
captured.

The video keeps the viewport's own shape. `resolution: "standard"` (the default) fits it within
1280×800; `"full"` records the device's own pixels, at a higher JPEG quality per frame. The reply
gives the frame size chosen. If the page changes shape mid-recording, later frames are fitted into
the first frame's size on black rather than stretched.

The video never comes back through a tool reply. The bridge is one command, one reply, with hard
caps on the reply (16 MiB for a screenshot, 8 MiB for text), so a recording of any length could not
fit. Stop returns a path, the way `browser_download` does.

Beside the video it writes `<name>.timeline.json`: every command that ran while recording, with its
id, its name, its offset in milliseconds, and the DOM generation at that moment. That is the
machine-readable half -- what drove the page, lined up against the frames that show it.

Two rules, both refusals rather than silent substitutions:

- **A second start for a session is refused.** Restarting would discard the first recording with no
  way to tell it had happened.
- **Changing the current tab is refused while recording.** A recording follows one tab, and ending
  it because the operator changed tabs would lose the video to an action they could have done in the
  other order. `browser_select_tab`, `browser_new_tab`, and `browser_window new`/`focus` all refuse;
  `browser_window close` does not, because it does not retarget the session. Calls that name another
  held tab with `tab_id` still work, and do not move the recording.

If the recorded tab's debugger attachment ends -- the tab closes or is released, the user takes it
back, DevTools opens, the relay drops -- or the session ends, the recording is **discarded**, not
finalized. The frames stop arriving and the encoded bytes cover only part of what was asked for, so
writing them out would hand back a file that looks complete and is not. A session that is recording
is never stood down for idleness.

Frames come from the DevTools protocol, not `chrome.tabCapture`; see
[SECURITY.md](SECURITY.md#recording-is-not-an-escalation) for why, and for what the `offscreen`
permission does and does not grant.

## Coordinates, display scale, zoom, and pinch

A screenshot is the visual viewport -- the part of the page on screen -- and its origin is the
visual viewport's. Chrome captures it in device pixels: one CSS pixel spans
`devicePixelRatio × pinch scale` of them, where `devicePixelRatio` is the display's scale (a Windows
125% setting, a Retina panel, a Linux fractional scale) times the browser's zoom. A presentation is
that capture untouched; a view shrinks it to one image pixel per CSS pixel (so a pinch still
magnifies it), and further if its long edge would pass 1,568.

- `browser_click_at`, `browser_hover`'s `x`/`y` and `browser_drag`'s `from_x`/`from_y`/`to_x`/`to_y`
  are pixels of the most recent view screenshot of that tab, and may be fractions: a wide viewport's
  view is smaller than its CSS pixels, and a zoom shows detail between view pixels. They are bound
  to that image: if the page scrolls, zooms, pinches, resizes, reloads, or navigates in between, the
  call is refused rather than converted against a render the pixel no longer names.
- `browser_box` reports the element's CSS geometry and `screenshot_center`, the same point in view
  pixels to a tenth -- ready for `browser_click_at` at any scale, zoom, or pinch.
- `browser_click` by `[ref]` aims at the center of the element's box, and when something covers the
  center it tries points around it, as a user clicks the part of a button they can see. A macOS
  overlay scrollbar, which shows over the page's edge while the page scrolls, is given up to a
  second to fade. If no point of the element takes a click, the call is refused and says so.
- `browser_scroll` replies once the scroll has come to rest, with `scrolled`, how far the content
  actually moved -- a wheel scroll is animated and is still moving when the event is acknowledged.
  A scroll that moved nothing is reported with the two things that tell its causes apart: `hit`,
  the element the wheel landed on, and `room`, how far the scrollers under that point could still
  travel that way when it was dispatched. `scrolled` 0 with `room` 0 is an edge already reached;
  `scrolled` 0 with room left means the wheel never reached the scroller, which is a fault worth
  reporting rather than an answer.
- `browser_screenshot` with `full_page: true` captures the whole document, rounded up to Chrome's
  whole-DIP clip. On a pinch-zoomed page it is refused: capturing beyond the viewport resets the
  pinch and moves the page, and nothing can put the pinch's offset back.

An operating-system screen magnifier (macOS Zoom, Windows Magnifier) does not affect any of this:
it magnifies the composited screen, while every coordinate here is a page coordinate, captured from
the page's own compositor and dispatched back to it.

## Extension preparation

- `browser_extension_install`
- `browser_extension_uninstall`
- `browser_extension_status`

`browser_extension_install` registers the per-user native messaging host -- for both builds of the
extension, the unpacked one and the Chrome Web Store one -- and returns the folder to load unpacked
from `chrome://extensions`. Adding the extension is a one-time manual step for the person at the
keyboard, and no tool here can do it: branded Chrome 137 and later ignore `--load-extension`, and an
install from the [Chrome Web Store](https://chromewebstore.google.com/detail/mbkacllnbffbadcajpkkpelifdkfgcbd) is the user's own click too. An assistant should
report the folder and the clicks, or the store listing, rather than search for a way around it. `browser_extension_uninstall` removes that host
registration; Chrome extension removal remains manual. No private key or packaged extension is
used.

`browser_extension_status` reports what is on disk -- the folder, the native-host registration, the
pinned ID (`extension_id`) and the Chrome Web Store build's (`store_extension_id`) -- and, under `running`, what Chrome is actually running beside this server: `connected`,
`connections` (how many times a browser has attached), `server_version`, `extension_version` and
`installed_version` (null when not said: older than 1.9.0), and `notice`, the same advice the first
reply on a connection carries, empty when everything agrees -- all of the newest connection -- and
`profiles`, one entry per connected Chrome profile with its `name`, `email` (null when not signed
in), versions, `notice` and whether it is a [separate browser](#a-separate-empty-browser) of this
server's (`separate_browser`). The versions outside `profiles` are those of the user's browser where one
is connected.

`browser_extension_uninstall` reports whether it actually removed anything. Removing a registration
that was never there succeeds at the system-call level on both platforms -- a missing key and a
missing file are not errors -- so a reply of "Browser extension bridge unregistered" means a
registration was found and removed, and "Nothing to unregister" means the machine was already in
that state and nothing was changed.

## Updating this server

- `browser_update_status`
- `browser_update_check`
- `browser_update_apply`

`browser_update_status` answers where this build is installed and needs no network.
`browser_update_check` asks GitHub which release is newest. `browser_update_apply` installs it.

A running executable cannot be overwritten on Windows, so the update never tries. Each version is
installed into `<root>/versions/<version>` and a `current` link -- a directory junction on Windows,
a symbolic link elsewhere -- is repointed at it. Nothing the operating system has locked is
touched, and the link can be repointed while a server launched through it keeps serving.

Everything outside this program names a path under `current`: the MCP client's command, Chrome's
unpacked-extension folder, and the native-messaging registration. None of them changes when a new
version is installed.

A copy running from a build tree or an unpacked download cannot update in place, because the file
that would have to be replaced is the one executing. `browser_update_apply` moves such a copy into
the managed layout first and then installs the newest release on top of it. That move is the only
time the client's command path changes. `chrome_control_mcp --install` makes the same move from a
shell, without an MCP client. Neither ever moves `current` back: a build older than the version
already current leaves that version in place and says so, which is what keeps an editor that
installs its bundled build on every start from rolling an update back.

A new build takes effect when the MCP client next starts the server, so restart it. Chrome does not
reload an unpacked extension when its files change. From 1.9.0 on the extension reloads itself for
a newer installed copy, once no agent holds a tab and none has used it for 10 s; an extension older
than 1.9.0 cannot, so for that one update reload it at `chrome://extensions` (or restart Chrome).
Whenever the running extension, the installed copy and the server disagree, the first browser reply
on that connection carries one more text block saying which is behind and what to do, in any MCP
client, and a command an older extension does not know says the same. The extension and the server
must also speak the same bridge protocol: when a server speaks a newer one than the loaded
extension, the extension reloads itself once; otherwise every command is refused with a message
saying which side to update.

Install root, unless `CHROME_CONTROL_MCP_INSTALL_ROOT` names another:

| Platform | Root                                                 |
| -------- | ---------------------------------------------------- |
| Windows  | `%LOCALAPPDATA%\Programs\ChromeControlMCP`           |
| Linux    | `~/.local/share/ChromeControlMCP/app`                |
| macOS    | `~/Library/Application Support/ChromeControlMCP/app` |

The downloaded archive is checked against the SHA-256 published beside it in the same release. That
catches a truncated or corrupted download. It is not a signature: checksum and archive come from the
same origin over the same transport, and this project ships no signing key.

Unpacking uses the system `tar`, which reads both the zip shipped for Windows and the gzipped tar
shipped elsewhere. Windows 10 1803 and later include one.

## Read-only profile

`CHROME_CONTROL_MCP_SECURITY_PROFILE=read_only` advertises 17 tools, 14 browser and 3 native:

- `browser_audit`
- `browser_box`
- `browser_console`
- `browser_extension_status`
- `browser_find`
- `browser_frames`
- `browser_get_attribute`
- `browser_get_value`
- `browser_network`
- `browser_read`
- `browser_screenshot`
- `browser_snapshot`
- `browser_tabs`
- `browser_update_check`
- `browser_update_status`
- `browser_wait_for`
- `browser_windows`

`browser_focus`, `browser_hover` and `browser_reveal` are absent because they change what the page
shows -- focus, hover state, scroll position. `browser_release` is absent because it closes tabs.
`browser_update_apply` is absent by design: it replaces the program on disk, which is a mutation
whatever the browser profile says. `browser_screenshot` is listed, but `purpose: "presentation"` is
refused: it writes a file. A view or a zoom works as usual.

The server also refuses non-read-only calls if a client invokes hidden tool names directly.
