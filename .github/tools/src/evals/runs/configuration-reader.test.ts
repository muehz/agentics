import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { cycleRecordText } from "../compare/results-fixtures/runs.ts";
import { FilesystemError, isNotExist } from "../platform/fs-error.ts";
import { AssetKind } from "../results/kind.ts";
import {
  Criteria,
  marshalNormalizedScorecard,
  type RubricCheck,
  type Scorecard,
} from "../results/scorecard.ts";
import { testScorecard, uniformScores } from "../results/testing.ts";
import type { Root } from "../storage/root.ts";
import { memoryRoot, type Tree } from "../storage/testing.ts";
import {
  loadAggregateRun,
  loadAggregateRunForReport,
  loadAggregateRunWithOptions,
  manifestAssetPath,
  type AggregateRunHooks,
  type RunLoaderEnvironment,
} from "./configuration-reader.ts";
import {
  configurationManifestVersion,
  encodeConfigurationManifest,
  type ConfigurationRunManifest,
} from "./manifest.ts";
import { readRetainedManifest } from "./assessment-run.ts";
import {
  MaxEvidenceBytes,
  readInputBounded,
  type PacketInventory,
} from "./reader.ts";

// ---- hooks and environments ----

const inventory = (): PacketInventory => ({
  skill: "",
  bank: "",
  rubric: "",
  harness: "",
  shared: "",
  scenario: "",
  fixture: "",
  paths: null,
});

const hooks: AggregateRunHooks = {
  validateName: () => {},
  inspectPacket: inventory,
  validatePacket: () => {},
  kindForAsset: () => AssetKind.Skill,
  validAsset: () => true,
  extractOutput: (_provider, raw) => ({ final: raw, warnings: [] }),
};

interface Probe {
  environment: RunLoaderEnvironment;
  opened: string[];
  closed: number;
  checked: string[];
  validations: {
    hooks: unknown;
    results: string;
    manifest: ConfigurationRunManifest;
    allowMissingInputs: boolean;
  }[];
}

/** An environment serving `tree`; `validate` stands in for manifest assessment. */
function serve(
  tree: Tree,
  options: {
    validate?: (allowMissingInputs: boolean) => void;
    check?: (results: string) => void;
  } = {},
): Probe {
  const probe: Probe = {
    opened: [],
    closed: 0,
    checked: [],
    validations: [],
    environment: {
      checkRoot(results) {
        probe.checked.push(results);
        options.check?.(results);
      },
      async openRoot(results) {
        probe.opened.push(results);
        return memoryRoot(tree, () => {
          probe.closed++;
        });
      },
      async validateManifest(reader, results, manifest, allowMissingInputs) {
        probe.validations.push({
          hooks: reader,
          results,
          manifest,
          allowMissingInputs,
        });
        options.validate?.(allowMissingInputs);
      },
    },
  };
  return probe;
}

const RESULTS = join("out", "runs", "paired");
const SCENARIOS = ["happy", "edge"];
const PROVIDERS = ["claude", "codex"];

function manifestOf(
  configurations: string[],
  overrides: Partial<ConfigurationRunManifest> = {},
): ConfigurationRunManifest {
  return {
    version: configurationManifestVersion,
    kind: "skill",
    asset: "x",
    providers: PROVIDERS.map((name) => ({
      name,
      requestedModel: `${name}-model`,
    })),
    scenarios: SCENARIOS,
    configurations: configurations.map((name) => ({
      name,
      root: name === "with_skill" ? "." : `controls/${name}`,
      snapshot: name === "old_skill" ? "v1" : "",
      packets: new Map(
        SCENARIOS.map((s) => [s, Buffer.from(`"${name}/${s}"`)] as const),
      ),
    })),
    ...overrides,
  };
}

function cardOf(
  configuration: string,
  provider: string,
  scenario: string,
  overrides: Partial<Scorecard> = {},
): Buffer {
  return marshalNormalizedScorecard(
    testScorecard({
      configuration,
      provider,
      scenario,
      requestedModel: `${provider}-model`,
      scores: uniformScores(configuration === "with_skill" ? 5 : 4),
      ...overrides,
    }),
  );
}

function separatelyGradedCard(
  configuration: string,
  provider: string,
  scenario: string,
  graderModel = `${provider}-model`,
): Buffer {
  return cardOf(configuration, provider, scenario, {
    ...(graderModel !== `${provider}-model` && { graderModel }),
    grading: {
      method: "separate-provider-v1",
      subject: { provider, requested_model: `${provider}-model` },
      grader: { provider, requested_model: graderModel },
    },
  });
}

/** The tree of a paired run: the manifest and every card of every configuration. */
function pairedTree(
  m: ConfigurationRunManifest,
  skip: readonly string[] = [],
): Tree {
  const tree: Tree = {
    "configurations.json": Buffer.from(encodeConfigurationManifest(m)),
  };
  for (const c of m.configurations ?? [])
    for (const s of m.scenarios ?? [])
      for (const p of m.providers ?? []) {
        const rel = [c.root === "." ? "" : `${c.root}/`, s, "/", p.name]
          .join("")
          .concat(".scorecard.json");
        if (!skip.includes(`${c.name}/${s}/${p.name}`))
          tree[rel] = cardOf(c.name, p.name, s);
      }
  return tree;
}

const paired = () => manifestOf(["with_skill", "old_skill"]);

