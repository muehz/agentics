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
    "## Triage Summary",
    "",
    "> [!TIP]",
    `> **Nothing needs you** ${DOT} no actionable findings`,
    ">",
    `> <sub>Head \`a1b2c3d4\` ${DOT} Validation: tests passed</sub>`,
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

const BLOCKED_TITLE = `> **Base sync blocked (@jdoe)** ${DOT} 1 file needs a manual merge`;
const BLOCKED_BULLET = `> - \`src/token-refresh.ts\` ${EM} both sides changed the retry logic for different reasons.`;
const BLOCKED_META = `> <sub>Head \`7c1d2e3f\` ${DOT} Base \`main\` \`e7eab7e1\`</sub>`;

/** A blocked base sync rollup with optional trailing extra block before footer. */
function blockedRollup(
  extra = "",
  parts: { title?: string; bullet?: string; meta?: string } = {},
): string {
  return [
    "<!-- agentics:triage:rollup -->",
    "<!-- agentics:triage:execution:1790000000-12345 -->",
    "",
    "## Triage Summary",
    "",
    "<!-- agentics:triage:section:base-sync -->",
    "> [!CAUTION]",
    parts.title ?? BLOCKED_TITLE,
    ">",
    "> Merging `main` into this branch could not be completed safely. Nothing was pushed.",
    ">",
    parts.bullet ?? BLOCKED_BULLET,
    ">",
    parts.meta ?? BLOCKED_META,
    "<!-- agentics:triage:section-end:base-sync -->",
    ...(extra ? ["", extra] : []),
    "",
    ATTESTATION_FOOTER,
  ].join("\n");
}

