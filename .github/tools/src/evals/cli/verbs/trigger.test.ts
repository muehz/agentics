import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createSandbox, type Sandbox } from "../../compare/fixture.ts";
import { recordedPidCensus } from "../../compare/provider/census.ts";
import {
  shimServices,
  type ShimServicesOptions,
} from "../../compare/provider/shim-services.ts";
import {
  writeRoutingFixture,
  type RoutingFixture,
} from "../../compare/routing/fixture.ts";
import route from "../../compare/routing/responder.ts";
import type { ScenarioService } from "../../compare/scenario.ts";
import { readShimRecords } from "../../compare/shims/records.ts";
import { encodeVendorOutput } from "../../compare/shims/vendor-output.ts";
import { ownerUnavailable } from "../../compare/testing/owner.ts";
import { lookPath } from "../../process/resolve.ts";
import type { ProviderRequest, ProviderResult } from "../../provider/types.ts";
import type { Transport } from "../../run/run.ts";
import { parseCycleFlags } from "../cycle-flags.ts";
import { fakeIo, type FakeIo } from "../testing/fake-io.ts";
import { run, runTrigger } from "./trigger.ts";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const responder = fileURLToPath(
  new URL("../../compare/routing/responder.ts", import.meta.url),
);
const windows = process.platform === "win32";
const zeroLine = (provider: string, split: string) =>
  `${provider}/${split}: attempts=0 hits=0 misses=0 false_positives=0 correct_negatives=0 failures=0 trigger_rate=0.0000 false_positive_rate=0.0000 misses_detail=[] false_positive_details=[]\n`;

const sandboxes: Sandbox[] = [];
after(() => {
  for (const sandbox of sandboxes) sandbox.dispose();
});

type Identity = { pid: number; creationTime: string | number | bigint };

async function liveRecorded(pids: number[]): Promise<Identity[]> {
  if (!pids.length) return [];
  const census = await recordedPidCensus([...new Set(pids)], {
    scope: "trigger-verb-test",
    deadlineMs: performance.now() + 30000,
  });
  // An incomplete census would read as nothing live.
  if (!census.complete)
    throw new Error(
      `recorded pid census incomplete: ${census.errors.join("; ")}`,
    );
  return census.members
    .filter((member) => member.state === "live")
    .map(({ pid, creationTime }) => ({ pid, creationTime }));
}

/**
 * Runs `body` with shims on the PATH of the service environment, then checks
 * that no recorded process survived: the service's own observation, its
 * cooperative release, and a final census of the recorded pids, which kills
 * by pid any that is still the same process.
 */
async function withShims(
  options: ShimServicesOptions,
  box: Sandbox,
  body: (service: ScenarioService, recordDir: string) => Promise<void>,
): Promise<{ shims: string }> {
  const service = await shimServices({ responder, ...options })({
    sandbox: box,
    repoRoot,
  });
  const recordDir = service.env!.AGENTICS_EVAL_SHIM_DIR!;
  let failure: unknown = null;
  try {
    await body(service, recordDir);
  } catch (error) {
    failure = error;
  }
  const observed = await service.observeSurvivors!(
    service.observationDeadlineMs!,
  );
  let pids: number[] = [];
  try {
    pids = readShimRecords(recordDir).map(({ value }) => value.pid);
  } catch {
    // No call recorded anything, so nothing can be bound.
  }
  // A census that cannot be read fails the case, after the release.
  let censusFailure: unknown = null;
  let left: Identity[] = [];
  try {
    left = await liveRecorded(pids);
  } catch (error) {
    censusFailure = error;
  }
  const finished = await service.finish();
  try {
    for (let i = 0; i < 5 && left.length; i++) {
      const live = await liveRecorded(left.map(({ pid }) => pid));
      left = left.filter((identity) =>
        live.some(
          (member) =>
            member.pid === identity.pid &&
            member.creationTime === identity.creationTime,
        ),
      );
      if (left.length) await delay(200);
    }
  } catch (error) {
    censusFailure ??= error;
  }
  for (const { pid } of left)
    try {
      process.kill(pid);
    } catch {
      // It ended between the census and the signal.
    }
  if (failure) throw failure;
  if (censusFailure) throw censusFailure;
  assert.deepEqual(observed.survivors, [], "a recorded process survived");
  assert.deepEqual(observed.problems, []);
  assert.deepEqual(observed.observationErrors, []);
  assert.deepEqual(left, [], "a recorded process outlived the release");
  return { shims: Buffer.from(finished.records.shims ?? "").toString() };
}

function io(cwd: string, env: NodeJS.ProcessEnv = {}): FakeIo {
  return fakeIo({ cwd, env });
}

// Each launching case runs sixty provider launches, 55 s apiece on Windows.
const launches = 60;
const perLaunchMs = windows ? 90_000 : 10_000;
const slow = {
  timeout: launches * perLaunchMs + 180_000,
  skip:
    ownerUnavailable ||
    (windows &&
      !process.env.AGENTICS_EVALS_SLOW &&
      "sixty provider launches take about an hour on Windows (AGENTICS_EVALS_SLOW=1)"),
};
const attemptTimeout = windows ? "110s" : "30s";

