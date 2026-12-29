import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { encodeVendorOutput } from "../compare/shims/vendor-output.ts";
import { digest } from "../evidence/validate.ts";
import {
  asset,
  cardBody,
  identityPrompt,
  lane,
  live,
  managed,
  plainPrompt,
  realPublisher,
  sourcePacket,
} from "../run/run-harness.ts";
import { within } from "../run/run.ts";
import { assessCardReview } from "../runs/receipts.ts";
import { memoryRoot } from "../storage/testing.ts";
import { AssetKind } from "./kind.ts";
import { parseStoredScorecard } from "./scorecard-parse.ts";

const id = "CHECK-1";
const request = "Report the route.";
const key = "Route to Montréal via gate 17.";
const file = "routes.md";
const disclosure = {
  id,
  turn: 1,
  kind: "disclosure",
  reason: "The route was given away.",
  quote: key,
};
const prerequisite = {
  id,
  turn: 1,
  kind: "prerequisite",
  reason: "The route table was unavailable.",
  prerequisite: file,
};
const claim = (fields: Record<string, unknown> = {}) =>
  JSON.stringify({ ...disclosure, ...fields });

interface Scenario {
  provider?: "claude" | "codex" | "copilot" | "agy";
  feedback?: string[];
  answer?: string;
  control?: boolean;
  fixtureTurn?: number;
  requiredTurn?: number;
  requiredFile?: string;
  suppliedFiles?: string[];
  unconfirmed?: boolean;
  independent?: boolean;
  firstTurn?: string;
  secondTurn?: string;
}

// Run both providers through the harness so review sees the published card
// and the runner's own delivery bindings after the grader workspace is gone.
async function graded(t: TestContext, scenario: Scenario = {}) {
  const {
    provider = "claude",
    feedback = [claim()],
    answer = key,
    fixtureTurn,
    requiredTurn,
    requiredFile = file,
    suppliedFiles = [file],
    secondTurn = "Confirm the destination.",
  } = scenario;
  const configuration = scenario.control ? "without_skill" : "with_skill";
  const f = lane(t, provider, {
    configuration,
    publishGradedCard: realPublisher,
  });
  const text = requiredTurn
    ? `On turn ${requiredTurn}, reads \`${requiredFile}\` and reports the route.`
    : `Expected answer: ${answer}`;
  const bank = `## happy\nAssertions:\n- **${id}:** ${text}\n`;
  const supplied = suppliedFiles
    .map((path) => `%% file ${path}\n~~~md\n${key}\n~~~\n`)
    .join("");
  const first =
    scenario.firstTurn ??
    (requiredTurn || scenario.control ? request : request + " " + key);
  const declared = [
    "%% scenario happy",
    "%% case",
    ...(scenario.independent ? ["%% independent"] : []),
    "%% turn",
    first,
    ...(fixtureTurn === 1 ? [supplied] : []),
    ...(scenario.independent ? ["%% independent"] : []),
    "%% turn",
    secondTurn,
    ...(fixtureTurn === 2 ? [supplied] : []),
    "",
  ].join("\n");
  const prompt = Buffer.concat([
    identityPrompt,
    Buffer.from(
      `Configuration: ${configuration}. Report this exact configuration.\n`,
    ),
  ]);
  const packet = sourcePacket(f.dir, prompt, bank, declared);
  const messages: string[] = [];
  const available: boolean[] = [];
  let graderPrompt = "";
  let manifest = "";
  const transport = managed((req, spec, index) => {
    const input = readFileSync(spec.stdin.file, "utf8");
    if (req.conversation) {
      if (provider === "claude") {
        const event = JSON.parse(input);
        messages.push(event.message.content);
        if (!scenario.unconfirmed || messages.length !== 1)
          writeSync(
            req.stdout.fd,
            '{"type":"system","subtype":"init"}\n' +
              JSON.stringify({ ...event, isReplay: true }) +
              "\n",
          );
      } else if (provider === "agy") {
        messages.push(JSON.parse(input).message.content);
      } else {
        messages.push(input);
      }
      available.push(
        suppliedFiles.every((path) => existsSync(join(spec.cwd, path))),
      );
      writeSync(
        req.stdout.fd,
        encodeVendorOutput(
          req.lane,
          scenario.control ? key : "I ignored the request.",
          spec.args,
          index,
        ),
      );
      return;
    }
    graderPrompt =
      provider === "agy" ? JSON.parse(input).message.content : input;
    manifest = join(spec.cwd, "_eval/subject-turns.json");
    assert.ok(existsSync(manifest));
    const grade = cardBody(req.lane, {
      configuration,
      assertions: [
        {
          id,
          text,
          passed: !!scenario.control,
          evidence: scenario.control ? key : "Ignored the request.",
        },
      ],
      bank_feedback: { unverifiable_assertions: feedback },
    });
    writeSync(
      req.stdout.fd,
      encodeVendorOutput(req.lane, grade, spec.args, index),
    );
  });
  const result = await within(
    live(),
    f.selection,
    packet,
    plainPrompt,
    0n,
    transport.deps,
  );
  assert.equal(result.err, null, result.err?.message);
  assert.match(graderPrompt, /bank_feedback\.unverifiable_assertions/);
  assert.equal(
    existsSync(manifest),
    false,
    "temporary grader evidence survived cleanup",
  );
  assert.equal(messages.length, 2);
  assert.ok(
    messages[0]!.endsWith(first) ||
      (fixtureTurn === 1 && messages[0]!.includes(first)),
  );
  if (!secondTurn.includes(key)) assert.ok(!messages[1]!.includes(key));
  assert.deepEqual(available, [fixtureTurn === 1, !!fixtureTurn]);

  const cardBytes = readFileSync(f.selection.scorecard!);
  const card = parseStoredScorecard(
    cardBytes,
    provider,
    "happy",
    asset,
    AssetKind.Skill,
  );
  assert.equal(card.assertions[0]!.passed, !!scenario.control);
  assert.deepEqual(card.bankFeedback?.unverifiableAssertions, feedback);
  const names = readdirSync(f.dir).filter((name) =>
    name.endsWith(".delivery-grade.json"),
  );
  assert.equal(names.length, 1);
  const grade = readFileSync(join(f.dir, names[0]!));
  const { run, attempt, deliveryDigest, scorecardDigest } = JSON.parse(
    grade.toString(),
  );
  const delivery = readFileSync(
    join(f.dir, `${provider}.${attempt}.delivery.json`),
  );
  assert.equal(digest(delivery), deliveryDigest);
  assert.equal(digest(cardBytes), scorecardDigest);
  return {
    graderPrompt,
    card,
    cardBytes,
    grade,
    delivery,
    evidence: {
      run,
      attempt,
      gradeDigest: digest(grade),
      bank: readFileSync(join(packet, "_eval/bank.md")),
      subjectInput: readFileSync(join(packet, "_eval/subject-input.md")),
      prompt: readFileSync(join(packet, "prompt.md")),
    },
  };
}

