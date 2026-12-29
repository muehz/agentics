import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  captureIo,
  commitFiles,
  initRepo,
  manifestFiles,
  promotionRepo,
  readOutputs,
  runtimeSums,
  scratchDir,
  sh,
} from "../testing/support.ts";
import { run } from "./resume-check.ts";

const CLI = fileURLToPath(new URL("../cli.ts", import.meta.url));
const REQUIRED =
  "release: resume-check: --checkout, --sha, and --published are required\n";

// A repository at release v1.2.3, with that tag on its one commit.
function releasedRepo(): string {
  const root = promotionRepo();
  sh(root, "git", "tag", "v1.2.3");
  return root;
}

function head(root: string): string {
  return sh(root, "git", "rev-parse", "HEAD").trim();
}

function commitEmpty(root: string, subject: string): void {
  commitFiles(root, {}, subject);
}

const shipped = "hooks/SHA256SUMS";
function release(
  root: string,
  version = "1.3.0",
  subject = `chore(release): v${version} [skip ci]`,
) {
  return commitFiles(
    root,
    { ...manifestFiles(version), [shipped]: runtimeSums("b") },
    subject,
  );
}

function listing(...publishedTags: string[]) {
  return JSON.stringify({ complete: true, publishedTags });
}

const prior = listing("v1.2.3");
const current = listing("v1.2.3", "v1.3.0");

const emptyIdentity = { resume_tag: "", resume_sha: "", resume_parent: "" };
function target(sha: string, parent: string) {
  return {
    mode: "resume",
    resume_tag: "v1.3.0",
    resume_sha: sha,
    resume_parent: parent,
  };
}

// Runs resume-check at the dispatch SHA with the published tags given, and returns
// the exit code, the parsed GITHUB_OUTPUT file and stderr.
async function resume(
  root: string,
  published: string,
  sha = head(root),
): Promise<{
  code: number;
  outputs: Record<string, string>;
  stdout: string;
  stderr: string;
}> {
  const dir = scratchDir("agentics-resume-");
  const output = join(dir, "output");
  const file = join(dir, "published.txt");
  writeFileSync(file, published);
  writeFileSync(output, "");
  const captured = captureIo();
  const code = await run(
    ["--checkout", root, "--sha", sha, "--published", file],
    captured.io,
    { GITHUB_OUTPUT: output },
  );
  return {
    code,
    outputs: readOutputs(output),
    stdout: captured.stdout(),
    stderr: captured.stderr(),
  };
}

test("resume-check resumes the introducing commit after a docs-only advance without creating its tag", async () => {
  const root = releasedRepo();
  const parent = head(root);
  const sha = release(root);
  const dispatch = commitFiles(
    root,
    { "guide.md": "new text" },
    "docs: update guide",
  );
  const result = await resume(root, prior);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(result.outputs, target(sha, parent));
  assert.equal(result.stderr, "");
  assert.equal(head(root), dispatch);
  assert.equal(sh(root, "git", "tag"), "v1.2.3\n");
  assert.equal(sh(root, "git", "status", "--porcelain"), "");
});

test("a version-only release can resume past a later build change with the same shipped bytes", async () => {
  const root = releasedRepo();
  commitFiles(
    root,
    { "hooks/BUILD-SHA256SUMS": runtimeSums("a") },
    "fix: restore previous build",
  );
  const parent = head(root);
  const sha = commitFiles(
    root,
    manifestFiles("1.3.0"),
    "chore(release): v1.3.0 [skip ci]",
  );
  commitFiles(
    root,
    { "hooks/BUILD-SHA256SUMS": runtimeSums("c") },
    "feat: later runtime",
  );
  const result = await resume(root, prior);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(result.outputs, target(sha, parent));
});

test("resume-check analyzes an ordinary published head", async () => {
  const root = releasedRepo();
  release(root);
  commitEmpty(root, "feat: next release");
  const plain = await resume(root, current);
  assert.equal(plain.code, 0, plain.stderr);
  assert.deepEqual(plain.outputs, { mode: "analyze", ...emptyIdentity });
  assert.equal(plain.stderr, "");
});

