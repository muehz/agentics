import { after } from "node:test";
if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}
import { strict as assert } from "node:assert";
import fs from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fixtureTempDir as tmpdir } from "../platform/testing/fs-fixtures.ts";
import path from "node:path";
import { createWindowsSymlinkUnits } from "../platform/testing/fs-fixtures.ts";
import { test, type TestContext } from "node:test";
import { openRoot, type Root, type RootedFile } from "../storage/root.ts";
import {
  DIRECTORY_OPEN_OP,
  ErrNotExist,
  FilesystemError,
  isNotExist,
} from "../platform/fs-error.ts";
import { PacketDirectoryError, resolveLegacyInput } from "./root.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import {
  walkConfigurationInput,
  readGuidanceInput,
  readConfigurationInput,
  readConfigurationInputBounded,
  missingFromTree,
} from "./controlled-input.ts";

async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(
    path.join(tmpdir(), "agentics-controlled-"),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.writeFile(
    path.join(directory, "input"),
    Buffer.from([0, 255, 10, 4]),
  );
  const root = await openRoot(directory);
  t.after(() => root.close());
  return { directory, root };
}

test("negative: controlled walk rejects malformed-byte aliases of replacement runes", async () => {
  for (const byte of [0x80, 0xfe, 0xff]) {
    const root = {
      readDir: async () => [
        { name: "\ufffd" },
        { name: decodeByteString(Buffer.from([byte])) },
      ],
    } as unknown as Root;
    await assert.rejects(walkConfigurationInput(root, "\ufffd", null), {
      message: "ambiguous case alias \ufffd",
    });
  }
});

test("controlled reads preserve bytes and borrowed root lifetime", async (t) => {
  const { root } = await fixture(t);
  assert.equal(await walkConfigurationInput(root, "input", null), "input");
  const bytes = Buffer.from([0, 255, 10, 4]);
  assert.deepEqual(await readConfigurationInput(root, "input"), bytes);
  assert.deepEqual(
    await readConfigurationInputBounded(root, "input", 4),
    bytes,
  );
  assert.deepEqual(await readGuidanceInput(root, "input", null), bytes);
  assert.equal(await missingFromTree(root, "input", null), false);
});

test("negative: initial portability precedes all filesystem operations", async () => {
  const root = {} as Root;
  for (const rel of ["CON.md", "a:b.md", "trail.", "x/../y.md", "a\\b", ""]) {
    await assert.rejects(walkConfigurationInput(root, rel, null), {
      message: `unsafe portable path ${JSON.stringify(rel)}`,
    });
  }
});

test("negative: missing names use the synthetic absence error and directory reads retain their type", async (t) => {
  const { root, directory } = await fixture(t);
  await fs.mkdir(path.join(directory, "folder"));
  await assert.rejects(readConfigurationInput(root, "absent"), (error) => {
    assert.equal((error as Error).message, "absent: file does not exist");
    assert.equal((error as Error).cause, ErrNotExist);
    assert.equal(isNotExist(error), true);
    return true;
  });
  assert.equal(await missingFromTree(root, "absent", null), true);
  assert.equal(await walkConfigurationInput(root, "folder", null), "folder");
  await assert.rejects(
    readGuidanceInput(root, "folder", null),
    PacketDirectoryError,
  );
  assert.equal(await missingFromTree(root, "folder", null), false);
  assert.equal(await missingFromTree(root, "CON", null), false);
});

test("negative: bounded reads reject oversize and accept empty and exact inputs", async (t) => {
  const { root, directory } = await fixture(t);
  await fs.writeFile(path.join(directory, "empty"), "");
  assert.deepEqual(
    await readConfigurationInputBounded(root, "empty", 1),
    Buffer.alloc(0),
  );
  await assert.rejects(readConfigurationInputBounded(root, "input", 3), {
    message: "input: input exceeds 3-byte limit",
  });
});

