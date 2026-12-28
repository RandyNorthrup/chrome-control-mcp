// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
//
// What a navigation is reported as when it does not simply open its page.
//
// Chrome puts a page of its own where an address could not be loaded, under that address, and calls
// the load complete; and an address that answers with a file, or with nothing, leaves the tab as it
// was and says no more. Read off the tab alone, the first looks like success and the second like a
// page that is for ever loading. The model here fires the events Chrome fires for each, in its order.
//
// tests/e2e/page_truth_e2e.mjs checks the same replies against a real Chrome.

import { test } from "node:test";
import assert from "node:assert/strict";

import { attachedBrowser, command } from "./browser_model.mjs";
import { fastClock, settle } from "./extension_harness.mjs";

const BASE = "https://site.test/";
const DEAD = BASE + "dead";
const REFUSED = "net::ERR_CONNECTION_REFUSED";
const WAITS = ["load", "domcontentloaded", "commit"];
const plain = (value) => JSON.parse(JSON.stringify(value));
const sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

// A browser whose tab goes where it is sent, and finds there what @p site says of the address:
// { status } of a page, { refused: error, at: address } for one that could not be loaded (at the
// address it led to), { nothing: true } for a file or an empty answer, { hops: address, after: ms }
// for a page that sends itself elsewhere before it has finished, or { cut: error } for one whose
// rest never came. Any other address is a page.
//
// The tab has been to `before` of the address it is at, and has gone back from `after`. Its own goBack
// and goForward are Chrome's, which pass over pages nobody touched: here, to one long before or after.
const HISTORY = ["long-before", "before", "", "after", "long-after"].map(
  (name, i) => ({ id: 40 + i, url: BASE + name, title: name }),
);

const at = (currentIndex) => () => ({ currentIndex, entries: HISTORY });

