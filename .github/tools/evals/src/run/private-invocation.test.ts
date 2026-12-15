import assert from "node:assert/strict";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { FilesystemError } from "../platform/fs-error.ts";
import {
  preparePrivateInvocation,
  removePromptFile,
  type PrivateInvocation,
  type PrivateInvocationLayout,
} from "./private-invocation.ts";

// Verification limit: the owner has no file-system seam, so a prompt write
// failure, a prompt-handle close failure and the stdout or stderr close
// failures cannot be provoked here. The multi-error join order (preparation
// error, stdout close, stderr close) is therefore untested; the join is the
// attempt's `joinErrors` moved verbatim. Descriptor closure ("closes stdout",
// "closes both streams") is observed only where `/proc/self/fd` exists (Linux,
// so only in the Ubuntu CI); on Windows and macOS those tests assert the error
// and the files only.

const windows = process.platform === "win32";
const existsDetail = windows ? "The file exists." : "file exists";
const mkdirExistsDetail = windows
  ? "Cannot create a file when that file already exists."
  : "file exists";

function scratch(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "private-invocation-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function layoutIn(
  dir: string,
  prompt: string | Uint8Array = "prompt",
): PrivateInvocationLayout {
  return {
    dir,
    stdoutName: "stdout.txt",
    stderrName: "stderr.txt",
    promptName: "prompt.json",
    prompt,
  };
}

function closeStreams(invocation: PrivateInvocation): void {
  closeSync(invocation.stdout.fd);
  closeSync(invocation.stderr.fd);
}

// Linux only: the descriptors this process holds, as the paths they point at.
function openTargets(): string[] | undefined {
  if (!existsSync("/proc/self/fd")) return undefined;
  const targets: string[] = [];
  for (const entry of readdirSync("/proc/self/fd")) {
    try {
      targets.push(readlinkSync(join("/proc/self/fd", entry)));
    } catch {
      // The descriptor used to read the directory itself is already closed.
    }
  }
  return targets;
}

function assertNoneOpen(paths: string[]): void {
  const targets = openTargets();
  if (targets === undefined) return;
  for (const path of paths) {
    assert.ok(!targets.includes(path), `${path} is still open`);
  }
}

function failure(layout: PrivateInvocationLayout): unknown {
  try {
    closeStreams(preparePrivateInvocation(layout));
  } catch (error) {
    return error;
  }
  assert.fail("preparePrivateInvocation did not throw");
}

test("prepares work, both streams and the prompt in a private directory", (t) => {
  const dir = scratch(t);
  const invocation = preparePrivateInvocation(layoutIn(dir, "hello"));
  try {
    assert.equal(invocation.work, join(dir, "work"));
    assert.equal(invocation.promptFile, join(dir, "prompt.json"));
    assert.equal(invocation.stdout.path, join(dir, "stdout.txt"));
    assert.equal(invocation.stderr.path, join(dir, "stderr.txt"));
    assert.deepEqual(readdirSync(invocation.work), []);
    assert.equal(statSync(invocation.work).isDirectory(), true);
    assert.equal(readFileSync(invocation.promptFile, "utf8"), "hello");
    assert.equal(readFileSync(invocation.stdout.path, "utf8"), "");
    assert.equal(readFileSync(invocation.stderr.path, "utf8"), "");
    assert.deepEqual(readdirSync(dir).sort(), [
      "prompt.json",
      "stderr.txt",
      "stdout.txt",
      "work",
    ]);
  } finally {
    closeStreams(invocation);
  }
});

test("the returned streams are open handles on their files", (t) => {
  const dir = scratch(t);
  const invocation = preparePrivateInvocation(layoutIn(dir));
  try {
    writeFileSync(invocation.stdout.fd, "out");
    writeFileSync(invocation.stderr.fd, "err");
  } finally {
    closeStreams(invocation);
  }
  assert.equal(readFileSync(join(dir, "stdout.txt"), "utf8"), "out");
  assert.equal(readFileSync(join(dir, "stderr.txt"), "utf8"), "err");
});

test("a string prompt and a byte prompt are written exactly", (t) => {
  const text = 'line one\r\né ☃ {"a":1}';
  const bytes = Uint8Array.from([0, 255, 10, 13, 0xc3, 0x28, 0x80]);
  const cases: [string, string | Uint8Array, Buffer][] = [
    ["string", text, Buffer.from(text, "utf8")],
    ["bytes", bytes, Buffer.from(bytes)],
    ["empty", "", Buffer.alloc(0)],
  ];
  for (const [name, prompt, expected] of cases) {
    const dir = join(scratch(t), name);
    mkdirSync(dir);
    closeStreams(preparePrivateInvocation(layoutIn(dir, prompt)));
    assert.deepEqual(
      readFileSync(join(dir, "prompt.json")),
      expected,
      `${name} prompt`,
    );
  }
});

