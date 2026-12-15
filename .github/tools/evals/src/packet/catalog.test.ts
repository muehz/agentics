import { strict as assert } from "node:assert";
import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { test, type TestContext } from "node:test";
import { spawnSync } from "node:child_process";
import { FilesystemError } from "../platform/fs-error.ts";
import { catalog, SKILL_ROSTER, SKILL_CATEGORIES } from "./catalog.ts";
import { openRoot } from "../storage/root.ts";

async function fixture(t: TestContext, manifest?: string) {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "agentics-catalog-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.mkdir(path.join(directory, "skills"));
  await fs.mkdir(path.join(directory, ".claude-plugin"));
  if (manifest !== undefined)
    await fs.writeFile(
      path.join(directory, ".claude-plugin/plugin.json"),
      manifest,
    );
  const root = await openRoot(directory);
  t.after(() => root.close());
  return { directory, root };
}

test("negative: Go catalog preserves per-byte JSON replacement and malformed-byte diagnostics", async (t) => {
  const vectors = JSON.parse(
    await fs.readFile(
      new URL("./vectors/byte-boundary.json", import.meta.url),
      "utf8",
    ),
  ) as { catalogs: { name: string; manifest: string; error: string }[] };
  const { directory, root } = await fixture(t, "{}");
  const regular = await root.lstat(".claude-plugin/plugin.json");
  t.mock.method(root, "lstat", async () => regular);
  for (const vector of vectors.catalogs)
    await t.test(vector.name, async () => {
      await fs.writeFile(
        path.join(directory, ".claude-plugin/plugin.json"),
        Buffer.from(vector.manifest, "base64"),
      );
      await assert.rejects(catalog(root, "skill"), { message: vector.error });
    });
  assert.equal((await root.stat("skills")).isDirectory(), true);
});

test("catalog embeds all canonical rows, uses roster order and returns fresh categories", async (t) => {
  const { root } = await fixture(
    t,
    '{"skills":["./skills/git","./skills/docs"]}',
  );
  const result = await catalog(root, "skill");
  assert.equal(SKILL_ROSTER.split("\n").length, 26);
  assert.equal(SKILL_ROSTER.endsWith("\n"), false);
  assert.equal(
    result.roster,
    SKILL_ROSTER.split("\n")
      .filter((row) => /^- (docs|git):/.test(row))
      .join("\n"),
  );
  assert.deepEqual(result.categories, SKILL_CATEGORIES);
  result.categories[0]!.desc = "changed";
  assert.deepEqual((await catalog(root, "skill")).categories, SKILL_CATEGORIES);
  assert.equal((await root.stat("skills")).isDirectory(), true);
});

test("negative: inventory failures preserve encoded name order and unsupported kind", async (t) => {
  for (const [manifest, message] of [
    [
      '{"skills":["unknown-skill","unknown-skill"]}',
      'missing packet catalog description for "unknown-skill"',
    ],
    [
      '{"skills":["docs","docs","unknown"]}',
      'duplicate packet inventory name "docs"',
    ],
    ['{"skills":[]}', "empty packet inventory"],
    ["null", "empty packet inventory"],
  ]) {
    const { root } = await fixture(t, manifest);
    await assert.rejects(catalog(root, "skill"), { message });
  }
  const { root } = await fixture(t, "{}");
  await assert.rejects(catalog(root, "agent"), {
    message: 'unsupported packet catalog kind "agent"',
  });
});

test("fallback discovers directories with successful leaf metadata including directory leaves", async (t) => {
  const { directory, root } = await fixture(t);
  await fs.mkdir(path.join(directory, "skills/docs/SKILL.md"), {
    recursive: true,
  });
  await fs.mkdir(path.join(directory, "skills/notes"));
  assert.equal(
    (await catalog(root, "skill")).roster,
    SKILL_ROSTER.split("\n").find((row) => row.startsWith("- docs:")),
  );
});

