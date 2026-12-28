// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
// What a page puts off drawing until it is scrolled near.
//
// `content-visibility: auto` is how a long page stays quick: Chrome lays out nothing of a part that is
// off the screen, and its accessibility tree has nothing of it either. To whoever searches the page
// those words are on it all the same. So for as long as a reading takes, those parts are drawn where
// they are, each held to the size it has, so that nothing else on the page moves. The page's own
// elements and style sheets are not touched for it: an animation says it, and is taken back.

import { ALWAYS_DRAWN } from "./constants.js";

// Runs in the page, in a world of ours. With @p on, uncovers every part of the document that is put
// off, and returns how many. Without it, puts them all back as they were, and answers once they are.
// @p alwaysDrawn says which kinds of box are never put off.
export function uncoverFn(on, alwaysDrawn) {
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
  const looks = parts.map((element) => {
    const { width, height, transform } = getComputedStyle(element);
    return {
      contentVisibility: "visible",
      width: same(width),
      height: same(height),
      overflow: "hidden",
      transform: transform === "none" ? "translate(0)" : transform,
    };
  });
  const animations = parts.map((element, i) => {
    const animation = element.animate([looks[i], looks[i]], {
      duration: 1,
      fill: "both",
    });
    animation.pause();
    return animation;
  });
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
  return `(${uncoverFn})(${on}, ${JSON.stringify(ALWAYS_DRAWN)})`;
}
