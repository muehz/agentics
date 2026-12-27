// Exercise the gates in release.md without running workflow code or contacting a service.
import assert from "node:assert/strict";
import childProcess, { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { parse } from "yaml";
import { classifyBody, composeBody } from "./release-notes.ts";
import { hasReleaseAttestation } from "../release/commands/stage.ts";
import {
  ASSET_FIXTURES,
  assetDigest,
  validChecksumLines,
  writeAssetDir,
} from "../release/testing/assets.ts";
import { withModelService } from "../release/testing/model-service.ts";
import {
  newNotesAdapterFixture,
  type NotesFixture,
} from "../release/testing/notes-adapter.ts";

type Fields = Record<string, string>;
type Step = {
  id?: string;
  uses?: string;
  run?: string;
  if?: string;
  with?: Fields;
  env?: Fields;
  "continue-on-error"?: boolean;
};
type Job = {
  needs: string[];
  if: string;
  env: Fields;
  outputs: Fields;
  steps: Step[];
  "continue-on-error"?: boolean;
};
type Workflow = {
  jobs: Record<"prepare" | "stage" | "agent" | "write-notes", Job>;
  "safe-outputs": {
    "threat-detection": { enabled: boolean; "continue-on-error": boolean };
    jobs: { "update-release-notes": Job };
  };
};

const source = readFileSync(
  new URL("../../../workflows/release.md", import.meta.url),
  "utf8",
);
const workflow: Workflow = parse(source.split(/^---\r?$/m)[1]!);
const { prepare, stage, agent, "write-notes": writer } = workflow.jobs;
const safe = workflow["safe-outputs"];
const update = safe.jobs["update-release-notes"];

const dependencies = {
  prepare: ["release", "level"],
  stage: ["prepare", "level"],
  agent: ["prepare", "stage"],
  "write-notes": ["stage", "update_release_notes", "detection"],
};

function checkDependencies(name: keyof typeof dependencies, job: Job) {
  const required = dependencies[name];
  for (const dependency of required) {
    assert.ok(
      job.needs.includes(dependency),
      `${name} transition rejected: missing dependency ${dependency}`,
    );
  }
  assert.equal(
    job.needs.length,
    required.length,
    `${name} has unexpected dependencies`,
  );
}

test("release transitions require their direct dependencies", () => {
  for (const name of Object.keys(
    dependencies,
  ) as (keyof typeof dependencies)[]) {
    const job = workflow.jobs[name];
    checkDependencies(name, job);
    for (const dependency of dependencies[name]) {
      const needs = job.needs.filter((value) => value !== dependency);
      assert.throws(() => checkDependencies(name, { ...job, needs }), {
        message: `${name} transition rejected: missing dependency ${dependency}`,
      });
    }
  }
});

// Interpret only the conjunctions and string comparisons used by these gates.
function allows(condition: string, inputs: Fields) {
  const expression = condition.replace(/^\$\{\{\s*(.*?)\s*\}\}$/, "$1");
  return expression.split(/\s*&&\s*/).every((clause) => {
    if (clause === "!cancelled()") return inputs.cancelled !== "true";
    const match = /^([\w.-]+)\s*(==|!=)\s*'([^']*)'$/.exec(clause);
    assert.ok(match, `unsupported release condition: ${clause}`);
    const [, key, operator, expected] = match;
    assert.ok(Object.hasOwn(inputs, key!), `unknown gate input: ${key}`);
    return (inputs[key!] === expected) === (operator === "==");
  });
}

const success = {
  cancelled: "false",
  "needs.release.result": "success",
  "needs.prepare.result": "success",
  "needs.stage.result": "success",
  "needs.stage.outputs.published": "false",
  "needs.detection.result": "success",
  "needs.detection.outputs.detection_success": "true",
  "needs.update_release_notes.result": "success",
};

// Vary one signal while all others still permit progress. A blocked earlier job
// must not hide an independently missing condition downstream.
const gates: [string, Job, (keyof typeof success)[]][] = [
  ["prepare", prepare, ["cancelled", "needs.release.result"]],
  ["stage", stage, ["cancelled", "needs.prepare.result"]],
  [
    "agent",
    agent,
    ["cancelled", "needs.stage.result", "needs.stage.outputs.published"],
  ],
  [
    "update",
    update,
    ["needs.detection.result", "needs.detection.outputs.detection_success"],
  ],
  [
    "write-notes",
    writer,
    [
      "cancelled",
      "needs.stage.result",
      "needs.update_release_notes.result",
      "needs.detection.result",
    ],
  ],
];

