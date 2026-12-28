// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
//
// Frames in a page: what is told of them, under a policy too, where they stand, what changed in them,
// and how they scroll.
//
// tests/e2e/same_site_frames_e2e.mjs checks the same promises against a real Chrome.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  lib,
  plain,
  numbered,
  layoutOf,
  treeOf,
  open,
  later,
  byId,
  sideBySide,
  SITE,
  buttons,
  shop,
  PAY,
  UNRELATED,
  request,
  press,
  acting,
  goes,
  leaves,
  boxOfHolder,
  ASKS_PAGE,
} from "./frames_model.mjs";
import { fastClock, settle } from "./extension_harness.mjs";

// -- what the pages of a tab have ------------------------------------------------------------------

test("a page Chrome had kept whole comes back with its frames of other sites", async () => {
  const b = await open(shop());
  const snapshot = async () =>
    buttons((await b.tool("snapshot", { include_frames: true })).nodes);
  const all = await snapshot();
  const top = (url, type) =>
    b.event("Page.frameNavigated", { frame: { id: "MAIN", url }, type });
  // Left for a page that has none: Chrome says they are gone, and then what the page is.
  b.event("Target.detachedFromTarget", { sessionId: "other" });
  top(`${SITE}/2`, "Navigation");
  const { childSessions, sessionToFrame } = b.session.tabs.get(b.tab.id);
  assert.deepEqual([childSessions.size, sessionToFrame.size], [0, 0]);
  // Back: Chrome names the frames first.
  const there = b.docs.filter(({ session }) => session === "other");
  for (const doc of there) {
    doc.session = "again";
  }
  b.attach(there[0]);
  top(`${SITE}/`, "BackForwardCacheRestore");
  b.docs.forEach(b.context);
  await settle();
  assert.deepEqual([...childSessions.keys()].length, 1);
  assert.deepEqual(await snapshot(), all);
});

test("a page reached from one of Chrome's own is looked at once it has settled", async () => {
  let b = null;
  let loaded = 0;
  const url = "https://app.test/";
  const root = shop();
  root.quiet = () => (loaded ? Date.now() - loaded - 400 : 1000);
  const go = (id) => {
    const doc = b.docs[0];
    const page = { url, status: "complete", title: "App" };
    Object.assign(b.tabs.get(id), page);
    const at = { tabId: id, frameId: 0, url };
    b.fire("webNavigation.onBeforeNavigate", at);
    b.fire("webNavigation.onCommitted", at);
    b.fire("tabs.onUpdated", id, page, b.copy(b.tabs.get(id)));
    Object.assign(doc, { url, inside: [] });
    doc.title = "Loading";
    loaded = Date.now();
    setTimeout(() => {
      doc.title = "Ready";
    }, 400);
    return Promise.resolve(b.copy(b.tabs.get(id)));
  };
  b = await open(root, {
    late: () => {
      const tab = b && b.session.tabs.get(b.tab.id);
      return tab && !tab.attached && !tab.attaching
        ? Promise.reject(new Error("Debugger is not attached to the tab."))
        : 0;
    },
    overrides: {
      "debugger.attach": ({ tabId }) =>
        b && b.tabs.get(tabId).url.startsWith("chrome:")
          ? Promise.reject(new Error("Cannot attach to this target."))
          : Promise.resolve(),
      "tabs.update": go,
    },
  });
  b.tabs.get(b.tab.id).url = "chrome://newtab/";
  b.fire("debugger.onDetach", { tabId: b.tab.id }, "target_closed");
  const reply = await b.tool("navigate", { url, snapshot: true });
  assert.equal(reply.snapshot_error, undefined);
  assert.ok(Date.now() - loaded >= 400, "it was waited for");
});

// -- what a capture shows ------------------------------------------------------------------------

test("a snapshot has every shown frame's content in its place, once", async () => {
  const { tool } = await open(shop());
  const { nodes, frames, ...rest } = await tool("snapshot", {
    include_frames: true,
  });
  assert.deepEqual(
    nodes.map((node) => [node.depth, node.role, node.name]),
    [
      [0, "rootwebarea", "MAIN"],
      [1, "button", "Main"],
      [1, "iframe", "to NEAR"],
      [2, "rootwebarea", "NEAR"],
      [3, "button", "Near"],
      [3, "iframe", "to DEEP"],
      [4, "rootwebarea", "DEEP"],
      [5, "button", "Deep"],
      [1, "iframe", "to FAR"],
      [2, "rootwebarea", "FAR"],
      [3, "button", "Far"],
      [1, "iframe", "to SPECK"],
      [1, "iframe", "to OTHER"],
      [0, "iframe", "iframe"], // the one not shown: that it is there is said, and nothing more
    ],
  );
  assert.deepEqual(
    frames.map((frame) => [frame.frameId, buttons(frame.nodes)]),
    [["OTHER", ["Other", "Inner"]]],
  );
  assert.equal(rest.iframesOmitted, false);
  assert.deepEqual(rest.omittedFrames, []);
  // The refs of a frame that is not listed are dropped.
  assert.deepEqual(rest.liveFrameIds.toSorted(), [
    "DEEP",
    "FAR",
    "INNER",
    "MAIN",
    "NEAR",
    "OTHER",
    "SPECK",
    "UNSEEN",
  ]);
});

test("a frame inside one that nobody can see is not shown either", async () => {
  const root = shop();
  const advert = {
    url: `${SITE}/advert`,
    says: "Advert",
    box: [0, 0, 300, 250],
  };
  root.inside[2].inside = [{ ...advert, id: "ADVERT1" }];
  root.inside[3].inside = [{ ...advert, id: "ADVERT2" }];
  const { tool } = await open(root);
  const { nodes } = await tool("snapshot", { include_frames: true });
  assert.ok(!buttons(nodes).some((name) => name.startsWith("Advert")));
  const held = lib.heldDocuments(layoutOf(root));
  assert.deepEqual(
    plain(held.filter((each) => each.shown).map((each) => each.frameId)),
    ["NEAR", "FAR", "DEEP"],
  );
});

test("a frame whose tree is another document's is said to be missing, not shown wrong", async () => {
  const root = shop();
  root.inside[1].moved = true;
  const { tool } = await open(root);
  const got = await tool("snapshot", { include_frames: true });
  assert.ok(!buttons(got.nodes).includes("Far"));
  assert.equal(got.iframesOmitted, true);
  assert.deepEqual(got.omittedFrames, ["https://sub.shop.test/far"]);
});

test("a snapshot of one frame has it and the frames in it, whoever's process it is in", async () => {
  const { tool, docs } = await open(shop());
  const of = async (frame_id) => {
    const got = await tool("snapshot", { frame_id, include_frames: true });
    return [got.frameId, got.url, ...buttons(got.nodes)];
  };
  assert.deepEqual(await of("NEAR"), ["NEAR", `${SITE}/near`, "Near", "Deep"]);
  assert.deepEqual(await of("DEEP"), [
    "DEEP",
    "https://sub.shop.test/deep",
    "Deep",
  ]);
  assert.deepEqual(await of("INNER"), [
    "INNER",
    "https://sub.pay.test/inner",
    "Inner",
  ]);
  const { frameDocument, nodes } = await tool("snapshot", {
    frame_id: "INNER",
  });
  assert.match(frameDocument, /^other:\d+$/);
  const inner = docs.find((doc) => doc.id === "INNER");
  assert.ok(nodes.some((node) => node.backendNodeId === inner.numbers.button));
});

test("a frame of another site inside one of the page's process hangs from that one", async () => {
  const root = shop();
  root.inside[0].inside.push({
    id: "WIDGET",
    session: "widget",
    url: "https://widget.test/",
    says: "Widget",
    box: [0, 200, 100, 50],
  });
  const { tool } = await open(root);
  const got = await tool("snapshot", {
    frame_id: "NEAR",
    include_frames: true,
  });
  assert.deepEqual(
    got.frames.map((frame) => [frame.frameId, frame.parentFrameId]),
    [["WIDGET", "NEAR"]],
  );
});

test("a blocked frame goes with what is in it, and the ones after it keep their own content", async () => {
  const root = shop();
  root.inside[0].url = "https://blocked.test/near";
  root.inside[0].inside[0].url = "about:blank";
  const { tool } = await open(root);
  const origin_policy = { blocked: ["https://blocked.test"] };
  const got = await tool("snapshot", { include_frames: true, origin_policy });
  assert.deepEqual(buttons(got.nodes), ["Main", "Far (off)"]);
  assert.equal(got.blockedFrames, 2);
  for (const frame_id of ["NEAR", "DEEP"]) {
    for (const cmd of ["snapshot", "read", "waitFor"]) {
      const { error } = await tool(cmd, {
        frame_id,
        origin_policy,
        text: "x",
        scope: "page",
      });
      assert.match(String(error), /blocked/i, `${cmd} of ${frame_id}`);
    }
  }
});

test("a blocked frame is not shown, nor what is in it, when it or one around it is named", async () => {
  const { tool } = await open(shop());
  const named = (frame_id, blocked) =>
    tool("snapshot", {
      frame_id,
      include_frames: true,
      origin_policy: { blocked: [blocked] },
    });
  const near = await named("NEAR", "https://sub.shop.test");
  assert.deepEqual(buttons(near.nodes), ["Near"]);
  assert.equal(near.blockedFrames, 1);
  for (const frame_id of ["OTHER", "INNER"]) {
    const { error } = await named(frame_id, "https://pay.test");
    assert.match(String(error), /blocked/i, frame_id);
    const wait = await tool("waitFor", {
      frame_id,
      text: "Other",
      timeout_ms: 100,
      origin_policy: { blocked: ["https://pay.test"] },
    });
    assert.match(String(wait.error), /blocked/i, "a wait in " + frame_id);
  }
});

test("a frame that nobody can see says so of the words in it, whoever's process it is in", async () => {
  const root = shop();
  const [near, far, , , other] = root.inside;
  for (const doc of [root, near, near.inside[0], far, other, other.inside[0]]) {
    doc.words = doc.id.toLowerCase() + " words";
  }
  near.look = { opacity: "0" };
  other.look = { opacity: "0" };
  const { tool } = await open(root);
  const seen = async (args) => {
    const { nodes, frames = [] } = await tool("snapshot", {
      include_frames: true,
      ...args,
    });
    return Object.fromEntries(
      [nodes, ...frames.map((frame) => frame.nodes)]
        .flat()
        .filter((node) => node.role === "statictext")
        .map((node) => [node.name.split(" ")[0], node.invisible !== true]),
    );
  };
  assert.deepEqual(await seen(), {
    main: true,
    near: false,
    deep: false,
    far: true,
    other: false,
    inner: false,
  });
  assert.deepEqual(await seen({ frame_id: "DEEP" }), { deep: false });
  assert.deepEqual(await seen({ frame_id: "FAR" }), { far: true });
  // Named, a frame of another site is judged by the <iframe> that holds it as well.
  assert.deepEqual(await seen({ frame_id: "OTHER" }), {
    other: false,
    inner: false,
  });
  assert.deepEqual(await seen({ frame_id: "INNER" }), { inner: false });
  delete other.look;
  assert.deepEqual(await seen({ frame_id: "OTHER" }), {
    other: true,
    inner: true,
  });
  assert.deepEqual(await seen({ frame_id: "INNER" }), { inner: true });
  // One moved off the page, where its own coordinates look like any other's.
  delete near.look;
  near.box = [-5000, 100, 400, 300];
  assert.deepEqual(await seen({ frame_id: "NEAR" }), {
    near: false,
    deep: false,
  });
});

