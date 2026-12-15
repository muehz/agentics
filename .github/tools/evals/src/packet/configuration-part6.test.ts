import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  renameSync as renameRetainedInput,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { canonicalTmpdir } from "../compare/testing/tmp.ts";
import { join } from "node:path";
import { test, after } from "node:test";
import { artifactPrompt } from "./artifact-prompt.ts";
import {
  buildConfiguration,
  type ConfigurationPacketOptions,
} from "./configuration.ts";
import { catalog } from "./catalog.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { RUBRIC_FILE, SKILL_RUNNER_FILE } from "./target.ts";
import type { Root } from "../storage/root.ts";
import {
  expectedConfiguration,
  tree,
  put,
  minimal,
  link,
} from "./testing/configuration.ts";
import { compareBytes } from "../encoding/text.ts";
import {
  agenticsCheckout,
  needsAgenticsCheckout,
} from "../testing/agentics.ts";
import { createSandbox as createRetainedSandbox } from "../testing/fixture.ts";

if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}

test(
  "negative: publication failure preserves captured published bytes and the blocking directory",
  { timeout: 120_000 },
  async (t) => {
    const { options } = minimal(t);
    await assert.rejects(
      buildConfiguration({
        ...options,
        artifactPrompt: (prompt) => {
          mkdirSync(join(options.outputDir, "skills/docs/SKILL.md"), {
            recursive: true,
          });
          return prompt;
        },
      }),
    );
    assert.ok(existsSync(join(options.outputDir, "skills/docs/SKILL.md")));
    const published = tree(options.outputDir);
    assert.ok(Object.keys(published).length > 0);
    for (const [rel, bytes] of Object.entries(published)) {
      const source = /^skills\/docs\/\.SKILL\.md\.[^.]+\.tmp$/.test(rel)
        ? "skills/docs/SKILL.md"
        : rel === "_eval/bank.md"
          ? ".github/evals/skills/docs.md"
          : rel === "_eval/rubric.md"
            ? RUBRIC_FILE
            : rel === "_eval/runner.md"
              ? SKILL_RUNNER_FILE
              : rel;
      if (rel !== "_eval/context.json" && rel !== "prompt.md")
        assert.equal(
          bytes,
          readFileSync(join(options.repoRoot, source)).toString("base64"),
        );
    }
  },
);

