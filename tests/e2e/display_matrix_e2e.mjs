// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// Every pointer tool at the display scales, window sizes, browser zoom levels, and trackpad pinch
// a user can have, each in a dedicated browser (isolated_chrome.mjs) so the user's own Chrome is
// never touched. Nothing here trusts the arithmetic under test: a coordinate is proven by where
// its click LANDED on the geometry fixture, and a screenshot by the pixels of its solid-colour
// targets, measured against the page's own getBoundingClientRect.
//
// Every screenshot is taken twice, back to back: the view an agent is shown (one image pixel per
// CSS pixel, long edge within 1568) and a presentation (the device's own pixels, saved to a file).
// Geometry is proven on the presentation, whose pixels are the page's; a point for browser_click_at
// is read off it and carried into the view by the view's factor, as an agent reading the view (or
// a zoom of it) would.
//
// Usage: node tests/e2e/display_matrix_e2e.mjs --chrome=<Chrome for Testing binary>
//          [--executable=<chrome_control_mcp>] [--parallel=3] [--only=<config name>]
//          [--chrome-arg=<flag>]...
// Chrome for Testing is required: branded Chrome ignores --load-extension.
//
// Display scale is Chrome's --force-device-scale-factor, the display's device scale factor that a
// Windows 125% or 150% setting, a Retina panel, or a Linux fractional scale supplies. Browser zoom
// is the profile's default zoom level, as Settings > Page zoom sets it. A pinch is a synthesized
// pinch gesture through the input pipeline. An OS screen magnifier (macOS Zoom, Windows
// Magnifier) is not here because it cannot reach the tool: it magnifies the composited screen,
// and every coordinate the tool handles is a page coordinate -- captured by the DevTools protocol
// from the page's own compositor and dispatched to it the same way -- never an OS screen pixel.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { waitForExtensionAttached } from "./extension_attach.mjs";
import { GEOMETRY_TARGETS, startFixtureServer } from "./fixture_server.mjs";
import { prepareIsolatedChrome } from "./isolated_chrome.mjs";
import { McpClient, refFor } from "./mcp_client.mjs";
import { colourBoxes, decodePng } from "./png.mjs";

// Real displays, as (device scale factor, browser window in DIPs): 100% desktops, Windows 125%
// to 300%, a Retina MacBook and a 5K iMac at 2x, and phone-sized windows at 2x and 3x.
const DISPLAYS = [
  { scale: 1, window: [800, 600] },
  { scale: 1, window: [1366, 768] },
  { scale: 1, window: [1920, 1080] },
  { scale: 1, window: [3840, 2160] },
  { scale: 1.25, window: [1024, 768] },
  { scale: 1.25, window: [1536, 864] },
  { scale: 1.25, window: [2048, 1152] },
  { scale: 1.5, window: [1280, 720] },
  { scale: 1.5, window: [1707, 960] },
  { scale: 1.5, window: [2560, 1440] },
  { scale: 1.75, window: [1097, 617] },
  { scale: 1.75, window: [2194, 1234] },
  { scale: 2, window: [390, 844] },
  { scale: 2, window: [1440, 900] },
  { scale: 2, window: [1920, 1080] },
  { scale: 2, window: [2560, 1440] },
  { scale: 2.5, window: [1536, 864] },
  { scale: 3, window: [390, 844] },
  { scale: 3, window: [1280, 720] },
];

// Chrome's own zoom steps (components/zoom/page_zoom_constants.cc).
const ZOOMS = [
  25, 33, 50, 67, 75, 80, 90, 110, 125, 150, 175, 200, 250, 300, 400, 500,
];
const PINCHES = [1.5, 2, 3];
// A scrollbar that takes layout space (the Windows and Linux default, and macOS set to show scroll
// bars always) against one drawn over the page (the macOS default): it changes what the page
// measures and what a capture covers.
const SCROLLBARS = ["overlay", "classic"];

// The fixture needs room: nine 24px targets placed by fractions of the viewport stay apart only
// in a CSS viewport at least this big.
const MIN_CSS_WIDTH = 260;
const MIN_CSS_HEIGHT = 200;
// The window's height that is browser UI rather than page, in DIPs (measured: a 700 DIP window
// shows a 557.6 DIP viewport). Used only to keep a zoom that would crowd the fixture out of the
// plan; the page's own measurements are what every check compares against.
const BROWSER_UI_HEIGHT = 143;

