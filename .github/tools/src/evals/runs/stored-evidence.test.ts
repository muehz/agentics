import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import type { Artifact, ArtifactDeclaration } from "../evidence/bindings.ts";
import { readObservationEvidence } from "../evidence/reader.ts";
import { laneJson } from "../report/wire.ts";
import { AssetKind, MaxNormalizedScorecardBytes } from "../results/kind.ts";
import { parseStoredScorecard } from "../results/scorecard-parse.ts";
import {
  Criteria,
  marshalNormalizedScorecard,
  type Scorecard,
} from "../results/scorecard.ts";
import { testScorecard, uniformScores } from "../results/testing.ts";
import { firstMessage, sessionOpening } from "../run/subject-session.ts";
import { openRoot, type Root, type RootedFile } from "../storage/root.ts";
import { memoryRoot } from "../storage/testing.ts";
import { loadAggregateLeaf } from "./aggregate.ts";
import {
  cycleArtifactEvidenceName,
  marshalCycleArtifactEvidence,
  parseCycleArtifactEvidence,
  validateStoredCycleArtifactsRoot,
  type CycleArtifactEvidence,
} from "./artifacts.ts";
import {
  captureStoredObservation,
  checkObservationCard,
  validateStoredObservationRoot,
} from "./observation.ts";
import { MaxEvidenceBytes } from "./reader.ts";
import {
  assessCardReview,
  captureSemanticReview,
  loadAssertionAdjudicationRoot,
  loadSemanticReviewRoot,
  validateSemanticReviewRoot,
} from "./receipts.ts";

const sha = (data: Uint8Array | string) =>
  createHash("sha256").update(data).digest("hex");
const bytes = (text: string) => Buffer.from(text);
const citation = (quote = "answer", reason = "r") =>
  JSON.stringify({ turn: 1, quote, reason });

// A raw output starting with FAIL stands for a transport the extractor refuses.
const hooks = {
  validAsset: () => true,
  extractOutput: (_provider: string, raw: Uint8Array) => {
    if (Buffer.from(raw).subarray(0, 4).toString() === "FAIL")
      throw new Error("extract failed");
    return { final: raw, warnings: [] };
  },
};