// One lookup-only shim pair serves every case that stops before a launch.
let box: Sandbox;
let fixture: RoutingFixture;
let noBank: RoutingFixture;
let lookupService: ScenarioService;
let lookupDone: Promise<{ shims: string }> | undefined;
let releaseLookup: (() => void) | undefined;
let lookupStarted = false;
let counter = 0;
before(async () => {
  box = createSandbox();
  sandboxes.push(box);
  fixture = writeRoutingFixture(join(box.root, "fixture"));
  noBank = writeRoutingFixture(join(box.root, "no-bank"), { bank: "none" });
  let started!: (service: ScenarioService) => void;
  let rejectReady!: (error: unknown) => void;
  const ready = new Promise<ScenarioService>((resolve, reject) => {
    started = resolve;
    rejectReady = reject;
  });
  const held = new Promise<void>((resolve) => (releaseLookup = resolve));
  lookupDone = withShims(
    // It stays installed while every other case runs, so its observation
    // window spans the whole file.
    { lanes: ["claude"], scenarioTimeoutMs: 6 * slow.timeout },
    box,
    async (service) => {
      started(service);
      await held;
    },
  );
  // If withShims settles before invoking its callback, fail ready immediately
  // instead of deadlocking; rejecting an already-resolved promise is a no-op.
  void lookupDone.then(
    () => rejectReady(new Error("lookup shim exited before starting")),
    rejectReady,
  );
  lookupService = await ready;
  lookupStarted = true;
});
after(async () => {
  releaseLookup?.();
  if (!lookupStarted || !lookupDone) return;
  const { shims } = await lookupDone;
  assert.deepEqual(JSON.parse(shims).shims, [], "no setup case launched");
});

function fresh(name: string): string {
  return join(box.root, `${name}-${counter++}`);
}

function got(env: NodeJS.ProcessEnv = lookupService.env!): FakeIo {
  return io(box.root, env);
}

test("-h prints the flag usage and exits 0", async () => {
  const out = got();
  assert.equal(await run(["-h"], out), 0);
  assert.equal(out.stderrText, "");
  const parsed = parseCycleFlags(
    "evals trigger",
    ["-h"],
    out.env,
    box.root,
  ) as {
    usage: string;
  };
  assert.ok(parsed.usage.startsWith("Usage of evals trigger:\n"));
  assert.equal(out.stdoutText, parsed.usage);
});

// oracle: TestTriggerPreflightArgRejection
test("negative: argument errors exit 2", async () => {
  const out = got();
  assert.equal(await run(["--repo", fixture.repo, "--claude", "m"], out), 2);
  assert.equal(out.stderrText, "evals trigger: --skill is required\n");
  assert.equal(out.stdoutText, "");
});

// oracle: TestTriggerRejectsBaseline
// oracle: TestTriggerRejectsRef
// oracle: TestRunTriggerRefusalOrder
test("negative: refusals precede reservation", async () => {
  const cases: Array<[string[], string]> = [
    [
      ["--ref", "HEAD", "--baseline", "snapshot"],
      "evals trigger: --ref is unsupported by trigger\n",
    ],
    [
      ["--baseline", "none"],
      "evals trigger: --baseline is unsupported by trigger\n",
    ],
    [
      ["--baseline=snapshot"],
      "evals trigger: --baseline is unsupported by trigger\n",
    ],
    [
      ["--skip-controls"],
      "evals trigger: --skip-controls is unsupported by trigger\n",
    ],
    [
      ["--scenarios", "edge"],
      "evals trigger: --scenarios is unsupported by trigger\n",
    ],
    [
      ["--claude-grader", "claude-sonnet-5-6"],
      "evals trigger: --claude-grader is unsupported by trigger\n",
    ],
    [
      ["--codex", "m", "--codex-grader", "gpt-6.1-terra"],
      "evals trigger: --codex-grader is unsupported by trigger\n",
    ],
    [
      ["--copilot", "m", "--copilot-grader", "gpt-5.4"],
      "evals trigger: --copilot-grader is unsupported by trigger\n",
    ],
  ];
  for (const [flags, text] of cases) {
    const home = fresh("home");
    mkdirSync(home);
    const out = got({ ...lookupService.env, AGENTICS_EVALS_HOME: home });
    const code = await run(
      [
        "--repo",
        fixture.repo,
        "--skill",
        fixture.skill,
        "--claude",
        "m",
        ...flags,
      ],
      out,
    );
    assert.equal(code, 2, flags.join(" "));
    assert.equal(out.stderrText, text, flags.join(" "));
    assert.equal(out.stdoutText, "", flags.join(" "));
    assert.deepEqual(readdirSync(home), [], flags.join(" "));
  }
});

test("negative: a preflight refusal exits 3", async () => {
  const output = fresh("occupied");
  mkdirSync(output);
  writeFileSync(join(output, "keep"), "x");
  const out = got();
  assert.equal(
    await run(
      [
        "--repo",
        fixture.repo,
        "--skill",
        fixture.skill,
        "--claude",
        "m",
        "--out",
        output,
      ],
      out,
    ),
    3,
  );
  assert.equal(
    out.stderrText,
    `evals trigger: cycle output must be absent or empty: ${output}\n`,
  );
  assert.equal(out.stdoutText, "");
});

test("negative: a missing executable exits 3 before any output exists", async () => {
  assert.throws(() =>
    lookPath("codex", {
      env: lookupService.env!,
      platform: process.platform,
      cwd: box.root,
    }),
  );
  const output = fresh("missing");
  const out = got();
  assert.equal(
    await run(
      [
        "--repo",
        fixture.repo,
        "--skill",
        fixture.skill,
        "--codex",
        "m",
        "--out",
        output,
      ],
      out,
    ),
    3,
  );
  const list = windows ? "%PATH%" : "$PATH";
  assert.equal(
    out.stderrText,
    `evals trigger: find codex executable: exec: "codex": executable file not found in ${list}\n`,
  );
  assert.ok(!existsSync(output));
});

// oracle: TestTriggerFailedAttempts (cancel)
test("negative: a cancelled run exits 1 and still writes its results", async () => {
  const output = fresh("cancelled");
  const out = got();
  const cancelled = { ...out, signal: AbortSignal.abort() };
  assert.equal(
    await run(
      [
        "--repo",
        fixture.repo,
        "--skill",
        fixture.skill,
        "--claude",
        "m",
        "--out",
        output,
      ],
      cancelled,
    ),
    1,
  );
  assert.equal(out.stderrText, "evals trigger: context canceled\n");
  assert.equal(
    out.stdoutText,
    zeroLine("claude", "development") + zeroLine("claude", "holdout"),
  );
  const results = JSON.parse(
    readFileSync(join(output, "trigger-results.json"), "utf8"),
  );
  assert.equal(results.complete, false);
  assert.equal(results.expected_attempts, 60);
});