async function browse(
  site,
  { status = null, history = at(2), from = BASE, refusing = 0 } = {},
) {
  let b = null;
  const statuses = new Map();
  const event = (name, tabId, details) =>
    b.fire("webNavigation." + name, { tabId, frameId: 0, ...details });
  const set = (tabId, props) => Object.assign(b.tabs.get(tabId), props);
  const complete = (tabId, title) => {
    set(tabId, { status: "complete", title });
    b.fire(
      "tabs.onUpdated",
      tabId,
      { status: "complete" },
      b.copy(b.tabs.get(tabId)),
    );
  };
  // The tab is at the address before anything says whether that is a page.
  const moveTo = async (tabId, url) => {
    set(tabId, { url, pendingUrl: "" });
    b.fire("tabs.onUpdated", tabId, { url }, b.copy(b.tabs.get(tabId)));
    await sleep(5);
  };
  const arrive = async (tabId, url) => {
    event("onBeforeNavigate", tabId, { url });
    await sleep(5);
    const found = site[url] ?? {};
    if (found.nothing) {
      event("onErrorOccurred", tabId, { url, error: "net::ERR_ABORTED" });
      set(tabId, { status: "complete", pendingUrl: "" });
      return;
    }
    if (found.refused) {
      await moveTo(tabId, found.at ?? url);
      event("onErrorOccurred", tabId, {
        url: found.at ?? url,
        error: found.refused,
      });
      complete(tabId, "site.test");
      return;
    }
    await moveTo(tabId, url);
    event("onCommitted", tabId, { url });
    statuses.set(tabId, found.status ?? 200);
    if (found.hops) {
      set(tabId, { pendingUrl: found.hops });
      event("onErrorOccurred", tabId, { url, error: "net::ERR_ABORTED" });
      await sleep(found.after);
      await arrive(tabId, found.hops);
      return;
    }
    if (found.cut) {
      event("onErrorOccurred", tabId, { url, error: found.cut });
    }
    complete(tabId, "A page");
  };
  const opened = [];
  const start = (tabId, url) => {
    const { attached } = b.session.tabs.get(tabId) || {};
    const fetches = b.calls.cdp.filter(({ method }) =>
      /^Fetch\..*able$/.test(method),
    );
    const held = attached && fetches.at(-1)?.method === "Fetch.enable";
    opened.push([url, held ? "held for its rules" : "let through"]);
    set(tabId, { status: "loading", pendingUrl: url });
    void arrive(tabId, url);
    return Promise.resolve(b.copy(b.tabs.get(tabId)));
  };
  b = await attachedBrowser("100", {
    exported: ["setCurrentTab"],
    live: "sessions",
    cdp: (tabId, method, params) => {
      if (method === "Page.getNavigationHistory") {
        return history();
      }
      if (method === "Page.navigateToHistoryEntry") {
        const { url } = history().entries.find((e) => e.id === params.entryId);
        const going = start(tabId, url).then(() => ({}));
        return url.startsWith("chrome:")
          ? going.then(() => {
              b.fire("debugger.onDetach", { tabId }, "target_closed");
              throw new Error("Detached while handling command.");
            })
          : going;
      }
      return undefined;
    },
    overrides: {
      "debugger.attach": ({ tabId }) =>
        /^chrome:/.test(b.tabs.get(tabId).url)
          ? sleep(refusing).then(() => {
              throw new Error("Cannot attach to this target.");
            })
          : Promise.resolve(),
      "tabs.update": (id, props) => start(id, props.url),
      "tabs.reload": (id) => start(id, b.tabs.get(id).url),
      "tabs.goBack": (id) =>
        site.nothingBefore
          ? Promise.reject(new Error("Cannot find a next page in history."))
          : start(id, BASE + "long-before"),
      "tabs.goForward": (id) => start(id, BASE + "long-after"),
      "tabs.create": (props) => {
        const tab = b.addTab({ windowId: props.windowId, url: "", title: "" });
        b.fire("tabs.onCreated", b.copy(tab));
        return start(tab.id, props.url);
      },
      "scripting.executeScript": ({ target, func }) => {
        if (!String(func).includes("responseStatus")) {
          return Promise.resolve([]);
        }
        return status
          ? status()
          : Promise.resolve([{ result: statuses.get(target.tabId) }]);
      },
    },
  });
  const tab = b.addTab({ url: from, title: "Start", status: "complete" });
  b.worker.setCurrentTab(b.session, b.copy(tab));
  await settle();
  let asked = 0;
  return {
    listening: b.listening,
    opened,
    url: () => b.tabs.get(tab.id).url,
    cancel: () => b.port.emit({ type: "cancel" }),
    detach: (reason) => b.fire("debugger.onDetach", { tabId: tab.id }, reason),
    // The reply to a command, and how long it took.
    async ask(cmd, args = {}) {
      const started = Date.now();
      const id = "n-" + ++asked;
      b.port.emit({ type: "command", id, cmd, tab_id: tab.id, ...args });
      for (;;) {
        const reply = b.port.posted.find(
          (frame) => frame.id === id && frame.type !== "progress",
        );
        if (reply) {
          return { ...plain(reply), ms: Date.now() - started };
        }
        assert.ok(Date.now() - started < 5000, cmd + " did not answer");
        await sleep(5);
      }
    },
  };
}

test("an address that cannot be loaded is an error that says why", async () => {
  for (const wait_until of WAITS) {
    const b = await browse({
      [DEAD]: { refused: "net::ERR_NAME_NOT_RESOLVED" },
    });
    const reply = await b.ask("navigate", { url: DEAD, wait_until });
    assert.equal(reply.type, "error", JSON.stringify(reply));
    assert.equal(
      reply.error,
      DEAD +
        " did not load: net::ERR_NAME_NOT_RESOLVED. The tab holds no page of that address.",
    );
  }
});

test("so is a reload, a step back or a step forward onto one", async () => {
  const b = await browse({
    [BASE]: { refused: REFUSED },
    [BASE + "before"]: { refused: REFUSED },
    [BASE + "after"]: { refused: REFUSED },
  });
  for (const cmd of ["reload", "back", "forward"]) {
    const reply = await b.ask(cmd);
    assert.equal(reply.type, "error", cmd + ": " + JSON.stringify(reply));
    assert.match(reply.error, /did not load: net::ERR_CONNECTION_REFUSED/);
  }
});

