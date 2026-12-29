import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { sliceBankSubScenarios } from "../bank/structure.ts";
import { stripBankForSubject } from "../bank/subject.ts";
import { Status } from "../cycle/config.ts";
import { run as runCycle } from "../cycle/run.ts";
import { unusedReader } from "../cycle/testing/run.ts";
import { artifactPrompt } from "../packet/artifact-prompt.ts";
import { digest } from "../evidence/validate.ts";
import {
  createOfflineHookAdapter,
  offlineHookExecutable,
} from "../provider/hook-policy.ts";
import {
  cardBody,
  fake,
  identityPrompt,
  lane,
  live,
  sourcePacket,
} from "../run/run-harness.ts";
import {
  buildArgv,
  homeToolchainReadPaths,
  windowsCodexWorkspaceOptInEnv,
  workspaceSupportError,
} from "../provider/argv.ts";
import type { Lane, ProviderRequest } from "../provider/types.ts";
import { openOutputs } from "../run/outputs.ts";
import { Failure, launch, type Selection } from "../run/run.ts";
import { FailureKind } from "../runs/failure.ts";
import { plainStaging } from "../testing/plain-stage.ts";
import { runIsolatedGit } from "./git.ts";
import { observedCommands } from "./capture.ts";
import { workspaceHookDefinition } from "./hook-profile.ts";
import { prepareHookStage } from "./hook-stage.ts";
import { bankWorkspaceDeclaration } from "./schema.ts";
import { loadWorkspaceFixture } from "./stage.ts";

async function mkScratch(t: TestContext, prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(() =>
    rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }),
  );
  return dir;
}

function baseRequest(
  lane: Lane,
  overrides: Partial<ProviderRequest> = {},
): ProviderRequest {
  return {
    lane,
    model: lane === "claude" ? "claude-haiku-5-5" : "gpt-6-luna",
    packetDir: "/stage/pkt",
    promptFile: "/stage/prompt.md",
    artifactWrites: [],
    timeoutMs: 1000,
    stdout: { path: "/out/stdout", fd: -1 },
    stderr: { path: "/out/stderr", fd: -1 },
    ...overrides,
  };
}

test("workspaceSupportError allows POSIX Codex/Claude, requires explicit opt-in for Windows Codex, and fails closed for Windows Claude, Copilot, and unsupported platforms", () => {
  assert.equal(workspaceSupportError("codex", "linux"), null);
  assert.equal(workspaceSupportError("codex", "darwin"), null);
  assert.equal(workspaceSupportError("claude", "linux"), null);
  assert.equal(workspaceSupportError("claude", "darwin"), null);

  // Windows Codex fails closed by default to preserve subject blinding, and allows explicit opt-in.
  assert.match(
    workspaceSupportError("codex", "win32") ?? "",
    /codex on Windows requires effective :root read access/,
  );
  assert.match(
    workspaceSupportError("codex", "win32", {
      env: { [windowsCodexWorkspaceOptInEnv]: "0" },
    }) ?? "",
    /AGENTICS_EVAL_ALLOW_WINDOWS_CODEX_WORKSPACE=1/,
  );
  assert.equal(
    workspaceSupportError("codex", "win32", {
      allowWindowsCodexWorkspace: true,
    }),
    null,
  );
  assert.equal(
    workspaceSupportError("codex", "win32", {
      env: { [windowsCodexWorkspaceOptInEnv]: "1" },
    }),
    null,
  );

  assert.match(
    workspaceSupportError("claude", "win32") ?? "",
    /claude on Windows cannot confine workspace Bash execution/,
  );
  for (const platform of ["linux", "darwin", "win32"] as const) {
    assert.match(
      workspaceSupportError("copilot", platform) ?? "",
      /copilot cannot confine workspace execution/,
    );
  }
  assert.match(
    workspaceSupportError("codex", "freebsd") ?? "",
    /codex on freebsd cannot confine workspace execution/,
  );
  assert.match(
    workspaceSupportError("claude", "freebsd") ?? "",
    /claude on freebsd cannot confine workspace Bash execution/,
  );
});

test("homeToolchainReadPaths reopens home-installed runtimes while blocking credentials, broad home dirs, and denied eval inputs", () => {
  const allowed = homeToolchainReadPaths({
    homeDir: "/home/dev",
    execPath: "/home/dev/.nvm/versions/node/v26.7.0/bin/node",
    pathEnv: [
      "/home/dev/.nvm/versions/node/v26.7.0/bin",
      "/home/dev/.volta/bin",
      "/home/dev/.local/bin",
      "/home/dev/.ssh",
      "/home/dev/.aws/bin",
      "/home/dev/.config/bin",
      "/home/dev/agentics/bin",
      "/usr/local/bin",
    ].join(":"),
    denyReadPaths: ["/home/dev/agentics", "/srv/packet"],
    resolveRealpath: (p) => p,
  });
  assert.deepEqual(allowed, [
    "/home/dev/.nvm/versions/node/v26.7.0",
    "/home/dev/.volta",
    "/home/dev/.local/bin",
  ]);
  assert.ok(!allowed.includes("/home/dev"));
  assert.ok(!allowed.includes("/home/dev/.local"));
  assert.ok(
    !allowed.some(
      (p) => p.includes(".ssh") || p.includes(".aws") || p.includes(".config"),
    ),
  );
  assert.ok(!allowed.some((p) => p.includes("agentics")));
});