test("skill catalog matches embedded text, typed assignment reuse, syntax and inventory expectations", async (t) => {
  const { directory, root } = await fixture(t, "{}");
  const all = SKILL_ROSTER.split("\n").map((row) =>
    row.slice(2, row.indexOf(": ")),
  );
  const cases = [
    JSON.stringify({ skills: all }),
    '{"skills":["git","docs"]}',
    '{"skills":["docs"],"unknown":{"x":1,"x":2}}',
    '{"skills":["docs"],"SKILLS":["git"]}',
    '{"SKILLS":["git"],"skills":["docs"]}',
    '{"ſKills":["docs"]}',
    '{"skills":["docs"],"skills":[null]}',
    '{"skills":["docs","git"],"skills":["docs"],"skills":[null,null]}',
    '{"skills":["docs"],"skills":[],"skills":[null]}',
    '{"skills":["docs"],"skills":null,"skills":[null]}',
    '{"skills":null}',
    '{"skills":[]}',
    "{}",
    "null",
    '{"skills":[null]}',
    '{"skills":["skills/docs/"]}',
    '{"skills":["x/../docs"]}',
    '{"skills":["docs",true],"skills":["docs"]}',
    '{"SKILLS":5,"skills":["docs"]}',
    '{"skills":[{}]}',
    '{"skills":{}}',
    "[]",
    "true",
    '"x"',
    '{"skills":[1],"later":}',
    '{"skills":[1]} false',
    "{} λ",
    "{} \u00a0",
    "{} \ufeff",
    '{} "x"',
    '{"skills":',
    "",
    '{"skills":["docs",]}',
    '{"skills":["docs"] "later":1}',
    '{"skills":["unknown","unknown"]}',
    '{"skills":["docs","docs","unknown"]}',
  ];
  const recorded = JSON.parse(
    await fs.readFile(
      new URL("./fixtures/recorded-cases/skill-catalog.json", import.meta.url),
      "utf8",
    ),
  ) as {
    roster: string;
    categories: { Key: string; Desc: string }[] | null;
    error: string;
  }[];
  // The roster now prints Agentics plugin-qualified skill commands and wording,
  // which the frozen Go engine predates. Updating those strings keeps every
  // other byte of the roster pinned to Go.
  const expected = recorded.map((row) => ({
    ...row,
    roster: ["challenge discern", "gate check", "review impact"]
      .reduce(
        (roster, command) =>
          roster.replaceAll(` /${command} mode`, ` /agentics:${command} mode`),
        row.roster,
      )
      .replaceAll("Agentics assets", "Agentics assets"),
  }));
  assert.equal(expected.length, cases.length);
  const regular = await root.lstat(".claude-plugin/plugin.json");
  // This matrix isolates typed decoding; native reader policy is exercised below.
  t.mock.method(root, "lstat", async () => regular);
  const mismatches: string[] = [];
  for (let i = 0; i < cases.length; i++) {
    await fs.writeFile(
      path.join(directory, ".claude-plugin/plugin.json"),
      cases[i]!,
    );
    const row = expected[i]!;
    try {
      if (row.error)
        await assert.rejects(
          catalog(root, "skill"),
          { message: row.error },
          cases[i],
        );
      else
        assert.deepEqual(
          await catalog(root, "skill"),
          {
            roster: row.roster,
            categories: row.categories!.map((category) => ({
              key: category.Key,
              desc: category.Desc,
            })),
          },
          cases[i]!,
        );
    } catch (error) {
      mismatches.push(
        cases[i] +
          "\n" +
          String(error) +
          " expected=" +
          JSON.stringify((error as { expected?: unknown }).expected) +
          " actual=" +
          String((error as { actual?: unknown }).actual),
      );
    }
  }
  assert.deepEqual(mismatches, []);
});

test("negative: manifest nonabsence errors propagate unchanged and leaf failures alone are skipped", async (t) => {
  const { root } = await fixture(t);
  const cause = new FilesystemError(
    "statat",
    ".claude-plugin",
    "permission",
    "denied",
  );
  t.mock.method(root, "lstat", async () => {
    throw cause;
  });
  t.mock.method(root, "readDir", async () => {
    throw new Error("must not fall back");
  });
  await assert.rejects(
    catalog(root, "skill"),
    (error) => error instanceof Error && error.cause === cause,
  );
  t.mock.restoreAll();
  t.mock.method(root, "readDir", async () => [
    { name: "unknown", isDirectory: true },
    { name: "docs", isDirectory: true },
    { name: "git", isDirectory: false },
  ]);
  t.mock.method(root, "stat", async (name: string) => {
    if (name.includes("unknown")) throw cause;
    return {
      isFile: () => false,
      isDirectory: () => false,
      isSymbolicLink: () => false,
      isIrregular: () => false,
    };
  });
  assert.equal(
    (await catalog(root, "skill")).roster,
    SKILL_ROSTER.split("\n").find((row) => row.startsWith("- docs:")),
  );
});

