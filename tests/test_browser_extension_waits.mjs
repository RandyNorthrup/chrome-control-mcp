// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
//
// Waits that look in frames, and commands that are given up on: while they are in one, and anywhere.
//
// tests/e2e/same_site_frames_e2e.mjs checks the same promises against a real Chrome.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  plain,
  open,
  later,
  byId,
  sideBySide,
  SITE,
  shop,
  PAY,
  UNRELATED,
  press,
  request,
  acting,
  goes,
  boxOfHolder,
  ASKS_PAGE,
} from "./frames_model.mjs";
import { fastClock } from "./extension_harness.mjs";

test("a click, a hover and a chord with ControlOrMeta use the system's own key", async () => {
  for (const [os, bit] of [
    ["mac", 4],
    ["win", 2],
    ["linux", 2],
  ]) {
    const b = await acting({
      overrides: { "runtime.getPlatformInfo": async () => ({ os }) },
    });
    const at = { frame_id: "OTHER", backendNodeId: b.button };
    const pressed = async (cmd, args, type) => {
      b.calls.cdp.length = 0;
      await b.tool(cmd, args);
      return b.calls.cdp.find(({ params }) => params?.type === type).params;
    };
    const modifiers = "ControlOrMeta";
    const click = await pressed("click", { ...at, modifiers }, "mousePressed");
    const hover = await pressed("hover", { ...at, modifiers }, "mouseMoved");
    const key = await pressed(
      "pressKey",
      { keys: "ControlOrMeta+A" },
      "keyDown",
    );
    assert.deepEqual(
      [click.modifiers, hover.modifiers, key.modifiers],
      [bit, bit, bit],
      os,
    );
    assert.deepEqual(
      plain(key.commands || []),
      os === "mac" ? ["selectAll"] : [],
    );
    assert.equal(
      (await pressed("click", at, "mousePressed")).modifiers || 0,
      0,
    );
  }
});

// What is sent for a command while one of its questions is still unanswered: the answers to those for
// which @p slow is true are held back, and the methods sent by then are given.
async function sentMeanwhile(slow, cmd, args, frame = {}) {
  let held = false;
  const b = await acting({
    late: (method, _session, params) =>
      held && slow({ method, params: params || {} }) ? 200 : 0,
  });
  b.calls.cdp.length = 0;
  held = true;
  const answer = b.tool(cmd, { backendNodeId: b.button, ...frame, ...args });
  await later(100);
  const sent = b.calls.cdp.map(({ method, params, sessionId }) => ({
    method,
    fn: String((params && params.functionDeclaration) || ""),
    sessionId,
  }));
  const reply = await answer;
  assert.equal(reply.error, undefined);
  const times = (asked) =>
    b.calls.cdp.filter(({ method }) => method === asked).length;
  return { sent, times };
}

