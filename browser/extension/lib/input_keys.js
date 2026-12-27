// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
// Pure keyboard chord parsing, mouse button/modifier helpers, quad geometry, and scroll argument parsing.

import {
  DEFAULT_SCROLL_PX,
  KEY_DEFS,
  MAC_EDITING_COMMANDS,
  MODIFIER_BITS,
  OEM_KEYS,
  SHIFTED_KEYS,
} from "./constants.js";

// Center of a CDP content-box quad [x1,y1,x2,y2,x3,y3,x4,y4], in the CSS-pixel viewport
// space Input.dispatchMouseEvent expects.
export function quadCenter(quad) {
  const xs = [quad[0], quad[2], quad[4], quad[6]];
  const ys = [quad[1], quad[3], quad[5], quad[7]];
  const avg = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  return { x: avg(xs), y: avg(ys) };
}

// A millisecond count a caller gave: absent means the default, and anything that is not a number
// in range is refused rather than quietly rewritten -- 0 and "soon" would both become the default.
export function boundedMs(raw, fallback, max, what) {
  if (raw === undefined || raw === null) {
    return fallback;
  }
  const ms = Number(raw);
  if (!Number.isFinite(ms) || ms < 0 || ms > max) {
    throw new Error(`${what} must be between 0 and ${max} milliseconds.`);
  }
  return ms;
}

export function boundedCount(raw, fallback, min, max, what) {
  if (raw === undefined || raw === null) {
    return fallback;
  }
  const count = Number(raw);
  if (!Number.isInteger(count) || count < min || count > max) {
    throw new Error(
      `${what} must be a whole number between ${min} and ${max}.`,
    );
  }
  return count;
}

// The point at fractions (u, v) across the quad [x0,y0, x1,y1, x2,y2, x3,y3] -- corners clockwise
// from the top left -- so a sample lands inside a rotated or skewed box too.
export function quadPoint(quad, u, v) {
  const topX = quad[0] + (quad[2] - quad[0]) * u;
  const topY = quad[1] + (quad[3] - quad[1]) * u;
  const bottomX = quad[6] + (quad[4] - quad[6]) * u;
  const bottomY = quad[7] + (quad[5] - quad[7]) * u;
  return { x: topX + (bottomX - topX) * v, y: topY + (bottomY - topY) * v };
}

// The bit of a modifier by its name, undefined when it is none. "ControlOrMeta" is the one shortcuts
// are pressed with on the system the browser runs on, which an agent rarely knows: Command on
// macOS, where Control+A goes to the start of the line and Control+click opens a menu, and Control
// anywhere else.
function modifierBit(name, isMac) {
  const word = String(name).trim().toLowerCase();
  if (word === "controlormeta") {
    return isMac ? MODIFIER_BITS.meta : MODIFIER_BITS.control;
  }
  return MODIFIER_BITS[word];
}

// Parse "Control+Shift" -> the CDP modifier bitmask (reuses MODIFIER_BITS).
// A modifier the map does not know is REFUSED, not dropped. Silently ignoring it would send a
// plain click while reporting the modified one the model asked for -- and "ctrl+click" versus
// "click" is the difference between opening a background tab and navigating the page away.
export function parseModifiers(spec, isMac) {
  if (!spec) {
    return 0;
  }
  let mods = 0;
  for (const part of String(spec).split("+")) {
    const name = part.trim().toLowerCase();
    if (name === "") {
      continue;
    }
    const bit = modifierBit(name, isMac);
    if (!bit) {
      throw new Error(
        "Unknown modifier '" +
          name +
          "'; use one or more of: " +
          Object.keys(MODIFIER_BITS).join(", ") +
          ", controlormeta.",
      );
    }
    mods |= bit;
  }
  return mods;
}

// A pointer button the model did not name is REFUSED rather than coerced to left: a right-click
// silently downgraded to a left-click opens no context menu and reports success for an action
// that never happened.
export function mouseButton(spec) {
  if (spec === undefined || spec === null || spec === "") {
    return "left";
  }
  const name = String(spec).toLowerCase();
  if (name !== "left" && name !== "right" && name !== "middle") {
    throw new Error(
      "Unknown button '" + spec + "'; use left, right, or middle.",
    );
  }
  return name;
}

// Likewise for the click count: 4 is not a triple-click and must not be reported as one.
export function clickCountOf(spec) {
  if (spec === undefined || spec === null || spec === "") {
    return 1;
  }
  const n = Number(spec);
  if (n !== 1 && n !== 2 && n !== 3) {
    throw new Error("click_count must be 1, 2, or 3.");
  }
  return n;
}