test("a named frame with no room to be seen in says so of the words in it", async () => {
  const root = shop();
  const { inside } = root;
  for (const doc of [...inside, inside[4].inside[0]]) {
    doc.words = doc.id + " words";
  }
  const { tool } = await open(root);
  const words = async (frame_id) =>
    (await tool("snapshot", { frame_id })).nodes
      .filter((node) => node.role === "statictext")
      .map((node) => [node.name.split(" ")[0], node.invisible === true]);
  assert.deepEqual(await words("UNSEEN"), [["UNSEEN", true]]);
  assert.deepEqual(await words("SPECK"), [["SPECK", true]]);
  assert.deepEqual(await words("FAR"), [["FAR", false]]);
  for (const [box, hidden] of [
    [[0, 500, 400, 300], false],
    [null, true],
    [[0, 500, 0, 0], true],
    [[0, 500, 400, 2], true],
  ]) {
    inside[4].box = box;
    const how = JSON.stringify(box);
    const got = await words("OTHER");
    assert.deepEqual(
      got.find(([id]) => id === "OTHER"),
      ["OTHER", hidden],
      how,
    );
    assert.deepEqual(await words("INNER"), [["INNER", hidden]], how);
  }
});

test("a named frame with room of its own, inside one with none, says so of its words", async () => {
  for (const [box, hidden] of [
    [[0, 0, 400, 300], false],
    [[0, 0, 5, 5], true],
  ]) {
    const root = shop();
    const speck = root.inside[3];
    speck.box = box;
    speck.inside = [
      {
        id: "ADVERT",
        session: "advert",
        url: "https://ads.test/",
        says: "Advert",
        words: "Buy",
        box: [0, 0, 300, 250],
      },
    ];
    const { tool } = await open(root);
    const { nodes } = await tool("snapshot", { frame_id: "ADVERT" });
    const { invisible } = nodes.find((node) => node.name.startsWith("Buy"));
    assert.equal(invisible === true, hidden, String(box));
  }
});

test("a frame of another site inside one that nobody can see is not shown", async () => {
  const root = shop();
  const advert = {
    url: "https://ads.test/",
    says: "Advert",
    box: [0, 0, 300, 250],
  };
  root.inside[3].inside = [{ ...advert, id: "ADVERT", session: "advert" }];
  const { tool } = await open(root);
  const { frames } = await tool("snapshot", { include_frames: true });
  assert.deepEqual(
    frames.map((frame) => frame.frameId),
    ["OTHER"],
  );
});

test("a named frame that went to another page while it was read is not shown as the one asked for", async () => {
  const root = shop();
  const [near, far] = root.inside;
  const { tool } = await open(root);
  const snap = (frame_id, args) => tool("snapshot", { frame_id, ...args });
  // Its layout is the new page's: that is the address it goes by, and is judged by.
  near.captured = "https://blocked.test/login";
  assert.equal((await snap("NEAR")).url, near.captured);
  const origin_policy = { blocked: ["https://blocked.test"] };
  assert.match(
    String((await snap("NEAR", { origin_policy })).error),
    /blocked/i,
  );
  // Its layout is one page's and its tree another's.
  far.moved = true;
  assert.match(String((await snap("FAR")).error), /navigated while/);
});

// The words of a frame with an address that says nothing: a document written into the page, given a
// process of its own because it is sandboxed.
const note = () => ({
  id: "NOTE",
  session: "note",
  url: "about:srcdoc",
  sandboxed: true,
  says: "Note",
  box: [0, 0, 100, 50],
});

test("a blocked site is blocked in a sandboxed frame as well, and what is written into its page", async () => {
  for (const silentOnHolders of [false, true]) {
    const root = shop();
    const [near, , , , other] = root.inside;
    other.sandboxed = true;
    other.inside[0].sandboxed = true;
    near.inside[0].inside = [note()];
    const { tool, asked } = await open(root, { silentOnHolders });
    const holds = async (text, ...blocked) => {
      asked.length = 0;
      const { satisfied } = await tool("waitFor", {
        text,
        timeout_ms: 60,
        origin_policy: { blocked },
      });
      return satisfied;
    };
    assert.equal(await holds("Other"), true);
    assert.equal(await holds("Note"), true);
    assert.equal(await holds("Note", "https://pay.test"), true);
    for (const [text, site, id] of [
      ["Other", "https://pay.test", "OTHER"],
      ["Inner", "https://pay.test", "INNER"],
      ["Note", "https://sub.shop.test", "NOTE"],
    ]) {
      assert.equal(await holds(text, site), false, text);
      assert.ok(!asked.some(([doc]) => doc === id), id + " was not asked");
      for (const cmd of ["snapshot", "read", "waitFor"]) {
        const { error } = await tool(cmd, {
          frame_id: id,
          text: "x",
          scope: "page",
          origin_policy: { blocked: [site] },
        });
        assert.match(String(error), /blocked/i, `${cmd} of ${id}`);
      }
    }
    // Under a list of what is allowed, a frame with no origin is not on it.
    const only = async (text) =>
      (
        await tool("waitFor", {
          text,
          timeout_ms: 60,
          origin_policy: { allowed: [SITE, "https://sub.shop.test"] },
        })
      ).satisfied;
    assert.deepEqual([await only("Other"), await only("Note")], [false, true]);
  }
});

test("a frame whose address cannot be learned is not looked into under a policy", async () => {
  const root = shop();
  root.inside[4].hung = true;
  const { tool } = await open(root);
  const snap = (blocked) =>
    tool("snapshot", { frame_id: "OTHER", origin_policy: { blocked } });
  // Chrome gave the address when it named the frame.
  assert.match(String((await snap(["https://pay.test"])).error), /blocked/i);
  const nameless = shop();
  nameless.inside[4].url = "";
  nameless.inside[4].sandboxed = true;
  const b = await open(nameless);
  nameless.inside[4].hung = true;
  const origin_policy = { blocked: ["https://pay.test"] };
  const named = { frame_id: "OTHER", origin_policy };
  assert.match(
    String((await b.tool("snapshot", named)).error),
    /could not be read/,
  );
  // A wait goes on asking, and is over when its time is.
  const waited = await b.tool("waitFor", {
    ...named,
    text: "Other",
    timeout_ms: 60,
  });
  assert.equal(waited.satisfied, false);
  assert.ok(waited.waited_ms < 1500, `${waited.waited_ms} ms`);
  assert.match(waited.note, /does not answer/);
});

test("a frame inside a blocked one that does not answer is not looked into either", async () => {
  const origin_policy = { blocked: ["https://pay.test"] };
  for (const silentOnHolders of [false, true]) {
    for (const hung of [false, true]) {
      const root = shop();
      const third = { id: "THIRD", session: "third", says: "Third" };
      root.inside[4].inside.push({
        ...third,
        url: "https://third.test/",
        box: [0, 160, 200, 100],
      });
      const { tool, docs } = await open(root, { silentOnHolders });
      byId(docs, "OTHER").hung = hung;
      const how = JSON.stringify({ silentOnHolders, hung });
      const wait = { text: "Third", timeout_ms: 60 };
      const { satisfied } = await tool("waitFor", { ...wait, origin_policy });
      assert.equal(satisfied, false, how);
      const { error } = await tool("snapshot", {
        frame_id: "THIRD",
        origin_policy,
      });
      assert.match(String(error), /blocked/i, how);
      assert.equal((await tool("waitFor", wait)).satisfied, true, how);
      // Which frame of that process holds it is not known while the process says nothing, and that
      // may be one the policy denies.
      const elsewhere = { blocked: ["https://unrelated.test"] };
      const other = await tool("snapshot", {
        frame_id: "THIRD",
        origin_policy: elsewhere,
      });
      assert.match(
        String(other.error),
        silentOnHolders && hung ? /could not be read/ : /^undefined$/,
        how,
      );
    }
  }
});

test("a wait in a blocked frame is refused at once, whether the frame answers or not", async () => {
  for (const hung of [false, true]) {
    const { tool, docs } = await open(shop());
    byId(docs, "OTHER").hung = hung;
    const started = Date.now();
    const { error } = await tool("waitFor", {
      frame_id: "OTHER",
      text: "Other",
      timeout_ms: 4000,
      origin_policy: { blocked: ["https://pay.test"] },
    });
    assert.match(String(error), /blocked/i);
    assert.ok(Date.now() - started < 2000, `${Date.now() - started} ms`);
  }
});

test("what a sandboxed frame in the page's process logged is told by its address", async () => {
  for (const sandboxed of [false, true]) {
    const root = shop();
    root.inside[1].sandboxed = sandboxed;
    const { tool, docs, event } = await open(root);
    const log = (id, value) =>
      event("Runtime.consoleAPICalled", {
        type: "log",
        args: [{ type: "string", value }],
        executionContextId: byId(docs, id).context,
      });
    log("FAR", "from far");
    log("NEAR", "from near");
    const told = async (blocked) => {
      const origin_policy = blocked && { blocked: [blocked] };
      const { entries } = await tool("console", { origin_policy });
      return entries.map((entry) => entry.text);
    };
    assert.deepEqual(await told("https://sub.shop.test"), ["from near"]);
    assert.deepEqual(await told("https://evil.test"), [
      "from far",
      "from near",
    ]);
    // Once it has gone, only one with an origin of its own can be told apart.
    event("Runtime.executionContextDestroyed", {
      executionContextId: byId(docs, "FAR").context,
    });
    assert.deepEqual(
      await told("https://evil.test"),
      sandboxed ? ["from near"] : ["from far", "from near"],
    );
    assert.deepEqual(await told(), ["from far", "from near"]);
  }
});

test("what a frame of another site logs and throws is told, with the frame it is of", async () => {
  const { tool, docs, event, tab, session } = await open(shop());
  const say = (id, process, method, about) =>
    event(`Runtime.${method}`, about(byId(docs, id).context), process);
  const log = (value) => (executionContextId) => ({
    type: "log",
    args: [{ type: "string", value }],
    executionContextId,
  });
  say("OTHER", "other", "consoleAPICalled", log("from other"));
  say("INNER", "other", "consoleAPICalled", log("from inner"));
  say("NEAR", undefined, "consoleAPICalled", log("from near"));
  say("OTHER", "other", "exceptionThrown", (executionContextId) => ({
    exceptionDetails: {
      text: "Uncaught",
      exception: { description: "TypeError: no card" },
      executionContextId,
    },
  }));
  const told = async (origin_policy, args) =>
    (await tool("console", { origin_policy, ...args })).entries.map((entry) => [
      entry.text,
      entry.frame_id,
    ]);
  assert.deepEqual(await told(), [
    ["from other", "OTHER"],
    ["from inner", "INNER"],
    ["from near", undefined],
    ["TypeError: no card", "OTHER"],
  ]);
  assert.deepEqual(await told(undefined, { source: "exception" }), [
    ["TypeError: no card", "OTHER"],
  ]);
  const { url } = byId(docs, "OTHER");
  assert.deepEqual(await told({ blocked: [new URL(url).origin] }), [
    ["from near", undefined],
  ]);
  // The errors an action is told of are the page's, and not those of whatever else is on it.
  assert.equal(session.tabs.get(tab.id).consoleErrors, 0);
  // One nobody can place is nobody's: a policy keeps it back.
  event("Runtime.consoleAPICalled", log("from nowhere")(987654), "other");
  assert.deepEqual((await told()).at(-1), ["from nowhere", "OTHER"]);
  const some = await told({ blocked: ["https://unrelated.test"] });
  assert.ok(!some.some(([text]) => text === "from nowhere"));
  assert.equal(some.length, 4);
});

