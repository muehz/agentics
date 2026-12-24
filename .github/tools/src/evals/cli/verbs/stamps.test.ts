import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import {
  createSandbox,
  tinyCheckout,
  type Sandbox,
} from "../../testing/fixture.ts";
import { cleanEnv, resolveCli, runCli } from "../../testing/run-cli.ts";
import { computeRootDigest } from "../../digest/digest.ts";
import { fakeIo } from "../testing/fake-io.ts";
import { run } from "./stamps.ts";

function record(
  statuses: Record<string, string>,
  methods: Record<string, string> = {},
  digests?: ReadonlyMap<string, string>,
): string {
  return (
    "model-ladders-reviewed: 2026-01-01\nsettings:\n  copilot-model: gpt-test\n  copilot-version: 1.0.0\nskills:\n" +
    Object.entries(statuses)
      .map(([name, status]) => {
        const method = Object.hasOwn(methods, name)
          ? methods[name]!
          : status === "passing" || status === "needs-revision"
            ? "separate-provider-v1"
            : "";
        return (
          `  ${name}:\n    last-evaluated: ${status === "not-run" ? "never" : "2026-01-01"}\n    eval-status: ${status}\n` +
          (status === "passing"
            ? `    eval-digest: ${digests?.get(name) ?? "0".repeat(64)}\n`
            : "") +
          (method ? `    grading-method: ${method}\n` : "")
        );
      })
      .join("")
  );
}

function asset(sandbox: Sandbox, name: string): void {
  sandbox.write(`skills/${name}/SKILL.md`, `# ${name}\n`);
  sandbox.write(`.github/evals/skills/${name}.md`, `# ${name} bank\n`);
}

function commit(sandbox: Sandbox, name: string, day: number): string {
  sandbox.commitAll(name, `2026-01-${String(day).padStart(2, "0")}T00:00:00Z`);
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: sandbox.root,
    encoding: "utf8",
  }).trim();
}

function heading(base: string, head: string): string {
  return `## Eval stamp changes\n\nCompared merge base \`${base.slice(0, 12)}\` with \`${head.slice(0, 12)}\`.\n`;
}

test("reports passing resets with exact Markdown and abbreviated commit ids", async () => {
  const sandbox = createSandbox();
  try {
    sandbox.initGit();
    sandbox.write(".claude-plugin/plugin.json", "{}\n");
    asset(sandbox, "alpha");
    sandbox.write(".github/evals/skills.yaml", record({ alpha: "passing" }));
    const base = commit(sandbox, "base", 1);
    sandbox.write(".github/evals/skills.yaml", record({ alpha: "not-run" }));
    const head = commit(sandbox, "head", 2);
    const expected =
      heading(base, head) +
      "\n### Moved from passing\n\n- `skills/alpha/SKILL.md`: passing -> not-run\n" +
      "\n### Content changed while not-run\n\nnone\n";
    for (const explicitRepo of [true, false]) {
      const io = fakeIo({ cwd: sandbox.root, env: {} });
      const argv = ["--base", base, "--head", head];
      if (explicitRepo) argv.push("--repo", sandbox.root);
      assert.equal(await run(argv, io), 0);
      assert.equal(io.stdoutText, expected);
      assert.equal(io.stderrText, "");
    }
  } finally {
    sandbox.dispose();
  }
});

