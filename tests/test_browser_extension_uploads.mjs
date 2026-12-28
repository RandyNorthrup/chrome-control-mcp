// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
//
// A browser_upload's file staged in the page (docs/plans/large-uploads.md). The app sends each
// piece as an uploadStage command naming the tab; the worker hands it straight to an object made
// in the realm of what the file is for and keeps only a count, so a file is never whole in the
// worker. The final upload passes that object by its DevTools handle, and every way an upload can
// end lets go of what the page gathered.
//
// The page is a stand-in that answers the DevTools calls the worker makes. The functions the worker
// sends to the page run here for real, on Node's own Blob, so what they build is checked byte for
// byte.

import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";

import { PROTOCOL, attachedBrowser, command } from "./browser_model.mjs";
import { loadWorker, settle } from "./extension_harness.mjs";
import {
  ASKS_PAGE,
  byId,
  goes,
  leaves,
  open,
  PAY,
  shop,
  UNRELATED,
} from "./frames_model.mjs";

const pickerScripts = loadWorker([
  "filePickerShimScript",
  "filePickerArmScript",
]);

const EXPORTED = [
  "holdTab",
  "stageAppendFn",
  "takeFilesFn",
  "deliveredFiles",
  "resolveFileInputFrom",
  "MAX_STAGED_UPLOAD_BYTES",
  "MAX_STAGE_PIECE_BASE64",
];

// A page that holds staged objects, runs the functions the worker sends it, and records what the
// final assignment was given. `gone` makes it behave as a page that navigated away.
function stagingPage() {
  const page = { stages: new Map(), assigned: [], released: [], gone: false };
  // Files Chrome opened by their paths, and whether it is allowed to and the page can read them.
  Object.assign(page, { opened: [], allowed: true, readable: true });
  let made = 0;
  page.cdp = (_tabId, method, params) => {
    if (method === "DOM.setFileInputFiles") {
      if (!page.allowed) {
        return Promise.reject(new Error("Not allowed"));
      }
      Object.assign(page.opened.at(-1), {
        input: params.objectId,
        paths: params.files,
      });
      return {};
    }
    if (method === "DOM.resolveNode") {
      return { object: { objectId: "node-" + params.backendNodeId } };
    }
    if (method === "Runtime.evaluate" && params.expression === "window") {
      return { result: { objectId: "window" } };
    }
    if (method === "Runtime.releaseObjectGroup") {
      page.released.push(params.objectGroup);
      return {};
    }
    if (method !== "Runtime.callFunctionOn") {
      return undefined;
    }
    const declaration = params.functionDeclaration;
    // Whether the input is already on screen, before it is brought into view: it is not.
    if (declaration.startsWith("function whollyInViewFn")) {
      return { result: { value: false } };
    }
    if (declaration.includes('createElement("input")')) {
      page.opened.push({ realm: params.objectId });
      return { result: { objectId: "input-" + page.opened.length } };
    }
    if (declaration.startsWith("async function takeFilesFn")) {
      page.opened.at(-1).sizes = params.arguments[0].value;
      return {
        result: page.readable ? { objectId: "taken" } : { value: null },
      };
    }
    if (declaration.includes("pendingBytes: 0")) {
      made += 1;
      const objectId = "stage-" + made;
      page.stages.set(objectId, {
        blob: new Blob([]),
        pending: [],
        pendingBytes: 0,
        bytes: 0,
        group: params.objectGroup,
        anchor: params.objectId,
      });
      return { result: { objectId } };
    }
    if (declaration.startsWith("function stageAppendFn")) {
      if (page.gone) {
        return Promise.reject(
          new Error("Cannot find context with specified id"),
        );
      }
      const append = () => {
        const fn = new Function(`return (${declaration})`)();
        const value = fn.apply(
          page.stages.get(params.objectId),
          params.arguments.map((a) => a.value),
        );
        return { result: { value } };
      };
      return page.appending
        ? new Promise((done, fail) => {
            page.appending.push({ done: () => done(append()), fail });
          })
        : append();
    }
    // The assignment: say what it was given, and answer as a page that took the file would.
    page.assigned.push(params);
    return {
      result: {
        value: {
          ok: true,
          files: [{ name: "clip.mp4", size: 0, type: "video/mp4" }],
          delivered_by: "input",
        },
      },
    };
  };
  return page;
}

async function browserWithTab(options = {}) {
  const page = stagingPage();
  const b = await attachedBrowser("100", {
    exported: EXPORTED,
    live: "sessions",
    cdp: (...args) => page.cdp(...args),
    ...options,
  });
  const tab = b.addTab({ active: false });
  b.worker.holdTab(b.session, b.copy(tab), "opened");
  await settle();
  return { b, page, tabId: tab.id, state: b.session.tabs.get(tab.id) };
}

// A file cut into pieces of @p piece bytes, each as base64.
function pieces(bytes, piece) {
  const out = [];
  for (let at = 0; at < bytes.length; at += piece) {
    out.push(Buffer.from(bytes.subarray(at, at + piece)).toString("base64"));
  }
  return out.length ? out : [""];
}

function randomBytes(size) {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 1) {
    bytes[i] = (i * 2654435761) % 251;
  }
  return bytes;
}

async function stage(b, tabId, id, data, seq, total, size, extra = {}) {
  return command(b.port, "uploadStage", {
    tab_id: tabId,
    upload_id: id,
    seq,
    total,
    size,
    data,
    ...extra,
  });
}

test("the page folds what it gathers into a Blob, and it comes back byte for byte", async () => {
  const w = loadWorker(EXPORTED);
  const file = randomBytes(5000);
  const target = { blob: new Blob([]), pending: [], pendingBytes: 0, bytes: 0 };
  // Rebuilt from its source, as the page receives it: the worker sends the text, not the function.
  const stageAppend = new Function(`return (${String(w.stageAppendFn)})`)();
  for (const piece of pieces(file, 700)) {
    stageAppend.call(target, piece, 1500);
  }
  // Folded at least once along the way, with the rest still gathering.
  assert.ok(target.blob.size >= 1500);
  assert.equal(target.bytes, file.length);
  const whole = new Blob([target.blob, ...target.pending]);
  assert.deepEqual(new Uint8Array(await whole.arrayBuffer()), file);
});

