import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import {
  recordText,
  writeCheckout,
  type RecordEntry,
} from "../../compare/results-fixtures/repo.ts";
import {
  cycleRecordText,
  writeCurrentRun,
  writePairedRun,
  type CycleRecordInput,
} from "../../compare/results-fixtures/runs.ts";
import { defaultScenarios } from "../../compare/results-fixtures/cards.ts";
import { computeRootDigest } from "../../digest/digest.ts";
import { parseRecord } from "../../record/evalrecord.ts";
import { rewrite } from "../../record/rewrite.ts";
import type { Lane } from "../../results/aggregate.ts";
import type { GradingMethod } from "../../results/comparison.ts";
import type { EvalRun } from "../../runs/evalrun.ts";
import {
  decodeConfigurationManifest,
  encodeConfigurationManifest,
} from "../../runs/manifest.ts";
import { decodeCycleRecord, ErrNoCycleRecord } from "../../runs/schema.ts";
import { PublishedCloseError } from "../../storage/publication.ts";
import { validateName } from "../../packet/target.ts";
import { createSandbox, tinyCheckout } from "../../testing/fixture.ts";
import { resolveCli, runCli } from "../../testing/run-cli.ts";
import { fakeIo } from "../testing/fake-io.ts";
import * as stampVerb from "./stamp.ts";
import type { StampReader, StampVerbDependencies } from "./stamp.ts";

const base = realpathSync(
  mkdtempSync(path.join(tmpdir(), "agentics-stamp-verb-")),
);
after(() => rmSync(base, { recursive: true, force: true }));
let made = 0;

interface Checkout {
  root: string;
  record: string;
  digest: string;
}

/** A checkout with a record entry on each side of the stamped skill. */
function checkout(withoutRecord = false, name = "fixture"): Checkout {
  const root = path.join(base, `checkout-${++made}`);
  const digests = writeCheckout(root, {
    withoutRecord,
    skills: [{ name: "alpha" }, { name, record: null }, { name: "zulu" }],
  });
  return {
    root,
    record: path.join(root, ".github", "evals", "skills.yaml"),
    digest: digests.get(name)!,
  };
}

/** A directory with no checkout above it. */
function bareDirectory(): string {
  const dir = path.join(base, `bare-${++made}`);
  mkdirSync(dir);
  return dir;
}

function lane(provider: string, verdict: string): Lane {
  const cost = { N: 0, Mean: 0, Min: 0n, Max: 0n, Spread: 0n };
  return {
    Provider: provider,
    RequestedModel: "",
    ReportedModels: null,
    N: 4,
    Overall: 5,
    MinScenario: 5,
    Verdict: verdict,
    ByCriterion: {},
    ScenarioOveralls: null,
    Recommendations: null,
    TopFixes: null,
    Missing: null,
    Diagnostics: null,
    Assertions: { Passed: 0, Total: 0 },
    ScenarioAssertions: null,
    AdjudicatedAssertions: { Passed: 0, Total: 0 },
    DurationMS: { ...cost },
    Tokens: { ...cost },
  };
}

function evalRun(
  dir: string,
  input: CycleRecordInput,
  current: Lane[] = [lane("claude", "passing"), lane("codex", "passing")],
  status = "passing",
): EvalRun {
  return {
    Dir: dir,
    Record: decodeCycleRecord(
      Buffer.from(cycleRecordText({ name: "fixture", ...input })),
    ),
    Current: current,
    Classification: { Status: status, Reason: "", RetestRecommended: false },
    Comparisons: [],
    ComparisonComplete: true,
    GradingMethod: "separate-provider-v1",
  };
}

/**
 * Serves one run from memory and refuses every other directory the way a
 * directory without cycle.json is refused, so a path resolved against the
 * wrong base reads as a missing run.
 */
function serving(dir: string, run: EvalRun | Error) {
  const calls = { dirs: [] as string[], bound: 0 };
  const reader: StampReader = {
    async loadEvalRun(asked) {
      calls.dirs.push(asked);
      if (asked !== dir)
        throw new Error(`no cycle.json in ${asked}`, {
          cause: ErrNoCycleRecord,
        });
      if (run instanceof Error) throw run;
      return run;
    },
  };
  return {
    calls,
    reader: async () => {
      calls.bound++;
      return reader;
    },
  };
}

/** Writes with node:fs, so a case pays no storage-root queries. */
async function diskPublish(file: string, data: Uint8Array) {
  writeFileSync(file, data);
}

async function stampWith(
  argv: string[],
  cwd: string,
  deps: StampVerbDependencies = {},
) {
  const io = fakeIo({ cwd, env: {} });
  const code = await stampVerb.runStamp(argv, io, {
    publish: diskPublish,
    ...deps,
  });
  return { code, out: io.stdoutText, err: io.stderrText };
}

