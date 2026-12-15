import assert from "node:assert/strict";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  withWindowsContainment,
  type WindowsContainmentControl,
  type WindowsContainmentMember,
} from "./windows-containment.ts";

type FrozenObservation = { nested: { items: [unknown, { x: unknown }] } };
type OutboundObservation = {
  code: unknown;
  reads: unknown;
  received: unknown;
  descendant: unknown;
  ordinary: unknown;
  nested: unknown;
  protoOwn: unknown;
  nonstringOp: unknown;
};
type WorkerReply = {
  op?: unknown;
  nested?: { op?: unknown };
  __proto__: { owned?: unknown };
};

const scenario = process.argv[2]!,
  dir = process.argv[3]!;
const receivedPath = join(dir, "received.marker"),
  descendantPath = join(dir, "descendant.json");
const worker = fileURLToPath(
  new URL("./windows-containment-reserved-worker.ts", import.meta.url),
);
const env = Object.fromEntries(
  ["SystemRoot", "WINDIR", "PATH", "TEMP", "TMP"].flatMap((key) =>
    process.env[key] === undefined ? [] : [[key, process.env[key]!]],
  ),
);
const spec = {
  command: process.execPath,
  args: [worker, receivedPath, descendantPath, scenario],
  cwd: tmpdir(),
  env,
  timeoutMs: 12_000,
};
const cases = {
  register: '{"op":"register","token":"0"}',
  registered: '{"op":"registered","token":"0"}',
  ready: '{"op":"ready","token":"0"}',
  "reserved-case": '{"Op":"ReGiStErEd","token":"0"}',
  "duplicate-exact": '{"op":"ordinary","op":"registered"}',
  "duplicate-case": '{"op":"ordinary","OP":"registered"}',
  "duplicate-reverse": '{"OP":"registered","op":"ordinary"}',
  "duplicate-escaped": '{"op":"ordinary","\\u006fp":"registered"}',
  "non-object": "[1,2]",
  malformed: '{"op":',
  ordinary: '{"op":"ordinary","value":"ok"}',
  nested: '{"op":"ordinary","nested":{"op":"registered","OP":"ordinary"}}',
  proto: '{"op":"ordinary","__proto__":{"owned":true}}',
  "nonstring-op": '{"op":{"value":"registered"},"value":"ok"}',
  "nonstring-op-polluted": '{"op":{"value":"registered"},"value":"ok"}',
  overflow:
    '{"op":"ordinary","values":[' + Array(8000).fill("1e-6").join(",") + "]}",
};
const reserved = new Set(["register", "registered", "ready", "reserved-case"]);
const invalid = new Set([
  "duplicate-exact",
  "duplicate-case",
  "duplicate-reverse",
  "duplicate-escaped",
  "non-object",
  "malformed",
  "non-string",
  "boxed",
  "accessor",
  "proxy",
  "cyclic",
  "outbound-object-registration",
]);
const expectedCode = reserved.has(scenario)
  ? "CAPABILITY_UNAVAILABLE"
  : invalid.has(scenario)
    ? "INVALID_JSON"
    : scenario === "overflow"
      ? "FRAME_TOO_LARGE"
      : null;
if (scenario === "overflow") {
  assert.ok(
    Buffer.byteLength(cases.overflow) <= 65_536,
    "input must be within the limit",
  );
  assert.ok(
    Buffer.byteLength(JSON.stringify(JSON.parse(cases.overflow))) > 65_536,
    "canonical output must exceed the limit",
  );
}
let reads = 0,
  observedChild: number | undefined,
  witnessMatched = false;
