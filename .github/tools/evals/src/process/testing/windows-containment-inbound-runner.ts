import assert from "node:assert/strict";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { withWindowsContainment } from "./windows-containment.ts";

const scenario = process.argv[2]!,
  dir = process.argv[3]!;
const marker = join(dir, "post-error-input.marker"),
  descendantPath = join(dir, "descendant.json");
const worker = fileURLToPath(
  new URL("./windows-containment-inbound-worker.ts", import.meta.url),
);
const env = Object.fromEntries(
  ["SystemRoot", "WINDIR", "PATH", "TEMP", "TMP"].flatMap((key) =>
    process.env[key] === undefined ? [] : [[key, process.env[key]!]],
  ),
);
let observedChild: number | undefined,
  observedCreation: string | undefined,
  firstCode: string | undefined,
  firstExposed = false,
  sendRejected = false;
const result = await withWindowsContainment(
  {
    command: process.execPath,
    args: [worker, scenario, marker, descendantPath],
    cwd: tmpdir(),
    env,
    timeoutMs: 12_000,
  },
  async (control) => {
    if (scenario !== "sticky") {
      const frame = (await control.nextFrame()) as {
        op: unknown;
        nested: { op: unknown };
        value: unknown;
      };
      assert.equal(frame.op, "ordinary");
      if (scenario === "nested") assert.equal(frame.nested.op, "registered");
      if (scenario === "duplicate-non-op") assert.equal(frame.value, 2);
      return '{"ordinary":true}';
    }
    const ready = (await control.nextFrame()) as {
      type: unknown;
      childPid: number;
    };
    assert.equal(ready.type, "ready");
    const members = await control.snapshot();
    const member = members.find((entry) => entry.pid === ready.childPid);
    assert.ok(member);
    assert.match(member.creationTime, /^(0|[1-9][0-9]*)$/);
    observedChild = ready.childPid;
    observedCreation = member.creationTime;
    const request = join(dir, "precleanup-request.json"),
      response = join(dir, "precleanup-response.json");
    writeFileSync(
      `${request}.tmp`,
      JSON.stringify({ pid: member.pid, creationTime: member.creationTime }),
    );
    renameSync(`${request}.tmp`, request);
    const deadline = Date.now() + 5000;
    let witness: { matched?: unknown } | undefined;
    while (Date.now() < deadline) {
      try {
        witness = JSON.parse(readFileSync(response, "utf8")) as {
          matched?: unknown;
        };
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    assert.equal(
      witness?.matched,
      true,
      "trusted bootstrap must observe the live member before cleanup",
    );
    await control.send('{"op":"go"}');
    try {
      await control.nextFrame();
    } catch (error) {
      firstCode = (error as NodeJS.ErrnoException | undefined)?.code;
      firstExposed = String(
        (error as NodeJS.ErrnoException | undefined)?.message ?? "",
      ).includes("INVALID_FRAME_SENTINEL");
    }
    try {
      await control.send('{"op":"ordinary","value":"after-error"}');
    } catch {
      sendRejected = true;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
    return '{"attemptedSuccess":true}';
  },
);
if (observedChild)
  process.stdout.write(`BOOTSTRAP_VERIFY_PID=${observedChild}\n`);
assert.equal(result.cleanup.confirmedEmpty, true);
assert.deepEqual(result.cleanup.errors, []);
if (scenario === "sticky") {
  if (existsSync(marker)) process.stdout.write("STICKY_FORWARDED\n");
  if (!result.observationError) process.stdout.write("STICKY_SWALLOWED\n");
  assert.equal(firstCode, "INVALID_JSON");
  assert.equal(
    firstExposed,
    false,
    "caught protocol error must not expose frame bytes",
  );
  assert.equal(
    sendRejected,
    true,
    "subsequent send must fail after a protocol error",
  );
  assert.equal(
    existsSync(marker),
    false,
    "no post-error bytes may reach the worker",
  );
  assert.equal(
    result.observationError?.code,
    "INVALID_JSON",
    "the first protocol error must remain final",
  );
  assert.equal(
    String(result.observationError?.message ?? "").includes(
      "INVALID_FRAME_SENTINEL",
    ),
    false,
    "final protocol error must not expose frame bytes",
  );
  assert.equal(
    result.observation,
    undefined,
    "caught protocol failure cannot become success",
  );
  assert.ok(
    result.survivors?.some(
      (entry) =>
        entry.pid === observedChild && entry.creationTime === observedCreation,
    ),
    "survivor evidence must retain the witnessed process identity",
  );
} else if (
  scenario.startsWith("duplicate") &&
  scenario !== "duplicate-non-op"
) {
  if (!result.observationError) process.stdout.write("DUPLICATE_ACCEPTED\n");
  assert.equal(
    result.observationError?.code,
    "INVALID_JSON",
    "ambiguous inbound op must fail before parsing",
  );
  assert.equal(result.observation, undefined);
} else {
  assert.equal(
    (result.observation as { ordinary?: unknown } | undefined)?.ordinary,
    true,
  );
  assert.equal(result.observationError, undefined);
}
process.stdout.write("INBOUND_CASE_OK\n");