type Files = Record<string, Buffer>;
async function withDir<T>(
  files: Files,
  use: (dir: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "agentics-stored-evidence-"));
  try {
    for (const [name, data] of Object.entries(files)) {
      const path = join(dir, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, data);
    }
    return await use(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Opens `dir` as a root that counts every `open` attempt by its path with
 * slashes, including an open that fails because the file is absent.
 */
async function withCountingRoot<T>(
  dir: string,
  use: (root: Root, opens: Map<string, number>) => Promise<T>,
): Promise<T> {
  const inner = await openRoot(dir);
  const opens = new Map<string, number>();
  const root: Root = {
    open: (name, flags) => {
      const key = name.replaceAll("\\", "/");
      opens.set(key, (opens.get(key) ?? 0) + 1);
      return inner.open(name, flags);
    },
    lstat: (name) => inner.lstat(name),
    stat: (name) => inner.stat(name),
    readDir: (name, options) => inner.readDir(name, options),
    readlink: (name) => inner.readlink(name),
    close: () => inner.close(),
  };
  try {
    return await use(root, opens);
  } finally {
    await inner.close();
  }
}

/**
 * Like `withCountingRoot`, and when the first handle for a path in `rewrites`
 * closes, overwrites that file under `dir` before the close resolves, so the
 * first read sees the first version and any later read the second.
 */
async function withRewritingRoot<T>(
  dir: string,
  rewrites: Record<string, string | Uint8Array>,
  use: (root: Root, opens: Map<string, number>) => Promise<T>,
): Promise<T> {
  return withCountingRoot(dir, (counting, opens) => {
    const rewritten = new Set<string>();
    const wrap = (key: string, file: RootedFile): RootedFile => {
      const close = async () => {
        await file.close();
        const content = rewrites[key];
        if (content === undefined || rewritten.has(key)) return;
        rewritten.add(key);
        await writeFile(join(dir, ...key.split("/")), content);
      };
      return new Proxy(file, {
        get(target, property) {
          if (property === "close") return close;
          const value: unknown = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    };
    const root: Root = {
      open: async (name, flags) =>
        wrap(name.replaceAll("\\", "/"), await counting.open(name, flags)),
      lstat: (name) => counting.lstat(name),
      stat: (name) => counting.stat(name),
      readDir: (name, options) => counting.readDir(name, options),
      readlink: (name) => counting.readlink(name),
      close: () => counting.close(),
    };
    return use(root, opens);
  });
}

test("a legacy report keeps its original verdict and rejects a relabelled copy against the same receipt", async () => {
  const card = testScorecard({
    configuration: "with_skill",
    deliveryVersion: 1,
    scores: {
      ...uniformScores(3),
      routing_accuracy: 4,
      workflow_completeness: 4,
      output_quality: 4,
    },
    evidence: '"The answer covers the main request."',
    assertions: [
      { id: "A-1", text: "Answers", passed: true, evidence: '"Yes"' },
    ],
  });
  const original = marshalNormalizedScorecard(card);
  const identity = {
    lane: card.provider,
    run: "run-11111111-1111-1111-1111-111111111111",
    attempt: "attempt-22222222-2222-2222-2222-222222222222",
  };
  const stem = `happy/codex.${identity.attempt}`;
  const bank = bytes(
    "## happy\n\n### Sub 1\n\nAssertions:\n- **A-1:** Answers\n",
  );
  const input = bytes("%% scenario happy\n%% case\n### Sub 1\nAnswer.\n");
  const prompt = "Scenario heading: happy\n";
  const access = { kind: "read-only" } as const;
  const preface = sessionOpening(prompt, access, false, false);
  const delivery = bytes(
    JSON.stringify({
      ...identity,
      kind: "subject",
      asset: card.asset,
      scenario: card.scenario,
      configuration: card.configuration,
      bankDigest: sha(bank),
      inputDigest: sha(input),
      promptDigest: sha(prompt),
      assertionsByCase: { s1: ["A-1"] },
      turns: [
        {
          caseId: "s1",
          turn: 1,
          servedDigest: sha(firstMessage(preface, "Answer.")),
          receipt: { status: "unconfirmed" },
          opening: { access, reader: false, dispatch: false },
          fixtures: [],
        },
      ],
    }),
  );
  const grade = bytes(
    JSON.stringify({
      ...identity,
      deliveryDigest: sha(delivery),
      scorecardDigest: sha(original),
      assertionIds: ["A-1"],
    }),
  );
  const report = async (data: Buffer) => {
    const root = memoryRoot({
      "packets/happy/prompt.md": bytes(prompt),
      "packets/happy/_eval/bank.md": bank,
      "packets/happy/_eval/subject-input.md": input,
      "happy/codex.scorecard.json": data,
      [stem + ".delivery.json"]: delivery,
      [stem + ".delivery-grade.json"]: grade,
    });
    try {
      const { leaf, error } = await loadAggregateLeaf(
        { ...hooks, kindForAsset: () => AssetKind.Skill },
        "results",
        ["happy"],
        ["codex"],
        card.asset,
        "",
        null,
        root,
        ".",
      );
      assert.equal(error, null);
      return { lane: leaf.Lanes[0]!, retained: leaf.Cards.codex!.happy! };
    } finally {
      await root.close();
    }
  };

  const { lane, retained } = await report(original);
  const before = laneJson(lane);
  assert.equal(retained.rubricCheck, undefined);
  assert.equal(retained.evidence, card.evidence);
  assert.deepEqual(retained.scores, card.scores);
  assert.equal(Object.hasOwn(JSON.parse(before), "RubricVersion"), false);
  assert.equal(lane.Overall, 3.5);
  assert.equal(lane.Verdict, "needs-revision");
  assert.deepEqual(lane.Recommendations, ["revise-now"]);
  assert.equal(lane.Assertions.Passed, 1);

  // A syntactically complete private assessment must not inherit the original binding.
  const copy = marshalNormalizedScorecard({
    ...card,
    rubricCheck: {
      version: 1,
      chunk_count: 1,
      chunks: [
        {
          unit: "chunk-01",
          reads: "unobserved",
          supported: [...Criteria],
          gaps: [],
        },
      ],
    },
  });
  const changed = await report(copy);
  assert.deepEqual(changed.lane.AssertionGaps, [
    {
      Scenario: "happy",
      ID: "A-1",
      Reason: "Grade binding, attempt or scorecard digest mismatch",
    },
  ]);
  assert.equal(changed.lane.N, 0);
  assert.equal(changed.lane.Verdict, "error");
  assert.equal(laneJson((await report(original)).lane), before);
});

// ---- captured artifact outputs ----

interface Captured {
  files: Files;
  card: Scorecard;
  evidence: {
    declarations: ArtifactDeclaration[];
    inputs: Record<string, string>;
    proofs: Record<string, unknown>[];
  };
  /** Rewrites the capture file from `evidence`. */
  put(): void;
}

function captured(): Captured {
  const output = bytes("abc");
  const declaration = (): ArtifactDeclaration => ({
    turn: 1,
    source: "src",
    path: "outputs/a",
    assertion_id: "a",
  });
  const record: Artifact = {
    file: "codex.artifact-001.bin",
    source: "src",
    path: "outputs/a",
    assertion_id: "a",
    present: true,
    bytes: 3,
    sha256: sha(output),
    matches: true,
  };
  const c: Captured = {
    files: { "codex.artifact-001.bin": output },
    card: testScorecard({
      artifacts: [record],
      assertions: [{ id: "a", text: "exact", passed: true, evidence: '"e"' }],
    }),
    evidence: {
      declarations: [declaration()],
      inputs: { src: output.toString("base64") },
      proofs: [
        {
          declaration: declaration(),
          source_sha256: sha(output),
          raw_output_sha256: sha(output),
          file: record.file,
          present: true,
          bytes: 3,
          sha256: sha(output),
        },
      ],
    },
    put() {
      c.files["codex.artifact-inputs.json"] = bytes(JSON.stringify(c.evidence));
    },
  };
  c.put();
  return c;
}

function absent(c: Captured, passed: boolean) {
  delete c.files["codex.artifact-001.bin"];
  Object.assign(c.card.artifacts[0]!, {
    present: false,
    bytes: 0,
    sha256: "",
    matches: false,
  });
  Object.assign(c.evidence.proofs[0]!, {
    present: false,
    bytes: 0,
    sha256: "",
    raw_output_sha256: "",
  });
  c.card.assertions[0]!.passed = passed;
}

const checkCaptured = (c: Captured) =>
  withDir(c.files, (dir) => validateStoredCycleArtifactsRoot(dir, c.card));

describe("capture evidence file", () => {
  test("names the provider file", () => {
    assert.equal(
      cycleArtifactEvidenceName("codex"),
      "codex.artifact-inputs.json",
    );
  });

  const evidence: CycleArtifactEvidence = {
    declarations: [
      { turn: 1, source: "a", path: "outputs/a", assertion_id: "x" },
    ],
    inputs: new Map([["a", Buffer.from([0xff, 0x00])]]),
    proofs: [
      {
        declaration: {
          turn: 1,
          source: "a",
          path: "outputs/a",
          assertion_id: "x",
        },
        source_sha256: "s",
        raw_output_sha256: "r",
        file: "f",
        present: true,
        bytes: 2,
        sha256: "h",
      },
    ],
  };

  test("writes inputs as base64 and keys in Go field order", () => {
    assert.equal(
      marshalCycleArtifactEvidence(evidence),
      '{"declarations":[{"turn":1,"source":"a","path":"outputs/a","assertion_id":"x"}],' +
        '"inputs":{"a":"/wA="},' +
        '"proofs":[{"declaration":{"turn":1,"source":"a","path":"outputs/a","assertion_id":"x"},' +
        '"source_sha256":"s","raw_output_sha256":"r","file":"f","present":true,"bytes":2,"sha256":"h"}]}',
    );
  });

  test("decodes back to the same bytes", () => {
    const decoded = parseCycleArtifactEvidence(
      bytes(marshalCycleArtifactEvidence(evidence)),
    );
    assert.deepEqual(decoded.inputs?.get("a"), Buffer.from([0xff, 0x00]));
    assert.deepEqual(decoded.declarations, evidence.declarations);
    assert.deepEqual(decoded.proofs, evidence.proofs);
  });

  test("writes absent lists and maps as null, sorted inputs by name", () => {
    assert.equal(
      marshalCycleArtifactEvidence({
        declarations: null,
        inputs: null,
        proofs: null,
      }),
      '{"declarations":null,"inputs":null,"proofs":null}',
    );
    assert.equal(
      marshalCycleArtifactEvidence({
        declarations: [],
        inputs: new Map([
          ["b", bytes("")],
          ["a", bytes("x")],
        ]),
        proofs: [],
      }),
      '{"declarations":[],"inputs":{"a":"eA==","b":""},"proofs":[]}',
    );
  });

  // oracle: TestStoredCycleArtifactStrictWire (unknown field)
  test("negative: malformed capture evidence is refused with the Go diagnostics", () => {
    const cases: [string, string][] = [
      ["{", "unexpected end of JSON input"],
      ["", "EOF"],
      [
        "[]",
        "json: cannot unmarshal array into Go value of type runs.CycleArtifactEvidence",
      ],
      [
        '{"declarations":5}',
        "json: cannot unmarshal number into Go struct field CycleArtifactEvidence.declarations of type []evidence.ArtifactDeclaration",
      ],
      [
        '{"inputs":{"a":"!!"}}',
        "json: cannot unmarshal string into Go struct field CycleArtifactEvidence.inputs.a of type []uint8: illegal base64 data at input byte 0",
      ],
      [
        '{"inputs":{"a":[1,300]}}',
        "json: cannot unmarshal number 300 into CycleArtifactEvidence.inputs.a.1 of type uint8",
      ],
      [
        '{"proofs":[{"declaration":{"turn":"x"}}]}',
        "json: cannot unmarshal string into Go struct field CycleArtifactEvidence.proofs.0.declaration.turn of type int",
      ],
      ['{"bogus":1}', 'json: unknown field "bogus"'],
      ['{"bogus":1,"declarations":5}', 'json: unknown field "bogus"'],
      [
        '{"declarations":5,"bogus":1}',
        "json: cannot unmarshal number into Go struct field CycleArtifactEvidence.declarations of type []evidence.ArtifactDeclaration",
      ],
      [
        '{"declarations":[],"Declarations":[]}',
        'duplicate JSON property "Declarations"',
      ],
    ];
    for (const [text, message] of cases)
      assert.throws(() => parseCycleArtifactEvidence(bytes(text)), {
        message,
      });
  });
});

describe("stored cycle artifacts", () => {
  // oracle: TestStoredCycleArtifactEvidenceCannotDisappear (artifact-free card)
  test("a directory without capture evidence and a card without records passes", async () => {
    const c = captured();
    delete c.files["codex.artifact-inputs.json"];
    c.card.artifacts = [];
    await checkCaptured(c);
  });

  test("a complete capture passes by directory and by caller-owned root", async () => {
    const c = captured();
    await checkCaptured(c);
    await withDir(c.files, async (dir) => {
      const root = await openRoot(dir);
      try {
        await validateStoredCycleArtifactsRoot(root, c.card);
        // The caller keeps ownership: the root still opens files afterwards.
        await validateStoredCycleArtifactsRoot(root, c.card);
      } finally {
        await root.close();
      }
    });
  });

  test("negative: artifact records without the capture file fail", async () => {
    const c = captured();
    delete c.files["codex.artifact-inputs.json"];
    await assert.rejects(checkCaptured(c), {
      message:
        "artifact records without retained artifact inputs: codex.artifact-inputs.json: file does not exist",
    });
  });

  // oracle: TestStoredCycleArtifactEvidenceCannotDisappear
  test("negative: capture evidence cannot be erased by emptying the card inventory", async () => {
    const c = captured();
    c.card.artifacts = [];
    await assert.rejects(checkCaptured(c), {
      message: "observation artifact declaration inventory mismatch",
    });
  });

  test("negative: an unreadable capture file is not treated as absent", async () => {
    const c = testScorecard();
    // A directory in place of the file is irregular input, not a missing file.
    await withDir({ "codex.artifact-inputs.json/x": bytes("x") }, (dir) =>
      assert.rejects(validateStoredCycleArtifactsRoot(dir, c), {
        message: /^artifact records without retained artifact inputs: /,
      }),
    );
  });

  test("negative: the card inventory is compared before the declarations are validated", async () => {
    // Without the early comparison the empty declaration list would be reported
    // as an invalid declaration count instead.
    const c = captured();
    c.evidence.declarations = [];
    c.evidence.proofs = [];
    c.put();
    await assert.rejects(checkCaptured(c), {
      message: "observation artifact declaration inventory mismatch",
    });
  });

  test("negative: a null inputs map is treated as no supplied files", async () => {
    const c = captured();
    (c.evidence as { inputs: unknown }).inputs = null;
    c.put();
    await assert.rejects(checkCaptured(c), {
      message: "observation artifact source must be a supplied file",
    });
  });

  // oracle: TestStoredCycleArtifactStrictWire (prefix through the root)
  test("negative: invalid capture JSON is reported with its cause", async () => {
    const c = captured();
    c.files["codex.artifact-inputs.json"] = bytes("{");
    await assert.rejects(checkCaptured(c), {
      message: "invalid cycle artifact evidence: unexpected end of JSON input",
    });
  });

  test("negative: a proof inventory of another size fails", async () => {
    const c = captured();
    c.evidence.proofs = [];
    c.put();
    await assert.rejects(checkCaptured(c), {
      message: "observation artifact proof inventory mismatch",
    });
  });

  test("negative: declarations are re-validated against the card assertions", async () => {
    const c = captured();
    c.evidence.declarations[0]!.assertion_id = "z";
    c.evidence.proofs[0]!.declaration = { ...c.evidence.declarations[0]! };
    c.put();
    await assert.rejects(checkCaptured(c), {
      message: "observation artifact assertion ID unknown",
    });
  });

  test("negative: sources are re-checked against the retained inputs", async () => {
    const c = captured();
    c.evidence.inputs = {};
    c.put();
    await assert.rejects(checkCaptured(c), {
      message: "observation artifact source must be a supplied file",
    });
  });

  test("negative: an oversized retained source is refused before any capture is read", async () => {
    const c = captured();
    c.evidence.inputs = {
      src: Buffer.alloc((1 << 20) + 1).toString("base64"),
    };
    c.put();
    await assert.rejects(checkCaptured(c), {
      message: "observation artifact source exceeds per-file limit",
    });
  });

  test("negative: a proof for another declaration fails", async () => {
    const c = captured();
    (c.evidence.proofs[0]!.declaration as ArtifactDeclaration).turn = 2;
    c.put();
    await assert.rejects(checkCaptured(c), {
      message: "observation artifact proof declaration mismatch",
    });
  });

  test("negative: a proof of other source bytes fails", async () => {
    const c = captured();
    c.evidence.proofs[0]!.source_sha256 = sha("other");
    c.put();
    await assert.rejects(checkCaptured(c), {
      message: "observation artifact source digest mismatch",
    });
  });

  test("negative: a proof that disagrees with the record fails", async () => {
    for (const change of [
      { file: "other" },
      { present: false },
      { bytes: 4 },
      { sha256: sha("other") },
    ]) {
      const c = captured();
      Object.assign(c.evidence.proofs[0]!, change);
      c.put();
      await assert.rejects(checkCaptured(c), {
        message: "observation artifact proof binding mismatch",
      });
    }
  });

  test("negative: a raw output digest must be 64 lowercase hex digits when present", async () => {
    for (const raw of ["abc", sha("abc").toUpperCase(), "g".repeat(64)]) {
      const c = captured();
      c.evidence.proofs[0]!.raw_output_sha256 = raw;
      c.put();
      await assert.rejects(checkCaptured(c), {
        message: "observation artifact raw output digest inconsistent",
      });
    }
  });

  test("negative: an absent output must carry no raw output digest", async () => {
    const c = captured();
    absent(c, false);
    c.evidence.proofs[0]!.raw_output_sha256 = sha("abc");
    c.put();
    await assert.rejects(checkCaptured(c), {
      message: "observation artifact raw output digest inconsistent",
    });
  });

  test("negative: equality must follow the raw output digest", async () => {
    const differs = captured();
    differs.evidence.proofs[0]!.raw_output_sha256 = sha("different");
    differs.put();
    await assert.rejects(checkCaptured(differs), {
      message: "observation artifact equality mismatch",
    });
    const denied = captured();
    denied.card.artifacts[0]!.matches = false;
    await assert.rejects(checkCaptured(denied), {
      message: "observation artifact equality mismatch",
    });
  });

  test("negative: retained capture bytes must match the record", async () => {
    const c = captured();
    c.files["codex.artifact-001.bin"] = bytes("abd");
    await assert.rejects(checkCaptured(c), {
      message: "observation artifact digest or size mismatch",
    });
  });

  test("negative: a present record without its capture file fails", async () => {
    const c = captured();
    delete c.files["codex.artifact-001.bin"];
    await assert.rejects(checkCaptured(c), {
      message: /^observation artifact retained bytes: /,
    });
  });

  test("an absent output is accepted for an assertion that did not pass", async () => {
    const c = captured();
    absent(c, false);
    c.put();
    await checkCaptured(c);
  });

  test("negative: a passed assertion cannot rest on an absent output", async () => {
    const c = captured();
    absent(c, true);
    c.put();
    await assert.rejects(checkCaptured(c), {
      message:
        "artifact assertion a passed but outputs/a is missing or differs from src",
    });
  });

  test("negative: an absent record cannot hide a retained capture", async () => {
    const c = captured();
    Object.assign(c.card.artifacts[0]!, {
      present: false,
      bytes: 0,
      sha256: "",
      matches: false,
    });
    Object.assign(c.evidence.proofs[0]!, {
      present: false,
      bytes: 0,
      sha256: "",
      raw_output_sha256: "",
    });
    c.card.assertions[0]!.passed = false;
    c.put();
    await assert.rejects(checkCaptured(c), {
      message: "observation missing artifact metadata inconsistent",
    });
  });
});

// ---- observation, reviews and adjudications ----

interface Observed {
  files: Files;
  c: Record<string, unknown>;
  transcript: Record<string, unknown>;
  card: Scorecard;
  /** Rewrites the case, transcript and card binding from the current values. */
  sync(): void;
  /** Rewrites only the transcript and its binding. */
  retranscribe(): void;
}

function observed(): Observed {
  const bank = bytes("## happy\nAssertions:\n- **a:** exact\n- **b:** other\n");
  const o: Observed = {
    files: {
      "observation.rubric.md": bytes("rubric"),
      "observation.bank.md": bank,
      "observation.inputs.json": bytes("{}"),
      "codex.turn-001.stdout": bytes("answer text"),
    },
    c: {
      version: 1,
      asset: "skills/x/SKILL.md",
      scenario: "happy",
      bank_sha256: sha(bank),
      files: [],
      turns: ["do"],
      assertions: [
        { id: "a", text: "exact" },
        { id: "b", text: "other" },
      ],
    },
    transcript: {
      version: 1,
      provider: "codex",
      requested_model: "codex-model",
      configuration: "",
      asset: "skills/x/SKILL.md",
      scenario: "happy",
      inputs_sha256: sha("{}"),
      bank_sha256: sha(bank),
      turns: [
        {
          user: "do",
          assistant: "answer text",
          raw_output: "answer text",
          duration_ms: 5,
        },
      ],
    },
    card: testScorecard({
      assertions: [
        { id: "a", text: "exact", passed: true, evidence: citation() },
        { id: "b", text: "other", passed: false, evidence: citation() },
      ],
    }),
    sync() {
      o.files["observation.case.json"] = bytes(JSON.stringify(o.c));
      o.transcript.case_sha256 = sha(o.files["observation.case.json"]);
      o.retranscribe();
    },
    retranscribe() {
      o.files["codex.transcript.json"] = bytes(JSON.stringify(o.transcript));
      o.card.observation = {
        rubric_sha256: sha(o.files["observation.rubric.md"]!),
        inputs_sha256: sha(o.files["observation.inputs.json"]!),
        case_sha256: sha(o.files["observation.case.json"]!),
        transcript_sha256: sha(o.files["codex.transcript.json"]),
        bank_sha256: sha(o.files["observation.bank.md"]!),
      };
    },
  };
  o.sync();
  return o;
}

const checkObserved = (o: Observed) =>
  withDir(o.files, (dir) => validateStoredObservationRoot(hooks, dir, o.card));

describe("stored observation", () => {
  test("a card with its retained evidence passes", async () => {
    await checkObserved(observed());
  });

  test("a card without a binding passes when no case file was retained", async () => {
    const o = observed();
    o.card.observation = null;
    delete o.files["observation.case.json"];
    await checkObserved(o);
  });

  test("negative: a retained case file without a binding fails", async () => {
    const o = observed();
    o.card.observation = null;
    await assert.rejects(checkObserved(o), {
      message: "observed run missing observation binding",
    });
  });

  test("a caller-owned root stays open", async () => {
    const o = observed();
    await withDir(o.files, async (dir) => {
      const root = await openRoot(dir);
      try {
        await validateStoredObservationRoot(hooks, root, o.card);
        await validateStoredObservationRoot(hooks, root, o.card);
      } finally {
        await root.close();
      }
    });
  });

  test("negative: retained evidence digests are checked", async () => {
    const o = observed();
    o.files["observation.rubric.md"] = bytes("changed");
    await assert.rejects(checkObserved(o), {
      message: "observation rubric digest mismatch",
    });
  });

  test("negative: the card must match the retained transcript identity", async () => {
    const o = observed();
    o.card.requestedModel = "other-model";
    await assert.rejects(checkObserved(o), {
      message: "observation transcript identity mismatch",
    });
  });

  test("negative: citations are re-proved against the transcript", async () => {
    const o = observed();
    o.card.assertions[0]!.evidence = citation("never said");
    await assert.rejects(checkObserved(o), {
      message:
        'observation assertion "a": observation citation quote absent from assistant output',
    });
  });

  test("negative: the raw transcript must match the retained output", async () => {
    const o = observed();
    o.files["codex.turn-001.stdout"] = bytes("different");
    await assert.rejects(checkObserved(o), {
      message: "observation raw transcript mismatch at turn 1",
    });
  });

  test("negative: an asset the reader refuses fails the evidence read", async () => {
    const o = observed();
    await assert.rejects(
      withDir(o.files, (dir) =>
        validateStoredObservationRoot(
          { ...hooks, validAsset: () => false },
          dir,
          o.card,
        ),
      ),
      { message: "observation case asset is unsafe" },
    );
  });

  test("negative: output the extractor refuses is reported as a raw output mismatch", async () => {
    const o = observed();
    const turn = (o.transcript.turns as Record<string, unknown>[])[0]!;
    turn.raw_output = turn.assistant = "FAIL output";
    o.files["codex.turn-001.stdout"] = bytes("FAIL output");
    o.sync();
    await assert.rejects(checkObserved(o), {
      message: "observation transcript raw output mismatch at turn 1",
    });
  });

  test("capture holds the retained case, transcript and inputs for a bound card", async () => {
    const o = observed();
    await withDir(o.files, async (dir) => {
      const root = await openRoot(dir);
      try {
        const capture = await captureStoredObservation(hooks, root, o.card);
        const read = await readObservationEvidence(
          root,
          o.card.provider,
          o.card.observation!,
          MaxEvidenceBytes,
          hooks.validAsset,
        );
        assert.notEqual(capture.retained, null);
        assert.deepEqual(capture.retained, read);
        assert.equal(capture.retained!.case.scenario, "happy");
        assert.equal(capture.retained!.transcript.provider, "codex");
        assert.deepEqual(capture.retained!.inputs, bytes("{}"));
        checkObservationCard(hooks, capture, o.card);
      } finally {
        await root.close();
      }
    });
  });

  test("capture holds nothing for an unbound card with no case file, and the check accepts", async () => {
    const o = observed();
    o.card.observation = null;
    delete o.files["observation.case.json"];
    await withDir(o.files, async (dir) => {
      const root = await openRoot(dir);
      try {
        const capture = await captureStoredObservation(hooks, root, o.card);
        assert.deepEqual(capture, { retained: null });
        checkObservationCard(hooks, capture, o.card);
      } finally {
        await root.close();
      }
    });
  });

  test("negative: capture then check refuses an unbound card whose case file was retained", async () => {
    const o = observed();
    o.card.observation = null;
    await withDir(o.files, async (dir) => {
      const root = await openRoot(dir);
      try {
        await assert.rejects(async () => {
          const capture = await captureStoredObservation(hooks, root, o.card);
          checkObservationCard(hooks, capture, o.card);
        }, /^Error: observed run missing observation binding$/);
      } finally {
        await root.close();
      }
    });
  });

  test("negative: a read failure is raised by capture and a validation failure by the check", async () => {
    const changed = observed();
    changed.files["observation.rubric.md"] = bytes("changed");
    await withDir(changed.files, async (dir) => {
      const root = await openRoot(dir);
      try {
        await assert.rejects(
          captureStoredObservation(hooks, root, changed.card),
          { message: "observation rubric digest mismatch" },
        );
      } finally {
        await root.close();
      }
    });

    const o = observed();
    await withDir(o.files, async (dir) => {
      const root = await openRoot(dir);
      try {
        const capture = await captureStoredObservation(hooks, root, o.card);
        const other = { ...o.card, requestedModel: "other-model" };
        assert.throws(() => checkObservationCard(hooks, capture, other), {
          message: "observation transcript identity mismatch",
        });
      } finally {
        await root.close();
      }
    });
  });

  test("one capture serves two cards", async () => {
    const o = observed();
    const corrected: Scorecard = {
      ...o.card,
      assertions: o.card.assertions.map((a) =>
        a.id === "a" ? { ...a, evidence: citation("never said") } : a,
      ),
    };
    await withDir(o.files, (dir) =>
      withCountingRoot(dir, async (root, opens) => {
        const capture = await captureStoredObservation(hooks, root, o.card);
        checkObservationCard(hooks, capture, o.card);
        assert.throws(() => checkObservationCard(hooks, capture, corrected), {
          message:
            'observation assertion "a": observation citation quote absent from assistant output',
        });
        for (const name of [
          "observation.case.json",
          "observation.rubric.md",
          "observation.bank.md",
          "observation.inputs.json",
          "codex.transcript.json",
          "codex.turn-001.stdout",
        ])
          assert.equal(opens.get(name), 1, `${name} opened once`);
        assert.equal(
          [...opens.values()].reduce((sum, n) => sum + n, 0),
          opens.size,
          "no file is opened twice",
        );
      }),
    );
  });
});

function reviewed(
  o: Observed,
  overrides: Record<string, unknown> = {},
): { cardBytes: Buffer } {
  const cardBytes = marshalNormalizedScorecard(o.card);
  o.files["codex.prompt.txt"] = bytes("prompt");
  o.files["codex.stdout"] = bytes("stdout");
  o.files["codex.review.json"] = bytes(
    JSON.stringify({
      version: 1,
      scorecard_sha256: sha(cardBytes),
      grader_prompt_sha256: sha("prompt"),
      grader_stdout_sha256: sha("stdout"),
      reviewer: "rev",
      reviewer_kind: "human",
      independent: true,
      decision: "accepted",
      summary: "ok",
      assertions: [
        { id: "a", passed: true, reason: "r" },
        { id: "b", passed: false, reason: "r" },
      ],
      ...overrides,
    }),
  );
  return { cardBytes };
}

const checkReview = (o: Observed, cardBytes: Buffer) =>
  withDir(o.files, (dir) => validateSemanticReviewRoot(dir, cardBytes, o.card));

describe("semantic review receipts", () => {
  test("an observed card with an accepted review passes", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o);
    await checkReview(o, cardBytes);
  });

  test("a card without an observation binding needs no review", async () => {
    const o = observed();
    o.card.observation = null;
    await checkReview(o, marshalNormalizedScorecard(o.card));
  });

  test("negative: a missing review is reported as missing", async () => {
    const o = observed();
    await assert.rejects(checkReview(o, marshalNormalizedScorecard(o.card)), {
      message: "semantic review missing",
    });
  });

  test("negative: rejected and unresolved reviews are distinct failures", async () => {
    for (const decision of ["rejected", "unresolved"]) {
      const o = observed();
      const { cardBytes } = reviewed(o, { decision });
      await assert.rejects(checkReview(o, cardBytes), {
        message: `semantic review ${decision}`,
      });
    }
  });

  test("negative: a review of another card is refused", async () => {
    const o = observed();
    reviewed(o);
    await assert.rejects(checkReview(o, bytes("another card")), {
      message: "semantic review scorecard digest mismatch",
    });
  });

  test("negative: a retained grader prompt of other bytes fails", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o);
    o.files["codex.prompt.txt"] = bytes("edited");
    await assert.rejects(checkReview(o, cardBytes), {
      message: "semantic review grader prompt digest mismatch",
    });
  });

  test("negative: retained grader output of other bytes fails", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o);
    o.files["codex.stdout"] = bytes("edited");
    await assert.rejects(checkReview(o, cardBytes), {
      message: "semantic review grader stdout digest mismatch",
    });
  });

  test("negative: a missing grader input is reported with its label", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o);
    delete o.files["codex.prompt.txt"];
    await assert.rejects(checkReview(o, cardBytes), {
      message: /^semantic review grader prompt: /,
    });
    const p = observed();
    const second = reviewed(p);
    delete p.files["codex.stdout"];
    await assert.rejects(checkReview(p, second.cardBytes), {
      message: /^semantic review grader stdout: /,
    });
  });

  test("negative: receipt contents are validated after the sources", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o, { independent: false });
    await assert.rejects(checkReview(o, cardBytes), {
      message: "semantic review independent attestation required",
    });
  });

  test("negative: a receipt that is not JSON carries the decoder diagnostic", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o);
    o.files["codex.review.json"] = bytes("{");
    await assert.rejects(checkReview(o, cardBytes), {
      message: "semantic review JSON: unexpected end of JSON input",
    });
  });

  test("negative: a receipt that repeats a property or exceeds the scorecard limit is refused", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o);
    const receipt = o.files["codex.review.json"]!;
    o.files["codex.review.json"] = Buffer.concat([
      receipt.subarray(0, -1),
      bytes(',"decision":"accepted"}'),
    ]);
    await assert.rejects(checkReview(o, cardBytes), {
      message: 'semantic review JSON: duplicate JSON property "decision"',
    });
    const p = observed();
    const second = reviewed(p);
    p.files["codex.review.json"] = Buffer.alloc(
      MaxNormalizedScorecardBytes + 1,
      " ",
    );
    await assert.rejects(checkReview(p, second.cardBytes), {
      message: `semantic review read: read codex.review.json: input exceeds ${MaxNormalizedScorecardBytes}-byte limit`,
    });
  });

  test("negative: an unreadable review file is not reported as missing", async () => {
    const o = observed();
    const cardBytes = marshalNormalizedScorecard(o.card);
    o.files["codex.review.json/x"] = bytes("x");
    await assert.rejects(checkReview(o, cardBytes), {
      message: /^semantic review read: /,
    });
  });

  test("loading returns the decision and the exact receipt bytes", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o, { decision: "rejected" });
    await withDir(o.files, async (dir) => {
      const loaded = await loadSemanticReviewRoot(dir, cardBytes, o.card);
      assert.equal(loaded.review.decision, "rejected");
      assert.deepEqual(loaded.data, o.files["codex.review.json"]);
    });
  });

  // Each case carries two faults; the message names the earlier stage.
  const twoFaults: {
    name: string;
    message: string;
    arrange: (o: Observed) => Buffer;
  }[] = [
    {
      name: "another card's review and a changed grader prompt",
      message: "semantic review scorecard digest mismatch",
      arrange: (o) => {
        reviewed(o);
        o.files["codex.prompt.txt"] = bytes("edited");
        return bytes("another card");
      },
    },
    {
      name: "a changed grader prompt and a missing grader stdout",
      message: "semantic review grader prompt digest mismatch",
      arrange: (o) => {
        const { cardBytes } = reviewed(o);
        o.files["codex.prompt.txt"] = bytes("edited");
        delete o.files["codex.stdout"];
        return cardBytes;
      },
    },
    {
      name: "a missing grader prompt and a changed grader stdout",
      message: "semantic review grader prompt: ",
      arrange: (o) => {
        const { cardBytes } = reviewed(o);
        delete o.files["codex.prompt.txt"];
        o.files["codex.stdout"] = bytes("edited");
        return cardBytes;
      },
    },
    {
      name: "a changed grader stdout and an unattested review",
      message: "semantic review grader stdout digest mismatch",
      arrange: (o) => {
        const { cardBytes } = reviewed(o, { independent: false });
        o.files["codex.stdout"] = bytes("edited");
        return cardBytes;
      },
    },
  ];

  test("negative: with two faults the earlier stage is reported", async () => {
    for (const { name, message, arrange } of twoFaults) {
      const o = observed();
      const cardBytes = arrange(o);
      await assert.rejects(checkReview(o, cardBytes), (error: Error) => {
        assert.ok(
          error.message.startsWith(message),
          `${name}: ${error.message}`,
        );
        return true;
      });
    }
  });

  const capture = (o: Observed, cardBytes: Buffer, card = o.card) =>
    withDir(o.files, (dir) =>
      withCountingRoot(dir, (root) =>
        captureSemanticReview(root, cardBytes, card),
      ),
    );

  test("capture returns the decision and the exact receipt bytes", async () => {
    for (const decision of ["accepted", "rejected", "unresolved"]) {
      const o = observed();
      const { cardBytes } = reviewed(o, { decision });
      const result = await capture(o, cardBytes);
      assert.ok(result.ok, decision);
      assert.equal(result.review.decision, decision);
      assert.deepEqual(result.data, o.files["codex.review.json"]);
    }
  });

  test("negative: capture returns each failure as a value", async () => {
    const cases: {
      name: string;
      message: string | RegExp;
      arrange: (o: Observed) => Buffer;
    }[] = [
      {
        name: "missing review",
        message: "semantic review missing",
        arrange: (o) => marshalNormalizedScorecard(o.card),
      },
      {
        name: "unreadable review",
        message: /^semantic review read: /,
        arrange: (o) => {
          o.files["codex.review.json/x"] = bytes("x");
          return marshalNormalizedScorecard(o.card);
        },
      },
      {
        name: "invalid review JSON",
        message: "semantic review JSON: unexpected end of JSON input",
        arrange: (o) => {
          const { cardBytes } = reviewed(o);
          o.files["codex.review.json"] = bytes("{");
          return cardBytes;
        },
      },
      {
        name: "another card's review",
        message: "semantic review scorecard digest mismatch",
        arrange: (o) => {
          reviewed(o);
          return bytes("another card");
        },
      },
      {
        name: "missing grader prompt",
        message: /^semantic review grader prompt: /,
        arrange: (o) => {
          const { cardBytes } = reviewed(o);
          delete o.files["codex.prompt.txt"];
          return cardBytes;
        },
      },
      {
        name: "changed grader prompt",
        message: "semantic review grader prompt digest mismatch",
        arrange: (o) => {
          const { cardBytes } = reviewed(o);
          o.files["codex.prompt.txt"] = bytes("edited");
          return cardBytes;
        },
      },
      {
        name: "missing grader stdout",
        message: /^semantic review grader stdout: /,
        arrange: (o) => {
          const { cardBytes } = reviewed(o);
          delete o.files["codex.stdout"];
          return cardBytes;
        },
      },
      {
        name: "changed grader stdout",
        message: "semantic review grader stdout digest mismatch",
        arrange: (o) => {
          const { cardBytes } = reviewed(o);
          o.files["codex.stdout"] = bytes("edited");
          return cardBytes;
        },
      },
      {
        name: "contents refused after the sources",
        message: "semantic review independent attestation required",
        arrange: (o) => reviewed(o, { independent: false }).cardBytes,
      },
    ];
    for (const { name, message, arrange } of cases) {
      const o = observed();
      const result = await capture(o, arrange(o));
      assert.equal(result.ok, false, name);
      if (result.ok) continue;
      assert.ok(result.error instanceof Error, name);
      if (typeof message === "string")
        assert.equal(result.error.message, message, name);
      else assert.match(result.error.message, message, name);
    }
  });

  test("negative: capture reports the earlier stage when two faults are present", async () => {
    for (const { name, message, arrange } of twoFaults) {
      const o = observed();
      const result = await capture(o, arrange(o));
      assert.equal(result.ok, false, name);
      if (result.ok) continue;
      assert.ok(result.error.message.startsWith(message), name);
    }
  });

  test("capture opens the review and both grader inputs once", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o);
    await withDir(o.files, (dir) =>
      withCountingRoot(dir, async (root, opens) => {
        const result = await captureSemanticReview(root, cardBytes, o.card);
        assert.ok(result.ok);
        assert.deepEqual(
          [...opens.entries()].sort(),
          [
            ["codex.prompt.txt", 1],
            ["codex.review.json", 1],
            ["codex.stdout", 1],
          ],
          "exactly the three files, once each",
        );
      }),
    );
  });

  test("each grader input is read and checked before the next is read", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o);
    o.files["codex.prompt.txt"] = bytes("edited");
    await withDir(o.files, (dir) =>
      withCountingRoot(dir, async (root, opens) => {
        const result = await captureSemanticReview(root, cardBytes, o.card);
        assert.equal(result.ok, false);
        assert.equal(opens.get("codex.prompt.txt"), 1);
        assert.equal(opens.has("codex.stdout"), false, "stdout never opened");
      }),
    );
    const p = observed();
    const second = reviewed(p, { independent: false });
    await withDir(p.files, (dir) =>
      withCountingRoot(dir, async (root, opens) => {
        const result = await captureSemanticReview(
          root,
          second.cardBytes,
          p.card,
        );
        assert.equal(result.ok, false);
        assert.equal(opens.get("codex.stdout"), 1, "sources read first");
      }),
    );
  });

  test("negative: the wrapper rejects with the captured error", async () => {
    const o = observed();
    const cardBytes = marshalNormalizedScorecard(o.card);
    o.files["codex.review.json/x"] = bytes("x");
    const result = await capture(o, cardBytes);
    assert.equal(result.ok, false);
    if (result.ok) return;
    await withDir(o.files, (dir) =>
      assert.rejects(
        loadSemanticReviewRoot(dir, cardBytes, o.card),
        (error: Error) => {
          assert.equal(error.message, result.error.message);
          assert.equal(
            (error.cause as Error).message,
            (result.error.cause as Error).message,
          );
          return true;
        },
      ),
    );
  });

  test("a card without a binding opens no review file", async () => {
    const o = observed();
    reviewed(o);
    o.card.observation = null;
    await withDir(o.files, (dir) =>
      withCountingRoot(dir, async (root, opens) => {
        await validateSemanticReviewRoot(
          root,
          marshalNormalizedScorecard(o.card),
          o.card,
        );
        assert.equal(opens.size, 0);
      }),
    );
  });
});

