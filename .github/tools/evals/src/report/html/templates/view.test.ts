import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const copyUrl = new URL("./view.html", import.meta.url);
const copyPath = fileURLToPath(copyUrl);

/**
 * SHA-256 of the viewer template. It is pinned here so the check still holds
 * after the Go copy is gone.
 */
const pinnedDigest =
  "226f0e7998505730e8e574c2bc57b0adc4d37434fe1cca5d7cb1f57db61b6ae5";

function digestOf(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function assertPinnedDigest(name: string, bytes: Uint8Array): void {
  assert.equal(
    digestOf(bytes),
    pinnedDigest,
    `${name} no longer matches the pinned viewer template digest`,
  );
}

test("the copied viewer template exists and has the pinned digest", async () => {
  assertPinnedDigest(copyPath, await readFile(copyUrl));
});

test("the copied viewer template has no carriage return", async () => {
  const bytes = await readFile(copyUrl);
  assert.equal(bytes.includes(0x0d), false);
});

test("the copied viewer template has exactly one well formed script element", async () => {
  const text = (await readFile(copyUrl)).toString("utf8");
  const opens = text.split("<script>").length - 1;
  const closes = text.split("</script>").length - 1;
  assert.equal(opens, 1);
  assert.equal(closes, 1);
  assert.ok(text.indexOf("<script>") < text.indexOf("</script>"));
});

test("negative: a changed byte in a copy fails the digest check and names the file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "view-template-"));
  try {
    const original = await readFile(copyUrl);
    const mutated = Buffer.from(original);
    const index = Math.floor(mutated.length / 2);
    const byte = mutated[index];
    assert.ok(byte !== undefined, "the template is empty");
    mutated[index] = byte ^ 0x01;
    const mutatedPath = join(dir, "view.html");
    await writeFile(mutatedPath, mutated);
    assert.throws(
      () => assertPinnedDigest(mutatedPath, mutated),
      (error: Error) =>
        error.message.includes(mutatedPath) &&
        error.message.includes("no longer matches"),
    );
    assertPinnedDigest("the original", original);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
