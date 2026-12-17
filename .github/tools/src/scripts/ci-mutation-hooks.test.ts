import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import test from "node:test";
import YAML from "yaml";
import {
  type CommandRun,
  fileShards,
  FLOW,
  FLOW_SHARDS,
  mutateHooks,
} from "./ci-mutation-hooks.ts";
import { excludePatterns } from "./mutation-gremlins.ts";

const MODULE = "github.com/muehz/agentics/hooks/go";
const LISTING = [
  `${MODULE}/internal/shellwords`,
  `${MODULE}/internal/commandguard`,
  `${MODULE}/internal/secretsguard`,
  `${MODULE}/cmd/hook`,
  `${MODULE}/internal/conformance`,
  `${MODULE}/internal/flow`,
  `${MODULE}/internal/hosttest`,
  `${MODULE}/internal/alpha`,
  `${MODULE}/cmd/sourcedigest`,
  `${MODULE}/internal/commandguardian`,
  "",
].join("\n");

interface Call {
  command: string;
  args: string[];
  cwd: string | undefined;
  capture: boolean | undefined;
}

function fakes(listing: { status: number | null; stdout: string }) {
  const calls: Call[] = [];
  const run: CommandRun = (command, args, options) => {
    calls.push({
      command,
      args,
      cwd: options.cwd,
      capture: options.capture,
    });
    if (command === "go") return listing;
    return { status: 0, stdout: "" };
  };
  return { calls, run };
}

test("rest lists the module's packages with go list in hooks/go", () => {
  const { calls, run } = fakes({ status: 0, stdout: LISTING });
  mutateHooks({ TARGET: "rest" }, run);
  assert.equal(calls[0]!.command, "go");
  assert.deepEqual(calls[0]!.args, [
    "list",
    "-f",
    "{{if .GoFiles}}{{.ImportPath}}{{end}}",
    "./...",
  ]);
  assert.equal(path.basename(path.dirname(calls[0]!.cwd ?? "")), "hooks");
  assert.equal(path.basename(calls[0]!.cwd ?? ""), "go");
});

test("rest rewrites the module prefix and drops the excluded packages, and nothing else", () => {
  const { calls, run } = fakes({ status: 0, stdout: LISTING });
  assert.equal(mutateHooks({ TARGET: "rest" }, run), 0);
  assert.equal(calls.length, 2);
  assert.equal(calls[1]!.command, "node");
  assert.deepEqual(calls[1]!.args, [
    ".github/tools/src/scripts/mutation-gremlins.ts",
    "--packages",
    "./internal/alpha",
    "./cmd/sourcedigest",
    "./internal/commandguardian",
  ]);
  assert.equal(calls[1]!.cwd, undefined);
});

test("rest rejects duplicate inventory before launching gremlins", () => {
  const messages: string[] = [];
  const { run, calls } = fakes({
    status: 0,
    stdout: LISTING + MODULE + "/internal/alpha\n",
  });
  assert.equal(
    mutateHooks({ TARGET: "rest" }, run, (m) => messages.push(m)),
    1,
  );
  assert.match(messages.join("\n"), /duplicate package .\/internal\/alpha/);
  assert.equal(calls.length, 1);
});

test("any other target is the one package and go list is not run", () => {
  const { calls, run } = fakes({ status: 0, stdout: LISTING });
  assert.equal(mutateHooks({ TARGET: "./internal/hooktool" }, run), 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.command, "node");
  assert.deepEqual(calls[0]!.args.slice(1), [
    "--packages",
    "./internal/hooktool",
  ]);
});

const FLOW_DIR = path.resolve(
  import.meta.dirname,
  "../../../../hooks/go/internal/flow",
);
// Independent of fileShards: the top-level files the unsharded package run mutates.
function sources(dir: string) {
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".go") && !name.endsWith("_test.go"))
    .sort();
}
function lines(dir: string, name: string) {
  return fs.readFileSync(path.join(dir, name), "utf8").split("\n").length;
}

test("a flow shard runs only its files of the flow package and go list is not run", () => {
  const shards = fileShards(FLOW_DIR, FLOW_SHARDS);
  for (let n = 1; n <= FLOW_SHARDS; n++) {
    const { calls, run } = fakes({ status: 0, stdout: LISTING });
    assert.equal(mutateHooks({ TARGET: `flow-${n}` }, run), 0);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]!.args.slice(1), [
      "--files",
      FLOW,
      ...shards[n - 1]!,
    ]);
  }
});

test("a flow shard past the shard count fails before any run", () => {
  const target = `flow-${FLOW_SHARDS + 1}`;
  const messages: string[] = [];
  const { calls, run } = fakes({ status: 0, stdout: LISTING });
  assert.equal(
    mutateHooks({ TARGET: target }, run, (m) => messages.push(m)),
    1,
  );
  assert.equal(calls.length, 0);
  assert.deepEqual(messages, [`ci-mutation-hooks: ${target} has no files`]);
});

test("the flow shards partition exactly the files the unsharded run mutates", () => {
  const all = sources(FLOW_DIR);
  const shards = fileShards(FLOW_DIR, FLOW_SHARDS);
  assert.equal(shards.length, FLOW_SHARDS);
  for (const shard of shards) assert.ok(shard.length > 0);
  assert.deepEqual(shards.flat().sort(), all);
  // gremlins mutates a shard's files and excludes the rest by pattern.
  const mutated = shards.flatMap((shard) =>
    all.filter(
      (name) =>
        !excludePatterns(all, shard).some(
          (pattern) => pattern !== "/" && new RegExp(pattern).test(name),
        ),
    ),
  );
  assert.deepEqual(mutated.sort(), all);
  assert.deepEqual(fileShards(FLOW_DIR, FLOW_SHARDS), shards);
});

