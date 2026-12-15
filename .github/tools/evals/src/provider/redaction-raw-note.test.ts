import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decodeByteString } from "../encoding/byte-string.ts";
import { redactFile } from "./redaction.ts";
import { windowsReadBounded } from "./windows-native-io.ts";

test(
  "negative: POSIX raw FF failure note preserves Go bytes",
  { skip: process.platform === "win32" },
  async () => {
    const rawPath = Buffer.from([0x2f, 0x74, 0x6d, 0x70, 0x2f, 0xff]);
    const name = decodeByteString(rawPath);
    let captured: Uint8Array | undefined;
    await assert.rejects(
      redactFile(name, [{ name: "FAKE", value: "synthetic-fixture-secret" }], {
        open: async () => {
          throw new Error("synthetic");
        },
        overwrite: async (_path, bytes) => {
          captured = Buffer.from(bytes);
        },
      }),
    );
    assert.deepEqual(
      captured,
      Buffer.concat([
        Buffer.from("Redaction failed: open "),
        rawPath,
        Buffer.from(": synthetic\n"),
      ]),
    );
  },
);

test(
  "negative: Windows size-limit failure note preserves raw WTF-8 path bytes",
  {
    skip: process.platform !== "win32",
    timeout: 120_000,
  },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentics-raw-redaction-"));
    const rawPath = Buffer.concat([
      Buffer.from(join(dir, "stream-")),
      Buffer.from([0xed, 0xb3, 0xbe]),
    ]);
    const name = decodeByteString(rawPath);
    const expected = Buffer.concat([
      Buffer.from("Redaction failed: read "),
      rawPath,
      Buffer.from(": input exceeds 16777216-byte limit\n"),
    ]);
    try {
      writeFileSync(rawPath, Buffer.alloc((16 << 20) + 1));
      await assert.rejects(
        redactFile(name, [{ name: "FAKE", value: "synthetic-fixture-secret" }]),
        {
          message: `redact ${name}: read ${name}: input exceeds 16777216-byte limit`,
        },
      );
      assert.deepEqual(readFileSync(rawPath), expected);
      assert.deepEqual(await windowsReadBounded(name, 16 << 20), expected);
    } finally {
      try {
        if (existsSync(rawPath)) unlinkSync(rawPath);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  },
);
