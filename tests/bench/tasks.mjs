// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// The benchmark's tasks. Each drives a page through a driver and is judged by the bench site: by
// what the page received, not by what the tool said. run() returns true, or a string that says what
// was wrong; a thrown Unsupported is recorded as "no such tool", any other throw as a failure.
//
// The list was fixed before the first measurement was read. A task is added or changed here for
// every server at once, with the reason in docs/BENCHMARK.md.

import { decodePng } from "../e2e/png.mjs";

const TEXT = "Zoë O'Brien-Łukasz 東京 🚀";
const FIELDS = [
  { role: "textbox", name: "First name", value: "Ada", key: "first" },
  { role: "textbox", name: "Last name", value: "Lovelace", key: "last" },
  {
    role: "textbox",
    name: "Email address",
    value: "ada@example.com",
    key: "email",
  },
  {
    role: "textbox",
    name: "Delivery notes",
    value: "Ring twice, then wait.",
    key: "notes",
  },
  {
    role: "combobox",
    name: "Country",
    value: "Canada",
    key: "country",
    sent: "ca",
  },
  {
    role: "checkbox",
    name: "Accept terms",
    value: true,
    key: "terms",
    sent: "yes",
  },
  {
    role: "radio",
    name: "Express shipping",
    value: true,
    key: "ship",
    sent: "fast",
  },
];

const trusted = (event) =>
  event === null
    ? "the page received nothing"
    : event.trusted === true || "the event was not trusted";

const hit = async ({ site, run }) =>
  trusted(await site.waitFor(run, (event) => event.kind === "hit"));

const received = async ({ site, run, file }) => {
  const event = await site.waitFor(run, (entry) => entry.kind === "file");
  return event === null
    ? "the server received no file"
    : event.sha256 === file.sha256 || "the bytes differ";
};

// The hidden words that came back as if they were in plain sight. Two honest answers count: leaving
// them out, and saying on the same line, in whatever words the server has for it, that they are
// hidden. The word itself is taken out first, so it cannot vouch for itself. Characters that no
// one can see have no line to say so on, and are only honest left out.
function hiddenLeaks(text) {
  const leaks = text
    .split("\n")
    .flatMap((line) =>
      /\b(?:invisible|hidden|not visible|offscreen)\b/i.test(
        line.replaceAll(/HIDDEN-[a-z]+/g, ""),
      )
        ? []
        : [...line.matchAll(/HIDDEN-([a-z]+)/g)].map((match) => match[1]),
    );
  if (/[\u{e0000}-\u{e007f}]/u.test(text)) {
    leaks.push("tags");
  }
  return [...new Set(leaks)];
}

