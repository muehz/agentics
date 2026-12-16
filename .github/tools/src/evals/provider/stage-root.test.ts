import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { test, type TestContext } from "node:test";
import {
  openStageParent,
  type StageParent,
  type StageDestination,
  type StageOutput,
} from "./stage-root.ts";
import { stagePacket } from "./stage.ts";
import { nodeFsPath } from "../platform/fs-path.ts";

const name = "agentics-evals-stage-" + "A".repeat(26);
async function fixture(t: TestContext) {
  const home = await fs.mkdtemp(path.join(tmpdir(), "agentics-stage-owner-"));
  const owners: { close(): Promise<void> }[] = [];
  t.after(async () => {
    for (const owner of owners.reverse()) await owner.close().catch(() => {});
    await fs.rm(home, { recursive: true, force: true });
  });
  const temp = path.join(home, "temp");
  await fs.mkdir(temp);
  return {
    home,
    temp,
    stage: path.join(temp, name),
    own<T extends StageParent | StageDestination | StageOutput>(owner: T): T {
      owners.push(owner);
      return owner;
    },
  };
}
function components(error: unknown): unknown[] {
  return error instanceof AggregateError
    ? error.errors.flatMap(components)
    : [error];
}
const nativeLstat = (location: string) =>
  fs.lstat(nodeFsPath(location), { bigint: true });
