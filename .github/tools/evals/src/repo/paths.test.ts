import { after } from "node:test";
if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fixtureTempDir as tmpdir } from "../platform/testing/fs-fixtures.ts";
import { expectedJson } from "../testing/binary-expectations.ts";
import { inputTree, jsonPaths } from "../encoding/vectors/fixture-inputs.ts";
import {
  windowsDriveEnvironment,
  withWindowsDriveEnvironment,
} from "../platform/testing/fs-fixtures.ts";
import test from "node:test";
import { resolveRepoPath, resolveRepoPaths } from "./paths.ts";
import { canonicalTmpdir } from "../compare/testing/tmp.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";

test("native repository paths match the direct Go CLI owner", async (t) => {
  const base = fs.mkdtempSync(
    path.join(canonicalTmpdir(), "agentics-cli-paths-"),
  );
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "repo");
  fs.mkdirSync(path.join(root, ".claude-plugin"), { recursive: true });
  fs.writeFileSync(path.join(root, ".claude-plugin/plugin.json"), "{}");
  const cwd = path.join(root, "nested");
  fs.mkdirSync(cwd);
  const values = [
    "",
    ".",
    "out",
    "a/../out",
    "a/../../out",
    "..",
    "../outside",
    "a\\..\\out",
    "C:out",
    "\\out",
    "/out",
    "//server/share",
    "\\\\server",
    "\\\\server\\share\\..\\out",
    "\\??\\C:\\out",
    "\\\\?\\C:\\out",
    "x:y",
    "a/../../out\n",
    "out.",
    "out ",
    "日本/../out",
    "é:out",
    "\\??",
    "\\\\?\\UNC",
    ...(process.platform === "win32"
      ? [0x80, 0xfe, 0xff].map(
          (byte) => decodeByteString(Buffer.from([byte])) + ":out",
        )
      : []),
    "\\\\日本\\share\\out",
    "\\\\𐂀\\share\\out",
  ];
  const rows = [
    root,
    "..",
    "../repo.",
    "",
    "bad\0root",
    ...(process.platform === "win32"
      ? ["\\\\?\\" + root, "C:", "\\\\server"]
      : []),
  ].flatMap((repo) => values.map((value) => ({ repo, value })));
  const driveEnvironment =
      process.platform === "win32" ? windowsDriveEnvironment() : {},
    roots = { case: base };
  const inputRows = rows.map((row) => ({
    ...row,
    value: Buffer.from(encodeByteString(row.value)).toString("base64"),
  }));
  const environment = { PATH_CWD: cwd, PATH_ROWS: inputRows };
  const expected = await expectedJson<{ value: string; error: string }[]>({
    id: "repo/paths",
    base,
    roots,
    input: jsonPaths({
      text: ["cwd", "rows.*.repo"],
      base64: ["rows.*.value"],
    }).encode({ cwd, rows: inputRows }, roots),
    trees: { repo: inputTree(root) },
    environment: jsonPaths({
      text: ["PATH_CWD", "PATH_ROWS.*.repo"],
      base64: ["PATH_ROWS.*.value"],
    }).encode(environment, roots) as Record<string, unknown>,
    controls: { driveEnvironment, fixtureDrive: path.parse(base).root },
    paths: { text: ["*.value", "*.error"] },
  });
  const compare = async () => {
    rows.forEach((row, i) => {
      const want = expected[i]!;
      if (want.error)
        assert.throws(
          () => resolveRepoPath("out", row.value, row.repo, cwd),
          { message: want.error },
          JSON.stringify(row),
        );
      else
        assert.equal(
          resolveRepoPath("out", row.value, row.repo, cwd),
          want.value,
          JSON.stringify(row),
        );
    });
  };
  if (process.platform === "win32")
    await withWindowsDriveEnvironment(driveEnvironment, compare);
  else await compare();
});

test("negative: path refusal preserves earlier mutations and leaves later flags untouched", () => {
  const root = process.cwd();
  const first = { value: "out" },
    second = { value: "../escape" },
    third = { value: "later" };
  assert.throws(
    () =>
      resolveRepoPaths(root, [
        { name: "out", value: first },
        { name: "snapshot", value: second },
        { name: "last", value: third },
      ]),
    /--snapshot .*resolves outside/,
  );
  assert.equal(first.value, path.join(root, "out"));
  assert.equal(second.value, "../escape");
  assert.equal(third.value, "later");
});

test("negative: missing checkout refuses relative paths but absolute and empty values pass unchanged", (t) => {
  const cwd = fs.mkdtempSync(path.join(tmpdir(), "agentics-no-checkout-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  assert.throws(() => resolveRepoPath("out", "out", "", cwd), {
    message:
      '--out "out" is relative, but no agentics checkout was found above the working directory (missing .claude-plugin/plugin.json); pass an absolute path',
  });
  const absolute = cwd + path.sep + "a" + path.sep + "..";
  assert.equal(resolveRepoPath("out", absolute, "", cwd), absolute);
  assert.equal(resolveRepoPath("out", "", "", cwd), "");
});