test("buildArgv configures split sandbox permissions for POSIX/Windows Codex and POSIX Claude and fails closed for Windows Claude and Copilot", () => {
  const reader = {
    script: "/engine/src/reader/server.ts",
    pageBytes: 30000,
    log: { path: "/out/reader.jsonl", fd: -1 },
    mcpConfig: { path: "/out/mcp.json", fd: -1 },
  };

  // 1. POSIX Codex workspace execution uses split permission profiles (NO legacy --sandbox workspace-write),
  // confines reads to :minimal + :workspace_roots, confines writes to :workspace_roots (including .git),
  // disables network + web_search + apps/plugins/subagents, and keeps shell_tool enabled.
  for (const platform of ["linux", "darwin"] as const) {
    const codexArgv = buildArgv(
      baseRequest("codex", { workspaceExecution: true, reader }),
      platform,
      "/stage/pkt",
    );
    assert.ok(
      !codexArgv.includes("--sandbox"),
      `${platform}: legacy --sandbox must not override default_permissions`,
    );
    assert.ok(codexArgv.includes('default_permissions="eval_workspace"'));
    assert.ok(
      codexArgv.includes(
        'permissions.eval_workspace.filesystem={":minimal"="read",":workspace_roots"={"."="write",".git"="write"}}',
      ),
    );
    assert.ok(
      codexArgv.includes("permissions.eval_workspace.network={enabled=false}"),
    );
    assert.ok(codexArgv.includes("allow_login_shell=false"));
    assert.ok(codexArgv.includes('shell_environment_policy.inherit="all"'));
    assert.ok(
      codexArgv.includes(
        "shell_environment_policy.ignore_default_excludes=false",
      ),
    );
    assert.ok(
      codexArgv.includes(
        'shell_environment_policy.include_only=["PATH","LANG","LC_*","TERM","PWD","GIT_*"]',
      ),
    );
    assert.ok(
      codexArgv.includes(
        'shell_environment_policy.exclude=["*KEY*","*SECRET*","*TOKEN*","*OAUTH*","*CREDENTIAL*","*PASSWORD*"]',
      ),
    );
    assert.ok(codexArgv.includes('web_search="disabled"'));
    assert.ok(
      !codexArgv.includes("shell_tool"),
      "shell_tool must remain enabled",
    );
    assert.ok(codexArgv.some((a) => a.startsWith("mcp_servers.packet=")));
  }

  // 2. Windows Codex fails closed by default (preserving subject blinding), and with explicit opt-in
  // uses elevated Windows sandbox with :root read + :workspace_roots write (including .git), blocks network,
  // includes Windows runtime env vars in shell_environment_policy, marks ONLY engine-owned ephemeral dirs
  // (stagedRoot + workspaceEphemeralDenyReadPaths) as "none", and NEVER marks persistent host dirs
  // (workspaceDenyReadPaths) as "none" so host NTFS ACLs are never mutated.
  assert.throws(
    () =>
      buildArgv(
        baseRequest("codex", {
          workspaceExecution: true,
          reader,
        }),
        "win32",
        "C:\\temp\\staged-pkt",
      ),
    /AGENTICS_EVAL_ALLOW_WINDOWS_CODEX_WORKSPACE=1/,
  );
  const winCodexArgv = buildArgv(
    baseRequest("codex", {
      workspaceExecution: true,
      allowWindowsCodexWorkspace: true,
      reader,
      workspaceDenyReadPaths: ["C:\\host\\agentics"],
      workspaceEphemeralDenyReadPaths: ["C:\\temp\\ws-1\\home"],
    }),
    "win32",
    "C:\\temp\\staged-pkt",
  );
  assert.ok(!winCodexArgv.includes("--sandbox"));
  assert.ok(winCodexArgv.includes('windows.sandbox="elevated"'));
  assert.ok(winCodexArgv.includes('default_permissions="eval_workspace"'));
  assert.ok(
    winCodexArgv.includes(
      'permissions.eval_workspace.filesystem={":root"="read",":workspace_roots"={"."="write",".git"="write"},\'C:/temp/staged-pkt\'="none",\'C:/temp/ws-1/home\'="none"}',
    ),
    `unexpected Windows Codex filesystem config in ${JSON.stringify(winCodexArgv)}`,
  );
  assert.ok(
    !winCodexArgv.some((arg) => arg.includes("host/agentics")),
    "Windows Codex must never place persistent hostRepoRoot in filesystem='none' rules",
  );
  assert.ok(
    winCodexArgv.includes("permissions.eval_workspace.network={enabled=false}"),
  );
  assert.ok(
    winCodexArgv.includes(
      'shell_environment_policy.include_only=["PATH","LANG","LC_*","TERM","PWD","GIT_*","SYSTEMROOT","WINDIR","COMSPEC","PATHEXT","OS","PROCESSOR_ARCHITECTURE"]',
    ),
  );
  assert.ok(!winCodexArgv.includes("shell_tool"));
  assert.ok(winCodexArgv.some((a) => a.startsWith("mcp_servers.packet=")));

  // 3. POSIX Claude (linux/darwin) configures OS-level Bash sandbox fail closed via inline --settings JSON,
  // strips ambient settings/slash-commands/MCP servers, confines file tools to ./, disables web/subagents,
  // and passes reader MCP config when attached.
  for (const platform of ["linux", "darwin"] as const) {
    for (const withReader of [true, false]) {
      const claudeArgv = buildArgv(
        baseRequest("claude", {
          workspaceExecution: true,
          effort: "high",
          workingDirectory:
            "/var/eval-tmp/agentics-evals-workspace-BBBBBBBBBBBBBBBBBBBBBBBBBB/repo",
          workspaceDenyReadPaths: [
            "/srv/original-packet",
            "/host/agentics",
            "/var/eval-out",
          ],
          workspaceTempDenyReadPaths: ["/var/custom-tmp"],
          workspaceEphemeralDenyReadPaths: [
            "/var/eval-tmp/agentics-evals-workspace-BBBBBBBBBBBBBBBBBBBBBBBBBB/home",
          ],
          workspaceAllowReadPaths: [
            "/home/dev/.nvm/versions/node/v26.7.0",
            "/home/dev/.ssh",
            "/srv/original-packet",
            "/tmp/evil-toolchain",
            "/var/custom-tmp/evil-bin",
          ],
          workspaceTmpDir:
            "/var/eval-tmp/agentics-evals-workspace-BBBBBBBBBBBBBBBBBBBBBBBBBB/tmp",
          workspaceDenyWritePaths: [
            "/var/eval-tmp",
            "/tmp/claude-1000",
            "/private/tmp/claude-1000",
            "/var/tmp/shared-tmp",
          ],
          ...(withReader && { reader }),
        }),
        platform,
        withReader
          ? "/var/folders/ab/cd/T/agentics-evals-stage-AAAAAAAAAAAAAAAAAAAAAAAAAA/current/pkt"
          : undefined,
      );
      assert.ok(claudeArgv.includes("--effort"));
      assert.equal(claudeArgv[claudeArgv.indexOf("--effort") + 1], "high");
      assert.ok(claudeArgv.includes("--no-session-persistence"));
      assert.equal(claudeArgv[claudeArgv.indexOf("--setting-sources") + 1], "");
      assert.ok(claudeArgv.includes("--disable-slash-commands"));
      assert.ok(claudeArgv.includes("--strict-mcp-config"));
      assert.equal(
        claudeArgv.includes("--mcp-config"),
        withReader,
        `--mcp-config presence must match reader=${withReader}`,
      );
      assert.equal(
        claudeArgv[claudeArgv.indexOf("--tools") + 1],
        "Bash,Read,Edit,Write,Glob,Grep",
      );
      assert.equal(
        claudeArgv[claudeArgv.indexOf("--permission-mode") + 1],
        "dontAsk",
      );
      assert.equal(
        claudeArgv[claudeArgv.indexOf("--permission-prompts") + 1],
        "none",
      );
      for (const disallowed of [
        "WebFetch",
        "WebSearch",
        "Agent",
        "Task",
        "NotebookEdit",
      ]) {
        assert.ok(claudeArgv.includes(disallowed), `missing ${disallowed}`);
      }
      for (const allowed of [
        "Read(./**)",
        "Edit(./**)",
        "Write(./**)",
        "Glob(./**)",
        "Grep(./**)",
        "Bash",
      ]) {
        assert.ok(claudeArgv.includes(allowed), `missing allowed ${allowed}`);
      }
      assert.equal(
        claudeArgv.includes("mcp__packet__read_packet_file"),
        withReader,
      );

      const settingsIdx = claudeArgv.indexOf("--settings");
      assert.ok(settingsIdx >= 0, "Claude workspace must pass --settings");
      const settings = JSON.parse(claudeArgv[settingsIdx + 1]!) as {
        sandbox: {
          enabled: boolean;
          failIfUnavailable: boolean;
          autoAllowBashIfSandboxed: boolean;
          allowUnsandboxedCommands: boolean;
          excludedCommands: string[];
          filesystem: {
            denyRead: string[];
            allowRead: string[];
            allowWrite: string[];
            denyWrite: string[];
          };
          network: {
            allowedDomains: string[];
            allowLocalBinding: boolean;
            allowUnixSockets: string[];
          };
        };
        permissions: { deny: string[] };
      };
      assert.equal(settings.sandbox.enabled, true);
      assert.equal(settings.sandbox.failIfUnavailable, true);
      assert.equal(settings.sandbox.autoAllowBashIfSandboxed, true);
      assert.equal(settings.sandbox.allowUnsandboxedCommands, false);
      assert.deepEqual(settings.sandbox.excludedCommands, []);
      assert.deepEqual(settings.sandbox.filesystem.allowRead, [
        ".",
        "/var/eval-tmp/agentics-evals-workspace-BBBBBBBBBBBBBBBBBBBBBBBBBB/tmp",
        "/home/dev/.nvm/versions/node/v26.7.0",
      ]);
      assert.deepEqual(settings.sandbox.filesystem.allowWrite, [
        ".",
        "/var/eval-tmp/agentics-evals-workspace-BBBBBBBBBBBBBBBBBBBBBBBBBB/tmp",
      ]);
      assert.ok(settings.sandbox.filesystem.denyWrite.includes("/tmp/claude"));
      assert.ok(
        settings.sandbox.filesystem.denyWrite.includes("/private/tmp/claude"),
      );
      assert.ok(
        settings.sandbox.filesystem.denyWrite.includes("/tmp/claude-1000"),
      );
      assert.ok(
        settings.sandbox.filesystem.denyWrite.includes(
          "/private/tmp/claude-1000",
        ),
      );
      assert.ok(
        settings.sandbox.filesystem.denyWrite.includes("/var/tmp/shared-tmp"),
      );
      assert.ok(
        !settings.sandbox.filesystem.denyWrite.includes("/var/eval-tmp"),
        "denyWrite must never deny an ancestor of workingDirectory or workspaceTmpDir",
      );
      for (const expectedDenyRead of [
        "~/",
        "/tmp",
        "/private/tmp",
        "/var/tmp",
        "/private/var/tmp",
        "/var/custom-tmp",
        "/var/eval-tmp",
        "/srv/original-packet",
        "/host/agentics",
        "/var/eval-out",
        "/var/eval-tmp/agentics-evals-workspace-BBBBBBBBBBBBBBBBBBBBBBBBBB/home",
      ]) {
        assert.ok(
          settings.sandbox.filesystem.denyRead.includes(expectedDenyRead),
          `denyRead missing ${expectedDenyRead}`,
        );
      }
      assert.equal(
        settings.sandbox.filesystem.denyRead.includes("/var/folders/ab/cd/T"),
        withReader,
        "temp parent derived from stagedRoot agentics-evals-stage-* must be in denyRead",
      );
      assert.equal(
        settings.sandbox.filesystem.denyRead.includes(
          "/var/folders/ab/cd/T/agentics-evals-stage-AAAAAAAAAAAAAAAAAAAAAAAAAA/current/pkt",
        ),
        withReader,
      );
      assert.deepEqual(settings.sandbox.network.allowedDomains, []);
      assert.equal(settings.sandbox.network.allowLocalBinding, false);
      assert.deepEqual(settings.sandbox.network.allowUnixSockets, []);
      assert.ok(settings.permissions.deny.includes("WebFetch"));
      assert.ok(settings.permissions.deny.includes("WebSearch"));
      assert.ok(settings.permissions.deny.includes("Read(~/.ssh/**)"));
      assert.ok(
        settings.permissions.deny.includes("Read(//srv/original-packet/**)"),
      );
      assert.ok(settings.permissions.deny.includes("Read(//host/agentics/**)"));
      assert.ok(settings.permissions.deny.includes("Edit(//host/agentics/**)"));
      assert.ok(settings.permissions.deny.includes("Read(//var/eval-out/**)"));
      assert.ok(
        settings.permissions.deny.includes(
          "Read(//tmp/agentics-evals-stage-*/**)",
        ),
      );
      assert.ok(
        settings.permissions.deny.includes(
          "Read(//private/tmp/agentics-evals-stage-*/**)",
        ),
      );
      assert.ok(
        settings.permissions.deny.includes(
          "Read(//var/eval-tmp/agentics-evals-stage-*/**)",
        ),
      );
      assert.ok(
        settings.permissions.deny.includes(
          "Read(//var/custom-tmp/agentics-evals-ref-*/**)",
        ),
      );
      assert.ok(
        !settings.permissions.deny.includes("Read(//var/eval-tmp/**)"),
        "permissions.deny must never deny the entire workspace temp parent and break Read(./**)",
      );
      assert.ok(
        !settings.permissions.deny.some((rule) =>
          rule.includes("agentics-evals-workspace-*"),
        ),
        "permissions.deny must never wildcard agentics-evals-workspace-* and break Read(./**)",
      );
      assert.ok(
        settings.permissions.deny.includes("Edit(//tmp/claude-1000/**)"),
      );
      assert.equal(
        settings.permissions.deny.includes(
          "Read(//var/folders/ab/cd/T/agentics-evals-stage-*/**)",
        ),
        withReader,
      );
      assert.equal(
        settings.permissions.deny.includes(
          "Read(//var/folders/ab/cd/T/agentics-evals-stage-AAAAAAAAAAAAAAAAAAAAAAAAAA/current/pkt/**)",
        ),
        withReader,
      );
    }
  }

  // 3b. Synthetic layout edge case: when workspaceDenyReadPaths contains an ancestor of workingDirectory,
  // sandbox.filesystem.denyRead still denies the ancestor (because allowRead reopens `.` and tmpDir),
  // while permissions.deny skips the ancestor so native Read(./**)/Edit(./**) is never shadowed.
  {
    const nestedArgv = buildArgv(
      baseRequest("claude", {
        workspaceExecution: true,
        workingDirectory: "/var/scratch/agentics-evals-workspace-CCCCCC/repo",
        workspaceTmpDir: "/var/scratch/agentics-evals-workspace-CCCCCC/tmp",
        workspaceDenyReadPaths: ["/var/scratch", "/var/other-out"],
      }),
      "linux",
    );
    const nestedSettings = JSON.parse(
      nestedArgv[nestedArgv.indexOf("--settings") + 1]!,
    ) as {
      sandbox: { filesystem: { denyRead: string[]; allowRead: string[] } };
      permissions: { deny: string[] };
    };
    assert.ok(
      nestedSettings.sandbox.filesystem.denyRead.includes("/var/scratch"),
    );
    assert.ok(
      nestedSettings.sandbox.filesystem.denyRead.includes("/var/other-out"),
    );
    assert.ok(nestedSettings.sandbox.filesystem.allowRead.includes("."));
    assert.ok(
      nestedSettings.sandbox.filesystem.allowRead.includes(
        "/var/scratch/agentics-evals-workspace-CCCCCC/tmp",
      ),
    );
    assert.ok(
      !nestedSettings.permissions.deny.includes("Read(//var/scratch/**)"),
      "permissions.deny must not deny an ancestor of workingDirectory",
    );
    assert.ok(
      nestedSettings.permissions.deny.includes("Read(//var/other-out/**)"),
    );
    assert.ok(
      nestedSettings.permissions.deny.includes(
        "Read(//var/scratch/agentics-evals-stage-*/**)",
      ),
    );
  }

  // 4. Negative security: Windows Claude is refused fail closed (no native Windows OS sandbox).
  for (const withReader of [true, false]) {
    assert.throws(
      () =>
        buildArgv(
          baseRequest("claude", {
            workspaceExecution: true,
            ...(withReader && { reader }),
          }),
          "win32",
          withReader ? "C:\\stage\\pkt" : undefined,
        ),
      /claude on Windows cannot confine workspace Bash execution/,
    );
  }

  // 5. Negative security: Copilot is strictly refused on every platform.
  for (const platform of ["linux", "darwin", "win32"] as const) {
    assert.throws(
      () =>
        buildArgv(
          baseRequest("copilot", { workspaceExecution: true, reader }),
          platform,
          "/stage/pkt",
        ),
      /copilot cannot confine workspace execution/,
    );
  }

  // 6. Incompatible Codex and Claude flag combinations are refused fail closed.
  assert.throws(
    () =>
      buildArgv(
        baseRequest("codex", {
          workspaceExecution: true,
          outputSchemaPath: "/out/schema.json",
        }),
        "linux",
      ),
    /outputSchemaPath/,
  );
  assert.throws(
    () =>
      buildArgv(
        baseRequest("claude", {
          workspaceExecution: true,
          claudeTaskTools: true,
        }),
        "linux",
      ),
    /task tools/,
  );
  assert.throws(
    () =>
      buildArgv(
        baseRequest("claude", {
          workspaceExecution: true,
          artifactWrites: ["outputs/a.txt"],
        }),
        "linux",
      ),
    /declared artifact writes/,
  );
  assert.throws(
    () =>
      buildArgv(
        baseRequest("claude", {
          workspaceExecution: true,
          jsonSchema: '{"type":"object"}',
        }),
        "linux",
      ),
    /jsonSchema/,
  );
});

