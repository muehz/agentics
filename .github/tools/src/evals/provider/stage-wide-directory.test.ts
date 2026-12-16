import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { openStageSource } from "./stage-source.ts";
import { openStageParent } from "./stage-root.ts";

async function populate(directory: string) {
  const names = Array.from(
    { length: 1800 },
    (_, i) => String(i).padStart(4, "0") + "x".repeat(185),
  );
  for (let i = 0; i < names.length; i += 60)
    await Promise.all(
      names
        .slice(i, i + 60)
        .map((name) => fs.writeFile(path.join(directory, name), "owned")),
    );
  return names;
}
const options = {
  skip: process.platform !== "win32" ? "Windows native name transport" : false,
  timeout: 90000,
};
test(
  "negative: staging source enumerates a real directory beyond the old response cap",
  options,
  async () => {
    const home = await fs.mkdtemp(path.join(tmpdir(), "agentics-stage-wide-"));
    try {
      const names = await populate(home);
      const source = await openStageSource(home);
      try {
        assert.deepEqual(
          (await source.readDir(".")).map((entry) => entry.name).sort(),
          names,
        );
      } finally {
        await source.close();
      }
    } finally {
      await fs.rm(home, { recursive: true, force: true });
    }
  },
);
test(
  "negative: cleanup receives the full native listing before a controlled entry failure",
  options,
  async () => {
    const home = await fs.mkdtemp(path.join(tmpdir(), "agentics-stage-wide-"));
    const failure = new Error("entry metadata sentinel");
    let observed = false;
    const parent = await openStageParent(home, {
      async lstat(location) {
        if (path.basename(location).startsWith("0000x")) {
          observed = true;
          throw failure;
        }
        return fs.lstat(location, { bigint: true });
      },
    });
    try {
      const token = await parent.createDirectoryExclusive(
        "agentics-evals-stage-" + "A".repeat(26),
      );
      await token.verify();
      await populate(path.join(home, "agentics-evals-stage-" + "A".repeat(26)));
      await assert.rejects(
        token.removeOwnedTree(),
        (error) => error === failure,
      );
      assert.ok(
        observed,
        "cleanup must get past native enumeration to the actual entry",
      );
    } finally {
      await parent.close();
      await fs.rm(home, { recursive: true, force: true });
    }
  },
);
