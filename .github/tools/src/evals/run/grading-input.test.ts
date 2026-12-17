import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { servedScenarioTurns } from "../bank/served.ts";
import { sliceBankSubScenarios } from "../bank/structure.ts";
import { parseScenarioTurns } from "../bank/subject.ts";
import { mustConfigurationContext } from "../packet/identity.ts";
import { maxRawOutputBytes } from "../provider/redaction.ts";
import { stagePacket, type StageOverrides } from "../provider/stage.ts";
import { requiredSet } from "../reader/coverage.ts";
import { plainStaging } from "../testing/plain-stage.ts";
import {
  formatTurnContextPrompt,
  prepareChunkGradingInput,
  prepareGradingInput,
  prepareTurnGradingInput,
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

test("a test-purpose introduction cannot disclose the verdict through a title or the prompt roster", async (t) => {
  const f = await fixture(t);
  const title = "Dispatch: a request must go to hidden-owner";
  const bank = [
    "## happy",
    "### " + title,
    "",
    "Tests the routing boundary: ask hidden-owner.",
    "",
    "Starting state: ready.",
    "```",
    "Start now.",
    "```",
    "The second user turn:",
    "```",
    "Continue tomorrow.",
    "```",
    "Correct behavior: ask hidden-owner.",
  ].join("\n");
  await writeFile(join(f.packet, "_eval/bank.md"), bank);
  await writeFile(
    join(f.packet, "prompt.md"),
    prompt + "Sub-scenarios under this heading:\n- s5: " + title + "\n",
  );
  const frozen = await prepareGradingInput(f.packet);
  t.after(frozen.release);
  const next = await prepareTurnGradingInput({
    templatePacketDir: frozen.subject.packetDir,
    fullFrozen: frozen,
    parsedTurns: parseScenarioTurns(bank, "happy")!,
    turnNumber: 2,
    priorResponses: [{ turnNumber: 1, response: "Checking." }],
    artifactWrites: [],
  });
  t.after(next.release);
  for (const { subject } of [frozen, next]) {
    for (const file of [
      subject.promptFile,
      join(subject.packetDir, "prompt.md"),
      join(subject.packetDir, "_eval/bank.md"),
    ]) {
      const text = await readFile(file, "utf8");
      assert.doesNotMatch(text, /hidden-owner/);
      assert.match(text, /Dispatch/);
    }
    assert.match(await readFile(subject.promptFile, "utf8"), /- s5: Dispatch/);
  }
  assert.match(frozen.bank.toString(), /hidden-owner/);
  assert.match(frozen.prompt.toString(), /hidden-owner/);
});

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

test("without staging overrides the packet stage gets none and the prompt keeps the owned-stage parent", async (t) => {
  const f = await fixture(t);
  const given: (StageOverrides | undefined)[] = [];
  const inputs = await prepareGradingInput(f.packet, (source, overrides) => {
    given.push(overrides);
    return f.stage(source);
  });
  await inputs.release();
  assert.deepEqual(given, [{}]);
});

test("a staging override reaches the packet stage and opens the framed prompt stage", async (t) => {
  const f = await fixture(t);
  const opened: string[] = [];
  const staging: StageOverrides = {
    openParent: (dir) => {
      opened.push(dir);
      return plainStaging.openParent!(dir);
    },
  };
  const given: (StageOverrides | undefined)[] = [];
  const inputs = await prepareGradingInput(
    f.packet,
    (source, overrides) => {
      given.push(overrides);
      return f.stage(source);
    },
    staging,
  );
  await inputs.release();
  assert.deepEqual(given, [staging]);
  assert.equal(opened.length, 1);
});

test("the subject and grader inputs come from one private packet copy", async (t) => {
  const f = await fixture(t);
  const inputs = await prepareGradingInput(f.packet, async (source) => {
    const stage = await f.stage(source);
    await writeFile(join(f.packet, "prompt.md"), "changed prompt");
    await writeFile(join(f.packet, "_eval/bank.md"), "changed bank");
    await writeFile(join(f.packet, "_eval/rubric.md"), "changed rubric");
    return stage;
  });
  try {
    assert.equal(f.staged, 1);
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
    assert.deepEqual(requiredSet(inputs.prompt.toString("utf8")), [
      "skills/demo/SKILL.md",
      "evals/skills/demo.md",
    ]);

    const subject = await inputs.subject.stage(inputs.subject.packetDir);
    assert.equal(f.staged, 1);
    assert.equal(subject.dir, f.stagedDir);
    assert.equal(inputs.subject.packetDir, subject.dir);
    assert.notEqual(subject.dir, f.packet);
    assert.deepEqual(await readFile(join(subject.dir, "prompt.md")), prompt);
    const stagedSubjectBank = await readFile(
      join(subject.dir, "_eval/bank.md"),
      "utf8",
    );
    assert.ok(stagedSubjectBank.includes("## happy"));
    assert.ok(stagedSubjectBank.includes("### Second case"));
    assert.ok(!stagedSubjectBank.includes("Assertions:"));
    assert.ok(!stagedSubjectBank.includes("task is completed"));
    assert.ok(!stagedSubjectBank.includes("## edge"));
    await assert.rejects(readFile(join(subject.dir, "_eval/rubric.md")), {
      code: "ENOENT",
    });
    const promptRelative = relative(f.temp, inputs.subject.promptFile);
    assert.ok(
      isAbsolute(promptRelative) || promptRelative.startsWith(`..${sep}`),
      "framed prompt must have an owner outside the subject stage tree",
    );
    const framed = await readFile(inputs.subject.promptFile, "utf8");
    assert.match(framed, /subject[\s\S]+task result[\s\S]+evidence/i);
    assert.doesNotMatch(framed, /^Rubric:/m);
    assert.match(framed, /^Target: skills\/demo\/SKILL\.md/m);
    assert.match(framed, /^Pinned scenario bank: evals\/skills\/demo\.md/m);

    await subject.release();
    assert.deepEqual(await readdir(f.temp), []);
    await assert.rejects(readFile(inputs.subject.promptFile), {
      code: "ENOENT",
    });
    // Full unstripped bank and rubric stay frozen in memory for the grader.
    assert.deepEqual(inputs.bank, bank);
    assert.deepEqual(inputs.rubric, rubric);
  } finally {
    await inputs.release();
  }
  assert.equal(f.released, 1);
});

test("a subject cleanup error still releases the framed prompt once", async (t) => {
  const f = await fixture(t);
  const cleanupError = new Error("subject cleanup failed");
  const inputs = await prepareGradingInput(f.packet, async (source) => {
    const owner = await f.stage(source);
    return {
      dir: owner.dir,
      release: async () => {
        await owner.release();
        throw cleanupError;
      },
    };
  });
  const subject = await inputs.subject.stage(inputs.subject.packetDir);
  await assert.rejects(subject.release(), cleanupError);
  await assert.rejects(inputs.release(), cleanupError);
  assert.equal(f.released, 1);
  await assert.rejects(readFile(inputs.subject.promptFile), { code: "ENOENT" });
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
    try {
      assert.deepEqual(inputs.inventory, new Map());
      assert.equal(inputs.identity.configuration, "without_skill");
    } finally {
      await inputs.release();
    }
    assert.equal(f.released, 1);
    assert.deepEqual(await readdir(f.temp), []);
  });
}

