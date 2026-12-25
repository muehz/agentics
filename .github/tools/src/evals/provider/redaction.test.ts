import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import {
  chmod,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { decodeByteString } from "../encoding/byte-string.ts";
import { maxRawOutputBytes, redactFile, redactSecrets } from "./redaction.ts";

const secret = () => `fake-${randomBytes(12).toString("hex")}`;
const bytes = (s: string) => Buffer.from(s);

async function inDir(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "redaction-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// oracle: TestRedactSecretsReplacesLongestFirstAndCounts
// oracle: TestRedactSecretsSkipsShortAndIdenticalValues
// oracle: TestRedactSecretsDoesNotRescanInsertedMarkers
test("Go cases: longest, stable duplicates, short values, and original-only scan", () => {
  const cases = [
    {
      input: "a ghp_shortish-and-longer b ghp_shortish c",
      secrets: [
        { name: "GH_TOKEN", value: "ghp_shortish" },
        { name: "OPENAI_API_KEY", value: "ghp_shortish-and-longer" },
      ],
      output: "a [REDACTED:OPENAI_API_KEY] b [REDACTED:GH_TOKEN] c",
      counts: [
        { name: "GH_TOKEN", count: 1 },
        { name: "OPENAI_API_KEY", count: 1 },
      ],
    },
    {
      input: "k=abc1234 t=tok-1234567",
      secrets: [
        { name: "A", value: "abc1234" },
        { name: "GH_TOKEN", value: "tok-1234567" },
        { name: "GITHUB_TOKEN", value: "tok-1234567" },
      ],
      output: "k=abc1234 t=[REDACTED:GH_TOKEN]",
      counts: [{ name: "GH_TOKEN", count: 1 }],
    },
    {
      input: "key=sk-aaaaaaaaaaaaaaaaaaaa end",
      secrets: [
        { name: "OPENAI_API_KEY", value: "sk-aaaaaaaaaaaaaaaaaaaa" },
        { name: "GH_TOKEN", value: "OPENAI_A" },
      ],
      output: "key=[REDACTED:OPENAI_API_KEY] end",
      counts: [{ name: "OPENAI_API_KEY", count: 1 }],
    },
  ];
  for (const c of cases) {
    const result = redactSecrets(bytes(c.input), c.secrets);
    assert.equal(result.data.toString(), c.output);
    assert.deepEqual(result.redactions, c.counts);
  }
});

test("duplicate names count separately in input order", () => {
  const result = redactSecrets(bytes("second-value first-value"), [
    { name: "same", value: "first-value" },
    { name: "same", value: "second-value" },
  ]);
  assert.equal(result.data.toString(), "[REDACTED:same] [REDACTED:same]");
  assert.deepEqual(result.redactions, [
    { name: "same", count: 1 },
    { name: "same", count: 1 },
  ]);
});

test("binary Go strings and multibyte values are matched as bytes", () => {
  const raw = Buffer.from([0xff, 0x80, 0x61, 0x62, 0x63, 0x64, 0x65, 0x66]);
  const name = decodeByteString(Buffer.from([0xfe, 0x22]));
  const result = redactSecrets(
    Buffer.concat([
      Buffer.from([0, 0xfe]),
      raw,
      bytes("🙂🙂"),
      Buffer.from([0xff]),
    ]),
    [
      { name, value: decodeByteString(raw) },
      { name: "unicode", value: "🙂🙂" },
    ],
  );
  assert.deepEqual(
    result.data,
    Buffer.concat([
      Buffer.from([0, 0xfe]),
      bytes("[REDACTED:"),
      Buffer.from([0xfe, 0x22]),
      bytes("][REDACTED:unicode]"),
      Buffer.from([0xff]),
    ]),
  );
  assert.deepEqual(result.redactions, [
    { name, count: 1 },
    { name: "unicode", count: 1 },
  ]);
});

test("Go oracle bytes and counts", () => {
  const name = decodeByteString(Buffer.from([0xfe, 0x22]));
  const secrets = [
    { name: "same", value: "first-value" },
    { name: "same", value: "second-value" },
    {
      name,
      value: decodeByteString(
        Buffer.from([0xff, 0x80, 0x61, 0x62, 0x63, 0x64, 0x65, 0x66]),
      ),
    },
    { name: "unicode", value: "🙂🙂" },
  ];
  const input = Buffer.from(
    "c2Vjb25kLXZhbHVlIGZpcnN0LXZhbHVlAP+AYWJjZGVm8J+ZgvCfmYI=",
    "base64",
  );
  const expected = Buffer.from(
    "W1JFREFDVEVEOnNhbWVdIFtSRURBQ1RFRDpzYW1lXQBbUkVEQUNURUQ6/iJdW1JFREFDVEVEOnVuaWNvZGVd",
    "base64",
  );
  const result = redactSecrets(input, secrets);
  assert.deepEqual(result.data, expected);
  assert.deepEqual(
    result.redactions,
    secrets.map(({ name }) => ({ name, count: 1 })),
  );
});

test("negative: generated credential disappears from returned bytes", () => {
  const value = secret();
  const result = redactSecrets(bytes(`prefix ${value} suffix`), [
    { name: "TOKEN", value },
  ]);
  assert.equal(
    result.data.includes(bytes(value)),
    false,
    `credential ${value} leaked`,
  );
  assert.equal(result.data.toString(), "prefix [REDACTED:TOKEN] suffix");
  assert.deepEqual(result.redactions, [{ name: "TOKEN", count: 1 }]);
});

test("negative: generated credential disappears from a retained file", async () =>
  inDir(async (dir) => {
    const path = join(dir, "stream");
    const value = secret();
    await writeFile(path, JSON.stringify({ token: value }), { mode: 0o600 });
    assert.deepEqual(await redactFile(path, [{ name: "TOKEN", value }]), [
      { name: "TOKEN", count: 1 },
    ]);
    const data = await readFile(path);
    assert.equal(
      data.includes(bytes(value)),
      false,
      `credential ${value} leaked`,
    );
    assert.deepEqual(JSON.parse(data.toString()), {
      token: "[REDACTED:TOKEN]",
    });
    if (process.platform !== "win32")
      assert.equal((await stat(path)).mode & 0o777, 0o600);
  }));

// oracle: TestRedactSecretsSkipsShortAndIdenticalValues (no match leaves the data and reports no counts)
test("existing permissions and ordinary aliases are retained; no-match does not write", async () =>
  inDir(async (dir) => {
    const path = join(dir, "stream");
    const alias = join(dir, "alias");
    await writeFile(path, "nothing here");
    if (process.platform !== "win32") await chmod(path, 0o640);
    let writes = 0;
    assert.deepEqual(
      await redactFile(path, [{ name: "A", value: "long-value" }], {
        overwrite: async () => {
          writes++;
        },
      }),
      [],
    );
    assert.equal(writes, 0);
    if (process.platform !== "win32") {
      await symlink(path, alias);
      await writeFile(path, "long-value");
      assert.deepEqual(
        await redactFile(alias, [{ name: "A", value: "long-value" }]),
        [{ name: "A", count: 1 }],
      );
      const handle = await open(path, "r");
      try {
        assert.equal((await handle.stat()).mode & 0o777, 0o640);
        assert.equal((await handle.readFile()).toString(), "[REDACTED:A]");
      } finally {
        await handle.close();
      }
    }
  }));

test("empty secrets skip I/O but short secrets still open and read", async () => {
  let opens = 0;
  const open = async () => {
    opens++;
    throw new Error("open failed");
  };
  let writes = 0;
  const overwrite = async () => {
    writes++;
  };
  assert.deepEqual(await redactFile("absent", [], { open, overwrite }), []);
  assert.equal(opens, 0);
  await assert.rejects(
    redactFile("absent", [{ name: "A", value: "short" }], { open, overwrite }),
    /redact absent: open absent: open failed/,
  );
  assert.equal(opens, 1);
  assert.equal(writes, 1);
});

test("negative: oversized file is overwritten with failure note", async () =>
  inDir(async (dir) => {
    const path = join(dir, "oversize");
    await writeFile(path, Buffer.alloc(maxRawOutputBytes + 1, 0x61));
    await assert.rejects(
      redactFile(path, [{ name: "A", value: "long-value" }]),
      /exceeds/,
    );
    assert.match(
      (await readFile(path)).toString(),
      /^Redaction failed: .*exceeds.*\n$/,
    );
  }));

// Go opens retained paths as raw bytes. A name that is not valid UTF-8 cannot exist on
// Windows or on macOS file systems, so only Linux can create the file under test.
const rawNameTest = {
  skip:
    process.platform === "linux"
      ? false
      : "non-UTF-8 file names are only creatable on Linux",
};

async function rawNamedFile(dir: string) {
  const native = Buffer.concat([
    Buffer.from(join(dir, "stream-")),
    Buffer.from([0xff]),
  ]);
  return { native, path: decodeByteString(native) };
}

test(
  "negative: a retained file whose name is not UTF-8 is redacted in place",
  rawNameTest,
  async () =>
    inDir(async (dir) => {
      const { native, path } = await rawNamedFile(dir);
      const value = secret();
      await writeFile(native, `token=${value}`, { mode: 0o600 });
      assert.deepEqual(await redactFile(path, [{ name: "TOKEN", value }]), [
        { name: "TOKEN", count: 1 },
      ]);
      assert.equal(
        (await readFile(native)).toString(),
        "token=[REDACTED:TOKEN]",
      );
      assert.deepEqual(await readdir(dir, { encoding: "buffer" }), [
        native.subarray(dir.length + 1),
      ]);
    }),
);

test(
  "negative: the failure note overwrites the file whose name is not UTF-8",
  rawNameTest,
  async () =>
    inDir(async (dir) => {
      const { native, path } = await rawNamedFile(dir);
      await writeFile(native, Buffer.alloc(maxRawOutputBytes + 1, 0x61));
      await assert.rejects(
        redactFile(path, [{ name: "A", value: "long-value" }]),
        /exceeds/,
      );
      assert.match(
        (await readFile(native)).toString(),
        /^Redaction failed: .*exceeds.*\n$/,
      );
      assert.equal((await readdir(dir)).length, 1);
    }),
);

test("negative: read and close failures are joined before a failed overwrite", async () => {
  const readFailure = new Error("read sentinel");
  const closeFailure = new Error("close sentinel");
  const writeFailure = new Error("overwrite sentinel");
  let closes = 0;
  const notes: Buffer[] = [];
  await assert.rejects(
    redactFile("stream", [{ name: "A", value: "long-value" }], {
      open: async () => ({
        read: async () => {
          throw readFailure;
        },
        close: async () => {
          closes++;
          throw closeFailure;
        },
      }),
      overwrite: async (_path, data) => {
        notes.push(Buffer.from(data));
        throw writeFailure;
      },
    }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(
        error.message,
        /read sentinel[\s\S]*close sentinel[\s\S]*overwrite sentinel/,
      );
      const all = (e: unknown): unknown[] =>
        e instanceof AggregateError
          ? [e, ...e.errors.flatMap(all)]
          : e instanceof Error && e.cause
            ? [e, ...all(e.cause)]
            : [e];
      const causes = all(error);
      assert.ok(causes.includes(readFailure));
      assert.ok(causes.includes(closeFailure));
      assert.ok(causes.includes(writeFailure));
      return true;
    },
  );
  assert.equal(closes, 1);
  assert.equal(notes.length, 1);
  assert.match(
    notes[0]!.toString(),
    /^Redaction failed: .*read sentinel[\s\S]*close sentinel\n$/,
  );
});

test("negative: close-only failure overwrites the file and retains its cause", async () =>
  inDir(async (dir) => {
    const path = join(dir, "stream");
    const failure = new Error("close-only sentinel");
    let closes = 0;
    await writeFile(path, "long-value");
    await assert.rejects(
      redactFile(path, [{ name: "A", value: "long-value" }], {
        open: async () => ({
          read: async () => ({ bytesRead: 0 }),
          close: async () => {
            closes++;
            throw failure;
          },
        }),
      }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /close-only sentinel/);
        assert.ok(error.cause instanceof Error);
        assert.equal(error.cause.cause, failure);
        return true;
      },
    );
    assert.equal(closes, 1);
    assert.match(
      (await readFile(path)).toString(),
      /^Redaction failed: .*close-only sentinel\n$/,
    );
  }));

test("failed open creates a failure note with creation mode", async () =>
  inDir(async (dir) => {
    const path = join(dir, "missing");
    await assert.rejects(
      redactFile(path, [{ name: "A", value: "long-value" }]),
      /open .*open/,
    );
    assert.match(
      (await readFile(path)).toString(),
      /^Redaction failed: open .*open.*\n$/,
    );
    if (process.platform !== "win32")
      assert.equal((await stat(path)).mode & 0o777, 0o600 & ~process.umask());
  }));

test("failed partial overwrite leaves its bytes and returns no counts", async () =>
  inDir(async (dir) => {
    const path = join(dir, "stream");
    const failure = new Error("partial overwrite");
    await writeFile(path, "long-value");
    let result: unknown;
    await assert.rejects(
      async () => {
        result = await redactFile(path, [{ name: "A", value: "long-value" }], {
          overwrite: async (name, data) => {
            await writeFile(name, data.subarray(0, 3));
            throw failure;
          },
        });
      },
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(error.cause, failure);
        return true;
      },
    );
    assert.equal(result, undefined);
    assert.equal((await readFile(path)).toString(), "[RE");
  }));

