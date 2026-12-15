import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { RUBRIC_FILE } from "./target.ts";
import { withAgenticsPrompt } from "./testing/recorded-prompt.ts";
import {
  fixtureCases,
  normalizeRoots,
  prepareFixtureCase,
} from "./fixtures/fixture-repo.ts";

type TreeEntry = { kind: "file" | "symlink"; bytes: Buffer };
const cli = fileURLToPath(new URL("../cli/main.ts", import.meta.url));
const goldens = fileURLToPath(new URL("./fixtures/golden/", import.meta.url));

function readTree(root: string): Map<string, TreeEntry> {
  const entries = new Map<string, TreeEntry>();
  let stat;
  try {
    stat = lstatSync(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return entries;
    throw error;
  }
  assert.ok(stat.isDirectory(), `${root}: expected a directory`);
  function walk(directory: string, prefix: string): void {
    const list = readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
      Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)),
    );
    for (const entry of list) {
      const absolute = join(directory, entry.name);
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(absolute, relative);
      else if (entry.isFile())
        entries.set(relative, { kind: "file", bytes: readFileSync(absolute) });
      else if (entry.isSymbolicLink())
        entries.set(relative, {
          kind: "symlink",
          bytes: readlinkSync(absolute, { encoding: "buffer" }),
        });
      else throw new Error(`${absolute}: unsupported golden entry kind`);
    }
  }
  walk(root, "");
  return entries;
}

for (const fixture of fixtureCases) {
  test(`packet golden ${fixture.name}`, (t) => {
    const scratch = realpathSync(
      mkdtempSync(join(tmpdir(), "agentics-packet-golden-")),
    );
    t.after(() => rmSync(scratch, { recursive: true, force: true }));
    const roots = prepareFixtureCase(scratch, fixture);
    const result = spawnSync(process.execPath, [cli, ...roots.argv], {
      cwd: roots.repo,
      encoding: "buffer",
      timeout: process.platform === "win32" ? 180_000 : 30_000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null, fixture.name);
    assert.equal(
      result.status,
      fixture.exit,
      `${fixture.name}: ${result.stderr}`,
    );
    const captured =
      fixture.exit === 0
        ? result.stdout
        : Buffer.concat([
            result.stdout,
            Buffer.from("\n--- stderr ---\n"),
            result.stderr,
          ]);
    let expected = readFileSync(join(goldens, fixture.name, "stdout.txt"));
    const expectedTree = readTree(join(goldens, fixture.name, "tree"));
    const expectedPrompt = expectedTree.get("prompt.md");
    if (expectedPrompt && expectedPrompt.kind === "file") {
      expectedTree.set("prompt.md", {
        kind: "file",
        bytes: Buffer.from(
          withAgenticsPrompt(expectedPrompt.bytes)
            .toString("latin1")
            .replaceAll("evals/skills/", ".github/evals/skills/"),
          "latin1",
        ),
      });
    }
    if (fixture.exit === 0 && !("configuration" in fixture)) {
      const legacyBankKey = `evals/skills/${fixture.skill}.md`;
      const movedBankKey = `.github/evals/skills/${fixture.skill}.md`;
      const bankEntry = expectedTree.get(legacyBankKey);
      if (bankEntry) {
        expectedTree.delete(legacyBankKey);
        expectedTree.set(movedBankKey, bankEntry);
        expectedTree.set("_eval/bank.md", bankEntry);
      }
      expectedTree.set("_eval/rubric.md", expectedTree.get(RUBRIC_FILE)!);
      const lines = expected.toString("latin1").split("\n");
      const trailingEmpty = lines.at(-1) === "" ? lines.pop() : undefined;
      const summary = lines.pop()!;
      const [firstLine, ...bodyLines] = lines;
      const updatedBody = [
        "_eval/bank.md",
        "_eval/rubric.md",
        ...bodyLines.map((line) =>
          line.replaceAll("evals/skills/", ".github/evals/skills/"),
        ),
      ].sort((a, b) =>
        Buffer.compare(Buffer.from(a, "latin1"), Buffer.from(b, "latin1")),
      );
      const updatedSummary = summary.replace(
        /\((\d+) files\)$/,
        (_, count) => `(${Number(count) + 2} files)`,
      );
      expected = Buffer.from(
        [
          firstLine,
          ...updatedBody,
          updatedSummary,
          ...(trailingEmpty !== undefined ? [""] : []),
        ].join("\n"),
        "latin1",
      );
    } else if (fixture.exit !== 0) {
      expected = Buffer.from(
        expected
          .toString("latin1")
          .replaceAll("evals/skills/", ".github/evals/skills/"),
        "latin1",
      );
    }
    assert.deepEqual(
      normalizeRoots(captured, roots),
      expected,
      `${fixture.name} streams`,
    );
    if (fixture.exit === 0) assert.deepEqual(result.stderr, Buffer.alloc(0));
    else
      assert.doesNotMatch(
        result.stderr.toString(),
        /no such file or directory|cannot find the file/i,
      );
    const actualTree = readTree(roots.out);
    assert.deepEqual(actualTree, expectedTree, `${fixture.name} tree`);
  });
}
