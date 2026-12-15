import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { openRoot } from "../storage/root.ts";
import { parseQueries, readFile } from "./queries.ts";

// The rows are what Go's trigger.ParseQueries answered for each input; no
// decoder text in this file is typed by hand.
interface Row {
  name: string;
  input: string;
  error: string;
  version?: string;
  queries?: {
    id: string;
    query: string;
    should_trigger: boolean | null;
    split: string;
  }[];
}
const rows: Row[] = JSON.parse(
  readFileSync(
    new URL("./fixtures/decoder-errors.json", import.meta.url),
    "utf8",
  ),
);

function row(name: string): Row {
  const found = rows.find((candidate) => candidate.name === name);
  assert.ok(found, `decoder-errors.json has no case named ${name}`);
  return found;
}

const bytes = (text: string) => new TextEncoder().encode(text);

function parsed(name: string) {
  const { input } = row(name);
  const set = parseQueries(bytes(input));
  return {
    version: String(set.version),
    queries: set.queries.map((q) => ({
      id: q.id,
      query: q.query,
      should_trigger: q.shouldTrigger,
      split: q.split,
    })),
  };
}

/** Asserts that the named case is accepted with Go's parsed set. */
function accepts(name: string): void {
  const { error, version, queries } = row(name);
  assert.equal(error, "", `${name} is not an accepted case`);
  assert.deepEqual(parsed(name), { version, queries });
}

/** Asserts that the named case fails with Go's text, optionally pinned to a literal. */
function rejects(name: string, text?: string): void {
  const { input, error } = row(name);
  assert.notEqual(error, "", `${name} is not a rejected case`);
  if (text !== undefined) assert.equal(error, text, `${name} generated text`);
  assert.throws(
    () => parseQueries(bytes(input)),
    (thrown: unknown) => {
      assert.ok(thrown instanceof Error);
      assert.equal(thrown.message, error);
      return true;
    },
  );
}

const decoderPrefix = "invalid trigger query JSON: ";
const entryText = "requires query text and an explicit boolean should_trigger";

test("the generated file has one uniquely named row per case", () => {
  assert.ok(rows.length > 100);
  assert.equal(new Set(rows.map((r) => r.name)).size, rows.length);
});

test("every generated case gets Go's answer", () => {
  for (const { name, error } of rows) {
    if (error === "") accepts(name);
    else rejects(name);
  }
});

test("a valid set of 20 parses with its version and queries in order", () => {
  accepts("valid");
  const set = parsed("valid");
  assert.equal(set.version, "1");
  assert.equal(set.queries.length, 20);
  assert.deepEqual(
    set.queries.map((q) => q.id),
    Array.from({ length: 20 }, (_, i) => `q${String(i + 1).padStart(2, "0")}`),
  );
  assert.equal(set.queries[0]!.should_trigger, true);
  assert.equal(set.queries[19]!.should_trigger, false);
});

test("version is a bigint and any int64 is accepted", () => {
  const { input } = row("valid-version-max-int64");
  assert.equal(parseQueries(bytes(input)).version, 9223372036854775807n);
  assert.equal(parseQueries(bytes(row("valid").input)).version, 1n);
  accepts("valid-version-max-int64");
});

test("trailing whitespace and a leading queries member are accepted", () => {
  accepts("valid-trailing-whitespace");
  accepts("valid-queries-before-version");
  accepts("valid-dev-8-holdout-2");
});

test("an input with Go's accepted escapes and spaces parses like Go", () => {
  accepts("valid-escaped-key");
  accepts("valid-query-zero-width-space");
});

test("key names match without regard to case", () => {
  accepts("keys-case-insensitive");
  accepts("keys-top-level-case");
  const set = parsed("keys-case-insensitive");
  assert.equal(set.queries[0]!.id, "q01");
  assert.equal(set.queries[0]!.split, "development");
});

test("keys fold through simple Unicode folding, as Go's decoder does", () => {
  accepts("keys-long-s");
  rejects("keys-dotless-i");
  rejects("keys-dotted-capital-i");
});

