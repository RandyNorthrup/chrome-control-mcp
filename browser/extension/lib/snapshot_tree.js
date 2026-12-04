// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
// Pure accessibility-tree, DOMSnapshot geometry, actionability, and frame-omission analysis.

import {
  AX_VALUE_MAX_CHARS,
  INTERACTABLE_ROLES,
  MAX_CAPTURE_NODES,
  MAX_FILE_INPUT_NODES,
  MAX_IFRAME_NODES,
  MAX_LIST_FRAMES,
  MAX_MEDIA_NODES,
  MAX_OMITTED_FRAMES,
  MAX_TAB_URL_CHARS,
  POINTER_HANDLER_ATTRS,
  STRUCTURAL_ROLES,
} from "./constants.js";

export function axValue(v) {
  return v && v.value !== undefined && v.value !== null ? String(v.value) : "";
}

// Null-prototype, because the keys are property NAMES arriving from the accessibility tree
// and the values are read back by name a few lines later. On a plain object literal, a
// property named "__proto__" would set this map's prototype instead of becoming an own key,
// and every later lookup for a state the page never set would resolve through an object the
// page chose. Chrome populates these names from its own AXPropertyName enum rather than from
// page strings, so this is defence in depth rather than a live hole -- but a null prototype
// costs nothing and removes the question.
export function indexProps(properties) {
  const map = Object.create(null);
  if (!properties || properties.length === 0) {
    return map;
  }
  for (let i = 0; i < properties.length; i += 1) {
    const p = properties[i];
    if (p && p.name && p.value) {
      map[p.name] = p.value.value;
    }
  }
  return map;
}

// One DOMSnapshot gives every node's backendNodeId + layout bounds in a single call,
// so geometry is a map lookup instead of an N-round-trip DOM.getBoxModel per node.
// captureSnapshot returns ONE document per same-process frame (main at [0], same-origin
// iframes at [1..]); getFullAXTree stitches those same-process subframes into one tree,
// so their nodes need geometry too. Merge EVERY document -- backendNodeId is unique
// tab-wide, so a single map keyed by it has no cross-document collisions.
// Insert the rounded layout box of every node in one document into `map`, keyed by backend node id.
// Split out of buildBoundsMap so the per-document guards and the per-node loop stay individually
// under the complexity limit; behavior is identical to the previous single nested loop.
export function addNodeBounds(map, backendIds, nodeIndex, bounds) {
  for (let i = 0; i < nodeIndex.length; i++) {
    const backend = backendIds[nodeIndex[i]];
    const b = bounds[i];
    if (backend === undefined || !b) {
      continue;
    }
    map.set(backend, {
      x: Math.round(b[0]),
      y: Math.round(b[1]),
      width: Math.round(b[2]),
      height: Math.round(b[3]),
    });
  }
}

// Whether a node carries one of the pointer handler attributes above. Attributes arrive as a
// flat [nameIndex, valueIndex, ...] run of string-table indices. When handlerAttrIndices is
// pre-computed for a snapshot, checks membership in O(1) without per-node string allocations.
export function hasPointerHandlerAttr(attributes, strings, handlerAttrIndices) {
  if (!attributes) {
    return false;
  }
  if (handlerAttrIndices) {
    if (handlerAttrIndices.size === 0) {
      return false;
    }
    for (let i = 0; i + 1 < attributes.length; i += 2) {
      if (handlerAttrIndices.has(attributes[i])) {
        return true;
      }
    }
    return false;
  }
  for (let i = 0; i + 1 < attributes.length; i += 2) {
    if (
      POINTER_HANDLER_ATTRS.has(String(strings[attributes[i]]).toLowerCase())
    ) {
      return true;
    }
  }
  return false;
}

// The node indices in one document whose computed cursor is "pointer". Styles arrive parallel
// to layout.nodeIndex, one array per node in the order captureSnapshot was asked for them --
// "cursor" is the only one asked for, so it is always element 0.
export function pointerNodesOfDocument(doc, pointerStringIndices) {
  const pointerNodes = new Set();
  if (pointerStringIndices.size === 0) {
    return pointerNodes;
  }
  const layout = (doc && doc.layout) || {};
  const nodeIndex = layout.nodeIndex || [];
  const styles = layout.styles || [];
  for (let i = 0; i < nodeIndex.length; i++) {
    const style = styles[i];
    if (style && style.length > 0 && pointerStringIndices.has(style[0])) {
      pointerNodes.add(nodeIndex[i]);
    }
  }
  return pointerNodes;
}

// Why one node in a document counts as wired to the pointer, or null if nothing says it is.
//
// cursor is an INHERITED property: a card with cursor:pointer hands it to every descendant, and
// promoting on the computed value alone turns one clickable card into a ref for the card, its
// heading, its paragraph and its image. Measured, not assumed -- a child inside a pointer card
// reports "pointer" itself. Comparing against the parent is what keeps the outermost element,
// which is the one a click belongs on.
export function wiredReasonFor(
  index,
  nodes,
  pointerNodes,
  strings,
  handlerAttrIndices,
  clickable,
) {
  if (clickable.has(index)) {
    return "click";
  }
  if (
    hasPointerHandlerAttr(
      (nodes.attributes || [])[index],
      strings,
      handlerAttrIndices,
    )
  ) {
    return "hover";
  }
  const parent = (nodes.parentIndex || [])[index];
  if (pointerNodes.has(index) && !pointerNodes.has(parent)) {
    return "pointer";
  }
  return null;
}