test("what a blocked frame asked for is told by nothing, whatever address it asked", async () => {
  const root = shop();
  root.inside[1].url = "about:srcdoc";
  const b = await open(root, {
    cdp: (method) =>
      method === "Network.getResponseBody" ? { body: "card 4242" } : undefined,
  });
  const from = (id) => {
    const doc = byId(b.docs, id);
    const session = doc.session || undefined;
    return { frameId: id, session, documentURL: doc.url };
  };
  const api = (name) => `https://api.test/${name}`;
  request(b, "main", api("main"), from("MAIN"));
  request(b, "far", api("far"), from("FAR"));
  request(b, "other", api("other"), from("OTHER"));
  request(b, "inner", api("inner"), from("INNER"));
  // The first request of a frame of another site is told of by the page's process.
  request(b, "first", api("first"), { ...from("OTHER"), session: undefined });
  // A frame that is still there, with a page that is not.
  request(b, "was", api("was"), {
    frameId: "NEAR",
    documentURL: "https://pay.test/before",
  });
  request(b, "gone", api("gone"), {
    frameId: "GONE",
    documentURL: `${SITE}/gone`,
  });
  request(b, "blank", api("blank"), {
    frameId: "GONE",
    documentURL: "about:blank",
  });
  request(b, "worker", api("worker"), { documentURL: `${SITE}/` });
  request(b, "card", "https://pay.test/card", from("MAIN"));
  const listed = async (origin_policy) => {
    const got = await b.tool("network", { origin_policy });
    const names = got.requests.map((entry) => entry.request_id);
    return [names.join(" "), got.blocked_by_policy];
  };
  assert.deepEqual(await listed(), [
    "main far other inner first was gone blank worker card",
    undefined,
  ]);
  assert.deepEqual(await listed(PAY), ["main far gone worker", 6]);
  assert.deepEqual(await listed(UNRELATED), [
    "main far other inner first was gone worker card",
    1,
  ]);
  // The site of a sandboxed or written page is the one around it.
  const pageAt = (url) => {
    byId(b.docs, "MAIN").url = url;
    b.session.tabs.get(b.tab.id).pageUrl = url;
    b.event("Page.documentOpened", { frame: { id: "MAIN", url } });
  };
  pageAt("https://pay.test/");
  assert.deepEqual((await listed(PAY))[0], "gone worker");
  pageAt(`${SITE}/`);
  for (const request_id of ["other", "inner", "was", "blank"]) {
    const { error } = await b.tool("network", {
      request_id,
      origin_policy: PAY,
    });
    assert.match(String(error), /polic/i, request_id);
    const { body } = await b.tool("network", { request_id });
    assert.equal(body, "card 4242");
  }
  const { body } = await b.tool("network", {
    request_id: "main",
    origin_policy: PAY,
  });
  assert.equal(body, "card 4242");
  const wait = async (response_url, origin_policy) =>
    (await b.tool("waitFor", { response_url, timeout_ms: 60, origin_policy }))
      .satisfied;
  assert.equal(await wait(api("inner"), PAY), false);
  assert.equal(await wait(api("inner"), UNRELATED), true);
  assert.equal(await wait(api("main"), PAY), true);
  // The page's own does, though a blocked frame's (inner) came after it.
  assert.equal(await wait("in", PAY), true);
});

test("a request of an unknown frame is not told while a frame has not said what it holds", async () => {
  const b = await open(shop());
  request(b, "lost", "https://api.test/lost", {
    frameId: "LOST",
    documentURL: `${SITE}/lost`,
  });
  const told = async () =>
    (await b.tool("network", { origin_policy: PAY })).requests.length;
  assert.equal(await told(), 1);
  byId(b.docs, "OTHER").hung = true;
  assert.equal(await told(), 0);
  byId(b.docs, "OTHER").hung = false;
});

test("a request asked again since is named, unless a blocked frame asked it", async () => {
  const b = await open(shop(), {
    cdp: (method) => {
      if (method === "Network.getResponseBody") {
        throw new Error("No resource with given identifier found");
      }
      return undefined;
    },
  });
  const url = "https://api.test/me";
  const documentURL = `${SITE}/`;
  request(b, "one", url, { frameId: "MAIN", documentURL });
  request(b, "two", url, { frameId: "MAIN", documentURL });
  request(b, "three", url, {
    frameId: "OTHER",
    session: "other",
    documentURL: "https://pay.test/",
  });
  const newest = async (origin_policy) =>
    (await b.tool("network", { request_id: "one", origin_policy }))
      .newest_request_id;
  assert.equal(await newest(), "three");
  assert.equal(await newest(PAY), "two");
});

test("a redirect to a blocked site is told without its address", async () => {
  const b = await open(shop());
  const about = { frameId: "MAIN", documentURL: `${SITE}/` };
  const ask = (url, more) =>
    b.event("Network.requestWillBeSent", {
      requestId: "r",
      type: "Fetch",
      ...about,
      request: { method: "GET", url, headers: {} },
      ...more,
    });
  ask(`${SITE}/pay`);
  ask("https://pay.test/token-17", { redirectResponse: { status: 302 } });
  const of = async (origin_policy) =>
    (await b.tool("network", { origin_policy })).requests[0];
  assert.equal((await of()).redirected_to, "https://pay.test/token-17");
  const { redirected_to: to, redirected_to_blocked: held } = await of(PAY);
  assert.deepEqual([to, held], [undefined, true]);
});

test("what comes in while the frames are asked about is neither judged by them nor cleared", async () => {
  const root = shop();
  let slow = false;
  const b = await open(root, {
    late: (method, session) =>
      slow && method === "Page.getFrameTree" && session === "other" ? 200 : 0,
  });
  const far = byId(b.docs, "FAR");
  const log = (value, executionContextId) =>
    b.event("Runtime.consoleAPICalled", {
      type: "log",
      args: [{ type: "string", value }],
      executionContextId,
    });
  const about = { frameId: "NEAR", documentURL: `${SITE}/near` };
  log("before", far.context);
  request(b, "before", "https://api.test/", about);
  slow = true;
  const origin_policy = { blocked: ["https://blocked.test"] };
  const args = { origin_policy, clear: true };
  const asked = b.tool("console", args);
  await later(80);
  // The frame has gone to a sandboxed page of the blocked site by the time its address is judged.
  b.event("Runtime.executionContextDestroyed", {
    executionContextId: far.context,
  });
  far.url = "https://blocked.test/inbox";
  far.sandboxed = true;
  far.context = 777;
  b.context(far);
  log("secret", 777);
  const { entries } = await asked;
  assert.deepEqual(
    entries.map((entry) => entry.text),
    ["before"],
  );
  slow = false;
  const kept = await b.tool("console", { origin_policy });
  assert.deepEqual([kept.entries, kept.blocked_by_policy], [[], 1]);
  assert.equal((await b.tool("console")).entries[0].text, "secret");
  slow = true;
  const list = b.tool("network", args);
  await later(80);
  request(b, "since", "https://api.test/", about);
  assert.deepEqual(
    (await list).requests.map((entry) => entry.request_id),
    ["before"],
  );
  slow = false;
  assert.deepEqual(
    (await b.tool("network", { origin_policy })).requests.map(
      (entry) => entry.request_id,
    ),
    ["since"],
  );
  const state = b.session.tabs.get(b.tab.id);
  assert.deepEqual([...state.networkDetails.keys()], ["since"]);
});

test("what the browser says of a blocked frame of the page's process is kept back", async () => {
  const b = await open(shop());
  const say = (text, url) =>
    b.event("Log.entryAdded", {
      entry: { source: "network", level: "error", text, url },
    });
  say("Failed to load resource: 404", "https://sub.shop.test/far/order-17");
  say("Refused to load 'https://x.test/' for 'https://sub.shop.test/far'.");
  say("Failed to load resource: 500", `${SITE}/logo.png`);
  const told = async (blocked) => {
    const got = await b.tool("console", { origin_policy: { blocked } });
    return [got.entries.map((entry) => entry.text), got.blocked_by_policy];
  };
  assert.deepEqual(await told(["https://sub.shop.test"]), [
    ["Failed to load resource: 500"],
    2,
  ]);
  assert.equal((await told(["https://unrelated.test"]))[0].length, 3);
});

test("a line of the browser's about a request is of whoever made that", async () => {
  const b = await open(shop());
  const url = "https://api.test/orders/17?card=4242";
  const missing = (networkRequestId, frameId, documentURL) => {
    if (frameId) {
      request(b, networkRequestId, url, { frameId, documentURL });
    }
    b.event("Log.entryAdded", {
      entry: {
        source: "network",
        level: "error",
        text: "Failed to load resource: the server responded with 404",
        url,
        networkRequestId,
      },
    });
  };
  const told = async (origin_policy) => {
    const got = await b.tool("console", { origin_policy });
    const count = got.entries.reduce((all, { count: n = 1 }) => all + n, 0);
    return [count, got.blocked_by_policy];
  };
  missing("1", "FAR", "https://sub.shop.test/far");
  missing("2", "MAIN", `${SITE}/`);
  const SUB = { blocked: ["https://sub.shop.test"] };
  assert.deepEqual(await told(SUB), [1, 1]);
  assert.deepEqual(await told(UNRELATED), [2, undefined]);
  // One made before the tab was listened to may be of any frame in the page's process.
  missing("3");
  assert.deepEqual(await told(UNRELATED), [3, undefined]);
  assert.deepEqual(await told(PAY), [3, undefined]);
  assert.deepEqual(await told(SUB), [1, 2]);
  assert.deepEqual(await told(), [3, undefined]);
  // One that has not been answered yet has its maker all the same.
  b.event("Network.requestWillBeSent", {
    requestId: "4",
    frameId: "FAR",
    documentURL: "https://sub.shop.test/far",
    request: { method: "GET", url, headers: {} },
  });
  missing("4");
  assert.deepEqual(await told(UNRELATED), [4, undefined]);
  assert.deepEqual(await told(SUB), [1, 3]);
});

test("what is said with a blocked site's script behind it is kept back when no frame is named", async () => {
  const b = await open(shop());
  const script = "https://sub.shop.test/far/checkout.js";
  const callFrames = [
    { functionName: "x", url: "https://cdn.test/lib.js", lineNumber: 3 },
    { functionName: "pay", url: script, lineNumber: 9 },
  ];
  b.event("Log.entryAdded", {
    entry: {
      source: "javascript",
      level: "error",
      text: "Blocked call to navigator.vibrate",
      url: "https://cdn.test/lib.js",
      stackTrace: { callFrames },
    },
  });
  // What throws a mere value is told of without a context.
  const thrown = { text: "Uncaught 4242", url: script, lineNumber: 2 };
  b.event("Runtime.exceptionThrown", { exceptionDetails: thrown });
  const told = async (blocked) => {
    const got = await b.tool("console", { origin_policy: { blocked } });
    return [got.entries.length, got.blocked_by_policy];
  };
  assert.deepEqual(await told(["https://sub.shop.test"]), [0, 2]);
  assert.deepEqual(await told(["https://unrelated.test"]), [2, undefined]);
  // With one, that says whose it is, wherever the script is from.
  b.event("Runtime.exceptionThrown", {
    exceptionDetails: { ...thrown, executionContextId: b.docs[0].context },
  });
  assert.deepEqual(await told(["https://sub.shop.test"]), [1, 2]);
});

