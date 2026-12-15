import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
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
const pins = { oxlint: "1.98.0", knip: "6.56.0" } as const;
type Tool = keyof typeof pins;
const manifest = JSON.parse(
  readFileSync(resolve(repo, "package.json"), "utf8"),
) as {
  scripts: Record<string, string>;
  devDependencies: Record<string, string>;
};

test("the root npm scripts expose both TypeScript analyzers through check:tools", () => {
  assert.equal(manifest.scripts["check:tools"], `node ${runner}`);
  for (const [tool, version] of Object.entries(pins))
    assert.equal(manifest.devDependencies[tool], version);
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
  for (const config of [".oxlintrc.json", "knip.json"]) {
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
  return f;
}

test("the pinned tools accept CLI, test, workflow and dynamic entry points", (t) => {
  const result = realTools(t).run();
  assert.equal(result.status, 0, result.output);
  for (const [tool, version] of Object.entries(pins))
    assert.ok(result.output.includes(`${tool} ${version}`));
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
