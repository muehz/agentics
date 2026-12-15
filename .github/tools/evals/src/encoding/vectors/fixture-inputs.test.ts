import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  fixtureTempDir as tmpdir,
  probeRawNames,
} from "../../platform/testing/fs-fixtures.ts";
import { test } from "node:test";
import {
  canonical,
  fingerprint,
  namedPath,
  pathText,
  expandPathText,
  inputTree,
  jsonPaths,
  validateTreeEntries,
} from "./fixture-inputs.ts";

test("semantic source, environment, sibling tree, mode and control changes invalidate a reference", () => {
  const request = {
    source: "source",
    environment: { NAMES: ["a"] },
    tree: [{ name: "repo/input", mode: 0o600, data: "one" }],
    controls: { share: 7 },
  };
  const key = fingerprint(request);
  for (const changed of [
    { ...request, source: "other" },
    { ...request, environment: { NAMES: ["b"] } },
    { ...request, tree: [{ ...request.tree[0]!, data: "two" }] },
    { ...request, tree: [{ ...request.tree[0]!, mode: 0o644 }] },
    { ...request, controls: { share: 3 } },
  ])
    assert.notEqual(fingerprint(changed), key);
  assert.equal(canonical({ z: 1, a: [2, 3] }), canonical({ a: [2, 3], z: 1 }));
  assert.throws(() => canonical({ bad: undefined }));
});

test("declared byte and UTF16 paths relocate while opaque base64 stays exact", () => {
  const first = {
    case: Buffer.from("/first/case"),
    sibling: Buffer.from("/first/snapshot"),
  };
  const second = {
    case: Buffer.from("/second/case"),
    sibling: Buffer.from("/second/snapshot"),
  };
  const raw = Buffer.concat([
    first.case,
    Buffer.from("/raw-"),
    Buffer.from([0xfe]),
  ]);
  const value = {
    path: raw.toString("base64"),
    error: "open /first/snapshot/input: denied",
    opaque: raw.toString("base64"),
  };
  const codec = jsonPaths({ base64: ["path"], text: ["error"] });
  const encoded = codec.encode(value, first);
  const relocated = codec.decode(encoded, second) as typeof value;
  assert.deepEqual(
    Buffer.from(relocated.path, "base64"),
    Buffer.concat([second.case, Buffer.from("/raw-"), Buffer.from([0xfe])]),
  );
  assert.equal(relocated.error, "open /second/snapshot/input: denied");
  assert.equal(relocated.opaque, value.opaque);
  assert.deepEqual(codec.decode(encoded, first), value);
  assert.deepEqual(namedPath("case", Buffer.from([0xfe])), {
    $path: { root: "case", encoding: "bytes", relative: "/g==" },
  });
  const units = [67, 58, 92, 0xdcfe, 92, 120];
  const utf = pathText(units, { case: [67, 58, 92, 0xdcfe] }, "utf16");
  assert.deepEqual(
    expandPathText(utf, { case: [68, 58, 92, 0xd800] }),
    [68, 58, 92, 0xd800, 92, 120],
  );
  assert.throws(() => expandPathText(utf, {}), /root/);
  assert.throws(() => pathText([65536], {}, "utf16"), /UTF16/);
  const quoted = jsonPaths({ text: ["error"] });
  const encodedError = quoted.encode(
    { error: 'refused "C:\\\\old\\\\file"' },
    { case: "C:\\old" },
  );
  assert.deepEqual(quoted.decode(encodedError, { case: "D:\\new" }), {
    error: 'refused "D:\\\\new\\\\file"',
  });
});