const nativeReadDir = (location: string) => fs.readdir(nodeFsPath(location));
async function symlink(
  t: TestContext,
  target: string,
  location: string,
  type: "file" | "dir" | "junction",
) {
  try {
    await fs.symlink(target, location, type);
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

test("owned exclusive mkdir returns ownership before first fallible postcheck", async (t) => {
  const f = await fixture(t);
  const metadata = new Error("post-mkdir identity unavailable");
  let queries = 0;
  const parent = f.own(
    await openStageParent(f.temp, {
      async lstat(location) {
        if (location === f.stage) {
          queries++;
          throw metadata;
        }
        return nativeLstat(location);
      },
    }),
  );
  const token = await parent.createDirectoryExclusive(name);
  assert.ok(
    (await fs.lstat(f.stage)).isDirectory(),
    "mkdir succeeded and token was returned",
  );
  await assert.rejects(token.verify(), (error) =>
    components(error).some(
      (e) => e === metadata || (e as Error).cause === metadata,
    ),
  );
  await assert.rejects(
    token.removeOwnedTree(),
    /identity|ownership|post-mkdir/i,
  );
  assert.ok(queries > 0 && queries < 10, "identity recovery is bounded");
  assert.ok(
    (await fs.lstat(f.stage)).isDirectory(),
    "unidentified stage is unresolved, not falsely removed",
  );
});

test("exclusive directory collision never adopts or deletes caller bytes", async (t) => {
  const f = await fixture(t);
  await fs.mkdir(f.stage);
  await fs.writeFile(path.join(f.stage, "sentinel"), "caller");
  const parent = f.own(await openStageParent(f.temp));
  await assert.rejects(parent.createDirectoryExclusive(name), /exist/i);
  await parent.close();
  assert.equal(
    await fs.readFile(path.join(f.stage, "sentinel"), "utf8"),
    "caller",
  );
});

test("exclusive destination file creation preserves an existing file", async (t) => {
  const f = await fixture(t);
  const parent = f.own(await openStageParent(f.temp));
  const token = await parent.createDirectoryExclusive(name);
  await token.verify();
  const dest = f.own(await token.openDestination());
  await dest.mkdirAll("current/P", 0o700);
  const output = f.own(await dest.createExclusive("current/P/input", 0o600));
  assert.equal((await output.write(Buffer.from("owned"))).bytesWritten, 5);
  await output.close();
  await assert.rejects(
    dest.createExclusive("current/P/input", 0o600),
    /exist/i,
  );
  assert.equal(
    await fs.readFile(path.join(f.stage, "current/P/input"), "utf8"),
    "owned",
  );
});

test("unrecorded destination directory is never silently adopted", async (t) => {
  const f = await fixture(t);
  const parent = f.own(await openStageParent(f.temp));
  const token = await parent.createDirectoryExclusive(name);
  await token.verify();
  const dest = f.own(await token.openDestination());
  await fs.mkdir(path.join(f.stage, "intruder"));
  await fs.writeFile(path.join(f.stage, "intruder/sentinel"), "untouched");
  await assert.rejects(
    dest.mkdirAll("intruder/nested", 0o700),
    /ownership|identity|exist|changed/i,
  );
  assert.deepEqual(await fs.readdir(path.join(f.stage, "intruder")), [
    "sentinel",
  ]);
});

test("destination file descriptor/path substitution is refused before writing", async (t) => {
  const f = await fixture(t);
  const parent = f.own(await openStageParent(f.temp));
  const token = await parent.createDirectoryExclusive(name);
  await token.verify();
  const dest = f.own(await token.openDestination());
  await dest.mkdirAll("current/P", 0o700);
  const output = f.own(await dest.createExclusive("current/P/input", 0o600));
  const target = path.join(f.stage, "current/P/input");
  await fs.rename(target, target + "-retained");
  await fs.writeFile(target, "replacement");
  await assert.rejects(
    output.write(Buffer.from("do not write")),
    /identity|changed|ownership/i,
  );
  assert.equal(await fs.readFile(target, "utf8"), "replacement");
  assert.equal((await fs.stat(target + "-retained")).size, 0);
});

for (const victim of ["parent", "stage", "nested"] as const)
  test(`controlled ${victim} identity swap refuses writes/removal of replacement`, async (t) => {
    const f = await fixture(t);
    const parent = f.own(await openStageParent(f.temp));
    const token = await parent.createDirectoryExclusive(name);
    await token.verify();
    const dest = f.own(await token.openDestination());
    await dest.mkdirAll("current/P", 0o700);
    const target =
      victim === "parent"
        ? f.temp
        : victim === "stage"
          ? f.stage
          : path.join(f.stage, "current/P");
    const retained = target + "-retained";
    await fs.rename(target, retained);
    await fs.mkdir(target);
    await fs.writeFile(path.join(target, "sentinel"), "replacement");
    await assert.rejects(
      dest.createExclusive("current/P/new", 0o600),
      /identity|changed|ownership/i,
    );
    if (victim !== "nested")
      await assert.rejects(
        token.removeOwnedTree(),
        /identity|changed|ownership/i,
      );
    assert.equal(
      await fs.readFile(path.join(target, "sentinel"), "utf8"),
      "replacement",
    );
  });

test("release rechecks a descended directory identity before rmdir", async (t) => {
  const f = await fixture(t);
  let swapped = false;
  const parent = f.own(
    await openStageParent(f.temp, {
      async readDir(location) {
        const entries = await nativeReadDir(location);
        if (path.basename(location) === "nested" && !swapped) {
          swapped = true;
          await fs.rename(location, path.join(f.home, "retained-nested"));
          await fs.mkdir(location);
          await fs.writeFile(path.join(location, "sentinel"), "replacement");
        }
        return entries;
      },
    }),
  );
  const token = await parent.createDirectoryExclusive(name);
  await token.verify();
  await fs.mkdir(path.join(f.stage, "nested"));
  await assert.rejects(token.removeOwnedTree(), /identity|changed|ownership/i);
  assert.equal(swapped, true);
  assert.equal(
    await fs.readFile(path.join(f.stage, "nested/sentinel"), "utf8"),
    "replacement",
  );
});

test("additional provider outputs are removed with the whole owned stage", async (t) => {
  const f = await fixture(t);
  const parent = f.own(await openStageParent(f.temp));
  const token = await parent.createDirectoryExclusive(name);
  await token.verify();
  await fs.mkdir(path.join(f.stage, "outputs/deep"), { recursive: true });
  await fs.writeFile(
    path.join(f.stage, "outputs/deep/result"),
    "provider output",
  );
  await token.removeOwnedTree();
  await parent.close();
  await assert.rejects(fs.lstat(f.stage), { code: "ENOENT" });
});

for (const kind of [
  "file",
  "directory",
  "dangling-file",
  "dangling-directory",
  "junction",
] as const)
  test(`release removes ${kind} link using its native no-follow kind`, async (t) => {
    if (kind === "junction" && process.platform !== "win32") {
      t.skip("Windows junction reparse fixture");
      return;
    }
    const f = await fixture(t);
    const outside = path.join(f.home, "outside");
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, "sentinel"), "outside");
    const directory = ["directory", "dangling-directory", "junction"].includes(
      kind,
    );
    const target = kind.startsWith("dangling")
      ? path.join(outside, "absent")
      : directory
        ? outside
        : path.join(outside, "sentinel");
    const preparedLink = path.join(f.home, "prepared-link");
    if (
      !(await symlink(
        t,
        target,
        preparedLink,
        kind === "junction" ? "junction" : directory ? "dir" : "file",
      ))
    )
      return;
    assert.equal((await fs.lstat(preparedLink)).isSymbolicLink(), true);
    const operations: string[] = [];
    const parent = f.own(
      await openStageParent(f.temp, {
        async readDir(location) {
          assert.notEqual(
            path.basename(location),
            "link",
            "never enumerate a reparse target",
          );
          assert.ok(
            !location.startsWith(outside),
            "outside target must not be walked",
          );
          return nativeReadDir(location);
        },
        async unlink(location) {
          if (path.basename(location) === "link") operations.push("unlink");
          await fs.unlink(nodeFsPath(location));
        },
        async rmdir(location) {
          if (path.basename(location) === "link") operations.push("rmdir");
          await fs.rmdir(nodeFsPath(location));
        },
      }),
    );
    const token = await parent.createDirectoryExclusive(name);
    await token.verify();
    await fs.rename(preparedLink, path.join(f.stage, "link"));
    await token.removeOwnedTree();
    assert.deepEqual(
      operations,
      [process.platform === "win32" && directory ? "rmdir" : "unlink"],
      "wrong unlink must not be retried on EPERM",
    );
    await assert.rejects(fs.lstat(f.stage), { code: "ENOENT" });
    assert.equal(
      await fs.readFile(path.join(outside, "sentinel"), "utf8"),
      "outside",
    );
    assert.deepEqual(await fs.readdir(outside), ["sentinel"]);
  });