test("a step back or forward is one entry, though nobody has touched the page there", async () => {
  const b = await browse({});
  assert.equal((await b.ask("back")).payload.url, BASE + "before");
  const again = await browse({});
  assert.equal((await again.ask("forward")).payload.url, BASE + "after");
});

test("a step past either end of a tab's history says so, and goes nowhere", async () => {
  for (const [cmd, currentIndex, side] of [
    ["back", 0, "before"],
    ["forward", 4, "after"],
  ]) {
    const b = await browse({}, { history: at(currentIndex) });
    const { error } = await b.ask(cmd);
    assert.equal(error, `This tab's history has no page ${side} this one.`);
    assert.equal(b.url(), BASE);
  }
});

test("a step onto a page the origin policy blocks is not taken", async () => {
  const blocked = { id: 41, url: "https://blocked.test/", title: "Secret" };
  const entries = [blocked, HISTORY[2]];
  const b = await browse({}, { history: () => ({ currentIndex: 1, entries }) });
  const origin_policy = { blocked: ["https://blocked.test"] };
  const { error } = await b.ask("back", { origin_policy });
  assert.match(error, /'https:\/\/blocked\.test' is blocked by origin policy/);
  assert.equal(b.url(), BASE);
});

test("a page the debugger may not attach to can be left like any other", async () => {
  const from = "chrome://newtab/";
  for (const [cmd, args, url] of [
    ["navigate", { url: BASE }, BASE],
    ["back", {}, BASE + "long-before"], // by Chrome's own way, for want of another
    ["forward", {}, BASE + "long-after"],
  ]) {
    const b = await browse({}, { from });
    const { payload } = await b.ask(cmd, { ...args, snapshot: true });
    assert.equal(payload.url, url, cmd);
    const { dom, url: to } = payload.changes;
    assert.deepEqual([dom, to], ["new document", url], cmd);
    // This stand-in for a page has no document, which is found out by looking into it.
    assert.match(payload.snapshot_error, /exposed no document node/, cmd);
  }
  // One that cannot be loaded, and one that is no page.
  const b = await browse(
    { [DEAD]: { refused: REFUSED }, [BASE + "file"]: { nothing: true } },
    { from },
  );
  const { payload } = await b.ask("navigate", { url: BASE + "file" });
  assert.match(payload.note, /./);
  assert.deepEqual(payload.changes, {});
  assert.match((await b.ask("navigate", { url: DEAD })).error, /did not load/);
  // What needs the page is refused as before.
  const c = await browse({}, { from });
  const { error } = await c.ask("click", { backendNodeId: 1 });
  assert.match(error, /will not let an extension control the page/);
});

test("the rules of a tab hold for the page it goes to from one of Chrome's own", async () => {
  const own = { id: 41, url: "chrome://newtab/", title: "New Tab" };
  const entries = [own, HISTORY[2], HISTORY[3]];
  const b = await browse({}, { history: () => ({ currentIndex: 1, entries }) });
  const rule = { action: "block", url: BASE + "pay*" };
  assert.equal((await b.ask("route", rule)).type, "result");
  assert.equal((await b.ask("back")).payload.url, own.url);
  b.opened.length = 0;
  for (const cmd of ["forward", "back", "reload"]) {
    assert.match((await b.ask(cmd)).error, /has rules \(browser_route\)/, cmd);
  }
  assert.deepEqual(b.opened, []);
  const { payload } = await b.ask("navigate", { url: BASE + "pay" });
  assert.equal(payload.url, BASE + "pay");
  assert.deepEqual(b.opened, [
    ["about:blank", "let through"],
    [BASE + "pay", "held for its rules"],
  ]);
});

test("nor does a tab with rules go anywhere once the command is given up", async () => {
  const own = { id: 41, url: "chrome://newtab/", title: "New Tab" };
  const entries = [own, HISTORY[2]];
  const b = await browse(
    {},
    { history: () => ({ currentIndex: 1, entries }), refusing: 60 },
  );
  const rule = { action: "block", url: BASE + "pay*" };
  assert.equal((await b.ask("route", rule)).type, "result");
  assert.equal((await b.ask("back")).payload.url, own.url);
  const asked = b.ask("navigate", { url: BASE + "pay" });
  await sleep(20);
  b.cancel();
  assert.equal((await asked).type, "error");
  await sleep(150);
  assert.equal(b.url(), own.url);
});

