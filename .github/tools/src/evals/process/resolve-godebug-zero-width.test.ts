import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { lookPath } from "./resolve.ts";

// The Go 1.27.4 oracle at 5b18b29 established the deterministic outcomes. Its
// complementary selective results and reporting markers require stack identity.
const cases = [
  { pattern: "qxyf", allow: false },
  { pattern: "qxya", allow: false },
  { pattern: "qxyA", allow: false },
  { pattern: "qxyf0", allow: false },
  { pattern: "qxyfffffffffffffff", allow: false },
  { pattern: "q!xyf", allow: true },
  { pattern: "q!!xyf", allow: false },
  { pattern: "q!xya", allow: true },
  { pattern: "qy-xyf", allow: true },
  { pattern: "q!y-xyf", allow: false },
  { pattern: "qy-xyf-xya", allow: true },
  { pattern: "qxyf+y", allow: true },
  { pattern: "qxyf-y", allow: false },
  { pattern: "qy-xy", allow: false },
  { pattern: "qxy", allow: true },
  { pattern: "qxyfy", allow: true },
  { pattern: "qxy0", allow: true },
  { pattern: "qxyffffffffffffffff", allow: true },
  { pattern: "q0+xyf", capability: true },
  { pattern: "q1+xyf", capability: true },
  { pattern: "qy-xyf-0", capability: true },
  { pattern: "qxyf+0", capability: true },
  { pattern: "xyf", allow: false },
  { pattern: "!xyf", allow: true },
  { pattern: "vxyf", allow: false },
  { pattern: "qvxyf", allow: false },
  { pattern: "qv!xyf", allow: true },
  { pattern: "y-xyf", capability: true },
  { pattern: "!y-xyf", capability: true },
  { pattern: "xyf+y", capability: true },
  { pattern: "xyfy", capability: true },
  { pattern: "xy0", allow: true },
  { pattern: "xyf", value: "1", allow: false },
  { pattern: "qxyf", value: "1", allow: false },
  { pattern: "y-xyf", value: "1", capability: true },
] as const;

test("GODEBUG zero-width bisect conditions preserve empty and selective sets", async (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), "agentics-bisect-zero-width-"));
  const candidate = process.platform === "win32" ? "tool.exe" : "tool";
  const lookupPath = process.platform === "win32" ? "" : ".";
  try {
    fs.writeFileSync(join(dir, candidate), "never executed", { mode: 0o755 });
    for (const row of cases) {
      const debug = `execerrdot=${"value" in row ? row.value : "0"}#${row.pattern}`;
      await t.test(debug, () => {
        const lookup = () =>
          lookPath("tool", {
            platform: process.platform,
            cwd: dir,
            env: { PATH: lookupPath, PATHEXT: ".EXE", GODEBUG: debug },
          });
        if ("capability" in row) {
          assert.throws(lookup, {
            name: "GodebugBisectCapabilityError",
            code: "ERR_GODEBUG_BISECT_CAPABILITY",
            pattern: row.pattern,
            message: `GODEBUG execerrdot requires unavailable Go call-stack identity for pattern "${row.pattern}"`,
          });
        } else if (row.allow) {
          assert.equal(lookup(), candidate);
        } else {
          assert.throws(lookup, {
            name: "ExecutableLookupError",
            code: "ERR_EXEC_DOT",
            errDot: true,
            resolvedPath: candidate,
            message:
              'exec: "tool": cannot run executable found relative to current directory',
          });
        }
      });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
