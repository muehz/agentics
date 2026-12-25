import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type {
  ConfigurationPacket,
  ConfigurationPacketOptions,
} from "../packet/configuration.ts";
import type { ConfigurationRunManifest } from "../runs/manifest.ts";
import type { Reader } from "../runs/reader.ts";
import type { Config, ConfigurationRecord, Dependencies } from "./config.ts";
import { buildLegacyBatch } from "../packet/legacy.ts";
import { RUBRIC_FILE, SKILL_RUNNER_FILE } from "../packet/target.ts";
import { artifactPrompt } from "../packet/artifact-prompt.ts";
import { verifyPackets } from "./digest.ts";
import { abandonPackets, cleanupPackets, preparePackets } from "./packets.ts";

const timeout = 120_000;

async function tempDir(t: TestContext): Promise<string> {
  // configurationRoot refuses a symlinked ancestor, and macOS reaches its temp
  // directory through /var -> /private/var.
  const dir = await fs.mkdtemp(
    path.join(await fs.realpath(os.tmpdir()), "cycle-packets-"),
  );
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}

async function symlinkDir(
  t: TestContext,
  target: string,
  link: string,
): Promise<boolean> {
  try {
    await fs.symlink(target, link, "dir");
    return true;
  } catch (error) {
    if (
      process.platform === "win32" &&
      (error as NodeJS.ErrnoException).code === "EPERM"
    ) {
      t.skip("creating a directory symlink needs the symlink privilege");
      return false;
    }
    throw error;
  }
}

function config(output: string, baselineSet: boolean): Config {
  return {
    repoRoot: "/repo",
    skill: "demo",
    providers: [
      { name: "claude", model: "opus" },
      { name: "codex", model: "gpt-x" },
    ],
    outputDir: output,
    timeout: 0n,
    baseline: "",
    baselineSet,
    ref: "",
    outputDefaulted: false,
  };
}

function records(): ConfigurationRecord[] {
  return [
    { name: "with_skill", root: ".", snapshot: "snap-a", packets: null },
    {
      name: "without_skill",
      root: "controls/without_skill",
      snapshot: "snap-b",
      packets: null,
    },
  ];
}

const unusedReader = new Proxy({} as Reader, {
  get(_target, property) {
    throw new Error(`reader.${String(property)} must not be used`);
  },
});

function fakePacket(configuration: string, scenario: string) {
  return {
    identity: {
      skill: `skill-${configuration}`,
      shared: "shared",
      harness: "harness",
      bank: "bank",
      rubric: "rubric",
      scenario,
      fixture: "fixture",
    },
    inputs: [{ path: "skills/demo/SKILL.md", role: "skill" as const }],
    files: ["ignored.md"],
    sharedInputs: new Map([[`${configuration}/${scenario}`, Buffer.from("x")]]),
  } satisfies ConfigurationPacket;
}

type Call = Omit<ConfigurationPacketOptions, "artifactPrompt"> & {
  artifactPrompt?: unknown;
};

function recordingBuilder(failAt = 0) {
  const calls: Call[] = [];
  const built: ConfigurationPacket[] = [];
  const builder = async (options: Call) => {
    calls.push(options);
    if (calls.length === failAt) throw new Error("boom");
    const packet = fakePacket(options.configuration, options.scenario);
    built.push(packet);
    return packet;
  };
  return { calls, built, builder };
}

test("current-only run builds four legacy packets and no manifest", async (t) => {
  const output = await tempDir(t);
  const calls: unknown[][] = [];
  const configurations = records();
  await preparePackets(config(output, false), configurations, {
    reader: unusedReader,
    packetBuilder: async (...args) => {
      calls.push(args);
      const scenario = args[2];
      return scenario === "edge"
        ? ["prompt.md", "prompt.md", "edge.md"]
        : ["prompt.md", `${scenario}.md`];
    },
    configurationPacketBuilder: async () => {
      throw new Error("configuration builder must not run");
    },
    validateManifest: async () => {
      throw new Error("validation must not run");
    },
  });
  assert.deepEqual(
    calls,
    ["happy", "edge", "routing_boundary", "adversarial"].map((scenario) => [
      "/repo",
      "demo",
      scenario,
      path.join(output, "packets", scenario),
      2,
    ]),
  );
  assert.equal(configurations[0]!.packets, null);
  assert.deepEqual(
    configurations[0]!.legacyInputs,
    new Map([
      ["happy", ["happy.md"]],
      ["edge", ["prompt.md", "edge.md"]],
      ["routing_boundary", ["routing_boundary.md"]],
      ["adversarial", ["adversarial.md"]],
    ]),
  );
  assert.equal(configurations[1]!.packets, null);
  assert.equal(await exists(path.join(output, "configurations.json")), false);
});