test("a step back to a page that sends the tab on again says so", async () => {
  const hop = { hops: BASE, after: 20 };
  const b = await browse({ [BASE + "before"]: hop });
  const { payload } = await b.ask("back");
  assert.equal(payload.url, BASE);
  assert.match(payload.note, /sent the tab on to this one again/);
  assert.equal((await b.ask("forward")).payload.note, undefined);
  // One that opened no page is not taken for that.
  const c = await browse({ [BASE + "before"]: { nothing: true } });
  assert.match((await c.ask("back")).payload.note, /opened no page/);
});

test("a step onto a page the debugger may not follow to is answered with that page", async () => {
  const own = { id: 41, url: "chrome://newtab/", title: "New Tab" };
  const entries = [own, HISTORY[2]];
  const b = await browse({}, { history: () => ({ currentIndex: 1, entries }) });
  const { payload } = await b.ask("back");
  assert.deepEqual([payload.url, payload.load_complete], [own.url, true]);
  assert.equal(payload.changes.url, own.url);
});

test("where Chrome finds no page to go back to, another way there is named", async () => {
  const b = await browse({ nothingBefore: true }, { from: "chrome://newtab/" });
  const { error } = await b.ask("back");
  assert.match(error, /finds no page to go back to .* with browser_navigate/);
});

test("a navigation the user ends control in the middle of is given up", async () => {
  for (const reason of ["canceled_by_user", "target_closed"]) {
    const slow = BASE + "slow";
    const b = await browse({ [slow]: { hops: BASE + "end", after: 200 } });
    const asked = b.ask("navigate", { url: slow });
    await sleep(60);
    b.detach(reason);
    const reply = await asked;
    const waited = reply.type === "result" && reply.payload.load_complete;
    assert.equal(waited, reason === "target_closed", JSON.stringify(reply));
  }
});

test("a step that is called off before it is taken is not taken", async () => {
  const answers = [];
  const b = await browse(
    {},
    {
      history: () =>
        new Promise((resolve, reject) => {
          answers.push({ resolve: () => resolve(at(2)()), reject });
        }),
    },
  );
  for (const how of ["resolve", "reject"]) {
    const asked = b.ask("back");
    while (answers.length === 0) {
      await sleep(5);
    }
    b.cancel();
    answers.pop()[how](new Error("gone"));
    assert.equal((await asked).type, "error");
    await sleep(50);
    assert.equal(b.url(), BASE, how);
  }
});

test("a new tab is still named when its address cannot be loaded", async () => {
  const b = await browse({ [DEAD]: { refused: REFUSED } });
  const reply = await b.ask("newTab", { url: DEAD, tab_id: undefined });
  assert.equal(reply.type, "result", JSON.stringify(reply));
  assert.ok(Number.isInteger(reply.payload.tab_id));
  assert.equal(reply.payload.load_complete, false);
  assert.equal(reply.payload.load_error, REFUSED);
});

test("a failure is forgotten once a page has opened, and one page's is not another's", async () => {
  const b = await browse({ [DEAD]: { refused: REFUSED } });
  assert.equal((await b.ask("navigate", { url: DEAD })).type, "error");
  const reply = await b.ask("navigate", { url: BASE + "fine" });
  assert.equal(reply.type, "result", JSON.stringify(reply));
  assert.equal(reply.payload.load_complete, true);
  assert.equal(reply.payload.load_error, undefined);
  assert.equal(reply.payload.note, undefined);
  assert.equal(reply.payload.http_status, undefined, "200 goes without saying");
});

