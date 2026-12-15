import assert from "node:assert/strict";
import {
  mkdirSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test, after } from "node:test";
import { artifactPrompt } from "./artifact-prompt.ts";
import { buildLegacy } from "./legacy.ts";
import { buildConfiguration } from "./configuration.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { RUBRIC_FILE, SKILL_RUNNER_FILE } from "./target.ts";
import { here, setup, tree, put, minimal } from "./testing/configuration.ts";
import { probeRawNames } from "../platform/testing/fs-fixtures.ts";
import { catalog } from "./catalog.ts";
import { withAgenticsPrompt } from "./testing/recorded-prompt.ts";

if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}

test(
  "negative: POSIX raw path output probes retain nonempty guards before catalog",
  { skip: process.platform === "win32" ? "POSIX byte filenames" : false },
  async (t) => {
    const { scratch, repo, options } = minimal(t);
    const cases: {
      Name: string;
      Mode: string;
      Output: string;
      Existing: boolean;
    }[] = [];
    const capability = await probeRawNames(scratch, [
      Buffer.from([0xfe]),
      Buffer.from([0xff]),
      Buffer.from([0xe2, 0x82]),
      Buffer.from("�"),
    ]);
    for (const [label, bytes] of [
      ["FE", Buffer.from([0xfe])],
      ["FF", Buffer.from([0xff])],
      ["truncated UTF8", Buffer.from([0xe2, 0x82])],
      ["genuine UFFFD", Buffer.from("�")],
    ] as const) {
      const output = Buffer.concat([
        Buffer.from(scratch + "/" + label.replaceAll(" ", "-") + "-"),
        bytes,
      ]);
      const existing =
        capability.find((row) => row.name === bytes.toString("base64"))!
          .directory === "preserved";
      if (existing) {
        mkdirSync(output);
        writeFileSync(
          Buffer.concat([output, Buffer.from("/sentinel.bin")]),
          Buffer.from([0, 254, 255, 13, 10]),
        );
      } else
        await t.test(
          `physical nonempty output ${label}`,
          {
            skip: "volume rejects this physical output directory with EILSEQ; both live invalid-output refusals and UFFFD nonempty guards run",
          },
          () => {},
        );
      const decoy = Buffer.from(decodeByteString(output));
      if (!decoy.equals(output)) mkdirSync(decoy);
      for (const mode of ["legacy", "controlled"] as const)
        cases.push({
          Name: `${mode} ${label}${existing ? "" : " invalid-name refusal"}`,
          Mode: mode,
          Output: output.toString("base64"),
          Existing: existing,
        });
    }
    const snapshot = () => {
      const result: [string, string][] = [];
      const walk = (directory: Buffer, relative = Buffer.alloc(0)) => {
        for (const entry of readdirSync(directory, {
          encoding: "buffer",
          withFileTypes: true,
        })) {
          const full = Buffer.concat([directory, Buffer.from("/"), entry.name]);
          const rel = Buffer.concat([relative, entry.name]);
          result.push([
            rel.toString("hex"),
            entry.isSymbolicLink()
              ? `link:${readlinkSync(full, { encoding: "buffer" }).toString("hex")}`
              : entry.isDirectory()
                ? "directory"
                : `file:${readFileSync(full).toString("base64")}`,
          ]);
          if (entry.isDirectory())
            walk(full, Buffer.concat([rel, Buffer.from("/")]));
        }
      };
      walk(Buffer.from(scratch));
      return Object.fromEntries(result.sort(([a], [b]) => a.localeCompare(b)));
    };
    const before = snapshot();
    for (const row of cases)
      await t.test(row.Name, async () => {
        const outputBytes = Buffer.from(row.Output, "base64");
        const outputDir = decodeByteString(outputBytes);
        const expectedError = row.Existing
          ? Buffer.from(
              encodeByteString(
                row.Mode === "legacy"
                  ? `${outputDir} already has content; choose an empty or new directory`
                  : "packet output already has content",
              ),
            )
          : Buffer.concat([
              Buffer.from("mkdir "),
              outputBytes,
              Buffer.from(": illegal byte sequence"),
            ]);
        let calls = 0;
        const tripwire = async () => {
          calls++;
          throw new Error("raw output guard was bypassed");
        };
        const consultedCatalog: typeof catalog = row.Existing
          ? tripwire
          : async (...args) => {
              calls++;
              return catalog(...args);
            };
        let failure: unknown;
        try {
          if (row.Mode === "legacy")
            await buildLegacy(
              repo,
              "docs",
              "happy",
              outputDir,
              1,
              artifactPrompt,
              { catalog: consultedCatalog },
            );
          else
            await buildConfiguration(
              { ...options, outputDir },
              { catalog: consultedCatalog },
            );
        } catch (error) {
          failure = error;
        } finally {
          assert.deepEqual(snapshot(), before);
        }
        assert.ok(failure instanceof Error);
        assert.deepEqual(
          Buffer.from(encodeByteString(failure.message)),
          expectedError,
        );
        if (row.Existing)
          assert.equal(
            calls,
            0,
            "nonempty output refusal must precede catalog",
          );
      });
  },
);