describe("legacy layout", () => {
  test("a card omitting grading is rejected at parse time while valid siblings load", async () => {
    const probe = serve({
      "happy/claude.scorecard.json": cardOf("", "claude", "happy", {
        grading: undefined,
      }),
      "edge/claude.scorecard.json": separatelyGradedCard("", "claude", "edge"),
    });
    const loaded = await loadAggregateRun(
      hooks,
      RESULTS,
      SCENARIOS,
      ["claude"],
      true,
      true,
      probe.environment,
    );

    assert.equal(loaded.error, null);
    assert.deepEqual(loaded.run.Scenarios, SCENARIOS);
    assert.deepEqual(loaded.run.Providers, ["claude"]);
    assert.equal(loaded.run.Manifest, null);
    const cards = loaded.run.Current.Cards.claude!;
    assert.equal(cards.happy, undefined);
    assert.equal(cards.edge!.grading?.method, "separate-provider-v1");
    assert.ok(loaded.run.Current.Lanes[0]!.Missing?.includes("happy"));
    assert.ok(
      loaded.run.Current.Lanes[0]!.Diagnostics?.some((d) =>
        /happy[\\/]claude\.scorecard\.json.*grading.*separate-provider-v1/.test(
          d,
        ),
      ),
      JSON.stringify(loaded.run.Current.Lanes[0]!.Diagnostics),
    );
  });

  test("a directory without a manifest loads its cards as one configuration", async () => {
    const probe = serve({
      "happy/claude.scorecard.json": cardOf("", "claude", "happy"),
      "edge/claude.scorecard.json": cardOf("", "claude", "edge"),
      "adversarial/claude.scorecard.json": cardOf("", "claude", "adversarial"),
    });
    const { run, errors, error } = await loadAggregateRun(
      hooks,
      RESULTS,
      ["happy", "edge", "routing_boundary"],
      ["claude"],
      true,
      true,
      probe.environment,
    );
    assert.equal(error, null);
    assert.deepEqual(errors, []);
    assert.equal(run.CardLoadingStarted, true);
    assert.equal(run.Manifest, null);
    assert.deepEqual(run.Scenarios, ["happy", "edge", "routing_boundary"]);
    assert.deepEqual(run.Providers, ["claude"]);
    assert.deepEqual(run.Controls, {});
    assert.equal(run.Comparisons, null);
    assert.equal(run.Current.Lanes.length, 1);
    assert.equal(run.Current.Lanes[0]!.Provider, "claude");
    assert.deepEqual(run.Current.Lanes[0]!.Missing, ["routing_boundary"]);
    assert.deepEqual(Object.keys(run.Current.Cards.claude!), ["happy", "edge"]);
    assert.deepEqual(probe.checked, [RESULTS]);
    assert.deepEqual(probe.opened, [RESULTS]);
    assert.deepEqual(probe.validations, []);
  });

  test("negative: an empty or unsafe legacy selection is rejected before any card is read", async () => {
    const tree: Tree = {
      "happy/claude.scorecard.json": cardOf("", "claude", "happy"),
    };
    for (const [scenarios, providers, message] of [
      [[], ["claude"], "empty aggregate selection"],
      [null, ["claude"], "empty aggregate selection"],
      [["happy"], [], "empty aggregate selection"],
      [["a/b"], ["claude"], 'unsafe or duplicate aggregate selection "a/b"'],
      [
        ["happy", "happy"],
        ["claude"],
        'unsafe or duplicate aggregate selection "happy"',
      ],
      [
        ["happy"],
        ["claude", "claude"],
        'unsafe or duplicate aggregate selection "claude"',
      ],
    ] as const) {
      const { run, error } = await loadAggregateRun(
        hooks,
        RESULTS,
        scenarios,
        providers,
        true,
        true,
        serve(tree).environment,
      );
      assert.equal(error?.message, message);
      assert.equal(run.CardLoadingStarted, false);
      assert.deepEqual(run.Current.Lanes, []);
    }
  });

  test("a legacy selection is not limited to a roster, so a name with no cards is missing", async () => {
    const { run, error } = await loadAggregateRun(
      hooks,
      RESULTS,
      ["happy"],
      ["claude", "nobody"],
      true,
      true,
      serve({ "happy/claude.scorecard.json": cardOf("", "claude", "happy") })
        .environment,
    );
    assert.equal(error, null);
    assert.deepEqual(run.Current.Lanes[1]!.Missing, ["happy"]);
  });

  test("negative: an unreadable manifest is a manifest error, not a legacy run", async () => {
    const { run, error } = await loadAggregateRun(
      hooks,
      RESULTS,
      ["happy"],
      ["claude"],
      true,
      true,
      serve({
        "configurations.json": "dir",
        "happy/claude.scorecard.json": cardOf("", "claude", "happy"),
      }).environment,
    );
    assert.equal(
      error?.message,
      "configuration manifest: packet input configurations.json is not a regular file",
    );
    assert.equal(run.CardLoadingStarted, false);
    assert.deepEqual(run.Current.Lanes, []);
  });

  test("negative: a results path that fails the ancestor check is returned unprefixed and never opened", async () => {
    const probe = serve(
      {},
      {
        check() {
          throw new Error("ancestor is a symlink");
        },
      },
    );
    const { run, error } = await loadAggregateRun(
      hooks,
      RESULTS,
      ["happy"],
      ["claude"],
      true,
      true,
      probe.environment,
    );
    assert.equal(error?.message, "ancestor is a symlink");
    assert.deepEqual(probe.opened, []);
    assert.equal(run.CardLoadingStarted, false);
  });

  test("negative: a root that cannot be opened is returned unprefixed", async () => {
    const environment: RunLoaderEnvironment = {
      ...serve({}).environment,
      async openRoot() {
        throw new FilesystemError("openat", RESULTS, "not-exist", "gone");
      },
    };
    const { error } = await loadAggregateRun(
      hooks,
      RESULTS,
      ["happy"],
      ["claude"],
      true,
      true,
      environment,
    );
    assert.equal(error?.message, `openat ${RESULTS}: gone`);
  });

  test("negative: the opened root is closed on every path", async () => {
    const tree = pairedTree(paired());
    const cases: [Probe, () => Promise<unknown>][] = [];
    const add = (probe: Probe, load: (probe: Probe) => Promise<unknown>) =>
      cases.push([probe, () => load(probe)]);
    add(serve(tree), (p) =>
      loadAggregateRun(hooks, RESULTS, null, null, false, false, p.environment),
    );
    add(serve({ "configurations.json": Buffer.from("{") }), (p) =>
      loadAggregateRun(hooks, RESULTS, null, null, false, false, p.environment),
    );
    add(serve(tree), (p) =>
      loadAggregateRun(hooks, RESULTS, null, ["x"], false, true, p.environment),
    );
    add(serve({}), (p) =>
      loadAggregateRun(hooks, RESULTS, ["a"], ["b"], true, true, p.environment),
    );
    for (const [probe, load] of cases) {
      await load();
      assert.equal(probe.opened.length, 1);
      assert.equal(probe.closed, 1);
    }
  });
});

