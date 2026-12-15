import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, test } from "node:test";
import { installShims, mergeShimEnv } from "../compare/shims/install.ts";
import { buildArgv } from "./argv.ts";
import { runProvider } from "./index.ts";
import { providerGroups, providerCases } from "./run-suite-probe.ts";
import type { ProviderRequest } from "./types.ts";
const { runCancelDescendant } = createRequire(import.meta.url)(
  "../process/testing/provider-cancel-descendant-worker.ts",
) as {
  runCancelDescendant(
    directory: string,
    diagnose: (message: string) => void,
  ): Promise<void>;
};

const platform = process.platform;
assert.ok(
  (platform === "win32" &&
    process.env.AGENTICS_PROVIDER_CONTAINED === "windows-job") ||
    (platform === "linux" &&
      process.env.AGENTICS_PROVIDER_CONTAINED === "linux-namespace" &&
      process.env.AGENTICS_POSIX_LIFECYCLE_CONTAINER === "1"),
  "provider fixture requires fixed owned route; marker alone is not authority",
);
const caseTimeoutMs = platform === "win32" ? 85_000 : 65_000;
const group = process.env.AGENTICS_PROVIDER_GROUP;
assert.ok(
  (group === "all" && platform === "linux") || providerGroups.includes(group!),
  "closed provider group required",
);
const sha = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
function members() {
  return readdirSync("/proc")
    .filter((n) => /^\d+$/.test(n))
    .flatMap((pid) => {
      try {
        const fields = readFileSync(`/proc/${pid}/stat`, "utf8")
          .split(") ")
          .at(-1)!
          .split(" ");
        return ["Z", "X", "x"].includes(fields[0]!)
          ? []
          : [`${pid}:${fields[19]}`];
      } catch (e) {
        if (["ENOENT", "ESRCH"].includes((e as NodeJS.ErrnoException).code!))
          return [];
        throw e;
      }
    })
    .sort();
}
let before: string[] = [];
afterEach(() => {
  if (platform === "linux")
    assert.deepEqual(
      members(),
      before,
      "provider case left namespace members before teardown",
    );
});