// Every display at 100% zoom, and every one of Chrome's zoom steps on a display it fits -- a step
// like 500% only fits a large window, so the steps are dealt out to displays that can hold them
// rather than to whichever display comes next. Pinch and scrollbar vary independently of the zoom:
// pairing them with it one-for-one meant no classic scrollbar at 100% and no overlay scrollbar
// anywhere else. planCoverage below states what this produced, and main() asserts it.
function plan() {
  const roomFor = (display, zoom) => {
    const [width, height] = display.window;
    return (
      (width * 100) / zoom >= MIN_CSS_WIDTH &&
      ((height - BROWSER_UI_HEIGHT) * 100) / zoom >= MIN_CSS_HEIGHT
    );
  };
  const planned = DISPLAYS.map((display) => ({ display, zoom: 100 }));
  let next = 0;
  for (const zoom of ZOOMS) {
    // Round-robin from where the last step left off, so the load spreads across displays instead
    // of piling every demanding zoom onto the largest window.
    for (let tries = 0; tries < DISPLAYS.length; tries += 1) {
      const display = DISPLAYS[(next + tries) % DISPLAYS.length];
      if (roomFor(display, zoom)) {
        planned.push({ display, zoom });
        next += tries + 1;
        break;
      }
    }
  }
  return planned.map(({ display, zoom }, index) => {
    const [width, height] = display.window;
    const scrollbar = SCROLLBARS[Math.floor(index / 2) % SCROLLBARS.length];
    return {
      name: `${display.scale}x-${width}x${height}-zoom${zoom}-${scrollbar}`,
      scaleFactor: display.scale,
      windowSize: display.window,
      zoomPercent: zoom,
      pinch: PINCHES[index % PINCHES.length],
      scrollbar,
    };
  });
}

// What the plan actually covers, so the claim above is checked rather than believed.
function planCoverage(configs) {
  const values = (key) => new Set(configs.map((config) => config[key]));
  const scrollbarsPerZoom = new Map();
  for (const config of configs) {
    const seen = scrollbarsPerZoom.get(config.zoomPercent) || new Set();
    seen.add(config.scrollbar);
    scrollbarsPerZoom.set(config.zoomPercent, seen);
  }
  return {
    zooms: [...values("zoomPercent")].sort((a, b) => a - b),
    missing_zooms: ZOOMS.filter((zoom) => !values("zoomPercent").has(zoom)),
    scales: [...values("scaleFactor")].sort((a, b) => a - b),
    pinches: [...values("pinch")].sort((a, b) => a - b),
    scrollbars: [...values("scrollbar")].sort(),
    // The two axes must cross: both scrollbar kinds at 100% zoom and both away from it.
    scrollbars_at_100: [...(scrollbarsPerZoom.get(100) || [])].sort(),
    scrollbars_when_zoomed: [
      ...new Set(
        configs
          .filter((config) => config.zoomPercent !== 100)
          .map((config) => config.scrollbar),
      ),
    ].sort(),
  };
}

function pageState(text) {
  // A tool that failed answers with prose, not JSON -- "browser did not reply within 30000 ms
  // (connection reset)" is the one that turns up under load. Parsing that as JSON reports
  // SyntaxError: Unexpected token 'b', which names neither the tool that failed nor what it
  // said, and a run that dies here leaves nothing to diagnose.
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `browser_read did not return JSON; the tool answered: ${String(text).slice(0, 400)}`,
      { cause: error },
    );
  }
  const content = parsed.content;
  const out =
    content.match(/^(none|hit:\S+|miss@\S+|over:\S+|drop:\S+)$/m)?.[1] ?? null;
  const metrics = Object.fromEntries(
    [
      ...(content.match(/metrics (.*?) end/)?.[1] ?? "").matchAll(
        /(\w+)=(\S+)/g,
      ),
    ].map(([, key, value]) => [key, Number(value)]),
  );
  const rects = new Map(
    [
      ...(content.match(/rects (.*?) end/)?.[1] ?? "").matchAll(/(\w+)=(\S+)/g),
    ].map(([, id, value]) => {
      const [left, top, width, height] = value.split(",").map(Number);
      return [id, { left, top, width, height }];
    }),
  );
  return { out, metrics, rects };
}

const hitId = (out) =>
  out && out.startsWith("hit:") ? out.slice(4).split("@")[0] : null;
const centreOf = (box) => ({
  x: Math.round((box.left + box.right) / 2),
  y: Math.round((box.top + box.bottom) / 2),
});

// What a view screenshot shrinks the device-pixel capture by: to one image pixel per CSS pixel,
// and further if its long edge would pass the cap, allowing for the CSS pixel a capture can run
// past the page's whole-pixel viewport. Restated here from the page's own measurements rather than
// taken from the tool, so the check does not trust the arithmetic under test.
const VIEW_MAX_EDGE_PX = 1568;
const FULL_PAGE_VIEW_MAX_EDGE_PX = 8000;
const viewFactorOf = (metrics) =>
  Math.min(
    1,
    1 / metrics.dpr,
    VIEW_MAX_EDGE_PX /
      Math.max(
        (metrics.iw + 1) * metrics.dpr,
        (metrics.ih + 1) * metrics.dpr,
        1,
      ),
  );
const fullPageViewFactorOf = (dpr, image) =>
  Math.min(
    1,
    1 / dpr,
    FULL_PAGE_VIEW_MAX_EDGE_PX / Math.max(image.width, image.height, 1),
  );
// A point on the presentation (device pixels) in the view's pixels.
const toView = (point, factor) => ({
  x: point.x * factor,
  y: point.y * factor,
});
// A PNG's size from its header, without decoding it.
const pngHeaderSize = (bytes) => ({
  width: bytes.readUInt32BE(16),
  height: bytes.readUInt32BE(20),
});

