// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// What the benchmark says about its own numbers.
//
// The unit of measurement is a launch: a browser and a server started from nothing. Runs inside
// one launch share its caches, its memory layout and its luck, so they are not independent of each
// other, and an interval drawn from them all would be far too narrow. Each launch is therefore
// reduced to its median per task first, and the intervals are over launches. Launches of all
// servers are made in blocks, one of each, so a comparison is paired: the difference is taken
// inside each block, and the interval is that of the differences. Times have a long tail -- a
// paused machine, a garbage collection -- so nothing here uses a mean or a standard deviation, or
// assumes any shape: the intervals are the exact ones of the sign test. (A percentile bootstrap was
// here first. tests/test_bench_stats.mjs found it calling 9% of equal pairs different.)

export function median(values) {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function percentile(values, fraction) {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[
    Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)
  ];
}

// mulberry32: a small seeded generator, so an order or an interval can be repeated from a report.
export function generator(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// An interval that holds the true median at least 95% of the time, whatever the values are spread
// like: from the k-th smallest to the k-th largest, k as large as that allows. Each value is above
// the median with probability a half, so how often such an interval misses is a sum of binomial
// terms. Of ten values that is the second smallest to the second largest. Null for fewer than six,
// where even the whole range holds it less often than that.
export function interval(values) {
  const n = values.length;
  let term = 0.5 ** n;
  let missed = 0;
  let k = 0;
  while (k < n && 2 * (missed + term) <= 0.05) {
    missed += term;
    term = (term * (n - k)) / (k + 1);
    k += 1;
  }
  if (k === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  return [sorted[k - 1], sorted[n - k]];
}

// Several reports as one: what differs between them stays apart in `parts`, and their launches are
// counted on, so that no two of them are taken for the same.
export function together(reports) {
  const parts = [];
  const results = [];
  const starts = [];
  let launches = 0;
  for (const {
    results: some,
    starts: begun,
    summary: _,
    ...about
  } of reports) {
    const counted = (row) => ({ ...row, launch: row.launch + launches });
    results.push(...some.map(counted));
    starts.push(...begun.map(counted));
    launches += about.launches;
    parts.push(about);
  }
  return { launches, parts, starts, results };
}

// One number per launch: the median over its own timed runs. @p rows are passed runs.
function perLaunch(rows, value) {
  const byLaunch = new Map();
  for (const row of rows) {
    if (!byLaunch.has(row.launch)) {
      byLaunch.set(row.launch, []);
    }
    byLaunch.get(row.launch).push(value(row));
  }
  return new Map([...byLaunch].map(([launch, list]) => [launch, median(list)]));
}

const round1 = (value) => (value === null ? null : Math.round(value * 10) / 10);

// How @p other compares with @p base, launch by launch: the median difference in milliseconds and
// its interval. "faster" and "slower" only when that interval leaves zero out -- of ten blocks,
// when at least nine agree; anything else is a tie, which is not proof that the two are equal.
export function compare(base, other) {
  const differences = [...base.keys()]
    .filter((launch) => other.has(launch))
    .map((launch) => other.get(launch) - base.get(launch));
  const range = interval(differences);
  if (range === null) {
    return null;
  }
  let verdict = "tie";
  if (range[0] > 0) {
    verdict = "slower";
  } else if (range[1] < 0) {
    verdict = "faster";
  }
  return {
    launches: differences.length,
    ms: round1(median(differences)),
    ms95: range.map(round1),
    verdict,
  };
}

export function summarize(results, { servers, tasks, starts = [] }) {
  const table = {};
  const launches = {};
  for (const task of tasks) {
    table[task] = {};
    launches[task] = {};
    for (const server of servers) {
      const rows = results.filter(
        (row) => row.task === task && row.server === server,
      );
      const passed = rows.filter((row) => row.outcome === "passed");
      const timed = passed.filter((row) => row.timed);
      launches[task][server] = perLaunch(timed, (row) => row.actMs);
      const medians = [...launches[task][server].values()];
      const range = interval(medians);
      table[task][server] = {
        runs: rows.length,
        passed: passed.length,
        unsupported: rows.filter((row) => row.outcome === "unsupported").length,
        launches: medians.length,
        ms: round1(median(medians)),
        ms95: range ? range.map(round1) : null,
        p95: round1(
          percentile(
            timed.map((row) => row.actMs),
            0.95,
          ),
        ),
        openMs: round1(median(timed.map((row) => row.toolMs - row.actMs))),
        calls: median(timed.map((row) => row.calls)),
        replyBytes: median(timed.map((row) => row.replyBytes)),
        failure: rows.find((row) => row.outcome !== "passed")?.detail ?? null,
      };
    }
    // Everyone against the first server named.
    for (const server of servers.slice(1)) {
      table[task][server].versusFirst = compare(
        launches[task][servers[0]],
        launches[task][server],
      );
    }
  }
  // Only tasks every server passed every time are added up: a server that fails a slow task must
  // not look fast for it.
  const always = (task, server) => {
    const cell = table[task][server];
    return cell.runs > 0 && cell.passed === cell.runs && cell.ms !== null;
  };
  const common = tasks.filter((task) =>
    servers.every((server) => always(task, server)),
  );
  const sum = (server, key) =>
    common.reduce((total, task) => total + (table[task][server][key] ?? 0), 0);
  const totals = Object.fromEntries(
    servers.map((server) => {
      const rows = results.filter((row) => row.server === server);
      const verdicts = common.map(
        (task) => table[task][server].versusFirst?.verdict,
      );
      const started = starts.filter((entry) => entry.server === server);
      return [
        server,
        {
          tasksPassedEveryRun: tasks.filter(
            (task) => table[task][server].passed === table[task][server].runs,
          ).length,
          tasks: tasks.length,
          runsPassed: rows.filter((row) => row.outcome === "passed").length,
          runs: rows.length,
          commonTasks: common.length,
          commonMs: round1(sum(server, "ms")),
          commonCalls: sum(server, "calls"),
          commonReplyBytes: sum(server, "replyBytes"),
          startMs: round1(median(started.map((entry) => entry.ms))),
          faster: verdicts.filter((v) => v === "faster").length,
          slower: verdicts.filter((v) => v === "slower").length,
          ties: verdicts.filter((v) => v === "tie").length,
        },
      ];
    }),
  );
  return { table, totals, common, text: render(table, totals, servers) };
}

function render(table, totals, servers) {
  const mark = { faster: " ▼", slower: " ▲", tie: "" };
  const cell = (entry) => {
    if (entry.unsupported === entry.runs) {
      return "no tool";
    }
    const score =
      entry.passed === entry.runs ? "" : ` (${entry.passed}/${entry.runs})`;
    if (entry.passed === 0) {
      return `**fails**${score}`;
    }
    return entry.ms === null
      ? `passes${score}`
      : `${Math.round(entry.ms)} ms${mark[entry.versusFirst?.verdict] ?? ""}, ${entry.calls} calls, ${entry.replyBytes} B${score}`;
  };
  const row = (label, value) =>
    `| **${label}** | ${servers.map((server) => value(totals[server])).join(" | ")} |`;
  return [
    `| Task | ${servers.join(" | ")} |`,
    `| --- |${servers.map(() => " --- |").join("")}`,
    ...Object.entries(table).map(
      ([task, cells]) =>
        `| ${task} | ${servers.map((server) => cell(cells[server])).join(" | ")} |`,
    ),
    row(
      "Tasks passed every run",
      (t) => `${t.tasksPassedEveryRun} of ${t.tasks}`,
    ),
    row(
      `Sum over the ${totals[servers[0]].commonTasks} tasks all passed`,
      (t) =>
        `${Math.round(t.commonMs)} ms, ${t.commonCalls} calls, ${t.commonReplyBytes} B`,
    ),
    row("Faster / slower / tie against the first column", (t) =>
      t === totals[servers[0]] ? "" : `${t.faster} / ${t.slower} / ${t.ties}`,
    ),
    row("Start to first usable tab", (t) =>
      t.startMs === null ? "" : `${Math.round(t.startMs)} ms`,
    ),
  ].join("\n");
}
