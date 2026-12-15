/** Replay the same synthetic checkouts offline and, on explicit request, against the pinned engine CLI. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { Failure } from "../../check.ts";
import { writeFile } from "../../testing/files.ts";
import { git } from "../../testing/git-checkout.ts";
import { removeTree } from "../../testing/host.ts";
import {
  FAMILY,
  evalsMainEntry,
  parseEvalsCheck,
  trustedRoot,
} from "./eval-check.ts";
import { computeEvalDigest } from "./eval-digest.ts";

type Files = Record<string, string | null>;
type Vector = {
  name: string;
  files: Files;
  verdict: "pass" | "fail";
  failures: [string, string][];
};

const data: {
  pin: string;
  files: Files;
  vectors: Vector[];
  digests: (Vector & { digest: string })[];
} = JSON.parse(
  readFileSync(new URL("./eval-vectors.json", import.meta.url), "utf8"),
);
const compare = process.env.AGX_COMPARE_EVALS === "1";
const paths = new Set([
  "skills/echo/SKILL.md",
  "skills/echo/references/nested/Ω.md",
  "evals/skills.yaml",
  "evals/skills/README.md",
  "evals/skills/echo.md",
  "evals/skills/echo.tolerated.tsv",
]);

function pinnedCLI(pin: string): string {
  const root = process.env.AGX_EVALS_ROOT;
  assert.ok(
    root && path.isAbsolute(root),
    "set AGX_EVALS_ROOT to the pinned checkout",
  );
  assert.equal(
    git(root, "rev-parse", "HEAD").trim(),
    pin,
    "wrong engine revision",
  );
  assert.equal(
    git(root, "status", "--porcelain", "--untracked-files=all"),
    "",
    "engine checkout must be clean",
  );
  return evalsMainEntry(root);
}

function check(vector: Vector, producer: string, failures: Failure[]) {
  // Sort the pairs as a multiset. Diagnostic wording and emission order can differ.
  const actual = failures.map(({ rule, path }) => [rule, path]).sort();
  assert.deepEqual(actual, vector.failures.toSorted(), producer);
  assert.equal(failures.length ? "fail" : "pass", vector.verdict, producer);
}

function checkEngine(cli: string, root: string, vector: Vector) {
  const result = spawnSync(
    process.execPath,
    [cli, "check", "--repo", root, "--json"],
    { encoding: "utf8", windowsHide: true },
  );
  if (result.error) throw result.error;
  assert.equal(result.status, vector.verdict === "pass" ? 0 : 1, result.stderr);
  check(vector, "engine", parseEvalsCheck(result.stdout));
  if ("digest" in vector) {
    const digest = execFileSync(
      process.execPath,
      [cli, "digest", "--repo", root, "--skill", "echo"],
      { encoding: "utf8", windowsHide: true },
    );
    assert.equal(digest, vector.digest + "\n", "engine digest");
  }
}

test(compare ? "pinned engine parity" : "offline eval parity", async (t) => {
  const pin = readFileSync(
    path.join(trustedRoot(), "evals/engine-commit.txt"),
    "utf8",
  ).trim();
  assert.match(pin, /^[0-9a-f]{40}$/);
  assert.equal(
    data.pin,
    pin,
    "refresh the synthetic vectors against the pinned revision",
  );
  assert.ok(
    data.vectors.length && data.digests.length,
    "missing eval parity evidence",
  );
  for (const vector of data.digests)
    assert.match(vector.digest, /^[0-9a-f]{64}$/, vector.name);
  const cli = compare ? pinnedCLI(pin) : undefined;
  for (const vector of [...data.vectors, ...data.digests]) {
    await t.test(vector.name, async (t) => {
      const root = mkdtempSync(path.join(tmpdir(), "agx-parity-"));
      t.after(() => removeTree(root));
      for (const [file, text] of Object.entries({
        ...data.files,
        ...vector.files,
      })) {
        assert.ok(paths.has(file), "unexpected synthetic file");
        if (text !== null) writeFile(root, file, text);
      }
      const failures = await FAMILY.run(root, {
        families: [],
        evalsCheck: () => [],
      });
      if ("digest" in vector)
        assert.equal(
          computeEvalDigest(root, "echo"),
          vector.digest,
          "mirror digest",
        );
      check(vector, "mirror", failures);
      if (cli) checkEngine(cli, root, vector);
    });
  }
});
