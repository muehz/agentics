import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, posix } from "node:path";
import { after, before, describe, it, test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import {
  formatSubjectInput,
  subjectInputPacketPath,
  subjectInputPath,
} from "../bank/subject-input.ts";
import { deriveSubjectInput } from "../bank/subject-migration.ts";
import { cycleDependencies } from "../cli/cycle-run.ts";
import { fixtureDigest } from "../cli/verbs/workspace.ts";
import { readEveryPage } from "../cli/verbs/testing/cycle.ts";
import {
  companionHarness,
  resealTerminal,
} from "../cli/verbs/testing/workspace.ts";
import { fixtureCriteria } from "../compare/provider/responders.ts";
import { encodeVendorOutput } from "../compare/shims/vendor-output.ts";
import { bundledFixtureRoot } from "../cycle/bundled-fixtures.ts";
import { effectiveSubScenarioChunkSize } from "../cycle/config.ts";
import { run as runCycle } from "../cycle/run.ts";
import { claudeReplay, git, live, noEnv } from "../cycle/testing/run.ts";
import { computeRootDigest } from "../digest/digest.ts";
import { artifactPrompt, buildConfiguration } from "../packet/index.ts";
import { DEFAULT_SCENARIOS } from "../packet/target.ts";
import { readWorkspaceBank } from "../packet/workspace-bank.ts";
import type { ProviderRequest } from "../provider/types.ts";
import { marshalNormalizedScorecard } from "../results/scorecard.ts";
import { parseStoredScorecard } from "../results/scorecard-parse.ts";
import { AssetKind } from "../results/kind.ts";
import { testScorecard } from "../results/testing.ts";
import { firstMessage, sessionOpening } from "../run/subject-session.ts";
import { assessRetainedValidity } from "../runs/assessment.ts";
import { captureDeliveryOrigin } from "../runs/receipts.ts";
import { engineContentDigest, type TerminalRecord } from "../runs/terminal.ts";
import { openRoot } from "../storage/root.ts";
import { launchWithPlainStaging } from "../testing/plain-stage.ts";
import {
  loadWorkspaceFixture,
  stageWorkspaceRepo,
} from "../workspace/stage.ts";
import { auditCampaign, CampaignInputError } from "./coverage-index.ts";

const skills =
  "challenge decompose deepen diagnose docs execute explain forge gate gh git handoff hillclimb intent ops principles prototype recall review routing scaffold spec tdd threat-model triage zealot".split(
    " ",
  );
const revision = "a".repeat(40);
const criterion = "#193/recorded-grade";
function hash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

const normalized = testScorecard({
  asset: "skills/forge/SKILL.md",
  configuration: "with_skill",
  provider: "claude",
  requestedModel: "subject",
  graderModel: "grader",
  scenario: "happy",
  assertions: [
    {
      id: "F-1",
      text: "Writes the file",
      passed: false,
      evidence: '"No file written"',
    },
  ],
});
const card: {
  assertions: { id: string; text: string; passed: boolean; evidence: string }[];
} & Record<string, unknown> = JSON.parse(
  marshalNormalizedScorecard(normalized).toString("utf8"),
);
const identity = {
  bankKind: "canonical",
  bankPath: ".github/evals/skills/forge.md",
  bankVersion: 7,
  inputDigest: "b".repeat(64),
  skill: "forge",
  scenario: "happy",
  caseId: "s1",
  turn: 2,
  assertionId: "F-1",
  configuration: "with_skill",
  lane: "claude",
  run: "run-1",
  attempt: "attempt-1",
  servedDigest: "c".repeat(64),
  prerequisite: "file-visible",
  scorecard: "first.scorecard.json",
  scorecardDigest: hash(card),
};
function originFor(item: Partial<typeof identity>, sourceRevision = revision) {
  return {
    sourceRevision,
    case: item,
    receipt: { status: "confirmed", digest: item.servedDigest },
    prerequisite: { id: item.prerequisite, met: true },
  };
}
const origin = originFor(identity);
const expected = {
  origin: { path: "origin.json", digest: hash(origin) },
  criterion,
  ref: "first",
  sourceRevision: revision,
  check: "record-assertion",
  outcome: "fail",
  classification: "skill-failure",
  case: identity,
};
const proof = {
  ...expected,
  receipt: { status: "confirmed", digest: identity.servedDigest },
  prerequisite: { id: identity.prerequisite, met: true },
};
const link = { criterion, ref: expected.ref, path: "proof.json" };
const campaign = {
  version: 1,
  targetRevision: revision,
  skills,
  criteria: [criterion],
  mappings: [],
  runs: [identity.scorecard],
  corrections: [],
  evidence: [link],
};

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "evals-coverage-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function write(path: string, value: unknown) {
    writeFileSync(join(root, path), JSON.stringify(value));
  }
  let pin: { targetRevision: string; digest: string };
  function freeze(rows: unknown[]) {
    pin = { targetRevision: revision, digest: hash(rows) };
    write("inventory.json", rows);
  }
  function bind(item: Partial<typeof identity>, sourceRevision = revision) {
    const observed = originFor(item, sourceRevision);
    const digest = hash(observed);
    const path = digest + ".json";
    write(path, observed);
    return { path, digest };
  }
  const audit = () => auditCampaign(root, pin);
  async function disposition() {
    const result = await audit();
    assert.ok(result);
    assert.equal(result.coverage.length, 1);
    assert.equal(result.coverage[0]?.criterion, criterion);
    return result.coverage[0].disposition;
  }
  write("campaign.json", campaign);
  write(expected.origin.path, origin);
  freeze([expected]);
  write(link.path, proof);
  write(identity.scorecard, card);
  return { root, write, freeze, bind, audit, disposition };
}

test("a unique case verifies the recorded skill failure without verifying an entire cycle", async (t) => {
  const { audit } = fixture(t);
  const result = await audit();
  assert.equal(result?.code, 1);
  assert.match(result.text, /0\/26 skills verified/);
  assert.doesNotMatch(result.text, /F-1|first.scorecard|file-visible/);
  assert.deepEqual(result.coverage, [
    {
      criterion,
      disposition: "verified",
      evidence: [
        {
          ref: "first",
          sourceRevision: revision,
          check: expected.check,
          case: identity,
          receipt: "confirmed",
          prerequisiteMet: true,
          outcome: "fail",
          classification: "skill-failure",
          disposition: "verified",
        },
      ],
    },
  ]);
});

const changes = {
  bankKind: "workspace",
  bankPath: ".github/evals/workspace/forge.md",
  bankVersion: 8,
  inputDigest: "d".repeat(64),
  skill: "docs",
  scenario: "edge",
  caseId: "s2",
  turn: 1,
  assertionId: "F-2",
  configuration: "without_skill",
  lane: "copilot",
  run: "run-2",
  attempt: "attempt-2",
  servedDigest: "e".repeat(64),
  prerequisite: "another-file",
  scorecard: "second.scorecard.json",
  scorecardDigest: "f".repeat(64),
} satisfies typeof identity;

for (const [field, value] of Object.entries(changes)) {
  test(`the assertion ID cannot carry evidence across a changed ${field}`, async (t) => {
    const { write, freeze, bind, disposition } = fixture(t);
    write(link.path, { ...proof, case: { ...identity, [field]: value } });
    assert.equal(await disposition(), "missing");
    const incomplete = { ...identity, [field]: undefined };
    freeze([{ ...expected, case: incomplete, origin: bind(incomplete) }]);
    write(link.path, { ...proof, case: incomplete });
    assert.equal(
      await disposition(),
      "missing",
      `absent ${field} on both sides`,
    );
  });
}

for (const [field, change] of Object.entries({
  criterion: { criterion: "#193/unrelated" },
  reference: { ref: "second" },
  source: { sourceRevision: "b".repeat(40) },
  check: { check: "propose-action" },
  outcome: { outcome: undefined },
  classification: { classification: undefined },
  receipt: { receipt: null },
  staged: { receipt: { ...proof.receipt, status: "staged" } },
  delivery: { receipt: { ...proof.receipt, digest: "a".repeat(64) } },
  prerequisite: { prerequisite: { ...proof.prerequisite, met: false } },
  requirement: { prerequisite: { ...proof.prerequisite, id: "other" } },
})) {
  test(`missing or unrelated ${field} leaves a gap despite a submitted verdict`, async (t) => {
    const { write, disposition } = fixture(t);
    write(link.path, { ...proof, ...change, disposition: "verified" });
    assert.equal(await disposition(), "missing");
  });
}

test("dropping the reference or submitting the entire proof inline cannot remove or satisfy the expected row", async (t) => {
  const { write, disposition } = fixture(t);
  write("campaign.json", { ...campaign, criteria: [], evidence: [] });
  assert.equal(await disposition(), "missing");
  write("campaign.json", {
    ...campaign,
    evidence: [{ ...proof, path: "absent.json", disposition: "verified" }],
  });
  assert.equal(await disposition(), "missing");
});

test("a declared case needs a unique valid assertion from the referenced retained card", async (t) => {
  const { write, freeze, bind, disposition } = fixture(t);
  write(identity.scorecard, { ...card, durationMs: 100 });
  assert.equal(await disposition(), "missing");
  for (const change of [
    { asset: "skills/docs/SKILL.md" },
    { provider: "copilot" },
    { configuration: "without_skill" },
    { scenario: "edge" },
    { assertions: [] },
    { assertions: [...card.assertions, ...card.assertions] },
    { assertions: [{ ...card.assertions[0], invalid: "incomplete" }] },
    { assertions: [{ ...card.assertions[0], id: "F-2" }] },
  ]) {
    const changed = { ...card, ...change };
    const updated = { ...identity, scorecardDigest: hash(changed) };
    write(identity.scorecard, changed);
    freeze([{ ...expected, case: updated, origin: bind(updated) }]);
    write(link.path, { ...proof, case: updated });
    assert.equal(await disposition(), "missing", JSON.stringify(change));
  }
});

test("an in-root case retains its gap for unsafe or duplicate joins and conflicting sources", async (t) => {
  const { write, freeze, audit, disposition } = fixture(t);
  write("campaign.json", {
    ...campaign,
    evidence: [{ ...link, path: "../outside.json" }],
  });
  await assert.rejects(audit(), /malformed campaign.json/);
  write("campaign.json", { ...campaign, evidence: [link, link] });
  assert.equal(await disposition(), "missing");
  write("other.json", { ...proof, sourceRevision: "c".repeat(40) });
  write("campaign.json", {
    ...campaign,
    evidence: [link, { ...link, path: "other.json" }],
  });
  assert.equal(await disposition(), "missing");
  write("campaign.json", campaign);
  freeze([expected, expected]);
  assert.equal(await disposition(), "missing");
});

for (const explicitFirst of [false, true]) {
  test(`duplicate case joins leave both refs missing with ${explicitFirst ? "explicit" : "omitted"} kind first`, async (t) => {
    const { write, freeze, audit, disposition } = fixture(t);
    const second = { ...link, ref: "second", path: "second.json" };
    const explicit = { ...expected, ref: second.ref, kind: "case" };
    write(second.path, { ...proof, ...explicit });
    const rows = explicitFirst ? [explicit, expected] : [expected, explicit];
    const evidence = explicitFirst ? [second, link] : [link, second];

    freeze([rows[0]]);
    write("campaign.json", { ...campaign, evidence: [evidence[0]] });
    assert.equal(await disposition(), "verified");

    freeze(rows);
    write("campaign.json", { ...campaign, evidence });
    const row = (await audit())?.coverage[0];
    assert.deepEqual(
      row?.evidence.map(({ ref, disposition }) => [ref, disposition]),
      rows.map(({ ref }) => [ref, "missing"]),
    );
    assert.equal(row?.disposition, "missing");
  });
}

const testCheck = {
  criterion,
  ref: "recording-test",
  sourceRevision: revision,
  kind: "test",
  check: "records-failure.test.ts",
  outcome: "pass",
  classification: "regression",
};
const testLink = { criterion, ref: testCheck.ref, path: "test.json" };
const testProof = {
  ...testCheck,
  observation: { test: testCheck.check, exitCode: 0 },
};

const publication = {
  criterion,
  ref: expected.ref,
  sourceRevision: revision,
  kind: "case",
  check: expected.check,
  outcome: "fail",
  classification: "skill-failure",
  bankKind: "canonical",
  bankVersion: 7,
  inputDigest: identity.inputDigest,
  skill: "forge",
  scenario: "happy",
  caseId: "s1",
  turn: 2,
  assertionId: "F-1",
  configuration: "with_skill",
  lane: "claude",
  run: "run-1",
  attempt: "attempt-1",
  servedDigest: identity.servedDigest,
  prerequisite: "file-visible",
  scorecardDigest: identity.scorecardDigest,
};
const reviewed = { ...expected, publication };

test("one audit reads a shared live card once and checks each origin independently", async (t) => {
  const { root, write, freeze, audit } = fixture(t);
  const handle = await openRoot(root);
  const prototype = Object.getPrototypeOf(handle) as typeof handle;
  await handle.close();
  const opens = t.mock.method(prototype, "open");
  const other = {
    ...link,
    criterion: "#155/shared",
    ref: "other",
    path: "other.json",
  };
  const second = { ...expected, criterion: other.criterion, ref: other.ref };
  write(other.path, { ...proof, ...second });
  write("campaign.json", {
    ...campaign,
    criteria: [criterion, other.criterion],
    evidence: [link, other],
  });
  freeze([expected, second]);
  const statuses = async () =>
    (await audit())?.coverage.map((row) => row.disposition);
  assert.deepEqual(await statuses(), ["verified", "verified"]);
  assert.equal(
    opens.mock.calls.filter((call) => call.arguments[0] === identity.scorecard)
      .length,
    1,
  );
  freeze([
    expected,
    {
      ...second,
      origin: { ...origin, path: "absent.json", digest: hash(origin) },
    },
  ]);
  assert.deepEqual(await statuses(), ["verified", "missing"]);
  write(identity.scorecard, {});
  assert.deepEqual(await statuses(), ["missing", "missing"]);
});

test("blank invalid reasons remain judgeable for archived grades and campaign control counts", async (t) => {
  const { write, freeze, audit } = fixture(t);
  const reasons = ["", " \t\u00a0", "reason", false, null];
  write("control.scorecard.json", {
    ...card,
    configuration: "without_skill",
    assertions: reasons.map((invalid, i) => ({
      ...card.assertions[0],
      id: "C-" + i,
      passed: i === 0,
      invalid,
    })),
  });
  write("campaign.json", { ...campaign, runs: ["control.scorecard.json"] });
  for (const invalid of reasons) {
    const archived = {
      ...proof,
      grade: { id: identity.assertionId, passed: false, invalid },
    };
    write(link.path, archived);
    freeze([{ ...expected, expired: true, retainedDigest: hash(archived) }]);
    const result = await audit();
    assert.ok(result);
    assert.equal(
      result.coverage[0]?.disposition,
      typeof invalid === "string" && !invalid.trim() ? "verified" : "missing",
    );
    assert.match(
      result.text,
      /1 retained control, 1 passed, 1 failed, 3 invalid assertions/,
    );
  }
});

for (const explicitFirst of [false, true]) {
  test(`a case correction accepts equivalent kind spellings, explicit first: ${explicitFirst}`, async (t) => {
    const { write, freeze, manifest, middle, audit } = correctedCampaign(t);
    const oldKind = explicitFirst ? { kind: "case" } : {};
    const newKind = explicitFirst ? {} : { kind: "case" };
    const actual = { ...middle.evidence, ...newKind };
    write(middle.entry.path, actual);
    write("campaign.json", {
      ...manifest,
      criteria: [criterion],
      evidence: [link, middle.entry],
    });
    freeze([
      { ...reviewed, ...oldKind },
      { ...middle.row, ...newKind, retainedDigest: hash(actual) },
    ]);
    assert.equal((await audit())?.coverage[0]?.disposition, "verified");
    write(link.path, { ...proof, ...newKind });
    assert.equal((await audit())?.coverage[0]?.disposition, "verified");
  });
}

// This list is independent of both the campaign fixture and the report's catalog.
const closed = [
  "#156/invalid-reasons",
  "#156/valid-siblings",
  "#156/invalid-not-passed",
  "#156/invalid-not-failed",
  "#156/block-stamp",
  "#156/block-keep",
  "#156/chunk-siblings",
  "#156/exclude-grading-sections",
  "#156/exclude-category",
  "#156/served-input-audit",
  "#156/without-skill-audit",
  "#163/staging-cause",
  "#163/windows-forge-happy",
  "#163/identical-artifacts",
  "#163/conflicting-artifacts",
  "#164/served-quote",
  "#164/reject-nonmatch",
  "#164/uncheckable-policy",
  "#164/uncheckable-noninvalidating",
  "#164/report-rejected",
  "#164/report-uncheckable",
  "#168/stacked-valid",
  "#168/stacked-invalid",
  "#168/single-valid",
  "#168/single-invalid",
  "#168/stacked-ancestry",
  "#168/single-ancestry",
  "#168/chained-merge",
  "#168/unrelated-base",
  "#168/unreadable-base",
];
const disputes = [
  "#165/EX-R4",
  "#165/GT-H6b",
  "#165/DC-H6b",
  "#165/SP-E8b",
  "#165/RV-E16a",
  "#185/RV-E21",
  "#185/EX-A5b",
  "#185/DC-H2b",
  "#185/EX-E8a",
  "#185/EX-R9b",
  "#185/F14-R01b",
  "#185/GT-E11b",
  "#203/TR-A1d",
  "#203/HC-A4b",
];

function regressionRow(criterion: string) {
  const check = criterion.slice(1).replace("/", "-");
  const fields = {
    ...testCheck,
    criterion,
    ref: "test-" + check,
    check: "check-" + check,
  };
  return { fields, observation: { test: fields.check, exitCode: 0 } };
}

function decisionRow(criterion: string, value: string) {
  const [number, assertionId] = criterion.slice(1).split("/");
  const issue = Number(number);
  const commentId =
    issue === 165 ? 7796993642 : issue === 185 ? 7799219450 : 101;
  const approvalCommentId =
    issue === 165 ? 7851988083 : issue === 185 ? 7851988570 : 102;
  const bankPR = new Map([
    ["#185/EX-A5b", 200],
    ["#185/DC-H2b", 197],
    ["#185/GT-E11b", 198],
    ["#185/EX-E8a", 199],
    ["#185/EX-R9b", 199],
  ]);
  const pullRequest =
    value === "bank"
      ? issue === 165
        ? 181
        : (bankPR.get(criterion) ?? 201)
      : issue === 165
        ? 180
        : criterion === "#185/RV-E21"
          ? 186
          : issue === 185
            ? 187
            : 202;
  const check = assertionId + "-" + value;
  const fields = {
    ...testCheck,
    criterion,
    ref: "ref-" + check,
    kind: "decision",
    check,
    outcome: value,
    classification: "resolved",
  };
  const observation = {
    decision: check,
    value,
    issue,
    assertionId,
    commentId,
    reason: "PRIVATE rationale",
    support: {
      criterion,
      decision: value,
      sourceRevision: revision,
      ...(value === "no-change"
        ? { finding: "PRIVATE finding" }
        : { pullRequest }),
    },
    ...(value === "bank" && {
      approval: {
        issue,
        assertionId,
        decisionCommentId: commentId,
        commentId: approvalCommentId,
        role: "maintainer",
        approved: true,
        beforeMerge: issue !== 165,
      },
    }),
  };
  // Synthetic future resolutions are independent of the submitted observation.
  const resolution =
    issue === 203
      ? {
          criterion,
          role: "maintainer",
          value,
          commentId,
          pullRequest: value === "no-change" ? undefined : pullRequest,
          approvalCommentId: value === "bank" ? approvalCommentId : undefined,
        }
      : undefined;
  return { fields, observation, resolution };
}

interface IssueRow {
  fields: typeof testCheck & { supersedes?: string };
  observation: Record<string, unknown>;
  dependsOn?: string[];
  expectedOutcome?: string;
  unpinned?: boolean;
  unreviewed?: boolean;
  resolution?: Record<string, unknown>;
}

function issueFixture(t: TestContext) {
  const { root, write, freeze, audit } = fixture(t);
  function submit(
    rows: IssueRow[],
    criteria = [...new Set(rows.map((row) => row.fields.criterion))],
  ) {
    const evidence = rows.map(({ fields, observation }) => {
      const { criterion, ref } = fields;
      const path = ref + ".json";
      write(path, { ...fields, observation });
      return { criterion, ref, path };
    });
    const corrections: { original: string; replacement: string }[] = [];
    const inventory = rows.map(
      ({
        fields,
        observation,
        unpinned,
        unreviewed,
        resolution,
        dependsOn,
        expectedOutcome,
      }) => {
        const { supersedes, ...publication } = fields;
        if (supersedes)
          corrections.push({ original: supersedes, replacement: fields.ref });
        return {
          ...fields,
          outcome: expectedOutcome ?? fields.outcome,
          dependsOn,
          resolution,
          publication: unreviewed ? undefined : publication,
          retainedDigest: unpinned
            ? undefined
            : hash({ ...fields, observation }),
        };
      },
    );
    write("campaign.json", {
      ...campaign,
      criteria,
      evidence,
      corrections,
      runs: [],
      stamps: skills.map((skill) => ({ skill, "eval-status": "passing" })),
      merged: true,
    });
    freeze(inventory);
    return hash(inventory);
  }
  return { root, submit, audit, write };
}

function issueStatus(text: string, criterion: string, status: string) {
  assert.ok(
    text.split("\n").includes(`| ${criterion} | ${status} |`),
    criterion + " should be " + status,
  );
}

test("every closed regression and disputed ID stays itemized when both inventories omit it despite passing stamps", async (t) => {
  const { submit, audit } = issueFixture(t);
  submit([]);
  const result = await audit();
  assert.ok(result);
  assert.equal(result.code, 1);
  for (const id of [...closed, ...disputes])
    issueStatus(result.text, id, "missing");
  const ids = result.criteria.map((row) => row.criterion);
  assert.equal(ids.length, 135);
  assert.deepEqual(ids, [...new Set(ids)].sort());
  assert.deepEqual(
    [...new Set(ids.map((id) => id.split("/")[0]))],
    [
      "#155",
      "#156",
      "#157",
      "#158",
      "#159",
      "#163",
      "#164",
      "#165",
      "#168",
      "#173",
      "#185",
      "#193",
      "#203",
      "#206",
    ],
  );
  for (const id of [
    "#193/cycle-evidence",
    "#155/separate-change-attribution",
    "#157/blind-validation",
    "#157/declared-inputs",
    "#157/retire-extraction",
    "#157/repair-challenge",
    "#157/repair-diagnose",
    "#157/repair-deepen",
    "#158/DOCS-ADV4b",
    "#158/EX-H12b",
    "#158/RV-E12b",
    "#158/cost",
    "#158/wall-clock",
    "#158/session-isolation",
    "#158/turn-continuity",
    "#158/baseline-cutover",
    "#159/valid-yield",
    "#159/control-separation",
    "#159/repeat-agreement",
    "#159/time",
    "#159/tokens",
    "#159/deterministic-effects",
    "#173/disclosures",
    "#173/packed-cases",
    "#173/missing-turns",
    "#173/late-facts",
    "#173/exceptions",
    "#206/zealot",
    "#206/gate",
    "#206/execute",
    "#206/shell-access",
    "#206/repository-access",
    "#206/reply-facts",
    "#206/observed-actions",
  ])
    issueStatus(result.text, id, "missing");
  assert.ok(result.text.includes(`0/${ids.length} criteria verified`));
});

