import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { test, type TestContext } from "node:test";
import { stagePacket } from "./stage.ts";
import type { StageSource } from "./stage-source.ts";
import type { StageDestination, StageParent } from "./stage-root.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import { nodeFsPath } from "../platform/fs-path.ts";

const name = "agentics-evals-stage-" + "A".repeat(26);
async function fixture(t: TestContext) {
  const home = await fs.mkdtemp(path.join(tmpdir(), "agentics-stage-red-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const packet = path.join(home, "cycle", "P");
  const temp = path.join(home, "temp");
  await fs.mkdir(packet, { recursive: true });
  await fs.mkdir(temp);
  await fs.writeFile(path.join(packet, "prompt.md"), "prompt\r\n");
  return {
    home,
    packet,
    temp,
    options: { tempDir: async () => temp, name: () => name },
  };
}
async function inventory(
  root: string,
  rel = "",
): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  const entries = await fs.readdir(nodeFsPath(path.join(root, rel)), {
    encoding: "buffer",
  });
  for (const bytes of entries) {
    const leaf = decodeByteString(bytes);
    const child = rel ? `${rel}/${leaf}` : leaf;
    const location = nodeFsPath(path.join(root, child));
    const info = await fs.lstat(location);
    if (info.isDirectory()) {
      result[child + "/"] = "directory";
      Object.assign(result, await inventory(root, child));
    } else if (info.isSymbolicLink()) {
      result[child] =
        "link:" +
        (await fs.readlink(location, { encoding: "buffer" })).toString("hex");
    } else result[child] = (await fs.readFile(location)).toString("hex");
  }
  return result;
}
async function link(
  t: TestContext,
  target: string,
  location: string,
  type: "file" | "dir" = "file",
) {
  try {
    await fs.symlink(target, location, type);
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
  return true;
}
function causes(error: unknown): unknown[] {
  return error instanceof AggregateError
    ? error.errors.flatMap(causes)
    : [error];
}

test("negative: stages only packet inputs with exact bytes and empty directories", async (t) => {
  const f = await fixture(t);
  await fs.mkdir(path.join(f.packet, "a"));
  await fs.mkdir(path.join(f.packet, "empty"));
  await fs.writeFile(
    path.join(f.packet, "a", "b.md"),
    Buffer.from([0, 255, 13, 10, 0xc3]),
  );
  await fs.writeFile(path.join(f.home, "cycle", "cycle.json"), "parent secret");
  await fs.mkdir(path.join(f.home, "cycle", "controls", "x"), {
    recursive: true,
  });
  await fs.writeFile(
    path.join(f.home, "cycle", "controls", "x", "secret"),
    "sibling secret",
  );
  const expected = await inventory(f.packet);
  const staged = await stagePacket(f.packet, f.options);
  try {
    assert.equal(staged.dir, path.join(f.temp, name, "current", "P"));
    assert.deepEqual(await inventory(staged.dir), expected);
    assert.deepEqual(await inventory(path.join(f.temp, name)), {
      "current/": "directory",
      "current/P/": "directory",
      ...Object.fromEntries(
        Object.entries(expected).map(([key, value]) => [
          "current/P/" + key,
          value,
        ]),
      ),
    });
  } finally {
    await staged.release();
  }
  await assert.rejects(fs.lstat(path.join(f.temp, name)), { code: "ENOENT" });
  assert.equal(
    await fs.readFile(path.join(f.home, "cycle", "cycle.json"), "utf8"),
    "parent secret",
  );
});

for (const [suffix, prefix] of [
  ["controls/P", "controls/isolated/P"],
  ["controls", "current/controls"],
  ["Controls/P", "current/P"],
  ["a/../P//.", "current/P"],
] as const)
  test(`native path projection: ${suffix}`, async (t) => {
    const f = await fixture(t);
    await fs.mkdir(path.join(f.home, "a"));
    const packet = f.home + path.sep + suffix.replaceAll("/", path.sep);
    await fs.mkdir(path.normalize(packet), { recursive: true });
    const staged = await stagePacket(packet, f.options);
    try {
      assert.equal(staged.dir, path.join(f.temp, name, prefix));
    } finally {
      await staged.release();
    }
  });

test(
  "POSIX literal backslash remains a filename byte",
  {
    skip:
      process.platform === "win32"
        ? "POSIX backslash filename semantics"
        : false,
  },
  async (t) => {
    const f = await fixture(t);
    const packet = path.join(f.home, "controls\\P");
    await fs.mkdir(packet);
    const staged = await stagePacket(packet, f.options);
    try {
      assert.equal(
        staged.dir,
        path.join(f.temp, name, "current", "controls\\P"),
      );
    } finally {
      await staged.release();
    }
  },
);

test("POSIX staging modes cover stage, prefix, nested directories and exclusive files", async (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX file modes are not enforced on Windows");
    return;
  }
  const f = await fixture(t);
  await fs.mkdir(path.join(f.packet, "nested"));
  const staged = await stagePacket(f.packet, f.options);
  try {
    for (const location of [
      path.join(f.temp, name),
      path.dirname(staged.dir),
      staged.dir,
      path.join(staged.dir, "nested"),
    ])
      assert.equal((await fs.stat(location)).mode & 0o777, 0o700);
    assert.equal(
      (await fs.stat(path.join(staged.dir, "prompt.md"))).mode & 0o777,
      0o600,
    );
  } finally {
    await staged.release();
  }
});

for (const kind of ["file", "dir"] as const)
  test(`negative: refuses packet symlink (${kind}) with partial cleanup`, async (t) => {
    const f = await fixture(t);
    const outside = path.join(f.home, "outside");
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, "sentinel"), "outside");
    if (
      !(await link(
        t,
        kind === "dir" ? outside : path.join(outside, "sentinel"),
        path.join(f.packet, "z-link"),
        kind,
      ))
    )
      return;
    await assert.rejects(stagePacket(f.packet, f.options), {
      message: "packet contains symlink z-link",
    });
    await assert.rejects(fs.lstat(path.join(f.temp, name)), { code: "ENOENT" });
    assert.equal(
      await fs.readFile(path.join(outside, "sentinel"), "utf8"),
      "outside",
    );
  });