test(
  "the work directory and the files are private",
  { skip: windows && "POSIX permission bits" },
  (t) => {
    const dir = scratch(t);
    const invocation = preparePrivateInvocation(layoutIn(dir));
    closeStreams(invocation);
    const mode = (path: string) => statSync(path).mode & 0o777;
    assert.equal(mode(invocation.work), 0o700);
    assert.equal(mode(invocation.stdout.path), 0o600);
    assert.equal(mode(invocation.stderr.path), 0o600);
    assert.equal(mode(invocation.promptFile), 0o600);
  },
);

test("negative: an existing work directory fails before any stream opens", (t) => {
  const dir = scratch(t);
  const work = join(dir, "work");
  mkdirSync(work);
  const error = failure(layoutIn(dir));
  assert.ok(error instanceof FilesystemError);
  assert.equal(error.message, `mkdir ${work}: ${mkdirExistsDetail}`);
  assert.equal(error.path, work);
  assert.deepEqual(readdirSync(dir), ["work"]);
  assert.deepEqual(readdirSync(work), []);
});

test("negative: an existing stdout file fails and leaves no open stream", (t) => {
  const dir = scratch(t);
  const stdout = join(dir, "stdout.txt");
  writeFileSync(stdout, "kept");
  const error = failure(layoutIn(dir));
  assert.ok(error instanceof FilesystemError);
  assert.equal(error.message, `open ${stdout}: ${existsDetail}`);
  assert.equal(error.path, stdout);
  assert.equal(readFileSync(stdout, "utf8"), "kept");
  assert.deepEqual(readdirSync(dir).sort(), ["stdout.txt", "work"]);
  assertNoneOpen([stdout]);
});

test("negative: an existing stderr file fails and closes stdout", (t) => {
  const dir = scratch(t);
  const stdout = join(dir, "stdout.txt");
  const stderr = join(dir, "stderr.txt");
  writeFileSync(stderr, "kept");
  const error = failure(layoutIn(dir));
  assert.ok(error instanceof FilesystemError);
  assert.equal(error.message, `open ${stderr}: ${existsDetail}`);
  assert.equal(error.path, stderr);
  assert.equal(readFileSync(stderr, "utf8"), "kept");
  assert.deepEqual(readdirSync(dir).sort(), [
    "stderr.txt",
    "stdout.txt",
    "work",
  ]);
  assertNoneOpen([stdout, stderr]);
});

test("negative: an existing prompt file fails, closes both streams and leaves the prompt file in place", (t) => {
  const dir = scratch(t);
  const stdout = join(dir, "stdout.txt");
  const stderr = join(dir, "stderr.txt");
  const prompt = join(dir, "prompt.json");
  writeFileSync(prompt, "kept");
  const error = failure(layoutIn(dir, "replacement"));
  assert.ok(error instanceof FilesystemError);
  assert.equal(error.message, `open ${prompt}: ${existsDetail}`);
  assert.equal(error.path, prompt);
  assert.equal(readFileSync(prompt, "utf8"), "kept");
  assert.deepEqual(readdirSync(dir).sort(), [
    "prompt.json",
    "stderr.txt",
    "stdout.txt",
    "work",
  ]);
  assertNoneOpen([stdout, stderr, prompt]);
});

test("removePromptFile removes the prompt and ignores an absent one", (t) => {
  const dir = scratch(t);
  const prompt = join(dir, "prompt.json");
  writeFileSync(prompt, "x");
  const errors: Error[] = [];
  removePromptFile(prompt, errors);
  assert.equal(existsSync(prompt), false);
  removePromptFile(prompt, errors);
  assert.deepEqual(errors, []);
});

test("negative: removePromptFile reports a failed removal on the list", (t) => {
  const dir = scratch(t);
  // A non-empty directory is not a file, so a non-recursive removal refuses it
  // on every platform.
  const path = join(dir, "prompt.json");
  mkdirSync(path);
  writeFileSync(join(path, "inner"), "x");
  const errors: Error[] = [];
  removePromptFile(path, errors);
  assert.equal(errors.length, 1);
  const error = errors[0];
  assert.ok(error instanceof FilesystemError);
  assert.equal(error.op, "remove");
  assert.equal(error.path, path);
  assert.ok(error.message.startsWith(`remove ${path}: `), error.message);
  assert.equal(existsSync(join(path, "inner")), true);
});