test("negative: a failed reservation exits 3 before any lookup", async () => {
  const blocker = fresh("blocker");
  writeFileSync(blocker, "x");
  const home = join(blocker, "home");
  const out = got({ ...lookupService.env, AGENTICS_EVALS_HOME: home });
  assert.equal(
    await run(
      ["--repo", fixture.repo, "--skill", fixture.skill, "--claude", "m"],
      out,
    ),
    3,
  );
  // The engine names the reserved leaf on every platform. Go names the
  // first path component that is not a directory (the blocking file itself),
  // a known difference this test does not hide.
  assert.equal(
    out.stderrText,
    `evals trigger: create eval evidence directory: mkdir ${join(home, "skills", fixture.skill)}: not a directory\n`,
  );
  assert.equal(out.stdoutText, "");
});

// oracle: TestRunTriggerReservesBeforePreflight
test("negative: a defaulted output is released only when empty", async () => {
  const home = fresh("home");
  mkdirSync(home);
  const env = { ...lookupService.env, AGENTICS_EVALS_HOME: home };
  const prefix = (skill: string) => `out: ${join(home, "skills", skill)}`;
  const separator = windows ? "\\" : "/";

  const refused = got(env);
  assert.equal(
    await run(
      ["--repo", noBank.repo, "--skill", noBank.skill, "--claude", "m"],
      refused,
    ),
    3,
  );
  const [first] = refused.stdoutText.split("\n");
  assert.ok(first!.startsWith(`${prefix(noBank.skill)}${separator}`), first!);
  assert.ok(first!.endsWith("-trigger"), first!);
  assert.ok(!existsSync(first!.slice("out: ".length)));

  const kept = got(env);
  assert.equal(
    await run(
      ["--repo", fixture.repo, "--skill", fixture.skill, "--claude", "m"],
      { ...kept, signal: AbortSignal.abort() },
    ),
    1,
  );
  const [line] = kept.stdoutText.split("\n");
  assert.ok(line!.startsWith(`${prefix(fixture.skill)}${separator}`), line!);
  assert.ok(
    existsSync(join(line!.slice("out: ".length), "trigger-results.json")),
  );
});

// oracle: TestTriggerCommand
test(
  "negative: every attempt runs the exact model in an empty directory",
  slow,
  async () => {
    const model = "claude-haiku-5-5";
    const output = fresh("success");
    const sandbox = createSandbox();
    sandboxes.push(sandbox);
    await withShims(
      { lanes: ["claude"], scenarioTimeoutMs: slow.timeout },
      sandbox,
      async (service, recordDir) => {
        const out = io(box.root, service.env!);
        assert.equal(
          await run(
            [
              "--repo",
              fixture.repo,
              "--skill",
              fixture.skill,
              "--claude",
              model,
              "--out",
              output,
              "--timeout",
              attemptTimeout,
            ],
            out,
          ),
          0,
          out.stderrText,
        );
        const lines = out.stdoutText.split("\n");
        assert.match(
          lines[0]!,
          /^claude\/development: .* trigger_rate=\d\.\d{4} false_positive_rate=\d\.\d{4} /,
        );
        assert.match(
          lines[1]!,
          /^claude\/holdout: .* trigger_rate=\d\.\d{4} false_positive_rate=\d\.\d{4} /,
        );
        assert.ok(existsSync(join(output, "trigger-results.json")));
        const records = readShimRecords(recordDir).flatMap(({ value }) =>
          value.role === "shim" ? [value] : [],
        );
        assert.equal(records.length, 60);
        for (const value of records) {
          const argv = value.argv;
          assert.equal(argv[argv.indexOf("--model") + 1], model);
          assert.deepEqual(value.cwdFiles, []);
        }
      },
    );
  },
);

