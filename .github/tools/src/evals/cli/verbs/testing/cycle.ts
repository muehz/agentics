import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createSandbox, type Sandbox } from "../../../compare/fixture.ts";
import { providerFixture } from "../../../compare/provider/fixture.ts";
import { separateGradingEnv } from "../../../compare/provider/responders.ts";
import { runWithShimLifecycle } from "../../../compare/provider/shim-lifecycle.ts";
import {
  shimServices,
  type ShimServicesOptions,
} from "../../../compare/provider/shim-services.ts";
import type { ScenarioService } from "../../../compare/scenario.ts";
import type { RawShimRecord } from "../../../compare/shims/records.ts";
import { ownerUnavailable } from "../../../compare/testing/owner.ts";
import { canonicalTmpdir } from "../../../compare/testing/tmp.ts";
import { sliceBankSubScenarios } from "../../../bank/structure.ts";
import { defaultSubScenarioChunkSize } from "../../../cycle/config.ts";
import type { ProviderRequest } from "../../../provider/types.ts";
import { requiredSet } from "../../../reader/coverage.ts";
import { fixtureGraderPaths } from "../../../compare/provider/responders.ts";
import { pagesFor, renderPage } from "../../../reader/paging.ts";
import { fakeIo, type FakeIo } from "../../testing/fake-io.ts";
import { run } from "../cycle.ts";

export const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
export const scenarios = ["happy", "edge", "routing_boundary", "adversarial"];
// The observation window of every shim service: a cycle that launches a
// provider must end inside it.
const cycleBudgetMs = 1_800_000;
// The forge packets hold its whole reference tree, so on Windows each of its
// lanes takes about ten minutes to stage and its cycle about an hour.
export const forgeBudgetMs = 7_200_000;
// Each test file runs in its own process and disposes these in a file-level
// after hook.
export const temps: string[] = [];
export const sandboxes: Sandbox[] = [];

/** A committed provider fixture repository. */
export function fixtureBox(): Sandbox {
  const box = createSandbox();
  sandboxes.push(box);
  providerFixture({ sandbox: box, repoRoot });
  return box;
}

/** A fresh directory outside every fixture checkout. */
export function tempDir(): string {
  const dir = mkdtempSync(join(canonicalTmpdir(), "agentics-cycle-verb-"));
  temps.push(dir);
  return dir;
}

export function io(cwd: string, env: NodeJS.ProcessEnv): FakeIo {
  return fakeIo({ cwd, env });
}

export type Recorded = RawShimRecord[];

/**
 * Runs `body` with shims first on the PATH of `service.env`, then observes
 * the recorded processes and releases them. The observation comes before the
 * release because a released descendant stops, which would hide a survivor.
 * Returns the shim records read before the service removed them.
 */
export async function withShims(
  options: ShimServicesOptions,
  box: Sandbox,
  body: (service: ScenarioService, recordDir: string) => Promise<void>,
): Promise<Recorded> {
  const service = await shimServices({
    scenarioTimeoutMs: cycleBudgetMs,
    ...options,
    env: { ...separateGradingEnv, ...options.env },
  })({
    sandbox: box,
    repoRoot,
  });
  const { records } = await runWithShimLifecycle(service, body);
  return records;
}

type ShimCall = Extract<RawShimRecord, { role: "shim" }>;

export function shimCalls(records: Recorded): ShimCall[] {
  return records.flatMap((record) => (record.role === "shim" ? [record] : []));
}

/** How many chunks an asset's scenario is run and graded in; 1 is single-shot. */
export type ChunkCount = (asset: string, scenario: string) => number;

/** Counts chunks from the banks of the checkout at `root`, so a bank edit moves the expectation. */
export function bankChunks(
  root: string,
  chunkSize = defaultSubScenarioChunkSize,
): ChunkCount {
  return (asset, scenario) => {
    const skill = asset.split("/")[1]!;
    const bank = readFileSync(
      join(root, ".github", "evals", "skills", `${skill}.md`),
      "latin1",
    );
    return sliceBankSubScenarios(bank, scenario, chunkSize)?.length ?? 1;
  };
}

/** The directories that hold a scenario's stage streams: its own, or one per chunk. */
export function stageDirectories(out: string, chunks: number): string[] {
  if (chunks === 1) return [out];
  return Array.from({ length: chunks }, (_, i) =>
    join(out, "chunks", `chunk-${String(i + 1).padStart(2, "0")}`),
  );
}