describe("manifest", () => {
  test("control cards omitting grading are rejected at parse time while valid current lanes still load", async () => {
    const tree = pairedTree(paired());
    for (const scenario of SCENARIOS)
      for (const provider of PROVIDERS)
        tree[`controls/old_skill/${scenario}/${provider}.scorecard.json`] =
          cardOf("old_skill", provider, scenario, { grading: undefined });

    const loaded = await loadAggregateRun(
      hooks,
      RESULTS,
      null,
      null,
      false,
      false,
      serve(tree).environment,
    );

    assert.equal(loaded.error, null);
    assert.deepEqual(loaded.run.Scenarios, SCENARIOS);
    assert.deepEqual(loaded.run.Providers, PROVIDERS);
    assert.equal(loaded.run.Manifest?.asset, "x");
    assert.deepEqual(Object.keys(loaded.run.Controls), ["old_skill"]);
    assert.equal(
      loaded.run.Current.Cards.claude!.edge!.scores.routing_accuracy,
      5,
    );
    for (const lane of loaded.run.Controls.old_skill!.Lanes) {
      assert.equal(lane.N, 0);
      assert.deepEqual(lane.Missing, SCENARIOS);
      assert.ok(
        lane.Diagnostics?.some((d) => /grading.*separate-provider-v1/.test(d)),
        JSON.stringify(lane.Diagnostics),
      );
    }
    assert.ok(loaded.run.Comparisons!.every((c) => !c.Complete));
  });

  test("a report rejects cards omitting grading at parse time while narrowing to valid providers succeeds", async (t) => {
    const tree = pairedTree(paired());
    for (const scenario of SCENARIOS) {
      tree[`${scenario}/claude.scorecard.json`] = cardOf(
        "with_skill",
        "claude",
        scenario,
        { grading: undefined },
      );
      tree[`controls/old_skill/${scenario}/claude.scorecard.json`] = cardOf(
        "old_skill",
        "claude",
        scenario,
        { grading: undefined },
      );
    }
    const round = t.mock.method(Math, "trunc");
    const int64Sum = t.mock.method(BigInt, "asIntN");

    const loaded = await loadAggregateRunForReport(
      hooks,
      RESULTS,
      null,
      null,
      false,
      false,
      serve(tree).environment,
    );

    for (const leaf of [loaded.run.Current, loaded.run.Controls.old_skill!]) {
      assert.deepEqual(leaf.Cards.claude, {});
      assert.equal(
        leaf.Cards.codex!.happy!.grading?.method,
        "separate-provider-v1",
      );
      const claudeLane = leaf.Lanes.find((l) => l.Provider === "claude")!;
      assert.equal(claudeLane.N, 0);
      assert.ok(
        claudeLane.Diagnostics?.some((d) =>
          /grading.*separate-provider-v1/.test(d),
        ),
        JSON.stringify(claudeLane.Diagnostics),
      );
    }

    const narrowed = await loadAggregateRunForReport(
      hooks,
      RESULTS,
      null,
      ["codex"],
      false,
      true,
      serve(tree).environment,
    );
    assert.equal(narrowed.error, null);
    assert.equal(narrowed.run.Current.Lanes[0]!.Overall, 5);
    assert.equal(
      narrowed.run.Comparisons?.[0]?.Criteria.routing_accuracy?.Delta,
      1,
    );
    assert.ok(round.mock.callCount() > 0, "probe must observe lane arithmetic");
    assert.ok(
      int64Sum.mock.callCount() > 0,
      "probe must observe comparison arithmetic",
    );
  });

  test("without assertion validity, only supported matching rubric contracts yield paired deltas and flags", async () => {
    const chunk = {
      unit: "chunk-01",
      reads: "observed" as const,
      supported: [...Criteria],
      gaps: [],
    };
    const checked: RubricCheck = {
      version: 1,
      chunk_count: 1,
      chunks: [chunk],
    };
    const gap: RubricCheck = {
      version: 1,
      chunk_count: 2,
      chunks: [
        chunk,
        {
          ...chunk,
          unit: "chunk-02",
          supported: Criteria.slice(1),
          gaps: [{ criterion: "routing_accuracy", code: "invalid_reason" }],
        },
      ],
    };
    for (const [current, control, complete] of [
      [checked, checked, true],
      [undefined, undefined, true],
      [checked, undefined, false],
      [undefined, checked, false],
      [gap, checked, false],
      [checked, gap, false],
    ] as const) {
      const tree = pairedTree(paired());
      tree["happy/codex.scorecard.json"] = cardOf(
        "with_skill",
        "codex",
        "happy",
        {
          rubricCheck: current,
          scores: uniformScores(3),
          tokens: 11n,
        },
      );
      tree["controls/old_skill/happy/codex.scorecard.json"] = cardOf(
        "old_skill",
        "codex",
        "happy",
        {
          rubricCheck: control,
          tokens: 10n,
        },
      );
      const { run, error } = await loadAggregateRun(
        hooks,
        RESULTS,
        ["happy"],
        ["codex"],
        true,
        true,
        serve(tree).environment,
      );
      assert.equal(error, null);
      const old = run.Controls.old_skill!;
      assert.equal(run.Current.Validity, undefined);
      assert.equal(old.Validity, undefined);
      assert.equal(run.Current.Cards.codex!.happy!.tokens, 11n);
      assert.equal(old.Cards.codex!.happy!.tokens, 10n);
      const pair = run.Comparisons![0]!;
      assert.equal(pair.Complete, complete);
      assert.equal(pair.Pairs, complete ? 1 : 0);
      assert.equal(pair.Tokens.N, pair.Pairs);
      if (complete) {
        assert.equal(pair.Criteria.routing_accuracy?.Delta, -1);
        assert.ok(pair.Flags?.includes("happy/routing_accuracy: control-win"));
      } else {
        assert.deepEqual(pair.Missing, ["happy"]);
        assert.deepEqual(pair.Criteria, {});
        assert.equal(pair.Flags, null);
      }
    }
  });

  test("a complete paired run yields one complete comparison per provider", async () => {
    const probe = serve(pairedTree(paired()));
    const { run, errors, error } = await loadAggregateRun(
      hooks,
      RESULTS,
      null,
      null,
      false,
      false,
      probe.environment,
    );
    assert.equal(error, null);
    assert.deepEqual(errors, []);
    assert.equal(run.CardLoadingStarted, true);
    assert.equal(run.Manifest?.asset, "x");
    assert.deepEqual(run.Scenarios, SCENARIOS);
    assert.deepEqual(run.Providers, PROVIDERS);
    assert.deepEqual(Object.keys(run.Controls), ["old_skill"]);
    assert.deepEqual(
      run.Current.Lanes.map((l) => l.Provider),
      PROVIDERS,
    );
    assert.deepEqual(
      run.Controls.old_skill!.Lanes.map((l) => l.Provider),
      PROVIDERS,
    );
    assert.equal(run.Current.Cards.claude!.happy!.configuration, "with_skill");
    assert.equal(
      run.Controls.old_skill!.Cards.codex!.edge!.configuration,
      "old_skill",
    );
    assert.deepEqual(
      run.Comparisons!.map((c) => [c.Configuration, c.Provider]),
      [
        ["old_skill", "claude"],
        ["old_skill", "codex"],
      ],
    );
    for (const c of run.Comparisons!) {
      assert.equal(c.Complete, true);
      assert.equal(c.Pairs, 2);
      assert.equal(c.Expected, 2);
      assert.equal(c.Missing, null);
      // The current cards score 5 and the control cards 4.
      assert.equal(c.Criteria.routing_accuracy!.Delta, 1);
    }
    assert.deepEqual(run.Comparisons![0]!.Rubric, [
      "routing_accuracy",
      "workflow_completeness",
      "reference_utilization",
      "output_quality",
      "boundary_discipline",
      "pressure_resilience",
    ]);
    assert.equal(probe.validations.length, 1);
    assert.equal(probe.validations[0]!.hooks, hooks);
    assert.equal(probe.validations[0]!.results, RESULTS);
    assert.equal(probe.validations[0]!.allowMissingInputs, false);
    assert.equal(probe.validations[0]!.manifest.asset, "x");
  });

  test("negative: the current configuration is never compared with itself and controls keep manifest order", async () => {
    const m = manifestOf(["old_skill", "with_skill", "without_skill"]);
    const { run, error } = await loadAggregateRun(
      hooks,
      RESULTS,
      null,
      null,
      false,
      false,
      serve(pairedTree(m)).environment,
    );
    assert.equal(error, null);
    assert.deepEqual(
      run.Comparisons!.map((c) => `${c.Configuration}/${c.Provider}`),
      [
        "old_skill/claude",
        "old_skill/codex",
        "without_skill/claude",
        "without_skill/codex",
      ],
    );
    assert.deepEqual(Object.keys(run.Controls), ["old_skill", "without_skill"]);
    assert.equal(run.Current.Cards.claude!.happy!.configuration, "with_skill");
  });

  test("negative: a control named __proto__ stays an own key of the controls", async () => {
    const m = manifestOf(["__proto__", "with_skill"]);
    const { run, error } = await loadAggregateRun(
      hooks,
      RESULTS,
      null,
      null,
      false,
      false,
      serve(pairedTree(m)).environment,
    );
    assert.equal(error, null);
    assert.deepEqual(Object.keys(run.Controls), ["__proto__"]);
    assert.equal(Object.hasOwn(run.Controls, "__proto__"), true);
    assert.equal(Object.getPrototypeOf(run.Controls), Object.prototype);
  });

  test("negative: a control card missing for one scenario leaves that comparison incomplete with the scenario listed", async () => {
    const { run, error } = await loadAggregateRun(
      hooks,
      RESULTS,
      null,
      null,
      false,
      false,
      serve(pairedTree(paired(), ["old_skill/edge/claude"])).environment,
    );
    assert.equal(error, null);
    const [claude, codex] = run.Comparisons!;
    assert.equal(claude!.Provider, "claude");
    assert.equal(claude!.Complete, false);
    assert.equal(claude!.Pairs, 1);
    assert.deepEqual(claude!.Missing, ["edge"]);
    assert.equal(codex!.Complete, true);
    assert.deepEqual(run.Controls.old_skill!.Lanes[0]!.Missing, ["edge"]);
  });

  test("omitted selections take the manifest's and explicit ones narrow the load", async () => {
    const tree = pairedTree(paired());
    const narrowed = await loadAggregateRun(
      hooks,
      RESULTS,
      ["edge"],
      ["codex"],
      true,
      true,
      serve(tree).environment,
    );
    assert.equal(narrowed.error, null);
    assert.deepEqual(narrowed.run.Scenarios, ["edge"]);
    assert.deepEqual(narrowed.run.Providers, ["codex"]);
    assert.deepEqual(Object.keys(narrowed.run.Current.Cards), ["codex"]);
    assert.deepEqual(Object.keys(narrowed.run.Current.Cards.codex!), ["edge"]);
    assert.deepEqual(
      narrowed.run.Comparisons!.map((c) => [c.Provider, c.Expected]),
      [["codex", 1]],
    );

    // Only one selection explicit: the other still comes from the manifest.
    const providersOnly = await loadAggregateRun(
      hooks,
      RESULTS,
      null,
      ["claude"],
      false,
      true,
      serve(tree).environment,
    );
    assert.deepEqual(providersOnly.run.Scenarios, SCENARIOS);
    assert.deepEqual(providersOnly.run.Providers, ["claude"]);
    const scenariosOnly = await loadAggregateRun(
      hooks,
      RESULTS,
      ["happy"],
      null,
      true,
      false,
      serve(tree).environment,
    );
    assert.deepEqual(scenariosOnly.run.Scenarios, ["happy"]);
    assert.deepEqual(scenariosOnly.run.Providers, PROVIDERS);
  });

  test("negative: an explicit selection outside the manifest is refused before any card is read", async () => {
    const tree = pairedTree(paired());
    const load = (
      scenarios: string[] | null,
      providers: string[] | null,
      explicitScenarios: boolean,
      explicitProviders: boolean,
    ) =>
      loadAggregateRun(
        hooks,
        RESULTS,
        scenarios,
        providers,
        explicitScenarios,
        explicitProviders,
        serve(tree).environment,
      );
    const provider = await load(null, ["x"], false, true);
    assert.equal(provider.error?.message, 'unknown aggregate selection "x"');
    assert.equal(provider.run.CardLoadingStarted, false);
    assert.notEqual(provider.run.Manifest, null);
    assert.deepEqual(provider.run.Current.Lanes, []);
    assert.equal(provider.run.Comparisons, null);

    const scenario = await load(["happy", "nope"], null, true, false);
    assert.equal(scenario.error?.message, 'unknown aggregate selection "nope"');
    assert.equal(scenario.run.CardLoadingStarted, false);

    const empty = await load([], null, true, false);
    assert.equal(empty.error?.message, "empty aggregate selection");
    const duplicate = await load(null, ["claude", "claude"], false, true);
    assert.equal(
      duplicate.error?.message,
      'unsafe or duplicate aggregate selection "claude"',
    );
    const unsafe = await load(["../happy"], null, true, false);
    assert.equal(
      unsafe.error?.message,
      'unsafe or duplicate aggregate selection "../happy"',
    );
  });

  test("negative: a malformed manifest is a prefixed manifest error and starts no card loading", async () => {
    for (const [text, expected] of [
      ["{", /^configuration manifest: .+/],
      ['{"version":1}x', /^configuration manifest: trailing manifest data$/],
      ['{"nope":1}', /^configuration manifest: json: unknown field "nope"$/],
    ] as const) {
      const probe = serve({
        ...pairedTree(paired()),
        "configurations.json": Buffer.from(text),
      });
      const { run, errors, error } = await loadAggregateRun(
        hooks,
        RESULTS,
        null,
        null,
        false,
        false,
        probe.environment,
      );
      assert.match(error!.message, expected);
      assert.deepEqual(errors, [error]);
      assert.equal(run.CardLoadingStarted, false);
      assert.equal(run.Manifest, null);
      assert.deepEqual(run.Current.Lanes, []);
      assert.deepEqual(probe.validations, []);
    }
  });

  test("negative: the packet hook judges every packet while the manifest is decoded", async () => {
    const packetCalls: string[] = [];
    const probe = serve(pairedTree(paired()));
    const { error } = await loadAggregateRun(
      {
        ...hooks,
        inspectPacket(raw) {
          packetCalls.push(Buffer.from(raw).toString("utf8"));
          return inventory();
        },
      },
      RESULTS,
      null,
      null,
      false,
      false,
      probe.environment,
    );
    assert.equal(error, null);
    assert.deepEqual(packetCalls, [
      '"with_skill/edge"',
      '"with_skill/happy"',
      '"old_skill/edge"',
      '"old_skill/happy"',
    ]);

    const refusing = await loadAggregateRun(
      {
        ...hooks,
        inspectPacket() {
          throw new Error("packet refused");
        },
      },
      RESULTS,
      null,
      null,
      false,
      false,
      serve(pairedTree(paired())).environment,
    );
    assert.equal(
      refusing.error?.message,
      "configuration manifest: packet refused",
    );
    assert.equal(refusing.run.CardLoadingStarted, false);
  });

  test("negative: a manifest that fails validation is a prefixed manifest error and starts no card loading", async () => {
    const failing = () =>
      serve(pairedTree(paired()), {
        validate() {
          throw new Error("unsupported configuration manifest version");
        },
      });
    for (const load of [loadAggregateRun, loadAggregateRunForReport] as const) {
      const probe = failing();
      const { run, errors, error } = await load(
        hooks,
        RESULTS,
        null,
        null,
        false,
        false,
        probe.environment,
      );
      assert.equal(
        error?.message,
        "configuration manifest: unsupported configuration manifest version",
      );
      assert.deepEqual(errors, [error]);
      assert.equal(run.CardLoadingStarted, false);
      assert.equal(run.Manifest, null);
      assert.deepEqual(run.Current.Lanes, []);
      assert.equal(run.Comparisons, null);
    }
  });

  test("negative: only the report variant tolerates a missing copied input, and reports it ahead of the read errors", async () => {
    const missing = () =>
      new FilesystemError("openat", "packets/happy/w.md", "not-exist", "gone");
    const tree = pairedTree(paired());
    tree["controls/old_skill/happy/claude.scorecard.json"] = "dir";

    const strict = serve(tree, {
      validate() {
        throw missing();
      },
    });
    const refused = await loadAggregateRun(
      hooks,
      RESULTS,
      null,
      null,
      false,
      false,
      strict.environment,
    );
    assert.equal(
      refused.error?.message,
      "configuration manifest: openat packets/happy/w.md: gone",
    );
    assert.equal(isNotExist(refused.error), true);
    assert.equal(refused.run.CardLoadingStarted, false);
    assert.equal(strict.validations[0]!.allowMissingInputs, false);

    const report = serve(tree, {
      validate() {
        throw missing();
      },
    });
    const { run, errors, error } = await loadAggregateRunForReport(
      hooks,
      RESULTS,
      null,
      null,
      false,
      false,
      report.environment,
    );
    assert.equal(report.validations[0]!.allowMissingInputs, true);
    assert.equal(run.CardLoadingStarted, true);
    assert.notEqual(run.Manifest, null);
    assert.deepEqual(
      errors.map((e) => e.message),
      [
        "configuration manifest: openat packets/happy/w.md: gone",
        `old_skill: ${join(RESULTS, "controls", "old_skill", "happy", "claude.scorecard.json")}: packet input controls/old_skill/happy/claude.scorecard.json is not a regular file`,
      ],
    );
    assert.equal(error!.message, errors.map((e) => e.message).join("\n"));
    assert.equal(isNotExist(errors[0]), true);
    assert.equal(isNotExist(error), true);
    assert.equal(run.Comparisons!.length, 2);

    // Any other validation failure still stops the report load.
    const other = await loadAggregateRunForReport(
      hooks,
      RESULTS,
      null,
      null,
      false,
      false,
      serve(tree, {
        validate() {
          throw new Error("mixed run-wide shared identities");
        },
      }).environment,
    );
    assert.equal(
      other.error?.message,
      "configuration manifest: mixed run-wide shared identities",
    );
    assert.equal(other.run.CardLoadingStarted, false);

    // The general entry point takes the flag directly.
    for (const tolerate of [true, false]) {
      const probe = serve(tree, {
        validate() {
          throw missing();
        },
      });
      const via = await loadAggregateRunWithOptions(
        hooks,
        RESULTS,
        null,
        null,
        false,
        false,
        tolerate,
        probe.environment,
      );
      assert.equal(via.run.CardLoadingStarted, tolerate);
    }
  });

  test("negative: per-configuration read errors are prefixed with the configuration name and joined in manifest order", async () => {
    const tree = pairedTree(paired());
    tree["happy/codex.scorecard.json"] = "dir";
    tree["controls/old_skill/edge/claude.scorecard.json"] = "dir";
    const { run, errors, error } = await loadAggregateRun(
      hooks,
      RESULTS,
      null,
      null,
      false,
      false,
      serve(tree).environment,
    );
    assert.deepEqual(
      errors.map((e) => e.message),
      [
        `with_skill: ${join(RESULTS, "happy", "codex.scorecard.json")}: packet input happy/codex.scorecard.json is not a regular file`,
        `old_skill: ${join(RESULTS, "controls", "old_skill", "edge", "claude.scorecard.json")}: packet input controls/old_skill/edge/claude.scorecard.json is not a regular file`,
      ],
    );
    assert.equal(error!.message, errors.map((e) => e.message).join("\n"));
    assert.equal(error instanceof AggregateError, true);
    // The partial evidence stays on the run.
    assert.equal(run.CardLoadingStarted, true);
    assert.deepEqual(Object.keys(run.Current.Cards.codex!), ["edge"]);
    assert.deepEqual(Object.keys(run.Controls.old_skill!.Cards.claude!), [
      "happy",
    ]);
    assert.equal(run.Comparisons!.length, 2);
    assert.equal(run.Comparisons![0]!.Complete, false);
    assert.equal(run.Comparisons![1]!.Complete, false);
  });

  test("negative: a configuration with several read errors is prefixed once, on its first line", async () => {
    const tree = pairedTree(paired());
    tree["controls/old_skill/edge/claude.scorecard.json"] = "dir";
    tree["controls/old_skill/edge/codex.scorecard.json"] = "dir";
    const { errors, error } = await loadAggregateRun(
      hooks,
      RESULTS,
      null,
      null,
      false,
      false,
      serve(tree).environment,
    );
    assert.equal(errors.length, 1);
    const lines = error!.message.split("\n");
    assert.equal(lines.length, 2);
    assert.match(lines[0]!, /^old_skill: .*claude\.scorecard\.json: /);
    assert.match(lines[1]!, /^[^:]*codex\.scorecard\.json: /);
    assert.doesNotMatch(lines[1]!, /^old_skill: /);
  });

  test("negative: cards are checked against the manifest's requested model for their provider", async () => {
    const m = paired();
    m.providers![1]!.requestedModel = "other";
    const { run, error } = await loadAggregateRun(
      hooks,
      RESULTS,
      null,
      null,
      false,
      false,
      serve(pairedTree(m)).environment,
    );
    assert.equal(error, null);
    const codex = run.Current.Lanes[1]!;
    assert.deepEqual(codex.Missing, ["happy", "edge"]);
    assert.match(
      codex.Diagnostics![0]!,
      /configuration\/requested_model mismatch: got "with_skill"\/"codex-model", want "with_skill"\/"other"$/,
    );
    assert.equal(run.Comparisons![1]!.Complete, false);
    assert.equal(run.Comparisons![0]!.Complete, true);
  });

  test("negative: a control card recorded for another configuration is excluded", async () => {
    const tree = pairedTree(paired());
    tree["controls/old_skill/happy/claude.scorecard.json"] = cardOf(
      "with_skill",
      "claude",
      "happy",
    );
    const { run, error } = await loadAggregateRun(
      hooks,
      RESULTS,
      null,
      null,
      false,
      false,
      serve(tree).environment,
    );
    assert.equal(error, null);
    const claude = run.Controls.old_skill!.Lanes[0]!;
    assert.deepEqual(claude.Missing, ["happy"]);
    assert.match(
      claude.Diagnostics![0]!,
      /configuration\/requested_model mismatch: got "with_skill"\/"claude-model", want "old_skill"\/"claude-model"$/,
    );
    assert.deepEqual(run.Comparisons![0]!.Missing, ["happy"]);
  });

  test("negative: cards are read for the asset the manifest names", async () => {
    const tree = pairedTree(paired());
    tree["happy/claude.scorecard.json"] = cardOf(
      "with_skill",
      "claude",
      "happy",
      { asset: "skills/other/SKILL.md" },
    );
    const { run } = await loadAggregateRun(
      hooks,
      RESULTS,
      null,
      null,
      false,
      false,
      serve(tree).environment,
    );
    assert.deepEqual(run.Current.Lanes[0]!.Missing, ["happy"]);
    assert.match(
      run.Current.Lanes[0]!.Diagnostics![0]!,
      /skills\/other\/SKILL\.md/,
    );
  });

  test("manifestAssetPath names the asset the manifest selects", () => {
    assert.equal(
      manifestAssetPath({ ...paired(), asset: "gate" }),
      "skills/gate/SKILL.md",
    );
  });
});

