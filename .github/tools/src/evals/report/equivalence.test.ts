import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { FilesystemError } from "../platform/fs-error.ts";
import {
  readTerminal,
  writeTerminal,
  type TerminalRecord,
} from "../runs/terminal.ts";
import { openRoot, type Root } from "../storage/root.ts";
import { auditCampaign } from "./coverage-index.ts";
import {
  compareProtocol,
  parseTarget,
  type EquivalenceGap,
} from "./equivalence.ts";

const sha = (data: string) => createHash("sha256").update(data).digest("hex");
const revision = "a".repeat(40);
const canonical = { unit: "canonical", skill: "forge", heading: "none" };
const cells = ["with_skill", "without_skill"].flatMap((configuration) =>
  ["happy", "edge"].map((scenario) => ({ configuration, scenario })),
);
type Cell = (typeof cells)[number];

const session = { access: "read-only", reader: true, dispatch: false };
const source = { path: "docs/input.md", digest: sha("input") };
const evidence = { path: "capabilities.json", digest: sha("{}") };
const environment = {
  platform: "linux",
  architecture: "x64",
  nodeVersion: "v26.0.0",
  cliVersions: [{ provider: "claude", versions: ["3.0.1"] }],
};
const otherEnvironment = {
  platform: "win32",
  architecture: "arm64",
  nodeVersion: "v27.0.0",
  cliVersions: [{ provider: "claude", versions: ["3.0.2", "3.0.1"] }],
};
const packet = ({ configuration, scenario }: Cell) => ({
  configuration,
  scenario,
  identity: {
    skill: `sha256:skill-${configuration}`,
    shared: "sha256:shared",
    harness: "sha256:harness",
    bank: "sha256:bank",
    rubric: "sha256:rubric",
    scenario: `sha256:${scenario}`,
    fixture: "sha256:fixture",
  },
  subjectInputDigest: sha("subject input"),
  promptDigest: sha(`prompt ${configuration} ${scenario}`),
});
const content = {
  control: { configuration: "without_skill", digest: "none" },
  scenarios: ["happy", "edge"],
  scenarioSubset: false,
  controlsSkipped: false,
  subScenarioChunkSize: 4,
  imageDigest: "none",
  agxDigest: "none",
  fixtureDigest: "none",
};

/** What an auditor writes for one canonical unit before any run is collected. */
const target = () =>
  structuredClone({
    version: 1,
    revision,
    ...canonical,
    lane: "claude",
    runs: {
      cycle: {
        protocol: 1,
        kind: "cycle",
        skillDigest: "sha256:skill",
        engineDigest: sha("engine"),
        ...content,
        provider: {
          subject: {
            provider: "claude",
            requestedModel: "small",
            requestedEffort: "none",
            resolvedModel: "small-1",
            internalModels: ["helper-1"],
          },
          grader: {
            provider: "claude",
            requestedModel: "large",
            requestedEffort: "high",
            resolvedModel: "large-1",
            internalModels: [] as string[],
            maxUnreportedResults: 0,
          },
        },
        packets: cells.map(packet),
        lanes: cells.map((cell) => ({
          ...cell,
          gradingMethod: "separate-provider-v1",
          sessions: [session],
          baseCommit: "none",
          artifactSources: [source],
        })),
        environment,
        equivalentEnvironments: [{ ...otherEnvironment, evidence }],
      },
    },
  });
type Target = ReturnType<typeof target>;

const heading = "pair-trail";
const companion = { unit: "workspace", skill: "forge", heading };
const bases = { with_skill: "1".repeat(40), without_skill: "2".repeat(40) };
const workspace = {
  control: "none",
  scenarios: [heading],
  scenarioSubset: "none",
  controlsSkipped: "none",
  subScenarioChunkSize: "none",
  imageDigest: sha("image"),
  agxDigest: "none",
  fixtureDigest: sha("workspace"),
} as const;
const cellOf = (configuration: string) => ({
  configuration,
  scenario: heading,
});

/** What an auditor writes for a workspace unit: values per configuration. */
const workspaceTarget = () => {
  const { cycle } = target().runs;
  const runOf = (name: keyof typeof bases) => ({
    ...cycle,
    ...workspace,
    scenarios: [heading],
    kind: "graded",
    packets: [packet(cellOf(name))],
    lanes: [{ ...cycle.lanes[0]!, ...cellOf(name), baseCommit: bases[name] }],
  });
  return structuredClone({
    ...target(),
    ...companion,
    runs: {
      with_skill: runOf("with_skill"),
      without_skill: runOf("without_skill"),
    },
  });
};

const metadata = (skill = "forge"): TerminalRecord["metadata"] =>
  structuredClone({
    ...content,
    skill: {
      name: skill,
      asset: `skills/${skill}/SKILL.md`,
      digest: "sha256:skill",
      source: { kind: "ref", ref: "main", commit: revision, dirty: false },
    },
    engine: { revision, contentDigest: sha("engine") },
    providers: [
      {
        lane: "claude",
        subject: {
          provider: "claude",
          requestedModel: "small",
          requestedEffort: "none",
          resolvedModels: ["small-1"],
          unreportedResults: 0,
        },
        grader: {
          provider: "claude",
          requestedModel: "large",
          requestedEffort: "high",
          resolvedModels: ["large-1"],
          unreportedResults: 0,
        },
      },
    ],
    packets: cells.map(packet),
    ...environment,
  }) as TerminalRecord["metadata"];

const cellDirectory = ({ configuration, scenario }: Cell) =>
  configuration === "with_skill"
    ? scenario
    : `controls/${configuration}/${scenario}`;

const deliveryOf = (cell: Cell, attempt: string) => ({
  run: "run-1",
  attempt,
  lane: "claude",
  ...cell,
  kind: "subject",
  turns: ["s1", "s2"].flatMap((caseId) => [
    {
      caseId,
      turn: 1,
      opening: {
        access: { kind: session.access },
        reader: session.reader,
        dispatch: session.dispatch,
        artifactSources: [{ ...source }],
      },
    },
    { caseId, turn: 2 },
  ]),
});

/** A verified record and its deliveries, before one of them is changed. */
function finished() {
  const deliveries: Record<string, ReturnType<typeof deliveryOf>> = {};
  const lanes = cells.map((cell, index): TerminalRecord["lanes"][number] => {
    const attempt = `attempt-${index}`;
    const path = `${cellDirectory(cell)}/claude.${attempt}.delivery.json`;
    deliveries[path] = deliveryOf(cell, attempt);
    return {
      ...cell,
      lane: "claude",
      identity: "retained",
      run: "run-1",
      attempt,
      delivery: { path, digest: sha(path), kind: "subject" },
      scorecard: { path: `${path}.card`, digest: sha("card") },
      grade: { path: `${path}.grade`, digest: sha("grade") },
      gradingMethod: "separate-provider-v1",
      sessions: [{ ...session }],
      outcome: "none",
      observation: null,
      baseCommit: "none",
    };
  });
  const record: TerminalRecord = {
    protocol: 1,
    kind: "cycle",
    attempt: "cycle-1",
    outcome: "complete",
    completedAt: "2026-02-03T04:05:06.789Z",
    metadata: metadata(),
    lanes,
    inventory: { digest: sha("[]"), files: [] },
    recordDigest: sha("record"),
  };
  return { record, deliveries, delivery: Object.values(deliveries)[0]! };
}
type Finished = ReturnType<typeof finished>;

