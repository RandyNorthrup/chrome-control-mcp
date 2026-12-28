// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
//
// A page with frames in it, as Chrome tells of one: some in the page's process, some of other sites, and
// frames in both. For the suites about frames.
//
// Chrome gives their layout with the page's, in coordinates of their own, and their accessibility
// trees, their script contexts and their place in the frame tree each in another way. The model
// below keeps to those ways: a question put to the wrong session, frame or script context is
// answered as Chrome answers it, with the wrong document's answer or none.

import assert from "node:assert/strict";

import { attachedBrowser, command } from "./browser_model.mjs";
import { loadWorker, settle } from "./extension_harness.mjs";

export const lib = loadWorker([
  "SNAPSHOT_STYLES",
  "buildBoundsMap",
  "buildInvisibleSet",
  "filterSnapshotToFrame",
  "flattenFrameTree",
  "heldDocuments",
  "markOffscreen",
  "placedBackends",
  "pointWithin",
  "withFrameTrees",
  "withoutDeniedDocuments",
]);
export const plain = (value) => JSON.parse(JSON.stringify(value));

// -- the model ---------------------------------------------------------------------------------
//
// A document is { id, url, session, says, box, inside, shows, scrolled, ... }: `says` names the one
// button in it, `box` is where the <iframe> that holds it stands in the document around it, and
// `inside` are the documents of the frames in it. Every element has a number of its own. `words` is
// text beside the button, `look` the style of the <iframe> that holds it, and `view` the size it has
// to itself when that is not its box's.

const PAGE_BOX = [0, 0, 1000, 5000];

export function numbered(root) {
  let next = 1;
  const all = [];
  const visit = (doc, parent) => {
    doc.session ??= parent ? parent.session : "";
    doc.parent = parent;
    doc.numbers = {
      document: next++,
      html: next++,
      button: next++,
      words: next++,
    };
    doc.context = 100 + all.length;
    doc.changes ??= 0;
    all.push(doc);
    for (const child of doc.inside || []) {
      child.owner = next++;
      visit(child, doc);
    }
  };
  visit(root, null);
  return all;
}

const sameProcess = (doc) =>
  (doc.inside || []).filter((child) => child.session === doc.session);
const withInside = (doc) => [doc, ...sameProcess(doc).flatMap(withInside)];

export function layoutOf(root) {
  const strings = [];
  const intern = (text) => {
    if (!strings.includes(text)) {
      strings.push(text);
    }
    return strings.indexOf(text);
  };
  const docs = withInside(root);
  const shown = {
    opacity: "1",
    "font-size": "16px",
    "overflow-y": "visible",
    "content-visibility": "visible",
    display: "block",
  };
  const styleOf = (look) =>
    lib.SNAPSHOT_STYLES.map((name) =>
      intern({ ...shown, ...look }[name] ?? "auto"),
    );
  return {
    strings,
    documents: docs.map((doc) => {
      const [, , width, height] = doc.box || [0, 0, 1000, 700];
      const elements = [
        [doc.numbers.document, "#document", doc.view || [0, 0, width, height]],
        [doc.numbers.html, "HTML", PAGE_BOX],
        [doc.numbers.button, "BUTTON", doc.at || [10, 10, 100, 20]],
        [doc.numbers.words, "#text", doc.words ? [10, 40, 100, 20] : null],
        ...(doc.inside || []).map((child) => [
          child.owner,
          "IFRAME",
          child.box || null,
          child.look,
        ]),
      ];
      const types = { "#document": 9, "#text": 3 };
      const laidOut = elements.flatMap(([, , box], i) => (box ? [i] : []));
      const held = sameProcess(doc);
      return {
        documentURL: intern(doc.captured || doc.url),
        frameId: intern(doc.id),
        scrollOffsetX: 0,
        scrollOffsetY: doc.scrolled || 0,
        nodes: {
          contentDocumentIndex: {
            index: held.map((child) =>
              elements.findIndex(([id]) => id === child.owner),
            ),
            value: held.map((child) => docs.indexOf(child)),
          },
          backendNodeId: elements.map(([id]) => id),
          parentIndex: elements.map((_e, i) => Math.min(i, 2) - 1),
          nodeType: elements.map(([, tag]) => types[tag] || 1),
          nodeName: elements.map(([, tag]) => intern(tag)),
          attributes: elements.map(() => []),
        },
        layout: {
          nodeIndex: laidOut,
          bounds: laidOut.map((i) => elements[i][2]),
          styles: laidOut.map((i) => styleOf(elements[i][3])),
        },
      };
    }),
  };
}