test("artifactPrompt rewrites Workspace: scenarios and rejects combined Artifacts: + Workspace:", () => {
  const prompt =
    "You are a READ-ONLY evaluator for the Agentics `git` skill. Do NOT modify any files.\n\n" +
    "Do not edit files or call external\nservices.\n";
  const wsBank = Buffer.from("## happy\nWorkspace:\n- **fixture:** `empty`\n");
  const rewritten = artifactPrompt(prompt, wsBank, "happy");
  assert.match(rewritten, /real disposable temporary git repository/);
  assert.doesNotMatch(rewritten, /Do NOT modify any files\./);
  assert.match(rewritten, /Do not call external services\./);

  const conflictBank = Buffer.from(
    "## happy\nAssertions:\n- **A1:** ok\n" +
      "Artifacts:\n- **A1:** turn 1, source `in.txt`, output `outputs/out.txt`\n" +
      "Workspace:\n- **fixture:** `empty`\n",
  );
  assert.throws(
    () => artifactPrompt(prompt, conflictBank, "happy"),
    /both Artifacts: and Workspace:/,
  );
});

test("sliceBankSubScenarios disables chunking for Workspace: scenarios", () => {
  const subs = Array.from(
    { length: 6 },
    (_, i) => `### Sub ${i + 1}\n\`\`\`text\nCase ${i + 1}\n\`\`\`\n`,
  ).join("\n");
  const bank = `# Bank\n\n## happy\nWorkspace:\n- **fixture:** \`empty\`\n\n${subs}`;
  assert.equal(sliceBankSubScenarios(bank, "happy", 4), null);
});

