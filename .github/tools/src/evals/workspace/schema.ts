import { scanBank } from "../bank/structure.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import {
  parseStrict,
  rejectDuplicateProperties,
} from "../encoding/json-read.ts";
import { quoteDiagnostic, toLower, trimSpace } from "../encoding/text.ts";
import {
  checkDispatchScript,
  parseDispatchEntry,
  type DispatchScript,
} from "../standin/script.ts";
import { scenarioBankAssertions } from "../evidence/validate.ts";
import {
  validateBranchName,
  validateExcludeLine,
  validateFixtureRef,
  validateRemoteName,
  validateWorkspaceRelativePath,
} from "./paths.ts";
import {
  defaultInitialCommitMessage,
  defaultWorkspaceBranch,
  maxWorkspaceChecks,
  maxWorkspaceDiffBytes,
  maxWorkspaceExcludeLines,
  maxWorkspaceInitialCommits,
  maxWorkspaceSnapshots,
  maxWorkspaceUntrackedFiles,
  type WorkspaceCheck,
  type WorkspaceFlowSeed,
  type WorkspaceInitialCommit,
  type WorkspaceSpec,
} from "./types.ts";

const workspaceItemPattern = /^- \*\*([a-z][a-z0-9_-]*):\*\*\s*(.+)$/;
const backtickTokenPattern = /`([^`]+)`/g;
const commitCountPattern = /^(==|=|>=|<=|>|<)?\s*([0-9]+)$/;
const regexLiteralPattern = /^\/(.+)\/([dgimsuvy]*)$/;

function parseBacktickList(raw: string, context: string): string[] {
  const out: string[] = [];
  let cursor = 0;
  for (const match of raw.matchAll(backtickTokenPattern)) {
    const before = trimSpace(raw.slice(cursor, match.index));
    if (cursor === 0) {
      if (before !== "") {
        throw new Error(`${context}: unexpected text before backticked value`);
      }
    } else if (before !== "," && before !== "") {
      throw new Error(`${context}: separate backticked values with commas`);
    }
    out.push(match[1]!);
    cursor = match.index! + match[0].length;
  }
  const trailing = trimSpace(raw.slice(cursor));
  if (out.length === 0 || trailing !== "") {
    throw new Error(`${context}: expected backticked value(s)`);
  }
  return out;
}

function parseSingleBacktick(raw: string, context: string): string {
  const items = parseBacktickList(raw, context);
  if (items.length !== 1) {
    throw new Error(`${context}: expected exactly one backticked value`);
  }
  return items[0]!;
}

function parseRegexLiteral(
  raw: string,
  context: string,
): { pattern: string; flags?: string } {
  const match = regexLiteralPattern.exec(raw);
  if (!match) {
    throw new Error(`${context}: expected /pattern/flags regex literal`);
  }
  const pattern = match[1]!;
  const flags = match[2] ?? "";
  try {
    // Validate regex syntax eagerly at preflight.
    new RegExp(pattern, flags);
  } catch (cause) {
    throw new Error(
      `${context}: invalid regex ${quoteDiagnostic(raw)}: ${(cause as Error).message}`,
      { cause },
    );
  }
  return flags ? { pattern, flags } : { pattern };
}

function parseCommitCountExpr(
  raw: string,
  context: string,
): { min?: number; max?: number; exact?: number } {
  const match = commitCountPattern.exec(trimSpace(raw));
  if (!match) {
    throw new Error(
      `${context}: expected commit count comparator such as >=1, ==2, <=3, or 1`,
    );
  }
  const op = match[1] ?? "==";
  const value = Number(match[2]!);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${context}: commit count must be a non-negative integer`);
  }
  switch (op) {
    case "=":
    case "==":
      return { exact: value };
    case ">=":
      return { min: value };
    case ">":
      return { min: value + 1 };
    case "<=":
      return { max: value };
    case "<":
      if (value === 0) {
        throw new Error(`${context}: commit count <0 can never be satisfied`);
      }
      return { max: value - 1 };
    default:
      throw new Error(`${context}: unsupported operator ${op}`);
  }
}

function parseExpectedJsonValue(raw: string, context: string): unknown {
  const text = raw.startsWith("=") ? raw.slice(1) : raw;
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new Error(
      `${context}: expected valid JSON literal after '=' (got ${quoteDiagnostic(raw)})`,
      { cause },
    );
  }
}