// One document's accessibility tree. Every document numbers its nodes from 1.
export function treeOf(doc) {
  const frames = (doc.inside || []).filter((child) => child.box);
  const node = (nodeId, role, name, backendDOMNodeId, childIds = []) => ({
    nodeId: String(nodeId),
    ...(nodeId === 1 ? {} : { parentId: "1" }),
    role: { value: role },
    name: { value: name },
    backendDOMNodeId,
    childIds,
  });
  return {
    nodes: [
      node(1, "RootWebArea", doc.id, doc.numbers.document, [
        "2",
        ...frames.map((_f, i) => String(i + 3)),
        ...(doc.words ? ["words"] : []),
      ]),
      node(2, "button", doc.says, doc.numbers.button),
      ...frames.map((child, i) =>
        node(i + 3, "Iframe", "to " + child.id, child.owner),
      ),
      ...(doc.words
        ? [node("words", "StaticText", doc.words, doc.numbers.words)]
        : []),
    ],
  };
}

const frameTreeOf = (doc) => ({
  frame: {
    id: doc.id,
    url: doc.url,
    ...(doc.name ? { name: doc.name } : {}),
    ...(doc.parent ? { parentId: doc.parent.id } : {}),
  },
  childFrames: sameProcess(doc).map(frameTreeOf),
});

