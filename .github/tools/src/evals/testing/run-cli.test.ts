import assert from "node:assert/strict";
import { after, test } from "node:test";

import { cleanEnv } from "./run-cli.ts";

const savedEnv = { ...process.env };
const NAME = "PSMODULEANALYSISCACHEPATH";

function clearVariants(): void {
  for (const key of Object.keys(process.env)) {
    if (key.toUpperCase() === NAME) delete process.env[key];
  }
}

after(() => {
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, savedEnv);
});

test("cleanEnv keeps PSModuleAnalysisCachePath under the spelling it was set with", () => {
  clearVariants();
  process.env["PSModuleAnalysisCachePath"] = "C:\\cache\\analysis.cache";
  const env = cleanEnv();
  assert.equal(env["PSModuleAnalysisCachePath"], "C:\\cache\\analysis.cache");
});

test("negative: cleanEnv drops a variable outside the allowlist", () => {
  process.env["AGENTICS_TEST_SECRET_TOKEN"] = "hunter2";
  const env = cleanEnv();
  assert.equal(env["AGENTICS_TEST_SECRET_TOKEN"], undefined);
  assert.ok(!Object.keys(env).includes("AGENTICS_TEST_SECRET_TOKEN"));
});

test("extra overrides an inherited entry", () => {
  clearVariants();
  process.env["PSModuleAnalysisCachePath"] = "C:\\cache\\inherited.cache";
  const env = cleanEnv({ PSModuleAnalysisCachePath: "D:\\override.cache" });
  assert.equal(env["PSModuleAnalysisCachePath"], "D:\\override.cache");
});
