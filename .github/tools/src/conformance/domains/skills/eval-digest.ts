/** Recomputes passing evaluation digests using only the audited checkout. */
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import type { Failure } from "../../check.ts";
import { RepoFileError, repoFileErrorOf } from "../../repo-file-error.ts";
import { crlfToLf, oneLine } from "../../text.ts";
import type { checkEvalRecord } from "./eval-record.ts";
import {
  auditFileError,
  checkedRepoPath,
  isFileErrorOfKind,
  walkDir,
} from "./files.ts";

function referenceFiles(root: string, base: string): string[] {
  let dir: string;
  try {
    dir = checkedRepoPath(root, base);
  } catch (error) {
    if (isFileErrorOfKind(error, "missing")) return [];
    throw error;
  }
  const files: string[] = [];
  walkDir(
    dir,
    (inner, entry) => {
      const rel = inner === "." ? base : `${base}/${inner}`;
      if (entry.isSymlink) throw new RepoFileError("symlink", rel);
      if (!entry.isDirectory) files.push(rel);
    },
    base,
  );
  return files;
}

function inputBytes(root: string, rel: string): Buffer {
  const full = checkedRepoPath(root, rel);
  try {
    if (!lstatSync(full).isFile()) throw new RepoFileError("not-a-file", rel);
    // Latin-1 maps each byte to one code unit, preserving binary references during CRLF normalization.
    return Buffer.from(crlfToLf(readFileSync(full, "latin1")), "latin1");
  } catch (error) {
    throw repoFileErrorOf(error, rel);
  }
}

/** Hashes the full skill, recursive references and pinned bank in UTF-8 path byte order. */
export function computeEvalDigest(root: string, name: string): string {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name))
    throw new Error("invalid skill name");
  const skill = `skills/${name}`;
  const files = [
    `${skill}/SKILL.md`,
    `evals/skills/${name}.md`,
    ...referenceFiles(root, `${skill}/references`),
  ];
  const hash = createHash("sha256");
  for (const rel of files.sort((a, b) =>
    Buffer.compare(Buffer.from(a), Buffer.from(b)),
  )) {
    const bytes = inputBytes(root, rel);
    hash.update(`${Buffer.byteLength(rel)}:${rel}${bytes.length}:`);
    hash.update(bytes);
  }
  return hash.digest("hex");
}

/** Reports missing or stale passing claims. Digests for all other statuses are historical. */
export function checkEvalDigests(
  root: string,
  entries: ReturnType<typeof checkEvalRecord>["entries"],
): Failure[] {
  const failures: Failure[] = [];
  for (const [name, { status, digest }] of entries) {
    if (status !== "passing") continue;
    let problem: string;
    if (!digest)
      problem =
        "passing requires eval-digest: <64 lowercase hex>; re-evaluate or set not-run";
    else {
      try {
        if (computeEvalDigest(root, name) === digest) continue;
        problem =
          "passing evaluation does not match current content; re-evaluate or set not-run";
      } catch (error) {
        if (!(error instanceof RepoFileError)) throw error;
        // A linked required bank stops the audit. Linked references invalidate only their skill's claim.
        if (error.kind === "symlink" && error.path.startsWith("evals/"))
          throw auditFileError("reading", `evals/skills/${name}.md`, error);
        problem = `cannot verify passing evaluation: ${oneLine(error.message)}`;
      }
    }
    failures.push({
      rule: "eval-digest",
      path: "evals/skills.yaml",
      message: `skills.${name}: ${problem}`,
    });
  }
  return failures;
}
