import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { collectWeekly, weeklyTargets } from "./mutation-weekly.ts";
import { strykerArgs } from "./mutation-stryker.ts";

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
        TARGET: "tools-rest",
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
    target: "tools-rest",
    success: true,
    sha256: createHash("sha256").update(raw).digest("hex"),
  });
  assert.equal(
    fs.readFileSync(output, "utf8"),
    "artifact=mutation-417-2-tools-rest\n",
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
const areas: Record<string, string> = {
  conformance: tools + "/conformance",
  commands: tools + "/release/commands",
  "release-rest": tools + "/release",
  "tools-rest": tools + "/scripts",
};
function goPackage(pkg: string) {
  return {
    pkg,
    baseline: { pkg, ok: true },
    result: {
      go_module: goModule,
      files: [
        {
          file_name: "code.go",
          mutations: [
            { line: 2, column: 3, type: "ARITHMETIC_BASE", status: "LIVED" },
          ],
        },
      ],
    },
  };
}
function stryker(file: string) {
  return {
    files: {
      [file]: {
        source: "// note\n  x++  ",
        mutants: [
          {
            mutatorName: "UpdateOperator",
            status: "Survived",
            location: { start: { line: 2, column: 3 } },
          },
        ],
      },
    },
  };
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
        ? stryker(areas[id] + "/code.ts")
        : {
            packages: (id === "rest"
              ? ["./internal/alpha", "./cmd/beta"]
              : [target]
            ).map(goPackage),
          },
    );
  }
  return dir;
}
function collect(dir: string) {
  return collectWeekly(dir, attempt, goList);
}

test("the complete weekly matrix requires the nine configured identities", (t) => {
  const dir = matrix(t);
  const { issues, receipts } = collect(dir);
  assert.deepEqual(issues, []);
  assert.deepEqual(
    receipts.map((r) => [r.tool, r.target]),
    [
      ["gremlins", "./internal/shellwords"],
      ["gremlins", "./internal/commandguard"],
      ["gremlins", "./internal/secretsguard"],
      ["gremlins", "./cmd/hook"],
      ["gremlins", "rest"],
      ["stryker", tools + "/conformance"],
      ["stryker", tools + "/release/commands"],
      ["stryker", "release-rest"],
      ["stryker", "tools-rest"],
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
          result: {
            ...row.result,
            files: [
              {
                ...file,
                mutations: statuses.map((status) => ({ ...template, status })),
              },
            ],
          },
        },
      ],
    });
  }
  const file = tools + "/scripts/code.ts";
  const entry = stryker(file).files[file]!;
  const template = entry.mutants[0]!;
  return write(dir, "tools-rest", {
    files: {
      [file]: {
        ...entry,
        mutants: statuses.map((status) => ({ ...template, status })),
      },
    },
  });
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
    "tools-rest",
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
      survived: 11,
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
    assert.equal(result.receipts.length, 9);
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
  const partial = problem(dir, /stryker tools-rest: missing receipt/);
  fs.writeFileSync(
    path.join(folder, "stryker-error.txt"),
    "Stryker stopped after 0.25 minutes (--max-minutes); the run wrote no result.\n",
  );
  problem(dir, /stryker tools-rest: job timeout/);
  fs.writeFileSync(
    path.join(folder, "stryker-error.txt"),
    "Original build failed\n",
  );
  problem(dir, /stryker tools-rest: tool failure/);
  assert.equal(partial.counts.timedOut, 1);
});

test("a duplicate receipt cannot replace another target at the expected count", (t) => {
  const dir = matrix(t);
  const hook = path.join(dir, "mutation-417-2-hook");
  const rest = path.join(dir, "mutation-417-2-rest");
  fs.cpSync(rest, hook, { recursive: true });
  assert.equal(fs.readdirSync(dir).length, 9);
  const result = problem(dir, /gremlins .\/cmd\/hook:.*receipt.*rest/);
  assert.equal(result.receipts.length, 8);
});

test("the receipt must match the successful attempt, tool and raw digest", (t) => {
  const dir = matrix(t);
  const folder = path.join(dir, "mutation-417-2-tools-rest");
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
      problem(dir, /stryker tools-rest: wrong receipt/).receipts.length,
      8,
    );
  }
  fs.writeFileSync(file, JSON.stringify(receipt));
  fs.appendFileSync(path.join(folder, "stryker.json"), " ");
  problem(dir, /stryker tools-rest: wrong receipt/);
});