describe("manifest bound", () => {
  const loaders = [loadAggregateRun, loadAggregateRunForReport] as const;

  test("negative: a manifest over the evidence bound is a manifest error", async () => {
    const tree: Tree = {
      "configurations.json": Buffer.alloc(MaxEvidenceBytes + 1),
    };
    for (const load of loaders) {
      const probe = serve(tree);
      const { run, errors, error } = await load(
        hooks,
        RESULTS,
        null,
        null,
        false,
        false,
        probe.environment,
      );
      assert.equal(
        error?.message,
        `configuration manifest: read configurations.json: input exceeds ${MaxEvidenceBytes}-byte limit`,
      );
      assert.deepEqual(errors, [error]);
      assert.equal(run.CardLoadingStarted, false);
      assert.equal(run.Manifest, null);
      assert.deepEqual(probe.validations, []);
    }
  });

  test("a manifest at exactly the bound is read and fails to decode, not the bound", async () => {
    const tree: Tree = {
      "configurations.json": Buffer.alloc(MaxEvidenceBytes),
    };
    for (const load of loaders) {
      const { run, error } = await load(
        hooks,
        RESULTS,
        null,
        null,
        false,
        false,
        serve(tree).environment,
      );
      assert.match(error!.message, /^configuration manifest: /);
      assert.doesNotMatch(error!.message, /input exceeds/);
      assert.equal(run.CardLoadingStarted, false);
    }
  });
});

