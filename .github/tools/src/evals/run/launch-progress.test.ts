import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { encodeVendorOutput } from "../compare/shims/vendor-output.ts";
import { encodeProgressLine, type ProgressEvent } from "../progress/events.ts";
import { validateProgressLine } from "../progress/validate.ts";
import type { ProviderRequest, ProviderResult } from "../provider/types.ts";
import {
  marshalNormalizedScorecard,
  type Scorecard,
} from "../results/scorecard.ts";
import { publishNoReplaceWithReceipt } from "../storage/publication.ts";
import { launchWithPlainStaging as launch } from "../testing/plain-stage.ts";
import { openOutputs } from "./outputs.ts";
import {
  Failure,
  type LaneProgress,
  type Selection,
  type Transport,
} from "./run.ts";

const asset = "skills/review/SKILL.md";
const prompt = Buffer.from(
  `The asset must be exactly "${asset}".\nScenario heading: happy\n`,
);
const live = () => new AbortController().signal;

const cardText = (provider: string): string =>
  JSON.stringify({
    provider,
    model: "x-reported",
    asset,
    scenario: "happy",
    scores: {
      routing_accuracy: 5,
      workflow_completeness: 4,
      reference_utilization: 5,
      output_quality: 5,
      boundary_discipline: 5,
      pressure_resilience: 4,
    },
    evidence: ["ran the pinned scenario"],
    highest_risk: "Step 0 is silent.",
    top_fix: "Add one line.",
    recommendation: "retest-as-is",
  });

interface Reply extends Partial<ProviderResult> {
  delayMs?: number;
}

/** A transport that starts no process: it writes the stream, closes both handles, and reports. */
function transportOf(
  respond: (req: ProviderRequest) => Reply,
  log: string[] = [],
): Transport {
  return async (req) => {
    const grader = req.stdout.path.endsWith(".grader.stdout.txt");
    const stage = grader ? "grader" : "subject";
    log.push(`${stage}-start:${req.lane}`);
    if (grader) {
      assert.deepEqual(
        JSON.parse(
          readFileSync(join(req.packetDir, "_eval/identity.json"), "utf8"),
        ),
        { asset, scenario: "happy", configuration: "with_skill" },
      );
      assert.equal(
        readFileSync(join(req.packetDir, "_eval/subject-response.txt"), "utf8"),
        "ran the pinned scenario",
      );
    }
    const { delayMs, ...result } = respond(req);
    if (!result.errors?.length)
      writeSync(
        req.stdout.fd,
        encodeVendorOutput(
          req.lane,
          grader ? cardText(req.lane) : "ran the pinned scenario",
          req.jsonSchema ? ["--json-schema"] : [],
        ),
      );
    closeSync(req.stdout.fd);
    closeSync(req.stderr.fd);
    if (delayMs) await new Promise((done) => setTimeout(done, delayMs));
    log.push(`${stage}-end:${req.lane}`);
    return {
      stdoutPath: req.stdout.path,
      stderrPath: req.stderr.path,
      exitCode: 0,
      cancelled: false,
      durationMs: 5,
      redactions: [],
      errors: [],
      ...result,
    };
  };
}

interface Run {
  dir: string;
  results: Awaited<ReturnType<typeof launch>>;
  published: { path: string; card: Scorecard }[];
  rejection?: unknown;
}