// The functions below as the page gets them, from their source.
const inPage = (name) =>
  new Function(`return (${String(loadWorker(EXPORTED)[name])})`)();

test("the page copies the files Chrome opened for it, and only refers to large ones", async () => {
  const takeFiles = inPage("takeFilesFn");
  const files = [
    new File(["one"], "1.txt", { lastModified: 1000 }),
    new File(["three"], "3.txt", { lastModified: 3000 }),
  ];
  const copied = await takeFiles.call({ files }, [3, 5], 8);
  assert.deepEqual(
    copied.files.map(({ lastModified }) => lastModified),
    [1000, 3000],
  );
  assert.equal(await copied.files[1].blob.text(), "three");
  assert.ok(copied.files.every(({ blob }, i) => blob !== files[i]));
  // A byte over what is copied: the files themselves, which stay on the disk.
  const referred = await takeFiles.call({ files }, [3, 5], 7);
  assert.ok(referred.files.every(({ blob }, i) => blob === files[i]));
  // Not the files that were meant, or none that can be read: there or not, and copied or not.
  assert.equal(await takeFiles.call({ files }, [3, 6], 100), null);
  assert.equal(await takeFiles.call({ files }, [3], 100), null);
  const gone = {
    size: 3,
    arrayBuffer: () => Promise.reject(new Error("NotFoundError")),
    slice: () => gone,
  };
  for (const copyUpTo of [100, 0]) {
    assert.equal(await takeFiles.call({ files: [gone] }, [3], copyUpTo), null);
  }
});

test("a delivery is made of files taken, files gathered and base64 alike", async () => {
  const files = inPage("deliveredFiles")(
    [
      {
        stage: 0,
        at: 1,
        name: "b.txt",
        mime: "text/plain",
        rel_path: "in/b.txt",
      },
      { stage: 1, name: "c.bin", mime: "" },
      { data: Buffer.from("last").toString("base64"), name: "d", mime: "a/b" },
    ],
    [
      { files: [null, { blob: new Blob(["taken"]), lastModified: 5000 }] },
      { blob: new Blob(["gath"]), pending: [Buffer.from("ered")] },
    ],
  );
  assert.deepEqual(
    await Promise.all(
      files.map(async (f) => [
        f.name,
        f.type,
        f.webkitRelativePath,
        await f.text(),
      ]),
    ),
    [
      ["b.txt", "text/plain", "in/b.txt", "taken"],
      ["c.bin", "", undefined, "gathered"],
      ["d", "a/b", undefined, "last"],
    ],
  );
  assert.equal(files[0].lastModified, 5000);
  assert.ok(Date.now() - files[1].lastModified < 60000);
});

const ON_DISK = [
  { path: "/home/me/a.txt", name: "a.txt", mime: "text/plain", size: 3 },
  { path: "/home/me/b.txt", name: "b.txt", mime: "text/plain", size: 4 },
];

test("files are opened by their paths in the page they are for", async () => {
  for (const kind of ["input", "picker"]) {
    const { b, page, tabId, state } = await browserWithTab();
    state.fileChooser = { kind, backendNodeId: 7, multiple: true };
    const reply = await command(b.port, "upload", {
      tab_id: tabId,
      files: ON_DISK,
    });
    assert.equal(reply.type, "result", JSON.stringify(reply));
    assert.equal(reply.payload.needs_bytes, undefined);
    const realm = kind === "input" ? "node-7" : "window";
    assert.deepEqual(JSON.parse(JSON.stringify(page.opened)), [
      {
        realm,
        input: "input-1",
        paths: ON_DISK.map((f) => f.path),
        sizes: [3, 4],
      },
    ]);
    const [{ objectId, arguments: given }] = page.assigned;
    assert.equal(objectId, realm);
    assert.equal(given.at(-1).objectId, "taken");
    assert.deepEqual(
      Array.from(given[0].value, ({ stage: from, at, name }) => [
        from,
        at,
        name,
      ]),
      [
        [0, 0, "a.txt"],
        [0, 1, "b.txt"],
      ],
    );
    assert.doesNotMatch(JSON.stringify(given), /home/, "the page gets no path");
    assert.equal(state.fileChooser, null);
  }
});

// An upload sends the page its own functions with the source of these inside. If they were written out
// again there, the tests that call them would cover nothing that ships.
test("the page runs the very functions the tests call, not copies of them", async () => {
  for (const [kind, used] of [
    ["input", ["deliveredFiles", "resolveFileInputFrom"]],
    ["picker", ["deliveredFiles"]],
  ]) {
    const { b, page, tabId, state } = await browserWithTab();
    state.fileChooser = { kind, backendNodeId: 7, multiple: true };
    await command(b.port, "upload", { tab_id: tabId, files: ON_DISK });
    const { functionDeclaration } = page.assigned[0];
    assert.equal(
      typeof new Function(`return (${functionDeclaration})`)(),
      "function",
    );
    for (const name of used) {
      const source = String(b.worker[name]);
      assert.ok(functionDeclaration.includes(source), `${kind}: ${name}`);
      const calls = functionDeclaration.replace(source, "").split(name + "(");
      assert.equal(calls.length, 2, `${kind} calls ${name} once`);
    }
  }
});

test("files Chrome cannot open are asked for, and the page's picker waits on", async () => {
  for (const kind of ["input", "picker"]) {
    for (const what of ["allowed", "readable"]) {
      const { b, page, tabId, state } = await browserWithTab();
      const chooser = { kind, backendNodeId: 7, multiple: true };
      state.fileChooser = chooser;
      page[what] = false;
      const { payload } = await command(b.port, "upload", {
        tab_id: tabId,
        files: ON_DISK,
      });
      assert.equal(payload.needs_bytes, true, `${kind}, not ${what}`);
      assert.equal(page.assigned.length, 0);
      assert.equal(state.fileChooser, chooser);
    }
  }
});