function compare(
  edit: (run: Finished) => void = () => {},
  expected: (target: Target) => void = () => {},
  verified = [evidence.digest],
) {
  const run = finished();
  edit(run);
  const wanted = target();
  expected(wanted);
  const parsed = parseTarget(wanted, canonical, revision);
  assert.ok(parsed, "the edited target is still well formed");
  return compareProtocol(run.record, parsed, {
    deliveries: new Map(Object.entries(run.deliveries)),
    evidence: new Set(verified),
  });
}
const reasons = ({ gaps }: { gaps: readonly EquivalenceGap[] }) =>
  gaps.map(({ code, field }) => [code, field]);

type Json = Record<string, unknown>;
/** Every scalar or list of scalars, by its path with list positions dropped. */
function leaves(value: unknown, path = ""): string[] {
  if (
    typeof value !== "object" ||
    value === null ||
    (Array.isArray(value) && typeof value[0] !== "object")
  )
    return [path];
  return [
    ...new Set(
      Object.entries(value).flatMap(([key, item]) =>
        leaves(
          item,
          Array.isArray(value) ? `${path}[]` : path ? `${path}.${key}` : key,
        ),
      ),
    ),
  ];
}

/** Sets the leaf a path names, in the first entry of every list on the way. */
function set(root: object, path: string, value: unknown) {
  const keys = path.replaceAll("[]", ".0").split(".");
  const last = keys.pop()!;
  const owner = keys.reduce((node, key) => node[key] as Json, root as Json);
  assert.ok(Object.hasOwn(owner, last), path);
  owner[last] = value;
}

interface Row {
  field: string;
  conflict: unknown;
  codes?: string[];
}
const other = "other";
const renamed = { conflict: other, codes: ["missing", "extra"] };
const unproven = { field: "lanes.delivery", codes: ["cutover-unproven"] };
const stage = (name: string): Record<string, Row> =>
  Object.fromEntries(
    Object.entries({
      provider: other,
      requestedModel: other,
      requestedEffort: "max",
      resolvedModels: [other],
      unreportedResults: 1,
    }).map(([key, conflict]) => [
      `record.metadata.providers[].${name}.${key}`,
      { field: `providers.${name}.${key}`, conflict },
    ]),
  );

/** Each compared leaf with a conflicting value and the reason it must give. */
const compared: Record<string, Row> = {
  "record.protocol": { field: "protocol", conflict: 2 },
  "record.kind": { field: "kind", conflict: "graded" },
  "record.metadata.skill.name": { field: "skill.name", conflict: "docs" },
  "record.metadata.skill.asset": { field: "skill.asset", conflict: other },
  "record.metadata.skill.digest": { field: "skill.digest", conflict: other },
  "record.metadata.engine.contentDigest": {
    field: "engine.contentDigest",
    conflict: other,
  },
  "record.metadata.control.configuration": {
    field: "control",
    conflict: "old_skill",
  },
  "record.metadata.control.digest": { field: "control", conflict: other },
  "record.metadata.scenarios": { field: "scenarios", conflict: ["happy"] },
  "record.metadata.scenarioSubset": { field: "scenarioSubset", conflict: true },
  "record.metadata.controlsSkipped": {
    field: "controlsSkipped",
    conflict: true,
  },
  "record.metadata.subScenarioChunkSize": {
    field: "subScenarioChunkSize",
    conflict: 0,
  },
  "record.metadata.imageDigest": { field: "imageDigest", conflict: other },
  "record.metadata.agxDigest": { field: "agxDigest", conflict: other },
  "record.metadata.fixtureDigest": { field: "fixtureDigest", conflict: other },
  "record.metadata.providers[].lane": {
    field: "providers",
    conflict: other,
    codes: ["missing"],
  },
  ...stage("subject"),
  ...stage("grader"),
  "record.metadata.packets[].configuration": { field: "packets", ...renamed },
  "record.metadata.packets[].scenario": { field: "packets", ...renamed },
  ...Object.fromEntries(
    [
      "identity.skill",
      "identity.shared",
      "identity.harness",
      "identity.bank",
      "identity.rubric",
      "identity.scenario",
      "identity.fixture",
      "subjectInputDigest",
      "promptDigest",
    ].map((key) => [
      `record.metadata.packets[].${key}`,
      { field: `packets.${key}`, conflict: other },
    ]),
  ),
  "record.metadata.platform": { field: "platform", conflict: other },
  "record.metadata.architecture": { field: "architecture", conflict: other },
  "record.metadata.nodeVersion": { field: "nodeVersion", conflict: other },
  "record.metadata.cliVersions[].provider": {
    field: "cliVersions.claude",
    conflict: other,
    codes: ["unknown"],
  },
  "record.metadata.cliVersions[].versions": {
    field: "cliVersions.claude",
    conflict: ["3.0.1", "3.0.2"],
  },
  "record.lanes[].configuration": { field: "lanes", ...renamed },
  "record.lanes[].scenario": { field: "lanes", ...renamed },
  "record.lanes[].lane": {
    field: "lanes",
    conflict: other,
    codes: ["missing"],
  },
  "record.lanes[].gradingMethod": {
    field: "lanes.gradingMethod",
    conflict: other,
  },
  "record.lanes[].sessions[].access": {
    field: "lanes.sessions",
    conflict: "workspace",
  },
  "record.lanes[].sessions[].reader": {
    field: "lanes.sessions",
    conflict: false,
  },
  "record.lanes[].sessions[].dispatch": {
    field: "lanes.sessions",
    conflict: true,
  },
  "record.lanes[].baseCommit": { field: "lanes.baseCommit", conflict: other },
  "record.lanes[].delivery.path": { ...unproven, conflict: other },
  "record.lanes[].run": { ...unproven, conflict: other },
  "record.lanes[].attempt": { ...unproven, conflict: other },
  "delivery.run": { ...unproven, conflict: other },
  "delivery.attempt": { ...unproven, conflict: other },
  "delivery.lane": { ...unproven, conflict: other },
  "delivery.configuration": { ...unproven, conflict: other },
  "delivery.scenario": { ...unproven, conflict: other },
  "delivery.kind": { ...unproven, conflict: "partial" },
  "delivery.turns[].turn": { ...unproven, conflict: 2 },
  "delivery.turns[].caseId": { ...unproven, conflict: "" },
  "delivery.turns[].opening.artifactSources[].path": {
    field: "lanes.artifactSources",
    conflict: other,
  },
  "delivery.turns[].opening.artifactSources[].digest": {
    field: "lanes.artifactSources",
    conflict: other,
  },
};