// One load against the host file system, so the default environment is exercised.
describe("host file system", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "agentics-run-loader-")));
  after(() => rmSync(dir, { recursive: true, force: true }));

  test("a results directory without a manifest loads through the host root", async () => {
    const file = join(dir, "happy", "claude.scorecard.json");
    mkdirSync(join(dir, "happy"));
    writeFileSync(file, cardOf("", "claude", "happy"));
    const { run, error } = await loadAggregateRun(
      hooks,
      dir,
      ["happy"],
      ["claude"],
      true,
      true,
    );
    assert.equal(error, null);
    assert.equal(run.CardLoadingStarted, true);
    assert.deepEqual(Object.keys(run.Current.Cards.claude!), ["happy"]);
  });

  test("negative: a results path behind a file is refused before it is opened", async () => {
    const file = join(dir, "plain");
    writeFileSync(file, "x");
    const { run, error } = await loadAggregateRun(
      hooks,
      join(file, "inside"),
      ["happy"],
      ["claude"],
      true,
      true,
    );
    assert.notEqual(error, null);
    assert.doesNotMatch(error!.message, /^configuration manifest: /);
    assert.equal(run.CardLoadingStarted, false);
  });
});

// ---- the retained manifest is read once, by its owner ----

/**
 * Serves `tree` and counts each `open` of a file by its slash path, across
 * every root the environment opens. A file the directory listing does not
 * name is refused before any open, so it is never counted.
 */
