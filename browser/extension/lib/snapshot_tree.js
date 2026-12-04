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

// The backend ids of the main document's nodes. DOMSnapshot lists the main frame's document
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

export function axNodeToCapture(node, depth, boundsByBackend, wiredByBackend) {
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
  axApplyGeometry(node, boundsByBackend, rec);
  axApplyStateFlags(props, role, rec);
  axApplyValueFields(node, props, rec);
  return rec;
}

// Walk the AX tree in document (pre-order) order, tracking depth, emitting the capture
// nodes the C++ renderSnapshot consumes.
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
export function pushChildren(stack, node, byId, depth) {
  const childIds = node.childIds;
  if (!childIds || childIds.length === 0) {
    return;
  }
  const nextDepth = depth + 1;
  for (let i = childIds.length - 1; i >= 0; i -= 1) {
    const child = byId.get(childIds[i]);
    if (child) {
      stack.push({ node: child, depth: nextDepth });
    }
  }
}

// Depth-first walk of the seeded roots, emitting capture records in document order. The emitted cap
// (MAX_CAPTURE_NODES) does not bound the WALK on its own -- axNodeToCapture drops unnamed structural
// filler, so a tree of a million <div>s is traversed in full while `out` stays tiny, a
// page-controlled way to hold the single command channel busy past the transport deadline. The
// visit cap bounds that; either bound biting leaves the stack non-empty, reporting the outline as
// partial rather than whole.
export function walkAxTree(roots, byId, boundsByBackend, wiredByBackend) {
  const out = [];
  const seen = new Set();
  const stack = [];
  for (let i = roots.length - 1; i >= 0; i--) {
    stack.push({ node: roots[i], depth: 0 });
  }
  let visited = 0;
  const maxVisits = 20 * MAX_CAPTURE_NODES;
  while (
    stack.length &&
    out.length < MAX_CAPTURE_NODES &&
    visited < maxVisits
  ) {
    visited++;
    const { node, depth } = stack.pop();
    if (!node || seen.has(node.nodeId)) {
      continue;
    }
    seen.add(node.nodeId);
    const rec = axNodeToCapture(node, depth, boundsByBackend, wiredByBackend);
    if (rec) {
      out.push(rec);
    }
    pushChildren(stack, node, byId, depth);
  }
  // A non-empty stack means we hit a cap and dropped the rest of the tree; the caller must tell the
  // model the outline is partial rather than present it as whole.
  return { nodes: out, truncated: stack.length > 0 };
}

export function buildNodes(axTree, boundsByBackend, wiredByBackend) {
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

// Flatten a CDP Page.getFrameTree plus any attached OOPIF child sessions and optional nested
// child frame trees into a bounded list for browser_frames.
export function flattenFrameTree(
  rootTree,
  childSessions = null,
  childTrees = null,
  maxFrames = MAX_LIST_FRAMES,
) {
  const frames = [];
  const seen = new Set();
  let truncated = false;
  const mainFrame = rootTree && rootTree.frame ? rootTree.frame : null;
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
    const url = capFrameText(
      rawFrame.url || (child && child.url) || "",
      MAX_TAB_URL_CHARS,
    );
    const origin =
      rawFrame.securityOrigin && rawFrame.securityOrigin !== "://"
        ? capFrameText(rawFrame.securityOrigin, 256)
        : originFromFrameUrl(url) || (child && child.origin) || "";
    const parentId = String(rawFrame.parentId || parentOverride || "");
    const isMain = frames.length === 0 && !parentId;
    const oopif = Boolean(child);
    const crossOrigin = isMain
      ? false
      : oopif ||
        (Boolean(origin) && Boolean(mainOrigin) && origin !== mainOrigin);
    const entry = {
      frame_id: id,
      url,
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
  return { frames, count: frames.length, truncated };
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
