import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {
  createFixtureTree,
  fixtureTempDir as tmpdir,
  isSymlinkCapabilityError,
  type FixtureEntry,
} from "../platform/testing/fs-fixtures.ts";
import { test } from "node:test";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { openRoot } from "./root.ts";
import { readFileBounded } from "./read.ts";
import { publishFile, publishNoReplace } from "./publication.ts";

type TreeEntry = { Name: string; Data: string; Directory: boolean };
type ReadRow = { Name: Buffer; Data?: Buffer; Error?: string };
type PublicationRow = {
  Label: string;
  Operation: "replace" | "no-replace";
  Directory: Buffer;
  Name: Buffer;
  Tree: TreeEntry[];
};

const fixturePath = (name: string) => Buffer.from(encodeByteString(name));

const treeFile = (name: Buffer, data: string): TreeEntry => ({
  Name: name.toString("base64"),
  Data: Buffer.from(data).toString("base64"),
  Directory: false,
});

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

test(
  "negative: native Windows filename bytes preserve WTF-8 reads and default publication",
  {
    skip:
      process.platform !== "win32" ? "native Windows WTF-8 filesystem" : false,
  },
  async (t) => {
    const base = await fs.mkdtemp(
      path.join(tmpdir(), "agentics-filename-bytes-"),
    );
    t.after(() => fs.rm(base, { recursive: true, force: true }));
    const raw = Buffer.from("edb3be", "hex"),
      replacement = Buffer.from("\ufffd"),
      rawName = Buffer.concat([raw, Buffer.from(".md")]),
      invalidName = Buffer.concat([
        Buffer.from("fe", "hex"),
        Buffer.from(".md"),
      ]),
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
      file(
        Buffer.concat([parent, Buffer.from("/leaf")]),
        "RAW-PARENT-SENTINEL",
      ),
    ]);
    let aliasUnavailable: string | false = false;
    try {
      await createFixtureTree(path.join(base, "fixture"), [
        { kind: "symlink", name: Buffer.from("alias"), target: rawName },
      ]);
    } catch (error) {
      if (!isSymlinkCapabilityError(error)) throw error;
      aliasUnavailable = error.message;
    }
    if (aliasUnavailable === false)
      assert.deepEqual(
        await fs.readlink(path.join(base, "fixture", "alias"), {
          encoding: "buffer",
        }),
        rawName,
      );
    const rawRootPath = Buffer.concat([
      Buffer.from(base + path.sep + "raw-root-"),
      raw,
    ]);
    await createFixtureTree(rawRootPath, [
      file(Buffer.from("input"), "RAW-ROOT-SENTINEL"),
    ]);
    const labels = [
      "wtf8",
      "invalid-fe",
      "replacement",
      "raw-parent",
      "raw-output-root",
    ] as const;
    const publications: PublicationRow[] = [];
    for (const [index, label] of labels.entries())
      for (const operation of ["replace", "no-replace"] as const) {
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
        if (label === "replacement")
          entries.push(entry(rawName, "WTF8-CONTROL"));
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
        const targetDirectory =
          label === "raw-parent"
            ? Buffer.concat([top, Buffer.from("\\"), parent])
            : top;
        const targetName =
          label === "wtf8"
            ? rawName
            : label === "invalid-fe"
              ? invalidName
              : label === "replacement"
                ? replacementName
                : Buffer.from("leaf.md");
        const published = `PUBLISHED-${label}`;
        const tree: TreeEntry[] = [
          treeFile(Buffer.from("control"), "UNCHANGED-CONTROL"),
          ...(label === "wtf8"
            ? [
                treeFile(rawName, published),
                treeFile(replacementName, "REPLACEMENT-CONTROL"),
              ]
            : label === "invalid-fe"
              ? [treeFile(replacementName, published)]
              : label === "replacement"
                ? [
                    treeFile(rawName, "WTF8-CONTROL"),
                    treeFile(replacementName, published),
                  ]
                : [treeFile(Buffer.from("leaf.md"), published)]),
        ];
        publications.push({
          Label: label,
          Operation: operation,
          Directory: targetDirectory,
          Name: targetName,
          Tree: tree,
        });
      }
    const reads: ReadRow[] = [
      { Name: rawName, Data: Buffer.from("WTF8-SENTINEL") },
      { Name: invalidName, Data: Buffer.from("REPLACEMENT-SENTINEL") },
      { Name: replacementName, Data: Buffer.from("REPLACEMENT-SENTINEL") },
      {
        Name: Buffer.concat([parent, Buffer.from("/leaf")]),
        Data: Buffer.from("RAW-PARENT-SENTINEL"),
      },
      {
        Name: Buffer.from("safe\0suffix"),
        Error: "openat safe\0suffix: invalid argument",
      },
      { Name: Buffer.from("alias"), Data: Buffer.from("WTF8-SENTINEL") },
    ];
    const root = await openRoot(path.join(base, "fixture"));
    t.after(() => root.close());
    for (const row of reads) {
      const name = decodeByteString(row.Name);
      await t.test(
        `negative: Root.open preserves ${row.Name.toString("hex")}`,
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
            assert.deepEqual(await readFileBounded(root, name, 4096), row.Data);
        },
      );
    }
    await t.test(
      "negative: valid-parent enumeration preserves WTF8 versus replacement names",
      async () => {
        const entries = await root.readDir(".");
        const expectedEntries = [
          ...(aliasUnavailable === false ? [Buffer.from("alias")] : []),
          parent,
          Buffer.from("safe"),
          rawName,
          replacementName,
        ].map((entry) => entry.toString("base64"));
        assert.deepEqual(
          entries.map((entry) =>
            Buffer.from(encodeByteString(entry.name)).toString("base64"),
          ),
          expectedEntries,
        );
      },
    );
    await t.test(
      "negative: readlink preserves a native WTF8 target",
      { skip: aliasUnavailable },
      async () => {
        assert.deepEqual(
          Buffer.from(encodeByteString(await root.readlink("alias"))),
          rawName,
        );
      },
    );
    await t.test(
      "negative: a raw WTF8 output root opens its actual native directory",
      async () => {
        const rawRoot = await openRoot(decodeByteString(rawRootPath));
        try {
          assert.deepEqual(
            await readFileBounded(rawRoot, "input", 4096),
            Buffer.from("RAW-ROOT-SENTINEL"),
          );
        } finally {
          await rawRoot.close();
        }
      },
    );
    for (const row of publications) {
      await t.test(
        `negative: default ${row.Operation} preserves ${row.Label} physical names and cleanup`,
        async () => {
          const directory = decodeByteString(row.Directory),
            name = decodeByteString(row.Name);
          const data = Buffer.from(`PUBLISHED-${row.Label}`);
          if (row.Operation === "replace")
            await publishFile(directory, name, data, 0o600);
          else {
            const destination = directory + path.sep + name;
            await publishNoReplace(destination, data, "byte fixture");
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
