import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { lookPath } from "./resolve.ts";

// The Go 1.27.4 oracle at 5b18b29 supplied the lookup outcomes.
// Reporting patterns and quiet selective patterns require Go's stack identity.
const cases = [
  { debug: "execerrdot=0", allow: true },
  { debug: "execerrdot=1", allow: false },
  { debug: "execerrdot=0#", allow: true },
  { debug: "execerrdot=0#invalid", allow: true },
  { debug: "execerrdot=0#q", allow: true },
  { debug: "execerrdot=0#v", allow: true },
  { debug: "execerrdot=0#!", allow: true },
  { debug: "execerrdot=0#n#y", allow: true },
  { debug: "execerrdot=0#invalid#n", allow: true },
  { debug: "execerrdot=0#y", capability: "y" },
  { debug: "execerrdot=0#n", capability: "n" },
  { debug: "execerrdot=0#qy", allow: true },
  { debug: "execerrdot=0#qn", allow: false },
  { debug: "execerrdot=0#!y", capability: "!y" },
  { debug: "execerrdot=0#!n", capability: "!n" },
  { debug: "execerrdot=0#!!y", capability: "!!y" },
  { debug: "execerrdot=0#!!n", capability: "!!n" },
  { debug: "execerrdot=0#0+1", capability: "0+1" },
  { debug: "execerrdot=0#y-y", allow: false },
  { debug: "execerrdot=0#y+0", capability: "y+0" },
  { debug: "execerrdot=0#y-0-1", allow: false },
  { debug: "execerrdot=00#invalid", allow: false },
  { debug: "execerrdot=1#invalid", allow: false },
  { debug: "execerrdot=1,execerrdot=0#invalid", allow: true },
  { debug: "execerrdot=0#invalid,execerrdot=1", allow: false },
  { debug: "execerrdot=0#n,execerrdot=0", allow: true },
  { debug: "execerrdot=0,execerrdot=0#n", capability: "n" },
  { debug: "execerrdot=0, execerrdot=1", allow: true },
  { debug: "execerrdot=0#y,execerrdot=0#n,execerrdot=0#invalid", allow: true },
  { debug: "execerrdot=0#q0", capability: "q0" },
  { debug: "execerrdot=0#q1", capability: "q1" },
  { debug: "execerrdot=0#q00", capability: "q00" },
  { debug: "execerrdot=0#q01", capability: "q01" },
  { debug: "execerrdot=0#q10", capability: "q10" },
  { debug: "execerrdot=0#q11", capability: "q11" },
] as const;

test("GODEBUG suffix parsing and last assignment for a relative executable", async (t) => {
  const dir = fs.mkdtempSync(join(tmpdir(), "agentics-lookup-godebug-"));
  const candidate = process.platform === "win32" ? "tool.exe" : "tool";
  const lookupPath = process.platform === "win32" ? "" : ".";
  try {
    fs.writeFileSync(join(dir, candidate), "never executed", { mode: 0o755 });
    for (const row of cases) {
      await t.test(row.debug, () => {
        const lookup = () =>
          lookPath("tool", {
            platform: process.platform,
            cwd: dir,
            env: { PATH: lookupPath, PATHEXT: ".EXE", GODEBUG: row.debug },
          });
        if ("capability" in row) {
          assert.throws(lookup, {
            name: "GodebugBisectCapabilityError",
            code: "ERR_GODEBUG_BISECT_CAPABILITY",
            pattern: row.capability,
            message: `GODEBUG execerrdot requires unavailable Go call-stack identity for pattern "${row.capability}"`,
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