const controlledSafeIdentities: Record<
  "with_skill" | "without_skill" | "old_skill",
  {
    identity: Record<string, string>;
    inputs: { path: string; role: string }[];
    sharedKeys: string[];
  }
> = {
  with_skill: {
    identity: {
      skill:
        "sha256:b79d5610d07313bac78c34d5853d61f4fd62ec16b142f856b90f9b2b4b74de31",
      shared:
        "sha256:a4713703776446100818de2f519dfa47afd7c6d70b56c0df786304c7df3510c2",
      harness:
        "sha256:148585e89f522efa08d7a03b3df367c320bc64e54368dd124565b98a6688f13f",
      bank: "sha256:b6b5c78035cc3dabe5cb95a37aca2d0937c6c7c3a41df1620cabb3debff28974",
      rubric:
        "sha256:5937e0271022c68951e6f8440592b5e18be0312008c6ffb999ed3bdd1907d806",
      scenario:
        "sha256:c546d859a66b19c3e11fbbb316be53fd1b9a565dd7862efabe3c01262cab746d",
      fixture:
        "sha256:118ec853b5e581fd2f9b0bce3105f63b48f9d98232b78b6bfada6dd6016eb06d",
    },
    inputs: [
      { path: "_eval/bank.md", role: "bank" },
      { path: "_eval/context.json", role: "fixture" },
      { path: "_eval/rubric.md", role: "rubric" },
      { path: "_eval/runner.md", role: "harness" },
      { path: "outside.md", role: "shared" },
      { path: "skills/docs/SKILL.md", role: "skill" },
      { path: "skills/docs/references/backtick.md", role: "skill" },
      { path: "skills/docs/references/first.md", role: "skill" },
      { path: "skills/docs/references/leaf.bin", role: "skill" },
      { path: "skills/docs/references/non\u00a0breaking.md", role: "skill" },
      { path: "skills/docs/references/second.md", role: "skill" },
      { path: "skills/git/references/shared.md", role: "shared" },
    ],
    sharedKeys: ["outside.md", "skills/git/references/shared.md"],
  },
  without_skill: {
    identity: {
      skill:
        "sha256:1fc716000fa491c9810849f787db54e6677c56d897050341f12382483128754b",
      shared:
        "sha256:1fc716000fa491c9810849f787db54e6677c56d897050341f12382483128754b",
      harness:
        "sha256:148585e89f522efa08d7a03b3df367c320bc64e54368dd124565b98a6688f13f",
      bank: "sha256:b6b5c78035cc3dabe5cb95a37aca2d0937c6c7c3a41df1620cabb3debff28974",
      rubric:
        "sha256:5937e0271022c68951e6f8440592b5e18be0312008c6ffb999ed3bdd1907d806",
      scenario:
        "sha256:c546d859a66b19c3e11fbbb316be53fd1b9a565dd7862efabe3c01262cab746d",
      fixture:
        "sha256:118ec853b5e581fd2f9b0bce3105f63b48f9d98232b78b6bfada6dd6016eb06d",
    },
    inputs: [
      { path: "_eval/bank.md", role: "bank" },
      { path: "_eval/context.json", role: "fixture" },
      { path: "_eval/rubric.md", role: "rubric" },
      { path: "_eval/runner.md", role: "harness" },
    ],
    sharedKeys: [],
  },
  old_skill: {
    identity: {
      skill:
        "sha256:c95cdb2ad13b41151c79b1547c151177fd997be26af29bef1a84283f0faec242",
      shared:
        "sha256:a4713703776446100818de2f519dfa47afd7c6d70b56c0df786304c7df3510c2",
      harness:
        "sha256:148585e89f522efa08d7a03b3df367c320bc64e54368dd124565b98a6688f13f",
      bank: "sha256:b6b5c78035cc3dabe5cb95a37aca2d0937c6c7c3a41df1620cabb3debff28974",
      rubric:
        "sha256:5937e0271022c68951e6f8440592b5e18be0312008c6ffb999ed3bdd1907d806",
      scenario:
        "sha256:c546d859a66b19c3e11fbbb316be53fd1b9a565dd7862efabe3c01262cab746d",
      fixture:
        "sha256:118ec853b5e581fd2f9b0bce3105f63b48f9d98232b78b6bfada6dd6016eb06d",
    },
    inputs: [
      { path: "_eval/bank.md", role: "bank" },
      { path: "_eval/context.json", role: "fixture" },
      { path: "_eval/rubric.md", role: "rubric" },
      { path: "_eval/runner.md", role: "harness" },
      { path: "outside.md", role: "shared" },
      { path: "skills/docs/SKILL.md", role: "skill" },
      { path: "skills/docs/references/backtick.md", role: "skill" },
      { path: "skills/docs/references/first.md", role: "skill" },
      { path: "skills/docs/references/leaf.bin", role: "skill" },
      { path: "skills/docs/references/non\u00a0breaking.md", role: "skill" },
      { path: "skills/docs/references/second.md", role: "skill" },
      { path: "skills/git/references/shared.md", role: "shared" },
    ],
    sharedKeys: ["outside.md", "skills/git/references/shared.md"],
  },
};

