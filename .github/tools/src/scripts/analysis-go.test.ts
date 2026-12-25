// Offline process controls and the real Go fixtures run by npm run check:go.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { checkGoTool, runGoChecks, runGoChecksAsync } from "./analysis-go.ts";

const deadcodeMetadata =
  "\tpath\tgolang.org/x/tools/cmd/deadcode\n\tmod\tgolang.org/x/tools\tv0.51.0\th1:sum\n";
const staticcheckMetadata =
  "\tpath\thonnef.co/go/tools/cmd/staticcheck\n\tmod\thonnef.co/go/tools\tv0.8.2\th1:sum\n";

test("deadcode findings with exit zero still fail the check and identify the source", () => {
  const result = checkGoTool("deadcode", "bin", "module", (command) => ({
    status: 0,
    stdout:
      command === "go"
        ? deadcodeMetadata
        : "sub\\main.go:4:6: unreachable func: Orphan\n",
    stderr: "",
  }));
  assert.deepEqual(result, {
    exitCode: 1,
    messages: ["deadcode: sub/main.go:4:6: unreachable func: Orphan"],
  });
});

test("a different module, command or version fails before executing the analyzer", () => {
  for (const metadata of [
    deadcodeMetadata.replace("v0.51.0", "v0.51.01"),
    deadcodeMetadata.replace("cmd/deadcode", "cmd/other"),
    deadcodeMetadata.replace("mod\tgolang.org/x/tools", "mod\tother"),
  ]) {
    const result = checkGoTool("deadcode", "bin", "module", (command) => {
      assert.equal(command, "go", "unverified binary executed");
      return { status: 0, stdout: metadata, stderr: "" };
    });
    assert.deepEqual(result, {
      exitCode: 2,
      messages: ["deadcode: expected golang.org/x/tools/cmd/deadcode@v0.51.0"],
    });
  }
});

test("an unavailable tool, killed process or failed status is never a clean run or finding", () => {
  const metadata = { status: 0, stdout: deadcodeMetadata, stderr: "" };
  for (const [failure, reason] of [
    [{ status: null, error: new Error("ENOENT") }, "ENOENT"],
    [{ status: null, signal: "SIGTERM" }, "SIGTERM"],
    [{ status: 1, stderr: "load failed" }, "exit 1: load failed"],
    [
      { status: 2, stdout: "main.go:4:6: unreachable func: Orphan" },
      "exit 2: main.go:4:6: unreachable func: Orphan",
    ],
    [
      { status: 0, stderr: "warning: no packages" },
      "exit 0: warning: no packages",
    ],
    [{ status: 0, stdout: "unexpected" }, "exit 0: unexpected"],
  ] as const) {
    const result = checkGoTool("deadcode", "bin", "module", (command) =>
      command === "go" ? metadata : { stdout: "", stderr: "", ...failure },
    );
    assert.deepEqual(result, {
      exitCode: 2,
      messages: [`deadcode: analysis failed (${reason})`],
    });
  }
  const missing = checkGoTool("deadcode", "bin", "module", () => ({
    ...metadata,
    status: 1,
    stderr: "missing binary",
    stdout: "",
  }));
  assert.deepEqual(missing, {
    exitCode: 2,
    messages: ["deadcode: version check failed (exit 1: missing binary)"],
  });
});

const hooks = resolve(import.meta.dirname, "../../../../hooks/go");
const runner = ".github/tools/src/scripts/analysis-go.ts";

test("check:go runs the standard CLI without --qualify-only", () => {
  const manifest = JSON.parse(
    readFileSync(resolve(hooks, "../../package.json"), "utf8"),
  );
  assert.equal(manifest.scripts["check:go"], `node ${runner}`);
});

test("a failed install identifies the pin's tool and stops before qualification", () => {
  const result = runGoChecks(true, (command, args) => {
    assert.equal(command, "go");
    assert.equal(args[0], "install");
    return { status: 1, stdout: "", stderr: "cannot fetch tool" };
  });
  assert.deepEqual(result, {
    exitCode: 2,
    messages: ["staticcheck: install failed (exit 1: cannot fetch tool)"],
  });
});

test("staticcheck package errors with exit one are tool failures", () => {
  const result = checkGoTool("staticcheck", "bin", "module", (command) =>
    command === "go"
      ? { status: 0, stdout: staticcheckMetadata, stderr: "" }
      : {
          status: 1,
          stdout: "main.go:4:3: undefined: run (compile)",
          stderr: "",
        },
  );
  assert.deepEqual(result, {
    exitCode: 2,
    messages: [
      "staticcheck: analysis failed (exit 1: main.go:4:3: undefined: run (compile))",
    ],
  });
});

