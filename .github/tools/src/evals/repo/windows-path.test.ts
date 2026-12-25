import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createWindowsPathValidator,
  queryWindowsDeviceNames,
  WindowsPathCapabilityError,
} from "./windows-path.ts";

test("ordinary and exact reserved paths never query native classification", () => {
  const valid = createWindowsPathValidator(() => {
    throw new Error("unexpected native query");
  });
  for (const path of [
    "skills/a/SKILL.md",
    "normal.txt",
    "CONTEXT.txt",
    "CONIN",
    "CONOUT$X",
    "COM0",
    "LPT0",
  ])
    assert.equal(valid(path), true, path);
  for (const path of [
    "NUL",
    "con",
    "prn",
    "aux",
    "folder/COM¹",
    "folder/lpt³",
    "CONIN$",
    "conout$",
    "a:b",
    "a\\b",
  ])
    assert.equal(valid(path), false, path);
});

test("suffix candidates are batched, classified by the host, and cached exactly", () => {
  const calls: string[][] = [];
  const valid = createWindowsPathValidator((names) => {
    calls.push([...names]);
    return names.map((n) => n === "NUL.");
  });
  assert.equal(valid("CON.txt/NUL.txt/CON.txt"), true);
  assert.deepEqual(calls, [["CON.txt", "NUL.txt"]]);
  assert.equal(valid("NUL.txt/CON.txt"), true);
  assert.equal(calls.length, 1);
  assert.equal(valid("NUL."), false);
  assert.equal(valid("con.txt"), true);
  assert.deepEqual(calls[2], ["con.txt"]);
});

test("negative: invalid SystemRoot throws WindowsPathCapabilityError", () => {
  assert.deepEqual(queryWindowsDeviceNames([]), []);
  assert.throws(
    () => queryWindowsDeviceNames(["NUL."], { systemRoot: "relative" }),
    WindowsPathCapabilityError,
  );
  assert.throws(
    () => queryWindowsDeviceNames(["NUL."], { systemRoot: "" }),
    WindowsPathCapabilityError,
  );
});

test(
  "native Windows classifier handles reserved and suffixed names",
  { skip: process.platform !== "win32" && "Windows only" },
  () => {
    const names = ["NUL", "NUL ", "NUL.", "CON.txt", "COM¹.txt", "CONIN$"];
    const result = queryWindowsDeviceNames(names);
    assert.equal(result.length, names.length);
    assert.deepEqual(result.slice(0, 3), [true, true, true]);
    assert.equal(result[5], true);
  },
);
