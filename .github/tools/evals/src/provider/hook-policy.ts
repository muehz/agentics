import {
  requireHookReview,
  workspaceHookDefinition,
  type HookProfile,
  type HookReview,
} from "../workspace/hook-profile.ts";
import type { ProviderRequest } from "./types.ts";

export const unqualifiedHooks =
  "workspace hooks require a qualified Codex build";
// Invalid as a filesystem path on every host. Only injected operations can
// resolve this identity, and must map it exclusively to the local double.
export const offlineHookExecutable = "\0evals-offline-codex-v1";

export interface HookCheck {
  /** Only launch has the final reader paths and argv. Earlier checks cannot authorize execution. */
  readonly phase: "probe" | "turn" | "launch";
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly executable: string;
  readonly args: readonly string[];
}

export interface HookDiscovery extends HookCheck {
  readonly contained: boolean;
  readonly registrations: readonly {
    readonly definition: string;
    readonly review: HookReview;
    readonly trusted: boolean;
    readonly synchronous: boolean;
  }[];
}

type Discover = (check: HookCheck) => HookDiscovery;
export type HookAdapter = Readonly<{ discover: Discover }>;
export type HookCapability = Readonly<{ home: string }>;

const offlineAdapters = new WeakSet<HookAdapter>();

export function createOfflineHookAdapter(discover: Discover): HookAdapter {
  const adapter = Object.freeze({ discover });
  offlineAdapters.add(adapter);
  return adapter;
}

interface Binding {
  adapter: HookAdapter;
  profile: HookProfile;
  check: HookCheck;
}
const bindings = new WeakMap<HookCapability, Binding>();

function sameArgs(expected: readonly string[], actual: readonly string[]) {
  return (
    expected.length === actual.length &&
    expected.every((arg, index) => arg === actual[index])
  );
}

function matchesDiscovery(
  profile: HookProfile,
  check: HookCheck,
  found: HookDiscovery,
) {
  const [registration] = found.registrations;
  if (!registration || found.registrations.length !== 1) return false;
  requireHookReview(profile, registration.review);
  return (
    registration.trusted === true &&
    registration.synchronous === true &&
    registration.definition === profile.definition &&
    found.contained === true &&
    found.phase === check.phase &&
    found.home === check.home &&
    found.platform === check.platform &&
    found.executable === check.executable &&
    sameArgs(check.args, found.args)
  );
}

function verifyDiscovery({ adapter, profile, check }: Binding) {
  try {
    if (matchesDiscovery(profile, check, adapter.discover(check))) return;
  } catch {
    // Neither review identifiers nor discovery diagnostics are public.
  }
  throw new Error("workspace hook discovery failed");
}

function issue(
  phase: "probe" | "turn",
  adapter: HookAdapter | undefined,
  profile: HookProfile,
  home: string,
  executable: string | undefined,
) {
  if (
    !adapter ||
    !offlineAdapters.has(adapter) ||
    executable !== offlineHookExecutable ||
    (profile.platform !== "win32" && profile.platform !== "darwin") ||
    profile.definition !== workspaceHookDefinition()
  )
    throw new Error(unqualifiedHooks);
  const check = Object.freeze({
    phase,
    home,
    platform: profile.platform,
    executable,
    args: Object.freeze([]),
  });
  const binding = { adapter, profile, check };
  verifyDiscovery(binding);
  const capability = Object.freeze({ home });
  bindings.set(capability, binding);
  return capability;
}

export function probeWorkspaceHooks(
  adapter: HookAdapter | undefined,
  profile: HookProfile,
  home: string,
  executable: string | undefined,
): HookCapability {
  return issue("probe", adapter, profile, home, executable);
}

export function bindWorkspaceHooks(
  adapter: HookAdapter | undefined,
  profile: HookProfile,
  home: string,
  executable: string | undefined,
): HookCapability {
  return issue("turn", adapter, profile, home, executable);
}

export function hookSupportError(
  hooks: true | HookCapability,
  lane: string,
  platform: NodeJS.Platform,
  executable?: string,
): string | null {
  const binding = hooks !== true && bindings.get(hooks);
  if (
    !binding ||
    lane !== "codex" ||
    platform !== binding.check.platform ||
    executable !== binding.check.executable
  )
    return unqualifiedHooks;
  return null;
}

export function checkHookLaunch(
  request: ProviderRequest,
  args: readonly string[],
) {
  const hooks = request.workspaceHooks;
  const binding = hooks && hooks !== true && bindings.get(hooks);
  if (
    !binding ||
    binding.check.phase !== "turn" ||
    request.workspaceExecution !== true ||
    !request.workingDirectory ||
    request.reader?.role === "grader" ||
    request.schema !== undefined ||
    request.jsonSchema !== undefined
  )
    throw new Error("workspace hooks require a disposable subject turn");
  const check = Object.freeze({
    ...binding.check,
    phase: "launch" as const,
    args: Object.freeze([...args]),
  });
  verifyDiscovery({ ...binding, check });
  binding.check = check;
}

/** Bind the final managed environment to the flags that passed discovery. */
export function requireHookLaunch(
  hooks: true | HookCapability,
  args: readonly string[],
): string {
  const binding = hooks !== true && bindings.get(hooks);
  if (
    !binding ||
    binding.check.phase !== "launch" ||
    !sameArgs(binding.check.args, args)
  )
    throw new Error("invalid workspace hook launch");
  return binding.check.home;
}
