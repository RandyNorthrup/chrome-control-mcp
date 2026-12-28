// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
//
// Large pages: a search answered from the few elements that can have its words, what makes it a
// reading of the whole page after all, and the parts of a page Chrome puts off drawing.
//
// Where the words are is found in the page itself, and tests/e2e/large_search_e2e.mjs checks that
// against a real Chrome.

import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";

import { loadWorker, workerSource } from "./extension_harness.mjs";
import { open, plain, treeOf } from "./frames_model.mjs";

const lib = loadWorker([
  "ALWAYS_DRAWN",
  "DRAWN_FOR_READING",
  "NAME_SCAN_LIMITS",
  "SHOWN_TEXT_CHARS",
  "SNAPSHOT_STYLES",
  "buildInvisibleSet",
  "framesWithParts",
  "lacksText",
  "searchPhrases",
  "sparseSnapshot",
  "uncoverSource",
  "untilDrawnFn",
  "withoutFolds",
]);

// -- a search answered from part of a page ----------------------------------------------------------

test("a search says what it is after, or is one for the whole page", () => {
  const phrases = (args) => plain(lib.searchPhrases(args));
  assert.deepEqual(phrases({ words: [["open", "17"]] }), [
    { words: ["open", "17"] },
  ]);
  assert.deepEqual(
    phrases({
      words: [["open"], ["save"], ["go"]],
      names: [["open"], ["save", "the save"], []],
    }),
    [
      { words: ["open"], name: "open" },
      { words: ["save"], name: "save", unless: "the save" },
      { words: ["go"] },
    ],
  );
  // Names that are no list are no names.
  assert.deepEqual(phrases({ words: [["open"]], names: ["open"] }), [
    { words: ["open"] },
  ]);
  for (const words of [
    undefined,
    null,
    "open",
    [],
    [[]],
    [["open"], []],
    [["open", ""]],
    [["open", 17]],
    ["open"],
    Array.from({ length: 21 }, () => ["open"]),
  ]) {
    assert.equal(lib.searchPhrases({ words }), null, JSON.stringify(words));
  }
  assert.equal(lib.searchPhrases(undefined), null);
});

test("what the page tells of a node is put as Chrome's own capture has it", () => {
  const styles = Array.from(lib.SNAPSHOT_STYLES, () => "auto");
  const { strings, documents } = plain(
    lib.sparseSnapshot(
      [
        { p: -1, t: 9, n: "#document", b: [0, 0, 1000, 700] },
        { p: 0, t: 1, n: "BUTTON", b: [1, 2, 3, 4], s: styles, c: true },
        { p: 1, t: 3, n: "#text", b: null },
        { p: 0, t: 1, n: "A", b: null, a: ["href", "/x", "title", ""] },
      ],
      [10, 11, 12, 13],
    ),
  );
  const [{ nodes, layout }] = documents;
  const said = (list) => list.map((at) => strings[at]);
  assert.equal(new Set(strings).size, strings.length);
  assert.deepEqual(nodes.backendNodeId, [10, 11, 12, 13]);
  assert.deepEqual(nodes.parentIndex, [-1, 0, 1, 0]);
  assert.deepEqual(nodes.nodeType, [9, 1, 3, 1]);
  assert.deepEqual(said(nodes.nodeName), [
    ...["#document", "BUTTON", "#text", "A"],
  ]);
  assert.deepEqual(said(nodes.attributes[3]), ["href", "/x", "title", ""]);
  assert.deepEqual(nodes.isClickable.index, [1]);
  assert.deepEqual(layout.nodeIndex, [0, 1]);
  assert.deepEqual(layout.bounds[1], [1, 2, 3, 4]);
  assert.deepEqual(said(layout.styles[1]), styles);
});

