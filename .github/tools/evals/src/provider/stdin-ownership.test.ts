import assert from "node:assert/strict";
import { test } from "node:test";

type Fault =
  | "root"
  | "create"
  | "verifyRootBefore"
  | "verifyRootAfter"
  | "verifyRootPostWrite"
  | "verifyLeafBefore"
  | "verifyLeafAfter"
  | "write"
  | "short"
  | "writeAndShort"
  | "replacement"
  | "fileClose"
  | "remove"
  | "rootClose";

function harness(faults: Fault[] = []) {
  const trace: string[] = [];
  const errors = Object.fromEntries(
    faults.map((name) => [name, new Error(name)]),
  ) as Partial<Record<Fault, Error>>;
  let roots = 0;
  let leaves = 0;
  let unownedUnlinks = 0;
  const fail = (name: Fault) => {
    if (errors[name]) throw errors[name];
  };
  const file = {
    fd: 17,
    async write(data: Uint8Array, position: number) {
      trace.push(`write:${position}`);
      fail("write");
      if (faults.includes("writeAndShort"))
        return { bytesWritten: 0, error: errors.writeAndShort };
      return {
        bytesWritten: faults.includes("short") ? data.length - 1 : data.length,
      };
    },
    async close() {
      trace.push("fileClose");
      fail("fileClose");
    },
  };
  const root = {
    async verifyRoot() {
      const phase =
        roots++ === 0
          ? "verifyRootBefore"
          : roots === 2
            ? "verifyRootAfter"
            : "verifyRootPostWrite";
      trace.push(phase);
      fail(phase);
    },
    async createExclusive(name: string) {
      trace.push(`create:${name}`);
      fail("create");
      return file;
    },
    async verifyLeaf(name: string, owned: typeof file) {
      assert.equal(name, "agentics-evals-stdin-AAAAAAAAAAAAAAAAAAAAAAAAAA");
      assert.equal(owned, file);
      const phase = leaves++ === 0 ? "verifyLeafBefore" : "verifyLeafAfter";
      trace.push(phase);
      if (phase === "verifyLeafAfter" && faults.includes("replacement"))
        throw errors.replacement;
      fail(phase);
    },
    async removeOwned(name: string, owned: typeof file) {
      assert.equal(owned, file);
      trace.push(`remove:${name}`);
      if (faults.includes("replacement")) throw errors.replacement;
      unownedUnlinks++;
      fail("remove");
    },
    async close() {
      trace.push("rootClose");
      fail("rootClose");
    },
  };
  return {
    trace,
    errors,
    unownedUnlinks: () => unownedUnlinks,
    options: {
      tempDir: async () => {
        trace.push("tempDir");
        return "/owned";
      },
      name: () => {
        trace.push("name");
        return "agentics-evals-stdin-AAAAAAAAAAAAAAAAAAAAAAAAAA";
      },
      openRoot: async (name: string) => {
        assert.equal(name, "/owned");
        trace.push("openRoot");
        fail("root");
        return root;
      },
    },
  };
}

const hasCause = (error: unknown, target: unknown): boolean =>
  error === target ||
  (error instanceof AggregateError &&
    error.errors.some((item) => hasCause(item, target))) ||
  (error instanceof Error && hasCause(error.cause, target));
const modulePath = "./stdin.ts";

test("negative: failed create never removes an unowned collision", async () => {
  const h = harness(["create", "rootClose"]);
  const { promptInput } = await import(modulePath);
  await assert.rejects(
    promptInput(Buffer.from("x"), h.options),
    (error: unknown) =>
      hasCause(error, h.errors.create) && hasCause(error, h.errors.rootClose),
  );
  assert.deepEqual(h.trace, [
    "tempDir",
    "openRoot",
    "name",
    "verifyRootBefore",
    "create:agentics-evals-stdin-AAAAAAAAAAAAAAAAAAAAAAAAAA",
    "rootClose",
  ]);
});

