import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { parseSubjectInput } from "../bank/subject-input.ts";
import { sliceBankSubScenarios } from "../bank/structure.ts";
import { maxRawOutputBytes } from "../provider/redaction.ts";
import { stagePacket, type StageOverrides } from "../provider/stage.ts";
import { requiredSet } from "../reader/coverage.ts";
import { plainStaging } from "../testing/plain-stage.ts";
import {
  prepareChunkGradingInput,
  prepareGradingInput,
} from "./grading-input.ts";

const prompt = Buffer.from(
  "Target: skills/demo/SKILL.md - read it in full first\r\n" +
    "Pinned scenario bank: evals/skills/demo.md\r\n" +
    "Scenario heading: happy\r\n" +
    "Rubric: evals/rubric.md\r\n" +
    'Return a scorecard whose asset must be exactly "skills/demo/SKILL.md".\r\n',
);
const bank = Buffer.from(
  "## edge\r\nAssertions:\r\n- **other:** grade another scenario\r\n" +
    "## happy\r\nAssertions:\r\n- **start:** task is completed\r\n" +
    "### Second case\r\nAssertions:\r\n- **proof:** shows evidence\r\n",
);
const rubric = Buffer.from("# Rubric\r\nAssess task results.\r\n");

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "agentics-grading-input-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const packet = join(home, "packet");
  const temp = join(home, "stage");
  await mkdir(join(packet, "_eval"), { recursive: true });
  await mkdir(temp);
  await writeFile(join(packet, "prompt.md"), prompt);
  await writeFile(join(packet, "_eval/bank.md"), bank);
  await writeFile(join(packet, "_eval/rubric.md"), rubric);

  let staged = 0;
  let released = 0;
  let stagedDir: string | undefined;
  const stage = async (source: string) => {
    assert.equal(source, packet);
    staged++;
    const owner = await stagePacket(source, { tempDir: async () => temp });
    stagedDir = owner.dir;
    return {
      dir: owner.dir,
      release: async () => {
        released++;
        await owner.release();
      },
    };
  };
  return {
    packet,
    temp,
    stage,
    get staged() {
      return staged;
    },
    get released() {
      return released;
    },
    get stagedDir() {
      return stagedDir;
    },
  };
}

test("without staging overrides the packet stage gets none", async (t) => {
  const f = await fixture(t);
  const given: (StageOverrides | undefined)[] = [];
  await prepareGradingInput(f.packet, (source, overrides) => {
    given.push(overrides);
    return f.stage(source);
  });
  assert.deepEqual(given, [{}]);
});

test("a staging override reaches the packet stage", async (t) => {
  const f = await fixture(t);
  const staging: StageOverrides = { openParent: plainStaging.openParent };
  const given: (StageOverrides | undefined)[] = [];
  await prepareGradingInput(
    f.packet,
    (source, overrides) => {
      given.push(overrides);
      return f.stage(source);
    },
    staging,
  );
  assert.deepEqual(given, [staging]);
});

test("every input comes from one private packet copy, released before the inputs are returned", async (t) => {
  const f = await fixture(t);
  const inputs = await prepareGradingInput(f.packet, async (source) => {
    const stage = await f.stage(source);
    await writeFile(join(f.packet, "prompt.md"), "changed prompt");
    await writeFile(join(f.packet, "_eval/bank.md"), "changed bank");
    await writeFile(join(f.packet, "_eval/rubric.md"), "changed rubric");
    return stage;
  });
  assert.equal(f.staged, 1);
  assert.equal(f.released, 1);
  assert.deepEqual(await readdir(f.temp), []);
  assert.deepEqual(inputs.identity, {
    asset: "skills/demo/SKILL.md",
    scenario: "happy",
    configuration: "with_skill",
  });
  assert.deepEqual(
    inputs.inventory,
    new Map([
      ["start", "task is completed"],
      ["proof", "shows evidence"],
    ]),
  );
  assert.deepEqual(inputs.prompt, prompt);
  assert.deepEqual(inputs.bank, bank);
  assert.deepEqual(inputs.rubric, rubric);
  assert.deepEqual(requiredSet(inputs.prompt.toString("utf8")), [
    "skills/demo/SKILL.md",
    "evals/skills/demo.md",
  ]);
});

test("negative: a packet stage that cannot be released fails the preflight", async (t) => {
  const f = await fixture(t);
  const cleanupError = new Error("packet cleanup failed");
  await assert.rejects(
    prepareGradingInput(f.packet, async (source) => {
      const owner = await f.stage(source);
      return {
        dir: owner.dir,
        release: async () => {
          await owner.release();
          throw cleanupError;
        },
      };
    }),
    cleanupError,
  );
  assert.equal(f.released, 1);
});

