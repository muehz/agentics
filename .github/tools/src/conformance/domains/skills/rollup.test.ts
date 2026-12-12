import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { AuditResult } from "../../check.ts";
import {
  BREAKERS,
  mutateFile,
  remove,
  rollupMappingMD,
  VALID_ROLLUP as FIXTURE_VALID_ROLLUP,
  withSkillsRepo,
  writeFile,
} from "../../testing/skills-repo.ts";
import * as seeds from "../../testing/skills-seeds.ts";
import {
  auditEveryFamily,
  auditSlice,
  NEEDS_SYMLINK,
  sliceNamed,
} from "../../testing/skills-seeds.ts";
import { withSeams } from "./files.ts";
import type {} from "./index.ts";
import {
  ATTESTATION_FOOTER,
  checkRollupBody,
  ROLLUP_SHAPE_RULE,
  rollupShapeFailures,
} from "./rollup.ts";

const EM = String.fromCodePoint(0x2014);
const DOT = String.fromCodePoint(0x00b7);

const TEMPLATE = "skills/triage/references/rollup-template.md";
const EXAMPLES = "skills/triage/references/rollup-details-and-examples.md";
const VALID_ROLLUP = FIXTURE_VALID_ROLLUP;

/** `body` with its first `from` replaced by `to`, throwing when `from` is absent so a case cannot pass on a no-op. */
function swap(body: string, from: string, to: string): string {
  const at = body.indexOf(from);
  if (at < 0)
    throw new Error(`mutation target ${JSON.stringify(from)} not found`);
  return body.slice(0, at) + to + body.slice(at + from.length);
}

/** A quiet (0 fixed, 0 needs you) valid rollup with no addressed findings. */
function quietNoFindingsRollup(): string {
  return [
    "<!-- agentics:triage:rollup -->",
    "<!-- agentics:triage:execution:1790000000-12345 -->",
    "",
    "## Triage summary",
    "",
    "**Verdict:** Nothing needs you | **Head:** `a1b2c3d4` | **Validation:** tests passed",
    "",
    "<details>",
    `<summary><strong>Sources &amp; coverage</strong> ${DOT} 1 skipped</summary>`,
    "<dl><dd>",
    "",
    "| Source | Status | Found | Fixed | Accepted | Dismissed | Needs you |",
    "| :--- | :--- | ---: | ---: | ---: | ---: | ---: |",
    `| Copilot Review | Skipped | ${EM} | ${EM} | ${EM} | ${EM} | ${EM} |`,
    "",
    "</dd></dl>",
    "</details>",
    "",
    "---",
    "",
    "<h6>",
    "<details>",
    `<summary>Run info ${DOT} Base sync: up to date</summary>`,
    "<dl><dd>",
    "",
    "<!-- agentics:triage:section:base-sync -->",
    `- **Base sync:** Up to date ${EM} \`main\` was already an ancestor of the PR head.`,
    "<!-- agentics:triage:section-end:base-sync -->",
    "- **Execution:** `1790000000-12345`",
    "",
    "</dd></dl>",
    "</details>",
    "</h6>",
    "",
    ATTESTATION_FOOTER,
  ].join("\n");
}

/** A blocked base sync rollup with optional trailing extra block before footer. */
function blockedRollup(
  extra = "",
  verdict = `**Verdict:** Blocked on base sync ${DOT} **1 needs you** | **Run:** 2026-10-02`,
): string {
  return [
    "<!-- agentics:triage:rollup -->",
    "<!-- agentics:triage:execution:1790000000-12345 -->",
    "",
    "## Triage summary",
    "",
    verdict,
    "",
    "<!-- agentics:triage:section:base-sync -->",
    "> [!CAUTION]",
    "> **Base sync blocked (@jdoe)**",
    ">",
    "> Merge stopped on `src/token-refresh.ts`.",
    "<!-- agentics:triage:section-end:base-sync -->",
    ...(extra ? ["", extra] : []),
    "",
    ATTESTATION_FOOTER,
  ].join("\n");
}

