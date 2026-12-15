import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import test from "node:test";
import {
  openGraderOutputs,
  openOutputs,
  packetDir,
  standaloneTimeout,
  writeFailure,
  type OutputSelection,
} from "./outputs.ts";

const existsText =
  process.platform === "win32" ? "The file exists." : "file exists";

function tempDir(t: test.TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "agentics-run-outputs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function selections(): OutputSelection[] {
  return [
    { name: "claude", model: "opus" },
    { name: "codex", model: "" },
  ];
}

function closeAll(items: OutputSelection[]): void {
  for (const item of items) {
    for (const handle of [
      item.stdout,
      item.stderr,
      item.readerLog,
      item.mcpConfig,
    ]) {
      if (!handle) continue;
      try {
        closeSync(handle.fd);
      } catch {
        // Already closed by the code under test.
      }
    }
  }
}

function assertClosed(fd: number | undefined): void {
  assert.notEqual(fd, undefined);
  assert.throws(() => fstatSync(fd!), { code: "EBADF" });
}

test("openGraderOutputs reserves private streams separately from the subject", (t) => {
  const dir = tempDir(t);
  const subject = selections()[0]!;
  openOutputs(dir, [subject]);
  t.after(() => closeAll([subject]));
  const { stdout, stderr, readerLog, mcpConfig } = openGraderOutputs(
    dir,
    subject.name,
  );
  t.after(() => closeSync(stdout.fd));
  t.after(() => closeSync(stderr.fd));

  assert.equal(stdout.path, join(dir, "claude.grader.stdout.txt"));
  assert.equal(stderr.path, join(dir, "claude.grader.stderr.txt"));
  assert.equal(readerLog, undefined);
  assert.equal(mcpConfig, undefined);
  for (const handle of [stdout, stderr]) {
    const stat = fstatSync(handle.fd);
    assert.equal(stat.isFile(), true);
    assert.equal(stat.size, 0);
    if (process.platform !== "win32")
      assert.equal(stat.mode & 0o777, 0o600 & ~process.umask());
  }
  assert.equal(fstatSync(subject.stdout!.fd).isFile(), true);
  assert.equal(fstatSync(subject.stderr!.fd).isFile(), true);
});

test("openGraderOutputs with withReader reserves separate grader reader files across attempts", (t) => {
  const dir = tempDir(t);
  const subject = selections()[1]!;
  openOutputs(dir, [subject]);
  t.after(() => closeAll([subject]));

  for (const [attempt, retry] of [
    [1, ""],
    [2, ".retry"],
    [3, ".retry-3"],
  ] as const) {
    const opened = openGraderOutputs(dir, subject.name, attempt, true);
    t.after(() => {
      for (const h of [
        opened.stdout,
        opened.stderr,
        opened.readerLog,
        opened.mcpConfig,
      ])
        if (h) closeSync(h.fd);
    });
    assert.equal(
      opened.stdout.path,
      join(dir, `codex.grader${retry}.stdout.txt`),
    );
    assert.equal(
      opened.stderr.path,
      join(dir, `codex.grader${retry}.stderr.txt`),
    );
    assert.equal(
      opened.readerLog?.path,
      join(dir, `codex.grader${retry}.reader.jsonl`),
    );
    assert.equal(
      opened.mcpConfig?.path,
      join(dir, `codex.grader${retry}.mcp.json`),
    );
    assert.notEqual(opened.readerLog?.path, subject.readerLog?.path);
    assert.notEqual(opened.mcpConfig?.path, subject.mcpConfig?.path);
    for (const handle of [opened.readerLog!, opened.mcpConfig!]) {
      assert.equal(fstatSync(handle.fd).isFile(), true);
      assert.equal(fstatSync(handle.fd).size, 0);
    }
  }
});

test("negative: openGraderOutputs rolls back all created files when a grader reader file collides", (t) => {
  for (const suffix of [".reader.jsonl", ".mcp.json"] as const) {
    const dir = tempDir(t);
    const collided = join(dir, `codex.grader${suffix}`);
    writeFileSync(collided, "prior grader reader");
    writeFileSync(join(dir, "codex.reader.jsonl"), "subject reader");

    assert.throws(() => openGraderOutputs(dir, "codex", 1, true), {
      message: `open ${collided}: ${existsText}`,
    });
    assert.equal(existsSync(join(dir, "codex.grader.stdout.txt")), false);
    assert.equal(existsSync(join(dir, "codex.grader.stderr.txt")), false);
    if (suffix === ".mcp.json")
      assert.equal(existsSync(join(dir, "codex.grader.reader.jsonl")), false);
    assert.equal(readFileSync(collided, "utf8"), "prior grader reader");
    assert.equal(
      readFileSync(join(dir, "codex.reader.jsonl"), "utf8"),
      "subject reader",
    );
  }
});

