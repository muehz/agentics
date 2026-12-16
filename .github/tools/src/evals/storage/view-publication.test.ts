import assert from "node:assert/strict";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { FilesystemError, isNotExist } from "../platform/fs-error.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import {
  defaultViewPublicationDeps,
  publishViewFile,
  type ViewPublicationDeps,
} from "./view-publication.ts";

const body = Buffer.from("<html>viewer</html>\n");
const candidateName = ".view.html.AAAAAAAAAAAAAAAAAAAAAAAAAA.tmp";

async function workdir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "agentics-view-publication-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Runs the call and returns the rejection message, failing when it resolves. */
async function refusal(call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (error) {
    return (error as Error).message;
  }
  assert.fail("expected the publication to fail");
}

const fixedCandidate = { candidate: () => candidateName };

test("a new destination receives the body and no candidate remains", async (t) => {
  const dir = await workdir(t);
  const output = path.join(dir, "view.html");
  await publishViewFile(output, body);
  assert.deepEqual(readFileSync(output), body);
  assert.deepEqual(readdirSync(dir), ["view.html"]);
});

test(
  "the published viewer is owner-only on POSIX",
  { skip: process.platform === "win32" ? "POSIX permission bits" : false },
  async (t) => {
    const dir = await workdir(t);
    const output = path.join(dir, "view.html");
    await publishViewFile(output, body);
    assert.equal(statSync(output).mode & 0o777, 0o600);
  },
);

test("negative: an existing destination is never replaced", async (t) => {
  const dir = await workdir(t);
  const output = path.join(dir, "view.html");
  writeFileSync(output, "original");
  const text = await refusal(publishViewFile(output, body, fixedCandidate));
  const wording =
    process.platform === "win32"
      ? "Cannot create a file when that file already exists."
      : "file exists";
  assert.equal(
    text,
    `publish viewer: linkat ${candidateName} view.html: ${wording}`,
  );
  assert.equal(readFileSync(output, "utf8"), "original");
  assert.deepEqual(readdirSync(dir), ["view.html"]);
});

test("a missing output directory fails with a not-exist open error and creates nothing", async (t) => {
  const dir = await workdir(t);
  const parent = path.join(dir, "absent");
  const error = await publishViewFile(
    path.join(parent, "view.html"),
    body,
  ).then(
    () => assert.fail("expected failure"),
    (cause: unknown) => cause,
  );
  assert.ok(error instanceof FilesystemError);
  assert.ok(isNotExist(error));
  assert.ok(error.message.startsWith(`open ${parent}: `), error.message);
  assert.deepEqual(readdirSync(dir), []);
});

test("an output directory that is a file fails with not a directory", async (t) => {
  const dir = await workdir(t);
  const file = path.join(dir, "plain");
  writeFileSync(file, "x");
  assert.equal(
    await refusal(publishViewFile(path.join(file, "view.html"), body)),
    `open ${file}: not a directory`,
  );
});

test("the default candidate name is dot, final name, 26 base32 characters and .tmp", () => {
  const name = defaultViewPublicationDeps.candidate("view.html") as string;
  assert.match(name, /^\.view\.html\.[A-Z2-7]{26}\.tmp$/);
  assert.notEqual(name, defaultViewPublicationDeps.candidate("view.html"));
});

test("negative: a write fault is reported and the candidate is removed", async (t) => {
  const dir = await workdir(t);
  const output = path.join(dir, "view.html");
  const text = await refusal(
    publishViewFile(output, body, {
      write: () => ({ bytesWritten: 0, error: new Error("disk full") }),
    }),
  );
  assert.equal(text, "write viewer candidate: disk full");
  assert.deepEqual(readdirSync(dir), []);
});

test("negative: a short write without an error is refused", async (t) => {
  const dir = await workdir(t);
  assert.equal(
    await refusal(
      publishViewFile(path.join(dir, "view.html"), body, {
        write: () => ({ bytesWritten: body.length - 1 }),
      }),
    ),
    "write viewer candidate: short write",
  );
  assert.deepEqual(readdirSync(dir), []);
});

