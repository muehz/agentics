import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { windowsAdapter } from "./windows.ts";

for (const [label, value] of [
  ["relative", String.raw`Windows`],
  ["drive-less rooted", String.raw`\Windows`],
]) {
  test(
    `negative: Windows adapter rejects a ${label} SYSTEMROOT before launching`,
    {
      skip:
        process.platform !== "win32" && "Windows Job objects require Windows",
    },
    async () => {
      const original = process.env.SYSTEMROOT;
      process.env.SYSTEMROOT = value;
      try {
        await assert.rejects(
          windowsAdapter.launch(
            {
              command: process.execPath,
              args: ["--version"],
              cwd: tmpdir(),
              env: {},
              stdout: { capture: 1024 },
              stderr: { capture: 1024 },
              cleanupTimeoutMs: 1000,
            },
            { stdout: "pipe", stderr: "pipe" },
          ),
          /windows job launcher failed: absolute SYSTEMROOT is required/,
        );
      } finally {
        if (original === undefined) delete process.env.SYSTEMROOT;
        else process.env.SYSTEMROOT = original;
      }
    },
  );
}