for (const [skill, scenario, configuration] of [
  ["prototype", "happy", "with_skill"],
  ["handoff", "edge", "old_skill"],
  ["git", "happy", "without_skill"],
] as const) {
  test(
    `current repository TypeScript ${skill}/${scenario}/${configuration} builds current tree metadata and shared bytes`,
    { timeout: 120_000, skip: needsAgenticsCheckout },
    async (t) => {
      const repository = agenticsCheckout!;
      const scratch = mkdtempSync(
        join(canonicalTmpdir(), "agentics-configuration-current-"),
      );
      t.after(() => rmSync(scratch, { recursive: true, force: true }));
      const snapshot = join(scratch, "snapshot");
      if (configuration === "old_skill") {
        cpSync(
          join(repository, "skills", skill),
          join(snapshot, "skills", skill),
          { recursive: true },
        );
        const asset = `skills/${skill}/SKILL.md`;
        put(
          snapshot,
          asset,
          Buffer.concat([
            readFileSync(join(snapshot, asset)),
            Buffer.from("\nSNAPSHOT MARKER\n"),
          ]),
        );
      }
      const options: ConfigurationPacketOptions = {
        repoRoot: repository,
        snapshotRoot: snapshot,
        skill,
        scenario,
        configuration,
        outputDir: join(scratch, "ts-out"),
        depth: 2,
        artifactPrompt,
      };
      const started = performance.now();
      const operations: Record<string, { calls: number; ms: number }> = {};
      const result = await buildConfiguration(options, {
        catalog: async (root, kind) => {
          for (const method of [
            "open",
            "lstat",
            "stat",
            "readlink",
            "readDir",
          ] as const) {
            const invoke = root[method].bind(root) as (
              ...args: unknown[]
            ) => Promise<unknown>;
            Object.defineProperty(root, method, {
              value: async (...args: unknown[]) => {
                const entry = (operations[method] ??= { calls: 0, ms: 0 });
                entry.calls++;
                const start = performance.now();
                try {
                  return await invoke(...args);
                } finally {
                  entry.ms += performance.now() - start;
                }
              },
            });
          }
          return catalog(root, kind);
        },
      });
      t.diagnostic(
        `native current repository ${skill}/${scenario}/${configuration}: ${(performance.now() - started).toFixed(0)}ms; ${result.inputs.length} inputs`,
      );
      t.diagnostic(JSON.stringify(operations));
      const actualTree = tree(options.outputDir);
      assert.equal(result.files[0], "prompt.md");
      assert.deepEqual(
        result.files.slice(1),
        result.files.slice(1).sort(compareBytes),
      );
      assert.equal(new Set(result.files).size, result.files.length);
      assert.deepEqual(
        Object.keys(actualTree).sort(compareBytes),
        [...result.files].sort(compareBytes),
      );
      assert.deepEqual(
        result.inputs.map((input) => input.path),
        result.files.slice(1),
      );
      assert.deepEqual(
        [...result.sharedInputs.keys()].sort(compareBytes),
        result.inputs
          .filter((input) => input.role === "shared")
          .map((input) => input.path)
          .sort(compareBytes),
      );
      for (const [name, bytes] of result.sharedInputs)
        assert.equal(actualTree[name], bytes.toString("base64"));
      for (const name of [
        "prompt.md",
        "_eval/bank.md",
        "_eval/rubric.md",
        "_eval/context.json",
      ])
        assert.ok(Object.hasOwn(actualTree, name), name);
      const asset = "skills/" + skill + "/SKILL.md";
      if (configuration === "without_skill")
        assert.equal(Object.hasOwn(actualTree, asset), false);
      else
        assert.equal(
          actualTree[asset],
          readFileSync(
            join(configuration === "old_skill" ? snapshot : repository, asset),
          ).toString("base64"),
        );

      if (configuration === "old_skill")
        assert.match(
          readFileSync(
            join(options.outputDir, `skills/${skill}/SKILL.md`),
            "utf8",
          ),
          /SNAPSHOT MARKER/,
        );
    },
  );
}

test(
  "owned directories skip, internal shared aliases preserve lexical paths, and root close errors are ignored",
  { timeout: 120_000 },
  async (t) => {
    const { repo, options } = minimal(t);
    put(
      repo,
      "skills/docs/SKILL.md",
      "[directory](references/directory) [alias](../../alias.md)\n",
    );
    if (!link(t, join(repo, "alias.md"), "outside.md")) return;
    let borrowed: Root | undefined;
    let closes = 0;
    const result = await buildConfiguration(options, {
      catalog: async (root, kind) => {
        borrowed = root;
        const close = root.close.bind(root);
        root.close = async () => {
          closes++;
          await close();
          throw new Error("ignored close failure");
        };
        return catalog(root, kind);
      },
    });
    assert.equal(closes, 1);
    await assert.rejects(borrowed!.open("outside.md"), /file already closed/);
    assert.ok(!result.files.some((name) => name.includes("directory")));
    assert.equal(
      result.sharedInputs.get("alias.md")?.toString(),
      readFileSync(join(repo, "outside.md"), "utf8"),
    );
    assert.ok(!result.files.includes("outside.md"));
  },
);

test(
  "negative: nonregular guidance is refused without blocking on FIFO content",
  {
    skip: process.platform === "win32" ? "POSIX FIFO fixture" : false,
    timeout: 120_000,
  },
  async (t) => {
    const { repo, options } = minimal(t);
    const fifo = join(repo, "skills/docs/references/pipe");
    const made = spawnSync("mkfifo", [fifo], {
      timeout: 2000,
      encoding: "utf8",
    });
    assert.ifError(made.error);
    assert.equal(made.status, 0, made.stderr);
    put(repo, "skills/docs/SKILL.md", "[pipe](references/pipe)\n");
    await assert.rejects(buildConfiguration(options), /not a regular file/);
  },
);

