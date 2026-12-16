import assert from "node:assert/strict";
import test from "node:test";
import { fakeIo } from "../cli/testing/fake-io.ts";
import { FlagSet } from "../flags/flagset.ts";
import { parseVerbFlags, printDefaults } from "../flags/usage.ts";
import { addProgressFlag } from "./flag.ts";

// "repo" sorts after "progress", so a filter that leaves a blank line or
// reorders the remaining flags changes the bytes.
function observeFlags(): FlagSet {
  const set = new FlagSet("evals observe");
  set.string("skill", "", "skill name");
  set.string("repo", "", "agentics checkout root");
  return set;
}
function withProgress(): { set: FlagSet; progress: () => string } {
  const set = observeFlags();
  return { set, progress: addProgressFlag(set) };
}
const output = () => fakeIo({ cwd: process.cwd(), env: {} });
const usageBlock = `Usage of evals observe:\n${printDefaults(observeFlags())}`;

test("the hidden flag parses with one or two dashes, = or a separate value", () => {
  for (const argv of [
    ["--progress=out.jsonl"],
    ["-progress", "out.jsonl"],
    ["-progress=out.jsonl"],
    ["--progress", "out.jsonl"],
  ]) {
    const { set, progress } = withProgress();
    assert.deepEqual(set.parse(argv), { status: "ok" }, argv.join(" "));
    assert.equal(progress(), "out.jsonl", argv.join(" "));
    assert.equal(set.isSet("progress"), true);
  }
  const dash = withProgress();
  assert.deepEqual(dash.set.parse(["--progress", "-"]), { status: "ok" });
  assert.equal(dash.progress(), "-");
  const empty = withProgress();
  assert.deepEqual(empty.set.parse(["--progress="]), { status: "ok" });
  assert.equal(empty.progress(), "");
});

test("the last repeated value wins and the default is empty", () => {
  const repeated = withProgress();
  assert.deepEqual(
    repeated.set.parse(["--progress", "a", "--skill", "s", "--progress", "b"]),
    { status: "ok" },
  );
  assert.equal(repeated.progress(), "b");
  const absent = withProgress();
  assert.deepEqual(absent.set.parse(["--skill", "s"]), { status: "ok" });
  assert.equal(absent.progress(), "");
  assert.equal(absent.set.isSet("progress"), false);
});

test("a missing value fails with Go's text and the usage block without the flag", () => {
  const { set } = withProgress();
  const io = output();
  assert.deepEqual(parseVerbFlags(set, ["--progress"], io), {
    status: "error",
    message: "flag needs an argument: -progress",
  });
  assert.equal(
    io.stderrText,
    `flag needs an argument: -progress\n${usageBlock}`,
  );
  assert.equal(io.stdoutText, "");
  assert.doesNotMatch(
    io.stderrText.split("\n").slice(1).join("\n"),
    /progress/,
  );
});

test("a positional before the flag ends flag parsing", () => {
  const { set, progress } = withProgress();
  assert.deepEqual(set.parse(["x", "--progress", "a"]), { status: "ok" });
  assert.equal(progress(), "");
  assert.deepEqual(set.args(), ["x", "--progress", "a"]);
});

test("negative: hidden flag leaves usage bytes unchanged", () => {
  const help = output();
  const helpWithout = output();
  assert.deepEqual(parseVerbFlags(withProgress().set, ["-h"], help), {
    status: "help",
  });
  assert.deepEqual(parseVerbFlags(observeFlags(), ["-h"], helpWithout), {
    status: "help",
  });
  assert.equal(help.stdoutText, helpWithout.stdoutText, "usage text changed");
  assert.equal(help.stderrText, "");
  assert.match(help.stdoutText, /-skill/);
  assert.doesNotMatch(help.stdoutText, /progress/);

  const bogus = output();
  const bogusWithout = output();
  assert.deepEqual(parseVerbFlags(withProgress().set, ["--bogus"], bogus), {
    status: "error",
    message: "flag provided but not defined: -bogus",
  });
  parseVerbFlags(observeFlags(), ["--bogus"], bogusWithout);
  assert.equal(bogus.stderrText, bogusWithout.stderrText, "usage text changed");
  assert.equal(
    bogus.stderrText,
    `flag provided but not defined: -bogus\n${usageBlock}`,
  );
  assert.equal(bogus.stdoutText, "");

  assert.equal(
    printDefaults(withProgress().set),
    printDefaults(observeFlags()),
    "usage text changed",
  );
});

test("a set without the flag rejects it as Go does", () => {
  const io = output();
  assert.deepEqual(parseVerbFlags(observeFlags(), ["--progress", "x"], io), {
    status: "error",
    message: "flag provided but not defined: -progress",
  });
  assert.equal(
    io.stderrText,
    `flag provided but not defined: -progress\n${usageBlock}`,
  );
});

test("hiding keeps the flag in the registered list", () => {
  const { set } = withProgress();
  const names = set.flags().map((flag) => flag.name);
  assert.deepEqual(names, ["skill", "repo", "progress"]);
  const progress = set.flags().find((flag) => flag.name === "progress")!;
  assert.equal(progress.hidden, true);
  assert.equal(progress.kind, "string");
  assert.equal(progress.defaultValue, "");
  const skill = set.flags().find((flag) => flag.name === "skill")!;
  assert.equal("hidden" in skill, false);
});

test("negative: hide rejects a name that is not registered", () => {
  const set = observeFlags();
  assert.throws(() => set.hide("nope"), {
    constructor: Error,
    message: "evals observe flag not defined: nope",
  });
});
