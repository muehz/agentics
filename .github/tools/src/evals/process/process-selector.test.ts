import assert from "node:assert/strict";
import { test } from "node:test";
import { startManaged } from "./index.ts";
import type { ManagedSpec } from "./types.ts";

const spec: ManagedSpec = {
  command: "never-launch",
  args: [],
  cwd: "/unused",
  env: {},
  stdout: { capture: 100 },
  stderr: { capture: 100 },
  cleanupTimeoutMs: 30,
};
test("selector rejects unsupported platforms before invocation", () => {
  assert.throws(
    () => startManaged(spec, "freebsd"),
    /unsupported platform for managed processes/,
  );
});
test("selector refuses unqualified Darwin x64 explicitly by architecture", () => {
  assert.throws(
    () => startManaged(spec, "darwin", "x64"),
    /Darwin x64 \(LE\) lifecycle profile is unqualified; qualified Darwin profiles: arm64 little endian/,
  );
});
test("selector routes qualified Darwin arm64 through the POSIX adapter", async () => {
  const command = startManaged(spec, "darwin", "arm64");
  const result = await command.wait();
  assert.ok(result.errors.length > 0);
  assert.ok(
    !result.errors.some((line) =>
      /Darwin lifecycle selection remains unqualified/.test(line),
    ),
    `unexpected blanket Darwin refusal: ${result.errors.join("; ")}`,
  );
});
