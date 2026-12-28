// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
//
// Separate browsers (`browser_new_tab` with the profile "clean"), through the built server.
//
// The browser is a stand-in, tests/fake_browser.cpp, so that this runs wherever ctest does and can
// make a browser fail in the ways one does. Everything around it is real: the server, its debugging
// pipe, the native-messaging registration, the relay that is started from it, the checks a relay is
// admitted by, and the processes and folders that have to be gone afterwards. The same with a real
// Chrome is tests/e2e/clean_browser_e2e.mjs.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import { McpClient } from "./e2e/mcp_client.mjs";

const HOST_NAME = "com.chromecontrolmcp.browser";
const windows = process.platform === "win32";
const executable = process.env.CHROME_CONTROL_MCP_TEST_EXECUTABLE || "";
const browser = process.env.CHROME_CONTROL_MCP_FAKE_BROWSER || "";
const built = existsSync(executable) && existsSync(browser);
const skip =
  executable && browser
    ? false
    : "CHROME_CONTROL_MCP_TEST_EXECUTABLE and CHROME_CONTROL_MCP_FAKE_BROWSER name no programs";
assert.ok(built || skip, `${executable} and ${browser} are built`);

// Not macOS's own folder for such files: a socket's path has room for 103 characters.
const temporary = windows ? os.tmpdir() : "/tmp";
const root = built ? mkdtempSync(path.join(temporary, "ccm-clean-")) : "";
const data = path.join(root, "data");
const testKey = `Software\\ChromeControlMCPTests\\${path.basename(root)}`;
const started = new Set();

const sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

async function until(what, isTrue, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await isTrue())) {
    assert.ok(Date.now() < deadline, `within ${timeoutMs} ms: ${what}`);
    await sleep(25);
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

// What is left of the separate browsers of the server @p pid, or of any.
const left = (pid = "") =>
  existsSync(data)
    ? readdirSync(data).filter((name) => name.startsWith(`clean-${pid}`))
    : [];

// The folders among that. Each has a lock beside it.
const folders = (pid) => left(pid).filter((name) => !name.endsWith(".lock"));

// Whether the one folder of the server @p pid is whole. Windows keeps the files a browser has open, and
// no others, from whoever would delete them.
function whole(pid) {
  const [folder, ...more] = folders(pid).map((name) => path.join(data, name));
  return (
    more.length === 0 &&
    readdirSync(path.join(folder, "run")).length === 1 &&
    existsSync(path.join(folder, "profile", "Default", "Preferences"))
  );
}

// A server of this test's own, with the browser switches @p fake.
async function server(fake = "", more = {}, program = executable) {
  const env = {
    ...process.env,
    CHROME_CONTROL_MCP_RUNTIME_DIR: path.join(root, "run"),
    CHROME_CONTROL_MCP_DATA_DIR: data,
    CHROME_CONTROL_MCP_DISABLE_UPDATES: "1",
    CHROME_CONTROL_MCP_CLEAN_BROWSER: "headless",
    CHROME_CONTROL_MCP_CLEAN_BROWSER_PATH: browser,
    CHROME_CONTROL_MCP_CLEAN_BROWSER_ARGS: fake,
    CHROME_CONTROL_MCP_NATIVE_HOST_KEY: `${testKey}\\${HOST_NAME}`,
    CHROME_CONTROL_MCP_NATIVE_HOST_DIR: path.join(root, "hosts"),
    ...more,
  };
  const client = new McpClient(program, env);
  started.add(client);
  await client.request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "clean-browser", version: "1" },
  });
  client.notify("notifications/initialized");
  return client;
}

const pidOf = (client) => client.child.pid;

// The browsers connected to a server, as its status lists them.
const profilesOf = async (client) =>
  (await client.json("browser_extension_status")).running.profiles;

// All a release says: its reply, and the note after it.
async function release(client, args = {}) {
  const { isError, text, result } = await client.tool("browser_release", args);
  assert.equal(isError, false, text);
  return result.content.map((block) => block.text).join("\n");
}

