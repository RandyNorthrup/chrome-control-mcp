// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
//
// browser_performance's action "memory": what is counted on a page's objects, how two counts are compared, and
// what is asked of Chrome, in which order, of a page that has frames or has put something in the way.
//
// tests/e2e/memory_e2e.mjs holds the same against real pages that keep a known number of things.

import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";

import {
  COUNTING_TOOLS,
  areBuiltIn,
  countKindsFn,
  detachedTreesFn,
  listKindsFn,
  memoryReport,
  mergedTallies,
  mergedTrees,
  readKinds,
} from "../browser/extension/lib/page_memory.js";
import { attachedBrowser } from "./browser_model.mjs";
import { settle } from "./extension_harness.mjs";
import { plain } from "./frames_model.mjs";

const SITE = "https://shop.test";
const PAGE = "page.test";

// -- what is counted in the page -----------------------------------------------------------------------

// A value as Chrome describes it to a debugger.
function described(value, objectId) {
  if (typeof value === "function") {
    const description = Function.prototype.toString.call(value);
    return { type: "function", className: "Function", description, objectId };
  }
  if (value === null || typeof value !== "object") {
    return { type: typeof value, value };
  }
  const tag = Object.prototype.toString.call(value).slice(8, -1);
  return { type: "object", className: tag, objectId };
}

// @p objects counted as countObjects does it, in a realm of its own.
function counted(objects, most = 100) {
  const [protoOf, apply, get, set, kinds] = vm.runInThisContext(COUNTING_TOOLS);
  countKindsFn.call(objects, protoOf, apply, get, set, kinds);
  const list = listKindsFn.call(kinds, most);
  return readKinds(
    list.map((value, i) => ({ name: String(i), value: described(value) })),
  );
}

test("objects are counted by class, the page's apart from the browser's", () => {
  class Cart {}
  class Line {
    static name = 7; // it calls itself something that is no name
  }
  const { Unnamed } = { Unnamed: (() => class {})() };
  const old = function OldStyle() {};
  const derived = Object.create(new Cart());
  const { whole, own, builtIn } = counted([
    new Cart(),
    new Cart(),
    {},
    new Cart(),
    new Line(),
    new Unnamed(),
    new old(),
    derived,
    new Map(),
    () => {},
    {},
  ]);
  assert.equal(whole, true);
  assert.deepEqual([...own].sort(), [
    ["(unnamed)", 2],
    ["Cart", 3],
    ["OldStyle", 1],
  ]);
  // One made from an instance has that for a prototype, and it has no class of its own.
  assert.equal(builtIn.get("Object"), 3);
  assert.equal(builtIn.get("Map"), 1);
  assert.equal(builtIn.get("Function"), 1);
});

test("the last of a run and the only one count as well, and none is none", () => {
  class Cart {}
  assert.deepEqual([...counted([new Cart()]).own], [["Cart", 1]]);
  assert.deepEqual(
    [...counted([{}, new Cart(), new Cart()]).own],
    [["Cart", 2]],
  );
  const none = counted([]);
  assert.deepEqual(
    [none.whole, none.own.size, none.builtIn.size],
    [true, 0, 0],
  );
});

test("of more classes than are listed it is the largest that are, and it is said", () => {
  class One {}
  class Two {}
  class Three {}
  const { whole, own } = counted(
    [new One(), new Two(), new Two(), new Three(), new Three(), new Three()],
    2,
  );
  assert.equal(whole, false);
  assert.deepEqual(
    [...own],
    [
      ["Three", 3],
      ["Two", 2],
    ],
  );
});