test("the server is told whether Chrome opens files for the extension", async () => {
  for (const [allowed, told] of [
    [async () => true, true],
    [async () => false, false],
    [() => Promise.reject(new Error("no")), false],
  ]) {
    const { b, tabId } = await browserWithTab({
      overrides: { "extension.isAllowedFileSchemeAccess": allowed },
    });
    const reply = await command(b.port, "listFrames", { tab_id: tabId });
    assert.equal(reply.opensFilesByPath, told);
  }
});

test("a file's pieces go straight into the page, and the worker keeps only a count", async () => {
  const { b, page, tabId, state } = await browserWithTab();
  state.fileChooser = { kind: "input", backendNodeId: 7, multiple: false };
  const file = randomBytes(3000);
  const parts = pieces(file, 1024);
  for (let seq = 0; seq < parts.length; seq += 1) {
    const reply = await stage(
      b,
      tabId,
      "u-1-0",
      parts[seq],
      seq,
      parts.length,
      file.length,
    );
    assert.equal(reply.type, "result", JSON.stringify(reply));
    assert.equal(reply.payload.received, seq + 1);
  }
  // Made in the realm of the picker's input, under a group of its own.
  const [staged] = [...page.stages.values()];
  assert.equal(staged.anchor, "node-7");
  assert.match(staged.group, /^ccmcp-upload-\d+$/);
  // The worker holds no byte of it.
  const entry = b.session.uploadChunks.get("u-1-0");
  assert.equal(entry.staged, true);
  assert.equal(entry.next, parts.length);
  assert.equal(entry.bytes, file.length);
  assert.equal(entry.pieces, undefined);
  assert.equal(
    JSON.stringify(entry).includes(parts[0].slice(0, 16)),
    false,
    "no piece is kept in the worker",
  );
  const whole = new Blob([staged.blob, ...staged.pending]);
  assert.deepEqual(new Uint8Array(await whole.arrayBuffer()), file);
});

test("the upload assigns the staged file by its handle, and lets go of it", async () => {
  const { b, page, tabId, state } = await browserWithTab();
  state.fileChooser = { kind: "input", backendNodeId: 7, multiple: false };
  const file = randomBytes(2000);
  const parts = pieces(file, 1500);
  for (let seq = 0; seq < parts.length; seq += 1) {
    await stage(b, tabId, "u-2-0", parts[seq], seq, parts.length, file.length);
  }
  const reply = await command(b.port, "upload", {
    tab_id: tabId,
    files: [
      {
        upload_id: "u-2-0",
        name: "clip.mp4",
        mime: "video/mp4",
        size: file.length,
      },
    ],
  });
  assert.equal(reply.type, "result", JSON.stringify(reply));
  const [assignment] = page.assigned;
  assert.equal(assignment.objectId, "node-7");
  const [delivered, handle] = assignment.arguments;
  assert.deepEqual(JSON.parse(JSON.stringify(delivered.value)), [
    {
      stage: 0,
      name: "clip.mp4",
      mime: "video/mp4",
      size: file.length,
      rel_path: "",
    },
  ]);
  assert.equal(handle.objectId, [...page.stages.keys()][0]);
  // No byte rode along by value, and the page was told to drop what it gathered.
  assert.equal(JSON.stringify(delivered).includes("data"), false);
  assert.equal(b.session.uploadChunks.size, 0);
  await settle();
  assert.ok(page.released.includes([...page.stages.values()][0].group));
});

test("a picker the page opened takes staged files through its window", async () => {
  const { b, page, tabId, state } = await browserWithTab();
  state.fileChooser = { kind: "picker", multiple: false };
  const file = randomBytes(900);
  await stage(b, tabId, "u-3-0", pieces(file, 4096)[0], 0, 1, file.length);
  assert.equal([...page.stages.values()][0].anchor, "window");
  await command(b.port, "upload", {
    tab_id: tabId,
    files: [{ upload_id: "u-3-0", name: "a.bin", mime: "", size: file.length }],
  });
  const [answer] = page.assigned;
  assert.equal(answer.objectId, "window");
  assert.equal(answer.arguments.length, 3);
  assert.equal(answer.arguments[2].objectId, [...page.stages.keys()][0]);
  assert.equal(answer.arguments[0].value[0].stage, 0);
});

test("pieces out of order, oversized, not base64, or past the file's size are refused", async () => {
  const { b, page, tabId, state } = await browserWithTab();
  state.fileChooser = { kind: "input", backendNodeId: 7, multiple: true };
  const piece = Buffer.from("abcdef").toString("base64");
  const error = async (args) => {
    const reply = await stage(b, tabId, ...args);
    assert.equal(reply.type, "error", JSON.stringify(reply));
    return reply.error;
  };
  // Starting anywhere but the first piece.
  assert.match(await error(["u-a", piece, 1, 2, 12]), /out of order/);
  // A gap after the first: the upload ends, and what the page gathered goes.
  await stage(b, tabId, "u-b", piece, 0, 3, 18);
  assert.match(await error(["u-b", piece, 2, 3, 18]), /out of order/);
  assert.equal(b.session.uploadChunks.has("u-b"), false);
  await settle();
  assert.ok(page.released.includes([...page.stages.values()][0].group));
  // Larger than one bridge message.
  const huge = "A".repeat(b.worker.MAX_STAGE_PIECE_BASE64 + 4);
  assert.match(
    await error(["u-c", huge, 0, 1, 1]),
    /larger than one bridge message/,
  );
  // Not base64.
  assert.match(await error(["u-d", "not base64!", 0, 1, 8]), /not base64/);
  // More than the file's size.
  assert.match(
    await error(["u-e", piece, 0, 1, 2]),
    /more than the file's size/,
  );
  // Past what this extension delivers for one file, whatever it is told.
  assert.match(
    await error(["u-f", piece, 0, 1, b.worker.MAX_STAGED_UPLOAD_BYTES + 1]),
    /larger than this extension delivers/,
  );
  // And the upload that names a file whose pieces did not all arrive assigns nothing.
  await stage(b, tabId, "u-g", piece, 0, 2, 12);
  const reply = await command(b.port, "upload", {
    tab_id: tabId,
    files: [{ upload_id: "u-g", name: "half.bin", mime: "", size: 12 }],
  });
  assert.equal(reply.type, "error");
  assert.match(reply.error, /did not arrive whole/);
  assert.equal(page.assigned.length, 0);
});

