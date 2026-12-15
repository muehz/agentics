import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  windowsCodexWorkspaceOptInEnv,
  workspaceSupportError,
} from "../provider/argv.ts";
import { providerLanes } from "../provider/types.ts";
import {
  failing,
  identityPrompt,
  kindOf,
  lane,
  live,
  sourcePacket,
  tempDir,
} from "../run/run-harness.ts";
import { launch } from "../run/run.ts";
import { FailureKind } from "../runs/failure.ts";
import { offlineHookInputs } from "../testing/hook-provider-double.ts";
import { loadHookInputs } from "./hook-inputs.ts";
import { workspaceHookDefinition } from "./hook-profile.ts";

const reference = readFileSync(
  new URL("../../docs/ENGINE.md", import.meta.url),
  "utf8",
).replaceAll("\r\n", "\n");

test("production refuses every documented hook combination before any subject or grader starts", async (t) => {
  const directory = () => realpathSync.native(tempDir(t));
  const packet = sourcePacket(
    directory(),
    identityPrompt,
    "## happy\nWorkspace:\n- **fixture:** `empty`\n- **hooks:** `agentics-pre-tool`\n",
  );
  // Only the native input loader can establish valid host-specific pins.
  const native =
    (process.platform === "win32" && process.arch === "x64") ||
    (process.platform === "darwin" && process.arch === "arm64");
  const env = native
    ? offlineHookInputs(directory(), packet)
    : { [windowsCodexWorkspaceOptInEnv]: "1" };
  if (native) await loadHookInputs({ env, protectedRoots: [packet] });
  const { transport, requests } = failing();
  for (const platform of ["win32", "darwin", "linux"] as const) {
    for (const name of providerLanes) {
      const label = name + " on " + platform;
      const reason =
        name === "copilot" ||
        name === "agy" ||
        (name === "claude" && platform === "win32")
          ? /cannot confine workspace/
          : /^workspace hooks require a qualified Codex build$/;
      const refusal = workspaceSupportError(name, platform, {
        env,
        workspaceHooks: true,
      });
      assert.ok(refusal, label);
      assert.match(refusal, reason, label);
      const { selection, published } = lane(t, name, { env, executable: name });
      const [result] = await launch(
        live(),
        [selection],
        packet,
        identityPrompt,
        0n,
        {
          platform,
          transport,
        },
      );
      assert.equal(requests.length, 0, label);
      assert.equal(published.length, 0, label);
      assert.equal(kindOf(result!.err), FailureKind.Process, label);
      assert.equal(
        result!.err?.message,
        "subject preparation: " + refusal,
        label,
      );
    }
  }
  assert.ok(
    /^\| Codex on Windows x64 +\| Unqualified +\|/m.test(reference),
    "Windows hook status",
  );
  assert.ok(
    /^\| Codex on macOS arm64 +\| Unqualified +\|/m.test(reference),
    "macOS hook status",
  );
});

test("the documented registration and digest reproduce the installation's exact hooks.json bytes", () => {
  const template = reference.match(/^\{"hooks":\{"PreToolUse":.*$/m)?.[0];
  assert.ok(template, "missing hooks.json registration");
  const bridge = join(import.meta.dirname, "hook-bridge.ts");
  const definition = template
    .replace("<node>", JSON.stringify(process.execPath).slice(1, -1))
    .replace("<bridge>", JSON.stringify(bridge).slice(1, -1));
  assert.equal(definition, workspaceHookDefinition());
  // Check the recipe without running arbitrary code from Markdown.
  const recipe = reference.match(
    /const definition = workspaceHookDefinition\(\);\nconst definitionSha256 = createHash\("(\w+)"\)\.update\(definition, "utf8"\)\.digest\("hex"\);/,
  );
  assert.ok(recipe, "missing definitionSha256 calculation");
  assert.equal(
    createHash(recipe[1]!).update(definition, "utf8").digest("hex"),
    createHash("sha256").update(workspaceHookDefinition()).digest("hex"),
  );
});
