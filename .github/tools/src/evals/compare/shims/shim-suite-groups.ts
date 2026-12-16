import assert from "node:assert/strict";
// Closed fixture names only: no caller-provided commands, paths or test patterns.
export const installerCases = Object.freeze([
  "installer prerequisite: actual native lookPath and pinned POSIX access",
  "installer resources, default three lanes and exact vendor-free PATH via actual lookPath",
  "negative: shim PATH hides real CLIs and leaves host env unchanged",
  "negative: private extra-directory seam rejects omitted-lane exposure exactly",
  "mergeShimEnv sets every patch name, preserves inputs/unrelated names and native case policy",
  "record directory override is honored without mutating supplied env",
  "real shim wrapper preserves 1MiB binary stdin/raw argv/env case without warning",
  "real wrapper relays script native exit9 after recording",
  "custom .mjs entry literal path/raw stdio/env/native exit6",
  "custom .ts entry literal path/raw stdio/env/native exit6",
  "POSIX installed wrapper native form and executable permissions",
  "Windows real PE/sidecars use absolute data paths and common compiled binary",
  "negative: wrong lane rejected before creating compiler/wrapper resources",
  "negative: relative entry rejected before creating compiler/wrapper resources",
  "negative: wrong entry extension rejected before creating compiler/wrapper resources",
  "negative: relative record projection/extra directory rejected before resources",
  "quoted literal node executable path is used by the installed wrapper",
  "negative: PATH delimiter in a projected bin directory is refused before resources",
]);
export const responderCases = Object.freeze([
  "responder exact invocation and original byte snapshots",
  "responder frozen envelopes and invocation copy isolation",
  "responder wins over unreadable or malformed script and advances selection",
  "responder raw empty stdout stderr exit and finite delay",
  "responder writes checked new existing and nested plain files",
  "responder lexical file escapes and duplicate targets fail before effects",
  "responder post snapshot links and unsupported targets are refused",
  "responder validates complete finite plain return shape",
  "responder synchronous boom uses exact failure contract",
  "responder awaits async success rejection and validates resolved response",
  "responder escaped local file URL and load export refusals",
  "responder thrown value renderer survives getters proxies and coercion",
  "watch sequential concurrent complete scalar lines correlate records",
  "watch failure follows masked record and prevents all response effects",
  "copilot exact version preserves empty and raw values with watch",
  "version precedes responder and malformed script after watch",
  "version wrong lane extra argv alias and unset remain inactive",
  "MODE is raw data and empty controls remain inactive",
  "negative: responder records and watch conceal generated credentials",
  "negative: responder descendant is ready before delay",
  "responder deliberate descendant leak retains native positive survivor",
  "responder post start output diagnostic and file errors retain cleanup",
]);
export const coreGroups: Readonly<
  Record<
    string,
    {
      readonly files: readonly string[];
      readonly count: number;
      readonly cases: readonly string[];
    }
  >
> = Object.freeze(
  Object.fromEntries(
    Object.entries({
      "core-cli": {
        files: [".github/tools/src/evals/compare/shims/shim-cli.fixture.ts"],
        count: 71,
        cases: [
          "negative: required record configuration differs from valid default card",
          "default claude envelope and absent record identity",
          "default codex envelope and absent record identity",
          "default copilot envelope and absent record identity",
          "exact identity, model and Claude structured splice reach real output",
          "raw argv, cwd listing, binary hashes and 1MiB stdin retained",
          "negative: stdin malformed UTF8 replaces each invalid byte while SHA hashes original",
          "negative: generated credentials masked before record bytes hit disk",
          "first matching regex wins and unmatched prompt defaults",
          "negative: every regex validated including unreachable later rule",
          "negative: script schema null root",
          "negative: script schema unknown root",
          "negative: script schema missing rules",
          "negative: script schema null rules",
          "negative: script schema missing match",
          "negative: script schema nonstring regex",
          "negative: script schema empty responses",
          "negative: script schema missing responses",
          "negative: script schema null response",
          "negative: script schema unknown mode",
          "negative: script schema unknown field",
          "negative: script schema irrelevant field",
          "negative: script schema null descendant",
          "negative: script schema invalid exit -1",
          "negative: script schema invalid exit 256",
          "negative: script schema invalid exit 1.5",
          "negative: script schema invalid exit null",
          "negative: script schema invalid exit 7",
          "negative: script schema invalid sleep -1",
          "negative: script schema invalid sleep 120001",
          "negative: script schema invalid sleep 1.5",
          "negative: script schema invalid sleep null",
          "negative: script schema invalid sleep 2",
          "negative: script schema stdout wrong type",
          "negative: script schema null stderr",
          "negative: script schema null assertions",
          "negative: script schema assertion missing passed",
          "negative: script schema blank assertion",
          "negative: script byte validation syntax",
          "negative: script byte validation trailing value",
          "negative: script byte validation BOM",
          "negative: script byte validation malformed UTF8",
          "negative: absent script file fails instead of default success",
          "duplicate member order last valid",
          "duplicate member order last invalid",
          "duplicate member order escaped valid",
          "duplicate member order escaped invalid",
          "negative: responses advance per identity, interleave and exhaust without fallback",
          "negative: ten concurrent same-identity invocations allocate unique indexes atomically",
          "negative: exclusive sequence collisions preserve existing records",
          "negative: non-EEXIST sequence failure is bounded and not success",
          "negative: delimiter-colliding identity tuples never share response history",
          "negative: identity sidecar truncated",
          "negative: identity sidecar different",
          "exit7 and raw streams preserve records and exact bytes",
          "negative: sleep record precedes wait and native exit",
          "negative: PhaseA explicitly refuses refused-card after masked record",
          "MODE alone is uninterpreted and inactive controls do not activate",
          "negative: unsupported cwd capability refuses whole listing",
          "negative: symlink listing capability refused without following",
          "negative: failed stdout handle stays sanitized and exits 70",
          "negative: failed raw-stderr handle stays sanitized and exits 70",
          "negative: failed diagnostic-stderr handle stays sanitized and exits 70",
          "negative: numeric environment names retain byte order in raw records",
          "negative: native name domain preserves bytes or rejects entire listing",
          "valid POSIX scalar UTF8 names retain byte sort; Windows ASCII is exact",
          "scorecard parser accepts the default shim card and rejects a missing rubric score",
          "negative: existing record without sequence marker is never overwritten",
          "responses index advances across different matched rules of same identity",
          "card assertions retained and invalid explicit configuration is not repaired",
          "negative: special FIFO listing is refused without opening for data",
        ],
      },
      "core-descendants": {
        files: [
          ".github/tools/src/evals/compare/shims/shim-descendants.fixture.ts",
        ],
        count: 8,
        cases: [
          "owned native harness control: positive-leak",
          "owned native harness control: positive-release",
          "owned native harness control: positive-remove",
          "negative: shim answers only after complete descendant readiness and masked record",
          "negative: sleep descendant is natively ready before delay and same instance after shim exit",
          "negative: deliberate shim descendant leak retains positive native survivor before cleanup",
          "negative: shim descendant release terminates observed instance without PID signaling",
          "negative: record-directory removal triggers descendant write-failure exit",
        ],
      },
    }).map(([name, spec]) => [
      name,
      Object.freeze({
        files: Object.freeze(spec.files),
        count: spec.count,
        cases: Object.freeze(spec.cases),
      }),
    ]),
  ),
);
const select = (indices: readonly number[]) =>
  Object.freeze(indices.map((n) => installerCases[n - 1]!));