// What Chrome already knows about which elements answer the pointer, read out of the SAME
// DOMSnapshot the geometry comes from -- no extra round trip, no evaluation in the page.
//
// This exists because a real page builds its controls out of divs. To the accessibility tree a
// div with a click handler is "generic" with no name, which the capture drops and the renderer
// would drop again -- so the model was shown scenery where the page had a button, and the only
// way to reach it was browser_click_at with a pixel read off a screenshot.
export function buildActionableMap(snapshot) {
  const map = new Map();
  const strings = (snapshot && snapshot.strings) || [];
  const pointerStringIndices = new Set();
  const handlerAttrIndices = new Set();
  for (let i = 0; i < strings.length; i++) {
    const raw = strings[i];
    if (typeof raw !== "string") {
      continue;
    }
    if (raw === "pointer") {
      pointerStringIndices.add(i);
    } else if (
      (raw.charCodeAt(0) === 111 || raw.charCodeAt(0) === 79) &&
      POINTER_HANDLER_ATTRS.has(raw.toLowerCase())
    ) {
      handlerAttrIndices.add(i);
    }
  }
  for (const doc of (snapshot && snapshot.documents) || []) {
    const nodes = (doc && doc.nodes) || {};
    const backendIds = nodes.backendNodeId || [];
    // isClickable is RareBooleanData: the node indices that are true, and nothing for the rest.
    const clickable = new Set(
      (nodes.isClickable && nodes.isClickable.index) || [],
    );
    const pointerNodes = pointerNodesOfDocument(doc, pointerStringIndices);
    for (let i = 0; i < backendIds.length; i++) {
      const backend = backendIds[i];
      if (backend === undefined || map.has(backend)) {
        continue;
      }
      const reason = wiredReasonFor(
        i,
        nodes,
        pointerNodes,
        strings,
        handlerAttrIndices,
        clickable,
      );
      if (reason) {
        map.set(backend, reason);
      }
    }
  }
  return map;
}

export function buildBoundsMap(snapshot) {
  const map = new Map();
  const documents = (snapshot && snapshot.documents) || [];
  for (const doc of documents) {
    if (!doc || !doc.nodes || !doc.layout) {
      continue;
    }
    const layout = doc.layout;
    addNodeBounds(
      map,
      doc.nodes.backendNodeId || [],
      layout.nodeIndex || [],
      layout.bounds || [],
    );
  }
  return map;
}

// Extract non-empty `placeholder` attributes from DOMSnapshot keyed by backendNodeId so inputs
// without an accessible name stay searchable via browser_find and visible in snapshots with zero
// extra CDP round-trips.
export function buildPlaceholderMap(snapshot) {
  const map = new Map();
  const strings = (snapshot && snapshot.strings) || [];
  const placeholderIndices = new Set();
  for (let i = 0; i < strings.length; i += 1) {
    const raw = strings[i];
    if (typeof raw === "string" && raw.toLowerCase() === "placeholder") {
      placeholderIndices.add(i);
    }
  }
  if (placeholderIndices.size === 0) {
    return map;
  }
  for (const doc of (snapshot && snapshot.documents) || []) {
    const nodes = (doc && doc.nodes) || {};
    const backendIds = nodes.backendNodeId || [];
    const attrLists = nodes.attributes || [];
    for (let i = 0; i < backendIds.length; i += 1) {
      const backend = backendIds[i];
      const attrs = attrLists[i];
      if (typeof backend !== "number" || !attrs || map.has(backend)) {
        continue;
      }
      for (let j = 0; j + 1 < attrs.length; j += 2) {
        if (placeholderIndices.has(attrs[j])) {
          const val = String(strings[attrs[j + 1]] ?? "").trim();
          if (val) {
            map.set(backend, val.slice(0, AX_VALUE_MAX_CHARS));
          }
          break;
        }
      }
    }
  }
  return map;
}

// Extract non-empty `href` attributes from DOMSnapshot keyed by backendNodeId so
// browser_find include:["href"] returns link targets with zero extra CDP round-trips.
export function buildHrefMap(snapshot) {
  const map = new Map();
  const strings = (snapshot && snapshot.strings) || [];
  const hrefIndices = new Set();
  for (let i = 0; i < strings.length; i += 1) {
    const raw = strings[i];
    if (typeof raw === "string" && raw.toLowerCase() === "href") {
      hrefIndices.add(i);
    }
  }
  if (hrefIndices.size === 0) {
    return map;
  }
  for (const doc of (snapshot && snapshot.documents) || []) {
    const nodes = (doc && doc.nodes) || {};
    const backendIds = nodes.backendNodeId || [];
    const attrLists = nodes.attributes || [];
    for (let i = 0; i < backendIds.length; i += 1) {
      const backend = backendIds[i];
      const attrs = attrLists[i];
      if (typeof backend !== "number" || !attrs || map.has(backend)) {
        continue;
      }
      for (let j = 0; j + 1 < attrs.length; j += 2) {
        if (hrefIndices.has(attrs[j])) {
          const val = String(strings[attrs[j + 1]] ?? "").trim();
          if (val && !/^javascript:/i.test(val)) {
            map.set(backend, val.slice(0, 512));
          }
          break;
        }
      }
    }
  }
  return map;
}
// first; a same-process subframe's layout boxes are in its own document's coordinates, so only
// these can be compared with the viewport.
export function mainDocumentBackends(snapshot) {
  const doc = snapshot && snapshot.documents && snapshot.documents[0];
  const ids = doc && doc.nodes && doc.nodes.backendNodeId;
  return new Set(Array.isArray(ids) ? ids : []);
}

