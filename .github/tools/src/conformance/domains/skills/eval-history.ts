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

function verifiedHead(
  root: string,
  base: string,
  expectedHead?: string,
): string {
  if (
    !/^[0-9a-f]{40}$/.test(base) ||
    git(root, "base commit", "cat-file", "-t", base).trim() !== "commit"
  )
    throw new Error("eval history: cannot read base commit");
  const head = git(
    root,
    "HEAD",
    "rev-parse",
    "--verify",
    "HEAD^{commit}",
  ).trim();
  if (expectedHead !== undefined) {
    if (head !== expectedHead)
      throw new Error("eval history: HEAD does not match the tested merge");
    // Shallow checkout boundaries can hide parents from revision traversal.
    const commit = git(root, "tested commit", "cat-file", "commit", head);
    const parents = commit
      .split("\n\n", 1)[0]!
      .split("\n")
      .filter((line) => line.startsWith("parent "));
    if (parents.length !== 2)
      throw new Error("eval history: expected a two-parent merge");
    if (parents[0] !== `parent ${base}`)
      throw new Error("eval history: first parent does not match the base");
  }
  return head;
}

/**
 * Reports each new exception in HEAD relative to a full base commit ID.
 * Supplying the PR merge ID also requires that exact checkout and first parent.
 * Unavailable history or inconsistent identities throw an audit error.
 */
export function checkEvalHistory(
  root: string,
  base: string,
  expectedHead?: string,
): Failure[] {
  const head = verifiedHead(root, base, expectedHead);
  const before = companions(root, base, "base");
  const failures: Failure[] = [];
  for (const [path, rows] of companions(root, head, "tested")) {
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
