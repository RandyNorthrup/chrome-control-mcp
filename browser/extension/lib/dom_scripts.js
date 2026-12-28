// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
// In-page serialized DOM helpers and script builders for changes, clipboard, forms, scroll, and presence.

import {
  AGENT_CURSOR_ID,
  CLIPBOARD_BINDING,
  CLIPBOARD_PAGE_CALL_MS,
  CLIPBOARD_STATE_KEY,
  CONTROL_BADGE_ID,
  CONTROL_FRAME_ID,
  DOM_MANY_MIN,
  DOM_MANY_SHARE,
  MAX_FOCUS_NAME_CHARS,
  MODIFIER_BITS,
  PICKER_ABANDON_MS,
  PICKER_BINDING,
  PICKER_STATE_KEY,
  PRESENCE_IDS,
  SCROLL_END_PAGE_TIMEOUT_MS,
} from "./constants.js";

// The page's change counter, installed in every document the tab loads: a MutationObserver that
// counts nodes added and removed, text changed and attributes changed, and remembers when it last
// counted. It skips the extension's own frame, badge and cursor, and `style` attributes, which an
// animation rewrites every frame without the page changing. It also gives each element that takes
// focus a number, so a reply can tell focus moved without holding a reference to the element.
// Counts only -- no mutation record is kept. It lives in the page's world, so a page can lie to it;
// what it costs a lying page is an inaccurate hint about its own changes, nothing more.
export function domChangesFn() {
  const KEY = "__chrome_control_mcp_changes__";
  if (window[KEY]) {
    return;
  }
  const OURS = "__chrome_control_mcp_";
  const isOurs = (node) => {
    for (let n = node; n; n = n.parentNode || n.host || null) {
      if (n.id && String(n.id).startsWith(OURS)) {
        return true;
      }
    }
    return false;
  };
  const state = { count: 0, styleCount: 0, last: performance.now() };
  let told = null; // who is to hear of the next change (see awaitChangeFn)
  const lastStyleVis = new WeakMap();
  const observedRoots = new WeakSet();
  const obsOpts = {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  };
  let observer = null;
  const observeShadowIn = (node, budget) => {
    if (!node || budget.left <= 0 || isOurs(node)) {
      return;
    }
    const stack = [node];
    while (stack.length > 0 && budget.left > 0) {
      const cur = stack.pop();
      budget.left -= 1;
      if (cur && cur.shadowRoot && !observedRoots.has(cur.shadowRoot)) {
        observedRoots.add(cur.shadowRoot);
        observer.observe(cur.shadowRoot, obsOpts);
        if (cur.shadowRoot.children) {
          for (let i = 0; i < cur.shadowRoot.children.length; i += 1) {
            stack.push(cur.shadowRoot.children[i]);
          }
        }
      }
      if (cur && cur.children) {
        for (let i = 0; i < cur.children.length; i += 1) {
          stack.push(cur.children[i]);
        }
      }
    }
  };
  observer = new MutationObserver((records) => {
    for (const record of records) {
      if (isOurs(record.target)) {
        continue;
      }
      if (record.type === "attributes" && record.attributeName === "style") {
        // Track visibility-related inline style toggles separately from state.count so CSS
        // transform/position animations never churn changes.dom or quietMs, while a modal/menu
        // toggled via style.display/visibility/opacity still invalidates the snapshot cache.
        const s = record.target && record.target.style;
        if (s) {
          const vis =
            s.display +
            "|" +
            s.visibility +
            "|" +
            s.opacity +
            "|" +
            s.pointerEvents +
            "|" +
            s.contentVisibility;
          if (lastStyleVis.get(record.target) !== vis) {
            lastStyleVis.set(record.target, vis);
            state.styleCount += 1;
          }
        }
        continue;
      }
      let counted = 1;
      if (record.type === "childList") {
        counted = 0;
        const shadowBudget = { left: 256 };
        for (const node of record.addedNodes) {
          const ours = node.id && String(node.id).startsWith(OURS);
          counted += ours ? 0 : 1;
          if (!ours && node.nodeType === 1) {
            observeShadowIn(node, shadowBudget);
          }
        }
        for (const node of record.removedNodes) {
          counted += node.id && String(node.id).startsWith(OURS) ? 0 : 1;
        }
      }
      if (counted > 0) {
        state.count += counted;
        state.last = performance.now();
      }
    }
    if (told && told.seen !== state.count + state.styleCount) {
      const { tell } = told;
      told = null;
      tell();
    }
  });
  observedRoots.add(document);
  observer.observe(document, obsOpts);
  if (document.documentElement) {
    observeShadowIn(document.documentElement, { left: 4000 });
  }
  const focusIds = new WeakMap();
  let nextFocusId = 1;
  const focused = () => {
    let el = document.activeElement;
    while (el && el.shadowRoot && el.shadowRoot.activeElement) {
      el = el.shadowRoot.activeElement;
    }
    return el && el !== document.body && el !== document.documentElement
      ? el
      : null;
  };
  const roleOf = (el) => {
    const explicit = el.getAttribute("role");
    if (explicit) {
      return explicit.split(/\s+/)[0];
    }
    const tag = el.tagName.toLowerCase();
    const type = String(el.type || "").toLowerCase();
    if (tag === "a" && el.hasAttribute("href")) {
      return "link";
    }
    if (tag === "button") {
      return "button";
    }
    if (tag === "select") {
      return el.multiple ? "listbox" : "combobox";
    }
    if (tag === "textarea") {
      return "textbox";
    }
    if (tag === "input") {
      if (type === "checkbox" || type === "radio") {
        return type;
      }
      if (["button", "submit", "reset", "image"].includes(type)) {
        return "button";
      }
      if (type === "range") {
        return "slider";
      }
      return type === "search" ? "searchbox" : "textbox";
    }
    if (el.isContentEditable) {
      return "textbox";
    }
    return tag;
  };
  const nameOf = (el) => {
    const byIds = (ids) =>
      ids
        .split(/\s+/)
        .map((id) => document.getElementById(id))
        .filter(Boolean)
        .map((n) => n.textContent)
        .join(" ");
    const labelled = el.getAttribute("aria-labelledby");
    const candidates = [
      el.getAttribute("aria-label"),
      labelled ? byIds(labelled) : "",
      el.labels && el.labels.length ? el.labels[0].textContent : "",
      el.getAttribute("placeholder"),
      el.getAttribute("title"),
      el.getAttribute("alt"),
      ["button", "submit", "reset"].includes(String(el.type || ""))
        ? el.value
        : "",
      el.tagName === "INPUT" ||
      el.tagName === "TEXTAREA" ||
      el.tagName === "SELECT"
        ? ""
        : el.textContent,
    ];
    for (const candidate of candidates) {
      const text = String(candidate || "")
        .replace(/\s+/g, " ")
        .trim();
      if (text) {
        return text.slice(0, 80);
      }
    }
    return "";
  };
  Object.defineProperty(window, KEY, {
    value: Object.freeze({
      total: () => state.count + state.styleCount,
      // Call @p tell once there has been a change since the total was @p seen, which there may have
      // been already. Only the last to ask is told.
      changedSince(seen, tell) {
        if (state.count + state.styleCount !== seen) {
          tell();
        } else {
          told = { seen, tell };
        }
      },
      read(describe) {
        const el = focused();
        let focusId = 0;
        if (el) {
          if (!focusIds.has(el)) {
            focusIds.set(el, nextFocusId++);
          }
          focusId = focusIds.get(el);
        }
        return {
          count: state.count,
          styleCount: state.styleCount,
          quietMs: Math.round(performance.now() - state.last),
          elements: describe ? document.getElementsByTagName("*").length : 0,
          focusId,
          focus: describe && el ? { role: roleOf(el), name: nameOf(el) } : null,
          // Whether the keyboard is with this document, and whether with a frame inside it.
          hasFocus: document.hasFocus(),
          focusInside: Boolean(el) && /^i?frame$/i.test(el.tagName),
        };
      },
    }),
    enumerable: false,
  });
}

// In the page: wait @p ms, or until the page has changed since its counter stood at @p seen (null: since
// now) if that is sooner, but @p rest at the least. The times are kept here and not by the counter,
// which a page can put one of its own in the place of. Resolves to where the counter stands then, null for
// want of one, and to whether that is somewhere else.
export function awaitChangeFn(ms, rest, seen) {
  const counter = window.__chrome_control_mcp_changes__;
  const stands = () => {
    const total = counter && counter.total ? Number(counter.total()) : NaN;
    return Number.isFinite(total) ? total : null;
  };
  const from = seen === null ? stands() : seen;
  return new Promise((resolve) => {
    const end = () => {
      const total = stands();
      resolve({ total, changed: total !== from });
    };
    setTimeout(end, ms);
    if (from !== null && counter && counter.changedSince) {
      setTimeout(() => counter.changedSince(from, end), rest);
    }
  });
}

export const DOM_CHANGES_SCRIPT = "(" + domChangesFn.toString() + ")();";

export function domChangesScript() {
  return DOM_CHANGES_SCRIPT;
}

// How much a change of `delta` counted changes is, on a page of `elements` elements.
export function domChangeLevel(delta, elements) {
  if (!(delta > 0)) {
    return "none";
  }
  const many = Math.max(DOM_MANY_MIN, (Number(elements) || 0) * DOM_MANY_SHARE);
  return delta >= many ? "many" : "some";
}

// The focused element as a reply line says it: its role, and its name in quotes when it has one.
export function describeFocus(focus) {
  const role = String(focus.role || "").slice(0, 32) || "element";
  const name = String(focus.name || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_FOCUS_NAME_CHARS);
  return name ? role + ' "' + name + '"' : role;
}

// The `changes` an action reports, from what was read before it and after it. Each key is there
// only when its change happened, except `dom`, which says "none" too -- that is the answer an
// agent most often needs. A tab whose document was replaced says "new document" and nothing about
// focus, which belonged to the old one.
export function summarizeChanges(before, after) {
  const changes = {};
  if (
    after.url !== undefined &&
    before.url !== undefined &&
    after.url !== before.url
  ) {
    changes.url = after.url;
  }
  if (
    after.title !== undefined &&
    before.title !== undefined &&
    after.title !== before.title
  ) {
    changes.title = after.title;
  }
  if (after.dialogs > before.dialogs) {
    changes.dialog = after.lastDialog
      ? {
          type: after.lastDialog.type,
          message: after.lastDialog.message,
          accepted: after.lastDialog.accepted,
          ...(after.lastDialog.blocked_by_policy
            ? { blocked_by_policy: true }
            : {}),
        }
      : { opened: after.dialogs - before.dialogs };
  }
  if (after.errors > before.errors) {
    changes.console_errors = after.errors - before.errors;
  }
  if (after.epoch !== before.epoch) {
    changes.dom = "new document";
    return changes;
  }
  if (before.page && after.page) {
    changes.dom = domChangeLevel(
      after.page.count - before.page.count,
      after.page.elements,
    );
    if (
      changes.dom === "none" &&
      (changes.url !== undefined ||
        (after.spaNavCount !== undefined &&
          before.spaNavCount !== undefined &&
          after.spaNavCount !== before.spaNavCount))
    ) {
      changes.dom = "some";
    }
    if (after.page.focus && after.page.focusId !== before.page.focusId) {
      changes.focus = describeFocus(after.page.focus);
    }
  } else if (
    changes.url !== undefined ||
    (after.spaNavCount !== undefined &&
      before.spaNavCount !== undefined &&
      after.spaNavCount !== before.spaNavCount)
  ) {
    changes.dom = "some";
  }
  return changes;
}

