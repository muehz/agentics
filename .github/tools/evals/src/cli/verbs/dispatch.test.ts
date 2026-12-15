import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  canSymlink,
  createSandbox,
  type Sandbox,
} from "../../compare/fixture.ts";
import {
  fixtureDate,
  providerFixture,
} from "../../compare/provider/fixture.ts";
import { shimServices } from "../../compare/provider/shim-services.ts";
import { readShimRecords } from "../../compare/shims/records.ts";
import { ownerUnavailable } from "../../compare/testing/owner.ts";
import { canonicalTmpdir } from "../../compare/testing/tmp.ts";
import { defaultScenarios } from "../../cycle/config.ts";
import { Status } from "../../dispatch/dispatch.ts";
import { fakeIo, type FakeIo } from "../testing/fake-io.ts";
import { dispatchExitCode, run } from "./dispatch.ts";
import {
  assertStageStreams,
  attemptCalls,
  shimCalls,
  slow,
  withShims,
} from "./testing/cycle.ts";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const windows = process.platform === "win32";
/** Credential stand-ins are assembled at run time; none is a usable value. */
const tokenName = ["COPILOT", "GITHUB", "TOKEN"].join("_");
const fixtureToken = ["synthetic", "placeholder", "copilot"].join("-");
const required =
  "evals dispatch: --repo is required; run also requires --out; positional arguments are not accepted\n";
const help = `Usage of evals dispatch:
  -copilot-grader value
    \tCopilot grader model (default: AGENTICS_EVAL_COPILOT_GRADER, else --model)
  -copilot-grader-effort value
    \tgrader effort for copilot
  -copilot-grader-provider value
    \tgrader CLI for copilot (claude|codex|copilot|agy)
  -model string
    \tCopilot model (default: EVAL_MODEL, then settings.copilot-model in .github/evals/skills.yaml)
  -out string
    \tnew evidence directory (run only)
  -repo string
    \tcandidate repository root
  -skills string
    \texplicit comma or space separated skill names
`;

const temps: string[] = [];
const sandboxes: Sandbox[] = [];
after(() => {
  for (const sandbox of sandboxes) sandbox.dispose();
  for (const dir of temps)
    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
});

/** A fresh directory outside every fixture checkout. */
function tempDir(): string {
  const dir = mkdtempSync(join(canonicalTmpdir(), "agentics-dispatch-verb-"));
  temps.push(dir);
  return dir;
}

let fixture: Sandbox | undefined;
/** The committed provider fixture: skills alpha, beta, handoff and forge. */
function R(): string {
  if (!fixture) {
    fixture = createSandbox();
    sandboxes.push(fixture);
    providerFixture({ sandbox: fixture, repoRoot });
  }
  return fixture.root;
}

/** A committed checkout holding `skills/a/SKILL.md` and the given files. */
function checkout(files: Record<string, string> = {}, commit = true): Sandbox {
  const box = createSandbox();
  sandboxes.push(box);
  box.write("skills/a/SKILL.md", "---\nname: a\ndescription: A.\n---\n");
  for (const [rel, data] of Object.entries(files)) box.write(rel, data);
  if (commit) {
    box.initGit();
    box.commitAll("fixture", fixtureDate);
  }
  return box;
}

/** An environment whose PATH reaches no executable at all. */
function noPathEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { PATH: tempDir(), ...extra };
}

function io(cwd: string, env: NodeJS.ProcessEnv = {}): FakeIo {
  return fakeIo({ cwd, env });
}

function runJson(out: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(out, "run.json"), "utf8")) as Record<
    string,
    unknown
  >;
}

// oracle: TestDispatchSelectionValidatesBeforeCap
test("select prints the capped selection as one JSON line", async () => {
  const got = io(tempDir());
  const code = await run(
    ["select", "--repo", R(), "--skills", "alpha,beta,handoff,forge"],
    got,
  );
  assert.equal(got.stderrText, "");
  assert.equal(code, 0);
  assert.equal(
    got.stdoutText,
    '{"selected":["alpha","beta","handoff"],"omitted":["forge"]}\n',
  );
});

