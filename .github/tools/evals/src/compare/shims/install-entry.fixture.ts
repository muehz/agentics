import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const sha = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
const expectedNode = process.env.AGENTICS_INSTALL_EXPECTED_NODE;
if (
  process.argv[2] === "--owned-node-path-control" ||
  expectedNode !== undefined
) {
  assert.ok(
    typeof expectedNode === "string" && expectedNode.length > 0,
    "copied node parent expectation required",
  );
  assert.equal(
    process.execPath,
    expectedNode,
    "copied node executable must match parent expectation",
  );
}
if (process.argv[2] === "--owned-node-path-control") {
  assert.equal(process.argv.length, 4);
  const { installShim } = await import("./install.ts");
  const installed = await installShim({
    dir: process.argv[3]!,
    lane: "codex",
    entry: fileURLToPath(import.meta.url),
    env: process.env,
  });
  const exe = join(
    installed.binDir,
    process.platform === "win32" ? "codex.exe" : "codex",
  );
  // Refuse to launch any host CLI when the inert installer has not created a wrapper.
  readFileSync(exe);
  const result = spawnSync(exe, ["exit6", "", "node path literal"], {
    env: { ...installed.env, Alpha_Mixed: "1" },
    input: Buffer.from([0, 255, 13, 10]),
    timeout: 10000,
    windowsHide: true,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null);
  assert.equal(result.status, 6);
  const parsed = JSON.parse(result.stdout.subarray(4).toString());
  assert.deepEqual(parsed.argv, ["codex", "exit6", "", "node path literal"]);
  assert.equal(parsed.inputSha256, sha(Buffer.from([0, 255, 13, 10])));
  process.stdout.write("quoted node control passed\n");
} else {
  const [lane, mode] = process.argv.slice(2);
  assert.ok(["claude", "codex", "copilot"].includes(lane!));
  assert.ok(["exit6", "exit9"].includes(mode!));
  const input = readFileSync(0);
  const output = {
    argv: process.argv.slice(2),
    inputSha256: sha(input),
    alpha: process.env.Alpha_Mixed,
    alphaNames: Object.keys(process.env).filter(
      (n) => n.toUpperCase() === "ALPHA_MIXED",
    ),
    path: process.env.PATH,
  };
  process.stdout.write(
    Buffer.concat([
      Buffer.from([0, 255, 13, 10]),
      Buffer.from(JSON.stringify(output)),
    ]),
  );
  process.stderr.write(Buffer.from([101, 114, 114, 13, 10]));
  process.exitCode = mode === "exit6" ? 6 : 9;
}
