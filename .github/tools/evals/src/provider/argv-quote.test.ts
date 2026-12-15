import assert from "node:assert/strict";
import { test } from "node:test";
import { buildArgv } from "./argv.ts";
import type { ProviderRequest } from "./types.ts";

test("negative: noncanonical provider names retain Go byte quoting", async (t) => {
  // Go 1.27.4 fmt.Errorf output captured for these encoded inputs.
  const cases = [
    [
      "two-byte fragments",
      String.fromCharCode(0xdcc3, 0xdca9),
      'unknown provider "é"',
    ],
    [
      "three-byte fragments",
      String.fromCharCode(0xdce2, 0xdc82, 0xdcac),
      'unknown provider "€"',
    ],
    [
      "four-byte fragments",
      String.fromCharCode(0xdcf0, 0xdc9f, 0xdc98, 0xdc80),
      'unknown provider "😀"',
    ],
    [
      "mixed fragments and invalid",
      "a" + String.fromCharCode(0xdcc3, 0xdca9, 0xdcff),
      'unknown provider "aé\\xff"',
    ],
    [
      "incomplete invalid bytes",
      String.fromCharCode(0xdce2, 0xdc82),
      'unknown provider "\\xe2\\x82"',
    ],
    ["isolated high surrogate", "\ud800", 'unknown provider "�"'],
    ["isolated non-byte low surrogate", "\udc00", 'unknown provider "�"'],
    ["ordinary quote and newline", 'x"\\\n', 'unknown provider "x\\"\\\\\\n"'],
    ["valid Unicode", "é😀", 'unknown provider "é😀"'],
  ] as const;

  for (const [name, lane, expected] of cases) {
    await t.test(name, () => {
      const request = {
        lane,
        model: "model",
        artifactWrites: [],
      } as unknown as ProviderRequest;
      assert.throws(() => buildArgv(request, "linux"), { message: expected });
    });
  }

  for (const lane of ["claude", "codex", "copilot"] as const) {
    const request = {
      lane,
      model: "Model:X/1",
      artifactWrites: [],
    } as unknown as ProviderRequest;
    const args = buildArgv(request, "linux");
    assert.equal(args[args.indexOf("--model") + 1], "Model:X/1");
  }
});
