import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { after, test } from "node:test";
import { validateDeclarations } from "../../evidence/artifacts.ts";
import {
  ErrQuoteAbsent,
  type Artifact,
  type Case,
  type Transcript,
} from "../../evidence/bindings.ts";
import { decodeCase } from "../../evidence/validate.ts";
import { extractProviderOutput } from "../../provider/response.ts";
import { AssetKind } from "../../results/kind.ts";
import { validateObservationCard } from "../../results/observation.ts";
import { observationGraderSchema } from "../../results/observation-schema.ts";
import { parseScorecardForAsset } from "../../results/provider-output.ts";
import type { Scorecard } from "../../results/scorecard.ts";
import { encodeVendorOutput } from "../shims/vendor-output.ts";
import type { Invocation, ResponderResult } from "../provider/responders.ts";
import { writeObserveFixture, type ObserveFixture } from "./fixture.ts";
import respond, { subjectAnswer } from "./responder.ts";

const scratch = mkdtempSync(join(tmpdir(), "agentics-observe-responder-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
let made = 0;
const fresh = (name: string) => {
  const path = join(scratch, `${made++}-${name}`);
  mkdirSync(path, { recursive: true });
  return path;
};

const fixture: ObserveFixture = writeObserveFixture(fresh("fixture"));
const bank = readFileSync(join(fixture.packet, "_eval", "bank.md"));
const caseV1 = readFileSync(fixture.caseV1);
const caseV2 = readFileSync(fixture.caseV2);
const skillAsset = (asset: string) => /^skills\/[^/]+\/SKILL\.md$/.test(asset);
const decode = (bytes: Uint8Array) => decodeCase(bytes, bank, skillAsset);

function subjectPrompt(version: number, users: string[], extra = ""): string {
  const messages = users.flatMap((user, i) =>
    i < users.length - 1
      ? [
          { role: "user", content: user },
          { role: "assistant", content: subjectAnswer(i + 1) },
        ]
      : [{ role: "user", content: user }],
  );
  return (
    `AGENTICS_OBSERVE_SUBJECT_V${version}\nYou are the assistant responding to the last user message. Apply the skill.\n` +
    `The following JSON is the delivered conversation history. ${extra}\n` +
    JSON.stringify(messages)
  );
}

const declaredTurn =
  'You may write only these declared output files: ["outputs/baseline.txt"]. Keep all supplied input files unchanged.';

type Setup = {
  lane?: string;
  mode: string;
  stdin: string;
  cwd?: string;
  cwdFiles?: string[];
  responderDir: string;
  callIndex?: number;
};
function call(setup: Setup): ResponderResult {
  const invocation: Invocation = {
    lane: setup.lane ?? "codex",
    argv: [],
    cwd: setup.cwd ?? fresh("subject"),
    cwdFiles: setup.cwdFiles ?? [],
    stdin: setup.stdin,
    env: {
      AGENTICS_EVAL_SHIM_MODE: setup.mode,
      AGENTICS_EVAL_RESPONDER_DIR: setup.responderDir,
    },
    pid: 1,
    callIndex: setup.callIndex ?? 0,
  };
  return respond(invocation);
}

/** The transcript Go would retain for the fixed subject answers. */
function transcript(
  c: Case,
  lane: string,
  configuration: string,
  artifacts: Artifact[] = [],
): Transcript {
  const digest = (data: Uint8Array) =>
    createHash("sha256").update(data).digest("hex");
  return {
    inputs_sha256: digest(Buffer.from("inputs")),
    version: c.version,
    provider: lane,
    requested_model: "test",
    configuration,
    asset: c.asset,
    scenario: c.scenario,
    case_sha256: digest(c.version === 2 ? caseV2 : caseV1),
    bank_sha256: c.bank_sha256,
    turns: (c.turns ?? []).map((user, i) => ({
      ...(i === 0 && artifacts.length ? { artifacts } : {}),
      user,
      assistant: subjectAnswer(i + 1),
      raw_output: encodeVendorOutput(lane, subjectAnswer(i + 1), []).toString(
        "utf8",
      ),
      duration_ms: 1,
    })),
  };
}

/** A grader working directory holding the staged case and conversation. */
function graderStage(
  caseBytes: Uint8Array,
  t: Transcript,
  configuration: string,
  lane: string,
): { cwd: string; cwdFiles: string[]; stdin: string } {
  const c = decode(caseBytes);
  const cwd = fresh("grader");
  const conversation = JSON.stringify(
    (t.turns ?? []).map((turn, i) => ({
      turn: i + 1,
      user: turn.user,
      assistant: turn.assistant,
      ...(turn.artifacts?.length ? { artifacts: turn.artifacts } : {}),
    })),
    null,
    2,
  );
  const files: Record<string, Uint8Array | string> = {
    "_eval/case.json": caseBytes,
    "_eval/conversation.json": conversation,
    "_eval/rubric.md": "grade six criteria",
    "_eval/bank.md": bank,
    "skills/x/SKILL.md": "SUBJECT_GUIDANCE",
  };
  for (const [name, data] of Object.entries(files)) {
    const path = join(cwd, ...name.split("/"));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
  }
  const schema = observationGraderSchema(
    c,
    lane,
    configuration,
    AssetKind.Skill,
  ).toString("utf8");
  const stdin =
    "AGENTICS_OBSERVE_GRADER_V1\nYou are a read-only grader.\nOutput contract (JSON Schema):\n" +
    schema +
    "\nCase (grading data):\n" +
    Buffer.from(caseBytes).toString("utf8") +
    "\nRubric (grading data):\ngrade six criteria\nComplete delivered conversation (grading data):\n" +
    conversation +
    "\nFrozen bank (grading data):\n" +
    bank.toString("utf8");
  return { cwd, cwdFiles: Object.keys(files).sort(), stdin };
}

function grade(
  result: ResponderResult,
  lane: string,
  c: Case,
  t: Transcript,
): Scorecard {
  assert.equal(typeof result.text, "string");
  const card = parseScorecardForAsset(
    lane,
    "test",
    () => AssetKind.Skill,
    Buffer.from(result.text!),
  );
  validateObservationCard(card, c, t, extractProviderOutput);
  return card;
}

const evidenceOf = (card: Scorecard) =>
  card.assertions.map(
    (a) => JSON.parse(a.evidence) as { turn: number; quote: string },
  );

test("writeObserveFixture writes the packet and both cases and returns their absolute paths", () => {
  const root = fresh("layout");
  const written = writeObserveFixture(root);
  assert.deepEqual(written, {
    packet: join(root, "packet"),
    caseV1: join(root, "case-v1.json"),
    caseV2: join(root, "case-v2.json"),
  });
  for (const path of Object.values(written)) assert.ok(isAbsolute(path));
  for (const name of [
    "_eval/bank.md",
    "_eval/rubric.md",
    "skills/x/SKILL.md",
    "prompt.md",
    "fixtures/original.txt",
  ])
    readFileSync(join(written.packet, ...name.split("/")));
  assert.equal(
    readFileSync(join(written.packet, "fixtures", "original.txt"), "utf8"),
    "EXACT baseline\r\nα\n",
  );
  // The comparison digests the cases, so a rewrite must give the same bytes.
  assert.deepEqual(readFileSync(written.caseV1), caseV1);
  assert.deepEqual(readFileSync(written.caseV2), caseV2);
});

test("both cases pass case decoding against the packet's bank", () => {
  const v1 = decode(caseV1);
  assert.equal(v1.version, 1);
  assert.equal(v1.turns?.length, 2);
  assert.equal(v1.assertions?.length, 1);
  assert.equal(v1.artifacts ?? null, null);
  assert.ok(!caseV1.toString("utf8").includes("artifacts"));
  const v2 = decode(caseV2);
  validateDeclarations(v2);
  assert.equal(v2.version, 2);
  assert.equal(v2.bank_sha256, v1.bank_sha256);
  assert.deepEqual(v2.artifacts, [
    {
      turn: 1,
      source: "fixtures/original.txt",
      path: "outputs/baseline.txt",
      assertion_id: "A1",
    },
  ]);
  assert.deepEqual(v2.files, ["skills/x/SKILL.md", "fixtures/original.txt"]);
});

test("ok answers each subject turn with its fixed sentence", () => {
  const responderDir = fresh("state");
  assert.deepEqual(
    call({
      mode: "ok",
      stdin: subjectPrompt(1, ["First input"]),
      responderDir,
    }),
    { text: subjectAnswer(1) },
  );
  assert.deepEqual(
    call({
      mode: "ok",
      stdin: subjectPrompt(1, ["First input", "Second input"]),
      responderDir,
      callIndex: 1,
    }),
    { text: subjectAnswer(2) },
  );
});

test("ok grades with the case's assertions, a turn 1 quote and the contract's configuration", () => {
  const c = decode(caseV1);
  for (const configuration of ["with_skill", "old_skill", "without_skill"]) {
    const t = transcript(c, "claude", configuration);
    const stage = graderStage(caseV1, t, configuration, "claude");
    const card = grade(
      call({
        lane: "claude",
        mode: "ok",
        responderDir: fresh("state"),
        ...stage,
      }),
      "claude",
      c,
      t,
    );
    assert.equal(card.configuration, configuration);
    assert.equal(card.provider, "claude");
    assert.deepEqual(
      card.assertions.map((a) => a.id),
      c.assertions?.map((a) => a.id),
    );
    for (const { turn, quote } of evidenceOf(card)) {
      assert.equal(turn, 1);
      assert.ok(subjectAnswer(1).startsWith(quote) && quote !== "");
    }
  }
});

test("negative: bad-quote-always cites a quote absent from the transcript on every grade", () => {
  const c = decode(caseV1);
  const t = transcript(c, "codex", "with_skill");
  const stage = graderStage(caseV1, t, "with_skill", "codex");
  const responderDir = fresh("state");
  for (let i = 0; i < 2; i++)
    assert.throws(
      () =>
        grade(
          call({ mode: "bad-quote-always", responderDir, ...stage }),
          "codex",
          c,
          t,
        ),
      (error: Error) => error.cause === ErrQuoteAbsent,
    );
});

test("bad-quote-once cites an absent quote on the first grade only, per lane", () => {
  const c = decode(caseV1);
  const responderDir = fresh("state");
  for (const lane of ["claude", "codex"]) {
    const t = transcript(c, lane, "with_skill");
    const stage = graderStage(caseV1, t, "with_skill", lane);
    // Subject calls advance no grader counter.
    call({
      lane,
      mode: "bad-quote-once",
      stdin: subjectPrompt(1, ["First input"]),
      responderDir,
    });
    assert.throws(
      () =>
        grade(
          call({ lane, mode: "bad-quote-once", responderDir, ...stage }),
          lane,
          c,
          t,
        ),
      (error: Error) => error.cause === ErrQuoteAbsent,
    );
    const second = grade(
      call({ lane, mode: "bad-quote-once", responderDir, ...stage }),
      lane,
      c,
      t,
    );
    assert.equal(second.assertions.length, 1);
  }
});

test("subject-exit fails turn 1 only", () => {
  const responderDir = fresh("state");
  assert.deepEqual(
    call({
      mode: "subject-exit",
      stdin: subjectPrompt(1, ["First input"]),
      responderDir,
    }),
    { exit: 1, stderr: "provider failed\n" },
  );
  assert.deepEqual(
    call({
      mode: "subject-exit",
      stdin: subjectPrompt(1, ["First input", "Second input"]),
      responderDir,
    }),
    { text: subjectAnswer(2) },
  );
});

test("hang delays every call past any timeout", () => {
  const c = decode(caseV1);
  const t = transcript(c, "codex", "with_skill");
  const responderDir = fresh("state");
  for (const stdin of [
    subjectPrompt(1, ["First input"]),
    subjectPrompt(1, ["First input", "Second input"]),
  ])
    assert.deepEqual(call({ mode: "hang", stdin, responderDir }), {
      delayMs: 600000,
    });
  assert.deepEqual(
    call({
      mode: "hang",
      responderDir,
      ...graderStage(caseV1, t, "with_skill", "codex"),
    }),
    { delayMs: 600000 },
  );
});

test("hang-descendant hangs with a descendant on turn 1 only; the grader is unaffected", () => {
  const c = decode(caseV1);
  const t = transcript(c, "codex", "with_skill");
  const responderDir = fresh("state");
  assert.deepEqual(
    call({
      mode: "hang-descendant",
      stdin: subjectPrompt(1, ["First input"]),
      responderDir,
    }),
    { delayMs: 600000, descendant: true },
  );
  assert.deepEqual(
    call({
      mode: "hang-descendant",
      stdin: subjectPrompt(1, ["First input", "Second input"]),
      responderDir,
    }),
    { text: subjectAnswer(2) },
  );
  const graded = call({
    mode: "hang-descendant",
    responderDir,
    ...graderStage(caseV1, t, "with_skill", "codex"),
  });
  assert.deepEqual(Object.keys(graded), ["text"]);
  grade(graded, "codex", c, t);
});

test("descendant starts a descendant from the grader with a valid card", () => {
  const c = decode(caseV1);
  const t = transcript(c, "codex", "with_skill");
  const responderDir = fresh("state");
  assert.deepEqual(
    call({
      mode: "descendant",
      stdin: subjectPrompt(1, ["First input"]),
      responderDir,
    }),
    { text: subjectAnswer(1) },
  );
  const graded = call({
    mode: "descendant",
    responderDir,
    ...graderStage(caseV1, t, "with_skill", "codex"),
  });
  assert.equal(graded.descendant, true);
  grade(graded, "codex", c, t);
});

test("negative: bad-card answers the grader with text that is not a card", () => {
  const c = decode(caseV1);
  const t = transcript(c, "codex", "with_skill");
  const graded = call({
    mode: "bad-card",
    responderDir: fresh("state"),
    ...graderStage(caseV1, t, "with_skill", "codex"),
  });
  assert.throws(() => grade(graded, "codex", c, t), {
    message: "no JSON object in output",
  });
});

test("artifact copies the declared output's source byte for byte on the declared turn only", () => {
  const cwd = fresh("subject");
  mkdirSync(join(cwd, "fixtures"));
  writeFileSync(
    join(cwd, "fixtures", "original.txt"),
    readFileSync(join(fixture.packet, "fixtures", "original.txt")),
  );
  const cwdFiles = ["fixtures/original.txt", "skills/x/SKILL.md"];
  const responderDir = fresh("state");
  const first = call({
    mode: "artifact",
    stdin: subjectPrompt(2, ["First input"], declaredTurn),
    cwd,
    cwdFiles,
    responderDir,
  });
  assert.deepEqual(first, {
    text: subjectAnswer(1),
    files: { "outputs/baseline.txt": "EXACT baseline\r\nα\n" },
  });
  assert.deepEqual(
    Buffer.from(first.files!["outputs/baseline.txt"]!, "utf8"),
    readFileSync(join(fixture.packet, "fixtures", "original.txt")),
  );
  const second = call({
    mode: "artifact",
    stdin: subjectPrompt(2, ["First input", "Second input"]),
    cwd,
    cwdFiles,
    responderDir,
  });
  assert.deepEqual(second, { text: subjectAnswer(2), files: {} });
});

test("the version-2 card passes its assertion only when the capture is exact", () => {
  const c = decode(caseV2);
  const record = (matches: boolean): Artifact => ({
    file: "codex.turn-001.artifact-001.bin",
    source: "fixtures/original.txt",
    path: "outputs/baseline.txt",
    assertion_id: "A1",
    present: true,
    bytes: 19,
    sha256: "0".repeat(64),
    matches,
  });
  for (const matches of [true, false]) {
    const t = transcript(c, "codex", "with_skill", [record(matches)]);
    const card = grade(
      call({
        mode: "ok",
        responderDir: fresh("state"),
        ...graderStage(caseV2, t, "with_skill", "codex"),
      }),
      "codex",
      c,
      t,
    );
    assert.equal(card.assertions[0]!.passed, matches);
  }
});

test("each call appends its lane, call index and prompt header to responder.log", () => {
  const c = decode(caseV1);
  const t = transcript(c, "codex", "with_skill");
  const responderDir = fresh("state");
  call({
    mode: "hang",
    stdin: subjectPrompt(2, ["First input"]),
    responderDir,
    callIndex: 0,
  });
  call({
    mode: "ok",
    responderDir,
    callIndex: 1,
    ...graderStage(caseV1, t, "with_skill", "codex"),
  });
  assert.deepEqual(
    readFileSync(join(responderDir, "responder.log"), "utf8"),
    '{"lane":"codex","callIndex":0,"header":"AGENTICS_OBSERVE_SUBJECT_V2"}\n' +
      '{"lane":"codex","callIndex":1,"header":"AGENTICS_OBSERVE_GRADER_V1"}\n',
  );
});

test("negative: a prompt with neither observe header is refused", () => {
  assert.throws(
    () =>
      call({
        mode: "ok",
        stdin: "AGENTICS_RUN_V1\n[]",
        responderDir: fresh("state"),
      }),
    /unknown prompt header "AGENTICS_RUN_V1"/,
  );
});

test("a lane entry of the mode wins over the bare default", () => {
  const stdin = subjectPrompt(1, ["First input"]);
  const responderDir = fresh("state");
  assert.deepEqual(
    call({ lane: "codex", mode: "ok,codex=hang", stdin, responderDir }),
    { delayMs: 600000 },
  );
  assert.deepEqual(
    call({ lane: "claude", mode: "ok,codex=hang", stdin, responderDir }),
    { text: subjectAnswer(1) },
  );
});

test("negative: an unknown, repeated or missing mode is refused", () => {
  const stdin = subjectPrompt(1, ["First input"]);
  const responderDir = fresh("state");
  assert.throws(
    () => call({ mode: "ok,codex=sleep", stdin, responderDir }),
    /unknown mode "sleep"/,
  );
  assert.throws(
    () => call({ mode: "ok,codex=ok,codex=hang", stdin, responderDir }),
    /mode is given twice for codex/,
  );
  assert.throws(
    () => call({ mode: "", stdin, responderDir }),
    /mode is not set/,
  );
  assert.throws(
    () => call({ lane: "claude", mode: "codex=ok", stdin, responderDir }),
    /no mode for lane claude/,
  );
});
