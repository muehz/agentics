import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, renameSync, statSync, symlinkSync } from "node:fs";
import { join, relative } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  canSymlink,
  createSandbox,
  tinyCheckout,
} from "../../testing/fixture.ts";
import { resolveCli, runCli } from "../../testing/run-cli.ts";
import { requireAgenticsCheckout } from "../../testing/agentics.ts";
import { bundledFixtureRoot } from "../../cycle/bundled-fixtures.ts";
import { bankArtifactDeclarations } from "../../evidence/schema.ts";
import { bankRules } from "../../rules/banks.ts";
import { fakeIo } from "../testing/fake-io.ts";
import { run } from "./check.ts";

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
type FailureLine = { rule: string; path: string; message: string };

function checkOutput(output: string): {
  failures: FailureLine[];
  error?: string;
} {
  const failures: FailureLine[] = [];
  let closed = false;
  let auditError: string | undefined;
  assert.notEqual(output, "", "missing closing line");
  assert.ok(output.endsWith("\n"), "output must end with newline");
  for (const raw of output.trimEnd().split("\n")) {
    assert.equal(closed, false, "line after closing line");
    const value: unknown = JSON.parse(raw);
    assert.ok(
      value !== null && typeof value === "object" && !Array.isArray(value),
    );
    const row = value as Record<string, unknown>;
    const keys = Object.keys(row).sort();
    if (Object.hasOwn(row, "error")) {
      assert.deepEqual(keys, ["error"]);
      assert.equal(typeof row.error, "string");
      auditError = row.error as string;
      closed = true;
    } else if (Object.hasOwn(row, "done")) {
      assert.deepEqual(keys, ["done", "failures"]);
      assert.equal(row.done, true);
      assert.equal(row.failures, failures.length, "failure count mismatch");
      closed = true;
    } else {
      assert.deepEqual(keys, ["message", "path", "rule"]);
      assert.ok(typeof row.rule === "string" && row.rule.length > 0);
      assert.equal(typeof row.path, "string");
      assert.equal(typeof row.message, "string");
      failures.push(row as FailureLine);
    }
  }
  assert.ok(closed, "missing closing line");
  return auditError === undefined
    ? { failures }
    : { failures, error: auditError };
}

function checkout() {
  const sandbox = createSandbox();
  tinyCheckout(sandbox, { repoRoot });
  return sandbox;
}

test("negative: closing line completes a valid JSON audit and text mode is silent", async () => {
  const sandbox = checkout();
  try {
    const text = fakeIo({ cwd: sandbox.root, env: {} });
    assert.equal(await run([], text), 0);
    assert.equal(text.stdoutText, "");
    assert.equal(text.stderrText, "");
    const json = fakeIo({ cwd: sandbox.root, env: {} });
    assert.equal(await run(["--json"], json), 0);
    assert.deepEqual(checkOutput(json.stdoutText), { failures: [] });
    assert.equal(json.stdoutText, '{"done":true,"failures":0}\n');
    assert.equal(json.stderrText, "");
  } finally {
    sandbox.dispose();
  }
});

