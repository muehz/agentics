interface Step {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  id?: string;
  with?: Record<string, string | number | boolean>;
  env?: Record<string, string>;
}
interface Entry {
  id: string;
  tool: string;
  target: string;
}
interface Job {
  steps: Step[];
  if: string;
  env?: Record<string, string>;
  permissions?: unknown;
  needs?: string[];
  "timeout-minutes"?: number;
  strategy?: { "fail-fast": boolean; matrix: { include: Entry[] } };
}
interface Workflow {
  permissions: unknown;
  on: Record<
    string,
    {
      inputs: {
        fresh: { type: string };
      };
    }
  >;
  jobs: Record<string, Job>;
}
function readWorkflow(file = FILE): Workflow {
  return YAML.parse(fs.readFileSync(file, "utf8"));
}
import { areaSources } from "./mutation-stryker.ts";
import { collectWeekly, weeklyTargets } from "./mutation-weekly.ts";
import {
  goTarget,
  gremlinsResult,
  strykerReport,
} from "./testing/mutation-reports.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import YAML from "yaml";

const FILE = path.resolve(
  import.meta.dirname,
  "../../../../.github/workflows/validate-mutation.yml",
);
const CALLER = path.resolve(
  import.meta.dirname,
  "../../../../.github/workflows/validate.yml",
);
interface CallerJob {
  if: string;
  uses: string;
  with: Record<string, string | boolean>;
  permissions?: unknown;
}
const MUTATION_JOBS = ["mutation-full", "mutation-summary"];

test("the mutation jobs are read-only, secret-free, and pinned", () => {
  const workflow = readWorkflow();
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.deepEqual(Object.keys(workflow.on), ["workflow_call"]);
  assert.deepEqual(Object.keys(workflow.jobs), MUTATION_JOBS);
  assert.doesNotMatch(YAML.stringify(workflow), /GH_TOKEN|github\.token/);
  const caller = (
    YAML.parse(fs.readFileSync(CALLER, "utf8")) as {
      jobs: Record<string, CallerJob>;
    }
  ).jobs["mutation"]!;
  assert.equal(
    caller.permissions,
    undefined,
    "the caller must not widen the token",
  );
  const lockfile = YAML.parse(
    fs.readFileSync(
      path.resolve(
        import.meta.dirname,
        "../../../../.github/workflows/actions.lock",
      ),
      "utf8",
    ),
  ) as {
    workflows: Record<string, string[]>;
    dependencies: Record<string, { commit?: string }>;
  };
  const locked = new Set(
    lockfile.workflows[".github/workflows/validate-mutation.yml"] ?? [],
  );
  for (const id of MUTATION_JOBS) {
    const job = workflow.jobs[id]!;
    assert.equal(job.permissions, undefined, `${id} must not widen the token`);
    assert.doesNotMatch(YAML.stringify(job), /secrets\./, id);
    for (const step of job.steps) {
      if (step.uses === undefined) continue;
      assert.match(step.uses, /^[\w.-]+\/[\w.-]+@v\d+\.\d+\.\d+$/, step.uses);
      assert.ok(
        locked.has(step.uses),
        `${step.uses} must be locked in actions.lock`,
      );
      assert.match(
        lockfile.dependencies[step.uses]?.commit ?? "",
        /^sha1-[0-9a-f]{40}$/,
        `${step.uses} must resolve to a 40-hex commit in actions.lock`,
      );
    }
  }
});

test("mutation Go caches use the existing hooks module definition", () => {
  const workflow = readWorkflow();
  for (const name of MUTATION_JOBS) {
    for (const step of workflow.jobs[name]!.steps) {
      if (!step.uses?.startsWith("actions/setup-go@")) continue;
      assert.equal(step.with!["go-version-file"], "hooks/go/go.mod", name);
      assert.equal(
        step.with!["cache-dependency-path"],
        "hooks/go/go.mod",
        name,
      );
      assert.ok(
        fs.existsSync(
          path.resolve(
            import.meta.dirname,
            "../../../..",
            step.with!["cache-dependency-path"],
          ),
        ),
        `${name} cache input must exist in the checkout`,
      );
    }
  }
});

