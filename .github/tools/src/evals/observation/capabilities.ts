/** Role-specific observation tool-capability toggles. */
export interface ObservationCapabilities {
  readonly codexToolFree: boolean;
  readonly codexPlanTool: boolean;
  readonly claudeTaskTools: boolean;
}

/** Validated subject and grader capability views plus their prompt settings. */
export interface RoleCapabilities {
  readonly subject: ObservationCapabilities;
  readonly grader: ObservationCapabilities;
  readonly subjectPermissions: string;
  readonly graderToolMode: "" | "codex" | "claude";
}

export interface ObserveCliCapabilityInput {
  readonly claude: string;
  readonly codex: string;
  readonly copilot: string;
  readonly caseVersion: number | bigint;
  readonly hasArtifacts: boolean;
  readonly capabilities: ObservationCapabilities;
}

const READ_ONLY_PERMISSIONS =
  "Read-only execution: do not modify files or call external services.";
const TOOL_FREE_PERMISSIONS =
  "Use the frozen case files supplied inline. No command, file, network, or service tools are available. Describe selected actions and do not claim to have executed them.";

/** Normalizes optional capability booleans onto a complete record. */
export function normalizeCapabilities(
  input: Partial<ObservationCapabilities>,
): ObservationCapabilities {
  return {
    codexToolFree: Boolean(input.codexToolFree),
    codexPlanTool: Boolean(input.codexPlanTool),
    claudeTaskTools: Boolean(input.claudeTaskTools),
  };
}

/**
 * Validates CLI-level provider and capability combinations before any output
 * directory or progress session is opened.
 */
export function validateObserveCliCapabilities(
  input: ObserveCliCapabilityInput,
): void {
  const { claude, codex, copilot, caseVersion, hasArtifacts, capabilities } =
    input;
  if (
    capabilities.codexToolFree &&
    (!codex || claude || copilot || hasArtifacts)
  )
    throw new Error(
      "--codex-tool-free requires Codex alone and no declared artifacts",
    );
  if (capabilities.codexPlanTool && (!codex || claude || copilot))
    throw new Error("--codex-plan-tool requires Codex alone");
  if (
    capabilities.claudeTaskTools &&
    (!claude || codex || copilot || hasArtifacts)
  )
    throw new Error(
      "--claude-task-tools requires Claude alone and no declared artifacts",
    );
  if (BigInt(caseVersion) === 2n && (claude !== "" || copilot !== ""))
    throw new Error("observation version 2 supports Codex only");
}

/**
 * Validates provider-level capabilities and derives isolated subject and grader
 * capability profiles, subject prompt permissions, and grader tool-mode text.
 */
export function resolveObservationRoleCapabilities(
  provider: string,
  hasArtifacts: boolean,
  input: Partial<ObservationCapabilities>,
): RoleCapabilities {
  const subject = normalizeCapabilities(input);
  if (subject.codexToolFree && (provider !== "codex" || hasArtifacts))
    throw new Error(
      "tool-free observation requires Codex and no declared artifacts",
    );
  if (subject.codexPlanTool && provider !== "codex")
    throw new Error("the todo-list tool observation requires Codex");
  if (subject.claudeTaskTools && (provider !== "claude" || hasArtifacts))
    throw new Error(
      "the task-tool observation requires Claude and no declared artifacts",
    );

  // Subject-only interactive tools (update_plan, Task*) are never exposed to the grader;
  // tool-free inline delivery applies to both roles.
  const grader: ObservationCapabilities = {
    codexToolFree: subject.codexToolFree,
    codexPlanTool: false,
    claudeTaskTools: false,
  };

  let subjectPermissions = subject.codexToolFree
    ? TOOL_FREE_PERMISSIONS
    : READ_ONLY_PERMISSIONS;
  if (subject.codexPlanTool)
    subjectPermissions += " Your update_plan todo-list tool is available.";
  if (subject.claudeTaskTools)
    subjectPermissions +=
      " Your TaskCreate, TaskUpdate, TaskList, and TaskGet tools are available.";

  const graderToolMode = subject.codexPlanTool
    ? "codex"
    : subject.claudeTaskTools
      ? "claude"
      : "";

  return {
    subject,
    grader,
    subjectPermissions,
    graderToolMode,
  };
}

/** Converts active role capabilities into provider-request capability flags. */
export function capabilityRequestFlags(
  capabilities: Partial<ObservationCapabilities>,
): {
  codexToolFree?: true;
  codexPlanTool?: true;
  claudeTaskTools?: true;
} {
  return {
    ...(capabilities.codexToolFree ? { codexToolFree: true } : {}),
    ...(capabilities.codexPlanTool ? { codexPlanTool: true } : {}),
    ...(capabilities.claudeTaskTools ? { claudeTaskTools: true } : {}),
  };
}