/** Leaves that may differ from the target, and why. */
const carried: Record<string, string> = {
  "record.metadata.skill.source.kind": "provenance",
  "record.metadata.skill.source.ref": "provenance",
  "record.metadata.skill.source.commit": "provenance",
  "record.metadata.skill.source.dirty": "provenance",
  "record.metadata.engine.revision": "provenance",
  "record.attempt": "identity",
  "record.completedAt": "identity",
  "record.recordDigest": "identity",
  "record.inventory.digest": "identity",
  "record.inventory.files": "identity",
  "record.lanes[].delivery.digest": "checked when the file is read",
  "record.lanes[].delivery.kind": "read from the delivery itself",
  "record.lanes[].scorecard.path": "identity",
  "record.lanes[].scorecard.digest": "identity",
  "record.lanes[].grade.path": "identity",
  "record.lanes[].grade.digest": "identity",
  "record.lanes[].observation": "identity",
  "record.lanes[].identity": "implied by the delivery",
  "record.outcome": "outcome",
  "record.lanes[].outcome": "outcome",
  "delivery.turns[].opening.access.kind": "compared as the lane's sessions",
  "delivery.turns[].opening.reader": "compared as the lane's sessions",
  "delivery.turns[].opening.dispatch": "compared as the lane's sessions",
};

test("a record that meets every pinned value matches and names its basis", () => {
  assert.deepEqual(compare(), {
    status: "match",
    gaps: [],
    basis: {
      revisions: {
        target: revision,
        skill: { kind: "ref", ref: "main", commit: revision, dirty: false },
        engine: revision,
      },
      environments: { target: environment, record: environment },
    },
  });
});

test("every retained field is either compared or carried for a stated reason", () => {
  const { record, delivery } = finished();
  assert.deepEqual(
    leaves({ record, delivery }).sort(),
    [...Object.keys(compared), ...Object.keys(carried)].sort(),
  );
});

for (const [path, { field, conflict, codes }] of Object.entries(compared)) {
  test(`negative: a conflicting ${path} is a gap naming ${field}`, () => {
    assert.deepEqual(
      reasons(compare((run) => set(run, path, conflict))),
      (codes ?? ["conflict"]).map((code) => [code, field]),
    );
  });
  // A case or turn has no identity to lose, so only another name can be wrong.
  if (path === "delivery.turns[].caseId") continue;
  test(`negative: an unknown ${path} is a gap naming ${field}`, () => {
    assert.deepEqual(
      reasons(compare((run) => set(run, path, "unknown"))),
      (codes ?? ["unknown"]).map((code) => [code, field]),
    );
  });
}

for (const path of Object.keys(carried).filter(
  (key) => carried[key] === "provenance",
)) {
  const field = path.slice("record.metadata.".length);
  test(`another ${field} passes, but an unknown one is a gap`, () => {
    assert.equal(compare((run) => set(run, path, other)).status, "match");
    assert.deepEqual(reasons(compare((run) => set(run, path, "unknown"))), [
      ["unknown", field],
    ]);
  });
}

test("negative: a wholly unknown packet identity or session list is a gap", () => {
  assert.deepEqual(
    reasons(
      compare(({ record }) => {
        record.metadata.packets[1]!.identity = "unknown";
        record.lanes[1]!.sessions = "unknown";
      }),
    ),
    [
      ["unknown", "packets.identity"],
      ["unknown", "lanes.sessions"],
    ],
  );
});

test("the reason names the cell a packet or lane belongs to", () => {
  assert.deepEqual(
    compare(({ record }) => {
      record.metadata.packets[3]!.promptDigest = sha(other);
      record.lanes[2]!.gradingMethod = other;
    }).gaps,
    [
      { code: "conflict", field: "packets.promptDigest", at: cells[3] },
      { code: "conflict", field: "lanes.gradingMethod", at: cells[2] },
    ],
  );
});

test("negative: none matches only none, in both directions", () => {
  assert.deepEqual(
    reasons(
      compare(({ record }) => {
        record.metadata.control = "none";
        record.metadata.scenarioSubset = "none";
        record.metadata.subScenarioChunkSize = "none";
        record.metadata.packets[0]!.subjectInputDigest = "none";
      }),
    ),
    [
      ["conflict", "control"],
      ["conflict", "scenarioSubset"],
      ["conflict", "subScenarioChunkSize"],
      ["conflict", "packets.subjectInputDigest"],
    ],
  );
  assert.deepEqual(
    reasons(
      compare(undefined, ({ runs: { cycle } }) => {
        cycle.fixtureDigest = sha("fixture");
        cycle.provider.subject.requestedEffort = "low";
      }),
    ),
    [
      ["conflict", "fixtureDigest"],
      ["conflict", "providers.subject.requestedEffort"],
    ],
  );
});

test("negative: packets, lanes and providers must cover the target exactly once", () => {
  for (const [field, list] of [
    ["packets", ({ record }: Finished) => record.metadata.packets as Cell[]],
    ["lanes", ({ record }: Finished) => record.lanes as Cell[]],
  ] as const) {
    const one = (code: string, at: Cell) => [{ code, field, at }];
    const [cell] = cells as [Cell];
    const extra = { configuration: "with_skill", scenario: "adversarial" };
    assert.deepEqual(
      compare((run) => void list(run).shift()).gaps,
      one("missing", cell),
    );
    assert.deepEqual(
      compare((run) => void list(run).push(structuredClone(list(run)[0]!)))
        .gaps,
      one("duplicate", cell),
    );
    assert.deepEqual(
      compare((run) => void list(run).push({ ...list(run)[0]!, ...extra }))
        .gaps,
      one("extra", extra),
    );
  }
  assert.deepEqual(
    reasons(
      compare(({ record: { metadata: facts } }) => {
        facts.providers.push(facts.providers[0]!);
      }),
    ),
    [["duplicate", "providers"]],
  );
});

test("scenario order does not change what ran", () => {
  assert.equal(
    compare(({ record }) => void record.metadata.scenarios.reverse()).status,
    "match",
  );
});

test("negative: a repeated value never stands in for a different one", () => {
  assert.deepEqual(
    reasons(
      compare(({ record }) => void record.metadata.scenarios.push("happy")),
    ),
    [["conflict", "scenarios"]],
  );
  assert.deepEqual(
    reasons(
      compare(
        ({ record }) =>
          void (record.lanes[0]!.sessions = [
            session,
            { ...session, dispatch: true },
          ]),
        ({ runs }) => void runs.cycle.lanes[0]!.sessions.push(session),
      ),
    ),
    [["conflict", "lanes.sessions"]],
  );
  const second = { ...source, path: other };
  const twiceFirst = [source, source, second];
  const twiceSecond = [source, second, second];
  const staged = (actual: object[], expected: (typeof source)[]) =>
    reasons(
      compare(
        ({ delivery }) => {
          for (const { opening } of delivery.turns)
            if (opening) Object.assign(opening, { artifactSources: actual });
        },
        ({ runs }) => void (runs.cycle.lanes[0]!.artifactSources = expected),
      ),
    );
  assert.deepEqual(staged(twiceFirst, twiceFirst), []);
  for (const [actual, expected] of [
    [twiceFirst, twiceSecond],
    [twiceSecond, twiceFirst],
  ] as const)
    assert.deepEqual(staged([...actual], [...expected]), [
      ["conflict", "lanes.artifactSources"],
    ]);
});