const stamped = (repo: Checkout) =>
  recordText(
    new Map<string, RecordEntry>([
      ["alpha", { status: "not-run", lastEvaluated: "never" }],
      [
        "fixture",
        {
          status: "passing",
          lastEvaluated: "2026-01-02",
          digest: repo.digest,
        },
      ],
      ["zulu", { status: "not-run", lastEvaluated: "never" }],
    ]),
  ).replace("  zulu:", "    grading-method: separate-provider-v1\n  zulu:");

function setGrading(file: string, malformed = false) {
  const card = JSON.parse(readFileSync(file, "utf8")) as {
    provider: string;
    requested_model: string;
  };
  const grading = malformed
    ? null
    : {
        method: "separate-provider-v1",
        subject: {
          provider: card.provider,
          requested_model: card.requested_model,
        },
        grader: {
          provider: card.provider,
          requested_model: card.requested_model,
        },
      };
  writeFileSync(file, JSON.stringify({ ...card, grading }));
}

function dropGrading(file: string) {
  const { grading: _omitted, ...rest } = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify(rest));
}

test("only a fresh V3 run can restore a reset V2 pass", async (t) => {
  const repo = createSandbox();
  t.after(() => repo.dispose());
  tinyCheckout(repo, {
    repoRoot: path.resolve(import.meta.dirname, "../../.."),
  });
  const cli = (...args: string[]) =>
    runCli(resolveCli(), [...args, "--repo", repo.root], { cwd: repo.root });
  const stamp = (dir: string) =>
    cli("stamp", "--skill", "alpha", "--results", dir);

  // The same three LF-only inputs under V2 and V3, in byte order.
  const hash = createHash("sha256").update("eval-digest-v2\n");
  for (const rel of [
    ".github/evals/skills/alpha.md",
    "skills/alpha/SKILL.md",
    "skills/alpha/references/guide.md",
  ]) {
    const bytes = repo.read(rel);
    hash
      .update(`${Buffer.byteLength(rel)}:${rel}${bytes.length}:`)
      .update(bytes);
  }
  const v2 = hash.digest("hex");
  const v3 = computeRootDigest(repo.root, "alpha");
  assert.notEqual(v2, v3);
  const runs = path.join(repo.root, "runs");
  for (const [dir, digest, date] of [
    ["old", v2, "2025-12-01"],
    ["fresh", v3, "2026-01-02"],
  ] as const) {
    const runDir = path.join(runs, dir);
    writeCurrentRun(runDir, {
      variant: "passing",
      record: { name: "alpha", digest, startedAt: `${date}T03:04:05Z` },
    });
    if (dir === "fresh")
      for (const scenario of defaultScenarios)
        setGrading(path.join(runDir, scenario, "claude.scorecard.json"));
  }
  function evidence() {
    const files = new Map<string, Buffer>();
    for (const entry of readdirSync(runs, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (!entry.isFile()) continue;
      const file = path.join(entry.parentPath, entry.name);
      files.set(file, readFileSync(file));
    }
    return files;
  }
  const original = evidence();
  const record = ".github/evals/skills.yaml";
  async function audit(text: string, expectedExit: number) {
    repo.write(record, text);
    const result = await cli("check", "--json");
    assert.equal(
      result.exitCode,
      expectedExit,
      result.stdout.toString() + result.stderr,
    );
    assert.deepEqual(repo.read(record), Buffer.from(text));
    return result.stdout.toString();
  }

  const passing = repo
    .read(record)
    .toString()
    .replace(
      "last-evaluated: never\n    eval-status: not-run",
      `last-evaluated: 2025-12-01\n    eval-status: passing\n    eval-digest: ${v2}\n    grading-method: separate-provider-v1`,
    );
  assert.match(
    await audit(passing, 1),
    /"rule":"eval-digest".*skills\.alpha: passing evaluation does not match/,
  );
  await audit(
    passing.replace("eval-status: passing", "eval-status: needs-revision"),
    0,
  );

  const reset = passing
    .replace("eval-status: passing", "eval-status: not-run")
    .replace("    grading-method: separate-provider-v1\n", "");
  await audit(reset, 0);
  assert.deepEqual(parseRecord(repo.read(record)).skills.alpha, {
    status: "not-run",
    lastEvaluated: "2025-12-01",
    digest: v2,
  });

  const refused = await stamp("runs/old");
  assert.equal(refused.exitCode, 1);
  assert.equal(
    refused.stderr.toString(),
    `evals stamp: content changed after the run: results evaluated ${v2}, current ${v3}; rerun the cycle\n`,
  );
  assert.deepEqual(repo.read(record), Buffer.from(reset));
  assert.deepEqual(evidence(), original);

  const fresh = await stamp("runs/fresh");
  assert.equal(fresh.exitCode, 0, fresh.stderr.toString());
  assert.deepEqual(parseRecord(repo.read(record)).skills.alpha, {
    status: "passing",
    lastEvaluated: "2026-01-02",
    digest: v3,
    gradingMethod: "separate-provider-v1",
  });
  assert.deepEqual(evidence(), original);
});

describe("stamp reads retained grading methods", () => {
  function retainedCheckout(name = "fixture") {
    const repo = checkout(false, name);
    const dir = path.join(repo.root, "run");
    const before = readFileSync(repo.record, "latin1").replace(
      "  alpha:\n    last-evaluated: never\n    eval-status: not-run\n",
      "  alpha:\n    last-evaluated: 2025-12-01\n    eval-status: passing\n    grading-method: separate-provider-v1\n",
    );
    writeFileSync(repo.record, before, "latin1");
    return { ...repo, name, dir, before };
  }

  type RetainedCheckout = ReturnType<typeof retainedCheckout>;

  async function stampRetained(
    repo: RetainedCheckout,
    rewriteEntry?: StampVerbDependencies["rewrite"],
  ) {
    const publications: Buffer[] = [];
    const got = await stampWith(
      ["--results", repo.dir, "--skill", repo.name, "--repo", repo.root],
      repo.root,
      {
        ...(rewriteEntry && { rewrite: rewriteEntry }),
        async publish(file, data) {
          assert.equal(file, repo.record);
          publications.push(Buffer.from(data));
          await diskPublish(file, data);
        },
      },
    );
    return { ...got, publications };
  }

  function assertStamped(
    repo: RetainedCheckout,
    got: Awaited<ReturnType<typeof stampRetained>>,
    method: GradingMethod,
  ) {
    assert.equal(got.code, 0, got.err);
    assert.equal(got.publications.length, 1);
    assert.equal(
      readFileSync(repo.record, "latin1"),
      repo.before.replace(
        "  zulu:\n",
        `  ${repo.name}:\n    last-evaluated: 2026-01-02\n    eval-status: passing\n    eval-digest: ${repo.digest}\n    grading-method: ${method}\n  zulu:\n`,
      ),
    );
  }

  test("a retained separate-provider-v1 run writes its grading method explicitly", async () => {
    const repo = retainedCheckout();
    writeCurrentRun(repo.dir, {
      variant: "passing",
      record: { name: repo.name, digest: repo.digest },
    });
    for (const scenario of defaultScenarios)
      setGrading(path.join(repo.dir, scenario, "claude.scorecard.json"));
    assertStamped(repo, await stampRetained(repo), "separate-provider-v1");
  });

  test("negative: a retained run omitting grading is refused before writing", async () => {
    const repo = retainedCheckout();
    writeCurrentRun(repo.dir, {
      variant: "passing",
      record: { name: repo.name, digest: repo.digest },
    });
    for (const scenario of defaultScenarios)
      dropGrading(path.join(repo.dir, scenario, "claude.scorecard.json"));
    const got = await stampRetained(repo);
    assert.equal(got.code, 1, got.err);
    assert.equal(got.out, "");
    assert.match(
      got.err,
      /^evals stamp: results are incomplete: claude has 0 cards, want 4/,
    );
    assert.deepEqual(got.publications, []);
    assert.equal(readFileSync(repo.record, "latin1"), repo.before);
  });

  test("cross-provider stamp binds the retained grader before updating synthetic metadata", async () => {
    const repo = retainedCheckout();
    writeCurrentRun(repo.dir, {
      variant: "passing",
      record: {
        name: repo.name,
        digest: repo.digest,
        providers: [
          {
            name: "claude",
            requestedModel: "claude-model",
            graderProvider: "agy",
          },
        ],
      },
    });
    for (const scenario of defaultScenarios)
      setGrading(path.join(repo.dir, scenario, "claude.scorecard.json"));
    const refused = await stampRetained(repo);
    assert.equal(refused.code, 1);
    assert.deepEqual(refused.publications, []);
    for (const scenario of defaultScenarios) {
      const file = path.join(repo.dir, scenario, "claude.scorecard.json");
      const card = JSON.parse(readFileSync(file, "utf8"));
      card.grading.grader.provider = "agy";
      writeFileSync(file, JSON.stringify(card));
    }
    const got = await stampRetained(repo);
    assertStamped(repo, got, "separate-provider-v1");
    assert.match(got.out, /grader: agy\/claude-model/);
  });
  function assertMissingGradingIncomplete(
    repo: RetainedCheckout,
    got: Awaited<ReturnType<typeof stampRetained>>,
    lane: string,
    wantCount: number,
  ) {
    assert.equal(got.code, 1, got.err);
    assert.equal(got.out, "");
    assert.match(
      got.err,
      new RegExp(
        `^evals stamp: results are incomplete: ${lane} has 0 cards, want ${wantCount}`,
      ),
    );
    assert.deepEqual(got.publications, []);
    assert.equal(readFileSync(repo.record, "latin1"), repo.before);
  }

  test("a current lane omitting grading refuses before writing even when another lane passes", async () => {
    const repo = retainedCheckout();
    writeCurrentRun(repo.dir, {
      variant: "provider-divergent",
      record: { name: repo.name, digest: repo.digest },
    });
    for (const scenario of defaultScenarios)
      dropGrading(path.join(repo.dir, scenario, "codex.scorecard.json"));
    assertMissingGradingIncomplete(repo, await stampRetained(repo), "codex", 4);
  });

  test("an explicit malformed current grading field leaves the run incomplete", async () => {
    const repo = retainedCheckout();
    writeCurrentRun(repo.dir, {
      variant: "passing",
      record: { name: repo.name, digest: repo.digest },
    });
    setGrading(path.join(repo.dir, "happy", "claude.scorecard.json"), true);
    const got = await stampRetained(repo);
    assert.equal(got.code, 1, got.err);
    assert.equal(got.out, "");
    assert.match(got.err, /results are incomplete:.*happy/);
    assert.deepEqual(got.publications, []);
    assert.equal(readFileSync(repo.record, "latin1"), repo.before);
  });

  test("a named control is checked and an unbound control stays outside stamp scoring", async () => {
    const repo = retainedCheckout("x");
    const providers = [{ name: "codex", requestedModel: "codex-model" }];
    const scenarios = ["happy"];
    writePairedRun(repo.dir, "clean", {
      name: repo.name,
      digest: repo.digest,
      providers,
      scenarios,
    });
    // Reuse the checked-in bytes for the otherwise identical without-skill packet.
    const pinned = new URL(
      "../../compare/fixtures/pinned-manifest/",
      import.meta.url,
    );
    const manifestFile = path.join(repo.dir, "configurations.json");
    const manifest = decodeConfigurationManifest(readFileSync(manifestFile));
    const unbound = decodeConfigurationManifest(
      readFileSync(new URL("configurations.json", pinned)),
    ).configurations!.find(({ name }) => name === "without_skill")!;
    manifest.providers = providers;
    manifest.scenarios = scenarios;
    manifest.configurations!.push(unbound);
    for (const configuration of manifest.configurations!)
      configuration.packets!.delete("edge");
    writeFileSync(manifestFile, encodeConfigurationManifest(manifest));
    cpSync(
      new URL(`${unbound.root}/`, pinned),
      path.join(repo.dir, unbound.root),
      { recursive: true },
    );
    const current = path.join(repo.dir, "happy", "codex.scorecard.json");
    const control = path.join(
      repo.dir,
      "controls",
      "old_skill",
      "happy",
      "codex.scorecard.json",
    );
    dropGrading(current);
    assertMissingGradingIncomplete(repo, await stampRetained(repo), "codex", 1);

    setGrading(current);
    dropGrading(
      path.join(repo.dir, unbound.root, "happy", "codex.scorecard.json"),
    );
    assertStamped(repo, await stampRetained(repo), "separate-provider-v1");

    // A missing named-control score is still allowed when current scoring is complete.
    unlinkSync(control);
    writeFileSync(repo.record, repo.before, "latin1");
    assertStamped(repo, await stampRetained(repo), "separate-provider-v1");
  });

  test("negative: a write that drops separate-provider-v1 is restored and refused", async () => {
    const repo = retainedCheckout();
    writeCurrentRun(repo.dir, {
      variant: "passing",
      record: { name: repo.name, digest: repo.digest },
    });
    for (const scenario of defaultScenarios)
      setGrading(path.join(repo.dir, scenario, "claude.scorecard.json"));
    const got = await stampRetained(repo, (data, name, values) =>
      Buffer.from(
        Buffer.from(rewrite(data, name, values))
          .toString("latin1")
          .replace(
            `    eval-digest: ${repo.digest}\n    grading-method: separate-provider-v1\n`,
            `    eval-digest: ${repo.digest}\n`,
          ),
        "latin1",
      ),
    );
    assert.equal(got.code, 1, got.err);
    assert.equal(got.out, "");
    assert.equal(
      got.err,
      "evals stamp: stamped record does not parse: .github/evals/skills.yaml: skills.fixture.grading-method must be separate-provider-v1\n",
    );
    assert.equal(got.publications.length, 2);
    assert.throws(
      () => parseRecord(got.publications[0]!),
      /skills\.fixture\.grading-method must be separate-provider-v1/,
    );
    assert.deepEqual(got.publications[1], Buffer.from(repo.before, "latin1"));
    assert.equal(readFileSync(repo.record, "latin1"), repo.before);
  });
});

describe("stamp prints what it recorded", () => {
  // oracle: TestStampSkillWritesThreeLines
  // oracle: TestStampRunsWithNoProviderOnPath (the io environment holds no PATH)
  test("a passing run stamps the record and prints the line with a 12-character digest prefix", async () => {
    const repo = checkout();
    const dir = path.join(repo.root, "run");
    const served = serving(dir, evalRun(dir, { digest: repo.digest }));
    const r = await stampWith(
      ["--results", dir, "--skill", "fixture", "--repo", repo.root],
      bareDirectory(),
      { reader: served.reader },
    );
    assert.equal(r.err, "");
    assert.equal(r.code, 0);
    assert.equal(
      r.out,
      `stamped: fixture in .github/evals/skills.yaml: passing 2026-01-02 digest ${repo.digest.slice(0, 12)} from ${dir} (claude/claude-model: passing; codex/codex-model: passing)\n`,
    );
    assert.equal(repo.digest.slice(0, 12).length, 12);
    assert.equal(readFileSync(repo.record, "latin1"), stamped(repo));
    assert.deepEqual(served.calls.dirs, [dir]);
  });

  // oracle: TestStampProviderDivergentStampsNeedsRevision
  test("a needs-revision lane shows its verdict in provider order", async () => {
    const repo = checkout();
    const dir = path.join(repo.root, "run");
    const run = evalRun(
      dir,
      {
        digest: repo.digest,
        providers: [
          { name: "codex", requestedModel: "codex-model" },
          { name: "claude", requestedModel: "claude-model" },
        ],
      },
      [lane("codex", "needs-revision"), lane("claude", "passing")],
      "needs-revision",
    );
    const r = await stampWith(
      ["--results", dir, "--skill", "fixture", "--repo", repo.root],
      repo.root,
      { reader: serving(dir, run).reader },
    );
    assert.equal(r.code, 0, r.err);
    assert.ok(
      r.out.endsWith(
        ` from ${dir} (codex/codex-model: needs-revision; claude/claude-model: passing)\n`,
      ),
      r.out,
    );
    assert.ok(r.out.includes(": needs-revision 2026-01-02 digest "), r.out);
  });

  test("negative: a provider with no current lane prints the verdict incomplete", async () => {
    const repo = checkout();
    const dir = path.join(repo.root, "run");
    const run = evalRun(dir, { digest: repo.digest }, [
      lane("claude", "passing"),
    ]);
    const r = await stampWith(
      ["--results", dir, "--skill", "fixture", "--repo", repo.root],
      repo.root,
      { reader: serving(dir, run).reader },
    );
    assert.equal(r.code, 0, r.err);
    assert.ok(
      r.out.endsWith(
        " (claude/claude-model: passing; codex/codex-model: incomplete)\n",
      ),
      r.out,
    );
  });

  test("negative: a model name with a control character is printed escaped", async () => {
    const repo = checkout();
    const dir = path.join(repo.root, "run");
    const run = evalRun(dir, {
      digest: repo.digest,
      providers: [{ name: "codex", requestedModel: "gpt\x1b[2J" }],
    });
    const r = await stampWith(
      ["--results", dir, "--skill", "fixture", "--repo", repo.root],
      repo.root,
      { reader: serving(dir, run).reader },
    );
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.endsWith(" (codex/gpt\\x1b[2J: passing)\n"), r.out);
    assert.ok(!r.out.includes("\x1b"), "no raw escape reaches stdout");
  });

  test("negative: a results path with a control character is printed escaped", async () => {
    const repo = checkout();
    const dir = path.join(repo.root, "run\x1b[2J");
    const run = evalRun(dir, { digest: repo.digest });
    const r = await stampWith(
      ["--results", dir, "--skill", "fixture", "--repo", repo.root],
      repo.root,
      { reader: serving(dir, run).reader },
    );
    assert.equal(r.code, 0, r.err);
    assert.ok(
      r.out.includes(` from ${path.join(repo.root, "run")}\\x1b[2J (`),
      r.out,
    );
    assert.ok(!r.out.includes("\x1b"), "no raw escape reaches stdout");
  });

  // oracle: TestStampRestampWritesNothing
  test("a repeated stamp prints the line again and leaves the record byte-identical", async () => {
    const repo = checkout();
    const dir = path.join(repo.root, "run");
    const argv = ["--results", dir, "--skill", "fixture", "--repo", repo.root];
    const deps = {
      reader: serving(dir, evalRun(dir, { digest: repo.digest })).reader,
    };
    const first = await stampWith(argv, repo.root, deps);
    const afterFirst = readFileSync(repo.record);
    const second = await stampWith(argv, repo.root, deps);
    assert.equal(first.code, 0, first.err);
    assert.equal(second.code, 0, second.err);
    assert.ok(
      first.out.startsWith("stamped: fixture in .github/evals/skills.yaml: "),
    );
    assert.equal(second.out, first.out);
    assert.equal(second.err, "");
    assert.deepEqual(readFileSync(repo.record), afterFirst);
  });

  test("negative: the record is stamped in the discovered checkout when --repo is absent", async () => {
    const repo = checkout();
    mkdirSync(path.join(repo.root, "nested"));
    const dir = path.join(repo.root, "run");
    const r = await stampWith(
      ["--results", dir, "--skill", "fixture"],
      path.join(repo.root, "nested"),
      { reader: serving(dir, evalRun(dir, { digest: repo.digest })).reader },
    );
    assert.equal(r.code, 0, r.err);
    assert.equal(readFileSync(repo.record, "latin1"), stamped(repo));
  });
});