for (const [name, job, required] of gates) {
  test(`${name} permits exactly the successful transition`, () => {
    assert.notEqual(job["continue-on-error"], true);
    assert.equal(allows(job.if, success), true);
    for (const key of Object.keys(success) as (keyof typeof success)[]) {
      const alternatives = key.endsWith(".result")
        ? ["failure", "cancelled", "skipped", ""]
        : key === "cancelled"
          ? ["true"]
          : [success[key] === "true" ? "false" : "true", ""];
      for (const value of alternatives) {
        assert.equal(
          allows(job.if, { ...success, [key]: value }),
          !required.includes(key),
          `${key}=${value}`,
        );
      }
    }
  });
}

function ordered(job: Job, ...selectors: ((step: Step) => boolean)[]) {
  let last = -1;
  for (const select of selectors) {
    const matches = job.steps.filter(select);
    assert.equal(matches.length, 1, `expected a single step for ${select}`);
    const step = matches[0]!;
    assert.ok(job.steps.indexOf(step) > last, `out of order: ${select}`);
    assert.equal(step.if, undefined);
    assert.notEqual(step["continue-on-error"], true);
    last = job.steps.indexOf(step);
  }
}

const preparedSha = "${{ needs.prepare.outputs.target_sha }}";
const preparedTag = "${{ needs.prepare.outputs.tag }}";
const stageSha = "${{ needs.stage.outputs.target_sha }}";
const artifactId = "${{ needs.stage.outputs.state_artifact_id }}";
const action = (step: Step, command: string) =>
  step.uses === "./.github/actions/release" && step.with?.command === command;

test("the verified target and tag reach stage and the bound notes writer", () => {
  assert.equal(
    prepare.env.TARGET_SHA,
    "${{ needs.release.outputs.target_sha }}",
  );
  assert.equal(prepare.outputs.target_sha, "${{ steps.target.outputs.sha }}");
  assert.equal(prepare.outputs.tag, "${{ needs.release.outputs.tag }}");
  ordered(
    prepare,
    (s) =>
      s.id === "shape" &&
      !!s.run?.includes('[[ "$TARGET_SHA" =~ ^[0-9a-f]{40}$ ]]'),
    (s) =>
      s.id === "target" &&
      !!s.run?.includes('git merge-base --is-ancestor "$TARGET_SHA"') &&
      s.run.includes(' "$TARGET_SHA" "$parent" >> "$GITHUB_OUTPUT"'),
    (s) =>
      action(s, "check-commit") &&
      s.with?.sha === prepare.outputs.target_sha &&
      s.with?.tag === prepare.outputs.tag,
    (s) =>
      action(s, "bundle") &&
      s.with?.sha === prepare.outputs.target_sha &&
      s.with?.tag === prepare.outputs.tag,
  );
  assert.equal(stage.env.TARGET_SHA, preparedSha);
  assert.equal(stage.env.TAG, preparedTag);
  assert.equal(
    stage.outputs.published,
    "${{ steps.publish.outputs.published }}",
  );
  assert.equal(
    stage.outputs.release_id,
    "${{ steps.publish.outputs.release_id }}",
  );
  assert.equal(stage.outputs.target_sha, preparedSha);
  assert.equal(
    stage.outputs.state_artifact_id,
    "${{ steps.upload_state.outputs.artifact-id }}",
  );
  assert.equal(
    stage.outputs.state_sha256,
    "${{ steps.record_state.outputs.sha256 }}",
  );
  ordered(
    stage,
    (s) =>
      !!s.run?.includes(
        'test "$(git rev-list --parents -n 1 "$TARGET_SHA")" = "$TARGET_SHA $parent"',
      ),
    (s) => s.with?.ref === preparedSha && s.with.path === "release-target",
    (s) =>
      action(s, "bundle") &&
      s.with?.sha === preparedSha &&
      s.with.tag === preparedTag,
    (s) =>
      !!s.run?.includes(
        "diff --brief --recursive --no-dereference rebuilt release-assets",
      ),
    (s) =>
      action(s, "verify") &&
      s.with?.tag === preparedTag &&
      s.with.assets === "release-assets",
    (s) => s.id === "attest-check",
    (s) =>
      action(s, "stage") &&
      s.id === "publish" &&
      s.with?.sha === preparedSha &&
      s.with.tag === preparedTag &&
      s.with.assets === "rebuilt",
    (s) =>
      s.id === "record_state" && s.env?.RELEASE_ID === stage.outputs.release_id,
    (s) => s.id === "upload_state" && s.with?.name === "release-state",
  );
  assert.equal(safe["threat-detection"].enabled, true);
  assert.equal(safe["threat-detection"]["continue-on-error"], false);
  ordered(
    update,
    (s) =>
      s.with?.name === "release-notes-handoff" &&
      !!s.uses?.startsWith("actions/upload-artifact@"),
  );
  assert.equal(writer.env.TARGET_SHA, stageSha);
  assert.equal(writer.env.STATE_ARTIFACT_ID, artifactId);
  assert.equal(
    writer.env.STATE_SHA256,
    "${{ needs.stage.outputs.state_sha256 }}",
  );
  ordered(
    writer,
    (s) =>
      !!s.run?.includes(
        '[[ "$TARGET_SHA" =~ ^[0-9a-f]{40}$ && "$STATE_SHA256" =~ ^[0-9a-f]{64}$ && "$STATE_ARTIFACT_ID" =~ ^[1-9][0-9]*$ ]]',
      ),
    (s) => s.with?.["artifact-ids"] === artifactId,
    (s) =>
      !!s.run?.includes("digest !== process.env.STATE_SHA256") &&
      s.run.includes("JSON.parse(bytes).sha !== process.env.TARGET_SHA"),
    (s) =>
      s.with?.name === "release-notes-handoff" &&
      !!s.uses?.startsWith("actions/download-artifact@"),
    (s) =>
      !!s.run?.includes('test -s "$GH_AW_AGENT_OUTPUT"') &&
      s.run.includes("cat notes-handoff/staged"),
    (s) => s.with?.ref === stageSha,
    (s) => s.with?.name === "release-context",
    (s) =>
      s.run ===
      "node agentics-source/.github/tools/src/scripts/release-notes.ts",
  );
});

