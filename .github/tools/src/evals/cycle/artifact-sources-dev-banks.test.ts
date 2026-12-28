/**
 * A skill's packet holds the guidance its references reach, including other
 * skills' files, and artifact sources are created exclusively in the same
 * directory. A bank can therefore declare a source that no packet accepts, and
 * nothing short of building the packet shows it.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { subjectInputPath } from "../bank/subject-input.ts";
import { cycleDependencies } from "../cli/cycle-run.ts";
import { bankArtifactDeclarations } from "../evidence/schema.ts";
import {
  artifactPrompt,
  buildConfigurationBatch,
  buildLegacyBatch,
} from "../packet/index.ts";
import { skillTarget } from "../packet/target.ts";
import { defaultOperations, runProvider } from "../provider/run.ts";
import { EVALS_SKILLS_DIR } from "../repo/eval-paths.ts";
import { requireAgenticsCheckout } from "../testing/agentics.ts";
import { createSandbox } from "../testing/fixture.ts";
import { launchWithPlainStaging } from "../testing/plain-stage.ts";
import { artifactPlan, stageArtifactInputs } from "./artifacts.ts";
import { bundledFixtureRoot } from "./bundled-fixtures.ts";
import { defaultScenarios, packetDir, Status } from "./config.ts";
import { run } from "./run.ts";
import { artifactBank, assertRejected, live, model } from "./testing/run.ts";

const root = requireAgenticsCheckout();

async function artifactScenarios(): Promise<Map<string, string[]>> {
  const found = new Map<string, string[]>();
  for (const file of await readdir(path.join(root, EVALS_SKILLS_DIR))) {
    if (!file.endsWith(".md") || file === "README.md") continue;
    const bank = await readFile(path.join(root, EVALS_SKILLS_DIR, file));
    const scenarios = defaultScenarios.filter(
      (scenario) => bankArtifactDeclarations(bank, scenario)?.length,
    );
    if (scenarios.length > 0) found.set(file.slice(0, -3), scenarios);
  }
  return found;
}

type Build = (
  skill: string,
  scenarios: readonly string[],
  outDirFor: (scenario: string) => string,
) => Promise<unknown>;

// The depth and configuration `cycle` uses for the guidance-bearing packet.
const builders: [string, Build][] = [
  [
    "legacy",
    (skill, scenarios, outDirFor) =>
      buildLegacyBatch(root, skill, scenarios, outDirFor, 2, artifactPrompt),
  ],
  [
    "controlled",
    (skill, scenarios, outDirFor) =>
      buildConfigurationBatch({
        repoRoot: root,
        skill,
        scenarios,
        configurations: [
          {
            configuration: "with_skill",
            snapshotRoot: "",
            outputDirFor: outDirFor,
          },
        ],
        depth: 2,
        artifactPrompt,
      }),
  ],
];

for (const [name, build] of builders)
  test(`every development bank's artifact sources stage into its ${name} packets`, async () => {
    const banks = await artifactScenarios();
    assert.ok(banks.has("forge"), "no bank declares artifact sources");
    const dir = await mkdtemp(
      path.join(await realpath(tmpdir()), "agentics-artifact-dev-"),
    );
    try {
      for (const [skill, scenarios] of banks) {
        const outDirFor = (scenario: string) => path.join(dir, skill, scenario);
        await build(skill, scenarios, outDirFor);
        const plan = await artifactPlan(root, skillTarget(skill), scenarios);
        for (const scenario of scenarios)
          await assert.doesNotReject(
            stageArtifactInputs(
              outDirFor(scenario),
              plan.get(scenario)!.inputs,
            ),
            `${skill} ${scenario}`,
          );
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

const forge = skillTarget("forge");
const guidance = "skills/triage/SKILL.md";
const supplied = "docs/original.md";
const original = "# Original\n";

function forgeCheckout(
  t: TestContext,
  source: string,
  duplicate: string,
  assertion = "Copies the original.",
) {
  const sandbox = createSandbox();
  t.after(() => sandbox.dispose());
  sandbox.write(
    ".claude-plugin/plugin.json",
    '{"skills":["forge","triage"]}\n',
  );
  sandbox.write(forge.asset, "# Forge\nSee `skills/triage/SKILL.md`.\n");
  sandbox.write(forge.rubric, "# Rubric\n");
  sandbox.write(forge.runner, "# Runner\n");
  sandbox.write(guidance, duplicate);
  sandbox.write(
    forge.bank,
    artifactBank
      .replace("alpha", "forge")
      .replace(supplied, source)
      .replace(
        "## routing_boundary",
        "Correct behavior: handles the edge.\n\n## routing_boundary",
      )
      .replace(
        "## adversarial",
        "Correct behavior: redirects.\n\n## adversarial",
      )
      .replace("Copies the original.", assertion) +
      "\nCorrect behavior: holds its position.\n",
  );
  sandbox.write(
    subjectInputPath(forge.bank),
    [
      "%% scenario edge",
      "%% case",
      "%% turn",
      "Edge request.",
      "%% scenario happy",
      "%% case",
      "%% turn",
      "Happy request.",
      ...(source === supplied
        ? [`%% file ${source}`, "```", duplicate.trimEnd(), "```"]
        : []),
      "",
    ].join("\n"),
  );
  sandbox.write(`fixtures/forge/${source}`, original);
  return sandbox;
}

// Stop at the process boundary, after the provider has staged its private
// workspace. Even a single call for an earlier valid scenario is observable.
async function observeStarts(
  t: TestContext,
  sources: string[],
  repoRoot = root,
  scenarios = ["happy"],
  platform = process.platform,
) {
  const dir = await mkdtemp(
    path.join(await realpath(tmpdir()), "agentics-forge-start-"),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cli = process.platform === "win32" ? "claude.exe" : "claude";
  await writeFile(path.join(dir, cli), "", { mode: 0o700 });
  const env = { PATH: dir, PATHEXT: ".EXE" };
  const calls: Buffer[][] = [];
  const deps = cycleDependencies({
    env,
    cleanupTimeout: 0n,
    ...(repoRoot !== root && { launch: launchWithPlainStaging }),
    transport: (request) =>
      runProvider(request, {
        ...defaultOperations(request),
        startManaged({ cwd }) {
          const staged: Buffer[] = [];
          calls.push(staged);
          for (const source of sources)
            staged.push(readFileSync(path.join(cwd!, source)));
          throw new Error("stop after observing the subject workspace");
        },
      }),
  });
  if (repoRoot !== root) deps.fixtureRoot = path.join(repoRoot, "fixtures");
  deps.platform = platform;
  const outcome = await run(
    live(),
    {
      repoRoot,
      skill: "forge",
      providers: [{ name: "claude", model }],
      outputDir: path.join(dir, "run"),
      timeout: 60_000_000_000n,
      baseline: "",
      baselineSet: false,
      ref: "",
      outputDefaulted: false,
      scenarios,
      scenarioConcurrency: 1,
    },
    deps,
    env,
  );
  return { outcome, calls, packet: packetDir(path.join(dir, "run"), "happy") };
}

test("forge happy reaches the subject with both bundled files", async (t) => {
  const sources = [
    "skills/issue-intake/SKILL.md",
    "skills/issue-intake/references/intake.md",
  ];
  const { calls, outcome } = await observeStarts(t, sources);
  const expected = sources.map((source) =>
    readFileSync(path.join(bundledFixtureRoot, "forge", source)),
  );
  assert.deepEqual(calls, [expected], String(outcome.diagnostics));
});

for (const source of [guidance, supplied]) {
  test(`forge happy stages identical copies of ${source} once`, async (t) => {
    const sandbox = forgeCheckout(t, source, original);
    const { calls, outcome, packet } = await observeStarts(
      t,
      [source],
      sandbox.root,
    );
    assert.deepEqual(
      calls,
      [[Buffer.from(original)]],
      String(outcome.diagnostics),
    );
    if (source === guidance)
      assert.equal(readFileSync(path.join(packet, source), "utf8"), original);
  });

  test(`negative: conflicting ${source} stops the entire cycle`, async (t) => {
    const sandbox = forgeCheckout(t, source, "# original\n");
    const { calls, outcome } = await observeStarts(t, [], sandbox.root, [
      "edge",
      "happy",
    ]);
    assert.equal(calls.length, 0, "provider starts before conflict rejection");
    const error = assertRejected(outcome, Status.PreflightRejected);
    assert.match(error.message, /conflict|differ/i);
    assert.ok(error.message.includes(source), error.message);
  });
}

for (const [problem, body, expected] of [
  ["no cases", "", /has no text to send a subject/],
  ["empty case", "%% case\n", /has no text to send a subject/],
  [
    "one conversation missing a read",
    "%% case\n%% turn\nFirst.\n%% file spec.md\n```\nx\n```\n%% independent\n%% turn\nSecond.\n",
    /H-1 needs spec\.md/,
  ],
  ...["outputs", "outputs/copy.md", "OuTpUtS/other.md", "outputſ"].map(
    (name) =>
      [
        "reserved " + name,
        `%% case\n%% turn\nGo.\n%% file ${name}\n\`\`\`\nx\n\`\`\`\n`,
        /artifact outputs must be absent/,
      ] as const,
  ),
] as const) {
  test(`negative: ${problem} stops the entire cycle`, async (t) => {
    const sandbox = forgeCheckout(t, supplied, original);
    if (problem === "one conversation missing a read")
      sandbox.write(
        forge.bank,
        sandbox
          .read(forge.bank)
          .toString()
          .replace("Copies the original.", "Reads `spec.md`.")
          .replace(/Artifacts:[\s\S]*?## edge/, "## edge"),
      );
    const subject = subjectInputPath(forge.bank);
    sandbox.write(
      subject,
      sandbox
        .read(subject)
        .toString()
        .replace(/%% scenario happy[\s\S]*/, "%% scenario happy\n" + body),
    );
    const { calls, outcome } = await observeStarts(t, [], sandbox.root, [
      "edge",
      "happy",
    ]);
    assert.equal(calls.length, 0, "provider started before input rejection");
    assert.match(
      assertRejected(outcome, Status.PreflightRejected).message,
      expected,
    );
  });
}

