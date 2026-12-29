// The text seam for .github/workflows/release.md and release.lock.yml: section and step finders and the checkers built
// on them. A checker returns its violations instead of failing, so a mutation test can run the same checker on a broken
// copy and require a violation.

import { isDeepStrictEqual } from "node:util";
import { parse, YAMLError } from "yaml";
import { failureProducers } from "../failure-record.ts";

type Mapping = Readonly<Record<string, unknown>>;

function isMapping(value: unknown): value is Mapping {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Follows a path of mapping keys and returns undefined as soon as a step is missing or is not a mapping.
function lookup(value: unknown, ...path: string[]): unknown {
  let current = value;
  for (const key of path) {
    if (!isMapping(current) || !Object.hasOwn(current, key)) return undefined;
    current = current[key];
  }
  return current;
}

// The keys of a mapping, or none when the value is not one.
function keysOf(value: unknown): string[] {
  return isMapping(value) ? Object.keys(value) : [];
}

// A scalar as text, so a message can quote what a key held; a collection or a missing value reads as "".
function scalarText(value: unknown): string {
  if (value === undefined || typeof value === "object") return "";
  return String(value);
}

// Literal string edits. JavaScript's String.replace reads "$&" and "$'" in a replacement, which the workflow text can
// contain, so every edit here goes through indexOf.

// Replaces the first occurrence of old. Returns source unchanged when old is absent.
export function replaceFirst(
  source: string,
  old: string,
  replacement: string,
): string {
  const at = source.indexOf(old);
  if (at < 0) return source;
  return source.slice(0, at) + replacement + source.slice(at + old.length);
}

// Replaces every occurrence of old.
export function replaceEvery(
  source: string,
  old: string,
  replacement: string,
): string {
  return source.split(old).join(replacement);
}

// Counts the non-overlapping occurrences of sub, which must not be empty.
export function countOf(source: string, sub: string): number {
  return source.split(sub).length - 1;
}

// Replaces old with replacement; throws unless old occurs exactly once.
export function replaceOnce(
  source: string,
  old: string,
  replacement: string,
): string {
  const count = countOf(source, old);
  if (count !== 1) {
    throw new Error(
      `${JSON.stringify(old)} occurs ${count} times in the workflow, want 1`,
    );
  }
  return replaceFirst(source, old, replacement);
}

// The text between two markers; throws when a marker is missing.
export function workflowSection(
  source: string,
  startMarker: string,
  endMarker: string,
): string {
  const start = source.indexOf(startMarker);
  if (start < 0) {
    throw new Error(
      `workflow is missing section ${JSON.stringify(startMarker)}`,
    );
  }
  const from = start + startMarker.length;
  const end = source.indexOf(endMarker, from);
  if (end < 0) {
    throw new Error(
      `workflow section ${JSON.stringify(startMarker)} has no end marker ${JSON.stringify(endMarker)}`,
    );
  }
  return source.slice(from, end);
}

// The section of one job, up to nextJob. An empty nextJob takes the text up to the closing frontmatter fence.
export function workflowJobSection(
  source: string,
  job: string,
  nextJob: string,
): string {
  const endMarker = nextJob === "" ? "\n---\n" : `\n    ${nextJob}:\n`;
  return workflowSection(source, `\n    ${job}:\n`, endMarker);
}

const STEP_START = "            - name: ";

// The named step from its "- name:" line to the next step; "" when absent. Comment lines above the next step belong to
// the result, so a caller must not read comment wording as wiring.
export function workflowStepBody(section: string, step: string): string {
  const start = section.indexOf(`${STEP_START}${step}\n`);
  if (start < 0) return "";
  let body = section.slice(start + STEP_START.length);
  const end = body.indexOf(`\n${STEP_START}`);
  if (end >= 0) body = body.slice(0, end);
  return section.slice(start, start + STEP_START.length) + body;
}

// The step that holds marker, found by what it does and not by its name; "" when none.
export function workflowStepContaining(
  section: string,
  marker: string,
): string {
  const at = section.indexOf(marker);
  if (at < 0) return "";
  const start = section.slice(0, at).lastIndexOf(`\n${STEP_START}`);
  if (start < 0) return "";
  let body = section.slice(start + 1);
  const end = body.indexOf(`\n${STEP_START}`);
  if (end >= 0) body = body.slice(0, end);
  return body;
}

// From the named step to the end of the text; throws when the step is missing.
export function workflowStepToEnd(source: string, step: string): string {
  const start = source.indexOf(`${STEP_START}${step}\n`);
  if (start < 0)
    throw new Error(`workflow is missing step ${JSON.stringify(step)}`);
  return source.slice(start);
}

// The value of a job's own `if:` line (eight-space indent); "" when none.
export function workflowJobCondition(section: string): string {
  const match = /^ {8}if: (.*)$/m.exec(section);
  return match === null ? "" : (match[1] ?? "");
}

const recorder = "node .github/tools/src/release/failure-record.ts";
const comparison = [
  "status=0",
  "diff --brief --recursive --no-dereference rebuilt release-assets || status=$?",
  'if [ "$status" = 1 ] && [ -n "${MISMATCH_PATH:-}" ]; then',
  "  " + recorder + " compare",
  "fi",
  'exit "$status"',
].join("\n");

// A dependent step is skipped on failure. Reserve, compare, record and
// upload must be consecutive, with only the last two allowed to run on red.
function failureCaptureViolations(
  job: "prepare" | "stage",
  steps: Mapping[],
): string[] {
  const violations: string[] = [];
  const sha =
    job === "prepare"
      ? "${{ steps.target.outputs.sha }}"
      : "${{ needs.prepare.outputs.target_sha }}";
  const tag =
    job === "prepare"
      ? "${{ needs.release.outputs.tag }}"
      : "${{ needs.prepare.outputs.tag }}";
  const pin = steps.find(
    (s) =>
      s.name ===
      (job === "prepare"
        ? "Upload release candidate"
        : "Upload prepared release identity"),
  )?.uses;
  for (const { job: owner, step, name } of failureProducers) {
    if (owner !== job) continue;
    const index = steps.findIndex((s) => s.name === name);
    const start = steps[index - 1];
    const producer = steps[index];
    const record = steps[index + 1];
    const upload = steps[index + 2];
    const path = "${{ steps.start_" + step + ".outputs.path }}";
    const failure =
      "failure() && !cancelled() && steps." + step + ".outcome == 'failure'";
    const action = step === "conformance" ? "conformance" : "release";
    const validProducer =
      step === "compare"
        ? scalarText(producer?.run).trim() === comparison &&
          lookup(producer, "env", "MISMATCH_PATH") === path
        : producer?.uses === "./.github/actions/" + action &&
          lookup(producer, "with", "mismatch-path") === path &&
          lookup(producer, "with", "repo") ===
            "${{ github.workspace }}/release-target" &&
          (step === "conformance"
            ? lookup(producer, "with", "domain") === "all" &&
              lookup(producer, "with", "auditor") === undefined
            : lookup(producer, "with", "command") === "bundle" &&
              lookup(producer, "with", "checkout") === undefined &&
              lookup(producer, "with", "sha") === sha &&
              lookup(producer, "with", "tag") === tag);
    if (
      start?.id !== "start_" + step ||
      start.run !== recorder + " start " + step ||
      start.if !== undefined ||
      producer?.id !== step ||
      producer.if !== undefined ||
      !validProducer ||
      [start, producer, record, upload].some(
        (s) => s?.["continue-on-error"] !== undefined,
      ) ||
      record?.id !== "record_" + step ||
      record.if !== failure ||
      record.run !== recorder + " record " + step ||
      !isDeepStrictEqual(record.env, {
        OUTCOME: "${{ steps." + step + ".outcome }}",
        MISMATCH_PATH: path,
        TARGET_SHA: sha,
        TAG: tag,
      }) ||
      upload?.if !==
        failure +
          " && steps.record_" +
          step +
          ".outcome == 'success' && steps.record_" +
          step +
          ".outputs.path != ''" ||
      upload.uses !== pin ||
      !/^actions\/upload-artifact@[0-9a-f]{40}$/.test(scalarText(pin)) ||
      lookup(upload, "with", "name") !==
        "${{ steps.record_" + step + ".outputs.name }}" ||
      lookup(upload, "with", "path") !==
        "${{ steps.record_" + step + ".outputs.path }}" ||
      lookup(upload, "with", "if-no-files-found") !== "error" ||
      lookup(upload, "with", "overwrite") !== undefined
    )
      violations.push(
        job +
          "." +
          step +
          " must record and upload its own failure immediately",
      );
  }
  return violations;
}

// Some text mutations deliberately break YAML. Keep checking unrelated rules.
function comparisonViolations(prepare: string, stage: string): string[] {
  try {
    return [
      ...failureCaptureViolations("prepare", parse(prepare).steps),
      ...failureCaptureViolations("stage", parse(stage).steps),
      ...stageDerivationViolations(stage),
    ];
  } catch (error) {
    if (error instanceof YAMLError) return ["invalid YAML in comparison jobs"];
    throw error;
  }
}

// The reviewed scripts rebuild the immutable target before the candidate can be attested.
export function stageDerivationViolations(stage: string): string[] {
  const job = parse(stage);
  const steps: Mapping[] = job.steps;
  const checkout = steps.findIndex(
    (step) => step.name === "Checkout immutable target",
  );
  const node = steps.findIndex(
    (step) => step.name === "Set up maintainer Node",
  );
  const rebuild = steps.findIndex(
    (step) => step.name === "Independently rebuild the release bundle",
  );
  const compare = steps.findIndex(
    (step) => step.name === "Compare assets in the release roster",
  );
  const recursive = steps.findIndex((s) => s.id === "compare");
  const verify = steps[compare + 1];
  const violations: string[] = [];
  if (
    !(
      checkout >= 0 &&
      checkout < node &&
      node < rebuild &&
      rebuild < compare
    ) ||
    lookup(job, "env", "TAG") !== "${{ needs.prepare.outputs.tag }}" ||
    lookup(steps[checkout], "with", "ref") !==
      "${{ needs.prepare.outputs.target_sha }}" ||
    !scalarText(steps[checkout]?.uses).startsWith("actions/checkout@") ||
    !scalarText(steps[node]?.uses).startsWith("actions/setup-node@") ||
    lookup(steps[node], "with", "node-version") !== "26.13.1"
  ) {
    violations.push(
      "stage must check out the prepared target and pin maintainer Node before re-derivation",
    );
  }
  if (
    steps[rebuild]?.uses !== "./.github/actions/release" ||
    lookup(steps[rebuild], "with", "command") !== "bundle" ||
    lookup(steps[rebuild], "with", "sha") !==
      "${{ needs.prepare.outputs.target_sha }}" ||
    lookup(steps[rebuild], "with", "repo") !==
      "${{ github.workspace }}/release-target" ||
    recursive !== rebuild + 4 ||
    compare !== recursive + 3 ||
    scalarText(steps[recursive]?.run).trim() !== comparison ||
    steps[compare]?.shell !== "bash" ||
    verify?.uses !== "./.github/actions/release" ||
    lookup(verify, "with", "command") !== "verify" ||
    lookup(verify, "with", "assets") !== "release-assets" ||
    lookup(verify, "with", "tag") !== "${{ needs.prepare.outputs.tag }}" ||
    steps[compare + 2]?.id !== "attest-check" ||
    [
      steps[checkout],
      steps[node],
      steps[rebuild],
      steps[recursive],
      steps[compare],
      verify,
    ].some(
      (step) =>
        step?.if !== undefined || step?.["continue-on-error"] !== undefined,
    )
  ) {
    violations.push(
      "stage must require re-derivation and bundle verification before reconciling attestations",
    );
  }
  return violations;
}

// Both the Markdown job and its compiled YAML parse as a mapping once their job key is removed.
export function stageIdentityViolations(
  prepare: string,
  stage: string,
): string[] {
  const job = parse(stage);
  const violations: string[] = [];
  for (const [name, producer] of [
    ["target_sha", "needs.prepare.outputs.target_sha"],
    ["state_artifact_id", "steps.upload_state.outputs.artifact-id"],
    ["state_sha256", "steps.record_state.outputs.sha256"],
  ] as const) {
    if (lookup(job, "outputs", name) !== "${{ " + producer + " }}") {
      violations.push(`stage output ${name} must come from ${producer}`);
    }
  }
  if (
    lookup(parse(prepare), "outputs", "target_sha") !==
      "${{ steps.target.outputs.sha }}" ||
    lookup(job, "env", "TARGET_SHA") !==
      "${{ needs.prepare.outputs.target_sha }}"
  ) {
    violations.push(
      "the recorded SHA must come from the verified prepare target",
    );
  }
  const steps: Mapping[] = job.steps;
  const index = steps.findIndex((step) => step.id === "record_state");
  const record = steps[index];
  const upload = steps[index + 1];
  const guard = steps[index + 2];
  const recordScript = scalarText(record?.run).trimEnd();
  const write =
    "'{sha:$sha, tag:$tag, release_id:$release_id, prerelease:$prerelease}' > release-state/state.json\n";
  const digest =
    "test -s release-state/state.json\n" +
    'digest="$(sha256sum < release-state/state.json)"\n' +
    'printf \'sha256=%s\\n\' "${digest%% *}" >> "$GITHUB_OUTPUT"';
  if (
    index < 1 ||
    steps[index - 1]?.id !== "publish" ||
    !recordScript.includes(
      'jq -n --arg sha "$TARGET_SHA" --arg tag "$TAG" --arg release_id "$RELEASE_ID" --argjson prerelease "$PRERELEASE"',
    ) ||
    !recordScript.endsWith(write + digest) ||
    keysOf(record?.env).sort().join(",") !== "PRERELEASE,RELEASE_ID" ||
    lookup(record, "env", "RELEASE_ID") !==
      "${{ steps.publish.outputs.release_id }}" ||
    lookup(record, "env", "PRERELEASE") !== "${{ inputs.prerelease }}" ||
    record?.if !== undefined ||
    record?.["continue-on-error"] !== undefined
  ) {
    violations.push(
      "stage must hash the identity file written after publication",
    );
  }
  if (
    upload?.id !== "upload_state" ||
    !/^actions\/upload-artifact@[0-9a-f]{40}$/.test(scalarText(upload?.uses)) ||
    lookup(upload, "with", "name") !== "release-state" ||
    lookup(upload, "with", "path") !== "release-state/state.json" ||
    lookup(upload, "with", "if-no-files-found") !== "error" ||
    upload?.if !== undefined ||
    upload?.["continue-on-error"] !== undefined
  ) {
    violations.push(
      "stage must upload the hashed identity file and fail on upload errors",
    );
  }
  if (
    lookup(guard, "env", "ARTIFACT_ID") !==
      "${{ steps.upload_state.outputs.artifact-id }}" ||
    scalarText(guard?.run).trim() !== 'test -n "$ARTIFACT_ID"' ||
    guard?.if !== undefined ||
    guard?.["continue-on-error"] !== undefined
  ) {
    violations.push("stage must require the identity upload's artifact ID");
  }
  return violations;
}

// Drops whole-line comments so prose above the next step cannot satisfy or trip a check.
export function withoutYAMLComments(text: string): string {
  return text
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n");
}

// Text of the compiled lock between two markers; an empty endMarker takes the rest of the file.
export function lockSection(
  source: string,
  startMarker: string,
  endMarker: string,
): string {
  const start = source.indexOf(startMarker);
  if (start < 0)
    throw new Error(
      `release.lock.yml has no ${JSON.stringify(startMarker)} section`,
    );
  const from = start + startMarker.length;
  if (endMarker === "") return source.slice(from);
  const end = source.indexOf(endMarker, from);
  if (end < 0)
    throw new Error(
      `release.lock.yml has no ${JSON.stringify(endMarker)} section`,
    );
  return source.slice(from, end);
}

// A compiled top-level job bounded by the next top-level job key, not by a neighbour's name.
export function jobKeySection(source: string, job: string): string {
  const marker = `\n  ${job}:\n`;
  const start = source.indexOf(marker);
  if (start < 0)
    throw new Error(
      `release.lock.yml has no ${JSON.stringify(marker)} section`,
    );
  const rest = source.slice(start + marker.length);
  const next = /^ {2}[A-Za-z_][\w-]*:\r?\n/m.exec(rest);
  return next === null ? rest : rest.slice(0, next.index);
}

// The named compiled step, bounded by the next step.
function compiledStepSection(
  source: string,
  step: string,
  nextStep: string,
): string {
  return lockSection(
    source,
    `\n      - name: ${step}\n`,
    `\n      - name: ${nextStep}\n`,
  );
}

// From the named compiled step to the end of the text.
function compiledStepToEnd(source: string, step: string): string {
  const start = source.indexOf(`\n      - name: ${step}\n`);
  if (start < 0)
    throw new Error(
      `compiled workflow is missing step ${JSON.stringify(step)}`,
    );
  return source.slice(start);
}

// A compiled job section as its steps; null when no step matches, which a caller must read as "step not found" and not
// skip.
export function splitSteps(section: string): string[] | null {
  const starts = [...section.matchAll(/^ {6}- name: /gm)].map((m) => m.index);
  if (starts.length === 0) return null;
  return starts.map((start, i) =>
    section.slice(start, starts[i + 1] ?? section.length),
  );
}

// Each `uses:` must name a 40-hex commit; local actions carry no ref.
export function assertEveryActionIsSHAPinnedViolations(
  source: string,
): string[] {
  const violations: string[] = [];
  for (const line of source.split("\n")) {
    let trimmed = line.trim();
    if (trimmed.startsWith("- ")) trimmed = trimmed.slice(2);
    if (!trimmed.startsWith("uses:")) continue;
    let ref = trimmed.slice("uses:".length).trim();
    const comment = ref.indexOf(" #");
    if (comment >= 0) ref = ref.slice(0, comment);
    ref = ref.trim();
    if (ref.startsWith("./")) continue;
    const at = ref.indexOf("@");
    if (at < 0) {
      violations.push(
        `action ${JSON.stringify(ref)} has no ref; pin it to a 40-hex commit`,
      );
      continue;
    }
    const sha = ref.slice(at + 1);
    if (!/^[0-9a-f]{40}$/.test(sha)) {
      violations.push(
        `action ${JSON.stringify(ref)} is not pinned to a 40-hex commit`,
      );
    }
  }
  return violations;
}

// The workflow runs only on workflow_dispatch, and its one input, prerelease, is a boolean that defaults to false.
export function releaseTriggerViolations(triggers: string): string[] {
  let doc: unknown;
  try {
    doc = parse(`on:\n${triggers}`);
  } catch (error) {
    if (!(error instanceof YAMLError)) throw error;
    return [`release triggers are not valid YAML: ${error.message}`];
  }
  const on = lookup(doc, "on");
  const names = keysOf(on);
  if (!names.includes("workflow_dispatch") || names.length !== 1) {
    return ["release must run only on workflow_dispatch"];
  }
  const inputs = lookup(on, "workflow_dispatch", "inputs");
  const inputNames = keysOf(inputs);
  const type = lookup(inputs, "prerelease", "type");
  const fallback = lookup(inputs, "prerelease", "default");
  if (
    inputNames.length !== 1 ||
    inputNames[0] !== "prerelease" ||
    type !== "boolean" ||
    fallback !== false
  ) {
    return [
      "release must take exactly one dispatch input, prerelease, a boolean that defaults to false",
    ];
  }
  return [];
}

// The compiled lock's detection job must conclude on skipped runs via gh-aw's bundled conclusion script, never call the
// retired binary installer, keep an unconditional step, and stay strict.
export function detectionBootstrapViolations(lockSource: string): string[] {
  const detection = jobKeySection(lockSource, "detection");
  const violations: string[] = [];

  if (detection.includes("install_threat_detect_binary.sh")) {
    violations.push(
      "detection must not invoke the retired install_threat_detect_binary.sh script",
    );
  }

  const skipCondition =
    "steps.detection_guard.outputs.run_detection == 'false'";
  const conclusionCall =
    'bash "${RUNNER_TEMP}/gh-aw/actions/conclude_threat_detection.sh"';
  const skippedConclusionStep =
    (splitSteps(detection) ?? []).find(
      (step) =>
        step.includes(skipCondition) &&
        step.includes("Conclude threat detection"),
    ) ?? "";
  if (skippedConclusionStep === "") {
    violations.push("detection conclusion must cover the skipped-run path");
  } else if (!skippedConclusionStep.includes(conclusionCall)) {
    violations.push(
      "the skipped-run conclusion step must itself invoke conclude_threat_detection.sh",
    );
  }

  if (!detection.includes("if: always()")) {
    violations.push("detection must keep an unconditional step");
  }
  if (!detection.includes('GH_AW_DETECTION_CONTINUE_ON_ERROR: "false"')) {
    violations.push("detection must remain strict (continue-on-error: false)");
  }
  return violations;
}

const quote = (text: string): string => JSON.stringify(text);

// A later check in prepare cannot protect the tag write in release. Inspect
// the actual action inputs, independently of the comparison step's env.
function preTagViolations(steps: Mapping[]): string[] {
  const checks = steps.filter(
    (step) => lookup(step, "with", "command") === "check-commit",
  );
  if (checks.length !== 1) return ["release must run exactly one check-commit"];
  const check = checks[0]!;
  const violations: string[] = [];
  const resume = "env.MODE == 'resume'";
  if (check.if !== resume)
    violations.push("pre-tag check must run exactly on resume");
  if (check["continue-on-error"] !== undefined)
    violations.push("pre-tag check failure must be fatal");
  if (
    check.uses !== "./.github/actions/release" ||
    lookup(check, "with", "checkout") !== undefined
  )
    violations.push("pre-tag check must use the reviewed release action");
  for (const [key, value] of [
    ["sha", "${{ steps.confirm.outputs.resume_sha }}"],
    ["parent", "${{ steps.confirm.outputs.resume_parent }}"],
    ["tag", "${{ steps.confirm.outputs.resume_tag }}"],
    ["author", "${{ steps.identity.outputs.name }}"],
  ] as const) {
    if (lookup(check, "with", key) !== value)
      violations.push(`pre-tag check must bind ${key}`);
  }

  const at = steps.indexOf(check);
  const selection = steps.findIndex((step) =>
    /^\s*git checkout --detach "\$RESUME_PARENT"\s*$/m.test(
      scalarText(step.run),
    ),
  );
  const identity = steps.findIndex((step) => step.id === "identity");
  const result = steps.findIndex((step) => step.id === "result");
  if (
    selection < 0 ||
    selection >= at ||
    steps[selection]?.if !== resume ||
    steps[selection]?.["continue-on-error"] !== undefined ||
    identity < 0 ||
    identity >= at ||
    at >= result
  )
    violations.push(
      "release must check the commit after parent selection and App identity and before the result",
    );
  return violations;
}

function recoveryViolations(
  job: string,
  parsed: Mapping,
  id: string,
  decision: number,
) {
  const violations: string[] = [];
  const steps = parsed.steps as Mapping[];
  if (
    !isDeepStrictEqual(parsed.permissions, {
      contents: "read",
      actions: "read",
    })
  )
    violations.push(job + " requires only contents: read and actions: read");
  const [discover, download, verify, bind] = steps.slice(
    decision + 1,
    decision + 5,
  );
  const output = (step: string, key: string) =>
    "${{ steps." + step + ".outputs." + key + " }}";
  const reader = {
    GH_TOKEN: "${{ github.token }}",
    BASE_SHA: "${{ github.sha }}",
    TARGET_SHA: output(id, "resume_sha"),
    TAG: output(id, "resume_tag"),
    RELEASE_AUTHOR: "agx-release[bot]",
  };
  const command = "node .github/tools/src/release/recovery-evidence.ts ";
  if (
    [discover, download, verify].some(
      (step) =>
        step?.if !== "steps." + id + ".outputs.mode == 'repair'" ||
        step?.["continue-on-error"] !== undefined,
    ) ||
    discover?.id !== "discovery" ||
    discover.run !== command + "discover" ||
    !isDeepStrictEqual(discover.env, reader) ||
    download?.id !== "download" ||
    download.uses !==
      "actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333" ||
    !isDeepStrictEqual(download.with, {
      "github-token": "${{ github.token }}",
      repository: output("discovery", "repository"),
      "run-id": output("discovery", "runId"),
      "artifact-ids": output("discovery", "artifactId"),
      path: output("discovery", "path"),
      "merge-multiple": true,
      "digest-mismatch": "error",
    }) ||
    verify?.id !== "verified" ||
    verify.run !== command + "verify" ||
    !isDeepStrictEqual(verify.env, {
      ...reader,
      RECOVERY_PATH: output("discovery", "path"),
      DOWNLOAD_OUTCOME: "${{ steps.download.outcome }}",
    }) ||
    bind?.id !== "decision" ||
    bind.if !== undefined ||
    bind["continue-on-error"] !== undefined ||
    !isDeepStrictEqual(bind.env, {
      SELECTION: output(id, "mode"),
      ORIGINAL_TAG: reader.TAG,
      ORIGINAL_SHA: reader.TARGET_SHA,
      VERIFIED_TAG: output("verified", "tag"),
      VERIFIED_SHA: output("verified", "targetSha"),
      RUN_ID: output("verified", "runId"),
      ATTEMPT: output("verified", "attempt"),
      ARTIFACT: output("discovery", "artifactId"),
    }) ||
    !scalarText(bind.run).includes('"$RUN_ID" "$ATTEMPT" "$ARTIFACT"') ||
    steps
      .slice(0, decision + 5)
      .some(
        (step) =>
          /npm |semantic-release\.js/.test(scalarText(step.run)) ||
          step.id === "app-token",
      )
  )
    violations.push(
      job + " must bind the canonical failed attempt before analysis",
    );

  const readers = [discover, download, verify, steps[decision - 1]];
  if (job === "release")
    readers.push(
      ...steps.filter(
        (s) =>
          s.id === "identity" ||
          s.name === "Select the reviewed resume verifier",
      ),
    );
  const credential = /github\s*\.\s*token|secrets\s*\.\s*GITHUB_TOKEN/i;
  if (
    credential.test(JSON.stringify(parsed.env ?? {})) ||
    steps.some(
      (step) =>
        !readers.includes(step) && credential.test(JSON.stringify(step)),
    ) ||
    steps.some(
      (step) =>
        scalarText(step.uses).startsWith("actions/checkout@") &&
        lookup(step, "with", "persist-credentials") !== false,
    )
  )
    violations.push(job + " leaks lookup credentials");
  const analyze = steps.find((step) =>
    scalarText(step.run).includes("semantic-release.js"),
  );
  if (job === "level") {
    for (const name of [
      "Install npm 12",
      "Install release tooling",
      "Put the head on a local main branch",
    ]) {
      const matches = steps.filter((step) => step.name === name);
      if (
        matches.length !== 1 ||
        matches[0]?.if !== "steps.decision.outputs.mode == 'analyze'"
      )
        violations.push(
          `level setup step ${quote(name)} must guard on steps.decision.outputs.mode == 'analyze'`,
        );
    }
    if (
      lookup(analyze, "env", "AGX_SUPERSEDED_TAG") !== reader.TAG ||
      analyze?.if !== "steps.decision.outputs.mode == 'analyze'" ||
      lookup(parsed, "outputs", "level") !== output("plan", "level")
    )
      violations.push("level must bind analysis to the failed tag");
  } else if (
    lookup(analyze, "env", "AGX_SUPERSEDED_TAG") !==
      "${{ needs.level.outputs.tag }}" ||
    lookup(analyze, "env", "AGX_APPROVED_LEVEL") !==
      "${{ needs.level.outputs.level }}" ||
    analyze?.if !== "env.MODE == 'analyze'"
  )
    violations.push(
      "release must guard the computed level and superseded tag before push",
    );
  return violations;
}

/** Check each decision and its consumers in either workflow representation. */
export function resumeBindingViolations(
  level: string,
  release: string,
  prepare: string,
  stage: string,
): string[] {
  const violations: string[] = [];
  // Some text mutations deliberately break YAML. Keep reporting the independent rules below.
  let jobs;
  try {
    jobs = [level, release, prepare, stage].map((section) => parse(section));
  } catch (error) {
    if (error instanceof YAMLError) return ["invalid YAML in resume jobs"];
    throw error;
  }
  const [plan, approved, prepared, staged] = jobs;
  violations.push(...preTagViolations(approved.steps));
  for (const [job, parsed, id] of [
    ["level", plan, "resume"],
    ["release", approved, "confirm"],
  ] as const) {
    const steps: Mapping[] = parsed.steps;
    const decision = steps.findIndex((step) => step.id === id);
    violations.push(...recoveryViolations(job, parsed, id, decision));
    const producer = steps.findIndex((step) =>
      scalarText(step.run).startsWith(
        "node .github/tools/src/release/github.ts > ",
      ),
    );
    const list = steps[producer];
    const file = scalarText(lookup(steps[decision], "with", "published"));
    if (
      producer < 0 ||
      producer >= decision ||
      !steps
        .slice(0, producer)
        .some(
          (step) =>
            scalarText(step.uses).startsWith("actions/setup-node@") &&
            lookup(step, "with", "node-version") === "26.13.1" &&
            step.if === undefined &&
            step["continue-on-error"] === undefined,
        ) ||
      lookup(list, "env", "GH_TOKEN") !== "${{ github.token }}" ||
      !/^\$\{\{ runner\.temp \}\}\/[\w.-]+$/u.test(file) ||
      scalarText(list?.run).trim() !==
        'node .github/tools/src/release/github.ts > "' +
          file.replace("${{ runner.temp }}", "$RUNNER_TEMP") +
          '"' ||
      steps[decision]?.uses !== "./.github/actions/release" ||
      lookup(steps[decision], "with", "command") !== "resume-check" ||
      lookup(steps[decision], "with", "sha") !== "${{ github.sha }}" ||
      [list, steps[decision]].some(
        (step) =>
          step?.if !== undefined || step?.["continue-on-error"] !== undefined,
      )
    )
      violations.push(
        `${job} must supply complete authenticated pagination to ${id}`,
      );
  }

  const summary = plan.steps.find((s: Mapping) =>
    scalarText(s.run).includes("$GITHUB_STEP_SUMMARY"),
  );
  const compare = approved.steps.find(
    (s: Mapping) => lookup(s, "env", "CONFIRMED") !== undefined,
  );
  for (const [output, key, env, confirmed] of [
    ["mode", "mode", "MODE", "CONFIRMED"],
    ["evidence", "evidence", "EVIDENCE", "CONFIRMED_EVIDENCE"],
    ["resume_tag", "tag", "RESUME_TAG", "CONFIRMED_TAG"],
    ["resume_sha", "resume_sha", "RESUME_SHA", "CONFIRMED_SHA"],
    ["resume_parent", "resume_parent", "RESUME_PARENT", "CONFIRMED_PARENT"],
  ] as const) {
    const step =
      output === "mode" || output === "evidence" ? "decision" : "resume";
    const value = "${{ steps." + step + ".outputs." + output + " }}";
    if (
      plan.outputs?.[key] !== value ||
      lookup(summary, "env", env) !== value ||
      !scalarText(summary?.run).includes("$" + env) ||
      lookup(approved, "env", env) !== "${{ needs.level.outputs." + key + " }}"
    )
      violations.push(`level must present and pass ${output} for approval`);
    if (
      lookup(compare, "env", confirmed) !==
        "${{ steps." +
          (step === "decision" ? "decision" : "confirm") +
          ".outputs." +
          output +
          " }}" ||
      !scalarText(compare?.run).includes("$" + confirmed) ||
      !scalarText(compare?.run).includes("$" + env) ||
      compare?.if !== undefined ||
      compare?.["continue-on-error"] !== undefined ||
      approved.steps.indexOf(compare) >=
        approved.steps.findIndex((s: Mapping) => s.id === "app-token")
    )
      violations.push(
        `release must compare confirmed ${output} before minting the token`,
      );
  }
  for (const [job, upstream, section, consumer, source, sha, parent] of [
    [
      "prepare",
      "release",
      prepare,
      prepared,
      approved,
      "result.outputs.target_sha",
      "result.outputs.target_parent",
    ],
    [
      "stage",
      "prepare",
      stage,
      staged,
      prepared,
      "target.outputs.sha",
      "target.outputs.parent",
    ],
  ] as const) {
    for (const [key, step] of [
      ["target_sha", sha],
      ["target_parent", parent],
    ] as const) {
      if (
        lookup(source, "outputs", key) !== "${{ steps." + step + " }}" ||
        lookup(consumer, "env", key.toUpperCase()) !==
          "${{ needs." + upstream + ".outputs." + key + " }}"
      )
        violations.push(`${job} must consume ${upstream}'s verified ${key}`);
    }
    if (
      !section.includes("--first-parent") ||
      !section.includes('git checkout --detach "$TARGET_PARENT"') ||
      section.includes('git checkout --detach "$GITHUB_SHA^1"')
    )
      violations.push(
        `${job} must bind the selected first-parent ancestor and reviewed parent`,
      );
  }
  return violations;
}

// Checks the security and wiring invariants of release.md's source and returns every violation, instead of stopping at
// the first. The real file must return none; a mutated copy must return at least one, so a relaxed rewrite of this
// table cannot pass silently. Prose and generated step names stay out of the tables below: they break on a harmless
// rename.
export function releaseWorkflowContractViolations(source: string): string[] {
  const level = workflowJobSection(source, "level", "release");
  const releaseJob = workflowJobSection(source, "release", "prepare");
  const prepare = workflowJobSection(source, "prepare", "stage");
  const stage = workflowJobSection(source, "stage", "agent");
  const agent = workflowJobSection(source, "agent", "");
  const safe = workflowSection(source, "\nsafe-outputs:\n", "\njobs:\n");
  const writer = workflowJobSection(source, "write-notes", "level");
  const candidateUpload = workflowStepToEnd(
    prepare,
    "Upload release candidate",
  );
  const candidateDownload = workflowSection(
    stage,
    "\n            - name: Download release candidate\n",
    "\n            - name: Prepare independent bundle directory\n",
  );

  const violations = resumeBindingViolations(level, releaseJob, prepare, stage);
  violations.push(...comparisonViolations(prepare, stage));
  const tables: [string, string, string[]][] = [
    [
      "level",
      level,
      [
        "contents: read",
        "command: resume-check",
        "npm ci --ignore-scripts",
        "semantic-release.js --dry-run --no-ci -e ./.github/release/.releaserc.json",
        // The level is on the run page before the release approval.
        '>> "$GITHUB_STEP_SUMMARY"',
      ],
    ],
    [
      "release",
      releaseJob,
      [
        "environment: release-commit",
        "name: release (${{ needs.level.outputs.level || needs.level.outputs.mode }}${{ needs.level.outputs.evidence && format(' superseding {0}', needs.level.outputs.tag) || '' }})",
        "github.ref == 'refs/heads/main'",
        "npm ci --ignore-scripts",
        "actions/create-github-app-token@",
        "AGX_MAJOR_APPROVED",
        "persist-credentials: false",
        "semantic-release.js --no-ci -e ./.github/release/.releaserc.json",
      ],
    ],
    [
      "target validation",
      prepare,
      [
        "needs: [release, level]",
        "TARGET_SHA: ${{ needs.release.outputs.target_sha }}",
        "tag: ${{ needs.release.outputs.tag }}",
        "^[0-9a-f]{40}$",
        "git merge-base --is-ancestor",
        "persist-credentials: false",
        "fetch-depth: 0",
        "credential.helper=!f()",
        "./.github/actions/conformance",
        "path: release-target",
        "uses: ./.github/actions/release",
        "command: check-commit",
        "command: bundle",
      ],
    ],
    [
      "draft staging",
      stage,
      [
        "needs: [prepare, level]",
        "pull-requests: read",
        "id-token: write",
        "attestations: write",
        "diff --brief --recursive --no-dereference rebuilt release-assets",
        "actions/attest-build-provenance@",
        "subject-path: rebuilt/*",
        "uses: ./.github/actions/release",
        "command: context",
        "command: stage",
        "notes: release-context/baseline-notes.md",
        "token: ${{ github.token }}",
        "release_id:",
        "published:",
        "release-state",
      ],
    ],
    [
      "agent",
      agent,
      [
        "needs: [prepare, stage]",
        "needs.stage.outputs.published == 'false'",
        "contents: read",
        "copilot-requests: write",
        "name: release-context",
      ],
    ],
    [
      "notes boundary",
      safe,
      [
        "update-release-notes:",
        "needs.detection.result == 'success'",
        "body:",
        "type: string",
        "permissions: {}",
      ],
    ],
    [
      "candidate retention",
      candidateUpload,
      [
        "name: release-candidate",
        "path: release-assets/",
        "retention-days: 30",
      ],
    ],
    [
      "candidate download",
      candidateDownload,
      ["name: release-candidate", "path: release-assets"],
    ],
  ];
  for (const [label, section, wants] of tables) {
    for (const want of wants) {
      if (!section.includes(want))
        violations.push(`${label} missing ${quote(want)}`);
    }
  }
  if (countOf(source, "retention-days: 30") !== 1) {
    violations.push(
      "only the release-candidate upload may set retention-days: 30",
    );
  }
  if (candidateDownload.includes("if:")) {
    violations.push("release-candidate download must be unconditional");
  }
  if (candidateDownload.includes("continue-on-error:")) {
    violations.push("release-candidate download failure must be fatal");
  }

  // Only stage and the notes writer can change repository content with their job token.
  const contentsWrite = /^\s*contents: write\s*$/m;
  for (const [name, section] of [
    ["level", level],
    ["release", releaseJob],
    ["prepare", prepare],
    ["agent", agent],
  ] as const) {
    if (contentsWrite.test(section))
      violations.push(`${name} must not hold contents: write`);
  }

  // Each downstream condition opts out of the implicit success(), which a skipped ancestor would turn into a skip,
  // and tests its direct upstream instead.
  for (const [name, section, cond] of [
    ["prepare", prepare, "!cancelled() && needs.release.result == 'success'"],
    ["stage", stage, "!cancelled() && needs.prepare.result == 'success'"],
    [
      "agent",
      agent,
      "!cancelled() && needs.stage.result == 'success' && needs.stage.outputs.published == 'false'",
    ],
  ] as const) {
    if (workflowJobCondition(section) !== "${{ " + cond + " }}") {
      violations.push(
        `${name} must test its direct upstream: want if: ` +
          "${{ " +
          cond +
          " }}",
      );
    }
  }

  // The release approval covers every level, and the job name shows it. The plugin refuses a major unless the level
  // job reported one, so a release cannot turn out major after the maintainer approved something lower.
  const releaseCondition = workflowJobCondition(releaseJob);
  if (!releaseCondition.includes("needs.level.result == 'success'")) {
    violations.push("release must run only after level succeeded");
  }
  if (
    !workflowStepBody(releaseJob, "Run semantic-release").includes(
      "AGX_MAJOR_APPROVED: ${{ needs.level.outputs.level == 'major' }}\n",
    )
  ) {
    violations.push(
      "release must derive AGX_MAJOR_APPROVED from the level the approver saw",
    );
  }
  // A dispatch reruns the head: an operator cannot pick the target or the version. The one input chooses the
  // publication state, never the commit.
  const triggers = workflowSection(source, "\non:\n", "\nconcurrency:\n");
  violations.push(...releaseTriggerViolations(triggers));
  if (
    !source.includes("\nrun-name: Agentics Release #${{ github.run_number }}\n")
  ) {
    violations.push("run-name must identify the run");
  }
  if (prepare.includes("command: version")) {
    violations.push(
      "prepare must take the tag from the release job, not compute a version",
    );
  }

  // The release job pushes with a token that bypasses the main ruleset, so prepare, which holds no token, checks the
  // commit before it bundles it. Each input is pinned inside the check's own step, because the bundle step carries
  // identical sha and tag lines that would satisfy a search of the whole job.
  const commitCheck = withoutYAMLComments(
    workflowStepContaining(prepare, "command: check-commit"),
  );
  for (const want of [
    "uses: ./.github/actions/release\n",
    "sha: ${{ steps.target.outputs.sha }}\n",
    "tag: ${{ needs.release.outputs.tag }}\n",
    "parent: ${{ steps.target.outputs.parent }}\n",
    "author: ${{ needs.release.outputs.author }}\n",
  ]) {
    if (!commitCheck.includes(want)) {
      violations.push(
        `release commit check missing ${quote(want.replace(/\n$/, ""))}`,
      );
    }
  }
  for (const skip of ["if:", "continue-on-error:"]) {
    if (commitCheck.includes(skip)) {
      violations.push(`the release commit check must not carry ${quote(skip)}`);
    }
  }
  const ancestry = prepare.indexOf("git merge-base --is-ancestor");
  const commitCheckAt = prepare.indexOf("command: check-commit");
  const bundleAt = prepare.indexOf("command: bundle");
  if (
    ancestry < 0 ||
    commitCheckAt < 0 ||
    bundleAt < 0 ||
    !(ancestry < commitCheckAt && commitCheckAt < bundleAt)
  ) {
    violations.push(
      "prepare must verify the release commit after the main-ancestry check and before it bundles it",
    );
  }

  // The check runs its verifier from the workspace, so the workspace must be a reviewed commit when the check runs:
  // the dispatched head for analysis, or the selected release commit's parent for resume. A release job that edits
  // .github/tools/src/release or the local action would otherwise pass its own check. The target gets its own checkout after the check.
  const verifierRef = "ref: ${{ github.sha }}\n";
  const targetRef = "ref: ${{ steps.shape.outputs.sha }}\n";
  const firstParent = 'git checkout --detach "$TARGET_PARENT"';
  for (const [label, ref] of [
    ["verifier", verifierRef],
    ["target", targetRef],
  ] as const) {
    const step = withoutYAMLComments(workflowStepContaining(prepare, ref));
    for (const want of [
      "uses: actions/checkout@",
      "fetch-depth: 0\n",
      "persist-credentials: false\n",
    ]) {
      if (!step.includes(want)) {
        violations.push(
          `${label} checkout missing ${quote(want.replace(/\n$/, ""))}`,
        );
      }
    }
  }
  const verifierAt = prepare.indexOf(verifierRef);
  if (verifierAt < 0 || commitCheckAt < 0 || verifierAt > commitCheckAt) {
    violations.push(
      "prepare must check out the pushed head before the release commit check, so the verifier code is reviewed",
    );
  }
  const targetAt = prepare.indexOf(targetRef);
  if (
    targetAt < 0 ||
    commitCheckAt < 0 ||
    bundleAt < 0 ||
    !(commitCheckAt < targetAt && targetAt < bundleAt)
  ) {
    violations.push(
      "prepare must check out the release target only after the release commit check and before the bundle",
    );
  }
  const firstParentStep = withoutYAMLComments(
    workflowStepContaining(prepare, firstParent),
  );
  const firstParentAt = prepare.indexOf(firstParent);
  if (
    !firstParentStep.includes("if: needs.level.outputs.mode != 'analyze'\n") ||
    verifierAt < 0 ||
    commitCheckAt < 0 ||
    !(verifierAt < firstParentAt && firstParentAt < commitCheckAt)
  ) {
    violations.push(
      "prepare must move the verifier to the release commit's first parent on a resumed run, before the release commit check",
    );
  }

  for (const [name, job, target] of [
    ["prepare", prepare, targetRef],
    ["stage", stage, "ref: ${{ needs.prepare.outputs.target_sha }}\n"],
  ] as const) {
    const verifier = withoutYAMLComments(
      workflowStepContaining(job, verifierRef),
    );
    const data = withoutYAMLComments(workflowStepContaining(job, target));
    const bundle = withoutYAMLComments(
      workflowStepContaining(job, "command: bundle"),
    );
    if (
      !verifier.includes("uses: actions/checkout@") ||
      verifier.includes("path:") ||
      !verifier.includes("persist-credentials: false") ||
      !verifier.includes("fetch-depth: 0") ||
      !data.includes("path: release-target\n") ||
      !data.includes("persist-credentials: false") ||
      !data.includes("fetch-depth: 0") ||
      !bundle.includes("uses: ./.github/actions/release") ||
      bundle.includes("checkout:") ||
      !bundle.includes("repo: ${{ github.workspace }}/release-target\n")
    )
      violations.push(
        `${name} must build the target with the reviewed workspace tools`,
      );
  }
  const rebuild = stage.indexOf("command: bundle");
  if (!(
    stage.indexOf(verifierRef) >= 0 &&
    stage.indexOf(verifierRef) < stage.indexOf(firstParent) &&
    stage.indexOf(firstParent) < stage.indexOf("git rev-list --parents") &&
    stage.indexOf("git rev-list --parents") <
      stage.indexOf("git merge-base --is-ancestor") &&
    stage.indexOf("git merge-base --is-ancestor") <
      stage.indexOf("path: release-target") &&
    stage.indexOf("path: release-target") < rebuild &&
    rebuild < stage.indexOf("diff --brief")
  ))
    violations.push(
      "stage must bind the reviewed parent before rebuilding and comparing the target",
    );
  if (
    !workflowStepContaining(stage, "command: stage").includes(
      "assets: rebuilt\n",
    ) ||
    !workflowStepContaining(stage, "command: bundle").includes(
      "out: ${{ github.workspace }}/rebuilt\n",
    )
  )
    violations.push("stage must publish the independently rebuilt directory");

  // stage builds the notes from the baseline semantic-release wrote in the release job. The artifact lands under
  // release-baseline-in in the workspace root, where the context step resolves its relative input.
  const baselineDownload = withoutYAMLComments(
    workflowStepContaining(stage, "name: release-baseline\n"),
  );
  for (const want of [
    "uses: actions/download-artifact@",
    "name: release-baseline\n",
    "path: release-baseline-in\n",
  ]) {
    if (!baselineDownload.includes(want)) {
      violations.push(
        `baseline download missing ${quote(want.replace(/\n$/, ""))}`,
      );
    }
  }
  const contextStep = withoutYAMLComments(
    workflowStepContaining(stage, "command: context"),
  );
  if (!contextStep.includes("baseline: release-baseline-in/baseline.md\n")) {
    violations.push(
      'context step missing "baseline: release-baseline-in/baseline.md"',
    );
  }
  const baselineAt = stage.indexOf("name: release-baseline\n");
  const contextAt = stage.indexOf("command: context");
  if (baselineAt < 0 || contextAt < 0 || baselineAt > contextAt) {
    violations.push(
      "stage must download the baseline notes before it builds the context",
    );
  }

  // The dispatch input chooses the publication state, so stage must receive it, the prepared release identity must
  // record it, and the notes job must refuse a record that is not a boolean.
  const stageStep = withoutYAMLComments(
    workflowStepContaining(stage, "command: stage"),
  );
  if (
    !stageStep
      .split("\n")
      .includes("                  prerelease: ${{ inputs.prerelease }}")
  ) {
    violations.push("the stage step must pass the dispatch input prerelease");
  }
  const recordStep = withoutYAMLComments(
    workflowStepBody(stage, "Record prepared release identity"),
  );
  for (const want of [
    "PRERELEASE: ${{ inputs.prerelease }}\n",
    '--argjson prerelease "$PRERELEASE"',
    "prerelease:$prerelease",
  ]) {
    if (!recordStep.includes(want)) {
      violations.push(
        `the prepared release identity must record the mode: missing ${quote(want)}`,
      );
    }
  }
  if (
    !withoutYAMLComments(writer).includes(
      "RELEASE_STATE_FILE: release-state/state.json\n",
    )
  ) {
    violations.push("the notes writer must use the bound artifact input");
  }
  if (
    !withoutYAMLComments(safe).includes(
      'cp -- "$GH_AW_AGENT_OUTPUT" notes-handoff/agent_output.json',
    )
  ) {
    violations.push("the handoff must use the detector-approved envelope");
  }

  // The notes baseline comes from semantic-release, so no prose or input description may still attribute it to
  // GitHub's note generator.
  for (const stale of [
    "GitHub-generated notes",
    "GitHub's generated changelog",
    "GitHub's generated notes",
  ]) {
    if (source.includes(stale)) {
      violations.push(
        `release.md still names ${quote(stale)}, but semantic-release writes the baseline`,
      );
    }
  }

  // One environment: the release job waits for a reviewer there and holds the App secrets.
  if (countOf(source, "environment:") !== 1) {
    violations.push("exactly the release job may name an environment");
  }
  for (const section of [level, prepare, stage, agent]) {
    if (section.includes("environment:")) {
      violations.push("only the release job may name an environment");
    }
  }
  for (const section of [level, prepare, stage, agent]) {
    if (withoutYAMLComments(section).includes("secrets.")) {
      violations.push("secrets reach only the release job");
    }
  }
  // npm code runs before the token exists: the install step must precede the token mint, no token reaches the install
  // step, and the App token reaches exactly two steps.
  const install = releaseJob.indexOf("npm ci --ignore-scripts");
  const mint = releaseJob.indexOf("actions/create-github-app-token@");
  if (install < 0 || mint < 0 || install > mint) {
    violations.push(
      "release must install npm packages before it mints the App token",
    );
  }
  for (const [name, section] of [
    ["level", level],
    ["release", releaseJob],
  ] as const) {
    const step = withoutYAMLComments(
      workflowStepBody(section, "Install release tooling"),
    );
    if (step === "" || step.includes("token") || step.includes("secrets.")) {
      violations.push(
        `${name}: the npm install step must exist and run with no token in its environment`,
      );
    }
  }
  const minted = "steps.app-token.outputs.token";
  if (countOf(releaseJob, minted) !== 2) {
    violations.push(
      "the App token may reach only the semantic-release step and the result step",
    );
  }
  if (!workflowStepBody(releaseJob, "Run semantic-release").includes(minted)) {
    violations.push("the semantic-release step must receive the App token");
  }
  if (
    !workflowStepBody(releaseJob, "Record the release commit and tag").includes(
      minted,
    )
  ) {
    violations.push("the result step must receive the App token");
  }
  for (const retired of [
    "\n    publish:\n",
    "command: publish",
    "release-id:",
  ]) {
    if (source.includes(retired))
      violations.push(`retired publication path ${quote(retired)}`);
  }

  // The bytes are attested before the first one reaches GitHub: re-derive, verify, then attest, then stage. A consumer
  // verifies the attestation, so it must exist before the pre-release is published. Anchored on the re-derive step's
  // verification line rather than its step name, which renames more often than the invariant changes.
  const rederive = stage.indexOf(
    "diff --brief --recursive --no-dereference rebuilt release-assets",
  );
  const verified = stage.indexOf("command: verify");
  const attest = stage.indexOf("actions/attest-build-provenance@");
  const staged = stage.indexOf("command: stage");
  if (
    rederive < 0 ||
    attest < 0 ||
    staged < 0 ||
    !(rederive < attest && attest < staged)
  ) {
    violations.push("stage must re-derive, attest, then stage, in that order");
  }
  if (
    verified < 0 ||
    rederive < 0 ||
    attest < 0 ||
    !(rederive < verified && verified < attest)
  ) {
    violations.push("stage must verify the bundle before attestation");
  }

  for (const obsolete of [
    "select-notes:",
    "release-final-notes",
    "upload_artifact",
    "pr-allowlist.txt",
    "update-release:",
    "release-bundle.sh",
    "release-context.sh",
    "release-publish.sh",
  ]) {
    if (source.includes(obsolete))
      violations.push(`obsolete notes path ${quote(obsolete)}`);
  }
  if (
    !source.includes("group: agentics-release") ||
    !source.includes("cancel-in-progress: false")
  ) {
    violations.push(
      "draft assembly and publication must share workflow serialization",
    );
  }
  violations.push(...assertEveryActionIsSHAPinnedViolations(source));
  return violations;
}

// Inference is billed to the organization through the Actions token: only agent and detection receive copilot-requests:
// write, and neither depends on the inference PAT secret.
const COPILOT_REQUESTS_WRITE = /^ {6}copilot-requests: write(?: #.*)?$/gm;
const HAS_COPILOT_REQUESTS_WRITE = /^ {6}copilot-requests: write(?: #.*)?$/m;

export function orgBillingViolations(compiled: string): string[] {
  const violations: string[] = [];
  if ((compiled.match(COPILOT_REQUESTS_WRITE)?.length ?? 0) !== 2) {
    violations.push(
      "only agent and detection must receive organization inference permission",
    );
  }
  if (compiled.includes("secrets.COPILOT_GITHUB_TOKEN")) {
    violations.push("workflow still depends on the inference PAT secret");
  }
  for (const job of ["agent", "detection"]) {
    const section = jobKeySection(compiled, job);
    if (!HAS_COPILOT_REQUESTS_WRITE.test(section)) {
      violations.push(`${job} lacks organization inference permission`);
    }
    if (
      !section.includes("          COPILOT_GITHUB_TOKEN: ${{ github.token }}\n")
    ) {
      violations.push(
        `${job} does not authenticate inference with the Actions token`,
      );
    }
  }
  return violations;
}

// Checks the compiled release.lock.yml.
export function compiledReleaseLockViolations(compiled: string): string[] {
  const violations = preTagViolations(
    parse(jobKeySection(compiled, "release")).steps,
  );
  const prepare = jobKeySection(compiled, "prepare");
  const stage = jobKeySection(compiled, "stage");
  violations.push(...comparisonViolations(prepare, stage));
  const upload = compiledStepToEnd(prepare, "Upload release candidate");
  const download = compiledStepSection(
    stage,
    "Download release candidate",
    "Prepare independent bundle directory",
  );
  if (
    !upload.includes("name: release-candidate") ||
    !upload.includes("path: release-assets/") ||
    !upload.includes(
      "retention-days: ${{ vars.GH_AW_DEFAULT_ARTIFACT_RETENTION_DAYS || '30' }}",
    )
  ) {
    violations.push(
      "compiled release-candidate upload must retain the candidate for 30 days",
    );
  }
  if (download.includes("if:")) {
    violations.push(
      "compiled release-candidate download must be unconditional",
    );
  }
  if (download.includes("continue-on-error:")) {
    violations.push(
      "compiled release-candidate download failure must be fatal",
    );
  }
  const update = jobKeySection(compiled, "update_release_notes");
  if (update.includes("(${{")) {
    violations.push(
      "compiled safe-output condition contains nested expression markers",
    );
  }
  if (
    !update.includes("needs.detection.result == 'success'") ||
    !update.includes("needs.detection.outputs.detection_success == 'true'") ||
    !update.includes("GH_AW_AGENT_OUTPUT:")
  ) {
    violations.push(
      "compiled notes handoff lacks detection gate or safe-output transport",
    );
  }
  if (
    lockSection(compiled, "\n  agent:\n", "\n  conclusion:\n").includes(
      "contents: write",
    )
  ) {
    violations.push("compiled agent has write permission");
  }
  if (!compiled.includes("environment: release-commit")) {
    violations.push("compiled workflow lost an environment");
  }
  return violations;
}

// The compiled lock, which is what GitHub runs, has no push trigger and carries the one prerelease input; gh-aw adds
// its own aw_context input to every compiled workflow_dispatch.
export function lockTriggerViolations(lock: string): string[] {
  const triggers = lockSection(lock, "\non:\n", "\npermissions:");
  let doc: unknown;
  try {
    doc = parse(`on:\n${triggers}`);
  } catch (error) {
    if (!(error instanceof YAMLError)) throw error;
    return [`parse the compiled triggers: ${error.message}`];
  }
  const on = lookup(doc, "on");
  const names = keysOf(on);
  if (!names.includes("workflow_dispatch") || names.length !== 1) {
    return [
      `compiled release.lock.yml must run only on workflow_dispatch, got ${names.length} triggers`,
    ];
  }
  const inputs = lookup(on, "workflow_dispatch", "inputs");
  const inputNames = keysOf(inputs).sort();
  if (inputNames.join(",") !== "aw_context,prerelease") {
    return [
      `compiled dispatch inputs = [${inputNames.join(" ")}], want aw_context and prerelease`,
    ];
  }
  const type = lookup(inputs, "prerelease", "type");
  const fallback = lookup(inputs, "prerelease", "default");
  if (type !== "boolean" || fallback !== false) {
    return [
      `compiled prerelease input is type ${quote(scalarText(type))} default ${scalarText(fallback)}, want a boolean that defaults to false`,
    ];
  }
  return [];
}
