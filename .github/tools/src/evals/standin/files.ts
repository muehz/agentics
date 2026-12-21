/** Applies case data inside the same isolated repository as the workspace shell. */
import { spawnSync } from "node:child_process";
import type { DispatchFile } from "./script.ts";

// The image has Node but no engine checkout. Keep the program constant and
// pass bank data only through stdin, never through a shell or source text.
export const fileProgram = String.raw`
const fs = require("node:fs");
const crypto = require("node:crypto");
const files = JSON.parse(fs.readFileSync(0, "utf8"));
for (const {path, beforeSha256} of files) {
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
  if (beforeSha256 === undefined) {
    fs.writeFileSync(path, content, {flag:"wx"});
  } else {
    // Replace the directory entry without writing through a hard link.
    const temp = path + "." + crypto.randomUUID();
    fs.writeFileSync(temp, content, {flag:"wx",mode:fs.lstatSync(path).mode & 0o777});
    fs.renameSync(temp,path);
  }
}
`;

/** Wait for the files to be visible before the subject gets its result. */
export function applyFiles(container: string, files: DispatchFile[]): boolean {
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
    { input: JSON.stringify(files), timeout: 20000, windowsHide: true },
  );
  return run.status === 0 && !run.error;
}