describe("stamp arguments", () => {
  // oracle: TestStampArgumentErrors
  test("negative: --results and --skill are required and no argument is positional", async () => {
    const repo = checkout();
    for (const argv of [
      [],
      ["--results", "run"],
      ["--skill", "fixture"],
      ["--results", "", "--skill", "fixture"],
      ["--results", "run", "--skill", ""],
      ["--results", "run", "--skill", "fixture", "stray"],
    ]) {
      const served = serving(path.join(repo.root, "run"), new Error("unused"));
      const r = await stampWith(argv, repo.root, { reader: served.reader });
      assert.equal(r.code, 2, argv.join(" "));
      assert.equal(r.err, "evals stamp: --results and --skill are required\n");
      assert.equal(r.out, "");
      assert.equal(served.calls.bound, 0, "no reader is bound");
    }
  });

  test("negative: an unknown flag exits 2 with the flag package text and the usage", async () => {
    const r = await stampWith(["--bogus"], tmpdir());
    assert.equal(r.code, 2);
    assert.ok(
      r.err.startsWith("flag provided but not defined: -bogus\n"),
      r.err,
    );
    assert.ok(r.err.includes("Usage of evals stamp:"), r.err);
    assert.equal(r.out, "");
  });

  test("--help prints the flags on stdout and exits 0", async () => {
    for (const flag of ["-h", "--help"]) {
      const r = await stampWith([flag], tmpdir());
      assert.equal(r.code, 0);
      assert.ok(r.out.startsWith("Usage of evals stamp:\n"), r.out);
      for (const name of ["-results", "-skill", "-repo"])
        assert.ok(r.out.includes(name), name);
      assert.equal(r.err, "");
    }
  });

  // oracle: TestStampArgumentErrors (unsafe skill identifier)
  test("negative: an unsafe skill name exits 2 with the name rule's message", async () => {
    const repo = checkout();
    let want = "";
    try {
      validateName("a b");
    } catch (error) {
      want = (error as Error).message;
    }
    assert.equal(
      want,
      `unsafe skill identifier "a b": use one directory name with letters, digits, '-' or '_'`,
    );
    for (const skill of ["a b", "../x", "-x", "x\n"]) {
      const served = serving(path.join(repo.root, "run"), new Error("unused"));
      const r = await stampWith(
        ["--results", "run", "--skill", skill, "--repo", repo.root],
        repo.root,
        { reader: served.reader },
      );
      assert.equal(r.code, 2, JSON.stringify(skill));
      if (skill === "a b") assert.equal(r.err, `evals stamp: ${want}\n`);
      else
        assert.ok(
          r.err.startsWith("evals stamp: unsafe skill identifier "),
          r.err,
        );
      assert.equal(r.out, "");
      assert.equal(served.calls.bound, 0);
    }
  });

  test("negative: no --repo and a working directory outside any checkout exits 2", async () => {
    const served = serving("unused", new Error("unused"));
    const r = await stampWith(
      ["--results", "run", "--skill", "fixture"],
      bareDirectory(),
      { reader: served.reader },
    );
    assert.equal(r.code, 2);
    assert.equal(r.err, "evals stamp: no checkout found; pass --repo\n");
    assert.equal(r.out, "");
    assert.equal(served.calls.bound, 0);
  });

  test("negative: a relative --results resolves against --repo, not the working directory", async () => {
    const repo = checkout();
    // The working directory sits in a different checkout, so a path resolved
    // against the discovered root would name another run.
    const other = checkout();
    mkdirSync(path.join(other.root, "nested"));
    const dir = path.join(repo.root, "runs", "a");
    const served = serving(dir, evalRun(dir, { digest: repo.digest }));
    const r = await stampWith(
      [
        "--results",
        path.join("runs", "a"),
        "--skill",
        "fixture",
        "--repo",
        repo.root,
      ],
      path.join(other.root, "nested"),
      { reader: served.reader },
    );
    assert.equal(r.err, "");
    assert.equal(r.code, 0);
    assert.deepEqual(served.calls.dirs, [dir]);
    assert.ok(r.out.includes(` from ${dir} (`), r.out);
  });

  test("negative: a relative --results resolves against the discovered root without --repo", async () => {
    const repo = checkout();
    mkdirSync(path.join(repo.root, "nested"));
    const dir = path.join(repo.root, "runs", "a");
    const served = serving(dir, evalRun(dir, { digest: repo.digest }));
    const r = await stampWith(
      ["--results", path.join("runs", "a"), "--skill", "fixture"],
      path.join(repo.root, "nested"),
      { reader: served.reader },
    );
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(served.calls.dirs, [dir]);
  });

  test("negative: a relative --results that escapes the root exits 2", async () => {
    const repo = checkout();
    const served = serving("unused", new Error("unused"));
    const r = await stampWith(
      [
        "--results",
        path.join("..", "x"),
        "--skill",
        "fixture",
        "--repo",
        repo.root,
      ],
      repo.root,
      { reader: served.reader },
    );
    assert.equal(r.code, 2);
    assert.ok(r.err.startsWith("evals stamp: --results "), r.err);
    assert.ok(r.err.includes("resolves outside the repository root"), r.err);
    assert.equal(r.out, "");
    assert.equal(served.calls.bound, 0);
  });

  test("the reader is bound only once the arguments are accepted", async () => {
    const repo = checkout();
    const dir = path.join(repo.root, "run");
    const served = serving(dir, evalRun(dir, { digest: repo.digest }));
    const ok = await stampWith(
      ["--results", dir, "--skill", "fixture", "--repo", repo.root],
      repo.root,
      { reader: served.reader },
    );
    assert.equal(ok.code, 0, ok.err);
    assert.equal(served.calls.bound, 1);
  });
});

