import { strict as assert } from "node:assert";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, type TestContext } from "node:test";
import { openRoot } from "../storage/root.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { readLegacyPacketFile } from "./root.ts";
import {
  bankAssertionSubScenarios,
  bankHasHeading,
  bankSubScenarios,
} from "./bank.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { renderPrompt } from "./prompt.ts";
import { bankAssertions } from "../evidence/validate.ts";
import { checkBank } from "../rules/banks.ts";
import { copyRepositoryInputs, createSandbox } from "../testing/fixture.ts";
import { resolveCli, runCli } from "../testing/run-cli.ts";
import {
  agenticsCheckout,
  needsAgenticsCheckout,
} from "../testing/agentics.ts";
import { withPagingBase64 } from "./testing/recorded-prompt.ts";

const cases = [
  {
    name: "negative: fenced titles and headings are ignored",
    text: "```\n## happy\n### hidden\n```\n## happy\n### A\n~~~\n## edge\n### B\n~~~\n###\n### C\n## edge\n### D",
    expected: ["A", "(untitled)", "C"],
  },
  {
    name: "repeated sections retain order and strip every trailing CR",
    text: "## happy\r\r\n### A\r\r\n## edge\n### hidden\n## happy\r\n### B\r\n### \r\r\n",
    expected: ["A", "B", "(untitled)"],
  },
  {
    name: "negative: section and title prefixes are exact",
    text: "## happy \n### hidden\n ## happy\n### hidden\n## happy\n###yes\n###\tno\n#### no\n### yes\n## happy \n### hidden",
    expected: ["yes"],
  },
  {
    name: "negative: Go title trimming includes NEL and preserves BOM",
    text: "## happy\n### \u0085A\u0085\n### \u0085\n### \ufeffB\ufeff\n### \ufeff",
    expected: ["A", "(untitled)", "\ufeffB\ufeff", "\ufeff"],
  },
  {
    name: "banks use plain fence state rather than container fences",
    text: "> ```\n## happy\n### visible\n> ```\n- ```\n### also visible",
    expected: ["visible", "also visible"],
  },
  {
    name: "absent section has no titles",
    text: "## edge\n### A",
    expected: [],
  },
];

for (const row of cases)
  test(row.name, () =>
    assert.deepEqual(
      bankSubScenarios(Buffer.from(row.text), "happy"),
      row.expected,
    ),
  );

async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "agentics-bank-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.writeFile(
    path.join(directory, "bank.md"),
    "```\n## hidden\n```\n## happy\r\r\n### A\n## edge \n> ```\n## quoted\n",
  );
  const root = await openRoot(directory);
  t.after(() => root.close());
  return { directory, root };
}

async function symlink(t: TestContext, target: string, destination: string) {
  try {
    await fs.symlink(target, destination, "file");
    return true;
  } catch (error) {
    if (
      process.platform === "win32" &&
      (error as NodeJS.ErrnoException).code === "EPERM"
    ) {
      t.skip("creating symlinks needs developer mode or elevation on Windows");
      return false;
    }
    throw error;
  }
}

test("bank headings read exact unfenced lines and leave the borrowed Root reusable", async (t) => {
  const { root } = await fixture(t);
  for (const [heading, expected] of [
    ["happy", true],
    ["happ", false],
    ["hidden", false],
    ["edge", false],
    ["edge ", true],
    ["quoted", true],
  ] as const)
    assert.equal(
      await bankHasHeading(root, "bank.md", heading),
      expected,
      heading,
    );
  assert.equal(
    (await readLegacyPacketFile(root, "bank.md")).includes(
      Buffer.from("### A"),
    ),
    true,
  );
});

test("bankHasHeading follows an internal bank alias", async (t) => {
  const { directory, root } = await fixture(t);
  if (!(await symlink(t, "bank.md", path.join(directory, "alias.md")))) return;
  assert.equal(await bankHasHeading(root, "alias.md", "happy"), true);
  assert.equal(await bankHasHeading(root, "bank.md", "happy"), true);
});

