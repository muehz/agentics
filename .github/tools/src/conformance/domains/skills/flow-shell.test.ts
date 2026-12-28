import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  findInterpreter,
  requireInterpreter,
} from "../../../entrypoint/interpreters.ts";
import { repoRoot } from "../../check.ts";

const branch = "topic/O'Brien-$team!";
const decision = 'Keep "A & B", don\'t expand $HOME; cost $5!';
const folder = "docs/work folder";
const hash = "a".repeat(40);
const examples = [
  {
    phase: "intent",
    file: "capture-procedures",
    next: "intent record the challenge result",
    cells: ["waive", "diagnose " + branch, "ok", decision, "none"],
  },
  {
    phase: "spec",
    file: "draft-writing",
    next: "spec revise the spec",
    cells: [
      "approve",
      "spec.md",
      "declined",
      decision + " text=" + hash,
      "none",
    ],
  },
  {
    phase: "decompose",
    file: "save-and-stage",
    next: "decompose ask for approval",
    cells: ["challenge", "plan.md", "ok", decision, "plan.md"],
  },
  ...["ok", "declined", "pending", "skipped"].map((challenge) => ({
    phase: "decompose",
    file: "save-and-stage",
    challenge,
    next:
      challenge === "pending"
        ? "decompose answer the open challenge questions"
        : "decompose ask for approval",
    cells: ["challenge", "plan.md", challenge, decision, "plan.md"],
  })),
  {
    phase: "execute",
    file: "run-template",
    next: "execute run wave 1",
    cells: ["enter", "run", "ok", decision, "mode=pair branch=" + branch],
  },
  {
    phase: "gate",
    file: "branch/propose-and-execute",
    next: "done",
    cells: ["branch", branch, "ok", decision, "pr=42"],
  },
];

for (const shell of ["bash", "pwsh"] as const) {
  const skip = requireInterpreter(shell);
  for (const example of examples) {
    const { phase, file, next, cells } = example;
    const challenge = "challenge" in example ? example.challenge : undefined;
    test(
      `${phase} ${shell} ${challenge ? "challenge procedure: " + challenge : "passes literal flow cells and stops on failure"}`,
      { skip },
      (t) => {
        const interpreter = findInterpreter(shell);
        assert.ok(interpreter);
        const markdown = readFileSync(
          path.join(
            repoRoot(import.meta.dirname),
            "skills",
            phase,
            "references",
            file + ".md",
          ),
          "utf8",
        ).replaceAll("\r\n", "\n");
        const bash = shell === "bash";
        const fences = markdown.matchAll(
          /^```(bash|powershell)\n([\s\S]*?)^```$/gm,
        );
        const prefix = bash
          ? `agx flow log ${phase} ${cells[0]} `
          : `$cells = @('flow', 'log', '${phase}', '${cells[0]}',`;
        // Exercise the conditional and its native failure handler in the longer
        // save procedures, independently of their storage and staging steps.
        const conditional = bash
          ? /^if \[ "\$CHALLENGE_RAN" .*?^fi$/ms
          : /^if \(\$ChallengeRan\) \{.*?^\}$/ms;
        const blocks = Array.from(fences)
          .filter(([, language]) => language === (bash ? "bash" : "powershell"))
          .map(([, , body]) => body ?? "");
        const block = challenge
          ? blocks.map((body) => body.match(conditional)?.[0]).find(Boolean)
          : blocks.find((body) => body.startsWith(prefix));
        assert.ok(block, `missing executable ${shell} example for ${phase}`);
        const cwd = mkdtempSync(path.join(tmpdir(), "flow-shell-"));
        t.after(() => rmSync(cwd, { recursive: true, force: true }));
        // Replace only the executable so native argument passing stays observable.
        writeFileSync(
          path.join(cwd, "record.cjs"),
          "console.log(JSON.stringify(process.argv.slice(2))); process.exitCode = Number(process.env.RECORD_EXIT);",
        );
        const skipped = challenge === "skipped";
        const data = {
          branch,
          decision,
          folder,
          hash,
          next,
          mode: "pair",
          mode_reason: decision,
          status: "ok",
          evidence: "pr=42",
          CHALLENGE_RAN: skipped ? "0" : "1",
          CHALLENGE_RESULT: challenge ?? "",
          CHALLENGE_NEXT: next,
        };
        const setup = bash
          ? ""
          : Object.keys(data)
              .map((key) => `$${key} = $env:${key}\n`)
              .join("");
        const bindings =
          challenge && !bash
            ? "$ChallengeRan = $CHALLENGE_RAN -eq '1'\n$ChallengeResult = $CHALLENGE_RESULT\n$ChallengeNext = $CHALLENGE_NEXT\n"
            : "";
        const script =
          setup +
          bindings +
          block.replace(/\bagx /, "node record.cjs ") +
          "\nexit 0";
        for (const code of skipped ? [0] : [0, 17]) {
          const result: SpawnSyncReturns<string> = spawnSync(
            interpreter,
            bash
              ? ["-c", script]
              : ["-NoProfile", "-NonInteractive", "-Command", script],
            {
              cwd,
              encoding: "utf8",
              env: { ...process.env, ...data, RECORD_EXIT: String(code) },
            },
          );
          assert.ifError(result.error);
          assert.equal(
            result.status,
            challenge && code ? 1 : code,
            result.stderr,
          );
          if (skipped) {
            assert.equal(result.stdout, "");
            continue;
          }
          if (challenge && code)
            assert.match(
              result.stderr,
              /challenge row not written; stop and report/,
            );
          assert.deepEqual(JSON.parse(result.stdout), [
            "flow",
            "log",
            phase,
            ...cells,
            next,
            "--folder",
            folder,
          ]);
        }
      },
    );
  }
}