for (const configuration of [
  "with_skill",
  "without_skill",
  "old_skill",
] as const) {
  test(
    `controlled-safe ${configuration} equals golden tree, identity and file inventory`,
    { timeout: 120_000 },
    async (t) => {
      const { options, repo } = setup(t);
      options.configuration = configuration;
      const result = await buildConfiguration(options);
      const golden = join(
        here,
        "fixtures/golden",
        "controlled-" + configuration,
      );
      const expectedTree = tree(join(golden, "tree"));
      if (expectedTree["prompt.md"])
        expectedTree["prompt.md"] = withAgenticsPrompt(
          Buffer.from(expectedTree["prompt.md"], "base64"),
        ).toString("base64");
      assert.deepEqual(tree(options.outputDir), expectedTree);
      const lines = readFileSync(join(golden, "stdout.txt"), "utf8")
        .trimEnd()
        .split("\n");
      assert.deepEqual(result.files, lines.slice(0, -1));
      assert.deepEqual(
        result.inputs.map((input) => input.path),
        result.files.slice(1),
      );
      assert.ok(!result.inputs.some((input) => input.path === "prompt.md"));
      const expected = controlledSafeIdentities[configuration];
      assert.deepEqual(result.identity, expected.identity);
      assert.deepEqual(result.inputs, expected.inputs);
      assert.deepEqual(
        [...result.sharedInputs.keys()].sort(),
        expected.sharedKeys,
      );
      for (const key of expected.sharedKeys)
        assert.deepEqual(
          result.sharedInputs.get(key),
          readFileSync(join(repo, key)),
        );
    },
  );
}