test("a key that only resembles a field is unknown", () => {
  rejects(
    "keys-shouldtrigger",
    `${decoderPrefix}json: unknown field "shouldtrigger"`,
  );
  rejects(
    "keys-should-hyphen-trigger",
    `${decoderPrefix}json: unknown field "Should-Trigger"`,
  );
  rejects("keys-trailing-space", `${decoderPrefix}json: unknown field "id "`);
});

test("a type error path names the input key, not the tag", () => {
  rejects("keys-should-underscore-string");
  rejects("keys-id-upper-number");
  assert.match(
    row("keys-should-underscore-string").error,
    /queries\.0\.Should_Trigger of type bool$/,
  );
});

test("a duplicate key keeps the last value", () => {
  accepts("duplicate-query-last-wins");
  accepts("duplicate-query-last-wins-tail");
  accepts("duplicate-id-last-wins");
  accepts("duplicate-id-last-wins-tail");
  accepts("duplicate-differing-case");
  accepts("duplicate-differing-case-tail");
  accepts("duplicate-queries-key");
  assert.equal(
    parsed("duplicate-query-last-wins").queries[0]!.query,
    "query 1",
  );
  assert.equal(
    parsed("duplicate-query-last-wins-tail").queries[0]!.query,
    "last",
  );
  assert.equal(parsed("duplicate-id-last-wins-tail").queries[0]!.id, "late");
  assert.equal(parsed("duplicate-differing-case").queries[0]!.query, "query 1");
  assert.equal(
    parsed("duplicate-differing-case-tail").queries[0]!.query,
    "folded",
  );
});

test("a null member leaves the earlier duplicate in place or clears should_trigger", () => {
  accepts("duplicate-null-leaves-string");
  accepts("duplicate-should-trigger-null-first");
  rejects("duplicate-should-trigger-null-last", `trigger query 1 ${entryText}`);
  assert.equal(
    parsed("duplicate-null-leaves-string").queries[0]!.query,
    "query 1",
  );
});

test("a repeated queries array decodes into the elements the first one left", () => {
  accepts("duplicate-queries-merges-fields");
  accepts("duplicate-queries-null-elements");
  accepts("duplicate-queries-empty-objects");
  const merged = parsed("duplicate-queries-merges-fields").queries[0]!;
  assert.equal(merged.id, "n01");
  assert.equal(merged.query, "query 1");
  assert.equal(merged.split, "development");
  rejects(
    "duplicate-queries-null-last",
    "trigger query set must contain 20 entries",
  );
  rejects(
    "duplicate-queries-shorter",
    "trigger query set must contain 20 entries",
  );
  rejects(
    "duplicate-queries-longer",
    "trigger query set must contain 20 entries",
  );
});

test("a type error is sticky even when a duplicate supplies a valid value", () => {
  rejects("duplicate-should-trigger-type-error-first");
  rejects("duplicate-should-trigger-valid-first");
  rejects("version-duplicate-type-error-first");
  rejects("version-duplicate-valid-first");
  accepts("version-duplicate-null-last");
});

test("negative: unknown field is rejected", () => {
  rejects("unknown-top-level", `${decoderPrefix}json: unknown field "note"`);
  rejects(
    "unknown-top-level-after",
    `${decoderPrefix}json: unknown field "note"`,
  );
  rejects("unknown-in-query-1", `${decoderPrefix}json: unknown field "note"`);
  rejects("unknown-in-query-3", `${decoderPrefix}json: unknown field "note"`);
});

test("the first decoder error in document order wins", () => {
  rejects("precedence-unknown-then-type");
  rejects("precedence-type-then-unknown");
  rejects("precedence-type-then-type");
  rejects("precedence-unknown-then-type-in-query");
  rejects("precedence-type-then-unknown-in-query");
  rejects("precedence-query-type-before-later-unknown");
  rejects("queries-trigger-string-then-queries-number");
  assert.match(
    row("precedence-unknown-then-type").error,
    /unknown field "note"$/,
  );
  assert.match(
    row("precedence-type-then-unknown").error,
    /QuerySet\.version of type int$/,
  );
});

