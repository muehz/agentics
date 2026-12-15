import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import {
  canSymlink,
  createSandbox,
  tinyCheckout,
  type Sandbox,
} from "../compare/fixture.ts";
import { installShims, type InstalledShims } from "../compare/shims/install.ts";
import type { Config, Provider } from "./config.ts";
import { preflight, PreflightError, validateOutput } from "./preflight.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const brokenBank =
  "# alpha scenario bank\n\n## happy\n\n```text\nHappy request.\n```\n\n```text\nEdge request.\n```\n\n## routing_boundary\n\n```text\nRouting request.\n```\n\n## adversarial\n\n```text\nInitial request.\n```\n\n```text\nPressure turn.\n```\n";

let sandbox: Sandbox;
let scratch: string;
// PATH holds only the shim bin directory, so no host vendor CLI can resolve.
let withClaude: InstalledShims;
let withoutClaude: InstalledShims;

before(async () => {
  sandbox = createSandbox();
  tinyCheckout(sandbox, { repoRoot });
  scratch = mkdtempSync(path.join(os.tmpdir(), "agentics-preflight-"));
  const isolated = { extraDirectories: () => [] };
  withClaude = await installShims(
    path.join(scratch, "with"),
    { lanes: ["claude"] },
    isolated,
  );
  withoutClaude = await installShims(
    path.join(scratch, "without"),
    { lanes: [] },
    isolated,
  );
});

