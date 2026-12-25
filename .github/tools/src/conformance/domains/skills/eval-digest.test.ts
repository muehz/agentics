/** Pins the offline digest format against synthetic checkout inputs. */
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { mutateFile, writeFile } from "../../testing/files.ts";
import {
  canLinkDirectory,
  DIRECTORY_LINK_SKIP,
  linkDirectory,
  removeTree,
} from "../../testing/host.ts";
import { FAMILY } from "./eval-check.ts";
import { checkEvalDigests, computeEvalDigest } from "./eval-digest.ts";
import { checkEvalRecord } from "./eval-record.ts";

const RECORD = ".github/evals/skills.yaml";
const BANK = ".github/evals/skills/demo.md";
const ASSET = "skills/demo/SKILL.md";
const REFS = "skills/demo/references";
const NESTED = REFS + "/nested/\u03a9.md";
const DIGEST =
  "f7894c6d489f1071dcca90d7ccc7d64a94c9acbc47a67eebf986871a8ac3bf2e";
const bank = ["happy", "edge", "routing_boundary", "adversarial"]
  .map(
    (category) =>
      "## " +
      category +
      "\n\n```text\nHandle the " +
      category +
      " request.\n```\n\nCorrect behavior: handles the request.\n",
  )
  .join("\n");

function fixture(t: TestContext, eol = "\n", references = true): string {
  const root = mkdtempSync(path.join(tmpdir(), "agx-digest-"));
  t.after(() => removeTree(root));
  const put = (rel: string, text: string) =>
    writeFile(root, rel, text.replaceAll("\n", eol));
  put(
    RECORD,
    "model-ladders-reviewed: 2026-10-07\nsettings:\n  copilot-model: example\n  copilot-version: 1.2.3\nskills:\n  demo:\n    last-evaluated: 2026-10-07\n    eval-status: passing\n    grading-method: separate-provider-v1\n    eval-digest: " +
      DIGEST +
      "\n",
  );
  put(ASSET, "---\nname: demo\n---\n# Demo\n");
  put(BANK, bank);
  if (references) {
    put(NESTED, "caf\u00e9\n");
    // Preserve non-UTF-8 bytes and a lone carriage return.
    writeFileSync(
      path.join(root, REFS, "z.bin"),
      Buffer.from([255, 0, 13, 88, ...Buffer.from(eol)]),
    );
  }
  return root;
}

async function findings(root: string) {
  return (
    await FAMILY.run(root, { families: [], evalsCheck: () => [] })
  ).filter((f) => f.rule === "eval-digest");
}

for (const [label, eol] of [
  ["LF", "\n"],
  ["CRLF", "\r\n"],
] as const) {
  test("passing skill matches the known digest with " + label, async (t) => {
    const root = fixture(t, eol);
    assert.equal(computeEvalDigest(root, "demo"), DIGEST);
    assert.deepEqual(await findings(root), []);
  });
}

test("references are optional and other skill files are excluded", (t) => {
  const root = fixture(t, "\n", false);
  writeFile(root, "skills/demo/scripts/run.ts", "example");
  assert.equal(
    computeEvalDigest(root, "demo"),
    "873190b5f81dc18dc239f4b9984fd438c7e22db0cc6309e485140d1aa59c0b23",
  );
});

test("the in-repo digest covers owned linked guidance outside references and ignores other skills", (t) => {
  const root = fixture(t);
  const script = "skills/demo/scripts/run.sh";
  const other = "skills/other/references/guide.md";
  writeFile(
    root,
    ASSET,
    "[run](scripts/run.sh) [other](../other/references/guide.md)\n",
  );
  writeFile(root, script, "first\n");
  writeFile(root, other, "other v1\n");
  const before = computeEvalDigest(root, "demo");
  writeFile(root, other, "other v2\n");
  assert.equal(computeEvalDigest(root, "demo"), before);
  writeFile(root, script, "second\n");
  assert.notEqual(computeEvalDigest(root, "demo"), before);
});