// Whether Chrome answers its own DevTools right now, and how fast: the browser process (version)
// and the page's renderer (an evaluate in the geometry page). Bounded, so a stalled browser is
// reported rather than waited on.
async function devtoolsAnswers(devtools) {
  const timed = async (label, probe) => {
    const started = Date.now();
    try {
      await Promise.race([
        probe(),
        new Promise((_, reject) => {
          setTimeout(() => reject(new Error("no answer in 5000 ms")), 5000);
        }),
      ]);
      return `${label} answered DevTools in ${Date.now() - started} ms`;
    } catch (error) {
      return `${label} did not answer DevTools (${error.message})`;
    }
  };
  const browserSide = await timed("the browser", async () => {
    const response = await fetch(
      `http://127.0.0.1:${devtools.port}/json/version`,
    );
    await response.json();
  });
  const pageSide = await timed("the page", async () => {
    const page = await devtoolsPage(devtools, "/geometry");
    try {
      await page.send("Runtime.evaluate", { expression: "1 + 1" });
    } finally {
      page.close();
    }
  });
  return `${browserSide}; ${pageSide}`;
}

// The DevTools endpoint of the dedicated browser, used for the one thing no tool does and a user
// does with their hands: pinch the trackpad.
async function devtoolsPage(devtools, urlPart) {
  const list = await (
    await fetch(`http://127.0.0.1:${devtools.port}/json/list`)
  ).json();
  const target = list.find(
    (entry) => entry.type === "page" && entry.url.includes(urlPart),
  );
  assert.ok(target, `No page at ${urlPart}`);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error("DevTools socket failed"));
  });
  let nextId = 0;
  const pending = new Map();
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    const waiter = pending.get(message.id);
    if (waiter) {
      pending.delete(message.id);
      if (message.error) {
        waiter.reject(new Error(message.error.message));
      } else {
        waiter.resolve(message.result);
      }
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      nextId += 1;
      const id = nextId;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (pending.delete(id)) {
          reject(new Error(`DevTools ${method} timed out`));
        }
      }, 15000);
    });
  return { send, close: () => socket.close() };
}

