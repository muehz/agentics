import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { repoRoot } from "../../check.ts";

const skills = path.join(repoRoot(import.meta.dirname), "skills");
const commands = "execute/references/flow-commands.md";
function prose(file: string): string {
  return readFileSync(path.join(skills, file), "utf8").replace(/\s+/g, " ");
}

// These callers are instructions. Check the stop in each caller and follow
// its link to the rule that permits the next action after recovery.
const callers = {
  "intent/SKILL.md": "staging and handoff",
  "intent/references/brief.md": "staging and handoff",
  "spec/SKILL.md": "review and handoff",
  "decompose/SKILL.md": "staging and handoff",
  "execute/SKILL.md": "dependent dispatch",
  "gate/SKILL.md": "staging and completion",
  "gate/references/emission.md": "staging and completion",
};

for (const [file, action] of Object.entries(callers)) {
  const link = path.posix.relative(path.posix.dirname(file), commands);
  for (const outcome of ["write refusal", "partial write"]) {
    test(`${file} blocks ${action} on ${outcome}`, () => {
      const stop = prose(file).match(
        /On ([^.]+?), stop ([^.]+?) until \[recovery\]\(([^)]+)\)/,
      );
      assert.ok(stop, `missing write stop in ${file}`);
      assert.ok(stop[1]?.split(" or ").includes(outcome), outcome);
      assert.equal(stop[2], action);
      assert.equal(stop[3], `${link}#write-recovery`);
    });
  }
}

const recovery =
  prose(commands).split("### Write recovery ")[1]?.split(" ##")[0] ?? "";
test("native write failure stops dependent work even with current approval", () => {
  assert.match(recovery, /immediately check .*?\$\?.*?\$LASTEXITCODE/);
  assert.match(recovery, /nonzero.*?phase, target and actionable helper error/);
  assert.match(
    recovery,
    /stop dependent work even if approval reads `current`/,
  );
});

test("distinguish refusal, uncertain state append and missing local receipts", () => {
  assert.match(recovery, /refusal before append leaves no row/);
  assert.match(recovery, /state write failed.*?inspect `state.tsv`/);
  assert.match(recovery, /partial write.*?keep the row.*?ledger.*?plan-source/);
  assert.match(
    recovery,
    /Before retry.*?flow status.*?flow audit.*?local receipts/,
  );
});

test("retry only the recording, preserving authority and review evidence", () => {
  assert.match(
    recovery,
    /fresh confirmation if .*?identity or consent is uncertain/,
  );
  assert.match(
    recovery,
    /only the affected recording.*?original guard and evidence/,
  );
  assert.match(
    recovery,
    /original `dispatched` and `returned`.*?Never redispatch/,
  );
  assert.match(
    recovery,
    /Resume only after verifying the row and all required receipts/,
  );
});