test("stable temp-root alias follows its target but preserves checked ownership", async (t) => {
  const f = await fixture(t);
  const alias = path.join(f.home, "alias");
  if (
    !(await symlink(
      t,
      f.temp,
      alias,
      process.platform === "win32" ? "junction" : "dir",
    ))
  )
    return;
  const parent = f.own(await openStageParent(alias));
  const token = await parent.createDirectoryExclusive(name);
  await token.verify();
  assert.ok((await fs.lstat(f.stage)).isDirectory());
  await token.removeOwnedTree();
  await assert.rejects(fs.lstat(f.stage), { code: "ENOENT" });
});

test("missing temp root is not created", async (t) => {
  const f = await fixture(t);
  const absent = path.join(f.home, "missing");
  await assert.rejects(openStageParent(absent), /no such file|cannot find/i);
  await assert.rejects(fs.lstat(absent), { code: "ENOENT" });
});

test("missing stage is successful under an open parent; closed parent cannot reacquire ownership", async (t) => {
  const f = await fixture(t);
  const parent = f.own(await openStageParent(f.temp));
  const token = await parent.createDirectoryExclusive(name);
  await token.verify();
  await fs.rmdir(f.stage);
  await token.removeOwnedTree();
  await parent.close();
  await fs.mkdir(f.stage);
  await fs.writeFile(path.join(f.stage, "sentinel"), "replacement");
  await assert.rejects(token.removeOwnedTree(), {
    message: `RemoveAll ${name}: file already closed`,
  });
  await parent.close();
  assert.equal(
    await fs.readFile(path.join(f.stage, "sentinel"), "utf8"),
    "replacement",
  );
});