test("select reads the skills from EVAL_SKILLS in the caller's environment", async () => {
  const got = io(tempDir(), { EVAL_SKILLS: "alpha" });
  const code = await run(["select", "--repo", R(), "--model", "m"], got);
  assert.equal(got.stderrText, "");
  assert.equal(code, 0);
  assert.equal(got.stdoutText, '{"selected":["alpha"],"omitted":[]}\n');
});

// oracle: TestDispatchModelPrecedence (refusal names the record)
test("select without any model source refuses with the model text", async () => {
  const box = checkout({}, false);
  const got = io(tempDir());
  const code = await run(["select", "--repo", box.root, "--skills", "a"], got);
  assert.equal(code, 2);
  assert.ok(
    got.stderrText.startsWith(
      "evals dispatch: no Copilot model: pass --model, set EVAL_MODEL, or record settings.copilot-model in .github/evals/skills.yaml (.github/evals/skills.yaml: open ",
    ),
    got.stderrText,
  );
  assert.equal(got.stdoutText, "");
});

// oracle: TestDispatchSelectionValidatesBeforeCap (model outside the identifier pattern)
test("negative: a model outside the identifier pattern is refused", async () => {
  const got = io(tempDir());
  const code = await run(
    ["select", "--repo", R(), "--skills", "alpha", "--model", "bad model"],
    got,
  );
  assert.equal(got.stderrText, "evals dispatch: invalid model identifier\n");
  assert.equal(code, 2);
  assert.equal(got.stdoutText, "");
});

test("negative: an unknown skill is refused", async () => {
  const got = io(tempDir());
  const code = await run(["select", "--repo", R(), "--skills", "nope"], got);
  assert.equal(got.stderrText, "evals dispatch: unknown skill: nope\n");
  assert.equal(code, 2);
});

test("negative: no skill named is refused", async () => {
  const got = io(tempDir());
  const code = await run(["select", "--repo", R(), "--model", "m"], got);
  assert.equal(
    got.stderrText,
    "evals dispatch: skills must be explicit directory names separated by spaces or commas\n",
  );
  assert.equal(code, 2);
});

// oracle: TestDispatchSelectionValidatesBeforeCap (no subcommand and an unknown one)
test("negative: dispatch needs select or run first", async () => {
  for (const argv of [[], ["bogus", "--repo", R()], ["bogus", "-h"]]) {
    const got = io(tempDir());
    assert.equal(await run(argv, got), 2, argv.join(" "));
    assert.equal(
      got.stderrText,
      "evals dispatch: dispatch requires select or run\n",
    );
    assert.equal(got.stdoutText, "");
  }
});

// oracle: TestDispatchSelectionValidatesBeforeCap (run without --out)
test("negative: --repo, run's --out, and no positional argument are required", async () => {
  for (const argv of [
    ["select"],
    ["select", "--repo", R(), "x"],
    ["run", "--repo", R(), "--skills", "alpha"],
  ]) {
    const got = io(tempDir());
    assert.equal(await run(argv, got), 2, argv.join(" "));
    assert.equal(got.stderrText, required, argv.join(" "));
    assert.equal(got.stdoutText, "");
  }
});

test("negative: a flag error prints one line and no usage", async () => {
  const got = io(tempDir());
  assert.equal(await run(["select", "--bogus"], got), 2);
  assert.equal(
    got.stderrText,
    "evals dispatch: flag provided but not defined: -bogus\n",
  );
  assert.equal(got.stdoutText, "");
  const missing = io(tempDir());
  assert.equal(await run(["select", "--repo"], missing), 2);
  assert.equal(
    missing.stderrText,
    "evals dispatch: flag needs an argument: -repo\n",
  );
});