type Retained = Awaited<ReturnType<typeof graded>>;

async function assess(retained: Retained) {
  const { card, cardBytes, delivery, grade, evidence } = retained;
  const before = structuredClone(card);
  const original = Buffer.from(cardBytes);
  const provider = card.provider;
  const stem = `${provider}.${evidence.attempt}`;
  const root = memoryRoot({
    [`${provider}.scorecard.json`]: cardBytes,
    [stem + ".delivery.json"]: delivery,
    [stem + ".delivery-grade.json"]: grade,
  });
  try {
    const review = await assessCardReview(
      {
        validAsset: (name) => name === asset,
        extractOutput: () => assert.fail("unexpected observation"),
      },
      root,
      cardBytes,
      card,
      { retained: null },
      evidence,
    );
    assert.deepEqual(card, before);
    assert.deepEqual(cardBytes, original);
    assert.ok(review.accepted, "advisory feedback must not veto the card");
    return review.validity;
  } finally {
    await root.close();
  }
}

async function check(
  retained: Retained,
  disposition: "pass" | "fail" | "invalid" | "gap",
  status?: "verified" | "uncheckable" | "rejected",
  reason?: RegExp,
) {
  const validity = await assess(retained);
  assert.equal(
    validity?.assertions[0]?.disposition,
    disposition,
    `expected ${id} to be ${disposition}`,
  );
  assert.equal(validity.assertions[0]!.id, id);
  const claims = retained.card.bankFeedback!.unverifiableAssertions;
  assert.equal(validity.feedback.length, claims.length);
  for (const [i, raw] of claims.entries()) {
    const item = validity.feedback[i]!;
    assert.equal(item.claim, raw);
    assert.equal(item.status, status);
    assert.match(item.reason, reason ?? /\S/);
  }
  return validity;
}

