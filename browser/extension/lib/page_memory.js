// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
//
// What a page keeps in memory: how many objects of each class there are, which elements it holds on to that
// are no longer in it, and what has come on top since the last look.
//
// The functions that go over the page's objects run where those live, among the page's own scripts, which may
// have put something of their own in the place of what is built in. They would be handed every object there
// is. So one of the functions is given what it calls, once Chrome has said that each is its own (see
// areBuiltIn), and looks up nothing. It goes by each object and has to be quick. The others are called with
// `throwOnSideEffect`, which ends them at the first thing that would be noticed outside.

// What countKindsFn is given, and the Map it fills.
export const COUNTING_TOOLS =
  "[Object.getPrototypeOf, Reflect.apply, Map.prototype.get, Map.prototype.set, new Map()]";
const BUILT_IN = ["getPrototypeOf", "apply", "get", "set"];

// Whether the first of @p tools, as Chrome describes them, are the browser's. Of a function of the page's it
// gives the source text, and none can read like this.
export function areBuiltIn(tools) {
  return BUILT_IN.every(
    (name, i) =>
      tools[i] &&
      tools[i].type === "function" &&
      tools[i].description === `function ${name}() { [native code] }`,
  );
}

// Called on the list of all objects of a document: how many have each prototype. Objects made one after the
// other lie next to each other and are mostly of one kind, so it is runs of them that are added up.
export function countKindsFn(getPrototypeOf, apply, get, set, kinds) {
  const { length } = this;
  let last = null;
  let run = 0;
  for (let i = 0; i < length; i += 1) {
    const prototype = getPrototypeOf(this[i]);
    if (prototype !== last) {
      if (run > 0) {
        apply(set, kinds, [last, (apply(get, kinds, [last]) || 0) + run]);
      }
      last = prototype;
      run = 0;
    }
    run += 1;
  }
  if (run > 0) {
    apply(set, kinds, [last, (apply(get, kinds, [last]) || 0) + run]);
  }
}

// Called on what that filled: `[whether all are here, n, name, prototype, n, ...]`, the most frequent first.
// The name is that of a class the page made, and null for one of the browser's, which Chrome can name.
export function listKindsFn(most) {
  const valueOf = (object, key) => {
    const property = Object.getOwnPropertyDescriptor(object, key);
    return property ? property.value : undefined;
  };
  const nameOf = (prototype) => {
    const made = valueOf(prototype, "constructor");
    if (
      typeof made !== "function" ||
      Function.prototype.toString.call(made).endsWith("{ [native code] }")
    ) {
      return null;
    }
    const name = valueOf(made, "name");
    return typeof name === "string" && name ? name : "(unnamed)";
  };
  const all = [...this].sort((one, other) => other[1] - one[1]);
  return [
    all.length <= most,
    ...all
      .slice(0, most)
      .flatMap(([prototype, n]) => [n, nameOf(prototype), prototype]),
  ];
}

// Called on the nodes that the page's scripts have come by: the trees that are in no document, by what their
// outermost element is, as JSON. What a template or a parsed document holds was never in the page, and is not
// lost from it.
export function detachedTreesFn(ms, nameChars) {
  const ELEMENT = 1;
  const FRAGMENT = 11;
  const LOOK_EVERY = 500;
  const until = Date.now() + ms;
  let looked = 0;
  let late = false;
  const tooLate = () => {
    late ||= looked % LOOK_EVERY === 0 && Date.now() > until;
    looked += 1;
    return late;
  };
  // How many elements are in a tree, those in the shadow roots of others included. A root that is closed is
  // known once something in it is come by.
  const roots = new Set();
  const sizeOf = (top) => {
    let size = 0;
    const left = [top];
    while (left.length > 0) {
      const root = left.pop();
      const inside = [...root.querySelectorAll("*")];
      size += inside.length;
      for (const { shadowRoot } of [root, ...inside]) {
        if (tooLate()) {
          return size;
        }
        if (shadowRoot && !roots.has(shadowRoot)) {
          roots.add(shadowRoot);
          left.push(shadowRoot);
        }
      }
    }
    return size;
  };
  // The first call of its kind has the browser make functions and classes for the page, which are to be there
  // at the first look as well.
  document.querySelectorAll("x-none");
  const topOf = new Map();
  const kindOf = new Map(); // by the outermost of each tree that counts
  const kinds = new Map();
  const nameOf = (element) => {
    const id = element.getAttribute("id");
    const classes = (element.getAttribute("class") || "")
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2);
    return [
      element.localName,
      ...(id ? ["#" + id] : []),
      ...classes.map((each) => "." + each),
    ]
      .join("")
      .slice(0, nameChars);
  };
  const above = (node) =>
    node.parentNode || (node.nodeType === FRAGMENT && node.host) || null;
  let trees = 0;
  let elements = 0;
  for (const node of this) {
    if (tooLate()) {
      break;
    }
    try {
      if (node.isConnected) {
        continue;
      }
    } catch (_e) {
      continue; // a prototype, which is no node itself
    }
    const way = [];
    let top = node;
    while (!topOf.has(top)) {
      way.push(top);
      const next = above(top);
      if (!next) {
        break;
      }
      top = next;
    }
    const known = topOf.has(top);
    top = known ? topOf.get(top) : top;
    for (const each of way) {
      topOf.set(each, top);
    }
    const isElement = top.nodeType === ELEMENT;
    if (
      !known &&
      (isElement || top.nodeType === FRAGMENT) &&
      top.localName !== "template" &&
      top.ownerDocument.defaultView
    ) {
      const size = sizeOf(top) + (isElement ? 1 : 0);
      if (size > 0) {
        const name = isElement ? nameOf(top) : "#document-fragment";
        const kind = kinds.get(name) || {
          element: name,
          trees: 0,
          elements: 0,
        };
        trees += 1;
        elements += size;
        kind.trees += 1;
        kind.elements += size;
        kinds.set(name, kind);
        kindOf.set(top, kind);
      }
    }
    const kind = kindOf.get(top);
    for (const each of kind ? way : []) {
      if (each !== top && each.nodeType === FRAGMENT && !roots.has(each)) {
        roots.add(each);
        const size = sizeOf(each);
        elements += size;
        kind.elements += size;
      }
    }
  }
  return JSON.stringify({
    trees,
    elements,
    whole: !late,
    kinds: [...kinds.values()],
  });
}

