#!/usr/bin/env node
// Runs the hooks module's Go tests and enforces its statement-coverage floor, for the validate workflow's go-suite job.
//   node .github/tools/src/scripts/ci-hooks-test.ts test    (COVERAGE=1 records the profile under RUNNER_TEMP)
//   node .github/tools/src/scripts/ci-hooks-test.ts floor   (reads that profile)
// Every tests leg measures work budgets separately without instrumentation. The job runs no `npm ci`, so we import Node
// built-ins and the dependency-free plugin/common.ts only.

import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { findCommand, spawnPlan } from "../plugin/common.ts";

export interface CommandResult {
  status: number | null;
  stdout: string;
  error?: Error;
  signal?: NodeJS.Signals | null;
}
// `capture` pipes stdout into the result; without it the child writes straight to this process's output.
export type CommandRun = (
  command: string,
  args: string[],
  options: {
    capture?: boolean;
    env?: Env;
    platform?: NodeJS.Platform;
  },
) => CommandResult;
export type Env = Readonly<Record<string, string | undefined>>;
export type Report = (message: string) => void;

const FLOOR = 90;
const BUDGET_TEST = "TestWorkBudgets";
const BUDGET_PATTERN = `^${BUDGET_TEST}$`;
const BUDGET_PACKAGE = "github.com/muehz/agentics/hooks/go/internal/shellwords";
const BUDGET_COUNT =
  /^(?:[ \t]*budget_limits_test\.go:[1-9]\d*: )?Checked 18 work budgets(?:\r?\n)?$/;
const USAGE = "usage: ci-hooks-test.ts test|floor";

// Resolves go through the shared PATH lookup and starts it without a shell, so a Windows shim is never spawned directly.
const nativeRun: CommandRun = (command, args, options) => {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const file = findCommand(command, env, platform) ?? command;
  const plan = spawnPlan(file, args, platform, env);
  const result = spawnSync(plan.file, plan.args, {
    env,
    encoding: "utf8",
    stdio: ["inherit", options.capture ? "pipe" : "inherit", "inherit"],
    maxBuffer: 64 * 1024 * 1024,
    windowsVerbatimArguments: plan.windowsVerbatimArguments,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    error: result.error,
    signal: result.signal,
  };
};

export interface Options {
  env?: Env;
  platform?: NodeJS.Platform;
  run?: CommandRun;
  write?: (line: string) => void;
  report?: Report;
}

// The exit status a failed go leaves for the step, reporting why when the status alone does not say.
function failure(result: CommandResult, report: Report): number {
  if (result.error) {
    report(`ci-hooks-test: cannot start go: ${result.error.message}`);
    return 1;
  }
  if (result.signal) {
    report(`ci-hooks-test: go was killed by ${result.signal}`);
    return 1;
  }
  return result.status && result.status !== 0 ? result.status : 1;
}

const succeeded = (result: CommandResult): boolean =>
  !result.error && !result.signal && result.status === 0;

// A package can pass when -run matched nothing or the only test skipped.
// Keep test output inside its run and require the package to finish last.
function checkedWorkBudgets(stdout: string): boolean {
  let next: "start" | "run" | "count" | "test pass" | "package pass" | "end" =
    "start";
  for (const line of stdout.replace(/\r?\n$/, "").split(/\r?\n/)) {
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(line);
    } catch {
      return false;
    }
    if (event?.Package !== BUDGET_PACKAGE) return false;
    const { Action, Test, Output, OutputType } = event;
    if (Action === "output") {
      if (typeof Output !== "string" || next === "start" || next === "end")
        return false;
      if (OutputType !== undefined && typeof OutputType !== "string")
        return false;
      const running = next === "count" || next === "test pass";
      if (Test !== (running ? BUDGET_TEST : undefined)) return false;
      if (Output.includes("Checked")) {
        if (
          next !== "count" ||
          OutputType !== undefined ||
          !BUDGET_COUNT.test(Output)
        )
          return false;
        next = "test pass";
      }
      continue;
    }
    if (Output !== undefined || OutputType !== undefined) return false;
    if (next === "start" && Action === "start" && Test === undefined)
      next = "run";
    else if (next === "run" && Action === "run" && Test === BUDGET_TEST)
      next = "count";
    else if (next === "test pass" && Action === "pass" && Test === BUDGET_TEST)
      next = "package pass";
    else if (next === "package pass" && Action === "pass" && Test === undefined)
      next = "end";
    else return false;
  }
  return next === "end";
}

function budgetStatus(
  result: CommandResult,
  write: Report,
  report: Report,
): number {
  if (succeeded(result) && checkedWorkBudgets(result.stdout)) {
    write("TestWorkBudgets: Checked 18 work budgets");
    return 0;
  }
  // Go puts fixture names, observed values and limits on captured stdout.
  if (result.stdout) write(result.stdout);
  if (!succeeded(result)) return failure(result, report);
  report("ci-hooks-test: incomplete or invalid TestWorkBudgets result");
  return 1;
}

// Returns the exit status of the step.
export function main(argv: string[], options: Options = {}): number {
  const env = options.env ?? process.env;
  const run = options.run ?? nativeRun;
  const write = options.write ?? console.log;
  const report = options.report ?? console.error;
  const runOptions = { env, platform: options.platform };
  const mode = argv.length === 1 ? argv[0] : undefined;
  if (mode !== "test" && mode !== "floor") {
    report(USAGE);
    return 2;
  }

  const temp = env["RUNNER_TEMP"] ?? "";
  const coverage = mode === "floor" || (env["COVERAGE"] ?? "") !== "";
  if (coverage && temp === "") {
    report("ci-hooks-test: RUNNER_TEMP is not set");
    return 1;
  }
  const profile = path.join(temp, "coverage", "hooks.out");

  if (mode === "test") {
    const test = ["test", "-C", "hooks/go", "-count=1"];
    const args = [...test, "-skip", BUDGET_PATTERN, "./..."];
    if (coverage) {
      mkdirSync(path.join(temp, "coverage"), { recursive: true });
      args.push("-coverpkg=./...", `-coverprofile=${profile}`);
    }
    const result = run("go", args, runOptions);
    const budget = run(
      "go",
      [...test, "-json", "-run", BUDGET_PATTERN, "./internal/shellwords"],
      {
        ...runOptions,
        capture: true,
        env: { ...env, CGO_ENABLED: "0", GOFLAGS: "" },
      },
    );
    const status = budgetStatus(budget, write, report);
    return succeeded(result) ? status : failure(result, report);
  }

  const listing = run(
    "go",
    ["-C", "hooks/go", "tool", "cover", `-func=${profile}`],
    { ...runOptions, capture: true },
  );
  if (!succeeded(listing)) return failure(listing, report);
  const line = listing.stdout
    .split(/\r?\n/)
    .map((text) => text.trim().split(/\s+/))
    .find((fields) => fields[0] === "total:");
  const total = line?.[line.length - 1]?.replace("%", "") ?? "";
  if (total === "") {
    write("::error::The coverage profile has no total line.");
    return 1;
  }
  write(`hooks/go statement coverage: ${total}%`);
  if (!(Number(total) >= FLOOR)) {
    write(
      `::error::Statement coverage is ${total}%, under the ${FLOOR}% floor. Add cases for the uncovered branches (go tool cover -func) rather than lowering the floor.`,
    );
    return 1;
  }
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
