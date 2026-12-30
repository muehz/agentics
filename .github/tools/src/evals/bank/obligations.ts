/** Compare a development bank and its graded companions to the original conversations. */
import { spawnSync } from "node:child_process";
import { relative, resolve } from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { defaultScenarios } from "../cycle/config.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import { rejectDuplicateProperties } from "../encoding/json-read.ts";
import { marshal } from "../encoding/json-write.ts";
import { digest } from "../evidence/validate.ts";
import {
  assertNoGrafts,
  gitEnvironment,
  load,
  mergeBase,
  resolve as resolveCommit,
} from "../gittree/tree.ts";
import { workspaceBankSource } from "../packet/workspace-bank.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { withStoredRoot } from "../runs/artifacts.ts";
import { MaxEvidenceBytes } from "../runs/reader.ts";
import { readFileBounded } from "../storage/read.ts";
import { subjectObservation } from "../workspace/checks.ts";
import { resolveTrustedGitExecutable } from "../workspace/git.ts";
import { bankWorkspaceDeclaration } from "../workspace/schema.ts";
import type { WorkspaceCheck } from "../workspace/types.ts";
import { assertNoSymlinkComponents } from "../workspace/stage.ts";
import { servedScenarioTurns } from "./served.ts";
import { caseSessions, type CaseSession } from "./sessions.ts";
import { scanBank } from "./structure.ts";
import { parseScenarioTurns } from "./subject.ts";
import { parseSubjectInput, subjectInputPath } from "./subject-input.ts";
import { bankCases } from "./unsupplied-reads.ts";

const frozenCommit = "378ac9bebeac3c1c06c82b6e4e114f9fccb5ad5b";

interface ProofCase {
  scenario: string;
  case: string;
  ids: string[];
  turns: string[][];
  frozenTurns?: string[][];
  workspace?: string;
  observations: unknown[];
}

function key(scenario: string, title: string) {
  return JSON.stringify([scenario, title]);
}

function selection(bytes: Buffer, skill: string) {
  // Decoder diagnostics and property names can contain private fixture text.
  let data;
  try {
    if (rejectDuplicateProperties(bytes) !== null) throw new Error();
    data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error("invalid case proof JSON");
  }
  if (data?.skill !== skill) throw new Error("case proof skill mismatch");
  if (data.revision !== frozenCommit.slice(0, 8))
    throw new Error("case proof revision mismatch");
  if (!Array.isArray(data.cases) || !data.cases.length)
    throw new Error("empty case selection");
  const cases = new Map<string, ProofCase>();
  const headings = new Set<string>();
  for (const row of data.cases) {
    if (
      typeof row?.scenario !== "string" ||
      typeof row.case !== "string" ||
      !Array.isArray(row.ids) ||
      !Array.isArray(row.turns) ||
      (row.frozenTurns !== undefined && !Array.isArray(row.frozenTurns)) ||
      !Array.isArray(row.observations)
    )
      throw new Error("incomplete case selection");
    const id = key(row.scenario, row.case);
    if (cases.has(id)) throw new Error("duplicate case selection");
    cases.set(id, row);
    if (row.workspace !== undefined) {
      if (typeof row.workspace !== "string" || !row.workspace.trim())
        throw new Error("missing workspace heading");
      if (headings.has(row.workspace))
        throw new Error("duplicate workspace heading selection");
      headings.add(row.workspace);
    }
    const hasObservations = row.observations.length > 0;
    if ((row.workspace !== undefined) !== hasObservations)
      throw new Error("workspace movement requires explicit observations");
    const effects = new Set<string>();
    for (const effect of row.observations) {
      if (typeof effect?.id !== "string" || typeof effect.kind !== "string")
        throw new Error("invalid expected observation");
      const identity = marshal(effect);
      if (effects.has(identity))
        throw new Error("duplicate expected observation");
      effects.add(identity);
    }
  }
  return { cases, headings };
}

interface BankCase {
  title: string;
  assertions: Map<string, string>;
  sessions: CaseSession[];
}

function assertions(
  original: ReturnType<typeof bankCases>[number],
  seen: Set<string>,
) {
  const result = new Map<string, string>();
  for (const { id, source } of original.assertions) {
    if (!id || seen.has(id))
      throw new Error("duplicate or empty assertion ID " + id);
    seen.add(id);
    result.set(id, source.replace(/\s+/g, " ").trim());
  }
  return result;
}

