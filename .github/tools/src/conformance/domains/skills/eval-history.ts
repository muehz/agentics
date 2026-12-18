/** Compares committed bank exceptions independently of snapshot validation. */
import { spawnSync } from "node:child_process";
import type { Failure } from "../../check.ts";
import { withoutGitLocation } from "../../checkout-walk.ts";

function git(root: string, action: string, ...args: string[]): string {
  const result = spawnSync(
    "git",
    ["--git-dir=.git", "--no-replace-objects", "--no-lazy-fetch", ...args],
    {
      cwd: root,
      env: withoutGitLocation(process.env),
      encoding: "utf8",
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (result.error || result.status !== 0)
    throw new Error(`eval history: cannot read ${action}`);
  return result.stdout;
}

function companions(root: string, id: string, role: string) {
  const listing = git(
    root,
    `${role} tree`,
    "ls-tree",
    "-z",
    id,
    "--",
    ".github/evals/skills/",
  );
  const files = new Map<string, string[]>();
  for (const entry of listing.split("\0")) {
    if (!entry.endsWith(".tolerated.tsv")) continue;
    const match =
      /^100(?:644|755) blob ([0-9a-f]{40})\t(\.github\/evals\/skills\/[^/]+)$/.exec(
        entry,
      );
    if (!match)
      throw new Error(`eval history: invalid ${role} companion entry`);
    const [, oid, path] = match;
    const text = git(
      root,
      `${role} companion ${path}`,
      "cat-file",
      "blob",
      oid!,
    );
    // The snapshot check owns schema validation. Preserve every field verbatim.
    const rows = text.split(/\r?\n/).slice(1);
    if (rows.at(-1) === "") rows.pop();
    files.set(path!, rows);
  }
  return files;
}

function parents(root: string, action: string, id: string): string[] {
  // Read the commit object: shallow checkout boundaries hide parents from revision traversal.
  return git(root, action, "cat-file", "commit", id)
    .split("\n\n", 1)[0]!
    .split("\n")
    .filter((line) => line.startsWith("parent "))
    .map((line) => line.slice("parent ".length));
}

/**
 * Returns the tested merge's first parent once it is tied to the event base. For a PR against main the first parent is
 * the base. For an upper layer of a PR stack the base is the lower PR's head, and the first parent is GitHub's merge of
 * that head, so it must record the base as its second parent. The base object itself is below a depth-2 checkout.
 */
function verifiedFirstParent(root: string, base: string, head: string): string {
  const tested = parents(root, "tested commit", head);
  if (tested.length !== 2)
    throw new Error("eval history: expected a two-parent merge");
  const first = tested[0]!;
  if (first !== base) {
    const lower = parents(root, "first parent", first);
    if (lower.length !== 2 || lower[1] !== base)
      throw new Error("eval history: first parent does not match the base");
  }
  return first;
}

function verifiedCommits(
  root: string,
  base: string,
  expectedHead?: string,
): { head: string; before: string } {
  if (!/^[0-9a-f]{40}$/.test(base))
    throw new Error("eval history: cannot read base commit");
  const head = git(
    root,
    "HEAD",
    "rev-parse",
    "--verify",
    "HEAD^{commit}",
  ).trim();
  let before = base;
  if (expectedHead !== undefined) {
    if (head !== expectedHead)
      throw new Error("eval history: HEAD does not match the tested merge");
    before = verifiedFirstParent(root, base, head);
  }
  if (git(root, "base commit", "cat-file", "-t", before).trim() !== "commit")
    throw new Error("eval history: cannot read base commit");
  return { head, before };
}

/**
 * Reports each new exception in HEAD relative to a full base commit ID.
 * Supplying the PR merge ID also requires that exact checkout, with a first
 * parent that is either the base or a merge of the base as its second parent.
 * The comparison is against that first parent, so a stacked PR answers only
 * for its own layer. Unavailable history or inconsistent identities throw an
 * audit error.
 */
export function checkEvalHistory(
  root: string,
  base: string,
  expectedHead?: string,
): Failure[] {
  const commits = verifiedCommits(root, base, expectedHead);
  const before = companions(root, commits.before, "base");
  const failures: Failure[] = [];
  for (const [path, rows] of companions(root, commits.head, "tested")) {
    const remaining = new Map<string, number>();
    for (const row of before.get(path) ?? [])
      remaining.set(row, (remaining.get(row) ?? 0) + 1);
    for (const [index, row] of rows.entries()) {
      const count = remaining.get(row) ?? 0;
      if (count) remaining.set(row, count - 1);
      else
        failures.push({
          rule: "eval-bank-tolerated-added",
          path,
          message: `tolerated line ${index + 2} adds an exception relative to the base`,
        });
    }
  }
  return failures;
}