test("a syntax error later in the document precedes an earlier type error", () => {
  rejects("type-error-then-syntax-error");
  rejects("unknown-then-syntax-error");
  assert.match(
    row("type-error-then-syntax-error").error,
    /^invalid trigger query JSON: invalid character '}' looking for beginning of value$/,
  );
});

// oracle: TestTriggerPreflight (null-label, missing-label)
test("negative: should_trigger must be present and boolean", () => {
  rejects("trigger-null", `trigger query 1 ${entryText}`);
  rejects("trigger-missing", `trigger query 1 ${entryText}`);
  rejects("trigger-null-entry-4", `trigger query 4 ${entryText}`);
  rejects("trigger-string");
  rejects("trigger-string-entry-3");
  rejects("trigger-number");
  rejects("trigger-object");
  rejects("trigger-array");
  assert.equal(
    row("trigger-string").error,
    `${decoderPrefix}json: cannot unmarshal string into Go struct field QuerySet.queries.0.should_trigger of type bool`,
  );
  assert.equal(
    row("trigger-string-entry-3").error,
    `${decoderPrefix}json: cannot unmarshal string into Go struct field QuerySet.queries.2.should_trigger of type bool`,
  );
});

test("negative: other member types are decoder errors, and null leaves the zero value", () => {
  rejects("id-number");
  rejects("query-number");
  rejects("split-bool");
  rejects("id-null", "trigger query 1 has an invalid or duplicate ID");
  rejects("query-null", `trigger query 2 ${entryText}`);
  rejects("split-null", "trigger query 1 has invalid split");
});

// oracle: TestTriggerPreflight (missing-version)
test("negative: version must be a positive integer", () => {
  for (const name of [
    "version-0",
    "version--1",
    "version-null",
    "version-negative-zero",
    "version-missing",
    "top-null",
    "top-object",
  ])
    rejects(name, "trigger query version must be a positive integer");
});

// oracle: TestTriggerPreflight (fraction-version)
test("negative: version rejects what Go rejects and JSON.parse would accept", () => {
  for (const name of [
    "version-1.5",
    "version-1.0",
    "version-1e0",
    "version-1E+0",
    "version-above-int64",
    "version-below-int64",
    "version-string",
    "version-true",
    "version-array",
    "version-object",
  ])
    rejects(name);
  assert.equal(
    row("version-1.0").error,
    `${decoderPrefix}json: cannot unmarshal number 1.0 into Go struct field QuerySet.version of type int`,
  );
  assert.equal(
    row("version-above-int64").error,
    `${decoderPrefix}json: cannot unmarshal number 9223372036854775808 into Go struct field QuerySet.version of type int`,
  );
  rejects("version-leading-zero");
  rejects("version-bare-minus");
});

test("top-level and queries values of the wrong shape", () => {
  for (const name of [
    "top-array",
    "top-string",
    "top-number",
    "top-true",
    "queries-element-number",
    "queries-element-string",
    "queries-element-array",
    "queries-string",
    "queries-object",
  ])
    rejects(name);
  assert.equal(
    row("top-array").error,
    `${decoderPrefix}json: cannot unmarshal array into Go value of type trigger.QuerySet`,
  );
  assert.equal(
    row("queries-element-number").error,
    `${decoderPrefix}json: cannot unmarshal number into QuerySet.queries.0 of type trigger.Query`,
  );
  rejects(
    "queries-element-null-first",
    "trigger query 1 has an invalid or duplicate ID",
  );
  rejects(
    "queries-element-null-third",
    "trigger query 3 has an invalid or duplicate ID",
  );
});

// oracle: TestTriggerPreflight (wrong-count)
test("negative: the set must contain 20 entries", () => {
  for (const name of [
    "count-19",
    "count-21",
    "count-0",
    "queries-null",
    "queries-empty",
    "queries-missing",
  ])
    rejects(name, "trigger query set must contain 20 entries");
});