test("help prints the flag usage and exits 0", async () => {
  for (const argv of [
    ["-h"],
    ["-help"],
    ["--h"],
    ["--help"],
    ["select", "-h"],
    ["select", "--repo", "x", "--skills", "a", "--help", "--bogus"],
  ]) {
    const got = io(tempDir());
    assert.equal(await run(argv, got), 0, argv.join(" "));
    assert.equal(got.stdoutText, help, argv.join(" "));
    assert.equal(got.stderrText, "");
  }
  const withDefault = io(tempDir(), { EVAL_SKILLS: "b" });
  assert.equal(await run(["run", "-h"], withDefault), 0);
  assert.ok(
    withDefault.stdoutText.endsWith(
      '\texplicit comma or space separated skill names (default "b")\n',
    ),
    withDefault.stdoutText,
  );
});

// oracle: TestDispatchModelPrecedence (flag needs no record)
test("negative: a relative --repo resolves against the caller's directory", async () => {
  const box = checkout();
  const got = io(dirname(box.root));
  const code = await run(
    ["select", "--repo", basename(box.root), "--model", "m", "--skills", "a"],
    got,
  );
  assert.equal(got.stderrText, "");
  assert.equal(code, 0);
  assert.equal(got.stdoutText, '{"selected":["a"],"omitted":[]}\n');
});

test("negative: a missing --repo path is refused with the lstat failure", async () => {
  const cwd = tempDir();
  const got = io(cwd);
  const code = await run(
    ["select", "--repo", "nope/deeper", "--model", "m", "--skills", "a"],
    got,
  );
  assert.equal(code, 2);
  assert.equal(
    got.stderrText,
    windows
      ? `evals dispatch: GetFileAttributesEx ${join(cwd, "nope")}: The system cannot find the file specified.\n`
      : `evals dispatch: lstat ${join(cwd, "nope")}: no such file or directory\n`,
  );
});

test("negative: a directory that is not a git checkout is refused", async () => {
  const box = checkout({}, false);
  const got = io(tempDir());
  const code = await run(
    ["select", "--repo", box.root, "--model", "m", "--skills", "a"],
    got,
  );
  assert.equal(
    got.stderrText,
    "evals dispatch: list candidate files: exit status 128\n",
  );
  assert.equal(code, 2);
});

const bananaRecord =
  "model-ladders-reviewed: 2026-01-01\n\nsettings:\n  copilot-model: gpt-test\n  copilot-version: banana\n\nskills:\n  a:\n    last-evaluated: never\n    eval-status: not-run\n";

// oracle: TestDispatchCopilotVersionRefusesUnparsableRecord
test("negative: only run reads the Copilot version pin", async () => {
  const box = checkout({ ".github/evals/skills.yaml": bananaRecord });
  const selected = io(tempDir());
  assert.equal(
    await run(
      ["select", "--repo", box.root, "--model", "m", "--skills", "a"],
      selected,
    ),
    0,
    selected.stderrText,
  );
  const out = join(tempDir(), "out");
  const ran = io(tempDir(), noPathEnv());
  const code = await run(
    ["run", "--repo", box.root, "--model", "m", "--skills", "a", "--out", out],
    ran,
  );
  assert.equal(
    ran.stderrText,
    'evals dispatch: .github/evals/skills.yaml: settings.copilot-version must be a dotted numeric version, got "banana"\n',
  );
  assert.equal(code, 2);
  assert.equal(existsSync(out), false);
});

