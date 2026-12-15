import assert from "node:assert/strict";
import { test } from "node:test";
import { FlagSet } from "../flags/flagset.ts";
import { standaloneLaneFlags } from "./standalone-lanes.ts";

const io = {
  cwd: process.cwd(),
  env: { AGENTICS_EVAL_CODEX_GRADER: "local/default" },
};
const executable = (name: string) => "fake/" + name;

test("workspace keeps CLI model IDs and resolves subjects in lane order with independent graders", () => {
  const flags = new FlagSet("evals workspace");
  const lanes = standaloneLaneFlags(flags, "workspace");
  const parsed = flags.parse([
    "--codex",
    "org/model@rev+2",
    "--claude",
    "family/a:b",
    "--claude-grader-provider",
    "copilot",
    "--claude-grader",
    "judge/x@1",
    "--effort",
    "low",
    "--claude-effort",
    "high",
    "--claude-grader-effort",
    "max",
    "--timeout",
    "2m3s",
  ]);
  assert.deepEqual(parsed, { status: "ok" });
  const selected = lanes.selections(io, executable);
  assert.deepEqual(
    selected.map((lane) => lane.name),
    ["claude", "codex"],
  );
  assert.partialDeepStrictEqual(selected[0], {
    model: "family/a:b",
    executable: "fake/claude",
    effort: "high",
    graderProvider: "copilot",
    graderModel: "judge/x@1",
    graderExecutable: "fake/copilot",
    graderEffort: "max",
  });
  assert.partialDeepStrictEqual(selected[1], {
    model: "org/model@rev+2",
    executable: "fake/codex",
    effort: "low",
    graderModel: "local/default",
  });
  assert.equal(lanes.timeout(), 123_000_000_000n);
});

test("only run accepts repeated subjects and uses the last model", () => {
  for (const name of ["claude", "codex", "copilot", "agy"]) {
    const argv = ["--" + name, "old", "--" + name + "=new"];
    const run = new FlagSet("evals run");
    const lanes = standaloneLaneFlags(run, "run");
    assert.deepEqual(run.parse(argv), { status: "ok" });
    assert.equal(lanes.selections(io, executable)[0]?.model, "new");

    const workspace = new FlagSet("evals workspace");
    standaloneLaneFlags(workspace, "workspace");
    assert.deepEqual(workspace.parse(argv), {
      status: "error",
      message: `invalid value "new" for flag -${name}: flag specified more than once`,
    });
  }
});

test("workspace refuses missing subjects, blank models and implicit cross-provider models", () => {
  for (const [argv, message] of [
    [[], "select at least one provider"],
    [["--claude=", "--codex", "other"], "--claude must name a model"],
    [["--codex", "  "], "--codex must name a model"],
    [["--claude-grader", "judge"], "--claude-grader requires --claude"],
    [["--agy-effort", "low"], "--agy-effort requires --agy"],
    [
      ["--copilot-grader-effort", "max"],
      "--copilot-grader-effort requires --copilot",
    ],
    [
      ["--codex", "model", "--codex-grader-provider", "agy"],
      "--codex-grader-provider requires --codex-grader when changing provider",
    ],
  ] as const) {
    const flags = new FlagSet("evals workspace");
    const lanes = standaloneLaneFlags(flags, "workspace");
    assert.deepEqual(flags.parse([...argv]), { status: "ok" });
    assert.throws(() => lanes.selections(io, executable), { message });
  }
});

test("a missing cross-provider grader names the failed CLI", () => {
  const flags = new FlagSet("evals workspace");
  const lanes = standaloneLaneFlags(flags, "workspace");
  assert.deepEqual(
    flags.parse([
      "--codex",
      "s",
      "--codex-grader-provider",
      "agy",
      "--codex-grader",
      "judge",
    ]),
    { status: "ok" },
  );
  assert.throws(
    () =>
      lanes.selections(io, (name) => {
        if (name === "agy") throw new Error("missing");
        return executable(name);
      }),
    { message: "find agy: missing" },
  );
});

test("workspace defaults to 15 minutes and rejects invalid or repeated timeouts", () => {
  const flags = new FlagSet("evals workspace");
  assert.equal(
    standaloneLaneFlags(flags, "workspace").timeout(),
    900_000_000_000n,
  );
  for (const value of ["0", "-1s", "never"]) {
    const invalid = new FlagSet("evals workspace");
    const lanes = standaloneLaneFlags(invalid, "workspace");
    assert.deepEqual(invalid.parse(["--timeout", value]), { status: "ok" });
    assert.throws(lanes.timeout, {
      message: "--timeout must be a positive duration",
    });
  }
  assert.equal(
    flags.parse(["--timeout", "1s", "--timeout", "2s"]).status,
    "error",
  );
});
