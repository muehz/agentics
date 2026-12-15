import { after } from "node:test";
if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {
  fixtureTempDir as tmpdir,
  probeRawNames,
} from "../platform/testing/fs-fixtures.ts";
import { test, type TestContext } from "node:test";
import {
  publishFile,
  publishMetadata,
  publishNoReplace,
  publishNoReplaceWithReceipt,
} from "./publication.ts";
import type {
  PublicationDeps,
  NoReplacePublicationDeps,
} from "./publication.ts";
import { FilesystemError, isNotExist } from "../platform/fs-error.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { WindowsPublicationCapabilityError } from "./windows-publication.ts";

test(
  "negative: POSIX raw path publication preserves names, winner bytes and candidate cleanup",
  {
    skip:
      process.platform === "win32" ? "POSIX filename byte semantics" : false,
  },
  async (t) => {
    const base = await fs.mkdtemp(
      path.join(tmpdir(), "agentics-raw-publication-"),
    );
    t.after(() => fs.rm(base, { recursive: true, force: true }));
    const names = [
      Buffer.from([0xfe]),
      Buffer.from([0xff]),
      Buffer.from([0xe2, 0x82]),
      Buffer.from("�"),
      Buffer.from("😀"),
    ].map((name) => Buffer.concat([name, Buffer.from(".bin")]));
    const capability = await probeRawNames(base, [
      ...names,
      Buffer.from([0xfe]),
    ]);
    const byteTree = async (directory: string) => {
      const result: { Name: string; Data: string; Mode: number }[] = [];
      for (const name of (
        await fs.readdir(Buffer.from(encodeByteString(directory)), {
          encoding: "buffer",
        })
      ).sort(Buffer.compare)) {
        const file = Buffer.concat([
          Buffer.from(encodeByteString(directory + "/")),
          name,
        ]);
        result.push({
          Name: name.toString("base64"),
          Data: (await fs.readFile(file)).toString("base64"),
          Mode: (await fs.stat(file)).mode & 0o777,
        });
      }
      return result;
    };
    const replacementBin = Buffer.from("\ufffd.bin");
    const treeEntry = (name: Buffer, data: string) => ({
      Name: name.toString("base64"),
      Data: Buffer.from(data).toString("base64"),
      Mode: 0o600,
    });
    for (const [index, bytes] of names.entries())
      for (const operation of ["metadata", "link", "cleanup"] as const)
        await t.test(`${operation} ${bytes.toString("hex")}`, async () => {
          const directory = path.join(base, `ts-${operation}-${index}`);
          await fs.mkdir(directory);
          const target = Buffer.concat([Buffer.from(directory + "/"), bytes]);
          const supported = capability[index]!.file === "preserved";
          const existing = operation !== "link" && supported;
          const expectsFailure = !supported || operation === "cleanup";
          if (existing)
            await fs.writeFile(target, "old raw target", { mode: 0o600 });
          else if (operation !== "link") {
            await assert.rejects(
              fs.writeFile(target, "old raw target", { mode: 0o600 }),
              { code: "EILSEQ" },
            );
            t.diagnostic(
              "physical old-target preservation cannot apply after EILSEQ; native publication refusal, valid sentinel and candidate cleanup are asserted",
            );
          }
          if (!bytes.equals(Buffer.from("�.bin")))
            await fs.writeFile(
              path.join(directory, "�.bin"),
              "replacement sentinel",
              { mode: 0o600 },
            );
          const name = decodeByteString(bytes);
          let failure: unknown;
          try {
            if (operation === "metadata")
              await publishMetadata(
                directory,
                name,
                Buffer.from("new raw target"),
              );
            else if (operation === "link")
              await publishNoReplace(
                directory + "/" + name,
                Buffer.from("exclusive raw target"),
                "raw record",
              );
            else
              await publishMetadata(
                directory,
                name,
                Buffer.from("new raw target"),
                {
                  candidate: () => "." + name + ".candidate",
                  openFile: (candidate) =>
                    fs.open(
                      Buffer.from(encodeByteString(candidate)),
                      "wx",
                      0o600,
                    ),
                  write: async (file, data) => {
                    const { bytesWritten } = await file.write(
                      data.subarray(0, 1),
                    );
                    return { bytesWritten };
                  },
                },
              );
          } catch (error) {
            failure = error;
          }
          assert.equal(
            failure !== undefined,
            expectsFailure,
            failure instanceof Error ? failure.message : String(failure),
          );
          assert.equal(isNotExist(failure), false);
          if (!supported)
            assert.ok(
              causes(failure).some(
                (error) =>
                  error instanceof Error &&
                  (error as NodeJS.ErrnoException).code === "EILSEQ",
              ),
              "native refusal retains EILSEQ",
            );
          else if (expectsFailure)
            assert.match((failure as Error).message, /short write/);
          const expectedTree: { Name: string; Data: string; Mode: number }[] =
            [];
          if (!bytes.equals(replacementBin))
            expectedTree.push(
              treeEntry(replacementBin, "replacement sentinel"),
            );
          if (supported)
            expectedTree.push(
              treeEntry(
                bytes,
                operation === "metadata"
                  ? "new raw target"
                  : operation === "link"
                    ? "exclusive raw target"
                    : "old raw target",
              ),
            );
          expectedTree.sort((a, b) =>
            Buffer.compare(
              Buffer.from(a.Name, "base64"),
              Buffer.from(b.Name, "base64"),
            ),
          );
          assert.deepEqual(await byteTree(directory), expectedTree);
        });
    await t.test("raw output root", async () => {
      const native = Buffer.concat([
        Buffer.from(base + "/ts-raw-root-"),
        Buffer.from([0xfe]),
      ]);
      const supported = capability.at(-1)!.directory === "preserved";
      if (supported) await fs.mkdir(native);
      else await assert.rejects(fs.mkdir(native), { code: "EILSEQ" });
      const directory = decodeByteString(native);
      let failure: unknown;
      try {
        await publishMetadata(
          directory,
          "final",
          Buffer.from("native raw output root"),
        );
      } catch (error) {
        failure = error;
      }
      assert.equal(failure !== undefined, !supported);
      assert.equal(isNotExist(failure), !supported);
      if (!supported)
        assert.ok(
          causes(failure).some(
            (error) =>
              error instanceof Error &&
              (error as NodeJS.ErrnoException).code === "ENOENT",
          ),
        );
      assert.deepEqual(
        supported ? await byteTree(directory) : [],
        supported
          ? [treeEntry(Buffer.from("final"), "native raw output root")]
          : [],
      );
    });
  },
);

