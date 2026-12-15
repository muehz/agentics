import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  windowsStat,
  windowsStatBatchLimit,
  windowsStatSequence,
  WindowsStatPlan,
  WindowsLstatCapabilityError,
  WindowsLstatError,
  type WindowsStatOutcome,
} from "./windows-lstat.ts";

test("negative: windowsStatSequence rejects empty and oversized batches", () => {
  assert.throws(() => windowsStatSequence([]), RangeError);
  assert.throws(
    () =>
      windowsStatSequence(
        Array.from(
          { length: windowsStatBatchLimit + 1 },
          (_, i) => `C:\\a${i}`,
        ),
      ),
    RangeError,
  );
  assert.throws(
    () => windowsStatSequence(["a"], { systemRoot: "relative" }),
    WindowsLstatCapabilityError,
  );
});

test(
  "native batch helper stops at the first file and matches single queries",
  {
    skip: process.platform !== "win32" ? "native Windows API" : false,
    timeout: 120000,
  },
  (t) => {
    const temporary = fs.mkdtempSync(join(tmpdir(), "agentics-stat-batch-"));
    t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
    fs.mkdirSync(join(temporary, "dir.exe"));
    fs.writeFileSync(join(temporary, "tool.exe"), "x");
    fs.writeFileSync(join(temporary, "later.exe"), "x");
    const names = [
      "missing.exe",
      join(temporary, "missing", "child.exe"),
      "dir.exe",
      "bad\0name",
      "tool.exe",
      "later.exe",
    ];
    const options = { cwd: temporary };
    const outcomes = windowsStatSequence(names, options);
    assert.equal(outcomes.length, 5);
    for (const [i, outcome] of outcomes.entries()) {
      let single: WindowsStatOutcome;
      try {
        single = windowsStat(names[i]!, options);
      } catch (error) {
        assert.ok(error instanceof WindowsLstatError);
        single = error;
      }
      if (single instanceof WindowsLstatError) {
        assert.ok(outcome instanceof WindowsLstatError, names[i]!);
        assert.equal(outcome.message, single.message);
        assert.equal(outcome.nativeCode, single.nativeCode);
      } else {
        assert.ok(!(outcome instanceof WindowsLstatError), names[i]!);
        assert.equal(outcome.isDirectory(), single.isDirectory(), names[i]!);
      }
    }
    const one = windowsStatSequence(["tool.exe"], options);
    assert.equal(one.length, 1);
    assert.equal(
      !(one[0] instanceof WindowsLstatError) && one[0]!.isDirectory(),
      false,
    );

    const plan = new WindowsStatPlan(
      ["missing.exe", "tool.exe", "later.exe"],
      options,
    );
    assert.equal(plan.next("zzz"), undefined);
    assert.ok(plan.next("missing.exe") instanceof WindowsLstatError);
    const hit = plan.next("tool.exe");
    assert.ok(hit && !(hit instanceof WindowsLstatError) && !hit.isDirectory());
    assert.equal(plan.next("missing.exe"), undefined);
    const later = plan.next("later.exe");
    assert.ok(
      later && !(later instanceof WindowsLstatError) && !later.isDirectory(),
    );
  },
);
