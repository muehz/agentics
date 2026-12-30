import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { subjectInputPacketPath } from "../bank/subject-input.ts";
import { companionHarness } from "../cli/verbs/testing/workspace.ts";
import { cycleRecordText } from "../compare/results-fixtures/runs.ts";
import { FilesystemError, isNotExist } from "../platform/fs-error.ts";
import { AssetKind } from "../results/kind.ts";
import { parseStoredScorecardForAsset } from "../results/scorecard-parse.ts";
import { openRoot } from "../storage/root.ts";
import {
  assessRetainedValidity,
  configurationRoot,
  validateConfigurationManifest,
  validateConfigurationManifestWithRoot,
  type AssessmentHooks,
} from "./assessment.ts";
import {
  loadAggregateRun,
  loadAggregateRunForReport,
  type AggregateRunHooks,
} from "./configuration-reader.ts";
import {
  configurationManifestVersion,
  encodeConfigurationManifest,
  type ConfigurationRecord,
  type ConfigurationRunManifest,
} from "./manifest.ts";
import {
  readInputBounded,
  type PacketInventory,
  type PacketSelection,
} from "./reader.ts";
import { decodeCycleRecord } from "./schema.ts";

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString();
const key = (configuration: string, scenario: string) =>
  `cell:${configuration}:${scenario}`;

function inventory(overrides: Partial<PacketInventory> = {}): PacketInventory {
  return {
    skill: "demo",
    bank: "bank",
    rubric: "rubric",
    harness: "harness",
    shared: "shared",
    scenario: "scenario",
    fixture: "fixture",
    paths: ["input.md"],
    ...overrides,
  };
}

interface Call {
  selection: PacketSelection;
  data: Map<string, string>;
  incomplete: boolean;
}

/** Fake packet hooks: a packet's raw bytes name the inventory to report. */
function hooksFor(inventories: Map<string, PacketInventory>) {
  const calls: Call[] = [];
  const names: string[] = [];
  const hooks: AssessmentHooks = {
    validateName(name) {
      names.push(name);
      if (name === "bad name") throw new Error("invalid asset name");
    },
    inspectPacket(raw) {
      return inventories.get(text(raw)) ?? inventory();
    },
    validatePacket(selection, _raw, data, incomplete) {
      calls.push({
        selection,
        data: new Map([...data].map(([name, bytes]) => [name, text(bytes)])),
        incomplete,
      });
    },
  };
  return { hooks, calls, names };
}

function record(
  name: string,
  scenarios: string[],
  overrides: Partial<ConfigurationRecord> = {},
): ConfigurationRecord {
  return {
    name,
    root: name === "with_skill" ? "." : `controls/${name}`,
    snapshot: name === "old_skill" ? "v1" : "",
    packets: new Map(
      scenarios.map((scenario) => [
        scenario,
        new TextEncoder().encode(key(name, scenario)),
      ]),
    ),
    ...overrides,
  };
}

function manifest(
  overrides: Partial<ConfigurationRunManifest> = {},
  scenarios = ["alpha"],
): ConfigurationRunManifest {
  return {
    version: configurationManifestVersion,
    kind: "skill",
    asset: "demo",
    providers: [{ name: "claude", requestedModel: "model" }],
    scenarios,
    configurations: [
      record("with_skill", scenarios),
      record("old_skill", scenarios),
    ],
    ...overrides,
  };
}

// A validation that reaches the run root opens it for real, and every root
// operation launches a PowerShell helper on Windows: each such case takes
// tens of seconds there, so those cases are opt-in on Windows. Refusals that
// come before the root is opened stay on every platform.
const rootReadsFast =
  process.platform !== "win32" || Boolean(process.env.AGENTICS_EVALS_SLOW);

function rootTest(name: string, fn: (t: TestContext) => Promise<void>) {
  test(
    name,
    {
      skip:
        !rootReadsFast &&
        "real root operations take tens of seconds each on Windows (AGENTICS_EVALS_SLOW=1)",
    },
    fn,
  );
}

