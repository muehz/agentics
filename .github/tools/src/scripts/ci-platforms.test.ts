import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { allocateFuzzShares } from "./ci-fuzz.ts";

import {
  checkPlatformInventory,
  isEngineReceipt,
  isPlatformReceipt,
  platformArtifactName,
  PLATFORM_RECEIPT_FILE,
  WEEKLY_PLATFORM_ROSTER,
  type EngineReceipt,
  type PlatformReceipt,
} from "./ci-platforms.ts";

const run = { run: "12345678901234567890", attempt: "2" };

// This roster comes from the weekly workflow matrix so an omission in the checker cannot remove a test case.
const receipts: readonly PlatformReceipt[] = [
  ["go", "ubuntu-latest", "tests"],
  ["go", "ubuntu-latest", "race"],
  ["go", "ubuntu-latest", "fuzz"],
  ["go", "xcode-27", "tests"],
  ["go", "windows-latest", "tests"],
  ["ts", "ubuntu-latest", "", "ts-tools", "1"],
  ["ts", "ubuntu-latest", "", "ts-tools", "2"],
  ["ts", "ubuntu-latest", "", "ts-tools", "3"],
  ["ts", "xcode-27", "", "ts-tools", "1"],
  ["ts", "xcode-27", "", "ts-tools", "2"],
  ["ts", "xcode-27", "", "ts-tools", "3"],
  ["ts", "windows-latest", "", "ts-tools", "1"],
  ["ts", "windows-latest", "", "ts-tools", "2"],
  ["ts", "windows-latest", "", "ts-tools", "3"],
  ["dispatch", "windows-latest"],
  ["smoke", "macos-15-intel"],
  ["smoke", "windows-11-arm"],
].map(([suite = "", os = "", check = "", workspace = "", shard = ""]) => ({
  ...run,
  suite,
  os,
  check,
  workspace,
  shard,
  conclusion: "success",
}));

const windowsShard = receipts.find(
  (receipt) => receipt.os === "windows-latest" && receipt.shard === "3",
);
assert.ok(windowsShard);
const withoutWindowsShard = receipts.filter(
  (receipt) => receipt !== windowsShard,
);

test("accepts the complete weekly inventory in any receipt order", () => {
  assert.deepEqual(checkPlatformInventory(run, [...receipts].reverse()), []);
});

test("a missing scheduled fuzz result fails the receipt and weekly inventory despite successful steps", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ci-fuzz-receipt-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const inventory = [
    "cmd/hook/FuzzGroupedPreTool",
    "internal/argv/FuzzReadGit",
    "internal/argv/FuzzScan",
    "internal/commandguard/FuzzGhStripDoubleQuotes",
    "internal/contract/FuzzJSONCodecParity",
    "internal/flow/FuzzFlowParse",
    "internal/pathshape/FuzzPathShape",
    "internal/provider/FuzzNormalize",
    "internal/settings/FuzzSettings",
    "internal/shellwords/FuzzParse",
    "internal/toolcall/FuzzCall",
  ].map((key) => ({
    packagePath: key.slice(0, key.lastIndexOf("/")),
    name: key.slice(key.lastIndexOf("/") + 1),
  }));
  const passing = (targets: typeof inventory) =>
    allocateFuzzShares(targets, 600_000).map((target) => ({
      ...target,
      outcome: "success",
      exitCode: 0,
      unsafeLog: false,
    }));
  const complete = passing(inventory);
  function write(
    results: unknown,
    outcomes = "success",
    discovered = inventory,
  ) {
    const result = spawnSync(
      process.execPath,
      [path.join(import.meta.dirname, "ci-platforms.ts"), "write"],
      {
        encoding: "utf8",
        env: {
          GITHUB_RUN_ID: run.run,
          GITHUB_RUN_ATTEMPT: run.attempt,
          RUNNER_TEMP: root,
          RUNNER_OS: "Linux",
          GITHUB_OUTPUT: path.join(root, "outputs"),
          AGX_PLATFORM_SUITE: "go",
          AGX_PLATFORM_OS: "ubuntu-latest",
          AGX_PLATFORM_CHECK: "fuzz",
          AGX_PLATFORM_OUTCOMES: outcomes,
          AGX_FUZZ_INVENTORY: JSON.stringify(discovered),
          AGX_FUZZ_RESULTS: JSON.stringify(results),
        },
      },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(
      fs.readFileSync(
        path.join(root, "ci-platform", PLATFORM_RECEIPT_FILE),
        "utf8",
      ),
    );
  }
  assert.equal(write(complete).conclusion, "success");
  const partial = write(complete.slice(1));
  assert.equal(
    partial.conclusion,
    "failure",
    "missing FuzzGroupedPreTool result",
  );
  assert.deepEqual(
    checkPlatformInventory(
      run,
      receipts.map((r) => (r.check === "fuzz" ? partial : r)),
    ).map((issue) => issue.message),
    ["go/ubuntu-latest/fuzz concluded failure"],
  );
  assert.equal(
    write(complete.slice(1), "success|success").conclusion,
    "skipped",
  );
  for (const missing of inventory) {
    const reduced = inventory.filter((target) => target !== missing);
    assert.equal(
      write(passing(reduced), "success", reduced).conclusion,
      "failure",
      `a rebalanced schedule cannot omit ${missing.packagePath}/${missing.name}`,
    );
  }
  assert.equal(
    write(complete, "success", complete).conclusion,
    "failure",
    "the result stream is not an independent inventory",
  );
  const first = complete[0]!;
  for (const results of [
    [...complete, first],
    complete.with(1, first),
    ...[
      { outcome: "skipped" },
      { outcome: "cancelled" },
      { outcome: "failure" },
      { exitCode: 7 },
      { unsafeLog: true },
      { milliseconds: 6000 },
    ].map((change) => complete.with(0, { ...first, ...change })),
    null,
  ])
    assert.equal(write(results).conclusion, "failure");
});