test("reports edited, new and missing-base-bank assets in Go order", async () => {
  const sandbox = createSandbox();
  try {
    sandbox.initGit();
    asset(sandbox, "alpha");
    asset(sandbox, "gamma");
    sandbox.remove(".github/evals/skills/gamma.md");
    sandbox.write(
      ".github/evals/skills.yaml",
      record({ alpha: "not-run", gamma: "not-run" }),
    );
    const base = commit(sandbox, "base", 1);
    sandbox.write("skills/alpha/SKILL.md", "edited\n");
    asset(sandbox, "beta");
    sandbox.write(".github/evals/skills/gamma.md", "new bank\n");
    sandbox.write(
      ".github/evals/skills.yaml",
      record({ alpha: "not-run", beta: "not-run", gamma: "not-run" }),
    );
    const head = commit(sandbox, "head", 2);
    const io = fakeIo({ cwd: tmpdir(), env: {} });
    assert.equal(
      await run(["--base", base, "--head", head, "--repo", sandbox.root], io),
      0,
    );
    assert.equal(
      io.stdoutText,
      heading(base, head) +
        "\n### Moved from passing\n\nnone\n" +
        "\n### Content changed while not-run\n\n" +
        "- `skills/alpha/SKILL.md`\n" +
        "- `skills/beta/SKILL.md` (new)\n" +
        "- `skills/gamma/SKILL.md` (.github/evals/skills/gamma.md missing at the merge base)\n",
    );
    assert.equal(io.stderrText, "");
  } finally {
    sandbox.dispose();
  }
});

test("negative: a printed non-comparable report exits zero", async () => {
  const sandbox = createSandbox();
  try {
    sandbox.initGit();
    asset(sandbox, "alpha");
    const base = commit(sandbox, "before record", 1);
    sandbox.write(".github/evals/skills.yaml", record({ alpha: "not-run" }));
    const head = commit(sandbox, "record added", 2);
    const io = fakeIo({ cwd: sandbox.root, env: {} });
    assert.equal(
      await run(["--base", base, "--head", head, "--repo", sandbox.root], io),
      0,
      "exit must stay 0",
    );
    assert.equal(
      io.stdoutText,
      heading(base, head) +
        "\nnot comparable: base predates .github/evals/skills.yaml; merge or rebase main\n",
    );
    assert.equal(io.stderrText, "");
  } finally {
    sandbox.dispose();
  }
});

test("reports missing refs and validates required flags before checkout discovery", async () => {
  const sandbox = createSandbox();
  try {
    sandbox.initGit();
    sandbox.write("file", "x");
    const head = commit(sandbox, "head", 1);
    const io = fakeIo({ cwd: sandbox.root, env: {} });
    assert.equal(
      await run(["--base", head, "--head", "nope", "--repo", sandbox.root], io),
      1,
    );
    assert.equal(
      io.stderrText,
      `evals stamps: resolve "nope": no commit by that name in ${sandbox.root}\n`,
    );
    assert.equal(io.stdoutText, "");
    for (const argv of [
      [],
      ["--base", "x"],
      ["--base", "", "--head", "y"],
      ["--base", "x", "--head", "y", "extra"],
    ]) {
      const invalid = fakeIo({ cwd: tmpdir(), env: {} });
      assert.equal(await run(argv, invalid), 2);
      assert.equal(
        invalid.stderrText,
        "evals stamps: --base and --head are required\n",
      );
      assert.equal(invalid.stdoutText, "");
    }
    const missing = fakeIo({ cwd: tmpdir(), env: {} });
    assert.equal(await run(["--base", "x", "--head", "y"], missing), 2);
    assert.equal(
      missing.stderrText,
      "evals stamps: no checkout found; pass --repo\n",
    );
  } finally {
    sandbox.dispose();
  }
});

test("prints Go-compatible help and flag errors", async () => {
  const expected =
    "Usage of evals stamps:\n" +
    "  -base string\n    \tbase ref; the report starts at its merge base with --head\n" +
    "  -head string\n    \thead ref\n" +
    "  -repo string\n    \tagentics checkout root\n";
  const io = fakeIo({ cwd: join(tmpdir(), "not-a-checkout"), env: {} });
  assert.equal(await run(["-h"], io), 0);
  assert.equal(io.stdoutText, expected);
  assert.equal(io.stderrText, "");
  const invalid = fakeIo({ cwd: tmpdir(), env: {} });
  assert.equal(await run(["--bogus"], invalid), 2);
  assert.equal(
    invalid.stderrText,
    `flag provided but not defined: -bogus\n${expected}`,
  );
  assert.equal(invalid.stdoutText, "");
});

