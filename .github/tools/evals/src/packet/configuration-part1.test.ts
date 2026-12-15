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
import {
  here,
  expectedConfiguration,
  compareResult,
  setup,
  tree,
  put,
  minimal,
} from "./testing/configuration.ts";
import { expectedJson } from "../testing/binary-expectations.ts";
import { inputTree, jsonPaths } from "../encoding/vectors/fixture-inputs.ts";
import { probeRawNames } from "../platform/testing/fs-fixtures.ts";
import { catalog } from "./catalog.ts";
import {
  legacyRecordedInputTree,
  withAgenticsPrompt,
} from "./testing/recorded-prompt.ts";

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
      for (const mode of ["legacy", "controlled"])
        cases.push({
          Name: `${mode} ${label}${existing ? "" : " invalid-name refusal"}`,
          Mode: mode,
          Output: output.toString("base64"),
          Existing: existing,
        });
    }
    const oracle = join(scratch, "raw-output-oracle");
    const roots = { case: scratch };
    const expected = await expectedJson<{
      Version: string;
      Cases: {
        Name: string;
        Mode: string;
        Output: string;
        Error: string | null;
        Existing: boolean;
      }[];
    }>({
      id: "packet/configuration-raw-output",
      base: scratch,
      roots,
      args: [oracle],
      input: jsonPaths({ base64: ["Repo", "Cases.*.Output"] }).encode(
        {
          Repo: Buffer.from(repo).toString("base64"),
          Cases: cases,
          Capability: capability,
        },
        roots,
      ),
      trees: legacyRecordedInputTree(
        inputTree(scratch, { exclude: ["raw-output-oracle"] }),
      ),
      paths: { base64: ["Cases.*.Output", "Cases.*.Error"] },
    });
    assert.equal(expected.Version, "go1.27.4");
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
    for (const row of expected.Cases)
      await t.test(row.Name, async () => {
        const outputDir = decodeByteString(Buffer.from(row.Output, "base64"));
        const message =
          row.Mode === "legacy"
            ? `${outputDir} already has content; choose an empty or new directory`
            : "packet output already has content";
        assert.ok(row.Error !== null);
        if (row.Existing)
          assert.deepEqual(
            Buffer.from(row.Error, "base64"),
            Buffer.from(encodeByteString(message)),
          );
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
          Buffer.from(row.Error, "base64"),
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

for (const configuration of ["with_skill", "without_skill", "old_skill"]) {
  test(
    `controlled-safe ${configuration} equals actual Go golden tree and file inventory`,
    { timeout: 120_000 },
    async (t) => {
      const { options, scratch } = setup(t);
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
      const oracle = await expectedConfiguration(scratch, {
        ...options,
        outputDir: join(scratch, "go-out"),
      });
      compareResult(result, options.outputDir, oracle);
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