test("what asks a server for leave to be asked is of the frame that wants to ask", async () => {
  const url = "https://api.test/one?card=4242";
  for (const first of ["preflight", "request"]) {
    const b = await open(shop());
    // As Chrome tells of it: of no frame, and with its own address for the document's.
    const preflight = (requestId, of) =>
      b.event("Network.requestWillBeSent", {
        requestId,
        type: "Other",
        documentURL: url,
        request: { method: "OPTIONS", url, headers: {} },
        initiator: { type: "preflight", url, requestId: of },
      });
    const wanted = (requestId, frameId, documentURL) =>
      b.event("Network.requestWillBeSent", {
        requestId,
        type: "Fetch",
        frameId,
        documentURL,
        request: { method: "GET", url, headers: {} },
        initiator: { type: "script" },
      });
    for (const [id, frameId, documentURL] of [
      ["far", "FAR", "https://sub.shop.test/far"],
      ["main", "MAIN", `${SITE}/`],
    ]) {
      if (first === "preflight") {
        preflight(id + "?", id);
        wanted(id, frameId, documentURL);
      } else {
        wanted(id, frameId, documentURL);
        preflight(id + "?", id);
      }
    }
    preflight("lost?", "lost");
    for (const requestId of ["far?", "far", "main?", "main", "lost?"]) {
      const response = { status: 204, mimeType: "", headers: {} };
      b.event("Network.responseReceived", { requestId, response });
    }
    const told = async (origin_policy) =>
      (await b.tool("network", { origin_policy })).requests
        .map((entry) => entry.request_id)
        .join(" ");
    assert.equal(await told(), "far? far main? main lost?", first);
    assert.equal(
      await told({ blocked: ["https://sub.shop.test"] }),
      "main? main",
      first,
    );
  }
});

test("what the page asked for is told though the page is busy", async () => {
  let busy = false;
  const b = await open(shop(), {
    late: (method, session) =>
      busy && !session && /^(?:Page\.getFrameTree|Runtime|DOM)/.test(method)
        ? 30000
        : 0,
  });
  const url = "https://api.test/done";
  request(b, "page", url, { frameId: "MAIN", documentURL: `${SITE}/` });
  const quick = async (ask) => {
    const began = Date.now();
    const got = await ask();
    const took = Date.now() - began;
    assert.ok(took < 1500, `${took} ms`);
    return got;
  };
  const list = async (origin_policy) =>
    (await b.tool("network", { origin_policy })).requests.map(
      (entry) => entry.request_id,
    );
  busy = true;
  assert.deepEqual(await quick(() => list(UNRELATED)), ["page"]);
  b.calls.cdp.length = 0;
  assert.deepEqual(await quick(() => list(UNRELATED)), ["page"]);
  const trees = b.calls.cdp.filter(
    ({ method }) => method === "Page.getFrameTree",
  );
  assert.equal(trees.length, 0, "no frame has a part in that");
  const waited = await quick(() =>
    b.tool("waitFor", {
      response_url: url,
      timeout_ms: 300,
      origin_policy: UNRELATED,
    }),
  );
  assert.equal(waited.satisfied, true);
  // It was busy before it could say which frames it has: only those can be judged that answer for
  // themselves.
  const documentURL = "https://sub.shop.test/far";
  request(b, "far", url, { frameId: "FAR", documentURL });
  const about = { session: "other", documentURL: "https://pay.test/" };
  request(b, "other", url, { frameId: "OTHER", ...about });
  assert.deepEqual(await quick(() => list(UNRELATED)), ["page", "other"]);
  assert.deepEqual(await quick(() => list(PAY)), ["page"]);
  busy = false;
});

test("what frames did is told of a page that is slow, or busy since it was asked for them", async () => {
  await sideBySide([800, 30000], async (late) => {
    let slow = false;
    const b = await open(shop(), {
      late: (method, session) =>
        slow && !session && method === "Page.getFrameTree" ? late : 0,
    });
    const url = `${SITE}/api/cart`;
    const near = { frameId: "NEAR", documentURL: `${SITE}/near` };
    request(b, "near", url, near);
    const text = "Failed to load resource: 404";
    b.event("Log.entryAdded", {
      entry: { source: "network", text, url, networkRequestId: "near" },
    });
    const args = [{ type: "string", value: "Near says" }];
    const executionContextId = byId(b.docs, "NEAR").context;
    b.event("Runtime.consoleAPICalled", { args, executionContextId });
    b.event("Page.javascriptDialogOpening", {
      type: "alert",
      message: "Cart is empty",
      url: near.documentURL,
      frameId: "NEAR",
    });
    // Whatever command is the first under a policy.
    await b.tool("pressKey", { keys: "Escape", origin_policy: UNRELATED });
    slow = true;
    const ask = async (cmd, more = {}) => {
      const began = Date.now();
      const got = await b.tool(cmd, { origin_policy: UNRELATED, ...more });
      const took = Date.now() - began;
      assert.ok(took < 1500, `${cmd}: ${took} ms`);
      return got;
    };
    const all = await ask("network");
    assert.deepEqual(
      [all.requests.length, all.blocked_by_policy],
      [1, undefined],
    );
    assert.equal(
      (await ask("network", { request_id: "near" })).error,
      undefined,
    );
    const { entries } = await ask("console");
    assert.deepEqual(
      entries.map((entry) => entry.text),
      [text, "Near says"],
    );
    const { last_dialog: dialog } = await ask("dialog", { action: "accept" });
    assert.equal(dialog.message, "Cart is empty");
    // It has another one since: what it said before is not so any more.
    goes(b, "NEAR", `${UNRELATED.blocked[0]}/`);
    assert.equal((await ask("network")).blocked_by_policy, 1);
    slow = false;
  });
});

test("an answer from before a frame went elsewhere is not kept", async () => {
  // Chrome's word that it did can come before an answer that is older.
  for (const [id, session] of [
    ["NEAR", ""],
    ["INNER", "other"],
  ]) {
    let slow = 0;
    const b = await open(shop(), {
      late: (method, of) =>
        slow && of === session && method === "Page.getFrameTree" ? slow : 0,
      stale: true,
    });
    request(b, "r", "https://api.test/", {
      frameId: id,
      session,
      documentURL: "about:blank",
    });
    await b.tool("pressKey", { keys: "Escape", origin_policy: UNRELATED });
    const told = async () =>
      (await b.tool("network", { origin_policy: UNRELATED })).requests.length;
    goes(b, id, `${SITE}/next`);
    slow = 700;
    const asked = told();
    await later(100);
    slow = 30000;
    goes(b, id, `${UNRELATED.blocked[0]}/`);
    await asked;
    await later(300);
    assert.equal(await told(), 0, id);
  }
});

test("a page says which frames it has as they change, before it is busy", async () => {
  let late = () => 0;
  const b = await open(shop(), {
    late: (method, session) =>
      !session && method === "Page.getFrameTree" ? late() : 0,
    stale: true,
  });
  const trees = () =>
    b.calls.cdp.filter(({ method }) => method === "Page.getFrameTree").length;
  const near = { frameId: "NEAR", documentURL: "about:blank" };
  const policed = { origin_policy: UNRELATED };
  const told = async () => {
    late = () => 30000;
    const { requests } = await b.tool("network", policed);
    late = () => 0;
    return requests.some((entry) => entry.request_id === "near");
  };
  request(b, "near", "https://api.test/", near);
  await b.tool("pressKey", { keys: "Escape", ...policed });
  // Changes that come while it says so are asked about together, after that.
  late = () => 50;
  const before = trees();
  for (const page of ["one", "two", "three", "four"]) {
    goes(b, "NEAR", `${SITE}/${page}`);
  }
  await later(200);
  assert.equal(trees() - before, 2);
  assert.equal(await told(), true);
  // The debugger let go of the tab for a while. What the page had said was of before that.
  const detach = () => {
    b.fire("debugger.onDetach", { tabId: b.tab.id }, "target_closed");
    b.attached.delete(b.tab.id);
  };
  const attach = async (answersThen) => {
    let asked = 0;
    late = () => (++asked > answersThen ? 30000 : 0);
    await b.tool("pressKey", { keys: "Escape", ...policed });
    request(b, "near", "https://api.test/", near);
  };
  detach();
  await attach(2);
  assert.equal(await told(), true);
  detach();
  byId(b.docs, "NEAR").url = `${UNRELATED.blocked[0]}/`;
  await attach(1);
  assert.equal(await told(), false);
});

test("a slow frame that Chrome says goes to a blocked page is not known by its old one", async () => {
  let slow = false;
  const b = await open(shop(), {
    late: (method, session) =>
      slow && session === "other" && method === "Page.getFrameTree" ? 700 : 0,
  });
  const documentURL = "about:blank";
  const from = { frameId: "OTHER", session: "other", documentURL };
  request(b, "other", "https://api.test/", from);
  slow = true;
  const told = async () =>
    (await b.tool("network", { origin_policy: UNRELATED })).requests.length;
  await told();
  await later(400);
  assert.equal(await told(), 1);
  const url = `${UNRELATED.blocked[0]}/`;
  byId(b.docs, "OTHER").url = url;
  b.event("Target.targetInfoChanged", {
    targetInfo: { targetId: "OTHER", type: "iframe", url },
  });
  assert.equal(await told(), 0);
});

test("a mere value that was thrown is of any frame in the process it was thrown in", async () => {
  const b = await open(shop());
  const thrown = (url, session) =>
    b.event(
      "Runtime.exceptionThrown",
      { exceptionDetails: { text: "Uncaught", url, lineNumber: 2 } },
      session,
    );
  thrown("https://cdn.test/lib.js");
  thrown("about:srcdoc");
  thrown("https://cdn.test/lib.js", "other");
  const told = async (origin_policy) => {
    const got = await b.tool("console", { origin_policy });
    return [got.entries.map((entry) => entry.frame_id), got.blocked_by_policy];
  };
  const page = undefined;
  assert.deepEqual(await told(UNRELATED), [[page, page, "OTHER"], undefined]);
  // One in the page's own, and one inside the frame of the other site.
  assert.deepEqual(await told({ blocked: ["https://sub.shop.test"] }), [
    ["OTHER"],
    2,
  ]);
  assert.deepEqual(await told({ blocked: ["https://sub.pay.test"] }), [
    [page, page],
    1,
  ]);
});