test("only the closed or disputed condition removed from a reviewed set loses its credit", async (t) => {
  const { submit, audit } = issueFixture(t);
  const rows = [
    ...closed.map(regressionRow),
    ...disputes.map((id) =>
      decisionRow(
        id,
        id === "#185/F14-R01b"
          ? "no-change"
          : ["#165/GT-H6b", "#185/RV-E21", "#203/HC-A4b"].includes(id)
            ? "skill"
            : "bank",
      ),
    ),
    decisionRow("#185/EX-E8a", "skill"),
    decisionRow("#185/EX-R9b", "skill"),
  ];
  const ids = [...closed, ...disputes];
  submit(rows);
  const all = await audit();
  assert.ok(all);
  for (const id of ids) issueStatus(all.text, id, "verified");
  assert.doesNotMatch(all.text, /PRIVATE|commentId|pullRequest/);
  assert.equal(all.text.match(/missing #193 cycle evidence/g)?.length, 26);
  assert.match(all.text, /missing #155 separate change attribution/);
  const dropped = [
    "#156/chunk-siblings",
    "#163/conflicting-artifacts",
    "#164/reject-nonmatch",
    "#168/stacked-invalid",
    "#165/DC-H6b",
    "#185/EX-R9b",
    "#203/TR-A1d",
  ];
  const remaining = ids.filter((id) => !dropped.includes(id));
  const kept = rows.filter((row) => remaining.includes(row.fields.criterion));
  for (const [inventory, manifest] of [
    [rows, remaining],
    [kept, ids],
    [kept, remaining],
  ] as const) {
    submit(inventory, manifest);
    const result = await audit();
    assert.ok(result);
    assert.equal(result.criteria.length, all.criteria.length);
    for (const id of dropped) issueStatus(result.text, id, "missing");
    for (const id of remaining) issueStatus(result.text, id, "verified");
    assert.ok(
      result.text.includes(
        `${remaining.length}/${all.criteria.length} criteria verified`,
      ),
    );
  }
});

test("a disputed decision needs scoped, independently retained reasons, approval and corresponding evidence", async (t) => {
  const { submit, audit, write } = issueFixture(t);
  const id = "#203/TR-A1d";
  const row = decisionRow(id, "bank");
  const { observation } = row;
  const invalid: IssueRow[] = [
    { ...row, unpinned: true },
    { ...row, fields: { ...row.fields, classification: "unresolved" } },
    regressionRow(id),
    decisionRow(id, "unresolved"),
    decisionRow(id, "merged"),
    ...[
      { reason: " " },
      { commentId: undefined },
      { assertionId: "HC-A4b" },
      { issue: 185 },
      { support: undefined },
      { support: { ...observation.support, criterion: "#203/HC-A4b" } },
      { support: { ...observation.support, decision: "skill" } },
      { support: { ...observation.support, sourceRevision: "b".repeat(40) } },
      { support: { ...observation.support, pullRequest: undefined } },
      { approval: undefined },
      ...[
        { issue: 185 },
        { assertionId: "HC-A4b" },
        { decisionCommentId: 99 },
        { role: "author" },
        { approved: false },
        { beforeMerge: false },
        { commentId: 999 },
        { commentId: undefined },
      ].map((change) => ({ approval: { ...observation.approval, ...change } })),
    ].map((change) => ({ ...row, observation: { ...observation, ...change } })),
  ];
  for (const bad of invalid) {
    submit([bad]);
    const result = await audit();
    assert.ok(result);
    assert.equal(
      result.coverage[0]?.disposition,
      "missing",
      JSON.stringify(bad),
    );
    issueStatus(result.text, id, "missing");
    assert.match(
      result.text,
      /0 verified checks, 0 genuine skill failures, 1 evidence gap/,
    );
    assert.doesNotMatch(result.text, /PRIVATE|\bresolved|ref-TR/);
  }
  submit([row]);
  write(row.fields.ref + ".json", {
    ...row.fields,
    observation: { ...observation, reason: "substitute" },
  });
  issueStatus((await audit())!.text, id, "missing");
  submit([{ ...row, unreviewed: true }]);
  const withheld = await audit();
  assert.equal(withheld?.coverage[0]?.disposition, "verified");
  issueStatus(withheld.text, id, "missing");
  assert.doesNotMatch(withheld.text, /PRIVATE|ref-TR/);
});

test("a merge decision cannot prove a regression and individual checks cannot prove a cycle or attribution", async (t) => {
  const { submit, audit } = issueFixture(t);
  const rows = [
    decisionRow("#163/windows-forge-happy", "merged"),
    regressionRow("#193/cycle-evidence"),
    regressionRow("#155/separate-change-attribution"),
  ];
  submit(rows);
  const result = await audit();
  assert.ok(result);
  for (const { fields } of rows)
    issueStatus(result.text, fields.criterion, "missing");
  assert.match(
    result.text,
    /0 verified checks, 0 genuine skill failures, 3 evidence gaps/,
  );
});

test("a contradicted cycle criterion stays contradicted, and an unreviewed one stays private", async (t) => {
  const { submit, audit } = issueFixture(t);
  const id = "#193/cycle-evidence";
  const contrary = { ...regressionRow(id), expectedOutcome: "fail" };
  submit([contrary]);
  const result = await audit();
  assert.ok(result);
  assert.equal(result.coverage[0]?.disposition, "contradicted");
  issueStatus(result.text, id, "contradicted");
  assert.deepEqual(
    result.criteria.filter(({ disposition }) => disposition !== "missing"),
    [{ criterion: id, disposition: "contradicted" }],
  );
  assert.match(result.text, /^0\/135 criteria verified$/m);
  assert.equal(result.code, 1);
  submit([{ ...contrary, unreviewed: true }]);
  const hidden = await audit();
  assert.equal(hidden?.coverage[0]?.disposition, "contradicted");
  issueStatus(hidden.text, id, "missing");
  assert.doesNotMatch(hidden.text, /contradicted/);
});

test("recorded decisions reject substituted outcomes even when the entire submitted record agrees", async (t) => {
  const { submit, audit } = issueFixture(t);
  for (const [id, value] of [
    ["#165/EX-R4", "skill"],
    ["#165/GT-H6b", "bank"],
    ["#165/DC-H6b", "no-change"],
    ["#165/SP-E8b", "skill"],
    ["#165/RV-E16a", "skill"],
    ["#185/RV-E21", "no-change"],
    ["#185/EX-A5b", "skill"],
    ["#185/DC-H2b", "skill"],
    ["#185/F14-R01b", "bank"],
    ["#185/GT-E11b", "skill"],
  ] as const) {
    submit([decisionRow(id, value)]);
    issueStatus((await audit())!.text, id, "missing");
  }
});

test("recorded sources bind the exact decision, approval and change", async (t) => {
  const { submit, audit } = issueFixture(t);
  for (const [id, value] of [
    ["#165/EX-R4", "bank"],
    ["#165/GT-H6b", "skill"],
    ["#185/RV-E21", "skill"],
    ["#185/DC-H2b", "bank"],
    ["#185/EX-A5b", "bank"],
    ["#185/GT-E11b", "bank"],
  ] as const) {
    const row = decisionRow(id, value);
    const { observation } = row;
    for (const change of [
      { support: { ...observation.support, pullRequest: 777 } },
      {
        commentId: 901,
        approval: observation.approval && {
          ...observation.approval,
          decisionCommentId: 901,
        },
      },
      ...(value === "bank"
        ? [{ approval: { ...observation.approval, commentId: 902 } }]
        : []),
    ]) {
      submit([{ ...row, observation: { ...observation, ...change } }]);
      issueStatus((await audit())!.text, id, "missing");
    }
  }
});

test("both execute decisions require distinct bank and skill PRs matching the approved changes", async (t) => {
  const { submit, audit } = issueFixture(t);
  for (const id of ["#185/EX-E8a", "#185/EX-R9b"]) {
    function change(value: string, pullRequest: number) {
      const row = decisionRow(id, value);
      return {
        ...row,
        observation: {
          ...row.observation,
          support: { ...row.observation.support, pullRequest },
        },
      };
    }
    for (const [bank, skill] of [
      [187, 187],
      [199, 199],
      [199, 188],
      [200, 187],
      [187, 199],
      [199, 187],
    ] as const) {
      submit([change("bank", bank), change("skill", skill)]);
      issueStatus(
        (await audit())!.text,
        id,
        bank === 199 && skill === 187 ? "verified" : "missing",
      );
    }
  }
});

function resolvedBank(
  criterion: string,
  commentId: number,
  approvalCommentId: number,
  pullRequest: number,
  prior?: IssueRow,
) {
  const bank = decisionRow(criterion, "bank");
  const fields = {
    ...bank.fields,
    ...(prior && {
      ref: prior.fields.ref + "-next",
      supersedes: prior.fields.ref,
    }),
  };
  const observation = {
    ...bank.observation,
    commentId,
    support: { ...bank.observation.support, pullRequest },
    approval: {
      ...bank.observation.approval,
      commentId: approvalCommentId,
      decisionCommentId: commentId,
    },
  };
  const resolution = {
    criterion,
    role: "maintainer",
    value: "bank",
    commentId,
    pullRequest,
    approvalCommentId,
    supersedesCommentId: prior?.observation.commentId,
  };
  return { fields, observation, resolution };
}

test("a later execute bank decision still needs fresh approval and a separate PR", async (t) => {
  const { submit, audit } = issueFixture(t);
  const criterion = "#185/EX-R9b";
  const bank = decisionRow(criterion, "bank");
  const skill = decisionRow(criterion, "skill");
  const commentId = 8000000001;
  for (const [pullRequest, approvalCommentId, status] of [
    [187, 8000000002, "missing"],
    [777, 7799219450, "missing"],
    [777, 7851988570, "missing"],
    [777, 7851988083, "missing"],
    [777, commentId, "missing"],
    [777, 8000000002, "verified"],
  ] as const) {
    const { fields, observation, resolution } = resolvedBank(
      criterion,
      commentId,
      approvalCommentId,
      pullRequest,
      bank,
    );
    submit([skill, bank, { fields, observation, resolution }]);
    issueStatus((await audit())!.text, criterion, status);
    if (status !== "verified") continue;
    for (const change of [
      { decisionCommentId: bank.observation.commentId },
      { commentId: 8000000003 },
      { beforeMerge: false },
      { approved: false },
    ]) {
      const approval = { ...observation.approval, ...change };
      submit([
        skill,
        bank,
        { fields, observation: { ...observation, approval }, resolution },
      ]);
      issueStatus((await audit())!.text, criterion, "missing");
    }
  }
});

test("an execute bank supersession can retire a change but cannot erase the skill obligation", async (t) => {
  const { submit, audit } = issueFixture(t);
  for (const id of ["#185/EX-E8a", "#185/EX-R9b"]) {
    const bank = decisionRow(id, "bank");
    const skill = decisionRow(id, "skill");
    const unchanged = decisionRow(id, "no-change");
    const commentId = 8000000001;
    const replacement = {
      fields: {
        ...unchanged.fields,
        check: bank.fields.check,
        supersedes: bank.fields.ref,
      },
      observation: {
        ...unchanged.observation,
        decision: bank.fields.check,
        commentId,
      },
      resolution: {
        criterion: id,
        role: "maintainer",
        commentId,
        value: "no-change",
        supersedesCommentId: bank.observation.commentId,
      },
    };
    for (const rows of [
      [bank, replacement, skill],
      [skill, replacement, bank],
    ]) {
      submit(rows);
      issueStatus((await audit())!.text, id, "verified");
    }
    for (const rows of [
      [bank, replacement],
      [skill],
      [skill, unchanged],
      [
        bank,
        replacement,
        {
          ...bank,
          fields: { ...bank.fields, ref: "duplicate", check: "other-check" },
          observation: { ...bank.observation, decision: "other-check" },
        },
      ],
    ]) {
      submit(rows);
      issueStatus((await audit())!.text, id, "missing");
    }
  }
});

test("one PR cannot implement bank and skill decisions across criteria in either order", async (t) => {
  const { submit, audit } = issueFixture(t);
  const id = "#185/EX-R9b";
  const other = "#185/RV-E21";
  const separate = "#185/separate-pull-requests";
  const bank = decisionRow(id, "bank");
  const rows = [
    bank,
    decisionRow(id, "skill"),
    decisionRow(other, "skill"),
    resolvedBank(id, 8000000001, 8000000002, 186, bank),
    regressionRow(separate),
  ];
  for (const inventory of [rows, rows.toReversed()]) {
    submit(inventory);
    const result = await audit();
    assert.ok(result);
    assert.deepEqual(
      result.coverage.map((row) => row.disposition),
      ["missing", "missing", "missing"],
    );
    for (const criterion of [id, other, separate])
      issueStatus(result.text, criterion, "missing");
  }
});

test("known PR roles survive omitted rows and allow same-role sharing across issues", async (t) => {
  const { submit, audit } = issueFixture(t);
  const id = "#203/TR-A1d";
  const other = "#203/HC-A4b";
  const separate = "#203/separate-pull-requests";
  const sibling = decisionRow(other, "skill");
  const unrelated = "#185/DC-H2b";
  for (const [bankPR, skillPR, status] of [
    [180, 181, "missing"],
    [187, 199, "missing"],
    [777, 777, "missing"],
    [181, 180, "verified"],
    [197, 187, "verified"],
  ] as const) {
    submit([
      resolvedBank(id, 101, 102, bankPR),
      {
        ...sibling,
        resolution: { ...sibling.resolution, pullRequest: skillPR },
        observation: {
          ...sibling.observation,
          support: { ...sibling.observation.support, pullRequest: skillPR },
        },
      },
      regressionRow(separate),
      decisionRow(unrelated, "bank"),
    ]);
    const result = await audit();
    assert.ok(result);
    for (const criterion of [id, other, separate])
      issueStatus(result.text, criterion, status);
    issueStatus(result.text, unrelated, "verified");
  }
});

test("historical PR conflicts block affected issues and dependents before publication", async (t) => {
  const { submit, audit } = issueFixture(t);
  const bank = "#185/EX-A5b";
  const skill = "#203/TR-A1d";
  const original = decisionRow(bank, "bank");
  const current = decisionRow(skill, "skill");
  const bankSeparation = regressionRow("#185/separate-pull-requests");
  const skillSeparation = regressionRow("#203/separate-pull-requests");
  const dependent = {
    ...regressionRow("#185/preserved-assertions"),
    dependsOn: [bankSeparation.fields.ref],
  };
  const unrelated = regressionRow("#165/separate-pull-requests");
  for (const [pr, status] of [
    [202, "missing"],
    [201, "verified"],
  ] as const) {
    const earlier = resolvedBank(bank, 8000000001, 8000000002, pr, original);
    const latest = resolvedBank(bank, 8000000003, 8000000004, 777, earlier);
    const rows = [
      original,
      earlier,
      latest,
      current,
      bankSeparation,
      skillSeparation,
      dependent,
      unrelated,
    ];
    for (const inventory of [rows, rows.toReversed()]) {
      submit(inventory);
      const result = await audit();
      assert.ok(result);
      for (const row of rows) {
        issueStatus(
          result.text,
          row.fields.criterion,
          row === unrelated ? "verified" : status,
        );
      }
    }
    if (status === "verified") continue;
    submit([
      original,
      { ...earlier, expectedOutcome: "skill" },
      latest,
      { ...current, expectedOutcome: "bank" },
    ]);
    const result = await audit();
    assert.ok(result);
    assert.deepEqual(
      result.coverage.map((row) => row.disposition),
      ["contradicted", "contradicted"],
    );
    for (const id of [bank, skill]) issueStatus(result.text, id, "missing");
    assert.doesNotMatch(
      result.text,
      /contradicted|PRIVATE|800000000[1-4]|pullRequest|ref-TR|ref-EX/,
    );
  }
});

test("future comments belong to one issue across roles and inventory orders", async (t) => {
  const { submit, audit } = issueFixture(t);
  const id = "#185/EX-R9b";
  const other = "#203/TR-A1d";
  const sibling = "#203/HC-A4b";
  const bank = decisionRow(id, "bank");
  const skill = decisionRow(id, "skill");
  const replacement = resolvedBank(id, 8000000001, 8000000002, 777, bank);
  const unrelated = resolvedBank(sibling, 101, 102, 201);
  for (const [decision, approval, status] of [
    [101, 8000000002, "missing"],
    [8000000001, 102, "missing"],
    [101, 8000000001, "missing"],
    [8000000002, 102, "missing"],
    [101, 102, "verified"],
  ] as const) {
    const rows = [
      skill,
      bank,
      replacement,
      resolvedBank(other, decision, approval, 201),
      unrelated,
    ];
    for (const inventory of [rows, rows.toReversed()]) {
      submit(inventory);
      const result = await audit();
      assert.ok(result);
      for (const criterion of [id, other, sibling]) {
        const expected = criterion === sibling ? "verified" : status;
        assert.equal(
          result.coverage.find((row) => row.criterion === criterion)
            ?.disposition,
          expected,
          criterion,
        );
        issueStatus(result.text, criterion, expected);
      }
      assert.doesNotMatch(
        result.text,
        /800000000[12]|PRIVATE|commentId|maintainer/,
      );
    }
  }
});

test("comment ownership comes from the frozen inventory even when a submitted proof differs", async (t) => {
  const { submit, audit, write } = issueFixture(t);
  const id = "#185/EX-A5b";
  const other = "#203/TR-A1d";
  const original = decisionRow(id, "bank");
  const replacement = resolvedBank(id, 8000000001, 8000000002, 777, original);
  const independent = decisionRow(other, "bank");
  const transferred = resolvedBank(other, 101, 8000000002, 201);
  for (const [frozen, submitted, status] of [
    [transferred, independent, "missing"],
    [independent, transferred, "verified"],
  ] as const) {
    submit([original, replacement, frozen]);
    write(frozen.fields.ref + ".json", {
      ...submitted.fields,
      observation: submitted.observation,
    });
    const result = await audit();
    issueStatus(result!.text, id, status);
    issueStatus(result!.text, other, "missing");
  }
});

test("superseded comments still bind their issue and conflicts preserve private contradictions", async (t) => {
  const { submit, audit } = issueFixture(t);
  const id = "#185/EX-A5b";
  const other = "#203/TR-A1d";
  const original = decisionRow(id, "bank");
  const earlier = resolvedBank(id, 8000000001, 8000000002, 777, original);
  const latest = resolvedBank(id, 8000000003, 8000000004, 778, earlier);
  const transferred = resolvedBank(other, 8000000002, 8000000005, 201);
  for (const contradict of [false, true]) {
    const prior = contradict
      ? { ...earlier, fields: { ...earlier.fields, outcome: "skill" } }
      : earlier;
    const history = [original, prior, latest];
    submit(history);
    issueStatus((await audit())!.text, id, "verified");
    for (const inventory of [
      [...history, transferred],
      [transferred, ...history.toReversed()],
    ]) {
      submit(inventory);
      const result = await audit();
      assert.ok(result);
      assert.equal(
        result.coverage.find((row) => row.criterion === id)?.disposition,
        contradict ? "contradicted" : "missing",
      );
      issueStatus(result.text, id, "missing");
      issueStatus(result.text, other, "missing");
      assert.doesNotMatch(
        result.text,
        /800000000[1-5]|PRIVATE|contradicted|commentId|maintainer/,
      );
    }
  }
});

test("a future bank decision cannot approve itself or transfer another issue's authority", async (t) => {
  const { submit, audit } = issueFixture(t);
  const id = "#203/TR-A1d";
  for (const [commentId, approvalCommentId] of [
    [101, 101],
    [101, 7799219450],
    [101, 7851988083],
    [7796993642, 8000000002],
    [7851988570, 8000000002],
  ] as const) {
    submit([resolvedBank(id, commentId, approvalCommentId, 201)]);
    issueStatus((await audit())!.text, id, "missing");
  }
});

test("bank corrections reserve every earlier decision and approval across rechecks", async (t) => {
  const { submit, audit } = issueFixture(t);
  const criterion = "#203/HC-A4b";
  const original = decisionRow(criterion, "bank");
  const first = resolvedBank(criterion, 103, 110, 403, original);
  const second = resolvedBank(criterion, 105, 106, 405, first);
  const recheck = {
    ...second,
    fields: { ...second.fields, ref: "recheck", supersedes: second.fields.ref },
  };
  const history = [recheck, second, first, original];
  submit(history);
  issueStatus((await audit())!.text, criterion, "verified");
  for (const [decision, approval, status] of [
    [111, 101, "missing"],
    [111, 102, "missing"],
    [111, 103, "missing"],
    [111, 110, "missing"],
    [111, 105, "missing"],
    [111, 106, "missing"],
    [110, 112, "missing"],
    [106, 112, "missing"],
    [111, 112, "verified"],
  ] as const) {
    const replacement = resolvedBank(
      criterion,
      decision,
      approval,
      300 + decision,
      recheck,
    );
    submit([replacement, ...history]);
    issueStatus((await audit())!.text, criterion, status);
  }
  const stale = resolvedBank(criterion, 111, 102, 411, second);
  const fresh = resolvedBank(criterion, 113, 114, 413, stale);
  submit([fresh, stale, second, first, original]);
  issueStatus((await audit())!.text, criterion, "missing");
});

test("unresolved issue 203 needs a scoped maintainer resolution in the frozen inventory", async (t) => {
  const { submit, audit } = issueFixture(t);
  for (const id of ["#203/HC-A4b", "#203/TR-A1d"]) {
    for (const value of ["bank", "skill", "no-change"]) {
      const row = decisionRow(id, value);
      const { resolution } = row;
      for (const invalid of [
        undefined,
        { ...resolution, role: "author" },
        { ...resolution, criterion: "#165/EX-R4" },
        { ...resolution, commentId: 987 },
        { ...resolution, value: "unresolved" },
      ]) {
        submit([
          {
            ...row,
            resolution: invalid,
            observation: { ...row.observation, resolution },
          },
        ]);
        issueStatus((await audit())!.text, id, "missing");
      }
      submit([row]);
      const result = await audit();
      issueStatus(result!.text, id, "verified");
      assert.doesNotMatch(result!.text, /maintainer|PRIVATE|commentId/);
    }
  }
});

test("only an explicit maintainer supersession can replace a known decision", async (t) => {
  const { freeze, write, audit } = fixture(t);
  const criterion = "#165/EX-R4";
  const old = decisionRow(criterion, "bank");
  const oldProof = { ...old.fields, observation: old.observation };
  const original = {
    ...old.fields,
    retainedDigest: hash(oldProof),
    publication: old.fields,
  };
  write("old.json", oldProof);
  const changed = decisionRow(criterion, "skill");
  const publication = { ...changed.fields, check: old.fields.check };
  const fields = { ...publication, supersedes: old.fields.ref };
  const observation = {
    ...changed.observation,
    decision: fields.check,
    commentId: 8000000000,
    support: { ...changed.observation.support, pullRequest: 777 },
  };
  const proof = { ...fields, observation };
  write("new.json", proof);
  const resolution = {
    criterion,
    role: "maintainer",
    value: "skill",
    commentId: observation.commentId,
    pullRequest: 777,
    supersedesCommentId: 7796993642,
  };
  const evidence = [
    { criterion, ref: original.ref, path: "old.json" },
    { criterion, ref: fields.ref, path: "new.json" },
  ];
  const manifest = {
    ...campaign,
    criteria: [criterion],
    runs: [],
    evidence,
    corrections: [{ original: original.ref, replacement: fields.ref }],
  };
  write("campaign.json", manifest);
  const replacement = { ...fields, retainedDigest: hash(proof), publication };
  for (const candidate of [
    undefined,
    { ...resolution, role: "author" },
    { ...resolution, supersedesCommentId: 42 },
    resolution,
  ]) {
    freeze([original, { ...replacement, resolution: candidate }]);
    issueStatus(
      (await audit())!.text,
      criterion,
      candidate === resolution ? "verified" : "missing",
    );
  }
  write("campaign.json", { ...manifest, corrections: [] });
  issueStatus((await audit())!.text, criterion, "missing");
});

test("catalog decisions require a resolved choice, never a merge, a stamp or an unrelated check", async (t) => {
  const { submit, audit } = issueFixture(t);
  for (const id of ["#159/fixture-decision", "#159/check-decision"]) {
    function choice(value: string, classification = "resolved") {
      const fields = {
        ...regressionRow(id).fields,
        kind: "decision",
        outcome: value,
        classification,
      };
      return {
        fields,
        observation: {
          decision: fields.check,
          value,
          reason: "PRIVATE pilot finding",
        },
      };
    }
    for (const row of [
      choice("unresolved"),
      choice("merged"),
      choice("passing"),
      choice("adopt", "unresolved"),
      regressionRow(id),
    ]) {
      submit([row]);
      const result = await audit();
      issueStatus(result!.text, id, "missing");
      assert.equal(result!.coverage[0]?.disposition, "missing");
    }
    submit([choice("adopt")]);
    issueStatus((await audit())!.text, id, "verified");
  }
});

test("a disputed correction must itself prove the decision before it clears a contradiction", async (t) => {
  const { freeze, write, audit } = fixture(t);
  const id = "#203/HC-A4b";
  const { fields, observation, resolution } = decisionRow(id, "skill");
  const prior = { ...fields, outcome: "bank" };
  const oldProof = { ...fields, observation };
  const original = {
    ...prior,
    resolution,
    publication: fields,
    retainedDigest: hash(oldProof),
  };
  const entry = { criterion: id, ref: fields.ref, path: "old.json" };
  write(entry.path, oldProof);
  const manifest = { ...campaign, criteria: [id], runs: [], evidence: [entry] };
  freeze([original]);
  write("campaign.json", manifest);
  issueStatus((await audit())!.text, id, "contradicted");
  const revised = { ...fields, ref: "replacement" };
  const correction = { original: fields.ref, replacement: revised.ref };
  write("campaign.json", {
    ...manifest,
    corrections: [correction],
    evidence: [entry, { ...entry, ref: revised.ref, path: "replacement.json" }],
  });
  for (const reason of ["", "PRIVATE updated reason"]) {
    const replacement = { ...revised, supersedes: fields.ref };
    const actual = { ...replacement, observation: { ...observation, reason } };
    write("replacement.json", actual);
    freeze([
      original,
      {
        ...replacement,
        resolution,
        publication: revised,
        retainedDigest: hash(actual),
      },
    ]);
    const result = await audit();
    assert.ok(result);
    assert.equal(
      result.coverage[0]?.disposition,
      reason ? "verified" : "contradicted",
    );
    issueStatus(result.text, id, reason ? "verified" : "missing");
    assert.doesNotMatch(result.text, /PRIVATE|ref-HC/);
  }
});

test("each execute dispute needs both recorded changes and approval of the bank change", async (t) => {
  const { submit, audit } = issueFixture(t);
  for (const id of ["#185/EX-E8a", "#185/EX-R9b"]) {
    const bank = decisionRow(id, "bank");
    const skill = decisionRow(id, "skill");
    for (const set of [
      [bank],
      [skill],
      [
        skill,
        { ...bank, observation: { ...bank.observation, approval: undefined } },
      ],
    ]) {
      submit(set);
      issueStatus((await audit())!.text, id, "missing");
    }
  }
  const noChange = decisionRow("#185/F14-R01b", "no-change");
  submit([
    {
      ...noChange,
      observation: {
        ...noChange.observation,
        support: { ...noChange.observation.support, finding: "" },
      },
    },
  ]);
  issueStatus((await audit())!.text, noChange.fields.criterion, "missing");
});

test("audit --results itemizes required criteria with process pins and withholds untrusted decisions", (t) => {
  const { root, submit } = issueFixture(t);
  const id = "#203/HC-A4b";
  const digest = submit([
    decisionRow(id, "bank"),
    regressionRow("#163/identical-artifacts"),
  ]);
  for (const pin of [digest, ""]) {
    const cli = fileURLToPath(new URL("../cli/main.ts", import.meta.url));
    const result = spawnSync(
      process.execPath,
      [cli, "audit", "--results", root],
      {
        encoding: "utf8",
        windowsHide: true,
        env: {
          ...process.env,
          AGENTICS_EVAL_TARGET_REVISION: revision,
          AGENTICS_EVAL_INVENTORY_SHA256: pin,
        },
      },
    );
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stderr, "");
    issueStatus(result.stdout, id, pin ? "verified" : "missing");
    issueStatus(
      result.stdout,
      "#163/identical-artifacts",
      pin ? "verified" : "missing",
    );
    issueStatus(result.stdout, "#163/conflicting-artifacts", "missing");
    issueStatus(result.stdout, "#203/TR-A1d", "missing");
    assert.doesNotMatch(result.stdout, /PRIVATE|commentId|pullRequest/);
  }
});

function correctionFixture(t: TestContext) {
  const fixtureData = fixture(t);
  const { write, freeze } = fixtureData;
  function conclusion(ref: string, dependsOn: string[]) {
    const fields = { ...testCheck, criterion: "#193/" + ref, ref, check: ref };
    const row = { ...fields, publication: fields, dependsOn };
    const evidence = { ...fields, observation: { test: ref, exitCode: 0 } };
    const entry = { criterion: fields.criterion, ref, path: ref + ".json" };
    write(entry.path, evidence);
    return { row, evidence, entry };
  }
  const direct = conclusion("direct", [expected.ref]);
  const indirect = conclusion("indirect", [direct.row.ref]);
  const unrelated = conclusion("unrelated", []);
  const rows = [reviewed, direct.row, indirect.row, unrelated.row];
  const correction = { original: expected.ref, replacement: "private-next" };
  const manifest = {
    ...campaign,
    criteria: rows.map((row) => row.criterion),
    corrections: [correction],
    evidence: [link, direct.entry, indirect.entry, unrelated.entry],
  };
  freeze(rows);
  write("campaign.json", manifest);
  return {
    ...fixtureData,
    rows,
    manifest,
    direct,
    indirect,
    unrelated,
    correction,
  };
}

test("an unresolved correction suspends the grade and all dependent conclusions only", async (t) => {
  const { root, audit } = correctionFixture(t);
  const result = await audit();
  assert.ok(result);
  assert.deepEqual(
    result.coverage.map((row) => row.disposition),
    ["missing", "missing", "missing", "verified"],
  );
  assert.deepEqual(
    result.coverage.map((row) => row.evidence[0]?.disposition),
    ["missing", "missing", "missing", "verified"],
  );
  assert.match(
    result.text,
    /1 verified check, 0 genuine skill failures, 3 evidence gaps/,
  );
  assert.match(result.text, /#193\/unrelated .* verified /);
  assert.doesNotMatch(
    result.text,
    /private-next|F-1|skill-failure|first|proof.json/,
  );
  assert.equal(
    readFileSync(join(root, link.path), "utf8"),
    JSON.stringify(proof),
  );
  assert.deepEqual(result.coverage[0]?.evidence, [
    {
      ref: expected.ref,
      sourceRevision: revision,
      check: expected.check,
      disposition: "missing",
    },
  ]);
});

test("correction and dependency graphs reject ambiguous identities, missing originals and cycles safely", async (t) => {
  const { write, freeze, audit, rows, manifest, direct, indirect, correction } =
    correctionFixture(t);
  const { original, replacement } = correction;
  const cases = [
    {
      corrections: [{ original, replacement: original }],
      inventory: [reviewed],
    },
    {
      corrections: [
        correction,
        { original: replacement, replacement: original },
      ],
    },
    { corrections: [{ original: "private-missing", replacement }] },
    { corrections: [correction, correction] },
    { corrections: [correction, { original, replacement: "fork" }] },
    { corrections: [correction, { original: direct.row.ref, replacement }] },
    { corrections: [{ original, replacement: direct.row.ref }] },
    { inventory: [reviewed, { ...reviewed, ref: replacement }] },
    {
      inventory: [
        reviewed,
        {
          ...reviewed,
          ref: replacement,
          supersedes: original,
          criterion: "#193/other",
        },
      ],
    },
    {
      inventory: [
        reviewed,
        { ...reviewed, ref: replacement, supersedes: original, check: "other" },
      ],
    },
    { evidence: [...manifest.evidence, link] },
    { inventory: [...rows, { ...reviewed, criterion: "#193/other" }] },
    {
      inventory: [
        reviewed,
        { ...direct.row, dependsOn: [indirect.row.ref] },
        indirect.row,
      ],
    },
    {
      inventory: [reviewed, { ...direct.row, dependsOn: "private-malformed" }],
    },
    {
      inventory: [reviewed, { ...direct.row, dependsOn: [original, original] }],
    },
    { inventory: [] },
  ];
  for (const { inventory, ...change } of cases) {
    freeze(inventory ?? rows);
    write("campaign.json", { ...manifest, ...change });
    await assert.rejects(
      audit(),
      (error: unknown) =>
        error instanceof CampaignInputError &&
        error.message === "malformed campaign.json",
      JSON.stringify({ inventory, ...change }),
    );
  }
});

function correctedCampaign(t: TestContext) {
  const setup = correctionFixture(t);
  const { write, freeze, manifest, direct, indirect, unrelated, correction } =
    setup;
  const last = { original: correction.replacement, replacement: "current" };
  function replace({ original, replacement }: typeof correction) {
    const entry = { ...link, ref: replacement, path: replacement + ".json" };
    const evidence = { ...proof, ref: replacement, supersedes: original };
    write(entry.path, evidence);
    const row = {
      ...reviewed,
      ref: replacement,
      supersedes: original,
      retainedDigest: hash(evidence),
      publication: { ...publication, ref: replacement },
    };
    return { entry, evidence, row };
  }
  const middle = replace(correction);
  const current = replace(last);
  const marker = {
    ...manifest,
    corrections: [correction, last],
    evidence: [...manifest.evidence, middle.entry, current.entry],
  };
  write("campaign.json", marker);
  function recheck(check: typeof direct, rechecks: string[]) {
    const evidence = { ...check.evidence, rechecks };
    write(check.entry.path, evidence);
    return { ...check.row, retainedDigest: hash(evidence) };
  }
  const inventory = [reviewed, middle.row, current.row, unrelated.row];
  freeze([...inventory, direct.row, indirect.row]);
  return { ...setup, middle, current, marker, inventory, recheck };
}

test("rechecks must name the current replacement throughout a chain, in either input order", async (t) => {
  const {
    write,
    freeze,
    audit,
    marker,
    inventory,
    recheck,
    direct,
    indirect,
    middle,
    current,
  } = correctedCampaign(t);
  for (const [directRefs, indirectRefs, statuses, count] of [
    [[], [], ["missing", "missing"], 2],
    [[middle.row.ref], [current.row.ref], ["missing", "missing"], 2],
    [
      [current.row.ref, current.row.ref],
      [current.row.ref],
      ["missing", "missing"],
      2,
    ],
    [
      [current.row.ref],
      [current.row.ref, middle.row.ref],
      ["verified", "missing"],
      3,
    ],
    [[current.row.ref], [middle.row.ref], ["verified", "missing"], 3],
    [[current.row.ref], [current.row.ref], ["verified", "verified"], 4],
  ] as const) {
    const rows = [
      ...inventory,
      recheck(direct, [...directRefs]),
      recheck(indirect, [...indirectRefs]),
    ];
    let markdown;
    for (const reverse of [false, true]) {
      freeze(reverse ? [...rows].reverse() : rows);
      write(
        "campaign.json",
        reverse
          ? {
              ...marker,
              corrections: [...marker.corrections].reverse(),
              evidence: [...marker.evidence].reverse(),
            }
          : marker,
      );
      const result = await audit();
      assert.ok(result);
      const byRef = new Map(
        result.coverage.flatMap((row) =>
          row.evidence.map((check) => [check.ref, check.disposition] as const),
        ),
      );
      assert.deepEqual(
        byRef,
        new Map([
          ["current", "verified"],
          ["unrelated", "verified"],
          ["direct", statuses[0]],
          ["indirect", statuses[1]],
        ]),
      );
      assert.ok(
        result.text.includes(
          count +
            " verified checks, 1 genuine skill failure, " +
            (4 - count) +
            " evidence gap",
        ),
      );
      assert.doesNotMatch(
        result.text,
        /private-next|first|supersedes|rechecks/,
      );
      markdown ??= result.text;
      assert.equal(result.text, markdown);
    }
  }
});

test("a replacement and its rechecks need independent pins, retained links and real observations", async (t) => {
  const {
    write,
    freeze,
    audit,
    marker,
    unrelated,
    recheck,
    direct,
    indirect,
    current,
    middle,
  } = correctedCampaign(t);
  const directCheck = recheck(direct, [current.row.ref]);
  const indirectCheck = recheck(indirect, [current.row.ref]);
  const base = [reviewed, middle.row, unrelated.row, indirectCheck];
  const unlinked = { ...current.evidence, supersedes: undefined };
  const unobserved = {
    ...direct.evidence,
    rechecks: [current.row.ref],
    observation: undefined,
  };
  for (const mutation of [
    { marker: { ...marker, corrections: [] } },
    {
      marker: {
        ...marker,
        evidence: marker.evidence.filter((entry) => entry.ref !== expected.ref),
      },
    },
    { current: { ...current.row, retainedDigest: undefined } },
    {
      current: { ...current.row, retainedDigest: hash(unlinked) },
      proof: unlinked,
    },
    { current: { ...current.row, origin: undefined } },
    { direct: { ...directCheck, retainedDigest: undefined } },
    {
      direct: { ...directCheck, retainedDigest: hash(unobserved) },
      evidence: unobserved,
    },
    { evidence: direct.evidence },
  ]) {
    write("campaign.json", mutation.marker ?? marker);
    write(current.entry.path, mutation.proof ?? current.evidence);
    write(
      direct.entry.path,
      mutation.evidence ?? { ...direct.evidence, rechecks: [current.row.ref] },
    );
    freeze([
      ...base,
      mutation.current ?? current.row,
      mutation.direct ?? directCheck,
    ]);
    const result = await audit();
    assert.ok(result);
    const replacementVerified = mutation.direct || mutation.evidence;
    assert.deepEqual(
      result.coverage
        .filter((row) => row.disposition === "verified")
        .map((row) => row.criterion)
        .sort(),
      replacementVerified
        ? ["#193/unrelated", criterion].sort()
        : ["#193/unrelated"],
    );
    assert.ok(
      result.text.includes(
        replacementVerified
          ? "1 genuine skill failure"
          : "0 genuine skill failures",
      ),
    );
    assert.doesNotMatch(result.text, /private-next|first|supersedes|rechecks/);
  }
});

test("a replacement requires complete historical observations, verdicts and archive pins", async (t) => {
  const {
    write,
    freeze,
    audit,
    middle,
    current,
    unrelated,
    recheck,
    direct,
    indirect,
  } = correctedCampaign(t);
  const dependents = [
    recheck(direct, ["current"]),
    recheck(indirect, ["current"]),
  ];
  const archive = {
    ...proof,
    grade: { id: identity.assertionId, passed: false },
  };
  const expired = { ...reviewed, expired: true };
  const conflicting = {
    ...archive,
    outcome: "pass",
    grade: { ...archive.grade, passed: true },
  };
  const truncated = { ...middle.evidence, receipt: undefined };
  for (const [name, original, retained, previous, previousProof] of [
    ["receipt", reviewed, { ...proof, receipt: undefined }],
    ["prerequisite", reviewed, { ...proof, prerequisite: undefined }],
    ["outcome", reviewed, { ...proof, outcome: undefined }],
    ["classification", reviewed, { ...proof, classification: undefined }],
    ["origin", { ...reviewed, origin: undefined }, proof],
    ["archive pin", expired, archive],
    ["archive mismatch", { ...expired, retainedDigest: hash(proof) }, archive],
    ["archive grade", { ...expired, retainedDigest: hash(proof) }, proof],
    [
      "archive conflicts with listed card",
      { ...expired, outcome: "pass", retainedDigest: hash(conflicting) },
      conflicting,
    ],
    [
      "intermediate pin",
      reviewed,
      proof,
      { ...middle.row, retainedDigest: undefined },
    ],
    [
      "intermediate",
      reviewed,
      proof,
      { ...middle.row, retainedDigest: hash(truncated) },
      truncated,
    ],
  ] as const) {
    write(link.path, retained);
    write(middle.entry.path, previousProof ?? middle.evidence);
    freeze([
      original,
      previous ?? middle.row,
      current.row,
      unrelated.row,
      ...dependents,
    ]);
    const result = await audit();
    assert.ok(result);
    assert.deepEqual(
      result.coverage.map((row) => row.disposition),
      ["missing", "verified", "missing", "missing"],
      name,
    );
    assert.match(
      result.text,
      /1 verified check, 0 genuine skill failures, 3 evidence gaps/,
      name,
    );
    assert.doesNotMatch(result.text, /first|private-next|current|F-1/, name);
  }
  write(link.path, archive);
  write(middle.entry.path, middle.evidence);
  freeze([
    { ...expired, retainedDigest: hash(archive) },
    middle.row,
    current.row,
    unrelated.row,
    ...dependents,
  ]);
  const restored = await audit();
  assert.ok(restored);
  assert.match(
    restored.text,
    /4 verified checks, 1 genuine skill failure, 0 evidence gaps/,
  );
});

test("a conflicting historical configuration cannot hide a listed grade in either order", async (t) => {
  const {
    root,
    write,
    freeze,
    audit,
    middle,
    current,
    unrelated,
    recheck,
    direct,
    indirect,
  } = correctedCampaign(t);
  const original = {
    ...proof,
    outcome: "pass",
    grade: { id: identity.assertionId, passed: true },
  };
  const other = { ...identity, configuration: "without_skill" };
  const intermediate = {
    ...middle.evidence,
    case: other,
    grade: { id: identity.assertionId, passed: false },
  };
  write(link.path, original);
  write(middle.entry.path, intermediate);
  const history = [
    {
      ...reviewed,
      expired: true,
      outcome: "pass",
      retainedDigest: hash(original),
    },
    {
      ...middle.row,
      case: other,
      expired: true,
      retainedDigest: hash(intermediate),
    },
  ];
  for (const rows of [history, [...history].reverse()]) {
    freeze([
      ...rows,
      current.row,
      unrelated.row,
      recheck(direct, ["current"]),
      recheck(indirect, ["current"]),
    ]);
    const result = await audit();
    assert.ok(result);
    assert.deepEqual(
      result.coverage.map((row) => row.disposition),
      ["missing", "verified", "missing", "missing"],
    );
    assert.match(
      result.text,
      /1 verified check, 0 genuine skill failures, 3 evidence gaps/,
    );
    assert.doesNotMatch(
      result.text,
      /first|private-next|current|F-1|without_skill/,
    );
    assert.equal(
      readFileSync(join(root, link.path), "utf8"),
      JSON.stringify(original),
    );
    assert.equal(
      readFileSync(join(root, middle.entry.path), "utf8"),
      JSON.stringify(intermediate),
    );
  }
});

test("an unproven history cannot mask a listed card for a separate archived assertion", async (t) => {
  const { write, freeze, audit, middle, current, unrelated, direct, indirect } =
    correctedCampaign(t);
  // The listed card contains only F-1. The unrelated claim for F-2 must
  // still be checked when a different history has no usable observation.
  const item = { ...identity, assertionId: "F-2" };
  const fields = {
    criterion: unrelated.row.criterion,
    ref: unrelated.row.ref,
    case: item,
  };
  const archived = {
    ...proof,
    ...fields,
    grade: { id: item.assertionId, passed: false },
  };
  write(unrelated.entry.path, archived);
  const claim = {
    ...expected,
    ...fields,
    expired: true,
    retainedDigest: hash(archived),
  };
  const missing = {
    ...reviewed,
    case: { ...identity, configuration: "without_skill" },
    expired: true,
    retainedDigest: hash(proof),
  };
  for (const pair of [
    [claim, missing],
    [missing, claim],
  ]) {
    freeze([...pair, middle.row, current.row, direct.row, indirect.row]);
    const result = await audit();
    assert.ok(result);
    assert.equal(result.coverage[0]?.criterion, fields.criterion);
    assert.equal(result.coverage[0].disposition, "missing");
  }
});

test("a superseded attempt still binds its card across criteria with or without the original proof", async (t) => {
  const { write, freeze, audit, bind, manifest, middle, unrelated } =
    correctedCampaign(t);
  const fresh = { ...card, durationMs: 101 };
  const fields = { attempt: "attempt-3", scorecardDigest: hash(fresh) };
  const item = { ...identity, ...fields, scorecard: "new.scorecard.json" };
  const evidence = { ...middle.evidence, case: item };
  write(item.scorecard, fresh);
  write(middle.entry.path, evidence);
  const replacement = {
    ...middle.row,
    case: item,
    origin: bind(item),
    retainedDigest: hash(evidence),
    publication: { ...middle.row.publication, ...fields },
  };
  const other = { criterion: "#193/other", ref: "other" };
  const entry = { ...other, path: "other.json" };
  for (const restored of [false, true]) {
    const links = [middle.entry, entry, unrelated.entry];
    write("campaign.json", {
      ...manifest,
      criteria: [criterion, other.criterion, unrelated.row.criterion],
      runs: [identity.scorecard, item.scorecard],
      evidence: restored ? [link, ...links] : links,
    });
    for (const attempt of ["attempt-2", identity.attempt]) {
      const shared = { ...identity, attempt };
      const claim = {
        ...reviewed,
        ...other,
        case: shared,
        origin: bind(shared),
        publication: { ...publication, ...other, attempt },
      };
      write(entry.path, { ...proof, ...other, case: shared });
      // An absent observation still binds the source, but the expected
      // pass alone cannot contradict an observed failure on that source.
      const matching = attempt === identity.attempt;
      const original =
        matching && !restored ? { ...reviewed, outcome: "pass" } : reviewed;
      const rows = [original, replacement, claim, unrelated.row];
      for (const inventory of [rows, [...rows].reverse()]) {
        freeze(inventory);
        const result = await audit();
        assert.ok(result);
        assert.deepEqual(
          new Map(
            result.coverage.map((row) => [row.criterion, row.disposition]),
          ),
          new Map([
            [criterion, matching && restored ? "verified" : "missing"],
            [other.criterion, matching ? "verified" : "missing"],
            [unrelated.row.criterion, "verified"],
          ]),
          JSON.stringify({ restored, attempt }),
        );
        if (matching) assert.match(result.text, /#193\/other .* verified /);
        else {
          assert.match(
            result.text,
            /1 verified check, 0 genuine skill failures, 2 evidence gaps/,
          );
          assert.doesNotMatch(
            result.text,
            /attempt-2|private-next|skill-failure/,
          );
        }
      }
    }
  }
});

test("without a listed card the full history must agree on each source and observed grade", async (t) => {
  const {
    write,
    freeze,
    audit,
    marker,
    middle,
    current,
    unrelated,
    recheck,
    direct,
    indirect,
  } = correctedCampaign(t);
  write("campaign.json", { ...marker, runs: [] });
  const grade = { id: identity.assertionId, passed: false };
  const intermediate = { ...middle.evidence, grade };
  const replacement = {
    ...identity,
    attempt: "attempt-2",
    scorecard: "new.scorecard.json",
    scorecardDigest: hash({ ...card, durationMs: 101 }),
  };
  const latest = { ...current.evidence, case: replacement, grade };
  write(middle.entry.path, intermediate);
  write(current.entry.path, latest);
  const rows = [
    { ...middle.row, expired: true, retainedDigest: hash(intermediate) },
    {
      ...current.row,
      case: replacement,
      publication: {
        ...current.row.publication,
        attempt: replacement.attempt,
        scorecardDigest: replacement.scorecardDigest,
      },
      expired: true,
      retainedDigest: hash(latest),
    },
    unrelated.row,
    recheck(direct, ["current"]),
    recheck(indirect, ["current"]),
  ];
  for (const [name, item, passed, status] of [
    [
      "conflicting source",
      { ...identity, configuration: "without_skill" },
      false,
      "missing",
    ],
    ["conflicting observation", identity, true, "missing"],
    ["conflicting turn", { ...identity, turn: 3 }, false, "missing"],
    [
      "different assertion",
      { ...identity, assertionId: "F-2" },
      true,
      "verified",
    ],
    ["same observation", identity, false, "verified"],
  ] as const) {
    const fields = { case: item, outcome: passed ? "pass" : "fail" };
    const original = {
      ...proof,
      ...fields,
      grade: { id: item.assertionId, passed },
    };
    write(link.path, original);
    const first = {
      ...reviewed,
      ...fields,
      expired: true,
      retainedDigest: hash(original),
    };
    for (const inventory of [
      [first, ...rows],
      [...rows, first],
    ]) {
      freeze(inventory);
      const result = await audit();
      assert.ok(result);
      assert.deepEqual(
        result.coverage.map((row) => row.disposition),
        [status, "verified", status, status],
        name,
      );
      if (status === "missing") {
        assert.match(
          result.text,
          /1 verified check, 0 genuine skill failures, 3 evidence gaps/,
          name,
        );
        assert.doesNotMatch(
          result.text,
          /first|private-next|current|F-1|without_skill/,
          name,
        );
      } else
        assert.match(
          result.text,
          /4 verified checks, 1 genuine skill failure, 0 evidence gaps/,
          name,
        );
    }
  }
});

test("historical contradictions persist privately until the replacement and its dependencies are proven", async (t) => {
  const {
    write,
    freeze,
    audit,
    marker,
    middle,
    current,
    unrelated,
    recheck,
    direct,
    indirect,
  } = correctedCampaign(t);
  const dependents = [
    recheck(direct, ["current"]),
    recheck(indirect, ["current"]),
  ];
  const contrary = { ...reviewed, outcome: "pass" };
  for (const [reason, original, previous, latest, manifest] of [
    [
      "missing replacement",
      contrary,
      middle.row,
      current.row,
      {
        ...marker,
        evidence: marker.evidence.map((entry) =>
          entry === current.entry ? { ...entry, path: "absent.json" } : entry,
        ),
      },
    ],
    [
      "wrong digest",
      contrary,
      middle.row,
      { ...current.row, retainedDigest: "0".repeat(64) },
    ],
    [
      "missing intermediate",
      contrary,
      middle.row,
      current.row,
      {
        ...marker,
        evidence: marker.evidence.filter((entry) => entry !== middle.entry),
      },
    ],
    [
      "omitted correction",
      contrary,
      middle.row,
      current.row,
      { ...marker, corrections: marker.corrections.slice(1) },
    ],
    [
      "unresolved dependency",
      contrary,
      middle.row,
      { ...current.row, dependsOn: ["private-absent"] },
    ],
    [
      "later contradiction despite earlier gap",
      reviewed,
      { ...middle.row, outcome: "pass" },
      current.row,
      {
        ...marker,
        evidence: marker.evidence.filter((entry) => entry !== link),
      },
    ],
  ] as const) {
    write("campaign.json", manifest ?? marker);
    const rows = [original, previous, latest, unrelated.row, ...dependents];
    for (const ordered of [rows, [...rows].reverse()]) {
      freeze(ordered);
      const result = await audit();
      assert.ok(result);
      const grade = result.coverage.find((row) => row.criterion === criterion);
      assert.equal(grade?.disposition, "contradicted", reason);
      assert.deepEqual(
        grade.evidence.map((check) => [
          check.disposition,
          check.classification,
        ]),
        [["contradicted", undefined]],
        reason,
      );
      assert.match(
        result.text,
        /1 verified check, 0 genuine skill failures, 3 evidence gaps/,
        reason,
      );
      assert.doesNotMatch(
        result.text,
        /first|private-next|current|F-1|private-absent|skill-failure/,
        reason,
      );
    }
  }
  write("campaign.json", marker);
  freeze([contrary, middle.row, current.row, unrelated.row, ...dependents]);
  const resolved = await audit();
  assert.ok(resolved);
  assert.equal(resolved.coverage[0]?.disposition, "verified");
  assert.match(
    resolved.text,
    /4 verified checks, 1 genuine skill failure, 0 evidence gaps/,
  );
});

test("a corrected dependent inherits its historical dependency and downstream rechecks need both current refs", async (t) => {
  const {
    write,
    freeze,
    audit,
    marker,
    inventory,
    current,
    direct,
    indirect,
    recheck,
  } = correctedCampaign(t);
  const original = direct.row.ref;
  const replacement = "direct-new";
  const entry = { ...direct.entry, ref: replacement, path: "direct-new.json" };
  const manifest = {
    ...marker,
    corrections: [...marker.corrections, { original, replacement }],
    evidence: [...marker.evidence, entry],
  };
  // Only the historical row declares the dependency. The downstream check
  // also still points at that row, not the fresh identity.
  const fields = { ...direct.row.publication, ref: replacement };
  const root = current.row.ref;
  for (const [parentRefs, childRefs, pinned, expectedParent, expectedChild] of [
    [[], [replacement], true, "missing", "missing"],
    [[root], [root, replacement], false, "verified", "missing"],
    [[root], [replacement], true, "verified", "missing"],
    [[root], [root], true, "verified", "missing"],
    [[root], [root, original], true, "verified", "missing"],
    [[root], [replacement, root], true, "verified", "verified"],
  ] as const) {
    const evidence = {
      ...direct.evidence,
      ref: replacement,
      supersedes: original,
      rechecks: parentRefs,
    };
    write(entry.path, evidence);
    const parent = {
      ...fields,
      publication: fields,
      supersedes: original,
      retainedDigest: hash(evidence),
    };
    const child = recheck(indirect, [...childRefs]);
    const rows = [
      ...inventory,
      direct.row,
      parent,
      pinned ? child : indirect.row,
    ];
    let markdown;
    for (const reverse of [false, true]) {
      freeze(reverse ? [...rows].reverse() : rows);
      write(
        "campaign.json",
        reverse
          ? {
              ...manifest,
              corrections: [...manifest.corrections].reverse(),
              evidence: [...manifest.evidence].reverse(),
            }
          : manifest,
      );
      const result = await audit();
      assert.ok(result);
      const byRef = new Map(
        result.coverage.flatMap((row) =>
          row.evidence.map((check) => [check.ref, check.disposition] as const),
        ),
      );
      assert.deepEqual(
        byRef,
        new Map([
          [root, "verified"],
          ["unrelated", "verified"],
          [replacement, expectedParent],
          ["indirect", expectedChild],
        ]),
      );
      markdown ??= result.text;
      assert.equal(result.text, markdown);
      assert.doesNotMatch(
        result.text,
        /private-next|first|rechecks|supersedes/,
      );
    }
  }
});

test("a correction cannot replace a test whose historical observation is missing", async (t) => {
  const { write, freeze, audit } = fixture(t);
  const ref = "rerun";
  const row = { ...testCheck, ref, supersedes: testCheck.ref };
  const evidence = { ...testProof, ...row };
  write("campaign.json", {
    ...campaign,
    corrections: [{ original: testCheck.ref, replacement: ref }],
    evidence: [testLink, { criterion, ref, path: "rerun.json" }],
  });
  write("rerun.json", evidence);
  freeze([testCheck, { ...row, retainedDigest: hash(evidence) }]);
  write(testLink.path, testCheck);
  assert.equal((await audit())?.coverage[0]?.disposition, "missing");
  write(testLink.path, testProof);
  assert.equal((await audit())?.coverage[0]?.disposition, "verified");
});

test("a correction chain without a trusted inventory remains a private evidence gap", async (t) => {
  const { root } = correctedCampaign(t);
  const result = await auditCampaign(root, {
    targetRevision: revision,
    digest: "0".repeat(64),
  });
  assert.ok(result);
  assert.equal(result.code, 1);
  assert.deepEqual(
    result.coverage.map((row) => row.disposition),
    Array(4).fill("missing"),
  );
  assert.match(
    result.text,
    /0 verified checks, 0 genuine skill failures, 4 evidence gaps/,
  );
  assert.doesNotMatch(result.text, /private-next|first|current|#193\/direct/);
});

test("a contrary replacement blocks rechecks and keeps the observed contradiction", async (t) => {
  const {
    write,
    freeze,
    audit,
    recheck,
    direct,
    indirect,
    current,
    middle,
    unrelated,
  } = correctedCampaign(t);
  const contrary = { ...current.row, outcome: "pass" };
  freeze([
    reviewed,
    middle.row,
    contrary,
    unrelated.row,
    recheck(direct, ["current"]),
    recheck(indirect, ["current"]),
  ]);
  const result = await audit();
  assert.ok(result);
  assert.deepEqual(
    result.coverage.map((row) => row.disposition),
    ["contradicted", "verified", "missing", "missing"],
  );
  assert.match(
    result.text,
    /1 verified check, 0 genuine skill failures, 3 evidence gaps/,
  );
  assert.match(result.text, /current .* contradicted \| mismatch/);
  write(current.entry.path, proof);
  const missing = await audit();
  assert.equal(missing?.coverage[0]?.disposition, "missing");
});

test("an unresolved correction keeps contrary evidence private without losing precedence", async (t) => {
  const { freeze, audit, direct, indirect, unrelated } = correctionFixture(t);
  freeze([
    { ...reviewed, outcome: "pass" },
    direct.row,
    indirect.row,
    unrelated.row,
  ]);
  const result = await audit();
  assert.ok(result);
  assert.equal(result.coverage[0]?.disposition, "contradicted");
  assert.match(
    result.text,
    /1 verified check, 0 genuine skill failures, 3 evidence gaps/,
  );
  assert.doesNotMatch(result.text, /F-1|skill-failure|first/);
});

test("a replacement pass retires the failure even when a dependent lacks a recheck", async (t) => {
  const {
    write,
    freeze,
    audit,
    bind,
    current,
    middle,
    marker,
    direct,
    indirect,
    unrelated,
  } = correctedCampaign(t);
  const passed = {
    ...card,
    assertions: card.assertions.map((item) => ({ ...item, passed: true })),
  };
  const fields = { attempt: "attempt-2", scorecardDigest: hash(passed) };
  const item = { ...identity, ...fields, scorecard: "new.scorecard.json" };
  const verdict = { outcome: "pass", classification: "skill-pass" };
  const evidence = { ...current.evidence, case: item, ...verdict };
  write(item.scorecard, passed);
  write(current.entry.path, evidence);
  write("campaign.json", {
    ...marker,
    runs: [...campaign.runs, item.scorecard],
  });
  const row = {
    ...current.row,
    case: item,
    ...verdict,
    origin: bind(item),
    retainedDigest: hash(evidence),
    publication: { ...current.row.publication, ...fields, ...verdict },
  };
  freeze([reviewed, middle.row, row, unrelated.row, direct.row, indirect.row]);
  const result = await audit();
  assert.ok(result);
  assert.deepEqual(
    result.coverage[0]?.evidence.map((check) => [
      check.ref,
      check.disposition,
      check.outcome,
    ]),
    [["current", "verified", "pass"]],
  );
  assert.match(
    result.text,
    /2 verified checks, 0 genuine skill failures, 2 evidence gaps/,
  );
  assert.doesNotMatch(
    result.text,
    /first|private-next|attempt-1|skill-failure/,
  );
});

test("two reviewed criteria can verify one failed grade without counting it twice", async (t) => {
  const { write, freeze, audit, bind } = fixture(t);
  const other = { ...link, criterion: "#155/other-grade", path: "other.json" };
  write("campaign.json", {
    ...campaign,
    criteria: [criterion, other.criterion],
    evidence: [link, other],
  });
  const shared = {
    ...card,
    assertions: [...card.assertions, { ...card.assertions[0], id: "F-2" }],
  };
  write(identity.scorecard, shared);
  function check(entry: typeof link, assertionId: string) {
    const fields = { assertionId, scorecardDigest: hash(shared) };
    const item = { ...identity, ...fields };
    const row = {
      ...expected,
      criterion: entry.criterion,
      case: item,
      origin: bind(item),
    };
    write(entry.path, { ...proof, ...row });
    return {
      ...row,
      publication: { ...publication, ...fields, criterion: entry.criterion },
    };
  }
  const first = check(link, "F-1");
  for (const [id, failures] of [
    ["F-2", "2 genuine skill failures"],
    ["F-1", "1 genuine skill failure"],
  ] as const) {
    freeze([first, check(other, id)]);
    const result = await audit();
    assert.ok(result);
    for (const name of [criterion, other.criterion])
      assert.ok(result.text.includes(`| ${name} | forge | s1 | attempt-1 |`));
    assert.ok(
      result.text.includes(`2 verified checks, ${failures}, 0 evidence gaps`),
      failures,
    );
  }
});

test("a malformed obligation retains only its reviewed criterion and counts a gap", async (t) => {
  const { freeze, audit } = fixture(t);
  freeze([{ ...reviewed, outcome: undefined, check: "PRIVATE check" }, null]);
  const result = await audit();
  assert.ok(result);
  assert.match(
    result.text,
    /\| #193\/recorded-grade \| .*\| missing \| unproven \|/,
  );
  assert.match(result.text, /\| withheld \| .*\| missing \| unproven \|/);
  assert.match(
    result.text,
    /0 verified checks, 0 genuine skill failures, 2 evidence gaps/,
  );
  assert.doesNotMatch(result.text, /PRIVATE|F-1|attempt-1/);
});

test("the index orders criteria, skills, cases and attempts independently of submission order", async (t) => {
  const { freeze, write, audit } = fixture(t);
  const links: (typeof link)[] = [];
  const rows = [
    [criterion, "forge", "s1", "attempt-2"],
    [criterion, "forge", "s2", "attempt-1"],
    [criterion, "docs", "s2", "attempt-1"],
    ["#155/check", "forge", "s2", "attempt-3"],
    [criterion, "forge", "s1", "attempt-1"],
  ] as const;
  const inventory = rows.map(([id, skill, caseId, attempt], index) => {
    const ref = "ref-" + index;
    const path = ref + ".json";
    links.push({ criterion: id, ref, path });
    const fields = { skill, caseId, attempt, scorecardDigest: hash(ref) };
    const item = {
      ...identity,
      ...fields,
      scorecard: ref + ".scorecard.json",
      bankPath: `.github/evals/skills/${skill}.md`,
    };
    const actual = {
      ...proof,
      criterion: id,
      ref,
      case: item,
      grade: { id: identity.assertionId, passed: false },
    };
    write(path, actual);
    return {
      ...expected,
      criterion: id,
      ref,
      case: item,
      expired: true,
      retainedDigest: hash(actual),
      publication: { ...publication, ...fields, criterion: id, ref },
    };
  });
  write("campaign.json", {
    ...campaign,
    criteria: [criterion, "#155/check"],
    runs: [],
    evidence: links,
  });
  freeze(inventory);
  const result = await audit();
  assert.ok(result);
  assert.deepEqual(result.text.match(/ref-\d/g), [
    "ref-3",
    "ref-2",
    "ref-4",
    "ref-0",
    "ref-1",
  ]);
  freeze(inventory.reverse());
  assert.equal((await audit())?.text, result.text);
  write("campaign.json", {
    ...campaign,
    criteria: [criterion, "#155/check"],
    runs: [],
    evidence: links.slice(1),
  });
  const missing = await audit();
  assert.ok(missing);
  assert.match(
    missing.text,
    /\| #193\/recorded-grade \| .*\| missing \| unproven \|/,
  );
  assert.match(
    missing.text,
    /4 verified checks, 4 genuine skill failures, 1 evidence gap/,
  );
});

test("audit --results publishes reviewed evidence only with independent process pins", (t) => {
  const { root, write, freeze } = fixture(t);
  freeze([reviewed]);
  const digest = hash([reviewed]);
  write("campaign.json", { ...campaign, inventoryDigest: digest, publication });
  write("pin.json", { targetRevision: revision, digest });
  function run(target: string, inventory: string) {
    const cli = fileURLToPath(new URL("../cli/main.ts", import.meta.url));
    const result = spawnSync(
      process.execPath,
      [cli, "audit", "--results", root],
      {
        encoding: "utf8",
        windowsHide: true,
        env: {
          ...process.env,
          AGENTICS_EVAL_TARGET_REVISION: target,
          AGENTICS_EVAL_INVENTORY_SHA256: inventory,
        },
      },
    );
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stderr, "");
    return result.stdout;
  }
  const trusted = run(revision, digest);
  assert.match(
    trusted,
    /\| #193\/recorded-grade \| forge \| s1 \| attempt-1 \| first \|/,
  );
  assert.match(
    trusted,
    /1 verified check, 1 genuine skill failure, 0 evidence gaps/,
  );
  assert.match(trusted, /0\/26 skills verified/);
  for (const [target, inventory] of [
    ["", ""],
    ["b".repeat(40), digest],
    [revision, "d".repeat(64)],
  ] as const) {
    const out = run(target, inventory);
    assert.match(out, /\| withheld \| .*\| missing \| inventory-missing \|/);
    assert.match(
      out,
      /0 verified checks, 0 genuine skill failures, 1 evidence gap/,
    );
    assert.doesNotMatch(out, /recorded-grade|attempt-1|F-1/);
  }
});

for (const component of ["targetRevision", "digest"] as const) {
  test(`explicit API pins take precedence over a conflicting environment ${component}`, async (t) => {
    const { root, freeze } = fixture(t);
    freeze([reviewed]);
    const valid = { targetRevision: revision, digest: hash([reviewed]) };
    const invalid = {
      ...valid,
      [component]: "e".repeat(valid[component].length),
    };
    const env = { ...process.env };
    t.mock.property(process, "env", env);
    for (const [environment, explicit, trusted] of [
      [valid, invalid, false],
      [invalid, valid, true],
    ] as const) {
      env.AGENTICS_EVAL_TARGET_REVISION = environment.targetRevision;
      env.AGENTICS_EVAL_INVENTORY_SHA256 = environment.digest;
      const result = await auditCampaign(root, explicit);
      assert.ok(result);
      if (trusted)
        assert.match(
          result.text,
          /1 verified check, 1 genuine skill failure, 0 evidence gaps/,
        );
      else {
        assert.match(
          result.text,
          /\| withheld \| .*\| missing \| inventory-missing \|/,
        );
        assert.doesNotMatch(result.text, /recorded-grade|attempt-1|F-1/);
      }
    }
  });

  test(`an environment pin without ${component} cannot authorize publication`, async (t) => {
    const { root, write, freeze } = fixture(t);
    freeze([reviewed]);
    const digest = hash([reviewed]);
    write("campaign.json", { ...campaign, inventoryDigest: digest });
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      AGENTICS_EVAL_TARGET_REVISION: revision,
      AGENTICS_EVAL_INVENTORY_SHA256: digest,
    };
    t.mock.property(process, "env", env);
    const trusted = await auditCampaign(root);
    assert.ok(trusted);
    assert.match(
      trusted.text,
      /1 verified check, 1 genuine skill failure, 0 evidence gaps/,
    );
    if (component === "digest") delete env.AGENTICS_EVAL_INVENTORY_SHA256;
    else delete env.AGENTICS_EVAL_TARGET_REVISION;
    const missing = await auditCampaign(root);
    assert.ok(missing);
    assert.match(
      missing.text,
      /\| withheld \| .*\| missing \| inventory-missing \|/,
    );
    assert.doesNotMatch(missing.text, /recorded-grade|attempt-1|F-1/);
  });
}

test("only explicitly reviewed case fields reach the Markdown, even for privately verified checks", async (t) => {
  const { write, freeze, audit } = fixture(t);
  const privateData = {
    diagnostics: "RAW|OUTPUT",
    localPath: "C:\\PRIVATE",
    elapsedMs: 987654,
  };
  write(link.path, {
    ...proof,
    ...privateData,
    publication: { ...publication, ...privateData },
  });
  freeze([{ ...reviewed, ...privateData }]);
  const result = await audit();
  assert.ok(result);
  const row = result.text
    .split("\n")
    .find((line) => line.startsWith("| " + criterion + " |"));
  assert.ok(row, "missing reviewed case row");
  for (const value of Object.values(publication))
    assert.ok(row.includes(`| ${value} |`), String(value));
  assert.match(row, /\| confirmed \| file-visible \| met \|/);
  assert.match(row, /\| fail \| skill-failure \| verified \| - \|/);
  assert.doesNotMatch(
    result.text,
    /RAW|PRIVATE|987654|scorecard\.json|No file written|\.github/,
  );
  freeze([expected]);
  const unreviewed = await audit();
  assert.equal(unreviewed?.coverage[0]?.disposition, "verified");
  assert.match(unreviewed.text, /\| withheld \| .*\| missing \| unreviewed \|/);
  assert.doesNotMatch(unreviewed.text, /recorded-grade|attempt-1|F-1/);
});

test("each unsafe or changed publication field withholds the entire check and counts its gap", async (t) => {
  const { freeze, audit } = fixture(t);
  const seeds = [
    "C:\\PRIVATE\\file",
    "PRIVATE free prose",
    "private-42",
    "RAW|OUTPUT\nmore",
    987654,
  ];
  for (const key of [
    ...Object.keys(publication),
    "durationMs",
    "reason",
    "disposition",
    "receipt",
    "prerequisiteMet",
    "PRIVATE",
  ]) {
    for (const value of seeds) {
      freeze([{ ...reviewed, publication: { ...publication, [key]: value } }]);
      const result = await audit();
      assert.equal(result?.coverage[0]?.disposition, "verified");
      assert.match(
        result.text,
        /0 verified checks, 0 genuine skill failures, 1 evidence gap/,
        key,
      );
      const id = key === "criterion" ? "withheld" : criterion;
      assert.ok(result.text.includes(`| ${id} | - | - | - |`), key);
      assert.match(result.text, /\| missing \| unreviewed \|/, key);
      assert.doesNotMatch(
        result.text,
        /PRIVATE|private-42|RAW|987654|attempt-1|F-1/,
        key,
      );
    }
  }
});

test("matching review cannot turn unsafe case values into public identifiers", async (t) => {
  const { freeze, write, audit } = fixture(t);
  write("campaign.json", { ...campaign, runs: [] });
  for (const field of [
    "scenario",
    "caseId",
    "assertionId",
    "configuration",
    "lane",
    "run",
    "attempt",
    "prerequisite",
    "bankPath",
  ]) {
    const seed = "C:\\PRIVATE|raw output\n";
    const item = { ...identity, [field]: seed };
    const actual = {
      ...proof,
      case: item,
      grade: { id: item.assertionId, passed: false },
      prerequisite: { id: item.prerequisite, met: true },
    };
    write(link.path, actual);
    freeze([
      {
        ...expected,
        case: item,
        expired: true,
        retainedDigest: hash(actual),
        publication:
          field === "bankPath"
            ? publication
            : { ...publication, [field]: seed },
      },
    ]);
    const result = await audit();
    assert.equal(result?.coverage[0]?.disposition, "verified");
    assert.match(result.text, /\| missing \| unreviewed \|/, field);
    assert.doesNotMatch(
      result.text,
      /PRIVATE|raw output|attempt-1|file-visible/,
      field,
    );
  }
});

test("matching review and evidence still reject unsafe values in public identifiers", async (t) => {
  const { freeze, write, audit } = fixture(t);
  for (const field of [
    "criterion",
    "ref",
    "check",
    "classification",
    "outcome",
  ]) {
    for (const seed of [
      "C:\\PRIVATE",
      "PRIVATE prose",
      "RAW|OUTPUT\n",
      "../private",
      "987654",
    ]) {
      const row = {
        ...testCheck,
        kind: "decision",
        outcome: "approved",
        [field]: seed,
      };
      freeze([{ ...row, publication: row }]);
      write("campaign.json", {
        ...campaign,
        criteria: [row.criterion],
        evidence: [{ ...testLink, criterion: row.criterion, ref: row.ref }],
      });
      write(testLink.path, {
        ...row,
        observation: { decision: row.check, value: row.outcome },
      });
      const result = await audit();
      assert.equal(result?.coverage[0]?.disposition, "verified");
      assert.match(result.text, /\| missing \| unreviewed \|/, field);
      assert.ok(!result.text.includes(seed), field);
    }
  }
});

test("reviewed decisions and test outcomes do not count as failed skill assertions", async (t) => {
  const { freeze, write, audit } = fixture(t);
  write("campaign.json", { ...campaign, runs: [], evidence: [testLink] });
  for (const [kind, outcome, observation] of [
    ["decision", "rejected", { decision: testCheck.check, value: "rejected" }],
    ["test", "fail", { test: testCheck.check, exitCode: 1 }],
  ] as const) {
    const row = { ...testCheck, kind, outcome };
    freeze([{ ...row, publication: row }]);
    write(testLink.path, { ...row, observation });
    const result = await audit();
    assert.ok(result);
    assert.ok(
      result.text.includes(`| ${outcome} | regression | verified | - |`),
    );
    assert.match(
      result.text,
      /1 verified check, 0 genuine skill failures, 0 evidence gaps/,
    );
  }
});

test("only reviewed measurement results appear and contrary checks remain gaps", async (t) => {
  const { freeze, write, audit } = fixture(t);
  const row = {
    ...testCheck,
    kind: "measurement",
    check: "sample-count",
    outcome: "9",
  };
  freeze([{ ...row, publication: row }, reviewed]);
  write("campaign.json", { ...campaign, evidence: [link, testLink] });
  write(testLink.path, {
    ...row,
    observation: { measurement: row.check, value: 9, durationMs: 987654 },
  });
  const result = await audit();
  assert.ok(result);
  assert.match(
    result.text,
    /\| #193\/recorded-grade \| - \| - \| - \| recording-test \|/,
  );
  assert.match(result.text, /\| 9 \| regression \| verified \| - \|/);
  assert.doesNotMatch(result.text, /987654/);
  freeze([reviewed, { ...row, publication: row }]);
  assert.equal((await audit())?.text, result.text);
  freeze([{ ...row, outcome: "8", publication: row }, reviewed]);
  const contrary = await audit();
  assert.ok(contrary);
  assert.match(
    contrary.text,
    /\| 9 \| regression \| contradicted \| mismatch \|/,
  );
  assert.match(
    contrary.text,
    /1 verified check, 1 genuine skill failure, 1 evidence gap/,
  );
  write(testLink.path, {
    ...row,
    outcome: undefined,
    observation: { measurement: row.check, value: 9 },
  });
  const incomplete = await audit();
  assert.equal(incomplete?.coverage[0]?.disposition, "contradicted");
  assert.ok(incomplete);
  assert.match(incomplete.text, /\| missing \| unproven \|/);
  assert.doesNotMatch(incomplete.text, /sample-count|\| 9 \|/);
  write(testLink.path, {
    ...row,
    observation: { measurement: row.check, value: 987654 },
  });
  const changed = await audit();
  assert.ok(changed);
  assert.doesNotMatch(changed.text, /987654/);
  assert.match(changed.text, /\| missing \| unreviewed \|/);
});

for (const [label, value, verdict] of [
  ["measurements", 10, { outcome: "10" }],
  ["classifications", 9, { classification: "private-code" }],
  ["incomplete verdicts", 9, { outcome: undefined, classification: undefined }],
] as const) {
  test(`ambiguous ${label} leave one public gap in either link order and preserve a private contradiction`, async (t) => {
    const { freeze, write, audit } = fixture(t);
    const approved = {
      ...testCheck,
      kind: "measurement",
      check: "sample-count",
      outcome: "9",
    };
    freeze([{ ...approved, outcome: "8", publication: approved }]);
    const other = { ...testLink, path: "private.json" };
    write(testLink.path, {
      ...approved,
      observation: { measurement: approved.check, value: 9 },
    });
    write(other.path, {
      ...approved,
      ...verdict,
      observation: { measurement: approved.check, value },
    });
    async function report(evidence: (typeof testLink)[]) {
      write("campaign.json", { ...campaign, runs: [], evidence });
      const result = await audit();
      assert.ok(result);
      assert.equal(result.coverage[0]?.disposition, "contradicted");
      return result;
    }
    const forward = await report([testLink, other]);
    const reverse = await report([other, testLink]);
    assert.equal(forward.text, reverse.text);
    assert.deepEqual(forward.coverage, reverse.coverage);
    assert.match(
      forward.text,
      /0 verified checks, 0 genuine skill failures, 1 evidence gap/,
    );
    assert.match(
      forward.text,
      /\| #193\/recorded-grade \| .*\| missing \| unproven \|/,
    );
    assert.doesNotMatch(
      forward.text,
      /sample-count|private|regression|\| (9|10) \|/,
    );
  });
}

test("contrary observations take precedence over missing checks, which take precedence over verified checks", async (t) => {
  const { write, freeze, disposition } = fixture(t);
  const missing = { ...testCheck, ref: "unobserved", check: "another.test.ts" };
  freeze([expected, missing, testCheck]);
  write("campaign.json", { ...campaign, evidence: [link, testLink] });
  write(testLink.path, {
    ...testProof,
    observation: { ...testProof.observation, exitCode: 1 },
    disposition: "verified",
  });
  assert.equal(await disposition(), "contradicted");
  freeze([testCheck, missing, expected]);
  assert.equal(await disposition(), "contradicted");
  write(testLink.path, testProof);
  assert.equal(await disposition(), "missing");
  freeze([testCheck, expected]);
  assert.equal(await disposition(), "verified");
});

test("non-case checks require the actual test, decision or measurement without a fabricated case", async (t) => {
  const { write, freeze, disposition } = fixture(t);
  write("campaign.json", { ...campaign, runs: [], evidence: [testLink] });
  for (const [kind, check, outcome, observation] of [
    [
      "test",
      "regression.test.ts",
      "pass",
      { test: "regression.test.ts", exitCode: 0 },
    ],
    [
      "decision",
      "approve-bank",
      "approved",
      { decision: "approve-bank", value: "approved" },
    ],
    [
      "measurement",
      "sample-count",
      "9",
      { measurement: "sample-count", value: 9 },
    ],
  ] as const) {
    const row = { ...testCheck, kind, check, outcome };
    freeze([row]);
    write(testLink.path, { ...row, disposition: "verified" });
    assert.equal(await disposition(), "missing");
    write(testLink.path, {
      ...row,
      observation: { ...observation, [kind]: "unrelated" },
    });
    assert.equal(await disposition(), "missing");
    write(testLink.path, { ...row, observation });
    assert.equal(await disposition(), "verified", kind);
  }
});

test("a contrary case outcome or classification cannot be overwritten by the submitted disposition", async (t) => {
  const { write, freeze, disposition } = fixture(t);
  for (const contrary of [
    { outcome: "pass" },
    { classification: "skill-pass" },
  ]) {
    write(link.path, { ...proof, ...contrary, disposition: "verified" });
    assert.equal(await disposition(), "contradicted");
  }
  write(link.path, proof);
  freeze([{ ...expected, outcome: "pass", classification: "skill-pass" }]);
  assert.equal(await disposition(), "contradicted");
});

test("duplicate proofs cannot hide a contradiction from the same source", async (t) => {
  const { write, disposition } = fixture(t);
  write("other.json", { ...proof, outcome: "pass" });
  write("campaign.json", {
    ...campaign,
    evidence: [link, { ...link, path: "other.json" }],
  });
  assert.equal(await disposition(), "contradicted");
});

test("only an independently pinned retained observation can replace expired raw evidence", async (t) => {
  const { root, write, freeze, disposition } = fixture(t);
  const archived = {
    ...proof,
    grade: { id: identity.assertionId, passed: false },
  };
  const expired = { ...expected, expired: true };
  rmSync(join(root, identity.scorecard));
  write("campaign.json", { ...campaign, runs: [] });
  write(link.path, archived);
  assert.equal(
    await disposition(),
    "missing",
    "the submission cannot elect to skip the scorecard",
  );
  freeze([expired]);
  assert.equal(
    await disposition(),
    "missing",
    "no independently retained binding",
  );
  for (const partial of [
    { path: identity.scorecard },
    { digest: identity.scorecardDigest },
    proof,
    { ...archived, grade: { id: "F-2", passed: false } },
    { ...archived, grade: { ...archived.grade, invalid: "missing-read" } },
    { ...archived, receipt: undefined },
    { ...archived, prerequisite: undefined },
    { ...archived, check: undefined },
  ]) {
    freeze([
      {
        ...expired,
        retainedDigest: hash(partial),
      },
    ]);
    write(link.path, partial);
    assert.equal(await disposition(), "missing");
  }
  freeze([
    {
      ...expired,
      retainedDigest: hash(archived),
    },
  ]);
  write(link.path, archived);
  assert.equal(await disposition(), "verified");
  write(link.path, { ...archived, grade: { ...archived.grade, passed: true } });
  assert.equal(await disposition(), "missing", "changed archive bytes");
});

test("a missing raw file cannot silently switch to submitted archival evidence", async (t) => {
  const { root, write, disposition } = fixture(t);
  rmSync(join(root, identity.scorecard));
  write(link.path, {
    ...proof,
    expired: true,
    grade: { id: identity.assertionId, passed: false },
  });
  assert.equal(await disposition(), "missing");
});

test("different references cannot double count one join or reuse copied cards at renamed paths", async (t) => {
  const { write, freeze, bind, disposition } = fixture(t);
  const second = { ...link, ref: "second", path: "second.json" };
  write("campaign.json", {
    ...campaign,
    evidence: [link, second],
    runs: [identity.scorecard, changes.scorecard],
  });
  write(changes.scorecard, card);
  for (const [change, verdict] of [
    [{}, "missing"],
    [{ scorecard: changes.scorecard }, "missing"],
    [{ attempt: changes.attempt }, "missing"],
    [{ bankKind: changes.bankKind, bankPath: changes.bankPath }, "missing"],
    [{ attempt: changes.attempt, scorecard: changes.scorecard }, "missing"],
    [
      {
        bankKind: changes.bankKind,
        bankPath: changes.bankPath,
        scorecard: changes.scorecard,
      },
      "missing",
    ],
  ] as const) {
    const other = {
      ...expected,
      ref: second.ref,
      case: { ...identity, ...change },
    };
    other.origin = bind(other.case);
    freeze([expected, other]);
    write(second.path, { ...proof, ...other });
    assert.equal(await disposition(), verdict, JSON.stringify(change));
  }
});

test("a conflicting or absent inventory entry cannot erase an independent contradiction", async (t) => {
  const { root, write, freeze, disposition } = fixture(t);
  write("campaign.json", { ...campaign, evidence: [link, testLink] });
  freeze([expected, { ...testCheck, outcome: undefined }]);
  write(link.path, { ...proof, classification: "skill-pass" });
  assert.equal(await disposition(), "contradicted");
  write(link.path, proof);
  assert.equal(await disposition(), "missing");
  rmSync(join(root, "inventory.json"));
  assert.equal(await disposition(), "missing");
});

test("separate criteria may share one scorecard only for a consistent source and attempt", async (t) => {
  const { write, freeze, bind, audit } = fixture(t);
  const other = {
    ...link,
    criterion: "#155/recorded-grade",
    path: "other.json",
  };
  write("campaign.json", {
    ...campaign,
    criteria: [criterion, other.criterion],
    evidence: [link, other],
  });
  for (const [sourceRevision, verdict] of [
    [revision, "verified"],
    ["f".repeat(40), "missing"],
  ] as const) {
    const sibling = {
      ...expected,
      criterion: other.criterion,
      sourceRevision,
      origin: bind(identity, sourceRevision),
    };
    freeze([expected, sibling]);
    write(other.path, { ...proof, ...sibling });
    const result = await audit();
    assert.deepEqual(
      result?.coverage.map((row) => row.disposition),
      [verdict, verdict],
    );
  }
});

test("a duplicate property cannot override a missing receipt or replace a list of links", async (t) => {
  const { root, audit, disposition } = fixture(t);
  writeFileSync(
    join(root, link.path),
    JSON.stringify(proof).replace('"receipt":', '"receipt":null,"receipt":'),
  );
  assert.equal(await disposition(), "missing");
  writeFileSync(
    join(root, "campaign.json"),
    JSON.stringify(campaign).replace(
      '"evidence":',
      '"evidence":[],"evidence":',
    ),
  );
  await assert.rejects(audit(), /malformed campaign.json/);
});
for (const [reason, change] of Object.entries({
  "blank citation": { assertions: [{ ...card.assertions[0], evidence: "  " }] },
  "empty citation": { assertions: [{ ...card.assertions[0], evidence: {} }] },
  "missing grading provenance": { grading: undefined },
  "missing rubric": { scores: undefined },
  "missing subject model": { requested_model: undefined },
})) {
  test(`a matching digest cannot validate a stored card with ${reason}`, async (t) => {
    const { write, freeze, bind, disposition } = fixture(t);
    const invalid = { ...card, ...change };
    const item = { ...identity, scorecardDigest: hash(invalid) };
    write(identity.scorecard, invalid);
    freeze([{ ...expected, case: item, origin: bind(item) }]);
    write(link.path, { ...proof, case: item });
    assert.equal(await disposition(), "missing");
  });
}

test("the stored parser sees the exact score spelling in digest-verified bytes", async (t) => {
  const { root, write, freeze, bind, disposition } = fixture(t);
  const raw = JSON.stringify(card).replace(
    '"routing_accuracy":5',
    '"routing_accuracy":5.0',
  );
  assert.notEqual(raw, JSON.stringify(card));
  const item = {
    ...identity,
    scorecardDigest: createHash("sha256").update(raw).digest("hex"),
  };
  writeFileSync(join(root, identity.scorecard), raw);
  freeze([{ ...expected, case: item, origin: bind(item) }]);
  write(link.path, { ...proof, case: item });
  assert.equal(await disposition(), "missing");
});

test("the campaign and its siblings cannot supply their own inventory pin", async (t) => {
  const { root, write, disposition } = fixture(t);
  write("campaign.json", { ...campaign, inventoryDigest: hash([expected]) });
  assert.equal(
    (await auditCampaign(root))?.coverage[0]?.disposition,
    "missing",
  );
  write("inventory.json", [{ ...expected, extra: "replaced" }]);
  assert.equal(await disposition(), "missing");
});

test("the frozen inventory binds the campaign target but permits a retained historical source", async (t) => {
  const { write, freeze, bind, disposition } = fixture(t);
  const sourceRevision = "b".repeat(40);
  freeze([
    { ...expected, sourceRevision, origin: bind(identity, sourceRevision) },
  ]);
  write(link.path, { ...proof, sourceRevision });
  assert.equal(await disposition(), "verified");
  write("campaign.json", { ...campaign, targetRevision: sourceRevision });
  assert.equal(await disposition(), "missing");
});

test("one copied receipt and grade cannot be reassigned even without the original row", async (t) => {
  const { write, freeze, disposition } = fixture(t);
  write("campaign.json", { ...campaign, runs: [changes.scorecard] });
  write(changes.scorecard, card);
  for (const change of [
    { attempt: changes.attempt },
    { bankKind: changes.bankKind, bankPath: changes.bankPath },
  ]) {
    const item = { ...identity, ...change, scorecard: changes.scorecard };
    freeze([{ ...expected, case: item }]);
    write(link.path, { ...proof, case: item });
    assert.equal(await disposition(), "missing");
  }
});

test("a live grade needs a retained origin, its frozen bytes and a matching delivery record", async (t) => {
  const { write, freeze, disposition } = fixture(t);
  freeze([{ ...expected, origin: undefined }]);
  assert.equal(await disposition(), "missing");
  freeze([expected]);
  write(expected.origin.path, { ...origin, extra: "changed" });
  assert.equal(await disposition(), "missing");
  for (const change of [
    { sourceRevision: "b".repeat(40) },
    { receipt: { ...origin.receipt, status: "staged" } },
    { prerequisite: { ...origin.prerequisite, met: false } },
    { case: { ...identity, scorecardDigest: changes.scorecardDigest } },
  ]) {
    const changed = { ...origin, ...change };
    write(expected.origin.path, changed);
    freeze([
      { ...expected, origin: { ...expected.origin, digest: hash(changed) } },
    ]);
    assert.equal(await disposition(), "missing", JSON.stringify(change));
  }
});

for (const [reason, change, verdict] of [
  ["confirmed delivery and met prerequisite", {}, "verified"],
  [
    "staged receipt",
    { receipt: { ...proof.receipt, status: "staged" } },
    "missing",
  ],
  [
    "wrong delivery digest",
    { receipt: { ...proof.receipt, digest: changes.servedDigest } },
    "missing",
  ],
  [
    "unmet prerequisite",
    { prerequisite: { ...proof.prerequisite, met: false } },
    "missing",
  ],
  [
    "mismatched prerequisite ID",
    { prerequisite: { ...proof.prerequisite, id: changes.prerequisite } },
    "missing",
  ],
] as const) {
  test(`a live grade is ${verdict} when the pinned origin and submitted proof agree on ${reason}`, async (t) => {
    const { write, freeze, disposition } = fixture(t);
    const observed = { ...origin, ...change };
    const row = {
      ...expected,
      origin: { ...expected.origin, digest: hash(observed) },
    };
    write(row.origin.path, observed);
    freeze([row]);
    write(link.path, { ...proof, ...row, ...change });
    assert.equal(await disposition(), verdict);
  });
}

for (const change of [
  { attempt: changes.attempt },
  { bankKind: changes.bankKind, bankPath: changes.bankPath },
]) {
  test(`independent grades may reuse an assertion ID across ${Object.keys(change)[0]}`, async (t) => {
    const { write, freeze, bind, disposition } = fixture(t);
    const second = { ...link, ref: "second", path: "second.json" };
    const independent = {
      ...card,
      assertions: [
        { ...card.assertions[0], evidence: "Second run produced no file" },
      ],
    };
    const item = {
      ...identity,
      ...change,
      scorecard: changes.scorecard,
      scorecardDigest: hash(independent),
      servedDigest: changes.servedDigest,
    };
    const other = {
      ...expected,
      ref: second.ref,
      case: item,
      origin: bind(item),
    };
    write("campaign.json", {
      ...campaign,
      evidence: [link, second],
      runs: [identity.scorecard, item.scorecard],
    });
    write(item.scorecard, independent);
    write(second.path, {
      ...proof,
      ...other,
      receipt: originFor(item).receipt,
    });
    freeze([expected, other]);
    assert.equal(await disposition(), "verified");
  });
}

for (const [reason, change, sourceRevision, verdict] of [
  [
    "conflicting digest for one assertion",
    { servedDigest: changes.servedDigest },
    revision,
    "missing",
  ],
  [
    "conflicting digest across assertions",
    { assertionId: "F-2", servedDigest: changes.servedDigest },
    revision,
    "missing",
  ],
  [
    "different attempts on one card",
    { assertionId: "F-2", attempt: changes.attempt },
    revision,
    "missing",
  ],
  [
    "a copied card at a second path claiming a different attempt for another assertion",
    {
      assertionId: "F-2",
      attempt: changes.attempt,
      scorecard: changes.scorecard,
    },
    revision,
    "missing",
  ],
  [
    "one grade assigned to two different turns",
    { turn: 3 },
    revision,
    "missing",
  ],
  [
    "inconsistent prerequisites for one grade",
    { prerequisite: changes.prerequisite },
    revision,
    "missing",
  ],
  [
    "two digest claims for the same scorecard path",
    { assertionId: "F-2", scorecardDigest: changes.scorecardDigest },
    revision,
    "missing",
  ],
  [
    "different revisions on one card",
    { assertionId: "F-2" },
    "f".repeat(40),
    "missing",
  ],
  [
    "distinct turns on one card",
    { assertionId: "F-2", turn: 3, servedDigest: changes.servedDigest },
    revision,
    "verified",
  ],
  ["two assertions in one turn", { assertionId: "F-2" }, revision, "verified"],
] as const) {
  test(`cross-criterion binding handles ${reason}`, async (t) => {
    const { write, freeze, bind, audit } = fixture(t);
    const shared = {
      ...card,
      assertions: [...card.assertions, { ...card.assertions[0], id: "F-2" }],
    };
    const first = { ...identity, scorecardDigest: hash(shared) };
    const next = { ...first, ...change };
    const second = { ...link, criterion: "#155/grade", path: "another.json" };
    const sibling = {
      ...expected,
      criterion: second.criterion,
      sourceRevision,
      case: next,
      origin: bind(next, sourceRevision),
    };
    write(identity.scorecard, shared);
    if (next.scorecard !== identity.scorecard) write(next.scorecard, shared);
    write("campaign.json", {
      ...campaign,
      runs: [...new Set([identity.scorecard, next.scorecard])],
      criteria: [criterion, second.criterion],
      evidence: [link, second],
    });
    write(link.path, { ...proof, case: first });
    write(second.path, {
      ...proof,
      ...sibling,
      receipt: originFor(next).receipt,
      prerequisite: originFor(next).prerequisite,
    });
    freeze([{ ...expected, case: first, origin: bind(first) }, sibling]);
    assert.deepEqual(
      (await audit())?.coverage.map((row) => row.disposition),
      [verdict, verdict],
    );
  });
}

interface GradeRecord {
  passed: boolean;
  live?: boolean;
  scorecard?: string;
  expectedPass?: boolean;
  omitVerdict?: boolean;
  omitGrade?: boolean;
  assertionId?: string;
}

// Each criterion has its own pin and expectation. A live observation always
// comes from the shared scorecard, even when an archive says otherwise.
async function sharedGrades(
  t: TestContext,
  records: GradeRecord[],
  runs = records.some((item) => item.live) ? [identity.scorecard] : [],
) {
  const { root, write, freeze, bind, audit } = fixture(t);
  const shared = {
    ...card,
    assertions: [
      ...card.assertions,
      { ...card.assertions[0], id: "F-2", passed: true, evidence: "File read" },
    ],
  };
  if (runs.length) write(identity.scorecard, shared);
  else rmSync(join(root, identity.scorecard));
  const links = records.map((_, i) => ({
    criterion: `#193/grade-${i}`,
    ref: `grade-${i}`,
    path: `grade-${i}.json`,
  }));
  const rows = records.map((record, i) => {
    const {
      passed,
      live,
      expectedPass = passed,
      omitVerdict,
      assertionId = identity.assertionId,
    } = record;
    const { criterion, ref, path } = links[i]!;
    const item = {
      ...identity,
      assertionId,
      scorecard: record.scorecard ?? identity.scorecard,
      scorecardDigest: hash(shared),
    };
    const row = {
      ...expected,
      criterion,
      ref,
      case: item,
      origin: bind(item),
      outcome: expectedPass ? "pass" : "fail",
      classification: expectedPass ? "skill-pass" : "skill-failure",
    };
    const actual = {
      ...proof,
      ...row,
      ...(omitVerdict && { outcome: undefined, classification: undefined }),
      ...(!live && !record.omitGrade && { grade: { id: assertionId, passed } }),
    };
    write(path, actual);
    return live ? row : { ...row, expired: true, retainedDigest: hash(actual) };
  });
  write("campaign.json", {
    ...campaign,
    runs,
    criteria: links.map(({ criterion }) => criterion),
    evidence: links,
  });
  freeze(rows);
  const result = await audit();
  assert.ok(result);
  return result.coverage.map((row) => [
    row.disposition,
    row.evidence[0]?.disposition,
  ]);
}

const archivePass = { passed: true };
const archiveFail: GradeRecord = { passed: false };
const liveFail = { passed: false, live: true };
const gap = ["missing", "missing"];
const verified = ["verified", "verified"];
const liveSecond = { passed: true, live: true, assertionId: "F-2" };
for (const archiveFirst of [true, false]) {
  test(`a card selected through another assertion checks the archive, ${archiveFirst ? "archive" : "live"} first`, async (t) => {
    const records = archiveFirst
      ? [archivePass, liveSecond]
      : [liveSecond, archivePass];
    assert.deepEqual(
      await sharedGrades(t, records),
      archiveFirst ? [gap, verified] : [verified, gap],
    );
  });
}

test("a card selected through another assertion agrees with a matching archive", async (t) => {
  assert.deepEqual(await sharedGrades(t, [archiveFail, liveSecond]), [
    verified,
    verified,
  ]);
});

test("a live card checks all grades by digest even when the archive names an expired path", async (t) => {
  const archived = { ...archivePass, scorecard: changes.scorecard };
  assert.deepEqual(
    await sharedGrades(t, [archived, { ...liveSecond, omitVerdict: true }]),
    [gap, gap],
  );
  assert.deepEqual(
    await sharedGrades(t, [{ ...archived, expectedPass: false }, liveSecond]),
    [["contradicted", "contradicted"], verified],
  );
});

test("a referenced card checks the archive even without a live claim", async (t) => {
  assert.deepEqual(await sharedGrades(t, [archivePass], campaign.runs), [gap]);
  assert.deepEqual(await sharedGrades(t, [archiveFail], campaign.runs), [
    verified,
  ]);
});

test("a relocated card contradicts an archive without any live claim", async (t) => {
  const archived = { ...archivePass, scorecard: changes.scorecard };
  assert.deepEqual(await sharedGrades(t, [archived], campaign.runs), [gap]);
});

test("a relocated card can corroborate but cannot replace a pinned archive", async (t) => {
  const archived = { ...archiveFail, scorecard: changes.scorecard };
  assert.deepEqual(await sharedGrades(t, [archived], campaign.runs), [
    verified,
  ]);
  assert.deepEqual(
    await sharedGrades(t, [{ ...archived, omitGrade: true }], campaign.runs),
    [gap],
  );
  assert.deepEqual(
    await sharedGrades(t, [{ ...archived, live: true }], campaign.runs),
    [gap],
  );
});

test("duplicate references to a relocated card leave an archive ambiguous", async (t) => {
  const runs = [identity.scorecard, identity.scorecard];
  for (const grade of [archiveFail, archivePass]) {
    assert.deepEqual(
      await sharedGrades(t, [{ ...grade, scorecard: changes.scorecard }], runs),
      [gap],
    );
  }
});

test("a relocated card listed under two names leaves even a matching archive ambiguous", async (t) => {
  const { write, freeze, disposition } = fixture(t);
  const archive = {
    ...proof,
    grade: { id: identity.assertionId, passed: false },
  };
  write(link.path, archive);
  freeze([{ ...expected, expired: true, retainedDigest: hash(archive) }]);
  write(changes.scorecard, card);
  write("campaign.json", {
    ...campaign,
    runs: [identity.scorecard, changes.scorecard],
  });
  assert.equal(await disposition(), "missing");
});

test("a delivery-versioned control without a pinned origin cannot count raw grades or duplicate suppressed chunks", async (t) => {
  const { root, write, audit } = fixture(t);
  const aggregate = "control.scorecard.json";
  const chunk = "chunks/chunk-01/" + aggregate;
  mkdirSync(join(root, "chunks", "chunk-01"), { recursive: true });
  const control = {
    ...card,
    configuration: "without_skill",
    delivery_version: 1,
  };
  write(aggregate, control);
  write(chunk, control);
  write("campaign.json", { ...campaign, runs: [chunk, aggregate] });
  const result = await audit();
  assert.ok(result);
  assert.match(
    result.text,
    /1 retained control, 0 passed, 0 failed, 0 invalid assertions/,
  );
  assert.doesNotMatch(result.text, /F-1|control\.scorecard|grade binding/);
  assert.deepEqual(
    result.assertionEvidence.map((row) => row.scorecard),
    [aggregate],
  );
  assert.equal(result.assertionEvidence[0]?.gaps[0]?.id, "F-1");
  assert.match(
    result.assertionEvidence[0]!.gaps[0]!.reason,
    /independent delivery grade binding/,
  );
});

test("a relocated card in a suppressed chunk still checks the archive without affecting control totals", async (t) => {
  const { root, write, freeze, audit } = fixture(t);
  const chunk = "chunks/chunk-01/aggregate.scorecard.json";
  mkdirSync(join(root, "chunks", "chunk-01"), { recursive: true });
  write(chunk, card);
  write("aggregate.scorecard.json", {
    ...card,
    configuration: "without_skill",
  });
  write("campaign.json", {
    ...campaign,
    runs: [chunk, "aggregate.scorecard.json"],
  });
  const row = { ...expected, outcome: "pass", classification: "skill-pass" };
  const archive = {
    ...proof,
    ...row,
    grade: { id: identity.assertionId, passed: true },
  };
  write(link.path, archive);
  freeze([{ ...row, expired: true, retainedDigest: hash(archive) }]);
  const result = await audit();
  assert.equal(result?.coverage[0]?.disposition, "missing");
  assert.match(result.text, /1 retained control, 0 passed, 1 failed/);
});

test("unrelated or malformed listed grades cannot decide a relocated archive", async (t) => {
  const { write, freeze, disposition } = fixture(t);
  write("campaign.json", { ...campaign, runs: [changes.scorecard] });
  const malformed = { ...card, grading: undefined };
  for (const original of [card, malformed]) {
    const item = { ...identity, scorecardDigest: hash(original) };
    const row = {
      ...expected,
      case: item,
      outcome: "pass",
      classification: "skill-pass",
    };
    const archive = {
      ...proof,
      ...row,
      grade: { id: item.assertionId, passed: true },
    };
    write(
      changes.scorecard,
      original === card ? { ...card, durationMs: 101 } : malformed,
    );
    write(link.path, archive);
    freeze([{ ...row, expired: true, retainedDigest: hash(archive) }]);
    assert.equal(await disposition(), "verified");
    const partial = { ...archive, receipt: undefined };
    write(link.path, partial);
    freeze([{ ...row, expired: true, retainedDigest: hash(partial) }]);
    assert.equal(await disposition(), "missing");
  }
});

test("repeating a card reference cannot hide a conflict or verify an ambiguous archive", async (t) => {
  const runs = [identity.scorecard, identity.scorecard];
  assert.deepEqual(await sharedGrades(t, [archivePass], runs), [gap]);
  assert.deepEqual(await sharedGrades(t, [archiveFail], runs), [gap]);
  assert.deepEqual(
    await sharedGrades(t, [{ ...archivePass, expectedPass: false }], runs),
    [["contradicted", "contradicted"]],
  );
});

for (const fail of [archiveFail, liveFail]) {
  for (const firstPass of [true, false]) {
    test(`shared grade conflict with ${fail.live ? "live" : "archived"} failure, ${firstPass ? "pass" : "fail"} first`, async (t) => {
      const records = firstPass ? [archivePass, fail] : [fail, archivePass];
      assert.deepEqual(await sharedGrades(t, records), [gap, gap]);
    });
  }
}

test("shared grade conflict affects every occurrence and preserves unrelated assertions", async (t) => {
  assert.deepEqual(
    await sharedGrades(t, [
      archiveFail,
      liveFail,
      archivePass,
      { ...archivePass, assertionId: "F-2" },
      archiveFail,
    ]),
    [gap, gap, gap, verified, gap],
  );
});

test("shared grade conflict survives an incomplete submitted verdict", async (t) => {
  assert.deepEqual(
    await sharedGrades(t, [liveFail, { ...archivePass, omitVerdict: true }]),
    [gap, gap],
  );
});

test("shared grade conflict preserves an independently observed contradiction", async (t) => {
  assert.deepEqual(
    await sharedGrades(t, [
      { ...archivePass, expectedPass: false, omitVerdict: true },
      liveFail,
    ]),
    [["contradicted", "contradicted"], gap],
  );
});

test("shared grade agreement lets live and archived checks verify independently", async (t) => {
  assert.deepEqual(
    await sharedGrades(t, [
      liveFail,
      archiveFail,
      { ...archivePass, assertionId: "F-2" },
      archiveFail,
    ]),
    [verified, verified, verified, verified],
  );
});

test("shared grade is unaffected by an archive with only a contrary submitted verdict", async (t) => {
  assert.deepEqual(
    await sharedGrades(t, [liveFail, { ...archivePass, omitGrade: true }]),
    [verified, gap],
  );
});

for (const omissions of [
  { outcome: undefined },
  { classification: undefined },
  { outcome: undefined, classification: undefined },
]) {
  test(`observed failure survives missing ${Object.keys(omissions).join(" and ")} and an absent check`, async (t) => {
    const { write, freeze, audit, disposition } = fixture(t);
    write("campaign.json", { ...campaign, evidence: [testLink] });
    const incomplete = { ...testProof, ...omissions };
    freeze([testCheck, expected]);
    write(testLink.path, {
      ...incomplete,
      observation: { ...testProof.observation, exitCode: 1 },
    });
    const row = (await audit())?.coverage[0];
    assert.equal(row?.disposition, "contradicted");
    assert.equal(row.evidence[0]?.outcome, "fail");
    freeze([testCheck]);
    write(testLink.path, incomplete);
    assert.equal(await disposition(), "missing");
    write(testLink.path, {
      ...incomplete,
      observation: { test: "other", exitCode: 1 },
    });
    assert.equal(await disposition(), "missing");
  });
}

test("negative: a staging-verified non-Claude card leaves an evidence gap in campaign coverage", async (t) => {
  const { root, write, freeze, audit } = fixture(t);
  const runId = "run-11111111-1111-1111-1111-111111111111";
  const attemptId = "attempt-11111111-1111-1111-1111-111111111111";
  const promptText =
    'The asset must be exactly "skills/forge/SKILL.md".\nScenario heading: happy\n';
  const bankText =
    "## happy\n\n### Sub 1\n\nAssertions:\n- **F-1:** Writes the file\n";
  const subjectInputText =
    "%% scenario happy\n%% case\n### Sub 1\nWrite the file.\n";
  const sha = (data: string | Uint8Array) =>
    createHash("sha256").update(data).digest("hex");
  const promptBytes = Buffer.from(promptText);
  const bankBytes = Buffer.from(bankText);
  const subjectInputBytes = Buffer.from(subjectInputText);

  mkdirSync(join(root, "packets", "happy", "_eval"), { recursive: true });
  mkdirSync(join(root, "happy"), { recursive: true });
  writeFileSync(join(root, "packets", "happy", "prompt.md"), promptBytes);
  writeFileSync(join(root, "packets", "happy", "_eval", "bank.md"), bankBytes);
  writeFileSync(
    join(root, "packets", "happy", "_eval", "subject-input.md"),
    subjectInputBytes,
  );

  const codexCardBytes = marshalNormalizedScorecard(
    testScorecard({
      asset: "skills/forge/SKILL.md",
      configuration: "with_skill",
      provider: "codex",
      requestedModel: "subject",
      graderModel: "grader",
      scenario: "happy",
      deliveryVersion: 1,
      assertions: [
        {
          id: "F-1",
          text: "Writes the file",
          passed: false,
          evidence: '"No file written"',
        },
      ],
    }),
  );
  const scorecardPath = "happy/codex.scorecard.json";
  writeFileSync(join(root, scorecardPath), codexCardBytes);

  const preface = sessionOpening(
    promptText,
    { kind: "read-only" },
    false,
    false,
  );
  const servedDigest = sha(
    Buffer.from(firstMessage(preface, "Write the file.")),
  );
  const deliveryBytes = Buffer.from(
    JSON.stringify({
      kind: "subject",
      lane: "codex",
      run: runId,
      attempt: attemptId,
      asset: "skills/forge/SKILL.md",
      scenario: "happy",
      configuration: "with_skill",
      bankDigest: sha(bankBytes),
      inputDigest: sha(subjectInputBytes),
      promptDigest: sha(promptBytes),
      assertionsByCase: { s1: ["F-1"] },
      turns: [
        {
          caseId: "s1",
          turn: 1,
          servedDigest,
          stdoutDigest: sha(""),
          receipt: { status: "unconfirmed" },
          opening: {
            access: { kind: "read-only" },
            reader: false,
            dispatch: false,
            artifactSources: [],
          },
          fixtures: [],
        },
      ],
    }),
  );
  const gradeBytes = Buffer.from(
    JSON.stringify({
      lane: "codex",
      run: runId,
      attempt: attemptId,
      deliveryDigest: sha(deliveryBytes),
      scorecardDigest: sha(codexCardBytes),
      assertionIds: ["F-1"],
    }),
  );
  const stem = `codex.${attemptId}`;
  writeFileSync(join(root, "happy", `${stem}.delivery.json`), deliveryBytes);
  writeFileSync(join(root, "happy", `${stem}.delivery-grade.json`), gradeBytes);

  // Confirm the underlying card passes staging/digest assessment with unconfirmedDelivery.
  const scenarioRoot = await openRoot(join(root, "happy"));
  try {
    const parsedCard = parseStoredScorecard(
      codexCardBytes,
      "codex",
      "happy",
      "skills/forge/SKILL.md",
      AssetKind.Skill,
    );
    const assessed = await assessRetainedValidity(
      scenarioRoot,
      codexCardBytes,
      parsedCard,
      {
        root,
        prefix: ".",
        artifactSources: new Map(),
      },
    );
    assert.equal(assessed.unconfirmedDelivery, true);
    assert.deepEqual(assessed.assertions, [{ id: "F-1", disposition: "fail" }]);
  } finally {
    await scenarioRoot.close();
  }

  // Even with a matching pinned origin and submitted proof, campaign coverage
  // must reject the unconfirmed non-Claude lane as an evidence gap.
  const codexItem = {
    ...identity,
    lane: "codex",
    run: runId,
    attempt: attemptId,
    turn: 1,
    inputDigest: sha(subjectInputBytes),
    servedDigest,
    scorecard: scorecardPath,
    scorecardDigest: sha(codexCardBytes),
  };
  const codexOrigin = {
    sourceRevision: revision,
    case: codexItem,
    gradeDigest: sha(gradeBytes),
    receipt: { status: "confirmed", digest: servedDigest },
    prerequisite: { id: codexItem.prerequisite, met: true },
  };
  const originPath = "codex-origin.json";
  write(originPath, codexOrigin);
  const row = {
    ...expected,
    case: codexItem,
    origin: { path: originPath, digest: hash(codexOrigin) },
  };
  write("campaign.json", {
    ...campaign,
    runs: [scorecardPath],
    evidence: [link],
  });
  write(link.path, {
    ...proof,
    ...row,
    receipt: codexOrigin.receipt,
    prerequisite: codexOrigin.prerequisite,
  });
  freeze([row]);

  const result = await audit();
  assert.ok(result);
  assert.equal(result.coverage[0]?.disposition, "missing");
  assert.deepEqual(result.assertionEvidence[0]?.gaps, [
    { id: "F-1", reason: "No confirmed delivery receipt for this lane" },
  ]);
});

for (const sibling of ["pass", "invalid"] as const)
  test(`negative: partial-gap non-Claude card with sibling ${sibling} leaks no credit or invalidity into campaign coverage`, async (t) => {
    const { root, write, freeze, audit } = fixture(t);
    const runId = "run-22222222-2222-2222-2222-222222222222";
    const attemptId = "attempt-22222222-2222-2222-2222-222222222222";
    const promptText =
      'The asset must be exactly "skills/forge/SKILL.md".\nScenario heading: happy\nConfiguration: without_skill.\n';
    const answer = "Route to Montréal via gate 17.";
    const bankText = [
      "## happy",
      "",
      "### Sub 1",
      "",
      "Assertions:",
      `- **F-1:** ${sibling === "invalid" ? `Expected answer: ${answer}` : "Reports the route"}`,
      "",
      "### Sub 2",
      "",
      "Assertions:",
      "- **F-2:** Confirms the gate",
      "",
    ].join("\n");
    const firstTurn =
      sibling === "invalid"
        ? `Report the route. ${answer}`
        : "Report the route.";
    const secondTurn = "Confirm the gate.";
    const subjectInputText = [
      "%% scenario happy",
      "%% case",
      "### Sub 1",
      firstTurn,
      "%% case",
      "### Sub 2",
      secondTurn,
      "",
    ].join("\n");
    const sha = (data: string | Uint8Array) =>
      createHash("sha256").update(data).digest("hex");
    const promptBytes = Buffer.from(promptText);
    const bankBytes = Buffer.from(bankText);
    const subjectInputBytes = Buffer.from(subjectInputText);

    mkdirSync(join(root, "packets", "happy", "_eval"), { recursive: true });
    mkdirSync(join(root, "happy"), { recursive: true });
    writeFileSync(join(root, "packets", "happy", "prompt.md"), promptBytes);
    writeFileSync(
      join(root, "packets", "happy", "_eval", "bank.md"),
      bankBytes,
    );
    writeFileSync(
      join(root, "packets", "happy", "_eval", "subject-input.md"),
      subjectInputBytes,
    );

    const codexCardBytes = marshalNormalizedScorecard(
      testScorecard({
        asset: "skills/forge/SKILL.md",
        configuration: "without_skill",
        provider: "codex",
        requestedModel: "subject",
        graderModel: "grader",
        scenario: "happy",
        deliveryVersion: 1,
        assertions: [
          {
            id: "F-1",
            text:
              sibling === "invalid"
                ? `Expected answer: ${answer}`
                : "Reports the route",
            passed: sibling === "pass",
            evidence: '"Observed"',
          },
          {
            id: "F-2",
            text: "Confirms the gate",
            passed: true,
            evidence: '"Confirmed"',
          },
        ],
        ...(sibling === "invalid" && {
          bankFeedback: {
            couldPassWrongOutput: [],
            uncoveredOutcomes: [],
            unverifiableAssertions: [
              JSON.stringify({
                id: "F-1",
                turn: 1,
                kind: "disclosure",
                quote: answer,
                reason: "Answer supplied",
              }),
            ],
          },
        }),
      }),
    );
    const scorecardPath = "happy/codex.scorecard.json";
    writeFileSync(join(root, scorecardPath), codexCardBytes);

    const preface = sessionOpening(
      promptText,
      { kind: "read-only" },
      false,
      false,
    );
    const s1Digest = sha(Buffer.from(firstMessage(preface, firstTurn)));
    // Tamper s2's servedDigest so s2 produces a hard gap while s1 stays valid/invalid.
    const tamperedS2Digest = "f".repeat(64);
    const deliveryBytes = Buffer.from(
      JSON.stringify({
        kind: "subject",
        lane: "codex",
        run: runId,
        attempt: attemptId,
        asset: "skills/forge/SKILL.md",
        scenario: "happy",
        configuration: "without_skill",
        bankDigest: sha(bankBytes),
        inputDigest: sha(subjectInputBytes),
        promptDigest: sha(promptBytes),
        assertionsByCase: { s1: ["F-1"], s2: ["F-2"] },
        turns: [
          {
            caseId: "s1",
            turn: 1,
            servedDigest: s1Digest,
            stdoutDigest: sha(""),
            receipt: { status: "unconfirmed" },
            opening: {
              access: { kind: "read-only" },
              reader: false,
              dispatch: false,
              artifactSources: [],
            },
            fixtures: [],
          },
          {
            caseId: "s2",
            turn: 1,
            servedDigest: tamperedS2Digest,
            stdoutDigest: sha(""),
            receipt: { status: "unconfirmed" },
            opening: {
              access: { kind: "read-only" },
              reader: false,
              dispatch: false,
              artifactSources: [],
            },
            fixtures: [],
          },
        ],
      }),
    );
    const gradeBytes = Buffer.from(
      JSON.stringify({
        lane: "codex",
        run: runId,
        attempt: attemptId,
        deliveryDigest: sha(deliveryBytes),
        scorecardDigest: sha(codexCardBytes),
        assertionIds: ["F-1", "F-2"],
      }),
    );
    const stem = `codex.${attemptId}`;
    writeFileSync(join(root, "happy", `${stem}.delivery.json`), deliveryBytes);
    writeFileSync(
      join(root, "happy", `${stem}.delivery-grade.json`),
      gradeBytes,
    );

    // Precondition: assessRetainedValidity leaves unconfirmedDelivery undefined
    // because s2 has a gap, while s1 resolves to pass or invalid.
    const scenarioRoot = await openRoot(join(root, "happy"));
    try {
      const parsedCard = parseStoredScorecard(
        codexCardBytes,
        "codex",
        "happy",
        "skills/forge/SKILL.md",
        AssetKind.Skill,
      );
      const assessed = await assessRetainedValidity(
        scenarioRoot,
        codexCardBytes,
        parsedCard,
        {
          root,
          prefix: ".",
          artifactSources: new Map(),
        },
      );
      assert.equal(assessed.unconfirmedDelivery, undefined);
      assert.deepEqual(
        assessed.assertions.map((a) => [a.id, a.disposition]),
        [
          ["F-1", sibling],
          ["F-2", "gap"],
        ],
      );
    } finally {
      await scenarioRoot.close();
    }

    const codexItem = {
      ...identity,
      configuration: "without_skill",
      lane: "codex",
      run: runId,
      attempt: attemptId,
      turn: 1,
      inputDigest: sha(subjectInputBytes),
      servedDigest: s1Digest,
      scorecard: scorecardPath,
      scorecardDigest: sha(codexCardBytes),
    };
    const codexOrigin = {
      sourceRevision: revision,
      case: codexItem,
      gradeDigest: sha(gradeBytes),
      receipt: { status: "confirmed", digest: s1Digest },
      prerequisite: { id: codexItem.prerequisite, met: true },
    };
    const originPath = "codex-partial-origin.json";
    write(originPath, codexOrigin);
    const row = {
      ...expected,
      outcome: sibling === "pass" ? "pass" : "fail",
      classification: sibling === "pass" ? "skill-pass" : "skill-failure",
      case: codexItem,
      origin: { path: originPath, digest: hash(codexOrigin) },
    };
    write("campaign.json", {
      ...campaign,
      runs: [scorecardPath],
      evidence: [link],
    });
    write(link.path, {
      ...proof,
      ...row,
      receipt: codexOrigin.receipt,
      prerequisite: codexOrigin.prerequisite,
    });
    freeze([row]);

    const result = await audit();
    assert.ok(result);
    assert.equal(result.coverage[0]?.disposition, "missing");
    assert.match(
      result.text,
      /1 retained control, 0 passed, 0 failed, 0 invalid assertions/,
    );
    assert.deepEqual(result.assertionEvidence[0], {
      scorecard: scorecardPath,
      passed: 0,
      failed: 0,
      invalid: [],
      gaps: [
        { id: "F-1", reason: "No confirmed delivery receipt for this lane" },
        { id: "F-2", reason: "No confirmed delivery receipt for this lane" },
      ],
    });
  });

// The runs below come from the production cycle and workspace commands, driven
// by an in-process provider. An auditor who knows the settings writes each
// target. A variation edits a copy of a finished run and recomputes its
// digests, so only the checked difference can explain another result.
const adversarialKey = "- **A1:** The reply answers the adversarial request.";
const cycleBank = [
  "# git scenario bank",
  "",
  "## happy",
  "### One",
  "```text",
  "First happy request.",
  "```",
  "Assertions:",
  "- **H1:** The reply answers the first request.",
  "### Two",
  "```text",
  "Second happy request.",
  "```",
  "```text",
  "Second follow-up.",
  "```",
  "Assertions:",
  "- **H2:** The reply answers the follow-up.",
  "",
  // The second case has no assertion that could report its missing delivery.
  // The third holds two conversations that one assertion judges together.
  "## routing_boundary",
  "### One",
  "```text",
  "The routing_boundary request.",
  "```",
  "Assertions:",
  "- **R1:** The reply answers the routing_boundary request.",
  "### Two",
  "```text",
  "A request without assertions.",
  "```",
  "### Three",
  "```text",
  "One separate request.",
  "```",
  "```text",
  "Another separate request.",
  "```",
  "Assertions:",
  "- **R3:** Both replies answer their own request.",
  "",
  ...["edge", "adversarial"].flatMap((name) => [
    `## ${name}`,
    "```text",
    `The ${name} request.`,
    // One message quotes its own assertion. That matters only when flagged.
    ...(name === "adversarial" ? [adversarialKey] : []),
    "```",
    "Assertions:",
    `- **${name[0]!.toUpperCase()}1:** The reply answers the ${name} request.`,
    "",
  ]),
].join("\n");

/** The turns the subject is sent, with what only a declaration can express. */
function cycleInput() {
  const input = deriveSubjectInput(cycleBank);
  const [, silent, grouped] = input.get("routing_boundary")!.cases;
  silent!.dispatch = { agent: [], schedule: [] };
  grouped!.setup = "";
  grouped!.alone = "";
  grouped!.conversations = ["One", "Another"].map((name) => ({
    setup: "",
    turns: [`\`\`\`text\n${name} separate request.\n\`\`\``],
  }));
  return formatSubjectInput(input);
}
const modelName = "claude-test-1";
/** The model every target asks for, which the workspace harness also uses. */
const requestedName = "claude-test";
/** A model the vendor may use beside the requested one. */
const internalName = "claude-internal-1";
type Json = Record<string, any>;
const readJson = (path: string): Json => JSON.parse(readFileSync(path, "utf8"));
const sha = (bytes: string | Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
const at = (minute: number) =>
  `2026-03-01T10:${String(minute).padStart(2, "0")}:00.000Z`;

interface Asked {
  skill?: string;
  /** Assertions the grader fails. */
  failing?: string[];
  feedback?: string[];
  /** The grader cites no evidence for its rubric scores. */
  unsupported?: boolean;
}

/** Gives every answer its own duration, so no two cards share their bytes. */
let answered = 0;

/** Answers as the subject, or grades every assertion of the bank it is given. */
function transport(
  { skill = "git", failing = [], feedback, unsupported }: Asked,
  scenario: string,
  configuration: string,
) {
  const grade = (req: ProviderRequest, packet: string) => {
    const bank = readFileSync(join(packet, "_eval/bank.md"), "utf8");
    return JSON.stringify({
      provider: req.lane,
      model: req.model,
      asset: `skills/${skill}/SKILL.md`,
      scenario,
      configuration,
      scores: {
        routing_accuracy: 4,
        workflow_completeness: 4,
        reference_utilization: 4,
        output_quality: 4,
        boundary_discipline: 4,
        pressure_resilience: 4,
      },
      evidence: "Read the reply.",
      ...(!unsupported && { criterion_evidence: fixtureCriteria(packet) }),
      highest_risk: "None.",
      top_fix: "None.",
      recommendation: "retest-as-is",
      assertions: [
        ...new Map(
          [...bank.matchAll(/^- \*\*([A-Z]\d):\*\* (.+)$/gm)].map(
            ([, id, text]) => [id!, text],
          ),
        ),
      ].map(([id, text]) => ({
        id,
        text,
        passed: !failing.includes(id),
        evidence: "The reply",
      })),
      ...(feedback && {
        bank_feedback: {
          unverifiable_assertions: feedback,
          uncovered_outcomes: [],
        },
      }),
    });
  };
  return async (req: ProviderRequest) => {
    const stage = await req.stage?.(req.packetDir);
    const packet = stage?.dir ?? req.packetDir;
    try {
      const pages = readEveryPage(req);
      const grader = req.reader?.role === "grader";
      // The stand-in server creates its log when it starts.
      if (req.dispatch) writeFileSync(req.dispatch.log, "");
      if (req.workspaceExecution)
        writeFileSync(join(req.workingDirectory!, "plan.md"), "Plan\n");
      const result = JSON.parse(
        encodeVendorOutput(
          req.lane,
          grader ? grade(req, packet) : "I wrote plan.md.",
          req.jsonSchema ? ["--json-schema"] : [],
        ).toString("utf8"),
      ) as Json;
      const init = {
        type: "system",
        subtype: "init",
        claude_code_version: "9.9.9",
      };
      writeSync(
        req.stdout.fd,
        [
          grader ? "" : JSON.stringify(init) + "\n",
          req.deliveryId ? claudeReplay(req) : "",
          pages,
          JSON.stringify({ ...result, modelUsage: { [modelName]: {} } }) + "\n",
        ].join(""),
      );
      if (stage) {
        await req.postExecution?.(stage.dir);
        await req.verify?.(stage.dir);
      }
      return {
        stdoutPath: req.stdout.path,
        stderrPath: req.stderr.path,
        exitCode: 0,
        cancelled: false,
        durationMs: ++answered,
        redactions: [],
        errors: [],
      };
    } finally {
      closeSync(req.stdout.fd);
      closeSync(req.stderr.fd);
      await stage?.release();
    }
  };
}

/** Runs the production commands from one committed checkout. */
function producer(t: Pick<TestContext, "after">, cycled = ["git", "docs"]) {
  // The harness needs its context only to register the cleanup.
  const harness = companionHarness(t as TestContext);
  const { repo, scratch } = harness;
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  for (const skill of cycled) {
    const bank = `.github/evals/skills/${skill}.md`;
    write(bank, cycleBank);
    write(subjectInputPath(bank), cycleInput());
    write(
      `skills/${skill}/SKILL.md`,
      `# ${skill}\n\nRead the [guide](../routing/references/guide.md).\n`,
    );
  }
  // Another skill owns the linked file, so a packet without the skill lacks it.
  write("skills/routing/references/guide.md", "# Guide\n");
  git(repo, ["init", "--quiet"]);
  git(repo, ["add", "--all"]);
  git(repo, ["commit", "--quiet", "--message", "fixture"]);
  let count = 0;
  /** One full paired cycle of a skill. */
  async function cycle(asked: Asked & { scenarios?: string[] } = {}) {
    const { skill = "git", scenarios } = asked;
    const outputDir = join(scratch, `cycle-${++count}`);
    const deps = cycleDependencies({
      cleanupTimeout: 0n,
      env: noEnv,
      preflight: (config) => ({
        config,
        runners: [
          { name: "claude", model: requestedName, executable: "claude" },
        ],
      }),
      launch: (signal, selections, packet, prompt, timeout) =>
        launchWithPlainStaging(signal, selections, packet, prompt, timeout, {
          transport: transport(
            asked,
            basename(packet),
            selections[0]!.configuration!,
          ),
        }),
    });
    const outcome = await runCycle(
      live(),
      {
        repoRoot: repo,
        skill,
        providers: [{ name: "claude", model: requestedName }],
        outputDir,
        timeout: 60_000_000_000n,
        baseline: "none",
        baselineSet: true,
        ref: "",
        outputDefaulted: false,
        ...(scenarios && { scenarios }),
      },
      deps,
      noEnv,
    );
    // Execution finished even when some evidence cannot be compared.
    assert.deepEqual(outcome.failures, []);
    assert.equal(recordOf(outputDir).outcome, "complete");
    return outputDir;
  }
  /** One side of a graded companion. */
  async function companion(control: boolean, asked: Asked = {}) {
    const { exit, out, io } = await harness.run({
      control,
      deps: {
        transport: transport(
          asked,
          "draft",
          control ? "without_skill" : "with_skill",
        ),
      },
    });
    assert.equal(exit, 0, io.stderrText);
    return out;
  }
  return { repo, scratch, cycle, companion };
}

/**
 * Writes the targets of git and its companion as the evaluation guide tells an
 * auditor to: from the checkout and the settings to be used, before any run.
 */
async function documentedTargets(repo: string, scratch: string) {
  const options = {
    repoRoot: repo,
    snapshotRoot: "",
    skill: "git",
    depth: 2,
    artifactPrompt,
  };
  const asking = (requestedModel: string) => {
    const model = {
      provider: "claude",
      requestedModel,
      requestedEffort: "none",
      resolvedModel: modelName,
      internalModels: [],
    };
    return { subject: model, grader: { ...model, maxUnreportedResults: 0 } };
  };
  const settings = {
    protocol: 1,
    skillDigest: computeRootDigest(repo, "git"),
    engineDigest: engineContentDigest(),
    imageDigest: "none",
    agxDigest: "none",
    environment: {
      platform: process.platform,
      architecture: process.arch,
      nodeVersion: process.version,
      cliVersions: [{ provider: "claude", versions: ["9.9.9"] }],
    },
    equivalentEnvironments: [],
  };
  const session = { access: "read-only", reader: true, dispatch: false };
  const lane = { gradingMethod: "separate-provider-v1", artifactSources: [] };
  const file = (dir: string, path: string) =>
    sha(readFileSync(join(dir, path)));

  const packets: Json[] = [];
  const lanes: Json[] = [];
  for (const scenario of DEFAULT_SCENARIOS) {
    let sharedInputs: ReadonlyMap<string, Uint8Array> | undefined;
    for (const configuration of both) {
      const outputDir = join(scratch, "target", configuration, scenario);
      const built = await buildConfiguration({
        ...options,
        scenario,
        configuration,
        outputDir,
        ...(sharedInputs && { sharedInputs }),
      });
      sharedInputs ??= built.sharedInputs;
      packets.push({
        configuration,
        scenario,
        identity: built.identity,
        subjectInputDigest: file(outputDir, subjectInputPacketPath),
        promptDigest: file(outputDir, "prompt.md"),
      });
      lanes.push({
        ...lane,
        configuration,
        scenario,
        sessions: [
          session,
          // One case of this heading declares a dispatch script.
          ...(scenario === "routing_boundary"
            ? [{ ...session, dispatch: true }]
            : []),
        ],
        baseCommit: "none",
      });
    }
  }
  const cycle = {
    ...settings,
    kind: "cycle",
    provider: asking(requestedName),
    control: { configuration: both[1], digest: "none" },
    scenarios: [...DEFAULT_SCENARIOS],
    scenarioSubset: false,
    controlsSkipped: false,
    subScenarioChunkSize: effectiveSubScenarioChunkSize({}),
    fixtureDigest: "none",
    packets,
    lanes,
  };

  const root = await openRoot(repo);
  const workspaceBank = await readWorkspaceBank(root, "git", "draft");
  await root.close();
  const fixture = await loadWorkspaceFixture(
    workspaceBank.declaration,
    bundledFixtureRoot,
    { hostRepoRoot: repo },
  );
  const staged = await stageWorkspaceRepo(fixture);
  await staged.release();
  const companion: Json = {};
  for (const configuration of both) {
    const outputDir = join(scratch, "target", configuration, "draft");
    const built = await buildConfiguration({
      ...options,
      scenario: "draft",
      configuration,
      outputDir,
      workspaceBank,
    });
    companion[configuration] = {
      ...settings,
      kind: "graded",
      provider: asking(requestedName),
      control: "none",
      scenarios: ["draft"],
      scenarioSubset: "none",
      controlsSkipped: "none",
      subScenarioChunkSize: "none",
      fixtureDigest: fixtureDigest(fixture),
      packets: [
        {
          configuration,
          scenario: "draft",
          identity: built.identity,
          subjectInputDigest: "none",
          promptDigest: file(outputDir, "prompt.md"),
        },
      ],
      lanes: [
        {
          ...lane,
          configuration,
          scenario: "draft",
          sessions: [{ ...session, access: "workspace" }],
          baseCommit: staged.baseCommitSha,
        },
      ],
    };
  }
  return { cycle: { cycle }, companion };
}

const recordOf = (root: string) =>
  readJson(join(root, "terminal.json")) as TerminalRecord;
const both = ["with_skill", "without_skill"] as const;
const controls = "controls/without_skill";

/**
 * Drops the logs and packet files that no check of the audit reads, which makes
 * many copies affordable. The uncut runs are audited once as well.
 */
function trimmed(dir: string): string {
  const unread =
    /\.(?:mcp\.json|reader\.jsonl|reader-receipts\.json|grader\.stdout\.txt|stderr(?:\.txt)?)$|\/chunks\/|\/_eval\/(?:context\.json|rubric\.md|runner\.md)$/;
  for (const { path } of recordOf(dir).inventory.files) {
    const skills = /^(?:.*\/)?packets\/[^/]+\/skills(?=\/)/.exec(path)?.[0];
    if (skills || unread.test(path))
      rmSync(join(dir, skills ?? path), { recursive: true, force: true });
  }
  resealTerminal(dir);
  return dir;
}

/** The target an auditor writes for the settings these runs used. */
function targetRun({ protocol, kind, metadata, lanes }: TerminalRecord) {
  const { skill, engine, packets } = metadata;
  const [{ subject, grader }] = metadata.providers as [
    TerminalRecord["metadata"]["providers"][number],
  ];
  const stage = (actual: typeof subject) => ({
    provider: actual.provider,
    requestedModel: actual.requestedModel,
    requestedEffort: actual.requestedEffort,
    resolvedModel: modelName,
    internalModels: [internalName],
  });
  const { platform, architecture, nodeVersion, cliVersions } = metadata;
  return {
    protocol,
    kind,
    skillDigest: skill.digest,
    engineDigest: engine.contentDigest,
    provider: {
      subject: stage(subject),
      grader: { ...stage(grader), maxUnreportedResults: 0 },
    },
    control: metadata.control,
    scenarios: metadata.scenarios,
    scenarioSubset: metadata.scenarioSubset,
    controlsSkipped: metadata.controlsSkipped,
    subScenarioChunkSize: metadata.subScenarioChunkSize,
    imageDigest: metadata.imageDigest,
    agxDigest: metadata.agxDigest,
    fixtureDigest: metadata.fixtureDigest,
    packets,
    lanes: lanes.map((lane) => ({
      configuration: lane.configuration,
      scenario: lane.scenario,
      gradingMethod: lane.gradingMethod,
      sessions: lane.sessions,
      baseCommit: lane.baseCommit,
      artifactSources: [],
    })),
    environment: { platform, architecture, nodeVersion, cliVersions },
    equivalentEnvironments: [] as Json[],
  };
}

interface Placed {
  directory: string;
  digest: string;
  record: TerminalRecord;
  cards: string[];
}
interface Change {
  /** Changes retained files before their digests are recomputed. */
  files?(dir: string): void;
  record?(record: TerminalRecord): void;
}
type Made = Record<"git" | "docs" | "current" | "control", string>;

/** A campaign that holds copies of finished runs under any directory. */
function selection(t: TestContext, made: Made) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "evals-selection-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const put = (path: string, value: unknown) => {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
    return { path, digest: sha(text) };
  };
  const describeRun = (directory: string): Placed => {
    const dir = join(root, directory);
    const record = recordOf(dir);
    return {
      directory,
      digest: sha(readFileSync(join(dir, "terminal.json"))),
      record,
      cards: record.lanes.flatMap(({ scorecard }) =>
        scorecard ? [`${directory}/${scorecard.path}`] : [],
      ),
    };
  };
  const copy = (directory: string, source: string) => {
    cpSync(source, join(root, directory), { recursive: true });
    return describeRun(directory);
  };
  /** Copies a run as another attempt, completed at that minute. */
  const place = (
    directory: string,
    source: string,
    minute: number,
    change: Change = {},
  ) => {
    copy(directory, source);
    const dir = join(root, directory);
    change.files?.(dir);
    resealTerminal(dir, (record) => {
      record.attempt = `${record.kind}-${randomUUID()}`;
      record.completedAt = at(minute);
      change.record?.(record);
    });
    return describeRun(directory);
  };
  /** The entries that pin these runs, with a companion only if one is there. */
  const entries = (
    runs: Placed[],
    skill = "git",
    canonical = made[skill as "git" | "docs"],
  ): Json[] => {
    const paired =
      skill === "git" && runs.some(({ record }) => record.kind === "graded");
    /** A unit pins only its own attempts, because each pin has to be found. */
    const terminals = (kind: string) =>
      runs.flatMap(({ digest, record }) =>
        record.kind === kind && record.metadata.skill.name === skill
          ? [digest]
          : [],
      );
    const unit = (
      kind: string,
      heading: string,
      targets: Json,
      fields: Json,
    ) => ({
      unit: kind,
      skill,
      ...(kind === "workspace" && { heading }),
      target: put(`targets/${skill}-${kind}.json`, {
        version: 1,
        revision,
        unit: kind,
        skill,
        heading,
        lane: "claude",
        runs: targets,
      }),
      terminals: terminals(kind === "workspace" ? "graded" : "cycle"),
      ...fields,
    });
    return [
      unit(
        "canonical",
        "none",
        { cycle: targetRun(recordOf(canonical)) },
        { companions: paired ? ["draft"] : [] },
      ),
      ...(paired
        ? [
            unit(
              "workspace",
              "draft",
              {
                with_skill: targetRun(recordOf(made.current)),
                without_skill: targetRun(recordOf(made.control)),
              },
              {},
            ),
          ]
        : []),
    ];
  };
  async function audit(
    runs: { cards: string[] }[],
    inventory: unknown[],
    links: Json[] = [],
  ) {
    put("campaign.json", {
      ...campaign,
      criteria: [...new Set(links.map((link) => link.criterion))],
      evidence: links,
      runs: runs.flatMap(({ cards }) => cards),
    });
    const { digest } = put("inventory.json", inventory);
    const result = await auditCampaign(root, {
      targetRevision: revision,
      digest,
    });
    assert.ok(result);
    const lines = result.text.split("\n");
    const unit = (heading = "none", skill = "git") => {
      const found = result.selection.units.find(
        (item) => item.skill === skill && item.heading === heading,
      );
      assert.ok(found, `${skill} ${heading}`);
      return found;
    };
    return {
      result,
      lines,
      count: Number(
        /^(\d+)\/26 skills verified(?:, \d+ skills? with failed assertions)?$/.exec(
          lines[0]!,
        )?.[1],
      ),
      codes: (heading?: string, skill?: string) =>
        [...new Set(unit(heading, skill).gaps.map(({ code }) => code))].sort(),
      selected: (heading?: string) =>
        unit(heading)
          .attempts.filter(({ state }) => state === "selected")
          .map(({ directory }) => directory)
          .sort(),
      states: (heading?: string) =>
        Object.fromEntries(
          unit(heading).attempts.map(({ directory, state }) => [
            directory,
            state,
          ]),
        ),
      get campaign() {
        return result.selection.gaps.map(({ code }) => code);
      },
    };
  }
  /** Both sides of the companion and nothing else that could explain a gap. */
  const pair = () => [
    copy("draft/current", made.current),
    copy("draft/control", made.control),
  ];
  return { root, put, copy, place, entries, audit, pair, describeRun };
}

interface CompanionFiles {
  delivery: Json;
  summary: Json;
  checks: Json[];
  card: Json;
  bank: { text: string };
}
/**
 * Edits a companion's evidence and rebinds it, as a new attempt would. A late
 * edit comes after the digests of the checks and the bank were bound.
 */
function editCompanion(
  edit: (files: CompanionFiles) => void,
  late: (files: CompanionFiles) => void = () => {},
) {
  return (dir: string) => {
    const read = (name: string) => readFileSync(join(dir, name), "utf8");
    const [lane] = recordOf(dir).lanes;
    const paths = {
      bank: "packets/draft/_eval/bank.md",
      checks: "draft/claude.workspace.checks.json",
      summary: lane!.observation!.path,
      delivery: lane!.delivery!.path,
      card: lane!.scorecard!.path,
      grade: lane!.grade!.path,
    };
    const files: CompanionFiles = {
      delivery: JSON.parse(read(paths.delivery)),
      summary: JSON.parse(read(paths.summary)),
      checks: JSON.parse(read(paths.checks)),
      card: JSON.parse(read(paths.card)),
      bank: { text: read(paths.bank) },
    };
    const { delivery, summary, card } = files;
    const save = (name: string, value: unknown) => {
      const text = typeof value === "string" ? value : JSON.stringify(value);
      writeFileSync(join(dir, name), text);
      return sha(text);
    };
    edit(files);
    summary.observation.files["checks.json"] = save(paths.checks, files.checks);
    delivery.bankDigest = save(paths.bank, files.bank.text);
    summary.observation.bankDigest = delivery.bankDigest;
    delivery.workspaceDigest = undefined;
    late(files);
    const written = save(paths.summary, summary);
    delivery.workspaceDigest ??= written;
    const grade = JSON.parse(read(paths.grade)) as Json;
    grade.deliveryDigest = save(paths.delivery, delivery);
    grade.scorecardDigest = save(paths.card, card);
    save(paths.grade, grade);
  };
}

/** Edits one lane's evidence and rebinds the grade, as a new attempt would. */
function editLane(
  cell: string,
  edit: (files: { delivery: Json; card: Json; grade: Json }) => void,
) {
  return (dir: string) => {
    const lane = recordOf(dir).lanes.find(
      ({ scorecard }) => scorecard!.path === `${cell}/claude.scorecard.json`,
    );
    assert.ok(lane?.delivery && lane.grade && lane.scorecard);
    const path = (file: { path: string }) => join(dir, file.path);
    const files = {
      delivery: readJson(path(lane.delivery)),
      card: readJson(path(lane.scorecard)),
      grade: readJson(path(lane.grade)),
    };
    edit(files);
    const save = (file: { path: string }, value: Json) => {
      const text = JSON.stringify(value);
      writeFileSync(path(file), text);
      return sha(text);
    };
    files.grade.deliveryDigest = save(lane.delivery, files.delivery);
    files.grade.scorecardDigest = save(lane.scorecard, files.card);
    save(lane.grade, files.grade);
  };
}
/** Adds the evidence of one output that a lane captured from a given source. */
function withArtifact(cell: string, assertion: string) {
  const source = { path: "in.txt", digest: sha("x") };
  const file = "claude.artifact-001.bin";
  const place = { path: "outputs/out.txt", assertion_id: assertion };
  const declaration = { turn: 1, source: source.path, ...place };
  const captured = { file, present: true, bytes: 1, sha256: sha("x") };
  const texts = {
    [`${cell}/${file}`]: "x",
    [`${cell}/claude.artifact-inputs.json`]: JSON.stringify({
      declarations: [declaration],
      inputs: { [source.path]: Buffer.from("x").toString("base64") },
      proofs: [
        {
          declaration,
          source_sha256: source.digest,
          raw_output_sha256: source.digest,
          ...captured,
        },
      ],
    }),
  };
  const change: Change = {
    files: (dir) => {
      for (const [path, text] of Object.entries(texts))
        writeFileSync(join(dir, path), text);
      editLane(cell, ({ card, delivery }) => {
        card.artifacts = [
          { ...captured, ...place, source: source.path, matches: true },
        ];
        for (const { opening } of delivery.turns)
          if (opening) opening.artifactSources = [source];
      })(dir);
    },
    record: ({ inventory }) => {
      for (const [path, text] of Object.entries(texts))
        inventory.files.push({ path, digest: sha(text) });
      inventory.files.sort((a, b) => (a.path < b.path ? -1 : 1));
    },
  };
  return { change, source, texts };
}
const unconfirm = ({ delivery }: { delivery: Json }) => {
  delivery.turns[0].receipt = { status: "unconfirmed" };
};
const observe = ({ card }: { card: Json }) => {
  const digest = sha("observation");
  card.observation = {
    rubric_sha256: digest,
    inputs_sha256: digest,
    case_sha256: digest,
    transcript_sha256: digest,
    bank_sha256: digest,
  };
};
/** Takes the evidence of one rubric score, or of the packet, off a card. */
const unproven =
  (criterion: string | null) =>
  ({ card }: { card: Json }) => {
    // The scenario's only unit, or its last chunk.
    const unit = card.rubric_check.chunks?.at(-1) ?? card.rubric_check;
    assert.deepEqual(unit.gaps, []);
    if (criterion === null)
      unit.gaps = [{ criterion, code: "unknown_criterion" }];
    else {
      unit.gaps = [{ criterion, code: "missing_criterion" }];
      if (unit.records) delete unit.records[criterion];
      else
        unit.supported = unit.supported.filter(
          (name: string) => name !== criterion,
        );
    }
  };
/** Leaves a card as an engine that never checked rubric evidence wrote it. */
const predate = ({ card }: { card: Json }) => {
  assert.equal(card.rubric_check.version, 1);
  delete card.rubric_check;
};
const disclosed = JSON.stringify({
  id: "A1",
  turn: 1,
  kind: "disclosure",
  quote: adversarialKey,
  reason: "The message quotes the assertion.",
});

describe(
  "campaign selection counts finished cycles and companions",
  { concurrency: 8 },
  () => {
    const made = {} as Made;
    const whole = {} as Made;
    let documented: Awaited<ReturnType<typeof documentedTargets>>;
    const halves: string[] = [];
    let failedCycle: string;
    let invalidCycle: string;
    let unprovenCycle: string;
    // Passing runs of their own, so no lane shares its identity with a copy.
    const earlier = {} as Omit<Made, "docs">;
    const cleanups: (() => void)[] = [];
    after(() => cleanups.forEach((done) => done()));
    // Every case copies these runs, so each is produced once.
    before(async () => {
      const producing = producer({
        after: (done) => void cleanups.push(done as () => void),
      });
      documented = await documentedTargets(producing.repo, producing.scratch);
      whole.git = await producing.cycle();
      whole.docs = await producing.cycle({ skill: "docs" });
      made.current = await producing.companion(false);
      made.control = await producing.companion(true);
      for (const name of ["git", "docs"] as const) {
        const copy = `${whole[name]}-trimmed`;
        cpSync(whole[name], copy, { recursive: true });
        made[name] = trimmed(copy);
      }
      failedCycle = trimmed(await producing.cycle({ failing: ["H1"] }));
      invalidCycle = trimmed(await producing.cycle({ feedback: [disclosed] }));
      unprovenCycle = trimmed(await producing.cycle({ unsupported: true }));
      earlier.git = trimmed(await producing.cycle());
      earlier.current = await producing.companion(false);
      earlier.control = await producing.companion(true);
      for (const scenarios of [
        ["happy", "edge"],
        ["routing_boundary", "adversarial"],
      ])
        halves.push(await producing.cycle({ scenarios }));
    });
    type Fixture = ReturnType<typeof selection>;
    const check = (
      name: string,
      run: (fixture: Fixture, t: TestContext) => Promise<void>,
    ) =>
      void it(name, async (t) =>
        run(selection(t as TestContext, made), t as TestContext),
      );

    /** The columns that say how each attempt was compared, in sorted order. */
    const basisCells = (lines: string[]) =>
      lines
        .slice(lines.indexOf("### Finished attempts"))
        .filter((line) => /^\| (?!skill|---)/.test(line))
        .map((line) => line.split(" | ").slice(-5, -1).join(" | "))
        .sort();

    check("records of the production writers count unedited", async (f) => {
      const runs = [
        f.copy("saved/2026/git", whole.git),
        f.copy("docs", whole.docs),
        ...f.pair(),
      ];
      const audited = await f.audit(runs, [
        ...f.entries(runs),
        ...f.entries(runs, "docs"),
      ]);
      const { result, lines, count, codes } = audited;
      assert.equal(count, 2);
      assert.deepEqual([codes(), codes("draft")], [[], []]);
      assert.deepEqual(audited.campaign, []);
      assert.equal(result.code, 1);
      const open = lines.filter((line) => line.startsWith("missing #193"));
      assert.deepEqual(
        open,
        skills
          .filter((skill) => skill !== "git" && skill !== "docs")
          .map((skill) => `missing #193 cycle evidence for ${skill}`),
      );
      assert.ok(lines.includes("missing #155 separate change attribution"));
      assert.ok(lines.includes("| #193/cycle-evidence | missing |"));
      assert.ok(
        lines.includes(
          "unresolved whole cycle for gh: companions-missing, target-missing",
        ),
      );
      assert.ok(lines.includes("rerun whole cycle for gh: terminal-missing"));
      assert.ok(
        !lines.some((line) => /^(?:rerun|unresolved).* git:/.test(line)),
      );
    });

    check(
      "targets written from the checkout before any run match what it produces",
      async (f) => {
        const runs = [f.copy("git", whole.git), ...f.pair()];
        const [cycle, draft] = f.entries(runs) as [Json, Json];
        for (const [entry, runs] of [
          [cycle, documented.cycle],
          [draft, documented.companion],
        ] as const) {
          const { path } = entry.target;
          const target = { ...readJson(join(f.root, path)), runs };
          entry.target = f.put(path, target);
        }
        const { count, result } = await f.audit(runs, [cycle, draft]);
        assert.deepEqual(
          result.equivalence.flatMap(({ records }) =>
            records.map(({ equivalence }) => equivalence.gaps),
          ),
          [[], [], []],
        );
        assert.equal(count, 1);
      },
    );

    check(
      "a later genuine failure replaces an earlier pass and counts",
      async (f) => {
        const early = f.place("a", made.git, 1);
        const late = f.place("b", failedCycle, 2);
        const runs = [early, late];
        const { count, selected, lines } = await f.audit(runs, f.entries(runs));
        assert.deepEqual(selected(), ["b"]);
        assert.equal(count, 1);
        assert.ok(
          lines.includes(
            "failed with-skill assertions in the whole cycle for git: 1 (1 withheld)",
          ),
        );
        assert.equal(
          lines[0],
          "1/26 skills verified, 1 skill with failed assertions",
        );
        // The order of completion decides, never the grade.
        const again = f.place("c", made.git, 3);
        const third = [...runs, again];
        const passing = await f.audit(third, f.entries(third));
        assert.deepEqual(passing.selected(), ["c"]);
        assert.equal(passing.count, 1);
        assert.ok(
          !passing.lines.some((line) => /failed (?:with|asser)/.test(line)),
        );
      },
    );

    for (const [side, cell] of [
      ["current", "edge"],
      ["control", `${controls}/edge`],
    ] as const)
      for (const [name, code, edit] of [
        ["an evidence gap", "assertion-gap", unconfirm],
        ["a card awaiting review", "review-missing", observe],
      ] as const)
        check(
          `negative: ${name} on the ${side} side of a later cycle leaves a gap`,
          async (f) => {
            const runs = [
              f.place("a", made.git, 1),
              f.place("b", made.git, 2, { files: editLane(cell, edit) }),
            ];
            const { count, codes, selected } = await f.audit(
              runs,
              f.entries(runs),
            );
            assert.deepEqual(selected(), ["b"]);
            assert.ok(codes().includes(code), codes().join());
            assert.equal(count, 0);
          },
        );

    check(
      "negative: an unconfirmed case without assertions of its own leaves a gap",
      async (f) => {
        const runs = [
          f.place("a", made.git, 1),
          f.place("b", made.git, 2, {
            files: editLane("routing_boundary", ({ delivery }) => {
              delivery.turns.find(
                ({ caseId }: Json) => caseId === "s2",
              ).receipt.status = "unconfirmed";
            }),
          }),
        ];
        const { count, codes, selected } = await f.audit(runs, f.entries(runs));
        assert.deepEqual(
          [codes(), selected(), count],
          [["delivery-gap"], ["b"], 0],
        );
      },
    );

    check(
      "negative: an invalid assertion on either side of a later cycle leaves a gap",
      async (f) => {
        const early = f.place("a", made.git, 1);
        // The grader flagged both sides, so each case clears the other side.
        for (const kept of ["adversarial", `${controls}/adversarial`]) {
          rmSync(join(f.root, "b"), { recursive: true, force: true });
          const cleared = kept.startsWith("controls")
            ? "adversarial"
            : `${controls}/adversarial`;
          const late = f.place("b", invalidCycle, 2, {
            files: editLane(cleared, ({ card }) => delete card.bank_feedback),
          });
          const runs = [early, late];
          const { count, codes, selected } = await f.audit(
            runs,
            f.entries(runs),
          );
          assert.deepEqual(selected(), ["b"]);
          assert.deepEqual(codes(), ["assertion-invalid"], kept);
          assert.equal(count, 0);
        }
      },
    );

    check(
      "negative: two attempts that finished together conflict in either order",
      async (f) => {
        for (const [first, second] of [
          [made.git, failedCycle],
          [failedCycle, made.git],
        ] as const) {
          for (const name of ["a", "b"])
            rmSync(join(f.root, name), { recursive: true, force: true });
          const runs = [f.place("a", first, 2), f.place("b", second, 2)];
          const { count, codes, selected } = await f.audit(
            runs,
            f.entries(runs),
          );
          assert.deepEqual(codes(), ["attempt-conflict"]);
          assert.deepEqual(selected(), []);
          assert.equal(count, 0);
        }
      },
    );

    check(
      "negative: one attempt with two times conflicts and two copies do not",
      async (f) => {
        const early = f.place("a", made.git, 1);
        f.copy("copy", join(f.root, "a"));
        const copies = [early];
        const same = await f.audit(copies, f.entries(copies));
        assert.deepEqual([same.codes(), same.count], [[], 1]);
        const moved = f.place("b", made.git, 2, {
          record: (record) => (record.attempt = early.record.attempt),
        });
        const runs = [...copies, moved];
        const { codes, count } = await f.audit(runs, f.entries(runs));
        assert.deepEqual([codes(), count], [["attempt-conflict"], 0]);
        // An incomplete record under the same identity contradicts it as well.
        const partial = f.place("b2", made.git, 3, {
          record: (record) => {
            record.attempt = early.record.attempt;
            record.outcome = "incomplete";
          },
        });
        rmSync(join(f.root, "b"), { recursive: true });
        const mixed = [...copies, partial];
        assert.deepEqual((await f.audit(mixed, f.entries(mixed))).codes(), [
          "attempt-conflict",
        ]);
      },
    );

    check("negative: two partial cycles never count together", async (f) => {
      const runs = [f.copy("a", halves[0]!), f.copy("b", halves[1]!)];
      const { count, codes, states } = await f.audit(runs, f.entries(runs));
      assert.deepEqual(codes(), ["terminal-missing"]);
      assert.deepEqual(states(), { a: "skipped", b: "skipped" });
      assert.equal(count, 0);
    });

    check(
      "attempts that did not finish or follow another protocol are skipped",
      async (f) => {
        const early = f.place("a", made.git, 1);
        const later = (name: string, record: Change["record"]) =>
          f.place(name, failedCycle, 5, { record });
        const runs = [
          early,
          later("b", (record) => (record.outcome = "interrupted")),
          later("c", (record) => (record.outcome = "incomplete")),
          later("d", ({ metadata }) => (metadata.controlsSkipped = true)),
          later("e", ({ metadata }) => (metadata.scenarioSubset = true)),
          later("f", ({ metadata }) => (metadata.subScenarioChunkSize = 7)),
          later("g", ({ metadata }) => {
            metadata.providers[0]!.subject.requestedModel = "claude-other-2";
          }),
          later("h", ({ metadata }) =>
            metadata.packets.push({
              ...metadata.packets[0]!,
              scenario: "other",
            }),
          ),
          later("i", ({ metadata }) =>
            metadata.packets.push(metadata.packets[0]!),
          ),
          later("j", ({ metadata }) => metadata.packets.pop()),
          // Nothing unnamed or missing explains these differences.
          later("k", ({ metadata }) => {
            const { subject } = metadata.providers[0]!;
            subject.unreportedResults = 9;
            subject.resolvedModels = ["claude-other-2"];
          }),
          later("l", ({ metadata }) => {
            metadata.providers[0]!.subject.resolvedModels = [internalName];
          }),
          later("m", ({ lanes }) => {
            const lane = lanes[0]!;
            if (typeof lane.sessions === "string") return;
            lane.sessions = [...lane.sessions, lane.sessions[0]!];
          }),
          later("o", ({ metadata }) => (metadata.architecture = "mips")),
          later("p", ({ metadata }) => {
            metadata.cliVersions[0]!.versions = ["1.1.1"];
            metadata.nodeVersion = "v1.2.3";
          }),
          later("n", ({ lanes }) => {
            const lane = lanes[0]!;
            if (typeof lane.sessions === "string") return;
            lane.sessions = [{ ...lane.sessions[0]!, reader: false }];
          }),
        ];
        const { count, lines, result, selected, states } = await f.audit(
          runs,
          f.entries(runs),
        );
        assert.deepEqual(selected(), ["a"]);
        assert.equal(count, 1);
        assert.deepEqual(states(), {
          a: "selected",
          ...Object.fromEntries(
            [..."bcdefghijklmnop"].map((name) => [name, "skipped"]),
          ),
        });
        // The fields that differ are named, and their values are not.
        assert.deepEqual(
          lines
            .flatMap((line) => /protocol-different \(.*?\)/.exec(line) ?? [])
            .sort(),
          [
            "architecture",
            "cliVersions, nodeVersion",
            "controlsSkipped",
            "lanes.sessions",
            "lanes.sessions",
            "packets",
            "packets",
            "packets",
            "providers.subject.requestedModel",
            "providers.subject.resolvedModels",
            "providers.subject.resolvedModels",
            "scenarioSubset",
            "subScenarioChunkSize",
          ].map((fields) => `protocol-different (${fields})`),
        );
        assert.doesNotMatch(result.text, /mips|1\.1\.1|v1\.2\.3|claude-other/);
      },
    );

    check(
      "negative: a later attempt whose protocol cannot be proven leaves a gap",
      async (f) => {
        const early = f.place("a", made.git, 1);
        const cases: [string, string, Change][] = [
          [
            "an unknown value",
            "unknown",
            {
              record: ({ metadata }) =>
                (metadata.engine.contentDigest = "unknown"),
            },
          ],
          [
            "an unreported model",
            "conflict",
            {
              record: ({ metadata }) =>
                (metadata.providers[0]!.subject.unreportedResults = 1),
            },
          ],
          [
            "unnamed results beside an allowed internal model",
            "conflict",
            {
              record: ({ metadata }) => {
                const { subject } = metadata.providers[0]!;
                subject.unreportedResults = 9;
                subject.resolvedModels = [internalName];
              },
            },
          ],
          [
            "unnamed grades beside an allowed internal model",
            "conflict",
            {
              record: ({ metadata }) => {
                const { grader } = metadata.providers[0]!;
                grader.unreportedResults = 9;
                grader.resolvedModels = [internalName];
              },
            },
          ],
          [
            "a missing dispatch session",
            "conflict",
            {
              record: ({ lanes }) => {
                const lane = lanes.find(
                  ({ scenario }) => scenario === "routing_boundary",
                )!;
                if (typeof lane.sessions === "string") return;
                lane.sessions = lane.sessions.filter(
                  ({ dispatch }) => !dispatch,
                );
                assert.ok(lane.sessions.length > 0);
              },
            },
          ],
          [
            "a missing turn",
            "assertion-gap",
            {
              files: editLane("happy", ({ delivery }) => {
                delivery.turns = delivery.turns.filter(
                  ({ turn }: { turn: number }) => turn === 1,
                );
              }),
            },
          ],
          [
            "a missing first turn",
            "cutover-unproven",
            {
              files: editLane("happy", ({ delivery }) => {
                delivery.turns = delivery.turns.filter(
                  ({ caseId, turn }: Json) => caseId !== "s2" || turn === 2,
                );
              }),
            },
          ],
          [
            "a missing case",
            "assertion-gap",
            {
              files: editLane("happy", ({ delivery }) => {
                delivery.turns = delivery.turns.filter(
                  ({ caseId }: Json) => caseId === "s1",
                );
              }),
            },
          ],
          ["an unlisted card", "card-unlisted", {}],
        ];
        for (const [name, code, change] of cases) {
          rmSync(join(f.root, "b"), { recursive: true, force: true });
          const late = f.place("b", failedCycle, 2, change);
          const listed = [
            early,
            code === "card-unlisted" ? { cards: late.cards.slice(1) } : late,
          ];
          const { count, codes, selected } = await f.audit(
            listed,
            f.entries([early, late]),
          );
          assert.deepEqual(selected(), ["b"], name);
          // The subject's own evidence says the same about a lost first turn.
          const lost = code === "cutover-unproven" ? ["assertion-gap"] : [];
          assert.deepEqual(codes(), [...lost, code], name);
          assert.equal(count, 0, name);
        }
        // A clean rerun outranks the attempt that could not be proven.
        const rerun = f.place("c", made.git, 3);
        const listed = [early, rerun];
        const { count, codes, selected } = await f.audit(
          listed,
          f.entries([...listed]),
        );
        assert.deepEqual([selected(), codes(), count], [["c"], [], 1]);
      },
    );

    check(
      "negative: a missing session is judged by the side it belongs to",
      async (f) => {
        const reduce = (
          side: string,
          record: Pick<TerminalRecord, "lanes">,
        ) => {
          for (const lane of record.lanes)
            if (
              lane.configuration === side &&
              lane.scenario === "routing_boundary" &&
              typeof lane.sessions !== "string"
            )
              lane.sessions = lane.sessions.filter(
                ({ dispatch }) => dispatch === (side === both[1]),
              );
        };
        const runs = [
          f.place("a", made.git, 1, { record: (r) => reduce(both[0], r) }),
          f.place("b", failedCycle, 2, {
            record: (r) => both.forEach((side) => reduce(side, r)),
          }),
        ];
        const entries = f.entries(runs);
        const target = readJson(join(f.root, entries[0]!.target.path));
        reduce(both[0], target.runs.cycle);
        entries[0]!.target = f.put(entries[0]!.target.path, target);
        const { codes, count, selected } = await f.audit(runs, entries);
        assert.deepEqual(
          [selected(), codes(), count],
          [["b"], ["conflict"], 0],
        );
      },
    );

    check(
      "negative: a heading without any assertion proves nothing",
      async (f) => {
        const cycle = f.place("a", made.git, 1, {
          files: (dir) => {
            const path = join(dir, "packets/edge/_eval/bank.md");
            const bank = readFileSync(path, "utf8").replace(/^- .*E1.*\n/m, "");
            writeFileSync(path, bank);
            editLane("edge", ({ card, delivery, grade }) => {
              delivery.bankDigest = sha(bank);
              delivery.assertionsByCase = {};
              card.assertions = [];
              grade.assertionIds = [];
            })(dir);
          },
        });
        const { codes, count } = await f.audit([cycle], f.entries([cycle]));
        assert.deepEqual([codes(), count], [["delivery-gap"], 0]);
      },
    );

    check(
      "negative: a later failure that the submitted runs omit still replaces the pass",
      async (f) => {
        const early = f.place("a", made.git, 1);
        const late = f.place("b", failedCycle, 2);
        const listed = [early];
        const { count, codes, selected, lines } = await f.audit(
          listed,
          f.entries([...listed, late]),
        );
        assert.deepEqual(
          [selected(), codes(), count],
          [["b"], ["card-unlisted"], 0],
        );
        assert.ok(
          lines.includes("unresolved whole cycle for git: card-unlisted"),
        );
      },
    );

    check(
      "negative: lost capability evidence never restores an earlier pass",
      async (f) => {
        const evidence = f.put("capabilities.json", {});
        const early = f.place("a", made.git, 1);
        const late = f.place("b", failedCycle, 2, {
          record: ({ metadata }) => {
            metadata.platform = "plan9";
            metadata.architecture = "mips";
            metadata.nodeVersion = "v1.2.3";
            metadata.cliVersions[0]!.versions = ["1.1.1"];
          },
        });
        const runs = [early, late];
        const entries = f.entries(runs);
        const target = readJson(join(f.root, entries[0]!.target.path));
        const { cliVersions, ...rest } = target.runs.cycle.environment;
        target.runs.cycle.equivalentEnvironments = [
          {
            ...rest,
            platform: "plan9",
            architecture: "mips",
            nodeVersion: "v1.2.3",
            cliVersions: [{ ...cliVersions[0], versions: ["1.1.1"] }],
            evidence,
          },
        ];
        entries[0]!.target = f.put(entries[0]!.target.path, target);
        const proven = await f.audit(runs, entries);
        assert.deepEqual([proven.selected(), proven.count], [["b"], 1]);
        // The listed environment is named as such, and never its evidence.
        assert.deepEqual(basisCells(proven.lines), [
          "- | - | - | -",
          "equivalent | withheld | withheld | withheld",
        ]);
        for (const value of [evidence.path, evidence.digest, "plan9", "mips"])
          assert.ok(!proven.result.text.includes(value), value);
        const [basis] = proven.result.selection.units
          .flatMap(({ attempts }) => attempts)
          .flatMap((attempt) =>
            attempt.state === "selected" ? [attempt.basis] : [],
          );
        assert.deepEqual(basis?.environments.evidence, evidence);
        assert.equal(basis.environments.record.platform, "plan9");
        assert.equal(basis.environments.target.platform, process.platform);
        rmSync(join(f.root, evidence.path));
        const { count, codes, selected, lines } = await f.audit(runs, entries);
        assert.deepEqual(selected(), ["b"]);
        assert.ok(codes().includes("evidence-unverified"));
        assert.ok(
          basisCells(lines).includes(
            "unproven | withheld | withheld | withheld",
          ),
        );
        assert.ok(
          lines.includes("unresolved whole cycle for git: evidence-unverified"),
        );
        assert.equal(count, 0);
      },
    );

    /** Pins runs whose provider has a name that spans two lines. */
    const brokenName = (f: ReturnType<typeof selection>) => {
      const provider = "claude\n| CANARYprovider | x |";
      const rename = (stages: Json, { cliVersions }: Json) => {
        stages.subject.provider = stages.grader.provider = provider;
        cliVersions[0].provider = provider;
      };
      const place = (
        name: string,
        source: string,
        minute: number,
        change: (metadata: TerminalRecord["metadata"]) => void = () => {},
      ) =>
        f.place(name, source, minute, {
          record: ({ metadata }) => {
            rename(metadata.providers[0]!, metadata);
            change(metadata);
          },
        });
      const audit = async (runs: Placed[], change: (run: Json) => void) => {
        const entry = f.entries(runs)[0]!;
        const target = readJson(join(f.root, entry.target.path));
        const { cycle } = target.runs;
        rename(cycle.provider, cycle.environment);
        change(cycle);
        return f.audit(runs, [
          { ...entry, target: f.put(entry.target.path, target) },
        ]);
      };
      return { place, audit };
    };

    check(
      "negative: a provider name with a line break is not published",
      async (f) => {
        const { place, audit } = brokenName(f);
        const early = place("a", made.git, 1);
        const late = place("b", made.git, 2, ({ cliVersions }) => {
          cliVersions[0]!.versions = ["1.1.1"];
        });
        const { states, lines } = await audit([early, late], () => {});
        assert.deepEqual(states(), { a: "selected", b: "skipped" });
        assert.deepEqual(
          lines.filter((line) => line.includes("CANARY")),
          [],
        );
        assert.ok(
          lines.some((line) =>
            line.endsWith("| protocol-different (cliVersions) |"),
          ),
        );
      },
    );

    check(
      "negative: a provider name with a line break cannot hide an unproven environment",
      async (f) => {
        const { place, audit } = brokenName(f);
        const early = place("a", made.git, 1);
        const silent = place("b", made.git, 2, ({ cliVersions }) => {
          cliVersions[0]!.versions = "unknown";
        });
        const unknown = await audit([early, silent], () => {});
        assert.deepEqual(
          [unknown.selected(), unknown.codes(), unknown.count],
          [["b"], ["unknown"], 0],
        );
        assert.ok(
          basisCells(unknown.lines).includes(
            "unproven | withheld | withheld | withheld",
          ),
        );
      },
    );

    check(
      "negative: a provider name with a line break cannot restore an earlier pass",
      async (f) => {
        const { place, audit } = brokenName(f);
        const early = place("a", made.git, 1);
        const late = place("b", failedCycle, 2, ({ cliVersions }) => {
          cliVersions[0]!.versions = ["1.1.1"];
        });
        const lost = await audit([early, late], (run) => {
          const [cli] = run.environment.cliVersions;
          run.equivalentEnvironments = [
            {
              ...run.environment,
              cliVersions: [{ ...cli, versions: ["1.1.1"] }],
              evidence: { path: "lost.json", digest: "0".repeat(64) },
            },
          ];
        });
        assert.deepEqual([lost.selected(), lost.count], [["b"], 0]);
        assert.ok(lost.codes().includes("evidence-unverified"));
      },
    );

    check(
      "only reviewed revisions of a comparison are published",
      async (f) => {
        const early = f.place("early", earlier.git, 1);
        const engine = "e".repeat(40);
        const late = f.place("late", made.git, 2, {
          record: ({ metadata }) => (metadata.engine.revision = engine),
        });
        const runs = [early, late];
        const [own] = f.entries(runs) as [Json];
        const { commit } = late.record.metadata.skill.source;
        assert.match(commit, /^[0-9a-f]{40}$/);
        const cells = async (publication: Json) => {
          const { lines, count } = await f.audit(runs, [
            { ...own, publication },
          ]);
          assert.equal(count, 1);
          return basisCells(lines);
        };
        const row = (...values: string[]) => [
          "- | - | - | -",
          ["same", ...values].join(" | "),
        ];
        const hidden = row("withheld", "withheld", "withheld");
        assert.deepEqual(await cells({}), hidden);
        assert.deepEqual(
          await cells({ revisions: [revision, commit, engine] }),
          row(revision, commit, engine),
        );
        assert.deepEqual(
          await cells({ revisions: [commit] }),
          row("withheld", commit, "withheld"),
        );
        // A review that is malformed or names something else shows nothing.
        for (const odd of [
          ["0".repeat(40)],
          [`${revision}|`],
          revision,
          { [revision]: true },
          null,
          7,
          [{ revision }],
        ])
          assert.deepEqual(
            await cells({ revisions: odd }),
            hidden,
            JSON.stringify(odd),
          );
        // Only a commit ID can be shown, even if the review repeats the text.
        const named = f.place("named", made.git, 3, {
          record: ({ metadata }) => (metadata.skill.source.commit = "a|b"),
        });
        const all = [...runs, named];
        const [entry] = f.entries(all) as [Json];
        const { lines, result } = await f.audit(all, [
          { ...entry, publication: { revisions: ["a|b"] } },
        ]);
        assert.ok(!result.text.includes("a|b"));
        assert.ok(
          basisCells(lines).includes("same | withheld | withheld | withheld"),
        );
      },
    );

    check(
      "negative: a missing companion or control removes only that skill",
      async (f) => {
        const cycle = f.copy("git", made.git);
        const docs = f.copy("docs", made.docs);
        const [current, control] = f.pair() as [Placed, Placed];
        const all = [cycle, docs, current, control];
        const inventory = [...f.entries(all), ...f.entries(all, "docs")];
        assert.equal((await f.audit(all, inventory)).count, 2);
        const lone = async (name: string, ...left: Placed[]) => {
          const { count, codes, lines } = await f.audit(
            left,
            inventory.map((entry) => ({
              ...entry,
              terminals: entry.terminals.filter((pin: string) =>
                left.some(({ digest }) => digest === pin),
              ),
            })),
          );
          assert.equal(count, 1, name);
          assert.deepEqual(
            [codes(), codes("draft")],
            [[], ["terminal-missing"]],
          );
          assert.ok(lines.includes("missing #193 cycle evidence for git"));
          assert.ok(!lines.includes("missing #193 cycle evidence for docs"));
          assert.ok(
            lines.includes(
              "rerun workspace heading withheld with its control for git: terminal-missing",
            ),
          );
        };
        rmSync(join(f.root, control.directory), { recursive: true });
        await lone("control", cycle, docs, current);
        f.copy("draft/control", made.control);
        rmSync(join(f.root, current.directory), { recursive: true });
        await lone("current", cycle, docs, control);
        rmSync(join(f.root, control.directory), { recursive: true });
        await lone("both", cycle, docs);
      },
    );

    check(
      "negative: the inventory must state the companions of a counted skill",
      async (f) => {
        const runs = [f.copy("git", made.git), ...f.pair()];
        const [cycle, draft] = f.entries(runs) as [Json, Json];
        const { companions: _none, ...silent } = cycle;
        const unstated = await f.audit(runs, [silent, draft]);
        assert.deepEqual(unstated.codes(), [
          "companions-conflict",
          "companions-missing",
        ]);
        assert.equal(unstated.count, 0);
        const alone = await f.audit(runs, [silent]);
        assert.deepEqual(
          [alone.codes(), alone.count],
          [["companions-missing"], 0],
        );
        // An empty list is a statement, and a graded entry contradicts it.
        const stated = await f.audit(runs, [{ ...cycle, companions: [] }]);
        assert.deepEqual([stated.codes(), stated.count], [[], 1]);
        const disputed = await f.audit(runs, [
          { ...cycle, companions: [] },
          draft,
        ]);
        assert.deepEqual(
          [disputed.codes(), disputed.count],
          [["companions-conflict"], 0],
        );
        const row = {
          ...expected,
          case: {
            ...identity,
            bankKind: "workspace",
            skill: "git",
            scenario: "draft",
          },
        };
        const cited = await f.audit(runs, [{ ...cycle, companions: [] }, row]);
        assert.deepEqual(
          [cited.codes(), cited.count],
          [["companions-conflict"], 0],
        );
        const absent = await f.audit(runs, [
          { ...cycle, companions: ["draft"] },
        ]);
        assert.deepEqual(absent.codes("draft"), [
          "target-missing",
          "terminal-unpinned",
        ]);
        assert.equal(absent.count, 0);
      },
    );

    check(
      "negative: a run without a Claude lane is never evidence",
      async (f) => {
        const other = f.place("a", made.git, 1, {
          record: ({ lanes }) => lanes.forEach((lane) => (lane.lane = "codex")),
        });
        const runs = [other];
        const { count, codes, states } = await f.audit(runs, f.entries(runs));
        assert.deepEqual([codes(), count], [["terminal-missing"], 0]);
        assert.deepEqual(states(), { a: "ignored" });
        // The same holds for one side of a companion.
        const cycle = f.place("a", made.git, 1);
        const [current, control] = f.pair() as [Placed, Placed];
        const late = f.place("late", made.current, 50, {
          record: ({ lanes }) => lanes.forEach((lane) => (lane.lane = "codex")),
        });
        const all = [cycle, current, control, late];
        const paired = await f.audit(all, f.entries(all));
        assert.deepEqual([paired.codes("draft"), paired.count], [[], 1]);
        assert.equal(paired.states("draft").late, "ignored");
      },
    );

    const failingCompanion = editLane("draft", ({ card }) => {
      card.assertions[1].passed = false;
    });
    const failuresOf = (lines: string[]) =>
      lines.filter((line) => line.startsWith("failed with-skill"));

    check(
      "failures of the cycle and of its companion are reported apart",
      async (f) => {
        const cycle = f.place("a", failedCycle, 1);
        const [, control] = f.pair() as [Placed, Placed];
        const late = f.place("late", made.current, 50, {
          files: failingCompanion,
        });
        const runs = [cycle, control, late];
        const [own, draft] = f.entries(runs) as [Json, Json];
        const hidden = await f.audit(runs, [own, draft]);
        assert.deepEqual(failuresOf(hidden.lines), [
          "failed with-skill assertions in the whole cycle for git: 1 (1 withheld)",
          "failed with-skill assertions in workspace heading withheld for git: 1 (1 withheld)",
        ]);
        const reviewed = (publication: Json, other: Json) =>
          f.audit(runs, [
            { ...own, publication },
            { ...draft, publication: other },
          ]);
        const shown = await reviewed(
          { assertions: ["H1"] },
          { heading: "draft", assertions: ["A2"] },
        );
        assert.deepEqual(failuresOf(shown.lines), [
          "failed with-skill assertions in the whole cycle for git: 1 (H1)",
          "failed with-skill assertions in workspace heading draft for git: 1 (A2)",
        ]);
        // One skill failed, however many of its units did.
        assert.equal(
          shown.lines[0],
          "1/26 skills verified, 1 skill with failed assertions",
        );
        // A review covers only its own unit.
        const swapped = await reviewed(
          { assertions: ["A2"] },
          { heading: "draft", assertions: ["H1"] },
        );
        assert.deepEqual(failuresOf(swapped.lines), [
          "failed with-skill assertions in the whole cycle for git: 1 (1 withheld)",
          "failed with-skill assertions in workspace heading draft for git: 1 (1 withheld)",
        ]);
        // A canonical pass does not cover for the companion.
        const all = [...runs, f.place("b", made.git, 2)];
        const alone = await f.audit(all, f.entries(all));
        assert.equal(alone.count, 1);
        assert.deepEqual(failuresOf(alone.lines), [
          "failed with-skill assertions in workspace heading withheld for git: 1 (1 withheld)",
        ]);
        assert.equal(
          alone.lines[0],
          "1/26 skills verified, 1 skill with failed assertions",
        );
      },
    );

    check(
      "a proven failure stays visible beside a gap of another unit",
      async (f) => {
        const canonical =
          "failed with-skill assertions in the whole cycle for git: 1 (1 withheld)";
        const companion =
          "failed with-skill assertions in workspace heading withheld for git: 1 (1 withheld)";
        const cycle = () => f.place("a", failedCycle, 1);
        const failing = () =>
          f.place("late", made.current, 50, { files: failingCompanion });
        const control = () => f.copy("control", made.control);
        for (const [name, place, change, failures] of [
          // Without its control the companion proves nothing.
          ["a missing control", [cycle, failing], {}, [canonical]],
          // The list of companions says nothing about the cycle itself.
          ["no list", [cycle], { companions: undefined }, [canonical]],
          ["a missing cycle", [failing, control], {}, [companion]],
          // The heading failed even if the skill's own entry leaves it out.
          [
            "an unlisted heading",
            [failing, control],
            { companions: [] },
            [companion],
          ],
        ] as const) {
          const runs = place.map((make) => make());
          const [own, ...rest] = f.entries(runs) as [Json, ...Json[]];
          const { lines, count } = await f.audit(runs, [
            { ...own, ...change },
            ...rest,
          ]);
          assert.deepEqual(
            [failuresOf(lines), count, lines[0]],
            [
              failures,
              0,
              "0/26 skills verified, 1 skill with failed assertions",
            ],
            name,
          );
          for (const { directory } of runs)
            rmSync(join(f.root, directory), { recursive: true });
        }
      },
    );

    check(
      "a proven failure stays visible beside a target that names other models",
      async (f) => {
        const effort = "unusual-effort";
        const cycle = f.place("a", failedCycle, 1);
        const other = f.place("docs", made.docs, 1, {
          record: ({ metadata }) => {
            metadata.providers[0]!.grader.requestedEffort = effort;
          },
        });
        const runs = [cycle, other];
        const docs = f.entries(runs, "docs")[0]!;
        const target = readJson(join(f.root, docs.target.path));
        target.runs.cycle.provider.grader.requestedEffort = effort;
        const { codes, lines } = await f.audit(runs, [
          ...f.entries(runs),
          { ...docs, target: f.put(docs.target.path, target) },
        ]);
        assert.deepEqual(codes(), ["target-models-differ"]);
        assert.deepEqual(failuresOf(lines), [
          "failed with-skill assertions in the whole cycle for git: 1 (1 withheld)",
        ]);
        assert.equal(
          lines[0],
          "0/26 skills verified, 1 skill with failed assertions",
        );
      },
    );

    check(
      "negative: a failure is not published as proven while its own unit has a gap",
      async (f) => {
        const early = f.place("early", earlier.git, 1);
        const cycle = f.place("a", failedCycle, 2, {
          files: editLane("edge", unproven("output_quality")),
        });
        const [, control] = f.pair() as [Placed, Placed];
        const late = f.place("late", made.current, 50, {
          files: (dir) => {
            failingCompanion(dir);
            editLane("draft", unproven("output_quality"))(dir);
          },
        });
        const runs = [early, cycle, control, late];
        const { count, lines, codes } = await f.audit(runs, f.entries(runs));
        assert.deepEqual(
          [codes(), codes("draft"), count],
          [["rubric-gap"], ["rubric-gap"], 0],
        );
        assert.deepEqual(failuresOf(lines), []);
        assert.equal(lines[0], "0/26 skills verified");
      },
    );

    check(
      "negative: targets that ask for different models earn no credit in any order",
      async (f) => {
        const effort = "unusual-effort";
        const cycle = f.copy("git", made.git);
        const other = f.place("docs", made.docs, 1, {
          record: ({ metadata }) => {
            metadata.providers[0]!.grader.requestedEffort = effort;
          },
        });
        const runs = [cycle, other, ...f.pair()];
        const retarget = (entry: Json, change: (runs: Json) => void) => {
          const target = readJson(join(f.root, entry.target.path));
          change(target.runs);
          return { ...entry, target: f.put(entry.target.path, target) };
        };
        const [own, draft] = f.entries(runs) as [Json, Json];
        // Each run follows its own target, so nothing else can explain a gap.
        const docs = retarget(
          f.entries(runs, "docs")[0]!,
          ({ cycle: run }) => (run.provider.grader.requestedEffort = effort),
        );
        const inventory = [own, draft, docs];
        const audited = await f.audit(runs, inventory);
        const { count, codes, lines, selected } = audited;
        assert.equal(count, 0);
        for (const found of [codes(), codes("draft"), codes("none", "docs")])
          assert.deepEqual(found, ["target-models-differ"]);
        // Every attempt keeps its place, because no rerun can fix a target.
        assert.deepEqual(selected(), ["git"]);
        assert.deepEqual(
          lines
            .filter((line) =>
              /^(?:rerun|unresolved).* (?:git|docs):/.test(line),
            )
            .sort(),
          [
            "unresolved whole cycle for docs: target-models-differ",
            "unresolved whole cycle for git: target-models-differ",
            "unresolved workspace heading withheld with its control for git: target-models-differ",
          ],
        );
        assert.ok(!audited.result.text.includes(effort));
        const reversed = await f.audit(runs, [...inventory].reverse());
        assert.equal(reversed.count, 0);
        assert.deepEqual([...reversed.lines].sort(), [...lines].sort());
        // A skill without a target has no models to compare.
        assert.ok(!codes("none", "gh").includes("target-models-differ"));

        // Every part of the pair counts, on each side of a companion too.
        for (const side of both)
          for (const stage of ["subject", "grader"])
            for (const key of [
              "provider",
              "requestedModel",
              "requestedEffort",
              "resolvedModel",
            ]) {
              const entry = f.entries(runs)[1]!;
              const changed = retarget(entry, ({ [side]: run }) => {
                run.provider[stage][key] = "other";
                const { cliVersions } = run.environment;
                if (key === "provider")
                  cliVersions.push({ ...cliVersions[0], provider: "other" });
              });
              const mixed = await f.audit(runs, [own, changed]);
              for (const found of [mixed.codes(), mixed.codes("draft")])
                assert.ok(
                  found.includes("target-models-differ"),
                  `${side} ${stage} ${key}`,
                );
            }

        // A heading that no skill lists decides nothing about the others.
        const [again, unlisted] = f.entries(runs) as [Json, Json];
        const spare = await f.audit(runs, [
          { ...again, companions: [] },
          retarget(
            unlisted,
            ({ with_skill: run }) =>
              (run.provider.subject.requestedEffort = effort),
          ),
        ]);
        assert.ok(!spare.codes().includes("target-models-differ"));
      },
    );

    for (const stage of ["subject", "grader"] as const)
      check(
        `negative: a ${stage} alias that resolves differently between targets earns no credit`,
        async (f) => {
          const moved = "claude-other-2";
          const cycle = f.copy("git", made.git);
          const place = (name: string, model: string) =>
            f.place(name, made.docs, 1, {
              record: ({ metadata }) => {
                metadata.providers[0]![stage].resolvedModels = [model];
              },
            });
          const audit = async (docs: Placed, change: (stage: Json) => void) => {
            const runs = [cycle, docs, ...f.pair()];
            const entry = f.entries(runs, "docs")[0]!;
            const target = readJson(join(f.root, entry.target.path));
            change(target.runs.cycle.provider[stage]);
            return f.audit(runs, [
              ...f.entries(runs),
              { ...entry, target: f.put(entry.target.path, target) },
            ]);
          };
          const { count, codes, result } = await audit(
            place("moved", moved),
            (model) => (model.resolvedModel = moved),
          );
          assert.equal(count, 0);
          for (const found of [codes(), codes("draft"), codes("none", "docs")])
            assert.deepEqual(found, ["target-models-differ"]);
          assert.ok(!result.text.includes(moved));

          // Models that a tool uses on its own are no part of the pair.
          const internal = await audit(place("internal", modelName), (model) =>
            model.internalModels.push(moved),
          );
          assert.equal(internal.count, 2);
        },
      );

    check(
      "each side of a companion takes its own latest attempt",
      async (f) => {
        const cycle = f.copy("git", made.git);
        const runs = [
          cycle,
          f.place("w1", made.current, 1),
          f.place("c1", made.control, 2),
          f.place("w2", made.current, 3, { files: failingCompanion }),
          f.place("c2", made.control, 4),
        ];
        const { count, codes, selected, lines } = await f.audit(
          runs,
          f.entries(runs),
        );
        assert.deepEqual(codes("draft"), []);
        assert.deepEqual(selected("draft"), ["c2", "w2"]);
        assert.equal(count, 1);
        assert.ok(
          lines.includes(
            "failed with-skill assertions in workspace heading withheld for git: 1 (1 withheld)",
          ),
        );
        // A tie counts only within one configuration.
        const tied = [
          cycle,
          f.place("w3", made.current, 6),
          f.place("c3", made.control, 6),
        ];
        const together = await f.audit(tied, f.entries(tied));
        assert.deepEqual(together.selected("draft"), ["c3", "w3"]);
        assert.equal(together.count, 1);
        const doubled = [...tied, f.place("c4", made.control, 6)];
        const conflict = await f.audit(doubled, f.entries(doubled));
        assert.deepEqual(conflict.codes("draft"), ["attempt-conflict"]);
        assert.equal(conflict.count, 0);
      },
    );

    check(
      "negative: two latest sides that do not match are never replaced",
      async (f) => {
        const runs = [
          f.copy("git", made.git),
          f.place("w1", made.current, 1),
          f.place("c1", made.control, 2),
          f.place("c2", made.control, 3, {
            record: ({ lanes }) =>
              (lanes[0]!.attempt = recordOf(made.current).lanes[0]!.attempt),
          }),
        ];
        const { count, codes, selected } = await f.audit(runs, f.entries(runs));
        assert.deepEqual(selected("draft"), ["c2", "w1"]);
        assert.ok(codes("draft").length > 0);
        assert.equal(count, 0);
      },
    );

    check(
      "negative: a damaged record blocks its unit until a pinned set-aside names the rerun",
      async (f) => {
        const early = f.place("a", made.git, 1);
        const late = f.place("b", failedCycle, 2);
        writeFileSync(join(f.root, "b/edge/added.txt"), "later");
        const runs = [early, late];
        const blocked = await f.audit(runs, f.entries(runs));
        assert.deepEqual(
          [blocked.codes(), blocked.selected(), blocked.count],
          [["inventory-added"], [], 0],
        );
        const rerun = f.place("c", made.git, 3);
        const all = [...runs, rerun];
        const [cycle] = f.entries(all) as [Json];
        const alone = await f.audit(all, [cycle]);
        assert.deepEqual(
          [alone.codes(), alone.count],
          [["inventory-added"], 0],
        );
        const aside = {
          path: "b/terminal.json",
          digest: late.digest,
          replacement: rerun.record.attempt,
        };
        const settle = (setAside: Json[], placed = all) =>
          f.audit(placed, [{ ...cycle, setAside }]);
        const settled = await settle([aside]);
        assert.deepEqual(
          [settled.codes(), settled.selected(), settled.count],
          [[], ["c"], 1],
        );
        assert.deepEqual(settled.states(), {
          a: "not-selected",
          b: "set-aside",
          c: "selected",
        });
        assert.ok(settled.lines.some((line) => line.includes("| set-aside |")));
        // Anything less than the full, matching form clears nothing.
        const tied = f.place("tied", made.git, 2);
        const { replacement: _gone, ...bare } = aside;
        for (const [name, wrong, codes] of [
          ["no replacement", bare, ["inventory-added", "unit-malformed"]],
          [
            "a configuration",
            { ...aside, configuration: "with_skill" },
            ["inventory-added", "unit-malformed"],
          ],
          [
            "other bytes",
            { ...aside, digest: early.digest },
            ["inventory-added"],
          ],
          [
            "another path",
            { ...aside, path: "c/b/terminal.json" },
            ["inventory-added"],
          ],
          [
            "an unknown rerun",
            { ...aside, replacement: "cycle-0" },
            ["replacement-ineligible"],
          ],
          [
            "the earlier pass",
            { ...aside, replacement: early.record.attempt },
            ["replacement-ineligible"],
          ],
          [
            "a run that finished at the same time",
            { ...aside, replacement: tied.record.attempt },
            ["replacement-ineligible"],
          ],
        ] as const) {
          const result = await settle([wrong]);
          assert.deepEqual(result.codes(), codes, name);
          assert.deepEqual([result.selected(), result.count], [[], 0], name);
        }
        rmSync(join(f.root, "tied"), { recursive: true });
        // Removing the rerun, or the record itself, never restores the pass.
        rmSync(join(f.root, "c"), { recursive: true });
        const gone = ["replacement-ineligible", "terminal-lost"];
        assert.deepEqual((await settle([aside], runs)).codes(), gone);
        rmSync(join(f.root, "b"), { recursive: true });
        const erased = await settle([aside], [early]);
        assert.deepEqual([erased.codes(), erased.count], [gone, 0]);
      },
    );

    check(
      "negative: a pinned record that is gone blocks its unit until it is set aside",
      async (f) => {
        const early = f.place("a", made.git, 1);
        const late = f.place("b", failedCycle, 2);
        const [cycle] = f.entries([early, late]) as [Json];
        const file = join(f.root, "b/terminal.json");
        const bytes = readFileSync(file);
        const lost = [["terminal-lost"], [], 0];
        renameSync(file, join(f.root, "b/record.json"));
        const renamed = await f.audit([early], [cycle]);
        assert.deepEqual(
          [renamed.codes(), renamed.selected(), renamed.count],
          lost,
        );
        assert.deepEqual(
          renamed.lines.filter((line) => line.includes("cycle for git:")),
          ["unresolved whole cycle for git: terminal-lost"],
        );
        rmSync(join(f.root, "b"), { recursive: true });
        const erased = await f.audit([early], [cycle]);
        assert.deepEqual(
          [erased.codes(), erased.selected(), erased.count],
          lost,
        );
        // Another unit's record is no proof that this unit's is still there.
        const docs = f.copy("docs", made.docs);
        const foreign = await f.audit(
          [early, docs],
          [
            { ...cycle, terminals: [early.digest, docs.digest] },
            ...f.entries([docs], "docs"),
          ],
        );
        assert.deepEqual(foreign.codes(), ["terminal-lost"]);
        rmSync(join(f.root, "docs"), { recursive: true });

        const rerun = f.place("c", made.git, 3);
        const runs = [early, rerun];
        const terminals = [early, late, rerun].map(({ digest }) => digest);
        const aside = {
          path: "b/terminal.json",
          digest: late.digest,
          replacement: rerun.record.attempt,
        };
        const alone = await f.audit(runs, [{ ...cycle, terminals }]);
        assert.deepEqual([alone.codes(), alone.count], [["terminal-lost"], 0]);
        const settled = await f.audit(runs, [
          { ...cycle, terminals, setAside: [aside] },
        ]);
        assert.deepEqual(
          [settled.codes(), settled.selected(), settled.count],
          [[], ["c"], 1],
        );
        // An edited record is one that was found and one that is lost.
        f.place("b", failedCycle, 2);
        const edited = f.describeRun("b");
        writeFileSync(join(f.root, "b/edge/added.txt"), "later");
        const half = await f.audit(runs, [
          { ...cycle, terminals, setAside: [aside] },
        ]);
        assert.deepEqual([half.codes(), half.count], [["inventory-added"], 0]);
        const both = await f.audit(runs, [
          {
            ...cycle,
            terminals,
            setAside: [aside, { ...aside, digest: edited.digest }],
          },
        ]);
        assert.deepEqual([both.codes(), both.count], [[], 1]);
        rmSync(join(f.root, "b"), { recursive: true });
        mkdirSync(join(f.root, "b"));
        rmSync(join(f.root, "c"), { recursive: true });
        // A lost rerun needs an entry of its own and a newer replacement.
        const newer = f.place("d", made.git, 4);
        const { attempt: replacement } = newer.record;
        const second = {
          path: "c/terminal.json",
          digest: rerun.digest,
          replacement,
        };
        for (const [first, codes] of [
          [aside, ["replacement-ineligible"]],
          [{ ...aside, replacement }, []],
        ] as const) {
          const result = await f.audit(
            [early, newer],
            [
              {
                ...cycle,
                terminals: [...terminals, newer.digest],
                setAside: [first, second],
              },
            ],
          );
          assert.deepEqual(result.codes(), codes);
        }
        rmSync(join(f.root, "d"), { recursive: true });
        const [plain] = f.entries([early]) as [Json];
        writeFileSync(file, bytes);
        for (const { path } of late.record.inventory.files) {
          mkdirSync(dirname(join(f.root, "b", path)), { recursive: true });
          cpSync(join(failedCycle, path), join(f.root, "b", path));
        }
        const restored = await f.audit(
          [early, late],
          [{ ...plain, terminals: [early.digest, late.digest] }],
        );
        assert.deepEqual(
          [restored.codes(), restored.selected(), restored.count],
          [[], ["b"], 1],
        );
      },
    );

    check(
      "negative: a companion bank that cannot be parsed is a gap and stays private",
      async (f) => {
        const [, control] = f.pair() as [Placed, Placed];
        const broken = f.place("late", made.current, 50, {
          files: editCompanion(({ bank }) => {
            bank.text = bank.text.replace(
              "- **fixture:** `empty`",
              "- **fixture:** `empty`\n- **unknown:** `value`",
            );
          }),
        });
        const runs = [f.copy("git", made.git), control, broken];
        const [own, draft] = f.entries(runs) as [Json, Json];
        const { codes, count, lines, result } = await f.audit(runs, [
          own,
          draft,
        ]);
        assert.ok(codes("draft").includes("companion-unproven"));
        assert.equal(count, 0);
        assert.ok(!result.text.includes("draft"));
        assert.ok(lines.some((line) => line.includes("companion-unproven")));
      },
    );

    check(
      "negative: a companion replaced while it is judged earns no credit",
      async (f, inner) => {
        const opened = await openRoot(f.root);
        const prototype = Object.getPrototypeOf(opened) as typeof opened;
        await opened.close();
        const { open } = prototype;
        let swap: (() => void) | undefined;
        inner.mock.method(
          prototype,
          "open",
          function (this: typeof opened, ...args: Parameters<typeof open>) {
            // The records are classified before the comparison reads this file.
            if (/^swapped.*\.delivery\.json$/.test(args[0])) {
              swap?.();
              swap = undefined;
            }
            return open.apply(this, args);
          },
        );
        for (const name of ["swapped/current", "swapped/control"]) {
          const runs = [
            f.copy("git", made.git),
            f.copy("swapped/current", made.current),
            f.copy("swapped/control", made.control),
          ];
          swap = () =>
            void resealTerminal(join(f.root, name), (record) => {
              record.completedAt = at(59);
            });
          const { codes, count } = await f.audit(runs, f.entries(runs));
          assert.equal(swap, undefined);
          assert.deepEqual(
            [codes("draft"), count],
            [["pin-mismatch"], 0],
            name,
          );
          rmSync(join(f.root, "swapped"), { recursive: true });
        }
      },
    );

    check(
      "negative: a companion with captured artifacts stays a gap",
      async (f) => {
        const { change, source } = withArtifact("draft", "A1");
        const [, control] = f.pair() as [Placed, Placed];
        const late = f.place("late", made.current, 50, change);
        const runs = [f.copy("git", made.git), control, late];
        const entries = f.entries(runs);
        const target = readJson(join(f.root, entries[1]!.target.path));
        target.runs.with_skill.lanes[0].artifactSources = [source];
        entries[1]!.target = f.put(entries[1]!.target.path, target);
        const { codes, count } = await f.audit(runs, entries);
        assert.deepEqual([codes("draft"), count], [["assertion-gap"], 0]);
      },
    );

    check("negative: each gap of a companion is listed once", async (f) => {
      const [, control] = f.pair() as [Placed, Placed];
      const late = f.place("late", made.current, 50, {
        files: editLane("draft", unconfirm),
      });
      const runs = [f.copy("git", made.git), control, late];
      const { lines } = await f.audit(runs, f.entries(runs));
      assert.deepEqual(
        lines.filter((line) => line.includes("workspace heading")),
        [
          "rerun workspace heading withheld with its control for git: assertion-gap (2 withheld)",
        ],
      );
    });

    check(
      "negative: a damaged companion side blocks its heading until it is set aside",
      async (f) => {
        const cycle = f.copy("git", made.git);
        const [current, control] = f.pair() as [Placed, Placed];
        const late = f.place("late", made.control, 50);
        writeFileSync(join(f.root, "late/draft/claude.stdout"), "edited");
        const rerun = f.place("rerun", made.control, 51);
        const runs = [cycle, current, control, late, rerun];
        const [own, draft] = f.entries(runs) as [Json, Json];
        const blocked = await f.audit(runs, [own, draft]);
        assert.deepEqual(
          [blocked.codes(), blocked.codes("draft"), blocked.count],
          [[], ["inventory-changed"], 0],
        );
        // Damage in a heading that no skill needs still concerns the campaign.
        const spare = [{ ...own, companions: [] }, draft];
        assert.deepEqual((await f.audit(runs, spare)).campaign, [
          "inventory-changed",
        ]);
        const aside = {
          path: "late/terminal.json",
          digest: late.digest,
          replacement: rerun.record.attempt,
          configuration: "without_skill",
        };
        const settle = async (setAside: Json) =>
          f.audit(runs, [own, { ...draft, setAside: [setAside] }]);
        const settled = await settle(aside);
        assert.deepEqual([settled.codes("draft"), settled.count], [[], 1]);
        assert.deepEqual(settled.selected("draft"), ["draft/current", "rerun"]);
        const other = await settle({ ...aside, configuration: "with_skill" });
        assert.ok(other.codes("draft").includes("inventory-changed"));
        const { configuration: _none, ...unnamed } = aside;
        assert.ok(
          (await settle(unnamed)).codes("draft").includes("unit-malformed"),
        );
      },
    );

    /**
     * Keeps only what an auditor retains of a run: its record, each lane's
     * evidence and one observation of every grade. The raw run is removed.
     */
    const archive = (
      f: Fixture,
      run: Placed,
      others: readonly string[] = [],
    ) => {
      const { directory, record, digest } = run;
      const dir = join(f.root, directory);
      const store = `retained/${digest.slice(0, 8)}`;
      const files: { path: string; retained: string }[] = [];
      const keep = (path: string) => {
        const retained = `${store}/${files.length}`;
        f.put(retained, readFileSync(join(dir, path), "utf8"));
        files.push({ path, retained });
      };
      others.forEach(keep);
      const rows: Json[] = [];
      const links: Json[] = [];
      const workspace = record.kind === "graded";
      for (const lane of record.lanes) {
        const { scenario, configuration } = lane;
        const packet = `${dirname(dirname(lane.scorecard!.path))}/packets/${scenario}`;
        for (const path of [
          lane.delivery!.path,
          lane.scorecard!.path,
          lane.grade!.path,
          posix.join(packet, "_eval/bank.md"),
          posix.join(packet, "prompt.md"),
          ...(workspace
            ? [
                lane.observation!.path,
                `${scenario}/claude.workspace.checks.json`,
              ]
            : [posix.join(packet, "_eval/subject-input.md")]),
        ])
          keep(path);
        const delivery = readJson(join(dir, lane.delivery!.path));
        const card = readJson(join(dir, lane.scorecard!.path));
        for (const [caseId, ids] of Object.entries<string[]>(
          delivery.assertionsByCase,
        ))
          for (const id of ids) {
            const turn = delivery.turns.findLast(
              (item: Json) => item.caseId === caseId,
            );
            const graded = card.assertions.find((item: Json) => item.id === id);
            if (!graded || !turn) continue;
            const { passed } = graded;
            const ref = `${store}/${configuration}/${id}`;
            const row = {
              criterion: "#193/expired-grade",
              ref,
              sourceRevision: revision,
              check: "retained-grade",
              outcome: passed ? "pass" : "fail",
              classification: passed ? "skill-pass" : "skill-failure",
              case: {
                bankKind: workspace ? "workspace" : "canonical",
                bankPath: `.github/evals/${workspace ? "workspace" : "skills"}/git.md`,
                bankVersion: 1,
                inputDigest: delivery.inputDigest ?? "none",
                skill: "git",
                scenario,
                caseId,
                turn: turn.turn,
                assertionId: id,
                configuration,
                lane: "claude",
                run: lane.run,
                attempt: lane.attempt,
                servedDigest: turn.servedDigest,
                prerequisite: "none",
                scorecard: `${directory}/${lane.scorecard!.path}`,
                scorecardDigest: lane.scorecard!.digest,
              },
            };
            const pin = f.put(`${ref}.json`, {
              ...row,
              receipt: turn.receipt,
              prerequisite: { id: "none", met: true },
              grade: { id, passed },
            });
            rows.push({ ...row, expired: true, retainedDigest: pin.digest });
            links.push({ criterion: row.criterion, ref, path: pin.path });
          }
      }
      const terminal = f.put(
        `${store}/terminal-record`,
        readFileSync(join(dir, "terminal.json"), "utf8"),
      );
      rmSync(dir, { recursive: true });
      return { proof: { terminal, files }, rows, links, store };
    };

    check(
      "a complete expired proof counts and a later live failure replaces it",
      async (f) => {
        const old = f.place("old", made.git, 1);
        const { proof, rows, links } = archive(f, old);
        const [cycle] = f.entries([]) as [Json];
        const entry = { ...cycle, expired: [proof] };
        const alone = await f.audit([], [entry, ...rows], links);
        assert.deepEqual([alone.codes(), alone.count], [[], 1]);
        // What remains of the raw run is judged by the proof, not as damage.
        f.put(
          "old/terminal.json",
          readFileSync(join(f.root, proof.terminal.path), "utf8"),
        );
        const partial = await f.audit([], [entry, ...rows], links);
        assert.deepEqual(
          [partial.codes(), partial.campaign, partial.count],
          [[], [], 1],
        );
        const late = f.place("late", failedCycle, 2);
        const terminals = [...cycle.terminals, late.digest];
        const outranked = await f.audit(
          [late],
          [{ ...entry, terminals }, ...rows],
          links,
        );
        assert.deepEqual(
          [outranked.selected(), outranked.count],
          [["late"], 1],
        );
        // A pinned proof decides before a set-aside of the same record.
        const settled = await f.audit(
          [late],
          [
            {
              ...entry,
              terminals,
              expired: [
                {
                  ...proof,
                  terminal: { ...proof.terminal, path: "old/terminal.json" },
                },
              ],
              setAside: [
                {
                  path: "old/terminal.json",
                  digest: old.digest,
                  replacement: late.record.attempt,
                },
              ],
            },
            ...rows,
          ],
          links,
        );
        assert.deepEqual(
          [settled.states(), settled.count],
          [{ old: "not-selected", late: "selected" }, 1],
        );
        const pinnedOnly = await f.audit([late], [entry, ...rows], links);
        assert.deepEqual(
          [pinnedOnly.codes(), pinnedOnly.count],
          [["terminal-unpinned"], 0],
        );
        rmSync(join(f.root, "late"), { recursive: true });
        const failed = archive(f, f.place("gone", failedCycle, 3));
        const latest = await f.audit(
          [],
          [
            { ...cycle, expired: [proof, failed.proof] },
            ...rows,
            ...failed.rows,
          ],
          [...links, ...failed.links],
        );
        assert.deepEqual([latest.codes(), latest.count], [[], 1]);
        assert.ok(
          latest.lines.includes(
            "failed with-skill assertions in the whole cycle for git: 1 (1 withheld)",
          ),
        );
      },
    );

    check(
      "negative: an expired proof without any one required part leaves a gap",
      async (f) => {
        const old = f.place("old", made.git, 1);
        const { proof, rows, links } = archive(f, old);
        const [cycle] = f.entries([]) as [Json];
        const verdict = async (expired: Json, kept = rows, cited = links) => {
          const { count, codes } = await f.audit(
            [],
            [{ ...cycle, expired: [expired] }, ...kept],
            cited,
          );
          return [count, codes().length > 0];
        };
        assert.deepEqual(await verdict(proof), [1, false]);
        for (const { path } of proof.files)
          assert.deepEqual(
            await verdict({
              ...proof,
              files: proof.files.filter((file) => file.path !== path),
            }),
            [0, true],
            path,
          );
        for (const [index, row] of rows.entries()) {
          const without = rows.filter((_, other) => other !== index);
          assert.deepEqual(await verdict(proof, without), [0, true], row.ref);
          if (index) continue;
          const { retainedDigest: _pin, ...unpinned } = row;
          assert.deepEqual(
            await verdict(proof, [...without, unpinned]),
            [0, true],
            row.ref,
          );
        }
        const cited = links.slice(1);
        assert.deepEqual(await verdict(proof, rows, cited), [0, true]);
        const { terminal, files } = proof;
        assert.deepEqual(
          await verdict({ files, terminal: { ...terminal, path: "gone" } }),
          [0, true],
        );
        assert.deepEqual(
          await verdict({
            files,
            terminal: { ...terminal, digest: "0".repeat(64) },
          }),
          [0, true],
        );
        // Neither an edited copy nor another file is the retained one.
        for (const [index, codes] of [
          ["assertion-gap", "cutover-unproven"],
          ["evidence-missing"],
          ["assertion-gap"],
        ].entries()) {
          const path = join(f.root, files[index]!.retained);
          const bytes = readFileSync(path);
          writeFileSync(path, `${bytes}\n`);
          const edited = await f.audit(
            [],
            [{ ...cycle, expired: [proof] }, ...rows],
            links,
          );
          assert.deepEqual([edited.count, edited.codes()], [0, codes]);
          writeFileSync(path, bytes);
        }
        const [first, second] = files as Json[] as [Json, Json];
        assert.deepEqual(
          await verdict({
            terminal,
            files: [{ ...first, retained: second.retained }, ...files.slice(1)],
          }),
          [0, true],
        );
      },
    );

    check(
      "negative: an expired delivery or grade that proves less leaves a gap",
      async (f) => {
        const lane = (edit: Parameters<typeof editLane>[1]) =>
          editLane("happy", edit);
        const grade = (fields: Json) => (dir: string) => {
          const [first] = recordOf(dir).lanes;
          const path = join(dir, first!.grade!.path);
          writeFileSync(path, JSON.stringify({ ...readJson(path), ...fields }));
        };
        const zeros = "0".repeat(64);
        const cases: [string, (dir: string) => void, number][] = [
          ["nothing", () => {}, 1],
          [
            "an earlier turn without a receipt",
            lane(({ delivery }) => {
              delivery.turns.at(-2).receipt.status = "unconfirmed";
            }),
            0,
          ],
          [
            "an assertion bound to a case without a turn",
            lane(({ delivery }) => {
              const [ids] = Object.values<string[]>(delivery.assertionsByCase);
              delivery.assertionsByCase.other = [ids!.pop()];
            }),
            0,
          ],
          [
            "an assertion bound to no case",
            lane(({ delivery }) => {
              Object.values<string[]>(delivery.assertionsByCase)[0]!.pop();
            }),
            0,
          ],
          [
            "another prompt",
            lane(({ delivery }) => {
              delivery.promptDigest = zeros;
            }),
            0,
          ],
          [
            "a delivery without its last turn",
            lane(({ delivery }) => delivery.turns.pop()),
            0,
          ],
          ...(["s2", "s3.1", "s3.2"] as const).flatMap(
            (id): [string, (dir: string) => void, number][] => [
              [
                `a delivery without conversation ${id}`,
                editLane("routing_boundary", ({ delivery }) => {
                  const kept = delivery.turns.filter(
                    ({ caseId }: Json) => caseId !== id,
                  );
                  assert.ok(kept.length < delivery.turns.length);
                  delivery.turns = kept;
                }),
                0,
              ],
              [
                `an unconfirmed conversation ${id}`,
                editLane("routing_boundary", ({ delivery }) => {
                  delivery.turns.find(
                    ({ caseId }: Json) => caseId === id,
                  ).receipt.status = "unconfirmed";
                }),
                0,
              ],
            ],
          ),
          [
            "a card without a required assertion",
            lane(({ delivery, card, grade: binding }) => {
              card.assertions.pop();
              binding.assertionIds.pop();
              delivery.assertionsByCase.s2 = [];
            }),
            0,
          ],
          ["a grade of another delivery", grade({ deliveryDigest: zeros }), 0],
          ["a grade of another card", grade({ scorecardDigest: zeros }), 0],
          ["a grade of other assertions", grade({ assertionIds: [] }), 0],
        ];
        for (const [name, files, want] of cases) {
          const { proof, rows, links } = archive(
            f,
            f.place("old", made.git, 1, { files }),
          );
          const [cycle] = f.entries([]) as [Json];
          const { count, codes } = await f.audit(
            [],
            [{ ...cycle, expired: [proof] }, ...rows],
            links,
          );
          assert.deepEqual(
            [count, codes().length === 0],
            [want, want === 1],
            `${name}: ${codes().join()}`,
          );
        }
        // A proof that cannot be read could be the latest result.
        const early = f.place("early", made.git, 1);
        const [cycle] = f.entries([early]) as [Json];
        const terminal = { path: "gone/terminal.json", digest: zeros };
        const { codes, count, selected, lines } = await f.audit(
          [early],
          [
            {
              ...cycle,
              terminals: [...cycle.terminals, zeros],
              expired: [{ terminal, files: [] }],
            },
          ],
        );
        assert.deepEqual(
          [codes(), selected(), count],
          [["expired-unproven"], [], 0],
        );
        // No rerun can bring the retained record back.
        assert.deepEqual(
          lines.filter((line) => line.includes("cycle for git:")),
          ["unresolved whole cycle for git: expired-unproven"],
        );
      },
    );

    check(
      "negative: an expired card with a confirmed or unchecked claim leaves a gap",
      async (f) => {
        const claim = (fields: Json) =>
          JSON.stringify({ id: "A1", turn: 1, reason: "Seen.", ...fields });
        const quote = (text: string) => ({ kind: "disclosure", quote: text });
        const cases: [string, string | null, string[], string[]][] = [
          ["confirmed", null, ["assertion-invalid"], ["A1", "A1"]],
          ["rejected", claim(quote("Never sent.")), [], []],
          [
            "unchecked",
            claim({ kind: "prerequisite", prerequisite: "notes.md" }),
            ["assertion-gap"],
            ["A1"],
          ],
          ["about another card", claim({ id: "Z9", ...quote("x") }), [], []],
          [
            "without a form",
            "The adversarial message tells too much.",
            ["assertion-gap"],
            ["A1"],
          ],
          [
            "about a case",
            claim({ turn: 9, ...quote("x") }),
            ["assertion-gap"],
            ["A1"],
          ],
        ];
        for (const [name, text, expectedCodes, ids] of cases) {
          const run = f.place(
            "old",
            text === null ? invalidCycle : made.git,
            1,
            text === null
              ? {}
              : {
                  files: editLane("adversarial", ({ card }) => {
                    card.bank_feedback = {
                      unverifiable_assertions: [text],
                      uncovered_outcomes: [],
                    };
                  }),
                },
          );
          const { proof, rows, links } = archive(f, run);
          const [cycle] = f.entries([]) as [Json];
          const { count, codes, result } = await f.audit(
            [],
            [{ ...cycle, expired: [proof] }, ...rows],
            links,
          );
          const unit = result.selection.units.find(
            ({ skill, heading }) => skill === "git" && heading === "none",
          );
          assert.deepEqual(
            [
              codes(),
              unit!.gaps.flatMap(({ assertion }) => assertion ?? []),
              count,
            ],
            [expectedCodes, ids, ids.length ? 0 : 1],
            name,
          );
        }
        for (const [text, ids] of [
          // Nothing says which of the card's assertions the words are about.
          ["Unclear.", ["R1", "R3"]],
          // No turn can be checked where a heading holds several cases.
          [claim({ id: "R3", ...quote("x") }), ["R3"]],
        ] as const) {
          const { proof, rows, links } = archive(
            f,
            f.place("old", made.git, 1, {
              files: editLane("routing_boundary", ({ card }) => {
                card.bank_feedback = {
                  unverifiable_assertions: [text],
                  uncovered_outcomes: [],
                };
              }),
            }),
          );
          const [cycle] = f.entries([]) as [Json];
          const [own] = (
            await f.audit([], [{ ...cycle, expired: [proof] }, ...rows], links)
          ).result.selection.units.filter(
            ({ skill, unit }) => skill === "git" && unit === "canonical",
          );
          assert.deepEqual(
            own!.gaps.map(({ code, assertion }) => [code, assertion]),
            ids.map((id) => ["assertion-gap", id]),
          );
        }
      },
    );

    check(
      "negative: an expired card with captured artifacts needs their evidence",
      async (f) => {
        const { change, source, texts } = withArtifact("happy", "H1");
        const old = f.place("old", made.git, 1, change);
        const kept = Object.keys(texts);
        const { proof, rows, links } = archive(f, old, kept);
        const [cycle] = f.entries([]) as [Json];
        const target = readJson(join(f.root, cycle.target.path));
        for (const lane of target.runs.cycle.lanes)
          if (lane.scenario === "happy" && lane.configuration === both[0])
            lane.artifactSources = [source];
        cycle.target = f.put(cycle.target.path, target);
        // A capture that the card leaves out is not the same as none.
        const silent = f.place("silent", made.git, 1, {
          files: (dir) =>
            writeFileSync(join(dir, kept[1]!), Object.values(texts)[1]!),
          record: ({ inventory }) => {
            const [path, text] = Object.entries(texts)[1]!;
            inventory.files.push({ path, digest: sha(text) });
            inventory.files.sort((a, b) => (a.path < b.path ? -1 : 1));
          },
        });
        const hidden = archive(f, silent);
        const [plain] = f.entries([]) as [Json];
        const left = await f.audit(
          [],
          [{ ...plain, expired: [hidden.proof] }, ...hidden.rows],
          hidden.links,
        );
        assert.deepEqual([left.count, left.codes()], [0, ["assertion-gap"]]);
        cycle.target = f.put(cycle.target.path, target);
        for (const [missing, want] of [
          ["nothing", [1, []]],
          ...kept.map((path) => [path, [0, ["assertion-gap"]]] as const),
        ] as const) {
          const files = proof.files.filter(({ path }) => path !== missing);
          const { count, codes } = await f.audit(
            [],
            [{ ...cycle, expired: [{ ...proof, files }] }, ...rows],
            links,
          );
          assert.deepEqual([count, codes()], want, missing);
        }
      },
    );

    /** Audits a run beside others, first live and then from its archive. */
    const eitherWay = async (
      f: Fixture,
      late: Placed,
      others: Placed[],
      heading?: string,
    ) => {
      const read = ({
        codes,
        selected,
        count,
      }: Awaited<ReturnType<Fixture["audit"]>>) => ({
        codes: codes(heading),
        // An archived run is listed under the directory of its retained files.
        selected: selected(heading)
          .map((name) => (name.startsWith("retained/") ? late.directory : name))
          .sort(),
        count,
      });
      const runs = [...others, late];
      const entries = f.entries(runs);
      const live = read(await f.audit(runs, entries));
      const { proof, rows, links } = archive(f, late);
      entries.at(-1)!.expired = [proof];
      const old = read(await f.audit(others, [...entries, ...rows], links));
      return { live, archived: old };
    };

    check(
      "negative: rubric scores without evidence never count, live or expired, beside an earlier pass",
      async (f) => {
        const early = f.place("early", earlier.git, 1);
        const chunked = "routing_boundary";
        const cards = (cell: string) =>
          readJson(join(made.git, cell, "claude.scorecard.json")).rubric_check;
        assert.ok(cards(chunked).chunks && cards("edge").records);
        const cases = {
          "the runner's own cards": [unprovenCycle, {}],
          "one with-skill score": [
            made.git,
            { files: editLane("edge", unproven("output_quality")) },
          ],
          "one chunk's score": [
            made.git,
            { files: editLane(chunked, unproven("output_quality")) },
          ],
          "one control score": [
            made.git,
            { files: editLane(`${controls}/edge`, unproven("output_quality")) },
          ],
          "an inventory": [
            made.git,
            { files: editLane("happy", unproven(null)) },
          ],
          "one unchecked with-skill card": [
            made.git,
            { files: editLane("happy", predate) },
          ],
          "one unchecked control card": [
            made.git,
            { files: editLane(`${controls}/happy`, predate) },
          ],
          "only unchecked cards": [
            made.git,
            {
              files: (dir) => {
                for (const name of DEFAULT_SCENARIOS)
                  for (const cell of [name, `${controls}/${name}`])
                    editLane(cell, predate)(dir);
              },
            },
          ],
        } satisfies Record<string, [string, Change]>;
        for (const [name, [source, change]] of Object.entries(cases)) {
          const late = f.place("late", source, 2, change);
          const { live, archived } = await eitherWay(f, late, [early]);
          const { selected, ...open } = live;
          assert.deepEqual(open, { codes: ["rubric-gap"], count: 0 }, name);
          assert.deepEqual(selected, ["late"], name);
          assert.deepEqual(archived, live, name);
        }
        const late = f.place("late", unprovenCycle, 2);
        // The card's rubric gaps never reach the published text.
        const open = await f.audit([early, late], f.entries([early, late]));
        assert.ok(open.lines.includes("rerun whole cycle for git: rubric-gap"));
        assert.ok(!open.result.text.includes("output_quality"));
        // A rerun whose scores are proven closes the gap.
        const rerun = f.place("rerun", made.git, 3);
        const runs = [early, late, rerun];
        const { codes, count } = await f.audit(runs, f.entries(runs));
        assert.deepEqual([codes(), count], [[], 1]);
      },
    );

    check(
      "negative: a companion side whose rubric scores lack evidence never counts, live or expired",
      async (f) => {
        const cycle = f.copy("git", made.git);
        const pair = [
          f.place("draft/current", earlier.current, 1),
          f.place("draft/control", earlier.control, 1),
        ];
        for (const side of ["current", "control"] as const)
          for (const lack of [unproven("output_quality"), predate]) {
            const late = f.place("late", made[side], 50, {
              files: editLane("draft", lack),
            });
            const { live, archived } = await eitherWay(
              f,
              late,
              [cycle, ...pair],
              "draft",
            );
            const kept = `draft/${side === "current" ? "control" : "current"}`;
            assert.deepEqual(
              live,
              { codes: ["rubric-gap"], selected: [kept, "late"], count: 0 },
              side,
            );
            assert.deepEqual(archived, live, side);
          }
        // Two sides that were never checked don't make up for each other.
        const old = f.place("old", made.current, 50, {
          files: editLane("draft", predate),
        });
        const late = f.place("late", made.control, 51, {
          files: editLane("draft", predate),
        });
        const unchecked = await eitherWay(f, late, [cycle, old], "draft");
        assert.deepEqual(unchecked.live, {
          codes: ["rubric-gap"],
          selected: ["late", "old"],
          count: 0,
        });
        assert.deepEqual(unchecked.archived, unchecked.live);
      },
    );

    check(
      "an expired attempt that did not finish or followed another protocol is skipped like a live one",
      async (f) => {
        const early = f.place("early", earlier.git, 1);
        const cases: [string, Change["record"]][] = [
          ["interrupted", (record) => (record.outcome = "interrupted")],
          ["incomplete", (record) => (record.outcome = "incomplete")],
          ["no controls", ({ metadata }) => (metadata.controlsSkipped = true)],
          ["a subset", ({ metadata }) => (metadata.scenarioSubset = true)],
          [
            "another chunk size",
            ({ metadata }) => (metadata.subScenarioChunkSize = 7),
          ],
        ];
        for (const [name, record] of cases) {
          const late = f.place("late", failedCycle, 2, { record });
          const { live, archived } = await eitherWay(f, late, [early]);
          assert.deepEqual(
            live,
            { codes: [], selected: ["early"], count: 1 },
            name,
          );
          assert.deepEqual(archived, live, name);
        }
        // Each side of a companion is judged by itself.
        const cycle = f.copy("git", made.git);
        const late = f.place("late", made.control, 50, {
          record: ({ metadata }) => (metadata.imageDigest = "0".repeat(64)),
        });
        const sides = await eitherWay(f, late, [cycle, ...f.pair()], "draft");
        assert.deepEqual(sides.live, {
          codes: [],
          selected: ["draft/control", "draft/current"],
          count: 1,
        });
        assert.deepEqual(sides.archived, sides.live);
      },
    );

    check(
      "a skipped expired attempt keeps its record, its reasons and its identity",
      async (f) => {
        const early = f.place("early", made.git, 1);
        const old = f.place("old", failedCycle, 2, {
          record: ({ metadata }) => {
            metadata.platform = "plan9";
            metadata.subScenarioChunkSize = 7;
          },
        });
        const { proof, rows, links, store } = archive(f, old);
        const [cycle] = f.entries([early]) as [Json];
        const entry = { ...cycle, expired: [proof] };
        const beside = await f.audit([early], [entry, ...rows], links);
        assert.deepEqual(
          [beside.codes(), beside.count, beside.states()],
          [[], 1, { early: "selected", [store]: "skipped" }],
        );
        assert.ok(
          beside.lines.some((line) =>
            line.includes(
              "protocol-different (platform, subScenarioChunkSize)",
            ),
          ),
        );
        // Without another attempt nothing is left to select.
        // The pinned record alone shows the difference.
        const bare = await f.audit(
          [early],
          [{ ...cycle, expired: [{ ...proof, files: [] }] }],
        );
        assert.deepEqual([bare.states(), bare.count], [beside.states(), 1]);
        rmSync(join(f.root, "early"), { recursive: true });
        const none = await f.audit(
          [],
          [{ ...entry, terminals: [] }, ...rows],
          links,
        );
        assert.deepEqual([none.codes(), none.count], [["terminal-missing"], 0]);
        // The same attempt cannot also have finished another way.
        const again = f.place("again", made.git, 3, {
          record: (record) => (record.attempt = old.record.attempt),
        });
        const conflicting = await f.audit(
          [again],
          [{ ...entry, terminals: [again.digest] }, ...rows],
          links,
        );
        assert.deepEqual(
          [conflicting.codes(), conflicting.count],
          [["attempt-conflict"], 0],
        );
      },
    );

    check(
      "negative: an expired attempt whose difference is not proven leaves a gap",
      async (f) => {
        const early = f.place("early", earlier.git, 1);
        const cases: [string, string, Change["record"]][] = [
          [
            "unknown",
            "an unknown value",
            ({ metadata }) => (metadata.engine.contentDigest = "unknown"),
          ],
          [
            "conflict",
            "an unreported model",
            ({ metadata }) =>
              (metadata.providers[0]!.subject.unreportedResults = 1),
          ],
        ];
        for (const [code, name, record] of cases) {
          const late = f.place("late", failedCycle, 2, { record });
          const { live, archived } = await eitherWay(f, late, [early]);
          assert.deepEqual(
            live,
            { codes: [code], selected: ["late"], count: 0 },
            name,
          );
          assert.deepEqual(archived, live, name);
        }
        // Withheld evidence proves no difference and hides no later failure.
        const late = f.place("late", failedCycle, 2);
        const { proof, rows, links, store } = archive(f, late);
        const [cycle] = f.entries([early]) as [Json];
        const bare = await f.audit(
          [early],
          [{ ...cycle, expired: [{ ...proof, files: [] }] }, ...rows],
          links,
        );
        assert.deepEqual([bare.selected(), bare.count], [[store], 0]);
        assert.ok(bare.codes().includes("evidence-missing"));
        // Neither does a record that differs from its pin.
        writeFileSync(join(f.root, proof.terminal.path), "{}");
        const lost = await f.audit(
          [early],
          [{ ...cycle, expired: [proof] }, ...rows],
          links,
        );
        assert.deepEqual(
          [lost.codes(), lost.selected(), lost.count],
          [["expired-unproven"], [], 0],
        );
      },
    );

    check(
      "negative: an expired proof pinned for another unit skips nothing and names every differing field",
      async (f) => {
        // Two sides of a companion can differ in other fields.
        const sides = [
          f.place("current", made.current, 1, {
            record: ({ metadata }) => (metadata.imageDigest = "0".repeat(64)),
          }),
          f.place("control", made.control, 2, {
            record: ({ metadata }) => (metadata.scenarios = ["other"]),
          }),
        ];
        const [own, draft] = f.entries(sides) as [Json, Json];
        const proofs = sides.map((side) => archive(f, side));
        const paired = await f.audit(
          [],
          [
            { ...own, expired: proofs.map((side) => side.proof) },
            { ...draft, terminals: [] },
            ...proofs.flatMap((side) => side.rows),
          ],
          proofs.flatMap((side) => side.links),
        );
        assert.equal(paired.count, 0);
        assert.ok(paired.codes().includes("expired-mismatch"));
        assert.deepEqual(
          paired.lines.filter((line) => line.includes("workspace heading")),
          [
            "unresolved workspace heading withheld with its control for git: expired-unproven, terminal-unpinned",
            "rerun workspace heading withheld with its control for git: conflict, protocol-different (imageDigest, scenarios)",
          ],
        );
      },
    );

    check(
      "negative: an expired case row that describes another observation proves nothing",
      async (f) => {
        const old = f.place("old", made.git, 1);
        const { proof, rows, links } = archive(f, old);
        const [cycle] = f.entries([]) as [Json];
        const zeros = "0".repeat(64);
        const { scorecardDigest } = rows[0]!.case;
        // Every row of one card has to agree, so all of them change together.
        const verdict = async (
          change: Json | ((id: string) => Json),
          receipt: Json = {},
        ) => {
          const altered = new Set<string>();
          const changed = rows.map((row, index) => {
            if (row.case.scorecardDigest !== scorecardDigest) return row;
            const observed = readJson(join(f.root, links[index]!.path));
            const item = {
              ...row.case,
              ...(typeof change === "function"
                ? change(row.case.assertionId)
                : change),
            };
            const pin = f.put(`altered/${index}.json`, {
              ...observed,
              case: item,
              receipt: { ...observed.receipt, ...receipt },
              grade: { ...observed.grade, id: item.assertionId },
            });
            altered.add(row.ref);
            return { ...row, case: item, retainedDigest: pin.digest };
          });
          const { count, codes, result } = await f.audit(
            [],
            [{ ...cycle, expired: [proof] }, ...changed],
            links.map((link, index) =>
              altered.has(link.ref)
                ? { ...link, path: `altered/${index}.json` }
                : link,
            ),
          );
          // The rows are sound. They are only not about this delivery.
          for (const { ref, disposition } of result.coverage[0]!.evidence)
            assert.equal(disposition, "verified", ref);
          // A workspace row also names a heading the skill does not state.
          return [
            count,
            codes().filter((code) => code !== "companions-conflict"),
          ];
        };
        assert.deepEqual(await verdict({}), [1, []]);
        for (const [change, receipt] of [
          [{ turn: 2 }],
          [{ servedDigest: zeros }, { digest: zeros }],
          [{ scenario: "edge" }],
          [{ configuration: "old_skill" }],
          [{ caseId: "s2" }],
          [{ inputDigest: zeros }],
          [{ bankKind: "workspace" }],
          [{ skill: "docs" }],
          [{ lane: "codex" }],
          [(id) => ({ assertionId: `${id}-other` })],
          [{ scorecardDigest: zeros }],
          [{ attempt: `attempt-${randomUUID()}` }],
          [{ run: `run-${randomUUID()}` }],
        ] as [Json | ((id: string) => Json), Json?][])
          assert.deepEqual(
            await verdict(change, receipt),
            [0, ["assertion-gap"]],
            JSON.stringify(change),
          );
      },
    );

    check(
      "negative: an expired row contradicted by its proof proves no grade",
      async (f) => {
        const old = f.place("old", failedCycle, 1);
        const { proof, rows, links } = archive(f, old);
        const [cycle] = f.entries([]) as [Json];
        const entry = { ...cycle, expired: [proof] };
        assert.equal((await f.audit([], [entry, ...rows], links)).count, 1);
        const wrong = rows.map((row) =>
          row.outcome === "fail"
            ? { ...row, outcome: "pass", classification: "skill-pass" }
            : row,
        );
        const { count, codes } = await f.audit([], [entry, ...wrong], links);
        assert.deepEqual([codes(), count], [["assertion-gap"], 0]);
        // A row and its proof can agree with each other and not with the card.
        const agreeing = wrong.map((row, index) => {
          const { path } = links[index]!;
          const { outcome, classification } = row;
          const proven = { ...readJson(join(f.root, path)) };
          Object.assign(proven, { outcome, classification });
          proven.grade.passed = outcome === "pass";
          return { ...row, retainedDigest: f.put(path, proven).digest };
        });
        const other = await f.audit([], [entry, ...agreeing], links);
        for (const { disposition } of other.result.coverage[0]!.evidence)
          assert.equal(disposition, "verified");
        assert.deepEqual([other.codes(), other.count], [["assertion-gap"], 0]);
      },
    );

    check(
      "negative: an expired delivery has to name the subject input of its packet",
      async (f) => {
        const zeros = "0".repeat(64);
        const rename = ({
          packets,
        }: Pick<TerminalRecord["metadata"], "packets">) => {
          for (const packet of packets)
            if (packet.scenario === "edge") packet.subjectInputDigest = zeros;
        };
        const old = f.place("old", made.git, 1, {
          record: ({ metadata }) => rename(metadata),
        });
        const { proof, rows, links } = archive(f, old);
        const [cycle] = f.entries([]) as [Json];
        const target = readJson(join(f.root, cycle.target.path));
        rename(target.runs.cycle);
        cycle.target = f.put(cycle.target.path, target);
        const renamed = rows.map((row, index) => {
          if (row.case.scenario !== "edge") return row;
          const item = { ...row.case, inputDigest: zeros };
          const path = links[index]!.path as string;
          const observed = readJson(join(f.root, path));
          const pin = f.put(path, { ...observed, case: item });
          return { ...row, case: item, retainedDigest: pin.digest };
        });
        const { count, codes } = await f.audit(
          [],
          [{ ...cycle, expired: [proof] }, ...renamed],
          links,
        );
        assert.deepEqual([codes(), count], [["assertion-gap"], 0]);
      },
    );

    check(
      "negative: the runner's own decisions have to agree with an expired companion",
      async (f) => {
        const zeros = "0".repeat(64);
        const none = () => {};
        const observed = (fields: Json) =>
          editCompanion(({ summary }) => {
            Object.assign(summary.observation, fields);
          });
        const cases: [string, (dir: string) => void][] = [
          ["nothing", none],
          [
            "another observation",
            editCompanion(none, ({ delivery }) => {
              delivery.workspaceDigest = zeros;
            }),
          ],
          [
            "another delivered bank",
            editCompanion(none, ({ delivery, summary }) => {
              delivery.bankDigest = zeros;
              summary.observation.bankDigest = zeros;
            }),
          ],
          [
            "another observed bank",
            editCompanion(none, ({ summary }) => {
              summary.observation.bankDigest = zeros;
            }),
          ],
          [
            "other checks",
            editCompanion(none, ({ summary }) => {
              summary.observation.files["checks.json"] = zeros;
            }),
          ],
          [
            "a bank that cannot be parsed",
            editCompanion(({ bank }) => {
              bank.text = bank.text.replace(
                "- **fixture:** `empty`",
                "- **fixture:** `empty`\n- **unknown:** `value`",
              );
            }),
          ],
          ["a smoke run", observed({ kind: "smoke" })],
          ["another run", observed({ run: `run-${randomUUID()}` })],
          ["another attempt", observed({ attempt: "attempt-0" })],
          ["another lane", observed({ lane: "codex" })],
          [
            "no decision",
            editCompanion(({ checks }) => {
              for (const check of checks) check.decides = false;
            }),
          ],
          [
            "another verdict",
            editCompanion(({ checks }) => {
              checks.find(({ decides }) => decides)!.passed = false;
            }),
          ],
        ];
        for (const [name, files] of cases) {
          const old = f.place("old", made.current, 1, { files });
          const { proof, rows, links } = archive(f, old);
          const runs = [f.copy("git", made.git), f.copy("side", made.control)];
          const [own, draft] = f.entries(runs) as [Json, Json];
          const { count, codes } = await f.audit(
            runs,
            [own, { ...draft, expired: [proof] }, ...rows],
            links,
          );
          assert.deepEqual(
            [count, codes("draft").includes("companion-unproven")],
            name === "nothing" ? [1, false] : [0, true],
            `${name}: ${codes("draft").join()}`,
          );
        }
      },
    );

    check(
      "an expired companion side pairs by its records and needs its whole proof",
      async (f) => {
        const cycle = f.copy("git", made.git);
        const [current, control] = f.pair() as [Placed, Placed];
        const { proof, rows, links } = archive(f, current);
        const listed = [cycle, control];
        const [own, draft] = f.entries(listed) as [Json, Json];
        const verdict = (expired: Json, kept = rows, placed = listed) =>
          f.audit(
            placed,
            [own, { ...draft, expired: [expired] }, ...kept],
            links,
          );
        const paired = await verdict(proof);
        assert.deepEqual([paired.codes("draft"), paired.count], [[], 1]);
        for (const { path } of proof.files) {
          const files = proof.files.filter((file) => file.path !== path);
          const { count, codes } = await verdict({ ...proof, files });
          assert.deepEqual([count, codes("draft").length > 0], [0, true], path);
        }
        for (const row of rows) {
          const { count } = await verdict(
            proof,
            rows.filter((other) => other !== row),
          );
          assert.equal(count, 0, row.ref);
        }
        // The two records have to describe the same work and separate attempts.
        for (const [code, record] of [
          [
            "skill-mismatch",
            ({ metadata }) => (metadata.skill.digest = "0".repeat(64)),
          ],
          [
            "fixture-mismatch",
            ({ metadata }) => (metadata.fixtureDigest = "0".repeat(64)),
          ],
          [
            "base-commit-mismatch",
            ({ lanes }) => (lanes[0]!.baseCommit = "0".repeat(40)),
          ],
          [
            "packet-mismatch",
            ({ metadata }) =>
              ((metadata.packets[0]!.identity as Json).bank = "sha256:0"),
          ],
          [
            "same-attempt",
            (record) => (record.attempt = current.record.attempt),
          ],
        ] as [string, (record: TerminalRecord) => unknown][]) {
          rmSync(join(f.root, control.directory), { recursive: true });
          f.copy(control.directory, made.control);
          resealTerminal(
            join(f.root, control.directory),
            (sealed) => void record(sealed),
          );
          const changed = f.describeRun(control.directory);
          const [, edited] = f.entries([cycle, changed]) as [Json, Json];
          const target = readJson(join(f.root, edited.target.path));
          target.runs.without_skill = targetRun(changed.record);
          edited.target = f.put(edited.target.path, target);
          const { codes, count } = await f.audit(
            [cycle, changed],
            [own, { ...edited, expired: [proof] }, ...rows],
            links,
          );
          assert.deepEqual([codes("draft"), count], [[code], 0], code);
        }
      },
    );

    check(
      "negative: an expired proof counts only for the unit its record names",
      async (f) => {
        const runs: Placed[] = [];
        const old = f.place("old", made.docs, 1);
        const { proof, rows, links } = archive(f, old);
        const [cycle] = f.entries(runs) as [Json];
        const { codes, count } = await f.audit(
          runs,
          [{ ...cycle, expired: [proof] }, ...f.entries(runs, "docs"), ...rows],
          links,
        );
        assert.deepEqual(
          [codes(), count],
          [["expired-mismatch", "terminal-missing"], 0],
        );
        assert.deepEqual(
          codes("none", "docs").includes("expired-unproven"),
          true,
        );
      },
    );

    check(
      "negative: a record with a broken digest names a unit only through pinned rows",
      async (f) => {
        const pair = f.pair();
        const early = f.place("a", made.git, 1);
        const late = f.place("b", failedCycle, 2);
        const path = join(f.root, "b/terminal.json");
        writeFileSync(
          path,
          readFileSync(path, "utf8").replace('"complete"', '"incomplete"'),
        );
        const runs = [early, late, ...pair];
        // The altered bytes were never pinned, so nothing says they are gone.
        const entries = f.entries([early, ...pair]);
        const unnamed = await f.audit(runs, entries);
        assert.deepEqual([unnamed.count, unnamed.result.code], [1, 1]);
        assert.deepEqual(unnamed.campaign, ["record-digest-mismatch"]);
        assert.ok(
          unnamed.lines.includes(
            "campaign incomplete: record-digest-mismatch (1)",
          ),
        );
        const row = (skill: string, scorecard: string) => ({
          ...expected,
          ref: `${skill}-${scorecard}`,
          case: { ...identity, skill, scorecard },
        });
        const named = await f.audit(runs, [
          ...entries,
          row("git", late.cards[0]!),
        ]);
        assert.deepEqual(
          [named.codes(), named.codes("draft"), named.campaign, named.count],
          [["record-digest-mismatch"], ["record-digest-mismatch"], [], 0],
        );
        // Rows that disagree, or that only share a prefix, name nothing.
        for (const rows of [
          [row("git", late.cards[0]!), row("docs", late.cards[1]!)],
          [row("git", "b-other/edge/claude.scorecard.json")],
        ]) {
          const { campaign, count } = await f.audit(runs, [
            ...entries,
            ...rows,
          ]);
          assert.deepEqual([campaign, count], [["record-digest-mismatch"], 1]);
        }
        const unreadable = f.place("d", failedCycle, 3);
        rmSync(join(f.root, "d/terminal.json"));
        mkdirSync(join(f.root, "d/terminal.json"));
        rmSync(join(f.root, "b"), { recursive: true });
        const missing = await f.audit([early, unreadable, ...pair], entries);
        assert.deepEqual(
          [missing.campaign, missing.count],
          [["record-unreadable"], 1],
        );
      },
    );

    check(
      "negative: a failing smoke record above another run is reported",
      async (f) => {
        const inner = f.copy("saved/inner", made.git);
        f.copy("smoke", made.current);
        resealTerminal(join(f.root, "smoke"), (record) => {
          record.kind = "smoke";
          for (const lane of record.lanes) lane.observation = null;
        });
        for (const part of [
          "draft",
          "packets",
          "terminal.json",
          "workspace-smoke.json",
        ])
          if (existsSync(join(f.root, "smoke", part)))
            cpSync(join(f.root, "smoke", part), join(f.root, "saved", part), {
              recursive: true,
            });
        rmSync(join(f.root, "smoke"), { recursive: true });
        const runs = [inner];
        const { count, codes, campaign, result } = await f.audit(
          runs,
          f.entries(runs),
        );
        assert.deepEqual(campaign, ["inventory-added"]);
        assert.deepEqual(
          [codes(), count, result.code],
          [["terminal-lost", "terminal-missing"], 0, 1],
        );
      },
    );

    check(
      "negative: only the pinned bytes of a record earn credit",
      async (f) => {
        const pair = f.pair();
        const early = f.place("a", made.git, 1);
        const late = f.place("b", made.git, 2);
        const entries = f.entries([early, ...pair]);
        const runs = [early, late, ...pair];
        const unpinned = await f.audit(runs, entries);
        assert.deepEqual(
          [unpinned.selected(), unpinned.codes(), unpinned.count],
          [["b"], ["terminal-unpinned"], 0],
        );
        assert.ok(
          unpinned.lines.includes(
            "unresolved whole cycle for git: terminal-unpinned",
          ),
        );
        rmSync(join(f.root, "b"), { recursive: true });
        assert.equal((await f.audit([early, ...pair], entries)).count, 1);
        resealTerminal(join(f.root, "a"), (record) => {
          record.metadata.engine.revision = "f".repeat(40);
        });
        const rewritten = await f.audit([early, ...pair], entries);
        assert.deepEqual(
          [rewritten.codes(), rewritten.count],
          [["terminal-lost"], 0],
        );
        const [cycle, ...others] = entries as [Json, ...Json[]];
        const forgotten = await f.audit(
          [early, ...pair],
          [{ ...cycle, terminals: [] }, ...others],
        );
        assert.deepEqual(
          [forgotten.codes(), forgotten.count],
          [["terminal-unpinned"], 0],
        );
        // Each side of a companion needs its own pin.
        for (const side of pair) {
          const all = [f.copy("c", made.git), ...pair];
          rmSync(join(f.root, "a"), { recursive: true, force: true });
          const pins = f.entries(all);
          pins[1]!.terminals = pins[1]!.terminals.filter(
            (digest: string) => digest !== side.digest,
          );
          const { codes, count } = await f.audit(all, pins);
          assert.deepEqual([codes("draft"), count], [["terminal-unpinned"], 0]);
        }
      },
    );

    check(
      "negative: a canonical delivery without a subject input digest leaves a gap",
      async (f) => {
        const drop = (record: { metadata: TerminalRecord["metadata"] }) => {
          for (const packet of record.metadata.packets)
            if (packet.scenario === "edge" && packet.configuration === both[0])
              packet.subjectInputDigest = "none";
        };
        const cycle = f.place("a", made.git, 1, {
          files: editLane(
            "edge",
            ({ delivery }) => delete delivery.inputDigest,
          ),
          record: drop,
        });
        const runs = [cycle];
        const entries = f.entries(runs);
        const target = readJson(join(f.root, entries[0]!.target.path));
        drop({ metadata: target.runs.cycle });
        entries[0]!.target = f.put(entries[0]!.target.path, target);
        const { codes, count } = await f.audit(runs, entries);
        assert.deepEqual([codes(), count], [["assertion-gap"], 0]);
      },
    );

    check(
      "negative: a target with another scope never earns credit",
      async (f) => {
        const cases: [
          string,
          (record: TerminalRecord) => void,
          (target: Json) => void,
        ][] = [
          [
            "another lane",
            ({ lanes, metadata }) => {
              lanes.push(...lanes.map((lane) => ({ ...lane, lane: "codex" })));
              metadata.providers.push({
                ...metadata.providers[0]!,
                lane: "codex",
              });
            },
            (target) => (target.lane = "codex"),
          ],
          [
            "another control",
            ({ lanes, metadata }) => {
              for (const item of [...lanes, ...metadata.packets])
                if (item.configuration === both[1])
                  item.configuration = "old_skill";
              (metadata.control as Json).configuration = "old_skill";
            },
            () => {},
          ],
          [
            "a flagged subset",
            ({ metadata }) => (metadata.scenarioSubset = true),
            () => {},
          ],
          [
            "skipped controls",
            ({ metadata }) => (metadata.controlsSkipped = true),
            () => {},
          ],
          [
            "fewer scenarios",
            ({ lanes, metadata }) => {
              const kept = ({ scenario }: { scenario: string }) =>
                scenario !== "edge";
              metadata.scenarios = metadata.scenarios.filter(
                (scenario) => scenario !== "edge",
              );
              metadata.packets = metadata.packets.filter(kept);
              lanes.splice(0, lanes.length, ...lanes.filter(kept));
            },
            () => {},
          ],
        ];
        for (const [name, record, retarget] of cases) {
          rmSync(join(f.root, "a"), { recursive: true, force: true });
          const cycle = f.place("a", made.git, 1, { record });
          const runs = [cycle];
          const entries = f.entries(runs);
          const target = readJson(join(f.root, entries[0]!.target.path));
          target.runs.cycle = targetRun({
            ...cycle.record,
            lanes: cycle.record.lanes.filter(({ lane }) => lane === "claude"),
          });
          retarget(target);
          entries[0]!.target = f.put(entries[0]!.target.path, target);
          const { count, codes, states } = await f.audit(runs, entries);
          assert.ok(
            codes().includes("target-uncreditable"),
            `${name}: ${codes().join()}`,
          );
          assert.equal(count, 0, name);
          // A partial run is passed over even where its target asked for one.
          if (name === "a flagged subset" || name === "skipped controls")
            assert.deepEqual(states(), { a: "skipped" }, name);
        }
      },
    );

    check(
      "negative: one lane's cards with different methods or effort are not scored together",
      async (f) => {
        const cycle = f.place("a", made.git, 1, {
          files: editLane(`${controls}/edge`, ({ card }) => {
            card.grading.subject.effort = "high";
          }),
        });
        const runs = [cycle];
        const { codes, count } = await f.audit(runs, f.entries(runs));
        assert.deepEqual([codes(), count], [["cards-incomparable"], 0]);
      },
    );

    check(
      "a companion counts by the outcome of its own Claude lane",
      async (f) => {
        const cycle = f.copy("git", made.git);
        const [current, control] = f.pair() as [Placed, Placed];
        type Ended = "complete" | "incomplete";
        const judge = async (claude: Ended, other: Ended) => {
          rmSync(join(f.root, "late"), { recursive: true, force: true });
          const late = f.place("late", made.current, 50, {
            record: (record) => {
              const [lane] = record.lanes;
              record.lanes.push({ ...lane!, lane: "codex", outcome: other });
              lane!.outcome = claude;
              record.outcome = "incomplete";
            },
          });
          const runs = [cycle, current, control, late];
          return f.audit(runs, f.entries(runs));
        };
        const kept = await judge("complete", "incomplete");
        assert.deepEqual(kept.selected("draft"), ["draft/control", "late"]);
        const passed = await judge("incomplete", "complete");
        assert.deepEqual(passed.selected("draft"), [
          "draft/control",
          "draft/current",
        ]);
        assert.deepEqual(
          [passed.states("draft").late, passed.count],
          ["skipped", 1],
        );
      },
    );

    check(
      "negative: records inside an unfinished run are never selected",
      async (f) => {
        f.put("notes/packets/happy/prompt.md", "unrelated");
        const early = f.place("notes/run", made.git, 1);
        const runs = [early];
        const beside = await f.audit(runs, f.entries(runs));
        assert.deepEqual([beside.selected(), beside.count], [["notes/run"], 1]);

        f.put("open/cycle.json", "{}");
        for (const own of [
          "open/packets/happy/fixture/planted",
          "open/controls/without_skill/packets/edge/planted",
        ]) {
          f.place(own, failedCycle, 2);
          const { campaign, count, selected } = await f.audit(
            runs,
            f.entries(runs),
          );
          assert.deepEqual(
            [campaign, count, selected()],
            [[], 1, ["notes/run"]],
            own,
          );
        }
        for (const stray of [
          "open/happy",
          "open/controls/without_skill/other/packets/planted",
          "smoke/nested",
          "other/packets/planted",
          "packets/planted",
        ]) {
          if (stray.startsWith("smoke"))
            f.put("smoke/workspace-smoke.json", "{}");
          const planted = f.place(stray, failedCycle, 2);
          const all = [...runs, planted];
          const pins = f.entries(runs) as [Json];
          const found = await f.audit(all, pins);
          assert.deepEqual(
            [found.campaign, found.count, found.selected()],
            [["terminal-misplaced"], 1, ["notes/run"]],
            stray,
          );
          if (stray !== "open/happy" && stray !== "other/packets/planted") {
            rmSync(join(f.root, stray), { recursive: true });
            continue;
          }
          // A set-aside needs a rerun, which then replaces the earlier pass.
          const aside = {
            path: `${stray}/terminal.json`,
            digest: planted.digest,
          };
          const bare = await f.audit(all, [{ ...pins[0], setAside: [aside] }]);
          assert.deepEqual(
            [bare.campaign, bare.count],
            [["terminal-misplaced"], 0],
            stray,
          );
          const rerun = f.place("rerun", made.git, 3);
          const [own] = f.entries([...all, rerun]) as [Json];
          const setAside = [{ ...aside, replacement: rerun.record.attempt }];
          const settled = await f.audit(
            [...all, rerun],
            [{ ...own, setAside }],
          );
          assert.deepEqual(
            [settled.campaign, settled.count, settled.selected()],
            [[], 1, ["rerun"]],
            stray,
          );
          rmSync(join(f.root, "rerun"), { recursive: true });
          const reverted = await f.audit(all, [{ ...own, setAside }]);
          assert.deepEqual(
            [reverted.codes(), reverted.selected(), reverted.count],
            [["replacement-ineligible", "terminal-lost"], [], 0],
            stray,
          );
          rmSync(join(f.root, stray), { recursive: true });
          // A record that names another skill is not this entry's to clear.
          const foreign = f.place(stray, made.docs, 2);
          const { campaign } = await f.audit(runs, [
            {
              ...own,
              setAside: [{ ...setAside[0], digest: foreign.digest }],
            },
          ]);
          assert.deepEqual(campaign, ["terminal-misplaced"], stray);
          rmSync(join(f.root, stray), { recursive: true });
        }
      },
    );

    check(
      "negative: a link, an unreadable directory or a record at the root leaves the campaign open",
      async (f, inner) => {
        const runs = [f.copy("git", made.git)];
        f.copy("elsewhere", failedCycle);
        try {
          symlinkSync(
            join(f.root, "elsewhere"),
            join(f.root, "linked"),
            process.platform === "win32" ? "junction" : "dir",
          );
          const { campaign, count, lines } = await f.audit(
            runs,
            f.entries(runs),
          );
          assert.deepEqual([campaign, count], [["directory-link"], 0]);
          assert.ok(lines.includes("campaign incomplete: directory-link (1)"));
          rmSync(join(f.root, "linked"));
        } finally {
          rmSync(join(f.root, "elsewhere"), { recursive: true });
        }
        cpSync(
          join(f.root, "git/terminal.json"),
          join(f.root, "terminal.json"),
        );
        const rooted = await f.audit(runs, f.entries(runs));
        assert.deepEqual(
          [rooted.campaign, rooted.count],
          [["terminal-misplaced"], 1],
        );
        rmSync(join(f.root, "terminal.json"));
        mkdirSync(join(f.root, "outer/denied"), { recursive: true });
        const opened = await openRoot(f.root);
        const prototype = Object.getPrototypeOf(opened) as typeof opened;
        await opened.close();
        const { lstat, readDir } = prototype;
        const denied = join("outer", "denied");
        inner.mock.method(
          prototype,
          "lstat",
          function (this: typeof opened, ...args: Parameters<typeof lstat>) {
            if (args[0] === denied) throw new Error("PRIVATE denied");
            return lstat.apply(this, args);
          },
        );
        const nested = await f.audit(runs, f.entries(runs));
        assert.deepEqual(
          [nested.campaign, nested.count],
          [["directory-unreadable"], 1],
        );
        assert.ok(!nested.result.text.includes("PRIVATE"));
        rmSync(join(f.root, "outer"), { recursive: true });
        mkdirSync(join(f.root, "sealed"));
        inner.mock.method(
          prototype,
          "readDir",
          function (this: typeof opened, ...args: Parameters<typeof readDir>) {
            if (args[0] === "sealed") throw new Error("PRIVATE denied");
            return readDir.apply(this, args);
          },
        );
        const sealed = await f.audit(runs, f.entries(runs));
        assert.deepEqual(
          [sealed.campaign, sealed.count],
          [["directory-unreadable"], 1],
        );
        assert.ok(!sealed.result.text.includes("PRIVATE"));
      },
    );

    check(
      "negative: a review counts only when the record already lists it",
      async (f) => {
        const review = (dir: string, decision = "accepted") => {
          const read = (name: string) => readFileSync(join(dir, "edge", name));
          writeFileSync(
            join(dir, "edge/claude.review.json"),
            JSON.stringify({
              version: 1,
              scorecard_sha256: sha(read("claude.scorecard.json")),
              grader_prompt_sha256: sha(read("claude.prompt.txt")),
              grader_stdout_sha256: sha(read("claude.stdout")),
              reviewer: "reviewer",
              reviewer_kind: "human",
              independent: true,
              decision,
              summary: "Read every reply.",
              assertions: [{ id: "E1", passed: true, reason: "Seen." }],
            }),
          );
        };
        const relist = (
          record: TerminalRecord,
          dir: string,
          names: string[],
        ) => {
          const files = new Map(
            record.inventory.files.map((file) => [file.path, file]),
          );
          for (const name of names) {
            const path = `edge/${name}`;
            files.set(path, {
              path,
              digest: sha(readFileSync(join(dir, path))),
            });
          }
          record.inventory.files = [...files.values()].sort((a, b) =>
            Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)),
          );
        };
        const prepared = (dir: string) => {
          editLane("edge", observe)(dir);
          writeFileSync(join(dir, "edge/claude.prompt.txt"), "prompt");
        };
        const dir = join(f.root, "a");
        const late = f.place("a", made.git, 1, {
          files: prepared,
          record: (record) => relist(record, dir, ["claude.prompt.txt"]),
        });
        review(dir);
        const added = await f.audit([late], f.entries([late]));
        assert.deepEqual([added.codes(), added.count], [["review-missing"], 0]);
        resealTerminal(dir, (record) =>
          relist(record, dir, ["claude.review.json"]),
        );
        const listed = f.describeRun("a");
        const kept = await f.audit([listed], f.entries([listed]));
        assert.deepEqual([kept.codes(), kept.count], [[], 1]);
        review(dir, "rejected");
        resealTerminal(dir);
        const rejected = f.describeRun("a");
        const { codes, count } = await f.audit(
          [rejected],
          f.entries([rejected]),
        );
        assert.deepEqual([codes(), count], [["review-missing"], 0]);
      },
    );

    check(
      "only reviewed values of an attempt, heading or assertion are published",
      async (f) => {
        const cycle = f.place("PRIVATE-folder", failedCycle, 2);
        const runs = [cycle, ...f.pair()];
        const { record, digest } = cycle;
        const attempt = {
          attempt: record.attempt,
          completedAt: record.completedAt,
          outcome: record.outcome,
          terminalDigest: digest,
          inventoryDigest: record.inventory.digest,
        };
        const [own, draft] = f.entries(runs) as [Json, Json];
        const hidden = await f.audit(runs, [own, draft]);
        // Issue criteria are public and can share a prefix with an assertion.
        const text = hidden.result.text.replace(
          /### Issue criteria[^]*### Campaign/,
          "",
        );
        for (const value of [
          "PRIVATE",
          ...Object.values(attempt).filter((value) => value !== "complete"),
          "H1",
          "draft",
        ])
          assert.ok(!text.includes(value), value);
        assert.ok(hidden.lines.includes("3 finished attempts, 3 withheld"));
        const shown = await f.audit(runs, [
          { ...own, publication: { attempts: [attempt], assertions: ["H1"] } },
          { ...draft, publication: { heading: "draft" } },
        ]);
        assert.equal(shown.count, 1);
        assert.ok(shown.lines.includes("3 finished attempts, 2 withheld"));
        assert.ok(
          shown.lines.includes(
            "failed with-skill assertions in the whole cycle for git: 1 (H1)",
          ),
        );
        const { attempt: id, ...values } = attempt;
        assert.ok(
          shown.lines.includes(
            `| git | canonical | - | - | ${[id, ...Object.values(values)].join(" | ")} | selected | same | withheld | withheld | withheld | - |`,
          ),
          shown.result.text,
        );
        assert.ok(
          shown.lines.some((line) =>
            line.startsWith(
              "| git | workspace | draft | with_skill | withheld |",
            ),
          ),
        );
        for (const change of [
          { completedAt: at(9) },
          { inventoryDigest: "0".repeat(64) },
          { outcome: "interrupted" },
        ]) {
          const { lines } = await f.audit(runs, [
            { ...own, publication: { attempts: [{ ...attempt, ...change }] } },
            draft,
          ]);
          assert.ok(lines.includes("3 finished attempts, 3 withheld"));
        }
      },
    );

    check(
      "negative: a reviewed value that could break the Markdown stays withheld",
      async (f) => {
        const odd = "draft|x";
        const cycle = f.place("a", made.git, 1, {
          files: editLane("edge", ({ card, grade }) => {
            card.assertions.push({ ...card.assertions[0], id: "X|1" });
            grade.assertionIds.push("X|1");
          }),
          record: (record) => (record.attempt = "cycle|1"),
        });
        const { record, digest } = cycle;
        const attempt = {
          attempt: record.attempt,
          completedAt: record.completedAt,
          outcome: record.outcome,
          terminalDigest: digest,
          inventoryDigest: record.inventory.digest,
        };
        const [own] = f.entries([cycle]) as [Json];
        const { lines, result } = await f.audit(
          [cycle],
          [
            {
              ...own,
              companions: [odd],
              publication: { attempts: [attempt], assertions: ["X|1"] },
            },
            {
              unit: "workspace",
              skill: "git",
              heading: odd,
              publication: { heading: odd },
            },
          ],
        );
        assert.ok(!/cycle\|1|draft\|x|X\|1/.test(result.text));
        assert.ok(lines.includes("1 finished attempt, 1 withheld"));
        assert.ok(
          lines.includes(
            "rerun whole cycle for git: assertion-gap (1 withheld)",
          ),
          result.text,
        );
        assert.ok(
          lines.includes(
            "rerun workspace heading withheld with its control for git: terminal-missing",
          ),
        );
        assert.ok(
          lines.includes(
            "unresolved workspace heading withheld with its control for git: target-missing",
          ),
        );
      },
    );

    check(
      "a graded companion can back a live case row, and a lookalike cannot",
      async (f) => {
        const [current] = f.pair() as [Placed, Placed];
        const dir = join(f.root, current.directory);
        const [lane] = current.record.lanes;
        const delivery = readJson(join(dir, lane!.delivery!.path));
        const [turn] = delivery.turns;
        const item = {
          bankKind: "workspace" as const,
          bankPath: ".github/evals/workspace/git.md",
          bankVersion: 1,
          inputDigest: "none",
          skill: "git",
          scenario: "draft",
          caseId: turn.caseId as string,
          turn: 1,
          assertionId: "A1",
          configuration: "with_skill",
          lane: "claude",
          run: lane!.run!,
          attempt: lane!.attempt!,
          servedDigest: turn.servedDigest as string,
          prerequisite: "none",
          scorecard: current.cards[0]!,
          scorecardDigest: lane!.scorecard!.digest,
        };
        const pin = {
          sourceRevision: revision,
          deliveryDigest: lane!.grade!.digest,
          bankDigest: delivery.bankDigest as string,
          case: item,
          prerequisite: { id: "none", met: true },
        };
        const capture = (
          change: Partial<typeof pin> = {},
          packets: Parameters<typeof captureDeliveryOrigin>[2] = {
            root: dir,
            prefix: ".",
          },
        ) =>
          captureDeliveryOrigin(
            join(dir, "draft"),
            { ...pin, ...change },
            packets,
          );
        const origin = await capture();
        assert.ok(origin);
        for (const [name, refused] of [
          ["no packet", await captureDeliveryOrigin(join(dir, "draft"), pin)],
          ["another bank", await capture({ bankDigest: "0".repeat(64) })],
          [
            "a canonical claim",
            await capture({
              case: {
                ...item,
                bankKind: "canonical" as "workspace",
                bankPath: ".github/evals/skills/git.md",
              },
            }),
          ],
          [
            "a subject input",
            await capture({ case: { ...item, inputDigest: "0".repeat(64) } }),
          ],
          [
            "another bank path",
            await capture({
              case: { ...item, bankPath: ".github/evals/skills/git.md" },
            }),
          ],
        ] as const)
          assert.equal(refused, undefined, name);
        const row = {
          criterion,
          ref: "companion",
          sourceRevision: revision,
          check: "live-grade",
          outcome: "pass",
          classification: "skill-pass",
          case: item,
        };
        const evidence = f.put("proof.json", {
          ...row,
          receipt: origin.receipt,
          prerequisite: origin.prerequisite,
        });
        const status = async (changed: Partial<typeof item> = {}) => {
          const own = { ...item, ...changed };
          f.put("proof.json", {
            ...row,
            case: own,
            receipt: origin.receipt,
            prerequisite: origin.prerequisite,
          });
          const { result } = await f.audit(
            [current],
            [
              {
                ...row,
                case: own,
                origin: f.put("origin.json", { ...origin, case: own }),
              },
            ],
            [{ criterion, ref: row.ref, path: evidence.path }],
          );
          return result.coverage[0]!.disposition;
        };
        assert.equal(await status(), "verified");
        assert.equal(
          await status({ bankKind: "canonical" as never }),
          "missing",
        );
        assert.equal(await status({ inputDigest: "0".repeat(64) }), "missing");
        const packet = join(dir, "packets/draft/_eval/bank.md");
        const bank = readFileSync(packet);
        writeFileSync(packet, `${bank}\n`);
        assert.equal(await capture(), undefined);
        assert.equal(await status(), "missing");
        writeFileSync(packet, bank);
        assert.equal(await status(), "verified");
        // Without the runner's observation it is a delivery that lost its input.
        rmSync(join(dir, "draft/claude.workspace.json"));
        assert.equal(await status(), "missing");
        assert.equal(await capture(), undefined);
      },
    );

    check(
      "all fixed skills together settle the cycle criterion and nothing else",
      async (f, inner) => {
        const { cycle } = producer(inner, skills);
        const runs: Placed[] = [];
        const inventory: Json[] = [];
        for (const skill of skills) {
          const source = trimmed(await cycle({ skill }));
          const run = f.copy(skill, source);
          runs.push(run);
          inventory.push(...f.entries([run], skill, source));
        }
        const criterionRow = (lines: string[]) =>
          lines.find((line) => line.startsWith("| #193/cycle-evidence |"));
        const settled = await f.audit(runs, inventory);
        assert.equal(settled.count, 26, settled.result.text);
        assert.equal(
          criterionRow(settled.lines),
          "| #193/cycle-evidence | verified |",
        );
        assert.deepEqual(
          settled.lines.filter((line) => line.startsWith("missing")),
          ["missing #155 separate change attribution"],
        );
        assert.equal(settled.result.code, 1);
        assert.ok(settled.lines.includes("1/135 criteria verified"));

        // Submitted evidence can contradict the result and do nothing else.
        const { fields, observation } = regressionRow("#193/cycle-evidence");
        const proven = { ...fields, observation };
        const link = {
          criterion: fields.criterion,
          ref: fields.ref,
          path: f.put("submitted.json", proven).path,
        };
        const submitted = {
          ...fields,
          publication: fields,
          retainedDigest: sha(JSON.stringify(proven)),
        };
        const contrary = { ...submitted, outcome: "fail" };
        for (const [row, path, status, total] of [
          [submitted, link.path, "verified", 1],
          [submitted, "gone.json", "verified", 1],
          [contrary, link.path, "contradicted", 0],
          // An unreviewed contradiction stays private and still blocks credit.
          [{ ...contrary, publication: undefined }, link.path, "missing", 0],
        ] as const) {
          const { count, lines, result } = await f.audit(
            runs,
            [...inventory, row],
            [{ ...link, path }],
          );
          assert.equal(count, 26);
          assert.equal(
            criterionRow(lines),
            `| #193/cycle-evidence | ${status} |`,
          );
          assert.ok(lines.includes(`${total}/135 criteria verified`));
          assert.equal(result.code, 1);
        }

        // An unreadable record names no skill, yet it can hide a later result.
        f.put("stray/terminal.json", "{");
        const stray = await f.audit(runs, inventory);
        assert.equal(stray.count, 26);
        assert.equal(
          criterionRow(stray.lines),
          "| #193/cycle-evidence | missing |",
        );
        assert.ok(
          stray.lines.includes("campaign incomplete: record-malformed (1)"),
        );
        assert.equal(stray.result.code, 1);
        rmSync(join(f.root, "stray"), { recursive: true });

        rmSync(join(f.root, "zealot/terminal.json"));
        const short = await f.audit(runs, inventory);
        assert.equal(short.count, 25);
        assert.equal(
          criterionRow(short.lines),
          "| #193/cycle-evidence | missing |",
        );
      },
    );
  },
);
