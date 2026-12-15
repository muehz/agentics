import { after } from "node:test";
if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}
import { strict as assert } from "node:assert";
import fs from "node:fs/promises";
import { constants } from "node:fs";
import { spawnSync } from "node:child_process";
import { fixtureTempDir as tmpdir } from "../platform/testing/fs-fixtures.ts";
import path from "node:path";
import { expectedJson } from "../testing/binary-expectations.ts";
import { inputTree } from "../encoding/vectors/fixture-inputs.ts";
import { createWindowsSymlinkUnits } from "../platform/testing/fs-fixtures.ts";
import { test, type TestContext } from "node:test";
import { openRoot, type Root, type RootedFile } from "../storage/root.ts";
import { FilesystemError, isNotExist } from "../platform/fs-error.ts";
import {
  openPacketInput,
  openPacketFile,
  readPacketFile,
  resolveLegacyInput,
  readLegacyPacketFile,
  PacketDirectoryError,
} from "./root.ts";

async function fixture(t: TestContext) {
  const base = await fs.mkdtemp(path.join(tmpdir(), "agentics-packet-root-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const directory = path.join(base, "root");
  await fs.mkdir(directory);
  await fs.writeFile(path.join(directory, "input"), Buffer.from([0, 255, 10]));
  await fs.writeFile(path.join(base, "outside"), "secret");
  const root = await openRoot(directory);
  t.after(() => root.close());
  return { base, directory, root };
}
async function link(
  t: TestContext,
  target: string,
  name: string,
  type: "file" | "dir" = "file",
) {
  try {
    await fs.symlink(target, name, type);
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

test("packet reads exact bytes and leaves caller root reusable", async (t) => {
  const { root } = await fixture(t);
  for (let i = 0; i < 2; i++)
    assert.deepEqual(
      await readPacketFile(root, "input"),
      Buffer.from([0, 255, 10]),
    );
  const file = await openPacketInput(root, ".");
  assert.equal((await file.stat()).isDirectory(), true);
  await file.close();
});

test(
  "native Windows packet volume policy follows Go-created aliases",
  { skip: process.platform !== "win32" },
  async (t) => {
    const { base, root, directory } = await fixture(t);
    const targets = [
      "\\input",
      "/input",
      "C:input",
      "\\\\server",
      "\\\\server\\share\\input",
      "\\\\?\\C:\\input",
    ];
    const goBase = path.join(base, "reference");
    await fs.mkdir(path.join(goBase, "root"), { recursive: true });
    const rows = await expectedJson<
      { Alias: string; Target: string; Bytes: string; Error: string }[]
    >({
      id: "packet/root-volume-policy",
      base,
      args: [goBase],
      input: { targets, bytes: "inside" },
      trees: { reference: inputTree(goBase) },
      paths: { text: ["*.Error"] },
    });
    await fs.writeFile(path.join(directory, "input"), "inside");
    for (const [index, target] of targets.entries()) {
      const native = target.replaceAll("/", "\\");
      await createWindowsSymlinkUnits({
        link: path.join(directory, "volume" + index),
        targetUnits: Array.from({ length: native.length }, (_, i) =>
          native.charCodeAt(i),
        ),
        directory: false,
      });
    }
    assert.equal(rows.length, 6);
    for (const [i, row] of rows.entries())
      await t.test(
        `${i < 2 ? "accepts" : "negative: rejects"} native target ${JSON.stringify(row.Target)}`,
        async () => {
          if (i < 2) {
            assert.equal(row.Error, "");
            assert.equal(row.Bytes, "inside");
            assert.equal(await resolveLegacyInput(root, row.Alias), "input");
            assert.equal(
              (await readLegacyPacketFile(root, row.Alias)).toString(),
              row.Bytes,
            );
          } else {
            assert.equal(row.Error, `${row.Alias}: path escapes from parent`);
            await assert.rejects(readLegacyPacketFile(root, row.Alias), {
              message: row.Error,
            });
          }
        },
      );
  },
);
test("negative: packet directory has the typed regular-file refusal", async (t) => {
  const { root } = await fixture(t);
  await assert.rejects(
    openPacketFile(root, "."),
    (error) =>
      error instanceof PacketDirectoryError &&
      error.message === ".: not a regular file",
  );
});
test("negative: missing errors retain operation and cause classification", async (t) => {
  const { root } = await fixture(t);
  for (const [run, prefix] of [
    [openPacketInput, "openat missing: "],
    [openPacketFile, "missing: openat missing: "],
    [resolveLegacyInput, "missing: statat missing: "],
  ] as const) {
    await assert.rejects(run(root, "missing"), (error) => {
      assert.ok(error instanceof Error);
      assert.ok(error.message.startsWith(prefix));
      assert.equal(isNotExist(error), true);
      return true;
    });
  }
});
test("negative: legacy limits allow 39 aliases but reject 40 and 41 independently of generic eight", async (t) => {
  const { directory, root } = await fixture(t);
  if (!(await link(t, "input", path.join(directory, "n1")))) return;
  for (let i = 2; i <= 41; i++)
    await fs.symlink(`n${i - 1}`, path.join(directory, `n${i}`));
  for (const n of [8, 9, 39])
    assert.equal(await resolveLegacyInput(root, `n${n}`), "input");
  for (const n of [40, 41])
    await assert.rejects(resolveLegacyInput(root, `n${n}`), {
      message: `packet input alias n${n}: too many symlinks`,
    });
  assert.deepEqual(await readPacketFile(root, "n8"), Buffer.from([0, 255, 10]));
  await assert.rejects(readPacketFile(root, "n9"), /too many/);
});
test("negative: escaping aliases and post-discovery replacement cannot return outside bytes", async (t) => {
  const { base, directory, root } = await fixture(t);
  if (!(await link(t, "../outside", path.join(directory, "escape")))) return;
  await fs.symlink(
    path.join(base, "outside"),
    path.join(directory, "absolute"),
  );
  for (const rel of ["escape", "absolute"])
    await assert.rejects(resolveLegacyInput(root, rel), {
      message: `${rel}: path escapes from parent`,
    });
  assert.equal(await resolveLegacyInput(root, "input"), "input");
  await fs.unlink(path.join(directory, "input"));
  await fs.symlink("../outside", path.join(directory, "input"));
  await assert.rejects(readPacketFile(root, "input"), {
    message: "input: openat input: path escapes from parent",
  });
});
test(
  "native volume policy permits POSIX colon-bearing alias targets",
  { skip: process.platform === "win32" },
  async (t) => {
    const { root, directory } = await fixture(t);
    await fs.writeFile(path.join(directory, "C:input"), "colon");
    await fs.symlink("C:input", path.join(directory, "alias"));
    assert.equal(
      (await readLegacyPacketFile(root, "alias")).toString(),
      "colon",
    );
  },
);
test("packet uses the validated descriptor, ignores close failures and discards partial read bytes", async () => {
  let closes = 0,
    reads = 0,
    opens = 0;
  const failure = new FilesystemError("read", "native", "other", "broken");
  const handle = {
    stat: async () => ({ isFile: () => true }),
    read: async (buffer: Buffer) => {
      if (reads++ === 0) {
        buffer[0] = 7;
        return { bytesRead: 1 };
      }
      throw failure;
    },
    close: async () => {
      closes++;
      throw new Error("close ignored");
    },
  } as unknown as RootedFile;
  const root = {
    open: async (_name: string, flags: number) => {
      opens++;
      assert.equal(
        flags,
        constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0),
      );
      return handle;
    },
  } as Root;
  await assert.rejects(readPacketFile(root, "input"), (error) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, "input: read native: broken");
    assert.equal(error.cause, failure);
    return true;
  });
  assert.equal(closes, 1);
  assert.equal(opens, 1);
  reads = 0;
  handle.read = async (buffer) => {
    if (reads++ === 0) {
      buffer[0] = 9;
      return { bytesRead: 1 };
    }
    return { bytesRead: 0 };
  };
  assert.deepEqual(await readPacketFile(root, "input"), Buffer.from([9]));
  assert.equal(closes, 2);
});
test("negative: packet stat failure closes once and retains descriptor error", async () => {
  let closes = 0;
  const cause = new FilesystemError(
    "stat",
    "native",
    "other",
    "file already closed",
  );
  const root = {
    open: async () => ({
      stat: async () => {
        throw cause;
      },
      close: async () => {
        closes++;
      },
    }),
  } as unknown as Root;
  await assert.rejects(openPacketFile(root, "input"), {
    message: "input: stat native: file already closed",
    cause,
  });
  assert.equal(closes, 1);
});

test("negative: alias readlink errors pass through without an extra packet label", async () => {
  const failure = new FilesystemError(
    "readlinkat",
    "alias",
    "other",
    "injected",
  );
  const root = {
    lstat: async () => ({ isSymbolicLink: () => true }),
    readlink: async () => {
      throw failure;
    },
  } as unknown as Root;
  await assert.rejects(
    resolveLegacyInput(root, "alias"),
    (error) => error === failure,
  );
});

test("packet keeps reading the validated descriptor after its pathname is replaced", async (t) => {
  const { root, directory } = await fixture(t);
  const original = root.open.bind(root);
  t.mock.method(root, "open", async (...args: Parameters<Root["open"]>) => {
    const file = await original(...args);
    const stat = file.stat.bind(file);
    t.mock.method(
      file,
      "stat",
      async (...options: Parameters<RootedFile["stat"]>) => {
        const info = await stat(...options);
        await fs.rename(
          path.join(directory, "input"),
          path.join(directory, "saved"),
        );
        await fs.writeFile(path.join(directory, "input"), "replacement");
        return info;
      },
    );
    return file;
  });
  assert.deepEqual(
    await readPacketFile(root, "input"),
    Buffer.from([0, 255, 10]),
  );
});
test(
  "negative: native FIFO type refusal is nonblocking",
  {
    skip:
      process.platform === "win32"
        ? "FIFOs and O_NOFOLLOW do not exist on Windows"
        : false,
  },
  async (t) => {
    const { directory } = await fixture(t);
    const create = spawnSync("mkfifo", [path.join(directory, "fifo")], {
      timeout: 5000,
      encoding: "utf8",
    });
    assert.equal(create.status, 0, create.stderr);
    const script = `import {openRoot} from ${JSON.stringify(new URL("../storage/root.ts", import.meta.url).href)}; import {openPacketFile} from ${JSON.stringify(import.meta.url)};`;
    const run = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        script.replace(
          JSON.stringify(import.meta.url),
          JSON.stringify(new URL("./root.ts", import.meta.url).href),
        ) +
          `console.log(process.pid); const root=await openRoot(${JSON.stringify(directory)}); try { await openPacketFile(root,'fifo'); process.exitCode=1; } catch(e) { console.log(e.message); } finally {await root.close();}`,
      ],
      // A blocking open never returns, so any finite timeout still fails the
      // test; ten seconds leaves room for Node to start and load TypeScript
      // on a loaded two-CPU runner, where one second was not enough.
      { timeout: 10_000, killSignal: "SIGKILL", encoding: "utf8" },
    );
    const pid = Number(run.stdout.trim().split("\n")[0]);
    if (Number.isSafeInteger(pid) && pid > 0)
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(
      run.stdout.trim().split("\n").at(-1),
      "fifo: not a regular file",
    );
  },
);
