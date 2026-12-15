import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { canonicalTmpdir } from "../../compare/testing/tmp.ts";
import test from "node:test";
import { run } from "./packet.ts";
import { fakeIo } from "../testing/fake-io.ts";
import {
  fixtureCases,
  prepareFixtureCase,
  normalizeRoots,
} from "../../packet/fixtures/fixture-repo.ts";
import { child, golden, goldenTree, required, tree } from "./testing/packet.ts";

for (const explicitRepo of [false, true])
  test(`child relative out and old snapshot anchor at repo from nested cwd (explicit repo ${explicitRepo})`, async (t) => {
    const base = fs.mkdtempSync(
      path.join(canonicalTmpdir(), "agentics-cli-relative-"),
    );
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const row = fixtureCases.find(
      (row) => row.name === "controlled-old_skill",
    )!;
    const roots = prepareFixtureCase(base, row);
    fs.cpSync(roots.snapshot, path.join(roots.repo, "snapshot"), {
      recursive: true,
    });
    const cwd = path.join(roots.repo, "nested", "deeper");
    fs.mkdirSync(cwd, { recursive: true });
    const argv = [
      "packet",
      ...required,
      "--configuration",
      "with_skill",
      "--configuration",
      "old_skill",
      "--snapshot",
      "snapshot",
      "--depth",
      "0x2",
      "--",
    ];
    if (explicitRepo) argv.splice(1, 0, "--repo", "../..");
    const result = await child(argv, cwd);
    assert.equal(result.exitCode, 0, result.stderr.toString());
    assert.equal(result.stderr.length, 0);
    const out = path.join(roots.repo, "out");
    assert.deepEqual(
      normalizeRoots(result.stdout, { ...roots, out }),
      fs.readFileSync(path.join(golden, row.name, "stdout.txt")),
    );
    assert.deepEqual(tree(out), goldenTree(row.name));
    assert.equal(fs.existsSync(path.join(cwd, "out")), false);
  });

test("negative: out refusal precedes snapshot refusal and builder errors", async () => {
  const io = fakeIo({ cwd: process.cwd(), env: {} });
  assert.equal(
    await run(
      [
        ...required,
        "--repo",
        process.cwd(),
        "--out",
        "../escape",
        "--configuration",
        "old_skill",
        "--snapshot",
        "../snapshot",
      ],
      io,
    ),
    2,
  );
  assert.equal(
    io.stderrText,
    `evals packet: --out "../escape" resolves outside the repository root ${process.cwd()}: ${path.join(process.cwd(), "../escape")}\n`,
  );
  assert.equal(io.stdoutText, "");
});

test("negative: snapshot path refusal follows successful out resolution", async () => {
  const io = fakeIo({ cwd: process.cwd(), env: {} });
  assert.equal(
    await run(
      [
        ...required,
        "--repo",
        process.cwd(),
        "--configuration",
        "old_skill",
        "--snapshot",
        "../snapshot",
      ],
      io,
    ),
    2,
  );
  assert.equal(
    io.stderrText,
    `evals packet: --snapshot "../snapshot" resolves outside the repository root ${process.cwd()}: ${path.join(process.cwd(), "../snapshot")}\n`,
  );
  assert.equal(io.stdoutText, "");
});
