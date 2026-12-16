import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PosixProcessCapabilityError,
  posixNative,
  qualifiedGlibcVersions,
  requireQualifiedGlibc,
} from "./posix-native.ts";

test("the qualified glibc releases are exactly the two that were checked", () => {
  assert.deepEqual(qualifiedGlibcVersions, ["2.41", "2.43"]);
  for (const version of qualifiedGlibcVersions)
    assert.doesNotThrow(() => requireQualifiedGlibc(version));
});

test("negative: a glibc release outside the qualified list is refused", () => {
  // Neighbours and near-spellings of the qualified releases, so neither a
  // range nor a prefix comparison can stand in for the exact list.
  for (const version of [
    "2.40",
    "2.42",
    "2.44",
    "2.4",
    "2.410",
    "2.43.1",
    "2.43 ",
    "3.41",
    "",
    "undefined",
  ])
    assert.throws(
      () => requireQualifiedGlibc(version),
      (error) =>
        error instanceof PosixProcessCapabilityError &&
        error.code === "ERR_POSIX_PROCESS_CAPABILITY" &&
        error.message ===
          `POSIX process capability: glibc ${version} is unqualified; qualified releases: 2.41, 2.43`,
      version,
    );
});

test(
  "the native owner loads on a qualified Linux glibc and is refused on any other",
  {
    skip:
      process.platform !== "linux" || process.arch !== "x64"
        ? "the glibc gate is reached only on Linux x64"
        : false,
  },
  () => {
    const report = process.report.getReport() as unknown as {
      header: { glibcVersionRuntime?: string };
    };
    const version = report.header.glibcVersionRuntime ?? "";
    if (qualifiedGlibcVersions.includes(version)) {
      assert.equal(typeof posixNative().interrupted, "number");
      return;
    }
    assert.throws(
      () => posixNative(),
      (error) =>
        error instanceof PosixProcessCapabilityError &&
        (version === "" || error.message.includes(`glibc ${version} is`)),
    );
  },
);