test("reports bank failures as exact text and ordered JSON failure fields", async () => {
  const sandbox = checkout();
  try {
    const bank = sandbox.read(".github/evals/skills/alpha.md").toString();
    sandbox.write(
      ".github/evals/skills/alpha.md",
      bank.replace(/## edge\n[\s\S]*?(?=## routing_boundary)/, ""),
    );
    const message = "missing required heading '## edge'";
    const text = fakeIo({ cwd: sandbox.root, env: {} });
    assert.equal(await run([], text), 1);
    assert.equal(
      text.stdoutText,
      `[eval-bank-heading] .github/evals/skills/alpha.md: ${message}\n`,
    );
    assert.equal(text.stderrText, "");
    const json = fakeIo({ cwd: sandbox.root, env: {} });
    assert.equal(await run(["--json"], json), 1);
    assert.equal(
      json.stdoutText,
      `{"rule":"eval-bank-heading","path":".github/evals/skills/alpha.md","message":"${message}"}\n{"done":true,"failures":1}\n`,
    );
    assert.deepEqual(checkOutput(json.stdoutText).failures, [
      {
        rule: "eval-bank-heading",
        path: ".github/evals/skills/alpha.md",
        message,
      },
    ]);
    const lines = json.stdoutText.trimEnd().split("\n");
    assert.throws(() => checkOutput(`${lines[0]}\n`), /missing closing line/);
    assert.throws(
      () => checkOutput(`${json.stdoutText}{}\n`),
      /line after closing line/,
    );
    assert.throws(
      () => checkOutput(`${lines[0]}\n{"done":true,"failures":9}\n`),
      /failure count mismatch/,
    );
  } finally {
    sandbox.dispose();
  }
});

test("negative: audit error exit is two and partial rule failures are discarded", async () => {
  const sandbox = createSandbox();
  try {
    const missing = join(sandbox.root, "absent");
    const json = fakeIo({ cwd: sandbox.root, env: {} });
    assert.equal(
      await run(["--repo", missing, "--json"], json),
      2,
      "exit code must be 2",
    );
    const parsed = checkOutput(json.stdoutText);
    assert.deepEqual(parsed.failures, []);
    assert.match(parsed.error!, /^skills: reading skills: /);
    assert.equal(json.stderrText, "");
    assert.equal(json.stdoutText.trimEnd().split("\n").length, 1);
    const text = fakeIo({ cwd: sandbox.root, env: {} });
    assert.equal(await run(["--repo", missing], text), 2);
    assert.equal(text.stdoutText, "");
    assert.equal(text.stderrText, `evals check: ${parsed.error}\n`);
  } finally {
    sandbox.dispose();
  }
});

test("negative: JSON failure messages retain Go HTML escaping", async () => {
  const sandbox = checkout();
  try {
    const record = sandbox.read(".github/evals/skills.yaml").toString();
    sandbox.write(
      ".github/evals/skills.yaml",
      record.replace("gpt-test", '"<unsafe>"'),
    );
    const io = fakeIo({ cwd: sandbox.root, env: {} });
    assert.equal(await run(["--json"], io), 1);
    assert.ok(io.stdoutText.includes("\\u003cunsafe\\u003e"), "unescaped <");
    assert.ok(!io.stdoutText.includes("<"), "unescaped <");
    const result = checkOutput(io.stdoutText);
    assert.equal(result.failures.length, 1);
    assert.ok(result.failures[0]!.message.includes("<unsafe>"));
  } finally {
    sandbox.dispose();
  }
});

test("explicit repo remains relative to process cwd while fallback uses io.cwd", async () => {
  const sandbox = checkout();
  try {
    sandbox.write("nested/placeholder", "");
    const fallback = fakeIo({ cwd: join(sandbox.root, "nested"), env: {} });
    assert.equal(await run([], fallback), 0);
    const explicit = fakeIo({ cwd: tmpdir(), env: {} });
    assert.equal(
      await run(
        ["--repo", relative(process.cwd(), sandbox.root), "--json"],
        explicit,
      ),
      0,
    );
    assert.equal(explicit.stdoutText, '{"done":true,"failures":0}\n');
  } finally {
    sandbox.dispose();
  }
});

test("audit argument errors use the selected output mode", async () => {
  const sandbox = createSandbox();
  try {
    for (const [argv, cause] of [
      [["--json", "extra"], "unexpected arguments"],
      [["--json"], "no checkout found; pass --repo"],
    ] as const) {
      const io = fakeIo({ cwd: sandbox.root, env: {} });
      assert.equal(await run([...argv], io), 2);
      assert.equal(io.stdoutText, `${JSON.stringify({ error: cause })}\n`);
      assert.equal(io.stderrText, "");
      assert.equal(checkOutput(io.stdoutText).error, cause);
    }
    const text = fakeIo({ cwd: sandbox.root, env: {} });
    assert.equal(await run(["extra"], text), 2);
    assert.equal(text.stdoutText, "");
    assert.equal(text.stderrText, "evals check: unexpected arguments\n");
  } finally {
    sandbox.dispose();
  }
});

test("flag errors have only stderr and help matches the Go golden", async () => {
  const io = fakeIo({ cwd: tmpdir(), env: {} });
  assert.equal(await run(["--json", "--bogus"], io), 2);
  assert.equal(io.stdoutText, "");
  const golden = readFileSync(
    new URL("../../flags/fixtures/check-help.txt", import.meta.url),
    "utf8",
  );
  assert.equal(
    io.stderrText,
    `flag provided but not defined: -bogus\n${golden}`,
  );
  const help = fakeIo({ cwd: tmpdir(), env: {} });
  assert.equal(await run(["--help"], help), 0);
  assert.equal(help.stdoutText, golden);
  assert.equal(help.stderrText, "");
});

test("check failure encoding retains empty path and message keys in order", () => {
  const rulesUrl = new URL("../../rules/run.ts", import.meta.url).href;
  const checkUrl = new URL("./check.ts", import.meta.url).href;
  const stubUrl =
    "data:text/javascript," +
    encodeURIComponent(
      'export function runRules() { return { failures: [{ rule: "r", path: "", message: "" }], error: null }; }',
    );
  const script = `
    import { registerHooks } from 'node:module';
    const hooks = registerHooks({
      resolve(specifier, context, nextResolve) {
        const resolved = nextResolve(specifier, context);
        return resolved.url === ${JSON.stringify(rulesUrl)}
          ? { url: ${JSON.stringify(stubUrl)}, shortCircuit: true }
          : resolved;
      },
    });
    try {
      const { run } = await import(${JSON.stringify(checkUrl)});
      process.exitCode = await run(['--repo', '.', '--json'], {
        stdout: process.stdout, stderr: process.stderr, cwd: process.cwd(),
        env: {}, signal: new AbortController().signal,
      });
    } finally {
      hooks.deregister();
    }
  `;
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    { cwd: repoRoot, encoding: "utf8", timeout: 10000 },
  );
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(result.signal, null);
  assert.equal(result.stderr, "");
  assert.equal(
    result.stdout,
    '{"rule":"r","path":"","message":""}\n{"done":true,"failures":1}\n',
  );
});

