// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// Separate browsers (browser_new_tab with the profile "clean") in a real Chrome, beside a user's
// browser and without one. Run it through isolated_run.mjs, whose browser is the user's here:
//
//   node tests/e2e/isolated_run.mjs --chrome=<Chrome for Testing> tests/e2e/clean_browser_e2e.mjs
//
// CHROME_CONTROL_MCP_CLEAN_BROWSER says whether the separate ones are headless (as here when it is not
// set) or visible, which on Linux needs a display. What a browser sent is read off the web server's own
// record of it, and what is left of one off the operating system's list of processes and the disk.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { waitForExtensionAttached } from "./extension_attach.mjs";
import { McpClient } from "./mcp_client.mjs";

const EXPECTED_CHECKS = 22;
// A separate browser is a whole Chrome, on a runner that has others to run.
const START_MS = 120_000;
const GONE_MS = 30_000;
const sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

async function until(isTrue, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (!(await isTrue())) {
    if (Date.now() >= deadline) {
      return false;
    }
    await sleep(100);
  }
  return true;
}

const page = (title, body) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;

// A shop that gives each visitor a cookie and a stored word of their own, and keeps what each asked for.
async function startShop() {
  const requests = [];
  let port = 0;
  const at = (host) => `http://${host}:${port}`;
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, "http://x");
    const seen = {
      path: url.pathname,
      search: Object.fromEntries(url.searchParams),
      cookie: request.headers.cookie || "",
      body: "",
    };
    request.on("data", (piece) => {
      seen.body += piece.toString("latin1");
    });
    request.on("end", () => {
      requests.push(seen);
      const headers = { "content-type": "text/html; charset=utf-8" };
      if (url.pathname === "/sign-in") {
        const who = url.searchParams.get("who");
        headers["set-cookie"] = [`who=${who}; Max-Age=86400; Path=/`];
        if (url.searchParams.has("session")) {
          // Many sign-ins are a cookie without a date, which lasts as long as the browser is open.
          headers["set-cookie"].push(`session=${who}; Path=/; HttpOnly`);
        }
        response.writeHead(200, headers);
        response.end(
          page(
            "Signed in",
            `<p>Welcome ${who}</p><script>localStorage.setItem("who", ${JSON.stringify(who)})</script>`,
          ),
        );
        return;
      }
      response.writeHead(url.pathname === "/event" ? 204 : 200, headers);
      if (url.pathname === "/event") {
        response.end();
      } else if (url.pathname === "/account") {
        response.end(
          page(
            "Account",
            `<script>fetch("/event?" + new URLSearchParams({ kind: "stored", by: ${JSON.stringify(url.searchParams.get("by"))}, who: String(localStorage.getItem("who")) }))</script><p>Account</p>`,
          ),
        );
      } else if (url.pathname === "/goes") {
        response.end(
          page(
            "Goes",
            "<p>Bye</p><script>setTimeout(() => window.close(), 2000)</script>",
          ),
        );
      } else if (url.pathname === "/pay") {
        response.end(
          page(
            "Pay",
            `<button id="b">Pay now</button><script>document.getElementById("b").addEventListener("click", (e) => fetch("/event?kind=paid&trusted=" + e.isTrusted))</script>`,
          ),
        );
      } else {
        response.end(
          page(
            "Shop",
            `<h1>Shop</h1><label>Name <input id="n"></label><label>Photo <input id="f" type="file"></label><button id="b">Order</button>
            <iframe title="Payment" src="${at("localhost")}/pay" width="400" height="200"></iframe>
            <script>document.getElementById("b").addEventListener("click", async (e) => {
              const file = document.getElementById("f").files[0];
              await fetch("/event?" + new URLSearchParams({ kind: "ordered", trusted: e.isTrusted, name: document.getElementById("n").value, file: file ? file.name : "" }), { method: "POST", body: file ? await file.text() : "" });
            })</script>`,
          ),
        );
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  port = server.address().port;
  return {
    at,
    // The first request that @p matches, waited for: a page's own come after its load.
    async request(matches) {
      let found = null;
      await until(() => {
        found = requests.find(matches) || null;
        return found !== null;
      }, 10_000);
      return found;
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  };
}

// The command lines of the processes that run with @p text in them.
function processesWith(text) {
  const listed =
    process.platform === "win32"
      ? execFileSync(
          "powershell",
          [
            "-NoProfile",
            "-Command",
            "Get-CimInstance Win32_Process | ForEach-Object { $_.CommandLine }",
          ],
          { encoding: "utf8", maxBuffer: 1 << 26, windowsHide: true },
        )
      : execFileSync("ps", ["-A", "-ww", "-o", "args="], {
          encoding: "utf8",
          maxBuffer: 1 << 26,
        });
  return listed.split(/\r?\n/).filter((line) => line.includes(text));
}

async function main() {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const executable = path.resolve(
    process.argv[2] ||
      path.join(scriptDir, "..", "..", "build", "chrome_control_mcp"),
  );
  assert.ok(existsSync(executable), `MCP executable not found: ${executable}`);
  const root = await mkdtemp(
    path.join(
      process.platform === "win32" ? os.tmpdir() : "/tmp",
      "ccm-clean-",
    ),
  );
  const data = path.join(root, "data");
  await mkdir(path.join(root, "run"), { mode: 0o700 });
  const photo = path.join(root, "photo.txt");
  await writeFile(photo, "a photo of a cat");
  const env = {
    ...process.env,
    CHROME_CONTROL_MCP_DATA_DIR: data,
    CHROME_CONTROL_MCP_CLEAN_BROWSER:
      process.env.CHROME_CONTROL_MCP_CLEAN_BROWSER || "headless",
  };
  const checks = [];
  let expected = EXPECTED_CHECKS;
  const timings = {};
  const check = (condition, label, detail = "") => {
    checks.push({ check: label, status: condition ? "passed" : "failed" });
    process.stderr.write(
      `${condition ? "PASS" : "FAIL"} ${label}${condition || !detail ? "" : ` -- ${detail}`}\n`,
    );
  };
  const clients = new Set();
  const serve = async (more = {}) => {
    const client = new McpClient(executable, { ...env, ...more });
    clients.add(client);
    await client.request("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "clean-browser-e2e", version: "1" },
    });
    return client;
  };
  // What is left of the separate browsers of server @p pid, or of any server's.
  const folders = (pid = "") =>
    existsSync(data)
      ? readdirSync(data).filter((name) => name.startsWith(`clean-${pid}`))
      : [];
  const left = (pid) => ({
    folders: folders(pid),
    processes: processesWith(path.join(data, `clean-${pid}-`)),
  });
  const nothingLeft = async (pid, timeoutMs = GONE_MS) =>
    until(() => {
      const { folders: kept, processes } = left(pid);
      return kept.length === 0 && processes.length === 0;
    }, timeoutMs);
  const open = async (client, args) => {
    const started = Date.now();
    const tab = await client.json("browser_new_tab", args, START_MS);
    return { ...tab, ms: Date.now() - started };
  };
  // All a tool says: its reply, and the notes after it.
  const all = async (client, name, args) => {
    const { result } = await client.tool(name, args, START_MS);
    return result.content.map((block) => block.text || "").join("\n");
  };

  const shop = await startShop();
  const home = shop.at("127.0.0.1");
  let failure = null;

  const installedOne = async () => {
    // -- no browser of the user's, and none named: the one installed on this computer ---------------
    const alone = await serve({
      CHROME_CONTROL_MCP_RUNTIME_DIR: path.join(root, "run"),
    });
    const only = await open(alone, {
      url: `${home}/account?by=installed`,
      profile: "clean",
    }).catch((error) => {
      // A computer to develop on may have none. The ones that check this for a release do.
      if (process.env.CI || !/No Chrome, Edge/.test(error.message)) {
        throw error;
      }
      return null;
    });
    if (only === null) {
      expected -= 2;
      process.stderr.write("SKIP no browser is installed on this computer\n");
      return;
    }
    timings.start_installed_ms = only.ms;
    const [program = ""] = processesWith(
      path.join(data, `clean-${alone.child.pid}-`),
    );
    check(
      only.load_complete === true &&
        only.profile === "clean" &&
        !program.includes(process.env.CHROME_PATH),
      "with no browser running it is the one installed here",
      `${JSON.stringify(only)} ${program}`,
    );
    process.stderr.write(`installed: ${program.slice(0, 120)}\n`);
    await alone.close();
    check(
      await nothingLeft(alone.child.pid, 5000),
      "and it is gone once its server has ended",
      JSON.stringify(left(alone.child.pid)),
    );
  };

  try {
    const client = await serve();
    const { pid } = client.child;
    await waitForExtensionAttached((name, args) => client.tool(name, args));

    // -- beside the user's browser ---------------------------------------------------------------
    const theirs = await open(client, { url: `${home}/sign-in?who=user` });
    const clean = await open(client, {
      url: `${home}/account?by=clean`,
      profile: "clean",
      agent: "shopper",
    });
    timings.start_ms = clean.ms;
    const { profiles } = (await client.json("browser_extension_status"))
      .running;
    const separate = profiles.filter((each) => each.separate_browser);
    check(
      clean.profile === "clean" &&
        theirs.profile !== "clean" &&
        profiles.length === 2 &&
        separate.length === 1 &&
        separate[0].name === "clean" &&
        left(pid).folders.length === 2 && // it and its lock
        left(pid).processes.length > 0,
      "a separate browser opens beside the user's",
      JSON.stringify({ clean, theirs, profiles, left: left(pid) }),
    );
    const visited = await shop.request(
      ({ path: to, search }) => to === "/account" && search.by === "clean",
    );
    const stored = await shop.request(
      ({ search }) => search.kind === "stored" && search.by === "clean",
    );
    check(
      visited?.cookie === "" && stored?.search.who === "null",
      "it has neither the user's cookies nor what a site stored with them",
      JSON.stringify({ visited, stored }),
    );
    await client.json("browser_navigate", {
      tab_id: clean.tab_id,
      url: `${home}/sign-in?who=agent`,
    });
    await client.json("browser_navigate", {
      tab_id: theirs.tab_id,
      url: `${home}/account?by=user`,
    });
    const users = await shop.request(
      ({ path: to, search }) => to === "/account" && search.by === "user",
    );
    const usersOwn = await shop.request(
      ({ search }) => search.kind === "stored" && search.by === "user",
    );
    check(
      users?.cookie === "who=user" && usersOwn?.search.who === "user",
      "what is done in it reaches nothing of the user's",
      JSON.stringify({ users, usersOwn }),
    );
    const jar = await client.json("browser_cookies", {
      action: "get",
      url: home,
      profile: "clean",
      include_values: true,
    });
    check(
      JSON.stringify(jar).includes("agent") &&
        !JSON.stringify(jar).includes("user"),
      "its cookies are listed by the name of its profile",
      JSON.stringify(jar),
    );

    // -- used like any other ----------------------------------------------------------------------
    const tab_id = clean.tab_id;
    await client.json("browser_navigate", { tab_id, url: `${home}/` });
    const snapshot = await client.tool("browser_snapshot", { tab_id });
    check(
      snapshot.text.includes("Order") && snapshot.text.includes("Pay now"),
      "a snapshot of it shows the page and a frame of another site",
      snapshot.text,
    );
    await client.json("browser_type", {
      tab_id,
      target: "Name",
      text: "Ada",
    });
    await client.json("browser_upload", {
      tab_id,
      target: "Photo",
      paths: [photo],
    });
    await client.json("browser_click", { tab_id, target: "Order" });
    const ordered = await shop.request(
      ({ search }) => search.kind === "ordered",
    );
    check(
      ordered?.search.trusted === "true" &&
        ordered.search.name === "Ada" &&
        ordered.search.file === "photo.txt" &&
        ordered.body === "a photo of a cat",
      "typing, a file and a click arrive in it as a user's would",
      JSON.stringify(ordered),
    );
    await client.json("browser_click", { tab_id, target: "Pay now" });
    const paid = await shop.request(({ search }) => search.kind === "paid");
    check(
      paid?.search.trusted === "true",
      "and a click in the frame of another site",
      JSON.stringify(paid),
    );
    const shot = await client.tool("browser_screenshot", { tab_id });
    const image = shot.result.content.find((block) => block.type === "image");
    const png = Buffer.from(image?.data || "", "base64");
    check(
      png.length > 1000 && png.subarray(1, 4).toString() === "PNG",
      "and a screenshot shows it",
      `${png.length} bytes ${shot.text}`,
    );

    // -- several, and the end of them -------------------------------------------------------------
    const second = await open(client, {
      url: `${home}/account?by=second`,
      profile: "clean:second",
    });
    const secondVisit = await shop.request(
      ({ path: to, search }) => to === "/account" && search.by === "second",
    );
    const { tabs } = await client.json("browser_tabs");
    const profileOf = (id) =>
      tabs.find((tab) => (tab.tab_id ?? tab.id) === id)?.profile;
    check(
      secondVisit?.cookie === "" &&
        profileOf(second.tab_id) === "clean:second" &&
        profileOf(clean.tab_id) === "clean" &&
        ![undefined, "clean"].includes(profileOf(theirs.tab_id)),
      "two at once know nothing of each other, and every tab says whose it is",
      JSON.stringify({ secondVisit, tabs }),
    );
    const before = Date.now();
    const said = await all(client, "browser_release", { agent: "shopper" });
    timings.release_ms = Date.now() - before;
    const one = left(pid);
    check(
      /"clean" is closed and its profile deleted/.test(said) &&
        one.folders.length === 2, // it and its lock
      "releasing the tabs of one closes that one",
      `${said} ${JSON.stringify(one.folders)}`,
    );
    await all(client, "browser_close_tab", { tab_id: second.tab_id });
    check(
      await nothingLeft(pid),
      "closing the last tab of one closes it, and nothing is left of either",
      JSON.stringify(left(pid)),
    );
    const again = await open(client, {
      url: `${home}/account?by=again`,
      profile: "clean",
    });
    const againVisit = await shop.request(
      ({ path: to, search }) => to === "/account" && search.by === "again",
    );
    check(
      againVisit?.cookie === "" && again.profile === "clean",
      "the next of that name starts empty",
      JSON.stringify(againVisit),
    );
    // Its last tab closes by itself, and no agent asks for anything after that.
    await open(client, { url: `${home}/goes`, profile: "clean" });
    await client.json("browser_close_tab", { tab_id: again.tab_id });
    check(
      await nothingLeft(pid),
      "one whose last tab the page or the user closes ends by itself",
      JSON.stringify(left(pid)),
    );
    const stillTheirs = await client.tool("browser_read", {
      tab_id: theirs.tab_id,
      format: "text",
    });
    check(
      !stillTheirs.isError && stillTheirs.text.includes("Account"),
      "the user's browser was there all along",
      stillTheirs.text,
    );

    // -- a server that is killed ------------------------------------------------------------------
    const doomed = await serve();
    await waitForExtensionAttached((name, args) => doomed.tool(name, args));
    await open(doomed, { url: `${home}/`, profile: "clean" });
    const doomedPid = doomed.child.pid;
    const killed = Date.now();
    doomed.child.kill("SIGKILL");
    const ended = await until(
      () => left(doomedPid).processes.length === 0,
      GONE_MS,
    );
    timings.gone_after_kill_ms = Date.now() - killed;
    const heir = await serve();
    check(
      ended && folders(doomedPid).length === 0,
      "it ends with a server that is killed, and the next server deletes its profile",
      JSON.stringify(left(doomedPid)),
    );
    await heir.close();

    // -- one that stays signed in -----------------------------------------------------------------
    const savedFolder = path.join(data, "saved-browsers");
    const signedIn = async (server, by) => {
      const tab = await open(server, {
        url: `${home}/account?by=${by}`,
        profile: "saved:shop",
      });
      const visit = await shop.request(
        ({ path: to, search }) => to === "/account" && search.by === by,
      );
      const word = await shop.request(
        ({ search }) => search.kind === "stored" && search.by === by,
      );
      return { tab, cookie: visit?.cookie, stored: word?.search.who };
    };
    const isMember = ({ cookie, stored: word }) =>
      cookie === "who=member; session=member" && word === "member";
    await open(client, {
      url: `${home}/sign-in?who=member&session`,
      profile: "saved:shop",
    });
    const closed = await all(client, "browser_release", {});
    check(
      closed.includes('"saved:shop" is closed. What was signed in') &&
        (await until(() => processesWith(savedFolder).length === 0, GONE_MS)) &&
        folders(pid).length === 0 &&
        readdirSync(savedFolder).join() === "saved-shop",
      "a saved browser closes like any other, and its profile stays",
      `${closed} ${JSON.stringify([left(pid), readdirSync(savedFolder)])}`,
    );
    const later = await serve();
    const next = await signedIn(later, "later");
    timings.saved_start_ms = next.tab.ms;
    check(
      isMember(next),
      "the next server finds it signed in, also by a cookie without a date",
      JSON.stringify(next),
    );
    const { tabs: shown } = await later.json("browser_tabs");
    check(
      shown.filter((tab) => tab.profile === "saved:shop").length === 1,
      "and brings back no tab of the last time",
      JSON.stringify(shown),
    );
    later.child.kill("SIGKILL");
    const after = await signedIn(client, "after");
    check(
      isMember(after),
      "it is still signed in when the server that had it was killed",
      JSON.stringify(after),
    );
    await all(client, "browser_close_tab", { tab_id: after.tab.tab_id });
    const dropped = await all(client, "browser_release", {
      delete_saved: "saved:shop",
    });
    check(
      /"saved:shop" and what was signed in to in it are deleted/.test(
        dropped,
      ) && readdirSync(savedFolder).length === 0,
      "and it is deleted when that is asked for",
      `${dropped} ${JSON.stringify(readdirSync(savedFolder))}`,
    );

    await installedOne();
    await client.tool("browser_release", {});
  } catch (error) {
    failure = error;
    process.stderr.write(`FAIL ${error.stack || error}\n`);
  } finally {
    for (const client of clients) {
      await client.close();
    }
    await shop.close();
    await rm(root, { recursive: true, force: true, maxRetries: 20 });
  }

  const failed = checks.filter((entry) => entry.status !== "passed");
  const report = {
    ok: failure === null && failed.length === 0 && checks.length === expected,
    windows: env.CHROME_CONTROL_MCP_CLEAN_BROWSER,
    timings,
    checks,
    error: failure ? String(failure.stack || failure) : null,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = report.ok ? 0 : 1;
  setTimeout(() => process.exit(), 500).unref();
}

await main();