async function fixture(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "agentics-publication-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, "final"), "old");
  return dir;
}

test("replacement publishes complete bytes and removes the candidate", async (t) => {
  const dir = await fixture(t);
  await publishMetadata(dir, "final", Buffer.from("new"));
  assert.equal(await fs.readFile(path.join(dir, "final"), "utf8"), "new");
  assert.deepEqual(await fs.readdir(dir), ["final"]);
});

test("negative: no-replace publication preserves the existing target", async (t) => {
  const dir = await fixture(t);
  await assert.rejects(
    publishNoReplace(path.join(dir, "final"), Buffer.from("new"), "record"),
    /publish record/,
  );
  assert.equal(await fs.readFile(path.join(dir, "final"), "utf8"), "old");
  assert.deepEqual(await fs.readdir(dir), ["final"]);
});

test("negative: short writes are not retried or published", async (t) => {
  const dir = await fixture(t);
  let writes = 0;
  await assert.rejects(
    publishFile(dir, "final", Buffer.from("new"), 0o600, {
      candidate: () => "candidate",
      write: async (file, bytes) => {
        writes++;
        await file.write(bytes.subarray(0, 1));
        return { bytesWritten: 1 };
      },
    }),
    { message: "publication failed: short write" },
  );
  assert.equal(writes, 1);
  assert.equal(await fs.readFile(path.join(dir, "final"), "utf8"), "old");
  assert.deepEqual(await fs.readdir(dir), ["final"]);
});

test("negative: a failed default write names the candidate under the output directory spelling", async (t) => {
  const dir = await fixture(t);
  for (const output of [dir, dir + "/"]) {
    const error = await caught(
      publishFile(output, "final", Buffer.from("new"), 0o600, {
        candidate: () => "candidate",
        // A read-only descriptor makes the default write fail. One exclusive
        // create returns it, so no second open can meet a replaced candidate.
        openFile: (name) =>
          fs.open(
            name,
            fs.constants.O_RDONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
            0o600,
          ),
      }),
    );
    const separator = output === dir ? path.sep : "";
    assert.ok(
      error.message.startsWith(
        `publication failed: write ${output}${separator}candidate: `,
      ),
      error.message,
    );
    assert.deepEqual(await fs.readdir(dir), ["final"]);
  }
});

test(
  "POSIX slash-terminated publication renames a directory candidate but refuses a file",
  { skip: process.platform === "win32" && "Native POSIX Root.Rename contract" },
  async (t) => {
    const dir = await fixture(t);
    const deps = (kind: "directory" | "file") => ({
      candidate: () => kind,
      async openFile(name: string) {
        if (kind === "file") return fs.open(name, "wx", 0o600);
        await fs.mkdir(name, 0o700);
        return fs.open(name, "r");
      },
      write: (_file: unknown, bytes: Uint8Array) => ({
        bytesWritten: bytes.byteLength,
      }),
      chmod() {},
    });
    await publishFile(
      dir,
      "published/",
      Buffer.from("new"),
      0o600,
      deps("directory"),
    );
    assert.equal(
      (await fs.lstat(path.join(dir, "published"))).isDirectory(),
      true,
    );
    const error = await caught(
      publishFile(dir, "refused/", Buffer.from("new"), 0o600, deps("file")),
    );
    assert.equal(
      error.message,
      `publish refused/: complete candidate retained at ${path.join(dir, "file")}: renameat file refused/: not a directory`,
    );
    assert.deepEqual((await fs.readdir(dir)).sort(), [
      "file",
      "final",
      "published",
    ]);
  },
);