async function runConfig(config, { chrome, executable, fixture, extraArgs }) {
  const checks = [];
  const measured = {};
  const check = (label, ok, detail = "") => {
    checks.push({
      check: label,
      ok: Boolean(ok),
      detail: ok ? undefined : detail,
    });
  };
  let browser = null;
  let client = null;
  let pinchPage = null;
  try {
    browser = await prepareIsolatedChrome({
      chrome,
      executable,
      extraArgs,
      ...config,
    });
    client = new McpClient(executable, browser.env);
    await client.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "chrome-control-mcp-display-matrix", version: "1" },
    });
    const devtools = await browser.launch();
    await waitForExtensionAttached((name, args) => client.tool(name, args));
    const front = (await client.json("browser_tabs")).tabs.find(
      (tab) => tab.active,
    );

    const state = async () =>
      pageState((await client.tool("browser_read", { format: "text" })).text);
    const capture = async (args) => {
      const startedAt = Date.now();
      const outcome = await client.tool("browser_screenshot", args);
      if (outcome.isError) {
        // A screenshot that failed after silence (Windows CI, a 3840x2160-pixel capture, three
        // times) leaves one question: did Chrome itself stop answering, or only the path through
        // the extension? Ask Chrome directly, over its own DevTools, and put the answer in the
        // failure.
        assert.fail(
          `screenshot ${JSON.stringify(args)} failed after ${Date.now() - startedAt} ms: ` +
            `${outcome.text}; ${await devtoolsAnswers(devtools)}`,
        );
      }
      return outcome;
    };
    // The view first, so it is the screenshot browser_click_at reads; the presentation does not
    // replace it.
    const screenshot = async (fullPage = false) => {
      const viewed = await capture({ full_page: fullPage });
      const image = viewed.result.content.find(
        (block) => block.type === "image",
      );
      const view = pngHeaderSize(Buffer.from(image.data, "base64"));
      const presented = await capture({
        full_page: fullPage,
        purpose: "presentation",
      });
      const saved = JSON.parse(presented.text);
      assert.ok(
        !presented.result.content.some((block) => block.type === "image"),
        "a presentation screenshot returns a path, not an image",
      );
      const png = decodePng(await readFile(saved.saved));
      await rm(saved.saved, { force: true });
      return {
        png,
        view,
        saved,
        boxes: colourBoxes(png, GEOMETRY_TARGETS),
        text: viewed.text,
      };
    };
    const clickAt = async (point) => {
      const outcome = await client.tool("browser_click_at", point);
      return outcome.isError
        ? { error: outcome.text }
        : { out: (await state()).out };
    };

    await client.json("browser_new_tab", {
      url: `${fixture.origin}/geometry${config.scrollbar === "classic" ? "?scrollbar=classic" : ""}`,
    });
    let page = await state();
    const m = page.metrics;
    const dpr = m.dpr;
    Object.assign(measured, {
      dpr,
      css_viewport: [m.vvw, m.vvh],
      layout_width: m.iw,
    });
    const expectedDpr = (config.scaleFactor * config.zoomPercent) / 100;
    check(
      "the display scale and browser zoom are what the page sees",
      Math.abs(dpr - expectedDpr) < 0.002,
      `devicePixelRatio ${dpr}, expected ${expectedDpr}`,
    );

    // -- the viewport screenshot is the page, in device pixels ---------------------------------
    const inView = (rect, left, top, width, height) =>
      rect.left >= left &&
      rect.top >= top &&
      rect.left + rect.width <= left + width &&
      rect.top + rect.height <= top + height;
    const visible = GEOMETRY_TARGETS.map((t) => t.id).filter((id) =>
      inView(page.rects.get(id), 0, 0, m.vvw, m.vvh),
    );
    measured.visible_targets = visible;
    check(
      "every target but the one below the fold is on screen",
      visible.length === GEOMETRY_TARGETS.length - 1 &&
        !visible.includes("below"),
      `visible: ${visible.join(",")}`,
    );
    let shot = await screenshot();
    const k = viewFactorOf(m);
    measured.screenshot = [shot.png.width, shot.png.height];
    measured.view = [shot.view.width, shot.view.height];
    measured.view_factor = k;
    // innerWidth/innerHeight, not the visual viewport's size: both they and the image include the
    // gutter a scrollbar that takes layout space reserves (measured: an 800px window photographs
    // 800px wide while its visual viewport is 785). The page reports them in whole CSS pixels and
    // a fractional viewport is cut down to one, so the image can stand a whole CSS pixel past
    // them -- five device pixels at 5x (measured: 1514 against a reported 302 at dpr 5).
    check(
      "the presentation screenshot is the viewport in device pixels",
      Math.abs(shot.png.width - m.iw * dpr) <= dpr + 1 &&
        Math.abs(shot.png.height - m.ih * dpr) <= dpr + 1 &&
        shot.saved.width === shot.png.width &&
        shot.saved.height === shot.png.height,
      `${shot.png.width}x${shot.png.height} for a ${m.iw}x${m.ih} CSS viewport at ${dpr}; ` +
        `reply ${JSON.stringify(shot.saved)}`,
    );
    // The view is the same render shrunk by the view's factor: one image pixel per CSS pixel, and
    // smaller still where that would pass the cap. Never enlarged.
    check(
      "the view screenshot is one pixel per CSS pixel, within its cap",
      Math.abs(shot.view.width - shot.png.width * k) <= 1 &&
        Math.abs(shot.view.height - shot.png.height * k) <= 1 &&
        Math.max(shot.view.width, shot.view.height) <= VIEW_MAX_EDGE_PX,
      `view ${shot.view.width}x${shot.view.height}, presentation ` +
        `${shot.png.width}x${shot.png.height}, factor ${k}`,
    );
    // Where a CSS rect must be in an image of the page taken with the given transform.
    const expectBox = (id, image, transform, label) => {
      const rect = page.rects.get(id);
      const box = image.boxes.get(id);
      // A rotated square's corners antialias, and the 6px target's fractional edges are
      // resampled: their solid-colour boxes shrink by up to two pixels a side. Under a pinch the
      // compositor also snaps the magnified layer to whole device pixels (measured 1.75 for the
      // 6px target, 1.5 for the others). Everything else is drawn to within rounding.
      const slack =
        (id === "turned" || id === "tiny" ? 2.5 : 1.5) +
        (transform.pinched ? 0.5 : 0);
      const want = {
        left: (rect.left - transform.x) * transform.scale,
        top: (rect.top - transform.y) * transform.scale,
        right: (rect.left + rect.width - transform.x) * transform.scale,
        bottom: (rect.top + rect.height - transform.y) * transform.scale,
      };
      check(
        `${label}: target ${id} is drawn where the page laid it out`,
        box &&
          Math.abs(box.left - want.left) <= slack &&
          Math.abs(box.top - want.top) <= slack &&
          Math.abs(box.right + 1 - want.right) <= slack &&
          Math.abs(box.bottom + 1 - want.bottom) <= slack,
        `drawn ${JSON.stringify(box)}, laid out ${JSON.stringify(want)}`,
      );
    };
    const viewportTransform = { x: 0, y: 0, scale: dpr };
    for (const id of visible) {
      expectBox(id, shot, viewportTransform, "viewport screenshot");
    }

    // -- a pixel read off the screenshot is where the click lands -------------------------------
    for (const id of visible) {
      const box = shot.boxes.get(id);
      if (!box) {
        continue;
      }
      const landed = await clickAt(toView(centreOf(box), k));
      check(
        `click_at on target ${id}'s pixels hits it`,
        hitId(landed.out) === id,
        landed.error || landed.out,
      );
    }

    // -- a ref's geometry, and where browser_box says it is in the screenshot ---------------------
    let snapshot = (await client.tool("browser_snapshot")).text;
    const refs = new Map(
      GEOMETRY_TARGETS.map(({ id }) => [
        id,
        refFor(snapshot, `Geometry target ${id}`),
      ]),
    );
    for (const id of visible) {
      const box = await client.json("browser_box", { ref: refs.get(id) });
      const rect = page.rects.get(id);
      const drawn = shot.boxes.get(id);
      const centre = drawn && toView(centreOf(drawn), k);
      check(
        `box reports target ${id}'s CSS rect`,
        Math.abs(box.x - rect.left) <= 1 &&
          Math.abs(box.y - rect.top) <= 1 &&
          Math.abs(box.width - rect.width) <= 1 &&
          Math.abs(box.height - rect.height) <= 1,
        `box ${JSON.stringify(box)}, page ${JSON.stringify(rect)}`,
      );
      // The drawn box's own slack (1.5 device pixels), in view pixels, and the tenth of a pixel
      // screenshot_center is given to.
      const tolerance = 1.5 * k + 0.1;
      check(
        `box's screenshot_center for target ${id} is on its pixels`,
        centre &&
          box.screenshot_center &&
          Math.abs(box.screenshot_center.x - centre.x) <= tolerance &&
          Math.abs(box.screenshot_center.y - centre.y) <= tolerance,
        `screenshot_center ${JSON.stringify(box.screenshot_center)}, pixels centred at ${JSON.stringify(centre)}`,
      );
      check(
        `box says target ${id} is in the viewport`,
        box.in_viewport === true,
      );
    }

    // -- a zoom by ref is that element, at up to the device's own pixels -------------------------
    const zoomed = await client.tool("browser_screenshot", {
      ref: refs.get("mid"),
    });
    const zoomImage =
      !zoomed.isError &&
      zoomed.result.content.find((block) => block.type === "image");
    const zoomPng =
      zoomImage && decodePng(Buffer.from(zoomImage.data, "base64"));
    const midRect = page.rects.get("mid");
    const zoomBox =
      zoomPng && colourBoxes(zoomPng, GEOMETRY_TARGETS).get("mid");
    measured.zoom = zoomPng && [zoomPng.width, zoomPng.height];
    check(
      "a zoom by ref is the element, in device pixels, and says what part of the view it shows",
      zoomPng &&
        Math.abs(zoomPng.width - midRect.width * dpr) <= 2 &&
        Math.abs(zoomPng.height - midRect.height * dpr) <= 2 &&
        zoomBox &&
        zoomBox.right - zoomBox.left + 1 >= zoomPng.width - 2 &&
        zoomBox.bottom - zoomBox.top + 1 >= zoomPng.height - 2 &&
        /zooms into/.test(zoomed.text),
      zoomed.isError
        ? zoomed.text
        : `${zoomPng?.width}x${zoomPng?.height} for a ${midRect.width}x${midRect.height} ` +
            `element at ${dpr}; drawn ${JSON.stringify(zoomBox)}; ${zoomed.text}`,
    );

    // -- hover and drag -------------------------------------------------------------------------
    await client.json("browser_hover", { ref: refs.get("mid") });
    page = await state();
    check("hover reaches the target", page.out === "over:mid", page.out);
    await client.json("browser_drag", {
      ref: refs.get("tl"),
      to_ref: refs.get("br"),
    });
    page = await state();
    check(
      "a drag by refs drops on the target",
      page.out === "drop:tl>br",
      page.out,
    );
    shot = await screenshot();
    const from = toView(centreOf(shot.boxes.get("tr")), k);
    const to = toView(centreOf(shot.boxes.get("bl")), k);
    const dragged = await client.tool("browser_drag", {
      from_x: from.x,
      from_y: from.y,
      to_x: to.x,
      to_y: to.y,
    });
    page = await state();
    check(
      "a drag between two points read off the screenshot drops on the target",
      !dragged.isError && page.out === "drop:tr>bl",
      dragged.isError ? dragged.text : page.out,
    );

    // -- click by ref, the target the page must scroll to last ---------------------------------
    const byRef = GEOMETRY_TARGETS.map((target) => target.id).filter(
      (id) => id !== "below",
    );
    for (const id of [...byRef, "below"]) {
      const clicked = await client.tool("browser_click", { ref: refs.get(id) });
      page = await state();
      check(
        `click by ref hits target ${id}`,
        !clicked.isError && hitId(page.out) === id,
        clicked.isError ? clicked.text : page.out,
      );
    }

    // -- after that scroll, the screenshot and the click follow it -------------------------------
    page = await state();
    measured.scrolled_to = page.metrics.sy;
    check(
      "reaching the target below the fold scrolled the page",
      page.metrics.sy > 0,
    );
    shot = await screenshot();
    expectBox("below", shot, viewportTransform, "scrolled screenshot");
    const below = shot.boxes.get("below");
    if (below) {
      const landed = await clickAt(toView(centreOf(below), k));
      check(
        "click_at on the scrolled screenshot hits the target",
        hitId(landed.out) === "below",
        landed.error || landed.out,
      );
    }

    // -- the full-page screenshot is the document in device pixels --------------------------------
    const scrolledTo = page.metrics.sy;
    const full = await screenshot(true);
    page = await state();
    check(
      "a full-page screenshot leaves the page where it was",
      page.metrics.sy === scrolledTo,
      `scrollY ${scrolledTo} before, ${page.metrics.sy} after`,
    );
    measured.full_page = [full.png.width, full.png.height];
    measured.document = {
      content: [page.metrics.ew, page.metrics.eh],
      scrollable: [page.metrics.dw, page.metrics.dh],
      viewport: [page.metrics.cw, page.metrics.ch],
    };
    const clipped = /capture limit/.test(full.text);
    measured.full_page_clipped = clipped;
    measured.full_page_view = [full.view.width, full.view.height];
    check(
      "a clipped full-page capture says so in the view and the presentation alike",
      clipped === Boolean(full.saved.clipped),
      `view: ${full.text}; presentation: ${JSON.stringify(full.saved)}`,
    );
    const fullFactor = fullPageViewFactorOf(dpr, full.png);
    check(
      "the full-page view is one pixel per CSS pixel, within its cap",
      Math.abs(full.view.width - full.png.width * fullFactor) <= 1 &&
        Math.abs(full.view.height - full.png.height * fullFactor) <= 1 &&
        Math.max(full.view.width, full.view.height) <=
          FULL_PAGE_VIEW_MAX_EDGE_PX,
      `view ${full.view.width}x${full.view.height}, presentation ` +
        `${full.png.width}x${full.png.height}, factor ${fullFactor}`,
    );
    // Chrome rasters at most 16384 device pixels an edge. A capture may only excuse itself from
    // the size check when the document really is past that; otherwise "clipped" would be a way
    // for a broken capture to skip being measured.
    const rasterCap = 16384;
    check(
      "a full-page capture calls itself clipped only when the document is past the raster cap",
      clipped ===
        (page.metrics.ew * dpr > rasterCap ||
          page.metrics.eh * dpr > rasterCap),
      `clipped ${clipped} for content ${page.metrics.ew}x${page.metrics.eh} at ${dpr}`,
    );
    // How far the page's own content reaches, which is what a full-page capture covers. The page
    // measures that itself (ew/eh): scrollWidth is inflated by the gutter a classic scrollbar
    // reserves on one machine and reflects real overflow on another, so it cannot stand in for it.
    // The numbers come in whole CSS pixels, and Chrome clips in whole DIPs, so the image may run
    // up to one DIP (the display's scale in device pixels) past the end.
    // Chrome clips a full-page capture to its own content area, and that area can be
    // one scrollbar narrower than the width the page lays its content out in: measured
    // 1335 against content reaching 1350, with the image staying 1335 when the clip was
    // raised to 1350, so the browser decides it and no clip arithmetic moves it. The
    // width may therefore fall short by up to one scrollbar -- and by no more, which is
    // what keeps this a bound rather than a blanket. Height has no such gutter.
    //
    // In DIPs times the DISPLAY's scale, which is neither CSS pixels nor raw device
    // pixels. The scrollbar is browser chrome: it does not scale with the page's zoom,
    // so a CSS-pixel allowance collapses at 33% zoom; and it does scale with the
    // display, so a flat device-pixel allowance is too small at 1.5x and above.
    // Measured shortfalls: 15 device px at scale 1 (at 100%, 50% and 33% zoom alike),
    // 22 at 1.5x, 37 at 2.5x, and 24 at 1.75x with 175% zoom -- 15 x the display scale
    // in every case, and never the page zoom.
    const SCROLLBAR_GUTTER_DIPS = 17;
    const gutter = SCROLLBAR_GUTTER_DIPS * config.scaleFactor;
    const holdsDocument = (image, metrics) =>
      [
        [image.width, metrics.ew, gutter],
        [image.height, metrics.eh, 0],
      ].every(
        ([pixels, css, allowance]) =>
          pixels >= (css - 0.5) * dpr - 1 - allowance &&
          pixels <= (css + 0.5) * dpr + config.scaleFactor + 1,
      );
    check(
      "the full-page screenshot is the whole document in device pixels",
      clipped || holdsDocument(full.png, page.metrics),
      `${full.png.width}x${full.png.height} for content reaching ${page.metrics.ew}x${page.metrics.eh} ` +
        `at ${dpr} (scrollable ${page.metrics.dw}x${page.metrics.dh}, viewport ${page.metrics.cw}x${page.metrics.ch})`,
    );
    if (!clipped) {
      expectBox(
        "below",
        full,
        { x: -page.metrics.sx, y: -page.metrics.sy, scale: dpr },
        "full-page screenshot",
      );
    }

    // -- a wheel scroll replies once the page is at rest, with how far it moved ------------------
    const scrollFrom = page.metrics.sy;
    const down = await client.json("browser_scroll", {
      direction: "down",
      amount: 200,
    });
    page = await state();
    measured.scroll_down = {
      reply: down.scrolled,
      page_moved: page.metrics.sy - scrollFrom,
    };
    check(
      "a scroll's reply is how far the page moved, and the page is already there",
      down.settled === true &&
        down.scrolled.y > 0 &&
        Math.abs(page.metrics.sy - scrollFrom - down.scrolled.y) <= 1,
      JSON.stringify(measured.scroll_down),
    );
    const upFrom = page.metrics.sy;
    const up = await client.json("browser_scroll", {
      direction: "up",
      amount: 100000,
    });
    page = await state();
    check(
      "scrolling past the top stops there, and says how far it went",
      up.settled === true &&
        page.metrics.sy === 0 &&
        Math.abs(up.scrolled.y + upFrom) <= 1,
      JSON.stringify({ reply: up, from: upFrom, now: page.metrics.sy }),
    );
    const still = await client.json("browser_scroll", {
      direction: "up",
      amount: 100,
    });
    check(
      "a scroll at the top says it moved nothing",
      still.settled === true && still.scrolled.y === 0,
      JSON.stringify(still),
    );

    // -- a trackpad pinch --------------------------------------------------------------------------
    const before = await screenshot();
    page = await state();
    pinchPage = await devtoolsPage(devtools, "/geometry");
    await pinchPage.send("Input.synthesizePinchGesture", {
      x: page.metrics.vvw / 2,
      y: page.metrics.vvh / 2,
      scaleFactor: config.pinch,
      gestureSourceType: "mouse",
    });
    page = await state();
    const pm = page.metrics;
    measured.pinch = { scale: pm.vvs, offset: [pm.vvl, pm.vvt] };
    check(
      `the pinch took: the page is at ${config.pinch}x`,
      Math.abs(pm.vvs - config.pinch) < 0.01,
      `visualViewport.scale ${pm.vvs}`,
    );
    const midBefore = before.boxes.get("mid");
    check(
      "the centre target is in the screenshot before the pinch",
      midBefore,
      JSON.stringify({
        metrics: page.metrics,
        image: [before.png.width, before.png.height],
        rect: page.rects.get("mid"),
      }),
    );
    const stale = midBefore
      ? await clickAt(toView(centreOf(midBefore), k))
      : { error: "no target" };
    check(
      "click_at refuses a screenshot taken before the pinch",
      Boolean(stale.error) && /moved/.test(stale.error),
      stale.error || `it clicked: ${stale.out}`,
    );
    const pinched = await screenshot();
    measured.pinched_screenshot = [pinched.png.width, pinched.png.height];
    check(
      "the pinched screenshot is still the screen's size",
      pinched.png.width === before.png.width &&
        pinched.png.height === before.png.height &&
        pinched.view.width === before.view.width &&
        pinched.view.height === before.view.height,
      `${pinched.png.width}x${pinched.png.height} (view ${pinched.view.width}x${pinched.view.height}) ` +
        `after, ${before.png.width}x${before.png.height} (view ${before.view.width}x${before.view.height}) before`,
    );
    const pinchTransform = {
      x: pm.vvl,
      y: pm.vvt,
      scale: pm.vvs * dpr,
      pinched: true,
    };
    const inPinch = GEOMETRY_TARGETS.map((t) => t.id).filter((id) =>
      inView(page.rects.get(id), pm.vvl, pm.vvt, pm.vvw, pm.vvh),
    );
    const outOfPinch = GEOMETRY_TARGETS.map((t) => t.id).filter(
      (id) => id !== "below" && !inPinch.includes(id),
    );
    measured.pinch.visible_targets = inPinch;
    check(
      "the pinch magnified the centre target into view",
      inPinch.includes("mid"),
      inPinch.join(","),
    );
    for (const id of inPinch) {
      expectBox(id, pinched, pinchTransform, "pinched screenshot");
    }
    for (const id of inPinch) {
      const box = pinched.boxes.get(id);
      if (!box) {
        continue;
      }
      const landed = await clickAt(toView(centreOf(box), k));
      check(
        `click_at on target ${id}'s pixels hits it under the pinch`,
        hitId(landed.out) === id,
        landed.error || landed.out,
      );
      const reported = await client.json("browser_box", { ref: refs.get(id) });
      const centre = toView(centreOf(box), k);
      const tolerance = 2.5 * k + 0.1;
      check(
        `box's screenshot_center for target ${id} is on its pixels under the pinch`,
        reported.screenshot_center &&
          Math.abs(reported.screenshot_center.x - centre.x) <= tolerance &&
          Math.abs(reported.screenshot_center.y - centre.y) <= tolerance,
        `screenshot_center ${JSON.stringify(reported.screenshot_center)}, pixels centred at ${JSON.stringify(centre)}`,
      );
      check(
        `box says target ${id} is in view under the pinch`,
        reported.in_viewport === true,
        JSON.stringify(reported),
      );
    }
    for (const id of outOfPinch) {
      const reported = await client.json("browser_box", { ref: refs.get(id) });
      check(
        `box says target ${id} is out of view under the pinch`,
        reported.in_viewport === false,
        JSON.stringify(reported),
      );
    }
    const refused = await client.tool("browser_screenshot", {
      full_page: true,
    });
    page = await state();
    check(
      "a full-page screenshot of the pinched page is refused, and the pinch is left alone",
      refused.isError &&
        /pinch-zoomed/.test(refused.text) &&
        page.metrics.vvs === pm.vvs &&
        page.metrics.vvl === pm.vvl &&
        page.metrics.vvt === pm.vvt &&
        page.metrics.sy === pm.sy,
      JSON.stringify({ reply: refused.text, before: pm, after: page.metrics }),
    );
    snapshot = (await client.tool("browser_snapshot")).text;
    // Whether the browser's own hit test finds the target on top anywhere in its box -- the same
    // nine points the tool tries.
    const reachable = async (id) => {
      const answer = (
        await pinchPage.send("Runtime.evaluate", {
          expression: `(() => {
            const e = document.getElementById(${JSON.stringify(id)});
            const r = e.getBoundingClientRect();
            return [0.25, 0.5, 0.75].some((u) => [0.25, 0.5, 0.75].some((v) =>
              document.elementFromPoint(r.left + u * r.width, r.top + v * r.height) === e));
          })()`,
          returnByValue: true,
        })
      ).result.value;
      assert.equal(
        typeof answer,
        "boolean",
        `the browser's own hit test for ${id} answered ${JSON.stringify(answer)}`,
      );
      return answer;
    };
    for (const id of [...inPinch, ...outOfPinch]) {
      const clicked = await client.tool("browser_click", {
        ref: refFor(snapshot, `Geometry target ${id}`),
      });
      page = await state();
      // A pinched page's scrollbars sit over its edges at a fixed DIP width -- at 25% zoom that
      // is wider than a 24px target flush with the edge -- and a click there reaches the
      // scrollbar, not the target. The tool must then refuse and say so, and only then: the
      // browser's own hit test has to agree that no point of the target is on top.
      const honestRefusal =
        clicked.isError &&
        /scrollbar is over it/.test(clicked.text) &&
        !(await reachable(id));
      check(
        `click by ref hits target ${id} under the pinch, or is refused because nothing of it is on top`,
        honestRefusal || (!clicked.isError && hitId(page.out) === id),
        clicked.isError ? clicked.text : page.out,
      );
      if (honestRefusal) {
        (measured.pinch.refused ??= []).push(id);
      }
    }

    const listing = await client.json("browser_tabs");
    check(
      "the browser's own tab stayed in front throughout",
      listing.tabs.find((tab) => tab.active)?.id === front.id,
      JSON.stringify({
        front,
        tabs: listing.tabs.map(({ id, active, url, window_id }) => ({
          id,
          active,
          url,
          window_id,
        })),
      }),
    );
  } catch (error) {
    check(
      "the run completed",
      false,
      `${error.stack || error}\n--- browser stderr ---\n${(browser?.stderr() || "").slice(-2000)}`,
    );
  } finally {
    pinchPage?.close();
    await client?.close();
    await browser?.close();
  }
  return {
    config,
    ok: checks.every((entry) => entry.ok),
    measured,
    checks,
  };
}

