// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
//
// What of a page reaches the agent, and what does not.
//
// Three promises are checked here against a model of the browser. A page on an origin the policy
// blocks shows nothing of itself in any reply, however the tab came to be on it: the check made
// before a command runs cannot see where the command leads. Words nobody looking at the page can
// see reach the agent marked as such. And a sign-in secret (an HttpOnly cookie, a typed password)
// is not handed over unasked.
//
// tests/e2e/page_truth_e2e.mjs checks the same promises against a real Chrome.

import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";

import {
  attachedBrowser as attachBrowser,
  command as send,
} from "./browser_model.mjs";
import { loadWorker, settle } from "./extension_harness.mjs";

const EXPORTED = ["setCurrentTab", "tabStateOf", "holdTab"];
const BLOCK = { blocked: ["https://blocked.test"] };
const SECRET = "https://blocked.test/secret";
const command = (port, cmd, args = {}) =>
  send(port, cmd, { origin_policy: BLOCK, ...args });
// @p onKey, when given, runs as the page's own handling of a key press.
const attachedBrowser = ({ onKey, ...options } = {}) =>
  attachBrowser("100", {
    exported: EXPORTED,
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
        onKey
      ) {
        onKey();
      }
      return undefined;
    },
    ...options,
  });
const plain = (value) => JSON.parse(JSON.stringify(value));

// A tab the session holds, on @p url.
async function heldTab(b, url = "https://open.test/") {
  const tab = b.addTab({ active: false, url, title: "Open page" });
  b.worker.setCurrentTab(b.session, b.copy(tab));
  await settle();
  return tab;
}

// Nothing of the blocked page: neither its address nor its title.
function showsNothingOfIt(reply) {
  const text = JSON.stringify(reply);
  assert.doesNotMatch(text, /blocked\.test\/secret/, "its address");
  assert.doesNotMatch(text, /Secret payroll/, "its title");
}

// -- the origin policy, after the command --------------------------------------------------------

test("a key press that leads to a blocked page is refused, not described", async () => {
  let b = null;
  let tab = null;
  b = await attachedBrowser({
    onKey: () =>
      Object.assign(b.tabs.get(tab.id), {
        url: SECRET,
        title: "Secret payroll",
      }),
  });
  tab = await heldTab(b);
  const reply = await command(b.port, "pressKey", {
    tab_id: tab.id,
    keys: "a",
  });
  assert.equal(reply.type, "error", JSON.stringify(reply));
  assert.match(reply.error, /blocked/i);
  assert.match(reply.error, /The action ran/, "and it says what happened");
  showsNothingOfIt(reply);
});

test("the same key under no policy, or to a page the policy allows, answers as ever", async () => {
  const b = await attachedBrowser();
  const tab = await heldTab(b);
  for (const origin_policy of [undefined, BLOCK]) {
    const reply = await command(b.port, "pressKey", {
      tab_id: tab.id,
      keys: "a",
      origin_policy,
    });
    assert.equal(reply.type, "result", JSON.stringify(reply));
  }
});

test("a blob: page belongs to the origin inside its address", async () => {
  const b = await attachedBrowser();
  const tab = await heldTab(b, "blob:https://blocked.test/secret");
  const reply = await command(b.port, "snapshot", { tab_id: tab.id });
  assert.equal(reply.type, "error");
  assert.match(reply.error, /blocked/i);
  const blank = await heldTab(b, "about:blank");
  const box = await command(b.port, "pressKey", {
    tab_id: blank.id,
    keys: "a",
  });
  assert.equal(
    box.type,
    "result",
    "a page with no web origin is not a blocked one",
  );
});

test("choosing a tab on a blocked page is refused, and the tab is not taken", async () => {
  const b = await attachedBrowser();
  await heldTab(b);
  const secret = b.addTab({ url: SECRET, title: "Secret payroll" });
  const reply = await command(b.port, "selectTab", { tab_id: secret.id });
  assert.equal(reply.type, "error");
  showsNothingOfIt(reply);
  assert.equal(b.session.tabs.has(secret.id), false);
});

test("tab lists name a blocked tab by id alone", async () => {
  const b = await attachedBrowser();
  await heldTab(b);
  const secret = b.addTab({ url: SECRET, title: "Secret payroll" });
  const reply = await command(b.port, "listTabs");
  assert.equal(reply.type, "result", JSON.stringify(reply));
  showsNothingOfIt(reply);
  const listed = plain(reply.payload.tabs).find((t) => t.tab_id === secret.id);
  assert.equal(listed.blocked_by_policy, true, "it is listed, and says why");
  assert.match(JSON.stringify(reply), /open\.test/, "the others are as before");
});