test("a listed internal model passes and an unlisted extra model is a gap", () => {
  const models =
    (name: "subject" | "grader", ...list: string[]) =>
    ({ record }: Finished) =>
      void (record.metadata.providers[0]![name].resolvedModels = list);
  assert.equal(
    compare(models("subject", "helper-1", "small-1")).status,
    "match",
  );
  for (const [name, list] of [
    ["subject", ["extra-1", "small-1"]],
    // The helper alone does not show that the expected model answered.
    ["subject", ["helper-1"]],
    // The subject's helper is not accepted from the grader.
    ["grader", ["helper-1", "large-1"]],
  ] as const)
    assert.deepEqual(
      reasons(compare(models(name, ...list))),
      [["conflict", `providers.${name}.resolvedModels`]],
      list.join(),
    );
  // Listing the expected model again accepts nothing more and nothing less.
  assert.equal(
    compare(undefined, ({ runs }) => {
      runs.cycle.provider.subject.internalModels.push("small-1");
    }).status,
    "match",
  );
  assert.deepEqual(reasons(compare(models("subject"))), [
    ["unknown", "providers.subject.resolvedModels"],
  ]);
});

test("only the grader can be allowed results that name no model", () => {
  const silent =
    (name: "subject" | "grader", count: number) =>
    ({ record }: Finished) =>
      void (record.metadata.providers[0]![name].unreportedResults = count);
  const allow = ({ runs }: Target) =>
    void (runs.cycle.provider.grader.maxUnreportedResults = 2);
  assert.equal(compare(silent("grader", 2), allow).status, "match");
  assert.deepEqual(reasons(compare(silent("grader", 3), allow)), [
    ["conflict", "providers.grader.unreportedResults"],
  ]);
  assert.deepEqual(reasons(compare(silent("subject", 1), allow)), [
    ["conflict", "providers.subject.unreportedResults"],
  ]);
  const wanted = target();
  Object.assign(wanted.runs.cycle.provider.subject, {
    maxUnreportedResults: 2,
  });
  assert.equal(parseTarget(wanted, canonical, revision), null);
});

const move = ({ record }: Finished) =>
  void Object.assign(record.metadata, structuredClone(otherEnvironment));

test("a changed environment passes only when listed with verified evidence", () => {
  const result = compare(move);
  assert.equal(result.status, "match");
  assert.deepEqual(result.basis?.environments, {
    target: environment,
    record: otherEnvironment,
    evidence,
  });
  const changed = [
    ["conflict", "platform"],
    ["conflict", "architecture"],
    ["conflict", "nodeVersion"],
    ["conflict", "cliVersions.claude"],
  ];
  assert.deepEqual(reasons(compare(move, undefined, [])), [
    ...changed,
    ["evidence-unverified", "environment"],
  ]);
  assert.deepEqual(
    reasons(
      compare(move, ({ runs }) => {
        runs.cycle.equivalentEnvironments = [];
      }),
    ),
    changed,
  );
});

test("negative: a listed environment covers only its exact values", () => {
  for (const [field, edit] of Object.entries<
    (facts: TerminalRecord["metadata"]) => void
  >({
    platform: (facts) => (facts.platform = other),
    architecture: (facts) => (facts.architecture = other),
    nodeVersion: (facts) => (facts.nodeVersion = other),
    "cliVersions.claude": (facts) =>
      (facts.cliVersions[0]!.versions = ["3.0.2"]),
  }))
    assert.ok(
      reasons(
        compare((run) => {
          move(run);
          edit(run.record.metadata);
        }),
      ).some(([code, name]) => code === "conflict" && name === field),
      field,
    );
});

test("negative: a listed environment never excuses platform-dependent content", () => {
  const edits: Record<string, (record: TerminalRecord) => void> = {
    imageDigest: ({ metadata: facts }) => (facts.imageDigest = other),
    agxDigest: ({ metadata: facts }) => (facts.agxDigest = other),
    fixtureDigest: ({ metadata: facts }) => (facts.fixtureDigest = other),
    "lanes.baseCommit": ({ lanes }) => (lanes[0]!.baseCommit = other),
  };
  for (const [field, edit] of Object.entries(edits)) {
    assert.deepEqual(
      reasons(
        compare((run) => {
          move(run);
          edit(run.record);
        }),
      ),
      [
        ["conflict", field],
        ["platform-dependent", field],
      ],
    );
    // The architecture alone can explain a difference. A Node version cannot.
    for (const [key, codes] of [
      ["architecture", ["conflict", "platform-dependent"]],
      ["nodeVersion", ["conflict"]],
    ] as const)
      assert.deepEqual(
        reasons(
          compare(({ record }) => {
            record.metadata[key] = other;
            edit(record);
          }),
        ).filter(([, name]) => name === field),
        codes.map((code) => [code, field]),
      );
  }
  assert.deepEqual(
    reasons(
      compare((run) => {
        move(run);
        run.record.metadata.packets[0]!.identity = {
          ...packet(cells[0]!).identity,
          shared: other,
        };
      }),
    ),
    [["conflict", "packets.identity.shared"]],
  );
});

test("a second provider lane does not change the target lane's result", () => {
  const add = ({ record }: Finished) => {
    const { providers, cliVersions } = record.metadata;
    const [mine] = providers;
    providers.unshift({
      lane: "codex",
      subject: {
        ...mine!.subject,
        provider: "codex",
        resolvedModels: "unknown",
      },
      grader: { ...mine!.grader, unreportedResults: 9 },
    });
    cliVersions.push({ provider: "codex", versions: "unknown" });
    record.lanes.unshift({
      ...record.lanes[0]!,
      lane: "codex",
      gradingMethod: "unknown",
      sessions: "unknown",
      delivery: null,
    });
  };
  assert.deepEqual(compare(add), compare());
  const broken = ({ record }: Finished) =>
    void (record.lanes.at(-1)!.gradingMethod = other);
  assert.deepEqual(
    compare((run) => {
      add(run);
      broken(run);
    }),
    compare(broken),
  );
});

test("the grader's own CLI version is compared when it differs from the subject's", () => {
  const cross = ({ record }: Finished) => {
    record.metadata.providers[0]!.grader.provider = "codex";
    record.metadata.cliVersions.push({ provider: "codex", versions: ["1.0"] });
  };
  const expected = (versions: string[]) => (wanted: Target) => {
    const { cycle } = wanted.runs;
    cycle.provider.grader.provider = "codex";
    cycle.environment.cliVersions.push({ provider: "codex", versions });
    cycle.equivalentEnvironments = [];
  };
  assert.equal(compare(cross, expected(["1.0"])).status, "match");
  assert.deepEqual(reasons(compare(cross, expected(["1.1"]))), [
    ["conflict", "cliVersions.codex"],
  ]);
});

