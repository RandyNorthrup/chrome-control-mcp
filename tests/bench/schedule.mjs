// Copyright (c) 2026 Randy Northrup. All rights reserved.
// SPDX-License-Identifier: MIT

// The order of work within one launch of one server, and which of it is timed.
//
// The first run of all tasks finds out which of them the server fails, and the second warms caches.
// Neither is timed, and every run after them is. A failure can leave a dialog up or a tab in front, so
// the server and its browser are replaced after one: what is known to fail is therefore left for the
// end, where it is only counted. (It was not at first, and as every other server fails some task, none
// of them was ever timed on a warm browser.) A task that fails later than that ends the timing in that
// launch. With one or two runs only the last is timed, warm or not.

const COLD_RUNS = 2;

export function shuffled(items, random) {
  const order = [...items];
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

// @p start gives a driver, told whether it is the launch's first; @p attempt runs a task on one, and
// says how that went; @p record takes that, with the number of the run and whether it is timed.
export async function runLaunch({
  tasks,
  runs,
  random,
  start,
  attempt,
  record,
}) {
  const cold = Math.min(COLD_RUNS, runs - 1);
  const done = new Map(tasks.map((task) => [task, 0]));
  const failed = new Set();
  let clean = true;
  let driver = await start(true);
  const once = async (task, timed) => {
    const run = done.get(task);
    done.set(task, run + 1);
    const result = await attempt(driver, task);
    record({ run, timed: timed && clean, ...result });
    if (result.outcome === "failed") {
      failed.add(task);
      clean = false;
      await driver.close().catch(() => {});
      driver = await start(false);
    }
  };
  for (let run = 0; run < runs; run += 1) {
    const sound = tasks.filter((task) => !failed.has(task));
    for (const task of shuffled(sound, random)) {
      await once(task, run >= cold);
    }
    if (run === 0 && cold > 0) {
      clean = true; // whatever failed is not run again until the end
    }
  }
  for (const task of failed) {
    while (done.get(task) < runs) {
      await once(task, false);
    }
  }
  await driver.close().catch(() => {});
}