// A held tab on @p root, and what was asked of it. `world` is the number an isolated world of a
// document has. A document that is `hung` answers nothing, one that `fails` loses the script context
// it is asked in, one that is `lost` when it is asked for its address, and one that is `restless` when
// it is to keep time. One that is `slow` takes that many milliseconds to look for text. One that
// `lies` says that it has the focus, to whoever asks it in the page's own world. A `sandboxed` one has
// no origin, and one that is `scriptless` no script context.
// `options.objectOf` names what the window or the document of a script context is known by.
// `options.silentOnHolders` is a Chrome that does not say which frame an <iframe> is in, and
// `options.late`, given what is asked of which session, says how many milliseconds that takes, or
// gives a promise that settles then, and with `options.stale` the answer is from before those.
// `options.scan` answers the question where on a large page some words can be (lib/name_scan.js).
export async function open(root, options = {}) {
  const docs = numbered(root);
  const world = (doc) => doc.context + 1000;
  const asked = [];
  const at = (session, find) =>
    docs.find((doc) => doc.session === session && find(doc));
  const top = (session) =>
    at(session, (doc) => !doc.parent || doc.parent.session !== session);
  const run = (doc, expression) => {
    const small = doc.box && (doc.box[2] < 10 || doc.box[3] < 10);
    asked.push([doc.id, expression]);
    if (expression.includes("earlierRequestsFn")) {
      return JSON.stringify({ url: doc.url, whole: true, made: [] });
    }
    if (expression.includes("devicePixelRatio")) {
      const counted = { count: doc.changes, styleCount: 0 };
      const view = { dpr: 1, sx: 0, sy: 0, iw: 1000, ih: 700 };
      const pinch = { vs: 1, vl: 0, vt: 0 };
      return { href: doc.url, title: doc.id, ...view, ...pinch, ...counted };
    }
    if (expression.includes("__chrome_control_mcp_changes__")) {
      if (small && expression.includes("innerWidth<")) {
        return null;
      }
      doc.uncounted &&= !expression.includes("MutationObserver");
      if (doc.uncounted) {
        return { missing: true };
      }
      return {
        count: doc.changes,
        styleCount: 0,
        quietMs: doc.quiet ? doc.quiet() : 1000,
        elements: doc.elements ?? 10,
        focusId: doc.focus ? 1 : 0,
        focus: doc.focus ? { role: "textbox", name: doc.focus } : null,
        hasFocus: Boolean(doc.focus),
        focusInside: false,
      };
    }
    if (/matched: ?false/.test(expression)) {
      const [, needle, selector] = /\)\("([^"]+)",\w+,\w+,(null|".*?"),/.exec(
        expression,
      );
      const passed = small && expression.includes("innerWidth<");
      return {
        matched: !passed && selector === "null" && doc.says.includes(needle),
      };
    }
    if (expression.startsWith("document.hasFocus()")) {
      return Boolean(doc.focus || doc.lies);
    }
    if (expression.includes("document.activeElement;")) {
      const inside = docs.some((each) => each.focus && each !== doc);
      const tag = doc.focus || doc.lies ? "input" : inside ? "iframe" : "body";
      return { tag, id: doc.focus || "", name: "", type: "" };
    }
    if (expression.includes("location.href || ''")) {
      if (doc.lost === "mute") {
        return undefined;
      }
      if (doc.lost) {
        throw new Error("Cannot find context with specified id");
      }
      return doc.url;
    }
    if (expression === "[0,0,innerWidth,innerHeight]") {
      return [0, 0, doc.box[2] * 2, doc.box[3] * 2];
    }
    return options.run ? options.run(doc.id, expression) : undefined;
  };
  // The element a document's focus is in: a frame, when that or one inside it has it.
  const focusIn = (doc) => {
    const has = (each) => each.focus || (each.inside || []).some(has);
    const child = doc.focus ? undefined : (doc.inside || []).find(has);
    return child
      ? { className: "HTMLIFrameElement", objectId: "holds " + child.id }
      : { className: "HTMLElement", objectId: "element" };
  };
  const b = await attachedBrowser("100", {
    exported: ["setCurrentTab", "tabStateOf", "holdTab"],
    live: "sessions",
    ...options,
    cdp: (_tabId, method, params, session = "") => {
      if (session && top(session).hung) {
        return until(() => !top(session).hung).then(() =>
          answered(method, params, session),
        );
      }
      const wait = options.late ? options.late(method, session, params) : 0;
      if (wait && options.stale) {
        return later(wait, answered(method, params, session));
      }
      return wait
        ? Promise.resolve(wait > 0 ? later(wait) : wait).then(() =>
            answered(method, params, session),
          )
        : answered(method, params, session);
    },
  });
  function answered(method, params, session) {
    switch (method) {
      case "DOMSnapshot.captureSnapshot":
        return layoutOf(top(session));
      case "Accessibility.getFullAXTree": {
        const doc = params.frameId
          ? at(session, (each) => each.id === params.frameId)
          : top(session);
        if (!doc) {
          throw new Error("Frame with the given frameId is not found.");
        }
        // A frame that went to its next page between the two reads.
        return treeOf(
          doc.moved
            ? { ...doc, numbers: { document: 900, html: 901, button: 902 } }
            : doc,
        );
      }
      case "Page.getFrameTree":
        return { frameTree: frameTreeOf(top(session)) };
      case "Page.createIsolatedWorld": {
        const doc = at(session, (each) => each.id === params.frameId);
        event(
          "Runtime.executionContextCreated",
          {
            context: {
              id: world(doc),
              name: params.worldName,
              origin: "",
              auxData: { isDefault: false, frameId: doc.id },
            },
          },
          session,
        );
        return { executionContextId: world(doc) };
      }
      case "DOM.getFrameOwner": {
        const doc = docs.find((each) => each.id === params.frameId);
        if (!doc || !doc.parent || doc.parent.session !== session) {
          throw new Error("Frame with the given id was not found.");
        }
        return { backendNodeId: doc.owner };
      }
      case "Runtime.evaluate": {
        const doc =
          params.contextId === undefined
            ? top(session)
            : at(
                session,
                (each) =>
                  each.context === params.contextId ||
                  world(each) === params.contextId,
              );
        if (!doc) {
          throw new Error("Cannot find context with specified id");
        }
        if (params.serializationOptions) {
          return options.scan ? options.scan(doc, params) : { result: {} };
        }
        if (params.awaitPromise) {
          if (doc.restless) {
            throw new Error("Execution context was destroyed.");
          }
          const wait = /setTimeout\(done, (\d+)\)/.exec(params.expression);
          if (wait) {
            return later(Number(wait[1]), { result: {} });
          }
          const pause = /\)\((\d+),(\d+),(\d+|null)\)$/.exec(params.expression);
          return pause
            ? pauseIn(doc, ...pause.slice(1).map((arg) => JSON.parse(arg)))
            : undefined;
        }
        if (/scrollX, window\.scrollY/.test(params.expression)) {
          return { result: { value: [0, 0, 0, 0] } }; // where it is scrolled to: it stays there
        }
        if (/^(?:window|document)$/.test(params.expression)) {
          const { objectOf } = options;
          const objectId = objectOf ? objectOf(session, params) : "element";
          return { result: { objectId } };
        }
        if (params.objectGroup && /activeElement/.test(params.expression)) {
          return { result: focusIn(doc) };
        }
        if (params.objectGroup && options.under) {
          const className = "HTMLIFrameElement";
          const objectId = "holds " + options.under(doc.id);
          return { result: { className, objectId } };
        }
        if (doc.fails && /matched: ?false/.test(params.expression)) {
          throw new Error("Execution context was destroyed.");
        }
        const value = run(doc, params.expression);
        const answer = value === undefined ? undefined : { result: { value } };
        return doc.slow && /matched: ?false/.test(params.expression)
          ? later(doc.slow, answer)
          : answer;
      }
      case "DOM.describeNode": {
        const [, id] = /^(?:holds|root of) (.+)$/.exec(params.objectId) || [];
        return id
          ? { node: { nodeName: "IFRAME", frameId: id } }
          : options.cdp(method, params, session, docs);
      }
      case "Runtime.callFunctionOn": {
        // An element is known by the frame it holds, or by the one it is in.
        const [, how, id] = /^(holds|in) (.+)$/.exec(params.objectId) || [];
        if (id && /this\.ownerDocument\.doc/.test(params.functionDeclaration)) {
          const inside = how === "in" ? id : byId(docs, id).parent.id;
          return { result: { objectId: "root of " + inside } };
        }
        return options.cdp
          ? options.cdp(method, params, session, docs)
          : undefined;
      }
      default:
        return options.cdp
          ? options.cdp(method, params, session, docs)
          : undefined;
    }
  }
  const tab = b.addTab({ active: false, url: root.url, title: "Page" });
  const event = (method, params, sessionId) => {
    const source = { tabId: tab.id, ...(sessionId ? { sessionId } : {}) };
    b.fire("debugger.onEvent", source, method, params);
    // Every script context of a document goes with it, ours as well.
    if (method === "Runtime.executionContextDestroyed") {
      const { executionContextId: id } = params;
      const ours = { executionContextId: world({ context: id }) };
      b.fire("debugger.onEvent", source, method, ours);
    }
  };
  const context = (doc) =>
    doc.scriptless ||
    event(
      "Runtime.executionContextCreated",
      {
        context: {
          id: doc.context,
          origin: doc.sandboxed ? "://" : new URL(doc.url).origin,
          auxData: { isDefault: true, frameId: doc.id },
        },
      },
      doc.session,
    );
  b.worker.setCurrentTab(b.session, b.copy(tab));
  await settle();
  const tool = async (cmd, args = {}) => {
    const reply = await command(b.port, cmd, { tab_id: tab.id, ...args });
    return reply.type === "error"
      ? { error: reply.error }
      : plain(reply.payload);
  };
  await tool("snapshot");
  const attach = (doc) =>
    event(
      "Target.attachedToTarget",
      {
        sessionId: doc.session,
        targetInfo: {
          type: "iframe",
          targetId: doc.id,
          url: doc.url,
          ...(options.silentOnHolders ? {} : { parentFrameId: doc.parent.id }),
        },
      },
      doc.parent.session,
    );
  for (const doc of docs) {
    if (doc.parent && doc.parent.session !== doc.session) {
      attach(doc);
    }
    context(doc);
  }
  await settle();
  asked.length = 0;
  return { ...b, tab, docs, tool, event, context, attach, asked };
}

