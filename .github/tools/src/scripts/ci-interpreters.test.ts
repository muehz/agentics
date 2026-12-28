// Exercise the Go vector tests with the job environment, including runners missing a shell.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const GO = path.resolve(import.meta.dirname, "../../../../hooks/go");
const VECTORS = [
  ["sh", "TestPOSIXLiteralVectors/sh"],
  ["bash", "TestPOSIXLiteralVectors/bash"],
  ["pwsh", "TestPwshLiteralVectors"],
] as const;

function assertRequiredFailures(output: string): void {
  for (const [name, suite] of VECTORS) {
    assert.ok(
      output.includes(
        `${name} required by AGX_REQUIRED_INTERPRETERS is absent`,
      ) && output.includes(`--- FAIL: ${suite} (`),
      `go-suite Ubuntu tests missing required interpreter ${name}\n${output}`,
    );
  }
}

test("Go literal vectors honor the job's interpreter requirements", async (t) => {
  // Compile before hiding PATH so toolchain discovery cannot explain a failure.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agx-vectors-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binary = path.join(dir, "vectors.test.exe");
  const build = spawnSync(
    "go",
    ["test", "-c", "-o", binary, "./internal/shellwords"],
    { cwd: GO, encoding: "utf8" },
  );
  assert.ifError(build.error);
  assert.equal(build.status, 0, build.stdout + build.stderr);

  function runVectors(required: string, searchPath: string, expected: number) {
    const result = spawnSync(
      binary,
      ["-test.v", "-test.run=^Test(POSIX|Pwsh)LiteralVectors$"],
      {
        cwd: dir,
        env: {
          ...process.env,
          AGX_REQUIRED_INTERPRETERS: required,
          PATH: searchPath,
        },
        encoding: "utf8",
      },
    );
    assert.ifError(result.error);
    assert.equal(result.status, expected, result.stdout + result.stderr);
    return result.stdout;
  }

  await t.test("missing required interpreters fail their own suites", () => {
    assertRequiredFailures(runVectors("sh,bash,pwsh", dir, 1));
  });

  await t.test("dropping pwsh hides a skip behind the POSIX failures", () => {
    const output = runVectors("sh,bash", dir, 1);
    assert.match(output, /optional interpreter pwsh is absent from PATH/);
    assert.throws(
      () => assertRequiredFailures(output),
      /go-suite Ubuntu tests missing required interpreter pwsh/,
    );
  });

  await t.test("missing optional interpreters report explicit skips", () => {
    const output = runVectors("", dir, 0);
    for (const [name, suite] of VECTORS) {
      assert.ok(output.includes(`--- SKIP: ${suite} (`), output);
      assert.ok(
        output.includes(`optional interpreter ${name} is absent from PATH`),
        output,
      );
    }
  });

  const required = process.env.AGX_REQUIRED_INTERPRETERS ?? "";
  const output = runVectors(required, process.env.PATH ?? "", 0);
  for (const [name, suite] of VECTORS) {
    await t.test(`${name} runs the literal vector fixtures`, (t) => {
      if (output.includes(`--- SKIP: ${suite} (`)) {
        const reason = `optional interpreter ${name} is absent from PATH`;
        assert.ok(
          !required
            .split(",")
            .map((s) => s.trim())
            .includes(name),
          output,
        );
        assert.ok(output.includes(reason), output);
        return t.skip(reason);
      }
      // A passing parent alone can mask a skipped or unselected subtest.
      for (const fixture of ["empty", "boundaries"]) {
        assert.ok(output.includes(`--- PASS: ${suite}/${fixture} (`), output);
      }
    });
  }
});
