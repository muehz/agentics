import assert from "node:assert/strict";
import { test } from "node:test";
import { redactFile } from "./redaction.ts";
import { windowsReadBounded, windowsWriteFile } from "./windows-native-io.ts";

test(
  "negative: empty paths use Go native ENOENT before helper availability",
  { skip: process.platform !== "win32" },
  async () => {
    const prior = process.env.SystemRoot;
    try {
      process.env.SystemRoot = "C:\\agentics-missing-system-root";
      const native = "The system cannot find the file specified.";
      await assert.rejects(windowsReadBounded("", 16 << 20), {
        message: `open : open : ${native}`,
      });
      await assert.rejects(windowsWriteFile("", Buffer.from("synthetic")), {
        message: `open : ${native}`,
      });
      await assert.rejects(
        redactFile("", [{ name: "FAKE", value: "synthetic-credential" }]),
        { message: `redact : open : open : ${native}\nopen : ${native}` },
      );
    } finally {
      if (prior === undefined) delete process.env.SystemRoot;
      else process.env.SystemRoot = prior;
    }
  },
);