async function caught(operation: Promise<void>): Promise<Error> {
  try {
    await operation;
  } catch (error) {
    assert.ok(error instanceof Error);
    return error;
  }
  assert.fail("operation unexpectedly succeeded");
}
function causes(error: unknown): unknown[] {
  if (!(error instanceof Error)) return [error];
  return [
    error,
    ...(error instanceof AggregateError ? error.errors.flatMap(causes) : []),
    ...(error.cause === undefined ? [] : causes(error.cause)),
  ];
}

test("replacement candidate shape, exclusive open and metadata mode", async (t) => {
  const dir = await fixture(t);
  let opened = "";
  let mode = 0;
  await publishMetadata(dir, "final", new Uint8Array([0, 255, 128]), {
    async openFile(name) {
      opened = name;
      const file = await fs.open(name, "wx", 0o600);
      if (process.platform !== "win32")
        assert.equal((await file.stat()).mode & 0o777, 0o600);
      return file;
    },
    async chmod(name, perm) {
      mode = perm;
      await fs.chmod(name, perm);
    },
  });
  assert.match(path.basename(opened), /^\.final\.[A-Z2-7]{26}\.tmp$/);
  // The root opens its canonical path so that it can refuse a linked ancestor.
  assert.equal(
    path.dirname(opened).toLowerCase(),
    (await fs.realpath(dir)).toLowerCase(),
  );
  assert.equal(mode, 0o600);
  assert.deepEqual(
    await fs.readFile(path.join(dir, "final")),
    Buffer.from([0, 255, 128]),
  );
});

test(
  "replacement applies nondefault permissions before publishing",
  {
    skip:
      process.platform === "win32" &&
      "POSIX permission bits are not implemented by Windows chmod",
  },
  async (t) => {
    const dir = await fixture(t);
    await publishFile(dir, "final", Buffer.from("new"), 0o640);
    assert.equal((await fs.stat(path.join(dir, "final"))).mode & 0o777, 0o640);
  },
);

for (const stage of [
  "candidate",
  "openFile",
  "write",
  "closeFile",
  "chmod",
  "rename",
] as const) {
  test(`negative: replacement ${stage} failure preserves final and exact candidate state`, async (t) => {
    const dir = await fixture(t);
    const error = new Error(`${stage} refused`);
    const calls: string[] = [];
    const deps: Partial<PublicationDeps> = {
      candidate: () => "candidate",
      async write(file, bytes) {
        calls.push("write");
        return file.write(bytes);
      },
      async closeFile(file) {
        calls.push("close");
        await file.close();
      },
      async chmod(name, perm) {
        calls.push("chmod");
        await fs.chmod(name, perm);
      },
      async remove(name) {
        calls.push("remove");
        await fs.unlink(name);
      },
      async rename(source, destination) {
        calls.push("rename");
        await fs.rename(source, destination);
      },
    };
    if (stage === "write")
      deps.write = async (file, bytes) => {
        calls.push("write");
        await file.write(bytes.subarray(0, 1));
        return { bytesWritten: 1, error };
      };
    else if (stage === "closeFile")
      deps.closeFile = async (file) => {
        calls.push("close");
        await file.close();
        throw error;
      };
    else
      deps[stage] = (() => {
        calls.push(stage);
        throw error;
      }) as never;
    const result = await caught(
      publishFile(dir, "final", Buffer.from("new"), 0o600, deps),
    );
    assert.ok(causes(result).includes(error));
    const prefix =
      stage === "openFile"
        ? "openat candidate: "
        : stage === "candidate"
          ? ""
          : stage === "rename"
            ? `publish final: complete candidate retained at ${path.join(dir, "candidate")}: `
            : "publication failed: ";
    assert.equal(result.message, prefix + error.message);
    assert.equal(await fs.readFile(path.join(dir, "final"), "utf8"), "old");
    if (stage === "rename")
      assert.equal(
        await fs.readFile(path.join(dir, "candidate"), "utf8"),
        "new",
      );
    else assert.deepEqual(await fs.readdir(dir), ["final"]);
    assert.equal(
      calls.filter((call) => call === "close").length,
      ["candidate", "openFile"].includes(stage) ? 0 : 1,
    );
    assert.equal(
      calls.filter((call) => call === "remove").length,
      ["write", "closeFile", "chmod"].includes(stage) ? 1 : 0,
    );
  });
}

