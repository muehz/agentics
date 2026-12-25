import { subjectInputPath } from "../bank/subject-input.ts";
import { computeDigest, digestMembership } from "../digest/digest.ts";
import { FilesystemError, isNotExist } from "../platform/fs-error.ts";
import { sortBytes } from "../encoding/text.ts";
import {
  mergeBase,
  prefetchOids,
  resolve,
  revisionTree,
  type RevisionTree,
} from "../gittree/tree.ts";
import { configurationGuidance } from "../packet/references.ts";
import { skillTarget } from "../packet/target.ts";
import {
  isValidSkillName,
  readRecordTree,
  type Entry,
  type EvalRecord,
} from "../record/evalrecord.ts";
import { EVALS_RECORD_PATH } from "../repo/eval-paths.ts";
import { glob, type Tree } from "../repo/tree.ts";

interface StampChange {
  path: string;
  from?: string;
  to: string;
  note?: string;
}

export interface StampReport {
  reset: StampChange[];
  changed: StampChange[];
  notComparable: string;
}

function causeMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function entry(record: EvalRecord, name: string): Entry | undefined {
  return Object.hasOwn(record.skills, name) ? record.skills[name] : undefined;
}

function fileExists(tree: Tree, path: string): boolean {
  try {
    tree.stat(path);
    return true;
  } catch (error) {
    if (isNotExist(error)) return false;
    throw error;
  }
}

function collectFixedOids(
  tree: RevisionTree,
  skill: string,
  out: Set<string>,
): void {
  const addFile = (rel: string) => {
    const oid = tree.oidOf(rel);
    if (oid !== undefined) out.add(oid);
  };
  const membership = digestMembership(skill);
  for (const rel of membership.files) addFile(rel);
  addFile(subjectInputPath(membership.files[1]));
  const subject = skillTarget(skill);
  if (subject.owns(subject.runner)) addFile(subject.runner);
  for (const dir of membership.directories) {
    let kind: string;
    try {
      kind = tree.lstat(dir).kind;
    } catch {
      continue;
    }
    if (kind === "file") {
      addFile(dir);
      continue;
    }
    if (kind !== "dir") continue;
    const visit = (current: string) => {
      for (const child of tree.readDir(current)) {
        if (child.name.toLowerCase() === ".git") continue;
        const rel = `${current}/${child.name}`;
        if (child.kind === "dir") visit(rel);
        else if (child.kind === "file") addFile(rel);
      }
    };
    visit(dir);
  }
}

function collectPendingGuidanceOids(
  tree: RevisionTree,
  skill: string,
  cache: ReadonlyMap<string, Buffer>,
  out: Set<string>,
): void {
  if (!isValidSkillName(skill)) return;
  const subject = skillTarget(skill);
  try {
    for (const item of configurationGuidance(subject, 2, "with_skill")) {
      if (!item.owned) continue;
      let kind: string;
      try {
        kind = tree.lstat(item.rel).kind;
      } catch {
        continue;
      }
      if (kind !== "file") continue;
      const oid = tree.oidOf(item.rel);
      if (oid === undefined) continue;
      const cached = cache.get(oid);
      if (cached !== undefined) {
        item.expand(cached);
      } else {
        out.add(oid);
      }
    }
  } catch {
    // Unsafe/reserved guidance is reported identically during per-skill digesting.
  }
}

function isRevisionTree(tree: Tree): tree is RevisionTree {
  return (
    "oidOf" in tree &&
    typeof (tree as Partial<RevisionTree>).oidOf === "function"
  );
}

