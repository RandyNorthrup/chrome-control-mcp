// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
// Viewport/zoom coordinate scaling math and binary PNG inspection/reshaping.

import { FULL_PAGE_VIEW_MAX_EDGE_PX, VIEW_MAX_EDGE_PX } from "./constants.js";

// How much a view screenshot of the viewport shrinks the device-pixel capture: to one image pixel
// per CSS pixel, and further if the long edge would pass the cap. Never enlarged. browser_click_at
// and browser_box's screenshot_center use the same factor, so a pixel read off the image is where
// the click lands. The page reports its viewport in whole CSS pixels and Chrome captures a
// fractional one rounded up, up to a CSS pixel past it (measured: a 1706-pixel viewport at 2.25
// captured 3840 device pixels, not 3838.5), so the cap allows for that pixel.
export function viewFactor(vp) {
  const longEdge = Math.max(
    (vp.width + 1) * vp.dpr,
    (vp.height + 1) * vp.dpr,
    1,
  );
  return Math.min(1, 1 / vp.dpr, VIEW_MAX_EDGE_PX / longEdge);
}

// The same for a full-page view, from the size of the capture itself.
export function fullPageViewFactor(dpr, width, height) {
  return Math.min(
    1,
    1 / dpr,
    FULL_PAGE_VIEW_MAX_EDGE_PX / Math.max(width, height, 1),
  );
}

// A zoom's crop in device pixels of the viewport capture, from a region given in view-screenshot
// pixels (factor k), clamped to the image. Null when nothing of it is on the image.
export function zoomCrop(region, k, imageWidth, imageHeight) {
  const left = Math.max(0, Math.floor(region.x / k));
  const top = Math.max(0, Math.floor(region.y / k));
  const right = Math.min(imageWidth, Math.ceil((region.x + region.width) / k));
  const bottom = Math.min(
    imageHeight,
    Math.ceil((region.y + region.height) / k),
  );
  if (right - left < 1 || bottom - top < 1) {
    return null;
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

// The output size of a zoom: the crop's own pixels, shrunk only if its long edge passes the cap.
export function zoomFactor(crop) {
  return Math.min(1, VIEW_MAX_EDGE_PX / Math.max(crop.width, crop.height, 1));
}

export function base64ToBytes(base64) {
  if (typeof Uint8Array.fromBase64 === "function") {
    return Uint8Array.fromBase64(base64);
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function bytesToBase64(bytes) {
  if (typeof bytes.toBase64 === "function") {
    return bytes.toBase64();
  }
  // In slices: String.fromCharCode spread over a whole capture would pass the engine's argument
  // limit.
  let binary = "";
  const slice = 0x8000;
  for (let i = 0; i < bytes.length; i += slice) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + slice));
  }
  return btoa(binary);
}

// The PNG's own size, from its header, or null.
export function pngSize(bytes) {
  if (
    bytes.length < 24 ||
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[12] !== 0x49 ||
    bytes[13] !== 0x48
  ) {
    return null;
  }
  const at = (i) =>
    ((bytes[i] << 24) |
      (bytes[i + 1] << 16) |
      (bytes[i + 2] << 8) |
      bytes[i + 3]) >>>
    0;
  return { width: at(16), height: at(20) };
}

// Crop and shrink a PNG capture, and encode the result as PNG/JPEG/WebP: the worker's own canvas,
// with Chrome's high-quality resampling, so nothing leaves the extension to be resized. crop is in
// the capture's pixels (whole image when null); factor is the output size over the crop's.
export async function reshapePng(
  base64,
  crop,
  factor,
  outputMime = "image/png",
  quality = 0.8,
) {
  // Fast path: on a 1x uncropped PNG capture, only the 24-byte PNG IHDR header
  // (32 base64 chars) is needed to validate and read width/height, avoiding
  // decoding a multi-megabyte screenshot payload.
  if (!crop && factor >= 1 && outputMime === "image/png") {
    const head =
      typeof base64 === "string"
        ? base64.slice(0, 48).replace(/\s+/g, "").slice(0, 32)
        : "";
    const size = pngSize(base64ToBytes(head));
    if (!size) {
      throw new Error("The capture is not a PNG; it could not be resized.");
    }
    return { data: base64, width: size.width, height: size.height };
  }
  const bytes = base64ToBytes(base64);
  const size = pngSize(bytes);
  if (!size) {
    throw new Error("The capture is not a PNG; it could not be resized.");
  }
  const area = crop || { x: 0, y: 0, width: size.width, height: size.height };
  const width = Math.max(1, Math.round(area.width * factor));
  const height = Math.max(1, Math.round(area.height * factor));
  const bitmap = await createImageBitmap(
    new Blob([bytes], { type: "image/png" }),
    area.x,
    area.y,
    area.width,
    area.height,
    { resizeWidth: width, resizeHeight: height, resizeQuality: "high" },
  );
  try {
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    const encodeOpts =
      outputMime === "image/png"
        ? { type: "image/png" }
        : { type: outputMime, quality };
    const blob = await canvas.convertToBlob(encodeOpts);
    const out = new Uint8Array(await blob.arrayBuffer());
    return { data: bytesToBase64(out), width, height };
  } finally {
    bitmap.close();
  }
}

// What the screenshot is for, and which part of the page it shows.
export function screenshotRequest(args) {
  const purpose = args && args.purpose ? String(args.purpose) : "view";
  if (purpose !== "view" && purpose !== "presentation") {
    throw new Error('purpose must be "view" or "presentation".');
  }
  const format =
    args && args.format !== undefined && args.format !== null
      ? String(args.format).toLowerCase()
      : "png";
  if (format !== "png" && format !== "jpeg" && format !== "webp") {
    throw new Error('format must be "png", "jpeg", or "webp".');
  }
  if (purpose === "presentation" && format !== "png") {
    throw new Error('purpose "presentation" requires lossless format "png".');
  }
  let quality = 80;
  if (args && args.quality !== undefined && args.quality !== null) {
    const q = Number(args.quality);
    if (!Number.isInteger(q) || q < 1 || q > 100) {
      throw new Error("quality must be an integer between 1 and 100.");
    }
    quality = q;
  }
  const region = ["x", "y", "width", "height"].filter(
    (key) => args && args[key] !== undefined,
  );
  if (region.length > 0 && region.length < 4) {
    throw new Error(
      "A zoom region needs all of x, y, width and height, in screenshot pixels.",
    );
  }
  const byRef = Boolean(args && typeof args.backendNodeId === "number");
  if (byRef && region.length === 4) {
    throw new Error("Zoom to a ref or to a region, not both.");
  }
  const fullPage = Boolean(args && args.full_page === true);
  if (fullPage && (byRef || region.length === 4)) {
    throw new Error(
      "A zoom is of the viewport; it cannot be combined with full_page.",
    );
  }
  let zoomRegion = null;
  if (region.length === 4) {
    zoomRegion = {
      x: Number(args.x),
      y: Number(args.y),
      width: Number(args.width),
      height: Number(args.height),
    };
    if (
      !Object.values(zoomRegion).every(Number.isFinite) ||
      zoomRegion.x < 0 ||
      zoomRegion.y < 0 ||
      zoomRegion.width < 1 ||
      zoomRegion.height < 1
    ) {
      throw new Error(
        "A zoom region is x, y, width and height in screenshot pixels: x and y at least 0, " +
          "width and height at least 1.",
      );
    }
  }
  return { purpose, fullPage, byRef, zoomRegion, format, quality };
}
