import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  fixtureGitEnv,
  git as fixtureGit,
} from "../conformance/testing/git-checkout.ts";
import {
  coalesceReport,
  inInventory,
  main,
  parseReport,
} from "./ci-evals-coverage.ts";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const ENGINE = ".github/tools/src/evals";

const record = (source: string, ...lines: [number, number][]) =>
  [
    "TN:",
    `SF:${source}`,
    "FN:1,f",
    "FNDA:1,f",
    "FNF:1",
    "FNH:1",
    "BRDA:1,0,0,1",
    "BRDA:2,1,0,-",
    "BRF:2",
    "BRH:1",
    ...lines.map(([line, hits]) => `DA:${line},${hits}`),
    `LH:${lines.filter(([, hits]) => hits > 0).length}`,
    `LF:${lines.length}`,
    "end_of_record",
    "",
  ].join("\n");

/** A repository with tracked engine files, a report directory and an empty output directory. */
function fixture(
  t: test.TestContext,
  reports: Record<string, string>,
  tracked: readonly string[] = ["run/run.ts", "bank/bank.ts"],
) {
  const base = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "agentics-evals-coverage-")),
  );
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "repo");
  fs.mkdirSync(root);
  fixtureGit(root, "init", "-q");
  for (const file of tracked) {
    const target = path.join(root, ENGINE, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, "export {};\n");
  }
  if (tracked.length > 0) fixtureGit(root, "add", "--", ".");
  const input = path.join(base, "reports");
  fs.mkdirSync(input);
  for (const [name, text] of Object.entries(reports))
    fs.writeFileSync(path.join(input, name), text);
  const out = path.join(base, "out");
  const errors: string[] = [];
  const run = (
    overrides: { args?: string[]; env?: Record<string, string> } = {},
  ) => {
    errors.length = 0;
    return main(
      overrides.args ?? [
        "--input",
        input,
        "--expect",
        "2",
        "--commit",
        SHA,
        "--root",
        root,
        "--out",
        out,
      ],
      {
        env: { ...fixtureGitEnv(), ...overrides.env },
        report: (message) => errors.push(message),
      },
    );
  };
  return { base, root, input, out, errors, run };
}

const valid = {
  "fast.lcov": record("src/evals/run/run.ts", [1, 2], [2, 0], [3, 1]),
  "heavy.lcov": record("src\\evals\\run\\run.ts", [1, 3], [2, 0], [4, 5]),
};

test("two reports merge with line hits summed under repository-relative paths", (t) => {
  const f = fixture(t, valid);
  assert.equal(f.run(), 0, f.errors.join("\n"));
  assert.equal(
    fs.readFileSync(path.join(f.out, "lcov.info"), "utf8"),
    [
      "TN:",
      `SF:${ENGINE}/run/run.ts`,
      "DA:1,5",
      "DA:2,0",
      "DA:3,1",
      "DA:4,5",
      "LF:4",
      "LH:3",
      "end_of_record",
      "",
    ].join("\n"),
  );
});

test("a file seen by only one report is kept, and records are sorted by path", (t) => {
  const f = fixture(t, {
    "fast.lcov": record("src/evals/run/run.ts", [1, 1]),
    "heavy.lcov": record("src/evals/bank/bank.ts", [1, 0]),
  });
  assert.equal(f.run(), 0, f.errors.join("\n"));
  const merged = fs.readFileSync(path.join(f.out, "lcov.info"), "utf8");
  assert.deepEqual(merged.match(/^SF:.*$/gm), [
    `SF:${ENGINE}/bank/bank.ts`,
    `SF:${ENGINE}/run/run.ts`,
  ]);
});

test("an absolute path inside the repository root becomes repository-relative", (t) => {
  const f = fixture(t, valid);
  fs.writeFileSync(
    path.join(f.input, "heavy.lcov"),
    record(path.join(f.root, ENGINE, "bank", "bank.ts"), [1, 1]),
  );
  assert.equal(f.run(), 0, f.errors.join("\n"));
  assert.match(
    fs.readFileSync(path.join(f.out, "lcov.info"), "utf8"),
    new RegExp(`^SF:${ENGINE.replaceAll(".", "\\.")}/bank/bank\\.ts$`, "m"),
  );
});