async function refused(client, args, pattern) {
  const reply = await client.tool("browser_new_tab", args);
  assert.equal(reply.isError, true, reply.text);
  assert.match(reply.text, pattern);
  return reply.text;
}

// The user's browser, connected to whichever server runs in the runtime directory.
function userBrowser(firstTab, { program = browser, more = [] } = {}) {
  const child = spawn(
    program,
    [
      "--fake-user",
      `--fake-host=${executable}`,
      `--fake-extension=${path.join(path.dirname(executable), "extension")}`,
      `--fake-first-tab=${firstTab}`,
      ...more,
    ],
    {
      env: {
        ...process.env,
        CHROME_CONTROL_MCP_RUNTIME_DIR: path.join(root, "run"),
      },
      stdio: "ignore",
      windowsHide: true,
    },
  );
  started.add({ child, close: () => child.kill("SIGKILL") });
  return child;
}

async function connected(client, count = 1) {
  const deadline = Date.now() + 15000;
  for (;;) {
    const profiles = await profilesOf(client);
    if (profiles.length >= count) {
      return profiles;
    }
    assert.ok(Date.now() < deadline, "the user's browser connected");
    await sleep(100);
  }
}

before(async () => {
  if (built && windows) {
    // Windows keeps one registration for the user; this names a key of the test's in its place.
    const client = await server();
    await client.json("browser_extension_install");
    await client.close();
  }
});

after(async () => {
  for (const each of started) {
    await each.close();
  }
  if (!built) {
    return;
  }
  if (windows) {
    spawnSync("reg", ["delete", `HKCU\\${testKey}`, "/f"], {
      windowsHide: true,
    });
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 10 });
});

test("a separate browser opens on request and is gone once its tabs are released", async (t) => {
  if (skip) {
    t.skip(skip);
    return;
  }
  // Another server's record is in the same directory, and the separate browser must not see it.
  const other = await server();
  const client = await server();
  const tab = await client.json("browser_new_tab", {
    profile: "Clean",
    agent: "shopper",
  });
  assert.equal(tab.profile, "clean", "the name it was asked for by");
  assert.equal(tab.servers_offered, 1, "its relay is offered this server only");
  assert.ok(alive(tab.browser_pid));
  assert.equal(folders(pidOf(client)).length, 1);

  const listed = await client.json("browser_tabs");
  assert.deepEqual(
    listed.tabs.map((each) => [each.tab_id, each.profile]),
    [[tab.tab_id, "clean"]],
    "which one a tab is in is said though it is the only one",
  );
  const profiles = await profilesOf(client);
  assert.deepEqual(
    profiles.map(({ name, email, separate_browser: separate }) => ({
      name,
      email,
      separate,
    })),
    [{ name: "clean", email: null, separate: true }],
  );

  const again = await client.json("browser_new_tab", { profile: "clean" });
  assert.equal(again.browser_pid, tab.browser_pid, "the same browser");
  const one = await release(client, { tab_id: again.tab_id });
  assert.doesNotMatch(one, /profile deleted/);
  assert.ok(alive(tab.browser_pid), "a tab of it is still in use");

  const released = await release(client, { agent: "shopper" });
  assert.match(
    released,
    /separate browser "clean" is closed and its profile deleted/,
  );
  assert.equal(alive(tab.browser_pid), false);
  assert.deepEqual(folders(pidOf(client)), []);
  assert.equal(folders(pidOf(other)).length, 0);

  const fresh = await client.json("browser_new_tab", { profile: "clean" });
  assert.notEqual(fresh.browser_pid, tab.browser_pid, "a new one after that");
  await client.close();
  assert.equal(alive(fresh.browser_pid), false, "it ends with its server");
  assert.deepEqual(folders(pidOf(client)), []);
  await other.close();
});

