import assert from "node:assert/strict";
import { test } from "node:test";
import { clean, isAbsolute, resolveRepoPath } from "./paths.ts";

const skip =
  process.platform !== "win32" && "requires the Windows repository path branch";

test("repository paths retain their Windows lexical spelling", { skip }, () => {
  for (const [input, cleaned, absolute] of [
    ["C:\\x", "C:\\x", true],
    ["1:\\x", "1:\\x", true],
    ["C:x", "C:x", false],
    ["C:", "C:.", false],
    ["C:/a//./b/../", "C:\\a", true],
    ["\\\\server\\share\\", "\\\\server\\share\\", true],
    ["\\\\?\\C:\\x", "\\\\?\\C:\\x", true],
    ["//./x", "\\\\.\\x", true],
    ["\\\\.\\..\\x", "\\x", false],
    ["\\??", "\\??.", false],
    ["\\??x", "\\??x", false],
    ["\\??\\\udcc2\udca0\\x", "\\??\\\udcc2\udca0\\x", false],
    ["\\a\\..\\??\\x", "\\.\\??\\x", false],
    ["\\x", "\\x", false],
    ["/x", "\\x", false],
    ["ab:c", ".\\ab:c", false],
    ["é:", ".\\é:", false],
    ["\udc80:x", "\udc80:x", false],
    ["\ud800\\x", "\ud800\\x", false],
  ] as const) {
    assert.equal(clean(input), cleaned, JSON.stringify(input));
    assert.equal(isAbsolute(input), absolute, JSON.stringify(input));
  }
});

test(
  "repository paths refuse drive-relative and rooted options before anchoring",
  { skip },
  () => {
    assert.throws(() => resolveRepoPath("out", "C:out", "C:\\repo"), {
      message:
        '--out "C:out" names a drive but is not absolute; pass an absolute path',
    });
    assert.throws(() => resolveRepoPath("out", "\\out", "C:\\repo"), {
      message:
        '--out "\\\\out" is rooted but names no drive; pass an absolute path',
    });
  },
);