test("the summary names the commit, totals the inventory and lists files never loaded", (t) => {
  const f = fixture(
    t,
    {
      "fast.lcov":
        record("src/evals/run/run.ts", [1, 2], [2, 0], [3, 1], [4, 1]) +
        record("src/scripts/helper.ts", [1, 0], [2, 0]),
      "heavy.lcov": record("src/evals/run/run.ts", [1, 1]),
    },
    ["run/run.ts", "bank/bank.ts", "z/last.ts", "run/run.test.ts"],
  );
  fs.mkdirSync(path.join(f.root, ENGINE, "untracked"));
  fs.writeFileSync(path.join(f.root, ENGINE, "untracked", "new.ts"), "");
  const jobSummary = path.join(f.base, "job-summary.md");
  fs.writeFileSync(jobSummary, "earlier step\n");
  assert.equal(
    f.run({ env: { GITHUB_STEP_SUMMARY: jobSummary } }),
    0,
    f.errors.join("\n"),
  );
  const summary = fs.readFileSync(path.join(f.out, "summary.md"), "utf8");
  assert.equal(
    summary,
    [
      "### Eval engine coverage",
      "",
      `Commit: \`${SHA}\``,
      "",
      "Line coverage counts the inventory files that the tests loaded. There is no threshold.",
      "",
      "| Inventory files | Loaded | Never loaded | Lines hit | Lines found | Line coverage |",
      "| ---: | ---: | ---: | ---: | ---: | ---: |",
      "| 3 | 1 | 2 | 3 | 4 | 75.00% |",
      "",
      "#### Never loaded",
      "",
      `- \`${ENGINE}/bank/bank.ts\``,
      `- \`${ENGINE}/z/last.ts\``,
      "",
    ].join("\n"),
  );
  assert.equal(fs.readFileSync(jobSummary, "utf8"), "earlier step\n" + summary);
});

test("a summary with every inventory file loaded says so", (t) => {
  const f = fixture(t, valid, ["run/run.ts"]);
  assert.equal(f.run(), 0, f.errors.join("\n"));
  assert.match(
    fs.readFileSync(path.join(f.out, "summary.md"), "utf8"),
    /#### Never loaded\n\nNone\.\n$/,
  );
});

test("the inventory is engine sources without tests, fixtures and support directories", () => {
  for (const file of [
    "run/run.ts",
    "top.ts",
    "a/b/c/deep.ts",
    "a/testing.ts",
    "a/scripts.ts",
    "a/fixtures-helper.ts",
  ])
    assert.equal(inInventory(`${ENGINE}/${file}`), true, file);
  for (const file of [
    "run/run.test.ts",
    "run/sample.fixture.ts",
    "testing/helper.ts",
    "a/b/testing/deep/helper.ts",
    "fixtures/data.ts",
    "a/fixtures/data.ts",
    "scripts/reporter.ts",
    "a/scripts/tool.ts",
    "a/data.json",
    "README.md",
  ])
    assert.equal(inInventory(`${ENGINE}/${file}`), false, file);
  assert.equal(inInventory(".github/tools/src/scripts/node-test.ts"), false);
  assert.equal(inInventory(".github/tools/src/evals-other/a.ts"), false);
});

function assertRejected(
  t: test.TestContext,
  reports: Record<string, string>,
  problem: RegExp,
) {
  const f = fixture(t, reports);
  fs.mkdirSync(f.out);
  fs.writeFileSync(path.join(f.out, "lcov.info"), "stale");
  fs.writeFileSync(path.join(f.out, "summary.md"), "stale");
  assert.equal(f.run(), 1);
  assert.match(f.errors.join("\n"), problem);
  // A rejected run leaves nothing that an upload step could publish.
  assert.deepEqual(fs.readdirSync(f.out), []);
}