test("up to four at once, each with a name and a browser of its own", async (t) => {
  if (skip) {
    t.skip(skip);
    return;
  }
  const client = await server();
  await refused(client, { profile: "clean:" }, /1 to 20 letters/);
  await refused(client, { profile: "clean:no spaces" }, /1 to 20 letters/);
  await refused(client, { profile: `clean:${"x".repeat(21)}` }, /1 to 20/);
  assert.deepEqual(folders(pidOf(client)), [], "a bad name starts nothing");
  const cookies = await client.tool("browser_cookies", {
    action: "list",
    url: "https://shop.test/",
    profile: "clean",
  });
  assert.match(cookies.text, /No separate browser "clean" is open/);
  assert.deepEqual(folders(pidOf(client)), [], "nor does a call for cookies");

  const names = ["clean", "clean:b", "clean:c-3", "clean:d_4"];
  const pids = new Set();
  const tabs = new Map();
  for (const profile of names) {
    const tab = await client.json("browser_new_tab", { profile });
    assert.equal(tab.profile, profile);
    assert.equal(tab.servers_offered, 1);
    pids.add(tab.browser_pid);
    tabs.set(profile, tab.tab_id);
  }
  assert.equal(pids.size, names.length);
  assert.equal(folders(pidOf(client)).length, names.length);
  const listed = await client.json("browser_tabs");
  assert.deepEqual(
    new Map(listed.tabs.map((each) => [each.profile, each.tab_id])),
    tabs,
  );
  await refused(
    client,
    { profile: "clean:fifth" },
    /4 separate browsers are open \(clean, clean:b, clean:c-3, clean:d_4\)/,
  );

  // A tab's number is enough to reach the browser it is in, and only that one closes.
  const released = await release(client, {
    tab_id: tabs.get("clean:b"),
  });
  assert.match(released, /"clean:b" is closed/);
  assert.equal([...pids].filter(alive).length, 3);
  const all = await release(client);
  for (const name of ["clean", "clean:c-3", "clean:d_4"]) {
    assert.ok(all.includes(`"${name}" is closed`), all);
  }
  assert.equal([...pids].filter(alive).length, 0);
  assert.deepEqual(left(pidOf(client)), []);
  await client.close();
});

test("one that ended leaves its place to another", async (t) => {
  if (skip) {
    t.skip(skip);
    return;
  }
  const client = await server();
  const tabs = [];
  for (const profile of ["clean", "clean:b", "clean:c", "clean:d"]) {
    tabs.push(await client.json("browser_new_tab", { profile }));
  }
  process.kill(tabs[2].browser_pid, "SIGKILL");
  // Its folder goes once its end was seen, and nothing is called until then.
  await until("its end is seen", () => folders(pidOf(client)).length === 3);
  const fifth = await client.json("browser_new_tab", { profile: "clean:e" });
  assert.equal(fifth.profile, "clean:e");
  await refused(client, { profile: "clean:c" }, /4 separate browsers are open/);
  await client.close();
});

test("beside the user's browser it takes nothing from it", async (t) => {
  if (skip) {
    t.skip(skip);
    return;
  }
  const client = await server();
  const none = await refused(client, {}, /profile "clean"/);
  assert.match(none, /not attached|not connected|extension/i);
  const users = userBrowser(700);
  assert.equal((await connected(client))[0].name, "work");

  const theirs = await client.json("browser_new_tab", { agent: "a" });
  assert.equal(theirs.browser_pid, users.pid);
  const own = await client.json("browser_new_tab", {
    agent: "a",
    profile: "clean",
  });
  assert.notEqual(own.browser_pid, users.pid);
  const next = await client.json("browser_new_tab", { agent: "a" });
  assert.equal(next.browser_pid, users.pid, "without a profile it is theirs");
  await refused(client, { profile: "home" }, /No Chrome profile named "home"/);
  const byName = await client.json("browser_new_tab", { profile: "work" });
  assert.equal(byName.browser_pid, users.pid);

  const released = await release(client, { agent: "a" });
  assert.match(released, /"clean" is closed/);
  assert.ok(alive(users.pid), "the user's browser is never closed");
  assert.equal((await connected(client)).length, 1);
  await client.close();
  users.kill("SIGKILL");
});