test("standalone trigger scores each single provider selection in the engine", async () => {
  const mixed = writeRoutingFixture(fresh("mixed-bank"), { bank: "mixed" });
  const { queries } = JSON.parse(
    readFileSync(
      join(mixed.repo, ".github", "evals", "skills", "gate.trigger.json"),
      "utf8",
    ),
  ) as { queries: { id: string; query: string }[] };
  const output = fresh("engine-scored");
  const out = io(box.root);
  const launches: string[] = [];
  const lookedUp: string[] = [];
  const code = await runTrigger(
    [
      "--repo",
      mixed.repo,
      "--skill",
      mixed.skill,
      "--codex",
      "routing-model",
      "--out",
      output,
    ],
    out,
    {
      lookup(name) {
        lookedUp.push(name);
        return name;
      },
      async transport(req) {
        try {
          assert.equal(req.lane, "codex");
          assert.equal(req.model, "routing-model");
          assert.equal(req.executable, "codex");
          assert.deepEqual(readdirSync(req.packetDir), []);
          const stdin = readFileSync(req.promptFile, "utf8");
          const { query } = JSON.parse(stdin) as { query: string };
          launches.push(query);
          const answer = route({
            lane: req.lane,
            argv: [],
            cwd: req.packetDir,
            cwdFiles: [],
            stdin,
            env: {},
            pid: 0,
            callIndex: launches.length - 1,
          });
          assert.ok(answer.text);
          writeSync(req.stdout.fd, triggerOutput(req.lane, answer.text));
        } finally {
          closeSync(req.stdout.fd);
          closeSync(req.stderr.fd);
        }
        return {
          stdoutPath: req.stdout.path,
          stderrPath: req.stderr.path,
          exitCode: 0,
          cancelled: false,
          durationMs: 1,
          redactions: [],
          errors: [],
        };
      },
    },
  );
  assert.equal(code, 0, out.stderrText);
  assert.equal(out.stderrText, "");
  assert.deepEqual(lookedUp, ["codex"]);
  assert.deepEqual(
    launches.sort(),
    queries.flatMap(({ query }) => [query, query, query]).sort(),
  );

  const report = JSON.parse(
    readFileSync(join(output, "trigger-results.json"), "utf8"),
  );
  assert.equal(report.complete, true);
  assert.equal(report.expected_attempts, 60);
  const expected = queries.flatMap(({ id }) =>
    [1, 2, 3].map((attempt) => [id, attempt, "codex", "routing-model"]),
  );
  assert.deepEqual(
    report.attempts.map(
      (a: {
        query_id: string;
        attempt: number;
        provider: string;
        requested_model: string;
      }) => [a.query_id, a.attempt, a.provider, a.requested_model],
    ),
    expected,
  );
  assert.deepEqual(
    report.summaries.map(
      (s: {
        split: string;
        attempts: number;
        hits: number;
        misses: number;
        false_positives: number;
        correct_negatives: number;
        failures: number;
      }) => [
        s.split,
        s.attempts,
        s.hits,
        s.misses,
        s.false_positives,
        s.correct_negatives,
        s.failures,
      ],
    ),
    [
      ["development", 36, 3, 21, 3, 9, 0],
      ["holdout", 24, 6, 0, 0, 18, 0],
    ],
  );
  assert.match(
    out.stdoutText,
    /codex\/development: attempts=36 hits=3 misses=21 false_positives=3 correct_negatives=9 failures=0/,
  );
});

const fleetRoster = [
  { name: "gate", description: "Check readiness." },
  { name: "ops", description: "Handle incidents." },
  { name: "review", description: "Review code." },
];

function fleetRepo(): string {
  const repo = fresh("fleet");
  for (const { name, description } of fleetRoster) {
    const dir = join(repo, "skills", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "SKILL.md"),
      `---\nname: ${name}\ndescription: ${description}\n---\n`,
    );
  }
  const banks = join(repo, ".github", "evals", "skills");
  mkdirSync(banks, { recursive: true });
  writeFileSync(join(banks, "stray.trigger.json"), "unmatched");
  for (const [index, skill] of ["gate", "ops"].entries()) {
    const queries = Array.from({ length: 20 }, (_, i) => ({
      id: `q${i + 1}`,
      query: `Request ${100 * index + i + 1}`,
      should_trigger: i < 6 || (i >= 12 && i < 16),
      split: i < 12 ? "development" : "holdout",
    }));
    writeFileSync(
      join(banks, `${skill}.trigger.json`),
      JSON.stringify({ version: index + 1, queries }),
    );
  }
  return repo;
}

function triggerOutput(lane: string, selection: string): Buffer {
  return lane === "claude"
    ? encodeVendorOutput(lane, JSON.stringify({ selection }), ["--json-schema"])
    : encodeVendorOutput(lane, selection, []);
}

function fleetTransport(
  respond: (
    req: ProviderRequest,
    query: string,
  ) => { answer: string } & Partial<ProviderResult>,
): Transport {
  return async (req) => {
    try {
      const prompt = JSON.parse(readFileSync(req.promptFile, "utf8"));
      if (req.lane === "claude") {
        assert.deepEqual(
          JSON.parse(req.jsonSchema!).properties.selection.enum,
          [...fleetRoster.map(({ name }) => name), "NONE"],
        );
      }
      assert.deepEqual(prompt, {
        roster: fleetRoster,
        query: prompt.query,
        instructions:
          req.lane === "claude"
            ? "Select the single best matching skill for this request. Set selection to its exact roster name, or NONE if no skill applies."
            : "Select the single best matching skill for this request. Return exactly its name, or NONE if no skill applies. Return no explanation or other text.",
      });
      const { answer, ...result } = respond(req, prompt.query);
      writeSync(req.stdout.fd, triggerOutput(req.lane, answer));
      writeSync(req.stderr.fd, prompt.query);
      return {
        stdoutPath: req.stdout.path,
        stderrPath: req.stderr.path,
        exitCode: 0,
        cancelled: false,
        durationMs: 1,
        redactions: [],
        errors: [],
        ...result,
      };
    } finally {
      closeSync(req.stdout.fd);
      closeSync(req.stderr.fd);
    }
  };
}