/** Builds a single-source Copilot rollup with `count` fixed rows and `open` drawer state. */
function sizedAddressedRollup(count: number, open: boolean): string {
  const rows = Array.from(
    { length: count },
    (_, i) =>
      `| [Fix ${i + 1}](https://example.invalid/r/${i + 1}) | Copilot Review | Minor | Fixed ${DOT} \`11111111\` |`,
  );
  return [
    "<!-- agentics:triage:rollup -->",
    "<!-- agentics:triage:execution:1790000000-12345 -->",
    "",
    "## Triage summary",
    "",
    `**Verdict:** ${count} fixed | **Head:** \`11111111\` | **Validation:** tests passed`,
    "",
    open ? "<details open>" : "<details>",
    `<summary><strong>Addressed findings</strong> ${DOT} ${count} fixed</summary>`,
    "<dl><dd>",
    "",
    "| Finding | Source | Severity | Outcome |",
    "| :--- | :--- | :--- | :--- |",
    ...rows,
    "",
    "</dd></dl>",
    "</details>",
    "",
    "<details>",
    `<summary><strong>Sources &amp; coverage</strong> ${DOT} 1 completed</summary>`,
    "<dl><dd>",
    "",
    "| Source | Status | Found | Fixed | Accepted | Dismissed | Needs you |",
    "| :--- | :--- | ---: | ---: | ---: | ---: | ---: |",
    `| Copilot Review | Completed | ${count} | ${count} | 0 | 0 | 0 |`,
    "",
    "</dd></dl>",
    "</details>",
    "",
    "---",
    "",
    "<h6>",
    "<details>",
    `<summary>Run info ${DOT} Base sync: up to date</summary>`,
    "<dl><dd>",
    "",
    "<!-- agentics:triage:section:base-sync -->",
    `- **Base sync:** Up to date ${EM} \`main\` was already an ancestor of the PR head.`,
    "<!-- agentics:triage:section-end:base-sync -->",
    "- **Execution:** `1790000000-12345`",
    "",
    "</dd></dl>",
    "</details>",
    "</h6>",
    "",
    ATTESTATION_FOOTER,
  ].join("\n");
}

// --- base invariant -------------------------------------------------------------------------------------------------

test("ATTESTATION_FOOTER matches the shared posting-envelope literal and VALID_ROLLUP is clean", () => {
  assert.equal(ATTESTATION_FOOTER, "> _Written by an AI agent_");
  assert.deepEqual(checkRollupBody(VALID_ROLLUP), []);
  assert.deepEqual(checkRollupBody(quietNoFindingsRollup()), []);
  assert.deepEqual(checkRollupBody(blockedRollup()), []);
});

// --- the fixtures ---------------------------------------------------------------------------------------------------

const FIXTURES = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "testing",
  "fixtures",
  "skill-rollups",
);

function fixtureNames(kind: "valid" | "invalid"): string[] {
  return readdirSync(path.join(FIXTURES, kind))
    .filter((name) => name.endsWith(".md"))
    .sort();
}

test("the fixture directories hold the 21 valid and 17 invalid rollup fixtures", () => {
  const valid = fixtureNames("valid");
  const invalid = fixtureNames("invalid");
  assert.equal(valid.length, 21);
  assert.equal(invalid.length, 17);
});

test("every valid fixture yields no message", () => {
  for (const name of fixtureNames("valid")) {
    const text = readFileSync(path.join(FIXTURES, "valid", name), "utf8");
    assert.deepEqual(checkRollupBody(text), [], name);
  }
});

test("every invalid fixture yields exactly one message, the one its first line names", () => {
  for (const name of fixtureNames("invalid")) {
    const text = readFileSync(path.join(FIXTURES, "invalid", name), "utf8");
    const normalized = text.replaceAll("\r\n", "\n");
    const cutAt = normalized.indexOf("\n");
    const first = cutAt < 0 ? normalized : normalized.slice(0, cutAt);
    const body = cutAt < 0 ? "" : normalized.slice(cutAt + 1);
    assert.ok(first.startsWith("want: "), `${name}: first line is ${first}`);
    const want = first.slice("want: ".length);
    assert.notEqual(want.trim(), "", `${name}: blank substring`);
    const msgs = checkRollupBody(body);
    assert.equal(msgs.length, 1, `${name}: ${JSON.stringify(msgs)}`);
    assert.ok(msgs[0]?.includes(want), `${name}: ${JSON.stringify(msgs)}`);
  }
});

// --- footer, drafts, emoji, execution key ---------------------------------------------------------------------------

