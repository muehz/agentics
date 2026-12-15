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
import { expectedJson } from "../testing/binary-expectations.ts";
import { inputTree } from "../encoding/vectors/fixture-inputs.ts";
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
  "negative: native full-path bytes and explicit WTF8 cwd agree with actual Go",
  { skip: process.platform !== "win32" ? "native Windows WTF-8" : false },
  async (t) => {
    const base = await fs.mkdtemp(
      path.join(tmpdir(), "agentics-full-path-bytes-"),
    );
    t.after(() => fs.rm(base, { recursive: true, force: true }));
    const suffixes = [
      Buffer.from("ordinary-😀"),
      Buffer.concat([Buffer.from("raw-"), Buffer.from("edb3be", "hex")]),
    ];
    for (const suffix of suffixes)
      await fs.mkdir(Buffer.concat([Buffer.from(base + path.sep), suffix]));
    const driveEnvironment = windowsDriveEnvironment();
    const oracle = await expectedJson<{
      Version: string;
      Rows: { Cwd: string; Name: string; Absolute: string; Error: string }[];
    }>({
      id: "gocompat/windows-full-path-bytes",
      base,
      input: { suffixes: suffixes.map((value) => value.toString("base64")) },
      trees: inputTree(base),
      controls: { driveEnvironment, fixtureDrive: path.parse(base).root },
      paths: {
        base64: ["Rows.*.Cwd", "Rows.*.Absolute"],
        text: ["Rows.*.Error"],
      },
    });
    assert.equal(oracle.Version, "go1.27.4");
    await withWindowsDriveEnvironment(driveEnvironment, async () => {
      for (const [i, row] of oracle.Rows.entries())
        await t.test(`negative: native path/cwd bytes ${i}`, () => {
          assert.equal(row.Error, "");
          const cwd = decodeByteString(Buffer.from(row.Cwd, "base64")),
            name = decodeByteString(Buffer.from(row.Name, "base64"));
          const actual = queryWindowsFullPaths([name], { cwd })[0]!;
          assert.equal(actual.errorCode, 0);
          assert.equal(actual.errorMessage, "");
          assert.deepEqual(
            Buffer.from(encodeByteString(actual.path)),
            Buffer.from(row.Absolute, "base64"),
          );
          const resolve = createWindowsFullPathResolver();
          assert.deepEqual(
            Buffer.from(encodeByteString(resolve(name, cwd))),
            Buffer.from(row.Absolute, "base64"),
          );
        });
    });
  },
);
