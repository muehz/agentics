/** Offline qualification examples. Job times and checked-out trees come from outside platform receipts. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkPlatformInventory,
  WEEKLY_PLATFORM_ROSTER,
} from "./ci-platforms.ts";

const baseTree = "a".repeat(40);
const candidateTree = "b".repeat(40);
const start = Date.parse("2026-01-01T12:00:00Z");
const fuzzJob = "Test / Go (ubuntu-latest, fuzz)";

// Combine Actions run and job metadata with checkout, setup and scope log observations.
function job(run: string, tree: string, ms: number) {
  return {
    run,
    attempt: "1",
    event: "pull_request",
    tree,
    name: fuzzJob,
    conclusion: "success",
    started_at: new Date(start).toISOString(),
    completed_at: new Date(start + ms).toISOString(),
    image: "ubuntu-24.04/fixture",
    go: "go1.27.4",
    selection: "tests,race,fuzz",
    cache: "normal",
    allTargetsPassed: true,
  };
}
type Job = ReturnType<typeof job>;

function pairs() {
  return [
    {
      base: job("1", baseTree, 200_000),
      candidate: job("2", candidateTree, 110_000),
    },
    {
      base: job("3", baseTree, 100_000),
      candidate: job("4", candidateTree, 140_000),
    },
    {
      base: job("5", baseTree, 110_000),
      candidate: job("6", candidateTree, 300_000),
    },
  ];
}

function elapsed(job: Job) {
  return Date.parse(job.completed_at) - Date.parse(job.started_at);
}

function median(times: number[]) {
  return times.sort((a, b) => a - b)[1]!;
}

const environment = ["image", "go", "selection", "cache"] as const;
function complete(job: Job, event: string, tree: string) {
  return (
    job.event === event &&
    job.tree === tree &&
    job.name === fuzzJob &&
    job.allTargetsPassed &&
    elapsed(job) > 0
  );
}

function compare(attempts: ReturnType<typeof pairs>) {
  const failed = attempts
    .flatMap(({ base, candidate }) => [base, candidate])
    .filter((j) => j.conclusion !== "success");
  const matched = attempts.filter(
    ({ base, candidate }) =>
      base.conclusion === "success" && candidate.conclusion === "success",
  );
  const missing = { verdict: "inconclusive", failed };
  if (matched.length !== 3) return missing;
  const seen = new Set<string>();
  for (const { base, candidate } of matched) {
    if (
      !complete(base, "pull_request", baseTree) ||
      !complete(candidate, "pull_request", candidateTree)
    )
      return missing;
    if (environment.some((key) => !base[key] || base[key] !== candidate[key]))
      return missing;
    for (const { run, attempt } of [base, candidate]) {
      const key = run + "/" + attempt;
      if (!run || !attempt || seen.has(key)) return missing;
      seen.add(key);
    }
  }
  const base = matched.map((pair) => elapsed(pair.base));
  const candidate = matched.map((pair) => elapsed(pair.candidate));
  const verdict =
    median(candidate) > median(base) + 30_000 ? "over PR budget" : "pass";
  return { verdict, failed };
}

test("compare medians separately, accepting exactly 30 seconds of growth", () => {
  assert.deepEqual(compare(pairs()), { verdict: "pass", failed: [] });
  const over = pairs();
  over[1]!.candidate.completed_at = new Date(start + 140_001).toISOString();
  assert.equal(compare(over).verdict, "over PR budget");
});

test("require three successful pairs and keep unsuccessful attempts separate", () => {
  const attempts = pairs();
  const failed = job("7", candidateTree, 1);
  failed.conclusion = "failure";
  attempts.unshift({ base: job("8", baseTree, 1), candidate: failed });
  assert.deepEqual(compare(attempts), { verdict: "pass", failed: [failed] });
  attempts.pop();
  assert.deepEqual(compare(attempts), {
    verdict: "inconclusive",
    failed: [failed],
  });
});

for (const field of ["image", "go", "selection", "cache"] as const) {
  test("match " + field + " within each pair", () => {
    const attempts = pairs();
    attempts[0]!.candidate[field] = "different";
    assert.equal(compare(attempts).verdict, "inconclusive");
  });
}

function schedule() {
  const weekly = job("9", candidateTree, 45 * 60_000);
  weekly.event = "schedule";
  const receipts = WEEKLY_PLATFORM_ROSTER.identities.map((identity) => ({
    ...identity,
    run: "9",
    attempt: "1",
    conclusion: "success",
  }));
  return { weekly, receipts };
}

function qualifyWeekly({
  weekly,
  receipts,
}: {
  weekly?: Job;
  receipts: readonly unknown[];
}) {
  if (
    !weekly ||
    weekly.event !== "schedule" ||
    weekly.tree !== candidateTree ||
    weekly.name !== fuzzJob
  )
    return "inconclusive";
  if (weekly.conclusion === "timed_out" || elapsed(weekly) > 45 * 60_000)
    return "weekly timeout";
  if (
    weekly.conclusion !== "success" ||
    !(elapsed(weekly) > 0) ||
    !weekly.allTargetsPassed
  )
    return "inconclusive";
  if (checkPlatformInventory(weekly, receipts).length) return "inconclusive";
  return "pass";
}

test("weekly job can take exactly 45 minutes", () => {
  const evidence = schedule();
  assert.equal(qualifyWeekly(evidence), "pass");
  evidence.weekly.completed_at = new Date(
    start + 45 * 60_000 + 1,
  ).toISOString();
  assert.equal(qualifyWeekly(evidence), "weekly timeout");
});

test("weekly inventory must include the fuzz receipt", () => {
  const evidence = schedule();
  evidence.receipts = evidence.receipts.filter((r) => r.check !== "fuzz");
  assert.equal(qualifyWeekly(evidence), "inconclusive");
});

test("a repeated successful pair counts only once", () => {
  const attempts = pairs();
  attempts[0] = attempts[2]!;
  assert.equal(compare(attempts).verdict, "inconclusive");
});

for (const field of ["image", "go", "selection", "cache"] as const) {
  test("two missing " + field + " values do not establish a match", () => {
    const attempts = pairs();
    attempts[0]!.base[field] = attempts[0]!.candidate[field] = "";
    assert.equal(compare(attempts).verdict, "inconclusive");
  });
}

for (const change of [
  { tree: baseTree },
  { event: "push" },
  { name: "Test / Go (windows-latest, tests)" },
  { allTargetsPassed: false },
  { completed_at: "" },
  { started_at: "" },
  { completed_at: new Date(start - 1).toISOString() },
]) {
  test("ineligible PR job " + JSON.stringify(change), () => {
    const attempts = pairs();
    Object.assign(attempts[2]!.candidate, change);
    assert.equal(compare(attempts).verdict, "inconclusive");
  });
  test(
    "receipts alone cannot qualify a weekly job " + JSON.stringify(change),
    () => {
      const evidence = schedule();
      Object.assign(evidence.weekly, change);
      assert.equal(qualifyWeekly(evidence), "inconclusive");
    },
  );
}

test("require a successful scheduled job and receipts from that attempt", () => {
  const { weekly, receipts } = schedule();
  assert.equal(qualifyWeekly({ receipts }), "inconclusive");
  for (const change of [
    { attempt: "2" },
    { run: "10" },
    { conclusion: "cancelled" },
  ]) {
    assert.equal(
      qualifyWeekly({ weekly: { ...weekly, ...change }, receipts }),
      "inconclusive",
    );
  }
  weekly.conclusion = "timed_out";
  assert.equal(qualifyWeekly({ weekly, receipts }), "weekly timeout");
});

test("a failed platform leg cannot qualify a successful weekly fuzz job", () => {
  const evidence = schedule();
  evidence.receipts[0]!.conclusion = "failure";
  assert.equal(qualifyWeekly(evidence), "inconclusive");
});

test("the base must be the measured revision and complete its job", () => {
  for (const change of [
    { tree: candidateTree },
    { conclusion: "failure" },
    { run: "" },
    { attempt: "" },
  ]) {
    const attempts = pairs();
    Object.assign(attempts[0]!.base, change);
    assert.equal(compare(attempts).verdict, "inconclusive");
  }
});