test("the address that failed is the one named, unless policy blocks it", async () => {
  const secret = "https://blocked.test/secret";
  const b = await browse({
    [BASE + "in"]: { refused: REFUSED, at: "https://login.test/" },
    [BASE + "out"]: { refused: REFUSED, at: secret },
  });
  const origin_policy = { blocked: ["https://blocked.test"] };
  let reply = await b.ask("navigate", { url: BASE + "in", origin_policy });
  assert.match(reply.error, /^https:\/\/login\.test\/ did not load/);
  reply = await b.ask("navigate", { url: BASE + "out", origin_policy });
  assert.equal(reply.type, "error");
  assert.doesNotMatch(JSON.stringify(reply), /blocked\.test\/secret/);
});

test("an address that answers with a file or nothing is told at once, as what it is", async () => {
  const file = BASE + "report.zip";
  const b = await browse({ [file]: { nothing: true } });
  for (const wait_until of WAITS) {
    const reply = await b.ask("navigate", { url: file, wait_until });
    assert.equal(reply.type, "result", JSON.stringify(reply));
    assert.equal(reply.payload.load_complete, false);
    assert.match(reply.payload.note, /opened no page/);
    assert.equal(reply.payload.url, BASE, "the tab is where it was");
    assert.ok(reply.ms < 2000, `${wait_until} took ${reply.ms} ms`);
  }
});

test("a page that sends itself elsewhere is waited for where it ends up", async () => {
  // Longer than a tab called off is watched for.
  const b = await browse({
    [BASE + "old"]: { hops: BASE + "new", after: 800 },
    [BASE + "older"]: { hops: DEAD, after: 100 },
    [DEAD]: { refused: REFUSED },
  });
  let reply = await b.ask("navigate", { url: BASE + "old" });
  assert.equal(reply.type, "result", JSON.stringify(reply));
  assert.equal(reply.payload.url, BASE + "new");
  assert.equal(reply.payload.load_complete, true);
  assert.equal(reply.payload.note, undefined);
  reply = await b.ask("navigate", { url: BASE + "older" });
  assert.match(reply.error ?? "", /dead did not load/, JSON.stringify(reply));
});

test("a page whose rest never came is shown, and said to be unfinished", async () => {
  const cut = "net::ERR_INCOMPLETE_CHUNKED_ENCODING";
  const b = await browse({ [BASE + "half"]: { cut } });
  const reply = await b.ask("navigate", { url: BASE + "half" });
  assert.equal(reply.type, "result", JSON.stringify(reply));
  assert.equal(reply.payload.url, BASE + "half");
  assert.equal(reply.payload.load_complete, false);
  assert.equal(reply.payload.load_error, cut);
});

test("a page the server calls an error says its status", async () => {
  const b = await browse({ [BASE + "gone"]: { status: 404 } });
  for (const [cmd, url] of [
    ["navigate", BASE + "gone"],
    ["newTab", BASE + "gone"],
    ["navigate", BASE + "fine"],
  ]) {
    const reply = await b.ask(cmd, { url });
    assert.equal(
      reply.payload.http_status,
      url.endsWith("gone") ? 404 : undefined,
    );
    assert.equal(reply.payload.load_complete, true, "it did load");
  }
});

test("a page too busy to give its status holds nothing up", async () => {
  for (const status of [
    () => new Promise(() => {}),
    () => Promise.reject(new Error("Cannot access a chrome:// URL")),
    () => {
      throw new Error("no such tab");
    },
  ]) {
    const b = await browse({ [BASE + "gone"]: { status: 404 } }, { status });
    const reply = await b.ask("navigate", { url: BASE + "gone" });
    assert.equal(reply.type, "result", JSON.stringify(reply));
    assert.equal(reply.payload.load_complete, true);
    assert.equal(reply.payload.http_status, undefined);
    assert.ok(reply.ms < 2000, `${reply.ms} ms`);
  }
});

