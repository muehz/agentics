import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";

import { parseCycleFlags } from "../cli/cycle-flags.ts";
import type { Config } from "../cycle/config.ts";
import { clean } from "../repo/paths.ts";
import { parseFile, type QueueLineParser } from "./file.ts";

interface Row {
  name: string;
  parser: "cycle" | "permissive";
  input: string;
  ids: string[] | null;
  lines: number[] | null;
  error: string;
}

const rows: Row[] = JSON.parse(
  readFileSync(new URL("fixtures/entry-ids.json", import.meta.url), "utf8"),
);
const repo = join(tmpdir(), "agentics-queue-vectors", "repo");
const root = join(tmpdir(), "agentics-queue-vectors", "root");
const placeholder = clean(root + sep + ".queue-parse");

function row(name: string): Row {
  const found = rows.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`entry-ids.json has no case named ${name}`);
  return found;
}

const cycleParser: QueueLineParser = (name, argv) =>
  parseCycleFlags(name, argv, {}, process.cwd());
const permissiveParser: QueueLineParser = () => ({ skill: "x" }) as Config;

interface Answer {
  ids: string[] | null;
  lines: number[] | null;
  error: string;
}

function answer(data: Uint8Array, parser: QueueLineParser): Answer {
  try {
    const entries = parseFile(data, repo, root, parser);
    return {
      ids: entries.map((entry) => entry.id),
      lines: entries.map((entry) => entry.line),
      error: "",
    };
  } catch (cause) {
    assert.ok(cause instanceof Error, `non-Error refusal: ${String(cause)}`);
    return { ids: null, lines: null, error: cause.message };
  }
}

/** Parses each named Go row and requires every TypeScript answer to equal Go's, listing each row that differs. */
function check(...names: string[]): void {
  const mismatches: string[] = [];
  for (const name of names) {
    const expected = row(name);
    const parser = expected.parser === "cycle" ? cycleParser : permissiveParser;
    const got = answer(Buffer.from(expected.input, "base64"), parser);
    const want = {
      ids: expected.ids,
      lines: expected.lines,
      error: expected.error,
    };
    if (!isDeepStrictEqual(got, want))
      mismatches.push(
        `row ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`,
      );
  }
  assert.deepEqual(mismatches, []);
}

const text = (value: string) => new TextEncoder().encode(value);

test("every Go row gives Go's ids, lines and error", () => {
  assert.ok(rows.length > 40, `only ${rows.length} rows`);
  check(...rows.map(({ name }) => name));
});

test("row lookup names a missing case", () => {
  assert.throws(() => row("absent"), {
    message: "entry-ids.json has no case named absent",
  });
});

// oracle: TestParseFileUsesOriginalWordsAndConvertsHelp (flag spelling)
test("flag order and --name=value spelling give one entry id", () => {
  const id = row("order-a").ids![0];
  assert.equal(row("order-b").ids![0], id);
  assert.equal(row("order-equals").ids![0], id);
  assert.equal(row("skill-one-dash-equals").ids![0], id);
  check("order-a", "order-b", "order-equals", "skill-one-dash-equals");
});

test("a CRLF file names the same entries as its LF copy", () => {
  assert.deepEqual(row("hosts-crlf").ids, row("hosts-lf").ids);
  check("hosts-lf", "hosts-crlf");
});

test("cycle lines carry queue's repository and placeholder output", () => {
  const entries = parseFile(
    Buffer.from(row("sweep").input, "base64"),
    repo,
    root,
    cycleParser,
  );
  assert.equal(entries.length, 4);
  for (const entry of entries) {
    assert.equal(entry.config.repoRoot, repo);
    assert.equal(entry.config.outputDir, placeholder);
    assert.equal(entry.config.outputDefaulted, false);
  }
  assert.equal(entries[3]!.config.skill, "user");
  assert.equal(entries[3]!.config.timeout, 300_000_000_000n);
});