// oracle: TestDispatchCycleEvidenceAndContinuation (reused evidence directory)
test("negative: run refuses an existing --out and prints no evidence line", async () => {
  const out = join(tempDir(), "out");
  mkdirSync(out);
  writeFileSync(join(out, "keep.txt"), "kept\n");
  const got = io(tempDir(), noPathEnv());
  const code = await run(
    ["run", "--repo", R(), "--skills", "alpha", "--out", out],
    got,
  );
  assert.equal(
    got.stderrText,
    `evals dispatch: mkdir ${out}: ${windows ? "Cannot create a file when that file already exists." : "file exists"}\n`,
  );
  assert.equal(got.stdoutText, "");
  assert.equal(code, 3);
  assert.deepEqual(readdirSync(out), ["keep.txt"]);
  assert.equal(readFileSync(join(out, "keep.txt"), "utf8"), "kept\n");
});

// oracle: TestDispatchCredentialsBlockedBeforeProvider
// oracle: TestDispatchModelPrecedence (record)
// oracle: TestDispatchCopilotVersionPrecedence (record)
test("run without a token records credentials-blocked and prints the evidence line", async () => {
  const out = join(tempDir(), "out");
  const got = io(tempDir(), noPathEnv());
  const code = await run(
    ["run", "--repo", R(), "--skills", "alpha", "--out", out],
    got,
  );
  assert.equal(got.stderrText, "");
  assert.equal(code, 3);
  assert.equal(got.stdoutText, `dispatch evidence: ${out}\n`);
  const record = runJson(out);
  assert.deepEqual(record.results, {
    alpha: { exit: 3, outcome: "credentials-blocked" },
  });
  assert.equal(record.model, "gpt-test");
  assert.equal(record.copilot_version, "1.0.0");
  assert.equal(record.provider_timeout, "15m0s");
  assert.equal(record.cycle_timeout_seconds, 3660);
});

// oracle: TestDispatchModelPrecedence (flag wins, environment over record)
test("negative: run takes EVAL_MODEL from the caller's environment, under --model", async () => {
  const fromEnv = join(tempDir(), "out");
  const got = io(tempDir(), noPathEnv({ EVAL_MODEL: "envm" }));
  assert.equal(
    await run(
      ["run", "--repo", R(), "--skills", "alpha", "--out", fromEnv],
      got,
    ),
    3,
    got.stderrText,
  );
  assert.equal(runJson(fromEnv).model, "envm");
  const fromFlag = join(tempDir(), "out");
  const flagged = io(tempDir(), noPathEnv({ EVAL_MODEL: "envm" }));
  assert.equal(
    await run(
      [
        "run",
        "--repo",
        R(),
        "--skills",
        "alpha",
        "--model",
        "m",
        "--out",
        fromFlag,
      ],
      flagged,
    ),
    3,
    flagged.stderrText,
  );
  assert.equal(runJson(fromFlag).model, "m");
});

// oracle: TestDispatchResolvesRelativeOutAgainstRepo
test("negative: a relative --out lands under the resolved repository root", async () => {
  const box = checkout();
  const got = io(tempDir(), noPathEnv());
  const code = await run(
    [
      "run",
      "--repo",
      box.root,
      "--model",
      "m",
      "--skills",
      "a",
      "--out",
      "evals/runs/d",
    ],
    got,
  );
  const out = join(realpathSync.native(box.root), "evals", "runs", "d");
  assert.equal(got.stderrText, "");
  assert.equal(code, 3);
  assert.equal(got.stdoutText, `dispatch evidence: ${out}\n`);
  assert.ok(existsSync(join(out, "run.json")));
  const escape = io(tempDir(), noPathEnv());
  assert.equal(
    await run(
      [
        "run",
        "--repo",
        box.root,
        "--model",
        "m",
        "--skills",
        "a",
        "--out",
        "../escape",
      ],
      escape,
    ),
    2,
  );
  assert.ok(
    escape.stderrText.startsWith(
      'evals dispatch: --out "../escape" resolves outside the repository root ',
    ),
    escape.stderrText,
  );
});

