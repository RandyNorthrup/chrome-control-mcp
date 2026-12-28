// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
// Pure accessibility-tree, DOMSnapshot geometry, actionability, and frame-omission analysis.

import {
  ALWAYS_DRAWN,
  DRAWN_FOR_READING,
  AX_VALUE_MAX_CHARS,
  INTERACTABLE_ROLES,
  MAX_CAPTURE_NODES,
  MAX_FILE_INPUT_NODES,
  MAX_IFRAME_NODES,
  MAX_LIST_FRAMES,
  MAX_MEDIA_NODES,
  MAX_OMITTED_FRAMES,
  MAX_TAB_URL_CHARS,
  MIN_INLINE_FRAME_PX,
  POINTER_HANDLER_ATTRS,
  SNAPSHOT_STYLES,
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
// captureSnapshot returns ONE document per same-process frame (main at [0], the frames of its
// site at [1..]), and their nodes need geometry too. Merge EVERY document -- backendNodeId is
// unique to the process, so a single map keyed by it has no cross-document collisions.
// Insert the rounded layout box of every node in one document into `map`, keyed by backend node id
// and put where @p place says, which takes the document's own coordinates to the first document's.
export function addNodeBounds(
  map,
  backendIds,
  nodeIndex,
  bounds,
  place = AS_IT_IS,
) {
  for (let i = 0; i < nodeIndex.length; i++) {
    const backend = backendIds[nodeIndex[i]];
    const b = bounds[i];
    if (backend === undefined || !b) {
      continue;
    }
    map.set(backend, {
      x: Math.round(b[0] * place.across + place.x),
      y: Math.round(b[1] * place.down + place.y),
      width: Math.round(b[2] * place.across),
      height: Math.round(b[3] * place.down),
    });
  }
}

// -- frames in the page's own process ----------------------------------------
//
// A frame of the page's site shares its process. Its document comes back with the page's in one
// DOMSnapshot, in coordinates of its own, and its accessibility tree not at all unless it is asked
// for by the frame's id: getFullAXTree answers for one document.

function layoutBoxOf(doc, nodeIndex) {
  const layout = (doc && doc.layout) || {};
  const at = (layout.nodeIndex || []).indexOf(nodeIndex);
  const box = at < 0 ? null : (layout.bounds || [])[at];
  return box || null;
}

function intersection(a, b) {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x),
    height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y),
  };
}

// How a document's coordinates are taken to another's: how much larger it is drawn there, across and
// down, and where its corner is.
const AS_IT_IS = { x: 0, y: 0, across: 1, down: 1 };

// An <iframe>'s borders and padding are taken for no more than this, both sides together. One whose
// box is further from the size of what is in it is drawn larger or smaller than that is.
const FRAME_EDGES_PX = 64;

const DOCUMENT_NODE = 9;

// Where the document of a frame stands: @p box is the <iframe>'s in the document around it, which
// itself stands at @p around.
function placeInFrame(doc, box, around) {
  const [type] = (doc.nodes && doc.nodes.nodeType) || [];
  const view = type === DOCUMENT_NODE ? layoutBoxOf(doc, 0) : null;
  const known = view !== null && view[2] > 0 && view[3] > 0;
  const [width, height] = known ? [view[2], view[3]] : [box[2], box[3]];
  // Both sizes are rounded, each in its own way.
  const edges = [box[2] - width, box[3] - height];
  const scaled = edges.some((each) => each < -1 || each > FRAME_EDGES_PX);
  const [left, top] = scaled ? [0, 0] : edges.map((each) => each / 2);
  const across = around.across * (scaled ? box[2] / width : 1);
  const down = around.down * (scaled ? box[3] / height : 1);
  const scrolled = [doc.scrollOffsetX || 0, doc.scrollOffsetY || 0];
  return {
    x: around.x + (box[0] + left) * around.across - scrolled[0] * across,
    y: around.y + (box[1] + top) * around.down - scrolled[1] * down,
    across,
    down,
  };
}

// Whether an <iframe> has a box worth looking into.
function hasRoom(box) {
  return (
    Boolean(box) &&
    box[2] >= MIN_INLINE_FRAME_PX &&
    box[3] >= MIN_INLINE_FRAME_PX
  );
}