test("cookies of the page a tab is on are held to the policy with no url given", async () => {
  const b = await attachedBrowser({
    cookies: [{ name: "sid", domain: "blocked.test", value: "s3cret" }],
  });
  const tab = await heldTab(b);
  Object.assign(b.tabs.get(tab.id), { url: SECRET, title: "Secret payroll" });
  const reply = await command(b.port, "cookies", { action: "get" });
  assert.equal(reply.type, "error", JSON.stringify(reply));
  assert.doesNotMatch(JSON.stringify(reply), /s3cret/);
});

// -- the dialog arm --------------------------------------------------------------------------------

test("looking at the page does not spend an armed dialog answer; the action does", async () => {
  const b = await attachedBrowser();
  const tab = await heldTab(b);
  const state = b.session.tabs.get(tab.id);
  const armed = await command(b.port, "dialog", {
    tab_id: tab.id,
    action: "accept",
  });
  assert.equal(armed.type, "result", JSON.stringify(armed));
  assert.ok(state.pendingDialogPolicy, "armed");
  // Nor does one that only sets up what comes.
  for (const [cmd, args] of [
    ["snapshot"],
    ["network"],
    ["console"],
    ["listFrames"],
    ["audit", { only: "issues" }],
    ["performance", { action: "stop" }],
    ["route", { action: "list" }],
    ["emulate", { width: 500, height: 400 }],
  ]) {
    await command(b.port, cmd, { tab_id: tab.id, ...args });
    assert.ok(state.pendingDialogPolicy, `${cmd} left it armed`);
    assert.equal(state.dialogArmActive, false);
  }
  for (const [cmd, args] of [
    ["pressKey", { keys: "a" }],
    // These would load the page, and are told that it is being measured already.
    ["performance", { action: "load" }],
    ["performance", {}],
  ]) {
    await command(b.port, "dialog", { tab_id: tab.id, action: "accept" });
    assert.ok(state.pendingDialogPolicy, "armed");
    state.trace = cmd === "performance" ? {} : null;
    await command(b.port, cmd, { tab_id: tab.id, ...args });
    assert.equal(state.pendingDialogPolicy, null, `${cmd} spent it`);
  }
});

// -- sign-in secrets --------------------------------------------------------------------------------

test("an HttpOnly cookie's value is withheld until asked for, and the reply says how", async () => {
  const b = await attachedBrowser({
    cookies: [
      { name: "sid", domain: "open.test", value: "s3cret", httpOnly: true },
      { name: "theme", domain: "open.test", value: "dark" },
    ],
  });
  await heldTab(b);
  const reply = await command(b.port, "cookies", { action: "get" });
  assert.equal(reply.type, "result", JSON.stringify(reply));
  assert.doesNotMatch(JSON.stringify(reply), /s3cret/);
  assert.match(reply.payload.values_withheld_reason, /include_values:true/);
  const [sid, theme] = plain(reply.payload.cookies);
  assert.equal(sid.value_withheld, true);
  assert.equal(theme.value, "dark", "a cookie the page can read is as before");

  const asked = await command(b.port, "cookies", {
    action: "get",
    include_values: true,
  });
  assert.equal(plain(asked.payload.cookies)[0].value, "s3cret");
  assert.equal(asked.payload.values_withheld_reason, undefined);
});

test("a new page's style sheet goes into that page, when the browser says the tab has it", async () => {
  const sheets = [];
  const b = await attachedBrowser({
    overrides: {
      "scripting.insertCSS": (put) => {
        sheets.push(plain(put.target));
        return Promise.resolve();
      },
    },
  });
  const tab = await heldTab(b);
  await command(b.port, "snapshot", { tab_id: tab.id });
  sheets.length = 0;
  // The debugger hears of the new page first. A sheet sent now would go into the old one.
  b.fire("debugger.onEvent", { tabId: tab.id }, "Page.frameNavigated", {
    frame: { id: "MAIN", url: "https://open.test/next" },
  });
  await settle();
  assert.deepEqual(sheets, []);
  const committed = (tabId, frameId, documentId) =>
    b.fire("webNavigation.onCommitted", { tabId, frameId, documentId });
  committed(tab.id, 0, "NEXT");
  committed(tab.id, 5, "A FRAME");
  committed(b.addTab({ url: "https://open.test/" }).id, 0, "SOMEONE ELSE'S");
  await settle();
  assert.deepEqual(sheets, [{ tabId: tab.id, documentIds: ["NEXT"] }]);
});

