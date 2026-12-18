import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test, after } from "node:test";
import { buildLegacy } from "./legacy.ts";
import { artifactPrompt } from "./artifact-prompt.ts";
import { RUBRIC_FILE } from "./target.ts";
import { writeFixture } from "./fixtures/fixture-repo.ts";
import { bounded, fixture, repoRoot, scratch, tree } from "./testing/legacy.ts";
import { compareBytes } from "../encoding/text.ts";
import { runCli } from "../testing/run-cli.ts";
import { agenticsCheckout } from "../testing/agentics.ts";

if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}

test(
  "negative: an unwritten FIFO is refused without blocking",
  { skip: process.platform === "win32", timeout: 5000 },
  async (t) => {
    const { repo, out } = await fixture(t);
    const rel = "skills/docs/references/pipe.md";
    const result = spawnSync("mkfifo", [path.join(repo, rel)], {
      timeout: 1000,
    });
    assert.equal(result.status, 0);
    await fs.writeFile(
      path.join(repo, "skills/docs/SKILL.md"),
      "[pipe](references/pipe.md)\n",
    );
    const start = Date.now();
    await assert.rejects(
      buildLegacy(repo, "docs", "happy", out, 2, artifactPrompt),
      { message: `${rel}: not a regular file` },
    );
    assert.ok(Date.now() - start < 1000);
  },
);

