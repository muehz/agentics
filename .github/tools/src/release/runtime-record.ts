// The release writer promotes the reviewed Git blob verbatim. Neither the
// checkout's line endings nor a local build can supply the shipped bytes.
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HOOK_BINARIES } from "./assets.ts";
import { fileErrorOf } from "./files.ts";
import { git, gitBuffer } from "./github.ts";

/** Reviewed digests of the runtimes built from source. */
export const BUILD_RECORD = "hooks/BUILD-SHA256SUMS";
/** Runtime digests shipped with the plugin version. */
export const SHIPPED_RECORD = "hooks/SHA256SUMS";

function checkRecord(path: string, data: Buffer): void {
  // latin1 maps each byte to a distinct character, including a possible BOM.
  const lines = data.toString("latin1").split("\n");
  if (
    lines.pop() !== "" ||
    lines.length !== HOOK_BINARIES.length ||
    HOOK_BINARIES.some((name, i) => {
      const line = lines[i]!;
      return !/^[0-9a-f]{64}/u.test(line) || line.slice(64) !== `  bin/${name}`;
    })
  ) {
    throw new Error(`${path}: expected the canonical runtime checksum roster`);
  }
}

// Disable replacement objects and lazy fetching even in a partial checkout.
function localGit() {
  return {
    env: {
      ...process.env,
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_NO_LAZY_FETCH: "1",
    },
  };
}

/** Read regular release inputs from one tree and validate any runtime records. */
export async function releaseFilesAt(
  root: string,
  revision: string,
  paths: readonly string[],
) {
  const options = localGit();
  const listing = await git(
    root,
    ["ls-tree", "-z", revision, "--", ...paths],
    options,
  );
  const entries = listing.split("\0");
  return Promise.all(
    paths.map(async (path) => {
      const entry = entries.find(
        (line) => line.slice(line.indexOf("\t") + 1) === path,
      );
      if (!entry) throw new Error(`${path}: missing from ${revision}`);
      const match = /^100644 blob ([0-9a-f]+)\t/u.exec(entry);
      if (!match)
        throw new Error(`${path}: expected regular mode 100644 in ${revision}`);
      const oid = match[1]!;
      const data = await gitBuffer(root, ["cat-file", "blob", oid], options);
      if (path === BUILD_RECORD || path === SHIPPED_RECORD)
        checkRecord(path, data);
      return { path, data };
    }),
  );
}

// Git can ignore executable bits or normalize content. Check the actual
// destination, including each directory the write would traverse.
function checkWorktree(root: string, path: string, data: Buffer): void {
  const destination = join(root, path);
  let file = root;
  for (const part of path.split("/")) {
    file = join(file, part);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) throw new Error(`${path}: missing from worktree`);
    if (file !== destination) {
      if (!stat.isDirectory())
        throw new Error(`${path}: ${part} is a symlink or non-directory`);
      continue;
    }
    if (!stat.isFile()) throw new Error(`${path}: expected a regular file`);
    if (stat.nlink !== 1)
      throw new Error(`${path}: worktree file has hard links`);
    if (stat.mode & 0o111)
      throw new Error(`${path}: worktree file is executable`);
  }
  let bytes: Buffer;
  try {
    bytes = readFileSync(file);
  } catch (error) {
    throw fileErrorOf(error, path);
  }
  if (!bytes.equals(data))
    throw new Error(`${path}: worktree differs from HEAD`);
}

/** Require the index and working files to match the reviewed parent before promotion. */
export async function reviewedInputs(
  root: string,
  manifests: readonly string[],
) {
  const paths = [...manifests, BUILD_RECORD, SHIPPED_RECORD];
  const options = localGit();
  const parent = (
    await git(root, ["rev-parse", "--verify", "HEAD^{commit}"], options)
  ).trim();
  const files = await releaseFilesAt(root, parent, paths);
  // The git plugin commits the entire index. An unrelated staged edit would
  // travel with the release even though it is absent from the assets list.
  const staged = await git(
    root,
    [
      "diff-index",
      "--cached",
      "--name-only",
      "--no-renames",
      "--ignore-submodules=none",
      "-z",
      parent,
      "--",
    ],
    options,
  );
  if (staged)
    throw new Error(
      `${JSON.stringify(staged.split("\0")[0])}: index differs from HEAD`,
    );

  // Only H entries participate normally in the plugin's modified-file scan.
  // S (skip-worktree) and lowercase (assume-unchanged) can hide a rewrite.
  const index = await git(
    root,
    ["ls-files", "-v", "-z", "--", ...paths],
    options,
  );
  const tracked = new Set(index.split("\0"));
  const inputs = new Map<string, Buffer>();
  for (const { path, data } of files) {
    if (!tracked.has(`H ${path}`)) {
      throw new Error(`${path}: expected an ordinary tracked index entry`);
    }
    checkWorktree(root, path, data);
    inputs.set(path, data);
  }
  return inputs;
}
