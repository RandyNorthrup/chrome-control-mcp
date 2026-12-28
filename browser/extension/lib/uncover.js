// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
// What a page puts off drawing until it is scrolled near.
//
// `content-visibility: auto` is how a long page stays quick: Chrome lays out nothing of a part that is
// off the screen, and its accessibility tree has nothing of it either. To whoever searches the page
// those words are on it all the same. So for as long as a reading takes, those parts are drawn where
// they are, each held to the size it has, so that nothing else on the page moves. The page's own
// elements and style sheets are not touched for it: an animation says it, and is taken back.

import { ALWAYS_DRAWN, DRAWN_FOR_READING } from "./constants.js";

// Runs in the page, in a world of ours. With @p on, uncovers every part of the document that is put
// off, and returns how many. Without it, puts them all back as they were, and answers once they are.
// @p alwaysDrawn says which kinds of box are never put off. A part with no size of its own until it is
// drawn is cut to the shape @p sizeless, which tells it from one that is folded to nothing.
export function uncoverFn(on, alwaysDrawn, sizeless) {
  const HELD = "__chrome_control_mcp_uncovered__";
  const HOLD_MS = 30000;
  const FRAME_MS = 100;
  const putBack = () => {
    const animations = globalThis[HELD] || [];
    for (const animation of animations) {
      animation.cancel();
    }
    delete globalThis[HELD];
    return animations.map(({ effect }) => effect.target);
  };
  const onScreen = (element) => {
    const box = element.getBoundingClientRect();
    return (
      box.bottom > 0 &&
      box.right > 0 &&
      box.top < innerHeight &&
      box.left < innerWidth
    );
  };
  const uncovered = putBack();
  if (!on) {
    // One on the screen is empty until Chrome has drawn the next frame.
    return document.hidden || !uncovered.some(onScreen)
      ? 0
      : new Promise((resolve) => {
          setTimeout(resolve, FRAME_MS, 0);
          requestAnimationFrame(() => setTimeout(resolve, 0, 0));
        });
  }
  const always = new RegExp(alwaysDrawn);
  // Whether it holds anything that is not drawn, and is there itself.
  const putsOff = (element) => {
    const { contentVisibility, display } = getComputedStyle(element);
    const { shadowRoot } = element;
    if (
      contentVisibility !== "auto" ||
      always.test(display) ||
      !element.checkVisibility()
    ) {
      return false;
    }
    // Any element in it tells, but for one that has no box of its own. Of text alone nothing does.
    const held = shadowRoot
      ? shadowRoot.querySelectorAll("*")
      : element.getElementsByTagName("*");
    for (const inner of held) {
      if (inner.checkVisibility()) {
        return !inner.checkVisibility({ contentVisibilityAuto: true });
      }
    }
    return true;
  };
  const parts = [];
  const look = (root) => {
    for (const element of root.querySelectorAll("*")) {
      if (putsOff(element)) {
        parts.push(element);
      }
      if (element.shadowRoot) {
        look(element.shadowRoot);
      }
    }
  };
  look(document);
  // All are measured before any is changed. What holds the size, the margins and what is placed in it
  // is what Chrome gives a part that is put off, by other means.
  // Sizes are told rounded, and cut down to a 64th of a pixel when set: hence the little more.
  const same = (size) => {
    const pixels = parseFloat(size);
    return Number.isNaN(pixels) ? size : `${pixels + 1 / 128}px`;
  };
  const show = (element, styles) => {
    const animation = element.animate([styles, styles], {
      duration: 1,
      fill: "both",
    });
    animation.pause();
    return animation;
  };
  const sized = (element) => {
    const { width, height } = element.getBoundingClientRect();
    return width > 1 && height > 1;
  };
  // Those that will be there to be seen once they are scrolled to, though they have no size yet. One
  // that cuts off what does not fit may be folded for good, so they are tried, all at once.
  const small = parts.filter(
    (element) =>
      !sized(element) &&
      !/^(?:inset|circle|ellipse|polygon)/.test(
        getComputedStyle(element).clipPath,
      ),
  );
  const cut = small.filter(
    (element) => getComputedStyle(element).overflowY !== "visible",
  );
  const tried = cut.map((element) =>
    show(element, { contentVisibility: "visible" }),
  );
  const folded = new Set(cut.filter((element) => !sized(element)));
  for (const animation of tried) {
    animation.cancel();
  }
  const growing = new Set(small.filter((element) => !folded.has(element)));
  const looks = parts.map((element) => {
    const { width, height, transform } = getComputedStyle(element);
    return {
      contentVisibility: "visible",
      width: same(width),
      height: same(height),
      overflow: "hidden",
      transform: transform === "none" ? "translate(0)" : transform,
      ...(growing.has(element) ? { clipPath: sizeless } : {}),
    };
  });
  const animations = parts.map((element, i) => show(element, looks[i]));
  if (animations.length > 0) {
    globalThis[HELD] = animations;
    setTimeout(() => {
      if (globalThis[HELD] === animations) {
        putBack();
      }
    }, HOLD_MS);
  }
  return animations.length;
}

// The same as text, to be run with @p on.
export function uncoverSource(on) {
  const given = [ALWAYS_DRAWN, DRAWN_FOR_READING].map((s) => JSON.stringify(s));
  return `(${uncoverFn})(${on}, ${given})`;
}
