import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createWindowsRootPathCleaner,
  queryWindowsRootPaths,
  WindowsRootPathCapabilityError,
  WindowsRootPathError,
} from "./windows-root-path.ts";

test("negative: invalid SystemRoot throws WindowsRootPathCapabilityError", () => {
  assert.deepEqual(queryWindowsRootPaths([]), []);
  assert.throws(
    () =>
      queryWindowsRootPaths([{ name: "x", prefix: [], suffix: [] }], {
        systemRoot: "relative",
      }),
    WindowsRootPathCapabilityError,
  );
  assert.throws(
    () =>
      queryWindowsRootPaths([{ name: "x", prefix: [], suffix: [] }], {
        systemRoot: "",
      }),
    WindowsRootPathCapabilityError,
  );
});

test("cleaner preserves native output, prefix/suffix ordering, error identity and exact-request caching", () => {
  const requests: unknown[] = [];
  const clean = createWindowsRootPathCleaner((input) => {
    requests.push(input);
    return input.map(({ name }) =>
      name === "?"
        ? { path: "", errorCode: 123, errorMessage: "native invalid name" }
        : { path: "\\\\?\\?\\input", errorCode: 0, errorMessage: "" },
    );
  });
  assert.equal(clean("../input.", ["sub"], []), "input");
  assert.equal(clean("../input.", ["sub"], []), "input");
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0], [
    { name: "../input.", prefix: ["sub"], suffix: [] },
  ]);
  assert.throws(
    () => clean("?"),
    (error: unknown) => {
      assert.ok(error instanceof WindowsRootPathError);
      assert.equal(error.nativeCode, 123);
      assert.equal(error.message, "native invalid name");
      return true;
    },
  );
});

test("negative: native prefix escape is rejected rather than cleaned into the root", () => {
  const clean = createWindowsRootPathCleaner(() => [
    { path: "\\\\?\\outside", errorCode: 0, errorMessage: "" },
  ]);
  assert.throws(() => clean("../outside"), {
    message: "path escapes from parent",
  });
});

test("ordinary ASCII and leading-dot components use an identity fast path without native startup", () => {
  const clean = createWindowsRootPathCleaner(() => {
    throw new Error("unexpected native query for unchanged components");
  });
  assert.doesNotThrow(() => {
    assert.equal(clean("skills/execute/SKILL.md"), "skills\\execute\\SKILL.md");
    assert.equal(clean("input.txt", ["sub"], ["leaf"]), "sub\\input.txt\\leaf");
    assert.equal(clean(".git"), ".git");
    assert.equal(clean(".gitignore"), ".gitignore");
    assert.equal(clean(".a"), ".a");
    assert.equal(clean("..a"), "..a");
    assert.equal(clean(".a.b"), ".a.b");
    assert.equal(
      clean(".git/objects/ab/cdef0123"),
      ".git\\objects\\ab\\cdef0123",
    );
    assert.equal(
      clean(".github/evals/skills/forge.md"),
      ".github\\evals\\skills\\forge.md",
    );
    assert.equal(clean("sub/.env.local"), "sub\\.env.local");
  });
});

test("negative: dot-only, trailing-dot, trailing-space, and trailing-slash components still use native cleaning", () => {
  const seen: string[] = [];
  const clean = createWindowsRootPathCleaner((requests) =>
    requests.map(({ name }) => {
      seen.push(name);
      return { path: "\\\\?\\?\\ok", errorCode: 0, errorMessage: "" };
    }),
  );
  const nativeOnly = [
    ".",
    "..",
    "...",
    ".a.",
    ".a ",
    "sub/..",
    "sub/.",
    ".git/",
    "a//b",
  ];
  for (const name of nativeOnly) assert.equal(clean(name), "ok");
  assert.deepEqual(seen, nativeOnly);
});

test(
  "native Windows FullPath agrees with the ASCII identity grammar",
  { skip: process.platform !== "win32" ? "native Windows API" : false },
  () => {
    const components = [
      "a",
      "Z9",
      "_cache",
      "a-b",
      "SKILL.md",
      "file.test.ts",
      ".git",
      ".github",
      ".gitignore",
      ".a",
      "..a",
      ".a.b",
      ".env.local",
      "CON.txt",
      "NUL",
      "COM0",
      "LPT10",
    ];
    const requests = components.flatMap((name) => [
      { name, prefix: [], suffix: [] },
      { name: `sub/${name}/leaf`, prefix: ["before"], suffix: ["after"] },
      { name: `sub\\${name}\\leaf`, prefix: [], suffix: [] },
    ]);
    const actual = queryWindowsRootPaths(requests);
    requests.forEach((request, i) => {
      const expected =
        "\\\\?\\?\\" +
        [
          ...request.prefix,
          request.name.replaceAll("/", "\\"),
          ...request.suffix,
        ].join("\\");
      assert.equal(actual[i]!.errorCode, 0);
      assert.equal(actual[i]!.path, expected);
    });
  },
);

test(
  "native Windows FullPath preserves the extended-prefix semantics used by Go",
  { skip: process.platform !== "win32" ? "native Windows API" : false },
  () => {
    const names = [
      "input.",
      "input ",
      "input..",
      "input. ",
      "sub.",
      ".. ",
      "...",
      ".../input",
      "sub/.. /input",
      "input/",
      "sub/?/../input",
    ];
    const actual = queryWindowsRootPaths(
      names.map((name) => ({ name, prefix: [], suffix: [] })),
    );
    assert.deepEqual(
      actual.map(({ path, errorCode }) => ({ path, errorCode })),
      [
        { path: "\\\\?\\?\\input", errorCode: 0 },
        { path: "\\\\?\\?\\input", errorCode: 0 },
        { path: "\\\\?\\?\\input", errorCode: 0 },
        { path: "\\\\?\\?\\input", errorCode: 0 },
        { path: "\\\\?\\?\\sub", errorCode: 0 },
        { path: "\\\\?\\?\\", errorCode: 0 },
        { path: "\\\\?\\?\\", errorCode: 0 },
        { path: "\\\\?\\?\\...\\input", errorCode: 0 },
        { path: "\\\\?\\?\\sub\\.. \\input", errorCode: 0 },
        { path: "\\\\?\\?\\input\\", errorCode: 0 },
        { path: "", errorCode: 123 },
      ],
    );
    assert.equal(
      actual.at(-1)!.errorMessage,
      "The filename, directory name, or volume label syntax is incorrect.",
    );
  },
);