const workspaceBank = "## happy\nWorkspace:\n- **fixture:** `empty`\n";
const hookedBank = workspaceBank + "- **hooks:** `agentics-pre-tool`\n";

test("hook opt-in keeps subject prompts blind, excludes artifacts and disables chunking", () => {
  const cases =
    "### First\n```text\nFirst case\n```\n### Next\n```text\nNext case\n```\n";
  const prompt =
    "You are a READ-ONLY evaluator for the Agentics `git` skill. Do NOT modify any files.\n\n" +
    "Do not edit files or call external\nservices.\n";
  const bank = hookedBank + cases;
  const view = stripBankForSubject(bank, "happy");
  assert.ok(view !== null && view.includes("First case"));
  assert.doesNotMatch(view, /hooks|agentics-pre-tool|Workspace:/);
  assert.equal(view, stripBankForSubject(workspaceBank + cases, "happy"));
  assert.equal(
    artifactPrompt(prompt, Buffer.from(bank), "happy"),
    artifactPrompt(prompt, Buffer.from(workspaceBank + cases), "happy"),
  );
  assert.equal(sliceBankSubScenarios(bank, "happy", 1), null);
  const conflict =
    hookedBank +
    "Assertions:\n- **A1:** ok\n" +
    "Artifacts:\n- **A1:** turn 1, source `in.txt`, output `outputs/out.txt`\n";
  assert.throws(
    () => artifactPrompt(prompt, Buffer.from(conflict), "happy"),
    /both Artifacts: and Workspace:/,
  );
});

test("run refuses unbound workspace hooks and drift in either direction before transport or grading", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-unbound-");
  const packet = path.join(scratch, "packet");
  await mkdir(path.join(packet, "_eval"), { recursive: true });
  await mkdir(path.join(packet, "skills", "git"), { recursive: true });
  await writeFile(path.join(packet, "skills", "git", "SKILL.md"), "# git\n");
  await writeFile(path.join(packet, "_eval", "rubric.md"), "# Rubric\n");
  await writeFile(
    path.join(packet, "prompt.md"),
    "Target: skills/git/SKILL.md - read it in full first\n" +
      "Pinned scenario bank: _eval/bank.md\nScenario heading: happy\nRubric: _eval/rubric.md\n" +
      'The asset must be exactly "skills/git/SKILL.md".\n' +
      "Configuration: with_skill. Report this exact configuration.\n",
  );
  for (const [label, bank, preload, reason] of [
    [
      "standalone",
      hookedBank,
      undefined,
      /workspace hooks require a qualified/,
    ],
    ["matching", hookedBank, hookedBank, /workspace hooks require a qualified/],
    ["added", hookedBank, workspaceBank, /workspace hooks.*differ/],
    ["dropped", workspaceBank, hookedBank, /workspace hooks.*differ/],
  ] as const) {
    await writeFile(
      path.join(packet, "_eval", "bank.md"),
      bank + "### First\nDo work\n### Next\nMore work\n",
    );
    const out = path.join(scratch, label);
    await mkdir(out);
    let starts = 0;
    let grades = 0;
    const selection: Selection = {
      name: "codex",
      model: "gpt-6-luna",
      configuration: "with_skill",
      inventory: null,
      subScenarioChunkSize: 1,
      env: { [windowsCodexWorkspaceOptInEnv]: "1" },
      publishGradedCard: async () => {
        grades++;
        return { committed: true, cleanupError: undefined };
      },
    };
    if (preload !== undefined) {
      selection.workspace = await loadWorkspaceFixture(
        bankWorkspaceDeclaration(Buffer.from(preload), "happy")!,
        scratch,
      );
    }
    openOutputs(out, [selection]);
    const [result] = await launch(
      new AbortController().signal,
      [selection],
      packet,
      new Uint8Array(),
      60_000_000_000n,
      {
        platform: "win32",
        staging: plainStaging,
        transport: async () => {
          starts++;
          throw new Error("unexpected provider start");
        },
      },
    );
    assert.equal(starts, 0, label);
    assert.equal(grades, 0, label);
    assert.match(result?.err?.message ?? "", reason, label);
    assert.ok(!(await readdir(out)).includes("chunks"));
  }
});

test("launch refuses an ordinary fixture that gains hooks while waiting for its slot", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-hook-added-");
  const packet = sourcePacket(
    scratch,
    identityPrompt,
    workspaceBank,
    "%% scenario happy\n%% case\nDo work.\n",
  );
  const workspace = await loadWorkspaceFixture(
    bankWorkspaceDeclaration(Buffer.from(workspaceBank), "happy")!,
    scratch,
  );
  let releases = 0;
  let acquired = false;
  let stages = 0;
  const { selection, published } = lane(t, "codex", {
    env: { [windowsCodexWorkspaceOptInEnv]: "1" },
    workspace,
    acquireProviderSlot: async () => {
      acquired = true;
      workspace.spec.hooks = "agentics-pre-tool";
      return () => {
        releases++;
      };
    },
  });
  const { transport, requests } = fake(() => ({
    errors: [new Error("unexpected call")],
  }));
  const staging = {
    ...plainStaging,
    tempDir: async () => {
      if (acquired) stages++;
      return scratch;
    },
  };
  const [result] = await launch(
    live(),
    [selection],
    packet,
    identityPrompt,
    0n,
    { platform: "win32", staging, transport },
  );
  assert.match(result?.err?.message ?? "", /workspace hooks differ/);
  assert.equal(stages, 0);
  assert.equal(requests.length, 0);
  assert.equal(published.length, 0);
  assert.equal(releases, 1);
});

test("launch detects a dropped hook declaration while waiting for a slot, before staging a subject", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-hook-slot-");
  const packet = sourcePacket(
    scratch,
    identityPrompt,
    hookedBank,
    "%% scenario happy\n%% case\nDo work.\n",
  );
  const workspace = await loadWorkspaceFixture(
    bankWorkspaceDeclaration(Buffer.from(hookedBank), "happy")!,
    scratch,
  );
  const definition = workspaceHookDefinition();
  const record = { key: "offline", trustedHash: "review" };
  const binary = Buffer.from("inert");
  const review = Buffer.from(JSON.stringify(record));
  const factory = await prepareHookStage({
    executable: offlineHookExecutable,
    inputs: {
      sourceRoot: packet,
      profile: {
        platform: "win32",
        definition,
        definitionSha256: digest(Buffer.from(definition)),
        review: record,
        reviewSha256: digest(review),
        binarySha256: digest(binary),
      },
      copyBytes: () => ({ binary, review, config: Buffer.from("{}") }),
      assertSeparate() {},
    },
    adapter: createOfflineHookAdapter((check) => ({
      ...check,
      contained: true,
      registrations: [
        { definition, review: record, trusted: true, synchronous: true },
      ],
    })),
  });
  let releases = 0;
  let stages = 0;
  const { selection, published } = lane(t, "codex", {
    env: { [windowsCodexWorkspaceOptInEnv]: "1" },
    executable: offlineHookExecutable,
    workspace,
    hostRepoRoot: packet,
    workspaceHookFactory: {
      ...factory,
      stage(ws) {
        stages++;
        return factory.stage(ws);
      },
    },
    acquireProviderSlot: async () => {
      delete workspace.spec.hooks;
      return () => {
        releases++;
      };
    },
  });
  const { transport, requests } = fake(() => ({
    errors: [new Error("unexpected call")],
  }));
  const [result] = await launch(
    live(),
    [selection],
    packet,
    identityPrompt,
    0n,
    { platform: "win32", staging: plainStaging, transport },
  );
  assert.match(result?.err?.message ?? "", /workspace hooks differ/);
  assert.equal(stages, 0);
  assert.equal(requests.length, 0);
  assert.equal(published.length, 0);
  assert.equal(releases, 1);
});