function counted(tree: Tree) {
  const opens = new Map<string, number>();
  const wrap = (inner: Root): Root => ({
    open: async (name, flags) => {
      const file = await inner.open(name, flags);
      const key = name.replaceAll("\\", "/");
      opens.set(key, (opens.get(key) ?? 0) + 1);
      return file;
    },
    lstat: (name) => inner.lstat(name),
    stat: (name) => inner.stat(name),
    readDir: (name, options) => inner.readDir(name, options),
    readlink: (name) => inner.readlink(name),
    close: () => inner.close(),
  });
  const environment: RunLoaderEnvironment = {
    checkRoot: () => {},
    openRoot: async () => wrap(memoryRoot(tree)),
    validateManifest: async () => {},
  };
  return { opens, environment };
}

const reportLoad = (
  tree: Tree,
  lists: {
    scenarios: string[] | null;
    providers: string[] | null;
    explicit: boolean;
  },
  manifest?: Parameters<typeof loadAggregateRunForReport>[7],
) => {
  const probe = counted(tree);
  return {
    opens: probe.opens,
    result: loadAggregateRunForReport(
      hooks,
      RESULTS,
      lists.scenarios,
      lists.providers,
      lists.explicit,
      lists.explicit,
      probe.environment,
      manifest,
    ),
  };
};