for (const [existing, other] of [
  ["stdout", "stderr"],
  ["stderr", "stdout"],
] as const) {
  test(`openGraderOutputs preserves an existing grader ${existing} file`, (t) => {
    const dir = tempDir(t);
    const collided = join(dir, `claude.grader.${existing}.txt`);
    const subject = join(dir, "claude.stdout");
    writeFileSync(collided, "prior grade");
    writeFileSync(subject, "subject evidence");

    assert.throws(() => openGraderOutputs(dir, "claude"), {
      message: `open ${collided}: ${existsText}`,
    });
    assert.equal(existsSync(join(dir, `claude.grader.${other}.txt`)), false);
    assert.equal(readFileSync(collided, "utf8"), "prior grade");
    assert.equal(readFileSync(subject, "utf8"), "subject evidence");
  });
}

test("openOutputs reserves both streams per selection in order", (t) => {
  const dir = tempDir(t);
  const items = selections();
  t.after(() => closeAll(items));
  openOutputs(dir, items);
  for (const item of items) {
    assert.equal(item.stdout?.path, join(dir, `${item.name}.stdout`));
    assert.equal(item.stderr?.path, join(dir, `${item.name}.stderr`));
    assert.equal(item.scorecard, join(dir, `${item.name}.scorecard.json`));
    for (const handle of [item.stdout!, item.stderr!]) {
      assert.equal(fstatSync(handle.fd).isFile(), true);
      if (process.platform !== "win32")
        assert.equal(
          statSync(handle.path).mode & 0o777,
          0o600 & ~process.umask(),
        );
    }
  }
  assert.ok(items[0]!.stdout!.fd < items[0]!.stderr!.fd);
  assert.ok(items[0]!.stderr!.fd < items[1]!.stdout!.fd);
});

test("openOutputs reserves the reader log and MCP config beside the streams", (t) => {
  const dir = tempDir(t);
  const items = selections();
  t.after(() => closeAll(items));
  openOutputs(dir, items);
  for (const item of items) {
    assert.equal(item.readerLog?.path, join(dir, `${item.name}.reader.jsonl`));
    assert.equal(item.mcpConfig?.path, join(dir, `${item.name}.mcp.json`));
    for (const handle of [item.readerLog!, item.mcpConfig!]) {
      assert.equal(fstatSync(handle.fd).isFile(), true);
      assert.equal(fstatSync(handle.fd).size, 0);
      if (process.platform !== "win32")
        assert.equal(
          statSync(handle.path).mode & 0o777,
          0o600 & ~process.umask(),
        );
    }
  }
  assert.ok(items[0]!.stderr!.fd < items[0]!.readerLog!.fd);
  assert.ok(items[0]!.readerLog!.fd < items[0]!.mcpConfig!.fd);
  assert.ok(items[0]!.mcpConfig!.fd < items[1]!.stdout!.fd);
});

test("negative: an existing reader log refuses and closes every handle", (t) => {
  const dir = tempDir(t);
  const collided = join(dir, "codex.reader.jsonl");
  writeFileSync(collided, "prior log");
  const items = selections();
  t.after(() => closeAll(items));
  assert.throws(() => openOutputs(dir, items), {
    message: `open ${collided}: ${existsText}`,
  });
  for (const handle of [
    items[0]!.stdout,
    items[0]!.stderr,
    items[0]!.readerLog,
    items[0]!.mcpConfig,
    items[1]!.stdout,
    items[1]!.stderr,
  ])
    assertClosed(handle?.fd);
  assert.equal(items[1]!.readerLog, undefined);
  for (const name of ["claude", "codex"])
    for (const suffix of ["stdout", "stderr", "mcp.json"])
      assert.equal(existsSync(join(dir, `${name}.${suffix}`)), false);
  assert.equal(existsSync(join(dir, "claude.reader.jsonl")), false);
  assert.equal(readFileSync(collided, "utf8"), "prior log");
});

test("negative: openOutputs refuses an existing scorecard and leaves no stream", (t) => {
  const dir = tempDir(t);
  const card = join(dir, "claude.scorecard.json");
  writeFileSync(card, "{}");
  const items = selections();
  t.after(() => closeAll(items));
  assert.throws(() => openOutputs(dir, items), {
    message: `open ${card}: file exists`,
  });
  assertClosed(items[0]!.stdout?.fd);
  assertClosed(items[0]!.stderr?.fd);
  for (const suffix of ["stdout", "stderr"])
    for (const name of ["claude", "codex"])
      assert.equal(existsSync(join(dir, `${name}.${suffix}`)), false);
  assert.equal(items[0]!.scorecard, undefined);
  assert.equal(readFileSync(card, "utf8"), "{}");
});

test("negative: openOutputs refuses existing failure evidence and removes only its own files", (t) => {
  const dir = tempDir(t);
  const failure = join(dir, "codex.failure.json");
  const unrelated = join(dir, "notes.txt");
  writeFileSync(failure, "old");
  writeFileSync(unrelated, "keep");
  const items = selections();
  t.after(() => closeAll(items));
  assert.throws(() => openOutputs(dir, items), {
    message: `open ${failure}: file exists`,
  });
  for (const item of items) {
    assertClosed(item.stdout?.fd);
    assertClosed(item.stderr?.fd);
  }
  for (const name of ["claude", "codex"])
    for (const suffix of ["stdout", "stderr"])
      assert.equal(existsSync(join(dir, `${name}.${suffix}`)), false);
  assert.equal(items[0]!.scorecard, join(dir, "claude.scorecard.json"));
  assert.equal(readFileSync(failure, "utf8"), "old");
  assert.equal(readFileSync(unrelated, "utf8"), "keep");
});

