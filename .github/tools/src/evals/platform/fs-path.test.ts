import { strict as assert } from "node:assert";
import { test } from "node:test";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import {
  fromWindowsPathUnits,
  isWindowsPathUnits,
  nodeFsPath,
  windowsPathUnits,
} from "./fs-path.ts";

test("native filesystem paths preserve POSIX bytes and normalize Windows WTF-8", () => {
  const cases: { bytes: number[]; units: number[]; windows: number[] }[] = [
    {
      bytes: [0x61, 0, 0x62],
      units: [0x61, 0, 0x62],
      windows: [0x61, 0, 0x62],
    },
    { bytes: [0xfe], units: [0xfffd], windows: [0xef, 0xbf, 0xbd] },
    { bytes: [0xff], units: [0xfffd], windows: [0xef, 0xbf, 0xbd] },
    {
      bytes: [0xe2, 0x82],
      units: [0xfffd, 0xfffd],
      windows: [0xef, 0xbf, 0xbd, 0xef, 0xbf, 0xbd],
    },
    { bytes: [0xed, 0xb3, 0xbe], units: [0xdcfe], windows: [0xed, 0xb3, 0xbe] },
    { bytes: [0xed, 0xa0, 0x80], units: [0xd800], windows: [0xed, 0xa0, 0x80] },
    {
      bytes: [0xf0, 0x9f, 0x98, 0x80],
      units: [0xd83d, 0xde00],
      windows: [0xf0, 0x9f, 0x98, 0x80],
    },
    {
      bytes: [0xed, 0xa0, 0xbd, 0xed, 0xb8, 0x80],
      units: [0xd83d, 0xde00],
      windows: [0xf0, 0x9f, 0x98, 0x80],
    },
    { bytes: [0xef, 0xbf, 0xbd], units: [0xfffd], windows: [0xef, 0xbf, 0xbd] },
  ];
  const nativeBytes = (value: string | Buffer) =>
    Buffer.isBuffer(value) ? value : Buffer.from(value);
  for (const row of cases) {
    const name = decodeByteString(Uint8Array.from(row.bytes));
    assert.deepEqual([...nativeBytes(nodeFsPath(name, "linux"))], row.bytes);
    assert.deepEqual(windowsPathUnits(name), row.units);
    assert.deepEqual(
      [...encodeByteString(fromWindowsPathUnits(row.units))],
      row.windows,
    );
    assert.deepEqual([...nativeBytes(nodeFsPath(name, "win32"))], row.windows);
  }
});

test("native filesystem paths retain strings only when Node encodes the required bytes", () => {
  for (const platform of ["linux", "win32"] as const) {
    for (const name of ["ordinary", "é/😀", "�", "a\0suffix"])
      assert.equal(nodeFsPath(name, platform), name);
    assert.ok(
      Buffer.isBuffer(
        nodeFsPath(decodeByteString(Buffer.from([0xed, 0xb3, 0xbe])), platform),
      ),
    );
  }
});

test("Windows native unit transport rejects malformed and sparse arrays", () => {
  const sparse: unknown[] = [];
  sparse.length = 1;
  for (const value of [
    null,
    "name",
    {},
    [0, -1],
    [65536],
    [1.5],
    [NaN],
    [Infinity],
    ["65"],
    sparse,
  ])
    assert.equal(isWindowsPathUnits(value), false);
  for (const value of [[], [0, 0xffff], [0xd800, 0xdc00]])
    assert.equal(isWindowsPathUnits(value), true);
  assert.throws(
    () => fromWindowsPathUnits([65536]),
    /invalid Windows path units/,
  );
  assert.deepEqual(
    windowsPathUnits(fromWindowsPathUnits([0xd800, 0x61, 0xdcfe, 0])),
    [0xd800, 0x61, 0xdcfe, 0],
  );
});

test("surrogate-free BMP and long paths match canonical UTF-16/UTF-8 round-trip", () => {
  const longBmp = "é/αβγ/中文/".repeat(600) + "\u0000\ufffd\ufeff";
  for (const name of [
    "",
    "a/b/c",
    "\ufeffbom",
    "é/αβγ/中文/\0/\ufffd",
    longBmp,
  ]) {
    const units = windowsPathUnits(name);
    assert.equal(units.length, name.length);
    for (let i = 0; i < name.length; i++) {
      assert.equal(units[i], name.charCodeAt(i));
    }
    assert.equal(fromWindowsPathUnits(units), name);
    assert.equal(nodeFsPath(name, "win32"), name);
    assert.equal(nodeFsPath(name, "linux"), name);
  }
});