test("what counts is handed what it calls, and looks nothing up in the page", () => {
  // The page has replaced everything it could, after the tools were taken.
  const realm = vm.createContext({});
  const spied = vm.runInContext(
    `(() => {
      class Secret {}
      const list = [new Secret(), {}, new Secret()];
      const tools = ${COUNTING_TOOLS};
      let seen = 0;
      const spy = () => { seen += 1; };
      Object.getPrototypeOf = Reflect.apply = spy;
      Map.prototype.get = Map.prototype.set = Function.prototype.call = Function.prototype.apply = spy;
      Array.prototype[Symbol.iterator] = Array.prototype.push = spy;
      Object.defineProperty(Object.prototype, "0", { set: spy, configurable: true });
      Object.defineProperty(Array.prototype, "1", { set: spy, configurable: true });
      return { list, tools, seen: () => seen };
    })()`,
    realm,
  );
  const run = vm.runInContext(`(${countKindsFn.toString()})`, realm);
  const { list, tools } = spied;
  Reflect.apply(run, list, [tools[0], tools[1], tools[2], tools[3], tools[4]]);
  assert.equal(spied.seen(), 0);
  assert.equal(tools[4].size, 2);
});

test("only the browser's own functions are taken for them", () => {
  const names = ["getPrototypeOf", "apply", "get", "set"];
  const own = names.map((name) => ({
    type: "function",
    description: `function ${name}() { [native code] }`,
  }));
  assert.equal(areBuiltIn([...own, { type: "object" }]), true);
  const replaced = [
    { type: "function", description: "(o) => o" },
    { type: "function", description: "function () { [native code] }" }, // one that was bound
    { type: "object", description: "Proxy(Function)" },
    { type: "undefined" },
    undefined,
  ];
  for (const other of replaced) {
    for (let i = 0; i < names.length; i += 1) {
      assert.equal(areBuiltIn(own.with(i, other)), false, `${names[i]} ${i}`);
    }
  }
  // An object is described by the name of its class, which may be anything.
  for (let i = 0; i < names.length; i += 1) {
    const posing = { ...own[i], type: "object" };
    assert.equal(areBuiltIn(own.with(i, posing)), false, names[i]);
  }
  // That is how they read here as well.
  const tools = vm
    .runInThisContext(COUNTING_TOOLS)
    .map((each) => described(each));
  assert.equal(areBuiltIn(tools), true);
});

// -- the elements that are in no document -------------------------------------------------------------

const view = {};
const pageDocument = { defaultView: view, querySelectorAll: () => [] };
const inert = { defaultView: null };

function node(localName, attributes = {}, inside = [], more = {}) {
  const made = {
    nodeType: 1,
    localName,
    parentNode: null,
    isConnected: false,
    ownerDocument: pageDocument,
    getAttribute: (name) => attributes[name] ?? null,
    querySelectorAll: () =>
      inside.flatMap((each) => [each, ...each.querySelectorAll()]),
    ...more,
  };
  for (const each of inside) {
    each.parentNode = made;
  }
  return made;
}

function lost(nodes, { ms = 1000, chars = 80, now } = {}) {
  const globals = { document: pageDocument, ...(now ? { Date: { now } } : {}) };
  const fn = vm.runInNewContext(`(${detachedTreesFn.toString()})`, globals);
  return JSON.parse(Reflect.apply(fn, nodes, [ms, chars]));
}

test("lost elements are counted with all that is in them, once, whichever of them a script holds", () => {
  const yes = node("button");
  const no = node("button");
  const box = node("div", { id: "sure", class: " dialog  open wide " }, [
    node("p", {}, [yes, no]),
  ]);
  const found = lost([yes, box, no, node("b"), node("b")]);
  assert.deepEqual(found, {
    trees: 3,
    elements: 6,
    whole: true,
    kinds: [
      { element: "div#sure.dialog.open", trees: 1, elements: 4 },
      { element: "b", trees: 2, elements: 2 },
    ],
  });
});

