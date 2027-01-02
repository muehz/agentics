import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  collectWeekly,
  defaultRoster,
  rosterNamed,
  weeklyTargets,
} from "./mutation-weekly.ts";
import { strykerShardFiles } from "./mutation-shards.ts";
import { strykerArgs } from "./mutation-stryker.ts";
import {
  goTarget,
  gremlinsResult,
  strykerReport,
  strykerTarget,
} from "./testing/mutation-reports.ts";

function temp(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-weekly-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const attempt = { run: "417", attempt: "2" };
const cli = path.join(import.meta.dirname, "mutation-weekly.ts");

test("the success step binds its target and attempt to the raw bytes", (t) => {
  const cwd = temp(t);
  const dir = path.join(cwd, "reports/mutation");
  fs.mkdirSync(dir, { recursive: true });
  const output = path.join(cwd, "output");
  const receipt = path.join(dir, "receipt.json");
  const issue = () =>
    spawnSync(process.execPath, [cli, "--receipt"], {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_RUN_ID: attempt.run,
        GITHUB_RUN_ATTEMPT: attempt.attempt,
        TOOL: "stryker",
        TARGET: "tools-rest-1",
        GITHUB_OUTPUT: output,
      },
    });
  const raw = '{"files":{}}\n';
  fs.writeFileSync(path.join(dir, "stryker.json"), raw);
  const result = issue();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(fs.existsSync(receipt), "missing post-success receipt");
  assert.deepEqual(JSON.parse(fs.readFileSync(receipt, "utf8")), {
    ...attempt,
    tool: "stryker",
    target: "tools-rest-1",
    success: true,
    sha256: createHash("sha256").update(raw).digest("hex"),
  });
  assert.equal(
    fs.readFileSync(output, "utf8"),
    "artifact=mutation-417-2-tools-rest-1\n",
  );
});

const goModule = "github.com/muehz/agentics/hooks/go";
const goList = () => ({
  status: 0,
  stdout: ["internal/alpha", "cmd/beta", "cmd/hook"]
    .map((pkg) => goModule + "/" + pkg)
    .join("\n"),
});
const tools = ".github/tools/src";
const toolsRest1File = strykerTarget("tools-rest-1");
const toolsRest1OtherFile = strykerShardFiles("tools-rest-1")[1]!;
function strykerFile(id: string) {
  const { target } = weeklyTargets.find((t) => t.id === id)!;
  return strykerTarget(target, tools + "/release/commands/code.ts");
}
function goPackage(pkg: string, file = "code.go") {
  return {
    pkg,
    baseline: { pkg, ok: true },
    result: gremlinsResult([
      {
        file_name: file,
        mutations: [
          { line: 2, column: 3, type: "ARITHMETIC_BASE", status: "LIVED" },
        ],
      },
    ]),
  };
}
function stryker(file: string, target = "tools-rest-1") {
  return strykerReport(target, {
    [file]: {
      source: "// note\n  x++  ",
      mutants: [
        {
          id: "0",
          mutatorName: "UpdateOperator",
          status: "Survived",
          location: { start: { line: 2, column: 3 } },
        },
      ],
    },
  });
}
function write(dir: string, id: string, report: unknown) {
  const { tool, target } = weeklyTargets.find((t) => t.id === id)!;
  const folder = path.join(dir, "mutation-417-2-" + id);
  fs.mkdirSync(folder, { recursive: true });
  const raw = typeof report === "string" ? report : JSON.stringify(report);
  fs.writeFileSync(path.join(folder, tool + ".json"), raw);
  fs.writeFileSync(
    path.join(folder, "receipt.json"),
    JSON.stringify({
      ...attempt,
      tool,
      target,
      success: true,
      sha256: createHash("sha256").update(raw).digest("hex"),
    }),
  );
  return folder;
}
function matrix(t: TestContext) {
  const dir = temp(t);
  for (const { tool, target, id } of weeklyTargets) {
    write(
      dir,
      id,
      tool === "stryker"
        ? stryker(strykerFile(id), target)
        : {
            packages:
              id === "rest"
                ? ["./internal/alpha", "./cmd/beta"].map((pkg) =>
                    goPackage(pkg),
                  )
                : [goTarget(target, "")].map(({ pkg, file }) =>
                    goPackage(pkg, file),
                  ),
          },
    );
  }
  return dir;
}
function collect(dir: string) {
  return collectWeekly(dir, attempt, goList);
}