test("input summaries retain empty directories, raw names, modes, links and absent roots", async (t) => {
  const base = fs.mkdtempSync(path.join(tmpdir(), "agentics-input-summary-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  fs.mkdirSync(path.join(base, "empty"));
  fs.writeFileSync(path.join(base, "input"), Buffer.from([0, 255, 13, 10]));
  const before = inputTree(base);
  assert.ok(
    before.some(
      (row) =>
        row.kind === "directory" &&
        row.name === Buffer.from("empty").toString("base64"),
    ),
  );
  assert.ok(
    before.some((row) => row.kind === "file" && row.data === "AP8NCg=="),
  );
  assert.deepEqual(inputTree(path.join(base, "absent")), [
    { name: "", kind: "absent" },
  ]);
  if (process.platform !== "win32") {
    const capability = (await probeRawNames(base, [Buffer.from([0xfe])]))[0]!;
    for (const name of [Buffer.from("£"), Buffer.from([0xfe])])
      await t.test(
        `physical summary ${name.toString("hex")}`,
        {
          skip:
            name[0] === 0xfe && capability.file === "EILSEQ"
              ? "volume rejects physical FE file with EILSEQ; portable mode and byte summary runs"
              : false,
        },
        () => {
          const raw = Buffer.concat([Buffer.from(base + "/"), name]);
          fs.writeFileSync(raw, "raw");
          const alias = path.join(base, `alias-${name.toString("hex")}`);
          fs.symlinkSync(name, alias);
          const rows = inputTree(base);
          assert.ok(
            rows.some(
              (row) =>
                row.name === name.toString("base64") && row.kind === "file",
            ),
          );
          assert.ok(
            rows.some(
              (row) =>
                row.kind === "symlink" &&
                row.target === name.toString("base64"),
            ),
          );
          const key = fingerprint(rows);
          fs.chmodSync(raw, 0o400);
          assert.notEqual(fingerprint(inputTree(base)), key);
        },
      );
    fs.symlinkSync(Buffer.from([0xfe]), path.join(base, "raw-target"));
    assert.ok(
      inputTree(base).some(
        (row) => row.kind === "symlink" && row.target === "/g==",
      ),
    );
  }
  fs.rmSync(path.join(base, "input"));
  assert.notEqual(fingerprint(inputTree(base)), fingerprint(before));
});

test("consumed tree summaries reject malformed names, kinds, bytes, modes and parent relationships", () => {
  const root = { name: "", kind: "directory", mode: 0o700 };
  const file = {
    name: Buffer.from("child").toString("base64"),
    kind: "file",
    data: "AP8=",
    mode: 0o600,
  };
  assert.doesNotThrow(() => validateTreeEntries([root, file]));
  for (const rows of [
    [root, { ...file, kind: "device" }],
    [root, { ...file, data: "not-base64" }],
    [root, { ...file, mode: 0o1000 }],
    [root, { ...file, name: Buffer.from("../escape").toString("base64") }],
    [root, { ...file, name: Buffer.from("missing/child").toString("base64") }],
    [root, file, file],
    [root, { ...file, kind: "symlink", target: "Lw==" }],
    [{ name: "", kind: "absent" }, file],
  ])
    assert.throws(() => validateTreeEntries(rows));
});

test(
  "native metadata inputs distinguish a junction from an absolute directory symlink",
  { skip: process.platform !== "win32" },
  (t) => {
    const base = fs.mkdtempSync(path.join(tmpdir(), "agentics-reparse-key-"));
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const target = path.join(base, "target"),
      link = path.join(base, "link");
    fs.mkdirSync(target);
    fs.symlinkSync(target, link, "junction");
    const junction = inputTree(base, { windowsReparseTags: true });
    fs.unlinkSync(link);
    fs.symlinkSync(target, link, "dir");
    const symbolic = inputTree(base, { windowsReparseTags: true });
    assert.notEqual(
      fingerprint(junction),
      fingerprint(symbolic),
      "native kind is a semantic input even when Node mode and raw target match",
    );
    assert.equal(
      junction.find((row) => row.kind === "symlink")?.reparseTag,
      0xa0000003,
    );
    assert.equal(
      symbolic.find((row) => row.kind === "symlink")?.reparseTag,
      0xa000000c,
    );
  },
);