/** Optional expectations for chunked scenarios, multi-turn scenarios, or retried graders. */
export interface AttemptCallOptions {
  /** Expected chunk count of an asset's scenario (defaults to 1). */
  expectedChunks?: ChunkCount;
  /** Expected total subject calls per scenario (defaults to >= expectedChunks to allow multi-turn dispatch). */
  expectedSubjects?: Readonly<Record<string, number>>;
  /** Expected grader invocations per subject (defaults to 1). */
  graderAttempts?: number;
  /**
   * When true, chunked scenarios that fail early may have fewer than
   * `chunks * graderAttempts` grader calls because sibling chunks cancel.
   */
  allowAbortedChunks?: boolean;
  /**
   * How many finished cycles the records cover (defaults to exactly 1). The
   * shims' output names no CLI version, so a cycle asks each provider it used,
   * as a lane or as a grader, for `--version` exactly once after its last lane.
   * A standalone run has no terminal record and asks nothing, so it passes 0.
   */
  finishedCycles?: number;
}

/**
 * Takes out the version calls of finished cycles after checking their exact
 * number, arguments and place, and returns every other call.
 */
function withoutVersionCalls(
  calls: readonly ShimCall[],
  finishedCycles: number,
): ShimCall[] {
  const asks = ({ argv }: ShimCall) => argv.includes("--version");
  for (const provider of new Set(calls.map(({ lane }) => lane))) {
    // A call index counts the calls of one provider.
    const own = calls
      .filter(({ lane }) => lane === provider)
      .sort((a, b) => a.callIndex - b.callIndex);
    assert.deepEqual(
      own.filter(asks).map(({ argv }) => argv),
      Array.from({ length: finishedCycles }, () => ["--version"]),
      `${provider}: version calls`,
    );
    if (finishedCycles > 0)
      assert.ok(
        asks(own.at(-1)!),
        `${provider}: a lane follows its version call`,
      );
  }
  return calls.filter((call) => !asks(call));
}

/** These tests run one attempt for each configured lane and packet identity. */
export function attemptCalls(
  records: Recorded,
  graded: boolean,
  options: AttemptCallOptions = {},
) {
  const allCalls = withoutVersionCalls(
    shimCalls(records),
    options.finishedCycles ?? 1,
  );
  const attempts = new Map<string, ShimCall[]>();
  const isGrader = ({ stdin }: ShimCall) =>
    stdin.startsWith("You are an independent read-only grader. ");
  const identity = (call: ShimCall) =>
    JSON.stringify([call.lane, call.asset, call.scenario, call.configuration]);
  const graderCalls = allCalls.filter(isGrader);
  // A subject session is not told its scenario, and a resumed turn is not told
  // its asset either: that is the asset of the turn before it in the same
  // place. Otherwise the call belongs to the one graded attempt that agrees
  // with what it does know.
  const resumed = new Map<ShimCall, string>();
  const opened = new Map<string, string>();
  for (const call of [...allCalls].sort((a, b) => a.callIndex - b.callIndex)) {
    if (isGrader(call)) continue;
    const place = JSON.stringify([
      call.lane,
      call.scenario,
      call.configuration,
    ]);
    if (call.asset !== "") opened.set(place, call.asset);
    else resumed.set(call, opened.get(place) ?? "");
  }
  const attemptKey = (call: ShimCall) => {
    if (isGrader(call)) return identity(call);
    const asset = resumed.get(call) ?? call.asset;
    const keys = new Set(
      graderCalls
        .filter(
          (grader) =>
            grader.lane === call.lane &&
            grader.configuration === call.configuration &&
            (asset === "" || grader.asset === asset) &&
            (call.scenario === "" || grader.scenario === call.scenario),
        )
        .map(identity),
    );
    return keys.size === 1 ? [...keys][0]! : identity(call);
  };
  for (const call of allCalls) {
    const key = attemptKey(call);
    let calls = attempts.get(key);
    if (!calls) attempts.set(key, (calls = []));
    calls.push(call);
  }
  const graderAttempts = options.graderAttempts ?? 1;
  return [...attempts].map(([key, calls]) => {
    const [, asset, scenario] = JSON.parse(key) as [string, string, string];
    const expectedChunks = options.expectedChunks?.(asset, scenario) ?? 1;
    const expectedSubjects = options.expectedSubjects?.[scenario];
    const subjects = calls
      .filter(
        ({ stdin }) =>
          !stdin.startsWith("You are an independent read-only grader. "),
      )
      .sort((a, b) => a.callIndex - b.callIndex);
    const graders = calls
      .filter(({ stdin }) =>
        stdin.startsWith("You are an independent read-only grader. "),
      )
      .sort((a, b) => a.callIndex - b.callIndex);
    assert.equal(subjects.length + graders.length, calls.length, key);
    if (options.allowAbortedChunks && expectedChunks > 1) {
      assert.ok(
        subjects.length >= 1,
        `${key}: subjects=${subjects.length}, expected >= 1`,
      );
      if (graded) {
        assert.ok(
          graders.length >= graderAttempts &&
            graders.length <= expectedChunks * graderAttempts,
          `${key}: graders=${graders.length}, expected ${graderAttempts}..${expectedChunks * graderAttempts}`,
        );
      } else {
        assert.equal(graders.length, 0, key);
      }
    } else {
      if (expectedSubjects !== undefined) {
        assert.equal(subjects.length, expectedSubjects, key);
      } else {
        assert.ok(
          subjects.length >= expectedChunks,
          `${key}: subjects=${subjects.length}, expected >= ${expectedChunks}`,
        );
      }
      assert.equal(
        graders.length,
        graded ? expectedChunks * graderAttempts : 0,
        key,
      );
    }
    const subject = subjects[0];
    assert.ok(subject, `missing subject for ${key}`);
    const grader = graders[0];
    if (graded) {
      assert.ok(grader, `missing grader for ${key}`);
      assert.ok(grader.callIndex > subject.callIndex, key);
      assert.notEqual(grader.cwd, subject.cwd, key);
    }
    return { subject, grader, subjects, graders };
  });
}

