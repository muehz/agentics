import { strict as assert } from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile as readNodeFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Config } from "../cycle/config.ts";
import { PreflightError } from "../cycle/preflight.ts";
import { openRoot } from "../storage/root.ts";
import { readFile } from "./queries.ts";
import { parseSelection, preflight, preflightFleet } from "./preflight.ts";
import { readRoster, type RosterEntry } from "./roster.ts";
import {
  agenticsCheckout,
  needsAgenticsCheckout,
} from "../testing/agentics.ts";

// One repository is shared by every case that only reads it; a case that has
// to change the repository gets its own small one, because each rooted
// operation is slow on Windows.

const skillText = (name: string) =>
  `---\nname: ${name}\ndescription: |\n  First line\n  Full second line\n---\nname: body-decoy\n`;

function bank(): string {
  const queries = Array.from({ length: 20 }, (_, i) => ({
    id: `q-${String(i).padStart(2, "0")}`,
    query: `Synthetic request ${i}`,
    should_trigger: i % 2 === 0,
    split: i >= 12 ? "holdout" : "development",
  }));
  return JSON.stringify({ version: 1, queries });
}

async function writeSkill(repo: string, name: string, text: string) {
  await mkdir(path.join(repo, "skills", name), { recursive: true });
  await writeFile(path.join(repo, "skills", name, "SKILL.md"), text);
}

async function writeBank(repo: string, skill: string, text: string) {
  await mkdir(path.join(repo, ".github", "evals", "skills"), {
    recursive: true,
  });
  await writeFile(
    path.join(repo, ".github", "evals", "skills", `${skill}.trigger.json`),
    text,
  );
}

let scratch: string;
let shared: string;
let emptyOutput: string;
let counter = 0;

const outputFor = () => path.join(scratch, `out-${counter++}`, "out");

function configFor(repoRoot: string, overrides: Partial<Config> = {}): Config {
  return {
    repoRoot,
    skill: "fixture",
    providers: [{ name: "codex", model: "fake" }],
    outputDir: outputFor(),
    timeout: 1_000_000_000n,
    baseline: "",
    baselineSet: false,
    ref: "",
    outputDefaulted: false,
    ...overrides,
  };
}

before(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "agentics-trigger-preflight-"));
  shared = path.join(scratch, "shared");
  for (const name of ["fixture", "sibling"])
    await writeSkill(shared, name, skillText(name));
  await writeBank(shared, "fixture", bank());
  await writeBank(shared, "ghost", bank());
  await writeBank(shared, "bad", "{");
  emptyOutput = path.join(scratch, "empty-output");
  await mkdir(emptyOutput);
});

after(async () => {
  await rm(scratch, { recursive: true, force: true });
});

const message = (thrown: unknown): string => {
  assert.ok(thrown instanceof Error, String(thrown));
  return thrown.message;
};

/** Asserts the exact refusal text and that the output was not created. */
async function refuses(config: Config, text: string): Promise<void> {
  await assert.rejects(preflight(config), (thrown: unknown) => {
    assert.equal(message(thrown), text);
    assert.equal(thrown instanceof PreflightError, false);
    return true;
  });
  assert.equal(existsSync(config.outputDir), false);
}

// Reading the real roster costs about ten seconds per bank on Windows, so the
// full sweep there is opt-in.
const slowOnly =
  process.platform === "win32" && process.env.AGENTICS_EVALS_SLOW !== "1"
    ? "reading the real roster is slow on Windows; set AGENTICS_EVALS_SLOW=1"
    : false;

const incomplete = "trigger configuration is incomplete";
const invalidProvider = "invalid trigger provider configuration";
const absentFromRoster = "target skill is absent from roster";

