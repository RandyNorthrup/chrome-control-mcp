// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
//
// A page that does not answer.
//
// Chrome keeps back every command meant for a page while its next address has not answered, and
// while a script of its own keeps it busy. The server sends one command at a time, so one such page
// used to hold up every tab until the bridge gave the extension up. What is checked: the command
// that met it fails in time and says why, the ones after it find out quickly, other tabs never
// notice, a page that is merely slow is waited for, and going elsewhere frees the tab.
//
// The worker runs on a clock SPEED times as fast as ours; every time below is by its clock.
// tests/e2e/silent_page_e2e.mjs checks the same against a real Chrome.

import { test } from "node:test";
import assert from "node:assert/strict";

import { attachedBrowser } from "./browser_model.mjs";
import { fastClock, settle } from "./extension_harness.mjs";

const SPEED = 25;
const URL_HERE = "https://site.test/";
const plain = (value) => JSON.parse(JSON.stringify(value));

// A browser with two tabs held, whose pages answer as pages do until told otherwise.
async function browser(t, overrides = {}) {
  const clock = fastClock(SPEED);
  const held = new Map(); // tab id -> commands its page has not answered
  const delays = new Map(); // tab id -> how long its page takes over a command
  const answer = (method, params) => {
    if (method === "DOMSnapshot.captureSnapshot") {
      return {
        documents: [
          {
            nodes: { nodeName: [0], backendNodeId: [101], attributes: [[]] },
            layout: { nodeIndex: [0], bounds: [[0, 0, 100, 40]], styles: [[]] },
          },
        ],
        strings: ["BUTTON"],
      };
    }
    if (method === "Accessibility.getFullAXTree") {
      return {
        nodes: [
          {
            nodeId: "n1",
            role: { value: "button" },
            name: { value: "Save" },
            backendDOMNodeId: 101,
          },
        ],
      };
    }
    if (method === "Runtime.evaluate" && params.returnByValue) {
      return { result: { value: null } };
    }
    if (method === "Page.getFrameTree") {
      return { frameTree: { frame: { id: "MAIN", url: URL_HERE } } };
    }
    return {};
  };
  let trigger = "";
  const release = (tabId) => {
    const waiting = held.get(tabId) ?? [];
    held.delete(tabId);
    for (const go of waiting) {
      go();
    }
  };
  const b = await attachedBrowser("100", {
    exported: ["setCurrentTab", "holdTab"],
    live: "sessions",
    globals: clock.globals,
    overrides,
    cdp: (tabId, method, params) => {
      if (method === "Page.stopLoading") {
        Object.assign(b.tabs.get(tabId), { pendingUrl: "" });
        release(tabId);
        return {};
      }
      if (method === trigger) {
        trigger = "";
        held.set(tabId, []);
      }
      if (held.has(tabId)) {
        return new Promise((resolve) => {
          held.get(tabId).push(() => resolve(answer(method, params)));
        });
      }
      const delay = delays.get(tabId)?.(method, params) ?? 0;
      return delay > 0
        ? clock.sleep(delay).then(() => answer(method, params))
        : answer(method, params);
    },
  });
  const [tab, other] = ["one", "two"].map((title) => {
    const made = b.addTab({ url: URL_HERE + title, title, status: "complete" });
    b.worker.holdTab(b.session, b.copy(made), "opened");
    return made;
  });
  b.worker.setCurrentTab(b.session, b.copy(tab));
  await settle();
  let asked = 0;
  const ask = async (cmd, args = {}) => {
    const started = clock.now();
    const id = "s-" + ++asked;
    b.port.emit({ type: "command", id, cmd, tab_id: tab.id, ...args });
    for (;;) {
      const reply = b.port.posted.find(
        (frame) => frame.id === id && frame.type !== "progress",
      );
      if (reply) {
        return { ...plain(reply), ms: clock.now() - started };
      }
      assert.ok(clock.now() - started < 100000, cmd + " did not answer");
      await new Promise((resolve) => {
        setTimeout(resolve, 1);
      });
    }
  };
  // Attached, and drawn on, before anything goes wrong.
  for (const { id } of [tab, other]) {
    const first = await ask("snapshot", { tab_id: id });
    assert.equal(first.type, "result", JSON.stringify(first));
  }
  t.after(() => [...held.keys()].forEach(release));
  return {
    ...b,
    tab,
    other,
    ask,
    sleep: clock.sleep,
    release,
    delays,
    // From now on the page in tab @p tabId says nothing; with @p address, for want of that one.
    silence(tabId, address = "") {
      held.set(tabId, []);
      Object.assign(b.tabs.get(tabId), { pendingUrl: address });
    },
    // The page next asked @p method answers neither that nor anything after it.
    silenceOn(method) {
      trigger = method;
    },
    sent: (method) =>
      b.calls.cdp.filter((call) => call.method === method).length,
  };
}