describe("stamp refusals", () => {
  test("negative: a run for another skill exits 1 and leaves the record", async () => {
    const repo = checkout();
    const before = readFileSync(repo.record);
    const dir = path.join(repo.root, "run");
    const run = evalRun(dir, { name: "a", digest: repo.digest });
    const r = await stampWith(
      ["--results", dir, "--skill", "b", "--repo", repo.root],
      repo.root,
      { reader: serving(dir, run).reader },
    );
    assert.equal(r.code, 1);
    assert.equal(
      r.err,
      "evals stamp: results evaluated skill a, not skill b\n",
    );
    assert.equal(r.out, "");
    assert.deepEqual(readFileSync(repo.record), before);
  });

  // oracle: TestStampRefusesRunWithoutCycleRecord
  test("negative: a missing run reads as one that needs evals cycle", async () => {
    const repo = checkout();
    const dir = path.join(repo.root, "run");
    const r = await stampWith(
      ["--results", dir, "--skill", "fixture", "--repo", repo.root],
      repo.root,
      {
        reader: serving(path.join(repo.root, "elsewhere"), new Error("x"))
          .reader,
      },
    );
    assert.equal(r.code, 1);
    assert.equal(
      r.err,
      `evals stamp: no cycle.json in ${dir}: stamp needs a run from evals cycle\n`,
    );
  });

  // oracle: TestStampRefusesCheckoutWithoutRecord
  test("negative: a checkout without the record exits 1 naming the root", async () => {
    const repo = checkout(true);
    const dir = path.join(repo.root, "run");
    const r = await stampWith(
      ["--results", dir, "--skill", "fixture", "--repo", repo.root],
      repo.root,
      { reader: serving(dir, evalRun(dir, { digest: repo.digest })).reader },
    );
    assert.equal(r.code, 1);
    assert.equal(
      r.err,
      `evals stamp: no .github/evals/skills.yaml in ${repo.root}\n`,
    );
    assert.equal(r.out, "");
  });

  // oracle: TestStampRefusesRecordWithoutSkillsBlock
  test("negative: a record without a skills block exits 1 and leaves the record", async () => {
    const repo = checkout();
    const header = readFileSync(repo.record, "latin1").split("skills:\n")[0]!;
    writeFileSync(repo.record, header, "latin1");
    const dir = path.join(repo.root, "run");
    const r = await stampWith(
      ["--results", dir, "--skill", "fixture", "--repo", repo.root],
      repo.root,
      { reader: serving(dir, evalRun(dir, { digest: repo.digest })).reader },
    );
    assert.equal(r.code, 1);
    assert.ok(
      r.err.startsWith("evals stamp: .github/evals/skills.yaml: "),
      r.err,
    );
    assert.equal(r.out, "");
    assert.equal(readFileSync(repo.record, "latin1"), header);
  });
});

