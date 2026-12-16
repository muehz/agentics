import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { canonicalTmpdir } from "../compare/testing/tmp.ts";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { FilesystemError, isNotExist } from "../platform/fs-error.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import {
  configurationDigest,
  configurationRoster,
  configurationRoot,
  identifyConfiguration,
  mustConfigurationContext,
  type ConfigurationIdentity,
  type ConfigurationInput,
} from "./identity.ts";

interface Vector {
  digests: { name: string; data: Record<string, string>; digest: string }[];
  identities: {
    name: string;
    data: Record<string, string>;
    inputs: ConfigurationInput[];
    scenario: string;
    identity: ConfigurationIdentity;
  }[];
  rosters: {
    name: string;
    roster: string;
    skill: string;
    result: string;
    error: string;
  }[];
  contexts: {
    name: string;
    roster: string;
    category: { key: string; desc: string };
    digest: string;
    bytes: string;
  }[];
}
const vectors = JSON.parse(
  fs.readFileSync(new URL("./vectors/identity.json", import.meta.url), "utf8"),
) as Vector;
const byteVectors = JSON.parse(
  fs.readFileSync(
    new URL("./vectors/byte-boundary.json", import.meta.url),
    "utf8",
  ),
) as {
  digests: {
    name: string;
    entries: { path: string; data: string }[];
    digest: string;
  }[];
  identities: {
    name: string;
    context: string | null;
    scenario: string;
    identity: ConfigurationIdentity;
  }[];
};

test("negative: Go configuration digests retain raw path bytes and ordering", async (t) => {
  assert.equal(
    new Set(byteVectors.digests.slice(0, 3).map((v) => v.digest)).size,
    3,
  );
  for (const vector of byteVectors.digests)
    await t.test(vector.name, () => {
      const entries = vector.entries.map(
        ({ path, data }) =>
          [
            decodeByteString(Buffer.from(path, "base64")),
            Buffer.from(data, "base64"),
          ] as const,
      );
      assert.equal(configurationDigest(new Map(entries)), vector.digest);
      assert.equal(
        configurationDigest(new Map(entries.reverse())),
        vector.digest,
      );
    });
});

test("negative: Go configuration identity separates JSON replacement from scenario bytes", async (t) => {
  const scenarios = byteVectors.identities.filter((v) =>
    [
      "scenario invalid FE",
      "scenario invalid FF",
      "scenario genuine replacement",
    ].includes(v.name),
  );
  assert.equal(new Set(scenarios.map((v) => v.identity.scenario)).size, 3);
  for (const vector of byteVectors.identities)
    await t.test(vector.name, () => {
      const data = new Map<string, Uint8Array>();
      if (vector.context !== null)
        data.set("_eval/context.json", Buffer.from(vector.context, "base64"));
      assert.deepEqual(
        identifyConfiguration(
          data,
          [],
          decodeByteString(Buffer.from(vector.scenario, "base64")),
        ),
        vector.identity,
      );
    });
});
function bytes(data: Record<string, string>): ReadonlyMap<string, Uint8Array> {
  return new Map(
    Object.entries(data).map(([path, value]) => [
      path,
      Buffer.from(value, "base64"),
    ]),
  );
}

for (const vector of vectors.digests) {
  test(`negative: ${vector.name} digest`, () => {
    assert.equal(configurationDigest(bytes(vector.data)), vector.digest);
    assert.equal(
      configurationDigest(new Map([...bytes(vector.data)].reverse())),
      vector.digest,
    );
  });
}
for (const vector of vectors.identities) {
  test(`negative: configuration identity ${vector.name}`, () => {
    assert.deepEqual(
      identifyConfiguration(bytes(vector.data), vector.inputs, vector.scenario),
      vector.identity,
    );
  });
}
for (const vector of vectors.rosters) {
  test(`${vector.error ? "negative: " : ""}configuration roster ${vector.name}`, () => {
    if (vector.error)
      assert.throws(() => configurationRoster(vector.roster, vector.skill), {
        message: vector.error,
      });
    else
      assert.equal(
        configurationRoster(vector.roster, vector.skill),
        vector.result,
      );
  });
}
for (const vector of vectors.contexts) {
  test(`negative: configuration context bytes ${vector.name}`, () => {
    assert.deepEqual(
      mustConfigurationContext(vector.roster, vector.category, vector.digest),
      Buffer.from(vector.bytes, "base64"),
    );
    if (vector.digest === "")
      assert.deepEqual(
        mustConfigurationContext(vector.roster, vector.category),
        Buffer.from(vector.bytes, "base64"),
      );
  });
}

test("negative: configuration root rejects Go whitespace only", () => {
  for (const root of ["", " \t\r\n", "\u0085\u00a0\u2003"]) {
    assert.throws(() => configurationRoot(root), {
      message: "empty configuration root",
    });
  }
});

test(
  "negative: POSIX configuration root reports Go invalid argument for embedded NUL",
  { skip: process.platform === "win32" ? "POSIX Lstat error contract" : false },
  () => {
    for (const root of ["identity\0root", join(tmpdir(), "identity\0root")]) {
      const absolute = resolve(root);
      assert.throws(
        () => configurationRoot(root),
        (error) => {
          assert.ok(error instanceof FilesystemError);
          assert.equal(error.message, `lstat ${absolute}: invalid argument`);
          assert.equal(error.op, "lstat");
          assert.equal(error.path, absolute);
          assert.equal(error.kind, "other");
          assert.equal(isNotExist(error), false);
          assert.equal(
            (error.cause as NodeJS.ErrnoException).code,
            "ERR_INVALID_ARG_VALUE",
          );
          return true;
        },
      );
    }
  },
);