test("one kept open stays until it is released for good", async (t) => {
  if (skip) {
    t.skip(skip);
    return;
  }
  const client = await server();
  const tab = await client.json("browser_new_tab", { profile: "clean" });
  const kept = await release(client, { keep_open: true });
  assert.doesNotMatch(kept, /profile deleted/);
  assert.ok(alive(tab.browser_pid));
  const again = await client.json("browser_new_tab", { profile: "clean" });
  assert.equal(again.browser_pid, tab.browser_pid);
  assert.match(await release(client), /"clean" is closed/);
  assert.equal(alive(tab.browser_pid), false);
  await client.close();
});

test("it goes with its last tab, whoever closes that", async (t) => {
  if (skip) {
    t.skip(skip);
    return;
  }
  const client = await server();
  const open = async () => {
    const reply = await client.tool("browser_new_tab", { profile: "clean" });
    assert.equal(reply.isError, false, reply.text);
    return JSON.parse(reply.text);
  };
  const close = async ({ tab_id }) => {
    const reply = await client.tool("browser_close_tab", { tab_id });
    assert.equal(reply.isError, false, reply.text);
    return reply.result.content.map((block) => block.text).join("\n");
  };
  const first = await open();
  const second = await open();
  assert.doesNotMatch(await close(first), /profile deleted/);
  assert.ok(alive(first.browser_pid));
  assert.match(await close(second), /"clean" is closed and its profile dele/);
  assert.equal(alive(first.browser_pid), false);
  assert.deepEqual(folders(pidOf(client)), []);
  await client.close();

  // The user closes its window, and no agent asks for anything after that.
  const deserted = await server("--fake-closed-after=100");
  const tab = await deserted.json("browser_new_tab", { profile: "clean" });
  await until("the browser ended", () => !alive(tab.browser_pid));
  await until(
    "its folder is gone",
    () => folders(pidOf(deserted)).length === 0,
  );
  await until(
    "it is no longer listed",
    async () => (await profilesOf(deserted)).length === 0,
  );
  const next = await deserted.tool("browser_new_tab", { profile: "clean" });
  assert.match(next.result.content[1].text, /its tabs and sign-ins are gone/);
  await deserted.close();

  // Chrome can go on counting a closed tab for a moment, and take long to open the first.
  const lingers = await server("--fake-lingers=50 --fake-slow-tab=5000");
  const slow = await lingers.json("browser_new_tab", { profile: "clean" });
  assert.match(
    (await lingers.tool("browser_close_tab", { tab_id: slow.tab_id })).result
      .content[1].text,
    /"clean" is closed/,
  );
  assert.equal(alive(slow.browser_pid), false);
  await lingers.close();

  // One that no tab opens in is not kept for later.
  const without = await server("--fake-no-tab");
  await refused(without, { profile: "clean" }, /does not do this/);
  assert.deepEqual(folders(pidOf(without)), []);
  await without.close();
});

test("the person running the server can turn them off", async (t) => {
  if (skip) {
    t.skip(skip);
    return;
  }
  for (const [setting, says] of [
    ["off", /turned off on this server/],
    ["yes please", /must be visible, headless or off/],
  ]) {
    const client = await server("", {
      CHROME_CONTROL_MCP_CLEAN_BROWSER: setting,
    });
    await refused(client, { profile: "clean" }, says);
    assert.deepEqual(folders(pidOf(client)), []);
    if (setting === "off") {
      const none = await client.tool("browser_new_tab");
      assert.doesNotMatch(none.text, /profile "clean"/, "nor is it offered");
    }
    await client.close();
  }
});

