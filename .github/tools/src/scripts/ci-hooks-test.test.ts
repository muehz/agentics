import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { writeLauncher } from "../entrypoint/testing/harness.ts";
import {
  type CommandResult,
  type CommandRun,
  type Env,
  main,
} from "./ci-hooks-test.ts";

const MODULE = path.join(import.meta.dirname, "ci-hooks-test.ts");

interface Call {
  command: string;
  args: string[];
  capture: boolean | undefined;
  env: Env | undefined;
}

const PACKAGE = "github.com/muehz/agentics/hooks/go/internal/shellwords";
const TEST = "TestWorkBudgets";
const START = { Package: PACKAGE, Action: "start" };
const RUN = { Package: PACKAGE, Test: TEST, Action: "run" };
const CHECKED = {
  ...RUN,
  Action: "output",
  Output: "    budget_limits_test.go:173: Checked 18 work budgets\n",
};
const PASS = { ...RUN, Action: "pass", Elapsed: 0.15 };
const DONE = { ...START, Action: "pass", Elapsed: 0.164 };

function events(...rows: unknown[]): string {
  return rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
}

const VALID = events(
  START,
  RUN,
  { ...CHECKED, Output: "=== RUN   TestWorkBudgets\n", OutputType: "frame" },
  { ...CHECKED, Output: "    budget_limits_test.go:162: rescan rejected\n" },
  CHECKED,
  {
    ...CHECKED,
    Output: "--- PASS: TestWorkBudgets (0.15s)\n",
    OutputType: "frame",
  },
  PASS,
  { ...START, Action: "output", Output: "PASS\n", OutputType: "frame" },
  { ...START, Action: "output", Output: `ok  \t${PACKAGE}\t0.163s\n` },
  DONE,
);

function fakes(
  result: CommandResult = { status: 0, stdout: "" },
  budget: CommandResult = { status: 0, stdout: VALID },
) {
  const calls: Call[] = [];
  const out: string[] = [];
  const errors: string[] = [];
  const run: CommandRun = (command, args, options) => {
    calls.push({ command, args, capture: options.capture, env: options.env });
    return args.includes("-json") ? budget : result;
  };
  return {
    calls,
    out,
    errors,
    run,
    write: (line: string) => out.push(line),
    report: (line: string) => errors.push(line),
  };
}

