import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { main } from "./main.ts";
import { registry, type Registry } from "./registry.ts";
import { usageText, isHelpArg } from "./usage.ts";
import { fakeIo } from "./testing/fake-io.ts";
import { baselineUsage } from "./verbs/baseline.ts";

const makeIo = () => fakeIo({ cwd: process.cwd(), env: {} });

test("usage bytes match the captured CLI output and all top-level help spellings", async () => {
  const expectedUsage = readFileSync(
    new URL("./testing/fixtures/usage.txt", import.meta.url),
  );
  assert.deepEqual(Buffer.from(usageText, "utf8"), expectedUsage);
  const empty = makeIo();
  assert.equal(await main([], empty), 2);
  assert.equal(empty.stderrText, `${usageText}\n`);
  assert.equal(empty.stdoutText, "");
  for (const arg of ["-h", "-help", "--h", "--help"]) {
    assert.equal(isHelpArg(arg), true);
    const io = makeIo();
    assert.equal(await main([arg, "ignored"], io), 0);
    assert.equal(io.stdoutText, `${usageText}\n`);
    assert.equal(io.stderrText, "");
  }
  assert.equal(isHelpArg("--help=true"), false);
});

test("dispatch is lazy and preserves registered and legacy arguments", async () => {
  const calls: Array<[string, string[]]> = [];
  const injected: Registry = Object.fromEntries(
    ["digest", "run"].map((name) => [
      name,
      async () => {
        calls.push([`load:${name}`, []]);
        return {
          run: async (argv: string[]) => {
            calls.push([name, argv]);
            return 7;
          },
        };
      },
    ]),
  );
  assert.equal(await main(["digest", "--skill", "x"], makeIo(), injected), 7);
  assert.deepEqual(calls, [
    ["load:digest", []],
    ["digest", ["--skill", "x"]],
  ]);
  calls.length = 0;
  assert.equal(await main(["--packet", "p"], makeIo(), injected), 7);
  assert.deepEqual(calls, [
    ["load:run", []],
    ["run", ["--packet", "p"]],
  ]);
});

test("unknown verbs use Go quoting and do not dispatch prototype members", async () => {
  for (const name of ["bogus", "toString", 'bad"\n', "corpus"]) {
    const io = makeIo();
    assert.equal(await main([name], io), 2);
    const quoted = name === 'bad"\n' ? '"bad\\"\\n"' : `"${name}"`;
    assert.equal(
      io.stderrText,
      `evals: unknown verb ${quoted}\n${usageText}\n`,
    );
    assert.equal(io.stdoutText, "");
  }
});

test("the real registry loads no stubs and twenty-one implemented verbs", async () => {
  assert.equal(Object.keys(registry).length, 21);
  for (const name of [
    "audit",
    "digest",
    "settings",
    "check",
    "quality",
    "stamps",
    "proof",
    "packet",
    "aggregate",
    "decide",
    "stamp",
    "report",
    "view",
    "run",
    "workspace",
    "cycle",
    "dispatch",
    "observe",
    "trigger",
    "queue",
  ]) {
    const io = makeIo();
    assert.equal(await main([name, "--help"], io), 0);
    assert.match(io.stdoutText, new RegExp(`Usage of evals ${name}:`));
    assert.equal(io.stderrText, "");
  }
  // Go's baseline verb prints its own usage text, not the flag defaults.
  const baseline = makeIo();
  assert.equal(await main(["baseline", "--help"], baseline), 0);
  assert.equal(baseline.stdoutText, `${baselineUsage}\n`);
  assert.equal(baseline.stderrText, "");
});

test("all workspace help spellings describe bank selection without opening a run", async () => {
  for (const flag of ["-h", "--h", "-help", "--help"]) {
    const io = makeIo();
    assert.equal(await main(["workspace", flag], io), 0, io.stderrText);
    assert.match(io.stdoutText, /Usage of evals workspace:/);
    assert.ok(io.stdoutText.includes("evals/workspace/<skill>.md"));
    assert.doesNotMatch(io.stdoutText, /-progress|-sub-scenario-chunk-size/);
    assert.equal(io.stderrText, "");
  }
});

test("verb exceptions become a failing diagnostic", async () => {
  const io = makeIo();
  assert.equal(
    await main(["broken"], io, {
      broken: async () => {
        throw new Error("broken loader");
      },
    }),
    1,
  );
  assert.equal(io.stderrText, "evals: broken loader\n");
});

test("main.ts propagates the dispatch exit code", () => {
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("./main.ts", import.meta.url))],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 2, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, `${usageText}\n`);
});