test("what is in the page, was never in it, or is no element is not lost", () => {
  const prototype = {
    get isConnected() {
      throw new TypeError("Illegal invocation");
    },
  };
  const text = node("", {}, [], { nodeType: 3, querySelectorAll: undefined });
  const pattern = node("section", {}, [], { ownerDocument: inert });
  const empty = node("", {}, [], { nodeType: 11 });
  const found = lost([
    prototype,
    node("main", {}, [], { isConnected: true }),
    text,
    pattern,
    empty,
    node("template"),
  ]);
  assert.deepEqual(found, { trees: 0, elements: 0, whole: true, kinds: [] });
});

test("a shadow root goes with its host, and a fragment stands for itself", () => {
  const inside = node("p");
  const card = node("x-card");
  const root = node("", {}, [inside], { nodeType: 11, host: card });
  const loose = node("", {}, [node("li")], { nodeType: 11 });
  // An address has a host as well, and goes with nothing for it.
  const link = node("a", {}, [], { host: "shop.test" });
  const { kinds } = lost([root, inside, loose, link]);
  assert.deepEqual(
    kinds.map(({ element, trees, elements }) => [element, trees, elements]),
    [
      ["x-card", 1, 2],
      ["#document-fragment", 1, 1],
      ["a", 1, 1],
    ],
  );
});

test("what is in the shadow roots of a lost element is lost with it, and counted once", () => {
  // A component that holds another in its shadow root, and one whose root no script can see from outside.
  const rootOf = (host, inside, open = true) => {
    const root = node("", {}, inside, { nodeType: 11, host });
    host.shadowRoot = open ? root : null;
    return root;
  };
  const deep = node("x-deep");
  const [first, second] = [node("p"), node("p")];
  rootOf(deep, [first, second]);
  const card = node("x-card", {}, [node("b")]);
  const open = rootOf(card, [node("slot"), node("div", {}, [deep])]);
  const vault = node("x-vault");
  const [coin, note] = [node("i"), node("i")];
  const closed = rootOf(vault, [coin, note], false);
  const box = node("div", { class: "box" }, [card, vault]);
  const all = { element: "div.box", trees: 1, elements: 11 };
  for (const held of [
    [box, coin],
    [coin, box],
    [note, first, coin, open, deep],
    [closed, second],
  ]) {
    const found = lost(held);
    const of = String(held.map((e) => e.localName));
    assert.deepEqual(found.kinds, [all], of);
    assert.equal(found.elements, 11, of);
  }
  assert.deepEqual(lost([box]).kinds, [{ ...all, elements: 9 }]);
  // One that is open in one that is closed is come upon from both sides.
  const leaf = node("p");
  const inner = node("x-inner");
  rootOf(inner, [leaf, node("p")]);
  const outer = node("x-outer");
  rootOf(outer, [inner], false);
  for (const held of [[leaf], [inner], [leaf, inner, outer], [outer, leaf]]) {
    assert.deepEqual(lost(held).kinds, [
      { element: "x-outer", trees: 1, elements: 4 },
    ]);
  }
  const lone = node("x-lone");
  rootOf(lone, [node("p")]);
  assert.equal(lost([lone]).elements, 2);
  // What a template holds is not lost, nor what is in a shadow root in it.
  const pattern = node("template", {}, []);
  assert.deepEqual(lost([rootOf(pattern, [node("p")], false)]).kinds, []);
});

test("a search that takes too long ends, and says so", () => {
  let time = 0;
  const many = Array.from({ length: 1200 }, () => node("i"));
  const found = lost(many, {
    ms: 10,
    now: () => {
      time += 6;
      return time;
    },
  });
  assert.equal(found.whole, false);
  assert.ok(found.trees > 0 && found.trees < 1200, String(found.trees));
  const wide = lost([node("div", {}, many)], {
    ms: 10,
    now: () => {
      time += 6;
      return time;
    },
  });
  assert.equal(wide.whole, false, "nor is one tree gone over for ever");
  const [{ element }] = lost([node("b", { class: "x".repeat(200) })], {
    chars: 20,
  }).kinds;
  assert.equal(element.length, 20);
});

// -- the report ----------------------------------------------------------------------------------------