test("the injected parser sees the words, the placeholder and the repository", () => {
  const calls: { name: string; argv: string[] }[] = [];
  const config = { skill: "forge" } as Config;
  const entries = parseFile(
    text("# c\n\n  --skill forge\t--claude m  \n"),
    repo,
    root,
    (name, argv) => {
      calls.push({ name, argv });
      return config;
    },
  );
  assert.deepEqual(calls, [
    {
      name: "evals cycle",
      argv: [
        "--skill",
        "forge",
        "--claude",
        "m",
        "--out",
        placeholder,
        "--repo",
        repo,
      ],
    },
  ]);
  assert.equal(entries.length, 1);
  assert.equal(entries[0]!.config, config);
  assert.equal(entries[0]!.line, 3);
  assert.equal(entries[0]!.id, row("order-a").ids![0]);
});

test("the placeholder is cleaned like Go's filepath.Join", () => {
  let seen: string[] = [];
  parseFile(text("--skill forge"), repo, root + sep, (_, argv) => {
    seen = argv;
    return { skill: "forge" } as Config;
  });
  assert.equal(seen.at(-3), placeholder);
});

test("refusals before parsing never call the parser", () => {
  for (const [input, want] of [
    [
      "--skill 'forge'",
      "line 1: quotes are not supported; write cycle flags as plain words",
    ],
    ["--skill forge # c", "line 1: comments must start the line"],
    [
      "--skill forge -output=x",
      "line 1: --output is set by queue; remove it from the line",
    ],
  ] as const) {
    let calls = 0;
    assert.throws(
      () =>
        parseFile(text(input), repo, root, () => {
          calls++;
          return { skill: "x" } as Config;
        }),
      { message: want },
      input,
    );
    assert.equal(calls, 0, input);
  }
});

test("a parser refusal is prefixed with its line, whatever was thrown", () => {
  assert.throws(
    () =>
      parseFile(text("# c\n--skill x"), repo, root, () => {
        throw new Error("no such thing");
      }),
    { message: "line 2: no such thing" },
  );
  assert.throws(
    () =>
      parseFile(text("--skill x"), repo, root, () => {
        throw "plain text";
      }),
    { message: "line 1: plain text" },
  );
});

// oracle: TestParseFileUsesOriginalWordsAndConvertsHelp (host paths)
test("negative: the repository and output paths do not change an entry id", () => {
  // The configurations must differ, or hashing them would pass unnoticed.
  const parse: QueueLineParser = (_, argv) =>
    ({
      skill: "fixture",
      outputDir: argv.at(-3)!,
      repoRoot: argv.at(-1)!,
    }) as Config;
  const a = parseFile(
    text("--skill fixture --claude c"),
    join(tmpdir(), "checkout-a"),
    join(tmpdir(), "output-a"),
    parse,
  );
  const b = parseFile(
    text("--claude=c --skill=fixture"),
    join(tmpdir(), "checkout-b"),
    join(tmpdir(), "output-b"),
    parse,
  );
  assert.notEqual(a[0]!.config.repoRoot, b[0]!.config.repoRoot);
  assert.notEqual(a[0]!.config.outputDir, b[0]!.config.outputDir);
  assert.equal(a[0]!.id, b[0]!.id);
});

// oracle: TestParseFileUsesOriginalWordsAndConvertsHelp (help)
test("a help request from the parser is refused", () => {
  assert.throws(
    () =>
      parseFile(text("--skill x"), repo, root, () => ({
        status: "help",
        usage: "Usage of evals cycle:\n",
      })),
    { message: "line 1: help is not a cycle flag" },
  );
});

test("negative: removing the BOM strip refuses a BOM file", () => {
  check("bom");
  assert.equal(row("bom").ids![0], row("bom-free").ids![0]);
});

test("negative: a default TextDecoder drops a second BOM that Go keeps", () => {
  check("bom-double");
  assert.equal(
    row("bom-double").error,
    "line 1: unexpected positional arguments",
  );
});