test("the flow shards stay within one file's lines of each other", () => {
  const sizes = fileShards(FLOW_DIR, FLOW_SHARDS).map((shard) =>
    shard.reduce((sum, name) => sum + lines(FLOW_DIR, name), 0),
  );
  const largest = Math.max(
    ...sources(FLOW_DIR).map((name) => lines(FLOW_DIR, name)),
  );
  assert.ok(
    Math.max(...sizes) - Math.min(...sizes) <= largest,
    `unbalanced shards: ${sizes.join(", ")}`,
  );
});

test("a new flow file lands in exactly one shard with no edit, and line endings do not move files", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flow-shards-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of sources(FLOW_DIR))
    fs.writeFileSync(
      path.join(dir, name),
      fs
        .readFileSync(path.join(FLOW_DIR, name), "utf8")
        .replace(/\r?\n/g, "\r\n"),
    );
  assert.deepEqual(
    fileShards(dir, FLOW_SHARDS),
    fileShards(FLOW_DIR, FLOW_SHARDS),
  );
  fs.writeFileSync(path.join(dir, "added.go"), "package flow\n\nvar x = 1\n");
  fs.writeFileSync(path.join(dir, "added_test.go"), "package flow\n");
  const shards = fileShards(dir, FLOW_SHARDS);
  assert.equal(shards.filter((shard) => shard.includes("added.go")).length, 1);
  assert.deepEqual(shards.flat().sort(), sources(dir));
});

test("a failing go list exits nonzero and starts no mutation run", () => {
  const { calls, run } = fakes({ status: 3, stdout: "" });
  assert.equal(mutateHooks({ TARGET: "rest" }, run), 3);
  assert.deepEqual(
    calls.map((c) => c.command),
    ["go"],
  );
});

test("a go list that cannot start exits nonzero", () => {
  const run: CommandRun = () => ({
    status: null,
    stdout: "",
    error: new Error("spawn go ENOENT"),
  });
  assert.notEqual(mutateHooks({ TARGET: "rest" }, run), 0);
});

test("a listing with nothing left after the exclusions exits nonzero and starts no mutation run", () => {
  const { calls, run } = fakes({
    status: 0,
    stdout: `${MODULE}/cmd/hook\n`,
  });
  assert.notEqual(mutateHooks({ TARGET: "rest" }, run), 0);
  assert.equal(calls.length, 1);
});

test("the exit status of the mutation run is the exit status of the step", () => {
  const run: CommandRun = (command) =>
    command === "go"
      ? { status: 0, stdout: `${MODULE}/internal/alpha\n` }
      : { status: 7, stdout: "" };
  assert.equal(mutateHooks({ TARGET: "rest" }, run), 7);
});

test("a missing or empty TARGET exits nonzero and runs nothing", () => {
  for (const env of [{}, { TARGET: "" }]) {
    const { calls, run } = fakes({ status: 0, stdout: LISTING });
    assert.notEqual(mutateHooks(env, run), 0);
    assert.equal(calls.length, 0);
  }
});

test("only go list is captured; the mutation run's output goes straight to the log", () => {
  const { calls, run } = fakes({ status: 0, stdout: LISTING });
  mutateHooks({ TARGET: "rest" }, run);
  assert.equal(calls[0]!.capture, true);
  assert.notEqual(calls[1]!.capture, true);
  const single = fakes({ status: 0, stdout: "" });
  mutateHooks({ TARGET: "./internal/alpha" }, single.run);
  assert.notEqual(single.calls[0]!.capture, true);
});

test("a command that cannot start is reported on stderr", () => {
  const messages: string[] = [];
  const run: CommandRun = () => ({
    status: null,
    stdout: "",
    error: new Error("spawn go ENOENT"),
  });
  assert.equal(
    mutateHooks({ TARGET: "rest" }, run, (m) => messages.push(m)),
    1,
  );
  assert.deepEqual(messages, [
    "ci-mutation-hooks: cannot start go: spawn go ENOENT",
  ]);
});

test("a child killed by a signal is reported on stderr", () => {
  const messages: string[] = [];
  const run: CommandRun = () => ({
    status: null,
    stdout: "",
    signal: "SIGKILL",
  });
  assert.equal(
    mutateHooks({ TARGET: "./internal/alpha" }, run, (m) => messages.push(m)),
    1,
  );
  assert.deepEqual(messages, ["ci-mutation-hooks: node was killed by SIGKILL"]);
});

test("an empty rest listing says so", () => {
  const messages: string[] = [];
  const { run } = fakes({ status: 0, stdout: `${MODULE}/cmd/hook\n` });
  assert.equal(
    mutateHooks({ TARGET: "rest" }, run, (m) => messages.push(m)),
    1,
  );
  assert.deepEqual(messages, [
    "ci-mutation-hooks: no packages left to mutate after the exclusions",
  ]);
});

test("the workflow step runs this module with TARGET in its env", () => {
  const file = path.resolve(
    import.meta.dirname,
    "../../../../.github/workflows/validate-mutation.yml",
  );
  const workflow = YAML.parse(fs.readFileSync(file, "utf8"));
  const steps: { name?: string; run?: string; env?: Record<string, string> }[] =
    workflow.jobs["mutation-full"].steps;
  const step = steps.find((s) => s.name === "Mutate hooks/go packages");
  assert.ok(step);
  assert.equal(
    step.run?.trim(),
    "node .github/tools/src/scripts/ci-mutation-hooks.ts",
  );
  assert.ok(step.env && "TARGET" in step.env);
});
