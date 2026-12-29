import { CANONICAL_PLUGIN_MANIFEST } from "../../plugin-manifests.ts";
import { parseFlags } from "../args.ts";
import { addPublishedTag, git, writeOutputs } from "../github.ts";
import { readFile } from "../files.ts";
import { EXIT_FAILURE, EXIT_USAGE, report, type Run } from "../io.ts";
import { releaseFilesAt, SHIPPED_RECORD } from "../runtime-record.ts";
import {
  FULL_SHA,
  MANIFESTS,
  readBlobsBatch,
  readSnapshotAt,
  STABLE_TAG,
} from "../version.ts";

const PREFIX = "release: resume-check";

function publishedTags(path: string) {
  const contents = readFile(path).toString("utf8");
  let record: unknown;
  try {
    record = JSON.parse(contents);
  } catch {
    throw new Error("--published must contain a complete JSON document");
  }
  if (
    !record ||
    typeof record !== "object" ||
    !("complete" in record) ||
    record.complete !== true
  )
    throw new Error("--published requires complete: true");
  if (!("publishedTags" in record) || !Array.isArray(record.publishedTags))
    throw new Error("--published requires a publishedTags array");
  if (Object.keys(record).length !== 2)
    throw new Error("--published has unexpected fields");
  const tags = new Set<string>();
  for (const tag of record.publishedTags) addPublishedTag(tags, tag);
  // JSON.parse keeps the last occurrence of a repeated member. In this
  // flat schema neither an accepted name nor a tag can contain a colon.
  if (contents.split(":").length !== 3)
    throw new Error("--published has duplicate JSON fields");
  return tags;
}

// Count transitions to the dispatch version before checking the release
// subject. A revert and ordinary restoration would otherwise hide a second
// introduction. Older releases can predate the other provider manifests.
async function introduction(root: string, dispatch: string, tag: string) {
  const history = await git(root, [
    "rev-list",
    "--first-parent",
    "--reverse",
    dispatch,
    "--",
    CANONICAL_PLUGIN_MANIFEST,
  ]);
  const commits = history.split("\n").filter(Boolean);
  const blobs = await readBlobsBatch(
    root,
    commits.map((sha) => `${sha}:${CANONICAL_PLUGIN_MANIFEST}`),
  );
  if (!blobs) throw new Error("unreadable first-parent version history");
  let found: string | undefined;
  let current = false;
  for (const [index, blob] of blobs.entries()) {
    const sha = commits[index]!;
    if (!blob.ok) {
      // A deletion ends a version. An unreadable object cannot establish
      // whether there was an earlier introduction.
      if (
        !blob.missing ||
        (await git(root, [
          "ls-tree",
          "-z",
          sha,
          "--",
          CANONICAL_PLUGIN_MANIFEST,
        ]))
      )
        throw new Error(`unreadable ${CANONICAL_PLUGIN_MANIFEST} at ${sha}`);
      current = false;
      continue;
    }
    let version: unknown;
    try {
      version = JSON.parse(blob.data.toString("utf8"))?.version;
    } catch {
      throw new Error(`invalid JSON in ${CANONICAL_PLUGIN_MANIFEST} at ${sha}`);
    }
    const matches = version === tag.slice(1);
    if (matches && !current) {
      if (found)
        throw new Error(`ambiguous first-parent introductions of ${tag}`);
      found = sha;
    }
    current = matches;
  }
  if (!found || !current)
    throw new Error(`no first-parent introduction of ${tag}`);
  return found;
}

async function candidate(
  root: string,
  dispatch: string,
  tag: string,
  subject: string,
) {
  if (
    (await git(root, ["rev-parse", "--is-shallow-repository"])).trim() !==
    "false"
  )
    throw new Error("incomplete first-parent history in shallow checkout");

  const sha = await introduction(root, dispatch, tag);
  // Read the actual parent outside the path-limited history.
  const details = await git(root, ["log", "-1", "--format=%P%x00%s", sha]);
  const [parent, title] = details.split("\0");
  if (!parent || !FULL_SHA.test(parent))
    throw new Error(
      `${tag} first-parent introduction must have exactly one parent`,
    );
  if (title?.trim() !== subject)
    throw new Error(
      `${tag} first-parent introduction lacks the expected release subject`,
    );
  if ("v" + (await readSnapshotAt(root, sha)).raw !== tag)
    throw new Error(`${sha} version does not match release subject ${tag}`);
  if ("v" + (await readSnapshotAt(root, parent)).raw === tag)
    throw new Error(`${sha} did not introduce ${tag}`);

  const [original] = await releaseFilesAt(root, sha, [SHIPPED_RECORD]);
  if (sha !== dispatch) {
    const [current] = await releaseFilesAt(root, dispatch, [SHIPPED_RECORD]);
    if (!original!.data.equals(current!.data))
      throw new Error(`${SHIPPED_RECORD}: dispatch blob differs from ${sha}`);
  }
  // A conflicting tag can be outside the merged history used for warnings.
  const tagged = (await git(root, ["tag", "--list", tag])).trim() !== "";
  if (tagged) {
    const target = await git(root, [
      "rev-parse",
      "--verify",
      `refs/tags/${tag}^{commit}`,
    ]);
    if (target.trim() !== sha)
      throw new Error(`${tag} does not point at ${sha}`);
  }
  const repair =
    tagged &&
    sha !== dispatch &&
    (await matchingRepair(root, sha, dispatch, tag));
  return { sha, parent, repair };
}