test("fleet snapshots exact roster matches in roster order and keeps original positions on either split", async () => {
  const repo = path.join(scratch, "fleet");
  await writeSkill(repo, "a", skillText("zeta"));
  await writeSkill(repo, "b", skillText("missing"));
  await writeSkill(repo, "c", skillText("destination"));
  await writeSkill(repo, "d", skillText("alpha"));
  await writeBank(repo, "Destination", "{");
  await writeBank(repo, "unrelated", "{");
  const queries = Array.from({ length: 20 }, (_, i) => ({
    id: `q${i}`,
    query: `Synthetic request ${i}`,
    should_trigger: i % 2 === 0,
    split: i % 5 < 2 ? "holdout" : "development",
  }));
  const text = JSON.stringify(queries);
  const alpha = queries.map((query) => ({
    ...query,
    query: `Another request ${query.id}`,
    should_trigger: !query.should_trigger,
  }));
  await writeBank(
    repo,
    "alpha",
    JSON.stringify({ version: 2, queries: alpha }),
  );
  await writeBank(
    repo,
    "zeta",
    `{"version":9223372036854775807,"queries":${text}}`,
  );

  for (const [split, positions] of [
    ["development", [3, 4, 5, 8, 9, 10, 13, 14, 15, 18, 19, 20]],
    ["holdout", [1, 2, 6, 7, 11, 12, 16, 17]],
  ] as const) {
    const config = configFor(repo, { skill: "" });
    const plan = await preflightFleet(config, split);
    assert.deepEqual(
      plan.roster.map(({ name }) => name),
      ["zeta", "missing", "destination", "alpha"],
    );
    assert.equal(
      parseSelection(Buffer.from("destination"), plan.roster),
      "destination",
    );
    assert.equal(plan.config, config);
    assert.equal(plan.providers, config.providers);
    assert.equal(plan.split, split);
    assert.deepEqual(plan.missingBanks, ["missing", "destination"]);
    const selected = positions.map((position) => ({
      position,
      id: `q${position - 1}`,
      query: `Synthetic request ${position - 1}`,
      shouldTrigger: position % 2 === 1,
      split,
    }));
    assert.deepEqual(plan.banks, [
      { skill: "zeta", version: 9223372036854775807n, queries: selected },
      {
        skill: "alpha",
        version: 2n,
        queries: selected.map((query) => ({
          ...query,
          query: `Another request ${query.id}`,
          shouldTrigger: query.position % 2 === 0,
        })),
      },
    ]);
    assert.equal(existsSync(config.outputDir), false);
  }
});

async function fleetRefuses(
  repo: string,
  reason: RegExp,
  overrides: Partial<Config> = {},
) {
  const config = configFor(repo, { skill: "", ...overrides });
  await assert.rejects(preflightFleet(config, "development"), reason);
  assert.equal(existsSync(config.outputDir), false);
}

test("fleet refuses an absent bank directory or no matching banks", async () => {
  const repo = path.join(scratch, "fleet-empty");
  await writeSkill(repo, "fixture", skillText("fixture"));
  await fleetRefuses(
    repo,
    /no matching trigger banks in \.github\/evals\/skills/,
  );
  await writeBank(repo, "unrelated", bank());
  await fleetRefuses(
    repo,
    /no matching trigger banks in \.github\/evals\/skills/,
  );
});

test("fleet names an unreadable bank directory", async () => {
  const repo = path.join(scratch, "fleet-unreadable");
  await writeSkill(repo, "fixture", skillText("fixture"));
  await mkdir(path.join(repo, ".github", "evals"), { recursive: true });
  await writeFile(path.join(repo, ".github", "evals", "skills"), "");
  await fleetRefuses(repo, /cannot read \.github\/evals\/skills/);
});

for (const name of ["NONE", "\\u0085destination", "destination "]) {
  test(`fleet refuses ambiguous destination "${name}" without a bank`, async () => {
    const repo = path.join(scratch, `fleet-ambiguous-${counter++}`);
    await writeSkill(repo, "fixture", skillText("fixture"));
    await writeBank(repo, "fixture", bank());
    await writeSkill(repo, "other", skillText(`"${name}"`));
    await fleetRefuses(repo, /ambiguous roster name .*?(NONE|destination)/);
  });
}

test("fleet validates every matched owner before reading its bank", async () => {
  const repo = path.join(scratch, "fleet-owner");
  await writeSkill(repo, "other", skillText("invalid.name"));
  await writeBank(repo, "invalid.name", "{");
  await fleetRefuses(repo, /unsafe skill identifier "invalid\.name"/);
});

test("fleet refuses a present non-file even after a valid bank", async () => {
  const repo = path.join(scratch, "fleet-broken");
  await writeSkill(repo, "fixture", skillText("fixture"));
  await writeBank(repo, "fixture", bank());
  await writeSkill(repo, "other", skillText("other"));
  await mkdir(
    path.join(repo, ".github", "evals", "skills", "other.trigger.json"),
  );
  await fleetRefuses(repo, /evals\/skills\/other\.trigger\.json:/);
});

test("fleet never counts a broken matched link as a missing bank", async (t) => {
  const repo = path.join(scratch, "fleet-link");
  await writeSkill(repo, "fixture", skillText("fixture"));
  await writeBank(repo, "fixture", bank());
  await writeSkill(repo, "other", skillText("other"));
  try {
    await symlink(
      "absent.json",
      path.join(repo, ".github", "evals", "skills", "other.trigger.json"),
      "file",
    );
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "EPERM") throw cause;
    t.skip("symbolic links are unavailable");
    return;
  }
  await fleetRefuses(repo, /evals\/skills\/other\.trigger\.json:/);
});