test("negative: only a separate, gapless session per case proves the cutover", () => {
  type Turn = Finished["delivery"]["turns"][number];
  const turns = (edit: (list: Turn[]) => unknown) => (run: Finished) =>
    void edit(run.delivery.turns);
  for (const [name, edit] of Object.entries<(run: Finished) => void>({
    "no bound delivery": ({ record }) => (record.lanes[0]!.delivery = null),
    "an unreadable delivery": ({ deliveries }) =>
      delete deliveries[Object.keys(deliveries)[0]!],
    "no turns": turns((list) => (list.length = 0)),
    "a missing turn": turns((list) => (list[1]!.turn = 3)),
    "a repeated turn": turns((list) => list.push({ caseId: "s1", turn: 2 })),
    "a case without a name": turns((list) => {
      list.length = 2;
      for (const turn of list) turn.caseId = "";
    }),
    "one session shared by a later turn": turns(
      (list) => (list[1]!.opening = list[0]!.opening!),
    ),
    "a smoke run": ({ delivery }) => (delivery.kind = "workspace-smoke"),
  }))
    assert.deepEqual(
      compare(edit).gaps,
      [{ code: "cutover-unproven", field: "lanes.delivery", at: cells[0] }],
      name,
    );
});

test("negative: every case must have staged exactly the listed sources", () => {
  const opening = (edit: (opening: Json) => void) => (run: Finished) =>
    edit(run.delivery.turns[2]!.opening as unknown as Json);
  const sources = (value: unknown) =>
    opening((item) => (item.artifactSources = value));
  for (const [code, edit] of [
    ["conflict", sources([])],
    ["conflict", opening((item) => delete item.artifactSources)],
    ["conflict", sources([source, { ...source, path: other }])],
    ["unknown", sources(null)],
    ["unknown", sources([{ path: source.path }])],
    ["unknown", (run: Finished) => void delete run.delivery.turns[2]!.opening],
  ] as const)
    assert.deepEqual(compare(edit).gaps, [
      { code, field: "lanes.artifactSources", at: cells[0] },
    ]);
  const none = ({ runs }: Target) => {
    for (const lane of runs.cycle.lanes) lane.artifactSources = [];
  };
  assert.equal(compare(undefined, none).status, "gap");
  const unstaged = ({ deliveries }: Finished) => {
    for (const { turns } of Object.values(deliveries))
      for (const { opening: first } of turns)
        if (first) delete (first as Json).artifactSources;
  };
  assert.equal(compare(unstaged, none).status, "match");
});

test("negative: every target value is required, known and compared", () => {
  assert.ok(parseTarget(target(), canonical, revision));
  const paths = leaves(target());
  assert.ok(paths.length > 40);
  for (const path of paths) {
    const keys = path.replaceAll("[]", ".0").split(".");
    const last = keys.pop()!;
    const edited = (edit: (owner: Json) => void) => {
      const wanted = target();
      edit(
        keys.reduce(
          (node, key) => node[key] as Json,
          wanted as unknown as Json,
        ),
      );
      return parseTarget(wanted, canonical, revision);
    };
    assert.equal(
      edited((owner) => delete owner[last]),
      null,
      `no ${path}`,
    );
    assert.equal(
      edited((owner) => (owner[last] = "unknown")),
      null,
      `unknown ${path}`,
    );
    assert.equal(
      edited((owner) => (owner[`${last}Extra`] = 1)),
      null,
      `unexpected field beside ${path}`,
    );
  }
});

test("negative: a target must describe its own unit completely", () => {
  const edits: Record<string, (wanted: Target) => unknown> = {
    "another revision": (t) => (t.revision = "b".repeat(40)),
    "another skill": (t) => (t.skill = "docs"),
    "another unit": (t) => (t.unit = "workspace"),
    "another heading": (t) => (t.heading = "happy"),
    "another version": (t) => (t.version = 2),
    "another kind": (t) => (t.runs.cycle.kind = "graded"),
    "an extra run": (t) => Object.assign(t.runs, { other: t.runs.cycle }),
    "no scenarios": (t) =>
      Object.assign(t.runs.cycle, { scenarios: [], packets: [], lanes: [] }),
    "a repeated scenario": ({ runs: { cycle } }) => {
      cycle.scenarios.push("happy");
      cycle.packets.push(cycle.packets[0]!, cycle.packets[2]!);
      cycle.lanes.push(cycle.lanes[0]!, cycle.lanes[2]!);
    },
    "a repeated scenario that hides an undeclared one": ({
      runs: { cycle },
    }) => {
      cycle.scenarios.push("happy");
      for (const index of [0, 2]) {
        const scenario = "adversarial";
        cycle.packets.push({ ...cycle.packets[index]!, scenario });
        cycle.lanes.push({ ...cycle.lanes[index]!, scenario });
      }
    },
    "a control that repeats the evaluated configuration": (t) =>
      (t.runs.cycle.control.configuration = "with_skill"),
    "a missing packet": (t) => t.runs.cycle.packets.pop(),
    "a missing lane": (t) => t.runs.cycle.lanes.pop(),
    "an unexpected lane": (t) =>
      t.runs.cycle.lanes.push({ ...t.runs.cycle.lanes[0]!, scenario: other }),
    "no sessions": (t) => (t.runs.cycle.lanes[0]!.sessions = []),
    "no CLI versions": (t) => (t.runs.cycle.environment.cliVersions = []),
    "an unrelated CLI": (t) =>
      t.runs.cycle.environment.cliVersions.push({
        provider: other,
        versions: ["1"],
      }),
    "an incomplete equivalent environment": (t) =>
      (t.runs.cycle.equivalentEnvironments[0]!.cliVersions = []),
    "unpinned capability evidence": (t) =>
      (t.runs.cycle.equivalentEnvironments[0]!.evidence.digest = other),
  };
  for (const [name, edit] of Object.entries(edits)) {
    const wanted = target();
    edit(wanted);
    assert.equal(parseTarget(wanted, canonical, revision), null, name);
  }
});

test("negative: a workspace target must describe both of its runs", () => {
  assert.ok(parseTarget(workspaceTarget(), companion, revision));
  type Runs = ReturnType<typeof workspaceTarget>["runs"];
  for (const [name, edit] of Object.entries<(runs: Runs) => unknown>({
    "another heading's run": ({ with_skill: run }) => {
      run.scenarios = [other];
      run.packets[0]!.scenario = other;
      run.lanes[0]!.scenario = other;
    },
    "another kind": ({ without_skill: run }) => (run.kind = "cycle"),
    "no lane": ({ without_skill: run }) => run.lanes.pop(),
    "the other configuration's packet": (runs) =>
      (runs.with_skill.packets = runs.without_skill.packets),
  })) {
    const wanted = workspaceTarget();
    edit(wanted.runs);
    assert.equal(parseTarget(wanted, companion, revision), null, name);
  }
});

test("negative: a workspace record needs the target's lane and a pinned configuration", () => {
  const wanted = parseTarget(workspaceTarget(), companion, revision);
  assert.ok(wanted);
  for (const [gap, change] of [
    [{ code: "missing", field: "lanes" }, { lane: "codex" }],
    [
      { code: "conflict", field: "lanes.configuration" },
      { configuration: "old_skill" },
    ],
  ] as const) {
    const { record } = finished();
    record.lanes = [{ ...record.lanes[0]!, ...change }];
    assert.deepEqual(
      compareProtocol(record, wanted, {
        deliveries: new Map(),
        evidence: new Set(),
      }),
      { status: "gap", gaps: [gap], basis: null },
    );
  }
});

