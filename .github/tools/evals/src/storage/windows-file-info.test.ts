import { after } from "node:test";
if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}
import { strict as assert } from "node:assert";
import { test } from "node:test";
import fs from "node:fs/promises";
import path from "node:path";
import { fixtureTempDir as tmpdir } from "../platform/testing/fs-fixtures.ts";
import { windowsPathUnits } from "../platform/fs-path.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import { expectedJson } from "../testing/binary-expectations.ts";
import { inputTree } from "../encoding/vectors/fixture-inputs.ts";
import {
  queryWindowsReadDir,
  WindowsReadDirError,
} from "./windows-read-dir.ts";
import {
  queryWindowsRootPaths,
  createWindowsRootPathCleaner,
  WindowsRootPathError,
} from "./windows-root-path.ts";
import {
  windowsRename,
  windowsLink,
  WindowsPublicationError,
} from "./windows-publication.ts";

test(
  "negative: native boundary NUL refusals match Go before touching the truncated paths",
  { skip: process.platform !== "win32" },
  async (t) => {
    const base = await fs.mkdtemp(path.join(tmpdir(), "agentics-native-nul-"));
    t.after(() => fs.rm(base, { recursive: true, force: true }));
    await fs.writeFile(path.join(base, "source"), "SOURCE-SENTINEL");
    await fs.writeFile(path.join(base, "destination"), "DESTINATION-SENTINEL");
    const oracle = await expectedJson<{
      Rows: { Name: string; Detail: string; Code: number }[];
    }>({
      id: "storage/windows-file-info-nul",
      base,
      input: {
        suffix: "\0suffix",
        operations: [
          "metadata",
          "directory",
          "fullpath",
          "rename-source",
          "rename-destination",
          "link-source",
          "link-destination",
        ],
      },
      trees: inputTree(base),
    });
    const source = path.join(base, "source"),
      destination = path.join(base, "destination"),
      badSource = source + "\0suffix",
      badDestination = destination + "\0suffix";
    const actions: Record<string, () => unknown> = {
      metadata: () => queryWindowsFileInfo([badSource]),
      directory: () => queryWindowsReadDir(base + "\0suffix"),
      fullpath: () => createWindowsRootPathCleaner()(badSource),
      "rename-source": () => windowsRename(badSource, destination),
      "rename-destination": () => windowsRename(source, badDestination),
      "link-source": () => windowsLink(badSource, destination),
      "link-destination": () => windowsLink(source, badDestination),
    };
    for (const row of oracle.Rows) {
      assert.equal(row.Code, 536870951);
      assert.equal(row.Detail, "invalid argument");
      assert.throws(actions[row.Name]!, (error) => {
        assert.ok(
          error instanceof WindowsFileInfoError ||
            error instanceof WindowsReadDirError ||
            error instanceof WindowsRootPathError ||
            error instanceof WindowsPublicationError,
        );
        assert.equal(error.nativeCode, row.Code);
        assert.equal(error.message, row.Detail);
        return true;
      });
    }
    assert.throws(
      () => queryWindowsFileInfo([path.join(base, "missing"), badSource]),
      (error) =>
        error instanceof WindowsFileInfoError && error.nativeCode === 2,
    );
    assert.throws(
      () => queryWindowsFileInfo([badSource, path.join(base, "missing")]),
      (error) =>
        error instanceof WindowsFileInfoError && error.nativeCode === 536870951,
    );
    const cleaned = queryWindowsRootPaths([
      { name: "ordinary", prefix: [], suffix: [] },
      { name: "bad\0name", prefix: [], suffix: [] },
      { name: "?\0name", prefix: [], suffix: [] },
    ]);
    assert.deepEqual(
      cleaned.map((result) => result.errorCode),
      [0, 536870951, 123],
    );
    assert.equal(await fs.readFile(source, "utf8"), "SOURCE-SENTINEL");
    assert.equal(
      await fs.readFile(destination, "utf8"),
      "DESTINATION-SENTINEL",
    );
    assert.deepEqual((await fs.readdir(base)).sort(), [
      "destination",
      "source",
    ]);
  },
);

test("negative: file-info distinguishes WTF8 path units from invalid-byte replacement", () => {
  const names = [
    decodeByteString(Buffer.from("edb3be", "hex")),
    decodeByteString(Buffer.from([0xfe])),
    "😀",
  ];
  queryWindowsFileInfo(names, {
    systemRoot: "C:\\Windows",
    run: (_command, _args, settings) => {
      assert.deepEqual(JSON.parse(settings.input as string), [
        { nameUnits: [0xdcfe] },
        { nameUnits: [0xfffd] },
        { nameUnits: [0xd83d, 0xde00] },
      ]);
      return {
        status: 0,
        stdout: JSON.stringify(
          names.map(() => ({
            attributes: 0,
            tag: 0,
            errorCode: 0,
            errorMessage: "",
          })),
        ),
        stderr: "",
      };
    },
  });
});
import {
  queryWindowsFileInfo,
  WindowsFileInfoCapabilityError,
  WindowsFileInfoError,
} from "./windows-file-info.ts";
import { windowsFileInfoEnvironment } from "./windows-file-info.ts";