test(
  "negative: a symlinked --repo is resolved to the real checkout",
  {
    skip:
      !canSymlink() &&
      "creating symlinks needs developer mode or elevation on Windows",
  },
  async () => {
    const box = checkout();
    const link = join(tempDir(), "link");
    symlinkSync(box.root, link, "dir");
    const got = io(tempDir(), noPathEnv());
    const code = await run(
      [
        "run",
        "--repo",
        link,
        "--model",
        "m",
        "--skills",
        "a",
        "--out",
        "evals/runs/d",
      ],
      got,
    );
    assert.equal(got.stderrText, "");
    assert.equal(code, 3);
    assert.equal(
      got.stdoutText,
      `dispatch evidence: ${join(realpathSync.native(box.root), "evals", "runs", "d")}\n`,
    );
  },
);

test(
  "negative: a --repo typed in another letter case comes back in the on-disk case",
  { skip: !windows && "letter case is significant on this file system" },
  async () => {
    const box = checkout();
    const typed = join(dirname(box.root), basename(box.root).toUpperCase());
    const got = io(tempDir(), noPathEnv());
    const code = await run(
      [
        "run",
        "--repo",
        typed,
        "--model",
        "m",
        "--skills",
        "a",
        "--out",
        "evals/runs/d",
      ],
      got,
    );
    assert.equal(got.stderrText, "");
    assert.equal(code, 3);
    assert.equal(
      got.stdoutText,
      `dispatch evidence: ${join(realpathSync.native(box.root), "evals", "runs", "d")}\n`,
    );
  },
);

// oracle: TestDispatchCopilotVersionPrecedence (environment wins)
test(
  "run refuses a Copilot CLI that does not match the pin",
  { skip: ownerUnavailable, timeout: 600_000 },
  async () => {
    const root = R();
    const service = await shimServices({
      lanes: ["copilot"],
      env: {
        [tokenName]: fixtureToken,
        AGENTICS_EVAL_SHIM_COPILOT_VERSION: "GitHub Copilot CLI 9.9.9",
      },
    })({
      sandbox: fixture!,
      repoRoot,
    });
    const recordDir = service.env!.AGENTICS_EVAL_SHIM_DIR!;
    const out = join(tempDir(), "out");
    // The probe launches in the process directory and the shim hashes every
    // file below it, so the probe runs from an empty one.
    const previous = process.cwd();
    const failures: unknown[] = [];
    try {
      const got = io(tempDir(), {
        ...service.env,
        EVAL_COPILOT_VERSION: "2.0.0",
      });
      process.chdir(tempDir());
      let code: number;
      try {
        code = await run(
          ["run", "--repo", root, "--skills", "alpha", "--out", out],
          got,
        );
      } finally {
        process.chdir(previous);
      }
      assert.equal(got.stderrText, "");
      assert.equal(code, 3);
      assert.equal(got.stdoutText, `dispatch evidence: ${out}\n`);
      const record = runJson(out);
      assert.equal(record.copilot_version, "2.0.0");
      assert.equal(record.copilot_version_observed, "GitHub Copilot CLI 9.9.9");
      assert.deepEqual(record.results, {
        alpha: { exit: 3, outcome: "preflight-blocked" },
      });
      const calls = readShimRecords(recordDir).map(({ value }) => value);
      assert.equal(calls.length, 1, JSON.stringify(calls));
      assert.equal(calls[0]!.lane, "copilot");
      assert.deepEqual(calls[0]!.role === "shim" ? calls[0]!.argv : null, [
        "--version",
      ]);
    } catch (cause) {
      failures.push(cause);
    }
    try {
      const observed = await service.observeSurvivors!(
        service.observationDeadlineMs!,
      );
      assert.deepEqual(observed.survivors, []);
      assert.deepEqual(observed.problems, []);
      assert.deepEqual(observed.observationErrors, []);
    } catch (cause) {
      failures.push(cause);
    }
    try {
      await service.finish();
    } catch (cause) {
      failures.push(cause);
    }
    if (failures.length) throw failures[0];
  },
);