test("negative: a close fault is reported, the file is not closed again and the candidate is removed", async (t) => {
  const dir = await workdir(t);
  let closes = 0;
  const text = await refusal(
    publishViewFile(path.join(dir, "view.html"), body, {
      closeFile: async (file) => {
        closes++;
        await defaultViewPublicationDeps.closeFile(file);
        throw new Error("close boom");
      },
    }),
  );
  assert.equal(text, "close viewer candidate: close boom");
  assert.equal(closes, 1);
  assert.deepEqual(readdirSync(dir), []);
});

test("negative: a link fault is reported as a publish failure and the candidate is removed", async (t) => {
  const dir = await workdir(t);
  const text = await refusal(
    publishViewFile(path.join(dir, "view.html"), body, {
      link: () => {
        throw new Error("link boom");
      },
    }),
  );
  assert.equal(text, "publish viewer: link boom");
  assert.deepEqual(readdirSync(dir), []);
});

test("negative: a write fault also closes the file and joins a close fault after it", async (t) => {
  const dir = await workdir(t);
  const text = await refusal(
    publishViewFile(path.join(dir, "view.html"), body, {
      write: () => ({ bytesWritten: 0, error: new Error("w") }),
      closeFile: async (file) => {
        await defaultViewPublicationDeps.closeFile(file);
        throw new Error("c");
      },
    }),
  );
  assert.equal(text, "write viewer candidate: w\nc");
  assert.deepEqual(readdirSync(dir), []);
});

test("negative: a candidate that cannot be removed is reported after the write fault", async (t) => {
  const dir = await workdir(t);
  const text = await refusal(
    publishViewFile(path.join(dir, "view.html"), body, {
      ...fixedCandidate,
      write: () => ({ bytesWritten: 0, error: new Error("w") }),
      remove: () => {
        throw new Error("r");
      },
    }),
  );
  assert.equal(
    text,
    `write viewer candidate: w\nremove viewer candidate ${candidateName}: r`,
  );
});

test("negative: a remove fault that says the candidate is gone is ignored", async (t) => {
  const dir = await workdir(t);
  const output = path.join(dir, "view.html");
  await publishViewFile(output, body, {
    remove: (root, name) => {
      defaultViewPublicationDeps.remove(root, name);
      throw new FilesystemError(
        "removeat",
        name,
        "not-exist",
        "no such file or directory",
      );
    },
  });
  assert.deepEqual(readFileSync(output), body);
});

const missingRemoval = Object.assign(new Error("candidate is gone"), {
  code: "ENOENT",
});

for (const [kind, removal] of [
  ["plain ENOENT", missingRemoval],
  ["joined ENOENT", new AggregateError([missingRemoval, missingRemoval])],
] as const) {
  test(`rooted viewer publication: suppresses a ${kind} removal failure`, async (t) => {
    const dir = await workdir(t);
    const output = path.join(dir, "view.html");
    await publishViewFile(output, body, {
      remove: async (root, name) => {
        await defaultViewPublicationDeps.remove(root, name);
        throw removal;
      },
    });
    assert.deepEqual(readFileSync(output), body);
    assert.deepEqual(readdirSync(dir), ["view.html"]);
  });
}