const between = (reply, low, high) =>
  assert.ok(
    reply.ms >= low && reply.ms <= high,
    `${reply.ms} ms is not ${low} to ${high}: ${JSON.stringify(reply)}`,
  );

test("a page waiting for its next address fails the command in time, and says so", async (t) => {
  const b = await browser(t);
  b.silence(b.tab.id, URL_HERE + "stalled");
  let reply = await b.ask("snapshot");
  assert.equal(reply.type, "error", JSON.stringify(reply));
  assert.match(reply.error, /waiting for the server of its next address/);
  assert.doesNotMatch(
    reply.error,
    /stalled/,
    "whose address is not its to say",
  );
  between(reply, 14000, 20000);
  reply = await b.ask("snapshot");
  assert.match(reply.error, /waiting for the server/);
  between(reply, 0, 3000);
  // The other tab, meanwhile, is as quick as ever.
  reply = await b.ask("snapshot", { tab_id: b.other.id });
  assert.equal(reply.type, "result", JSON.stringify(reply));
  between(reply, 0, 1500);
});

test("an action that sets off to such a page, or was to open it, is answered in the same time", async (t) => {
  let setOff = null;
  const b = await browser(t, {
    "tabs.update": async (id) => {
      setOff();
      return b.copy(b.tabs.get(id));
    },
  });
  setOff = () => {
    for (const name of ["RequestedNavigation", "StartedNavigating"]) {
      b.fire("debugger.onEvent", { tabId: b.tab.id }, "Page.frame" + name, {
        frameId: "MAIN",
      });
    }
    b.silence(b.tab.id, URL_HERE + "stalled");
  };
  // From the key on Chrome keeps back what the page is asked, so what it changed is waited for too.
  b.delays.set(b.tab.id, (method, params) => {
    if (method === "Input.dispatchKeyEvent" && params.type === "keyUp") {
      b.delays.delete(b.tab.id);
      setOff();
    }
    return 0;
  });
  let reply = await b.ask("pressKey", { keys: "a" });
  assert.equal(reply.type, "result", JSON.stringify(reply));
  assert.equal(reply.payload.changes.loading, true);
  between(reply, 14000, 20000);

  b.release(b.tab.id);
  Object.assign(b.tabs.get(b.tab.id), { pendingUrl: "" });
  reply = await b.ask("navigate", { url: URL_HERE + "stalled" });
  assert.equal(reply.type, "result", JSON.stringify(reply));
  assert.equal(reply.payload.load_complete, false);
  between(reply, 14000, 20000);
});

test("the page that then opens is given its own time to answer", async (t) => {
  const b = await browser(t);
  b.silence(b.tab.id, URL_HERE + "stalled");
  assert.equal((await b.ask("snapshot")).type, "error");
  await b.sleep(60000);
  // It is there, and busy with itself for longer than a stalled tab is given.
  Object.assign(b.tabs.get(b.tab.id), { pendingUrl: "" });
  const waiting = b.ask("snapshot");
  await b.sleep(6000);
  b.release(b.tab.id);
  const reply = await waiting;
  assert.equal(reply.type, "result", JSON.stringify(reply));
});

test("a page kept busy by its own script fails the command, and only that tab", async (t) => {
  const b = await browser(t);
  // By what the key did, as an endless click handler is: until then the page answered.
  b.silenceOn("Input.dispatchKeyEvent");
  let reply = await b.ask("pressKey", { keys: "a" });
  assert.equal(reply.type, "error", JSON.stringify(reply));
  assert.match(reply.error, /does not answer: a script of its own/);
  between(reply, 19000, 30000);
  for (const cmd of ["snapshot", "read"]) {
    reply = await b.ask(cmd);
    assert.equal(reply.type, "error", JSON.stringify(reply));
    between(reply, 0, 7000);
  }
  reply = await b.ask("snapshot", { tab_id: b.other.id });
  assert.equal(reply.type, "result", JSON.stringify(reply));
  between(reply, 0, 1500);
});

test("a page that was busy and is no more is believed", async (t) => {
  const b = await browser(t);
  b.silence(b.tab.id);
  assert.equal((await b.ask("pressKey", { keys: "a" })).type, "error");
  const waiting = b.ask("snapshot");
  await b.sleep(900);
  b.release(b.tab.id);
  let reply = await waiting;
  assert.equal(reply.type, "result", JSON.stringify(reply));
  // And from then on a slow answer is a slow answer again.
  b.delays.set(b.tab.id, () => 5000);
  reply = await b.ask("snapshot");
  assert.equal(reply.type, "result", JSON.stringify(reply));
});

