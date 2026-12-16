import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { tmpdir } from "node:os";
import { test, type TestContext } from "node:test";
import { openStageSource, type StageSource } from "./stage-source.ts";
import { stagePacket } from "./stage.ts";

async function fixture(t: TestContext) {
  const home = await fs.mkdtemp(path.join(tmpdir(), "agentics-stage-source-"));
  const owners: StageSource[] = [];
  t.after(async () => {
    for (const owner of owners) await owner.close().catch(() => {});
    await fs.rm(home, { recursive: true, force: true });
  });
  const packet = path.join(home, "P");
  await fs.mkdir(packet);
  return {
    home,
    packet,
    own(source: StageSource) {
      owners.push(source);
      return source;
    },
  };
}
async function symlink(
  t: TestContext,
  target: string,
  name: string,
  type: "file" | "dir",
) {
  try {
    await fs.symlink(target, name, type);
    return true;
  } catch (e) {
    if (
      process.platform === "win32" &&
      (e as NodeJS.ErrnoException).code === "EPERM"
    ) {
      t.skip("creating symlinks needs developer mode or elevation on Windows");
      return false;
    }
    throw e;
  }
}

test("source reads exact binary bytes through the returned validated descriptor", async (t) => {
  const f = await fixture(t);
  const expected = Buffer.from([0, 255, 13, 10, 0xc3]);
  await fs.writeFile(path.join(f.packet, "input"), expected);
  let opened = 0;
  const source = f.own(
    await openStageSource(f.packet, {
      async afterOpen(_rel, handle) {
        opened++;
        assert.ok((await handle.stat()).isFile());
      },
    }),
  );
  const input = await source.openRegular("input");
  try {
    const bytes = Buffer.alloc(32);
    assert.deepEqual(await input.read(bytes, 0, bytes.length, null), {
      bytesRead: expected.length,
    });
    assert.deepEqual(bytes.subarray(0, expected.length), expected);
    assert.deepEqual(await input.read(bytes, 0, bytes.length, null), {
      bytesRead: 0,
    });
    assert.equal(opened, 1);
  } finally {
    await input.close();
  }
});

test("source directory descriptors are refused with the Go regular-file message", async (t) => {
  const f = await fixture(t);
  await fs.mkdir(path.join(f.packet, "dir"));
  const source = f.own(await openStageSource(f.packet));
  await assert.rejects(source.openRegular("dir"), {
    message: "dir: not a regular file",
  });
});

test("source root file and native missing-root errors remain distinct", async (t) => {
  const f = await fixture(t);
  const file = path.join(f.home, "file");
  await fs.writeFile(file, "file");
  await assert.rejects(openStageSource(file), {
    message: "packet root is not a regular directory",
  });
  await assert.rejects(openStageSource(path.join(f.home, "missing")), (e) => {
    assert.notEqual(
      (e as Error).message,
      "packet root is not a regular directory",
    );
    assert.match((e as Error).message, /no such file|cannot find/i);
    return true;
  });
});

test("source root directory link is refused before canonicalization", async (t) => {
  const f = await fixture(t);
  const alias = path.join(f.home, "alias");
  if (!(await symlink(t, f.packet, alias, "dir"))) return;
  await assert.rejects(openStageSource(alias), {
    message: "packet root is not a regular directory",
  });
});

test("source final symlink is not pre-resolved by Root.open", async (t) => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.packet, "real"), "do not follow");
  if (!(await symlink(t, "real", path.join(f.packet, "alias"), "file"))) return;
  let dataOpens = 0;
  const source = f.own(
    await openStageSource(f.packet, {
      async afterOpen() {
        dataOpens++;
      },
    }),
  );
  await assert.rejects(
    source.openRegular("alias"),
    /alias:.*(?:link|regular|changed)/i,
  );
  assert.equal(
    dataOpens,
    0,
    "observed links must never acquire a data descriptor",
  );
});

test("source same-size regular replacement after classification cannot return substitute bytes", async (t) => {
  const f = await fixture(t);
  const location = path.join(f.packet, "input");
  await fs.writeFile(location, "original");
  let swapped = false;
  const source = f.own(
    await openStageSource(f.packet, {
      async afterLstat(rel) {
        if (rel !== "input" || swapped) return;
        swapped = true;
        await fs.rename(location, path.join(f.packet, "retained"));
        await fs.writeFile(location, "replaced");
      },
    }),
  );
  await assert.rejects(
    source.openRegular("input"),
    /input:.*(?:identity|changed)/i,
  );
  assert.equal(swapped, true);
  assert.equal(
    await fs.readFile(path.join(f.packet, "retained"), "utf8"),
    "original",
  );
  assert.equal(await fs.readFile(location, "utf8"), "replaced");
});