test("configuration root accepts existing and missing directories without trimming names", (t) => {
  const directory = fs.mkdtempSync(
    join(canonicalTmpdir(), "agentics-identity-"),
  );
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.mkdirSync(join(directory, "\ufeff"));
  for (const root of [
    directory,
    join(directory, "absent", "nested"),
    join(directory, "\ufeff"),
    ".",
  ]) {
    assert.doesNotThrow(() => configurationRoot(root));
  }
});

test("negative: configuration root rejects a file leaf", (t) => {
  const directory = fs.mkdtempSync(
    join(canonicalTmpdir(), "agentics-identity-"),
  );
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "file");
  fs.writeFileSync(file, "x");
  assert.throws(() => configurationRoot(file), {
    message: `unsafe configuration root ${file}`,
  });
});

test("negative: configuration root preserves the native file-parent outcome", (t) => {
  const directory = fs.mkdtempSync(
    join(canonicalTmpdir(), "agentics-identity-"),
  );
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "file");
  fs.writeFileSync(file, "x");
  const child = join(file, "child", "leaf");
  if (process.platform === "win32") {
    assert.throws(() => configurationRoot(child), {
      message: `unsafe configuration root ${child}`,
    });
  } else {
    assert.throws(
      () => configurationRoot(child),
      (error) => {
        assert.ok(error instanceof FilesystemError);
        assert.equal(error.message, `lstat ${child}: not a directory`);
        assert.equal(isNotExist(error), false);
        assert.equal((error.cause as NodeJS.ErrnoException).code, "ENOTDIR");
        return true;
      },
    );
  }
});

test("negative: configuration root rejects leaf and ancestor links including missing descendants", (t) => {
  const directory = fs.mkdtempSync(
    join(canonicalTmpdir(), "agentics-identity-"),
  );
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const target = join(directory, "target");
  const alias = join(directory, "alias");
  fs.mkdirSync(target);
  try {
    fs.symlinkSync(target, alias, "dir");
  } catch (error) {
    if (
      process.platform === "win32" &&
      ["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")
    ) {
      t.skip("creating symlinks needs developer mode or elevation on Windows");
      return;
    }
    throw error;
  }
  for (const root of [alias, join(alias, "missing", "nested")]) {
    assert.throws(() => configurationRoot(root), {
      message: `unsafe configuration root ${root}`,
    });
  }
});

test("negative: configuration root propagates non-absence native errors before unsafe ancestors", () => {
  const root = resolve("identity-native-error", "leaf");
  const error = Object.assign(new Error("native access denied"), {
    code: "EACCES",
    path: root,
  });
  const visited: string[] = [];
  const lstat = (path: string) => {
    visited.push(path);
    throw error;
  };
  assert.throws(
    () => configurationRoot(root, lstat),
    (caught) =>
      caught === error || (caught instanceof Error && caught.cause === error),
  );
  assert.deepEqual(visited, [root]);
});

test("negative: configuration root walks missing paths leaf to root and retains input in unsafe error", () => {
  const input = join("identity-walk", "missing", "child");
  const absolute = resolve(input);
  const visited: string[] = [];
  const lstat = (path: string) => {
    visited.push(path);
    if (path === absolute || path === dirname(absolute))
      throw Object.assign(new Error("missing"), { code: "ENOENT", path });
    return { isSymbolicLink: () => false, isDirectory: () => false };
  };
  assert.throws(() => configurationRoot(input, lstat), {
    message: `unsafe configuration root ${input}`,
  });
  assert.deepEqual(visited, [
    absolute,
    dirname(absolute),
    dirname(dirname(absolute)),
  ]);
});

test(
  "negative: Windows configuration root applies native absolute trailing-dot and space cleanup",
  { skip: process.platform !== "win32" },
  (t) => {
    const directory = fs.mkdtempSync(
      join(canonicalTmpdir(), "agentics-identity-"),
    );
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const file = join(directory, "file");
    fs.writeFileSync(file, "x");
    for (const root of [
      file + ".",
      file + " ",
      "\\\\?\\" + file + ".",
      "\\\\?\\" + file + " ",
    ]) {
      assert.throws(() => configurationRoot(root), {
        message: `unsafe configuration root ${root}`,
      });
    }
  },
);

test(
  "negative: Windows configuration root accepts a native extended drive directory",
  { skip: process.platform !== "win32" },
  (t) => {
    const directory = fs.mkdtempSync(
      join(canonicalTmpdir(), "agentics-identity-"),
    );
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    for (const root of [
      "\\\\?\\" + directory,
      "\\\\?\\" + directory + ".",
      "\\\\?\\" + directory + " ",
    ]) {
      assert.doesNotThrow(() => configurationRoot(root));
    }
  },
);

test(
  "negative: Windows malformed namespace preserves the Go native metadata error",
  { skip: process.platform !== "win32" },
  () => {
    assert.throws(() => configurationRoot("\\\\?\\UNC"), {
      message: "GetFileType \\\\?\\UNC: invalid argument",
    });
  },
);