test("current-only builder failure names the scenario", async (t) => {
  const output = await tempDir(t);
  let count = 0;
  await assert.rejects(
    preparePackets(config(output, false), records(), {
      reader: unusedReader,
      packetBuilder: async () => {
        if (++count === 3) throw new Error("boom");
        return [];
      },
    }),
    { message: "build routing_boundary packet: boom" },
  );
  assert.equal(count, 3);
});

test(
  "paired run builds every configuration packet and publishes the manifest",
  { timeout },
  async (t) => {
    const output = await tempDir(t);
    const { calls, built, builder } = recordingBuilder();
    const configurations = records();
    let validated: { output: string; wire: ConfigurationRunManifest } | null =
      null;
    await preparePackets(config(output, true), configurations, {
      reader: unusedReader,
      configurationPacketBuilder: builder,
      validateManifest: async (o, wire) => {
        validated = { output: o, wire };
      },
    });

    const scenarios = ["happy", "edge", "routing_boundary", "adversarial"];
    assert.equal(calls.length, 8);
    for (const [s, scenario] of scenarios.entries()) {
      const first = calls[s * 2]!;
      const second = calls[s * 2 + 1]!;
      assert.equal(first.configuration, "with_skill");
      assert.equal(first.scenario, scenario);
      assert.equal(first.snapshotRoot, "snap-a");
      assert.equal(first.repoRoot, "/repo");
      assert.equal(first.skill, "demo");
      assert.equal(first.depth, 2);
      assert.equal(first.outputDir, path.join(output, "packets", scenario));
      assert.equal(first.sharedInputs, undefined);
      assert.equal(first.artifactPrompt, undefined);
      assert.equal(second.configuration, "without_skill");
      assert.equal(second.snapshotRoot, "snap-b");
      assert.equal(second.depth, 2);
      assert.equal(
        second.outputDir,
        path.join(output, "controls", "without_skill", "packets", scenario),
      );
      assert.equal(second.sharedInputs, built[s * 2]!.sharedInputs);
    }
    assert.equal(configurations[0]!.packets!.get("edge"), built[2]);
    assert.equal(configurations[1]!.packets!.get("edge"), built[3]);

    assert.ok(validated);
    const { output: validatedOutput, wire } = validated as {
      output: string;
      wire: ConfigurationRunManifest;
    };
    assert.equal(validatedOutput, output);
    assert.equal(wire.kind, "");
    assert.deepEqual(wire.scenarios, scenarios);
    const payload = wire.configurations![1]!.packets!.get("happy")!;
    assert.equal(
      Buffer.from(payload).toString(),
      '{"identity":{"skill":"skill-without_skill","shared":"shared","harness":"harness","bank":"bank","rubric":"rubric","scenario":"happy","fixture":"fixture"},"inputs":[{"path":"skills/demo/SKILL.md","role":"skill"}]}',
    );

    const text = await fs.readFile(
      path.join(output, "configurations.json"),
      "utf8",
    );
    assert.ok(text.startsWith('{\n  "version": 1,\n  "asset": "demo",\n'));
    assert.ok(text.endsWith("\n}\n"));
    assert.ok(!text.includes('"kind"'));
    assert.ok(!text.includes("ignored.md"));
    const manifest = JSON.parse(text);
    assert.deepEqual(manifest.providers, [
      { name: "claude", requested_model: "opus" },
      { name: "codex", requested_model: "gpt-x" },
    ]);
    assert.deepEqual(manifest.scenarios, scenarios);
    assert.deepEqual(
      manifest.configurations.map((c: { name: string; root: string }) => [
        c.name,
        c.root,
      ]),
      [
        ["with_skill", "."],
        ["without_skill", "controls/without_skill"],
      ],
    );
    assert.deepEqual(manifest.configurations[0].packets.edge.inputs, [
      { path: "skills/demo/SKILL.md", role: "skill" },
    ]);
  },
);

test("paired builder failure names the configuration and scenario", async (t) => {
  const output = await tempDir(t);
  const { calls, builder } = recordingBuilder(3);
  await assert.rejects(
    preparePackets(config(output, true), records(), {
      reader: unusedReader,
      configurationPacketBuilder: builder,
      validateManifest: async () => {},
    }),
    { message: "build with_skill/edge: boom" },
  );
  assert.equal(calls.length, 3);
  assert.equal(await exists(path.join(output, "configurations.json")), false);
});

