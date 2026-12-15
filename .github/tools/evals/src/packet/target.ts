import { posix } from "node:path";
import { EVALS_SKILLS_DIR } from "../repo/eval-paths.ts";
import { quoteDiagnostic } from "../encoding/text.ts";

export const RUBRIC_FILE =
  "skills/forge/references/evals/skill-eval-criteria.md";
export const SKILL_RUNNER_FILE =
  "skills/forge/references/evals/skill-eval-runner-prompt.md";
export const MAX_GUIDANCE_LINKS = 40;
export const DEFAULT_SCENARIOS = [
  "happy",
  "edge",
  "routing_boundary",
  "adversarial",
];

/** The evaluated asset and the harness files that grade it. */
export interface PacketTarget {
  kind: string;
  name: string;
  asset: string;
  bank: string;
  rubric: string;
  runner: string;
  owns(rel: string): boolean;
}

/** Resolve skill asset and harness paths without validating the name. */
export function skillTarget(name: string): PacketTarget {
  return {
    kind: "skill",
    name,
    asset: posix.join("skills", name, "SKILL.md"),
    bank: posix.join(EVALS_SKILLS_DIR, name + ".md"),
    rubric: RUBRIC_FILE,
    runner: SKILL_RUNNER_FILE,
    owns(rel) {
      return rel.startsWith(posix.dirname(this.asset) + "/");
    },
  };
}

/** Recover a skill target from the exact asset spelling a case or scorecard names. */
export function targetForAsset(asset: string): PacketTarget {
  if (asset.startsWith("skills/") && asset.endsWith("/SKILL.md")) {
    const name = asset.slice("skills/".length, -"/SKILL.md".length);
    try {
      validateName(name);
      return skillTarget(name);
    } catch {
      // Invalid names use the asset-level error, as other unsupported assets do.
    }
  }
  throw new Error(`unsupported target asset ${quoteDiagnostic(asset)}`);
}

/** Reject names that could escape a single asset directory. */
export function validateName(name: string): void {
  // JavaScript's $ also matches before a final newline; require the whole match.
  const match = /^[A-Za-z0-9][A-Za-z0-9_-]*/.exec(name);
  if (match?.[0] !== name) {
    throw new Error(
      `unsafe skill identifier ${quoteDiagnostic(name)}: use one directory name with letters, digits, '-' or '_'`,
    );
  }
}

export function validConfiguration(name: string): boolean {
  return (
    name === "with_skill" || name === "old_skill" || name === "without_skill"
  );
}