test("negative: two version entries for one CLI leave its version unknown", () => {
  assert.deepEqual(
    reasons(
      compare(({ record: { metadata: facts } }) => {
        facts.cliVersions.push(facts.cliVersions[0]!);
      }),
    ),
    [["unknown", "cliVersions.claude"]],
  );
});

const skills =
  "challenge decompose deepen diagnose docs execute explain forge gate gh git handoff hillclimb intent ops principles prototype recall review routing scaffold spec tdd threat-model triage zealot".split(
    " ",
  );
const criterionRow = {
  criterion: "#193/recorded-grade",
  ref: "first",
  sourceRevision: revision,
  kind: "test",
  check: "records.test.ts",
  outcome: "pass",
  classification: "regression",
};

function campaign(t: TestContext) {
  const root = mkdtempSync(
    join(realpathSync(tmpdir()), "agentics-equivalence-"),
  );
  t.after(() =>
    rmSync(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }),
  );
  const put = (path: string, value: unknown) => {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
    return { path, digest: sha(text) };
  };
  put(evidence.path, "{}");

  /** Writes a finished run and returns the scorecard paths a campaign lists. */
  async function run(
    directory: string,
    options: {
      skill?: string;
      kind?: "cycle" | "graded";
      in?: readonly Cell[];
      card?: Json;
      base?: string;
      metadata?: Partial<TerminalRecord["metadata"]>;
    } = {},
  ) {
    const { skill = "forge", kind = "cycle", base, in: own = cells } = options;
    const lanes = own.map((cell) => {
      const attempt = `attempt-${randomUUID()}`;
      const place = kind === "cycle" ? cellDirectory(cell) : cell.scenario;
      const stem = `${directory}/${place}/claude`;
      const bankDigest = sha("bank");
      const observation =
        kind === "graded" &&
        put(`${stem}.workspace.json`, {
          base_commit: base,
          observation: {
            kind,
            ...cell,
            lane: "claude",
            run: "run-1",
            attempt,
            bankDigest,
            files: {},
          },
        });
      put(`${stem}.${attempt}.delivery.json`, {
        ...deliveryOf(cell, attempt),
        ...(observation && {
          bankDigest,
          workspaceDigest: observation.digest,
        }),
      });
      const card = put(`${stem}.scorecard.json`, {
        asset: `skills/${skill}/SKILL.md`,
        scenario: cell.scenario,
        grading: { method: "separate-provider-v1" },
        ...options.card,
      });
      return { cell, place, card: card.path };
    });
    await writeTerminal(join(root, directory), {
      kind,
      attempt: `${kind}-${randomUUID()}`,
      lanes: lanes.map(({ cell, place }) => ({
        ...cell,
        lane: "claude",
        grader: "claude",
        directory: place,
        ...(kind === "graded" && { outcome: "complete" as const }),
      })),
      metadata: () => ({ ...metadata(skill), ...options.metadata }),
      outcome: () => "complete",
    });
    return lanes.map(({ card }) => card);
  }

  const entry = (skill: string, edit: (wanted: Target) => void = () => {}) => {
    const wanted = { ...target(), skill };
    edit(wanted);
    const pin = put(`targets/${skill}.json`, wanted);
    return { unit: "canonical", skill, target: pin };
  };

  async function audit(rows: unknown[], runs: string[]) {
    put("campaign.json", {
      version: 1,
      targetRevision: revision,
      skills,
      criteria: [],
      mappings: [],
      runs,
      corrections: [],
    });
    const { digest } = put("inventory.json", rows);
    const result = await auditCampaign(root, {
      targetRevision: revision,
      digest,
    });
    assert.ok(result);
    return result;
  }
  type Audited = Awaited<ReturnType<typeof audit>>;
  const unitOf = (
    { equivalence }: Audited,
    skill = "forge",
    heading = "none",
  ) => {
    const found = equivalence.filter(
      (unit) => unit.skill === skill && unit.heading === heading,
    );
    assert.equal(found.length, 1, `${skill} ${heading}`);
    return found[0]!;
  };
  /** The part of the output that only criterion rows can change. */
  const criteriaText = ({ text }: Audited) =>
    text
      .split("### Issue criteria")[1]!
      .split("### Finished attempts")[0]!
      .trim();
  /** Pins the skill of a card, which can name a record that names nothing. */
  const caseRow = (scorecard: string, skill = "forge") => ({
    ...criterionRow,
    case: { skill, scorecard },
  });
  return { root, put, run, entry, audit, unitOf, criteriaText, caseRow };
}

test("the campaign index attaches one matching and one mismatching unit", async (t) => {
  const { root, run, entry, audit, unitOf } = campaign(t);
  const runs = [
    ...(await run("runs/forge")),
    ...(await run("runs/docs", {
      skill: "docs",
      metadata: { subScenarioChunkSize: 0 },
    })),
  ];
  const result = await audit([entry("forge"), entry("docs")], runs);

  const forge = unitOf(result);
  assert.deepEqual(forge.gaps, []);
  assert.equal(forge.records.length, 1);
  assert.equal(forge.records[0]!.equivalence.status, "match");
  assert.deepEqual(forge.records[0]!.equivalence.gaps, []);
  assert.equal(forge.records[0]!.directory, "runs/forge");
  assert.deepEqual(
    forge.records[0]!.terminal,
    await readTerminal(join(root, "runs/forge")),
  );

  const docs = unitOf(result, "docs");
  assert.deepEqual(docs.gaps, []);
  assert.deepEqual(
    docs.records.map(({ equivalence }) => [
      equivalence.status,
      equivalence.gaps,
    ]),
    [["gap", [{ code: "conflict", field: "subScenarioChunkSize" }]]],
  );

  // The other fixed skills stay visible as gaps, whatever the inventory omits.
  assert.deepEqual(
    result.equivalence.map(({ unit, skill }) => [unit, skill]).sort(),
    skills.map((skill) => ["canonical", skill]).sort(),
  );
  assert.deepEqual(unitOf(result, "gh"), {
    unit: "canonical",
    skill: "gh",
    heading: "none",
    gaps: [{ code: "target-missing" }, { code: "terminal-missing" }],
    records: [],
  });
});

test("unit entries change no criterion row, count or exit code", async (t) => {
  const { run, entry, audit, criteriaText } = campaign(t);
  const runs = await run("runs/forge");
  const visible = (result: Awaited<ReturnType<typeof audit>>) => {
    const { equivalence: _private, selection: _units, text, ...rest } = result;
    return {
      ...rest,
      criteria: criteriaText(result),
      head: text.split("\n").slice(0, 3),
    };
  };
  for (const rows of [[], [criterionRow]])
    assert.deepEqual(
      visible(
        await audit(
          [
            entry("forge"),
            ...rows,
            { unit: "canonical" },
            { unit: "bogus", skill: "docs", ref: "first", dependsOn: ["x"] },
          ],
          runs,
        ),
      ),
      visible(await audit(rows, runs)),
    );
});

