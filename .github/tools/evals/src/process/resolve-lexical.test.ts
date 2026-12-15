import assert from "node:assert/strict";
import { test } from "node:test";
import {
  lookPath,
  resolveExecutable,
  type LookupContext,
  type ResolveOverrides,
} from "./resolve.ts";

function lookup(path: string, allowDot = false) {
  const seen: string[] = [];
  const context: LookupContext = {
    platform: "win32",
    env: {
      PATH: path,
      NoDefaultCurrentDirectoryInExePath: "1",
      ...(allowDot ? { GODEBUG: "execerrdot=0" } : {}),
    },
  };
  const overrides: ResolveOverrides = {
    stat(candidate) {
      seen.push(candidate);
      return { mode: 0o100755, uid: 0, gid: 0, isDirectory: false };
    },
  };
  return { seen, context, overrides };
}

test("Windows executable lookup preserves the spelling of joined PATH candidates", () => {
  // A name containing a separator skips the PATH join, so the special join of
  // a single root separator and a ??\ element is covered by the lexical owner.
  for (const [path, candidate] of [
    ["C:", "C:tool.exe"],
    ["\\??x", "\\.\\??x\\tool.exe"],
    ["C:\\..\\??x", "C:\\??x\\tool.exe"],
    ["\\a\\..\\??x", "\\.\\??x\\tool.exe"],
    ["\\??\\x", "\\??\\x\\tool.exe"],
    ["é:", ".\\é:tool.exe"],
    ["ab:c", ".\\ab:c\\tool.exe"],
    ["\ud800", "\ufffd\\tool.exe"],
    ["C:\\a\\..\\b\\", "C:\\b\\tool.exe"],
    ["C:/a/./b/", "C:\\a\\b\\tool.exe"],
  ] as const) {
    const { seen, context, overrides } = lookup(path, true);
    assert.equal(lookPath("tool.exe", context, overrides), candidate, path);
    assert.deepEqual(seen, [candidate], path);
  }
});

test("Windows executable lookup distinguishes absolute candidates for ErrDot", () => {
  const relative = lookup("C:");
  assert.throws(
    () => lookPath("tool.exe", relative.context, relative.overrides),
    { errDot: true, resolvedPath: "C:tool.exe" },
  );
  assert.deepEqual(relative.seen, ["C:tool.exe"]);
  const absolute = lookup("C:\\b\\");
  assert.equal(
    lookPath("tool.exe", absolute.context, absolute.overrides),
    "C:\\b\\tool.exe",
  );
  assert.deepEqual(absolute.seen, ["C:\\b\\tool.exe"]);
});

test("managed Windows executable lookup applies the extension check to the base", () => {
  const { seen, context, overrides } = lookup("");
  for (const input of [
    "C:\\",
    "\\\\server\\share\\",
    "\\\\",
    "//",
    "C:\\tool.exe",
  ])
    assert.equal(resolveExecutable(input, "", context, overrides), input);
  assert.throws(() => resolveExecutable("C:\\tool", "", context, overrides), {
    code: "ERR_UNSAFE_COMMAND",
    message:
      "managed command has unsafe exec.Cmd state: absolute extensionless executable requires resolved Path: C:\\tool",
  });
  assert.deepEqual(seen, [
    "C:\\",
    "\\\\server\\share\\",
    "\\\\",
    "//",
    "C:\\tool.exe",
  ]);
});