// Hit-test the point a ref click will land on: is the topmost element there the target (or a
// descendant of it), or is something else painted over it? Returns {occluded, by, unknown}.
// This is a GATE, not a warning: handleClick refuses on occluded, because DOM.getNodeForLocation
// honours pointer-events, so a node it names over the target is a node the user's own click
// would hit instead. A hit-test that could not be taken returns occluded with unknown:true --
// it proves nothing, and "not occluded" would assert exactly what was never established.
// DOM.getNodeForLocation consumes ROOT-DOCUMENT coordinates (Chromium's InspectorDOMAgent builds
// a document_point from x/y), while DOM.getBoxModel and Input.dispatchMouseEvent use the VISUAL
// viewport's coordinates: the part of the page on screen, which a pinch moves inside the layout
// viewport. Convert through the visual viewport's offset in the layout viewport and the layout
// viewport's scroll, or every click after a scroll or a pinch hit-tests a different element
// above/left of the target and is falsely refused as occluded.
export function documentHitPoint(x, y, state) {
  if (
    !state ||
    state.ok !== true ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(state.scrollX) ||
    !Number.isFinite(state.scrollY) ||
    !Number.isFinite(state.offsetX) ||
    !Number.isFinite(state.offsetY)
  ) {
    return null;
  }
  return {
    x: Math.round(x + state.offsetX + state.scrollX),
    y: Math.round(y + state.offsetY + state.scrollY),
  };
}

// The axis-aligned CSS-pixel rectangle a CDP content quad covers.
export function quadRect(quad) {
  const xs = [quad[0], quad[2], quad[4], quad[6]];
  const ys = [quad[1], quad[3], quad[5], quad[7]];
  const left = Math.min.apply(null, xs),
    top = Math.min.apply(null, ys);
  const right = Math.max.apply(null, xs),
    bottom = Math.max.apply(null, ys);
  return {
    x: Math.round(left),
    y: Math.round(top),
    width: Math.round(right - left),
    height: Math.round(bottom - top),
  };
}

// The definition for one key token, under the modifiers it is pressed with. Shift is part of the
// definition rather than of dispatch alone: a printable key held with Shift produces its SHIFTED
// character, and emitting the raw token as `text` types "1" for "Shift+1" or a lower-case letter
// for "Shift+a" -- the wrong character, reported as the chord that was asked for.
export function keyDefinition(token, modifiers) {
  const named = KEY_DEFS[token.toLowerCase()];
  if (named) {
    return named;
  }
  const shifted = ((modifiers || 0) & MODIFIER_BITS.shift) !== 0;
  if (token.length === 1) {
    const upper = token.toUpperCase();
    if (/[A-Z]/.test(upper)) {
      // key casing follows the (separate) Shift modifier; shortcut matching uses
      // code/keyCode + modifiers, so emit lower-case key to keep DOM state consistent.
      return {
        key: token.toLowerCase(),
        code: "Key" + upper,
        keyCode: upper.charCodeAt(0),
        text: shifted ? upper : token,
      };
    }
    // A token that is ALREADY the shifted glyph ("?" rather than "/") has no further shifted
    // form, so it stands for itself.
    const text = shifted ? SHIFTED_KEYS[token] || token : token;
    if (/[0-9]/.test(upper)) {
      return {
        key: token,
        code: "Digit" + upper,
        keyCode: upper.charCodeAt(0),
        text,
      };
    }
    const oem = OEM_KEYS[token];
    if (oem) {
      return { key: token, code: oem[0], keyCode: oem[1], text };
    }
  }
  throw new Error("Unsupported key: " + token);
}

export function parseChord(keys, isMac) {
  // '+' is a key in its own right ("+" alone, "Control++"), and splitting on '+' leaves it as an
  // empty trailing token. Dropping empty tokens would lose the key entirely -- or, worse, promote
  // the last MODIFIER into the key slot and press something the caller never named.
  const parts = String(keys || "").split("+");
  let keyToken = String(parts.pop()).trim();
  if (keyToken === "" && parts.length > 0 && parts[parts.length - 1] === "") {
    parts.pop();
    keyToken = "+";
  }
  if (keyToken === "") {
    throw new Error(
      'pressKey needs a key or chord, e.g. "Enter" or "Control+A".',
    );
  }
  let modifiers = 0;
  for (const mod of parts) {
    const bit = modifierBit(mod, isMac);
    if (!bit) {
      throw new Error("Unknown modifier: " + mod);
    }
    modifiers |= bit;
  }
  return { modifiers, def: keyDefinition(keyToken, modifiers) };
}

