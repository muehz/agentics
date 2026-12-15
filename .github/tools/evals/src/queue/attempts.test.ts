import assert from "node:assert/strict";
import {
  chmodSync,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { latestAttempt, openAttemptStreams, openQueueLog } from "./attempts.ts";

const posix = process.platform !== "win32";

function withTemp(body: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "queue-attempts-"));
  try {
    body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function trySymlink(
  target: string,
  link: string,
  type: "dir" | "file",
): boolean {
  try {
    symlinkSync(target, link, type);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EPERM") return false;
    throw error;
  }
}

function thrown(body: () => unknown): Error {
  try {
    body();
  } catch (error) {
    return error as Error;
  }
  assert.fail("expected the call to throw");
}

test("latestAttempt counts attempt names and stream files by the Go pattern and range", () => {
  withTemp((dir) => {
    for (const name of [
      "attempt-1",
      "attempt-2.stdout",
      "attempt-10.stderr",
      "attempt-0",
      "attempt-01",
      "attempt-011",
      "attempt-12.txt",
      "attempt-13.stdout.old",
      "xattempt-14",
      "attempt-99999999999999999999",
      "notes",
    ])
      writeFileSync(join(dir, name), "");
    assert.equal(latestAttempt(dir), 10n);
  });
});

test("negative: attempt names follow Go's pattern and range", () => {
  withTemp((dir) => {
    writeFileSync(join(dir, "attempt-0"), "");
    assert.equal(latestAttempt(dir), 0n, "attempt-0 is not an attempt");
    writeFileSync(join(dir, "attempt-011"), "");
    assert.equal(latestAttempt(dir), 0n, "leading zeros are not an attempt");
    writeFileSync(join(dir, "attempt-12.txt"), "");
    writeFileSync(join(dir, "attempt-13.stdout.old"), "");
    assert.equal(latestAttempt(dir), 0n, "other suffixes are not an attempt");
    writeFileSync(join(dir, "xattempt-14"), "");
    assert.equal(latestAttempt(dir), 0n, "the pattern is anchored");
    writeFileSync(join(dir, "attempt-99999999999999999999"), "");
    assert.equal(latestAttempt(dir), 0n, "a number beyond int64 is skipped");
    writeFileSync(join(dir, "attempt-3.stderr"), "");
    assert.equal(latestAttempt(dir), 3n);
  });
});

for (const suffix of ["", ".stdout", ".stderr"])
  test(`negative: latestAttempt keeps attempt-9007199254740993${suffix} exact above 2^53`, () => {
    withTemp((dir) => {
      // Both names round to 9007199254740992 as a double, so only an exact
      // parse tells the later attempt from the earlier one.
      mkdirSync(join(dir, "attempt-9007199254740992"));
      writeFileSync(join(dir, `attempt-9007199254740993${suffix}`), "");
      assert.equal(latestAttempt(dir), 9007199254740993n);
    });
  });

test("negative: latestAttempt accepts the largest int64 and skips the next number", () => {
  withTemp((dir) => {
    writeFileSync(join(dir, "attempt-9223372036854775807.stderr"), "");
    writeFileSync(join(dir, "attempt-9223372036854775808"), "");
    assert.equal(latestAttempt(dir), 9223372036854775807n);
  });
});

test("negative: latestAttempt returns 0 for a missing directory", () => {
  withTemp((dir) => {
    assert.equal(latestAttempt(join(dir, "absent")), 0n);
  });
});

test("latestAttempt on a regular file follows the platform's Go behavior", () => {
  withTemp((dir) => {
    const file = join(dir, "entry");
    writeFileSync(file, "x");
    if (posix) {
      assert.equal(
        thrown(() => latestAttempt(file)).message,
        `open ${file}: not a directory`,
      );
    } else {
      assert.equal(latestAttempt(file), 0n);
    }
  });
});

// oracle: TestQueueCreatesPrivateFiles (entry directory 0700, attempt streams 0600)
test("openAttemptStreams creates the entry directory and both streams", () => {
  withTemp((root) => {
    const streams = openAttemptStreams(root, "a", "attempt-1");
    streams.stdout.write("out");
    streams.stderr.write(new TextEncoder().encode("err"));
    streams.stdout.close();
    streams.stderr.close();
    assert.equal(
      readFileSync(join(root, "a", "attempt-1.stdout"), "utf8"),
      "out",
    );
    assert.equal(
      readFileSync(join(root, "a", "attempt-1.stderr"), "utf8"),
      "err",
    );
    assert.equal(latestAttempt(join(root, "a")), 1n);
    if (posix) {
      assert.equal(statSync(join(root, "a")).mode & 0o777, 0o700);
      assert.equal(
        statSync(join(root, "a", "attempt-1.stdout")).mode & 0o777,
        0o600,
      );
      assert.equal(
        statSync(join(root, "a", "attempt-1.stderr")).mode & 0o777,
        0o600,
      );
    }
  });
});

test("negative: attempt streams are exclusive", () => {
  withTemp((root) => {
    const first = openAttemptStreams(root, "a", "attempt-1");
    first.stdout.write("first");
    first.stdout.close();
    first.stderr.close();
    assert.equal(
      thrown(() => openAttemptStreams(root, "a", "attempt-1")).message,
      `openat ${join("a", "attempt-1.stdout")}: file exists`,
    );
    assert.equal(
      readFileSync(join(root, "a", "attempt-1.stdout"), "utf8"),
      "first",
    );
  });
});

test("negative: the first stream closes when the second fails", () => {
  withTemp((root) => {
    mkdirSync(join(root, "a"));
    writeFileSync(join(root, "a", "attempt-1.stderr"), "kept");
    const closed: number[] = [];
    assert.equal(
      thrown(() =>
        openAttemptStreams(root, "a", "attempt-1", (fd) => {
          closed.push(fd);
          closeSync(fd);
        }),
      ).message,
      `openat ${join("a", "attempt-1.stderr")}: file exists`,
    );
    assert.equal(closed.length, 1);
    assert.equal(readFileSync(join(root, "a", "attempt-1.stdout"), "utf8"), "");
    assert.equal(
      readFileSync(join(root, "a", "attempt-1.stderr"), "utf8"),
      "kept",
    );
  });
});

test("a failed close joins with the stream create error", () => {
  withTemp((root) => {
    mkdirSync(join(root, "a"));
    writeFileSync(join(root, "a", "attempt-1.stderr"), "");
    assert.equal(
      thrown(() =>
        openAttemptStreams(root, "a", "attempt-1", (fd) => {
          closeSync(fd);
          throw new Error("close refused");
        }),
      ).message,
      [
        `openat ${join("a", "attempt-1.stderr")}: file exists`,
        `close ${join(root, "a", "attempt-1.stdout")}: close refused`,
      ].join("\n"),
    );
  });
});

test("negative: an entry directory symlink is refused", (t) => {
  withTemp((root) => {
    const target = join(root, "outside");
    mkdirSync(target);
    if (!trySymlink(target, join(root, "a"), "dir"))
      return t.skip("symlinks unavailable");
    assert.equal(
      thrown(() => openAttemptStreams(root, "a", "attempt-1")).message,
      "entry directory a is a symlink; queue will not follow it",
    );
    assert.equal(existsSync(join(target, "attempt-1.stdout")), false);
  });
});

test("negative: an entry path that is a file is refused", () => {
  withTemp((root) => {
    writeFileSync(join(root, "a"), "x");
    assert.equal(
      thrown(() => openAttemptStreams(root, "a", "attempt-1")).message,
      "entry directory a is not a directory",
    );
  });
});

test("negative: a queue.jsonl symlink is refused", (t) => {
  withTemp((root) => {
    const target = join(root, "target.jsonl");
    writeFileSync(target, "keep\n");
    if (!trySymlink(target, join(root, "queue.jsonl"), "file"))
      return t.skip("symlinks unavailable");
    assert.equal(
      thrown(() => openQueueLog(root)).message,
      "queue.jsonl is a symlink; queue will not follow it",
    );
    assert.equal(readFileSync(target, "utf8"), "keep\n");
  });
});

test("negative: queue.jsonl is opened for append", () => {
  withTemp((root) => {
    writeFileSync(join(root, "queue.jsonl"), "old\n");
    const log = openQueueLog(root);
    log.write("new\n");
    log.close();
    assert.equal(readFileSync(join(root, "queue.jsonl"), "utf8"), "old\nnew\n");
  });
});

// oracle: TestQueueLogRepairsResumedPermissions
// oracle: TestQueueCreatesPrivateFiles (queue.jsonl 0600)
test("negative: queue.jsonl permissions are repaired on resume", (t) => {
  if (!posix) return t.skip("file modes are POSIX only");
  withTemp((root) => {
    const file = join(root, "queue.jsonl");
    writeFileSync(file, "");
    chmodSync(file, 0o644);
    const log = openQueueLog(root);
    assert.equal(fstatSync(log.fd).mode & 0o777, 0o600);
    log.close();
  });
});

// oracle: TestQueueLogChmodFailureClosesAndRefuses
test("negative: a chmod failure closes the log and refuses", () => {
  withTemp((root) => {
    let captured = -1;
    assert.equal(
      thrown(() =>
        openQueueLog(root, (fd, mode) => {
          captured = fd;
          assert.equal(mode, 0o600);
          throw new Error("private queue permissions refused");
        }),
      ).message,
      `chmod ${join(root, "queue.jsonl")}: private queue permissions refused`,
    );
    assert.throws(() => fstatSync(captured), { code: "EBADF" });
  });
});

// fromNodeError has no mapping for these codes, so the message keeps Node's errno text where Go prints
// "operation not permitted", "bad file descriptor" or "no space left on device".
function errno(code: string, text: string, syscall: string): Error {
  return Object.assign(new Error(`${code}: ${text}, ${syscall}`), { code });
}

test("negative: a chmod errno failure is labeled with the log path", () => {
  withTemp((root) => {
    assert.equal(
      thrown(() =>
        openQueueLog(root, () => {
          throw errno("EPERM", "operation not permitted", "fchmod");
        }),
      ).message,
      `chmod ${join(root, "queue.jsonl")}: EPERM: operation not permitted, fchmod`,
    );
  });
});

test("negative: a queue log write failure is labeled with the log path", () => {
  withTemp((root) => {
    const log = openQueueLog(root);
    closeSync(log.fd);
    assert.equal(
      thrown(() => log.write("x\n")).message,
      `write ${join(root, "queue.jsonl")}: EBADF: bad file descriptor, write`,
    );
  });
});

test("negative: a queue log close failure is labeled with the log path", () => {
  withTemp((root) => {
    const log = openQueueLog(root);
    closeSync(log.fd);
    assert.equal(
      thrown(() => log.close()).message,
      `close ${join(root, "queue.jsonl")}: EBADF: bad file descriptor, close`,
    );
  });
});

test("negative: attempt stream failures are labeled with the stream path", () => {
  withTemp((root) => {
    const streams = openAttemptStreams(root, "a", "attempt-1", () => {
      throw errno("EIO", "i/o error", "close");
    });
    const path = join(root, "a", "attempt-1.stdout");
    closeSync(streams.stdout.fd);
    assert.equal(
      thrown(() => streams.stdout.write("x")).message,
      `write ${path}: EBADF: bad file descriptor, write`,
    );
    assert.equal(
      thrown(() => streams.stdout.close()).message,
      `close ${path}: EIO: i/o error, close`,
    );
    assert.equal(
      thrown(() => streams.stdout.write("x")).message,
      `write ${path}: file already closed`,
    );
    closeSync(streams.stderr.fd);
  });
});

test("the queue log writes synchronously and close is idempotent", () => {
  withTemp((root) => {
    const log = openQueueLog(root);
    writeSync(log.fd, "a\n");
    log.write("b\n");
    log.close();
    log.close();
    assert.equal(readFileSync(join(root, "queue.jsonl"), "utf8"), "a\nb\n");
    assert.equal(
      thrown(() => log.write("c\n")).message,
      `write ${join(root, "queue.jsonl")}: file already closed`,
    );
  });
});