// The part of the main document on screen, in its own (CSS px) coordinates: the layout viewport's
// scroll plus a pinch's offset inside it, at the pinch's size.
export function visibleRect(state) {
  return {
    x: state.scrollX + state.offsetX,
    y: state.scrollY + state.offsetY,
    width: state.width / state.scale,
    height: state.height / state.scale,
  };
}

// Mark every main-document record wholly outside the visible rect. A record with no box, or from a
// subframe, says nothing about where it is and is left unmarked -- read as on screen.
export function markOffscreen(nodes, mainBackends, rect) {
  for (const rec of nodes) {
    const box = rec.bounds;
    if (!box || !mainBackends.has(rec.backendNodeId)) {
      continue;
    }
    if (
      box.x + box.width <= rect.x ||
      box.x >= rect.x + rect.width ||
      box.y + box.height <= rect.y ||
      box.y >= rect.y + rect.height
    ) {
      rec.offscreen = true;
    }
  }
}

export function isEditableRole(role) {
  return role === "textbox" || role === "searchbox";
}

// An ARIA state that is present but false is not the same fact as one that is absent, so
// these helpers only ever ADD a field. A caller reading a missing field learns "the page did
// not say", which is the honest answer, rather than a fabricated false.
export const axTruthy = (v) => v === true || v === "true" || v === "mixed";

// ARIA `checked` is TRI-state. "mixed" is a partially-checked control (the "select all" whose
// children are split), which is neither checked nor unchecked: collapsing it either way states
// something about the control that is not true, so it is reported as its own field and the
// boolean is left absent -- the outline then makes no claim it cannot support.
export function axApplyCheckedState(props, rec) {
  if (props.checked === "mixed") {
    rec.mixed = true;
  } else if (props.checked !== undefined) {
    rec.checked = props.checked === true || props.checked === "true";
  }
}

// The states that are simply "present and true" become one row each. Written as data rather
// than as a branch per state so that adding an ARIA state is a table entry, and so the shape
// of the check is visible side by side instead of spread over fifteen conditionals.
export const AX_STATE_FLAGS = [
  { prop: "disabled", field: "disabled", when: (v) => v === true },
  { prop: "readonly", field: "readonly", when: (v) => v === true },
  { prop: "required", field: "required", when: (v) => v === true },
  { prop: "busy", field: "busy", when: (v) => v === true },
  { prop: "selected", field: "selected", when: axTruthy },
  { prop: "pressed", field: "pressed", when: axTruthy },
  // "invalid" carries a reason string ("spelling", "grammar"), so anything that is not
  // absent and not an explicit false counts as invalid.
  {
    prop: "invalid",
    field: "invalid",
    when: (v) => v !== undefined && v !== false && v !== "false",
  },
];

// ARIA state, so the model can read expanded/selected/pressed/validity without a round-trip.
export function axApplyStateFlags(props, role, rec) {
  for (const flag of AX_STATE_FLAGS) {
    if (flag.when(props[flag.prop])) {
      rec[flag.field] = true;
    }
  }
  if (
    isEditableRole(role) ||
    (props.editable !== undefined && props.editable !== false)
  ) {
    rec.editable = true;
  }
  axApplyCheckedState(props, rec);
  // expanded is reported as a real boolean rather than only when true, because a collapsed
  // control and a control with no expanded state are different facts to a caller.
  if (props.expanded !== undefined && props.expanded !== "undefined") {
    rec.expanded = axTruthy(props.expanded);
  }
}

// The live value of inputs, sliders and spinbuttons.
export function axApplyValueFields(node, props, rec) {
  const currentValue = node.value && node.value.value;
  if (
    currentValue !== undefined &&
    currentValue !== null &&
    currentValue !== ""
  ) {
    // A silently sliced value reads as the whole value; mark the cut like every other capped
    // field in this file so a longer entry is not mistaken for the control's full contents.
    const raw = String(currentValue);
    rec.value = raw.slice(0, AX_VALUE_MAX_CHARS);
    if (raw.length > AX_VALUE_MAX_CHARS) {
      rec.value_truncated = true;
    }
  }
  if (
    typeof props.valuemin === "number" &&
    typeof props.valuemax === "number"
  ) {
    rec.valuemin = props.valuemin;
    rec.valuemax = props.valuemax;
  }
}

export function axApplyGeometry(node, boundsByBackend, rec) {
  if (typeof node.backendDOMNodeId !== "number") {
    return;
  }
  rec.backendNodeId = node.backendDOMNodeId;
  const b = boundsByBackend.get(node.backendDOMNodeId);
  if (b) {
    rec.bounds = b;
  }
}

