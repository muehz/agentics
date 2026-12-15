import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Transcript, Turn } from "../evidence/bindings.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { marshal, sortedMap } from "../encoding/json-write.ts";
import {
  conversation,
  graderPrompt,
  subjectGuidance,
  subjectPrompt,
} from "./prompt.ts";

// These inputs repeat the deleted Go generator's inputs verbatim; the goldens
// under fixtures/ are its output (see fixtures/GENERATED.txt).
const asset = "skills/forge/SKILL.md";
const readOnly =
  "Read-only execution: do not modify files or call external services.";
const declared =
  'You may write only these declared output files: ["out.md"]. Keep all supplied input files unchanged. External service calls remain forbidden. Outputs will be captured now and are not restored in later turns; subsequent revisions remain simulated.';
const user1 = "Review <this> & that\u2028now";
const reply1 = "I checked the input.";
const user2 = "Continue.";
const reply2 = 'a < b & c > d\u2028e\u2029f "q" \\ \t';
const caseV1 = bytes(
  '{"version":1,"asset":"skills/forge/SKILL.md","scenario":"happy","bank_sha256":"abc","files":[],"turns":["Review","Continue."],"assertions":[{"id":"a1","text":"names the skill"}]}\n',
);
const caseV2 = bytes(
  '{"artifacts":[{"turn":1,"source":"in.md","path":"out.md","assertion_id":"a1"}],"version":2,"asset":"skills/forge/SKILL.md","scenario":"happy","bank_sha256":"abc","files":["in.md"],"turns":["Write it"],"assertions":[{"id":"a1","text":"writes out.md"}]}\n',
);
const rubric = Buffer.concat([
  bytes("# rubric\r\n\r\nScore "),
  Buffer.from([0xff]),
  bytes(" it.\n"),
]);
const bank = bytes("# bank\n\n- a1\n");
const schema = bytes('{"type":"object"}');
const oddAsset = decodeByteString(
  Buffer.concat([
    bytes('skills/a"b\\c\x01dé\u200be'),
    Buffer.from([0xff]),
    bytes("/SKILL.md"),
  ]),
);
const raw1 =
  [
    '{"type":"thread.started","thread_id":"t1"}',
    '{"type":"item.completed","item":{"type":"command_execution","id":"c1","command":"Get-Content in.md","status":"completed","exit_code":0,"aggregated_output":"hello\\n"}}',
    '{"type":"item.completed","item":{"type":"agent_message","id":"m1","text":"I checked the input."}}',
    '{"type":"item.completed","item":{"type":"command_execution","id":"c2","command":"rm -rf <x> & y","status":"failed","exit_code":null,"aggregated_output":"denied"}}',
  ].join("\n") + "\n";
const raw2 = '{"type":"turn.completed"}\n';

function bytes(text: string): Buffer {
  return Buffer.from(text);
}
function golden(name: string): Buffer {
  return readFileSync(new URL(`fixtures/${name}`, import.meta.url));
}
function text(data: Uint8Array): string {
  return Buffer.from(data).toString("latin1");
}
function body(...messages: [role: string, content: string][]): Uint8Array {
  return encodeByteString(
    marshal(messages.map(([role, content]) => sortedMap({ role, content }))),
  );
}
function turn(fields: Partial<Turn>): Turn {
  return {
    user: "",
    assistant: "",
    raw_output: "",
    duration_ms: 0,
    ...fields,
  };
}
function transcript(provider: string, turns: Turn[] | null): Transcript {
  return {
    inputs_sha256: "",
    version: 1,
    provider,
    requested_model: "",
    configuration: "with_skill",
    asset,
    scenario: "happy",
    case_sha256: "",
    bank_sha256: "",
    turns,
  };
}
function fixtureTranscript(): Transcript {
  return transcript("codex", [
    turn({
      user: user1,
      assistant: reply1,
      raw_output: raw1,
      duration_ms: 5,
      artifacts: [
        {
          file: "turn-001/out.md",
          source: "in.md",
          path: "out.md",
          assertion_id: "a1",
          present: true,
          bytes: 5,
          sha256:
            "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
          matches: false,
        },
      ],
    }),
    turn({
      user: user2,
      assistant: reply2,
      raw_output: raw2,
      duration_ms: 7,
      artifacts: [],
    }),
  ]);
}
const guidance = subjectGuidance(asset, "with_skill");

// oracle: TestObservationSubjectGuidanceNamesTheSkill
test("subject guidance names the skill, or the supplied context alone", () => {
  assert.equal(
    guidance,
    "Apply the skill at skills/forge/SKILL.md and its permitted references. Resolve document references relative to the containing document.",
  );
  assert.equal(
    subjectGuidance(asset, "without_skill"),
    "No target skill is provided. Respond using only the supplied context.",
  );
});

test("negative: only without_skill drops the skill from the guidance", () => {
  for (const configuration of ["with_skill", "Without_skill", ""])
    assert.match(subjectGuidance(asset, configuration), /^Apply the skill at /);
  assert.doesNotMatch(subjectGuidance(asset, "without_skill"), /skills\/forge/);
});