test("footer drift, drafts marker, and emoji are rejected", () => {
  assert.deepEqual(
    checkRollupBody(
      swap(VALID_ROLLUP, ATTESTATION_FOOTER, "> _Triaged by an AI agent_"),
    ),
    ["the attestation footer is not the last line"],
  );
  assert.deepEqual(
    checkRollupBody(
      swap(
        VALID_ROLLUP,
        ATTESTATION_FOOTER,
        `## Drafted Responses\n\n${ATTESTATION_FOOTER}`,
      ),
    ),
    ["carries a drafts marker or a Drafted Responses section"],
  );
  const check = String.fromCodePoint(0x2705);
  const flag = String.fromCodePoint(0x1f1fa, 0x1f1f8);
  const keycap = String.fromCodePoint(0x31, 0xfe0f, 0x20e3);
  for (const mark of [check, flag, keycap]) {
    const msgs = checkRollupBody(
      swap(VALID_ROLLUP, "tests passed", `tests passed ${mark}`),
    );
    assert.equal(msgs.length, 1);
    assert.ok(
      msgs[0]?.startsWith("carries an emoji, which no posted body may:"),
    );
  }
});

test("execution key checks enforce position, uniqueness, and Run info echo", () => {
  const missingKey = swap(
    VALID_ROLLUP,
    "<!-- agentics:triage:execution:1790000000-12345 -->\n",
    "",
  );
  assert.deepEqual(checkRollupBody(missingKey), [
    "no execution key line directly after the rollup marker",
  ]);
  const wrongExecInRunInfo = swap(
    VALID_ROLLUP,
    "- **Execution:** `1790000000-12345`",
    "- **Execution:** `1790000000-99999`",
  );
  assert.deepEqual(checkRollupBody(wrongExecInRunInfo), [
    "Run info is missing `- **Execution:** \\`1790000000-12345\\`` matching the execution key",
  ]);
});

// --- heading and verdict strip --------------------------------------------------------------------------------------

test("heading, verdict strip grammar, author mention rule, and count cross-checks", () => {
  assert.deepEqual(
    checkRollupBody(swap(VALID_ROLLUP, "## Triage summary\n\n", "")),
    ["no `## Triage summary` heading"],
  );
  assert.deepEqual(
    checkRollupBody(
      swap(VALID_ROLLUP, "**Verdict:** 6 fixed", "**Verdict:** @jdoe 6 fixed"),
    ),
    [
      `verdict strip does not match the rollup verdict grammar: **Verdict:** @jdoe 6 fixed ${DOT} **1 needs you** ${DOT} 1 accepted | **Head:** \`a1b2c3d4\` | **Validation:** tests passed`,
      "the verdict strip must not mention an author; put the sole mention in the open alert",
    ],
  );
  // Count mismatches against table
  const wrongCounts = swap(
    VALID_ROLLUP,
    `6 fixed ${DOT} **1 needs you** ${DOT} 1 accepted`,
    `5 fixed ${DOT} **1 needs you** ${DOT} 2 accepted ${DOT} 1 dismissed`,
  );
  assert.deepEqual(checkRollupBody(wrongCounts), [
    "verdict says 5 fixed, but the table's landed Fixed cells sum to 6",
    "verdict says 2 accepted, but the table's landed Accepted cells sum to 1",
    "verdict says 1 dismissed, but the table's landed Dismissed cells sum to 0",
  ]);
  // Missing Head and Validation segments are still allowed on a valid verdict strip
  const minimalStrip = swap(
    quietNoFindingsRollup(),
    "**Verdict:** Nothing needs you | **Head:** `a1b2c3d4` | **Validation:** tests passed",
    "**Verdict:** Nothing needs you",
  );
  assert.deepEqual(checkRollupBody(minimalStrip), []);
});

// --- Tier 1: unresolved decisions alert -----------------------------------------------------------------------------