test("what nobody owns is of the frames that were there when it was told, gone or not", async () => {
  const blocked = { blocked: ["https://sub.shop.test"] };
  const left = (b) => {
    b.docs[0].inside.length = 0;
    b.event("Runtime.executionContextsCleared", {});
    const frame = { id: "MAIN", url: `${SITE}/2` };
    b.event("Page.frameNavigated", { frame });
  };
  const gone = [
    (b) => leaves(b, "FAR"),
    (b) => goes(b, "FAR", `${SITE}/fine`),
    left,
  ];
  await sideBySide(gone, async (go) => {
    const root = shop();
    const [near, far] = root.inside;
    near.inside = []; // the other one of that site
    const b = await open(root);
    // A mere value that was thrown, and a request that nobody saw made.
    const thrown = { text: "Uncaught 4242", url: "about:srcdoc" };
    b.event("Runtime.exceptionThrown", { exceptionDetails: thrown });
    const source = "network";
    const url = "https://api.test/orders";
    const entry = { source, level: "error", networkRequestId: "unseen", url };
    b.event("Log.entryAdded", { entry: { ...entry, text: "Failed: 404" } });
    const told = async (origin_policy) => {
      const all = { origin_policy, all_history: true };
      const got = await b.tool("console", all);
      return [got.entries.length, got.blocked_by_policy];
    };
    assert.equal(far.url.startsWith(blocked.blocked[0]), true);
    assert.deepEqual(await told(blocked), [0, 2]);
    go(b);
    assert.deepEqual(await told(blocked), [0, 2], String(go));
    assert.deepEqual(await told(UNRELATED), [2, undefined], String(go));
  });
  // The origin of a sandboxed one says nothing, so it is known for as long as it is there.
  const root = shop();
  const [near] = root.inside;
  near.inside = [];
  near.sandboxed = true;
  const b = await open(root);
  const thrown = { text: "Uncaught 4242", url: "about:srcdoc" };
  b.event("Runtime.exceptionThrown", { exceptionDetails: thrown });
  const told = async () =>
    (await b.tool("console", { origin_policy: UNRELATED })).entries.length;
  assert.equal(await told(), 1);
  leaves(b, "NEAR");
  assert.equal(await told(), 0);
});

test("the same said again is another record once other frames may have said it", async () => {
  const blocked = { blocked: ["https://sub.shop.test"] };
  const root = shop();
  const [near] = root.inside;
  near.inside = []; // the other one of that site
  const b = await open(root);
  const far = byId(b.docs, "FAR");
  const thrown = { text: "Uncaught 4242", url: `${SITE}/app.js` };
  const twice = () => {
    b.event("Runtime.exceptionThrown", { exceptionDetails: thrown });
    b.event("Runtime.exceptionThrown", { exceptionDetails: thrown });
  };
  const told = async () => {
    const got = await b.tool("console", { origin_policy: blocked });
    return [got.entries.map(({ count }) => count), got.blocked_by_policy];
  };
  const executionContextId = far.context;
  b.event("Runtime.executionContextDestroyed", { executionContextId });
  twice(); // before the blocked one is there
  b.context(far);
  twice();
  leaves(b, "FAR");
  twice(); // and since it went
  assert.deepEqual(await told(), [[2, 2], 1]);
});

test("what nobody owns may be of a frame that runs no scripts", async () => {
  const root = shop();
  const [near, far] = root.inside;
  near.inside = []; // the other one of that site
  far.scriptless = true;
  const b = await open(root);
  const url = "https://api.test/orders";
  const failed = { source: "network", level: "error", text: "Failed: 404" };
  const entry = { ...failed, networkRequestId: "unseen", url };
  b.event("Log.entryAdded", { entry });
  const told = async (origin_policy) =>
    (await b.tool("console", { origin_policy })).entries.length;
  assert.equal(await told({ blocked: ["https://sub.shop.test"] }), 0);
  assert.equal(await told(UNRELATED), 1);
});

test("a frame given a process of its own is not known by what it was in the page's", async () => {
  await sideBySide(["", `${UNRELATED.blocked[0]}/`], async (url) => {
    let busy = false;
    const b = await open(shop(), {
      late: (method, session) =>
        busy &&
        (session === "new" ||
          (!session && /^(?:Page\.getF|Runtime|DOM)/.test(method)))
          ? 30000
          : 0,
    });
    const policed = { origin_policy: UNRELATED };
    await b.tool("pressKey", { keys: "Escape", ...policed });
    // The page is busy, and has yet to hear that it has gone.
    busy = true;
    const session = "new";
    const targetInfo = {
      type: "iframe",
      targetId: "NEAR",
      url,
      parentFrameId: "MAIN",
    };
    b.event("Target.attachedToTarget", { sessionId: session, targetInfo });
    const documentURL = "about:srcdoc";
    const from = { frameId: "NEAR", session, documentURL };
    request(b, "near", "https://api.test/", from);
    const got = await b.tool("network", policed);
    assert.deepEqual([got.requests.length, got.blocked_by_policy], [0, 1], url);
  });
});

test("what a page said of its frames holds while they merely load", async () => {
  await sideBySide(
    ["frameStartedLoading", "frameStoppedLoading", "frameResized"],
    async (what) => {
      let busy = false;
      const b = await open(shop(), {
        late: (method, session) =>
          busy && !session && method === "Page.getFrameTree" ? 30000 : 0,
      });
      const policed = { origin_policy: UNRELATED };
      await b.tool("pressKey", { keys: "Escape", ...policed });
      const near = { frameId: "NEAR", documentURL: "about:blank" };
      request(b, "near", "https://api.test/", near);
      busy = true;
      b.event(`Page.${what}`, { frameId: "NEAR" });
      const { requests } = await b.tool("network", policed);
      assert.equal(requests.length, 1, what);
    },
  );
});

test("a page asked in passing about its frames has its whole time to answer a command", async () => {
  const clock = fastClock(25);
  let free = 0;
  const busyFor = () =>
    free > clock.now() ? clock.sleep(free - clock.now()) : 0;
  const b = await open(shop(), {
    globals: clock.globals,
    late: (method, session) =>
      session || !ASKS_PAGE.test(method) ? 0 : busyFor(),
  });
  const policed = { origin_policy: UNRELATED };
  await b.tool("pressKey", { keys: "Escape", ...policed });
  await clock.sleep(3000); // what is done after a command is over with
  // It is busy for longer than it is given, and asked something nobody waits for all the while.
  free = clock.now() + 24000;
  goes(b, "NEAR", `${SITE}/next`);
  await clock.sleep(21000);
  const asked = clock.now();
  const got = await b.tool("snapshot", policed);
  assert.equal(got.error, undefined);
  assert.ok(clock.now() - asked >= 2000);
});

test("what a slow frame said of those in it holds until one of them goes elsewhere", async () => {
  let slow = false;
  const b = await open(shop(), {
    late: (method, session) =>
      slow && session === "other" && method === "Page.getFrameTree" ? 700 : 0,
  });
  request(b, "inner", "https://api.test/inner", {
    frameId: "INNER",
    session: "other",
    documentURL: "about:blank",
  });
  slow = true;
  const listed = async () => {
    const got = await b.tool("network", { origin_policy: UNRELATED });
    return got.requests.length;
  };
  assert.equal(await listed(), 0, "it has not said whose that is");
  await later(400);
  assert.equal(await listed(), 1, "it has by now");
  assert.equal(await listed(), 1);
  const [url] = UNRELATED.blocked;
  byId(b.docs, "INNER").url = `${url}/`;
  const frame = { id: "INNER", parentId: "OTHER", url: `${url}/` };
  b.event("Page.frameNavigated", { frame }, "other");
  assert.equal(await listed(), 0);
  await later(400);
  assert.equal(await listed(), 0);
});

test("what a frame says when its page has been left is nobody's", async () => {
  const b = await acting();
  b.event("Page.frameNavigated", { frame: { id: "MAIN", url: `${SITE}/2` } });
  const args = [{ type: "string", value: "card 4242 declined" }];
  b.event("Runtime.consoleAPICalled", { type: "error", args }, "other");
  const { changes } = await b.tool("pressKey", { keys: "Escape" });
  assert.equal(changes.console_errors, undefined);
  assert.deepEqual((await b.tool("console")).entries, []);
});

test("a frame that goes to a blocked page while it is looked in is not named by that", async () => {
  let away = false;
  const b = await open(shop(), {
    cdp: boxOfHolder,
    late: (method, session, params) => {
      if (
        !away ||
        session !== "other" ||
        !/matched/.test((params && params.expression) || "")
      ) {
        return 0;
      }
      away = false;
      const other = byId(b.docs, "OTHER");
      other.url = "https://blocked.test/inbox?token=17";
      b.event("Runtime.executionContextsCleared", {}, "other");
      const frame = { id: "OTHER", url: other.url };
      b.event("Page.frameNavigated", { frame }, "other");
      return Promise.reject(new Error("Execution context was destroyed."));
    },
  });
  away = true;
  const got = await b.tool("waitFor", {
    text: "Nowhere",
    timeout_ms: 0,
    origin_policy: { blocked: ["https://blocked.test"] },
  });
  assert.equal(away, false);
  assert.equal(got.satisfied, false);
  assert.doesNotMatch(JSON.stringify(got), /blocked\.test/);
});

test("what a blocked frame says in a dialog is not told, only that it said something", async () => {
  const b = await acting({
    late: (method) => {
      if (method === "Input.dispatchKeyEvent" && b.opens) {
        const { opens } = b;
        b.opens = null;
        b.event("Page.javascriptDialogOpening", {
          type: "alert",
          message: "balance 17",
          ...opens,
        });
      }
      return 0;
    },
  });
  const other = { url: "https://pay.test/", frameId: "OTHER" };
  const written = { url: "about:srcdoc", frameId: "INNER" };
  const main = { url: `${SITE}/`, frameId: "MAIN" };
  // An older Chrome names no frame.
  const older = { url: "https://pay.test/" };
  for (const [opens, origin_policy, told] of [
    [other, PAY, false],
    [written, PAY, false],
    [older, PAY, false],
    [main, PAY, true],
    [other, UNRELATED, true],
    [other, undefined, true],
  ]) {
    const how = JSON.stringify([opens, origin_policy]);
    b.opens = opens;
    const { changes } = await b.tool("pressKey", {
      keys: "Escape",
      origin_policy,
    });
    const { dialog } = changes;
    const { last_dialog: last } = await b.tool("dialog", {
      action: "dismiss",
      origin_policy,
    });
    if (told) {
      assert.deepEqual(
        [dialog.message, last.message],
        ["balance 17", "balance 17"],
        how,
      );
      assert.equal(last.url, opens.url);
      continue;
    }
    const only = { type: "alert", accepted: true, blocked_by_policy: true };
    assert.deepEqual([dialog, last], [only, only], how);
  }
});

test("the list of frames says nothing of what a blocked frame has in it", async () => {
  const b = await open(shop());
  for (const [id, name] of [
    ["OTHER", "checkout"],
    ["INNER", "card"],
  ]) {
    byId(b.docs, id).name = name;
  }
  const list = async (origin_policy) =>
    Object.fromEntries(
      (await b.tool("listFrames", { origin_policy })).frames.map((frame) => [
        frame.frame_id,
        [frame.url, frame.origin, frame.name, frame.blocked_by_policy],
      ]),
    );
  const all = await list();
  const some = await list(PAY);
  assert.deepEqual(all.INNER.slice(0, 3), [
    "https://sub.pay.test/inner",
    "https://sub.pay.test",
    "card",
  ]);
  // Whose the frame is that is in the page itself is the page's to tell. Its name is its own.
  assert.deepEqual(some.OTHER, [
    undefined,
    "https://pay.test",
    undefined,
    true,
  ]);
  assert.equal(all.OTHER[2], "checkout");
  assert.deepEqual(some.INNER, [undefined, undefined, undefined, true]);
  assert.deepEqual(some.NEAR, all.NEAR);
});