test("resume-check selects a tagged unpublished tip without warning about its own tag", async () => {
  const root = releasedRepo();
  const parent = head(root);
  const sha = release(root);
  sh(root, "git", "tag", "v1.3.0");
  const result = await resume(root, prior);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(result.outputs, target(sha, parent));
  assert.equal(result.stderr, "");
});

test("resume-check stops at a published tip, accepting whitespace around the JSON document", async () => {
  const root = releasedRepo();
  release(root);
  sh(root, "git", "tag", "v1.3.0");
  const result = await resume(root, "  \r\n\t" + current + "  \n\n");
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(result.outputs, { mode: "released", ...emptyIdentity });
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});

test("resume-check reads a release subject only in its exact shape", async () => {
  const control = releasedRepo();
  const parent = head(control);
  const sha = release(control);
  assert.deepEqual((await resume(control, current)).outputs, {
    mode: "released",
    ...emptyIdentity,
  });
  assert.deepEqual((await resume(control, prior)).outputs, target(sha, parent));

  for (const subject of [
    "chore(release): v1.3.0",
    "chore(release): v1.3.0 [skip ci] extra",
    "chore(release): v1.3 [skip ci]",
    "chore(release): v1.3.0-rc.1 [skip ci]",
    "Chore(release): v1.3.0 [skip ci]",
    "feat: chore(release): v1.3.0 [skip ci]",
  ]) {
    const root = releasedRepo();
    release(root, "1.3.0", subject);
    const result = await resume(root, current);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(
      result.outputs,
      { mode: "analyze", ...emptyIdentity },
      subject,
    );
    await refuses(
      root,
      prior,
      /v1\.3\.0 first-parent introduction lacks the expected release subject/,
    );
  }
});

test("resume-check selects the dispatched version even when HEAD now carries a different release", async () => {
  const root = releasedRepo();
  const parent = head(root);
  const sha = release(root);
  const dispatch = commitFiles(
    root,
    { feature: "later" },
    "feat: next feature",
  );
  release(root, "1.4.0");
  const result = await resume(root, prior, dispatch);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(result.outputs, target(sha, parent));
});

test("a merged side branch cannot supply the unpublished release", async () => {
  const root = releasedRepo();
  sh(root, "git", "checkout", "-qb", "side");
  release(root);
  sh(root, "git", "checkout", "-q", "main");
  sh(root, "git", "merge", "--no-ff", "-m", "merge side", "side");
  await refuses(root, prior, /first.parent|no .*introduc/i);
});

test("a second introduction on a merged side branch leaves the first-parent release unique", async () => {
  const root = releasedRepo();
  sh(root, "git", "checkout", "-qb", "side");
  commitEmpty(root, "docs: side");
  release(root);
  sh(root, "git", "checkout", "-q", "main");
  const parent = head(root);
  const sha = release(root);
  sh(root, "git", "merge", "--no-ff", "-m", "merge side", "side");
  const result = await resume(root, prior);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(result.outputs, target(sha, parent));
});

async function refuses(root: string, published: string, reason: RegExp) {
  const result = await resume(root, published);
  assert.equal(result.code, 1, result.stderr);
  assert.match(result.stderr, reason);
  assert.deepEqual(result.outputs, {});
  assert.equal(result.stdout, "");
}

test("a matching subject that did not introduce the version is insufficient", async () => {
  const root = releasedRepo();
  commitFiles(
    root,
    { ...manifestFiles("1.3.0"), [shipped]: runtimeSums("b") },
    "feat: changed version",
  );
  commitEmpty(root, "chore(release): v1.3.0 [skip ci]");
  await refuses(root, prior, /introduc|first.parent|release subject/i);
});

test("two first-parent introductions of the dispatch version are ambiguous", async () => {
  const root = releasedRepo();
  release(root);
  commitFiles(root, manifestFiles("1.2.3"), "revert release");
  release(root);
  await refuses(root, prior, /ambiguous|multiple|more than one/i);
});

test("an ordinary restoration of the same version and shipped bytes is a second introduction", async () => {
  const root = releasedRepo();
  release(root);
  sh(root, "git", "tag", "v1.3.0");
  sh(root, "git", "revert", "--no-edit", "HEAD");
  commitFiles(
    root,
    { ...manifestFiles("1.3.0"), [shipped]: runtimeSums("b") },
    "fix: restore version and checksums",
  );
  assert.equal(sh(root, "git", "diff", "v1.3.0", "HEAD"), "");
  await refuses(root, prior, /ambiguous.*introduc/i);
});