const invalidInputs = [
  ["missing prompt", "prompt.md", null, /prompt\.md/],
  ["missing bank", "_eval/bank.md", null, /_eval\/bank\.md/],
  ["unreadable rubric", "_eval/rubric.md", "directory", /_eval\/rubric\.md/],
  [
    "missing identity",
    "prompt.md",
    "Scenario heading: happy\n",
    /missing asset or scenario identity/,
  ],
  [
    "wrong scenario",
    "_eval/bank.md",
    "## happy-extra\nOther task\n",
    /missing scenario "happy"/,
  ],
  [
    "fenced scenario",
    "_eval/bank.md",
    "```markdown\n## happy\n```\n",
    /missing scenario "happy"/,
  ],
  [
    "malformed assertion",
    "_eval/bank.md",
    "## happy\nAssertions:\n- **a:**\n",
    /malformed bank assertion/,
  ],
] as const;

for (const [label, name, contents, diagnostic] of invalidInputs) {
  test(`preflight rejects ${label} and releases the stage`, async (t) => {
    const f = await fixture(t);
    const path = join(f.packet, name);
    if (contents === null || contents === "directory") await rm(path);
    if (contents === "directory") await mkdir(path);
    else if (contents !== null) await writeFile(path, contents);

    await assert.rejects(prepareGradingInput(f.packet, f.stage), diagnostic);
    assert.equal(f.staged, 1);
    assert.equal(f.released, 1);
    assert.deepEqual(await readdir(f.temp), []);
  });
}

test("preflight enforces the frozen bank read limit and releases the stage", async (t) => {
  const f = await fixture(t);
  await truncate(join(f.packet, "_eval/bank.md"), maxRawOutputBytes + 1);

  await assert.rejects(
    prepareGradingInput(f.packet, f.stage),
    /_eval\/bank\.md: input exceeds \d+-byte limit/,
  );
  assert.equal(f.released, 1);
  assert.deepEqual(await readdir(f.temp), []);
});

for (const [label, assertions] of [
  ["has no Assertions list", ""],
  ["declares an empty Assertions list", "Assertions:\n"],
] as const) {
  test(`preflight accepts a scenario that ${label}`, async (t) => {
    const f = await fixture(t);
    await writeFile(
      join(f.packet, "_eval/bank.md"),
      `## happy\nA task\n${assertions}`,
    );
    await writeFile(
      join(f.packet, "prompt.md"),
      Buffer.concat([
        prompt,
        Buffer.from(
          "Configuration: without_skill. Report this exact configuration.\n",
        ),
      ]),
    );

    const inputs = await prepareGradingInput(f.packet, f.stage);
    assert.deepEqual(inputs.inventory, new Map());
    assert.equal(inputs.identity.configuration, "without_skill");
    assert.equal(f.released, 1);
    assert.deepEqual(await readdir(f.temp), []);
  });
}

test("preflight snapshots the guidance under skills/ and nothing else from the packet", async (t) => {
  const f = await fixture(t);
  await mkdir(join(f.packet, "skills/demo/references"), { recursive: true });
  await mkdir(join(f.packet, "docs"), { recursive: true });
  await writeFile(join(f.packet, "skills/demo/SKILL.md"), "# Skill\n");
  await writeFile(
    join(f.packet, "skills/demo/references/ref.md"),
    "# Reference\n",
  );
  await writeFile(join(f.packet, "docs/notes.md"), "# Notes\n");
  const inputs = await prepareGradingInput(f.packet, f.stage);
  assert.deepEqual([...inputs.guidance.keys()].sort(), [
    "skills/demo/SKILL.md",
    "skills/demo/references/ref.md",
  ]);
});

test("a declared subject input is read beside the bank, and a bank without one has none", async (t) => {
  const f = await fixture(t);
  assert.equal((await prepareGradingInput(f.packet)).subjectInput, null);
  const declared = "%% scenario happy\n\n%% case\n\n### Second case\n";
  await writeFile(join(f.packet, "_eval/subject-input.md"), declared);
  assert.deepEqual(
    (await prepareGradingInput(f.packet)).subjectInput,
    parseSubjectInput(declared),
  );
});

test("a chunk keeps its own cases' bank text, assertions and declared input", async (t) => {
  const f = await fixture(t);
  const chunked = [
    "## happy",
    "### First",
    "Assertions:",
    "- **one:** does the first thing",
    "### Second",
    "Assertions:",
    "- **two:** does the second thing",
    "",
  ].join("\n");
  await writeFile(join(f.packet, "_eval/bank.md"), chunked);
  await writeFile(
    join(f.packet, "_eval/subject-input.md"),
    [
      "%% scenario happy",
      "%% case",
      "### First",
      "First request.",
      "%% case",
      "### Second",
      "Second request.",
      "",
    ].join("\n"),
  );
  const full = await prepareGradingInput(f.packet);
  const chunk = prepareChunkGradingInput(
    full,
    sliceBankSubScenarios(chunked, "happy", 1)![1]!,
  );
  assert.deepEqual([...chunk.inventory.keys()], ["two"]);
  assert.match(chunk.bank.toString("utf8"), /### Second/);
  assert.doesNotMatch(chunk.bank.toString("utf8"), /### First/);
  assert.deepEqual(
    chunk.subjectInput?.get("happy")?.cases.map((unit) => unit.setup),
    ["Second request."],
  );
  assert.equal(chunk.workspace, null);
  assert.equal(chunk.rubric, full.rubric);
  assert.equal(chunk.guidance, full.guidance);
});