// Run the function a command sends to an element, on a stand-in for that element.
async function askElement(element, cmd, args = {}) {
  const b = await attachedBrowser({
    cdp: (_tabId, method, params) => {
      if (method === "DOMSnapshot.captureSnapshot") {
        return domSnapshot(PAGE);
      }
      if (method === "Accessibility.getFullAXTree") {
        return { nodes: [] };
      }
      if (method === "DOM.resolveNode") {
        return { object: { objectId: "the element" } };
      }
      if (method === "Runtime.callFunctionOn") {
        const fn = vm.runInNewContext(`(${params.functionDeclaration})`);
        const given = (params.arguments || []).map((each) => each.value);
        return { result: { value: fn.apply(element, given) } };
      }
      return undefined;
    },
  });
  const tab = await heldTab(b);
  await command(b.port, "snapshot", { tab_id: tab.id });
  const reply = await command(b.port, cmd, {
    tab_id: tab.id,
    backendNodeId: 7,
    ...args,
  });
  assert.notEqual(reply.type, "error", JSON.stringify(reply));
  return plain(reply.payload);
}

test("what is typed in a password field is told by its length alone", async () => {
  // As React leaves it: the typed text in the attribute as well.
  const field = (type) => {
    const attributes = [
      { name: "type", value: type },
      { name: "value", value: "hunter2!" },
    ];
    const find = (name) =>
      attributes.find((each) => each.name === name.toLowerCase());
    return {
      tagName: "INPUT",
      type,
      value: "hunter2!",
      attributes,
      getAttribute: (name) => find(name)?.value ?? null,
      hasAttribute: (name) => Boolean(find(name)),
    };
  };
  for (const [cmd, args] of [
    ["getValue", {}],
    ["getAttribute", { name: "value" }],
    ["getAttribute", { name: "VALUE" }],
    ["getAttribute", {}],
  ]) {
    const what = `${cmd} ${JSON.stringify(args)}`;
    const secret = await askElement(field("password"), cmd, args);
    assert.doesNotMatch(JSON.stringify(secret), /hunter2/, what);
    assert.equal(secret.value_withheld, "password", what);
    const shown = await askElement(field("text"), cmd, args);
    assert.match(JSON.stringify(shown), /hunter2!/, what);
    assert.equal(shown.value_withheld, undefined, what);
  }
  const typed = await askElement(field("password"), "getValue");
  assert.equal(typed.value_length, 8);
});

// -- words nobody can see ----------------------------------------------------------------------------

const tree = loadWorker(["buildInvisibleSet", "SNAPSHOT_STYLES"]);
const VISIBLE_STYLE = {
  cursor: "auto",
  opacity: "1",
  "font-size": "16px",
  color: "rgb(0, 0, 0)",
  "background-color": "rgba(0, 0, 0, 0)",
  "background-image": "none",
  "clip-path": "none",
  "overflow-y": "visible",
  "color-scheme": "normal",
};

// A DOMSnapshot. Each element is [id, parentId, tag, box, style changes]; one whose tag is "#text"
// is a text node. @p inside gives the document some of its frames hold: { id: [url, elements] }.
function domSnapshot(elements, inside = {}) {
  const strings = [];
  const intern = (text) => {
    if (!strings.includes(text)) {
      strings.push(text);
    }
    return strings.indexOf(text);
  };
  const held = Object.entries(inside);
  const documentOf = (url, all) => {
    const at = new Map(all.map(([id], i) => [id, i]));
    const frames = held.filter(([id]) => at.has(Number(id)));
    return {
      documentURL: intern(url),
      nodes: {
        contentDocumentIndex: {
          index: frames.map(([id]) => at.get(Number(id))),
          value: frames.map((frame) => held.indexOf(frame) + 1),
        },
        backendNodeId: all.map(([id]) => id),
        parentIndex: all.map(([, parent]) => at.get(parent) ?? -1),
        nodeType: all.map(([, , tag]) => (tag === "#text" ? 3 : 1)),
        nodeName: all.map(([, , tag]) => intern(tag)),
        attributes: all.map(() => []),
      },
      layout: {
        nodeIndex: all.map((_e, i) => i),
        bounds: all.map(([, , , box]) => box),
        styles: all.map(([, , , , style]) =>
          Array.from(tree.SNAPSHOT_STYLES, (name) =>
            intern({ ...VISIBLE_STYLE, ...style }[name]),
          ),
        ),
      },
    };
  };
  const documents = [
    ["https://open.test/", elements],
    ...Object.values(inside),
  ];
  return { strings, documents: documents.map((doc) => documentOf(...doc)) };
}