test("an entry with both a unit and a criterion stays a criterion row and leaves the unit a gap", async (t) => {
  const { run, entry, audit, unitOf, criteriaText } = campaign(t);
  const runs = await run("runs/forge");
  const mixed = { ...entry("forge"), ...criterionRow };
  const result = await audit([mixed], runs);
  const plain = await audit([criterionRow], runs);
  assert.deepEqual(result.coverage, plain.coverage);
  assert.equal(result.coverage.length, 1);
  assert.equal(criteriaText(result), criteriaText(plain));
  const unit = unitOf(result);
  assert.deepEqual(unit.gaps, [{ code: "unit-malformed" }]);
  assert.deepEqual(reasons(unit.records[0]!.equivalence), [
    ["unit-malformed", undefined],
  ]);
});

test("a missing, unpinned, malformed or repeated target leaves the unit a gap", async (t) => {
  const { put, run, entry, audit, unitOf } = campaign(t);
  const runs = await run("runs/forge");
  const good = entry("forge");
  const pinned = (value: unknown) => ({
    ...good,
    target: put(`targets/${sha(JSON.stringify(value))}.json`, value),
  });
  const cases: [string, string, unknown[]][] = [
    ["no entry", "target-missing", []],
    ["no reference", "target-missing", [{ unit: "canonical", skill: "forge" }]],
    [
      "an absent file",
      "target-missing",
      [{ ...good, target: { ...good.target, path: "absent.json" } }],
    ],
    [
      "a path outside the campaign",
      "target-missing",
      [{ ...good, target: { ...good.target, path: "../target.json" } }],
    ],
    [
      "no digest",
      "target-unpinned",
      [{ ...good, target: { path: good.target.path } }],
    ],
    [
      "other bytes",
      "target-unpinned",
      [{ ...good, target: { ...good.target, digest: sha(other) } }],
    ],
    ["invalid JSON", "target-malformed", [pinned("{")]],
    [
      "a duplicate property",
      "target-malformed",
      [pinned(JSON.stringify(target()).replace("{", '{"version":1,'))],
    ],
    [
      "another skill's target",
      "target-malformed",
      [pinned({ ...target(), skill: "docs" })],
    ],
    ["a repeated entry", "unit-duplicate", [good, good]],
    ["an unexpected field", "unit-malformed", [{ ...good, note: "x" }]],
    ["a canonical heading", "unit-malformed", [{ ...good, heading: "happy" }]],
    [
      "a malformed second entry",
      "unit-malformed",
      [good, { ...good, heading: "happy" }],
    ],
  ];
  assert.equal(
    unitOf(await audit([good], runs)).records[0]!.equivalence.status,
    "match",
  );
  for (const [name, code, rows] of cases) {
    const unit = unitOf(await audit(rows, runs));
    assert.deepEqual(unit.gaps, [{ code }], name);
    assert.deepEqual(
      unit.records.map(({ equivalence }) => equivalence),
      [{ status: "gap", gaps: [{ code }], basis: null }],
      name,
    );
  }
});

test("without a verified inventory no unit has a pinned target", async (t) => {
  const { root, run, entry, audit } = campaign(t);
  await audit([entry("forge")], await run("runs/forge"));
  const result = await auditCampaign(root, {
    targetRevision: revision,
    digest: sha(other),
  });
  assert.equal(result?.equivalence.length, skills.length);
  for (const { gaps } of result.equivalence)
    assert.equal(gaps[0]?.code, "target-unpinned");
});

test("an equivalent environment needs evidence the audit can verify", async (t) => {
  const { put, run, entry, audit, unitOf } = campaign(t);
  const runs = await run("runs/forge", {
    metadata: structuredClone(otherEnvironment),
  });
  const verdict = async () =>
    unitOf(await audit([entry("forge")], runs)).records[0]!.equivalence;
  assert.equal((await verdict()).status, "match");
  const unverified = ["evidence-unverified", "environment"];
  put(evidence.path, '{"edited":true}');
  assert.deepEqual(reasons(await verdict()).at(-1), unverified);
  // Pinned and valid JSON, but not a record of anything.
  const { digest } = put(evidence.path, "[]");
  const cited = entry("forge", ({ runs: { cycle } }) => {
    cycle.equivalentEnvironments[0]!.evidence.digest = digest;
  });
  assert.deepEqual(
    reasons(unitOf(await audit([cited], runs)).records[0]!.equivalence).at(-1),
    unverified,
  );
});

test("each workspace configuration is compared with its own values", async (t) => {
  const { put, run, audit, unitOf } = campaign(t);
  const wanted = workspaceTarget();
  const entryFor = (value: unknown) => ({
    ...companion,
    target: put("targets/workspace.json", value),
  });
  const attempt = (
    directory: string,
    name: keyof typeof bases,
    commit = bases[name],
  ) =>
    run(directory, {
      kind: "graded",
      in: [cellOf(name)],
      base: commit,
      metadata: {
        ...workspace,
        scenarios: [heading],
        packets: [packet(cellOf(name))],
      },
    });
  const runs = [
    ...(await attempt("with", "with_skill")),
    ...(await attempt("without", "without_skill")),
    ...(await attempt("swapped", "without_skill", bases.with_skill)),
  ];
  const result = await audit([entryFor(wanted)], runs);
  const unit = unitOf(result, "forge", heading);
  assert.deepEqual(unit.gaps, []);
  assert.deepEqual(
    unit.records.map(({ directory, equivalence }) => [
      directory,
      reasons(equivalence),
    ]),
    [
      ["swapped", [["conflict", "lanes.baseCommit"]]],
      ["with", []],
      ["without", []],
    ],
  );
  // A graded companion is never a canonical unit's record.
  assert.deepEqual(unitOf(result).records, []);
  // Neither is it another heading's.
  const elsewhere = { ...entryFor(wanted), heading: "red-commit" };
  assert.deepEqual(
    unitOf(await audit([elsewhere], runs), "forge", "red-commit").records,
    [],
  );
  const { with_skill: only } = wanted.runs;
  assert.deepEqual(
    unitOf(
      await audit([entryFor({ ...wanted, runs: { with_skill: only } })], runs),
      "forge",
      heading,
    ).gaps,
    [{ code: "target-malformed" }],
  );
});

test("a unit entry that names no usable unit stays visible as malformed", async (t) => {
  const { audit } = campaign(t);
  for (const [entry, named] of [
    [{ unit: "workspace", skill: "forge" }, { heading: "unknown" }],
    [{ unit: "workspace", skill: "forge", heading: "none" }, {}],
    [{ unit: "canonical", skill: "retired" }, { heading: "none" }],
    [{ unit: "bogus", skill: "docs" }, { heading: "unknown" }],
  ] as const) {
    const result = await audit([entry], []);
    assert.deepEqual(result.equivalence.at(-1), {
      ...entry,
      ...named,
      gaps: [{ code: "unit-malformed" }, { code: "terminal-missing" }],
      records: [],
    });
  }
});