// The Chromium editing commands a chord runs on macOS (see MAC_EDITING_COMMANDS), in the order
// the binding lists them. Commands that insert text are left out: the key event's own `text`
// inserts it, and Chromium has no command that takes the character. Returns [] for a chord with
// no binding -- which is what every chord is off macOS.
export function macEditingCommands(code, modifiers) {
  const parts = [];
  for (const [name, bit] of [
    ["Shift", MODIFIER_BITS.shift],
    ["Control", MODIFIER_BITS.control],
    ["Alt", MODIFIER_BITS.alt],
    ["Meta", MODIFIER_BITS.meta],
  ]) {
    if ((modifiers & bit) !== 0) {
      parts.push(name);
    }
  }
  parts.push(code);
  const binding = MAC_EDITING_COMMANDS[parts.join("+")];
  if (binding === undefined) {
    return [];
  }
  return (Array.isArray(binding) ? binding : [binding])
    .filter((selector) => !selector.startsWith("insert"))
    .map((selector) => selector.slice(0, -1));
}

export function keyEventBase(def, modifiers) {
  return {
    modifiers,
    key: def.key,
    code: def.code,
    windowsVirtualKeyCode: def.keyCode,
    nativeVirtualKeyCode: def.keyCode,
  };
}

// The keyDown for one chord. On macOS it carries the chord's editing commands, without which
// Command+A selects nothing and Backspace deletes nothing (see MAC_EDITING_COMMANDS).
export function keyDownEvent(def, modifiers, isMac) {
  const down = Object.assign({ type: "keyDown" }, keyEventBase(def, modifiers));
  // A keyDown with `text` fires keypress/char: this is what makes Enter's implicit form
  // submit work and makes a printable key actually insert its character. Suppress it under
  // Ctrl/Alt/Meta so chords (Control+A) stay edit commands rather than typing a char.
  const nonShift =
    MODIFIER_BITS.alt | MODIFIER_BITS.control | MODIFIER_BITS.meta;
  if (def.text && (modifiers & nonShift) === 0) {
    down.text = def.text;
  }
  const commands = isMac ? macEditingCommands(def.code, modifiers) : [];
  if (commands.length > 0) {
    down.commands = commands;
  }
  return down;
}

// How far to scroll. Coercing a malformed distance to the default scrolls the page by an amount
// nobody asked for and then reports that as the scroll that was requested.
export function scrollAmountPx(raw) {
  if (raw === undefined || raw === null) {
    return DEFAULT_SCROLL_PX;
  }
  const px = Number(raw);
  if (!Number.isFinite(px) || px <= 0) {
    throw new Error(
      "browser_scroll amount must be a positive number of pixels.",
    );
  }
  return px;
}

// Which way to scroll. An exact-match test against "up" makes every other spelling -- "Up", "UP",
// and any word that is not a direction at all -- scroll DOWN, which for "Up" is the literal
// opposite of what was asked for.
export function scrollDirection(raw) {
  if (raw === undefined || raw === null) {
    return "down";
  }
  const dir = String(raw).trim().toLowerCase();
  if (dir !== "up" && dir !== "down" && dir !== "left" && dir !== "right") {
    throw new Error(
      'browser_scroll direction must be "up", "down", "left", or "right".',
    );
  }
  return dir;
}

export function scrollEdge(raw) {
  const edge = String(raw || "")
    .trim()
    .toLowerCase();
  if (
    edge !== "top" &&
    edge !== "bottom" &&
    edge !== "left" &&
    edge !== "right"
  ) {
    throw new Error(
      'browser_scroll to must be "top", "bottom", "left", or "right".',
    );
  }
  return edge;
}

// Resolve a single character for keystroke-by-keystroke typing (browser_type keystroke:true).
// Returns { def, modifiers } for ASCII/US keyboard keys or null for Unicode characters that
// should be dispatched as Input.dispatchKeyEvent({ type: "char", text }).
export function keystrokeDefinition(ch) {
  if (ch === "\n" || ch === "\r") {
    return { def: KEY_DEFS.enter, modifiers: 0 };
  }
  if (ch === "\t") {
    return { def: KEY_DEFS.tab, modifiers: 0 };
  }
  if (ch === " ") {
    return { def: KEY_DEFS.space, modifiers: 0 };
  }
  if (/^[a-z]$/.test(ch)) {
    return { def: keyDefinition(ch, 0), modifiers: 0 };
  }
  if (/^[A-Z]$/.test(ch)) {
    return {
      def: keyDefinition(ch, MODIFIER_BITS.shift),
      modifiers: MODIFIER_BITS.shift,
    };
  }
  if (/^[0-9]$/.test(ch)) {
    return { def: keyDefinition(ch, 0), modifiers: 0 };
  }
  const shiftedValues = Object.values(SHIFTED_KEYS);
  const needsShift = shiftedValues.includes(ch);
  if (OEM_KEYS[ch]) {
    const mods = needsShift ? MODIFIER_BITS.shift : 0;
    return { def: keyDefinition(ch, mods), modifiers: mods };
  }
  return null;
}
