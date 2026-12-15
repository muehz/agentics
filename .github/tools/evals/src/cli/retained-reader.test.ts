import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { actions } from "../evidence/actions.ts";
import { redactSecrets } from "../provider/redaction.ts";
import { AssetKind } from "../results/kind.ts";
import { criteriaForAsset } from "../results/scorecard.ts";
import {
  loadAggregateRun,
  loadAggregateRunForReport,
  type RunLoaderEnvironment,
} from "../runs/configuration-reader.ts";
import {
  committedRuns,
  committedTree,
  served,
  type CommittedTree,
} from "../runs/testing.ts";
import {
  inspectRetainedPacket,
  validateRetainedPacket,
} from "../runs/retained-packet.ts";
import {
  redactRendered,
  retainedRunReader,
  rubricForAsset,
} from "./retained-reader.ts";

const testdata = committedRuns;

const identity = (asset: string) => retainedRunReader.assetIdentity(asset);

test("an asset under skills/<name>/SKILL.md resolves to kind skill and its name", () => {
  assert.deepEqual(identity("skills/x/SKILL.md"), { kind: "skill", name: "x" });
  assert.deepEqual(identity("skills/a-b_c9/SKILL.md"), {
    kind: "skill",
    name: "a-b_c9",
  });
});

for (const asset of [
  "skills/x/y/SKILL.md",
  "skills/../SKILL.md",
  "skills/x/OTHER.md",
  "skills//SKILL.md",
  "other/x/SKILL.md",
]) {
  test(`negative: asset ${JSON.stringify(asset)} is refused as an unsupported target`, () => {
    assert.throws(() => identity(asset), {
      message: `unsupported target asset ${JSON.stringify(asset)}`,
    });
  });
}

test("a safe skill name passes validateName", () => {
  for (const name of ["x", "9", "a-b", "a_b", "A1-_"])
    assert.doesNotThrow(() => retainedRunReader.validateName(name), name);
});

for (const name of ["a b", "", "-x", "_x", "a/b", "a.b", "x\n"]) {
  test(`negative: skill name ${JSON.stringify(name)} is refused with the unsafe identifier message`, () => {
    assert.throws(() => retainedRunReader.validateName(name), {
      message: `unsafe skill identifier ${JSON.stringify(name)}: use one directory name with letters, digits, '-' or '_'`,
    });
  });
}

test("validAsset accepts a path ending in /SKILL.md and leaves identity to the other hook", () => {
  assert.equal(retainedRunReader.validAsset("skills/x/SKILL.md"), true);
  assert.equal(retainedRunReader.validAsset("anything/SKILL.md"), true);
});

for (const asset of [
  "SKILL.md",
  "skills/x/skill.md",
  "skills/x/OTHER.md",
  "",
]) {
  test(`negative: validAsset refuses ${JSON.stringify(asset)}`, () => {
    assert.equal(retainedRunReader.validAsset(asset), false);
  });
}

test("every asset selects the skill rubric", () => {
  assert.equal(retainedRunReader.kindForAsset("skills/x/SKILL.md"), 0);
  assert.equal(retainedRunReader.kindForAsset("anything"), AssetKind.Skill);
});

test("rubricForAsset names the six skill criteria for a supported target", () => {
  assert.deepEqual(rubricForAsset("skills/x/SKILL.md"), [
    ...criteriaForAsset(AssetKind.Skill),
  ]);
  assert.equal(rubricForAsset("skills/x/SKILL.md")!.length, 6);
});

for (const asset of [
  "skills/x/y/SKILL.md",
  "skills/a b/SKILL.md",
  "x/SKILL.md",
]) {
  test(`negative: rubricForAsset gives no rubric for ${JSON.stringify(asset)}`, () => {
    assert.equal(rubricForAsset(asset), null);
  });
}

test("the packet hooks are the retained packet functions", () => {
  assert.equal(retainedRunReader.inspectPacket, inspectRetainedPacket);
  assert.equal(retainedRunReader.validatePacket, validateRetainedPacket);
});

test("the output hook extracts a provider answer and refuses an unknown provider", () => {
  const stream = Buffer.from(
    [
      '{"type":"item.completed","item":{"type":"agent_message","text":"done"}}',
      '{"type":"turn.completed"}',
      "",
    ].join("\n"),
  );
  const { final, warnings } = retainedRunReader.extractOutput("codex", stream);
  assert.equal(Buffer.from(final).toString(), "done");
  assert.deepEqual(warnings, []);
  assert.throws(() => retainedRunReader.extractOutput("unknown", stream), {
    message: "unsupported provider",
  });
});

// oracle: TestRedactedCodexStreamStillExtracts
test("a redacted codex stream still yields its final answer and command actions", () => {
  const key = "sk-test-0123456789";
  const raw = Buffer.from(
    `{"type":"item.completed","item":{"id":"c1","type":"command_execution","command":"env","status":"completed","exit_code":0,"aggregated_output":"OPENAI_API_KEY=${key}"}}\n` +
      `{"type":"item.completed","item":{"type":"agent_message","text":"key is ${key}"}}\n` +
      `{"type":"turn.completed"}\n`,
  );
  const { data, redactions } = redactSecrets(raw, [
    { name: "OPENAI_API_KEY", value: key },
  ]);
  assert.deepEqual(redactions, [{ name: "OPENAI_API_KEY", count: 2 }]);
  const { final } = retainedRunReader.extractOutput("codex", data);
  assert.equal(
    Buffer.from(final).toString(),
    "key is [REDACTED:OPENAI_API_KEY]",
  );
  const turn = {
    user: "",
    assistant: "",
    raw_output: data.toString("utf8"),
    duration_ms: 0,
  };
  const found = actions(
    {
      inputs_sha256: "",
      version: 1,
      provider: "codex",
      requested_model: "",
      configuration: "",
      asset: "",
      scenario: "",
      case_sha256: "",
      bank_sha256: "",
      turns: [turn],
    },
    1,
  );
  assert.equal(found.length, 1);
  assert.equal(
    found[0]!.output_sha256,
    createHash("sha256")
      .update("OPENAI_API_KEY=[REDACTED:OPENAI_API_KEY]")
      .digest("hex"),
  );
});