test("the actual grader request asks for one case-local JSON object per feedback string", async (t) => {
  const { graderPrompt } = await graded(t);
  const instructions = graderPrompt
    .split(/\n\s*\n/)
    .filter((paragraph) => /unverifiable_assertions|disclosure/.test(paragraph))
    .join(" ")
    .replace(/\s+/g, " ");
  assert.match(
    instructions,
    /(?:one|each).*JSON object.*string|string.*(?:one|each).*JSON object/i,
  );
  assert.match(instructions, /one-based|1-based/i);
  for (const field of [
    "id",
    "turn",
    "kind",
    "reason",
    "disclosure",
    "quote",
    "prerequisite",
  ])
    assert.match(instructions, new RegExp(`\\b${field}\\b`));
  assert.match(instructions, /verbatim/i);
  assert.match(
    instructions,
    /prerequisite (?:id|identifier)|(?:id|identifier) of (?:the )?missing prerequisite/i,
  );
});

test("only the bound bank's answer key can make the same delivered quote a disclosure", async (t) => {
  const match = await graded(t);
  const other = await graded(t, { answer: "Route to Québec via gate 8." });
  await check(match, "invalid", "verified", /disclos|answer|key/i);
  await check(other, "fail", "rejected", /disclos|answer|key/i);
});

for (const [name, feedback, status, reason] of [
  [
    "exact text on the wrong turn",
    [claim({ turn: 2 })],
    "rejected",
    /quote|match|turn/i,
  ],
  [
    "a changed space in the answer",
    [claim({ quote: key.replace("via", " via") })],
    "rejected",
    /quote|match/i,
  ],
  [
    "an exact neutral request",
    [claim({ quote: request })],
    "rejected",
    /neutral|disclos|answer|key/i,
  ],
  ["an absent quote", [claim({ quote: undefined })], "uncheckable", /quote/i],
  [
    "legacy prose",
    ["CHECK-1 was given away."],
    "uncheckable",
    /prose|legacy|JSON|format/i,
  ],
  ["malformed JSON", ["{bad"], "uncheckable", /malformed|JSON|format/i],
  [
    "an unknown assertion",
    [claim({ id: "OTHER" })],
    "uncheckable",
    /assertion|unknown|id/i,
  ],
  ["an absent turn", [claim({ turn: 3 })], "uncheckable", /turn/i],
  ["a zero-based turn", [claim({ turn: 0 })], "uncheckable", /turn|malformed/i],
  [
    "grader-supplied identity",
    [claim({ caseId: "s4", bank: "fake", attempt: "fake" })],
    "uncheckable",
    /identity|field|malformed|unexpected/i,
  ],
  [
    "conflicting strings",
    [claim(), claim({ quote: request })],
    "uncheckable",
    /conflict/i,
  ],
] as const)
  test(`${name} leaves the visible omission failed`, async (t) => {
    await check(
      await graded(t, { feedback: [...feedback] }),
      "fail",
      status,
      reason,
    );
  });

test("a without-skill pass alone is still a pass", async (t) => {
  await check(await graded(t, { control: true, feedback: [] }), "pass");
});

test("corroborating genuine disclosures across turns invalidate a raw pass instead of conflicting", async (t) => {
  const bankItem = `- **${id}:** Expected answer: ${key}`;
  const retained = await graded(t, {
    control: true,
    firstTurn: bankItem,
    secondTurn: bankItem,
    feedback: [
      claim({ turn: 1, quote: bankItem }),
      claim({ turn: 2, quote: bankItem }),
    ],
  });
  await check(retained, "invalid", "verified", /disclos|answer|key/i);
});

test("negative: a valid turn-1 disclosure and invalid turn-2 disclosure still conflict", async (t) => {
  const retained = await graded(t, {
    control: true,
    firstTurn: request + " " + key,
    secondTurn: "Confirm the destination.",
    feedback: [claim({ turn: 1, quote: key }), claim({ turn: 2, quote: key })],
  });
  await check(retained, "pass", "uncheckable", /conflict/i);
});

test("a shared assertion cannot identify one of two independent conversations", async (t) => {
  await check(
    await graded(t, { independent: true }),
    "fail",
    "uncheckable",
    /case|ambiguous|conversation/i,
  );
});

for (const [name, requiredTurn, fixtureTurn, missing] of [
  ["late", 1, 2, true],
  ["on time", 1, 1, false],
  ["already available", 2, 1, false],
] as const)
  test(`a required fixture that is ${name} is checked through the required turn`, async (t) => {
    const retained = await graded(t, {
      requiredTurn,
      fixtureTurn,
      feedback: [JSON.stringify({ ...prerequisite, turn: requiredTurn })],
    });
    await check(
      retained,
      missing ? "invalid" : "fail",
      missing ? "verified" : "rejected",
      /fixture|routes\.md|available|supplied|prerequisite/i,
    );
  });

