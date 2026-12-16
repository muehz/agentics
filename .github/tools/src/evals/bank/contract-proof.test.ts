import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { requireAgenticsCheckout } from "../testing/agentics.ts";
import {
  copyRepositoryInputs,
  createSandbox,
  type Sandbox,
} from "../testing/fixture.ts";
import { resolveCli, runCli, type RunResult } from "../testing/run-cli.ts";

const bankPath = ".github/evals/skills/forge.md";
const tierMessage =
  'malformed assertion tier tag "[MUST]": expected [must] or [should]';

// Packet construction parses the assertion inventory only for scenarios that
// declare `Artifacts:`, so the scenario must be one that does.
const packetModes = [
  { name: "legacy", args: [] },
  { name: "with_skill", args: ["--configuration", "with_skill"] },
];

async function engine(sandbox: Sandbox, args: string[]): Promise<RunResult> {
  const result = await runCli(resolveCli(), args, {
    cwd: sandbox.root,
    timeoutMs: 50000,
  });
  assert.equal(result.timedOut, false, args.join(" "));
  assert.equal(result.signal, null, args.join(" "));
  return result;
}

async function check(sandbox: Sandbox) {
  const result = await engine(sandbox, [
    "check",
    "--repo",
    sandbox.root,
    "--json",
  ]);
  const rows = result.stdout
    .toString()
    .trimEnd()
    .split("\n")
    .map((line): unknown => JSON.parse(line));
  return { exitCode: result.exitCode, rows };
}

function packet(sandbox: Sandbox, phase: string, args: string[], name: string) {
  return engine(sandbox, [
    "packet",
    "--repo",
    sandbox.root,
    "--skill",
    "forge",
    "--scenario",
    "happy",
    // Beside the copied repository, so output never becomes an engine input
    // and is removed with the sandbox.
    "--out",
    path.join(sandbox.root, "..", `packet-${phase}-${name}`),
    ...args,
  ]);
}

async function assertPasses(sandbox: Sandbox, phase: string) {
  assert.deepEqual(
    await check(sandbox),
    { exitCode: 0, rows: [{ done: true, failures: 0 }] },
    `${phase}: check`,
  );
  for (const mode of packetModes) {
    const result = await packet(sandbox, phase, mode.args, mode.name);
    assert.equal(
      result.exitCode,
      0,
      `${phase}: ${mode.name} packet: ${result.stderr.toString()}`,
    );
  }
}

test(
  "negative: a malformed assertion tier in a bank fails check and packet construction",
  { timeout: 300000 },
  async () => {
    const checkout = requireAgenticsCheckout();
    const checkoutBank = readFileSync(path.join(checkout, bankPath));
    const sandbox = createSandbox();
    try {
      copyRepositoryInputs(sandbox, checkout, [
        "skills/forge",
        bankPath,
        ".github/evals/skills/README.md",
      ]);
      sandbox.write(
        ".claude-plugin/plugin.json",
        '{"skills":["./skills/forge"]}\n',
      );
      sandbox.write(
        ".github/evals/skills.yaml",
        "model-ladders-reviewed: 2026-01-01\n\nsettings:\n  copilot-model: gpt-test\n  copilot-version: 1.0.0\n\nskills:\n  forge:\n    last-evaluated: never\n    eval-status: not-run\n",
      );

      await assertPasses(sandbox, "intact");

      const intact = sandbox.read(bankPath).toString();
      const item = "- **F6-H01:** [must] ";
      assert.equal(
        intact.split(item).length,
        2,
        `expected exactly one ${JSON.stringify(item)} in ${bankPath}`,
      );
      sandbox.write(
        bankPath,
        intact.replace(item, "- **F6-H01:** [MUST] [must] "),
      );

      const broken = await check(sandbox);
      assert.equal(broken.exitCode, 1);
      assert.equal(broken.rows.length, 2, JSON.stringify(broken.rows));
      const failure = broken.rows[0] as { rule: string; message: string };
      assert.equal(failure.rule, "eval-bank-assertion-tier");
      assert.ok(failure.message.includes(tierMessage), failure.message);
      assert.deepEqual(broken.rows[1], { done: true, failures: 1 });
      for (const mode of packetModes) {
        const result = await packet(sandbox, "broken", mode.args, mode.name);
        const stderr = result.stderr.toString();
        assert.equal(result.exitCode, 1, `${mode.name} packet: ${stderr}`);
        assert.ok(stderr.includes(tierMessage), `${mode.name}: ${stderr}`);
      }

      sandbox.write(bankPath, intact);
      await assertPasses(sandbox, "restored");

      assert.deepEqual(
        readFileSync(path.join(checkout, bankPath)),
        checkoutBank,
      );
    } finally {
      sandbox.dispose();
    }
    assert.equal(existsSync(sandbox.root), false, "temporary copy remains");
  },
);