// The nodes of @p doc that are in a closed <details> or in what content-visibility hides. A page can
// have a closed <details> show all it holds, and only Chrome's own tree says so: @p isTold says which
// backendNodeIds that has, and it has nothing of what is folded away.
function foldedNodes(doc, strings, isTold) {
  const { nodeName = [], attributes = [], parentIndex = [] } = doc.nodes || {};
  const { backendNodeId = [] } = doc.nodes || {};
  const { nodeIndex = [], styles = [] } = doc.uncut || doc.layout || {};
  const details = strings.indexOf("DETAILS");
  const summary = strings.indexOf("SUMMARY");
  const open = strings.indexOf("open");
  const hidden = strings.indexOf("hidden");
  const closed = new Set();
  const opened = (list = []) =>
    list.some((name, i) => i % 2 === 0 && name === open);
  nodeName.forEach((name, node) => {
    if (details >= 0 && name === details && !opened(attributes[node])) {
      closed.add(node);
    }
  });
  const empty = new Set(
    nodeIndex.filter(
      (_node, i) =>
        hidden >= 0 &&
        styles[i] &&
        styles[i][STYLE_DRAWN] === hidden &&
        !ALWAYS_DRAWN.includes(strings[styles[i][STYLE_DISPLAY]]),
    ),
  );
  const folded = new Set();
  if (closed.size === 0 && empty.size === 0) {
    return folded;
  }
  // The nearest closed <details> each node is in, or none. Its first summary is not in it. A parent
  // comes before what it holds.
  const fold = [];
  const headed = new Set();
  parentIndex.forEach((parent, node) => {
    const heads =
      closed.has(parent) && nodeName[node] === summary && !headed.has(parent);
    if (heads) {
      headed.add(parent);
    }
    fold.push(closed.has(parent) && !heads ? parent : (fold[parent] ?? -1));
  });
  if (closed.size > 0) {
    backendNodeId.forEach((id, node) => {
      if (fold[node] >= 0 && isTold(id)) {
        for (let at = fold[node]; at >= 0; at = fold[at]) {
          closed.delete(at);
        }
      }
    });
  }
  parentIndex.forEach((parent, node) => {
    if (
      folded.has(parent) ||
      empty.has(parent) ||
      (closed.has(parent) && fold[node] === parent)
    ) {
      folded.add(node);
    }
  });
  return folded;
}

// @p snapshot without a place for what is folded away. Chrome gives it none either, until something
// on the page measures it: from then on it is told as though it were on show. @p axTree is Chrome's
// tree of the page, or of as many of its documents as there is one for; of the others, a closed
// <details> is taken to hide what it holds. A document keeps as `uncut` what it had, so that this can
// be done over once there is a tree.
export function withoutFolds(snapshot, axTree = null) {
  const { documents, strings } = snapshot || {};
  if (!Array.isArray(documents) || !Array.isArray(strings)) {
    return snapshot;
  }
  let told = null;
  const isTold = (id) => {
    told ||= new Set(
      ((axTree && axTree.nodes) || []).map((node) => node.backendDOMNodeId),
    );
    return told.has(id);
  };
  return {
    ...snapshot,
    documents: documents.map((doc) => {
      if (!doc || !doc.layout) {
        return doc;
      }
      const { uncut = doc.layout, ...rest } = doc;
      const folded = foldedNodes(doc, strings, isTold);
      const { nodeIndex = [], bounds = [], styles = [] } = uncut;
      if (!nodeIndex.some((node) => folded.has(node))) {
        return { ...rest, layout: uncut };
      }
      const kept = (_entry, i) => !folded.has(nodeIndex[i]);
      return {
        ...rest,
        uncut,
        layout: {
          nodeIndex: nodeIndex.filter(kept),
          bounds: bounds.filter(kept),
          styles: styles.filter(kept),
        },
      };
    }),
  };
}

// The frames of @p snapshot whose documents have parts that Chrome puts off drawing until they are
// scrolled near. Whether it does so now is for the page to say: a part that is put off can have boxes
// in a capture all the same.
export function framesWithParts(snapshot) {
  const docs = (snapshot && snapshot.documents) || [];
  const strings = (snapshot && snapshot.strings) || [];
  const auto = strings.indexOf("auto");
  if (auto < 0) {
    return [];
  }
  return docs
    .filter((doc) =>
      ((doc && doc.layout && doc.layout.styles) || []).some(
        (style) => style && style[STYLE_DRAWN] === auto,
      ),
    )
    .map((doc) => String(strings[doc.frameId] || ""))
    .filter((frameId) => frameId !== "");
}

