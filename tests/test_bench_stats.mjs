// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// The benchmark's own arithmetic, on numbers whose answer is known beforehand, and the order it works
// in. A benchmark that finds a difference between a thing and itself, adds a failed task to a total, or
// never times a server for one task it fails, says nothing.

import assert from "node:assert/strict";
import { test } from "node:test";

import { runLaunch } from "./bench/schedule.mjs";
import {
  compare,
  generator,
  interval,
  median,
  percentile,
  summarize,
  together,
} from "./bench/stats.mjs";

const times = (list) => new Map(list.map((value, launch) => [launch, value]));

// A long-tailed time in milliseconds, as calls have: most near @p typical, a few far above it.
const sample = (random, typical) =>
  typical * (0.9 + 0.2 * random()) + (random() < 0.1 ? 400 * random() : 0);

// What a launch of four runs records of a server for which @p fails says, by task and how often it has
// run, when it fails.
async function launched(fails, runs = 4) {
  const records = [];
  const tasks = ["a", "b", "c", "bad"];
  const drivers = [];
  const ran = new Map();
  await runLaunch({
    tasks,
    runs,
    random: generator(5),
    start: async (first) => {
      const driver = {
        first,
        closed: 0,
        close: async () => {
          driver.closed += 1;
        },
      };
      drivers.push(driver);
      return driver;
    },
    attempt: async (driver, task) => {
      assert.equal(driver, drivers.at(-1), "a driver that was replaced");
      assert.equal(driver.closed, 0);
      const run = ran.get(task) ?? 0;
      ran.set(task, run + 1);
      return { task, outcome: fails(task, run) ? "failed" : "passed" };
    },
    record: (result) => records.push(result),
  });
  assert.ok(drivers.every(({ closed }) => closed === 1));
  assert.deepEqual(drivers.map(({ first }) => first).indexOf(true, 1), -1);
  return { records, drivers };
}
const timedRuns = (records, task) =>
  records.filter((row) => row.task === task && row.timed).map(({ run }) => run);

test("a server that always fails one task is timed at all the others", async () => {
  const { records, drivers } = await launched((task) => task === "bad");
  for (const task of ["a", "b", "c"]) {
    assert.deepEqual(timedRuns(records, task), [2, 3], task);
  }
  assert.deepEqual(timedRuns(records, "bad"), []);
  assert.equal(records.length, 16, "each task has as many runs as any other");
  assert.equal(drivers.length, 5);
  // Between the first run and the last there is nothing that would replace the browser.
  assert.deepEqual(
    records.slice(4).map(({ task }) => task === "bad"),
    [...Array(9).fill(false), true, true, true],
  );
});

test("a server that fails nothing is timed as often, on the browser it began with", async () => {
  const { records, drivers } = await launched(() => false);
  for (const task of ["a", "b", "c", "bad"]) {
    assert.deepEqual(timedRuns(records, task), [2, 3], task);
  }
  assert.equal(drivers.length, 1);
});

test("nothing is timed on a browser that was replaced in a timed run", async () => {
  const { records } = await launched((task, run) => task === "b" && run === 2);
  const at = records.findIndex(({ outcome }) => outcome === "failed");
  assert.ok(records.slice(0, at).some(({ timed }) => timed) || at === 8);
  assert.ok(records.slice(at + 1).every(({ timed }) => !timed));
  assert.equal(records.length, 16);
});

test("one run is timed until something fails", async () => {
  const { records } = await launched((task) => task === "bad", 1);
  const at = records.findIndex(({ task }) => task === "bad");
  assert.deepEqual(
    records.map(({ timed }) => timed),
    records.map((_row, index) => index <= at),
  );
});

test("medians and percentiles are those of the sorted values", () => {
  assert.equal(median([]), null);
  assert.equal(median([9, 1, 5]), 5);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(percentile([10, 1, 2, 3, 4, 5, 6, 7, 8, 9], 0.95), 10);
  assert.equal(percentile([5, 1, 3], 0.5), 3);
});

test("too few launches make no claim", () => {
  assert.equal(interval([1, 2, 3, 4, 5]), null);
  assert.equal(
    compare(times([1, 1, 1, 1, 1]), times([9, 9, 9, 9, 9])),
    null,
    "five launches must not make a verdict",
  );
  assert.deepEqual(interval([6, 1, 5, 2, 4, 3]), [1, 6]);
  assert.deepEqual(interval([10, 1, 9, 2, 8, 3, 7, 4, 6, 5]), [2, 9]);
});

