# Browser servers in December 2026: where this one stands, and what was taken from the research

_Written 2026-12-26 for the work on `maintenance/health-and-benchmark`, against version 1.18.3. It replaces the market and literature parts of [the November study](browser-mcp-speed-and-token-efficiency.md), which stays as the record of what 1.12.0 was built on. Speed and pass rates are measured in [BENCHMARK.md](../BENCHMARK.md), not here._

Much of the November picture is out of date. Playwright MCP and agent-browser now answer an action with the lines it changed. The Model Context Protocol has a revision without a handshake, which Claude Code already asks for first. Qt 6.10, which this server was built with, has been out of support since April, with five network advisories open against it. And the question that study left open, whether several steps in one call and small diffs are worth having, has been measured by others.

Reading the rivals' code and documents side by side with this project's showed three gaps worth closing at once: no way to send several steps in one call, no way to block or answer a page's requests, and no diff after an action. All three are in this release. It also showed gaps that stay open, listed [below](#what-others-do-that-this-does-not).

How to read the claims:

- **Read in code or shipped files**: the package, or the installed product's own files, was unpacked and read.
- **Documented**: the vendor says so. Not tested here.
- **Reported**: a user or a third party says so, usually in a public issue. Not tested here.
- **Measured here**: a run on our own machines, with the command in BENCHMARK.md.

## The field