for (const kind of ["file", "link"] as const)
  test(`packet root ${kind} has exact refusal`, async (t) => {
    const f = await fixture(t);
    const root = path.join(f.home, "root");
    if (kind === "link") {
      if (!(await link(t, f.packet, root, "dir"))) return;
    } else await fs.writeFile(root, "not a directory");
    await assert.rejects(stagePacket(root, f.options), {
      message: "packet root is not a regular directory",
    });
    assert.deepEqual(await fs.readdir(f.temp), []);
  });

test("exclusive stage collision preserves the existing tree", async (t) => {
  const f = await fixture(t);
  await fs.mkdir(path.join(f.temp, name));
  await fs.writeFile(path.join(f.temp, name, "sentinel"), "not owned");
  const before = await inventory(path.join(f.temp, name));
  await assert.rejects(stagePacket(f.packet, f.options), (e) =>
    causes(e).some(
      (c) =>
        (c as NodeJS.ErrnoException).code === "EEXIST" ||
        (c instanceof Error && /file exists|already exists/i.test(c.message)),
    ),
  );
  assert.deepEqual(await inventory(path.join(f.temp, name)), before);
});

test(
  "large file copies beyond the snapshot per-file limit without truncation",
  { timeout: 90_000 },
  async (t) => {
    const f = await fixture(t);
    const size = 64 * 1024 * 1024 + 17;
    const source = await fs.open(path.join(f.packet, "large"), "wx");
    try {
      await source.truncate(size);
      await source.write(Buffer.from("end-marker"), 0, 10, size - 10);
    } finally {
      await source.close();
    }
    await fs.writeFile(path.join(f.packet, "empty"), "");
    const staged = await stagePacket(f.packet, f.options);
    try {
      assert.equal((await fs.stat(path.join(staged.dir, "large"))).size, size);
      assert.deepEqual(
        await fs.readFile(path.join(staged.dir, "large")),
        await fs.readFile(path.join(f.packet, "large")),
      );
      assert.equal((await fs.stat(path.join(staged.dir, "empty"))).size, 0);
    } finally {
      await staged.release();
    }
  },
);

test(
  "raw POSIX names remain distinct from a replacement-character decoy",
  {
    skip:
      process.platform === "win32"
        ? "POSIX invalid-byte filenames require POSIX"
        : process.platform === "darwin"
          ? "APFS refuses file names that are not valid UTF-8"
          : false,
  },
  async (t) => {
    const f = await fixture(t);
    const raw = decodeByteString(Buffer.from([0xfe, 0x2e, 0x6d, 0x64]));
    await fs.writeFile(
      nodeFsPath(path.join(f.packet, raw)),
      Buffer.from([0xff, 0]),
    );
    await fs.writeFile(path.join(f.packet, "\ufffd.md"), "decoy");
    const expected = await inventory(f.packet);
    const staged = await stagePacket(f.packet, f.options);
    try {
      assert.deepEqual(await inventory(staged.dir), expected);
    } finally {
      await staged.release();
    }
  },
);

