import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  publishFile,
  publishNoReplace,
  publishNoReplaceWithReceipt,
  type WriteResult,
} from "./publication.ts";
import {
  defaultViewPublicationDeps,
  publishViewFile,
} from "./view-publication.ts";

const body = Buffer.from("new contents");
const variants = ["replacement", "no-replace", "viewer"] as const;
type Variant = (typeof variants)[number];

async function fixture(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "evals-publication-order-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return {
    dir,
    final: path.join(dir, "final"),
    temp: path.join(dir, ".final.tmp-123"),
  };
}

async function caught(call: Promise<unknown>): Promise<Error> {
  return call.then(
    () => assert.fail("expected publication to fail"),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      return error;
    },
  );
}

function causes(error: unknown): unknown[] {
  if (!(error instanceof Error)) return [error];
  const children =
    error instanceof AggregateError ? error.errors : [error.cause];
  return [error, ...children.flatMap(causes)];
}

function publisher(
  { dir, final, temp }: Awaited<ReturnType<typeof fixture>>,
  variant: Variant,
  events: string[],
  writeOverride?: (
    perform: () => WriteResult | Promise<WriteResult>,
  ) => WriteResult | Promise<WriteResult>,
  bytes: Uint8Array = body,
  closeError?: Error,
) {
  const write = (perform: () => WriteResult | Promise<WriteResult>) => {
    events.push("write");
    return writeOverride ? writeOverride(perform) : perform();
  };
  switch (variant) {
    case "replacement":
      return publishFile(dir, "final", bytes, 0o600, {
        candidate: () => "candidate",
        write: (file, bytes) => write(() => file.write(bytes)),
        async closeFile(file) {
          events.push("close");
          await file.close();
        },
        async chmod(name, mode) {
          events.push("chmod");
          await fs.chmod(name, mode);
        },
        async rename(source, destination) {
          events.push("rename");
          await fs.rename(source, destination);
        },
        async remove(name) {
          events.push("remove");
          await fs.unlink(name);
        },
      });
    case "no-replace":
      return publishNoReplace(final, bytes, "record", {
        async createTemp() {
          return { file: await fs.open(temp, "wx"), name: temp };
        },
        write: (file, bytes) => write(() => file.write(bytes)),
        async closeFile(file) {
          events.push("close");
          await file.close();
          if (closeError) throw closeError;
        },
        async link(source, destination) {
          events.push("link");
          await fs.link(source, destination);
        },
        async remove(name) {
          events.push("remove");
          await fs.unlink(name);
        },
      });
    case "viewer":
      return publishViewFile(final, bytes, {
        candidate: () => "candidate",
        write: (file, bytes) =>
          write(async () => defaultViewPublicationDeps.write(file, bytes)),
        async closeFile(file) {
          events.push("close");
          await defaultViewPublicationDeps.closeFile(file);
          if (closeError) throw closeError;
        },
        link(root, candidate, finalName) {
          events.push("link");
          return defaultViewPublicationDeps.link(root, candidate, finalName);
        },
        async remove(root, name) {
          events.push("remove");
          await defaultViewPublicationDeps.remove(root, name);
        },
        async closeRoot(root) {
          events.push("root close");
          await defaultViewPublicationDeps.closeRoot(root);
        },
      });
  }
}

function writeMessage(variant: Variant, temp: string, detail: string): string {
  switch (variant) {
    case "replacement":
      return "publication failed: " + detail;
    case "no-replace":
      return "write record temp " + temp + ": " + detail;
    case "viewer":
      return "write viewer candidate: " + detail;
  }
}

for (const variant of variants)
  test(variant + ": a throwing write is a write error", async (t) => {
    const files = await fixture(t);
    if (variant !== "viewer") await fs.writeFile(files.final, "original");
    const injected = new Error("write throws");
    const events: string[] = [];
    const error = await caught(
      publisher(files, variant, events, () => {
        throw injected;
      }),
    );
    assert.equal(
      error.message,
      writeMessage(variant, files.temp, "write throws"),
    );
    assert.ok(causes(error).includes(injected));
    if (variant === "viewer") {
      assert.deepEqual(events, ["write", "close", "remove", "root close"]);
      assert.deepEqual(await fs.readdir(files.dir), []);
    } else {
      assert.deepEqual(events, ["write", "close", "remove"]);
      assert.deepEqual(await fs.readdir(files.dir), ["final"]);
      assert.equal(await fs.readFile(files.final, "utf8"), "original");
    }
  });

test("write result with a null error and a full count publishes, in all three", async (t) => {
  for (const variant of variants) {
    await t.test(variant, async (child) => {
      const files = await fixture(child);
      await publisher(files, variant, [], async (perform) => ({
        ...(await perform()),
        error: null,
      }));
      assert.deepEqual(await fs.readFile(files.final), body);
      assert.deepEqual(await fs.readdir(files.dir), ["final"]);
    });
  }
});

