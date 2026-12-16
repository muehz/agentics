import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

test("the JavaScript guard permits only internal and bundled workspace fixtures", (t) => {
  const repo = mkdtempSync(join(tmpdir(), "evals-tracked-javascript-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args: string[]) => {
    const result = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  };
  const write = (file: string) => {
    const destination = join(repo, file);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, "");
  };
  const check = () => {
    const result = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "check-tracked-javascript.ts")],
      { cwd: repo, encoding: "utf8" },
    );
    assert.ifError(result.error);
    return result;
  };

  git("init", "-q");
  write("untracked.js");
  for (const file of [
    "entry.ts",
    "packet/fixtures/legacy.mjs",
    "fixtures/scaffold/init-minimal/files/src/index.mjs",
  ]) {
    write(file);
    git("add", "--", file);
  }
  const cleanIndex = check();
  assert.equal(cleanIndex.status, 0, cleanIndex.stderr);

  const javascript = [
    "fixtures/bad.js",
    "fixtures/example.js",
    "fixtures/scaffold/files/index.mjs",
    "fixtures/scaffold/init-minimal/helper.mjs",
    "fixtures/testdata/legacy.mjs",
    "main.js",
    "other fixtures/worker.mjs",
    "scripts/fixtures/worker.mjs",
    "tool.cjs",
  ];
  for (const file of javascript) {
    write(file);
    git("add", "--", file);
  }
  const rejected = check();
  assert.equal(rejected.status, 1, rejected.stderr);
  assert.deepEqual(
    rejected.stderr.trim().split(/\r?\n/).slice(1),
    javascript.map((file) => JSON.stringify(file)),
  );
});

test("the JavaScript guard accepts an optional target directory argument", (t) => {
  const repo = mkdtempSync(join(tmpdir(), "evals-tracked-javascript-arg-"));
  const outside = mkdtempSync(
    join(tmpdir(), "evals-tracked-javascript-outside-"),
  );
  t.after(() => {
    rmSync(repo, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
  const git = (...args: string[]) => {
    const result = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  };
  const write = (file: string) => {
    const destination = join(repo, file);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, "");
  };
  const checkTarget = (target: string) => {
    const result = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "check-tracked-javascript.ts"), target],
      { cwd: outside, encoding: "utf8" },
    );
    assert.ifError(result.error);
    return result;
  };

  git("init", "-q");
  for (const file of [
    "nested/packet/fixtures/legacy.mjs",
    "nested/fixtures/scaffold/init-minimal/files/src/index.mjs",
  ]) {
    write(file);
    git("add", "--", file);
  }
  const clean = checkTarget(join(repo, "nested"));
  assert.equal(clean.status, 0, clean.stderr);

  write("nested/main.js");
  git("add", "--", "nested/main.js");
  const rejected = checkTarget(join(repo, "nested"));
  assert.equal(rejected.status, 1, rejected.stderr);
  assert.deepEqual(rejected.stderr.trim().split(/\r?\n/).slice(1), [
    JSON.stringify("main.js"),
  ]);
});
