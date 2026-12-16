import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { test } from "node:test";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { WindowsLstatCapabilityError } from "../platform/windows-lstat.ts";

type Metadata = {
  mode: number;
  uid: number;
  gid: number;
  isDirectory: boolean;
};
type Context = {
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  cwd?: string;
};
type Overrides = {
  stat?: (path: string, context: Context, fd?: number) => Metadata;
  access?: (path: Uint8Array, fd?: number) => number;
  openDirectory?: (path: Uint8Array) => { fd: number; close(): void };
  sameFile?: (left: string, right: string, context: Context) => boolean;
  systemDirectory?: () => string;
  lookupCwd?: string;
};
type API = {
  lookPath(name: string, context: Context, overrides?: Overrides): string;
  resolveExecutable(
    name: string,
    cwd: string,
    context: Context,
    overrides?: Overrides,
  ): string;
  buildInvocation(
    spec: { command: string; args: readonly string[]; cwd?: string },
    platform: NodeJS.Platform,
    env: Context["env"],
    overrides?: Overrides,
  ): { application: string; commandLine: string };
  escapeWindowsArg(value: string): string;
};
const moduleURL = new URL("./resolve.ts", import.meta.url);
let api: API | undefined;
let bootstrap: unknown;
try {
  api = await import(moduleURL.href);
} catch (error) {
  bootstrap = error;
}
function subject(): API {
  if (!api) throw bootstrap;
  return api;
}
const executable: Metadata = {
  mode: 0o100755,
  uid: 0,
  gid: 0,
  isDirectory: false,
};
const missing = () => Object.assign(new Error("missing"), { code: "ENOENT" });
function fixture(paths: readonly string[], extra: Overrides = {}): Overrides {
  return {
    stat: (path) => {
      if (!paths.includes(path)) throw missing();
      return executable;
    },
    access: () => 0,
    ...extra,
  };
}
function outcome(action: () => string) {
  try {
    return { path: action(), error: "", errDot: false };
  } catch (error) {
    assert(error instanceof Error);
    const lookup = error as Error & { resolvedPath?: string; errDot?: boolean };
    return {
      path: lookup.resolvedPath ?? "",
      error: error.message,
      errDot: lookup.errDot ?? false,
    };
  }
}

function expandRecordedTokens(value: string, tokens: Record<string, string>) {
  return value.replace(/@([A-Z0-9_]+)@/g, (_, key: string) => {
    const replacement = tokens[key];
    assert(replacement !== undefined, `unknown recorded token ${key}`);
    return replacement;
  });
}

test("bootstrap: executable resolver module exists", () =>
  assert.ifError(bootstrap));
for (const platform of ["linux", "win32"] as const) {
  for (const name of ["", ".", ".."])
    test(`negative: ${platform} rejects bare ${JSON.stringify(name)}`, () => {
      const result = outcome(() =>
        subject().lookPath(
          name,
          { platform, env: { PATH: "/bin" } },
          fixture([name]),
        ),
      );
      assert.equal(
        result.error,
        `exec: ${JSON.stringify(name)}: executable file not found in ${platform === "win32" ? "%PATH%" : "$PATH"}`,
      );
    });
}

