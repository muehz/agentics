import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  bashSkip,
  extractBashBlock,
  templateRepo,
} from "../../testing/template-run.ts";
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

const template = readFileSync(
  path.join(skills, "execute/references/run-template.md"),
  "utf8",
);
const aggregate = readFileSync(
  path.join(skills, "execute/references/aggregate-wave-review.md"),
  "utf8",
);

test("each template write propagates its native failure immediately", () => {
  const writes = [template, aggregate]
    .join("\n")
    .split(/\r?\n/)
    .filter((line) => /^agx flow (?:log|bind) /.test(line));
  assert.ok(writes.length);
  for (const write of writes) assert.match(write, /\|\| exit \$\?$/, write);
});

const pairs = [
  {
    source: aggregate,
    heading: "Aggregate wave review",
    index: 0,
    first: "waive aggregate-review",
    calls: ["waive", "verify"],
  },
  {
    source: aggregate,
    heading: "Aggregate wave review",
    index: 1,
    first: "review '<group>'",
    calls: ["review", "verify"],
  },
  {
    source: template,
    heading: "Group reviews",
    index: 0,
    first: "review 'wave-1'",
    calls: ["review", "verify"],
  },
  {
    source: template,
    heading: "Group reviews",
    index: 1,
    first: "verify 'group-wave-1'",
    calls: ["verify", "add", "commit"],
  },
  {
    source: template,
    heading: "Waived gates",
    index: 0,
    first: "commit user",
    calls: ["commit", "waive"],
  },
];

for (const { source, heading, index, first, calls } of pairs) {
  test(
    `template stops after failed ${first} and continues on success`,
    { skip: bashSkip },
    (t) => {
      const repo = templateRepo(t);
      // Take the adjacent commands exactly as published, including any guards.
      const block = extractBashBlock(source, heading, index).split("\n");
      const start = block.findIndex((line) =>
        line.startsWith("agx flow log execute " + first + " "),
      );
      assert.notEqual(start, -1, first);
      const commands = block
        .slice(start)
        .filter((line) => line && !line.startsWith("#"))
        .slice(0, 2);
      const script = [
        "set +e",
        "outcome=$1",
        'agx() { echo "$4"; local rc=$outcome; outcome=0; return "$rc"; }',
        'git() { echo "$1"; }',
        ...commands,
      ].join("\n");
      for (const status of [0, 2, 1]) {
        const result = repo.run(script, [String(status)]);
        assert.ifError(result.error);
        assert.deepEqual(
          result.stdout.trim().split(/\r?\n/),
          status === 0 ? calls : calls.slice(0, 1),
          `${first} exit ${status}: ${result.stderr}`,
        );
        assert.equal(result.status, status, result.stderr);
      }
    },
  );
}