const changes: [string, (root: string) => void, RegExp][] = [
  [
    "missing passing digest",
    (root) => mutateFile(root, RECORD, "    eval-digest: " + DIGEST + "\n", ""),
    /passing requires eval-digest/,
  ],
  [
    "stale passing digest",
    (root) => mutateFile(root, RECORD, DIGEST, "a".repeat(64)),
    /does not match/,
  ],
  [
    "skill metadata change",
    (root) => mutateFile(root, ASSET, "name: demo", "name: changed"),
    /does not match/,
  ],
  [
    "skill body change",
    (root) => mutateFile(root, ASSET, "# Demo", "# Changed"),
    /does not match/,
  ],
  [
    "nested reference change",
    (root) => writeFile(root, NESTED, "changed"),
    /does not match/,
  ],
  [
    "nested reference rename",
    (root) =>
      renameSync(
        path.join(root, NESTED),
        path.join(root, REFS, "nested/new.md"),
      ),
    /does not match/,
  ],
  [
    "reference addition",
    (root) => writeFile(root, REFS + "/new.txt", ""),
    /does not match/,
  ],
  [
    "reference deletion",
    (root) => unlinkSync(path.join(root, NESTED)),
    /does not match/,
  ],
  [
    "bank text change",
    (root) => mutateFile(root, BANK, "happy request", "normal request"),
    /does not match/,
  ],
  [
    "missing pinned bank",
    (root) => unlinkSync(path.join(root, BANK)),
    /\.github\/evals\/skills\/demo\.md: does not exist/,
  ],
];

test("a directory in place of a bank invalidates the digest and stops the audit", async (t) => {
  const root = fixture(t);
  assert.deepEqual(await findings(root), []);
  unlinkSync(path.join(root, BANK));
  writeFile(root, BANK + "/child", "example");
  const before = readFileSync(path.join(root, RECORD));
  assert.deepEqual(checkEvalDigests(root, checkEvalRecord(root).entries), [
    {
      rule: "eval-digest",
      path: RECORD,
      message:
        "skills.demo: cannot verify passing evaluation: .github/evals/skills/demo.md: not a regular file",
    },
  ]);
  await assert.rejects(findings(root), {
    message: /^skills: reading \.github\/evals\/skills\/demo\.md: /,
  });
  assert.deepEqual(readFileSync(path.join(root, RECORD)), before);
});

test("the digest requires a skill file", (t) => {
  const root = fixture(t);
  unlinkSync(path.join(root, ASSET));
  assert.throws(
    () => computeEvalDigest(root, "demo"),
    /skills\/demo\/SKILL\.md: does not exist/,
  );
});

test("rejects invalid skill names before looking up inputs", (t) => {
  assert.throws(
    () => computeEvalDigest(fixture(t), "../demo"),
    /invalid skill name/,
  );
});

test(
  "a linked bank directory stops the audit",
  { skip: canLinkDirectory() ? false : DIRECTORY_LINK_SKIP },
  async (t) => {
    const root = fixture(t);
    const original = path.join(root, "original");
    const dir = path.join(root, ".github/evals/skills");
    renameSync(dir, original);
    assert.ok(linkDirectory(original, dir));
    await assert.rejects(
      findings(root),
      /\.github\/evals\/skills: passes through a link/,
    );
  },
);

for (const [label, change, reason] of changes) {
  test("offline eval-digest rejects " + label, async (t) => {
    const root = fixture(t);
    assert.deepEqual(await findings(root), []);
    change(root);
    const before = readFileSync(path.join(root, RECORD));
    const errors = await findings(root);
    assert.deepEqual(
      errors.map((f) => f.path),
      [RECORD],
    );
    assert.match(errors[0]!.message, /^skills\.demo: /);
    assert.match(errors[0]!.message, reason);
    assert.deepEqual(readFileSync(path.join(root, RECORD)), before);
  });
}

for (const status of ["not-run", "needs-revision"]) {
  test("keeps a historical digest for " + status, async (t) => {
    const root = fixture(t);
    mutateFile(
      root,
      RECORD,
      status === "not-run"
        ? "eval-status: passing\n    grading-method: separate-provider-v1\n"
        : "eval-status: passing\n",
      `eval-status: ${status}\n`,
    );
    writeFile(root, NESTED, "changed");
    const before = readFileSync(path.join(root, RECORD));
    assert.deepEqual(await findings(root), []);
    assert.deepEqual(readFileSync(path.join(root, RECORD)), before);
  });
}

for (const rel of [REFS, REFS + "/nested"]) {
  test(
    "rejects a link at " + rel,
    { skip: canLinkDirectory() ? false : DIRECTORY_LINK_SKIP },
    async (t) => {
      const root = fixture(t);
      const target = path.join(root, "original");
      renameSync(path.join(root, rel), target);
      assert.ok(linkDirectory(target, path.join(root, rel)));
      const errors = await findings(root);
      assert.deepEqual(
        errors.map((f) => f.path),
        [RECORD],
      );
      assert.ok(
        errors[0]!.message.includes(rel + ": symlinks are not supported"),
      );
    },
  );
}