test("POSIX PATH empty differs from empty entry and keeps relative ErrDot path", () => {
  const f = fixture(["tool", "/bin/tool", "bin/tool"]);
  for (const env of [{}, { PATH: "" }])
    assert.equal(
      outcome(() => subject().lookPath("tool", { platform: "linux", env }, f))
        .error,
      'exec: "tool": executable file not found in $PATH',
    );
  assert.deepEqual(
    outcome(() =>
      subject().lookPath(
        "tool",
        { platform: "linux", env: { PATH: ":/bin" } },
        f,
      ),
    ),
    {
      path: "tool",
      error:
        'exec: "tool": cannot run executable found relative to current directory',
      errDot: true,
    },
  );
  assert.equal(
    subject().lookPath(
      "tool",
      {
        platform: "linux",
        env: { PATH: "bin:/bin", GODEBUG: "execerrdot=1,execerrdot=0" },
      },
      f,
    ),
    "bin/tool",
  );
  assert.equal(
    outcome(() =>
      subject().lookPath(
        "tool",
        {
          platform: "linux",
          env: { PATH: "bin:/bin", GODEBUG: "execerrdot=0,execerrdot=1" },
        },
        f,
      ),
    ).path,
    "bin/tool",
  );
  assert.equal(
    subject().lookPath("tool", { platform: "linux", env: { PATH: "/bin" } }, f),
    "/bin/tool",
  );
});
test("POSIX direct paths preserve spelling and Go quoted names with causes", () => {
  const name = './raw"\n' + decodeByteString(Buffer.from([0xfe]));
  const original = Object.assign(new Error("I/O"), { code: "EIO" });
  let caught: unknown;
  try {
    subject().lookPath(
      name,
      { platform: "linux", env: {} },
      {
        stat() {
          throw original;
        },
      },
    );
  } catch (error) {
    caught = error;
  }
  assert(caught instanceof Error);
  assert.equal(
    caught.message,
    'exec: "./raw\\"\\n\\xfe": stat ' + name + ": input/output error",
  );
  assert.equal((caught as Error & { originalName: string }).originalName, name);
  assert.equal((caught.cause as Error).cause, original);
  assert.equal(
    subject().lookPath(
      "./unclean/../tool",
      { platform: "linux", env: {} },
      fixture(["./unclean/../tool"]),
    ),
    "./unclean/../tool",
  );
});
test("POSIX stat rejects directories, uses effective access and only outer ENOSYS/EPERM fallback", () => {
  const context: Context = { platform: "linux", env: {} };
  for (const errno of [13, 5, 36]) {
    const result = outcome(() =>
      subject().lookPath(
        "./tool",
        context,
        fixture(["./tool"], { access: () => errno }),
      ),
    );
    assert.equal(
      result.error,
      `exec: "./tool": ${errno === 13 ? "permission denied" : errno === 5 ? "input/output error" : "file name too long"}`,
    );
  }
  for (const errno of [1, 38]) {
    assert.equal(
      subject().lookPath(
        "./tool",
        context,
        fixture(["./tool"], { access: () => errno }),
      ),
      "./tool",
    );
    assert.equal(
      outcome(() =>
        subject().lookPath("./tool", context, {
          stat: () => ({ ...executable, mode: 0o100644 }),
          access: () => errno,
        }),
      ).error,
      'exec: "./tool": permission denied',
    );
  }
  let called = false;
  assert.equal(
    outcome(() =>
      subject().lookPath("./directory", context, {
        stat: () => ({ ...executable, isDirectory: true }),
        access() {
          called = true;
          return 0;
        },
      }),
    ).error,
    'exec: "./directory": is a directory',
  );
  assert.equal(called, false);
  assert.equal(
    subject().lookPath("./fifo", context, {
      stat: () => ({ ...executable, mode: 0o010755 }),
      access: () => 0,
    }),
    "./fifo",
  );
});
test("POSIX search ignores candidate errors but capability failures propagate", () => {
  const context: Context = {
    platform: "linux",
    env: { PATH: "/denied:/good" },
  };
  assert.equal(
    subject().lookPath("tool", context, {
      stat(path) {
        if (path === "/denied/tool")
          throw Object.assign(new Error(), { code: "EACCES" });
        return executable;
      },
      access: () => 0,
    }),
    "/good/tool",
  );
  const capability = new WindowsLstatCapabilityError("injected");
  assert.throws(
    () =>
      subject().lookPath(
        "tool",
        {
          platform: "win32",
          env: { PATH: "C:\\bin", NoDefaultCurrentDirectoryInExePath: "" },
        },
        {
          stat() {
            throw capability;
          },
        },
      ),
    (error) => error === capability,
  );
});
test("POSIX injected lookup cwd owns one search-only descriptor and absolute candidates bypass it", () => {
  const seen: (string | number | undefined)[] = [];
  const f: Overrides = {
    openDirectory(path) {
      seen.push(decodeByteString(path));
      return {
        fd: 77,
        close() {
          seen.push("close");
        },
      };
    },
    stat(path, _context, fd) {
      seen.push(path, fd);
      return executable;
    },
    access(path, fd) {
      seen.push(decodeByteString(path), fd);
      return 0;
    },
  };
  assert.equal(
    subject().lookPath(
      "./alias/../tool",
      { platform: "linux", env: {}, cwd: "/parent" },
      f,
    ),
    "./alias/../tool",
  );
  assert.deepEqual(seen, [
    "/parent",
    "./alias/../tool",
    77,
    "./alias/../tool",
    77,
    "close",
  ]);
  seen.length = 0;
  assert.equal(
    subject().lookPath(
      "/absolute/tool",
      { platform: "linux", env: {}, cwd: "/absent" },
      f,
    ),
    "/absolute/tool",
  );
  assert.deepEqual(seen, [
    "/absolute/tool",
    undefined,
    "/absolute/tool",
    undefined,
  ]);
});