function parseCheckEntry(
  raw: string,
  entryIndex: number,
  declaredAssertions: ReadonlyMap<string, string> | null,
  key: "check" | "decide",
): WorkspaceCheck {
  const context = `${key} entry ${entryIndex}`;
  // Format: `<id>` <kind> [`arg1` [`arg2` [`arg3`]]]
  const headMatch = /^`([^`]+)`\s+([a-z][a-z0-9-]*)(?:\s+(.*))?$/.exec(
    trimSpace(raw),
  );
  if (!headMatch) {
    throw new Error(
      `${context}: want \`<check-id>\` <kind> [args...], got ${quoteDiagnostic(raw)}`,
    );
  }
  const id = trimSpace(headMatch[1]!);
  if (id === "") {
    throw new Error(`${context}: check id must be non-empty`);
  }
  const kind = headMatch[2]!;
  const rest = trimSpace(headMatch[3] ?? "");
  const assertionId =
    declaredAssertions !== null && declaredAssertions.has(id) ? id : undefined;
  if (declaredAssertions !== null && !declaredAssertions.has(id)) {
    throw new Error(
      `${context}: workspace check assertion ID ${quoteDiagnostic(id)} unknown`,
    );
  }
  if (key === "decide" && assertionId === undefined) {
    throw new Error(
      `${context}: decide needs the id of a declared assertion, got ${quoteDiagnostic(id)}`,
    );
  }
  const base = {
    id,
    ...(assertionId !== undefined && { assertion_id: assertionId }),
    ...(key === "decide" && { decides: true as const }),
  };

  // Tokenize remaining backticked arguments (whitespace-separated).
  const tokens: string[] = [];
  if (rest !== "") {
    let cursor = 0;
    for (const m of rest.matchAll(backtickTokenPattern)) {
      const gap = trimSpace(rest.slice(cursor, m.index));
      if (gap !== "") {
        throw new Error(
          `${context}: unexpected bare token ${quoteDiagnostic(gap)}; wrap check arguments in backticks`,
        );
      }
      tokens.push(m[1]!);
      cursor = m.index! + m[0].length;
    }
    const tail = trimSpace(rest.slice(cursor));
    if (tail !== "") {
      throw new Error(
        `${context}: unexpected trailing text ${quoteDiagnostic(tail)}; wrap check arguments in backticks`,
      );
    }
  }

  switch (kind) {
    case "command": {
      if (tokens.length !== 1 || trimSpace(tokens[0]!) === "") {
        throw new Error(
          `${context}: command requires exactly 1 backticked shell command`,
        );
      }
      return { ...base, kind, command: tokens[0]! };
    }
    case "file-exists":
    case "file-absent":
    case "file-unchanged": {
      if (tokens.length !== 1) {
        throw new Error(`${context}: ${kind} requires exactly 1 path argument`);
      }
      const filePath = validateWorkspaceRelativePath(tokens[0]!, context);
      return { ...base, kind, path: filePath };
    }
    case "file-equals": {
      if (tokens.length !== 2) {
        throw new Error(
          `${context}: file-equals requires \`<path>\` \`<expected>\``,
        );
      }
      const filePath = validateWorkspaceRelativePath(tokens[0]!, context);
      return {
        ...base,
        kind: "file-equals",
        path: filePath,
        expected: tokens[1]!,
      };
    }
    case "file-matches":
    case "file-not-matches": {
      if (tokens.length !== 2) {
        throw new Error(
          `${context}: ${kind} requires \`<path>\` \`/pattern/flags\``,
        );
      }
      const filePath = validateWorkspaceRelativePath(tokens[0]!, context);
      const regex = parseRegexLiteral(tokens[1]!, context);
      return { ...base, kind, path: filePath, ...regex };
    }
    case "json-check":
    case "yaml-check": {
      if (tokens.length < 1 || tokens.length > 3) {
        throw new Error(
          `${context}: ${kind} requires \`<path>\` [\`<pointer>\` [\`=<json-value>\`]]`,
        );
      }
      const filePath = validateWorkspaceRelativePath(tokens[0]!, context);
      const pointer = tokens[1];
      const hasExpected = tokens.length === 3;
      const expected = hasExpected
        ? parseExpectedJsonValue(tokens[2]!, context)
        : undefined;
      return {
        ...base,
        kind,
        path: filePath,
        ...(pointer !== undefined && { pointer }),
        ...(hasExpected && { hasExpected: true, expected }),
      };
    }
    case "commit-count": {
      if (tokens.length !== 1) {
        throw new Error(
          `${context}: commit-count requires one comparator like \`>=1\``,
        );
      }
      return {
        ...base,
        kind: "commit-count",
        ...parseCommitCountExpr(tokens[0]!, context),
      };
    }
    case "git-ignored":
    case "git-not-ignored": {
      if (tokens.length !== 1) {
        throw new Error(`${context}: ${kind} requires exactly 1 path argument`);
      }
      const filePath = validateWorkspaceRelativePath(tokens[0]!, context);
      return {
        ...base,
        kind: "git-ignored",
        path: filePath,
        ignored: kind === "git-ignored",
      };
    }
    case "git-clean":
    case "git-dirty": {
      if (tokens.length !== 0) {
        throw new Error(`${context}: ${kind} takes no arguments`);
      }
      return {
        ...base,
        kind: "git-clean",
        clean: kind === "git-clean",
      };
    }
    case "branch-name": {
      if (tokens.length !== 1) {
        throw new Error(
          `${context}: branch-name requires exactly 1 branch argument`,
        );
      }
      return {
        ...base,
        kind: "branch-name",
        expected: validateBranchName(tokens[0]!),
      };
    }
    default:
      throw new Error(
        `${context}: unknown workspace check kind ${quoteDiagnostic(kind)}`,
      );
  }
}