test("the complete weekly matrix requires the twenty-four configured identities", (t) => {
  const dir = matrix(t);
  const { issues, receipts } = collect(dir);
  assert.deepEqual(issues, []);
  assert.deepEqual(
    receipts.map((r) => [r.tool, r.target]),
    [
      ["gremlins", "shellwords-1"],
      ["gremlins", "shellwords-2"],
      ["gremlins", "shellwords-3"],
      ["gremlins", "shellwords-4"],
      ["gremlins", "shellwords-5"],
      ["gremlins", "./internal/commandguard"],
      ["gremlins", "./internal/secretsguard"],
      ["gremlins", "./cmd/hook"],
      ["gremlins", "flow-1"],
      ["gremlins", "flow-2"],
      ["gremlins", "flow-3"],
      ["gremlins", "./internal/conformance"],
      ["gremlins", "rest"],
      ["stryker", "conformance-1"],
      ["stryker", "conformance-2"],
      ["stryker", "conformance-3"],
      ["stryker", "conformance-4"],
      ["stryker", tools + "/release/commands"],
      ["stryker", "release-rest-1"],
      ["stryker", "release-rest-2"],
      ["stryker", "tools-rest-1"],
      ["stryker", "tools-rest-2"],
      ["stryker", "tools-rest-3"],
      ["stryker", "tools-rest-4"],
    ],
  );
});

function problem(dir: string, pattern: RegExp) {
  const result = collect(dir);
  assert.match(result.issues.join("\n"), pattern);
  return result;
}

function writeStatuses(
  dir: string,
  tool: "gremlins" | "stryker",
  statuses: unknown[],
) {
  if (tool === "gremlins") {
    const row = goPackage("./cmd/hook");
    const file = row.result.files[0]!;
    const template = file.mutations[0]!;
    return write(dir, "hook", {
      packages: [
        {
          ...row,
          result: gremlinsResult([
            {
              ...file,
              mutations: statuses.map((status) => ({ ...template, status })),
            },
          ]),
        },
      ],
    });
  }
  const file = toolsRest1File;
  const entry = stryker(file).files[file]!;
  const template = entry.mutants[0]!;
  return write(
    dir,
    "tools-rest-1",
    strykerReport("tools-rest-1", {
      [file]: {
        ...entry,
        mutants: statuses.map((status, i) => ({
          ...template,
          id: String(i),
          status,
        })),
      },
    }),
  );
}

for (const [tool, terminal, target] of [
  [
    "gremlins",
    ["KILLED", "LIVED", "NOT COVERED", "TIMED OUT", "SKIPPED", "NOT VIABLE"],
    "./cmd/hook",
  ],
  [
    "stryker",
    ["Killed", "Survived", "NoCoverage", "Timeout", "Ignored", "CompileError"],
    "tools-rest-1",
  ],
] as const) {
  test(`${tool} counts each terminal outcome and keeps the raw statuses`, (t) => {
    const dir = matrix(t);
    const statuses = terminal.flatMap((status, i) =>
      Array<string>(i + 1).fill(status),
    );
    writeStatuses(dir, tool, statuses);
    const result = collect(dir);
    assert.deepEqual(result.issues, []);
    assert.deepEqual(result.counts, {
      killed: 1,
      survived: weeklyTargets.length + 2,
      uncovered: 3,
      timedOut: 4,
      excluded: 5,
      nonviable: 6,
    });
    const raw = result.mutations.filter((m) => m.target === target);
    assert.deepEqual(
      raw.map((m) => m.status),
      statuses,
    );
    assert.deepEqual(
      result.survivors.filter((m) => m.target === target),
      raw.slice(1, 3),
    );
  });
}