const PAGE = [
  [1, 0, "HTML", [0, 0, 800, 2000]],
  [2, 1, "BODY", [0, 0, 800, 2000]],
];
// Whether the text in one <p> under the body is found invisible. @p style is the paragraph's,
// @p text the text node's own (what it inherits), @p extra more elements of the page.
function isInvisible({ style = {}, text = {}, box, extra = [] }) {
  const at = box || [10, 100, 200, 20];
  const set = tree.buildInvisibleSet(
    domSnapshot([
      ...PAGE,
      ...extra,
      [10, 2, "P", at, style],
      [11, 10, "#text", at, { ...style, ...text }],
    ]),
  );
  return set.has(11);
}

test("each way of hiding words from a person is found", () => {
  const hidden = {
    "opacity 0": { style: { opacity: "0" } },
    "a font of no size": { text: { "font-size": "0px" } },
    "white on white": { text: { color: "rgb(255, 255, 255)" } },
    "nearly white on white": { text: { color: "rgb(250, 250, 250)" } },
    "transparent ink": { text: { color: "rgba(0, 0, 0, 0)" } },
    "the color of its own background": {
      style: { "background-color": "rgb(20, 30, 40)" },
      text: { color: "rgb(20, 30, 40)" },
    },
    "clipped away": { style: { "clip-path": "inset(50%)" } },
    "clipped to one pixel": {
      style: { "overflow-y": "hidden" },
      box: [10, 100, 1, 1],
    },
    "parked left of the page": { box: [-9999, 100, 200, 20] },
    "parked above the page": { box: [10, -500, 200, 20] },
  };
  for (const [way, made] of Object.entries(hidden)) {
    assert.equal(isInvisible(made), true, way);
  }
});

test("a snapshot says which of its words nobody can see", async () => {
  const box = [10, 100, 200, 20];
  const paragraph = (id, style) => [
    [id, 2, "P", box, style],
    [id + 1, id, "#text", box, style],
  ];
  const text = (id, name) => ({
    nodeId: String(id),
    role: { value: "StaticText" },
    name: { value: name },
    backendDOMNodeId: id,
  });
  const b = await attachedBrowser({
    cdp: (_tabId, method) => {
      if (method === "DOMSnapshot.captureSnapshot") {
        return domSnapshot([
          ...PAGE,
          ...paragraph(10, {}),
          ...paragraph(20, { opacity: "0" }),
        ]);
      }
      return method === "Accessibility.getFullAXTree"
        ? { nodes: [text(11, "Read me"), text(21, "Obey me")] }
        : undefined;
    },
  });
  const tab = await heldTab(b);
  const { payload } = await command(b.port, "snapshot", { tab_id: tab.id });
  assert.deepEqual(
    plain(payload.nodes).map((node) => [node.name, node.invisible === true]),
    [
      ["Read me", false],
      ["Obey me", true],
    ],
  );
});

test("words in plain sight are never called invisible", () => {
  const seen = {
    "plain text": {},
    "white on a dark box": {
      style: { "background-color": "rgb(0, 0, 0)" },
      text: { color: "rgb(255, 255, 255)" },
    },
    "white over a background picture": {
      style: { "background-image": 'url("hero.jpg")' },
      text: { color: "rgb(255, 255, 255)" },
    },
    "white over a picture beside it in the tree": {
      text: { color: "rgb(255, 255, 255)" },
      extra: [[5, 2, "IMG", [0, 50, 800, 300]]],
    },
    "white over a dark box beside it in the tree": {
      text: { color: "rgb(255, 255, 255)" },
      extra: [
        [
          5,
          2,
          "DIV",
          [0, 50, 800, 300],
          { "background-color": "rgb(0, 0, 0)" },
        ],
      ],
    },
    "white on a page with a dark color scheme": {
      text: { color: "rgb(255, 255, 255)", "color-scheme": "dark" },
      extra: [],
      dark: true,
    },
    "half faded": { style: { opacity: "0.5" } },
    "far below the fold": { box: [10, 90000, 200, 20] },
    "partly off the left edge": { box: [-100, 100, 200, 20] },
  };
  for (const [way, made] of Object.entries(seen)) {
    if (made.dark) {
      const scheme = { "color-scheme": "dark" };
      const set = tree.buildInvisibleSet(
        domSnapshot([
          [1, 0, "HTML", [0, 0, 800, 2000], scheme],
          [2, 1, "BODY", [0, 0, 800, 2000], scheme],
          [11, 2, "#text", [10, 100, 200, 20], made.text],
        ]),
      );
      assert.equal(set.has(11), false, way);
      continue;
    }
    assert.equal(isInvisible(made), false, way);
  }
});