test(
  "negative: renderer-created harness parent collision preserves Go mkdir error and partial state",
  { timeout: 120_000 },
  async (t) => {
    const { scratch, repo, options } = minimal(t);
    const goOutput = join(scratch, "go-collision");
    const oracle = (await expectedConfiguration(
      scratch,
      { ...options, outputDir: goOutput },
      "renderer-collision",
    )) as Awaited<ReturnType<typeof expectedConfiguration>> & {
      Op: string;
      Path: string;
      Detail: string;
      Errno: number;
      Missing: boolean;
    };
    assert.equal(oracle.Op, "mkdir");
    assert.equal(oracle.Path, join(goOutput, "_eval"));
    assert.equal(oracle.Errno, process.platform === "win32" ? 3 : 20);
    assert.equal(
      oracle.Detail,
      process.platform === "win32"
        ? "The system cannot find the path specified."
        : "not a directory",
    );
    let failure: unknown;
    try {
      await buildConfiguration({
        ...options,
        artifactPrompt: (prompt) => {
          assert.equal(existsSync(options.outputDir), false);
          mkdirSync(options.outputDir, { recursive: true });
          put(options.outputDir, "_eval", "SENTINEL\n");
          return prompt;
        },
      });
    } catch (error) {
      failure = error;
    }
    const actual = tree(options.outputDir);
    t.diagnostic(
      `Go errno=${oracle.Errno}; TS files=${JSON.stringify(Object.keys(actual))}`,
    );
    for (const state of [actual]) {
      assert.equal(state._eval, Buffer.from("SENTINEL\n").toString("base64"));
      assert.ok(Object.keys(state).every((name) => !name.startsWith("_eval/")));
      assert.ok(
        Object.keys(state).every((name) =>
          ["_eval", "prompt.md", "skills/docs/SKILL.md"].includes(name),
        ),
      );
      if (state["skills/docs/SKILL.md"] !== undefined)
        assert.equal(
          state["skills/docs/SKILL.md"],
          readFileSync(join(repo, "skills/docs/SKILL.md")).toString("base64"),
        );
    }
    assert.ok(failure instanceof Error);
    assert.equal(
      failure.message,
      oracle.Error.replace(goOutput, options.outputDir),
    );
    assert.equal(isNotExist(failure), oracle.Missing);
  },
);

const retainedPaths = {
  skill: "skills/docs/SKILL.md",
  bank: ".github/evals/skills/docs.md",
  rubric: "skills/forge/references/evals/skill-eval-criteria.md",
  runner: "skills/forge/references/evals/skill-eval-runner-prompt.md",
};
const retainedBank =
  "# Pinned eval scenarios: docs\n\n## happy\n\nrun it\n\n## edge\n\nbreak it\n";