function adjudicated(
  o: Observed,
  cardBytes: Buffer,
  overrides: Record<string, unknown> = {},
) {
  const review = o.files["codex.review.json"]!;
  const source = JSON.parse(review.toString()) as Record<string, string>;
  o.files["codex.adjudication.json"] = bytes(
    JSON.stringify({
      version: 1,
      scorecard_sha256: sha(cardBytes),
      grader_prompt_sha256: source.grader_prompt_sha256,
      grader_stdout_sha256: source.grader_stdout_sha256,
      source_review_sha256: sha(review),
      reviewer: "adj",
      reviewer_kind: "human",
      independent: true,
      summary: "fixed",
      assertions: [
        { id: "a", passed: false, reason: "r", evidence: citation() },
        { id: "b", passed: false, reason: "r", evidence: citation() },
      ],
      ...overrides,
    }),
  );
}

const loadAdjudication = (o: Observed, cardBytes: Buffer, card = o.card) =>
  withDir(o.files, (dir) =>
    loadAssertionAdjudicationRoot(hooks, dir, cardBytes, card),
  );

describe("assertion adjudication receipts", () => {
  test("a directory without an adjudication file yields none", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o, { decision: "rejected" });
    assert.equal(await loadAdjudication(o, cardBytes), null);
  });

  test("a valid adjudication against a rejected review loads", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o, { decision: "rejected" });
    adjudicated(o, cardBytes);
    const adjudication = await loadAdjudication(o, cardBytes);
    assert.equal(adjudication?.reviewer, "adj");
    assert.equal(adjudication?.assertions?.length, 2);
  });

  test("negative: a missing original card is refused", async () => {
    const o = observed();
    await assert.rejects(loadAdjudication(o, bytes("x"), null as never), {
      message: "assertion adjudication original card missing",
    });
  });

  test("negative: an adjudication for a card that is not observed fails", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o, { decision: "rejected" });
    adjudicated(o, cardBytes);
    o.card.observation = null;
    await assert.rejects(loadAdjudication(o, cardBytes), {
      message: "assertion adjudication requires observed original card",
    });
  });

  test("negative: only an explicitly rejected review can be adjudicated", async () => {
    for (const decision of ["accepted", "unresolved"]) {
      const o = observed();
      const { cardBytes } = reviewed(o, { decision });
      adjudicated(o, cardBytes);
      await assert.rejects(loadAdjudication(o, cardBytes), {
        message:
          "assertion adjudication requires explicitly rejected source review",
      });
    }
  });

  test("negative: a missing source review is reported under the adjudication", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o, { decision: "rejected" });
    adjudicated(o, cardBytes);
    delete o.files["codex.review.json"];
    await assert.rejects(loadAdjudication(o, cardBytes), {
      message: "assertion adjudication source review: semantic review missing",
    });
  });

  test("negative: the original evidence is re-proved first", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o, { decision: "rejected" });
    adjudicated(o, cardBytes);
    o.files["observation.rubric.md"] = bytes("changed");
    await assert.rejects(loadAdjudication(o, cardBytes), {
      message:
        "assertion adjudication original evidence: observation rubric digest mismatch",
    });
  });

  test("negative: corrected assertions are re-proved against the transcript", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o, { decision: "rejected" });
    adjudicated(o, cardBytes, {
      assertions: [
        { id: "a", passed: false, reason: "r", evidence: citation("nope") },
        { id: "b", passed: false, reason: "r", evidence: citation() },
      ],
    });
    await assert.rejects(loadAdjudication(o, cardBytes), {
      message:
        'assertion adjudication corrected evidence: observation assertion "a": observation citation quote absent from assistant output',
    });
  });

  test("negative: adjudication contents are validated", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o, { decision: "rejected" });
    adjudicated(o, cardBytes, { version: 2 });
    await assert.rejects(loadAdjudication(o, cardBytes), {
      message: "assertion adjudication version must be 1",
    });
  });

  test("an absent adjudication file yields none even when the original evidence is broken", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o, { decision: "rejected" });
    o.files["observation.rubric.md"] = bytes("changed");
    assert.equal(await loadAdjudication(o, cardBytes), null);
  });

  test("negative: the original evidence is reported before a missing source review", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o, { decision: "rejected" });
    adjudicated(o, cardBytes);
    o.files["observation.rubric.md"] = bytes("changed");
    delete o.files["codex.review.json"];
    await assert.rejects(loadAdjudication(o, cardBytes), {
      message:
        "assertion adjudication original evidence: observation rubric digest mismatch",
    });
  });

  test("negative: the rejected requirement comes before the adjudication contents", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o, { decision: "accepted" });
    adjudicated(o, cardBytes, { version: 2 });
    await assert.rejects(loadAdjudication(o, cardBytes), {
      message:
        "assertion adjudication requires explicitly rejected source review",
    });
  });

  test("negative: an unreadable adjudication file is not reported as absent", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o, { decision: "rejected" });
    o.files["codex.adjudication.json/x"] = bytes("x");
    await assert.rejects(loadAdjudication(o, cardBytes), {
      message: /^assertion adjudication read: /,
    });
  });

  test("negative: a failing original evidence opens no review file", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o, { decision: "rejected" });
    adjudicated(o, cardBytes);
    o.files["observation.rubric.md"] = bytes("changed");
    const opens = await withDir(o.files, (dir) =>
      withCountingRoot(dir, async (root, opens) => {
        await assert.rejects(
          loadAssertionAdjudicationRoot(hooks, root, cardBytes, o.card),
          {
            message:
              "assertion adjudication original evidence: observation rubric digest mismatch",
          },
        );
        return opens;
      }),
    );
    assert.equal(
      [...opens.keys()].some((name) => /\.(review|prompt|stdout)/.test(name)),
      false,
    );
  });
});