test("a count above the body length is a short write, in all three", async (t) => {
  for (const variant of variants) {
    await t.test(variant, async (child) => {
      const files = await fixture(child);
      await assert.rejects(
        publisher(files, variant, [], () => ({
          bytesWritten: body.length + 1,
        })),
        { message: writeMessage(variant, files.temp, "short write") },
      );
    });
  }
});

test("operation counts on success, in all three", async (t) => {
  const expected = {
    replacement: ["write", "close", "chmod", "rename"],
    "no-replace": ["write", "close", "link", "remove"],
    viewer: ["write", "close", "link", "remove", "root close"],
  };
  for (const variant of variants) {
    await t.test(variant, async (child) => {
      const files = await fixture(child);
      const events: string[] = [];
      await publisher(files, variant, events);
      assert.deepEqual(events, expected[variant]);
      assert.deepEqual(await fs.readFile(files.final), body);
      assert.deepEqual(await fs.readdir(files.dir), ["final"]);
    });
  }
});

test("viewer: a link cleanup error precedes a removal failure", async (t) => {
  const { final } = await fixture(t);
  const cleanupError = new Error("link cleanup");
  const removeError = new Error("remove throws");
  const error = await caught(
    publishViewFile(final, body, {
      candidate: () => "candidate",
      async link(root, candidate, finalName) {
        await defaultViewPublicationDeps.link(root, candidate, finalName);
        return { cleanupError };
      },
      remove() {
        throw removeError;
      },
    }),
  );
  assert.equal(
    error.message,
    "viewer published successfully; cleanup failed: link cleanup\n" +
      "remove viewer candidate candidate: remove throws",
  );
  const chain = causes(error);
  assert.ok(chain.includes(cleanupError));
  assert.ok(chain.includes(removeError));
  assert.deepEqual(await fs.readFile(final), body);
});

test("publication closes and removes when reading the write result throws", async (t) => {
  for (const variant of ["no-replace", "viewer"] as const) {
    await t.test(variant, async (child) => {
      const files = await fixture(child);
      const events: string[] = [];
      const inspection = new Error("cannot read write result");
      await assert.rejects(
        publisher(files, variant, events, () => ({
          bytesWritten: 0,
          get error() {
            throw inspection;
          },
        })),
        (error: unknown) => error === inspection,
      );
      assert.deepEqual(
        events,
        variant === "viewer"
          ? ["write", "close", "remove", "root close"]
          : ["write", "close", "remove"],
      );
      assert.deepEqual(await fs.readdir(files.dir), []);
    });
  }
});

test("publication checks the body length after the writer settles", async (t) => {
  const ResizableArrayBuffer = ArrayBuffer as typeof ArrayBuffer & {
    new (
      length: number,
      options: { maxByteLength: number },
    ): ArrayBuffer & { resize(length: number): void };
  };
  for (const variant of variants) {
    await t.test(variant, async (child) => {
      const files = await fixture(child);
      const storage = new ResizableArrayBuffer(1, { maxByteLength: 2 });
      const bytes = new Uint8Array(storage);
      const events: string[] = [];
      await assert.rejects(
        publisher(
          files,
          variant,
          events,
          async (perform) => {
            const report = await perform();
            storage.resize(2);
            return report;
          },
          bytes,
        ),
        { message: writeMessage(variant, files.temp, "short write") },
      );
      assert.deepEqual(await fs.readdir(files.dir), []);
    });
  }
});

test("publication retains a close error when formatting the write failure throws", async (t) => {
  for (const variant of ["no-replace", "viewer"] as const) {
    await t.test(variant, async (child) => {
      const files = await fixture(child);
      const close = new Error("cannot finish close");
      const error = await caught(
        publisher(
          files,
          variant,
          [],
          () => {
            throw Object.create(null);
          },
          body,
          close,
        ),
      );
      assert.ok(error instanceof AggregateError);
      assert.ok(error.errors[0] instanceof TypeError);
      assert.ok(causes(error.errors[1]).includes(close));
      assert.deepEqual(await fs.readdir(files.dir), []);
    });
  }
});

test("no-replace retains removal failure when formatting close or link failure throws", async (t) => {
  for (const step of ["close", "link"] as const) {
    await t.test(step, async (child) => {
      const { dir, final } = await fixture(child);
      const removal = new Error("cannot remove candidate");
      const error = await caught(
        publishNoReplace(final, body, "record", {
          async closeFile(file) {
            await file.close();
            if (step === "close") throw Object.create(null);
          },
          link() {
            assert.equal(step, "link");
            throw Object.create(null);
          },
          remove() {
            throw removal;
          },
        }),
      );
      assert.ok(error instanceof AggregateError);
      assert.ok(error.errors[0] instanceof TypeError);
      assert.equal(error.errors[1].cause, removal);
      await assert.rejects(fs.stat(final), { code: "ENOENT" });
      assert.equal((await fs.readdir(dir)).length, 1);
    });
  }
});