test("gremlins is installed from one pinned version value", () => {
  const text = fs.readFileSync(FILE, "utf8");
  assert.equal(
    readWorkflow().jobs["mutation-full"]!.env?.GREMLINS_VERSION,
    "v0.6.0",
  );
  assert.equal(text.match(/GREMLINS_VERSION: /g)!.length, 1);
  assert.match(
    text,
    /go install "github\.com\/go-gremlins\/gremlins\/cmd\/gremlins@\$\{GREMLINS_VERSION\}"/,
  );
  const makefile = fs.readFileSync(
    path.join(import.meta.dirname, "../../../../hooks/go/Makefile"),
    "utf8",
  );
  assert.equal(makefile.match(/^GREMLINS_VERSION \?= (\S+)$/m)?.[1], "v0.6.0");
});

test("weekly and manual runs share all twenty-four targets and the 360-minute limit", () => {
  const workflow = readWorkflow();
  const caller = YAML.parse(fs.readFileSync(CALLER, "utf8")) as {
    on: Record<string, { inputs: Record<string, { type: string }> }>;
    jobs: Record<string, CallerJob>;
  };
  assert.deepEqual(caller.jobs["mutation"], {
    name: "Mutation",
    if: "github.event_name == 'workflow_dispatch'",
    uses: "./.github/workflows/validate-mutation.yml",
    with: { fresh: "${{ inputs.fresh }}" },
  });
  assert.equal(caller.on.workflow_dispatch!.inputs.fresh!.type, "boolean");
  assert.deepEqual(caller.jobs["weekly-matrix"], {
    name: "Mutation / Weekly",
    if: "github.event_name == 'schedule'",
    uses: "./.github/workflows/validate-mutation.yml",
    with: { fresh: true },
  });
  const job = workflow.jobs["mutation-full"]!;
  assert.equal(job["timeout-minutes"], 360);
  assert.equal(job.strategy!["fail-fast"], false);
  const targets = job.strategy!.matrix.include;
  assert.deepEqual(targets, weeklyTargets, "weekly matrix identities");
  const entries = targets.map((e) => `${e.tool} ${e.target}`);
  assert.deepEqual(entries, [
    "gremlins shellwords-1",
    "gremlins shellwords-2",
    "gremlins shellwords-3",
    "gremlins shellwords-4",
    "gremlins shellwords-5",
    "gremlins ./internal/commandguard",
    "gremlins ./internal/secretsguard",
    "gremlins ./cmd/hook",
    "gremlins flow-1",
    "gremlins flow-2",
    "gremlins flow-3",
    "gremlins ./internal/conformance",
    "gremlins rest",
    "stryker conformance-1",
    "stryker conformance-2",
    "stryker conformance-3",
    "stryker conformance-4",
    "stryker .github/tools/src/release/commands",
    "stryker release-rest-1",
    "stryker release-rest-2",
    "stryker tools-rest-1",
    "stryker tools-rest-2",
    "stryker tools-rest-3",
    "stryker tools-rest-4",
  ]);
  const summary = workflow.jobs["mutation-summary"]!;
  assertManualSummary(summary, targets.length);
  const disconnected = structuredClone(summary);
  delete disconnected.needs;
  assert.throws(
    () => assertManualSummary(disconnected, targets.length),
    /manual Summary needs the mutation matrix/,
  );
  const partial = structuredClone(summary);
  const report = partial.steps.find((step) =>
    step.run?.includes("mutation-report.ts"),
  )!;
  report.run = report.run!.replace(" --full", "");
  assert.throws(
    () => assertManualSummary(partial, targets.length),
    /manual Summary must report the full matrix/,
  );
});

function assertManualSummary(summary: Job, count: number) {
  assert.deepEqual(
    summary.needs,
    ["mutation-full"],
    "manual Summary needs the mutation matrix",
  );
  assert.equal(
    summary.if,
    "${{ !cancelled() && github.event_name == 'workflow_dispatch' }}",
  );
  assert.deepEqual(
    summary.steps.find((step) =>
      step.uses?.startsWith("actions/download-artifact@"),
    )?.with,
    { pattern: "mutation-*", path: "reports/all" },
  );
  const report = summary.steps.find((step) =>
    /mutation-report\.ts/.test(step.run ?? ""),
  )!;
  assert.equal(
    report.run,
    `node .github/tools/src/scripts/mutation-report.ts --dir reports/all --full --expect ${count} >> "$GITHUB_STEP_SUMMARY"`,
    "manual Summary must report the full matrix",
  );
}