test("Windows quoted PATH, case-insensitive env and PATHEXT variants preserve Go order", () => {
  const paths = [
    "C:\\quoted;bin\\tool.exe",
    "C:\\quoted;bin\\tool.cmd",
    "C:\\bin\\tool.com",
    "C:\\bin\\tool.exe",
    "C:\\bin\\tool",
  ];
  for (const ext of [undefined, ""])
    assert.equal(
      subject().lookPath(
        "tool",
        {
          platform: "win32",
          env: {
            pAtH: "C:\\bin",
            pAtHeXt: ext,
            NoDefaultCurrentDirectoryInExePath: "",
          },
        },
        fixture(paths),
      ),
      "C:\\bin\\tool.com",
    );
  assert.equal(
    subject().lookPath(
      "tool",
      {
        platform: "win32",
        env: {
          PATH: '"C:\\quoted;bin";C:\\bin',
          PATHEXT: "EXE;.CMD",
          NoDefaultCurrentDirectoryInExePath: "1",
        },
      },
      fixture(paths),
    ),
    "C:\\quoted;bin\\tool.exe",
  );
  assert.equal(
    subject().lookPath(
      "tool",
      {
        platform: "win32",
        env: {
          PATH: ";C:\\bin;;",
          PATHEXT: ";;",
          NoDefaultCurrentDirectoryInExePath: "",
        },
      },
      fixture(paths),
    ),
    "C:\\bin\\tool",
  );
  assert.equal(
    subject().lookPath(
      "tool.cmd",
      {
        platform: "win32",
        env: {
          PATH: "C:\\bin",
          PATHEXT: ".EXE",
          NoDefaultCurrentDirectoryInExePath: "",
        },
      },
      fixture(["C:\\bin\\tool.cmd.exe"]),
    ),
    "C:\\bin\\tool.cmd.exe",
  );
});
// oracle: TestWindowsNilEmptyFilteredEnvCmdErrAndErrDot (ErrDot lookup; a pre-set cmd.Err and a nil, inherited Env are not covered because ManagedSpec has no Err field and requires an env object)
test("negative: Windows implicit current directory and relative PATH retain first ErrDot unless SameFile permits absolute result", () => {
  const context: Context = {
    platform: "win32",
    env: { PATH: "rel;C:\\bin", PATHEXT: ".EXE" },
    cwd: "C:\\parent",
  };
  const f = fixture(["tool.exe", "rel\\tool.exe", "C:\\bin\\tool.exe"], {
    sameFile: () => false,
  });
  assert.deepEqual(
    outcome(() => subject().lookPath("tool", context, f)),
    {
      path: "tool.exe",
      error:
        'exec: "tool": cannot run executable found relative to current directory',
      errDot: true,
    },
  );
  assert.equal(
    subject().lookPath("tool", context, { ...f, sameFile: () => true }),
    "C:\\bin\\tool.exe",
  );
  assert.equal(
    subject().lookPath(
      "tool",
      { ...context, env: { ...context.env, GODEBUG: "execerrdot=0" } },
      f,
    ),
    "tool.exe",
  );
  assert.equal(
    outcome(() =>
      subject().lookPath(
        "tool",
        {
          ...context,
          env: { ...context.env, NoDefaultCurrentDirectoryInExePath: "" },
        },
        f,
      ),
    ).path,
    "rel\\tool.exe",
  );
  assert.equal(
    outcome(() =>
      subject().lookPath(
        "tool",
        {
          ...context,
          env: {
            PATH: "",
            NoDefaultCurrentDirectoryInExePath: "",
            PATHEXT: ".EXE",
          },
        },
        f,
      ),
    ).error,
    'exec: "tool": executable file not found in %PATH%',
  );
  const failure = new WindowsLstatCapabilityError("transport");
  assert.throws(
    () =>
      subject().lookPath("tool", context, {
        ...f,
        sameFile() {
          throw failure;
        },
      }),
    (error) => error === failure,
  );
});

