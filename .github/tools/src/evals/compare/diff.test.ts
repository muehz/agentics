import { strict as assert } from "node:assert";
import {
  mkdtempSync,
  mkdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { compareObservations, type Observation } from "./diff.ts";
import { snapshotSkip } from "./testing/snapshot.ts";
import { snapshotTree } from "./snapshot.ts";
import { canonicalTmpdir } from "./testing/tmp.ts";

const side = (
  stdout = "",
  stderr = "",
  files: Record<string, string> = {},
  root = "/tmp/a",
): Observation => ({
  exitCode: 0,
  stdout: Buffer.from(stdout),
  stderr: Buffer.from(stderr),
  files: new Map(
    Object.entries(files).map(([name, value]) => [
      name,
      { kind: "file" as const, bytes: Buffer.from(value) },
    ]),
  ),
  root,
});

test("entry kind survives masks even when all bytes normalize identically", () => {
  const a = side(),
    b = side();
  a.files.set("link", { kind: "symlink", bytes: Buffer.from("target") });
  b.files.set("link", { kind: "file", bytes: Buffer.from("target") });
  assert.deepEqual(
    compareObservations(a, b, {
      masks: [{ pattern: /[\s\S]+/g, replacement: "" }],
    }),
    ["file link entry kind left=symlink right=file"],
  );
});

test("masks roots, times, stamps, loopback and scenario masks", () => {
  const a = side(
    "/tmp/a 2026-01-01T12:01:02Z 20260101T120102Z 127.0.0.1:1234 token=1",
  );
  const b = side(
    "/tmp/b 2027-02-03T05:06:07Z 20270203T050607Z 127.0.0.1:4567 token=2",
    "",
    {},
    "/tmp/b",
  );
  assert.deepEqual(
    compareObservations(a, b, {
      masks: [{ pattern: /token=\d+/g, replacement: "token=X" }],
    }),
    [],
  );
  b.stdout = Buffer.from("different");
  assert.match(compareObservations(a, b)[0]!, /^stdout differs at byte/);
});

test("already normalized observations are compared without applying masks again", () => {
  const a = side("2020-01-01T00:00:00Z", "", {
    output: "2020-01-01T00:00:00Z",
  });
  const b = side("2021-01-01T00:00:00Z", "", {
    output: "2021-01-01T00:00:00Z",
  });
  assert.deepEqual(compareObservations(a, b), []);
  const differences = compareObservations(a, b, { alreadyNormalized: true });
  assert.ok(differences.some((v) => v.startsWith("stdout differs")));
  assert.ok(differences.some((v) => v.startsWith("file output differs")));
});

test("negative: duration fields are masked without masking formatting or similar keys", () => {
  const a = side('{"duration_ms":12,"durationMs": 7}', "", {
    f: '{"duration_ms":12}',
  });
  const b = side('{"duration_ms":345,"durationMs": 9}', "", {
    f: '{"duration_ms":345}',
  });
  assert.deepEqual(compareObservations(a, b), []);
  b.files.set("f", { kind: "file", bytes: Buffer.from('{"duration_ms": 12}') });
  assert.match(compareObservations(a, b).join("\n"), /file f differs at byte/);
  assert.notDeepEqual(
    compareObservations(
      side('{"duration_ms":"12"}'),
      side('{"duration_ms":"13"}'),
    ),
    [],
  );
  assert.notDeepEqual(
    compareObservations(
      side('{"duration_ms_total":12}'),
      side('{"duration_ms_total":13}'),
    ),
    [],
  );
});

test("reports byte, line, exit, file differences", () => {
  const a = side("abc", "one\ntwo\n", { shared: "one" });
  const b = side("abcd", "two\none\nextra\n", {
    shared: "two",
    "seeded-extra.txt": "x",
  });
  b.exitCode = 1;
  const result = compareObservations(a, b).join("\n");
  for (const message of [
    "exit code left=0 right=1",
    "stdout differs at byte 3",
    "stderr differs at byte",
    "file only in right: seeded-extra.txt",
    "file shared differs at byte",
  ])
    assert.ok(result.includes(message), result);
});

test("preserves binary differences", () => {
  const a = side();
  const b = side();
  a.files.set("binary", { kind: "file", bytes: Buffer.from([0xff]) });
  b.files.set("binary", { kind: "file", bytes: Buffer.from([0xfe]) });
  assert.match(
    compareObservations(a, b).join("\n"),
    /file binary differs at byte 0/,
  );
  a.stderr = Buffer.from([0xff, 10]);
  b.stderr = Buffer.from([0xfe, 10]);
  assert.match(compareObservations(a, b).join("\n"), /stderr differs/);
  assert.match(compareObservations(a, b).join("\n"), /stderr differs/);
});

test(
  "snapshots regular files and symlinks and excludes git",
  { skip: snapshotSkip },
  () => {
    const root = mkdtempSync(join(canonicalTmpdir(), "snapshot-"));
    try {
      mkdirSync(join(root, ".git"));
      writeFileSync(join(root, ".git", "index"), "ignored");
      mkdirSync(join(root, "nested"));
      writeFileSync(join(root, "nested", "file"), "hello");
      const files = snapshotTree(root);
      assert.equal(files.get("nested/file")?.bytes.toString(), "hello");
      assert.equal(files.has(".git/index"), false);
      assert.equal(snapshotTree(root, { exclude: ["nested"] }).size, 0);
      try {
        symlinkSync("nested/file", join(root, "link"), "file");
      } catch (error) {
        if (
          !["EPERM", "EACCES"].includes(
            (error as NodeJS.ErrnoException).code ?? "",
          )
        )
          throw error;
        return;
      }
      assert.equal(
        snapshotTree(root).get("link")?.bytes.toString(),
        `${readlinkSync(join(root, "link"))}`,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("stderr preserves order, duplicates and blank lines", () => {
  for (const [a, b] of [
    ["one\ntwo\n", "two\none\n"],
    ["one\n", "one\none\n"],
    ["one\n", "one\n\n"],
  ])
    assert.ok(compareObservations(side("", a), side("", b)).length);
});

test("proof request records preserve byte differences", () => {
  const a = {
    ...side(),
    records: new Map([["requests", Buffer.from([0xff])]]),
  };
  const b = {
    ...side(),
    records: new Map([["requests", Buffer.from([0xfe])]]),
  };
  assert.ok(
    compareObservations(a, b).some(
      (value) => value === "record requests differs at byte 0",
    ),
    "request-record bytes were ignored",
  );
});

for (const alreadyNormalized of [false, true]) {
  for (const [name, aValue, bValue] of [
    ["timestamp", "2026-01-01T12:00:00Z", "2027-01-01T12:00:00Z"],
    ["root", "/tmp/a/output", "/tmp/b/output"],
    ["duration", '{"duration_ms":12}', '{"duration_ms":55}'],
    ["scenario mask", "token=1", "token=2"],
  ]) {
    test(`C4 exactRecords ${name} bypass masks alreadyNormalized=${alreadyNormalized}`, () => {
      const a = {
        ...side(),
        exactRecords: new Map([["shim-records", Buffer.from(aValue!)]]),
      };
      const b = {
        ...side("", "", {}, "/tmp/b"),
        exactRecords: new Map([["shim-records", Buffer.from(bValue!)]]),
      };
      assert.match(
        compareObservations(a, b, {
          alreadyNormalized,
          masks: [{ pattern: /[\s\S]+/g, replacement: "" }],
        }).join("\n"),
        /record shim-records differs at byte/,
      );
    });
  }
}
test("C4 exactRecords missing and binary entries are compared", () => {
  const a = {
    ...side(),
    exactRecords: new Map([["shim-records", Buffer.from([255])]]),
  };
  assert.match(
    compareObservations(a, side()).join("\n"),
    /only in left: shim-records/,
  );
  assert.match(
    compareObservations(side(), a).join("\n"),
    /only in right: shim-records/,
  );
  const b = {
    ...side(),
    exactRecords: new Map([["shim-records", Buffer.from([254])]]),
  };
  assert.match(
    compareObservations(a, b).join("\n"),
    /record shim-records differs at byte 0/,
  );
});
test("C4 legacy records retain generic normalization", () => {
  const a = {
    ...side(),
    records: new Map([["legacy", Buffer.from("2026-01-01T12:00:00Z")]]),
  };
  const b = {
    ...side(),
    records: new Map([["legacy", Buffer.from("2027-01-01T12:00:00Z")]]),
  };
  assert.deepEqual(compareObservations(a, b), []);
});
test("C4 exactRecords equal bytes and absent legacy maps remain compatible", () => {
  const a = {
    ...side(),
    exactRecords: new Map([["shim-records", Buffer.from("exact")]]),
  };
  assert.deepEqual(compareObservations(a, a), []);
  assert.deepEqual(
    compareObservations(side(), { ...side(), exactRecords: new Map() }),
    [],
  );
});
