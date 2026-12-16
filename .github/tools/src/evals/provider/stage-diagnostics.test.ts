import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { openStageParent, type StageParent } from "./stage-root.ts";

test("native failed owned removal retains original spelling without a borrowed descriptor alias", async () => {
  const home = await fs.mkdtemp(path.join(tmpdir(), "agentics-stage-error-"));
  const name = "agentics-evals-stage-" + "A".repeat(26);
  const stage = path.join(home, name);
  let parent: StageParent | undefined;
  try {
    parent = await openStageParent(home, {
      async readDir(location) {
        const entries = await fs.readdir(location);
        if (location === stage)
          await fs.writeFile(path.join(location, "late"), "owned late output");
        return entries;
      },
    });
    const token = await parent.createDirectoryExclusive(name);
    await token.verify();
    await assert.rejects(token.removeOwnedTree(), (error) => {
      const native = error as NodeJS.ErrnoException & {
        cause?: NodeJS.ErrnoException;
      };
      assert.ok(!native.message!.includes("/proc/self/fd/"), native.message);
      assert.ok(!native.message!.includes("/dev/fd/"), native.message);
      assert.ok(!native.message!.includes("/.vol/"), native.message);
      assert.ok(native.message!.includes(stage), native.message);
      assert.ok(
        native.code === "ENOTEMPTY" || native.cause?.code === "ENOTEMPTY",
      );
      return true;
    });
  } finally {
    await parent?.close();
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("identity-operation seams retain the original temporary-root spelling", async () => {
  const home = await fs.mkdtemp(
    path.join(tmpdir(), "agentics-stage-spelling-"),
  );
  const original = home + path.sep + "." + path.sep;
  const name = "agentics-evals-stage-" + "A".repeat(26);
  const seen: string[] = [];
  let parent: StageParent | undefined;
  try {
    parent = await openStageParent(original, {
      async lstat(label) {
        seen.push(label);
        return fs.lstat(label, { bigint: true });
      },
    });
    const token = await parent.createDirectoryExclusive(name);
    await token.verify();
    await token.removeOwnedTree();
    assert.ok(seen.includes(original));
    assert.ok(seen.includes(original + name), JSON.stringify(seen));
  } finally {
    await parent?.close();
    await fs.rm(home, { recursive: true, force: true });
  }
});