const metricsOf = (heap, nodes, listeners, documents) => ({
  JSHeapUsedSize: heap * 1024 * 1024,
  Nodes: nodes,
  JSEventListeners: listeners,
  Documents: documents,
});
const tallyOf = (own, builtIn = {}, whole = true) => ({
  size: 100 + Object.values(own).reduce((sum, n) => sum + n, 0),
  whole,
  own: new Map(Object.entries(own)),
  builtIn: new Map(Object.entries(builtIn)),
});
const treesOf = (kinds, whole = true) => ({
  trees: kinds.length,
  elements: kinds.reduce((sum, { elements }) => sum + elements, 0),
  whole,
  kinds,
});

test("two looks are compared, and what did not grow is not told", () => {
  const before = {
    at: 1000,
    metrics: metricsOf(10, 50, 7, 2),
    tally: tallyOf({ Cart: 5, Line: 9, Note: 3 }, { Function: 90 }),
    detached: treesOf([{ element: "div", trees: 1, elements: 4 }]),
  };
  const now = {
    at: 13400,
    metrics: metricsOf(12.34, 45, 17, 2),
    tally: tallyOf({ Cart: 25, Line: 2, Note: 3, Tag: 30 }, { Function: 91 }),
    detached: treesOf([
      { element: "div", trees: 2, elements: 8 },
      { element: "p", trees: 9, elements: 9 },
    ]),
  };
  assert.deepEqual(memoryReport(now, before, 2), {
    heap_mb: 12.3,
    nodes: 45,
    listeners: 17,
    documents: 2,
    objects: 160,
    classes: [
      { class: "Tag", count: 30 },
      { class: "Cart", count: 25 },
    ],
    built_in: [{ class: "Function", count: 91 }],
    detached: {
      trees: 2,
      elements: 17,
      largest: [
        { element: "p", trees: 9, elements: 9 },
        { element: "div", trees: 2, elements: 8 },
      ],
    },
    since_last_look: {
      seconds: 12,
      heap_mb: 2.3,
      nodes: -5,
      listeners: 10,
      documents: 0,
      objects: 43,
      classes: [
        { class: "Tag", more: 30 },
        { class: "Cart", more: 20 },
      ],
      built_in: [{ class: "Function", more: 1 }],
      detached: [
        { element: "p", more_elements: 9 },
        { element: "div", more_elements: 4 },
      ],
    },
  });
  assert.ok(!("since_last_look" in memoryReport(now, null, 2)));
});

test("nothing is called new that was only not counted before", () => {
  const look = (whole, tally = true) => ({
    at: 0,
    metrics: metricsOf(1, 1, 1, 1),
    tally: tally ? tallyOf({ Cart: whole ? 5 : 1 }, {}, whole) : null,
    detached: tally
      ? treesOf([{ element: "p", trees: 1, elements: whole ? 5 : 1 }], whole)
      : null,
  });
  for (const [now, before] of [
    [look(true), look(false)],
    [look(false), look(true)],
    [look(true), look(true, false)],
    [look(true, false), look(true)],
  ]) {
    const { since_last_look: since } = memoryReport(now, before, 5);
    assert.deepEqual(Object.keys(since), [
      "seconds",
      "heap_mb",
      "nodes",
      "listeners",
      "documents",
    ]);
  }
  assert.equal(memoryReport(look(false), null, 5).detached.at_least, true);
  assert.ok(!("at_least" in memoryReport(look(true), null, 5).detached));
});