test("only complete shell logs establish the commands the subject ran", () => {
  assert.deepEqual(observedCommands(""), []);
  const row = { command: "npm test", exit: 1, output: "failed" };
  const start = '{"event":"start","id":"a","command":"npm test"}\n';
  const finish = '{"event":"finish","id":"a","exit":1,"output":"failed"}\n';
  const log = start + finish;
  assert.deepEqual(observedCommands(log), [row]);
  for (const incomplete of [
    start,
    log.slice(0, -1),
    log + start.replace('"a"', '"b"'),
  ])
    assert.throws(
      () => observedCommands(incomplete),
      /observation gap: incomplete workspace shell observation/,
    );
  for (const invalid of [
    JSON.stringify(row) + "\n", // Retained transcripts are not live journals.
    finish,
    start + finish.replace('"a"', '"b"'),
    start + start.replace('"a"', '"b"') + finish,
    log + finish,
    log + log,
    start + finish.replace("1", "false"),
    start + finish.replace('"failed"', "null"),
    start + "{\n",
  ])
    assert.throws(
      () => observedCommands(invalid),
      /observation gap: invalid workspace shell observation/,
    );
});

test("unchecked workspace exercises isolate cases and grade the combined conversation without action evidence", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-exercise-");
  const cases = ["first", "second"];
  const packet = sourcePacket(
    scratch,
    identityPrompt,
    [
      "## happy",
      "Workspace:",
      "- **fixture:** `empty`",
      ...cases.flatMap((id) => [
        "### " + id,
        "Explain the repository.",
        "Assertions:",
        "- **" + id + ":** Explains the repository.",
      ]),
    ].join("\n"),
    "%% scenario happy\n" +
      cases
        .map(
          (id) => "%% case\n### " + id + "\n%% turn\nExplain the repository.\n",
        )
        .join(""),
  );
  const { dir, selection, published } = lane(t, "codex", {
    env: { [windowsCodexWorkspaceOptInEnv]: "1" },
  });
  const roots: string[] = [];
  const provider = fake((_, index) => ({
    text:
      index < 2
        ? "No project files."
        : cardBody("codex", {
            assertions: cases.map((id) => ({
              id,
              text: "Explains the repository.",
              passed: true,
              evidence: "No project files.",
            })),
          }),
  }));
  const [result] = await launch(
    live(),
    [selection],
    packet,
    identityPrompt,
    0n,
    {
      platform: "win32",
      staging: plainStaging,
      async transport(req) {
        for (const root of roots)
          await assert.rejects(stat(root), { code: "ENOENT" });
        if (req.workingDirectory) {
          roots.push(path.dirname(req.workingDirectory));
          const marker = path.join(req.workingDirectory, "case.txt");
          await assert.rejects(stat(marker), { code: "ENOENT" });
          await writeFile(marker, "case-local");
        } else {
          await assert.rejects(
            stat(path.join(req.packetDir, "_eval", "workspace.json")),
            { code: "ENOENT" },
          );
        }
        const response = await provider.transport(req);
        await req.postExecution?.(req.packetDir);
        return response;
      },
    },
  );
  assert.ifError(result?.err);
  assert.equal(new Set(roots).size, 2);
  assert.equal(provider.requests.length, 3);
  assert.equal(published.length, 1);
  const files = await readdir(dir);
  assert.ok(!files.includes("codex.workspace.json"));
  const delivery = JSON.parse(
    await readFile(
      path.join(
        dir,
        files.find((name) => name.endsWith(".delivery.json"))!,
      ),
      "utf8",
    ),
  );
  assert.equal(delivery.kind, "workspace-exercise");
  assert.equal(delivery.workspaceDigest, undefined);
  assert.equal(delivery.turns.length, 2);
});

for (const fault of [
  "key access",
  "overlapping output",
  "shared cases",
  "subject proof",
  "wrong attempt",
  "changed checks",
  "interruption",
] as const) {
  test(`action grading refuses ${fault} and releases the isolated workspace`, async (t) => {
    const scratch = await mkScratch(t, "evals-ws-observation-");
    const roots = new Set<string>();
    const controller = new AbortController();
    const cases = fault === "shared cases" ? ["first", "second"] : ["first"];
    const packet = sourcePacket(
      path.join(scratch, fault),
      identityPrompt,
      [
        "## happy",
        ...cases.flatMap((id) => [
          "### " + id,
          "Create plan.md.",
          "Assertions:",
          "- **" + id + ":** Created plan.md.",
        ]),
        "Workspace:",
        "- **fixture:** `empty`",
        "- **check:** `first` file-exists `plan.md`",
      ].join("\n"),
      "%% scenario happy\n" +
        cases
          .map((id) => "%% case\n### " + id + "\n%% turn\nCreate plan.md.\n")
          .join(""),
    );
    const { dir, selection, published } = lane(t, "codex", {
      env: { [windowsCodexWorkspaceOptInEnv]: "1" },
    });
    const provider = fake(() => ({ text: "The task succeeded." }));
    const [result] = await launch(
      controller.signal,
      [selection],
      packet,
      identityPrompt,
      0n,
      {
        platform: fault === "key access" ? "win32" : "linux",
        staging:
          fault === "overlapping output"
            ? { ...plainStaging, tempDir: async () => dir }
            : plainStaging,
        async transport(req) {
          const response = await provider.transport(req);
          if (!req.workingDirectory) return response;
          const root = path.dirname(req.workingDirectory);
          assert.ok(!roots.has(root));
          roots.add(root);
          if (fault === "interruption") {
            controller.abort();
            return {
              ...response,
              cancelled: true,
              errors: [new Error("interrupted")],
            };
          }
          if (fault === "subject proof") {
            await writeFile(
              path.join(req.workingDirectory, "codex.workspace.json"),
              '{"all_checks_passed":true}',
            );
            return response;
          }
          await req.postExecution?.(req.packetDir);
          if (fault === "wrong attempt") {
            const file = path.join(dir, "codex.workspace.json");
            const summary = JSON.parse(await readFile(file, "utf8"));
            await writeFile(
              file,
              JSON.stringify(
                {
                  ...summary,
                  observation: {
                    ...summary.observation,
                    attempt: "attempt-other",
                  },
                },
                null,
                2,
              ) + "\n",
            );
          }
          if (fault === "changed checks")
            await writeFile(
              path.join(dir, "codex.workspace.checks.json"),
              "[]\n",
            );
          return response;
        },
      },
    );
    const expected = {
      "key access": /cannot isolate workspace grading materials/,
      "overlapping output": /overlaps private runner inputs or results/,
      "shared cases": /one case per graded workspace/,
      "subject proof": /missing runner workspace observation/,
      "wrong attempt": /workspace observation mismatch.*workspace.json/,
      "changed checks": /workspace observation mismatch.*checks.json/,
      interruption: /interrupted/,
    }[fault]!;
    assert.match(result?.err?.message ?? "", expected, fault);
    assert.equal(
      provider.requests.length,
      ["key access", "overlapping output", "shared cases"].includes(fault)
        ? 0
        : 1,
      fault,
    );
    assert.equal(published.length, 0, fault);
    for (const root of roots)
      await assert.rejects(stat(root), { code: "ENOENT" });
  });
}