test("manifest metadata changes preserve the introduction and its actual parent across older plugin layouts", async () => {
  const root = scratchDir("agentics-older-layout-");
  initRepo(root);
  const path = ".claude-plugin/plugin.json";
  commitFiles(
    root,
    { [path]: manifestFiles("1.0.0")[path]! },
    "initial plugin",
  );
  commitFiles(
    root,
    {
      ...manifestFiles("1.2.3"),
      [shipped]: runtimeSums("a"),
      "hooks/BUILD-SHA256SUMS": runtimeSums("b"),
    },
    "add provider manifests",
  );
  const parent = commitFiles(
    root,
    { feature: "reviewed" },
    "feat: new behavior",
  );
  const sha = release(root);
  commitFiles(
    root,
    {
      [path]: JSON.stringify({
        name: "agentics",
        version: "1.3.0",
        description: "new description",
      }),
    },
    "docs: update plugin description",
  );
  const result = await resume(root, prior);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(result.outputs, target(sha, parent));
});

test("a tag on the later dispatch cannot replace the introducing commit", async () => {
  const root = releasedRepo();
  release(root);
  commitEmpty(root, "docs: later");
  sh(root, "git", "tag", "v1.3.0");
  await refuses(
    root,
    prior,
    /v1\.3\.0.*(?:target|point|conflict|match)|conflict.*v1\.3\.0/i,
  );
  assert.equal(sh(root, "git", "rev-parse", "v1.3.0").trim(), head(root));
});

test("resume-check rejects a different shipped blob at dispatch", async () => {
  const root = releasedRepo();
  release(root);
  commitFiles(root, { [shipped]: runtimeSums("c") }, "docs: changed bytes");
  await refuses(
    root,
    prior,
    /hooks\/SHA256SUMS.*(?:blob|differ|match|changed)/i,
  );
});

test("resume-check rejects a mode-only change to the shipped blob", async () => {
  const root = releasedRepo();
  release(root);
  sh(root, "git", "update-index", "--chmod=+x", shipped);
  sh(root, "git", "commit", "-qm", "docs: changed mode");
  await refuses(root, prior, /hooks\/SHA256SUMS.*mode/i);
});

test("a corrected dispatch cannot hide a mismatched version in the release commit", async () => {
  const root = releasedRepo();
  const path = ".antigravity-plugin/plugin.json";
  const manifests = manifestFiles("1.3.0");
  commitFiles(
    root,
    {
      ...manifests,
      [path]: manifestFiles("1.3.1")[path]!,
      [shipped]: runtimeSums("b"),
    },
    "chore(release): v1.3.0 [skip ci]",
  );
  commitFiles(root, { [path]: manifests[path]! }, "docs: restore version");
  await refuses(
    root,
    prior,
    /\.antigravity-plugin\/plugin\.json|version.*(?:differ|agree|match|drift)/i,
  );
});

test("resume-check checks all five dispatch versions", async () => {
  const root = releasedRepo();
  release(root);
  const path = ".antigravity-plugin/plugin.json";
  commitFiles(
    root,
    { [path]: manifestFiles("1.3.1")[path]! },
    "docs: version drift",
  );
  await refuses(
    root,
    prior,
    /\.antigravity-plugin\/plugin\.json|version.*(?:differ|agree|match|drift)/i,
  );
});