test("a control is only told of with as much of its text as it is called by", () => {
  const long = "x".repeat(lib.SHOWN_TEXT_CHARS);
  const control = { interactable: true, depth: 0, backendNodeId: 1 };
  const text = (name, more = {}) => {
    const { depth = 1, ...rest } = more;
    return { role: "statictext", name, depth, backendNodeId: 9, ...rest };
  };
  const lacks = (records, brief = [1]) =>
    lib.lacksText(records, new Set(brief));
  assert.equal(lacks([control, text("Save")]), true);
  assert.equal(lacks([control, text("Save")], []), false); // it has no more
  assert.equal(lacks([control, text(long)]), false);
  assert.equal(
    lacks([control, text(long.slice(60)), text(long.slice(60))]),
    false,
  );
  assert.equal(lacks([control, text(long, { invisible: true })]), true);
  // Nor does the text of a control in it count, or of what stands beside it.
  const inner = { interactable: true, depth: 1, backendNodeId: 2 };
  assert.equal(lacks([control, inner, text(long, { depth: 2 })]), true);
  assert.equal(lacks([control, text(long, { depth: 0 })]), true);
  // What the page stands on is no control.
  assert.equal(lacks([{ ...control, ground: true }, text("Save")]), false);
});

// Whether Chrome gives a node no place in the tree, though it tells what is in it.
const placeless = ({ role }) => role.value === "none";

// A page of @p elements elements with one button, whose page and Chrome answer a search by words.
// @p facts changes what the page says of itself, and @p drawn what Chrome does of what is in it.
async function large({
  elements = 5000,
  facts = {},
  counted = 7,
  says,
  drawn = (nodes) => nodes,
} = {}) {
  const scans = [];
  const b = await open(
    { id: "MAIN", url: "https://large.test/", says: says || "Main" },
    {
      run: (_id, expression) =>
        expression === "document.getElementsByTagName('*').length"
          ? elements
          : undefined,
      scan: (doc, { expression }) => {
        scans.push(expression.slice(expression.lastIndexOf("})(") + 3));
        const box = [10, 10, 100, 20];
        const all = { f: true, s: Array.from(lib.SNAPSHOT_STYLES, () => "") };
        const found = [
          { p: -1, t: 9, n: "#document", k: 3, r: 3, b: [0, 0, 1, 1], ...all },
          { p: 0, t: 1, n: "HTML", k: 2, r: 2, b: [0, 0, 9, 9], ...all },
          { p: 1, t: 1, n: "BUTTON", k: 1, r: 1, b: box, a: [], ...all },
        ];
        const { document, html, button } = doc.numbers;
        const said = { found, counted: 7, places: 1, exactly: [], apart: [] };
        return {
          result: {
            deepSerializedValue: {
              type: "object",
              value: [
                [
                  "facts",
                  { value: JSON.stringify({ elements, ...said, ...facts }) },
                ],
                [
                  "nodes",
                  {
                    value: [document, html, button].map((backendNodeId, i) => ({
                      type: "node",
                      weakLocalObjectReference: i,
                      value: { backendNodeId },
                    })),
                  },
                ],
              ],
            },
          },
        };
      },
      cdp: (method, params, _session, docs) => {
        switch (method) {
          case "DOM.performSearch":
            return { searchId: "s", resultCount: counted };
          case "Accessibility.getPartialAXTree":
            return {
              nodes: drawn(treeOf(docs[0]).nodes).filter(
                (node) => node.backendDOMNodeId === params.backendNodeId,
              ),
            };
          case "Accessibility.queryAXTree": {
            const nodes = drawn(treeOf(docs[0]).nodes);
            const under = (node) => [
              node,
              ...node.childIds.flatMap((id) =>
                nodes.filter(({ nodeId }) => nodeId === id).flatMap(under),
              ),
            ];
            const from = nodes.filter(
              (node) => node.backendDOMNodeId === params.backendNodeId,
            );
            return { nodes: from.some(placeless) ? [] : from.flatMap(under) };
          }
          case "DOM.resolveNode":
            return { object: { objectId: "node" } };
          case "DOMDebugger.getEventListeners":
            return { listeners: [] };
          default:
            return undefined;
        }
      },
    },
  );
  const search = async (args = {}) => {
    const before = b.calls.cdp.length;
    scans.length = 0;
    const reply = await b.tool("snapshot", {
      words: [["main"]],
      max_nodes: 50000,
      ...args,
    });
    const asked = b.calls.cdp.slice(before).map(({ method }) => method);
    return {
      reply,
      asked,
      scans: [...scans],
      whole: asked.includes("DOMSnapshot.captureSnapshot"),
    };
  };
  return { ...b, search };
}