// The documents a capture holds besides its first, each after the one it is in:
// { at, frameId, url, owner, shown, place, clip }. `owner` is the backendNodeId of the <iframe>.
// `shown` says whether that has a box worth looking into; the content of one that does stands where
// `place` puts it, and can be seen through `clip` and nowhere else.
export function heldDocuments(snapshot) {
  const docs = (snapshot && snapshot.documents) || [];
  const strings = (snapshot && snapshot.strings) || [];
  const held = [];
  const reached = new Map([[0, { shown: true, place: AS_IT_IS, clip: null }]]);
  // Grows as it is walked: a document's own frames follow it.
  for (const [at, around] of reached) {
    const nodes = (docs[at] && docs[at].nodes) || {};
    const inside = nodes.contentDocumentIndex || {};
    (inside.index || []).forEach((node, i) => {
      const child = (inside.value || [])[i];
      if (!docs[child] || reached.has(child)) {
        return;
      }
      const box = around.shown ? layoutBoxOf(docs[at], node) : null;
      const shown = hasRoom(box);
      const entry = { shown, place: AS_IT_IS, clip: null };
      if (shown) {
        const { x, y, across, down } = around.place;
        const outer = {
          x: x + box[0] * across,
          y: y + box[1] * down,
          width: box[2] * across,
          height: box[3] * down,
        };
        entry.place = placeInFrame(docs[child], box, around.place);
        entry.clip = around.clip ? intersection(around.clip, outer) : outer;
      }
      reached.set(child, entry);
      held.push({
        at: child,
        frameId: String(strings[docs[child].frameId] || ""),
        url: String(strings[docs[child].documentURL] || ""),
        owner: (nodes.backendNodeId || [])[node],
        ...entry,
      });
    });
  }
  return held;
}

// @p snapshot with only the documents at @p kept, in that order, each still naming the ones inside
// it that were kept.
function keepDocuments(snapshot, kept) {
  const place = new Map(kept.map((at, i) => [at, i]));
  return {
    ...snapshot,
    documents: kept.map((at) => {
      const doc = snapshot.documents[at];
      const inside = doc && doc.nodes && doc.nodes.contentDocumentIndex;
      if (!inside || !inside.value || inside.value.length === 0) {
        return doc;
      }
      const index = [];
      const value = [];
      inside.value.forEach((child, i) => {
        if (place.has(child)) {
          index.push(inside.index[i]);
          value.push(place.get(child));
        }
      });
      return {
        ...doc,
        nodes: { ...doc.nodes, contentDocumentIndex: { index, value } },
      };
    }),
  };
}

// @p axTree with the trees of the frames inside it hung under the nodes of the <iframe>s that hold
// them. @p frames is [{ owner, tree }], a frame after the one it is in. Node ids are numbered per
// document, so each tree's are made its own first. One whose <iframe> has no node is left out.
export function withFrameTrees(axTree, frames) {
  if (frames.length === 0) {
    return axTree;
  }
  const nodes = [...((axTree && axTree.nodes) || [])];
  const byElement = new Map();
  const index = (from) => {
    for (let i = from; i < nodes.length; i += 1) {
      const backend = nodes[i].backendDOMNodeId;
      if (typeof backend === "number" && !byElement.has(backend)) {
        byElement.set(backend, i);
      }
    }
  };
  index(0);
  frames.forEach(({ owner, tree }, n) => {
    const holder = byElement.get(owner);
    const [root] = axRootsOf(tree.nodes);
    if (holder === undefined || !root) {
      return;
    }
    const own = (id) => n + ":" + id;
    const from = nodes.length;
    for (const node of tree.nodes) {
      nodes.push({
        ...node,
        nodeId: own(node.nodeId),
        parentId: node === root ? nodes[holder].nodeId : own(node.parentId),
        childIds: (node.childIds || []).map(own),
      });
    }
    nodes[holder] = {
      ...nodes[holder],
      childIds: [...(nodes[holder].childIds || []), own(root.nodeId)],
    };
    index(from);
  });
  return { ...axTree, nodes };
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
// to layout.nodeIndex, one array per node in the order of SNAPSHOT_STYLES, whose first is
// "cursor".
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
  const places = new Map(
    heldDocuments(snapshot).map(({ at, place }) => [at, place]),
  );
  documents.forEach((doc, at) => {
    if (!doc || !doc.nodes || !doc.layout) {
      return;
    }
    const layout = doc.layout;
    addNodeBounds(
      map,
      doc.nodes.backendNodeId || [],
      layout.nodeIndex || [],
      layout.bounds || [],
      places.get(at),
    );
  });
  return map;
}