// The stand-in for showOpenFilePicker. Runs in the page; closes over nothing. While disarmed it is
// the browser's own picker, untouched. In a page that has it already it is put back in place. A page that
// is left disarms it: Chrome may keep the page whole and show it again when nobody controls the tab.
export const FILE_PICKER_SHIM_SCRIPT =
  "(function(){var K=" +
  JSON.stringify(PICKER_STATE_KEY) +
  ",B=" +
  JSON.stringify(PICKER_BINDING) +
  ";if(window[K]){if(window[K].install){window[K].install();}return;}" +
  "if(typeof window.showOpenFilePicker!=='function'){return;}" +
  "var nativePicker=window.showOpenFilePicker;" +
  "var letGo=function(){state.armed=false;" +
  "if(state.pending){var p=state.pending;state.pending=null;" +
  "p.reject(new DOMException('The user aborted a request.','AbortError'));}};" +
  "var state={armed:false,pending:null," +
  "install:function(){window.showOpenFilePicker=standIn;}," +
  "restore:function(){letGo();window.showOpenFilePicker=nativePicker;}};" +
  "Object.defineProperty(window,K,{value:state});" +
  "var standIn=function showOpenFilePicker(options){" +
  "if(!state.armed){return nativePicker.apply(this,arguments);}" +
  "var multiple=Boolean(options&&options.multiple);" +
  "return new Promise(function(resolve,reject){" +
  "if(state.pending){state.pending.reject(new DOMException('The user aborted a request.','AbortError'));}" +
  "var entry={resolve:resolve,reject:reject,multiple:multiple};state.pending=entry;" +
  "setTimeout(function(){if(state.pending===entry){state.pending=null;" +
  "reject(new DOMException('The user aborted a request.','AbortError'));}}," +
  PICKER_ABANDON_MS +
  ");try{window[B](JSON.stringify({multiple:multiple}));}catch(e){}});};state.install();" +
  "window.addEventListener('pagehide',letGo);})();";

export function filePickerShimScript() {
  return FILE_PICKER_SHIM_SCRIPT;
}

export const FILE_PICKER_ARM_TRUE =
  "(function(){var s=window[" +
  JSON.stringify(PICKER_STATE_KEY) +
  "];if(s){s.armed=true;}})()";

export const FILE_PICKER_ARM_FALSE =
  "(function(){var s=window[" +
  JSON.stringify(PICKER_STATE_KEY) +
  "];if(s){s.armed=false;}})()";

export const FILE_PICKER_RESTORE_SCRIPT =
  "(function(){var s=window[" +
  JSON.stringify(PICKER_STATE_KEY) +
  "];if(s&&typeof s.restore==='function'){s.restore();}})()";

export function filePickerArmScript(armed) {
  return armed ? FILE_PICKER_ARM_TRUE : FILE_PICKER_ARM_FALSE;
}

export function filePickerRestoreScript() {
  return FILE_PICKER_RESTORE_SCRIPT;
}

// The clipboard operation a chord performs, or null for any other chord. Copy, cut and paste with
// Control or Command on every platform -- an agent rarely knows which one the browser runs on, and
// either is what it means -- plus Insert and Delete's own clipboard chords, and the two ways of
// asking for a paste without formatting.
export function clipboardChord(def, modifiers) {
  const { shift, control, alt, meta } = MODIFIER_BITS;
  const primary = modifiers === control || modifiers === meta;
  const primaryShift =
    modifiers === (control | shift) || modifiers === (meta | shift);
  switch (def.code) {
    case "KeyC":
      return primary ? "copy" : null;
    case "KeyX":
      return primary ? "cut" : null;
    case "KeyV":
      if (primary) {
        return "paste";
      }
      return primaryShift || modifiers === (meta | shift | alt)
        ? "pastePlain"
        : null;
    case "Insert":
      if (modifiers === control) {
        return "copy";
      }
      return modifiers === shift ? "paste" : null;
    case "Delete":
      return modifiers === shift ? "cut" : null;
    default:
      return null;
  }
}

// Runs in the page. Where a copy or paste lands: the focused element, followed through open shadow
// roots and into the frames this document can reach. Focus inside a frame from another site is
// reported rather than guessed past -- no script here can reach into it.
export function clipboardTargetFn() {
  let doc = document;
  let el = doc.activeElement;
  for (let guard = 0; guard < 32 && el; guard += 1) {
    if (el.shadowRoot && el.shadowRoot.activeElement) {
      el = el.shadowRoot.activeElement;
      continue;
    }
    if (el.tagName === "IFRAME" || el.tagName === "FRAME") {
      let inner;
      try {
        inner = el.contentDocument;
      } catch (_e) {
        inner = null;
      }
      if (!inner) {
        return { doc, el, crossFrame: true };
      }
      doc = inner;
      el = inner.activeElement;
      continue;
    }
    break;
  }
  return { doc, el: el || doc.body || doc.documentElement, crossFrame: false };
}

