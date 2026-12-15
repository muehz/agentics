import { spawnSync } from "node:child_process";

const tracked = spawnSync(
  "git",
  ["ls-files", "-z", "--cached", "--", "*.js", "*.mjs", "*.cjs"],
  { encoding: "utf8" },
);

if (tracked.error || tracked.status !== 0) {
  console.error(
    tracked.error?.message ?? (tracked.stderr.trim() || "git ls-files failed"),
  );
  process.exitCode = 1;
} else {
  const isBundledWorkspaceFixtureFile = (file: string): boolean =>
    /^fixtures\/[^/]+\/(?:[^/]+\/)+files\//.test(file);

  const javascript = tracked.stdout
    .split("\0")
    .filter(
      (file) =>
        file !== "" &&
        !(file.startsWith("src/") && file.includes("/fixtures/")) &&
        !isBundledWorkspaceFixtureFile(file),
    );
  if (javascript.length > 0) {
    console.error(
      "Tracked JavaScript outside internal fixtures under src or bundled workspace fixture files must be TypeScript.",
    );
    for (const file of javascript) console.error(JSON.stringify(file));
    process.exitCode = 1;
  }
}
