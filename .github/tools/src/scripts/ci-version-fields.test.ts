import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  fixtureGitEnv,
  git as fixtureGit,
} from "../conformance/testing/git-checkout.ts";
import { checkVersionFields } from "./ci-version-fields.ts";
import {
  lookupWorkflowStep,
  type WorkflowStepData,
} from "./testing/workflow-steps.ts";

const ROOT = path.resolve(import.meta.dirname, "../../../..");
const WORKFLOW_FILE = ".github/workflows/validate.yml";
const WORKFLOW = path.join(ROOT, WORKFLOW_FILE);
const RUN = "node .github/tools/src/scripts/ci-version-fields.ts";
const STEP_NAME = "Reject a changed version field";

// The step hands the base commit to the module through BASE_SHA and nothing else.
function assertWiring(source: string) {
  const selected = lookupWorkflowStep(
    source,
    WORKFLOW_FILE,
    "pr-version-fields",
    STEP_NAME,
  );
  const { step } = selected;
  assert.equal(step.run?.trim(), RUN, `${STEP_NAME}: run must be the module`);
  assert.deepEqual(
    step.env,
    { BASE_SHA: "${{ github.event.pull_request.base.sha }}" },
    `${STEP_NAME}: env must be BASE_SHA only`,
  );
  return selected;
}

test("the step runs the module with BASE_SHA as its only input", () => {
  assertWiring(fs.readFileSync(WORKFLOW, "utf8"));
});

test("negative: the wiring check rejects another command and a changed env", () => {
  const source = fs.readFileSync(WORKFLOW, "utf8");
  const swap = (from: string, to: string) => source.replace(from, () => to);
  const cases = [
    [
      "the old inline script restored",
      swap(
        `        run: ${RUN}\n`,
        "        run: |\n          node <<'NODE'\n          NODE\n",
      ),
    ],
    [
      "a changed module path",
      swap(RUN, "node .github/tools/src/scripts/ci-version-field.ts"),
    ],
    [
      "a dropped BASE_SHA",
      swap(
        "          BASE_SHA: ${{ github.event.pull_request.base.sha }}\n        run: node .github/tools/src/scripts/ci-version-fields.ts",
        "        run: node .github/tools/src/scripts/ci-version-fields.ts",
      ),
    ],
    [
      "an extra env value",
      swap(
        "          BASE_SHA: ${{ github.event.pull_request.base.sha }}\n        run: node .github/tools/src/scripts/ci-version-fields.ts",
        "          BASE_SHA: ${{ github.event.pull_request.base.sha }}\n          OTHER: x\n        run: node .github/tools/src/scripts/ci-version-fields.ts",
      ),
    ],
  ] as const;
  for (const [name, mutated] of cases) {
    assert.notEqual(mutated, source, `${name}: the mutation changed nothing`);
    assert.throws(
      () => assertWiring(mutated),
      /Reject a changed version/,
      name,
    );
  }
});

const MANIFESTS = [
  ".claude-plugin/marketplace.json",
  ".claude-plugin/plugin.json",
  ".codex-plugin/plugin.json",
  ".github/plugin/plugin.json",
  ".antigravity-plugin/plugin.json",
];

const SHIPPED = "hooks/SHA256SUMS";
const BUILD = "hooks/BUILD-SHA256SUMS";
const sums = fs.readFileSync(path.join(ROOT, SHIPPED), "utf8");
const changedSums = (sums.startsWith("0") ? "1" : "0") + sums.slice(1);

// The base holds all five manifests at version 1.2.3 and both checksum records.
function fixture(t: test.TestContext, name = "agentics") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentics-vf-unit-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    fixtureGit(
      root,
      "-c",
      "user.email=t@example.invalid",
      "-c",
      "user.name=t",
      ...args,
    ).trim();
  git("init", "--quiet", "-b", "main");
  for (const rel of MANIFESTS) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    const doc = rel.endsWith("marketplace.json")
      ? { plugins: [{ name, version: "1.2.3" }] }
      : { name, version: "1.2.3" };
    fs.writeFileSync(path.join(root, rel), JSON.stringify(doc));
  }
  fs.mkdirSync(path.join(root, "hooks"));
  for (const file of [SHIPPED, BUILD])
    fs.writeFileSync(path.join(root, file), sums);
  git("add", "-A");
  git("commit", "--quiet", "-m", "base");
  return { root, git, base: git("rev-parse", "HEAD") };
}

function check(root: string, baseSha: string | undefined) {
  const lines: string[] = [];
  const status = checkVersionFields({
    env: { ...fixtureGitEnv(), BASE_SHA: baseSha },
    cwd: root,
    write: (line) => lines.push(line),
  });
  return { status, lines };
}

