import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { compareObservations, type Observation } from "../diff.ts";
import { createSandbox } from "../fixture.ts";
import { normalizeBytes } from "../normalize.ts";
import { providerFixture } from "../provider/fixture.ts";
import { scenarios } from "../scenarios/queue.ts";
import type { ScenarioContext } from "../scenario.ts";
import { queueOutputDir, writeQueueFile } from "./fixtures.ts";

/*
Mutation proof (each change made, the named test seen red, then restored):
mutation | test that fails | distinctive message
sortedQueueLines leaves stdout unsorted | the queue:parallel hook ignores the order of end events | ends in another order
sortedQueueLines sorts before applying the default masking | the queue:parallel hook masks times before it sorts | times are masked before lines are sorted
queue:basic given the sorting hook | negative: only the parallel scenario ignores end order | line order ignored outside queue:parallel
writeQueueFile drops the byte-order mark | the BOM and CRLF queue file starts with the mark and ends every line with CRLF | the file starts with the three mark bytes
*/

const repo = fileURLToPath(new URL("../../../", import.meta.url));

const names = [
  "queue:basic",
  "queue:parallel",
  "queue:duplicate-line",
  "queue:bom-crlf",
  "queue:flag-spellings",
];

const windows = process.platform === "win32";

// One side's limit per scenario: 600 seconds, or 30 minutes per cycle on
// Windows, where every storage operation starts a helper process.
const limits: Record<string, number> = windows
  ? {
      "queue:basic": 3_600_000,
      "queue:parallel": 3_600_000,
      "queue:duplicate-line": 3_600_000,
      "queue:bom-crlf": 1_800_000,
      "queue:flag-spellings": 5_400_000,
    }
  : Object.fromEntries(names.map((name) => [name, 600_000]));

test("the BOM and CRLF queue file starts with the mark and ends every line with CRLF", () => {
  const sandbox = createSandbox();
  try {
    sandbox.initGit();
    const args = writeQueueFile(sandbox, "bom.txt", ["# a", "", "b c"], {
      bom: true,
      crlf: true,
    });
    assert.deepEqual(args, ["--file", "bom.txt"]);
    assert.equal(
      sandbox.read("bom.txt").toString("hex"),
      "efbbbf" + Buffer.from("# a\r\n\r\nb c\r\n").toString("hex"),
      "the file starts with the three mark bytes",
    );
  } finally {
    sandbox.dispose();
  }
});

test("a plain queue file has no mark and ends its lines with a line feed", () => {
  const sandbox = createSandbox();
  try {
    sandbox.initGit();
    writeQueueFile(sandbox, "plain.txt", ["a", "b"]);
    assert.equal(sandbox.read("plain.txt").toString("utf8"), "a\nb\n");
  } finally {
    sandbox.dispose();
  }
});

test("the queue file of a scenario is named by exactly --file and committed", () => {
  const sandbox = createSandbox();
  try {
    providerFixture({ sandbox, repoRoot: repo });
    assert.deepEqual(writeQueueFile(sandbox, "queue.txt", ["x"]), [
      "--file",
      "queue.txt",
    ]);
    const status = execFileSync("git", ["status", "--porcelain"], {
      cwd: sandbox.root,
    }).toString();
    assert.equal(status, "");
  } finally {
    sandbox.dispose();
  }
});

test("the queue list holds the five success scenarios, each slow, limited per platform, with shim services", async () => {
  const all = scenarios({ repoRoot: repo });
  const list = names.map((name) => {
    const found = all.find((item) => item.name === name);
    assert.ok(found, `missing scenario ${name}`);
    return found;
  });
  for (const scenario of all)
    assert.equal(
      typeof scenario.normalize,
      scenario.name === "queue:parallel" ? "function" : "undefined",
      `line order ignored outside queue:parallel (${scenario.name})`,
    );
  for (const scenario of list) {
    assert.ok(scenario.name.startsWith("queue:"), scenario.name);
    assert.equal(scenario.slow, true, scenario.name);
    assert.equal(scenario.timeoutMs, limits[scenario.name], scenario.name);
    assert.equal(typeof scenario.services, "function", scenario.name);
    assert.deepEqual(scenario.masks?.length, 1, scenario.name);
    const args = await scenario.args(undefined as never);
    assert.deepEqual(args.slice(0, 5), [
      "queue",
      "--file",
      "queue.txt",
      "--out",
      queueOutputDir,
    ]);
    assert.equal(
      args[6],
      scenario.name === "queue:parallel" ? "2" : "1",
      scenario.name,
    );
    assert.equal(args.length, 7, scenario.name);
    assert.equal(
      typeof scenario.normalize,
      scenario.name === "queue:parallel" ? "function" : "undefined",
      `line order ignored outside queue:parallel (${scenario.name})`,
    );
  }
});