async function link(
  t: TestContext,
  directory: string,
  name: string,
  target: string,
  type: "file" | "dir" = "file",
) {
  try {
    await fs.symlink(target, path.join(directory, name), type);
    return true;
  } catch (error) {
    if (
      process.platform === "win32" &&
      (error as NodeJS.ErrnoException).code === "EPERM"
    ) {
      t.skip("creating symlinks needs developer mode or elevation on Windows");
      return false;
    }
    throw error;
  }
}

test("negative: nullable owner refuses aliases while guidance follows a short owned alias", async (t) => {
  const { root, directory } = await fixture(t);
  if (!(await link(t, directory, "alias", "input"))) return;
  await assert.rejects(readConfigurationInput(root, "alias"), {
    message: "controlled input alias alias",
  });
  const transitions: string[][] = [];
  assert.deepEqual(
    await readGuidanceInput(root, "alias", (from, to) => {
      transitions.push([from, to]);
      return true;
    }),
    Buffer.from([0, 255, 10, 4]),
  );
  assert.deepEqual(transitions, [["alias", "input"]]);
  await fs.mkdir(path.join(directory, "target"));
  await fs.writeFile(path.join(directory, "target", "leaf"), "suffix");
  await link(t, directory, "dir-alias", "target", "dir");
  assert.equal(
    await walkConfigurationInput(root, "dir-alias/leaf", () => true),
    "target/leaf",
  );
  await link(t, directory, "dangling", "missing");
  assert.equal(await missingFromTree(root, "dangling", () => true), true);
  assert.equal(await missingFromTree(root, "dangling", null), false);
});

test("negative: ownership checks each transition including crossing and returning", async (t) => {
  const { root, directory } = await fixture(t);
  await fs.mkdir(path.join(directory, "shared"));
  if (!(await link(t, directory, "owned", "middle"))) return;
  await link(t, directory, "middle", "shared/return");
  await link(t, directory, "shared/return", "../input");
  const transitions: string[][] = [];
  await assert.rejects(
    walkConfigurationInput(root, "owned", (from, to) => {
      transitions.push([from, to]);
      return !to.startsWith("shared/");
    }),
    {
      message:
        "controlled input alias owned: symlink crosses an ownership boundary",
    },
  );
  assert.deepEqual(transitions, [
    ["owned", "middle"],
    ["middle", "shared/return"],
  ]);
  assert.equal(
    await walkConfigurationInput(root, "owned", () => true),
    "input",
  );
});

test("negative: absolute, escaping and rewritten nonportable targets retain original labels", async (t) => {
  const { root, directory } = await fixture(t);
  if (!(await link(t, directory, "escape", "../outside"))) return;
  await link(t, directory, "absolute", path.join(directory, "input"));
  await link(t, directory, "unsafe", "CON.md");
  for (const [name, reason] of [
    ["escape", "symlink target leaves the repository"],
    ["absolute", "absolute symlink target"],
    ["unsafe", 'unsafe portable path "CON.md"'],
  ])
    await assert.rejects(
      walkConfigurationInput(root, name!, () => true),
      { message: `controlled input alias ${name}: ${reason}` },
    );
  await assert.rejects(
    walkConfigurationInput(root, "unsafe", () => false),
    {
      message:
        "controlled input alias unsafe: symlink crosses an ownership boundary",
    },
  );
});

test("negative: ordinary and Unicode folded siblings are refused on every volume", async (t) => {
  const { root, directory } = await fixture(t);
  for (const [present, requested] of [
    ["docs.md", "Docs.md"],
    ["ſ.md", "S.md"],
    ["ς.md", "Σ.md"],
    ["K.md", "k.md"],
  ]) {
    await fs.writeFile(path.join(directory, present!), "folded");
    await assert.rejects(walkConfigurationInput(root, requested!, null), {
      message: `ambiguous case alias ${requested}`,
    });
  }
  await fs.writeFile(path.join(directory, "İ.md"), "not simple-fold i");
  await assert.rejects(walkConfigurationInput(root, "i.md", null), {
    message: "i.md: file does not exist",
  });
});

