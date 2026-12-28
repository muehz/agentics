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
  readOutputs,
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
  list: "v1.2.0\r\n\tv1.3.0 ",
  mode: "released",
  tag: "v1.3.0",
  warning: "",
};
const cases = [
  {
    name: "ordinary",
    subject: "feat: something new",
    list: "",
    mode: "analyze",
    tag: "",
    warning,
  },
  {
    name: "unpublished",
    subject: release,
    list: "v1.3.00",
    mode: "resume",
    tag: "v1.3.0",
    warning,
  },
  published,
  {
    name: "prerelease boundary",
    subject: "chore(release): v1.3.0-rc.1 [skip ci]",
    list: "v1.2.0",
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
  commitFiles(repo, {}, "initial");
  sh(repo, "git", "tag", "v1.2.0");
  const sha = commitFiles(repo, {}, row.subject);
  if (row.subject === release) sh(repo, "git", "tag", "v1.3.0");
  return { repo, sha };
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
  fs.writeFileSync(list, row.list);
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
  t.mock.method(childProcess, "spawn", (...args: Parameters<typeof spawn>) => {
    step(String(args[1]?.[2]));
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
    log:
      "git log -1 --format=%s " +
      sha +
      ": git could not start: interrupted log: ",
    tag:
      "git tag --merged " +
      sha +
      " --list v*: git could not start: interrupted tag: ",
    warning: "interrupted warning",
    mode: outputError,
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
  assert.deepEqual(
    other,
    prefix.includes("resume_tag") ? { resume_tag: row.tag } : {},
  );
}

function operations(row: typeof published) {
  return [
    "list",
    "log",
    "tag",
    ...(row.warning ? ["warning"] : []),
    "mode",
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
