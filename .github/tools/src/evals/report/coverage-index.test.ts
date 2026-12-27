import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { auditCampaign } from "./coverage-index.ts";

const skills =
  "challenge decompose deepen diagnose docs execute explain forge gate gh git handoff hillclimb intent ops principles prototype recall review routing scaffold spec tdd threat-model triage zealot".split(
    " ",
  );
const revision = "a".repeat(40);
const criterion = "#193/recorded-grade";
const card = {
  asset: "skills/forge/SKILL.md",
  configuration: "with_skill",
  provider: "claude",
  scenario: "happy",
  assertions: [
    {
      id: "F-1",
      text: "Writes the file",
      passed: false,
      evidence: "No file written",
    },
  ],
};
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
  scorecardDigest: createHash("sha256")
    .update(JSON.stringify(card))
    .digest("hex"),
};
const expected = {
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
  write("campaign.json", campaign);
  write("inventory.json", [expected]);
  write(link.path, proof);
  write(identity.scorecard, card);
  return { root, write };
}

test("a unique case verifies the recorded skill failure without verifying an entire cycle", async (t) => {
  const { root } = fixture(t);
  const result = await auditCampaign(root);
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

async function disposition(root: string) {
  const result = await auditCampaign(root);
  assert.ok(result);
  assert.equal(result.coverage.length, 1);
  assert.equal(result.coverage[0]?.criterion, criterion);
  return result.coverage[0].disposition;
}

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
    const { root, write } = fixture(t);
    write(link.path, { ...proof, case: { ...identity, [field]: value } });
    assert.equal(await disposition(root), "missing");
    const incomplete = { ...identity, [field]: undefined };
    write("inventory.json", [{ ...expected, case: incomplete }]);
    write(link.path, { ...proof, case: incomplete });
    assert.equal(
      await disposition(root),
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
    const { root, write } = fixture(t);
    write(link.path, { ...proof, ...change, disposition: "verified" });
    assert.equal(await disposition(root), "missing");
  });
}

test("dropping the reference or submitting the entire proof inline cannot remove or satisfy the expected row", async (t) => {
  const { root, write } = fixture(t);
  write("campaign.json", { ...campaign, criteria: [], evidence: [] });
  assert.equal(await disposition(root), "missing");
  write("campaign.json", {
    ...campaign,
    evidence: [{ ...proof, path: "absent.json", disposition: "verified" }],
  });
  assert.equal(await disposition(root), "missing");
});

test("a declared case needs a unique valid assertion from the referenced retained card", async (t) => {
  const { root, write } = fixture(t);
  write(identity.scorecard, { ...card, durationMs: 100 });
  assert.equal(await disposition(root), "missing");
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
    const updated = {
      ...identity,
      scorecardDigest: createHash("sha256")
        .update(JSON.stringify(changed))
        .digest("hex"),
    };
    write(identity.scorecard, changed);
    write("inventory.json", [{ ...expected, case: updated }]);
    write(link.path, { ...proof, case: updated });
    assert.equal(await disposition(root), "missing", JSON.stringify(change));
  }
});

test("an in-root case retains its gap for unsafe or duplicate joins and conflicting sources", async (t) => {
  const { root, write } = fixture(t);
  write("campaign.json", {
    ...campaign,
    evidence: [{ ...link, path: "../outside.json" }],
  });
  await assert.rejects(auditCampaign(root), /malformed campaign.json/);
  write("campaign.json", { ...campaign, evidence: [link, link] });
  assert.equal(await disposition(root), "missing");
  write("other.json", { ...proof, sourceRevision: "c".repeat(40) });
  write("campaign.json", {
    ...campaign,
    evidence: [link, { ...link, path: "other.json" }],
  });
  assert.equal(await disposition(root), "missing");
  write("campaign.json", campaign);
  write("inventory.json", [expected, expected]);
  assert.equal(await disposition(root), "missing");
});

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

test("contrary observations take precedence over missing checks, which take precedence over verified checks", async (t) => {
  const { root, write } = fixture(t);
  const missing = { ...testCheck, ref: "unobserved", check: "another.test.ts" };
  write("inventory.json", [expected, missing, testCheck]);
  write("campaign.json", { ...campaign, evidence: [link, testLink] });
  write(testLink.path, {
    ...testProof,
    observation: { ...testProof.observation, exitCode: 1 },
    disposition: "verified",
  });
  assert.equal(await disposition(root), "contradicted");
  write("inventory.json", [testCheck, missing, expected]);
  assert.equal(await disposition(root), "contradicted");
  write(testLink.path, testProof);
  assert.equal(await disposition(root), "missing");
  write("inventory.json", [testCheck, expected]);
  assert.equal(await disposition(root), "verified");
});

test("non-case checks require the actual test, decision or measurement without a fabricated case", async (t) => {
  const { root, write } = fixture(t);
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
    write("inventory.json", [row]);
    write(testLink.path, { ...row, disposition: "verified" });
    assert.equal(await disposition(root), "missing");
    write(testLink.path, {
      ...row,
      observation: { ...observation, [kind]: "unrelated" },
    });
    assert.equal(await disposition(root), "missing");
    write(testLink.path, { ...row, observation });
    assert.equal(await disposition(root), "verified", kind);
  }
});