test("the documents of a page are added up", () => {
  const all = mergedTallies([
    tallyOf({ Cart: 5 }, { Function: 2 }),
    tallyOf({ Cart: 1, Line: 1 }, { Function: 3 }, false),
  ]);
  assert.equal(all.size, 207);
  assert.equal(all.whole, false);
  assert.deepEqual(Object.fromEntries(all.own), { Cart: 6, Line: 1 });
  assert.deepEqual(Object.fromEntries(all.builtIn), { Function: 5 });
  const trees = mergedTrees([
    treesOf([{ element: "p", trees: 1, elements: 2 }]),
    treesOf([
      { element: "p", trees: 2, elements: 3 },
      { element: "b", trees: 1, elements: 1 },
    ]),
  ]);
  assert.deepEqual(trees, {
    trees: 3,
    elements: 6,
    whole: true,
    kinds: [
      { element: "p", trees: 3, elements: 5 },
      { element: "b", trees: 1, elements: 1 },
    ],
  });
});

// -- the worker ----------------------------------------------------------------------------------------

// A tab at a page whose documents hold what @p documents says, by the frame's id: { objects, lost, url }, the
// first the page's own. The model answers as Chrome does for objects it numbers.
async function pageOf(documents, { answer = () => undefined, heap = 5 } = {}) {
  const frames = Object.keys(documents);
  const objects = new Map();
  const held = (value) => {
    const objectId = String(objects.size + 1);
    objects.set(objectId, value);
    return objectId;
  };
  let loader = "L1";
  const state = { metrics: metricsOf(heap, 40, 7, 2) };
  const evaluate = (params) => {
    const about = documents[frames[params.contextId - 1]];
    const values = {
      [COUNTING_TOOLS]: () =>
        about.tools || vm.runInThisContext(COUNTING_TOOLS),
      "Object.prototype": () => ({ list: about.objects }),
      "Node.prototype": () => ({ list: [], lost: about.lost }),
    };
    const make = values[params.expression];
    if (!make) {
      return undefined;
    }
    assert.equal(params.throwOnSideEffect, true);
    return { result: { type: "object", objectId: held(make()) } };
  };
  const call = (params) => {
    const on = objects.get(params.objectId);
    const given = params.arguments.map(({ objectId, value }) =>
      objectId ? objects.get(objectId) : value,
    );
    const source = params.functionDeclaration;
    assert.equal(
      params.throwOnSideEffect,
      source !== countKindsFn.toString(),
      "all but the one that is given what it calls",
    );
    if (source === detachedTreesFn.toString()) {
      const kinds = on.lost || [];
      return { result: { value: JSON.stringify(treesOf(kinds)) } };
    }
    if (source === countKindsFn.toString()) {
      countKindsFn.apply(on, given);
      return { result: { type: "undefined" } };
    }
    const list = listKindsFn.apply(on, given);
    return { result: { type: "object", objectId: held(list) } };
  };
  const b = await attachedBrowser("100", {
    exported: ["setCurrentTab"],
    live: "sessions",
    overrides: {
      "debugger.getTargets": async () => [
        { type: "page", id: "ANOTHER", tabId: 1 },
        { type: "worker", id: "W", tabId: b.tabs.keys().next().value },
        { type: "page", id: "TARGET", tabId: b.tabs.keys().next().value },
      ],
    },
    cdp: (tabId, method, params) => {
      const own = answer(method, params, state);
      if (own !== undefined) {
        return own;
      }
      switch (method) {
        case "Page.getFrameTree":
          return {
            frameTree: {
              frame: { id: frames[0], loaderId: loader, url: `${SITE}/` },
              childFrames: frames
                .slice(1)
                .filter((id) => documents[id])
                .map((id) => ({
                  frame: { id, parentId: frames[0], url: documents[id].url },
                })),
            },
          };
        case "Runtime.evaluate":
          return evaluate(params);
        case "Runtime.queryObjects": {
          const { list, lost: trees } = objects.get(params.prototypeObjectId);
          const of = Object.assign([...list], { lost: trees });
          return {
            objects: {
              objectId: held(of),
              description: `Array(${of.length})`,
            },
          };
        }
        case "Runtime.callFunctionOn":
          return call(params);
        case "Runtime.getProperties":
          return {
            result: [
              ...objects.get(params.objectId).map((value, i) => ({
                name: String(i),
                value: described(value, held(value)),
              })),
              { name: "length", value: { type: "number", value: 0 } },
            ],
          };
        case "Performance.getMetrics":
          return {
            metrics: Object.entries(state.metrics).map(([name, value]) => ({
              name,
              value,
            })),
          };
        default:
          return undefined;
      }
    },
  });
  const tab = b.addTab({ url: `${SITE}/`, title: "Shop", status: "complete" });
  b.worker.setCurrentTab(b.session, b.copy(tab));
  await settle();
  const event = (method, params, source = {}) =>
    b.fire("debugger.onEvent", { tabId: tab.id, ...source }, method, params);
  let asked = 0;
  const ask = async (args = {}) => {
    const id = `m-${++asked}`;
    b.port.emit({
      type: "command",
      id,
      cmd: "performance",
      tab_id: tab.id,
      action: "memory",
      ...args,
    });
    for (;;) {
      await settle();
      const reply = b.port.posted.find(
        (frame) => frame.id === id && frame.type !== "progress",
      );
      if (reply) {
        return reply.type === "error"
          ? { error: String(reply.error.message || reply.error) }
          : plain(reply.payload);
      }
    }
  };
  // The first command attaches; the scripts of the page and its frames are told of then.
  const look = async (args) => {
    if (asked === 0) {
      assert.match((await ask()).error, /not ready yet/);
      frames.forEach((frameId, i) => {
        event("Runtime.executionContextCreated", {
          context: {
            id: i + 1,
            origin: SITE,
            name: "",
            auxData: { frameId, isDefault: true },
          },
        });
      });
    }
    return await ask(args);
  };
  return {
    b,
    state,
    event,
    look,
    held: () => b.session.tabs.get(tab.id),
    load: () => {
      loader += "'";
    },
    asked: () => b.calls.cdp.map(({ method }) => method),
  };
}

