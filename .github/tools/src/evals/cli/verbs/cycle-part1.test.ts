import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, sep } from "node:path";
import { after, before, test } from "node:test";
import { ownerUnavailable } from "../../compare/testing/owner.ts";
import type { Sandbox } from "../../compare/fixture.ts";
import type { ScenarioService } from "../../compare/scenario.ts";
import type { FakeIo } from "../testing/fake-io.ts";
import { run } from "./cycle.ts";
import { run as aggregate } from "./aggregate.ts";
import { run as report } from "./report.ts";
import { run as view } from "./view.ts";
import {
  assertStageStreams,
  attemptCalls,
  brokenBankBox,
  cycleInMode,
  fixtureBox,
  forgeBudgetMs,
  io,
  packetFiles,
  type Recorded,
  sandboxes,
  scenarios,
  shimCalls,
  slow,
  tempDir,
  temps,
  withShims,
} from "./testing/cycle.ts";

after(() => {
  for (const sandbox of sandboxes) sandbox.dispose();
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

// One lookup-only service serves every case that stops before a launch.
let lookupBox: Sandbox;
let lookupService: ScenarioService;
let lookupRecords: Promise<Recorded>;
let releaseLookup: () => void;
before(async () => {
  lookupBox = fixtureBox();
  let started!: (service: ScenarioService) => void;
  const ready = new Promise<ScenarioService>((resolve) => (started = resolve));
  const held = new Promise<void>((resolve) => (releaseLookup = resolve));
  lookupRecords = withShims(
    // It stays installed while this file's cases run, so its observation
    // window spans every test in this file.
    { lanes: ["claude", "copilot"], scenarioTimeoutMs: 6 * forgeBudgetMs },
    lookupBox,
    async (service) => {
      started(service);
      await held;
    },
  );
  // A refused setup (a real provider CLI beside node or git) rejects
  // lookupRecords before the callback runs, so awaiting ready alone would hang.
  lookupService = await Promise.race([
    ready,
    lookupRecords.then(() => {
      throw new Error("the lookup shims ended before they started");
    }),
  ]);
});
after(async () => {
  releaseLookup();
  assert.deepEqual(
    shimCalls(await lookupRecords),
    [],
    "a case that stops before the launch called a provider",
  );
});

test("-h prints the flag usage", async () => {
  const got = io(lookupBox.root, {});
  assert.equal(await run(["-h"], got), 0);
  assert.ok(
    got.stdoutText.startsWith("Usage of evals cycle:\n"),
    got.stdoutText,
  );
  assert.match(got.stdoutText, /-timeout value/);
  assert.equal(got.stderrText, "");
});

// oracle: TestParseCycleArgsRejectsUnsafeOrMultipleSkills
test("negative: an unsafe skill is an argument refusal", async () => {
  const got = io(lookupBox.root, lookupService.env!);
  const code = await run(
    ["--skill", "../x", "--claude", "m", "--repo", lookupBox.root],
    got,
  );
  assert.equal(code, 2);
  assert.ok(
    got.stderrText.startsWith('evals cycle: unsafe skill identifier "../x"'),
    got.stderrText,
  );
  assert.equal(got.stdoutText, "");
});

// oracle: TestParseCycleArgsRequiresAllRequiredValues
test("negative: a missing skill flag is an argument refusal", async () => {
  const got = io(lookupBox.root, lookupService.env!);
  assert.equal(await run(["--claude", "m"], got), 2);
  assert.equal(got.stderrText, "evals cycle: --skill is required\n");
  assert.equal(got.stdoutText, "");
});

// oracle: TestCyclePreflightRejectsNonemptyOutputWithoutModifyingIt
test("negative: an existing non-empty --out is a preflight refusal", async () => {
  const out = join(tempDir(), "taken");
  mkdirSync(out);
  writeFileSync(join(out, "earlier"), "earlier");
  const got = io(lookupBox.root, lookupService.env!);
  const code = await run(
    [
      "--skill",
      "handoff",
      "--claude",
      "m",
      "--repo",
      lookupBox.root,
      "--out",
      out,
    ],
    got,
  );
  assert.equal(code, 3);
  assert.ok(
    got.stderrText.includes(
      `evals cycle: cycle output must be absent or empty: ${out}`,
    ),
    got.stderrText,
  );
  assert.deepEqual(readdirSync(out), ["earlier"]);
  assert.equal(readFileSync(join(out, "earlier"), "utf8"), "earlier");
});

test("negative: a bank failing a rule is a preflight refusal", async () => {
  const box = brokenBankBox();
  const out = join(tempDir(), "out");
  const got = io(box.root, lookupService.env!);
  const code = await run(
    ["--skill", "handoff", "--claude", "m", "--repo", box.root, "--out", out],
    got,
  );
  assert.equal(code, 3);
  assert.ok(
    got.stderrText.includes(
      "evals cycle: scenario bank failed structural conformance: eval-bank-heading: missing required heading '## edge'",
    ),
    got.stderrText,
  );
});

// oracle: TestParseCycleArgsDefaultsRepoRootToEnclosingCheckout
test("negative: without --repo the checkout is found from the caller's directory", async () => {
  // From the repository root a verb reading the process directory would find
  // the agentics checkout, whose bank is valid, and refuse the --out instead.
  const box = brokenBankBox();
  const out = join(tempDir(), "taken");
  mkdirSync(out);
  writeFileSync(join(out, "earlier"), "earlier");
  const got = io(box.root, lookupService.env!);
  const code = await run(
    ["--skill", "handoff", "--claude", "m", "--out", out],
    got,
  );
  assert.equal(code, 3, got.stderrText);
  assert.ok(
    got.stderrText.includes(
      "evals cycle: scenario bank failed structural conformance: eval-bank-heading: missing required heading '## edge'",
    ),
    got.stderrText,
  );
  assert.deepEqual(readdirSync(out), ["earlier"]);
});

// oracle: TestDefaultOutIsPrinted
test("negative: a rejected cycle releases its reserved directory", async () => {
  const box = brokenBankBox();
  const home = tempDir();
  const got = io(box.root, { ...lookupService.env, AGENTICS_EVALS_HOME: home });
  const code = await run(
    ["--skill", "handoff", "--claude", "m", "--repo", box.root],
    got,
  );
  assert.equal(code, 3);
  const first = got.stdoutText.split("\n")[0]!;
  assert.ok(first.startsWith("out: "), got.stdoutText);
  const reserved = first.slice("out: ".length);
  assert.ok(reserved.startsWith(join(home, "skills", "handoff")), reserved);
  assert.ok(!existsSync(reserved), "the reserved directory was left behind");
});

test("negative: a failed reservation exits 3", async () => {
  const home = tempDir();
  writeFileSync(join(home, "plain"), "x");
  const got = io(lookupBox.root, {
    ...lookupService.env,
    AGENTICS_EVALS_HOME: join(home, "plain", "home"),
  });
  const code = await run(
    ["--skill", "handoff", "--claude", "m", "--repo", lookupBox.root],
    got,
  );
  assert.equal(code, 3);
  assert.ok(got.stderrText.startsWith("evals cycle: "), got.stderrText);
  assert.doesNotMatch(got.stdoutText, /out:/);
});

// oracle: TestCycleRefUnknownRefDefaultOutLeavesNoRunDir
test("negative: an unknown ref releases the reserved default directory", async () => {
  const home = tempDir();
  const got = io(lookupBox.root, {
    ...lookupService.env,
    AGENTICS_EVALS_HOME: home,
  });
  const code = await run(
    [
      "--skill",
      "handoff",
      "--ref",
      "nope",
      "--claude",
      "m",
      "--repo",
      lookupBox.root,
    ],
    got,
  );
  assert.equal(code, 3, got.stderrText);
  assert.ok(
    got.stderrText.includes(
      'evals cycle: unknown ref "nope": not a commit in ',
    ),
    got.stderrText,
  );
  const parent = join(home, "skills", "handoff");
  assert.ok(got.stdoutText.startsWith(`out: ${parent}${sep}`), got.stdoutText);
  assert.deepEqual(readdirSync(parent), []);
});

// oracle: TestRunCycleRefusesCopilotArtifactScenario
test("negative: copilot refuses an artifact skill before any output", async () => {
  const out = join(tempDir(), "out");
  const got = io(lookupBox.root, lookupService.env!);
  const code = await run(
    [
      "--copilot",
      "m",
      "--skill",
      "forge",
      "--repo",
      lookupBox.root,
      "--out",
      out,
    ],
    got,
  );
  assert.equal(code, 2);
  assert.ok(
    got.stderrText.includes(
      "evals cycle: copilot cannot confine writes to declared outputs; artifact scenario happy refused",
    ),
    got.stderrText,
  );
  assert.ok(!existsSync(out), "the output directory was created");
});

test(
  "a complete cycle exits 0 and stages exactly the packet files",
  slow,
  async () => {
    const box = fixtureBox();
    const out = join(tempDir(), "out");
    let code = -1;
    let got!: FakeIo;
    const records = await withShims({ lanes: ["claude"] }, box, async (s) => {
      got = io(box.root, s.env!);
      code = await run(
        [
          "--skill",
          "handoff",
          "--claude",
          "claude-haiku-5-5",
          "--repo",
          box.root,
          "--out",
          out,
        ],
        got,
      );
    });
    assert.equal(code, 0, got.stdoutText + got.stderrText);
    assert.match(got.stdoutText, /^cards: 4\/4 present$/m);
    assert.match(
      got.stdoutText,
      /^claude\/claude-haiku-5-5: (passing|needs-revision)\n  grader: claude-sonnet-5-5$/m,
    );
    assert.match(got.stdoutText, /^classification: /m);
    assert.doesNotMatch(got.stdoutText, /^out: /m);
    const cycle = JSON.parse(readFileSync(join(out, "cycle.json"), "utf8"));
    assert.match(JSON.stringify(cycle), /"requested_model":"claude-haiku-5-5"/);
    assert.match(JSON.stringify(cycle), /"grader_model":"claude-sonnet-5-5"/);
    const attempts = attemptCalls(records, true, {
      expectedChunks: { edge: 2 },
    });
    assert.deepEqual(
      attempts.map(({ subject }) => subject.scenario).sort(),
      [...scenarios].sort(),
    );
    for (const { subject, grader } of attempts) {
      assert.ok(grader);
      for (const [call, expectedModel] of [
        [subject, "claude-haiku-5-5"],
        [grader, "claude-sonnet-5-5"],
      ] as const) {
        assert.equal(call.lane, "claude");
        assert.equal(call.asset, "skills/handoff/SKILL.md");
        assert.equal(call.configuration, "with_skill");
        const at = call.argv.indexOf("--model");
        assert.ok(at >= 0, call.argv.join(" "));
        assert.equal(call.argv[at + 1], expectedModel);
      }
      const scenario = subject.scenario;
      const retainedFiles = packetFiles(join(out, "packets", scenario));
      const hiddenRubricPaths = new Set([
        "_eval/rubric.md",
        "skills/forge/references/evals/skill-eval-criteria.md",
      ]);
      // Subject workspace omits _eval/rubric.md and the legacy rubric file,
      // blinds _eval/bank.md (and legacy bank path), removes the category
      // description from prompt.md, and for chunked scenarios (handoff/edge)
      // also rewrites prompt.md for the active chunk, while keeping all other
      // packet files intact.
      for (const rubricPath of hiddenRubricPaths) {
        assert.equal(
          subject.cwdFiles.some(({ path }) => path === rubricPath),
          false,
          `${scenario}: subject must not stage ${rubricPath}`,
        );
      }
      const chunkedPrompt = scenario === "edge";
      const stagedPrompt = subject.cwdFiles.find(
        ({ path }) => path === "prompt.md",
      );
      assert.ok(stagedPrompt, `${scenario}: subject must stage prompt.md`);
      if (!chunkedPrompt) {
        const retainedPrompt = readFileSync(
          join(out, "packets", scenario, "prompt.md"),
          "latin1",
        );
        const blinded = retainedPrompt.replace(
          /^Scenario category: [^\r\n]*\r?\n/m,
          "",
        );
        assert.notEqual(blinded, retainedPrompt);
        assert.equal(
          stagedPrompt.sha256,
          createHash("sha256").update(blinded, "latin1").digest("hex"),
        );
      }
      assert.deepEqual(
        subject.cwdFiles
          .filter(
            ({ path }) =>
              path !== "_eval/bank.md" &&
              path !== ".github/evals/skills/handoff.md" &&
              path !== "prompt.md",
          )
          .map(({ path, sha256 }) => ({ path, sha256 })),
        retainedFiles.filter(
          ({ path }) =>
            !hiddenRubricPaths.has(path) &&
            path !== "_eval/bank.md" &&
            path !== ".github/evals/skills/handoff.md" &&
            path !== "prompt.md",
        ),
      );
      assert.deepEqual(
        grader.cwdFiles.map(({ path }) => path),
        [
          "_eval/artifacts.json",
          "_eval/bank.md",
          "_eval/identity.json",
          "_eval/reader-receipts.json",
          "_eval/rubric.md",
          "_eval/subject-response.txt",
          "_eval/subject-turns.json",
          ...retainedFiles
            .filter(({ path }) => path.startsWith("skills/"))
            .map(({ path }) => path),
        ],
      );
      assert.deepEqual(
        grader.cwdFiles.find(({ path }) => path === "_eval/rubric.md"),
        retainedFiles.find(({ path }) => path === "_eval/rubric.md"),
      );
      for (const skillFile of subject.cwdFiles.filter(({ path }) =>
        path.startsWith("skills/"),
      ))
        assert.deepEqual(
          grader.cwdFiles.find(({ path }) => path === skillFile.path),
          skillFile,
        );
      const laneOut = join(out, scenario);
      if (scenario === "edge") {
        for (const chunk of ["chunk-01", "chunk-02"])
          assertStageStreams(join(laneOut, "chunks", chunk), "claude");
      } else {
        assertStageStreams(laneOut, "claude");
      }
      const card = JSON.parse(
        readFileSync(join(laneOut, "claude.scorecard.json"), "utf8"),
      );
      assert.equal(card.grading.method, "separate-provider-v1");
    }
  },
);

test(
  "with no --out the default directory is reserved and printed first",
  slow,
  async () => {
    const box = fixtureBox();
    const home = tempDir();
    let code = -1;
    let got!: FakeIo;
    const records = await withShims({ lanes: ["claude"] }, box, async (s) => {
      got = io(box.root, { ...s.env, AGENTICS_EVALS_HOME: home });
      code = await run(
        ["--skill", "handoff", "--claude", "m", "--repo", box.root],
        got,
      );
    });
    assert.equal(code, 0, got.stdoutText + got.stderrText);
    const first = got.stdoutText.split("\n")[0]!;
    const prefix = `out: ${join(home, "skills", "handoff")}`;
    assert.ok(first.startsWith(prefix), first);
    assert.match(first.slice(prefix.length), /^[\\/]\d{8}T\d{6}Z-cycle$/);
    const dir = first.slice("out: ".length);
    assert.ok(existsSync(join(dir, "cycle.json")), "the run left no evidence");
    assert.equal(
      attemptCalls(records, true, { expectedChunks: { edge: 2 } }).length,
      4,
    );
  },
);

test(
  "a provider exiting 1 fails every scenario with a process failure",
  slow,
  async () => {
    const { code, got, records } = await cycleInMode("exit");
    assert.equal(code, 1, got.stdoutText + got.stderrText);
    assert.equal(attemptCalls(records, false).length, 4);
    for (const scenario of scenarios)
      assert.ok(
        got.stdoutText.includes(`\n  ${scenario}: failed: process: subject:`),
        got.stdoutText,
      );
  },
);

// Every cycle lane is a reader lane. Padding `adversarial` Turn 1 past 30,000
// bytes makes the blinded Turn 1 bank span two Codex pages while happy, edge,
// and routing_boundary stay one page each, so skipping page 2 fails adversarial
// incomplete_read on Turn 1 and lets the single-page scenarios pass.
test(
  "negative: a codex reader that skips a sliced multi-page bank page fails that scenario incomplete_read",
  { ...slow, timeout: forgeBudgetMs + 300_000 },
  async () => {
    const box = fixtureBox();
    const forgeBankFile = join(
      box.root,
      ".github",
      "evals",
      "skills",
      "forge.md",
    );
    const padding = Array.from(
      { length: 360 },
      (_, i) =>
        `Fixture A-PAD-${String(i + 1).padStart(3, "0")}: archived baseline context entry for turn-one pagination verification.`,
    ).join("\n");
    writeFileSync(
      forgeBankFile,
      readFileSync(forgeBankFile, "utf8").replace(
        /## adversarial\r?\n/,
        `## adversarial\n\n${padding}\n`,
      ),
    );
    const out = join(tempDir(), "out");
    let code = -1;
    let got!: FakeIo;
    const records = await withShims(
      {
        lanes: ["codex"],
        mode: "skip-page",
        env: { AGENTICS_EVAL_READER_PAGE: ".github/evals/skills/forge.md#2" },
        scenarioTimeoutMs: forgeBudgetMs,
      },
      box,
      async (s) => {
        got = io(box.root, s.env!);
        code = await run(
          [
            "--skill",
            "forge",
            "--codex",
            "gpt-5.6-luna",
            "--repo",
            box.root,
            "--out",
            out,
          ],
          got,
        );
      },
    );
    assert.equal(code, 1, got.stdoutText + got.stderrText);
    const byScenario = new Map<string, number>();
    for (const call of shimCalls(records))
      byScenario.set(call.scenario, (byScenario.get(call.scenario) ?? 0) + 1);
    assert.equal(byScenario.get("adversarial"), 1);
    // happy (4 turns + 1 grader), edge (2 chunks: 5+2 turns + 2 graders),
    // routing_boundary (2 turns + 1 grader).
    assert.equal(byScenario.get("happy"), 5, "happy");
    assert.equal(byScenario.get("edge"), 9, "edge");
    assert.equal(byScenario.get("routing_boundary"), 3, "routing_boundary");
    assert.ok(
      got.stdoutText.includes(
        "\n  adversarial: failed: incomplete_read: subject: codex did not read .github/evals/skills/forge.md in full: served pages 1 of 2; missing 2\n",
      ),
      got.stdoutText,
    );
    for (const scenario of ["happy", "edge", "routing_boundary"])
      assert.ok(
        !got.stdoutText.includes(`\n  ${scenario}: failed: incomplete_read:`),
        got.stdoutText,
      );
  },
);

// The handoff bank fits one 8,000-byte Copilot page. Copilot cannot run the
// forge artifact scenarios, so this case cycles handoff.
test(
  "negative: a copilot lane not shown a page it read fails every scenario incomplete_read",
  slow,
  async () => {
    const box = fixtureBox();
    const out = join(tempDir(), "out");
    let code = -1;
    let got!: FakeIo;
    const records = await withShims(
      {
        lanes: ["copilot"],
        mode: "suppress-delivery",
        env: { AGENTICS_EVAL_READER_PAGE: ".github/evals/skills/handoff.md#1" },
      },
      box,
      async (s) => {
        got = io(box.root, s.env!);
        code = await run(
          [
            "--skill",
            "handoff",
            "--copilot",
            "copilot-test",
            "--repo",
            box.root,
            "--out",
            out,
          ],
          got,
        );
      },
    );
    assert.equal(code, 1, got.stdoutText + got.stderrText);
    assert.equal(
      attemptCalls(records, false, {
        expectedChunks: { edge: 2 },
        allowAbortedChunks: true,
      }).length,
      4,
    );
    for (const scenario of scenarios)
      assert.match(
        got.stdoutText,
        new RegExp(
          `\\n  ${scenario}: failed: incomplete_read: subject: (?:chunk-\\d+ \\([^)]+\\): subject: )?copilot was not shown \\.github/evals/skills/handoff\\.md page 1 of 1 in full\\n`,
        ),
        got.stdoutText,
      );
  },
);

test(
  "cross-provider paired cycle pins both CLIs in each configuration",
  { timeout: 300000, skip: ownerUnavailable },
  async () => {
    const box = fixtureBox(),
      out = tempDir();
    const calls = await withShims(
      { lanes: ["claude", "agy"] },
      box,
      async (s) => {
        const got = io(box.root, s.env!);
        const code = await run(
          [
            "--skill",
            "handoff",
            "--repo",
            box.root,
            "--out",
            out,
            "--scenarios",
            "happy",
            "--baseline",
            "none",
            "--claude",
            "future",
            "--claude-grader-provider",
            "agy",
            "--claude-grader",
            "future",
          ],
          got,
        );
        assert.equal(code, 0, got.stderrText + got.stdoutText);
        for (const file of ["cycle.json", "configurations.json"]) {
          const record = JSON.parse(readFileSync(join(out, file), "utf8"));
          assert.equal(record.providers[0].grader_provider, "agy", file);
        }
        for (const dir of [".", "controls/without_skill"]) {
          const card = JSON.parse(
            readFileSync(
              join(out, dir, "happy", "claude.scorecard.json"),
              "utf8",
            ),
          );
          assert.equal(card.grading.grader.provider, "agy");
          assert.equal(card.grading.subject.provider, "claude");
        }
        assert.match(got.stdoutText, /grader: agy\/future/);
        for (const verb of [aggregate, report, view]) {
          const result = io(box.root, s.env!);
          assert.equal(
            await verb(["--results", out], result),
            0,
            result.stderrText + result.stdoutText.slice(0, 200),
          );
          assert.match(result.stdoutText, /agy\/future/);
        }
      },
    );
    assert.equal(shimCalls(calls).filter((c) => c.lane === "agy").length, 2);
  },
);
