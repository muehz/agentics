import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test, after } from "node:test";
import { buildLegacy } from "./legacy.ts";
import { artifactPrompt } from "./artifact-prompt.ts";
import { compareBytes } from "../encoding/text.ts";
import { RUBRIC_FILE } from "./target.ts";
import { prepareFixtureCase } from "./fixtures/fixture-repo.ts";
import {
  fixture,
  goldenCases,
  goldens,
  repoRoot,
  scratch,
  tree,
} from "./testing/legacy.ts";
import { probeRawNames } from "../platform/testing/fs-fixtures.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { runOwnedProcess } from "../testing/owned-process.ts";
import { withAgenticsPrompt } from "./testing/recorded-prompt.ts";

if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}

test(
  "negative: POSIX raw path packet CLI matches Go file bytes, names and stdout",
  {
    skip:
      process.platform === "win32" ? "POSIX filename byte semantics" : false,
  },
  async (t) => {
    const { base, repo, out } = await fixture(t);
    const prefix = Buffer.from(path.join(repo, "skills/docs/references") + "/");
    const requestedNames = [
      Buffer.from([0xfe]),
      Buffer.from([0xff]),
      Buffer.from([0xe2, 0x82]),
      Buffer.from("�"),
      Buffer.from("£"),
    ].map((name) => Buffer.concat([name, Buffer.from(".md")]));
    const rawNested = Buffer.from([0xfe, 0x2d, 0x64, 0x69, 0x72]);
    const capability = await probeRawNames(base, [
      ...requestedNames,
      rawNested,
    ]);
    const names = requestedNames.filter(
      (name) =>
        capability.find((row) => row.name === name.toString("base64"))!.file ===
        "preserved",
    );
    for (const name of requestedNames.filter((name) => !names.includes(name)))
      await t.test(
        `physical packet copy ${name.toString("hex")}`,
        {
          skip: "volume rejects this physical filename with EILSEQ; portable packet copies, raw artifact bytes and invalid-output refusal remain live",
        },
        () => {},
      );
    const guidance: Buffer[] = [
      Buffer.from("# Exact raw filename references\n"),
    ];
    for (const name of names) {
      await fs.writeFile(
        Buffer.concat([prefix, name]),
        Buffer.from(`RAW-${name.toString("hex")}\n`),
      );
      guidance.push(
        Buffer.concat([
          Buffer.from("[raw](references/"),
          name,
          Buffer.from(")\n"),
        ]),
      );
    }
    for (const nested of [
      Buffer.from("£-dir"),
      ...(capability.at(-1)!.directory === "preserved" ? [rawNested] : []),
    ]) {
      await fs.mkdir(Buffer.concat([prefix, nested]));
      await fs.writeFile(
        Buffer.concat([prefix, nested, Buffer.from("/leaf.md")]),
        "RAW-NESTED\n",
      );
      guidance.push(
        Buffer.concat([
          Buffer.from("[nested](references/"),
          nested,
          Buffer.from("/leaf.md)\n"),
        ]),
      );
    }
    if (capability.at(-1)!.directory === "EILSEQ")
      await t.test(
        "physical raw nested packet directory",
        {
          skip: "volume rejects FE directory entries with EILSEQ; portable nested packet directory runs",
        },
        () => {},
      );
    guidance.push(Buffer.from("[alias](references/raw-alias.md)\n"));
    await fs.symlink(
      names[0]!,
      path.join(repo, "skills/docs/references/raw-alias.md"),
    );
    await fs.writeFile(
      path.join(repo, "skills/docs/SKILL.md"),
      Buffer.concat(guidance),
    );
    const argv = [
      "packet",
      "--repo",
      repo,
      "--skill",
      "docs",
      "--scenario",
      "happy",
      "--depth",
      "1",
      "--out",
      out,
    ];
    async function observed(command: string, args: string[]) {
      const result = await runOwnedProcess(command, args, {
        cwd: base,
        timeoutMs: 90_000,
      });
      return {
        exitCode: result.exitCode,
        signal: result.signal,
        stdout: result.stdout,
        stderr: result.stderr,
        timedOut: false,
      };
    }
    async function byteFiles(directory: string): Promise<Map<string, Buffer>> {
      const files = new Map<string, Buffer>();
      const walk = async (current: Buffer, relative = Buffer.alloc(0)) => {
        for (const entry of (
          await fs.readdir(current, { encoding: "buffer", withFileTypes: true })
        ).sort((a, b) => Buffer.compare(a.name, b.name))) {
          const full = Buffer.concat([current, Buffer.from("/"), entry.name]);
          const rel = relative.length
            ? Buffer.concat([relative, Buffer.from("/"), entry.name])
            : entry.name;
          if (entry.isDirectory()) await walk(full, rel);
          else files.set(rel.toString("hex"), await fs.readFile(full));
        }
      };
      await walk(Buffer.from(directory));
      return files;
    }
    const nestedDirs = [
      Buffer.from("£-dir"),
      ...(capability.at(-1)!.directory === "preserved" ? [rawNested] : []),
    ];
    const bodyPaths: Buffer[] = [
      Buffer.from(".github/evals/skills/docs.md"),
      Buffer.from("_eval/bank.md"),
      Buffer.from("_eval/rubric.md"),
      Buffer.from("skills/docs/SKILL.md"),
      Buffer.from("skills/docs/references/raw-alias.md"),
      ...names.map((name) =>
        Buffer.concat([Buffer.from("skills/docs/references/"), name]),
      ),
      ...nestedDirs.map((nested) =>
        Buffer.concat([
          Buffer.from("skills/docs/references/"),
          nested,
          Buffer.from("/leaf.md"),
        ]),
      ),
      Buffer.from(RUBRIC_FILE),
      Buffer.from("skills/forge/references/evals/skill-eval-runner-prompt.md"),
    ].sort(Buffer.compare);
    const expectedStdout = Buffer.concat([
      Buffer.from("prompt.md\n"),
      ...bodyPaths.map((item) => Buffer.concat([item, Buffer.from("\n")])),
      Buffer.from(`packet: ${out} (${bodyPaths.length + 1} files)\n`),
    ]);
    await fs.rm(out, { recursive: true, force: true });
    const actual = await observed(process.execPath, [
      path.join(repoRoot, ".github/tools/src/evals/cli/main.ts"),
      ...argv,
    ]);
    assert.deepEqual(
      actual,
      {
        exitCode: 0,
        signal: null,
        stdout: expectedStdout,
        stderr: Buffer.alloc(0),
        timedOut: false,
      },
      "raw stdout and CLI result must preserve physical filename bytes and grader input aliases",
    );
    const outFiles = await byteFiles(out);
    assert.deepEqual(
      [...outFiles.keys()].sort(),
      [Buffer.from("prompt.md"), ...bodyPaths]
        .map((item) => item.toString("hex"))
        .sort(),
    );
    for (const name of names)
      assert.deepEqual(
        outFiles.get(
          Buffer.concat([
            Buffer.from("skills/docs/references/"),
            name,
          ]).toString("hex"),
        ),
        Buffer.from(`RAW-${name.toString("hex")}\n`),
      );
    for (const nested of nestedDirs)
      assert.deepEqual(
        outFiles.get(
          Buffer.concat([
            Buffer.from("skills/docs/references/"),
            nested,
            Buffer.from("/leaf.md"),
          ]).toString("hex"),
        ),
        Buffer.from("RAW-NESTED\n"),
      );
    assert.deepEqual(
      outFiles.get(
        Buffer.from("skills/docs/references/raw-alias.md").toString("hex"),
      ),
      Buffer.from(`RAW-${names[0]!.toString("hex")}\n`),
    );
    assert.deepEqual(
      outFiles.get(Buffer.from("_eval/bank.md").toString("hex")),
      outFiles.get(Buffer.from(".github/evals/skills/docs.md").toString("hex")),
    );
    assert.deepEqual(
      outFiles.get(Buffer.from("_eval/rubric.md").toString("hex")),
      outFiles.get(Buffer.from(RUBRIC_FILE).toString("hex")),
    );
    const refused = capability.filter((row) => row.file === "EILSEQ");
    if (refused.length) {
      const outputs = refused.map((row) =>
        Buffer.concat([
          Buffer.from(base + "/refused-output-"),
          Buffer.from(row.name, "base64"),
        ]),
      );
      const before = await byteFiles(base);
      for (let i = 0; i < outputs.length; i++)
        await t.test(
          `native invalid-output refusal ${refused[i]!.name}`,
          async () => {
            const expectedError = Buffer.concat([
              Buffer.from("mkdir "),
              outputs[i]!,
              Buffer.from(": illegal byte sequence"),
            ]);
            await assert.rejects(
              buildLegacy(
                repo,
                "docs",
                "happy",
                decodeByteString(outputs[i]!),
                1,
                artifactPrompt,
              ),
              (error) =>
                error instanceof Error &&
                Buffer.from(encodeByteString(error.message)).equals(
                  expectedError,
                ),
            );
            assert.deepEqual(await byteFiles(base), before);
          },
        );
    }
  },
);

