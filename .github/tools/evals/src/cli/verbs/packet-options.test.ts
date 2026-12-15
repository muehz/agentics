import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { run } from "./packet.ts";
import { fakeIo } from "../testing/fake-io.ts";
import { cases, required, usage } from "./testing/packet.ts";

for (const [name, argv, message] of cases)
  test(`negative: ${name}`, async () => {
    const io = fakeIo({ cwd: process.cwd(), env: {} });
    assert.equal(await run(argv, io), 2);
    assert.equal(io.stderrText, `evals packet: ${message}\n`);
    assert.equal(io.stdoutText, "");
  });

test("all four packet help spellings print exact seven-flag usage", async () => {
  for (const flag of ["-h", "--h", "-help", "--help"]) {
    const io = fakeIo({ cwd: process.cwd(), env: {} });
    assert.equal(await run([flag], io), 0);
    assert.equal(io.stdoutText, usage);
    assert.equal(io.stderrText, "");
  }
});

for (const [argv, message] of [
  [["--unknown"], "flag provided but not defined: -unknown"],
  [["--skill"], "flag needs an argument: -skill"],
  [
    ["--configuration", "bad", "--depth", "wat"],
    'invalid value "wat" for flag -depth: parse error',
  ],
  [
    ["--depth", "9223372036854775808"],
    'invalid value "9223372036854775808" for flag -depth: value out of range',
  ],
] as [string[], string][])
  test(`negative: parser ${message}`, async () => {
    const io = fakeIo({ cwd: process.cwd(), env: {} });
    assert.equal(await run(argv, io), 2);
    assert.equal(io.stderrText, message + "\n" + usage);
    assert.equal(io.stdoutText, "");
  });

test("negative: no enclosing checkout follows valid signed and base0 depths", async (t) => {
  const cwd = fs.mkdtempSync(path.join(tmpdir(), "agentics-cli-empty-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  for (const depth of [
    "+1",
    "0x2",
    "0b10",
    "02",
    "9_007_199_254_740_993",
    "9223372036854775807",
  ]) {
    const io = fakeIo({ cwd, env: {} });
    assert.equal(await run([...required, "--depth", depth], io), 2);
    assert.equal(
      io.stderrText,
      "evals packet: no agentics checkout found above the working directory (missing .claude-plugin/plugin.json); pass --repo\n",
    );
    assert.equal(io.stdoutText, "");
  }
});
