/** Replay resume-check against independent release observations and interrupted effects. */
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { delimiter, join } from "node:path";
import { test, type TestContext } from "node:test";
import { withModelService } from "../testing/model-service.ts";
import {
  captureIo,
  commitFiles,
  initRepo,
  manifestFiles,
  readOutputs,
  runtimeSums,
  scratchDir,
  sh,
} from "../testing/support.ts";
import { run } from "./resume-check.ts";

const gitPath = process.env.PATH?.split(delimiter).find(
  (dir) =>
    dir &&
    fs.existsSync(join(dir, process.platform === "win32" ? "git.exe" : "git")),
);
const release = "chore(release): v1.3.0 [skip ci]";
const warning =
  "::warning::v1.2.0 has no published release; settle it by hand\n";
const published = {
  name: "published",
  subject: release,
  list: ["v1.2.0", "v1.3.0"],
  mode: "released",
  tag: "",
  warning: "",
};
const cases = [
  {
    name: "ordinary",
    subject: "feat: something new",
    list: ["v1.3.0"],
    mode: "analyze",
    tag: "",
    warning,
  },
  {
    name: "unpublished",
    subject: release,
    list: [],
    mode: "resume",
    tag: "v1.3.0",
    warning,
  },
  {
    name: "unpublished ancestor",
    subject: "docs: after publication failed",
    list: ["v1.2.0"],
    mode: "resume",
    tag: "v1.3.0",
    warning: "",
  },
  {
    name: "unpublished ancestor before a later feature",
    subject: "feat: must wait for the next dispatch",
    list: ["v1.2.0"],
    mode: "resume",
    tag: "v1.3.0",
    warning: "",
  },
  {
    name: "unpublished repair still requires canonical evidence",
    subject: "fix(release): recover v1.3.0 correct the runtime",
    list: ["v1.2.0"],
    mode: "repair",
    tag: "v1.3.0",
    warning: "",
  },
  {
    name: "published failure with a repair subject requires no exception",
    subject: "fix(release): recover v1.3.0 correct the runtime",
    list: ["v1.2.0", "v1.3.0"],
    mode: "analyze",
    tag: "",
    warning: "",
  },
  published,
  {
    name: "prerelease boundary",
    subject: "chore(release): v1.3.0-rc.1 [skip ci]",
    list: ["v1.2.0", "v1.3.0"],
    mode: "analyze",
    tag: "",
    warning: "",
  },
];

function checkMode(actual: string | undefined, expected: typeof published) {
  assert.equal(actual, expected.mode, expected.name + " mode mismatch");
}

function fixture(row: typeof published, repo: string) {
  initRepo(repo);
  commitFiles(
    repo,
    {
      ...manifestFiles("1.2.0"),
      "hooks.json": "{}",
      "hooks/hooks.copilot.json": "{}",
      "hooks/hooks.claude.json": "{}",
      "hooks/hooks.codex.json": "{}",
      "hooks/fetch-hook.ps1": "# fetch",
      "hooks/run-hook.cmd": "@echo off",
      "bin/agx": "#!/bin/sh",
      "hooks/SHA256SUMS": runtimeSums("a"),
      "hooks/BUILD-SHA256SUMS": runtimeSums("b"),
    },
    "initial",
  );
  sh(repo, "git", "config", "core.filemode", "false");
  sh(
    repo,
    "git",
    "update-index",
    "--chmod=+x",
    "bin/agx",
    "hooks/run-hook.cmd",
  );
  sh(repo, "git", "commit", "-m", "chore: launcher modes");
  sh(repo, "git", "tag", "v1.2.0");
  const parent = commitFiles(repo, {}, "feat: ready");
  const target = commitFiles(
    repo,
    { ...manifestFiles("1.3.0"), "hooks/SHA256SUMS": runtimeSums("b") },
    release,
  );
  sh(repo, "git", "tag", "v1.3.0");
  const sha =
    row.subject === release ? target : commitFiles(repo, {}, row.subject);
  return { repo, sha, parent, target };
}