test("a piece for a tab the session does not hold is refused", async () => {
  const { b } = await browserWithTab();
  const stranger = b.addTab({ active: false });
  const reply = await stage(b, stranger.id, "u-x", "", 0, 1, 0, {
    backendNodeId: 3,
  });
  assert.equal(reply.type, "error");
  assert.equal(b.session.uploadChunks.size, 0);
});

// Turns enough for a few commands on end, each of which settles after it.
const SEVERAL_COMMANDS = 60;

// Send every piece of a file while the page takes its time over each: what has been answered so far.
async function stagingSlowly(page, b, tabId, parts, size) {
  page.appending = [];
  const answers = [];
  const sent = (async () => {
    for (let seq = 0; seq < parts.length; seq += 1) {
      answers.push(
        await stage(b, tabId, "u-1-0", parts[seq], seq, parts.length, size),
      );
    }
  })();
  await settle(SEVERAL_COMMANDS);
  return { answers, sent };
}

test("three pieces are on their way at once, and the last is there when it is answered", async () => {
  const { b, page, tabId, state } = await browserWithTab();
  state.fileChooser = { kind: "input", backendNodeId: 7, multiple: false };
  const file = randomBytes(5000);
  const { answers, sent } = await stagingSlowly(
    page,
    b,
    tabId,
    pieces(file, 1000),
    file.length,
  );
  const steps = [];
  for (let taken = 0; taken < 5; taken += 1) {
    steps.push([page.appending.length, answers.length]);
    page.appending[taken].done();
    await settle(SEVERAL_COMMANDS);
  }
  assert.deepEqual(steps, [
    [3, 2],
    [4, 3],
    [5, 4],
    [5, 4],
    [5, 4],
  ]);
  await sent;
  assert.ok(answers.every((reply) => reply.type === "result"));
  const { blob, pending } = page.stages.get("stage-1");
  const whole = await new Blob([blob, ...pending]).arrayBuffer();
  assert.deepEqual(new Uint8Array(whole), file);
});

test("a piece the page could not take ends the upload with the next, or the last", async () => {
  // The first of five, of which two are answered by then; and the one before the last of two.
  for (const [count, answered] of [
    [5, 2],
    [2, 1],
  ]) {
    const { b, page, tabId, state } = await browserWithTab();
    state.fileChooser = { kind: "input", backendNodeId: 7, multiple: false };
    const file = randomBytes(count * 1000);
    const { answers, sent } = await stagingSlowly(
      page,
      b,
      tabId,
      pieces(file, 1000),
      file.length,
    );
    assert.equal(answers.length, answered);
    page.appending[0].fail(new Error("Cannot find context with specified id"));
    await settle(SEVERAL_COMMANDS);
    assert.match(
      answers[answered].error,
      /changed while the file was being delivered.*nothing was assigned/s,
    );
    assert.equal(b.session.uploadChunks.size, 0);
    assert.ok(page.released.includes(page.stages.get("stage-1").group));
    for (const { done } of page.appending.slice(1)) {
      done();
    }
    page.appending = null;
    await sent;
    assert.ok(answers.slice(answered).every((reply) => reply.error));
  }
});

test("the page changing mid-delivery ends the upload with its reason", async () => {
  const { b, page, tabId } = await browserWithTab();
  const piece = Buffer.from("012345").toString("base64");
  await stage(b, tabId, "u-n", piece, 0, 2, 12, { backendNodeId: 9 });
  page.gone = true;
  const reply = await stage(b, tabId, "u-n", piece, 1, 2, 12, {
    backendNodeId: 9,
  });
  assert.equal(reply.type, "error");
  assert.match(reply.error, /page changed while the file was being delivered/);
  assert.equal(b.session.uploadChunks.has("u-n"), false);
});

test("a staged file goes with its tab's attachment, and a worker-held one stays", async () => {
  const { b, tabId } = await browserWithTab();
  await stage(b, tabId, "u-p", "", 0, 2, 3, { backendNodeId: 4 });
  b.session.uploadChunks.set("held", { total: 1, pieces: new Map(), bytes: 0 });
  b.fire("debugger.onDetach", { tabId }, "target_closed");
  await settle();
  assert.equal(b.session.uploadChunks.has("u-p"), false);
  assert.equal(b.session.uploadChunks.has("held"), true);
});

test("an armed dialog answer survives an upload's pieces", async () => {
  const { b, tabId, state } = await browserWithTab();
  const armed = await command(b.port, "dialog", {
    tab_id: tabId,
    action: "accept",
  });
  assert.equal(armed.type, "result", JSON.stringify(armed));
  const policy = state.pendingDialogPolicy;
  assert.ok(policy, "the dialog answer is armed");
  await stage(b, tabId, "u-d", "", 0, 1, 0, { backendNodeId: 5 });
  assert.equal(
    state.pendingDialogPolicy,
    policy,
    "still armed for the click it was meant for",
  );
});

test("an older app's pieces still gather in the worker, as before", async () => {
  const { b } = await browserWithTab();
  const reply = await command(b.port, "uploadChunk", {
    upload_id: "legacy",
    seq: 0,
    total: 1,
    data: Buffer.from("hello").toString("base64"),
  });
  assert.equal(reply.type, "result", JSON.stringify(reply));
  assert.equal(b.session.uploadChunks.get("legacy").pieces.size, 1);
  assert.equal(PROTOCOL, 2);
});