class Cart {}
class Line {}
const carts = (n) => Array.from({ length: n }, () => new Cart());

test("a page's memory is looked at, and compared with the last look at the same document", async () => {
  const documents = {
    [PAGE]: {
      objects: [...carts(3), {}],
      lost: [{ element: "p", trees: 1, elements: 2 }],
    },
  };
  const at = await pageOf(documents);
  const first = await at.look();
  assert.deepEqual(first.classes, [{ class: "Cart", count: 3 }]);
  assert.deepEqual(first.built_in, [{ class: "Object", count: 1 }]);
  assert.equal(first.objects, 4);
  assert.equal(first.heap_mb, 5);
  assert.equal(first.detached.elements, 2);
  for (const absent of [
    "since_last_look",
    "frames_not_counted",
    "objects_not_counted",
    "target_id",
  ]) {
    assert.ok(!(absent in first), absent);
  }
  // Numbers are taken when the garbage is gone, and lost elements are sought before the rest is counted.
  const order = at
    .asked()
    .filter((method) =>
      /discard|queryObjects|getMetrics|callFunctionOn/.test(method),
    );
  assert.deepEqual(order, [
    "Runtime.discardConsoleEntries",
    "Runtime.queryObjects",
    "Performance.getMetrics",
    "Runtime.callFunctionOn",
    "Runtime.queryObjects",
    "Runtime.callFunctionOn",
    "Runtime.callFunctionOn",
  ]);
  assert.equal(
    at.asked().at(-1),
    "Runtime.releaseObjectGroup",
    "and nothing of it is held on to",
  );

  documents[PAGE].objects.push(...carts(4));
  at.state.metrics = metricsOf(6, 40, 9, 2);
  const second = await at.look({ save: true });
  assert.equal(second.target_id, "TARGET");
  assert.deepEqual(second.since_last_look.classes, [
    { class: "Cart", more: 4 },
  ]);
  assert.equal(second.since_last_look.listeners, 2);
  assert.deepEqual(second.since_last_look.detached, []);

  at.load();
  assert.ok(!("since_last_look" in (await at.look())));
});