test("native file-info transport keeps names in JSON and bounds execution and output", () => {
  const names = ["C:\\x'; throw 'injected'; #"];
  assert.deepEqual(
    queryWindowsFileInfo(names, {
      systemRoot: "C:\\Windows",
      run(command, args, settings) {
        assert.equal(
          command,
          "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
        );
        assert.equal(settings.shell, false);
        assert.equal(settings.windowsHide, true);
        assert.equal(settings.timeout, 10000);
        assert.equal(settings.maxBuffer, 1024 * 1024);
        assert.deepEqual(
          JSON.parse(settings.input as string),
          names.map((name) => ({ nameUnits: windowsPathUnits(name) })),
        );
        assert.equal(
          Buffer.from(args.at(-1)!, "base64")
            .toString("utf16le")
            .includes(names[0]!),
          false,
        );
        return {
          status: 0,
          stdout:
            '[{"attributes":1040,"tag":2684354563,"errorCode":0,"errorMessage":""}]',
          stderr: "",
        };
      },
    }),
    [{ attributes: 1040, tag: 2684354563 }],
  );
});
test("negative: native file-info failures and malformed responses fail closed", () => {
  const cause = new Error("deadline");
  assert.throws(
    () =>
      queryWindowsFileInfo(["x"], {
        systemRoot: "C:\\Windows",
        run: () => ({ status: null, stdout: "", stderr: "", error: cause }),
      }),
    (error) =>
      error instanceof WindowsFileInfoCapabilityError &&
      error.cause === cause &&
      error.message ===
        "Windows file metadata unavailable: PowerShell native query failed",
  );
  for (const stdout of [
    "oops",
    "[]",
    "{}",
    '[{"attributes":0,"tag":-1}]',
    '[{"attributes":0,"tag":4294967296}]',
    '[{"attributes":"0","tag":0}]',
  ])
    assert.throws(
      () =>
        queryWindowsFileInfo(["x"], {
          systemRoot: "C:\\Windows",
          run: () => ({ status: 0, stdout, stderr: "" }),
        }),
      WindowsFileInfoCapabilityError,
    );
});
test("native lookup errors retain their code and message independently of capability failures", () => {
  assert.throws(
    () =>
      queryWindowsFileInfo(["x"], {
        systemRoot: "C:\\Windows",
        run: () => ({
          status: 0,
          stdout:
            '[{"attributes":0,"tag":0,"errorCode":2,"errorMessage":"missing"}]',
          stderr: "",
        }),
      }),
    (error) =>
      error instanceof WindowsFileInfoError &&
      error.nativeCode === 2 &&
      error.message === "missing",
  );
});
test(
  "native Windows file-info distinguishes actual junction, symlink, file and directory",
  { skip: process.platform !== "win32" },
  async (t) => {
    const base = await fs.mkdtemp(path.join(tmpdir(), "agentics-file-info-"));
    t.after(() => fs.rm(base, { recursive: true, force: true }));
    await fs.mkdir(path.join(base, "dir"));
    await fs.writeFile(path.join(base, "file"), "ok");
    await fs.symlink(
      path.join(base, "dir"),
      path.join(base, "junction"),
      "junction",
    );
    try {
      await fs.symlink("file", path.join(base, "link"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EPERM") {
        t.skip(
          "creating symlinks needs developer mode or elevation on Windows",
        );
        return;
      }
      throw error;
    }
    const values = queryWindowsFileInfo(
      ["junction", "link", "file", "dir"].map((name) => path.join(base, name)),
    );
    assert.equal(values[0]!.tag, 0xa0000003);
    assert.equal(values[1]!.tag, 0xa000000c);
    assert.equal(values[2]!.tag, 0);
    assert.equal(values[3]!.attributes & 0x10, 0x10);
  },
);

function todaysFileInfoEnvironment(systemRoot: string) {
  return {
    SystemRoot: systemRoot,
    WINDIR: systemRoot,
    PATH: `${systemRoot}\\System32`,
    ...(process.env.TEMP ? { TEMP: process.env.TEMP } : {}),
    ...(process.env.TMP ? { TMP: process.env.TMP } : {}),
  };
}

test("file-info PowerShell child environment is today's entries when the host reports nothing", () => {
  assert.deepEqual(
    windowsFileInfoEnvironment("C:\\Windows", () => undefined),
    todaysFileInfoEnvironment("C:\\Windows"),
  );
});

test("file-info PowerShell child environment forwards the host's PSMODULEANALYSISCACHEPATH", () => {
  assert.deepEqual(
    windowsFileInfoEnvironment("C:\\Windows", (name) =>
      name === "PSMODULEANALYSISCACHEPATH" ? "C:\\cache\\analysis" : undefined,
    ),
    {
      ...todaysFileInfoEnvironment("C:\\Windows"),
      PSModuleAnalysisCachePath: "C:\\cache\\analysis",
    },
  );
});

test("file-info query hands the injected host's cache path to the run in the PowerShell child environment", () => {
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
  assert.throws(
    () =>
      queryWindowsFileInfo(["C:\\x"], {
        systemRoot,
        run,
        host: (name) =>
          name === "PSMODULEANALYSISCACHEPATH"
            ? "C:\\cache\\analysis"
            : undefined,
      }),
    WindowsFileInfoCapabilityError,
  );
  assert.throws(
    () =>
      queryWindowsFileInfo(["C:\\x"], {
        systemRoot,
        run,
        host: () => undefined,
      }),
    WindowsFileInfoCapabilityError,
  );
  assert.deepEqual(seen[0], {
    ...todaysFileInfoEnvironment(systemRoot),
    PSModuleAnalysisCachePath: "C:\\cache\\analysis",
  });
  assert.deepEqual(
    seen[1],
    windowsFileInfoEnvironment(systemRoot, () => undefined),
  );
});
