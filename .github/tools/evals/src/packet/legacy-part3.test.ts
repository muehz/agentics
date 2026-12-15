import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { test, after } from "node:test";
import { buildLegacy, collectFiles } from "./legacy.ts";
import { artifactPrompt } from "./artifact-prompt.ts";
import { openRoot, type Root } from "../storage/root.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { RUBRIC_FILE } from "./target.ts";
import { fixture, goldens, tree } from "./testing/legacy.ts";

if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}

test("negative: escapes are dropped and non-Markdown files are leaves", async (t) => {
  const { repo, out } = await fixture(t);
  await fs.writeFile(
    path.join(repo, "skills/docs/references/leaf.bin"),
    "[hidden](second.md)",
  );
  await fs.writeFile(
    path.join(repo, "skills/docs/SKILL.md"),
    `[escape](../../../secret.md)\n[leaf](references/leaf.bin)\n[upper](references/UPPER.MD)\n`,
  );
  await fs.writeFile(
    path.join(repo, "skills/docs/references/UPPER.MD"),
    "[hidden](second.md)",
  );
  const files = await buildLegacy(
    repo,
    "docs",
    "happy",
    out,
    3,
    artifactPrompt,
  );
  assert.ok(
    !files.some(
      (name) => name.endsWith("second.md") || name.includes("secret"),
    ),
  );
  for (const kept of [
    "skills/docs/references/leaf.bin",
    "skills/docs/references/UPPER.MD",
  ])
    assert.ok(
      files.some((name) => name.endsWith(kept)),
      kept,
    );
});

test("fresh sorted copy, fresh bank, awaited checkpoint, raw title bytes and callback-before-note", async (t) => {
  const { repo, out } = await fixture(t);
  const bankPath = ".github/evals/skills/docs.md";
  const bank = Buffer.concat([
    Buffer.from("## happy\r\n### fresh "),
    Buffer.from([0xfe, 0xff]),
    Buffer.from(" �\r\n"),
  ]);
  const rubric = Buffer.from([0, 0xff, 0x0d, 0x0a]);
  let invoked = false;
  const files = await buildLegacy(
    repo,
    "docs",
    "happy",
    out,
    2,
    (prompt, bytes, key) => {
      invoked = true;
      assert.deepEqual(bytes, bank);
      assert.equal(key, "happy");
      assert.ok(!prompt.includes("These files come from a skill"));
      assert.ok(
        Buffer.from(encodeByteString(prompt)).includes(
          Buffer.from([0xfe, 0xff]),
        ),
      );
      writeFileSync(path.join(repo, bankPath), "changed during rendering\n");
      writeFileSync(path.join(repo, RUBRIC_FILE), "changed during rendering\n");
      return prompt + decodeByteString(Buffer.from([0xfe, 0xff]));
    },
    {
      beforeCopy: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        await fs.writeFile(
          path.join(repo, "skills/docs/references/first.md"),
          Buffer.from([0, 255, 13, 10]),
        );
        await fs.writeFile(path.join(repo, bankPath), bank);
        await fs.writeFile(path.join(repo, RUBRIC_FILE), rubric);
      },
    },
  );
  assert.ok(invoked);
  assert.ok(files.includes("skills/docs/references/second.md"));
  for (const [rel, bytes] of [
    [bankPath, bank],
    [RUBRIC_FILE, rubric],
    ["_eval/bank.md", bank],
    ["_eval/rubric.md", rubric],
  ] as const)
    assert.deepEqual(await fs.readFile(path.join(out, rel)), bytes, rel);
  assert.deepEqual(
    await fs.readFile(path.join(out, "skills/docs/references/first.md")),
    Buffer.from([0, 255, 13, 10]),
  );
  const prompt = await fs.readFile(path.join(out, "prompt.md"));
  assert.ok(prompt.includes(Buffer.from([0xfe, 0xff])));
  assert.ok(
    prompt.indexOf(
      Buffer.from([0xfe, 0xff]),
      prompt.indexOf(Buffer.from([0xfe, 0xff])) + 2,
    ) < prompt.indexOf("These files come from a skill"),
  );
});