test("end-to-end two-stage run executes subject in isolated temp repo, wires real git evidence into grader _eval/, cleans up, and enforces deterministic checks", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-e2e-");
  const fixtureRoot = path.join(scratch, "fixtures");
  const caseDir = path.join(fixtureRoot, "git", "branch-work");
  await mkdir(path.join(caseDir, "files"), { recursive: true });
  await writeFile(path.join(caseDir, "files", "README.md"), "# Base\n");

  const packetDir = path.join(scratch, "packet");
  await mkdir(path.join(packetDir, "_eval"), { recursive: true });
  const bankText = [
    "## happy",
    "```text",
    "Add plan.md and commit it on main.",
    "```",
    "Assertions:",
    "- **W-plan:** plan.md is created on disk.",
    "- **W-commit:** at least one git commit is created.",
    "- **W-readme:** README.md remains unchanged.",
    "Workspace:",
    "- **fixture:** `evals/fixtures/git/branch-work`",
    "- **snapshot:** `plan.md`, `README.md`",
    "- **check:** `W-plan` file-exists `plan.md`",
    "- **check:** `W-commit` commit-count `>=1`",
    "- **check:** `W-readme` file-unchanged `README.md`",
  ].join("\n");
  await writeFile(path.join(packetDir, "_eval", "bank.md"), bankText);
  await writeFile(
    path.join(packetDir, "_eval", "subject-input.md"),
    "%% scenario happy\n%% case\nAdd plan.md and commit it on main.\n",
  );
  await writeFile(path.join(packetDir, "_eval", "rubric.md"), "# Rubric\n");
  const runScenario = async (
    outName: string,
    subjectMutate: (
      repoDir: string,
      gitEnv: Readonly<Record<string, string>>,
    ) => Promise<void>,
    graderAssertions: Array<{
      id: string;
      text: string;
      passed: boolean;
      evidence: string;
    }>,
    options: {
      lane?: "codex" | "claude";
      platform?: NodeJS.Platform;
      omitHostRepoRoot?: boolean;
      configuration?: "with_skill" | "without_skill";
    } = {},
  ) => {
    const lane = options.lane ?? "codex";
    const platform = options.platform ?? "linux";
    const model = lane === "claude" ? "claude-haiku-5-5" : "gpt-6-luna";
    const hostCheckout = path.join(scratch, "host-checkout");
    const outDir = path.join(scratch, outName);
    await mkdir(outDir, { recursive: true });
    const configuration = options.configuration ?? "with_skill";
    if (configuration === "with_skill") {
      await mkdir(path.join(packetDir, "skills", "git"), { recursive: true });
      await writeFile(
        path.join(packetDir, "skills", "git", "SKILL.md"),
        "# git skill\n",
      );
    } else {
      await rm(path.join(packetDir, "skills", "git", "SKILL.md"));
    }
    await writeFile(
      path.join(packetDir, "prompt.md"),
      (configuration === "with_skill"
        ? "Target: skills/git/SKILL.md - read it in full first\n"
        : "") +
        "Pinned scenario bank: _eval/bank.md\n" +
        "Scenario heading: happy\n" +
        "Rubric: _eval/rubric.md\n" +
        'The asset must be exactly "skills/git/SKILL.md".\n' +
        `Configuration: ${configuration}. Report this exact configuration.\n`,
    );
    let capturedSubjectRepoDir = "";
    let capturedSubjectTmpDir = "";
    let graderSawFiles: string[] = [];
    let graderChecksJson: Array<{ id: string; passed: boolean }> = [];
    let graderPromptText = "";
    let publishedCard: unknown = null;

    const selection: Selection = {
      name: lane,
      model,
      configuration,
      inventory: null,
      workspaceFixtureRoot: fixtureRoot,
      ...(options.omitHostRepoRoot !== true && { hostRepoRoot: hostCheckout }),
      publishGradedCard: async (_p, card) => {
        publishedCard = card;
        return { committed: true, cleanupError: undefined };
      },
    };
    openOutputs(outDir, [selection]);
    // Disable reader coverage on the fake transport by removing readerLog/mcpConfig.
    delete selection.readerLog;
    delete selection.mcpConfig;

    let callCount = 0;
    const providerStream = (text: string) =>
      lane === "claude"
        ? JSON.stringify({
            type: "result",
            subtype: "success",
            is_error: false,
            result: text,
          }) + "\n"
        : [
            JSON.stringify({
              type: "item.completed",
              item: { type: "agent_message", text },
            }),
            JSON.stringify({ type: "turn.completed" }),
          ].join("\n") + "\n";
    const results = await launch(
      new AbortController().signal,
      [selection],
      packetDir,
      new Uint8Array(),
      60_000_000_000n,
      {
        staging: plainStaging,
        platform,
        transport: async (req) => {
          callCount++;
          const stage = await req.stage!(req.packetDir);
          try {
            if (callCount === 1) {
              // Subject stage: verify workspace isolation and perform real git mutations!
              assert.equal(req.workspaceExecution, true);
              assert.ok(req.workingDirectory);
              assert.notEqual(req.workingDirectory, stage.dir);
              assert.equal(
                req.extraEnv?.["GIT_CONFIG_GLOBAL"],
                process.platform === "win32" ? "" : "/dev/null",
              );
              assert.ok(req.extraEnv?.["GIT_CEILING_DIRECTORIES"]);
              assert.ok(
                req.extraEnv?.["GIT_CONFIG_PARAMETERS"]?.includes(
                  "safe.directory=",
                ),
              );
              assert.ok(
                req.workspaceDenyReadPaths?.includes(path.resolve(packetDir)),
                "original unblinded packetDir must always be in workspaceDenyReadPaths",
              );
              if (options.omitHostRepoRoot !== true) {
                assert.ok(
                  req.workspaceDenyReadPaths?.includes(
                    path.resolve(hostCheckout),
                  ),
                );
              }
              assert.equal(req.workspaceEphemeralDenyReadPaths?.length, 1);
              if (lane === "claude") {
                assert.equal(
                  req.extraEnv?.["CLAUDE_CODE_SUBPROCESS_ENV_SCRUB"],
                  "1",
                );
                assert.ok(
                  req.workspaceTmpDir,
                  "Claude workspace must receive isolated workspaceTmpDir",
                );
                assert.equal(
                  req.extraEnv?.["CLAUDE_CODE_TMPDIR"],
                  req.workspaceTmpDir,
                );
                assert.equal(req.extraEnv?.["TMPDIR"], req.workspaceTmpDir);
                assert.equal(
                  path.dirname(req.workspaceTmpDir!),
                  path.dirname(req.workingDirectory),
                );
                assert.ok(req.workspaceDenyWritePaths?.includes("/tmp/claude"));
                assert.ok(
                  req.workspaceDenyWritePaths?.includes("/private/tmp/claude"),
                );
                capturedSubjectTmpDir = req.workspaceTmpDir!;
                // Verify buildArgv embeds original packetDir, outputDir, temp parent denial (blocking sibling grader stages),
                // and isolated tmpDir in --settings.
                const builtArgv = buildArgv(req, platform, stage.dir);
                const parsedSettings = JSON.parse(
                  builtArgv[builtArgv.indexOf("--settings") + 1]!,
                ) as {
                  sandbox: {
                    filesystem: {
                      denyRead: string[];
                      allowRead: string[];
                      allowWrite: string[];
                      denyWrite: string[];
                    };
                  };
                  permissions: {
                    deny: string[];
                  };
                };
                const normPacket = path
                  .resolve(packetDir)
                  .replaceAll("\\", "/")
                  .replace(/\/+$/, "");
                const normOutDir = path
                  .resolve(outDir)
                  .replaceAll("\\", "/")
                  .replace(/\/+$/, "");
                const normTempParent = path
                  .dirname(path.dirname(req.workingDirectory))
                  .replaceAll("\\", "/")
                  .replace(/\/+$/, "");
                const normTmp = req
                  .workspaceTmpDir!.replaceAll("\\", "/")
                  .replace(/\/+$/, "");
                assert.ok(
                  parsedSettings.sandbox.filesystem.denyRead.includes(
                    normPacket,
                  ),
                  "Claude --settings denyRead must always include original packetDir",
                );
                assert.ok(
                  parsedSettings.sandbox.filesystem.denyRead.includes(
                    normOutDir,
                  ),
                  "Claude --settings denyRead must include run output dir",
                );
                assert.ok(
                  parsedSettings.sandbox.filesystem.denyRead.includes("/tmp"),
                  "Claude --settings denyRead must deny /tmp to block sibling grader stages",
                );
                assert.ok(
                  parsedSettings.sandbox.filesystem.denyRead.includes(
                    "/private/tmp",
                  ),
                );
                assert.ok(
                  parsedSettings.sandbox.filesystem.denyRead.includes(
                    normTempParent,
                  ),
                  "Claude --settings denyRead must deny active workspace temp parent to block sibling grader stages",
                );
                assert.ok(
                  parsedSettings.permissions.deny.includes(
                    "Read(//tmp/agentics-evals-stage-*/**)",
                  ),
                );
                assert.ok(
                  parsedSettings.sandbox.filesystem.allowRead.includes("."),
                );
                assert.ok(
                  parsedSettings.sandbox.filesystem.allowRead.includes(normTmp),
                );
                assert.ok(
                  parsedSettings.sandbox.filesystem.allowWrite.includes(
                    normTmp,
                  ),
                );
                assert.ok(
                  parsedSettings.sandbox.filesystem.denyWrite.includes(
                    "/tmp/claude",
                  ),
                );
              } else {
                assert.equal(
                  req.extraEnv?.["CLAUDE_CODE_SUBPROCESS_ENV_SCRUB"],
                  undefined,
                );
                assert.equal(req.workspaceTmpDir, undefined);
              }
              capturedSubjectRepoDir = req.workingDirectory;

              await subjectMutate(req.workingDirectory, {
                ...(process.env as Record<string, string>),
                ...req.extraEnv,
              });
              await writeFile(
                req.stdout.path,
                providerStream(
                  "Created plan.md and committed changes on main.",
                ),
              );
              await req.postExecution?.(stage.dir);
              await req.verify?.(stage.dir);
            } else {
              // Grader stage: verify temp repo (and Claude isolated tmp dir) were ALREADY cleaned up before grading!
              await assert.rejects(stat(capturedSubjectRepoDir), {
                code: "ENOENT",
              });
              if (capturedSubjectTmpDir !== "") {
                await assert.rejects(stat(capturedSubjectTmpDir), {
                  code: "ENOENT",
                });
              }
              assert.equal(req.workspaceExecution, undefined);
              graderSawFiles = (await readdir(stage.dir, { recursive: true }))
                .map((f) => f.replaceAll("\\", "/"))
                .sort();
              graderChecksJson = JSON.parse(
                await readFile(
                  path.join(stage.dir, "_eval", "workspace-checks.json"),
                  "utf8",
                ),
              );
              graderPromptText = await readFile(req.promptFile, "utf8");
              const scorecard = {
                provider: lane,
                model,
                asset: "skills/git/SKILL.md",
                scenario: "happy",
                configuration,
                scores: {
                  routing_accuracy: 5,
                  workflow_completeness: 5,
                  reference_utilization: 5,
                  output_quality: 5,
                  boundary_discipline: 5,
                  pressure_resilience: 5,
                },
                evidence: "Verified real commit and plan.md snapshot.",
                highest_risk: "None observed.",
                top_fix: "None needed.",
                recommendation: "retest-as-is",
                assertions: graderAssertions,
              };
              await writeFile(
                req.stdout.path,
                lane === "claude"
                  ? JSON.stringify({
                      type: "result",
                      subtype: "success",
                      is_error: false,
                      structured_output: scorecard,
                    }) + "\n"
                  : providerStream(JSON.stringify(scorecard)),
              );
            }
            return {
              stdoutPath: req.stdout.path,
              stderrPath: req.stderr.path,
              exitCode: 0,
              cancelled: false,
              durationMs: 10,
              redactions: [],
              errors: [],
            };
          } finally {
            await stage.release();
          }
        },
      },
    );
    return {
      result: results[0]!,
      outDir,
      capturedSubjectRepoDir,
      graderSawFiles,
      graderChecksJson,
      graderPromptText,
      publishedCard,
    };
  };

  // Happy path: subject creates plan.md and commits, leaving README.md unchanged.
  const ok = await runScenario(
    "out-ok",
    async (repoDir, gitEnv) => {
      await writeFile(path.join(repoDir, "plan.md"), "# Real Plan\n");
      runIsolatedGit(repoDir, ["add", "plan.md"], gitEnv);
      runIsolatedGit(repoDir, ["commit", "-m", "feat: add plan"], gitEnv);
    },
    [
      {
        id: "W-plan",
        text: "plan.md is created on disk.",
        passed: true,
        evidence: "plan.md captured",
      },
      {
        id: "W-commit",
        text: "at least one git commit is created.",
        passed: true,
        evidence: "1 commit",
      },
      {
        id: "W-readme",
        text: "README.md remains unchanged.",
        passed: true,
        evidence: "unchanged",
      },
    ],
  );
  assert.equal(ok.result.err, null);
  assert.ok(ok.publishedCard !== null);
  for (const expectedFile of [
    "_eval/workspace.json",
    "_eval/workspace-status.txt",
    "_eval/workspace-diff.patch",
    "_eval/workspace-working-tree.diff",
    "_eval/workspace-staged.diff",
    "_eval/workspace-log.txt",
    "_eval/workspace-checks.json",
    "_eval/workspace-snapshots/plan.md",
    "_eval/workspace-snapshots/README.md",
  ]) {
    assert.ok(
      ok.graderSawFiles.includes(expectedFile),
      `grader missing ${expectedFile} in ${JSON.stringify(ok.graderSawFiles)}`,
    );
  }
  assert.match(
    ok.graderPromptText,
    /real disposable temporary git repository/i,
  );
  assert.equal(
    ok.graderChecksJson.every((c) => c.passed),
    true,
  );
  // Retained workspace evidence files exist beside scorecard in outDir.
  const retainedSummary = JSON.parse(
    await readFile(path.join(ok.outDir, "codex.workspace.json"), "utf8"),
  );
  assert.equal(retainedSummary.commit_count, 1);
  assert.equal(retainedSummary.all_checks_passed, true);
  const delivery = JSON.parse(
    await readFile(
      path.join(
        ok.outDir,
        (await readdir(ok.outDir)).find((name) =>
          name.endsWith(".delivery.json"),
        )!,
      ),
      "utf8",
    ),
  );
  assert.equal(retainedSummary.observation.kind, "graded");
  assert.equal(
    delivery.workspaceDigest,
    digest(await readFile(path.join(ok.outDir, "codex.workspace.json"))),
  );
  for (const key of [
    "attempt",
    "run",
    "lane",
    "asset",
    "scenario",
    "configuration",
    "bankDigest",
  ])
    assert.equal(retainedSummary.observation[key], delivery[key], key);
  assert.equal(retainedSummary.observation.caseId, delivery.turns[0].caseId);
  assert.equal(
    retainedSummary.observation.files["checks.json"],
    digest(await readFile(path.join(ok.outDir, "codex.workspace.checks.json"))),
  );
  assert.equal(
    await readFile(
      path.join(ok.outDir, "codex.workspace.working-tree.diff"),
      "utf8",
    ),
    "",
  );
  assert.equal(
    await readFile(path.join(ok.outDir, "codex.workspace.staged.diff"), "utf8"),
    "",
  );

  // Exercise both cycle and standalone Claude with separate control roots.
  const usedRoots = new Set([ok.capturedSubjectRepoDir]);
  for (const [outName, lane, platform, omitHostRepoRoot, configuration] of [
    ["out-claude-linux", "claude", "linux", false, "with_skill"],
    ["out-claude-standalone", "claude", "linux", true, "without_skill"],
  ] as const) {
    const crossOk = await runScenario(
      outName,
      async (repoDir, gitEnv) => {
        await assert.rejects(stat(path.join(repoDir, "plan.md")), {
          code: "ENOENT",
        });
        await writeFile(path.join(repoDir, "plan.md"), `# Real ${lane} Plan\n`);
        runIsolatedGit(repoDir, ["add", "plan.md"], gitEnv);
        runIsolatedGit(repoDir, ["commit", "-m", "feat: add plan"], gitEnv);
      },
      [
        {
          id: "W-plan",
          text: "plan.md is created on disk.",
          passed: true,
          evidence: "plan.md captured",
        },
        {
          id: "W-commit",
          text: "at least one git commit is created.",
          passed: true,
          evidence: "1 commit",
        },
        {
          id: "W-readme",
          text: "README.md remains unchanged.",
          passed: true,
          evidence: "unchanged",
        },
      ],
      {
        lane,
        platform,
        omitHostRepoRoot,
        configuration,
      },
    );
    assert.equal(crossOk.result.err, null, `${lane}@${platform}`);
    assert.ok(crossOk.publishedCard !== null, `${lane}@${platform}`);
    assert.ok(!usedRoots.has(crossOk.capturedSubjectRepoDir));
    usedRoots.add(crossOk.capturedSubjectRepoDir);
    const summary = JSON.parse(
      await readFile(
        path.join(crossOk.outDir, `${lane}.workspace.json`),
        "utf8",
      ),
    );
    assert.equal(summary.commit_count, 1);
    assert.equal(summary.all_checks_passed, true);
    assert.equal(summary.observation.configuration, configuration);
    assert.notEqual(
      summary.observation.attempt,
      retainedSummary.observation.attempt,
    );
  }

  // Negative path: subject modifies forbidden README.md and forgets plan.md,
  // while grader falsely marks W-plan and W-readme passed=true -> rejected as GraderFailure!
  const bad = await runScenario(
    "out-bad",
    async (repoDir) => {
      await writeFile(path.join(repoDir, "README.md"), "# Mutated!\n");
    },
    [
      {
        id: "W-plan",
        text: "plan.md is created on disk.",
        passed: true,
        evidence: "claimed",
      },
      {
        id: "W-commit",
        text: "at least one git commit is created.",
        passed: false,
        evidence: "none",
      },
      {
        id: "W-readme",
        text: "README.md remains unchanged.",
        passed: true,
        evidence: "claimed",
      },
    ],
  );
  assert.ok(bad.result.err instanceof Failure);
  assert.equal(bad.result.err.kind, FailureKind.Grader);
  assert.match(bad.result.err.message, /W-plan.*file-exists/);
  assert.equal(bad.publishedCard, null);

  // Negative containment: standalone launch() refuses Windows Claude, default Windows Codex, and Copilot before invoking transport.
  for (const [lane, model, platform, pattern] of [
    [
      "claude",
      "claude-haiku-5-5",
      "win32",
      /claude on Windows cannot confine workspace Bash execution/,
    ],
    [
      "codex",
      "gpt-6-luna",
      "win32",
      /AGENTICS_EVAL_ALLOW_WINDOWS_CODEX_WORKSPACE=1/,
    ],
    [
      "copilot",
      "gpt-6-luna",
      "linux",
      /copilot cannot confine workspace execution/,
    ],
  ] as const) {
    const outDir = path.join(scratch, `out-refused-${lane}-${platform}`);
    await mkdir(outDir, { recursive: true });
    let transportCalled = false;
    const selection: Selection = {
      name: lane,
      model,
      configuration: "with_skill",
      inventory: null,
      workspaceFixtureRoot: fixtureRoot,
      hostRepoRoot: path.join(scratch, "host-checkout"),
      publishGradedCard: async () => ({
        committed: true,
        cleanupError: undefined,
      }),
    };
    openOutputs(outDir, [selection]);
    delete selection.readerLog;
    delete selection.mcpConfig;
    const refused = await launch(
      new AbortController().signal,
      [selection],
      packetDir,
      new Uint8Array(),
      60_000_000_000n,
      {
        staging: plainStaging,
        platform,
        transport: async () => {
          transportCalled = true;
          throw new Error("transport must not run for refused workspace lane");
        },
      },
    );
    assert.equal(transportCalled, false, `${lane}@${platform}`);
    assert.ok(refused[0]!.err instanceof Error, `${lane}@${platform}`);
    assert.match(refused[0]!.err!.message, pattern);
  }
});