// Interrupt the next operation, leaving all earlier reads and writes real.
async function replay(
  t: TestContext,
  base: ReturnType<typeof fixture>,
  row: typeof published,
  stop: string,
) {
  const root = scratchDir("resume-model-");
  const repo = join(root, "repo");
  fs.cpSync(base.repo, repo, { recursive: true });
  const output = join(root, "output");
  const list = join(root, "list");
  fs.writeFileSync(
    list,
    JSON.stringify({ complete: true, publishedTags: row.list }),
  );
  fs.writeFileSync(output, "");
  const sha = stop === "invalid" ? base.sha.slice(1) : base.sha;
  const captured = captureIo();
  const trace: string[] = [];
  function step(name: string) {
    if (stop === name)
      throw Object.assign(new Error("interrupted " + name), { code: "EINTR" });
    trace.push(name);
  }
  const { readFileSync, appendFileSync } = fs;
  const { spawn } = childProcess;
  t.mock.method(
    fs,
    "readFileSync",
    (...args: Parameters<typeof readFileSync>) => {
      if (args[0] === list) step("list");
      return readFileSync(...args);
    },
  );
  // History can take several reads. Interrupt its first Git command and
  // the separate merged-tag listing without prescribing the walk strategy.
  let firstCommand = "";
  t.mock.method(childProcess, "spawn", (...args: Parameters<typeof spawn>) => {
    const command = args[1].slice(2).join(" ");
    if (!firstCommand) {
      firstCommand = command;
      step("history");
    }
    if (command.startsWith("tag --merged ")) step("tag");
    return spawn(...args);
  });
  t.mock.method(
    fs,
    "appendFileSync",
    (...args: Parameters<typeof appendFileSync>) => {
      if (args[0] === output) step(String(args[1]).split("<<")[0]!);
      return appendFileSync(...args);
    },
  );
  const write = captured.io.stderr.write;
  captured.io.stderr.write = (chunk) => {
    if (chunk.startsWith("::warning::")) step("warning");
    return write(chunk);
  };
  syncBuiltinESMExports();
  let code;
  try {
    code = await withModelService([], async (env) => {
      assert.ok(gitPath);
      process.env.PATH = gitPath;
      return run(
        ["--checkout", repo, "--sha", sha, "--published", list],
        captured.io,
        { ...env, GITHUB_OUTPUT: output },
      );
    });
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  const effects = operations(row);
  const prefix =
    stop === "invalid"
      ? []
      : stop === "complete"
        ? effects
        : effects.slice(0, effects.indexOf(stop));
  assert.deepEqual(trace, prefix, stop);
  assert.equal(captured.stdout(), "");
  const outputError =
    "write GITHUB_OUTPUT: unable to write command to the environment file: " +
    output +
    ": EINTR";
  const errors: Record<string, string> = {
    invalid: "--sha must be 40 lowercase hexadecimal characters, not " + sha,
    list: list + ": EINTR",
    history: `git ${firstCommand}: git could not start: interrupted history: `,
    tag:
      "git tag --merged " +
      sha +
      " --list v*: git could not start: interrupted tag: ",
    warning: "interrupted warning",
    mode: outputError,
    resume_parent: outputError,
    resume_sha: outputError,
    resume_tag: outputError,
  };
  const stderr =
    (prefix.includes("warning") ? row.warning : "") +
    (stop === "complete"
      ? ""
      : "release: resume-check: " + errors[stop] + "\n");
  assert.equal(captured.stderr(), stderr, stop);
  assert.equal(
    code,
    stop === "invalid" ? 2 : stop === "complete" ? 0 : 1,
    stop,
  );
  const { mode, ...other } = readOutputs(output);
  if (prefix.includes("mode")) checkMode(mode, row);
  else assert.equal(mode, undefined);
  assert.deepEqual(other, {
    ...(prefix.includes("resume_parent")
      ? { resume_parent: row.tag ? base.parent : "" }
      : {}),
    ...(prefix.includes("resume_sha")
      ? { resume_sha: row.tag ? base.target : "" }
      : {}),
    ...(prefix.includes("resume_tag") ? { resume_tag: row.tag } : {}),
  });
}

function operations(row: typeof published) {
  return [
    "list",
    "history",
    "tag",
    ...(row.warning ? ["warning"] : []),
    "mode",
    "resume_parent",
    "resume_sha",
    "resume_tag",
  ];
}
for (const row of cases) {
  test("resume prefixes: " + row.name, async (t) => {
    const repo = scratchDir("resume-base-");
    const base = await withModelService([], async () => {
      assert.ok(gitPath);
      process.env.PATH = gitPath;
      return fixture(row, repo);
    });
    for (const stop of ["invalid", ...operations(row), "complete"]) {
      await replay(t, base, row, stop);
      await replay(t, base, row, stop);
    }
  });
}

test("reject a published head mislabeled resume", () => {
  assert.throws(
    () => checkMode("released", { ...published, mode: "resume" }),
    /published mode mismatch/,
  );
});