test("negative: manifest validation failure publishes nothing", async (t) => {
  const output = await tempDir(t);
  const { builder } = recordingBuilder();
  await assert.rejects(
    preparePackets(config(output, true), records(), {
      reader: unusedReader,
      configurationPacketBuilder: builder,
      validateManifest: async () => {
        throw new Error("manifest rejected");
      },
    }),
    { message: "manifest rejected" },
  );
  assert.equal(await exists(path.join(output, "configurations.json")), false);
});

test("default validation goes through the dependencies' reader", async (t) => {
  const output = await tempDir(t);
  const { builder } = recordingBuilder();
  const names: string[] = [];
  const reader = {
    validateName(name: string) {
      names.push(name);
      throw new Error(`reader refused ${name}`);
    },
  } as unknown as Reader;
  const deps: Dependencies = { reader, configurationPacketBuilder: builder };
  await assert.rejects(preparePackets(config(output, true), records(), deps), {
    message: "reader refused demo",
  });
  assert.deepEqual(names, ["demo"]);
  assert.equal(await exists(path.join(output, "configurations.json")), false);
});

test(
  "negative: a symlinked packets root is refused and its target kept",
  { timeout },
  async (t) => {
    const output = await tempDir(t);
    const target = await tempDir(t);
    await fs.writeFile(path.join(target, "keep.txt"), "keep");
    const packets = path.join(output, "packets");
    if (!(await symlinkDir(t, target, packets))) return;
    await assert.rejects(cleanupPackets(output), {
      message: `refusing to clean symlinked cycle packet root: ${packets}`,
    });
    assert.equal(
      await fs.readFile(path.join(target, "keep.txt"), "utf8"),
      "keep",
    );
    assert.ok((await fs.lstat(packets)).isSymbolicLink());
  },
);

test(
  "negative: an output behind a symlinked ancestor is refused",
  { timeout },
  async (t) => {
    const base = await tempDir(t);
    const real = path.join(base, "real");
    await fs.mkdir(path.join(real, "out", "packets", "happy"), {
      recursive: true,
    });
    const link = path.join(base, "link");
    if (!(await symlinkDir(t, real, link))) return;
    const output = path.join(link, "out");
    await assert.rejects(cleanupPackets(output), {
      message: `unsafe configuration root ${output}`,
    });
    assert.ok(
      (await fs.stat(path.join(real, "out", "packets", "happy"))).isDirectory(),
    );
  },
);

test(
  "cleanupPackets removes the packets tree and accepts a missing one",
  { timeout },
  async (t) => {
    const output = await tempDir(t);
    await cleanupPackets(output);
    await fs.mkdir(path.join(output, "packets", "happy"), { recursive: true });
    await fs.writeFile(path.join(output, "packets", "happy", "a.md"), "a");
    await cleanupPackets(output);
    assert.equal(await exists(path.join(output, "packets")), false);
  },
);

async function partialRun(output: string) {
  await fs.mkdir(path.join(output, "packets", "happy"), { recursive: true });
  await fs.writeFile(path.join(output, "packets", "happy", "p.md"), "p");
  const control = path.join(output, "controls", "without_skill");
  await fs.mkdir(path.join(control, "packets", "happy"), { recursive: true });
  await fs.writeFile(path.join(control, "packets", "happy", "p.md"), "p");
  await fs.writeFile(path.join(output, "configurations.json"), "{}");
  await fs.writeFile(path.join(output, "cycle.json"), "{}");
  await fs.writeFile(path.join(output, "notes.txt"), "notes");
  return control;
}

test(
  "abandonPackets removes partial state and keeps unrelated entries",
  { timeout },
  async (t) => {
    const output = await tempDir(t);
    await partialRun(output);
    const diagnostics = await abandonPackets(config(output, true), records());
    assert.equal(diagnostics, null);
    for (const name of [
      "packets",
      "controls",
      "configurations.json",
      "cycle.json",
    ])
      assert.equal(await exists(path.join(output, name)), false, name);
    assert.equal(
      await fs.readFile(path.join(output, "notes.txt"), "utf8"),
      "notes",
    );
  },
);

test(
  "negative: abandonPackets never removes a control root that still holds files",
  { timeout },
  async (t) => {
    const output = await tempDir(t);
    const control = await partialRun(output);
    await fs.writeFile(path.join(control, "unrelated.txt"), "keep");
    const diagnostics = await abandonPackets(config(output, true), records());
    assert.equal(diagnostics, null);
    assert.equal(
      await fs.readFile(path.join(control, "unrelated.txt"), "utf8"),
      "keep",
    );
    assert.equal(await exists(path.join(control, "packets")), false);
    assert.ok((await fs.stat(path.join(output, "controls"))).isDirectory());
    assert.equal(await exists(path.join(output, "cycle.json")), false);
  },
);