for (const row of goldenCases.slice(0, 2)) {
  test(`${row.exit ? "negative: " : ""}legacy Go golden ${row.name}`, async (t) => {
    const roots = prepareFixtureCase(await scratch(t), row);
    const expected = await fs.readFile(
      path.join(goldens, row.name, "stdout.txt"),
      "utf8",
    );
    const expectedTree = await tree(path.join(goldens, row.name, "tree"));
    const run = () =>
      buildLegacy(
        roots.repo,
        row.skill,
        row.scenario,
        roots.out,
        "depth" in row ? row.depth : 2,
        artifactPrompt,
      );
    if (row.exit) {
      const message = expected
        .split("evals packet: ")[1]!
        .trimEnd()
        .replaceAll("<OUT>", roots.out)
        .replaceAll("evals/skills/", ".github/evals/skills/");
      await assert.rejects(run(), { message });
    } else {
      const files = await run();
      const [prompt, ...paths] = expected
        .split("\n")
        .filter((line) => line && !line.startsWith("packet: "));
      const expectedFiles = [
        "_eval/bank.md",
        "_eval/rubric.md",
        ...paths.map((p) =>
          p.replaceAll("evals/skills/", ".github/evals/skills/"),
        ),
      ].sort(compareBytes);
      assert.deepEqual(files, [prompt, ...expectedFiles]);
      assert.equal(files[0], "prompt.md");
      assert.deepEqual(files.slice(1), files.slice(1).sort(compareBytes));
      if (expectedTree["prompt.md"])
        expectedTree["prompt.md"] = Buffer.from(
          withAgenticsPrompt(expectedTree["prompt.md"])
            .toString("latin1")
            .replaceAll("evals/skills/", ".github/evals/skills/"),
          "latin1",
        );
      const legacyBank = `evals/skills/${row.skill}.md`;
      const movedBank = `.github/evals/skills/${row.skill}.md`;
      if (expectedTree[legacyBank]) {
        expectedTree[movedBank] = expectedTree[legacyBank];
        delete expectedTree[legacyBank];
      }
      expectedTree["_eval/bank.md"] = expectedTree[movedBank]!;
      expectedTree["_eval/rubric.md"] = expectedTree[RUBRIC_FILE]!;
    }
    assert.deepEqual(await tree(roots.out), expectedTree);
    if (!row.exit && process.platform !== "win32") {
      for (const file of Object.keys(await tree(roots.out))) {
        assert.equal(
          (await fs.stat(path.join(roots.out, file))).mode & 0o777,
          0o600,
          file,
        );
        assert.equal(
          (await fs.stat(path.dirname(path.join(roots.out, file)))).mode &
            0o777,
          0o755,
          file,
        );
      }
    }
  });
}