test("an action that leads to an address that cannot be loaded says so", async () => {
  let b = null;
  let tab = null;
  let leads = "";
  const event = (method, params) =>
    b.fire("debugger.onEvent", { tabId: tab.id }, method, params);
  const goTo = (url) => {
    const lost = url === DEAD;
    // A frame of the page fails too, and is not what the tab came to.
    for (const [requestId, address, errorText] of [
      ["r1", url, REFUSED],
      ["r2", BASE + "advert", "net::ERR_BLOCKED_BY_RESPONSE"],
    ]) {
      event("Network.requestWillBeSent", {
        requestId,
        type: "Document",
        request: { url: address, method: "GET", headers: {} },
      });
      if (lost || requestId === "r2") {
        event("Network.loadingFailed", {
          requestId,
          type: "Document",
          errorText,
        });
      }
    }
    Object.assign(b.tabs.get(tab.id), { url });
    event("Page.frameNavigated", {
      frame: {
        id: "MAIN",
        ...(lost
          ? { url: "chrome-error://chromewebdata/", unreachableUrl: url }
          : { url }),
      },
    });
  };
  b = await attachedBrowser("100", {
    exported: ["setCurrentTab"],
    live: "sessions",
    cdp: (_tabId, method, params) => {
      if (
        method === "Runtime.evaluate" &&
        String(params.expression).includes("document.activeElement;")
      ) {
        return { result: { value: { tag: "body", id: "", name: "" } } };
      }
      if (
        method === "Input.dispatchKeyEvent" &&
        params.type === "keyUp" &&
        leads
      ) {
        goTo(leads);
      }
      return undefined;
    },
  });
  tab = b.addTab({ url: BASE, title: "Start", status: "complete" });
  b.worker.setCurrentTab(b.session, b.copy(tab));
  await settle();
  const press = async () => {
    const reply = await command(b.port, "pressKey", {
      tab_id: tab.id,
      keys: "a",
    });
    assert.equal(reply.type, "result", JSON.stringify(reply));
    return plain(reply.payload.changes);
  };
  leads = DEAD;
  let changes = await press();
  assert.equal(changes.dom, "new document");
  assert.equal(changes.load_error, REFUSED);
  leads = "";
  changes = await press();
  assert.equal(changes.load_error, undefined, "it is said once");
  leads = BASE + "fine";
  changes = await press();
  assert.equal(changes.dom, "new document");
  assert.equal(changes.load_error, undefined, "a page that opened has none");
});

// A page whose Enter key does what @p does says, for the tests of what a key leads to. It answers what
// it is asked: it was asked before the way elsewhere began, and nothing in it has changed.
async function keyedPage(does, globals = undefined) {
  let b = null;
  let tab = null;
  const event = (name, params = {}) =>
    b.fire("debugger.onEvent", { tabId: tab.id }, "Page." + name, {
      frameId: "MAIN",
      ...params,
    });
  b = await attachedBrowser("100", {
    exported: ["setCurrentTab"],
    live: "sessions",
    ...(globals ? { globals } : {}),
    cdp: (_tabId, method, params) => {
      if (method === "Page.getFrameTree") {
        return { frameTree: { frame: { id: "MAIN", url: BASE } } };
      }
      const asked = String((params && params.expression) || "");
      if (method === "Runtime.evaluate" && /mcp_changes__/.test(asked)) {
        const value = { count: 0, quietMs: 500, elements: 100, focusId: 1 };
        return { result: { value } };
      }
      if (
        method === "Runtime.evaluate" &&
        asked.includes("document.activeElement;")
      ) {
        return { result: { value: { tag: "body", id: "", name: "" } } };
      }
      if (method === "Input.dispatchKeyEvent" && params.type === "keyUp") {
        does.now(event);
      }
      return undefined;
    },
  });
  tab = b.addTab({ url: BASE, title: "Start", status: "complete" });
  b.worker.setCurrentTab(b.session, b.copy(tab));
  await settle();
  return {
    event,
    show: (page) => Object.assign(b.tabs.get(tab.id), page),
    press: async () => {
      const reply = await command(b.port, "pressKey", {
        tab_id: tab.id,
        keys: "Enter",
      });
      assert.equal(reply.type, "result", JSON.stringify(reply));
      return plain(reply.payload.changes);
    },
  };
}