// What the page itself has to answer, and cannot while it is busy.
export const ASKS_PAGE = /^(?:Page\.getF|Runtime|DOM|Accessibility)/;
export const later = (ms, value) =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(value), ms);
    // What takes that long is not to be waited for by a test, nor by the run once they are done.
    if (ms >= 10000) {
      timer.unref();
    }
  });
// A pause in @p doc: @p ms long, or until the count of its changes is not @p seen any more, if that is
// sooner, but @p rest at the least (awaitChangeFn). One in a document with `lasting` set takes that long, whatever it was to.
async function pauseIn(doc, ms, rest, seen) {
  const stands = () => (doc.uncounted ? null : doc.changes);
  const from = seen ?? stands();
  const began = Date.now();
  const passed = () => Date.now() - began;
  const most = doc.lasting || ms;
  while (passed() < most && (passed() < rest || stands() === from)) {
    await later(1);
  }
  const total = stands();
  return { result: { value: { total, changed: total !== from } } };
}
export const byId = (docs, id) => docs.find((doc) => doc.id === id);
// The frame @p id of a page goes to @p url, in the process it is in, and Chrome says so. What it held
// goes with every script context of it.
export function goes(b, id, url) {
  const doc = byId(b.docs, id);
  const { session } = doc;
  const executionContextId = doc.context;
  b.event("Runtime.executionContextDestroyed", { executionContextId }, session);
  doc.url = url;
  doc.context += 10000;
  const frame = { id, parentId: doc.parent.id, url };
  b.event("Page.frameNavigated", { frame }, session);
  b.context(doc);
}
// The frame @p id of a page is taken out of it, and Chrome says so.
export function leaves(b, id) {
  const doc = byId(b.docs, id);
  const { session } = doc;
  const executionContextId = doc.context;
  b.event("Runtime.executionContextDestroyed", { executionContextId }, session);
  doc.parent.inside.splice(doc.parent.inside.indexOf(doc), 1);
  b.docs.splice(b.docs.indexOf(doc), 1);
  const params = { frameId: id, reason: "remove" };
  b.event("Page.frameDetached", params, session);
}
// Cases that have a browser each, and time to wait out, are gone through side by side.
export const sideBySide = (cases, check) => Promise.all(cases.map(check));
// Settles once @p holds does, and keeps nothing running for it.
export const until = (holds) =>
  new Promise((resolve) => {
    const look = setInterval(() => {
      if (holds()) {
        clearInterval(look);
        resolve();
      }
    }, 10);
    look.unref();
  });

