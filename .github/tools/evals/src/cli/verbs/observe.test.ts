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
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createSandbox, type Sandbox } from "../../compare/fixture.ts";
import {
  writeObserveFixture,
  type ObserveFixture,
} from "../../compare/observe/fixture.ts";
import { recordedPidCensus } from "../../compare/provider/census.ts";
import {
  shimServices,
  type ShimServicesOptions,
} from "../../compare/provider/shim-services.ts";
import type { ScenarioService } from "../../compare/scenario.ts";
import { readShimRecords } from "../../compare/shims/records.ts";
import { ownerUnavailable } from "../../compare/testing/owner.ts";
import { fakeIo, type FakeIo } from "../testing/fake-io.ts";
import { run } from "./observe.ts";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const responder = fileURLToPath(
  new URL("../../compare/observe/responder.ts", import.meta.url),
);
const windows = process.platform === "win32";
const requirement =
  "evals observe: require --packet, --case, --output, valid configuration and positive timeout\n";
const complete =
  "claude: observed evidence complete (quality requires review)\n";
const exists = windows
  ? "Cannot create a file when that file already exists."
  : "file exists";
const absent = windows
  ? "The system cannot find the file specified."
  : "no such file or directory";
const setupFiles = [
  "observation.bank.md",
  "observation.case.json",
  "observation.inputs.json",
  "observation.rubric.md",
];

const sandboxes: Sandbox[] = [];
after(() => {
  for (const sandbox of sandboxes) sandbox.dispose();
});

/** A sandbox that is its own repository root and holds the observe fixture. */
function fixtureBox(): { box: Sandbox; fixture: ObserveFixture } {
  const box = createSandbox();
  sandboxes.push(box);
  box.write(".claude-plugin/plugin.json", "{}\n");
  return { box, fixture: writeObserveFixture(box.root) };
}

type Identity = { pid: number; creationTime: string | number | bigint };

