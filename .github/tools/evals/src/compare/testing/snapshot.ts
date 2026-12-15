import { darwinToolchain } from "../snapshot-darwin.ts";

// Do not probe-and-skip: a broken qualified backend must fail its tests. On macOS
// the backend needs the developer tools to build its helper, so only their
// absence skips; a helper that fails to build or run with the tools present fails.
export const snapshotSkip: false | string =
  process.platform === "darwin"
    ? darwinToolchain()
      ? false
      : "macOS snapshots need the Xcode command-line tools"
    : ["linux", "win32"].includes(process.platform)
      ? false
      : "no qualified snapshot backend on this platform";