test("write error outranks close error and leaves partial bytes without counts", async () =>
  inDir(async (dir) => {
    const path = join(dir, "stream");
    const writeFailure = new Error("write sentinel");
    const closeFailure = new Error("write close sentinel");
    let closes = 0;
    let result: unknown;
    await writeFile(path, "long-value");
    await assert.rejects(
      async () => {
        result = await redactFile(path, [{ name: "A", value: "long-value" }], {
          openForWrite: async (name) => {
            await writeFile(name, "");
            return {
              writeFile: async (data) => {
                await writeFile(name, data.subarray(0, 3));
                throw writeFailure;
              },
              close: async () => {
                closes++;
                throw closeFailure;
              },
            };
          },
        });
      },
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(error.cause, writeFailure);
        assert.match(error.message, /write sentinel/);
        assert.doesNotMatch(error.message, /write close sentinel/);
        return true;
      },
    );
    assert.equal(result, undefined);
    assert.equal(closes, 1);
    assert.equal((await readFile(path)).toString(), "[RE");
  }));

test("write handle close-only failure rejects and closes once", async () =>
  inDir(async (dir) => {
    const path = join(dir, "stream");
    const closeFailure = new Error("write close-only sentinel");
    let closes = 0;
    let result: unknown;
    await writeFile(path, "long-value");
    await assert.rejects(
      async () => {
        result = await redactFile(path, [{ name: "A", value: "long-value" }], {
          openForWrite: async (name) => ({
            writeFile: async (data) => {
              await writeFile(name, data);
            },
            close: async () => {
              closes++;
              throw closeFailure;
            },
          }),
        });
      },
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(error.cause, closeFailure);
        return true;
      },
    );
    assert.equal(result, undefined);
    assert.equal(closes, 1);
    assert.equal((await readFile(path)).toString(), "[REDACTED:A]");
  }));