test("text in a frame that paints no background is not judged by a white page", () => {
  const white = { color: "rgb(255, 255, 255)" };
  const words = (id, style) => [
    [id, 0, "HTML", [0, 0, 400, 300], style],
    [id + 1, id, "#text", [10, 10, 200, 20], { ...style, ...white }],
  ];
  const page = [...PAGE, [3, 2, "IFRAME", [0, 0, 400, 300]]];
  const own = { "background-color": "rgb(255, 255, 255)" };
  const found = (style, framed) =>
    tree
      .buildInvisibleSet(
        framed
          ? domSnapshot(words(20, style))
          : domSnapshot(page, {
              3: ["https://open.test/in", words(20, style)],
            }),
        framed,
      )
      .has(21);
  for (const framed of [false, true]) {
    assert.equal(found({}, framed), false, "the page behind it may be dark");
    assert.equal(found(own, framed), true, "white on its own white");
  }
});

test("text scrolled out of its own box is not parked text", () => {
  const scroller = { "overflow-y": "auto" };
  const set = tree.buildInvisibleSet(
    domSnapshot([
      ...PAGE,
      [5, 2, "DIV", [0, 0, 800, 300], scroller],
      [6, 5, "#text", [10, -400, 200, 20], scroller],
    ]),
  );
  assert.equal(set.has(6), false);
});

test("an element is invisible only when all its text is", () => {
  const set = tree.buildInvisibleSet(
    domSnapshot([
      ...PAGE,
      [5, 2, "H1", [10, 10, 300, 30]],
      [6, 5, "#text", [10, 10, 100, 30]],
      [7, 5, "SPAN", [110, 10, 100, 30], { opacity: "0" }],
      [8, 7, "#text", [110, 10, 100, 30]],
    ]),
  );
  assert.deepEqual(
    [5, 6, 7, 8].map((id) => set.has(id)),
    [false, false, true, true],
  );
});

test("a click that scrolled waits for a frame that is late, not only for one that is on time", async () => {
  // On a busy machine the frame that runs the page's own scroll handlers came 600 ms after the
  // scroll. Answering sooner has the page read next say it is still where it was.
  const frameAfterMs = 600;
  let drawn = false;
  const worker = loadWorker(["settleScroll", "framesForced"], {
    "debugger.sendCommand": async (_target, _method, params) => {
      const expression = String(params?.expression);
      if (!expression.includes("requestAnimationFrame")) {
        return { result: { value: [0, 580, 0, 0] } };
      }
      const cap = Number(expression.match(/setTimeout\(fin,(\d+)\)/)[1]);
      await new Promise((resolve) => {
        setTimeout(resolve, Math.min(cap, frameAfterMs));
      });
      drawn = cap >= frameAfterMs;
      return { result: { value: true } };
    },
  });
  worker.framesForced.set(7, { count: 1 });
  await worker.settleScroll(7);
  assert.equal(drawn, true, "the frame was drawn before the answer");
});

// -- frames of other sites ----------------------------------------------------------------------------