describe("stamp warnings", () => {
  const changesZulu: StampVerbDependencies["rewrite"] = (data, name, values) =>
    Buffer.from(
      Buffer.from(rewrite(data, name, values))
        .toString("latin1")
        .replace(
          "  zulu:\n    last-evaluated: never\n",
          "  zulu:\n    last-evaluated: 2026-01-01\n",
        ),
      "latin1",
    );
  const closeWarning =
    "publish skills.yaml: publication succeeded; close output root: root close failed";

  // oracle: TestStampTreatsCloseRootFailureAfterRenameAsPublished
  test("negative: a publication whose close failed prints its warning before the success line", async () => {
    const repo = checkout();
    const dir = path.join(repo.root, "run");
    const r = await stampWith(
      ["--results", dir, "--skill", "fixture", "--repo", repo.root],
      repo.root,
      {
        reader: serving(dir, evalRun(dir, { digest: repo.digest })).reader,
        async publish(file, data) {
          writeFileSync(file, data);
          throw new PublishedCloseError(
            path.basename(file),
            new Error("root close failed"),
          );
        },
      },
    );
    assert.equal(r.code, 0);
    assert.equal(r.err, `evals stamp: warning: ${closeWarning}\n`);
    assert.ok(
      r.out.startsWith(
        "stamped: fixture in .github/evals/skills.yaml: passing",
      ),
    );
    assert.equal(readFileSync(repo.record, "latin1"), stamped(repo));
  });

  // oracle: TestStampReportsFailedRestore (with a close warning before the refusal)
  test("negative: a warning is printed before the refusal that follows it", async () => {
    const repo = checkout();
    const dir = path.join(repo.root, "run");
    let writes = 0;
    const r = await stampWith(
      ["--results", dir, "--skill", "fixture", "--repo", repo.root],
      repo.root,
      {
        reader: serving(dir, evalRun(dir, { digest: repo.digest })).reader,
        rewrite: changesZulu,
        async publish(file, data) {
          if (++writes > 1) throw new Error("disk full");
          writeFileSync(file, data);
          throw new PublishedCloseError(
            path.basename(file),
            new Error("root close failed"),
          );
        },
      },
    );
    assert.equal(r.code, 1);
    assert.equal(
      r.err,
      `evals stamp: warning: ${closeWarning}\nevals stamp: stamp did not record only skills.fixture in .github/evals/skills.yaml, and restoring the original failed: disk full\n`,
    );
    assert.equal(r.out, "");
  });
});

