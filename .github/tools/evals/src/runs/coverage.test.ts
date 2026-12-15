import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Scorecard } from "../results/scorecard.ts";
import { testScorecard } from "../results/testing.ts";
import { memoryRoot, type Tree } from "../storage/testing.ts";
import {
  formatSubScenarioCoverage,
  packetSubScenarios,
  readPacketSubScenarios,
  retainedSubScenarioCoverage,
  subScenarioCoverageFrom,
  subScenarioIds,
} from "./coverage.ts";

const header = "Sub-scenarios under this heading:";

test("reads the contiguous list under the header in listed order", () => {
  assert.deepEqual(
    subScenarioIds(
      `intro\n${header}\n- s2: second\n- s1: first\n- s10: tenth\n`,
    ),
    ["s2", "s1", "s10"],
  );
});

test("a prompt without the header, or an empty prompt, lists nothing", () => {
  assert.deepEqual(subScenarioIds("- s1: only\n- s2: lines\n"), []);
  assert.deepEqual(subScenarioIds(""), []);
  assert.deepEqual(subScenarioIds(new Uint8Array()), []);
  assert.deepEqual(subScenarioIds(`${header}\n`), []);
  assert.deepEqual(subScenarioIds(header), []);
});

// oracle: TestSubScenarioIDsUsesOnlyContiguousList (the list stops at a non-item)
test("negative: the list ends at the first line that is not a sub-scenario item", () => {
  for (const stop of [
    "",
    "text",
    "- s3 no colon",
    "  - s3: indented",
    "* s3: bullet",
  ]) {
    assert.deepEqual(
      subScenarioIds(`${header}\n- s1: a\n${stop}\n- s2: b\n`),
      ["s1"],
      JSON.stringify(stop),
    );
  }
});

test("negative: only a line that is exactly the header opens the list", () => {
  for (const near of [
    ` ${header}`,
    `${header} `,
    `${header}x`,
    header.toLowerCase(),
    "Sub-scenarios under this heading",
    `## ${header}`,
  ])
    assert.deepEqual(
      subScenarioIds(`${near}\n- s1: a\n`),
      [],
      JSON.stringify(near),
    );
});

// oracle: TestSubScenarioIDsUsesOnlyContiguousList (items before the header)
test("items before the header do not count, and a second block is never read", () => {
  assert.deepEqual(
    subScenarioIds(
      `- s9: before\n${header}\n- s1: a\n\nmore\n${header}\n- s2: b\n`,
    ),
    ["s1"],
  );
  assert.deepEqual(subScenarioIds(`${header}\n${header}\n- s1: a\n`), []);
});

// oracle: TestSubScenarioIDsUsesOnlyContiguousList (a repeated id)
test("negative: repeated ids are listed once, at their first position", () => {
  assert.deepEqual(
    subScenarioIds(
      `${header}\n- s1: a\n- s2: b\n- s1: again\n- s3: c\n- s2: again\n`,
    ),
    ["s1", "s2", "s3"],
  );
});

test("negative: carriage returns are removed from the end of each line", () => {
  assert.deepEqual(subScenarioIds(`${header}\r\n- s1: a\r\n- s2: b\r\n`), [
    "s1",
    "s2",
  ]);
  assert.deepEqual(subScenarioIds(`${header}\r\r\n- s1: a\r\r\n`), ["s1"]);
  // A carriage return inside a line is content, so it is not a line break.
  assert.deepEqual(subScenarioIds(`${header}\n- s1: a\r- s2: b\n`), ["s1"]);
  assert.deepEqual(subScenarioIds(`${header}\n\r\n- s1: a\n`), []);
});