test("negative: malformed and directory manifests never trigger fallback", async (t) => {
  const { root, directory } = await fixture(t, "{");
  await fs.mkdir(path.join(directory, "skills/docs/SKILL.md"), {
    recursive: true,
  });
  await assert.rejects(catalog(root, "skill"), {
    message: "packet inventory: unexpected end of JSON input",
  });
  await fs.rm(path.join(directory, ".claude-plugin/plugin.json"));
  await fs.mkdir(path.join(directory, ".claude-plugin/plugin.json"));
  await assert.rejects(catalog(root, "skill"), {
    message: ".claude-plugin/plugin.json: not a regular file",
  });
  assert.equal((await root.stat("skills")).isDirectory(), true);
});

test("catalog reader follows a manifest alias and fallback metadata accepts a leaf alias", async (t) => {
  const { root, directory } = await fixture(t);
  await fs.mkdir(path.join(directory, "fixtures"), { recursive: true });
  await fs.writeFile(
    path.join(directory, "fixtures/catalog-source.js"),
    '{"skills":["docs"]}',
  );
  await fs.writeFile(
    path.join(directory, "manifest.json"),
    '{"skills":["git"]}',
  );
  try {
    await fs.symlink(
      "../manifest.json",
      path.join(directory, ".claude-plugin/plugin.json"),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EPERM") {
      t.skip("native symlink creation unavailable");
      return;
    }
    throw error;
  }
  assert.equal(
    (await catalog(root, "skill")).roster,
    SKILL_ROSTER.split("\n").find((row) => row.startsWith("- git:")),
  );
  await fs.unlink(path.join(directory, ".claude-plugin/plugin.json"));
  await fs.mkdir(path.join(directory, "skills/docs"));
  await fs.symlink(
    "../../fixtures/catalog-source.js",
    path.join(directory, "skills/docs/SKILL.md"),
  );
  assert.equal(
    (await catalog(root, "skill")).roster,
    SKILL_ROSTER.split("\n").find((row) => row.startsWith("- docs:")),
  );
});

test("negative: fallback excludes linked directories and failing leaves but accepts internal leaf aliases", async (t) => {
  const { root, directory } = await fixture(t);
  await fs.mkdir(path.join(directory, "target/SKILL.md"), { recursive: true });
  await fs.mkdir(path.join(directory, "skills/docs"));
  await fs.mkdir(path.join(directory, "skills/git"));
  await fs.mkdir(path.join(directory, "skills/review"));
  await fs.mkdir(path.join(directory, "skills/gate"));
  try {
    await fs.symlink(
      "../../target/SKILL.md",
      path.join(directory, "skills/docs/SKILL.md"),
      "dir",
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EPERM") {
      t.skip("native symlink creation unavailable");
      return;
    }
    throw error;
  }
  await fs.symlink("missing", path.join(directory, "skills/git/SKILL.md"));
  await fs.symlink(
    "../../../outside",
    path.join(directory, "skills/review/SKILL.md"),
  );
  await fs.symlink(
    path.join(directory, "target/SKILL.md"),
    path.join(directory, "skills/gate/SKILL.md"),
    "dir",
  );
  await fs.symlink(
    "../target",
    path.join(directory, "skills/unknown-linked"),
    "dir",
  );
  if (process.platform === "win32")
    await fs.symlink(
      path.join(directory, "target"),
      path.join(directory, "skills/unknown-junction"),
      "junction",
    );
  assert.equal(
    (await catalog(root, "skill")).roster,
    SKILL_ROSTER.split("\n").find((row) => row.startsWith("- docs:")),
  );
  assert.equal((await root.stat("skills")).isDirectory(), true);
});

test(
  "fallback accepts an unwritten FIFO leaf without content reads",
  { skip: process.platform === "win32", timeout: 10000 },
  async (t) => {
    const { root, directory } = await fixture(t);
    await fs.mkdir(path.join(directory, "skills/docs"));
    const create = spawnSync(
      "mkfifo",
      [path.join(directory, "skills/docs/SKILL.md")],
      { encoding: "utf8", timeout: 3000 },
    );
    assert.equal(create.status, 0, create.stderr);
    assert.equal(
      (await catalog(root, "skill")).roster,
      SKILL_ROSTER.split("\n").find((row) => row.startsWith("- docs:")),
    );
  },
);
