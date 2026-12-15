import { after } from "node:test";
if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fixtureTempDir as tmpdir } from "../platform/testing/fs-fixtures.ts";
import { expectedJson } from "../testing/binary-expectations.ts";
import { inputTree } from "../encoding/vectors/fixture-inputs.ts";
import {
  createFixtureTree,
  isSymlinkCapabilityError,
  type FixtureEntry,
} from "../platform/testing/fs-fixtures.ts";
import { test, type TestContext } from "node:test";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { openRoot } from "./root.ts";
import { readFileBounded } from "./read.ts";
import { publishFile, publishNoReplace } from "./publication.ts";

type TreeEntry = { Name: string; Data: string; Directory: boolean };
type ReadRow = { Name: string; Data: string; Error: string };
type PublicationRow = {
  Label: string;
  Operation: "replace" | "no-replace";
  Directory: string;
  Name: string;
  Tree: TreeEntry[];
  FirstError: string;
  WinnerRejected: boolean;
};
type Oracle = {
  Version: string;
  Reads: ReadRow[];
  Entries: string[];
  Link: string;
  LinkError: string;
  SymlinkError: string;
  SymlinkCode: number;
  RawRoot: string;
  RawRootData: string;
  Publications: PublicationRow[];
};
const bytes = (base64: string) => Buffer.from(base64, "base64");
const decodePathBase64 = (base64: string) => decodeByteString(bytes(base64));

// These physical fixture paths come from Go or Buffer enumeration, so they are
// already canonical Windows WTF-8, rather than arbitrary Go pathname input.
const fixturePath = (name: string) => Buffer.from(encodeByteString(name));

async function inventory(directory: string): Promise<TreeEntry[]> {
  const rows: TreeEntry[] = [];
  async function walk(absolute: Buffer, relative: Buffer) {
    const entries = await fs.readdir(absolute, {
      encoding: "buffer",
      withFileTypes: true,
    });
    entries.sort((a, b) => Buffer.compare(a.name, b.name));
    for (const entry of entries) {
      const filename = Buffer.concat([
        absolute,
        Buffer.from(path.sep),
        entry.name,
      ]);
      const name = relative.length
        ? Buffer.concat([relative, Buffer.from("/"), entry.name])
        : entry.name;
      assert.equal(
        entry.isSymbolicLink(),
        false,
        "publication tree has no aliases",
      );
      rows.push({
        Name: name.toString("base64"),
        Data: entry.isDirectory()
          ? ""
          : (await fs.readFile(filename)).toString("base64"),
        Directory: entry.isDirectory(),
      });
      if (entry.isDirectory()) await walk(filename, name);
    }
  }
  await walk(fixturePath(directory), Buffer.alloc(0));
  return rows;
}

async function filenameExpectations(
  t: TestContext,
  base: string,
): Promise<{ oracle: Oracle; aliasUnavailable: string | false }> {
  const raw = Buffer.from("edb3be", "hex"),
    replacement = Buffer.from("�"),
    rawName = Buffer.concat([raw, Buffer.from(".md")]),
    replacementName = Buffer.concat([replacement, Buffer.from(".md")]),
    parent = Buffer.concat([Buffer.from("parent-"), raw]);
  const file = (name: Buffer, data: string): FixtureEntry => ({
    kind: "file",
    name,
    data: Buffer.from(data),
    mode: 0o600,
  });
  await createFixtureTree(path.join(base, "fixture"), [
    file(rawName, "WTF8-SENTINEL"),
    file(replacementName, "REPLACEMENT-SENTINEL"),
    file(Buffer.from("safe"), "NUL-TRUNCATION-SENTINEL"),
    file(Buffer.concat([parent, Buffer.from("/leaf")]), "RAW-PARENT-SENTINEL"),
  ]);
  let aliasUnavailable: string | false = false,
    symlinkCode = 0;
  try {
    await createFixtureTree(path.join(base, "fixture"), [
      { kind: "symlink", name: Buffer.from("alias"), target: rawName },
    ]);
  } catch (error) {
    if (!isSymlinkCapabilityError(error)) throw error;
    aliasUnavailable = error.message;
    symlinkCode = error.nativeCode;
  }
  if (aliasUnavailable === false)
    assert.deepEqual(
      await fs.readlink(path.join(base, "fixture", "alias"), {
        encoding: "buffer",
      }),
      rawName,
    );
  const capability = {
    Available: aliasUnavailable === false,
    Code: symlinkCode,
  };
  await createFixtureTree(
    Buffer.concat([Buffer.from(base + path.sep + "raw-root-"), raw]),
    [file(Buffer.from("input"), "RAW-ROOT-SENTINEL")],
  );
  const labels = [
    "wtf8",
    "invalid-fe",
    "replacement",
    "raw-parent",
    "raw-output-root",
  ];
  for (const [index, label] of labels.entries())
    for (const operation of ["replace", "no-replace"]) {
      const top = Buffer.concat([
        Buffer.from(path.join(base, "ts-" + operation + "-" + index)),
        ...(label === "raw-output-root" ? [Buffer.from("-"), raw] : []),
      ]);
      const prefix =
        label === "raw-parent"
          ? Buffer.concat([parent, Buffer.from("/")])
          : Buffer.alloc(0);
      const entry = (name: Buffer, data: string) =>
        file(Buffer.concat([prefix, name]), data);
      const entries: FixtureEntry[] = [
        entry(Buffer.from("control"), "UNCHANGED-CONTROL"),
      ];
      if (label === "wtf8")
        entries.push(entry(replacementName, "REPLACEMENT-CONTROL"));
      if (label === "replacement") entries.push(entry(rawName, "WTF8-CONTROL"));
      if (operation === "replace")
        entries.push(
          entry(
            label === "wtf8"
              ? rawName
              : label === "invalid-fe" || label === "replacement"
                ? replacementName
                : Buffer.from("leaf.md"),
            "OLD-TARGET",
          ),
        );
      await createFixtureTree(top, entries);
    }
  const oracle = await expectedJson<Oracle>({
    id: "storage/filename-bytes",
    base,
    input: {
      labels,
      operations: ["replace", "no-replace"],
      raw: "edb3be",
      invalid: "fe",
      mode: 0o600,
      symlinkCapability: capability,
    },
    trees: inputTree(base, {
      exclude: ["filename-bytes.go", "symlink-capability.json"],
    }),
    paths: {
      base64: ["RawRoot", "Publications.*.Directory"],
      text: [
        "Reads.*.Error",
        "LinkError",
        "SymlinkError",
        "Publications.*.FirstError",
      ],
    },
  });
  assert.equal(oracle.Version, "go1.27.4");
  assert.equal(Boolean(oracle.SymlinkError), aliasUnavailable !== false);
  assert.equal(oracle.SymlinkCode, symlinkCode);
  return { oracle, aliasUnavailable };
}