// oracle: TestWindowsPATHEXTRelativeDirAndHiddenCacheBoundary
test("managed Windows resolution differs from LookPath for recognized relative extensions and absolute exact paths", () => {
  const context: Context = {
    platform: "win32",
    env: { PATHEXT: ".EXE;.CMD" },
    cwd: "C:\\lookup",
  };
  assert.equal(
    subject().resolveExecutable(
      "missing.exe",
      "C:\\child",
      context,
      fixture([]),
    ),
    "C:\\child\\missing.exe",
  );
  assert.match(
    outcome(() =>
      subject().resolveExecutable(
        "C:\\bin\\missing.exe",
        "",
        context,
        fixture([]),
      ),
    ).error,
    /^lookpath C:\\bin\\missing.exe: The system cannot find the file specified\.$/,
  );
  assert.match(
    outcome(() =>
      subject().resolveExecutable(
        "C:\\bin\\tool.weird",
        "",
        context,
        fixture(["C:\\bin\\tool.weird.cmd"]),
      ),
    ).error,
    /absolute executable requires exact path/,
  );
  assert.match(
    outcome(() =>
      subject().resolveExecutable(
        "C:\\bin\\tool.exe",
        "",
        context,
        fixture(["C:\\bin\\tool.exe.cmd"]),
      ),
    ).error,
    /^lookpath C:\\bin\\tool.exe: The system cannot find the file specified\.$/,
  );
  assert.equal(
    subject().resolveExecutable(
      "C:\\bin\\tool.weird",
      "",
      context,
      fixture(["C:\\bin\\tool.weird"]),
    ),
    "C:\\bin\\tool.weird",
  );
  for (const name of ["C:tool.exe", "\\tool.exe", "/tool.exe"])
    assert.match(
      outcome(() =>
        subject().resolveExecutable(name, "C:\\child", context, fixture([])),
      ).error,
      /rooted or drive-relative executable with Dir is unsupported/,
    );
});
test("Windows batch interpreter uses native system directory independently of env and lookup cwd", () => {
  const seen: string[] = [];
  const result = subject().buildInvocation(
    {
      command: "tool.cmd",
      args: ["--model", "m", "", "a\tb"],
      cwd: "C:\\child",
    },
    "win32",
    { SystemRoot: "C:\\hostile", PATHEXT: ".CMD" },
    fixture([], {
      lookupCwd: "C:\\parent",
      stat(path, context) {
        seen.push(path, context.cwd ?? "");
        throw missing();
      },
      systemDirectory: () => "C:\\Win Dir\\System32",
    }),
  );
  assert.deepEqual(result, {
    application: "C:\\Win Dir\\System32\\cmd.exe",
    commandLine:
      '"C:\\Win Dir\\System32\\cmd.exe" /d /v:off /s /c "C:\\child\\tool.cmd --model m "" "a\tb""',
  });
  assert.deepEqual(seen, ["C:\\child\\tool.cmd", "C:\\parent"]);
});
for (const char of [
  "%",
  "!",
  "^",
  "&",
  "|",
  "<",
  ">",
  '"',
  "(",
  ")",
  "\r",
  "\n",
  ...Array.from({ length: 32 }, (_, index) =>
    String.fromCharCode(index),
  ).filter((char) => !["\t", "\r", "\n"].includes(char)),
]) {
  // oracle: TestWindowsBatchSupportedRoundTripAndRejectsMetacharactersBeforeCreate
  test(`negative: batch metacharacter ${JSON.stringify(char)} is refused as argument and target`, () => {
    const f = fixture([], { systemDirectory: () => "C:\\Windows\\System32" });
    for (const [command, args] of [
      [".\\tool.cmd", [`a${char}b`]],
      [`.\\a${char}b.cmd`, []],
    ] as const)
      assert.throws(
        () => subject().buildInvocation({ command, args }, "win32", {}, f),
        { message: "batch argument contains unsupported shell metacharacter" },
      );
  });
}
// oracle: TestWindowsPATHEXTRelativeDirAndHiddenCacheBoundary (extensionless and manual bare paths)
// oracle: TestWindowsBatchSupportedRoundTripAndRejectsMetacharactersBeforeCreate (UNC Dir)
test("negative: batch trailing backslash and unsafe command boundaries are refused", () => {
  const f = fixture([], { systemDirectory: () => "C:\\Windows\\System32" });
  assert.throws(
    () =>
      subject().buildInvocation(
        { command: ".\\tool.cmd", args: ["space \\"] },
        "win32",
        {},
        f,
      ),
    /unsupported shell metacharacter/,
  );
  for (const [command, cwd, message] of [
    ["", "", "empty executable"],
    ["tool.exe", "", "manual bare executable requires resolved Path"],
    [
      "C:\\bin\\tool",
      "",
      "absolute extensionless executable requires resolved Path",
    ],
    [".\\tool.exe", "\\\\server\\share", "UNC command Dir is unsupported"],
  ])
    assert.throws(
      () =>
        subject().buildInvocation(
          { command: command!, args: [], cwd },
          "win32",
          {},
          f,
        ),
      new RegExp(message!),
    );
});
test("ordinary Windows invocation preserves argv0 and escapes arguments", () => {
  assert.deepEqual(
    subject().buildInvocation(
      { command: "C:\\bin\\tool.exe", args: ["space value", 'a"b', ""] },
      "win32",
      {},
      fixture(["C:\\bin\\tool.exe"]),
    ),
    {
      application: "C:\\bin\\tool.exe",
      commandLine: 'C:\\bin\\tool.exe "space value" a\\"b ""',
    },
  );
});
test("escapeWindowsArg equals all twenty Go syscall.EscapeArg vectors", () => {
  const vectors = JSON.parse(
    fs.readFileSync(new URL("./vectors/escape.json", import.meta.url), "utf8"),
  ) as { input: string; output: string }[];
  assert.equal(vectors.length, 20);
  for (const row of vectors)
    assert.equal(
      subject().escapeWindowsArg(row.input),
      row.output,
      JSON.stringify(row.input),
    );
});

