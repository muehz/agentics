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
  for (const { phase, file, next, cells } of examples) {
    test(
      `${phase} ${shell} passes literal flow cells and stops on failure`,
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
        const block = Array.from(fences).find(
          ([, language, body]) =>
            language === (bash ? "bash" : "powershell") &&
            body?.startsWith(prefix),
        )?.[2];
        assert.ok(block, `missing executable ${shell} example for ${phase}`);
        const cwd = mkdtempSync(path.join(tmpdir(), "flow-shell-"));
        t.after(() => rmSync(cwd, { recursive: true, force: true }));
        // Replace only the executable so native argument passing stays observable.
        writeFileSync(
          path.join(cwd, "record.cjs"),
          "console.log(JSON.stringify(process.argv.slice(2))); process.exitCode = Number(process.env.RECORD_EXIT);",
        );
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
        };
        const setup = bash
          ? ""
          : Object.keys(data)
              .map((key) => `$${key} = $env:${key}\n`)
              .join("");
        const script =
          setup + block.replace(/^agx /m, "node record.cjs ") + "\nexit 0";
        for (const code of [0, 17]) {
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
          assert.equal(result.status, code, result.stderr);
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