function compareStampsInternal(
  base: Tree,
  head: Tree,
  sharedBatch?: {
    cache: Map<string, Buffer>;
    fetch(oids: Iterable<string>): void;
  },
): StampReport {
  const report: StampReport = {
    reset: [],
    changed: [],
    notComparable: "",
  };
  if (sharedBatch && isRevisionTree(base) && isRevisionTree(head)) {
    const recordOids: string[] = [];
    const baseRecordOid = base.oidOf(EVALS_RECORD_PATH);
    const headRecordOid = head.oidOf(EVALS_RECORD_PATH);
    if (baseRecordOid !== undefined) recordOids.push(baseRecordOid);
    if (headRecordOid !== undefined) recordOids.push(headRecordOid);
    if (recordOids.length > 0) {
      try {
        sharedBatch.fetch(recordOids);
      } catch {
        // Let readRecordTree surface side-specific errors in exact order.
      }
    }
  }
  const records: EvalRecord[] = [];
  for (const [side, tree] of [
    ["base", base],
    ["head", head],
  ] as const) {
    try {
      records.push(readRecordTree(tree));
    } catch (error) {
      if (isNotExist(error)) {
        report.notComparable = `not comparable: ${side} predates ${EVALS_RECORD_PATH}; merge or rebase main`;
        return report;
      }
      throw new Error(`${side}: ${causeMessage(error)}`, { cause: error });
    }
  }
  const skillPaths = sortBytes(glob(head, "skills/*/SKILL.md"));

  // Pre-batch all candidate skills' fixed blobs across both revisions in one
  // cat-file call, then resolve any newly discovered referenced blobs in a
  // second batch call.
  if (sharedBatch && isRevisionTree(base) && isRevisionTree(head)) {
    const candidates: string[] = [];
    for (const rel of skillPaths) {
      const name = rel.slice("skills/".length, -"/SKILL.md".length);
      let baseRegular = false;
      try {
        baseRegular = base.lstat(rel).kind === "file";
      } catch {
        baseRegular = false;
      }
      if (!baseRegular) continue;
      const from = entry(records[0]!, name)?.status ?? "";
      const to = entry(records[1]!, name)?.status ?? "";
      if (from === "not-run" && to === "not-run") candidates.push(name);
    }
    if (candidates.length > 0) {
      const fixedOids = new Set<string>();
      for (const name of candidates) {
        if (!isValidSkillName(name)) continue;
        collectFixedOids(head, name, fixedOids);
        collectFixedOids(base, name, fixedOids);
      }
      try {
        sharedBatch.fetch(fixedOids);
        for (let round = 0; round < 2; round++) {
          const refOids = new Set<string>();
          for (const name of candidates) {
            collectPendingGuidanceOids(head, name, sharedBatch.cache, refOids);
            collectPendingGuidanceOids(base, name, sharedBatch.cache, refOids);
          }
          if (refOids.size === 0) break;
          sharedBatch.fetch(refOids);
        }
      } catch {
        // Fall through to per-skill computeDigest so error ordering stays exact.
      }
    }
  }

  for (const path of skillPaths) {
    const name = path.slice("skills/".length, -"/SKILL.md".length);
    const existed = fileExists(base, path);
    const beforeEntry = existed ? entry(records[0]!, name) : undefined;
    const afterEntry = entry(records[1]!, name);
    const from = beforeEntry?.status ?? "";
    const to = afterEntry?.status ?? "";
    if (from === "passing" && (to === "not-run" || to === "needs-revision")) {
      report.reset.push({ path, from, to });
      continue;
    }
    if (to !== "not-run") continue;
    if (!existed) {
      report.changed.push({ path, to });
      continue;
    }
    if (from !== "not-run") continue;
    let after: string;
    try {
      after = computeDigest(head, name);
    } catch (error) {
      throw new Error(`${path}: digest at head: ${causeMessage(error)}`, {
        cause: error,
      });
    }
    let before: string;
    try {
      before = computeDigest(base, name);
    } catch (error) {
      if (isNotExist(error) && error instanceof FilesystemError) {
        report.changed.push({
          path,
          from,
          to,
          note: `${error.path} missing at the merge base`,
        });
        continue;
      }
      throw new Error(`${path}: digest at base: ${causeMessage(error)}`, {
        cause: error,
      });
    }
    if (before !== after) report.changed.push({ path, from, to });
  }
  return report;
}

export function compareStamps(base: Tree, head: Tree): StampReport {
  return compareStampsInternal(base, head);
}

export function stampReportBetween(
  root: string,
  base: string,
  head: string,
): { from: string; to: string; report: StampReport } {
  const to = resolve(root, head);
  const from = mergeBase(root, resolve(root, base), to);
  const sharedBlobs = new Map<string, Buffer>();
  const baseTree = revisionTree(root, from, undefined, sharedBlobs);
  const headTree = revisionTree(root, to, undefined, sharedBlobs);
  return {
    from,
    to,
    report: compareStampsInternal(baseTree, headTree, {
      cache: sharedBlobs,
      fetch: (oids) => prefetchOids(root, oids, sharedBlobs),
    }),
  };
}
