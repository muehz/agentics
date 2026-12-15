import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bankArtifactDeclarations } from "../evidence/schema.ts";
import { skillTarget } from "../packet/target.ts";
import { AssetKind, MaxNormalizedScorecardBytes } from "../results/kind.ts";
import { marshalNormalizedScorecard } from "../results/scorecard.ts";
import { testScorecard, writeScorecardFile } from "../results/testing.ts";
import { bankInventory, cardCount, packetBankInventory } from "./inventory.ts";

const subject = skillTarget("demo");
const asset = subject.asset;
const scenarios = ["happy", "edge", "routing_boundary", "adversarial"];
const kindForAsset = () => AssetKind.Skill;
const readTimeout = { timeout: 120_000 };

async function tempDir(t: { after(fn: () => Promise<void>): void }) {
  const dir = await mkdtemp(join(tmpdir(), "cycle-inventory-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function writeAt(path: string, data: string | Uint8Array) {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, data);
}

const evalBank = (packet: string) => join(packet, "_eval", "bank.md");
const subjectBank = (packet: string) =>
  join(packet, ".github", "evals", "skills", "demo.md");
const entries = (inventory: Map<string, string> | null) =>
  inventory === null ? null : Object.fromEntries(inventory);

test(
  "packetBankInventory parses the _eval bank when both banks exist",
  readTimeout,
  async (t) => {
    const packet = await tempDir(t);
    await writeAt(
      evalBank(packet),
      "## happy\nAssertions:\n- **e:** From eval\n",
    );
    await writeAt(
      subjectBank(packet),
      "## happy\nAssertions:\n- **s:** From subject\n",
    );
    assert.deepEqual(
      entries(await packetBankInventory(packet, subject, "happy")),
      {
        e: "From eval",
      },
    );
  },
);

test(
  "packetBankInventory falls back to the repository-relative bank",
  readTimeout,
  async (t) => {
    const packet = await tempDir(t);
    await writeAt(
      subjectBank(packet),
      "## happy\nAssertions:\n- **s:** From subject\n",
    );
    assert.deepEqual(
      entries(await packetBankInventory(packet, subject, "happy")),
      {
        s: "From subject",
      },
    );
  },
);

test(
  "negative: packetBankInventory without either bank reports the open of the subject bank",
  readTimeout,
  async (t) => {
    const packet = await tempDir(t);
    const missing = subjectBank(packet);
    await assert.rejects(
      packetBankInventory(packet, subject, "happy"),
      (error: Error) => {
        assert.ok(
          error.message.startsWith(`open ${missing}: open ${missing}: `),
          error.message,
        );
        return true;
      },
    );
  },
);

test(
  "negative: an lstat error other than not-found is surfaced without reading the subject bank",
  {
    ...readTimeout,
    skip: process.platform === "win32" && "POSIX ENOTDIR outcome",
  },
  async (t) => {
    const packet = await tempDir(t);
    await writeFile(join(packet, "_eval"), "not a directory");
    await writeAt(
      subjectBank(packet),
      "## happy\nAssertions:\n- **s:** From subject\n",
    );
    await assert.rejects(packetBankInventory(packet, subject, "happy"), {
      message: `lstat ${evalBank(packet)}: not a directory`,
    });
  },
);

test(
  "a regular file at _eval is not-exist on Windows and falls through to the subject bank",
  {
    ...readTimeout,
    skip: process.platform !== "win32" && "Windows not-exist outcome",
  },
  async (t) => {
    const packet = await tempDir(t);
    await writeFile(join(packet, "_eval"), "not a directory");
    await writeAt(
      subjectBank(packet),
      "## happy\nAssertions:\n- **s:** From subject\n",
    );
    assert.deepEqual(
      entries(await packetBankInventory(packet, subject, "happy")),
      {
        s: "From subject",
      },
    );
  },
);

test("negative: the bank read is capped at 16 MiB", readTimeout, async (t) => {
  const packet = await tempDir(t);
  const limit = 16 << 20;
  const head = Buffer.from("## happy\nAssertions:\n- **a:** A\n");
  const exact = Buffer.concat([head, Buffer.alloc(limit - head.length, 0x0a)]);
  await writeAt(evalBank(packet), exact);
  assert.deepEqual(
    entries(await packetBankInventory(packet, subject, "happy")),
    { a: "A" },
  );
  await writeFile(evalBank(packet), Buffer.concat([exact, Buffer.from("\n")]));
  await assert.rejects(packetBankInventory(packet, subject, "happy"), {
    message: `read ${evalBank(packet)}: input exceeds ${limit}-byte limit`,
  });
});

// oracle: TestCycleBankInventory
test("negative: a malformed scenario is wrapped with the scenario name", () => {
  assert.throws(
    () =>
      bankInventory(
        Buffer.from("## happy\nAssertions:\n- **:** text"),
        "happy",
      ),
    {
      message: "bank scenario happy: observation malformed bank assertion",
    },
  );
});

// oracle: TestCycleBankInventory
test("bankInventory keeps a missing Assertions section distinct from an empty one", () => {
  assert.equal(bankInventory(Buffer.from("## happy\nRequest"), "happy"), null);
  assert.equal(
    bankInventory(
      Buffer.from("## other\nAssertions:\n- **a:** A\n## happy\nRequest"),
      "happy",
    ),
    null,
  );
  const empty = bankInventory(Buffer.from("## happy\nAssertions:\n"), "happy");
  assert.ok(empty instanceof Map);
  assert.equal(empty.size, 0);
  assert.deepEqual(
    entries(
      bankInventory(
        Buffer.from(
          "## happy\r\n### first\r\nAssertions:\r\n- **a:** A\r\n  continued\r\n### second\r\nAssertions:\r\n- **b:** B",
        ),
        "happy",
      ),
    ),
    { a: "A continued", b: "B" },
  );
});

// oracle: TestCycleBankInventory (the remaining bank cases)
test("negative: bankInventory wraps each parser refusal and keeps sub-scenario, fence and heading boundaries", () => {
  const refusals: [string, string][] = [
    [
      "## happy\nAssertions:\n- **a:** A\nAssertions:\n",
      "observation duplicate Assertions section",
    ],
    [
      "## happy\n### first\nAssertions:\n- **a:** A\n### second\nAssertions:\n- **a:** B",
      'observation duplicate bank assertion "a"',
    ],
    [
      "## happy\nAssertions:\n- **a:** A\n## happy\n",
      'observation duplicate bank section "happy"',
    ],
    [
      "## happy\nAssertions:\n- **a:** ",
      "observation malformed bank assertion",
    ],
    [
      "## happy\nAssertions:\n- **a** text",
      "observation malformed bank assertion",
    ],
  ];
  for (const [bank, message] of refusals)
    assert.throws(() => bankInventory(Buffer.from(bank), "happy"), {
      message: `bank scenario happy: ${message}`,
    });
  assert.equal(
    bankInventory(
      Buffer.from("## happy\n```\nAssertions:\n- **a:** A\n```"),
      "happy",
    ),
    null,
  );
  assert.deepEqual(
    entries(
      bankInventory(
        Buffer.from(
          "## happy\nAssertions:\n- **a:** A\n```\n  fake\n```\n  more",
        ),
        "happy",
      ),
    ),
    { a: "A" },
  );
  assert.deepEqual(
    entries(
      bankInventory(
        Buffer.from(
          "## happy\n### first\nAssertions:\n- **a:** A\n### second\n- **b:** B",
        ),
        "happy",
      ),
    ),
    { a: "A" },
  );
});

// oracle: TestCycleBankInventoryStopsAtArtifacts
test("negative: bankInventory stops at Artifacts: and keeps the declared assertion", () => {
  const bank = Buffer.from(
    "## happy\nAssertions:\n- **H-1:** Original one.\n- **H-2:** Original two.\nArtifacts:\n- **H-1:** turn 1, source `a`, output `outputs/a`\n\n",
  );
  const inventory = entries(bankInventory(bank, "happy"));
  assert.deepEqual(inventory, {
    "H-1": "Original one.",
    "H-2": "Original two.",
  });
  const declarations = bankArtifactDeclarations(bank, "happy");
  assert.equal(declarations?.length, 1);
  assert.ok(declarations![0]!.assertion_id in inventory!);
});

async function writeCards(
  t: { after(fn: () => Promise<void>): void },
  overrides: Record<string, Parameters<typeof testScorecard>[0]> = {},
) {
  const output = await tempDir(t);
  for (const scenario of scenarios) {
    await mkdir(join(output, scenario), { recursive: true });
    await writeScorecardFile(
      join(output, scenario, "claude.scorecard.json"),
      testScorecard({
        provider: "claude",
        requestedModel: "model-a",
        asset,
        scenario,
        ...overrides[scenario],
      }),
    );
  }
  return output;
}

test("cardCount counts every valid card of the provider", async (t) => {
  const output = await writeCards(t);
  assert.equal(await cardCount(output, asset, ["claude"], kindForAsset), 4);
});

// oracle: TestNormalizedCardReadersDistinguishMissingAndUnreadable (missing card)
test("cardCount counts a missing card as absent", async (t) => {
  const output = await writeCards(t);
  await rm(join(output, "edge", "claude.scorecard.json"));
  assert.equal(await cardCount(output, asset, ["claude"], kindForAsset), 3);
});

test("negative: a later card with another requested_model counts as absent", async (t) => {
  const output = await writeCards(t, {
    adversarial: { requestedModel: "model-b" },
  });
  assert.equal(await cardCount(output, asset, ["claude"], kindForAsset), 3);
});

test("negative: the first scenario's card pins the provider's model", async (t) => {
  const output = await writeCards(t, { happy: { requestedModel: "model-b" } });
  assert.equal(await cardCount(output, asset, ["claude"], kindForAsset), 1);
});

test("negative: a card of another asset counts as absent", async (t) => {
  const output = await writeCards(t, {
    edge: { asset: "skills/other/SKILL.md" },
  });
  assert.equal(await cardCount(output, asset, ["claude"], kindForAsset), 3);
});

test("negative: a malformed card counts as absent", async (t) => {
  const output = await writeCards(t);
  await writeFile(join(output, "edge", "claude.scorecard.json"), "{");
  assert.equal(await cardCount(output, asset, ["claude"], kindForAsset), 3);
});

// oracle: TestNormalizedCardReadersEnforceExactLimit
test("negative: a card of exactly 1 MiB counts and one byte more does not", async (t) => {
  const output = await tempDir(t);
  const card = testScorecard({
    provider: "copilot",
    asset,
    scenario: "happy",
    highestRisk: "",
  });
  const growth =
    MaxNormalizedScorecardBytes - marshalNormalizedScorecard(card).length;
  const exact = marshalNormalizedScorecard({
    ...card,
    highestRisk: "x".repeat(growth),
  });
  assert.equal(exact.length, MaxNormalizedScorecardBytes);
  const file = join(output, "happy", "copilot.scorecard.json");
  await writeAt(file, exact);
  assert.equal(await cardCount(output, asset, ["copilot"], kindForAsset), 1);
  // A trailing space keeps the JSON valid, so rejection proves the byte bound.
  await writeFile(file, Buffer.concat([exact, Buffer.from(" ")]));
  assert.equal(await cardCount(output, asset, ["copilot"], kindForAsset), 0);
});

// oracle: TestNormalizedCardReadersDistinguishMissingAndUnreadable
test("negative: a directory at the card path counts as absent", async (t) => {
  const output = await tempDir(t);
  await mkdir(join(output, "happy", "copilot.scorecard.json"), {
    recursive: true,
  });
  assert.equal(await cardCount(output, asset, ["copilot"], kindForAsset), 0);
});