test("rooted viewer publication: a missing candidate does not hide a joined close failure", async (t) => {
  const dir = await workdir(t);
  const output = path.join(dir, "view.html");
  const missing = missingRemoval;
  const close = new Error("remove handle close failed");
  const removal = Object.assign(
    new AggregateError(
      [missing, close],
      `${missing.message}\n${close.message}`,
      {
        cause: missing,
      },
    ),
    { code: missing.code },
  );
  const rootClose = new Error("root close failed");
  await assert.rejects(
    publishViewFile(output, body, {
      ...fixedCandidate,
      remove: async (root, name) => {
        await defaultViewPublicationDeps.remove(root, name);
        throw removal;
      },
      closeRoot: async (root) => {
        await defaultViewPublicationDeps.closeRoot(root);
        throw rootClose;
      },
    }),
    (error) => {
      assert.ok(error instanceof Error);
      assert.equal(
        error.message,
        `viewer published successfully; cleanup failed: remove viewer candidate ${candidateName}: candidate is gone\nremove handle close failed\nroot close failed`,
      );
      assert.ok(error.cause instanceof AggregateError);
      const [removeFailure, closeFailure] = error.cause.errors;
      assert.ok(removeFailure instanceof Error);
      assert.equal(removeFailure.cause, removal);
      assert.deepEqual(removal.errors, [missing, close]);
      assert.equal(closeFailure, rootClose);
      return true;
    },
  );
  assert.deepEqual(readFileSync(output), body);
  assert.deepEqual(readdirSync(dir), ["view.html"]);
});

test("negative: a cleanup fault after a good link is reported as published", async (t) => {
  const dir = await workdir(t);
  const output = path.join(dir, "view.html");
  const text = await refusal(
    publishViewFile(output, body, {
      ...fixedCandidate,
      remove: (root, name) => {
        defaultViewPublicationDeps.remove(root, name);
        throw new Error("r");
      },
    }),
  );
  assert.equal(
    text,
    `viewer published successfully; cleanup failed: remove viewer candidate ${candidateName}: r`,
  );
  assert.deepEqual(readFileSync(output), body);
  assert.deepEqual(readdirSync(dir), ["view.html"]);
});

test("negative: a root close fault after a good link is reported as published", async (t) => {
  const dir = await workdir(t);
  const output = path.join(dir, "view.html");
  let closes = 0;
  const text = await refusal(
    publishViewFile(output, body, {
      closeRoot: async (root) => {
        closes++;
        await defaultViewPublicationDeps.closeRoot(root);
        throw new Error("root close boom");
      },
    }),
  );
  assert.equal(
    text,
    "viewer published successfully; cleanup failed: root close boom",
  );
  assert.equal(closes, 1);
  assert.deepEqual(readFileSync(output), body);
});

test("negative: the root is closed after a failure and its fault joins without the published note", async (t) => {
  const dir = await workdir(t);
  let closes = 0;
  const text = await refusal(
    publishViewFile(path.join(dir, "view.html"), body, {
      write: () => ({ bytesWritten: 0, error: new Error("w") }),
      closeRoot: async (root) => {
        closes++;
        await defaultViewPublicationDeps.closeRoot(root);
        throw new Error("root close boom");
      },
    }),
  );
  assert.equal(text, "write viewer candidate: w\nroot close boom");
  assert.equal(closes, 1);
});

test("negative: a candidate name failure is returned unwrapped and the root is still closed", async (t) => {
  const dir = await workdir(t);
  let closes = 0;
  let created = 0;
  const text = await refusal(
    publishViewFile(path.join(dir, "view.html"), body, {
      candidate: () => {
        throw new Error("no names");
      },
      create: (root, name) => {
        created++;
        return defaultViewPublicationDeps.create(root, name);
      },
      closeRoot: async (root) => {
        closes++;
        await defaultViewPublicationDeps.closeRoot(root);
      },
    }),
  );
  assert.equal(text, "no names");
  assert.equal(closes, 1);
  assert.equal(created, 0);
});

test("negative: a create failure is returned unwrapped and removes nothing", async (t) => {
  const dir = await workdir(t);
  let removed = 0;
  const text = await refusal(
    publishViewFile(path.join(dir, "view.html"), body, {
      create: () => {
        throw new Error("create boom");
      },
      remove: () => {
        removed++;
      },
    }),
  );
  assert.equal(text, "create boom");
  assert.equal(removed, 0);
});

