import { strict as assert } from "node:assert";
import { test } from "node:test";
import { windowsPathUnits } from "../platform/fs-path.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";

test("negative: rooted cleaning preserves WTF8 units in every component and validates output", () => {
  const raw = decodeByteString(Buffer.from("edb3be", "hex")),
    invalid = decodeByteString(Buffer.from([0xfe]));
  const expected = [92, 92, 63, 92, 63, 92, 0xdcfe];
  const result = queryWindowsRootPaths(
    [{ name: raw, prefix: [invalid], suffix: ["😀"] }],
    {
      systemRoot: "C:\\Windows",
      run: (_command, _args, settings) => {
        assert.deepEqual(JSON.parse(settings.input as string), [
          {
            nameUnits: [0xdcfe],
            prefix: [{ units: [0xfffd] }],
            suffix: [{ units: [0xd83d, 0xde00] }],
          },
        ]);
        return {
          status: 0,
          stdout: JSON.stringify([
            { pathUnits: expected, errorCode: 0, errorMessage: "" },
          ]),
          stderr: "",
        };
      },
    },
  );
  assert.equal(
    Buffer.from(encodeByteString(result[0]!.path)).toString("hex"),
    "5c5c3f5c3f5cedb3be",
  );
  for (const pathUnits of [
    null,
    "x",
    ["65"],
    [-1],
    [65536],
    [1.5],
    [null],
    [],
    [0],
  ])
    assert.throws(
      () =>
        queryWindowsRootPaths([{ name: "x", prefix: [], suffix: [] }], {
          systemRoot: "C:\\Windows",
          run: () => ({
            status: 0,
            stdout: JSON.stringify([
              { pathUnits, errorCode: 0, errorMessage: "" },
            ]),
            stderr: "",
          }),
        }),
      WindowsRootPathCapabilityError,
    );
});
import {
  createWindowsRootPathCleaner,
  queryWindowsRootPaths,
  WindowsRootPathCapabilityError,
  WindowsRootPathError,
} from "./windows-root-path.ts";
import { windowsRootPathEnvironment } from "./windows-root-path.ts";

test("native root path transport uses fixed code, JSON stdin and bounded resources", () => {
  const requests = [
    { name: "x'; throw 'injected'; #", prefix: ["sub"], suffix: ["file"] },
  ];
  const expected = [
    { path: "\\\\?\\?\\sub\\x\\file", errorCode: 0, errorMessage: "" },
  ];
  assert.deepEqual(
    queryWindowsRootPaths(requests, {
      systemRoot: "C:\\Windows",
      run(command, args, options) {
        assert.equal(
          command,
          "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
        );
        assert.equal(options.shell, false);
        assert.equal(options.windowsHide, true);
        assert.equal(options.timeout, 10000);
        assert.equal(options.maxBuffer, 1024 * 1024);
        assert.deepEqual(
          JSON.parse(options.input as string),
          requests.map(({ name, prefix, suffix }) => ({
            nameUnits: windowsPathUnits(name),
            prefix: prefix.map((value) => ({ units: windowsPathUnits(value) })),
            suffix: suffix.map((value) => ({ units: windowsPathUnits(value) })),
          })),
        );
        const source = Buffer.from(args.at(-1)!, "base64").toString("utf16le");
        assert.equal(source.includes(requests[0]!.name), false);
        assert.ok(source.includes("GetFullPathNameW"));
        assert.equal(source.includes("Path.GetFullPath"), false);
        return {
          status: 0,
          stdout: JSON.stringify(
            expected.map(({ path, ...rest }) => ({
              pathUnits: windowsPathUnits(path),
              ...rest,
            })),
          ),
          stderr: "",
        };
      },
    }),
    expected,
  );
});