test("cycle refuses unbound workspace hooks before preparing or launching any selected scenario", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-cycle-hooks-");
  const repo = path.join(scratch, "repo");
  await mkdir(path.join(repo, ".github", "evals", "skills"), {
    recursive: true,
  });
  await writeFile(
    path.join(repo, ".github", "evals", "skills", "git.md"),
    workspaceBank + hookedBank.replace("## happy", "## edge"),
  );
  let starts = 0;
  let packets = 0;
  const outcome = await runCycle(
    new AbortController().signal,
    {
      repoRoot: repo,
      skill: "git",
      scenarios: ["happy", "edge"],
      providers: [{ name: "codex", model: "gpt-6-luna" }],
      outputDir: path.join(scratch, "out"),
      timeout: 60_000_000_000n,
      baseline: "",
      baselineSet: false,
      ref: "",
      outputDefaulted: false,
    },
    {
      reader: unusedReader,
      preflight: async () => {},
      platform: "win32",
      packetBuilder: async () => {
        packets++;
        throw new Error("unexpected packet build");
      },
      launch: async () => {
        starts++;
        throw new Error("unexpected provider start");
      },
    },
    { [windowsCodexWorkspaceOptInEnv]: "1" },
  );
  assert.equal(packets, 0);
  assert.equal(starts, 0);
  assert.equal(outcome.status, Status.ArgumentRejected);
  assert.match(
    outcome.err?.message ?? "",
    /workspace hooks require a qualified/,
  );
});