for (const name of providerGroups)
  if (group === "all" || group === name)
    test(providerCases[name]!, { timeout: caseTimeoutMs }, async (t) => {
      if (platform === "linux") before = members();
      const dir = mkdtempSync(
        path.join(tmpdir(), "agentics-provider-consumer-"),
      );
      if (name === "cancel-descendant") {
        t.after(() => rmSync(dir, { recursive: true, force: true }));
        await runCancelDescendant(dir, (message) => t.diagnostic(message));
        return;
      }
      const temp = path.join(dir, "private-temp");
      mkdirSync(temp);
      const oldTemp = Object.fromEntries(
        ["TEMP", "TMP", "TMPDIR"].map((key) => [key, process.env[key]]),
      );
      for (const key of Object.keys(oldTemp)) process.env[key] = temp;
      // A host-only name outside the provider allowlist must never reach the vendor CLI.
      const hostOnly = `AGENTICS_TEST_HOST_ONLY_${randomBytes(8).toString("hex").toUpperCase()}`;
      const hostOnlyValue = `host-only-${randomBytes(8).toString("hex")}`;
      process.env[hostOnly] = hostOnlyValue;
      const oldCwd = process.cwd();
      const fds = new Set<number>();
      let abortPoll: ReturnType<typeof setInterval> | undefined;
      t.after(() => {
        if (abortPoll) clearInterval(abortPoll);
        process.chdir(oldCwd);
        delete process.env[hostOnly];
        for (const [key, value] of Object.entries(oldTemp)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
        for (const fd of fds) {
          try {
            closeSync(fd);
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "EBADF") throw e;
          }
        }
        rmSync(dir, { recursive: true, force: true });
      });
      // Worker env is sanitized by the enclosing owned runner. Restrict installer Git lookup further on Windows.
      let workerEnv = { ...process.env };
      if (platform === "win32") {
        const git = (process.env.PATH ?? "")
          .split(path.delimiter)
          .find(
            (d) => path.isAbsolute(d) && existsSync(path.join(d, "git.exe")),
          );
        assert.ok(git, "cached Git prerequisite unavailable");
        workerEnv = mergeShimEnv(workerEnv, { PATH: git });
      }
      const installed = await installShims(path.join(dir, "shims"), {
        lanes: ["claude"],
        env: workerEnv,
      });
      assert.ok(
        existsSync(
          path.join(
            installed.binDir,
            platform === "win32" ? "claude.exe" : "claude",
          ),
        ),
        "real reviewed installer prerequisite",
      );
      const packet = path.join(dir, "packet");
      mkdirSync(packet);
      writeFileSync(path.join(packet, "only.txt"), "packet");
      const bytes = Buffer.concat([
        Buffer.from("Scenario heading: provider-consumer\n"),
        Buffer.from([0, 255, 128, 13, 10]),
        Buffer.alloc(65536, 65),
      ]);
      const prompt = path.join(dir, "prompt.bin");
      writeFileSync(prompt, bytes);
      const secret = `synthetic-${randomBytes(20).toString("hex")}`;
      const script = path.join(dir, "script.json");
      const response =
        name === "exit3"
          ? { mode: "exit", code: 3 }
          : ["timeout", "parent-abort"].includes(name)
            ? { mode: "sleep", ms: 60000 }
            : name === "redaction"
              ? {
                  mode: "raw",
                  stdout: `${secret} ${secret}`,
                  stderr: Array(5).fill(secret).join(" "),
                }
              : { mode: "card" };
      if (name === "model-display") {
        // Synthetic documentation-derived envelope, never a vendor/model sample.
        // https://code.claude.com/docs/en/agent-sdk/typescript#sdkresultmessage
        // Root verified 2026-11-09. modelUsage is display only, not pin proof.
        Object.assign(response, {
          mode: "raw",
          stdout:
            JSON.stringify({
              type: "result",
              subtype: "success",
              is_error: false,
              modelUsage: { "synthetic-reported-model": {} },
              result: `answer ${secret} ${secret}`,
            }) + "\n",
          stderr: Array(5).fill(secret).join(" "),
        });
      }
      writeFileSync(
        script,
        JSON.stringify({ rules: [{ match: "", responses: [response] }] }),
      );
      const env = mergeShimEnv(workerEnv, installed.env);
      env.ANTHROPIC_API_KEY = secret;
      env.AGENTICS_EVAL_SHIM_SCRIPT = script;
      assert.equal(
        env[hostOnly],
        hostOnlyValue,
        "planted host-only name is present in the provider parent environment",
      );
      const records = installed.env.AGENTICS_EVAL_SHIM_DIR!;
      const recordsNow = () =>
        readdirSync(records).filter((n) =>
          /^claude-\d+\.record\.json$/.test(n),
        );
      const openOutput = (fileName: string) => {
        const filePath = path.join(dir, fileName);
        return { path: filePath, fd: openSync(filePath, "wx", 0o600) };
      };
      const stdoutFile = openOutput("retained.stdout"),
        stderrFile = openOutput("retained.stderr");
      fds.add(stdoutFile.fd);
      fds.add(stderrFile.fd);
      const parent = new AbortController();
      let staged: string | undefined;
      const request: ProviderRequest = {
        lane: name === "missing-lane" ? "copilot" : "claude",
        model: "controlled-model",
        packetDir: packet,
        promptFile: prompt,
        artifactWrites: [],
        env,
        timeoutMs: name === "timeout" ? 30_000 : 50_000,
        signal: parent.signal,
        cleanupTimeoutMs: 4000,
        stdout: stdoutFile,
        stderr: stderrFile,
        preExecution: async (cwd) => {
          staged = cwd;
          assert.notEqual(cwd, packet);
          assert.deepEqual(readdirSync(cwd), ["only.txt"]);
        },
      };
      if (name === "absolute-parent") {
        request.executable = path.join(
          installed.binDir,
          platform === "win32" ? "claude.exe" : "claude",
        );
        // A lane lookup cannot substitute for consuming the explicit absolute executable.
        env.PATH = "";
        const parentDir = path.join(dir, "unrelated-parent");
        mkdirSync(parentDir);
        writeFileSync(path.join(parentDir, "parent-only"), "not staged");
        process.chdir(parentDir);
      }
      if (name === "parent-abort")
        abortPoll = setInterval(() => {
          if (recordsNow().length)
            parent.abort(
              new Error("controlled parent abort after invocation record"),
            );
        }, 25);
      const result = await runProvider(request);
      if (abortPoll) {
        clearInterval(abortPoll);
        abortPoll = undefined;
      }
      // Assert the requested behavior before ownership checks, so unavailable binding is behavioral RED.
      if (name === "missing-lane") {
        assert.equal(result.failure, "process");
        assert.match(result.errors.map((e) => e.message).join("\n"), /copilot/);
        assert.equal(result.exitCode, null);
        assert.equal(staged, undefined);
        assert.deepEqual(recordsNow(), []);
      } else if (name === "exit3") {
        assert.equal(
          result.exitCode,
          3,
          "actual default provider must consume installed exit3 shim",
        );
        assert.equal(result.failure, "process");
        assert.ok(
          result.errors.some((e) =>
            e.message.includes(`exit code 3 (stderr: ${stderrFile.path})`),
          ),
        );
      } else if (name === "timeout") {
        assert.equal(result.failure, "timeout");
        assert.equal(result.cancelled, false);
      } else if (name === "parent-abort") {
        assert.equal(parent.signal.aborted, true);
        assert.equal(result.cancelled, true);
        assert.equal(result.failure, undefined);
      } else {
        assert.deepEqual(
          result.errors,
          [],
          "default binding must execute installed local shim",
        );
        assert.equal(result.exitCode, 0);
        assert.equal(result.failure, undefined);
      }
      if (name !== "missing-lane") {
        const names = recordsNow();
        assert.equal(names.length, 1, "actual invocation record required");
        const recordText = readFileSync(path.join(records, names[0]!), "utf8");
        const record = JSON.parse(recordText);
        assert.equal(record.stdinSha256, sha(bytes));
        assert.equal(record.cwd, staged);
        assert.equal(record.env.PWD, staged);
        assert.ok(
          !Object.keys(record.env).some((k) => k.toUpperCase() === hostOnly),
          "non-allowlisted host name must not reach the vendor CLI",
        );
        assert.ok(
          !recordText.includes(hostOnlyValue),
          "non-allowlisted host value must not reach the vendor CLI",
        );
        assert.equal(
          record.env.ANTHROPIC_API_KEY,
          "[MASKED]",
          "forwarded credential is recorded only as the masked value",
        );
        assert.ok(
          !recordText.includes(secret),
          "credential value never appears in the shim record",
        );
        assert.equal(record.env.AGENTICS_EVAL_SHIM_SCRIPT, script);
        assert.equal(record.env.AGENTICS_EVAL_SHIM_DIR, records);
        assert.deepEqual(record.argv, buildArgv(request));
        assert.notEqual(record.cwd, packet);
        if (name === "redaction") {
          assert.deepEqual(result.redactions, [
            { name: "ANTHROPIC_API_KEY", count: 2 },
          ]);
          assert.equal(
            readFileSync(stdoutFile.path, "utf8"),
            "[REDACTED:ANTHROPIC_API_KEY] [REDACTED:ANTHROPIC_API_KEY]",
          );
          assert.equal(
            readFileSync(stderrFile.path, "utf8"),
            Array(5).fill("[REDACTED:ANTHROPIC_API_KEY]").join(" "),
          );
        }
        if (name === "model-display") {
          assert.equal(request.model, "controlled-model");
          assert.equal(result.resolvedModel, "synthetic-reported-model");
          assert.notEqual(result.resolvedModel, request.model);
          assert.deepEqual(record.argv, [
            "-p",
            "--model",
            "controlled-model",
            "--safe-mode",
            "--no-session-persistence",
            "--output-format",
            "json",
          ]);
          assert.deepEqual(result.redactions, [
            { name: "ANTHROPIC_API_KEY", count: 2 },
          ]);
          assert.deepEqual(
            readFileSync(stdoutFile.path),
            Buffer.from(
              JSON.stringify({
                type: "result",
                subtype: "success",
                is_error: false,
                modelUsage: { "synthetic-reported-model": {} },
                result:
                  "answer [REDACTED:ANTHROPIC_API_KEY] [REDACTED:ANTHROPIC_API_KEY]",
              }) + "\n",
            ),
            "retained stdout stays the exact redacted raw envelope",
          );
          assert.equal(
            readFileSync(stderrFile.path, "utf8"),
            Array(5).fill("[REDACTED:ANTHROPIC_API_KEY]").join(" "),
          );
        }
        if (["binary", "absolute-parent"].includes(name))
          assert.ok(readFileSync(stdoutFile.path).length > 0);
      }
      for (const fd of fds)
        assert.throws(
          () => fstatSync(fd),
          { code: "EBADF" },
          "caller fd closed after every outcome",
        );
      assert.ok(
        existsSync(stdoutFile.path) && existsSync(stderrFile.path),
        "retained outputs survive",
      );
      assert.deepEqual(
        readdirSync(temp),
        [],
        "private prompt and staged resources released",
      );
      if (staged) assert.equal(existsSync(staged), false);
      t.diagnostic(
        `provider case=${name} records=${recordsNow().length} retained=true`,
      );
    });