test("negative: exact spelling cannot hide a distinct folded sibling", async (t) => {
  const { root, directory } = await fixture(t);
  await fs.writeFile(path.join(directory, "dual"), "lower");
  await fs.writeFile(path.join(directory, "DUAL"), "upper");
  const names = await fs.readdir(directory);
  if (!names.includes("dual") || !names.includes("DUAL")) {
    t.skip("the volume folds case; cannot create two physical spellings");
    return;
  }
  for (const rel of ["dual", "DUAL"])
    await assert.rejects(walkConfigurationInput(root, rel, null), {
      message: `ambiguous case alias ${rel}`,
    });
});

test(
  "negative: native junction is irregular even when ownership allows it",
  { skip: process.platform !== "win32" },
  async (t) => {
    const { root, directory } = await fixture(t);
    await fs.mkdir(path.join(directory, "target"));
    await fs.symlink(
      path.join(directory, "target"),
      path.join(directory, "junction"),
      "junction",
    );
    for (const owner of [null, () => true])
      await assert.rejects(walkConfigurationInput(root, "junction", owner), {
        message: "controlled input alias junction: irregular entry junction",
      });
  },
);

function policyRoot(overrides: Partial<Root> = {}): Root {
  return {
    readDir: async () =>
      ["a", "b", "input", "alias", "leaf"].map((name) => ({
        name,
        isDirectory: false,
      })),
    lstat: async () => ({
      isFile: () => true,
      isDirectory: () => false,
      isSymbolicLink: () => false,
      isIrregular: () => false,
    }),
    close: async () => {
      throw new Error("borrowed root must not close");
    },
    ...overrides,
  } as Root;
}

test("negative: exact entries never override folded siblings in either enumeration order", async () => {
  for (const names of [
    ["input", "INPUT"],
    ["INPUT", "input"],
  ]) {
    const root = policyRoot({
      readDir: async () => names.map((name) => ({ name, isDirectory: false })),
    });
    await assert.rejects(walkConfigurationInput(root, "input", null), {
      message: "ambiguous case alias input",
    });
  }
});

test("negative: opened descriptor errors retain packet labels, causes and one ignored close", async () => {
  for (const limit of [0, 3]) {
    for (const operation of ["open", "stat"] as const) {
      let closes = 0;
      const failure = new FilesystemError(
        operation === "open" ? "openat" : "stat",
        "input",
        "not-exist",
        "disappeared",
      );
      const root = policyRoot({
        open: async () => {
          if (operation === "open") throw failure;
          return {
            stat: async () => {
              throw failure;
            },
            close: async () => {
              closes++;
              throw new Error("ignored close");
            },
          } as unknown as RootedFile;
        },
      });
      await assert.rejects(
        readConfigurationInputBounded(root, "input", limit),
        {
          message: `input: ${failure.message}`,
          cause: failure,
        },
      );
      assert.equal(closes, operation === "stat" ? 1 : 0);
      assert.equal(await missingFromTree(root, "input", null), true);
    }
  }
});

test("negative: native enumeration, lstat and readlink failures preserve identity and absence", async () => {
  for (const kind of ["not-exist", "permission", "other"] as const) {
    for (const method of ["readDir", "lstat", "readlink"] as const) {
      const error = new FilesystemError("native", "unchanged", kind, "detail");
      const root = policyRoot({
        lstat: async () => ({
          isFile: () => false,
          isDirectory: () => false,
          isSymbolicLink: () => true,
          isIrregular: () => false,
        }),
        [method]: async () => {
          throw error;
        },
      });
      await assert.rejects(
        walkConfigurationInput(root, "alias", () => true),
        (caught) => caught === error,
      );
      assert.equal(
        await missingFromTree(root, "alias", () => true),
        kind === "not-exist",
      );
    }
  }
  const plain = Object.assign(new Error("file does not exist"), {
    code: "ENOENT",
  });
  assert.equal(
    await missingFromTree(
      policyRoot({
        readDir: async () => {
          throw plain;
        },
      }),
      "input",
      null,
    ),
    false,
  );
});