test("negative: replacement joins write, close and removal errors with original causes", async (t) => {
  const dir = await fixture(t);
  const write = new Error("disk write"),
    close = new Error("file close"),
    remove = new Error("cleanup");
  const error = await caught(
    publishMetadata(dir, "final", Buffer.from("new"), {
      candidate: () => "candidate",
      async write(file, bytes) {
        await file.write(bytes.subarray(0, 1));
        return { bytesWritten: 1, error: write };
      },
      async closeFile(file) {
        await file.close();
        throw close;
      },
      remove() {
        throw remove;
      },
    }),
  );
  assert.equal(
    error.message,
    `publication failed: incomplete candidate retained at ${path.join(dir, "candidate")}: disk write\nfile close\ncleanup`,
  );
  for (const cause of [write, close, remove])
    assert.ok(causes(error).includes(cause));
  assert.equal(await fs.readFile(path.join(dir, "candidate"), "utf8"), "n");
  assert.equal(await fs.readFile(path.join(dir, "final"), "utf8"), "old");
});

test("negative: replacement cleanup absence still reports retained candidate", async (t) => {
  const dir = await fixture(t);
  const absent = new FilesystemError(
    "removeat",
    "candidate",
    "not-exist",
    "absent",
  );
  const error = await caught(
    publishMetadata(dir, "final", Buffer.from("new"), {
      candidate: () => "candidate",
      write: () => ({ bytesWritten: 0 }),
      async remove(name) {
        await fs.unlink(name);
        throw absent;
      },
    }),
  );
  assert.equal(
    error.message,
    `publication failed: incomplete candidate retained at ${path.join(dir, "candidate")}: short write\nremoveat candidate: absent`,
  );
  assert.ok(isNotExist(error));
  assert.deepEqual(await fs.readdir(dir), ["final"]);
});

test("negative: exclusive candidate collisions never remove an unowned file or link", async (t) => {
  const dir = await fixture(t);
  await fs.writeFile(path.join(dir, "candidate"), "unowned");
  for (const kind of ["file", "symlink"] as const) {
    if (kind === "symlink") {
      await fs.unlink(path.join(dir, "candidate"));
      await fs.symlink("final", path.join(dir, "candidate"));
    }
    let removed = false;
    const error = await caught(
      publishMetadata(dir, "final", Buffer.from("new"), {
        candidate: () => "candidate",
        remove() {
          removed = true;
        },
      }),
    );
    assert.equal(error.message, "openat candidate: file exists");
    assert.equal(removed, false);
    assert.equal(
      await fs.readFile(path.join(dir, "candidate"), "utf8"),
      kind === "file" ? "unowned" : "old",
    );
    assert.equal(await fs.readFile(path.join(dir, "final"), "utf8"), "old");
  }
});