function headings(bank: string) {
  const names = new Set<string>();
  for (const line of scanBank(bank, { carriageReturns: "all-trailing" })) {
    if (line.kind !== "section") continue;
    const name = line.name.trim();
    if (!name || names.has(name))
      throw new Error("duplicate or empty heading " + name);
    names.add(name);
  }
  return names;
}

function inventory(bank: string, subject: string, seen: Set<string>) {
  const input = parseSubjectInput(subject);
  const cases = new Map<string, BankCase>();
  const names = headings(bank);
  if (
    [...names, ...input.keys()].some((name) => !defaultScenarios.includes(name))
  )
    throw new Error("unpaired or noncanonical scenario");
  for (const scenario of defaultScenarios) {
    const groups = bankCases(bank, scenario);
    if (!groups.some((group) => group.assertions.length))
      throw new Error("empty canonical scenario " + scenario);
    const parsed = servedScenarioTurns(bank, scenario, input);
    if (!parsed) throw new Error("missing canonical scenario " + scenario);
    const sessions = caseSessions(parsed);
    // A heading lead with its own assertions runs as s0. Ordinal case IDs
    // shift when a sibling moves, so join the two banks by original title.
    for (const [index, group] of groups.entries()) {
      const own = sessions.filter((s) => s.id.split(".")[0] === "s" + index);
      if (index === 0 && !group.assertions.length && !own.length) continue;
      const title = group.title ?? "s0";
      const id = key(scenario, title);
      if (cases.has(id)) throw new Error("duplicate case " + title);
      if (
        !group.assertions.length ||
        !own.length ||
        own.some((s) => s.messages.every((m) => !m.trim()))
      )
        throw new Error("empty canonical case " + title);
      cases.set(id, {
        title,
        assertions: assertions(group, seen),
        sessions: own,
      });
    }
  }
  return cases;
}

function version(bank: string) {
  for (const line of scanBank(bank, { carriageReturns: "all-trailing" })) {
    if (line.kind === "section") break;
    if (line.kind !== "text" || line.fenced) continue;
    const match = /^Bank version ([1-9]\d*)(?:\s|$)/.exec(line.raw);
    if (match && Number.isSafeInteger(Number(match[1])))
      return Number(match[1]);
  }
  throw new Error("missing bank version");
}

interface Pair {
  bank: string;
  input: string;
}

function committedPair(root: string, commit: string, bankPath: string): Pair {
  const inputPath = subjectInputPath(bankPath);
  const tree = load(root, commit, bankPath, inputPath);
  return {
    bank: decodeByteString(tree.readFile(bankPath)),
    input: decodeByteString(tree.readFile(inputPath)),
  };
}

function checkChange(parents: Pair[], next: Pair, where: string) {
  // A merge that takes one parent's pair intact introduces no new edit.
  // Its incoming edits are checked on their own branches.
  if (parents.some((p) => p.bank === next.bank && p.input === next.input))
    return;
  for (const parent of parents) {
    if (parent.bank === next.bank || parent.input === next.input)
      throw new Error("unpaired bank or subject input change at " + where);
    if (version(next.bank) <= version(parent.bank))
      throw new Error("missing bank version bump at " + where);
  }
}

function runAuditGit(root: string, args: readonly string[]) {
  const env = gitEnvironment(process.env, process.platform, root);
  const gitExe = resolveTrustedGitExecutable(env, root);
  return spawnSync(gitExe, ["-C", root, ...args], {
    windowsHide: true,
    shell: false,
    env,
    encoding: "utf8",
  });
}

function checkHistory(
  root: string,
  bankPath: string,
  base: string,
  frozen: Pair,
  working: Pair,
) {
  const head = resolveCommit(root, "HEAD");
  if (head === base) {
    checkChange([frozen], working, "worktree");
    return;
  }
  if (mergeBase(root, base, head) !== base)
    throw new Error("frozen pair is not an ancestor of HEAD");
  // Full history keeps side-branch changes even when the final merge has
  // the same pair as its first parent. %P gives actual parent identities.
  const history = runAuditGit(root, [
    "log",
    "--full-history",
    "--no-patch",
    "--format=%H %P",
    base + ".." + head,
    "--",
    bankPath,
    subjectInputPath(bankPath),
  ]);
  if (history.error || history.status !== 0)
    throw new Error("cannot read paired bank history");
  const pairs = new Map([[base, frozen]]);
  const pair = (commit: string) => {
    let value = pairs.get(commit);
    if (!value) {
      value = committedPair(root, commit, bankPath);
      pairs.set(commit, value);
    }
    return value;
  };
  for (const line of history.stdout.split("\n")) {
    if (!line.trim()) continue;
    const [commit, ...parents] = line.trim().split(" ");
    if (!commit || !parents.length)
      throw new Error("incomplete paired bank history");
    checkChange(parents.map(pair), pair(commit), commit);
  }
  checkChange([pair(head)], working, "worktree");
}

