import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { describe } from "node:test";
import { rewrite, singleEntryDifference, type Values } from "./rewrite.ts";
import {
  parseRecord,
  recordPath,
  type Entry,
  type EvalRecord,
} from "./evalrecord.ts";

interface Vector {
  name: string;
  input: string;
  skill: string;
  values: Values;
  output?: string;
  error?: string;
}

function vectors(): Vector[] {
  return JSON.parse(
    readFileSync(new URL("./vectors/rewrite.json", import.meta.url), "utf8"),
  ) as Vector[];
}

function vector(name: string): Vector {
  const found = vectors().find((item) => item.name === name);
  assert.ok(found, `missing vector ${name}`);
  return found;
}

function assertBytes(actual: Buffer, expected: Buffer, label: string): void {
  for (
    let offset = 0;
    offset < Math.max(actual.length, expected.length);
    offset++
  ) {
    assert.equal(
      actual[offset],
      expected[offset],
      `${label}: byte offset ${offset}`,
    );
  }
}

test("matches every authoritative Go rewrite vector", async (t) => {
  const cases = vectors();
  assert.ok(cases.length >= 20);
  for (const item of cases) {
    await t.test(item.name, () => {
      const run = () =>
        rewrite(Buffer.from(item.input, "base64"), item.skill, item.values);
      if (item.error)
        assert.throws(
          run,
          { message: item.error.replaceAll("evals/skills.yaml", recordPath) },
          item.name,
        );
      else assertBytes(run(), Buffer.from(item.output!, "base64"), item.name);
    });
  }
});

test("negative: crlf-preserved", () => {
  const item = vector("crlf");
  const result = rewrite(
    Buffer.from(item.input, "base64"),
    item.skill,
    item.values,
  );
  assertBytes(result, Buffer.from(item.output!, "base64"), "crlf");
  assert.ok(!/(?<!\r)\n/.test(result.toString()));
});