test("no-replace distinct payload race has one winner and no leftover temporary file", async (t) => {
  const dir = await fixture(t),
    final = path.join(dir, "winner");
  const payloads = [Buffer.alloc(65536, 65), Buffer.alloc(131072, 66)];
  const results = await Promise.allSettled(
    payloads.map((bytes) => publishNoReplace(final, bytes, "record")),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const winner = results.findIndex((r) => r.status === "fulfilled");
  assert.deepEqual(await fs.readFile(final), payloads[winner]);
  assert.deepEqual((await fs.readdir(dir)).sort(), ["final", "winner"]);
});

test("concurrent readers observe only complete published versions", async (t) => {
  const dir = await fixture(t),
    final = path.join(dir, "final");
  const versions = [Buffer.alloc(65536, 65), Buffer.alloc(131072, 66)];
  await fs.writeFile(final, versions[0]!);
  let finished = false,
    reads = 0;
  const reader = (async () => {
    while (!finished) {
      const bytes = await fs.readFile(final);
      assert.ok(
        versions.some((version) => bytes.equals(version)),
        `partial read: ${bytes.length}`,
      );
      reads++;
    }
  })();
  try {
    for (let i = 0; i < 4; i++)
      await publishMetadata(dir, "final", versions[(i + 1) % 2]!);
  } finally {
    finished = true;
    await reader;
  }
  assert.ok(reads > 0);
  assert.deepEqual(await fs.readdir(dir), ["final"]);
});

test("no-replace uses its distinct temporary naming and cleans up after link success", async (t) => {
  const dir = await fixture(t);
  let temp = "";
  await publishNoReplace(path.join(dir, "new"), Buffer.from("new"), "record", {
    async link(source, final) {
      temp = source;
      await fs.link(source, final);
    },
  });
  assert.match(path.basename(temp), /^\.new\.tmp-[0-9]+$/);
  assert.equal(await fs.readFile(path.join(dir, "new"), "utf8"), "new");
  assert.deepEqual((await fs.readdir(dir)).sort(), ["final", "new"]);
});

test("a confirmed no-replace link returns a receipt even when temp cleanup fails", async (t) => {
  const dir = await fixture(t);
  const final = path.join(dir, "new");
  const data = Buffer.from("new");
  const removeFailure = new Error("remove refused");
  let linkedTemp = "";
  const receipt = await publishNoReplaceWithReceipt(final, data, "record", {
    async link(source, destination) {
      await fs.link(source, destination);
      linkedTemp = source;
    },
    remove(name) {
      assert.equal(name, linkedTemp);
      throw removeFailure;
    },
  });
  assert.equal(receipt.committed, true);
  assert.equal(
    receipt.cleanupError?.message,
    `remove record temp ${linkedTemp}: remove refused`,
  );
  assert.equal(receipt.cleanupError?.cause, removeFailure);
  assert.deepEqual(await fs.readFile(final), data);
  assert.deepEqual(await fs.readFile(linkedTemp), data);
});

for (const linkCompleted of [false, true]) {
  test(`no-replace rejects a ${linkCompleted ? "lost link acknowledgement" : "link failure"}`, async (t) => {
    const dir = await fixture(t);
    const final = path.join(dir, "new");
    const data = Buffer.from("new");
    const cause = linkCompleted
      ? new WindowsPublicationCapabilityError("invalid response")
      : new Error("link refused");
    await assert.rejects(
      publishNoReplaceWithReceipt(final, data, "record", {
        async link(source, destination) {
          if (linkCompleted) await fs.link(source, destination);
          throw cause;
        },
      }),
      { message: `publish record ${final}: ${cause.message}`, cause },
    );
    assert.deepEqual(
      (await fs.readdir(dir)).sort(),
      linkCompleted ? ["final", "new"] : ["final"],
    );
    if (linkCompleted) assert.deepEqual(await fs.readFile(final), data);
  });
}

for (const stage of [
  "createTemp",
  "write",
  "closeFile",
  "link",
  "remove",
] as const) {
  test(`negative: no-replace ${stage} failure preserves exact cleanup ownership`, async (t) => {
    const dir = await fixture(t),
      final = path.join(dir, "new"),
      temp = path.join(dir, "temp");
    const cause = new Error(`${stage} refused`);
    let closes = 0,
      removes = 0;
    const deps: Partial<NoReplacePublicationDeps> = {
      async createTemp() {
        return { name: temp, file: await fs.open(temp, "wx", 0o600) };
      },
      async closeFile(file) {
        closes++;
        await file.close();
        if (stage === "closeFile") throw cause;
      },
      async remove(name) {
        removes++;
        if (stage === "remove") throw cause;
        await fs.unlink(name);
      },
    };
    if (stage === "createTemp")
      deps.createTemp = async () => {
        throw cause;
      };
    if (stage === "write")
      deps.write = async (file, bytes) => {
        await file.write(bytes.subarray(0, 1));
        return { bytesWritten: 1, error: cause };
      };
    if (stage === "link")
      deps.link = () => {
        throw cause;
      };
    const error = await caught(
      publishNoReplace(final, Buffer.from("new"), "record", deps),
    );
    const prefixes = {
      createTemp: `create record temp for ${final}`,
      write: `write record temp ${temp}`,
      closeFile: `close record temp ${temp}`,
      link: `publish record ${final}`,
      remove: `remove record temp ${temp}`,
    };
    assert.equal(error.message, `${prefixes[stage]}: ${cause.message}`);
    assert.ok(causes(error).includes(cause));
    assert.equal(closes, stage === "createTemp" ? 0 : 1);
    assert.equal(removes, stage === "createTemp" ? 0 : 1);
    if (stage === "remove") {
      assert.equal(await fs.readFile(final, "utf8"), "new");
      assert.equal(await fs.readFile(temp, "utf8"), "new");
    } else assert.deepEqual(await fs.readdir(dir), ["final"]);
  });
}

test("negative: no-replace joins write-close-remove and suppresses only removal absence", async (t) => {
  const dir = await fixture(t),
    final = path.join(dir, "new"),
    temp = path.join(dir, "temp");
  const write = new Error("write"),
    close = new Error("close"),
    remove = new Error("remove");
  const error = await caught(
    publishNoReplace(final, Buffer.from("new"), "record", {
      async createTemp() {
        return { name: temp, file: await fs.open(temp, "wx", 0o600) };
      },
      write: () => ({ bytesWritten: 0, error: write }),
      async closeFile(file) {
        await file.close();
        throw close;
      },
      remove: () => {
        throw remove;
      },
    }),
  );
  assert.equal(
    error.message,
    `write record temp ${temp}: write\nclose record temp ${temp}: close\nremove record temp ${temp}: remove`,
  );
  for (const cause of [write, close, remove])
    assert.ok(causes(error).includes(cause));
  await fs.unlink(temp);
  await publishNoReplace(final, Buffer.from("new"), "record", {
    async remove(name) {
      await fs.unlink(name);
      throw new FilesystemError("remove", name, "not-exist", "absent");
    },
  });
  assert.equal(await fs.readFile(final, "utf8"), "new");
  assert.deepEqual((await fs.readdir(dir)).sort(), ["final", "new"]);
});

for (const kind of [
  "parent",
  "absolute",
  "external-alias",
  "absolute-alias",
] as const) {
  for (const stage of ["candidate", "final"] as const) {
    test(`negative: ${stage} ${kind} escape preserves outside sentinel and stage-local state`, async (t) => {
      const base = await fixture(t),
        dir = path.join(base, "root"),
        external = path.join(base, "external");
      await fs.mkdir(dir);
      await fs.mkdir(external);
      await fs.writeFile(path.join(base, "outside"), "sentinel");
      await fs.writeFile(path.join(external, "outside"), "sentinel");
      let name = kind === "parent" ? "../outside" : path.join(base, "outside");
      if (kind.endsWith("alias")) {
        await fs.symlink(
          kind === "external-alias" ? "../external" : external,
          path.join(dir, "alias"),
          "dir",
        );
        name = "alias/outside";
      }
      const candidate = stage === "candidate" ? name : "candidate",
        final = stage === "final" ? name : "final";
      const error = await caught(
        publishMetadata(dir, final, Buffer.from("new"), {
          candidate: () => candidate,
        }),
      );
      assert.equal(
        error.message,
        stage === "candidate"
          ? `openat ${name}: path escapes from parent`
          : `publish ${name}: complete candidate retained at ${path.join(dir, "candidate")}: renameat candidate ${name}: path escapes from parent`,
      );
      assert.equal(
        await fs.readFile(path.join(base, "outside"), "utf8"),
        "sentinel",
      );
      assert.equal(
        await fs.readFile(path.join(external, "outside"), "utf8"),
        "sentinel",
      );
      if (stage === "final")
        assert.equal(
          await fs.readFile(path.join(dir, "candidate"), "utf8"),
          "new",
        );
      else assert.ok(!(await fs.readdir(dir)).includes("candidate"));
    });
  }
}

test("replacement follows internal parent aliases and replaces a final link itself", async (t) => {
  const dir = await fixture(t);
  await fs.mkdir(path.join(dir, "inside"));
  await fs.symlink("inside", path.join(dir, "alias"), "dir");
  await fs.symlink("../final", path.join(dir, "inside", "leaf"));
  await publishMetadata(dir, "alias/leaf", Buffer.from("new"), {
    candidate: () => "candidate",
  });
  assert.equal(
    await fs.readFile(path.join(dir, "inside", "leaf"), "utf8"),
    "new",
  );
  assert.equal(
    (await fs.lstat(path.join(dir, "inside", "leaf"))).isSymbolicLink(),
    false,
  );
  assert.equal(await fs.readFile(path.join(dir, "final"), "utf8"), "old");
});

test("negative: a deterministic parent swap after write never chmods or removes an outside sentinel", async (t) => {
  const base = await fixture(t),
    dir = path.join(base, "root"),
    inside = path.join(dir, "inside"),
    external = path.join(base, "external");
  await fs.mkdir(dir);
  await fs.mkdir(inside);
  await fs.mkdir(external);
  await fs.writeFile(path.join(external, "candidate"), "sentinel");
  await fs.symlink("inside", path.join(dir, "alias"), "dir");
  let chmod = false;
  const error = await caught(
    publishMetadata(dir, "final", Buffer.from("new"), {
      candidate: () => "alias/candidate",
      async write(file, bytes) {
        const result = await file.write(bytes);
        await fs.unlink(path.join(dir, "alias"));
        await fs.symlink("../external", path.join(dir, "alias"), "dir");
        return result;
      },
      chmod() {
        chmod = true;
      },
    }),
  );
  assert.match(
    error.message,
    /^publication failed: incomplete candidate retained at /,
  );
  assert.match(error.message, /path changed during publication/);
  // Cleanup rechecks the swapped parent and reports it instead of removing.
  assert.ok(
    error.message.endsWith(
      "\nremoveat alias/candidate: path changed during publication",
    ),
    error.message,
  );
  assert.equal(chmod, false);
  assert.equal(
    await fs.readFile(path.join(external, "candidate"), "utf8"),
    "sentinel",
  );
  assert.equal(
    await fs.readFile(path.join(inside, "candidate"), "utf8"),
    "new",
  );
});

for (const stage of ["close", "chmod"] as const) {
  test(`negative: ${stage} and removal failure retain complete bytes with ordered causes`, async (t) => {
    const dir = await fixture(t),
      cause = new Error(stage),
      remove = new Error("remove");
    const error = await caught(
      publishMetadata(dir, "final", Buffer.from("new"), {
        candidate: () => "candidate",
        async closeFile(file) {
          await file.close();
          if (stage === "close") throw cause;
        },
        chmod() {
          if (stage === "chmod") throw cause;
        },
        remove() {
          throw remove;
        },
      }),
    );
    assert.equal(
      error.message,
      `publication failed: incomplete candidate retained at ${path.join(dir, "candidate")}: ${stage}\nremove`,
    );
    assert.ok(causes(error).includes(cause));
    assert.ok(causes(error).includes(remove));
    assert.equal(await fs.readFile(path.join(dir, "candidate"), "utf8"), "new");
    assert.equal(await fs.readFile(path.join(dir, "final"), "utf8"), "old");
  });
}

test("negative: no-replace short write closes and removes exactly once without linking", async (t) => {
  const dir = await fixture(t);
  let closes = 0,
    removes = 0,
    writes = 0,
    linked = false,
    temp = "";
  const error = await caught(
    publishNoReplace(path.join(dir, "new"), Buffer.from("new"), "record", {
      async write(file, bytes) {
        writes++;
        await file.write(bytes.subarray(0, 1));
        return { bytesWritten: 1 };
      },
      async closeFile(file) {
        closes++;
        await file.close();
      },
      async remove(name) {
        temp = name;
        removes++;
        await fs.unlink(name);
      },
      link() {
        linked = true;
      },
    }),
  );
  assert.equal(error.message, `write record temp ${temp}: short write`);
  assert.deepEqual([writes, closes, removes, linked], [1, 1, 1, false]);
  assert.deepEqual(await fs.readdir(dir), ["final"]);
});

test("negative: a replaced output root is rejected before candidate creation", async (t) => {
  const base = await fixture(t),
    dir = path.join(base, "root");
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, "final"), "old");
  const error = await caught(
    publishMetadata(dir, "final", Buffer.from("new"), {
      async candidate() {
        await fs.rename(dir, path.join(base, "saved"));
        await fs.mkdir(dir);
        await fs.writeFile(path.join(dir, "final"), "sentinel");
        return "candidate";
      },
    }),
  );
  assert.equal(
    error.message,
    "openat candidate: path changed during publication",
  );
  assert.equal(await fs.readFile(path.join(dir, "final"), "utf8"), "sentinel");
  assert.equal(
    await fs.readFile(path.join(base, "saved", "final"), "utf8"),
    "old",
  );
  assert.deepEqual(await fs.readdir(dir), ["final"]);
});