export const survivorCases = Object.freeze([
  "C4 positive control: retained descendant",
  "negative: C4 leak propagates DIFF after cleanup",
  "negative: C4 scans before release",
  "C4 stopped instance has complete empty observation",
  "negative: C4 stale heartbeat live instance remains DIFF",
  "C4 release stops shim sleep and pending responder",
]);
export const survivorGroups = Object.freeze(
  survivorCases.map(
    (_, i) => `survivor-case-${String(i + 1).padStart(2, "0")}`,
  ),
);
export const groupCases: Readonly<Record<string, readonly string[] | null>> =
  Object.freeze({
    ...Object.fromEntries(
      survivorGroups.map((group, i) => [
        group,
        Object.freeze([survivorCases[i]!]),
      ]),
    ),
    "core-cli": null,
    "core-descendants": null,
    responder: responderCases,
    "installer-path": select([1, 2]),
    "installer-isolation": select([3, 4]),
    "installer-io": select([6, 7, 8, 9, 10, 17]),
    "installer-form-input": select([5, 11, 12, 13, 14, 15, 16, 18]),
    ...Object.fromEntries(
      installerCases.map((name, i) => [
        `installer-case-${String(i + 1).padStart(2, "0")}`,
        Object.freeze([name]),
      ]),
    ),
  });
export const activeGroups = Object.freeze([
  "core-cli",
  "core-descendants",
  "responder",
  ...installerCases.map(
    (_, i) => `installer-case-${String(i + 1).padStart(2, "0")}`,
  ),
  ...survivorGroups,
]);
export function assertClosedInventory() {
  assert.deepEqual(Object.keys(coreGroups), ["core-cli", "core-descendants"]);
  assert.equal(coreGroups["core-cli"]!.count, 71);
  assert.equal(coreGroups["core-descendants"]!.count, 8);
  for (const [name, spec] of Object.entries(coreGroups)) {
    assert.equal(spec.cases.length, spec.count);
    assert.equal(spec.files.length, 1);
    assert.equal(groupCases[name], null);
  }
  assert.deepEqual(coreGroups["core-cli"]!.files, [
    ".github/tools/src/evals/compare/shims/shim-cli.fixture.ts",
  ]);
  assert.deepEqual(coreGroups["core-descendants"]!.files, [
    ".github/tools/src/evals/compare/shims/shim-descendants.fixture.ts",
  ]);
  const installerGroups = activeGroups.filter((g) =>
    g.startsWith("installer-case-"),
  );
  assert.equal(installerGroups.length, 18);
  const selected = installerGroups.flatMap((g) => groupCases[g]!);
  assert.equal(selected.length, 18);
  assert.deepEqual([...selected].sort(), [...installerCases].sort());
  assert.equal(new Set(selected).size, 18);
  assert.ok(installerGroups.every((g) => groupCases[g]!.length === 1));
  assert.equal(responderCases.length, 22);
  assert.equal(survivorCases.length, 6);
  assert.equal(survivorGroups.length, 6);
  assert.ok(survivorGroups.every((group) => groupCases[group]!.length === 1));
  assert.equal(activeGroups.length, 27);
  assert.equal(new Set(activeGroups).size, 27);
  const all = activeGroups.flatMap(
    (g) => coreGroups[g]?.cases ?? groupCases[g]!,
  );
  assert.equal(all.length, 125);
  assert.equal(
    new Set(all).size,
    125,
    "fixed full inventory must be disjoint and complete",
  );
  return Object.freeze({
    coreCli: 71,
    coreDescendants: 8,
    installer: 18,
    responder: 22,
    survivors: 6,
    total: 125,
  });
}
export function fixedPattern(group: string) {
  if (!Object.hasOwn(groupCases, group))
    throw new Error("unknown fixed shim group");
  const cases = groupCases[group] as readonly string[] | null;
  return cases === null
    ? undefined
    : `^(?:${cases.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})$`;
}