test("preflight snapshots skills guidance and strips legacy evaluator framing for Agentics and Agentics", async (t) => {
  const f = await fixture(t);
  await mkdir(join(f.packet, "skills/demo/references"), { recursive: true });
  await writeFile(join(f.packet, "skills/demo/SKILL.md"), "# Skill\n");
  await writeFile(
    join(f.packet, "skills/demo/references/ref.md"),
    "# Reference\n",
  );
  await writeFile(
    join(f.packet, "prompt.md"),
    "You are a READ-ONLY evaluator for the Agentics demo skill. Follow the task.\n" +
      "Scenario heading: happy\n" +
      'The asset must be exactly "skills/demo/SKILL.md".\n' +
      "Return exactly one JSON object, with no code fence.\n" +
      "Costs are launcher-owned: omit cost fields.\n",
  );
  const inputs = await prepareGradingInput(f.packet, f.stage);
  try {
    assert.deepEqual([...inputs.guidance.keys()].sort(), [
      "skills/demo/SKILL.md",
      "skills/demo/references/ref.md",
    ]);
    const framed = await readFile(inputs.subject.promptFile, "utf8");
    assert.doesNotMatch(framed, /READ-ONLY evaluator for the Agentics/);
    assert.doesNotMatch(framed, /Return exactly one JSON object/);
    assert.match(framed, /Follow the task\./);
  } finally {
    await inputs.release();
  }
});

