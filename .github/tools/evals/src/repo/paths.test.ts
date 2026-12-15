import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  fixtureTempDir as tmpdir,
  windowsDriveEnvironment,
  withWindowsDriveEnvironment,
} from "../platform/testing/fs-fixtures.ts";
import test from "node:test";
import { resolveRepoPath, resolveRepoPaths } from "./paths.ts";
import { canonicalTmpdir } from "../compare/testing/tmp.ts";
import { decodeByteString } from "../encoding/byte-string.ts";

test("native repository paths resolve relative targets and reject escapes and invalid roots", async (t) => {
  const base = fs.mkdtempSync(
    path.join(canonicalTmpdir(), "agentics-cli-paths-"),
  );
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "repo");
  fs.mkdirSync(path.join(root, ".claude-plugin"), { recursive: true });
  fs.writeFileSync(path.join(root, ".claude-plugin/plugin.json"), "{}");
  const cwd = path.join(root, "nested");
  fs.mkdirSync(cwd);
  const drive =
    process.platform === "win32" ? path.win32.parse(root).root.slice(0, 2) : "";
  const invalidDriveValues =
    process.platform === "win32"
      ? ([0x80, 0xfe, 0xff] as const).map((byte) => ({
          value: decodeByteString(Buffer.from([byte])) + ":out",
          quoted: `\\x${byte.toString(16)}:out`,
        }))
      : [];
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
    ...invalidDriveValues.map((item) => item.value),
    "\\\\日本\\share\\out",
    "\\\\𐂀\\share\\out",
  ];
  const repos = [
    root,
    "..",
    "../repo.",
    "",
    "bad\0root",
    ...(process.platform === "win32"
      ? ["\\\\?\\" + root, drive, "\\\\server"]
      : []),
  ];
  const expectedFor = (
    repo: string,
    value: string,
  ): { value: string; error?: undefined } | { error: string } => {
    if (value === "") return { value: "" };
    if (process.platform !== "win32") {
      if (value.startsWith("/")) return { value };
      const resolvedRoot =
        repo === "" || repo === ".." || repo === root
          ? root
          : repo === "../repo."
            ? path.posix.join(root, "repo.")
            : path.posix.join(cwd, repo);
      const escapeBase =
        repo === "../repo."
          ? root
          : repo === "bad\0root"
            ? cwd
            : path.posix.dirname(root);
      if (value === ".") return { value: resolvedRoot };
      if (value === "..")
        return {
          error: `--out ".." resolves outside the repository root ${resolvedRoot}: ${escapeBase}`,
        };
      if (value === "../outside")
        return {
          error: `--out "../outside" resolves outside the repository root ${resolvedRoot}: ${escapeBase}/outside`,
        };
      if (value === "a/../../out")
        return {
          error: `--out "a/../../out" resolves outside the repository root ${resolvedRoot}: ${escapeBase}/out`,
        };
      if (value === "a/../../out\n")
        return {
          error: `--out "a/../../out\\n" resolves outside the repository root ${resolvedRoot}: ${escapeBase}/out\n`,
        };
      if (value === "a/../out" || value === "日本/../out")
        return { value: `${resolvedRoot}/out` };
      return { value: `${resolvedRoot}/${value}` };
    }
    // Windows absolute paths pass through before root resolution.
    if (
      value === "//server/share" ||
      value === "\\\\server" ||
      value === "\\\\server\\share\\..\\out" ||
      value === "\\??\\C:\\out" ||
      value === "\\\\?\\C:\\out" ||
      value === "\\\\?\\UNC" ||
      value === "\\\\日本\\share\\out" ||
      value === "\\\\𐂀\\share\\out"
    )
      return { value };
    // Drive-relative and rooted-without-drive values are refused before root resolution.
    if (value === "\\out")
      return {
        error:
          '--out "\\\\out" is rooted but names no drive; pass an absolute path',
      };
    if (value === "/out")
      return {
        error:
          '--out "/out" is rooted but names no drive; pass an absolute path',
      };
    if (value === "C:out" || value === "x:y")
      return {
        error: `--out "${value}" names a drive but is not absolute; pass an absolute path`,
      };
    if (value === "\\??")
      return {
        error:
          '--out "\\\\??" names a drive but is not absolute; pass an absolute path',
      };
    const invalidDrive = invalidDriveValues.find(
      (item) => item.value === value,
    );
    if (invalidDrive)
      return {
        error: `--out "${invalidDrive.quoted}" names a drive but is not absolute; pass an absolute path`,
      };
    if (repo === "bad\0root")
      return { error: "resolve repository root for --out: invalid argument" };
    if (repo === "\\\\server") {
      if (value === ".")
        return {
          error:
            '--out "." resolves outside the repository root \\\\server: \\\\server\\.',
        };
      if (value === "..")
        return {
          error:
            '--out ".." resolves outside the repository root \\\\server: \\',
        };
      if (value === "../outside")
        return {
          error:
            '--out "../outside" resolves outside the repository root \\\\server: \\outside',
        };
      if (value === "a/../../out\n")
        return {
          error:
            '--out "a/../../out\\n" resolves outside the repository root \\\\server: \\\\server\\a\\out\n',
        };
      if (value === "a\\..\\out")
        return {
          error:
            '--out "a\\\\..\\\\out" resolves outside the repository root \\\\server: \\\\server\\a\\out',
        };
      const cleaned =
        value === "a/../out" || value === "a/../../out"
          ? "\\\\server\\a\\out"
          : value === "日本/../out"
            ? "\\\\server\\日本\\out"
            : `\\\\server\\${value}`;
      return {
        error: `--out ${JSON.stringify(value)} resolves outside the repository root \\\\server: ${cleaned}`,
      };
    }
    const resolvedRoot =
      repo === "" || repo === ".." || repo === root
        ? root
        : repo === "../repo."
          ? `${root}\\repo`
          : repo === "\\\\?\\" + root
            ? `\\\\?\\${root}`
            : cwd;
    const parent = path.win32.dirname(resolvedRoot);
    if (value === ".") return { value: resolvedRoot };
    if (value === "..")
      return {
        error: `--out ".." resolves outside the repository root ${resolvedRoot}: ${parent}`,
      };
    if (value === "../outside")
      return {
        error: `--out "../outside" resolves outside the repository root ${resolvedRoot}: ${parent}\\outside`,
      };
    if (value === "a/../../out")
      return {
        error: `--out "a/../../out" resolves outside the repository root ${resolvedRoot}: ${parent}\\out`,
      };
    if (value === "a/../../out\n")
      return {
        error: `--out "a/../../out\\n" resolves outside the repository root ${resolvedRoot}: ${parent}\\out\n`,
      };
    if (
      value === "a/../out" ||
      value === "a\\..\\out" ||
      value === "日本/../out"
    )
      return { value: `${resolvedRoot}\\out` };
    return { value: `${resolvedRoot}\\${value}` };
  };
  const rows = repos.flatMap((repo) =>
    values.map((value) => ({ repo, value })),
  );
  const driveEnvironment =
    process.platform === "win32" ? windowsDriveEnvironment() : {};
  const compare = async () => {
    for (const row of rows) {
      const want = expectedFor(row.repo, row.value);
      if ("error" in want && want.error !== undefined)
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
    }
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