test("negative: invalid output roots fail before candidate generation", async (t) => {
  const dir = await fixture(t);
  for (const root of ["", path.join(dir, "missing"), path.join(dir, "final")]) {
    let called = false;
    const error = await caught(
      publishMetadata(root, "final", Buffer.from("new"), {
        candidate() {
          called = true;
          return "candidate";
        },
      }),
    );
    assert.equal(called, false);
    if (root.endsWith("final"))
      assert.equal(error.message, `open ${root}: not a directory`);
    else assert.equal(isNotExist(error), true);
  }
  assert.equal(await fs.readFile(path.join(dir, "final"), "utf8"), "old");
});

test("replacement lifecycle preserves messages, candidate bytes and operation counts", async (t) => {
  const base = await fixture(t);
  const candidatePath = `<dir>${path.sep}candidate`;
  const rows = [
    {
      Case: "short",
      Error: "publication failed: short write",
      Candidate: "ABSENT",
      Final: "old",
      Closes: 1,
      Removes: 1,
    },
    {
      Case: "write",
      Error: "publication failed: write",
      Candidate: "ABSENT",
      Final: "old",
      Closes: 1,
      Removes: 1,
    },
    {
      Case: "write-close-remove",
      Error: `publication failed: incomplete candidate retained at ${candidatePath}: write\nclose\nremove`,
      Candidate: "n",
      Final: "old",
      Closes: 1,
      Removes: 1,
    },
    {
      Case: "close",
      Error: "publication failed: close",
      Candidate: "ABSENT",
      Final: "old",
      Closes: 1,
      Removes: 1,
    },
    {
      Case: "close-remove",
      Error: `publication failed: incomplete candidate retained at ${candidatePath}: close\nremove`,
      Candidate: "new",
      Final: "old",
      Closes: 1,
      Removes: 1,
    },
    {
      Case: "chmod",
      Error: "publication failed: chmod",
      Candidate: "ABSENT",
      Final: "old",
      Closes: 1,
      Removes: 1,
    },
    {
      Case: "chmod-remove",
      Error: `publication failed: incomplete candidate retained at ${candidatePath}: chmod\nremove`,
      Candidate: "new",
      Final: "old",
      Closes: 1,
      Removes: 1,
    },
    {
      Case: "rename",
      Error: `publish final: complete candidate retained at ${candidatePath}: rename`,
      Candidate: "new",
      Final: "old",
      Closes: 1,
      Removes: 0,
    },
    {
      Case: "candidate",
      Error: "candidate",
      Candidate: "ABSENT",
      Final: "old",
      Closes: 0,
      Removes: 0,
    },
  ];
  for (const row of rows) {
    const dir = path.join(base, `typescript-${row.Case}`);
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, "final"), "old");
    let closes = 0,
      removes = 0;
    const error = await caught(
      publishFile(dir, "final", Buffer.from("new"), 0o600, {
        candidate() {
          if (row.Case === "candidate") throw new Error("candidate");
          return "candidate";
        },
        async write(file, bytes) {
          if (row.Case === "short" || row.Case.startsWith("write")) {
            const result = await file.write(bytes.subarray(0, 1));
            return {
              ...result,
              ...(row.Case === "short" ? {} : { error: new Error("write") }),
            };
          }
          return file.write(bytes);
        },
        async closeFile(file) {
          closes++;
          await file.close();
          if (row.Case.includes("close")) throw new Error("close");
        },
        async remove(name) {
          removes++;
          if (row.Case.includes("remove")) throw new Error("remove");
          await fs.unlink(name);
        },
        async chmod(name, mode) {
          if (row.Case.startsWith("chmod")) throw new Error("chmod");
          await fs.chmod(name, mode);
        },
        async rename(a, b) {
          if (row.Case === "rename") throw new Error("rename");
          await fs.rename(a, b);
        },
      }),
    );
    const candidate = await fs
      .readFile(path.join(dir, "candidate"), "utf8")
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return "ABSENT";
        throw error;
      });
    assert.deepEqual(
      {
        Case: row.Case,
        Error: error.message.replaceAll(dir, "<dir>"),
        Candidate: candidate,
        Final: await fs.readFile(path.join(dir, "final"), "utf8"),
        Closes: closes,
        Removes: removes,
      },
      row,
    );
  }
});