test("unresolved decisions alert presence, title, and item count match verdict", () => {
  const extraAlert = swap(
    quietNoFindingsRollup(),
    "<details>",
    `> [!IMPORTANT]\n> **Needs your decision (@jdoe)**\n>\n> 1. Stray item\n\n<details>`,
  );
  assert.deepEqual(checkRollupBody(extraAlert), [
    "unresolved decisions alert renders although nothing needs the author",
    "verdict says 0 needs you, but the unresolved decisions alert has 1 items",
  ]);

  const missingAlert = swap(
    VALID_ROLLUP,
    `> [!IMPORTANT]\n> **Needs your decision (@jdoe)**\n>\n> 1. **Important** ${DOT} [Test / Go (xcode-27, tests)](https://example.invalid/job/1) ${EM} fails non-deterministically. (\`Checks\`)\n\n`,
    "",
  );
  assert.deepEqual(checkRollupBody(missingAlert), [
    "missing `> [!IMPORTANT]` unresolved decisions alert when findings need the author",
  ]);

  const badTitle = swap(
    VALID_ROLLUP,
    "> **Needs your decision (@jdoe)**",
    "> **Needs your decision**",
  );
  assert.deepEqual(checkRollupBody(badTitle), [
    "unresolved decisions alert must lead with `> **Needs your decision (@{PR_AUTHOR})**`",
  ]);

  const extraItem = swap(
    VALID_ROLLUP,
    "fails non-deterministically. (`Checks`)",
    "fails non-deterministically. (`Checks`)\n> 2. Extra item",
  );
  assert.deepEqual(checkRollupBody(extraItem), [
    "verdict says 1 needs you, but the unresolved decisions alert has 2 items",
  ]);
});

// --- Tier 2a: Addressed findings threshold & structure --------------------------------------------------------------

test("Addressed findings drawer obeys the <= 10 open threshold and presence rules", () => {
  assert.deepEqual(checkRollupBody(sizedAddressedRollup(10, true)), []);
  assert.deepEqual(checkRollupBody(sizedAddressedRollup(11, false)), []);
  assert.deepEqual(checkRollupBody(sizedAddressedRollup(10, false)), [
    "Addressed findings with <= 10 rows must open with `<details open>`",
  ]);
  assert.deepEqual(checkRollupBody(sizedAddressedRollup(11, true)), [
    "Addressed findings with > 10 rows must be collapsed (`<details>`)",
  ]);

  // Spurious Addressed findings when no rows have addressed counts
  const spurious = swap(
    quietNoFindingsRollup(),
    "<details>\n<summary><strong>Sources",
    `<details open>\n<summary><strong>Addressed findings</strong> ${DOT} 1 fixed</summary>\n<dl><dd>\n\n| Finding | Source | Severity | Outcome |\n| :--- | :--- | :--- | :--- |\n| [X](https://example.invalid/1) | Copilot Review | Minor | Fixed ${DOT} \`11111111\` |\n\n</dd></dl>\n</details>\n\n<details>\n<summary><strong>Sources`,
  );
  assert.deepEqual(checkRollupBody(spurious), [
    "Addressed findings drawer renders although no findings were addressed",
  ]);
});

// --- Tier 2b, 2c, 3: Sources & coverage, Source details, Run info ---------------------------------------------------

test("Sources & coverage, Source details anchors, and Run info wrappers are validated", () => {
  const openSources = swap(
    VALID_ROLLUP,
    `<details>\n<summary><strong>Sources &amp; coverage</strong>`,
    `<details open>\n<summary><strong>Sources &amp; coverage</strong>`,
  );
  assert.deepEqual(checkRollupBody(openSources), [
    "`Sources &amp; coverage` drawer must be collapsed (`<details>`)",
  ]);

  const noRule = swap(VALID_ROLLUP, "---\n\n<h6>", "<h6>");
  assert.deepEqual(checkRollupBody(noRule), [
    "`Run info` drawer must be preceded by `---`",
  ]);

  const noH6 = swap(
    swap(VALID_ROLLUP, "<h6>\n<details>", "<details>"),
    "</details>\n</h6>",
    "</details>",
  );
  assert.deepEqual(checkRollupBody(noH6), [
    "`Run info` drawer must be wrapped in `<h6>` ... `</h6>`",
  ]);

  // Unclosed section anchor & inner footer in Source details
  const withBadSection = swap(
    VALID_ROLLUP,
    "\n---\n",
    "\n" +
      [
        "<details>",
        `<summary><strong>Check run details</strong> ${DOT} 1 section</summary>`,
        "<dl><dd>",
        "",
        "<!-- agentics:triage:section:checks:1 -->",
        "<details><summary>Lint (run 2026-10-02)</summary>",
        "",
        ATTESTATION_FOOTER,
        "",
        "</details>",
        "",
        "</dd></dl>",
        "</details>",
        "",
        "---",
      ].join("\n") +
      "\n",
  );
  assert.deepEqual(checkRollupBody(withBadSection), [
    "embedded source section must not carry an attestation footer",
    "unclosed section anchor: <!-- agentics:triage:section:checks:1 -->",
  ]);
});