for (const [tool, status, detail] of [
  ["stryker", "RuntimeError", /"RuntimeError"/],
  ["stryker", "Pending", /"Pending"/],
  ["gremlins", "RUNNABLE", /"RUNNABLE"/],
  ["gremlins", "Survived", /unknown/],
  ["stryker", "SKIPPED", /unknown/],
  ["gremlins", undefined, /missing/],
  ["stryker", null, /invalid/],
  ["stryker", "constructor", /unknown/],
] as const) {
  test(`${tool} rejects an unaccounted mutant status ${String(status)} with a valid receipt`, (t) => {
    const dir = matrix(t);
    const known =
      tool === "gremlins"
        ? ["NOT VIABLE", "SKIPPED"]
        : ["CompileError", "Ignored"];
    writeStatuses(dir, tool, [...known, status]);
    const result = collect(dir);
    assert.equal(result.receipts.length, weeklyTargets.length);
    assert.equal(result.issues.length, 1);
    assert.match(result.issues[0]!, /mutant status/);
    assert.match(result.issues[0]!, detail);
    assert.equal(result.counts.excluded, 1);
    assert.equal(result.counts.nonviable, 1);
    assert.ok(
      result.mutations.some((m) => m.tool === tool && m.status === status),
    );
  });
}

test("a mutant timeout is terminal, but an interrupted job is incomplete", (t) => {
  const dir = matrix(t);
  const folder = writeStatuses(dir, "stryker", ["Timeout"]);
  assert.deepEqual(collect(dir).issues, []);
  fs.unlinkSync(path.join(folder, "receipt.json"));
  const partial = problem(dir, /stryker tools-rest-1: missing receipt/);
  fs.writeFileSync(
    path.join(folder, "stryker-error.txt"),
    "Stryker stopped after 0.25 minutes (--max-minutes); the run wrote no result.\n",
  );
  problem(dir, /stryker tools-rest-1: job timeout/);
  fs.writeFileSync(
    path.join(folder, "stryker-error.txt"),
    "Original build failed\n",
  );
  problem(dir, /stryker tools-rest-1: tool failure/);
  assert.equal(partial.counts.timedOut, 1);
});

test("a duplicate receipt cannot replace another target at the expected count", (t) => {
  const dir = matrix(t);
  const hook = path.join(dir, "mutation-417-2-hook");
  const rest = path.join(dir, "mutation-417-2-rest");
  fs.cpSync(rest, hook, { recursive: true });
  assert.equal(fs.readdirSync(dir).length, weeklyTargets.length);
  const result = problem(dir, /gremlins .\/cmd\/hook:.*receipt.*rest/);
  assert.equal(result.receipts.length, weeklyTargets.length - 1);
});

test("the receipt must match the successful attempt, tool and raw digest", (t) => {
  const dir = matrix(t);
  const folder = path.join(dir, "mutation-417-2-tools-rest-1");
  const file = path.join(folder, "receipt.json");
  const receipt = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const override of [
    { run: "400" },
    { attempt: "1" },
    { target: { toString: null } },
    { tool: "gremlins" },
    { success: false },
    { success: "true" },
    { sha256: "" },
  ]) {
    fs.writeFileSync(file, JSON.stringify({ ...receipt, ...override }));
    assert.equal(
      problem(dir, /stryker tools-rest-1: wrong receipt/).receipts.length,
      weeklyTargets.length - 1,
    );
  }
  fs.writeFileSync(file, JSON.stringify(receipt));
  fs.appendFileSync(path.join(folder, "stryker.json"), " ");
  problem(dir, /stryker tools-rest-1: wrong receipt/);
});

