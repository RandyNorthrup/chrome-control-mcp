// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// Whether a tab is watched from its first moments: what a page asks for and says while it is being opened,
// and what one that was there before anybody looked had asked for already. The server's own log says what was
// asked for, and each thing has to be told of once.
//
// Usage: node tests/e2e/first_moments_e2e.mjs [path/to/chrome_control_mcp]
// Run it through isolated_run.mjs to drive a dedicated browser instead of the user's own.

import { existsSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { waitForExtensionAttached } from "./extension_attach.mjs";
import { McpClient } from "./mcp_client.mjs";

const EXPECTED_CHECKS = 13;
const ROUNDS = 10; // of each kind of page, for what is lost is lost to a race
const POLLS = 6;
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const PIXEL = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  "base64",
);
const sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

// Every kind of thing a page asks for as it loads, one that is not there, and two errors.
const busy = (id, other) => `<!doctype html><title>Busy ${id}</title>
<link rel="icon" href="data:,"><link rel="stylesheet" href="/style.css?${id}">
<script>console.error("said first ${id}");</script>
<script src="/one.js?${id}"></script><img src="/there.gif?${id}"><img src="/gone.gif?${id}">
<img src="${other}/theirs.gif?${id}">
<iframe src="/near?${id}"></iframe><iframe src="${other}/far?${id}"></iframe>
<script>fetch("/data?${id}").then((r)=>r.text());fetch("/unread?${id}");const x=new XMLHttpRequest();x.open("POST","/sent?${id}");x.send("1");
throw new Error("thrown ${id}");</script>`;
const inside = (what, id) =>
  `<!doctype html><img src="/${what}.gif?${id}"><script>fetch("/${what}.json?${id}").then((r)=>r.text());</script>`;

const TYPES = {
  "/busy": "Document",
  "/slow": "Document",
  "/near": "Document",
  "/far": "Document",
  "/style.css": "Stylesheet",
  "/one.js": "Script",
  "/there.gif": "Image",
  "/gone.gif": "Image",
  "/theirs.gif": "Image",
  "/near.gif": "Image",
  "/far.gif": "Image",
  "/data": "Fetch",
  "/unread": "Fetch",
  "/near.json": "Fetch",
  "/far.json": "Fetch",
  "/sent": "XHR",
};