// What listKindsFn gave, as Chrome lists it with Runtime.getProperties: { whole, own, builtIn }, the latter two
// Maps from the name of a class to how many there are.
export function readKinds(properties) {
  const at = new Map(properties.map(({ name, value }) => [name, value]));
  const said = (i) => at.get(String(i));
  const own = new Map();
  const builtIn = new Map();
  for (let i = 1; said(i + 2); i += 3) {
    const { type, className } = said(i + 2);
    const given = said(i + 1).value;
    const classes = given ? own : builtIn;
    const name =
      given || (type === "function" ? "Function" : className || "Object");
    classes.set(name, (classes.get(name) || 0) + said(i).value);
  }
  return { whole: said(0).value, own, builtIn };
}

const summed = (list, key) => list.reduce((sum, each) => sum + each[key], 0);

function mergedCounts(maps) {
  const all = new Map();
  for (const [name, n] of maps.flatMap((map) => [...map])) {
    all.set(name, (all.get(name) || 0) + n);
  }
  return all;
}

// The same for all documents of a page together.
export function mergedTallies(tallies) {
  return {
    size: summed(tallies, "size"),
    whole: tallies.every(({ whole }) => whole),
    own: mergedCounts(tallies.map(({ own }) => own)),
    builtIn: mergedCounts(tallies.map(({ builtIn }) => builtIn)),
  };
}

// And for what detachedTreesFn gave of each.
export function mergedTrees(found) {
  const kinds = new Map();
  for (const { element, trees, elements } of found.flatMap(
    (each) => each.kinds,
  )) {
    const kind = kinds.get(element) || { element, trees: 0, elements: 0 };
    kind.trees += trees;
    kind.elements += elements;
    kinds.set(element, kind);
  }
  return {
    trees: summed(found, "trees"),
    elements: summed(found, "elements"),
    whole: found.every(({ whole }) => whole),
    kinds: [...kinds.values()],
  };
}

const inMegabytes = (bytes) => Math.round(bytes / 104857.6) / 10;

// How many more there are of each than there were, those that grew the most first.
function grown(now, before) {
  return [...now]
    .map(([name, n]) => [name, n - (before.get(name) || 0)])
    .filter(([, more]) => more > 0)
    .sort((one, other) => other[1] - one[1]);
}

const byName = (kinds, count) =>
  new Map(kinds.map((kind) => [kind.element, kind[count]]));

const classList = (pairs, limit, count) =>
  pairs.slice(0, limit).map(([name, n]) => ({ class: name, [count]: n }));
const mostFirst = (classes) =>
  [...classes].sort((one, other) => other[1] - one[1]);

// The reply, from what was found @p now and what was at the last look at the same document, if there was one:
// { at, metrics, tally, detached }. Without @p tally the objects were not counted.
export function memoryReport(now, before, limit) {
  const { metrics, tally, detached } = now;
  const report = {
    heap_mb: inMegabytes(metrics.JSHeapUsedSize),
    nodes: metrics.Nodes,
    listeners: metrics.JSEventListeners,
    documents: metrics.Documents,
  };
  if (tally) {
    report.objects = tally.size;
    report.classes = classList(mostFirst(tally.own), limit, "count");
    report.built_in = classList(mostFirst(tally.builtIn), limit, "count");
  }
  if (detached) {
    const { trees, elements, kinds, whole } = detached;
    report.detached = {
      trees,
      elements,
      ...(whole ? {} : { at_least: true }),
      largest: [...kinds]
        .sort((one, other) => other.elements - one.elements)
        .slice(0, limit),
    };
  }
  if (!before) {
    return report;
  }
  const more = (name) => metrics[name] - before.metrics[name];
  const since = {
    seconds: Math.round((now.at - before.at) / 1000),
    heap_mb: inMegabytes(more("JSHeapUsedSize")),
    nodes: more("Nodes"),
    listeners: more("JSEventListeners"),
    documents: more("Documents"),
  };
  // Of a count that was not finished, what is missing from it is not known to be new.
  if (tally && before.tally && tally.whole && before.tally.whole) {
    since.objects = tally.size - before.tally.size;
    since.classes = classList(
      grown(tally.own, before.tally.own),
      limit,
      "more",
    );
    since.built_in = classList(
      grown(tally.builtIn, before.tally.builtIn),
      limit,
      "more",
    );
  }
  if (detached && before.detached && detached.whole && before.detached.whole) {
    since.detached = grown(
      byName(detached.kinds, "elements"),
      byName(before.detached.kinds, "elements"),
    )
      .slice(0, limit)
      .map(([element, count]) => ({ element, more_elements: count }));
  }
  report.since_last_look = since;
  return report;
}