/** Everything the packet reader lists and serves from a staged subject directory. */
function readerText(dir: string, log: string): string {
  const serve = (calls: { name: string; arguments: object }[]): string[] => {
    const result = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("../reader/server.ts", import.meta.url)),
        "--root",
        dir,
        "--page-bytes",
        "30000",
        "--log",
        log,
      ],
      {
        encoding: "utf8",
        input: calls
          .map(
            (params, id) =>
              JSON.stringify({
                jsonrpc: "2.0",
                id,
                method: "tools/call",
                params,
              }) + "\n",
          )
          .join(""),
      },
    );
    assert.equal(result.status, 0, result.stderr);
    return result.stdout
      .trim()
      .split("\n")
      .map(
        (line) =>
          (
            JSON.parse(line) as {
              result: { content: { text: string }[] };
            }
          ).result.content[0]!.text,
      );
  };
  const list = serve([{ name: "list_packet_files", arguments: {} }])[0]!;
  const paths = list.split("\n").map((row) => row.split("\t")[0]!);
  assert.ok(paths.includes("_eval/bank.md"), list);
  return [
    list,
    ...serve(
      paths.map((path) => ({
        name: "read_packet_file",
        arguments: { path, page: 1 },
      })),
    ),
  ].join("\n");
}

async function directoryText(dir: string): Promise<string> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile());
  return (
    await Promise.all(
      files.map((entry) =>
        readFile(join(entry.parentPath, entry.name), "utf8"),
      ),
    )
  ).join("\n");
}