async function liveRecorded(pids: number[]): Promise<Identity[]> {
  if (!pids.length) return [];
  const census = await recordedPidCensus([...new Set(pids)], {
    scope: "observe-verb-test",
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

// Three or four provider stages; on Windows every storage operation starts a
// helper process, which puts one stage near a minute.
const launchesFast = !windows || Boolean(process.env.AGENTICS_EVALS_SLOW);
const budgetMs = windows ? 600_000 : 300_000;
const slow = {
  timeout: budgetMs + 180_000,
  skip:
    ownerUnavailable ||
    (!launchesFast &&
      "an observed run takes minutes on Windows (AGENTICS_EVALS_SLOW=1)"),
};

// One lookup-only shim pair serves every case that stops before a launch.
let lookupBox: Sandbox;
let fixture: ObserveFixture;
let lookupService: ScenarioService;
let lookupDone: Promise<{ shims: string }>;
let releaseLookup: () => void;
before(async () => {
  ({ box: lookupBox, fixture } = fixtureBox());
  let started!: (service: ScenarioService) => void;
  const ready = new Promise<ScenarioService>((resolve) => (started = resolve));
  const held = new Promise<void>((resolve) => (releaseLookup = resolve));
  lookupDone = withShims(
    // It stays installed while every other case runs, so its observation
    // window spans the whole file.
    { lanes: ["claude", "codex"], scenarioTimeoutMs: 6 * slow.timeout },
    lookupBox,
    async (service) => {
      started(service);
      await held;
    },
  );
  // A refused setup (a real provider CLI beside node or git) rejects
  // lookupDone before the callback runs, so awaiting ready alone would hang.
  lookupService = await Promise.race([
    ready,
    lookupDone.then(() => {
      throw new Error("the lookup shims ended before they started");
    }),
  ]);
});
after(async () => {
  releaseLookup();
  const { shims } = await lookupDone;
  assert.deepEqual(JSON.parse(shims).shims, [], "no setup case launched");
});

/** The fixture arguments with `--output` at `name` under the lookup root. */
function args(name: string, ...rest: string[]): string[] {
  return [
    "--packet",
    fixture.packet,
    "--case",
    fixture.caseV1,
    "--output",
    join(lookupBox.root, name),
    ...rest,
  ];
}

/** Writes a variant of a fixture case beside it and returns its path. */
function caseVariant(
  name: string,
  from: string,
  change: (c: Record<string, unknown>) => void,
): string {
  const c = JSON.parse(readFileSync(from, "utf8"));
  change(c);
  const path = join(lookupBox.root, name);
  writeFileSync(path, JSON.stringify(c));
  return path;
}

test("-h prints the flag usage and exits 0", async () => {
  const got = io(lookupBox.root);
  assert.equal(await run(["-h"], got), 0);
  assert.equal(got.stderrText, "");
  assert.ok(
    got.stdoutText.startsWith("Usage of evals observe:\n"),
    got.stdoutText,
  );
  for (const usage of [
    "captured configuration packet",
    "independently authored case JSON (version 1 or 2)",
    "new scenario result directory",
    'with_skill, old_skill, or without_skill (default "with_skill")',
    "timeout per subject turn and grader (default 15m0s)",
    "Claude model",
    "Codex model",
    "Copilot model",
  ])
    assert.ok(got.stdoutText.includes(usage), usage);
});

// oracle: TestObserveUsageContract (unknown flag)
test("negative: an unknown flag is a flag error without the verb prefix", async () => {
  const got = io(lookupBox.root);
  assert.equal(await run(["--bogus"], got), 2);
  assert.ok(
    got.stderrText.startsWith(
      "flag provided but not defined: -bogus\nUsage of evals observe:\n",
    ),
    got.stderrText,
  );
  assert.ok(!got.stderrText.includes("evals observe: "), got.stderrText);
  assert.equal(got.stdoutText, "");
});

test("negative: an unparsable --timeout is a flag error", async () => {
  const got = io(lookupBox.root);
  assert.equal(await run(args("abc-out", "--timeout", "abc"), got), 2);
  assert.ok(
    got.stderrText.startsWith(
      'invalid value "abc" for flag -timeout: parse error\nUsage of evals observe:\n',
    ),
    got.stderrText,
  );
  assert.ok(!existsSync(join(lookupBox.root, "abc-out")));
});

test("the last --timeout wins", async () => {
  const got = io(lookupBox.root);
  // A repeated flag is accepted, so the refusal is the selection, not the flag.
  assert.equal(
    await run(args("twice-out", "--timeout", "0s", "--timeout", "5s"), got),
    2,
  );
  assert.equal(got.stderrText, "evals observe: select at least one provider\n");
  const reversed = io(lookupBox.root);
  assert.equal(
    await run(
      args("twice-out", "--timeout", "5s", "--timeout", "0s"),
      reversed,
    ),
    2,
  );
  assert.equal(reversed.stderrText, requirement);
});

for (const [name, argv] of [
  ["a positional argument", (o: string) => [...args(o, "--claude", "m"), "x"]],
  ["a missing --packet", (o: string) => args(o, "--claude", "m").slice(2)],
  [
    "a missing --case",
    (o: string) => {
      const all = args(o, "--claude", "m");
      return [...all.slice(0, 2), ...all.slice(4)];
    },
  ],
  [
    "a missing --output",
    (o: string) => {
      const all = args(o, "--claude", "m");
      return [...all.slice(0, 4), ...all.slice(6)];
    },
  ],
  [
    "an unknown configuration",
    (o: string) => args(o, "--claude", "m", "--configuration", "bogus"),
  ],
  [
    "an empty configuration",
    (o: string) => args(o, "--claude", "m", "--configuration", ""),
  ],
  ["--timeout 0s", (o: string) => args(o, "--claude", "m", "--timeout", "0s")],
  [
    "a negative --timeout",
    (o: string) => args(o, "--claude", "m", "--timeout", "-1s"),
  ],
] as const)
  // oracle: TestObserveUsageContract (missing flag, zero timeout, bad configuration, positional)
  test(`negative: ${name} gives the requirement message`, async () => {
    const got = io(lookupBox.root, lookupService.env);
    assert.equal(await run(argv("required-out"), got), 2);
    assert.equal(got.stderrText, requirement);
    assert.equal(got.stdoutText, "");
    assert.ok(!existsSync(join(lookupBox.root, "required-out")));
  });

// oracle: TestObserveResolvesRelativePathsAgainstRepoRoot (escape)
test("negative: a relative path escaping the repository is refused", async () => {
  const got = io(lookupBox.root, lookupService.env);
  const code = await run(
    [
      "--packet",
      "../outside",
      "--case",
      fixture.caseV1,
      "--output",
      "escape-out",
      "--claude",
      "m",
    ],
    got,
  );
  assert.equal(code, 2);
  assert.equal(
    got.stderrText,
    `evals observe: --packet "../outside" resolves outside the repository root ${lookupBox.root}: ${join(dirname(lookupBox.root), "outside")}\n`,
  );
  assert.ok(!existsSync(join(lookupBox.root, "escape-out")));
});

test("negative: a missing packet directory is refused", async () => {
  const packet = join(lookupBox.root, "no-packet");
  const got = io(lookupBox.root, lookupService.env);
  const code = await run(
    [
      "--packet",
      packet,
      "--case",
      fixture.caseV1,
      "--output",
      join(lookupBox.root, "no-packet-out"),
      "--claude",
      "m",
    ],
    got,
  );
  assert.equal(code, 2);
  assert.equal(got.stderrText, `evals observe: open ${packet}: ${absent}\n`);
  assert.ok(!existsSync(join(lookupBox.root, "no-packet-out")));
});

test("negative: a missing case names the open twice", async () => {
  const missing = join(lookupBox.root, "no-case.json");
  const got = io(lookupBox.root, lookupService.env);
  const code = await run(
    [
      "--packet",
      fixture.packet,
      "--case",
      missing,
      "--output",
      join(lookupBox.root, "no-case-out"),
      "--claude",
      "m",
    ],
    got,
  );
  assert.equal(code, 2);
  assert.equal(
    got.stderrText,
    `evals observe: open ${missing}: open ${missing}: ${absent}\n`,
  );
});

test("negative: a case with an unknown field is refused before the bank is read", async () => {
  const extra = caseVariant("case-extra.json", fixture.caseV1, (c) => {
    c.surprise = true;
  });
  const empty = join(lookupBox.root, "empty-packet");
  mkdirSync(empty);
  const got = io(lookupBox.root, lookupService.env);
  const code = await run(
    [
      "--packet",
      // No bank anywhere: a decode that came second would name the bank.
      empty,
      "--case",
      extra,
      "--output",
      join(lookupBox.root, "extra-out"),
      "--claude",
      "m",
    ],
    got,
  );
  assert.equal(code, 2);
  assert.equal(
    got.stderrText,
    'evals observe: json: unknown field "surprise"\n',
  );
});

test("negative: a standalone packet with an unsupported asset is refused", async () => {
  const odd = caseVariant("case-odd.json", fixture.caseV1, (c) => {
    c.asset = "docs/SKILL.md";
  });
  const standalone = join(lookupBox.root, "bankless");
  mkdirSync(standalone);
  const got = io(lookupBox.root, lookupService.env);
  const code = await run(
    [
      "--packet",
      standalone,
      "--case",
      odd,
      "--output",
      join(lookupBox.root, "odd-out"),
      "--claude",
      "m",
    ],
    got,
  );
  assert.equal(code, 2);
  assert.equal(
    got.stderrText,
    "evals observe: invalid standalone observation asset\n",
  );
});

// oracle: TestObserveArtifactPreflight (other provider)
test("negative: a version-2 case is refused for Claude and for Copilot", async () => {
  for (const lane of ["--claude", "--copilot"]) {
    const output = join(lookupBox.root, "v2-out");
    const got = io(lookupBox.root, lookupService.env);
    const code = await run(
      [
        "--packet",
        fixture.packet,
        "--case",
        fixture.caseV2,
        "--output",
        output,
        "--codex",
        "m",
        lane,
        "m",
      ],
      got,
    );
    assert.equal(code, 2, lane);
    assert.equal(
      got.stderrText,
      "evals observe: observation version 2 supports Codex only\n",
      lane,
    );
    assert.ok(!existsSync(output), lane);
  }
});

test("a version-2 case with Codex alone passes the version check", async () => {
  const output = join(lookupBox.root, "v2-codex-out");
  mkdirSync(output);
  const got = io(lookupBox.root, lookupService.env);
  const code = await run(
    [
      "--packet",
      fixture.packet,
      "--case",
      fixture.caseV2,
      "--output",
      output,
      "--codex",
      "m",
    ],
    got,
  );
  assert.equal(code, 2);
  assert.equal(got.stderrText, `evals observe: mkdir ${output}: ${exists}\n`);
});

test("negative: an input the packet lacks is refused", async () => {
  const more = caseVariant("case-more.json", fixture.caseV1, (c) => {
    c.files = ["skills/x/SKILL.md", "notes/absent.md"];
  });
  const got = io(lookupBox.root, lookupService.env);
  const code = await run(
    [
      "--packet",
      fixture.packet,
      "--case",
      more,
      "--output",
      join(lookupBox.root, "more-out"),
      "--claude",
      "m",
    ],
    got,
  );
  assert.equal(code, 2);
  assert.ok(
    got.stderrText.startsWith("evals observe: subject input notes/absent.md: "),
    got.stderrText,
  );
  assert.ok(!existsSync(join(lookupBox.root, "more-out")));
});

// oracle: TestObserveArtifactPreflight (absent source)
test("negative: an artifact source the configuration withholds is refused", async () => {
  lookupBox.write("packet/skills/x/template.txt", "template\n");
  const owned = caseVariant("case-owned.json", fixture.caseV2, (c) => {
    c.files = ["skills/x/SKILL.md", "skills/x/template.txt"];
    (c.artifacts as { source: string }[])[0]!.source = "skills/x/template.txt";
  });
  const got = io(lookupBox.root, lookupService.env);
  const code = await run(
    [
      "--packet",
      fixture.packet,
      "--case",
      owned,
      "--output",
      join(lookupBox.root, "owned-out"),
      "--codex",
      "m",
      "--configuration",
      "without_skill",
    ],
    got,
  );
  assert.equal(code, 2);
  assert.equal(
    got.stderrText,
    "evals observe: observation artifact source unavailable in configuration\n",
  );
  assert.ok(!existsSync(join(lookupBox.root, "owned-out")));
});

test("negative: no provider flag selects nothing", async () => {
  const got = io(lookupBox.root, lookupService.env);
  assert.equal(await run(args("none-out"), got), 2);
  assert.equal(got.stderrText, "evals observe: select at least one provider\n");
  assert.ok(!existsSync(join(lookupBox.root, "none-out")));
});

test("negative: a provider missing from PATH is refused with the lookup error", async () => {
  const bare = join(lookupBox.root, "bare-bin");
  mkdirSync(bare);
  const got = io(lookupBox.root, { PATH: bare });
  assert.equal(await run(args("codex-out", "--codex", "m"), got), 2);
  assert.equal(
    got.stderrText,
    `evals observe: exec: "codex": executable file not found in ${windows ? "%PATH%" : "$PATH"}\n`,
  );
  assert.ok(!existsSync(join(lookupBox.root, "codex-out")));
});

// oracle: TestObserveWarnsAboutUnredactableShortSecret
// oracle: TestObserveActualProcessSequence (a rerun into the same output is refused)
test("negative: an existing --output is refused after the short-credential warning", async () => {
  const output = join(lookupBox.root, "taken-out");
  mkdirSync(output);
  const got = io(lookupBox.root, {
    ...lookupService.env,
    ANTHROPIC_API_KEY: "zQ!7",
  });
  assert.equal(await run(args("taken-out", "--claude", "m"), got), 2);
  assert.equal(
    got.stderrText,
    "evals observe: claude: ANTHROPIC_API_KEY shorter than 8 bytes; forwarded and not redacted from retained evidence\n" +
      `evals observe: mkdir ${output}: ${exists}\n`,
  );
  assert.ok(!got.stderrText.includes("zQ!7"));
  assert.equal(got.stdoutText, "");
  // Nothing is published into a directory this run did not create.
  assert.deepEqual(readdirSync(output), []);
});

test("negative: a credential of eight bytes gets no warning", async () => {
  const output = join(lookupBox.root, "long-key-out");
  mkdirSync(output);
  const got = io(lookupBox.root, {
    ...lookupService.env,
    ANTHROPIC_API_KEY: "zQ!7zQ!7",
  });
  assert.equal(await run(args("long-key-out", "--claude", "m"), got), 2);
  assert.equal(got.stderrText, `evals observe: mkdir ${output}: ${exists}\n`);
});

test("negative: an --output whose parent is missing is not created", async () => {
  const output = join(lookupBox.root, "no-parent", "out");
  const got = io(lookupBox.root, lookupService.env);
  const code = await run(
    [
      "--packet",
      fixture.packet,
      "--case",
      fixture.caseV1,
      "--output",
      output,
      "--claude",
      "m",
    ],
    got,
  );
  assert.equal(code, 2);
  assert.equal(
    got.stderrText,
    `evals observe: mkdir ${output}: ${windows ? "The system cannot find the path specified." : absent}\n`,
  );
  assert.ok(!existsSync(dirname(output)));
});

test("negative: inputs over the retained evidence limit are refused", async () => {
  // 12.1 MiB is under the per-file limit and over 16 MiB once base64 encoded.
  lookupBox.write("packet/notes/large.bin", Buffer.alloc(12_687_770, 0x61));
  const large = caseVariant("case-large.json", fixture.caseV1, (c) => {
    c.files = ["skills/x/SKILL.md", "notes/large.bin"];
  });
  const got = io(lookupBox.root, lookupService.env);
  const code = await run(
    [
      "--packet",
      fixture.packet,
      "--case",
      large,
      "--output",
      join(lookupBox.root, "large-out"),
      "--claude",
      "m",
    ],
    got,
  );
  assert.equal(code, 2);
  assert.equal(
    got.stderrText,
    "evals observe: observation inputs exceed retained evidence limit\n",
  );
  assert.ok(!existsSync(join(lookupBox.root, "large-out")));
});

/** Runs the verb with a signal that ended before it started. */
async function cancelled(
  cwd: string,
  argv: string[],
): Promise<{ code: number; got: FakeIo }> {
  const got = io(cwd, lookupService.env);
  got.signal = AbortSignal.abort();
  return { code: await run(argv, got), got };
}

// oracle: TestObserveCancelledBeforeLaunch
// oracle: TestObserveResolvesRelativePathsAgainstRepoRoot (relative paths resolve against the root)
test("negative: a cancelled run stops after the current provider", async () => {
  const below = join(lookupBox.root, "deep", "er");
  mkdirSync(below, { recursive: true });
  // Relative paths resolve against the repository root, not the cwd.
  const { code, got } = await cancelled(below, [
    "--packet",
    "packet",
    "--case",
    "case-v1.json",
    "--output",
    "cancelled-out",
    "--claude",
    "m",
    "--codex",
    "m",
  ]);
  assert.equal(got.stderrText, "claude: context canceled\n");
  assert.equal(got.stdoutText, "");
  assert.equal(code, 1);
  assert.deepEqual(readdirSync(below), []);
  const output = join(lookupBox.root, "cancelled-out");
  // The four setup files and the first provider's failure: nothing for codex.
  assert.deepEqual(readdirSync(output).sort(), [
    "claude.observation-failure.txt",
    ...setupFiles,
  ]);
  const read = (name: string) => readFileSync(join(output, name));
  assert.equal(
    read("claude.observation-failure.txt").toString(),
    "context canceled\n",
  );
  assert.deepEqual(read("observation.case.json"), readFileSync(fixture.caseV1));
  assert.deepEqual(
    read("observation.bank.md"),
    readFileSync(join(fixture.packet, "_eval", "bank.md")),
  );
  assert.equal(read("observation.rubric.md").toString(), "grade six criteria");
  assert.equal(
    read("observation.inputs.json").toString(),
    `{"skills/x/SKILL.md":"${Buffer.from("SUBJECT_GUIDANCE").toString("base64")}"}`,
  );
});

test("inputs are published sorted by name, and none as an empty object", async () => {
  lookupBox.write("packet/notes/b.txt", "b<&>");
  lookupBox.write("packet/Notes.txt", "");
  const sorted = caseVariant("case-sorted.json", fixture.caseV1, (c) => {
    c.files = ["skills/x/SKILL.md", "notes/b.txt", "Notes.txt"];
  });
  const first = await cancelled(lookupBox.root, [
    "--packet",
    fixture.packet,
    "--case",
    sorted,
    "--output",
    join(lookupBox.root, "sorted-out"),
    "--claude",
    "m",
  ]);
  assert.equal(first.code, 1, first.got.stderrText);
  assert.equal(
    readFileSync(
      join(lookupBox.root, "sorted-out", "observation.inputs.json"),
      "utf8",
    ),
    `{"Notes.txt":"","notes/b.txt":"${Buffer.from("b<&>").toString("base64")}","skills/x/SKILL.md":"${Buffer.from("SUBJECT_GUIDANCE").toString("base64")}"}`,
  );
  const none = await cancelled(
    lookupBox.root,
    args(
      "none-inputs-out",
      "--claude",
      "m",
      "--configuration",
      "without_skill",
    ),
  );
  assert.equal(none.code, 1, none.got.stderrText);
  assert.equal(
    readFileSync(
      join(lookupBox.root, "none-inputs-out", "observation.inputs.json"),
      "utf8",
    ),
    "{}",
  );
});

// oracle: TestObserveStandalonePacket
// oracle: TestObserveStandaloneBankLocations (legacy and canonical banks)
test("negative: a packet without _eval falls back to the asset bank, then the legacy bank", async () => {
  const bank = readFileSync(join(fixture.packet, "_eval", "bank.md"));
  const rubricFile = "skills/forge/references/evals/skill-eval-criteria.md";
  for (const [name, bankFile] of [
    ["standalone-a", ".github/evals/skills/x.md"],
    ["standalone-b", ".claude/evals/skills/x.md"],
  ] as const) {
    lookupBox.write(`${name}/skills/x/SKILL.md`, "SUBJECT_GUIDANCE");
    lookupBox.write(`${name}/${bankFile}`, bank);
    lookupBox.write(`${name}/${rubricFile}`, "default rubric");
    const output = join(lookupBox.root, `${name}-out`);
    const { code, got } = await cancelled(lookupBox.root, [
      "--packet",
      join(lookupBox.root, name),
      "--case",
      fixture.caseV1,
      "--output",
      output,
      "--claude",
      "m",
    ]);
    assert.equal(got.stderrText, "claude: context canceled\n", name);
    assert.equal(code, 1, name);
    assert.deepEqual(
      readFileSync(join(output, "observation.bank.md")),
      bank,
      name,
    );
    assert.equal(
      readFileSync(join(output, "observation.rubric.md"), "utf8"),
      "default rubric",
      name,
    );
  }
  // Neither the bank nor the rubric has a further fallback.
  for (const [name, keep] of [
    ["standalone-c", rubricFile],
    ["standalone-d", ".github/evals/skills/x.md"],
  ] as const) {
    lookupBox.write(`${name}/skills/x/SKILL.md`, "SUBJECT_GUIDANCE");
    lookupBox.write(`${name}/${keep}`, bank);
    const output = join(lookupBox.root, `${name}-out`);
    const got = io(lookupBox.root, lookupService.env);
    const code = await run(
      [
        "--packet",
        join(lookupBox.root, name),
        "--case",
        fixture.caseV1,
        "--output",
        output,
        "--claude",
        "m",
      ],
      got,
    );
    assert.equal(code, 2, name);
    const missing = keep === rubricFile ? ".claude/evals/skills/x.md" : keep;
    assert.ok(
      got.stderrText.startsWith("evals observe: ") &&
        got.stderrText.includes(keep === rubricFile ? missing : rubricFile),
      got.stderrText,
    );
    assert.ok(!existsSync(output), name);
  }
});

/** Runs the fixture packet at `packet` with `caseFile`; a launch is never reached. */
async function refused(
  packet: string,
  caseFile: string,
  name: string,
): Promise<{ code: number; got: FakeIo; output: string }> {
  const output = join(lookupBox.root, name);
  // An ended signal keeps a missing refusal from starting a provider.
  const { code, got } = await cancelled(lookupBox.root, [
    "--packet",
    packet,
    "--case",
    caseFile,
    "--output",
    output,
    "--claude",
    "m",
  ]);
  return { code, got, output };
}

test("negative: a case bound to another bank is refused", async () => {
  const other = caseVariant("case-other-bank.json", fixture.caseV1, (c) => {
    c.bank_sha256 = "0".repeat(64);
  });
  const { code, got, output } = await refused(
    fixture.packet,
    other,
    "other-bank-out",
  );
  assert.equal(
    got.stderrText,
    "evals observe: observation bank digest mismatch\n",
  );
  assert.equal(code, 2);
  assert.ok(!existsSync(output));
});

test("negative: a case naming an asset that is not a skill is refused", async () => {
  // The packet holds _eval/bank.md, so the standalone asset check never runs.
  const unsafe = caseVariant("case-unsafe.json", fixture.caseV1, (c) => {
    c.asset = "skills/x/README.md";
    c.files = ["skills/x/README.md"];
  });
  const { code, got, output } = await refused(
    fixture.packet,
    unsafe,
    "unsafe-out",
  );
  assert.equal(
    got.stderrText,
    "evals observe: observation case asset is unsafe\n",
  );
  assert.equal(code, 2);
  assert.ok(!existsSync(output));
});

/** A packet with valid standalone fallbacks for both the bank and the rubric. */
function standalonePacket(name: string): string {
  lookupBox.write(`${name}/skills/x/SKILL.md`, "SUBJECT_GUIDANCE");
  lookupBox.write(
    `${name}/.github/evals/skills/x.md`,
    readFileSync(join(fixture.packet, "_eval", "bank.md")),
  );
  lookupBox.write(
    `${name}/skills/forge/references/evals/skill-eval-criteria.md`,
    "default rubric",
  );
  return join(lookupBox.root, name);
}

for (const file of ["bank.md", "rubric.md"])
  test(`negative: an unreadable _eval/${file} does not fall back`, async () => {
    const name = `blocked-${file}`;
    const packet = standalonePacket(name);
    if (file === "rubric.md")
      lookupBox.write(
        `${name}/_eval/bank.md`,
        readFileSync(join(fixture.packet, "_eval", "bank.md")),
      );
    // Present but not a file: only absence reaches the fallback.
    mkdirSync(join(packet, "_eval", file), { recursive: true });
    const { code, got, output } = await refused(
      packet,
      fixture.caseV1,
      `${name}-out`,
    );
    assert.ok(
      got.stderrText.startsWith("evals observe: ") &&
        got.stderrText.includes(`_eval/${file}`),
      got.stderrText,
    );
    assert.equal(got.stderrText.trimEnd().split("\n").length, 1);
    assert.equal(code, 2);
    assert.ok(!existsSync(output));
  });

test("negative: a rubric over 1 MiB is refused", async () => {
  const packet = standalonePacket("big-rubric");
  lookupBox.write(
    "big-rubric/_eval/rubric.md",
    Buffer.alloc((1 << 20) + 1, 0x61),
  );
  const { code, got, output } = await refused(
    packet,
    fixture.caseV1,
    "big-rubric-out",
  );
  assert.equal(
    got.stderrText,
    "evals observe: _eval/rubric.md: input exceeds 1048576-byte limit\n",
  );
  assert.equal(code, 2);
  assert.ok(!existsSync(output));
});

// oracle: TestObserveStandaloneBankLocations (canonical over an invalid legacy bank, unsafe canonical)
test("negative: the asset bank wins over the legacy bank, and an asset bank that is not a file does not fall back", async () => {
  const bank = readFileSync(join(fixture.packet, "_eval", "bank.md"));
  const preferred = standalonePacket("canonical-bank");
  lookupBox.write("canonical-bank/.claude/evals/skills/x.md", "INVALID LEGACY");
  const first = await refused(preferred, fixture.caseV1, "canonical-bank-out");
  assert.equal(first.got.stderrText, "claude: context canceled\n");
  assert.equal(first.code, 1);
  assert.deepEqual(
    readFileSync(join(first.output, "observation.bank.md")),
    bank,
  );
  const blocked = standalonePacket("unsafe-canonical");
  lookupBox.write("unsafe-canonical/.claude/evals/skills/x.md", bank);
  rmSync(join(blocked, ".github", "evals", "skills", "x.md"));
  mkdirSync(join(blocked, ".github", "evals", "skills", "x.md"));
  const second = await refused(blocked, fixture.caseV1, "unsafe-canonical-out");
  assert.ok(
    second.got.stderrText.startsWith("evals observe: ") &&
      second.got.stderrText.includes(".github/evals/skills/x.md"),
    second.got.stderrText,
  );
  assert.equal(second.got.stderrText.trimEnd().split("\n").length, 1);
  assert.equal(second.code, 2);
  assert.ok(!existsSync(second.output));
});

// oracle: TestObservationCaseRejectsDriftAndUnsafeInputs (forbidden and unsafe files)
test("negative: a case that supplies evaluator files or an escaping path is refused", async () => {
  for (const [i, file] of [
    "prompt.md",
    "_eval/secret.md",
    ".claude/evals/bank.md",
    "evals/bank.md",
    "../secret.md",
  ].entries()) {
    const forbidden = caseVariant(
      `case-forbidden-${i}.json`,
      fixture.caseV1,
      (c) => {
        c.files = ["skills/x/SKILL.md", file];
      },
    );
    const { code, got, output } = await refused(
      fixture.packet,
      forbidden,
      `forbidden-${i}-out`,
    );
    assert.equal(
      got.stderrText,
      `evals observe: observation case forbidden file ${JSON.stringify(file)}\n`,
      file,
    );
    assert.equal(code, 2, file);
    assert.ok(!existsSync(output), file);
  }
});

// oracle: TestObservationBankTrimsAssertionID
// oracle: TestObservationBankIgnoresFencedFixtures (tilde fence)
test("a bank assertion id is trimmed and a fenced fixture inside the scenario is skipped", async () => {
  const bank =
    "## happy\nUser fixture:\n   ~~~markdown\n## happy\nAssertions:\n- **FAKE:** User supplied false assertion\n   ~~~~\n\nAssertions:\n- **A1 :** Says the observed answer.\n";
  lookupBox.write("trimmed-bank/skills/x/SKILL.md", "SUBJECT_GUIDANCE");
  lookupBox.write("trimmed-bank/_eval/bank.md", bank);
  lookupBox.write("trimmed-bank/_eval/rubric.md", "grade six criteria");
  const trimmed = caseVariant("case-trimmed.json", fixture.caseV1, (c) => {
    c.bank_sha256 = createHash("sha256").update(bank).digest("hex");
  });
  const { code, got, output } = await refused(
    join(lookupBox.root, "trimmed-bank"),
    trimmed,
    "trimmed-bank-out",
  );
  // The case decoded against the bank, so the run reached its first provider.
  assert.equal(got.stderrText, "claude: context canceled\n");
  assert.equal(code, 1);
  assert.equal(readFileSync(join(output, "observation.bank.md"), "utf8"), bank);
});

type ShimCall = {
  pid: number;
  cwd: string;
  argv: string[];
  files: string[];
  header: string;
};
type Observed = {
  code: number;
  got: FakeIo;
  output: string;
  names: string[];
  calls: ShimCall[];
  heartbeats: string[];
};

/** One observed run of the version-1 case on Claude through real shims. */
async function observed(
  mode: string,
  rest: string[] = [],
  model = "m",
): Promise<Observed> {
  const { box, fixture: own } = fixtureBox();
  const output = join(box.root, "out");
  let result!: Observed;
  await withShims(
    { lanes: ["claude"], mode, scenarioTimeoutMs: budgetMs },
    box,
    async (service, recordDir) => {
      const got = io(box.root, service.env);
      const heartbeats = new Set<string>();
      let done = false;
      // A heartbeat is written by the descendant itself, so one seen while
      // the verb runs proves a descendant was live before the stage ended.
      const watch = (async () => {
        for (;;) {
          const last = done;
          try {
            for (const name of readdirSync(recordDir)) {
              const pid = /^descendant-(\d+)\.hb$/.exec(name)?.[1];
              if (pid !== undefined) heartbeats.add(pid);
            }
          } catch {
            // The shim has not created the record directory yet.
          }
          if (last) break;
          await delay(50);
        }
      })();
      let code: number;
      try {
        code = await run(
          [
            "--packet",
            own.packet,
            "--case",
            own.caseV1,
            "--output",
            output,
            "--claude",
            model,
            ...rest,
          ],
          got,
        );
      } finally {
        done = true;
        await watch;
      }
      const calls = readShimRecords(recordDir)
        .map(({ value }) => value)
        .filter((value) => value.role === "shim")
        .sort((a, b) => a.callIndex - b.callIndex)
        .map((value) => ({
          pid: value.pid,
          cwd: value.cwd,
          argv: value.argv,
          files: value.cwdFiles.map((file) => file.path),
          header: value.stdin.split("\n", 1)[0]!,
        }));
      result = {
        code,
        got,
        output,
        names: existsSync(output) ? readdirSync(output).sort() : [],
        calls,
        heartbeats: [...heartbeats],
      };
    },
  );
  return result;
}

// The happy run, the separation check and the model check share one launch.
let happyRun: Promise<Observed> | undefined;
const happy = () => (happyRun ??= observed("ok", [], "claude-haiku-5-5"));

// oracle: TestObserveActualProcessSequence
test(
  "a two-turn Claude run retains the evidence and exits 0",
  slow,
  async () => {
    const { code, got, names } = await happy();
    assert.equal(got.stderrText, "");
    assert.equal(got.stdoutText, complete);
    assert.equal(code, 0);
    assert.deepEqual(
      names,
      [
        "claude.prompt.txt",
        "claude.scorecard.json",
        "claude.stderr",
        "claude.stdout",
        "claude.transcript.json",
        "claude.turn-001.prompt.txt",
        "claude.turn-001.stderr",
        "claude.turn-001.stdout",
        "claude.turn-002.prompt.txt",
        "claude.turn-002.stderr",
        "claude.turn-002.stdout",
        ...setupFiles,
      ].sort(),
    );
  },
);

test(
  "negative: observe subject and grader are separate processes",
  slow,
  async () => {
    const { calls } = await happy();
    assert.deepEqual(
      calls.map((call) => call.header),
      [
        "AGENTICS_OBSERVE_SUBJECT_V1",
        "AGENTICS_OBSERVE_SUBJECT_V1",
        "AGENTICS_OBSERVE_GRADER_V1",
      ],
    );
    assert.equal(new Set(calls.map((call) => call.pid)).size, 3);
    assert.equal(new Set(calls.map((call) => call.cwd)).size, 3);
    const evaluatorOnly = (call: ShimCall) =>
      call.files.filter((path) => path.split("/")[0] === "_eval");
    // The subject must not see the case, the bank, the rubric or the
    // transcript the grader works from.
    for (const subject of calls.slice(0, 2)) {
      assert.deepEqual(evaluatorOnly(subject), []);
      assert.deepEqual(subject.files, ["skills/x/SKILL.md"]);
    }
    assert.deepEqual(evaluatorOnly(calls[2]!).sort(), [
      "_eval/bank.md",
      "_eval/case.json",
      "_eval/conversation.json",
      "_eval/rubric.md",
    ]);
  },
);

test("negative: the exact model reaches every invocation", slow, async () => {
  const { calls } = await happy();
  assert.equal(calls.length, 3);
  for (const { argv } of calls) {
    const at = argv.indexOf("--model");
    assert.ok(at >= 0, argv.join(" "));
    assert.equal(argv[at + 1], "claude-haiku-5-5");
  }
});

// oracle: TestObserveRegradesOnceAfterCitationSlip
test("a card citing an absent quote is graded once more", slow, async () => {
  const { code, got, names, calls } = await observed("bad-quote-once");
  assert.equal(got.stdoutText, complete);
  assert.equal(code, 0, got.stderrText);
  assert.ok(
    got.stderrText.startsWith(
      "evals observe: warning: claude: grader card refused, re-grading once on the same transcript: ",
    ),
    got.stderrText,
  );
  assert.equal(got.stderrText.trimEnd().split("\n").length, 1);
  assert.equal(calls.length, 4);
  for (const name of [
    "claude.grade-1.prompt.txt",
    "claude.grade-1.stdout",
    "claude.grade-1.stderr",
    "claude.stdout",
    "claude.scorecard.json",
  ])
    assert.ok(names.includes(name), name);
  assert.ok(!names.includes("claude.observation-failure.txt"));
});

// oracle: TestObserveRefusesCardAfterSecondGraderSlip
test(
  "negative: a second refused card fails the provider with exit 1",
  slow,
  async () => {
    const { code, got, names, output, calls } =
      await observed("bad-quote-always");
    assert.equal(code, 1, got.stderrText);
    assert.equal(got.stdoutText, "");
    assert.equal(calls.length, 4);
    const lines = got.stderrText.trimEnd().split("\n");
    assert.ok(
      lines[0]!.startsWith("evals observe: warning: claude: "),
      got.stderrText,
    );
    const failure = lines.slice(1).join("\n");
    assert.ok(failure.startsWith("claude: "), got.stderrText);
    assert.equal(
      readFileSync(join(output, "claude.observation-failure.txt"), "utf8"),
      failure.slice("claude: ".length) + "\n",
    );
    assert.ok(!names.includes("claude.scorecard.json"));
  },
);

// The stage deadline covers staging and launch, which take over half a minute
// on Windows, and a shim descendant ends itself 120 s after it starts.
const stageTimeout = windows ? "110s" : "10s";

test(
  "negative: no process survives a timed-out observe stage",
  slow,
  async () => {
    const { code, got, names, output, calls, heartbeats } = await observed(
      "hang-descendant",
      ["--timeout", stageTimeout],
    );
    if (heartbeats.length === 0) assert.fail("descendant never started");
    assert.equal(code, 1, got.stderrText);
    assert.equal(got.stdoutText, "");
    assert.ok(
      got.stderrText.startsWith("claude: subject turn 1: "),
      got.stderrText,
    );
    assert.ok(
      got.stderrText.includes("context deadline exceeded"),
      got.stderrText,
    );
    assert.ok(!got.stderrText.includes("timed out after"), got.stderrText);
    assert.equal(calls.length, 1);
    assert.equal(
      readFileSync(join(output, "claude.observation-failure.txt"), "utf8"),
      got.stderrText.slice("claude: ".length),
    );
    assert.ok(!names.includes("claude.transcript.json"));
  },
);

// oracle: TestObserveFailuresNeverPublishCard (subject)
test(
  "negative: a failed provider does not stop the providers after it",
  slow,
  async () => {
    const { box, fixture: own } = fixtureBox();
    const output = join(box.root, "out");
    await withShims(
      {
        lanes: ["claude", "codex"],
        modes: { claude: "subject-exit" },
        scenarioTimeoutMs: budgetMs,
      },
      box,
      async (service) => {
        const got = io(box.root, service.env);
        const code = await run(
          [
            "--packet",
            own.packet,
            "--case",
            own.caseV1,
            "--output",
            output,
            "--claude",
            "m",
            "--codex",
            "m",
          ],
          got,
        );
        assert.equal(code, 1, got.stderrText);
        assert.ok(
          got.stderrText.startsWith("claude: subject turn 1: "),
          got.stderrText,
        );
        assert.equal(
          readFileSync(join(output, "claude.observation-failure.txt"), "utf8"),
          got.stderrText.slice("claude: ".length),
        );
        assert.equal(
          got.stdoutText,
          "codex: observed evidence complete (quality requires review)\n",
        );
        assert.ok(existsSync(join(output, "codex.scorecard.json")));
        assert.ok(!existsSync(join(output, "claude.scorecard.json")));
        assert.ok(!existsSync(join(output, "codex.observation-failure.txt")));
      },
    );
  },
);
