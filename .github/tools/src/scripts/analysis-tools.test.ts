import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";

const repo = resolve(import.meta.dirname, "../../../..");
const workspace = ".github/tools";
const src = `${workspace}/src`;
const runner = `${src}/scripts/analysis-tools.ts`;
const oxlintConfig = `${workspace}/.oxlintrc.json`;
const knipConfig = `${workspace}/knip.json`;
const manifest = JSON.parse(
  readFileSync(resolve(repo, "package.json"), "utf8"),
) as {
  scripts: Record<string, string>;
  devDependencies: Record<string, string>;
};
// Read from the manifest, so a dependency bump needs no matching edit here.
const pins = {
  oxlint: manifest.devDependencies.oxlint!,
  knip: manifest.devDependencies.knip!,
};
type Tool = keyof typeof pins;

test("the root npm scripts expose both TypeScript analyzers through check:tools", () => {
  assert.equal(manifest.scripts["check:tools"], `node ${runner}`);
  for (const [tool, version] of Object.entries(pins))
    assert.match(version ?? "", /^\d+\.\d+\.\d+$/, tool);
});

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "agentics-analysis-tools-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
  const write = (path: string, content: string) => {
    const target = join(cwd, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  };
  write(
    "package.json",
    JSON.stringify({
      name: "analysis-fixture",
      workspaces: [workspace],
      scripts: { example: `node ${src}/cli.ts` },
      devDependencies: pins,
    }),
  );
  write(
    `${workspace}/package.json`,
    JSON.stringify({ name: "fixture-tools", type: "module" }),
  );
  for (const config of [oxlintConfig, knipConfig]) {
    write(config, readFileSync(join(repo, config), "utf8"));
  }

  const run = () => {
    const result = spawnSync(process.execPath, [join(repo, runner)], {
      cwd,
      encoding: "utf8",
    });
    assert.ifError(result.error);
    return {
      status: result.status,
      output: `${result.stdout}${result.stderr}`,
    };
  };
  return { cwd, write, run };
}

function realTools(t: TestContext) {
  const f = fixture(t);
  symlinkSync(
    join(repo, "node_modules"),
    join(f.cwd, "node_modules"),
    "junction",
  );
  f.write(
    `${src}/cli.ts`,
    `
    import { fromCli } from "./cli-helper.ts";
    console.log(fromCli());
    const commands = ["asset-roster"];
    for (const name of commands) await (await import(\`./release/commands/\${name}.ts\`)).run();
  `,
  );
  f.write(`${src}/cli-helper.ts`, "export const fromCli = () => 'cli';");
  f.write(
    `${src}/workflow.ts`,
    `import { fromWorkflow } from "./workflow-helper.ts"; console.log(fromWorkflow());`,
  );
  f.write(
    `${src}/workflow-helper.ts`,
    "export const fromWorkflow = () => 'workflow';",
  );
  f.write(
    ".github/workflows/fixture.yml",
    `name: fixture
on: workflow_dispatch
jobs:
  fixture:
    runs-on: ubuntu-latest
    steps:
      - run: node ${src}/workflow.ts
`,
  );
  f.write(
    `${src}/entry.test.ts`,
    `
    import { test } from "node:test";
    import { fromTest } from "./test-helper.ts";
    test("consumes helper", () => console.log(fromTest()));
  `,
  );
  f.write(`${src}/test-helper.ts`, "export const fromTest = () => 'test';");
  f.write(
    `${src}/release/commands/asset-roster.ts`,
    `
    import { fromDynamic } from "../../dynamic-helper.ts";
    export const run = () => console.log(fromDynamic());
  `,
  );
  f.write(
    `${src}/dynamic-helper.ts`,
    "export const fromDynamic = () => 'dynamic';",
  );
  f.write(`${src}/scripts/cloud-setup.ts`, "console.log('cloud');");
  f.write(
    ".github/scripts/cloud-setup.sh",
    `node ${src}/scripts/cloud-setup.ts\n`,
  );
  for (const [, file] of entries.slice(3)) {
    f.write(`${workspace}/${file}`, `console.log(${JSON.stringify(file)});`);
  }
  return f;
}