const unset = { scenarios: null, providers: null, explicit: false };
const named = { scenarios: SCENARIOS, providers: PROVIDERS, explicit: true };

describe("readRetainedManifest", () => {
  test("returns the bytes, absence and the error as three kinds", async () => {
    const bytes = Buffer.from(encodeConfigurationManifest(paired()));
    assert.deepEqual(
      await readRetainedManifest(memoryRoot({ "configurations.json": bytes })),
      { kind: "manifest", bytes },
    );
    assert.deepEqual(await readRetainedManifest(memoryRoot({})), {
      kind: "legacy",
    });
    const tree: Tree = { "configurations.json": "dir" };
    const raised = await readInputBounded(
      memoryRoot(tree),
      "configurations.json",
      MaxEvidenceBytes,
    ).then(
      () => null,
      (error: unknown) => error,
    );
    assert.ok(raised instanceof Error);
    assert.deepEqual(await readRetainedManifest(memoryRoot(tree)), {
      kind: "error",
      error: raised,
    });
  });

  test("an error is the original error object, not a copy", async () => {
    const sentinel = new Error("sentinel");
    const root: Root = {
      ...memoryRoot({}),
      readDir: async () => {
        throw sentinel;
      },
    };
    const read = await readRetainedManifest(root);
    assert.equal(read.kind, "error");
    assert.equal(read.kind === "error" && read.error, sentinel);
  });

  test("reads at the evidence bound and opens only the manifest", async () => {
    const probe = counted({
      "configurations.json": Buffer.alloc(MaxEvidenceBytes),
      "cycle.json": Buffer.from("{}"),
      "happy/claude.scorecard.json": cardOf("", "claude", "happy"),
    });
    const root = await probe.environment.openRoot(RESULTS);
    const atBound = await readRetainedManifest(root);
    assert.equal(atBound.kind, "manifest");
    assert.equal(
      atBound.kind === "manifest" && atBound.bytes.length,
      MaxEvidenceBytes,
    );
    assert.deepEqual([...probe.opens], [["configurations.json", 1]]);

    const over = await readRetainedManifest(
      memoryRoot({ "configurations.json": Buffer.alloc(MaxEvidenceBytes + 1) }),
    );
    assert.equal(over.kind, "error");
    assert.equal(
      over.kind === "error" && (over.error as Error).message,
      `read configurations.json: input exceeds ${MaxEvidenceBytes}-byte limit`,
    );
  });
});