test("a contrary case outcome or classification cannot be overwritten by the submitted disposition", async (t) => {
  const { root, write } = fixture(t);
  for (const contrary of [
    { outcome: "pass" },
    { classification: "skill-pass" },
  ]) {
    write(link.path, { ...proof, ...contrary, disposition: "verified" });
    assert.equal(await disposition(root), "contradicted");
  }
  write(link.path, proof);
  write("inventory.json", [
    { ...expected, outcome: "pass", classification: "skill-pass" },
  ]);
  assert.equal(await disposition(root), "contradicted");
});

test("duplicate proofs cannot hide a contradiction from the same source", async (t) => {
  const { root, write } = fixture(t);
  write("other.json", { ...proof, outcome: "pass" });
  write("campaign.json", {
    ...campaign,
    evidence: [link, { ...link, path: "other.json" }],
  });
  assert.equal(await disposition(root), "contradicted");
});

test("only an independently pinned retained observation can replace expired raw evidence", async (t) => {
  const { root, write } = fixture(t);
  const archived = {
    ...proof,
    grade: { id: identity.assertionId, passed: false },
  };
  const expired = { ...expected, expired: true };
  rmSync(join(root, identity.scorecard));
  write("campaign.json", { ...campaign, runs: [] });
  write(link.path, archived);
  assert.equal(
    await disposition(root),
    "missing",
    "the submission cannot elect to skip the scorecard",
  );
  write("inventory.json", [expired]);
  assert.equal(
    await disposition(root),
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
    write("inventory.json", [
      {
        ...expired,
        retainedDigest: createHash("sha256")
          .update(JSON.stringify(partial))
          .digest("hex"),
      },
    ]);
    write(link.path, partial);
    assert.equal(await disposition(root), "missing");
  }
  write("inventory.json", [
    {
      ...expired,
      retainedDigest: createHash("sha256")
        .update(JSON.stringify(archived))
        .digest("hex"),
    },
  ]);
  write(link.path, archived);
  assert.equal(await disposition(root), "verified");
  write(link.path, { ...archived, grade: { ...archived.grade, passed: true } });
  assert.equal(await disposition(root), "missing", "changed archive bytes");
});

test("a missing raw file cannot silently switch to submitted archival evidence", async (t) => {
  const { root, write } = fixture(t);
  rmSync(join(root, identity.scorecard));
  write(link.path, {
    ...proof,
    expired: true,
    grade: { id: identity.assertionId, passed: false },
  });
  assert.equal(await disposition(root), "missing");
});

test("different references cannot double count one join, but independent banks and attempts can reuse IDs", async (t) => {
  const { root, write } = fixture(t);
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
    [{ attempt: changes.attempt, scorecard: changes.scorecard }, "verified"],
    [
      {
        bankKind: changes.bankKind,
        bankPath: changes.bankPath,
        scorecard: changes.scorecard,
      },
      "verified",
    ],
  ] as const) {
    const other = {
      ...expected,
      ref: second.ref,
      case: { ...identity, ...change },
    };
    write("inventory.json", [expected, other]);
    write(second.path, { ...proof, ...other });
    assert.equal(await disposition(root), verdict, JSON.stringify(change));
  }
});

test("a conflicting or absent inventory entry cannot erase an independent contradiction", async (t) => {
  const { root, write } = fixture(t);
  write("campaign.json", { ...campaign, evidence: [link, testLink] });
  write("inventory.json", [expected, { ...testCheck, outcome: undefined }]);
  write(link.path, { ...proof, classification: "skill-pass" });
  assert.equal(await disposition(root), "contradicted");
  write(link.path, proof);
  assert.equal(await disposition(root), "missing");
  rmSync(join(root, "inventory.json"));
  assert.equal(await disposition(root), "missing");
});

test("separate criteria may share one scorecard only for a consistent source and attempt", async (t) => {
  const { root, write } = fixture(t);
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
    const sibling = { ...expected, criterion: other.criterion, sourceRevision };
    write("inventory.json", [expected, sibling]);
    write(other.path, { ...proof, ...sibling });
    const result = await auditCampaign(root);
    assert.deepEqual(
      result?.coverage.map((row) => row.disposition),
      [verdict, verdict],
    );
  }
});

test("a duplicate property cannot override a missing receipt or replace a list of links", async (t) => {
  const { root } = fixture(t);
  writeFileSync(
    join(root, link.path),
    JSON.stringify(proof).replace('"receipt":', '"receipt":null,"receipt":'),
  );
  assert.equal(await disposition(root), "missing");
  writeFileSync(
    join(root, "campaign.json"),
    JSON.stringify(campaign).replace(
      '"evidence":',
      '"evidence":[],"evidence":',
    ),
  );
  await assert.rejects(auditCampaign(root), /malformed campaign.json/);
});