const entries = [
  ["src/**/*.test.ts", "src/entry.test.ts"],
  [
    "src/release/commands/asset-roster.ts",
    "src/release/commands/asset-roster.ts",
  ],
  ["src/scripts/cloud-setup.ts", "src/scripts/cloud-setup.ts"],
  [
    "src/evals/scripts/declare-subject-input.ts",
    "src/evals/scripts/declare-subject-input.ts",
  ],
  ["src/evals/**/*.fixture.ts", "src/evals/sample.fixture.ts"],
  [
    "src/evals/compare/shims/shim-descendant-probe.ts",
    "src/evals/compare/shims/shim-descendant-probe.ts",
  ],
  [
    "src/evals/compare/shims/shim-suite-worker.ts",
    "src/evals/compare/shims/shim-suite-worker.ts",
  ],
  [
    "src/evals/compare/shims/shim-suite.ts",
    "src/evals/compare/shims/shim-suite.ts",
  ],
  [
    "src/evals/compare/shims/survivors-probe.ts",
    "src/evals/compare/shims/survivors-probe.ts",
  ],
  [
    "src/evals/process/testing/borrowed-stdin-probe.ts",
    "src/evals/process/testing/borrowed-stdin-probe.ts",
  ],
  [
    "src/evals/process/testing/borrowed-stdin-windows.ts",
    "src/evals/process/testing/borrowed-stdin-windows.ts",
  ],
  [
    "src/evals/process/testing/borrowed-stdin-worker.ts",
    "src/evals/process/testing/borrowed-stdin-worker.ts",
  ],
  [
    "src/evals/process/testing/compiler-smoke-windows.ts",
    "src/evals/process/testing/compiler-smoke-windows.ts",
  ],
  [
    "src/evals/process/testing/posix-lifecycle-container.ts",
    "src/evals/process/testing/posix-lifecycle-container.ts",
  ],
  [
    "src/evals/process/testing/process-prerequisite-probe.ts",
    "src/evals/process/testing/process-prerequisite-probe.ts",
  ],
  [
    "src/evals/process/testing/process-prerequisite-windows.ts",
    "src/evals/process/testing/process-prerequisite-windows.ts",
  ],
  [
    "src/evals/process/testing/process-prerequisite-worker.ts",
    "src/evals/process/testing/process-prerequisite-worker.ts",
  ],
  [
    "src/evals/process/testing/windows-containment-observation-deadline-runner.ts",
    "src/evals/process/testing/windows-containment-observation-deadline-runner.ts",
  ],
  [
    "src/evals/process/testing/windows-containment-witness-stub.ts",
    "src/evals/process/testing/windows-containment-witness-stub.ts",
  ],
  [
    "src/evals/provider/run-suite-worker.ts",
    "src/evals/provider/run-suite-worker.ts",
  ],
  ["src/evals/provider/run-suite.ts", "src/evals/provider/run-suite.ts"],
  [
    "src/evals/provider/stdin-suite-worker.ts",
    "src/evals/provider/stdin-suite-worker.ts",
  ],
  ["src/evals/provider/stdin-suite.ts", "src/evals/provider/stdin-suite.ts"],
  [
    "src/evals/testing/hook-guard-double.ts",
    "src/evals/testing/hook-guard-double.ts",
  ],
] as const;

const lintIgnorePattern =
  "src/evals/fixtures/execute/single-task-plan/files/src/limit.mjs";
const lintIgnore = `${workspace}/${lintIgnorePattern}`;

test("the analysis configs allow only documented roots and no suppressions", () => {
  const { $schema: _lintSchema, ...lint } = JSON.parse(
    readFileSync(join(repo, oxlintConfig), "utf8"),
  );
  const { $schema: _knipSchema, ...knip } = JSON.parse(
    readFileSync(join(repo, knipConfig), "utf8"),
  );
  assert.deepEqual(lint, {
    categories: { correctness: "warn" },
    ignorePatterns: [lintIgnorePattern],
  });
  assert.deepEqual(knip, {
    workspaces: {
      [workspace]: {
        entry: entries.map(([pattern]) => pattern),
        project: ["src/**/*.ts"],
      },
    },
  });
});

