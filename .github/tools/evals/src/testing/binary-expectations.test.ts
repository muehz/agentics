import assert from "node:assert/strict";
import test from "node:test";
import { expectedJson } from "./binary-expectations.ts";

const options = { base: process.cwd(), input: { names: [] }, trees: [] };

test("a named expectation requires an exact semantic request", async () => {
  await assert.rejects(
    expectedJson({ ...options, id: "storage/directories-volume" }),
    {
      message: `no exact request in expectation fixture storage/directories-volume (${process.platform})`,
    },
  );
});

test("a named expectation requires a fixture for the current platform", async () => {
  const id =
    process.platform === "win32"
      ? "storage/posix-root-fd"
      : "gocompat/windows-full-path";
  await assert.rejects(expectedJson({ ...options, id }), {
    message: `missing expectation fixture ${id} (${process.platform})`,
  });
});

test("a named expectation refuses relative path IDs", async () => {
  const id = "../storage/directories-volume";
  await assert.rejects(expectedJson({ ...options, id }), {
    message: `invalid expectation ID ${id}`,
  });
});
