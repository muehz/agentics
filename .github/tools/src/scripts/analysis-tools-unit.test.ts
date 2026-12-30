import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { runAnalysisTools } from "./analysis-tools-core.ts";

const PINS = { oxlint: "1.98.0", knip: "6.57.0" } as const;
type Tool = keyof typeof PINS;

function makeFixture(
  t: TestContext,
  devDependencies: Record<string, string> = PINS,
) {
  const cwd = mkdtempSync(join(tmpdir(), "agentics-analysis-unit-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  const write = (rel: string, content: string) => {
    const target = join(cwd, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  };
  write("package.json", JSON.stringify({ name: "unit", devDependencies }));
  const installFake = (
    tool: Tool,
    script: string,
    version: string = PINS[tool],
  ) => {
    const dir = `node_modules/${tool}`;
    const bin = tool === "oxlint" ? "bin/oxlint" : "bin/knip.js";
    write(`${dir}/package.json`, JSON.stringify({ version }));
    write(`${dir}/${bin}`, script);
  };
  const fakeReport = (
    tool: Tool,
    report: unknown,
    options: { exit?: number; stderr?: string; version?: string } = {},
  ) => {
    const versionLine =
      tool === "oxlint" ? `Version: ${PINS[tool]}` : PINS[tool];
    installFake(
      tool,
      `
if (process.argv.includes("--version")) {
  console.log(${JSON.stringify(versionLine)});
  process.exit(0);
}
if (${JSON.stringify(options.stderr ?? "")}) console.error(${JSON.stringify(options.stderr ?? "")});
console.log(${JSON.stringify(typeof report === "string" ? report : JSON.stringify(report))});
process.exit(${options.exit ?? 0});
`,
      options.version,
    );
  };
  const run = () => {
    const out: string[] = [];
    const err: string[] = [];
    const status = runAnalysisTools({
      cwd,
      log: (line) => out.push(line),
      error: (line) => err.push(line),
    });
    return { status, out, err };
  };
  return { cwd, write, installFake, fakeReport, run };
}

test("runAnalysisTools returns 0 when both oxlint and knip report no findings", (t) => {
  const f = makeFixture(t);
  f.fakeReport("oxlint", { diagnostics: [] });
  f.fakeReport("knip", { issues: [] });
  const { status, out, err } = f.run();
  assert.equal(status, 0);
  assert.deepEqual(out, [`oxlint ${PINS.oxlint}`, `knip ${PINS.knip}`]);
  assert.deepEqual(err, []);
});

test("runAnalysisTools formats oxlint and knip findings including spans, namespaces, and grouped symbols", (t) => {
  const f = makeFixture(t);
  f.fakeReport(
    "oxlint",
    {
      diagnostics: [
        {
          filename: "src\\a.ts",
          code: "no-unused-vars",
          message: "unused x",
          labels: [{ span: { line: 4, column: 7 } }],
        },
        {
          filename: "src/b.ts",
          code: "no-empty",
          message: "empty block",
          labels: [],
        },
      ],
    },
    { exit: 1, stderr: "lint stderr note" },
  );
  f.fakeReport(
    "knip",
    {
      issues: [
        {
          file: "src\\orphan.ts",
          owners: "ignored",
          files: [{ name: "src/orphan.ts" }],
          exports: [
            { name: "unusedFn", line: 9, col: 3 },
            [{ name: "dupA", namespace: "ns", line: 12 }, { name: "dupB" }],
          ],
        },
      ],
    },
    { exit: 0, stderr: "knip stderr note" },
  );
  const { status, err } = f.run();
  assert.equal(status, 1);
  assert.deepEqual(err, [
    "oxlint: lint stderr note",
    "oxlint: src/a.ts:4:7: no-unused-vars: unused x",
    "oxlint: src/b.ts: no-empty: empty block",
    "knip: knip stderr note",
    "knip: src/orphan.ts: files",
    "knip: src/orphan.ts:9:3: exports: unusedFn",
    "knip: src/orphan.ts:12:1: exports: ns.dupA, dupB",
  ]);
});

test("runAnalysisTools fails with status 2 on invalid pins, bad versions, invalid reports, and unexpected exit codes", (t) => {
  // Unpinned / range version in devDependencies.
  {
    const f = makeFixture(t, { oxlint: "^1.98.0", knip: PINS.knip });
    f.fakeReport("knip", { issues: [] });
    const { status, err } = f.run();
    assert.equal(status, 2);
    assert.ok(
      err.some((line) =>
        line.includes(
          "oxlint: installation failed: package.json must pin oxlint to an exact version",
        ),
      ),
      err.join("\n"),
    );
  }

  // Wrong installed package version.
  {
    const f = makeFixture(t);
    f.fakeReport("oxlint", { diagnostics: [] }, { version: "0.0.1" });
    f.fakeReport("knip", { issues: [] });
    const { status, err } = f.run();
    assert.equal(status, 2);
    assert.ok(
      err.some((line) =>
        line.includes(
          `oxlint: installation failed: expected ${PINS.oxlint}, installed 0.0.1`,
        ),
      ),
    );
  }

  // Bad --version output and nonzero --version exit.
  {
    const f = makeFixture(t);
    f.installFake("oxlint", `console.log("wrong"); process.exit(0);`);
    f.installFake("knip", `console.log("6.57.0"); process.exit(1);`);
    const { status, err } = f.run();
    assert.equal(status, 2);
    assert.ok(
      err.some((line) => line.includes("oxlint: version check failed:")),
    );
    assert.ok(err.some((line) => line.includes("knip: version check failed:")));
  }

  // Exit 1 with zero findings or exit 2 with findings fails as status 2.
  {
    const f = makeFixture(t);
    f.fakeReport("oxlint", { diagnostics: [] }, { exit: 1 });
    f.fakeReport("knip", { issues: [{ file: "a.ts", exports: "not-array" }] });
    const { status, err } = f.run();
    assert.equal(status, 2);
    assert.ok(
      err.some((line) => line.includes("oxlint: analysis failed: exit 1")),
    );
    assert.ok(
      err.some((line) =>
        line.includes("knip: analysis failed: invalid report"),
      ),
    );
  }

  // Malformed JSON report.
  {
    const f = makeFixture(t);
    f.fakeReport("oxlint", "{not-json");
    f.fakeReport("knip", { issues: [] });
    const { status, err } = f.run();
    assert.equal(status, 2);
    assert.ok(
      err.some((line) =>
        line.includes(
          "oxlint: analysis failed: invalid report (exit 0): {not-json",
        ),
      ),
    );
  }

  // Terminated by signal (POSIX).
  if (process.platform !== "win32") {
    const f = makeFixture(t);
    f.installFake("oxlint", `process.kill(process.pid, "SIGKILL");`);
    f.fakeReport("knip", { issues: [] });
    const { status, err } = f.run();
    assert.equal(status, 2);
    assert.ok(
      err.some((line) =>
        line.includes("oxlint: version check failed: terminated by SIGKILL"),
      ),
    );
  }
});