const launchers = ["bin/agx", "hooks/run-hook.cmd"];
const protectedPaths = [
  ...MANIFESTS.map(({ path }) => path),
  SHIPPED_RECORD,
  "hooks.json",
  "hooks/hooks.claude.json",
  "hooks/hooks.copilot.json",
  "hooks/hooks.codex.json",
  "hooks/fetch-hook.ps1",
  ...launchers,
];

// A squash is a single-parent commit. Read its first line literally, since
// Git's %s joins the entire first paragraph into a single subject.
async function matchingRepair(
  root: string,
  target: string,
  dispatch: string,
  tag: string,
) {
  const prefix = "fix(release): recover " + tag + " ";
  const history = await git(root, [
    "log",
    "--first-parent",
    "--no-merges",
    "-z",
    "--format=%H%x00%B",
    target + ".." + dispatch,
    "--",
  ]);
  const fields = history.split("\0");
  let matched = false;
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const title = fields[i + 1]!.split("\n", 1)[0]!;
    if (!title.startsWith(prefix) || !title.slice(prefix.length).trim())
      continue;
    const repair = fields[i]!;
    // Recheck every matching squash against the failed target, its base and
    // the dispatch so earlier or later edits cannot hide a protected change.
    const snapshots = await Promise.all(
      [target, repair + "^", repair, dispatch].map(async (revision) =>
        (
          await git(root, ["ls-tree", "-z", revision, "--", ...protectedPaths])
        ).split("\0"),
      ),
    );
    for (const path of protectedPaths) {
      const mode = launchers.includes(path) ? "100755" : "100644";
      const [base, ...others] = snapshots.map((lines) =>
        lines.find((line) => line.endsWith("\t" + path)),
      );
      if (
        !base?.startsWith(mode + " blob ") ||
        others.some((line) => line !== base)
      )
        throw new Error(path + ": protected repair file changed");
    }
    matched = true;
  }
  return matched;
}

/**
 * Select a read-only candidate. Repair requests canonical evidence, never
 * analysis on its own. The evidence reader also uses this local history
 * check, so discovery and verification belong to the calling workflow.
 */
export const run: Run = async (argv, io, env) => {
  const values = parseFlags(argv, ["checkout", "sha", "published"], io, PREFIX);
  const checkout = values?.checkout;
  const sha = values?.sha;
  const published = values?.published;
  if (!checkout || !sha || !published) {
    return report(
      io,
      PREFIX,
      "--checkout, --sha, and --published are required",
      EXIT_USAGE,
    );
  }
  if (!FULL_SHA.test(sha)) {
    return report(
      io,
      PREFIX,
      `--sha must be 40 lowercase hexadecimal characters, not ${sha}`,
      EXIT_USAGE,
    );
  }

  try {
    const publishedSet = publishedTags(published);
    const tip = await git(checkout, ["log", "-1", "--format=%H%x00%s", sha]);
    const [commit, title] = tip.split("\0");
    if (commit !== sha) throw new Error(`${sha} is not a commit`);
    const tag = "v" + (await readSnapshotAt(checkout, sha)).raw;
    const subject = `chore(release): ${tag} [skip ci]`;
    const resume = publishedSet.has(tag)
      ? undefined
      : await candidate(checkout, sha, tag, subject);
    const mode = resume
      ? resume.repair
        ? "repair"
        : "resume"
      : title?.trim() === subject
        ? "released"
        : "analyze";

    const merged = await git(checkout, [
      "tag",
      "--merged",
      sha,
      "--list",
      "v*",
    ]);
    const stranded = merged
      .split(/\s+/)
      .filter(
        (name) =>
          name !== tag && STABLE_TAG.test(name) && !publishedSet.has(name),
      )
      .sort();
    for (const name of stranded) {
      io.stderr.write(
        `::warning::${name} has no published release; settle it by hand\n`,
      );
    }

    writeOutputs(
      {
        mode,
        resume_tag: resume ? tag : "",
        resume_sha: resume?.sha ?? "",
        resume_parent: resume?.parent ?? "",
      },
      env,
    );
  } catch (error) {
    return report(io, PREFIX, (error as Error).message, EXIT_FAILURE);
  }
  return 0;
};