// -- text a person cannot see ------------------------------------------------
//
// The accessibility tree leaves out what display and visibility hide, and nothing else: words at
// opacity 0, in a font of no size, in the color of their background, clipped away or parked far
// off the page are all in it. They are how a page speaks to an agent behind its user's back, so
// each is marked for what it is. Marked rather than dropped: a section that fades in on scroll and
// a label written for screen readers are hidden the same way, and are worth reading.

const STYLE_OPACITY = SNAPSHOT_STYLES.indexOf("opacity");
const STYLE_FONT_SIZE = SNAPSHOT_STYLES.indexOf("font-size");
const STYLE_COLOR = SNAPSHOT_STYLES.indexOf("color");
const STYLE_BACKGROUND = SNAPSHOT_STYLES.indexOf("background-color");
const STYLE_IMAGE = SNAPSHOT_STYLES.indexOf("background-image");
const STYLE_CLIP_PATH = SNAPSHOT_STYLES.indexOf("clip-path");
const STYLE_OVERFLOW = SNAPSHOT_STYLES.indexOf("overflow-y");
const STYLE_SCHEME = SNAPSHOT_STYLES.indexOf("color-scheme");
const STYLE_DRAWN = SNAPSHOT_STYLES.indexOf("content-visibility");
const STYLE_DISPLAY = SNAPSHOT_STYLES.indexOf("display");