test("the read-only version job runs the version CLI in its checkout", (t) => {
  const selected = assertWiring(fs.readFileSync(WORKFLOW, "utf8"));
  assert.deepEqual(selected.job.permissions, { contents: "read" });
  assert.equal(selected.job.if, "github.event_name == 'pull_request'");
  const steps = selected.job.steps as WorkflowStepData[];
  const checkout = steps.find((step) =>
    step.uses?.startsWith("actions/checkout@"),
  );
  assert.ok(checkout);
  assert.ok(steps.indexOf(checkout) < steps.indexOf(selected.step));
  assert.deepEqual(checkout.with, {
    "persist-credentials": false,
    "fetch-depth": 0,
  });

  const { root, base, git } = fixture(t);
  const [, module] = selected.step.run!.trim().split(" ");
  const files = [
    module!,
    ".github/tools/src/plugin-manifests.ts",
    ".github/tools/package.json",
  ];
  for (const file of files)
    fs.cpSync(path.join(ROOT, file), path.join(root, file));
  git("add", "--", ...files);
  git("commit", "--quiet", "-m", "checked-out version command");
  assert.equal(
    fs.existsSync(path.join(root, ".github/tools/node_modules")),
    false,
  );
  const run = (status: number) => {
    const expected = check(root, base);
    const invoked = spawnSync(process.execPath, [module!], {
      cwd: root,
      env: { ...fixtureGitEnv(), BASE_SHA: base },
      encoding: "utf8",
    });
    assert.ifError(invoked.error);
    assert.equal(invoked.status, status);
    assert.equal(invoked.status, expected.status);
    assert.equal(invoked.stdout, expected.lines.join("\n") + "\n");
    assert.equal(invoked.stderr, "");
  };
  run(0);
  fs.writeFileSync(
    path.join(root, ".codex-plugin/plugin.json"),
    JSON.stringify({ name: "agentics", version: "1.3.0" }),
  );
  git("commit", "--quiet", "-am", "change a version");
  run(1);
});

test("an unchanged checkout exits 0 and says so", (t) => {
  const { root, base } = fixture(t);
  assert.deepEqual(check(root, base), {
    status: 0,
    lines: ["Version fields: unchanged."],
  });
});

test("a rename preserves the marketplace version check across revisions", (t) => {
  const { root, base, git } = fixture(t, "previous-plugin");
  const writeMarketplace = (version: string) => {
    fs.writeFileSync(
      path.join(root, ".claude-plugin/marketplace.json"),
      JSON.stringify({
        plugins: [
          { name: "previous-plugin", version: "1.2.3" },
          { name: "agentics", version },
        ],
      }),
    );
  };
  fs.writeFileSync(
    path.join(root, ".claude-plugin/plugin.json"),
    JSON.stringify({ name: "agentics", version: "1.2.3" }),
  );
  writeMarketplace("1.2.3");
  git("commit", "--quiet", "-am", "rename the plugin");
  assert.equal(check(root, base).status, 0);

  writeMarketplace("1.2.4");
  git("commit", "--quiet", "-am", "change the renamed marketplace version");
  const result = check(root, base);
  assert.equal(result.status, 1);
  assert.match(
    result.lines[0]!,
    /changes the plugin version from "1\.2\.3" to "1\.2\.4"/,
  );
});

test("a BASE_SHA that is unset or the wrong shape exits 1 as an error line", (t) => {
  const { root } = fixture(t);
  for (const value of [undefined, "", "main", "A".repeat(40), "a".repeat(39)]) {
    const { status, lines } = check(root, value);
    assert.equal(status, 1, String(value));
    assert.deepEqual(lines, [
      "::error::BASE_SHA must be a 40-character lowercase hex commit id.",
    ]);
  }
});

test("a changed version exits 1 and names the file and both versions", (t) => {
  const { root, git, base } = fixture(t);
  fs.writeFileSync(
    path.join(root, ".codex-plugin/plugin.json"),
    JSON.stringify({ name: "agentics", version: "1.3.0" }),
  );
  git("commit", "--quiet", "-am", "bump");
  const { status, lines } = check(root, base);
  assert.equal(status, 1);
  assert.equal(lines.length, 1);
  assert.match(
    lines[0]!,
    /^::error::\.codex-plugin\/plugin\.json changes the plugin version from "1\.2\.3" to "1\.3\.0"; only the release commit/,
  );
});

test("a base commit missing from a non-merge checkout exits 1", (t) => {
  const { root } = fixture(t);
  const { status, lines } = check(root, "a".repeat(40));
  assert.equal(status, 1);
  assert.match(lines[0]!, /^::error::The base commit a{40} is not in this/);
});