const named = ({ nodes }) =>
  nodes.filter(({ role }) => role === "button").map(({ name }) => name);

test("a search of a large page is answered from the elements that can have its words", async () => {
  const b = await large({ facts: { exactly: [0] } });
  const { reply, asked, scans, whole } = await b.search({
    names: [["main", "the main"]],
  });
  assert.equal(whole, false);
  assert.ok(!asked.includes("Accessibility.getFullAXTree"), asked.join());
  assert.equal(reply.partial, true);
  assert.deepEqual(reply.exact, [0]);
  assert.deepEqual(named(reply), ["Main"]);
  const [, , button] = reply.nodes;
  assert.equal(button?.offscreen ?? false, false);
  // The page is told what is looked for, and how much is too much.
  assert.equal(scans.length, 1);
  const [phrases] = JSON.parse(`[${scans[0].slice(0, -1)}]`);
  assert.deepEqual(phrases, [
    { words: ["main"], name: "main", unless: "the main" },
  ]);
  // Without words it is read whole, and says nothing of a part.
  const all = await b.search({ words: undefined });
  assert.equal(all.whole, true);
  assert.equal(all.reply.partial, undefined);
  assert.deepEqual(named(all.reply), ["Main"]);
});

test("a small page is read whole, without being asked where the words are", async () => {
  const b = await large({ elements: lib.NAME_SCAN_LIMITS.minElements - 1 });
  const { reply, scans, whole } = await b.search();
  assert.equal(whole, true);
  assert.deepEqual(scans, []);
  assert.equal(reply.partial, undefined);
});

test("a page that cannot vouch for a search by words is read whole for it", async () => {
  const about = { why: "names only Chrome can tell", found: undefined };
  for (const [what, page, again] of [
    ["the page says why", { facts: about }, 0],
    [
      "too many places",
      { facts: { why: "too many places", found: undefined } },
      1,
    ],
    ["Chrome counts more than the page can see", { counted: 9 }, 0],
    ["a frame no one can look into", { facts: { apart: [2] } }, 1],
  ]) {
    const b = await large(page);
    const first = await b.search();
    assert.equal(first.whole, true, what);
    assert.equal(first.reply.partial, undefined, what);
    assert.deepEqual(named(first.reply), ["Main"], what);
    assert.equal(first.scans.length, 1, what);
    // What is about the page and not about the words is not asked again at once.
    b.docs[0].changes += 1;
    assert.equal((await b.search()).scans.length, again, what);
  }
});

test("what Chrome draws in an element is learned from whichever node has it", async () => {
  const drawn = (role, has) => (nodes) => {
    const [page, button, ...rest] = nodes;
    const part = {
      ...button,
      role: { value: "generic" },
      name: { value: "" },
      nodeId: "90",
      backendDOMNodeId: 990,
      childIds: ["91"],
    };
    const text = { ...part, nodeId: "91", backendDOMNodeId: 991, childIds: [] };
    return [
      { ...page, childIds: [...page.childIds, "90"] },
      { ...button, role: { value: role }, childIds: ["90"] },
      ...rest,
      ...(has ? [part, text] : []),
    ];
  };
  const asks = async (role, has) => {
    const b = await large({ drawn: drawn(role, has) });
    const { whole } = await b.search();
    const { document, button } = b.docs[0].numbers;
    const names = new Map([
      [document, "page"],
      [button, "button"],
    ]);
    const asked = b.calls.cdp
      .filter(({ method }) => method === "Accessibility.queryAXTree")
      .map(({ params }) => names.get(params.backendNodeId));
    return { whole, asked };
  };
  assert.deepEqual(await asks("button", true), {
    whole: false,
    asked: ["page", "button"],
  });
  // One with no place in the tree is described by what holds it.
  assert.deepEqual(await asks("none", true), {
    whole: false,
    asked: ["page", "button"],
  });
  // What nobody can tell of is not left out in silence.
  for (const role of ["button", "none"]) {
    assert.equal((await asks(role, false)).whole, true, role);
  }
});

