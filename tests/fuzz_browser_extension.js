// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT
//
// Property-based fuzz tests for security-critical pure parsers in the Chrome
// extension service worker using fast-check.

import assert from "node:assert/strict";
import { test } from "node:test";
import * as fc from "fast-check";

import { loadWorker } from "./extension_harness.mjs";

const EXPORTED = [
  "normalizeUrl",
  "originsMatch",
  "validateRelativeDownloadFilename",
  "groupUpdateFrom",
  "base64ToBytes",
  "bytesToBase64",
  "pngSize",
  "boundedText",
  "boundedMs",
  "boundedCount",
  "GROUP_COLORS",
];

const worker = loadWorker(EXPORTED);

test("fuzz: normalizeUrl only ever admits clean http(s) URLs with a host", async () => {
  await fc.assert(
    fc.property(fc.string({ maxLength: 256 }), (raw) => {
      const normalized = worker.normalizeUrl(raw);
      if (normalized === null) {
        return;
      }
      assert.equal(typeof normalized, "string");
      // eslint-disable-next-line no-control-regex
      assert.equal(/[\u0000-\u001f\u007f\s]/.test(normalized), false);
      const parsed = new URL(normalized);
      assert.ok(parsed.protocol === "http:" || parsed.protocol === "https:");
      assert.ok(parsed.hostname.length > 0);
    }),
    { numRuns: 400 },
  );
});

test("fuzz: originsMatch is symmetric and never matches opaque origins", async () => {
  const opaqueArb = fc.constantFrom(
    "about:blank",
    "data:text/html,hi",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "null",
    "",
  );
  await fc.assert(
    fc.property(opaqueArb, fc.string({ maxLength: 128 }), (opaque, other) => {
      assert.equal(worker.originsMatch(opaque, opaque), false);
      assert.equal(worker.originsMatch(opaque, other), false);
      assert.equal(worker.originsMatch(other, opaque), false);
    }),
    { numRuns: 200 },
  );

  await fc.assert(
    fc.property(
      fc.string({ maxLength: 128 }),
      fc.string({ maxLength: 128 }),
      (a, b) => {
        assert.equal(worker.originsMatch(a, b), worker.originsMatch(b, a));
      },
    ),
    { numRuns: 400 },
  );
});

test("fuzz: validateRelativeDownloadFilename rejects unsafe paths and control chars", async () => {
  const windowsReserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
  await fc.assert(
    fc.property(fc.string({ maxLength: 160 }), (candidate) => {
      let accepted;
      try {
        accepted = worker.validateRelativeDownloadFilename(
          candidate,
          "browser_download",
        );
      } catch {
        return;
      }
      assert.equal(accepted, candidate);
      assert.equal(/^([a-zA-Z]:|\\|\/)/.test(accepted), false);
      assert.equal(/(\\|\/)$/.test(accepted), false);
      assert.equal(accepted.includes(".."), false);
      assert.equal(accepted.includes(":"), false);
      // eslint-disable-next-line no-control-regex
      assert.equal(/[\u0000-\u001f\u007f]/.test(accepted), false);
      for (const segment of accepted.split(/[\\/]/)) {
        assert.ok(segment.length > 0);
        assert.notEqual(segment, ".");
        assert.notEqual(segment, "..");
        assert.equal(windowsReserved.test(segment), false);
      }
    }),
    { numRuns: 400 },
  );
});

test("fuzz: groupUpdateFrom sanitizes titles and enforces color allowlist", async () => {
  await fc.assert(
    fc.property(
      fc.record({
        title: fc.option(fc.string({ maxLength: 128 }), { nil: undefined }),
        color: fc.option(fc.string({ maxLength: 32 }), { nil: undefined }),
      }),
      (args) => {
        let result;
        try {
          result = worker.groupUpdateFrom(args);
        } catch {
          assert.equal(typeof args.color, "string");
          assert.equal(worker.GROUP_COLORS.has(args.color), false);
          return;
        }
        if (result.title !== undefined) {
          assert.ok(result.title.length > 0 && result.title.length <= 64);
        }
        if (result.color !== undefined) {
          assert.equal(worker.GROUP_COLORS.has(result.color), true);
        }
      },
    ),
    { numRuns: 300 },
  );
});

test("fuzz: base64ToBytes and bytesToBase64 round-trip arbitrary payloads", async () => {
  await fc.assert(
    fc.property(fc.uint8Array({ maxLength: 512 }), (bytes) => {
      const encoded = worker.bytesToBase64(bytes);
      const decoded = worker.base64ToBytes(encoded);
      assert.deepEqual(Array.from(decoded), Array.from(bytes));
    }),
    { numRuns: 300 },
  );
});

test("fuzz: pngSize handles arbitrary byte buffers safely", async () => {
  await fc.assert(
    fc.property(fc.uint8Array({ maxLength: 128 }), (bytes) => {
      const size = worker.pngSize(bytes);
      if (size !== null) {
        assert.ok(Number.isInteger(size.width) && size.width >= 0);
        assert.ok(Number.isInteger(size.height) && size.height >= 0);
      }
    }),
    { numRuns: 300 },
  );
});
