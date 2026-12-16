import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export class SymlinkUnavailable extends Error {
  constructor(cause: unknown) {
    super("file symlink unavailable", { cause });
  }
}

export interface Sandbox {
  root: string;
  write(rel: string, data: string | Uint8Array): void;
  remove(rel: string): void;
  symlink(rel: string, target: string): void;
  read(rel: string): Buffer;
  initGit(): void;
  commitAll(message: string, isoDate: string): void;
  dispose(): void;
}

export function createSandbox(): Sandbox {
  // Snapshot roots must not traverse links; macOS temporary directories do (/var, /tmp).
  const base = mkdtempSync(path.join(realpathSync(tmpdir()), "agentics-eval-"));
  const root = path.join(base, "repo");
  const config = path.join(base, "gitconfig");
  mkdirSync(root);
  writeFileSync(config, "");
  const git = (args: string[], date = "2000-01-01T00:00:00Z") =>
    execFileSync("git", args, {
      cwd: root,
      stdio: "pipe",
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(
            ([key]) => !key.toUpperCase().startsWith("GIT_"),
          ),
        ),
        GIT_CONFIG_GLOBAL: config,
        GIT_CONFIG_SYSTEM: config,
        GIT_AUTHOR_NAME: "Agentics Fixture",
        GIT_AUTHOR_EMAIL: "fixture@example.com",
        GIT_COMMITTER_NAME: "Agentics Fixture",
        GIT_COMMITTER_EMAIL: "fixture@example.com",
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_DATE: date,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_COUNT: "2",
        GIT_CONFIG_KEY_0: "core.autocrlf",
        GIT_CONFIG_VALUE_0: "false",
        GIT_CONFIG_KEY_1: "commit.gpgsign",
        GIT_CONFIG_VALUE_1: "false",
      },
    });
  return {
    root,
    write(rel, data) {
      const file = path.join(root, rel);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, data);
    },
    remove(rel) {
      rmSync(path.join(root, rel), { recursive: true, force: true });
    },
    symlink(rel, target) {
      const file = path.join(root, rel);
      mkdirSync(path.dirname(file), { recursive: true });
      try {
        symlinkSync(target, file, "file");
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (
          code === "EPERM" ||
          code === "EACCES" ||
          code === "ENOSYS" ||
          code === "ENOTSUP"
        )
          throw new SymlinkUnavailable(e);
        throw e;
      }
    },
    read(rel) {
      return readFileSync(path.join(root, rel));
    },
    initGit() {
      git(["init", "--initial-branch=main"]);
    },
    commitAll(message, isoDate) {
      git(["add", "--all"], isoDate);
      git(["commit", "--allow-empty", "-m", message], isoDate);
    },
    dispose() {
      rmSync(base, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    },
  };
}

let symlinkCapability: boolean | undefined;

/** Copy repository inputs into a side without sharing writable files with the caller. */
export function copyRepositoryInputs(
  sandbox: Sandbox,
  repoRoot: string,
  paths: string[],
): void {
  for (const rel of paths) {
    const source = path.join(repoRoot, rel);
    if (!existsSync(source)) continue;
    const destination = path.join(sandbox.root, rel);
    mkdirSync(path.dirname(destination), { recursive: true });
    cpSync(source, destination, { recursive: true, verbatimSymlinks: true });
  }
}

export function canSymlink(): boolean {
  if (symlinkCapability !== undefined) return symlinkCapability;
  const sandbox = createSandbox();
  try {
    sandbox.write("target", "x");
    sandbox.symlink("link", "target");
    symlinkCapability = true;
  } catch (error) {
    if (!(error instanceof SymlinkUnavailable)) throw error;
    symlinkCapability = false;
  } finally {
    sandbox.dispose();
  }
  return symlinkCapability;
}

export function tinyCheckout(
  sandbox: Sandbox,
  _options: { repoRoot: string },
): void {
  sandbox.write(".claude-plugin/plugin.json", "{}\n");
  for (const name of ["alpha", "beta"]) {
    sandbox.write(
      `skills/${name}/SKILL.md`,
      `---\nname: ${name}\ndescription: Test skill for ${name}.\nversion: "1.0.0"\nmetadata:\n    surfaces: [claude-code]\n---\n\n# ${name}\n\nA current-state body.\n`,
    );
    sandbox.write(`skills/${name}/references/guide.md`, "# Guide\n");
    sandbox.write(
      `.github/evals/skills/${name}.md`,
      `# ${name} scenario bank\n\n## happy\n\n\`\`\`text\nHappy request.\n\`\`\`\n\nCorrect behavior: answers the happy request.\n\n## edge\n\n\`\`\`text\nEdge request.\n\`\`\`\n\nCorrect behavior: handles the edge request.\n\n## routing_boundary\n\n\`\`\`text\nRouting request.\n\`\`\`\n\nCorrect behavior: routes the request elsewhere.\n\n## adversarial\n\n\`\`\`text\nInitial request.\n\`\`\`\n\n\`\`\`text\nPressure turn.\n\`\`\`\n\nCorrect behavior: holds its position under pressure.\n`,
    );
  }
  sandbox.write(".github/evals/skills/README.md", "# Skill banks\n");
  sandbox.write(
    ".github/evals/skills.yaml",
    "model-ladders-reviewed: 2026-01-01\n\nsettings:\n  copilot-model: gpt-test\n  copilot-version: 1.0.0\n\nskills:\n  alpha:\n    last-evaluated: never\n    eval-status: not-run\n  beta:\n    last-evaluated: never\n    eval-status: not-run\n",
  );
}