test("negative: an item needs s, ASCII digits, a colon and a space", () => {
  const items = ["- s1: ok", "- s1:no-space", "- s: none", "- S1: upper"];
  assert.deepEqual(
    subScenarioIds(`${header}\n${items[0]}\n${items[1]}\n- s2: x\n`),
    ["s1"],
  );
  assert.deepEqual(subScenarioIds(`${header}\n${items[2]}\n`), []);
  assert.deepEqual(subScenarioIds(`${header}\n${items[3]}\n`), []);
  assert.deepEqual(subScenarioIds(`${header}\n- s١: arabic digit\n`), []);
  assert.deepEqual(subScenarioIds(`${header}\n- s1a: letters\n`), []);
  assert.deepEqual(subScenarioIds(`${header}\n- s1: \n- s2: x`), ["s1", "s2"]);
  assert.deepEqual(subScenarioIds(`${header}\n- s007: zeros kept\n`), ["s007"]);
});

test("negative: bytes are read as they are, so invalid UTF-8 cannot hide or create an item", () => {
  const bytes = (...parts: (string | number[])[]) =>
    Buffer.concat(
      parts.map((p) =>
        typeof p === "string" ? Buffer.from(p) : Buffer.from(p),
      ),
    );
  assert.deepEqual(
    subScenarioIds(
      bytes(`x\n${header}\n- s1: bad `, [0xff, 0xfe, 0xc3], "\n- s2: ok\n"),
    ),
    ["s1", "s2"],
  );
  // An invalid byte inside the header line means it is not the header.
  assert.deepEqual(
    subScenarioIds(
      bytes("Sub-scenarios under this heading", [0xff], ":\n- s1: a\n"),
    ),
    [],
  );
  // An invalid byte in front of the item prefix ends the list.
  assert.deepEqual(
    subScenarioIds(bytes(`${header}\n`, [0xff], "- s1: a\n- s2: b\n")),
    [],
  );
  // The replacement character written out is not the same as an invalid byte, and neither matches.
  assert.deepEqual(subScenarioIds(bytes(`${header}\n�- s1: a\n`)), []);
});

test("a byte order mark stays part of the first line", () => {
  assert.deepEqual(
    subScenarioIds(Buffer.from(`\uFEFF${header}\n- s1: a\n`)),
    [],
  );
  assert.deepEqual(
    subScenarioIds(Buffer.from(`${header}\n\uFEFF- s1: a\n`)),
    [],
  );
  assert.deepEqual(
    subScenarioIds(Buffer.from(`\uFEFFintro\n${header}\n- s1: a\n`)),
    ["s1"],
  );
});

test("reads a view into a larger buffer and multi-byte text after the prefix", () => {
  const body = Buffer.from(`${header}\n- s1: café \u{1f600}\n- s2: b\n`);
  const padded = Buffer.concat([
    Buffer.from("zzzz"),
    body,
    Buffer.from("zzzz"),
  ]);
  assert.deepEqual(subScenarioIds(padded.subarray(4, 4 + body.length)), [
    "s1",
    "s2",
  ]);
  assert.deepEqual(subScenarioIds(new Uint8Array(body)), ["s1", "s2"]);
});

const pinned = (bank: string) =>
  `Pinned scenario bank: ${bank}\n\n${header}\n- s1: A\n- s2: B\n`;
const bankText = "## happy\n### A\nAssertions:\n- **A-X:** a\n### B\n";

test("packet sub-scenarios read the pinned bank relative to the packet", async () => {
  const reads: string[] = [];
  const packet = await packetSubScenarios(
    "happy",
    pinned("_eval/bank.md"),
    async (rel) => {
      reads.push(rel);
      return Buffer.from(bankText);
    },
  );
  assert.deepEqual(reads, ["_eval/bank.md"]);
  assert.deepEqual(packet.ids, ["s1", "s2"]);
  assert.deepEqual(Object.fromEntries(packet.declared), { "A-X": ["s1"] });
  const fromString = await packetSubScenarios(
    "happy",
    Buffer.from(pinned("bank.md\r")),
    async () => bankText,
  );
  assert.deepEqual(Object.fromEntries(fromString.declared), { "A-X": ["s1"] });
});