function attestationOutput(step: Step, proof: boolean) {
  // The gate sees a string only when this exact producer writes to the step
  // output file. Logging the result to the runner alone loses the binding.
  const script = step.run
    ?.trim()
    .split("\n")
    .map((line) => line.trim());
  assert.deepEqual(
    script,
    [
      "node --input-type=module -e '",
      'import { hasReleaseAttestation } from "./.github/tools/src/release/commands/stage.ts";',
      'const present = await hasReleaseAttestation(process.env.REPOSITORY, "rebuilt", process.env.TAG);',
      'console.log("present=" + present);',
      `' >> "$GITHUB_OUTPUT"`,
    ],
    "present must reach GITHUB_OUTPUT",
  );
  return String(proof);
}

test("reconciliation publishes present to the attestation gate", () => {
  const check = stage.steps.find((step) => step.id === "attest-check")!;
  const broken = {
    ...check,
    run: check.run!.replace(' >> "$GITHUB_OUTPUT"', ""),
  };
  assert.notEqual(broken.run, check.run);
  assert.equal(attestationOutput(check, true), "true");
  assert.equal(attestationOutput(check, false), "false");
  assert.throws(
    () => attestationOutput(broken, true),
    /present must reach GITHUB_OUTPUT/,
  );
});

const baseline = "BASELINE NOTES\n";
const footer =
  "> Generated by [Agentics release](https://github.com/muehz/agentics/actions/runs/7) · copilot · gpt-5.6-luna?effort=high";
const enriched = `## 🌟 Release Highlights\n\nHighlights\n\n${footer}\n\n<details>\n<summary>Full changelog</summary>\n\n${baseline}\n\n</details>\n`;
const target = { sha: "a".repeat(40), tag: "v1.2.3" };

type Scenario = {
  proof?: boolean;
  published?: boolean;
  wrongTarget?: boolean;
  invalidBundle?: boolean;
  stageFailure?: boolean;
  cancelBefore?: "prepare" | "stage" | "agent" | "write";
  detector?: string;
  approval?: string;
  handoff?: "skipped" | "failure";
  output?: "staged" | "unmatched" | "matched";
};
type Event =
  | "prepare"
  | "verify"
  | "reconcile"
  | "attest"
  | "publish"
  | "observe"
  | "agent"
  | "detect"
  | "update"
  | "write"
  | "reuse-notes";
