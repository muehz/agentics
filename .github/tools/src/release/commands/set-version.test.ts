import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fixtureGitEnv } from "../../conformance/testing/git-checkout.ts";
import { USAGE } from "../cli.ts";
import { MANIFESTS, readSnapshot } from "../version.ts";
import {
  captureIo,
  commitFiles,
  manifestFiles,
  platformSkip,
  posix,
  promotionRepo,
  runtimeSums,
  scratchDir,
  sh,
} from "../testing/support.ts";
import { run } from "./set-version.ts";

const CLI = fileURLToPath(new URL("../cli.ts", import.meta.url));
const REQUIRED = "release: set-version: --repo and --version are required\n";

const BUILD = "hooks/BUILD-SHA256SUMS";
const SHIPPED = "hooks/SHA256SUMS";

function readAll(root: string): string[] {
  return MANIFESTS.map(({ path }) => readFileSync(join(root, path), "latin1"));
}

function inputs(root: string) {
  const records = [BUILD, SHIPPED].map((path) => {
    const file = join(root, path);
    // Capture both the link itself and the bytes at its destination.
    let fd: number;
    try {
      fd = openSync(file, "r");
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code === "ENOENT" &&
        !lstatSync(file, { throwIfNoEntry: false })
      )
        return undefined;
      throw error;
    }
    try {
      const stat = lstatSync(file);
      return {
        mode: stat.mode,
        link: stat.isSymbolicLink() ? readlinkSync(file) : undefined,
        bytes: readFileSync(fd),
      };
    } finally {
      closeSync(fd);
    }
  });
  return {
    records,
    versions: readAll(root),
    index: sh(root, "git", "ls-files", "--stage"),
    flags: sh(root, "git", "ls-files", "-v"),
  };
}

async function setVersionCommand(
  ...argv: string[]
): Promise<{ code: number; stdout: string; stderr: string }> {
  const captured = captureIo();
  const code = await run(argv, captured.io, {});
  return { code, stdout: captured.stdout(), stderr: captured.stderr() };
}

test("set-version promotes the reviewed build bytes with only the five version edits", async () => {
  const root = promotionRepo();
  const reviewed = sh(root, "git", "show", `HEAD:${BUILD}`);
  assert.notEqual(readFileSync(join(root, SHIPPED), "utf8"), reviewed);
  const result = await setVersionCommand("--repo", root, "--version", "1.3.0");
  assert.deepEqual(result, {
    code: 0,
    stdout: "Agentics version 1.2.3 -> 1.3.0 (5 manifests written)\n",
    stderr: "",
  });
  for (const [path, expected] of Object.entries(manifestFiles("1.3.0"))) {
    assert.equal(readFileSync(join(root, path), "utf8"), expected, path);
  }
  assert.equal(readFileSync(join(root, BUILD), "utf8"), reviewed);
  assert.equal(readFileSync(join(root, SHIPPED), "utf8"), reviewed);
  assert.equal(sh(root, "git", "diff", "--summary"), "");
  assert.deepEqual(
    sh(root, "git", "status", "--porcelain").trimEnd().split("\n").sort(),
    [...MANIFESTS.map(({ path }) => path), SHIPPED]
      .map((path) => ` M ${path}`)
      .sort(),
  );
});

test("set-version changes only the five manifests when runtimes are unchanged", async () => {
  const root = promotionRepo(runtimeSums("b"));
  const result = await setVersionCommand("--repo", root, "--version", "1.3.0");
  assert.equal(result.code, 0, result.stderr);
  assert.equal(readSnapshot(root).raw, "1.3.0");
  assert.deepEqual(
    sh(root, "git", "status", "--porcelain").trimEnd().split("\n").sort(),
    MANIFESTS.map(({ path }) => ` M ${path}`).sort(),
  );
});

async function assertRecordRefused(root: string, path: string, reason: RegExp) {
  const before = inputs(root);
  const result = await setVersionCommand("--repo", root, "--version", "1.3.0");
  assert.equal(
    result.code,
    1,
    `expected rejection of ${path}: ${result.stdout}`,
  );
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes(path), result.stderr);
  assert.match(result.stderr, reason);
  assert.deepEqual(inputs(root), before);
}

const needsPosix = platformSkip(
  "POSIX",
  posix,
  "requires symlinks or executable bits",
);