test("the root check installs both pins in isolation and rejects failed qualification", () => {
  const installs: string[] = [];
  const result = runGoChecks(false, (command, args, cwd, extra) => {
    assert.notEqual(cwd, hooks);
    if (command === "go") {
      assert.equal(extra?.GOBIN, cwd);
      installs.push(args.join(" "));
      return { status: 0, stdout: "", stderr: "" };
    }
    assert.equal(command, process.execPath);
    assert.equal(extra?.AGX_GO_ANALYSIS_BIN, cwd);
    return { status: 1, stdout: "fixtures failed", stderr: "" };
  });
  assert.deepEqual(installs, [
    "install honnef.co/go/tools/cmd/staticcheck@v0.8.2",
    "install golang.org/x/tools/cmd/deadcode@v0.51.0",
  ]);
  assert.deepEqual(result, {
    exitCode: 2,
    messages: ["check:go: qualification failed (exit 1: fixtures failed)"],
  });
});

// The regular suite stays offline. The installer runs this same file with both binaries available.
const installed = process.env.AGX_GO_ANALYSIS_BIN;
if (installed) {
  const goVersion = /^go (\S+)/m.exec(
    readFileSync(join(hooks, "go.mod"), "utf8"),
  )![1]!;
  test("the standard CLI rejects findings in hooks/go after qualification passes", (t) => {
    const root = mkdtempSync(join(tmpdir(), "go-analysis-cli-"));
    t.after(() => rmSync(root, { force: true, recursive: true }));
    const module = join(root, "hooks/go");
    const scripts = join(root, ".github/tools/src/scripts");
    mkdirSync(module, { recursive: true });
    mkdirSync(scripts, { recursive: true });
    copyFileSync(
      join(import.meta.dirname, "analysis-go.ts"),
      join(root, runner),
    );
    // Keep the nested qualification successful without invoking this test recursively.
    writeFileSync(
      join(scripts, "analysis-go.test.ts"),
      'import "node:test";\n',
    );
    writeFileSync(
      join(module, "go.mod"),
      `module example.org/fixture\n\ngo ${goVersion}\n`,
    );
    writeFileSync(
      join(module, "main.go"),
      "package main\nfunc main() {}\nfunc unusedInHooks() {}\n",
    );
    // go install looks up deprecations even for cached pins. Serve those from the outer install.
    const cache = execFileSync("go", ["env", "GOMODCACHE"], {
      encoding: "utf8",
    }).trim();
    const result = spawnSync(process.execPath, [runner], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        GOPROXY: pathToFileURL(join(cache, "cache/download")).href,
      },
    });
    assert.ifError(result.error);
    const output = result.stdout + result.stderr;
    assert.equal(result.status, 1, output);
    assert.match(
      output,
      /staticcheck: main\.go:3:6: func unusedInHooks is unused \(U1000\)/,
    );
    assert.match(
      output,
      /deadcode: main\.go:3:6: unreachable func: unusedInHooks/,
    );
  });
  test("a missing binary and a renamed staticcheck fail at different verification steps", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "go-analysis-"));
    t.after(() => rmSync(dir, { force: true, recursive: true }));
    const missing = checkGoTool("deadcode", dir, dir);
    assert.equal(missing.exitCode, 2);
    assert.match(missing.messages[0]!, /^deadcode: version check failed/);
    const suffix = process.platform === "win32" ? ".exe" : "";
    copyFileSync(
      join(installed, "staticcheck" + suffix),
      join(dir, "deadcode" + suffix),
    );
    assert.deepEqual(checkGoTool("deadcode", dir, dir), {
      exitCode: 2,
      messages: ["deadcode: expected golang.org/x/tools/cmd/deadcode@v0.51.0"],
    });
  });
  for (const tool of ["deadcode", "staticcheck"] as const) {
    test(`${tool} includes a test-only caller and reports an unused function`, (t) => {
      const dir = mkdtempSync(join(tmpdir(), "go-analysis-"));
      t.after(() => rmSync(dir, { force: true, recursive: true }));
      writeFileSync(
        join(dir, "go.mod"),
        `module example.org/fixture\n\ngo ${goVersion}\n`,
      );
      const clean = "package main\nfunc main() {}\nfunc helper() {}\n";
      writeFileSync(join(dir, "main.go"), clean);
      writeFileSync(
        join(dir, "main_test.go"),
        'package main\nimport "testing"\nfunc TestHelper(t *testing.T) { helper() }\n',
      );
      assert.deepEqual(checkGoTool(tool, installed, dir), {
        exitCode: 0,
        messages: [],
      });
      writeFileSync(join(dir, "main.go"), clean + "func orphan() {}\n");
      const finding =
        tool === "deadcode"
          ? "unreachable func: orphan"
          : "func orphan is unused (U1000)";
      assert.deepEqual(checkGoTool(tool, installed, dir), {
        exitCode: 1,
        messages: [`${tool}: main.go:4:6: ${finding}`],
      });
    });
  }
}

