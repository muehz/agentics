import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { parseKoffiPin, pinnedKoffiVersion } from "./koffi-pin.ts";

test("the koffi pin is read from the root package", () => {
  const manifest = JSON.parse(
    readFileSync(
      new URL("../../../../../package.json", import.meta.url),
      "utf8",
    ),
  ) as { devDependencies?: Record<string, string> };
  assert.equal(pinnedKoffiVersion(), manifest.devDependencies?.koffi);
});

test("a koffi dependency that is not an exact version is refused", () => {
  for (const koffi of ["^3.4.1", "~3.4.1", "3.x", "latest", "", undefined])
    assert.throws(
      () => parseKoffiPin(JSON.stringify({ devDependencies: { koffi } })),
      /exact version/,
      String(koffi),
    );
  assert.throws(() => parseKoffiPin("{}"), /exact version/);
});

test("the koffi the engine loads is the declared pin", () => {
  const koffi: typeof import("koffi") = createRequire(import.meta.url)("koffi");
  assert.equal(koffi.version, pinnedKoffiVersion());
});