test(
  "set-version promotes offline with only Git on PATH",
  { skip: needsPosix },
  () => {
    const root = realpathSync(promotionRepo());
    const bin = scratchDir("agentics-git-only-");
    symlinkSync(sh(root, "which", "git").trim(), join(bin, "git"));
    const result = spawnSync(
      process.execPath,
      [
        "--permission",
        "--allow-child-process",
        "--allow-fs-read=*",
        `--allow-fs-write=${root}`,
        CLI,
        "set-version",
        "--repo",
        root,
        "--version",
        "1.3.0",
      ],
      { cwd: root, encoding: "utf8", env: fixtureGitEnv({ PATH: bin }) },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(join(root, SHIPPED), "utf8"), runtimeSums("b"));
  },
);

for (const path of [BUILD, SHIPPED]) {
  for (const flag of ["skip-worktree", "assume-unchanged"]) {
    test(`set-version rejects clean ${path} marked ${flag}`, async () => {
      const root = promotionRepo();
      sh(root, "git", "update-index", `--${flag}`, "--", path);
      await assertRecordRefused(
        root,
        path,
        /expected an ordinary tracked index entry/u,
      );
    });
  }

  test(`set-version rejects unstaged bytes in ${path}`, async () => {
    const root = promotionRepo();
    writeFileSync(join(root, path), runtimeSums("c"));
    await assertRecordRefused(
      root,
      path,
      /worktree|working tree|dirty|unstaged/iu,
    );
  });

  test(`set-version rejects staged bytes in ${path} even with the parent bytes on disk`, async () => {
    const root = promotionRepo();
    const file = join(root, path);
    const original = readFileSync(file);
    writeFileSync(file, runtimeSums("c"));
    sh(root, "git", "add", "--", path);
    writeFileSync(file, original);
    await assertRecordRefused(root, path, /index|\bstaged\b/iu);
  });

  test(`set-version rejects a staged mode change alone in ${path}`, async () => {
    const root = promotionRepo();
    sh(root, "git", "update-index", "--chmod=+x", path);
    await assertRecordRefused(root, path, /index|\bstaged\b/iu);
  });

  test(`set-version rejects a missing worktree ${path}`, async () => {
    const root = promotionRepo();
    unlinkSync(join(root, path));
    await assertRecordRefused(
      root,
      path,
      /missing|does not exist|ENOENT|not found/iu,
    );
  });

  test(`set-version rejects ${path} absent from the parent even when present on disk`, async () => {
    const root = promotionRepo();
    sh(root, "git", "rm", "--cached", "--", path);
    sh(root, "git", "commit", "--quiet", "-m", "omit record");
    await assertRecordRefused(
      root,
      path,
      /missing|does not exist|not found|absent/iu,
    );
  });

  test(`set-version rejects mode 100755 for the parent ${path}`, async () => {
    const root = promotionRepo();
    sh(root, "git", "config", "core.filemode", "false");
    sh(root, "git", "update-index", "--chmod=+x", path);
    sh(root, "git", "commit", "--quiet", "-m", "executable record");
    await assertRecordRefused(root, path, /100644|100755|executable/iu);
  });

  test(`set-version rejects a parent symlink at ${path} checked out as a plain file`, async () => {
    const root = promotionRepo();
    // With core.symlinks=false Git presents the link text as a regular file.
    // Keep canonical bytes at every layer so only the tree mode is wrong.
    sh(root, "git", "config", "core.symlinks", "false");
    const blob = sh(root, "git", "rev-parse", `HEAD:${path}`).trim();
    sh(root, "git", "update-index", "--cacheinfo", "120000", blob, path);
    sh(root, "git", "commit", "--quiet", "-m", "linked record");
    await assertRecordRefused(
      root,
      path,
      /100644|120000|symlink|symbolic link|regular file/iu,
    );
  });

  test(
    `set-version rejects an executable worktree ${path} even if Git ignores mode`,
    { skip: needsPosix },
    async () => {
      const root = promotionRepo();
      sh(root, "git", "config", "core.filemode", "false");
      chmodSync(join(root, path), 0o755);
      await assertRecordRefused(root, path, /100644|executable|mode/iu);
    },
  );

  test(
    `set-version rejects a symlink to identical bytes at ${path}`,
    { skip: needsPosix },
    async () => {
      const root = promotionRepo();
      const file = join(root, path);
      renameSync(file, join(root, "hooks", "target"));
      symlinkSync("target", file);
      await assertRecordRefused(
        root,
        path,
        /symlink|symbolic link|regular file/iu,
      );
    },
  );

  test(`set-version rejects a hard-linked ${path} with clean bytes`, async () => {
    const root = promotionRepo();
    linkSync(join(root, path), join(root, ".git", "other-name"));
    await assertRecordRefused(root, path, /link/iu);
  });

  const valid = runtimeSums("c");
  const lines = valid.trimEnd().split("\n");
  for (const [name, contents] of Object.entries({
    "uppercase digest": valid.replace("c", "C"),
    "non-hex digest": valid.replace("c", "g"),
    "short digest": valid.slice(1),
    "one space": valid.replace("  ", " "),
    "bare asset": valid.replace("bin/", ""),
    "out of order": lines.toReversed().join("\n") + "\n",
    duplicate: valid.replace("agx-linux-arm64", "agx-linux-amd64"),
    "missing runtime": lines.slice(1).join("\n") + "\n",
    "extra line": valid + "\n",
    BOM: "\uFEFF" + valid,
    CRLF: valid.replaceAll("\n", "\r\n"),
    "missing final LF": valid.trimEnd(),
  })) {
    test(`set-version rejects malformed parent ${path} (${name})`, async () => {
      const root = promotionRepo();
      commitFiles(root, { [path]: contents }, "malformed record");
      await assertRecordRefused(
        root,
        path,
        /canonical|malformed|invalid (?:runtime|checksum)|roster/iu,
      );
    });
  }
}