test("frames in the page's process are counted, and those that are not are told of", async () => {
  const at = await pageOf({
    [PAGE]: { objects: carts(2) },
    INNER: { objects: [new Line(), new Cart()], url: `${SITE}/inner` },
    BROKEN: { objects: [], url: `${SITE}/broken`, tools: [1, 2, 3, 4, 5] },
  });
  const told = await at.look();
  assert.deepEqual(told.classes, [
    { class: "Cart", count: 3 },
    { class: "Line", count: 1 },
  ]);
  assert.equal(told.frames_not_counted, 1);
  assert.ok(!("objects_not_counted" in told));
  // With one that could not be counted, no class is known to have grown.
  const { since_last_look: since } = await at.look();
  assert.ok(!("classes" in since));
  assert.equal(since.nodes, 0);
});

test("of more frames than are counted, those that come to be for others that went are not new", async () => {
  const frames = Array.from({ length: 25 }, (_, i) => "FRAME" + i);
  const documents = { [PAGE]: { objects: carts(2) } };
  for (const id of frames) {
    documents[id] = { objects: carts(100), url: `${SITE}/${id}` };
  }
  const at = await pageOf(documents);
  const first = await at.look();
  assert.ok(first.frames_not_counted > 0, JSON.stringify(first));
  assert.ok(first.classes[0].count > 1000);
  delete documents.FRAME0;
  at.event("Runtime.executionContextDestroyed", { executionContextId: 2 });
  const { since_last_look: since } = await at.look();
  assert.ok(
    !("classes" in since) && !("detached" in since),
    JSON.stringify(since),
  );
});

test("a frame of a blocked origin is left out", async () => {
  const at = await pageOf({
    [PAGE]: { objects: carts(2) },
    BANK: { objects: [new Line()], url: "https://bank.test/" },
  });
  const told = await at.look({
    origin_policy: { allowed: [], blocked: ["https://bank.test"] },
  });
  assert.deepEqual(told.classes, [{ class: "Cart", count: 2 }]);
  assert.equal(told.frames_not_counted, 1);
});

test("a page that has something of its own in the way is not handed its objects", async () => {
  const at = await pageOf({
    [PAGE]: {
      objects: carts(2),
      tools: [(o) => o, ...vm.runInThisContext(COUNTING_TOOLS).slice(1)],
    },
  });
  const told = await at.look();
  assert.match(told.objects_not_counted, /replaced/);
  assert.equal(told.heap_mb, 5);
  assert.ok(!("classes" in told) && !("detached" in told));
  assert.equal(told.frames_not_counted, 1);
  assert.equal(
    at.asked().filter((method) => method === "Runtime.queryObjects").length,
    1,
    "the list of them is not even made",
  );
});

test("a function that would change something ends the count, not the look", async () => {
  const at = await pageOf(
    { [PAGE]: { objects: carts(2) } },
    {
      answer: (method, params) =>
        method === "Runtime.callFunctionOn" &&
        params.functionDeclaration === listKindsFn.toString()
          ? { result: {}, exceptionDetails: { text: "Uncaught" } }
          : undefined,
    },
  );
  const told = await at.look();
  assert.match(told.objects_not_counted, /replaced/);
  assert.equal(told.nodes, 40);
});

test("a heap too large to list is told by its size", async () => {
  const at = await pageOf({ [PAGE]: { objects: carts(2) } }, { heap: 2000 });
  const told = await at.look();
  assert.equal(told.heap_mb, 2000);
  assert.match(told.objects_not_counted, /too many/);
});

test("it stays out of a measurement of the page's speed", async () => {
  const at = await pageOf({ [PAGE]: { objects: carts(2) } });
  await at.look();
  at.held().trace = {};
  const queries = () =>
    at.asked().filter((method) => method === "Runtime.queryObjects").length;
  const before = queries();
  assert.match((await at.look()).error, /being measured/);
  assert.equal(queries(), before);
});
