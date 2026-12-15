import assert from "node:assert/strict";
import { test } from "node:test";
import { AssetKind } from "../results/kind.ts";
import { marshalNormalizedScorecard } from "../results/scorecard.ts";
import { testScorecard } from "../results/testing.ts";
import type { Root } from "../storage/root.ts";
import { memoryRoot, type Tree } from "../storage/testing.ts";
import { discoverReportCards, discoveryLimit } from "./discover.ts";
import { emptyAggregateRun } from "./types.ts";

const reader = { kindForAsset: () => AssetKind.Skill };

const card = (provider: string, scenario: string) =>
  marshalNormalizedScorecard(testScorecard({ provider, scenario }));

/** A tree holding one valid card per `scenario/provider` pair. */
function cards(...pairs: [scenario: string, provider: string][]): Tree {
  const tree: Tree = {};
  for (const [scenario, provider] of pairs)
    tree[`${scenario}/${provider}.scorecard.json`] = card(provider, scenario);
  return tree;
}

/** Overrides single operations of an in-memory root. */
function wrap(
  root: Root,
  over: Partial<Pick<Root, "lstat" | "readDir">>,
): Root {
  return { ...root, ...over };
}

/** Reports the named entries as symbolic links, as a real root does. */
function withLinks(root: Root, links: readonly string[]): Root {
  return wrap(root, {
    async lstat(name) {
      const info = await root.lstat(name);
      return links.includes(name)
        ? { ...info, isSymbolicLink: () => true }
        : info;
    },
  });
}

const discover = (
  root: Root,
  scenarios: string[] = [],
  providers: string[] = [],
  explicitScenarios = false,
  explicitProviders = false,
) =>
  discoverReportCards(
    reader,
    root,
    scenarios,
    providers,
    explicitScenarios,
    explicitProviders,
  );

test("discovers the scenarios and providers of the cards, sorted and unique", async () => {
  const root = memoryRoot(
    cards(
      ["happy", "codex"],
      ["edge", "claude"],
      ["edge", "codex"],
      ["happy", "claude"],
    ),
  );
  assert.deepEqual(await discover(root), {
    scenarios: ["edge", "happy"],
    providers: ["claude", "codex"],
    diagnostics: [],
  });
});

test("negative: both lists come back sorted bytewise whatever order the cards were found in", async () => {
  // U+00E9 is two bytes starting at 0xC3, above every ASCII letter.
  const root = memoryRoot(
    cards(["é", "z"], ["z", "é"], ["b", "a"], ["a", "b"]),
  );
  assert.deepEqual(await discover(root), {
    scenarios: ["a", "b", "z", "é"],
    providers: ["a", "b", "z", "é"],
    diagnostics: [],
  });
});

test("negative: an explicit scenario selection filters the directories", async () => {
  const root = memoryRoot(
    cards(["happy", "codex"], ["edge", "claude"], ["other", "copilot"]),
  );
  assert.deepEqual(await discover(root, ["happy", "edge"], [], true, false), {
    scenarios: ["edge", "happy"],
    providers: ["claude", "codex"],
    diagnostics: [],
  });
  assert.deepEqual(await discover(root, ["happy"], [], true, false), {
    scenarios: ["happy"],
    providers: ["codex"],
    diagnostics: [],
  });
});

test("negative: an explicit provider selection filters the cards", async () => {
  const root = memoryRoot(
    cards(["happy", "codex"], ["happy", "claude"], ["edge", "claude"]),
  );
  assert.deepEqual(await discover(root, [], ["codex"], false, true), {
    scenarios: ["happy"],
    providers: ["codex"],
    diagnostics: [],
  });
});

test("negative: names a caller lists without marking them explicit do not filter", async () => {
  const root = memoryRoot(cards(["happy", "codex"], ["edge", "claude"]));
  assert.deepEqual(await discover(root, ["happy"], ["codex"], false, false), {
    scenarios: ["edge", "happy"],
    providers: ["claude", "codex"],
    diagnostics: [],
  });
});

test("negative: a selection that names nothing present discovers nothing", async () => {
  const root = memoryRoot(cards(["happy", "codex"]));
  assert.deepEqual(await discover(root, ["missing"], [], true, false), {
    scenarios: [],
    providers: [],
    diagnostics: [],
  });
});

test("negative: files that are not scorecards, and plain files at the top, are ignored", async () => {
  const root = memoryRoot({
    ...cards(["happy", "codex"]),
    "happy/codex.stdout": Buffer.from("out"),
    "happy/codex.scorecard.json.bak": Buffer.from("{"),
    "happy/scorecard.json": Buffer.from("{"),
    "notes.txt": Buffer.from("x"),
    "stray.scorecard.json": card("codex", "stray"),
  });
  assert.deepEqual(await discover(root), {
    scenarios: ["happy"],
    providers: ["codex"],
    diagnostics: [],
  });
});