describe("card review assessment", () => {
  /** Captures the observation as a caller does, then assesses the card. */
  const assess = (
    o: Observed,
    cardBytes: Buffer,
    card: Scorecard = o.card,
    capturedFrom: Scorecard = o.card,
  ) =>
    withDir(o.files, (dir) =>
      withCountingRoot(dir, async (root, opens) => {
        const observation = await captureStoredObservation(
          hooks,
          root,
          capturedFrom,
        );
        opens.clear();
        const outcome = await assessCardReview(
          hooks,
          root,
          cardBytes,
          card,
          observation,
        );
        return { outcome, opens };
      }),
    );

  test("observed usage on a retained card leaves eligibility dependent on review", async () => {
    const o = observed();
    o.card.observedUsage = { subject: { tokens: 0n }, grader: { tokens: 8n } };
    o.card.tokens = 8n;
    const { cardBytes } = reviewed(o);
    const card = parseStoredScorecard(
      cardBytes,
      o.card.provider,
      o.card.scenario,
      o.card.asset,
      AssetKind.Skill,
    );
    assert.deepEqual(card.observedUsage, o.card.observedUsage);
    assert.deepEqual((await assess(o, cardBytes, card, card)).outcome, {
      accepted: true,
    });
    delete o.files["codex.review.json"];
    assert.deepEqual((await assess(o, cardBytes, card, card)).outcome, {
      accepted: false,
      diagnostic: "semantic review missing",
      adjudication: null,
      adjudicationDiagnostic: "",
    });
  });

  test("accepted card: no adjudication read", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o);
    adjudicated(o, cardBytes);
    const { outcome, opens } = await assess(o, cardBytes);
    assert.deepEqual(outcome, { accepted: true });
    assert.equal(opens.get("codex.review.json"), 1);
    assert.equal(opens.has("codex.adjudication.json"), false);
  });

  test("unbound card: no review read", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o, { decision: "rejected" });
    adjudicated(o, cardBytes);
    const unbound = { ...o.card, observation: null };
    const opens = await withDir({}, (dir) =>
      withCountingRoot(dir, async (root, opens) => {
        const outcome = await assessCardReview(
          hooks,
          root,
          cardBytes,
          unbound,
          await captureStoredObservation(hooks, root, unbound),
        );
        assert.deepEqual(outcome, { accepted: true });
        return opens;
      }),
    );
    assert.equal(opens.size, 0);
  });

  test("rejected, no adjudication file", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o, { decision: "rejected" });
    const { outcome, opens } = await assess(o, cardBytes);
    assert.deepEqual(outcome, {
      accepted: false,
      diagnostic: "semantic review rejected",
      adjudication: null,
      adjudicationDiagnostic: "",
    });
    assert.equal(
      [...opens.keys()].some(
        (name) =>
          name.startsWith("observation.") || name === "codex.transcript.json",
      ),
      false,
    );
  });

  test("rejected, valid adjudication", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o, { decision: "rejected" });
    adjudicated(o, cardBytes);
    const { outcome } = await assess(o, cardBytes);
    assert.ok(!outcome.accepted);
    assert.equal(outcome.diagnostic, "semantic review rejected");
    assert.equal(outcome.adjudication?.reviewer, "adj");
    assert.equal(outcome.adjudication?.assertions?.length, 2);
    assert.equal(outcome.adjudicationDiagnostic, "");
  });

  test("unresolved review with an adjudication file", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o, { decision: "unresolved" });
    adjudicated(o, cardBytes);
    const { outcome } = await assess(o, cardBytes);
    assert.deepEqual(outcome, {
      accepted: false,
      diagnostic: "semantic review unresolved",
      adjudication: null,
      adjudicationDiagnostic:
        "assertion adjudication requires explicitly rejected source review",
    });
  });

  test("missing review, without an adjudication file", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o, { decision: "rejected" });
    delete o.files["codex.review.json"];
    const { outcome } = await assess(o, cardBytes);
    assert.deepEqual(outcome, {
      accepted: false,
      diagnostic: "semantic review missing",
      adjudication: null,
      adjudicationDiagnostic: "",
    });
  });

  test("missing review, with an adjudication file", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o, { decision: "rejected" });
    adjudicated(o, cardBytes);
    delete o.files["codex.review.json"];
    const { outcome } = await assess(o, cardBytes);
    assert.deepEqual(outcome, {
      accepted: false,
      diagnostic: "semantic review missing",
      adjudication: null,
      adjudicationDiagnostic:
        "assertion adjudication source review: semantic review missing",
    });
  });

  test("an unreadable adjudication file is not reported as absent", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o, { decision: "rejected" });
    o.files["codex.adjudication.json/x"] = bytes("x");
    const { outcome } = await assess(o, cardBytes);
    assert.ok(!outcome.accepted);
    assert.equal(outcome.adjudication, null);
    assert.match(
      outcome.adjudicationDiagnostic,
      /^assertion adjudication read: /,
    );
  });

  test("negative: the original evidence is re-proved first", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o, { decision: "rejected" });
    adjudicated(o, cardBytes);
    const other = { ...o.card, requestedModel: "other-model" };
    const { outcome } = await assess(
      o,
      marshalNormalizedScorecard(other),
      other,
    );
    assert.ok(!outcome.accepted);
    assert.equal(
      outcome.diagnostic,
      "semantic review scorecard digest mismatch",
    );
    assert.equal(outcome.adjudication, null);
    assert.equal(
      outcome.adjudicationDiagnostic,
      "assertion adjudication original evidence: observation transcript identity mismatch",
    );
  });

  test("negative: corrected assertions are re-proved against the capture", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o, { decision: "rejected" });
    adjudicated(o, cardBytes, {
      assertions: [
        { id: "a", passed: false, reason: "r", evidence: citation("nope") },
        { id: "b", passed: false, reason: "r", evidence: citation() },
      ],
    });
    const { outcome } = await assess(o, cardBytes);
    assert.ok(!outcome.accepted);
    assert.equal(outcome.adjudication, null);
    assert.equal(
      outcome.adjudicationDiagnostic,
      'assertion adjudication corrected evidence: observation assertion "a": observation citation quote absent from assistant output',
    );
  });

  test("one review capture judges the adjudication", async () => {
    const o = observed();
    const { cardBytes } = reviewed(o, { decision: "rejected" });
    adjudicated(o, cardBytes);
    const accepted = JSON.parse(o.files["codex.review.json"]!.toString());
    accepted.decision = "accepted";
    const { outcome, opens } = await withDir(o.files, (dir) =>
      withRewritingRoot(
        dir,
        {
          "codex.review.json": JSON.stringify(accepted),
          "observation.rubric.md": "changed",
        },
        async (root, opens) => {
          const observation = await captureStoredObservation(
            hooks,
            root,
            o.card,
          );
          opens.clear();
          const outcome = await assessCardReview(
            hooks,
            root,
            cardBytes,
            o.card,
            observation,
          );
          return { outcome, opens };
        },
      ),
    );
    assert.ok(!outcome.accepted);
    assert.equal(outcome.diagnostic, "semantic review rejected");
    assert.equal(outcome.adjudication?.reviewer, "adj");
    assert.equal(outcome.adjudicationDiagnostic, "");
    assert.deepEqual(Object.fromEntries(opens), {
      "codex.review.json": 1,
      "codex.prompt.txt": 1,
      "codex.stdout": 1,
      "codex.adjudication.json": 1,
    });
  });
});

test("negative: parseCycleArtifactEvidence validates base64 lookup table with CRLF, padding, and illegal bytes", () => {
  const raw = Buffer.from([0x00, 0xfe, 0xff, 0x41]);
  const b64 = raw.toString("base64");
  const valid = parseCycleArtifactEvidence(
    Buffer.from(
      JSON.stringify({
        declarations: [],
        inputs: { a: `${b64.slice(0, 4)}\r\n${b64.slice(4)}` },
        proofs: [],
      }),
    ),
  );
  assert.deepEqual(valid.inputs?.get("a"), raw);

  for (const [bad, offset] of [
    ["YWJ!", 3],
    ["YW-j", 2],
    ["YW\u00ffj", 2],
    ["A===", 1],
  ] as const) {
    assert.throws(
      () =>
        parseCycleArtifactEvidence(
          Buffer.from(
            JSON.stringify({
              declarations: [],
              inputs: { a: bad },
              proofs: [],
            }),
          ),
        ),
      new RegExp(`illegal base64 data at input byte ${offset}`),
      bad,
    );
  }
});