test("a frame is listed as what it was then, however soon it goes elsewhere", async () => {
  let asked = 0;
  const b = await open(shop(), {
    late: (method, session) => {
      if (method === "Page.getFrameTree" && session === "other") {
        asked += 1;
        if (asked === 2) {
          byId(b.docs, "OTHER").url = "https://fine.test/";
        }
      }
      return 0;
    },
  });
  byId(b.docs, "OTHER").name = "card-4242";
  asked = 0;
  const { frames } = await b.tool("listFrames", { origin_policy: PAY });
  assert.ok(asked >= 2);
  const other = frames.find((frame) => frame.frame_id === "OTHER");
  assert.deepEqual(
    [other.url, other.name, other.blocked_by_policy],
    [undefined, undefined, true],
  );
});

test("a frame of another site in one of the page's process is listed in that, and told by it", async () => {
  const root = shop();
  root.inside[1].inside = [
    {
      id: "BANK",
      session: "bank",
      url: "https://bank.test/",
      says: "Bank",
      box: [0, 0, 200, 100],
    },
  ];
  const b = await open(root);
  const list = async (origin_policy) => {
    const { frames } = await b.tool("listFrames", { origin_policy });
    const bank = frames.find((frame) => frame.frame_id === "BANK");
    return [bank.parent_frame_id, bank.origin, bank.blocked_by_policy];
  };
  assert.deepEqual(await list(), ["FAR", "https://bank.test", undefined]);
  assert.deepEqual(await list({ blocked: ["https://sub.shop.test"] }), [
    "FAR",
    undefined,
    true,
  ]);
  assert.deepEqual(await list({ blocked: ["https://bank.test"] }), [
    "FAR",
    "https://bank.test",
    true,
  ]);
});

test("a frame too slow to say what is in it is listed as one that did not answer", async () => {
  let slow = false;
  const b = await open(shop(), {
    late: (_method, session) => (slow && session === "other" ? 700 : 0),
  });
  const list = async () => {
    const { frames } = await b.tool("listFrames");
    return [
      frames.some((frame) => frame.frame_id === "INNER"),
      frames.filter((frame) => frame.unanswered).map((each) => each.frame_id),
    ];
  };
  assert.deepEqual(await list(), [true, []]);
  slow = true;
  assert.deepEqual(await list(), [false, ["OTHER"]]);
});

test("an error is told of the frame the action was in, however soon after it", async () => {
  const fail = (b, session, executionContextId) =>
    b.event(
      "Runtime.exceptionThrown",
      {
        exceptionDetails: {
          text: "Uncaught",
          exception: { description: "TypeError: no card" },
          executionContextId,
        },
      },
      session,
    );
  for (const [session, told] of [
    ["other", 1],
    [undefined, 1],
    ["widget", undefined],
  ]) {
    let b = null;
    let armed = false;
    b = await acting({
      late: (method) => {
        // The page's changes are counted once the click is done with the frame.
        if (
          armed &&
          method === "Runtime.evaluate" &&
          b.sent.includes("other mouseReleased")
        ) {
          armed = false;
          fail(b, session, session ? 104 : 100);
        }
        return 0;
      },
    });
    const { docs, button } = b;
    b.attach({ ...byId(docs, "OTHER"), id: "WIDGET", session: "widget" });
    fail(b, "other", byId(docs, "OTHER").context); // before the click, and so not of it
    armed = true;
    const got = await b.tool("click", {
      frame_id: "OTHER",
      backendNodeId: button,
    });
    assert.equal(armed, false);
    assert.equal(got.changes.console_errors, told, String(session));
  }
});

test("every process of the page is told that the page has the focus", async () => {
  const { calls } = await open(shop());
  const told = calls.cdp
    .filter((call) => call.method === "Emulation.setFocusEmulationEnabled")
    .map((call) => [call.sessionId || "page", call.params.enabled]);
  assert.deepEqual(told.sort(), [
    ["other", true],
    ["page", true],
  ]);
});

test("frames inside a frame of another site are listed under it", async () => {
  const { tool } = await open(shop());
  const { frames } = await tool("listFrames");
  assert.deepEqual(
    frames.map((frame) => [frame.frame_id, frame.parent_frame_id]),
    [
      ["MAIN", undefined],
      ["NEAR", "MAIN"],
      ["DEEP", "NEAR"],
      ["FAR", "MAIN"],
      ["UNSEEN", "MAIN"],
      ["SPECK", "MAIN"],
      ["OTHER", "MAIN"],
      ["INNER", "OTHER"],
    ],
  );
});

// -- where it stands -----------------------------------------------------------------------------

test("a frame's elements are placed on the page, and seen through the frame alone", () => {
  const [, near, deep, far, unseen] = numbered({
    ...shop(),
    inside: [
      {
        ...shop().inside[0],
        scrolled: 40,
        at: [10, 60, 100, 20],
        inside: [
          // Lower in the frame than the frame is high: scrolled out of it.
          { ...shop().inside[0].inside[0], box: [0, 330, 200, 100] },
        ],
      },
      ...shop().inside.slice(1),
    ],
  });
  const snapshot = layoutOf(near.parent);
  const bounds = lib.buildBoundsMap(snapshot);
  assert.deepEqual(plain(bounds.get(near.numbers.button)), {
    x: 10,
    y: 120,
    width: 100,
    height: 20,
  });
  assert.equal(bounds.get(deep.numbers.button).y, 100 - 40 + 330 + 10);
  assert.equal(bounds.get(far.numbers.button).y, 4010);
  const placed = lib.placedBackends(snapshot);
  assert.ok(!placed.has(unseen.numbers.button), "its place is not known");
  const nodes = [near, deep, far, unseen].map((doc) => ({
    backendNodeId: doc.numbers.button,
    bounds: bounds.get(doc.numbers.button),
  }));
  const seen = (rect) => {
    const marked = nodes.map((node) => ({ ...node }));
    lib.markOffscreen(marked, placed, rect);
    return marked.map((node) => node.offscreen !== true);
  };
  const width = 1000;
  // `deep` is at 400 on the page and its frame ends there: in view of the window, behind the edge.
  assert.deepEqual(seen({ x: 0, y: 0, width, height: 700 }), [
    true,
    false,
    false,
    true,
  ]);
  assert.deepEqual(seen({ x: 0, y: 3900, width, height: 700 }), [
    false,
    false,
    true,
    true,
  ]);
});

test("what is in a frame drawn at half its size, or inside its borders, is placed there", () => {
  const root = {
    id: "MAIN",
    url: `${SITE}/`,
    says: "Main",
    inside: [
      {
        id: "HALF",
        url: `${SITE}/half`,
        says: "Half",
        // 800 by 600 inside 2 px borders, all of it halved, and scrolled by 100.
        box: [10, 200, 402, 302],
        view: [0, 0, 800, 600],
        at: [300, 500, 100, 40],
        scrolled: 100,
        inside: [
          {
            id: "BORDERED",
            url: `${SITE}/bordered`,
            says: "Bordered",
            box: [100, 200, 330, 180],
            view: [0, 0, 300, 150],
          },
        ],
      },
    ],
  };
  const [, half, bordered] = numbered(root);
  const snapshot = layoutOf(root);
  const bounds = lib.buildBoundsMap(snapshot);
  const near = (got, want) =>
    ["x", "y", "width", "height"].forEach((side, i) => {
      assert.ok(
        Math.abs(got[side] - want[i]) <= 2,
        JSON.stringify([got, want]),
      );
    });
  near(bounds.get(half.numbers.button), [160, 400, 50, 20]);
  near(bounds.get(bordered.numbers.button), [72, 262, 50, 10]);
  const node = { backendNodeId: half.numbers.button };
  const nodes = [{ ...node, bounds: bounds.get(node.backendNodeId) }];
  const view = { x: 0, y: 0, width: 1000, height: 700 };
  lib.markOffscreen(nodes, lib.placedBackends(snapshot), view);
  assert.equal(nodes[0].offscreen, undefined);
});

test("a point is the same point in the frame, scaled when the frame is", () => {
  const quad = [100, 200, 300, 200, 300, 250, 100, 250];
  assert.deepEqual(
    plain(lib.pointWithin({ x: 200, y: 225 }, quad, [0, 40, 200, 50])),
    { x: 100, y: 65 },
  );
  assert.deepEqual(
    plain(lib.pointWithin({ x: 150, y: 210 }, quad, [0, 0, 400, 100])),
    { x: 100, y: 20 },
  );
});

test("joining the trees changes neither of them, and leaves out one with nowhere to go", () => {
  const [root, near, deep] = numbered(shop());
  const page = treeOf(root);
  const before = plain(page);
  const joined = lib.withFrameTrees(page, [
    { owner: near.owner, tree: treeOf(near) },
    { owner: deep.owner, tree: treeOf(deep) },
    { owner: 999, tree: treeOf(deep) },
  ]);
  assert.deepEqual(plain(page), before);
  const ids = joined.nodes.map((node) => node.nodeId);
  assert.equal(new Set(ids).size, ids.length, "every node has its own id");
  assert.equal(
    joined.nodes.length,
    [root, near, deep].reduce((n, doc) => n + treeOf(doc).nodes.length, 0),
  );
});

test("taking documents out of a capture keeps the rest pointing at their own", () => {
  const all = numbered(shop());
  const [root, near, deep, far] = all;
  const snapshot = layoutOf(root);
  const held = (from) =>
    lib.heldDocuments(from).map((each) => [each.frameId, each.owner]);
  assert.deepEqual(plain(held(snapshot)), [
    ["NEAR", near.owner],
    ["FAR", far.owner],
    ["UNSEEN", all[4].owner],
    ["SPECK", all[5].owner],
    ["DEEP", deep.owner],
  ]);
  const { snapshot: left } = lib.withoutDeniedDocuments(
    snapshot,
    treeOf(root),
    (url) => url.endsWith("/near"),
  );
  assert.deepEqual(plain(held(left)), [
    ["FAR", far.owner],
    ["UNSEEN", all[4].owner],
    ["SPECK", all[5].owner],
  ]);
  const alone = lib.filterSnapshotToFrame(snapshot, "NEAR");
  assert.equal(alone.documents.length, 2);
  assert.deepEqual(plain(held(alone)), [["DEEP", deep.owner]]);
  assert.equal(lib.filterSnapshotToFrame(snapshot, "GONE").documents.length, 0);
});

// -- what changed --------------------------------------------------------------------------------

test("a change in a frame of the page's process is a change of the page", async () => {
  const quiet = () => {};
  assert.equal((await press(shop(), quiet)).dom, "none");
  const dom = async (id) =>
    (
      await press(shop(), (docs) => {
        docs[id].changes += 1;
      })
    ).dom;
  assert.equal(await dom("NEAR"), "some");
  assert.equal(await dom("DEEP"), "some");
  assert.equal(await dom("SPECK"), "none", "nobody can see in there");
});

test("how much changed is judged by the page and its frames together, each counted once", async () => {
  // "many" is 20 changes or more, and a twentieth of the elements there are.
  const dom = async (id, changes, elements = {}) => {
    const root = shop();
    root.elements = elements.MAIN;
    root.inside[0].elements = elements.NEAR;
    const got = await press(root, (docs) => {
      docs[id].changes += changes;
    });
    return got.dom;
  };
  assert.equal(await dom("MAIN", 12), "some");
  assert.equal(await dom("NEAR", 12), "some");
  assert.equal(await dom("NEAR", 24), "many");
  assert.equal(await dom("MAIN", 24, { NEAR: 1000 }), "some");
  assert.equal(await dom("NEAR", 24, { MAIN: 1000 }), "some");
});