test(
  "negative: POSIX directory destination retains the completed candidate with EEXIST",
  { skip: process.platform === "win32" && "Native POSIX Root.Rename contract" },
  async (t) => {
    const base = await fixture(t);
    const rows = [
      {
        Case: "directory-link",
        Error: "",
        Exists: false,
        Missing: false,
        Code: 0,
        Candidate: "ABSENT",
        Mode: 0,
        Final: "new",
        Sentinel: "untouched",
        Calls: ["candidate", "write", "close", "chmod"],
      },
      {
        Case: "directory",
        Error:
          "publish final: complete candidate retained at <dir>/candidate: renameat candidate final: file exists",
        Exists: true,
        Missing: false,
        Code: 17,
        Candidate: "new",
        Mode: 0o600,
        Final: "directory:unchanged",
        Sentinel: "untouched",
        Calls: ["candidate", "write", "close", "chmod"],
      },
    ];
    for (const row of rows) {
      const dir = path.join(base, `typescript-${row.Case}`);
      await fs.mkdir(dir);
      await fs.mkdir(path.join(dir, "target"));
      await fs.writeFile(path.join(dir, "target", "sentinel"), "untouched");
      if (row.Case === "directory") {
        await fs.mkdir(path.join(dir, "final"));
        await fs.writeFile(path.join(dir, "final", "sentinel"), "unchanged");
      } else await fs.symlink("target", path.join(dir, "final"));
      const calls: string[] = [];
      let failure: unknown;
      try {
        await publishMetadata(dir, "final", Buffer.from("new"), {
          candidate() {
            calls.push("candidate");
            return "candidate";
          },
          async write(file, bytes) {
            calls.push("write");
            return file.write(bytes);
          },
          async closeFile(file) {
            calls.push("close");
            await file.close();
          },
          async chmod(name, mode) {
            calls.push("chmod");
            await fs.chmod(name, mode);
          },
        });
      } catch (error) {
        failure = error;
      }
      assert.deepEqual(calls, row.Calls);
      assert.equal(
        await fs.readFile(path.join(dir, "target", "sentinel"), "utf8"),
        row.Sentinel,
      );
      const candidate = await fs
        .readFile(path.join(dir, "candidate"), "utf8")
        .catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return "ABSENT";
          throw error;
        });
      assert.equal(candidate, row.Candidate);
      if (row.Case === "directory-link") {
        assert.equal(failure, undefined);
        assert.equal((await fs.lstat(path.join(dir, "final"))).isFile(), true);
        assert.equal(
          await fs.readFile(path.join(dir, "final"), "utf8"),
          row.Final,
        );
      } else {
        assert.equal(
          (await fs.stat(path.join(dir, "candidate"))).mode & 0o777,
          row.Mode,
        );
        assert.equal(
          (await fs.lstat(path.join(dir, "final"))).isDirectory(),
          true,
        );
        assert.equal(
          await fs.readFile(path.join(dir, "final", "sentinel"), "utf8"),
          "unchanged",
        );
        assert.ok(failure instanceof Error);
        const rename = failure.cause;
        assert.ok(rename instanceof FilesystemError);
        assert.equal(rename.op, "renameat");
        assert.equal(rename.path, "candidate final");
        assert.equal(rename.kind, "other");
        assert.equal(isNotExist(failure), row.Missing);
        assert.deepEqual(
          {
            message: failure.message.replaceAll(dir, "<dir>"),
            exists: causes(failure).some(
              (cause) =>
                cause instanceof Error &&
                (cause as NodeJS.ErrnoException).code === "EEXIST",
            ),
          },
          { message: row.Error, exists: row.Exists },
        );
      }
    }
  },
);
