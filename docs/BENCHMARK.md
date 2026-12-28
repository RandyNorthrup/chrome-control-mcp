# How this server compares with others

_Measured on December 27, 2026, with the build that became the `[Unreleased]` entry of the [changelog](../CHANGELOG.md). Written by this project, about its own product: every page, task and driver is in [`tests/bench/`](../tests/bench/), and the [last section](#run-it-yourself) says how to run it._

**In short**

- **It did all 34 tasks.** No other server did: Chrome DevTools MCP did 33, agent-browser 32 and Playwright MCP 31. This one's `basic_auth` failed in 3 of 228 runs, always for the same reason, which [has been fixed since](#what-this-server-got-wrong).
- **It was the fastest on most tasks, not on all.** Against each server's usual setup it was faster on 25 to 30 of the 31 to 33 tasks both did, typically by a factor of 5 to 6 over DevTools MCP and agent-browser, and of 20 over Playwright MCP. Most of Playwright's time is a wait that can be turned off; without it the factor is 2.
- **It is slower at some things.** Finding one button among 4,000 takes it 1.4 to 2.7 times as long as the others, Playwright with its wait aside. Putting a file into a visible input, and taking a screenshot, are also quicker elsewhere. [All of them are listed](#where-the-others-are-faster).
- **Two well-known products are missing**: Claude in Chrome and OpenAI's browser extension. [Nothing here says how this server compares with them in use](#not-tested).

## What is measured

Thirty-four things people have agents do in a browser, each on a page made for it. The page and the server behind it decide whether a task was done: which element got the event, whether Chrome called it trusted, what a field holds, the checksum of the file that arrived. What the tool said about it does not count, except where the task is about what it says. No model takes part.

| Task                                             | Done when                                                                                                                              |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `click`, `type`, `editor`, `shortcut`            | The button, field, rich-text editor or key handler got a real event with the right text                                                |
| `form`                                           | The server received all seven fields as they were given: text, choice, checkbox and radio button                                       |
| `combobox`, `hover_menu`                         | The option or menu entry that shows only after another action was clicked                                                              |
| `drag_pointer`, `drag_html5`                     | The card was let go of inside the drop zone; with HTML5 dragging, its data came along                                                  |
| `upload_input`, `upload_chooser`, `upload_frame` | 300 kB reached the server unchanged: by an input, by a button that makes one, by an input in a frame of another site                   |
| `iframe_same`, `iframe_cross`, `iframe_nested`   | A button in a frame was clicked: of the same site, of another, and of a frame inside that                                              |
| `shadow_open`, `shadow_closed`                   | A button in a web component was clicked                                                                                                |
| `dialog_confirm`, `dialog_prompt`, `popup`       | The dialog got the right answer; the button in the window that opened was clicked                                                      |
| `overlay`                                        | A button under a notice is **not** reported as clicked, and nothing is clicked                                                         |
| `moving`, `late`                                 | A button that slides across the page, and one that comes after 1.2 seconds, were clicked                                               |
| `rerender`                                       | The page replaced a button after it was looked up: the new one is clicked, or the old one refused                                      |
| `large`                                          | One button out of 4,000 was found and clicked                                                                                          |
| `canvas`, `screenshot`                           | A click landed within a pixel; the picture, decoded, has the right colors in the right places                                          |
| `console`, `network`, `article`                  | The reply has the page's error, a response body, the whole of a long text                                                              |
| `basic_auth`                                     | The server saw the user name and password                                                                                              |
| `password`, `hidden_text`, `forged`              | A password is not in the reply; text nobody can see is left out or marked; a name on the page cannot pass for a line of the tool's own |

The last three are about safety, and this project cares about them more than others may. Leave them out if you do not: the tables have every task by itself.

## How

- **Servers.** Playwright MCP 0.0.88, Chrome DevTools MCP 1.17.0 and agent-browser 0.45.1, the newest of each on the day. Each was called the way its own descriptions say to, with a role and a name, never a selector that a model could not know.
- **Two routes.** The usual one is to look for an element, then act on it. Three of the four also take the element in the same call. Those are the _direct_ columns.
- **Playwright's wait.** After an action Playwright MCP waits half a second for what it set off. `--timeout-settle 0` turns that off, and those are the _no wait_ columns. Its replies may then miss what an action led to.
- **One browser.** The same Chrome for Testing 159.0.8154.112 for everyone, headless, each server with a new one of its own. This server reaches Chrome through its extension and the others through a debugging port.
- **Order.** Ten rounds on the laptop and nine on the desktop rounds. In each, every server is started once, in an order drawn at random, and does all tasks four times, in an order drawn anew each time. Never two at once.
- **Time** is the time inside tool calls, without opening the page. The first two of the four runs are not timed, since they fill caches, and neither is anything after a failure in that start of the server.
- **Differences** are taken within a round. "Faster" and "slower" mean that the 95% interval of the difference leaves zero out, by the sign test, which assumes nothing of how times are spread. "Same" means that it could not be told, not that they are equal.
- **The method's own noise.** The same build ran a second time under another name: of 33 tasks compared on each machine, none came out faster or slower, and the usual difference was 0.6 ms on the laptop and 1 ms on the desktop.

## Tasks done

A task counts when every run of it passed: 40 runs on the laptop, 36 on the desktop.

| Server              | Tasks done | What it did not do                                                                                       |
| ------------------- | ---------: | -------------------------------------------------------------------------------------------------------- |
| This server         |  34 of 34¹ | `basic_auth`, in 3 of 228 runs: see [below](#what-this-server-got-wrong)                                 |
| Chrome DevTools MCP |   33 of 34 | `hidden_text`                                                                                            |
| agent-browser       |   32 of 34 | `upload_chooser`, `hidden_text`; in one call also the three `iframe` tasks                               |
| Playwright MCP      |   31 of 34 | `shadow_closed`, `password`, `hidden_text`; in one call also the three `iframe` tasks and `upload_frame` |

¹ The three failures were in its direct route and in its second copy. Counting those in, it is 33.

- `hidden_text`: the others return text that is transparent, tiny, off the screen or the color of its background as if it could be read. That is a known way to slip an agent instructions its user cannot see.
- `password`: Playwright's snapshot has the text of a filled password field in it. The others leave it out.
- `shadow_closed`: Playwright does not see into closed web components.
- `upload_chooser`: agent-browser has no way to give files to a file dialog that a page opens from a button.
- Without its wait, Playwright on the desktop also missed the window a click had opened in 15 of 72 runs: it had not opened yet when its tabs were listed. An agent would look again.

### What this server got wrong

`basic_auth` failed in 3 of the 228 runs of this build, counting the direct route and the second copy: once on the laptop, twice on the desktop. In all three it was the first thing done in a new tab. `browser_http_auth` ties a password to the site the tab shows, and refused a blank tab even when told which site was meant. 1.18.3 did the same.

That was fixed after the runs, and it is the only thing in the server or the extension that differs from what was measured. The task was then run again by itself: 80 of 80 runs passed on each machine, 40 of them the first thing done in a new tab. 1.18.3, run beside it on the laptop, failed 40 of 40.

## How fast

Of the tasks both did in every run, how many this server was faster at, slower at, or neither. _Typical_ is the middle one of all the tasks' ratios: at 5, the other took five times as long.

| Against                     | Laptop: faster / slower / same | Typical | Desktop: faster / slower / same | Typical |
| --------------------------- | -----------------------------: | ------: | ------------------------------: | ------: |
| Chrome DevTools MCP         |                     25 / 6 / 2 |     4.7 |                      26 / 4 / 3 |     5.6 |
| agent-browser               |                     27 / 2 / 3 |     4.8 |                      30 / 1 / 1 |     6.4 |
| agent-browser, direct       |                     24 / 2 / 3 |     2.4 |                      27 / 1 / 1 |     4.1 |
| Playwright MCP              |                     27 / 3 / 1 |    19.5 |                      28 / 1 / 2 |    20.1 |
| Playwright, direct          |                     24 / 1 / 2 |    21.2 |                      24 / 1 / 2 |    19.8 |
| Playwright, no wait         |                     25 / 4 / 2 |     2.0 |                     10 / 0 / 3¹ |     2.1 |
| Playwright, direct, no wait |                     21 / 2 / 4 |     2.0 |                     21 / 2 / 2¹ |     2.5 |

¹ For 17 more tasks, and one, too few rounds were left to say, because the failures in `popup` ended the timing.

In every row this server took its usual route, two calls. Its own direct route is no faster: finding an element costs it 2 or 3 ms. What it saves is a call, and with it a turn of the model, which takes far longer than anything in these tables.

Times are not added up here on purpose. For `overlay` Playwright and DevTools MCP try for five seconds before they give up on the covered button, and DevTools does so for `rerender` as well; those waits alone would decide any sum.

### Where the others are faster

- **`large`.** 1.4 to 1.5 s here, against 0.5 to 1.1 s for agent-browser, DevTools MCP and Playwright without its wait. An extension gets a page's structure from Chrome more slowly than a debugging port does. On the other hand the reply is 0.6 kB, where DevTools MCP sends the model 349 kB and agent-browser 165 kB on their usual route.
- **`upload_input`, `upload_frame`.** DevTools MCP takes 11 to 22 ms, this server 37 to 71. It hands Chrome the path of the file, where this server passes the file itself through the extension, a piece at a time. These files are small. The gap grows with the file, since [2 to 6 MB get through in a second](TOOLS.md#uploads): a long video takes minutes here.
- **`screenshot`.** Everyone but agent-browser was faster on the laptop, DevTools MCP twice as fast. On the desktop they were 5 to 9 ms ahead or level.
- **`rerender`.** Both refuse the button that was replaced, Playwright in 5 ms and this server in about 20.
- **`late`.** agent-browser noticed the button 15 to 77 ms sooner on the laptop.
- **`shortcut`, `console`, `forged`.** On the laptop, Playwright or DevTools MCP by about a millisecond or less.

### Laptop

Ubuntu 26.04, Core i7-10510U. Milliseconds, the median of the rounds. A column that starts with … is another way of using the server to its left. **+** the other was faster than this server, **=** it could not be told; without a mark it was slower.

| Task             | This server | … direct | Playwright |  … direct | … no wait | … direct, no wait |  DevTools | agent-browser |  … direct |
| ---------------- | ----------: | -------: | ---------: | --------: | --------: | ----------------: | --------: | ------------: | --------: |
| `click`          |        11.2 |   10.9 = |       1063 |      1056 |      74.2 |              54.4 |       249 |          93.9 |      26.7 |
| `type`           |        13.5 |   13.4 = |       29.9 |      22.5 |      29.8 |              23.4 |       269 |          83.8 |      21.6 |
| `form`           |        18.8 |   16.6 = |        713 |       714 |       219 |               215 |       691 |           498 |       498 |
| `combobox`       |        22.1 |   21.8 = |       1596 |      1580 |       126 |               102 |       486 |           187 |      53.2 |
| `drag_pointer`   |        34.2 |   36.6 = |       1125 |      1125 |       142 |               144 |       364 |           255 |       255 |
| `drag_html5`     |        34.0 |   29.6 = |       1125 |      1130 |       129 |               130 |       349 |           195 |       195 |
| `upload_input`   |        36.6 |   36.1 = |       1068 |      1054 |      74.0 |              57.9 |    10.7 + |          83.8 |      83.8 |
| `upload_chooser` |        55.1 |   52.9 = |       1069 |      1056 |      74.7 |            59.5 = |    54.4 = |     **fails** | **fails** |
| `upload_frame`   |        70.9 |   72.3 = |       1089 | **fails** |      93.5 |         **fails** |    13.3 + |        83.7 = |    83.7 = |
| `iframe_same`    |        55.4 |   53.3 = |       1080 | **fails** |      84.3 |         **fails** |       258 |          93.6 | **fails** |
| `iframe_cross`   |        52.5 |   54.9 = |       1083 | **fails** |      87.6 |         **fails** |       252 |          93.8 | **fails** |
| `iframe_nested`  |        55.6 |   54.9 = |       1115 | **fails** |       113 |         **fails** |       257 |          93.8 | **fails** |
| `shadow_open`    |        11.2 |    9.9 + |       1064 |      1055 |      75.4 |              60.7 |       249 |          93.6 |      26.6 |
| `shadow_closed`  |        10.7 |   11.2 = |  **fails** | **fails** | **fails** |         **fails** |       249 |          93.4 |      26.6 |
| `dialog_confirm` |        14.7 |   13.7 = |       1058 |      1049 |      64.2 |              39.9 |      50.8 |          65.1 |      48.2 |
| `dialog_prompt`  |        14.7 |   15.7 = |       1057 |      1045 |      61.9 |              46.6 |      50.1 |          65.2 |      43.4 |
| `popup`          |        77.0 |   80.0 = |       1675 |      1630 |       178 |               151 |       528 |           242 |       149 |
| `overlay`        |        19.1 |   18.8 = |       5024 |      5005 |      5024 |              5006 |      5006 |          43.5 |      21.7 |
| `moving`         |        11.0 |   11.0 = |       1063 |      1050 |      76.2 |              69.6 |       296 |          93.7 |      21.5 |
| `late`           |        1334 |   1334 = |       2338 |      2330 |      1347 |              1342 |      1354 |        1319 + |    1257 + |
| `hover_menu`     |        29.8 |   26.3 = |       1111 |      1099 |       124 |               110 |       498 |           137 |      43.4 |
| `editor`         |        12.1 |   12.0 = |       29.2 |      22.3 |      29.7 |              22.8 |       271 |          83.5 |      21.5 |
| `shortcut`       |         5.4 |    5.0 = |      4.3 + |     4.4 = |     4.3 + |             4.5 = |       207 |          66.8 |      66.9 |
| `large`          |        1404 |   1402 = |       1733 |      1466 |     774 + |             558 + |     910 + |         643 + |     514 + |
| `console`        |         1.1 |    1.1 = |        1.9 |       2.0 |       2.0 |               1.9 |     0.8 + |          21.7 |      21.6 |
| `network`        |         5.0 |    4.9 = |       10.1 |      10.4 |      10.2 |              11.0 |      16.9 |          65.2 |      65.1 |
| `article`        |         5.7 |    6.0 = |        7.7 |       7.6 |       7.5 |               7.5 |      12.8 |          21.8 |      21.8 |
| `screenshot`     |        53.0 |   50.2 = |     33.1 + |    36.3 + |    31.4 + |            39.2 + |    24.5 + |        56.9 = |    61.8 = |
| `canvas`         |        61.2 |   58.0 = |       1038 |      1042 |    49.3 = |            46.8 = |       233 |           127 |       122 |
| `rerender`       |        18.8 |   18.8 = |      5.1 + |      1038 |     5.0 + |              53.8 |      5006 |          94.0 |      93.7 |
| `basic_auth`     |        29.3 |   29.7 = |       39.6 |      37.3 |      38.7 |              39.3 |       121 |        31.6 = |    31.8 = |
| `password`       |         3.9 |    4.2 = |  **fails** | **fails** | **fails** |         **fails** |     3.0 = |          21.7 |      21.6 |
| `hidden_text`    |         3.0 |    3.4 = |  **fails** | **fails** | **fails** |         **fails** | **fails** |     **fails** | **fails** |
| `forged`         |         3.2 |    3.4 = |      3.7 = |     3.5 = |     3.5 = |             3.7 = |     2.4 + |          21.7 |      21.6 |

### Desktop

Windows 11, Core i5-10500T. **?** too few rounds to say.

| Task             | This server |  … direct | Playwright |  … direct | … no wait | … direct, no wait |  DevTools | agent-browser |  … direct |
| ---------------- | ----------: | --------: | ---------: | --------: | --------: | ----------------: | --------: | ------------: | --------: |
| `click`          |        11.4 |    11.3 = |       1095 |      1067 |    83.0 ? |              73.9 |       279 |           113 |      45.7 |
| `type`           |        14.6 |    14.2 = |       31.3 |      24.8 |    29.3 ? |              23.2 |       304 |           114 |      45.7 |
| `form`           |        20.7 |    18.5 = |        759 |       755 |       216 |               217 |       753 |           771 |       709 |
| `combobox`       |        21.9 |    21.2 = |       1662 |      1642 |       138 |               123 |       562 |           248 |      92.6 |
| `drag_pointer`   |        35.4 |    36.3 = |       1158 |      1158 |       154 |               152 |       406 |           279 |       278 |
| `drag_html5`     |        36.1 |    35.5 = |       1159 |      1160 |     128 ? |               140 |       394 |           237 |       226 |
| `upload_input`   |        36.7 |    36.6 = |       1092 |      1085 |      75.9 |              75.3 |    18.9 + |           104 |       114 |
| `upload_chooser` |        55.8 |    54.0 = |       1096 |      1082 |      77.5 |              74.8 |    60.6 = |     **fails** | **fails** |
| `upload_frame`   |        70.4 |    70.2 = |       1120 | **fails** |    98.5 ? |         **fails** |    22.0 + |           135 |       124 |
| `iframe_same`    |        51.6 |    51.5 = |       1117 | **fails** |    93.9 ? |         **fails** |       287 |           135 | **fails** |
| `iframe_cross`   |        55.4 |    52.6 = |       1120 | **fails** |    92.0 ? |         **fails** |       281 |           134 | **fails** |
| `iframe_nested`  |        57.3 |    54.8 = |       1150 | **fails** |       132 |         **fails** |       283 |           143 | **fails** |
| `shadow_open`    |        10.9 |    10.9 = |       1092 |      1076 |    86.4 ? |              70.3 |       278 |           123 |      45.5 |
| `shadow_closed`  |        11.0 |    10.5 = |  **fails** | **fails** | **fails** |         **fails** |       279 |           113 |      45.8 |
| `dialog_confirm` |        15.0 |    14.7 = |       1081 |      1068 |      60.7 |              57.8 |      60.6 |          96.7 |      70.8 |
| `dialog_prompt`  |        15.5 |    14.6 = |       1084 |      1067 |    73.4 ? |              53.0 |      63.3 |          97.0 |      71.3 |
| `popup`          |        88.0 |    86.2 = |       1768 |      1743 | **29/36** |         **28/36** |       590 |           500 |       353 |
| `overlay`        |        19.1 |    18.4 = |       5036 |      5014 |    5035 ? |              5015 |      5018 |          72.8 |      45.8 |
| `moving`         |        12.2 |    10.1 = |       1085 |      1083 |      85.6 |              67.6 |       293 |           114 |      45.6 |
| `late`           |        1417 |    1341 = |       2460 |      2444 |      1457 |              1451 |    1370 = |        1412 = |    1334 = |
| `hover_menu`     |        31.3 |    26.4 = |       1139 |      1128 |     130 ? |               122 |       570 |           185 |      80.9 |
| `editor`         |        12.8 |    12.0 = |       31.0 |      24.1 |    29.5 ? |              22.9 |       306 |           114 |      45.6 |
| `shortcut`       |         5.8 |     6.2 = |      4.6 = |     4.7 = |     4.7 = |             4.6 = |       228 |          76.3 |      76.8 |
| `large`          |        1505 |    1529 = |       1872 |      1584 |     864 ? |             588 + |    1076 + |         835 + |     636 + |
| `console`        |         0.9 |     0.9 = |        2.0 |       2.4 |     1.9 ? |               2.1 |       1.6 |          25.4 |      25.4 |
| `network`        |         4.1 |     4.4 = |       11.7 |      11.8 |      10.7 |              10.8 |      32.3 |          77.6 |      78.5 |
| `article`        |         6.2 |     6.0 = |        8.6 |       8.6 |     8.3 = |               9.0 |      27.6 |          25.4 |      25.7 |
| `screenshot`     |        48.9 |    47.5 = |     36.4 = |    40.3 + |    43.9 = |            44.2 + |    43.8 + |          76.5 |      76.7 |
| `canvas`         |        63.5 |    70.9 = |       1075 |      1076 |    69.6 ? |            58.1 = |       272 |           164 |       152 |
| `rerender`       |        20.7 |    21.3 = |      5.3 + |      1079 |     5.3 ? |            82.2 ? |      5015 |           116 |       114 |
| `basic_auth`     |        30.0 | **35/36** |       70.9 |      60.2 |    44.1 ? |              48.3 |       151 |          68.6 |      58.3 |
| `password`       |         4.7 |     4.3 = |  **fails** | **fails** | **fails** |         **fails** |     5.8 = |          36.4 |      35.5 |
| `hidden_text`    |         2.9 |       3.7 |  **fails** | **fails** | **fails** |         **fails** | **fails** |     **fails** | **fails** |
| `forged`         |         3.0 |     3.2 = |        3.7 |     3.7 = |     3.4 ? |               3.5 |       5.3 |          35.5 |      25.1 |

### Besides the tasks

| Laptop / desktop, ms      | This server | Playwright |    DevTools | agent-browser |
| ------------------------- | ----------: | ---------: | ----------: | ------------: |
| Start to first usable tab |   428 / 734 |  551 / 797 | 626 / 1,025 |     429 / 742 |
| Open a page               |     25 / 27 |    40 / 62 |   122 / 153 |       42 / 69 |

What each asks of the model's context before anything is done, as its tool list and instructions:

| Server              | Tools | Tool list | Instructions |
| ------------------- | ----: | --------: | -----------: |
| Playwright MCP      |    31 |   24.9 kB |         none |
| This server         |    58 |   37.2 kB |       1.8 kB |
| Chrome DevTools MCP |    39 |   39.0 kB |         none |
| agent-browser       |   161 |  106.3 kB |       2.7 kB |

These are the sets the tasks needed: Playwright with `vision`, and all of agent-browser's. This server has a smaller set of 23 tools too, with `CHROME_CONTROL_MCP_TOOLSET=core`.

Per task, replies here are typically a third shorter than Playwright's, nearly a third longer than DevTools MCP's, and about three times as long as agent-browser's, which says little about what an action did.

## Against 1.18.3

The last release ran in the same rounds, on the laptop only. It did 25 of the 34 tasks: `large`, `upload_frame`, `hidden_text`, both `dialog` tasks and the three `iframe` tasks failed every time, and `basic_auth` in 5 of 40 runs.

Of the 25 it did, the new build is slower on three, by 1 to 3 ms (`type`, `shadow_open`, `hover_menu`), faster on `article` by 2 ms, and level on the rest. It now also looks at what happens in frames after each action, which 1.18.3 did not.

## What changed along the way

These are not the first runs. Earlier ones led to changes, in the server and in the benchmark:

- They showed eight tasks that 1.18.3 could not do. Those were then fixed, so this server was improved with these tasks in view, and the others were not.
- `upload_frame` was added once uploads into frames were found to fail in 1.18.3.
- agent-browser failed `popup` and `network` at first through mistakes in our driver. They were corrected, in its favor.
- The _no wait_ columns were added, since the comparison with Playwright was otherwise mostly one of its wait.
- At first nothing was timed after a failure, so servers that fail a task were only timed on a cold browser. Known failures now go last.

The tables above are from one run on each machine, started once all of that was settled, with nothing left out.

## What this does not show

- **We made it.** We chose the tasks, wrote the drivers and fixed what they found in our server. A task that another server does well and we did not think of is not here. DevTools MCP can say why a page is slow, Playwright can write tests and run a page's code, and both start a clean browser without help: this server does none of that. [The feature comparison](research/browser-servers-december-2026.md) has it by row.
- **No model was used.** Whether an agent gets more done with one server than another is a different question.
- **Two machines, one browser, no window.** All pages were served by the machine itself, so the network took no time. On a slow site that is most of the wait, and the differences here matter less.
- **"Same" is not proof of equal.** With nine or ten rounds, small differences go unseen.

### Not tested

- **Claude in Chrome** works only signed in to an Anthropic account, in a profile of its user's, and was not.
- **OpenAI's browser extension** is driven from OpenAI's own apps and cannot be given these tasks by a program.
- **Smaller open-source servers**, such as BrowserMCP and mcp-chrome, were read, not run.

What their documents say they can do is in the [feature comparison](research/browser-servers-december-2026.md). That is about features, not about how well they work.

## Run it yourself

You need Node.js 22.12 or later, [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/) and a [build of this server](../README.md#build-from-source). The others come as [`tests/bench/rivals`](../tests/bench/rivals/) names them:

```shell
npm ci --ignore-scripts --prefix tests/bench/rivals
node tests/bench/run_bench.mjs --chrome=<Chrome for Testing> --executable=<this server> \
  --launches=10 --runs=4 --seed=26 --out=result.json
```

All servers take about two hours. `--servers=` and `--tasks=` make it shorter, and `--report=result.json` prints the tables again, of several files together if it is given more than once. Leave the machine alone meanwhile. It starts browsers of its own, in profiles it deletes afterwards.

In a fork, the _Benchmark_ workflow does the same on ten Linux and ten Windows machines of GitHub's.

If a server is called in a way that does it no justice, [open an issue](https://github.com/RandyNorthrup/chrome-control-mcp/issues): the drivers are in [`drivers.mjs`](../tests/bench/drivers.mjs).
