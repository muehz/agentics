import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  baseline,
  appendProbe,
  excludePatterns,
  goflags,
  gremlinsArgs,
  runPackages,
} from "./mutation-gremlins.ts";

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-fixture-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const mod = path.join(root, "repo", "hooks", "go");
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(mod, rel)), { recursive: true });
    fs.writeFileSync(path.join(mod, rel), text);
  };
  write("go.mod", "module example.com/m\n\ngo 1.27\n");
  fs.writeFileSync(path.join(root, "repo", "outside.txt"), "x");
  write("plain/plain.go", "package plain\n\nfunc One() int { return 1 }\n");
  write(
    "plain/plain_test.go",
    'package plain\n\nimport "testing"\n\nfunc TestOne(t *testing.T) { if One() != 1 { t.Fatal() } }\n',
  );
  write("outside/outside.go", "package outside\n");
  write(
    "outside/outside_test.go",
    'package outside\n\nimport ("os"; "testing")\n\nfunc TestRead(t *testing.T) { if _, err := os.ReadFile("../../../outside.txt"); err != nil { t.Fatal(err) } }\n',
  );
  write("hashed/hashed.go", "package hashed\n");
  write(
    "hashed/hashed_test.go",
    'package hashed\n\nimport ("os"; "testing")\n\nfunc TestHash(t *testing.T) { b, _ := os.ReadFile("hashed.go"); if string(b) != "package hashed\\n" { t.Fatal("source changed") } }\n',
  );
  return mod;
}

test("a plain package passes both phases", (t) => {
  assert.deepEqual(baseline(fixture(t), "./plain", {}), {
    pkg: "./plain",
    ok: true,
  });
});

test("a test that reads outside the module fails phase 1 in the copy", (t) => {
  const result = baseline(fixture(t), "./outside", {});
  assert.equal(result.ok, false);
  assert.match(result.reason, /^fails in an isolated copy/);
});

test("a test that reads its own source fails phase 2", (t) => {
  const result = baseline(fixture(t), "./hashed", {});
  assert.equal(result.ok, false);
  assert.match(result.reason, /^fails after a comment-only change/);
});

test("the probe adds one comment line and keeps the code", () => {
  assert.equal(
    appendProbe("package x\n"),
    "package x\n\n// mutation baseline probe\n",
  );
});

test("nested folders and unchanged top-level files become exclude patterns", () => {
  assert.deepEqual(excludePatterns(["a.go", "b.go", "c.go"], ["b.go"]), [
    "/",
    "^a\\.go$",
    "^c\\.go$",
  ]);
});

test("a full-package run excludes only nested folders", () => {
  assert.deepEqual(excludePatterns(["a.go", "b.go"]), ["/"]);
});

test("a file name with regex characters is escaped", () => {
  assert.deepEqual(excludePatterns(["a+b.go"], []), ["/", "^a\\+b\\.go$"]);
});

test("a changed-files run excludes the package's other files and writes JSON", () => {
  assert.deepEqual(
    gremlinsArgs("./internal/x", ["a.go", "b.go"], ["b.go"], "/out/x.json"),
    [
      "unleash",
      "--workers",
      "4",
      "--output",
      "/out/x.json",
      "--exclude-files",
      "/",
      "--exclude-files",
      "^a\\.go$",
      "./internal/x",
    ],
  );
});

test("a full-package gremlins run excludes only nested folders", () => {
  assert.deepEqual(gremlinsArgs("./internal/x", ["a.go"], null, "/o.json"), [
    "unleash",
    "--workers",
    "4",
    "--output",
    "/o.json",
    "--exclude-files",
    "/",
    "./internal/x",
  ]);
});

test("a package that fails the baseline is a tool failure", (t) => {
  const out = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), "mutation-out-")),
    "g.json",
  );
  t.after(() => fs.rmSync(path.dirname(out), { recursive: true, force: true }));
  const failures = runPackages(
    [{ pkg: "./internal/no-such-package", changed: null }],
    out,
    () => assert.fail("gremlins must not run for an excluded package"),
  );
  assert.equal(failures, 1);
  const entry = JSON.parse(fs.readFileSync(out, "utf8")).packages[0];
  assert.equal(entry.baseline.ok, false);
});

test("a gremlins run that fails or writes nothing is a tool failure", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-out-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const target = [{ pkg: "./internal/toolname", changed: null }];
  const crash = runPackages(target, path.join(dir, "a.json"), () => ({
    status: null,
    error: new Error("spawn gremlins ENOENT"),
  }));
  assert.equal(crash, 1);
  assert.match(
    JSON.parse(fs.readFileSync(path.join(dir, "a.json"), "utf8")).packages[0]
      .error,
    /ENOENT/,
  );
  const silent = runPackages(target, path.join(dir, "b.json"), () => ({
    status: 0,
  }));
  assert.equal(silent, 1);
  assert.match(
    JSON.parse(fs.readFileSync(path.join(dir, "b.json"), "utf8")).packages[0]
      .error,
    /no result file/,
  );
});

test("a finished gremlins run is not a failure", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-out-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const failures = runPackages(
    [{ pkg: "./internal/toolname", changed: null }],
    path.join(dir, "c.json"),
    (_cmd, args) => {
      fs.writeFileSync(outputArg(args), '{"files":[]}');
      return { status: 0 };
    },
  );
  assert.equal(failures, 0);
});

