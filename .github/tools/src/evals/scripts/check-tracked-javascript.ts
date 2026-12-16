import { spawnSync } from "node:child_process";
import path from "node:path";

const targetDir = process.argv[2];
const cwd = targetDir === undefined ? process.cwd() : path.resolve(targetDir);

const tracked = spawnSync(
  "git",
  ["ls-files", "-z", "--cached", "--", "*.js", "*.mjs", "*.cjs"],
  { cwd, encoding: "utf8" },
);

if (tracked.error || tracked.status !== 0) {
  console.error(
    tracked.error?.message ?? (tracked.stderr.trim() || "git ls-files failed"),
  );
  process.exitCode = 1;
} else {
  const isBundledWorkspaceFixtureFile = (file: string): boolean =>
    /^fixtures\/[^/]+\/(?:[^/]+\/)+files\//.test(file);

  const isModuleInternalFixture = (file: string): boolean =>
    !file.startsWith("scripts/") &&
    !file.startsWith("fixtures/") &&
    file.includes("/fixtures/");

  const javascript = tracked.stdout
    .split("\0")
    .filter(
      (file) =>
        file !== "" &&
        !isModuleInternalFixture(file) &&
        !isBundledWorkspaceFixtureFile(file),
    );
  if (javascript.length > 0) {
    console.error(
      "Tracked JavaScript outside module internal fixtures or bundled workspace fixture files must be TypeScript.",
    );
    for (const file of javascript) console.error(JSON.stringify(file));
    process.exitCode = 1;
  }
}