function retainedFixture() {
  const repo = createRetainedSandbox();
  const snapshot = createRetainedSandbox();
  const output = createRetainedSandbox();
  const dispose = () => {
    output.dispose();
    snapshot.dispose();
    repo.dispose();
  };
  try {
    repo.write(
      ".claude-plugin/plugin.json",
      '{"skills":["./skills/docs","./skills/git"]}',
    );
    repo.write(retainedPaths.skill, "CURRENT TARGET");
    repo.write("skills/git/SKILL.md", "OTHER");
    repo.write(retainedPaths.bank, retainedBank);
    repo.write(
      retainedPaths.rubric,
      "# rubric\n\nLinks [nothing](../../SKILL.md) that must not be followed.\n",
    );
    repo.write(retainedPaths.runner, "# runner prompt\n");
    snapshot.write(retainedPaths.skill, "OLD TARGET");
    const options: ConfigurationPacketOptions = {
      repoRoot: repo.root,
      snapshotRoot: snapshot.root,
      outputDir: join(output.root, "packet"),
      skill: "docs",
      scenario: "happy",
      configuration: "with_skill",
      depth: 3,
      artifactPrompt,
    };
    return { repo, snapshot, output, options, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

for (const role of ["bank", "rubric", "runner"] as const) {
  test(
    `retained configuration: controlled ${role} input refuses a relative symlink`,
    { timeout: 120000 },
    async (t) => {
      const fixture = retainedFixture();
      try {
        const rel = retainedPaths[role];
        const destination = join(fixture.repo.root, rel);
        renameRetainedInput(destination, destination + ".real");
        if (
          !link(t, destination, rel.slice(rel.lastIndexOf("/") + 1) + ".real")
        )
          return;
        await assert.rejects(buildConfiguration(fixture.options), {
          message: `controlled input alias ${rel}`,
        });
        assert.equal(existsSync(fixture.options.outputDir), false);
      } finally {
        fixture.dispose();
      }
    },
  );
}

test(
  "retained configuration: identical current and old guidance share the skill identity",
  { timeout: 240000 },
  async () => {
    const fixture = retainedFixture();
    try {
      fixture.repo.write(retainedPaths.skill, "IDENTICAL");
      fixture.snapshot.write(retainedPaths.skill, "IDENTICAL");
      const currentOut = join(fixture.output.root, "current");
      const oldOut = join(fixture.output.root, "old");
      const current = await buildConfiguration({
        ...fixture.options,
        outputDir: currentOut,
      });
      const old = await buildConfiguration({
        ...fixture.options,
        configuration: "old_skill",
        outputDir: oldOut,
      });
      for (const out of [currentOut, oldOut])
        assert.deepEqual(
          readFileSync(join(out, retainedPaths.skill)),
          Buffer.from("IDENTICAL"),
        );
      const expected =
        "sha256:c23113f525a62862045c5a3481a52ee859290b67b7c65e8557c58795f6deabbd";
      assert.equal(current.identity.skill, expected);
      assert.equal(old.identity.skill, expected);
      assert.equal(current.identity.skill, old.identity.skill);
      for (const packet of [current, old])
        assert.deepEqual(
          packet.inputs.filter((input) => input.role === "skill"),
          [{ path: retainedPaths.skill, role: "skill" }],
        );
    } finally {
      fixture.dispose();
    }
  },
);

test(
  "retained configuration: scenarios have distinct scenario and literal context identities",
  { timeout: 240000 },
  async () => {
    const fixture = retainedFixture();
    try {
      fixture.repo.write(retainedPaths.skill, "fixed target guidance");
      const happyOut = join(fixture.output.root, "happy");
      const edgeOut = join(fixture.output.root, "edge");
      const happy = await buildConfiguration({
        ...fixture.options,
        outputDir: happyOut,
      });
      const edge = await buildConfiguration({
        ...fixture.options,
        scenario: "edge",
        outputDir: edgeOut,
      });
      const catalogDigest =
        "sha256:eb8d88311bc7039de996abec8ffc98636c6e3d8d1051facea056008a41e55a11";
      const contexts = [
        [
          happyOut,
          happy,
          '{"Roster":"- git: commit/batch/split changes, worktrees, branching/rebasing guidance","Category":{"Key":"happy","Desc":"a request the skill should handle cleanly, no ambiguity"},"Catalog":"go-fleet-v1","CatalogDigest":"' +
            catalogDigest +
            '"}',
          "sha256:c546d859a66b19c3e11fbbb316be53fd1b9a565dd7862efabe3c01262cab746d",
          "sha256:d04e707606aabbc4f8f19c66d2124700d7c90e5f639e70e9cdbfd97d99d886c4",
        ],
        [
          edgeOut,
          edge,
          '{"Roster":"- git: commit/batch/split changes, worktrees, branching/rebasing guidance","Category":{"Key":"edge","Desc":"incomplete, contradictory, or ambiguous input"},"Catalog":"go-fleet-v1","CatalogDigest":"' +
            catalogDigest +
            '"}',
          "sha256:98e59a60010a87e143eba8c872b78e02d0d0e07bff9ff40a8a80dc7f658bf5a3",
          "sha256:1e88b5067f6f88be61803cbbd537d74b7f554391b08935601834f2b9772b0c41",
        ],
      ] as const;
      for (const [out, packet, context, scenario, identity] of contexts) {
        assert.deepEqual(
          readFileSync(join(out, "_eval/context.json")),
          Buffer.from(context),
        );
        assert.equal(packet.identity.scenario, scenario);
        assert.equal(packet.identity.fixture, identity);
      }
      assert.notEqual(happy.identity.scenario, edge.identity.scenario);
      assert.notEqual(happy.identity.fixture, edge.identity.fixture);
    } finally {
      fixture.dispose();
    }
  },
);

test(
  "retained configuration: changed shared bytes change Shared without changing Skill",
  { timeout: 240000 },
  async () => {
    const fixture = retainedFixture();
    try {
      const shared = "skills/git/references/a.md";
      const guidance = "[shared](../git/references/a.md)";
      fixture.repo.write(retainedPaths.skill, guidance);
      fixture.repo.write(shared, "ORIGINAL SHARED");
      const firstOut = join(fixture.output.root, "first");
      const first = await buildConfiguration({
        ...fixture.options,
        outputDir: firstOut,
      });
      fixture.repo.write(shared, "CHANGED SHARED");
      const secondOut = join(fixture.output.root, "second");
      const second = await buildConfiguration({
        ...fixture.options,
        outputDir: secondOut,
      });
      assert.deepEqual(
        readFileSync(join(firstOut, shared)),
        Buffer.from("ORIGINAL SHARED"),
      );
      assert.deepEqual(
        readFileSync(join(secondOut, shared)),
        Buffer.from("CHANGED SHARED"),
      );
      assert.deepEqual(
        first.sharedInputs.get(shared),
        Buffer.from("ORIGINAL SHARED"),
      );
      assert.deepEqual(
        second.sharedInputs.get(shared),
        Buffer.from("CHANGED SHARED"),
      );
      assert.equal(
        first.identity.shared,
        "sha256:9550988d28db27740514266fc52c2e29561e986a2d4dbbb351197d4f5311186a",
      );
      assert.equal(
        second.identity.shared,
        "sha256:6964fdc3c824ed74526f52afdea224d2fac91ee210a58ba8a5783e999fefeb78",
      );
      assert.notEqual(first.identity.shared, second.identity.shared);
      assert.equal(
        first.identity.skill,
        "sha256:76e24a39263e59987bb0a0f7291ef8b67f52b9b5e2edf1bd1e7e0c9d492270d3",
      );
      assert.equal(second.identity.skill, first.identity.skill);
      for (const out of [firstOut, secondOut])
        assert.deepEqual(
          readFileSync(join(out, retainedPaths.skill)),
          Buffer.from(guidance),
        );
      for (const packet of [first, second])
        assert.deepEqual(
          packet.inputs.filter((input) => input.role === "shared"),
          [{ path: shared, role: "shared" }],
        );
    } finally {
      fixture.dispose();
    }
  },
);

for (const configuration of ["with_skill", "old_skill"]) {
  test(
    `retained configuration: ${configuration} rejects a directory-valued SharedInputs entry`,
    { timeout: 180000 },
    async () => {
      const fixture = retainedFixture();
      try {
        const guidance =
          "[directory](references/directory) [shared](../../docs/shared)";
        fixture.repo.write(retainedPaths.skill, guidance);
        fixture.snapshot.write(retainedPaths.skill, guidance);
        fixture.repo.write(
          "skills/docs/references/directory/child.md",
          "CURRENT",
        );
        fixture.snapshot.write(
          "skills/docs/references/directory/child.md",
          "OLD",
        );
        fixture.repo.write("docs/shared/child.md", "CHILD");
        await assert.rejects(
          buildConfiguration({
            ...fixture.options,
            configuration,
            sharedInputs: new Map([["docs/shared", Buffer.alloc(0)]]),
          }),
          { message: "docs/shared: not a regular file" },
        );
        assert.equal(existsSync(fixture.options.outputDir), false);
      } finally {
        fixture.dispose();
      }
    },
  );
  for (const role of ["skill", "bank", "rubric", "runner"] as const) {
    test(
      `retained configuration: ${configuration} rejects a required ${role} directory from ${configuration === "old_skill" && role === "skill" ? "snapshot" : "current"}`,
      { timeout: 180000 },
      async () => {
        const fixture = retainedFixture();
        try {
          const rel = retainedPaths[role];
          for (const key of ["bank", "rubric", "runner"] as const)
            fixture.snapshot.write(
              retainedPaths[key],
              fixture.repo.read(retainedPaths[key]),
            );
          const selected =
            configuration === "old_skill" && role === "skill"
              ? fixture.snapshot
              : fixture.repo;
          selected.remove(rel);
          mkdirSync(join(selected.root, rel));
          await assert.rejects(
            buildConfiguration({ ...fixture.options, configuration }),
            { message: `${rel}: not a regular file` },
          );
          assert.equal(existsSync(fixture.options.outputDir), false);
        } finally {
          fixture.dispose();
        }
      },
    );
  }
}