const context = (root: string): ScenarioContext =>
  ({ sandbox: { root } }) as unknown as ScenarioContext;

function observation(log: string): Observation {
  return {
    exitCode: 0,
    stdout: Buffer.from(log),
    stderr: Buffer.alloc(0),
    files: new Map([
      [
        `${queueOutputDir}/queue.jsonl`,
        { kind: "file", bytes: Buffer.from(log) },
      ],
      [
        `${queueOutputDir}/a/attempt-1.stdout`,
        { kind: "file", bytes: Buffer.from("same\n") },
      ],
    ]),
  };
}

const line = (second: string, id: string) =>
  `{"time":"2026-01-01T10:00:${second}Z","event":"end","id":"${id}"}\n`;
// The unmasked times put the lines in the other order from the masked ones.
const orderedLog = line("01", "a") + line("02", "b");
const reversedLog = line("03", "b") + line("04", "a");

test("the queue:parallel hook ignores the order of end events", () => {
  const parallel = scenarios({ repoRoot: repo }).find(
    ({ name }) => name === "queue:parallel",
  );
  assert.ok(parallel?.normalize);
  const ordered = observation(orderedLog);
  const reversed = observation(reversedLog);
  parallel.normalize(ordered, context("/sandbox"));
  parallel.normalize(reversed, context("/sandbox"));
  assert.deepEqual(
    compareObservations(ordered, reversed, { alreadyNormalized: true }),
    [],
    "ends in another order",
  );
});

test("the queue:parallel hook masks times before it sorts", () => {
  const parallel = scenarios({ repoRoot: repo }).find(
    ({ name }) => name === "queue:parallel",
  );
  assert.ok(parallel?.normalize);
  const side = observation(orderedLog);
  parallel.normalize(side, context("/sandbox"));
  assert.equal(
    side.files.get(`${queueOutputDir}/queue.jsonl`)?.bytes.toString(),
    `{"time":"<TIME>","event":"end","id":"a"}\n{"time":"<TIME>","event":"end","id":"b"}\n`,
    "times are masked before lines are sorted",
  );
  assert.equal(
    side.stdout.toString(),
    side.files.get("out/queue.jsonl")?.bytes.toString(),
  );
});

test("the queue:parallel hook keeps a difference in an attempt file", () => {
  const parallel = scenarios({ repoRoot: repo }).find(
    ({ name }) => name === "queue:parallel",
  );
  assert.ok(parallel?.normalize);
  const original = observation(orderedLog);
  const changed = observation(orderedLog);
  changed.files.set(`${queueOutputDir}/a/attempt-1.stdout`, {
    kind: "file",
    bytes: Buffer.from("other\n"),
  });
  parallel.normalize(original, context("/sandbox"));
  parallel.normalize(changed, context("/sandbox"));
  assert.deepEqual(
    compareObservations(original, changed, { alreadyNormalized: true }),
    ["file out/a/attempt-1.stdout differs at byte 0"],
  );
});

test("negative: only the parallel scenario ignores end order", () => {
  const basic = scenarios({ repoRoot: repo }).find(
    ({ name }) => name === "queue:basic",
  );
  assert.ok(basic);
  assert.equal(
    basic.normalize,
    undefined,
    "line order ignored outside queue:parallel",
  );
  // The default masking keeps the two orders different.
  const ordered = observation(orderedLog);
  const reversed = observation(reversedLog);
  for (const side of [ordered, reversed]) {
    side.stdout = normalizeBytes(side.stdout, { root: "/sandbox" });
    for (const [name, entry] of side.files)
      side.files.set(name, {
        kind: entry.kind,
        bytes: normalizeBytes(entry.bytes, { root: "/sandbox" }),
      });
  }
  assert.notDeepEqual(
    compareObservations(ordered, reversed, { alreadyNormalized: true }),
    [],
    "line order ignored outside queue:parallel",
  );
});
