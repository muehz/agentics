/**
 * What the baseline comparisons share: the model every scenario passes, the
 * services that give each side a private temporary directory, the masks for
 * the random names inside it, and the setup of the preflight variants.
 */
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  mkdtempSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RegexMask } from "../normalize.ts";
import {
  shimServices,
  stageDirectoryMask,
  type ShimServicesOptions,
} from "../provider/shim-services.ts";
import type { ScenarioContext, ScenarioService } from "../scenario.ts";
import { canonicalTmpdir } from "../testing/tmp.ts";

export { chainCriterion } from "./chain-fixture.ts";

/** The model every scenario passes, written into the stored baseline's lanes and cards. */
export const baselineModel = "copilot-model-c";

/** The stored baseline's directory, relative to the sandbox root. */
export const storedDir = "base";

/** The absolute path of the responder the scenarios install. */
export const baselineResponder = fileURLToPath(
  new URL("./responder.ts", import.meta.url),
);

/** The prefix of the private temporary directory a side runs in. */
export const sideTmpPrefix = "agentics-baseline-tmp-";

/**
 * The run root and the stage directories have random names inside the private
 * temporary directory. The temporary prefix itself is the same on both sides,
 * and the path appears raw in streams and JSON-escaped in shim records, so
 * each random leaf is masked on its own.
 */
export const baselineMasks: readonly RegexMask[] = [
  stageDirectoryMask,
  {
    pattern: /agentics-baseline-tmp-[A-Za-z0-9]+/g,
    replacement: "agentics-baseline-tmp-<TMP>",
  },
  {
    pattern: /agentics-eval-baseline-[A-Za-z0-9]+/g,
    replacement: "agentics-eval-baseline-<ID>",
  },
];

// The child's environment is rebuilt with the host's own key spelling, so on
// Windows an overlay key must be spelled the way the process environment
// already spells it.
function envKey(name: string): string {
  if (process.platform !== "win32") return name;
  return (
    Object.keys(process.env).find((key) => key.toUpperCase() === name) ?? name
  );
}

/**
 * The `services` of a baseline scenario: `shimServices` with the temporary
 * directory of both engines pointed at a directory of this side alone. The
 * run root and the stage directories are made there, so a side removes only
 * its own and never lists or deletes anything in the shared temporary
 * directory.
 */
export function baselineServices(
  options: ShimServicesOptions,
  make: (
    options: ShimServicesOptions,
  ) => (ctx: ScenarioContext) => Promise<ScenarioService> = shimServices,
): (ctx: ScenarioContext) => Promise<ScenarioService> {
  return async (ctx) => {
    const tmp = mkdtempSync(join(canonicalTmpdir(), sideTmpPrefix));
    const remove = () =>
      rmSync(tmp, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    let inner: ScenarioService;
    try {
      // Node reads TEMP first and the native query reads TMP first.
      inner = await make({
        ...options,
        env: {
          ...options.env,
          [envKey("TMPDIR")]: tmp,
          [envKey("TEMP")]: tmp,
          [envKey("TMP")]: tmp,
        },
      })(ctx);
    } catch (cause) {
      remove();
      throw cause;
    }
    return {
      ...inner,
      async finish() {
        try {
          return await inner.finish();
        } finally {
          remove();
        }
      },
    };
  };
}

/** Adds a directory of a retired skill name to the stored baseline. */
export function addRetiredSkill(root: string): void {
  mkdirSync(join(root, storedDir, "ideation"), { recursive: true });
}

/** Gives the intent verdict a second lane line, which makes the baseline ineligible. */
export function addSecondLane(root: string): void {
  appendFileSync(
    join(root, storedDir, "intent.verdict.txt"),
    `copilot/${baselineModel}: passing\n`,
  );
}

/** Replaces the requested model of the intent happy card with null. */
export function nullRequestedModel(root: string): void {
  const file = join(
    root,
    storedDir,
    "intent",
    "happy",
    "copilot.scorecard.json",
  );
  const before = readFileSync(file, "utf8");
  const after = before.replace(
    `"requested_model":${JSON.stringify(baselineModel)}`,
    `"requested_model":null`,
  );
  if (after === before)
    throw new Error("the stored card has no requested model");
  writeFileSync(file, after);
}