test("each set-version refusal exits with its code and message and writes nothing", async () => {
  const root = promotionRepo();
  const before = inputs(root);
  const cases: {
    name: string;
    argv: string[];
    code: number;
    stderr: string;
  }[] = [
    {
      name: "missing version",
      argv: ["--repo", root],
      code: 2,
      stderr: REQUIRED,
    },
    {
      name: "missing repo",
      argv: ["--version", "1.3.0"],
      code: 2,
      stderr: REQUIRED,
    },
    {
      name: "malformed",
      argv: ["--repo", root, "--version", "1.3"],
      code: 1,
      stderr:
        'release: set-version: refusing to set version: "1.3": invalid agentics version\n',
    },
    {
      name: "not greater",
      argv: ["--repo", root, "--version", "1.2.3"],
      code: 1,
      stderr:
        "release: set-version: refusing to set version: 1.2.3 is not greater than 1.2.3\n",
    },
    {
      name: "lower",
      argv: ["--repo", root, "--version", "0.9.9"],
      code: 1,
      stderr:
        "release: set-version: refusing to set version: 0.9.9 is not greater than 1.2.3\n",
    },
  ];
  for (const { name, argv, code, stderr } of cases) {
    assert.deepEqual(
      await setVersionCommand(...argv),
      { code, stdout: "", stderr },
      name,
    );
    assert.deepEqual(inputs(root), before, name);
  }
});

test("set-version treats an empty value as missing", async () => {
  const root = promotionRepo();
  for (const argv of [
    ["--repo", "", "--version", "1.3.0"],
    ["--repo", root, "--version", ""],
    ["--repo=", "--version=1.3.0"],
    ["--repo", root, "--version=1.3.0", "--version="],
  ]) {
    const result = await setVersionCommand(...argv);
    assert.deepEqual(
      result,
      { code: 2, stdout: "", stderr: REQUIRED },
      argv.join(" "),
    );
  }
});

// --name=value is accepted and the last occurrence wins. A single-dash flag,
// -h, a positional argument and an unknown flag are a usage error with a
// one-line diagnostic ahead of the required-flags line.
test("set-version accepts --name=value and takes the last occurrence", async () => {
  const root = promotionRepo();
  const result = await setVersionCommand(
    `--repo=${root}`,
    "--version",
    "1.3.0",
    "--version=1.4.0",
  );
  assert.equal(result.code, 0);
  assert.equal(
    result.stdout,
    "Agentics version 1.2.3 -> 1.4.0 (5 manifests written)\n",
  );
});