test("a missing report is rejected", (t) => {
  assertRejected(
    t,
    { "fast.lcov": valid["fast.lcov"] },
    /missing report: expected 2 reports in .*, found 1 \(fast\.lcov\)/,
  );
  assertRejected(t, {}, /missing report: expected 2 reports in .*, found 0/);
});

test("more reports than expected are rejected", (t) => {
  assertRejected(
    t,
    { ...valid, "other.lcov": valid["fast.lcov"] },
    /unexpected report: expected 2 reports in .*, found 3/,
  );
});

test("a named report that does not exist is rejected", (t) => {
  const f = fixture(t, valid);
  assert.equal(
    f.run({
      args: [
        "--report",
        path.join(f.input, "fast.lcov"),
        "--report",
        path.join(f.input, "gone.lcov"),
        "--expect",
        "2",
        "--commit",
        SHA,
        "--root",
        f.root,
        "--out",
        f.out,
      ],
    }),
    1,
  );
  assert.match(f.errors.join("\n"), /missing report: .*gone\.lcov/);
});

test("an input directory that does not exist is rejected", (t) => {
  const f = fixture(t, valid);
  fs.rmSync(f.input, { recursive: true });
  assert.equal(f.run(), 1);
  assert.match(f.errors.join("\n"), /missing report: cannot read /);
});

test("named report paths merge like a directory of reports", (t) => {
  const f = fixture(t, valid);
  assert.equal(
    f.run({
      args: [
        "--report",
        path.join(f.input, "fast.lcov"),
        "--report",
        path.join(f.input, "heavy.lcov"),
        "--expect",
        "2",
        "--commit",
        SHA,
        "--root",
        f.root,
        "--out",
        f.out,
      ],
    }),
    0,
    f.errors.join("\n"),
  );
  assert.match(
    fs.readFileSync(path.join(f.out, "lcov.info"), "utf8"),
    /DA:1,5/,
  );
});

test("a report named twice is rejected, however its path is spelled", (t) => {
  const f = fixture(t, valid);
  const fast = path.join(f.input, "fast.lcov");
  for (const again of [fast, [f.input, ".", "fast.lcov"].join(path.sep)]) {
    fs.mkdirSync(f.out, { recursive: true });
    fs.writeFileSync(path.join(f.out, "lcov.info"), "stale");
    fs.writeFileSync(path.join(f.out, "summary.md"), "stale");
    const args = [
      "--report",
      fast,
      "--report",
      again,
      "--expect",
      "2",
      "--commit",
      SHA,
      "--root",
      f.root,
      "--out",
      f.out,
    ];
    assert.equal(f.run({ args }), 1, again);
    assert.match(f.errors.join("\n"), /duplicate report: .*fast\.lcov/);
    assert.deepEqual(fs.readdirSync(f.out), []);
  }
});

test("an empty report is rejected", (t) => {
  for (const text of ["", "  \n\n"])
    assertRejected(
      t,
      { ...valid, "heavy.lcov": text },
      /empty report: .*heavy\.lcov/,
    );
});