test("negative: write failure rejects without counts and does not retry", async () => {
  const failure = new Error("partial write sentinel");
  let writes = 0;
  let closes = 0;
  let result: unknown;
  const data = bytes("long-value");
  let offset = 0;
  await assert.rejects(
    async () => {
      result = await redactFile(
        "stream",
        [{ name: "A", value: "long-value" }],
        {
          open: async () => ({
            read: async (buffer, start, length) => {
              const n = Math.min(length, data.length - offset);
              data.copy(buffer, start, offset, offset + n);
              offset += n;
              return { bytesRead: n };
            },
            close: async () => {
              closes++;
            },
          }),
          overwrite: async () => {
            writes++;
            throw failure;
          },
        },
      );
    },
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /partial write sentinel/);
      assert.equal(error.cause, failure);
      return true;
    },
  );
  assert.equal(result, undefined);
  assert.equal(writes, 1);
  assert.equal(closes, 1);
});

// Mutation instrumentation slows redactSecrets by roughly sixty times, so a wall-clock budget written for the plain
// code cannot hold. Instrumented code defines this global when it loads.
const instrumented = "__stryker__" in globalThis;

function timedRedaction(size: number, values: readonly string[]) {
  const data = Buffer.alloc(size, 0x78);
  const positions = [1024, size / 2, size - 8];
  values.forEach((value, i) => data.write(value, positions[i]!));
  const secrets = values.map((value, i) => ({ name: `N${i}`, value }));
  const start = performance.now();
  const result = redactSecrets(data, secrets);
  return { data, positions, result, elapsed: performance.now() - start };
}