// Enabled, it makes Chrome keep the tree while pages load, and these fail without it.
test("no page pays for its accessibility tree before it is asked for", async () => {
  assert.doesNotMatch(
    workerSource,
    /Accessibility\.(?:enable|getRootAXNode|getChildAXNodes|getAXNodeAndAncestors)/,
  );
  const b = await large();
  assert.ok(b.calls.cdp.some(({ method }) => method === "DOM.enable"));
  assert.ok(
    !b.calls.cdp.some(({ method }) => method === "Accessibility.enable"),
  );
});

// -- what a page has not drawn ----------------------------------------------------------------------

// A capture of a page, each element [tag, parent's place, its styles that matter, its attributes].
function capture(...elements) {
  const strings = [];
  const at = (text) => {
    if (!strings.includes(text)) {
      strings.push(text);
    }
    return strings.indexOf(text);
  };
  const usual = { display: "block", "content-visibility": "visible" };
  const styles = elements.map(([, , look]) =>
    Array.from(lib.SNAPSHOT_STYLES, (name) =>
      at({ ...usual, ...look }[name] ?? ""),
    ),
  );
  return {
    strings,
    documents: [
      {
        frameId: at("FRAME"),
        nodes: {
          nodeName: elements.map(([tag]) => at(tag)),
          parentIndex: elements.map(([, parent]) => parent),
          attributes: elements.map(([, , , list = []]) => list.map(at)),
        },
        layout: {
          nodeIndex: elements.map((_e, i) => i),
          bounds: elements.map((_e, i) => [i, i, 10, 10]),
          styles,
        },
      },
    ],
  };
}
const laidOut = (snapshot) => {
  const [{ layout }] = plain(lib.withoutFolds(snapshot)).documents;
  assert.equal(layout.bounds.length, layout.nodeIndex.length);
  assert.equal(layout.styles.length, layout.nodeIndex.length);
  assert.deepEqual(
    layout.bounds.map(([x]) => x),
    layout.nodeIndex,
  );
  return layout.nodeIndex;
};

test("what is folded away has no place on the page, though Chrome may give it one", () => {
  const page = (...elements) => capture(["#document", -1], ...elements);
  // A closed <details> shows its first summary and nothing else; an open one all of it.
  const details = (attribute) =>
    page(
      ["DETAILS", 0, {}, attribute],
      ["SUMMARY", 1],
      ["B", 2],
      ["P", 1],
      ["B", 4],
      ["SUMMARY", 1],
      ["P", 0],
    );
  assert.deepEqual(laidOut(details(["class", "open"])), [0, 1, 2, 3, 7]);
  assert.deepEqual(laidOut(details(["open", ""])), [0, 1, 2, 3, 4, 5, 6, 7]);
  // One before its summary is folded away as well.
  assert.deepEqual(
    laidOut(page(["DETAILS", 0], ["P", 1], ["SUMMARY", 1], ["B", 3])),
    [0, 1, 3, 4],
  );
  // What content-visibility hides is, where it has a say; what it puts off is not for this to tell.
  const hidden = (display, value = "hidden") =>
    page(["DIV", 0, { display, "content-visibility": value }], ["B", 1]);
  for (const display of ["block", "inline-block", "flex", "table-cell"]) {
    assert.deepEqual(laidOut(hidden(display)), [0, 1], display);
  }
  for (const display of [
    ...["inline", "contents", "table", "inline-table", "table-row", "ruby"],
    ...["table-row-group", "table-caption", "ruby-text", "inline list-item"],
  ]) {
    assert.deepEqual(laidOut(hidden(display)), [0, 1, 2], display);
  }
  assert.deepEqual(laidOut(hidden("block", "auto")), [0, 1, 2]);
  assert.deepEqual(laidOut(hidden("block", "visible")), [0, 1, 2]);
  for (const nothing of [undefined, null, {}, { documents: [] }]) {
    assert.equal(lib.withoutFolds(nothing), nothing);
  }
});