const source = "SF:src/evals/run/run.ts\n";
for (const [name, text, problem] of [
  ["text that is not LCOV", "not lcov at all\n", /:1: unknown record/],
  ["no file record", "TN:\n", /no SF: record/],
  [
    "an unterminated file record",
    `${source}DA:1,1\n`,
    /file record is not closed by end_of_record/,
  ],
  [
    "a file record opened inside another",
    `${source}DA:1,1\n${source}DA:1,1\nend_of_record\n`,
    /:3: SF: inside an open file record/,
  ],
  ["an empty source path", "SF:\nend_of_record\n", /:1: SF: without a path/],
  ["a line hit outside a file record", "DA:1,1\n", /:1: DA: outside a file/],
  [
    "an end without a file record",
    "end_of_record\n",
    /:1: end_of_record outside a file record/,
  ],
  [
    "a non-numeric hit count",
    `${source}DA:1,many\nend_of_record\n`,
    /:2: invalid DA: record/,
  ],
  [
    "a missing hit count",
    `${source}DA:1\nend_of_record\n`,
    /:2: invalid DA: record/,
  ],
  ["line zero", `${source}DA:0,1\nend_of_record\n`, /:2: invalid DA: record/],
  [
    "a line number beyond safe integers",
    `${source}DA:9007199254740993,1\nend_of_record\n`,
    /:2: invalid DA: record/,
  ],
  [
    "a repeated line within one file record",
    `${source}DA:1,1\nDA:1,1\nend_of_record\n`,
    /:3: line 1 is recorded twice/,
  ],
] as const)
  test(`a malformed report is rejected: ${name}`, (t) => {
    assertRejected(
      t,
      { ...valid, "heavy.lcov": text },
      new RegExp(`malformed report: .*heavy\\.lcov.*${problem.source}`),
    );
  });

test("a file record duplicated within one report is rejected", (t) => {
  assertRejected(
    t,
    {
      ...valid,
      "heavy.lcov":
        record("src/evals/run/run.ts", [1, 1]) +
        record("src\\evals\\bank\\..\\run\\run.ts", [1, 1]),
    },
    new RegExp(
      `duplicate file record: .*heavy\\.lcov: ${ENGINE.replaceAll(".", "\\.")}/run/run\\.ts`,
    ),
  );
});

test("a path outside the repository root is rejected", (t) => {
  for (const outside of [
    "../../../elsewhere/a.ts",
    "..\\..\\..\\repo-sibling\\a.ts",
    "/outside/a.ts",
    "Z:\\outside\\a.ts",
    "../..",
  ])
    assertRejected(
      t,
      { ...valid, "heavy.lcov": record(outside, [1, 1]) },
      /path outside the repository root: .*heavy\.lcov: /,
    );
});

test("every problem in every report is named at once", (t) => {
  const f = fixture(t, {
    "fast.lcov": "",
    "heavy.lcov":
      record("/outside/a.ts", [1, 1]) +
      record("src/evals/run/run.ts", [1, 1]) +
      record("src/evals/run/run.ts", [1, 1]),
  });
  assert.equal(f.run(), 1);
  const output = f.errors.join("\n");
  assert.match(output, /empty report: .*fast\.lcov/);
  assert.match(output, /path outside the repository root: .*heavy\.lcov/);
  assert.match(output, /duplicate file record: .*heavy\.lcov/);
});

test("an inventory that cannot be read or is empty is rejected", (t) => {
  const empty = fixture(t, valid, []);
  assert.equal(empty.run(), 1);
  assert.match(empty.errors.join("\n"), /no tracked engine source files/);
  const notGit = fixture(t, valid);
  fs.rmSync(path.join(notGit.root, ".git"), { recursive: true, force: true });
  assert.equal(
    notGit.run({ env: { GIT_CEILING_DIRECTORIES: notGit.base } }),
    1,
  );
  assert.match(notGit.errors.join("\n"), /cannot list tracked files/);
});

test("incomplete or invalid arguments are usage errors", (t) => {
  const f = fixture(t, valid);
  const good = {
    "--input": f.input,
    "--expect": "2",
    "--commit": SHA,
    "--root": f.root,
    "--out": f.out,
  };
  const without = (flag: string) =>
    Object.entries(good)
      .filter(([key]) => key !== flag)
      .flat();
  const changed = (flag: string, value: string) =>
    Object.entries({ ...good, [flag]: value }).flat();
  for (const args of [
    [],
    ...Object.keys(good).map(without),
    changed("--expect", "0"),
    changed("--expect", "two"),
    changed("--commit", "main"),
    changed("--commit", `${SHA}\n`),
    [...Object.entries(good).flat(), "--report", "x.lcov"],
    [...Object.entries(good).flat(), "--unknown", "x"],
  ]) {
    assert.equal(f.run({ args }), 2, args.join(" "));
    assert.match(f.errors.join("\n"), /usage: ci-evals-coverage\.ts/);
  }
  assert.equal(fs.existsSync(f.out), false);
});