// -- Choosers in frames ----------------------------------------------------------------------
//
// The page of the frame suites (frames_model.mjs), as far as files go: a node, and what is made of
// it, is known in the debugger session it is in and in no other, and is gone once its group is let
// go of. `collected` are nodes nothing in the page holds: gone at the next question unless held.

const PICKER_CALL = "__chrome_control_mcp_picker_opened__";
const FILE = Buffer.from("a file");

async function fileShop(options = {}) {
  const objects = new Map();
  const collected = new Set();
  const armed = [];
  const given = [];
  let made = 0;
  const making = (own) => (what, group) => {
    made += 1;
    objects.set(`${own} ${what} ${made}`, { own, what, group });
    return `${own} ${what} ${made}`;
  };
  const cdp = (method, params, session) => {
    const own = session || "page";
    const make = making(own);
    const held = (what) =>
      [...objects.values()].some((one) => one.own === own && one.what === what);
    switch (method) {
      case "DOM.resolveNode": {
        const what = "node-" + params.backendNodeId;
        if (collected.has(`${own} ${what}`) && !held(what)) {
          throw new Error("No node with given id found");
        }
        return { object: { objectId: make(what, params.objectGroup) } };
      }
      case "Runtime.releaseObjectGroup":
        for (const [id, one] of objects) {
          if (one.own === own && one.group === params.objectGroup) {
            objects.delete(id);
          }
        }
        return {};
      case "Page.setInterceptFileChooserDialog":
        armed.push([own, params.enabled]);
        return {};
      case "Runtime.callFunctionOn": {
        const ids = [
          params.objectId,
          ...(params.arguments || []).map((each) => each.objectId),
        ].filter(Boolean);
        const from = ids.map((id) => objects.get(id));
        if (from.some((one) => !one || one.own !== own)) {
          throw new Error("Could not find object with given id");
        }
        const text = params.functionDeclaration;
        if (text.includes("pendingBytes: 0")) {
          const objectId = make(
            "stage for " + from[0].what,
            params.objectGroup,
          );
          return { result: { objectId } };
        }
        if (/new DataTransfer\(\)|state\.pending/.test(text)) {
          given.push([own, from[0].what]);
        }
        const files = [{ name: "a.txt", size: FILE.length, type: "" }];
        const value = { ok: true, files, delivered_by: "input" };
        return { result: { value } };
      }
      default:
        return undefined;
    }
  };
  const root = shop();
  const b = await open(root, {
    exported: ["setCurrentTab", "tabStateOf", "holdTab", "disarmFilePickers"],
    objectOf: (session, { contextId, objectGroup }) =>
      making(session || "page")("window of " + contextId, objectGroup),
    ...options,
    cdp,
  });
  const state = b.session.tabs.get(b.tab.id);
  const chooser = (session, frameId, more = {}) =>
    b.event(
      "Page.fileChooserOpened",
      { backendNodeId: 7, mode: "selectSingle", frameId, ...more },
      session,
    );
  const picker = (id) =>
    b.event("Runtime.bindingCalled", {
      name: PICKER_CALL,
      executionContextId: byId(b.docs, id).context,
      payload: '{"multiple":false}',
    });
  // Everything a browser_upload is on the wire: each piece, then the files' names.
  const upload = async (more = {}) => {
    const data = FILE.toString("base64");
    const named = { upload_id: "u1", size: FILE.length };
    const piece = { ...named, seq: 0, total: 1, data, ...more };
    const staged = await b.tool("uploadStage", piece);
    return staged.error
      ? staged
      : b.tool("upload", { files: [{ ...named, name: "a.txt" }], ...more });
  };
  return {
    ...b,
    state,
    objects,
    collected,
    armed,
    given,
    chooser,
    picker,
    upload,
  };
}

test("an input nothing in the page holds is held until its files come", async () => {
  const b = await fileShop();
  b.chooser("", "MAIN");
  await settle();
  b.collected.add("page node-7");
  assert.deepEqual((await b.upload()).files.length, 1);
  await settle();
  assert.deepEqual([...b.objects.keys()], [], "and is let go of then");
  // One that takes its place lets go of it as well.
  b.chooser("", "MAIN");
  b.chooser("", "MAIN", { backendNodeId: 8 });
  await settle();
  assert.deepEqual(
    [...b.objects.values()].map(({ what }) => what),
    ["node-8"],
  );
});

test("files answer the chooser of the frame that opened it, and only there", async () => {
  for (const [session, frameId, own] of [
    ["", "MAIN", "page"],
    ["", "NEAR", "page"],
    ["other", "OTHER", "other"],
    ["other", "INNER", "other"],
  ]) {
    const b = await fileShop();
    b.chooser(session, frameId);
    await settle();
    b.collected.add("page node-7").add("other node-7");
    const { file_chooser: said } = await b.tool("console");
    assert.equal(said.frame_id, frameId === "MAIN" ? undefined : frameId);
    b.calls.cdp.length = 0;
    const reply = await b.upload();
    assert.equal(reply.error, undefined, frameId);
    const given = b.calls.cdp.filter(
      ({ method, params }) =>
        method === "Runtime.callFunctionOn" && (params.arguments || []).length,
    );
    assert.ok(given.length >= 2, frameId);
    for (const { sessionId } of given) {
      assert.equal(sessionId || "page", own, frameId);
    }
    await settle();
    assert.deepEqual([...b.objects.keys()], [], "nothing is left there");
  }
});

test("a file for an element of a frame is staged in that frame", async () => {
  const b = await fileShop();
  await b.tool("snapshot", { frame_id: "OTHER" });
  b.collected.add("page node-7");
  const reply = await b.upload({ backendNodeId: 7, frame_id: "OTHER" });
  assert.equal(reply.error, undefined);
  // A chooser that waits elsewhere takes no part in it, and is still there.
  b.chooser("", "NEAR");
  const other = await b.upload({ backendNodeId: 9, frame_id: "OTHER" });
  assert.equal(other.error, undefined);
  assert.equal(b.state.fileChooser.frameId, "NEAR");
});