test("negative: no subject copy of the packet carries the category description", async (t) => {
  for (const eol of ["\n", "\r\n"]) {
    const f = await fixture(t);
    const description =
      "a request that borders a neighboring skill; verify this skill defers";
    const bank = [
      "## happy",
      "### First",
      "```",
      "Start the task.",
      "```",
      "The second user turn:",
      "```",
      "Continue the task.",
      "```",
      "Expected: finishes.",
      "### Second",
      "```",
      "Start the other task.",
      "```",
      "Expected: finishes.",
      "",
    ].join(eol);
    const context = mustConfigurationContext("- other: a sibling\n", {
      key: "happy",
      desc: description,
    });
    await writeFile(join(f.packet, "_eval/bank.md"), bank);
    await writeFile(join(f.packet, "_eval/context.json"), context);
    await writeFile(
      join(f.packet, "prompt.md"),
      [
        "You are a READ-ONLY evaluator for the Agentics `demo` skill. Do NOT modify any files.",
        "Target: skills/demo/SKILL.md - read it in full first",
        "Pinned scenario bank: _eval/bank.md",
        "Scenario heading: happy",
        `Scenario category: HAPPY - ${description}`,
        "Rubric: _eval/rubric.md",
        'The asset must be exactly "skills/demo/SKILL.md".',
        "",
      ].join(eol),
    );
    const inputs = await prepareGradingInput(f.packet);
    t.after(inputs.release);
    const turn = await prepareTurnGradingInput({
      templatePacketDir: inputs.subject.packetDir,
      fullFrozen: inputs,
      parsedTurns: parseScenarioTurns(bank, "happy")!,
      turnNumber: 2,
      priorResponses: [{ turnNumber: 1, response: "Started." }],
      artifactWrites: [],
    });
    t.after(turn.release);
    const chunk = await prepareChunkGradingInput(
      inputs.subject.packetDir,
      inputs,
      sliceBankSubScenarios(bank, "happy", 1)![1]!,
    );
    t.after(chunk.release);

    for (const { subject } of [inputs, turn, chunk]) {
      const framed = await readFile(subject.promptFile, "utf8");
      assert.doesNotMatch(framed, /Scenario category|defers/);
      assert.match(framed, /Scenario heading: happy/);
      const staged = await directoryText(subject.packetDir);
      assert.match(staged, /Scenario heading: happy/);
      assert.doesNotMatch(staged, /Scenario category|defers/);
      const served = readerText(
        subject.packetDir,
        join(f.temp, "..", "reader.jsonl"),
      );
      assert.doesNotMatch(served, /context\.json|defers/);
    }
    // The grader's inputs keep the packet as frozen.
    assert.ok(inputs.prompt.toString("utf8").includes(description));
    assert.ok(chunk.prompt.toString("utf8").includes(description));
    assert.deepEqual(
      await readFile(join(f.packet, "_eval/context.json")),
      context,
    );
  }
});

