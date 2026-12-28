// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
// Where on a large page the words of a search can be, so that Chrome has to be asked about those
// places alone.
//
// Chrome says what an element is called, and hands over a page's names all at once or one by one. All
// at once takes over a second on a page of ten thousand elements, most of it spent on names nobody
// asked for. So a search first looks through the page itself for its words. That look is a sieve, not
// an answer: it keeps every element whose name could hold the words, by any of the ways an element
// comes by its name, and the names themselves are then Chrome's. Where it cannot be sure to have kept
// them all it says why, and the whole page is read as before.

import {
  ALWAYS_DRAWN,
  MIN_INLINE_FRAME_PX,
  POINTER_HANDLER_ATTRS,
  PRESENCE_IDS,
  SNAPSHOT_STYLES,
} from "./constants.js";

export const NAME_SCAN_LIMITS = {
  // From this many elements on it is worth asking: a page of 185 is searched in half the time a reading
  // of it takes, one of 1,200 in a sixth, and asking in vain costs 5 ms.
  minElements: 150,
  // How many places may hold the words before reading the whole page is the shorter way.
  places: 40,
  // How many elements may have a name that only Chrome can tell.
  untold: 40,
  // A part of the page of up to this many nodes is described whole, with the place it holds.
  nearby: 40,
  // And how many nodes may be described in all.
  nodes: 600,
  // What it says of words in a part that is not drawn before it is scrolled near (see uncover.js).
  later: "a part that is not drawn yet",
  minFrame: MIN_INLINE_FRAME_PX,
  alwaysDrawn: ALWAYS_DRAWN,
  styles: SNAPSHOT_STYLES,
  handlers: [...POINTER_HANDLER_ATTRS],
  ours: PRESENCE_IDS,
};