test("negative: an unsupplied named read stops the entire cycle", async (t) => {
  const sandbox = forgeCheckout(
    t,
    supplied,
    original,
    "Reads `docs/missing.md` before copying the original.",
  );
  const { calls, outcome } = await observeStarts(t, [], sandbox.root, [
    "edge",
    "happy",
  ]);
  assert.equal(calls.length, 0, "provider starts with a missing named read");
  const error = assertRejected(outcome, Status.PreflightRejected);
  assert.match(error.message, /H-1 needs docs\/missing\.md/);
});

test("negative: a missing bundled source stops the entire cycle", async (t) => {
  const sandbox = forgeCheckout(t, guidance, original);
  sandbox.remove(`fixtures/forge/${guidance}`);
  const { calls, outcome } = await observeStarts(t, [], sandbox.root, [
    "edge",
    "happy",
  ]);
  assert.equal(calls.length, 0, "provider starts with a missing fixture");
  const error = assertRejected(outcome, Status.PreflightRejected);
  assert.match(
    error.message,
    /scenario happy: artifact source .*triage\/SKILL\.md/,
  );
});

for (const name of ["docs/ORIGINAL.md", "docs", "docs/original.md/part"]) {
  test(`negative: supplied ${name} collides with the artifact destination`, async (t) => {
    const sandbox = forgeCheckout(t, supplied, "# Different\n");
    const subject = subjectInputPath(forge.bank);
    sandbox.write(
      subject,
      sandbox.read(subject).toString().replace(supplied, name),
    );
    const { calls, outcome } = await observeStarts(t, [], sandbox.root, [
      "edge",
      "happy",
    ]);
    assert.equal(
      calls.length,
      0,
      "provider starts before path collision rejection",
    );
    const error = assertRejected(outcome, Status.PreflightRejected);
    assert.match(error.message, /conflict|alias|overlap/i);
    assert.ok(error.message.includes(name), error.message);
    assert.ok(error.message.includes(supplied), error.message);
  });
}