test("fleet validates the second bank's unselected split and names its file", async () => {
  const repo = path.join(scratch, "fleet-invalid");
  await writeSkill(repo, "fixture", skillText("fixture"));
  await writeBank(repo, "fixture", bank());
  await writeSkill(repo, "other", skillText("other"));
  await writeBank(repo, "other", bank().replace("q-19", "q-00"));
  await fleetRefuses(
    repo,
    /evals\/skills\/other\.trigger\.json: trigger query 20 has an invalid or duplicate ID/,
  );
});

test("fleet checks configuration, provider selection and output without creating evidence", async () => {
  await fleetRefuses(shared, /trigger configuration is incomplete/, {
    timeout: 0n,
  });
  const lane = { name: "codex", model: "fixture" };
  await fleetRefuses(shared, /invalid trigger provider configuration/, {
    providers: [lane, lane],
  });
  const config = configFor(shared, { skill: "", outputDir: shared });
  await assert.rejects(
    preflightFleet(config, "development"),
    /cycle output must be absent or empty/,
  );
});

// oracle: TestTriggerPreflight (valid)
test("preflight returns the plan and leaves the output absent", async () => {
  const config = configFor(shared);
  const plan = await preflight(config);
  assert.equal(plan.config, config);
  assert.equal(plan.providers, config.providers);
  assert.equal(plan.roster.length, 2);
  assert.deepEqual(
    plan.roster.map((entry) => entry.name),
    ["fixture", "sibling"],
  );
  assert.equal(plan.roster[0]!.description, "First line\nFull second line\n");
  assert.equal(plan.queries.version, 1n);
  assert.equal(plan.queries.queries.length, 20);
  assert.equal(plan.queries.queries[12]!.split, "holdout");
  assert.equal(existsSync(config.outputDir), false);
  assert.equal(existsSync(path.dirname(config.outputDir)), false);
});

test("preflight takes only the configuration, so it can start nothing", () => {
  assert.equal(preflight.length, 1);
});

test("preflight accepts an empty output directory and leaves it empty", async () => {
  const plan = await preflight(configFor(shared, { outputDir: emptyOutput }));
  assert.equal(plan.config.outputDir, emptyOutput);
  assert.deepEqual(await readdir(emptyOutput), []);
});

test("preflight does not treat a byte order mark as a blank model", async () => {
  const providers = [{ name: "claude", model: "\ufeff" }];
  const plan = await preflight(configFor(shared, { providers }));
  assert.deepEqual(plan.providers, providers);
});

test("preflight accepts the three provider names once each", async () => {
  const providers = [
    { name: "claude", model: "m" },
    { name: "codex", model: "m" },
    { name: "copilot", model: "m" },
  ];
  const plan = await preflight(configFor(shared, { providers }));
  assert.deepEqual(plan.providers, providers);
});

test("negative: skill name is validated first", async () => {
  await refuses(
    configFor(shared, { skill: "../x", repoRoot: "" }),
    `unsafe skill identifier "../x": use one directory name with letters, digits, '-' or '_'`,
  );
});

const incompleteCases: [string, Partial<Config>][] = [
  ["repoRoot is blank", { repoRoot: "" }],
  ["outputDir is blank", { outputDir: "" }],
  ["timeout is zero", { timeout: 0n }],
  ["timeout is negative", { timeout: -1n }],
  ["there is no provider", { providers: [] }],
];
for (const [label, overrides] of incompleteCases) {
  test(`negative: incomplete configuration, ${label}`, async () => {
    const config = configFor(shared, overrides);
    await assert.rejects(preflight(config), (thrown: unknown) => {
      assert.equal(message(thrown), incomplete);
      return true;
    });
    if (config.outputDir !== "")
      assert.equal(existsSync(config.outputDir), false);
  });
}

// oracle: TestTriggerPreflightBoundaries (nonempty-output)
test("negative: output must be empty, and is checked before the bank is read", async () => {
  const out = path.join(scratch, "busy-output");
  await mkdir(out);
  await writeFile(path.join(out, "existing"), "preserve");
  const config = configFor(shared, { skill: "nobank", outputDir: out });
  await assert.rejects(preflight(config), (thrown: unknown) => {
    assert.equal(
      message(thrown),
      `cycle output must be absent or empty: ${out}`,
    );
    return true;
  });
  assert.equal(
    await readNodeFile(path.join(out, "existing"), "utf8"),
    "preserve",
  );
  assert.deepEqual(await readdir(out), ["existing"]);
});