test("a record that exists but cannot be read never counts as absent", async (t) => {
  const { root, run, entry, audit, unitOf, caseRow } = campaign(t);
  const rows = [entry("forge")];
  const unreadable = [{ code: "record-unreadable" }];
  const replaced = await run("runs/replaced");
  rmSync(join(root, "runs/replaced/terminal.json"));
  mkdirSync(join(root, "runs/replaced/terminal.json"));
  const named = await audit([...rows, caseRow(replaced[0]!)], replaced);
  assert.deepEqual(unitOf(named).records[0]?.equivalence.gaps, unreadable);
  assert.deepEqual(named.selection.gaps, []);
  // Without pinned rows nothing can say which skill the record is about.
  const unnamed = await audit(rows, replaced);
  assert.deepEqual(unitOf(unnamed).records, []);
  assert.deepEqual(unnamed.selection.gaps, [
    { code: "record-unreadable", directory: "runs/replaced" },
  ]);
  rmSync(join(root, "runs/replaced"), { recursive: true });

  const denied = await run("runs/denied");
  const opened = await openRoot(root);
  const prototype = Object.getPrototypeOf(opened) as Root;
  await opened.close();
  const lstat = prototype.lstat;
  t.mock.method(prototype, "lstat", function (this: Root, name: string) {
    // The record is refused both from the campaign and from its own directory.
    if (/^(?:runs[\\/]denied[\\/])?terminal\.json$/.test(name))
      throw new FilesystemError("statat", name, "permission", "denied");
    return lstat.call(this, name);
  });
  assert.deepEqual(
    unitOf(await audit([...rows, caseRow(denied[0]!)], denied)).records[0]
      ?.equivalence.gaps,
    unreadable,
  );
});

test("a record that fails verification gives only its code and never throws", async (t) => {
  const { root, put, run, entry, audit, unitOf, caseRow } = campaign(t);
  for (const [code, edit] of [
    ["inventory-added", (at: string) => put(`${at}/private-name.txt`, "x")],
    [
      "inventory-changed",
      (at: string) => put(`${at}/happy/claude.scorecard.json`, "{}"),
    ],
    // These records name no unit, so a pinned case row has to.
    ["record-malformed", (at: string) => put(`${at}/terminal.json`, "{")],
    ["record-schema", (at: string) => put(`${at}/terminal.json`, "{}")],
  ] as const) {
    const runs = await run(code);
    edit(code);
    const claims = code.startsWith("inventory");
    if (!claims) {
      const { equivalence, selection } = await audit([entry("forge")], runs);
      assert.ok(equivalence.every(({ records }) => records.length === 0));
      assert.deepEqual(selection.gaps, [{ code, directory: code }]);
    }
    const result = await audit(
      [entry("forge"), ...(claims ? [] : [caseRow(runs[0]!)])],
      runs,
    );
    const [found, ...rest] = unitOf(result).records;
    assert.deepEqual(rest, []);
    assert.deepEqual(found?.equivalence, {
      status: "gap",
      gaps: [{ code }],
      basis: null,
    });
    assert.equal(found?.terminal, undefined);
    assert.equal(found?.unverified !== undefined, claims, code);
    assert.ok(!result.text.includes("private-name"));
    assert.ok(result.text.includes(code));
    assert.deepEqual(unitOf(result, "docs").records, []);
    rmSync(join(root, code), { recursive: true });
  }
});

test("a finished run is found whatever cards the campaign lists", async (t) => {
  const { root, run, entry, audit, unitOf } = campaign(t);
  const runs = await run("runs/forge");
  const rows = [entry("forge"), entry("docs")];
  const missing = [{ code: "terminal-missing" }];
  const listed = await audit(rows, runs);
  assert.deepEqual(unitOf(listed, "docs").gaps, missing);
  for (const cards of [runs, runs.slice(0, 1), []]) {
    const { records } = unitOf(await audit(rows, cards));
    assert.deepEqual(
      records.map(({ directory, equivalence }) => [
        directory,
        equivalence.status,
      ]),
      [["runs/forge", "match"]],
    );
  }

  // The campaign root is never a run, even when it holds a record.
  cpSync(join(root, "runs/forge"), root, { recursive: true });
  rmSync(join(root, "runs"), { recursive: true });
  const rooted = await audit(rows, ["happy/claude.scorecard.json"]);
  assert.deepEqual(unitOf(rooted).gaps, missing);
  assert.deepEqual(rooted.selection.gaps, [
    { code: "terminal-misplaced", directory: "." },
  ]);
});

test("a packets directory beside a finished run does not hide it", async (t) => {
  const { put, run, entry, audit, unitOf } = campaign(t);
  put("docs/packets/happy/prompt.md", "prompt");
  put("packets/happy/prompt.md", "prompt");
  const runs = await run("docs/iteration-2");
  const { gaps, records } = unitOf(await audit([entry("forge")], runs));
  assert.deepEqual(gaps, []);
  assert.deepEqual(
    records.map(({ directory, equivalence }) => [
      directory,
      equivalence.status,
    ]),
    [["docs/iteration-2", "match"]],
  );
});

test("negative: a record under the campaign root's own packets is never used", async (t) => {
  const { run, entry, audit, unitOf } = campaign(t);
  for (const planted of ["packets/happy/fixture/planted", "packets"])
    assert.deepEqual(
      unitOf(await audit([entry("forge")], await run(planted))).gaps,
      [{ code: "terminal-missing" }],
      planted,
    );
});

test("negative: a record inside a packet or fixture is never a unit's record", async (t) => {
  const { root, put, run, entry, audit, unitOf } = campaign(t);
  const rows = [entry("forge")];
  const planted = "runs/outer/packets/happy/fixture/planted";
  const inner = await run(planted);
  put("runs/outer/cycle.json", "{}");
  // The outer attempt never finished, so nothing below it stands in for it.
  assert.deepEqual(unitOf(await audit(rows, inner)).gaps, [
    { code: "terminal-missing" },
  ]);
  const outer = await run("runs/outer", {
    metadata: { controlsSkipped: true },
  });
  const both = unitOf(await audit(rows, [...inner, ...outer]));
  assert.deepEqual(
    both.records.map(({ directory, equivalence }) => [
      directory,
      reasons(equivalence),
    ]),
    [["runs/outer", [["conflict", "controlsSkipped"]]]],
  );
  assert.deepEqual(unitOf(await audit(rows, inner)).records, both.records);
  // The planted run itself is sound, so only its place excludes it.
  cpSync(join(root, planted), join(root, "runs/moved"), { recursive: true });
  const moved = unitOf(await audit(rows, []));
  assert.deepEqual(
    moved.records.map(({ directory, equivalence }) => [
      directory,
      equivalence.status,
    ]),
    [
      ["runs/moved", "match"],
      ["runs/outer", "gap"],
    ],
  );
  // A damaged outer record still keeps the planted one out.
  put("runs/outer/terminal.json", "{");
  const damaged = await audit(rows, inner);
  assert.deepEqual(damaged.selection.gaps, [
    { code: "record-malformed", directory: "runs/outer" },
  ]);
  assert.deepEqual(
    unitOf(damaged).records.map(({ directory }) => directory),
    ["runs/moved"],
  );
});