test("pieces go to what the first of them made, though the page asks elsewhere since", async () => {
  const b = await fileShop();
  b.chooser("other", "OTHER");
  const data = FILE.toString("base64");
  const named = { upload_id: "u1", size: 2 * FILE.length };
  const piece = (seq) => ({ ...named, seq, total: 2, data });
  assert.equal((await b.tool("uploadStage", piece(0))).error, undefined);
  b.chooser("", "MAIN");
  assert.equal((await b.tool("uploadStage", piece(1))).received, 2);
  const files = [{ ...named, name: "a.txt" }];
  const { error } = await b.tool("upload", { files });
  assert.match(String(error), /changed while the file was being delivered/);
  await settle();
  assert.deepEqual(
    [...b.objects.values()].map(({ own, what }) => [own, what]),
    [
      ["other", "node-7"],
      ["page", "node-7"],
    ],
    "what the frame gathered is let go of, and both still wait",
  );
});

test("a frame that asks for a file does not cost another its chooser", async () => {
  const policy = { origin_policy: PAY };
  const both = async (times = 1) => {
    const b = await fileShop();
    b.chooser("", "MAIN");
    for (let i = 0; i < times; i += 1) {
      b.chooser("other", "OTHER", { backendNodeId: 8 + i });
    }
    await settle();
    return b;
  };
  // Of a frame the policy blocks, nothing is told but that, and the page's own chooser gets the file.
  for (const times of [1, 9]) {
    const b = await both(times);
    assert.equal(b.objects.size, 2, "one is held for each");
    const { file_chooser: said } = await b.tool("console", policy);
    assert.equal(said.frame_id, undefined);
    assert.equal(said.kind, "input");
    assert.equal(said.blocked_by_policy, undefined);
    assert.equal(said.another_blocked_by_policy, true);
    assert.equal((await b.upload(policy)).error, undefined);
    assert.deepEqual(b.given, [["page", "node-7"]]);
    await settle();
    assert.deepEqual([...b.objects.keys()], []);
  }
  // So it does when that comes out only as the file is on its way there.
  const b = await both();
  await b.tool("console");
  assert.match(String((await b.upload(policy)).error), /polic/);
  assert.equal((await b.upload(policy)).error, undefined);
  assert.deepEqual(b.given, [["page", "node-7"]]);
  // Of two the policy has nothing against the last is meant, or the one named.
  for (const [named, whose] of [
    [{}, ["other", "node-8"]],
    [{ frame_id: "OTHER" }, ["other", "node-8"]],
    [{ frame_id: "MAIN" }, ["page", "node-7"]],
  ]) {
    const c = await both();
    assert.equal((await c.upload(named)).error, undefined);
    assert.deepEqual(c.given, [whose]);
    // What asked before the one that was answered waits no longer, and what asked after it does.
    const { error } = await c.upload();
    assert.equal(Boolean(error), whose[0] === "other", String(error));
  }
});

test("a piece after the first is one question to the page, whatever frame it is for", async () => {
  for (const frameId of ["NEAR", "OTHER"]) {
    const b = await fileShop();
    const session = frameId === "OTHER" ? "other" : "";
    b.chooser(session, frameId);
    const data = FILE.toString("base64");
    const piece = { upload_id: "u1", size: 3 * FILE.length, total: 3, data };
    const asked = async (seq) => {
      b.calls.cdp.length = 0;
      assert.equal(
        (await b.tool("uploadStage", { ...piece, seq })).received,
        seq + 1,
      );
      return b.calls.cdp.map(({ method }) => method);
    };
    const first = await asked(0);
    assert.ok(!first.includes("DOM.scrollIntoViewIfNeeded"), String(first));
    assert.deepEqual(await asked(1), ["Runtime.callFunctionOn"], frameId);
    assert.deepEqual(await asked(2), ["Runtime.callFunctionOn"], frameId);
  }
});

test("a chooser goes with the document that opened it", async () => {
  for (const [session, frameId, end] of [
    ["", "NEAR", (b) => goes(b, "NEAR", "https://shop.test/next")],
    ["", "NEAR", (b) => leaves(b, "NEAR")],
    ["other", "INNER", (b) => goes(b, "INNER", "https://sub.pay.test/next")],
  ]) {
    const b = await fileShop();
    b.chooser(session, frameId);
    goes(b, "FAR", "https://sub.shop.test/next");
    assert.equal(b.state.fileChooser.frameId, frameId, "another's going");
    end(b);
    assert.equal(b.state.fileChooser, null);
    assert.match(String((await b.upload()).error), /none is open/);
    await settle();
    assert.deepEqual([...b.objects.keys()], []);
  }
});

test("a chooser goes with the process that opened it, of which Chrome says only that it is gone", async () => {
  for (const frameId of ["OTHER", "INNER"]) {
    const b = await fileShop();
    b.chooser("other", frameId);
    await settle();
    b.event("Target.detachedFromTarget", { sessionId: "other" });
    assert.match(String((await b.upload()).error), /none is open/);
    assert.equal(b.state.fileChooser, null);
  }
});

test("files for a frame that is not the one that asked for them are given to nobody", async () => {
  for (const [session, frameId, named, whose] of [
    ["", "MAIN", "OTHER", "the page's own"],
    ["other", "OTHER", "NEAR", 'frame "OTHER"\'s'],
    ["other", "OTHER", "MAIN", 'frame "OTHER"\'s'],
  ]) {
    const b = await fileShop();
    b.chooser(session, frameId);
    const { error } = await b.upload({ frame_id: named });
    assert.ok(String(error).includes(`that is open is ${whose}`), error);
    assert.deepEqual(b.given, [], named);
    // It is still there for the frame that did ask, by its name or by none.
    const reply = await b.upload(
      frameId === "MAIN" ? {} : { frame_id: frameId },
    );
    assert.equal(reply.error, undefined);
    assert.deepEqual(b.given, [[session || "page", "node-7"]]);
  }
  const b = await fileShop();
  b.chooser("", "MAIN");
  assert.equal((await b.upload({ frame_id: "MAIN" })).error, undefined);
  assert.deepEqual(b.given, [["page", "node-7"]]);
});