test("negative: a missing repository root is refused with the open error", async () => {
  const repo = path.join(scratch, "no-such-repository");
  const text =
    process.platform === "win32"
      ? "The system cannot find the file specified."
      : "no such file or directory";
  const config = configFor(repo);
  await assert.rejects(preflight(config), (thrown: unknown) => {
    const actual = message(thrown);
    assert.ok(actual.startsWith(`open ${repo}: `), actual);
    assert.ok(actual.endsWith(text), actual);
    return true;
  });
  assert.equal(existsSync(config.outputDir), false);
});

test("negative: a missing query bank gives the bank reader's error", async () => {
  const root = await openRoot(shared);
  let expected: string;
  try {
    expected = await readFile(
      root,
      ".github/evals/skills/nobank.trigger.json",
    ).then(() => assert.fail("the bank is absent"), message);
  } finally {
    await root.close();
  }
  assert.ok(
    expected.startsWith(".github/evals/skills/nobank.trigger.json: "),
    expected,
  );
  await refuses(configFor(shared, { skill: "nobank" }), expected);
});

// oracle: TestTriggerPreflightBoundaries (malformed-json)
// oracle: TestTriggerPreflight (an invalid set creates no output)
test("negative: a malformed query bank gives the decoder's text", async () => {
  const rows: { name: string; error: string }[] = JSON.parse(
    readFileSync(
      new URL("./fixtures/decoder-errors.json", import.meta.url),
      "utf8",
    ),
  );
  const truncated = rows.find((row) => row.name === "open-brace");
  assert.ok(truncated);
  assert.equal(truncated.error, "invalid trigger query JSON: unexpected EOF");
  await refuses(configFor(shared, { skill: "bad" }), truncated.error);
});

test("negative: a missing skills directory gives the roster reader's error", async () => {
  const repo = path.join(scratch, "no-skills");
  await writeBank(repo, "fixture", bank());
  const root = await openRoot(repo);
  let expected: string;
  try {
    expected = await readRoster(root).then(
      () => assert.fail("the skills directory is absent"),
      message,
    );
  } finally {
    await root.close();
  }
  assert.notEqual(expected, absentFromRoster);
  await refuses(configFor(repo), expected);
});

test("negative: the target skill must be in the roster", async () => {
  await refuses(configFor(shared, { skill: "ghost" }), absentFromRoster);
});

test("negative: the roster is checked before the providers", async () => {
  await refuses(
    configFor(shared, {
      skill: "ghost",
      providers: [{ name: "gemini", model: "m" }],
    }),
    absentFromRoster,
  );
});

for (const [label, providers] of [
  [
    "repeated provider",
    [
      { name: "claude", model: "m" },
      { name: "claude", model: "m" },
    ],
  ],
  ["unknown name", [{ name: "gemini", model: "m" }]],
  ["wrong case", [{ name: "Claude", model: "m" }]],
  ["blank name", [{ name: "", model: "m" }]],
  ["empty model", [{ name: "claude", model: "" }]],
  ["blank model", [{ name: "claude", model: "  " }]],
  ["ideographic space model", [{ name: "claude", model: "\u3000" }]],
  ["next line model", [{ name: "claude", model: "\u0085" }]],
  [
    "bad provider after a good one",
    [
      { name: "claude", model: "m" },
      { name: "codex", model: "" },
    ],
  ],
] as const) {
  test(`negative: ${label} is refused`, async () => {
    await refuses(
      configFor(shared, { providers: providers.map((p) => ({ ...p })) }),
      invalidProvider,
    );
  });
}

// oracle: TestTriggerPreflightBoundaries (external-query)
test("negative: a query bank that links outside the repository is refused", async (t) => {
  const repo = path.join(scratch, "linked-bank");
  const outside = path.join(scratch, "outside-bank.json");
  await writeFile(outside, bank());
  await mkdir(path.join(repo, ".github", "evals", "skills"), {
    recursive: true,
  });
  await writeSkill(repo, "fixture", skillText("fixture"));
  try {
    await symlink(
      outside,
      path.join(repo, ".github", "evals", "skills", "fixture.trigger.json"),
    );
  } catch {
    t.skip("symbolic links are unavailable");
    return;
  }
  await assert.rejects(preflight(configFor(repo)), (thrown: unknown) => {
    assert.ok(
      message(thrown).startsWith(".github/evals/skills/fixture.trigger.json: "),
    );
    return true;
  });
});

