import { computeDigest } from "../digest/digest.ts";
import { FilesystemError, isNotExist } from "../platform/fs-error.ts";
import { compareBytes, sortBytes } from "../encoding/text.ts";
import { revisionTree, mergeBase, resolve } from "../gittree/tree.ts";
import {
  entryGradingMethod,
  readRecordTree,
  type Entry,
  type EvalRecord,
} from "../record/evalrecord.ts";
import { EVALS_RECORD_PATH } from "../repo/eval-paths.ts";
import { glob, type Tree } from "../repo/tree.ts";
import type { GradingMethod } from "../results/comparison.ts";

export interface StampChange {
  path: string;
  from?: string;
  to: string;
  note?: string;
}

export interface StampReport {
  reset: StampChange[];
  changed: StampChange[];
  methodChanges: {
    skill: string;
    base: GradingMethod;
    head: GradingMethod;
  }[];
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

export function compareStamps(base: Tree, head: Tree): StampReport {
  const report: StampReport = {
    reset: [],
    changed: [],
    methodChanges: [],
    notComparable: "",
  };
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
  for (const path of sortBytes(glob(head, "skills/*/SKILL.md"))) {
    const name = path.slice("skills/".length, -"/SKILL.md".length);
    const existed = fileExists(base, path);
    const beforeEntry = existed ? entry(records[0]!, name) : undefined;
    const afterEntry = entry(records[1]!, name);
    const from = beforeEntry?.status ?? "";
    const to = afterEntry?.status ?? "";
    const baseMethod = beforeEntry && entryGradingMethod(beforeEntry);
    const headMethod = afterEntry && entryGradingMethod(afterEntry);
    if (baseMethod && headMethod && baseMethod !== headMethod)
      report.methodChanges.push({
        skill: name,
        base: baseMethod,
        head: headMethod,
      });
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
  report.methodChanges.sort((a, b) => compareBytes(a.skill, b.skill));
  return report;
}

export function stampReportBetween(
  root: string,
  base: string,
  head: string,
): { from: string; to: string; report: StampReport } {
  const to = resolve(root, head);
  const from = mergeBase(root, resolve(root, base), to);
  const baseTree = revisionTree(root, from);
  const headTree = revisionTree(root, to);
  return { from, to, report: compareStamps(baseTree, headTree) };
}