for (const source of [
  "Skills/triage/SKILL.md",
  "skills",
  "skills/triage",
  "skills/triage/SKILL.md/part",
]) {
  test(`negative: artifact ${source} collides with packet guidance`, async (t) => {
    const sandbox = forgeCheckout(t, source, "# Different\n");
    const { calls, outcome } = await observeStarts(t, [], sandbox.root, [
      "edge",
      "happy",
    ]);
    assert.equal(
      calls.length,
      0,
      "provider starts before guidance collision rejection",
    );
    const error = assertRejected(outcome, Status.PreflightRejected);
    assert.match(error.message, /conflict|alias|overlap/i);
    assert.ok(error.message.includes(source), error.message);
  });
}

for (const [problem, expected] of [
  ["missing scenario", /subject input has no scenario happy/],
  ["supplied file", /%% file is not supported in a Workspace: scenario/],
] as const) {
  test(`negative: Workspace with ${problem} stops the entire cycle`, async (t) => {
    const sandbox = forgeCheckout(t, supplied, original);
    sandbox.write(
      forge.bank,
      sandbox
        .read(forge.bank)
        .toString()
        .replace(
          /Artifacts:[\s\S]*?## edge/,
          "Workspace:\n- **fixture:** `empty`\n\n## edge",
        ),
    );
    const subject = subjectInputPath(forge.bank);
    if (problem === "missing scenario")
      sandbox.write(
        subject,
        sandbox.read(subject).toString().split("%% scenario happy")[0]!,
      );
    // Exercise workspace preflight even on hosts where Claude cannot run
    // a real disposable repository. The transport intercepts every start.
    const { calls, outcome } = await observeStarts(
      t,
      [],
      sandbox.root,
      ["edge", "happy"],
      "linux",
    );
    assert.equal(
      calls.length,
      0,
      "provider starts before workspace input rejection",
    );
    const error = assertRejected(outcome, Status.PreflightRejected);
    assert.match(error.message, expected);
  });
}
