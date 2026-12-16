import * as path from "node:path";

import {
  noopSink,
  openProgress,
  type ProgressContext,
  type ProgressSink,
} from "./sink.ts";

/** What the report line says when the target overlaps one of the run's directories. */
export const overlapMessage =
  "file is one of the run's directories, inside one, or above one";

/** The path operations the check uses; a test seam for the other platform. */
export type PathOps = Pick<
  typeof path,
  "resolve" | "relative" | "isAbsolute" | "sep"
>;

// True when `child` is `parent` itself or lies below it. `relative` compares
// win32 paths without regard to case, as the file system does.
function within(parent: string, child: string, ops: PathOps): boolean {
  const rel = ops.relative(parent, child);
  if (rel === "") return true;
  if (ops.isAbsolute(rel)) return false;
  return rel !== ".." && !rel.startsWith(".." + ops.sep);
}

/**
 * Reports whether a progress target shares a path with `directory`: it is the
 * directory, lies inside it, or is one of its parents. Opening such a target
 * can create or append to a file the run itself creates, checks, or reads, so
 * it would change the run. No target and `-` (stderr) never overlap.
 */
export function overlapsOutput(
  target: string,
  cwd: string,
  directory: string,
  ops: PathOps = path,
): boolean {
  if (target === "" || target === "-" || directory === "") return false;
  const file = ops.resolve(cwd, target);
  const dir = ops.resolve(cwd, directory);
  return within(dir, file, ops) || within(file, dir, ops);
}

/**
 * Joins `root` onto the repository-relative, slash-separated `directories` a
 * cycle walks while it digests a skill, after the stream has opened. The
 * caller supplies them from the digest membership's walked directories. They
 * mirror the walked entries of the content digest; a file the stream created
 * there would change the recorded digest.
 */
export function digestDirectories(
  root: string,
  directories: readonly string[],
): string[] {
  return directories.map((directory) =>
    path.join(root, ...directory.split("/")),
  );
}

/**
 * Opens the progress stream unless its target overlaps one of the verb's
 * output or input directories. An overlapping target is never opened: the verb writes
 * the one report line `evals <verb>: progress: <message>` and streams nothing,
 * so the run is the same as without the flag.
 */
export function openProgressOutside(
  target: string,
  context: ProgressContext,
  directories: readonly string[],
  open: typeof openProgress = openProgress,
): ProgressSink {
  if (directories.some((dir) => overlapsOutput(target, context.cwd, dir))) {
    try {
      context.stderr.write(
        `evals ${context.verb}: progress: ${overlapMessage}\n`,
      );
    } catch {
      // The report itself must never change the run.
    }
    return noopSink;
  }
  return open(target, context);
}
