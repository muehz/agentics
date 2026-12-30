import assert from "node:assert/strict";
import {
  readFileSync,
  mkdtempSync,
  rmSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  entryGradingMethod,
  parseRecord,
  freshnessProblem,
  settingsLines,
  readRecord,
  readRecordTree,
  recordPath,
  validateEntry,
  isDigest,
  isValidSkillName,
  type Entry,
} from "./evalrecord.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { dirTree } from "../repo/tree.ts";
import { createSandbox } from "../testing/fixture.ts";
import { computeRootDigest } from "../digest/digest.ts";
import { recordRules } from "../rules/record.ts";
import { freshnessRules } from "../rules/freshness.ts";

const valid =
  "model-ladders-reviewed: 2026-01-01\nsettings:\n  copilot-model: gpt-test\n  copilot-version: 1.2.3\nskills:\n  alpha:\n    last-evaluated: never\n    eval-status: not-run\n";
test("matches every authoritative Go record vector", async (t) => {
  const cases = JSON.parse(
    readFileSync(new URL("./vectors/parse.json", import.meta.url), "utf8"),
  ) as {
    name: string;
    input: string;
    bytes?: string;
    record?: unknown;
    error?: string;
  }[];
  assert.ok(cases.length >= 40);
  for (const item of cases) {
    await t.test(item.name, () => {
      const input = item.bytes
        ? Buffer.from(item.bytes, "base64")
        : Buffer.from(item.input);
      if (item.error)
        assert.throws(
          () => parseRecord(input),
          { message: item.error.replaceAll("evals/skills.yaml", recordPath) },
          item.name,
        );
      else assert.deepEqual(parseRecord(input), item.record, item.name);
    });
  }
});
test("negative: malformed mapping indentation preserves Go diagnostic context", async (t) => {
  const cases = JSON.parse(
    readFileSync(new URL("./vectors/parse.json", import.meta.url), "utf8"),
  ) as { name: string; input: string; error?: string }[];
  const malformed = cases.filter((item) => item.name.startsWith("bad-indent-"));
  assert.equal(malformed.length, 9);
  for (const item of malformed) {
    await t.test(item.name, () => {
      assert.match(
        item.error ?? "",
        /^evals\/skills\.yaml: yaml: line \d+: did not find expected key$/,
      );
      assert.throws(() => parseRecord(Buffer.from(item.input)), {
        message: item.error!.replaceAll("evals/skills.yaml", recordPath),
      });
    });
  }
});
test("dates stay strings, nulls validate empty, and binary is decoded", () => {
  const record = parseRecord(
    Buffer.from(
      valid.replace("last-evaluated: never", "last-evaluated: 2026-10-04"),
    ),
  );
  assert.equal(record.skills.alpha!.lastEvaluated, "2026-10-04");
  assert.deepEqual(
    parseRecord(Buffer.from(valid.replaceAll("\n", "\r\n"))),
    parseRecord(Buffer.from(valid)),
  );
  for (const value of ["", "~"])
    assert.throws(
      () =>
        parseRecord(
          Buffer.from(
            valid.replace("eval-status: not-run", `eval-status: ${value}`),
          ),
        ),
      /eval-status.*got ""/,
    );
  assert.equal(
    parseRecord(Buffer.from(valid.replace("gpt-test", "!!binary Z3B0LXRlc3Q=")))
      .settings.copilotModel,
    "gpt-test",
  );
});
test("negative: grading method must be separate-provider-v1 for evaluated entries and omitted for not-run", () => {
  const unevaluated = parseRecord(valid).skills.alpha!;
  assert.equal(Object.hasOwn(unevaluated, "gradingMethod"), false);
  assert.equal(entryGradingMethod(unevaluated), null);
  for (const status of ["passing", "needs-revision"]) {
    const evaluated = valid.replace(
      "eval-status: not-run",
      `eval-status: ${status}`,
    );
    assert.throws(
      () => parseRecord(evaluated),
      /skills\.alpha\.grading-method must be separate-provider-v1/,
    );
    assert.throws(
      () =>
        validateEntry("alpha", {
          lastEvaluated: "2026-01-01",
          status,
          digest: "",
        }),
      /skills\.alpha\.grading-method must be separate-provider-v1/,
    );
    assert.throws(
      () =>
        entryGradingMethod({
          lastEvaluated: "2026-01-01",
          status,
          digest: "",
        }),
      /separate-provider-v1/,
    );
    assert.throws(
      () =>
        entryGradingMethod({
          lastEvaluated: "2026-01-01",
          status,
          digest: "",
          gradingMethod: "self-graded-v1" as unknown as Entry["gradingMethod"],
        }),
      /separate-provider-v1/,
    );
    const entry = parseRecord(
      `${evaluated}    grading-method: separate-provider-v1\n`,
    ).skills.alpha!;
    assert.equal(entry.gradingMethod, "separate-provider-v1");
    assert.equal(entryGradingMethod(entry), "separate-provider-v1");
    for (const invalid of [
      "",
      '""',
      "null",
      "~",
      "self-graded-v1",
      "unknown-v1",
    ])
      assert.throws(
        () => parseRecord(`${evaluated}    grading-method: ${invalid}\n`),
        /skills\.alpha\.grading-method must be separate-provider-v1, got /,
      );
    assert.throws(
      () => parseRecord(`${evaluated}    grading-method: !!binary /w==\n`),
      /skills\.alpha\.grading-method must be separate-provider-v1, got "\\xff"/,
    );
  }
  for (const value of [
    "",
    '""',
    "null",
    "~",
    "self-graded-v1",
    "separate-provider-v1",
  ])
    assert.throws(
      () => parseRecord(`${valid}    grading-method: ${value}\n`),
      /skills\.alpha\.grading-method must be omitted for not-run/,
    );
});
test("binary validation diagnostics preserve invalid UTF-8 bytes", () => {
  assert.throws(() => parseRecord(valid.replace("gpt-test", "!!binary /w==")), {
    message:
      '.github/evals/skills.yaml: settings.copilot-model must be a model identifier, got "\\xff"',
  });
  assert.throws(() => parseRecord(valid.replace("gpt-test", "!!binary 77+9")), {
    message:
      '.github/evals/skills.yaml: settings.copilot-model must be a model identifier, got "�"',
  });
  assert.throws(
    () => parseRecord(valid.replace("1.2.3", "!!binary /++/vQ==")),
    {
      message:
        '.github/evals/skills.yaml: settings.copilot-version must be a dotted numeric version, got "\\xff�"',
    },
  );
});
test("freshness only hashes well-formed passing claims", () => {
  const record = parseRecord(Buffer.from(valid));
  let calls = 0;
  const digest = () => {
    calls++;
    return "a".repeat(64);
  };
  assert.equal(freshnessProblem(record, "missing", digest), "");
  assert.equal(freshnessProblem(record, "alpha", digest), "");
  record.skills.alpha!.status = "passing";
  assert.equal(
    freshnessProblem(record, "alpha", digest),
    "passing requires eval-digest: <64 lowercase hex>; re-evaluate or set not-run",
  );
  assert.equal(calls, 0);
  record.skills.alpha!.digest = "b".repeat(64);
  assert.equal(
    freshnessProblem(record, "alpha", digest),
    "passing evaluation does not match current content; re-evaluate or set not-run",
  );
  assert.equal(
    freshnessProblem(record, "alpha", () => {
      throw new Error("broken");
    }),
    "cannot verify passing evaluation: broken",
  );
  record.skills.alpha!.digest = "a".repeat(64);
  assert.equal(freshnessProblem(record, "alpha", digest), "");
  assert.equal(
    settingsLines(record.settings),
    "copilot-model=gpt-test\ncopilot-version=1.2.3\n",
  );
});
test("settings output preserves the CLI contract", () => {
  const record = parseRecord(valid);
  assert.equal(
    settingsLines(record.settings),
    "copilot-model=gpt-test\ncopilot-version=1.2.3\n",
  );
});
test("read helpers preserve not-exist classification and exported validators", () => {
  const root = mkdtempSync(join(tmpdir(), "agentics-record-"));
  try {
    for (const read of [
      () => readRecord(root),
      () => readRecordTree(dirTree(root)),
    ]) {
      assert.throws(
        read,
        (error: unknown) =>
          isNotExist(error) &&
          (error as Error).message.startsWith(
            ".github/evals/skills.yaml: open ",
          ),
      );
    }
    mkdirSync(join(root, ".github", "evals"), { recursive: true });
    writeFileSync(join(root, ".github/evals/skills.yaml"), valid);
    assert.deepEqual(readRecord(root), readRecordTree(dirTree(root)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  assert.equal(isValidSkillName("alpha-beta"), true);
  assert.equal(isValidSkillName("Alpha"), false);
  assert.equal(isDigest("a".repeat(64)), true);
  assert.equal(isDigest("A".repeat(64)), false);
  assert.throws(
    () =>
      validateEntry("alpha", {
        lastEvaluated: "never",
        status: "wrong",
        digest: "",
      }),
    /eval-status/,
  );
});

test("merge sources skip overridden values before decoding", () => {
  for (const source of [
    "{copilot-model: []}",
    "[{copilot-model: []}, {copilot-model: {bad: value}}]",
    "{<<: {copilot-model: []}}",
  ])
    assert.deepEqual(
      parseRecord(
        valid.replace(
          "  copilot-model: gpt-test",
          "  <<: " + source + "\n  copilot-model: gpt-test",
        ),
      ),
      parseRecord(valid),
      source,
    );
  assert.deepEqual(
    parseRecord(
      valid.replace(
        "  copilot-model: gpt-test",
        "  <<: [{copilot-model: gpt-test}, {copilot-model: []}]",
      ),
    ),
    parseRecord(valid),
  );
  assert.throws(
    () =>
      parseRecord(
        valid.replace("  copilot-model: gpt-test", "  <<: {copilot-model: []}"),
      ),
    /cannot unmarshal !!seq into string/,
  );
});

test("the same real passing record rejects a prefixed digest and accepts its bare hex replacement", () => {
  const sandbox = createSandbox();
  try {
    sandbox.write("skills/alpha/SKILL.md", "# alpha\n");
    sandbox.write("skills/alpha/references/nested/example.md", "# Reference\n");
    sandbox.write(".github/evals/skills/alpha.md", "# Synthetic bank\n");
    const digest = computeRootDigest(sandbox.root, "alpha");
    assert.match(digest, /^[0-9a-f]{64}$/);
    const prefixed = valid
      .replace("last-evaluated: never", "last-evaluated: 2026-08-09")
      .replace(
        "eval-status: not-run",
        `eval-status: passing\n    eval-digest: agentics-eval-${digest}\n    grading-method: separate-provider-v1`,
      );
    sandbox.write(".github/evals/skills.yaml", prefixed);
    assert.deepEqual(recordRules(sandbox.root), [
      {
        rule: "eval-record-valid",
        path: ".github/evals/skills.yaml",
        message: `skills.alpha.eval-digest must be 64 lowercase hex, got "agentics-eval-${digest}"`,
      },
    ]);
    assert.deepEqual(freshnessRules(sandbox.root), []);
    sandbox.write(
      ".github/evals/skills.yaml",
      prefixed.replace(`agentics-eval-${digest}`, digest),
    );
    assert.equal(readRecord(sandbox.root).skills.alpha!.digest, digest);
    assert.deepEqual(recordRules(sandbox.root), []);
    assert.deepEqual(freshnessRules(sandbox.root), []);
    assert.equal(computeRootDigest(sandbox.root, "alpha"), digest);
  } finally {
    sandbox.dispose();
  }
});

const settingsBlock =
  "settings:\n  copilot-model: gpt-test\n  copilot-version: 1.2.3";

test("plain scalar diagnostics name the tag yaml.v3 resolves", () => {
  // Each value sits at or just past one pattern's anchor, sign, digit run, or separator.
  for (const [value, tag] of [
    ["true", "!!bool"],
    ["truex", "!!str"],
    ["xtrue", "!!str"],
    ["1", "!!int"],
    ["+1", "!!int"],
    ["123", "!!int"],
    ["0x1f", "!!int"],
    ["x1", "!!str"],
    ["1x", "!!str"],
    ["1.5", "!!float"],
    ["+1.5", "!!float"],
    ["12.5", "!!float"],
    ["1.25", "!!float"],
    ["1.", "!!float"],
    [".25", "!!float"],
    ["1e3", "!!float"],
    ["12e3", "!!float"],
    ["1e+3", "!!float"],
    ["1e10", "!!float"],
    ["x1.5", "!!str"],
    ["1.5x", "!!str"],
    ["2026-01-01", "!!timestamp"],
  ] as const)
    assert.throws(
      () => parseRecord(valid.replace(settingsBlock, `settings: ${value}`)),
      {
        message: `.github/evals/skills.yaml: yaml: unmarshal errors: line 2: cannot unmarshal ${tag} \`${value}\` into evalrecord.Settings`,
      },
      value,
    );
  for (const [value, tag] of [
    ["x2026-01-01", "!!str"],
    ["2026-01-011", "!!str"],
    ["2026-01-01t1", "!!timestamp"],
    ["2026-01-01 x", "!!timestamp"],
  ] as const)
    assert.throws(
      () => parseRecord(valid.replace(settingsBlock, `settings: ${value}`)),
      {
        message: `.github/evals/skills.yaml: yaml: unmarshal errors: line 2: cannot unmarshal ${tag} \`${value.slice(0, 7)}...\` into evalrecord.Settings`,
      },
      value,
    );
});

test("binary diagnostics keep whole UTF-8 sequences and escape bytes outside each lead range", () => {
  for (const [hex, quoted] of [
    ["7f", '"\\x7f"'],
    ["80", '"\\x80"'],
    ["c1", '"\\xc1"'],
    ["c2a9", '"©"'],
    ["c3a9", '"é"'],
    ["df80", '"߀"'],
    ["e0a485", '"अ"'],
    ["e282ac", '"€"'],
    ["f09f9880", '"😀"'],
    ["f4808080", '"\\U00100000"'],
    ["f5", '"\\xf5"'],
    ["c3", '"\\xc3"'],
  ] as const)
    assert.throws(
      () =>
        parseRecord(
          valid.replace(
            "gpt-test",
            `!!binary ${Buffer.from(hex, "hex").toString("base64")}`,
          ),
        ),
      {
        message: `.github/evals/skills.yaml: settings.copilot-model must be a model identifier, got ${quoted}`,
      },
      hex,
    );
});

test("negative: binary base64 must come in padded four-character groups", () => {
  assert.throws(() => parseRecord(valid.replace("gpt-test", "!!binary Z3B")), {
    message:
      ".github/evals/skills.yaml: yaml: !!binary value contains invalid base64 data",
  });
});

test("negative: an alias without an anchor names the missing anchor", () => {
  assert.throws(() => parseRecord(valid.replace("gpt-test", "*nope")), {
    message:
      ".github/evals/skills.yaml: yaml: unknown anchor 'nope' referenced",
  });
});

test("parsed skill entries are ordinary replaceable properties", () => {
  const record = parseRecord(valid);
  const replacement = { lastEvaluated: "never", status: "not-run", digest: "" };
  record.skills.alpha = replacement;
  assert.equal(record.skills.alpha, replacement);
  assert.equal(delete record.skills.alpha, true);
  assert.deepEqual(record.skills, {});
});

test("negative: a misindented explicit key reports the containing mapping line", () => {
  assert.throws(() => parseRecord(`${valid} ? `), {
    message:
      ".github/evals/skills.yaml: yaml: line 8: did not find expected key",
  });
});

test("parseRecord and readRecordTree enforce empty skills, version digits, null/explicit tags, cycles, merges, and error wrapping", () => {
  // Multi-digit numeric version components are accepted.
  assert.equal(
    parseRecord(valid.replace("1.2.3", "12.34.56.78")).settings.copilotVersion,
    "12.34.56.78",
  );

  // Empty skills mapping is rejected.
  assert.throws(
    () =>
      parseRecord(
        "model-ladders-reviewed: 2026-01-01\nsettings:\n  copilot-model: gpt-test\n  copilot-version: 1.2.3\nskills: {}\n",
      ),
    /skills must hold at least one entry/,
  );

  // Null settings/entry initialize to empty strings (not garbage).
  assert.throws(
    () => parseRecord(valid.replace(settingsBlock, "settings: ~")),
    /settings\.copilot-model must be a model identifier, got ""/,
  );
  assert.throws(
    () =>
      parseRecord(
        "model-ladders-reviewed: 2026-01-01\nsettings:\n  copilot-model: gpt-test\n  copilot-version: 1.2.3\nskills:\n  alpha: ~\n",
      ),
    /skills\.alpha\.last-evaluated must be never or a YYYY-MM-DD date, got ""/,
  );

  // Explicit !!null with non-null value is rejected; explicit tags and quoted scalars report accurate tags.
  assert.throws(
    () => parseRecord(valid.replace("not-run", "!!null nope")),
    /cannot decode !!str `nope` as a !!null/,
  );
  assert.throws(
    () => parseRecord(valid.replace(settingsBlock, "settings: !custom foo")),
    /cannot unmarshal !custom `foo` into evalrecord\.Settings/,
  );
  assert.throws(
    () => parseRecord(valid.replace(settingsBlock, 'settings: "true"')),
    /cannot unmarshal !!str `true` into evalrecord\.Settings/,
  );

  // Multi-line !!binary strips both CR and LF before base64 decoding and preserves raw bytes in merge diagnostics.
  const multiLineBin = valid.replace(
    "gpt-test",
    "!!binary |\r\n    Z3B0\r\n    LXRlc3Q=",
  );
  assert.equal(parseRecord(multiLineBin).settings.copilotModel, "gpt-test");
  assert.throws(
    () =>
      parseRecord(
        "model-ladders-reviewed: 2026-01-01\nsettings:\n  <<: {copilot-model: !!binary /w==}\n  copilot-version: 1.2.3\nskills:\n  alpha:\n    last-evaluated: never\n    eval-status: not-run\n",
      ),
    /settings\.copilot-model must be a model identifier, got "\\xff"/,
  );
  // Truncated / malformed UTF-8 in !!binary preserves per-byte escapes across 2-, 3-, and 4-byte lead ranges.
  for (const [hex, quoted] of [
    ["c241", '"\\xc2A"'],
    ["e04141", '"\\xe0AA"'],
    ["f09f98", '"\\xf0\\x9f\\x98"'],
    ["f0414141", '"\\xf0AAA"'],
  ] as const) {
    assert.throws(
      () =>
        parseRecord(
          valid.replace(
            "gpt-test",
            `!!binary ${Buffer.from(hex, "hex").toString("base64")}`,
          ),
        ),
      {
        message: `.github/evals/skills.yaml: settings.copilot-model must be a model identifier, got ${quoted}`,
      },
      hex,
    );
  }

  // Self-referential alias cycle, non-scalar mapping key, and non-map merge value fail cleanly.
  assert.throws(
    () =>
      parseRecord(
        "model-ladders-reviewed: 2026-01-01\nsettings:\n  copilot-model: gpt-test\n  copilot-version: 1.2.3\nskills:\n  alpha: &self\n    <<: *self\n",
      ),
    /alias value contains itself/,
  );
  assert.throws(
    () =>
      parseRecord(
        "model-ladders-reviewed: 2026-01-01\nsettings:\n  copilot-model: gpt-test\n  copilot-version: 1.2.3\nskills:\n  [a, b]:\n    last-evaluated: never\n    eval-status: not-run\n",
      ),
    /cannot unmarshal !!seq into string/,
  );
  assert.throws(
    () =>
      parseRecord(
        valid.replace(
          "  copilot-model: gpt-test",
          "  <<: 123\n  copilot-model: gpt-test",
        ),
      ),
    /map merge requires map or sequence of maps/,
  );

  // Merge does not overwrite explicitly set fields, and merged skill entries remain writable & configurable.
  const merged = parseRecord(
    "model-ladders-reviewed: 2026-01-01\nsettings:\n  copilot-model: gpt-test\n  copilot-version: 1.2.3\n  <<: {copilot-model: overridden-model}\nskills:\n  alpha:\n    last-evaluated: never\n    eval-status: not-run\n  <<:\n    beta:\n      last-evaluated: never\n      eval-status: not-run\n",
  );
  assert.equal(merged.settings.copilotModel, "gpt-test");
  merged.skills.beta = {
    lastEvaluated: "2026-01-01",
    status: "not-run",
    digest: "",
  };
  assert.equal(delete merged.skills.beta, true);

  // Bad indent inside a YAML sequence traverses sequence items in mappingIndentError.
  assert.throws(
    () => parseRecord("-\n  item:\n    a: 1\n   b: 2\n"),
    /line 1: did not find expected key/,
  );

  // readRecordTree wraps non-FilesystemError with cause without turning it into FilesystemError.
  const sentinel = new Error("custom-read-failure");
  assert.throws(
    () =>
      readRecordTree({
        lstat: () => ({ kind: "file", size: 0 }),
        stat: () => ({ kind: "file", size: 0 }),
        readDir: () => [],
        readFile: () => {
          throw sentinel;
        },
      }),
    (error: unknown) =>
      error instanceof Error &&
      error.name === "Error" &&
      error.message === ".github/evals/skills.yaml: custom-read-failure" &&
      error.cause === sentinel,
  );
});