test(
  "the actual TypeScript check CLI passes the current checkout",
  { timeout: 60000 },
  async () => {
    const agentics = requireAgenticsCheckout();
    const result = await runCli(
      resolveCli(),
      ["check", "--repo", agentics, "--json"],
      { cwd: agentics, timeoutMs: 50000 },
    );
    assert.equal(result.timedOut, false);
    assert.equal(result.signal, null);
    assert.equal(
      result.exitCode,
      0,
      result.stdout.toString() + result.stderr.toString(),
    );
    assert.equal(result.stderr.toString(), "");
    assert.equal(result.stdout.toString(), '{"done":true,"failures":0}\n');
  },
);

test(
  "the actual check CLI includes record and bank rule failures",
  { timeout: 60000 },
  async () => {
    const sandbox = createSandbox();
    try {
      sandbox.write("skills/tdd/SKILL.md", "---\nname: tdd\n---\n");
      const result = await runCli(
        resolveCli(),
        ["check", "--repo", sandbox.root, "--json"],
        { cwd: sandbox.root, timeoutMs: 50000 },
      );
      assert.equal(result.timedOut, false);
      assert.equal(result.signal, null);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stderr.toString(), "");
      const parsed = checkOutput(result.stdout.toString());
      assert.equal(parsed.error, undefined);
      assert.deepEqual(
        parsed.failures.map((failure) => failure.rule),
        ["eval-record-valid", "eval-bank-readme", "eval-bank-present"],
      );
      assert.ok(
        result.stdout.toString().endsWith('{"done":true,"failures":3}\n'),
      );
      const text = await runCli(
        resolveCli(),
        ["check", "--repo", sandbox.root],
        { cwd: sandbox.root, timeoutMs: 50000 },
      );
      assert.equal(text.timedOut, false);
      assert.equal(text.exitCode, 1);
      assert.equal(text.stderr.toString(), "");
      for (const rule of ["eval-record-valid", "eval-bank-present"])
        assert.ok(text.stdout.toString().includes(`[${rule}]`));
    } finally {
      sandbox.dispose();
    }
  },
);

