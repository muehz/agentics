import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

for (const [arch, hash] of [
  ["x64", "c8e9822e5ef06f5cfe673ae7c042cefce27a0e185615fd936cce3e4d453d2b6e"],
  ["arm64", "1dba8427c9a47633edfd45d08873a35326e87d3a72bc42db5827f1061979ccbb"],
] as const) {
  test(`Darwin ${arch} manifest preserves compiler artifact bytes and provenance`, () => {
    const bytes = readFileSync(
      new URL(`./vectors/darwin-${arch}.json`, import.meta.url),
    );
    assert.equal(createHash("sha256").update(bytes).digest("hex"), hash);
    const abi = JSON.parse(bytes.toString());
    assert.equal(abi.profile, `darwin-${arch}-le`);
    const provenance = readFileSync(
      new URL(`./vectors/darwin-${arch}.provenance.txt`, import.meta.url),
      "utf8",
    );
    assert.match(
      provenance,
      arch === "arm64" ? /architecture=arm64/ : /architecture=x86_64/,
    );
    assert.match(provenance, /Darwin 24\.6\.0/);
    const sums = readFileSync(
      new URL(`./vectors/darwin-${arch}.SHA256SUMS`, import.meta.url),
      "utf8",
    );
    for (const [artifact, data] of [
      ["abi.json", bytes],
      ["provenance.txt", Buffer.from(provenance)],
      [
        "probe.c",
        readFileSync(
          new URL("./vectors/generate-darwin-abi.c", import.meta.url),
        ),
      ],
    ] as const) {
      assert.ok(
        sums.includes(
          `${createHash("sha256").update(data).digest("hex")}  ${artifact}`,
        ),
      );
    }
    assert.deepEqual(abi.layouts.spawnAttributes, { size: 8, alignment: 8 });
    assert.deepEqual(abi.layouts.spawnFileActions, { size: 8, alignment: 8 });
    assert.deepEqual(abi.layouts.kevent, { size: 32, alignment: 4 });
    assert.equal(abi.symbols.pipe2, false);
    assert.equal(abi.symbols.waitid, true);
  });
}