/**
 * Splits a heading's `decide` entries into the checks whose verdict rests on
 * something the subject itself did, and the observations each entry requires.
 */
function decidedChecks(checks: readonly WorkspaceCheck[]) {
  const observations: unknown[] = [];
  const subjects = new Set<string>();
  for (const check of checks) {
    const effect = subjectObservation(check, checks);
    const { decides, assertion_id, ...predicate } = check;
    if (!decides) continue;
    // Every predicate participates in the verdict. A subject edit alone
    // cannot prove the required bytes, even for the same assertion ID.
    if (effect) {
      subjects.add(check.id);
      observations.push({ id: assertion_id, ...effect });
    } else {
      observations.push(predicate);
    }
  }
  const mapped = checks.every(
    (check) => !check.decides || subjects.has(check.id),
  );
  return { observations, subjects, mapped };
}

/** The one case and conversation a graded heading may hold, or null. */
function onlyCase(bank: string, name: string) {
  const groups = bankCases(bank, name);
  const parsed = parseScenarioTurns(bank, name);
  const sessions = parsed ? caseSessions(parsed) : [];
  if (
    groups.length > 2 ||
    (groups.length === 2 && groups[0]!.assertions.length) ||
    sessions.length !== 1
  )
    return null;
  return { group: groups.at(-1)!, session: sessions[0]! };
}

/**
 * The assertions a graded companion leaves to the runner, or null for any other
 * workspace heading. A companion is a single conversation with at least one
 * decided assertion, each resting on an action the subject itself took. Every
 * other heading is a smoke check. A malformed directive also counts as smoke
 * here, and the run then refuses it.
 */
export function companionActions(
  bytes: Buffer,
  heading: string,
  skill: string,
): ReadonlySet<string> | null {
  const spec = bankWorkspaceDeclaration(bytes, heading, skill);
  const actions = new Set(
    spec?.checks.flatMap((check) =>
      check.decides && check.assertion_id !== undefined
        ? [check.assertion_id]
        : [],
    ),
  );
  // Hooks are admitted only for the offline simulator, whose observations
  // never prove an action.
  if (!spec || spec.hooks || actions.size === 0) return null;
  try {
    if (!decidedChecks(spec.checks).mapped) return null;
  } catch {
    return null;
  }
  return onlyCase(decodeByteString(bytes), heading) && actions;
}

/** Whether a workspace heading is a graded companion. */
export function gradedCompanion(
  bytes: Buffer,
  heading: string,
  skill: string,
): boolean {
  return companionActions(bytes, heading, skill) !== null;
}

function companions(
  bytes: Buffer,
  skill: string,
  selected: Set<string>,
  seen: Set<string>,
  original: Set<string>,
) {
  const bank = decodeByteString(bytes);
  const moved = new Map<string, BankCase & { observations: unknown[] }>();
  for (const name of headings(bank)) {
    const spec = bankWorkspaceDeclaration(bytes, name, skill);
    const checks = spec?.checks ?? [];
    const { observations, subjects, mapped } = decidedChecks(checks);
    if (!selected.has(name)) {
      if (
        subjects.size ||
        checks.some(
          (check) =>
            original.has(check.id) ||
            (check.assertion_id !== undefined &&
              original.has(check.assertion_id)),
        ) ||
        bankCases(bank, name).some((group) =>
          group.assertions.some((assertion) => original.has(assertion.id)),
        )
      )
        throw new Error("missing selection for graded workspace " + name);
      continue;
    }
    const only = spec && onlyCase(bank, name);
    if (!only)
      throw new Error("require one case per graded workspace heading " + name);
    const { group, session } = only;
    const declared = assertions(group, seen);
    if (!mapped) throw new Error("unmapped decided observation in " + name);
    if (spec.dispatch) session.dispatch = spec.dispatch;
    moved.set(name, {
      title: group.title ?? "s0",
      assertions: declared,
      sessions: [session],
      observations,
    });
  }
  return moved;
}