test("negative: a symbolic link in place of a scenario directory is refused, not followed", async () => {
  const root = withLinks(
    memoryRoot({
      ...cards(["happy", "codex"]),
      "b-link": Buffer.alloc(0),
      "a-link": Buffer.alloc(0),
    }),
    ["a-link", "b-link"],
  );
  assert.deepEqual(await discover(root), {
    scenarios: ["happy"],
    providers: ["codex"],
    diagnostics: [
      'unsafe discovery directory "a-link"',
      'unsafe discovery directory "b-link"',
    ],
  });
});

test("negative: a link outside the explicit scenario selection adds no diagnostic", async () => {
  const root = withLinks(
    memoryRoot({ ...cards(["happy", "codex"]), "x-link": Buffer.alloc(0) }),
    ["x-link"],
  );
  assert.deepEqual(await discover(root, ["happy"], [], true, false), {
    scenarios: ["happy"],
    providers: ["codex"],
    diagnostics: [],
  });
});

test("negative: a scenario directory with an unsafe name is refused with the selection error", async () => {
  const root = memoryRoot({
    ...cards(["happy", "codex"]),
    "bad:name/codex.scorecard.json": card("codex", "bad:name"),
    "con/codex.scorecard.json": card("codex", "con"),
  });
  assert.deepEqual(await discover(root), {
    scenarios: ["happy"],
    providers: ["codex"],
    diagnostics: [
      'unsafe or duplicate aggregate selection "bad:name"',
      'unsafe or duplicate aggregate selection "con"',
    ],
  });
});

test("negative: a provider with an unsafe name is refused with the selection error", async () => {
  const root = memoryRoot({
    ...cards(["happy", "codex"]),
    "happy/bad?.scorecard.json": card("codex", "happy"),
    "happy/.scorecard.json": card("codex", "happy"),
  });
  assert.deepEqual(await discover(root), {
    scenarios: ["happy"],
    providers: ["codex"],
    diagnostics: [
      'unsafe or duplicate aggregate selection ""',
      'unsafe or duplicate aggregate selection "bad?"',
    ],
  });
});

// oracle: TestDiscoverReportCardsKeepsSafeIdentityForInvalidCandidate
test("negative: a card that fails to parse adds its path and cause but still contributes its names", async () => {
  const root = memoryRoot({
    "happy/codex.scorecard.json": Buffer.from("{"),
    "edge/claude.scorecard.json": card("claude", "edge"),
  });
  const found = await discover(root);
  assert.deepEqual(found.scenarios, ["edge", "happy"]);
  assert.deepEqual(found.providers, ["claude", "codex"]);
  assert.equal(found.diagnostics.length, 1);
  assert.match(
    found.diagnostics[0]!,
    /^happy\/codex\.scorecard\.json: invalid JSON/,
  );
});

test("negative: a card whose identity is for another cell is reported against its own path", async () => {
  const root = memoryRoot({
    "happy/codex.scorecard.json": card("claude", "happy"),
  });
  const found = await discover(root);
  assert.deepEqual(found.scenarios, ["happy"]);
  assert.deepEqual(found.providers, ["codex"]);
  assert.equal(found.diagnostics.length, 1);
  assert.match(found.diagnostics[0]!, /^happy\/codex\.scorecard\.json: ./);
});

test("negative: the kind of the card asset comes from the reader", async () => {
  const seen: string[] = [];
  const root = memoryRoot(cards(["happy", "codex"]));
  await discoverReportCards(
    {
      kindForAsset: (asset) => {
        seen.push(asset);
        return AssetKind.Skill;
      },
    },
    root,
    [],
    [],
    false,
    false,
  );
  assert.deepEqual(seen, ["skills/x/SKILL.md"]);
});

test("negative: a failure to list the root is the only diagnostic and finds nothing", async () => {
  const root = wrap(memoryRoot(cards(["happy", "codex"])), {
    async readDir() {
      throw new Error("readdir .: boom");
    },
  });
  assert.deepEqual(await discover(root), {
    scenarios: [],
    providers: [],
    diagnostics: ["readdir .: boom"],
  });
});

test("negative: a failure to list one scenario directory is prefixed with its name and the others continue", async () => {
  const base = memoryRoot(cards(["a", "codex"], ["b", "claude"]));
  const root = wrap(base, {
    async readDir(name) {
      if (name === "a") throw new Error("openat a: boom");
      return base.readDir(name);
    },
  });
  assert.deepEqual(await discover(root), {
    scenarios: ["b"],
    providers: ["claude"],
    diagnostics: ["a: openat a: boom"],
  });
});

test("an empty root discovers nothing", async () => {
  assert.deepEqual(await discover(memoryRoot({})), {
    scenarios: [],
    providers: [],
    diagnostics: [],
  });
});

