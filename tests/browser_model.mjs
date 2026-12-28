// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
//
// A small model of the browser for driving the service worker in tests: tabs, windows, groups,
// the debugger, and the events Chrome fires, so assertions are about what the user would see.
// Shared by the suites that need a whole browser rather than a single function.

import { loadWorker, makeFakePort, settle } from "./extension_harness.mjs";

export const PROTOCOL = 2;

// The browser as the worker sees it through chrome.*: windows of tabs, tab groups, the debugger,
// and the listeners the worker registers, which the test fires as Chrome would. @p exported and
// @p live are the worker names a suite reads (see loadWorker); @p refuseRemovals is how many
// tabs.remove calls Chrome refuses first, as it does while the user drags a tab; @p cdp answers a
// debugger command (tabId, method, params, sessionId) when it returns anything but undefined. Every
// debugger command is recorded in calls.cdp, with the session it was sent to when that is not the
// page's own. @p overrides adds or replaces chrome.* members by
// dotted name, for a suite that needs one this model does not give (runtime.reload, storage).
// @p sakHost, when true, installs S.A.K.'s native host too: every port the worker opens to it is
// recorded in sakPorts. Without it, that host is not installed. @p sakPolicy is whether an
// administrator's policy turns that host on (by default, whenever it is installed; see loadWorker).
// @p console is the worker's console, and @p globals the names it sees otherwise (see loadWorker).
//
// Windows are the windowIds the tabs carry; windows.getAll and windows.get with populate list
// their tabs in strip order, windows.create opens one with one tab (recorded in
// calls.windowsCreated), and windows.remove closes them (recorded in calls.windowsRemoved).
// Cookies (cookies.getAll, cookies.remove) and site settings (contentSettings.<type>.set) are
// recorded in calls.cookieReads and calls.settings. @p cookies is the profile's cookie jar
// ({ name, domain, value }, a domain with a leading dot sent to every host below it as well), empty
// by default: getAll answers from it as Chrome does, remove takes a cookie out of it (recorded in
// calls.cookieRemovals) and set puts a host-only one in (calls.cookieSets). storage.onChanged is a
// listener a suite fires.
export function fakeBrowser({
  exported,
  live = "",
  refuseRemovals = 0,
  cdp = () => undefined,
  overrides: extra = {},
  sakHost = false,
  sakPolicy = sakHost,
  cookies: jar = [],
  console: sink,
  globals,
} = {}) {
  let removalsRefused = 0;
  const tabs = new Map();
  const groups = new Map();
  const listeners = new Map();
  const attached = new Set();
  const ports = [];
  const sakPorts = [];
  const calls = {
    removed: [],
    ungrouped: [],
    grouped: [],
    connects: 0,
    cdp: [],
    windowsRemoved: [],
    windowsCreated: [],
    cookieReads: [],
    cookieRemovals: [],
    cookieSets: [],
    settings: [],
  };
  let nextTabId = 100;
  let nextGroupId = 500;
  let focusedWindow = { id: 1, focused: true, type: "normal" };

  const on = (name) => ({
    addListener: (fn) => {
      if (!listeners.has(name)) {
        listeners.set(name, []);
      }
      listeners.get(name).push(fn);
    },
    removeListener: (fn) => {
      const fns = listeners.get(name) || [];
      if (fns.includes(fn)) {
        fns.splice(fns.indexOf(fn), 1);
      }
    },
  });
  const fire = (name, ...args) => {
    for (const fn of [...(listeners.get(name) || [])]) {
      fn(...args);
    }
  };
  const copy = (tab) => ({ ...tab });
  // The cookies of the jar Chrome sends to @p url (named @p name, when given): a cookie's domain is
  // the url's host or, written with a leading dot, a domain above it.
  const cookieHost = (url) => new URL(url).hostname.replace(/\.$/, "");
  const cookiesFor = ({ url, name }) => {
    const host = cookieHost(url);
    return jar.filter((c) => {
      const domain = c.domain.replace(/^\./, "").replace(/\.$/, "");
      const sent =
        host === domain ||
        (c.domain.startsWith(".") && host.endsWith("." + domain));
      return sent && (name === undefined || c.name === name);
    });
  };
  const windowTabs = (windowId) =>
    [...tabs.values()]
      .filter((t) => t.windowId === windowId)
      .sort((a, b) => a.index - b.index)
      .map(copy);
  const windowOf = (windowId, populate) => {
    const win = {
      id: windowId,
      focused: windowId === focusedWindow.id && focusedWindow.focused,
      incognito: false,
      type: "normal",
      state: "normal",
    };
    if (populate) {
      win.tabs = windowTabs(windowId);
    }
    return win;
  };

  function addTab(props) {
    const id = props.id ?? nextTabId++;
    const windowId = props.windowId ?? 1;
    const index = [...tabs.values()].filter(
      (t) => t.windowId === windowId,
    ).length;
    const tab = {
      id,
      windowId,
      index,
      active: false,
      pinned: false,
      groupId: -1,
      url: "https://example.test/" + id,
      title: "tab " + id,
      ...props,
    };
    tabs.set(id, tab);
    return tab;
  }

  const overrides = {
    "runtime.connectNative": () => {
      calls.connects += 1;
      const port = makeFakePort();
      ports.push(port);
      return port;
    },
    "runtime.id": "self",
    "tabs.get": (id) =>
      tabs.has(id)
        ? Promise.resolve(copy(tabs.get(id)))
        : Promise.reject(new Error("No tab with id: " + id)),
    "tabs.query": (q = {}) =>
      Promise.resolve(
        [...tabs.values()]
          .filter(
            (t) =>
              (q.windowId === undefined || t.windowId === q.windowId) &&
              (q.groupId === undefined || t.groupId === q.groupId) &&
              (q.active === undefined || t.active === q.active),
          )
          .map(copy),
      ),
    "tabs.create": (props) => {
      const tab = addTab({
        windowId: props.windowId,
        url: props.url,
        active: props.active,
      });
      fire("tabs.onCreated", copy(tab));
      return Promise.resolve(copy(tab));
    },
    "tabs.remove": (ids) => {
      if (removalsRefused < refuseRemovals) {
        removalsRefused += 1;
        return Promise.reject(
          new Error(
            "Tabs cannot be edited right now (user may be dragging a tab).",
          ),
        );
      }
      for (const id of [].concat(ids)) {
        calls.removed.push(id);
        tabs.delete(id);
        attached.delete(id); // Chrome ends the attachment with the tab
        fire("tabs.onRemoved", id, {});
      }
      return Promise.resolve();
    },
    "tabs.group": ({ tabIds, groupId, createProperties }) => {
      let id = groupId;
      if (id === undefined) {
        id = nextGroupId++;
        groups.set(id, {
          id,
          // Chrome puts a group made with no window named in the window of its first tab.
          windowId: createProperties
            ? createProperties.windowId
            : tabs.get(tabIds[0]).windowId,
          title: "",
          color: "grey",
        });
      }
      for (const tabId of tabIds) {
        tabs.get(tabId).groupId = id;
        calls.grouped.push(tabId);
        fire("tabs.onUpdated", tabId, { groupId: id }, copy(tabs.get(tabId)));
      }
      return Promise.resolve(id);
    },
    "tabs.ungroup": (ids) => {
      for (const id of [].concat(ids)) {
        if (tabs.has(id)) {
          tabs.get(id).groupId = -1;
          calls.ungrouped.push(id);
          fire("tabs.onUpdated", id, { groupId: -1 }, copy(tabs.get(id)));
        }
      }
      return Promise.resolve();
    },
    "tabs.update": (id, props) => {
      const tab = tabs.get(id);
      if (props && props.active && tab) {
        for (const other of tabs.values()) {
          if (other.windowId === tab.windowId) {
            other.active = other.id === id;
          }
        }
        fire("tabs.onActivated", { tabId: id, windowId: tab.windowId });
      }
      return Promise.resolve(copy(tab));
    },
    "tabGroups.get": (id) =>
      groups.has(id)
        ? Promise.resolve({ ...groups.get(id) })
        : Promise.reject(new Error("no group")),
    "tabGroups.update": (id, props) => {
      Object.assign(groups.get(id), props);
      return Promise.resolve({ ...groups.get(id) });
    },
    "tabGroups.query": () =>
      Promise.resolve([...groups.values()].map((g) => ({ ...g }))),
    "windows.get": (id, opts) =>
      Promise.resolve(opts && opts.populate ? windowOf(id, true) : { id }),
    "windows.getAll": (opts) =>
      Promise.resolve(
        [...new Set([...tabs.values()].map((t) => t.windowId))]
          .sort((a, b) => a - b)
          .map((id) => windowOf(id, Boolean(opts && opts.populate))),
      ),
    "windows.create": (props) => {
      calls.windowsCreated.push({ ...props });
      const windowId = Math.max(
        0,
        ...[...tabs.values()].map((t) => t.windowId),
      );
      const tab = addTab({
        windowId: windowId + 1,
        url: props.url,
        active: true,
      });
      fire("tabs.onCreated", copy(tab));
      return Promise.resolve(windowOf(tab.windowId, true));
    },
    "windows.remove": (id) => {
      calls.windowsRemoved.push(id);
      for (const tab of [...tabs.values()]) {
        if (tab.windowId === id) {
          tabs.delete(tab.id);
          attached.delete(tab.id);
          fire("tabs.onRemoved", tab.id, {
            windowId: id,
            isWindowClosing: true,
          });
        }
      }
      return Promise.resolve();
    },
    "cookies.getAll": (details) => {
      calls.cookieReads.push(details);
      return Promise.resolve(cookiesFor(details).map((c) => ({ ...c })));
    },
    "cookies.remove": (details) => {
      calls.cookieReads.push(details);
      const found = cookiesFor(details)[0];
      if (!found) {
        return Promise.resolve(null);
      }
      jar.splice(jar.indexOf(found), 1);
      calls.cookieRemovals.push({ ...found });
      return Promise.resolve({ url: details.url, name: details.name });
    },
    "cookies.set": (details) => {
      const cookie = {
        name: details.name,
        value: details.value,
        domain: cookieHost(details.url),
        path: details.path || "/",
      };
      jar.push(cookie);
      calls.cookieSets.push({ ...cookie });
      return Promise.resolve({ ...cookie });
    },
    "windows.getLastFocused": () => Promise.resolve({ ...focusedWindow }),
    "debugger.attach": ({ tabId }) => {
      attached.add(tabId);
      return Promise.resolve();
    },
    "debugger.detach": ({ tabId }) => {
      attached.delete(tabId);
      return Promise.resolve();
    },
    "debugger.sendCommand": ({ tabId, sessionId }, method, params) => {
      calls.cdp.push(
        sessionId
          ? { tabId, sessionId, method, params }
          : { tabId, method, params },
      );
      // Chrome refuses a command by its promise, and never by throwing.
      try {
        const answer = cdp(tabId, method, params, sessionId);
        return Promise.resolve(answer === undefined ? {} : answer);
      } catch (error) {
        return Promise.reject(error);
      }
    },
    "debugger.getTargets": () => Promise.resolve([]),
    "contentSettings.camera.set": (details) => {
      calls.settings.push(details);
      return Promise.resolve();
    },
    "scripting.executeScript": () => Promise.resolve([]),
  };
  for (const name of [
    "tabs.onCreated",
    "tabs.onUpdated",
    "tabs.onRemoved",
    "tabs.onReplaced",
    "tabs.onAttached",
    "tabs.onDetached",
    "tabs.onActivated",
    "debugger.onDetach",
    "debugger.onEvent",
    "webNavigation.onCreatedNavigationTarget",
    "webNavigation.onBeforeNavigate",
    "webNavigation.onCommitted",
    "webNavigation.onDOMContentLoaded",
    "webNavigation.onErrorOccurred",
    "storage.onChanged",
  ]) {
    overrides[name] = on(name);
  }
  Object.assign(overrides, extra);
  const worker = loadWorker(exported, overrides, live, {
    sakHost: sakHost
      ? () => {
          const port = makeFakePort();
          sakPorts.push(port);
          return port;
        }
      : undefined,
    sakPolicy,
    console: sink,
    globals,
  });
  return {
    worker,
    tabs,
    groups,
    attached,
    ports,
    sakPorts,
    calls,
    fire,
    // How many of the worker's listeners are on event @p name.
    listening: (name) => (listeners.get(name) || []).length,
    addTab,
    copy,
    focus: (windowId, focused = true, type = "normal") => {
      focusedWindow = { id: windowId, focused, type };
    },
  };
}

// A browser with the worker attached to one server, ready for commands.
export async function attachedBrowser(server = "100", options = {}) {
  const browser = fakeBrowser(options);
  const port = browser.ports[0];
  port.emit({ type: "bridge_offers", protocol: PROTOCOL, servers: [server] });
  port.emit({ type: "bridge_ready", protocol: PROTOCOL });
  await settle();
  const session = [...browser.worker.sessions][0];
  return { ...browser, port, session };
}

const COMMAND_REPLY_MS = 10000;

// Send one command frame the way the relay does and return the reply the worker posted.
export async function command(port, cmd, args = {}) {
  const id = "c-" + Math.random().toString(36).slice(2);
  const answer = port.next(
    (frame) => frame.id === id && frame.type !== "progress",
    COMMAND_REPLY_MS,
  );
  port.emit({ type: "command", id, cmd, ...args });
  const reply = await answer;
  if (!reply) {
    throw new Error("no reply to " + cmd);
  }
  await settle(); // what the command set going goes on for a little after it
  return reply;
}