const keyName = "ANTHROPIC_API_KEY";
const first = "f".repeat(12);
const second = "s".repeat(12);

/** Runs `fn` with the credential set to `value` (unset when undefined), then restores it. */
async function withKey<T>(
  value: string | undefined,
  fn: () => T | Promise<T>,
): Promise<T> {
  const prior = process.env[keyName];
  const set = (v: string | undefined) => {
    if (v === undefined) delete process.env[keyName];
    else process.env[keyName] = v;
  };
  set(value);
  try {
    return await fn();
  } finally {
    set(prior);
  }
}

const redact = (text: string) =>
  redactRendered(Buffer.from(text)).toString("utf8");

test("the redactor masks an 8-character ANTHROPIC_API_KEY and leaves a 7-character one", async () => {
  const long = "k".repeat(8);
  const short = "k".repeat(7);
  await withKey(long, () =>
    assert.equal(
      redact(`key=${long} end`),
      "key=[REDACTED:ANTHROPIC_API_KEY] end",
    ),
  );
  await withKey(short, () =>
    assert.equal(redact(`key=${short} end`), `key=${short} end`),
  );
});

test("negative: the redactor reads the environment when called, not at import", async () => {
  // A redactor that captured its secrets at import time would see neither
  // value, because both are set only after this module loaded.
  const body = `a ${first} b ${second}`;
  await withKey(first, () =>
    assert.equal(redact(body), `a [REDACTED:${keyName}] b ${second}`),
  );
  await withKey(second, () =>
    assert.equal(redact(body), `a ${first} b [REDACTED:${keyName}]`),
  );
  await withKey(undefined, () => assert.equal(redact(body), body));
});

// ---- committed runs ----

const load = (
  tree: CommittedTree,
  environment: RunLoaderEnvironment = served(tree),
) =>
  loadAggregateRun(
    retainedRunReader,
    "committed",
    null,
    null,
    false,
    false,
    environment,
  );

for (const [fixture, control, withCards] of [
  ["pinned-manifest", "without_skill", true],
  // This run commits packets only, so its cards are absent rather than invalid.
  ["paired-old-skill", "old_skill", false],
] as const) {
  test(`${fixture} loads through the wired reader without diagnostics`, async () => {
    const loaded = await load(committedTree(fixture));
    assert.equal(loaded.error, null);
    assert.deepEqual(loaded.errors, []);
    assert.ok(loaded.run.Current.Lanes.length > 0);
    for (const lane of loaded.run.Current.Lanes) {
      assert.equal(lane.Diagnostics, null, lane.Provider);
      assert.equal(lane.N, withCards ? loaded.run.Scenarios!.length : 0);
      assert.deepEqual(
        lane.Missing,
        withCards ? null : loaded.run.Scenarios,
        lane.Provider,
      );
    }
    assert.deepEqual(Object.keys(loaded.run.Controls), [control]);
  });
}

test("negative: a tampered captured prompt is refused by the wired packet validator", async () => {
  const tree = committedTree("pinned-manifest");
  tree["packets/happy/prompt.md"] = Buffer.from("tampered\n");
  const loaded = await load(tree);
  assert.equal(
    loaded.error?.message,
    "configuration manifest: packet prompt mismatch",
  );
});

for (const missing of ["_eval/bank.md", "skills/x/SKILL.md"]) {
  // oracle: TestRetainedReportMissingInputDoesNotHideMalformedContext (one missing input per row)
  test(`negative: a report load missing ${missing} still refuses a malformed context`, async () => {
    const tree = committedTree("pinned-manifest");
    assert.ok(tree[`packets/happy/${missing}`], missing);
    delete tree[`packets/happy/${missing}`];
    tree["packets/happy/_eval/context.json"] = Buffer.from('{"Roster":');
    const loaded = await loadAggregateRunForReport(
      retainedRunReader,
      "committed",
      null,
      null,
      false,
      false,
      served(tree),
    );
    assert.equal(
      loaded.error?.message,
      "configuration manifest: unexpected end of JSON input",
    );
    assert.equal(loaded.run.Manifest, null);
    assert.equal(loaded.run.CardLoadingStarted, false);
  });
}

// Opening a real root costs minutes on Windows, where every root operation
// launches a PowerShell helper, so the host read is opt-in there. The in-memory
// loads above prove the same committed run on every platform.
const rootReadsFast =
  process.platform !== "win32" || Boolean(process.env.AGENTICS_EVALS_SLOW);

test(
  "pinned-manifest loads from the host root with every lane complete",
  {
    skip:
      !rootReadsFast &&
      "host-root reads take minutes on Windows (AGENTICS_EVALS_SLOW=1)",
  },
  async () => {
    const loaded = await loadAggregateRun(
      retainedRunReader,
      join(testdata, "pinned-manifest"),
      null,
      null,
      false,
      false,
    );
    assert.equal(loaded.error, null);
    assert.deepEqual(loaded.errors, []);
    assert.ok(loaded.run.Current.Lanes.length > 0);
    for (const lane of loaded.run.Current.Lanes) {
      assert.equal(lane.N, loaded.run.Scenarios!.length, lane.Provider);
      assert.equal(lane.Missing, null, lane.Provider);
      assert.equal(lane.Diagnostics, null, lane.Provider);
    }
  },
);