test("negative: an invalid ID is refused, a punctuated one is accepted", () => {
  for (const name of [
    "id-leading-dot",
    "id-space",
    "id-leading-hyphen",
    "id-leading-underscore",
    "id-empty",
    "id-accent",
    "id-trailing-newline",
    "id-zero-width-space",
  ])
    rejects(name, "trigger query 7 has an invalid or duplicate ID");
  rejects("id-missing", "trigger query 9 has an invalid or duplicate ID");
  for (const name of ["id-all-punctuation", "id-upper", "id-digit", "id-mixed"])
    accepts(name);
  assert.equal(parsed("id-all-punctuation").queries[6]!.id, "a._-9");
});

// oracle: TestTriggerPreflight (duplicate-id)
test("negative: a duplicate ID is refused and IDs compare case-sensitively", () => {
  rejects("id-duplicate", "trigger query 5 has an invalid or duplicate ID");
  accepts("id-duplicate-case-differs");
});

// oracle: TestTriggerPreflight (blank-query)
test("negative: query text must not be blank", () => {
  rejects("query-empty", `trigger query 4 ${entryText}`);
  rejects("query-missing", `trigger query 4 ${entryText}`);
  for (const name of [
    "query-space-tab",
    "query-nel",
    "query-nbsp",
    "query-line-separator",
    "query-ideographic-space",
  ])
    rejects(name, `trigger query 6 ${entryText}`);
  for (const name of [
    "query-zero-width-space",
    "query-byte-order-mark",
    "query-mongolian-vowel-separator",
    "query-padded-text",
  ])
    accepts(name);
});

// oracle: TestTriggerPreflight (bad-split)
test("negative: split must be development or holdout, case-sensitively", () => {
  for (const name of [
    "split-capitalized",
    "split-empty",
    "split-abbreviated",
    "split-trailing-space",
    "split-upper",
    "split-unknown",
    "split-missing",
  ])
    rejects(name, "trigger query 8 has invalid split");
});

// oracle: TestTriggerPreflight (split-imbalance)
test("negative: the split sizes must be 12 development and 8 holdout", () => {
  rejects(
    "split-11-9",
    "trigger queries require 12 development, 8 holdout, and 10 positive entries",
  );
  rejects(
    "split-13-7",
    "trigger queries require 12 development, 8 holdout, and 10 positive entries",
  );
});

// oracle: TestTriggerPreflight (class-imbalance)
test("negative: exactly 10 entries must be positive", () => {
  rejects(
    "positives-9",
    "trigger queries require 12 development, 8 holdout, and 10 positive entries",
  );
  rejects(
    "positives-11",
    "trigger queries require 12 development, 8 holdout, and 10 positive entries",
  );
});

// oracle: TestTriggerPreflightSplitClasses
test("negative: both trigger classes must appear in each split", () => {
  // Development holds 10 positives and holdout none.
  rejects(
    "classes-dev-10-holdout-0",
    "both trigger classes must appear in each split",
  );
  // Development holds 2 positives and holdout is all positive.
  rejects(
    "classes-dev-2-holdout-8",
    "both trigger classes must appear in each split",
  );
  accepts("valid-dev-8-holdout-2");
});

test("entry problems are reported in Go's order", () => {
  rejects(
    "validation-order-id-before-query",
    "trigger query 2 has an invalid or duplicate ID",
  );
  rejects(
    "validation-order-query-before-split",
    `trigger query 2 ${entryText}`,
  );
  rejects(
    "validation-order-entry-before-counts",
    "trigger query 20 has invalid split",
  );
  rejects(
    "validation-order-version-before-count",
    "trigger query version must be a positive integer",
  );
  rejects(
    "validation-order-count-before-entry",
    "trigger query set must contain 20 entries",
  );
});

test("negative: a second JSON value is rejected before any validation", () => {
  for (const name of [
    "trailing-x",
    "trailing-object",
    "trailing-object-spaced",
    "trailing-comma",
    "trailing-literal",
    "trailing-eof-in-value",
    "two-documents-valid",
    "framing-before-version",
    "framing-before-count",
    "framing-bad-trailing-before-version",
  ])
    rejects(name, "trigger query JSON must contain one document");
});