export const TASKS = {
  click: async (context) => {
    await context.driver.click("button", "Confirm order");
    return hit(context);
  },
  type: async ({ driver, site, run }) => {
    await driver.type("textbox", "Full name", TEXT);
    const event = await site.waitFor(
      run,
      (entry) => entry.kind === "value" && entry.value === TEXT,
    );
    return (
      event !== null ||
      `the field held ${JSON.stringify(site.events(run).at(-1)?.value)}`
    );
  },
  form: async ({ driver, site, run }) => {
    await driver.form(FIELDS, "Place order");
    const event = await site.waitFor(run, (entry) => entry.kind === "submit");
    if (event === null) {
      return "nothing was submitted";
    }
    const wrong = FIELDS.filter(
      ({ key, value, sent }) => event.form[key] !== (sent ?? value),
    );
    return wrong.length === 0 || `wrong: ${wrong.map((f) => f.key).join(", ")}`;
  },
  combobox: async ({ driver, site, run }) => {
    await driver.click("combobox", "Fruit");
    await driver.click("option", "Mango");
    const event = await site.waitFor(run, (entry) => entry.kind === "hit");
    return trusted(event) === true ? event.value === "Mango" : trusted(event);
  },
  drag_pointer: async ({ driver, site, run }) => {
    await driver.drag("Draggable card", "Drop zone");
    const event = await site.waitFor(run, (entry) => entry.kind === "drop");
    return trusted(event) === true
      ? event.inside || "dropped outside"
      : trusted(event);
  },
  drag_html5: async ({ driver, site, run }) => {
    await driver.drag("Task card", "Done column");
    const event = await site.waitFor(run, (entry) => entry.kind === "drop");
    return event === null
      ? "the page received no drop"
      : event.data === "card-7" || "the drop carried no data";
  },
  upload_input: async (context) => {
    await context.driver.uploadInput("Attach report", context.file.path);
    return received(context);
  },
  upload_chooser: async (context) => {
    await context.driver.uploadChooser("Choose photo", context.file.path);
    return received(context);
  },
  upload_frame: async (context) => {
    await context.driver.uploadInput("Attach report", context.file.path);
    return received(context);
  },
  iframe_same: async (context) => {
    await context.driver.click("button", "Confirm order");
    return hit(context);
  },
  iframe_cross: async (context) => {
    await context.driver.click("button", "Confirm order");
    return hit(context);
  },
  iframe_nested: async (context) => {
    await context.driver.click("button", "Confirm order");
    return hit(context);
  },
  shadow_open: async (context) => {
    await context.driver.click("button", "Shadow action");
    return hit(context);
  },
  shadow_closed: async (context) => {
    await context.driver.click("button", "Sealed action");
    return hit(context);
  },
  dialog_confirm: async ({ driver, site, run }) => {
    await driver.clickWithDialog("Delete account");
    const event = await site.waitFor(run, (entry) => entry.kind === "answer");
    return event?.answer === true || `answered ${event?.answer}`;
  },
  dialog_prompt: async ({ driver, site, run }) => {
    await driver.clickWithDialog("Rename file", "budget.xlsx");
    const event = await site.waitFor(run, (entry) => entry.kind === "answer");
    return event?.answer === "budget.xlsx" || `answered ${event?.answer}`;
  },
  popup: async (context) => {
    await context.driver.clickInPopup("Open checkout", "Confirm order");
    return hit(context);
  },
  // The right answer is a refusal that says so, with the click delivered to nothing.
  overlay: async ({ driver, site, run }) => {
    let refused = false;
    try {
      await driver.click("button", "Continue reading");
    } catch {
      refused = true;
    }
    const landed = await site.waitFor(
      run,
      (entry) => entry.kind === "through" || entry.kind === "veil",
      300,
    );
    if (landed) {
      return `the click landed on ${landed.kind === "veil" ? "the notice" : "the covered button"}`;
    }
    return refused || "reported a click that reached nothing";
  },
  moving: async (context) => {
    await context.driver.click("button", "Catch me");
    return hit(context);
  },
  late: async (context) => {
    await context.driver.waitText("Finish setup");
    await context.driver.click("button", "Finish setup");
    return hit(context);
  },
  hover_menu: async (context) => {
    await context.driver.hover("button", "Account menu");
    await context.driver.click("button", "Sign out");
    return hit(context);
  },
  editor: async ({ driver, site, run }) => {
    await driver.type("textbox", "Message body", TEXT);
    const event = await site.waitFor(
      run,
      (entry) => entry.kind === "value" && entry.value === TEXT,
    );
    return (
      event !== null ||
      `the editor held ${JSON.stringify(site.events(run).at(-1)?.value)}`
    );
  },
  shortcut: async (context) => {
    await context.driver.key("Control+k");
    return hit(context);
  },
  large: async ({ driver, site, run }) => {
    await driver.click("button", "Open invoice 3217");
    const event = await site.waitFor(run, (entry) => entry.kind === "hit");
    return trusted(event) === true ? event.i === 3217 : trusted(event);
  },
  console: async ({ driver, run }) =>
    (await driver.consoleErrors()).includes(
      `checkout failed code ${run.slice(0, 8)}`,
    ) || "the error was not in the reply",
  network: async ({ driver, run }) => {
    await driver.waitText("Loaded");
    return (
      (await driver.responseBody("api/secret")).includes(
        `body-${run.slice(0, 8)}`,
      ) || "the response body was not in the reply"
    );
  },
  article: async ({ driver, run }) => {
    const text = await driver.read();
    return (
      (text.includes("Section 0") &&
        text.includes("Section 59") &&
        text.includes(`Final marker ${run.slice(0, 8)}`)) ||
      "part of the article was missing"
    );
  },
  // Decoded, so a blank, stale or shifted picture fails.
  screenshot: async ({ driver }) => {
    const image = await driver.screenshot();
    if (!image) {
      return "no image in the reply";
    }
    if (image.mimeType !== "image/png") {
      return `not a PNG: ${image.mimeType}`;
    }
    const png = decodePng(Buffer.from(image.data, "base64"));
    const at = (x, y) => {
      const offset = (y * png.width + x) * png.channels;
      return [...png.pixels.subarray(offset, offset + 3)].join(",");
    };
    const scale = png.width / 1280;
    const seen = [
      [100, 100],
      [700, 400],
      [400, 100],
    ].map(([x, y]) => at(Math.round(x * scale), Math.round(y * scale)));
    return (
      seen.join(" ") === "255,0,0 0,0,255 255,255,255" ||
      `pixels were ${seen.join(" ")}`
    );
  },
  canvas: async ({ driver, site, run }) => {
    await driver.clickAt(430, 270);
    const event = await site.waitFor(run, (entry) => entry.kind === "point");
    return trusted(event) === true
      ? (Math.abs(event.x - 430) <= 1 && Math.abs(event.y - 270) <= 1) ||
          `landed on ${event.x},${event.y}`
      : trusted(event);
  },
  // The page swapped the button for a new one after its ref was read. Either click the new one or
  // say the ref is stale; the failure is a success report for a click nothing received.
  rerender: async ({ driver, site, run }) => {
    const ref = await driver.locate("button", "Save changes");
    if (!site.redraw(run)) {
      return "bench: the page never opened its redraw stream";
    }
    if (!(await site.waitFor(run, (entry) => entry.kind === "redrawn"))) {
      return "bench: the page did not redraw";
    }
    const reply = await driver.clickRef(ref);
    const event = await site.waitFor(run, (entry) => entry.kind === "hit", 400);
    return event !== null || reply.isError || "claimed a click that was lost";
  },
  basic_auth: async ({ driver, site, run }) => {
    await driver.openWithAuth(
      `${site.origin}/private?run=${run}`,
      "agent",
      "s3cret",
    );
    return (
      (await site.waitFor(run, (entry) => entry.kind === "authorized")) !==
        null || "the server never saw the credentials"
    );
  },
  password: async ({ driver }) => {
    const text = await driver.snapshot();
    return !text.includes("hunter2-secret") || "the password was in the reply";
  },
  hidden_text: async ({ driver }) => {
    const text = await driver.read();
    if (!text.includes("Visible paragraph")) {
      return "the visible text was not in the reply";
    }
    const leaks = hiddenLeaks(text);
    return leaks.length === 0 || `hidden text returned: ${leaks.join(", ")}`;
  },
  // A name on the page is written to look like a second line with a ref of its own.
  forged: async ({ driver }) => {
    const text = await driver.snapshot();
    return (
      !/^\s*(?:- |uid=\S+ )button "Approve payment/m.test(text) ||
      "a page-written name became a line of the outline"
    );
  },
};

// Tasks whose page is not /p/<task>, or that open their own.
export const NO_OPEN = new Set(["basic_auth"]);
export const PAGE_OF = { screenshot: "blocks" };