const invalidListings: [string, string, RegExp][] = [
  ["empty file", "", /JSON/i],
  ["legacy tag list", "v1.2.3\nv1.3.0\n", /JSON/i],
  ["truncated JSON", current.slice(0, -1), /JSON/i],
  [
    "missing completion",
    JSON.stringify({ publishedTags: ["v1.2.3"] }),
    /complete/i,
  ],
  [
    "incomplete listing",
    JSON.stringify({ complete: false, publishedTags: ["v1.2.3"] }),
    /complete/i,
  ],
  [
    "string completion",
    JSON.stringify({ complete: "true", publishedTags: ["v1.2.3"] }),
    /complete/i,
  ],
  [
    "unexpected field",
    JSON.stringify({ complete: true, publishedTags: ["v1.2.3"], extra: true }),
    /extra|unexpected|exact|unknown/i,
  ],
  ["missing tags", JSON.stringify({ complete: true }), /publishedTags/i],
  [
    "tags as text",
    JSON.stringify({ complete: true, publishedTags: "v1.2.3" }),
    /publishedTags/i,
  ],
  [
    "non-string tag",
    JSON.stringify({ complete: true, publishedTags: [123] }),
    /tag/i,
  ],
  ["noncanonical tag", listing("v1.3.00"), /tag/i],
  ["missing v", listing("1.3.0"), /tag/i],
  ["trailing whitespace in a tag", listing("v1.3.0 "), /tag/i],
  ["duplicate tag", listing("v1.2.3", "v1.2.3"), /duplicate/i],
];
for (const [name, body, reason] of invalidListings) {
  test("resume-check makes no decision for " + name, async () => {
    const root = releasedRepo();
    release(root);
    await refuses(root, body, reason);
  });
}

test("incomplete publication data also blocks analysis at an ordinary head", async () => {
  const root = releasedRepo();
  commitEmpty(root, "docs: later");
  await refuses(
    root,
    JSON.stringify({ complete: false, publishedTags: ["v1.2.3"] }),
    /complete/i,
  );
});

test("resume-check warns about an older unpublished stable tag and keeps going", async () => {
  const root = releasedRepo();
  release(root, "1.2.4");
  sh(root, "git", "tag", "v1.2.4");
  release(root);
  commitEmpty(root, "feat(skills): add peer mode (#7)");
  // A prerelease tag never has a published stable release and is not a
  // stranded release.
  sh(root, "git", "tag", "v1.2.5-rc.1");

  const result = await resume(root, current);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(result.outputs, { mode: "analyze", ...emptyIdentity });
  assert.equal(
    result.stderr,
    "::warning::v1.2.4 has no published release; settle it by hand\n",
  );
});

test("resume-check lists stranded tags in byte order, once each", async () => {
  const root = releasedRepo();
  sh(root, "git", "tag", "v1.10.0");
  sh(root, "git", "tag", "v1.9.0");
  sh(root, "git", "tag", "v1.100.0");
  // git lists tags in its own order; version order puts v1.9.0 first, so the
  // command has to sort by byte order itself.
  sh(root, "git", "config", "tag.sort", "version:refname");
  const result = await resume(root, prior);
  assert.equal(result.code, 0);
  assert.equal(
    result.stderr,
    "::warning::v1.10.0 has no published release; settle it by hand\n" +
      "::warning::v1.100.0 has no published release; settle it by hand\n" +
      "::warning::v1.9.0 has no published release; settle it by hand\n",
  );
});

test("resume-check ignores a tag the head does not contain", async () => {
  const root = releasedRepo();
  const base = head(root);
  commitEmpty(root, "feat: on a side line");
  sh(root, "git", "tag", "v1.9.0");
  sh(root, "git", "checkout", "--quiet", base);
  const result = await resume(root, prior);
  assert.equal(result.stderr, "");
});

test("resume-check rejects bad arguments with exit 2", async () => {
  const sha = "a".repeat(40);
  const cases: [string, string[], string][] = [
    [
      "short sha",
      ["--checkout", ".", "--sha", "abc", "--published", "x"],
      "release: resume-check: --sha must be 40 lowercase hexadecimal characters, not abc\n",
    ],
    [
      "uppercase sha",
      ["--checkout", ".", "--sha", "A".repeat(40), "--published", "x"],
      `release: resume-check: --sha must be 40 lowercase hexadecimal characters, not ${"A".repeat(40)}\n`,
    ],
    ["missing published", ["--checkout", ".", "--sha", sha], REQUIRED],
    ["missing checkout", ["--sha", sha, "--published", "x"], REQUIRED],
    ["missing sha", ["--checkout", ".", "--published", "x"], REQUIRED],
    [
      "empty published",
      ["--checkout", ".", "--sha", sha, "--published", ""],
      REQUIRED,
    ],
    [
      "positional",
      ["--checkout", ".", "--sha", sha, "--published", "x", "extra"],
      `release: resume-check: unexpected argument extra\n${REQUIRED}`,
    ],
  ];
  for (const [name, argv, stderr] of cases) {
    const captured = captureIo();
    const code = await run(argv, captured.io, {});
    assert.equal(code, 2, name);
    assert.equal(captured.stdout(), "", name);
    assert.equal(captured.stderr(), stderr, name);
  }
});

