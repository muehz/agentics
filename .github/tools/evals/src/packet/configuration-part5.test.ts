import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { test, after } from "node:test";
import { artifactPrompt } from "./artifact-prompt.ts";
import {
  buildConfiguration,
  type ConfigurationPacketOptions,
} from "./configuration.ts";
import { catalog } from "./catalog.ts";
import { configurationDigest, identifyConfiguration } from "./identity.ts";
import { fields, marshal } from "../encoding/json-write.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import type { Root } from "../storage/root.ts";
import { put, minimal, link } from "./testing/configuration.ts";

if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}

test(
  "negative: check order and absent empty nonempty output state are stable",
  { timeout: 120_000 },
  async (t) => {
    const { scratch, options } = minimal(t);
    const failure = async (
      patch: Partial<ConfigurationPacketOptions>,
      expected: RegExp,
    ) => assert.rejects(buildConfiguration({ ...options, ...patch }), expected);
    await failure(
      { repoRoot: "", skill: "../bad" },
      /empty configuration root/,
    );
    await failure(
      {
        outputDir: join(options.repoRoot, "skills/docs/SKILL.md"),
        skill: "../bad",
      },
      /unsafe configuration root/,
    );
    await failure({ skill: "../bad", depth: 0 }, /unsafe skill identifier/);
    await failure(
      { configuration: "invalid", scenario: "missing" },
      /invalid configuration or depth/,
    );
    await failure({ depth: 0 }, /invalid configuration or depth/);
    assert.equal(existsSync(options.outputDir), false);
    mkdirSync(options.outputDir);
    await failure(
      { scenario: "missing" },
      /unknown or duplicate scenario "missing"/,
    );
    assert.deepEqual(readdirSync(options.outputDir), []);
    put(options.outputDir, "sentinel", "KEPT");
    await failure({ scenario: "missing" }, /packet output already has content/);
    assert.equal(
      readFileSync(join(options.outputDir, "sentinel"), "utf8"),
      "KEPT",
    );
    if (link(t, join(scratch, "alias"), options.repoRoot, "dir"))
      await failure(
        { repoRoot: join(scratch, "alias") },
        /unsafe configuration root/,
      );
  },
);

test(
  "negative: catalog errors and duplicate roster/category precede bank reads",
  { timeout: 120_000 },
  async (t) => {
    const { repo, options } = minimal(t);
    unlinkSync(join(repo, ".github/evals/skills/docs.md"));
    const failure = new Error("catalog sentinel");
    await assert.rejects(
      buildConfiguration(options, {
        catalog: async () => {
          throw failure;
        },
      }),
      (error) => error === failure,
    );
    await assert.rejects(
      buildConfiguration(options, {
        catalog: async () => ({
          roster: "- docs: one\n- docs: two",
          categories: [],
        }),
      }),
      /ambiguous sibling roster row/,
    );
    await assert.rejects(
      buildConfiguration(options, {
        catalog: async () => ({
          roster: "- docs: one",
          categories: [
            { key: "happy", desc: "one" },
            { key: "happy", desc: "two" },
          ],
        }),
      }),
      /unknown or duplicate scenario/,
    );
  },
);

test(
  "full catalog digest, context, sorted identity, captured bytes and prompt byte encoding precede publication",
  { timeout: 120_000 },
  async (t) => {
    const { repo, options } = minimal(t);
    put(
      repo,
      "skills/docs/SKILL.md",
      "ORIGINAL\r\n[common](../../common.md)\n",
    );
    put(repo, "common.md", Buffer.from([0xfe, 0xff, 0xef, 0xbf, 0xbd, 13, 10]));
    const capturedCatalog = {
      roster: "- docs: TARGET <>&\n- git: OTHER",
      categories: [
        { key: "other", desc: "first" },
        { key: "happy", desc: "<>& LAST" },
      ],
    };
    const catalogBytes = Buffer.from(
      marshal(
        fields([
          ["Roster", capturedCatalog.roster],
          [
            "Categories",
            capturedCatalog.categories.map((cat) =>
              fields([
                ["Key", cat.key],
                ["Desc", cat.desc],
              ]),
            ),
          ],
        ]),
      ),
    );
    const expectedDigest = configurationDigest(
      new Map([["catalog", catalogBytes]]),
    );
    const raw = Buffer.from([0xfe, 0xff, 0xef, 0xbf, 0xbd]);
    const result = await buildConfiguration(
      {
        ...options,
        artifactPrompt: (prompt, bank, scenario) => {
          assert.equal(existsSync(options.outputDir), false);
          assert.deepEqual(
            bank,
            readFileSync(join(repo, ".github/evals/skills/docs.md")),
          );
          assert.equal(scenario, "happy");
          put(repo, "skills/docs/SKILL.md", "CHANGED AFTER CAPTURE\n");
          put(repo, "common.md", "CHANGED AFTER CAPTURE\n");
          return artifactPrompt(prompt, bank, scenario) + decodeByteString(raw);
        },
      },
      { catalog: async () => capturedCatalog },
    );
    const context = readFileSync(join(options.outputDir, "_eval/context.json"));
    assert.equal(
      context.toString(),
      marshal(
        fields([
          ["Roster", "- git: OTHER"],
          [
            "Category",
            fields([
              ["Key", "happy"],
              ["Desc", "<>& LAST"],
            ]),
          ],
          ["Catalog", "go-fleet-v1"],
          ["CatalogDigest", expectedDigest],
        ]),
      ),
    );
    assert.equal(
      readFileSync(join(options.outputDir, "skills/docs/SKILL.md"), "utf8"),
      "ORIGINAL\r\n[common](../../common.md)\n",
    );
    assert.deepEqual(
      result.sharedInputs.get("common.md"),
      Buffer.from([0xfe, 0xff, 0xef, 0xbf, 0xbd, 13, 10]),
    );
    const data = new Map(
      result.inputs.map((input) => [
        input.path,
        readFileSync(join(options.outputDir, input.path)),
      ]),
    );
    assert.deepEqual(
      result.identity,
      identifyConfiguration(data, result.inputs, "happy"),
    );
    assert.ok(readFileSync(join(options.outputDir, "prompt.md")).includes(raw));
  },
);

test(
  "negative: renderer failure preserves cause before output creation and roots close on failure",
  { timeout: 120_000 },
  async (t) => {
    const { options } = minimal(t);
    const sentinel = new Error("renderer sentinel");
    let borrowed: Root | undefined;
    await assert.rejects(
      buildConfiguration(
        {
          ...options,
          artifactPrompt: () => {
            throw sentinel;
          },
        },
        {
          catalog: async (root, kind) => {
            borrowed = root;
            return catalog(root, kind);
          },
        },
      ),
      (error) => {
        assert.equal((error as Error).cause, sentinel);
        assert.equal(
          (error as Error).message,
          ".github/evals/skills/docs.md: renderer sentinel",
        );
        return true;
      },
    );
    assert.equal(existsSync(options.outputDir), false);
    await assert.rejects(
      borrowed!.open("skills/docs/SKILL.md"),
      /file already closed/,
    );
  },
);