test(
  "Windows WTF-8 file names retain distinct native UTF-16 units",
  {
    skip:
      process.platform !== "win32" ? "Windows WTF-8 pathname semantics" : false,
  },
  async (t) => {
    const f = await fixture(t);
    const raw = decodeByteString(Buffer.from([0xed, 0xa0, 0x80]));
    await fs.writeFile(nodeFsPath(path.join(f.packet, raw)), "raw-name");
    await fs.writeFile(path.join(f.packet, "\ufffd"), "decoy");
    const staged = await stagePacket(f.packet, f.options);
    try {
      assert.equal(
        await fs.readFile(nodeFsPath(path.join(staged.dir, raw)), "utf8"),
        "raw-name",
      );
      assert.equal(
        await fs.readFile(path.join(staged.dir, "\ufffd"), "utf8"),
        "decoy",
      );
    } finally {
      await staged.release();
    }
  },
);

test("repeated release matches Go1.27.3 and cannot delete a replacement", async (t) => {
  const f = await fixture(t);
  const staged = await stagePacket(f.packet, f.options);
  await staged.release();
  const stage = path.join(f.temp, name);
  await fs.mkdir(stage);
  await fs.writeFile(path.join(stage, "new-owner"), "replacement");
  await assert.rejects(staged.release(), {
    message: `RemoveAll ${name}: file already closed`,
  });
  assert.equal(
    await fs.readFile(path.join(stage, "new-owner"), "utf8"),
    "replacement",
  );
});

// Real resources under operation adapters pin orchestration order independently
// of the still-pending native source/destination owners.
async function ownershipHarness(
  t: TestContext,
  failures: Record<string, Error> = {},
  readError?: Error,
  short = false,
  writeReturned?: Error,
) {
  const f = await fixture(t);
  const trace: string[] = [];
  const errors = failures;
  const input = await fs.open(path.join(f.packet, "prompt.md"), "r");
  let output: Awaited<ReturnType<typeof fs.open>> | undefined;
  t.after(async () => {
    await input.close().catch(() => {});
    await output?.close().catch(() => {});
  });
  const op = async (key: string) => {
    trace.push(key);
    if (errors[key]) throw errors[key];
  };
  let firstRead = true;
  const source: StageSource = {
    async lstat(rel) {
      await op("lstat:" + rel);
      const info = await fs.lstat(path.join(f.packet, rel));
      return {
        isFile: () => info.isFile(),
        isDirectory: () => info.isDirectory(),
        isSymbolicLink: () => info.isSymbolicLink(),
        isIrregular: () =>
          !info.isFile() && !info.isDirectory() && !info.isSymbolicLink(),
      };
    },
    async readDir() {
      await op("readDir");
      return [{ name: "prompt.md", isDirectory: false }];
    },
    async openRegular() {
      await op("input.open");
      return {
        async read(buffer, offset, length, position) {
          trace.push("read");
          if (!firstRead) return { bytesRead: 0 };
          firstRead = false;
          return {
            ...(await input.read(buffer, offset, length, position)),
            error: readError,
          };
        },
        async close() {
          await input.close();
          await op("input.close");
        },
      };
    },
    close: () => op("source.close"),
  };
  const dest: StageDestination = {
    async mkdirAll(rel, mode) {
      await op("mkdirAll");
      await fs.mkdir(path.join(f.temp, name, rel), { recursive: true, mode });
    },
    async createExclusive(rel, mode) {
      await op("output.open");
      output = await fs.open(path.join(f.temp, name, rel), "wx", mode);
      return {
        async write(chunk) {
          await op("write");
          const bytes = short
            ? chunk.subarray(0, Math.max(0, chunk.length - 1))
            : chunk;
          return { ...(await output!.write(bytes)), error: writeReturned };
        },
        async close() {
          await output!.close();
          await op("output.close");
        },
      };
    },
    verify: () => op("destination.verify"),
    close: () => op("destination.close"),
  };
  const parent: StageParent = {
    async createDirectoryExclusive(stageName) {
      await op("mkdir");
      await fs.mkdir(path.join(f.temp, stageName), { mode: 0o700 });
      return {
        verify: () => op("stage.verify"),
        async openDestination() {
          await op("destination.open");
          return dest;
        },
        async removeOwnedTree() {
          await op("remove");
          await fs.rm(path.join(f.temp, stageName), { recursive: true });
        },
      };
    },
    close: () => op("parent.close"),
  };
  const options = {
    ...f.options,
    async openSource() {
      await op("source.open");
      return source;
    },
    async tempDir() {
      await op("temp");
      return f.temp;
    },
    async openParent() {
      await op("parent.open");
      return parent;
    },
  };
  return { ...f, trace, options };
}