test("source descriptor/path substitution after native open closes the actual descriptor", async (t) => {
  const f = await fixture(t);
  const location = path.join(f.packet, "input");
  await fs.writeFile(location, "original");
  let opened: Awaited<ReturnType<typeof fs.open>> | undefined;
  const source = f.own(
    await openStageSource(f.packet, {
      async afterOpen(_rel, handle) {
        opened = handle;
        await fs.rename(location, path.join(f.packet, "retained"));
        await fs.writeFile(location, "substitute");
      },
    }),
  );
  await assert.rejects(
    source.openRegular("input"),
    /input:.*(?:identity|changed)/i,
  );
  assert.ok(opened, "actual native descriptor was observed");
  await assert.rejects(opened.stat(), /closed|invalid|bad file/i);
});

test("source root rename/replacement is an explicit checked-tree error", async (t) => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.packet, "input"), "original");
  const source = f.own(await openStageSource(f.packet));
  await fs.rename(f.packet, path.join(f.home, "retained"));
  await fs.mkdir(f.packet);
  await fs.writeFile(path.join(f.packet, "input"), "substitute");
  await assert.rejects(source.openRegular("input"), /identity|changed/i);
  assert.equal(
    await fs.readFile(path.join(f.packet, "input"), "utf8"),
    "substitute",
  );
});

test(
  "POSIX unwritten FIFO is refused without blocking or a data read",
  {
    skip:
      process.platform === "win32"
        ? "FIFOs and O_NOFOLLOW do not exist on Windows"
        : false,
    timeout: 10_000,
  },
  async (t) => {
    const f = await fixture(t);
    const fifo = path.join(f.packet, "fifo");
    const create = spawnSync("mkfifo", [fifo], {
      timeout: 5000,
      killSignal: "SIGKILL",
      encoding: "utf8",
    });
    assert.equal(create.status, 0, create.stderr || String(create.error));
    assert.ok(create.pid > 0);
    assert.throws(
      () => process.kill(create.pid, 0),
      { code: "ESRCH" },
      "filesystem utility exited; no process fixture remains",
    );
    let opened: Awaited<ReturnType<typeof fs.open>> | undefined;
    const source = f.own(
      await openStageSource(f.packet, {
        async afterOpen(_rel, handle) {
          opened = handle;
        },
      }),
    );
    const info = await source.lstat("fifo");
    assert.equal(info.isFile(), false);
    assert.equal(info.isDirectory(), false);
    await assert.rejects(source.openRegular("fifo"), {
      message: "fifo: not a regular file",
    });
    if (opened) await assert.rejects(opened.stat(), /closed|invalid|bad file/i);
    const temp = path.join(f.home, "temp");
    await fs.mkdir(temp);
    await assert.rejects(stagePacket(f.packet, { tempDir: async () => temp }), {
      message: "packet contains non-regular file fifo",
    });
    assert.deepEqual(await fs.readdir(temp), []);
  },
);

test(
  "Windows junction is an irregular packet entry, not a fabricated symbolic link",
  {
    skip:
      process.platform !== "win32" ? "Windows junction reparse fixture" : false,
  },
  async (t) => {
    const f = await fixture(t);
    const outside = path.join(f.home, "outside");
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, "sentinel"), "outside");
    await fs.symlink(outside, path.join(f.packet, "junction"), "junction");
    const temp = path.join(f.home, "temp");
    await fs.mkdir(temp);
    await assert.rejects(stagePacket(f.packet, { tempDir: async () => temp }), {
      message: "packet contains non-regular file junction",
    });
    assert.deepEqual(await fs.readdir(temp), []);
    assert.equal(
      await fs.readFile(path.join(outside, "sentinel"), "utf8"),
      "outside",
    );
  },
);

test("closed source cannot open or enumerate again", async (t) => {
  const f = await fixture(t);
  const source = f.own(await openStageSource(f.packet));
  await source.close();
  await assert.rejects(source.openRegular("anything"), /closed/);
  await assert.rejects(source.readDir("."), /closed/);
});