// A box worth aiming at. A node with no layout entry, or one laid out to nothing, is not
// something a click or a hover could be pointed at however it was wired -- and admitting those
// would spend the node budget on elements no tool can use.
export function hasUsableBox(boundsByBackend, backend) {
  const box = backend === null ? null : boundsByBackend.get(backend);
  return Boolean(box) && box.width > 0 && box.height > 0;
}

export function axNodeToCapture(
  node,
  depth,
  boundsByBackend,
  wiredByBackend,
  placeholderByBackend = null,
  hrefByBackend = null,
) {
  if (node.ignored) {
    return null;
  }
  const role = axValue(node.role).toLowerCase();
  // Blink emits one InlineTextBox per wrapped line inside StaticText; C++ always drops them as
  // parent repetition, so discarding them here preserves node budget and shrinks IPC frames.
  if (role === "inlinetextbox") {
    return null;
  }
  const props = indexProps(node.properties);
  if (props.hidden === true) {
    return null;
  }
  const backend =
    typeof node.backendDOMNodeId === "number" ? node.backendDOMNodeId : null;
  const box = backend === null ? null : boundsByBackend.get(backend);
  if (
    box &&
    typeof box.width === "number" &&
    typeof box.height === "number" &&
    (box.width <= 0 || box.height <= 0)
  ) {
    return null;
  }
  const name = axValue(node.name);
  const focusable = props.focusable === true;
  const byRole =
    INTERACTABLE_ROLES.has(role) || (focusable && !STRUCTURAL_ROLES.has(role));
  // What the page wired to the pointer, for the elements whose role and focusability say
  // nothing. Only ones with a box, and only when the role has not already earned the ref.
  const wired =
    byRole || !hasUsableBox(boundsByBackend, backend)
      ? null
      : (wiredByBackend && wiredByBackend.get(backend)) || null;
  const interactable = byRole || wired !== null;
  // Structural, unnamed, non-interactable filler is dropped by the C++ renderer anyway
  // (roleIsStructuralNoise); not emitting it here keeps the node budget for content the
  // model can actually see or act on.
  if (!interactable && !name && STRUCTURAL_ROLES.has(role)) {
    return null;
  }
  const rec = {
    role,
    name,
    depth,
    interactable,
    visible: true,
  };
  if (wired !== null) {
    // Why this one carries a ref when its role says "generic". The renderer whitelists the
    // three values; it is never shown as free text.
    rec.wired = wired;
  }
  const placeholder =
    (typeof props.placeholder === "string" && props.placeholder.trim()) ||
    (backend !== null &&
      placeholderByBackend &&
      placeholderByBackend.get(backend)) ||
    "";
  if (placeholder) {
    rec.placeholder = placeholder.slice(0, AX_VALUE_MAX_CHARS);
  }
  if (role === "link" && backend !== null && hrefByBackend) {
    const href = hrefByBackend.get(backend);
    if (href) {
      rec.href = href;
    }
  }
  axApplyGeometry(node, boundsByBackend, rec);
  axApplyStateFlags(props, role, rec);
  axApplyValueFields(node, props, rec);
  return rec;
}

// Walk the AX tree in document (pre-order) order, tracking true kept-ancestor links and emitting
// the capture nodes the C++ renderSnapshot consumes.
// The roots of the AX tree are the nodes no other node lists as a child.
export function axRootsOf(axNodes) {
  const childOf = new Set();
  for (const n of axNodes) {
    for (const c of n.childIds || []) {
      childOf.add(c);
    }
  }
  return axNodes.filter((n) => !childOf.has(n.nodeId));
}

// Push a node's resolvable children onto the DFS stack. pop() is LIFO, so children go on in REVERSE
// to come off in document order -- the same reason the roots are seeded in reverse. Pushed forward,
// the LAST child is walked first and its subtree can spend the whole node budget, truncating an
// earlier sibling out of the outline while `truncated` gives no hint which part is missing.
export function pushChildren(
  stack,
  node,
  byId,
  parentIdx,
  ancestorOnscreen = null,
) {
  const childIds = node.childIds;
  if (!childIds || childIds.length === 0) {
    return;
  }
  for (let i = childIds.length - 1; i >= 0; i -= 1) {
    const child = byId.get(childIds[i]);
    if (child) {
      stack.push({ node: child, parentIdx, ancestorOnscreen });
    }
  }
}

function boxIntersectsRect(box, rect) {
  return (
    box.x + box.width > rect.x &&
    box.x < rect.x + rect.width &&
    box.y + box.height > rect.y &&
    box.y < rect.y + rect.height
  );
}

// Classify one AX node's viewport visibility for budget prioritization:
// 2 = directly bounded on-screen, 1 = unbounded child of an on-screen ancestor, 0 = off-screen.
function nodeViewportTier(
  node,
  boundsByBackend,
  mainBackends,
  rect,
  ancestorOnscreen,
) {
  if (!rect) {
    return { tier: 0, onscreen: ancestorOnscreen };
  }
  const backend =
    typeof node.backendDOMNodeId === "number" ? node.backendDOMNodeId : null;
  const box = backend === null ? null : boundsByBackend.get(backend);
  if (box && (!mainBackends || mainBackends.has(backend))) {
    const inside = boxIntersectsRect(box, rect);
    return { tier: inside ? 2 : 0, onscreen: inside };
  }
  return {
    tier: ancestorOnscreen === true ? 1 : 0,
    onscreen: ancestorOnscreen,
  };
}