for (const phase of [
  "verifyRootAfter",
  "verifyLeafBefore",
  "write",
  "short",
  "verifyLeafAfter",
  "verifyRootPostWrite",
] as const) {
  test(`negative: ${phase} after create closes owned resources in order`, async () => {
    const h = harness([phase, "fileClose", "remove", "rootClose"]);
    const { promptInput } = await import(modulePath);
    await assert.rejects(
      promptInput(Buffer.from("x"), h.options),
      (error: unknown) => {
        if (phase !== "short") assert.ok(hasCause(error, h.errors[phase]));
        assert.ok(hasCause(error, h.errors.fileClose));
        assert.ok(hasCause(error, h.errors.remove));
        assert.ok(hasCause(error, h.errors.rootClose));
        if (phase !== "short") {
          const text = String(error);
          assert.ok(text.indexOf(phase) < text.indexOf("fileClose"));
          assert.ok(text.indexOf("fileClose") < text.indexOf("remove"));
          assert.ok(text.indexOf("remove") < text.indexOf("rootClose"));
        }
        return true;
      },
    );
    assert.deepEqual(h.trace.slice(-3), [
      "fileClose",
      "remove:agentics-evals-stdin-AAAAAAAAAAAAAAAAAAAAAAAAAA",
      "rootClose",
    ]);
  });
}

test("negative: failure before root ownership performs no cleanup", async () => {
  const h = harness(["root"]);
  const { promptInput } = await import(modulePath);
  await assert.rejects(
    promptInput(Buffer.from("x"), h.options),
    (error: unknown) => hasCause(error, h.errors.root),
  );
  assert.deepEqual(h.trace, ["tempDir", "openRoot"]);
});

test("negative: a write error wins over a simultaneous short count", async () => {
  const h = harness(["writeAndShort"]);
  const { promptInput } = await import(modulePath);
  await assert.rejects(
    promptInput(Buffer.from("x"), h.options),
    (error: unknown) =>
      hasCause(error, h.errors.writeAndShort) &&
      !String(error).includes("short write"),
  );
  assert.deepEqual(h.trace.slice(-3), [
    "fileClose",
    "remove:agentics-evals-stdin-AAAAAAAAAAAAAAAAAAAAAAAAAA",
    "rootClose",
  ]);
});

test("negative: an observed replacement is not unlinked during cleanup", async () => {
  const h = harness(["replacement"]);
  const { promptInput } = await import(modulePath);
  await assert.rejects(
    promptInput(Buffer.from("x"), h.options),
    (error: unknown) => hasCause(error, h.errors.replacement),
  );
  assert.equal(h.unownedUnlinks(), 0);
  assert.deepEqual(h.trace.slice(-3), [
    "fileClose",
    "remove:agentics-evals-stdin-AAAAAAAAAAAAAAAAAAAAAAAAAA",
    "rootClose",
  ]);
});

test("successful prompt performs both post-create and post-write identity checks", async () => {
  const h = harness();
  const { promptInput } = await import(modulePath);
  const result = await promptInput(Buffer.from("x"), h.options);
  assert.deepEqual(h.trace, [
    "tempDir",
    "openRoot",
    "name",
    "verifyRootBefore",
    "create:agentics-evals-stdin-AAAAAAAAAAAAAAAAAAAAAAAAAA",
    "verifyRootAfter",
    "verifyLeafBefore",
    "write:0",
    "verifyRootPostWrite",
    "verifyLeafAfter",
  ]);
  await result.release();
  assert.deepEqual(h.trace.slice(-3), [
    "fileClose",
    "remove:agentics-evals-stdin-AAAAAAAAAAAAAAAAAAAAAAAAAA",
    "rootClose",
  ]);
});

test("negative: root identity failure before exclusive create closes only the root", async () => {
  const h = harness(["verifyRootBefore"]);
  const { promptInput } = await import(modulePath);
  await assert.rejects(
    promptInput(Buffer.from("x"), h.options),
    (error: unknown) => hasCause(error, h.errors.verifyRootBefore),
  );
  assert.deepEqual(h.trace, [
    "tempDir",
    "openRoot",
    "name",
    "verifyRootBefore",
    "rootClose",
  ]);
});

test("release attempts close, owned removal and root close with ordered causes", async () => {
  const h = harness(["fileClose", "remove", "rootClose"]);
  const { promptInput } = await import(modulePath);
  const input = await promptInput(Buffer.from("x"), h.options);
  await assert.rejects(input.release(), (error: unknown) => {
    assert.ok(hasCause(error, h.errors.fileClose));
    assert.ok(hasCause(error, h.errors.remove));
    assert.ok(hasCause(error, h.errors.rootClose));
    const text = String(error);
    assert.ok(text.indexOf("fileClose") < text.indexOf("remove"));
    assert.ok(text.indexOf("remove") < text.indexOf("rootClose"));
    return true;
  });
  assert.deepEqual(h.trace.slice(-3), [
    "fileClose",
    "remove:agentics-evals-stdin-AAAAAAAAAAAAAAAAAAAAAAAAAA",
    "rootClose",
  ]);
});