test(
  "Windows staging keeps the packet leaf and temp directory spelling rules",
  {
    skip:
      process.platform !== "win32" &&
      "requires the Windows staging path branch",
  },
  async () => {
    const source: StageSource = {
      async lstat() {
        return {
          isDirectory: () => true,
          isFile: () => false,
          isSymbolicLink: () => false,
          isIrregular: () => false,
        };
      },
      async readDir() {
        return [];
      },
      async openRegular() {
        assert.fail("empty packet has no files");
      },
      async close() {},
    };
    const destination: StageDestination = {
      async mkdirAll() {},
      async createExclusive() {
        assert.fail("empty packet has no files");
      },
      async verify() {},
      async close() {},
    };
    const parent: StageParent = {
      async createDirectoryExclusive() {
        return {
          async verify() {},
          async openDestination() {
            return destination;
          },
          async removeOwnedTree() {},
        };
      },
      async close() {},
    };
    for (const [packet, temp, expected] of [
      ["C:\\cycle\\P\\", "C:\\temp", "C:\\temp\\" + name + "\\current\\P"],
      ["C:/cycle/P", "C:\\temp", "C:\\temp\\" + name + "\\current\\P"],
      ["C:\\cycle\\.\\P", "C:\\temp", "C:\\temp\\" + name + "\\current\\P"],
      ["C:\\cycle\\x\\..\\P", "C:\\temp", "C:\\temp\\" + name + "\\current\\P"],
      ["\\\\?\\C:\\cycle\\P", "C:\\temp", "C:\\temp\\" + name + "\\current\\P"],
      ["C:\\cycle\\P", "C:", "C:\\" + name + "\\current\\P"],
      ["C:\\cycle\\P", "C:\\temp\\", "C:\\temp\\" + name + "\\current\\P"],
      [
        "C:\\cycle\\P",
        "\\\\server\\share",
        "\\\\server\\share\\" + name + "\\current\\P",
      ],
      [
        "C:\\cycle\\P",
        "\\\\server\\share\\",
        "\\\\server\\share\\" + name + "\\current\\P",
      ],
      ["C:", "C:\\temp", "C:\\temp\\" + name + "\\current"],
      ["C:\\", "C:\\temp", "C:\\temp\\" + name + "\\current"],
      ["\\\\server\\share\\", "C:\\temp", "C:\\temp\\" + name + "\\current"],
      [
        "C:\\cycle\\\ud800",
        "C:\\temp",
        "C:\\temp\\" + name + "\\current\\\ufffd",
      ],
    ] as const) {
      const staged = await stagePacket(packet, {
        openSource: async () => source,
        openParent: async () => parent,
        tempDir: async () => temp,
        name: () => name,
      });
      try {
        assert.equal(staged.dir, expected, JSON.stringify([packet, temp]));
      } finally {
        await staged.release();
      }
    }
  },
);

for (const [boundary, expected] of [
  ["source.open", ["source.open"]],
  ["temp", ["temp", "source.close"]],
  ["parent.open", ["parent.open", "source.close"]],
  ["mkdir", ["mkdir", "source.close", "parent.close"]],
  ["stage.verify", ["stage.verify", "source.close", "remove", "parent.close"]],
  [
    "destination.open",
    ["destination.open", "source.close", "remove", "parent.close"],
  ],
  [
    "output.open",
    [
      "output.open",
      "input.close",
      "source.close",
      "destination.close",
      "remove",
      "parent.close",
    ],
  ],
  [
    "write",
    [
      "write",
      "input.close",
      "output.close",
      "source.close",
      "destination.close",
      "remove",
      "parent.close",
    ],
  ],
  [
    "input.close",
    [
      "input.close",
      "output.close",
      "source.close",
      "destination.close",
      "remove",
      "parent.close",
    ],
  ],
  [
    "output.close",
    [
      "output.close",
      "source.close",
      "destination.close",
      "remove",
      "parent.close",
    ],
  ],
  [
    "source.close",
    ["source.close", "destination.close", "remove", "parent.close"],
  ],
  ["destination.close", ["destination.close", "remove", "parent.close"]],
] as const)
  test(`ownership failure at ${boundary} closes acquired resources in Go order`, async (t) => {
    const failure = new Error(boundary);
    const h = await ownershipHarness(t, { [boundary]: failure });
    await assert.rejects(stagePacket(h.packet, h.options), (error) => {
      assert.ok(causes(error).includes(failure));
      return true;
    });
    assert.deepEqual(h.trace.slice(h.trace.indexOf(boundary)), expected);
    if (boundary !== "mkdir")
      await assert.rejects(fs.lstat(path.join(h.temp, name)), {
        code: "ENOENT",
      });
  });