test("coalescing sums the records node writes for each instance of one module", () => {
  const raw =
    record("src\\evals\\run\\run.ts", [1, 1], [2, 0]) +
    record("src\\evals\\bank\\bank.ts", [1, 4]) +
    record("src\\evals\\run\\run.ts", [1, 1], [2, 3]);
  assert.equal(
    coalesceReport(raw),
    [
      "TN:",
      "SF:src/evals/bank/bank.ts",
      "DA:1,4",
      "LF:1",
      "LH:1",
      "end_of_record",
      "TN:",
      "SF:src/evals/run/run.ts",
      "DA:1,2",
      "DA:2,3",
      "LF:2",
      "LH:2",
      "end_of_record",
      "",
    ].join("\n"),
  );
});

test("coalescing leaves alone a report with no repeated file and a report it cannot read", () => {
  assert.equal(coalesceReport(valid["fast.lcov"]), undefined);
  assert.equal(coalesceReport(""), undefined);
  assert.equal(
    coalesceReport(record("a.ts", [1, 1]) + record("a.ts", [1, 1]) + "SF:b"),
    undefined,
  );
});

test("parseReport reports the label it was given", () => {
  assert.deepEqual(
    parseReport("junk\n", { label: "fast", root: "/r", workspace: "." })
      .problems,
    ["malformed report: fast:1: unknown record"],
  );
});

test("coalescing and scanning handle unique normalized records, checksums, CRLF, and malformed DA edge cases", () => {
  // Unique records (even with backslashes) return undefined immediately.
  const uniqueCrlf = [
    "TN:",
    "SF:src\\evals\\run\\run.ts",
    "DA:1,2,chk1",
    "DA:2,0",
    "end_of_record",
    "TN:",
    "SF:src/evals/bank/bank.ts",
    "DA:1,1",
    "end_of_record",
    "",
  ].join("\r\n");
  assert.equal(coalesceReport(uniqueCrlf), undefined);
  const parsed = parseReport(uniqueCrlf, {
    label: "crlf",
    root: "/repo",
    workspace: ".github/tools",
  });
  assert.deepEqual(parsed.problems, []);
  assert.equal(
    parsed.coverage.get(".github/tools/src/evals/run/run.ts")!.lines.get(1),
    2,
  );

  // Duplicate normalized via `..` and backslashes coalesces and sums hits.
  const normalizedDup =
    record("src/evals/run/run.ts", [1, 2], [3, 1]) +
    record("src\\evals\\bank\\..\\run\\run.ts", [1, 5], [2, 0]);
  assert.equal(
    coalesceReport(normalizedDup),
    [
      "TN:",
      "SF:src/evals/run/run.ts",
      "DA:1,7",
      "DA:2,0",
      "DA:3,1",
      "LF:3",
      "LH:2",
      "end_of_record",
      "",
    ].join("\n"),
  );

  // Leading-zero line, empty checksum, extra comma, unsafe hits, and ignored tag outside file record.
  for (const [text, expected] of [
    ["SF:src/evals/a.ts\nDA:01,1\nend_of_record\n", /:2: invalid DA: record/],
    ["SF:src/evals/a.ts\nDA:1,2,\nend_of_record\n", /:2: invalid DA: record/],
    [
      "SF:src/evals/a.ts\nDA:1,2,a,b\nend_of_record\n",
      /:2: invalid DA: record/,
    ],
    [
      "SF:src/evals/a.ts\nDA:1,9007199254740992\nend_of_record\n",
      /:2: invalid DA: record/,
    ],
    ["BRDA:1,0,0,1\n", /:1: BRDA: outside a file record/],
  ] as const) {
    assert.equal(coalesceReport(text), undefined);
    const res = parseReport(text, {
      label: "edge",
      root: "/repo",
      workspace: ".github/tools",
    });
    assert.match(res.problems.join("\n"), expected);
  }
});
