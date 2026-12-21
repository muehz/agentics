/** Applies case data inside the same isolated repository as the workspace shell. */
import { spawnSync } from "node:child_process";
import type { DispatchFile } from "./script.ts";

// The image has Node but no engine checkout. Keep the program constant and
// pass bank data only through stdin, never through a shell or source text.
export const fileProgram = String.raw`
const fs = require("node:fs");
const crypto = require("node:crypto");
const paths = require("node:path");
const files = JSON.parse(fs.readFileSync(0, "utf8"));
let current;
try {
  for (const {path, beforeSha256} of files) {
    current = path;
    let parent = ".";
    for (const part of path.split("/").slice(0,-1)) {
      parent += "/" + part;
      if (!fs.lstatSync(parent).isDirectory()) throw Error("invalid parent");
    }
    const info = fs.lstatSync(path, {throwIfNoEntry:false});
    if (beforeSha256 === undefined) {
      if (info) throw Error("file already exists");
    } else if (!info?.isFile() || info.size > 1048576 ||
        crypto.createHash("sha256").update(fs.readFileSync(path)).digest("hex") !== beforeSha256) {
      throw Error("file does not match beforeSha256");
    }
  }
  for (const {path, content, beforeSha256} of files) {
    current = path;
    if (beforeSha256 === undefined) {
      fs.writeFileSync(path, content, {flag:"wx"});
    } else {
      // Replace the directory entry without writing through a hard link.
      const temp = paths.join(paths.dirname(path), "." + crypto.randomUUID());
      fs.writeFileSync(temp, content, {flag:"wx",mode:fs.lstatSync(path).mode & 0o777});
      fs.renameSync(temp,path);
    }
  }
} catch (error) {
  console.error("dispatch: " + current + ": " + (error.code || error.message));
  process.exitCode = 1;
}
`;

/** Wait for the writes and return a bounded failure diagnostic, or undefined on success. */
export function applyFiles(
  container: string,
  files: DispatchFile[],
): string | undefined {
  const run = spawnSync(
    "docker",
    [
      "exec",
      "-i",
      container,
      "timeout",
      "15",
      "node",
      "--input-type=commonjs",
      "-e",
      fileProgram,
    ],
    {
      input: JSON.stringify(files),
      encoding: "utf8",
      timeout: 20000,
      windowsHide: true,
    },
  );
  if (run.error)
    return (
      "docker exec: " +
      ((run.error as NodeJS.ErrnoException).code ?? "launch failed")
    );
  if (run.status === 0) return undefined;
  // Keep arbitrary Docker and runtime output out of the tool response.
  const detail =
    /^dispatch: ([a-zA-Z0-9_./-]{1,240}: (?:[A-Z0-9_]{1,40}|invalid parent|file already exists|file does not match beforeSha256))\r?$/m.exec(
      run.stderr,
    );
  if (detail) return detail[1];
  if (run.status === 124) return "container write timed out";
  if (
    /executable file not found|no such file or directory/i.test(run.stderr) &&
    /"timeout"/.test(run.stderr)
  )
    return "timeout unavailable";
  if (run.status === 127 && /node/.test(run.stderr)) return "node unavailable";
  return "docker exec failed (exit " + run.status + ")";
}