const DOM_TEXT_NODE = 3;
const CLIPPED_AWAY =
  /^(?:inset\((?:[5-9]\d|100)(?:\.\d+)?%|(?:circle|ellipse)\(0|polygon\(0(?:px|%)? 0(?:px|%)?, 0(?:px|%)? 0(?:px|%)?, 0)/;
const PAINTED_TAGS = new Set(["img", "video", "canvas", "svg", "picture"]);
// Left of the page by this much is parked out of reach, not merely overhanging an edge.
const PARKED_LEFT_PX = -1000;
// Channels this close (of 255) are one color to the eye.
const SAME_COLOR_DISTANCE = 8;

// "rgb(1, 2, 3)" or "rgba(1, 2, 3, 0.5)" as [r, g, b, a], or null for any other notation.
export function parseRgb(text) {
  const m =
    /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)$/.exec(
      String(text || ""),
    );
  return m
    ? [
        Number(m[1]),
        Number(m[2]),
        Number(m[3]),
        m[4] === undefined ? 1 : Number(m[4]),
      ]
    : null;
}

function sameColor(a, b) {
  return (
    Math.abs(a[0] - b[0]) <= SAME_COLOR_DISTANCE &&
    Math.abs(a[1] - b[1]) <= SAME_COLOR_DISTANCE &&
    Math.abs(a[2] - b[2]) <= SAME_COLOR_DISTANCE
  );
}

function boxHoldsCenterOf(outer, inner) {
  const x = inner[0] + inner[2] / 2;
  const y = inner[1] + inner[3] / 2;
  return (
    x >= outer[0] &&
    x <= outer[0] + outer[2] &&
    y >= outer[1] &&
    y <= outer[1] + outer[3]
  );
}

const PAGE_WHITE = [255, 255, 255, 1];

// The color behind an element's own text: its background, or what was @p behind it when it has
// none. Null when an image or a translucent layer makes the color anyone's guess.
function backgroundUnder(style, strings, behind) {
  const image = strings[style[STYLE_IMAGE]];
  if (image && image !== "none") {
    return null;
  }
  const color = parseRgb(strings[style[STYLE_BACKGROUND]]);
  if (!color) {
    return null;
  }
  if (color[3] === 0) {
    return behind;
  }
  return color[3] === 1 ? color : null;
}

function hidesItsText(style, strings, box) {
  return (
    strings[style[STYLE_OPACITY]] === "0" ||
    CLIPPED_AWAY.test(strings[style[STYLE_CLIP_PATH]] || "") ||
    (box !== null &&
      (box[2] <= 1 || box[3] <= 1) &&
      strings[style[STYLE_OVERFLOW]] !== "visible" &&
      strings[style[STYLE_CLIP_PATH]] !== DRAWN_FOR_READING)
  );
}

// Whether text in the color of its background is in plain sight after all: something else is
// painted where it stands, such as the picture beside a white heading laid over it. An element
// that holds the text does not count, for its paint is what the nearest background covers.
function showsOverPaint({ i, box, ink }, painters, parents) {
  const holders = new Set();
  for (let up = parents[i]; up >= 0 && !holders.has(up); up = parents[up]) {
    holders.add(up);
  }
  return painters.some(
    (p) =>
      !holders.has(p.i) &&
      boxHoldsCenterOf(p.box, box) &&
      (p.color === null || (ink[3] !== 0 && !sameColor(ink, p.color))),
  );
}

// Add the backendNodeIds of one document's invisible text nodes, and of the elements all of whose
// text is invisible, to @p out. Nodes arrive parents first, so one pass down carries what an
// ancestor decides -- hidden already; clipping or scrolling, where a box above or left of the
// page is scrolled away rather than parked; the color behind -- and one pass up counts. @p canvas
// is the color behind the whole document, null when that is not known, and @p unseenFrame says that
// nobody can see the frame it is in. An <iframe> nobody can see is added for what it holds. The
// texts in the color of their background go into @p doubts, when there is one: whether something
// else is painted behind them only the whole document tells.
function addInvisibleNodes(doc, strings, out, canvas, unseenFrame, doubts) {
  const nodes = (doc && doc.nodes) || {};
  const layout = (doc && doc.layout) || {};
  const ids = nodes.backendNodeId || [];
  const parents = nodes.parentIndex || [];
  const types = nodes.nodeType || [];
  const names = nodes.nodeName || [];
  const styles = layout.styles || [];
  const bounds = layout.bounds || [];
  const count = ids.length;
  const layoutOf = new Int32Array(count).fill(-1);
  (layout.nodeIndex || []).forEach((node, at) => {
    if (layoutOf[node] === -1) {
      layoutOf[node] = at; // a node's first box is its principal one
    }
  });
  const hidden = new Uint8Array(count);
  if (unseenFrame) {
    hidden[0] = 1; // the document's own node, which every other is under
  }
  const clips = new Uint8Array(count);
  const styled = new Uint8Array(count);
  const behind = new Array(count).fill(null);
  const texts = new Int32Array(count);
  const unseen = new Int32Array(count);
  const painters = [];
  const camouflaged = [];
  const parentOf = (i) => (parents[i] >= 0 && parents[i] < i ? parents[i] : -1);
  const parked = (i, box) =>
    !clips[i] && (box[0] + box[2] <= PARKED_LEFT_PX || box[1] + box[3] <= 0);
  for (let i = 0; i < count; i += 1) {
    const parent = parentOf(i);
    if (parent >= 0) {
      hidden[i] = hidden[parent];
      clips[i] = clips[parent];
      styled[i] = styled[parent];
      behind[i] = behind[parent];
    }
    const at = layoutOf[i];
    const style = at < 0 ? null : styles[at];
    if (!style || style.length < SNAPSHOT_STYLES.length) {
      continue;
    }
    const box = bounds[at] || null;
    if (types[i] === DOM_TEXT_NODE) {
      if (!box) {
        continue;
      }
      texts[i] = 1;
      if (
        hidden[i] ||
        parked(i, box) ||
        strings[style[STYLE_FONT_SIZE]] === "0px"
      ) {
        unseen[i] = 1;
        continue;
      }
      const ink = parseRgb(strings[style[STYLE_COLOR]]);
      if (behind[i] && ink && (ink[3] === 0 || sameColor(ink, behind[i]))) {
        camouflaged.push({ i, box, ink });
      }
      continue;
    }
    if (hidesItsText(style, strings, box)) {
      hidden[i] = 1;
    }
    if (!styled[i]) {
      // The page's own canvas is white, unless the page follows a dark color scheme.
      styled[i] = 1;
      behind[i] = /dark/.test(strings[style[STYLE_SCHEME]] || "")
        ? null
        : canvas;
    }
    const under = behind[i];
    behind[i] = backgroundUnder(style, strings, under);
    const tag = String(strings[names[i]] || "").toLowerCase();
    if (
      (tag === "iframe" || tag === "frame") &&
      box &&
      (hidden[i] || parked(i, box)) &&
      ids[i] !== undefined
    ) {
      out.add(ids[i]);
    }
    // What lies above or left of the page's own scroller, <html> or <body>, cannot be reached.
    if (
      strings[style[STYLE_OVERFLOW]] !== "visible" &&
      tag !== "html" &&
      tag !== "body"
    ) {
      clips[i] = 1;
    }
    if (box && (PAINTED_TAGS.has(tag) || behind[i] !== under)) {
      painters.push({
        i,
        box,
        color: PAINTED_TAGS.has(tag) ? null : behind[i],
      });
    }
  }
  for (const text of camouflaged) {
    doubts?.add(ids[text.i]);
    if (!showsOverPaint(text, painters, parents)) {
      unseen[text.i] = 1;
    }
  }
  for (let i = count - 1; i >= 0; i -= 1) {
    if (texts[i] > 0 && texts[i] === unseen[i] && ids[i] !== undefined) {
      out.add(ids[i]);
    }
    const parent = parentOf(i);
    if (parent >= 0) {
      texts[parent] += texts[i];
      unseen[parent] += unseen[i];
    }
  }
}

// @p framed says that the first document is a frame's too, not the page itself. A frame that paints
// no background shows what the page around it has there.
export function buildInvisibleSet(snapshot, framed = false, doubts = null) {
  const out = new Set();
  const strings = (snapshot && snapshot.strings) || [];
  const docs = (snapshot && snapshot.documents) || [];
  if (docs.length > 0) {
    const canvas = framed ? null : PAGE_WHITE;
    addInvisibleNodes(docs[0], strings, out, canvas, false, doubts);
  }
  // Each after the one it is in, so what hides its frame is known.
  for (const { at, owner, shown } of heldDocuments(snapshot)) {
    const unseen = !shown || out.has(owner);
    addInvisibleNodes(docs[at], strings, out, null, unseen, doubts);
  }
  return out;
}

// Whether the <iframe> with the backendNodeId @p owner, one of those in a capture, has room for anyone
// to see what is in it. One in a frame that has none itself is in buildInvisibleSet.
export function holderHasRoom(snapshot, owner) {
  const docs = (snapshot && snapshot.documents) || [];
  const idsIn = (doc) => (doc && doc.nodes && doc.nodes.backendNodeId) || [];
  const at = docs.findIndex((doc) => idsIn(doc).includes(owner));
  if (at < 0) {
    return true; // nothing is known against it
  }
  return hasRoom(layoutBoxOf(docs[at], idsIn(docs[at]).indexOf(owner)));
}

// -- frames the origin policy denies -----------------------------------------
//
// A frame of the page's own site shares its process, so its document comes back with the page's in
// one capture. @p isDenied (given a url) says which may not be shown; a frame inside a denied one
// goes with it, since about:blank and srcdoc say nothing about whose they are.
export function withoutDeniedDocuments(snapshot, axTree, isDenied) {
  const docs = (snapshot && snapshot.documents) || [];
  const strings = (snapshot && snapshot.strings) || [];
  const parentOf = new Map();
  docs.forEach((doc, at) => {
    const held = doc && doc.nodes && doc.nodes.contentDocumentIndex;
    for (const child of (held && held.value) || []) {
      parentOf.set(child, at);
    }
  });
  const denied = new Set();
  docs.forEach((doc, at) => {
    if (
      at > 0 &&
      (denied.has(parentOf.get(at)) || isDenied(strings[doc.documentURL]))
    ) {
      denied.add(at);
    }
  });
  if (denied.size === 0) {
    return { snapshot, axTree, dropped: 0 };
  }
  const gone = new Set();
  for (const at of denied) {
    for (const id of (docs[at].nodes && docs[at].nodes.backendNodeId) || []) {
      gone.add(id);
    }
  }
  // Parents precede their children in the tree Chrome returns, so one pass takes a whole branch.
  const cut = new Set();
  const nodes = ((axTree && axTree.nodes) || []).filter((node) => {
    if (gone.has(node.backendDOMNodeId) || cut.has(node.parentId)) {
      cut.add(node.nodeId);
      return false;
    }
    return true;
  });
  return {
    snapshot: keepDocuments(
      snapshot,
      docs.map((_doc, at) => at).filter((at) => !denied.has(at)),
    ),
    axTree: { ...axTree, nodes },
    dropped: denied.size,
  };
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
// The elements whose place in the first document's coordinates is known, which is where the viewport
// is: that document's own, and those of the frames shown in it. Each with what it is seen through,
// the box of its frame, or null for the first document's.
export function placedBackends(snapshot) {
  const placed = new Map();
  const add = (at, clip) => {
    const doc = snapshot.documents[at];
    const ids = doc && doc.nodes && doc.nodes.backendNodeId;
    for (const id of Array.isArray(ids) ? ids : []) {
      placed.set(id, clip);
    }
  };
  if (snapshot && snapshot.documents) {
    add(0, null);
    for (const { at, shown, clip } of heldDocuments(snapshot)) {
      if (shown) {
        add(at, clip);
      }
    }
  }
  return placed;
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

// Mark every record wholly outside the visible rect, or scrolled out of the frame it is in. A record
// with no box, or whose place is not known (see placedBackends), is left unmarked -- read as on
// screen.
export function markOffscreen(nodes, placed, rect) {
  for (const rec of nodes) {
    const box = rec.bounds;
    if (!box || !placed.has(rec.backendNodeId)) {
      continue;
    }
    if (!boxInView(box, rect, placed.get(rec.backendNodeId))) {
      rec.offscreen = true;
    }
  }
}

// Mark the elements that take up so much of the window that they are what the page stands on, not a
// thing on it: at least as tall as nearly all of it, and half of it in all. A page built by a
// framework listens for clicks on one such element, and the first words of the page are not its name.
const GROUND_HEIGHT = 0.9;
const GROUND_AREA = 0.5;
const MIN_GROUND_PX = 400;

export function coversWindow(box, rect) {
  return (
    Boolean(box && rect) &&
    box.height >= Math.max(MIN_GROUND_PX, GROUND_HEIGHT * rect.height) &&
    box.width * box.height >= GROUND_AREA * rect.width * rect.height
  );
}

export function markGround(nodes, rect) {
  for (const rec of nodes) {
    if (rec.interactable && coversWindow(rec.bounds, rect)) {
      rec.ground = true;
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

// Whether an accessibility node can be acted on for what it is, whatever the page wired to it.
export function actsByRole(node) {
  const role = axValue(node.role).toLowerCase();
  return (
    INTERACTABLE_ROLES.has(role) ||
    (indexProps(node.properties).focusable === true &&
      !STRUCTURAL_ROLES.has(role))
  );
}

export function axNodeToCapture(
  node,
  depth,
  boundsByBackend,
  wiredByBackend,
  placeholderByBackend = null,
  hrefByBackend = null,
  invisible = null,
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
  if (!interactable && name && invisible && invisible.has(backend)) {
    rec.invisible = true;
  }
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

// Whether any of @p box is inside @p rect, seen through @p clip when there is one.
function boxInView(box, rect, clip) {
  return clip
    ? boxIntersectsRect(box, intersection(clip, rect))
    : boxIntersectsRect(box, rect);
}

// Classify one AX node's viewport visibility for budget prioritization:
// 2 = directly bounded on-screen, 1 = unbounded child of an on-screen ancestor, 0 = off-screen.
function nodeViewportTier(
  node,
  boundsByBackend,
  placed,
  rect,
  ancestorOnscreen,
) {
  if (!rect) {
    return { tier: 0, onscreen: ancestorOnscreen };
  }
  const backend =
    typeof node.backendDOMNodeId === "number" ? node.backendDOMNodeId : null;
  const box = backend === null ? null : boundsByBackend.get(backend);
  if (box && (!placed || placed.has(backend))) {
    const inside = boxInView(box, rect, placed ? placed.get(backend) : null);
    return { tier: inside ? 2 : 0, onscreen: inside };
  }
  return {
    tier: ancestorOnscreen === true ? 1 : 0,
    onscreen: ancestorOnscreen,
  };
}

// Mark one node and its kept-ancestor chain as selected, up to the budget remaining.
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

// Select up to @p cap records from `all`, prioritizing directly on-screen elements
// (and their ancestor containers) first so visible controls are never truncated away on large
// pages, then filling any remaining budget in document order. Recomputes exact kept-ancestor
// depths so C++ rawParents never nests siblings under one another.
function finalizeCapturedNodes(
  all,
  parentIndices,
  tiers,
  prioritizeViewport,
  cap,
) {
  const n = all.length;
  if (n <= cap) {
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
      for (let i = 0; i < n && count < cap; i += 1) {
        if (tiers[i] === targetTier && !selected[i]) {
          count += selectWithAncestors(i, parentIndices, selected, cap - count);
        }
      }
    }
  }
  for (let i = 0; i < n && count < cap; i += 1) {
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

// Whether @p rec is only the text of the control it stands in, whose name already says it: a
// quarter of a large page's records, sent and read for nothing.
function repeatsControlName(rec, parent) {
  return (
    rec.role === "statictext" &&
    !rec.interactable &&
    Boolean(parent) &&
    parent.interactable &&
    parent.name === rec.name
  );
}

// Depth-first walk of the seeded roots, emitting capture records in document order with exact
// kept-ancestor depths. When a viewport rect is provided, the walk scans up to `maxVisits` nodes
// before capping to options.maxNodes (MAX_CAPTURE_NODES unless told otherwise) so visible elements late in DOM order (e.g. a sidebar filter
// box on a long docs page) are never dropped ahead of off-screen content.
export function walkAxTree(
  roots,
  byId,
  boundsByBackend,
  wiredByBackend,
  viewport = null,
  placeholderByBackend = null,
  hrefByBackend = null,
  options = null,
) {
  const cap = (options && options.maxNodes) || MAX_CAPTURE_NODES;
  const invisible = (options && options.invisible) || null;
  const all = [];
  const parentIndices = [];
  const tiers = [];
  const seen = new Set();
  const stack = [];
  const rect = viewport && viewport.rect ? viewport.rect : null;
  const placed = viewport && viewport.placed ? viewport.placed : null;
  for (let i = roots.length - 1; i >= 0; i -= 1) {
    stack.push({ node: roots[i], parentIdx: -1, ancestorOnscreen: null });
  }
  let visited = 0;
  const maxVisits = Math.max(30 * MAX_CAPTURE_NODES, 10 * cap);
  while (stack.length && visited < maxVisits) {
    if (rect === null && all.length >= cap) {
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
      placed,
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
      invisible,
    );
    let nextParent = parentIdx;
    // The text inside a control named by it says the name again. The server drops such a line;
    // left out here, it does not take up the place of something else on the page.
    if (rec && repeatsControlName(rec, all[parentIdx])) {
      continue;
    }
    if (rec) {
      nextParent = all.length;
      all.push(rec);
      parentIndices.push(parentIdx);
      tiers.push(vis.tier);
    }
    pushChildren(stack, node, byId, nextParent, vis.onscreen);
  }
  const truncated = stack.length > 0 || all.length > cap;
  const nodes = finalizeCapturedNodes(
    all,
    parentIndices,
    tiers,
    rect !== null,
    cap,
  );
  return { nodes, truncated };
}

export function buildNodes(
  axTree,
  boundsByBackend,
  wiredByBackend,
  viewport = null,
  placeholderByBackend = null,
  hrefByBackend = null,
  options = null,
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
    options,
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
export function extractSnapshotMediaAndFileInputs(
  snapshot,
  existing,
  maxNodes = MAX_CAPTURE_NODES,
) {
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
    Math.min(MAX_MEDIA_NODES, maxNodes - existing.length),
  );
  let mediaTruncated = false;
  let fileTruncated = false;
  let iframeTruncated = false;
  // A frame inside one that is not shown is not shown either.
  const unseen = new Set(
    heldDocuments(snapshot)
      .filter(({ shown }) => !shown)
      .map(({ at }) => at),
  );
  for (let at = 0; at < docs.length; at += 1) {
    const nodes = docs[at].nodes;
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
        if (unseen.has(at)) {
          continue;
        }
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
    maxNodes - existing.length - mediaNodes.length,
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

  // A tree and everything under it. The frames inside one with a session of its own are in the tree
  // that session gave, and in no other.
  const pushTree = (tree) => {
    const stack = [{ node: tree, parentId: "" }];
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
  };
  pushTree(rootTree);
  if (childSessions) {
    for (const [id, child] of childSessions) {
      if (seen.has(id)) {
        continue;
      }
      const own = childTrees && childTrees.get(id);
      pushTree({
        frame: {
          id,
          name: own && own.frame ? own.frame.name : "",
          parentId: child.holderFrameId || child.parentFrameId || "",
          url: child.url || "",
          securityOrigin: child.origin || "",
        },
      });
    }
  }
  return { frames, count: frames.length, truncated, urlsShortened };
}

// Restrict a multi-document DOMSnapshot to the document of @p frameId and those of the frames in it.
export function filterSnapshotToFrame(snapshot, frameId) {
  if (!snapshot || !Array.isArray(snapshot.documents) || !frameId) {
    return snapshot;
  }
  const docs = snapshot.documents;
  const strings = snapshot.strings || [];
  const kept = [
    docs.findIndex(
      (doc) =>
        doc &&
        typeof doc.frameId === "number" &&
        strings[doc.frameId] === frameId,
    ),
  ].filter((at) => at >= 0);
  // Grows as it is walked, and never takes one twice.
  for (const at of kept) {
    const inside = docs[at].nodes && docs[at].nodes.contentDocumentIndex;
    for (const child of (inside && inside.value) || []) {
      if (docs[child] && !kept.includes(child)) {
        kept.push(child);
      }
    }
  }
  return keepDocuments(snapshot, kept);
}
