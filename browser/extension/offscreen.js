// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// The recorder host.
//
// MediaRecorder needs a DOM and the service worker has none, so encoding runs
// here. Chrome allows exactly ONE offscreen document per extension, which means
// this single page serves every assistant session the worker holds -- so it
// keeps a map of recorders keyed by session, and every message names the
// session it is for. There is no "current" recording: a value that meant "the
// one being recorded" would be wrong the moment a second session started one.
//
// Frames arrive as base64 JPEG from CDP Page.startScreencast rather than from
// chrome.tabCapture, which cannot be used here: tabCapture requires the
// activeTab grant, and that comes only from a user invoking the extension on
// that tab. An agent-driven start has no such invocation. Screencast needs no
// gesture and no permission this extension does not already hold, at the cost
// of video only -- no audio -- and whatever frame pacing CDP delivers.

const recorders = new Map();
// Cap accumulated encoded video bytes so a long or runaway recording cannot OOM
// the offscreen document or exceed Chrome's data: URL / download ceiling.
const MAX_RECORDING_BYTES = 40 * 1024 * 1024;

function releaseCanvas(canvas) {
  if (canvas) {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function recorderOptions() {
  if (typeof MediaRecorder.isTypeSupported === "function") {
    for (const mimeType of [
      "video/webm;codecs=vp9",
      "video/webm;codecs=vp8",
      "video/webm",
    ]) {
      if (MediaRecorder.isTypeSupported(mimeType)) {
        return { mimeType };
      }
    }
    return undefined;
  }
  return { mimeType: "video/webm" };
}

async function frameBlob(data) {
  if (typeof atob === "function") {
    const raw = atob(String(data || ""));
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) {
      bytes[i] = raw.charCodeAt(i);
    }
    return new Blob([bytes], { type: "image/jpeg" });
  }
  return (await fetch("data:image/jpeg;base64," + data)).blob();
}

// A recording that produced no frame at all has nothing to encode. Reporting a
// zero-byte file as a video would be worse than failing.
function finish(entry, resolve) {
  const chunks = entry.chunks;
  entry.chunks = [];
  releaseCanvas(entry.canvas);
  if (entry.exceededLimit) {
    resolve({
      ok: false,
      error: "The recording exceeded the 40 MiB size limit.",
    });
    return;
  }
  if (entry.error) {
    resolve({ ok: false, error: entry.error });
    return;
  }
  const blob = new Blob(chunks, { type: "video/webm" });
  if (blob.size === 0) {
    resolve({ ok: false, error: "The recording captured no frames." });
    return;
  }
  const reader = new FileReader();
  // A blob: URL created here would be revoked when this document is torn down,
  // which can happen before the download finishes. A data: URL carries the
  // bytes, so the download owns them.
  reader.onload = () =>
    resolve({ ok: true, url: String(reader.result), bytes: blob.size });
  reader.onerror = () =>
    resolve({ ok: false, error: "The recording could not be read back." });
  reader.readAsDataURL(blob);
}

function startRecording(message) {
  if (recorders.has(message.session)) {
    return { ok: false, error: "already recording" };
  }
  // A DOM canvas, not an OffscreenCanvas: captureStream() is defined on
  // HTMLCanvasElement and does not exist on OffscreenCanvas, so an
  // OffscreenCanvas here fails with "canvas.captureStream is not a function"
  // the first time a recording starts. Having a DOM is the whole reason this
  // document exists -- the service worker has none -- so use it.
  const canvas = document.createElement("canvas");
  canvas.width = message.width || 1280;
  canvas.height = message.height || 800;
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) {
    releaseCanvas(canvas);
    return { ok: false, error: "2D canvas context unavailable" };
  }
  const stream = canvas.captureStream(message.fps || 10);
  let recorder;
  try {
    const options = recorderOptions();
    recorder = options
      ? new MediaRecorder(stream, options)
      : new MediaRecorder(stream);
  } catch (e) {
    for (const track of stream.getTracks()) {
      track.stop();
    }
    releaseCanvas(canvas);
    throw e;
  }
  const entry = {
    canvas,
    context,
    stream,
    recorder,
    chunks: [],
    bytes: 0,
    frames: 0,
    error: null,
    exceededLimit: false,
  };
  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) {
      if (entry.bytes + event.data.size > MAX_RECORDING_BYTES) {
        entry.exceededLimit = true;
        try {
          if (recorder.state !== "inactive") {
            recorder.stop();
          }
        } catch (_e) {
          // Recorder already stopping or inactive.
        }
        return;
      }
      entry.bytes += event.data.size;
      entry.chunks.push(event.data);
    }
  };
  recorder.onerror = (event) => {
    entry.error = String(
      (event && event.error && event.error.message) || "MediaRecorder failed.",
    );
  };
  try {
    recorder.start(250);
  } catch (e) {
    recorder.ondataavailable = null;
    recorder.onerror = null;
    for (const track of stream.getTracks()) {
      track.stop();
    }
    releaseCanvas(canvas);
    throw e;
  }
  recorders.set(message.session, entry);
  return { ok: true };
}