export function assertStageStreams(out: string, lane: string): void {
  const subject = readFileSync(join(out, `${lane}.stdout`), "utf8");
  const grader = readFileSync(join(out, `${lane}.grader.stdout.txt`), "utf8");
  assert.match(subject, /Completed the fixture scenario\./);
  // The grader reads the reply as evidence, so Copilot's stream shows it in
  // reader results. It must never be the grader's own output.
  const own = grader
    .split("\n")
    .filter((line) => !line.startsWith('{"type":"tool.execution_complete",'))
    .join("\n");
  assert.match(own, /routing_accuracy/);
  assert.doesNotMatch(own, /Completed the fixture scenario\./);
}

/** Every regular file below `dir`, as the shim lists its working directory. */
export function packetFiles(
  dir: string,
  prefix = "",
): { path: string; sha256: string }[] {
  return readdirSync(join(dir, prefix), { withFileTypes: true })
    .flatMap((entry) => {
      const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) return packetFiles(dir, rel);
      return [
        {
          path: rel,
          sha256: createHash("sha256")
            .update(readFileSync(join(dir, rel)))
            .digest("hex"),
        },
      ];
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Runs one claude cycle of `skill` in `mode` and returns its output and receipts. */
export async function cycleInMode(
  mode: string,
  skill = "handoff",
  budgetMs = cycleBudgetMs,
) {
  const box = fixtureBox();
  const out = join(tempDir(), "out");
  let code = -1;
  let got!: FakeIo;
  const records = await withShims(
    { lanes: ["claude"], mode, scenarioTimeoutMs: budgetMs },
    box,
    async (s) => {
      got = io(box.root, s.env!);
      code = await run(
        ["--skill", skill, "--claude", "m", "--repo", box.root, "--out", out],
        got,
      );
    },
  );
  return { code, got, out, records, root: box.root };
}

/**
 * Writes a minimal packet into `dir` for a stand-in cycle engine: a
 * `prompt.md` naming a target, a bank and a rubric, and those three files.
 * Returns the prompt's bytes, which the engine passes to the launch.
 */
export function writeReaderPacket(dir: string): Uint8Array {
  const files: Record<string, string> = {
    "skills/demo/SKILL.md": "# demo\n",
    ".github/evals/skills/demo.md": "# demo scenario bank\n",
    "rubric.md": "# Rubric\n",
  };
  const prompt = Buffer.from(
    "Target: skills/demo/SKILL.md - read it in full first\n" +
      "Pinned scenario bank: .github/evals/skills/demo.md\n" +
      "Rubric: rubric.md\n",
  );
  for (const [path, text] of Object.entries(files)) {
    const file = join(dir, ...path.split("/"));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  writeFileSync(join(dir, "prompt.md"), prompt);
  return prompt;
}

/**
 * Plays the packet reader of an in-process fake provider: closes the request's
 * reader handles as the provider run does, and writes a log in which every
 * page of the prompt's required set was served. Returns the stdout lines that
 * show Copilot each page; other lanes and requests without a reader get "".
 * A prompt without the required lines leaves a log with only its start.
 */
export function readEveryPage(req: ProviderRequest): string {
  const reader = req.reader;
  if (!reader) return "";
  closeSync(reader.mcpConfig.fd);
  closeSync(reader.log.fd);
  return writeReaderPages(req);
}

/** Write page receipts when the transport owns the reader handles. */
export function writeReaderPages(req: ProviderRequest): string {
  const reader = req.reader;
  if (!reader) return "";
  let required: string[] = [];
  try {
    const prompt = readFileSync(req.promptFile, "utf8");
    if (reader.role === "grader") {
      required = fixtureGraderPaths(prompt);
    } else if (reader.role === "session") {
      // Only a conversation's first message names the skill to read; later
      // turns leave a log with only its start.
      const target = /read `([^`]+)` in full/.exec(prompt)?.[1];
      required = target === undefined ? [] : [target];
    } else {
      required = requiredSet(prompt);
    }
  } catch {
    // The engine fails such a lane on the prompt; the log stays minimal.
  }
  const log: Record<string, unknown>[] = [
    {
      ts: "t",
      tool: "start",
      files: required.length,
      pageBytes: reader.pageBytes,
    },
  ];
  let events = "";
  for (const path of required) {
    const bytes = readFileSync(join(req.packetDir, ...path.split("/")));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const ranges = pagesFor(bytes, Buffer.byteLength(path), reader.pageBytes);
    for (let page = 1; page <= ranges.length; page++) {
      log.push({
        ts: "t",
        tool: "read_packet_file",
        path,
        page,
        pages: ranges.length,
        bytes: ranges[page - 1]!.end - ranges[page - 1]!.start,
        sha256,
        ok: true,
      });
      const content = renderPage(path, bytes, ranges, page, sha256);
      events += `${JSON.stringify({ type: "tool.execution_complete", data: { success: true, result: { content } } })}\n`;
    }
  }
  writeFileSync(
    reader.log.path,
    log.map((entry) => JSON.stringify(entry) + "\n").join(""),
  );
  return req.lane === "copilot" ? events : "";
}

/** A fixture whose handoff bank fails structural conformance. */
export function brokenBankBox(): Sandbox {
  const box = fixtureBox();
  const bank = box.read(".github/evals/skills/handoff.md").toString();
  assert.ok(bank.includes("\n## edge\n"));
  box.write(
    ".github/evals/skills/handoff.md",
    bank.replace("\n## edge\n", "\n## edgy\n"),
  );
  box.commitAll("break the bank", "2026-01-01T00:00:00Z");
  return box;
}

// A full cycle builds four packets and launches four provider calls; on
// Windows every storage operation starts a PowerShell helper, which puts one
// cycle past ten minutes.
const cyclesFast =
  process.platform !== "win32" || Boolean(process.env.AGENTICS_EVALS_SLOW);
export const slow = {
  timeout: cycleBudgetMs + 300_000,
  skip:
    ownerUnavailable ||
    (!cyclesFast &&
      "a full cycle takes minutes on Windows (AGENTICS_EVALS_SLOW=1)"),
};

// The lane deadline covers staging and launch, which take over a minute on a
// loaded Windows host, and a shim descendant ends itself 120 s after it
// starts. Below 120 s, a descendant seen before its deadline is still live
// when the deadline fires, and stays live for at least ten more seconds
// unless the tree kill ends it. POSIX hosts stage and launch much faster while
// still needing headroom for five concurrent lanes under loaded test runs.
export const laneTimeout = process.platform === "win32" ? "110s" : "15s";
export const laneTimeoutText = process.platform === "win32" ? "1m50s" : "15s";