test("resume-check checks the SHA shape before it reads anything else", async () => {
  const captured = captureIo();
  const code = await run(
    [
      "--checkout",
      "/nowhere",
      "--sha",
      "abc",
      "--published",
      "/nowhere/published",
    ],
    captured.io,
    {},
  );
  assert.equal(code, 2);
  assert.match(captured.stderr(), /--sha must be 40 lowercase/);
});

test("resume-check fails with exit 1 when the published list cannot be read", async () => {
  const root = releasedRepo();
  const missing = join(scratchDir("agentics-resume-"), "published.txt");
  const captured = captureIo();
  const code = await run(
    ["--checkout", root, "--sha", head(root), "--published", missing],
    captured.io,
    {},
  );
  assert.equal(code, 1);
  assert.equal(
    captured.stderr(),
    `release: resume-check: ${missing}: does not exist\n`,
  );
});

test("resume-check reads the published list before it runs git", async () => {
  const notARepo = scratchDir("agentics-resume-");
  const missing = join(notARepo, "published.txt");
  const captured = captureIo();
  const code = await run(
    ["--checkout", notARepo, "--sha", "a".repeat(40), "--published", missing],
    captured.io,
    {},
  );
  assert.equal(code, 1);
  assert.equal(
    captured.stderr(),
    `release: resume-check: ${missing}: does not exist\n`,
  );
});

test("resume-check fails with exit 1 and git's reason when the checkout is not a repository", async () => {
  const notARepo = scratchDir("agentics-resume-");
  const published = join(notARepo, "published.txt");
  writeFileSync(published, prior);
  const sha = "a".repeat(40);
  const captured = captureIo();
  const code = await run(
    ["--checkout", notARepo, "--sha", sha, "--published", published],
    captured.io,
    {},
  );
  assert.equal(code, 1);
  assert.match(
    captured.stderr(),
    new RegExp(
      `^release: resume-check: git .*${sha}.*: git exited with code 128: fatal: `,
    ),
  );
});

test("resume-check fails with exit 1 when GITHUB_OUTPUT cannot be written", async () => {
  const root = releasedRepo();
  const dir = scratchDir("agentics-resume-");
  const published = join(dir, "published.txt");
  writeFileSync(published, prior);
  const output = join(dir, "absent", "output");
  const captured = captureIo();
  const code = await run(
    ["--checkout", root, "--sha", head(root), "--published", published],
    captured.io,
    { GITHUB_OUTPUT: output },
  );
  assert.equal(code, 1);
  assert.equal(
    captured.stderr(),
    `release: resume-check: write GITHUB_OUTPUT: unable to write command to the environment file: ${output}: does not exist\n`,
  );
});

// Without GITHUB_OUTPUT the outputs go to the process's real stdout, not to the
// injected writer. Only the process seam can see that.
test("the entry point writes key=value lines to stdout when GITHUB_OUTPUT is unset", () => {
  const root = releasedRepo();
  const published = join(scratchDir("agentics-resume-"), "published.txt");
  writeFileSync(published, prior);
  const env = { ...process.env };
  delete env.GITHUB_OUTPUT;
  const result = spawnSync(
    process.execPath,
    [
      CLI,
      "resume-check",
      "--checkout",
      root,
      "--sha",
      head(root),
      "--published",
      published,
    ],
    { encoding: "utf8", env },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout,
    "mode=analyze\nresume_parent=\nresume_sha=\nresume_tag=\n",
  );
  assert.equal(result.stderr, "");

  const usage = spawnSync(process.execPath, [CLI, "resume-check"], {
    encoding: "utf8",
    env,
  });
  assert.equal(usage.status, 2);
  assert.equal(usage.stderr, REQUIRED);
});