function files(count: number, prefix: string): Tree {
  const tree: Tree = {};
  for (let i = 0; i < count; i++)
    tree[`${prefix}${String(i).padStart(5, "0")}`] = Buffer.alloc(0);
  return tree;
}

test("negative: a root listing more than the entry limit fails with the limit message and returns no names", async () => {
  const root = memoryRoot({
    ...cards(["happy", "codex"]),
    ...files(discoveryLimit, "f"),
  });
  assert.deepEqual(await discover(root), {
    scenarios: [],
    providers: [],
    diagnostics: [`discovery exceeds ${discoveryLimit} entries`],
  });
});

test("negative: a listing of exactly the remaining budget is accepted", async () => {
  // The root lists one directory, leaving discoveryLimit - 1 entries for it.
  const root = memoryRoot({
    ...cards(["happy", "codex"]),
    ...files(discoveryLimit - 2, "happy/f"),
  });
  assert.deepEqual(await discover(root), {
    scenarios: ["happy"],
    providers: ["codex"],
    diagnostics: [],
  });
});

test("negative: a scenario directory that crosses the remaining budget is refused with its name", async () => {
  const root = memoryRoot({
    ...cards(["happy", "codex"]),
    ...files(discoveryLimit - 1, "happy/f"),
  });
  assert.deepEqual(await discover(root), {
    scenarios: [],
    providers: [],
    diagnostics: [`happy: discovery exceeds ${discoveryLimit} entries`],
  });
});

test("negative: the budget is shared by every directory listing of one discovery", async () => {
  // Root: 3 entries. Each directory holds about half of the rest, so each fits
  // alone but the second crosses the shared budget.
  const half = Math.floor((discoveryLimit - 3) / 2);
  const root = memoryRoot({
    ...cards(["a", "codex"], ["b", "claude"], ["c", "copilot"]),
    ...files(half - 1, "a/f"),
    ...files(half, "b/f"),
    ...files(half, "c/f"),
  });
  const found = await discover(root);
  assert.deepEqual(found.scenarios, ["a", "b"]);
  assert.deepEqual(found.diagnostics, [
    `c: discovery exceeds ${discoveryLimit} entries`,
  ]);
});

test("the empty run starts without selections and is a fresh object each time", () => {
  const first = emptyAggregateRun();
  assert.equal(first.Scenarios, null);
  assert.equal(first.Providers, null);
  assert.equal(first.Manifest, null);
  assert.equal(first.CardLoadingStarted, false);
  first.Current.Lanes.push({} as never);
  first.Controls.x = first.Current;
  assert.deepEqual(emptyAggregateRun().Current, {
    Lanes: [],
    Cards: {},
    ExcludedCards: {},
  });
  assert.deepEqual(emptyAggregateRun().Controls, {});
});

/**
 * A root whose directories hold a fixed number of virtual entries, generated
 * lazily and counted as they are handed out, so a test can tell how much of a
 * huge directory a discovery read.
 */
function lazyRoot(sizes: Record<string, number>) {
  const limits: (number | undefined)[] = [];
  let delivered = 0;
  const root = memoryRoot({});
  const lazy: Root = {
    ...root,
    async readDir(name, options) {
      limits.push(options?.limit);
      const size = sizes[name] ?? 0;
      const count = Math.min(size, options?.limit ?? size);
      delivered += count;
      return Array.from({ length: count }, (_, i) => ({
        name: name === "." ? `s${i}` : `f${i}`,
        isDirectory: name === ".",
      }));
    },
  };
  return { root: lazy, limits, delivered: () => delivered };
}

test("negative: a root too large to list is refused after reading one entry past the budget", async () => {
  const { root, limits, delivered } = lazyRoot({ ".": 1_000_000 });
  assert.deepEqual(await discover(root), {
    scenarios: [],
    providers: [],
    diagnostics: [`discovery exceeds ${discoveryLimit} entries`],
  });
  assert.deepEqual(limits, [discoveryLimit + 1]);
  assert.equal(delivered(), discoveryLimit + 1);
});

test("negative: each listing asks for one entry past the budget that earlier listings left", async () => {
  // The root holds two scenario directories: 2 entries, then 3, then a
  // directory far beyond what is left.
  const { root, limits, delivered } = lazyRoot({
    ".": 2,
    s0: 3,
    s1: 1_000_000,
  });
  const found = await discover(root);
  assert.deepEqual(found.diagnostics, [
    `s1: discovery exceeds ${discoveryLimit} entries`,
  ]);
  const afterRoot = discoveryLimit - 2;
  const afterFirst = afterRoot - 3;
  assert.deepEqual(limits, [discoveryLimit + 1, afterRoot + 1, afterFirst + 1]);
  assert.equal(delivered(), 2 + 3 + afterFirst + 1);
});