/** Realpath keeps macOS temp directories, which sit under a symlink, usable. */
async function makeRun(t: TestContext): Promise<string> {
  const directory = await fs.realpath(
    await fs.mkdtemp(path.join(tmpdir(), "agentics-assessment-")),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

async function write(run: string, rel: string, content = "x") {
  const target = path.join(run, ...rel.split("/"));
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content);
}

/** Lays out the prompt and every listed input of each packet in the manifest. */
async function lay(
  run: string,
  m: ConfigurationRunManifest,
  inventories: Map<string, PacketInventory> = new Map(),
) {
  for (const c of m.configurations ?? [])
    for (const [scenario, raw] of c.packets ?? []) {
      const rel =
        c.root === "."
          ? `packets/${scenario}`
          : `${c.root}/packets/${scenario}`;
      await write(run, `${rel}/prompt.md`, `prompt ${key(c.name, scenario)}`);
      const inv = inventories.get(text(raw!)) ?? inventory();
      for (const name of inv.paths ?? [])
        await write(run, `${rel}/${name}`, `${c.name}/${name}`);
    }
}

async function assess(
  t: TestContext,
  m: ConfigurationRunManifest,
  options: {
    inventories?: Map<string, PacketInventory>;
    allowMissing?: boolean;
    prepare?: (run: string) => Promise<void>;
  } = {},
) {
  const run = await makeRun(t);
  const inventories = options.inventories ?? new Map();
  await lay(run, m, inventories);
  await options.prepare?.(run);
  const fake = hooksFor(inventories);
  let error: unknown = null;
  try {
    await validateConfigurationManifest(
      fake.hooks,
      run,
      m,
      options.allowMissing ?? false,
      // Each Windows lstat is a native helper launch, so only the tests that
      // are about the root itself use it.
      (target) => lstatSync(target),
    );
  } catch (caught) {
    error = caught;
  }
  return { error, run, ...fake };
}

async function rejects(
  t: TestContext,
  m: ConfigurationRunManifest,
  message: string | RegExp,
  options: Parameters<typeof assess>[2] = {},
) {
  const { error } = await assess(t, m, options);
  assert.ok(error instanceof Error, `expected ${message}, got success`);
  if (typeof message === "string") assert.equal(error.message, message);
  else assert.match(error.message, message);
}

async function symlink(
  t: TestContext,
  target: string,
  link: string,
  type: "file" | "dir",
): Promise<boolean> {
  try {
    await fs.symlink(target, link, type);
    return true;
  } catch (error) {
    if (
      process.platform === "win32" &&
      (error as NodeJS.ErrnoException).code === "EPERM"
    ) {
      t.skip("creating symlinks needs developer mode or elevation on Windows");
      return false;
    }
    throw error;
  }
}

rootTest(
  "a consistent manifest passes and each packet is validated twice",
  async (t) => {
    const nested = inventory({ paths: ["input.md", "sub/deep.md"] });
    const { error, calls, names } = await assess(t, manifest(), {
      inventories: new Map([
        [key("with_skill", "alpha"), nested],
        [key("old_skill", "alpha"), nested],
      ]),
    });
    assert.equal(error, null);
    assert.deepEqual(names, ["demo"]);
    assert.equal(calls.length, 4);
    const first = calls[0]!;
    assert.deepEqual(first.selection, {
      kind: "skill",
      asset: "demo",
      configuration: "with_skill",
      scenario: "alpha",
    });
    assert.equal(first.incomplete, true);
    assert.equal(first.data.size, 0);
    const second = calls[1]!;
    assert.equal(second.incomplete, false);
    assert.deepEqual([...second.data.keys()].sort(), [
      "input.md",
      "prompt.md",
      "sub/deep.md",
    ]);
    assert.equal(second.data.get("input.md"), "with_skill/input.md");
    assert.equal(second.data.get("prompt.md"), "prompt cell:with_skill:alpha");
    const control = calls[3]!;
    assert.equal(control.selection.configuration, "old_skill");
    assert.equal(control.data.get("input.md"), "old_skill/input.md");
  },
);

rootTest("an empty kind is accepted as the skill kind", async (t) => {
  const { error } = await assess(t, manifest({ kind: "" }));
  assert.equal(error, null);
});

test("negative: a root with a symlinked ancestor fails before the manifest is read", async (t) => {
  const real = await makeRun(t);
  await fs.mkdir(path.join(real, "target"));
  const link = path.join(real, "link");
  if (!(await symlink(t, path.join(real, "target"), link, "dir"))) return;
  const fake = hooksFor(new Map());
  await assert.rejects(
    validateConfigurationManifest(
      fake.hooks,
      path.join(link, "run"),
      manifest({ version: 9n }),
      false,
    ),
    { message: `unsafe configuration root ${path.join(link, "run")}` },
  );
});

test("negative: a root under a regular file is unsafe and an empty root is refused", async (t) => {
  const run = await makeRun(t);
  await write(run, "file");
  const under = path.join(run, "file", "run");
  if (process.platform === "win32") {
    assert.throws(() => configurationRoot(under), {
      message: `unsafe configuration root ${under}`,
    });
  } else {
    assert.throws(
      () => configurationRoot(under),
      (error) => {
        assert.ok(error instanceof FilesystemError);
        assert.equal(error.message, `lstat ${under}: not a directory`);
        assert.doesNotMatch(error.message, /unsafe configuration root/);
        assert.equal(isNotExist(error), false);
        assert.equal((error.cause as NodeJS.ErrnoException).code, "ENOTDIR");
        return true;
      },
    );
  }
  assert.throws(() => configurationRoot(path.join(run, "file")), {
    message: `unsafe configuration root ${path.join(run, "file")}`,
  });
  assert.throws(() => configurationRoot("  "), {
    message: "empty configuration root",
  });
  configurationRoot(path.join(run, "not", "created", "yet"));
});

test("negative: an unsupported manifest version is refused", async (t) => {
  await rejects(
    t,
    manifest({ version: 2n }),
    "unsupported configuration manifest version",
  );
});

test("negative: an unsupported manifest kind is refused and quoted", async (t) => {
  await rejects(
    t,
    manifest({ kind: "agent" }),
    'unsupported configuration manifest kind "agent"',
  );
});

test("negative: the asset name goes through the name hook", async (t) => {
  await rejects(t, manifest({ asset: "bad name" }), "invalid asset name");
});

test("negative: an empty selection of providers, scenarios or configurations is refused", async (t) => {
  for (const overrides of [
    { providers: null },
    { providers: [] },
    { scenarios: null },
    { scenarios: [] },
    { configurations: null },
    { configurations: [] },
  ])
    await rejects(t, manifest(overrides), "empty manifest selection");
});

test("negative: invalid, duplicate or unmodeled providers are refused", async (t) => {
  const model = "model";
  for (const providers of [
    [{ name: "gemini", requestedModel: model }],
    [
      { name: "claude", requestedModel: model },
      { name: "claude", requestedModel: model },
    ],
    [{ name: "codex", requestedModel: " \t\n" }],
    [{ name: "copilot", requestedModel: "" }],
  ])
    await rejects(
      t,
      manifest({ providers }),
      "invalid or duplicate provider selection",
    );
});

rootTest("every modeled provider is accepted", async (t) => {
  const model = "model";
  const { error } = await assess(
    t,
    manifest({
      providers: [
        { name: "claude", requestedModel: model },
        { name: "codex", requestedModel: model },
        { name: "copilot", requestedModel: model },
      ],
    }),
  );
  assert.equal(error, null);
});

test("negative: invalid or duplicate scenario names are refused", async (t) => {
  for (const scenarios of [["Alpha"], ["1a"], ["a-b"], ["alpha\n"], ["a", "a"]])
    await rejects(
      t,
      manifest({ scenarios }),
      "invalid or duplicate scenario selection",
    );
});

rootTest(
  "negative: configuration names, duplicates and roots are checked",
  async (t) => {
    const bad = (c: ConfigurationRecord[]) => manifest({ configurations: c });
    const message = "invalid, duplicate, or unsafe configuration root";
    await rejects(
      t,
      bad([record("other", ["alpha"], { root: "controls/other" })]),
      message,
    );
    await rejects(
      t,
      bad([record("with_skill", ["alpha"], { root: "controls/with_skill" })]),
      message,
    );
    await rejects(
      t,
      bad([record("old_skill", ["alpha"], { root: "." })]),
      message,
    );
    await rejects(
      t,
      bad([record("old_skill", ["alpha"], { root: "../old_skill" })]),
      message,
    );
    await rejects(
      t,
      bad([record("with_skill", ["alpha"]), record("with_skill", ["alpha"])]),
      message,
    );
  },
);

rootTest("negative: old_skill requires snapshot provenance", async (t) => {
  for (const snapshot of ["", " \t"])
    await rejects(
      t,
      manifest({
        configurations: [
          record("with_skill", ["alpha"]),
          record("old_skill", ["alpha"], { snapshot }),
        ],
      }),
      "old_skill snapshot provenance is required",
    );
});

rootTest("negative: provenance on any other lane is refused", async (t) => {
  for (const name of ["with_skill", "without_skill"])
    await rejects(
      t,
      manifest({
        configurations: [record(name, ["alpha"], { snapshot: "v1" })],
      }),
      "unexpected snapshot provenance",
    );
});

rootTest(
  "negative: a lane that does not cover every scenario is refused",
  async (t) => {
    await rejects(
      t,
      manifest(
        {
          configurations: [record("with_skill", ["alpha", "beta"])],
        },
        ["alpha", "beta", "gamma"],
      ),
      "configuration scenario coverage differs",
    );
    await rejects(
      t,
      manifest({
        configurations: [record("with_skill", [], { packets: null })],
      }),
      "configuration scenario coverage differs",
    );
  },
);

rootTest("negative: skills must agree within one lane", async (t) => {
  const inventories = new Map([
    [key("with_skill", "beta"), inventory({ skill: "other" })],
  ]);
  await rejects(
    t,
    manifest({}, ["alpha", "beta"]),
    "mixed skill identities within configuration",
    { inventories },
  );
});

rootTest(
  "negative: a packet for an unselected scenario is refused",
  async (t) => {
    const c = record("with_skill", ["gamma"]);
    await rejects(t, manifest({ configurations: [c] }), "unselected scenario");
  },
);

rootTest(
  "negative: an unsafe listed packet path is refused before validation",
  async (t) => {
    const inventories = new Map([
      [key("with_skill", "alpha"), inventory({ paths: ["../escape.md"] })],
    ]);
    const { error, calls } = await assess(t, manifest(), { inventories });
    assert.ok(error instanceof Error);
    assert.equal(error.message, 'unsafe portable path "../escape.md"');
    assert.equal(calls.length, 0);
  },
);

rootTest("negative: a repeated listed input is refused", async (t) => {
  const inventories = new Map([
    [
      key("with_skill", "alpha"),
      inventory({ paths: ["input.md", "input.md"] }),
    ],
  ]);
  await rejects(t, manifest(), "duplicate packet input", { inventories });
});

rootTest(
  "negative: a packet directory holding an unlisted file is refused",
  async (t) => {
    await rejects(t, manifest(), "unlisted packet file x.md", {
      prepare: (run) => write(run, "packets/alpha/x.md"),
    });
    await rejects(t, manifest(), "unlisted packet file sub/other.md", {
      prepare: (run) =>
        write(run, "controls/old_skill/packets/alpha/sub/other.md"),
    });
  },
);

rootTest("the prompt is exempt from the listing", async (t) => {
  const { error } = await assess(t, manifest());
  assert.equal(error, null);
  const inventories = new Map([
    [key("with_skill", "alpha"), inventory({ paths: [] })],
  ]);
  const second = await assess(t, manifest(), { inventories });
  assert.equal(second.error, null);
});

rootTest(
  "negative: a symlink inside a packet directory is a packet alias",
  async (t) => {
    let linked = true;
    const { error } = await assess(t, manifest(), {
      prepare: async (run) => {
        linked = await symlink(
          t,
          path.join(run, "packets", "alpha", "input.md"),
          path.join(run, "packets", "alpha", "link.md"),
          "file",
        );
      },
    });
    if (!linked) return;
    assert.equal((error as Error).message, "packet alias");
  },
);

rootTest(
  "negative: a missing input is returned immediately without tolerance",
  async (t) => {
    const { error, calls } = await assess(t, manifest(), {
      prepare: (run) => fs.rm(path.join(run, "packets", "alpha", "input.md")),
    });
    assert.ok(isNotExist(error));
    assert.match((error as Error).message, /^packets\/alpha\/input\.md: /);
    assert.equal(calls.length, 1);
  },
);

rootTest(
  "negative: tolerance returns the not-exist error only after the manifest validated",
  async (t) => {
    const prepare = (run: string) =>
      fs.rm(path.join(run, "packets", "alpha", "input.md"));
    const tolerated = await assess(t, manifest(), {
      allowMissing: true,
      prepare,
    });
    assert.ok(isNotExist(tolerated.error));
    // The incomplete packet is validated as incomplete and the lane still counts.
    const last = tolerated.calls.filter(
      (c) => c.selection.configuration === "with_skill",
    );
    assert.equal(last[1]!.incomplete, true);
    assert.equal(tolerated.calls.length, 4);

    const noControl = manifest({
      configurations: [record("with_skill", ["alpha"])],
    });
    const later = await assess(t, noControl, { allowMissing: true, prepare });
    assert.equal(
      (later.error as Error).message,
      "at least one control configuration is required",
    );
  },
);

rootTest(
  "negative: tolerance keeps the first missing input and skips identity checks for it",
  async (t) => {
    // The incomplete with_skill packet differs in shared bytes but is not compared.
    const inventories = new Map([
      [
        key("with_skill", "alpha"),
        inventory({ shared: "other", fixture: "x", paths: ["a.md", "b.md"] }),
      ],
    ]);
    const { error } = await assess(t, manifest(), {
      inventories,
      allowMissing: true,
      prepare: async (run) => {
        await fs.rm(path.join(run, "packets", "alpha", "b.md"));
        await fs.rm(path.join(run, "packets", "alpha", "a.md"));
      },
    });
    assert.ok(isNotExist(error));
    assert.match((error as Error).message, /^packets\/alpha\/a\.md: /);
  },
);

rootTest(
  "negative: a missing packet directory is incomplete only with tolerance",
  async (t) => {
    const prepare = (run: string) =>
      fs.rm(path.join(run, "controls", "old_skill", "packets", "alpha"), {
        recursive: true,
      });
    const strict = await assess(t, manifest(), { prepare });
    assert.ok(isNotExist(strict.error));
    assert.equal(strict.calls.length, 3);
    const tolerant = await assess(t, manifest(), {
      allowMissing: true,
      prepare,
    });
    assert.ok(isNotExist(tolerant.error));
    assert.equal(tolerant.calls.length, 4);
    assert.equal(tolerant.calls[3]!.incomplete, true);
  },
);

rootTest(
  "negative: tolerance does not excuse an unlisted file next to a missing input",
  async (t) => {
    await rejects(t, manifest(), "unlisted packet file stray.md", {
      allowMissing: true,
      prepare: async (run) => {
        await fs.rm(path.join(run, "packets", "alpha", "input.md"));
        await write(run, "packets/alpha/stray.md");
      },
    });
  },
);

rootTest(
  "negative: a missing prompt is returned even with tolerance",
  async (t) => {
    const { error } = await assess(t, manifest(), {
      allowMissing: true,
      prepare: (run) => fs.rm(path.join(run, "packets", "alpha", "prompt.md")),
    });
    assert.ok(isNotExist(error));
    assert.match((error as Error).message, /^packets\/alpha\/prompt\.md: /);
  },
);

rootTest(
  "negative: a harness identity that differs between scenarios is mixed run-wide",
  async (t) => {
    const inventories = new Map(
      ["with_skill", "old_skill"].map((c) => [
        key(c, "beta"),
        inventory({ harness: "other" }),
      ]),
    );
    await rejects(
      t,
      manifest({}, ["alpha", "beta"]),
      "mixed run-wide harness identities",
      { inventories },
    );
  },
);

rootTest(
  "negative: lanes whose shared, scenario or fixture bytes differ are incomparable",
  async (t) => {
    for (const overrides of [
      { shared: "x" },
      { scenario: "x" },
      { fixture: "x" },
    ])
      await rejects(
        t,
        manifest(),
        "incomparable configurations: shared, harness, scenario, or fixture bytes differ",
        {
          inventories: new Map([
            [key("old_skill", "alpha"), inventory(overrides)],
          ]),
        },
      );
  },
);

rootTest(
  "negative: a differing harness is reported as run-wide before comparability",
  async (t) => {
    await rejects(t, manifest(), "mixed run-wide harness identities", {
      inventories: new Map([
        [key("old_skill", "alpha"), inventory({ bank: "x" })],
      ]),
    });
  },
);

rootTest(
  "negative: shared bytes that differ between scenarios are mixed run-wide",
  async (t) => {
    const inventories = new Map(
      ["with_skill", "old_skill"].map((c) => [
        key(c, "beta"),
        inventory({ shared: "other" }),
      ]),
    );
    await rejects(
      t,
      manifest({}, ["alpha", "beta"]),
      "mixed run-wide shared identities",
      { inventories },
    );
  },
);

rootTest("negative: the with_skill lane is required", async (t) => {
  await rejects(
    t,
    manifest({ configurations: [record("old_skill", ["alpha"])] }),
    "with_skill configuration is required",
  );
});

rootTest("negative: at least one control lane is required", async (t) => {
  await rejects(
    t,
    manifest({ configurations: [record("with_skill", ["alpha"])] }),
    "at least one control configuration is required",
  );
});

// ---- the manifest assessment through the aggregate run loader ----

const loaderSkip =
  !rootReadsFast &&
  "real root operations take tens of seconds each on Windows (AGENTICS_EVALS_SLOW=1)";

/**
 * Lays out a paired run whose configurations each list `input.md`, and returns
 * loader hooks that accept only that packet and check its copied bytes.
 */
async function loaderRun(
  t: TestContext,
  configurations = ["with_skill", "without_skill"],
) {
  const run = await makeRun(t);
  const raw = new TextEncoder().encode('{"packet":"valid"}');
  const m: ConfigurationRunManifest = {
    version: configurationManifestVersion,
    kind: "",
    asset: "fixture",
    providers: [{ name: "codex", requestedModel: "model" }],
    scenarios: ["happy"],
    configurations: configurations.map((name) => ({
      name,
      root: name === "with_skill" ? "." : `controls/${name}`,
      snapshot: name === "old_skill" ? "v1" : "",
      packets: new Map([["happy", raw]]),
    })),
  };
  for (const c of m.configurations!) {
    const rel = c.root === "." ? "packets/happy" : `${c.root}/packets/happy`;
    await write(run, `${rel}/input.md`, "input");
    await write(run, `${rel}/prompt.md`, "prompt");
  }
  await fs.writeFile(
    path.join(run, "configurations.json"),
    encodeConfigurationManifest(m),
  );
  const hooks: AggregateRunHooks = {
    validateName(name) {
      if (name !== "fixture") throw new Error(`invalid asset ${name}`);
    },
    inspectPacket(packet) {
      if (text(packet) !== '{"packet":"valid"}')
        throw new Error("invalid packet");
      return inventory({ skill: "skill", paths: ["input.md"] });
    },
    validatePacket(selection, _raw, data, incomplete) {
      if (selection.asset !== "fixture" || selection.scenario !== "happy")
        throw new Error("wrong selection");
      if (incomplete) return;
      if (
        text(data.get("input.md")!) !== "input" ||
        text(data.get("prompt.md")!) !== "prompt"
      )
        throw new Error("packet input mismatch");
    },
    kindForAsset: () => AssetKind.Skill,
    validAsset: () => true,
    extractOutput: (_provider, output) => ({ final: output, warnings: [] }),
  };
  return { run, hooks };
}

test(
  "a cycle that binds one control still validates the unbound control's captured inputs",
  { skip: loaderSkip },
  async (t) => {
    const { run, hooks } = await loaderRun(t, [
      "with_skill",
      "without_skill",
      "old_skill",
    ]);
    const record = decodeCycleRecord(
      Buffer.from(
        cycleRecordText({
          asset: "skills/fixture/SKILL.md",
          name: "fixture",
          scenarios: ["happy"],
          providers: [{ name: "codex", requestedModel: "model" }],
          control: { configuration: "without_skill", digest: null },
        }),
      ),
    );
    const loadBound = () =>
      loadAggregateRun(
        hooks,
        run,
        ["happy"],
        ["codex"],
        true,
        true,
        undefined,
        record,
      );
    const loaded = await loadBound();
    assert.equal(loaded.error, null);
    assert.deepEqual(
      loaded.run.Comparisons?.map((c) => c.Configuration),
      ["without_skill"],
    );
    await write(
      run,
      "controls/old_skill/packets/happy/unlisted.md",
      "unlisted",
    );
    const invalid = await loadBound();
    assert.equal(
      invalid.error?.message,
      "configuration manifest: unlisted packet file unlisted.md",
    );
    assert.equal(invalid.run.CardLoadingStarted, false);
  },
);

// oracle: TestRunManifestMissingInputsPreservesHistoricalSelection
test(
  "negative: a missing copied input stops the strict load, and the report load keeps the manifest selection",
  { skip: loaderSkip },
  async (t) => {
    const { run, hooks } = await loaderRun(t);
    await fs.rm(path.join(run, "packets", "happy", "input.md"));
    const strict = await loadAggregateRun(hooks, run, null, null, false, false);
    assert.ok(isNotExist(strict.error), String(strict.error));
    assert.equal(strict.run.Manifest, null);
    assert.equal(strict.run.CardLoadingStarted, false);
    const historical = await loadAggregateRunForReport(
      hooks,
      run,
      null,
      null,
      false,
      false,
    );
    assert.ok(isNotExist(historical.error), String(historical.error));
    assert.notEqual(historical.run.Manifest, null);
    assert.equal(historical.run.CardLoadingStarted, true);
    assert.deepEqual(Object.keys(historical.run.Controls), ["without_skill"]);
    assert.equal(historical.run.Comparisons?.length, 1);
  },
);

// oracle: TestRunManifestRejectsUnlistedFileBeforeLoadingCards
test(
  "negative: an unlisted packet file stops the load before any card is read",
  { skip: loaderSkip },
  async (t) => {
    const { run, hooks } = await loaderRun(t);
    await write(run, "packets/happy/unlisted.md", "unlisted");
    const loaded = await loadAggregateRun(hooks, run, null, null, false, false);
    assert.equal(
      loaded.error?.message,
      "configuration manifest: unlisted packet file unlisted.md",
    );
    assert.equal(loaded.run.CardLoadingStarted, false);
  },
);

// oracle: TestRunManifestPacketCallbackReceivesBoundedInputs
test(
  "the packet hook receives the copied bytes, and copied inputs are read within a byte bound",
  { skip: loaderSkip },
  async (t) => {
    const { run, hooks } = await loaderRun(t);
    let bytesSeen = false;
    const loaded = await loadAggregateRun(
      {
        ...hooks,
        validatePacket(selection, raw, data, incomplete) {
          if (!incomplete) bytesSeen = true;
          hooks.validatePacket(selection, raw, data, incomplete);
        },
      },
      run,
      null,
      null,
      false,
      false,
    );
    assert.equal(loaded.error, null);
    assert.equal(bytesSeen, true);
    assert.equal(loaded.run.CardLoadingStarted, true);
    const root = await openRoot(run);
    try {
      await assert.rejects(
        readInputBounded(root, "packets/happy/input.md", 4),
        { message: "read packets/happy/input.md: input exceeds 4-byte limit" },
      );
    } finally {
      await root.close();
    }
  },
);

test("bounded concurrent packet reads preserve deterministic first-missing and unlisted-file errors", async (t) => {
  const manyPaths = Array.from(
    { length: 24 },
    (_, i) => `nested/file-${String(i).padStart(2, "0")}.md`,
  );
  const inv = inventory({ paths: manyPaths });
  const m = manifest();
  const inventories = new Map([
    [key("with_skill", "alpha"), inv],
    [key("old_skill", "alpha"), inv],
  ]);

  const run = await makeRun(t);
  await lay(run, m, inventories);

  // Valid packet succeeds with shared openRoot (and leaves caller's root open).
  const shared = await openRoot(run);
  try {
    const fake = hooksFor(inventories);
    await validateConfigurationManifestWithRoot(fake.hooks, m, false, shared);
    assert.equal(fake.calls.length, 4);
    assert.equal(fake.calls[1]!.data.size, manyPaths.length + 1);
    // Caller's root remains open after validateConfigurationManifestWithRoot.
    assert.ok((await shared.lstat("packets")).isDirectory());

    // Remove two files across concurrency waves: index 3 must be reported before index 19.
    await fs.rm(path.join(run, "packets", "alpha", "nested", "file-19.md"));
    await fs.rm(path.join(run, "packets", "alpha", "nested", "file-03.md"));
    await assert.rejects(
      validateConfigurationManifestWithRoot(
        hooksFor(inventories).hooks,
        m,
        true,
        shared,
      ),
      (error: unknown) => {
        assert.ok(isNotExist(error));
        assert.match(
          (error as Error).message,
          /^packets\/alpha\/nested\/file-03\.md: /,
        );
        return true;
      },
    );

    // An unlisted file is still caught on the sub-root walk even alongside missing inputs.
    await write(run, "packets/alpha/nested/stray.md", "stray");
    await assert.rejects(
      validateConfigurationManifestWithRoot(
        hooksFor(inventories).hooks,
        m,
        true,
        shared,
      ),
      { message: "unlisted packet file nested/stray.md" },
    );

    // An earlier missing input precedes a later duplicate path in strict mode,
    // while tolerance still surfaces the duplicate path.
    const dupInv = inventory({
      paths: ["nested/file-03.md", "nested/file-00.md", "nested/file-00.md"],
    });
    const dupInventories = new Map([
      [key("with_skill", "alpha"), dupInv],
      [key("old_skill", "alpha"), dupInv],
    ]);
    await assert.rejects(
      validateConfigurationManifestWithRoot(
        hooksFor(dupInventories).hooks,
        m,
        false,
        shared,
      ),
      (error: unknown) => {
        assert.ok(isNotExist(error));
        assert.match(
          (error as Error).message,
          /^packets\/alpha\/nested\/file-03\.md: /,
        );
        return true;
      },
    );
    await assert.rejects(
      validateConfigurationManifestWithRoot(
        hooksFor(dupInventories).hooks,
        m,
        true,
        shared,
      ),
      { message: "duplicate packet input" },
    );
  } finally {
    await shared.close();
  }
});

const sha = (bytes: string | Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/** One graded companion the production verb ran on a confirmed Claude lane. */
async function gradedWorkspace(t: TestContext, scenario = "draft") {
  const { exit, out, laneDir, io } = await companionHarness(t).run({
    scenario,
  });
  assert.equal(exit, 0, io.stderrText + io.stdoutText);
  const names = await fs.readdir(laneDir);
  const file = (suffix: string) =>
    path.join(
      laneDir,
      names.find((name) => name.endsWith(suffix))!,
    );
  const paths = {
    delivery: file(".delivery.json"),
    grade: file(".delivery-grade.json"),
    card: file("claude.scorecard.json"),
    observation: file("claude.workspace.json"),
  };
  type Json = Record<string, unknown>;
  const edit = async (name: string, change: (value: Json) => void) => {
    const value = JSON.parse(await fs.readFile(name, "utf8")) as Json;
    change(value);
    const after = JSON.stringify(value);
    await fs.writeFile(name, after);
    return sha(after);
  };
  return {
    out,
    paths,
    /** Keeps the grade chain intact, so only the edited fact can matter. */
    delivery: async (change: (value: Json) => void) => {
      const deliveryDigest = await edit(paths.delivery, change);
      await edit(paths.grade, (grade) =>
        Object.assign(grade, { deliveryDigest }),
      );
    },
    observation: (change: (value: Json) => void) =>
      edit(paths.observation, change),
    card: async (change: (value: Json) => void) => {
      const scorecardDigest = await edit(paths.card, change);
      await edit(paths.grade, (grade) =>
        Object.assign(grade, { scorecardDigest }),
      );
    },
    assess: async (expected?: { inputDigest: string }) => {
      const cardBytes = await fs.readFile(paths.card);
      const card = parseStoredScorecardForAsset(
        cardBytes,
        "claude",
        scenario,
        "skills/git/SKILL.md",
        () => AssetKind.Skill,
      );
      const grade = await fs.readFile(paths.grade);
      const { run, attempt } = JSON.parse(grade.toString()) as Record<
        "run" | "attempt",
        string
      >;
      const root = await openRoot(laneDir);
      try {
        return await assessRetainedValidity(root, cardBytes, card, {
          root: out,
          prefix: ".",
          artifactSources: new Map(),
          ...(expected && {
            expected: { ...expected, run, attempt, gradeDigest: sha(grade) },
          }),
        });
      } finally {
        await root.close();
      }
    },
  };
}

rootTest(
  "a graded workspace card is assessed from its pinned bank",
  async (t) => {
    const run = await gradedWorkspace(t);
    const validity = await run.assess();
    assert.equal(validity.gap, undefined);
    assert.equal(validity.unconfirmedDelivery, undefined);
    assert.deepEqual(validity.assertions, [
      { id: "A1", disposition: "pass" },
      { id: "A2", disposition: "pass" },
    ]);
  },
);

rootTest(
  "negative: a delivery that names a subject input still needs those exact bytes",
  async (t) => {
    const run = await gradedWorkspace(t);
    const input =
      "%% scenario draft\n%% case\n### Write the plan\n%% turn\nCreate plan.md.\n";
    await fs.writeFile(
      path.join(run.out, "packets", "draft", subjectInputPacketPath),
      input,
    );
    for (const [bytes, disposition] of [
      [input, "pass"],
      ["other", "gap"],
    ] as const) {
      await run.delivery((value) => (value.inputDigest = sha(bytes)));
      const { assertions } = await run.assess();
      assert.deepEqual(
        assertions.map((assertion) => assertion.disposition),
        [disposition, disposition],
      );
    }
  },
);

rootTest(
  "negative: a graded workspace card stays a gap when any one binding fails",
  async (t) => {
    type Run = Awaited<ReturnType<typeof gradedWorkspace>>;
    /** Edits the observation and rebinds it, so only the edited fact differs. */
    const observed =
      (fields: Record<string, unknown>) =>
      async ({ observation, delivery }: Run) => {
        const workspaceDigest = await observation((value) =>
          Object.assign(value.observation as object, fields),
        );
        await delivery((value) => Object.assign(value, { workspaceDigest }));
      };
    const cases: Record<string, (run: Run) => unknown> = {
      "no workspace digest": (run) =>
        run.delivery((value) => delete value.workspaceDigest),
      "a subject input digest": (run) =>
        run.delivery((value) => (value.inputDigest = sha("input"))),
      "another delivery kind": (run) =>
        run.delivery((value) => (value.kind = "workspace-smoke")),
      "a changed observation": (run) =>
        run.observation((value) => (value.commit_count = 9)),
      "a missing observation": (run) => fs.rm(run.paths.observation),
      "a smoke observation": observed({ kind: "smoke" }),
      "an offline observation": observed({ kind: "offline-hooks" }),
      "another run": observed({ run: "run-other" }),
      "another attempt": observed({ attempt: "attempt-other" }),
      "another lane": observed({ lane: "codex" }),
      "another bank digest": observed({ bankDigest: sha("bank") }),
      "a changed bank": (run) =>
        fs.appendFile(
          path.join(run.out, "packets", "draft", "_eval", "bank.md"),
          "\nnote\n",
        ),
      "a changed prompt": (run) =>
        fs.appendFile(path.join(run.out, "packets", "draft", "prompt.md"), "x"),
      "an unconfirmed Claude turn": (run) =>
        run.delivery((value) => {
          const [turn] = value.turns as Record<string, unknown>[];
          turn!.receipt = { status: "unconfirmed" };
        }),
      "a grade of other bytes": (run) =>
        fs.appendFile(run.paths.delivery, "\n"),
    };
    for (const [name, spoil] of Object.entries(cases)) {
      const run = await gradedWorkspace(t);
      await spoil(run);
      const { assertions } = await run.assess();
      assert.deepEqual(
        assertions.map(({ id, disposition }) => [id, disposition]),
        [
          ["A1", "gap"],
          ["A2", "gap"],
        ],
        name,
      );
    }
    // A smoke run relabeled as graded still has a bank that decides no action.
    const smoke = await gradedWorkspace(t, "checked");
    await smoke.card((value) => (value.delivery_version = 1));
    await smoke.delivery((value) => (value.kind = "subject"));
    await observed({ kind: "graded" })(smoke);
    const relabeled = await smoke.assess();
    assert.deepEqual(
      relabeled.assertions.map(({ disposition }) => disposition),
      ["gap", "gap"],
    );
    // A campaign pins the subject input it submitted, which this lane has none of.
    const run = await gradedWorkspace(t);
    const pinned = await run.assess({ inputDigest: sha("input") });
    assert.ok(pinned.assertions.every((a) => a.disposition === "gap"));
  },
);