describe("stamp validates the skill name for the cycle verbs", () => {
  test("negative: validateCycleSkill is the packet name rule", () => {
    assert.equal(stampVerb.validateCycleSkill, validateName);
    for (const name of ["fixture", "a-b_c9"])
      assert.doesNotThrow(() => stampVerb.validateCycleSkill(name));
    for (const name of ["", "a b", "a/b", "-a", "a\n", "..", "a.b"])
      assert.throws(() => stampVerb.validateCycleSkill(name), {
        message: `unsafe skill identifier ${JSON.stringify(name)}: use one directory name with letters, digits, '-' or '_'`,
      });
  });
});

describe("stamp with the real publication", () => {
  const slowStorage =
    process.platform !== "win32" || Boolean(process.env.AGENTICS_EVALS_SLOW);
  test(
    "the default publish writes the stamped record",
    {
      skip:
        !slowStorage &&
        "storage roots take seconds on Windows (AGENTICS_EVALS_SLOW=1)",
    },
    async () => {
      const repo = checkout();
      const dir = path.join(repo.root, "run");
      const io = fakeIo({ cwd: repo.root, env: {} });
      const code = await stampVerb.runStamp(
        ["--results", dir, "--skill", "fixture", "--repo", repo.root],
        io,
        { reader: serving(dir, evalRun(dir, { digest: repo.digest })).reader },
      );
      assert.equal(code, 0, io.stderrText);
      assert.equal(readFileSync(repo.record, "latin1"), stamped(repo));
    },
  );

  test("stamping a separate-grader run records separate-provider-v1 and reports grader models on stdout", async () => {
    const repo = checkout();
    const dir = path.join(repo.root, "run");
    const run = evalRun(
      dir,
      {
        digest: repo.digest,
        providers: [
          {
            name: "claude",
            requestedModel: "claude-haiku-5-5",
            graderModel: "claude-sonnet-5-6",
          },
          {
            name: "codex",
            requestedModel: "gpt-6-luna",
            graderModel: "gpt-6.1-terra",
          },
        ],
      },
      [lane("claude", "passing"), lane("codex", "passing")],
    );
    run.GradingMethod = "separate-provider-v1";
    const r = await stampWith(
      ["--results", dir, "--skill", "fixture", "--repo", repo.root],
      repo.root,
      { reader: serving(dir, run).reader },
    );
    assert.equal(r.code, 0, r.err);
    assert.equal(r.err, "");
    assert.ok(
      r.out.endsWith(
        ` from ${dir} (claude/claude-haiku-5-5 [grader: claude-sonnet-5-6]: passing; codex/gpt-6-luna [grader: gpt-6.1-terra]: passing)\n`,
      ),
      r.out,
    );
    assert.equal(
      parseRecord(readFileSync(repo.record)).skills.fixture!.gradingMethod,
      "separate-provider-v1",
    );
  });
});