const proxy = new Proxy(
  {},
  {
    get() {
      reads++;
      throw Error("trap");
    },
    ownKeys() {
      reads++;
      throw Error("trap");
    },
  },
);
const accessor = Object.defineProperty({}, "op", {
  get() {
    reads++;
    throw Error("getter");
  },
});
const cyclic: { self?: unknown } = {};
cyclic.self = cyclic;
const waitForWitness = async (member: WindowsContainmentMember) => {
  const request = join(dir, "precleanup-request.json"),
    response = join(dir, "precleanup-response.json");
  writeFileSync(
    `${request}.tmp`,
    JSON.stringify({ pid: member.pid, creationTime: member.creationTime }),
  );
  renameSync(`${request}.tmp`, request);
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      witnessMatched = JSON.parse(readFileSync(response, "utf8")).matched;
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  assert.equal(
    witnessMatched,
    true,
    "trusted Job must verify the live member identity before cleanup",
  );
};
const inspectChild = async (control: WindowsContainmentControl) => {
  const frame = (await control.nextFrame()) as {
    type: string;
    childPid: number;
  };
  assert.equal(frame.type, "ready");
  assert.ok(Number.isInteger(frame.childPid));
  const members = await control.snapshot();
  const member = members.find((item) => item.pid === frame.childPid);
  assert.ok(member);
  assert.match(member.creationTime, /^(0|[1-9][0-9]*)$/);
  observedChild = frame.childPid;
  await waitForWitness(member);
};

let observer: Parameters<typeof withWindowsContainment>[1];
if (scenario === "observation-proxy")
  observer = () => proxy as unknown as string;
