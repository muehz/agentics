import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { withWindowsContainment } from "./windows-containment.ts";
const env = Object.fromEntries(
  ["SystemRoot", "WINDIR", "PATH", "TEMP", "TMP"].flatMap((key) =>
    process.env[key] === undefined ? [] : [[key, process.env[key]!]],
  ),
);
const program = `process.stdout.write('{"kind":"data","payload":{"op":"registered"}}\\n{"kind":"data","payload":{"op":"ordinary"}}\\n');setTimeout(()=>process.exit(0),15000);`;
let firstCode,
  secondCode,
  delivered = false;
const result = await withWindowsContainment(
  {
    command: process.execPath,
    args: ["-e", program],
    cwd: tmpdir(),
    env,
    timeoutMs: 10000,
  },
  async (control) => {
    try {
      await control.nextFrame();
    } catch (error) {
      firstCode = (error as NodeJS.ErrnoException | undefined)?.code;
    }
    try {
      await control.nextFrame();
      delivered = true;
    } catch (error) {
      secondCode = (error as NodeJS.ErrnoException | undefined)?.code;
    }
    if (delivered) process.stdout.write("STICKY_FRAME_DELIVERED\n");
    return '{"attemptedSuccess":true}';
  },
);
assert.equal(result.cleanup.confirmedEmpty, true);
assert.deepEqual(result.cleanup.errors, []);
assert.equal(firstCode, "CAPABILITY_UNAVAILABLE");
assert.equal(secondCode, "CAPABILITY_UNAVAILABLE");
assert.equal(delivered, false);
assert.equal(result.observation, undefined);
assert.equal(result.observationError?.code, "CAPABILITY_UNAVAILABLE");
process.stdout.write("STICKY_READ_CASE_OK\n");