test("results already written survive a run that stops early", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-out-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, "d.json");
  let calls = 0;
  assert.throws(() =>
    runPackages(
      [
        { pkg: "./internal/toolname", changed: null },
        { pkg: "./internal/toolname", changed: null },
      ],
      out,
      (_cmd, args) => {
        if (++calls === 2) throw new Error("time limit");
        fs.writeFileSync(outputArg(args), '{"files":[]}');
        return { status: 0 };
      },
    ),
  );
  assert.equal(JSON.parse(fs.readFileSync(out, "utf8")).packages.length, 1);
});

test("gremlins runs with the Go test cache off and, on Linux, the memory limit", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-out-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let seen: string | undefined;
  runPackages(
    [{ pkg: "./internal/toolname", changed: null }],
    path.join(dir, "e.json"),
    (_cmd, args, options) => {
      seen = options.env!.GOFLAGS;
      fs.writeFileSync(outputArg(args), '{"files":[]}');
      return { status: 0 };
    },
  );
  assert.match(seen!, /(^| )-count=1( |$)/);
  if (process.platform === "linux")
    assert.match(seen!, /(^| )-exec=\S+limit-test-memory\.sh( |$)/);
});

test("on Linux each test binary runs through a wrapper that caps its data segment", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-out-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const flags = goflags(dir, "linux");
  assert.match(flags, /(^| )-count=1( |$)/);
  const wrapper = /(?:^| )-exec=(\S+)/.exec(flags)?.[1];
  assert.equal(wrapper, path.join(dir, "limit-test-memory.sh"));
  assert.match(
    fs.readFileSync(wrapper, "utf8"),
    /^ulimit -d 2097152 \|\| exit 1$/m,
  );
  if (process.platform === "linux") {
    const run = spawnSync(wrapper, ["sh", "-c", "ulimit -d"], {
      encoding: "utf8",
    });
    assert.equal(run.stdout.trim(), "2097152");
  }
  assert.doesNotMatch(goflags(dir, "win32"), /-exec=/);
});

test("a gremlins result file that does not parse is a tool failure", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-out-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, "f.json");
  const failures = runPackages(
    [{ pkg: "./internal/toolname", changed: null }],
    out,
    (_cmd, args) => {
      fs.writeFileSync(outputArg(args), "{ cut off");
      return { status: 0 };
    },
  );
  assert.equal(failures, 1);
  const entry = JSON.parse(fs.readFileSync(out, "utf8")).packages[0];
  assert.equal(entry.result, undefined);
  assert.match(entry.error, /unreadable result file/);
});

function outputArg(args: readonly unknown[]): string {
  const value = args[args.indexOf("--output") + 1];
  assert.equal(typeof value, "string");
  return value as string;
}

test("a --files run without a file is refused instead of excluding the whole package", () => {
  for (const args of [
    ["--files", "./internal/flow"],
    ["--files", "./internal/flow", "--out", "unused.json"],
  ]) {
    const run = spawnSync(
      process.execPath,
      [path.join(import.meta.dirname, "mutation-gremlins.ts"), ...args],
      { encoding: "utf8" },
    );
    assert.equal(run.status, 2);
    assert.match(run.stderr, /usage: .*--files <pkg> <file> \.\.\./);
  }
});

test("a package without mutants is an empty result only when a dry run says so", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-out-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const target = [{ pkg: "./internal/toolname", changed: null }];
  const runWith =
    (dry: (args: readonly unknown[]) => Record<string, unknown>) =>
    (_cmd: string, args: unknown[]) =>
      args.includes("--dry-run") ? { status: 0, ...dry(args) } : { status: 0 };
  const empty = path.join(dir, "empty.json");
  const calls: unknown[][] = [];
  assert.equal(
    runPackages(target, empty, (cmd, args) => {
      calls.push(args);
      return runWith(() => ({ stdout: "\nNo results to report.\n" }))(
        cmd,
        args,
      );
    }),
    0,
  );
  assert.deepEqual(calls[1], [
    calls[0]![0],
    "--dry-run",
    ...calls[0]!.slice(1),
  ]);
  const entry = JSON.parse(fs.readFileSync(empty, "utf8")).packages[0];
  assert.equal(entry.error, undefined);
  assert.deepEqual(entry.result.files, []);
  assert.equal(entry.result.mutants_total, 0);
  for (const [name, dry] of [
    ["exit", () => ({ status: 1, stdout: "No results to report.\n" })],
    ["silent", () => ({ stdout: "" })],
    ["other", () => ({ stdout: "Dry run completed\nRunnable: 3\n" })],
    [
      "file",
      (args: readonly unknown[]) => {
        fs.writeFileSync(outputArg(args), '{"files":[]}');
        return { stdout: "No results to report.\n" };
      },
    ],
  ] as const) {
    const out = path.join(dir, `${name}.json`);
    assert.equal(runPackages(target, out, runWith(dry)), 1, name);
    assert.match(
      JSON.parse(fs.readFileSync(out, "utf8")).packages[0].error,
      /no result file/,
      name,
    );
  }
});
