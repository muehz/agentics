import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decodeByteString } from "../encoding/byte-string.ts";
import { redactFile } from "./redaction.ts";
import { backupSkipReason } from "../testing/windows-capability.ts";

const secrets = [{ name: "A", value: "long-value" }];

function nativeErrors(value: unknown): NodeJS.ErrnoException[] {
  if (!(value instanceof Error)) return [];
  const nested = value instanceof AggregateError ? value.errors : [value.cause];
  return [value as NodeJS.ErrnoException, ...nested.flatMap(nativeErrors)];
}

test(
  "Windows Go 1.27.3 missing file diagnostic and failure note bytes",
  { skip: process.platform !== "win32" },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "redaction-errors-"));
    try {
      const path = join(dir, "missing");
      let failure: unknown;
      try {
        await redactFile(path, secrets);
      } catch (error) {
        failure = error;
      }
      assert.ok(failure instanceof Error);
      assert.equal(
        failure.message,
        `redact ${path}: open ${path}: open ${path}: The system cannot find the file specified.`,
      );
      assert.deepEqual(
        await readFile(path),
        Buffer.from(
          `Redaction failed: open ${path}: open ${path}: The system cannot find the file specified.\n`,
        ),
      );
      assert.ok(nativeErrors(failure).some((error) => error.code === "ENOENT"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test(
  "Windows Go 1.27.3 missing parent joins open and overwrite errors",
  { skip: process.platform !== "win32" },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "redaction-errors-"));
    try {
      const path = join(dir, "absent", "stream");
      let failure: unknown;
      try {
        await redactFile(path, secrets);
      } catch (error) {
        failure = error;
      }
      assert.ok(failure instanceof Error);
      assert.equal(
        failure.message,
        `redact ${path}: open ${path}: open ${path}: The system cannot find the path specified.\nopen ${path}: The system cannot find the path specified.`,
      );
      assert.equal(
        nativeErrors(failure).filter((error) => error.code === "ENOENT").length,
        2,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test(
  "Linux Go 1.27.3 missing file diagnostic and failure note bytes",
  { skip: process.platform !== "linux" },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "redaction-errors-"));
    try {
      const path = join(dir, "missing");
      let failure: unknown;
      try {
        await redactFile(path, secrets);
      } catch (error) {
        failure = error;
      }
      assert.ok(failure instanceof Error);
      assert.equal(
        failure.message,
        `redact ${path}: open ${path}: open ${path}: no such file or directory`,
      );
      assert.deepEqual(
        await readFile(path),
        Buffer.from(
          `Redaction failed: open ${path}: open ${path}: no such file or directory\n`,
        ),
      );
      assert.ok(nativeErrors(failure).some((error) => error.code === "ENOENT"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test(
  "Linux Go 1.27.3 missing parent joins open and overwrite errors",
  { skip: process.platform !== "linux" },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "redaction-errors-"));
    try {
      const path = join(dir, "absent", "stream");
      let failure: unknown;
      try {
        await redactFile(path, secrets);
      } catch (error) {
        failure = error;
      }
      assert.ok(failure instanceof Error);
      assert.equal(
        failure.message,
        `redact ${path}: open ${path}: open ${path}: no such file or directory\nopen ${path}: no such file or directory`,
      );
      assert.equal(
        nativeErrors(failure).filter((error) => error.code === "ENOENT").length,
        2,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test(
  "Linux Go 1.27.3 directory read and failure overwrite errors",
  { skip: process.platform !== "linux" },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "redaction-errors-"));
    try {
      let failure: unknown;
      try {
        await redactFile(dir, secrets);
      } catch (error) {
        failure = error;
      }
      assert.ok(failure instanceof Error);
      assert.equal(
        failure.message,
        `redact ${dir}: read ${dir}: read ${dir}: is a directory\nopen ${dir}: is a directory`,
      );
      assert.equal(
        nativeErrors(failure).filter((error) => error.code === "EISDIR").length,
        2,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test(
  "negative: Windows Go 1.27.3 directory read and failure overwrite errors",
  { skip: process.platform !== "win32" },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "redaction-errors-"));
    try {
      let failure: unknown;
      try {
        await redactFile(dir, secrets);
      } catch (error) {
        failure = error;
      }
      assert.ok(failure instanceof Error);
      assert.equal(
        failure.message,
        `redact ${dir}: read ${dir}: read ${dir}: Incorrect function.\nopen ${dir}: is a directory`,
      );
      assert.equal(
        nativeErrors(failure).filter((error) => error.code === "EISDIR").length,
        2,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test(
  "negative: Windows Go 1.27.3 access denied preserves failure note",
  { skip: process.platform !== "win32" },
  async (t) => {
    const sid = execFileSync(
      join(process.env.SystemRoot ?? "C:\\Windows", "System32", "whoami.exe"),
      ["/user", "/fo", "csv", "/nh"],
      {
        encoding: "utf8",
        timeout: 10000,
      },
    ).match(/S-1-(?:\d+-)+\d+/)?.[0];
    assert.ok(sid);
    const dir = await mkdtemp(join(tmpdir(), "redaction-acl-"));
    const path = join(dir, "stream");
    const identity = `*${sid}`;
    let denied = false;
    try {
      await writeFile(path, "long-value");
      execFileSync("icacls.exe", [path, "/deny", `${identity}:(RD)`], {
        timeout: 10000,
      });
      denied = true;
      let failure: unknown;
      try {
        await redactFile(path, secrets);
      } catch (error) {
        failure = error;
      }
      execFileSync("icacls.exe", [path, "/remove:d", identity], {
        timeout: 10000,
      });
      denied = false;
      // An elevated token with a backup privilege reads through the deny, so
      // redactFile succeeds. The probe is this test's own redactFile outcome.
      const refused = nativeErrors(failure).some(
        (error) => error.code === "EACCES" || error.code === "EPERM",
      );
      await t.test(
        "access denied preserves the failure note",
        {
          skip: backupSkipReason(
            refused,
            "the ReadData deny for the engine's read",
          ),
        },
        async () => {
          assert.ok(failure instanceof Error);
          assert.equal(
            failure.message,
            `redact ${path}: open ${path}: open ${path}: Access is denied.`,
          );
          assert.deepEqual(
            await readFile(path),
            Buffer.from(
              `Redaction failed: open ${path}: open ${path}: Access is denied.\n`,
            ),
          );
          assert.ok(refused);
        },
      );
    } finally {
      if (denied)
        execFileSync("icacls.exe", [path, "/remove:d", identity], {
          timeout: 10000,
        });
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test(
  "negative: Linux Go 1.27.3 full device preserves write errno",
  { skip: process.platform !== "linux" },
  async () => {
    const path = "/dev/full";
    let failure: unknown;
    try {
      await redactFile(path, secrets);
    } catch (error) {
      failure = error;
    }
    assert.ok(failure instanceof Error);
    assert.equal(
      failure.message,
      `redact ${path}: read ${path}: input exceeds 16777216-byte limit\nwrite ${path}: no space left on device`,
    );
    assert.ok(nativeErrors(failure).some((error) => error.code === "ENOSPC"));
  },
);

test(
  "negative: Linux Go 1.27.3 read-only filesystem overwrite error",
  { skip: process.platform !== "linux" },
  async (t) => {
    const mounts = await readFile("/proc/self/mountinfo", "utf8");
    const path = "/sys/kernel/notes";
    const sysMount = mounts
      .split("\n")
      .map((line) => line.split(" "))
      .filter(
        (fields) =>
          fields[4] && (path === fields[4] || path.startsWith(`${fields[4]}/`)),
      )
      .sort((a, b) => b[4]!.length - a[4]!.length)[0];
    if (!sysMount || !sysMount[5]?.split(",").includes("ro")) {
      t.skip("sysfs notes are not mounted read-only");
      return;
    }
    let input: Buffer;
    try {
      input = await readFile(path);
    } catch {
      t.skip("sysfs notes are unavailable");
      return;
    }
    if (input.length < 8) {
      t.skip("sysfs notes are shorter than eight bytes");
      return;
    }
    let failure: unknown;
    try {
      await redactFile(path, [
        { name: "A", value: decodeByteString(input.subarray(0, 8)) },
      ]);
    } catch (error) {
      failure = error;
    }
    assert.ok(failure instanceof Error);
    assert.equal(
      failure.message,
      `redact ${path}: open ${path}: read-only file system`,
    );
    assert.ok(nativeErrors(failure).some((error) => error.code === "EROFS"));
  },
);

test("negative: unknown injected error still attempts one failure-note overwrite", async () => {
  const original = Object.assign(new Error("unknown diagnostic"), {
    code: "EUNKNOWN_FAKE",
  });
  const overwriteFailure = new Error("overwrite failure");
  const notes: Buffer[] = [];
  await assert.rejects(
    redactFile("stream", secrets, {
      open: async () => {
        throw original;
      },
      overwrite: async (_path, data) => {
        notes.push(Buffer.from(data));
        throw overwriteFailure;
      },
    }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(
        error.message,
        "redact stream: open stream: unknown diagnostic\noverwrite failure",
      );
      const causes = nativeErrors(error);
      assert.ok(causes.includes(original));
      assert.ok(causes.includes(overwriteFailure));
      return true;
    },
  );
  assert.equal(notes.length, 1);
  assert.equal(
    notes[0]!.toString(),
    "Redaction failed: open stream: unknown diagnostic\n",
  );
});
