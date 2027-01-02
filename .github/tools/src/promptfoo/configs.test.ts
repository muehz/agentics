import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parse } from "yaml";
import * as helpers from "./helpers.ts";

const REPO = path.resolve(import.meta.dirname, "../../../..");
const PROMPTFOO_DIR = path.join(REPO, ".github/evals/promptfoo");
const FIXTURES_DIR = path.join(REPO, ".github/evals/fixtures");
const PROMPTFOO_BIN = path.join(
  REPO,
  "node_modules/promptfoo/dist/src/entrypoint.js",
);

const suiteFiles = fs
  .readdirSync(PROMPTFOO_DIR)
  .filter((name) => name.endsWith(".yaml") && name !== "providers.yaml")
  .sort();

const testFiles = fs
  .readdirSync(path.join(PROMPTFOO_DIR, "tests"))
  .filter((name) => name.endsWith(".yaml"))
  .sort();

test("every Promptfoo suite config validates cleanly offline", () => {
  assert.ok(suiteFiles.length >= 1, "expected at least one suite YAML");
  for (const name of suiteFiles) {
    const configPath = path.join(PROMPTFOO_DIR, name);
    const out = execFileSync(
      process.execPath,
      [PROMPTFOO_BIN, "validate", "config", "-c", configPath],
      {
        cwd: REPO,
        env: { ...process.env, PROMPTFOO_DISABLE_TELEMETRY: "1" },
        encoding: "utf8",
        timeout: 30_000,
      },
    );
    assert.match(out, /Configuration is valid\./, `${name}: ${out}`);
  }
});

test("every fixture and helper reference in Promptfoo test files resolves", () => {
  assert.ok(testFiles.length >= 1, "expected at least one test YAML");
  const exportedNames = new Set(Object.keys(helpers));
  for (const name of testFiles) {
    const full = path.join(PROMPTFOO_DIR, "tests", name);
    const items = parse(fs.readFileSync(full, "utf8")) as Array<{
      description?: string;
      vars?: Record<string, unknown>;
      assert?: Array<{ type?: string; value?: unknown }>;
    }>;
    assert.ok(Array.isArray(items) && items.length > 0, `${name} is empty`);
    for (const item of items) {
      const fixture = item.vars?.["fixture"];
      assert.equal(
        typeof fixture,
        "string",
        `${name}/${item.description}: missing string vars.fixture`,
      );
      if (!String(fixture).startsWith("tdd/")) {
        const manifest = path.join(
          FIXTURES_DIR,
          String(fixture),
          "workspace.json",
        );
        assert.equal(
          fs.existsSync(manifest),
          true,
          `${name}/${item.description}: missing ${manifest}`,
        );
      }
      for (const assertion of item.assert ?? []) {
        if (
          assertion.type === "javascript" &&
          typeof assertion.value === "string" &&
          assertion.value.includes("helpers.ts:")
        ) {
          const fn = assertion.value.split("helpers.ts:")[1] ?? "";
          assert.ok(
            exportedNames.has(fn),
            `${name}/${item.description}: helpers.ts does not export ${fn}`,
          );
        }
      }
    }
  }
});

test("promptfoo executes helpers.ts extensions and assertions at runtime offline", (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "agentics-pf-rt-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const outDir = path.join(scratch, "out");
  fs.mkdirSync(outDir, { recursive: true });
  const mockProvider = path.join(scratch, "mock-provider.mjs");
  fs.writeFileSync(
    mockProvider,
    `export default class MockProvider {
  constructor(opts) { this.config = opts?.config || {}; }
  id() { return "mock-agent"; }
  async callApi(prompt) { return { output: prompt }; }
}\n`,
  );
  const helpersPath = path.join(import.meta.dirname, "helpers.ts");
  const configPath = path.join(scratch, "config.yaml");
  fs.writeFileSync(
    configPath,
    `evaluateOptions: { maxConcurrency: 1 }
extensions:
  - file://${helpersPath}:beforeAll
  - file://${helpersPath}:afterAll
prompts:
  - { id: plain, label: plain, raw: "{{task}}" }
providers:
  - id: file://${mockProvider}
    label: baseline
    prompts: [plain]
    config: { working_dir: "{{working_dir}}", copy_working_dir: copy }
tests:
  - description: review/parallel-import
    vars: { fixture: review/parallel-import, task: "review" }
    assert:
      - type: javascript
        value: file://${helpersPath}:assertRepoUnchanged
`,
  );
  const resultsPath = path.join(outDir, "results.json");
  execFileSync(
    process.execPath,
    [PROMPTFOO_BIN, "eval", "-c", configPath, "--no-cache", "-o", resultsPath],
    {
      cwd: REPO,
      env: {
        ...process.env,
        PROMPTFOO_CONFIG_DIR: outDir,
        PROMPTFOO_DISABLE_TELEMETRY: "1",
      },
      encoding: "utf8",
      timeout: 30_000,
    },
  );
  const parsed = JSON.parse(fs.readFileSync(resultsPath, "utf8")) as {
    results: { results: Array<{ success: boolean }> };
  };
  assert.equal(parsed.results.results.length, 1);
  assert.equal(parsed.results.results[0]?.success, true);
});