test("negative: bounded diagnostic timeout terminates the observed child", async () => {
  let pid = 0;
  await assert.rejects(
    bounded(
      process.execPath,
      [
        "-e",
        "process.stdout.write(String(process.pid));setInterval(()=>{},1000)",
      ],
      200,
    ),
    (error: Error) => {
      const match = /^bounded process (\d+) exceeded 200ms:/.exec(
        error.message,
      );
      assert.ok(match, error.message);
      pid = Number(match[1]);
      assert.match(
        error.message,
        /"event":"survivor-check","detail":\{"pid":\d+,"alive":false\}/,
      );
      return true;
    },
  );
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("current TypeScript builders pass this checkout and preserve raw-byte fixtures", async (t) => {
  const base = await scratch(t);
  const rawRepo = path.join(base, "raw-repo");
  writeFixture(rawRepo);
  const rawBank = Buffer.concat([
    Buffer.from("## happy\r\n### raw "),
    Buffer.from([0xfe, 0xff]),
    Buffer.from(
      " �\r\nAssertions:\r\n\r\n- **H-1:** copies.\r\n\r\nArtifacts:\r\n\r\n- **H-1:** turn 1, source `inputs/source.txt`, output `outputs/",
    ),
    Buffer.from([0xfe]),
    Buffer.from(".txt`\r\n"),
  ]);
  await fs.writeFile(
    path.join(rawRepo, ".github/evals/skills/git.md"),
    rawBank,
  );
  // The current-repository rows need a whole Agentics checkout; without one only
  // the raw-byte fixture row runs.
  const agentics = agenticsCheckout;
  if (agentics === undefined)
    t.diagnostic(
      "current-repository rows skipped: set AGENTICS_CHECKOUT to a muehz/agentics checkout",
    );
  const rows = [
    { repo: agentics, skill: "docs", scenario: "happy", depth: 0 },
    { repo: agentics, skill: "git", scenario: "happy", depth: 0 },
    { repo: rawRepo, skill: "git", scenario: "happy", depth: 0 },
    { repo: agentics, skill: "docs", scenario: "happy", depth: 2 },
  ]
    .map((row, i) => ({
      ...row,
      tsOut: path.join(base, `ts-${i}`),
    }))
    .filter(
      (row): row is typeof row & { repo: string } => row.repo !== undefined,
    );
  for (const [index, row] of rows.entries()) {
    const input = path.join(base, `case-${index}.json`);
    await fs.writeFile(input, JSON.stringify(row));
    const script = `import fs from 'node:fs/promises'; const {buildLegacy}=await import(${JSON.stringify(new URL("./legacy.ts", import.meta.url).href)});const {artifactPrompt}=await import(${JSON.stringify(new URL("./artifact-prompt.ts", import.meta.url).href)});const row=JSON.parse(await fs.readFile(process.argv[1],'utf8'));const files=await buildLegacy(row.repo,row.skill,row.scenario,row.tsOut,row.depth,artifactPrompt);process.stdout.write(JSON.stringify(files));`;
    const started = Date.now();
    const files = JSON.parse(
      await bounded(
        process.execPath,
        ["--input-type=module", "-e", script, input],
        process.platform === "win32" &&
          row.repo === agentics &&
          row.skill === "docs" &&
          row.scenario === "happy" &&
          row.depth === 2
          ? 180_000
          : undefined,
      ),
    ) as string[];
    const aliases = new Map([
      ["_eval/bank.md", `.github/evals/skills/${row.skill}.md`],
      ["_eval/rubric.md", RUBRIC_FILE],
    ]);
    // Every bank in this checkout declares its subject input; the raw fixture's does not.
    if (row.repo === agentics)
      aliases.set(
        "_eval/subject-input.md",
        `.github/evals/skills/subjects/${row.skill}.md`,
      );
    const output = await tree(row.tsOut);
    if (row.repo === rawRepo) {
      assert.deepEqual(files, [
        "prompt.md",
        ".github/evals/skills/git.md",
        "_eval/bank.md",
        "_eval/rubric.md",
        RUBRIC_FILE,
        "skills/forge/references/evals/skill-eval-runner-prompt.md",
        "skills/git/SKILL.md",
      ]);
      assert.deepEqual(output[".github/evals/skills/git.md"], rawBank);
      assert.deepEqual(output["_eval/bank.md"], rawBank);
      assert.ok(
        output["prompt.md"]!.includes(
          Buffer.concat([
            Buffer.from("outputs/"),
            Buffer.from([0xfe]),
            Buffer.from(".txt"),
          ]),
        ),
        "raw artifact output bytes must survive in prompt.md",
      );
      assert.ok(
        !output["prompt.md"]!.includes("- s0: lead scenario"),
        "heading without lead text must omit s0",
      );
    }
    assert.equal(files[0], "prompt.md");
    assert.deepEqual(files.slice(1), files.slice(1).sort(compareBytes));
    assert.equal(new Set(files).size, files.length);
    assert.deepEqual(
      Object.keys(output).sort(compareBytes),
      [...files].sort(compareBytes),
    );
    for (const name of [
      "prompt.md",
      "skills/" + row.skill + "/SKILL.md",
      ".github/evals/skills/" + row.skill + ".md",
      RUBRIC_FILE,
      ...aliases.keys(),
    ])
      assert.ok(files.includes(name), name);
    for (const name of files.slice(1))
      assert.deepEqual(
        output[name],
        await fs.readFile(path.join(row.repo, aliases.get(name) ?? name)),
        name,
      );
    t.diagnostic(
      `${row.repo === agentics ? "current repository" : "raw byte fixture"} ${row.skill}/${row.scenario} depth=${row.depth}: ${files.length} files, TS ${Date.now() - started}ms`,
    );
  }
});

test("negative: mkdir order preserves final-file and parent-file diagnostics and output bytes", async (t) => {
  const { base, repo } = await fixture(t);
  const file = path.join(base, "output-file");
  await fs.writeFile(file, "existing bytes\r\n");
  const outputs = [file, path.join(file, "child")];
  const expectedError =
    process.platform === "win32"
      ? `mkdir ${file}: The system cannot find the path specified.`
      : `mkdir ${file}: not a directory`;
  for (const [index, out] of outputs.entries()) {
    await t.test(
      index === 0
        ? "negative: final output file"
        : "negative: output parent file",
      async () => {
        await assert.rejects(
          buildLegacy(repo, "docs", "happy", out, 0, artifactPrompt),
          { message: expectedError },
        );
        assert.deepEqual(
          await fs.readFile(file),
          Buffer.from("existing bytes\r\n"),
        );
        assert.deepEqual(
          (await fs.readdir(base)).filter((name) => name.startsWith("output")),
          ["output-file"],
        );
      },
    );
  }
});

test(
  "negative: actual Windows packet CLI preserves native invalid-output mkdir diagnostic",
  { skip: process.platform !== "win32" },
  async (t) => {
    const base = await scratch(t),
      repo = path.join(base, "minimal-repo"),
      outputParent = path.join(base, "packets"),
      out = path.join(outputParent, "bad<name");
    for (const [name, bytes] of [
      ["skills/docs/SKILL.md", "# Docs\n"],
      [".github/evals/skills/docs.md", "## happy\nRead the target.\n"],
      [RUBRIC_FILE, "# Rubric\n"],
    ]) {
      const file = path.join(repo, name!);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, bytes!);
    }
    await fs.mkdir(outputParent);
    await fs.writeFile(
      path.join(outputParent, "sentinel.bin"),
      Buffer.from([0, 254, 255, 13, 10]),
    );
    const originalRepo = await tree(repo),
      originalOutput = await tree(outputParent);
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
    const expected = {
      exitCode: 1,
      signal: null,
      stdout: Buffer.alloc(0),
      stderr: Buffer.from(
        `evals packet: mkdir ${out}: The filename, directory name, or volume label syntax is incorrect.\n`,
      ),
      timedOut: false,
    };
    const ts = await runCli(
      {
        command: process.execPath,
        args: [path.join(repoRoot, ".github/tools/src/evals/cli/main.ts")],
      },
      argv,
      { cwd: base, timeoutMs: 60_000 },
    );
    assert.deepEqual(await tree(repo), originalRepo);
    assert.deepEqual(await tree(outputParent), originalOutput);
    assert.deepEqual(ts, expected);
  },
);