test("of the chooser of a frame the policy blocks, only that there was one is told", async () => {
  const b = await fileShop();
  const policy = { origin_policy: PAY };
  b.chooser("other", "OTHER", { mode: "selectMultiple" });
  const { file_chooser: said } = await b.tool("console", policy);
  assert.deepEqual(said, { tab_id: b.tab.id, blocked_by_policy: true });
  assert.match(String((await b.upload(policy)).error), /none is open/);
  // One of a frame it does not block is told of whole.
  b.chooser("", "NEAR");
  const near = (await b.tool("console", policy)).file_chooser;
  assert.deepEqual([near.frame_id, near.kind], ["NEAR", "input"]);
  assert.equal((await b.upload(policy)).error, undefined);
  assert.deepEqual(b.given, [["page", "node-7"]]);
});

test("a busy page holds up no word of a chooser, and costs no frame its own", async () => {
  // A policy that blocks neither frame, and what it takes to find that out does not answer.
  const policy = { origin_policy: UNRELATED };
  for (const [frameId, busy] of [
    ["OTHER", ""],
    ["INNER", "other"],
  ]) {
    let until = 0;
    const b = await fileShop({
      late: (method, session) =>
        (session || "") === busy && ASKS_PAGE.test(method)
          ? Math.max(0, until - Date.now())
          : 0,
    });
    await b.tool("network", policy);
    b.chooser("other", frameId);
    await settle();
    const started = Date.now();
    until = started + 2500;
    const { file_chooser: said } = await b.tool("network", policy);
    assert.ok(Date.now() - started < 1500, frameId);
    assert.equal(said.blocked_by_policy, undefined, frameId);
    assert.ok(said.kind === "input" || /asked for a file/.test(said.note));
    until = 0;
    // Asked nothing more until it has answered what it was asked meanwhile.
    const asked = [b.state.itself, ...b.state.childSessions.values()];
    await Promise.all(asked.map((each) => each.unanswered));
    assert.equal((await b.upload(policy)).error, undefined);
    assert.deepEqual(b.given, [["other", "node-7"]]);
  }
});

test("files on their way to one frame's chooser are not given to another's that took its place", async () => {
  const policy = { origin_policy: { blocked: ["https://sub.shop.test"] } };
  const data = FILE.toString("base64");
  const named = { upload_id: "u1", size: FILE.length };
  const piece = { ...named, seq: 0, total: 1, data };
  for (const cmd of ["uploadStage", "uploadChunk"]) {
    let swap = null;
    // As the upload looks for the frame that asked.
    const b = await fileShop({
      late: (method, session) => {
        if (!swap || session || method !== "Page.getFrameTree") {
          return 0;
        }
        setTimeout(swap, 40);
        swap = null;
        return 80;
      },
    });
    b.chooser("", "NEAR");
    assert.equal(
      (await b.tool(cmd, { ...piece, ...policy })).error,
      undefined,
      cmd,
    );
    swap = () => b.chooser("", "FAR", { backendNodeId: 9 });
    const files = [{ ...named, name: "a.txt" }];
    const { error } = await b.tool("upload", { files, ...policy });
    assert.equal(swap, null, "it was looked for");
    // Its own frame may have them. The other one, which the policy blocks, never.
    const own = b.given.filter(([, what]) => what === "node-7");
    assert.deepEqual(b.given, own, cmd);
    assert.equal(own.length === 0, Boolean(error), cmd);
  }
});

test("choosers are no longer caught where they were, though the page has left it since", async () => {
  const b = await fileShop();
  await b.tool("pressKey", { keys: "Escape" });
  b.armed.length = 0;
  // Chrome names the frames of a page it had kept before the page itself.
  b.event("Page.frameNavigated", {
    frame: { id: "MAIN", url: "https://shop.test/2" },
    type: "Navigation",
  });
  assert.equal(b.state.childSessions.size, 0);
  await b.worker.disarmFilePickers(b.state);
  assert.deepEqual(b.armed.sort(), [
    ["other", false],
    ["page", false],
  ]);
});

// The windows of two of the shop's documents, in which what the worker sends about pickers runs for real.
function pickerWindows() {
  const windows = new Map();
  for (const id of ["MAIN", "NEAR"]) {
    const page = { DOMException, setTimeout: () => 0, asked: 0, caught: 0 };
    const leaving = [];
    page.window = page;
    page[PICKER_CALL] = () => {
      page.caught += 1;
    };
    page.addEventListener = (type, heard) =>
      type === "pagehide" && leaving.push(heard);
    page.leave = () => {
      for (const heard of leaving) {
        heard();
      }
    };
    page.showOpenFilePicker = () => {
      page.asked += 1;
      return Promise.resolve([]);
    };
    // Asks for a file, and says who heard it: Chrome or the agent.
    page.ask = () => {
      Object.assign(page, { asked: 0, caught: 0 });
      const answer = page.showOpenFilePicker();
      answer.catch(() => {});
      return { chrome: page.asked, agent: page.caught, answer };
    };
    windows.set(id, vm.createContext(page));
  }
  return windows;
}
const CHROMES = { chrome: 1, agent: 0 };
const AGENTS = { chrome: 0, agent: 1 };
const heardBy = ({ chrome, agent }) => ({ chrome, agent });