test("native executable lookup matches recorded Go 1.27.4 outcomes", () => {
  const dir = fs.mkdtempSync(join(tmpdir(), "agentics-lookup-oracle-"));
  try {
    const bin = join(dir, "bin");
    fs.mkdirSync(bin);
    const suffix = process.platform === "win32" ? ".exe" : "";
    for (const path of [
      join(dir, "tool" + suffix),
      join(bin, "tool" + suffix),
      join(bin, "noexec" + suffix),
    ]) {
      fs.writeFileSync(path, "never launched", { mode: 0o755 });
      if (process.platform !== "win32")
        fs.chmodSync(path, path.includes("noexec") ? 0o644 : 0o755);
    }
    fs.mkdirSync(join(bin, "directory" + suffix));
    const sameBin = join(dir, "same-bin");
    fs.mkdirSync(sameBin);
    fs.linkSync(join(dir, "tool" + suffix), join(sameBin, "tool" + suffix));
    const raw = decodeByteString(Buffer.from([0x72, 0xfe]));
    // APFS refuses file names that are not valid UTF-8.
    const rawNames =
      process.platform !== "win32" && process.platform !== "darwin";
    if (rawNames)
      fs.writeFileSync(
        Buffer.concat([Buffer.from(bin + "/"), Buffer.from([0x72, 0xfe])]),
        "never launched",
        { mode: 0o755 },
      );
    const cases: {
      id: string;
      name: string;
      env: Record<string, string>;
      cwd?: string;
    }[] = [
      { id: "absolute-path", name: "tool", env: { PATH: bin } },
      { id: "empty-path", name: "tool", env: { PATH: "" } },
      { id: "dot-path", name: "tool", env: { PATH: "." } },
      {
        id: "dot-disabled",
        name: "tool",
        env: { PATH: ".", GODEBUG: "execerrdot=0" },
      },
      {
        id: "relative-before-absolute",
        name: "tool",
        env: {
          PATH: ["bin", bin].join(process.platform === "win32" ? ";" : ":"),
        },
      },
      {
        id: "no-default-current-directory",
        name: "tool",
        env: { PATH: bin, NoDefaultCurrentDirectoryInExePath: "" },
      },
      { id: "same-file-absolute", name: "tool", env: { PATH: sameBin } },
      {
        id: "same-file-relative-before-absolute",
        name: "tool",
        env: {
          PATH: ["same-bin", bin].join(
            process.platform === "win32" ? ";" : ":",
          ),
        },
      },
      { id: "bare-dot", name: ".", env: { PATH: bin } },
      { id: "bare-empty", name: "", env: {} },
      { id: "bare-dot-dot", name: "..", env: { PATH: bin } },
      { id: "absolute-missing", name: join(bin, "missing"), env: {} },
      {
        id: "absolute-directory",
        name: join(bin, "directory" + suffix),
        env: {},
      },
      { id: "absolute-noexec", name: join(bin, "noexec" + suffix), env: {} },
      {
        id: "explicit-relative",
        name:
          "." + (process.platform === "win32" ? "\\" : "/") + "tool" + suffix,
        env: {},
      },
      { id: "embedded-nul", name: "./bad\0name", env: {} },
      { id: "embedded-quote-and-newline", name: './bad"\nname', env: {} },
      ...(rawNames
        ? [
            { id: "raw-path-search", name: raw, env: { PATH: bin } },
            { id: "raw-relative-missing", name: "./" + raw, env: {} },
          ]
        : process.platform !== "win32"
          ? []
          : [
              {
                id: "quoted-path-bare-pathext",
                name: "tool",
                env: {
                  PATH: '"' + bin + '"',
                  PATHEXT: "EXE",
                  NoDefaultCurrentDirectoryInExePath: "",
                },
              },
              {
                id: "empty-pathext-entries",
                name: "tool",
                env: {
                  PATH: bin,
                  PATHEXT: ";;",
                  NoDefaultCurrentDirectoryInExePath: "",
                },
              },
            ]),
    ];
    if (process.platform !== "win32") {
      const elsewhere = join(dir, "elsewhere");
      fs.mkdirSync(elsewhere);
      fs.mkdirSync(join(elsewhere, "child"));
      fs.writeFileSync(join(elsewhere, "tool"), "never launched", {
        mode: 0o755,
      });
      fs.symlinkSync(join(elsewhere, "child"), join(dir, "alias"));
      const search = join(dir, "search-only");
      fs.mkdirSync(search);
      fs.writeFileSync(join(search, "tool"), "never launched", {
        mode: 0o755,
      });
      fs.chmodSync(search, 0o111);
      cases.push(
        { id: "relative-alias", name: "./alias/../tool", env: {} },
        { id: "cwd-alias", name: "./tool", env: {}, cwd: dir + "/alias/.." },
        {
          id: "search-only-path",
          name: "tool",
          env: { PATH: "." },
          cwd: search,
        },
        { id: "search-only-relative", name: "./tool", env: {}, cwd: search },
        { id: "overlong-name", name: "./" + "x".repeat(4096), env: {} },
      );
      if (rawNames) {
        const rawCwd = dir + "/cwd-" + raw;
        fs.mkdirSync(Buffer.from(encodeByteString(rawCwd)));
        fs.writeFileSync(
          Buffer.from(encodeByteString(rawCwd + "/" + raw)),
          "never launched",
          { mode: 0o755 },
        );
        cases.push({
          id: "raw-cwd-path",
          name: raw,
          env: { PATH: "." },
          cwd: rawCwd,
        });
      }
    }
    const recording = JSON.parse(
      fs.readFileSync(
        new URL("./fixtures/resolve-lookpath.json", import.meta.url),
        "utf8",
      ),
    ) as {
      rows: Record<
        "win32" | "posix",
        Record<string, ReturnType<typeof outcome>>
      >;
    };
    const rows =
      recording.rows[process.platform === "win32" ? "win32" : "posix"];
    assert.deepEqual(
      cases.map(({ id }) => id).sort(),
      Object.keys(rows)
        .filter((id) => rawNames || !id.startsWith("raw-"))
        .sort(),
    );
    const tokens: Record<string, string> = {
      DIR: dir,
      QUOTED_DIR: JSON.stringify(dir).slice(1, -1),
      LONG_NAME: "x".repeat(4096),
    };
    for (const c of cases) {
      const row = rows[c.id]!;
      assert.deepEqual(
        outcome(() =>
          subject().lookPath(c.name, {
            platform: process.platform,
            cwd: c.cwd ?? dir,
            env: c.env,
          }),
        ),
        {
          path: expandRecordedTokens(row.path, tokens),
          error: expandRecordedTokens(row.error, tokens),
          errDot: row.errDot,
        },
        JSON.stringify(c),
      );
    }
  } finally {
    if (process.platform !== "win32") {
      try {
        fs.chmodSync(join(dir, "search-only"), 0o755);
      } catch {}
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test(
  "native cmd.exe interpreter exists independently of supplied SystemRoot",
  {
    skip:
      process.platform !== "win32" ? "cmd.exe exists only on Windows" : false,
  },
  () => {
    const system = join(process.env.SYSTEMROOT || "C:\\Windows", "System32");
    const result = subject().buildInvocation(
      { command: join(system, "cmd.exe"), args: ["/d", "/c", "exit", "0"] },
      "win32",
      { SystemRoot: "C:\\definitely-absent" },
    );
    assert.equal(result.application, join(system, "cmd.exe"));
  },
);

// oracle: TestWindowsPATHEXTRelativeDirAndHiddenCacheBoundary
// oracle: TestWindowsBatchSupportedRoundTripAndRejectsMetacharactersBeforeCreate
test(
  "native Windows invocation matches recorded Go 1.27.4 paths, argv and batch refusals",
  {
    skip:
      process.platform !== "win32"
        ? "managed Windows invocation requires Windows"
        : false,
  },
  () => {
    const dir = fs.mkdtempSync(join(tmpdir(), "agentics-managed-lookup-"));
    try {
      for (const name of [
        "tool.exe",
        "tool.cmd",
        "missing.exe.cmd",
        "missing.weird.cmd",
        "extensionless",
      ])
        fs.writeFileSync(join(dir, name), "never executed");
      const cases: {
        id: string;
        command: string;
        args: string[];
        cwd?: string;
      }[] = [
        {
          id: "native-argv",
          command: join(dir, "tool.exe"),
          args: ["space value", 'a"b', "", "tail \\"],
        },
        {
          id: "batch-argv",
          command: join(dir, "tool.cmd"),
          args: ["--model", "m", "", "a\tb"],
        },
        {
          id: "relative-extension-candidate",
          command: ".\\missing.exe",
          args: [],
        },
        {
          id: "cwd-extension-candidate",
          command: "missing.exe",
          args: [],
          cwd: dir,
        },
        {
          id: "absolute-extension-candidate",
          command: join(dir, "missing.exe"),
          args: [],
        },
        {
          id: "absolute-unrecognized-extension",
          command: join(dir, "missing.weird"),
          args: [],
        },
        {
          id: "absolute-extensionless",
          command: join(dir, "extensionless"),
          args: [],
        },
        {
          id: "drive-relative-with-cwd",
          command: "C:tool.exe",
          args: [],
          cwd: dir,
        },
        { id: "rooted-with-cwd", command: "\\tool.exe", args: [], cwd: dir },
        { id: "bare", command: "tool.exe", args: [] },
        { id: "empty", command: "", args: [] },
        ...[
          ["percent", "%"],
          ["bang", "!"],
          ["caret", "^"],
          ["ampersand", "&"],
          ["pipe", "|"],
          ["less-than", "<"],
          ["greater-than", ">"],
          ["quote", '"'],
          ["open-paren", "("],
          ["close-paren", ")"],
          ["carriage-return", "\r"],
          ["newline", "\n"],
          ["control", "\x01"],
          ["trailing-backslash", "space \\"],
        ].map(([label, char]) => ({
          id: `batch-${label}`,
          command: ".\\missing.cmd",
          args: [char!],
        })),
      ];
      const env = {
        PATHEXT: ".EXE;.CMD",
        SystemRoot: "C:\\not-the-system-directory",
      };
      type InvocationOutcome = {
        application: string;
        commandLine: string;
        error: string;
      };
      const { rows } = JSON.parse(
        fs.readFileSync(
          new URL("./fixtures/resolve-invocation-win32.json", import.meta.url),
          "utf8",
        ),
      ) as { rows: Record<string, InvocationOutcome> };
      assert.deepEqual(
        cases.map(({ id }) => id).sort(),
        Object.keys(rows).sort(),
      );

      // The captured argv0 strings differ only by the surrounding quotes when
      // the temporary root contains spaces. These filenames end in .exe or .cmd.
      const argv0 = (value: string) =>
        /[ \t]/.test(value) ? `"${value}"` : value;
      // Use the host's system root independently of the supplied SystemRoot.
      const systemCommand = join(
        process.env.SYSTEMROOT || "C:\\Windows",
        "system32",
        "cmd.exe",
      );
      const tokens = {
        DIR: dir,
        EXE_ARGV0: argv0(join(dir, "tool.exe")),
        CMD_ARGV0: argv0(join(dir, "tool.cmd")),
        SYSTEM_COMMAND: systemCommand,
        SYSTEM_ARGV0: argv0(systemCommand),
      };
      for (const row of cases) {
        const expected = rows[row.id]!;
        let actual: InvocationOutcome;
        try {
          actual = {
            ...subject().buildInvocation(row, "win32", env, { lookupCwd: dir }),
            error: "",
          };
        } catch (error) {
          assert(error instanceof Error);
          actual = { application: "", commandLine: "", error: error.message };
        }
        assert.deepEqual(
          actual,
          {
            application: expandRecordedTokens(expected.application, tokens),
            commandLine: expandRecordedTokens(expected.commandLine, tokens),
            error: expandRecordedTokens(expected.error, tokens),
          },
          JSON.stringify(row),
        );
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);