export const SITE = "https://shop.test";
export const buttons = (nodes) =>
  nodes
    .filter((node) => node.role === "button")
    .map((node) => node.name + (node.offscreen ? " (off)" : ""));

// The page, with a frame of its origin that holds another, one of its site far below, one that is
// not shown, one a pixel wide, and one of another site that holds one of that site.
export const shop = () => ({
  id: "MAIN",
  url: `${SITE}/`,
  says: "Main",
  inside: [
    {
      id: "NEAR",
      url: `${SITE}/near`,
      says: "Near",
      box: [0, 100, 400, 300],
      inside: [
        {
          id: "DEEP",
          url: `https://sub.shop.test/deep`,
          says: "Deep",
          box: [0, 50, 200, 100],
        },
      ],
    },
    {
      id: "FAR",
      url: `https://sub.shop.test/far`,
      says: "Far",
      box: [0, 4000, 400, 300],
    },
    { id: "UNSEEN", url: `${SITE}/unseen`, says: "Unseen", box: null },
    { id: "SPECK", url: `${SITE}/speck`, says: "Speck", box: [0, 0, 5, 5] },
    {
      id: "OTHER",
      session: "other",
      url: "https://pay.test/",
      says: "Other",
      box: [0, 500, 400, 300],
      inside: [
        {
          id: "INNER",
          url: "https://sub.pay.test/inner",
          says: "Inner",
          box: [0, 50, 200, 100],
        },
      ],
    },
  ],
});