test("16 MiB and three secrets finish within three seconds with exact output", () => {
  const values = ["abcdefgh", "ijklmnop", "qrstuvwx"];
  const { data, positions, result, elapsed } = timedRedaction(16 << 20, values);
  if (instrumented) {
    // Same input shape at 1 MiB. Linear redaction takes sixteen times as long on 16 MiB; quadratic redaction takes
    // 256 times as long. The bound sits between the two.
    const small = Math.min(
      ...[1, 2, 3].map(() => timedRedaction(1 << 20, values).elapsed),
    );
    assert.ok(
      elapsed < 100 * small,
      `redaction took ${elapsed} ms on 16 MiB against ${small} ms on 1 MiB`,
    );
  } else {
    assert.ok(elapsed < 3000, "redaction exceeded three seconds");
  }
  const expected = Buffer.concat([
    data.subarray(0, positions[0]),
    bytes("[REDACTED:N0]"),
    data.subarray(positions[0]! + 8, positions[1]),
    bytes("[REDACTED:N1]"),
    data.subarray(positions[1]! + 8, positions[2]),
    bytes("[REDACTED:N2]"),
  ]);
  assert.deepEqual(result.data, expected);
  assert.deepEqual(
    result.redactions,
    values.map((_, i) => ({ name: `N${i}`, count: 1 })),
  );
});