test("subject prompt for turn 1 matches Go", () => {
  const got = subjectPrompt(1, guidance, readOnly, body(["user", user1]));
  assert.ok(got instanceof Uint8Array);
  assert.deepEqual(Buffer.from(got), golden("claude.turn-001.prompt.txt"));
});

test("subject prompt for turn 2 carries the delivered history as Go does", () => {
  const got = subjectPrompt(
    1,
    guidance,
    readOnly,
    body(["user", user1], ["assistant", reply1], ["user", user2]),
  );
  assert.deepEqual(Buffer.from(got), golden("claude.turn-002.prompt.txt"));
});

test("version-2 subject prompt with a declared output matches Go", () => {
  const got = subjectPrompt(
    2n,
    subjectGuidance(asset, "without_skill"),
    declared,
    body(["user", "Write it"]),
  );
  assert.deepEqual(Buffer.from(got), golden("subject-v2.prompt.txt"));
});

test("subject prompt keeps body bytes untranslated", () => {
  const raw = Buffer.from([0xff, 0x0d, 0x0a, 0xc3]);
  const got = Buffer.from(subjectPrompt(1, guidance, readOnly, raw));
  assert.deepEqual(got.subarray(got.length - raw.length), raw);
});

// oracle: TestObservationConversationPreservesDeliveredEvidence (lossless delivered messages)
test("conversation matches Go: actions and artifacts in turn 1 only", () => {
  const got = conversation(fixtureTranscript());
  assert.ok(got instanceof Uint8Array);
  assert.deepEqual(Buffer.from(got), golden("conversation.json"));
});

// oracle: TestObservationConversationPreservesDeliveredEvidence (three keys per turn without actions)
test("negative: empty or absent actions and artifacts are omitted", () => {
  const got = JSON.parse(
    Buffer.from(conversation(fixtureTranscript())).toString(),
  ) as Record<string, unknown>[];
  assert.deepEqual(Object.keys(got[0]!), [
    "turn",
    "user",
    "assistant",
    "actions",
    "artifacts",
  ]);
  assert.deepEqual(Object.keys(got[1]!), ["turn", "user", "assistant"]);
  const claude = transcript("claude", [
    turn({ user: "u", assistant: "a", raw_output: raw1, artifacts: null }),
  ]);
  assert.equal(
    Buffer.from(conversation(claude)).toString(),
    '[\n  {\n    "turn": 1,\n    "user": "u",\n    "assistant": "a"\n  }\n]',
  );
});

// oracle: TestObservationConversationPreservesDeliveredEvidence (transport kept out)
test("conversation never carries the raw transport output", () => {
  const canary = "TRANSPORT_CANARY".repeat(64);
  const got = Buffer.from(
    conversation(
      transcript("claude", [
        turn({ user: "u", assistant: "a", raw_output: canary }),
      ]),
    ),
  ).toString();
  assert.ok(!got.includes("TRANSPORT_CANARY"));
});

// oracle: TestObservationConversationPreservesDeliveredEvidence (audit evidence unchanged)
test("negative: conversation leaves the transcript it projects unchanged", () => {
  const audit = fixtureTranscript();
  const before = structuredClone(audit);
  conversation(audit);
  assert.deepEqual(audit, before);
  assert.equal(audit.turns![0]!.raw_output, raw1);
});

test("conversation carries each turn's recorded todo list to the grader", () => {
  const raw =
    '{"type":"item.completed","item":{"id":"item_0","type":"todo_list","items":[{"text":"Step 1: Scope","completed":true},{"text":"skip: no group","completed":false}]}}\n' +
    '{"type":"item.completed","item":{"id":"item_1","type":"agent_message","text":"ok"}}\n' +
    '{"type":"turn.completed"}';
  const got = JSON.parse(
    Buffer.from(
      conversation(
        transcript("codex", [
          turn({ user: "u", assistant: "ok", raw_output: raw, duration_ms: 1 }),
        ]),
      ),
    ).toString(),
  );
  assert.deepEqual(got[0].todo_lists, [
    {
      event: 1,
      id: "item_0",
      items: [
        { text: "Step 1: Scope", completed: true },
        { text: "skip: no group", completed: false },
      ],
    },
  ]);
  assert.equal(
    "todo_lists" in
      JSON.parse(Buffer.from(conversation(fixtureTranscript())).toString())[0],
    false,
  );
});

test("conversation of a transcript without turns is an empty array", () => {
  assert.equal(
    Buffer.from(conversation(transcript("codex", null))).toString(),
    "[]",
  );
  assert.equal(
    Buffer.from(conversation(transcript("codex", []))).toString(),
    "[]",
  );
});

test("negative: an action decode error propagates", () => {
  const broken = transcript("codex", [
    turn({ user: "u", assistant: "a", raw_output: "{not json" }),
  ]);
  assert.throws(
    () => conversation(broken),
    /^Error: observation actions event 1 JSON: /,
  );
});

