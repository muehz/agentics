import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test(
  "Windows temp lookup preserves native selection without child process permission",
  { skip: process.platform !== "win32" },
  (t) => {
    const root = mkdtempSync(join(tmpdir(), "evals-temp-path-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const preferred = join(root, "préféré-日");
    const secondary = join(root, "secondary");
    const profile = join(root, "profile");
    for (const directory of [preferred, secondary, profile])
      mkdirSync(directory);

    const moduleUrl = new URL("./temp-directory.ts", import.meta.url).href;
    const child = spawnSync(
      process.execPath,
      [
        "--permission",
        "--allow-fs-read=*",
        "--allow-addons",
        "--input-type=module",
        "-e",
        `
          const { join } = await import("node:path");
          const { tempDirectory } = await import(${JSON.stringify(moduleUrl)});
          const preferred = await tempDirectory();
          delete process.env.TMP;
          const secondary = await tempDirectory();
          const overlong = join(process.env.USERPROFILE, ...Array(3).fill("x".repeat(100)));
          process.env.TMP = overlong;
          process.env.TEMP = overlong;
          console.log(JSON.stringify([preferred, secondary, await tempDirectory()]));
        `,
      ],
      {
        env: {
          ...process.env,
          TMP: preferred,
          TEMP: secondary,
          USERPROFILE: profile,
        },
        encoding: "utf8",
        timeout: 15_000,
      },
    );
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(JSON.parse(child.stdout), [preferred, secondary, profile]);
  },
);