test("an action that leads to another page is answered when that page is there, or will not come", async () => {
  const url = BASE + "next";
  const does = { now: null };
  const { event, show, press: pressed } = await keyedPage(does);
  const ask = (more) =>
    event("frameRequestedNavigation", { disposition: "currentTab", ...more });
  const start = () => {
    event("frameStartedNavigating", { navigationType: "differentDocument" });
    event("frameStartedLoading");
  };
  const stop = () => event("frameStoppedLoading");
  const arrive = () => {
    // Its address stands for its title until that has been read.
    show({ url, title: "site.test/next", status: "loading" });
    setTimeout(() => show({ title: "Next", status: "complete" }), 60);
    event("frameNavigated", { frame: { id: "MAIN", url } });
  };
  const press = async (what) => {
    show({ url: BASE, title: "Start" });
    does.now = what;
    const asked = Date.now();
    return { ...(await pressed()), took: Date.now() - asked };
  };
  const later = (ms, what) => setTimeout(what, ms);

  // Asked for, begun and there, each a while after the last.
  let said = await press(() => {
    ask();
    later(40, start);
    later(250, arrive);
  });
  assert.equal(said.dom, "new document");
  assert.equal(said.url, url);
  assert.equal(said.title, "Next");
  assert.ok(said.took >= 240, `answered after ${said.took} ms`);

  // A page kept whole: it is not asked for, and has stopped loading before it is there.
  said = await press(() => {
    event("frameStartedNavigating", {
      navigationType: "historyDifferentDocument",
    });
    later(60, stop);
    later(70, arrive);
  });
  assert.equal(said.dom, "new document");

  // Sent elsewhere on the way: what stops is the first.
  said = await press(() => {
    ask();
    start();
    later(40, () => {
      ask();
      stop();
    });
    later(60, start);
    later(200, arrive);
  });
  assert.equal(said.dom, "new document");

  // A file, or nothing: the page stays, and the answer comes as soon as that is known.
  said = await press(() => {
    ask();
    start();
    later(100, stop);
  });
  assert.equal(said.dom, "none");
  assert.equal(said.loading, undefined);
  assert.ok(said.took >= 90 && said.took < 700, `${said.took} ms`);

  // Asked for and never begun, as when the page is told to stay.
  said = await press(() => ask());
  assert.equal(said.dom, "none");
  assert.ok(said.took >= 900 && said.took < 3000, `${said.took} ms`);

  // Not a way elsewhere for this page: another tab, a place on the page, another frame.
  for (const what of [
    () => ask({ disposition: "newTab" }),
    () => event("frameStartedNavigating", { navigationType: "sameDocument" }),
    () => event("frameStartedLoading"),
    () => ask({ frameId: "ADVERT" }),
  ]) {
    said = await press(what);
    assert.equal(said.dom, "none");
    assert.ok(said.took < 700, `${what}: ${said.took} ms`);
  }
});

test("a server that keeps the next page waiting is said to", async () => {
  const clock = fastClock(20);
  const does = { now: null };
  const { press } = await keyedPage(does, clock.globals);
  let again = null;
  const setOff = (event) => {
    event("frameRequestedNavigation");
    event("frameStartedNavigating");
  };
  // Once, and by a page that asks for it over and over, which starts no new wait each time.
  for (const every of [0, 100]) {
    does.now = (event) => {
      setOff(event);
      again = every > 0 ? setInterval(setOff, every, event) : null;
    };
    const asked = clock.now();
    const said = await Promise.race([press(), clock.sleep(60000)]);
    const took = clock.now() - asked;
    clearInterval(again);
    assert.equal(said?.loading, true, `no answer in ${took} ms`);
    assert.ok(took >= 14000 && took < 25000, `answered after ${took} ms`);
  }
});

test("nothing is left listening once a navigation is over, however it ended", async () => {
  const b = await browse({
    [DEAD]: { refused: REFUSED },
    [BASE + "file"]: { nothing: true },
  });
  const watched = ["onBeforeNavigate", "onCommitted", "onErrorOccurred"];
  const listening = () =>
    watched.map((event) => b.listening("webNavigation." + event));
  const before = listening();
  for (const [cmd, url] of [
    ["navigate", DEAD],
    ["navigate", BASE + "file"],
    ["navigate", BASE + "fine"],
    ["newTab", DEAD],
    ["reload"],
  ]) {
    await b.ask(cmd, url ? { url } : {});
    assert.deepEqual(listening(), before, cmd);
  }
});
