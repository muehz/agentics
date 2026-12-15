import assert from "node:assert/strict";
import { test } from "node:test";

import {
  checkPlatformInventory,
  platformArtifactName,
  PLATFORM_RECEIPT_FILE,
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
  ["ts", "xcode-27", "", "ts-tools", "1"],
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