// oracle: TestDispatchCycleEvidenceAndContinuation
// oracle: TestDispatchPreflightAndDeadline (preflight-blocked keeps the cycle stderr)
// oracle: TestDispatchCopilotVersionPrecedence (no record runs unpinned)
test(
  "run hands each skill to the presented cycle with its own files",
  { timeout: 600_000 },
  async () => {
    const box = checkout();
    const out = join(tempDir(), "out");
    const got = io(tempDir(), noPathEnv({ [tokenName]: fixtureToken }));
    const code = await run(
      [
        "run",
        "--repo",
        box.root,
        "--model",
        "m",
        "--skills",
        "a",
        "--out",
        out,
      ],
      got,
    );
    assert.equal(got.stderrText, "");
    assert.equal(code, 1);
    assert.equal(got.stdoutText, `dispatch evidence: ${out}\n`);
    const record = runJson(out);
    assert.deepEqual(record.results, {
      a: { exit: 3, outcome: "preflight-blocked" },
    });
    assert.equal(record.copilot_version, "unknown");
    assert.equal(record.copilot_version_observed, "unavailable");
    assert.equal(readFileSync(join(out, "a.stdout"), "utf8"), "");
    assert.equal(
      readFileSync(join(out, "a.stderr"), "utf8"),
      "evals cycle: scenario bank failed structural conformance: eval-bank-present: missing pinned scenario bank for skill 'a'\n",
    );
  },
);

test(
  "dispatch runs a version probe and both grading stages through the default cycle",
  slow,
  async () => {
    const root = R();
    const work = tempDir();
    const out = join(tempDir(), "out");
    const model = "dispatch-model";
    const records = await withShims(
      {
        lanes: ["copilot"],
        env: {
          [tokenName]: fixtureToken,
          EVAL_COPILOT_VERSION: "2.0.0",
          AGENTICS_EVAL_SHIM_COPILOT_VERSION: "GitHub Copilot CLI 2.0.0",
        },
      },
      fixture!,
      async (service) => {
        const got = io(work, service.env!);
        const previous = process.cwd();
        try {
          // The version probe runs in the process directory, which its shim records.
          process.chdir(work);
          const code = await run(
            [
              "run",
              "--repo",
              root,
              "--skills",
              "handoff",
              "--model",
              model,
              "--out",
              out,
            ],
            got,
          );
          const cycleStderr = join(out, "handoff.stderr");
          assert.equal(
            code,
            0,
            got.stderrText +
              (existsSync(cycleStderr)
                ? readFileSync(cycleStderr, "utf8")
                : ""),
          );
        } finally {
          process.chdir(previous);
        }
        assert.equal(got.stderrText, "");
        assert.equal(got.stdoutText, `dispatch evidence: ${out}\n`);
        const record = runJson(out);
        assert.deepEqual(record.results, {
          handoff: { exit: 0, outcome: "passing" },
        });
        assert.equal(
          record.copilot_version_observed,
          "GitHub Copilot CLI 2.0.0",
        );
      },
    );
    const calls = shimCalls(records).sort((a, b) => a.callIndex - b.callIndex);
    const [version, ...stages] = calls;
    assert.equal(version?.lane, "copilot");
    assert.deepEqual(version?.argv, ["--version"]);
    const asset = "skills/handoff/SKILL.md";
    assert.deepEqual(
      attemptCalls(stages, true, { expectedChunks: { edge: 2 } })
        .map(({ subject, grader }) => {
          for (const call of [subject, grader!]) {
            assert.equal(call.lane, "copilot");
            assert.equal(call.asset, asset);
            assert.equal(call.configuration, "with_skill");
            assert.ok(call.argv.includes("--model"));
            assert.equal(call.argv[call.argv.indexOf("--model") + 1], model);
          }
          return subject.scenario;
        })
        .sort(),
      [...defaultScenarios].sort(),
    );
    for (const scenario of defaultScenarios) {
      const results = join(out, "handoff", scenario);
      if (scenario === "edge") {
        for (const chunk of ["chunk-01", "chunk-02"])
          assertStageStreams(join(results, "chunks", chunk), "copilot");
      } else {
        assertStageStreams(results, "copilot");
      }
      const card = JSON.parse(
        readFileSync(join(results, "copilot.scorecard.json"), "utf8"),
      );
      assert.equal(card.grading.method, "separate-provider-v1");
    }
  },
);