type Cut = { index: number; side: "before" | "after" };
const interrupted = new Error("interrupted workflow");

// Only the external writes and completed jobs survive. A lost publish response
// leaves no stage output, so the retry must observe an already public release.
function fixture(row: Scenario) {
  return {
    prepared: undefined as typeof target | undefined,
    proof: !!row.proof,
    published: !!row.published,
    body: baseline,
    notes: undefined as NotesFixture | undefined,
    stageOutput: undefined as string | undefined,
    agentDone: false,
    detected: false,
    handedOff: false,
  };
}

type Service = ReturnType<typeof fixture>;

function attempt(row: Scenario, service: Service, trace: Event[], cut?: Cut) {
  function record(event: Event, apply?: () => void) {
    if (cut?.index === trace.length && cut.side === "before") throw interrupted;
    apply?.();
    trace.push(event);
    if (cut?.index === trace.length - 1 && cut.side === "after")
      throw interrupted;
  }

  const inputs = { ...success };
  const permitted = (job: Job, at: Scenario["cancelBefore"]) =>
    allows(job.if, { ...inputs, cancelled: String(row.cancelBefore === at) });
  if (!service.prepared && permitted(prepare, "prepare")) {
    record("prepare", () => {
      service.prepared = { ...target };
    });
  }
  inputs["needs.prepare.result"] = service.prepared ? "success" : "skipped";
  if (service.stageOutput === undefined && permitted(stage, "stage")) {
    const observed = row.wrongTarget ? "b".repeat(40) : target.sha;
    if (
      service.prepared?.sha !== observed ||
      service.prepared.tag !== target.tag
    )
      return;
    let present = "";
    for (const step of stage.steps) {
      if (action(step, "verify")) {
        record("verify");
        if (row.invalidBundle) return;
      } else if (step.id === "attest-check") {
        record("reconcile");
        present = attestationOutput(step, service.proof);
      } else if (step.uses?.startsWith("actions/attest-build-provenance@")) {
        assert.equal(step.with?.["subject-path"], "rebuilt/*");
        assert.notEqual(step["continue-on-error"], true);
        assert.ok(step.if, "attestation requires a reconciliation gate");
        if (
          allows(step.if, { "steps.attest-check.outputs.present": present })
        ) {
          record("attest", () => {
            service.proof = true;
          });
        }
      } else if (action(step, "stage")) {
        if (row.stageFailure) break;
        const prior = service.published;
        if (prior) record("observe");
        else
          record("publish", () => {
            service.published = true;
          });
        service.stageOutput = String(prior);
        if (service.notes) bindRelease(service.notes, service.prepared);
      }
    }
  }
  inputs["needs.stage.result"] =
    service.stageOutput === undefined ? "failure" : "success";
  inputs["needs.stage.outputs.published"] = service.stageOutput ?? "";
  if (!service.agentDone && permitted(agent, "agent")) {
    record("agent", () => {
      service.agentDone = true;
    });
  }
  if (service.agentDone && !service.detected) {
    record("detect", () => {
      service.detected = true;
    });
  }
  inputs["needs.detection.result"] = service.detected
    ? (row.detector ?? "success")
    : "skipped";
  inputs["needs.detection.outputs.detection_success"] = service.detected
    ? (row.approval ?? "true")
    : "";
  if (!service.handedOff && allows(update.if, inputs)) {
    if (row.handoff !== "skipped")
      record("update", () => {
        service.handedOff = row.handoff === undefined;
      });
  }
  inputs["needs.update_release_notes.result"] = service.handedOff
    ? "success"
    : (row.handoff ?? "skipped");
  if (permitted(writer, "write")) {
    // Run the CLI against isolated gh at the writer boundary. Other job cuts
    // need only the in-process body transformation, avoiding a CLI per prefix.
    if (service.notes) {
      const notes = service.notes;
      if (cut?.index === trace.length && cut.side === "before")
        throw interrupted;
      const start = notes.calls().length;
      notes.env.GH_AW_SAFE_OUTPUTS_STAGED = String(row.output === "staged");
      const items =
        row.output === "unmatched"
          ? []
          : [{ type: "update_release_notes", body: "Highlights" }];
      const result = notes.run(...items);
      service.body = notes.readRelease().body;
      for (const call of notes.calls().slice(start)) {
        if (call.args.includes("PATCH")) record("write");
      }
      if (result.output.includes("release body already enriched"))
        record("reuse-notes");
      return result;
    }
    const kind = classifyBody(service.body, "Highlights", baseline);
    if (kind === "baseline") {
      record("write", () => {
        service.body = composeBody("Highlights", baseline, footer);
      });
    } else if (kind === "enriched") record("reuse-notes");
    else assert.fail("unexpected release body");
  }
}

