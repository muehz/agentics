import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fakeIo } from "../cli/testing/fake-io.ts";
import { FlagSet, repeatRejecting } from "./flagset.ts";
import { parseVerbFlags, printDefaults } from "./usage.ts";

function golden(name: string): string {
  return readFileSync(new URL(`fixtures/${name}.txt`, import.meta.url), "utf8");
}
function digestFlags() {
  const set = new FlagSet("evals digest");
  set.string("skill", "", "skill name");
  set.string("repo", "", "agentics checkout root");
  return set;
}
const output = () => fakeIo({ cwd: process.cwd(), env: {} });

test("digest help and invalid flags match captured Go bytes", () => {
  const io = output();
  assert.deepEqual(parseVerbFlags(digestFlags(), ["-h"], io), {
    status: "help",
  });
  assert.equal(io.stdoutText, golden("digest-help"));
  assert.equal(io.stderrText, "");
  const invalid = output();
  assert.deepEqual(parseVerbFlags(digestFlags(), ["--bogus"], invalid), {
    status: "error",
    message: "flag provided but not defined: -bogus",
  });
  assert.equal(invalid.stderrText, golden("digest-bogus"));
  assert.equal(invalid.stdoutText, "");
  assert.equal(
    printDefaults(digestFlags()),
    golden("digest-help").split("\n").slice(1).join("\n"),
  );
});

test("check help matches captured Go bytes and success prints nothing", () => {
  const set = new FlagSet("evals check");
  set.string("repo", "", "agentics checkout root");
  set.bool(
    "json",
    false,
    "print one JSON object per failure, then a closing line",
  );
  const io = output();
  assert.deepEqual(parseVerbFlags(set, ["--help"], io), { status: "help" });
  assert.equal(io.stdoutText, golden("check-help"));
  assert.equal(io.stderrText, "");
  const success = output();
  assert.deepEqual(parseVerbFlags(set, ["--json"], success), { status: "ok" });
  assert.equal(success.stdoutText + success.stderrText, "");
});

test("defaults sort names and preserve Go parameter, alignment and zero rules", () => {
  const set = new FlagSet("example");
  set.string("z", 'a\n"b', "read `FILE`\nthen finish");
  set.duration("timeout", 900_000_000_000n, "time limit");
  set.int("count", 7, "number");
  set.bool("x", true, "enabled");
  set.bool("é", false, "unicode name");
  set.string("zero", "", "empty");
  set.duration("zero-duration", 0n, "no limit");
  set.value("custom", repeatRejecting("seed"), "a value");
  set.string("quote", "", "unpaired ` quote");
  assert.equal(
    printDefaults(set),
    "  -count int\n    \tnumber (default 7)\n" +
      "  -custom value\n    \ta value (default seed)\n" +
      "  -quote string\n    \tunpaired ` quote\n" +
      "  -timeout duration\n    \ttime limit (default 15m0s)\n" +
      "  -x\tenabled (default true)\n" +
      '  -z FILE\n    \tread FILE\n    \tthen finish (default "a\\n\\\"b")\n' +
      "  -zero string\n    \tempty\n" +
      "  -zero-duration duration\n    \tno limit\n" +
      "  -é\n    \tunicode name\n",
  );
});