function runnerTemp(t: test.TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentics-hooks-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const GO_TEST = [
  "test",
  "-C",
  "hooks/go",
  "-count=1",
  "-skip",
  "^TestWorkBudgets$",
  "./...",
];
const BUDGET = [
  "test",
  "-C",
  "hooks/go",
  "-count=1",
  "-json",
  "-run",
  "^TestWorkBudgets$",
  "./internal/shellwords",
];

test("a successful suite with no work budget result fails the tests leg", () => {
  const f = fakes(undefined, { status: 0, stdout: "" });
  assert.equal(main(["test"], { env: {}, ...f }), 1);
  assert.match(f.errors.join("\n"), /incomplete or invalid TestWorkBudgets/);
});

const SKIP = { ...RUN, Action: "skip" };
const OTHER = "TestWorkBudgetControls";
for (const [name, stdout] of Object.entries({
  "no matching test": events(START, DONE),
  "only another test passed": VALID.replaceAll(TEST, OTHER),
  "another test passed and budgets skipped": events(
    START,
    { ...RUN, Test: OTHER },
    { ...PASS, Test: OTHER },
    RUN,
    SKIP,
    DONE,
  ),
  "test skipped despite package pass": events(START, RUN, SKIP, DONE),
  "skip followed by pass": events(START, RUN, CHECKED, SKIP, PASS, DONE),
  "test failure": events(
    START,
    RUN,
    CHECKED,
    { ...PASS, Action: "fail" },
    DONE,
  ),
  "package failure": events(START, RUN, CHECKED, PASS, {
    ...DONE,
    Action: "fail",
  }),
  "wrong package": VALID.replaceAll(PACKAGE, "other/shellwords"),
  "missing start": events(RUN, CHECKED, PASS, DONE),
  "missing run": events(START, CHECKED, PASS, DONE),
  "missing count": events(START, RUN, PASS, DONE),
  "partial count": VALID.replace("Checked 18", "Checked 17"),
  "negative count": VALID.replace("Checked 18", "Checked -18"),
  "framing text as count": events(
    START,
    RUN,
    { ...CHECKED, OutputType: "frame" },
    PASS,
    DONE,
  ),
  "negated count": VALID.replace("Checked 18", "not Checked 18"),
  "extra text": VALID.replace("work budgets", "work budgets skipped"),
  "other test's count": events(
    START,
    RUN,
    { ...CHECKED, Test: OTHER },
    PASS,
    DONE,
  ),
  "package count": events(
    START,
    RUN,
    { ...CHECKED, Test: undefined },
    PASS,
    DONE,
  ),
  "missing test pass": events(START, RUN, CHECKED, DONE),
  "missing package pass": events(START, RUN, CHECKED, PASS),
  "repeated run": events(START, RUN, RUN, CHECKED, PASS, DONE),
  "repeated count": events(START, RUN, CHECKED, CHECKED, PASS, DONE),
  "repeated test pass": events(START, RUN, CHECKED, PASS, PASS, DONE),
  "repeated package pass": events(START, RUN, CHECKED, PASS, DONE, DONE),
  "second execution": VALID + VALID,
  "count before run": events(START, CHECKED, RUN, PASS, DONE),
  "count after pass": events(START, RUN, PASS, CHECKED, DONE),
  "early package pass": events(START, RUN, CHECKED, DONE, PASS),
  "truncated JSON": VALID + '{"Action":',
  "invalid event": events(START, RUN, null, CHECKED, PASS, DONE),
  "non-string output": events(
    START,
    RUN,
    { ...CHECKED, Output: 18 },
    CHECKED,
    PASS,
    DONE,
  ),
  "malformed output type": events(
    START,
    RUN,
    { ...CHECKED, Output: "log\n", OutputType: 42 },
    CHECKED,
    PASS,
    DONE,
  ),
  "unexpected action": events(
    START,
    RUN,
    { ...RUN, Action: "unknown" },
    CHECKED,
    PASS,
    DONE,
  ),
})) {
  test(`work budget evidence rejects ${name}`, () => {
    const f = fakes(undefined, { status: 0, stdout });
    assert.equal(main(["test"], { env: {}, ...f }), 1);
    assert.match(f.errors.join("\n"), /incomplete or invalid TestWorkBudgets/);
  });
}

test("a complete work budget result cannot mask a process failure", () => {
  for (const [result, expected, message] of [
    [{ status: 8 }, 8, undefined],
    [{ status: null }, 1, undefined],
    [
      { status: null, error: new Error("spawn go ENOENT") },
      1,
      /cannot start go/,
    ],
    [{ status: null, signal: "SIGTERM" }, 1, /go was killed by SIGTERM/],
  ] as const) {
    const f = fakes(undefined, { ...result, stdout: VALID });
    assert.equal(main(["test"], { env: {}, ...f }), expected);
    if (message) assert.match(f.errors.join("\n"), message);
    assert.deepEqual(f.out, [VALID]);
  }
});

test("a failed suite retains its own exit code and the budget failure details", () => {
  const f = fakes(
    { status: 3, stdout: "" },
    { status: 1, stdout: "benign/16384/scan allocations observed=1 limit=0" },
  );
  assert.equal(main(["test"], { env: {}, ...f }), 3);
  assert.equal(f.calls.length, 2);
  assert.match(f.out.join("\n"), /allocations observed=1 limit=0/);
});

test("test with COVERAGE records one profile over every package and creates its directory", (t) => {
  const temp = runnerTemp(t);
  const f = fakes();
  const status = main(["test"], {
    env: { COVERAGE: "1", RUNNER_TEMP: temp },
    run: f.run,
    write: f.write,
    report: f.report,
  });
  assert.equal(status, 0);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0]!.command, "go");
  assert.deepEqual(f.calls[0]!.args, [
    ...GO_TEST,
    "-coverpkg=./...",
    `-coverprofile=${path.join(temp, "coverage", "hooks.out")}`,
  ]);
  assert.ok(fs.statSync(path.join(temp, "coverage")).isDirectory());
  assert.notEqual(f.calls[0]!.capture, true);
});

test("test without COVERAGE, or with an empty one, runs plain go test and makes no directory", (t) => {
  const temp = runnerTemp(t);
  for (const env of [
    { RUNNER_TEMP: temp },
    { COVERAGE: "", RUNNER_TEMP: temp },
  ]) {
    const f = fakes();
    assert.equal(main(["test"], { env, ...f }), 0);
    assert.deepEqual(f.calls[0]!.args, GO_TEST);
  }
  assert.equal(fs.existsSync(path.join(temp, "coverage")), false);
});

test("each tests platform runs one uninstrumented work budget command", (t) => {
  const temp = runnerTemp(t);
  for (const platform of ["linux", "win32", "darwin"] as const) {
    const env = {
      RUNNER_TEMP: temp,
      COVERAGE: platform === "linux" ? "1" : "",
      GOFLAGS: "-race -cover",
      CGO_ENABLED: "1",
      GOTOOLCHAIN: "local",
    };
    const f = fakes();
    assert.equal(main(["test"], { env, platform, ...f }), 0);
    assert.equal(f.calls.length, 2);
    assert.deepEqual(f.calls[0]!.env, {
      ...env,
      GOFLAGS: "-race -cover",
      CGO_ENABLED: "1",
    });
    assert.deepEqual(f.out, ["TestWorkBudgets: Checked 18 work budgets"]);
    assert.deepEqual(f.calls[1], {
      command: "go",
      args: BUDGET,
      capture: true,
      env: { ...env, GOFLAGS: "", CGO_ENABLED: "0" },
    });
  }
});