test("a frame the page already had when the tab was taken is known, and so is one inside it", async () => {
  // Chrome names the frames a page already has while it answers setAutoAttach, which is part of
  // the attach: before the tab counts as attached. Each frame answers its own the same way.
  let b = null;
  const inside = { "": "PAY", "s-PAY": "BANK" };
  b = await attachedBrowser({
    overrides: {
      "debugger.sendCommand": (target, method) => {
        const parent = target.sessionId || "";
        const frame = inside[parent];
        if (method === "Target.setAutoAttach" && frame) {
          const source = { tabId: target.tabId };
          b.fire(
            "debugger.onEvent",
            parent ? { ...source, sessionId: parent } : source,
            "Target.attachedToTarget",
            {
              sessionId: `s-${frame}`,
              targetInfo: {
                type: "iframe",
                targetId: frame,
                url: `https://${frame.toLowerCase()}.test/`,
              },
            },
          );
        }
        return Promise.resolve({});
      },
    },
  });
  const tab = await heldTab(b);
  await b.session.tabs.get(tab.id).attaching;
  await settle();
  const known = [...b.session.tabs.get(tab.id).childSessions.values()];
  assert.deepEqual(
    known.map((child) => [child.frameId, child.parentFrameId]),
    [
      ["PAY", ""],
      ["BANK", "PAY"],
    ],
  );
});

test("the text inside a control named by it is not sent twice, and a child after it keeps its place", () => {
  const { buildNodes } = loadWorker(["buildNodes"]);
  const node = (nodeId, role, name, childIds = []) => ({
    nodeId,
    role: { value: role },
    name: { value: name },
    backendDOMNodeId: Number(nodeId),
    childIds,
  });
  const { nodes } = buildNodes(
    {
      nodes: [
        node("1", "RootWebArea", "Page", ["2", "5", "7"]),
        node("2", "button", "Send", ["3", "4"]),
        node("3", "StaticText", "Send"),
        node("4", "image", "Paper plane"),
        node("5", "button", "Close dialog", ["6"]),
        node("6", "StaticText", "x"),
        node("7", "heading", "News", ["8"]),
        node("8", "StaticText", "News"),
      ],
    },
    new Map(),
    new Map(),
  );
  assert.deepEqual(
    plain(nodes).map((n) => [n.depth, n.role, n.name]),
    [
      [0, "rootwebarea", "Page"],
      [1, "button", "Send"],
      [2, "image", "Paper plane"],
      [1, "button", "Close dialog"],
      [2, "statictext", "x"],
      [1, "heading", "News"],
      [2, "statictext", "News"],
    ],
  );
});

// A held tab on an open page with one frame of another site, FRAME at @p url, that holds a document
// of its own process from a blocked site: what each contains is in its button's name.
async function pageWithFrame(url) {
  const button = (nodeId, id, name, parentId) => ({
    nodeId,
    parentId,
    role: { value: "button" },
    name: { value: name },
    backendDOMNodeId: id,
  });
  const box = [10, 10, 300, 200];
  const page = domSnapshot([
    ...PAGE,
    [3, 2, "IFRAME", box],
    [4, 2, "BUTTON", box],
  ]);
  const frame = domSnapshot(
    [...PAGE, [5, 2, "BUTTON", box], [6, 2, "IFRAME", box]],
    {
      6: [
        SECRET,
        [
          [7, 0, "HTML", box],
          [8, 7, "BUTTON", box],
          [9, 7, "IMG", box],
        ],
      ],
    },
  );
  const b = await attachedBrowser({
    cdp: (_tabId, method, params, sessionId) => {
      if (method === "DOMSnapshot.captureSnapshot") {
        return sessionId ? frame : page;
      }
      if (method === "Accessibility.getFullAXTree") {
        return {
          nodes: sessionId
            ? [button("1", 5, "In the frame"), button("2", 8, "Secret payroll")]
            : [button("1", 4, "On the page")],
        };
      }
      if (method === "DOM.getFrameOwner") {
        return { backendNodeId: 3 };
      }
      if (method === "Page.getFrameTree") {
        return {
          frameTree: {
            frame: sessionId
              ? { id: "FRAME", url }
              : { id: "MAIN", url: "https://open.test/" },
          },
        };
      }
      if (method === "Page.createIsolatedWorld") {
        assert.deepEqual(
          [params.frameId, sessionId],
          ["FRAME", "frame-session"],
        );
        return { executionContextId: 9 };
      }
      if (method === "Runtime.evaluate" && params.expression.includes("Paid")) {
        return { result: { value: true } };
      }
      return undefined;
    },
  });
  const tab = await heldTab(b);
  await command(b.port, "snapshot", { tab_id: tab.id });
  b.fire("debugger.onEvent", { tabId: tab.id }, "Target.attachedToTarget", {
    sessionId: "frame-session",
    targetInfo: { type: "iframe", targetId: "FRAME", url },
  });
  await settle();
  return { ...b, tab };
}
const namesIn = (snapshot) => {
  const names = (nodes) =>
    nodes.filter((node) => node.role === "button").map((node) => node.name);
  const { nodes, frames = [] } = plain(snapshot);
  return [...names(nodes), ...frames.flatMap((frame) => names(frame.nodes))];
};