// Runs in the page, and inside the page's stand-in for execCommand. What a real copy (or cut) of
// @p el in @p doc gives the clipboard. The page is asked first, exactly as a browser asks it: a copy
// event carrying an empty DataTransfer, fired where the selection is. What the page put there is
// believed when it cancelled the event -- that is how a page says "copy this instead". Otherwise the
// selection is taken: the selected part of a text field, or the document's selection as text and
// markup. A password field gives nothing, as it does to a real copy.
export function clipboardCaptureFn(doc, el, cut) {
  const win = doc.defaultView;
  const isField = (node) =>
    Boolean(node) &&
    (node.tagName === "TEXTAREA" ||
      (node.tagName === "INPUT" &&
        /^(text|search|url|tel|email|password|number)?$/i.test(
          node.type || "",
        )));
  const selection = win.getSelection();
  const anchor =
    selection && selection.rangeCount > 0 ? selection.anchorNode : null;
  const anchorEl = anchor
    ? anchor.nodeType === 1
      ? anchor
      : anchor.parentElement
    : null;
  // The field whose text is selected. Usually the focused one; but the copy button every site
  // builds -- a scratch textarea, select(), execCommand('copy') -- selects a field it never focuses,
  // and the document selection then sits at that field, by itself or as a child of its parent.
  let field = isField(el) ? el : null;
  if (!field && isField(anchor)) {
    field = anchor;
  } else if (!field && anchorEl === anchor && anchor) {
    const child = anchor.childNodes[selection.anchorOffset];
    field = isField(child) ? child : null;
  }
  const target = field || anchorEl || el || doc.body;
  const transfer = new win.DataTransfer();
  const event = new win.ClipboardEvent(cut ? "cut" : "copy", {
    clipboardData: transfer,
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  target.dispatchEvent(event);
  if (event.defaultPrevented) {
    return {
      text: transfer.getData("text/plain"),
      html: transfer.getData("text/html"),
      from: "page",
      editable: false,
    };
  }
  if (field) {
    if (String(field.type).toLowerCase() === "password") {
      return { text: "", html: "", from: "selection", password: true };
    }
    const start = field.selectionStart;
    const end = field.selectionEnd;
    const picked =
      typeof start === "number" && typeof end === "number" && end > start
        ? field.value.slice(start, end)
        : "";
    return {
      text: picked,
      html: "",
      from: "selection",
      editable: !field.readOnly && !field.disabled,
    };
  }
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return { text: "", html: "", from: "selection", editable: false };
  }
  const box = doc.createElement("div");
  for (let i = 0; i < selection.rangeCount; i += 1) {
    box.appendChild(selection.getRangeAt(i).cloneContents());
  }
  // Our frame, badge and cursor are not the page's. The selection gives the text of whatever in it
  // is displayed, so they are not while it is asked.
  const OURS = '[id^="__chrome_control_mcp_"]';
  const drawn = [...doc.querySelectorAll(`${OURS}:not([data-ccm-hidden])`)];
  for (const node of drawn) {
    node.setAttribute("data-ccm-hidden", "1");
  }
  const text = selection.toString();
  for (const node of drawn) {
    node.removeAttribute("data-ccm-hidden");
  }
  for (const node of box.querySelectorAll(OURS)) {
    node.remove();
  }
  // A password is for nobody, and a page may keep a copy of it in its markup, as React does.
  for (const secret of box.querySelectorAll("input[type=password][value]")) {
    secret.removeAttribute("value");
  }
  return {
    text,
    html: box.innerHTML,
    from: "selection",
    editable: Boolean(anchorEl && anchorEl.isContentEditable),
  };
}

// Runs in the page: the agent's copy or cut, from wherever focus is.
export function agentCopyFn(findTarget, capture, cut, maxText, maxHtml) {
  const spot = findTarget();
  if (spot.crossFrame) {
    return { crossFrame: true };
  }
  const got = capture(spot.doc, spot.el, cut);
  if (got.text.length > maxText || got.html.length > maxHtml) {
    return { tooLarge: true };
  }
  return got;
}

// Runs in the page. A real paste of @p clip into whatever has focus: a paste event carrying it --
// where nearly every editor and every "paste an image anywhere" page reads a paste -- and then,
// for an editable region whose page did not take the paste event, a beforeinput of type
// insertFromPaste with the same data, which is where some editors read it instead. Text the page
// took from neither is inserted by the caller with a trusted Input.insertText. Markup is only ever
// offered to the page's own handlers, which sanitize it as they would a real paste; nothing here
// inserts it.
export function agentPasteFn(findTarget, clip) {
  const spot = findTarget();
  if (spot.crossFrame) {
    return { handled: "none", crossFrame: true, editable: true, field: true };
  }
  const { doc, el } = spot;
  const win = doc.defaultView;
  const transfer = new win.DataTransfer();
  if (clip.text) {
    transfer.setData("text/plain", clip.text);
  }
  if (clip.html) {
    transfer.setData("text/html", clip.html);
  }
  for (const file of clip.files) {
    const binary = win.atob(file.data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    transfer.items.add(new win.File([bytes], file.name, { type: file.type }));
  }
  const target = {
    tag: String(el.tagName || "")
      .toLowerCase()
      .slice(0, 40),
    id: String(el.id || "").slice(0, 120),
  };
  const paste = new win.ClipboardEvent("paste", {
    clipboardData: transfer,
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  el.dispatchEvent(paste);
  if (paste.defaultPrevented) {
    return { handled: "page", via: "paste", target };
  }
  const field =
    el.tagName === "TEXTAREA" ||
    (el.tagName === "INPUT" &&
      /^(text|search|url|tel|email|password|number)?$/i.test(el.type || ""));
  if (field) {
    return {
      handled: "none",
      editable: !el.readOnly && !el.disabled,
      field: true,
      target,
    };
  }
  if (!el.isContentEditable) {
    return { handled: "none", editable: false, target };
  }
  const before = new win.InputEvent("beforeinput", {
    inputType: "insertFromPaste",
    dataTransfer: transfer,
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  el.dispatchEvent(before);
  if (before.defaultPrevented) {
    return { handled: "page", via: "beforeinput", target };
  }
  return { handled: "none", editable: true, field: false, target };
}

// Runs in the page, in every document of a held tab and in each frame of it the page can reach.
// The page's clipboard API, answered by this worker through the binding -- so a page's copy or
// paste button in an agent's tab uses that agent's clipboard and never the system's. Installed on
// the prototypes, so Clipboard.prototype.writeText.call(...) cannot step around it. Its restore()
// puts the browser's own functions back when the tab is handed back, and arm() reinstates these
// when it is held again.
export function clipboardStandInFn(KEY, BINDING, capture, CALL_MS) {
  const build = (win) => {
    // Capture intrinsics at install time so page scripts cannot tamper with
    // Promise/Map/JSON/atob/ClipboardItem/setTimeout after installation.
    const WinPromise = win.Promise;
    const WinFileReader = win.FileReader;
    const WinMap = win.Map;
    const WinDOMException = win.DOMException;
    const WinUint8Array = win.Uint8Array;
    const WinBlob = win.Blob;
    const WinClipboardItem = win.ClipboardItem;
    const winAtob = win.atob.bind(win);
    const winSetTimeout = win.setTimeout.bind(win);
    const winClearTimeout = win.clearTimeout.bind(win);
    const jsonStringify = win.JSON.stringify;
    const defineProperty = win.Object.defineProperty;
    const objectAssign = win.Object.assign;
    const objectKeys = win.Object.keys;
    const objectFreeze = win.Object.freeze;
    const arrayFrom = win.Array.from;
    const clipProto = win.Clipboard && win.Clipboard.prototype;
    const docProto = win.Document && win.Document.prototype;
    const originals = {};
    const owners = {};
    for (const name of ["writeText", "write", "readText", "read"]) {
      if (clipProto && typeof clipProto[name] === "function") {
        originals[name] = clipProto[name];
        owners[name] = clipProto;
      }
    }
    if (docProto && typeof docProto.execCommand === "function") {
      originals.execCommand = docProto.execCommand;
      owners.execCommand = docProto;
    }
    const pending = new WinMap();
    let seq = 0;
    const refusal = () =>
      new WinDOMException(
        "Clipboard access is not allowed here.",
        "NotAllowedError",
      );
    const ask = (payload) =>
      new WinPromise((resolve, reject) => {
        seq += 1;
        const id = seq;
        const timer = winSetTimeout(() => {
          if (pending.delete(id)) {
            reject(refusal());
          }
        }, CALL_MS);
        pending.set(id, { resolve, reject, timer });
        try {
          win[BINDING](jsonStringify(objectAssign({ id }, payload)));
        } catch (_e) {
          pending.delete(id);
          winClearTimeout(timer);
          reject(refusal());
        }
      });
    const toBase64 = (blob) =>
      new WinPromise((resolve, reject) => {
        const reader = new WinFileReader();
        reader.onload = () =>
          resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
    const fromBase64 = (data) => {
      const binary = winAtob(data);
      const bytes = new WinUint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      return bytes;
    };
    const replacements = {
      writeText(text) {
        return ask({ op: "write", text: String(text) }).then(() => undefined);
      },
      write(items) {
        const payload = { op: "write", text: "", html: "", files: [] };
        const reads = [];
        for (const item of arrayFrom(items || [])) {
          for (const type of arrayFrom(item.types || [])) {
            reads.push(
              item.getType(type).then((blob) => {
                if (type === "text/plain") {
                  return blob.text().then((value) => {
                    payload.text = value;
                  });
                }
                if (type === "text/html") {
                  return blob.text().then((value) => {
                    payload.html = value;
                  });
                }
                return toBase64(blob).then((data) => {
                  payload.files.push({
                    type,
                    name: "clipboard." + (type.split("/")[1] || "bin"),
                    data,
                  });
                });
              }),
            );
          }
        }
        return WinPromise.all(reads)
          .then(() => ask(payload))
          .then(() => undefined);
      },
      readText() {
        return ask({ op: "read" }).then((clip) => (clip && clip.text) || "");
      },
      read() {
        return ask({ op: "read" }).then((clip) => {
          const items = [];
          const parts = {};
          if (clip && clip.text) {
            parts["text/plain"] = new WinBlob([clip.text], {
              type: "text/plain",
            });
          }
          if (clip && clip.html) {
            parts["text/html"] = new WinBlob([clip.html], {
              type: "text/html",
            });
          }
          if (objectKeys(parts).length > 0) {
            try {
              items.push(new WinClipboardItem(parts));
            } catch (_e) {
              // Ignore unsupported ClipboardItem representation.
            }
          }
          for (const file of (clip && clip.files) || []) {
            try {
              items.push(
                new WinClipboardItem({
                  [file.type]: new WinBlob([fromBase64(file.data)], {
                    type: file.type,
                  }),
                }),
              );
            } catch (_e) {
              // Skip MIME types ClipboardItem rejects instead of failing the whole read.
            }
          }
          return items;
        });
      },
      execCommand(command, ...rest) {
        const name = String(command).toLowerCase();
        if (name !== "copy" && name !== "cut") {
          return originals.execCommand.call(this, command, ...rest);
        }
        // Synchronous, as the browser's own is: the page's copy handlers run now, and what they or
        // the selection give is sent on. Whether the agent's clipboard takes it is decided by the
        // worker, which refuses it outside the agent's own commands.
        const doc = this;
        let el = doc.activeElement;
        while (el && el.shadowRoot && el.shadowRoot.activeElement) {
          el = el.shadowRoot.activeElement;
        }
        const got = capture(doc, el || doc.body, name === "cut");
        if (!got.text && !got.html) {
          return false;
        }
        if (name === "cut" && got.editable && got.from === "selection") {
          originals.execCommand.call(doc, "delete");
        }
        ask({ op: "write", text: got.text, html: got.html }).catch(() => {});
        return true;
      },
    };
    const apply = (on) => {
      for (const name of objectKeys(originals)) {
        defineProperty(owners[name], name, {
          value: on ? replacements[name] : originals[name],
          writable: true,
          enumerable: true,
          configurable: true,
        });
      }
    };
    const state = objectFreeze({
      settle(id, ok, value) {
        const entry = pending.get(id);
        if (!entry) {
          return;
        }
        pending.delete(id);
        winClearTimeout(entry.timer);
        if (ok) {
          entry.resolve(value);
        } else {
          entry.reject(refusal());
        }
      },
      restore() {
        apply(false);
        for (const entry of pending.values()) {
          winClearTimeout(entry.timer);
          entry.reject(refusal());
        }
        pending.clear();
      },
      arm() {
        apply(true);
      },
    });
    defineProperty(win, KEY, { value: state });
    apply(true);
  };
  const install = (win) => {
    try {
      if (win[KEY]) {
        win[KEY].arm();
      } else {
        build(win);
      }
    } catch (_e) {
      // A frame from another site, or one being torn down: nothing here can reach it.
    }
    try {
      for (let i = 0; i < win.frames.length; i += 1) {
        install(win.frames[i]);
      }
    } catch (_e) {
      // The frame list of a window going away.
    }
  };
  install(window);
}

export const CLIPBOARD_STAND_IN_SCRIPT =
  "(" +
  clipboardStandInFn.toString() +
  ")(" +
  JSON.stringify(CLIPBOARD_STATE_KEY) +
  "," +
  JSON.stringify(CLIPBOARD_BINDING) +
  "," +
  clipboardCaptureFn.toString() +
  "," +
  CLIPBOARD_PAGE_CALL_MS +
  ")";

export function clipboardStandInScript() {
  return CLIPBOARD_STAND_IN_SCRIPT;
}

// Runs in the page: the browser's own clipboard functions back, in this document and in every
// frame of it the page can reach.
export function clipboardRestoreFn(KEY) {
  const restore = (win) => {
    try {
      if (win[KEY]) {
        win[KEY].restore();
      }
    } catch (_e) {
      // A frame from another site never had the stand-in.
    }
    try {
      for (let i = 0; i < win.frames.length; i += 1) {
        restore(win.frames[i]);
      }
    } catch (_e) {
      // The frame list of a window going away.
    }
  };
  restore(window);
}

// Runs in the page, as a fixed function: the selector and the window are arguments, never source.
// Takes the scope's text (or html), returns the window asked for and the whole text's length -- so
// a long page crosses the debugger a page at a time rather than whole. The control overlay is
// lifted out around the read, as every read here does, so its labels never read as page text.
// `this` is the element for a read by ref.
export function pageReadFn(
  format,
  scope,
  selector,
  offset,
  maxChars,
  presenceIds,
  readAll = false,
  alwaysDrawn = [],
) {
  const lifted = [];
  for (const id of presenceIds) {
    const node = document.getElementById(id);
    if (node && node.parentNode) {
      lifted.push([node, node.parentNode, node.nextSibling]);
      node.parentNode.removeChild(node);
    }
  }
  try {
    const isVisibleEl = (el) => {
      if (!el || typeof el.getBoundingClientRect !== "function") {
        return true;
      }
      const r = el.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) {
        return false;
      }
      if (typeof getComputedStyle === "function") {
        const s = getComputedStyle(el);
        if (
          !s ||
          s.display === "none" ||
          s.visibility === "hidden" ||
          s.visibility === "collapse" ||
          parseFloat(s.opacity) <= 0
        ) {
          return false;
        }
      }
      // What is folded away has a size all the same.
      return typeof el.checkVisibility !== "function" || el.checkVisibility();
    };
    // Which of what is in an element is folded away with it: all, or in a closed <details> all but
    // its summary. (bodyContainsText has the same.)
    const foldedIn = (el, cs) => {
      if (
        cs &&
        cs.contentVisibility === "hidden" &&
        !alwaysDrawn.includes(cs.display)
      ) {
        return () => true;
      }
      const content =
        el.tagName === "DETAILS" && getComputedStyle(el, "::details-content");
      if (!content || content.contentVisibility !== "hidden") {
        return () => false;
      }
      const summary = el.querySelector(":scope > summary");
      return (node) => node !== summary;
    };
    const deepQueryAll = (root, sel, acc) => {
      if (!root || typeof root.querySelectorAll !== "function") {
        return;
      }
      for (const hit of root.querySelectorAll(sel)) {
        acc.push(hit);
      }
      if (typeof document.createTreeWalker !== "function") {
        return;
      }
      const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      for (let cur = tw.nextNode(); cur; cur = tw.nextNode()) {
        if (cur.shadowRoot) {
          deepQueryAll(cur.shadowRoot, sel, acc);
        }
      }
    };
    const SKIP_TAGS = {
      SCRIPT: 1,
      STYLE: 1,
      NOSCRIPT: 1,
      TEMPLATE: 1,
      SVG: 1,
      HEAD: 1,
      TITLE: 1,
      META: 1,
      LINK: 1,
    };
    const BLOCK_TAGS = {
      ADDRESS: 1,
      ARTICLE: 1,
      ASIDE: 1,
      BLOCKQUOTE: 1,
      DD: 1,
      DETAILS: 1,
      DIALOG: 1,
      DIV: 1,
      DL: 1,
      DT: 1,
      FIELDSET: 1,
      FIGCAPTION: 1,
      FIGURE: 1,
      FOOTER: 1,
      FORM: 1,
      H1: 1,
      H2: 1,
      H3: 1,
      H4: 1,
      H5: 1,
      H6: 1,
      HEADER: 1,
      HR: 1,
      LI: 1,
      MAIN: 1,
      NAV: 1,
      OL: 1,
      P: 1,
      PRE: 1,
      SECTION: 1,
      SUMMARY: 1,
      TABLE: 1,
      TBODY: 1,
      THEAD: 1,
      TR: 1,
      UL: 1,
    };
    let closedShadowPossible = false;
    // -- words on the page that nobody looking at it can see. What display, visibility, opacity
    // and the screen-reader clip hide is left out below; the rest (no font size, the color of the
    // background, clipped or folded to nothing, parked off the page) is kept but marked, because
    // a folded answer on a help page is hidden the same way as an instruction meant only for an
    // agent, and the reader has to know which words the user has not seen.
    const colors = new Map();
    const rgb = (value) => {
      if (!colors.has(value)) {
        const m = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/.exec(
          String(value || ""),
        );
        colors.set(
          value,
          m && [m[1], m[2], m[3], m[4] === undefined ? 1 : m[4]].map(Number),
        );
      }
      return colors.get(value);
    };
    const alike = (a, b) =>
      Math.abs(a[0] - b[0]) <= 8 &&
      Math.abs(a[1] - b[1]) <= 8 &&
      Math.abs(a[2] - b[2]) <= 8;
    // The color behind an element's text, or null when an image, a translucent layer, a dark page
    // canvas or, in a frame, the page around it leaves it unknown.
    const grounds = new Map();
    const groundOf = (el) => {
      const chain = [];
      let ground;
      for (let cur = el; ground === undefined;) {
        if (!cur || cur.nodeType !== 1) {
          const scheme = getComputedStyle(document.documentElement).colorScheme;
          ground =
            window.top !== window || /dark/.test(scheme || "")
              ? null
              : [255, 255, 255, 1];
          break;
        }
        if (grounds.has(cur)) {
          ground = grounds.get(cur);
          break;
        }
        chain.push(cur);
        const cs = getComputedStyle(cur);
        const color = rgb(cs.backgroundColor);
        if ((cs.backgroundImage || "none") !== "none" || !color) {
          ground = null;
        } else if (color[3] !== 0) {
          ground = color[3] === 1 ? color : null;
        } else {
          cur = cur.parentElement || (cur.getRootNode() || {}).host;
        }
      }
      for (const link of chain) {
        grounds.set(link, ground);
      }
      return ground;
    };
    // Everything painted on the page, gathered only once a page has text in the color of its
    // background: white words over a photograph beside them in the tree are in plain sight.
    let painted = null;
    const paintedThings = () => {
      if (painted === null) {
        painted = [];
        for (const el of [...document.querySelectorAll("*")].slice(0, 5000)) {
          const picture = /^(?:img|video|canvas|svg|picture)$/i.test(
            el.tagName,
          );
          const cs = getComputedStyle(el);
          const color = rgb(cs.backgroundColor);
          if (
            picture ||
            (cs.backgroundImage || "none") !== "none" ||
            (color && color[3] !== 0)
          ) {
            painted.push([
              el,
              el.getBoundingClientRect(),
              !picture && color && color[3] === 1 ? color : null,
            ]);
          }
        }
      }
      return painted;
    };
    const camouflaged = (text, parent, cs) => {
      const ink = rgb(cs.color);
      const ground = ink ? groundOf(parent) : null;
      if (!ground || (ink[3] !== 0 && !alike(ink, ground))) {
        return false;
      }
      const range = document.createRange();
      range.selectNodeContents(text);
      const box = range.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      return !paintedThings().some(
        ([el, r, color]) =>
          !el.contains(parent) &&
          x >= r.left &&
          x <= r.right &&
          y >= r.top &&
          y <= r.bottom &&
          (color === null || (ink[3] !== 0 && !alike(ink, color))),
      );
    };
    // Chrome puts off drawing some parts of a page until they are scrolled to, and one may have no size
    // until then. All in the document or shadow tree @p el is in are tried at once.
    const grown = new Map();
    const growsOnceDrawn = (el) => {
      if (!grown.has(el)) {
        const parts = [...el.getRootNode().querySelectorAll("*")].filter(
          (each) => getComputedStyle(each).contentVisibility === "auto",
        );
        const drawn = { contentVisibility: "visible" };
        const tried = parts.map((each) => {
          const animation = each.animate([drawn, drawn], {
            duration: 1,
            fill: "both",
          });
          animation.pause();
          return animation;
        });
        for (const each of parts) {
          const { width, height } = each.getBoundingClientRect();
          grown.set(each, width > 1 && height > 1);
        }
        for (const animation of tried) {
          animation.cancel();
        }
      }
      return grown.get(el) === true;
    };
    const hidesItsText = (el, cs, clipped) => {
      if (
        /^(?:inset\((?:[5-9]\d|100)(?:\.\d+)?%|(?:circle|ellipse)\(0)/.test(
          cs.clipPath || "",
        ) ||
        parseFloat(cs.textIndent) <= -1000
      ) {
        return true;
      }
      const clips = cs.overflow && cs.overflow !== "visible";
      const moved =
        !clipped &&
        ((cs.position && cs.position !== "static") ||
          (cs.transform && cs.transform !== "none"));
      if (
        (!clips && !moved) ||
        typeof el.getBoundingClientRect !== "function"
      ) {
        return false;
      }
      const r = el.getBoundingClientRect();
      const nothing = r.width <= 1 || r.height <= 1;
      return (
        (clips &&
          nothing &&
          !(cs.contentVisibility === "auto" && growsOnceDrawn(el))) ||
        (moved &&
          r.width > 0 &&
          (r.right + (window.scrollX || 0) <= -1000 ||
            r.bottom + (window.scrollY || 0) <= 0))
      );
    };
    // Characters that spell words invisibly (Unicode tags, which only an emoji flag has a use
    // for) or show them in another order than they read (bidirectional controls).
    const UNSEEN_CHARACTERS =
      /(\u{1F3F4}[\u{E0020}-\u{E007E}]{1,6}\u{E007F})|[\u{E0000}-\u{E007F}\u202A-\u202E\u2066-\u2069]/gu;
    // Shadow-piercing visible text extraction: traverses open shadow roots (e.g. Reddit Chat),
    // skips <script>/<style>/<noscript> (script-only proxy frames) and hidden/aria-hidden/
    // sr-only clip-hidden spam spans (Facebook noise), and strips zero-width obfuscation chars.
    const extractText = (rootEl) => {
      if (!rootEl) {
        return "";
      }
      if (
        typeof rootEl.nodeType !== "number" ||
        typeof getComputedStyle !== "function"
      ) {
        return rootEl.innerText || "";
      }
      const parts = [];
      // @p held is what the elements above decided: the nearest one's style, whether the words
      // are hidden already, and whether one of them clips or scrolls (a box off the page is then
      // scrolled away, not parked).
      const walk = (node, isRoot, preserveNl, held) => {
        if (!node) {
          return;
        }
        if (node.nodeType === 3) {
          let cleaned = String(node.nodeValue || "").replace(
            /[\u200B-\u200D\uFEFF\u2060]/g,
            "",
          );
          cleaned = cleaned.replace(UNSEEN_CHARACTERS, "$1");
          if (!preserveNl) {
            cleaned = cleaned.replace(/[\r\n\t]+/g, " ");
          }
          if (
            held.style &&
            /\S/.test(cleaned) &&
            (held.hidden ||
              held.style.fontSize === "0px" ||
              camouflaged(node, held.element, held.style))
          ) {
            // A bracket in the words must not close the mark early.
            cleaned = `[invisible: ${cleaned.trim().replace(/\]/g, ")")}] `;
          }
          if (cleaned) {
            parts.push(cleaned);
          }
          return;
        }
        if (node.nodeType === 11) {
          for (let c = node.firstChild; c; c = c.nextSibling) {
            walk(c, false, preserveNl, held);
          }
          return;
        }
        if (node.nodeType !== 1) {
          return;
        }
        const tag = String(node.tagName || "").toUpperCase();
        if (SKIP_TAGS[tag]) {
          return;
        }
        if (tag === "BR") {
          parts.push("\n");
          return;
        }
        const cs = getComputedStyle(node);
        if (!isRoot) {
          if (node.hidden || node.getAttribute("aria-hidden") === "true") {
            return;
          }
          if (
            !cs ||
            cs.display === "none" ||
            cs.visibility === "hidden" ||
            cs.visibility === "collapse" ||
            parseFloat(cs.opacity) <= 0
          ) {
            return;
          }
          if (
            cs.clip === "rect(0px, 0px, 0px, 0px)" ||
            (cs.clipPath && cs.clipPath.indexOf("inset(50%") === 0)
          ) {
            return;
          }
          if (
            typeof node.getBoundingClientRect === "function" &&
            cs.overflow === "hidden"
          ) {
            const rect = node.getBoundingClientRect();
            if (rect.width <= 1 && rect.height <= 1) {
              return;
            }
          }
        }
        const ws = cs && cs.whiteSpace ? cs.whiteSpace : "";
        const nextPre =
          tag === "PRE" ||
          tag === "TEXTAREA" ||
          ws === "pre" ||
          ws === "pre-wrap" ||
          ws === "pre-line" ||
          ws === "break-spaces";
        const isBlock = Boolean(BLOCK_TAGS[tag]);
        if (isBlock) {
          parts.push("\n");
        }
        const inside = {
          element: node,
          style: cs,
          hidden:
            held.hidden ||
            (!isRoot && Boolean(cs) && hidesItsText(node, cs, held.clipped)),
          clipped:
            held.clipped ||
            (tag !== "BODY" &&
              tag !== "HTML" &&
              Boolean(cs && cs.overflow && cs.overflow !== "visible")),
        };
        const folded = foldedIn(node, cs);
        const within = (child) =>
          folded(child) ? { ...inside, hidden: true } : inside;
        if (node.shadowRoot) {
          walk(node.shadowRoot, false, nextPre, within(node.shadowRoot));
        } else {
          if (
            tag.indexOf("-") > 0 &&
            !node.firstChild &&
            typeof node.getBoundingClientRect === "function"
          ) {
            const r = node.getBoundingClientRect();
            if (r.width > 0 && r.height > 0) {
              closedShadowPossible = true;
            }
          }
          for (let c = node.firstChild; c; c = c.nextSibling) {
            walk(c, false, nextPre, within(c));
          }
        }
        if (tag === "TD" || tag === "TH") {
          parts.push("\t");
        } else if (isBlock) {
          parts.push("\n");
        }
      };
      walk(rootEl, true, false, {
        element: null,
        style: null,
        hidden: false,
        clipped: false,
      });
      const rawLines = parts.join("").split("\n");
      const outLines = [];
      let prevShort = "";
      let shortRun = 0;
      let blankRun = 0;
      for (let i = 0; i < rawLines.length; i += 1) {
        const line = rawLines[i].replace(/[ \t]+/g, " ").trim();
        if (!line) {
          if (outLines.length > 0 && blankRun < 1) {
            outLines.push("");
            blankRun += 1;
          }
          continue;
        }
        // Collapse repeated one-word filler runs (e.g. 44x "Facebook" placeholders),
        // even when block wrappers insert blank lines between each repeated token.
        const isShortSingle = line.length <= 24 && line.indexOf(" ") < 0;
        if (isShortSingle && line === prevShort) {
          shortRun += 1;
          if (shortRun >= 2) {
            if (outLines.length > 0 && outLines[outLines.length - 1] === "") {
              outLines.pop();
            }
            continue;
          }
        } else {
          prevShort = isShortSingle ? line : "";
          shortRun = 1;
        }
        blankRun = 0;
        outLines.push(line);
      }
      while (outLines.length > 0 && outLines[outLines.length - 1] === "") {
        outLines.pop();
      }
      return outLines.join("\n");
    };

    let element = null;
    let elements = null;
    let matchedCount = null;
    let visibleMatchedCount = null;
    const deepQuery = (root, sel) => {
      if (!root || typeof root.querySelector !== "function") {
        return null;
      }
      const direct = root.querySelector(sel);
      if (direct) {
        return direct;
      }
      if (typeof document.createTreeWalker !== "function") {
        return null;
      }
      const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      for (let cur = tw.nextNode(); cur; cur = tw.nextNode()) {
        if (cur.shadowRoot) {
          const found = deepQuery(cur.shadowRoot, sel);
          if (found) {
            return found;
          }
        }
      }
      return null;
    };
    if (scope === "ref") {
      element = this;
    } else if (scope === "selector") {
      if (typeof document.nodeType !== "number" && !readAll) {
        element = deepQuery(document, selector);
        if (!element) {
          return { missing: true };
        }
      } else {
        const hits = [];
        deepQueryAll(document, selector, hits);
        if (hits.length === 0) {
          return { missing: true };
        }
        matchedCount = hits.length;
        const visibleHits = hits.filter(isVisibleEl);
        visibleMatchedCount = visibleHits.length;
        if (readAll) {
          elements = visibleHits.length > 0 ? visibleHits : hits;
        } else {
          element = visibleHits.length > 0 ? visibleHits[0] : hits[0];
        }
      }
    } else if (scope === "main") {
      const candidates = [];
      deepQueryAll(document, "main, [role=main], article", candidates);
      let longest = -1;
      for (const candidate of candidates) {
        const length = extractText(candidate).length;
        if (length > longest) {
          element = candidate;
          longest = length;
        }
      }
    }
    const root = document.body || document.documentElement;
    let text = "";
    if (format === "html") {
      if (elements) {
        text = elements
          .map((el) => (el ? el.outerHTML || "" : ""))
          .filter(Boolean)
          .join("\n\n");
      } else {
        const source = element || document.documentElement;
        text = source ? source.outerHTML : "";
      }
      // A page may copy what is typed in a password field into its markup, as React does.
      const typed = "input[type=password][value]";
      const fields = (elements || [element || document.documentElement])
        .filter((from) => from && typeof from.querySelectorAll === "function")
        .flatMap((from) => [
          ...(from.matches(typed) ? [from] : []),
          ...from.querySelectorAll(typed),
        ]);
      for (const field of fields) {
        const blank = field.cloneNode(false);
        blank.setAttribute("value", "(withheld)");
        text = text.split(field.outerHTML).join(blank.outerHTML);
      }
    } else if (elements) {
      text = elements.map(extractText).filter(Boolean).join("\n\n");
    } else {
      const source = element || root;
      text = extractText(source);
    }
    const out = {
      total: text.length,
      content: text.slice(offset, offset + maxChars),
    };
    if (matchedCount !== null) {
      out.matched = matchedCount;
      if (visibleMatchedCount !== null && visibleMatchedCount < matchedCount) {
        out.visible_matched = visibleMatchedCount;
      }
    }
    if (closedShadowPossible && text.trim().length < 80) {
      out.closed_shadow_roots_possible = true;
    }
    if (typeof document.readyState === "string") {
      out.readyState = document.readyState;
    }
    if (typeof document.title === "string") {
      out.title = document.title;
    }
    if (
      typeof location !== "undefined" &&
      location &&
      typeof location.href === "string"
    ) {
      out.url = location.href;
    }
    return out;
  } finally {
    for (let i = lifted.length - 1; i >= 0; i--) {
      const [node, parent, next] = lifted[i];
      parent.insertBefore(
        node,
        next && next.parentNode === parent ? next : null,
      );
    }
  }
}

// Resolves to whether the element, in a part of the page that Chrome puts off drawing until it is
// scrolled near, is drawn: as soon as it is, and after @p ms at the latest.
export function untilDrawnFn(ms) {
  return new Promise((resolve) => {
    const giveUp = performance.now() + ms;
    const look = () => {
      const drawn = this.checkVisibility({ contentVisibilityAuto: true });
      if (drawn || !this.checkVisibility() || performance.now() >= giveUp) {
        resolve(drawn);
        return;
      }
      // A frame draws it. One that is not shown comes late or never, so the clock is asked as well.
      const timer = setTimeout(look, 50);
      requestAnimationFrame(() => {
        clearTimeout(timer);
        setTimeout(look, 0);
      });
    };
    look();
  });
}

// Whether the element's whole box is visible as the page stands, so bringing it into view would
// move nothing: inside the viewport, and inside every scrolling container around it. Only in the
// top document (an element in a frame is in view only if the frame is, which this cannot see) and
// on a page that is not pinch-zoomed (where the layout viewport the box is measured in and the
// visual viewport the user sees differ). Anything else says no, and the element is scrolled and
// settled as before. When `withViewport === true`, returns `{ inView, view }` so callers can
// reuse the viewport fingerprint without a second Runtime.evaluate round-trip.
export function whollyInViewFn(withViewport) {
  const readView = () => {
    const vv = window.visualViewport;
    const dpr = window.devicePixelRatio;
    const iw = window.innerWidth;
    const ih = window.innerHeight;
    const sx = window.scrollX;
    const sy = window.scrollY;
    const vs = vv ? vv.scale : 1;
    const vl = vv ? vv.offsetLeft : 0;
    const vt = vv ? vv.offsetTop : 0;
    const href = location.href;
    if (
      typeof href !== "string" ||
      !Number.isFinite(dpr) ||
      dpr <= 0 ||
      !Number.isFinite(iw) ||
      !Number.isFinite(ih) ||
      iw <= 0 ||
      ih <= 0 ||
      !Number.isFinite(sx) ||
      !Number.isFinite(sy) ||
      !Number.isFinite(vs) ||
      vs <= 0 ||
      !Number.isFinite(vl) ||
      !Number.isFinite(vt)
    ) {
      return null;
    }
    return {
      ok: true,
      dpr,
      scale: vs,
      offsetX: vl,
      offsetY: vt,
      scrollX: sx,
      scrollY: sy,
      href,
      width: Math.round(iw),
      height: Math.round(ih),
    };
  };
  // In a part of the page that Chrome puts off drawing until it is scrolled near.
  const later =
    typeof this.checkVisibility === "function" &&
    this.checkVisibility() &&
    !this.checkVisibility({ contentVisibilityAuto: true });
  const finish = (inView) =>
    withViewport === true
      ? {
          inView,
          view: inView ? readView() : null,
          framed: window !== window.top,
          gone: this.isConnected === false,
          later,
        }
      : inView;
  if (window !== window.top || later) {
    return finish(false);
  }
  const v = window.visualViewport;
  if (v && (v.scale !== 1 || v.offsetLeft !== 0 || v.offsetTop !== 0)) {
    return finish(false);
  }
  const r = this.getBoundingClientRect();
  const width = document.documentElement.clientWidth || window.innerWidth;
  const height = document.documentElement.clientHeight || window.innerHeight;
  const inside = (outer) =>
    r.left >= outer.left &&
    r.top >= outer.top &&
    r.right <= outer.right &&
    r.bottom <= outer.bottom;
  if (
    !(r.width > 0 && r.height > 0) ||
    !inside({ left: 0, top: 0, right: width, bottom: height })
  ) {
    return finish(false);
  }
  // Every container that clips: a scroller whose own box would hide part of the element is the
  // case scrollIntoViewIfNeeded exists for. Across shadow roots to their hosts.
  let node = this;
  for (let guard = 0; guard < 256; guard += 1) {
    const root = node.getRootNode ? node.getRootNode() : null;
    node = node.parentElement || (root && root.host) || null;
    if (!node || node === document.documentElement || node === document.body) {
      return finish(true);
    }
    const style = getComputedStyle(node);
    if (style.overflowX !== "visible" || style.overflowY !== "visible") {
      if (!inside(node.getBoundingClientRect())) {
        return finish(false);
      }
    }
  }
  return finish(false);
}

// -- a link in a picture -----------------------------------------------------------------------
//
// An <area> of an image map is a link like any other, to Chrome's accessibility tree and to whoever
// clicks on it, but it has no box: only a shape on the picture that uses its map.

// The picture on show that the <area> it is called on is a part of, or null.
export function areaPictureFn() {
  const map =
    this.localName === "area" && this.closest ? this.closest("map") : null;
  if (!map) {
    return null;
  }
  for (const picture of this.getRootNode().querySelectorAll("img[usemap]")) {
    const [, name] = /#(.*)$/s.exec(picture.useMap) || [];
    if (
      name &&
      (name === map.name || name === map.id) &&
      picture.getClientRects().length > 0
    ) {
      return picture;
    }
  }
  return null;
}

// Where on the picture it is called on @p area is: its edges and a point in it, as shares of how wide
// and high the picture is, and `rect`, the same edges in pixels. Null when it has nothing there that a
// click could reach. Chrome counts from the picture's outer corner, with its border and padding in it.
// The first of a map's areas that has a point is the one that is clicked at it, a default one the last.
export function areaRegionFn(area) {
  const width = this.offsetWidth;
  const height = this.offsetHeight;
  const shapeOf = (each) => {
    const at = (each.getAttribute("coords") || "")
      .split(/[\s,;]+/)
      .map(parseFloat)
      .filter(Number.isFinite);
    const shape = (each.getAttribute("shape") || "rect").toLowerCase();
    if (shape === "default") {
      return { box: [0, 0, width, height], has: () => true, last: true };
    }
    if (shape.startsWith("circ")) {
      const [x, y, r] = at;
      return {
        box: [x - r, y - r, x + r, y + r],
        has: (px, py) => Math.hypot(px - x, py - y) < r,
      };
    }
    if (shape.startsWith("poly")) {
      const xs = at.filter((_value, i) => i % 2 === 0);
      const ys = at.filter((_value, i) => i % 2 === 1);
      const corners = Math.min(xs.length, ys.length);
      return {
        box: [
          Math.min(...xs),
          Math.min(...ys),
          Math.max(...xs),
          Math.max(...ys),
        ],
        // In it is what a line to the left crosses an odd number of its sides from.
        has: (px, py) => {
          let inside = false;
          for (let i = 0, j = corners - 1; i < corners; j = i, i += 1) {
            if (
              ys[i] > py !== ys[j] > py &&
              px > xs[i] + ((py - ys[i]) * (xs[j] - xs[i])) / (ys[j] - ys[i])
            ) {
              inside = !inside;
            }
          }
          return inside;
        },
      };
    }
    const [a, b, c, d] = at;
    const box = [
      Math.min(a, c),
      Math.min(b, d),
      Math.max(a, c),
      Math.max(b, d),
    ];
    return {
      box,
      has: (px, py) =>
        px >= box[0] && py >= box[1] && px < box[2] && py < box[3],
    };
  };
  const { box } = shapeOf(area);
  const left = Math.max(0, box[0]);
  const top = Math.max(0, box[1]);
  const right = Math.min(width, box[2]);
  const bottom = Math.min(height, box[3]);
  if (!(right > left && bottom > top)) {
    return null;
  }
  // From the middle outward, for the middle of a shape need not be in it, or be another's.
  const STEPS = 24;
  const points = [];
  for (let i = 0; i <= STEPS; i += 1) {
    for (let j = 0; j <= STEPS; j += 1) {
      // Half a step in from the edges, but for the middle itself.
      const u = i === STEPS ? 0.5 : (i + 0.5) / STEPS;
      const v = j === STEPS ? 0.5 : (j + 0.5) / STEPS;
      points.push([u, v, Math.hypot(u - 0.5, v - 0.5)]);
    }
  }
  points.sort((a, b) => a[2] - b[2]);
  const areas = [...area.closest("map").querySelectorAll("area")]
    .map((each) => ({ each, last: false, ...shapeOf(each) }))
    .sort((a, b) => a.last - b.last);
  const isMine = (x, y) =>
    (areas.find(({ has }) => has(x, y)) || {}).each === area;
  const places = points.map(([u, v]) => [
    left + u * (right - left),
    top + v * (bottom - top),
  ]);
  // Not at its very edge where there is a choice: a pointer is at whole pixels.
  const EDGE = 2;
  const mine =
    places.find(
      ([x, y]) =>
        isMine(x, y) &&
        isMine(x - EDGE, y) &&
        isMine(x + EDGE, y) &&
        isMine(x, y - EDGE) &&
        isMine(x, y + EDGE),
    ) || places.find(([x, y]) => isMine(x, y));
  if (!mine) {
    return null;
  }
  return {
    left: left / width,
    top: top / height,
    right: right / width,
    bottom: bottom / height,
    x: mine[0] / width,
    y: mine[1] / height,
    rect: { x: left, y: top, width: right - left, height: bottom - top },
  };
}

// Move a cursor that is ALREADY there, and say so if it is not.
//
// controlPresenceScript rebuilds the whole overlay: three getElementById lookups, a stylesheet
// check, two cssText assignments and an innerHTML that reparses an SVG. That is the right thing
// once. A drag calls this on every step -- up to 60 of them -- and each one shipped ~2 KB of
// script to be parsed and re-executed against the page for the sake of two numbers. On a loaded
// runner a drag has come within the bridge's 30 s reply budget and failed the whole suite with
// "browser did not reply"; this is the per-step cost that was in it.
//
// Only x and y are interpolated, and both are coerced to finite integers, exactly as the full
// script does -- nothing page- or model-controlled is ever injected as code.
// Static stylesheet injected through chrome.scripting.insertCSS (top-frame only, exempt from
// page Content-Security-Policy style-src directives). Every visual style and color palette lives
// here so the control overlay never injects <style> tags or inline style attributes into pages.
//
// It goes in as the user's style sheet, where an important rule outranks all of the page's and one
// that is not outranks none: so every one of them is.
const OVERLAY_IDS = [CONTROL_FRAME_ID, CONTROL_BADGE_ID, AGENT_CURSOR_ID];

const overlayRule = (selector, ...declarations) =>
  selector +
  "{" +
  declarations.map((one) => one + "!important;").join("") +
  "}";

const overlayColor = (name, rgb, hex) =>
  overlayRule(
    OVERLAY_IDS.map((id) => `#${id}[data-ccm-color='${name}']`).join(),
    "--ccm-rgb:" + rgb,
    "--ccm-hex:" + hex,
  );

export const PRESENCE_OVERLAY_CSS = [
  "@keyframes chromeControlMcpPulse{0%{transform:scale(.6);opacity:.85}" +
    "70%{transform:scale(1.6);opacity:0}100%{transform:scale(1.6);opacity:0}}",
  overlayRule(
    OVERLAY_IDS.map((id) => "#" + id).join(),
    "pointer-events:none",
    "user-select:none",
    "display:block",
    "visibility:visible",
    "opacity:1",
    "position:fixed",
  ),
  overlayColor("grey", "95,99,104", "#5f6368"),
  overlayColor("blue", "26,115,232", "#1a73e8"),
  overlayColor("red", "217,48,37", "#d93025"),
  overlayColor("yellow", "249,171,0", "#f9ab00"),
  overlayColor("green", "24,128,56", "#188038"),
  overlayColor("pink", "255,45,149", "#ff2d95"),
  overlayColor("purple", "161,66,244", "#a142f4"),
  overlayColor("cyan", "0,123,131", "#007b83"),
  overlayColor("orange", "250,144,62", "#fa903e"),
  overlayRule(
    "#" + CONTROL_FRAME_ID,
    "inset:0",
    "z-index:2147483644",
    "border:3px solid rgba(var(--ccm-rgb),.9)",
    "box-shadow:inset 0 0 14px rgba(var(--ccm-rgb),.45)",
    "border-radius:3px",
  ),
  overlayRule(
    "#" + CONTROL_BADGE_ID,
    "top:10px",
    "right:12px",
    "z-index:2147483646",
    "font:600 11px/1.5 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif",
    "color:#fff",
    "background:#12001a",
    "border:1px solid var(--ccm-hex)",
    "border-radius:11px",
    "padding:2px 9px",
    "letter-spacing:.07em",
    "box-shadow:0 0 8px rgba(var(--ccm-rgb),.8)",
  ),
  overlayRule(
    "#" + AGENT_CURSOR_ID,
    "top:0",
    "left:0",
    "width:24px",
    "height:24px",
    "z-index:2147483647",
    "overflow:visible",
  ),
  overlayRule(
    "#" + AGENT_CURSOR_ID + " .ccm-arrow",
    "filter:drop-shadow(0 0 2px var(--ccm-hex)) " +
      "drop-shadow(0 0 5px rgba(var(--ccm-rgb),.95)) " +
      "drop-shadow(0 0 10px rgba(var(--ccm-rgb),.65))",
  ),
  overlayRule(
    "#" + AGENT_CURSOR_ID + " .ccm-halo",
    "fill:rgba(var(--ccm-rgb),.45)",
    "transform-box:fill-box",
    "transform-origin:center",
    "animation:chromeControlMcpPulse 1.6s ease-out infinite",
  ),
  overlayRule(
    OVERLAY_IDS.map((id) => `#${id}[data-ccm-hidden='1']`).join(),
    "display:none",
  ),
].join("");

export function cursorNudgeScript(x, y) {
  // The same tip offset the full build uses; the two MUST agree or the cursor jumps by a couple
  // of pixels depending on which path drew it.
  const px = (Number.isFinite(x) ? Math.round(x) : 0) - 2;
  const py = (Number.isFinite(y) ? Math.round(y) : 0) - 1;
  return (
    "(function(){if(typeof window.top==='object'&&window.top&&window!==window.top){return false;}" +
    "var c=document.getElementById('" +
    AGENT_CURSOR_ID +
    "');if(!c){return false;}var v=window.visualViewport||{offsetLeft:0,offsetTop:0};" +
    "var g=c.firstChild;if(g&&typeof g.setAttribute==='function'){" +
    "g.setAttribute('transform','translate('+(" +
    px +
    "+v.offsetLeft)+','+(" +
    py +
    "+v.offsetTop)+')');return true;}" +
    "if(c.style){c.style.transform='translate('+(" +
    px +
    "+v.offsetLeft)+'px,'+(" +
    py +
    "+v.offsetTop)+'px)';}return true;})()"
  );
}

// Toggle the presence overlay's visibility without removing it or mutating inline CSS styles
// (CSP-safe: controlled via data-ccm-hidden attribute matched by PRESENCE_OVERLAY_CSS).
export function presenceVisibilityScript(visible) {
  const op = visible
    ? "e.removeAttribute('data-ccm-hidden');"
    : "e.setAttribute('data-ccm-hidden','1');";
  return (
    "(function(){if(typeof window.top==='object'&&window.top&&window!==window.top){return;}" +
    "['" +
    CONTROL_FRAME_ID +
    "','" +
    CONTROL_BADGE_ID +
    "','" +
    AGENT_CURSOR_ID +
    "'].forEach(function(id){var e=document.getElementById(id);if(e){" +
    op +
    "}});})();"
  );
}

// The script that takes the presence off a page, whichever way it gets there.
export const REMOVE_PRESENCE_SCRIPT =
  "(function(){['" +
  PRESENCE_IDS.join("','") +
  "'].forEach(function(id){var e=document.getElementById(id);if(e){e.remove();}});})();";

// Wrap a page-content read so the presence overlay is not part of the answer. innerText is
// RENDERED text and outerHTML is the live tree, so an overlay left in place makes the badge's
// literal "AI CONTROL" and the frame/cursor markup part of what the model is told the PAGE
// contains -- and browser_wait_for {text:"AI CONTROL"} is then satisfied by our own furniture on
// any attached tab. The nodes are detached and restored INSIDE one evaluate: the whole sequence is
// a single task, so no frame is ever painted without the presence and control is never visually
// unmarked -- and the restore rides in a finally, so a read that throws still puts it back.
// `readExpr` is a constant from this file; nothing page- or model-controlled is interpolated here.
// The restore runs BACKWARDS: the overlay nodes are siblings, so the node one of them was recorded
// in front of is usually the next overlay node, which is still detached while the list is walked
// forwards -- and insertBefore throws when its reference is not a child of the parent. Reverse
// order puts each node back only after the sibling it names is already home, and a reference that
// moved anyway is dropped so the node lands under its own parent instead of failing the read (it
// is position:fixed furniture; where it sits among its siblings is not a fact about the page).
export function presenceFreeReadScript(readExpr) {
  return (
    "(function(){var slots=[];['" +
    PRESENCE_IDS.join("','") +
    "'].forEach(function(id){" +
    "var e=document.getElementById(id);" +
    "if(e&&e.parentNode){slots.push([e,e.parentNode,e.nextSibling]);e.parentNode.removeChild(e);}" +
    "});try{return " +
    readExpr +
    ";}" +
    "finally{for(var i=slots.length-1;i>=0;i--){var s=slots[i];" +
    "s[1].insertBefore(s[0],s[2]&&s[2].parentNode===s[1]?s[2]:null);}}})()"
  );
}

// One CONSTANT function body covers single (value/label/index) and multi (values) selection;
// all match criteria arrive as CDP argument VALUES, never interpolated into code. It runs in the
// PAGE, serialized by source, so it closes over nothing here -- everything it needs is a
// parameter. Kept at module scope for that reason: nesting it would imply a closure it cannot have.
export const selectOptionFn = function (mode, value, label, index, values) {
  // Option text as a human reads it. A page that writes &nbsp; between words -- which plenty do
  // for alignment -- puts U+00A0 in option.text, while the snapshot the caller copied the label
  // out of shows an ordinary space. Comparing those with === means "Los Angeles" never matches
  // the option literally called "Los Angeles". Collapse whitespace on BOTH sides, so a label
  // read off the snapshot selects the option it names.
  const sameLabel = (a, b) => {
    if (typeof a !== "string" || typeof b !== "string") {
      return false;
    }
    const flat = (t) => t.replace(/\s+/g, " ").trim();
    return flat(a) === flat(b);
  };
  const el = this;
  if (!el || el.tagName !== "SELECT") {
    return { ok: false, error: "the ref is not a <select> element" };
  }
  if (mode === "values") {
    if (!el.multiple) {
      return {
        ok: false,
        error: "the <select> is not a multiple-select; use value/label/index",
      };
    }
    // A keyed object literal inherits Object.prototype, so want["toString"] / want["constructor"]
    // / want["valueOf"] read back truthy for options that were never requested -- and option
    // values and labels are page-controlled data, so a page could have any of them selected by
    // any call. Match against the requested list itself: only what was asked for can hit.
    const want = [];
    const hit = [];
    let k;
    for (k = 0; k < values.length; k++) {
      want[k] = String(values[k]);
      hit[k] = false;
    }
    // Resolve every requested value BEFORE touching the control: a value naming an option this
    // <select> does not have was not honored, and half-applying the request would leave a
    // selection the caller never asked for while reporting a clean success.
    const take = [];
    let j;
    for (j = 0; j < el.options.length; j++) {
      const o = el.options[j];
      let at = -1;
      for (let w = 0; w < want.length; w++) {
        if (want[w] === o.value || sameLabel(want[w], o.text)) {
          at = w;
          break;
        }
      }
      if (at >= 0) {
        hit[at] = true;
      }
      take[j] = at >= 0;
    }
    let missing = "";
    for (k = 0; k < want.length; k++) {
      if (!hit[k]) {
        missing = missing ? missing + ", " + want[k] : want[k];
      }
    }
    if (missing) {
      return { ok: false, error: "no option matched: " + missing };
    }
    const picked = [];
    for (j = 0; j < el.options.length; j++) {
      el.options[j].selected = take[j];
      if (take[j]) {
        picked.push({ value: el.options[j].value, label: el.options[j].text });
      }
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true, multiple: true, selected: picked };
  }
  let chosen = -1;
  for (let i = 0; i < el.options.length; i++) {
    const opt = el.options[i];
    if (mode === "value" && opt.value === value) {
      chosen = i;
      break;
    }
    if (
      mode === "label" &&
      (sameLabel(opt.label, label) || sameLabel(opt.text, label))
    ) {
      chosen = i;
      break;
    }
    if (mode === "index" && i === index) {
      chosen = i;
      break;
    }
  }
  if (chosen < 0) {
    return { ok: false, error: "no option matched" };
  }
  el.selectedIndex = chosen;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return {
    ok: true,
    selectedIndex: chosen,
    value: el.value,
    label: el.options[chosen].text,
  };
};

// The CDP argument values for selectOptionFn: the match mode plus one slot per criterion.
// Exactly one criterion, as the tool documents. Picking one by precedence would silently
// resolve a contradictory call (value:"a" with index:3) to whichever branch happens to win, and
// act on an option the caller did not unambiguously name.
// One row per criterion: present() tests whether the caller named it, row() is the CDP
// argument tuple when it is the chosen one. Table-driven so selectCallArgs stays a flat
// "exactly one must match" check instead of a chain of parallel ternaries (CCN gate).
export const SELECT_CRITERIA = [
  {
    present: (a) => typeof a.value === "string" && a.value.length > 0,
    row: (a) => ["value", a.value, "", -1, []],
  },
  {
    present: (a) => typeof a.label === "string" && a.label.length > 0,
    row: (a) => ["label", "", a.label, -1, []],
  },
  {
    present: (a) => Number.isInteger(a.index),
    row: (a) => ["index", "", "", a.index, []],
  },
  {
    present: (a) => Array.isArray(a.values) && a.values.length > 0,
    row: (a) => ["values", "", "", -1, a.values.map(String)],
  },
];

export function selectCallArgs(args) {
  const matched = SELECT_CRITERIA.filter((c) => c.present(args));
  if (matched.length === 0) {
    throw new Error(
      "browser_select needs one of value, label, index, or values.",
    );
  }
  if (matched.length > 1) {
    throw new Error(
      "browser_select takes exactly one of value, label, index, or values.",
    );
  }
  return matched[0].row(args);
}

export function filledSoFar(filled) {
  return filled.length === 0
    ? " Nothing before it was filled."
    : " The " +
        filled.length +
        " field" +
        (filled.length === 1 ? "" : "s") +
        " before it " +
        (filled.length === 1 ? "was" : "were") +
        " filled.";
}

// One field, in the page, with the element as `this`. Self-contained: it is stringified into the
// page, so it can reach nothing outside itself.
export function fillFieldFn(value) {
  const el = this;
  if (!el || el.nodeType !== 1) {
    return { ok: false, error: "the element is gone" };
  }
  if (el.disabled) {
    return { ok: false, error: "it is disabled" };
  }
  const tag = el.tagName;
  const type = String(el.type || "").toLowerCase();
  const fire = (name) => el.dispatchEvent(new Event(name, { bubbles: true }));
  const words = (text) => String(text).replace(/\s+/g, " ").trim();
  if (tag === "SELECT") {
    const wanted = words(value);
    const options = Array.from(el.options);
    const match =
      options.find((o) => words(o.label || o.text) === wanted) ||
      options.find((o) => o.value === value);
    if (!match) {
      return {
        ok: false,
        error: "it has no option " + JSON.stringify(wanted.slice(0, 80)),
      };
    }
    if (match.disabled) {
      return { ok: false, error: "that option is disabled" };
    }
    for (const option of options) {
      option.selected = option === match;
    }
    fire("input");
    fire("change");
    return { ok: true, kind: "select" };
  }
  if (tag === "INPUT" && (type === "checkbox" || type === "radio")) {
    const on = /^(true|on|yes|checked|1)$/i.test(value);
    const off = /^(false|off|no|unchecked|0)$/i.test(value);
    if (!on && !off) {
      return { ok: false, error: "a " + type + ' takes "true" or "false"' };
    }
    if (type === "radio" && off) {
      return {
        ok: false,
        error: "a radio is cleared by choosing another in its group",
      };
    }
    if (el.checked !== on) {
      el.click();
    }
    if (el.checked !== on) {
      return {
        ok: false,
        error: "the page kept it " + (el.checked ? "checked" : "unchecked"),
      };
    }
    return { ok: true, kind: type };
  }
  const notText = ["file", "button", "submit", "reset", "image", "hidden"];
  if ((tag === "INPUT" && !notText.includes(type)) || tag === "TEXTAREA") {
    if (el.readOnly) {
      return { ok: false, error: "it is read-only" };
    }
    const proto =
      tag === "TEXTAREA"
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    fire("input");
    fire("change");
    if (el.value !== value) {
      return {
        ok: false,
        error:
          "it took " +
          JSON.stringify(String(el.value).slice(0, 80)) +
          " instead (its type is " +
          (type || "text") +
          ")",
      };
    }
    return { ok: true, kind: "text" };
  }
  if (el.isContentEditable) {
    el.focus();
    el.textContent = value;
    fire("input");
    return { ok: true, kind: "text" };
  }
  return {
    ok: false,
    error: "it is not a text field, select, checkbox or radio",
  };
}

// Fill multiple same-frame form fields sequentially in a single Runtime.callFunctionOn round-trip,
// stopping at the first field that fails so partial-fill ordering matches serial execution.
// `fillFieldFn` is inlined into the declaration when serialized for CDP (like resolveFileInputFrom).
export function fillFormBatchFn(values, ...rest) {
  const elements = [this, ...rest];
  const results = [];
  for (let i = 0; i < values.length; i += 1) {
    const r = fillFieldFn.call(elements[i], values[i]);
    results.push(r);
    if (!r || !r.ok) {
      break;
    }
  }
  return results;
}

// Runs in the page, on the staged object: decode one piece, and fold what has gathered into the
// Blob once there is enough of it. Closes over nothing.
export function stageAppendFn(piece, foldBytes) {
  const binary = atob(piece);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  this.pending.push(bytes);
  this.pendingBytes += bytes.length;
  this.bytes += bytes.length;
  if (this.pendingBytes >= foldBytes) {
    this.blob = new Blob([this.blob, ...this.pending]);
    this.pending = [];
    this.pendingBytes = 0;
  }
  return this.bytes;
}

// Runs in the page, on an input that Chrome has given files by their paths: what the page is to have
// of them, { files: [{ blob, lastModified }] }, or null when they are not the files expected by
// @p sizes or cannot be read. Closes over nothing.
export async function takeFilesFn(sizes, copyUpTo) {
  const files = Array.from(this.files);
  if (
    files.length !== sizes.length ||
    files.some((file, i) => file.size !== sizes[i])
  ) {
    return null;
  }
  const copies = sizes.reduce((sum, size) => sum + size, 0) <= copyUpTo;
  try {
    return {
      files: await Promise.all(
        files.map(async (file) => {
          const read = await (copies ? file : file.slice(0, 1)).arrayBuffer();
          return {
            blob: copies ? new Blob([read]) : file,
            lastModified: file.lastModified,
          };
        }),
      ),
    };
  } catch {
    return null;
  }
}

// Runs in the page: the File objects a delivery is made of. An item's content is a file taken by its
// path (`at` in what takeFilesFn made), one that gathered in pieces, or base64. Closes over nothing.
export function deliveredFiles(delivered, staged) {
  return delivered.map((item) => {
    const stage = staged[item.stage];
    const options = item.mime ? { type: item.mime } : {};
    let content;
    if (typeof item.at === "number") {
      const taken = stage.files[item.at];
      content = taken.blob;
      options.lastModified = taken.lastModified;
    } else if (stage) {
      content = new Blob([stage.blob, ...stage.pending]);
    } else {
      const binary = atob(item.data);
      content = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        content[i] = binary.charCodeAt(i);
      }
    }
    const file = new File([content], item.name, options);
    if (item.rel_path) {
      Object.defineProperty(file, "webkitRelativePath", {
        value: item.rel_path,
        enumerable: true,
      });
    }
    return file;
  });
}

// The file input behind a control, or why there is none. Returns {input} or {error}.
//
// The input a page shows is almost never the one it uses. The pattern is universal: the real
// `<input type="file">` is hidden and a styled button, label, or menu item is put in front of it.
// A hidden input has no box and no accessibility node, so a ref may well name the visible control
// instead -- and a tool that insisted on the input itself could not be used on any ordinary page.
// So the search runs outward from whatever was named: the element itself, the input a label
// points at, one inside it, the input of an enclosing label, and finally the single file input of
// the nearest ancestor that has exactly one.
//
// Exactly one, at every step: a scope holding several is ambiguous, and taking the first in
// document order would attach the caller's file to an input they never named. Ambiguity is
// reported, never guessed at.
//
// It runs in the PAGE (its source is inlined into the call), so it closes over nothing, uses no
// worker state, and touches only the element it is given and that element's own document.
export function resolveFileInputFrom(start) {
  if (!start) {
    return { error: "no element" };
  }
  const isFileInput = (node) =>
    Boolean(node) &&
    node.tagName === "INPUT" &&
    (node.type || "").toLowerCase() === "file";
  if (isFileInput(start)) {
    return { input: start };
  }
  if (isFileInput(start.control)) {
    return { input: start.control }; // a <label> whose control is the input
  }
  if (start.htmlFor && start.ownerDocument) {
    const byId = start.ownerDocument.getElementById(start.htmlFor);
    if (isFileInput(byId)) {
      return { input: byId };
    }
  }
  const collectDeep = (root, acc) => {
    if (!root || acc.length > 1) {
      return;
    }
    if (typeof root.querySelectorAll === "function") {
      const list = root.querySelectorAll('input[type="file"]');
      for (let i = 0; i < list.length; i += 1) {
        if (acc.indexOf(list[i]) < 0) {
          acc.push(list[i]);
        }
        if (acc.length > 1) {
          return;
        }
      }
      if (root.shadowRoot) {
        collectDeep(root.shadowRoot, acc);
      }
      const doc = root.ownerDocument || (root.nodeType === 9 ? root : null);
      if (doc && typeof doc.createTreeWalker === "function") {
        const tw = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
        for (
          let cur = tw.nextNode();
          cur && acc.length <= 1;
          cur = tw.nextNode()
        ) {
          if (cur.shadowRoot) {
            collectDeep(cur.shadowRoot, acc);
          }
        }
      }
    } else if (typeof root.querySelector === "function") {
      const one = root.querySelector('input[type="file"]');
      if (one && acc.indexOf(one) < 0) {
        acc.push(one);
      }
    }
  };
  const inside = [];
  collectDeep(start, inside);
  if (inside.length > 1) {
    return {
      error:
        "that control has several file inputs near it; name the input itself",
    };
  }
  if (inside.length === 1) {
    return { input: inside[0] };
  }
  if (typeof start.closest === "function") {
    const label = start.closest("label");
    if (label && isFileInput(label.control)) {
      return { input: label.control };
    }
  }
  const parentOf = (node) => {
    if (!node) {
      return null;
    }
    if (node.parentElement) {
      return node.parentElement;
    }
    const root =
      typeof node.getRootNode === "function" ? node.getRootNode() : null;
    return root && root.host ? root.host : null;
  };
  let scope = parentOf(start);
  while (scope) {
    const found = [];
    collectDeep(scope, found);
    if (found.length > 1) {
      return {
        error:
          "that control has several file inputs near it; name the input itself",
      };
    }
    if (found.length === 1) {
      return { input: found[0] };
    }
    scope = parentOf(scope);
  }
  // `none` separates "there is no input here at all" -- which the caller may still answer by
  // dropping the files on the element, as on a drop zone -- from the ambiguity above, which it
  // must not guess its way past.
  return {
    error:
      "that element is not a file input and does not open one; upload needs " +
      "<input type=file> or the control that opens it",
    none: true,
  };
}

// A wheel scroll is animated: the page is still moving when the event is acknowledged (measured:
// 400px still to go on the reply, there 250ms later), so a screenshot or snapshot taken on the
// reply would catch it mid-flight. The page says when it has stopped: scrollend fires on whichever
// scroller moved once its offset settles, and a capture listener on the window sees it wherever it
// fires. Polling instead would answer the question far slower than the scroll itself takes -- a
// background tab answers this worker's timers and object calls in seconds, while the scroll it is
// watching is over in a fifth of one.
// Resolves with the scroll offsets once a scroll comes to rest somewhere other than where it
// started. The scrollend event alone is not enough: scrolling the element into view moments earlier
// ends with one of its own, which arrives late enough to answer for the wheel's (measured: in 1 ms,
// before the wheel had moved anything). Comparing against the offsets read before the wheel tells
// them apart in the page, where no end can be missed between one listener and the next -- waiting
// for the following end instead lost the real one and reported a finished scroll as unsettled. It
// clears its own listener and gives up on its own, so a page is never left carrying it.
export const scrollEndScript = (x, y, before, timeoutMs) => {
  const withFinalOffsets = typeof timeoutMs === "number";
  const waitMs = withFinalOffsets
    ? Math.max(0, Math.round(timeoutMs))
    : SCROLL_END_PAGE_TIMEOUT_MS;
  return (
    `new Promise(function(done){` +
    SCROLLER_PATH_SOURCE +
    SCROLL_MOVED_SOURCE +
    `var read=${scrollOffsetsFn.toString()};` +
    `var before=${JSON.stringify(before)};` +
    `var timer=null;` +
    `function clear(){removeEventListener('scrollend',onEnd,true);` +
    `if(timer!==null&&typeof clearTimeout==='function'){clearTimeout(timer);timer=null;}}` +
    `function onEnd(){var now=read(${Number(x)}, ${Number(y)});` +
    `if(!scrollMovedFn(before,now)){return;}clear();done(${
      withFinalOffsets ? "{settled:true,offsets:now}" : "now"
    });}` +
    `addEventListener('scrollend',onEnd,true);` +
    `timer=setTimeout(function(){timer=null;clear();done(${
      withFinalOffsets
        ? `{settled:false,offsets:read(${Number(x)}, ${Number(y)})}`
        : "null"
    });},${waitMs});})`
  );
};

// The offsets of every scroller a wheel at (x, y) can move, and of the visual viewport a pinched
// page's wheel pans first, in one call.
// A scroller's identity, stable across two reads of the same page.
//
// The name these reads are matched by USED to count ancestors up from whatever element the point
// happened to land on ("scroller-2:DIV"). That number is a property of the content under the
// point, not of the scroller: scroll the content and the point lands somewhere else in the same
// container -- on its padding, on a taller row, on a child one level deeper -- and the scroller
// that just moved comes back under a different name. scrollDistance matches by name, finds no
// entry from before, and reports 0 for a scroll it had performed; the in-page scrollend watcher
// compares the whole list and sees a change that was only the renaming. Both were measured inside
// a nested scroll container on a real page.
//
// A path from the root names the ELEMENT. What is under the point may change; where the container
// sits in the document does not. An id short-circuits the sibling count (unique within its tree,
// and the path keeps climbing past it so two trees cannot collide); the guard bounds a DOM deep
// enough, or a getRootNode cycle odd enough, to make this walk expensive.
export function scrollerPathFn(el) {
  const parts = [];
  let node = el;
  let guard = 0;
  while (node && guard < 64) {
    guard += 1;
    const parent = node.parentElement;
    const root = parent || node.getRootNode();
    const host = parent ? null : root && root.host;
    if (!parent && !host) {
      parts.push(node.tagName || "#document");
      break;
    }
    if (node.id) {
      parts.push(node.tagName + "#" + node.id);
    } else {
      let index = 0;
      for (
        let sib = root.firstElementChild;
        sib && sib !== node;
        sib = sib.nextElementSibling
      ) {
        index += 1;
      }
      parts.push(node.tagName + "[" + index + "]");
    }
    if (host) {
      parts.push("shadow"); // crossed a shadow boundary: the segments above are the host's
    }
    node = parent || host;
  }
  return parts.reverse().join("/");
}

// The element at a point of the document, looked for inside shadow roots as well: from the outside
// everything in one is its host, and the scrollers inside it, which the wheel reaches first, are
// nowhere on the way up from there.
export function elementAtFn(x, y) {
  let at = document.elementFromPoint(x, y);
  while (at && at.shadowRoot && at.shadowRoot.elementFromPoint) {
    const inner = at.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === at) {
      break;
    }
    at = inner;
  }
  return at;
}

// Everything a wheel over @p e can scroll, from the inside out: [name, element] of each, once.
export function scrollersFromFn(e) {
  // The page's own scroller keeps its plain name wherever it is found. It is come to by two routes
  // -- climbed to as an ancestor, or added at the end -- and naming it by path on the first and
  // "page" on the second would be the same mismatch by another name.
  const page = document.scrollingElement;
  const found = [];
  while (e) {
    const style = getComputedStyle(e);
    if (
      /(auto|scroll|overlay)/.test(style.overflowX + " " + style.overflowY) &&
      (e.scrollHeight > e.clientHeight || e.scrollWidth > e.clientWidth)
    ) {
      found.push([e === page ? "page" : scrollerPathFn(e), e]);
    }
    const root = e.getRootNode();
    e = e.parentElement || (root && root.host) || null;
  }
  if (page && !found.some(([name]) => name === "page")) {
    found.push(["page", page]);
  }
  return found;
}

export function scrollOffsetsFn(x, y) {
  const vv = window.visualViewport || { offsetLeft: 0, offsetTop: 0 };
  const at = elementAtFn(x + vv.offsetLeft, y + vv.offsetTop);
  return [["visual-viewport", vv.offsetLeft, vv.offsetTop]].concat(
    scrollersFromFn(at).map(([name, e]) => [name, e.scrollLeft, e.scrollTop]),
  );
}

// The same for what is around an <iframe>, which is `this`, and after each how far it goes that way.
export function scrollOffsetsAroundFn() {
  return scrollersFromFn(this).map(([name, e]) => [
    name === "page" && window === window.top ? "top" : name,
    e.scrollLeft,
    e.scrollTop,
    e.scrollWidth - e.clientWidth,
    e.scrollHeight - e.clientHeight,
  ]);
}

// Whether any scroller present in BOTH reads has moved.
//
// The same rule scrollDistance measures by, and for the same reason: the chain under the point
// changes composition as the content moves, so an entry appearing or disappearing is not movement
// and must not be read as any. The in-page rest detector used to compare the whole serialized
// list, which made exactly that mistake -- it answered "at rest" for a wheel that had not moved
// anything yet, while scrollDistance correctly reported 0, and the page went on moving after the
// reply had been sent.
export function scrollMovedFn(before, now) {
  const was = new Map(before.map((entry) => [entry[0], entry]));
  for (const [name, left, top] of now) {
    const previous = was.get(name);
    if (previous && (previous[1] !== left || previous[2] !== top)) {
      return true;
    }
  }
  return false;
}

// Both readers are stringified into the page, and an injected function cannot call one that stayed
// in the worker: whatever they use has to travel with them. Declared under their own names so the
// same source works unchanged in the worker's scope, where the tests call them directly.
export const SCROLLER_PATH_SOURCE =
  `var scrollerPathFn=${scrollerPathFn.toString()};` +
  `var elementAtFn=${elementAtFn.toString()};` +
  `var scrollersFromFn=${scrollersFromFn.toString()};`;

export const SCROLL_MOVED_SOURCE = `var scrollMovedFn=${scrollMovedFn.toString()};`;

// The hit test itself, run in the page with the target element as `this`.
//
// Two things it must get right, both learned the hard way. document.elementFromPoint reports the
// HOST for any point inside a shadow tree, and Node.contains stops at a shadow boundary -- so a
// plain contains() test reads every element in a shadow root as "missed". Climbing through
// .host as well as .parentNode is what makes the shadow button in the E2E fixture scrollable.
export function pointLandsOnFn(x, y) {
  const v = window.visualViewport || { offsetLeft: 0, offsetTop: 0 };
  const name = (e) => (e ? e.tagName + (e.id ? "#" + e.id : "") : null);
  const climbs = (from, to) => {
    let e = from;
    while (e) {
      if (e === to) {
        return true;
      }
      e = e.parentNode || e.host || null;
    }
    return false;
  };
  const hit = document.elementFromPoint(x + v.offsetLeft, y + v.offsetTop);
  if (!hit) {
    return { hit: null, target: name(this), onTarget: false };
  }
  return {
    hit: name(hit),
    target: name(this),
    onTarget: hit === this || climbs(hit, this) || climbs(this, hit),
  };
}

// Where the wheel will actually land, and how far the scrollers under that point can still
// travel. A scroll that moves nothing is either an edge already reached or a wheel that never
// reached the scroller at all, and those want opposite fixes -- without the room left, the reply
// says "scrolled 0" for both and a model cannot tell which it got.
export function scrollContextFn(x, y) {
  const vv = window.visualViewport || { offsetLeft: 0, offsetTop: 0 };
  const left = x + vv.offsetLeft;
  const top = y + vv.offsetTop;
  const target = document.elementFromPoint(left, top);
  const inner = elementAtFn(left, top);
  return {
    hit: target ? target.tagName + (target.id ? "#" + target.id : "") : null,
    // The wheel over a frame is that one's.
    frame: Boolean(inner) && /^I?FRAME$/i.test(inner.tagName),
    // Named exactly as scrollOffsetsFn names them, so a reply's `room` and its `scrolled` are
    // talking about the same containers under the same labels.
    scrollers: scrollersFromFn(inner).map(([name, e]) => [
      name,
      e.scrollTop,
      e.scrollHeight - e.clientHeight,
      e.scrollLeft,
      e.scrollWidth - e.clientWidth,
    ]),
  };
}

// Both of the above in one look at the page.
export function scrollOffsetsAndContextFn(x, y) {
  const vv = window.visualViewport || { offsetLeft: 0, offsetTop: 0 };
  const context = scrollContextFn(x, y);
  return {
    offsets: [["visual-viewport", vv.offsetLeft, vv.offsetTop]].concat(
      context.scrollers.map(([name, top, , left]) => [name, left, top]),
    ),
    context,
  };
}

// How far the chain under the point can still travel the way the wheel is about to push it.
export function scrollRoom(context, deltaY, deltaX = 0) {
  if (deltaX !== 0) {
    return context.scrollers.reduce((total, entry) => {
      const left = entry.length >= 4 ? entry[3] : 0;
      const maxLeft = entry.length >= 5 ? entry[4] : 0;
      return (
        total + (deltaX > 0 ? Math.max(0, maxLeft - left) : Math.max(0, left))
      );
    }, 0);
  }
  return context.scrollers.reduce(
    (total, [, top, max]) =>
      total + (deltaY > 0 ? Math.max(0, max - top) : Math.max(0, top)),
    0,
  );
}

// Jump the innermost scrollable container along the requested edge's axis under (x, y) -- or the
// document's scrollingElement -- directly to top, bottom, left, or right.
export function scrollToEdgeFn(x, y, edge) {
  const vv = window.visualViewport || { offsetLeft: 0, offsetTop: 0 };
  const horizontal = edge === "left" || edge === "right";
  const page = document.scrollingElement || document.documentElement;
  let target = elementAtFn(x + vv.offsetLeft, y + vv.offsetTop);
  let chosen = null;
  while (target) {
    const style = getComputedStyle(target);
    const ov = horizontal ? style.overflowX : style.overflowY;
    const canScroll = horizontal
      ? target.scrollWidth > target.clientWidth
      : target.scrollHeight > target.clientHeight;
    if (/(auto|scroll|overlay)/.test(ov) && canScroll) {
      chosen = target;
      break;
    }
    const root = target.getRootNode ? target.getRootNode() : null;
    target = target.parentElement || (root && root.host) || null;
  }
  const el = chosen || page;
  if (!el) {
    return { ok: false };
  }
  if (edge === "top") {
    el.scrollTo({ top: 0, behavior: "instant" });
  } else if (edge === "bottom") {
    el.scrollTo({ top: el.scrollHeight, behavior: "instant" });
  } else if (edge === "left") {
    el.scrollTo({ left: 0, behavior: "instant" });
  } else if (edge === "right") {
    el.scrollTo({ left: el.scrollWidth, behavior: "instant" });
  }
  const room =
    edge === "top"
      ? el.scrollTop
      : edge === "bottom"
        ? Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop)
        : edge === "left"
          ? el.scrollLeft
          : Math.max(0, el.scrollWidth - el.clientWidth - el.scrollLeft);
  return { ok: true, at_edge: room <= 1, room: Math.round(room) };
}

// How far the offsets moved in total: the scroller that took the wheel is the one that changed,
// and a chain that handed the scroll on (an inner scroller at its end) moved the outer one. Matched
// by name, never by position: the chain under the point can change as the page moves, and
// subtracting position by position would then subtract one scroller's offset from another's.
export function scrollDistance(before, after) {
  const was = new Map(before.map(([name, left, top]) => [name, [left, top]]));
  let x = 0;
  let y = 0;
  for (const [name, left, top] of after) {
    const previous = was.get(name);
    if (previous) {
      x += left - previous[0];
      y += top - previous[1];
    }
  }
  return { x: Math.round(x), y: Math.round(y) };
}