// The expected paths are independent of the YAML, condition evaluator and adapter.
const checked: Event[] = ["prepare", "verify", "reconcile"];
const fresh: Event[] = [...checked, "attest", "publish"];
const detected: Event[] = [...fresh, "agent", "detect"];
const approved: Event[] = [...detected, "update"];

async function reconcile(t: TestContext, listed: boolean) {
  const repo = "example/project";
  const assets = writeAssetDir(validChecksumLines());
  const source = `agentics-${target.tag}.tar.gz`;
  const subject = [...Object.keys(ASSET_FIXTURES), "SHA256SUMS"].map(
    (name) => ({
      name,
      digest: {
        sha256: createHash("sha256")
          .update(readFileSync(join(assets, name)))
          .digest("hex"),
      },
    }),
  );
  const requests = [
    [
      "gh",
      "api",
      "--paginate",
      "--slurp",
      `repos/${repo}/attestations/sha256:${assetDigest(source)}?predicate_type=provenance`,
    ],
  ];
  if (listed)
    requests.push([
      "gh",
      "attestation",
      "verify",
      join(assets, source),
      "--repo",
      repo,
      "--signer-workflow",
      `${repo}/.github/workflows/release.lock.yml`,
      "--source-ref",
      "refs/heads/main",
      "--limit",
      "1",
      "--format",
      "json",
    ]);

  // Intercept the named spawn binding used by runCommand. No child process or
  // network request is allowed, even for an unexpected command.
  const calls: string[][] = [];
  const fake = t.mock.method(
    childProcess,
    "spawn",
    (command: string, args: string[]) => {
      calls.push([command, ...args]);
      assert.deepEqual(calls.at(-1), requests[calls.length - 1]);
      const response =
        calls.length === 1
          ? [{ attestations: listed ? [{}] : [] }]
          : [{ verificationResult: { statement: { subject } } }];
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
      });
      queueMicrotask(() => {
        child.stdout.emit("data", Buffer.from(JSON.stringify(response)));
        child.emit("close", 0, null);
      });
      return child;
    },
  );
  try {
    syncBuiltinESMExports();
    assert.equal(spawn, fake);
    const present = await withModelService([], () => {
      process.env = { PATH: assets };
      return hasReleaseAttestation(repo, assets, target.tag);
    });
    assert.deepEqual(calls, requests);
    return present;
  } finally {
    fake.mock.restore();
    syncBuiltinESMExports();
  }
}

function checkAttestationGate(present: boolean, expected: Event[]) {
  const service = fixture({ published: true, proof: present });
  const trace: Event[] = [];
  attempt({}, service, trace);
  assert.deepEqual(trace, expected, "unexpected attestation transition");
}

test("workflow reconciliation reuses a verified roster and creates missing proof", async (t) => {
  const reuse: Event[] = [...checked, "observe"];
  const create: Event[] = [...checked, "attest", "observe"];
  assert.throws(
    () => checkAttestationGate(false, reuse),
    /unexpected attestation transition/,
  );
  for (let replay = 0; replay < 2; replay++) {
    checkAttestationGate(await reconcile(t, true), reuse);
    checkAttestationGate(await reconcile(t, false), create);
  }
});

const transitions: [string, Scenario, Event[]][] = [
  ["missing proof", {}, [...approved, "write"]],
  [
    "existing proof",
    { proof: true },
    [...checked, "publish", "agent", "detect", "update", "write"],
  ],
  [
    "previously published",
    { published: true, proof: true },
    [...checked, "observe"],
  ],
  [
    "published without proof",
    { published: true },
    [...checked, "attest", "observe"],
  ],
  ["different target", { wrongTarget: true }, ["prepare"]],
  ["verification failed", { invalidBundle: true }, ["prepare", "verify"]],
  ["stage failed", { stageFailure: true }, [...checked, "attest"]],
  ["prepare cancelled", { cancelBefore: "prepare" }, []],
  ["stage cancelled", { cancelBefore: "stage" }, ["prepare"]],
  ["agent cancelled", { cancelBefore: "agent" }, fresh],
  ["writer cancelled", { cancelBefore: "write" }, approved],
  ["detection failed", { detector: "failure" }, detected],
  ["detector refused", { approval: "false" }, detected],
  ["approval absent", { approval: "" }, detected],
  ["update failed", { handoff: "failure" }, approved],
  ["update skipped", { handoff: "skipped" }, detected],
];