for (const [file, pattern] of [
  ["gremlins.json", /stryker tools-rest: unexpected gremlins.json/],
  ["stryker-error.txt", /stryker tools-rest: tool failure/],
  ["stryker-skipped.txt", /stryker tools-rest: unexpected stryker-skipped.txt/],
  ["extra/stryker.json", /stryker tools-rest: unexpected extra/],
] as const)
  test(`conflicting evidence is rejected: ${file}`, (t) => {
    const dir = matrix(t);
    const extra = path.join(dir, "mutation-417-2-tools-rest", file);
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
  const folder = path.join(dir, "mutation-417-2-tools-rest");
  fs.writeFileSync(path.join(folder, "entry.txt"), "stryker tools-rest\n");
  fs.unlinkSync(path.join(folder, "receipt.json"));
  problem(dir, /stryker tools-rest: missing receipt/);
});
for (const file of ["receipt.json", "stryker.json"])
  test(`missing or truncated ${file} is diagnosed`, (t) => {
    const dir = matrix(t);
    const folder = path.join(dir, "mutation-417-2-tools-rest");
    fs.unlinkSync(path.join(folder, file));
    problem(dir, new RegExp("stryker tools-rest: missing " + file));
    if (file === "receipt.json") fs.writeFileSync(path.join(folder, file), "{");
    else write(dir, "tools-rest", "{");
    problem(dir, new RegExp("stryker tools-rest: invalid " + file));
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
  assert.match(result.issues.join("\n"), /gremlins rest: go list failed/);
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
  write(dir, "hook", {
    packages: [{ ...row, result: { ...row.result, files: [] } }],
  });
  assert.deepEqual(collect(dir).issues, []);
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
  ["tools-rest", "release-rest"],
  ["tools-rest", "conformance"],
  ["release-rest", "commands"],
  ["commands", "release-rest"],
  ["conformance", "commands"],
] as const)
  test(`${id} rejects ${area} even with a fresh matching receipt`, (t) => {
    const dir = matrix(t);
    const file = areas[area] + "/code.ts";
    write(dir, id, stryker(file));
    const target = weeklyTargets.find((e) => e.id === id)!.target;
    assert.ok(
      collect(dir).issues.includes(
        "stryker " + target + ": out-of-scope file " + file,
      ),
    );
  });

test("tools-rest rejects excluded and noncanonical paths", (t) => {
  const dir = matrix(t);
  for (const file of [
    "../conformance/code.ts",
    "testing/code.ts",
    "code.test.ts",
    "mutation-config.ts",
    "..\\code.ts",
  ]) {
    write(dir, "tools-rest", stryker(areas["tools-rest"] + "/" + file));
    problem(dir, /stryker tools-rest: out-of-scope file/);
  }
});

test("Stryker validates file sources and mutant locations before exposing raw observations", (t) => {
  const dir = matrix(t);
  const file = tools + "/scripts/code.ts";
  const sample = stryker(file).files[file]!;
  const m = sample.mutants[0]!;
  for (const [report, pattern] of [
    [{ packages: [] }, /tools-rest: invalid files/],
    [{ files: [] }, /tools-rest: invalid files/],
    [
      { files: { [file]: { mutants: [] } } },
      /tools-rest: invalid file .*code.ts/,
    ],
    [
      { files: { [file]: { source: "" } } },
      /tools-rest: invalid file .*code.ts/,
    ],
    [
      { files: { [file]: { ...sample, mutants: [{ ...m, location: null }] } } },
      /tools-rest: invalid mutant in .*code.ts/,
    ],
    [
      {
        files: { [file]: { ...sample, mutants: [{ ...m, mutatorName: "" }] } },
      },
      /tools-rest: invalid mutant in .*code.ts/,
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
      /tools-rest: invalid mutant in .*code.ts/,
    ],
  ] as const) {
    write(dir, "tools-rest", report);
    problem(dir, pattern);
  }
  write(dir, "tools-rest", { files: { [file]: { source: "", mutants: [] } } });
  assert.deepEqual(collect(dir).issues, []);
  write(dir, "tools-rest", stryker(file));
  fs.unlinkSync(path.join(dir, "mutation-417-2-tools-rest", "receipt.json"));
  const result = problem(dir, /tools-rest: missing receipt/);
  assert.deepEqual(
    result.mutations.find((m) => m.target === "tools-rest"),
    {
      tool: "stryker",
      target: "tools-rest",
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
  assert.equal(result.receipts.length, 8);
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
    write(dir, id, { files: {}, config: { mutate: [areas[id] + "/code.ts"] } });
    problem(dir, /wrong area selection/);
    const mutate = strykerArgs({ area: target })[2]!.split(",");
    write(dir, id, { files: {}, config: { mutate } });
    assert.deepEqual(collect(dir).issues, []);
  }
});

test("an incremental Stryker run must explicitly force fresh results", (t) => {
  const dir = matrix(t);
  const mutate = strykerArgs({ area: "tools-rest" })[2]!.split(",");
  const report = stryker(areas["tools-rest"] + "/code.ts");
  for (const force of [false, undefined, "true"]) {
    write(dir, "tools-rest", {
      ...report,
      config: { mutate, incremental: true, force },
    });
    problem(dir, /tools-rest: incremental run without force/);
  }
  write(dir, "tools-rest", {
    ...report,
    config: { mutate, incremental: true, force: true },
  });
  assert.deepEqual(collect(dir).issues, []);
});