/**
 * Parses an opt-in `Workspace:` section under `## <scenario>` in a scenario bank.
 * Returns `null` when the scenario does not declare a `Workspace:` block.
 */
export function bankWorkspaceDeclaration(
  bank: Uint8Array,
  scenario: string,
  expectedSkill?: string,
): WorkspaceSpec | null {
  let selected = false;
  let collecting = false;
  let found = false;
  const entries: string[] = [];
  const failure = (entry: number, cause: unknown): never => {
    throw new Error(
      `scenario ${quoteDiagnostic(scenario)} workspace entry ${entry}: ${(cause as Error).message}`,
      { cause },
    );
  };

  for (const line of scanBank(decodeByteString(bank), {
    carriageReturns: "crlf",
  })) {
    if (line.kind === "text" && line.fenced) {
      collecting = false;
      continue;
    }
    if (line.kind === "section") {
      selected = trimSpace(line.name) === scenario;
      collecting = false;
      continue;
    }
    if (!selected) continue;
    if (line.kind === "label" && line.label === "Workspace") {
      if (found)
        failure(entries.length + 1, new Error("duplicate Workspace list"));
      found = collecting = true;
      continue;
    }
    if (line.kind === "label") {
      collecting = false;
      continue;
    }
    const trimmed = line.kind === "sub" ? trimSpace(line.raw) : line.trimmed;
    if (!collecting || trimmed === "") continue;
    if (
      entries.length > 0 &&
      (line.raw.startsWith(" ") || line.raw.startsWith("\t")) &&
      !trimmed.startsWith("- ")
    ) {
      entries[entries.length - 1] += " " + trimmed;
      continue;
    }
    if (!trimmed.startsWith("- ")) {
      collecting = false;
      continue;
    }
    entries.push(trimmed);
  }

  if (!found) return null;
  if (entries.length === 0) failure(1, new Error("empty Workspace list"));

  let declaredAssertions: ReadonlyMap<string, string> | null = null;
  try {
    declaredAssertions = scenarioBankAssertions(bank, scenario, true);
  } catch (cause) {
    failure(1, cause);
  }

  let fixture: WorkspaceSpec["fixture"] | undefined;
  let hooks: WorkspaceSpec["hooks"];
  let branch = defaultWorkspaceBranch;
  let branchSet = false;
  let initialCommitMessage = defaultInitialCommitMessage;
  let initialCommitMessageSet = false;
  let maxDiffBytes = maxWorkspaceDiffBytes;
  let maxDiffBytesSet = false;
  const snapshots: string[] = [];
  const seenSnapshots = new Set<string>();
  const checks: WorkspaceCheck[] = [];
  let base: string | undefined;
  let remote: string | undefined;
  const pushed: string[] = [];
  const untracked: string[] = [];
  const exclude: string[] = [];
  let agx: "absent" | undefined;
  const dispatch: DispatchScript = { agent: [], schedule: [] };
  let dispatchDeclared = false;

  for (const [i, entry] of entries.entries()) {
    const match = workspaceItemPattern.exec(entry);
    if (!match) {
      failure(
        i + 1,
        new Error(
          "want - **<key>:** <value> (fixture, hooks, branch, base, remote, pushed, untracked, exclude, agx, dispatch, agent, schedule, snapshot, check, decide)",
        ),
      );
    }
    const key = match![1]!;
    const value = trimSpace(match![2]!);
    try {
      switch (key) {
        case "fixture": {
          if (fixture !== undefined) {
            throw new Error("duplicate fixture declaration");
          }
          fixture = validateFixtureRef(
            parseSingleBacktick(value, "fixture"),
            expectedSkill,
          );
          break;
        }
        case "hooks": {
          if (hooks !== undefined)
            throw new Error("duplicate hooks declaration");
          const requested = parseSingleBacktick(value, "hooks");
          if (requested !== "agentics-pre-tool")
            throw new Error("unsupported workspace hooks declaration");
          hooks = requested;
          break;
        }
        case "branch": {
          if (branchSet) {
            throw new Error("duplicate branch declaration");
          }
          branch = validateBranchName(parseSingleBacktick(value, "branch"));
          branchSet = true;
          break;
        }
        case "base": {
          if (base !== undefined) throw new Error("duplicate base declaration");
          base = validateBranchName(parseSingleBacktick(value, "base"));
          break;
        }
        case "agx": {
          if (agx !== undefined) throw new Error("duplicate agx declaration");
          if (parseSingleBacktick(value, "agx") !== "absent")
            throw new Error(
              "unsupported agx declaration; the only value is absent",
            );
          agx = "absent";
          break;
        }
        case "dispatch": {
          if (dispatchDeclared)
            throw new Error("duplicate dispatch declaration");
          if (parseSingleBacktick(value, "dispatch") !== "stand-in")
            throw new Error(
              "unsupported dispatch declaration; the only value is stand-in",
            );
          dispatchDeclared = true;
          break;
        }
        case "agent":
        case "schedule": {
          // One backticked JSON object per entry, served in declaration order.
          let parsed: unknown;
          try {
            const text = parseSingleBacktick(value, key);
            // A repeated property would let a later verdict silently win.
            const duplicate = rejectDuplicateProperties(text);
            if (duplicate !== null)
              throw new Error(`${key} result is not valid JSON: ${duplicate}`);
            parsed = JSON.parse(text);
          } catch (cause) {
            if (cause instanceof SyntaxError)
              throw new Error(`${key} result is not valid JSON`, { cause });
            throw cause;
          }
          dispatch[key].push(
            parseDispatchEntry(
              parsed,
              key === "agent" ? "Agent" : "ScheduleWakeup",
              true,
            ),
          );
          break;
        }
        case "remote": {
          if (remote !== undefined)
            throw new Error("duplicate remote declaration");
          remote = validateRemoteName(parseSingleBacktick(value, "remote"));
          break;
        }
        case "pushed": {
          for (const item of parseBacktickList(value, key)) {
            const name = validateBranchName(item);
            if (pushed.includes(name))
              throw new Error(
                `duplicate pushed branch ${quoteDiagnostic(name)}`,
              );
            pushed.push(name);
          }
          break;
        }
        case "untracked": {
          for (const item of parseBacktickList(value, key)) {
            const safe = validateWorkspaceRelativePath(
              item,
              "workspace untracked file",
            );
            if (untracked.some((seen) => toLower(seen) === toLower(safe)))
              throw new Error(
                `duplicate untracked file ${quoteDiagnostic(safe)}`,
              );
            untracked.push(safe);
            if (untracked.length > maxWorkspaceUntrackedFiles)
              throw new Error(
                `untracked files exceed limit of ${maxWorkspaceUntrackedFiles}`,
              );
          }
          break;
        }
        case "exclude": {
          for (const item of parseBacktickList(value, key)) {
            const line = validateExcludeLine(item);
            if (exclude.includes(line))
              throw new Error(
                `duplicate exclude line ${quoteDiagnostic(line)}`,
              );
            exclude.push(line);
            if (exclude.length > maxWorkspaceExcludeLines)
              throw new Error(
                `exclude lines exceed limit of ${maxWorkspaceExcludeLines}`,
              );
          }
          break;
        }
        case "commit-message": {
          const msg = trimSpace(parseSingleBacktick(value, "commit-message"));
          if (msg === "") throw new Error("commit-message must not be blank");
          initialCommitMessage = msg;
          initialCommitMessageSet = true;
          break;
        }
        case "max-diff-bytes": {
          const rawNum = parseSingleBacktick(value, "max-diff-bytes");
          const parsed = Number(rawNum);
          if (
            !/^[1-9][0-9]*$/.test(rawNum) ||
            !Number.isSafeInteger(parsed) ||
            parsed > maxWorkspaceDiffBytes
          ) {
            throw new Error(
              `max-diff-bytes must be an integer between 1 and ${maxWorkspaceDiffBytes}`,
            );
          }
          maxDiffBytes = parsed;
          maxDiffBytesSet = true;
          break;
        }
        case "snapshot":
        case "snapshots": {
          for (const item of parseBacktickList(value, key)) {
            const safe = validateWorkspaceRelativePath(
              item,
              "workspace snapshot",
            );
            const folded = toLower(safe);
            if (seenSnapshots.has(folded)) {
              throw new Error(
                `duplicate workspace snapshot ${quoteDiagnostic(safe)}`,
              );
            }
            seenSnapshots.add(folded);
            snapshots.push(safe);
            if (snapshots.length > maxWorkspaceSnapshots) {
              throw new Error(
                `workspace snapshots exceed limit of ${maxWorkspaceSnapshots}`,
              );
            }
          }
          break;
        }
        case "check":
        case "decide": {
          checks.push(parseCheckEntry(value, i + 1, declaredAssertions, key));
          if (checks.length > maxWorkspaceChecks) {
            throw new Error(
              `workspace checks exceed limit of ${maxWorkspaceChecks}`,
            );
          }
          break;
        }
        default:
          throw new Error(
            `unknown workspace field ${quoteDiagnostic(key)}; allowed fields are fixture, hooks, branch, base, remote, pushed, untracked, exclude, agx, dispatch, agent, schedule, commit-message, max-diff-bytes, snapshot, check, decide`,
          );
      }
    } catch (cause) {
      failure(i + 1, cause);
    }
  }

  if (fixture === undefined) {
    failure(
      1,
      new Error(
        'missing required "- **fixture:** `evals/fixtures/<skill>/<case>`" (or `empty`)',
      ),
    );
  }

  if (
    !dispatchDeclared &&
    (dispatch.agent.length > 0 || dispatch.schedule.length > 0)
  ) {
    failure(
      1,
      new Error(
        "agent and schedule results need - **dispatch:** `stand-in`, which gives the subject the tools",
      ),
    );
  }
  try {
    checkDispatchScript(dispatch);
  } catch (cause) {
    failure(1, cause);
  }

  if (pushed.length > 0 && remote === undefined) {
    failure(
      1,
      new Error(
        "pushed needs a remote: add - **remote:** `origin` (or a name)",
      ),
    );
  }
  if (base !== undefined && branchSet && base === branch) {
    failure(
      1,
      new Error(
        `base and branch are both ${quoteDiagnostic(base)}; the base holds the first commit and branch is created from it`,
      ),
    );
  }

  return {
    fixture: fixture!,
    ...(hooks !== undefined && { hooks }),
    branch,
    ...(base !== undefined && { base }),
    ...(remote !== undefined && { remote }),
    ...(pushed.length > 0 && { pushed }),
    ...(untracked.length > 0 && { untracked }),
    ...(exclude.length > 0 && { exclude }),
    ...(agx !== undefined && { agx }),
    ...(dispatchDeclared && { dispatch }),
    initialCommitMessage,
    snapshots,
    checks,
    maxDiffBytes,
    explicit: {
      branch: branchSet,
      initialCommitMessage: initialCommitMessageSet,
      maxDiffBytes: maxDiffBytesSet,
    },
  };
}

