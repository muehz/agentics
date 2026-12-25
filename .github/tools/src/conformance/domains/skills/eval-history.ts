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

/** Lists `(path -> blob oid)` for companion `.tolerated.tsv` files in `id`, validating every entry's mode and path. */
function companionOids(
  root: string,
  id: string,
  role: string,
): Map<string, string> {
  const listing = git(
    root,
    `${role} tree`,
    "ls-tree",
    "-z",
    id,
    "--",
    ".github/evals/skills/",
  );
  const oids = new Map<string, string>();
  for (const entry of listing.split("\0")) {
    if (!entry.endsWith(".tolerated.tsv")) continue;
    const match =
      /^100(?:644|755) blob ([0-9a-f]{40})\t(\.github\/evals\/skills\/[^/]+)$/.exec(
        entry,
      );
    if (!match)
      throw new Error(`eval history: invalid ${role} companion entry`);
    oids.set(match[2]!, match[1]!);
  }
  return oids;
}

type BlobRequest = { oid: string; role: string; path: string };

/** Fetches all distinct requested blob OIDs in a single binary-safe `git cat-file --batch` invocation. */
function readBlobsBatch(
  root: string,
  requests: readonly BlobRequest[],
): Map<string, string> {
  const unique: BlobRequest[] = [];
  const seen = new Set<string>();
  for (const req of requests) {
    if (seen.has(req.oid)) continue;
    seen.add(req.oid);
    unique.push(req);
  }
  const contents = new Map<string, string>();
  if (unique.length === 0) return contents;

  const result = spawnSync(
    "git",
    [
      "--git-dir=.git",
      "--no-replace-objects",
      "--no-lazy-fetch",
      "cat-file",
      "--batch",
    ],
    {
      cwd: root,
      env: withoutGitLocation(process.env),
      input: unique.map((req) => req.oid).join("\n") + "\n",
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (result.error || result.status !== 0) {
    const first = unique[0]!;
    throw new Error(
      `eval history: cannot read ${first.role} companion ${first.path}`,
    );
  }
  const buf = result.stdout;
  let offset = 0;
  for (const req of unique) {
    const lineEnd = buf.indexOf(0x0a, offset);
    if (lineEnd < 0)
      throw new Error(
        `eval history: cannot read ${req.role} companion ${req.path}`,
      );
    const header = buf.subarray(offset, lineEnd).toString("utf8");
    const match = /^([0-9a-f]{40}) blob (\d+)$/.exec(header);
    if (!match || match[1] !== req.oid)
      throw new Error(
        `eval history: cannot read ${req.role} companion ${req.path}`,
      );
    const size = Number(match[2]);
    const bodyStart = lineEnd + 1;
    const bodyEnd = bodyStart + size;
    if (!Number.isSafeInteger(size) || bodyEnd > buf.length)
      throw new Error(
        `eval history: cannot read ${req.role} companion ${req.path}`,
      );
    contents.set(req.oid, buf.subarray(bodyStart, bodyEnd).toString("utf8"));
    offset = bodyEnd + 1;
  }
  return contents;
}

/** Splits companion TSV text into raw data rows (header dropped, final empty line dropped), preserving every field verbatim. */
function companionRows(text: string): string[] {
  const rows = text.split(/\r?\n/).slice(1);
  if (rows.at(-1) === "") rows.pop();
  return rows;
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
  const beforeOids = companionOids(root, commits.before, "base");
  const headOids = companionOids(root, commits.head, "tested");
  const changed: Array<{
    path: string;
    beforeOid: string | undefined;
    headOid: string;
  }> = [];
  const requests: BlobRequest[] = [];
  for (const [path, headOid] of headOids) {
    const beforeOid = beforeOids.get(path);
    // Identical blob OIDs have identical rows, so no exception was added.
    if (beforeOid === headOid) continue;
    changed.push({ path, beforeOid, headOid });
    if (beforeOid !== undefined)
      requests.push({ oid: beforeOid, role: "base", path });
    requests.push({ oid: headOid, role: "tested", path });
  }
  const blobs = readBlobsBatch(root, requests);
  const failures: Failure[] = [];
  for (const { path, beforeOid, headOid } of changed) {
    const remaining = new Map<string, number>();
    const beforeRows =
      beforeOid !== undefined ? companionRows(blobs.get(beforeOid) ?? "") : [];
    for (const row of beforeRows)
      remaining.set(row, (remaining.get(row) ?? 0) + 1);
    const rows = companionRows(blobs.get(headOid) ?? "");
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