// oracle: TestDispatchDomainExitMapping
test("dispatchExitCode maps each status to its exit value", () => {
  assert.equal(dispatchExitCode(Status.Complete), 0);
  assert.equal(dispatchExitCode(Status.PreflightRejected), 3);
  assert.equal(dispatchExitCode(Status.TimedOut), 124);
  assert.equal(dispatchExitCode(Status.Incomplete), 1);
  assert.equal(dispatchExitCode("unknown" as Status), 1);
});

test("dispatch accepts --copilot-grader and AGENTICS_EVAL_COPILOT_GRADER and records grader_model", async () => {
  // Invalid grader identifier is refused before execution.
  const bad = io(tempDir());
  assert.equal(
    await run(
      [
        "select",
        "--repo",
        R(),
        "--skills",
        "alpha",
        "--model",
        "gpt-5.4-mini",
        "--copilot-grader",
        "bad grader",
      ],
      bad,
    ),
    2,
  );
  assert.equal(
    bad.stderrText,
    "evals dispatch: invalid grader model identifier\n",
  );

  // Flag wins over AGENTICS_EVAL_COPILOT_GRADER and records grader_model in run.json & summary.md.
  const box = checkout();
  const outFlag = join(tempDir(), "out-flag");
  const gotFlag = io(
    tempDir(),
    noPathEnv({
      [tokenName]: fixtureToken,
      AGENTICS_EVAL_COPILOT_GRADER: "env-grader",
    }),
  );
  assert.equal(
    await run(
      [
        "run",
        "--repo",
        box.root,
        "--model",
        "gpt-5.4-mini",
        "--copilot-grader",
        "gpt-5.4",
        "--skills",
        "a",
        "--out",
        outFlag,
      ],
      gotFlag,
    ),
    1,
  );
  assert.equal(runJson(outFlag).grader_model, "gpt-5.4");
  assert.match(
    readFileSync(join(outFlag, "summary.md"), "utf8"),
    /Grader model: `gpt-5\.4`/,
  );

  // Env var is used when --copilot-grader is omitted.
  const outEnv = join(tempDir(), "out-env");
  const gotEnv = io(
    tempDir(),
    noPathEnv({
      [tokenName]: fixtureToken,
      AGENTICS_EVAL_COPILOT_GRADER: "gpt-5.4",
    }),
  );
  assert.equal(
    await run(
      [
        "run",
        "--repo",
        box.root,
        "--model",
        "gpt-5.4-mini",
        "--skills",
        "a",
        "--out",
        outEnv,
      ],
      gotEnv,
    ),
    1,
  );
  assert.equal(runJson(outEnv).grader_model, "gpt-5.4");
});

test("cross-provider dispatch records the requested judge on preflight failure", async () => {
  const box = checkout(),
    out = join(tempDir(), "output");
  const got = io(tempDir(), noPathEnv({ [tokenName]: fixtureToken }));
  assert.equal(
    await run(
      [
        "run",
        "--repo",
        box.root,
        "--model",
        "future",
        "--copilot-grader-provider",
        "codex",
        "--copilot-grader",
        "next",
        "--copilot-grader-effort",
        "high",
        "--skills",
        "a",
        "--out",
        out,
      ],
      got,
    ),
    1,
    got.stderrText,
  );
  assert.equal(runJson(out).grader_provider, "codex");
  assert.equal(runJson(out).grader_effort, "high");
  assert.match(readFileSync(join(out, "summary.md"), "utf8"), /codex.*next/);
});