test("on a merge commit the baseline is the first parent, not BASE_SHA", (t) => {
  const { root, git } = fixture(t);
  git("checkout", "--quiet", "-b", "pr");
  fs.writeFileSync(path.join(root, "notes.txt"), "x");
  git("add", "-A");
  git("commit", "--quiet", "-m", "pull request");
  git("checkout", "--quiet", "main");
  fs.writeFileSync(
    path.join(root, ".claude-plugin/plugin.json"),
    JSON.stringify({ name: "agentics", version: "1.4.0" }),
  );
  git("commit", "--quiet", "-am", "main moves on");
  git("checkout", "--quiet", "-b", "merge-ref");
  git("merge", "--quiet", "--no-ff", "-m", "merge", "pr");
  // A BASE_SHA absent from the checkout would fail a non-merge run, so passing proves it is not consulted.
  assert.deepEqual(check(root, "a".repeat(40)), {
    status: 0,
    lines: ["Version fields: unchanged."],
  });
});

function runGuard({ root, base }: ReturnType<typeof fixture>) {
  const { status, lines } = check(root, base);
  return {
    status,
    stdout: lines.length > 0 ? `${lines.join("\n")}\n` : "",
    stderr: "",
  };
}

function assertShippedRejection(
  fx: ReturnType<typeof fixture>,
  reason: RegExp,
) {
  const { status, stdout } = runGuard(fx);
  assert.equal(status, 1, stdout);
  assert.match(stdout, /^::error::.*hooks\/SHA256SUMS\b/);
  assert.match(stdout, reason);
}

function mergeEdit(
  fx: ReturnType<typeof fixture>,
  file: string,
  contents: string,
) {
  const { root, git } = fx;
  git("checkout", "--quiet", "-b", "pr");
  fs.writeFileSync(path.join(root, file), contents);
  git("commit", "--quiet", "-am", "pull request");
  git("checkout", "--quiet", "main");
  git("merge", "--quiet", "--no-ff", "-m", "merge", "pr");
}

const changedBlob =
  /\b(changes?|changed|differs?|mismatch|modified|does not match)\b/i;

test("a merge changing only the build checksums passes", (t) => {
  const fx = fixture(t);
  mergeEdit(fx, BUILD, changedSums);
  const { status, stdout } = runGuard(fx);
  assert.equal(status, 0, stdout);
});

test("a merge changing one shipped digit fails even with a restored worktree", (t) => {
  const fx = fixture(t);
  mergeEdit(fx, SHIPPED, changedSums);
  fs.writeFileSync(path.join(fx.root, SHIPPED), sums);
  assertShippedRejection(fx, changedBlob);
});

test("a merge matching stale BASE_SHA fails when its first parent has different checksums", (t) => {
  const fx = fixture(t);
  const { root, git, base } = fx;
  fs.writeFileSync(path.join(root, SHIPPED), changedSums);
  git("commit", "--quiet", "-am", "main moves on");
  mergeEdit(fx, SHIPPED, sums);
  const blob = (rev: string) => git("rev-parse", `${rev}:${SHIPPED}`);
  assert.equal(blob("HEAD"), blob(base));
  assert.notEqual(blob("HEAD"), blob("HEAD^1"));
  assertShippedRejection(fx, changedBlob);
});

test("a non-merge compares shipped checksums to BASE_SHA across follow-up commits", (t) => {
  const fx = fixture(t);
  fs.writeFileSync(path.join(fx.root, SHIPPED), changedSums);
  fx.git("commit", "--quiet", "-am", "change shipped digest");
  fx.git("commit", "--quiet", "--allow-empty", "-m", "follow-up");
  assertShippedRejection(fx, changedBlob);
});

test("deleting the shipped checksums fails", (t) => {
  const fx = fixture(t);
  fx.git("rm", "--cached", SHIPPED);
  fx.git("commit", "--quiet", "-m", "delete shipped checksums");
  assertShippedRejection(fx, /deleted|missing|absent|not found/i);
});

for (const [mode, reason] of [
  ["120000", /120000|symlink|symbolic link/i],
  ["100755", /100755|executable/i],
] as const) {
  for (const side of ["HEAD", "base", "both"]) {
    test(`shipped mode ${mode} at ${side} fails with identical blob bytes`, (t) => {
      const fx = fixture(t);
      const { git } = fx;
      const blob = git("rev-parse", `HEAD:${SHIPPED}`);
      // Set the Git mode directly so even the symlink keeps the original blob.
      git("update-index", "--cacheinfo", `${mode},${blob},${SHIPPED}`);
      git("commit", "--quiet", "-m", "change shipped mode");
      const base = side === "HEAD" ? fx.base : git("rev-parse", "HEAD");
      if (side === "base") {
        git("update-index", "--cacheinfo", `100644,${blob},${SHIPPED}`);
        git("commit", "--quiet", "-m", "restore regular file");
      }
      assertShippedRejection({ ...fx, base }, reason);
    });
  }
}

