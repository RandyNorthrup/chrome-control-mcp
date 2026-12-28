// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// Head to head: the same tasks, on the same pages, in the same Chrome binary, on one machine, for
// each browser server. docs/BENCHMARK.md says what is measured, how it is judged and what it does
// not show.
//
// Usage: node tests/bench/run_bench.mjs --chrome=<Chrome for Testing> --executable=<our server>
//   [--rivals=<folder with the rivals' node_modules>] [--servers=a,b] [--tasks=a,b] [--launches=10]
//   [--runs=4] [--seed=1] [--baseline=<another build of our server>] [--chrome-arg=<flag>]...
//   [--out=<file.json>]
//    or: node tests/bench/run_bench.mjs --report=<file.json>... [--servers=a,b] [--tasks=a,b]
//        prints the table of an earlier run again, or of several put together, against the first
//        server named; drives nothing. With --out, that is written too.
//
// Work is done in blocks. In each, every server is started once, in an order drawn from the seed,
// with a browser of its own; it runs every task --runs times, in an order drawn anew each time, and
// is shut down before the next one starts. Nothing else of the benchmark is running meanwhile, so
// no server is timed while another one's browser takes the CPU. The first two runs are counted and not
// timed; schedule.mjs says why, and what a failure does.
//
// "chrome-control-again" is the same build under a second name. Whatever difference the report
// finds between the two is the noise of the method.

import crypto from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { startBenchSite } from "./bench_site.mjs";
import { DRIVERS, Unsupported } from "./drivers.mjs";
import { runLaunch, shuffled } from "./schedule.mjs";
import { generator, together, summarize } from "./stats.mjs";
import { NO_OPEN, PAGE_OF, TASKS } from "./tasks.mjs";

const all = (name) =>
  process.argv
    .filter((arg) => arg.startsWith(`--${name}=`))
    .map((arg) => arg.slice(name.length + 3));
const option = (name, fallback) => all(name).at(-1) ?? fallback;

async function runTask(driver, site, name, file) {
  const run = site.newRun();
  const first = driver.calls.length;
  const record = { task: name, outcome: "failed", detail: "" };
  try {
    if (!NO_OPEN.has(name)) {
      await driver.open(site.url(PAGE_OF[name] ?? name, run));
    }
    const verdict = await TASKS[name]({ driver, site, run, file });
    record.outcome = verdict === true ? "passed" : "failed";
    record.detail = verdict === true ? "" : String(verdict);
  } catch (error) {
    record.outcome = error instanceof Unsupported ? "unsupported" : "failed";
    record.detail = String(error.message ?? error).slice(0, 300);
  }
  const calls = driver.calls.slice(first);
  const sum = (key) => calls.reduce((total, call) => total + call[key], 0);
  return {
    ...record,
    // Time inside tool calls only: the oracle's own polling is not the server's cost. Opening the
    // page is the page's cost, and is reported apart.
    toolMs: sum("ms"),
    actMs: NO_OPEN.has(name) ? sum("ms") : sum("ms") - (calls[0]?.ms ?? 0),
    calls: calls.length - (NO_OPEN.has(name) ? 0 : 1),
    requestBytes: sum("requestBytes"),
    replyBytes: sum("replyBytes"),
    imageBytes: sum("imageBytes"),
    trace: calls.map(({ name: tool, ms, replyBytes, error }) => ({
      tool,
      ms: Math.round(ms * 10) / 10,
      replyBytes,
      ...(error ? { error } : {}),
    })),
  };
}