test("negative: trimming with String.prototype.trim misses U+0085 and keeps U+FEFF", () => {
  check("nel-trailing", "nel-only-line", "bom-line-2");
  assert.equal(
    row("bom-line-2").error,
    "line 2: unexpected positional arguments",
  );
});

test("negative: splitting with \\s misses U+0085 and splits at U+FEFF", () => {
  check("nel-between", "bom-in-value");
  assert.notEqual(row("bom-in-value").ids![0], row("order-a").ids![0]);
});

test("negative: a whole-line comment is skipped", () => {
  check("sweep", "comments-only");
});

test("negative: a blank line is skipped", () => {
  check("empty", "crlf-only", "ideographic-space-only-line");
});

test("negative: quotes are refused before owned flags and comments", () => {
  check(
    "refuse-double-quote",
    "refuse-single-quote",
    "quotes-before-owned-and-comment",
  );
});

test("negative: a later word starting with # is refused", () => {
  check("refuse-trailing-comment", "comment-before-owned");
});

test("negative: owned flags are refused in every spelling", () => {
  const spellings = ["out", "output", "repo"].flatMap((name) =>
    ["one-dash", "one-dash-equals", "two-dash", "two-dash-equals"].map(
      (form) => `owned-${name}-${form}`,
    ),
  );
  check(
    ...spellings,
    "owned-before-comment",
    "owned-before-help",
    "triple-dash-out",
  );
});

test("negative: a help request is refused", () => {
  check("refuse-help");
});

test("negative: parser refusals name their line", () => {
  check(
    "refuse-bad-flag",
    "refuse-bom-then-bad-line",
    "repeated-flag",
    "empty-flag-name",
    "trailing-double-dash",
  );
});

test("negative: a file with no cycle line is refused", () => {
  check("refuse-comment-only", "empty");
});

test("negative: a repeated line gets a numbered suffix", () => {
  check("three-identical");
  const [first, second, third] = row("three-identical").ids!;
  assert.equal(second, `${first}-2`);
  assert.equal(third, `${first}-3`);
});

test("negative: a flag without =value takes the next word", () => {
  check("value-looks-like-flag", "permissive-last-flag-no-value");
});

test("negative: canonical pairs sort by bytes, not UTF-16 units or locale", () => {
  check("permissive-byte-order", "permissive-case-order");
});

test("negative: the hash covers the original bytes of an invalid value", () => {
  check("permissive-invalid-byte");
});

test("a non-flag word is left out of the canonical text", () => {
  check("permissive-non-flag-word", "curly-quotes");
});

test("--skip-controls is canonicalized as a boolean flag without consuming the following flag", () => {
  const a = parseFile(
    text("--skill forge --skip-controls --claude m"),
    repo,
    root,
    cycleParser,
  );
  const b = parseFile(
    text("--claude m --skill forge --skip-controls=true"),
    repo,
    root,
    cycleParser,
  );
  assert.equal(a[0]!.config.skipControls, true);
  assert.equal(b[0]!.config.skipControls, true);
  assert.equal(a[0]!.id, b[0]!.id);
});

test("repeated boolean flags hash by their effective last-wins value", () => {
  const enabledLast = parseFile(
    text("--skill forge --claude m --skip-controls=false --skip-controls"),
    repo,
    root,
    cycleParser,
  );
  const disabledLast = parseFile(
    text("--skill forge --claude m --skip-controls --skip-controls=false"),
    repo,
    root,
    cycleParser,
  );
  const singleEnabled = parseFile(
    text("--skill forge --claude m --skip-controls"),
    repo,
    root,
    cycleParser,
  );
  const singleDisabled = parseFile(
    text("--skill forge --claude m --skip-controls=false"),
    repo,
    root,
    cycleParser,
  );
  assert.equal(enabledLast[0]!.config.skipControls, true);
  assert.equal(disabledLast[0]!.config.skipControls, undefined);
  assert.notEqual(enabledLast[0]!.id, disabledLast[0]!.id);
  assert.equal(enabledLast[0]!.id, singleEnabled[0]!.id);
  assert.equal(disabledLast[0]!.id, singleDisabled[0]!.id);
});

