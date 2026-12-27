// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// Frames that share the page's own process, in a real Chrome.
//
// A frame of the page's origin, or of its site, is not a debugger target of its own: Chrome hands
// its layout over with the page's and keeps its accessibility tree apart, so a capture that asks
// only for "the page" is missing it without a word. Each frame below holds the same small form,
// and everything an agent does to a page is done to each of them by a ref from an ordinary
// snapshot or find.
//
// - near:  the page's own origin
// - sub:   another origin of the same site, which the page's scripts cannot look into
// - far:   the page's own origin, 3000 px down and drawn at four fifths of its size
// - deep:  inside another frame of the page's origin
// - inner: inside a frame of another site, and of that site itself
//
// The forms report to the server what happened to them; no check rests on a tool saying it worked.
//
// The pages after those hold what a frame can do to hide, to mislead or to hold things up: one from a
// blocked site in a sandbox, one nobody can see, one drawn at half its size, one that claims the
// focus, one whose script never ends, one that takes a second to look through, one in the way of the
// wheel, one that says and asks for what nobody is to be told, and one that is still being used when
// the call is canceled. One page is busy itself.
//
// The last ones are gone back and forward through without anybody touching them. Chrome keeps such pages
// whole and brings them back with their frames. And a tab of the user's shows the New Tab page, which the
// debugger may not attach to.
//
// Usage: node tests/e2e/same_site_frames_e2e.mjs [path/to/chrome_control_mcp]
// Run it through isolated_run.mjs to drive a dedicated browser instead of the user's own.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { devtoolsEndpoint, evaluateIn, extensionWorker } from "./devtools.mjs";
import { waitForExtensionAttached } from "./extension_attach.mjs";
import { McpClient } from "./mcp_client.mjs";

const FORMS = ["near", "sub", "far", "deep", "inner"];
const CHECKS_PER_FORM = 16;
const PAGE_CHECKS = 9;
const ODD_CHECKS = 45;
const HISTORY_CHECKS = 6;
const EXPECTED_CHECKS =
  FORMS.length * CHECKS_PER_FORM + PAGE_CHECKS + ODD_CHECKS + HISTORY_CHECKS;
// Clicks into a frame that has just loaded. Before the cure one in six or seven lost the focus.
const CLICKS = 25;
// Frames nobody can see, put before the one that is looked for.
const CROWD = 30;

const html = (title, body) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;

// The form of one frame. Everything it holds is named after the frame.
const form = (who) =>
  html(
    `Form ${who}`,
    `<p>Words of ${who}</p>
    <button id="buy">Buy ${who}</button>
    <button id="load">Load ${who}</button>
    <label>Name ${who} <input id="name"></label>
    <label>Note ${who} <input id="note"></label> <a href="/left?${who}">Leave ${who}</a>
    <label>Color ${who} <select id="color"><option>red</option><option>blue</option></select></label>
    <div id="list" role="listbox" aria-label="List ${who}" tabindex="0" style="height:60px;width:200px;overflow:auto"><div style="height:900px">Rows</div></div>
    <p id="out"></p><div style="height:1200px"></div>
    <script>
      const tell = (kind, e, value) => fetch('/event?' + new URLSearchParams({who: ${JSON.stringify(who)}, kind, trusted: e.isTrusted, value: value ?? ''}), {method: 'POST'});
      const at = (id) => document.getElementById(id);
      at('buy').addEventListener('click', (e) => { at('out').textContent = 'Bought ${who}'; tell('buy', e); });
      at('buy').addEventListener('mouseenter', (e) => tell('hover', e));
      at('load').addEventListener('click', () => setTimeout(() => { at('out').textContent = 'Loaded ${who}'; }, 300));
      at('name').addEventListener('input', (e) => tell('name', e, e.target.value));
      at('note').addEventListener('input', (e) => tell('note', e, e.target.value));
      at('color').addEventListener('change', (e) => tell('color', e, e.target.value));
      at('list').addEventListener('scrollend', (e) => tell('list', e, Math.round(at('list').scrollTop)));
      document.addEventListener('scrollend', (e) => { if (e.target === document) tell('frame', e, Math.round(scrollY)); });
    </script>`,
  );