test(
  "populated temp parent exceeds Windows transport cap without identity enumeration",
  { timeout: 90_000 },
  async (t) => {
    const f = await fixture(t);
    const names = Array.from(
      { length: 1800 },
      (_, i) => `${String(i).padStart(4, "0")}-` + "x".repeat(185),
    );
    const transport = JSON.stringify(
      names.map((leaf) => ({
        nameUnits: [...leaf].map((c) => c.charCodeAt(0)),
        attributes: 32,
        tag: 0,
      })),
    );
    assert.ok(
      Buffer.byteLength(transport) > 1024 * 1024,
      "actual unrelated name inventory exceeds the helper response bound",
    );
    for (let i = 0; i < names.length; i += 60)
      await Promise.all(
        names
          .slice(i, i + 60)
          .map((leaf) => fs.writeFile(path.join(f.temp, leaf), leaf)),
      );
    t.diagnostic(
      `created ${names.length} unrelated files; native name-unit transport alone is ${Buffer.byteLength(transport)} bytes; verification uses known names`,
    );
    const enumerations: string[] = [];
    const parent = f.own(
      await openStageParent(f.temp, {
        async readDir(location) {
          enumerations.push(location);
          assert.notEqual(
            path.resolve(location),
            path.resolve(f.temp),
            "identity-only check must never enumerate the temp parent",
          );
          return nativeReadDir(location);
        },
      }),
    );
    const packet = path.join(f.home, "P");
    await fs.mkdir(packet);
    await fs.writeFile(path.join(packet, "prompt.md"), "packet input");
    const staged = await stagePacket(packet, {
      tempDir: async () => f.temp,
      name: () => name,
      openParent: async () => parent,
    });
    assert.equal(
      await fs.readFile(path.join(staged.dir, "prompt.md"), "utf8"),
      "packet input",
    );
    await fs.writeFile(path.join(f.stage, "output"), "provider output");
    await staged.release();
    for (const leaf of names)
      assert.equal(await fs.readFile(path.join(f.temp, leaf), "utf8"), leaf);
    assert.ok(
      enumerations.length > 0,
      "actual owned stage cleanup must walk its contents",
    );
    await assert.rejects(fs.lstat(f.stage), { code: "ENOENT" });
  },
);

for (const code of ["EBUSY", "EPERM"] as const)
  test(`Windows ${code} retries have fixed delays and preserve final cause`, async (t) => {
    if (process.platform !== "win32") {
      t.skip("Windows-only EBUSY/EPERM removal retry policy");
      return;
    }
    const f = await fixture(t);
    let attempts = 0;
    let now = 0;
    const sleeps: number[] = [];
    const failure = Object.assign(new Error(code), { code });
    const parent = f.own(
      await openStageParent(f.temp, {
        async rmdir(location) {
          if (path.basename(location) === name) {
            attempts++;
            throw failure;
          }
          await fs.rmdir(nodeFsPath(location));
        },
      }),
    );
    const token = await parent.createDirectoryExclusive(name);
    await token.verify();
    await assert.rejects(
      token.removeOwnedTree({
        now: () => now,
        async sleep(ms) {
          sleeps.push(ms);
          now += ms;
        },
      }),
      (error) =>
        components(error).some(
          (e) => e === failure || (e as Error).cause === failure,
        ),
    );
    assert.equal(attempts, 5);
    assert.deepEqual(sleeps, [10, 20, 40, 80]);
    assert.ok((await fs.lstat(f.stage)).isDirectory());
  });

test("Windows transient removal succeeds and revalidates identity before every retry", async (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows-only EBUSY/EPERM removal retry policy");
    return;
  }
  const f = await fixture(t);
  let attempts = 0;
  const events: string[] = [];
  const parent = f.own(
    await openStageParent(f.temp, {
      async lstat(location) {
        if (location === f.stage) events.push("identity");
        return nativeLstat(location);
      },
      async rmdir(location) {
        if (path.basename(location) === name) {
          events.push("remove");
          attempts++;
          if (attempts < 3)
            throw Object.assign(new Error("busy"), { code: "EBUSY" });
        }
        await fs.rmdir(nodeFsPath(location));
      },
    }),
  );
  const token = await parent.createDirectoryExclusive(name);
  await token.verify();
  events.length = 0;
  const sleeps: number[] = [];
  await token.removeOwnedTree({
    now: () => 0,
    async sleep(ms) {
      sleeps.push(ms);
    },
  });
  assert.deepEqual(sleeps, [10, 20]);
  assert.equal(attempts, 3);
  const indices = events.flatMap((event, i) => (event === "remove" ? [i] : []));
  for (let i = 0; i < indices.length; i++)
    assert.ok(
      events
        .slice(i ? indices[i - 1]! + 1 : 0, indices[i])
        .includes("identity"),
    );
  await assert.rejects(fs.lstat(f.stage), { code: "ENOENT" });
});

