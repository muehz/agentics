import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { KOFFI_VERSION } from "./koffi-pin.ts";

test("the root package requires exactly the declared koffi pin", () => {
  const manifest = JSON.parse(
    readFileSync(
      new URL("../../../../../package.json", import.meta.url),
      "utf8",
    ),
  ) as { devDependencies?: Record<string, string> };
  assert.equal(manifest.devDependencies?.koffi, KOFFI_VERSION);
});

test("the koffi the engine loads is the declared pin", () => {
  const koffi: typeof import("koffi") = createRequire(import.meta.url)("koffi");
  assert.equal(koffi.version, KOFFI_VERSION);
});