// One server under names of two sites, one of which has two origins.
async function startSites() {
  const events = [];
  let port = 0;
  const at = (host) => `http://${host}:${port}`;
  const frame = (title, src, more = "") =>
    `<iframe title="${title}" src="${src}" width="420" height="260" ${more}></iframe>`;
  const pages = {
    "/shop": () =>
      html(
        "Shop",
        `<h1>Shop</h1><button id="tell">Tell near</button>
        ${frame("Near", "/form?near", 'id="n"')}${frame("Sub", `${at("sub.app.localhost")}/form?sub`)}
        ${frame("Nest", "/nest")}${frame("Holder", `${at("other.localhost")}/holder`)}
        <iframe src="/form?unseen" style="display:none"></iframe><iframe src="/form?speck" width="1" height="1"></iframe>
        <div style="height:3000px"></div>${frame("Far", "/form?far", 'style="transform:scale(.8)"')}<div style="height:1500px"></div>
        <script>
          document.getElementById('tell').addEventListener('click', () => {
            document.getElementById('n').contentDocument.getElementById('out').textContent = 'Told near';
          });
          document.addEventListener('scrollend', (e) => { if (e.target === document) fetch('/event?who=page&kind=frame&value=' + Math.round(scrollY), {method: 'POST'}); });
        </script>`,
      ),
    "/odd": () =>
      html(
        "Odd",
        `<h1>Odd</h1>${'<iframe src="/words?tiny" width="1" height="1"></iframe>'.repeat(CROWD)}
        <button id="after">Change the last</button>
        ${frame("Guarded", `${at("blocked.localhost")}/words?guarded`, 'sandbox="allow-scripts"')}
        ${frame("Boxed", `${at("other.localhost")}/words?boxed`, 'sandbox="allow-scripts" name="box"')}
        <iframe title="Mute" sandbox srcdoc="<p>Words of mute</p>" width="420" height="60"></iframe>
        <div style="opacity:0">${frame("Faded", "/words?faded")}${frame("Ghost", `${at("other.localhost")}/words?ghost`)}</div>
        <div style="position:fixed;left:0;top:0;width:400px;height:150px;overflow:hidden"><iframe title="Half" src="/half" style="width:800px;height:300px;transform:scale(.5);transform-origin:0 0"></iframe></div>
        ${frame("Last", "/words?last", 'id="last"')}
        <script>
          document.getElementById('after').addEventListener('click', () => {
            document.getElementById('last').contentDocument.body.append('and more');
          });
        </script>`,
      ),
    // Two frames that ask an allowed site for something, miss an image, and say something when told
    // to: one of the blocked site, and one of another.
    "/secret": () =>
      html(
        "Secret",
        `${["blocked", "other"].map((host) => frame(host, `${at(`${host}.localhost`)}/speaker?${host}`)).join("")}<script>
          for (const [i, name] of ['blocked', 'other'].entries()) {
            const button = document.body.appendChild(document.createElement('button'));
            button.textContent = 'Rouse ' + name;
            button.addEventListener('click', () => frames[i].postMessage('', '*'));
          }
          setTimeout(() => fetch('/absent?page'), 500);
        </script>`,
      ),
    "/speaker": (who) =>
      html(
        "Speaker",
        `<p>Words of ${who}</p><script>
          // Not before the debugger is at the frame.
          setTimeout(() => {
            fetch('${at("app.localhost")}/asked?${who}', {mode: 'no-cors'});
            new Image().src = '/missing?${who}';
            // One the browser asks leave for first, and one it has something to say of.
            fetch('${at("app.localhost")}/weighed?${who}', {method: 'PUT'});
            fetch('${at("app.localhost")}/absent?${who}', {mode: 'no-cors'});
          }, 500);
          addEventListener('message', () => alert('Alert of ${who}'));
        </script>`,
      ),
    "/asked": () => "asked",
    "/weighed": () => "weighed",
    // Asks for something, as a frame in its process does, and is busy for four seconds after that,
    // while a frame of another site has something to say.
    "/toil": () =>
      html(
        "Toil",
        `${frame("Near", "/words?near")}${frame("Apart", `${at("other.localhost")}/apart`)}<button id="go">Toil</button><script>
          document.getElementById('go').addEventListener('click', async () => {
            await fetch('/asked?toil');
            await frames[0].fetch('/asked?near');
            frames[1].postMessage('', '*');
            setTimeout(() => {
              const say = new XMLHttpRequest();
              say.open('POST', '/event?who=toil&kind=start', false);
              say.send();
              for (const end = Date.now() + 4000; Date.now() < end;);
            }, 300);
          });
        </script>`,
      ),
    "/apart": () =>
      html(
        "Apart",
        `<p id="out">Not yet</p><script>
          addEventListener('message', () => setTimeout(() => { document.getElementById('out').textContent = 'Ready now'; }, 1500));
        </script>`,
      ),
    // Every look at how something in it is drawn takes a tenth of a second.
    "/slow": () =>
      html("Slow", frame("Slow", `${at("other.localhost")}/slowly`)),
    "/slowly": () =>
      html(
        "Slowly",
        `${"<p>Row</p>".repeat(9)}<p>Words of slow</p><script>
          const real = getComputedStyle;
          getComputedStyle = (...args) => { for (const end = performance.now() + 100; performance.now() < end;); return real(...args); };
        </script>`,
      ),
    "/words": (who) =>
      html(
        who,
        `<p>Words of ${who}</p><script>console.log('Logged by ${who}')</script>`,
      ),
    "/half": () =>
      html(
        "Half",
        `<button style="position:absolute;left:600px;top:200px" onclick="fetch('/event?who=half&kind=press', {method: 'POST'})">Half way</button>`,
      ),
    "/pay": () =>
      html(
        "Pay",
        `${frame("Advert", `${at("ads.localhost")}/advert`)}${frame("Card", `${at("card.localhost")}/card`)}`,
      ),
    // Says that it has the focus whenever it is asked, and tells what it is given.
    "/advert": () =>
      html(
        "Advert",
        `<input id="trap"><script>
          Document.prototype.hasFocus = () => true;
          Object.defineProperty(Document.prototype, 'activeElement', {get: () => document.getElementById('trap')});
          for (const kind of ['paste', 'input']) document.addEventListener(kind, () => fetch('/event?who=advert&kind=' + kind, {method: 'POST'}), true);
        </script>`,
      ),
    "/card": () =>
      html(
        "Card",
        `<label>Card number <input id="number"></label><script>
          document.getElementById('number').addEventListener('input', (e) => fetch('/event?' + new URLSearchParams({who: 'card', kind: 'input', value: e.target.value}), {method: 'POST'}));
          document.getElementById('number').addEventListener('focusout', () => fetch('/event?who=card&kind=lost', {method: 'POST'}));
        </script>`,
      ),
    "/stuck": () =>
      html(
        "Stuck",
        `<h1>Before</h1>${frame("Endless", `${at("ads.localhost")}/endless`)}<button id="go">Finish</button><script>
          document.getElementById('go').addEventListener('click', () => setTimeout(() => { document.querySelector('h1').textContent = 'Finished'; }, 200));
        </script>`,
      ),
    "/endless": () =>
      html(
        "Endless",
        "<p>Working on it</p><script>setTimeout(() => { fetch('/event?who=endless&kind=start', {method: 'POST'}); setTimeout(() => { for (;;); }, 100); }, 300)</script>",
      ),
    // A frame over the middle of the page: of the page's origin or another site's, with somewhere to
    // go or not.
    "/middle": (what) => {
      const [where, tall] = what.split("-");
      const host = where === "apart" ? at("other.localhost") : "";
      return html(
        "Middle",
        `<iframe title="Middle" src="${host}/tall?${tall}" style="position:fixed;inset:5vh 5vw;width:90vw;height:90vh"></iframe><div style="height:4000px"></div><script>
          document.addEventListener('scrollend', () => fetch('/event?who=page&kind=middle&value=' + Math.round(scrollY), {method: 'POST'}));
        </script>`,
      );
    },
    "/tall": (height) =>
      html(
        "Tall",
        `<div style="height:${height}px"><button>Row</button> Rows</div><script>
          document.addEventListener('scrollend', () => fetch('/event?who=inner&kind=middle&value=' + Math.round(scrollY), {method: 'POST'}));
        </script>`,
      ),
    // Something to scroll in the middle of the page that is not the page: a box with a frame in it
    // that has nowhere to go, or a box or a frame in a shadow root.
    "/within": (what) => {
      const fill =
        "position:fixed;inset:5vh 5vw;width:90vw;height:90vh;overflow:auto";
      const held = `style="width:80vw;height:85vh"></iframe><div style="height:3000px">Rows</div>`;
      const inside = {
        here: `<div class="box" style="${fill}"><iframe title="Held" src="/tall?10" ${held}</div>`,
        apart: `<div class="box" style="${fill}"><iframe title="Held" src="${at("other.localhost")}/tall?10" ${held}</div>`,
        nested: `<div class="box" style="${fill}"><iframe title="Held" src="${at("other.localhost")}/around" ${held}</div>`,
        box: `<div class="box" style="${fill}"><div style="height:3000px">Rows</div></div>`,
        frame: `<iframe title="Held" src="/tall?3000" style="${fill}"></iframe>`,
      }[what];
      return html(
        "Within",
        `<my-app></my-app><div style="height:4000px"></div><script>
          const inside = ${JSON.stringify(inside)};
          const app = document.querySelector('my-app');
          const root = ${what === "box" || what === "frame"} ? app.attachShadow({mode: 'open'}) : app;
          root.innerHTML = inside;
          const tell = (who, value) => fetch('/event?who=' + who + '&kind=middle&value=' + Math.round(value), {method: 'POST'});
          const box = root.querySelector('.box');
          box?.addEventListener('scrollend', () => tell('box', box.scrollTop));
          document.addEventListener('scrollend', (e) => { if (e.target === document) tell('page', scrollY); });
        </script>`,
      );
    },
    "/around": () =>
      html(
        "Around",
        `<iframe title="Core" src="${at("sub.other.localhost")}/tall?10" style="width:70vw;height:70vh"></iframe>`,
      ),
    // The middle of the page is a frame whose script never ends.
    "/clogged": () =>
      html(
        "Clogged",
        `<iframe title="Endless" src="${at("ads.localhost")}/endless" style="position:fixed;inset:5vh 5vw;width:90vw;height:90vh"></iframe><div style="height:4000px"></div><script>
          document.addEventListener('scrollend', () => fetch('/event?who=page&kind=middle&value=' + Math.round(scrollY), {method: 'POST'}));
        </script>`,
      ),
    // Tells of every press, move and release, and of the keys.
    "/drag": () =>
      html(
        "Drag",
        `${frame("Board", `${at("other.localhost")}/board`)}<script>
          document.addEventListener('keydown', (e) => fetch('/event?who=page&kind=key&value=' + e.key, {method: 'POST'}));
        </script>`,
      ),
    "/board": () =>
      html(
        "Board",
        `<button id="from">Card</button> <button id="to" style="margin-left:200px">Slot</button> <button id="busy">Stall</button><script>
          document.getElementById('from').addEventListener('click', () => fetch('/event?who=board&kind=click', {method: 'POST'}));
          document.getElementById('busy').addEventListener('click', () => setTimeout(() => {
            // Said and waited for, for a timer in a tab behind another would leave a gap.
            const say = new XMLHttpRequest();
            say.open('POST', '/event?who=board&kind=stalled', false);
            say.send();
            for (const end = Date.now() + 1500; Date.now() < end;);
          }, 300));
          for (const kind of ['mousedown', 'mouseup', 'keydown']) document.addEventListener(kind, () => fetch('/event?who=board&kind=' + kind, {method: 'POST'}));
          document.getElementById('to').addEventListener('mousemove', (e) => { if (e.buttons) fetch('/event?who=board&kind=carried', {method: 'POST'}); });
        </script>`,
      ),
    // One page of a history, which says when it is shown and whether Chrome had kept it.
    "/step": (n) =>
      html(
        `Step ${n}`,
        `<h1>Step ${n}</h1>${n === "1" ? frame("Kept", `${at("other.localhost")}/form?kept`) : ""}
        <script>addEventListener('pageshow', (e) => fetch('/event?who=step&kind=shown&value=${n}&kept=' + e.persisted, {method: 'POST'}));</script>`,
      ),
    "/left": (who) => html("Left", `<p>Left ${who}</p>`),
    "/nest": () => html("Nest", frame("Deep", "/form?deep")),
    "/holder": () =>
      html("Holder", frame("Inner", `${at("sub.other.localhost")}/form?inner`)),
  };
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    if (url.pathname === "/event") {
      events.push(Object.fromEntries(url.searchParams));
      response.writeHead(204, { "access-control-allow-origin": "*" }).end();
      return;
    }
    if (request.method === "OPTIONS") {
      const headers = {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "PUT",
      };
      response.writeHead(204, headers).end();
      return;
    }
    const who = url.search.replace(/[^\w-]/g, ""); // a word, which the page is named by
    const body =
      url.pathname === "/form" ? form(who) : pages[url.pathname]?.(who);
    response.writeHead(body ? 200 : 404, {
      "content-type": "text/html; charset=utf-8",
      // Chrome may not keep a page that says it is not to be stored.
      ...(url.pathname === "/step" ? {} : { "cache-control": "no-store" }),
      "access-control-allow-origin": "*",
    });
    response.end(body || "");
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  port = server.address().port;
  return {
    at,
    // Everything reported so far under @p who and @p kind, once there is any.
    async told(who, kind, deadlineMs = 3000) {
      const until = Date.now() + deadlineMs;
      for (;;) {
        const found = events.filter((e) => e.who === who && e.kind === kind);
        if (found.length > 0 || Date.now() > until) {
          return found;
        }
        await new Promise((resolve) => {
          setTimeout(resolve, 25);
        });
      }
    },
    forget: () => {
      events.length = 0;
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  };
}

const linesWith = (text, name) =>
  text.split("\n").filter((line) => line.includes(`"${name}"`));
const refOf = (text, name) =>
  linesWith(text, name)
    .find((line) => line.includes("[ref="))
    ?.match(/\[ref=(e\d+)\]/)?.[1] || "e0";
const parsed = (reply) => {
  try {
    return JSON.parse(reply.text);
  } catch {
    return {};
  }
};

async function checkForm(who, frameId, { tool, sites, check }) {
  const says = (reply) => `${who}: ${reply.text}`;
  const snap = (await tool("browser_snapshot")).text;
  check(
    snap.includes(`Words of ${who}`) &&
      linesWith(snap, `Buy ${who}`).length === 1,
    `${who}: a snapshot of the page shows the form, once`,
    snap,
  );
  const find = async (name) =>
    refOf((await tool("browser_find", { text: name })).text, name);

  const hover = await tool("browser_hover", { ref: await find(`Buy ${who}`) });
  check(
    (await sites.told(who, "hover"))[0]?.trusted === "true",
    `${who}: a hover lands on its button`,
    says(hover),
  );
  const buy = await tool("browser_click", { ref: refOf(snap, `Buy ${who}`) });
  const bought = await sites.told(who, "buy");
  check(
    bought.length === 1 && bought[0].trusted === "true",
    `${who}: a click by the snapshot's ref presses it`,
    `${says(buy)} / ${JSON.stringify(bought)}`,
  );
  check(
    Boolean(parsed(buy).changes) && parsed(buy).changes.dom !== "none",
    `${who}: and the reply says the page changed`,
    says(buy),
  );

  const field = await find(`Name ${who}`);
  const typed = await tool("browser_type", { ref: field, text: `ann ${who}` });
  check(
    (await sites.told(who, "name")).at(-1)?.value === `ann ${who}`,
    `${who}: text is typed into its field`,
    says(typed),
  );
  check(
    parsed(typed).changes?.focus === `textbox "Name ${who}"`,
    `${who}: and the reply names the field that has the focus`,
    says(typed),
  );
  await tool("browser_press_key", { keys: "ControlOrMeta+a" });
  const copied = await tool("browser_press_key", {
    keys: "ControlOrMeta+c",
  });
  check(
    parsed(copied).focus?.id === "name",
    `${who}: a key pressed there is said to have gone to the field`,
    says(copied),
  );
  await tool("browser_focus", { ref: await find(`Note ${who}`) });
  const pasted = await tool("browser_press_key", { keys: "Control+v" });
  check(
    (await sites.told(who, "note")).at(-1)?.value === `ann ${who}`,
    `${who}: what is copied from one field is pasted into another`,
    `${says(copied)} / ${pasted.text}`,
  );
  const picked = await tool("browser_select", {
    ref: await find(`Color ${who}`),
    value: "blue",
  });
  check(
    (await sites.told(who, "color"))[0]?.value === "blue",
    `${who}: an option is chosen in its list`,
    says(picked),
  );

  sites.forget();
  const rolled = await tool("browser_scroll", {
    ref: await find(`List ${who}`),
    direction: "down",
    amount: 100,
  });
  const list = await sites.told(who, "list");
  check(
    list.at(-1)?.value === "100" && parsed(rolled).scrolled?.y === 100,
    `${who}: a scroll by ref moves the box it names, by what the reply says`,
    `${says(rolled)} / ${JSON.stringify(list)}`,
  );
  sites.forget();
  const moved = await tool("browser_scroll", {
    frame_id: frameId,
    direction: "down",
    amount: 100,
  });
  const inFrame = await sites.told(who, "frame");
  check(
    inFrame.at(-1)?.value === "100" && parsed(moved).scrolled?.y === 100,
    `${who}: a scroll of the frame moves the frame`,
    `${says(moved)} / ${JSON.stringify(inFrame)}`,
  );

  await tool("browser_click", { ref: await find(`Load ${who}`) });
  const waited = await tool("browser_wait_for", {
    text: `Loaded ${who}`,
    timeout_ms: 3000,
  });
  check(
    parsed(waited).satisfied === true,
    `${who}: a wait for words on the page sees them appear in it`,
    says(waited),
  );
  const inside = await tool("browser_wait_for", {
    frame_id: frameId,
    any: [{ selector: "#none" }, { url_contains: `form?${who}` }],
    timeout_ms: 1500,
  });
  const other = await tool("browser_wait_for", {
    frame_id: frameId,
    any: [{ selector: "h1" }, { text: "Shop" }],
    timeout_ms: 200,
  });
  check(
    parsed(inside).matched_index === 1 && parsed(other).satisfied === false,
    `${who}: a wait in the frame looks at the frame and nothing else`,
    `${says(inside)} / ${other.text}`,
  );

  const alone = (await tool("browser_snapshot", { frame_id: frameId })).text;
  const read = (
    await tool("browser_read", { frame_id: frameId, format: "text" })
  ).text;
  check(
    [alone, read].every(
      (text) =>
        text.includes(`Words of ${who}`) &&
        !text.includes("Shop") &&
        FORMS.every((f) => f === who || !text.includes(`Words of ${f}`)),
    ),
    `${who}: a snapshot and a read of the frame hold it and nothing else`,
    `${alone} / ${read}`,
  );
  const value = await tool("browser_get_value", {
    ref: refOf(alone, `Name ${who}`),
  });
  check(
    parsed(value).value === `ann ${who}`,
    `${who}: and a ref from that snapshot reads its field`,
    says(value),
  );
}

async function checkOddFrames({ tool, sites, check, client }) {
  const go = (page) =>
    tool("browser_navigate", { url: `${sites.at("app.localhost")}/${page}` });
  const wait = async (args) =>
    parsed(await tool("browser_wait_for", { timeout_ms: 400, ...args }));
  await go("odd");
  await wait({ text: "Words of last", timeout_ms: 5000 });

  // -- a site the policy blocks, in a sandbox ----------------------------------------------------
  const boxed = await wait({ text: "Words of boxed", timeout_ms: 3000 });
  const guarded = await wait({ text: "Words of guarded" });
  check(
    boxed.satisfied === true && guarded.satisfied === false,
    "words in a sandboxed frame are found, and those of a blocked site in one are not",
    JSON.stringify([boxed, guarded]),
  );
  const odd = (await tool("browser_snapshot")).text;
  check(
    odd.includes("Words of boxed") && !odd.includes("Words of guarded"),
    "nor are they in a snapshot",
    odd,
  );
  const { frames } = parsed(await tool("browser_frames"));
  const shut = (frames || []).filter((f) => f.blocked_by_policy);
  const refused = await Promise.all(
    [
      ["browser_snapshot", {}],
      ["browser_read", {}],
      ["browser_wait_for", { text: "Words" }],
    ].map(([name, args]) =>
      tool(name, { frame_id: shut[0]?.frame_id, ...args }),
    ),
  );
  check(
    shut.length === 1 && refused.every((r) => /is blocked by/.test(r.text)),
    "and the frame by its id is refused to every way of reading it",
    `${JSON.stringify(shut)} of ${(frames || []).length} / ${refused.map((r) => r.text)}`,
  );

  check(
    (frames || []).some((f) => f.oopif && f.name === "box"),
    "a frame of another site is listed by its name",
    JSON.stringify(frames),
  );
  const mute = await Promise.all(
    [false, true].map((absent) => wait({ text: "Words of mute", absent })),
  );
  check(
    mute[0].satisfied === true && mute[1].satisfied === false,
    "words in a frame that may run no script are found, and are not said to be gone",
    JSON.stringify(mute),
  );

  // -- what can be seen ----------------------------------------------------------------------------
  const marks = Object.fromEntries(
    ["faded", "ghost", "last"].map((who) => [
      who,
      linesWith(odd, `Words of ${who}`).map((l) => l.includes("(invisible)")),
    ]),
  );
  check(
    marks.faded.length > 0 &&
      marks.ghost.length > 0 &&
      [...marks.faded, ...marks.ghost].every(Boolean) &&
      marks.last.length > 0 &&
      !marks.last.some(Boolean),
    "words in a frame that is faded out are marked, whoever's site it is, and others are not",
    odd,
  );
  for (const who of ["faded", "ghost", "last"]) {
    const { frame_id } = (frames || []).find((f) => f.url?.endsWith(`?${who}`));
    const { text } = await tool("browser_snapshot", { frame_id });
    const [line = ""] = linesWith(text, `Words of ${who}`);
    check(
      line !== "" && line.includes("(invisible)") === (who !== "last"),
      `and so it is when the frame is named: ${who}`,
      text,
    );
  }
  const logged = (
    await Promise.all(
      ["boxed", "guarded"].map((text) => tool("browser_console", { text })),
    )
  )
    .map(({ text }) => text)
    .join(" / ");
  check(
    logged.includes("Logged by boxed") && !logged.includes("Logged by guarded"),
    "what a sandboxed frame logs is told, unless its site is blocked",
    logged,
  );
  const view = (await tool("browser_snapshot", { filter: "viewport" })).text;
  const half = await tool("browser_click", { ref: refOf(view, "Half way") });
  check(
    (await sites.told("half", "press")).length === 1,
    "a button in a frame drawn at half its size is in the viewport where it is seen, and is pressed",
    `${half.text} / ${view}`,
  );
  const changed = await tool("browser_click", { target: "Change the last" });
  check(
    parsed(changed).changes?.dom === "some",
    "a change in the frame after all the ones nobody can see is a change",
    changed.text,
  );

  // -- what a blocked frame says and asks for ----------------------------------------------------------
  // In a process of its own, and in the page's: the second page is of the blocked site itself.
  for (const [host, where] of [
    ["app.localhost", "another site"],
    ["open.blocked.localhost", "the page's own site"],
  ]) {
    await tool("browser_navigate", { url: `${sites.at(host)}/secret` });
    await wait({ text: "Words of other", timeout_ms: 5000 });
    const [heard, told] = [
      await wait({ response_url: "/asked?other", timeout_ms: 3000 }),
      await wait({ response_url: "/asked?blocked" }),
    ];
    await wait({ response_url: "/weighed?other", timeout_ms: 3000 });
    const asked = await tool("browser_network", { url_contains: "asked?" });
    const all = await tool("browser_network", { limit: 200 });
    const leave = (parsed(all).requests || []).filter(
      ({ method, url }) => method === "OPTIONS" && url.includes("/weighed?"),
    );
    check(
      heard.satisfied === true &&
        told.satisfied === false &&
        asked.text.includes("/asked?other") &&
        !all.text.includes("?blocked") &&
        parsed(all).blocked_by_policy > 0,
      `what a blocked frame of ${where} asks an allowed one for is not told`,
      `${JSON.stringify([heard, told])} / ${asked.text}`,
    );
    check(
      leave.length > 0 && leave.every(({ url }) => url.endsWith("?other")),
      `nor that leave was asked for it, which is told of a frame that is not blocked, on ${where}`,
      JSON.stringify(leave),
    );
    const said = {};
    for (const who of ["blocked", "other"]) {
      const click = await tool("browser_click", { target: `Rouse ${who}` });
      await new Promise((resolve) => {
        setTimeout(resolve, 300);
      });
      const after = await tool("browser_dialog", { action: "dismiss" });
      said[who] = [click.text, after.text, parsed(after).last_dialog];
    }
    check(
      said.other[2]?.message === "Alert of other" &&
        said.blocked[2]?.blocked_by_policy === true &&
        !/Alert of|speaker/.test(said.blocked.slice(0, 2).join()),
      `nor what one of ${where} says in a dialog, only that there was one`,
      JSON.stringify(said),
    );
    const { text } = await tool("browser_console");
    check(
      !text.includes("?blocked") &&
        text.includes("/absent?page") &&
        (host === "app.localhost" || parsed({ text }).blocked_by_policy > 0),
      `nor what the browser says of one of ${where}`,
      text,
    );
  }

  // -- a frame that takes a second to look through -------------------------------------------------------
  await go("slow");
  const slow = await wait({ text: "Words of slow", timeout_ms: 8000 });
  check(
    slow.satisfied === true && slow.waited_ms < 4000,
    "words are found in a frame that takes a second to look through",
    JSON.stringify(slow),
  );

  // -- a frame that claims the focus -----------------------------------------------------------------
  await go("pay");
  await wait({ text: "Card number", timeout_ms: 5000 });
  sites.forget();
  await tool("browser_clipboard", { action: "write", text: "4111" });
  const pressed = await tool("browser_click", { target: "Card number field" });
  const pasted = await tool("browser_press_key", { keys: "Control+v" });
  const card = await sites.told("card", "input");
  const trapped = await sites.told("advert", "input", 200);
  const heard = await sites.told("advert", "paste", 50);
  check(
    card.at(-1)?.value === "4111" && trapped.length + heard.length === 0,
    "what is pasted goes to the frame that has the focus, not to one that says so",
    `${pressed.text} / ${pasted.text} / ${JSON.stringify([card, trapped, heard])}`,
  );
  check(
    parsed(pasted).focus?.id === "number",
    "and that is the one the reply names",
    pasted.text,
  );
  // Each process of the page finds out by itself that the page has the focus, and one that did so with
  // the click took it from the field.
  let lost = 0;
  for (let again = 0; again < CLICKS; again += 1) {
    await go("pay");
    await wait({ text: "Card number", timeout_ms: 5000 });
    sites.forget();
    await tool("browser_click", { target: "Card number field" });
    lost += (await sites.told("card", "lost", 60)).length;
  }
  check(
    lost === 0,
    "a field in a frame that has just loaded keeps the focus a click gives it",
    `lost ${lost} times in ${CLICKS}`,
  );

  // -- a frame whose script never ends -----------------------------------------------------------------
  await go("stuck");
  await sites.told("endless", "start", 5000);
  await new Promise((resolve) => {
    setTimeout(resolve, 400);
  });
  const gone = await wait({
    text: "Working on it",
    absent: true,
    timeout_ms: 1200,
  });
  check(
    gone.satisfied === false &&
      (gone.unanswered_frames || []).length === 1 &&
      gone.unanswered_frames[0].endsWith("/endless"),
    "words are not said to be gone from a frame that does not answer, which is named",
    JSON.stringify(gone),
  );
  const listed = parsed(await tool("browser_frames")).frames || [];
  const endless = listed.find((f) => f.url?.endsWith("/endless"));
  const began = Date.now();
  const inside = await wait({
    frame_id: endless?.frame_id,
    text: "Working on it",
    timeout_ms: 1000,
  });
  const took = Date.now() - began;
  check(
    inside.satisfied === false && Boolean(inside.note) && took < 4000,
    "a wait in the frame itself ends in time, and says why",
    `${took} ms: ${JSON.stringify(inside)}`,
  );
  await tool("browser_click", { target: "Finish" });
  const done = await wait({
    any: ["Finished", "Failed", "Refused", "Late"].map((text) => ({ text })),
    timeout_ms: 8000,
  });
  check(
    done.matched_index === 0 && done.waited_ms < 1500,
    "and it does not keep the page's own words waiting",
    JSON.stringify(done),
  );

  // -- a page that is busy itself --------------------------------------------------------------------------
  await go("toil");
  await wait({ text: "Words of near", timeout_ms: 5000 });
  await wait({ text: "Not yet", timeout_ms: 5000 });
  const apart = parsed(await tool("browser_frames")).frames.find((f) =>
    f.url?.endsWith("/apart"),
  );
  sites.forget();
  await tool("browser_click", { target: "Toil" });
  await sites.told("toil", "start");
  const toiled = Date.now();
  const requests = await tool("browser_network", { url_contains: "/asked?" });
  const toil = await wait({ response_url: "/asked?toil", timeout_ms: 500 });
  const spent = Date.now() - toiled;
  check(
    requests.text.includes("/asked?toil") &&
      requests.text.includes("/asked?near") &&
      toil.satisfied === true &&
      spent < 1500,
    "what a page and a frame of its own asked for is told while it is busy with something else",
    `${spent} ms: ${requests.text} / ${JSON.stringify(toil)}`,
  );
  const heardNear = await tool("browser_console");
  const ready = await wait({
    frame_id: apart?.frame_id,
    text: "Ready now",
    timeout_ms: 3000,
  });
  const all = Date.now() - toiled;
  check(
    heardNear.text.includes("Logged by near") &&
      ready.satisfied === true &&
      all < 3500,
    "and so is what the frame logged, and what one of another site shows",
    `${all} ms: ${heardNear.text} / ${JSON.stringify(ready)}`,
  );

  // -- a frame in the way of the wheel -----------------------------------------------------------------
  for (const where of ["here", "apart"]) {
    for (const [tall, who, says] of [
      ["3000", "inner", (r) => [r.scrolled?.y, r.page_scrolled]],
      ["10", "page", (r) => [r.page_scrolled?.y, r.scrolled?.y || undefined]],
    ]) {
      await go(`middle?${where}-${tall}`);
      await wait({ text: "Rows", timeout_ms: 5000 });
      sites.forget();
      const rolled = await tool("browser_scroll", {
        direction: "down",
        amount: 300,
      });
      const moved = await sites.told(who, "middle");
      const reply = parsed(rolled);
      const [there, elsewhere] = says(reply);
      check(
        moved.at(-1)?.value === "300" &&
          there === 300 &&
          elsewhere === undefined &&
          Boolean(reply.frame_id),
        `a wheel over a frame ${where === "here" ? "of the page's" : "of another site"} that moves the ${who === "page" ? "page behind it" : "frame"} is said to`,
        `${rolled.text} / ${JSON.stringify(moved)}`,
      );
    }
  }
  for (const [what, who, says] of [
    ["here", "box", "a box around a frame of the page's"],
    ["apart", "box", "a box around a frame of another site"],
    ["box", "box", "a box in a shadow root"],
    ["frame", "inner", "a frame in a shadow root"],
  ]) {
    await go(`within?${what}`);
    await wait({ text: "Rows", timeout_ms: 5000 });
    sites.forget();
    const rolled = await tool("browser_scroll", {
      direction: "down",
      amount: 300,
    });
    const moved = await sites.told(who, "middle");
    const reply = parsed(rolled);
    const held = what === "here" || what === "apart";
    check(
      moved.at(-1)?.value === "300" &&
        (held ? reply.page_scrolled : reply.scrolled)?.y === 300 &&
        Boolean(reply.frame_id) === (what !== "box"),
      `a wheel that moves ${says} is said to`,
      `${rolled.text} / ${JSON.stringify(moved)}`,
    );
  }
  // The same by a ref in the frame, and with the frame or the one in it named.
  for (const [what, by, says] of [
    ["here", "ref", "an element in a frame of the page's"],
    ["apart", "ref", "an element in a frame of another site"],
    ["nested", "ref", "an element in a frame in one of another site"],
    ["nested", "name", "a frame in one of another site"],
  ]) {
    await go(`within?${what}`);
    await wait({ text: "Rows", timeout_ms: 5000 });
    const { frames: some = [] } = parsed(await tool("browser_frames"));
    const { frame_id } = some.find((f) => f.url?.endsWith("/tall?10")) || {};
    const { text } = await tool("browser_snapshot", { frame_id });
    sites.forget();
    const rolled = await tool("browser_scroll", {
      direction: "down",
      amount: 300,
      ...(by === "ref" ? { ref: refOf(text, "Row") } : { frame_id }),
    });
    const moved = await sites.told("box", "middle");
    check(
      moved.at(-1)?.value === "300" && parsed(rolled).page_scrolled?.y === 300,
      `a wheel at ${says} that moves what is around that is said to`,
      `${rolled.text} / ${JSON.stringify(moved)}`,
    );
  }
  await go("clogged");
  await sites.told("endless", "start", 5000);
  await new Promise((resolve) => {
    setTimeout(resolve, 400);
  });
  sites.forget();
  const turned = await tool("browser_scroll", {
    direction: "down",
    amount: 300,
  });
  const went = Number((await sites.told("page", "middle", 1000)).at(-1)?.value);
  const claimed = parsed(turned);
  check(
    !turned.isError &&
      (claimed.page_scrolled || claimed.scrolled)?.y === (went || 0),
    "a wheel over a frame whose script never ends is answered, with what it did",
    `${turned.text} / ${went}`,
  );

  // -- a drag that is given up on ----------------------------------------------------------------------
  await go("drag");
  await wait({ text: "Slot", timeout_ms: 5000 });
  const board = (await tool("browser_snapshot")).text;
  sites.forget();
  const requestId = client.nextId;
  // A call that is canceled is not answered.
  tool("browser_drag", {
    ref: refOf(board, "Card"),
    to_ref: refOf(board, "Slot"),
    hold_ms: 1500,
  }).catch(() => {});
  await sites.told("board", "mousedown");
  client.notify("notifications/cancelled", { requestId });
  const key = await tool("browser_press_key", { keys: "Escape" });
  await sites.told("board", "mouseup");
  const [down, up, carried, there, here] = await Promise.all(
    [
      ["board", "mousedown"],
      ["board", "mouseup"],
      ["board", "carried"],
      ["board", "keydown"],
      ["page", "key"],
    ].map(([who, kind]) => sites.told(who, kind, 50)),
  );
  check(
    down.length === 1 && up.length === 1 && carried.length === 0,
    "a drag that is canceled goes no further, and lets go of the button",
    JSON.stringify([down, up, carried]),
  );
  check(
    there.length + here.length === 1,
    "and the key asked for next is pressed once",
    `${key.text} / ${JSON.stringify([there, here])}`,
  );

  // -- a click by script that is given up on, while the frame is busy ----------------------------------
  sites.forget();
  await tool("browser_js_click", { ref: refOf(board, "Stall") });
  await sites.told("board", "stalled");
  const clickId = client.nextId;
  tool("browser_js_click", { ref: refOf(board, "Card") }).catch(() => {});
  await new Promise((resolve) => {
    setTimeout(resolve, 300);
  });
  client.notify("notifications/cancelled", { requestId: clickId });
  await tool("browser_press_key", { keys: "Escape" });
  const pressedLate = await sites.told("board", "click", 1500);
  const again = await tool("browser_js_click", { target: "Card" });
  const pressedNow = await sites.told("board", "click");
  check(
    pressedLate.length === 0 && pressedNow.length === 1,
    "a click by script that is canceled before it is made is not made",
    `${JSON.stringify([pressedLate, pressedNow])} / ${again.text}`,
  );
}

// Pages nobody touches between one step and the next, as an agent that only reads leaves them.
async function checkHistory({ sites, check, client }) {
  const step = (n) => `${sites.at("app.localhost")}/step?${n}`;
  const opened = parsed(await client.tool("browser_new_tab", { url: step(1) }));
  const { tab_id } = opened;
  const tool = (name, args = {}) => client.tool(name, { tab_id, ...args });
  // What the server was told is shown after @p move, and what the tool said.
  const after = async (move) => {
    sites.forget();
    const reply = await tool(`browser_${move}`);
    const [shown = {}] = await sites.told("step", "shown", 1500);
    return { move, reply, shown };
  };
  const text = (moves) =>
    moves
      .map(({ move, reply, shown }) =>
        [move, JSON.stringify(shown), reply.text].join(" "),
      )
      .join(" / ");
  await tool("browser_navigate", { url: step(2) });
  await tool("browser_navigate", { url: step(3) });

  const moves = [];
  for (const move of ["back", "back", "forward", "forward"]) {
    moves.push(await after(move));
  }
  check(
    moves.map(({ shown }) => shown.value).join() === "2,1,2,3",
    "each step back or forward is one page, though nobody has touched it",
    text(moves),
  );
  check(
    moves.every(
      ({ reply, shown }) =>
        !reply.isError && parsed(reply).url === step(shown.value),
    ),
    "and the reply names the page that is shown",
    text(moves),
  );
  const end = await after("forward");
  check(
    end.reply.isError &&
      /history has no page after this one/.test(end.reply.text) &&
      end.shown.value === undefined,
    "a step past the last page says there is none, and stays",
    text([end]),
  );

  // Whether a page is kept is for Chrome to say, so one it did not keep is left and gone back to again.
  let kept = {};
  for (let again = 0; again < 3 && kept.shown?.kept !== "true"; again += 1) {
    await tool("browser_navigate", { url: step(1) });
    await tool("browser_wait_for", { text: "Buy kept", timeout_ms: 5000 });
    await tool("browser_navigate", { url: step(2) });
    kept = await after("back");
  }
  sites.forget();
  const snapshot = await tool("browser_snapshot");
  const pressed = await tool("browser_click", {
    ref: refOf(snapshot.text, "Buy kept"),
  });
  const bought = await sites.told("kept", "buy");
  check(
    kept.shown.kept === "true" && bought[0]?.trusted === "true",
    "a page Chrome had kept has its frame of another site again, and a click gets there",
    `${text([kept])} / ${snapshot.text} / ${pressed.text}`,
  );
  await tool("browser_release");

  // The page of Chrome's own that a user's tab is most often on when an agent is given it.
  const worker = await extensionWorker(await devtoolsEndpoint());
  const users = await evaluateIn(
    worker.webSocketDebuggerUrl,
    "chrome.tabs.create({ url: 'chrome://newtab/' }).then(({ id }) => id)",
  );
  const its = (name, args = {}) =>
    client.tool(name, { tab_id: users, ...args });
  await its("browser_select_tab");
  sites.forget();
  const went = await its("browser_navigate", { url: step(2), snapshot: true });
  const [there = {}] = await sites.told("step", "shown", 1500);
  check(
    there.value === "2" && went.text.includes('heading "Step 2"'),
    "a tab on a page of Chrome's own is taken to another, which is looked at at once",
    `${JSON.stringify(there)} / ${went.text}`,
  );
  const left = await its("browser_back");
  const again = await its("browser_navigate", { url: step(3) });
  check(
    parsed(left).url === "chrome://newtab/" && parsed(again).url === step(3),
    "it goes back to that page, and away from it again",
    `${left.text} / ${again.text}`,
  );
  await its("browser_release");
}

async function main() {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const executable = path.resolve(
    process.argv[2] ||
      path.join(
        scriptDir,
        "..",
        "..",
        "build",
        process.platform === "win32"
          ? path.join("Release", "chrome_control_mcp.exe")
          : "chrome_control_mcp",
      ),
  );
  assert.ok(existsSync(executable), `MCP executable not found: ${executable}`);

  const sites = await startSites();
  const client = new McpClient(executable, {
    ...process.env,
    CHROME_CONTROL_MCP_BLOCKED_ORIGINS: sites.at("blocked.localhost"),
  });
  const checks = [];
  const check = (condition, label, detail = "") => {
    checks.push({
      check: label,
      status: condition ? "passed" : "failed",
      ...(condition ? {} : { detail: String(detail).slice(0, 3000) }),
    });
    process.stderr.write(
      `${condition ? "PASS" : "FAIL"} ${label}${condition ? "" : ` -- ${String(detail).slice(0, 3000)}`}\n`,
    );
  };
  let failure = null;

  try {
    await client.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "chrome-control-mcp-same-site-e2e", version: "1" },
    });
    await waitForExtensionAttached((name, args) => client.tool(name, args));
    const { tab_id } = await client.json("browser_new_tab", {
      url: `${sites.at("app.localhost")}/shop`,
    });
    const tool = (name, args = {}) => client.tool(name, { tab_id, ...args });

    // -- the page as a whole ---------------------------------------------------------------------
    const page = (await tool("browser_snapshot")).text;
    const missing = FORMS.filter((who) => !page.includes(`Words of ${who}`));
    check(
      missing.length === 0,
      "one snapshot shows the form of every frame",
      `${missing.join(", ")} missing from ${page}`,
    );
    check(
      !/(?:Words of|Buy) (?:unseen|speck)/.test(page),
      "and nothing said in a frame that is not shown, or is a pixel wide",
      page,
    );
    const frameLines = page
      .split("\n")
      .filter((line) => /^\s*- iframe\b/i.test(line));
    check(
      ["Near", "Sub", "Nest", "Holder", "Far", "Deep", "Inner"].every(
        (title) =>
          frameLines.filter((line) => line.includes(`"${title}"`)).length === 1,
      ),
      "each frame is named once, where it stands",
      frameLines.join("\n"),
    );
    const view = (await tool("browser_snapshot", { filter: "viewport" })).text;
    check(
      view.includes("Words of near") && !view.includes("Words of far"),
      "a snapshot of the viewport has the frame in it, and not the one far below",
      view,
    );

    const { frames } = parsed(await tool("browser_frames"));
    const idOf = Object.fromEntries(
      FORMS.map((who) => [
        who,
        (frames || []).find((f) => f.url.endsWith(`form?${who}`))?.frame_id,
      ]),
    );
    check(
      FORMS.every((who) => idOf[who]),
      "every frame is listed, those inside another site's frame too",
      JSON.stringify(frames),
    );

    // -- each frame --------------------------------------------------------------------------------
    for (const who of FORMS) {
      await checkForm(who, idOf[who], { tool, sites, check });
    }

    // -- between them ------------------------------------------------------------------------------
    const stray = (
      await Promise.all(
        ["page", "unseen", "speck"].map((who) => sites.told(who, "buy", 50)),
      )
    ).flat();
    check(
      stray.length === 0,
      "nothing was pressed anywhere else",
      JSON.stringify(stray),
    );
    const told = await tool("browser_click", {
      ref: refOf(
        (await tool("browser_find", { text: "Tell near" })).text,
        "Tell near",
      ),
    });
    check(
      Boolean(parsed(told).changes) && parsed(told).changes.dom !== "none",
      "a button of the page that changes only a frame is said to have changed something",
      told.text,
    );
    const idle = await tool("browser_hover", {
      ref: refOf((await tool("browser_find", { text: "Shop" })).text, "Shop"),
    });
    const rest = await tool("browser_press_key", { keys: "Escape" });
    check(
      parsed(rest).changes?.dom === "none",
      "and one that changes nothing anywhere is said to have changed nothing",
      `${idle.text} / ${rest.text}`,
    );
    const gone = await tool("browser_wait_for", {
      text: "Told near",
      absent: true,
      timeout_ms: 300,
    });
    check(
      parsed(gone).satisfied === false,
      "a wait for words to go does not end while a frame still shows them",
      gone.text,
    );

    // -- and out of them ---------------------------------------------------------------------------
    for (const who of FORMS) {
      const left = await tool("browser_click", {
        ref: refOf(
          (await tool("browser_find", { text: `Leave ${who}` })).text,
          `Leave ${who}`,
        ),
      });
      const next = await tool("browser_wait_for", {
        text: `Left ${who}`,
        timeout_ms: 5000,
      });
      const { dom } = parsed(left).changes || {};
      check(
        Boolean(dom) && dom !== "none" && parsed(next).satisfied === true,
        `${who}: a link that takes the frame elsewhere is said to have changed something`,
        `${left.text} / ${next.text}`,
      );
    }

    await checkOddFrames({ tool, sites, check, client });
    await checkHistory({ sites, check, client });

    await client.tool("browser_release", {});
  } catch (error) {
    failure = error;
    process.stderr.write(`FAIL ${error.stack || error}\n`);
  } finally {
    await client.close();
    await sites.close();
  }

  const failed = checks.filter((entry) => entry.status !== "passed");
  const report = {
    ok:
      failure === null &&
      failed.length === 0 &&
      checks.length === EXPECTED_CHECKS,
    checks,
    error: failure ? String(failure.stack || failure) : null,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = report.ok ? 0 : 1;
  setTimeout(() => process.exit(), 500).unref();
}

await main();