test("inline suppressions are limited to the Stryker ANSI escape matcher", () => {
  const cwd = resolve(repo, src);
  const directive =
    /(?:\/\/|\/\*)\s*(?:eslint|oxlint)-disable\b|@(?:public|beta|alias)\b/;
  for (const entry of globSync("**/*.ts", { cwd, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      if (!directive.test(line)) continue;
      const location = `${file}:${index + 1}`;
      assert.equal(file, join(cwd, "scripts/mutation-stryker.ts"), location);
      assert.match(
        line,
        /^\s*\/\/ eslint-disable-next-line no-control-regex\s*$/,
        location,
      );
      assert.ok(
        lines[index + 1]?.includes("output.replace(/\\u001b"),
        location,
      );
    }
  }
});

test("the pinned tools accept CLI, test, workflow and dynamic entry points", (t) => {
  const result = realTools(t).run();
  assert.equal(result.status, 0, result.output);
  for (const [tool, version] of Object.entries(pins))
    assert.ok(result.output.includes(`${tool} ${version}`));
});

for (const [pattern, file] of entries) {
  test(`Knip needs ${pattern} to recognize its live caller`, (t) => {
    const f = realTools(t);
    const original = readFileSync(join(f.cwd, knipConfig), "utf8");
    const config = JSON.parse(original);
    const tools = config.workspaces[workspace];
    tools.entry = tools.entry.filter((entry: string) => entry !== pattern);
    f.write(knipConfig, JSON.stringify(config));
    const missing = f.run();
    assert.equal(missing.status, 1, missing.output);
    assert.ok(
      missing.output.includes(`knip: ${workspace}/${file}: files`),
      missing.output,
    );
    f.write(knipConfig, original);
    const restored = f.run();
    assert.equal(restored.status, 0, restored.output);
  });
}

test("the installed Oxlint ignores the staged limit.mjs stub until the exclusion is removed", (t) => {
  const f = realTools(t);
  f.write(
    lintIgnore,
    "export function clampLimit(value, min, max) { if (value < min) return min; return value; }\n",
  );
  const ignored = f.run();
  assert.equal(ignored.status, 0, ignored.output);
  const original = readFileSync(join(f.cwd, oxlintConfig), "utf8");
  const config = JSON.parse(original);
  delete config.ignorePatterns;
  f.write(oxlintConfig, JSON.stringify(config));
  const reported = f.run();
  assert.equal(reported.status, 1, reported.output);
  assert.match(
    reported.output,
    /oxlint: \.github\/tools\/src\/evals\/fixtures\/execute\/single-task-plan\/files\/src\/limit\.mjs:1:\d+: .*no-unused-vars.*max/,
  );
  f.write(oxlintConfig, original);
  const restored = f.run();
  assert.equal(restored.status, 0, restored.output);
});

test("the installed Oxlint reports a warning in a test file as a finding", (t) => {
  const f = realTools(t);
  f.write(`${src}/bad.test.ts`, "const unusedVariable = 1;\n");
  const { status, output } = f.run();
  assert.match(
    output,
    /oxlint: \.github\/tools\/src\/bad\.test\.ts:1:\d+: .*no-unused-vars.*unusedVariable/,
  );
  assert.equal(status, 1, output);
});

test("the installed Knip reports an unused export in a used module and an unused file", (t) => {
  const f = realTools(t);
  f.write(
    `${src}/cli-helper.ts`,
    "export const fromCli = () => 'cli';\nexport const unusedSymbol = 1;\n",
  );
  f.write(`${src}/orphan.ts`, "console.log('orphan');\n");
  const { status, output } = f.run();
  assert.match(
    output,
    /knip: \.github\/tools\/src\/cli-helper\.ts:2:\d+: exports: unusedSymbol/,
  );
  assert.match(output, /knip: \.github\/tools\/src\/orphan\.ts: files/);
  assert.equal(status, 1, output);
});

test("a Knip suppressions file cannot hide unused tools files", (t) => {
  const f = realTools(t);
  f.write(`${src}/orphan.ts`, "console.log('orphan');\n");
  const args = [
    "node_modules/knip/bin/knip.js",
    "--config",
    knipConfig,
    "--workspace",
    workspace,
    "--files",
    "--exports",
    "--no-progress",
  ];
  for (const flags of [["--suppress-all"], []]) {
    const result = spawnSync(process.execPath, [...args, ...flags], {
      cwd: f.cwd,
      encoding: "utf8",
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  }
  const { status, output } = f.run();
  assert.match(output, /knip: \.github\/tools\/src\/orphan\.ts: files/);
  assert.equal(status, 1, output);
});

for (const [tool, file, content, diagnostic] of [
  [
    "oxlint",
    "bad.test.ts",
    "const unusedVariable = 1;\n",
    /oxlint: \.github\/tools\/src\/coverage\/bad\.test\.ts:1:\d+: .*no-unused-vars.*unusedVariable/,
  ],
  [
    "knip",
    "orphan.ts",
    "console.log('orphan');\n",
    /knip: \.github\/tools\/src\/coverage\/orphan\.ts: files/,
  ],
] as const) {
  test(`${tool} checks tools source even when .gitignore matches coverage`, (t) => {
    const f = realTools(t);
    f.write(".gitignore", "coverage\n");
    f.write(`${src}/coverage/${file}`, content);
    const { status, output } = f.run();
    assert.match(output, diagnostic);
    assert.doesNotMatch(output, tool === "oxlint" ? /knip:/ : /oxlint:/);
    assert.equal(status, 1, output);
  });
}

function fakeTool(
  f: ReturnType<typeof fixture>,
  tool: Tool,
  report: object | string,
  version: string = pins[tool],
) {
  const dir = `node_modules/${tool}`;
  const bin = tool === "oxlint" ? "bin/oxlint" : "bin/knip.js";
  const versionLine = tool === "oxlint" ? `Version: ${pins[tool]}` : pins[tool];
  f.write(`${dir}/package.json`, JSON.stringify({ version }));
  f.write(
    `${dir}/${bin}`,
    typeof report === "string"
      ? report
      : `
    if (process.argv.includes("--version")) {
      console.log(${JSON.stringify(versionLine)});
    } else {
      console.error("diagnostic stream preserved");
      console.log(${JSON.stringify(JSON.stringify(report))});
    }
  `,
  );
}

const clean = { oxlint: { diagnostics: [] }, knip: { issues: [] } };
const findings = {
  oxlint: {
    diagnostics: [
      {
        filename: `${src}/printed.ts`,
        labels: [],
        code: "no-unused-vars",
        message: "found",
      },
    ],
  },
  knip: {
    issues: [
      { file: `${src}/printed.ts`, files: [{ name: `${src}/printed.ts` }] },
    ],
  },
};

for (const tool of ["oxlint", "knip"] as const) {
  const other = tool === "oxlint" ? "knip" : "oxlint";

  test(`${tool}: a zero-exit report containing findings fails with tool and file`, (t) => {
    const f = fixture(t);
    fakeTool(f, other, clean[other]);
    fakeTool(f, tool, findings[tool]);
    const { status, output } = f.run();
    assert.ok(output.includes(`${tool}: ${src}/printed.ts:`), output);
    assert.ok(output.includes(`${tool}: diagnostic stream preserved`), output);
    assert.equal(status, 1, output);
  });

  test(`${tool}: a missing local installation fails`, (t) => {
    const f = fixture(t);
    fakeTool(f, other, clean[other]);
    const { status, output } = f.run();
    assert.match(output, new RegExp(`${tool}: installation failed: ENOENT`));
    assert.equal(status, 2, output);
  });

  test(`${tool}: a broken local installation fails and retains stderr`, (t) => {
    const f = fixture(t);
    fakeTool(f, other, clean[other]);
    fakeTool(f, tool, `throw new Error("broken local executable");`);
    const { status, output } = f.run();
    assert.ok(output.includes(`${tool}: version check failed:`), output);
    assert.ok(output.includes("Error: broken local executable"), output);
    assert.equal(status, 2, output);
  });

  test(`${tool}: an installed package with the wrong version fails`, (t) => {
    const f = fixture(t);
    fakeTool(f, other, clean[other]);
    fakeTool(f, tool, clean[tool], "0.0.0");
    const { status, output } = f.run();
    assert.ok(
      output.includes(
        `${tool}: installation failed: expected ${pins[tool]}, installed 0.0.0`,
      ),
      output,
    );
    assert.equal(status, 2, output);
  });
}