/** Optional metadata loaded from `workspace.json` inside a bundled workspace fixture directory. */
export interface WorkspaceManifest {
  version: 1;
  branch?: string;
  base?: string;
  flow?: WorkspaceFlowSeed;
  initialCommitMessage?: string;
  snapshots: string[];
  checks: WorkspaceCheck[];
  initialCommits: WorkspaceInitialCommit[];
  maxDiffBytes?: number;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function flowFolder(raw: unknown): string {
  if (typeof raw !== "string" || !/^[A-Za-z0-9._/-]+$/.test(raw))
    throw new Error("flow.folder must be a relative ASCII work folder");
  return validateWorkspaceRelativePath(raw, "flow.folder");
}

function flowSlices(raw: unknown): string[] {
  if (
    !Array.isArray(raw) ||
    raw.length === 0 ||
    raw.some((id) => typeof id !== "string" || !/^S[0-9]+$/.test(id)) ||
    new Set(raw).size !== raw.length
  )
    throw new Error(
      "flow.slices must be a nonempty list of distinct uppercase slice IDs",
    );
  return raw;
}

/** Parses a branch binding without interpreting Git config syntax. */
export function parseFlowBinding(
  value: string,
): Pick<WorkspaceFlowSeed, "folder" | "slices"> {
  const hash = value.indexOf("#");
  if (hash < 0) return { folder: flowFolder(value) };
  return {
    folder: flowFolder(value.slice(0, hash)),
    slices: flowSlices(value.slice(hash + 1).split(",")),
  };
}

/** Validates declarative fixture data before it can name files under Git metadata. */
export function parseWorkspaceFlow(raw: unknown): WorkspaceFlowSeed {
  if (!isRecord(raw)) throw new Error("workspace.json: flow must be an object");
  for (const key of Object.keys(raw))
    if (!["folder", "slices", "approved"].includes(key))
      throw new Error(
        "workspace.json: unknown flow field " + quoteDiagnostic(key),
      );
  const folder = flowFolder(raw["folder"]);
  const slices =
    raw["slices"] === undefined ? undefined : flowSlices(raw["slices"]);
  const approved = raw["approved"];
  if (
    !Array.isArray(approved) ||
    approved.some(
      (name) => !["intent", "spec", "plan", "brief"].includes(name),
    ) ||
    new Set(approved).size !== approved.length ||
    (approved.includes("brief") && approved.length > 1)
  )
    throw new Error(
      "flow.approved requires distinct intent, spec or plan names, or brief alone",
    );
  return { folder, ...(slices !== undefined && { slices }), approved };
}

function parseManifestCheck(raw: unknown, index: number): WorkspaceCheck {
  const ctx = `workspace.json checks[${index}]`;
  if (!isRecord(raw)) throw new Error(`${ctx}: must be an object`);
  const id = raw["id"];
  if (typeof id !== "string" || trimSpace(id) === "") {
    throw new Error(`${ctx}: id must be a non-empty string`);
  }
  const assertionId = raw["assertion_id"];
  if (
    assertionId !== undefined &&
    (typeof assertionId !== "string" || trimSpace(assertionId) === "")
  ) {
    throw new Error(`${ctx}: assertion_id must be a non-empty string`);
  }
  const kind = raw["kind"];
  const base = {
    id,
    ...(typeof assertionId === "string" && { assertion_id: assertionId }),
  };

  switch (kind) {
    case "file-exists":
    case "file-absent":
    case "file-unchanged": {
      if (typeof raw["path"] !== "string") {
        throw new Error(`${ctx}: ${kind} requires string path`);
      }
      return {
        ...base,
        kind,
        path: validateWorkspaceRelativePath(raw["path"], ctx),
      };
    }
    case "file-equals": {
      if (
        typeof raw["path"] !== "string" ||
        typeof raw["expected"] !== "string"
      ) {
        throw new Error(
          `${ctx}: file-equals requires string path and expected`,
        );
      }
      return {
        ...base,
        kind: "file-equals",
        path: validateWorkspaceRelativePath(raw["path"], ctx),
        expected: raw["expected"],
      };
    }
    case "file-matches":
    case "file-not-matches": {
      if (
        typeof raw["path"] !== "string" ||
        typeof raw["pattern"] !== "string"
      ) {
        throw new Error(`${ctx}: ${kind} requires string path and pattern`);
      }
      const flags = raw["flags"];
      if (flags !== undefined && typeof flags !== "string") {
        throw new Error(`${ctx}: flags must be a string`);
      }
      try {
        new RegExp(raw["pattern"], flags ?? "");
      } catch (cause) {
        throw new Error(
          `${ctx}: invalid regex pattern: ${(cause as Error).message}`,
          { cause },
        );
      }
      return {
        ...base,
        kind,
        path: validateWorkspaceRelativePath(raw["path"], ctx),
        pattern: raw["pattern"],
        ...(flags !== undefined && flags !== "" && { flags }),
      };
    }
    case "json-check":
    case "yaml-check": {
      if (typeof raw["path"] !== "string") {
        throw new Error(`${ctx}: ${kind} requires string path`);
      }
      const pointer = raw["pointer"];
      if (pointer !== undefined && typeof pointer !== "string") {
        throw new Error(`${ctx}: pointer must be a string`);
      }
      const hasExpected = "expected" in raw;
      return {
        ...base,
        kind,
        path: validateWorkspaceRelativePath(raw["path"], ctx),
        ...(pointer !== undefined && { pointer }),
        ...(hasExpected && { hasExpected: true, expected: raw["expected"] }),
      };
    }
    case "commit-count": {
      const checkInt = (field: "min" | "max" | "exact"): number | undefined => {
        const val = raw[field];
        if (val === undefined) return undefined;
        if (typeof val !== "number" || !Number.isSafeInteger(val) || val < 0) {
          throw new Error(`${ctx}: ${field} must be a non-negative integer`);
        }
        return val;
      };
      const min = checkInt("min");
      const max = checkInt("max");
      const exact = checkInt("exact");
      if (min === undefined && max === undefined && exact === undefined) {
        throw new Error(
          `${ctx}: commit-count requires at least one of min, max, or exact`,
        );
      }
      return {
        ...base,
        kind: "commit-count",
        ...(min !== undefined && { min }),
        ...(max !== undefined && { max }),
        ...(exact !== undefined && { exact }),
      };
    }
    case "git-ignored": {
      if (
        typeof raw["path"] !== "string" ||
        typeof raw["ignored"] !== "boolean"
      ) {
        throw new Error(
          `${ctx}: git-ignored requires string path and boolean ignored`,
        );
      }
      return {
        ...base,
        kind: "git-ignored",
        path: validateWorkspaceRelativePath(raw["path"], ctx),
        ignored: raw["ignored"],
      };
    }
    case "git-clean": {
      if (typeof raw["clean"] !== "boolean") {
        throw new Error(`${ctx}: git-clean requires boolean clean`);
      }
      return { ...base, kind: "git-clean", clean: raw["clean"] };
    }
    case "branch-name": {
      if (typeof raw["expected"] !== "string") {
        throw new Error(`${ctx}: branch-name requires string expected`);
      }
      return {
        ...base,
        kind: "branch-name",
        expected: validateBranchName(raw["expected"]),
      };
    }
    default:
      throw new Error(
        `${ctx}: unknown check kind ${quoteDiagnostic(String(kind))}`,
      );
  }
}

/** Parses and strictly validates an optional `workspace.json` fixture manifest. */
export function parseWorkspaceManifest(bytes: Uint8Array): WorkspaceManifest {
  // Verify strict JSON (no duplicate properties, no trailing garbage).
  parseStrict(bytes);
  const parsed: unknown = JSON.parse(Buffer.from(bytes).toString("utf8"));
  if (!isRecord(parsed)) {
    throw new Error("workspace.json: root must be a JSON object");
  }
  const allowedKeys = new Set([
    "version",
    "branch",
    "base",
    "flow",
    "initialCommitMessage",
    "snapshots",
    "checks",
    "initialCommits",
    "maxDiffBytes",
  ]);
  for (const key of Object.keys(parsed)) {
    if (!allowedKeys.has(key)) {
      throw new Error(`workspace.json: unknown field ${quoteDiagnostic(key)}`);
    }
  }
  if (parsed["version"] !== 1) {
    throw new Error("workspace.json: version must be 1");
  }
  let branch: string | undefined;
  if (parsed["branch"] !== undefined) {
    if (typeof parsed["branch"] !== "string") {
      throw new Error("workspace.json: branch must be a string");
    }
    branch = validateBranchName(parsed["branch"]);
  }
  let base: string | undefined;
  if (parsed["base"] !== undefined) {
    if (typeof parsed["base"] !== "string")
      throw new Error("workspace.json: base must be a string");
    base = validateBranchName(parsed["base"]);
  }
  const flow =
    parsed["flow"] === undefined
      ? undefined
      : parseWorkspaceFlow(parsed["flow"]);
  let initialCommitMessage: string | undefined;
  if (parsed["initialCommitMessage"] !== undefined) {
    if (
      typeof parsed["initialCommitMessage"] !== "string" ||
      trimSpace(parsed["initialCommitMessage"]) === ""
    ) {
      throw new Error(
        "workspace.json: initialCommitMessage must be a non-empty string",
      );
    }
    initialCommitMessage = parsed["initialCommitMessage"];
  }
  let maxDiffBytes: number | undefined;
  if (parsed["maxDiffBytes"] !== undefined) {
    const val = parsed["maxDiffBytes"];
    if (
      typeof val !== "number" ||
      !Number.isSafeInteger(val) ||
      val < 1 ||
      val > maxWorkspaceDiffBytes
    ) {
      throw new Error(
        `workspace.json: maxDiffBytes must be an integer between 1 and ${maxWorkspaceDiffBytes}`,
      );
    }
    maxDiffBytes = val;
  }
  const snapshots: string[] = [];
  const seenSnapshots = new Set<string>();
  if (parsed["snapshots"] !== undefined) {
    if (!Array.isArray(parsed["snapshots"])) {
      throw new Error("workspace.json: snapshots must be an array");
    }
    if (parsed["snapshots"].length > maxWorkspaceSnapshots) {
      throw new Error(
        `workspace.json: snapshots exceed limit of ${maxWorkspaceSnapshots}`,
      );
    }
    for (const [i, item] of parsed["snapshots"].entries()) {
      if (typeof item !== "string") {
        throw new Error(`workspace.json: snapshots[${i}] must be a string`);
      }
      const safe = validateWorkspaceRelativePath(
        item,
        `workspace.json snapshots[${i}]`,
      );
      const folded = toLower(safe);
      if (seenSnapshots.has(folded)) {
        throw new Error(
          `workspace.json: duplicate snapshot ${quoteDiagnostic(safe)}`,
        );
      }
      seenSnapshots.add(folded);
      snapshots.push(safe);
    }
  }
  const checks: WorkspaceCheck[] = [];
  if (parsed["checks"] !== undefined) {
    if (!Array.isArray(parsed["checks"])) {
      throw new Error("workspace.json: checks must be an array");
    }
    if (parsed["checks"].length > maxWorkspaceChecks) {
      throw new Error(
        `workspace.json: checks exceed limit of ${maxWorkspaceChecks}`,
      );
    }
    for (const [i, item] of parsed["checks"].entries()) {
      checks.push(parseManifestCheck(item, i));
    }
  }
  const initialCommits: WorkspaceInitialCommit[] = [];
  if (parsed["initialCommits"] !== undefined) {
    if (!Array.isArray(parsed["initialCommits"])) {
      throw new Error("workspace.json: initialCommits must be an array");
    }
    if (parsed["initialCommits"].length > maxWorkspaceInitialCommits) {
      throw new Error(
        `workspace.json: initialCommits exceed limit of ${maxWorkspaceInitialCommits}`,
      );
    }
    for (const [i, commit] of parsed["initialCommits"].entries()) {
      if (!isRecord(commit)) {
        throw new Error(
          `workspace.json: initialCommits[${i}] must be an object`,
        );
      }
      const msg = commit["message"];
      if (typeof msg !== "string" || trimSpace(msg) === "") {
        throw new Error(
          `workspace.json: initialCommits[${i}].message must be a non-empty string`,
        );
      }
      const rawFiles = commit["files"];
      if (!isRecord(rawFiles)) {
        throw new Error(
          `workspace.json: initialCommits[${i}].files must be an object`,
        );
      }
      const files = new Map<string, Uint8Array>();
      for (const [rel, content] of Object.entries(rawFiles)) {
        const safe = validateWorkspaceRelativePath(
          rel,
          `workspace.json initialCommits[${i}].files`,
        );
        if (typeof content !== "string") {
          throw new Error(
            `workspace.json: initialCommits[${i}].files[${quoteDiagnostic(rel)}] must be a string`,
          );
        }
        files.set(safe, Buffer.from(content, "utf8"));
      }
      initialCommits.push({ message: msg, files });
    }
  }
  return {
    version: 1,
    ...(branch !== undefined && { branch }),
    ...(base !== undefined && { base }),
    ...(flow !== undefined && { flow }),
    ...(initialCommitMessage !== undefined && { initialCommitMessage }),
    ...(maxDiffBytes !== undefined && { maxDiffBytes }),
    snapshots,
    checks,
    initialCommits,
  };
}