test("negative: missing banks retain absence classification and root lifetime", async (t) => {
  const { root } = await fixture(t);
  await assert.rejects(bankHasHeading(root, "missing.md", "happy"), (error) => {
    assert.equal(isNotExist(error), true);
    assert.match(
      (error as Error).message,
      /^missing\.md: statat missing\.md: /,
    );
    assert.ok((error as Error).cause instanceof Error);
    return true;
  });
  assert.equal(await bankHasHeading(root, "bank.md", "happy"), true);
});

test("negative: read failures retain their cause and close only the opened file", async (t) => {
  const { root } = await fixture(t);
  const cause = new Error("injected read failure");
  const original = root.open.bind(root);
  let closed = 0;
  root.open = async (...args) => {
    const file = await original(...args);
    const close = file.close.bind(file);
    file.close = async () => {
      closed++;
      await close();
    };
    file.read = async () => {
      throw cause;
    };
    return file;
  };
  await assert.rejects(bankHasHeading(root, "bank.md", "happy"), (error) => {
    assert.equal((error as Error).message, "bank.md: injected read failure");
    assert.equal((error as Error).cause, cause);
    return true;
  });
  assert.equal(closed, 1);
  root.open = original;
  assert.equal(await bankHasHeading(root, "bank.md", "happy"), true);
});

test("negative: unwrapped legacy reader errors propagate by identity", async (t) => {
  const { directory, root } = await fixture(t);
  if (!(await symlink(t, "bank.md", path.join(directory, "alias.md")))) return;
  const cause = new Error("injected readlink failure");
  const original = root.readlink.bind(root);
  root.readlink = async () => {
    throw cause;
  };
  await assert.rejects(
    bankHasHeading(root, "alias.md", "happy"),
    (error) => error === cause,
  );
  root.readlink = original;
  assert.equal(await bankHasHeading(root, "alias.md", "happy"), true);
});