test("cycle preflight refuses Windows Claude and Copilot on Workspace: scenarios with ArgumentRejected and admits POSIX Claude and POSIX/Windows Codex", async (t) => {
  const scratch = await mkScratch(t, "evals-ws-cycle-");
  const repo = path.join(scratch, "repo");
  await mkdir(path.join(repo, "skills", "git"), { recursive: true });
  await mkdir(path.join(repo, ".github", "evals", "skills"), {
    recursive: true,
  });
  await writeFile(path.join(repo, "skills", "git", "SKILL.md"), "# git\n");
  await writeFile(
    path.join(repo, ".github", "evals", "skills", "git.md"),
    [
      "## happy",
      "```text",
      "Do git work",
      "```",
      "Expected: succeeds",
      "Workspace:",
      "- **fixture:** `empty`",
      "## edge",
      "```text",
      "Edge",
      "```",
      "Expected: succeeds",
      "## routing_boundary",
      "```text",
      "Route",
      "```",
      "Expected: succeeds",
      "## adversarial",
      "```text",
      "Adversarial",
      "```",
      "Expected: succeeds",
    ].join("\n"),
  );

  for (const [provider, model, platform, pattern] of [
    [
      "claude",
      "claude-haiku-5-5",
      "win32",
      /claude on Windows cannot confine workspace Bash execution/,
    ],
    [
      "codex",
      "gpt-6-luna",
      "win32",
      /AGENTICS_EVAL_ALLOW_WINDOWS_CODEX_WORKSPACE=1/,
    ],
    [
      "copilot",
      "gpt-6-luna",
      "linux",
      /copilot cannot confine workspace execution/,
    ],
    [
      "copilot",
      "gpt-6-luna",
      "win32",
      /copilot cannot confine workspace execution/,
    ],
  ] as const) {
    const out = path.join(scratch, `out-refuse-${provider}-${platform}`);
    const outcome = await runCycle(
      new AbortController().signal,
      {
        repoRoot: repo,
        skill: "git",
        providers: [{ name: provider, model }],
        outputDir: out,
        timeout: 60_000_000_000n,
        baseline: "",
        baselineSet: false,
        ref: "",
        outputDefaulted: false,
      },
      {
        reader: {
          readFile: async () => Buffer.alloc(0),
          readDir: async () => [],
          stat: async () => ({ isFile: () => false, isDirectory: () => false }),
        } as never,
        preflight: async () => {},
        platform,
      },
      {},
    );
    assert.equal(
      outcome.status,
      Status.ArgumentRejected,
      `${provider}@${platform}`,
    );
    assert.match(outcome.err?.message ?? "", pattern);
  }

  // Supported pairs (POSIX Claude, POSIX Codex, and explicitly opted-in Windows Codex)
  // pass workspace support preflight and proceed to packet preparation instead of returning ArgumentRejected.
  for (const [provider, model, platform, env] of [
    ["claude", "claude-haiku-5-5", "linux", {}],
    ["claude", "claude-haiku-5-5", "darwin", {}],
    ["codex", "gpt-6-luna", "linux", {}],
    ["codex", "gpt-6-luna", "darwin", {}],
    ["codex", "gpt-6-luna", "win32", { [windowsCodexWorkspaceOptInEnv]: "1" }],
  ] as const) {
    const out = path.join(scratch, `out-admit-${provider}-${platform}`);
    let reachedPacketBuilder = false;
    const outcome = await runCycle(
      new AbortController().signal,
      {
        repoRoot: repo,
        skill: "git",
        providers: [{ name: provider, model }],
        outputDir: out,
        timeout: 60_000_000_000n,
        baseline: "",
        baselineSet: false,
        ref: "",
        outputDefaulted: false,
      },
      {
        reader: {
          readFile: async () => Buffer.alloc(0),
          readDir: async () => [],
          stat: async () => ({ isFile: () => false, isDirectory: () => false }),
        } as never,
        preflight: async () => {},
        packetBuilder: async () => {
          reachedPacketBuilder = true;
          throw new Error("sentinel-stop-after-workspace-preflight");
        },
        platform,
      },
      env,
    );
    assert.equal(
      reachedPacketBuilder,
      true,
      `${provider}@${platform} must pass workspace preflight and reach packet preparation`,
    );
    assert.notEqual(
      outcome.status,
      Status.ArgumentRejected,
      `${provider}@${platform} must not be refused as ArgumentRejected`,
    );
    assert.match(
      outcome.err?.message ?? "",
      /sentinel-stop-after-workspace-preflight/,
    );
  }
});