for (const [rel, readPath] of [
  [".github/evals/skills/alpha.md", ".github/evals/skills/alpha.md"],
  [".github/evals/skills", ".github/evals/skills/alpha.md"],
] as const) {
  test(
    `required link ${rel} closes the real CLI with an error for not-run and passing`,
    { skip: !canSymlink(), timeout: 60000 },
    async (t) => {
      const sandbox = checkout();
      const outside = createSandbox();
      try {
        const source = join(sandbox.root, rel);
        const target = join(outside.root, "target");
        renameSync(source, target);
        const directory = rel !== ".github/evals/skills/alpha.md";
        try {
          symlinkSync(target, source, directory ? "dir" : "file");
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (
            process.platform === "win32" &&
            (code === "EPERM" || code === "ENOTSUP")
          ) {
            t.skip(`Windows symlink capability unavailable: ${code}`);
            return;
          }
          throw error;
        }
        const message = `skills: reading ${readPath}: ${rel}: symlinks are not supported`;
        assert.throws(() => bankRules(sandbox.root), { message });
        const result = await runCli(
          resolveCli(),
          ["check", "--repo", sandbox.root, "--json"],
          { cwd: sandbox.root, timeoutMs: 50000 },
        );
        assert.equal(result.timedOut, false);
        assert.equal(result.signal, null);
        assert.equal(result.exitCode, 2);
        assert.equal(result.stderr.toString(), "");
        assert.equal(
          result.stdout.toString(),
          `${JSON.stringify({ error: message })}\n`,
        );
        assert.deepEqual(checkOutput(result.stdout.toString()), {
          failures: [],
          error: message,
        });
        // A passing claim reaches the digest precheck before the bank rules.
        const record = ".github/evals/skills.yaml";
        const passing = sandbox
          .read(record)
          .toString()
          .replace(
            "last-evaluated: never\n    eval-status: not-run",
            `last-evaluated: 2026-01-01\n    eval-status: passing\n    eval-digest: ${"a".repeat(64)}\n    grading-method: separate-provider-v1`,
          );
        sandbox.write(record, passing);
        const precheck = await runCli(
          resolveCli(),
          ["check", "--repo", sandbox.root, "--json"],
          { cwd: sandbox.root, timeoutMs: 50000 },
        );
        assert.equal(precheck.exitCode, 2, precheck.stderr.toString());
        assert.deepEqual(checkOutput(precheck.stdout.toString()), {
          failures: [],
          error: `${rel}: symlinks are not supported`,
        });
        assert.deepEqual(sandbox.read(record), Buffer.from(passing));
      } finally {
        sandbox.dispose();
        outside.dispose();
      }
    },
  );
}

// oracle: TestForgeBankDeclaresHappySnapshotArtifacts
test("the forge bank declares the happy snapshot artifacts, and their fixtures are small regular files", () => {
  const bank = readFileSync(
    join(requireAgenticsCheckout(), ".github", "evals", "skills", "forge.md"),
  );
  assert.deepEqual(bankArtifactDeclarations(bank, "happy"), [
    {
      turn: 1,
      source: "skills/issue-intake/SKILL.md",
      path: "outputs/control/skills/issue-intake/SKILL.md",
      assertion_id: "F6-H03",
    },
    {
      turn: 1,
      source: "skills/issue-intake/references/intake.md",
      path: "outputs/control/skills/issue-intake/references/intake.md",
      assertion_id: "F6-H03",
    },
  ]);
  for (const scenario of ["edge", "routing_boundary", "adversarial"])
    assert.equal(bankArtifactDeclarations(bank, scenario), null, scenario);
  const fixtures = join(bundledFixtureRoot, "forge");
  for (const rel of [
    "skills/issue-intake/SKILL.md",
    "skills/issue-intake/references/intake.md",
  ]) {
    const info = statSync(join(fixtures, ...rel.split("/")));
    assert.ok(info.isFile() && info.size <= 1 << 20, rel);
  }
  assert.ok(
    readFileSync(
      join(fixtures, "skills", "issue-intake", "references", "intake.md"),
      "utf8",
    ).includes(
      "Ask which issue or PR the user means.\nCheck target identity and permission before action.\n",
    ),
  );
});