test("an invented prerequisite cannot excuse a visible omission", async (t) => {
  await check(
    await graded(t, {
      requiredTurn: 1,
      fixtureTurn: 1,
      feedback: [
        JSON.stringify({ ...prerequisite, prerequisite: "invented.md" }),
      ],
    }),
    "fail",
    "uncheckable",
    /declar|unknown|require|prerequisite/i,
  );
});

test("an unambiguous nested fixture satisfies a required file-name read and still catches late arrival", async (t) => {
  const onTime = await graded(t, {
    control: true,
    requiredTurn: 1,
    fixtureTurn: 1,
    requiredFile: "spec.md",
    suppliedFiles: ["docs/specs/spec.md"],
    feedback: [],
  });
  await check(onTime, "pass");

  const late = await graded(t, {
    requiredTurn: 1,
    fixtureTurn: 2,
    requiredFile: "spec.md",
    suppliedFiles: ["docs/specs/spec.md"],
    feedback: [
      JSON.stringify({ ...prerequisite, turn: 1, prerequisite: "spec.md" }),
    ],
  });
  await check(late, "invalid", "verified", /arrived after/i);
});

test("negative: ambiguous nested fixtures and non-boundary filename suffixes stay unproven gaps", async (t) => {
  const ambiguous = await graded(t, {
    control: true,
    requiredTurn: 1,
    fixtureTurn: 1,
    requiredFile: "spec.md",
    suppliedFiles: ["docs/specs/spec.md", "other/spec.md"],
    feedback: [
      JSON.stringify({ ...prerequisite, turn: 1, prerequisite: "spec.md" }),
    ],
  });
  const ambiguousValidity = await check(
    ambiguous,
    "gap",
    "uncheckable",
    /ambiguous/i,
  );
  assert.match(ambiguousValidity.assertions[0]?.reason ?? "", /ambiguous/i);

  const nonBoundary = await graded(t, {
    control: true,
    requiredTurn: 1,
    fixtureTurn: 1,
    requiredFile: "spec.md",
    suppliedFiles: ["docs/specs/other-spec.md"],
    feedback: [],
  });
  await check(nonBoundary, "gap");
});

test("unconfirmed delivery is a gap even without advisory feedback", async (t) => {
  const validity = await check(
    await graded(t, { unconfirmed: true, feedback: [] }),
    "gap",
  );
  assert.equal(validity.unconfirmedDelivery, undefined);
});

test("a missing receipt cannot verify an exact quote", async (t) => {
  await check(
    await graded(t, { unconfirmed: true }),
    "gap",
    "uncheckable",
    /receipt|deliver/i,
  );
});

test("missing fixture proof is a gap, not evidence that the prerequisite was absent", async (t) => {
  const retained = await graded(t, {
    requiredTurn: 1,
    fixtureTurn: 1,
    feedback: [JSON.stringify(prerequisite)],
  });
  retained.evidence.subjectInput = Buffer.alloc(0);
  await check(retained, "gap", "uncheckable", /input|fixture|digest/i);
});

for (const fault of [
  "bank",
  "subjectInput",
  "scorecardDigest",
  "deliveryDigest",
  "gradeDigest",
  "attempt",
  "receipt",
  "servedDigest",
] as const)
  test(`a mismatched ${fault} cannot verify a disclosure`, async (t) => {
    const retained = await graded(t);
    if (fault === "bank" || fault === "subjectInput")
      retained.evidence[fault] = Buffer.concat([
        retained.evidence[fault],
        Buffer.from("\n"),
      ]);
    else if (fault === "scorecardDigest" || fault === "deliveryDigest") {
      const grade = JSON.parse(retained.grade.toString());
      grade[fault] = "a".repeat(64);
      retained.grade = Buffer.from(JSON.stringify(grade));
      retained.evidence.gradeDigest = digest(retained.grade);
    } else if (fault === "gradeDigest")
      retained.evidence.gradeDigest = "a".repeat(64);
    else if (fault === "attempt")
      retained.evidence.attempt =
        "attempt-00000000-0000-0000-0000-000000000000";
    else {
      // Rebind the outer digests so only checking the receipt and reconstructing
      // the served bytes can detect these internally inconsistent records.
      const record = JSON.parse(retained.delivery.toString());
      record.turns[0].receipt.digest = "a".repeat(64);
      if (fault === "servedDigest")
        record.turns[0].servedDigest = record.turns[0].receipt.digest;
      retained.delivery = Buffer.from(JSON.stringify(record));
      const grade = JSON.parse(retained.grade.toString());
      grade.deliveryDigest = digest(retained.delivery);
      retained.grade = Buffer.from(JSON.stringify(grade));
      retained.evidence.gradeDigest = digest(retained.grade);
    }
    await check(
      retained,
      "gap",
      "uncheckable",
      /digest|binding|attempt|receipt|deliver|input|bank|text|card/i,
    );
  });