for (const [file, pattern] of [
  ["gremlins.json", /stryker tools-rest-1: unexpected gremlins.json/],
  ["stryker-error.txt", /stryker tools-rest-1: tool failure/],
  [
    "stryker-skipped.txt",
    /stryker tools-rest-1: unexpected stryker-skipped.txt/,
  ],
  ["extra/stryker.json", /stryker tools-rest-1: unexpected extra/],
] as const)
  test(`conflicting evidence is rejected: ${file}`, (t) => {
    const dir = matrix(t);
    const extra = path.join(dir, "mutation-417-2-tools-rest-1", file);
    fs.mkdirSync(path.dirname(extra), { recursive: true });
    fs.writeFileSync(extra, "{}");
    problem(dir, pattern);
  });

test("unexpected uploads and missing matrix slots are both named", (t) => {
  const dir = matrix(t);
  fs.renameSync(
    path.join(dir, "mutation-417-2-commands"),
    path.join(dir, "mutation-417-1-commands"),
  );
  const { issues } = problem(
    dir,
    /unexpected artifact mutation-417-1-commands/,
  );
  assert.match(
    issues.join("\n"),
    /stryker .github\/tools\/src\/release\/commands: missing artifact/,
  );
});

test("entry.txt and a raw result can survive tool failure without a receipt", (t) => {
  const dir = matrix(t);
  const folder = path.join(dir, "mutation-417-2-tools-rest-1");
  fs.writeFileSync(path.join(folder, "entry.txt"), "stryker tools-rest-1\n");
  fs.unlinkSync(path.join(folder, "receipt.json"));
  problem(dir, /stryker tools-rest-1: missing receipt/);
});
for (const file of ["receipt.json", "stryker.json"])
  test(`missing or truncated ${file} is diagnosed`, (t) => {
    const dir = matrix(t);
    const folder = path.join(dir, "mutation-417-2-tools-rest-1");
    fs.unlinkSync(path.join(folder, file));
    problem(dir, new RegExp("stryker tools-rest-1: missing " + file));
    if (file === "receipt.json") fs.writeFileSync(path.join(folder, file), "{");
    else write(dir, "tools-rest-1", "{");
    problem(dir, new RegExp("stryker tools-rest-1: invalid " + file));
  });

test("rest requires exactly one report per independently listed package", (t) => {
  const dir = matrix(t);
  const alpha = goPackage("./internal/alpha");
  write(dir, "rest", { packages: [alpha, alpha] });
  const { issues } = problem(
    dir,
    /gremlins rest: duplicate package .\/internal\/alpha/,
  );
  assert.match(
    issues.join("\n"),
    /gremlins rest: missing package .\/cmd\/beta/,
  );
  write(dir, "rest", { packages: [alpha] });
  problem(dir, /gremlins rest: missing package .\/cmd\/beta/);
  write(dir, "hook", { packages: [alpha] });
  problem(dir, /gremlins .\/cmd\/hook: unexpected package .\/internal\/alpha/);
});

test("a failed independent Go listing cannot be reconstructed from artifacts", (t) => {
  const result = collectWeekly(matrix(t), attempt, () => ({
    status: 1,
    stdout: "",
  }));
  assert.match(result.issues.join("\n"), /gremlins rest: cannot list packages/);
});

test("each flow and shellwords shard reports only its own files, and a missing shard leaves the matrix incomplete", (t) => {
  for (const [prefix, count] of [
    ["flow", 3],
    ["shellwords", 5],
  ] as const) {
    const dir = matrix(t);
    const first = goTarget(`${prefix}-1`, "");
    const second = goTarget(`${prefix}-2`, "");
    assert.equal(first.pkg, second.pkg);
    assert.notEqual(first.file, second.file);
    write(dir, `${prefix}-1`, {
      packages: [goPackage(first.pkg, second.file)],
    });
    problem(
      dir,
      new RegExp(
        `gremlins ${prefix}-1: ${first.pkg}: file outside the shard ${second.file}`,
      ),
    );
    const complete = matrix(t);
    const { survivors } = collect(complete);
    const expected = Array.from(
      { length: count },
      (_, i) => `${prefix}-${i + 1}`,
    );
    assert.ok(
      expected.every((target) => survivors.some((s) => s.target === target)),
    );
    fs.rmSync(path.join(complete, `mutation-417-2-${prefix}-2`), {
      recursive: true,
    });
    problem(complete, new RegExp(`gremlins ${prefix}-2: missing artifact`));
  }
});