// Mark one node and its kept-ancestor chain as selected, up to MAX_CAPTURE_NODES.
function selectWithAncestors(idx, parentIndices, selected, remaining) {
  const chain = [];
  for (let cur = idx; cur >= 0 && !selected[cur]; cur = parentIndices[cur]) {
    chain.push(cur);
  }
  const take = Math.min(chain.length, remaining);
  for (let k = 0; k < take; k += 1) {
    selected[chain[k]] = 1;
  }
  return take;
}

// Select up to MAX_CAPTURE_NODES records from `all`, prioritizing directly on-screen elements
// (and their ancestor containers) first so visible controls are never truncated away on large
// pages, then filling any remaining budget in document order. Recomputes exact kept-ancestor
// depths so C++ rawParents never nests siblings under one another.
function finalizeCapturedNodes(all, parentIndices, tiers, prioritizeViewport) {
  const n = all.length;
  if (n <= MAX_CAPTURE_NODES) {
    const depthOf = new Int32Array(n);
    for (let i = 0; i < n; i += 1) {
      const p = parentIndices[i];
      const depth = p < 0 ? 0 : depthOf[p] + 1;
      depthOf[i] = depth;
      all[i].depth = depth;
    }
    return all;
  }
  const selected = new Uint8Array(n);
  let count = 0;
  if (prioritizeViewport) {
    for (let targetTier = 2; targetTier >= 1; targetTier -= 1) {
      for (let i = 0; i < n && count < MAX_CAPTURE_NODES; i += 1) {
        if (tiers[i] === targetTier && !selected[i]) {
          count += selectWithAncestors(
            i,
            parentIndices,
            selected,
            MAX_CAPTURE_NODES - count,
          );
        }
      }
    }
  }
  for (let i = 0; i < n && count < MAX_CAPTURE_NODES; i += 1) {
    if (!selected[i]) {
      selected[i] = 1;
      count += 1;
    }
  }
  const out = [];
  const depthOf = new Int32Array(n);
  for (let i = 0; i < n; i += 1) {
    if (!selected[i]) {
      continue;
    }
    let p = parentIndices[i];
    while (p >= 0 && !selected[p]) {
      p = parentIndices[p];
    }
    const depth = p < 0 ? 0 : depthOf[p] + 1;
    depthOf[i] = depth;
    all[i].depth = depth;
    out.push(all[i]);
  }
  return out;
}

// Depth-first walk of the seeded roots, emitting capture records in document order with exact
// kept-ancestor depths. When a viewport rect is provided, the walk scans up to `maxVisits` nodes
// before capping to MAX_CAPTURE_NODES so visible elements late in DOM order (e.g. a sidebar filter
// box on a long docs page) are never dropped ahead of off-screen content.
export function walkAxTree(
  roots,
  byId,
  boundsByBackend,
  wiredByBackend,
  viewport = null,
  placeholderByBackend = null,
  hrefByBackend = null,
) {
  const all = [];
  const parentIndices = [];
  const tiers = [];
  const seen = new Set();
  const stack = [];
  const rect = viewport && viewport.rect ? viewport.rect : null;
  const mainBackends =
    viewport && viewport.mainBackends ? viewport.mainBackends : null;
  for (let i = roots.length - 1; i >= 0; i -= 1) {
    stack.push({ node: roots[i], parentIdx: -1, ancestorOnscreen: null });
  }
  let visited = 0;
  const maxVisits = 30 * MAX_CAPTURE_NODES;
  while (stack.length && visited < maxVisits) {
    if (rect === null && all.length >= MAX_CAPTURE_NODES) {
      break;
    }
    visited += 1;
    const { node, parentIdx, ancestorOnscreen } = stack.pop();
    if (!node || seen.has(node.nodeId)) {
      continue;
    }
    seen.add(node.nodeId);
    const vis = nodeViewportTier(
      node,
      boundsByBackend,
      mainBackends,
      rect,
      ancestorOnscreen,
    );
    const rec = axNodeToCapture(
      node,
      0,
      boundsByBackend,
      wiredByBackend,
      placeholderByBackend,
      hrefByBackend,
    );
    let nextParent = parentIdx;
    if (rec) {
      nextParent = all.length;
      all.push(rec);
      parentIndices.push(parentIdx);
      tiers.push(vis.tier);
    }
    pushChildren(stack, node, byId, nextParent, vis.onscreen);
  }
  const truncated = stack.length > 0 || all.length > MAX_CAPTURE_NODES;
  const nodes = finalizeCapturedNodes(all, parentIndices, tiers, rect !== null);
  return { nodes, truncated };
}

export function buildNodes(
  axTree,
  boundsByBackend,
  wiredByBackend,
  viewport = null,
  placeholderByBackend = null,
  hrefByBackend = null,
) {
  const axNodes = (axTree && axTree.nodes) || [];
  const byId = new Map();
  for (let i = 0; i < axNodes.length; i += 1) {
    byId.set(axNodes[i].nodeId, axNodes[i]);
  }
  return walkAxTree(
    axRootsOf(axNodes),
    byId,
    boundsByBackend,
    wiredByBackend || new Map(),
    viewport,
    placeholderByBackend,
    hrefByBackend,
  );
}