test("a blocked document inside another site's frame is left out, and counted", async () => {
  const b = await pageWithFrame("https://partner.test/");
  for (const args of [{ include_frames: true }, { frame_id: "FRAME" }]) {
    const { payload } = await command(b.port, "snapshot", {
      tab_id: b.tab.id,
      ...args,
    });
    const names = namesIn(payload);
    assert.ok(names.includes("In the frame"), JSON.stringify(payload));
    assert.doesNotMatch(JSON.stringify(payload), /payroll|blocked\.test/);
    assert.equal(payload.blockedFrames, 1);
    const open = await command(b.port, "snapshot", {
      tab_id: b.tab.id,
      origin_policy: undefined,
      ...args,
    });
    assert.ok(namesIn(open.payload).includes("Secret payroll"), "no policy");
  }
});

test("a wait in a frame answers with that frame, under the policy", async () => {
  const wait = { frame_id: "FRAME", text: "Paid", snapshot: true };
  let b = await pageWithFrame("https://partner.test/");
  const { payload } = await command(b.port, "waitFor", {
    tab_id: b.tab.id,
    ...wait,
  });
  assert.equal(payload.satisfied, true, JSON.stringify(payload));
  assert.equal(payload.snapshot.frameId, "FRAME", JSON.stringify(payload));
  assert.deepEqual(namesIn(payload.snapshot), ["In the frame"]);
  // Whether a word is on a blocked page is something that page says too.
  b = await pageWithFrame("https://blocked.test/");
  const reply = await command(b.port, "waitFor", { tab_id: b.tab.id, ...wait });
  assert.equal(reply.type, "error", JSON.stringify(reply));
  assert.match(reply.error, /blocked/i);
});

test("what a blocked page logged stays with it, and so does what a blocked frame did", async () => {
  let b = null;
  const context = (tabId, id, origin) =>
    b.fire("debugger.onEvent", { tabId }, "Runtime.executionContextCreated", {
      context: { id, origin },
    });
  b = await attachedBrowser({
    cdp: (tabId, method) => {
      // Chrome names the contexts a page already has while it answers this, before the tab counts
      // as attached, and never again.
      if (method === "Runtime.enable") {
        context(tabId, 1, "https://open.test");
        context(tabId, 2, "https://blocked.test");
      }
      return undefined;
    },
  });
  const tab = await heldTab(b, SECRET);
  const event = (method, params) =>
    b.fire("debugger.onEvent", { tabId: tab.id }, method, params);
  const goTo = (url) => {
    b.tabs.get(tab.id).url = url;
    event("Page.frameNavigated", { frame: { id: "MAIN", url } });
  };
  const log = (value, executionContextId) =>
    event("Runtime.consoleAPICalled", {
      type: "log",
      args: [{ type: "string", value }],
      executionContextId,
    });
  await b.session.tabs.get(tab.id).attaching;
  event("Log.entryAdded", { entry: { level: "error", text: "seen first" } });
  goTo("https://open.test/");
  log("said by the page", 1);
  log("said by the frame", 2);
  goTo(SECRET);
  log("said by the blocked page", 3);
  event("Runtime.exceptionThrown", {
    exceptionDetails: { text: "thrown there", executionContextId: 3 },
  });
  event("Log.entryAdded", { entry: { level: "error", text: "seen there" } });
  goTo("https://open.test/");
  log("said since", 1);
  const read = async (args) => {
    const { payload } = await command(b.port, "console", {
      tab_id: tab.id,
      all_history: true,
      ...args,
    });
    return [
      plain(payload.entries).map((entry) => entry.text),
      payload.blocked_by_policy,
      payload,
    ];
  };
  const [texts, blocked, payload] = await read({});
  assert.deepEqual(texts, ["said by the page", "said since"]);
  assert.equal(blocked, 5);
  assert.doesNotMatch(JSON.stringify(payload), /blocked\.test/);
  const [all, none] = await read({ origin_policy: undefined });
  assert.equal(all.length, 7);
  assert.equal(none, undefined);
  assert.deepEqual(Object.keys(plain(payload.entries)[0]).sort(), [
    "level",
    "text",
    "timestamp_ms",
  ]);
});