function checkPrefix(
  row: Scenario,
  service: Service,
  actual: Event[],
  expected: Event[],
  stageIncomplete = false,
) {
  for (const event of [
    "prepare",
    "attest",
    "publish",
    "agent",
    "detect",
    "write",
  ] as const) {
    assert.ok(
      actual.filter((value) => value === event).length <= 1,
      `duplicate ${event}`,
    );
  }
  assert.deepEqual(actual, expected);
  assert.equal(
    service.stageOutput,
    stageIncomplete
      ? undefined
      : expected.includes("observe")
        ? "true"
        : expected.includes("publish")
          ? "false"
          : undefined,
  );
  assert.deepEqual(
    service.prepared,
    expected.includes("prepare") ? target : undefined,
  );
  assert.equal(service.proof, !!row.proof || expected.includes("attest"));
  assert.equal(
    service.published,
    !!row.published || expected.includes("publish"),
  );
  assert.equal(service.body, expected.includes("write") ? enriched : baseline);
  assert.equal(service.agentDone, expected.includes("agent"));
  assert.equal(service.detected, expected.includes("detect"));
  assert.equal(service.handedOff, expected.includes("update") && !row.handoff);
  if (!row.handoff)
    assert.ok(
      actual.filter((event) => event === "update").length <= 1,
      "duplicate update",
    );
}

function retryPath(path: Event[], prefix: Event[], cut: Cut): Event[] {
  const event = path[cut.index]!;
  if (["verify", "reconcile", "attest", "publish", "observe"].includes(event)) {
    if (prefix.includes("publish")) return ["verify", "reconcile", "observe"];
    return path
      .slice(1)
      .filter((step) => step !== "attest" || !prefix.includes("attest"));
  }
  if (prefix.includes("write")) return ["reuse-notes"];
  return path.slice(prefix.length);
}

for (const [name, row, path] of transitions) {
  test(`workflow: ${name}`, () => {
    for (let replay = 0; replay < 2; replay++) {
      const service = fixture(row);
      const trace: Event[] = [];
      attempt(row, service, trace);
      checkPrefix(row, service, trace, path);
    }
  });
  for (const [index, event] of path.entries()) {
    for (const side of ["before", "after"] as const) {
      test(`workflow: ${name}, retry ${side} ${event}`, () => {
        const cut = { index, side };
        const prefix = path.slice(0, index + Number(side === "after"));
        const remaining =
          row.handoff && prefix.includes("update")
            ? ["update" as const]
            : retryPath(path, prefix, cut);
        for (let replay = 0; replay < 2; replay++) {
          const service = fixture(row);
          const trace: Event[] = [];
          assert.throws(
            () => attempt(row, service, trace, cut),
            (error) => error === interrupted,
          );
          checkPrefix(
            row,
            service,
            trace,
            prefix,
            event === "publish" || event === "observe",
          );
          attempt(row, service, trace);
          checkPrefix(row, service, trace, [...prefix, ...remaining]);
        }
      });
    }
  }
}

// The stage record stays bound while the public release or the output presented
// to a retried writer can change. A GET alone must never count as a notes write.
const retryCases = [
  [
    "staged output",
    "staged",
    {},
    0,
    /safe outputs are staged; no API calls made/,
    [],
  ],
  [
    "unmatched output",
    "unmatched",
    {},
    0,
    /no matching update_release_notes item; no-op/,
    [],
  ],
  [
    "changed id",
    "matched",
    { id: 43 },
    1,
    /release identity mismatch/,
    ["GET"],
  ],
  [
    "changed target",
    "matched",
    { target_commitish: "b".repeat(40) },
    1,
    /release identity mismatch/,
    ["GET"],
  ],
  [
    "changed tag",
    "matched",
    { tag_name: "v1.2.4" },
    1,
    /release identity mismatch/,
    ["GET"],
  ],
  [
    "returned to draft",
    "matched",
    { draft: true },
    1,
    /is still a draft/,
    ["GET"],
  ],
  [
    "promoted release",
    "matched",
    { prerelease: false },
    0,
    /release state changed since publication; no-op/,
    ["GET"],
  ],
] as const;