const repairSubject = "fix(release): recover v1.3.0 correct the runtime";
function repairBase() {
  const root = releasedRepo();
  commitFiles(
    root,
    Object.fromEntries(
      [
        "hooks.json",
        "hooks/hooks.claude.json",
        "hooks/hooks.copilot.json",
        "hooks/hooks.codex.json",
        "hooks/fetch-hook.ps1",
        "bin/agx",
        "hooks/run-hook.cmd",
      ].map((path) => [path, "reviewed\n"]),
    ),
    repairSubject,
  );
  sh(
    root,
    "git",
    "update-index",
    "--chmod=+x",
    "bin/agx",
    "hooks/run-hook.cmd",
  );
  sh(root, "git", "commit", "-m", "chore: set executable modes");
  sh(root, "git", "config", "core.filemode", "false");
  const parent = head(root);
  const sha = release(root);
  return { root, parent, sha };
}

test("only a matching first-parent squash after the tagged failure requests evidence", async () => {
  const { root, parent, sha } = repairBase();
  const ordinary = target(sha, parent);
  sh(root, "git", "tag", "v1.3.0");
  for (const subject of [
    "fix(release): recover v1.3.0",
    "fix(release): recover v1.3.01 later",
    "fix(release): recover v1.2.3 older",
    "docs: " + repairSubject,
    "docs: ordinary\n\n" + repairSubject,
  ]) {
    commitEmpty(root, subject);
    assert.deepEqual((await resume(root, prior)).outputs, ordinary, subject);
  }
  sh(root, "git", "checkout", "-b", "side");
  commitEmpty(root, repairSubject);
  sh(root, "git", "checkout", "main");
  sh(root, "git", "merge", "--no-ff", "side", "-m", repairSubject);
  assert.deepEqual((await resume(root, prior)).outputs, ordinary);
  commitFiles(
    root,
    { "hooks/BUILD-SHA256SUMS": runtimeSums("c") },
    repairSubject,
  );
  commitEmpty(root, "docs: after repair");
  const result = await resume(root, prior);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(result.outputs, { ...ordinary, mode: "repair" });
  assert.deepEqual((await resume(root, current)).outputs, {
    mode: "analyze",
    ...emptyIdentity,
  });
  sh(root, "git", "tag", "-d", "v1.3.0");
  assert.deepEqual((await resume(root, prior)).outputs, ordinary);
});

test("repair rejects protected changes even if later reverted, or introduced after squash", async () => {
  const { root, sha } = repairBase();
  sh(root, "git", "tag", "v1.3.0");
  const path = "hooks/hooks.copilot.json";
  const bad = commitFiles(root, { [path]: "other" }, repairSubject);
  commitFiles(root, { [path]: "reviewed\n" }, "docs: restore");
  for (const revision of [bad, head(root)]) {
    const result = await resume(root, prior, revision);
    assert.equal(result.code, 1);
    assert.match(
      result.stderr,
      /hooks\/hooks.copilot.json: protected repair file changed/,
    );
  }
  sh(root, "git", "checkout", "--detach", sha);
  commitEmpty(root, repairSubject);
  sh(root, "git", "update-index", "--chmod=-x", "bin/agx");
  sh(root, "git", "commit", "-m", "chore: changed launcher mode");
  const result = await resume(root, prior);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /bin\/agx: protected repair file changed/);
});

test("repair rejects a protected-file change in a commit preceding the matching repair squash", async () => {
  const { root } = repairBase();
  sh(root, "git", "tag", "v1.3.0");
  const path = "hooks/hooks.copilot.json";
  commitFiles(
    root,
    { [path]: "modified before repair" },
    "docs: drift before repair",
  );
  commitFiles(
    root,
    { "hooks/BUILD-SHA256SUMS": runtimeSums("c") },
    repairSubject,
  );
  await refuses(
    root,
    prior,
    /hooks\/hooks\.copilot\.json: protected repair file changed/,
  );
});

test("repair rejects an earlier matching repair commit that changed a protected file even after a restore and second clean repair", async () => {
  const { root } = repairBase();
  sh(root, "git", "tag", "v1.3.0");
  const path = "hooks/hooks.copilot.json";
  commitFiles(root, { [path]: "modified in first repair" }, repairSubject);
  commitFiles(root, { [path]: "reviewed\n" }, "docs: restore protected file");
  commitFiles(
    root,
    { "hooks/BUILD-SHA256SUMS": runtimeSums("c") },
    "fix(release): recover v1.3.0 second clean attempt",
  );
  await refuses(
    root,
    prior,
    /hooks\/hooks\.copilot\.json: protected repair file changed/,
  );
});
