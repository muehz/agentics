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
import { expectedCli, expectedJson } from "../testing/binary-expectations.ts";
import { runOwnedProcess } from "../testing/owned-process.ts";
import { inputTree, jsonPaths } from "../encoding/vectors/fixture-inputs.ts";
import {
  legacyRecordedInputTree,
  withAgenticsPrompt,
  withMovedEvalTree,
  withPagingTree,
} from "./testing/recorded-prompt.ts";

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
    const byteTree = async (directory: string) => inputTree(directory);
    const reference = await expectedCli({
      id: "packet/legacy-raw-cli",
      base,
      args: argv,
      input: { skill: "docs", scenario: "happy", depth: 1, capability },
      trees: {
        repo: legacyRecordedInputTree(inputTree(repo)),
        output: inputTree(out),
      },
      outputTrees: { output: out },
      exits: [0],
      streamPaths: { stdout: true, stderr: true },
    });
    const expected = reference.result;

    assert.equal(expected.exitCode, 0, expected.stderr.toString());
    assert.deepEqual(expected.stderr, Buffer.alloc(0));
    const rawLine = Buffer.concat([
      Buffer.from("skills/docs/references/"),
      names[0]!,
      Buffer.from("\n"),
    ]);
    assert.equal(
      expected.stdout.includes(rawLine),
      true,
      "Go must copy the exact first supported filename",
    );
    // The recorded Go tree predates the paging paragraph and .github/evals/.
    const expectedTree = withMovedEvalTree(
      withPagingTree(reference.effects.output!),
    );
    for (const name of names)
      assert.equal(
        expectedTree.some((entry) =>
          Buffer.from(entry.name, "base64").equals(
            Buffer.concat([Buffer.from("skills/docs/references/"), name]),
          ),
        ),
        true,
      );
    const base64Name = (name: string) => Buffer.from(name).toString("base64");
    const graderInputs = Object.entries({
      "_eval/bank.md": ".github/evals/skills/docs.md",
      "_eval/rubric.md": RUBRIC_FILE,
    }).map(([alias, original]) => {
      const entry = expectedTree.find(
        (file) => file.name === base64Name(original),
      );
      assert.ok(entry?.kind === "file", original);
      return { ...entry, name: base64Name(alias) };
    });
    const evalInsertAt = expectedTree.findIndex(
      (entry) =>
        entry.name !== "" &&
        Buffer.compare(
          Buffer.from(entry.name, "base64"),
          Buffer.from("_eval"),
        ) > 0,
    );
    expectedTree.splice(
      evalInsertAt < 0 ? expectedTree.length : evalInsertAt,
      0,
      { ...expectedTree[0]!, name: base64Name("_eval") },
      ...graderInputs,
    );
    const stdoutLines = expected.stdout.toString("latin1").split("\n");
    const trailing = stdoutLines.at(-1) === "" ? stdoutLines.pop() : undefined;
    const summaryLine = stdoutLines.pop()!;
    const [promptLine, ...bodyLines] = stdoutLines;
    const stdout = Buffer.from(
      [
        promptLine,
        ...[
          "_eval/bank.md",
          "_eval/rubric.md",
          ...bodyLines.map((line) =>
            line.replaceAll("evals/skills/", ".github/evals/skills/"),
          ),
        ].sort(compareBytes),
        summaryLine.replace(
          /\((\d+) files\)$/,
          (_, count) => `(${Number(count) + 2} files)`,
        ),
        ...(trailing !== undefined ? [""] : []),
      ].join("\n"),
      "latin1",
    );
    await fs.rm(out, { recursive: true, force: true });
    const actual = await observed(process.execPath, [
      path.join(repoRoot, "src/cli/main.ts"),
      ...argv,
    ]);
    assert.deepEqual(
      actual,
      { ...expected, stdout },
      "raw stdout and CLI result must match Go with the grader input aliases",
    );
    assert.deepEqual(
      await byteTree(out),
      expectedTree,
      "packet tree must preserve physical filename bytes and each distinct payload",
    );
    const refused = capability.filter((row) => row.file === "EILSEQ");
    if (refused.length) {
      const outputs = refused.map((row) =>
        Buffer.concat([
          Buffer.from(base + "/refused-output-"),
          Buffer.from(row.name, "base64"),
        ]).toString("base64"),
      );
      const input = { Repo: repo, Outputs: outputs };
      const expected = await expectedJson<string[]>({
        id: "packet/legacy-raw-output-refusal",
        base,
        input: jsonPaths({ text: ["Repo"], base64: ["Outputs.*"] }).encode(
          input,
          { case: base },
        ),
        trees: { repo: legacyRecordedInputTree(inputTree(repo)) },
        controls: { capability },
        paths: { base64: ["*"] },
      });
      const before = inputTree(base);
      for (let i = 0; i < outputs.length; i++)
        await t.test(
          `native invalid-output refusal ${refused[i]!.name}`,
          async () => {
            await assert.rejects(
              buildLegacy(
                repo,
                "docs",
                "happy",
                decodeByteString(Buffer.from(outputs[i]!, "base64")),
                1,
                artifactPrompt,
              ),
              (error) =>
                error instanceof Error &&
                Buffer.from(encodeByteString(error.message)).equals(
                  Buffer.from(expected[i]!, "base64"),
                ),
            );
            assert.deepEqual(inputTree(base), before);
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