async function startSite() {
  const seen = [];
  const given = {};
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, `http://${request.headers.host}`);
    const id = url.search.slice(1);
    const status = /gone/.test(url.pathname) ? 404 : 200;
    const own = url.pathname === "/favicon.ico"; // the browser's, for a page that names none
    (own ? [] : seen).push({
      url: url.href,
      path: url.pathname,
      id,
      status,
      site: request.headers["sec-fetch-site"],
    });
    const send = (type, body) => {
      response.writeHead(status, {
        "content-type": type,
        "cache-control": "no-store",
      });
      response.end(body);
    };
    const documents = {
      "/busy": () => busy(id, given.other),
      // Its first line at once and the rest later, when whoever watches is there.
      "/slow": () => busy(id, given.other),
      "/near": () => inside("near", id),
      "/far": () => inside("far", id),
      "/alert": () =>
        `<!doctype html><title>Alert</title><p>Before</p><script>alert("At once");fetch("/after?${id}");</script><p id="end">After</p>`,
      "/polls": () =>
        `<!doctype html><title>Polls</title><script>(async()=>{for(let i=0;i<${POLLS};i+=1){await(await fetch("/poll?${id}")).text();await new Promise((r)=>setTimeout(r,40));}document.title="Polled";})();</script>`,
      "/quiet": () => `<!doctype html><title>Quiet</title><p>Quiet</p>`,
      "/favicon.ico": () => "",
    };
    const page = documents[url.pathname];
    if (page) {
      if (url.pathname === "/slow") {
        await sleep(150);
      }
      send("text/html", page());
    } else if (/\.gif$/.test(url.pathname)) {
      send("image/gif", PIXEL);
    } else if (url.pathname === "/style.css") {
      send("text/css", "p{color:#000}");
    } else if (url.pathname === "/one.js") {
      send("text/javascript", "window.one=1;");
    } else {
      send("application/json", "{}");
    }
  });
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  given.other = `http://localhost:${port}`;
  return {
    seen,
    url: `http://127.0.0.1:${port}`,
    other: given.other,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

async function main() {
  const executable = path.resolve(
    process.argv[2] ||
      path.join(
        root,
        "build",
        "Release",
        `chrome_control_mcp${process.platform === "win32" ? ".exe" : ""}`,
      ),
  );
  if (!existsSync(executable)) {
    throw new Error(`chrome_control_mcp executable not found: ${executable}`);
  }
  const site = await startSite();
  const client = new McpClient(executable);
  const checks = [];
  const counts = {};
  let failure = null;
  const check = (condition, name, detail = "") => {
    checks.push({ name, status: condition ? "passed" : "failed" });
    if (!condition) {
      process.stderr.write(
        `FAIL ${name}: ${JSON.stringify(detail).slice(0, 2000)}\n`,
      );
    }
  };
  const same = (one, other) => JSON.stringify(one) === JSON.stringify(other);
  const json = (name, args) => client.json(name, args);
  const open = async (where) => {
    const tab = await json("browser_new_tab", { url: site.url + where });
    return tab.tab_id ?? tab.tabId;
  };
  const release = (tab_id, more = {}) =>
    client.tool("browser_release", { tab_id, ...more });
  const requested = (id) => site.seen.filter((one) => one.id === id);
  // Until the server has been asked for nothing new for a while, and the page has heard its answers.
  const quiet = async () => {
    for (let before = -1; before !== site.seen.length;) {
      before = site.seen.length;
      await sleep(400);
    }
  };
  // What is wrong with what is told of a page, against what the server was asked for.
  const compare = (id, entries, slow) => {
    const wrong = [];
    const left = entries.filter(({ url }) => url.endsWith(`?${id}`));
    for (const one of requested(id)) {
      const at = left.findIndex(({ url }) => url === one.url);
      if (at < 0 && one.path === "/unread" && !slow) {
        // One whose answer nobody read is in no account of the page's: Chrome tells of it, or nobody.
        counts.lost = (counts.lost || 0) + 1;
        continue;
      }
      if (at < 0) {
        wrong.push(`${one.path} is missing`);
        continue;
      }
      const [entry] = left.splice(at, 1);
      const { status, type, earlier, request_id } = entry;
      const theirs = !one.url.startsWith(site.url);
      // Another site's own affair, when only the page can tell.
      const untold = status === undefined && earlier && !request_id && theirs;
      if (status !== one.status && !untold) {
        wrong.push(`${one.path} is told of with status ${status}`);
      }
      // Of one that was under way Chrome does not say what asked for it, and the page's account, which would,
      // has only those whose answer was read to the end.
      const unknown = type === "Other" && earlier && one.path === "/unread";
      if (unknown) {
        counts.unknown = (counts.unknown || 0) + 1;
      } else if (type !== TYPES[one.path]) {
        wrong.push(`${one.path} is told of as ${type}`);
      }
      if (!earlier && !request_id) {
        wrong.push(`${one.path} has no request_id`);
      }
      counts[earlier ? "earlier" : "watched"] =
        (counts[earlier ? "earlier" : "watched"] || 0) + 1;
    }
    for (const { url } of left) {
      wrong.push(`${url} is told of and was not asked for`);
    }
    return wrong;
  };

  try {
    await client.request("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "chrome-control-mcp-first-moments", version: "1" },
    });
    client.notify("notifications/initialized", {});
    await waitForExtensionAttached((name, args) => client.tool(name, args));

    // -- pages as they are opened ---------------------------------------------------------------------
    const wrong = [];
    const said = [];
    const sites = new Set();
    let last = 0;
    for (let round = 0; round < ROUNDS * 2; round += 1) {
      const kind = round % 2 === 0 ? "busy" : "slow";
      const id = `${kind}${round}`;
      const tab_id = await open(`/${kind}?${id}`);
      await quiet();
      const { requests } = await json("browser_network", {
        tab_id,
        limit: 200,
      });
      wrong.push(
        ...compare(id, requests, kind === "slow").map(
          (each) => `${id}: ${each}`,
        ),
      );
      const { entries } = await json("browser_console", { tab_id });
      for (const text of [
        `said first ${id}`,
        `thrown ${id}`,
        "status of 404",
      ]) {
        const times = entries.filter((entry) =>
          entry.text.includes(text),
        ).length;
        if (times !== 1) {
          said.push(`${id}: "${text}" ${times} times`);
        }
      }
      sites.add(requested(id)[0].site);
      if (last) {
        await release(last);
      }
      last = tab_id;
    }
    check(
      wrong.length === 0,
      "each request a page makes while it is opened is told of once, as what it was",
      wrong,
    );
    check(
      said.length === 0,
      "and so is each error, thrown, said or the browser's",
      said,
    );
    check(
      same([...sites], ["none"]),
      "to its server the tab is one that somebody opened",
      [...sites],
    );
    const back = await client.tool("browser_back", { tab_id: last });
    check(
      back.isError || !/"ok":\s*true/.test(back.text),
      "with nothing before its page to go back to",
      back.text,
    );

    // -- one that was there before --------------------------------------------------------------------
    await release(last, { keep_open: true });
    await json("browser_select_tab", { tab_id: last });
    const id = `slow${ROUNDS * 2 - 1}`;
    const found = await json("browser_network", { tab_id: last, limit: 200 });
    check(
      compare(id, found.requests).length === 0 &&
        found.requests.every(({ earlier }) => earlier === true),
      "what a page had asked for before anybody looked is told of too",
      [compare(id, found.requests), found.requests],
    );
    const failed = await json("browser_network", {
      tab_id: last,
      failed_only: true,
    });
    check(
      same(
        failed.requests.map(({ url, status }) => [url, status]),
        [[`${site.url}/gone.gif?${id}`, 404]],
      ),
      "its failures among them",
      failed.requests,
    );
    const order = found.requests.map(({ timestamp_ms: at }) => at);
    check(
      same(
        order,
        [...order].sort((one, other) => one - other),
      ),
      "in the order they were answered",
      order,
    );
    await json("browser_network", { tab_id: last, clear: true });
    const cleared = await json("browser_network", { tab_id: last });
    check(
      cleared.requests.length === 0,
      "what is cleared stays so",
      cleared.requests,
    );
    const reloaded = await json("browser_reload", { tab_id: last });
    await quiet();
    const anew = await json("browser_network", { tab_id: last, limit: 200 });
    const twice = requested(id);
    check(
      reloaded.ok !== false &&
        anew.requests.filter(({ url }) => url.endsWith(`?${id}`)).length ===
          twice.length / 2 &&
        !anew.requests.some(({ earlier, frame_id }) => earlier && !frame_id),
      "from then on all of it is seen as it happens",
      [twice.length, anew.requests],
    );
    await release(last);

    // -- the same thing over and over -----------------------------------------------------------------
    const polls = await open("/polls?p1");
    await json("browser_wait_for", { tab_id: polls, url_contains: "/polls" });
    await quiet();
    const pollsOf = async () =>
      (await json("browser_network", { tab_id: polls, url_contains: "/poll?" }))
        .requests.length;
    const watched = await pollsOf();
    await release(polls, { keep_open: true });
    await json("browser_select_tab", { tab_id: polls });
    const recalled = await pollsOf();
    check(
      watched === POLLS && recalled === POLLS,
      "a request that is made again and again is told of as often",
      [watched, recalled],
    );
    await release(polls);

    // -- a dialog before anybody is there ---------------------------------------------------------------
    const stuck = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const name = `alert${round}`;
      const began = Date.now();
      const tab_id = await open(`/alert?${name}`);
      const text = await client.tool("browser_wait_for", {
        tab_id,
        text: "After",
        timeout_ms: 5000,
      });
      const took = Date.now() - began;
      if (
        !/"satisfied":\s*true/.test(text.text) ||
        !requested(name).some((one) => one.path === "/after")
      ) {
        stuck.push([name, took, text.text]);
      }
      await release(tab_id);
    }
    check(
      stuck.length === 0,
      "a dialog a page opens at once is answered, and the page goes on",
      stuck,
    );

    // -- a wait for what came first ---------------------------------------------------------------------
    const waits = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const name = `wait${round}`;
      const tab_id = await open(`/busy?${name}`);
      const answer = await json("browser_wait_for", {
        tab_id,
        response_url: `/busy?${name}`,
        response_status: 200,
        timeout_ms: 3000,
      });
      if (answer.satisfied !== true) {
        waits.push([name, answer]);
      }
      await release(tab_id);
    }
    check(
      waits.length === 0,
      "a wait for a page's own answer finds it, though it was there first",
      waits,
    );
    const still = await open("/quiet?q");
    const none = await json("browser_network", { tab_id: still });
    check(
      same(
        none.requests
          .map(({ url }) => url)
          .filter((url) => !url.endsWith("/favicon.ico")),
        [`${site.url}/quiet?q`],
      ),
      "a page that asks for nothing has asked for nothing but itself",
      none.requests,
    );
    await release(still);
  } catch (error) {
    failure = error;
    process.stderr.write(`FAIL ${error.stack || error}\n`);
  } finally {
    await client.close();
    site.close();
  }

  const failed = checks.filter((entry) => entry.status !== "passed");
  const report = {
    ok:
      failure === null &&
      failed.length === 0 &&
      checks.length === EXPECTED_CHECKS,
    checks,
    requests: counts,
    error: failure ? String(failure.stack || failure) : null,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = report.ok ? 0 : 1;
  setTimeout(() => process.exit(), 500).unref();
}

await main();
