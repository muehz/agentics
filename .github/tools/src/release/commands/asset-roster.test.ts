import assert from "node:assert/strict";
import { test } from "node:test";
import { derivableAssetNames, HOOK_BINARY_PATHS } from "../assets.ts";
import { EXIT_OK, EXIT_USAGE } from "../io.ts";
import { captureIo } from "../testing/support.ts";
import { run } from "./asset-roster.ts";

test("asset-roster emits the read-only stage roster JSON line for a stable tag", async () => {
  const cap = captureIo();
  const code = await run(["--tag", "v1.2.3"], cap.io, {});
  assert.equal(code, EXIT_OK);
  assert.equal(cap.stderr(), "");
  assert.equal(
    cap.stdout(),
    `${JSON.stringify({
      hookBinaryPaths: HOOK_BINARY_PATHS,
      derivableAssetNames: derivableAssetNames("v1.2.3"),
    })}\n`,
  );
});

test("asset-roster rejects missing, unknown, and non-stable tags", async () => {
  for (const [argv, pattern] of [
    [[], /^release: asset-roster: --tag is required\n$/],
    [["--unknown", "x"], /^release: asset-roster: unknown flag --unknown\n$/],
    [
      ["--tag", "1.2.3"],
      /^release: asset-roster: --tag must be vMAJOR\.MINOR\.PATCH, not 1\.2\.3\n$/,
    ],
    [
      ["--tag", "v1.2.3-rc.1"],
      /^release: asset-roster: --tag must be vMAJOR\.MINOR\.PATCH, not v1\.2\.3-rc\.1\n$/,
    ],
  ] as const) {
    const cap = captureIo();
    const code = await run([...argv], cap.io, {});
    assert.equal(code, EXIT_USAGE, argv.join(" "));
    assert.equal(cap.stdout(), "", argv.join(" "));
    assert.match(cap.stderr(), pattern, argv.join(" "));
  }
});