test("a baseline must pass for its own package and produce a result without error", (t) => {
  const dir = matrix(t);
  const row = goPackage("./cmd/hook");
  for (const [override, pattern] of [
    [
      { baseline: { pkg: row.pkg, ok: false } },
      /hook: .\/cmd\/hook: invalid baseline/,
    ],
    [
      { baseline: { pkg: row.pkg, ok: 1 } },
      /hook: .\/cmd\/hook: invalid baseline/,
    ],
    [
      { baseline: { pkg: "./cmd/beta", ok: true } },
      /hook: .\/cmd\/hook: invalid baseline/,
    ],
    [{ error: "stopped" }, /hook: .\/cmd\/hook: tool failure/],
    [{ result: undefined }, /hook: .\/cmd\/hook: invalid result/],
    [{ result: { files: null } }, /hook: .\/cmd\/hook: invalid result/],
    [
      { result: { go_module: "wrong", files: [] } },
      /hook: .\/cmd\/hook: invalid result/,
    ],
  ] as const) {
    write(dir, "hook", { packages: [{ ...row, ...override }] });
    problem(dir, pattern);
  }
});

test("a successful gremlins package must identify its module and reconcile its mutations", (t) => {
  const dir = matrix(t);
  const row = goPackage("./cmd/hook");
  for (const [result, pattern] of [
    [
      { ...gremlinsResult([]), mutants_total: 1 },
      /hook: .\/cmd\/hook: inconsistent mutants_total/,
    ],
    [
      gremlinsResult([{ file_name: "code.go", mutations: [] }]),
      /hook: .\/cmd\/hook: invalid file/,
    ],
    [
      { ...row.result, go_module: undefined },
      /hook: .\/cmd\/hook: invalid result/,
    ],
    [
      { ...row.result, go_module: "wrong" },
      /hook: .\/cmd\/hook: invalid result/,
    ],
  ] as const) {
    write(dir, "hook", { packages: [{ ...row, result }] });
    problem(dir, pattern);
  }
});

test("a gremlins package without mutants is a complete empty result", (t) => {
  const dir = matrix(t);
  write(dir, "hook", {
    packages: [{ ...goPackage("./cmd/hook"), result: gremlinsResult([]) }],
  });
  const { issues, mutations } = collect(dir);
  assert.deepEqual(issues, []);
  assert.equal(mutations.filter((m) => m.target === "./cmd/hook").length, 0);
});

