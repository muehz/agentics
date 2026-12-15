import assert from "node:assert/strict";
import { test } from "node:test";
import {
  splitWindowsVolume,
  windowsBase,
  windowsClean,
  windowsDir,
  windowsIsAbs,
  windowsJoin,
  windowsVolumeLength,
} from "./windows-path.ts";

test("Windows volume lengths are byte offsets and splits preserve string spelling", () => {
  for (const [input, bytes, volume, absolute] of [
    ["C:\\x", 2, "C:", true],
    ["1:\\x", 2, "1:", true],
    ["C:x", 2, "C:", false],
    ["C:", 2, "C:", false],
    ["é:\\x", 0, "", false],
    ["é:x", 0, "", false],
    ["é:", 0, "", false],
    ["日:", 0, "", false],
    ["日:\\a\\b", 0, "", false],
    ["é:\\..\\x", 0, "", false],
    ["é:/x/../y", 0, "", false],
    ["ab:c", 0, "", false],
    ["\ud800\\x", 0, "", false],
    ["\udc80:x", 2, "\udc80:", false],
    ["\udc80:\\x", 2, "\udc80:", true],
    ["\\??x", 0, "", false],
    ["\\\\server\\share\\x", 14, "\\\\server\\share", true],
    ["\\\\日本\\share\\x", 14, "\\\\日本\\share", true],
    ["\\\\?\\C:\\x", 6, "\\\\?\\C:", true],
    ["\\\\?\\UNC\\s\\sh\\x", 12, "\\\\?\\UNC\\s\\sh", true],
    ["\\\\.\\x", 5, "\\\\.\\x", true],
    ["\\??\\C:", 6, "\\??\\C:", false],
    ["\\??", 3, "\\??", false],
    ["\\\\?", 3, "\\\\?", true],
    ["\\\\.\\..\\x", 0, "", false],
    ["//./x", 5, "//./x", true],
    ["\\\\?\\unc\\s\\sh", 12, "\\\\?\\unc\\s\\sh", true],
    ["\\", 0, "", false],
    ["\\x", 0, "", false],
    ["/x", 0, "", false],
  ] as const) {
    assert.equal(windowsVolumeLength(input), bytes, JSON.stringify(input));
    assert.deepEqual(
      splitWindowsVolume(input),
      { volume, tail: input.slice(volume.length) },
      JSON.stringify(input),
    );
    assert.equal(windowsIsAbs(input), absolute, JSON.stringify(input));
  }
});

test("Windows clean preserves volumes and guards paths that change meaning", () => {
  for (const [input, expected] of [
    ["", "."],
    ["C:", "C:."],
    ["C:\\..\\x", "C:\\x"],
    ["\\\\server\\share", "\\\\server\\share"],
    ["\\\\?\\C:\\x\\..", "\\\\?\\C:\\"],
    ["//./x", "\\\\.\\x"],
    ["C:/a//./b/../", "C:\\a"],
    ["../..//b/", "..\\..\\b"],
    ["a/../c:", ".\\c:"],
    ["ab:c", ".\\ab:c"],
    ["é:", ".\\é:"],
    ["\\a\\..\\??\\x", "\\.\\??\\x"],
    ["\\a\\..\\??", "\\.\\??"],
    ["\\??x", "\\??x"],
    ["\udc80:x", "\udc80:x"],
    ["\udc80\\x", "\udc80\\x"],
    ["\ud800\\x", "\ud800\\x"],
  ] as const)
    assert.equal(windowsClean(input), expected, JSON.stringify(input));
});

test("Windows dir stops at volume roots", () => {
  for (const [input, expected] of [
    ["C:\\", "C:\\"],
    ["\\\\?\\C:\\", "\\\\?\\C:\\"],
    ["\\\\?\\C:\\leaf", "\\\\?\\C:\\"],
    ["\\\\server\\share\\leaf", "\\\\server\\share\\"],
    ["\\\\server\\share\\", "\\\\server\\share\\"],
    ["\\\\?\\UNC\\server\\share\\leaf", "\\\\?\\UNC\\server\\share\\"],
    ["\\\\?\\UNC\\server\\share\\", "\\\\?\\UNC\\server\\share\\"],
    ["C:x", "C:."],
    ["C:", "C:."],
    ["ab:c", "."],
    ["\\a\\b\\", "\\a\\b"],
    ["\\\\日本\\share\\leaf", "\\\\日本\\share\\"],
  ] as const)
    assert.equal(windowsDir(input), expected, JSON.stringify(input));
});

test("Windows base removes the volume and either spelling of trailing separators", () => {
  for (const [input, expected] of [
    ["C:/a\\b///", "b"],
    ["C:x", "x"],
    ["\\\\server\\share\\leaf", "leaf"],
    ["\\\\server\\share\\", "."],
    ["C:", "."],
    ["C:\\", "."],
    ["\\", "."],
    ["/", "."],
    ["", "."],
  ] as const)
    assert.equal(windowsBase(input), expected, JSON.stringify(input));
});

test("Windows join keeps drive-relative paths and avoids introducing a device prefix", () => {
  assert.equal(windowsJoin("", ""), "");
  assert.equal(windowsJoin("", "C:", "", "a"), "C:a");
  assert.equal(windowsJoin("C:\\", "\\\\a", "b", "..", "c/"), "C:\\a\\c");
  assert.equal(windowsJoin("\\", "??\\x"), "\\.\\??\\x");
  assert.equal(windowsJoin("/", "//??/x"), "\\.\\??\\x");
  assert.equal(windowsJoin("\\??x", "tool.exe"), "\\??x\\tool.exe");
});
