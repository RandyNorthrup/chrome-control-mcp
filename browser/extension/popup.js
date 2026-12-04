// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// Toolbar popup showing connected MCP sessions, held tab counts, managed policy status,
// per-session Release controls, and global Pause/Resume toggle.

function sendPopupMessage(payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(payload, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(response);
    });
  });
}

function renderStatus(status) {
  const pill = document.getElementById("state-pill");
  const pauseBtn = document.getElementById("toggle-pause");
  const releaseAllBtn = document.getElementById("release-all");
  const policyEl = document.getElementById("policy");
  const listEl = document.getElementById("sessions");
  const summaryEl = document.getElementById("summary");

  const paused = Boolean(status && status.paused);
  pill.textContent = paused ? "Paused" : "Active";
  pill.className = "pill " + (paused ? "paused" : "active");
  pauseBtn.textContent = paused ? "Resume" : "Pause";

  const mp = status && status.managedPolicy;
  if (mp && (mp.active || mp.disableUpdates)) {
    const bits = [];
    if (mp.allowedCount > 0) {
      bits.push(`${mp.allowedCount} allowed origin rule(s)`);
    }
    if (mp.blockedCount > 0) {
      bits.push(`${mp.blockedCount} blocked origin rule(s)`);
    }
    if (mp.disableUpdates) {
      bits.push("updates disabled");
    }
    policyEl.textContent = "Managed policy: " + bits.join(", ");
    policyEl.hidden = false;
  } else {
    policyEl.hidden = true;
  }

  const sessions = Array.isArray(status && status.sessions)
    ? status.sessions
    : [];
  const totalTabs = sessions.reduce((acc, s) => acc + (s.tabs || 0), 0);
  releaseAllBtn.disabled = totalTabs === 0;
  summaryEl.textContent =
    sessions.length === 0
      ? "No clients"
      : `${sessions.length} client${sessions.length === 1 ? "" : "s"}, ${totalTabs} tab${totalTabs === 1 ? "" : "s"}`;

  listEl.textContent = "";
  if (sessions.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = paused
      ? "Bridge is paused. Click Resume to allow MCP clients to reconnect."
      : "No MCP clients are connected to this Chrome profile.";
    listEl.appendChild(empty);
    return;
  }

  for (const s of sessions) {
    const card = document.createElement("div");
    card.className = "session";

    const meta = document.createElement("div");
    meta.className = "session-meta";
    const title = document.createElement("div");
    title.className = "session-title";
    title.textContent = s.label || "MCP session";
    const sub = document.createElement("div");
    sub.className = "session-sub";
    const tabLabel = `${s.tabs || 0} held tab${s.tabs === 1 ? "" : "s"}`;
    sub.textContent = s.idle ? `${tabLabel} (idle)` : tabLabel;
    meta.appendChild(title);
    meta.appendChild(sub);

    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "Release";
    btn.disabled = !(s.tabs > 0);
    btn.addEventListener("click", async () => {
      try {
        await sendPopupMessage({
          type: "chrome_control_mcp.popupReleaseSession",
          sessionKey: s.key,
        });
        await refresh();
      } catch (e) {
        showError(e);
      }
    });

    card.appendChild(meta);
    card.appendChild(btn);
    listEl.appendChild(card);
  }
}

function showError(err) {
  const el = document.getElementById("error");
  if (el) {
    el.textContent = String(err && err.message ? err.message : err || "");
  }
}

async function refresh() {
  showError("");
  const status = await sendPopupMessage({
    type: "chrome_control_mcp.popupStatus",
  });
  renderStatus(status);
}

function wirePopup() {
  document
    .getElementById("toggle-pause")
    .addEventListener("click", async () => {
      try {
        await sendPopupMessage({ type: "chrome_control_mcp.popupTogglePause" });
        await refresh();
      } catch (e) {
        showError(e);
      }
    });
  document.getElementById("release-all").addEventListener("click", async () => {
    try {
      await sendPopupMessage({ type: "chrome_control_mcp.popupReleaseAll" });
      await refresh();
    } catch (e) {
      showError(e);
    }
  });
  document.getElementById("options-link").addEventListener("click", (ev) => {
    ev.preventDefault();
    if (
      chrome.runtime &&
      typeof chrome.runtime.openOptionsPage === "function"
    ) {
      chrome.runtime.openOptionsPage();
    }
  });
  refresh().catch(showError);
}

if (
  typeof document !== "undefined" &&
  document.getElementById("toggle-pause")
) {
  wirePopup();
}