test("gremlins reconciles every status count and mutator statistic with its package rows", (t) => {
  const dir = matrix(t);
  const row = goPackage("./cmd/hook");
  const result = gremlinsResult([
    {
      file_name: "first.go",
      mutations: [
        { type: "INVERT_LOOPCTRL", line: 2, column: 4, status: "KILLED" },
        { type: "INVERT_BWASSIGN", line: 3, column: 4, status: "LIVED" },
        {
          type: "CONDITIONALS_BOUNDARY",
          line: 5,
          column: 4,
          status: "NOT VIABLE",
        },
      ],
    },
    {
      file_name: "second.go",
      mutations: [
        { type: "INVERT_BWASSIGN", line: 5, column: 4, status: "NOT COVERED" },
        { type: "INVERT_LOGICAL", line: 7, column: 4, status: "SKIPPED" },
        { type: "INVERT_LOOPCTRL", line: 9, column: 4, status: "TIMED OUT" },
      ],
    },
  ]);
  const save = (patch: Record<string, unknown>) =>
    write(dir, "hook", {
      packages: [{ ...row, result: { ...result, ...patch } }],
    });
  save({});
  assert.deepEqual(collect(dir).issues, []);
  assert.equal(result.mutants_total, 3);
  assert.deepEqual(result.mutator_statistics, {
    invert_loop_ctrl: 2,
    invert_bitwise_assignments: 2,
    conditionals_boundary: 1,
    invert_logical: 1,
  });
  for (const key of [
    "mutants_total",
    "mutants_killed",
    "mutants_lived",
    "mutants_not_viable",
    "mutants_not_covered",
    "mutator_statistics",
  ]) {
    for (const value of [undefined, 0, "1"]) {
      save({ [key]: value });
      const partial = problem(
        dir,
        new RegExp("hook: ./cmd/hook: inconsistent " + key),
      );
      assert.ok(partial.survivors.some((m) => m.target === row.pkg));
    }
  }
  save({
    mutator_statistics: {
      ...result.mutator_statistics,
      invert_loop_ctrl: 1,
      invert_logical: 2,
    },
  });
  problem(dir, /hook: .\/cmd\/hook: inconsistent mutator_statistics/);
  save({ files: [result.files[0]] });
  problem(dir, /hook: .\/cmd\/hook: inconsistent mutants_not_covered/);
});

test("gremlins preserves package-relative locations and rejects malformed rows", (t) => {
  const dir = matrix(t);
  const row = goPackage("./cmd/hook");
  const file = row.result.files[0]!;
  const m = file.mutations[0]!;
  for (const [files, pattern] of [
    [
      [{ ...file, file_name: "../beta/code.go" }],
      /hook: .\/cmd\/hook: invalid file/,
    ],
    [[file, file], /hook: .\/cmd\/hook: duplicate file code.go/],
    [[{ ...file, mutations: null }], /hook: .\/cmd\/hook: invalid file/],
    [
      [{ ...file, mutations: [{ ...m, line: 0 }] }],
      /hook: .\/cmd\/hook: invalid mutation in code.go/,
    ],
    [
      [{ ...file, mutations: [{ ...m, type: "" }] }],
      /hook: .\/cmd\/hook: invalid mutation in code.go/,
    ],
  ] as const) {
    write(dir, "hook", {
      packages: [{ ...row, result: { ...row.result, files } }],
    });
    problem(dir, pattern);
  }
  write(dir, "hook", { packages: [row] });
  assert.deepEqual(
    collect(dir).mutations.find((m) => m.target === row.pkg),
    {
      tool: "gremlins",
      target: row.pkg,
      file: "hooks/go/cmd/hook/code.go",
      line: 2,
      mutator: "ARITHMETIC_BASE",
      status: "LIVED",
    },
  );
});

for (const [id, area] of [
  ["tools-rest-1", "tools-rest-2"],
  ["tools-rest-1", "release-rest-1"],
  ["tools-rest-1", "conformance-1"],
  ["release-rest-1", "release-rest-2"],
  ["release-rest-1", "commands"],
  ["commands", "release-rest-1"],
  ["conformance-1", "conformance-2"],
  ["conformance-1", "commands"],
] as const)
  test(`${id} rejects ${area} even with a fresh matching receipt`, (t) => {
    const dir = matrix(t);
    const file = strykerFile(area);
    const target = weeklyTargets.find((e) => e.id === id)!.target;
    write(dir, id, stryker(file, target));
    assert.ok(
      collect(dir).issues.includes(
        "stryker " + target + ": out-of-scope file " + file,
      ),
    );
  });

test("tools-rest-1 rejects excluded and noncanonical paths", (t) => {
  const dir = matrix(t);
  for (const file of [
    "../conformance/code.ts",
    "testing/code.ts",
    "code.test.ts",
    "mutation-config.ts",
    "..\\code.ts",
  ]) {
    write(dir, "tools-rest-1", stryker(tools + "/scripts/" + file));
    problem(dir, /stryker tools-rest-1: out-of-scope file/);
  }
});