test(
  "negative: Windows enumeration adaptation changes only separator-bounded parent path suffixes",
  { skip: process.platform !== "win32" },
  async () => {
    const detail = "detail: x/y\\z\nsecond: a/b";
    for (const [original, expected] of [
      ["a/b", "a\\b"],
      ["C:/mixed/root/a/b", "C:/mixed/root/a\\b"],
      ["C:\\root\\a/b", "C:\\root\\a\\b"],
      ["unbounda/b", "unbounda/b"],
      ["a/b/child", "a/b/child"],
      ["a\\b", "a\\b"],
    ]) {
      const cause = new Error("native cause");
      const failure = new FilesystemError(
        "readdir",
        original!,
        "not-exist",
        detail,
        {
          cause,
        },
      );
      const root = policyRoot({
        readDir: async (name) => {
          if (name === "a/b") throw failure;
          return [{ name: name === "." ? "a" : "b", isDirectory: true }];
        },
      });
      await assert.rejects(
        walkConfigurationInput(root, "a/b/input", null),
        (caught) => {
          assert.ok(caught instanceof FilesystemError);
          assert.equal(caught.message, `readdir ${expected}: ${detail}`);
          assert.equal(caught.path, expected);
          assert.equal(caught.kind, "not-exist");
          assert.equal(caught.detail, detail);
          assert.equal(isNotExist(caught), true);
          if (original === expected) assert.equal(caught, failure);
          else assert.equal(caught.cause, failure);
          return true;
        },
      );
    }
    const failure = new Error("readdir a/b: do not parse a/b");
    await assert.rejects(
      walkConfigurationInput(
        policyRoot({
          readDir: async (name) => {
            if (name === "a/b") throw failure;
            return [{ name: name === "." ? "a" : "b", isDirectory: true }];
          },
        }),
        "a/b/input",
        null,
      ),
      (caught) => caught === failure,
    );
  },
);

test("negative: bounded and unbounded lifecycle ignores close errors and discards partial reads", async () => {
  for (const limit of [0, 3]) {
    for (const failRead of [false, true]) {
      let reads = 0,
        closes = 0,
        opens = 0;
      const failure = new FilesystemError(
        "read",
        "native",
        "permission",
        "denied",
      );
      const file = {
        stat: async () => ({ isFile: () => true }),
        read: async (buffer: Buffer) => {
          if (reads++ === 0) {
            buffer[0] = 255;
            return { bytesRead: 1 };
          }
          if (failRead) throw failure;
          return { bytesRead: 0 };
        },
        close: async () => {
          closes++;
          throw new Error("ignored close");
        },
      } as unknown as RootedFile;
      const root = policyRoot({
        open: async () => {
          opens++;
          return file;
        },
      });
      if (failRead)
        await assert.rejects(
          readConfigurationInputBounded(root, "input", limit),
          { message: "input: read native: denied", cause: failure },
        );
      else
        assert.deepEqual(
          await readConfigurationInputBounded(root, "input", limit),
          Buffer.from([255]),
        );
      assert.equal(opens, 1);
      assert.equal(closes, 1);
      assert.equal(reads, 2);
    }
  }
});

test("negative: bounded reader consumes only limit plus one bytes and closes on oversize", async () => {
  let consumed = 0,
    closes = 0;
  const root = policyRoot({
    open: async () =>
      ({
        stat: async () => ({ isFile: () => true }),
        read: async (buffer: Buffer, offset: number, length: number) => {
          consumed += length;
          buffer.fill(1, offset, offset + length);
          return { bytesRead: length };
        },
        close: async () => {
          closes++;
        },
      }) as unknown as RootedFile,
  });
  await assert.rejects(readConfigurationInputBounded(root, "input", 3), {
    message: "input: input exceeds 3-byte limit",
  });
  assert.equal(consumed, 4);
  assert.equal(closes, 1);
});

