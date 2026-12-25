import assert from "node:assert/strict";
import test from "node:test";
import { outputBudgets, scanOutputBudget } from "./output-budget.ts";
import { parseJsonStream } from "./response-core.ts";

const codex = outputBudgets.get("codex");

/** One Codex command event line whose output is `output`. */
function commandLine(output: string, command: unknown = "cat big.txt"): string {
  return `${JSON.stringify({
    type: "item.completed",
    item: {
      id: "item_0",
      type: "command_execution",
      command,
      aggregated_output: output,
      exit_code: 0,
      status: "completed",
    },
  })}\n`;
}

const scan = (text: string) => scanOutputBudget(codex, Buffer.from(text));

test("the codex budget is 40000 bytes", () => {
  assert.equal(codex, 40000);
});

test("outputs are measured in UTF-8 bytes, not UTF-16 units", () => {
  const over = scan(commandLine("€".repeat(13334)));
  assert.deepEqual(over, {
    over: [{ command: "cat big.txt", bytes: 40002 }],
    scanned: 1,
  });
  assert.deepEqual(scan(commandLine("€".repeat(13333))), {
    over: [],
    scanned: 1,
  });
});

test("an event that does not decode is skipped and the scan continues", () => {
  const result = scan(
    `{"type":5}\n{"type":"item.completed","item":3}\n${commandLine("x".repeat(40001))}`,
  );
  assert.deepEqual(result, {
    over: [{ command: "cat big.txt", bytes: 40001 }],
    scanned: 1,
  });
});

test("a stream error ends the scan quietly with what came before", () => {
  const after = scan(`${commandLine("x".repeat(40001))}not json {`);
  assert.equal(after.over.length, 1);
  assert.equal(after.scanned, 1);
  assert.deepEqual(scan(`not json {\n${commandLine("x".repeat(40001))}`), {
    over: [],
    scanned: 0,
  });
});

test("a command that is not a string still reports its output", () => {
  assert.deepEqual(scan(commandLine("x".repeat(40001), ["sh", "-c"])), {
    over: [{ command: "", bytes: 40001 }],
    scanned: 1,
  });
});

test("a lane with no budget, or a prototype key, scans nothing", () => {
  const raw = Buffer.from(commandLine("x".repeat(40001)));
  for (const lane of ["claude", "copilot", "constructor", "__proto__"])
    assert.deepEqual(scanOutputBudget(outputBudgets.get(lane), raw), {
      over: [],
      scanned: 0,
    });
});

test("scanOutputBudget produces identical results when given a pre-parsed stream", () => {
  const raw = Buffer.from(
    `${commandLine("ok", "echo ok")}${commandLine("x".repeat(40001), "cat big.txt")}not json {`,
  );
  assert.deepEqual(
    scanOutputBudget(codex, raw, parseJsonStream(raw)),
    scanOutputBudget(codex, raw),
  );
});
