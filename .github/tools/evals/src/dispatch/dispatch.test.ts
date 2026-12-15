import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createSandbox, type Sandbox } from "../compare/fixture.ts";
import { withWindowsHandle } from "../platform/testing/fs-fixtures.ts";
import type {
  Config as CycleConfig,
  Outcome as CycleOutcome,
  Status as CycleStatus,
} from "../cycle/config.ts";
import {
  execute,
  Status,
  type Config,
  type Dependencies,
  type StreamWriter,
} from "./dispatch.ts";

// Any non-empty value passes the credentials check; no provider ever sees it.
const present = "present";
const token = { COPILOT_GITHUB_TOKEN: present };
const credentials =
  "Credentials blocked: pass an authorized token through COPILOT_GITHUB_TOKEN; in Actions, use github.token with copilot-requests: write.";
const pinText =
  "Copilot version blocked: the pinned version (EVAL_COPILOT_VERSION, else settings.copilot-version in .github/evals/skills.yaml) is ";
const slow = { timeout: 120_000 };

let sandbox: Sandbox;
let head: string;
const scratch: string[] = [];

before(() => {
  sandbox = createSandbox();
  sandbox.write("README.md", "fixture\n");
  sandbox.initGit();
  sandbox.commitAll("init", "2000-01-01T00:00:00Z");
  head = execFileSync("git", ["-C", sandbox.root, "rev-parse", "HEAD"])
    .toString()
    .trim();
});

