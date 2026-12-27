// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
// What a page puts off drawing until it is scrolled near.
//
// `content-visibility: auto` is how a long page stays quick: Chrome lays out nothing of a part that is
// off the screen, and its accessibility tree has nothing of it either. To whoever searches the page
// those words are on it all the same. So for as long as a reading takes, those parts are drawn where
// they are, each held to the size it has, so that nothing else on the page moves. The page's own
// elements and style sheets are not touched for it: an animation says it, and is taken back.

// Runs in the page, in a world of ours. With @p on, uncovers every part of the document that is put
// off, and returns how many. Without it, puts them all back as they were.
export function uncoverFn(on) {
  const HELD = "__chrome_control_mcp_uncovered__";
  const HOLD_MS = 30000;
  const putBack = () => {
    for (const animation of globalThis[HELD] || []) {
      animation.cancel();
    }
    delete globalThis[HELD];
  };
  putBack();
  if (!on) {
    return 0;
  }
  // Whether it holds anything that is not drawn, and is there itself.
  const putsOff = (element) => {
    const { contentVisibility, display } = getComputedStyle(element);
    if (
      contentVisibility !== "auto" ||
      display === "inline" ||
      !element.checkVisibility()
    ) {
      return false;
    }
    const inner = [...(element.shadowRoot || element).children].find((child) =>
      child.checkVisibility(),
    );
    return !inner || !inner.checkVisibility({ contentVisibilityAuto: true });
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

export const UNCOVER_SOURCE = uncoverFn.toString();
