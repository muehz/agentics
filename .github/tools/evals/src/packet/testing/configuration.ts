import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { canonicalTmpdir } from "../../compare/testing/tmp.ts";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { artifactPrompt } from "../artifact-prompt.ts";
import {
  buildConfiguration,
  type ConfigurationPacketOptions,
} from "../configuration.ts";
import { writeFixture } from "../fixtures/fixture-repo.ts";
import { expectedJson } from "../../testing/binary-expectations.ts";
import { inputTree, jsonPaths } from "../../encoding/vectors/fixture-inputs.ts";
import { legacyRecordedInputTree, withPagingFiles } from "./recorded-prompt.ts";

export const here = dirname(dirname(fileURLToPath(import.meta.url)));
export async function expectedConfiguration(
  scratch: string,
  options: ConfigurationPacketOptions,
  fixture: "synthetic" | "renderer-collision" = "synthetic",
) {
  const roots = { case: scratch };
  const output = await expectedJson<{
    Version: string;
    Result: { identity: unknown; inputs: unknown };
    Files: string[];
    Shared: Record<string, string>;
    Tree: Record<string, string>;
    Error: string;
  }>({
    id: `packet/configuration-${fixture}`,
    base: scratch,
    roots,
    args: [join(scratch, "oracle")],
    input: jsonPaths({
      text: ["RepoRoot", "SnapshotRoot", "OutputDir"],
    }).encode(
      {
        RepoRoot: options.repoRoot,
        SnapshotRoot: options.snapshotRoot,
        Skill: options.skill,
        Scenario: options.scenario,
        Configuration: options.configuration,
        OutputDir: options.outputDir,
        Depth: options.depth,
        SharedInputs: Object.fromEntries(
          [...(options.sharedInputs ?? [])].map(([key, bytes]) => [
            key,
            Buffer.from(bytes).toString("base64"),
          ]),
        ),
      },
      roots,
    ),
    trees: jsonPaths({
      base64: ["repo.*.target", "snapshot.*.target", "output.*.target"],
    }).encode(
      {
        repo: legacyRecordedInputTree(inputTree(options.repoRoot)),
        snapshot: options.snapshotRoot
          ? legacyRecordedInputTree(inputTree(options.snapshotRoot))
          : [],
        output: inputTree(options.outputDir),
      },
      roots,
    ),
    paths: {
      text: ["Error", "Path"],
      omit: fixture === "renderer-collision" ? ["Tree"] : [],
    },
  });
  assert.equal(output.Version, "go1.27.4");
  return output;
}
export function compareResult(
  result: Awaited<ReturnType<typeof buildConfiguration>>,
  outputDir: string,
  oracle: Awaited<ReturnType<typeof expectedConfiguration>>,
) {
  assert.equal(oracle.Error, "");
  assert.deepEqual(tree(outputDir), withPagingFiles(oracle.Tree));
  assert.deepEqual(
    { identity: result.identity, inputs: result.inputs },
    oracle.Result,
  );
  assert.deepEqual(result.files, oracle.Files);
  assert.deepEqual(
    Object.fromEntries(
      [...result.sharedInputs].map(([key, bytes]) => [
        key,
        bytes.toString("base64"),
      ]),
    ),
    oracle.Shared,
  );
}
export function setup(t: TestContext) {
  const scratch = mkdtempSync(
    join(canonicalTmpdir(), "agentics-configuration-"),
  );
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const repo = join(scratch, "repo");
  const snapshot = join(scratch, "snapshot");
  writeFixture(repo, { controlledSafe: true });
  writeFixture(snapshot, { controlledSafe: true, snapshot: true });
  const options: ConfigurationPacketOptions = {
    repoRoot: repo,
    snapshotRoot: snapshot,
    skill: "docs",
    scenario: "happy",
    configuration: "with_skill",
    outputDir: join(scratch, "out"),
    depth: 2,
    artifactPrompt,
  };
  return { scratch, repo, snapshot, options };
}
export function tree(root: string): Record<string, string> {
  const result: Record<string, string> = {};
  function walk(dir: string, prefix = "") {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix + item.name;
      if (item.isDirectory()) walk(join(dir, item.name), rel + "/");
      else result[rel] = readFileSync(join(dir, item.name)).toString("base64");
    }
  }
  walk(root);
  return result;
}
export function put(root: string, name: string, data: string | Uint8Array) {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), data);
}
export function minimal(t: TestContext) {
  const fixture = setup(t);
  put(fixture.repo, "skills/docs/SKILL.md", "# Current target\n");
  put(fixture.snapshot, "skills/docs/SKILL.md", "# Snapshot target\n");
  return fixture;
}
export function link(
  t: TestContext,
  destination: string,
  target: string,
  type: "file" | "dir" = "file",
) {
  try {
    symlinkSync(target, destination, type);
    return true;
  } catch (error) {
    if (
      process.platform === "win32" &&
      (error as NodeJS.ErrnoException).code === "EPERM"
    ) {
      t.skip("Windows symlink creation requires developer mode or elevation");
      return false;
    }
    throw error;
  }
}
