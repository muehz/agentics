import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs, { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { readQualityFile, readSuiteFiles } from "./input.ts";

async function directory(t: TestContext) {
  const cwd = await mkdtemp(path.join(tmpdir(), "quality-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  return cwd;
}

const limit = 16 * 1024 * 1024;

test("reads exactly 16 MiB and hashes the original bytes including whitespace", async (t) => {
  const cwd = await directory(t);
  const bytes = Buffer.from("true\r\n".padEnd(limit));
  await writeFile(path.join(cwd, "record.json"), bytes);
  assert.deepEqual(await readQualityFile(cwd, "record.json", "evidence"), {
    value: true,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
});

test("rejects an extra byte even when it is legal trailing whitespace", async (t) => {
  const cwd = await directory(t);
  const file = path.join(cwd, "private.json");
  await writeFile(file, "true".padEnd(limit + 1));
  await assert.rejects(readQualityFile(cwd, file, "labels"), {
    message: "labels: file exceeds 16 MiB",
  });
});

test("rejects nonregular entries", async (t) => {
  const cwd = await directory(t);
  await assert.rejects(readQualityFile(cwd, ".", "evidence"), {
    message: "evidence: expected a readable regular file",
  });
});

test("unreadable inputs do not expose the private path", async (t) => {
  const cwd = await directory(t);
  for (const file of ["private.json", "private/absent.json"]) {
    await assert.rejects(readQualityFile(cwd, file, "labels"), {
      message: "labels: expected a readable regular file",
    });
  }
});

async function checkInvalid(
  t: TestContext,
  data: string | Buffer,
  reason: string,
) {
  const cwd = await directory(t);
  await writeFile(path.join(cwd, "private.json"), data);
  await assert.rejects(readQualityFile(cwd, "private.json", "evidence"), {
    message: `evidence: ${reason}`,
  });
}

test("rejects invalid UTF-8 in a JSON string", (t) =>
  checkInvalid(t, Buffer.from([34, 0xff, 34]), "invalid UTF-8"));

test("rejects malformed JSON without repeating any of the payload", (t) =>
  checkInvalid(t, '{"private":true,}', "invalid JSON"));

for (const [name, source] of [
  ["key", '{"nested":[{"\\ud800":false}]}'],
  ["value", '{"nested":[{"private":"\\udfff"}]}'],
] as const) {
  test("rejects an unpaired surrogate in a nested " + name, (t) =>
    checkInvalid(t, source, "unpaired surrogate"),
  );
}

test("preserves replacement characters, paired emoji, case and numeric spelling", async (t) => {
  const cwd = await directory(t);
  const file = path.join(cwd, "record.json");
  await writeFile(
    file,
    '{"A":"�","a":"\\ud83d\\ude00","integer":9007199254740993,"decimal":1.00000000000000001}',
  );
  const { value } = await readQualityFile(cwd, file, "labels");
  assert.deepEqual(value, {
    A: "�",
    a: "😀",
    integer: { text: "9007199254740993" },
    decimal: { text: "1.00000000000000001" },
  });
});

test("rejects nested duplicate keys after decoding escapes without printing the key", (t) =>
  checkInvalid(
    t,
    '[{"private":true,"priv\\u0061te":false}]',
    "duplicate JSON property",
  ));

test("reads only the three named suite files under the selected directory", async (t) => {
  const suite = await directory(t);
  await writeFile(path.join(suite, "inputs.json"), '["public"]');
  await writeFile(path.join(suite, "rubrics.json"), '["private"]');
  await writeFile(path.join(suite, "taxonomy.json"), '{"modes":[]}');
  await writeFile(path.join(suite, "ignored.json"), "broken");
  const files = await readSuiteFiles(path.dirname(suite), path.basename(suite));
  assert.deepEqual(files.inputs.value, ["public"]);
  assert.deepEqual(files.rubrics.value, ["private"]);
  assert.deepEqual(files.taxonomy.value, { modes: [] });
});

test("rejects a symbolic link even to a regular file inside the suite", async (t) => {
  const suite = await directory(t);
  await writeFile(path.join(suite, "other.json"), "true");
  try {
    await symlink("other.json", path.join(suite, "inputs.json"));
  } catch (error) {
    if (
      process.platform === "win32" &&
      (error as NodeJS.ErrnoException).code === "EPERM"
    )
      return t.skip("file symlinks require Windows privileges");
    throw error;
  }
  await assert.rejects(readSuiteFiles(suite, "."), {
    message: "inputs.json: expected a readable regular file",
  });
});

test("reports an unavailable suite directory without echoing its path", async (t) => {
  const cwd = await directory(t);
  await assert.rejects(readSuiteFiles(cwd, "private"), {
    message: "suite: expected a readable directory",
  });
});

test("rejects a regular file as a suite root before opening it", async (t) => {
  const cwd = await directory(t);
  await writeFile(path.join(cwd, "file"), "true");
  const open = t.mock.method(fs, "open");
  await assert.rejects(readSuiteFiles(cwd, "file"), {
    message: "suite: expected a readable directory",
  });
  assert.equal(open.mock.callCount(), 0);
});

test(
  "rejects an unwritten FIFO as a suite root without waiting for a writer",
  { skip: process.platform === "win32" ? "POSIX FIFO" : false },
  async (t) => {
    const cwd = await directory(t);
    const run = promisify(execFile);
    const options = { cwd, timeout: 5000, killSignal: "SIGKILL" } as const;
    await run("mkfifo", ["fifo"], options);
    const script = `
      import assert from "node:assert/strict";
      import { readSuiteFiles } from ${JSON.stringify(new URL("./input.ts", import.meta.url).href)};
      await assert.rejects(readSuiteFiles(process.cwd(), "fifo"), {
        message: "suite: expected a readable directory",
      });
    `;
    await run(process.execPath, ["--input-type=module", "-e", script], options);
  },
);

test("negative: single-pass decode preserves invalid JSON > unpaired surrogate > duplicate precedence", async (t) => {
  await checkInvalid(t, '{"a":"\\ud800","b":}', "invalid JSON");
  await checkInvalid(t, '{"a":1,"a":2,"b":}', "invalid JSON");
  await checkInvalid(t, '{"a":1,"a":2,"b":"\\ud800"}', "unpaired surrogate");
  await checkInvalid(t, '{"a":"\\ud800","b":1,"b":2}', "unpaired surrogate");
  await checkInvalid(t, '{"a":"\\ud800","a":"ok"}', "duplicate JSON property");
  await checkInvalid(
    t,
    '{"a":{"nested":"\\ud800"},"a":"ok"}',
    "duplicate JSON property",
  );
  await checkInvalid(t, '{"\\ud800":1,"\\ud800":2}', "unpaired surrogate");
  await checkInvalid(t, '{"a":"\\ud800","a":"\\ud801"}', "unpaired surrogate");
});