test("a browser that does not work is said to, and leaves nothing", async (t) => {
  if (skip) {
    t.skip(skip);
    return;
  }
  for (const [fake, says] of [
    ["--fake-dies", /did not start: .*It said: .*no usable sandbox/],
    ["--fake-refuses", /did not load the extension: Blocked by the admin/],
    ["--fake-wrong-id", /loaded the extension as a{32}, which is not/],
    ["--fake-dies-loaded", /ended before its extension connected.*lost the di/],
  ]) {
    const client = await server(fake);
    await refused(client, { profile: "clean" }, says);
    assert.deepEqual(folders(pidOf(client)), [], fake);
    const profiles = await profilesOf(client);
    assert.deepEqual(profiles, [], fake);
    await client.close();
  }
  for (const [program, says] of [
    [path.join(root, "nothing"), /does not name a program by its full path/],
    ["chrome", /does not name a program by its full path/],
  ]) {
    const client = await server("", {
      CHROME_CONTROL_MCP_CLEAN_BROWSER_PATH: program,
    });
    await refused(client, { profile: "clean" }, says);
    await client.close();
  }
});

test("a start that is canceled ends at once and leaves nothing", async (t) => {
  if (skip) {
    t.skip(skip);
    return;
  }
  for (const fake of ["--fake-mute", "--fake-no-relay"]) {
    const client = await server(fake);
    const id = client.nextId;
    const call = client.tool("browser_new_tab", { profile: "clean" });
    call.catch(() => {}); // a canceled request is not answered
    await until("it started", () => folders(pidOf(client)).length === 1);
    await sleep(500);
    const canceled = Date.now();
    client.notify("notifications/cancelled", { requestId: id });
    await until(
      "its folder is gone",
      () => folders(pidOf(client)).length === 0,
    );
    assert.ok(Date.now() - canceled < 10000, fake);
    const profiles = await profilesOf(client);
    assert.deepEqual(profiles, []);
    await client.close();
  }
});

test("what a page keeps in memory is saved to a file, from a separate browser only", async (t) => {
  if (skip) {
    t.skip(skip);
    return;
  }
  const saved = path.join(root, "saved");
  const files = () => (existsSync(saved) ? readdirSync(saved) : []);
  const look = (client, tab_id, save = true) =>
    client.tool("browser_performance", { action: "memory", tab_id, save });
  const all = ({ result }) => result.content.map(({ text }) => text).join("\n");
  const open = async (fake) => {
    const client = await server(fake, {
      CHROME_CONTROL_MCP_OUTPUT_DIR: saved,
    });
    const args = { profile: "clean" };
    return [client, (await client.json("browser_new_tab", args)).tab_id];
  };

  const [client, first] = await open("--fake-first-tab=40");
  const { tab_id } = await client.json("browser_new_tab", { profile: "clean" });
  const without = all(await look(client, tab_id, false));
  assert.match(without, /"heap_mb": ?1.5/);
  assert.doesNotMatch(without, /snapshot|target/);
  assert.deepEqual(files(), []);

  for (const tab of [tab_id, first]) {
    const reply = all(await look(client, tab));
    assert.match(reply, /"heap_mb": ?1.5/);
    assert.doesNotMatch(reply, /target/, "nor is the tab's other name told");
    const [, file] = /DevTools: (.*\.heapsnapshot)$/m.exec(reply);
    assert.equal(path.dirname(realpathSync(file)), realpathSync(saved));
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {
      of: `target-${tab} é`,
    });
  }
  assert.equal(files().length, 2);
  assert.equal((await look(client, tab_id, false)).isError, false);

  // Nor does the user's own browser give one, which is said before anything is asked of the page.
  const users = userBrowser(700);
  await connected(client, 2);
  const theirs = await client.json("browser_new_tab", { profile: "work" });
  const refusal = await look(client, theirs.tab_id);
  assert.equal(refusal.isError, true);
  assert.match(refusal.text, /profile "clean"/);
  assert.equal((await look(client, theirs.tab_id, false)).isError, false);
  await client.close();
  users.kill("SIGKILL");

  // One that comes to nothing leaves no part of a file, and the numbers are told all the same.
  const [other, tab] = await open("--fake-snapshot=refused");
  const reply = all(await look(other, tab));
  assert.match(reply, /"heap_mb": ?1.5/);
  assert.match(reply, /There is no heap snapshot: Not now/);
  assert.equal(files().length, 2);
  await other.close();

  const [slow, slowTab] = await open("--fake-snapshot=endless");
  const id = slow.nextId;
  look(slow, slowTab).catch(() => {}); // a canceled request is not answered
  await until("it is being written", () => files().length === 3);
  slow.notify("notifications/cancelled", { requestId: id });
  await until("what there was of it is gone", () => files().length === 2);
  assert.equal((await look(slow, slowTab, false)).isError, false);
  await slow.close();
});