else
  observer = async (control) => {
    if (scenario === "observer-throw" || scenario === "invalid-observation") {
      await inspectChild(control);
      if (scenario === "observer-throw")
        throw Object.assign(new Error("AGENTICS_FRAME_SENTINEL"), {
          code: "AGENTICS_FRAME_SENTINEL",
        });
      return '{"invalid":';
    }
    assert.equal(
      ((await control.nextFrame()) as { type: unknown }).type,
      "ready",
    );
    if (scenario === "deep-freeze") return '{"nested":{"items":[1,{"x":"y"}]}}';
    const input =
      scenario === "outbound-object-registration"
        ? { op: "registered", token: "0" }
        : scenario === "non-string"
          ? 42
          : scenario === "boxed"
            ? new String("x")
            : scenario === "accessor"
              ? accessor
              : scenario === "proxy"
                ? proxy
                : scenario === "cyclic"
                  ? cyclic
                  : cases[scenario as keyof typeof cases];
    let code: string | null = null,
      data: WorkerReply | undefined;
    if (scenario === "nonstring-op-polluted") {
      const descriptor = Object.getOwnPropertyDescriptor(
        Object.prototype,
        "toString",
      );
      try {
        Object.defineProperty(Object.prototype, "toString", {
          configurable: true,
          get() {
            reads++;
            throw Error("getter");
          },
        });
        try {
          await control.send(input as string);
          data = (await control.nextFrame()) as WorkerReply;
        } catch (error) {
          code =
            (error as NodeJS.ErrnoException | undefined)?.code ??
            "UNCLASSIFIED";
        }
      } finally {
        if (descriptor)
          Object.defineProperty(Object.prototype, "toString", descriptor);
      }
    } else if (scenario === "polluted") {
      const obj = Object.getOwnPropertyDescriptor(Object.prototype, "toJSON"),
        arr = Object.getOwnPropertyDescriptor(Array.prototype, "toJSON");
      try {
        Object.defineProperty(Object.prototype, "toJSON", {
          configurable: true,
          get() {
            reads++;
            throw Error("getter");
          },
        });
        Object.defineProperty(Array.prototype, "toJSON", {
          configurable: true,
          get() {
            reads++;
            throw Error("getter");
          },
        });
        try {
          await control.send('{"op":"ordinary","nested":{"items":[1,2]}}');
          data = (await control.nextFrame()) as WorkerReply;
        } catch (error) {
          code =
            (error as NodeJS.ErrnoException | undefined)?.code ??
            "UNCLASSIFIED";
        }
      } finally {
        if (obj) Object.defineProperty(Object.prototype, "toJSON", obj);
        else delete (Object.prototype as { toJSON?: unknown }).toJSON;
        if (arr) Object.defineProperty(Array.prototype, "toJSON", arr);
        else delete (Array.prototype as unknown as { toJSON?: unknown }).toJSON;
      }
    } else {
      try {
        await control.send(input as string);
        if (["ordinary", "nested", "proto", "nonstring-op"].includes(scenario))
          data = (await control.nextFrame()) as WorkerReply;
      } catch (error) {
        code =
          (error as NodeJS.ErrnoException | undefined)?.code ?? "UNCLASSIFIED";
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
    const received = existsSync(receivedPath);
    const descendant = existsSync(descendantPath);
    try {
      assert.equal(code, expectedCode);
      assert.equal(reads, 0);
      assert.equal(received, expectedCode === null);
      assert.equal(descendant, false);
      if (["ordinary", "nested", "polluted"].includes(scenario))
        assert.equal(data?.op, "ordinary");
      if (scenario === "nested") assert.equal(data?.nested?.op, "registered");
      if (scenario === "proto")
        assert.equal(
          data !== undefined &&
            Object.hasOwn(data, "__proto__") &&
            data.__proto__.owned === true,
          true,
        );
      if (scenario === "nonstring-op" || scenario === "nonstring-op-polluted")
        assert.equal(typeof data?.op, "object");
    } catch (failure) {
      process.stdout.write(`BOUNDARY_CHECK_FAILED=${scenario}\n`);
      throw failure;
    }
    return JSON.stringify({
      code,
      reads,
      received,
      descendant,
      ordinary: data?.op === "ordinary",
      nested: data?.nested?.op === "registered",
      protoOwn:
        data !== undefined &&
        Object.hasOwn(data, "__proto__") &&
        data.__proto__.owned === true,
      nonstringOp: typeof data?.op === "object",
    });
  };
const result = await withWindowsContainment(spec, observer);
assert.equal(result.cleanup.confirmedEmpty, true);
assert.deepEqual(result.cleanup.errors, []);
if (scenario === "observation-proxy") {
  assert.equal(result.observationError?.code, "INVALID_JSON");
  assert.equal(reads, 0, "observation must reject proxy without traps");
  assert.ok(
    result.survivors?.length,
    "failure must retain a separate live snapshot",
  );
} else if (
  scenario === "observer-throw" ||
  scenario === "invalid-observation"
) {
  assert.equal(
    result.observationError?.code,
    scenario === "observer-throw" ? "OBSERVATION_FAILED" : "INVALID_JSON",
  );
  assert.equal(
    String(result.observationError?.message ?? "").includes(
      "AGENTICS_FRAME_SENTINEL",
    ),
    false,
  );
  assert.ok(witnessMatched);
  if (!result.survivors?.some((member) => member.pid === observedChild))
    process.stdout.write("SNAPSHOT_MISSING_AFTER_FAILURE\n");
  assert.ok(result.survivors?.some((member) => member.pid === observedChild));
  process.stdout.write(`BOOTSTRAP_VERIFY_PID=${observedChild}\n`);
} else if (scenario === "deep-freeze") {
  assert.equal(Object.isFrozen(result.observation), true);
  assert.equal(
    Object.isFrozen((result.observation as FrozenObservation).nested),
    true,
  );
  assert.equal(
    Object.isFrozen((result.observation as FrozenObservation).nested.items),
    true,
  );
  assert.equal(
    Object.isFrozen((result.observation as FrozenObservation).nested.items[1]),
    true,
  );
  assert.equal(
    (result.observation as FrozenObservation).nested.items[1].x,
    "y",
  );
} else {
  assert.ok(result.observation);
  const expected = expectedCode;
  assert.equal((result.observation as OutboundObservation).code, expected);
  assert.equal((result.observation as OutboundObservation).reads, 0);
  assert.equal(
    (result.observation as OutboundObservation).received,
    expected === null,
  );
  assert.equal((result.observation as OutboundObservation).descendant, false);
  if (
    scenario === "ordinary" ||
    scenario === "nested" ||
    scenario === "polluted"
  )
    assert.equal((result.observation as OutboundObservation).ordinary, true);
  if (scenario === "nested")
    assert.equal((result.observation as OutboundObservation).nested, true);
  if (scenario === "proto")
    assert.equal((result.observation as OutboundObservation).protoOwn, true);
  if (scenario === "nonstring-op" || scenario === "nonstring-op-polluted")
    assert.equal((result.observation as OutboundObservation).nonstringOp, true);
}
process.stdout.write("RESERVED_CASE_OK\n");