test("queue lines accept per-lane grader flags, hash them canonically, and refuse invalid combinations", () => {
  const a = parseFile(
    text(
      "--skill forge --claude claude-haiku-5-5 --claude-grader claude-sonnet-5-6 --codex gpt-6-luna -codex-grader=gpt-6.1-terra",
    ),
    repo,
    root,
    cycleParser,
  );
  const b = parseFile(
    text(
      "--codex=gpt-6-luna --codex-grader gpt-6.1-terra --claude-grader=claude-sonnet-5-6 --claude=claude-haiku-5-5 --skill=forge",
    ),
    repo,
    root,
    cycleParser,
  );
  const c = parseFile(
    text(
      "--skill forge --claude claude-haiku-5-5 --claude-grader claude-opus-4 --codex gpt-6-luna --codex-grader gpt-6.1-terra",
    ),
    repo,
    root,
    cycleParser,
  );
  assert.equal(a[0]!.id, b[0]!.id);
  assert.notEqual(a[0]!.id, c[0]!.id);
  assert.deepEqual(a[0]!.config.providers, [
    {
      name: "claude",
      model: "claude-haiku-5-5",
      graderModel: "claude-sonnet-5-6",
    },
    {
      name: "codex",
      model: "gpt-6-luna",
      graderModel: "gpt-6.1-terra",
    },
  ]);

  assert.throws(
    () =>
      parseFile(
        text("--skill forge --claude m --codex-grader gpt-6.1-terra"),
        repo,
        root,
        cycleParser,
      ),
    { message: "line 1: --codex-grader requires --codex" },
  );
  assert.throws(
    () =>
      parseFile(
        text("--skill forge --copilot m --copilot-grader="),
        repo,
        root,
        cycleParser,
      ),
    { message: "line 1: --copilot-grader must name a model" },
  );
});

test("queue lines accept effort flags, hash differing efforts to distinct entry IDs, and refuse invalid values", () => {
  const highA = parseFile(
    text(
      "--skill forge --claude claude-haiku-5-5 --codex gpt-6-luna -effort high --codex-grader-effort=xhigh",
    ),
    repo,
    root,
    cycleParser,
  );
  const highB = parseFile(
    text(
      "--codex-grader-effort xhigh --effort=high --codex=gpt-6-luna --claude=claude-haiku-5-5 --skill=forge",
    ),
    repo,
    root,
    cycleParser,
  );
  const medium = parseFile(
    text(
      "--skill forge --claude claude-haiku-5-5 --codex gpt-6-luna --effort medium --codex-grader-effort xhigh",
    ),
    repo,
    root,
    cycleParser,
  );
  const unset = parseFile(
    text("--skill forge --claude claude-haiku-5-5 --codex gpt-6-luna"),
    repo,
    root,
    cycleParser,
  );

  assert.equal(highA[0]!.id, highB[0]!.id);
  assert.notEqual(highA[0]!.id, medium[0]!.id);
  assert.notEqual(highA[0]!.id, unset[0]!.id);
  assert.deepEqual(highA[0]!.config.providers, [
    {
      name: "claude",
      model: "claude-haiku-5-5",
      graderModel: "claude-sonnet-5-6",
      effort: "high",
    },
    {
      name: "codex",
      model: "gpt-6-luna",
      graderModel: "gpt-6.1-terra",
      effort: "high",
      graderEffort: "xhigh",
    },
  ]);

  assert.throws(
    () =>
      parseFile(
        text("--skill forge --claude m --effort turbo"),
        repo,
        root,
        cycleParser,
      ),
    {
      message:
        'line 1: --effort must be one of low, medium, high, xhigh, max; got "turbo"',
    },
  );
  assert.throws(
    () =>
      parseFile(
        text("--skill forge --claude m --codex-grader-effort high"),
        repo,
        root,
        cycleParser,
      ),
    { message: "line 1: --codex-grader-effort requires --codex" },
  );
});