function fixtureGit(sandbox: Sandbox, args: string[]): Buffer {
  return execFileSync(
    "git",
    [
      "-C",
      sandbox.root,
      "-c",
      "user.name=Agentics Fixture",
      "-c",
      "user.email=fixture@example.com",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.autocrlf=false",
      ...args,
    ],
    {
      env: {
        ...cleanEnv(),
        GIT_CONFIG_GLOBAL: join(sandbox.root, "..", "gitconfig"),
        GIT_CONFIG_SYSTEM: join(sandbox.root, "..", "gitconfig"),
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_DATE: "2026-01-05T00:00:00Z",
        GIT_COMMITTER_DATE: "2026-01-05T00:00:00Z",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
}

async function actualStamps(sandbox: Sandbox, args: string[]): Promise<string> {
  const result = await runCli(
    resolveCli(),
    ["stamps", "--repo", sandbox.root, ...args],
    { cwd: sandbox.root, timeoutMs: 50000 },
  );
  assert.equal(result.timedOut, false);
  assert.equal(result.signal, null);
  assert.equal(result.exitCode, 0, result.stderr.toString());
  assert.equal(result.stderr.toString(), "");
  return result.stdout.toString();
}

test("digest, check and stamps agree on owned guidance, cross-skill links and unrelated edits", async () => {
  const s = createSandbox();
  try {
    s.initGit();
    tinyCheckout(s, { repoRoot: process.cwd() });
    const names = ["alpha", "beta", "gamma"];
    const asset = "skills/alpha/SKILL.md";
    const ownedTemplate = "skills/alpha/templates/template.txt";
    const guide = "skills/beta/references/guide.md";
    const yaml = ".github/evals/skills.yaml";
    const initial = record({
      alpha: "not-run",
      beta: "not-run",
      gamma: "not-run",
    });
    s.write(yaml, initial);
    for (const path of [asset, ".github/evals/skills/alpha.md"])
      s.write(
        path.replace("alpha", "gamma"),
        s.read(path).toString().replaceAll("alpha", "gamma"),
      );
    s.write(
      asset,
      s.read(asset).toString() +
        "[own](templates/template.txt) [guide](../beta/references/guide.md) [template](../../template.txt)\n",
    );
    s.write(ownedTemplate, "owned template\n");
    s.write("template.txt", "template\n");
    let base = commit(s, "linked inputs", 1);

    async function cli(args: string[], exit = 0) {
      const before = s.read(yaml);
      const result = await runCli(resolveCli(), [...args, "--repo", s.root], {
        cwd: s.root,
      });
      assert.deepEqual(s.read(yaml), before);
      assert.equal(
        result.exitCode,
        exit,
        result.stderr.toString() + result.stdout.toString(),
      );
      assert.equal(result.stderr.toString(), "");
      return result.stdout.toString();
    }
    async function digests() {
      const values = new Map<string, string>();
      for (const name of names) {
        const line = await cli(["digest", "--skill", name]);
        assert.match(line, /^[a-f0-9]{64}\n$/);
        values.set(name, line.trim());
      }
      return values;
    }
    let before = await digests();
    // Independently framed bank, entrypoint, owned guide and owned template,
    // in byte order, excluding beta's guide and the external root template.
    const expectedAlpha = createHash("sha256").update("eval-digest-v3\n");
    for (const rel of [
      ".github/evals/skills/alpha.md",
      "skills/alpha/SKILL.md",
      "skills/alpha/references/guide.md",
      ownedTemplate,
    ]) {
      const normalized = Buffer.from(
        s.read(rel).toString("latin1").replaceAll("\r\n", "\n"),
        "latin1",
      );
      expectedAlpha
        .update(`${Buffer.byteLength(rel)}:${rel}${normalized.length}:`)
        .update(normalized);
    }
    assert.equal(before.get("alpha"), expectedAlpha.digest("hex"));
    let day = 1;
    for (const [path, changed] of [
      [guide, ["beta"]],
      [ownedTemplate, ["alpha"]],
      ["template.txt", []],
      ["unrelated.txt", []],
    ] as const) {
      s.write(path, "changed " + path + "\n");
      const head = commit(s, path, ++day);
      const after = await digests();
      assert.deepEqual(
        names.filter((name) => before.get(name) !== after.get(name)),
        changed,
      );
      s.write(
        yaml,
        record(
          { alpha: "passing", beta: "passing", gamma: "passing" },
          {},
          before,
        ),
      );
      const output = await cli(["check", "--json"], changed.length ? 1 : 0);
      const rows = output
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.deepEqual(rows.pop(), { done: true, failures: changed.length });
      assert.deepEqual(
        rows,
        changed.map((name) => ({
          rule: "eval-digest",
          path: yaml,
          message:
            "skills." +
            name +
            ": passing evaluation does not match current content; re-evaluate or set not-run",
        })),
      );
      assert.equal(
        await cli(["stamps", "--base", "HEAD~1", "--head", "HEAD"]),
        heading(base, head) +
          "\n### Moved from passing\n\nnone\n\n### Content changed while not-run\n\n" +
          (changed
            .map((name) => "- `skills/" + name + "/SKILL.md`\n")
            .join("") || "none\n"),
      );
      s.write(yaml, initial);
      base = head;
      before = after;
    }
  } finally {
    s.dispose();
  }
});

test("the actual stamps CLI omits grading-method tables when all evaluated entries use separate-provider-v1", async () => {
  const sandbox = createSandbox();
  try {
    sandbox.initGit();
    for (const name of [
      "alpha",
      "alpha-extra",
      "delta",
      "delta-extra",
      "same-method",
      "unrecorded",
      "waiting",
    ])
      asset(sandbox, name);
    sandbox.write(
      ".github/evals/skills.yaml",
      record({
        alpha: "passing",
        "alpha-extra": "passing",
        delta: "not-run",
        "delta-extra": "not-run",
        "head-only": "passing",
        "same-method": "passing",
        waiting: "passing",
      }),
    );
    const base = commit(sandbox, "base with separate-provider-v1", 1);
    asset(sandbox, "head-only");
    sandbox.write("skills/delta/SKILL.md", "edited delta\n");
    sandbox.write("skills/delta-extra/SKILL.md", "edited delta-extra\n");
    sandbox.write(
      ".github/evals/skills.yaml",
      record({
        alpha: "needs-revision",
        "alpha-extra": "needs-revision",
        delta: "not-run",
        "delta-extra": "not-run",
        "head-only": "passing",
        "same-method": "passing",
        unrecorded: "passing",
        waiting: "not-run",
      }),
    );
    const head = commit(sandbox, "head with resets and explicit grades", 2);
    assert.equal(
      await actualStamps(sandbox, ["--base", base, "--head", head]),
      heading(base, head) +
        "\n### Moved from passing\n\n" +
        "- `skills/alpha-extra/SKILL.md`: passing -> needs-revision\n" +
        "- `skills/alpha/SKILL.md`: passing -> needs-revision\n" +
        "- `skills/waiting/SKILL.md`: passing -> not-run\n" +
        "\n### Content changed while not-run\n\n" +
        "- `skills/delta-extra/SKILL.md`\n" +
        "- `skills/delta/SKILL.md`\n",
    );
  } finally {
    sandbox.dispose();
  }
});

test("negative: stamps refuses base or head revisions with self-graded-v1 or omitted grading-method", async () => {
  for (const method of ["self-graded-v1", ""]) {
    const sandbox = createSandbox();
    try {
      sandbox.initGit();
      asset(sandbox, "alpha");
      sandbox.write(
        ".github/evals/skills.yaml",
        record({ alpha: "passing" }, { alpha: method }),
      );
      const legacy = commit(sandbox, "legacy base", 1);
      sandbox.write(".github/evals/skills.yaml", record({ alpha: "not-run" }));
      const validHead = commit(sandbox, "valid head", 2);
      const io = fakeIo({ cwd: sandbox.root, env: {} });
      assert.equal(
        await run(
          ["--base", legacy, "--head", validHead, "--repo", sandbox.root],
          io,
        ),
        1,
      );
      assert.equal(io.stdoutText, "");
      assert.match(
        io.stderrText,
        /^evals stamps: base: \.github\/evals\/skills\.yaml: skills\.alpha\.grading-method must be separate-provider-v1/,
      );
    } finally {
      sandbox.dispose();
    }
  }
});

test(
  "merge-ref parents report the PR head without charging main's reset",
  { timeout: 60000 },
  async () => {
    const sandbox = createSandbox();
    try {
      sandbox.initGit();
      asset(sandbox, "alpha");
      sandbox.write(".github/evals/skills.yaml", record({ alpha: "passing" }));
      const stale = commit(sandbox, "stale event base", 1);
      fixtureGit(sandbox, ["checkout", "-b", "feature"]);
      sandbox.write("README.md", "feature work\n");
      commit(sandbox, "feature work", 2);
      fixtureGit(sandbox, ["checkout", "main"]);
      sandbox.write("skills/alpha/SKILL.md", "edited on main\n");
      sandbox.write(".github/evals/skills.yaml", record({ alpha: "not-run" }));
      const main = commit(sandbox, "main reset", 3);
      fixtureGit(sandbox, ["checkout", "feature"]);
      fixtureGit(sandbox, ["merge", "--no-edit", "main"]);
      const head = fixtureGit(sandbox, ["rev-parse", "HEAD"]).toString().trim();
      fixtureGit(sandbox, ["checkout", "main"]);
      fixtureGit(sandbox, ["merge", "--no-ff", "--no-edit", "feature"]);
      const merge = fixtureGit(sandbox, ["rev-parse", "HEAD"])
        .toString()
        .trim();
      assert.equal(
        fixtureGit(sandbox, ["rev-parse", "HEAD^1"]).toString().trim(),
        main,
      );
      assert.equal(
        fixtureGit(sandbox, ["rev-parse", "HEAD^2"]).toString().trim(),
        head,
      );
      assert.notEqual(merge, head);
      assert.equal(
        await actualStamps(sandbox, ["--base", "HEAD^1", "--head", "HEAD^2"]),
        heading(main, head) +
          "\n### Moved from passing\n\nnone\n\n### Content changed while not-run\n\nnone\n",
      );
      assert.equal(
        await actualStamps(sandbox, ["--base", stale, "--head", head]),
        heading(stale, head) +
          "\n### Moved from passing\n\n- `skills/alpha/SKILL.md`: passing -> not-run\n\n### Content changed while not-run\n\nnone\n",
      );
      assert.equal(
        fixtureGit(sandbox, ["rev-parse", "HEAD"]).toString().trim(),
        merge,
      );
      assert.equal(
        fixtureGit(sandbox, ["status", "--porcelain"]).toString(),
        "",
      );
    } finally {
      sandbox.dispose();
    }
  },
);

test(
  "one actual stamps command reports none in both sections for date and README edits",
  { timeout: 60000 },
  async () => {
    const sandbox = createSandbox();
    try {
      sandbox.initGit();
      asset(sandbox, "beta");
      asset(sandbox, "gamma");
      const original = record({ beta: "not-run", gamma: "passing" }).replace(
        "last-evaluated: never",
        "last-evaluated: 2026-09-01",
      );
      sandbox.write(".github/evals/skills.yaml", original);
      const base = commit(sandbox, "base", 1);
      sandbox.write(
        ".github/evals/skills.yaml",
        original.replace(
          "last-evaluated: 2026-09-01",
          "last-evaluated: 2026-09-29",
        ),
      );
      sandbox.write("README.md", "unrelated\n");
      const head = commit(sandbox, "record date and README only", 2);
      assert.equal(
        await actualStamps(sandbox, ["--base", base, "--head", head]),
        heading(base, head) +
          "\n### Moved from passing\n\nnone\n\n### Content changed while not-run\n\nnone\n",
      );
      assert.equal(
        fixtureGit(sandbox, ["status", "--porcelain"]).toString(),
        "",
      );
    } finally {
      sandbox.dispose();
    }
  },
);

test(
  "the actual stamps CLI reads CRLF records at refs despite a dirty record",
  { timeout: 60000 },
  async () => {
    const sandbox = createSandbox();
    try {
      sandbox.initGit();
      asset(sandbox, "alpha");
      const baseRecord = record({ alpha: "passing" }).replaceAll("\n", "\r\n");
      sandbox.write(".github/evals/skills.yaml", baseRecord);
      const base = commit(sandbox, "CRLF base", 1);
      sandbox.write("skills/alpha/SKILL.md", "edited\n");
      const headRecord = record({ alpha: "not-run" }).replaceAll("\n", "\r\n");
      sandbox.write(".github/evals/skills.yaml", headRecord);
      const head = commit(sandbox, "CRLF head", 2);
      assert.deepEqual(
        fixtureGit(sandbox, [
          "cat-file",
          "-p",
          `${base}:.github/evals/skills.yaml`,
        ]),
        Buffer.from(baseRecord),
      );
      assert.deepEqual(
        fixtureGit(sandbox, [
          "cat-file",
          "-p",
          `${head}:.github/evals/skills.yaml`,
        ]),
        Buffer.from(headRecord),
      );
      assert.ok(headRecord.includes("\r\n"));
      sandbox.write(
        ".github/evals/skills.yaml",
        "dirty record must not be read\n",
      );
      assert.equal(
        await actualStamps(sandbox, ["--base", base, "--head", head]),
        heading(base, head) +
          "\n### Moved from passing\n\n- `skills/alpha/SKILL.md`: passing -> not-run\n\n### Content changed while not-run\n\nnone\n",
      );
      assert.equal(
        sandbox.read(".github/evals/skills.yaml").toString(),
        "dirty record must not be read\n",
      );
      assert.equal(
        fixtureGit(sandbox, ["rev-parse", "HEAD"]).toString().trim(),
        head,
      );
    } finally {
      sandbox.dispose();
    }
  },
);

test(
  "the actual stamps CLI detects committed reference edits while the worktree holds old bytes",
  { timeout: 60000 },
  async () => {
    const sandbox = createSandbox();
    try {
      sandbox.initGit();
      sandbox.write("skills/beta/SKILL.md", "Skill\n");
      sandbox.write(".github/evals/skills/beta.md", "Bank\n");
      sandbox.write("skills/beta/references/sub/a.txt", "Reference\r\n");
      sandbox.write(".github/evals/skills.yaml", record({ beta: "not-run" }));
      const base = commit(sandbox, "reference base", 1);
      const baseDigest = computeRootDigest(sandbox.root, "beta");
      sandbox.write("skills/beta/references/sub/a.txt", "Changed\r\n");
      const head = commit(sandbox, "reference changed", 2);
      assert.notEqual(computeRootDigest(sandbox.root, "beta"), baseDigest);
      assert.deepEqual(
        fixtureGit(sandbox, [
          "cat-file",
          "-p",
          `${head}:skills/beta/references/sub/a.txt`,
        ]),
        Buffer.from("Changed\r\n"),
      );
      sandbox.write("skills/beta/references/sub/a.txt", "Reference\r\n");
      assert.equal(computeRootDigest(sandbox.root, "beta"), baseDigest);
      assert.equal(
        await actualStamps(sandbox, ["--base", base, "--head", head]),
        heading(base, head) +
          "\n### Moved from passing\n\nnone\n\n### Content changed while not-run\n\n- `skills/beta/SKILL.md`\n",
      );
      assert.deepEqual(
        sandbox.read("skills/beta/references/sub/a.txt"),
        Buffer.from("Reference\r\n"),
      );
    } finally {
      sandbox.dispose();
    }
  },
);