test("a frame that was there before its changes were counted has them counted from now on", async () => {
  const root = shop();
  root.inside[0].uncounted = true;
  const { dom } = await press(root, (docs) => {
    docs.NEAR.changes += 1;
  });
  assert.equal(dom, "some");
});

test("a page is not still while a frame shown in it is changing", async () => {
  const root = shop();
  const { tool, docs } = await open(root);
  let looks = 0;
  docs.find((doc) => doc.id === "NEAR").quiet = () => {
    looks += 1;
    return looks > 6 ? 1000 : 0;
  };
  const got = await tool("pressKey", { keys: "Escape", snapshot: true });
  assert.ok(got.snapshot && got.snapshot.nodes.length > 0);
  assert.equal(looks, 7, "it was looked at until it was still");
});

test("a frame that goes elsewhere is a change, whatever it had counted before", async () => {
  const away = (docs, b) => {
    b.event("Runtime.executionContextDestroyed", {
      executionContextId: docs.NEAR.context,
    });
    docs.NEAR.context += 50;
    docs.NEAR.changes = 0;
    b.context(docs.NEAR);
  };
  const root = shop();
  root.inside[0].changes = 40;
  const { dom } = await press(root, away);
  assert.notEqual(dom, "none");
  // And one that is on its way, and shows its old page still.
  const leaving = (id) => (_docs, b) =>
    b.event("Page.frameRequestedNavigation", { frameId: id });
  assert.equal((await press(shop(), leaving("NEAR"))).dom, "some");
  assert.equal((await press(shop(), leaving("SPECK"))).dom, "none");
});

test("the focus is told of the frame that has it", async () => {
  const changes = await press(shop(), (docs) => {
    docs.DEEP.focus = "Card number";
  });
  assert.equal(changes.focus, 'textbox "Card number"');
  assert.equal(changes.went.tag, "body");
  for (const [at, name] of [
    [(root) => root.inside[0].inside[0], "Deep field"],
    [(root) => root.inside[4].inside[0], "Inner field"],
  ]) {
    const root = shop();
    at(root).focus = name;
    const { went } = await press(root, () => {});
    assert.deepEqual([went.tag, went.id], ["input", name]);
  }
});

test("a frame cannot say that the focus is in it", async () => {
  const root = shop();
  const [near, , , , other] = root.inside;
  other.lies = true;
  near.lies = true;
  root.inside.push({
    id: "CARD",
    session: "card",
    url: "https://card.test/",
    says: "Card",
    box: [0, 900, 300, 100],
    focus: "cardnumber",
  });
  const { went } = await press(root, () => {});
  assert.deepEqual([went.tag, went.id], ["input", "cardnumber"]);
});

test("where the focus is in a blocked frame is not told", async () => {
  const origin_policy = {
    blocked: ["https://pay.test", "https://sub.shop.test"],
  };
  for (const at of [
    (root) => root.inside[4],
    (root) => root.inside[4].inside[0],
  ]) {
    const root = shop();
    root.inside[4].sandboxed = true;
    at(root).focus = "secret";
    const { went } = await press(root, () => {}, { origin_policy });
    assert.deepEqual([went.tag, went.id], ["iframe", ""]);
  }
  const changes = await press(
    shop(),
    (docs) => {
      docs.DEEP.focus = "Private label";
    },
    { origin_policy },
  );
  assert.equal(changes.focus, undefined);
});

test("a frame that does not answer holds up neither a key nor what is said of it", async () => {
  const root = shop();
  root.inside[4].focus = "field";
  const { tool, docs } = await open(root);
  byId(docs, "OTHER").hung = true;
  const started = Date.now();
  const { focus } = await tool("pressKey", { keys: "a" });
  assert.equal(focus.tag, "iframe");
  await tool("pressKey", { keys: "a" });
  await tool("pressKey", { keys: "a" });
  const spent = Date.now() - started;
  assert.ok(spent < 1400, `one wait for the frame, not three: ${spent} ms`);
});

// -- scrolling -----------------------------------------------------------------------------------

test("a scroll in a frame is aimed on the page and read in the frame", async () => {
  // The frame is drawn at half its size, from (200, 100) of the viewport.
  const root = shop();
  root.inside[0].box = [200, 100, 200, 150];
  const reads = [];
  const wheels = [];
  const answers = (doc, expression) => {
    const at = /\)\((-?[\d.]+), (-?[\d.]+)\)/.exec(expression);
    if (!at) {
      return expression.includes("scrollX") ? [["top", 0, 0]] : null;
    }
    reads.push([doc, Number(at[1]), Number(at[2])]);
    const top = wheels.length > 0 ? 100 : 0;
    const offsets = [["page", 0, top]];
    const context = { hit: "BODY", scrollers: [["page", top, 900, 0, 0]] };
    return expression.includes("scrollOffsetsAndContextFn")
      ? { offsets, context }
      : offsets;
  };
  const b = await open(root, {
    run: answers,
    cdp: (method, params, _session, docs) => {
      const near = docs.find((doc) => doc.id === "NEAR");
      switch (method) {
        case "DOM.resolveNode":
          return {
            object: {
              objectId:
                params.backendNodeId === near.numbers.button
                  ? "in NEAR"
                  : "holds NEAR",
            },
          };
        case "DOM.getBoxModel": {
          const quad =
            params.backendNodeId === near.owner
              ? [200, 100, 400, 100, 400, 250, 200, 250]
              : [210, 120, 230, 120, 230, 130, 210, 130];
          return { model: { content: quad, border: quad } };
        }
        case "Runtime.callFunctionOn": {
          const { objectId, functionDeclaration: fn } = params;
          if (fn.includes("getBoundingClientRect();return [")) {
            return { result: { value: [20, 40, 40, 20] } };
          }
          if (fn.includes("withViewport")) {
            const framed = objectId === "in NEAR";
            const view = { ok: true, width: 1000, height: 700, scale: 1 };
            return { result: { value: { inView: !framed, view, framed } } };
          }
          if (fn.includes("onTarget")) {
            const [x, y] = params.arguments.map((each) => each.value);
            reads.push([objectId, x, y]);
            return {
              result: { value: { onTarget: true, hit: "DIV", target: "DIV" } },
            };
          }
          return { result: { value: answers(objectId, fn) } };
        }
        case "Input.dispatchMouseEvent":
          if (params.type === "mouseWheel") {
            wheels.push([params.x, params.y]);
          }
          return undefined;
        default:
          return undefined;
      }
    },
  });
  const inFrame = b.docs.find((doc) => doc.id === "NEAR");
  const scroll = async (args) => {
    reads.length = 0;
    wheels.length = 0;
    const got = await b.tool("scroll", {
      direction: "down",
      amount: 100,
      ...args,
    });
    assert.deepEqual(got.scrolled, { x: 0, y: 100 }, JSON.stringify(got));
  };
  await b.tool("snapshot");
  await scroll({ backendNodeId: inFrame.numbers.button });
  assert.deepEqual(wheels, [[220, 125]], "the wheel turns where the box is");
  assert.ok(reads.length > 1);
  for (const read of reads) {
    assert.deepEqual(read, ["in NEAR", 40, 50]);
  }
  // The frame as a whole: at the middle of the <iframe>, which must be what is there.
  await scroll({ frame_id: "NEAR" });
  assert.deepEqual(wheels, [[300, 175]]);
  assert.deepEqual(reads.shift(), ["holds NEAR", 300, 175]);
  assert.ok(reads.length > 0);
  for (const read of reads) {
    assert.deepEqual(read, ["NEAR", 200, 150]);
  }
});

// A page whose middle is over a frame, and what the wheel does there: `room` is how far each document
// has to go, and "MAIN div" how far what the frames of the page are in has. The innermost one with
// any takes it. `meanwhile` is given what open() gives, before the wheel is turned.
async function wheelOver(root, over, room, args = {}, meanwhile = () => {}) {
  const at = {};
  const hooks = {};
  const turned = [];
  const offsetsOf = (doc) =>
    [doc + " div", doc]
      .filter((each) => each === doc || each in room)
      .map((each) => [each === doc ? "page" : "DIV", 0, at[each] || 0]);
  const rawAnswer = (doc, expression) => {
    if (expression === "[['top',scrollX,scrollY]]") {
      return [["top", 0, at[doc] || 0]];
    }
    if (!expression.includes("elementFromPoint")) {
      return undefined;
    }
    return expression.includes("scrollOffsetsAndContextFn")
      ? {
          offsets: offsetsOf(doc),
          context: {
            hit: over[doc] ? "X-CARD#card" : "DIV",
            frame: Boolean(over[doc]),
            scrollers: offsetsOf(doc).map(([name, , top]) => [
              name,
              top,
              room[name === "DIV" ? doc + " div" : doc] || 0,
              0,
              0,
            ]),
          },
        }
      : offsetsOf(doc);
  };
  const b = await open(root, {
    run: rawAnswer,
    under: (doc) => over[doc],
    late: (method) => (hooks.late ? hooks.late(method) : 0),
    cdp: (method, params, session, docs) => {
      switch (method) {
        case "DOM.resolveNode": {
          const { id } = docs.find((doc) => doc.owner === params.backendNodeId);
          return { object: { objectId: "holds " + id } };
        }
        case "Runtime.callFunctionOn": {
          const { objectId, functionDeclaration: fn } = params;
          const view = { ok: true, width: 1000, height: 700, scale: 1 };
          const { id } = byId(docs, /^holds (.+)$/.exec(objectId)[1]).parent;
          const value = fn.includes("withViewport")
            ? { inView: true, view, framed: false }
            : fn.includes("onTarget")
              ? { onTarget: true, hit: "IFRAME", target: "IFRAME" }
              : offsetsOf(id).map(([name, ...rest]) => [
                  name === "page" && id === "MAIN" ? "top" : name,
                  ...rest,
                  0,
                  room[name === "DIV" ? id + " div" : id] || 0,
                ]);
          return { result: { value } };
        }
        case "Page.getLayoutMetrics":
          return {
            cssVisualViewport: { clientWidth: 1000, clientHeight: 700 },
          };
        case "DOM.getBoxModel": {
          const [, id] = /^holds (.+)$/.exec(params.objectId || "") || [];
          const [x, y, w, h] = docs.find((doc) =>
            id ? doc.id === id : doc.owner === params.backendNodeId,
          ).box;
          const quad = [x, y, x + w, y, x + w, y + h, x, y + h];
          return { model: { content: quad, border: quad } };
        }
        case "Input.dispatchMouseEvent":
          if (params.type === "mouseWheel") {
            turned.push([session, params.x, params.y]);
            let doc = session
              ? docs.find((each) => each.session === session).id
              : "MAIN";
            while (over[doc]) {
              doc = over[doc];
            }
            while (doc !== "MAIN" && !room[doc]) {
              doc = byId(docs, doc).parent.id;
              if (room[doc + " div"]) {
                doc += " div";
                break;
              }
            }
            const by = Math.min(room[doc] || 0, params.deltaY);
            // At once, or over the milliseconds `hooks.glide` says, by the clock as Chrome does it. A
            // busy machine begins `hooks.starts` later.
            const from = at[doc] || 0;
            const began = Date.now();
            const move = () => {
              const part = hooks.glide
                ? Math.min(1, (Date.now() - began + 50) / hooks.glide)
                : 1;
              at[doc] = from + by * part;
              if (part < 1) {
                setTimeout(move, 20);
              }
            };
            if (hooks.starts) {
              setTimeout(move, hooks.starts);
            } else {
              move();
            }
          }
          return undefined;
        default:
          return undefined;
      }
    },
  });
  meanwhile({ ...b, hooks });
  const began = Date.now();
  const got = await b.tool("scroll", {
    direction: "down",
    amount: 100,
    ...args,
  });
  assert.equal(got.error, undefined);
  return { ...got, turned, took: Date.now() - began };
}