test("an unreadable shipped base blob fails even with a readable HEAD", (t) => {
  const fx = fixture(t);
  const { root, git } = fx;
  // Give the base its own loose blob so its removal leaves both HEAD records intact.
  fs.writeFileSync(path.join(root, SHIPPED), changedSums);
  git("commit", "--quiet", "-am", "distinct base digest");
  const base = git("rev-parse", "HEAD");
  const id = git("rev-parse", `${base}:${SHIPPED}`);
  fs.writeFileSync(path.join(root, SHIPPED), sums);
  git("commit", "--quiet", "-am", "restore shipped checksums");
  const file = path.join(root, ".git", "objects", id.slice(0, 2), id.slice(2));
  fs.chmodSync(file, 0o666);
  fs.rmSync(file);
  assertShippedRejection(
    { ...fx, base },
    /base.*read|read.*base|missing.*base|base.*missing/i,
  );
});

test("deleted, newly added, malformed, and versionless manifests enforce fail-closed rules", (t) => {
  // Deleting a manifest fails closed.
  {
    const { root, git, base } = fixture(t);
    git("rm", "--quiet", ".codex-plugin/plugin.json");
    git("commit", "--quiet", "-m", "delete manifest");
    const { status, lines } = check(root, base);
    assert.equal(status, 1);
    assert.match(
      lines[0]!,
      /\.codex-plugin\/plugin\.json is deleted by this pull request/,
    );
  }

  // Newly added manifest matching unchanged canonical passes; mismatched or with canonical changed fails.
  {
    const { root, git } = fixture(t);
    git("rm", "--quiet", ".antigravity-plugin/plugin.json");
    git("commit", "--quiet", "-m", "base without antigravity");
    const base = git("rev-parse", "HEAD");
    fs.mkdirSync(path.join(root, ".antigravity-plugin"), { recursive: true });
    fs.writeFileSync(
      path.join(root, ".antigravity-plugin/plugin.json"),
      JSON.stringify({ name: "agentics", version: "1.2.3" }),
    );
    git("add", ".antigravity-plugin/plugin.json");
    git("commit", "--quiet", "-m", "add matching manifest");
    assert.deepEqual(check(root, base), {
      status: 0,
      lines: ["Version fields: unchanged."],
    });

    fs.writeFileSync(
      path.join(root, ".antigravity-plugin/plugin.json"),
      JSON.stringify({ name: "agentics", version: "1.2.4" }),
    );
    git("commit", "--quiet", "-am", "add mismatched manifest");
    const mismatch = check(root, base);
    assert.equal(mismatch.status, 1);
    assert.match(
      mismatch.lines[0]!,
      /\.antigravity-plugin\/plugin\.json is added by this pull request with plugin version "1\.2\.4"/,
    );

    // Non-string / absent version on newly added manifest also fails and prints "absent".
    fs.writeFileSync(
      path.join(root, ".antigravity-plugin/plugin.json"),
      JSON.stringify({ name: "agentics" }),
    );
    git("commit", "--quiet", "-am", "add versionless manifest");
    const absent = check(root, base);
    assert.equal(absent.status, 1);
    assert.match(absent.lines[0]!, /with plugin version absent/);
  }

  // Malformed JSON or non-object JSON fails closed.
  for (const content of ["{bad json", "[]", "null"]) {
    const { root, git, base } = fixture(t);
    fs.writeFileSync(path.join(root, ".codex-plugin/plugin.json"), content);
    git("commit", "--quiet", "-am", "break manifest json");
    const { status, lines } = check(root, base);
    assert.equal(status, 1, content);
    assert.match(
      lines[0]!,
      /\.codex-plugin\/plugin\.json in this pull request is not a JSON object/,
    );
  }

  // Marketplace with non-array plugins reports absent version vs base "1.2.3".
  {
    const { root, git, base } = fixture(t);
    fs.writeFileSync(
      path.join(root, ".claude-plugin/marketplace.json"),
      JSON.stringify({ plugins: "not-an-array" }),
    );
    git("commit", "--quiet", "-am", "break marketplace plugins");
    const { status, lines } = check(root, base);
    assert.equal(status, 1);
    assert.match(
      lines[0]!,
      /\.claude-plugin\/marketplace\.json changes the plugin version from "1\.2\.3" to absent/,
    );
  }
});