test("a page has Chrome's own picker back once the debugger is gone from it", async () => {
  const windows = pickerWindows();
  const inject = [];
  let b = null;
  b = await fileShop({
    // Whoever enables Runtime is told of the documents there are.
    late: (method, session) => {
      if (b && method === "Runtime.enable" && !session) {
        b.docs.filter((doc) => !doc.session).forEach(b.context);
      }
      return 0;
    },
    run: (id, expression) =>
      windows.has(id) && /__chrome_control_mcp_picker__/.test(expression)
        ? vm.runInContext(expression, windows.get(id))
        : undefined,
    overrides: {
      "scripting.executeScript": ({ target, world, func, args }) => {
        if (!String(args).includes("picker")) {
          return Promise.resolve([]);
        }
        inject.push([{ ...target }, world]);
        for (const page of windows.values()) {
          page.args = args;
          vm.runInContext(`(${func})(...args)`, page);
        }
        return Promise.resolve([]);
      },
    },
  });
  b.state.attached = false; // it comes again, with these windows there
  await b.tool("console");
  await b.tool("pressKey", { keys: "Escape" });
  for (const page of windows.values()) {
    assert.deepEqual(heardBy(page.ask()), AGENTS);
  }
  // The user ends control from Chrome's own bar.
  inject.length = 0;
  b.fire("debugger.onDetach", { tabId: b.tab.id }, "canceled_by_user");
  await settle();
  assert.deepEqual(inject, [[{ tabId: b.tab.id, allFrames: true }, "MAIN"]]);
  for (const [id, page] of windows) {
    assert.deepEqual(heardBy(page.ask()), CHROMES, id);
  }
  // The agent takes the same page up again.
  await b.tool("pressKey", { keys: "Escape" });
  for (const [id, page] of windows) {
    assert.deepEqual(heardBy(page.ask()), AGENTS, id);
  }
});

test("a page that is left while its pickers are caught is not found so when it comes back", async () => {
  const { filePickerShimScript: shim, filePickerArmScript: arm } =
    pickerScripts;
  const page = pickerWindows().get("MAIN");
  vm.runInContext(shim(), page);
  vm.runInContext(arm(true), page);
  const { answer, ...heard } = page.ask();
  assert.deepEqual(heard, AGENTS);
  page.leave();
  await assert.rejects(answer, { name: "AbortError" });
  assert.deepEqual(heardBy(page.ask()), CHROMES);
  // It is the agent's again when that is still at work there.
  vm.runInContext(arm(true), page);
  assert.deepEqual(heardBy(page.ask()), AGENTS);
});

test("choosers are caught in every process of a page, and in frames that come later", async () => {
  const b = await fileShop();
  await b.tool("pressKey", { keys: "Escape" });
  assert.deepEqual(b.armed, [
    ["other", true],
    ["page", true],
  ]);
  // A frame of another site that comes while they are.
  b.armed.length = 0;
  const late = {
    id: "LATE",
    session: "late",
    url: "https://late.test/",
    parent: byId(b.docs, "MAIN"),
  };
  b.docs.push(late);
  b.attach(late);
  await settle();
  assert.deepEqual(b.armed, [["late", true]]);
  b.armed.length = 0;
  await b.worker.disarmFilePickers(b.state);
  assert.deepEqual(b.armed.map(([own]) => own).sort(), [
    "late",
    "other",
    "page",
  ]);
  assert.ok(b.armed.every(([, on]) => on === false));
  // Once they are not, none is asked to.
  b.armed.length = 0;
  late.session = "last";
  b.attach(late);
  await settle();
  assert.deepEqual(b.armed, []);
});

test("a frame that does not answer does not hold up what may open a chooser", async () => {
  let asked = 0;
  const b = await fileShop({
    late: (method, session) => {
      const silent =
        session === "other" && method === "Page.setInterceptFileChooserDialog";
      asked += Number(silent);
      return silent ? 20000 : 0;
    },
  });
  const started = Date.now();
  const { error } = await b.tool("pressKey", { keys: "Escape" });
  assert.equal(error, undefined);
  assert.equal(asked, 1);
  assert.ok(Date.now() - started < 2500, String(Date.now() - started));
});

test("showOpenFilePicker is caught in the page and in frames of its origin, and no other", async () => {
  const b = await fileShop();
  const contexts = (ids) => ids.map((id) => byId(b.docs, id).context);
  const ranIn = (what) =>
    b.calls.cdp
      .filter(({ params }) => what.test((params || {}).expression))
      .map(({ params }) => params.contextId);
  const armedIn = () => ranIn(/s\.armed=true/);
  b.calls.cdp.length = 0;
  await b.tool("pressKey", { keys: "Escape" });
  assert.deepEqual(armedIn(), contexts(["MAIN", "NEAR", "UNSEEN", "SPECK"]));
  // A page of the same origin that comes to a frame meanwhile, and one of another.
  b.calls.cdp.length = 0;
  goes(b, "NEAR", "https://shop.test/next");
  goes(b, "SPECK", "https://sub.shop.test/speck");
  await settle();
  assert.deepEqual(armedIn(), contexts(["NEAR"]));
  // Its picker is answered in its own window.
  b.picker("NEAR");
  assert.equal(b.state.fileChooser.frameId, "NEAR");
  b.calls.cdp.length = 0;
  await b.upload();
  const [near] = contexts(["NEAR"]);
  assert.deepEqual(
    b.calls.cdp
      .filter(({ params }) => params && params.expression === "window")
      .map(({ params }) => params.contextId),
    [near, near],
    "both the piece and the answer",
  );
  // A frame Chrome gives no picker is not given the file for asking.
  b.state.fileChooser = null;
  b.picker("FAR");
  assert.equal(b.state.fileChooser, null);
  b.picker("MAIN");
  assert.equal(b.state.fileChooser.frameId, "");
  // What catches it is put into the frames that are there when the debugger comes, and taken off
  // when it goes.
  const places = contexts(["MAIN", "UNSEEN", "NEAR"]);
  b.state.attached = false;
  b.calls.cdp.length = 0;
  await b.tool("console");
  assert.deepEqual(ranIn(/nativePicker=window\./), places);
  b.calls.cdp.length = 0;
  await b.tool("release");
  assert.deepEqual(ranIn(/s\.restore\(\)/), places);
});