test("negative: a decode failure reads invalid trigger query JSON", () => {
  for (const name of [
    "empty",
    "whitespace-only",
    "open-brace",
    "cut-off-string",
    "cut-off-after-value",
    "cut-off-after-key",
    "bad-leading-x",
    "bad-leading-quote-char",
    "bad-literal",
    "bad-literal-end",
    "bad-number",
    "bad-number-exponent",
    "bad-after-key",
    "bad-after-pair",
    "bad-object-key",
    "bad-escape",
    "control-character-in-string",
  ]) {
    rejects(name);
    assert.ok(row(name).error.startsWith(decoderPrefix), name);
  }
  assert.equal(row("empty").error, `${decoderPrefix}EOF`);
  assert.equal(row("whitespace-only").error, `${decoderPrefix}EOF`);
  assert.equal(row("open-brace").error, `${decoderPrefix}unexpected EOF`);
  assert.equal(
    row("bad-leading-x").error,
    `${decoderPrefix}invalid character 'x' looking for beginning of value`,
  );
  assert.equal(
    row("bad-literal").error,
    `${decoderPrefix}invalid character '}' in literal true (expecting 'e')`,
  );
});

test("parseQueries accepts a Buffer and a Uint8Array alike", () => {
  const { input } = row("valid");
  assert.deepEqual(
    parseQueries(Buffer.from(input)),
    parseQueries(new Uint8Array(Buffer.from(input))),
  );
});

const limit = 2 * 1024 * 1024;

async function withRoot<T>(
  body: (root: Awaited<ReturnType<typeof openRoot>>, dir: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "agentics-trigger-queries-"));
  const root = await openRoot(dir);
  try {
    return await body(root, dir);
  } finally {
    await root.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test("readFile reads a regular root-relative file", async () => {
  await withRoot(async (root, dir) => {
    await mkdir(path.join(dir, "evals"));
    await writeFile(path.join(dir, "evals", "bank.json"), "hello\n");
    const data = await readFile(root, "evals/bank.json");
    assert.equal(data.toString("utf8"), "hello\n");
    assert.ok(Buffer.isBuffer(data));
  });
});

test("readFile accepts exactly 2 MiB", async () => {
  await withRoot(async (root, dir) => {
    await writeFile(path.join(dir, "exact.bin"), Buffer.alloc(limit, 0x61));
    const data = await readFile(root, "exact.bin");
    assert.equal(data.length, limit);
  });
});

test("negative: readFile rejects a file one byte over 2 MiB", async () => {
  await withRoot(async (root, dir) => {
    await writeFile(path.join(dir, "over.bin"), Buffer.alloc(limit + 1, 0x61));
    await assert.rejects(readFile(root, "over.bin"), (thrown: unknown) => {
      assert.ok(thrown instanceof Error);
      assert.equal(thrown.message, "over.bin exceeds trigger input limit");
      return true;
    });
  });
});

test("negative: readFile gives the same message for a file far over the limit", async () => {
  await withRoot(async (root, dir) => {
    await writeFile(
      path.join(dir, "huge.bin"),
      Buffer.alloc(limit + 100000, 0x61),
    );
    await assert.rejects(readFile(root, "huge.bin"), (thrown: unknown) => {
      assert.ok(thrown instanceof Error);
      assert.equal(thrown.message, "huge.bin exceeds trigger input limit");
      return true;
    });
  });
});

test("negative: readFile refuses a directory", async () => {
  await withRoot(async (root, dir) => {
    await mkdir(path.join(dir, "folder"));
    await assert.rejects(readFile(root, "folder"), (thrown: unknown) => {
      assert.ok(thrown instanceof Error);
      assert.equal(thrown.message, "folder: not a regular file");
      return true;
    });
  });
});

test("readFile prefixes an open failure with the relative path", async () => {
  await withRoot(async (root) => {
    await assert.rejects(readFile(root, "missing.json"), (thrown: unknown) => {
      assert.ok(thrown instanceof Error);
      assert.ok(thrown.message.startsWith("missing.json: "), thrown.message);
      return true;
    });
  });
});