function snapshotAttrMap(pairs, strings) {
  const attrs = Object.create(null);
  if (!pairs) {
    return attrs;
  }
  for (let i = 0; i + 1 < pairs.length; i += 2) {
    const key = strings[pairs[i]];
    if (typeof key === "string") {
      attrs[key.toLowerCase()] = String(strings[pairs[i + 1]] ?? "");
    }
  }
  return attrs;
}

// Extract <audio>, <video>, and hidden <input type="file"> directly from the DOMSnapshot that
// captureSnapshot already fetched, avoiding Wave 2 DOM.getDocument / querySelectorAll /
// describeNode CDP round-trips. Returns null when the snapshot lacks nodeName arrays (e.g.
// minimal unit-test mocks), signalling the caller to fall back to DOM queries.
export function extractSnapshotMediaAndFileInputs(snapshot, existing) {
  const docs = snapshot && snapshot.documents;
  if (
    !Array.isArray(docs) ||
    docs.length === 0 ||
    !docs.every((d) => d && d.nodes && Array.isArray(d.nodes.nodeName))
  ) {
    return null;
  }
  const strings = snapshot.strings || [];
  const tagByIndex = new Map();
  for (let i = 0; i < strings.length; i += 1) {
    const raw = strings[i];
    if (typeof raw !== "string" || (raw.length !== 5 && raw.length !== 6)) {
      continue;
    }
    const lower = raw.toLowerCase();
    if (
      lower === "audio" ||
      lower === "video" ||
      lower === "input" ||
      lower === "iframe"
    ) {
      tagByIndex.set(i, lower);
    }
  }
  if (tagByIndex.size === 0) {
    return { mediaNodes: [], fileNodes: [], iframeNodes: [], truncated: false };
  }
  const have = new Set();
  for (const n of existing) {
    if (typeof n.backendNodeId === "number") {
      have.add(n.backendNodeId);
    }
  }
  const mediaNodes = [];
  const fileNodes = [];
  const iframeNodes = [];
  const mediaBudget = Math.max(
    0,
    Math.min(MAX_MEDIA_NODES, MAX_CAPTURE_NODES - existing.length),
  );
  let mediaTruncated = false;
  let fileTruncated = false;
  let iframeTruncated = false;
  for (const doc of docs) {
    const nodes = doc.nodes;
    const nodeNames = nodes.nodeName || [];
    const backendIds = nodes.backendNodeId || [];
    const attrLists = nodes.attributes || [];
    for (let i = 0; i < nodeNames.length; i += 1) {
      const tag = tagByIndex.get(nodeNames[i]);
      if (!tag) {
        continue;
      }
      const backend = backendIds[i];
      if (typeof backend !== "number" || have.has(backend)) {
        continue;
      }
      if (tag === "audio" || tag === "video") {
        if (mediaNodes.length >= mediaBudget) {
          mediaTruncated = true;
          continue;
        }
        const attrs = snapshotAttrMap(attrLists[i], strings);
        mediaNodes.push({
          role: tag,
          name: attrs["aria-label"] || attrs.title || tag,
          depth: 0,
          interactable: true,
          visible: true,
          backendNodeId: backend,
        });
        have.add(backend);
      } else if (tag === "iframe") {
        if (iframeNodes.length >= MAX_IFRAME_NODES) {
          iframeTruncated = true;
          continue;
        }
        const attrs = snapshotAttrMap(attrLists[i], strings);
        iframeNodes.push({
          role: "iframe",
          name:
            attrs.title ||
            attrs["aria-label"] ||
            attrs.name ||
            attrs.src ||
            "iframe",
          depth: 0,
          interactable: false,
          visible: true,
          backendNodeId: backend,
        });
        have.add(backend);
      } else {
        const attrs = snapshotAttrMap(attrLists[i], strings);
        if (
          String(attrs.type || "")
            .trim()
            .toLowerCase() !== "file"
        ) {
          continue;
        }
        if (fileNodes.length >= MAX_FILE_INPUT_NODES) {
          fileTruncated = true;
          continue;
        }
        fileNodes.push({
          role: "filechooser",
          name:
            attrs["aria-label"] ||
            attrs.title ||
            attrs.name ||
            attrs.id ||
            "file input",
          depth: 0,
          interactable: true,
          visible: true,
          hidden_input: true,
          accepts: attrs.accept || "",
          multiple: Object.prototype.hasOwnProperty.call(attrs, "multiple"),
          backendNodeId: backend,
        });
        have.add(backend);
      }
    }
  }
  const remainingAfterMedia = Math.max(
    0,
    MAX_CAPTURE_NODES - existing.length - mediaNodes.length,
  );
  const keptFiles =
    fileNodes.length > remainingAfterMedia
      ? fileNodes.slice(0, remainingAfterMedia)
      : fileNodes;
  const remainingAfterFiles = Math.max(
    0,
    remainingAfterMedia - keptFiles.length,
  );
  const keptIframes =
    iframeNodes.length > remainingAfterFiles
      ? iframeNodes.slice(0, remainingAfterFiles)
      : iframeNodes;
  return {
    mediaNodes,
    fileNodes: keptFiles,
    iframeNodes: keptIframes,
    truncated:
      mediaTruncated ||
      fileTruncated ||
      iframeTruncated ||
      keptFiles.length < fileNodes.length ||
      keptIframes.length < iframeNodes.length,
  };
}

