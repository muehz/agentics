import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { isolatedGitEnv } from "../../workspace/git.ts";
import { main } from "../main.ts";
import { registry } from "../registry.ts";
import { fakeIo } from "../testing/fake-io.ts";
import {
  assertWorkspaceRun,
  workspaceBank,
  workspaceHarness,
} from "./testing/workspace.ts";
import {
  run as runWorkspace,
  type WorkspaceDependencies,
} from "./workspace.ts";

type Harness = ReturnType<typeof workspaceHarness>;

async function dispatchWorkspace(
  h: Harness,
  extra: string[] = [],
  staging?: WorkspaceDependencies["staging"],
) {
  const load = registry.workspace;
  assert.ok(load, "workspace must be registered");
  const { run }: { run: typeof runWorkspace } = await load();
  assert.equal(run, runWorkspace);
  const { transport, resolve } = h.deps;
  assert.ok(transport && resolve);
  let calls = 0;
  const exit = await main(["workspace", ...h.argv, ...extra], h.io, {
    ...registry,
    workspace: async () => ({
      run: (argv, io) =>
        run(argv, io, {
          resolve,
          transport: (request) => {
            calls++;
            return transport(request);
          },
          ...(staging && { staging }),
        }),
    }),
  });
  return { exit, calls };
}

function assertSmokeReport(text: string, bankHash: string) {
  for (const part of [
    "Workspace smoke",
    ".github/evals/workspace/git.md",
    bankHash,
    "smoke 2/2",
  ])
    assert.ok(text.includes(part), "missing " + part);
  const decoded = text.replaceAll(/&(?:#34|quot);/g, '"');
  assert.match(
    decoded,
    /"id":\s*"A1"[^{}]*"text":\s*"Draft exists on disk\."[^{}]*"passed":\s*true/,
  );
  assert.match(
    decoded,
    /"id":\s*"B2"[^{}]*"text":\s*"Review exists on disk\."[^{}]*"passed":\s*true/,
  );
  assert.doesNotMatch(text, /Canonical decoy|Wrong task/);
}

for (const canonical of ["conflicting", "absent"]) {
  test(`workspace dispatch runs both cases, supports inspection and refuses stamp when the canonical bank is ${canonical}`, async (t) => {
    const h = workspaceHarness(t);
    if (canonical === "absent")
      unlinkSync(join(h.repo, ".github/evals/skills/git.md"));
    execFileSync("git", ["init", "--quiet", "--initial-branch=main"], {
      cwd: h.repo,
      env: isolatedGitEnv({
        rootDir: h.repo,
        homeDir: h.scratch,
        gitConfigPath: "",
        systemConfigPath: "",
      }),
    });
    const yaml = join(h.repo, ".github/evals/skills.yaml");
    const before = readFileSync(yaml);
    const { exit, calls } = await dispatchWorkspace(h);
    assert.equal(exit, 0, h.io.stderrText + h.io.stdoutText);
    assert.equal(calls, 3);
    assertWorkspaceRun(h);
    const bankHash = hash("sha256", workspaceBank);
    assert.deepEqual(
      JSON.parse(readFileSync(join(h.out, "workspace-smoke.json"), "utf8")),
      {
        version: 1,
        kind: "workspace-smoke",
        skill: "git",
        scenario: "smoke",
        providers: ["codex"],
        bank: ".github/evals/workspace/git.md",
        bank_sha256: bankHash,
        prompt_sha256: hash(
          "sha256",
          readFileSync(join(h.packetDir, "prompt.md")),
        ),
      },
    );
    for (const file of ["cycle.json", "configurations.json"])
      assert.equal(existsSync(join(h.out, file)), false);

    const report = fakeIo(h.io);
    assert.equal(
      await main(["report", "--results", h.out], report),
      0,
      report.stderrText,
    );
    assertSmokeReport(report.stdoutText, bankHash);
    const view = fakeIo(h.io);
    const html = join(h.scratch, "NEW.html");
    assert.equal(
      await main(["view", "--results", h.out, "--out", html], view),
      0,
      view.stderrText,
    );
    assertSmokeReport(readFileSync(html, "utf8"), bankHash);

    const stamp = fakeIo(h.io);
    assert.deepEqual(readFileSync(yaml), before);
    assert.equal(
      await main(
        ["stamp", "--repo", h.repo, "--skill", "git", "--results", h.out],
        stamp,
      ),
      1,
      stamp.stderrText,
    );
    assert.match(stamp.stderrText, /stamp needs a run from evals cycle/);
    assert.deepEqual(readFileSync(yaml), before);
  });
}

test("workspace dispatch refuses mixed unsupported lanes before any transport", async (t) => {
  const h = workspaceHarness(t);
  const result = await dispatchWorkspace(h, ["--copilot", "copilot-test"]);
  assert.deepEqual(result, { exit: 2, calls: 0 });
  assert.match(h.io.stderrText, /copilot/);
  assert.equal(existsSync(h.out), false);
});

test("workspace dispatch refuses a changed bank at the initial freeze before transport", async (t) => {
  const h = workspaceHarness(t);
  const result = await dispatchWorkspace(h, [], {
    fileOverrides: new Map([
      [
        "_eval/bank.md",
        Buffer.from(
          workspaceBank.replace("Create plan.md.", "Create other.md."),
        ),
      ],
    ]),
  });
  assert.deepEqual(result, { exit: 1, calls: 0 });
  assert.match(h.io.stdoutText, /frozen _eval\/bank\.md hash mismatch/);
  assert.equal(existsSync(join(h.laneDir, "codex.scorecard.json")), false);
});