test("an interval holds the true median at least 95% of the time", () => {
  const random = generator(11);
  const truth = median(
    Array.from({ length: 20_001 }, () => sample(random, 100)),
  );
  let held = 0;
  const trials = 4000;
  for (let trial = 0; trial < trials; trial += 1) {
    const [low, high] = interval(
      Array.from({ length: 10 }, () => sample(random, 100)),
    );
    held += Number(low <= truth && truth <= high);
  }
  assert.ok(held / trials >= 0.95, `held in ${held} of ${trials}`);
});

test("a server compared with itself is a tie, nearly always", () => {
  const random = generator(5);
  const launches = () =>
    times(Array.from({ length: 10 }, () => sample(random, 100)));
  let claimed = 0;
  const trials = 4000;
  for (let trial = 0; trial < trials; trial += 1) {
    claimed += Number(compare(launches(), launches()).verdict !== "tie");
  }
  assert.ok(claimed / trials <= 0.05, `claimed ${claimed} of ${trials}`);
});

test("a real difference is found, in the right direction, inside each block", () => {
  // The blocks differ from each other far more than the servers do: only the paired difference
  // shows it.
  const blocks = [100, 900, 250, 600, 1500, 80, 400, 700, 1100, 300];
  const base = times(blocks);
  const slower = compare(base, times(blocks.map((ms) => ms + 12)));
  assert.equal(slower.verdict, "slower");
  assert.equal(slower.ms, 12);
  const faster = compare(base, times(blocks.map((ms) => ms - 12)));
  assert.equal(faster.verdict, "faster");
  assert.equal(faster.ms, -12);
  assert.deepEqual(faster.ms95, [-12, -12]);
});

test("what several machines measured is compared machine by machine", () => {
  // Each is far faster or slower than the last, and on each of them "theirs" takes 5 ms more.
  const reports = [100, 900, 250, 600, 1500, 80].map((ms, seed) => ({
    host: `machine ${seed}`,
    seed,
    launches: 2,
    summary: { text: "" },
    starts: [0, 1].map((launch) => ({ server: "ours", launch, ms })),
    results: [0, 1].flatMap((launch) =>
      ["ours", "theirs"].map((server) => ({
        launch,
        server,
        task: "easy",
        timed: true,
        outcome: "passed",
        actMs: ms + launch + (server === "theirs" ? 5 : 0),
        toolMs: ms,
        calls: 1,
        replyBytes: 1,
      })),
    ),
  }));
  const all = together(reports);
  assert.equal(all.launches, 12);
  assert.deepEqual(
    all.parts.map(({ host, seed }) => [host, seed]),
    reports.map(({ host, seed }) => [host, seed]),
  );
  assert.deepEqual(
    all.starts.map(({ launch }) => launch),
    Array.from({ length: 12 }, (_, launch) => launch),
  );
  const { table } = summarize(all.results, {
    servers: ["ours", "theirs"],
    tasks: ["easy"],
  });
  assert.equal(table.easy.ours.launches, 12);
  assert.deepEqual(table.easy.theirs.versusFirst, {
    launches: 12,
    ms: 5,
    ms95: [5, 5],
    verdict: "slower",
  });
});

test("only tasks every server passed every time are added up", () => {
  const results = [];
  for (let launch = 0; launch < 6; launch += 1) {
    for (const server of ["ours", "theirs"]) {
      for (const task of ["easy", "hard"]) {
        for (let run = 0; run < 2; run += 1) {
          const failed =
            task === "hard" && server === "theirs" && launch === 3 && run === 1;
          results.push({
            launch,
            run,
            server,
            task,
            // The first run warms: it is slow here, and must not show in any time.
            timed: run > 0 && !failed,
            outcome: failed ? "failed" : "passed",
            detail: failed ? "wrong page" : "",
            actMs: run === 0 ? 9999 : task === "easy" ? 50 : 200,
            toolMs: run === 0 ? 9999 : 300,
            calls: 2,
            replyBytes: 10,
          });
        }
      }
    }
  }
  const { table, totals, common, text } = summarize(results, {
    servers: ["ours", "theirs"],
    tasks: ["easy", "hard"],
  });
  assert.deepEqual(common, ["easy"]);
  assert.equal(totals.ours.commonMs, 50);
  assert.equal(totals.theirs.commonMs, 50);
  assert.equal(totals.ours.tasksPassedEveryRun, 2);
  assert.equal(totals.theirs.tasksPassedEveryRun, 1);
  assert.equal(totals.theirs.runsPassed, 23);
  assert.equal(table.hard.theirs.passed, 11);
  assert.equal(table.hard.theirs.failure, "wrong page");
  assert.equal(table.hard.ours.ms, 200);
  assert.equal(totals.theirs.ties, 1);
  assert.match(text, /\(11\/12\)/);
});