test("a scroll over a frame says what moved there, or that the page did instead", async () => {
  const middle = () => {
    const root = shop();
    root.inside[0].box = [100, 100, 800, 500];
    return root;
  };
  // In the page's process: the wheel turns where the page has the point.
  const inNear = await wheelOver(
    middle(),
    { MAIN: "NEAR" },
    { NEAR: 900, MAIN: 900 },
  );
  assert.deepEqual(
    [inNear.frame_id, inNear.scrolled, inNear.page_scrolled, inNear.turned],
    ["NEAR", { x: 0, y: 100 }, undefined, [["", 500, 350]]],
  );
  const chained = await wheelOver(middle(), { MAIN: "NEAR" }, { MAIN: 900 });
  assert.deepEqual(
    [chained.frame_id, chained.scrolled, chained.room, chained.page_scrolled],
    ["NEAR", { x: 0, y: 0 }, 0, { x: 0, y: 100 }],
  );
  // A frame inside that one.
  const deep = await wheelOver(
    middle(),
    { MAIN: "NEAR", NEAR: "DEEP" },
    { DEEP: 900 },
  );
  assert.deepEqual([deep.frame_id, deep.scrolled.y], ["DEEP", 100]);
  // Of another site: the wheel turns in the frame's own coordinates.
  const root = shop();
  root.inside[4].box = [100, 100, 800, 500];
  const inOther = await wheelOver(root, { MAIN: "OTHER" }, { OTHER: 900 });
  assert.deepEqual(
    [inOther.frame_id, inOther.scrolled, inOther.turned],
    ["OTHER", { x: 0, y: 100 }, [["other", 800, 500]]],
  );
  // A blocked frame is not looked into, and what it may have moved is said to be unknown.
  for (const room of [{ MAIN: 900 }, { OTHER: 900 }]) {
    const over = { MAIN: "OTHER" };
    const args = { origin_policy: PAY };
    const blocked = await wheelOver(root, over, room, args);
    assert.equal(blocked.frame_id, undefined);
    assert.equal(blocked.scrolled.y, room.MAIN ? 100 : 0);
    assert.match(blocked.note, /blocks/);
  }
  assert.equal(inOther.note, undefined);
});

test("a wheel a frame has no use for is told of whatever around it took it", async () => {
  const root = () => {
    const page = shop();
    page.inside[0].box = [100, 100, 800, 500];
    page.inside[4].box = [100, 100, 800, 500];
    return page;
  };
  const told = ({ frame_id, scrolled, page_scrolled }) => [
    frame_id,
    scrolled.y,
    page_scrolled,
  ];
  const by = { x: 0, y: 100 };
  // An element of the page that scrolls.
  const inDiv = { "MAIN div": 900 };
  assert.deepEqual(told(await wheelOver(root(), { MAIN: "NEAR" }, inDiv)), [
    "NEAR",
    0,
    by,
  ]);
  // How far is said once it has come to rest.
  const glides = ({ hooks }) => {
    hooks.glide = 1000;
  };
  const { page_scrolled } = await wheelOver(
    root(),
    { MAIN: "NEAR" },
    inDiv,
    {},
    glides,
  );
  assert.equal(Math.round(page_scrolled.y), 100);
  // Also when that begins late. A wheel nothing takes is not waited for where there is nowhere to go.
  await sideBySide([{}, { frame_id: "NEAR" }], async (args) => {
    const over = { MAIN: "NEAR" };
    const how = JSON.stringify(args);
    const late = await wheelOver(root(), over, inDiv, args, ({ hooks }) => {
      hooks.starts = 300;
    });
    assert.deepEqual([late.scrolled.y, late.page_scrolled], [0, by], how);
    const none = await wheelOver(root(), over, { "MAIN div": 0 }, args);
    assert.deepEqual([none.scrolled.y, none.page_scrolled], [0, undefined]);
    assert.ok(none.took < 500, `${how}: ${none.took} ms`);
  });
  // The frame around a frame.
  assert.deepEqual(
    told(
      await wheelOver(root(), { MAIN: "NEAR", NEAR: "DEEP" }, { NEAR: 900 }),
    ),
    ["DEEP", 0, by],
  );
  // The same when the frame was named: one of the page's process, and one with its own.
  for (const [frame_id, over] of [
    ["NEAR", { MAIN: "NEAR" }],
    ["OTHER", { MAIN: "OTHER" }],
  ]) {
    for (const room of [inDiv, { MAIN: 900 }]) {
      const got = await wheelOver(root(), over, room, { frame_id });
      assert.deepEqual([got.scrolled.y, got.page_scrolled], [0, by], frame_id);
    }
    const own = await wheelOver(root(), over, { [frame_id]: 9 }, { frame_id });
    assert.deepEqual([own.scrolled.y, own.page_scrolled], [9, undefined]);
  }
});

test("a wheel over a frame in a frame is told of whichever of those around it took it", async () => {
  const root = () => {
    const page = shop();
    page.inside[0].box = [100, 100, 800, 500];
    page.inside[4].box = [100, 100, 800, 500];
    return page;
  };
  const by = { x: 0, y: 100 };
  // INNER is in OTHER, a frame of another site, and DEEP in NEAR, of the page's process.
  for (const [frame_id, around] of [
    ["INNER", "OTHER"],
    ["DEEP", "NEAR"],
  ]) {
    const over = { MAIN: around, [around]: frame_id };
    for (const room of [
      { [around]: 900 },
      { MAIN: 900 },
      { "MAIN div": 900 },
      { [around + " div"]: 900 },
    ]) {
      const got = await wheelOver(root(), over, room, { frame_id });
      const how = JSON.stringify([frame_id, room, got]);
      assert.deepEqual([got.scrolled.y, got.page_scrolled], [0, by], how);
    }
    const own = await wheelOver(
      root(),
      over,
      { [frame_id]: 900 },
      { frame_id },
    );
    assert.deepEqual([own.scrolled, own.page_scrolled], [by, undefined]);
  }
});

// A wheel turned at an element of the frame `id`, by its ref, which `takes` has the use of.
async function wheelAtRef(id, takes) {
  const at = {};
  const offsetsOf = (doc) =>
    [doc + " div", doc].map((each) => [
      each === doc ? "page" : "DIV",
      0,
      at[each] || 0,
    ]);
  // What the scrollers at the point say, put to the element or to the document it is in.
  const scrollers = (script) =>
    script.includes("scrollOffsetsAndContextFn")
      ? {
          offsets: offsetsOf(id),
          context: { hit: "LI", scrollers: [["page", 0, 0, 0, 0]] },
        }
      : offsetsOf(id);
  const b = await open(shop(), {
    run: (doc, expression) =>
      expression === "[['top',scrollX,scrollY]]"
        ? [["top", 0, at[doc] || 0]]
        : expression.includes("elementFromPoint")
          ? scrollers(expression)
          : undefined,
    cdp: (method, params, session, docs) => {
      const quad = [210, 120, 230, 120, 230, 130, 210, 130];
      const [, how, name] = /^(holds|in) (.+)$/.exec(params.objectId) || [];
      switch (method) {
        case "DOM.resolveNode": {
          const { backendNodeId } = params;
          const held = docs.find((doc) => doc.owner === backendNodeId);
          return {
            object: { objectId: held ? "holds " + held.id : "in " + id },
          };
        }
        case "DOM.getBoxModel":
          return { model: { content: quad, border: quad } };
        case "Runtime.callFunctionOn": {
          const { functionDeclaration: fn } = params;
          if (how === "holds") {
            const { id: around } = byId(docs, name).parent;
            return {
              result: {
                value: offsetsOf(around).map(([each, ...rest]) => [
                  each === "page" && around === "MAIN" ? "top" : each,
                  ...rest,
                ]),
              },
            };
          }
          const value = fn.includes("getBoundingClientRect();return [")
            ? [20, 40, 40, 20]
            : fn.includes("withViewport")
              ? { inView: false, view: null, framed: id !== "OTHER" }
              : fn.includes("onTarget")
                ? { onTarget: true, hit: "LI", target: "LI" }
                : scrollers(fn);
          return params.awaitPromise
            ? later(40).then(() => ({ result: { value: offsetsOf(id) } }))
            : { result: { value } };
        }
        case "Input.dispatchMouseEvent":
          if (params.type === "mouseWheel") {
            at[takes] = 100;
          }
          return undefined;
        default:
          return undefined;
      }
    },
  });
  const near = ["NEAR", "DEEP"].includes(id);
  const args = near ? {} : { frame_id: id };
  await b.tool("snapshot", args);
  const got = await b.tool("scroll", {
    direction: "down",
    amount: 100,
    backendNodeId: byId(b.docs, id).numbers.button,
    ...args,
  });
  assert.equal(got.error, undefined);
  return [got.scrolled, got.page_scrolled];
}

test("a wheel at an element of a frame is told of what is around the frame as well", async () => {
  const still = { x: 0, y: 0 };
  const by = { x: 0, y: 100 };
  await sideBySide(
    [
      ["NEAR", "MAIN", "MAIN div"],
      ["DEEP", "NEAR", "NEAR div", "MAIN", "MAIN div"],
      ["OTHER", "MAIN", "MAIN div"],
      ["INNER", "OTHER", "OTHER div", "MAIN", "MAIN div"],
    ],
    async ([id, ...around]) => {
      assert.deepEqual(await wheelAtRef(id, id), [by, undefined], id);
      for (const takes of around) {
        const how = `${takes} around ${id}`;
        assert.deepEqual(await wheelAtRef(id, takes), [still, by], how);
      }
    },
  );
});

test("a scroll of the page goes ahead over a frame that is busy, or on its way elsewhere", async () => {
  const root = () => {
    const page = shop();
    page.inside[4].box = [100, 100, 800, 500];
    return page;
  };
  for (const [how, meanwhile] of [
    [
      "hung",
      ({ docs }) => {
        byId(docs, "OTHER").hung = true;
      },
    ],
    [
      "leaving",
      ({ hooks, event, docs }) => {
        const { context, session } = byId(docs, "OTHER");
        const gone = { executionContextId: context };
        event("Runtime.executionContextDestroyed", gone, session);
        hooks.late = (method) => {
          if (method === "Page.createIsolatedWorld") {
            throw new Error("No frame for given id found");
          }
          return 0;
        };
      },
    ],
  ]) {
    const got = await wheelOver(
      root(),
      { MAIN: "OTHER" },
      { MAIN: 900 },
      {},
      meanwhile,
    );
    assert.deepEqual(got.scrolled, { x: 0, y: 100 }, how);
    assert.ok(got.took < 1500, `${how}: ${got.took} ms`);
  }
});