describe("a manifest result handed to the report loader", () => {
  test("replaces the loader's own read", async () => {
    const manifestTree = pairedTree(paired());
    const legacyTree: Tree = {
      "cycle.json": Buffer.from(
        cycleRecordText({
          providers: [{ name: "codex", requestedModel: "codex-model" }],
          scenarios: SCENARIOS,
        }),
      ),
      "happy/codex.scorecard.json": cardOf("", "codex", "happy"),
      "edge/codex.scorecard.json": cardOf("", "codex", "edge"),
    };
    const errorTree: Tree = {
      "configurations.json": "dir",
      "happy/claude.scorecard.json": cardOf("", "claude", "happy"),
    };
    for (const [kind, tree] of [
      ["manifest", manifestTree],
      ["legacy", legacyTree],
      ["error", errorTree],
    ] as const) {
      const read = await readRetainedManifest(memoryRoot(tree));
      assert.equal(read.kind, kind);
      const given = reportLoad(tree, unset, read);
      const own = reportLoad(tree, unset);
      assert.deepEqual(await given.result, await own.result, kind);
      assert.equal(given.opens.get("configurations.json") ?? 0, 0, kind);
      assert.equal(
        own.opens.get("configurations.json") ?? 0,
        kind === "manifest" ? 1 : 0,
        kind,
      );
    }
    const legacyRun = (
      await reportLoad(legacyTree, unset, { kind: "legacy" }).result
    ).run;
    assert.equal(legacyRun.CardLoadingStarted, true);
    assert.deepEqual(legacyRun.Scenarios, SCENARIOS);
    assert.deepEqual(legacyRun.Providers, ["codex"]);
  });

  test("negative: a manifest result that differs from the file wins", async () => {
    const valid = pairedTree(paired());
    const given = reportLoad(valid, unset, {
      kind: "manifest",
      bytes: Buffer.from("{"),
    });
    const { run, error, errors } = await given.result;
    const expected = await reportLoad(
      { ...valid, "configurations.json": Buffer.from("{") },
      unset,
    ).result;
    assert.match(error!.message, /^configuration manifest: /);
    assert.equal(error!.message, expected.error!.message);
    assert.deepEqual(errors, [error]);
    assert.equal(run.CardLoadingStarted, false);
    assert.equal(run.Manifest, null);
    assert.equal(given.opens.get("configurations.json") ?? 0, 0);
  });

  test("negative: a legacy or error result that differs from the file wins", async () => {
    const valid = pairedTree(paired());
    const { "configurations.json": _manifest, ...bare } = valid;
    const own = await reportLoad(bare, named).result;
    assert.equal(own.run.CardLoadingStarted, true);

    const legacy = reportLoad(valid, named, { kind: "legacy" });
    const legacyResult = await legacy.result;
    assert.equal(legacyResult.run.CardLoadingStarted, true);
    assert.equal(legacyResult.run.Manifest, null);
    assert.deepEqual(legacyResult.run.Controls, {});
    assert.deepEqual(legacyResult, own);
    assert.equal(legacy.opens.get("configurations.json") ?? 0, 0);

    const cause = new Error("boom");
    const failed = reportLoad(valid, named, { kind: "error", error: cause });
    const failure = await failed.result;
    assert.equal(failure.errors.length, 1);
    assert.equal(failure.error, failure.errors[0]);
    assert.equal(failure.error!.message, "configuration manifest: boom");
    assert.equal(failure.error!.cause, cause);
    assert.equal(failure.run.CardLoadingStarted, false);
    assert.equal(failed.opens.get("configurations.json") ?? 0, 0);
  });

  test("negative: a same-model manifest pins the subject model as expected grader for separate-provider-v1 cards", async () => {
    const m = paired();
    const tree = pairedTree(m);
    for (const s of m.scenarios!) {
      for (const p of m.providers!) {
        // Current uses a different grader than the same-model manifest implies;
        // control uses the implied same-model grader.
        tree[`${s}/${p.name}.scorecard.json`] = separatelyGradedCard(
          "with_skill",
          p.name,
          s,
          `${p.name}-stronger-grader`,
        );
        tree[`controls/old_skill/${s}/${p.name}.scorecard.json`] =
          separatelyGradedCard("old_skill", p.name, s);
      }
    }
    const probe = serve(tree);
    const { run, error } = await loadAggregateRun(
      hooks,
      RESULTS,
      null,
      null,
      false,
      false,
      probe.environment,
    );
    assert.equal(error, null);
    for (const lane of run.Current.Lanes) {
      assert.equal(lane.N, 0);
      assert.ok(
        lane.Diagnostics?.every((d) =>
          d.includes(
            `grader_model mismatch: got "${lane.Provider}-stronger-grader", want "${lane.Provider}-model"`,
          ),
        ),
        JSON.stringify(lane.Diagnostics),
      );
    }
    for (const comp of run.Comparisons ?? []) {
      assert.equal(comp.Complete, false);
      assert.equal(comp.Pairs, 0);
    }
  });

  test("negative: manifest effort pinning rejects legacy unspecified cards and accepts matching per-provider efforts", async () => {
    const manifestWithEffort = {
      version: 1,
      asset: "x",
      providers: [
        { name: "claude", requested_model: "claude-model", effort: "medium" },
        {
          name: "codex",
          requested_model: "codex-model",
          effort: "medium",
          grader_effort: "high",
        },
      ],
      scenarios: ["happy", "edge"],
      configurations: [
        {
          name: "with_skill",
          root: ".",
          packets: { happy: {}, edge: {} },
        },
        {
          name: "old_skill",
          root: "controls/old_skill",
          packets: { happy: {}, edge: {} },
        },
      ],
    };
    const cardWithEffort = (
      configuration: string,
      provider: string,
      scenario: string,
      subjectEffort?: string,
      graderEffort?: string,
    ): Buffer => {
      const base = JSON.parse(
        separatelyGradedCard(configuration, provider, scenario).toString(
          "utf8",
        ),
      );
      base.grading.subject = {
        provider,
        requested_model: `${provider}-model`,
        ...(subjectEffort !== undefined && { effort: subjectEffort }),
      };
      base.grading.grader = {
        provider,
        requested_model: `${provider}-model`,
        ...(graderEffort !== undefined && { effort: graderEffort }),
      };
      return Buffer.from(JSON.stringify(base));
    };
    const tree: Tree = {
      "configurations.json": Buffer.from(JSON.stringify(manifestWithEffort)),
    };
    for (const [cfg, prefix] of [
      ["with_skill", ""],
      ["old_skill", "controls/old_skill/"],
    ] as const) {
      for (const s of ["happy", "edge"]) {
        tree[`${prefix}${s}/claude.scorecard.json`] = cardWithEffort(
          cfg,
          "claude",
          s,
          "medium",
          "medium",
        );
        // old_skill/happy on codex simulates a legacy unspecified-effort card.
        tree[`${prefix}${s}/codex.scorecard.json`] =
          cfg === "old_skill" && s === "happy"
            ? cardWithEffort(cfg, "codex", s)
            : cardWithEffort(cfg, "codex", s, "medium", "high");
      }
    }
    const { run, error } = await loadAggregateRun(
      hooks,
      RESULTS,
      null,
      null,
      false,
      false,
      serve(tree).environment,
    );
    assert.equal(error, null);
    const claudeComp = run.Comparisons!.find((c) => c.Provider === "claude")!;
    assert.equal(claudeComp.Complete, true);
    assert.equal(claudeComp.Pairs, 2);
    const codexComp = run.Comparisons!.find((c) => c.Provider === "codex")!;
    assert.equal(codexComp.Complete, false);
    assert.equal(codexComp.Pairs, 1);
    assert.deepEqual(codexComp.Missing, ["happy"]);
    const codexControl = run.Controls["old_skill"]!.Lanes.find(
      (l) => l.Provider === "codex",
    )!;
    assert.ok(
      codexControl.Diagnostics?.some((d) =>
        d.includes(
          "effort mismatch: codex subject effort differs (baseline medium, candidate unspecified/default); codex grader effort differs (baseline high, candidate unspecified/default)",
        ),
      ),
      JSON.stringify(codexControl.Diagnostics),
    );
  });
});

test("cross-provider manifest pins the judge even for equal model names", async () => {
  const m = paired();
  for (const p of m.providers!) p.graderProvider = "agy";
  const tree = pairedTree(m);
  for (const s of m.scenarios!)
    for (const p of m.providers!) {
      const subject = { provider: p.name, requested_model: p.requestedModel };
      tree[s + "/" + p.name + ".scorecard.json"] = cardOf(
        "with_skill",
        p.name,
        s,
        {
          grading: {
            method: "separate-provider-v1",
            subject,
            grader: { ...subject, provider: "agy" },
          },
        },
      );
      tree["controls/old_skill/" + s + "/" + p.name + ".scorecard.json"] =
        separatelyGradedCard("old_skill", p.name, s);
    }
  const { run, error } = await loadAggregateRun(
    hooks,
    RESULTS,
    null,
    null,
    false,
    false,
    serve(tree).environment,
  );
  assert.equal(error, null);
  assert.equal(run.Manifest?.providers?.[0]?.graderProvider, "agy");
  for (const lane of run.Current.Lanes)
    assert.equal(lane.N, m.scenarios!.length);
  for (const lane of run.Controls.old_skill!.Lanes) {
    assert.equal(lane.N, 0);
    assert.match(lane.Diagnostics![0]!, /grader_provider mismatch/);
  }
  for (const comp of run.Comparisons!) assert.equal(comp.Pairs, 0);
});

test("cross-provider current-only selection still pins the grader with explicit filters", async () => {
  const tree: Tree = {
    "cycle.json": Buffer.from(
      cycleRecordText({
        providers: [
          {
            name: "codex",
            requestedModel: "codex-model",
            graderProvider: "agy",
          },
        ],
        scenarios: ["happy"],
      }),
    ),
    "happy/codex.scorecard.json": separatelyGradedCard(
      "with_skill",
      "codex",
      "happy",
    ),
  };
  for (const explicit of [true, false]) {
    const { run, error } = await loadAggregateRun(
      hooks,
      RESULTS,
      ["happy"],
      ["codex"],
      explicit,
      explicit,
      serve(tree).environment,
    );
    assert.equal(error, null);
    assert.equal(run.Current.Lanes[0]!.N, 0);
    assert.match(
      run.Current.Lanes[0]!.Diagnostics![0]!,
      /grader_provider mismatch/,
    );
  }
});