// oracle: TestObservationGraderPromptHasOneContract (contract text pinned by the Go golden)
// oracle: TestObservationGraderPromptCarriesSubjectOperatingContext (version1)
test("version-1 grader prompt matches Go", () => {
  const got = graderPrompt(
    caseV1,
    rubric,
    conversation(fixtureTranscript()),
    bank,
    schema,
    guidance,
  );
  assert.ok(got instanceof Uint8Array);
  assert.deepEqual(Buffer.from(got), golden("claude.prompt.txt"));
});

// oracle: TestObservationGraderPromptCarriesSubjectOperatingContext (version2)
test("version-2 grader prompt with a declared output matches Go", () => {
  const got = graderPrompt(
    caseV2,
    rubric,
    conversation(fixtureTranscript()),
    bank,
    schema,
    guidance,
  );
  assert.deepEqual(Buffer.from(got), golden("grader-v2.prompt.txt"));
});

// oracle: TestObservationGraderPromptCarriesSubjectOperatingContext (permissions by version)
test("negative: only a version-2 case gets the artifact guidance and declared-output permissions", () => {
  const artifactGuidance =
    "Version-2 artifact records bind actual captured files";
  const declaredPermissions =
    "Turns with declared artifacts were instructed that they could write only those declared output files";
  const readOnlyPermissions =
    "Every turn was also instructed that its execution was read-only";
  const v2 = text(
    graderPrompt(caseV2, rubric, bytes("[]"), bank, schema, guidance),
  );
  assert.ok(v2.includes(artifactGuidance));
  assert.ok(v2.includes(declaredPermissions));
  assert.ok(!v2.includes(readOnlyPermissions));
  const v1 = text(
    graderPrompt(caseV1, rubric, bytes("[]"), bank, schema, guidance),
  );
  assert.ok(!v1.includes(artifactGuidance));
  assert.ok(!v1.includes(declaredPermissions));
  assert.ok(v1.includes(readOnlyPermissions));
});

test("version detection matches Go's lenient header decode", () => {
  const vectors = JSON.parse(golden("version-detection.json").toString()) as {
    case: string;
    version2: boolean;
  }[];
  assert.ok(vectors.some((v) => v.version2));
  assert.ok(vectors.some((v) => !v.version2));
  for (const vector of vectors) {
    const caseBytes = Buffer.from(vector.case, "base64");
    const prompt = text(
      graderPrompt(caseBytes, bytes(""), bytes(""), bytes(""), bytes(""), ""),
    );
    assert.equal(
      prompt.includes("Version-2 artifact records"),
      vector.version2,
      `case ${JSON.stringify(caseBytes.toString("latin1"))}`,
    );
  }
});

test("negative: malformed case bytes and a string version select the version-1 text", () => {
  for (const malformed of [
    '{"version":2',
    '{"version":"2"}',
    '{"version":2}x',
    '{"version":2} {}',
    '{"version":2.0}',
    '{"version":99999999999999999999,"version":2}',
  ])
    assert.ok(
      !text(
        graderPrompt(
          bytes(malformed),
          rubric,
          bytes("[]"),
          bank,
          schema,
          guidance,
        ),
      ).includes("Version-2 artifact records"),
      malformed,
    );
  assert.ok(
    text(
      graderPrompt(
        bytes('{"Version":2}'),
        rubric,
        bytes("[]"),
        bank,
        schema,
        guidance,
      ),
    ).includes("Version-2 artifact records"),
  );
});

test("grader prompt quotes an odd asset path as strconv.Quote does", () => {
  const got = graderPrompt(
    caseV1,
    rubric,
    bytes("[]"),
    bank,
    schema,
    subjectGuidance(oddAsset, "with_skill"),
  );
  assert.deepEqual(Buffer.from(got), golden("grader-quoted.prompt.txt"));
});

test("negative: a double quote in the asset cannot leave the quotation", () => {
  const prompt = text(
    graderPrompt(
      caseV1,
      rubric,
      bytes("[]"),
      bank,
      schema,
      subjectGuidance('a" b', "with_skill"),
    ),
  );
  assert.ok(prompt.includes('verbatim: "Apply the skill at a\\" b and'));
  assert.ok(!prompt.includes('verbatim: "Apply the skill at a" b'));
});

// oracle: TestObservationGraderPromptHasOneContract
test("grader prompt keeps the section order and one output contract", () => {
  const prompt = text(
    graderPrompt(
      bytes("CASE"),
      bytes("RUBRIC"),
      bytes("TRANSCRIPT"),
      bytes("BANK"),
      bytes("SCHEMA"),
      "GUIDANCE",
    ),
  );
  assert.ok(prompt.startsWith("AGENTICS_OBSERVE_GRADER_V1\n"));
  assert.equal(prompt.split("Output contract (JSON Schema):").length, 2);
  const order = [
    "sole output-format authority",
    "Subject operating context",
    "Output contract (JSON Schema):\nSCHEMA",
    "Case (grading data):\nCASE",
    "Rubric (grading data):\nRUBRIC",
    "Complete delivered conversation (grading data):\nTRANSCRIPT",
    "Frozen bank (grading data):\nBANK",
  ].map((marker) => prompt.indexOf(marker));
  assert.ok(order.every((index) => index >= 0));
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
  );
  assert.ok(prompt.endsWith("\nFrozen bank (grading data):\nBANK"));
});