test("negative: the candidate is created exclusively and never reuses an existing file", async (t) => {
  const dir = await workdir(t);
  writeFileSync(path.join(dir, candidateName), "squatter");
  const text = await refusal(
    publishViewFile(path.join(dir, "view.html"), body, fixedCandidate),
  );
  assert.ok(text.startsWith(`openat ${candidateName}: `), text);
  assert.equal(readFileSync(path.join(dir, candidateName), "utf8"), "squatter");
  assert.equal(readdirSync(dir).includes("view.html"), false);
});

test("two concurrent publications leave exactly one winner whose bytes the destination holds", async (t) => {
  const dir = await workdir(t);
  const output = path.join(dir, "view.html");
  const bodies = [Buffer.from("first"), Buffer.from("second")];
  const results = await Promise.allSettled(
    bodies.map((data) => publishViewFile(output, data)),
  );
  const winners = results.flatMap((result, index) =>
    result.status === "fulfilled" ? [index] : [],
  );
  assert.equal(winners.length, 1);
  const loser = results[1 - winners[0]!] as PromiseRejectedResult;
  assert.ok((loser.reason as Error).message.startsWith("publish viewer: "));
  assert.deepEqual(readFileSync(output), bodies[winners[0]!]);
  assert.deepEqual(readdirSync(dir), ["view.html"]);
});

test("the injected operations receive names relative to the output directory", async (t) => {
  const dir = await workdir(t);
  const calls: string[] = [];
  const spy: Partial<ViewPublicationDeps> = {
    ...fixedCandidate,
    link: (root, candidate, final) => {
      calls.push(`link ${path.basename(root.dir)} ${candidate} ${final}`);
      defaultViewPublicationDeps.link(root, candidate, final);
    },
    remove: (root, name) => {
      calls.push(`remove ${name}`);
      defaultViewPublicationDeps.remove(root, name);
    },
  };
  await publishViewFile(path.join(dir, "view.html"), body, spy);
  assert.deepEqual(calls, [
    `link ${path.basename(dir)} ${candidateName} view.html`,
    `remove ${candidateName}`,
  ]);
});

for (const checkpoint of ["openRoot", "write", "link"] as const) {
  test(`rooted viewer publication: parent swap after ${checkpoint}`, async (t) => {
    const parent = await workdir(t);
    const destination = path.join(parent, "destination");
    const original = path.join(parent, "original");
    const replacement = path.join(parent, "replacement");
    mkdirSync(destination);
    mkdirSync(replacement);
    writeFileSync(path.join(replacement, "sentinel"), "untouched");
    let refusalCode: string | undefined;
    let tried = false;
    function swap() {
      tried = true;
      try {
        renameSync(destination, original);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (
          process.platform !== "win32" ||
          !code ||
          !["EBUSY", "EACCES", "EPERM"].includes(code)
        )
          throw error;
        t.diagnostic(`native rename refused while root was held (${code})`);
        refusalCode = code;
        return;
      }
      renameSync(replacement, destination);
    }
    await publishViewFile(path.join(destination, "view.html"), body, {
      ...fixedCandidate,
      openRoot: async (dir) => {
        const root = await defaultViewPublicationDeps.openRoot(dir);
        if (checkpoint === "openRoot") {
          try {
            swap();
          } catch (cause) {
            await defaultViewPublicationDeps.closeRoot(root);
            throw cause;
          }
        }
        return root;
      },
      write: async (file, bytes) => {
        const result = await defaultViewPublicationDeps.write(file, bytes);
        if (checkpoint === "write") swap();
        return result;
      },
      link: async (root, candidate, finalName) => {
        const result = await defaultViewPublicationDeps.link(
          root,
          candidate,
          finalName,
        );
        if (checkpoint === "link") swap();
        return result;
      },
    });
    assert.ok(tried);
    const publishedDir = refusalCode ? destination : original;
    const replacementDir = refusalCode ? replacement : destination;
    assert.deepEqual(readdirSync(publishedDir), ["view.html"]);
    assert.deepEqual(readFileSync(path.join(publishedDir, "view.html")), body);
    assert.deepEqual(readdirSync(replacementDir), ["sentinel"]);
    assert.equal(
      readFileSync(path.join(replacementDir, "sentinel"), "utf8"),
      "untouched",
    );
  });
}