async function main() {
  const seed = Number(option("seed", "1"));
  const launches = Number(option("launches", "10"));
  const runs = Number(option("runs", "4"));
  const earlier = all("report").length
    ? together(
        await Promise.all(
          all("report").map(async (file) =>
            JSON.parse(await readFile(file, "utf8")),
          ),
        ),
      )
    : null;
  // All there are, but for another build of ours when none is named, or all that were measured.
  const every = Object.keys(DRIVERS).filter((name) =>
    earlier
      ? earlier.results.some(({ server }) => server === name)
      : option("baseline") || name !== "chrome-control-baseline",
  );
  const measured = Object.keys(TASKS).filter(
    (name) => !earlier || earlier.results.some(({ task }) => task === name),
  );
  const servers = option("servers", every.join(",")).split(",");
  const tasks = option("tasks", measured.join(",")).split(",");
  for (const [kind, names, known] of [
    ["task", tasks, TASKS],
    ["server", servers, DRIVERS],
  ]) {
    const wrong = names.find((name) => !Object.hasOwn(known, name));
    if (wrong) {
      throw new Error(`no such ${kind}: ${wrong}`);
    }
  }
  const out = option("out");
  if (earlier) {
    const { results, starts } = earlier;
    const summary = summarize(results, { servers, tasks, starts });
    if (out) {
      await writeFile(
        out,
        `${JSON.stringify({ ...earlier, summary }, null, 1)}\n`,
      );
    }
    process.stdout.write(`${summary.text}\n`);
    return;
  }
  const options = {
    chrome: option("chrome"),
    executable: path.resolve(option("executable", "build/chrome_control_mcp")),
    baseline: option("baseline"),
    rivals: path.resolve(option("rivals", "tests/bench/rivals")),
    chromeArgs: all("chrome-arg"),
  };
  const directory = await mkdtemp(path.join(os.tmpdir(), "bench-"));
  const bytes = crypto.randomBytes(300_000);
  const file = {
    path: path.join(directory, "report.bin"),
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
  };
  await writeFile(file.path, bytes);
  const site = await startBenchSite();
  const random = generator(seed);
  const results = [];
  const starts = [];
  const infos = {};
  const start = async (server, launch) => {
    const driver = new DRIVERS[server](options);
    const began = performance.now();
    await driver.start();
    if (launch !== null) {
      starts.push({ server, launch, ms: performance.now() - began });
    }
    const { serverInfo, catalog, instructions = "" } = driver.info;
    infos[server] = {
      ...serverInfo,
      ...catalog,
      instructionBytes: Buffer.byteLength(instructions),
    };
    return driver;
  };
  const began = Date.now();
  try {
    for (let launch = 0; launch < launches; launch += 1) {
      for (const server of shuffled(servers, random)) {
        await runLaunch({
          tasks,
          runs,
          random,
          start: (first) => start(server, first ? launch : null),
          attempt: (driver, task) => runTask(driver, site, task, file),
          record: (result) => {
            results.push({ launch, server, ...result });
            if (result.outcome === "failed") {
              process.stderr.write(
                `launch ${launch} ${server} ${result.task}: ${result.detail}\n`,
              );
            }
          },
        });
      }
      process.stderr.write(
        `launch ${launch + 1} of ${launches} done after ${Math.round((Date.now() - began) / 1000)} s\n`,
      );
    }
  } finally {
    await site.close();
    await rm(directory, { recursive: true, force: true });
  }
  const report = {
    date: new Date().toISOString(),
    host: `${os.type()} ${os.release()}, ${os.cpus()[0]?.model}, ${os.cpus().length} threads`,
    loadBefore: os.loadavg(),
    node: process.version,
    chrome: options.chrome,
    servers: infos,
    seed,
    launches,
    runs,
    summary: summarize(results, { servers, tasks, starts }),
    starts,
    results,
  };
  if (out) {
    await writeFile(out, `${JSON.stringify(report, null, 1)}\n`);
  }
  process.stdout.write(`${report.summary.text}\n`);
  for (const [server, info] of Object.entries(infos)) {
    process.stdout.write(
      `\n${server}: ${info.name} ${info.version}, ${info.tools} tools in ${info.bytes} B, ${info.instructionBytes} B of instructions`,
    );
  }
  process.stdout.write("\n");
}

await main();