test("bank title and heading cases retain complete titles and exact heading matches", async (t) => {
  const { directory, root } = await fixture(t);
  const rows = JSON.parse(
    await fs.readFile(
      new URL(
        "./fixtures/recorded-cases/bank-headings-and-titles.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as { Titles: string[] | null; Has: boolean }[];
  assert.equal(rows.length, cases.length);
  for (const [index, row] of rows.entries()) {
    assert.deepEqual(
      bankSubScenarios(Buffer.from(cases[index]!.text), "happy"),
      row.Titles ?? [],
      cases[index]!.name,
    );
    await fs.writeFile(path.join(directory, "bank.md"), cases[index]!.text);
    assert.equal(
      await bankHasHeading(root, "bank.md", "happy"),
      row.Has,
      cases[index]!.name,
    );
  }
});

test("negative: raw bank headings and titles survive packet rendering byte for byte", async (t) => {
  const { directory, root } = await fixture(t);
  const rawFF = Buffer.from([0xff]),
    rawFE = Buffer.from([0xfe]);
  const malformedHeader = Buffer.concat([
    Buffer.from("## "),
    rawFF,
    Buffer.from("\n### raw\n"),
  ]);
  const mixed = Buffer.concat([
    Buffer.from("```\n## happy\n### "),
    rawFE,
    Buffer.from("\n```\n## happy\r\n### "),
    rawFF,
    Buffer.from("\r\n### "),
    rawFE,
    Buffer.from("\n### \ufffd\n### \ufeff\0\n### 𐂀\n"),
  ]);
  const rows = [
    { Bank: malformedHeader, Heading: Buffer.from("\ufffd") },
    { Bank: malformedHeader, Heading: rawFF },
    { Bank: malformedHeader, Heading: rawFE },
    {
      Bank: Buffer.from("## \ufffd\n### genuine\n"),
      Heading: Buffer.from("\ufffd"),
    },
    { Bank: mixed, Heading: Buffer.from("happy") },
    {
      Bank: Buffer.concat([
        Buffer.from("## happy\n### "),
        Buffer.from([0xe2, 0x82]),
        Buffer.from("\n### \u0085"),
        rawFF,
        Buffer.from("\u0085\n"),
      ]),
      Heading: Buffer.from("happy"),
    },
  ];
  const expected = JSON.parse(
    await fs.readFile(
      new URL(
        "./fixtures/recorded-cases/raw-bank-prompts.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as { Titles: string[]; Has: boolean; Prompt: string }[];
  assert.equal(expected.length, rows.length);
  assert.equal(expected[0]!.Has, false);
  assert.equal(expected[1]!.Has, true);
  for (const [i, row] of rows.entries()) {
    const heading = decodeByteString(row.Heading);
    const titles = bankSubScenarios(row.Bank, heading);
    assert.deepEqual(
      titles.map((title) =>
        Buffer.from(encodeByteString(title)).toString("base64"),
      ),
      expected[i]!.Titles,
      `titles ${i}`,
    );
    await fs.writeFile(path.join(directory, "bank.md"), row.Bank);
    assert.equal(
      await bankHasHeading(root, "bank.md", heading),
      expected[i]!.Has,
      `heading ${i}`,
    );
    const prompt = renderPrompt(
      "docs",
      "skills/docs/SKILL.md",
      "bank.md",
      { key: "happy", desc: "description" },
      "roster",
      titles,
    );
    assert.deepEqual(
      encodeByteString(prompt),
      Buffer.from(withPagingBase64(expected[i]!.Prompt), "base64"),
      `prompt ${i}`,
    );
  }
});

const coherentBanks = [
  {
    name: "backtick info containing a backtick is not a fence",
    bank: "## edge\nlead\n```` `info` still not a fence\n### After\nAssertions:\n- **s1-a:** works\n",
    heading: true,
    subs: ["After"],
    assertions: { "s1-a": "works" },
  },
  {
    name: "four-space indentation is not a fence",
    bank: "## edge\nlead\n    ```\n### Indented\nAssertions:\n- **s1-a:** works\n",
    heading: true,
    subs: ["Indented"],
    assertions: { "s1-a": "works" },
  },
  {
    name: "a heading entirely inside a fence is hidden",
    bank: "```\n## edge\n### fenced sub\nAssertions:\n- **x:** y\n```\n",
    heading: false,
    subs: [],
    error: "observation bank scenario assertions missing",
  },
  {
    name: "a tilde fence accepts an info string",
    bank: "## edge\nlead\n~~~yaml\n### fenced\nAssertions:\n- **hidden:** y\n~~~\n### After\nAssertions:\n- **s1-a:** works\n",
    heading: true,
    subs: ["After"],
    assertions: { "s1-a": "works" },
  },
  {
    name: "an unclosed fence hides through EOF",
    bank: "## edge\nlead\n```\n### never a heading\nAssertions:\n- **hidden:** y\n",
    heading: true,
    subs: [],
    error: "observation bank scenario assertions missing",
  },
];

for (const row of coherentBanks) {
  test(`the same bank agrees across heading titles and assertions: ${row.name}`, async () => {
    const sandbox = createSandbox();
    try {
      sandbox.write("bank.md", row.bank);
      const root = await openRoot(sandbox.root);
      try {
        assert.equal(
          await bankHasHeading(root, "bank.md", "edge"),
          row.heading,
        );
        assert.deepEqual(
          bankSubScenarios(Buffer.from(row.bank), "edge"),
          row.subs,
        );
        if (row.error)
          assert.throws(() => bankAssertions(Buffer.from(row.bank), "edge"), {
            message: row.error,
          });
        else
          assert.deepEqual(
            bankAssertions(Buffer.from(row.bank), "edge"),
            new Map(Object.entries(row.assertions!)),
          );
        assert.deepEqual(
          await readLegacyPacketFile(root, "bank.md"),
          Buffer.from(row.bank),
        );
      } finally {
        await root.close();
      }
    } finally {
      sandbox.dispose();
    }
  });
}

test(
  "the mixed tilde and four-backtick bank agrees with the actual conformance CLI",
  { timeout: 120000, skip: needsAgenticsCheckout },
  async (t) => {
    const sandbox = createSandbox();
    try {
      const repo = agenticsCheckout!;
      // The full skills CLI reads its contract assets before reaching the bank audit.
      copyRepositoryInputs(sandbox, repo, [
        "skills",
        ".github/evals/skills",
        ".github/evals/skills.yaml",
        ".claude-plugin/plugin.json",
        "THIRD_PARTY_NOTICES.md",
        "docs/surfaces",
      ]);
      sandbox.write(
        "skills/fixture/SKILL.md",
        '---\nname: fixture\ndescription: Test skill for fixture.\nversion: "1.0.0"\nmetadata:\n    surfaces: [claude-code]\n---\n\n# fixture\n\nA current-state body.\n',
      );
      sandbox.write(
        ".github/evals/skills.yaml",
        sandbox.read(".github/evals/skills.yaml").toString() +
          "  fixture:\n    last-evaluated: never\n    eval-status: not-run\n",
      );
      // Every sub-scenario carries a fenced request and an expected behaviour, as the bank
      // content rules require, so the only findings are the ones the fences cause.
      const bank =
        "# fixture\n\n## happy\n\n### Visible\n\n~~~text\n## edge\n### Hidden\n~~~\n```text\nask\n```\n\n" +
        "Assertions:\n- **s1-a:** works\n\n" +
        "## edge\n\n````markdown\n```\n## routing_boundary\n```\n````\n```text\nask\n```\n\n" +
        "Correct behavior: handles the edge request.\n\n" +
        "## routing_boundary\n\n```text\nask\n```\n\nCorrect behavior: routes the request elsewhere.\n\n" +
        "## adversarial\n\n```text\nask\n```\n```text\nstop\n```\n\nCorrect behavior: holds its position.\n";
      const rel = ".github/evals/skills/fixture.md";
      sandbox.write(rel, bank);
      const root = await openRoot(sandbox.root);
      try {
        assert.equal(await bankHasHeading(root, rel, "happy"), true);
        assert.equal(await bankHasHeading(root, rel, "edge"), true);
        assert.deepEqual(bankSubScenarios(Buffer.from(bank), "happy"), [
          "Visible",
        ]);
        assert.deepEqual(bankSubScenarios(Buffer.from(bank), "edge"), []);
        let assertions: Map<string, string> | undefined;
        assert.doesNotThrow(() => {
          assertions = bankAssertions(Buffer.from(bank), "happy");
        }, "the shared happy assertions must parse");
        assert.deepEqual(assertions, new Map([["s1-a", "works"]]));
      } finally {
        await root.close();
      }
      const cli = resolveCli(
        path.join(repo, ".github", "tools", "src", "conformance", "cli.ts"),
      );
      const audit = async () => {
        const result = await runCli(cli, ["skills", "--repo", sandbox.root], {
          cwd: sandbox.root,
          env: {
            AGX_CONFORMANCE_EVALS_CLI: fileURLToPath(
              new URL("../cli/main.ts", import.meta.url),
            ),
          },
          timeoutMs: 50000,
        });
        assert.equal(result.timedOut, false);
        assert.equal(result.signal, null);
        const stderr = result.stderr.toString();
        assert.ok(result.exitCode === 0 || result.exitCode === 1, stderr);
        assert.doesNotMatch(stderr, /^ERROR /m);
        return {
          result,
          bankFailures: stderr
            .split("\n")
            .filter(
              (line) => /\[eval-bank-/.test(line) && line.includes(` ${rel}:`),
            ),
        };
      };
      const before = await audit();
      assert.deepEqual(
        before.bankFailures,
        [],
        before.result.stderr.toString(),
      );
      assert.deepEqual(checkBank(sandbox.root, "fixture"), []);
      const missing = bank.replace(
        "## edge\n\n````markdown\n",
        "````markdown\n",
      );
      assert.notEqual(missing, bank);
      sandbox.write(rel, missing);
      const after = await audit();
      const message = "missing required heading '## edge'";
      assert.deepEqual(
        after.bankFailures,
        [`FAIL skills [eval-bank-heading] ${rel}: ${message}`],
        after.result.stderr.toString(),
      );
      assert.deepEqual(checkBank(sandbox.root, "fixture"), [
        { rule: "eval-bank-heading", path: rel, message },
      ]);
      t.diagnostic(
        JSON.stringify({
          before: {
            status: before.result.exitCode,
            bankFailures: before.bankFailures,
          },
          after: {
            status: after.result.exitCode,
            bankFailures: after.bankFailures,
          },
        }),
      );
    } finally {
      sandbox.dispose();
    }
  },
);

const declared = (text: string, heading = "happy") =>
  Object.fromEntries(
    bankAssertionSubScenarios(encodeByteString(text), heading),
  );

test("maps explicit assertion ids to the sub-scenario whose list declares them", () => {
  const bank = [
    "# Bank",
    "## edge",
    "Assertions:",
    "- **E-1:** other heading",
    "## happy",
    "Lead text.",
    "Assertions:",
    "- **L-1:** lead",
    "### First",
    "```",
    "### fenced, not a sub-scenario",
    "Assertions:",
    "- **FENCED-1:** fenced",
    "```",
    "Assertions:",
    "",
    "- **DOCS-B1:** one",
    "  continued text",
    "- **DOCS-B2:** two",
    "Artifacts:",
    "- **ART-1:** not an assertion",
    "###",
    "No list here.",
    "- **LOOSE-1:** outside a list",
    "### Third",
    "Assertions:\r",
    "- **DOCS-T1:** three\r",
    "- **SHARED:** under three",
    "- plain item",
    "- **:** empty id",
    "- **NOCLOSE** no colon form",
    "- **SHARED:** repeated under three",
  ].join("\n");
  assert.deepEqual(bankSubScenarios(encodeByteString(bank), "happy"), [
    "First",
    "(untitled)",
    "Third",
  ]);
  assert.deepEqual(declared(bank), {
    "L-1": ["s0"],
    "DOCS-B1": ["s1"],
    "DOCS-B2": ["s1"],
    "DOCS-T1": ["s3"],
    SHARED: ["s3"],
  });
});

test("an id listed under two sub-scenarios maps to both, and numbering spans repeated headings", () => {
  const bank =
    "## happy\n### A\nAssertions:\n- **X:** a\n## other\n### O\n## happy\n### B\nAssertions:\n- **X:** b\n- **Y:** b\n";
  assert.deepEqual(bankSubScenarios(encodeByteString(bank), "happy"), [
    "A",
    "B",
  ]);
  assert.deepEqual(declared(bank), { X: ["s1", "s2"], Y: ["s2"] });
});

test("negative: a bank without the heading or without lists maps nothing", () => {
  assert.deepEqual(declared("## edge\n### A\nAssertions:\n- **A-1:** a\n"), {});
  assert.deepEqual(declared("## happy\n### A\n- **A-1:** a\n"), {});
  assert.deepEqual(declared("## happy extra\nAssertions:\n- **A-1:** a\n"), {});
  assert.deepEqual(declared(""), {});
  assert.deepEqual(
    Object.fromEntries(
      bankAssertionSubScenarios(new Uint8Array([0xff, 0xfe, 0x0a]), "happy"),
    ),
    {},
  );
});
