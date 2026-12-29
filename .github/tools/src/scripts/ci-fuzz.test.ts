import assert from "node:assert/strict";
import test from "node:test";
import {
  allocateFuzzShares,
  fuzzBudgetMs,
  fuzzKey,
  parseFuzzListing,
  verifyFuzzSchedule,
  type FuzzTarget,
} from "./ci-fuzz.ts";

const required = [
  "cmd/hook/FuzzGroupedPreTool",
  "internal/argv/FuzzReadGit",
  "internal/argv/FuzzScan",
  "internal/contract/FuzzJSONCodecParity",
  "internal/flow/FuzzFlowRows",
  "internal/pathshape/FuzzPathShape",
  "internal/provider/FuzzNormalize",
  "internal/settings/FuzzSettings",
  "internal/shellwords/FuzzParse",
  "internal/toolcall/FuzzCall",
];

function listing(keys: string[]): string {
  const packages = new Set<string>();
  const events = keys.map((key) => {
    const slash = key.lastIndexOf("/");
    const Package = "github.com/muehz/agentics/hooks/go/" + key.slice(0, slash);
    packages.add(Package);
    return JSON.stringify({
      Package,
      Action: "output",
      Output: key.slice(slash + 1) + "\n",
    });
  });
  for (const Package of packages)
    events.push(JSON.stringify({ Package, Action: "pass" }));
  return events.join("\r\n");
}

test("Go listing keeps new functions and same-name functions across packages", () => {
  const keys = [
    ...required,
    "internal/argv/FuzzParse",
    "internal/argv/FuzzParseMore",
  ];
  const discovered = parseFuzzListing(listing(keys.toReversed()));
  assert.deepEqual(discovered.map(fuzzKey), keys.toSorted());
  assert.deepEqual(
    allocateFuzzShares(discovered, 60_000).map(fuzzKey),
    keys.toSorted(),
  );
  for (const missing of required) {
    const moved = keys.map((key) =>
      key === missing ? key.replace(/.*\//, "other/") : key,
    );
    assert.throws(() => parseFuzzListing(listing(moved)), {
      message: "Missing required fuzz target: " + missing,
    });
  }
  assert.throws(
    () => parseFuzzListing(listing([...required, "internal/argv/FuzzScan"])),
    /Duplicate fuzz target: internal\/argv\/FuzzScan/,
  );
});

test("reject incomplete and malformed Go output without printing untrusted lines", () => {
  const valid = listing(required);
  assert.throws(
    () => parseFuzzListing(valid.slice(0, valid.lastIndexOf("\r\n"))),
    /Incomplete Go fuzz listing/,
  );
  assert.throws(() => parseFuzzListing(valid + "\nsynthetic-marker"), {
    message: "Malformed Go fuzz listing",
  });
  assert.throws(
    () => parseFuzzListing(listing([...required, "../FuzzBad"])),
    /Invalid Go fuzz identity/,
  );
  assert.throws(
    () =>
      parseFuzzListing(
        listing([...required, "other/FuzzBad synthetic-marker"]),
      ),
    { message: "Invalid Go fuzz identity" },
  );
});

test("the original two searches omit eight targets and both calendar budgets cover all ten", () => {
  const discovered = parseFuzzListing(listing(required));
  const original = discovered.filter(
    (t) => t.name === "FuzzParse" || t.name === "FuzzNormalize",
  );
  assert.equal(original.length, 2);
  assert.throws(
    () =>
      verifyFuzzSchedule(
        discovered,
        allocateFuzzShares(original, 60_000),
        60_000,
      ),
    /schedule count differs/,
  );
  for (const [event, total] of [
    ["pull_request", 60_000],
    ["workflow_dispatch", 60_000],
    ["schedule", 600_000],
  ] as const) {
    const shares = allocateFuzzShares(
      discovered.toReversed(),
      fuzzBudgetMs(event),
    );
    assert.deepEqual(shares.map(fuzzKey), required);
    assert.ok(shares.every((t) => t.milliseconds === total / 10));
    verifyFuzzSchedule(discovered, shares, total);
  }
});

const targets: FuzzTarget[] = [
  { packagePath: "pkg/sub", name: "FuzzA" },
  { packagePath: "pkg", name: "FuzzZ" },
  { packagePath: "pkg", name: "FuzzA" },
];

test("sort package first, allocate every remaining millisecond and enforce a 1 ms floor", () => {
  const shares = allocateFuzzShares(targets, 8);
  assert.deepEqual(shares.map(fuzzKey), [
    "pkg/FuzzA",
    "pkg/FuzzZ",
    "pkg/sub/FuzzA",
  ]);
  assert.deepEqual(
    shares.map((t) => t.milliseconds),
    [3, 3, 2],
  );
  assert.deepEqual(allocateFuzzShares(targets.toReversed(), 8), shares);
  assert.deepEqual(
    allocateFuzzShares(targets, 3).map((t) => t.milliseconds),
    [1, 1, 1],
  );
  assert.throws(() => allocateFuzzShares([], 60_000), /Empty fuzz inventory/);
  for (const invalid of [2, 3.5, Infinity])
    assert.throws(
      () => allocateFuzzShares(targets, invalid),
      /one whole millisecond/,
    );
  const seven = Array.from({ length: 7 }, (_, i) => ({
    packagePath: "pkg",
    name: "Fuzz" + i,
  }));
  for (const total of [60_000, 600_000]) {
    const schedule = allocateFuzzShares(seven, total);
    assert.equal(
      schedule.reduce((sum, t) => sum + t.milliseconds, 0),
      total,
    );
    assert.ok(schedule.every((t) => t.milliseconds > 0));
  }
});

test("check omissions, additions, duplicates, substitution, order and exact shares against discovery", () => {
  const shares = allocateFuzzShares(targets, 8);
  const verify = (entries: typeof shares) =>
    verifyFuzzSchedule(targets, entries, 8);
  verify(shares);
  const first = shares[0]!;
  assert.throws(() => verify(shares.slice(1)), /schedule count differs/);
  assert.throws(() => verify([...shares, first]), /schedule count differs/);
  assert.throws(
    () => verify(shares.with(1, first)),
    /Expected scheduled fuzz target: pkg\/FuzzZ/,
  );
  assert.throws(
    () => verify(shares.with(0, { ...first, packagePath: "other" })),
    /Expected scheduled fuzz target: pkg\/FuzzA/,
  );
  assert.throws(
    () => verify(shares.toReversed()),
    /Expected scheduled fuzz target/,
  );
  assert.throws(
    () => verify(shares.with(0, { ...first, milliseconds: 0 })),
    /Incorrect fuzz share: pkg\/FuzzA/,
  );
  assert.throws(
    () => verify(shares.map((s, i) => ({ ...s, milliseconds: [2, 3, 3][i]! }))),
    /Incorrect fuzz share/,
  );
});