test("negative: comments-survive", () => {
  const item = vector("comments");
  const input = Buffer.from(item.input, "base64");
  const result = rewrite(input, item.skill, item.values);
  const comments = (bytes: Buffer) =>
    bytes
      .toString()
      .match(/[^\n]*(?:\n|$)/g)!
      .filter((line) => line.length > 0 && /^\s*(?:#|$)/.test(line));
  assert.deepEqual(comments(result), comments(input), "comment line lost");
  assertBytes(result, Buffer.from(item.output!, "base64"), "comments");
});

test("flow-mapping-refused", () => {
  const item = vector("flow-mapping");
  assert.match(
    item.error!,
    /rewrite produced an invalid record: .*mapping key.*already defined/,
  );
  assert.throws(
    () => rewrite(Buffer.from(item.input, "base64"), item.skill, item.values),
    { message: item.error!.replaceAll("evals/skills.yaml", recordPath) },
  );
});

test("alphabetical", () => {
  for (const name of ["insert-first", "insert-middle", "insert-last"]) {
    const item = vector(name);
    const result = rewrite(
      Buffer.from(item.input, "base64"),
      item.skill,
      item.values,
    );
    assertBytes(result, Buffer.from(item.output!, "base64"), name);
    assert.deepEqual(Object.keys(parseRecord(result).skills), [
      "alpha",
      "beta",
      "gamma",
    ]);
  }
  const item = vector("invalid-name-uppercase");
  assert.throws(
    () => rewrite(Buffer.from(item.input, "base64"), item.skill, item.values),
    { message: item.error!.replaceAll("evals/skills.yaml", recordPath) },
  );
});

test("unchanged-neighbors", () => {
  const item = vector("comments");
  const input = Buffer.from(item.input, "base64");
  const before = parseRecord(input);
  const after = parseRecord(rewrite(input, item.skill, item.values));
  assert.deepEqual(after.settings, before.settings);
  assert.equal(after.modelLaddersReviewed, before.modelLaddersReviewed);
  for (const [name, entry] of Object.entries(before.skills)) {
    assert.deepEqual(
      after.skills[name],
      name === item.skill ? item.values : entry,
    );
  }
});

test("EOF replacement preserves no terminator; insertion supplies a boundary", () => {
  for (const name of [
    "replacement-unterminated-eof",
    "insertion-unterminated-eof",
    "new-entry-unterminated-eof",
  ]) {
    const item = vector(name);
    const result = rewrite(
      Buffer.from(item.input, "base64"),
      item.skill,
      item.values,
    );
    assertBytes(result, Buffer.from(item.output!, "base64"), name);
    assert.equal(result.at(-1) === 10, name !== "replacement-unterminated-eof");
  }
});

const head =
  "model-ladders-reviewed: 2026-01-01\nsettings:\n  copilot-model: gpt-test\n  copilot-version: 1.2.3\n";
const stamped: Values = {
  lastEvaluated: "2026-03-03",
  status: "passing",
  digest: "c".repeat(64),
  gradingMethod: "separate-provider-v1",
};
const stampedLines = `    last-evaluated: 2026-03-03\n    eval-status: passing\n    eval-digest: ${"c".repeat(64)}\n    grading-method: separate-provider-v1\n`;
const notRun = "    last-evaluated: never\n    eval-status: not-run\n";

function rewriteText(input: string, name: string): string {
  return rewrite(Buffer.from(input), name, stamped).toString();
}

test("rewrite persists separate-provider-v1, strips it on reset, and preserves neighboring record bytes", () => {
  const prefix = `${head}skills:\n  alpha:\n    # historical\n${stampedLines}`;
  const suffix = `  gamma:\n    # untouched\n${notRun}`;
  const original = `${prefix}  beta:\n${notRun}${suffix}`;
  const crlf = (text: string) => Buffer.from(text.replaceAll("\n", "\r\n"));
  const next = rewrite(crlf(original), "beta", stamped);
  assert.deepEqual(next, crlf(`${prefix}  beta:\n${stampedLines}${suffix}`));
  assert.deepEqual(parseRecord(next).skills.beta, stamped);
  const reset: Values = {
    lastEvaluated: "never",
    status: "not-run",
    digest: stamped.digest,
  };
  const updated = rewrite(next, "beta", reset);
  assert.deepEqual(
    updated,
    crlf(
      `${prefix}  beta:\n${notRun}    eval-digest: ${reset.digest}\n${suffix}`,
    ),
  );
  assert.equal(
    Object.hasOwn(parseRecord(updated).skills.beta!, "gradingMethod"),
    false,
  );

  assert.deepEqual(
    rewrite(crlf(`${prefix}${suffix}`), "beta", stamped),
    crlf(`${prefix}  beta:\n${stampedLines}${suffix}`),
  );
  for (const bad of [
    { ...stamped, gradingMethod: undefined },
    {
      ...stamped,
      gradingMethod: "self-graded-v1" as unknown as Values["gradingMethod"],
    },
  ])
    assert.throws(
      () => rewrite(crlf(original), "beta", bad),
      /skills\.beta\.grading-method must be separate-provider-v1/,
    );
});

test("negative: readback detects a stripped grading-method", () => {
  const input = `${head}skills:\n  alpha:\n${stampedLines}`;
  const before = parseRecord(input);
  const readback = parseRecord(input);
  const withoutMethod: Values = {
    lastEvaluated: stamped.lastEvaluated,
    status: stamped.status,
    digest: stamped.digest,
  };
  assert.deepEqual(
    singleEntryDifference(before, readback, "alpha", withoutMethod),
    { kind: "target", name: "alpha" },
  );
  delete readback.skills.alpha!.gradingMethod;
  assert.deepEqual(singleEntryDifference(before, readback, "alpha", stamped), {
    kind: "target",
    name: "alpha",
  });
});

test("rewriting an evaluated entry preserves peer bytes across alternate YAML headers", () => {
  const prefix = `${head}skills:\n  alpha:\n${notRun}`;
  for (const header of [
    "  beta: # owner",
    "  'beta':",
    "  beta: &peer",
    "  ?\n    beta\n  :",
  ]) {
    const peer = `${header}\n${stampedLines.replace("grading-method: separate-provider-v1", "grading-method: separate-provider-v1 # keep this comment")}`;
    const input = `${prefix}${peer}`;
    const expected = `${head}skills:\n  alpha:\n${stampedLines}${peer}`;
    assert.deepEqual(parseRecord(input).skills.beta, stamped, header);
    const actual = rewrite(Buffer.from(input), "alpha", stamped);
    assert.deepEqual(parseRecord(actual).skills.beta, stamped, header);
    assert.equal(actual.toString(), expected, header);
  }
});

test("negative: an indented merge cannot impersonate a direct entry header", () => {
  const input = `${head}skills:\n <<:\n  alpha:\n${stampedLines}`;
  assert.deepEqual(parseRecord(input).skills.alpha, stamped);
  assert.throws(() => rewrite(Buffer.from(input), "alpha", stamped), {
    message:
      ".github/evals/skills.yaml: rewrite produced an invalid record: skills.alpha is not a direct block entry",
  });
});

test("a rewrite leaves the skills-level merge and its settings alias byte-identical", () => {
  const prefix =
    'model-ladders-reviewed: 2026-01-01\nskills:\n  eval-digest:\n    last-evaluated: never\n    eval-status: not-run\n    eval-digest: ""\n    <<: {eval-digest: &v 1.1.1}\n  zeta:\n';
  const suffix =
    "  <<:\n    eval-digest: &v 1.2.3\nsettings:\n  copilot-model: gpt-test\n  copilot-version: *v\n";
  const input = `${prefix}${notRun}    eval-digest: ""\n${suffix}`;
  const actual = rewriteText(input, "zeta");
  assert.equal(actual, `${prefix}${stampedLines}${suffix}`);
  assert.deepEqual(parseRecord(actual).settings, parseRecord(input).settings);
});

test("negative: rewriting a method alias cannot change a byte-identical peer", () => {
  const prefix = `${head}skills:\n  alpha:\n    last-evaluated: &method never\n    eval-status: not-run\n  beta:\n    last-evaluated: 2026-03-03\n    eval-status: passing\n    eval-digest: ${stamped.digest}\n`;
  const peer = `  gamma:\n    last-evaluated: 2026-03-03\n    eval-status: passing\n    eval-digest: ${stamped.digest}\n    grading-method: *method\n`;
  const input = `${prefix}    grading-method: &method separate-provider-v1\n${peer}`;
  assert.equal(
    parseRecord(input).skills.gamma!.gradingMethod,
    "separate-provider-v1",
  );
  assert.throws(() => rewrite(Buffer.from(input), "beta", stamped), {
    message:
      '.github/evals/skills.yaml: rewrite produced an invalid record: skills.gamma.grading-method must be separate-provider-v1, got "never"',
  });
});

test("existing entries are found by their whole line", () => {
  for (const [entry, name] of [
    ["  alpha-beta:\n", "alpha-beta"],
    ["  alpha: \t\n", "alpha"],
  ] as const)
    assert.equal(
      rewriteText(`${head}skills:\n${entry}${notRun}`, name),
      `${head}skills:\n${entry}${stampedLines}`,
      name,
    );
});

test("only four-space field lines are rewritten; other lines stay in place", () => {
  assert.equal(
    rewriteText(
      `${head}skills:\n  beta:\n    # eval-status: was passing\n${notRun}`,
      "beta",
    ),
    `${head}skills:\n  beta:\n    # eval-status: was passing\n${stampedLines}`,
  );
  const base = `${head}skills:\n  alpha: &base\n${notRun}`;
  assert.equal(
    rewriteText(`${base}  beta:\n    <<: *base\n`, "beta"),
    `${base}  beta:\n${stampedLines}    <<: *base\n`,
  );
});

test("blank lines and column-zero comments do not end the skills block", () => {
  for (const separator of ["\n", "# note\n"])
    assert.equal(
      rewriteText(
        `${head}skills:\n  alpha:\n${notRun}${separator}  beta:\n${notRun}`,
        "beta",
      ),
      `${head}skills:\n  alpha:\n${notRun}${separator}  beta:\n${stampedLines}`,
      JSON.stringify(separator),
    );
});

test("negative: a rewrite that changes an aliased value elsewhere is refused", () => {
  // Rewriting a field line drops its anchor, so later aliases fall back to an
  // earlier anchor of the same name.
  const cases: [string, string, string][] = [
    [
      "settings:\n  copilot-model: gpt-test\n  copilot-version: 1.2.3\nskills:\n  alpha:\n    last-evaluated: &d 2025-05-05\n    eval-status: not-run\n  beta:\n    last-evaluated: &d 2026-02-02\n    eval-status: not-run\nmodel-ladders-reviewed: *d\n",
      "beta",
      "top-level values changed",
    ],
    [
      "model-ladders-reviewed: 2026-01-01\nskills:\n  alpha:\n    last-evaluated: never\n    eval-status: &s needs-revision\n    grading-method: separate-provider-v1\n  beta:\n    last-evaluated: never\n    eval-status: &s not-run\nsettings:\n  copilot-model: *s\n  copilot-version: 1.2.3\n",
      "beta",
      "top-level values changed",
    ],
    [
      `${head}skills:\n  alpha:\n    last-evaluated: &d 2025-05-05\n    eval-status: not-run\n  beta:\n    last-evaluated: &d 2026-02-02\n    eval-status: not-run\n  gamma:\n    last-evaluated: *d\n    eval-status: not-run\n`,
      "beta",
      "skills.gamma changed",
    ],
    [
      `${head}skills:\n  alpha:\n    last-evaluated: never\n    eval-status: &s needs-revision\n    grading-method: separate-provider-v1\n  beta:\n    last-evaluated: never\n    eval-status: &s passing\n    grading-method: separate-provider-v1\n  gamma:\n    last-evaluated: never\n    eval-status: *s\n    grading-method: separate-provider-v1\n`,
      "beta",
      "skills.gamma changed",
    ],
    [
      `${head}skills:\n  alpha:\n${notRun}    eval-digest: &h ${"a".repeat(64)}\n  beta:\n${notRun}    eval-digest: &h ${"b".repeat(64)}\n  gamma:\n${notRun}    eval-digest: *h\n`,
      "beta",
      "skills.gamma changed",
    ],
  ];
  for (const [input, name, reason] of cases) {
    parseRecord(Buffer.from(input));
    assert.throws(() => rewriteText(input, name), {
      message: `.github/evals/skills.yaml: rewrite produced an invalid record: ${reason}`,
    });
  }
});

test("the top-level check runs before the other entries", () => {
  // Dropping beta's anchor changes gamma and model-ladders-reviewed at once;
  // the refusal names the top-level change.
  const input = `settings:\n  copilot-model: gpt-test\n  copilot-version: 1.2.3\nskills:\n  alpha:\n    last-evaluated: &d 2025-05-05\n    eval-status: not-run\n  beta:\n    last-evaluated: &d 2026-02-02\n    eval-status: not-run\n  gamma:\n    last-evaluated: *d\n    eval-status: not-run\nmodel-ladders-reviewed: *d\n`;
  parseRecord(Buffer.from(input));
  assert.throws(() => rewriteText(input, "beta"), {
    message:
      ".github/evals/skills.yaml: rewrite produced an invalid record: top-level values changed",
  });
});

test("other entries are checked in the old record's key order", () => {
  // Both zeta and gamma change; zeta comes first in the document.
  const input = `${head}skills:\n  alpha:\n    last-evaluated: &d 2025-05-05\n    eval-status: not-run\n  beta:\n    last-evaluated: &d 2026-02-02\n    eval-status: not-run\n  zeta:\n    last-evaluated: *d\n    eval-status: not-run\n  gamma:\n    last-evaluated: *d\n    eval-status: not-run\n`;
  parseRecord(Buffer.from(input));
  assert.throws(() => rewriteText(input, "beta"), {
    message:
      ".github/evals/skills.yaml: rewrite produced an invalid record: skills.zeta changed",
  });
});

describe("singleEntryDifference", () => {
  const entry = (lastEvaluated: string): Entry => ({
    lastEvaluated,
    status: "not-run",
    digest: "",
  });
  const record = (skills: Record<string, Entry>): EvalRecord => ({
    modelLaddersReviewed: "2026-01-01",
    settings: { copilotModel: "gpt-test", copilotVersion: "1.2.3" },
    skills,
  });

  test("identical records with the target set to values differ nowhere", () => {
    const before = record({ alpha: entry("never"), beta: stamped });
    const after = record({ alpha: entry("never"), beta: stamped });
    assert.equal(
      singleEntryDifference(before, after, "beta", stamped),
      undefined,
    );
    assert.equal(
      singleEntryDifference(before, after, "beta", stamped, {
        expectedAdded: 0,
      }),
      undefined,
    );
  });

  test("the target entry is checked first", () => {
    const before = record({ alpha: entry("never"), beta: entry("never") });
    const after = {
      ...record({ alpha: entry("2025-05-05"), beta: entry("never") }),
      settings: { copilotModel: "gpt-other", copilotVersion: "1.2.3" },
    };
    assert.deepEqual(singleEntryDifference(before, after, "beta", stamped), {
      kind: "target",
      name: "beta",
    });
  });

  test("the top-level values are checked before the other entries", () => {
    const before = record({ alpha: entry("never"), beta: entry("never") });
    const after = {
      ...record({ alpha: entry("2025-05-05"), beta: stamped }),
      settings: { copilotModel: "gpt-test", copilotVersion: "9.9.9" },
    };
    assert.deepEqual(singleEntryDifference(before, after, "beta", stamped), {
      kind: "top-level",
    });
  });

  test("other entries are checked in the old record's key order", () => {
    const before = record({
      beta: entry("never"),
      zeta: entry("never"),
      gamma: entry("never"),
    });
    const after = record({
      beta: stamped,
      gamma: entry("2025-05-05"),
      zeta: entry("2025-05-05"),
    });
    assert.deepEqual(singleEntryDifference(before, after, "beta", stamped), {
      kind: "other",
      name: "zeta",
    });
  });

  test("a target already in before adds no key", () => {
    const before = record({ alpha: entry("never"), beta: entry("never") });
    const after = record({ alpha: entry("never"), beta: stamped });
    assert.deepEqual(
      singleEntryDifference(before, after, "beta", stamped, {
        expectedAdded: 1,
      }),
      { kind: "top-level" },
    );
    assert.equal(
      singleEntryDifference(before, after, "beta", stamped),
      undefined,
    );
  });

  test("a target absent from before adds one key", () => {
    const before = record({ alpha: entry("never") });
    const after = record({ alpha: entry("never"), beta: stamped });
    assert.equal(
      singleEntryDifference(before, after, "beta", stamped, {
        expectedAdded: 1,
      }),
      undefined,
    );
    assert.equal(
      singleEntryDifference(before, after, "beta", stamped),
      undefined,
    );
  });

  test("a swapped skill changes the skill set without changing the count", () => {
    const before = record({
      beta: entry("never"),
      constructor: entry("never"),
    });
    const after = record({ beta: stamped, gamma: entry("never") });
    assert.deepEqual(singleEntryDifference(before, after, "beta", stamped), {
      kind: "top-level",
    });
    assert.deepEqual(
      singleEntryDifference(before, after, "beta", stamped, {
        expectedAdded: 0,
      }),
      { kind: "other", name: "constructor" },
    );
  });

  test("a key named like an Object.prototype member is not assumed present", () => {
    const before = record({ beta: entry("never") });
    const after = record({ beta: stamped, constructor: entry("never") });
    assert.deepEqual(singleEntryDifference(before, after, "beta", stamped), {
      kind: "top-level",
    });
  });

  test("missing target in after or extra skill without expectedAdded is detected", () => {
    const before = record({ alpha: entry("never"), beta: entry("never") });
    assert.deepEqual(
      singleEntryDifference(
        before,
        record({ alpha: entry("never") }),
        "beta",
        stamped,
      ),
      { kind: "target", name: "beta" },
    );
    assert.deepEqual(
      singleEntryDifference(
        before,
        record({
          alpha: entry("never"),
          beta: stamped,
          gamma: entry("never"),
        }),
        "beta",
        stamped,
      ),
      { kind: "top-level" },
    );
  });
});

test("rewrite handles skills at line 0, commented four-space fields, embedded CR, non-direct insertion points, and non-2-space skills mappings", () => {
  // skills: on line 0 succeeds and rewrites the entry cleanly.
  const skillsFirst = `skills:\n  alpha:\n    #    eval-status: commented\n${notRun}model-ladders-reviewed: 2026-01-01\nsettings:\n  copilot-model: gpt-test\n  copilot-version: 1.2.3\n`;
  const rewritten = rewriteText(skillsFirst, "alpha");
  assert.ok(rewritten.includes("    #    eval-status: commented\n"), rewritten);
  assert.deepEqual(parseRecord(rewritten).skills.alpha, stamped);

  // Embedded CR inside a comment line is preserved (trimEOL strips only trailing CR/LF).
  const withEmbeddedCr = `${head}skills:\n  alpha:\n    # keep\rmid\n${notRun}`;
  assert.ok(rewriteText(withEmbeddedCr, "alpha").includes("# keep\rmid\n"));

  // Inserting before an indented merge entry that impersonates a direct entry header fails.
  const fakeHeader = `${head}skills:\n <<:\n  zeta:\n${stampedLines}`;
  assert.throws(() => rewrite(Buffer.from(fakeHeader), "alpha", stamped), {
    message:
      ".github/evals/skills.yaml: rewrite produced an invalid record: insertion point is not a direct block entry",
  });

  // Non-two-space indented and flow skills mappings reject insertion even when parseRecord accepts them.
  const fourSpaceSkills = `${head}skills:\n    alpha:\n      last-evaluated: never\n      eval-status: not-run\n`;
  assert.throws(
    () => rewrite(Buffer.from(fourSpaceSkills), "beta", stamped),
    /rewrite produced an invalid record/,
  );
  const flowSkills = `${head}skills:\n  {alpha: {last-evaluated: never, eval-status: not-run}}\n`;
  assert.throws(
    () => rewrite(Buffer.from(flowSkills), "beta", stamped),
    /rewrite produced an invalid record/,
  );

  // Trailing LF in skill name is rejected.
  assert.throws(
    () =>
      rewrite(
        Buffer.from(`${head}skills:\n  alpha:\n${notRun}`),
        "alpha\n",
        stamped,
      ),
    /invalid skill name/,
  );

  // A skills-level merge map does not break directEntryEnds when rewriting another skill.
  const withMergedKey = `${head}skills:\n  alpha:\n${notRun}  <<: {beta: {last-evaluated: never, eval-status: not-run}}\n`;
  assert.deepEqual(
    parseRecord(rewriteText(withMergedKey, "alpha")).skills.alpha,
    stamped,
  );
});