function interruptWriter() {
  const service = fixture({});
  const trace: Event[] = [];
  const notes = newNotesAdapterFixture();
  service.notes = notes;
  assert.throws(
    () =>
      attempt({}, service, trace, { index: approved.length, side: "before" }),
    (error) => error === interrupted,
  );
  checkPrefix({}, service, trace, approved);
  assert.deepEqual(notes.calls(), []);

  return { service, trace, notes };
}

function bindRelease(notes: NotesFixture, { sha, tag }: typeof target) {
  // Carry the prepared identity across retries. Leave no fallback release
  // inputs in the environment if the adapter fails to consume the record.
  notes.useState({ sha, tag, release_id: "42", prerelease: true });
  notes.env.TARGET_SHA = sha;
  delete notes.env.TAG;
  delete notes.env.RELEASE_ID;
  delete notes.env.RELEASE_PRERELEASE;
  Object.assign(notes.release, {
    target_commitish: sha,
    tag_name: tag,
    name: tag,
  });
  notes.writeRelease();
}

function checkRequests(
  notes: NotesFixture,
  methods: readonly ("GET" | "PATCH")[],
) {
  const release = "repos/muehz/agentics/releases/42";
  assert.deepEqual(
    notes.calls().map((call) => call.args),
    methods.map((method) =>
      method === "GET"
        ? ["api", release]
        : ["api", "--method", "PATCH", release, "--input", "-"],
    ),
  );
}

function checkWriterRetry({
  service,
  trace,
  notes,
}: ReturnType<typeof interruptWriter>) {
  checkPrefix({}, service, trace, [...approved, "write"]);
  checkRequests(notes, ["GET", "PATCH", "GET"]);
  const persisted = notes.readRelease();
  assert.deepEqual(persisted, { ...notes.release, body: enriched });
  const result = attempt({}, service, trace);
  checkPrefix({}, service, trace, [...approved, "write", "reuse-notes"]);
  assert.ok(result);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /release body already enriched; no-op/);
  checkRequests(notes, ["GET", "PATCH", "GET", "GET"]);
  assert.deepEqual(notes.readRelease(), persisted);
}

test("notes retry: a matching handoff writes once and reuses the completed update", () => {
  for (let replay = 0; replay < 2; replay++) {
    const writer = interruptWriter();
    const { service, trace } = writer;
    assert.throws(
      () =>
        attempt({}, service, trace, { index: approved.length, side: "after" }),
      (error) => error === interrupted,
    );
    checkWriterRetry(writer);
  }
});

test("notes retry: a failed verification GET preserves the successful PATCH", () => {
  for (let replay = 0; replay < 2; replay++) {
    const writer = interruptWriter();
    const { service, trace, notes } = writer;
    notes.env.FAKE_GH_REREAD_FAIL = "1";
    const result = attempt({}, service, trace);
    assert.ok(result);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /verification GET failed/);
    delete notes.env.FAKE_GH_REREAD_FAIL;
    checkWriterRetry(writer);
    assert.throws(
      () =>
        checkPrefix(
          {},
          service,
          [...trace, "write"],
          [...approved, "write", "reuse-notes"],
        ),
      /duplicate write/,
    );
  }
});

for (const [
  name,
  output,
  changed,
  status,
  diagnostic,
  requests,
] of retryCases) {
  test(`notes retry: ${name} prevents a write`, () => {
    for (let replay = 0; replay < 2; replay++) {
      const { service, trace, notes } = interruptWriter();
      Object.assign(notes.release, changed);
      notes.writeRelease();
      const before = notes.readRelease();
      const result = attempt({ output }, service, trace);
      checkPrefix({}, service, trace, approved);
      assert.ok(result);
      assert.equal(result.status, status, result.output);
      assert.match(result.output, diagnostic);
      checkRequests(notes, requests);
      assert.deepEqual(notes.readRelease(), before);
    }
  });
}

test("the trace rejects a duplicated completed effect", () => {
  const service = fixture({});
  const trace: Event[] = [];
  attempt({}, service, trace);
  const expected: Event[] = [...approved, "write"];
  checkPrefix({}, service, trace, expected);
  assert.throws(
    () => checkPrefix({}, service, [...trace, "publish"], expected),
    /duplicate publish/,
  );
});
