import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resolveCopilotModel, resolveCopilotVersion } from "./settings.ts";

const record =
  "model-ladders-reviewed: 2026-01-01\nsettings:\n  copilot-model: recorded-model\n  copilot-version: 2.0\nskills:\n  alpha:\n    last-evaluated: never\n    eval-status: not-run\n";

const modelPrefix =
  "no Copilot model: pass --model, set EVAL_MODEL, or record settings.copilot-model in .github/evals/skills.yaml (.github/evals/skills.yaml: ";

function withCheckout(
  contents: string | undefined,
  body: (root: string) => void,
): void {
  const root = mkdtempSync(join(tmpdir(), "agentics-dispatch-settings-"));
  try {
    if (contents !== undefined) {
      mkdirSync(join(root, ".github", "evals"), { recursive: true });
      writeFileSync(join(root, ".github", "evals", "skills.yaml"), contents);
    }
    body(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("flag given and record absent, resolveCopilotModel, flag returned without reading a record", () => {
  withCheckout(undefined, (root) => {
    assert.equal(
      resolveCopilotModel("flag-model", root, { EVAL_MODEL: "env" }),
      "flag-model",
    );
  });
});

test("no flag and EVAL_MODEL=m, resolveCopilotModel, m", () => {
  withCheckout(undefined, (root) => {
    assert.equal(resolveCopilotModel("", root, { EVAL_MODEL: "m" }), "m");
  });
});

test("negative: no flag and empty EVAL_MODEL, resolveCopilotModel, falls through to the record", () => {
  withCheckout(record, (root) => {
    assert.equal(
      resolveCopilotModel("", root, { EVAL_MODEL: "" }),
      "recorded-model",
    );
  });
});

test("neither override, resolveCopilotModel, the recorded model", () => {
  withCheckout(record, (root) => {
    assert.equal(resolveCopilotModel("", root, {}), "recorded-model");
  });
});

test("negative: neither override and no record, resolveCopilotModel, no Copilot model error", () => {
  withCheckout(undefined, (root) => {
    assert.throws(
      () => resolveCopilotModel("", root, {}),
      (error: Error) => error.message.startsWith(modelPrefix),
    );
  });
});

test("negative: neither override and a malformed record, resolveCopilotModel, no Copilot model error", () => {
  withCheckout("settings: [\n", (root) => {
    assert.throws(
      () => resolveCopilotModel("", root, {}),
      (error: Error) =>
        error.message.startsWith(modelPrefix) && error.message.endsWith(")"),
    );
  });
});

test("EVAL_COPILOT_VERSION=1.0.1 and a record pin 2.0, resolveCopilotVersion, 1.0.1", () => {
  withCheckout(record, (root) => {
    assert.equal(
      resolveCopilotVersion(root, { EVAL_COPILOT_VERSION: "1.0.1" }),
      "1.0.1",
    );
  });
});

test("no env and a record pin 2.0, resolveCopilotVersion, 2.0", () => {
  withCheckout(record, (root) => {
    assert.equal(resolveCopilotVersion(root, {}), "2.0");
  });
});

test("negative: empty EVAL_COPILOT_VERSION and a record pin 2.0, resolveCopilotVersion, 2.0", () => {
  withCheckout(record, (root) => {
    assert.equal(
      resolveCopilotVersion(root, { EVAL_COPILOT_VERSION: "" }),
      "2.0",
    );
  });
});

test("no env and no record file, resolveCopilotVersion, empty", () => {
  withCheckout(undefined, (root) => {
    assert.equal(resolveCopilotVersion(root, {}), "");
  });
});

test("negative: no env and a record with a syntax error, resolveCopilotVersion, error surfaced", () => {
  withCheckout("settings: [\n", (root) => {
    assert.throws(
      () => resolveCopilotVersion(root, {}),
      (error: Error) => error.message.startsWith(".github/evals/skills.yaml: "),
    );
  });
});
