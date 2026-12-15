import { after } from "node:test";
if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { fixtureTempDir as tmpdir } from "./testing/fs-fixtures.ts";
import path from "node:path";
import {
  windowsDriveEnvironment,
  withWindowsDriveEnvironment,
} from "./testing/fs-fixtures.ts";
import { test } from "node:test";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import {
  createWindowsFullPathResolver,
  queryWindowsFullPaths,
} from "./windows-full-path.ts";

test(
  "negative: native full-path bytes preserve WTF-8 and replace invalid UTF-8 bytes",
  { skip: process.platform !== "win32" ? "native Windows WTF-8" : false },
  async (t) => {
    const base = await fs.mkdtemp(
      path.join(tmpdir(), "agentics-full-path-bytes-"),
    );
    t.after(() => fs.rm(base, { recursive: true, force: true }));
    const drive = path.win32.parse(base).root.slice(0, 2);
    const suffixes = [
      Buffer.from("ordinary-😀"),
      Buffer.concat([Buffer.from("raw-"), Buffer.from("edb3be", "hex")]),
    ];
    for (const suffix of suffixes)
      await fs.mkdir(Buffer.concat([Buffer.from(base + path.sep), suffix]));
    const cases: { cwd: Buffer; name: Buffer; expected: Buffer }[] = [];
    for (const suffix of suffixes) {
      const cwdBytes = Buffer.concat([Buffer.from(base + path.sep), suffix]);
      const joined = (leaf: Buffer) =>
        Buffer.concat([cwdBytes, Buffer.from("\\"), leaf]);
      const wtf8Leaf = Buffer.concat([
        Buffer.from("leaf-"),
        Buffer.from("edb3be", "hex"),
      ]);
      const invalidLeaf = Buffer.concat([
        Buffer.from("leaf-"),
        Buffer.from("fe", "hex"),
      ]);
      const replacementLeaf = Buffer.concat([
        Buffer.from("leaf-"),
        Buffer.from("efbfbd", "hex"),
      ]);
      const emojiLeaf = Buffer.from("leaf-😀");
      cases.push(
        { cwd: cwdBytes, name: Buffer.from("."), expected: cwdBytes },
        { cwd: cwdBytes, name: wtf8Leaf, expected: joined(wtf8Leaf) },
        { cwd: cwdBytes, name: invalidLeaf, expected: joined(replacementLeaf) },
        {
          cwd: cwdBytes,
          name: replacementLeaf,
          expected: joined(replacementLeaf),
        },
        { cwd: cwdBytes, name: emojiLeaf, expected: joined(emojiLeaf) },
        {
          cwd: cwdBytes,
          name: Buffer.from(`${drive}leaf`),
          expected: joined(Buffer.from("leaf")),
        },
        {
          cwd: cwdBytes,
          name: Buffer.from("\\root-relative"),
          expected: Buffer.from(`${drive}\\root-relative`),
        },
      );
    }
    const driveEnvironment = windowsDriveEnvironment();
    await withWindowsDriveEnvironment(driveEnvironment, async () => {
      for (const [i, row] of cases.entries())
        await t.test(`negative: native path/cwd bytes ${i}`, () => {
          const cwd = decodeByteString(row.cwd),
            name = decodeByteString(row.name);
          const actual = queryWindowsFullPaths([name], { cwd })[0]!;
          assert.equal(actual.errorCode, 0);
          assert.equal(actual.errorMessage, "");
          assert.deepEqual(
            Buffer.from(encodeByteString(actual.path)),
            row.expected,
          );
          const resolve = createWindowsFullPathResolver();
          assert.deepEqual(
            Buffer.from(encodeByteString(resolve(name, cwd))),
            row.expected,
          );
        });
    });
  },
);