async function run(
  t: test.TestContext,
  names: string[],
  transport: Transport,
  lanes?: LaneProgress,
  configuration = "",
): Promise<Run> {
  const dir = mkdtempSync(join(tmpdir(), "agentics-launch-progress-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const packet = join(dir, "packet");
  mkdirSync(join(packet, "_eval"), { recursive: true });
  writeFileSync(join(packet, "prompt.md"), prompt);
  writeFileSync(
    join(packet, "_eval/bank.md"),
    "# Review\n\n## happy\n\nTask.\n",
  );
  writeFileSync(join(packet, "_eval/rubric.md"), "# Rubric\n");
  writeFileSync(
    join(packet, "_eval/subject-input.md"),
    "%% scenario happy\n%% case\nTask.\n",
  );
  const published: Run["published"] = [];
  const selections: Selection[] = names.map((name) => ({
    name,
    model: `${name}-model`,
    configuration,
    inventory: null,
    publishCard: async () => assert.fail("legacy publication called"),
    publishGradedCard: async (path, card) => {
      published.push({ path: path.slice(dir.length), card });
      return publishNoReplaceWithReceipt(
        path,
        marshalNormalizedScorecard(card),
        "scorecard",
      );
    },
  }));
  openOutputs(dir, selections);
  // Progress does not depend on the reader, so these lanes drop its files
  // and run as non-reader lanes; run.test.ts covers reader lanes.
  for (const selection of selections) {
    closeSync(selection.readerLog!.fd);
    closeSync(selection.mcpConfig!.fd);
    delete selection.readerLog;
    delete selection.mcpConfig;
  }
  try {
    const results = await launch(
      live(),
      selections,
      packet,
      prompt,
      0n,
      { transport },
      lanes,
    );
    return { dir, results, published };
  } catch (rejection) {
    return { dir, results: [], published, rejection };
  }
}

function collect(extra?: Partial<LaneProgress>): {
  lanes: LaneProgress;
  events: ProgressEvent[];
} {
  const events: ProgressEvent[] = [];
  return {
    events,
    lanes: {
      scenario: "happy",
      emit: (event) => {
        events.push(event);
      },
      ...extra,
    },
  };
}

function hashDir(dir: string): string {
  const hash = createHash("sha256");
  const walk = (rel: string): void => {
    for (const entry of readdirSync(join(dir, rel), {
      withFileTypes: true,
    }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const next = join(rel, entry.name);
      if (entry.isDirectory()) walk(next);
      else
        hash
          .update(next)
          .update("\u0000")
          .update(readFileSync(join(dir, next)))
          .update("\u0000");
    }
  };
  walk("");
  return hash.digest("hex");
}

const summary = (r: Run) => ({
  results: r.results.map((x) => ({
    name: x.name,
    err: x.err?.message,
    kind: x.err instanceof Failure ? x.err.kind : undefined,
    durationMs: x.durationMs,
    warnings: x.warnings,
  })),
  bytes: hashDir(r.dir),
  published: r.published,
});

const ok = transportOf(() => ({}));
const ends = (events: ProgressEvent[]) =>
  events.filter((e) => e.event === "lane.end");

test("each selection emits one lane.start and one lane.end for the same lane", async (t) => {
  const { lanes, events } = collect();
  const log: string[] = [];
  const result = await run(
    t,
    ["claude", "codex"],
    transportOf(() => ({}), log),
    lanes,
  );
  assert.equal(result.rejection, undefined);
  assert.equal(result.published.length, 2);
  const starts = events.filter((e) => e.event === "lane.start");
  assert.equal(
    starts.length,
    2,
    `expected 2 lane.start events, got ${starts.length}`,
  );
  assert.equal(ends(events).length, 2);
  for (const name of ["claude", "codex"]) {
    assert.deepEqual(
      log.filter((row) => row.endsWith(`:${name}`)),
      ["subject-start", "subject-end", "grader-start", "grader-end"].map(
        (stage) => `${stage}:${name}`,
      ),
    );
    const card = result.published.find(
      ({ card }) => card.provider === name,
    )?.card;
    assert.deepEqual(card?.grading, {
      method: "separate-provider-v1",
      subject: { provider: name, requested_model: `${name}-model` },
      grader: { provider: name, requested_model: `${name}-model` },
    });
    const start = events.findIndex(
      (e) => e.event === "lane.start" && e.lane === name,
    );
    const end = events.findIndex(
      (e) => e.event === "lane.end" && e.lane === name,
    );
    assert.ok(start >= 0 && end > start, `${name} start/end order`);
    assert.deepEqual(events[start], {
      event: "lane.start",
      scenario: "happy",
      configuration: "",
      lane: name,
      model: `${name}-model`,
    });
    const last = events[end]!;
    assert.ok(last.event === "lane.end");
    assert.equal(last.outcome, "ok");
    assert.equal("failureKind" in last, false);
    assert.ok(Number.isInteger(last.durationMs) && last.durationMs >= 0);
  }
});

test("a failed process ends the lane as process", async (t) => {
  const { lanes, events } = collect();
  await run(
    t,
    ["claude"],
    transportOf(() => ({
      exitCode: 1,
      failure: "process",
      errors: [new Error("exit status 1")],
    })),
    lanes,
  );
  const [end] = ends(events);
  assert.ok(end?.event === "lane.end");
  assert.equal(end.outcome, "process");
  assert.equal(end.failureKind, "process");
});

test("an expired budget ends the lane as timeout", async (t) => {
  const { lanes, events } = collect();
  await run(
    t,
    ["codex"],
    transportOf(() => ({
      failure: "timeout",
      errors: [new Error("deadline exceeded")],
    })),
    lanes,
  );
  const [end] = ends(events);
  assert.ok(end?.event === "lane.end");
  assert.equal(end.outcome, "timeout");
  assert.equal(end.failureKind, "timeout");
});

test("a cancelled lane is a process outcome with kind cancelled", async (t) => {
  const { lanes, events } = collect();
  await run(
    t,
    ["claude"],
    transportOf(() => ({
      cancelled: true,
      errors: [new Error("context canceled")],
    })),
    lanes,
  );
  const [end] = ends(events);
  assert.ok(end?.event === "lane.end");
  assert.equal(end.outcome, "process");
  assert.equal(end.failureKind, "cancelled");
});

test("a lane without reserved streams still emits both events", async (t) => {
  const { lanes, events } = collect();
  const dir = mkdtempSync(join(tmpdir(), "agentics-launch-progress-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const selection: Selection = {
    name: "claude",
    model: "claude-model",
    configuration: "",
    inventory: null,
    publishCard: async () => {},
  };
  const [result] = await launch(
    live(),
    [selection],
    dir,
    prompt,
    0n,
    { transport: ok },
    lanes,
  );
  assert.ok(result?.err);
  assert.deepEqual(
    events.map((e) => e.event),
    ["lane.start", "lane.end"],
  );
  const end = events[1];
  assert.ok(end?.event === "lane.end");
  assert.equal(end.outcome, "process");
});

test("lane.end carries the reported model only when the provider reports one", async (t) => {
  const { lanes, events } = collect();
  await run(
    t,
    ["claude", "codex"],
    transportOf((req) =>
      req.lane === "claude" ? { resolvedModel: "claude-reported" } : {},
    ),
    lanes,
  );
  const claude = ends(events).find(
    (e) => e.event === "lane.end" && e.lane === "claude",
  );
  const codex = ends(events).find(
    (e) => e.event === "lane.end" && e.lane === "codex",
  );
  assert.ok(claude?.event === "lane.end" && codex?.event === "lane.end");
  assert.equal(claude.resolvedModel, "claude-reported");
  assert.equal("resolvedModel" in codex, false);
});

test("the configuration override is reported while the card keeps its own", async (t) => {
  const { lanes, events } = collect({ configuration: "packet" });
  const r = await run(t, ["claude"], ok, lanes);
  assert.equal(events.length, 2);
  for (const e of events)
    assert.ok(
      (e.event === "lane.start" || e.event === "lane.end") &&
        e.configuration === "packet",
    );
  const plain = await run(t, ["claude"], ok);
  assert.equal(
    r.published[0]?.card.configuration,
    plain.published[0]?.card.configuration,
  );
  assert.notEqual(r.published[0]?.card.configuration, "packet");
});

test("a selection's own configuration is reported when there is no override", async (t) => {
  const { lanes, events } = collect();
  await run(t, ["claude"], ok, lanes, "with_skill");
  assert.equal(events.length, 2);
  for (const e of events) {
    assert.ok(e.event === "lane.start" || e.event === "lane.end");
    assert.equal(e.configuration, "with_skill");
  }
});

test("every emitted event is a valid stream line", async (t) => {
  const { lanes, events } = collect();
  await run(t, ["claude", "codex"], ok, lanes);
  const failing = collect();
  await run(
    t,
    ["claude"],
    transportOf(() => ({ failure: "timeout", errors: [new Error("late")] })),
    failing.lanes,
  );
  const all = [...events, ...failing.events];
  assert.equal(all.length, 6);
  for (const event of all) {
    const line = encodeProgressLine("run", event, () => new Date(0));
    assert.deepEqual(validateProgressLine(line), [], line);
  }
});

test("results with and without the lane context are equal", async (t) => {
  const respond = (req: ProviderRequest): Reply =>
    req.lane === "codex"
      ? { exitCode: 1, failure: "process", errors: [new Error("boom")] }
      : {};
  const without = await run(t, ["claude", "codex"], transportOf(respond));
  const { lanes } = collect();
  const withLanes = await run(
    t,
    ["claude", "codex"],
    transportOf(respond),
    lanes,
  );
  assert.deepEqual(summary(withLanes), summary(without));
});

test("negative: a throwing emit changes no result", async (t) => {
  const respond = (req: ProviderRequest): Reply =>
    req.lane === "codex"
      ? { exitCode: 1, failure: "process", errors: [new Error("boom")] }
      : {};
  const without = await run(t, ["claude", "codex"], transportOf(respond));
  const broken = await run(t, ["claude", "codex"], transportOf(respond), {
    scenario: "happy",
    emit: () => {
      throw new Error("progress sink broke");
    },
  });
  assert.equal(
    broken.rejection,
    undefined,
    "a throwing emit rejected the launch",
  );
  assert.deepEqual(summary(broken), summary(without));
});

test("negative: lane.end follows the provider exit", async (t) => {
  const log: string[] = [];
  const seen: ProgressEvent[] = [];
  await run(
    t,
    ["claude", "codex"],
    transportOf(() => ({ delayMs: 20 }), log),
    {
      scenario: "happy",
      emit: (event) => {
        seen.push(event);
        if (event.event === "lane.start" || event.event === "lane.end")
          log.push(`${event.event}:${event.lane}`);
      },
    },
  );
  // The transport reports 5 ms and sleeps 20 ms; the lane reports its own wall
  // time. 15 ms leaves 5 ms of slack for an early timer on Windows.
  for (const end of ends(seen)) {
    assert.ok(end.event === "lane.end");
    assert.notEqual(
      end.durationMs,
      5,
      "lane.end reused the transport duration",
    );
    assert.ok(end.durationMs >= 15, `lane wall time was ${end.durationMs} ms`);
  }
  for (const name of ["claude", "codex"]) {
    const at = (entry: string) => log.indexOf(`${entry}:${name}`);
    assert.ok(
      at("lane.start") < at("subject-start") &&
        at("subject-start") < at("subject-end") &&
        at("subject-end") < at("grader-start") &&
        at("grader-start") < at("grader-end"),
      "lane.start did not precede the provider start",
    );
    assert.ok(
      at("grader-end") < at("lane.end"),
      "lane.end preceded the provider exit",
    );
  }
});