test("no-replace requires a confirmed link even if formatting throws undefined", async (t) => {
  const { dir, final } = await fixture(t);
  const linkFailure = Object.defineProperty(new Error(), "message", {
    get() {
      throw undefined;
    },
  });
  const error = await caught(
    publishNoReplaceWithReceipt(final, body, "record", {
      link() {
        throw linkFailure;
      },
    }),
  );
  assert.match(error.message, /link was not confirmed/);
  assert.equal(error.cause, linkFailure);
  assert.deepEqual(await fs.readdir(dir), []);
});

test("no-replace joins a removal failure with an unprintable formatter error", async (t) => {
  const { final } = await fixture(t);
  const formatting = Object.create(null);
  const removal = new Error("cannot remove candidate");
  const linkFailure = Object.defineProperty(new Error(), "message", {
    get() {
      throw formatting;
    },
  });
  const error = await caught(
    publishNoReplaceWithReceipt(final, body, "record", {
      link() {
        throw linkFailure;
      },
      remove() {
        throw removal;
      },
    }),
  );
  assert.ok(error instanceof AggregateError);
  assert.equal(error.errors[0], formatting);
  assert.equal(error.errors[1].cause, removal);
  assert.match(error.message, /error message unavailable/);
  await assert.rejects(fs.stat(final), { code: "ENOENT" });
});

test("viewer remains published when reading the link cleanup result throws", async (t) => {
  const { dir, final } = await fixture(t);
  const cleanup = new Error("cannot read cleanup result");
  const error = await caught(
    publishViewFile(final, body, {
      candidate: () => "candidate",
      async link(root, candidate, finalName) {
        await defaultViewPublicationDeps.link(root, candidate, finalName);
        return {
          get cleanupError(): Error {
            throw cleanup;
          },
        };
      },
    }),
  );
  assert.equal(
    error.message,
    "viewer published successfully; cleanup failed: cannot read cleanup result",
  );
  assert.equal(error.cause, cleanup);
  assert.deepEqual(await fs.readFile(final), body);
  assert.deepEqual(await fs.readdir(dir), ["final"]);
});

test("no-replace ignores a resolved link's return value", async (t) => {
  const { dir, final } = await fixture(t);
  await publishNoReplace(final, body, "record", {
    async link(source, destination) {
      await fs.link(source, destination);
      return Object.defineProperty({}, "cleanupError", {
        get() {
          assert.fail("no-replace link return value was inspected");
        },
      }) as unknown as void;
    },
  });
  assert.deepEqual(await fs.readFile(final), body);
  assert.deepEqual(await fs.readdir(dir), ["final"]);
});

test("replacement stops on a nullish pre-write failure without reporting a short write", async (t) => {
  for (const bytes of [body, new Uint8Array()]) {
    await t.test(String(bytes.byteLength) + " bytes", async (child) => {
      const { dir, final } = await fixture(child);
      const events: string[] = [];
      const error = await caught(
        publishFile(dir, "final", bytes, 0o600, {
          candidate: () => "candidate",
          async openFile(name) {
            const file = await fs.open(name, "wx");
            child.mock.method(file, "stat", async () => {
              events.push("stat");
              throw undefined;
            });
            return file;
          },
          write() {
            assert.fail("write ran after the identity check failed");
          },
          async closeFile(file) {
            events.push("close");
            await file.close();
          },
        }),
      );
      assert.deepEqual(events, ["stat", "close"]);
      assert.match(
        error.message,
        /publication failed: incomplete candidate retained/,
      );
      assert.doesNotMatch(error.message, /short write/);
      assert.ok(error.cause instanceof Error);
      assert.ok(!(error.cause instanceof AggregateError));
      assert.match(error.cause.message, /^removeat candidate:/);
      await assert.rejects(fs.stat(final), { code: "ENOENT" });
    });
  }
});

test(
  "replacement: a candidate that is not the opened file stops before the write (POSIX)",
  {
    skip:
      process.platform === "win32" &&
      "POSIX replacement of an opened candidate",
  },
  async (t) => {
    const { dir, final } = await fixture(t);
    await fs.writeFile(final, "original");
    const aside = path.join(dir, "new-candidate");
    await fs.writeFile(aside, "replacement");
    const events: string[] = [];
    await assert.rejects(
      publishFile(dir, "final", body, 0o600, {
        candidate: () => "candidate",
        async openFile(name) {
          const handle = await fs.open(name, "wx");
          try {
            await fs.rename(aside, name);
          } catch (error) {
            await handle.close();
            throw error;
          }
          return handle;
        },
        write() {
          assert.fail("write ran for a candidate whose identity changed");
        },
        async closeFile(file) {
          events.push("close");
          await file.close();
        },
        remove() {
          assert.fail("remove ran for a candidate whose identity changed");
        },
      }),
      {
        message:
          "publication failed: incomplete candidate retained at " +
          path.join(dir, "candidate") +
          ": path changed during publication\n" +
          "removeat candidate: path changed during publication",
      },
    );
    assert.deepEqual(events, ["close"]);
    assert.equal(await fs.readFile(final, "utf8"), "original");
    assert.equal(
      await fs.readFile(path.join(dir, "candidate"), "utf8"),
      "replacement",
    );
  },
);