test("a page that comes round after it was given up on starts afresh", async (t) => {
  const b = await browser(t);
  b.silenceOn("Input.dispatchKeyEvent");
  assert.equal((await b.ask("pressKey", { keys: "a" })).type, "error");
  await b.sleep(30000);
  b.release(b.tab.id);
  await b.sleep(200);
  // Its very next command is one the page takes a while over.
  b.delays.set(b.tab.id, () => 6000);
  const reply = await b.ask("snapshot");
  assert.equal(reply.type, "result", JSON.stringify(reply));
});

test("a page that is only slow is waited for, longest for all it holds", async (t) => {
  const b = await browser(t);
  b.delays.set(b.tab.id, (method) =>
    method === "DOMSnapshot.captureSnapshot" ? 35000 : 12000,
  );
  const reply = await b.ask("snapshot");
  assert.equal(reply.type, "result", JSON.stringify(reply));
  between(reply, 30000, 90000);
  // Not for ever: a page that never finishes it is silent too.
  b.delays.set(b.tab.id, (method) =>
    method === "DOMSnapshot.captureSnapshot" ? 80000 : 0,
  );
  const never = await b.ask("snapshot");
  assert.equal(never.type, "error", JSON.stringify(never));
  between(never, 44000, 52000);
});

test("going elsewhere ends what held the page up, and nothing when nothing did", async (t) => {
  const go = (b) => ({
    "tabs.update": (id, props) => {
      setTimeout(() => {
        // The page that was there is gone, and what it was asked with it.
        b().release(id);
        Object.assign(b().tabs.get(id), { url: props.url, status: "complete" });
        b().fire("tabs.onUpdated", id, { status: "complete" }, {});
      }, 1);
      return Promise.resolve({});
    },
  });
  for (const [address, stops] of [
    [null, 0],
    [URL_HERE + "stalled", 1],
    ["", 0],
  ]) {
    let b = null;
    b = await browser(
      t,
      go(() => b),
    );
    if (address !== null) {
      b.silence(b.tab.id, address);
    }
    const reply = await b.ask("navigate", { url: URL_HERE + "elsewhere" });
    assert.equal(reply.type, "result", JSON.stringify(reply));
    assert.equal(reply.payload.url, URL_HERE + "elsewhere");
    assert.equal(b.sent("Page.stopLoading"), stops, `for ${address}`);
    between(reply, 0, 6000);
    // Looking at a page never ends the load it is waiting for.
    b.silence(b.tab.id, URL_HERE + "stalled");
    assert.equal((await b.ask("snapshot")).type, "error");
    assert.equal(b.sent("Page.stopLoading"), stops, `for ${address}`);
  }
});

test("a wait ends when it said it would, whatever the page does", async (t) => {
  const b = await browser(t);
  for (const address of [URL_HERE + "stalled", ""]) {
    b.silence(b.tab.id, address);
    const reply = await b.ask("waitFor", { text: "Never", timeout_ms: 3000 });
    assert.equal(reply.type, "result", JSON.stringify(reply));
    assert.equal(reply.payload.timed_out, true);
    assert.match(
      reply.payload.note,
      address ? /waiting for the server/ : /does not answer/,
    );
    between(reply, 2900, 6500);
    b.release(b.tab.id);
  }
});

test("a wait outlasts an address that is slow to answer", async (t) => {
  const b = await browser(t);
  b.silence(b.tab.id, URL_HERE + "stalled");
  const waiting = b.ask("waitFor", {
    url_contains: "arrived",
    text: undefined,
    timeout_ms: 60000,
  });
  await b.sleep(30000);
  Object.assign(b.tabs.get(b.tab.id), {
    pendingUrl: "",
    url: URL_HERE + "arrived",
  });
  b.release(b.tab.id);
  const reply = await waiting;
  assert.equal(reply.type, "result", JSON.stringify(reply));
  assert.equal(reply.payload.satisfied, true, JSON.stringify(reply));
  between(reply, 29000, 40000);
});

test("a tab with no page to put a style sheet in yet does not hold its command", async (t) => {
  const b = await browser(t, {
    "scripting.insertCSS": () => new Promise(() => {}),
  });
  const reply = await b.ask("snapshot");
  assert.equal(reply.type, "result", JSON.stringify(reply));
  between(reply, 0, 3000);
});
