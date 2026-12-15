import assert from "node:assert/strict";
import { test } from "node:test";
import { startManaged } from "./managed.ts";
import type { ManagedSpec } from "./types.ts";

const spec: ManagedSpec = {
  command: "injected-only",
  args: [],
  cwd: "/unused",
  env: {},
  stdout: { file: 17 },
  stderr: { file: 18 },
  cleanupTimeoutMs: 30,
};
const revoked = Proxy.revocable({}, {});
revoked.revoke();
for (const [name, reason] of [
  ["null prototype", Object.create(null)],
  [
    "throwing conversion",
    {
      toString() {
        throw new Error("conversion trap");
      },
    },
  ],
  ["revoked proxy", revoked.proxy],
  [
    "throwing message",
    Object.defineProperty(new Error(), "message", {
      get() {
        throw new Error("message trap");
      },
    }),
  ],
] as const) {
  for (const phase of ["launch", "observe", "cleanup"] as const) {
    test(
      `unprintable ${name} in ${phase} retains original cause and settles`,
      { timeout: 1000 },
      async () => {
        let cleanups = 0;
        const command = startManaged(spec, {
          launch: async () => {
            if (phase === "launch") throw reason;
            return {
              pid: 101,
              launcherPid: 102,
              targetPid: 103,
              exit:
                phase === "observe"
                  ? Promise.reject(reason)
                  : Promise.resolve({ exitCode: 0, signal: null }),
              stdout: null,
              stderr: null,
              killTree: async () => {
                cleanups++;
                if (phase === "cleanup") throw reason;
              },
            };
          },
        });
        const result = await command.wait();
        assert.equal(result.errorCauses?.[0], reason);
        assert.deepEqual(result.errors, ["unprintable managed process error"]);
        assert.equal(cleanups, phase === "launch" ? 0 : 1);
        assert.ok(Object.isFrozen(result.errorCauses));
      },
    );
  }
}

test("aggregate rendering preserves readable siblings and terminates a cycle", async () => {
  const leaf = new Error("cyclic leaf");
  const unprintable = {
    toString() {
      throw new Error("conversion trap");
    },
  };
  const aggregate = new AggregateError([leaf, unprintable], "cleanup");
  leaf.cause = aggregate;
  aggregate.errors.push(aggregate, new Error("another leaf"));
  const result = await startManaged(spec, {
    async launch() {
      throw aggregate;
    },
  }).wait();
  assert.deepEqual(result.errors, [
    "cleanup: cyclic leaf; unprintable managed process error; another leaf",
  ]);
  assert.equal(result.errorCauses?.[0], aggregate);
  assert.equal(aggregate.errors[0], leaf);
  assert.equal(leaf.cause, aggregate);
  assert.equal(aggregate.errors[2], aggregate);
});