test("negative: selected grader input collisions leave the output untouched", async (t) => {
  for (const rel of [
    "_eval/bank.md",
    "_eval/rubric.md",
    "_eval",
    "_eval/bank.md/nested.md",
    "_eval/rubric.md/nested.md",
    "_EVAL/BaNk.MD",
    "_eVaL/RUBRIC.md/nested.md",
    "_EVAL",
  ])
    await t.test(rel, async (t) => {
      const { repo, out } = await fixture(t);
      const file = path.join(repo, rel);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.copyFile(
        path.join(
          repo,
          rel.includes("rubric") ? RUBRIC_FILE : ".github/evals/skills/docs.md",
        ),
        file,
      );
      await fs.writeFile(
        path.join(repo, "skills/docs/SKILL.md"),
        `[selected](../../${rel})\n`,
      );
      const build = () =>
        buildLegacy(repo, "docs", "happy", out, 1, artifactPrompt);
      const collision = {
        message: `${rel}: conflicts with reserved grader input path`,
      };
      await assert.rejects(build(), collision);
      await assert.rejects(fs.lstat(out), { code: "ENOENT" });
      await fs.mkdir(out);
      await assert.rejects(build(), collision);
      assert.deepEqual(await fs.readdir(out), []);
    });
});

test("legacy packets retain selected grader input siblings", async (t) => {
  const { repo, out } = await fixture(t);
  const sibling = "_eval/bank.md.notes";
  const bytes = Buffer.from("selected sibling\r\n");
  await fs.mkdir(path.join(repo, "_eval"));
  await fs.writeFile(path.join(repo, sibling), bytes);
  await fs.writeFile(
    path.join(repo, "_eval/bank.md"),
    "unselected source file",
  );
  await fs.writeFile(
    path.join(repo, "skills/docs/SKILL.md"),
    `[sibling](../../${sibling})\n`,
  );
  const files = await buildLegacy(
    repo,
    "docs",
    "happy",
    out,
    1,
    artifactPrompt,
  );
  assert.ok(files.includes(sibling));
  assert.deepEqual(await fs.readFile(path.join(out, sibling)), bytes);
  assert.deepEqual(
    await fs.readFile(path.join(out, "_eval/bank.md")),
    await fs.readFile(path.join(repo, ".github/evals/skills/docs.md")),
  );
});

test("negative: renderer failure retains copied tree and output probe errors do not preempt inputs", async (t) => {
  const { repo, out } = await fixture(t);
  await assert.rejects(
    buildLegacy(repo, "docs", "happy", out, 1, () => {
      throw new Error("renderer broken");
    }),
    { message: ".github/evals/skills/docs.md: renderer broken" },
  );
  const expected = await tree(path.join(goldens, "legacy-docs-happy-d1/tree"));
  delete expected["prompt.md"];
  if (expected["evals/skills/docs.md"]) {
    expected[".github/evals/skills/docs.md"] = expected["evals/skills/docs.md"];
    delete expected["evals/skills/docs.md"];
  }
  assert.deepEqual(await tree(out), expected);
  const fileOut = out + "file";
  await fs.writeFile(fileOut, "unchanged");
  await assert.rejects(
    buildLegacy(repo, "docs", "nope", fileOut, 1, artifactPrompt),
    {
      message:
        'scenario "nope" is not one of happy, edge, routing_boundary, adversarial',
    },
  );
  assert.equal(await fs.readFile(fileOut, "utf8"), "unchanged");
});

test("collector borrows root, discovers through the opened descriptor, and ignores each close error", async (t) => {
  const { repo } = await fixture(t);
  const target = "skills/docs/SKILL.md",
    bank = ".github/evals/skills/docs.md";
  await fs.writeFile(path.join(repo, target), "[first](references/first.md)\n");
  const root = await openRoot(repo);
  t.after(() => root.close());
  const closes = new Map<string, number>();
  let opens = 0;
  const borrowed: Root = Object.assign(Object.create(root) as Root, {
    close: async () => {
      throw new Error("collector closed root");
    },
    open: async (name: string, flags?: number) => {
      const handle = await root.open(name, flags);
      opens++;
      const close = handle.close.bind(handle);
      if (name.replaceAll("\\", "/") === target) {
        await fs.rename(
          path.join(repo, target),
          path.join(repo, target + ".old"),
        );
        await fs.writeFile(
          path.join(repo, target),
          "[new](references/fenced.md)\n",
        );
      }
      handle.close = async () => {
        closes.set(name, (closes.get(name) ?? 0) + 1);
        await close();
        throw new Error("ignored close");
      };
      return handle;
    },
  });
  const files = await collectFiles(borrowed, target, bank, 2);
  assert.ok(files.includes("skills/docs/references/first.md"));
  assert.ok(files.includes("skills/docs/references/second.md"));
  assert.ok(!files.includes("skills/docs/references/fenced.md"));
  assert.equal(opens, files.length);
  assert.ok([...closes.values()].every((n) => n === 1));
  assert.ok((await root.stat(target)).isFile());
});