test(
  "negative: native Go NextConfigurationLink, walk and legacy oracles pin targets, errors and hop limits",
  { timeout: 600000 },
  async (t) => {
    const { root, directory } = await fixture(t);
    if (!(await link(t, directory, "probe", "input"))) return;
    type Row = {
      Rel: string;
      Next: string;
      NextError: string;
      Walk: string;
      WalkError: string;
      Missing: boolean;
      Legacy: string;
      LegacyError: string;
    };
    const win = process.platform === "win32";
    const targets = [
      "input",
      "../outside",
      "CON.md",
      ...(win
        ? [
            "/input",
            "\\input",
            "C:input",
            "\\\\server",
            "\\\\server\\share\\input",
            "\\\\?\\C:\\input",
          ]
        : ["/input", "C:input", "\\input"]),
    ];
    await fs.mkdir(path.join(directory, "a/b"), { recursive: true });
    await fs.writeFile(path.join(directory, "a/b/file"), "file");
    for (let i = 1; i <= 41; i++)
      await fs.symlink(
        i === 1 ? "input" : "n" + (i - 1),
        path.join(directory, "n" + i),
      );
    for (const [i, target] of targets.entries()) {
      if (win) {
        const native = target.replaceAll("/", "\\");
        await createWindowsSymlinkUnits({
          link: path.join(directory, "target" + i),
          targetUnits: Array.from({ length: native.length }, (_, index) =>
            native.charCodeAt(index),
          ),
          directory: false,
        });
      } else await fs.symlink(target, path.join(directory, "target" + i));
    }
    // Walking through a regular file fails while opening its directory stream, not while reading it.
    const nonDirError = win
      ? `readdir ${path.join(directory, "a", "b", "file")}: The system cannot find the path specified.`
      : `${DIRECTORY_OPEN_OP} ${path.join(directory, "a", "b", "file")}: not a directory`;
    const rows: Row[] = [
      ...Array.from({ length: 40 }, (_, idx) => {
        const n = idx + 1;
        return {
          Rel: `n${n}`,
          Next: n === 1 ? "input" : `n${n - 1}`,
          NextError: "",
          Walk: "input",
          WalkError: "",
          Missing: false,
          Legacy: "",
          LegacyError: "",
        };
      }),
      {
        Rel: "n41",
        Next: "n40",
        NextError: "",
        Walk: "",
        WalkError: "controlled input alias n41: symlink loop",
        Missing: false,
        Legacy: "",
        LegacyError: "",
      },
      {
        Rel: "a/b/file/child",
        Next: "",
        NextError: nonDirError,
        Walk: "a/b/file/child",
        WalkError: nonDirError,
        Missing: win,
        Legacy: "",
        LegacyError: "",
      },
      {
        Rel: "a/b/missing",
        Next: "",
        NextError: "a/b/missing: file does not exist",
        Walk: "a/b/missing",
        WalkError: "a/b/missing: file does not exist",
        Missing: true,
        Legacy: "",
        LegacyError: "",
      },
      {
        Rel: "missing",
        Next: "",
        NextError: "missing: file does not exist",
        Walk: "missing",
        WalkError: "missing: file does not exist",
        Missing: true,
        Legacy: "",
        LegacyError: "",
      },
      {
        Rel: "target0",
        Next: "input",
        NextError: "",
        Walk: "input",
        WalkError: "",
        Missing: false,
        Legacy: "",
        LegacyError: "",
      },
      {
        Rel: "target1",
        Next: "",
        NextError:
          "controlled input alias target1: symlink target leaves the repository",
        Walk: "target1",
        WalkError:
          "controlled input alias target1: symlink target leaves the repository",
        Missing: false,
        Legacy: "",
        LegacyError: "",
      },
      {
        Rel: "target2",
        Next: "CON.md",
        NextError: "",
        Walk: "",
        WalkError:
          'controlled input alias target2: unsafe portable path "CON.md"',
        Missing: false,
        Legacy: "",
        LegacyError: "",
      },
      {
        Rel: "target3",
        Next: "",
        NextError: "controlled input alias target3: absolute symlink target",
        Walk: "target3",
        WalkError: "controlled input alias target3: absolute symlink target",
        Missing: false,
        Legacy: win ? Buffer.from([0, 255, 10, 4]).toString() : "",
        LegacyError: win ? "" : "target3: path escapes from parent",
      },
      ...(win
        ? [
            {
              Rel: "target4",
              Next: "",
              NextError:
                "controlled input alias target4: absolute symlink target",
              Walk: "target4",
              WalkError:
                "controlled input alias target4: absolute symlink target",
              Missing: false,
              Legacy: Buffer.from([0, 255, 10, 4]).toString(),
              LegacyError: "",
            },
            ...([5, 6, 7, 8] as const).map((i) => ({
              Rel: `target${i}`,
              Next: "",
              NextError: `controlled input alias target${i}: absolute symlink target`,
              Walk: `target${i}`,
              WalkError: `controlled input alias target${i}: absolute symlink target`,
              Missing: false,
              Legacy: "",
              LegacyError: "",
            })),
          ]
        : [
            {
              Rel: "target4",
              Next: "C:input",
              NextError: "",
              Walk: "",
              WalkError:
                'controlled input alias target4: unsafe portable path "C:input"',
              Missing: false,
              Legacy: "",
              LegacyError: "target4: statat C:input: no such file or directory",
            },
            {
              Rel: "target5",
              Next: "\\input",
              NextError: "",
              Walk: "",
              WalkError:
                'controlled input alias target5: unsafe portable path "\\\\input"',
              Missing: false,
              Legacy: "",
              LegacyError: "",
            },
          ]),
    ];
    assert.equal(rows.find((row) => row.Rel === "n40")?.Walk, "input");
    assert.equal(
      rows.find((row) => row.Rel === "n41")?.WalkError,
      "controlled input alias n41: symlink loop",
    );
    for (const row of rows) {
      await t.test(row.Rel, async () => {
        if (row.WalkError) {
          await assert.rejects(
            walkConfigurationInput(root, row.Rel, () => true),
            (caught) => {
              assert.equal((caught as Error).message, row.WalkError);
              assert.equal(isNotExist(caught), row.Missing);
              return true;
            },
          );
        } else
          assert.equal(
            await walkConfigurationInput(root, row.Rel, () => true),
            row.Walk,
          );
        if (row.NextError) assert.equal(row.NextError, row.WalkError);
        else if (row.Next) {
          let observed: string | undefined;
          await assert.rejects(
            walkConfigurationInput(root, row.Rel, (_from, to) => {
              observed = to;
              return false;
            }),
            {
              message: `controlled input alias ${row.Rel}: symlink crosses an ownership boundary`,
            },
          );
          assert.equal(observed, row.Next);
        }
        if (
          process.platform === "win32" &&
          ["target3", "target4"].includes(row.Rel)
        ) {
          assert.equal(
            row.NextError,
            `controlled input alias ${row.Rel}: absolute symlink target`,
          );
          assert.equal(row.LegacyError, "");
          assert.equal(row.Legacy, Buffer.from([0, 255, 10, 4]).toString());
          assert.equal(await resolveLegacyInput(root, row.Rel), "input");
        }
      });
    }
  },
);