async function main() {
  const option = (name) =>
    process.argv
      .find((arg) => arg.startsWith(`--${name}=`))
      ?.split("=")
      .slice(1)
      .join("=");
  const chrome = option("chrome");
  assert.ok(
    chrome && existsSync(chrome),
    "--chrome=<Chrome for Testing binary> is required",
  );
  assert.equal(
    typeof WebSocket,
    "function",
    "This suite needs Node 22 or newer (a global WebSocket) to pinch the page.",
  );
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const executable = path.resolve(
    option("executable") ||
      path.join(scriptDir, "..", "..", "build", "chrome_control_mcp"),
  );
  assert.ok(existsSync(executable), `MCP executable not found: ${executable}`);
  const parallel = Math.max(1, Number(option("parallel") || 3));
  const extraArgs = process.argv
    .filter((arg) => arg.startsWith("--chrome-arg="))
    .map((arg) => arg.slice("--chrome-arg=".length));
  const only = option("only");
  const planned = plan();
  const coverage = planCoverage(planned);
  // The plan's own claims, checked before a browser starts: every zoom step exercised, every
  // display scale and pinch, and both scrollbar kinds on each side of 100% zoom.
  assert.deepEqual(coverage.missing_zooms, [], "Zoom steps never exercised");
  assert.deepEqual(
    coverage.scales,
    [...new Set(DISPLAYS.map((d) => d.scale))].sort((a, b) => a - b),
  );
  assert.deepEqual(
    coverage.pinches,
    [...PINCHES].sort((a, b) => a - b),
  );
  assert.deepEqual(coverage.scrollbars_at_100, [...SCROLLBARS].sort());
  assert.deepEqual(coverage.scrollbars_when_zoomed, [...SCROLLBARS].sort());
  const configs = planned.filter((config) => !only || config.name === only);
  assert.ok(configs.length > 0, `No configuration named ${only}`);

  const fixture = await startFixtureServer();
  const results = [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < configs.length) {
      const config = configs[cursor];
      cursor += 1;
      const result = await runConfig(config, {
        chrome,
        executable,
        fixture,
        extraArgs,
      });
      const failed = result.checks.filter((entry) => !entry.ok);
      process.stderr.write(
        `${result.ok ? "PASS" : "FAIL"} ${config.name} pinch ${config.pinch}: ` +
          `${result.checks.length - failed.length}/${result.checks.length}\n`,
      );
      for (const entry of failed) {
        process.stderr.write(`    FAIL ${entry.check}: ${entry.detail}\n`);
      }
      results.push(result);
    }
  };
  try {
    await Promise.all(Array.from({ length: parallel }, worker));
  } finally {
    // Closed whatever happened, so a worker that threw cannot leave the fixture server holding
    // the process open with the report unwritten.
    await fixture.close();
  }

  results.sort((a, b) => configs.indexOf(a.config) - configs.indexOf(b.config));
  const checkCount = results.reduce(
    (sum, result) => sum + result.checks.length,
    0,
  );
  const passed = results.reduce(
    (sum, result) => sum + result.checks.filter((entry) => entry.ok).length,
    0,
  );
  const report = {
    ok: results.every((result) => result.ok),
    chrome,
    coverage,
    configurations: results.length,
    configurations_passed: results.filter((result) => result.ok).length,
    checks: checkCount,
    checks_passed: passed,
    results,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = report.ok ? 0 : 1;
}

await main();
