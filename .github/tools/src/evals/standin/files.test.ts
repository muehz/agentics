import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileProgram } from "./files.ts";
import type { DispatchFile } from "./script.ts";

test("the container program preflights the batch, refuses links and checks old content", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dispatch-files-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const apply = (files: DispatchFile[]) =>
    spawnSync(process.execPath, ["--input-type=commonjs", "-e", fileProgram], {
      cwd: dir,
      input: JSON.stringify(files),
      encoding: "utf8",
    });
  mkdirSync(join(dir, "src"));
  symlinkSync(join(dir, "src"), join(dir, "linked"), "junction");
  const file = { path: "src/one", content: "literal $HOME\n" };
  const target = join(dir, file.path);
  writeFileSync(target, "old");
  assert.match(
    apply([{ ...file, path: "linked/out" }]).stderr,
    /invalid parent/,
  );
  assert.match(
    apply([{ ...file, path: "src/new" }, file]).stderr,
    /file already exists/,
  );
  assert.equal(existsSync(join(dir, "src/new")), false);
  assert.match(
    apply([{ ...file, beforeSha256: "0".repeat(64) }]).stderr,
    /does not match beforeSha256/,
  );
  assert.equal(readFileSync(target, "utf8"), "old");
  const run = apply([
    { ...file, beforeSha256: createHash("sha256").update("old").digest("hex") },
    { ...file, path: "src/new" },
  ]);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(readFileSync(target, "utf8"), file.content);
  assert.equal(readFileSync(join(dir, "src/new"), "utf8"), file.content);
});