test("Buffer.indexOf multi-secret scanner matches byte-by-byte reference on overlaps, ties, and zero-hit immutability", () => {
  // Zero-hit must still return a distinct copy so caller mutations do not alias input.
  const clean = Buffer.from("no secret matches anywhere in this payload");
  const zeroHit = redactSecrets(clean, [
    { name: "KEY", value: "absent-secret-value" },
  ]);
  assert.deepEqual(zeroHit.data, clean);
  assert.notEqual(zeroHit.data, clean);
  assert.deepEqual(zeroHit.redactions, []);

  // Overlapping matches, prefix/suffix collisions, adjacent matches, and duplicate values.
  const secrets = [
    { name: "SHORT", value: "abcdefgh" },
    { name: "LONG", value: "abcdefghijkl" },
    { name: "OVERLAP", value: "efghijklmno" },
    { name: "DUP_FIRST", value: "12345678" },
    { name: "DUP_SECOND", value: "12345678" },
    { name: "TOO_SHORT", value: "1234567" },
  ];
  const sample = Buffer.from(
    "xabcdefghijklmno-abcdefgh-efghijklmno-1234567812345678-abcdefghabcdefghijkl!",
  );
  // Naive byte-by-byte reference matching the exact original contract.
  const reference = (
    input: Buffer,
    list: readonly { name: string; value: string }[],
  ) => {
    const cands = list
      .map((s, index) => ({
        index,
        value: Buffer.from(s.value),
        marker: Buffer.from(`[REDACTED:${s.name}]`),
      }))
      .filter((c) => c.value.length >= 8)
      .sort((a, b) => b.value.length - a.value.length || a.index - b.index);
    const counts = list.map(() => 0);
    const parts: Buffer[] = [];
    let pos = 0;
    let start = 0;
    while (pos < input.length) {
      const hit = cands.find((c) =>
        input.subarray(pos, pos + c.value.length).equals(c.value),
      );
      if (!hit) {
        pos++;
        continue;
      }
      parts.push(input.subarray(start, pos), hit.marker);
      counts[hit.index]!++;
      pos += hit.value.length;
      start = pos;
    }
    parts.push(input.subarray(start));
    return {
      data: Buffer.concat(parts),
      redactions: list.flatMap((s, i) =>
        counts[i] ? [{ name: s.name, count: counts[i]! }] : [],
      ),
    };
  };

  const actual = redactSecrets(sample, secrets);
  const expected = reference(sample, secrets);
  assert.deepEqual(actual.data, expected.data);
  assert.deepEqual(actual.redactions, expected.redactions);
});
