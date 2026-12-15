import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test, after } from "node:test";
import { buildLegacy, collectFiles } from "./legacy.ts";
import { artifactPrompt } from "./artifact-prompt.ts";
import { catalog } from "./catalog.ts";
import { openRoot, type Root } from "../storage/root.ts";
import { compareBytes } from "../encoding/text.ts";
import { RUBRIC_FILE, SKILL_RUNNER_FILE } from "./target.ts";
import { fixture, symlink, tree } from "./testing/legacy.ts";

if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}

test("collector uses BFS, lexical deduplication, wildcard-before-lookup and seed follow exclusions", async (t) => {
  const { repo } = await fixture(t);
  const target = "skills/docs/SKILL.md",
    bank = ".github/evals/skills/docs.md";
  await fs.writeFile(
    path.join(repo, target),
    "[a](references/first.md)\n[b](references/backtick.md)\n[a](references/first.md)\n[w](references/*.md)\n[d](references/directory)\n[m](references/missing.md)\n",
  );
  await fs.writeFile(path.join(repo, bank), "[never](../../bank-only.md)\n");
  await fs.writeFile(
    path.join(repo, RUBRIC_FILE),
    "[never](../../../../rubric-only.md)\n",
  );
  await fs.writeFile(path.join(repo, "bank-only.md"), "bank decoy");
  await fs.writeFile(path.join(repo, "rubric-only.md"), "rubric decoy");
  await fs.writeFile(
    path.join(repo, SKILL_RUNNER_FILE),
    "[yes](../../../../outside.md)\n",
  );
  const root = await openRoot(repo);
  t.after(() => root.close());
  const looked: string[] = [],
    opened: string[] = [];
  const wrapped: Root = Object.assign(Object.create(root) as Root, {
    lstat: async (name: string) => {
      looked.push(name);
      return root.lstat(name);
    },
    open: async (name: string, flags?: number) => {
      opened.push(name.replaceAll("\\", "/"));
      return root.open(name, flags);
    },
  });
  const files = await collectFiles(wrapped, target, bank, 2);
  assert.deepEqual(opened, [
    target,
    bank,
    RUBRIC_FILE,
    SKILL_RUNNER_FILE,
    "skills/docs/references/first.md",
    "skills/docs/references/backtick.md",
    "skills/docs/references/directory",
    "outside.md",
    "skills/docs/references/second.md",
  ]);
  assert.ok(!looked.some((name) => name.includes("*")));
  assert.equal(
    files.filter((name) => name === "skills/docs/references/first.md").length,
    1,
  );
});

for (const [name, fails] of [
  [
    "fresh post-copy bank rendering and owned root close occur after renderer failure",
    true,
  ],
  [
    "grader bank alias preserves the copy-time bytes when the renderer sees a later bank",
    false,
  ],
] as const)
  test(name, async (t) => {
    const { repo, out } = await fixture(t);
    let closes = 0,
      bankOpens = 0;
    const bank = ".github/evals/skills/docs.md",
      replacement = Buffer.from("## happy\n### After copy\n");
    const original = await fs.readFile(path.join(repo, bank));
    const result = buildLegacy(
      repo,
      "docs",
      "happy",
      out,
      0,
      (prompt, bytes) => {
        assert.deepEqual(bytes, replacement);
        assert.match(prompt, /s1: After copy/);
        if (fails) throw new Error("stop after fresh read");
        return prompt;
      },
      {
        catalog: async (root, kind) => {
          const close = root.close.bind(root),
            open = root.open.bind(root);
          root.close = async () => {
            closes++;
            await close();
            throw new Error("ignored root close");
          };
          root.open = async (name, flags) => {
            const handle = await open(name, flags);
            if (name.replaceAll("\\", "/") === bank && ++bankOpens === 3) {
              const close = handle.close.bind(handle);
              handle.close = async () => {
                await close();
                await fs.writeFile(path.join(repo, bank), replacement);
              };
            }
            return handle;
          };
          return catalog(root, kind);
        },
      },
    );
    if (fails)
      await assert.rejects(result, {
        message: `${bank}: stop after fresh read`,
      });
    else {
      await result;
      assert.deepEqual(
        await fs.readFile(path.join(out, "_eval/bank.md")),
        original,
      );
    }
    assert.equal(closes, 1);
    assert.equal(bankOpens, 4);
    assert.deepEqual(await fs.readFile(path.join(out, bank)), original);
  });

test("negative: internal aliases copy under lexical names; external aliases fail", async (t) => {
  const { repo, out, base } = await fixture(t);
  const alias = "skills/docs/references/alias.md";
  if (!(await symlink(t, "first.md", path.join(repo, alias)))) return;
  await fs.writeFile(
    path.join(repo, "skills/docs/SKILL.md"),
    "[alias](references/alias.md)\n",
  );
  const files = await buildLegacy(
    repo,
    "docs",
    "happy",
    out,
    2,
    artifactPrompt,
  );
  assert.ok(files.includes(alias));
  assert.ok(files.includes("skills/docs/references/second.md"));
  assert.ok(!files.includes("skills/docs/references/first.md"));
  await fs.rm(path.join(repo, alias));
  await fs.writeFile(path.join(base, "outside.md"), "secret");
  await symlink(t, "../../../../outside.md", path.join(repo, alias));
  await assert.rejects(
    buildLegacy(repo, "docs", "happy", out + "external", 2, artifactPrompt),
    { message: `${alias}: path escapes from parent` },
  );
});

test("negative: copy-time alias swap fails after earlier sorted files remain published", async (t) => {
  const { repo, out, base } = await fixture(t);
  const probe = path.join(repo, "probe");
  if (!(await symlink(t, "outside.md", probe))) return;
  await fs.rm(probe);
  await fs.writeFile(path.join(base, "outside.md"), "secret");
  const rel = "skills/docs/references/first.md";
  await assert.rejects(
    buildLegacy(repo, "docs", "happy", out, 2, artifactPrompt, {
      beforeCopy: async () => {
        await fs.rm(path.join(repo, rel));
        await fs.symlink(
          "../../../../outside.md",
          path.join(repo, rel),
          "file",
        );
      },
    }),
    { message: `${rel}: path escapes from parent` },
  );
  const output = await tree(out);
  assert.deepEqual(Object.keys(output).sort(compareBytes), [
    ".github/evals/skills/docs.md",
    "outside.md",
    "skills/docs/SKILL.md",
    "skills/docs/references/backtick.md",
  ]);
  assert.ok(
    !Object.values(output).some((bytes) => bytes.equals(Buffer.from("secret"))),
  );
});