test("one that will not close is ended", async (t) => {
  if (skip) {
    t.skip(skip);
    return;
  }
  const client = await server("--fake-stays");
  const tab = await client.json("browser_new_tab", { profile: "clean" });
  const released = await release(client);
  assert.match(released, /"clean" is closed/);
  assert.equal(alive(tab.browser_pid), false);
  assert.deepEqual(folders(pidOf(client)), []);
  await client.close();
});

test("one the user closed is noticed, and the next is new", async (t) => {
  if (skip) {
    t.skip(skip);
    return;
  }
  const client = await server();
  const tab = await client.json("browser_new_tab", { profile: "clean" });
  process.kill(tab.browser_pid, "SIGKILL");
  await until(
    "its end is noticed",
    async () => (await profilesOf(client)).length === 0,
  );
  const next = await client.tool("browser_new_tab", { profile: "clean" });
  assert.equal(next.isError, false, next.text);
  assert.notEqual(JSON.parse(next.text).browser_pid, tab.browser_pid);
  assert.match(next.result.content[1].text, /its tabs and sign-ins are gone/);
  const third = await client.tool("browser_new_tab", { profile: "clean" });
  assert.equal(third.result.content.length, 1, "it is told once");
  await client.close();
});

test("it ends with a server that was killed, and the next server cleans up", async (t) => {
  if (skip) {
    t.skip(skip);
    return;
  }
  const client = await server();
  const tab = await client.json("browser_new_tab", { profile: "clean" });
  const pid = pidOf(client);
  // One that runs beside it, whose browser is nobody else's to clean up.
  const beside = await server();
  const theirs = await beside.json("browser_new_tab", { profile: "clean" });
  client.child.kill("SIGKILL");
  await until("the browser ended", () => !alive(tab.browser_pid));
  assert.equal(folders(pid).length, 1, "nobody was left to delete it");
  const next = await server();
  assert.deepEqual(left(pid), []);
  assert.ok(whole(pidOf(beside)));
  assert.ok(alive(theirs.browser_pid));
  await next.close();
  await beside.close();
});

test("a server of another version leaves alone what is in use", async (t) => {
  if (skip) {
    t.skip(skip);
    return;
  }
  const older = await server();
  const tab = await older.json("browser_new_tab", { profile: "clean" });
  const gone = await server();
  await gone.json("browser_new_tab", { profile: "clean" });
  gone.child.kill("SIGKILL");
  await until("it ended", () => !alive(pidOf(gone)));

  // An update puts the new version in a folder of its own, beside the one that runs.
  const update = path.join(root, "update");
  mkdirSync(update);
  const program = path.join(update, path.basename(executable));
  copyFileSync(executable, program);
  const newer = await server(
    "",
    {
      PATH: `${path.dirname(executable)}${path.delimiter}${process.env.PATH}`,
    },
    program,
  );
  assert.deepEqual(left(pidOf(gone)), []);
  assert.ok(whole(pidOf(older)));
  assert.ok(alive(tab.browser_pid));
  assert.match(await release(older), /"clean" is closed/);
  assert.deepEqual(left(pidOf(older)), []);
  await newer.close();
  await older.close();
});

const saved = path.join(data, "saved-browsers");

// All a tool says, its notes after it, whether it is refused or not.
async function said(client, name, args) {
  const { result } = await client.tool(name, args);
  return result.content.map((block) => block.text).join("\n");
}