test("negative: openOutputs reports the first refusal in stream, scorecard, failure order", (t) => {
  const dir = tempDir(t);
  const stderr = join(dir, "claude.stderr");
  const card = join(dir, "claude.scorecard.json");
  writeFileSync(card, "{}");
  writeFileSync(join(dir, "claude.failure.json"), "old");
  const first = selections();
  t.after(() => closeAll(first));
  assert.throws(() => openOutputs(dir, first), {
    message: `open ${card}: file exists`,
  });
  writeFileSync(stderr, "prior bytes");
  const second = selections();
  t.after(() => closeAll(second));
  assert.throws(() => openOutputs(dir, second), {
    message: `open ${stderr}: ${existsText}`,
  });
});

test("negative: openOutputs keeps a colliding stream file it did not create", (t) => {
  const dir = tempDir(t);
  const collided = join(dir, "codex.stdout");
  writeFileSync(collided, "prior bytes");
  const items = selections();
  t.after(() => closeAll(items));
  assert.throws(() => openOutputs(dir, items), {
    message: `open ${collided}: ${existsText}`,
  });
  assertClosed(items[0]!.stdout?.fd);
  assertClosed(items[0]!.stderr?.fd);
  assert.equal(items[1]!.stdout, undefined);
  assert.equal(existsSync(join(dir, "claude.stdout")), false);
  assert.equal(existsSync(join(dir, "claude.stderr")), false);
  assert.equal(readFileSync(collided, "utf8"), "prior bytes");
});

test("openOutputs treats a directory named like the scorecard as existing", (t) => {
  const dir = tempDir(t);
  const card = join(dir, "claude.scorecard.json");
  // A directory stats successfully, which is all Go checks.
  mkdirSync(card);
  const items: OutputSelection[] = [{ name: "claude", model: "opus" }];
  t.after(() => closeAll(items));
  assert.throws(() => openOutputs(dir, items), {
    message: `open ${card}: file exists`,
  });
});

test("writeFailure writes indented evidence once", (t) => {
  const dir = tempDir(t);
  const items = selections();
  t.after(() => closeAll(items));
  openOutputs(dir, items);
  writeFailure(items[0]!, 1500.9, new Error("launch <claude> & failed"));
  const path = join(dir, "claude.failure.json");
  assert.equal(
    readFileSync(path, "utf8"),
    '{\n  "provider": "claude",\n  "requested_model": "opus",\n  "duration_ms": 1500,\n' +
      '  "diagnostic": "launch \\u003cclaude\\u003e \\u0026 failed"\n}\n',
  );
  if (process.platform !== "win32")
    assert.equal(statSync(path).mode & 0o777, 0o600 & ~process.umask());
  writeFailure(items[1]!, 0, new Error("x"));
  assert.match(
    readFileSync(join(dir, "codex.failure.json"), "utf8"),
    /"requested_model": "",/,
  );
});

test("negative: writeFailure refuses to replace existing evidence", (t) => {
  const dir = tempDir(t);
  const items = selections();
  t.after(() => closeAll(items));
  openOutputs(dir, items);
  const path = join(dir, "claude.failure.json");
  writeFailure(items[0]!, 1500, new Error("first"));
  assert.throws(() => writeFailure(items[0]!, 2000, new Error("second")), {
    message: `publish launch failure ${path}: open ${path}: ${existsText}`,
  });
  assert.match(readFileSync(path, "utf8"), /"diagnostic": "first"/);
});

// oracle: TestStandaloneTimeoutPreservesExplicitSelection
test("standaloneTimeout defaults to 15 minutes when the flag is absent", () => {
  assert.equal(
    standaloneTimeout({ value: "", wasSet: false }),
    900_000_000_000n,
  );
  assert.equal(
    standaloneTimeout({ value: "garbage", wasSet: false }),
    900_000_000_000n,
  );
  assert.equal(standaloneTimeout({ value: "1ns", wasSet: true }), 1n);
  assert.equal(
    standaloneTimeout({ value: "2m", wasSet: true }),
    120_000_000_000n,
  );
});

// oracle: TestStandaloneTimeoutPreservesExplicitSelection (explicit non-positive refused)
test("negative: standaloneTimeout rejects non-positive and unparsable budgets", () => {
  for (const value of ["0s", "-1s", "abc"])
    assert.throws(() => standaloneTimeout({ value, wasSet: true }), {
      message: "--timeout must be a positive duration",
    });
});

test("packetDir resolves a relative packet against the working directory", () => {
  assert.equal(packetDir(join("a", "..", "b")), resolve(process.cwd(), "b"));
  const absolute = resolve(tmpdir(), "packet");
  assert.equal(isAbsolute(absolute), true);
  assert.equal(packetDir(absolute), absolute);
});