for (const [label, id] of [
  ["missing", undefined],
  ["empty", ""],
  ["blank", " \t"],
  ["numeric", 0],
] as const) {
  test(`Stryker rejects ${label} mutant IDs before counting`, (t) => {
    const dir = matrix(t);
    const file = toolsRest1File;
    const entry = stryker(file).files[file]!;
    write(
      dir,
      "tools-rest-1",
      strykerReport("tools-rest-1", {
        [file]: { ...entry, mutants: [{ ...entry.mutants[0]!, id }] },
      }),
    );
    const result = collect(dir);
    assert.equal(result.receipts.length, weeklyTargets.length);
    assert.deepEqual(result.issues, [
      "stryker tools-rest-1: invalid mutant ID in " + file,
    ]);
    assert.equal(result.counts.survived, weeklyTargets.length);
    assert.ok(!result.mutations.some((m) => m.target === "tools-rest-1"));
  });
}

for (const [location, duplicate] of [
  ["the same file", toolsRest1File],
  ["another file", toolsRest1OtherFile],
] as const) {
  test(`Stryker rejects a repeated mutant ID in ${location} of one target`, (t) => {
    const dir = matrix(t);
    const file = toolsRest1File;
    const entry = stryker(file).files[file]!;
    const mutant = entry.mutants[0]!;
    const files =
      duplicate === file
        ? { [file]: { ...entry, mutants: [mutant, mutant] } }
        : {
            [file]: entry,
            [duplicate]: {
              ...entry,
              mutants: [{ ...mutant, status: "Killed" }],
            },
          };
    write(dir, "tools-rest-1", strykerReport("tools-rest-1", files));
    const result = collect(dir);
    assert.equal(result.receipts.length, weeklyTargets.length);
    assert.deepEqual(result.issues, [
      "stryker tools-rest-1: duplicate mutant ID in " + duplicate,
    ]);
    assert.equal(result.counts.survived, weeklyTargets.length + 1);
    assert.equal(result.counts.killed, 0);
    assert.equal(result.mutations.length, weeklyTargets.length + 1);
  });
}

test("Stryker validates file sources and mutant locations before exposing raw observations", (t) => {
  const dir = matrix(t);
  const file = toolsRest1File;
  const sample = stryker(file).files[file]!;
  const m = sample.mutants[0]!;
  for (const [report, pattern] of [
    [{ packages: [] }, /tools-rest-1: invalid files/],
    [{ files: [] }, /tools-rest-1: invalid files/],
    [{ files: { [file]: { mutants: [] } } }, /tools-rest-1: invalid file /],
    [{ files: { [file]: { source: "" } } }, /tools-rest-1: invalid file /],
    [
      { files: { [file]: { ...sample, mutants: [{ ...m, location: null }] } } },
      /tools-rest-1: invalid mutant in /,
    ],
    [
      {
        files: { [file]: { ...sample, mutants: [{ ...m, mutatorName: "" }] } },
      },
      /tools-rest-1: invalid mutant in /,
    ],
    [
      {
        files: {
          [file]: {
            ...sample,
            mutants: [{ ...m, location: { start: { line: 3 } } }],
          },
        },
      },
      /tools-rest-1: invalid mutant in /,
    ],
  ] as const) {
    write(dir, "tools-rest-1", { config: stryker(file).config, ...report });
    problem(dir, pattern);
  }
  write(
    dir,
    "tools-rest-1",
    strykerReport("tools-rest-1", { [file]: { source: "", mutants: [] } }),
  );
  assert.deepEqual(collect(dir).issues, []);
  write(dir, "tools-rest-1", stryker(file));
  fs.unlinkSync(path.join(dir, "mutation-417-2-tools-rest-1", "receipt.json"));
  const result = problem(dir, /tools-rest-1: missing receipt/);
  assert.deepEqual(
    result.mutations.find((m) => m.target === "tools-rest-1"),
    {
      tool: "stryker",
      target: "tools-rest-1",
      file,
      line: 2,
      mutator: "UpdateOperator",
      source: "x++",
      status: "Survived",
    },
  );
});