test("the native Go child receives the work budget environment", (t) => {
  const temp = runnerTemp(t);
  const recorder = path.join(temp, "record.mjs");
  fs.writeFileSync(
    recorder,
    `
    import { appendFileSync } from "node:fs";
    const { GOFLAGS, CGO_ENABLED, TEST_SENTINEL } = process.env;
    appendFileSync(new URL("./calls", import.meta.url), JSON.stringify([GOFLAGS, CGO_ENABLED, TEST_SENTINEL]) + "\\n");
    if (process.argv.includes("-json")) process.stdout.write(${JSON.stringify(VALID)});
  `,
  );
  writeLauncher(temp, "go", recorder);
  const env = {
    PATH: temp,
    GOFLAGS: "-race",
    CGO_ENABLED: "1",
    TEST_SENTINEL: "child",
  };
  const status = main(["test"], { env, write: () => {} });
  assert.deepEqual(
    fs
      .readFileSync(path.join(temp, "calls"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
    [
      ["-race", "1", "child"],
      ["", "0", "child"],
    ],
  );
  assert.equal(status, 0);
});

test("test exits with the status of go test", () => {
  const f = fakes({ status: 3, stdout: "" });
  assert.equal(main(["test"], { env: {}, ...f }), 3);
});

test("test reports a go that cannot start or was killed and exits nonzero", () => {
  const failed = fakes({
    status: null,
    stdout: "",
    error: new Error("spawn go ENOENT"),
  });
  assert.notEqual(main(["test"], { env: {}, ...failed }), 0);
  assert.match(failed.errors.join("\n"), /^ci-hooks-test: cannot start go/);
  const killed = fakes({ status: null, stdout: "", signal: "SIGKILL" });
  assert.notEqual(main(["test"], { env: {}, ...killed }), 0);
  assert.match(killed.errors.join("\n"), /^ci-hooks-test: go was killed by/);
});

test("test with COVERAGE but no RUNNER_TEMP exits nonzero and runs nothing", () => {
  const f = fakes();
  assert.notEqual(
    main(["test"], { env: { COVERAGE: "1" }, run: f.run, report: f.report }),
    0,
  );
  assert.equal(f.calls.length, 0);
  assert.match(f.errors.join("\n"), /^ci-hooks-test: RUNNER_TEMP is not set/);
});

function floor(total: string | null, runResult?: Partial<CommandResult>) {
  const listing =
    total === null
      ? "ok/a.go:1:\tf\t100.0%\n"
      : `ok/a.go:1:\tf\t100.0%\ntotal:\t\t(statements)\t${total}%\n`;
  const f = fakes({ status: 0, stdout: listing, ...runResult });
  const status = main(["floor"], {
    env: { RUNNER_TEMP: "/tmp/r" },
    run: f.run,
    write: f.write,
    report: f.report,
  });
  return { ...f, status };
}

test("floor reads the profile with go tool cover from hooks/go", () => {
  const f = floor("95.3");
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0]!.command, "go");
  assert.deepEqual(f.calls[0]!.args, [
    "-C",
    "hooks/go",
    "tool",
    "cover",
    `-func=${path.join("/tmp/r", "coverage", "hooks.out")}`,
  ]);
  assert.equal(f.calls[0]!.capture, true);
});

test("floor passes at 95.3 and at exactly 90.0 and prints the total", () => {
  for (const total of ["95.3", "90.0"]) {
    const f = floor(total);
    assert.equal(f.status, 0, total);
    assert.deepEqual(f.out, [`hooks/go statement coverage: ${total}%`]);
  }
});

test("floor fails at 89.9 with the exact message", () => {
  const f = floor("89.9");
  assert.equal(f.status, 1);
  assert.deepEqual(f.out, [
    "hooks/go statement coverage: 89.9%",
    "::error::Statement coverage is 89.9%, under the 90% floor. Add cases for the uncovered branches (go tool cover -func) rather than lowering the floor.",
  ]);
});

test("floor fails when the listing has no total line", () => {
  const f = floor(null);
  assert.equal(f.status, 1);
  assert.deepEqual(f.out, ["::error::The coverage profile has no total line."]);
});

test("floor fails when go tool cover fails or cannot start", () => {
  const failed = floor("99.0", { status: 2 });
  assert.equal(failed.status, 2);
  assert.deepEqual(failed.out, []);
  const missing = floor("99.0", {
    status: null,
    error: new Error("spawn go ENOENT"),
  });
  assert.notEqual(missing.status, 0);
  assert.match(missing.errors.join("\n"), /^ci-hooks-test: cannot start go/);
});

test("floor without RUNNER_TEMP exits nonzero and runs nothing", () => {
  const f = fakes();
  assert.notEqual(
    main(["floor"], { env: {}, run: f.run, report: f.report }),
    0,
  );
  assert.equal(f.calls.length, 0);
});

test("a missing or unknown subcommand prints the usage and exits 2", () => {
  for (const argv of [[], ["bogus"], ["test", "extra"]]) {
    const f = fakes();
    assert.equal(main(argv, { env: {}, run: f.run, report: f.report }), 2);
    assert.deepEqual(f.errors, ["usage: ci-hooks-test.ts test|floor"]);
    assert.equal(f.calls.length, 0);
  }
});

test("run as a script, the module sets the exit status", () => {
  const result = spawnSync(process.execPath, [MODULE], { encoding: "utf8" });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /usage: ci-hooks-test\.ts test\|floor/);
});