test(
  "negative: native FIFO read refuses the descriptor without blocking",
  {
    skip:
      process.platform === "win32"
        ? "FIFOs are not available on Windows"
        : false,
  },
  async (t) => {
    const { directory } = await fixture(t);
    const created = spawnSync("mkfifo", [path.join(directory, "fifo")], {
      encoding: "utf8",
      timeout: 5000,
    });
    assert.equal(created.status, 0, created.stderr);
    const script = `import {openRoot} from ${JSON.stringify(new URL("../storage/root.ts", import.meta.url).href)}; import {readGuidanceInput} from ${JSON.stringify(new URL("./controlled-input.ts", import.meta.url).href)}; console.log(process.pid); const root=await openRoot(${JSON.stringify(directory)}); try {await readGuidanceInput(root,'fifo',null);process.exitCode=1;}catch(e){console.log(e.message);}finally{await root.close();}`;
    const run = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script],
      { encoding: "utf8", timeout: 2000, killSignal: "SIGKILL" },
    );
    const pid = Number(run.stdout.trim().split("\n")[0]);
    if (Number.isSafeInteger(pid) && pid > 0)
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    assert.equal(run.status, 0, `${run.error?.message ?? ""}\n${run.stderr}`);
    assert.equal(
      run.stdout.trim().split("\n").at(-1),
      "fifo: not a regular file",
    );
  },
);