// --- Blocked base sync & Pending Review privacy ---------------------------------------------------------------------

test("blocked base sync rejects drawers, important alert, wrong verdict, and unanchored caution", () => {
  assert.deepEqual(
    checkRollupBody(
      blockedRollup(
        "> [!IMPORTANT]\n> **Needs your decision (@jdoe)**\n>\n> 1. Stray",
      ),
    ),
    ["a blocked base sync renders no `> [!IMPORTANT]` alert"],
  );
  assert.deepEqual(
    checkRollupBody(
      blockedRollup(
        "",
        `**Verdict:** 1 fixed | **Head:** \`11111111\` | **Validation:** tests passed`,
      ),
    ),
    [
      `a blocked base sync's verdict must be \`Blocked on base sync ${DOT} **1 needs you** | **Run:** YYYY-MM-DD\``,
    ],
  );
  assert.deepEqual(
    checkRollupBody(
      swap(blockedRollup(), "> **Base sync blocked (@jdoe)**", "> **Blocked**"),
    ),
    [
      "blocked base sync caution alert must lead with `> **Base sync blocked (@{PR_AUTHOR})**`",
    ],
  );
});

test("Pending Review rejects counts, missing pinned item, and leaking into Addressed findings", () => {
  const pendingLeaked = [
    "<!-- agentics:triage:rollup -->",
    "<!-- agentics:triage:execution:1790000000-12345 -->",
    "",
    "## Triage summary",
    "",
    `**Verdict:** **1 needs you** | **Head:** \`a1b2c3d4\` | **Validation:** tests passed`,
    "",
    "> [!IMPORTANT]",
    "> **Needs your decision (@jdoe)**",
    ">",
    `> 1. **Human Feedback:** not handled ${EM} replies here need someone to approve them, and no one was present.`,
    "",
    "<details open>",
    `<summary><strong>Addressed findings</strong> ${DOT} 1 fixed</summary>`,
    "<dl><dd>",
    "",
    "| Finding | Source | Severity | Outcome |",
    "| :--- | :--- | :--- | :--- |",
    `| [Thread](https://example.invalid/r/1) | Human Feedback | Minor | Fixed ${DOT} \`a1b2c3d4\` |`,
    "",
    "</dd></dl>",
    "</details>",
    "",
    "<details>",
    `<summary><strong>Sources &amp; coverage</strong> ${DOT} 1 pending</summary>`,
    "<dl><dd>",
    "",
    "| Source | Status | Found | Fixed | Accepted | Dismissed | Needs you |",
    "| :--- | :--- | ---: | ---: | ---: | ---: | ---: |",
    `| Human Feedback | Pending Review | 1 | 1 | 0 | ${EM} | 0 |`,
    "",
    "</dd></dl>",
    "</details>",
    "",
    "---",
    "",
    "<h6>",
    "<details>",
    `<summary>Run info ${DOT} Base sync: up to date</summary>`,
    "<dl><dd>",
    "",
    "<!-- agentics:triage:section:base-sync -->",
    `- **Base sync:** Up to date ${EM} \`main\` was already an ancestor of the PR head.`,
    "<!-- agentics:triage:section-end:base-sync -->",
    "- **Execution:** `1790000000-12345`",
    "",
    "</dd></dl>",
    "</details>",
    "</h6>",
    "",
    ATTESTATION_FOOTER,
  ].join("\n");
  assert.deepEqual(checkRollupBody(pendingLeaked), [
    `a \`Pending Review\` row renders \`${EM}\` in every count cell; row "Human Feedback" has counts`,
    'pending review source "Human Feedback" must not appear in Addressed findings',
  ]);
});

// --- rollupShapeFailures & skills domain audit integration ----------------------------------------------------------

test("rollupShapeFailures skips placeholder skeletons, reads sibling examples, and enforces minimum count", async () => {
  await withSkillsRepo(async (root) => {
    writeFile(
      root,
      TEMPLATE,
      rollupMappingMD() +
        "```text\n<!-- agentics:triage:rollup -->\n<!-- agentics:triage:execution:{RUN_ID} -->\n```\n",
    );
    writeFile(
      root,
      EXAMPLES,
      [1, 2, 3].map(() => "```text\n" + VALID_ROLLUP + "\n```").join("\n\n"),
    );
    assert.deepEqual(rollupShapeFailures(root), []);

    writeFile(root, EXAMPLES, "```text\n" + VALID_ROLLUP + "\n```\n");
    assert.deepEqual(rollupShapeFailures(root), [
      {
        rule: ROLLUP_SHAPE_RULE,
        path: TEMPLATE,
        message: "found 1 rendered rollup examples, want at least 3",
      },
    ]);
  });
});