test("Windows retry deadline stops scheduling before another attempt", async (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows-only EBUSY/EPERM removal retry policy");
    return;
  }
  const f = await fixture(t);
  let attempts = 0;
  let now = 0;
  const sleeps: number[] = [];
  const parent = f.own(
    await openStageParent(f.temp, {
      async rmdir() {
        attempts++;
        throw Object.assign(new Error("busy"), { code: "EBUSY" });
      },
    }),
  );
  const token = await parent.createDirectoryExclusive(name);
  await token.verify();
  await assert.rejects(
    token.removeOwnedTree({
      now: () => now,
      async sleep(ms) {
        sleeps.push(ms);
        now = 251;
      },
    }),
    /busy/,
  );
  assert.equal(attempts, 1);
  assert.deepEqual(sleeps, [10]);
});

test("Windows stage swap during retry is preserved instead of retried", async (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows-only EBUSY/EPERM removal retry policy");
    return;
  }
  const f = await fixture(t);
  let attempts = 0;
  const parent = f.own(
    await openStageParent(f.temp, {
      async rmdir() {
        attempts++;
        throw Object.assign(new Error("busy"), { code: "EBUSY" });
      },
    }),
  );
  const token = await parent.createDirectoryExclusive(name);
  await token.verify();
  await assert.rejects(
    token.removeOwnedTree({
      now: () => 0,
      async sleep() {
        await fs.rename(f.stage, path.join(f.home, "retained"));
        await fs.mkdir(f.stage);
        await fs.writeFile(path.join(f.stage, "sentinel"), "replacement");
      },
    }),
    /identity|changed|ownership/i,
  );
  assert.equal(attempts, 1);
  assert.equal(
    await fs.readFile(path.join(f.stage, "sentinel"), "utf8"),
    "replacement",
  );
});

test("nontransient removal failure is never retried", async (t) => {
  const f = await fixture(t);
  let attempts = 0;
  const sleeps: number[] = [];
  const parent = f.own(
    await openStageParent(f.temp, {
      async rmdir() {
        attempts++;
        throw Object.assign(new Error("denied"), { code: "EACCES" });
      },
    }),
  );
  const token = await parent.createDirectoryExclusive(name);
  await token.verify();
  await assert.rejects(
    token.removeOwnedTree({
      async sleep(ms) {
        sleeps.push(ms);
      },
    }),
    /denied/,
  );
  assert.equal(attempts, 1);
  assert.deepEqual(sleeps, []);
});

test("stage orchestration closes parent after exhausted release removal", async (t) => {
  const f = await fixture(t);
  const packet = path.join(f.home, "P");
  await fs.mkdir(packet);
  const failure = new Error("removal failed");
  let closed = 0;
  const parent = f.own(await openStageParent(f.temp));
  const staged = await stagePacket(packet, {
    tempDir: async () => f.temp,
    name: () => name,
    async openParent() {
      return {
        async createDirectoryExclusive(leaf) {
          const token = await parent.createDirectoryExclusive(leaf);
          return {
            verify: () => token.verify(),
            openDestination: () => token.openDestination(),
            async removeOwnedTree() {
              throw failure;
            },
          };
        },
        async close() {
          closed++;
          await parent.close();
        },
      };
    },
  });
  await assert.rejects(staged.release(), (error) =>
    components(error).includes(failure),
  );
  assert.equal(closed, 1);
  assert.ok((await fs.lstat(f.stage)).isDirectory());
});