test("names the missing Windows shard", () => {
  const issues = checkPlatformInventory(run, withoutWindowsShard);
  assert.deepEqual(
    issues.map(({ kind, identity }) => [kind, identity]),
    [["missing", "ts/windows-latest/ts-tools/3"]],
  );
});

test("names a duplicate Windows shard even in a complete inventory", () => {
  const issues = checkPlatformInventory(run, [...receipts, windowsShard]);
  assert.deepEqual(
    issues.map(({ kind, identity }) => [kind, identity]),
    [["duplicate", "ts/windows-latest/ts-tools/3"]],
  );
});

test("names a receipt from a prior attempt and requires the current attempt", () => {
  const issues = checkPlatformInventory(run, [
    ...withoutWindowsShard,
    { ...windowsShard, attempt: "1" },
  ]);
  assert.deepEqual(
    issues.map(({ kind, identity }) => [kind, identity]),
    [
      ["wrong-attempt", "ts/windows-latest/ts-tools/3"],
      ["missing", "ts/windows-latest/ts-tools/3"],
    ],
  );
});

test("requires each of the weekly Go, TypeScript, dispatch and smoke legs", () => {
  for (const required of receipts) {
    const identity = [
      required.suite,
      required.os,
      required.check,
      required.workspace,
      required.shard,
    ]
      .filter(Boolean)
      .join("/");
    const withoutLeg = receipts.filter((receipt) => receipt !== required);
    const issues = checkPlatformInventory(run, withoutLeg);
    assert.deepEqual(
      issues.map(({ kind, identity }) => [kind, identity]),
      [["missing", identity]],
    );
  }
});

test("rejects an unexpected shard even when it replaces a missing shard", () => {
  const issues = checkPlatformInventory(run, [
    ...withoutWindowsShard,
    { ...windowsShard, shard: "4" },
  ]);
  assert.deepEqual(
    issues.map(({ kind, identity }) => [kind, identity]),
    [
      ["unexpected", "ts/windows-latest/ts-tools/4"],
      ["missing", "ts/windows-latest/ts-tools/3"],
    ],
  );
});

test("rejects a receipt from another run even when the current run has all legs", () => {
  const issues = checkPlatformInventory(run, [
    ...receipts,
    { ...windowsShard, run: "12345678901234567891" },
  ]);
  assert.deepEqual(issues, [
    {
      kind: "wrong-run",
      identity: "ts/windows-latest/ts-tools/3",
      message:
        "ts/windows-latest/ts-tools/3 belongs to run 12345678901234567891, expected 12345678901234567890",
    },
  ]);
});

test("names failed, cancelled and skipped legs even when the expected roster appears complete", () => {
  for (const [conclusion, kind] of [
    ["failure", "failed"],
    ["cancelled", "failed"],
    ["skipped", "skipped"],
  ]) {
    const issues = checkPlatformInventory(run, [
      ...withoutWindowsShard,
      { ...windowsShard, conclusion },
    ]);
    assert.deepEqual(issues, [
      {
        kind,
        identity: "ts/windows-latest/ts-tools/3",
        message: `ts/windows-latest/ts-tools/3 concluded ${conclusion}`,
      },
    ]);
  }
});