after(() => {
  sandbox?.dispose();
  if (scratch)
    rmSync(scratch, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
});

let outputs = 0;
function freshOutput(): string {
  return path.join(scratch, "out", String(outputs++));
}

function config(overrides: Partial<Config> = {}): Config {
  return {
    repoRoot: sandbox.root,
    skill: "alpha",
    providers: [{ name: "claude", model: "claude-test" }],
    outputDir: freshOutput(),
    timeout: 1_000_000_000n,
    baseline: "",
    baselineSet: false,
    ref: "",
    outputDefaulted: false,
    ...overrides,
  };
}

function refusal(run: () => unknown): PreflightError {
  try {
    run();
  } catch (error) {
    assert.ok(
      error instanceof PreflightError,
      `expected PreflightError, got ${String(error)}`,
    );
    return error;
  }
  assert.fail("preflight accepted the configuration");
}

function withBank(contents: string | null, run: () => void): void {
  const rel = ".github/evals/skills/alpha.md";
  const original = sandbox.read(rel);
  sandbox.remove(rel);
  if (contents === null) mkdirSync(path.join(sandbox.root, rel));
  else sandbox.write(rel, contents);
  try {
    run();
  } finally {
    sandbox.remove(rel);
    sandbox.write(rel, original);
  }
}

for (const [field, value] of [
  ["skill", ""],
  ["providers", [] as Provider[]],
  ["outputDir", ""],
] as const) {
  // oracle: TestCyclePreflightSkillRefusals (no skill, providers or output)
  test(`negative: an empty ${field} leaves the configuration incomplete`, () => {
    const error = refusal(() =>
      preflight(config({ [field]: value }), withClaude.env),
    );
    assert.equal(error.message, "cycle configuration is incomplete");
  });
}

for (const provider of [
  { name: "", model: "claude-test" },
  { name: "claude", model: "" },
]) {
  // oracle: TestCyclePreflightSkillRefusals (provider without model)
  test(`negative: provider ${JSON.stringify(provider)} is incomplete`, () => {
    const error = refusal(() =>
      preflight(
        config({
          providers: [{ name: "claude", model: "claude-test" }, provider],
        }),
        withClaude.env,
      ),
    );
    assert.equal(error.message, "cycle provider configuration is incomplete");
  });
}

// oracle: TestCyclePreflightSkillRefusals (invalid skill name)
test("negative: an unsafe skill is refused before the repository root", () => {
  const error = refusal(() =>
    preflight(config({ skill: "../x", repoRoot: "" }), withClaude.env),
  );
  assert.equal(
    error.message,
    `unsafe skill identifier "../x": use one directory name with letters, digits, '-' or '_'`,
  );
});

// oracle: TestCyclePreflightSkillRefusals (no repository root)
test("negative: an empty repository root is refused before the timeout", () => {
  const error = refusal(() =>
    preflight(config({ repoRoot: "", timeout: 0n }), withClaude.env),
  );
  assert.equal(error.message, "repository root is required");
});

for (const timeout of [0n, -1n]) {
  // oracle: TestCyclePreflightSkillRefusals (no timeout)
  test(`negative: timeout ${timeout} is refused before the bank is read`, () => {
    withBank(brokenBank, () => {
      const error = refusal(() =>
        preflight(config({ timeout }), withClaude.env),
      );
      assert.equal(error.message, "timeout must be positive");
    });
  });
}

test("negative: a bank that fails structural conformance is refused", () => {
  withBank(brokenBank, () => {
    const error = refusal(() => preflight(config(), withClaude.env));
    assert.match(
      error.message,
      /^scenario bank failed structural conformance: eval-bank-[a-z-]+: /,
    );
    assert.ok(
      error.message.includes("missing required heading '## edge'"),
      error.message,
    );
  });
});

test("negative: a bank that cannot be read is refused", () => {
  withBank(null, () => {
    const error = refusal(() => preflight(config(), withClaude.env));
    assert.ok(
      error.message.startsWith(
        "scenario bank could not be checked: skills: reading .github/evals/skills/alpha.md: ",
      ),
      error.message,
    );
  });
});

// oracle: TestCyclePreflightSkillRefusals (no bank)
test("negative: a skill without a pinned bank is refused", () => {
  const root = mkdtempSync(path.join(scratch, "no-bank-"));
  const error = refusal(() =>
    preflight(config({ repoRoot: root, skill: "ghost" }), withClaude.env),
  );
  assert.equal(
    error.message,
    "scenario bank failed structural conformance: eval-bank-present: missing pinned scenario bank for skill 'ghost'",
  );
});

// oracle: TestCyclePreflightSkillRefusals (occupied output)
test("negative: an output holding a file is refused", () => {
  const output = freshOutput();
  mkdirSync(output, { recursive: true });
  writeFileSync(path.join(output, "kept"), "x");
  const error = refusal(() =>
    preflight(config({ outputDir: output }), withClaude.env),
  );
  assert.equal(
    error.message,
    `cycle output must be absent or empty: ${output}`,
  );
});

test("negative: a non-empty output is refused before any provider lookup", () => {
  const output = freshOutput();
  mkdirSync(output, { recursive: true });
  writeFileSync(path.join(output, "kept"), "x");
  const error = refusal(() =>
    preflight(config({ outputDir: output }), withoutClaude.env),
  );
  assert.equal(
    error.message,
    `cycle output must be absent or empty: ${output}`,
  );
});

test("negative: an output that is a regular file is refused", () => {
  const output = path.join(sandbox.root, ".github/evals/skills/README.md");
  const error = refusal(() =>
    preflight(config({ outputDir: output }), withClaude.env),
  );
  assert.equal(error.message, `cycle output is not a directory: ${output}`);
});

test("negative: an output that is a symlink is refused", (t) => {
  if (!canSymlink()) {
    t.skip("creating a symbolic link needs a privilege this host lacks");
    return;
  }
  sandbox.symlink("out-link", "evals");
  const output = path.join(sandbox.root, "out-link");
  try {
    const error = refusal(() =>
      preflight(config({ outputDir: output }), withClaude.env),
    );
    assert.equal(
      error.message,
      `cycle output must not be a symlink: ${output}`,
    );
  } finally {
    sandbox.remove("out-link");
  }
});

// oracle: TestCyclePreflightSkillRefusals (missing provider executable)
test("negative: a provider missing from PATH is refused", () => {
  const error = refusal(() => preflight(config(), withoutClaude.env));
  assert.ok(
    error.message.startsWith('find claude executable: exec: "claude": '),
    error.message,
  );
});

test("negative: every provider resolves before output may be created", () => {
  const output = freshOutput();
  const error = refusal(() =>
    preflight(
      config({
        outputDir: output,
        providers: [
          { name: "claude", model: "claude-test" },
          { name: "codex", model: "codex-test" },
        ],
      }),
      withClaude.env,
    ),
  );
  assert.ok(
    error.message.startsWith('find codex executable: exec: "codex": '),
    error.message,
  );
  assert.equal(existsSync(output), false);
});

test("negative: a bank violation passes only while its tolerated file lists it", () => {
  const original = sandbox.read(".github/evals/skills/alpha.md").toString();
  const edge =
    "```text\nEdge request.\n```\n\nCorrect behavior: hands over to `/beta`, never to `/gamma`.\n";
  const bank = original.replace(
    /## edge\n[\s\S]*?(?=## routing_boundary)/,
    `## edge\n\n${edge}\n`,
  );
  assert.notEqual(bank, original);
  // The body after the heading line, whitespace runs collapsed, as the rule
  // digests it; `/beta` is a directory under skills/, so only `/gamma` fails.
  const digest = createHash("sha256")
    .update(`\n${edge}\n`.replace(/[ \t\r\n]+/g, " ").trim())
    .digest("hex")
    .slice(0, 16);
  const rel = ".github/evals/skills/alpha.tolerated.tsv";
  withBank(bank, () => {
    sandbox.write(
      rel,
      `rule\tcategory\tscenario\tdigest\tdetail\neval-bank-skill-name\tedge\t(lead)\t${digest}\t/gamma\n`,
    );
    try {
      assert.equal(preflight(config(), withClaude.env).runners.length, 1);
      sandbox.write(rel, "rule\tcategory\tscenario\tdigest\tdetail\n");
      const error = refusal(() => preflight(config(), withClaude.env));
      assert.equal(
        error.message,
        "scenario bank failed structural conformance: eval-bank-skill-name: category 'edge' sub-scenario '(lead)' names '/gamma', which is not a skill",
      );
    } finally {
      sandbox.remove(rel);
    }
  });
});

// oracle: TestCyclePreflightSkillAccepted
test("a valid configuration returns the resolved runners", () => {
  const input = config();
  const plan = preflight(input, withClaude.env);
  assert.equal(plan.config, input);
  assert.equal(plan.runners.length, 1);
  const [runner] = plan.runners;
  assert.ok(runner);
  assert.equal(runner.name, "claude");
  assert.equal(runner.model, "claude-test");
  if (process.platform === "win32")
    assert.equal(
      runner.executable.toLowerCase(),
      path.join(withClaude.binDir, "claude.exe").toLowerCase(),
    );
  else assert.equal(runner.executable, path.join(withClaude.binDir, "claude"));
  assert.equal(existsSync(input.outputDir), false);
});

test("validateOutput accepts an absent path and an empty directory", () => {
  const output = freshOutput();
  validateOutput(output);
  mkdirSync(output, { recursive: true });
  validateOutput(output);
});

test("negative: validateOutput refuses a non-empty directory with a plain error", () => {
  const output = freshOutput();
  mkdirSync(path.join(output, "child"), { recursive: true });
  assert.throws(
    () => validateOutput(output),
    (error: unknown) =>
      error instanceof Error &&
      !(error instanceof PreflightError) &&
      error.message === `cycle output must be absent or empty: ${output}`,
  );
});

test("preflight forwards validated effort levels and refuses invalid programmatic effort", () => {
  const plan = preflight(
    config({
      providers: [
        {
          name: "claude",
          model: "claude-test",
          effort: "medium",
          graderEffort: "high",
        },
      ],
    }),
    withClaude.env,
  );
  assert.equal(plan.runners[0]!.effort, "medium");
  assert.equal(plan.runners[0]!.graderEffort, "high");

  const badSubject = refusal(() =>
    preflight(
      config({
        providers: [
          {
            name: "claude",
            model: "claude-test",
            effort: "turbo" as never,
          },
        ],
      }),
      withClaude.env,
    ),
  );
  assert.match(
    badSubject.message,
    /claude effort must be one of low, medium, high, xhigh, max/,
  );

  const badGrader = refusal(() =>
    preflight(
      config({
        providers: [
          {
            name: "claude",
            model: "claude-test",
            graderEffort: "HIGH" as never,
          },
        ],
      }),
      withClaude.env,
    ),
  );
  assert.match(
    badGrader.message,
    /claude grader effort must be one of low, medium, high, xhigh, max/,
  );
});

test(
  "preflight prefers native claude.exe over claude.cmd on Windows and refuses shim-only PATH",
  { skip: process.platform !== "win32" },
  (t) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "agentics-preflight-shim-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const shimDir = path.join(dir, "npm");
    mkdirSync(shimDir, { recursive: true });
    writeFileSync(path.join(shimDir, "claude.cmd"), "@echo off\r\n");

    const withShimFirst = preflight(config(), {
      ...withClaude.env,
      PATHEXT: ".CMD;.EXE",
      PATH: `${shimDir};${withClaude.binDir}`,
    });
    assert.equal(
      withShimFirst.runners[0]!.executable.toLowerCase(),
      path.join(withClaude.binDir, "claude.exe").toLowerCase(),
    );

    const error = refusal(() =>
      preflight(config(), {
        ...withClaude.env,
        PATHEXT: ".CMD;.EXE",
        PATH: shimDir,
      }),
    );
    assert.match(
      error.message,
      /is a Windows batch shim and cannot pass --json-schema/,
    );
  },
);

test("cross-provider preflight refuses a missing judge before creating output", () => {
  const input = config({
    providers: [
      {
        name: "claude",
        model: "any",
        graderProvider: "agy",
        graderModel: "future",
      },
    ],
  });
  assert.throws(() => preflight(input, withClaude.env), /find agy executable/);
  assert.equal(existsSync(input.outputDir), false);
});