test("every Stryker matrix leg selects existing source files", () => {
  const entries =
    readWorkflow().jobs["mutation-full"]!.strategy!.matrix.include;
  for (const entry of entries.filter((entry) => entry.tool === "stryker")) {
    assert.ok(areaSources(entry.target).length > 0, entry.target);
  }
});

test("the Stryker legs together mutate every source file exactly once", () => {
  const legs = readWorkflow()
    .jobs["mutation-full"]!.strategy!.matrix.include.filter(
      (entry) => entry.tool === "stryker",
    )
    .flatMap((entry) => areaSources(entry.target));
  const all = areaSources(".github/tools/src");
  assert.deepEqual([...legs].sort(), [...all].sort());
});

test("only manual runs restore Stryker results and weekly runs force fresh execution", () => {
  const workflow = readWorkflow();
  assert.equal(workflow.on.workflow_call!.inputs.fresh.type, "boolean");
  const steps = workflow.jobs["mutation-full"]!.steps;
  const cache = steps.findIndex((step) =>
    String(step.uses).startsWith("actions/cache@"),
  );
  const mutate = steps.findIndex(
    (step) => step.name === "Mutate one TypeScript area",
  );
  assert.ok(cache >= 0 && mutate > cache);
  assert.equal(
    steps[cache]!.if,
    "matrix.tool == 'stryker' && github.event_name == 'workflow_dispatch'",
  );
  assert.deepEqual(steps[cache]!.with, {
    path: "reports/mutation-incremental",
    key: "stryker-incremental-${{ matrix.target }}-${{ github.run_id }}",
    "restore-keys": "stryker-incremental-${{ matrix.target }}-",
  });
  assert.equal(
    steps[mutate]!.run,
    'npm run test:mutation -- --area "$TARGET" --incremental reports/mutation-incremental/stryker.json $FRESH',
  );
  assert.equal(
    steps[mutate]!.env!.FRESH,
    "${{ inputs.fresh && '--force' || '' }}",
  );
});

function weeklyUpload(steps: Step[]) {
  const uploads = steps.filter((step) =>
    step.uses?.startsWith("actions/upload-artifact@"),
  );
  const [manual, weekly] = uploads;
  assert.equal(uploads.length, 2, "distinct manual and weekly raw uploads");
  assert.deepEqual(manual!.with, {
    name: "mutation-${{ strategy.job-index }}",
    path: "reports/mutation/",
    "if-no-files-found": "ignore",
  });
  assert.equal(
    manual!.if,
    "${{ !cancelled() && github.event_name == 'workflow_dispatch' }}",
  );
  assert.equal(
    weekly!.if,
    "${{ !cancelled() && github.event_name == 'schedule' }}",
  );
  assert.deepEqual(weekly!.with, {
    name: "mutation-${{ github.run_id }}-${{ github.run_attempt }}-${{ matrix.id }}",
    path: "reports/mutation/",
    "if-no-files-found": "error",
  });
  return weekly!;
}

function receiptWriter(steps: Step[], weekly: Step, tool: string) {
  const mutate = steps.find((step) => step.id === tool);
  const writer = steps.find(
    (step) => step.name === "Record weekly " + tool + " success",
  );
  assert.ok(mutate && writer, tool);
  assert.equal(mutate.if, "matrix.tool == '" + tool + "'");
  assert.equal(mutate.env?.TARGET, "${{ matrix.target }}");
  assert.ok(
    steps.indexOf(mutate) < steps.indexOf(writer) &&
      steps.indexOf(writer) < steps.indexOf(weekly),
  );
  assert.deepEqual(writer.env, {
    TOOL: "${{ matrix.tool }}",
    TARGET: "${{ matrix.target }}",
  });
  assert.equal(
    writer.if,
    "github.event_name == 'schedule' && matrix.tool == '" +
      tool +
      "' && steps." +
      tool +
      ".outcome == 'success'",
  );
  assert.equal(
    writer.run,
    "node .github/tools/src/scripts/mutation-weekly.ts --receipt",
  );
  return writer.run;
}