// Runs in the page, in a world of ours. @p phrases are the searches: { words, name, unless }, where a
// name must hold every one of `words`. Where too many do, the elements called `name` and no more are
// enough for a search that says so, unless something on the page says `unless`; `exactly` lists the
// searches this was done for. Returns { facts, nodes }: `facts` as JSON, and the nodes it describes, whose
// ids Chrome adds on the way out. `facts` is one of
//   { small, elements }          the page is not a large one
//   { why, elements }            it cannot vouch for having found every place
//   { found, counted, ... }      `found` describes the nodes, in document order, parents first
// With @p within, the second question about the same page: [position in `found`, characters] for the
// nodes of which more is wanted, from their beginning to where they have said that much.
export function nameScanFn(phrases, limits, within) {
  const HELD = "__chrome_control_mcp_scan__";
  const HOLD_MS = 10000;
  const TEXT = 3;
  const HTML = "http://www.w3.org/1999/xhtml";
  const SVG = "http://www.w3.org/2000/svg";
  const elements = document.getElementsByTagName("*").length;
  const answer = (facts, nodes) => ({
    facts: JSON.stringify({ elements, ...facts }),
    nodes: nodes || [],
  });
  const giveUp = (why) => {
    throw new Error(why);
  };

  // The letters and digits of @p text, and no difference of case. What is left out is left out of
  // what is looked for as well, so whatever holds the one holds the other.
  const fold = (text, notLatin, notWritten) => {
    // eslint-disable-next-line no-control-regex
    if (/^[\x00-\x7f]*$/.test(text)) {
      return text.toLowerCase().replace(notLatin, "");
    }
    return text
      .toLowerCase()
      .toUpperCase()
      .toLowerCase()
      .replace(/ς/g, "σ")
      .replace(notWritten, "");
  };
  const key = (text) => fold(String(text), /[^a-z0-9]+/g, /[^\p{L}\p{N}]+/gu);

  // The keys of many texts, found in one go: a long text takes little longer than a short one.
  const keys = (texts) => {
    const MARK = "\u0001";
    const all = texts.map((text) =>
      text.includes(MARK) ? text.replaceAll(MARK, " ") : text,
    );
    return fold(
      all.join(MARK),
      // eslint-disable-next-line no-control-regex
      /[^a-z0-9\u0001]+/g,
      // eslint-disable-next-line no-control-regex
      /[^\p{L}\p{N}\u0001]+/gu,
    ).split(MARK);
  };

  // The first place in the ascending @p list that is not below @p value.
  const firstFrom = (list, value) => {
    let low = 0;
    let high = list.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (list[middle] < value) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    return low;
  };

  // -- what is told of the nodes that matter --------------------------------------------------

  const TOLD = new Set([
    ...limits.handlers,
    "placeholder",
    "href",
    "aria-label",
    "title",
    "name",
    "id",
    "src",
    "type",
    "accept",
    "multiple",
  ]);

  // Where a node is, as a snapshot of Chrome's has it: null for one that is not laid out, and nothing
  // wide and high for one that is and has nothing to show. @p holder is the element it is shown in,
  // itself for an element.
  const boxOf = (node, holder) => {
    if (node === document) {
      return [0, 0, innerWidth, innerHeight];
    }
    // Asked first: what a closed <details> holds is given a place by being asked for it.
    if (!holder.checkVisibility()) {
      return null;
    }
    let measured = node;
    if (node.nodeType === TEXT) {
      measured = document.createRange();
      measured.selectNodeContents(node);
    }
    if (measured.getClientRects().length === 0) {
      if (node.nodeType === TEXT && !/\S/.test(node.data)) {
        return null;
      }
      const empty =
        node.nodeType === TEXT ||
        (node.namespaceURI === SVG && !/^(?:title|desc)$/.test(node.localName));
      return empty ? [0, 0, 0, 0] : null;
    }
    const box = measured.getBoundingClientRect();
    return [box.x + scrollX, box.y + scrollY, box.width, box.height];
  };

  // Whether Chrome counts the element as answering a click for what it is, whatever listens on it;
  // or the control of a label, which answers when that does.
  const answersClicks = (node) => {
    if (node.isContentEditable) {
      return true;
    }
    if (node.localName !== "label" || node.namespaceURI !== HTML) {
      return false;
    }
    const { control } = node;
    if (!control || control.matches(":disabled")) {
      return false;
    }
    return control.localName === "input" ? true : control;
  };

  const describe = (scan) => {
    const { nodes, parents, ends, want, outside, apart, held } = scan;
    const laidOutIn = (from) => {
      let at = from;
      while (at > 0 && getComputedStyle(nodes[at]).display === "contents") {
        at = parents[at];
      }
      return at;
    };
    if (want.size > limits.nodes) {
      giveUp("too many nodes");
    }
    const order = [...want].sort((a, b) => a - b);
    scan.order = order;
    if (order.some(scan.later)) {
      giveUp(limits.later);
    }
    const told = order.map((at) => nodes[at]);
    // How many of the nodes from each on are described without one left out.
    const runs = order.map(() => 1);
    for (let i = order.length - 2; i >= 0; i -= 1) {
      runs[i] += order[i + 1] === order[i] + 1 ? runs[i + 1] : 0;
    }
    const found = order.map((at, position) => {
      const node = nodes[at];
      const element = node.nodeType === 1;
      // A text looks as what it is shown in does, and is laid out in the nearest box around it.
      const styled = element ? node : nodes[parents[at]];
      const holder = element ? node : nodes[laidOutIn(parents[at])];
      const size = ends[at] - at;
      const fact = {
        p: parents[at] < 0 ? -1 : firstFrom(order, parents[at]),
        t: node.nodeType,
        n: node.nodeName,
        k: size,
        // How much of what is in it is described as well: from its beginning on, and whether all.
        r: Math.min(runs[position], size),
        f: runs[position] >= size,
        b: boxOf(node, holder),
      };
      if (held.has(at)) {
        fact.h = true; // a page of its own, with words, that is not described
      }
      if (fact.b && styled) {
        const style = getComputedStyle(styled);
        fact.s = limits.styles.map((name) => style.getPropertyValue(name));
      }
      if (element) {
        fact.a = node
          .getAttributeNames()
          .filter((name) => TOLD.has(name.toLowerCase()))
          .flatMap((name) => [name, node.getAttribute(name)]);
      }
      const clicks = styled ? answersClicks(styled) : false;
      if (clicks === true && (element || styled.isContentEditable)) {
        fact.c = true;
      } else if (element && clicks) {
        fact.l = told.push(clicks) - 1;
      }
      return fact;
    });
    for (const element of outside) {
      const names = element.getAttributeNames();
      told.push(element);
      found.push({
        at: told.length - 1,
        p: -1,
        t: 1,
        n: element.nodeName,
        k: 1,
        f: true,
        b: null,
        a: names.flatMap((name) => [name, element.getAttribute(name)]),
      });
    }
    return answer(
      { found, apart: apart.map((at) => firstFrom(order, at)), ...scan.more },
      told,
    );
  };

  if (within) {
    const scan = globalThis[HELD];
    if (!scan) {
      return answer({ why: "the page went on" });
    }
    for (const [position, characters] of within) {
      const from = scan.order[position];
      let said = 0;
      for (let at = from; at < scan.ends[from] && said < characters; at += 1) {
        scan.want.add(at);
        const node = scan.nodes[at];
        said += node.nodeType === TEXT ? node.data.trim().length : 0;
      }
    }
    try {
      return describe(scan);
    } catch (error) {
      return answer({ why: error.message });
    }
  }
  if (elements < limits.minElements) {
    return answer({ small: true });
  }

  // -- the look -------------------------------------------------------------------------------

  const wanted = phrases.map((phrase) => [...new Set(phrase.words.map(key))]);
  const called = phrases.map(({ name, unless }) => ({
    name: key(name || ""),
    unless: key(unless || ""),
  }));
  const words = [
    ...new Set([
      ...wanted.flat(),
      ...called.map(({ unless }) => unless).filter((said) => said !== ""),
    ]),
  ];
  if (words.length === 0 || wanted.some((each) => each.includes(""))) {
    return answer({ why: "no words" });
  }
  // The nodes of the page as it is shown, in order: what a slot holds stands in the slot. Of each,
  // its parent and where what is in it ends.
  const nodes = [document];
  const parents = [-1];
  const ends = [0];
  let indexes = null;
  const indexOf = (element) => {
    if (!indexes) {
      indexes = new Map();
      for (const [at, node] of nodes.entries()) {
        indexes.set(node, at);
      }
    }
    return indexes.get(element);
  };
  // What the attributes and values of the nodes say, each as [text, node].
  const heard = [];
  const hear = (text, at) => {
    const said = key(text);
    if (said) {
      heard.push([said, at]);
    }
  };
  // A word can be written across several elements. So the text is looked through in one piece: as it
  // is written, and as it is read out, where a label takes the place of what it labels, and that is a
  // piece of its own.
  const texts = [];
  const stream = () => ({ parts: [], owners: [], made: [] });
  const written = stream();
  const spoken = [stream()];
  const add = (into, text, at, made) => {
    into.parts.push(text);
    into.owners.push(at);
    into.made.push(made);
  };

  // Text from a style sheet has no node to ask Chrome about.
  const NO_PSEUDO = new Set([
    ...["br", "wbr", "img", "option", "iframe", "video", "audio", "canvas"],
    ...["textarea", "progress", "meter"],
  ]);
  const numbered = words.some(
    (word) => /\p{N}/u.test(word) || /^(?:[ivxlcdm]+|.)$/u.test(word),
  );
  const quotedText = (content) =>
    [...content.matchAll(/"((?:[^"\\]|\\.)*)"/gs)]
      .map(([, text]) =>
        text.replace(/\\(?:([0-9a-f]{1,6})\s?|(.))/gis, (_all, code, plain) =>
          code ? String.fromCodePoint(parseInt(code, 16) || 0xfffd) : plain,
        ),
      )
      .join("");
  const generated = (element, which) => {
    const { content } = getComputedStyle(element, which);
    if (content === "none" || content === "normal" || content === '""') {
      return "";
    }
    if (numbered && /\bcounters?\(/.test(content)) {
      giveUp("counters");
    }
    const taken = [...content.matchAll(/\battr\(\s*([\w-]+)/g)].map(
      ([, name]) => element.getAttribute(name) || "",
    );
    return quotedText(content.replace(IMAGES, "")) + taken.join("");
  };

  // The elements that can have such text, or null where only asking each of them tells. Most of what
  // style sheets put before and after elements is icons and empty boxes, and asking an element of
  // them takes as long as all the rest that is asked of it.
  const IMAGES = /\burl\("(?:[^"\\]|\\.)*"\)/gs;
  const NO_WORDS =
    /^(?:none|normal|initial|unset|revert|revert-layer|(?:no-)?(?:open|close)-quote|[\s/])*$/;
  const adorned = (trees) => {
    const found = new Set();
    let read = 0;
    const wordless = (content) => {
      const told = content.replace(IMAGES, "");
      return (
        NO_WORDS.test(told.replace(/"(?:[^"\\]|\\.)*"/gs, "")) &&
        key(quotedText(told)) === ""
      );
    };
    // The elements @p selector puts something before or after, or in the place of a list's markers.
    // False where that cannot be told so.
    const pick = (selector, tree) => {
      const plain = selector.replace(
        /::?(?:before|after|marker)\b/gi,
        ":not(_)",
      );
      if (tree !== document || /::|:host/.test(plain)) {
        return false;
      }
      for (const element of tree.querySelectorAll(plain)) {
        found.add(element);
      }
      return true;
    };
    // Whether all of @p rules could be followed. @p around is the selector they stand in.
    const follow = (rules, tree, around) => {
      read += rules.length;
      if (read > 5 * elements) {
        return false; // by now asking every element is the shorter way
      }
      for (let i = 0; i < rules.length; i += 1) {
        const rule = rules[i];
        let selector = rule.selectorText;
        if (selector && around) {
          if (/["']/.test(selector)) {
            return false;
          }
          selector = selector.replaceAll("&", `:is(${around})`);
        }
        // A rule without a selector is a part of a moving picture, or adds to the rule it stands in.
        const puts =
          selector === undefined ||
          /:(?:before|after|marker)\b/i.test(selector);
        const content = (puts && rule.style && rule.style.content) || "";
        if (!wordless(content) && !(selector && pick(selector, tree))) {
          return false;
        }
        const inner = rule.styleSheet
          ? rule.styleSheet.cssRules
          : rule.cssRules;
        if (inner && inner.length > 0) {
          if (
            rule instanceof CSSScopeRule ||
            !follow(inner, tree, selector || around)
          ) {
            return false;
          }
        }
      }
      return true;
    };
    try {
      const all = trees.every((tree) =>
        [...tree.styleSheets, ...tree.adoptedStyleSheets].every((sheet) =>
          follow(sheet.cssRules, tree, ""),
        ),
      );
      return all ? found : null;
    } catch {
      return null; // a style sheet from elsewhere, which cannot be read
    }
  };

  const references = [];
  const untold = [];
  const frames = [];
  const tell = (at) => {
    untold.push(at);
    if (untold.length > limits.untold) {
      giveUp("names only Chrome can tell");
    }
  };
  let spriteElsewhere = false;
  // The items of numbered lists, and the elements a word was found in that Chrome alone writes there:
  // a number, or text from a style sheet.
  const numberedItems = [];
  let highestStart = 0;
  const drawn = new Set();

  // Whether Chrome has a word of its own for the element, or takes one the page does not show.
  const onlyChromeTells = (element) => {
    const { localName: tag, type } = element;
    if (element.namespaceURI !== HTML) {
      return false;
    }
    if (tag === "input") {
      return (
        type === "file" ||
        type === "image" ||
        ((type === "submit" || type === "reset") && !element.value)
      );
    }
    if (tag === "details") {
      return ![...element.children].some((e) => e.localName === "summary");
    }
    return (
      tag === "video" ||
      tag === "audio" ||
      (tag.includes("-") && element.matches(":defined"))
    );
  };

  // What an element is called by for being what it is.
  const LOCAL = {
    input: (element, at) => {
      const { type } = element;
      if (/^(?:date|datetime-local|month|week|time)$/.test(type)) {
        giveUp("a date field");
      }
      if (type !== "password") {
        hear(element.value, at);
      }
    },
    textarea: (element, at) => hear(element.value, at),
    progress: (element, at) => hear(element.value, at),
    meter: (element, at) => hear(element.value, at),
    video: (element) => element.controls && giveUp("a player"),
    audio: (element) => element.controls && giveUp("a player"),
    object: () => giveUp("a plug-in"),
    embed: () => giveUp("a plug-in"),
    fencedframe: () => giveUp("a fenced frame"),
    iframe: (_element, at) => frames.push(at),
    frame: (_element, at) => frames.push(at),
    ol: (element) => {
      highestStart = Math.max(highestStart, element.start);
    },
    li: (element) => {
      highestStart = Math.max(highestStart, element.value);
    },
  };
  // The part of the page a <use> draws, or null when it is in another file.
  const drawnBy = (element) => {
    const href =
      element.getAttribute("href") || element.getAttribute("xlink:href") || "";
    if (href.startsWith("#")) {
      return element.getRootNode().getElementById(href.slice(1));
    }
    spriteElsewhere ||= href !== "";
    return null;
  };
  // The elements an attribute names, however it was set.
  const named = (element, attribute, property) => {
    const set = element[property];
    if (set) {
      return [...set];
    }
    const root = element.getRootNode();
    return element
      .getAttribute(attribute)
      .split(/\s+/)
      .map((id) => id && root.getElementById(id));
  };
  // The attributes an element, or one around it, can be called by.
  const SAID = new Set([
    ...["aria-label", "alt", "title", "placeholder", "aria-placeholder"],
    ...["label", "summary", "aria-valuetext", "aria-valuenow", "xlink:title"],
  ]);

  const SAYING = [
    ...[...SAID].filter((name) => !name.includes(":")),
    ...["*|title", "aria-labelledby", "aria-owns", "aria-hidden"],
  ].map((name) => `[${name}]`);
  const saying = new Set();
  let dressed = null;
  const isDressed = (node) => dressed === null || dressed.has(node);
  const ours = limits.ours.map((id) => document.getElementById(id));

  // What stands before an item of a list in the way of words, or null when it is numbered.
  const markerOf = (node, kind) => {
    if (isDressed(node)) {
      if (getComputedStyle(node, "::marker").content !== "normal") {
        return generated(node, "::marker");
      }
    }
    if (/^(?:none|disc|circle|square|disclosure-\w+)$/.test(kind)) {
      return "";
    }
    return kind.startsWith('"') ? quotedText(kind) : null;
  };
  // Whether a <details> shows its summary and no more: for most, whether it is closed.
  const isFolded = (details) => {
    const { contentVisibility } = getComputedStyle(
      details,
      "::details-content",
    );
    if (contentVisibility === "auto") {
      giveUp("a fold that is drawn when it is near");
    }
    return contentVisibility ? contentVisibility === "hidden" : !details.open;
  };

  const visit = (node, parent, visible, aloud) => {
    const type = node.nodeType;
    if (type === TEXT) {
      const at = nodes.push(node) - 1;
      parents.push(parent);
      ends.push(at + 1);
      if (visible) {
        const text = texts.push(node.data) - 1;
        add(written, text, at, false);
        if (aloud) {
          add(aloud, text, at, false);
        }
      }
      return;
    }
    if (type !== 1 || ours.includes(node)) {
      return;
    }
    const tag = node.localName;
    const space = node.namespaceURI;
    if (tag === "script" || tag === "style") {
      return;
    }
    if (tag === "area" && space === HTML) {
      giveUp("an image map"); // whose links Chrome has in the picture, and which have no box
    }
    const style = getComputedStyle(node);
    const { display } = style;
    const names = space === SVG && (tag === "title" || tag === "desc");
    if (display === "none" && !names) {
      return;
    }
    const at = nodes.push(node) - 1;
    parents.push(parent);
    ends.push(0);
    const seen = names ? visible : style.visibility === "visible";
    let readOut = aloud;
    let label = "";
    for (const name of saying.has(node) ? node.getAttributeNames() : []) {
      if (SAID.has(name)) {
        const value = node.getAttribute(name);
        hear(value, at);
        if (name === "aria-label" || (name === "alt" && !label)) {
          label = value;
        }
      } else if (name === "aria-labelledby") {
        references.push([at, named(node, name, "ariaLabelledByElements")]);
      } else if (name === "aria-owns") {
        references.push([at, named(node, name, "ariaOwnsElements")]);
      } else if (name === "aria-hidden") {
        readOut = node.getAttribute(name) === "true" ? null : readOut;
      }
    }
    if (space === HTML) {
      if (Object.hasOwn(LOCAL, tag)) {
        LOCAL[tag](node, at);
      }
      if (onlyChromeTells(node)) {
        tell(at);
      }
    } else if (space === SVG && tag === "use") {
      references.push([at, [drawnBy(node)]]);
    }
    if (display.includes("list-item")) {
      const marker = markerOf(node, style.listStyleType);
      if (marker === null) {
        numberedItems.push([at, style.listStyleType]);
      } else if (key(marker) !== "") {
        const said = key(marker);
        if (words.some((word) => word !== said && word.includes(said))) {
          giveUp("a list marker"); // which may go on in the text after it
        }
        hear(said, at);
        drawn.add(at);
      }
    }
    const styled =
      space === HTML && seen && isDressed(node) && !NO_PSEUDO.has(tag);
    const put = (which) => {
      const said = generated(node, which);
      if (said) {
        const text = texts.push(said) - 1;
        add(written, text, at, true);
        if (inside) {
          add(inside, text, at, true);
        }
      }
    };
    let inside = readOut;
    if (readOut && key(label) !== "") {
      add(readOut, texts.push(label) - 1, at, false);
      inside = stream();
      spoken.push(inside);
    }
    if (styled) {
      put("::before");
    }
    const given = tag === "slot" ? node.assignedNodes() : [];
    if (given.length > 0) {
      for (const child of given) {
        visit(child, at, seen, inside);
      }
    } else if (tag === "details" && space === HTML && isFolded(node)) {
      // What it holds is not there for Chrome, but for its summary.
      const summary = [...node.children].find((e) => e.localName === "summary");
      if (summary) {
        visit(summary, at, seen, inside);
      }
    } else {
      let child = (node.shadowRoot || node).firstChild;
      while (child) {
        visit(child, at, seen, inside);
        child = child.nextSibling;
      }
    }
    if (styled) {
      put("::after");
    }
    ends[at] = nodes.length;
  };

  // Every document fragment of the page and of the frames whose pages can be read from here, and how
  // many elements they hold. Chrome counts them too, those in closed shadow trees with them, and with
  // them every text and comment that has the "<" it is asked for.
  const COUNTED_TEXTS =
    NodeFilter.SHOW_TEXT |
    NodeFilter.SHOW_CDATA_SECTION |
    NodeFilter.SHOW_COMMENT;
  const roots = [];
  let counted = 0;
  const count = (root, ofThePage) => {
    const all = root.querySelectorAll("*");
    counted += all.length;
    const walker = document.createTreeWalker(root, COUNTED_TEXTS);
    while (walker.nextNode()) {
      counted += walker.currentNode.data.includes("<") ? 1 : 0;
    }
    if (ofThePage) {
      roots.push(root);
    }
    for (const element of all) {
      if (element.shadowRoot) {
        count(element.shadowRoot, ofThePage);
      }
      if (element.localName === "iframe" || element.localName === "frame") {
        const inner = element.contentDocument;
        if (inner) {
          count(inner, false);
        }
      }
    }
  };

  // All that @p start can lend its words from, for the elements that are called by it: { said, tells },
  // where `tells` is the elements in it that Chrome alone can tell the names of.
  //
  // Its text is taken five times over, for whether Chrome passes over a part depends on who asks: once
  // all of it, and with labels in the place of what they label, once each with and without what
  // aria-hidden and what is not shown. Texts that are not as @p fits says are left out.
  const ANY = () => true;
  const ALL = 0;
  const WAYS = [ALL, 1, 2, 3, 4];
  const passesHidden = (way) => way < 3;
  const passesUnseen = (way) => way % 2 === 1;
  const lent = new Map();
  const lends = (start, fits = ANY) => {
    if (!start) {
      return { said: [], tells: [] };
    }
    if (!lent.has(fits)) {
      lent.set(fits, new Map());
    }
    const known = lent.get(fits);
    if (known.has(start)) {
      return known.get(start);
    }
    const said = [];
    const tells = [];
    const taken = WAYS.map(() => "");
    const putAny = (text, ways) => {
      for (const way of ways) {
        taken[way] += text;
      }
    };
    const put = (text, ways) => {
      if (fits === ANY || fits(key(text))) {
        putAny(text, ways);
      }
    };
    const say = (text) => {
      const told = key(text);
      if (fits(told)) {
        said.push(told);
      }
    };
    // What it takes in from elsewhere in the page, once.
    const followed = new Set([start, null, undefined]);
    const follow = (others, deep) => {
      for (const other of others) {
        if (!followed.has(other)) {
          followed.add(other);
          gather(other, deep, WAYS);
        }
      }
    };
    const gatherAll = (list, deep, ways) => {
      for (const node of list) {
        if (node.nodeType === TEXT) {
          put(node.data, ways);
        } else if (node.nodeType === 1) {
          gather(node, deep, ways);
        }
      }
    };
    const gather = (element, deep, around) => {
      let label = "";
      for (const name of element.getAttributeNames()) {
        if (SAID.has(name)) {
          const value = element.getAttribute(name);
          say(value);
          label = name === "aria-label" || name === "alt" ? value : label;
        } else if (name === "aria-labelledby" && deep) {
          follow(named(element, name, "ariaLabelledByElements"), false);
        } else if (name === "aria-owns") {
          follow(named(element, name, "ariaOwnsElements"), deep);
        }
      }
      if (element.localName === "use") {
        follow([drawnBy(element)], deep);
      }
      if (onlyChromeTells(element)) {
        tells.push(element);
      }
      if (
        (element.localName === "input" && element.type !== "password") ||
        element.localName === "textarea"
      ) {
        say(element.value);
        put(element.value, around);
      }
      const { display, visibility } = getComputedStyle(element);
      const silent = element.getAttribute("aria-hidden") === "true";
      const ways = around.filter(
        (way) =>
          way === ALL ||
          ((!silent || passesHidden(way)) &&
            (display !== "none" || passesUnseen(way))),
      );
      const labelled = key(label) !== "";
      const inner = labelled ? [ALL] : ways;
      if (labelled) {
        put(
          label,
          ways.filter((way) => way !== ALL),
        );
      }
      const seen = inner.filter(
        (way) => way === ALL || visibility === "visible" || passesUnseen(way),
      );
      putAny(generated(element, "::before"), seen);
      for (const held of [element.shadowRoot, element]) {
        for (const node of held ? held.childNodes : []) {
          gatherAll([node], deep, node.nodeType === TEXT ? seen : inner);
        }
      }
      putAny(generated(element, "::after"), seen);
    };
    gatherAll(start.nodeType === 1 ? [start] : start.childNodes, true, WAYS);
    const all = { said: [...said, ...taken.map(key)], tells };
    known.set(start, all);
    return all;
  };

  // Adds to @p holders where the words are in the text of a stream. One that is not as @p fits says
  // stands between those beside it, and holds none.
  const lookThrough = (holders, taken, said, fits) => {
    const BETWEEN = "\u0001";
    const starts = [];
    const owners = [];
    const made = [];
    const parts = [];
    let size = 0;
    taken.parts.forEach((part, i) => {
      if (said[part]) {
        const counts = taken.made[i] || fits(said[part]);
        starts.push(size);
        owners.push(taken.owners[i]);
        made.push(taken.made[i]);
        size += parts[parts.push(counts ? said[part] : BETWEEN) - 1].length;
      }
    });
    const text = parts.join("");
    for (const [word, found] of holders) {
      for (
        let from = text.indexOf(word);
        from >= 0;
        from = text.indexOf(word, from + 1)
      ) {
        const first = firstFrom(starts, from + 1) - 1;
        const last = firstFrom(starts, from + word.length) - 1;
        // The smallest thing that holds all of it.
        let at = owners[first];
        while (ends[at] <= owners[last]) {
          at = parents[at];
        }
        for (let part = first; part <= last; part += 1) {
          if (made[part]) {
            drawn.add(at);
          }
        }
        found.push(at);
      }
    }
  };

  // Whether Chrome draws what @p element holds. If not it has no names for it: never for what
  // content-visibility hides, and not yet for what it puts off until that is scrolled near.
  const DRAWN = 1;
  const HIDDEN = 2;
  const LATER = 3;
  const shows = new Map([[document, DRAWN]]);
  const drawnIn = (element) => {
    const { contentVisibility, display } = getComputedStyle(element);
    if (
      contentVisibility === "visible" ||
      limits.alwaysDrawn.includes(display) ||
      !element.checkVisibility()
    ) {
      return DRAWN;
    }
    const { shadowRoot, children } = element;
    for (const held of [
      ...(shadowRoot || element).querySelectorAll("*"),
      ...(shadowRoot ? children : []),
    ]) {
      if (held.checkVisibility()) {
        return held.checkVisibility({ contentVisibilityAuto: true })
          ? DRAWN
          : LATER;
      }
    }
    return contentVisibility === "hidden" ? HIDDEN : LATER;
  };
  const contentOf = (element) => {
    if (!shows.has(element)) {
      shows.set(element, drawnIn(element));
    }
    return shows.get(element);
  };
  // The same of the node at @p at, for what it is in.
  const states = new Map([[0, DRAWN]]);
  const stateOf = (at) => {
    const chain = [];
    let up = at;
    while (!states.has(up)) {
      chain.push(up);
      up = parents[up];
    }
    let state = states.get(up);
    for (const each of chain.reverse()) {
      state = state === DRAWN ? contentOf(nodes[parents[each]]) : state;
      states.set(each, state);
    }
    return state;
  };
  // By whom the elements are called that are called by others.
  const lenders = new Map();
  const later = (at) =>
    stateOf(at) === LATER ||
    (lenders.get(at) || []).some((lender) =>
      [lender, ...lender.querySelectorAll("*")].some(
        (element) =>
          contentOf(element) === LATER ||
          (element.checkVisibility() &&
            !element.checkVisibility({ contentVisibilityAuto: true })),
      ),
    );

  // The nodes that hold each of @p sought themselves, in order. @p fits says which texts count: a name
  // that is a certain one and no more has no text in it that is not in that.
  let keyed = null;
  const holdersOf = (sought, fits) => {
    const holders = new Map(sought.map((word) => [word, []]));
    for (const [said, at] of heard) {
      if (fits(said)) {
        for (const [word, list] of holders) {
          if (said.includes(word)) {
            list.push(at);
          }
        }
      }
    }
    // Which number an item has is not told to the page. So it may be any that the list goes up to.
    const highest = numberedItems.length + highestStart;
    for (const [word, list] of holders) {
      const numbers = {
        decimal: /^\d+$/.test(word) && Number(word) <= highest,
        roman: /^[ivxlcdm]+$/.test(word),
        letters: /^[a-z]{1,3}$/.test(word),
        others: word.length <= 6,
      };
      for (const [at, style] of numberedItems) {
        const kind =
          (/^decimal/.test(style) && "decimal") ||
          (/^(?:lower|upper)-roman$/.test(style) && "roman") ||
          (/^(?:lower|upper)-(?:alpha|latin)$/.test(style) && "letters") ||
          "others";
        if (numbers[kind]) {
          list.push(at);
          drawn.add(at);
        }
      }
    }
    for (const [at, others] of references) {
      for (const lender of others) {
        const { said } = lends(lender, fits);
        for (const [word, list] of holders) {
          if (said.some((text) => text.includes(word))) {
            list.push(at);
            lenders.set(at, [...(lenders.get(at) || []), lender]);
          }
        }
      }
    }
    keyed ||= keys(texts);
    lookThrough(holders, written, keyed, fits);
    for (const piece of spoken) {
      lookThrough(holders, piece, keyed, fits);
    }
    for (const list of holders.values()) {
      list.sort((a, b) => a - b);
    }
    return holders;
  };

  // The smallest nodes that hold every word of a search, themselves or in what they hold, given the
  // holders of each. Any element whose name has the words is one of these, or around one. Null when
  // there are too many.
  const placesOf = (lists) => {
    const rarest = lists.reduce((a, b) => (b.length < a.length ? b : a));
    const smallest = new Set();
    if (rarest.length === 0) {
      return smallest;
    }
    if (lists.some((list) => list.length === 0)) {
      return smallest;
    }
    const holdsAll = (at) =>
      lists.every((list) => {
        const next = firstFrom(list, at);
        return next < list.length && list[next] < ends[at];
      });
    for (const start of rarest) {
      let at = start;
      while (!holdsAll(at)) {
        at = parents[at];
      }
      smallest.add(at);
      if (smallest.size > 4 * limits.places) {
        return null;
      }
    }
    const sorted = [...smallest].sort((a, b) => a - b);
    sorted.forEach((at, i) => {
      if (i + 1 < sorted.length && sorted[i + 1] < ends[at]) {
        smallest.delete(at);
      }
    });
    if (smallest.size > limits.places) {
      return null;
    }
    // What is hidden holds nothing. That is seldom, so it is asked of these alone, and all are looked
    // for again where one is only there for that.
    for (const at of smallest) {
      for (const list of lists) {
        const here = list.slice(firstFrom(list, at), firstFrom(list, ends[at]));
        if (here.some(later)) {
          giveUp(limits.later);
        }
        if (here.every((holder) => stateOf(holder) === HIDDEN)) {
          return placesOf(
            lists.map((all) =>
              all.filter((holder) => stateOf(holder) !== HIDDEN),
            ),
          );
        }
      }
    }
    return smallest;
  };

  try {
    count(document, true);
    hear(document.title, 0);
    dressed = adorned(roots);
    for (const root of roots) {
      for (const element of root.querySelectorAll(SAYING.join())) {
        saying.add(element);
      }
    }
    visit(document.documentElement, 0, true, spoken[0]);
    ends[0] = nodes.length;
    for (const root of roots) {
      for (const label of root.querySelectorAll("label")) {
        const at = label.control ? indexOf(label.control) : undefined;
        if (at !== undefined) {
          references.push([at, [label]]);
        }
      }
    }
    for (const [at, others] of references) {
      for (const lender of others) {
        if (lends(lender).tells.some((element) => element !== nodes[at])) {
          tell(at);
        }
      }
    }
    const holders = holdersOf(words, ANY);
    const exactly = [];
    const lookFor = (each, i) => {
      const found = placesOf(each.map((word) => holders.get(word)));
      if (found) {
        return found;
      }
      const { name, unless } = called[i];
      const alone =
        name !== "" && (unless === "" || holders.get(unless).length === 0);
      const those =
        alone &&
        placesOf([...holdersOf(each, (said) => name.includes(said)).values()]);
      if (!those || those.size === 0) {
        giveUp("too many places");
      }
      exactly.push(i);
      return those;
    };

    const want = new Set();
    const withHolders = (from) => {
      for (let at = from; at >= 0 && !want.has(at); at = parents[at]) {
        want.add(at);
      }
    };
    let places = 0;
    for (const found of wanted.map(lookFor)) {
      for (const place of found) {
        places += 1;
        withHolders(place);
        let top = place;
        if (ends[top] - top > limits.nearby) {
          if (drawn.has(place)) {
            giveUp("text from a style sheet"); // Chrome tells of it with all that is beside it
          }
          continue;
        }
        while (
          parents[top] >= 0 &&
          ends[parents[top]] - parents[top] <= limits.nearby
        ) {
          top = parents[top];
        }
        for (let at = top; at < ends[top]; at += 1) {
          want.add(at);
        }
      }
    }
    untold.filter((at) => stateOf(at) !== HIDDEN).forEach(withHolders);

    // A frame's page is a page of its own. One that has the words is for the whole reading; the ones
    // that cannot be looked into from here are counted against those Chrome has sessions for.
    const holdsPhrase = (said) =>
      wanted.some((each) =>
        each.every((word) => said.some((text) => text.includes(word))),
      );
    const apart = [];
    const held = new Set();
    for (const at of frames) {
      if (stateOf(at) === HIDDEN) {
        continue;
      }
      const box = nodes[at].getBoundingClientRect();
      if (box.width < limits.minFrame || box.height < limits.minFrame) {
        continue;
      }
      const inner = nodes[at].contentDocument;
      if (!inner) {
        apart.push(at);
      } else if (holdsPhrase(lends(inner).said) || lends(inner).tells.length) {
        giveUp("a frame has the words");
      } else if (lends(inner).said.some((text) => text !== "")) {
        for (let up = at; up >= 0; up = parents[up]) {
          held.add(up);
        }
      }
      withHolders(at);
    }

    // Players, frames and file fields are listed even where they are not shown, by what their
    // attributes call them.
    const outside = [];
    for (const root of roots) {
      for (const element of root.querySelectorAll(
        "input[type=file i],audio,video,iframe,frame",
      )) {
        const names = [
          element.localName,
          "file input",
          ...["aria-label", "title", "name", "id", "src"].map(
            (name) => element.getAttribute(name) || "",
          ),
        ].map(key);
        if (holdsPhrase(names)) {
          const at = indexOf(element);
          if (at === undefined) {
            outside.push(element);
          } else {
            withHolders(at);
          }
        }
      }
    }
    if (outside.length > limits.places) {
      giveUp("too many places");
    }

    const scan = {
      nodes,
      parents,
      ends,
      want,
      outside,
      apart,
      held,
      later,
      more: { counted, places, spriteElsewhere, exactly },
    };
    const result = describe(scan);
    globalThis[HELD] = scan;
    setTimeout(() => {
      if (globalThis[HELD] === scan) {
        delete globalThis[HELD];
      }
    }, HOLD_MS);
    return result;
  } catch (error) {
    return answer({ why: String((error && error.message) || error) });
  }
}

export const NAME_SCAN_SOURCE = nameScanFn.toString();

// A capture of the nodes a scan described, in the form Chrome gives a whole page's in: @p found from the
// scan, and the backend node id of each.
export function sparseSnapshot(found, ids) {
  const strings = [];
  const known = new Map();
  const at = (value) => {
    const text = String(value ?? "");
    if (!known.has(text)) {
      known.set(text, strings.push(text) - 1);
    }
    return known.get(text);
  };
  const nodes = {
    parentIndex: [],
    nodeType: [],
    nodeName: [],
    backendNodeId: [],
    attributes: [],
    isClickable: { index: [] },
  };
  const layout = { nodeIndex: [], bounds: [], styles: [] };
  found.forEach((fact, i) => {
    nodes.parentIndex.push(fact.p);
    nodes.nodeType.push(fact.t);
    nodes.nodeName.push(at(fact.n));
    nodes.backendNodeId.push(ids[i]);
    nodes.attributes.push((fact.a || []).map(at));
    if (fact.c) {
      nodes.isClickable.index.push(i);
    }
    if (fact.b) {
      layout.nodeIndex.push(i);
      layout.bounds.push(fact.b);
      layout.styles.push((fact.s || []).map(at));
    }
  });
  return { strings, documents: [{ nodes, layout }] };
}