function compareCase(before: BankCase, after: BankCase, expected?: ProofCase) {
  for (const [id, text] of before.assertions) {
    if (!after.assertions.has(id)) throw new Error("missing assertion " + id);
    if (after.assertions.get(id) !== text)
      throw new Error("changed assertion " + id);
  }
  if (before.assertions.size !== after.assertions.size)
    throw new Error("unexpected assertion in " + before.title);
  const original = before.sessions.map((s) => s.messages);
  const turns = expected?.turns ?? original;
  // A repair can name corrected messages only with the matching original
  // sequence. Never infer the expectation from the edited subject file.
  if (
    !equal(expected?.frozenTurns ?? turns, original) ||
    !equal(
      turns,
      after.sessions.map((s) => s.messages),
    ) ||
    original.length !== turns.length ||
    original.some((messages, i) => messages.length !== turns[i]!.length)
  )
    throw new Error("turn mismatch in " + before.title);
  for (const [i, session] of before.sessions.entries()) {
    const current = after.sessions[i]!;
    if (
      !equal(session.files, current.files) ||
      !equal(session.dispatch, current.dispatch)
    )
      throw new Error("turn inputs changed in " + before.title);
  }
}

/** Verify a private map, returning counts only. Tests can supply a synthetic frozen commit. */
export async function auditCaseProof(
  root: string,
  skill: string,
  path: string,
  report: (line: string) => void,
  revision = frozenCommit,
) {
  const file = relative(root, resolve(root, path)).split("\\").join("/");
  if (
    !/^\.github\/evals\/runs\/(?:[a-zA-Z0-9_-]+\/)*[a-z0-9-]+\.json$/.test(
      file,
    ) ||
    !file.endsWith("/" + skill + ".json")
  )
    throw new Error("expected a per-skill case proof under .github/evals/runs");
  const ignored = runAuditGit(root, [
    "check-ignore",
    "--no-index",
    "-q",
    "--",
    file,
  ]);
  const tracked = runAuditGit(root, [
    "ls-files",
    "--error-unmatch",
    "--",
    file,
  ]);
  if (
    ignored.error ||
    ignored.status !== 0 ||
    tracked.error ||
    tracked.status !== 1
  )
    throw new Error("case proof must be ignored by Git");
  return withStoredRoot(root, async (disk) => {
    async function read(name: string) {
      await assertNoSymlinkComponents(disk, name, "case proof");
      return readFileBounded(disk, name, MaxEvidenceBytes);
    }
    const manifest = await read(file).catch(() => {
      throw new Error("missing case proof or unreadable selection");
    });
    report("Case proof SHA-256 " + digest(manifest));
    const selected = selection(manifest, skill);
    const bankPath = ".github/evals/skills/" + skill + ".md";
    const inputPath = subjectInputPath(bankPath);
    assertNoGrafts(root);
    const base = resolveCommit(root, revision);
    const frozen = committedPair(root, base, bankPath);
    const original = new Set<string>();
    const before = inventory(frozen.bank, frozen.input, original);
    for (const [id, row] of selected.cases) {
      const entry = before.get(id);
      if (!entry) throw new Error("unknown case selection");
      if (!equal(row.ids, [...entry.assertions.keys()]))
        throw new Error("original IDs mismatch in " + entry.title);
    }

    const bank = decodeByteString(await read(bankPath));
    const input = decodeByteString(
      await read(inputPath).catch(() => {
        throw new Error("missing paired subject input");
      }),
    );
    const seen = new Set<string>();
    const current = inventory(bank, input, seen);
    const workspace = await read(workspaceBankSource(skill)).catch((error) => {
      if (!isNotExist(error)) throw error;
      return Buffer.alloc(0);
    });
    const moved = companions(
      workspace,
      skill,
      selected.headings,
      seen,
      original,
    );
    for (const [id, previous] of before) {
      const row = selected.cases.get(id);
      const target = row?.workspace;
      if (row && target !== undefined) {
        const next = moved.get(target);
        if (!next)
          throw new Error("missing workspace heading for " + previous.title);
        if (!equal(row.observations, next.observations))
          throw new Error("observation mismatch in " + previous.title);
        compareCase(previous, next, row);
      } else {
        const next = current.get(id);
        if (!next) throw new Error("missing canonical case " + previous.title);
        compareCase(previous, next, row);
        current.delete(id);
      }
    }
    if (current.size) throw new Error("unexpected canonical case");
    version(frozen.bank);
    checkHistory(root, bankPath, base, frozen, { bank, input });
    report(
      original.size + " assertions verified, " + moved.size + " moved cases",
    );
  });
}