test("returned write error wins over its short count and simultaneous read error", async (t) => {
  const read = new Error("read failure");
  const write = new Error("returned write failure");
  const h = await ownershipHarness(t, {}, read, true, write);
  await assert.rejects(stagePacket(h.packet, h.options), (error) => {
    assert.equal(causes(error)[0], write);
    return true;
  });
  assert.equal(h.trace.filter((key) => key === "write").length, 1);
});

test("invalid stage name cannot create or remove any path", async (t) => {
  const f = await fixture(t);
  const outside = path.join(f.home, "sentinel");
  await fs.writeFile(outside, "caller");
  await assert.rejects(
    stagePacket(f.packet, { ...f.options, name: () => "../sentinel" }),
    /invalid.*name/i,
  );
  assert.equal(await fs.readFile(outside, "utf8"), "caller");
  assert.deepEqual(await fs.readdir(f.temp), []);
});

test(
  "Windows extended native source spelling retains Go prefix and leaf",
  {
    skip:
      process.platform !== "win32" ? "Windows extended native paths" : false,
  },
  async (t) => {
    const f = await fixture(t);
    const staged = await stagePacket(
      path.toNamespacedPath(f.packet),
      f.options,
    );
    try {
      assert.equal(staged.dir, path.join(f.temp, name, "current/P"));
    } finally {
      await staged.release();
    }
  },
);

test("copy and all close/remove causes survive in exact order", async (t) => {
  const keys = [
    "write",
    "input.close",
    "output.close",
    "source.close",
    "destination.close",
    "remove",
    "parent.close",
  ];
  const errors = Object.fromEntries(keys.map((key) => [key, new Error(key)]));
  const h = await ownershipHarness(t, errors);
  await assert.rejects(stagePacket(h.packet, h.options), (error) => {
    assert.deepEqual(
      causes(error),
      keys.map((key) => errors[key]),
    );
    assert.equal((error as Error).message, keys.join("\n"));
    return true;
  });
  assert.deepEqual(
    h.trace.filter((key) => keys.includes(key)),
    keys,
  );
  assert.ok(
    (await fs.lstat(path.join(h.temp, name))).isDirectory(),
    "failed removal is not false cleanup success",
  );
});

for (const kind of ["read", "short", "write"] as const)
  test(`copy error precedence: ${kind}`, async (t) => {
    const read = new Error("read failure");
    const write = new Error("write failure");
    const h = await ownershipHarness(
      t,
      kind === "write" ? { write } : {},
      read,
      kind === "short",
    );
    await assert.rejects(stagePacket(h.packet, h.options), (error) => {
      const first = causes(error)[0];
      if (kind === "short")
        assert.equal((first as Error).message, "short write");
      else assert.equal(first, kind === "write" ? write : read);
      return true;
    });
    assert.ok(
      h.trace.indexOf("write") > h.trace.indexOf("read"),
      "bytes accompanying read error are forwarded",
    );
    assert.equal(
      h.trace.filter((key) => key === "write").length,
      1,
      "short/error writes are never retried",
    );
    assert.deepEqual(h.trace.slice(-6), [
      "input.close",
      "output.close",
      "source.close",
      "destination.close",
      "remove",
      "parent.close",
    ]);
  });

test("omitFiles excludes named relative paths from the staged workspace", async (t) => {
  const f = await fixture(t);
  await fs.mkdir(path.join(f.packet, "_eval"), { recursive: true });
  await fs.writeFile(path.join(f.packet, "_eval/bank.md"), "## happy\nGo.\n");
  await fs.writeFile(
    path.join(f.packet, "_eval/rubric.md"),
    "# Secret rubric\n",
  );
  const staged = await stagePacket(f.packet, {
    ...f.options,
    omitFiles: new Set(["_eval/rubric.md"]),
  });
  try {
    assert.equal(
      await fs.readFile(path.join(staged.dir, "_eval/bank.md"), "utf8"),
      "## happy\nGo.\n",
    );
    await assert.rejects(
      fs.readFile(path.join(staged.dir, "_eval/rubric.md")),
      { code: "ENOENT" },
    );
  } finally {
    await staged.release();
  }
});