| Server                           | Version read              | Tools by default (all)              | How it reaches a signed-in Chrome                                        |
| -------------------------------- | ------------------------- | ----------------------------------- | ------------------------------------------------------------------------ |
| Chrome Control MCP               | 1.18.3 and this branch    | 58 (core profile 23, read-only 16)  | Its extension, up to 8 profiles                                          |
| [Playwright MCP][pw]             | 0.0.88, December 17       | 25 (72)                             | An extension, or a debugging port                                        |
| [Chrome DevTools MCP][cdt]       | 1.17.0, December 17       | 38 (68)                             | `--autoConnect` on Chrome 144 or later, or a debugging port              |
| [agent-browser][ab]              | 0.45.1, December 15       | 36 (161)                            | A debugging port; `--profile` works on a copy                            |
| [BrowserMCP][bmcp]               | 2.5.0, November 12        | 1, which takes a script of commands | Its extension, paired by code                                            |
| [hangwin/mcp-chrome][hw]         | bridge 1.0.31, a year old | 27                                  | Its extension. [CVE-2026-102878][hwcve] is unfixed: any page can call it |
| [browser-use][bu]                | 1.0.12, December 8        | 4                                   | Attaches to the real Chrome by default                                   |
| [Claude in Chrome][a1]           | extension 1.0.124         | 22                                  | Its extension, signed in to a paid Claude plan                           |
| [OpenAI's browser extension][o1] | plugin 26.1218            | 2, which run JavaScript             | Its extension, from the ChatGPT desktop app only                         |

OpenAI's Atlas browser and ChatGPT agent mode are gone; the extension, the desktop app's own browser and the API's `computer` tool are what is left ([OpenAI][o10], [TechCrunch][o9]).

## What each can do

`Y` has a tool for it; `P` in part; `-` no tool found; `?` could not be settled by reading. Columns for Playwright, DevTools and agent-browser count the tools that must be turned on. Claude in Chrome's column is its shipped tool list and [its documentation][a1]; OpenAI's is the documentation inside its plugin and [on its site][o1].

| Capability                            | This | Playwright                        | DevTools | agent-browser                | Claude in Chrome                                  | OpenAI extension               |
| ------------------------------------- | ---- | --------------------------------- | -------- | ---------------------------- | ------------------------------------------------- | ------------------------------ |
| File upload                           | Y    | Y                                 | Y        | Y                            | P, 10 MB a call                                   | Y                              |
| Download, and wait for it             | Y    | P                                 | -        | Y                            | -                                                 | Y                              |
| Content of iframes of other sites     | Y    | Y                                 | Y        | Y                            | reported unreachable ([1][g1a], [2][g1b])         | Y, a failure is [reported][g2] |
| JavaScript dialogs                    | Y    | Y                                 | Y        | Y                            | - ("block the extension", says its documentation) | Y                              |
| HTTP sign-in                          | Y    | P                                 | -        | Y                            | -                                                 | -                              |
| Drag                                  | Y    | Y                                 | Y        | Y                            | Y                                                 | Y                              |
| A clipboard of the agent's own        | Y    | -                                 | -        | P                            | -                                                 | Y                              |
| Cookies and storage                   | Y    | Y                                 | -        | Y                            | -                                                 | ?                              |
| Block or answer requests              | Y    | Y                                 | Y        | Y                            | -                                                 | ?                              |
| Several steps in one call             | Y    | Y, as code                        | -        | Y                            | Y                                                 | Y, as code                     |
| What an action changed, line by line  | Y    | Y                                 | -        | Y                            | -                                                 | ?                              |
| Console and network                   | Y    | Y                                 | Y        | Y                            | Y                                                 | P, network through CDP         |
| Print to PDF                          | Y    | Y                                 | -        | Y                            | -                                                 | -                              |
| Video of a tab                        | Y    | Y                                 | Y        | Y                            | GIF                                               | -                              |
| Emulate a device, CPU, network, place | Y    | P                                 | P        | P                            | window size                                       | P                              |
| Rules on which sites may be reached   | Y    | P, not a boundary by its own word | Y        | P, not over a debugging port | Y                                                 | Y                              |
| Several agents without collisions     | Y    | Y                                 | P        | P                            | Y                                                 | Y                              |
| Any MCP client, no account            | Y    | Y                                 | Y        | Y                            | -                                                 | -                              |
| Run JavaScript in the page            | -    | Y                                 | Y        | Y                            | Y                                                 | P, read-only                   |
| Performance traces, audits            | -    | P                                 | Y        | Y                            | -                                                 | P, through CDP                 |
| Heap snapshots                        | -    | -                                 | Y        | -                            | -                                                 | ?                              |
| Clean contexts, saved sign-ins        | -    | Y                                 | Y        | Y                            | -                                                 | ?                              |
| Tests or flows written from a session | -    | Y                                 | -        | Y                            | P, shortcuts                                      | ?                              |

No server has everything, and this one is not ahead on every row. It does 18 of the 23 in full, as many as agent-browser and more than Playwright (16), DevTools MCP (13) and, from their documents, OpenAI's extension (9) and Claude in Chrome (6). For the other five it has nothing, where agent-browser lacks one row and Playwright two. DevTools MCP is ahead for finding out why a page is slow and Playwright for writing tests; both of them and agent-browser start a clean browser by themselves, which this cannot. Rows are not of equal weight, and a `Y` does not say how well: that is what BENCHMARK.md measures.

### What others do that this does not

- **Run JavaScript.** Refused on purpose; [TOOLS.md](../TOOLS.md) says why. It is also the tool that [Zenity][zenity] used to turn an agent into a cross-site script.
- **Traces, Lighthouse, axe, heap snapshots.** DevTools MCP does these well, and can run beside this server.
- **Whole response bodies to a file, HAR.** Text bodies here are cut at 32,768 characters and binary ones are left out.
- **Clean contexts, saved sign-in state, starting a headless browser.** This server drives the browser that is there.
- **WebMCP**, tools a page offers to agents. Still an origin trial in Chrome, now extended to version 162, and no independent measurement of it was found. Worth another look when it ships.
- **Extra request headers, scripts at page start, matched CSS rules, virtual security keys.**
- **A model that watches for prompt injection.** Anthropic and OpenAI both have one and publish attack rates. This server has policies, not a classifier, and no measured rate.

`browser_route` has limits of its own: it does not see what shared and service workers ask for, web sockets, or tabs the page opens.

## What the papers say, and what was done with it

| Finding                                                                                              | Measured effect                                                                                  | Here                                                                     |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| Diffs carry an agent as well as whole pages do ([2604.01535][p1])                                    | 58.8% of tasks with diffs or with full history, 55.8% with neither; 13,670 against 39,011 tokens | `snapshot_filter: "changes"`                                             |
| Leaving out diffs after actions costs tokens ([2612.13801][p2])                                      | +15.8%                                                                                           | The same                                                                 |
| So does sending one action a call (the same paper)                                                   | +54.6%                                                                                           | `browser_batch`                                                          |
| ...and it costs success ([2606.10423][p3])                                                           | -9.7 points; steps from 7.2 to 9.9                                                               | The same                                                                 |
| Batches of refs do not work, since refs expire ([2612.13801][p2])                                    | Requests were not cut                                                                            | A batch step names its element in words, looked up when its turn comes   |
| Filling a form in one call ([2511.19477][p4])                                                        | 10 calls against 38                                                                              | `browser_fill_form`, since 1.15.0                                        |
| Repeating an action that did nothing is the largest single cause of failure ([2607.28367][p5])       | 29.5% of 122                                                                                     | `changes: {dom: "none"}`, which now covers what happens in frames too    |
| Locators that heal themselves pick another control ([2612.29633][p6])                                | 169 of 401                                                                                       | Not done. `target` lists the candidates and does nothing                 |
| One line for each element ([2612.13801][p2])                                                         | 0.73 of the tokens, the same tasks passed                                                        | The outline's form since 1.12.0                                          |
| Reading the tree through an extension costs more than through a port ([Computron][e1], one engineer) | 282 ms against 125 ms for 2,151 nodes                                                            | Not avoidable from an extension; BENCHMARK.md shows it on the large page |

Two claims of the November study were tested by its own later sources and changed. Screenshots do add to text for current models: 1.2 to 6.7 points ([2604.01535][p1]). And whether a compact outline helps depends on the model: the strongest did better on full HTML, a small one much worse (the same paper). It was wrong that no paper isolates diffs; that one did, in April.

It also advised taking over Playwright's rule of hiding what is behind an open dialog. Playwright took that rule back in 0.0.85. It was never built here.

## Security

Reading public incidents against this code found the following. Each of the first four has a test that fails when its fix is taken out.

- **The origin policy was asked once, before a command.** A page that redirected to a blocked site was shown in the reply; so was a blocked tab's title in a listing. It is asked again after every command now, and of every frame.
- **Sign-in secrets were readable without being asked for.** Values of `HttpOnly` cookies are withheld unless `include_values` is passed, and a password field gives its length.
- **Words that only an agent sees.** Text that is transparent, tiny, the color of its background or parked off the page is marked; Unicode tag characters are dropped.
- **A value could look like the outline's own notation.** Values are quoted.
- **PCRE2's compiler** has a stack write in the copy inside every released Qt ([GHSA-46fg-xrp3-pq67][pcre]). It is off.
- **Qt 6.10.0** had five advisories in the network module that the updater uses. The build moved to 6.12.1, a long-term release.

What other products were caught by and this one is not open to, for lack of the part that failed: a local web server any page can call (Playwright MCP's [DNS rebinding][pwcve], hangwin's [CVE-2026-102878][hwcve]), messages accepted from pages or other extensions ([Claude in Chrome][clbleed]), and allowlists that compare text instead of hosts ([browser-use][bucve]).

Not done, and worth a decision: blocking private network addresses (off by default, since testing on localhost is a common use), checking an update's build attestation and not only its hash, and holding back a send to another site once a secret has been read. The last has the best evidence of any defense that needs no model: attacks succeeded [0.88% of the time][guard], 0.67% when adapted to it, in its authors' own test. Detectors and markers do worse against an attacker who adapts: [one study][adaptive] beat 12 defenses, most of them over 90% of the time. Chrome's own documentation says that filtering by origin [cannot securely restrict][chromedbg] a debugger, so the origin policy is described as a guard on the agent and not as a wall around it.

## Protocol and platform

- **MCP `2026-07-28`** has no `initialize`; each request carries its version, and `server/discover` answers what the server can do ([changes][mcp26]). The server speaks it and the four revisions with a handshake in one process, and the official SDK's clients were run against both.
- **MCP `2025-11-25`** has bad arguments reported as tool errors, so that a model can correct them ([changes][mcp25]). Done.
- **Chrome 155's block on debugging under some enterprise policies** was [rolled back][chromedbg] and is off by default since.
- **Chrome ships a version every two weeks** now. The live suites run on 159; a scheduled run on Beta would give warning of a break and is not set up.
- **Clients cut replies at different sizes.** Codex is the tightest at 10,000 tokens; a full outline here is about 7,500.

## Benchmarks others have published

None was made by a party without a product in it. Browser Use compared MCP servers over 100 tasks, one run each, and found [no significant difference in score][buse]. Public agent benchmarks measure the model far more than the server, and are not sound enough to rank servers by: 15.3% of the failures in one audit [were not failures][p5], and nine of ten benchmarks could be [passed without doing the tasks][benchjack]. That is why BENCHMARK.md uses no model, and lets the page and its server judge.

What was not tested: Claude in Chrome was started and its tool list read (22 tools, 27,655 bytes), but its extension has to be signed in to a Claude account before it will drive a page. OpenAI's extension answers only to its own desktop app, and could not be run from a script. Statements about both in the tables above rest on documents and reports.

## Sources

Opened on 2026-12-26.

[pw]: https://github.com/microsoft/playwright-mcp
[cdt]: https://github.com/ChromeDevTools/chrome-devtools-mcp
[ab]: https://github.com/vercel-labs/agent-browser
[bmcp]: https://www.npmjs.com/package/@browsermcp/mcp
[hw]: https://github.com/hangwin/mcp-chrome
[hwcve]: https://nvd.nist.gov/vuln/detail/CVE-2026-102878
[bu]: https://github.com/browser-use/browser-use
[a1]: https://code.claude.com/docs/en/chrome
[o1]: https://learn.chatgpt.com/docs/chrome-extension
[o9]: https://techcrunch.com/2026/07/09/openai-is-shutting-down-atlas-but-its-ai-browser-ambitions-are-still-growing/
[o10]: https://help.openai.com/en/articles/11752874
[g1a]: https://github.com/anthropics/claude-code/issues/93123
[g1b]: https://github.com/anthropics/claude-code/issues/112747
[g2]: https://github.com/openai/codex/issues/40205
[zenity]: https://zenity.io/company-overview/newsroom/company-news/zenity-labs-exposes-the-full-scope-of-pleasefix
[p1]: https://arxiv.org/abs/2604.01535
[p2]: https://arxiv.org/abs/2612.13801
[p3]: https://arxiv.org/abs/2606.10423
[p4]: https://arxiv.org/abs/2511.19477
[p5]: https://arxiv.org/abs/2607.28367
[p6]: https://arxiv.org/abs/2612.29633
[e1]: https://www.thecomputron.com/blog/chrome-136-remote-debugging-default-profile
[pcre]: https://github.com/PCRE2Project/pcre2/security/advisories/GHSA-46fg-xrp3-pq67
[pwcve]: https://github.com/advisories/GHSA-6fg3-hvw7-2fwq
[clbleed]: https://thehackernews.com/2026/07/claude-for-chrome-flaw-lets-other.html
[bucve]: https://github.com/advisories/GHSA-4vv7-w5fq-6r65
[guard]: https://arxiv.org/abs/2603.23791
[adaptive]: https://arxiv.org/abs/2510.09023
[chromedbg]: https://developer.chrome.com/blog/debugger-enterprise-policy-restrictions
[mcp26]: https://modelcontextprotocol.io/specification/2026-07-28/changelog
[mcp25]: https://modelcontextprotocol.io/specification/2025-11-25/changelog
[buse]: https://browser-use.com/posts/best-mcp-servers-to-control-a-browser
[benchjack]: https://arxiv.org/abs/2605.12673