test("a closed <details> that a page has show what it holds is known by Chrome's tree", () => {
  // <details>(<summary>(b) p(<details>(<summary> b)) p), each with its number as its backendNodeId.
  const nested = () => {
    const page = capture(
      ["#document", -1],
      ["DETAILS", 0],
      ["SUMMARY", 1],
      ["B", 2],
      ["P", 1],
      ["DETAILS", 4],
      ["SUMMARY", 5],
      ["B", 5],
      ["P", 1],
    );
    const [{ nodes }] = page.documents;
    nodes.backendNodeId = nodes.nodeName.map((_name, i) => 100 + i);
    return page;
  };
  const tree = (...ids) => ({
    nodes: [
      { nodeId: "1", backendDOMNodeId: 100 },
      ...ids.map((id) => ({ nodeId: String(id), backendDOMNodeId: id })),
    ],
  });
  const shownBy = (page, axTree) =>
    plain(lib.withoutFolds(page, axTree)).documents[0].layout.nodeIndex;
  // Its own heading says nothing of the rest.
  assert.deepEqual(shownBy(nested(), tree(101, 102, 103)), [0, 1, 2, 3]);
  assert.deepEqual(shownBy(nested(), null), [0, 1, 2, 3]);
  // One thing in it is enough. The one in it is a matter of its own.
  const outer = [0, 1, 2, 3, 4, 5, 6, 8];
  assert.deepEqual(shownBy(nested(), tree(108)), outer);
  assert.deepEqual(shownBy(nested(), tree(105, 106)), outer);
  assert.deepEqual(shownBy(nested(), tree(107)), [0, 1, 2, 3, 4, 5, 6, 7, 8]);

  // What was taken for folded before there was a tree is there again with one, and nothing is left of
  // how that was done.
  const page = nested();
  const cut = lib.withoutFolds(page);
  assert.deepEqual(shownBy(cut, tree(107)), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(plain(lib.withoutFolds(cut, tree(107))), plain(page));
  assert.deepEqual(shownBy(cut, tree(108)), outer);
  assert.deepEqual(shownBy(cut, tree()), [0, 1, 2, 3]);
});

test("a document with parts that can be put off is known by their style", () => {
  const frames = (value) =>
    plain(
      lib.framesWithParts(
        capture(["DIV", -1, { "content-visibility": value }]),
      ),
    );
  assert.deepEqual(frames("auto"), ["FRAME"]);
  assert.deepEqual(frames("visible"), []);
  assert.deepEqual(frames("hidden"), []);
  // "auto" is a word of other styles as well.
  assert.deepEqual(
    plain(lib.framesWithParts(capture(["DIV", -1, { cursor: "auto" }]))),
    [],
  );
  assert.deepEqual(plain(lib.framesWithParts(undefined)), []);
});

// A page of a few elements, for a function that runs in one. Each is { visibility, display, drawn,
// shown, box, inside }: \`drawn\` is false in a part that is put off.
function fakePage(elements, { hidden = false } = {}) {
  const made = [];
  const timers = [];
  const element = (spec) => {
    const inside = (spec.inside || []).map(element);
    const node = {
      spec,
      shadowRoot: null,
      animations: [],
      getElementsByTagName: () =>
        inside.flatMap((each) => [each, ...each.getElementsByTagName("*")]),
      checkVisibility: (options) =>
        spec.shown !== false &&
        !(options && options.contentVisibilityAuto && spec.drawn === false),
      getBoundingClientRect: () => {
        const drawn = node.animations.some(({ canceled }) => !canceled);
        const [left, top, width, height] = (drawn && spec.once) ||
          spec.box || [0, 5000, 100, 50];
        const [right, bottom] = [left + width, top + height];
        return { left, top, right, bottom, width, height };
      },
      animate(frames, options) {
        const animation = {
          frames,
          options,
          effect: { target: node },
          paused: false,
          canceled: false,
          pause() {
            this.paused = true;
          },
          cancel() {
            this.canceled = true;
          },
        };
        node.animations.push(animation);
        return animation;
      },
    };
    made.push(node);
    return node;
  };
  const tops = elements.map(element);
  const context = vm.createContext({
    document: {
      hidden,
      querySelectorAll: () =>
        tops.flatMap((each) => [each, ...each.getElementsByTagName("*")]),
    },
    innerWidth: 1000,
    innerHeight: 700,
    getComputedStyle: ({ spec }) => ({
      contentVisibility: spec.visibility || "visible",
      display: spec.display || "block",
      width: "100.5px",
      height: "auto",
      transform: spec.transform || "none",
      overflowY: spec.overflow || "visible",
      clipPath: spec.clipPath || "none",
    }),
    setTimeout: (run, ms, ...args) => timers.push({ run, ms, args }),
    requestAnimationFrame: (run) => timers.push({ run, ms: "frame", args: [] }),
  });
  // Lets the frames or the timers of @p ms that are due run, the first @p most of them.
  const pass = (ms, most = timers.length) => {
    const due = timers.filter((timer) => timer.ms === ms).slice(0, most);
    for (const timer of due) {
      timers.splice(timers.indexOf(timer), 1);
      timer.run(...timer.args);
    }
    return due.length;
  };
  return {
    tops,
    made,
    pass,
    uncover: (on) => vm.runInContext(lib.uncoverSource(on), context),
  };
}

test("parts that are put off are drawn where they are for a reading, and no others", () => {
  const off = { drawn: false };
  const page = fakePage([
    { visibility: "auto", inside: [off] },
    { visibility: "auto", inside: [{}] }, // drawn as it is
    { visibility: "auto", inside: [{ shown: false, inside: [off] }] }, // display: contents
    { visibility: "auto", inside: [{ shown: false, inside: [{}] }] },
    { visibility: "auto", inside: [] }, // text alone, of which nothing tells
    { visibility: "auto", display: "inline", inside: [off] },
    { visibility: "auto", display: "table-row", inside: [off] },
    { visibility: "auto", shown: false, inside: [off] },
    { visibility: "hidden", inside: [off] },
    { inside: [off] },
    {
      visibility: "auto",
      transform: "matrix(1, 0, 0, 1, 5, 5)",
      inside: [off],
    },
  ]);
  assert.equal(page.uncover(true), 4);
  const animated = page.tops.map(({ animations }) => animations.length);
  assert.deepEqual(animated, [1, 0, 1, 0, 1, 0, 0, 0, 0, 0, 1]);
  const [{ frames, options, paused }] = page.tops[0].animations;
  assert.deepEqual(plain(frames[0]), plain(frames[1]));
  assert.deepEqual(plain(frames[0]), {
    contentVisibility: "visible",
    width: `${100.5 + 1 / 128}px`,
    height: "auto",
    overflow: "hidden",
    transform: "translate(0)",
  });
  assert.equal(options.fill, "both");
  assert.equal(paused, true);
  assert.equal(
    page.tops[10].animations[0].frames[0].transform,
    "matrix(1, 0, 0, 1, 5, 5)",
  );
  // Off the screen there is nothing to wait for.
  assert.equal(page.uncover(false), 0);
  const all = () => page.made.flatMap(({ animations }) => animations);
  assert.ok(all().every(({ canceled }) => canceled));
  assert.equal(page.uncover(false), 0);
});

test("a part with no size until it is drawn is told from one folded for good", () => {
  const none = [0, 5000, 100, 0];
  const part = (spec) => ({ visibility: "auto", box: none, ...spec });
  const page = fakePage([
    part(),
    part({ overflow: "hidden", once: [0, 5000, 100, 80] }),
    part({ overflow: "hidden" }),
    part({ clipPath: "circle(0px)" }),
    part({ box: [0, 5000, 100, 50] }),
  ]);
  assert.equal(page.uncover(true), 5);
  // Those that cut off what does not fit are drawn once to find out, and put back before the rest.
  assert.deepEqual(
    page.tops.map(({ animations }) => animations.length),
    [1, 2, 2, 1, 1],
  );
  const shapes = page.tops.map(({ animations }) => {
    const [{ clipPath }] = animations.at(-1).frames;
    assert.equal(animations.at(-1).canceled, false);
    assert.ok(animations.slice(0, -1).every(({ canceled }) => canceled));
    return clipPath;
  });
  const { DRAWN_FOR_READING: shape } = lib;
  assert.deepEqual(shapes, [shape, shape, undefined, undefined, undefined]);
  // That shape is how a reading knows that its words are there to be seen.
  const texts = (look) => {
    const { strings, documents } = capture(
      ["#document", -1],
      ["DIV", 0, { "overflow-y": "hidden", ...look }],
      ["#text", 1, { "font-size": "16px" }],
    );
    const [doc] = documents;
    doc.nodes.nodeType = [9, 1, 3];
    doc.nodes.backendNodeId = [1, 2, 3];
    doc.layout.bounds = [
      [0, 0, 1000, 700],
      [0, 5000, 100, 0],
      [0, 5000, 50, 20],
    ];
    return plain([...lib.buildInvisibleSet({ strings, documents })]);
  };
  assert.ok(texts({}).includes(3));
  assert.deepEqual(texts({ "clip-path": shape }), []);
});

test("a part on the screen is there again before anyone looks", async () => {
  const seen = { visibility: "auto", box: [0, 100, 100, 50], inside: [] };
  const page = fakePage([seen]);
  assert.equal(page.uncover(true), 1);
  let back = false;
  const answer = Promise.resolve(page.uncover(false)).then((value) => {
    back = true;
    return value;
  });
  await Promise.resolve();
  assert.equal(back, false);
  assert.equal(page.pass("frame"), 1);
  assert.equal(page.pass(0), 1);
  assert.equal(await answer, 0);
  // A tab that shows no frames is not waited for, and one that owes it is not for long.
  const unseen = fakePage([seen], { hidden: true });
  unseen.uncover(true);
  assert.equal(unseen.uncover(false), 0);
  const slow = fakePage([seen]);
  slow.uncover(true);
  const waited = slow.uncover(false);
  assert.equal(slow.pass(100), 1);
  assert.equal(await waited, 0);
});

test("nothing stays uncovered when nobody comes back for it", () => {
  const page = fakePage([{ visibility: "auto", inside: [{ drawn: false }] }]);
  page.uncover(true);
  const [first] = page.tops[0].animations;
  // Asked for again before that: the first one's time says nothing of the second.
  page.uncover(true);
  assert.equal(first.canceled, true);
  const [, second] = page.tops[0].animations;
  assert.equal(page.pass(30000, 1), 1);
  assert.equal(second.canceled, false);
  assert.equal(page.pass(30000), 1);
  assert.equal(second.canceled, true);
});

test("an element in a part that is put off is waited for until it is drawn", async () => {
  const wait = (element, ms) => {
    const run = vm.runInThisContext(`(${lib.untilDrawnFn})`);
    return run.call(element, ms);
  };
  const { requestAnimationFrame: had } = globalThis;
  globalThis.requestAnimationFrame = (run) => setTimeout(run, 16);
  try {
    const started = performance.now();
    const drawnAfter = (ms) => ({
      checkVisibility: (options) =>
        !options || performance.now() - started >= ms,
    });
    assert.equal(await wait(drawnAfter(0), 1000), true);
    assert.equal(await wait(drawnAfter(60), 1000), true);
    assert.ok(performance.now() - started < 500);
    assert.equal(await wait(drawnAfter(10000), 40), false);
    // One that is not there at all never will be.
    const gone = { checkVisibility: () => false };
    const asked = performance.now();
    assert.equal(await wait(gone, 1000), false);
    assert.ok(performance.now() - asked < 500);
  } finally {
    globalThis.requestAnimationFrame = had;
  }
});
