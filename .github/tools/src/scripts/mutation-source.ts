export const SOURCE_ROOTS = [".github/tools/src"] as const;
const EXCLUDED_SUBTREES = [".github/tools/src/evals"] as const;
export const MUTATION_CONFIG_FILE =
  ".github/tools/src/scripts/mutation-config.ts";
export const MUTATION_CONFIG_FILES: readonly string[] = [
  MUTATION_CONFIG_FILE,
  ".github/tools/src/scripts/mutation-config-values.ts",
  ".github/tools/src/scripts/mutation-source.ts",
];

export function isExcludedSubtree(file: string): boolean {
  return EXCLUDED_SUBTREES.some(
    (dir) => file === dir || file.startsWith(`${dir}/`),
  );
}

/** One eval engine mutation target: the files it mutates and the test files that run against them. */
export interface EngineTarget {
  readonly id: string;
  readonly sources: readonly string[];
  readonly tests: readonly string[];
}

const ENGINE = EXCLUDED_SUBTREES[0];
const engineFiles = (dir: string, names: readonly string[]) =>
  names.map((name) => `${ENGINE}/${dir}/${name}`);

// The engine stays outside every area above, so each target names its files instead of taking a folder. The tests are
// the deterministic suites that import the mutated files; none launches a provider.
export const ENGINE_TARGETS: readonly EngineTarget[] = [
  {
    id: "evals-bank",
    sources: engineFiles("bank", ["structure.ts"]),
    tests: engineFiles("bank", ["structure.test.ts"]),
  },
  {
    id: "evals-digest",
    sources: engineFiles("digest", ["digest.ts"]),
    tests: engineFiles("digest", ["digest.test.ts", "reference-link.test.ts"]),
  },
  {
    id: "evals-record",
    sources: engineFiles("record", [
      "evalrecord.ts",
      "rewrite.ts",
      "yaml-bytes.ts",
      "yaml-scalar.ts",
    ]),
    tests: engineFiles("record", [
      "diagnostics.test.ts",
      "evalrecord.test.ts",
      "rewrite.test.ts",
      "yaml-scalar.test.ts",
    ]),
  },
  {
    id: "evals-results",
    sources: engineFiles("results", [
      "bar.ts",
      "classification.ts",
      "decide.ts",
      "rfc3339.ts",
      "usage.ts",
    ]),
    // bar.ts has no test file of its own; the aggregate suites exercise its floors.
    tests: engineFiles("results", [
      "aggregate.test.ts",
      "chunk-aggregate.test.ts",
      "classification.test.ts",
      "decide.test.ts",
      "rfc3339.test.ts",
      "usage.test.ts",
    ]),
  },
];

// A test file an engine target lists. The config runs one only when a run names it explicitly.
export function isEngineTestFile(file: string): boolean {
  return ENGINE_TARGETS.some(({ tests }) => tests.includes(file));
}

export function isMutationConfigFile(file: string): boolean {
  return MUTATION_CONFIG_FILES.includes(file);
}

const TEST_SUFFIX = ".test.ts";
const TESTING_DIR = "testing";
export const EXCLUDE_PATTERNS = [
  `**/*${TEST_SUFFIX}`,
  `**/${TESTING_DIR}/**`,
] as const;

export function strykerSourceGlobs(dir: string): string[] {
  return [
    `${dir}/**/*.ts`,
    ...EXCLUDE_PATTERNS.map((pattern) => `!${dir}/${pattern}`),
    ...EXCLUDED_SUBTREES.filter(
      (sub) => sub === dir || sub.startsWith(`${dir}/`),
    ).map((sub) => `!${sub}/**`),
  ];
}

// Coverage's glob matcher uses "." for "**", which does not span line breaks in a path.
const coverageExclusions = EXCLUDE_PATTERNS.map(
  (pattern) =>
    new RegExp(
      `^${pattern
        .split("**")
        .map((part) =>
          part
            .split("*")
            .map((text) => text.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
            .join("[^/]*"),
        )
        .join(".*")}$`,
    ),
);

export function isProductionSource(
  file: string,
  policy: "coverage" | "stryker",
): boolean {
  if (!SOURCE_ROOTS.some((root) => file.startsWith(`${root}/`))) return false;
  if (isExcludedSubtree(file)) return false;
  if (policy === "coverage")
    return !coverageExclusions.some((pattern) => pattern.test(file));
  return (
    file.endsWith(".ts") &&
    !file.endsWith(TEST_SUFFIX) &&
    !file.split("/").includes(TESTING_DIR) &&
    !isMutationConfigFile(file)
  );
}

export const GO_MODULE = "hooks/go/";

export function isGremlinsSource(file: string): boolean {
  return (
    file.startsWith(GO_MODULE) &&
    file.endsWith(".go") &&
    !file.endsWith("_test.go") &&
    !file.split("/").includes("testdata")
  );
}