test("rejects malformed receipts regardless of other successful evidence", () => {
  const issues = checkPlatformInventory(run, [
    { ...windowsShard, run: 123 },
    { ...windowsShard, attempt: "02" },
    { ...windowsShard, conclusion: "complete" },
    { ...windowsShard, workspace: undefined },
    { ...windowsShard, extra: true },
    null,
    ...receipts,
  ]);
  assert.deepEqual(
    issues.map(({ kind, identity }) => [kind, identity]),
    [
      ["malformed", "ts/windows-latest/ts-tools/3"],
      ["malformed", "ts/windows-latest/ts-tools/3"],
      ["malformed", "ts/windows-latest/ts-tools/3"],
      ["malformed", "receipt 4"],
      ["malformed", "ts/windows-latest/ts-tools/3"],
      ["malformed", "receipt 6"],
    ],
  );
});

test("successful aggregate jobs do not stand in for matrix or native receipts", () => {
  const issues = checkPlatformInventory(run, [
    { go: "success", ts: "success", manual: "success" },
  ]);
  assert.deepEqual(
    issues.map(({ kind, identity }) => [kind, identity]),
    [
      ["malformed", "receipt 1"],
      ...receipts.map(({ suite, os, check, workspace, shard }) => [
        "missing",
        [suite, os, check, workspace, shard].filter(Boolean).join("/"),
      ]),
    ],
  );
});

test("artifact names are unique and include the run, attempt and leg coordinates", () => {
  const names = receipts.map(platformArtifactName);
  assert.equal(PLATFORM_RECEIPT_FILE, "receipt.json");
  assert.equal(new Set(names).size, receipts.length);
  assert.ok(
    names.includes("ci-platform-12345678901234567890-2-go-ubuntu-latest-race"),
  );
  assert.ok(
    names.includes(
      "ci-platform-12345678901234567890-2-ts-windows-latest-ts-tools-3",
    ),
  );
  assert.ok(
    names.includes(
      "ci-platform-12345678901234567890-2-dispatch-windows-latest-run",
    ),
  );
  assert.ok(
    names.includes(
      "ci-platform-12345678901234567890-2-smoke-windows-11-arm-run",
    ),
  );
  assert.equal(
    platformArtifactName({ ...windowsShard, attempt: "1" }),
    "ci-platform-12345678901234567890-1-ts-windows-latest-ts-tools-3",
  );
});

test("the weekly roster is the default and an explicit roster gives the same answer", () => {
  for (const input of [receipts, withoutWindowsShard, [null]]) {
    assert.deepEqual(
      checkPlatformInventory(run, input, WEEKLY_PLATFORM_ROSTER),
      checkPlatformInventory(run, input),
    );
  }
  assert.equal(WEEKLY_PLATFORM_ROSTER.identities.length, 17);
});

const engine: EngineReceipt = {
  ...run,
  suite: "evals",
  os: "xcode-27",
  check: "",
  workspace: "",
  shard: "",
  conclusion: "success",
  commit: "0123456789abcdef0123456789abcdef01234567",
  event: "workflow_dispatch",
  runnerOs: "macOS",
  runnerArch: "arm64",
  executed: 3,
  passed: 2,
  failed: 1,
  skipped: 4,
  todo: 0,
  skipReasons: { "requires native Windows": 4 },
  files: {
    "src/evals/queue/run.test.ts": { passed: 2, failed: 1, skipped: 4 },
  },
  error: "",
};

test("the engine receipt validator accepts a complete receipt", () => {
  assert.ok(isEngineReceipt(engine));
  assert.ok(isEngineReceipt({ ...engine, skipReasons: {}, files: {} }));
});

test("negative: the engine receipt validator rejects each malformed field", () => {
  const { error: _error, ...withoutError } = engine;
  for (const bad of [
    withoutError,
    { ...engine, extra: true },
    { ...engine, commit: engine.commit.toUpperCase() },
    { ...engine, commit: engine.commit.slice(1) },
    { ...engine, event: "" },
    { ...engine, runnerOs: "" },
    { ...engine, runnerArch: "ARM64" },
    { ...engine, executed: 4 },
    { ...engine, passed: -1, executed: 0, failed: 1 },
    { ...engine, todo: 1.5 },
    { ...engine, skipReasons: { reason: "4" } },
    { ...engine, files: { "": { passed: 0, failed: 0, skipped: 0 } } },
    { ...engine, files: { a: { passed: 0, failed: 0 } } },
    { ...engine, files: { a: { passed: 0, failed: 0, skipped: 0, todo: 0 } } },
    { ...engine, error: null },
    { ...engine, conclusion: "passed" },
    { ...engine, shard: "01" },
  ]) {
    assert.equal(isEngineReceipt(bad), false, JSON.stringify(bad));
  }
});

test("platform and engine receipts do not pass each other's validator", () => {
  assert.equal(isPlatformReceipt(engine), false);
  for (const receipt of receipts) assert.equal(isEngineReceipt(receipt), false);
});