test("negative: bridge failures remain capability errors with the source cause", () => {
  const source = new Error("native bridge timeout");
  assert.throws(
    () =>
      queryWindowsRootPaths([{ name: "x", prefix: [], suffix: [] }], {
        systemRoot: "C:\\Windows",
        run: () => ({ status: null, stdout: "", stderr: "", error: source }),
      }),
    (error: unknown) => {
      assert.ok(error instanceof WindowsRootPathCapabilityError);
      assert.equal(error.cause, source);
      return true;
    },
  );
  for (const stdout of [
    "garbage",
    "[]",
    '[{"pathUnits":[120],"errorCode":"0","errorMessage":""}]',
  ]) {
    assert.throws(
      () =>
        queryWindowsRootPaths([{ name: "x", prefix: [], suffix: [] }], {
          systemRoot: "C:\\Windows",
          run: () => ({ status: 0, stdout, stderr: "" }),
        }),
      WindowsRootPathCapabilityError,
    );
  }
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

test("ordinary ASCII components use an identity fast path without native startup", () => {
  const clean = createWindowsRootPathCleaner(() => {
    throw new Error("unexpected native query for unchanged components");
  });
  assert.doesNotThrow(() => {
    assert.equal(clean("skills/execute/SKILL.md"), "skills\\execute\\SKILL.md");
    assert.equal(clean("input.txt", ["sub"], ["leaf"]), "sub\\input.txt\\leaf");
  });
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

test("negative: a nonzero cleaner exit fails before its output is parsed", () => {
  assert.throws(
    () =>
      queryWindowsRootPaths([{ name: "x", prefix: [], suffix: [] }], {
        systemRoot: "C:\\Windows",
        run: () => ({ status: 2, stdout: "", stderr: "cleaner exited" }),
      }),
    (error: unknown) => {
      assert.ok(error instanceof WindowsRootPathCapabilityError);
      assert.equal(
        error.message,
        "Windows rooted path cleaning unavailable: PowerShell native cleaner failed",
      );
      assert.equal((error.cause as Error).message, "cleaner exited");
      return true;
    },
  );
});

test("negative: the cleaner rejects a negative native error code", () => {
  const query = (errorCode: number) =>
    queryWindowsRootPaths([{ name: "x", prefix: [], suffix: [] }], {
      systemRoot: "C:\\Windows",
      run: () => ({
        status: 0,
        stdout: JSON.stringify([
          { pathUnits: [], errorCode, errorMessage: "native failure" },
        ]),
        stderr: "",
      }),
    });
  assert.deepEqual(query(1), [
    { path: "", errorCode: 1, errorMessage: "native failure" },
  ]);
  assert.throws(() => query(-1), {
    name: "WindowsRootPathCapabilityError",
    message:
      "Windows rooted path cleaning unavailable: invalid cleaner response",
  });
});

function todaysRootPathEnvironment(systemRoot: string) {
  return {
    SystemRoot: systemRoot,
    WINDIR: systemRoot,
    PATH: `${systemRoot}\\System32`,
    ...(process.env.TEMP ? { TEMP: process.env.TEMP } : {}),
    ...(process.env.TMP ? { TMP: process.env.TMP } : {}),
  };
}

test("root-path PowerShell child environment is today's entries when the host reports nothing", () => {
  assert.deepEqual(
    windowsRootPathEnvironment("C:\\Windows", () => undefined),
    todaysRootPathEnvironment("C:\\Windows"),
  );
});

test("root-path PowerShell child environment forwards the host's PSMODULEANALYSISCACHEPATH", () => {
  assert.deepEqual(
    windowsRootPathEnvironment("C:\\Windows", (name) =>
      name === "PSMODULEANALYSISCACHEPATH" ? "C:\\cache\\analysis" : undefined,
    ),
    {
      ...todaysRootPathEnvironment("C:\\Windows"),
      PSModuleAnalysisCachePath: "C:\\cache\\analysis",
    },
  );
});

test("root-path query hands the injected host's cache path to the run in the PowerShell child environment", () => {
  const seen: Record<string, unknown>[] = [];
  const run = (
    _command: string,
    _args: string[],
    options: Record<string, unknown>,
  ) => {
    seen.push(options.env as Record<string, unknown>);
    return { status: 1, stdout: "", stderr: "recorded" };
  };
  const systemRoot = "C:\\Windows";
  const requests = [{ name: "x", prefix: [], suffix: [] }];
  assert.throws(
    () =>
      queryWindowsRootPaths(requests, {
        systemRoot,
        run,
        host: (name) =>
          name === "PSMODULEANALYSISCACHEPATH"
            ? "C:\\cache\\analysis"
            : undefined,
      }),
    WindowsRootPathCapabilityError,
  );
  assert.throws(
    () =>
      queryWindowsRootPaths(requests, {
        systemRoot,
        run,
        host: () => undefined,
      }),
    WindowsRootPathCapabilityError,
  );
  assert.deepEqual(seen[0], {
    ...todaysRootPathEnvironment(systemRoot),
    PSModuleAnalysisCachePath: "C:\\cache\\analysis",
  });
  assert.deepEqual(
    seen[1],
    windowsRootPathEnvironment(systemRoot, () => undefined),
  );
});