test("set-version rejects positionals, single-dash flags, -h and unknown flags", async () => {
  const root = promotionRepo();
  const before = readAll(root);
  const good = ["--repo", root, "--version", "1.3.0"];
  const cases: [string[], string][] = [
    [[...good, "extra"], "release: set-version: unexpected argument extra\n"],
    [
      ["-h"],
      "release: set-version: unsupported flag -h (flags take the form --name value)\n",
    ],
    [
      ["-repo", root, "--version", "1.3.0"],
      `release: set-version: unsupported flag -repo (flags take the form --name value)\n`,
    ],
    [[...good, "--force", "1"], "release: set-version: unknown flag --force\n"],
    [
      ["--repo", root, "--version"],
      "release: set-version: flag --version needs a value\n",
    ],
  ];
  for (const [argv, diagnostic] of cases) {
    const result = await setVersionCommand(...argv);
    assert.deepEqual(
      result,
      { code: 2, stdout: "", stderr: diagnostic + REQUIRED },
      argv.join(" "),
    );
  }
  assert.deepEqual(readAll(root), before);
});

// A bare -- ends the flags.
test("set-version treats a trailing -- as the end of the flags", async () => {
  const root = promotionRepo();
  const result = await setVersionCommand(
    "--repo",
    root,
    "--version",
    "1.3.0",
    "--",
  );
  assert.equal(result.code, 0);
  const after = await setVersionCommand(
    "--repo",
    root,
    "--",
    "--version",
    "1.4.0",
  );
  assert.deepEqual(after, {
    code: 2,
    stdout: "",
    stderr: `release: set-version: unexpected argument --version\n${REQUIRED}`,
  });
});

// A byte-order mark is not part of JSON and the reader does not strip one, so
// set-version exits 1 and leaves every file alone.
test("set-version refuses a manifest with a byte-order mark", async () => {
  const root = promotionRepo();
  const path = join(root, ".codex-plugin/plugin.json");
  writeFileSync(
    path,
    Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), readFileSync(path)]),
  );
  commitFiles(root, {}, "manifest with BOM");
  const before = inputs(root);
  const result = await setVersionCommand("--repo", root, "--version", "1.3.0");
  assert.deepEqual(result, {
    code: 1,
    stdout: "",
    stderr:
      "release: set-version: refusing to set version: .codex-plugin/plugin.json: is not valid JSON\n",
  });
  assert.deepEqual(inputs(root), before);
});

test("set-version keeps CRLF endings and a four-space indent", async () => {
  const root = promotionRepo();
  for (const { path } of MANIFESTS) {
    const full = join(root, path);
    writeFileSync(
      full,
      readFileSync(full, "utf8")
        .replace(/\n {2}/g, "\r\n    ")
        .replace(/\n/g, "\r\n"),
    );
  }
  commitFiles(root, {}, "preserve CRLF formatting");
  const before = readAll(root);
  const result = await setVersionCommand("--repo", root, "--version", "1.3.0");
  assert.equal(result.code, 0);
  readAll(root).forEach((after, index) => {
    assert.equal(after, (before[index] ?? "").replace('"1.2.3"', '"1.3.0"'));
    assert.ok(after.includes("\r\n"));
  });
});

// The process seam: the plugin runs `node cli.ts set-version --repo ... --version ...`.
test("the entry point runs set-version and returns its exit code", () => {
  const root = promotionRepo();
  const ok = spawnSync(
    process.execPath,
    [CLI, "set-version", "--repo", root, "--version", "1.3.0"],
    { encoding: "utf8" },
  );
  assert.equal(ok.status, 0);
  assert.equal(
    ok.stdout,
    "Agentics version 1.2.3 -> 1.3.0 (5 manifests written)\n",
  );
  assert.equal(ok.stderr, "");
  assert.equal(readSnapshot(root).raw, "1.3.0");
  commitFiles(root, {}, "prepared release");

  const usage = spawnSync(process.execPath, [CLI, "set-version"], {
    encoding: "utf8",
  });
  assert.equal(usage.status, 2);
  assert.equal(usage.stderr, REQUIRED);

  const refused = spawnSync(
    process.execPath,
    [CLI, "set-version", "--repo", root, "--version", "1.3.0"],
    { encoding: "utf8" },
  );
  assert.equal(refused.status, 1);
  assert.equal(
    refused.stderr,
    "release: set-version: refusing to set version: 1.3.0 is not greater than 1.3.0\n",
  );
  assert.ok(!refused.stderr.includes(USAGE));
});