/** Builds a single-source Copilot rollup with `count` fixed rows. */
function sizedAddressedRollup(count: number): string {
  const rows = Array.from(
    { length: count },
    (_, i) =>
      `| [Fix ${i + 1}](https://example.invalid/r/${i + 1}) | Copilot Review | Minor | Fixed ${DOT} \`11111111\` |`,
  );
  return [
    "<!-- agentics:triage:rollup -->",
    "<!-- agentics:triage:execution:1790000000-12345 -->",
    "",
    "## Triage Summary",
    "",
    "> [!TIP]",
    `> **Nothing needs you** ${DOT} ${count} fixed`,
    ">",
    `> <sub>Head \`11111111\` ${DOT} Validation: tests passed</sub>`,
    "",
    `**Addressed findings** ${DOT} ${count} fixed`,
    "",
    "| Finding | Source | Severity | Outcome |",
    "| :--- | :--- | :--- | :--- |",
    ...rows,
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

test("the fixture directories hold the 22 valid and 25 invalid rollup fixtures", () => {
  const valid = fixtureNames("valid");
  const invalid = fixtureNames("invalid");
  assert.equal(valid.length, 22);
  assert.equal(invalid.length, 25);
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

// --- heading and status banner ----------------------------------------------------------------------------------

const IMPORTANT_BANNER = [
  "> [!IMPORTANT]",
  `> **1 needs your decision (@jdoe)** ${DOT} 6 fixed ${DOT} 1 accepted`,
  ">",
  `> 1. **Important** ${DOT} [Test / Go (xcode-27, tests)](https://example.invalid/job/1) ${EM} fails non-deterministically. (\`Checks\`)`,
  ">",
  `> <sub>Head \`a1b2c3d4\` ${DOT} Validation: tests passed</sub>`,
].join("\n");

const BANNER_TITLE = `> **1 needs your decision (@jdoe)** ${DOT} 6 fixed ${DOT} 1 accepted`;

test("heading, banner grammar, and count cross-checks", () => {
  assert.deepEqual(
    checkRollupBody(swap(VALID_ROLLUP, "## Triage Summary\n\n", "")),
    ["no `## Triage Summary` heading"],
  );
  // The retired heading no longer satisfies the rule.
  assert.deepEqual(
    checkRollupBody(
      swap(VALID_ROLLUP, "## Triage Summary", "## agentics:triage summary"),
    ),
    ["no `## Triage Summary` heading"],
  );
  // Count mismatches against table
  const wrongCounts = swap(
    VALID_ROLLUP,
    `6 fixed ${DOT} 1 accepted\n>`,
    `5 fixed ${DOT} 2 accepted ${DOT} 1 dismissed\n>`,
  );
  assert.deepEqual(checkRollupBody(wrongCounts), [
    "status banner says 5 fixed, but the table's landed Fixed cells sum to 6",
    "status banner says 2 accepted, but the table's landed Accepted cells sum to 1",
    "status banner says 1 dismissed, but the table's landed Dismissed cells sum to 0",
  ]);
  // Validation is optional on the meta line; Head is not.
  assert.deepEqual(
    checkRollupBody(
      swap(
        quietNoFindingsRollup(),
        ` ${DOT} Validation: tests passed</sub>`,
        "</sub>",
      ),
    ),
    [],
  );
  assert.deepEqual(
    checkRollupBody(
      swap(
        VALID_ROLLUP,
        `> <sub>Head \`a1b2c3d4\` ${DOT} Validation: tests passed</sub>`,
        "> <sub>Validation: tests passed</sub>",
      ),
    ),
    [
      "status banner must end with a `> <sub>Head `{SHA}`` line (Validation optional)",
    ],
  );
});

test("banner title grammar: singular and plural, the zero-findings phrase, and count order", () => {
  const grammar = (title: string): string =>
    `status banner title does not match the rollup banner grammar: ${title}`;
  // One decision reads "needs", several read "need".
  assert.deepEqual(
    checkRollupBody(swap(VALID_ROLLUP, "**1 needs your", "**1 need your")),
    [grammar(BANNER_TITLE.replace("1 needs your", "1 need your"))],
  );
  const twoDecisions = swap(
    swap(VALID_ROLLUP, "**1 needs your", "**2 need your"),
    "fails non-deterministically. (`Checks`)",
    "fails non-deterministically. (`Checks`)\n> 2. Second",
  );
  assert.deepEqual(checkRollupBody(twoDecisions), [
    "status banner says 2 needs you, but the table implies 1",
  ]);
  assert.deepEqual(
    checkRollupBody(swap(twoDecisions, "**2 need your", "**2 needs your")),
    [grammar(BANNER_TITLE.replace("1 needs your", "2 needs your"))],
  );
  // The phrase belongs to a banner with nothing to count and no decision.
  assert.deepEqual(
    checkRollupBody(
      swap(
        quietNoFindingsRollup(),
        `no actionable findings`,
        `no actionable findings ${DOT} 1 fixed`,
      ),
    ),
    [
      grammar(
        `> **Nothing needs you** ${DOT} no actionable findings ${DOT} 1 fixed`,
      ),
    ],
  );
  assert.deepEqual(
    checkRollupBody(
      swap(quietNoFindingsRollup(), ` ${DOT} no actionable findings`, ""),
    ),
    [grammar("> **Nothing needs you**")],
  );
  assert.deepEqual(
    checkRollupBody(
      swap(
        VALID_ROLLUP,
        `6 fixed ${DOT} 1 accepted\n>`,
        `no actionable findings\n>`,
      ),
    ),
    [
      grammar(
        `> **1 needs your decision (@jdoe)** ${DOT} no actionable findings`,
      ),
    ],
  );
  // Counts keep their order and are at least 1.
  assert.deepEqual(
    checkRollupBody(
      swap(
        VALID_ROLLUP,
        `6 fixed ${DOT} 1 accepted\n>`,
        `1 accepted ${DOT} 6 fixed\n>`,
      ),
    ),
    [
      grammar(
        `> **1 needs your decision (@jdoe)** ${DOT} 1 accepted ${DOT} 6 fixed`,
      ),
    ],
  );
  assert.deepEqual(
    checkRollupBody(
      swap(
        VALID_ROLLUP,
        `6 fixed ${DOT} 1 accepted\n>`,
        `0 fixed ${DOT} 1 accepted\n>`,
      ),
    ),
    [
      grammar(
        `> **1 needs your decision (@jdoe)** ${DOT} 0 fixed ${DOT} 1 accepted`,
      ),
    ],
  );
});

// --- Tier 1: the status banner ---------------------------------------------------------------------------------------

test("status banner type, position, mention, and item count match the table", () => {
  // A green banner cannot hide a decision the table still holds.
  const tipHidesDecision = swap(
    VALID_ROLLUP,
    IMPORTANT_BANNER,
    [
      "> [!TIP]",
      `> **Nothing needs you** ${DOT} 6 fixed ${DOT} 1 accepted`,
      ">",
      `> <sub>Head \`a1b2c3d4\` ${DOT} Validation: tests passed</sub>`,
    ].join("\n"),
  );
  assert.deepEqual(checkRollupBody(tipHidesDecision), [
    "status banner says 0 needs you, but the table implies 1",
  ]);

  // A green banner names no one.
  assert.deepEqual(
    checkRollupBody(
      swap(
        quietNoFindingsRollup(),
        `Validation: tests passed</sub>`,
        `Validation: tests passed, ping @jdoe</sub>`,
      ),
    ),
    [
      "a `> [!TIP]` banner must not mention an author; only a banner that needs the author names them",
    ],
  );

  // A decision listed under a banner that says nothing needs the author.
  assert.deepEqual(
    checkRollupBody(
      swap(
        quietNoFindingsRollup(),
        "\n> <sub>Head",
        "\n> 1. Stray item\n>\n> <sub>Head",
      ),
    ),
    ["status banner says 0 needs you, but it lists 1 decisions"],
  );

  // The banner opens the comment.
  assert.deepEqual(
    checkRollupBody(
      swap(
        VALID_ROLLUP,
        "## Triage Summary\n\n",
        "## Triage Summary\n\nTriage finished.\n\n",
      ),
    ),
    ["the status banner must directly follow the heading"],
  );
  assert.deepEqual(
    checkRollupBody(swap(VALID_ROLLUP, IMPORTANT_BANNER + "\n\n", "")),
    [
      "no status banner: the heading is followed by a `> [!TIP]`, `> [!IMPORTANT]` or `> [!CAUTION]` alert",
    ],
  );

  // Item count, title mention, and a second banner.
  assert.deepEqual(
    checkRollupBody(
      swap(
        VALID_ROLLUP,
        "fails non-deterministically. (`Checks`)",
        "fails non-deterministically. (`Checks`)\n> 2. Extra item",
      ),
    ),
    ["status banner says 1 needs you, but it lists 2 decisions"],
  );
  assert.deepEqual(
    checkRollupBody(
      swap(
        VALID_ROLLUP,
        "**1 needs your decision (@jdoe)**",
        "**1 needs your decision**",
      ),
    ),
    [
      `status banner title does not match the rollup banner grammar: > **1 needs your decision** ${DOT} 6 fixed ${DOT} 1 accepted`,
    ],
  );
  assert.deepEqual(
    checkRollupBody(
      swap(
        VALID_ROLLUP,
        "\n\n**Addressed findings**",
        "\n\n> [!TIP]\n> **Nothing needs you** \n\n**Addressed findings**",
      ),
    ),
    ["more than one status banner"],
  );
});

// --- Tier 2a: Addressed findings threshold & structure --------------------------------------------------------------

test("Addressed findings stays visible at any size and renders only when findings were addressed", () => {
  const heading = `**Addressed findings** ${DOT} 11 fixed`;
  const body = sizedAddressedRollup(11);
  assert.deepEqual(checkRollupBody(body), []);

  const hidden =
    "Addressed findings must stay visible, outside every `<details>` drawer and `<dl><dd>` indent";
  // The retired drawer form, an unrelated drawer around the bold line, and a bare indent each hide or shift the table.
  for (const [from, to] of [
    [
      heading,
      `<details open>\n<summary><strong>Addressed findings</strong> ${DOT} 11 fixed</summary>`,
    ],
    [heading, `<details>\n<summary>More</summary>\n\n${heading}`],
    [heading, `<dl><dd>\n\n${heading}`],
  ] as const)
    assert.deepEqual(checkRollupBody(swap(body, from, to)), [hidden], to);

  assert.deepEqual(
    checkRollupBody(swap(body, `${heading}\n\n`, `${heading}\n`)),
    ["Addressed findings needs a blank line and then its `| Finding |` table"],
  );

  // Spurious Addressed findings when no rows have addressed counts
  const spurious = swap(
    quietNoFindingsRollup(),
    "<details>\n<summary><strong>Sources",
    `**Addressed findings** ${DOT} 1 fixed\n\n| Finding | Source | Severity | Outcome |\n| :--- | :--- | :--- | :--- |\n| [X](https://example.invalid/1) | Copilot Review | Minor | Fixed ${DOT} \`11111111\` |\n\n<details>\n<summary><strong>Sources`,
  );
  assert.deepEqual(checkRollupBody(spurious), [
    "Addressed findings table renders although no findings were addressed",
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

test("blocked base sync rejects other banners, drawers, a thin caution alert, and an unanchored one", () => {
  assert.deepEqual(
    checkRollupBody(
      blockedRollup(
        `> [!IMPORTANT]\n> **1 needs your decision (@jdoe)**\n>\n> 1. Stray`,
      ),
    ),
    ["a blocked base sync renders no `> [!IMPORTANT]` alert"],
  );
  assert.deepEqual(
    checkRollupBody(blockedRollup("> [!TIP]\n> **Nothing needs you**")),
    ["a blocked base sync renders no `> [!TIP]` alert"],
  );
  // The title names what blocked the merge after the separator.
  assert.deepEqual(
    checkRollupBody(
      blockedRollup("", { title: "> **Base sync blocked (@jdoe)**" }),
    ),
    [
      `blocked base sync caution alert must lead with \`> **Base sync blocked (@{PR_AUTHOR})** ${DOT} {BLOCK_SUMMARY}\``,
    ],
  );
  assert.deepEqual(
    checkRollupBody(blockedRollup("", { title: "> **Blocked**" })),
    [
      `blocked base sync caution alert must lead with \`> **Base sync blocked (@{PR_AUTHOR})** ${DOT} {BLOCK_SUMMARY}\``,
    ],
  );
  // The caution alert names a file or a cause, and the commits it started from.
  assert.deepEqual(
    checkRollupBody(blockedRollup("", { bullet: "> A conflict stopped it." })),
    [
      "a blocked base sync's caution alert names no file or cause; add a `> - ` bullet",
    ],
  );
  assert.deepEqual(
    checkRollupBody(blockedRollup("", { meta: `> <sub>Run 2026-10-02</sub>` })),
    [
      "a blocked base sync's caution alert must end with `> <sub>Head `{SHA}` ${DOT} Base `{BRANCH}` `{SHA}`</sub>`".replace(
        "${DOT}",
        DOT,
      ),
    ],
  );
  assert.deepEqual(
    checkRollupBody(
      swap(blockedRollup(), "<!-- agentics:triage:section:base-sync -->\n", ""),
    ),
    [
      "no base sync block: a blocked rollup wraps its caution alert in <!-- agentics:triage:section:base-sync -->",
    ],
  );
});

test("a blocked title states a file count or the non-file failure", () => {
  const titled = (summary: string): string[] =>
    checkRollupBody(
      blockedRollup("", {
        title: `> **Base sync blocked (@jdoe)** ${DOT} ${summary}`,
      }),
    );
  for (const summary of [
    "2 files need a manual merge",
    "10 files need a manual merge",
    "the merge could not be completed",
  ])
    assert.deepEqual(titled(summary), [], summary);
  for (const summary of [
    "all done",
    "0 files need a manual merge",
    "1 files need a manual merge",
    "2 file needs a manual merge",
    "1 file needs a manual merge, all done",
    "the merge could not be completed, all done",
  ])
    assert.deepEqual(
      titled(summary),
      [
        `blocked base sync caution alert must lead with \`> **Base sync blocked (@{PR_AUTHOR})** ${DOT} {BLOCK_SUMMARY}\``,
      ],
      summary,
    );
});

test("a repeated status banner of one type is rejected", () => {
  const tip = [
    "> [!TIP]",
    `> **Nothing needs you** ${DOT} no actionable findings`,
    ">",
    `> <sub>Head \`a1b2c3d4\` ${DOT} Validation: tests passed</sub>`,
  ].join("\n");
  const caution = ["> [!CAUTION]", BLOCKED_TITLE, ">", BLOCKED_META].join("\n");
  const repeated: ReadonlyArray<[string, string]> = [
    ["TIP", swap(quietNoFindingsRollup(), tip, `${tip}\n\n${tip}`)],
    [
      "IMPORTANT",
      swap(
        VALID_ROLLUP,
        IMPORTANT_BANNER,
        `${IMPORTANT_BANNER}\n\n${IMPORTANT_BANNER}`,
      ),
    ],
    ["CAUTION", blockedRollup(caution)],
  ];
  for (const [kind, body] of repeated)
    assert.deepEqual(
      checkRollupBody(body),
      ["more than one status banner"],
      kind,
    );
});

test("only blank lines may sit between a blocked sync's anchor and its banner", () => {
  const anchored = "<!-- agentics:triage:section:base-sync -->\n";
  assert.deepEqual(
    checkRollupBody(swap(blockedRollup(), anchored, `${anchored}\n`)),
    [],
  );
  assert.deepEqual(
    checkRollupBody(
      swap(blockedRollup(), anchored, `${anchored}Triage stopped.\n\n`),
    ),
    ["the status banner must directly follow the heading"],
  );
});

test("Pending Review rejects counts, missing pinned item, and leaking into Addressed findings", () => {
  const pendingLeaked = [
    "<!-- agentics:triage:rollup -->",
    "<!-- agentics:triage:execution:1790000000-12345 -->",
    "",
    "## Triage Summary",
    "",
    "> [!IMPORTANT]",
    "> **1 needs your decision (@jdoe)**",
    ">",
    `> 1. **Human Feedback:** not handled ${EM} replies here need someone to approve them, and no one was present.`,
    ">",
    `> <sub>Head \`a1b2c3d4\` ${DOT} Validation: tests passed</sub>`,
    "",
    `**Addressed findings** ${DOT} 1 fixed`,
    "",
    "| Finding | Source | Severity | Outcome |",
    "| :--- | :--- | :--- | :--- |",
    `| [Thread](https://example.invalid/r/1) | Human Feedback | Minor | Fixed ${DOT} \`a1b2c3d4\` |`,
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
    `example 1: status banner title does not match the rollup banner grammar: > **1 needs your decision (@jdoe)** ${DOT} all done ${DOT} 1 accepted`,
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
