import fs from "node:fs";
import { join, isAbsolute, parse } from "node:path";
import { readShimRecords } from "./records.ts";

export type SurvivorLane = "claude" | "codex" | "copilot" | "agy";
export type SurvivorRole = "shim" | "descendant";
export interface SurvivorIdentity {
  readonly pid: number;
  readonly creationTime: string;
}
export interface SurvivorInstance extends SurvivorIdentity {
  readonly lane: SurvivorLane;
  readonly role: SurvivorRole;
  readonly parentPid?: number;
}
export interface SurvivorCensus {
  readonly scope: string;
  readonly complete: boolean;
  readonly members: readonly (SurvivorIdentity & {
    readonly state: "live" | "terminated" | "zombie";
  })[];
  readonly errors: readonly string[];
}
export interface SurvivorObservationOptions {
  readonly scope: string;
  readonly baseline: readonly SurvivorIdentity[];
  readonly instances: readonly SurvivorInstance[];
  readonly deadlineMs: number;
  readonly graceMs?: number;
  readonly observe: () => Promise<SurvivorCensus>;
}
export interface C4Observation {
  readonly survivors: readonly {
    readonly lane: SurvivorLane;
    readonly role: SurvivorRole;
    readonly pid: number;
  }[];
  readonly problems: readonly string[];
  readonly observationErrors: readonly string[];
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function pid(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
function identity(value: unknown): value is SurvivorIdentity {
  return (
    object(value) &&
    pid(value.pid) &&
    typeof value.creationTime === "string" &&
    /^\d+$/.test(value.creationTime)
  );
}
function same(a: SurvivorIdentity, b: SurvivorIdentity): boolean {
  return a.pid === b.pid && a.creationTime === b.creationTime;
}
function lane(value: unknown): value is SurvivorLane {
  return (
    value === "claude" ||
    value === "codex" ||
    value === "copilot" ||
    value === "agy"
  );
}
function role(value: unknown): value is SurvivorRole {
  return value === "shim" || value === "descendant";
}
function instance(value: unknown): value is SurvivorInstance {
  if (!object(value)) return false;
  const { lane: candidateLane, role: candidateRole, parentPid } = value;
  return (
    identity(value) &&
    lane(candidateLane) &&
    role(candidateRole) &&
    (parentPid === undefined || pid(parentPid))
  );
}
function positiveText(value: C4Observation["survivors"][number]): string {
  return `survivor ${value.role} of ${value.lane}: pid ${value.pid}`;
}
const scanCauses = Symbol("survivor observation causes");
type InternalObservation = C4Observation & {
  [scanCauses]?: readonly unknown[];
};

function report(
  survivors: C4Observation["survivors"],
  errors: readonly string[],
  causes: readonly unknown[] = [],
): C4Observation {
  const sorted = [...survivors].sort((a, b) =>
    a.lane < b.lane
      ? -1
      : a.lane > b.lane
        ? 1
        : a.role < b.role
          ? -1
          : a.role > b.role
            ? 1
            : a.pid - b.pid,
  );
  const observation = {
    survivors: Object.freeze(
      sorted.map((value) => Object.freeze({ ...value })),
    ),
    problems: Object.freeze(sorted.map(positiveText)),
    observationErrors: Object.freeze([...errors]),
  };
  Object.defineProperty(observation, scanCauses, {
    value: Object.freeze([...causes]),
  });
  return Object.freeze(observation);
}

/** Observe only the caller's owned census; no record can authorize signaling. */
export async function findSurvivors(
  recordDir: string,
  options: SurvivorObservationOptions,
): Promise<C4Observation> {
  const errors: string[] = [];
  const causes: unknown[] = [];
  const survivors: C4Observation["survivors"][number][] = [];
  let missingBindings = false;
  if (!object(options))
    return report([], ["invalid survivor observation options"]);
  const { scope, deadlineMs, observe } = options;
  const grace = options.graceMs ?? 2000;
  if (
    typeof scope !== "string" ||
    !scope ||
    !Number.isFinite(deadlineMs) ||
    !Number.isSafeInteger(grace) ||
    grace < 0 ||
    typeof observe !== "function"
  )
    return report([], ["invalid survivor observation options"]);
  if (!Array.isArray(options.baseline) || !Array.isArray(options.instances))
    return report([], ["invalid survivor identity bindings"]);
  const baseline: SurvivorIdentity[] = [],
    instances: SurvivorInstance[] = [];
  for (const value of options.baseline) {
    if (!identity(value) || baseline.some((other) => same(value, other)))
      errors.push("invalid or duplicate baseline identity");
    else baseline.push({ pid: value.pid, creationTime: value.creationTime });
  }
  for (const value of options.instances) {
    if (
      !instance(value) ||
      instances.some((other) => same(value, other)) ||
      baseline.some((other) => same(value, other))
    )
      errors.push("invalid or conflicting instance identity");
    else instances.push({ ...value });
  }
  const sample = async (): Promise<SurvivorCensus["members"] | undefined> => {
    if (performance.now() >= deadlineMs) {
      errors.push("census observation deadline expired");
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const expired = new Promise<undefined>((resolve) => {
        timer = setTimeout(
          () => resolve(undefined),
          Math.max(0, deadlineMs - performance.now()),
        );
      });
      const pending = Promise.resolve()
        .then(() => {
          if (performance.now() >= deadlineMs) return undefined;
          return observe();
        })
        .then((value) =>
          value === undefined || performance.now() >= deadlineMs
            ? undefined
            : validate(value),
        );
      const value = await Promise.race([pending, expired]);
      if (value === undefined || performance.now() >= deadlineMs) {
        errors.push("census observation deadline expired");
        return;
      }
      return value;
    } catch (cause) {
      causes.push(cause);
      errors.push("census observation failed");
      return;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
  const validate = (value: unknown): SurvivorCensus["members"] => {
    try {
      if (!object(value) || value.scope !== scope) {
        errors.push("invalid census scope");
        return [];
      }
    } catch {
      errors.push("invalid census scope");
      return [];
    }
    const raw = value as Record<string, unknown>;
    try {
      if (raw.complete !== true) errors.push("incomplete census coverage");
    } catch {
      errors.push("incomplete census coverage");
    }
    try {
      const suppliedErrors = raw.errors;
      if (!Array.isArray(suppliedErrors)) errors.push("invalid census errors");
      else
        for (const error of suppliedErrors)
          errors.push(
            typeof error === "string" ? error : "invalid census error",
          );
    } catch {
      errors.push("invalid census errors");
    }
    let suppliedMembers: unknown;
    try {
      suppliedMembers = raw.members;
    } catch {
      errors.push("invalid census members");
      return [];
    }
    if (!Array.isArray(suppliedMembers)) {
      errors.push("invalid census members");
      return [];
    }
    const members: SurvivorCensus["members"][number][] = [];
    for (let index = 0; index < suppliedMembers.length; index++) {
      try {
        const member = suppliedMembers[index];
        if (!object(member)) {
          errors.push("invalid census member");
          continue;
        }
        const candidate = {
            pid: member.pid,
            creationTime: member.creationTime,
          },
          state = member.state;
        if (
          !identity(candidate) ||
          (state !== "live" && state !== "terminated" && state !== "zombie") ||
          members.some((other) => same(candidate, other))
        ) {
          errors.push("invalid or duplicate census member");
          continue;
        }
        members.push({ ...candidate, state });
      } catch {
        errors.push("invalid census member");
      }
    }
    for (const base of baseline)
      if (
        !members.some((member) => same(member, base) && member.state === "live")
      )
        errors.push("required live baseline missing from census");
    return members;
  };
  const entry = await sample();
  if (entry === undefined) return report([], errors, causes);
  // The same strict reader feeds artifact serialization. Native readiness remains
  // independent, so an unreadable neighboring record cannot erase a live binding.
  try {
    const rows = readShimRecords(recordDir);
    for (const { value } of rows) {
      const bound = instances.find(
        (instance) =>
          instance.pid === value.pid && instance.role === value.role,
      );
      if (!bound) missingBindings = true;
      if (
        bound &&
        (bound.lane !== value.lane ||
          (value.role === "descendant" &&
            bound.parentPid !== undefined &&
            bound.parentPid !== value.parentPid))
      )
        errors.push("record and readiness identity mismatch");
    }
  } catch (error) {
    causes.push(error);
    errors.push(
      error instanceof Error &&
        /^shim records [A-Z_]+: \d+$/.test(error.message)
        ? error.message
        : "shim records observation failed",
    );
  }

  const remaining = deadlineMs - performance.now();
  if (remaining <= 0)
    return report(
      [],
      [...errors, "census observation deadline expired"],
      causes,
    );
  if (grace > 0)
    await new Promise<void>((resolve) =>
      setTimeout(resolve, Math.min(grace, remaining)),
    );
  const post = await sample();
  if (post === undefined) return report([], errors, causes);
  const members = post;
  if (
    missingBindings &&
    members.some(
      (member) =>
        member.state === "live" && !baseline.some((base) => same(base, member)),
    )
  )
    errors.push("missing readiness binding while workload remains live");
  for (const member of members) {
    if (member.state !== "live" || baseline.some((base) => same(base, member)))
      continue;
    const bound = instances.find((instance) => same(instance, member));
    if (!bound) {
      errors.push("unbound or reused live workload identity");
      continue;
    }
    survivors.push({ lane: bound.lane, role: bound.role, pid: bound.pid });
  }
  return report(survivors, errors, causes);
}

/** Package pre-release observation; cleanup is a separate owner operation. */
export async function survivorProblems(
  recordDir: string,
  options: SurvivorObservationOptions,
): Promise<C4Observation> {
  return findSurvivors(recordDir, options);
}

/** Request cooperative release through one fixed leaf; success is not termination. */
export async function killRecorded(recordDir: string): Promise<void> {
  const causes: unknown[] = [];
  let fd: number | undefined;
  let created = false;
  try {
    if (!isAbsolute(recordDir)) throw new Error("invalid directory");
    const root = parse(recordDir).root;
    let component = root;
    for (const part of [
      "",
      ...recordDir
        .slice(root.length)
        .split(process.platform === "win32" ? /[\\/]/ : /\//),
    ]) {
      if (part === "." || part === "..")
        throw new Error("invalid directory component");
      if (part) component = join(component, part);
      const stat = fs.lstatSync(component);
      if (stat.isSymbolicLink() || !stat.isDirectory())
        throw new Error("nonplain directory");
    }
    const before = fs.lstatSync(recordDir, { bigint: true });
    const leaf = join(recordDir, "release");
    try {
      fd = fs.openSync(
        leaf,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
        0o600,
      );
      created = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const stat = fs.lstatSync(leaf, { bigint: true });
      if (stat.isSymbolicLink() || !stat.isFile())
        throw new Error("nonregular release");
      fd = fs.openSync(
        leaf,
        fs.constants.O_RDONLY |
          (process.platform === "win32"
            ? 0
            : fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK),
      );
      const held = fs.fstatSync(fd, { bigint: true });
      if (!held.isFile() || held.dev !== stat.dev || held.ino !== stat.ino)
        throw new Error("release identity changed");
    }
    if (created) fs.writeFileSync(fd, "release\n");
    const held = fs.fstatSync(fd, { bigint: true });
    const linked = fs.lstatSync(leaf, { bigint: true });
    if (
      !held.isFile() ||
      !linked.isFile() ||
      linked.isSymbolicLink() ||
      held.dev !== linked.dev ||
      held.ino !== linked.ino
    )
      throw new Error("release identity changed");
    const after = fs.lstatSync(recordDir, { bigint: true });
    if (
      !after.isDirectory() ||
      after.isSymbolicLink() ||
      before.dev !== after.dev ||
      before.ino !== after.ino
    )
      throw new Error("directory identity changed");
  } catch (error) {
    causes.push(error);
  } finally {
    if (fd !== undefined)
      try {
        fs.closeSync(fd);
      } catch (error) {
        causes.push(error);
      }
  }
  if (causes.length)
    throw new Error("shim release failed", {
      cause: new AggregateError(causes),
    });
}

/** Scan before always requesting release; ordered errors do not assert cleanup. */
export async function assertNoSurvivors(
  recordDir: string,
  options: SurvivorObservationOptions,
): Promise<void> {
  const errors: Error[] = [];
  let causes: readonly unknown[] = [];
  try {
    const observed = await findSurvivors(recordDir, options);
    causes = (observed as InternalObservation)[scanCauses] ?? [];
    errors.push(
      ...observed.problems.map((message) => new Error(message)),
      ...observed.observationErrors.map((message) => new Error(message)),
    );
  } catch (cause) {
    errors.push(new Error("census observation failed", { cause }));
  } finally {
    try {
      await killRecorded(recordDir);
    } catch (cause) {
      errors.push(new Error("shim release failed", { cause }));
    }
  }
  if (errors.length)
    throw new AggregateError(
      errors,
      "shim survivor check failed",
      causes.length ? { cause: new AggregateError(causes) } : undefined,
    );
}