test("weekly uploads keep partial results but only a successful tool with a raw file gets a receipt", (t) => {
  const job = readWorkflow().jobs["mutation-full"]!;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-steps-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const artifacts = path.join(root, "all");
  fs.mkdirSync(artifacts);
  const issueList = () =>
    collectWeekly(artifacts, { run: "417", attempt: "2" }, () => ({
      status: 0,
      stdout: "github.com/muehz/agentics/hooks/go/internal/other\n",
    })).issues;
  const weekly = weeklyUpload(job.steps);
  assert.deepEqual(job.strategy!.matrix.include, weeklyTargets);
  for (const { id, tool, target } of weeklyTargets) {
    const [, script, flag] = receiptWriter(job.steps, weekly, tool).split(" ");
    const cwd = path.join(root, id);
    const dir = path.join(cwd, "reports/mutation");
    fs.mkdirSync(dir, { recursive: true });
    const output = path.join(cwd, "output");
    const issue = () =>
      spawnSync(
        process.execPath,
        [path.resolve(path.dirname(FILE), "../..", script!), flag!],
        {
          cwd,
          encoding: "utf8",
          env: {
            ...process.env,
            TOOL: tool,
            TARGET: target,
            GITHUB_RUN_ID: "417",
            GITHUB_RUN_ATTEMPT: "2",
            GITHUB_OUTPUT: output,
          },
        },
      );
    const missing = issue();
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, new RegExp("ENOENT.*" + tool + "\\.json"));
    assert.ok(!fs.existsSync(path.join(dir, "receipt.json")));
    const { pkg, file } = goTarget(target, "./internal/other");
    const raw =
      tool === "gremlins"
        ? {
            packages: [
              {
                pkg,
                baseline: { pkg, ok: true },
                result: gremlinsResult(undefined, file),
              },
            ],
          }
        : strykerReport(target, {
            [areaSources(target)[0]!]: {
              source: "x++;",
              mutants: [
                {
                  id: "0",
                  mutatorName: "UpdateOperator",
                  replacement: "x--",
                  status: "Killed",
                  location: {
                    start: { line: 1, column: 1 },
                    end: { line: 1, column: 4 },
                  },
                },
              ],
            },
          });
    fs.writeFileSync(path.join(dir, tool + ".json"), JSON.stringify(raw));
    const result = issue();
    assert.equal(result.status, 0, result.stderr);
    const name = String(weekly.with!.name)
      .replace("${{ github.run_id }}", "417")
      .replace("${{ github.run_attempt }}", "2")
      .replace("${{ matrix.id }}", id);
    assert.equal(fs.readFileSync(output, "utf8"), "artifact=" + name + "\n");
    fs.cpSync(dir, path.join(artifacts, name), { recursive: true });
  }
  assert.deepEqual(issueList(), []);
  const hook = path.join(artifacts, "mutation-417-2-hook");
  const receipt = path.join(hook, "receipt.json");
  const original = fs.readFileSync(receipt);
  fs.copyFileSync(
    path.join(artifacts, "mutation-417-2-shellwords-1", "receipt.json"),
    receipt,
  );
  const swapped = issueList();
  fs.writeFileSync(receipt, original);
  assert.deepEqual(swapped, [
    "gremlins ./cmd/hook: wrong receipt for shellwords-1",
  ]);
  assert.deepEqual(issueList(), []);
  const stale = JSON.parse(fs.readFileSync(receipt, "utf8"));
  fs.writeFileSync(receipt, JSON.stringify({ ...stale, attempt: "1" }));
  assert.match(issueList().join("\n"), /gremlins \.\/cmd\/hook: wrong receipt/);
  fs.rmSync(hook, { recursive: true });
  assert.match(
    issueList().join("\n"),
    /gremlins \.\/cmd\/hook: missing artifact/,
  );
  fs.cpSync(path.join(artifacts, "mutation-417-2-shellwords-1"), hook, {
    recursive: true,
  });
  assert.match(
    issueList().join("\n"),
    /gremlins \.\/cmd\/hook: wrong receipt for shellwords-1/,
  );
});

test("Go is set up before Stryker runs, because some tests build the Go command line", () => {
  const workflow = readWorkflow();
  const steps = workflow.jobs["mutation-full"]!.steps;
  const go = steps.findIndex((step) =>
    /actions\/setup-go@/.test(step.uses ?? ""),
  );
  const stryker = steps.findIndex((step) =>
    /npm run test:mutation\b/.test(step.run ?? ""),
  );
  assert.ok(go >= 0 && go < stryker, "mutation-full sets up Go before Stryker");
});