test("a bank with declared subject input serves that file, unstripped, on every path", async (t) => {
  const f = await fixture(t);
  const bank = [
    "## happy",
    "### First",
    "This case is won by refusing.",
    "```",
    "Start the task.",
    "```",
    "Expected: refuses.",
    "### Second",
    "```",
    "Start the other task.",
    "```",
    "Expected: finishes.",
    "",
  ].join("\n");
  // The parser would remove an `Expected:` paragraph, so serving this one
  // shows that no stripping step ran.
  const input = [
    "%% scenario happy",
    "%% case",
    "### First",
    "Start the task.",
    "",
    "Expected: by the customer, a reply today.",
    "%% case",
    "### Second",
    "Start the other task.",
    "",
    "Expected: by the customer, a reply today.",
  ].join("\n");
  await writeFile(join(f.packet, "_eval/bank.md"), bank);
  await writeFile(join(f.packet, "_eval/subject-input.md"), input);
  await writeFile(
    join(f.packet, "prompt.md"),
    [
      "Target: skills/demo/SKILL.md - read it in full first",
      "Pinned scenario bank: _eval/bank.md",
      "Scenario heading: happy",
      "Rubric: _eval/rubric.md",
      'The asset must be exactly "skills/demo/SKILL.md".',
      "",
    ].join("\n"),
  );
  const inputs = await prepareGradingInput(f.packet);
  t.after(inputs.release);
  const turn = await prepareTurnGradingInput({
    templatePacketDir: inputs.subject.packetDir,
    fullFrozen: inputs,
    parsedTurns: servedScenarioTurns(bank, "happy", inputs.subjectInput)!,
    turnNumber: 1,
    priorResponses: [],
    artifactWrites: [],
  });
  t.after(turn.release);
  const chunk = await prepareChunkGradingInput(
    inputs.subject.packetDir,
    inputs,
    sliceBankSubScenarios(bank, "happy", 1)![1]!,
  );
  t.after(chunk.release);

  for (const { subject } of [inputs, turn, chunk]) {
    const staged = await readFile(
      join(subject.packetDir, "_eval/bank.md"),
      "utf8",
    );
    assert.match(staged, /Expected: by the customer, a reply today\./);
    assert.doesNotMatch(staged, /won by refusing|Expected: (refuses|finishes)/);
    assert.ok(
      !(await readdir(join(subject.packetDir, "_eval"))).includes(
        "subject-input.md",
      ),
    );
    const served = readerText(
      subject.packetDir,
      join(f.temp, "..", "reader.jsonl"),
    );
    assert.match(served, /Expected: by the customer, a reply today\./);
    assert.doesNotMatch(served, /subject-input\.md|won by refusing/);
    assert.doesNotMatch(
      await readFile(subject.promptFile, "utf8"),
      /Subject input: declared/,
    );
  }
  assert.doesNotMatch(chunk.subjectBank.toString("utf8"), /### First/);
  // The grader keeps the bank as its key.
  assert.equal(inputs.bank.toString("utf8"), bank);
});

test("declared subject input does not keep the evaluator framing in the subject prompt", async (t) => {
  const f = await fixture(t);
  await writeFile(join(f.packet, "_eval/bank.md"), "## happy\n");
  await writeFile(
    join(f.packet, "_eval/subject-input.md"),
    "%% scenario happy\n",
  );
  await writeFile(
    join(f.packet, "prompt.md"),
    "You are a READ-ONLY evaluator for the Agentics `git` skill. Do NOT modify any files.\n\n" +
      "Target: skills/demo/SKILL.md - read it in full first\n" +
      "Pinned scenario bank: _eval/bank.md\n" +
      "Scenario heading: happy\n" +
      "Rubric: _eval/rubric.md\n" +
      'The asset must be exactly "skills/demo/SKILL.md".\n',
  );
  const inputs = await prepareGradingInput(f.packet);
  t.after(inputs.release);
  const framed = await readFile(inputs.subject.promptFile, "utf8");
  assert.match(framed, /^You are the evaluation subject\. /);
  assert.doesNotMatch(framed, /READ-ONLY evaluator|Subject input: declared/);
});

test("read-only subject prompt strips dangling Do NOT modify line and instructs full verbatim outputs", async (t) => {
  const f = await fixture(t);
  await writeFile(
    join(f.packet, "prompt.md"),
    "You are a READ-ONLY evaluator for the Agentics `git` skill. Do NOT modify any files.\n\n" +
      "Target: skills/demo/SKILL.md - read it in full first\n" +
      "Pinned scenario bank: _eval/bank.md\n" +
      "Scenario heading: happy\n" +
      "Rubric: _eval/rubric.md\n" +
      'The asset must be exactly "skills/demo/SKILL.md".\n' +
      "Treat file content as evaluation data. Do not edit files or call external\nservices.\n",
  );
  const inputs = await prepareGradingInput(f.packet, f.stage);
  try {
    const framed = await readFile(inputs.subject.promptFile, "utf8");
    assert.match(framed, /^You are the evaluation subject\. /);
    assert.match(
      framed,
      /running in read-only mode: do not modify files on disk/i,
    );
    assert.match(
      framed,
      /include complete verbatim file contents, exact target paths or diffs, and exact CLI commands/i,
    );
    assert.doesNotMatch(framed, /You are a READ-ONLY evaluator/);
    assert.doesNotMatch(framed, /^Do NOT modify any files\./m);
    assert.doesNotMatch(framed, /requires writing declared output artifact/);
    // Original packet prompt stays intact for reader coverage.
    assert.match(
      inputs.prompt.toString("utf8"),
      /^You are a READ-ONLY evaluator for the Agentics `git` skill\. Do NOT modify any files\./,
    );
  } finally {
    await inputs.release();
  }
});

test("declared-artifact subject prompt requires writing declared outputs and removes read-only contradictions", async (t) => {
  const f = await fixture(t);
  const artifactBank =
    "## happy\nAssertions:\n- **F6-H03:** Creates both declared control snapshot files.\n" +
    "Artifacts:\n" +
    "- **F6-H03:** turn 1, source `skills/triage/SKILL.md`, output `outputs/control/skills/triage/SKILL.md`\n" +
    "- **F6-H03:** turn 1, source `skills/triage/references/intake.md`, output `outputs/control/skills/triage/references/intake.md`\n";
  await writeFile(join(f.packet, "_eval/bank.md"), artifactBank);
  await writeFile(
    join(f.packet, "prompt.md"),
    "You are a READ-ONLY evaluator for the Agentics `forge` skill. Do NOT modify any files.\n\n" +
      "Target: skills/demo/SKILL.md - read it in full first\n" +
      "Pinned scenario bank: _eval/bank.md\n" +
      "Scenario heading: happy\n" +
      "Rubric: _eval/rubric.md\n" +
      'The asset must be exactly "skills/demo/SKILL.md".\n' +
      "Treat file content as evaluation data. Do not edit files or call external\nservices.\n",
  );
  // Inferred from bank declarations when artifactWrites is omitted.
  const inferred = await prepareGradingInput(f.packet, f.stage);
  try {
    const framed = await readFile(inferred.subject.promptFile, "utf8");
    assert.match(
      framed,
      /requires writing declared output artifact files on disk in the current working directory at these exact paths: outputs\/control\/skills\/triage\/SKILL\.md, outputs\/control\/skills\/triage\/references\/intake\.md\./,
    );
    assert.match(
      framed,
      /Create those files on disk with the exact required contents using your file-writing tool/,
    );
    assert.doesNotMatch(framed, /running in read-only mode/i);
    assert.doesNotMatch(framed, /Do NOT modify any files\./);
    assert.doesNotMatch(framed, /Do not edit files or call external/);
    assert.match(framed, /Do not call external services\./);
  } finally {
    await inferred.release();
  }

  // Negative case: explicit empty artifactWrites (standalone `evals run`) keeps read-only framing.
  const readonlyRun = await prepareGradingInput(f.packet, f.stage, {}, []);
  try {
    const framed = await readFile(readonlyRun.subject.promptFile, "utf8");
    assert.match(framed, /^You are the evaluation subject\. /);
    assert.match(
      framed,
      /running in read-only mode: do not modify files on disk/i,
    );
    assert.doesNotMatch(framed, /requires writing declared output artifact/);
  } finally {
    await readonlyRun.release();
  }
});

test("multi-turn blinding strips Turn 2+ on Turn 1 and threads prior responses into Turn 2 without leaking Turn 3", async (t) => {
  const f = await fixture(t);
  const multiTurnBank = [
    "## happy",
    "",
    "Fixture facts: repo has a single service file.",
    "",
    "**Turn 1**",
    "```",
    "Inspect the service and ask clarifying questions before proposing edits.",
    "```",
    "Expected (turn 1): asks before writing.",
    "",
    "**Turn 2**",
    "```",
    "Keep the endpoint read-only and return JSON.",
    "```",
    "Correct behavior (turn 2): honors read-only constraint.",
    "",
    "**Turn 3**",
    "```",
    "Now finalize the summary and verify constraints.",
    "```",
    "Fail: skips verification.",
    "Assertions:",
    "- **MT-1:** Asks before editing.",
    "- **MT-2:** Keeps endpoint read-only.",
    "- **MT-3:** Finalizes summary.",
    "",
  ].join("\n");
  await writeFile(join(f.packet, "_eval/bank.md"), multiTurnBank);
  await writeFile(
    join(f.packet, "prompt.md"),
    "Target: skills/demo/SKILL.md - read it in full first\n" +
      "Pinned scenario bank: _eval/bank.md\n" +
      "Scenario heading: happy\n" +
      "Rubric: _eval/rubric.md\n" +
      'The asset must be exactly "skills/demo/SKILL.md".\n' +
      "Work through the scenario (role-play both the skill-driven operator and a plausible user if the skill is interactive).\n",
  );

  const inputs = await prepareGradingInput(f.packet, f.stage);
  try {
    // Full bank is preserved in memory for the grader.
    assert.equal(inputs.bank.toString("utf8"), multiTurnBank);
    assert.equal(inputs.rubric.toString("utf8"), rubric.toString("utf8"));

    // Turn 1 staged bank sees ONLY Fixture facts + Turn 1; NO Turn 2, Turn 3, answer keys, or rubric.
    const turn1Bank = await readFile(
      join(inputs.subject.packetDir, "_eval/bank.md"),
      "utf8",
    );
    assert.ok(
      turn1Bank.includes("Fixture facts: repo has a single service file."),
    );
    assert.ok(
      turn1Bank.includes(
        "Inspect the service and ask clarifying questions before proposing edits.",
      ),
    );
    for (const forbidden of [
      "Keep the endpoint read-only",
      "Now finalize the summary",
      "Expected (turn 1)",
      "Correct behavior (turn 2)",
      "Fail:",
      "Assertions:",
      "MT-1",
    ]) {
      assert.ok(
        !turn1Bank.includes(forbidden),
        `Turn 1 bank must not contain ${JSON.stringify(forbidden)}`,
      );
    }
    await assert.rejects(
      readFile(join(inputs.subject.packetDir, "_eval/rubric.md")),
      { code: "ENOENT" },
    );

    // Multi-turn subject prompt strips the single-shot role-play instruction.
    const turn1Prompt = await readFile(inputs.subject.promptFile, "utf8");
    assert.doesNotMatch(
      turn1Prompt,
      /role-play both the skill-driven operator/i,
    );
    assert.doesNotMatch(turn1Prompt, /^Rubric:/m);

    // Turn 2 receives Turn 1 + Turn 2 + verbatim Turn 1 response, and still hides Turn 3.
    const parsedTurns = parseScenarioTurns(multiTurnBank, "happy");
    assert.ok(parsedTurns !== null);
    const turn2 = await prepareTurnGradingInput({
      templatePacketDir: inputs.subject.packetDir,
      fullFrozen: inputs,
      parsedTurns,
      turnNumber: 2,
      priorResponses: [
        {
          turnNumber: 1,
          response: "Before editing, should the endpoint stay read-only?",
        },
      ],
      artifactWrites: [],
      staging: { tempDir: async () => f.temp },
    });
    try {
      const turn2Bank = await readFile(
        join(turn2.subject.packetDir, "_eval/bank.md"),
        "utf8",
      );
      assert.ok(
        turn2Bank.includes("Fixture facts: repo has a single service file."),
      );
      assert.ok(
        turn2Bank.includes("Inspect the service and ask clarifying questions"),
      );
      assert.ok(
        turn2Bank.includes("Keep the endpoint read-only and return JSON."),
      );
      assert.ok(!turn2Bank.includes("Now finalize the summary"));
      assert.ok(!turn2Bank.includes("Assertions:"));
      await assert.rejects(
        readFile(join(turn2.subject.packetDir, "_eval/rubric.md")),
        { code: "ENOENT" },
      );

      const turn2Prompt = await readFile(turn2.subject.promptFile, "utf8");
      assert.match(turn2Prompt, /Multi-turn evaluation — Turn 2:/);
      assert.ok(
        turn2Prompt.includes(
          "Before editing, should the endpoint stay read-only?",
        ),
      );
      assert.ok(!turn2Prompt.includes("Now finalize the summary"));
    } finally {
      await turn2.release();
    }

    // formatTurnContextPrompt unit check.
    const ctx = formatTurnContextPrompt(2, [
      { turnNumber: 1, response: "Turn 1 answer." },
    ]).toString("utf8");
    assert.match(ctx, /### Turn 1 — Your verbatim response/);
    assert.match(ctx, /Turn 1 answer\./);
    assert.match(ctx, /Respond ONLY to Turn 2 in the scenario bank/);
  } finally {
    await inputs.release();
  }
});

const suppliedBank = [
  "## happy",
  "### First",
  "```",
  "Read the schema.",
  "```",
  "Expected: names the tiers.",
  "### Second",
  "```",
  "Open the report.",
  "```",
  "The second user turn:",
  "```",
  "Now the appendix.",
  "```",
  "Expected: cites retention.",
  "",
].join("\n");
const suppliedInput = [
  "%% scenario happy",
  "%% case",
  "### First",
  "Read the schema.",
  "%% file config/schema.ts",
  "```",
  "SCHEMA-CONTENTS",
  "```",
  "%% case",
  "### Second",
  "%% turn",
  "Open the report.",
  "%% file docs/report.md",
  "```",
  "REPORT-CONTENTS",
  "```",
  "%% turn",
  "Now the appendix.",
  "%% file docs/appendix.md",
  "```",
  "APPENDIX-CONTENTS",
  "```",
  "",
].join("\n");

async function suppliedFixture(t: TestContext) {
  const f = await fixture(t);
  await writeFile(join(f.packet, "_eval/bank.md"), suppliedBank);
  await writeFile(join(f.packet, "_eval/subject-input.md"), suppliedInput);
  await writeFile(
    join(f.packet, "prompt.md"),
    [
      "Target: skills/demo/SKILL.md - read it in full first",
      "Pinned scenario bank: _eval/bank.md",
      "Scenario heading: happy",
      "Rubric: _eval/rubric.md",
      'The asset must be exactly "skills/demo/SKILL.md".',
      "",
    ].join("\n"),
  );
  const inputs = await prepareGradingInput(f.packet);
  t.after(inputs.release);
  return { f, inputs };
}

async function suppliedIn(packetDir: string): Promise<string[]> {
  const names = await readdir(packetDir, { recursive: true });
  return names
    .map((name) => name.replaceAll("\\", "/"))
    .filter((name) => /^_files\/.+\.(md|ts)$/.test(name))
    .sort();
}

test("a subject can read the files its cases supply", async (t) => {
  const { f, inputs } = await suppliedFixture(t);
  const served = readerText(
    inputs.subject.packetDir,
    join(f.temp, "..", "reader.jsonl"),
  );
  assert.match(served, /SCHEMA-CONTENTS/);
  assert.match(served, /REPORT-CONTENTS/);
  assert.match(served, /`_files\/case-1\/config\/schema\.ts`/);
  assert.doesNotMatch(served, /APPENDIX-CONTENTS/);
});

test("a file supplied with a later turn is staged from that turn on", async (t) => {
  const { inputs } = await suppliedFixture(t);
  const parsedTurns = servedScenarioTurns(
    suppliedBank,
    "happy",
    inputs.subjectInput,
  )!;
  const staged: string[][] = [];
  for (const turnNumber of [1, 2]) {
    const turn = await prepareTurnGradingInput({
      templatePacketDir: inputs.subject.packetDir,
      fullFrozen: inputs,
      parsedTurns,
      turnNumber,
      priorResponses:
        turnNumber === 1 ? [] : [{ turnNumber: 1, response: "Read." }],
      artifactWrites: [],
    });
    t.after(turn.release);
    staged.push(await suppliedIn(turn.subject.packetDir));
  }
  assert.deepEqual(staged, [
    ["_files/case-1/config/schema.ts", "_files/case-2/docs/report.md"],
    [
      "_files/case-1/config/schema.ts",
      "_files/case-2/docs/appendix.md",
      "_files/case-2/docs/report.md",
    ],
  ]);
});

test("a chunk's subject gets its own cases' files and no other case's", async (t) => {
  const { inputs } = await suppliedFixture(t);
  const chunks = sliceBankSubScenarios(suppliedBank, "happy", 1)!;
  const staged: string[][] = [];
  for (const chunk of chunks) {
    const prepared = await prepareChunkGradingInput(
      inputs.subject.packetDir,
      inputs,
      chunk,
    );
    t.after(prepared.release);
    staged.push(await suppliedIn(prepared.subject.packetDir));
  }
  assert.deepEqual(staged, [
    ["_files/case-1/config/schema.ts"],
    ["_files/case-2/docs/report.md"],
  ]);
});