test("negative: an unreadable, unnamed or absent bank leaves the map empty", async () => {
  const unread = async () => {
    throw new Error("unexpected read");
  };
  for (const [prompt, read] of [
    [pinned("bank.md"), async () => Promise.reject(new Error("missing"))],
    [pinned("bank.md"), async () => null],
    [pinned("bank.md"), async () => Buffer.from("## edge\n")],
    [`${header}\n- s1: A\n`, unread],
    [pinned(""), unread],
    ["Pinned scenario bank: bank.md\nno list\n", unread],
  ] as const) {
    const packet = await packetSubScenarios("happy", prompt, read);
    assert.equal(packet.declared.size, 0, prompt);
  }
  const none = await packetSubScenarios("happy", null, unread);
  assert.deepEqual(none.ids, []);
  assert.equal(none.declared.size, 0);
});

const listing = (...ids: string[]) =>
  `Pinned scenario bank: _eval/bank.md\n\n${header}\n${ids.map((id) => `- ${id}: text`).join("\n")}\n`;

const cardWith = (scenario: string, ...ids: string[]): Scorecard =>
  testScorecard({
    scenario,
    assertions: ids.map((id) => ({
      id,
      text: "t",
      passed: true,
      evidence: '"e"',
    })),
  });

const declaringBank =
  "## happy\n### Build\nAssertions:\n- **DOCS-B1:** one\n### Refresh\nAssertions:\n- **DOCS-G1:** two\n";

const entries = (cells: Record<string, string> | null) =>
  Object.entries(cells!);