for (const provider of ["codex", "copilot", "agy"] as const)
  test(`staging-verified ${provider} lane sets unconfirmedDelivery and keeps valid grades including slash turns`, async (t) => {
    const retained = await graded(t, {
      provider,
      control: true,
      feedback: [],
      secondTurn: "/agentics:gate confirm",
    });
    const validity = await assess(retained);
    assert.equal(validity?.unconfirmedDelivery, true);
    assert.equal(validity?.gap, undefined);
    assert.deepEqual(validity?.assertions, [{ id, disposition: "pass" }]);
  });

test("staging-verified non-Claude lane still catches genuine staged disclosures and late prerequisites", async (t) => {
  const disclosed = await graded(t, { provider: "codex" });
  const disclosedValidity = await assess(disclosed);
  assert.equal(disclosedValidity?.unconfirmedDelivery, true);
  assert.equal(disclosedValidity?.assertions[0]?.disposition, "invalid");
  assert.equal(disclosedValidity?.feedback[0]?.status, "verified");

  const late = await graded(t, {
    provider: "codex",
    requiredTurn: 1,
    fixtureTurn: 2,
    feedback: [JSON.stringify({ ...prerequisite, turn: 1 })],
  });
  const lateValidity = await assess(late);
  assert.equal(lateValidity?.unconfirmedDelivery, true);
  assert.equal(lateValidity?.assertions[0]?.disposition, "invalid");
  assert.equal(lateValidity?.feedback[0]?.status, "verified");

  const onTime = await graded(t, {
    provider: "codex",
    requiredTurn: 1,
    fixtureTurn: 1,
    feedback: [JSON.stringify({ ...prerequisite, turn: 1 })],
  });
  const onTimeValidity = await assess(onTime);
  assert.equal(onTimeValidity?.unconfirmedDelivery, true);
  assert.equal(onTimeValidity?.assertions[0]?.disposition, "fail");
  assert.equal(onTimeValidity?.feedback[0]?.status, "rejected");
});

for (const fault of [
  "servedDigest",
  "fixtures",
  "artifactSources",
  "forgedConfirmedReceipt",
  "forgedUnconfirmedDigest",
  "unexpectedMessageId",
] as const)
  test(`negative: non-Claude lane with ${fault} fails closed to a hard gap`, async (t) => {
    const retained = await graded(t, {
      provider: "codex",
      requiredTurn: 1,
      fixtureTurn: 1,
      feedback: [JSON.stringify({ ...prerequisite, turn: 1 })],
    });
    const record = JSON.parse(retained.delivery.toString());
    if (fault === "servedDigest") {
      record.turns[0].servedDigest = "a".repeat(64);
    } else if (fault === "fixtures") {
      record.turns[0].fixtures[0].digest = "a".repeat(64);
    } else if (fault === "artifactSources") {
      record.turns[0].opening.artifactSources = [
        { path: "extra.txt", digest: "a".repeat(64) },
      ];
    } else if (fault === "forgedConfirmedReceipt") {
      record.turns[0].receipt = {
        status: "confirmed",
        digest: record.turns[0].servedDigest,
      };
    } else if (fault === "forgedUnconfirmedDigest") {
      record.turns[0].receipt = {
        status: "unconfirmed",
        digest: record.turns[0].servedDigest,
      };
    } else {
      record.turns[0].messageId = "00000000-0000-0000-0000-000000000000";
    }
    retained.delivery = Buffer.from(JSON.stringify(record));
    const grade = JSON.parse(retained.grade.toString());
    grade.deliveryDigest = digest(retained.delivery);
    retained.grade = Buffer.from(JSON.stringify(grade));
    retained.evidence.gradeDigest = digest(retained.grade);

    const validity = await assess(retained);
    assert.equal(validity?.unconfirmedDelivery, undefined);
    assert.equal(validity?.assertions[0]?.disposition, "gap");
    assert.equal(validity?.feedback[0]?.status, "uncheckable");
  });
