import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const home = process.env.HOME ?? "";
const bytes = readFileSync(0);
const expected = Buffer.from(
  ' { "hook_event_name":"PreToolUse", "tool_name":"Write", "tool_input":{"path":"é🪶.txt","note":"PRIVATE_SENTINEL"} }\r\n',
);
const { path } = JSON.parse(bytes.toString()).tool_input;
if (
  process.argv.slice(2).join(" ") !== "codex pre-tool" ||
  !home ||
  basename(home) !== "guard" ||
  !existsSync(join(dirname(home), "turn.json")) ||
  process.env.USERPROFILE !== home ||
  process.env.GIT_CONFIG_NOSYSTEM !== "1" ||
  process.env.GIT_CEILING_DIRECTORIES !== dirname(process.cwd()) ||
  process.env.OPENAI_API_KEY ||
  process.env.CODEX_HOME ||
  process.env.GIT_DIR ||
  Object.keys(process.env).some((name) =>
    /^AGENTICS_EVAL_WORKSPACE_(HOOK_ROOT|HOOK_SHA256|SOURCE_ROOT)$/i.test(name),
  ) ||
  (path === "é🪶.txt" &&
    !(
      bytes.equals(expected) ||
      (bytes.length === 1024 * 1024 &&
        bytes.subarray(0, expected.length).equals(expected) &&
        bytes.subarray(expected.length).every((byte) => byte === 32))
    ))
)
  process.exitCode = 1;
else if (path === "blocked.txt") {
  writeFileSync(join(home, "pid"), String(process.pid), { flag: "wx" });
  renameSync(join(home, "pid"), join(home, "blocked-ready"));
  // Bound an orphan if its owner dies. The interruption test fails first
  // (90 s), and the managed guard normally has a 10 s deadline.
  setTimeout(() => {
    process.exitCode = 1;
  }, 120_000);
} else if (path === "denied.txt")
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "PRIVATE_SENTINEL",
      },
    }),
  );
else if (path === "oversized.txt") process.stdout.write("{}".padEnd(65537));
else process.stdout.write("{}");