test("rooted viewer publication: committed link with an internal close failure", async (t) => {
  const dir = await workdir(t);
  const output = path.join(dir, "view.html");
  const cleanupError = new Error("link handle close");
  let closed = false;
  await assert.rejects(
    publishViewFile(output, body, {
      ...fixedCandidate,
      link: async (root, candidate, finalName) => {
        await defaultViewPublicationDeps.link(root, candidate, finalName);
        return { cleanupError };
      },
      closeRoot: async (root) => {
        await defaultViewPublicationDeps.closeRoot(root);
        closed = true;
      },
    }),
    (error) => {
      assert.ok(error instanceof Error);
      assert.match(
        error.message,
        /^viewer published successfully; cleanup failed:/,
      );
      assert.equal(error.cause, cleanupError);
      return true;
    },
  );
  assert.ok(closed);
  assert.deepEqual(readFileSync(output), body);
  assert.deepEqual(readdirSync(dir), ["view.html"]);
});

test("rooted viewer publication: unsupported platform fails before creating a candidate", async (t) => {
  const dir = await workdir(t);
  const original = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...original, value: "freebsd" });
  try {
    await assert.rejects(
      publishViewFile(path.join(dir, "view.html"), body, fixedCandidate),
      {
        name: "RootedPublicationCapabilityError",
        message: /unsupported freebsd/,
      },
    );
  } finally {
    Object.defineProperty(process, "platform", original);
  }
  assert.deepEqual(readdirSync(dir), []);
});

const cleanupCases: Record<string, Partial<ViewPublicationDeps>> = {
  create: {
    create: () => {
      throw new Error("create failed");
    },
  },
  "short write": { write: () => ({ bytesWritten: body.length - 1 }) },
  close: {
    closeFile: async (file) => {
      await defaultViewPublicationDeps.closeFile(file);
      throw new Error("close failed");
    },
  },
  link: {
    link: () => {
      throw new Error("link failed");
    },
  },
  remove: {
    remove: async (root, candidate) => {
      await defaultViewPublicationDeps.remove(root, candidate);
      throw new Error("remove failed");
    },
  },
};

for (const [operation, faults] of Object.entries(cleanupCases)) {
  test(`rooted viewer publication: closes the root after ${operation} failure`, async (t) => {
    const dir = await workdir(t);
    let closes = 0;
    await assert.rejects(
      publishViewFile(path.join(dir, "view.html"), body, {
        ...faults,
        closeRoot: async (root) => {
          await defaultViewPublicationDeps.closeRoot(root);
          closes++;
        },
      }),
      new RegExp(operation),
    );
    assert.equal(closes, 1);
  });
}

test(
  "viewer pathname bytes: publication preserves a raw output directory name",
  {
    skip:
      process.platform !== "linux"
        ? "requires Linux byte-valued pathnames"
        : false,
  },
  async (t) => {
    const dir = await workdir(t);
    const name = Buffer.from([0x76, 0xff]);
    const raw = Buffer.concat([Buffer.from(dir + path.sep), name]);
    mkdirSync(raw);
    try {
      await publishViewFile(
        path.join(dir, decodeByteString(name), "view.html"),
        body,
      );
      assert.deepEqual(readdirSync(dir, { encoding: "buffer" }), [name]);
      assert.deepEqual(
        readFileSync(Buffer.concat([raw, Buffer.from("/view.html")])),
        body,
      );
    } finally {
      for (const entry of readdirSync(raw, { encoding: "buffer" })) {
        unlinkSync(Buffer.concat([raw, Buffer.from("/"), entry]));
      }
      rmdirSync(raw);
    }
  },
);