test("the module run reports both tools and gives tool errors precedence over findings", () => {
  const result = runGoChecks(false, (command, args, cwd) => {
    const clean = { status: 0, stdout: "", stderr: "" };
    if (command === process.execPath || args[0] === "install") return clean;
    if (command === "go") {
      assert.deepEqual(args.slice(0, 2), ["version", "-m"]);
      return {
        ...clean,
        stdout: args[2]?.includes("staticcheck")
          ? staticcheckMetadata
          : deadcodeMetadata,
      };
    }
    assert.equal(cwd, hooks);
    if (command.includes("staticcheck")) {
      assert.deepEqual(args, ["-tests", "./..."]);
      return {
        ...clean,
        status: 1,
        stdout: "main_test.go:3:6: func unused is unused (U1000)\n",
      };
    }
    assert.deepEqual(args, ["-test", "./..."]);
    return { ...clean, status: 1, stderr: "no main packages" };
  });
  assert.equal(result.exitCode, 2);
  assert.deepEqual(result.messages.slice(-2), [
    "staticcheck: main_test.go:3:6: func unused is unused (U1000)",
    "deadcode: analysis failed (exit 1: no main packages)",
  ]);
});

test("runGoChecksAsync runs both installs and both scans concurrently in deterministic order", async () => {
  let activeInstalls = 0;
  let peakInstalls = 0;
  let activeScans = 0;
  let peakScans = 0;
  const result = await runGoChecksAsync(false, async (command, args, cwd) => {
    const clean = { status: 0, stdout: "", stderr: "" };
    if (command === "go" && args[0] === "install") {
      activeInstalls++;
      peakInstalls = Math.max(peakInstalls, activeInstalls);
      // Finish deadcode before staticcheck to prove output stays staticcheck-first.
      await new Promise((r) =>
        setTimeout(r, args[1]?.includes("staticcheck") ? 30 : 5),
      );
      activeInstalls--;
      return clean;
    }
    if (command === process.execPath) return { ...clean, stdout: "ok" };
    if (command === "go" && args[0] === "version") {
      return {
        ...clean,
        stdout: args[2]?.includes("staticcheck")
          ? staticcheckMetadata
          : deadcodeMetadata,
      };
    }
    assert.equal(cwd, hooks);
    activeScans++;
    peakScans = Math.max(peakScans, activeScans);
    await new Promise((r) =>
      setTimeout(r, command.includes("staticcheck") ? 30 : 5),
    );
    activeScans--;
    if (command.includes("staticcheck")) {
      return {
        ...clean,
        status: 1,
        stdout: "main_test.go:3:6: func unused is unused (U1000)\n",
      };
    }
    return { ...clean, status: 1, stderr: "no main packages" };
  });
  assert.equal(peakInstalls, 2, "installs should run concurrently");
  assert.equal(peakScans, 2, "tool scans should run concurrently");
  assert.equal(result.exitCode, 2);
  assert.deepEqual(result.messages, [
    "staticcheck v0.8.2",
    "deadcode v0.51.0",
    "ok",
    "staticcheck: main_test.go:3:6: func unused is unused (U1000)",
    "deadcode: analysis failed (exit 1: no main packages)",
  ]);
});

test("runGoChecksAsync stops before qualification when an install fails", async () => {
  let qualified = false;
  const result = await runGoChecksAsync(true, async (command, args) => {
    if (command === process.execPath) qualified = true;
    if (args[1]?.includes("staticcheck")) {
      return { status: 1, stdout: "", stderr: "cannot fetch tool" };
    }
    return { status: 0, stdout: "", stderr: "" };
  });
  assert.equal(qualified, false);
  assert.deepEqual(result, {
    exitCode: 2,
    messages: ["staticcheck: install failed (exit 1: cannot fetch tool)"],
  });
});
