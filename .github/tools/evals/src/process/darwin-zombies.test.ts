import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyDarwinGroupSignal,
  parseDarwinZombieGroup,
  type DarwinPsDeps,
  type DarwinPsRequest,
} from "./darwin-zombies.ts";

const permission = Object.assign(new Error("original EPERM"), {
  code: "EPERM",
  errno: 1,
});
function fixture() {
  const state = {
    now: 1000,
    stdout: "101 101 Z\n102 101 Z+\n",
    stderr: "",
    error: undefined as Error | undefined,
    afterRun: 1000,
    chunks: undefined as Buffer[] | undefined,
  };
  const calls: DarwinPsRequest[] = [];
  const deps: DarwinPsDeps = {
    now: () => state.now,
    env: [
      "LC_ALL=old",
      "LC_ALL_EXTRA=retain",
      "COMMAND_MODE=old",
      "command_mode=retain",
      "KEEP=secret",
    ],
    async run(request) {
      calls.push(request);
      for (const chunk of state.chunks ?? [Buffer.from(state.stdout)])
        request.stdout(chunk);
      request.stderr(Buffer.from(state.stderr));
      state.now = state.afterRun;
      return state.error ? { error: state.error } : {};
    },
  };
  return {
    state,
    calls,
    deps,
    classify(deadlineMs = 1500) {
      return classifyDarwinGroupSignal(
        permission,
        101,
        true,
        { naturalExit: true, deadlineMs },
        deps,
      );
    },
  };
}

for (const raw of [
  "101 101 Z",
  "101 101 Z+<>AELNSsVWX\n102 101 Zs",
  " 00101 00101 Z \n",
]) {
  test(`zombie parser accepts Go state and ID grammar ${JSON.stringify(raw)}`, () => {
    assert.doesNotThrow(() => parseDarwinZombieGroup(raw, 101));
  });
}
for (const [raw, message] of [
  ["", /no rows/],
  ["101 101", /fields/],
  ["101 101 Z extra", /fields/],
  ["0 101 Z", /process ID/],
  ["-1 101 Z", /process ID/],
  ["+101 101 Z", /process ID/],
  ["2147483648 101 Z", /process ID/],
  ["1e2 101 Z", /process ID/],
  ["101 102 Z", /foreign PGID/],
  ["101 0 Z", /foreign PGID/],
  ["101 101 Z\n101 101 Z", /repeats PID/],
  ["102 101 Z", /missing leader/],
  ["101 101 S", /live/],
  ["101 101 Z?", /live/],
  ["101 101 ZZ", /live/],
  ["101 101 Z\n\n102 101 Z", /fields/],
] as const) {
  // oracle: TestDarwinEPERMClassifierRejectsInvalidMembershipAndOutput
  test(`negative: zombie parser rejects ${JSON.stringify(raw)}`, () => {
    assert.throws(() => parseDarwinZombieGroup(raw, 101), message);
  });
}
test("natural unreaped EPERM uses exact ps argv, locale names and reserved bounded deadline", async () => {
  const f = fixture();
  assert.equal(await f.classify(), true);
  const request = f.calls[0]!;
  assert.equal(f.calls.length, 1);
  assert.equal(request.command, "/bin/ps");
  assert.deepEqual(request.args, ["-g", "101", "-o", "pid=,pgid=,stat="]);
  assert.deepEqual(request.env, [
    "LC_ALL_EXTRA=retain",
    "command_mode=retain",
    "KEEP=secret",
    "LC_ALL=C",
    "COMMAND_MODE=unix2003",
  ]);
  assert.equal(request.deadlineMs, 1150);
  assert.equal(request.cleanupDeadlineMs, 1250);
});
test("remaining allowance below 250ms reserves exactly 100ms", async () => {
  const f = fixture();
  assert.equal(await f.classify(1200), true);
  assert.equal(f.calls[0]!.deadlineMs, 1100);
  assert.equal(f.calls[0]!.cleanupDeadlineMs, 1200);
});
for (const eligibility of [
  "forced",
  "reaped",
  "omitted",
  "not EPERM",
] as const) {
  test(`negative: ${eligibility} never runs ps or forgives the signal`, async () => {
    const f = fixture();
    const error =
      eligibility === "not EPERM"
        ? Object.assign(new Error("ESRCH"), { code: "ESRCH", errno: 3 })
        : permission;
    const result = await classifyDarwinGroupSignal(
      error,
      101,
      eligibility !== "reaped",
      eligibility === "omitted"
        ? undefined
        : { naturalExit: eligibility !== "forced", deadlineMs: 1500 },
      f.deps,
    );
    assert.equal(result, false);
    assert.deepEqual(f.calls, []);
  });
}
for (const budget of [0, 99, 100]) {
  // oracle: TestDarwinEPERMClassifierChecksBudgetBeforePS
  test(`negative: insufficient remaining budget ${budget} never starts ps`, async () => {
    const f = fixture();
    await assert.rejects(
      f.classify(1000 + budget),
      /insufficient.*budget|deadline/i,
    );
    assert.deepEqual(f.calls, []);
  });
}
for (const scenario of [
  "deadline",
  "process",
  "stderr",
  "truncated",
  "parser",
] as const) {
  test(`negative: classifier precedence ${scenario} preserves original EPERM and classifier cause`, async () => {
    const f = fixture();
    f.state.stdout = "malformed";
    if (scenario !== "parser")
      f.state.chunks = [Buffer.alloc(65536, 120), Buffer.alloc(10, 120)];
    if (["deadline", "process", "stderr"].includes(scenario)) {
      f.state.chunks = [Buffer.alloc(65535, 120)];
      f.state.stderr = "sentinel diagnostic";
    }
    if (["deadline", "process"].includes(scenario))
      f.state.error = new Error("ps process failure sentinel");
    if (scenario === "deadline") f.state.afterRun = 1200;
    const expected = {
      deadline: /deadline|timed out/i,
      process: /ps failed.*process failure sentinel/i,
      stderr: /ps wrote stderr/i,
      truncated: /ps output exceeded 65536/i,
      parser: /fields/i,
    }[scenario];
    await assert.rejects(f.classify(), (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.errors[0], permission);
      assert.match(String(error.errors[1]), expected);
      assert.equal(error.errors.length, 2);
      return true;
    });
  });
}
test("negative: combined output cap continues accepting drained chunks without retaining unbounded bytes", async () => {
  const f = fixture();
  let drains = 0;
  f.deps.run = async (request) => {
    for (let i = 0; i < 80; i++) {
      request.stdout(Buffer.alloc(1024));
      drains++;
    }
    request.stderr(Buffer.alloc(1024));
    drains++;
    return {};
  };
  await assert.rejects(f.classify(), /output exceeded 65536/);
  assert.equal(drains, 81, "cap stopped draining producer");
});
test("negative: stderr plus stdout share the 64KiB cap", async () => {
  const f = fixture();
  f.state.chunks = [Buffer.alloc(65536)];
  f.state.stderr = "x";
  await assert.rejects(f.classify(), /output exceeded 65536/);
});

test("negative: retained stderr precedes truncation at the shared cap", async () => {
  const f = fixture();
  f.state.chunks = [Buffer.alloc(65535)];
  f.state.stderr = "xy";
  await assert.rejects(f.classify(), /ps wrote stderr/);
});