test(
  "negative: abandonPackets keeps the output directory the subject root names",
  { timeout },
  async (t) => {
    const output = await tempDir(t);
    await fs.mkdir(path.join(output, "packets", "happy"), { recursive: true });
    await fs.writeFile(path.join(output, "packets", "happy", "p.md"), "p");
    await fs.writeFile(path.join(output, "configurations.json"), "{}");
    await fs.writeFile(path.join(output, "cycle.json"), "{}");
    const diagnostics = await abandonPackets(
      config(output, false),
      records().slice(0, 1),
    );
    assert.equal(diagnostics, null);
    assert.deepEqual(await fs.readdir(output), []);
    assert.ok((await fs.stat(output)).isDirectory());
  },
);

test(
  "abandonPackets reports a refused cleanup and continues",
  { timeout },
  async (t) => {
    const output = await tempDir(t);
    const target = await tempDir(t);
    await fs.writeFile(path.join(target, "keep.txt"), "keep");
    const packets = path.join(output, "packets");
    if (!(await symlinkDir(t, target, packets))) return;
    await fs.writeFile(path.join(output, "configurations.json"), "{}");
    await fs.writeFile(path.join(output, "cycle.json"), "{}");
    const diagnostics = await abandonPackets(config(output, true), records());
    assert.deepEqual(
      diagnostics?.map((d) => d.message),
      [
        `clean partial packets: refusing to clean symlinked cycle packet root: ${packets}`,
      ],
    );
    assert.equal(
      await fs.readFile(path.join(target, "keep.txt"), "utf8"),
      "keep",
    );
    assert.equal(await exists(path.join(output, "configurations.json")), false);
    assert.equal(await exists(path.join(output, "cycle.json")), false);
  },
);

test(
  "unpaired legacy packets expand a linked rubric to match packet staging and digest agreement without seeding unlinked rubrics",
  { timeout },
  async (t) => {
    const repo = await tempDir(t);
    const outLinked = await tempDir(t);
    const outUnlinked = await tempDir(t);
    const write = async (rel: string, body: string) => {
      const full = path.join(repo, ...rel.split("/"));
      await fs.mkdir(path.dirname(full), { recursive: true });
      await fs.writeFile(full, body, "utf8");
    };
    await write(
      ".claude-plugin/plugin.json",
      '{"name":"agentics","skills":["./skills/docs"]}\n',
    );
    await write(
      ".github/evals/skills/docs.md",
      "# docs\n\n## happy\n\n```text\nhello\n```\n",
    );
    await write(RUBRIC_FILE, "# Rubric\n\nSee [guide](guide.md).\n");
    await write("skills/forge/references/evals/guide.md", "# Rubric guide\n");
    await write(SKILL_RUNNER_FILE, "# Runner\n");

    // When SKILL.md does not link to RUBRIC_FILE, legacy staging keeps RUBRIC_FILE unexpanded.
    await write("skills/docs/SKILL.md", "# Docs\n");
    const unlinked = await buildLegacyBatch(
      repo,
      "docs",
      ["happy"],
      (s) => path.join(outUnlinked, "packets", s),
      2,
      artifactPrompt,
    );
    assert.ok(
      !unlinked
        .get("happy")!
        .includes("skills/forge/references/evals/guide.md"),
    );

    // When SKILL.md explicitly links to RUBRIC_FILE, legacy staging expands its links so verifyPackets agrees.
    await write(
      "skills/docs/SKILL.md",
      `# Docs\n\nSee [rubric](../../${RUBRIC_FILE}).\n`,
    );
    const linked = await buildLegacyBatch(
      repo,
      "docs",
      ["happy"],
      (s) => path.join(outLinked, "packets", s),
      2,
      artifactPrompt,
    );
    assert.ok(
      linked.get("happy")!.includes("skills/forge/references/evals/guide.md"),
    );
    const cfg: Config = {
      repoRoot: repo,
      skill: "docs",
      providers: [],
      outputDir: outLinked,
      timeout: 1n,
      baseline: "",
      baselineSet: false,
      ref: "",
      outputDefaulted: false,
      scenarios: ["happy"],
    };
    const configurations: ConfigurationRecord[] = [
      {
        name: "with_skill",
        root: ".",
        snapshot: "",
        packets: null,
        legacyInputs: new Map([["happy", linked.get("happy")!.slice(1)]]),
      },
    ];
    await verifyPackets(
      cfg,
      configurations,
      { root: repo, record: { kind: "worktree" }, remove: async () => {} },
      new Map(),
    );
  },
);