test("a saved browser is as it was the next time, in whichever server that is", async (t) => {
  if (skip) {
    t.skip(skip);
    return;
  }
  const client = await server();
  const shop = { profile: "Saved:Shop" };
  const first = await client.tool("browser_new_tab", shop);
  const tab = JSON.parse(first.text);
  assert.deepEqual([tab.profile, tab.starts_on_profile], ["saved:shop", 1]);
  assert.match(first.result.content[1].text, /There was no saved browser "sa/);
  assert.ok(tab.switches.includes("--restore-last-session"));
  const [listed] = await profilesOf(client);
  assert.deepEqual(
    [listed.name, listed.separate_browser],
    ["saved:shop", true],
  );

  // One server has it at a time, and it is not deleted while one does.
  const other = await server();
  await refused(other, shop, /"saved:shop" is open in another server/);
  assert.deepEqual(left(pidOf(other)), []);
  for (const each of [client, other]) {
    assert.match(
      await said(each, "browser_release", { delete_saved: "saved:shop" }),
      /is open\. Release its tabs first/,
    );
  }
  assert.match(
    await release(client),
    /"saved:shop" is closed\. What was signed in to in it is kept/,
  );
  assert.equal(alive(tab.browser_pid), false);
  assert.deepEqual(left(), []);
  assert.deepEqual(readdirSync(saved), ["saved-shop"]);

  const second = await other.tool("browser_new_tab", shop);
  assert.equal(JSON.parse(second.text).starts_on_profile, 2);
  assert.doesNotMatch(
    second.result.content.map((block) => block.text).join("\n"),
    /saved browser/,
    "there is nothing to say of it",
  );
  // An empty one beside it has nothing of it, and does not ask Chrome to go on where it left off.
  const empty = await other.json("browser_new_tab", { profile: "clean:shop" });
  assert.equal(empty.starts_on_profile, 1);
  assert.ok(!empty.switches.includes("--restore-last-session"));
  await release(other, { tab_id: empty.tab_id });

  // Killed with its server, it is there for the next.
  other.child.kill("SIGKILL");
  await until("it ended", () => !alive(pidOf(other)));
  const third = await client.json("browser_new_tab", shop);
  assert.equal(third.starts_on_profile, 3);
  assert.deepEqual(
    (await client.json("browser_extension_status")).running.saved_browsers,
    ["saved:shop"],
  );
  process.kill(third.browser_pid, "SIGKILL");
  await until("its end is seen", () => left(pidOf(client)).length === 0);
  const fourth = await client.tool("browser_new_tab", shop);
  assert.equal(JSON.parse(fourth.text).starts_on_profile, 4);
  assert.match(fourth.result.content[1].text, /its tabs are gone\. It is open/);
  await client.close();
  assert.deepEqual(readdirSync(saved), ["saved-shop"]);
});

test("a saved browser is deleted when asked to, and nothing else is", async (t) => {
  if (skip) {
    t.skip(skip);
    return;
  }
  const client = await server();
  for (const name of ["saved:a", "saved:con"]) {
    await client.json("browser_new_tab", { profile: name });
  }
  await release(client);
  const drop = async (args) => await said(client, "browser_release", args);
  for (const args of [
    { delete_saved: "clean" },
    { delete_saved: "a" },
    { delete_saved: "saved:../a" },
    { delete_saved: "saved:a", keep_open: true },
  ]) {
    assert.match(await drop(args), /stands alone and names a saved browser/);
  }
  assert.match(
    await drop({ delete_saved: "saved:b" }),
    /no saved browser "saved:b"\. There is: saved:a, saved:con/,
  );
  assert.match(await drop({ delete_saved: "saved:a" }), /"saved:a" and .* del/);
  const { running } = await client.json("browser_extension_status");
  assert.ok(running.saved_browsers.includes("saved:con"));
  assert.ok(!running.saved_browsers.includes("saved:a"));
  const again = await client.json("browser_new_tab", { profile: "saved:a" });
  assert.equal(again.starts_on_profile, 1, "a new, empty one");
  await client.close();

  const off = await server("", { CHROME_CONTROL_MCP_CLEAN_BROWSER: "off" });
  assert.match(
    await said(off, "browser_release", { delete_saved: "saved:con" }),
    /turned off on this server/,
  );
  assert.ok(existsSync(path.join(saved, "saved-con")));
  await off.close();
});

test("one that another browser is only just done with is waited for", async (t) => {
  if (skip) {
    t.skip(skip);
    return;
  }
  const client = await server("--fake-in-use");
  const tab = await client.json("browser_new_tab", { profile: "saved:busy" });
  assert.equal(tab.starts_on_profile, 2);
  await refused(client, { profile: "clean" }, /did not start/);
  await client.close();
});

test("it stays with the browser it was made in", async (t) => {
  if (skip) {
    t.skip(skip);
    return;
  }
  // Two that are installed, of which the user runs one and later the other.
  const installed = ["one", "other"].map((name) => {
    const to = path.join(root, name);
    cpSync(path.dirname(browser), to, { recursive: true });
    // A running program is known by the path it really has, without links (macOS's /tmp is one).
    return realpathSync.native(path.join(to, path.basename(browser)));
  });
  for (const running of installed) {
    const client = await server("", {
      CHROME_CONTROL_MCP_CLEAN_BROWSER_PATH: "",
    });
    const users = userBrowser(700, { program: running });
    await connected(client);
    const empty = await client.json("browser_new_tab", { profile: "clean" });
    const kept = await client.json("browser_new_tab", { profile: "saved:own" });
    assert.equal(path.normalize(empty.switches[0]), running);
    assert.equal(path.normalize(kept.switches[0]), installed[0]);
    await client.close();
    users.kill("SIGKILL");
    await until("the user's browser ended", () => !alive(users.pid));
  }

  // Without that one, what is kept is left alone and not opened in another.
  rmSync(path.dirname(installed[0]), { recursive: true, maxRetries: 10 });
  const client = await server("", {
    CHROME_CONTROL_MCP_CLEAN_BROWSER_PATH: "",
  });
  const users = userBrowser(700, { program: installed[1] });
  await connected(client);
  const why = await refused(
    client,
    { profile: "saved:own" },
    /"saved:own" was made in .+, which is no longer there/,
  );
  assert.ok(why.includes(installed[0]), why);
  assert.deepEqual(left(pidOf(client)), []);
  assert.ok(readdirSync(saved).includes("saved-own"));
  await release(client, { delete_saved: "saved:own" });
  const anew = await client.json("browser_new_tab", { profile: "saved:own" });
  assert.equal(path.normalize(anew.switches[0]), installed[1]);
  await client.close();
  users.kill("SIGKILL");
});

test("a tab with the number of another browser's is never acted on", async (t) => {
  if (skip) {
    t.skip(skip);
    return;
  }
  const client = await server("--fake-first-tab=700");
  const users = userBrowser(700);
  await connected(client);
  const theirs = await client.json("browser_new_tab", { profile: "work" });
  assert.equal(theirs.tab_id, 700);
  await refused(
    client,
    { profile: "clean" },
    /"clean" gave a tab or a window the number of one in another browser/,
  );
  assert.deepEqual(folders(pidOf(client)), []);
  assert.ok(alive(users.pid));
  const released = await client.json("browser_release", { tab_id: 700 });
  assert.equal(released.tabs_still_held, 0, "theirs is still reached by it");
  await client.close();
  users.kill("SIGKILL");
});

test("nor is a window", async (t) => {
  if (skip) {
    t.skip(skip);
    return;
  }
  const client = await server("--fake-window=900");
  const users = userBrowser(700, { more: ["--fake-window=900"] });
  await connected(client);
  const own = await client.json("browser_new_tab", { profile: "clean" });
  const listed = await client.tool("browser_windows");
  assert.equal(listed.isError, true, listed.text);
  assert.match(
    listed.text,
    /"clean" gave a tab or a window the number of one in another browser/,
  );
  assert.equal(alive(own.browser_pid), false);
  assert.ok(alive(users.pid));
  const { windows: theirs } = await client.json("browser_windows");
  assert.deepEqual(
    theirs.map((each) => each.window_id),
    [900],
  );
  await client.close();
  users.kill("SIGKILL");
});