export const PAY = { blocked: ["https://pay.test"] };

export const UNRELATED = { blocked: ["https://unrelated.test"] };

// A request of a document, from `doc` when that is still in its frame, as Chrome tells of it.
export function request(
  b,
  id,
  url,
  { frameId, session, documentURL },
  more = {},
) {
  const say = (method, params) =>
    b.event("Network." + method, { requestId: id, ...params }, session);
  say("requestWillBeSent", {
    type: "Fetch",
    frameId,
    documentURL,
    request: { method: "GET", url, headers: {} },
  });
  say("responseReceived", {
    type: "Fetch",
    frameId,
    response: { status: 200, mimeType: "text/plain", headers: {}, ...more },
  });
}

// Press a key that has @p effect on the model, and say what the reply said of it.
export async function press(root, effect, args = {}) {
  let b = null;
  b = await open(root, {
    cdp: (method, params, _session, docs) => {
      if (method === "Input.dispatchKeyEvent" && params.type === "keyUp") {
        effect(Object.fromEntries(docs.map((doc) => [doc.id, doc])), b);
      }
      return undefined;
    },
  });
  const { changes, focus, error } = await b.tool("pressKey", {
    keys: "Escape",
    ...args,
  });
  assert.equal(error, undefined);
  return { ...changes, went: focus };
}

// The page with what input needs answered, and the input each session was sent.
export async function acting(options = {}) {
  const sent = [];
  const quad = [10, 10, 110, 10, 110, 30, 10, 30];
  const still = { offsetX: 0, offsetY: 0, scrollX: 0, scrollY: 0 };
  const size = { width: 1000, height: 700, scale: 1, dpr: 1 };
  const view = { ok: true, ...size, ...still };
  const b = await open(shop(), {
    ...options,
    cdp: (method, params, session, docs) => {
      switch (method) {
        case "DOM.resolveNode":
          return { object: { objectId: "element" } };
        case "DOM.getBoxModel":
          return { model: { content: quad, border: quad } };
        case "DOM.getNodeForLocation":
          return { backendNodeId: byId(docs, "OTHER").numbers.button };
        case "Runtime.callFunctionOn":
          return {
            result: {
              value: params.functionDeclaration.includes("withViewport")
                ? {
                    inView: !(options.below && options.below()),
                    view,
                    gone: Boolean(options.gone && options.gone()),
                  }
                : { ok: true, onTarget: true, focused: true, selected: true },
            },
          };
        case "Input.dispatchMouseEvent":
        case "Input.dispatchKeyEvent":
          sent.push(`${session || "page"} ${params.type}`);
          return undefined;
        default:
          return undefined;
      }
    },
  });
  await b.tool("snapshot", { frame_id: "OTHER" });
  sent.length = 0;
  const { button } = byId(b.docs, "OTHER").numbers;
  // Ask for something in the frame, and give it up after @p ms.
  const giveUp = async (cmd, args, ms) => {
    b.port.emit({
      type: "command",
      id: "given-up",
      cmd,
      tab_id: b.tab.id,
      frame_id: "OTHER",
      ...args,
    });
    await later(ms);
    b.port.emit({ type: "cancel" });
  };
  return { ...b, sent, button, giveUp };
}

// How large the <iframe> of a document is, as the page around it says.
export const boxOfHolder = (method, params, _session, docs) => {
  if (method !== "DOM.getBoxModel") {
    return undefined;
  }
  const { box } = docs.find((doc) => doc.owner === params.backendNodeId);
  if (!box) {
    throw new Error("Could not compute box model.");
  }
  return { model: { width: box[2], height: box[3] } };
};
