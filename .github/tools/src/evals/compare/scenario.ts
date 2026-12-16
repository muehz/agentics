import type { Sandbox } from "./fixture.ts";
import type { RegexMask } from "./normalize.ts";
import type { Observation } from "./diff.ts";
import type { C4Observation } from "./shims/survivors.ts";

/** Every scenario describes one invocation on each independently prepared side. */
export interface ScenarioContext {
  sandbox: Sandbox;
  repoRoot: string;
}

export interface ScenarioService {
  env?: NodeJS.ProcessEnv;
  observeSurvivors?: (
    deadlineMs: number,
  ) => C4Observation | Promise<C4Observation>;
  observationDeadlineMs?: number;
  ownershipDeadlineMs?: number;
  finish():
    | {
        records: Record<string, string | Uint8Array>;
        exactRecords?: Record<string, string | Uint8Array>;
      }
    | Promise<{
        records: Record<string, string | Uint8Array>;
        exactRecords?: Record<string, string | Uint8Array>;
      }>;
}

export interface Scenario {
  /** Names use verb:case, without slash or glob characters. */
  name: string;
  setup(ctx: ScenarioContext): void | Promise<void>;
  args(ctx: ScenarioContext): string[] | Promise<string[]>;
  cwd?: string | ((ctx: ScenarioContext) => string);
  env?: NodeJS.ProcessEnv | ((ctx: ScenarioContext) => NodeJS.ProcessEnv);
  slow?: boolean;
  masks?: readonly RegexMask[];
  /** Paths omitted from side snapshots, such as a nested transport clone's Git metadata. */
  snapshotExclude?: readonly string[];
  /** Replace default masking before disposal when scenario data must remain exact. */
  normalize?: (observation: Observation, ctx: ScenarioContext) => void;
  timeoutMs?: number;
  services?: (
    ctx: ScenarioContext,
  ) => ScenarioService | Promise<ScenarioService>;
}