after(() => {
  sandbox.dispose();
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function scratchDir(): string {
  const base = mkdtempSync(
    join(realpathSync(tmpdir()), "agentics-dispatch-test-"),
  );
  scratch.push(base);
  return base;
}

function cycleOutcome(
  status: CycleStatus,
  classification = "passing",
): CycleOutcome {
  return {
    classification: {
      Status: classification,
      Reason: "",
      RetestRecommended: false,
    },
    status,
    err: null,
    diagnostics: null,
    report: null,
    failures: null,
    record: null,
    comparison: "",
  };
}

function config(overrides: Partial<Config> = {}): Config {
  return {
    mode: "",
    repoRoot: sandbox.root,
    model: "gpt-fixture",
    outputDir: join(scratchDir(), "out"),
    selection: { selected: ["a", "b"], omitted: [] },
    providerTimeout: 900_000_000_000n,
    cycleTimeout: 3_660_000_000_000n,
    versionProbe: async () => "GitHub Copilot CLI 1.0.83",
    copilotVersion: "",
    ...overrides,
  };
}

type Runner = Dependencies["runCycle"];

function deps(
  runCycle: Runner = async () => cycleOutcome("complete"),
  env: Dependencies["env"] = token,
): Dependencies {
  return { runCycle, env };
}

interface Run {
  selected: string[];
  omitted: string[];
  commit: string;
  harness_commit: string;
  requested_revision: string;
  run_id: string;
  run_attempt: string;
  model: string;
  copilot_version: string;
  copilot_version_observed: string;
  provider_timeout: string;
  cycle_timeout_seconds: number;
  results: Record<
    string,
    { exit: number | null; outcome: string; error?: string }
  >;
  error?: string;
}

function readRun(dir: string): Run {
  return JSON.parse(readFileSync(join(dir, "run.json"), "utf8")) as Run;
}

function readSummary(dir: string): string {
  return readFileSync(join(dir, "summary.md"), "utf8");
}

function waitForAbort(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

// oracle: TestCredentialsRefusalPrecedesProbeAndCycle
test(
  "negative: without a token every skill is credentials-blocked and nothing runs",
  slow,
  async () => {
    for (const env of [{}, { COPILOT_GITHUB_TOKEN: "" }]) {
      let probes = 0;
      let runs = 0;
      const cfg = config({
        versionProbe: async () => {
          probes++;
          return "GitHub Copilot CLI 1.0.83";
        },
      });
      const result = await execute(
        new AbortController().signal,
        cfg,
        deps(async () => {
          runs++;
          return cycleOutcome("complete");
        }, env),
      );
      assert.deepEqual(result, {
        status: Status.PreflightRejected,
        error: null,
      });
      assert.equal(probes, 0);
      assert.equal(runs, 0);
      const run = readRun(cfg.outputDir);
      assert.equal(run.error, credentials);
      assert.equal(run.copilot_version_observed, "");
      assert.deepEqual(run.results, {
        a: { exit: 3, outcome: "credentials-blocked" },
        b: { exit: 3, outcome: "credentials-blocked" },
      });
    }
  },
);

test(
  "negative: a differently cased token passes the credentials check on Windows only",
  slow,
  async () => {
    const env = { copilot_github_token: present };
    for (const [platform, blocked] of [
      ["win32", false],
      ["linux", true],
    ] as const) {
      const cfg = config();
      await execute(new AbortController().signal, cfg, {
        ...deps(undefined, env),
        platform,
      });
      const run = readRun(cfg.outputDir);
      assert.equal(run.error === credentials, blocked, platform);
      assert.equal(
        run.results.a?.outcome === "credentials-blocked",
        blocked,
        platform,
      );
    }
  },
);

// oracle: TestDispatchBlocksOnCopilotVersionMismatch (mismatch)
test(
  "negative: a pinned version the probe does not report blocks every skill",
  slow,
  async () => {
    let runs = 0;
    const cfg = config({
      copilotVersion: "1.0.83",
      versionProbe: async () => "GitHub Copilot CLI 1.0.82",
    });
    const result = await execute(
      new AbortController().signal,
      cfg,
      deps(async () => {
        runs++;
        return cycleOutcome("complete");
      }),
    );
    assert.deepEqual(result, { status: Status.PreflightRejected, error: null });
    assert.equal(runs, 0);
    const run = readRun(cfg.outputDir);
    assert.equal(
      run.error,
      `${pinText}1.0.83 but copilot --version reported "GitHub Copilot CLI 1.0.82"`,
    );
    assert.equal(run.copilot_version, "1.0.83");
    assert.equal(run.copilot_version_observed, "GitHub Copilot CLI 1.0.82");
    assert.deepEqual(run.results, {
      a: { exit: 3, outcome: "preflight-blocked" },
      b: { exit: 3, outcome: "preflight-blocked" },
    });
  },
);

// oracle: TestDispatchBlocksOnCopilotVersionMismatch (match, and a prefix is not a match)
test("negative: the pin matches whole tokens only", slow, async () => {
  let runs = 0;
  const runner: Runner = async () => {
    runs++;
    return cycleOutcome("complete");
  };
  const match = config({
    selection: { selected: ["a"], omitted: [] },
    copilotVersion: "1.0.83",
    versionProbe: async () => "GitHub Copilot CLI 1.0.83.",
  });
  const matched = await execute(
    new AbortController().signal,
    match,
    deps(runner),
  );
  assert.equal(matched.status, Status.Complete);
  assert.equal(runs, 1);

  const longer = config({
    selection: { selected: ["a"], omitted: [] },
    copilotVersion: "1.0.83",
    versionProbe: async () => "GitHub Copilot CLI 1.0.830",
  });
  const blocked = await execute(
    new AbortController().signal,
    longer,
    deps(runner),
  );
  assert.equal(blocked.status, Status.PreflightRejected);
  assert.equal(runs, 1);
  assert.equal(
    readRun(longer.outputDir).results.a!.outcome,
    "preflight-blocked",
  );
});

// oracle: TestDispatchBlocksOnCopilotVersionMismatch (probe failure while pinned)
test(
  "a pinned run whose probe rejects records unavailable and the probe error",
  slow,
  async () => {
    const cfg = config({
      copilotVersion: "1.0.83",
      versionProbe: async () => {
        throw new Error("find copilot: not found");
      },
    });
    const result = await execute(new AbortController().signal, cfg, deps());
    assert.equal(result.status, Status.PreflightRejected);
    const run = readRun(cfg.outputDir);
    assert.equal(run.copilot_version_observed, "unavailable");
    assert.equal(
      run.error,
      `${pinText}1.0.83 but copilot --version reported "unavailable": find copilot: not found`,
    );
  },
);

// oracle: TestDispatchBlocksOnCopilotVersionMismatch (unpinned records only)
test("an unpinned run continues past a rejected probe", slow, async () => {
  let runs = 0;
  const cfg = config({
    selection: { selected: ["a"], omitted: [] },
    versionProbe: async () => {
      throw new Error("find copilot: not found");
    },
  });
  const result = await execute(
    new AbortController().signal,
    cfg,
    deps(async () => {
      runs++;
      return cycleOutcome("complete");
    }),
  );
  assert.deepEqual(result, { status: Status.Complete, error: null });
  assert.equal(runs, 1);
  const run = readRun(cfg.outputDir);
  assert.equal(run.copilot_version, "unknown");
  assert.equal(run.copilot_version_observed, "unavailable");
  assert.equal(run.error, undefined);
});

for (const [name, reason, status, exit, outcome, cause] of [
  [
    "deadline",
    () => new DOMException("fixture deadline", "TimeoutError"),
    Status.TimedOut,
    124,
    "execution-timeout",
    "context deadline exceeded",
  ],
  [
    "cancel",
    () => new Error("fixture cancel"),
    Status.Incomplete,
    1,
    "execution-canceled",
    "context canceled",
  ],
] as const) {
  // oracle: TestDispatchVersionProbeCancellationNotBlockedByPin (cancel)
  // oracle: TestVersionProbeDeadlineReturnsTypedTimeoutAndRetainedExit (deadline)
  test(
    `negative: a caller ${name} during the probe is not read as a pin mismatch`,
    slow,
    async () => {
      const caller = new AbortController();
      let runs = 0;
      const cfg = config({
        copilotVersion: "1.0.83",
        versionProbe: async (signal) => {
          queueMicrotask(() => caller.abort(reason()));
          await waitForAbort(signal);
          throw new Error("probe aborted");
        },
      });
      const result = await execute(
        caller.signal,
        cfg,
        deps(async () => {
          runs++;
          return cycleOutcome("complete");
        }),
      );
      assert.deepEqual(result, { status, error: null });
      assert.equal(runs, 0);
      const run = readRun(cfg.outputDir);
      assert.equal(
        run.error,
        `${outcome} during the Copilot version probe: ${cause}`,
      );
      assert.equal(run.copilot_version_observed, "unavailable");
      assert.deepEqual(run.results, {
        a: { exit, outcome },
        b: { exit, outcome },
      });
    },
  );
}

test(
  "negative: the probe's own timeout under a live caller is a pin block",
  slow,
  async () => {
    const cfg = config({
      copilotVersion: "1.0.83",
      versionProbe: async () => {
        throw Object.assign(new Error("context deadline exceeded"), {
          name: "TimeoutError",
        });
      },
    });
    const result = await execute(new AbortController().signal, cfg, deps());
    assert.deepEqual(result, { status: Status.PreflightRejected, error: null });
    const run = readRun(cfg.outputDir);
    assert.deepEqual(run.results.a, { exit: 3, outcome: "preflight-blocked" });
    assert.ok(run.error!.startsWith(pinText));
  },
);

// oracle: TestCycleContinuationAndClassification (revision)
test(
  "a needs-revision skill and a failed skill make the run incomplete",
  slow,
  async () => {
    const cfg = config();
    const result = await execute(
      new AbortController().signal,
      cfg,
      deps(async (_signal, cycle) =>
        cycle.skill === "a"
          ? cycleOutcome("complete", "needs-revision")
          : cycleOutcome("incomplete", "passing"),
      ),
    );
    assert.deepEqual(result, { status: Status.Incomplete, error: null });
    assert.deepEqual(readRun(cfg.outputDir).results, {
      a: { exit: 0, outcome: "needs-revision" },
      b: { exit: 1, outcome: "provider-or-execution-failure" },
    });
  },
);

// oracle: TestCycleContinuationAndClassification (preflight and provider, each followed by the next skill)
// oracle: TestExecuteRetainsCycleStreamBytesAndArgumentEvidence (argument-rejected retains exit 2)
test(
  "negative: cycle statuses map to retained exits and outcomes",
  slow,
  async () => {
    const outcomes: Record<string, CycleOutcome> = {
      arg: cycleOutcome("argument-rejected"),
      pre: cycleOutcome("preflight-rejected"),
      inc: cycleOutcome("incomplete"),
    };
    const cfg = config({
      selection: { selected: ["arg", "pre", "inc"], omitted: [] },
    });
    const result = await execute(
      new AbortController().signal,
      cfg,
      deps(async (_signal, cycle) => outcomes[cycle.skill]!),
    );
    assert.equal(result.status, Status.Incomplete);
    assert.deepEqual(readRun(cfg.outputDir).results, {
      arg: { exit: 2, outcome: "provider-or-execution-failure" },
      inc: { exit: 1, outcome: "provider-or-execution-failure" },
      pre: { exit: 3, outcome: "preflight-blocked" },
    });

    const passing = config({ selection: { selected: ["a"], omitted: [] } });
    const ok = await execute(
      new AbortController().signal,
      passing,
      deps(async () => cycleOutcome("complete", "passing")),
    );
    assert.deepEqual(ok, { status: Status.Complete, error: null });
    assert.deepEqual(readRun(passing.outputDir).results, {
      a: { exit: 0, outcome: "passing" },
    });

    const other = config({ selection: { selected: ["a"], omitted: [] } });
    const insufficient = await execute(
      new AbortController().signal,
      other,
      deps(async () => cycleOutcome("complete", "insufficient-evidence")),
    );
    assert.equal(insufficient.status, Status.Incomplete);
    assert.deepEqual(readRun(other.outputDir).results, {
      a: { exit: 0, outcome: "insufficient-evidence" },
    });
  },
);

// oracle: TestCycleContinuationAndClassification (timeout)
test(
  "negative: a skill past its deadline records execution-timeout",
  slow,
  async () => {
    const cfg = config({
      selection: { selected: ["a"], omitted: [] },
      cycleTimeout: 50_000_000n,
    });
    let reason: unknown;
    const result = await execute(
      new AbortController().signal,
      cfg,
      deps(async (signal) => {
        await waitForAbort(signal);
        reason = signal.reason;
        return cycleOutcome("complete", "passing");
      }),
    );
    assert.deepEqual(result, { status: Status.Incomplete, error: null });
    assert.equal((reason as Error).name, "TimeoutError");
    const run = readRun(cfg.outputDir);
    assert.deepEqual(run.results.a, {
      exit: 124,
      outcome: "execution-timeout",
    });
    assert.equal(run.cycle_timeout_seconds, 0.05);
  },
);

test(
  "negative: a non-positive skill deadline has already expired",
  slow,
  async () => {
    const cfg = config({
      selection: { selected: ["a"], omitted: [] },
      cycleTimeout: 0n,
    });
    let aborted: boolean | undefined;
    await execute(
      new AbortController().signal,
      cfg,
      deps(async (signal) => {
        aborted = signal.aborted;
        return cycleOutcome("complete");
      }),
    );
    assert.equal(aborted, true);
    assert.deepEqual(readRun(cfg.outputDir).results.a, {
      exit: 124,
      outcome: "execution-timeout",
    });
  },
);

test(
  "negative: a skill deadline beyond the timer range does not fire early",
  slow,
  async () => {
    const cfg = config({
      selection: { selected: ["a"], omitted: [] },
      cycleTimeout: 3_000_000_000_000_000_000n,
    });
    let aborted: boolean | undefined;
    await execute(
      new AbortController().signal,
      cfg,
      deps(async (signal) => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        aborted = signal.aborted;
        return cycleOutcome("complete");
      }),
    );
    assert.equal(aborted, false);
    assert.deepEqual(readRun(cfg.outputDir).results.a, {
      exit: 0,
      outcome: "passing",
    });
  },
);

// oracle: TestCycleContinuationAndClassification (cancel)
test(
  "negative: a cancel overrides a completed cycle and reaches later skills",
  slow,
  async () => {
    const caller = new AbortController();
    const seen: Array<[string, boolean]> = [];
    const cfg = config();
    const result = await execute(
      caller.signal,
      cfg,
      deps(async (signal, cycle) => {
        if (cycle.skill === "a") caller.abort(new Error("fixture cancel"));
        seen.push([cycle.skill, signal.aborted]);
        return cycleOutcome("complete", "passing");
      }),
    );
    assert.deepEqual(result, { status: Status.Incomplete, error: null });
    assert.deepEqual(seen, [
      ["a", true],
      ["b", true],
    ]);
    assert.deepEqual(readRun(cfg.outputDir).results, {
      a: { exit: 1, outcome: "execution-canceled" },
      b: { exit: 1, outcome: "execution-canceled" },
    });
  },
);

// oracle: TestExecuteRetainsCycleStreamBytesAndArgumentEvidence
test("the runner's streams land in the skill's files", slow, async () => {
  const cfg = config({ selection: { selected: ["a"], omitted: [] } });
  await execute(
    new AbortController().signal,
    cfg,
    deps(
      async (_signal, _cycle, stdout: StreamWriter, stderr: StreamWriter) => {
        stdout.write("report\x00");
        stdout.write(new Uint8Array([0x0a]));
        stderr.write("diagnostic\r\n");
        return cycleOutcome("complete");
      },
    ),
  );
  assert.deepEqual(
    readFileSync(join(cfg.outputDir, "a.stdout")),
    Buffer.from("report\x00\n"),
  );
  assert.deepEqual(
    readFileSync(join(cfg.outputDir, "a.stderr")),
    Buffer.from("diagnostic\r\n"),
  );
});

test(
  "negative: a stream that cannot be created fails only that skill",
  slow,
  async () => {
    const cfg = config();
    const called: string[] = [];
    const blocked = join(cfg.outputDir, "b.stdout");
    const result = await execute(
      new AbortController().signal,
      cfg,
      deps(async (_signal, cycle) => {
        called.push(cycle.skill);
        if (cycle.skill === "a") mkdirSync(blocked);
        return cycleOutcome("complete", "passing");
      }),
    );
    assert.deepEqual(called, ["a"]);
    assert.deepEqual(result, { status: Status.Incomplete, error: null });
    const b = readRun(cfg.outputDir).results.b!;
    assert.equal(b.exit, 1);
    assert.equal(b.outcome, "provider-or-execution-failure");
    assert.ok(b.error?.startsWith(`open ${blocked}: `), String(b.error));
  },
);

// oracle: TestCycleContinuationAndClassification (cycle configuration)
test("the runner receives the skill's cycle configuration", slow, async () => {
  const cfg = config({ selection: { selected: ["a"], omitted: [] } });
  let received: CycleConfig | undefined;
  await execute(
    new AbortController().signal,
    cfg,
    deps(async (_signal, cycle) => {
      received = cycle;
      return cycleOutcome("complete");
    }),
  );
  assert.deepEqual(received, {
    repoRoot: sandbox.root,
    skill: "a",
    outputDir: join(cfg.outputDir, "a"),
    providers: [{ name: "copilot", model: "gpt-fixture" }],
    timeout: 900_000_000_000n,
    baseline: "",
    baselineSet: false,
    ref: "",
    outputDefaulted: false,
  });
});

// oracle: TestCycleContinuationAndClassification (running published before the cycle)
test("evidence marks a skill running before its cycle", slow, async () => {
  const cfg = config();
  let midRun: Run | undefined;
  let midSummary = "";
  await execute(
    new AbortController().signal,
    cfg,
    deps(async (_signal, cycle) => {
      if (cycle.skill === "a") {
        midRun = readRun(cfg.outputDir);
        midSummary = readSummary(cfg.outputDir);
      }
      return cycleOutcome("complete");
    }),
  );
  assert.deepEqual(midRun!.results, { a: { exit: null, outcome: "running" } });
  assert.match(midSummary, /^\| a \| running \|  \|$/m);
  assert.match(midSummary, /^\| b \| not-started \|  \|$/m);
});

// oracle: TestDispatchPublication (repeated progress updates preserve format)
test("run.json and summary.md hold Go's exact bytes", slow, async () => {
  const cfg = config({ selection: { selected: ["b", "a"], omitted: ["d"] } });
  await execute(
    new AbortController().signal,
    cfg,
    deps(async (_signal, cycle) =>
      cycle.skill === "a"
        ? cycleOutcome("complete", "passing")
        : cycleOutcome("incomplete"),
    ),
  );
  assert.equal(
    readFileSync(join(cfg.outputDir, "run.json"), "utf8"),
    `{
  "selected": [
    "b",
    "a"
  ],
  "omitted": [
    "d"
  ],
  "commit": "${head}",
  "harness_commit": "local",
  "requested_revision": "local",
  "run_id": "local",
  "run_attempt": "local",
  "model": "gpt-fixture",
  "copilot_version": "unknown",
  "copilot_version_observed": "GitHub Copilot CLI 1.0.83",
  "provider_timeout": "15m0s",
  "cycle_timeout_seconds": 3660,
  "results": {
    "a": {
      "exit": 0,
      "outcome": "passing"
    },
    "b": {
      "exit": 1,
      "outcome": "provider-or-execution-failure"
    }
  }
}
`,
  );
  assert.equal(
    readSummary(cfg.outputDir),
    `# Manual skill evaluation

Evaluated commit: \`${head}\`
Harness commit: \`local\`
Model: \`gpt-fixture\`; Copilot CLI: \`unknown\` (observed: \`GitHub Copilot CLI 1.0.83\`)
Per-scenario timeout: 15m0s; skill cap: 3

Omitted by cap: d

| Skill | Outcome | Exit |
| --- | --- | --- |
| b | provider-or-execution-failure | 1 |
| a | passing | 0 |

Results are evidence for review; no eval-status stamp was written.
`,
  );
});

test("run.json records the run variables it was given", slow, async () => {
  const cfg = config({ selection: { selected: ["a"], omitted: [] } });
  const result = await execute(
    new AbortController().signal,
    cfg,
    deps(undefined, {
      ...token,
      GITHUB_SHA: "harness-sha",
      EVAL_REVISION: "v1.2.3",
      GITHUB_RUN_ID: "42",
      GITHUB_RUN_ATTEMPT: "2",
    }),
  );
  assert.deepEqual(result, { status: Status.Complete, error: null });
  const run = readRun(cfg.outputDir);
  assert.equal(run.harness_commit, "harness-sha");
  assert.equal(run.requested_revision, "v1.2.3");
  assert.equal(run.run_id, "42");
  assert.equal(run.run_attempt, "2");
  assert.deepEqual(run.omitted, []);
  assert.match(readSummary(cfg.outputDir), /^Omitted by cap: none$/m);
});

test(
  "negative: the error paragraph is escaped as html.EscapeString does",
  slow,
  async () => {
    const cfg = config({
      selection: { selected: ["a"], omitted: [] },
      copilotVersion: "1.0.83",
      versionProbe: async () => {
        throw new Error(`<&"'>`);
      },
    });
    await execute(new AbortController().signal, cfg, deps());
    const summary = readSummary(cfg.outputDir);
    assert.ok(
      summary.endsWith(
        `| a | preflight-blocked | 3 |

${pinText}1.0.83 but copilot --version reported &#34;unavailable&#34;: &lt;&amp;&#34;&#39;&gt;

Results are evidence for review; no eval-status stamp was written.
`,
      ),
      summary,
    );
    // Go's encoder writes <, & and > as \u escapes; built from parts so the
    // expectation stays the six-character escape text.
    const u = (hex: string) => `${"\\"}u${hex}`;
    const json = readFileSync(join(cfg.outputDir, "run.json"), "utf8");
    assert.ok(
      json.includes(
        `\\"unavailable\\": ${u("003c")}${u("0026")}\\"'${u("003e")}"`,
      ),
      json,
    );
  },
);

// oracle: TestCycleContinuationAndClassification (reused output directory)
test(
  "negative: an existing output directory is refused untouched",
  slow,
  async () => {
    const cfg = config();
    mkdirSync(cfg.outputDir);
    writeFileSync(join(cfg.outputDir, "keep.txt"), "kept");
    let probes = 0;
    const result = await execute(
      new AbortController().signal,
      {
        ...cfg,
        versionProbe: async () => {
          probes++;
          return "";
        },
      },
      deps(),
    );
    assert.equal(result.status, Status.PreflightRejected);
    const text =
      process.platform === "win32"
        ? "Cannot create a file when that file already exists."
        : "file exists";
    assert.equal(result.error?.message, `mkdir ${cfg.outputDir}: ${text}`);
    assert.equal(probes, 0);
    assert.equal(readFileSync(join(cfg.outputDir, "keep.txt"), "utf8"), "kept");
    assert.equal(existsSync(join(cfg.outputDir, "run.json")), false);
  },
);

test(
  "missing output parents are created, and no selected skill publishes nothing",
  slow,
  async () => {
    const cfg = config({
      outputDir: join(scratchDir(), "x", "y", "out"),
      selection: { selected: [], omitted: [] },
    });
    const result = await execute(new AbortController().signal, cfg, deps());
    assert.deepEqual(result, { status: Status.Complete, error: null });
    assert.deepEqual(readdirSync(cfg.outputDir), []);
  },
);

test(
  "negative: a root that is not a repository is refused before any output",
  slow,
  async () => {
    const cfg = config({ repoRoot: scratchDir() });
    const result = await execute(new AbortController().signal, cfg, deps());
    assert.equal(result.status, Status.PreflightRejected);
    assert.equal(
      result.error?.message,
      "resolve candidate commit: exit status 128",
    );
    assert.equal(existsSync(cfg.outputDir), false);
  },
);

// oracle: TestCycleContinuationAndClassification (revision keeps the dispatch complete)
test(
  "negative: a needs-revision skill leaves the run complete",
  slow,
  async () => {
    const cfg = config();
    const result = await execute(
      new AbortController().signal,
      cfg,
      deps(async (_signal, cycle) =>
        cycle.skill === "a"
          ? cycleOutcome("complete", "needs-revision")
          : cycleOutcome("complete", "passing"),
      ),
    );
    assert.deepEqual(result, { status: Status.Complete, error: null });
    assert.deepEqual(readRun(cfg.outputDir).results, {
      a: { exit: 0, outcome: "needs-revision" },
      b: { exit: 0, outcome: "passing" },
    });
  },
);

// oracle: TestExecuteTakesThePinFromConfigOnly
test(
  "negative: an EVAL_COPILOT_VERSION in the environment does not pin an unpinned run",
  slow,
  async () => {
    const cfg = config({
      selection: { selected: ["a"], omitted: [] },
      versionProbe: async () => "GitHub Copilot CLI 1.0.88.",
    });
    const result = await execute(
      new AbortController().signal,
      cfg,
      deps(undefined, { ...token, EVAL_COPILOT_VERSION: "9.9.9" }),
    );
    assert.deepEqual(result, { status: Status.Complete, error: null });
    const run = readRun(cfg.outputDir);
    assert.equal(run.copilot_version, "unknown");
    assert.equal(run.error, undefined);
    assert.deepEqual(run.results.a, { exit: 0, outcome: "passing" });
  },
);

// oracle: TestDispatchPublication (run failure leaves both prior files)
test(
  "negative: a failed run.json publication leaves the earlier summary and stops dispatch",
  slow,
  async () => {
    const cfg = config();
    const run = join(cfg.outputDir, "run.json");
    const summary = join(cfg.outputDir, "summary.md");
    const called: string[] = [];
    let earlier: Buffer | undefined;
    const result = await execute(
      new AbortController().signal,
      cfg,
      deps(async (_signal, cycle) => {
        called.push(cycle.skill);
        earlier = readFileSync(summary);
        // A non-empty directory at the target makes the replacement fail.
        rmSync(run);
        mkdirSync(join(run, "held"), { recursive: true });
        return cycleOutcome("complete", "passing");
      }),
    );
    assert.equal(result.status, Status.Incomplete);
    assert.ok(result.error instanceof Error);
    assert.deepEqual(called, ["a"]);
    assert.deepEqual(readdirSync(run), ["held"]);
    assert.deepEqual(readFileSync(summary), earlier);
    assert.match(readSummary(cfg.outputDir), /^\| a \| running \|  \|$/m);
  },
);

// oracle: TestDispatchPublication (summary failure leaves new run and prior summary)
test(
  "negative: a failed summary.md publication keeps the new run.json and stops dispatch",
  slow,
  async () => {
    const cfg = config();
    const summary = join(cfg.outputDir, "summary.md");
    const called: string[] = [];
    const result = await execute(
      new AbortController().signal,
      cfg,
      deps(async (_signal, cycle) => {
        called.push(cycle.skill);
        rmSync(summary);
        mkdirSync(join(summary, "held"), { recursive: true });
        return cycleOutcome("complete", "passing");
      }),
    );
    assert.equal(result.status, Status.Incomplete);
    assert.ok(result.error instanceof Error);
    assert.deepEqual(called, ["a"]);
    assert.deepEqual(readRun(cfg.outputDir).results, {
      a: { exit: 0, outcome: "passing" },
    });
    assert.deepEqual(readdirSync(summary), ["held"]);
  },
);

// oracle: TestSaveDispatchWindowsSnapshot
test(
  "a held run.json reader keeps its snapshot while dispatch republishes",
  {
    ...slow,
    skip:
      process.platform !== "win32" && "Windows shared-delete handle semantics",
  },
  async () => {
    const cfg = config();
    const run = join(cfg.outputDir, "run.json");
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let ready!: (bytes: Buffer) => void;
    const opened = new Promise<Buffer>((resolve) => (ready = resolve));
    let holding: Promise<Buffer> | undefined;
    let fresh: Buffer | undefined;
    try {
      await execute(
        new AbortController().signal,
        cfg,
        deps(async (_signal, cycle) => {
          if (cycle.skill === "a") {
            holding = withWindowsHandle(
              { name: run, access: "readwrite", share: 7, timeoutMs: 60_000 },
              async (held) => {
                ready(await held.read());
                await released;
                return held.read();
              },
            );
            await Promise.race([opened, holding]);
          } else {
            fresh = readFileSync(run);
            release();
          }
          return cycleOutcome("complete", "passing");
        }),
      );
    } finally {
      release();
    }
    const snapshot = await opened;
    assert.deepEqual(await holding, snapshot);
    assert.notDeepEqual(fresh, snapshot);
    assert.deepEqual((JSON.parse(snapshot.toString("utf8")) as Run).results.a, {
      exit: null,
      outcome: "running",
    });
    assert.deepEqual((JSON.parse(fresh!.toString("utf8")) as Run).results, {
      a: { exit: 0, outcome: "passing" },
      b: { exit: null, outcome: "running" },
    });
  },
);