test("an action asks for its element while the page before it is being read", async () => {
  const baseline = ({ method, params }) =>
    method === "Runtime.evaluate" &&
    /changes__/.test(params.expression) &&
    params.expression.includes("read(false)");
  for (const [cmd, args, frame] of [
    ["click", {}, {}],
    ["click", {}, { frame_id: "OTHER" }],
    ["jsClick", {}, {}],
    ["setValue", { value: "x" }, { frame_id: "OTHER" }],
  ]) {
    const { sent, times } = await sentMeanwhile(baseline, cmd, args, frame);
    const nodes = sent.filter(({ method }) => method === "DOM.resolveNode");
    assert.equal(nodes.length, 1);
    assert.equal(nodes[0].sessionId, frame.frame_id ? "other" : undefined);
    // Nothing that acts on the page before what it was like is known, and asked for only once.
    assert.ok(!sent.some(({ method }) => method.startsWith("Input.")));
    assert.ok(!sent.some(({ fn }) => /el\.click\(|fillFieldFn/.test(fn)));
    assert.equal(times("DOM.resolveNode"), 1, cmd);
  }
});

test("an element's box is asked for with whether it is in view", async () => {
  const { sent, times } = await sentMeanwhile(
    ({ method, params }) =>
      method === "Runtime.callFunctionOn" &&
      params.functionDeclaration.includes("withViewport"),
    "click",
  );
  assert.ok(sent.some(({ method }) => method === "DOM.getBoxModel"));
  assert.equal(times("DOM.getBoxModel"), 1);
  assert.ok(!sent.some(({ method }) => method === "DOM.getNodeForLocation"));
});

test("typing asks where the focus went right behind asking for it", async () => {
  const { sent } = await sentMeanwhile(
    ({ method }) => method === "DOM.focus",
    "type",
    { text: "x" },
  );
  assert.ok(sent.some(({ fn }) => fn.includes("shouldClear")));
  assert.ok(!sent.some(({ method }) => method === "Input.insertText"));
});

test("an element the page has replaced is refused at once, and nothing is moved for it", async () => {
  const b = await acting({ gone: () => true, below: () => true });
  b.calls.cdp.length = 0;
  for (const cmd of ["click", "hover", "type"]) {
    const { error } = await b.tool(cmd, { backendNodeId: b.button, text: "x" });
    assert.match(error, /no longer in the page.*take a fresh snapshot/);
  }
  assert.deepEqual(b.sent, []);
  assert.ok(
    !b.calls.cdp.some(({ method }) =>
      /scrollIntoView|DOM\.focus|insertText/.test(method),
    ),
  );
});

test("who looks at a page waits for the frame of a scroll that its action did not wait for", async () => {
  const isFrame = (method, params) =>
    method === "Runtime.evaluate" &&
    /requestAnimationFrame/.test(params.expression);
  const looks = [
    ["snapshot", {}, "DOMSnapshot.captureSnapshot"],
    ["box", {}, "DOM.getBoxModel"],
    ["hover", { snapshot: true }, "DOMSnapshot.captureSnapshot"],
  ];
  for (const [cmd, args, looking] of looks) {
    let drawnAt = 0;
    let lookedAt = 0;
    const b = await acting({
      below: () => true,
      late: (method, _session, params) => {
        if (isFrame(method, params || {}) && drawnAt === 0) {
          drawnAt = Date.now() + 400;
          return 400;
        }
        if (drawnAt > 0 && method === looking) {
          lookedAt = Date.now();
        }
        return 0;
      },
    });
    const node = { backendNodeId: b.button };
    if (cmd !== "hover") {
      const reply = await b.tool("hover", node);
      assert.equal(reply.error, undefined);
      assert.ok(Date.now() < drawnAt, "the action itself does not wait");
    }
    const reply = await b.tool(cmd, { ...node, ...args });
    assert.equal(reply.error, undefined);
    assert.ok(lookedAt >= drawnAt - 5, `${cmd} looked before the frame`);
  }
});

test("an action does not wait for its cast to stop, and the next one does", async () => {
  let slow = true;
  const b = await acting({
    late: (method) => (slow && method === "Page.stopScreencast" ? 300 : 0),
  });
  const casts = () =>
    b.calls.cdp.filter(({ method }) => method.endsWith("Screencast"));
  b.calls.cdp.length = 0;
  const began = Date.now();
  await b.tool("click", { backendNodeId: b.button });
  assert.ok(Date.now() - began < 250, "the reply waited for the cast");
  slow = false;
  const next = b.tool("click", { backendNodeId: b.button });
  await later(60);
  assert.deepEqual(
    casts().map(({ method }) => method),
    ["Page.startScreencast", "Page.stopScreencast"],
  );
  await next;
  assert.deepEqual(
    casts().map(({ method }) => method),
    [
      "Page.startScreencast",
      "Page.stopScreencast",
      "Page.startScreencast",
      "Page.stopScreencast",
    ],
  );
});

test("a command given up on in a frame leaves the next one the page", async () => {
  const root = shop();
  root.focus = "search";
  const { tool, docs, port, tab } = await open(root);
  byId(docs, "NEAR").slow = 120;
  port.emit({
    type: "command",
    id: "given-up",
    cmd: "waitFor",
    tab_id: tab.id,
    frame_id: "NEAR",
    text: "Nowhere",
    timeout_ms: 5000,
  });
  await later(60);
  const { focus } = await tool("pressKey", { keys: "a" });
  assert.deepEqual([focus.tag, focus.id], ["input", "search"]);
});

test("a command given up on sends nothing more, and lets go of what it holds", async () => {
  const key = ["page keyDown", "page keyUp"];
  const drag = await acting();
  await drag.giveUp(
    "drag",
    {
      backendNodeId: drag.button,
      to_backendNodeId: drag.button,
      hold_ms: 1300,
      steps: 2,
    },
    150,
  );
  await drag.tool("pressKey", { keys: "Escape" });
  await later(500);
  // What it holds is let go of when the hold is over, before or after the key.
  const byKey = (sent) => key.includes(sent);
  assert.deepEqual(drag.sent.filter(byKey), key);
  assert.deepEqual(
    drag.sent.filter((sent) => !byKey(sent)),
    ["other mouseMoved", "other mousePressed", "other mouseReleased"],
  );
  // One that has not come to its input yet, for the frame was busy.
  let busy = true;
  const click = await acting({
    late: (method) => (busy && method === "DOM.getNodeForLocation" ? 1300 : 0),
  });
  await click.giveUp("click", { backendNodeId: click.button }, 100);
  await click.tool("pressKey", { keys: "Escape" });
  await later(500);
  assert.deepEqual(click.sent, key);
  busy = false;
  const again = await click.tool("click", {
    frame_id: "OTHER",
    backendNodeId: click.button,
  });
  assert.equal(again.error, undefined);
  assert.deepEqual(click.sent.slice(2), [
    "other mouseMoved",
    "other mousePressed",
    "other mouseReleased",
  ]);
});

test("a command given up on before it began does not begin as the next one", async () => {
  let slow = true;
  const click = await acting({
    late: (method) => (slow && method === "DOM.getFrameOwner" ? 200 : 0),
  });
  await click.giveUp("click", { backendNodeId: click.button }, 100);
  slow = false;
  // The next one is still at it when the first gets its answer.
  await click.tool("waitFor", { text: "Nowhere", timeout_ms: 500 });
  await later(200);
  assert.deepEqual(click.sent, []);
});

test("a command given up on does nothing by script either", async () => {
  // Everything that changes a page by a function put to it, from where its element was looked up.
  const changes =
    /selectOptionFn|fillFieldFn|fillFormBatchFn|dispatchEvent|el\.click\(|requestedAction|shouldClear|DataTransfer|state\.pending|selectNodeContents|storageAction/;
  const field = (b, value) => ({ backendNodeId: b.button, value });
  const upload = [{ upload_id: "u1", name: "a.txt", mime: "text/plain" }];
  await sideBySide(
    [
      ["jsClick", (b) => field(b)],
      ["select", (b) => field(b, "x")],
      ["setValue", (b) => field(b, "x")],
      ["fillForm", (b) => ({ fields: [field(b, "x"), field(b, "y")] })],
      ["fillForm", (b) => ({ fields: [field(b, "x")] })],
      ["media", (b) => ({ ...field(b), action: "pause" })],
      ["type", (b) => ({ ...field(b), text: "x", clear: true })],
      ["focus", (b) => field(b)],
      ["reveal", (b) => field(b)],
      ["clipboard", (b) => ({ ...field(b), action: "copy" })],
      ["storage", () => ({ action: "clear" })],
      [
        "upload",
        (b) => ({ ...field(b), files: upload }),
        { upload_id: "u1", seq: 0, total: 1, data: "aGk=" },
      ],
    ],
    async ([cmd, argsOf, before]) => {
      let slow = "";
      const b = await acting({
        late: (method) => {
          if (method !== slow) {
            return 0;
          }
          slow = "";
          return 200;
        },
      });
      // What it does when nobody gives it up, and so what is to be looked for.
      const did = () =>
        b.calls.cdp.filter(
          ({ method, params, sessionId }) =>
            method === "DOM.focus" ||
            (method === "DOM.scrollIntoViewIfNeeded" &&
              sessionId === "other") ||
            (method === "Runtime.callFunctionOn" &&
              changes.test(params.functionDeclaration)),
        ).length;
      const args = { frame_id: "OTHER", ...argsOf(b) };
      const ready = async () => {
        if (before) {
          await b.tool("uploadChunk", before);
        }
        b.session.tabs.get(b.tab.id).storageContext = null;
        b.calls.cdp.length = 0;
      };
      await ready();
      await b.tool(cmd, args);
      const most = did();
      assert.ok(most > 0, `${cmd} does something`);
      await ready();
      // Held up on the way there, at the frame it goes into or at the element.
      slow = cmd === "storage" ? "Page.getFrameTree" : "DOM.resolveNode";
      if (["type", "focus", "reveal"].includes(cmd)) {
        slow = "DOM.getFrameOwner";
      }
      await b.giveUp(cmd, argsOf(b), 80);
      await later(400);
      assert.equal(slow, "", `${cmd} was held up`);
      assert.equal(did(), 0, `${cmd} was given up on`);
    },
  );
});

test("a command given up on half way does not do the rest", async () => {
  const FN = "Runtime.callFunctionOn";
  const upload = [{ upload_id: "u1", name: "a.txt", mime: "text/plain" }];
  // Each with the step it is held up at, and what would have come after.
  await sideBySide(
    [
      [
        "type",
        (b) => ({ backendNodeId: b.button, text: "x", clear: true }),
        ({ method }) => method === "DOM.focus",
        /insertText|keyDown/i,
      ],
      [
        "clipboard",
        (b) => ({ backendNodeId: b.button, action: "copy" }),
        ({ method, params }) =>
          method === FN &&
          params.functionDeclaration.includes("selectNodeContents"),
        /findTarget, capture, cut/,
      ],
      [
        "upload",
        () => ({ files: upload }),
        ({ params }) => params.expression === "window",
        /state\.pending/,
      ],
      [
        "drag",
        (b) => ({ backendNodeId: b.button, to_backendNodeId: b.button }),
        ({ params }) => params.type === "mouseMoved",
        /mousePressed|mouseReleased/,
      ],
    ],
    async ([cmd, argsOf, isStep, rest]) => {
      let held = 0;
      const b = await acting({
        late: (method, _session, params) => {
          if (held !== 1 || !isStep({ method, params: params || {} })) {
            return 0;
          }
          held = 200;
          return held;
        },
      });
      const chunk = { upload_id: "u1", seq: 0, total: 1, data: "aGk=" };
      const picker = {
        kind: "picker",
        frameId: "OTHER",
        sessionId: "other",
        multiple: false,
        directory: false,
      };
      const ready = async () => {
        await b.tool("uploadChunk", chunk);
        b.session.tabs.get(b.tab.id).fileChooser = picker;
        b.calls.cdp.length = 0;
      };
      const did = () =>
        b.calls.cdp.filter(({ method, params }) =>
          rest.test(
            `${method} ${(params && (params.functionDeclaration || params.type)) || ""}`,
          ),
        ).length;
      await ready();
      await b.tool(cmd, { frame_id: "OTHER", ...argsOf(b) });
      assert.ok(did() > 0, `${cmd} does the rest`);
      await ready();
      held = 1;
      await b.giveUp(cmd, argsOf(b), 100);
      await later(300);
      assert.equal(held, 200, `${cmd} was held up`);
      assert.equal(did(), 0, `${cmd} was given up on`);
    },
  );
});

test("a form that is given up on half way is left there", async () => {
  const fills = [];
  const b = await acting({
    late: (method, _session, params) => {
      if (
        method !== "Runtime.callFunctionOn" ||
        !/fill/.test(params.functionDeclaration)
      ) {
        return 0;
      }
      fills.push(params.arguments.map((each) => each.value));
      return 100;
    },
  });
  const fields = ["one", "two", "three", "four"].map((value) => ({
    backendNodeId: b.button,
    value,
  }));
  await b.giveUp("fillForm", { fields }, 150);
  const before = fills.length;
  assert.ok(before > 0);
  await later(500);
  assert.equal(fills.length, before, JSON.stringify(fills));
  // The same when nobody does: the page takes the first alone, and then one after the other.
  fills.length = 0;
  const args = { frame_id: "OTHER", fields };
  assert.equal((await b.tool("fillForm", args)).filled, 4);
  assert.deepEqual(plain(fills.slice(1)), [["two"], ["three"], ["four"]]);
});

test("a drag lets go of the button though the press was never confirmed", async () => {
  let refuse = false;
  const b = await acting({
    late: (method) =>
      refuse && method === "Input.dispatchMouseEvent" && ++presses === 2
        ? Promise.reject(new Error("Debugger is busy"))
        : 0,
  });
  let presses = 0;
  refuse = true;
  const { error } = await b.tool("drag", {
    frame_id: "OTHER",
    backendNodeId: b.button,
    to_backendNodeId: b.button,
    steps: 2,
  });
  assert.match(String(error), /busy/);
  assert.deepEqual(b.sent, ["other mouseMoved", "other mouseReleased"]);
});

test("a page's clipboard call is answered in the page, whatever frame is being used", async () => {
  let asks = null;
  const b = await acting({
    late: (method) => {
      if (asks && method === "Input.dispatchMouseEvent") {
        asks();
        asks = null;
      }
      return 0;
    },
  });
  asks = () =>
    b.event("Runtime.bindingCalled", {
      name: "__chrome_control_mcp_clipboard_call__",
      executionContextId: 100,
      payload: JSON.stringify({ id: 1, op: "read" }),
    });
  await b.tool("click", { frame_id: "OTHER", backendNodeId: b.button });
  const settled = b.calls.cdp.filter(
    ({ method, params }) =>
      method === "Runtime.callFunctionOn" &&
      params.functionDeclaration.includes("s.settle"),
  );
  assert.deepEqual(
    settled.map((call) => [call.sessionId, call.params.executionContextId]),
    [[undefined, 100]],
  );
});

test("a wait given up on asks nothing more, not even what it would say at its end", async () => {
  const { port, tab, calls } = await open(shop());
  port.emit({
    type: "command",
    id: "given-up",
    cmd: "waitFor",
    tab_id: tab.id,
    frame_id: "NEAR",
    text: "Nowhere",
    timeout_ms: 500,
  });
  await later(120);
  port.emit({ type: "cancel" });
  await later(120);
  const before = calls.cdp.length;
  await later(700);
  assert.equal(calls.cdp.length, before);
});

test("a command given up on before it was in its frame does not go there", async () => {
  for (const [frame_id, method] of [
    ["NEAR", "Page.getFrameTree"],
    ["NEAR", "Page.createIsolatedWorld"],
    ["OTHER", "Page.createIsolatedWorld"],
  ]) {
    const how = `${method} of ${frame_id}`;
    const root = shop();
    root.focus = "search";
    let slow = false;
    let answer = null;
    const held = new Promise((resolve) => {
      answer = resolve;
    });
    const { tool, docs, port, tab, asked, calls } = await open(root, {
      late: (what) => {
        if (slow && what === "Page.startScreencast") {
          answer(); // the next one has begun when the first gets its answer
          return 30;
        }
        return slow && what === method ? held : 0;
      },
    });
    byId(docs, frame_id).slow = 400;
    slow = true;
    port.emit({
      type: "command",
      id: "given-up",
      cmd: "waitFor",
      tab_id: tab.id,
      frame_id,
      text: "Nowhere",
      timeout_ms: 3000,
    });
    await later(60);
    port.emit({ type: "cancel" });
    const { focus } = await tool("pressKey", { keys: "a" });
    assert.deepEqual([focus.tag, focus.id], ["input", "search"], how);
    assert.ok(
      calls.cdp
        .filter((call) => call.method === "Input.dispatchKeyEvent")
        .every((call) => !call.sessionId),
    );
    slow = false;
    asked.length = 0;
    await later(500);
    assert.deepEqual(asked, [], how + ": and it does not go on looking");
  }
});

// -- waiting -------------------------------------------------------------------------------------

test("a wait for words looks in every frame the policy allows, and no further", async () => {
  const { tool, asked } = await open(shop());
  const wait = (text, more = {}) =>
    tool("waitFor", { text, timeout_ms: 100, ...more });
  for (const text of ["Main", "Near", "Deep", "Other", "Inner"]) {
    assert.equal((await wait(text)).satisfied, true, text);
  }
  assert.equal((await wait("Speck")).satisfied, false);
  assert.equal((await wait("Inner", { absent: true })).satisfied, false);
  assert.equal((await wait("Nowhere", { absent: true })).satisfied, true);
  asked.length = 0;
  const origin_policy = { blocked: ["https://pay.test"] };
  assert.equal((await wait("Other", { origin_policy })).satisfied, false);
  assert.ok(
    asked.every(([id]) => id !== "OTHER"),
    "the blocked frame was not asked",
  );
  assert.equal(
    (await wait("Near", { selector: "#near" })).satisfied,
    false,
    "a selector is about the page itself",
  );
});

// Chrome lets a worker's timers in a tab nobody looks at run late, by seconds, and not those of the page.
const lateTimers = (late) => ({
  setTimeout: (run, ms, ...rest) =>
    setTimeout(run, late() && ms > 0 ? Math.max(ms, 3000) : ms, ...rest),
});

test("a wait looks again as soon as a document it looks in has changed", async () => {
  // By either clock a pause takes three seconds or more here: what ends it sooner is the change.
  const wait = async (id, args) => {
    let late = false;
    const { tool, docs } = await open(shop(), {
      globals: lateTimers(() => late),
    });
    for (const doc of docs) {
      doc.lasting = 3000;
    }
    late = true;
    setTimeout(() => {
      byId(docs, id).says = "Signed in";
      byId(docs, id).changes += 1;
    }, 100);
    const began = Date.now();
    const got = await tool("waitFor", {
      text: "Signed in",
      timeout_ms: 20000,
      ...args,
    });
    assert.equal(got.satisfied, true, id);
    const took = Date.now() - began;
    assert.ok(took < 2500, `${id} ${JSON.stringify(args)}: ${took} ms`);
  };
  await sideBySide(
    [
      ["MAIN", {}],
      ["NEAR", {}],
      ["OTHER", {}],
      ["NEAR", { frame_id: "NEAR" }],
      ["OTHER", { frame_id: "OTHER" }],
    ],
    ([id, args]) => wait(id, args),
  );
});

test("a search made again first gives the page time to change", async () => {
  const search = { query: "Done", include_frames: true };
  const { tool, docs, calls } = await open(shop());
  const pausesIn = () =>
    calls.cdp.filter(({ params }) => params && params.awaitPromise).length;
  // The first one does not wait for anything.
  calls.cdp.length = 0;
  assert.equal((await tool("snapshot", search)).paused, undefined);
  assert.equal(pausesIn(), 0);
  const again = async (args = {}) => {
    const began = Date.now();
    const got = await tool("snapshot", { ...search, pause_ms: 400, ...args });
    return { ...got, took: Date.now() - began };
  };
  // Nothing changes: the whole of the time it was given.
  let got = await again();
  assert.equal(got.paused, true);
  assert.ok(got.took >= 395, `${got.took} ms`);
  // Something does, on the page or in a frame that is searched along with it.
  for (const [id, args] of [
    ["MAIN", {}],
    ["NEAR", {}],
    ["OTHER", {}],
    ["OTHER", { frame_id: "OTHER" }],
  ]) {
    setTimeout(() => {
      byId(docs, id).changes += 1;
    }, 60);
    got = await again(args);
    assert.equal(got.paused, true, id);
    assert.ok(got.took >= 55 && got.took < 350, `${id}: ${got.took} ms`);
  }
  // What changed while the page was being searched is not waited for once more.
  byId(docs, "MAIN").changes += 1;
  got = await again();
  assert.ok(got.took < 350, `${got.took} ms`);
  // A page that cannot say is searched at once, and the server told to do the waiting.
  byId(docs, "MAIN").restless = true;
  got = await again();
  assert.equal(got.paused, undefined);
  assert.ok(got.nodes.length > 0 && got.took < 350, `${got.took} ms`);
});

test("a page that never stops changing is not looked at more often for it", async () => {
  const looksAt = async (changing) => {
    const { tool, docs, asked } = await open(shop());
    const main = byId(docs, "MAIN");
    const timer = setInterval(() => {
      main.changes += changing ? 1 : 0;
    }, 4);
    asked.length = 0;
    await tool("waitFor", { text: "Nowhere", timeout_ms: 2000 });
    clearInterval(timer);
    return asked.filter(([at, what]) => at === "MAIN" && /matched/.test(what))
      .length;
  };
  const [still, changing] = await Promise.all([looksAt(false), looksAt(true)]);
  assert.ok(still >= 8, `${still} looks`);
  assert.ok(changing <= still + 5, `${changing} looks, and ${still} at rest`);
});

test("text is not gone while a frame that may show it does not say", async () => {
  await sideBySide(["hung", "fails"], async (how) => {
    const root = shop();
    const boxes = [];
    let slow = false;
    const { tool, docs } = await open(root, {
      late: (method) => (slow && method === "DOM.getFrameOwner" ? 700 : 0),
      cdp: (method, params) => {
        if (method === "DOM.getBoxModel") {
          boxes.push(params.backendNodeId);
          const { box } = docs.find(
            (doc) => doc.owner === params.backendNodeId,
          );
          return { model: { width: box[2], height: box[3] } };
        }
        return undefined;
      },
    });
    const other = byId(docs, "OTHER");
    other[how] = true;
    const gone = () =>
      tool("waitFor", { text: "Other", absent: true, timeout_ms: 700 });
    const got = await gone();
    assert.equal(got.satisfied, false, how);
    assert.deepEqual(got.unanswered_frames, ["https://pay.test/"]);
    assert.deepEqual([...new Set(boxes)], [other.owner]);
    // It may be shown while the page does not say.
    slow = true;
    assert.equal((await gone()).satisfied, false, how + ", page busy");
    slow = false;
    // Nobody could see it there.
    other.box = [0, 0, 1, 1];
    assert.equal(
      (await gone()).satisfied,
      true,
      how + ", and too small to see",
    );
  });
});

test("text is not gone while there is a frame that has not said a thing yet", async () => {
  // Busy ever since it was made, and one between two documents that will answer.
  await sideBySide([true, false], async (hung) => {
    const { tool, docs, event, context } = await open(shop(), {
      cdp: boxOfHolder,
    });
    const other = byId(docs, "OTHER");
    event("Runtime.executionContextsCleared", {}, "other");
    other.hung = hung;
    const args = { text: "Other", timeout_ms: 300 };
    const gone = await tool("waitFor", { ...args, absent: true });
    assert.equal(gone.satisfied, false, String(hung));
    assert.deepEqual(gone.unanswered_frames, ["https://pay.test/"]);
    // Nor is it known not to be there.
    const there = await tool("waitFor", args);
    assert.equal(there.satisfied, false);
    assert.deepEqual(there.unanswered_frames, ["https://pay.test/"]);
    // Where it is found, the others do not matter.
    const found = await tool("waitFor", {
      text: "Near",
      absent: true,
      timeout_ms: 300,
    });
    assert.deepEqual(
      [found.satisfied, found.unanswered_frames],
      [false, undefined],
    );
    // A frame that is blocked is not spoken of.
    const blocked = await tool("waitFor", {
      ...args,
      absent: true,
      origin_policy: PAY,
    });
    assert.deepEqual(
      [blocked.satisfied, blocked.unanswered_frames],
      [true, undefined],
    );
    other.hung = false;
    other.says = "Paid";
    context(other);
    context(byId(docs, "INNER"));
    const now = await tool("waitFor", { ...args, absent: true });
    assert.equal(now.satisfied, true);
  });
});

test("a frame whose address is not known leaves it open whether text is gone, unnamed", async () => {
  const root = shop();
  const { tool, docs, session, tab } = await open(root, { cdp: boxOfHolder });
  byId(docs, "OTHER").hung = true;
  const wait = async () => {
    const got = await tool("waitFor", {
      text: "Other",
      absent: true,
      timeout_ms: 700,
      origin_policy: UNRELATED,
    });
    assert.equal(got.satisfied, false);
    return got.unanswered_frames;
  };
  const UNNAMED = "a frame whose address could not be read";
  // The one inside it is not called by the name of that.
  assert.deepEqual((await wait()).sort(), [UNNAMED, "https://pay.test/"]);
  session.tabs.get(tab.id).childSessions.get("OTHER").url = "";
  assert.deepEqual(await wait(), [UNNAMED]);
});

test("a wait in a frame ends when it was to though the frame is busy just then", async () => {
  const { tool } = await open(shop(), {
    late: (_method, _session, params) =>
      /url:String\(location/.test((params && params.expression) || "")
        ? 30000
        : 0,
  });
  const began = Date.now();
  const got = await tool("waitFor", {
    frame_id: "OTHER",
    text: "Nowhere",
    timeout_ms: 100,
    snapshot: true,
  });
  const took = Date.now() - began;
  assert.ok(took < 2000, `${took} ms`);
  assert.deepEqual([got.satisfied, got.snapshot], [false, undefined]);
  assert.match(got.note, /frame does not answer/);
});

test("no frame is passed over for how many there are", async () => {
  const crowd = () => ({
    ...shop(),
    inside: Array.from({ length: 430 }, (_each, i) => ({
      id: "F" + i,
      url: `${SITE}/f${i}`,
      says: `Word${i}.`,
      box: [0, 0, 100, 100],
    })),
  });
  const { tool } = await open(crowd(), { cdp: boxOfHolder });
  const wait = async (text, more) =>
    (await tool("waitFor", { text, timeout_ms: 100, ...more })).satisfied;
  for (const word of ["Word0.", "Word199.", "Word200.", "Word429."]) {
    assert.deepEqual(
      [await wait(word), await wait(word, { absent: true })],
      [true, false],
      word,
    );
  }
  assert.equal(await wait("Word430.", { absent: true }), true);
  const { dom } = await press(crowd(), (docs) => {
    docs.F429.changes += 5;
  });
  assert.equal(dom, "some");
});

test("a frame that takes long to look has its answer used, and is not set to it twice", async () => {
  await sideBySide(["NEAR", "OTHER"], async (id) => {
    const { tool, docs, asked } = await open(shop(), { cdp: boxOfHolder });
    const doc = byId(docs, id);
    doc.slow = 800;
    const looks = () =>
      asked.filter(([at, what]) => at === id && /matched/.test(what)).length;
    const args = { text: doc.says, timeout_ms: 4000 };
    const got = await tool("waitFor", args);
    assert.equal(got.satisfied, true, id);
    assert.ok(got.waited_ms < 1500, `${id}: ${got.waited_ms} ms`);
    assert.equal(looks(), 1, id);
    // Gone from there while it is looked for: what it said of before does not hold for good.
    asked.length = 0;
    setTimeout(() => {
      doc.says = "Left";
    }, 900);
    const gone = await tool("waitFor", { ...args, absent: true });
    assert.equal(gone.satisfied, true, id + ", gone");
    assert.ok(gone.waited_ms > 850);
    assert.ok(looks() <= 4, `${looks()} looks`);
    // A wait that ends before it answers says that it did not.
    const { satisfied, unanswered_frames: unheard } = await tool("waitFor", {
      text: "Nowhere",
      timeout_ms: 600,
    });
    // Of one in the page's process no more than its origin is known.
    const name = doc.session ? doc.url : SITE;
    assert.deepEqual([satisfied, unheard], [false, [name]], id);
  });
});

test("an address that could not be read is not one that has gone", async () => {
  for (const frame_id of ["NEAR", "INNER", "OTHER"]) {
    const { tool, docs } = await open(shop());
    const doc = byId(docs, frame_id);
    const wait = async (more) =>
      (await tool("waitFor", { frame_id, timeout_ms: 150, ...more })).satisfied;
    assert.equal(await wait({ url_contains: doc.url, absent: true }), false);
    for (const lost of ["mute", "gone"]) {
      doc.lost = lost;
      assert.equal(
        await wait({ url_contains: doc.url, absent: true }),
        false,
        `${frame_id} ${lost}`,
      );
    }
    // Least of all is it the address of what it is in.
    const around = doc.parent.url;
    assert.equal(await wait({ url_contains: around }), false, frame_id);
    doc.lost = false;
    assert.equal(await wait({ url_contains: doc.url }), true);
  }
});

test("a wait in a frame that is busy ends when it was to, and leaves the tab to the next command", async () => {
  for (const frame_id of ["NEAR", "OTHER"]) {
    const root = shop();
    root.focus = "search";
    const { tool, docs, calls } = await open(root);
    byId(docs, frame_id).slow = 30000;
    const began = Date.now();
    const got = await tool("waitFor", {
      frame_id,
      any: [{ text: "Near" }, { text: "Other" }],
      timeout_ms: 300,
      snapshot: true,
    });
    const took = Date.now() - began;
    assert.ok(took >= 300 && took < 1800, `${frame_id}: ${took} ms`);
    assert.deepEqual([got.satisfied, got.timed_out], [false, true]);
    assert.match(got.note, /frame does not answer/);
    assert.equal(got.url, undefined, "the page's address is not the frame's");
    calls.cdp.length = 0;
    const { focus } = await tool("pressKey", { keys: "a" });
    assert.equal(focus.id, "search");
    const keys = calls.cdp.filter(
      ({ method }) => method === "Input.dispatchKeyEvent",
    );
    assert.ok(keys.length > 0 && keys.every((key) => !key.sessionId));
  }
});

test("a frame that does not answer is asked once, and keeps nothing else waiting", async () => {
  const root = shop();
  const { tool, docs, calls } = await open(root);
  byId(docs, "OTHER").hung = true;
  const main = byId(docs, "MAIN");
  const any = ["Done", "Failed", "Error", "Denied"].map((text) => ({ text }));
  calls.cdp.length = 0;
  setTimeout(() => {
    main.says = "Main Done";
  }, 700);
  const got = await tool("waitFor", { any, timeout_ms: 8000 });
  assert.equal(got.matched_index, 0);
  assert.ok(got.waited_ms < 1400, `${got.waited_ms} ms`);
  const put = calls.cdp.filter((call) => call.sessionId === "other");
  assert.equal(put.length, 2, "once in it, and once in the frame inside it");
});

test("a frame is looked into however many come before it that nobody can see", async () => {
  const crowd = () => {
    const root = shop();
    const tiny = { url: `${SITE}/tiny`, says: "tiny", box: [0, 0, 1, 1] };
    root.inside.unshift(
      ...Array.from({ length: 30 }, (_, i) => ({ ...tiny, id: "TINY" + i })),
    );
    return root;
  };
  const { tool } = await open(crowd());
  const wait = async (more) =>
    (await tool("waitFor", { text: "Near", timeout_ms: 60, ...more }))
      .satisfied;
  assert.deepEqual([await wait(), await wait({ absent: true })], [true, false]);
  const { dom } = await press(crowd(), (docs) => {
    docs.NEAR.changes += 5;
  });
  assert.equal(dom, "some");
});

test("a wait in one frame follows it to its next page, unless that is blocked", async () => {
  const wait = async (where, args) => {
    const b = await open(shop());
    const near = byId(b.docs, "NEAR");
    setTimeout(() => {
      near.says = "Signed in";
      where(near, b);
    }, 60);
    return await b.tool("waitFor", {
      frame_id: "NEAR",
      text: "Signed in",
      timeout_ms: 900,
      ...args,
    });
  };
  const url = "https://login.test/";
  const here = (_near, b) => goes(b, "NEAR", url);
  // A page of another site has a process of its own.
  const apart = (near, b) => {
    b.event("Page.frameDetached", { frameId: "NEAR", reason: "swap" });
    near.url = url;
    near.session = "login";
    b.attach(near);
    b.context(near);
  };
  const origin_policy = { blocked: ["https://login.test"] };
  for (const where of [here, apart]) {
    assert.equal((await wait(where)).satisfied, true);
    const { error } = await wait(where, { origin_policy });
    assert.match(String(error), /blocked/i);
  }
  const away = await wait((near) => {
    near.parent.inside.splice(near.parent.inside.indexOf(near), 1);
  });
  assert.equal(away.satisfied, false);
  assert.match(away.note, /detached frame_id/);
});

test("a wait goes on when what it asked went away, or would not say where it is", async () => {
  for (const frame_id of ["NEAR", "OTHER", undefined]) {
    const { tool, docs } = await open(shop());
    const doc = byId(docs, frame_id || "MAIN");
    doc.fails = true;
    setTimeout(() => {
      doc.fails = false;
      doc.says = "Signed in";
    }, 60);
    const args = { frame_id, text: "Signed in", timeout_ms: 1500 };
    assert.equal((await tool("waitFor", args)).satisfied, true, frame_id);
  }
  // The frame around it is busy once, for longer than its address is waited for.
  let asks = 0;
  const { tool, docs } = await open(shop(), {
    late: (method, session) => {
      const address = method === "Page.getFrameTree" && session === "other";
      asks += address ? 1 : 0;
      return address && asks === 3 ? 700 : 0;
    },
  });
  asks = 0;
  setTimeout(() => {
    byId(docs, "INNER").says = "Paid";
  }, 300);
  const got = await tool("waitFor", {
    frame_id: "INNER",
    text: "Paid",
    timeout_ms: 3000,
    origin_policy: { blocked: ["https://evil.test"] },
  });
  assert.equal(got.satisfied, true, JSON.stringify(got));
  assert.ok(asks > 3);
});

test("a wait on a page without frames asks nothing about frames", async () => {
  const { tool, calls } = await open({
    id: "MAIN",
    url: `${SITE}/`,
    says: "Main",
  });
  for (const origin_policy of [undefined, { blocked: ["https://evil.test"] }]) {
    // The first command under a policy has the page say which it has, once.
    await tool("network", { origin_policy });
    calls.cdp.length = 0;
    await tool("waitFor", { text: "Nowhere", timeout_ms: 0, origin_policy });
    assert.deepEqual(
      calls.cdp
        .map((call) => call.method)
        .filter((method) => method !== "Runtime.releaseObjectGroup"),
      ["Runtime.evaluate"],
    );
  }
});

test("a wait in one frame asks that frame alone", async () => {
  const { tool, asked } = await open(shop());
  for (const [frame_id, text] of [
    ["DEEP", "Deep"],
    ["INNER", "Inner"],
    ["OTHER", "Other"],
  ]) {
    asked.length = 0;
    const args = { frame_id, timeout_ms: 100 };
    assert.equal((await tool("waitFor", { ...args, text })).satisfied, true);
    const other = await tool("waitFor", { ...args, text: "Main" });
    assert.equal(other.satisfied, false);
    const by = await tool("waitFor", {
      ...args,
      url_contains: "/" + text.toLowerCase(),
    });
    assert.equal(by.satisfied, frame_id !== "OTHER");
    const looks = asked.filter(([, what]) => /matched:false|href/.test(what));
    assert.ok(looks.length > 0);
    assert.ok(
      looks.every(([id]) => id === frame_id),
      JSON.stringify(looks.map(([id]) => id)),
    );
  }
});

test("a frame that has been looked into has the same world for the next wait", async () => {
  const { tool, calls } = await open(shop());
  const wait = { frame_id: "DEEP", text: "Deep" };
  assert.equal((await tool("waitFor", wait)).satisfied, true);
  calls.cdp.length = 0;
  assert.equal((await tool("waitFor", wait)).satisfied, true);
  const made = ({ method }) => method === "Page.createIsolatedWorld";
  assert.equal(calls.cdp.filter(made).length, 0);
});

test("a command given up on scrolls nothing to where it was going", async () => {
  const scrolls = (b, from = 0) =>
    b.calls.cdp
      .slice(from)
      .filter(({ method }) => method === "DOM.scrollIntoViewIfNeeded")
      .map(({ sessionId }) => sessionId || "page");
  const at = (b) => ({ backendNodeId: b.button });
  // Held up at the frame that holds the element, or where the element is asked if it is in view.
  await sideBySide(
    [
      ["click", at],
      ["hover", at],
      ["type", (b) => ({ ...at(b), text: "x" })],
      ["scroll", at],
      ["drag", (b) => ({ ...at(b), to_backendNodeId: b.button })],
    ].flatMap(([cmd, argsOf]) => [
      [cmd, argsOf, "owner"],
      [cmd, argsOf, "element"],
    ]),
    async ([cmd, argsOf, where]) => {
      const isStep = (method, params) =>
        where === "owner"
          ? method === "DOM.getFrameOwner"
          : /withViewport/.test(params.functionDeclaration || "");
      let held = 0;
      const b = await acting({
        below: () => true,
        late: (method, _session, params) => {
          if (held !== 1 || !isStep(method, params || {})) {
            return 0;
          }
          held = 200;
          return held;
        },
      });
      const does = scrolls(b).length;
      await b.tool(cmd, { frame_id: "OTHER", ...argsOf(b) });
      const usual = scrolls(b, does);
      if (where === "owner" ? !usual.includes("page") : usual.length === 0) {
        assert.fail(`${cmd} scrolls to it: ${usual}`);
      }
      const from = b.calls.cdp.length;
      held = 1;
      await b.giveUp(cmd, argsOf(b), 80);
      const before = scrolls(b, from).length;
      // The next command has the tab when what the first was waiting for comes.
      await b.tool("waitFor", { text: "Nowhere", timeout_ms: 300 });
      assert.equal(held, 200, `${cmd} was held up at its ${where}`);
      assert.equal(scrolls(b, from).length, before, `${cmd}, ${where}`);
    },
  );
});

test("a device given up on half way is not set up, or taken down, any further", async () => {
  const set = {
    width: 400,
    height: 800,
    user_agent: "Phone",
    touch: true,
    color_scheme: "dark",
    timezone_id: "Asia/Tokyo",
    locale: "ja-JP",
    offline: true,
    cpu_throttle: 2,
  };
  const about = (b, from) =>
    b.calls.cdp
      .slice(from)
      .map(({ method }) => method)
      .filter((method) =>
        /^(?:Emulation\.|Network\.emulateNetwork)/.test(method),
      )
      .filter((method) => !method.includes("FocusEmulation"));
  await sideBySide([set, { reset: true }], async (args) => {
    let held = "";
    const b = await acting({
      late: (method) => {
        if (!held || method !== held) {
          return 0;
        }
        held = "";
        return 200;
      },
    });
    b.session.tabs.get(b.tab.id).originalUserAgent = "Desktop";
    assert.equal((await b.tool("emulate", set)).error, undefined);
    let from = b.calls.cdp.length;
    await b.tool("emulate", args);
    const all = about(b, from);
    assert.ok(all.length > 6, all.join());
    if (args.reset) {
      await b.tool("emulate", set);
    }
    for (const step of all.slice(0, -1)) {
      from = b.calls.cdp.length;
      held = step;
      b.port.emit({
        type: "command",
        id: "up",
        cmd: "emulate",
        tab_id: b.tab.id,
        ...args,
      });
      await later(60);
      b.port.emit({ type: "cancel" });
      await b.tool("waitFor", { text: "Nowhere", timeout_ms: 260 });
      assert.equal(held, "", `held up at ${step}`);
      assert.deepEqual(about(b, from), all.slice(0, all.indexOf(step) + 1));
    }
  });
});

test("a command given up on while its tab was being attached to arms nothing", async () => {
  const state = (b) => b.session.tabs.get(b.tab.id);
  const answer = { url: "https://api.test/*", action: "respond", body: "x" };
  await sideBySide(
    [
      ["dialog", { action: "accept" }, (b) => state(b).pendingDialogPolicy],
      [
        "httpAuth",
        { username: "ada", password: "p" },
        (b) => state(b).httpAuthCreds,
      ],
      ["route", answer, (b) => state(b).routes.length],
    ],
    async ([cmd, args, armed]) => {
      let slow = false;
      const b = await acting({
        late: (method, session) =>
          slow && !session && method === "Page.enable" ? 200 : 0,
      });
      const detach = () => {
        b.fire("debugger.onDetach", { tabId: b.tab.id }, "target_closed");
        b.attached.delete(b.tab.id);
      };
      detach();
      slow = true;
      b.port.emit({
        type: "command",
        id: "up",
        cmd,
        tab_id: b.tab.id,
        ...args,
      });
      await later(80);
      b.port.emit({ type: "cancel" });
      await later(400);
      assert.ok(!armed(b), `${cmd} was given up on`);
      const { error } = await b.tool(cmd, args);
      assert.equal(error, undefined);
      assert.ok(armed(b), `${cmd} arms something`);
    },
  );
});

test("a picker is still to be answered when its answer was given up on", async () => {
  let slow = false;
  const b = await acting({
    late: (_method, _session, params) =>
      slow && params && params.expression === "window" ? 200 : 0,
  });
  const files = [{ upload_id: "u1", name: "a.txt", mime: "text/plain" }];
  const chunk = { upload_id: "u1", seq: 0, total: 1, data: "aGk=" };
  b.session.tabs.get(b.tab.id).fileChooser = {
    kind: "picker",
    multiple: false,
    directory: false,
  };
  await b.tool("uploadChunk", chunk);
  slow = true;
  b.port.emit({
    type: "command",
    id: "up",
    cmd: "upload",
    tab_id: b.tab.id,
    files,
  });
  await later(80);
  b.port.emit({ type: "cancel" });
  await later(300);
  slow = false;
  await b.tool("uploadChunk", chunk);
  const again = await b.tool("upload", { files });
  assert.equal(again.error, undefined);
  // Once it has its files there is none.
  await b.tool("uploadChunk", chunk);
  assert.match((await b.tool("upload", { files })).error, /none is open/);
});

test("one of several conditions is told of though another gets no answer", async () => {
  const done = { response_url: "api.test/done" };
  await sideBySide(
    [{}, { frame_id: "NEAR" }].flatMap((where) => [
      [where, [{ text: "Thanks" }, done]],
      [where, [done, { text: "Thanks" }]],
    ]),
    async ([where, any]) => {
      let busy = false;
      const b = await open(shop(), {
        late: (method, _session, params) =>
          busy &&
          method === "Runtime.evaluate" &&
          /matched: ?false/.test(params.expression || "")
            ? 30000
            : 0,
      });
      const wait = () => b.tool("waitFor", { ...where, any, timeout_ms: 300 });
      busy = true;
      assert.equal((await wait()).satisfied, false);
      request(b, "done", "https://api.test/done", {
        frameId: "MAIN",
        documentURL: `${SITE}/`,
      });
      const got = await wait();
      assert.equal(got.satisfied, true);
      assert.equal(got.matched_index, any.indexOf(done));
    },
  );
});

test("a frame that takes for ever to be entered does not keep the other conditions waiting", async () => {
  let busy = false;
  const b = await open(shop(), {
    late: (method, session) =>
      busy && session === "other" && method === "Page.createIsolatedWorld"
        ? 30000
        : 0,
  });
  request(b, "done", "https://api.test/done", {
    frameId: "MAIN",
    documentURL: `${SITE}/`,
  });
  busy = true;
  const got = await b.tool("waitFor", {
    frame_id: "OTHER",
    any: [{ text: "Thanks" }, { response_url: "api.test/done" }],
    timeout_ms: 5000,
  });
  assert.equal(got.satisfied, true);
  assert.ok(got.waited_ms < 2500, `${got.waited_ms} ms`);
});

test("a page that is out of time is asked nothing more", async () => {
  let busy = false;
  const b = await open(shop(), { late: () => (busy ? 30000 : 0) });
  request(b, "done", "https://api.test/done", {
    frameId: "MAIN",
    documentURL: `${SITE}/`,
  });
  busy = true;
  const wait = async (response_url) => {
    b.asked.length = 0;
    b.calls.cdp.length = 0;
    const began = Date.now();
    const got = await b.tool("waitFor", {
      any: [{ text: "Thanks" }, { response_url }, { text: "Welcome" }],
      snapshot: true,
      timeout_ms: 200,
    });
    assert.ok(Date.now() - began < 2500);
    const looks = b.calls.cdp.filter(({ params }) =>
      /Thanks|Welcome/.test((params && params.expression) || ""),
    );
    assert.equal(looks.length, 1);
    return got;
  };
  assert.equal((await wait("api.test/other")).satisfied, false);
  const { satisfied, snapshot } = await wait("api.test/done");
  assert.deepEqual([satisfied, snapshot], [true, undefined]);
});

test("a wait in a frame of another site goes on while the page around it is busy", async () => {
  await sideBySide([undefined, UNRELATED], async (origin_policy) => {
    let busy = false;
    const b = await open(shop(), {
      late: (method, session) =>
        busy && !session && /^(?:Page\.getFrame|Runtime|DOM)/.test(method)
          ? 60000
          : 0,
    });
    await b.tool("network", { origin_policy });
    busy = true;
    setTimeout(() => {
      byId(b.docs, "OTHER").says = "Paid";
    }, 150);
    const began = Date.now();
    const got = await b.tool("waitFor", {
      frame_id: "OTHER",
      text: "Paid",
      timeout_ms: 1500,
      origin_policy,
    });
    assert.equal(got.satisfied, true);
    assert.ok(Date.now() - began < 1500);
  });
});

test("a wait in a frame keeps time in a tab nobody looks at", async () => {
  let late = false;
  const b = await open(shop(), { globals: lateTimers(() => late) });
  late = true;
  for (const frame_id of ["OTHER", "NEAR"]) {
    const { waited_ms: waited } = await b.tool("waitFor", {
      frame_id,
      text: "Nowhere",
      timeout_ms: 600,
    });
    assert.ok(waited < 1000, `${frame_id}: ${waited} ms`);
  }
});

test("a frame that hangs is not asked again and again while it is waited in", async () => {
  const b = await open(shop());
  byId(b.docs, "OTHER").hung = true;
  const wait = { frame_id: "OTHER", text: "Thanks", timeout_ms: 3000 };
  b.calls.cdp.length = 0;
  assert.equal((await b.tool("waitFor", wait)).satisfied, false);
  const toIt = b.calls.cdp.filter(({ sessionId }) => sessionId === "other");
  assert.ok(toIt.length <= 3, `${toIt.length} questions`);
  byId(b.docs, "OTHER").hung = false;
});

test("a wait in a frame that is on its way elsewhere keeps time by the page around it", async () => {
  // As the one before, but the frame has nothing to keep time with when it is asked to.
  let late = false;
  const b = await open(shop(), { globals: lateTimers(() => late) });
  byId(b.docs, "OTHER").restless = true;
  late = true;
  const wait = { frame_id: "OTHER", text: "Nowhere", timeout_ms: 600 };
  const { waited_ms: waited } = await b.tool("waitFor", wait);
  assert.ok(waited < 1000, `${waited} ms`);
});

test("a pause in a frame leaves nothing with the page that counts against it", async () => {
  const clock = fastClock(25);
  let free = 0;
  let going = false;
  const b = await open(shop(), {
    globals: clock.globals,
    late: (method, session, params) => {
      if (going && session === "other" && params && params.awaitPromise) {
        going = false;
        return clock.sleep(20).then(() => {
          throw new Error("Execution context was destroyed.");
        });
      }
      return !session && free > clock.now() && ASKS_PAGE.test(method)
        ? clock.sleep(free - clock.now())
        : 0;
    },
  });
  // The frame goes away in a pause, and the page around it is busy.
  const wait = { frame_id: "OTHER", text: "Paid", timeout_ms: 5000 };
  const waiting = b.tool("waitFor", wait);
  await clock.sleep(400);
  free = clock.now() + 24000;
  going = true;
  await clock.sleep(500);
  byId(b.docs, "OTHER").says = "Paid";
  assert.equal((await waiting).satisfied, true);
  assert.equal(going, false);
  await clock.sleep(free - 3000 - clock.now());
  const asked = clock.now();
  assert.equal((await b.tool("snapshot")).error, undefined);
  assert.ok(clock.now() - asked >= 2000);
});

test("a pause that is over is not begun again by the page", async () => {
  const clock = fastClock(25);
  const b = await open(shop(), {
    globals: clock.globals,
    late: (_method, session, params) =>
      session === "other" && params && params.awaitPromise
        ? new Promise(() => {})
        : 0,
  });
  const wait = { frame_id: "OTHER", text: "Thanks", timeout_ms: 1500 };
  assert.equal((await b.tool("waitFor", wait)).satisfied, false);
  await clock.sleep(3000);
  b.calls.cdp.length = 0;
  await clock.sleep(22000);
  assert.deepEqual(b.calls.cdp, []);
});

test("a frame that hangs since it was looked into holds up no more than one that always did", async () => {
  let slow = true;
  const b = await open(shop(), {
    late: (_method, session) => (slow && session === "other" ? 650 : 0),
  });
  const wait = (args) => b.tool("waitFor", { frame_id: "OTHER", ...args });
  // Slow at first, so that an answer of its came late.
  assert.equal((await wait({ text: "Other" })).satisfied, true);
  slow = false;
  assert.equal((await wait({ text: "Other" })).satisfied, true);
  byId(b.docs, "OTHER").hung = true;
  request(b, "done", "https://api.test/done", {
    frameId: "MAIN",
    documentURL: `${SITE}/`,
  });
  const any = [{ text: "Thanks" }, { response_url: "api.test/done" }];
  const got = await wait({ any, timeout_ms: 4000 });
  assert.equal(got.satisfied, true);
  assert.ok(got.waited_ms < 2000, `${got.waited_ms} ms`);
  assert.equal(
    (await wait({ text: "Thanks", timeout_ms: 600 })).result,
    "timeout",
  );
  // The tab's commands have not been left with it.
  const began = Date.now();
  await b.tool("pressKey", { keys: "Escape" });
  assert.ok(Date.now() - began < 500);
  byId(b.docs, "OTHER").hung = false;
});

test("a frame that is slow in all it does is found out under a policy as without one", async () => {
  const asks = [
    { text: "Other" },
    { text: "Inner" },
    { frame_id: "OTHER", text: "Other" },
  ];
  await sideBySide(
    asks.flatMap((ask) => [ask, { ...ask, origin_policy: UNRELATED }]),
    async (ask) => {
      let slow = false;
      const b = await open(shop(), {
        cdp: boxOfHolder,
        late: (_method, session) => (slow && session === "other" ? 650 : 0),
      });
      slow = true;
      const got = await b.tool("waitFor", { ...ask, timeout_ms: 9000 });
      assert.equal(got.satisfied, true, JSON.stringify([ask, got]));
    },
  );
});