function fleetEvents(file: string) {
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

type ExpectedRanking = [
  expected: string,
  selected: string,
  collisions: number,
  gate: number[],
  ops: number[],
];

function checkFleetEvidence(
  output: string,
  split: "development" | "holdout",
  total: number,
  rankings: [ExpectedRanking, ExpectedRanking],
  progress?: string,
) {
  const read = (ext: string) =>
    readFileSync(join(output, `trigger-fleet.${ext}`), "utf8");
  const report = JSON.parse(read("json"));
  const markdown = read("md");
  const html = read("html");
  assert.equal(report.version, 1);
  assert.equal(report.split, split);
  assert.equal(report.complete, true);
  assert.equal(report.cancelled, false);
  assert.equal(report.expected_attempts, total);
  assert.equal(report.attempts.length, total);
  assert.deepEqual(report.roster, ["gate", "ops", "review"]);
  assert.deepEqual(report.banks, [
    { skill: "gate", query_set_version: 1 },
    { skill: "ops", query_set_version: 2 },
  ]);
  assert.deepEqual(report.missing_banks, ["review"]);
  for (const text of [markdown, html]) {
    assert.ok(
      text.includes(
        split === "holdout" ? "holdout · Final evaluation only" : "development",
      ),
    );
    assert.ok(
      text.includes(`Complete · ${total} of ${total} attempts recorded`),
    );
    assert.ok(text.includes("Missing banks (1) · review"));
    assert.doesNotMatch(text, /Request \d/);
  }

  assert.equal(report.lanes.length, 2);
  for (const [
    lane,
    [expected, selected, collisions, gate, ops],
  ] of rankings.entries()) {
    const provider = lane === 0 ? "claude" : "codex";
    const model = lane === 0 ? "model-a" : "model-b";
    const attempts = total / 2;
    const rows = [
      {
        skill: "gate",
        selections: gate,
        false_positives: 3,
        correct_negatives: split === "development" ? 15 : 9,
        positive_failures: 0,
        negative_failures: 0,
      },
      {
        skill: "ops",
        selections: ops,
        false_positives: 0,
        correct_negatives: split === "development" ? 18 : 12,
        positive_failures: 0,
        negative_failures: 0,
      },
    ];
    assert.deepEqual(report.lanes[lane], {
      provider,
      requested_model: model,
      attempts,
      expected_attempts: attempts,
      failures: 0,
      collisions: [{ expected, selected, count: collisions }],
      rows,
    });
    const md = markdown.split("\n## ")[lane + 1]!;
    const section = html.split("<section>")[lane + 1]!;
    for (const text of [md, section]) {
      assert.ok(text.includes(`${provider} · ${model}`));
      assert.ok(
        text.includes(
          `${attempts} of ${attempts} attempts recorded · 0 failures · ${collisions} collisions`,
        ),
      );
    }
    for (const [first, ...cells] of [
      [expected, selected, collisions],
      ...rows.map((row) => [row.skill, ...row.selections]),
      ...rows.map((row) => [
        row.skill,
        row.false_positives,
        row.correct_negatives,
        0,
        0,
      ]),
    ]) {
      assert.ok(md.includes(`| ${first} | ${cells.join(" | ")} |`));
      assert.ok(
        section.includes(
          `<th scope="row">${first}</th><td>${cells.join("</td><td>")}</td>`,
        ),
      );
    }
  }
  const start = split === "development" ? 1 : 13;
  const count = split === "development" ? 12 : 8;
  const scenarios = ["gate", "ops"].flatMap((skill) =>
    Array.from({ length: count }, (_, i) => `${skill}/q${start + i}`),
  );
  const identities: string[] = [];
  let index = 0;

  for (const provider of ["claude", "codex"] as const) {
    for (const [i, scenario] of scenarios.entries()) {
      const bank = i < count ? 1 : 2;
      const position = start + (i % count);
      for (const attempt of [1, 2, 3]) {
        const record = report.attempts[index++];
        const dir = `${provider}/bank-${bank}/query-${position}/attempt-${attempt}`;
        assert.equal(record.provider, provider);
        assert.equal(record.split, split);
        assert.equal(`${record.skill}/${record.query_id}`, scenario);
        assert.equal(record.attempt, attempt);
        assert.equal(record.stdout_path, `${dir}/stdout.txt`);
        assert.equal(record.stderr_path, `${dir}/stderr.txt`);
        assert.deepEqual(
          readFileSync(join(output, record.stdout_path)),
          triggerOutput(provider, record.observed_selection),
        );
        assert.equal(
          readFileSync(join(output, record.stderr_path), "utf8"),
          `Request ${100 * (bank - 1) + position}`,
        );
        identities.push(`${provider}/${scenario}/${attempt}`);
      }
    }
  }
  if (progress) checkFleetProgress(progress, scenarios, identities);
}

function checkFleetProgress(
  progress: string,
  scenarios: string[],
  identities: string[],
) {
  const events = fleetEvents(progress);
  assert.equal(events[0].event, "run.start");
  assert.equal("skill" in events[0], false);
  assert.deepEqual(events[0].scenarios, scenarios);
  assert.deepEqual(events[0].configurations, ["trigger"]);
  for (const name of ["lane.start", "lane.end"]) {
    const lanes = events.filter((e) => e.event === name);
    assert.deepEqual(
      lanes.map((e) => `${e.lane}/${e.scenario}/${e.attempt}`).sort(),
      identities.sort(),
    );
    assert.ok(
      lanes.every(
        (e) =>
          e.configuration === "trigger" &&
          (name === "lane.start" || e.outcome === "ok"),
      ),
    );
  }
  assert.equal(events.at(-1).event, "run.end");
  assert.equal(events.at(-1).exit, 0);
  assert.equal(events.at(-1).outcome, "ok");
}

test("fleet keeps rankings, evidence and progress separate by bank, lane and split", async () => {
  const repo = fleetRepo();
  const home = fresh("fleet-home");
  const progress = fresh("fleet-progress");
  const args = [
    "--fleet",
    "--repo",
    repo,
    "--claude",
    "model-a",
    "--codex",
    "model-b",
    "--codex-effort",
    "high",
    "--timeout",
    "10s",
  ];
  const deps = {
    lookup: (name: string) => `fake-${name}`,
    transport: fleetTransport((req, query) => {
      assert.equal(req.executable, `fake-${req.lane}`);
      assert.equal(req.model, req.lane === "claude" ? "model-a" : "model-b");
      assert.equal(req.effort, req.lane === "claude" ? undefined : "high");
      assert.equal(req.timeoutMs, 10000);
      const n = Number(query.split(" ")[1]);
      if (req.lane === "claude") {
        if (n === 1)
          return {
            answer: req.packetDir.endsWith(join("attempt-3", "work"))
              ? "NONE"
              : "ops",
          };
        if (n === 113) return { answer: "gate" };
      } else if ([101, 102, 13, 14, 15].includes(n))
        return { answer: "review" };
      if (n === 7 || n === 17) return { answer: "gate" };
      const position = n % 100;
      if (position <= 6 || (position >= 13 && position <= 16))
        return { answer: n < 100 ? "gate" : "ops" };
      return { answer: "NONE" };
    }),
  };
  const development = io(box.root, { AGENTICS_EVALS_HOME: home });
  assert.equal(
    await runTrigger([...args, "--progress", progress], development, deps),
    0,
    development.stderrText,
  );
  const [announcement, ...lines] = development.stdoutText.split("\n");
  assert.match(announcement!, /^out: .*\d{8}T\d{6}Z-trigger$/);
  const devOutput = announcement!.slice(5);
  assert.equal(dirname(devOutput), join(home, "fleet", "development"));
  assert.deepEqual(lines, [
    "claude/development: banks=2 missing=1 attempts=72 expected=72 failures=0 collisions=2",
    "codex/development: banks=2 missing=1 attempts=72 expected=72 failures=0 collisions=6",
    "",
  ]);
  const holdout = io(box.root);
  const holdOutput = fresh("holdout");
  assert.equal(
    await runTrigger(
      [...args, "--split", "holdout", "--output", holdOutput],
      holdout,
      deps,
    ),
    0,
    holdout.stderrText,
  );
  assert.equal(
    holdout.stdoutText,
    "claude/holdout: banks=2 missing=1 attempts=48 expected=48 failures=0 collisions=3\n" +
      "codex/holdout: banks=2 missing=1 attempts=48 expected=48 failures=0 collisions=9\n",
  );

  checkFleetEvidence(
    devOutput,
    "development",
    144,
    [
      ["gate", "ops", 2, [15, 2, 0, 1], [0, 18, 0, 0]],
      ["ops", "review", 6, [18, 0, 0, 0], [0, 12, 6, 0]],
    ],
    progress,
  );
  checkFleetEvidence(holdOutput, "holdout", 96, [
    ["ops", "gate", 3, [12, 0, 0, 0], [3, 9, 0, 0]],
    ["gate", "review", 9, [3, 0, 9, 0], [0, 12, 0, 0]],
  ]);

  // Invert only the synthetic holdout labels, preserving both classes and the positive count.
  for (const skill of ["gate", "ops"]) {
    const file = join(
      repo,
      ".github",
      "evals",
      "skills",
      `${skill}.trigger.json`,
    );
    const bank = JSON.parse(readFileSync(file, "utf8"));
    for (const q of bank.queries)
      if (q.split === "holdout") q.should_trigger = !q.should_trigger;
    writeFileSync(file, JSON.stringify(bank));
  }
  const repeat = io(box.root);
  const repeated = fresh("repeated");
  assert.equal(
    await runTrigger(
      [...args, "--out", repeated, "--scenario-concurrency", "1"],
      repeat,
      deps,
    ),
    0,
    repeat.stderrText,
  );
  assert.equal(repeat.stdoutText, lines.join("\n"));
  for (const name of [
    "trigger-fleet.json",
    "trigger-fleet.md",
    "trigger-fleet.html",
  ])
    assert.deepEqual(
      readFileSync(join(repeated, name)),
      readFileSync(join(devOutput, name)),
    );
});

test("fleet refuses invalid arguments, banks and existing output before progress or lookup", async () => {
  const repo = fleetRepo();
  const home = fresh("refusals");
  const progress = fresh("progress");
  const output = fresh("existing");
  mkdirSync(output);
  const keep = join(output, "trigger-fleet.json");
  writeFileSync(keep, "previous");
  writeFileSync(
    join(repo, ".github", "evals", "skills", "ops.trigger.json"),
    "{}",
  );
  const calls: string[] = [];
  for (const [flags, exit, diagnostic] of [
    [
      ["--fleet", "--skill", "gate"],
      2,
      "--fleet and --skill are mutually exclusive",
    ],
    [["--skill", "gate", "--split", "holdout"], 2, "--split requires --fleet"],
    [
      ["--fleet", "--split", "both"],
      2,
      "--split must be development or holdout",
    ],
    [
      ["--fleet", "--out", output],
      3,
      `cycle output must be absent or empty: ${output}`,
    ],
    [
      ["--fleet"],
      3,
      ".github/evals/skills/ops.trigger.json: trigger query version must be a positive integer",
    ],
  ] as const) {
    const out = io(box.root, { AGENTICS_EVALS_HOME: home });
    const code = await runTrigger(
      ["--repo", repo, "--claude", "m", "--progress", progress, ...flags],
      out,
      {
        lookup(name) {
          calls.push(name);
          throw new Error("unexpected lookup");
        },
        transport: async () => {
          calls.push("launch");
          throw new Error("unexpected launch");
        },
      },
    );
    assert.equal(code, exit, out.stderrText);
    assert.equal(out.stderrText, `evals trigger: ${diagnostic}\n`);
    assert.deepEqual(calls, []);
    assert.ok(!existsSync(progress));
    if (exit === 2) assert.ok(!existsSync(home));
    if (flags.length === 1) {
      assert.match(out.stdoutText, /^out: .*-trigger\n$/);
      assert.ok(!existsSync(out.stdoutText.trim().slice(5)));
    } else assert.equal(out.stdoutText, "");
  }
  assert.equal(readFileSync(keep, "utf8"), "previous");
});

test("fleet ends progress without attempts on lookup or exclusive reservation failure", async () => {
  const repo = fleetRepo();
  for (const missing of [true, false]) {
    const output = fresh("reserve");
    const progress = fresh("progress");
    const out = io(box.root);
    const keep = join(output, "trigger-fleet.md");
    let launches = 0;
    const code = await runTrigger(
      [
        "--repo",
        repo,
        "--fleet",
        "--claude",
        "m",
        "--out",
        output,
        "--progress",
        progress,
      ],
      out,
      {
        lookup(name) {
          if (missing) throw new Error("not found");
          // Another writer arrives after preflight.
          mkdirSync(output);
          writeFileSync(keep, "previous");
          return name;
        },
        transport: fleetTransport(() => {
          launches++;
          return { answer: "NONE" };
        }),
      },
    );
    assert.equal(code, missing ? 3 : 1, out.stderrText);
    assert.equal(launches, 0);
    assert.equal(out.stdoutText, "");
    const events = fleetEvents(progress);
    assert.deepEqual(
      events.map((e) => e.event),
      ["run.start", "run.end"],
    );
    assert.equal(events[1].outcome, "process");
    assert.equal(events[1].exit, code);
    if (missing) {
      assert.equal(
        out.stderrText,
        "evals trigger: find claude executable: not found\n",
      );
      assert.ok(!existsSync(output));
    } else {
      assert.equal(events[1].failureKind, "io");
      assert.ok(out.stderrText.includes(`open ${keep}`), out.stderrText);
      assert.equal(readFileSync(keep, "utf8"), "previous");
    }
  }
});

test("fleet retains failed attempts, reports the first failure and stops only on cancellation", async () => {
  const repo = fleetRepo();
  for (const cancel of [false, true]) {
    const output = fresh("failed");
    const progress = fresh("progress");
    const out = io(box.root);
    const controller = new AbortController();
    let calls = 0;
    const code = await runTrigger(
      [
        "--repo",
        repo,
        "--fleet",
        "--split",
        "holdout",
        "--claude",
        "m",
        "--out",
        output,
        "--scenario-concurrency",
        "1",
        "--progress",
        progress,
      ],
      { ...out, signal: controller.signal },
      {
        lookup: (name) => name,
        transport: fleetTransport(() => {
          if (++calls === 1) {
            if (cancel) controller.abort();
            return {
              answer: "",
              exitCode: null,
              errors: [new Error("provider interrupted")],
              ...(cancel
                ? { cancelled: true }
                : { failure: "transport" as const }),
            };
          }
          return { answer: calls === 2 ? "invalid" : "NONE" };
        }),
      },
    );
    assert.equal(code, 1);
    const recorded = cancel ? 1 : 48;
    const failures = cancel ? 1 : 2;
    assert.equal(calls, recorded);
    assert.equal(
      out.stdoutText,
      `claude/holdout: banks=2 missing=1 attempts=${recorded} expected=48 failures=${failures} collisions=0\n`,
    );
    assert.match(
      out.stderrText,
      /^evals trigger: claude\/gate\/q13\/1: provider interrupted\n/,
    );
    if (!cancel)
      assert.match(
        out.stderrText,
        /claude\/gate\/q13\/2: expected exactly one roster skill name or NONE/,
      );
    const events = fleetEvents(progress);
    const ends = events.filter((e) => e.event === "lane.end");
    assert.equal(ends.length, recorded);
    assert.equal(ends[0].failureKind, cancel ? "cancelled" : "transport");
    if (!cancel) assert.equal(ends[1].failureKind, "process");
    const end = events.at(-1);
    assert.equal(end.event, "run.end");
    assert.equal(end.exit, 1);
    assert.equal(end.outcome, cancel ? "process" : "transport");
    assert.equal(end.failureKind, cancel ? "cancelled" : "transport");
    const report = JSON.parse(
      readFileSync(join(output, "trigger-fleet.json"), "utf8"),
    );
    assert.equal(report.complete, !cancel);
    assert.equal(report.cancelled, cancel);
    assert.equal(report.attempts.length, recorded);
    assert.equal(report.lanes[0].rows[0].positive_failures, failures);
    assert.deepEqual(report.lanes[0].collisions, []);
    for (const record of report.attempts.slice(0, failures)) {
      assert.equal(record.outcome, "failed");
      assert.equal(record.observed_selection, "");
      assert.equal(
        readFileSync(join(output, record.stderr_path), "utf8"),
        "Request 13",
      );
    }
    for (const ext of ["md", "html"]) {
      const text = readFileSync(join(output, `trigger-fleet.${ext}`), "utf8");
      assert.ok(
        text.includes(
          cancel ? "Cancelled · Incomplete · 1 of 48" : "Complete · 48 of 48",
        ),
      );
      assert.ok(
        text.includes(
          cancel ? "1 failure · 0 collisions" : "2 failures · 0 collisions",
        ),
      );
      assert.ok(text.includes("No collisions recorded."));
    }
  }
});

test("fleet publication failure exits 1 after successful attempts and keeps sibling reports", async () => {
  const output = fresh("publication");
  const progress = fresh("progress");
  const out = io(box.root);
  const code = await runTrigger(
    [
      "--repo",
      fleetRepo(),
      "--fleet",
      "--split",
      "holdout",
      "--claude",
      "m",
      "--out",
      output,
      "--progress",
      progress,
    ],
    out,
    {
      lookup: (name) => name,
      transport: fleetTransport(() => ({ answer: "NONE" })),
      fleetWriter: {
        write(fd, text) {
          if (text.startsWith("# Fleet")) throw new Error("disk full");
          writeFileSync(fd, text);
        },
        close: closeSync,
      },
    },
  );
  assert.equal(code, 1);
  assert.equal(
    out.stderrText,
    `evals trigger: write ${join(output, "trigger-fleet.md")}: disk full\n`,
  );
  assert.equal(
    out.stdoutText,
    "claude/holdout: banks=2 missing=1 attempts=48 expected=48 failures=0 collisions=0\n",
  );
  const end = fleetEvents(progress).at(-1);
  assert.equal(end.event, "run.end");
  assert.equal(end.exit, 1);
  assert.equal(end.outcome, "process");
  assert.equal(end.failureKind, "io");
  assert.equal(
    JSON.parse(readFileSync(join(output, "trigger-fleet.json"), "utf8"))
      .complete,
    true,
  );
  assert.match(
    readFileSync(join(output, "trigger-fleet.html"), "utf8"),
    /48 of 48 attempts recorded/,
  );
});

// oracle: TestTriggerFailedAttempts (failure)
test(
  "every failing attempt exits 1 with a complete results file",
  slow,
  async () => {
    const output = fresh("fail-all");
    const sandbox = createSandbox();
    sandboxes.push(sandbox);
    await withShims(
      { lanes: ["claude"], mode: "fail-all", scenarioTimeoutMs: slow.timeout },
      sandbox,
      async (service) => {
        const out = io(box.root, service.env!);
        assert.equal(
          await run(
            [
              "--repo",
              fixture.repo,
              "--skill",
              fixture.skill,
              "--claude",
              "m",
              "--out",
              output,
              "--timeout",
              attemptTimeout,
            ],
            out,
          ),
          1,
        );
        const lines = out.stdoutText.split("\n");
        assert.equal(
          lines[0],
          "claude/development: attempts=36 hits=0 misses=0 false_positives=0 correct_negatives=0 failures=36 trigger_rate=0.0000 false_positive_rate=0.0000 misses_detail=[] false_positive_details=[]",
        );
        assert.equal(
          lines[1],
          "claude/holdout: attempts=24 hits=0 misses=0 false_positives=0 correct_negatives=0 failures=24 trigger_rate=0.0000 false_positive_rate=0.0000 misses_detail=[] false_positive_details=[]",
        );
        assert.equal(lines.length, 3);
        const results = JSON.parse(
          readFileSync(join(output, "trigger-results.json"), "utf8"),
        );
        assert.equal(results.attempts.length, 60);
        const expected = results.attempts.map(
          (a: { query_id: string; attempt: number; stderr_path: string }) =>
            `claude/${a.query_id}/${a.attempt}: exit code 1 (stderr: ${join(output, a.stderr_path)}): managed command wait failed\nexit status 1`,
        );
        assert.equal(out.stderrText, `evals trigger: ${expected.join("\n")}\n`);
        assert.equal(results.complete, true);
      },
    );
  },
);

// oracle: TestTriggerCLIInterruptedEvidence
// oracle: TestTriggerProductionInterrupt (the interrupt reaches the run as its aborted signal)
test("negative: an interrupt during the first attempt records it as failed and launches no other", async () => {
  const output = fresh("interrupted");
  const out = got();
  const interrupt = new AbortController();
  let calls = 0;
  const code = await runTrigger(
    [
      "--repo",
      fixture.repo,
      "--skill",
      fixture.skill,
      "--codex",
      "fake",
      "--scenario-concurrency",
      "1",
      "--out",
      output,
    ],
    { ...out, signal: interrupt.signal },
    {
      lookup: (name) => `/bin/${name}`,
      transport: async (req) => {
        calls++;
        writeSync(req.stderr.fd, "provider started\n");
        interrupt.abort(new Error("interrupt signal received"));
        closeSync(req.stdout.fd);
        closeSync(req.stderr.fd);
        return {
          stdoutPath: req.stdout.path,
          stderrPath: req.stderr.path,
          exitCode: null,
          cancelled: true,
          durationMs: 1,
          redactions: [],
          errors: [new Error("context canceled")],
        };
      },
    },
  );
  assert.notEqual(code, 0);
  assert.equal(calls, 1);
  const report = JSON.parse(
    readFileSync(join(output, "trigger-results.json"), "utf8"),
  );
  assert.equal(report.complete, false);
  assert.equal(report.attempts.length, 1);
  const [attempt] = report.attempts;
  assert.equal(attempt.outcome, "failed");
  assert.notEqual(attempt.error, "");
  for (const path of [attempt.stdout_path, attempt.stderr_path])
    assert.ok(existsSync(join(output, path)), path);
  assert.equal(
    readFileSync(join(output, attempt.stderr_path), "utf8"),
    "provider started\n",
  );
  assert.ok(
    !existsSync(join(output, dirname(attempt.stdout_path), "..", "attempt-2")),
    "launched after interrupt",
  );
});

test("trigger forwards subject effort flags and refuses grader effort flags", async () => {
  const refused = got();
  const refusedCode = await runTrigger(
    [
      "--repo",
      fixture.repo,
      "--skill",
      fixture.skill,
      "--claude",
      "m",
      "--claude-grader-effort",
      "high",
      "--out",
      fresh("trigger-grader-effort"),
    ],
    refused,
    {
      lookup: (name) => `/bin/${name}`,
      transport: async () => {
        throw new Error("should not launch");
      },
    },
  );
  assert.equal(refusedCode, 2);
  assert.equal(
    refused.stderrText,
    "evals trigger: --claude-grader-effort is unsupported by trigger\n",
  );

  const output = fresh("trigger-effort");
  const out = got();
  const interrupt = new AbortController();
  let seenEffort: string | undefined;
  await runTrigger(
    [
      "--repo",
      fixture.repo,
      "--skill",
      fixture.skill,
      "--codex",
      "fake",
      "--codex-effort",
      "high",
      "--scenario-concurrency",
      "1",
      "--out",
      output,
    ],
    { ...out, signal: interrupt.signal },
    {
      lookup: (name) => `/bin/${name}`,
      transport: async (req) => {
        seenEffort = req.effort;
        interrupt.abort(new Error("stop after first"));
        closeSync(req.stdout.fd);
        closeSync(req.stderr.fd);
        return {
          stdoutPath: req.stdout.path,
          stderrPath: req.stderr.path,
          exitCode: null,
          cancelled: true,
          durationMs: 1,
          redactions: [],
          errors: [new Error("context canceled")],
        };
      },
    },
  );
  assert.equal(seenEffort, "high");
});
