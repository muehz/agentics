#!/usr/bin/env node
// Codex setup command on macOS, Linux, and Windows:
// node .github/tools/src/scripts/setup-worktree.ts
// Requires Node/npm, Git (Git for Windows on Windows), and Go on PATH.
// Plugin installs are machine-wide; run the maintainer CLI (node .github/tools/src/plugin/cli.ts) separately to select a checkout.
import { setupWorktree } from "./setup-worktree-steps.ts";

process.exitCode = setupWorktree();