test(
  "negative: native Windows filename bytes match Go rooted reads and default publication",
  {
    skip:
      process.platform !== "win32" ? "native Windows WTF-8 filesystem" : false,
  },
  async (t) => {
    const base = await fs.mkdtemp(
      path.join(tmpdir(), "agentics-filename-bytes-"),
    );
    t.after(() => fs.rm(base, { recursive: true, force: true }));
    const { oracle, aliasUnavailable } = await filenameExpectations(t, base);
    const root = await openRoot(path.join(base, "fixture"));
    t.after(() => root.close());
    for (const row of oracle.Reads) {
      const name = decodePathBase64(row.Name);
      await t.test(
        `negative: Root.open preserves ${bytes(row.Name).toString("hex")}`,
        {
          skip: name === "alias" && aliasUnavailable ? aliasUnavailable : false,
        },
        async () => {
          if (row.Error) {
            assert.equal(name, "safe\0suffix");
            await assert.rejects(root.open(name), (error) => {
              assert.ok(error instanceof Error);
              assert.equal(error.message, row.Error);
              return true;
            });
            assert.equal(
              await fs.readFile(path.join(base, "fixture", "safe"), "utf8"),
              "NUL-TRUNCATION-SENTINEL",
            );
          } else
            assert.deepEqual(
              await readFileBounded(root, name, 4096),
              bytes(row.Data),
            );
        },
      );
    }
    await t.test(
      "negative: valid-parent enumeration preserves WTF8 versus replacement names",
      async () => {
        const entries = await root.readDir(".");
        assert.deepEqual(
          entries.map((entry) =>
            Buffer.from(encodeByteString(entry.name)).toString("base64"),
          ),
          oracle.Entries,
        );
      },
    );
    await t.test(
      "negative: readlink preserves a native WTF8 target",
      { skip: aliasUnavailable },
      async () => {
        assert.equal(oracle.LinkError, "");
        assert.deepEqual(
          Buffer.from(encodeByteString(await root.readlink("alias"))),
          bytes(oracle.Link),
        );
      },
    );
    await t.test(
      "negative: a raw WTF8 output root opens its actual native directory",
      async () => {
        const rawRoot = await openRoot(decodePathBase64(oracle.RawRoot));
        try {
          assert.deepEqual(
            await readFileBounded(rawRoot, "input", 4096),
            bytes(oracle.RawRootData),
          );
        } finally {
          await rawRoot.close();
        }
      },
    );
    for (const row of oracle.Publications) {
      await t.test(
        `negative: default ${row.Operation} preserves ${row.Label} physical names and cleanup`,
        async () => {
          const directory = decodePathBase64(row.Directory),
            name = decodePathBase64(row.Name);
          const data = Buffer.from(`PUBLISHED-${row.Label}`);
          assert.equal(row.FirstError, "");
          if (row.Operation === "replace")
            await publishFile(directory, name, data, 0o600);
          else {
            const destination = directory + path.sep + name;
            await publishNoReplace(destination, data, "byte fixture");
            assert.equal(row.WinnerRejected, true);
            await assert.rejects(
              publishNoReplace(
                destination,
                Buffer.from("LOSER"),
                "byte fixture",
              ),
            );
          }
          assert.deepEqual(
            await inventory(directory),
            row.Tree,
            "exact native names, winner/control bytes and absence of temporary files",
          );
        },
      );
    }
  },
);