// Count every frame in the tree Chrome reports for the tab.
export function countFrames(frameTree) {
  if (!frameTree) {
    return 0;
  }
  let total = 1;
  for (const child of frameTree.childFrames || []) {
    total += countFrames(child);
  }
  return total;
}

// DOMSnapshot's documentURL keeps the "#fragment" (it mirrors document.URL), but
// Page.getFrameTree's frame.url drops it (the fragment is a separate frame.urlFragment we
// never read). Compare both sides fragment-insensitively, or a page at ".../docs#intro"
// with no iframes would see its own main frame falsely listed as an omitted cross-origin one.
export function stripFragment(url) {
  return String(url).split("#")[0];
}

// The document URLs the single capture DID reach (main frame + same-process subframes),
// fragment-stripped. DOMSnapshot stores documentURL as an index into the shared string table.
export function sameProcessUrls(snapshot) {
  const urls = new Set();
  const strings = (snapshot && snapshot.strings) || [];
  for (const doc of (snapshot && snapshot.documents) || []) {
    if (
      doc &&
      typeof doc.documentURL === "number" &&
      strings[doc.documentURL] != null
    ) {
      urls.add(stripFragment(strings[doc.documentURL]));
    }
  }
  return urls;
}

export function collectFrameUrls(frameTree, out) {
  if (!frameTree || !frameTree.frame) {
    return;
  }
  if (frameTree.frame.url) {
    out.push(frameTree.frame.url);
  }
  for (const child of frameTree.childFrames || []) {
    collectFrameUrls(child, out);
  }
}

// Deduplicate http(s) frame URLs into a capped list, reporting whether the cap cut it. Only
// http(s), so the model gets frames it can actually navigate to. Scanning continues past the cap
// instead of breaking, so truncated reflects frames genuinely left out rather than every
// duplicate or non-http entry that happened to trail the list.
export function capFrameUrls(urls, covered) {
  const omitted = [];
  const seen = new Set();
  let truncated = false;
  for (const url of urls) {
    const key = stripFragment(url);
    if (
      !/^https?:\/\//i.test(url) ||
      (covered && covered.has(key)) ||
      seen.has(key)
    ) {
      continue;
    }
    seen.add(key);
    if (omitted.length >= MAX_OMITTED_FRAMES) {
      truncated = true;
      continue;
    }
    omitted.push(url); // the original (already fragmentless) URL, navigable as-is
  }
  return { frames: omitted, truncated };
}

// The http(s) frames present in the tab but NOT covered by the same-process capture, i.e.
// the cross-origin (out-of-process) iframes whose content is missing.
export function collectOmittedFrames(snapshot, frameTree) {
  const covered = sameProcessUrls(snapshot);
  const all = [];
  collectFrameUrls(frameTree, all);
  return capFrameUrls(all, covered);
}

function originFromFrameUrl(url) {
  if (typeof url !== "string" || !url) {
    return "";
  }
  try {
    const parsed = new URL(url);
    return parsed.origin && parsed.origin !== "null" ? parsed.origin : "";
  } catch (_e) {
    return "";
  }
}

function capFrameText(value, maxChars) {
  const text = typeof value === "string" ? value : "";
  return text.length > maxChars ? text.slice(0, maxChars) : text;
}

const MAX_FRAME_PATH_CHARS = 120;
const MAX_FRAME_QUERY_CHARS = 80;
const MAX_FRAME_HASH_CHARS = 40;
const MAX_NON_HTTP_FRAME_URL_CHARS = 160;

// Trim long query/fragment strings (and overly long paths or data URLs) in
// browser_frames output so base64 runner states do not burn thousands of tokens
// by default. Callers that need the complete URL can pass full_urls: true.
export function shortenFrameUrl(rawUrl, fullUrls = false) {
  const capped = capFrameText(rawUrl, MAX_TAB_URL_CHARS);
  if (fullUrls || !capped) {
    return { url: capped, shortened: false };
  }
  if (!/^https?:\/\//i.test(capped)) {
    if (capped.length <= MAX_NON_HTTP_FRAME_URL_CHARS) {
      return { url: capped, shortened: false };
    }
    return {
      url: capped.slice(0, MAX_NON_HTTP_FRAME_URL_CHARS) + "\u2026",
      shortened: true,
    };
  }
  let parsed;
  try {
    parsed = new URL(capped);
  } catch (_e) {
    return { url: capped, shortened: false };
  }
  let shortened = false;
  let pathname = parsed.pathname || "";
  if (pathname.length > MAX_FRAME_PATH_CHARS) {
    pathname = pathname.slice(0, MAX_FRAME_PATH_CHARS) + "\u2026";
    shortened = true;
  }
  let search = parsed.search || "";
  if (search.length > MAX_FRAME_QUERY_CHARS + 1) {
    search = search.slice(0, MAX_FRAME_QUERY_CHARS + 1) + "\u2026";
    shortened = true;
  }
  let hash = parsed.hash || "";
  if (hash.length > MAX_FRAME_HASH_CHARS + 1) {
    hash = hash.slice(0, MAX_FRAME_HASH_CHARS + 1) + "\u2026";
    shortened = true;
  }
  return {
    url: parsed.origin + pathname + search + hash,
    shortened,
  };
}