test("rollupShapeFailures propagates non-missing read errors on sibling examples file", async () => {
  await withSkillsRepo(async (root) => {
    writeFile(root, EXAMPLES, "# Examples\n");
    const boom = Object.assign(new Error("permission denied"), {
      code: "EACCES",
    });
    const original = (await import("node:fs")).readFileSync;
    await withSeams(
      {
        readFile: (file) => {
          if (file.endsWith("rollup-details-and-examples.md")) throw boom;
          return original(file, "utf8");
        },
      },
      () => {
        assert.throws(() => rollupShapeFailures(root), /EACCES/);
      },
    );
  });
});

const CONTENT_SLICE = sliceNamed("content");

const shapeFindings = (...messages: string[]): AuditResult => ({
  failures: messages.map((message) => ({
    rule: "triage-rollup-shape",
    path: "skills/triage/references/rollup-template.md",
    message,
  })),
});

const everyExample = (check: string): string[] =>
  [1, 2, 3].map((example) => `example ${example}: ${check}`);

test("triage-rollup-shape breaker triggers expected failure across slice and full audit", async () => {
  const breaker = BREAKERS["triage-rollup-shape"];
  assert.ok(breaker !== undefined);
  const expected = shapeFindings(
    `example 1: verdict strip does not match the rollup verdict grammar: **Verdict:** all done ${DOT} **1 needs you** ${DOT} 1 accepted | **Head:** \`a1b2c3d4\` | **Validation:** tests passed`,
  );
  assert.deepEqual(await auditSlice(CONTENT_SLICE, breaker), expected);
  assert.deepEqual(await auditEveryFamily(breaker), expected);
});

test("rollup examples without an execution key line", async () => {
  assert.deepEqual(
    await auditSlice(CONTENT_SLICE, (r) =>
      mutateFile(r, seeds.ROLLUP_TEMPLATE, `${seeds.EXECUTION_KEY}\n`, ""),
    ),
    shapeFindings(
      ...everyExample("no execution key line directly after the rollup marker"),
    ),
  );
});

test("rollup examples with a duplicated execution key and two link lines", async () => {
  assert.deepEqual(
    await auditSlice(
      CONTENT_SLICE,
      seeds.all(
        (r) =>
          mutateFile(
            r,
            seeds.ROLLUP_TEMPLATE,
            `${seeds.EXECUTION_KEY}\n`,
            `${seeds.EXECUTION_KEY}\n${seeds.EXECUTION_KEY}\n`,
          ),
        (r) =>
          mutateFile(
            r,
            seeds.ROLLUP_TEMPLATE,
            "- **Execution:** `1790000000-12345`",
            `- **Earlier triage pass:** [rollup of 2026-11-01](https://example.invalid/1)\n- **Earlier triage pass:** [rollup of 2026-11-04](https://example.invalid/2)\n- **Execution:** \`1790000000-12345\``,
          ),
      ),
    ),
    shapeFindings(
      "example 1: more than one execution key line",
      "example 1: more than one earlier-pass link line",
      "example 2: more than one execution key line",
      "example 2: more than one earlier-pass link line",
      "example 3: more than one execution key line",
      "example 3: more than one earlier-pass link line",
    ),
  );
});

test("references/orchestration-lifecycle.md is removed", async () => {
  assert.deepEqual(
    await auditSlice(CONTENT_SLICE, (r) =>
      remove(r, `${seeds.TRIAGE_REFS}/orchestration-lifecycle.md`),
    ),
    {
      failures: [
        {
          rule: "triage-attestation-footer",
          path: "skills/triage/references/orchestration-lifecycle.md",
          message: "emitter listed in the guard does not exist",
        },
      ],
    },
  );
});

test(
  "docs/guide is a symlink to a directory holding a trailer",
  NEEDS_SYMLINK,
  async () => {
    assert.deepEqual(
      await auditSlice(
        CONTENT_SLICE,
        seeds.all(
          seeds.put("guide-target/commits.md", "Assisted-by: Claude\n"),
          seeds.symlinked("docs/guide", "../guide-target", "dir"),
        ),
      ),
      { failures: [] },
    );
  },
);