test("negative: renderer and empty snapshot checks precede later invalid options", async (t) => {
  const { options } = setup(t);
  await assert.rejects(
    buildConfiguration({
      ...options,
      repoRoot: "",
      artifactPrompt: undefined as never,
    }),
    /^Error: packet artifact prompt renderer is required$/,
  );
  await assert.rejects(
    buildConfiguration({
      ...options,
      configuration: "old_skill",
      snapshotRoot: "",
      skill: "../bad",
    }),
    /^Error: empty configuration root$/,
  );
});

test(
  "negative: queue suppression ignores bank links and common shared references back into target",
  { timeout: 120_000 },
  async (t) => {
    const { repo, options, scratch } = minimal(t);
    put(
      repo,
      "skills/docs/SKILL.md",
      "TARGET SECRET\n[common](../../common.md)\n",
    );
    put(repo, "common.md", "SHARED\n[target](skills/docs/secret.md)\n");
    put(repo, "skills/docs/secret.md", "OWNED SECRET\n");
    put(
      repo,
      ".github/evals/skills/docs.md",
      "## happy\n[target](../../skills/docs/secret.md)\n",
    );
    const withSkill = await buildConfiguration({ ...options, depth: 1 });
    const common = withSkill.sharedInputs.get("common.md")!;
    assert.equal(
      common.toString(),
      "SHARED\n[target](skills/docs/secret.md)\n",
    );
    const without = await buildConfiguration({
      ...options,
      configuration: "without_skill",
      outputDir: join(scratch, "without"),
      sharedInputs: withSkill.sharedInputs,
    });
    assert.ok(without.files.every((name) => !name.startsWith("skills/docs/")));
    assert.match(
      readFileSync(join(scratch, "without/prompt.md"), "utf8"),
      /Target guidance: absent/,
    );
    assert.equal(without.identity.shared, withSkill.identity.shared);
    assert.deepEqual(without.sharedInputs, withSkill.sharedInputs);
    assert.notEqual(without.sharedInputs, withSkill.sharedInputs);
    assert.notEqual(without.sharedInputs.get("common.md"), common);
    without.sharedInputs.get("common.md")![0] = 0;
    assert.equal(common[0], 83);
  },
);

test(
  "negative: snapshot guidance and current shared and harness files retain their independent sources",
  { timeout: 120_000 },
  async (t) => {
    const { repo, snapshot, options } = minimal(t);
    for (const root of [repo, snapshot])
      put(
        root,
        "skills/docs/SKILL.md",
        `${root === repo ? "CURRENT" : "SNAPSHOT"}\n[shared](../../common.md)\n`,
      );
    put(repo, "common.md", "CURRENT SHARED\r\n");
    put(snapshot, "common.md", "OLD SHARED\n");
    put(snapshot, ".github/evals/skills/docs.md", "## missing\nOLD BANK\n");
    put(snapshot, RUBRIC_FILE, "OLD RUBRIC\n");
    put(snapshot, SKILL_RUNNER_FILE, "OLD RUNNER\n");
    const result = await buildConfiguration({
      ...options,
      configuration: "old_skill",
      sharedInputs: new Map([["common.md", Buffer.from("CURRENT SHARED\r\n")]]),
    });
    assert.equal(
      readFileSync(join(options.outputDir, "skills/docs/SKILL.md"), "utf8"),
      "SNAPSHOT\n[shared](../../common.md)\n",
    );
    for (const [dest, source] of [
      ["common.md", "common.md"],
      ["_eval/bank.md", ".github/evals/skills/docs.md"],
      ["_eval/rubric.md", RUBRIC_FILE],
      ["_eval/runner.md", SKILL_RUNNER_FILE],
    ])
      assert.deepEqual(
        readFileSync(join(options.outputDir, dest!)),
        readFileSync(join(repo, source!)),
      );
    assert.equal(
      result.inputs.find((input) => input.path === "common.md")?.role,
      "shared",
    );
  },
);