function isInheritedOriginUrl(url) {
  const trimmed = typeof url === "string" ? url.trim() : "";
  return trimmed === "" || /^about:(blank|srcdoc)$/i.test(trimmed);
}

// Read the document's own title from the AX tree root (RootWebArea) with zero
// extra CDP round-trips; returns "" when the frame has no <title>.
export function axRootTitle(axTree) {
  const nodes = (axTree && axTree.nodes) || [];
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!node) {
      continue;
    }
    const role = axValue(node.role).toLowerCase();
    if (role === "rootwebarea" || role === "webarea") {
      return axValue(node.name).trim();
    }
  }
  return "";
}

// Flatten a CDP Page.getFrameTree plus any attached OOPIF child sessions and optional nested
// child frame trees into a bounded list for browser_frames.
export function flattenFrameTree(
  rootTree,
  childSessions = null,
  childTrees = null,
  maxFrames = MAX_LIST_FRAMES,
  options = null,
) {
  const fullUrls = Boolean(options && options.fullUrls === true);
  const frames = [];
  const seen = new Set();
  const originById = new Map();
  let truncated = false;
  let urlsShortened = false;
  const mainFrame = rootTree && rootTree.frame ? rootTree.frame : null;
  const mainFrameId = mainFrame && mainFrame.id ? String(mainFrame.id) : "";
  const mainOrigin = mainFrame
    ? mainFrame.securityOrigin && mainFrame.securityOrigin !== "://"
      ? mainFrame.securityOrigin
      : originFromFrameUrl(mainFrame.url || "")
    : "";

  const pushFrame = (rawFrame, parentOverride = "") => {
    if (!rawFrame || !rawFrame.id) {
      return;
    }
    const id = String(rawFrame.id);
    if (seen.has(id)) {
      return;
    }
    seen.add(id);
    if (frames.length >= maxFrames) {
      truncated = true;
      return;
    }
    const child = childSessions ? childSessions.get(id) : null;
    const rawUrl = rawFrame.url || (child && child.url) || "";
    const shaped = shortenFrameUrl(rawUrl, fullUrls);
    if (shaped.shortened) {
      urlsShortened = true;
    }
    const isMain =
      frames.length === 0 &&
      (!mainFrameId || id === mainFrameId) &&
      !rawFrame.parentId &&
      !parentOverride;
    let parentId = String(rawFrame.parentId || parentOverride || "");
    if (!isMain && !parentId && mainFrameId && id !== mainFrameId) {
      parentId = mainFrameId;
    }
    let origin =
      rawFrame.securityOrigin && rawFrame.securityOrigin !== "://"
        ? capFrameText(rawFrame.securityOrigin, 256)
        : originFromFrameUrl(rawUrl) || (child && child.origin) || "";
    if (!origin && isInheritedOriginUrl(rawUrl)) {
      const parentChild =
        parentId && childSessions ? childSessions.get(parentId) : null;
      origin =
        (parentId && originById.get(parentId)) ||
        (parentChild && parentChild.origin) ||
        mainOrigin ||
        "";
    }
    if (origin) {
      originById.set(id, origin);
    }
    const oopif = Boolean(child);
    const crossOrigin = isMain
      ? false
      : origin && mainOrigin
        ? origin !== mainOrigin
        : oopif;
    const entry = {
      frame_id: id,
      url: shaped.url,
      origin,
      cross_origin: crossOrigin,
      oopif,
    };
    if (parentId) {
      entry.parent_frame_id = parentId;
    }
    const name = capFrameText(rawFrame.name || "", 128).trim();
    if (name) {
      entry.name = name;
    }
    frames.push(entry);
  };

  const stack = [];
  if (rootTree) {
    stack.push({ node: rootTree, parentId: "" });
  }
  while (stack.length > 0) {
    const { node, parentId } = stack.pop();
    if (!node || !node.frame) {
      continue;
    }
    pushFrame(node.frame, parentId);
    const id = String(node.frame.id || "");
    const nestedTree = childTrees && id ? childTrees.get(id) : null;
    const children = [];
    if (Array.isArray(node.childFrames)) {
      for (const c of node.childFrames) {
        children.push({ node: c, parentId: id });
      }
    }
    if (nestedTree && Array.isArray(nestedTree.childFrames)) {
      for (const c of nestedTree.childFrames) {
        children.push({ node: c, parentId: id });
      }
    }
    for (let i = children.length - 1; i >= 0; i -= 1) {
      stack.push(children[i]);
    }
  }
  if (childSessions) {
    for (const [id, child] of childSessions) {
      if (seen.has(id)) {
        continue;
      }
      pushFrame(
        {
          id,
          parentId: child.parentFrameId || "",
          url: child.url || "",
          securityOrigin: child.origin || "",
        },
        child.parentFrameId || "",
      );
    }
  }
  return { frames, count: frames.length, truncated, urlsShortened };
}

// Restrict a multi-document DOMSnapshot to the single document matching @p frameId.
export function filterSnapshotToFrame(snapshot, frameId) {
  if (!snapshot || !Array.isArray(snapshot.documents) || !frameId) {
    return snapshot;
  }
  const strings = snapshot.strings || [];
  const matched = snapshot.documents.filter((doc) => {
    if (!doc || typeof doc.frameId !== "number") {
      return false;
    }
    return strings[doc.frameId] === frameId;
  });
  return { ...snapshot, documents: matched };
}