test("malformed artifact layouts leave the other results available", (t) => {
  const dir = matrix(t);
  const folder = path.join(dir, "mutation-417-2-hook");
  const raw = path.join(folder, "gremlins.json");
  fs.unlinkSync(raw);
  fs.mkdirSync(raw);
  const result = problem(dir, /gremlins .\/cmd\/hook: invalid gremlins.json/);
  assert.equal(result.receipts.length, weeklyTargets.length - 1);
  fs.rmSync(folder, { recursive: true });
  fs.writeFileSync(folder, "bad");
  problem(dir, /gremlins .\/cmd\/hook: invalid artifact/);
  problem(folder, /invalid artifact directory/);
});

test("an invalid attempt cannot issue an artifact name", (t) => {
  const cwd = temp(t);
  const dir = path.join(cwd, "reports/mutation");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "gremlins.json"), "{}");
  const result = spawnSync(process.execPath, [cli, "--receipt"], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GITHUB_RUN_ID: attempt.run,
      GITHUB_RUN_ATTEMPT: "0",
      TOOL: "gremlins",
      TARGET: "rest",
      GITHUB_OUTPUT: path.join(cwd, "output"),
    },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /invalid run or attempt/);
  assert.equal(fs.existsSync(path.join(dir, "receipt.json")), false);
});

test("a Stryker report with no files needs the full selection for its own area", (t) => {
  const dir = matrix(t);
  for (const { tool, target, id } of weeklyTargets) {
    if (tool !== "stryker") continue;
    write(dir, id, { files: {} });
    problem(dir, /missing area selection/);
    write(dir, id, { files: {}, config: { mutate: [strykerFile(id)] } });
    problem(dir, /wrong area selection/);
    const mutate = strykerArgs({ area: target })[2]!.split(",");
    write(dir, id, { files: {}, config: { mutate } });
    assert.deepEqual(collect(dir).issues, []);
  }
});

test("nonempty Stryker results need exact area selection and expose actual producer metadata", (t) => {
  const dir = matrix(t);
  const report = stryker(toolsRest1File);
  write(dir, "tools-rest-1", { files: report.files });
  const partial = problem(dir, /tools-rest-1: missing area selection/);
  assert.ok(partial.survivors.some((m) => m.target === "tools-rest-1"));
  write(dir, "tools-rest-1", {
    ...report,
    config: { ...report.config, mutate: [toolsRest1File] },
  });
  problem(dir, /tools-rest-1: wrong area selection/);
  write(dir, "tools-rest-1", report);
  const { issues, strykerReports } = collect(dir);
  assert.deepEqual(issues, []);
  assert.equal(strykerReports.length, 11);
  assert.deepEqual(
    strykerReports.find((r) => r.target === "tools-rest-1"),
    {
      target: "tools-rest-1",
      framework: report.framework,
      config: report.config,
    },
  );
});

test("an incremental Stryker run must explicitly force fresh results", (t) => {
  const dir = matrix(t);
  const mutate = strykerArgs({ area: "tools-rest-1" })[2]!.split(",");
  const report = stryker(toolsRest1File);
  for (const force of [false, undefined, "true"]) {
    write(dir, "tools-rest-1", {
      ...report,
      config: { mutate, incremental: true, force },
    });
    problem(dir, /tools-rest-1: incremental run without force/);
  }
  write(dir, "tools-rest-1", {
    ...report,
    config: { mutate, incremental: true, force: true },
  });
  assert.deepEqual(collect(dir).issues, []);
});

test("rosterNamed resolves the default roster and rejects unknown names", () => {
  assert.equal(rosterNamed(undefined), defaultRoster);
  assert.equal(rosterNamed("default"), defaultRoster);
  assert.throws(() => rosterNamed("other"), /unknown roster other/);
  assert.deepEqual(defaultRoster.targets, weeklyTargets);
});