async function drawFrame(message) {
  const entry = recorders.get(message.session);
  if (!entry) {
    return { ok: false, error: "not recording" };
  }
  if (entry.exceededLimit) {
    return {
      ok: false,
      error: "The recording exceeded the 40 MiB size limit.",
    };
  }
  const bitmap = await createImageBitmap(await frameBlob(message.data));
  try {
    if (recorders.get(message.session) !== entry) {
      return { ok: false, error: "not recording" };
    }
    if (!bitmap.width || !bitmap.height) {
      return { ok: false, error: "empty frame" };
    }
    // The page can change size mid-recording. Resizing the canvas would restart
    // the encoder's stream, so the frame is fitted into the canvas it started
    // with instead -- the video keeps one resolution throughout -- and keeps its
    // own shape, on black, rather than being stretched to the canvas's.
    const { width, height } = entry.canvas;
    const scale = Math.min(width / bitmap.width, height / bitmap.height);
    const drawnWidth = Math.round(bitmap.width * scale);
    const drawnHeight = Math.round(bitmap.height * scale);
    if (drawnWidth !== width || drawnHeight !== height) {
      entry.context.fillStyle = "#000";
      entry.context.fillRect(0, 0, width, height);
    }
    entry.context.drawImage(
      bitmap,
      Math.floor((width - drawnWidth) / 2),
      Math.floor((height - drawnHeight) / 2),
      drawnWidth,
      drawnHeight,
    );
    const videoTrack =
      entry.stream && typeof entry.stream.getVideoTracks === "function"
        ? entry.stream.getVideoTracks()[0]
        : null;
    if (videoTrack && typeof videoTrack.requestFrame === "function") {
      try {
        videoTrack.requestFrame();
      } catch (_e) {
        // Some mock or platform tracks do not expose requestFrame().
      }
    }
    entry.frames += 1;
    return { ok: true, frames: entry.frames };
  } finally {
    bitmap.close();
  }
}

function stopRecording(message) {
  const entry = recorders.get(message.session);
  if (!entry) {
    return Promise.resolve({ ok: false, error: "not recording" });
  }
  recorders.delete(message.session);
  return new Promise((resolve) => {
    let settled = false;
    const complete = () => {
      if (settled) {
        return;
      }
      settled = true;
      entry.recorder.ondataavailable = null;
      entry.recorder.onstop = null;
      entry.recorder.onerror = null;
      for (const track of entry.stream.getTracks()) {
        track.stop();
      }
      finish(entry, resolve);
    };
    entry.recorder.onstop = complete;
    // A recorder that never started cannot be stopped; treat it as an empty
    // recording rather than leaving the caller waiting on an event that will
    // not arrive.
    if (entry.recorder.state === "inactive") {
      complete();
      return;
    }
    const stopNow = () => {
      try {
        if (entry.recorder.state === "inactive") {
          complete();
          return;
        }
        entry.recorder.stop();
      } catch (e) {
        entry.error = entry.error || String((e && e.message) || e);
        complete();
      }
    };
    if (
      entry.frames > 0 &&
      entry.chunks.length === 0 &&
      entry.recorder.state === "recording"
    ) {
      // Headless software encoders (e.g. VP9 on macOS without a display link) can buffer a single
      // frame until a second frame timestamp arrives. Re-stamp the last canvas image once so the
      // encoder flushes a complete WebM cluster on stop.
      try {
        entry.context.drawImage(entry.canvas, 0, 0);
        const videoTrack =
          entry.stream && typeof entry.stream.getVideoTracks === "function"
            ? entry.stream.getVideoTracks()[0]
            : null;
        if (videoTrack && typeof videoTrack.requestFrame === "function") {
          videoTrack.requestFrame();
        }
      } catch (_e) {
        // Fall through to stopNow.
      }
      setTimeout(stopNow, 120);
      return;
    }
    stopNow();
  });
}

// Discard without producing a file. This is what a session dying mid-recording
// gets: the encoder is released and the partial bytes are dropped, because a
// truncated file reported as a finished video is worse than no file.
function discardRecording(message) {
  const entry = recorders.get(message.session);
  if (!entry) {
    return { ok: true, discarded: false };
  }
  recorders.delete(message.session);
  entry.recorder.ondataavailable = null;
  entry.recorder.onstop = null;
  entry.recorder.onerror = null;
  try {
    if (entry.recorder.state !== "inactive") {
      entry.recorder.stop();
    }
  } catch (_e) {
    // Already stopped; the tracks below are what actually matter.
  }
  for (const track of entry.stream.getTracks()) {
    track.stop();
  }
  entry.chunks.length = 0;
  releaseCanvas(entry.canvas);
  return { ok: true, discarded: true };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (
    !message ||
    message.target !== "chrome_control_mcp.offscreen" ||
    (sender &&
      ((chrome.runtime.id && sender.id !== chrome.runtime.id) || sender.tab))
  ) {
    return false;
  }
  const answer = (value) => sendResponse(value);
  try {
    switch (message.type) {
      case "record.start":
        answer(startRecording(message));
        return false;
      case "record.frame":
        drawFrame(message).then(answer, (e) =>
          answer({ ok: false, error: String((e && e.message) || e) }),
        );
        return true;
      case "record.stop":
        stopRecording(message).then(answer, (e) =>
          answer({ ok: false, error: String((e && e.message) || e) }),
        );
        return true;
      case "record.discard":
        answer(discardRecording(message));
        return false;
      default:
        answer({ ok: false, error: "unknown offscreen message" });
        return false;
    }
  } catch (e) {
    answer({ ok: false, error: String((e && e.message) || e) });
    return false;
  }
});
