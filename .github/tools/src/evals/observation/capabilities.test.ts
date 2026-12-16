import assert from "node:assert/strict";
import test from "node:test";
import {
  capabilityRequestFlags,
  resolveObservationRoleCapabilities,
  validateObserveCliCapabilities,
} from "./capabilities.ts";

const none = {
  codexToolFree: false,
  codexPlanTool: false,
  claudeTaskTools: false,
};

test("validateObserveCliCapabilities enforces provider exclusivity, artifacts, and case version", () => {
  validateObserveCliCapabilities({
    claude: "",
    codex: "gpt-test",
    copilot: "",
    caseVersion: 1,
    hasArtifacts: false,
    capabilities: { ...none, codexToolFree: true, codexPlanTool: true },
  });
  validateObserveCliCapabilities({
    claude: "claude-test",
    codex: "",
    copilot: "",
    caseVersion: 1,
    hasArtifacts: false,
    capabilities: { ...none, claudeTaskTools: true },
  });
  assert.throws(
    () =>
      validateObserveCliCapabilities({
        claude: "claude-test",
        codex: "gpt-test",
        copilot: "",
        caseVersion: 1,
        hasArtifacts: false,
        capabilities: { ...none, codexToolFree: true },
      }),
    /--codex-tool-free requires Codex alone and no declared artifacts/,
  );
  assert.throws(
    () =>
      validateObserveCliCapabilities({
        claude: "",
        codex: "gpt-test",
        copilot: "copilot-test",
        caseVersion: 1,
        hasArtifacts: false,
        capabilities: { ...none, codexPlanTool: true },
      }),
    /--codex-plan-tool requires Codex alone/,
  );
  assert.throws(
    () =>
      validateObserveCliCapabilities({
        claude: "claude-test",
        codex: "",
        copilot: "",
        caseVersion: 1,
        hasArtifacts: true,
        capabilities: { ...none, claudeTaskTools: true },
      }),
    /--claude-task-tools requires Claude alone and no declared artifacts/,
  );
  assert.throws(
    () =>
      validateObserveCliCapabilities({
        claude: "claude-test",
        codex: "",
        copilot: "",
        caseVersion: 2,
        hasArtifacts: false,
        capabilities: none,
      }),
    /observation version 2 supports Codex only/,
  );
});

test("resolveObservationRoleCapabilities isolates subject-only tools from the grader profile", () => {
  const codex = resolveObservationRoleCapabilities("codex", false, {
    codexToolFree: true,
    codexPlanTool: true,
  });
  assert.deepEqual(codex.subject, {
    codexToolFree: true,
    codexPlanTool: true,
    claudeTaskTools: false,
  });
  assert.deepEqual(codex.grader, {
    codexToolFree: true,
    codexPlanTool: false,
    claudeTaskTools: false,
  });
  assert.equal(codex.graderToolMode, "codex");
  assert.match(codex.subjectPermissions, /frozen case files supplied inline/);
  assert.match(codex.subjectPermissions, /update_plan todo-list tool/);
  assert.deepEqual(capabilityRequestFlags(codex.grader), {
    codexToolFree: true,
  });

  const claude = resolveObservationRoleCapabilities("claude", false, {
    claudeTaskTools: true,
  });
  assert.deepEqual(claude.subject, {
    codexToolFree: false,
    codexPlanTool: false,
    claudeTaskTools: true,
  });
  assert.deepEqual(claude.grader, {
    codexToolFree: false,
    codexPlanTool: false,
    claudeTaskTools: false,
  });
  assert.equal(claude.graderToolMode, "claude");
  assert.match(
    claude.subjectPermissions,
    /TaskCreate, TaskUpdate, TaskList, and TaskGet/,
  );
  assert.deepEqual(capabilityRequestFlags(claude.grader), {});
});