// oracle: TestTriggerPreflightBoundaries (external-roster)
test("negative: a SKILL.md that links outside the repository is refused", async (t) => {
  const repo = path.join(scratch, "linked-skill");
  const outside = path.join(scratch, "outside-skill.md");
  await writeFile(outside, skillText("sibling"));
  await writeSkill(repo, "fixture", skillText("fixture"));
  await mkdir(path.join(repo, "skills", "sibling"), { recursive: true });
  try {
    await symlink(outside, path.join(repo, "skills", "sibling", "SKILL.md"));
  } catch {
    t.skip("symbolic links are unavailable");
    return;
  }
  await writeBank(repo, "fixture", bank());
  await assert.rejects(preflight(configFor(repo)), (thrown: unknown) => {
    const native =
      process.platform === "win32"
        ? "skills\\sibling\\SKILL.md"
        : "skills/sibling/SKILL.md";
    assert.equal(
      message(thrown),
      `skills/sibling/SKILL.md: openat ${native}: path escapes from parent`,
    );
    return true;
  });
});

// oracle: TestTriggerPreflightBoundaries (missing-sibling-description, trailing-yaml)
test("negative: a sibling without a frontmatter description or with a second document is refused", async () => {
  for (const [label, text, expected] of [
    [
      "missing-sibling-description",
      "---\nname: sibling\n---\ndescription: body decoy\n",
      "skills/sibling/SKILL.md: missing or duplicate roster identity",
    ],
    [
      "trailing-yaml",
      "---\nname: sibling\n...\ndescription: outside mapping\n---\n",
      "skills/sibling/SKILL.md: frontmatter must contain one document",
    ],
  ] as const) {
    const repo = path.join(scratch, label);
    await writeSkill(repo, "fixture", skillText("fixture"));
    await writeSkill(repo, "sibling", text);
    await writeBank(repo, "fixture", bank());
    await refuses(configFor(repo), expected);
  }
});

// oracle: TestTriggerBanksParse
test(
  "every committed query bank passes preflight against the repository",
  { skip: needsAgenticsCheckout || slowOnly },
  async () => {
    const repo = agenticsCheckout!;
    const skills = path.join(repo, ".github", "evals", "skills");
    const names = (await readdir(skills))
      .filter((name) => name.endsWith(".trigger.json"))
      .map((name) => name.slice(0, -".trigger.json".length));
    assert.ok(names.length > 0);
    for (const skill of names) {
      const plan = await preflight(configFor(repo, { skill }));
      assert.ok(
        plan.roster.some((entry) => entry.name === skill),
        skill,
      );
      assert.ok(plan.queries.queries.length > 0, skill);
    }
  },
);

const roster: RosterEntry[] = [
  { name: "fixture", description: "" },
  { name: "sibling", description: "" },
];
const selection = (text: string) => parseSelection(Buffer.from(text), roster);
const expectedSelection = "expected exactly one roster skill name or NONE";

function rejectsSelection(data: Uint8Array, list: RosterEntry[] = roster) {
  assert.throws(
    () => parseSelection(data, list),
    (thrown: unknown) => {
      assert.equal(message(thrown), expectedSelection);
      return true;
    },
  );
}

// oracle: TestTriggerSelectionStrict (accepted selections)
test("parseSelection trims whitespace and accepts a roster name or NONE", () => {
  assert.equal(selection("  fixture\n"), "fixture");
  assert.equal(selection("sibling\n"), "sibling");
  assert.equal(selection("NONE\n"), "NONE");
  assert.equal(selection("NONE"), "NONE");
});

test("parseSelection trims the Go space set, U+0085 included", () => {
  assert.equal(selection("\u0085sibling\u0085"), "sibling");
});

test("negative: parseSelection does not trim a byte order mark", () => {
  rejectsSelection(Buffer.from("\ufefffixture"));
});

for (const text of [
  "",
  " ",
  "fixture sibling",
  "fixture\nfixture",
  "unknown",
  '{"selection":"fixture"}',
  "NONE\nsibling",
  "```fixture```",
  "none",
  "gate extra",
]) {
  // oracle: TestTriggerSelectionStrict (refused selections)
  test(`negative: parseSelection refuses ${JSON.stringify(text)}`, () => {
    rejectsSelection(Buffer.from(text));
  });
}

test("negative: parseSelection keeps an invalid byte distinct from U+FFFD", () => {
  rejectsSelection(Uint8Array.of(0xff), [{ name: "\ufffd", description: "" }]);
});

test("parseSelection takes bytes from a Buffer or a Uint8Array", () => {
  assert.equal(
    parseSelection(new TextEncoder().encode("fixture"), roster),
    "fixture",
  );
});