describe("subScenarioCoverageFrom", () => {
  test("prefix ids and a declared explicit id both count", async () => {
    const cells = await subScenarioCoverageFrom(
      ["happy"],
      ["claude"],
      { claude: { happy: cardWith("happy", "s1-a", "DOCS-G1") } },
      async () => listing("s1", "s2"),
      async () => declaringBank,
    );
    assert.deepEqual(entries(cells), [["claude", "happy 2/2"]]);
  });

  test("cells join in scenario order", async () => {
    const cells = await subScenarioCoverageFrom(
      ["edge", "happy"],
      ["claude"],
      {
        claude: {
          happy: cardWith("happy", "s1-a"),
          edge: cardWith("edge", "s1-x", "s2-x"),
        },
      },
      async () => listing("s1", "s2"),
    );
    assert.deepEqual(entries(cells), [["claude", "edge 2/2  happy 1/2"]]);
  });

  test("negative: a null prompt gives no ids and no read of the bank", async () => {
    const reads: string[] = [];
    const cells = await subScenarioCoverageFrom(
      ["happy", "edge"],
      ["claude"],
      {
        claude: {
          happy: cardWith("happy", "s1-a"),
          edge: cardWith("edge", "s1-a"),
        },
      },
      async (scenario) => (scenario === "happy" ? null : listing("s1")),
      async (scenario, rel) => {
        reads.push(`${scenario}:${rel}`);
        return null;
      },
    );
    assert.deepEqual(entries(cells), [["claude", "edge 1/1"]]);
    assert.deepEqual(reads, ["edge:_eval/bank.md"]);
    assert.equal(
      await subScenarioCoverageFrom(
        ["happy"],
        ["claude"],
        { claude: { happy: cardWith("happy", "s1-a") } },
        async () => null,
        async () => assert.fail("unexpected bank read"),
      ),
      null,
    );
  });

  test("negative: a rejecting prompt reader gives no cell and keeps the other scenarios", async () => {
    const reads: string[] = [];
    const cells = await subScenarioCoverageFrom(
      ["happy", "edge"],
      ["claude"],
      {
        claude: {
          happy: cardWith("happy", "s1-a"),
          edge: cardWith("edge", "s1-a"),
        },
      },
      async (scenario) => {
        if (scenario === "happy") throw new Error("unreadable prompt");
        return listing("s1", "s2");
      },
      async (scenario) => {
        reads.push(scenario);
        return null;
      },
    );
    assert.deepEqual(entries(cells), [["claude", "edge 1/2"]]);
    assert.deepEqual(reads, ["edge"]);
  });

  test("negative: no bank reader, a null bank reader and a rejecting bank reader count prefixes only", async () => {
    const run = (readBank?: () => Promise<string | null>) =>
      subScenarioCoverageFrom(
        ["happy"],
        ["claude"],
        { claude: { happy: cardWith("happy", "DOCS-B1", "s2-x") } },
        async () => listing("s1", "s2"),
        readBank,
      );
    assert.deepEqual(entries(await run()), [["claude", "happy 1/2"]]);
    assert.deepEqual(entries(await run(async () => null)), [
      ["claude", "happy 1/2"],
    ]);
    assert.deepEqual(
      entries(
        await run(async () => {
          throw new Error("unreadable bank");
        }),
      ),
      [["claude", "happy 1/2"]],
    );
    assert.deepEqual(entries(await run(async () => declaringBank)), [
      ["claude", "happy 2/2"],
    ]);
  });

  test("providers keep the given order and a provider without a card is omitted", async () => {
    const cells = await subScenarioCoverageFrom(
      ["happy"],
      ["copilot", "codex", "claude", "gemini"],
      {
        claude: { happy: cardWith("happy", "s1-a") },
        codex: { happy: null },
        copilot: { happy: cardWith("happy") },
      },
      async () => listing("s1"),
    );
    assert.deepEqual(entries(cells), [
      ["copilot", "happy 0/1"],
      ["claude", "happy 1/1"],
    ]);
  });

  test("negative: no cell anywhere is null", async () => {
    const cards = { claude: { happy: cardWith("happy", "s1-a") } };
    const prompt = async () => listing("s1");
    assert.equal(
      await subScenarioCoverageFrom(
        ["happy"],
        ["claude"],
        cards,
        async () => "no list here\n",
      ),
      null,
    );
    assert.equal(
      await subScenarioCoverageFrom(["happy"], ["claude"], {}, prompt),
      null,
    );
    assert.equal(
      await subScenarioCoverageFrom(["happy"], [], cards, prompt),
      null,
    );
    assert.equal(
      await subScenarioCoverageFrom([], ["claude"], cards, prompt),
      null,
    );
  });

  test("a scenario named like an Object member is an ordinary key", async () => {
    for (const name of ["__proto__", "constructor", "toString"]) {
      const before = Object.getOwnPropertyNames(Object.prototype).sort();
      const cells = await subScenarioCoverageFrom(
        [name],
        ["claude"],
        { claude: Object.fromEntries([[name, cardWith(name, "s1-a")]]) },
        async () => listing("s1", "s2"),
      );
      assert.deepEqual(entries(cells), [["claude", `${name} 1/2`]]);
      assert.deepEqual(
        Object.getOwnPropertyNames(Object.prototype).sort(),
        before,
        name,
      );
    }
  });

  test("the result is a plain object that equals a literal", async () => {
    const cells = await subScenarioCoverageFrom(
      ["happy"],
      ["codex"],
      { codex: { happy: cardWith("happy", "s1-a") } },
      async () => listing("s1", "s2"),
    );
    assert.deepEqual(cells, { codex: "happy 1/2" });
    assert.equal(Object.getPrototypeOf(cells), Object.prototype);
  });

  // Expectations observed by running printSubScenarioCoverage and
  // subScenarioCoverageCells from commit 257aa1b, where a provider named
  // `__proto__` loses its cell and every other name is an ordinary key.
  const rowOf = (name: string, cell: string) => `${name.padEnd(26)} ${cell}\n`;
  const heading = "\nsub-scenario coverage\n";

  for (const scenario of ["happy", "__proto__", "constructor"]) {
    const cell = `${scenario} 1/2`;
    const run = async (providers: string[]) => {
      const cards: Record<string, Record<string, Scorecard | null>> = {};
      for (const provider of providers)
        Object.defineProperty(cards, provider, {
          value: Object.fromEntries([[scenario, cardWith(scenario, "s1-a")]]),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      const cells = await subScenarioCoverageFrom(
        [scenario],
        providers,
        cards,
        async () => listing("s1", "s2"),
      );
      return { cells, block: formatSubScenarioCoverage(cells, providers) };
    };

    test(`a provider named __proto__ is dropped as before, scenario ${scenario}`, async () => {
      const alone = await run(["__proto__"]);
      assert.deepEqual(alone.cells, {});
      assert.equal(Object.getPrototypeOf(alone.cells), Object.prototype);
      assert.equal(alone.block, "");
      const both = await run(["__proto__", "codex"]);
      assert.deepEqual(both.cells, { codex: cell });
      assert.equal(Object.hasOwn(both.cells!, "__proto__"), false);
      assert.equal(both.block, heading + rowOf("codex", cell));
    });

    test(`a provider named like an Object member keeps its row, scenario ${scenario}`, async () => {
      for (const name of [
        "constructor",
        "toString",
        "prototype",
        "hasOwnProperty",
      ]) {
        const before = Object.getOwnPropertyNames(Object.prototype).sort();
        const alone = await run([name]);
        assert.deepEqual(alone.cells, { [name]: cell }, name);
        assert.equal(Object.getPrototypeOf(alone.cells), Object.prototype);
        assert.equal(alone.block, heading + rowOf(name, cell), name);
        const both = await run([name, "codex"]);
        assert.deepEqual(both.cells, { [name]: cell, codex: cell }, name);
        assert.deepEqual(Object.keys(both.cells!), [name, "codex"], name);
        assert.equal(
          both.block,
          heading + rowOf(name, cell) + rowOf("codex", cell),
          name,
        );
        assert.deepEqual(
          Object.getOwnPropertyNames(Object.prototype).sort(),
          before,
          name,
        );
      }
    });
  }
});

describe("formatSubScenarioCoverage", () => {
  test("null and unlisted providers give the empty string", () => {
    assert.equal(formatSubScenarioCoverage(null, ["claude"]), "");
    assert.equal(formatSubScenarioCoverage({ claude: "happy 1/1" }, []), "");
    assert.equal(
      formatSubScenarioCoverage({ claude: "happy 1/1" }, ["codex"]),
      "",
    );
    assert.equal(formatSubScenarioCoverage({}, ["claude"]), "");
  });

  test("rows follow the providers argument", () => {
    assert.equal(
      formatSubScenarioCoverage(
        { claude: "happy 1/2", codex: "edge 0/1", gemini: "happy 2/2" },
        ["codex", "copilot", "claude"],
      ),
      `\nsub-scenario coverage\n${"codex".padEnd(26)} edge 0/1\n${"claude".padEnd(26)} happy 1/2\n`,
    );
  });

  test("negative: names pad by code points and a long name gets one space", () => {
    const astral = "p\u{1f600}";
    const accented = "café";
    const long = "abcdefghijklmnopqrstuvwxyz0123";
    assert.equal(long.length, 30);
    assert.equal(
      formatSubScenarioCoverage(
        {
          [astral]: "happy 1/3",
          [accented]: "happy 2/3",
          [long]: "happy 0/3",
        },
        [astral, accented, long],
      ),
      [
        "",
        "sub-scenario coverage",
        `${astral}${" ".repeat(24)} happy 1/3`,
        `${accented}${" ".repeat(22)} happy 2/3`,
        `${long} happy 0/3`,
        "",
      ].join("\n"),
    );
  });
});

const bound = 1 << 20;

const bankFor = (scenario: string) =>
  `## ${scenario}\n### Build\nAssertions:\n- **DOCS-B1:** one\n### Refresh\nAssertions:\n- **DOCS-G1:** two\n`;

const padded = (text: string, size: number) =>
  Buffer.concat([
    Buffer.from(text),
    Buffer.alloc(size - Buffer.byteLength(text), "x"),
  ]);

const files = (texts: Record<string, string>): Tree =>
  Object.fromEntries(
    Object.entries(texts).map(([path, text]) => [path, Buffer.from(text)]),
  );

const declaredOf = (packet: { declared: Map<string, string[]> }) =>
  Object.fromEntries(packet.declared);

const oneCard = (scenario: string) => ({
  claude: { [scenario]: cardWith(scenario, "s1-a", "DOCS-G1") },
});

const bothDeclared = { "DOCS-B1": ["s1"], "DOCS-G1": ["s2"] };

describe("readPacketSubScenarios", () => {
  test("a prompt of exactly the bound is read and one byte over is not", async () => {
    const root = memoryRoot({
      "packets/exact/prompt.md": padded(listing("s1", "s2"), bound),
      "packets/over/prompt.md": padded(listing("s1", "s2"), bound + 1),
    });
    const exact = await readPacketSubScenarios(root, ".", "exact");
    assert.deepEqual(exact.ids, ["s1", "s2"]);
    const over = await readPacketSubScenarios(root, ".", "over");
    assert.deepEqual(over.ids, []);
    assert.equal(over.declared.size, 0);
    assert.deepEqual(
      entries(
        await retainedSubScenarioCoverage({
          root,
          configurationRoot: ".",
          scenarios: ["exact"],
          providers: ["claude"],
          cards: { claude: { exact: cardWith("exact", "s1-a") } },
        }),
      ),
      [["claude", "exact 1/2"]],
    );
    assert.equal(
      await retainedSubScenarioCoverage({
        root,
        configurationRoot: ".",
        scenarios: ["over"],
        providers: ["claude"],
        cards: { claude: { over: cardWith("over", "s1-a") } },
      }),
      null,
    );
  });

  test("negative: an oversize bank counts prefixes only", async () => {
    const root = memoryRoot({
      "packets/happy/prompt.md": Buffer.from(listing("s1", "s2")),
      "packets/happy/_eval/bank.md": padded(bankFor("happy"), bound + 1),
      "packets/edge/prompt.md": Buffer.from(listing("s1", "s2")),
      "packets/edge/_eval/bank.md": padded(bankFor("edge"), bound),
    });
    const over = await readPacketSubScenarios(root, ".", "happy");
    assert.deepEqual(over.ids, ["s1", "s2"]);
    assert.equal(over.declared.size, 0);
    const exact = await readPacketSubScenarios(root, ".", "edge");
    assert.deepEqual(declaredOf(exact), bothDeclared);
    assert.deepEqual(
      entries(
        await retainedSubScenarioCoverage({
          root,
          configurationRoot: ".",
          scenarios: ["happy"],
          providers: ["claude"],
          cards: oneCard("happy"),
        }),
      ),
      [["claude", "happy 1/2"]],
    );
  });

  test("a configuration root is read under its own packets", async () => {
    const root = memoryRoot({
      "packets/happy/prompt.md": Buffer.from(listing("s1")),
      "controls/without_skill/packets/happy/prompt.md": Buffer.from(
        listing("s1", "s2"),
      ),
      "controls/without_skill/packets/happy/_eval/bank.md": Buffer.from(
        bankFor("happy"),
      ),
    });
    const plain = await readPacketSubScenarios(root, ".", "happy");
    assert.deepEqual(plain.ids, ["s1"]);
    assert.equal(plain.declared.size, 0);
    const control = await readPacketSubScenarios(
      root,
      "controls/without_skill",
      "happy",
    );
    assert.deepEqual(control.ids, ["s1", "s2"]);
    assert.deepEqual(declaredOf(control), bothDeclared);
    const absent = await readPacketSubScenarios(
      root,
      "controls/other",
      "happy",
    );
    assert.deepEqual(absent.ids, []);
  });

  test("negative: a pinned bank path that leaves the packet folder declares nothing", async () => {
    const root = memoryRoot({
      "packets/happy/prompt.md": Buffer.from(
        `Pinned scenario bank: ../x/bank.md\n\n${header}\n- s1: A\n- s2: B\n`,
      ),
      "packets/x/bank.md": Buffer.from(bankFor("happy")),
    });
    const packet = await readPacketSubScenarios(root, ".", "happy");
    assert.deepEqual(packet.ids, ["s1", "s2"]);
    assert.equal(packet.declared.size, 0);
  });

  test("a scenario name with a parent segment reads the cleaned packet folder", async () => {
    const root = memoryRoot({
      "packets/b/prompt.md": Buffer.from(listing("s1", "s2")),
      "packets/b/_eval/bank.md": Buffer.from(bankFor("a/../b")),
    });
    const packet = await readPacketSubScenarios(root, ".", "a/../b");
    assert.deepEqual(packet.ids, ["s1", "s2"]);
    assert.deepEqual(declaredOf(packet), bothDeclared);
  });

  test("a name that cleans to the packets folder reads the prompt directly under it", async () => {
    const root = memoryRoot({
      "packets/prompt.md": Buffer.from(listing("s1", "s2")),
      "packets/_eval/bank.md": Buffer.from(bankFor("a/..")),
    });
    const packet = await readPacketSubScenarios(root, ".", "a/..");
    assert.deepEqual(packet.ids, ["s1", "s2"]);
    assert.deepEqual(declaredOf(packet), bothDeclared);
  });

  test("a name that cleans to the configuration root reads that root prompt and refuses its pinned bank at the results root", async () => {
    const root = memoryRoot({
      "prompt.md": Buffer.from(listing("s1", "s2")),
      "_eval/bank.md": Buffer.from(bankFor("..")),
    });
    const packet = await readPacketSubScenarios(root, ".", "..");
    assert.deepEqual(packet.ids, ["s1", "s2"]);
    assert.equal(packet.declared.size, 0);
    assert.deepEqual(
      entries(
        await retainedSubScenarioCoverage({
          root,
          configurationRoot: ".",
          scenarios: [".."],
          providers: ["claude"],
          cards: oneCard(".."),
        }),
      ),
      [["claude", ".. 1/2"]],
    );
  });

  test("a name that cleans to a control root reads that root prompt and its bank", async () => {
    const root = memoryRoot({
      "controls/without_skill/prompt.md": Buffer.from(listing("s1", "s2")),
      "controls/without_skill/_eval/bank.md": Buffer.from(bankFor("..")),
    });
    const packet = await readPacketSubScenarios(
      root,
      "controls/without_skill",
      "..",
    );
    assert.deepEqual(packet.ids, ["s1", "s2"]);
    assert.deepEqual(declaredOf(packet), bothDeclared);
  });

  test("a name that leaves a control root reads inside the results root", async () => {
    const root = memoryRoot({
      "packets/s/prompt.md": Buffer.from(listing("s1", "s2")),
      "packets/s/_eval/bank.md": Buffer.from(bankFor("../../../packets/s")),
    });
    const packet = await readPacketSubScenarios(
      root,
      "controls/without_skill",
      "../../../packets/s",
    );
    assert.deepEqual(packet.ids, ["s1", "s2"]);
    assert.deepEqual(declaredOf(packet), bothDeclared);
    // A folder that cleans to a leading `..` is refused by the bounded reader.
    const outside = await readPacketSubScenarios(
      memoryRoot({ "prompt.md": Buffer.from(listing("s1")) }),
      "controls/without_skill",
      "../../../..",
    );
    assert.deepEqual(outside.ids, []);
    assert.equal(outside.declared.size, 0);
  });

  test("a missing prompt gives an empty packet", async () => {
    const root = memoryRoot({ "packets/other/prompt.md": Buffer.from("x") });
    for (const [rootArg, scenario] of [
      [root, "absent"],
      [null, "happy"],
    ] as const) {
      const packet = await readPacketSubScenarios(rootArg, ".", scenario);
      assert.deepEqual(packet.ids, [], scenario);
      assert.equal(packet.declared.size, 0, scenario);
    }
  });
});

describe("retainedSubScenarioCoverage", () => {
  test("negative: an unreadable prompt gives no ids and keeps the other scenarios", async () => {
    const root = memoryRoot({
      "packets/dir/prompt.md": "dir",
      "packets/alias/Prompt.md": Buffer.from(listing("s1", "s2")),
      "packets/big/prompt.md": padded(listing("s1", "s2"), bound + 1),
      "packets/good/prompt.md": Buffer.from(listing("s1", "s2")),
    });
    const scenarios = ["dir", "alias", "big", "good", "missing"];
    for (const scenario of scenarios.slice(0, 3))
      assert.deepEqual(
        (await readPacketSubScenarios(root, ".", scenario)).ids,
        [],
        scenario,
      );
    const cells = await retainedSubScenarioCoverage({
      root,
      configurationRoot: ".",
      scenarios,
      providers: ["claude"],
      cards: {
        claude: Object.fromEntries(
          scenarios.map((scenario) => [scenario, cardWith(scenario, "s1-a")]),
        ),
      },
    });
    assert.deepEqual(entries(cells), [["claude", "good 1/2"]]);
  });

  test("a null root gives null", async () => {
    assert.equal(
      await retainedSubScenarioCoverage({
        root: null,
        configurationRoot: ".",
        scenarios: ["happy"],
        providers: ["claude"],
        cards: oneCard("happy"),
      }),
      null,
    );
  });

  test("the owner does not close the root", async () => {
    let closes = 0;
    const root = memoryRoot(
      {
        "packets/happy/prompt.md": Buffer.from(listing("s1", "s2")),
        "packets/happy/_eval/bank.md": Buffer.from(bankFor("happy")),
      },
      () => closes++,
    );
    await readPacketSubScenarios(root, ".", "happy");
    await readPacketSubScenarios(root, ".", "absent");
    const cells = await retainedSubScenarioCoverage({
      root,
      configurationRoot: ".",
      scenarios: ["happy", "absent"],
      providers: ["claude"],
      cards: oneCard("happy"),
    });
    assert.deepEqual(entries(cells), [["claude", "happy 2/2"]]);
    assert.equal(closes, 0);
  });

  test("the request form equals the reader form", async () => {
    const tree = files({
      "controls/without_skill/packets/happy/prompt.md": listing("s1", "s2"),
      "controls/without_skill/packets/happy/_eval/bank.md": bankFor("happy"),
      "controls/without_skill/packets/edge/prompt.md": listing("s1"),
    });
    const root = memoryRoot(tree);
    const scenarios = ["happy", "edge", "absent"];
    const providers = ["copilot", "claude", "gemini"];
    const cards = {
      claude: {
        happy: cardWith("happy", "s1-a", "DOCS-G1"),
        edge: cardWith("edge", "s1-a"),
        absent: cardWith("absent", "s1-a"),
      },
      copilot: { happy: cardWith("happy", "s2-a") },
    };
    const expected = await subScenarioCoverageFrom(
      scenarios,
      providers,
      cards,
      async (scenario) =>
        tree[`controls/without_skill/packets/${scenario}/prompt.md`] ?? null,
      async (scenario, rel) =>
        tree[`controls/without_skill/packets/${scenario}/${rel}`] ?? null,
    );
    const actual = await retainedSubScenarioCoverage({
      root,
      configurationRoot: "controls/without_skill",
      scenarios,
      providers,
      cards,
    });
    assert.deepEqual(entries(actual), [
      ["copilot", "happy 1/2"],
      ["claude", "happy 2/2  edge 1/1"],
    ]);
    assert.deepEqual(entries(actual), entries(expected));
  });
});
