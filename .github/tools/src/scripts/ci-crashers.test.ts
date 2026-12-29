// Synthetic corpus controls for the Go fuzz failure upload.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { captureCorpus, collectCrashers } from "./ci-crashers.ts";

const sample = 'go test fuzz v1\n[]byte("input")\n';
const failure = {
  packagePath: "internal/flow",
  name: "FuzzFlowRows",
  outcome: "failure",
  unsafeLog: false,
  corpusId: hash("sha256", sample, "hex").slice(0, 16),
} as const;
const prefix = "internal/flow/testdata/fuzz/FuzzFlowRows/";
const relative = prefix + failure.corpusId;

function fixture(t: TestContext) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "fuzz-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const root = path.join(repo, "hooks/go");
  const temp = path.join(repo, "temp");
  fs.mkdirSync(temp);
  fs.mkdirSync(root, { recursive: true });
  function write(name = relative, data = sample) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
    return file;
  }
  return { repo, root, temp, write };
}

test("reject pre-existing files even when the reported path matches", (t) => {
  const { repo, temp, write } = fixture(t);
  write();
  const before = captureCorpus(repo);
  assert.deepEqual(collectCrashers(before, [failure], temp), {
    ok: false,
    reason: "pre-existing corpus input",
  });
  assert.deepEqual(fs.readdirSync(temp), []);
});

test("export exactly fresh failed inputs into a new stage and preserve replay paths", (t) => {
  const { repo, temp, write } = fixture(t);
  write(prefix + "committed");
  fs.mkdirSync(path.join(temp, "fuzz-crashers"));
  const before = captureCorpus(repo);
  assert.deepEqual(collectCrashers(before, [], temp), {
    ok: true,
    directory: null,
    paths: [],
  });
  write();
  const exported = collectCrashers(before, [failure], temp);
  assert.ok(exported.ok && exported.directory);
  assert.deepEqual(exported.paths, [relative]);
  assert.equal(path.dirname(exported.directory), temp);
  assert.notEqual(exported.directory, path.join(temp, "fuzz-crashers"));
  assert.equal(
    fs.readFileSync(path.join(exported.directory, relative), "utf8"),
    sample,
  );
  assert.deepEqual(fs.readdirSync(path.join(exported.directory, prefix)), [
    failure.corpusId,
  ]);
});

for (const extra of [
  prefix + "unexpected.log",
  prefix + "nested/another",
  relative.replace("FuzzFlowRows", "FuzzOther"),
  relative.replace("internal/flow", "other"),
]) {
  test("block the whole upload on an unreported file at " + extra, (t) => {
    const { repo, temp, write } = fixture(t);
    const before = captureCorpus(repo);
    write();
    const file = write(extra);
    assert.deepEqual(collectCrashers(before, [failure], temp), {
      ok: false,
      reason: "unexpected corpus file",
    });
    assert.deepEqual(fs.readdirSync(temp), []);
    fs.unlinkSync(file);
    assert.ok(collectCrashers(before, [failure], temp).ok);
  });
}

test("require a matching new file and failure for every reported input", (t) => {
  const { repo, temp, write } = fixture(t);
  const before = captureCorpus(repo);
  assert.deepEqual(collectCrashers(before, [failure], temp), {
    ok: false,
    reason: "missing corpus input",
  });
  write();
  for (const result of [
    { ...failure, outcome: "success" },
    { ...failure, packagePath: "../internal/flow" },
    { ...failure, name: "FuzzWrong/../FuzzFlowRows" },
    { ...failure, corpusId: "../other" },
    { ...failure, corpusId: "other.txt" },
  ]) {
    assert.deepEqual(collectCrashers(before, [result], temp), {
      ok: false,
      reason: "invalid crash report",
    });
  }
  assert.deepEqual(fs.readdirSync(temp), []);
  assert.ok(collectCrashers(before, [failure], temp).ok);
});

test("refuse a hard-linked input before reading or staging", (t) => {
  const { repo, temp, root, write } = fixture(t);
  const before = captureCorpus(repo);
  const file = write();
  const alias = path.join(root, "alias");
  fs.linkSync(file, alias);
  assert.deepEqual(collectCrashers(before, [failure], temp), {
    ok: false,
    reason: "unsafe corpus entry",
  });
  assert.deepEqual(fs.readdirSync(temp), []);
  fs.unlinkSync(alias);
  assert.ok(collectCrashers(before, [failure], temp).ok);
});

test("refuse linked package directories both before and after the run", (t) => {
  const { repo, temp, root, write } = fixture(t);
  const before = captureCorpus(repo);
  const dir = path.join(root, failure.packagePath);
  const external = path.join(repo, "external");
  const linkedInput = path.join(
    external,
    "testdata/fuzz",
    failure.name,
    failure.corpusId,
  );
  fs.mkdirSync(path.dirname(linkedInput), { recursive: true });
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.writeFileSync(linkedInput, sample);
  fs.symlinkSync(external, dir, "junction");
  assert.deepEqual(collectCrashers(before, [failure], temp), {
    ok: false,
    reason: "unsafe corpus entry",
  });
  assert.throws(() => captureCorpus(repo), /unsafe corpus entry/);
  assert.deepEqual(fs.readdirSync(temp), []);
  fs.unlinkSync(dir);
  write();
  assert.ok(collectCrashers(before, [failure], temp).ok);
});

test("reject non-corpus data and a changed Go input before export", (t) => {
  const { repo, temp, write } = fixture(t);
  const before = captureCorpus(repo);
  for (const data of [
    "not a corpus",
    "go test fuzz v1\n",
    'go test fuzz v1\nstring("ok")\nextra log line\n',
  ]) {
    const corpusId = hash("sha256", data, "hex").slice(0, 16);
    const file = write(prefix + corpusId, data);
    assert.deepEqual(
      collectCrashers(before, [{ ...failure, corpusId }], temp),
      {
        ok: false,
        reason: "invalid corpus data",
      },
    );
    fs.unlinkSync(file);
  }
  write(relative, 'go test fuzz v1\nstring("changed")\n');
  assert.deepEqual(collectCrashers(before, [failure], temp), {
    ok: false,
    reason: "invalid corpus data",
  });
  assert.deepEqual(fs.readdirSync(temp), []);
  write();
  assert.ok(collectCrashers(before, [failure], temp).ok);
});

test("a synthetic marker in the run log blocks publication without hiding failed targets", (t) => {
  const { repo, temp, write } = fixture(t);
  const before = captureCorpus(repo);
  write();
  const marker = "AGX_SYNTH_SECRET_MARKER_7F3A9C";
  const results = [
    Object.freeze(failure),
    { ...failure, name: "FuzzOther", corpusId: null, unsafeLog: true },
  ];
  assert.deepEqual(collectCrashers(before, results, temp), {
    ok: false,
    reason: "unsafe fuzz log",
  });
  assert.deepEqual(
    collectCrashers(before, [failure], temp, "diagnostic: " + marker),
    { ok: false, reason: "unsafe fuzz log" },
  );
  assert.equal(results[0]?.outcome, "failure");
  assert.deepEqual(fs.readdirSync(temp), []);
  assert.ok(collectCrashers(before, [failure], temp, "clean log").ok);
});

test("a staging error cannot expose OS diagnostics or replace a target failure", (t) => {
  const { repo, temp, write } = fixture(t);
  const before = captureCorpus(repo);
  write();
  assert.deepEqual(
    collectCrashers(before, [failure], path.join(temp, "private", "missing")),
    { ok: false, reason: "corpus collection failed" },
  );
  assert.ok(collectCrashers(before, [failure], temp).ok);
});

function requireReplay(output: string) {
  assert.ok(
    /^\s*--- PASS: FuzzFlowRows\/replay124 \(/m.test(output),
    "missing replay124 pass",
  );
  assert.ok(
    /^ok\s+github\.com\/muehz\/agentics\/hooks\/go\/internal\/flow\s/m.test(
      output,
    ),
    "missing flow package pass",
  );
  assert.ok(
    output.includes("exactly one matching logical row"),
    "missing logical row evidence",
  );
}

test("SyntheticReplay", (t) => {
  const { repo, temp, write } = fixture(t);
  const before = captureCorpus(repo);
  const id = "replay124";
  const header =
    "ts\tsession\tphase\tevent\ttarget\tstatus\twhy\tevidence\tnext";
  const row =
    "2026-10-14T09:00:00Z\ts1\tspec\tcreate\tspec.md\tok\tdraft\tspec.md\tspec go";
  const input = JSON.stringify([header, row, header].join("\n"));
  write(prefix + id, "go test fuzz v1\n[]byte(" + input + ")\n");
  const staged = collectCrashers(before, [{ ...failure, corpusId: id }], temp);
  assert.ok(staged.ok && staged.directory);
  assert.deepEqual(staged.paths, [prefix + id]);
  const cwd = path.join(repo, "replay");
  const module = path.join(cwd, "hooks/go");
  const source = path.resolve(import.meta.dirname, "../../../../hooks/go");
  for (const file of [
    "go.mod",
    ...fs.globSync("internal/**/*.go", { cwd: source }),
  ]) {
    const target = path.join(module, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, fs.readFileSync(path.join(source, file)));
  }
  fs.mkdirSync(path.join(module, prefix), { recursive: true });
  fs.copyFileSync(
    path.join(staged.directory, prefix + id),
    path.join(module, prefix + id),
    fs.constants.COPYFILE_EXCL,
  );

  // Observe equality without logging any row contents. Only the disposable test gets the trace.
  const testFile = path.join(module, "internal/flow/ledger_fuzz_test.go");
  const observed = "for i := range 2 {\n\t\t\tgot := loadFlowRows(body)";
  const trace =
    observed +
    "\nif slices.Equal(got.logical, []string{" +
    JSON.stringify(row) +
    '}) { t.Log("exactly one matching logical row") }';
  fs.writeFileSync(
    testFile,
    fs
      .readFileSync(testFile, "utf8")
      .replaceAll("\r\n", "\n")
      .replace(observed, trace),
  );

  function replay() {
    const run = spawnSync(
      "go",
      [
        "test",
        "-C",
        "hooks/go",
        "-count=1",
        "-v",
        "-run",
        "^FuzzFlowRows$/^replay124$",
        "./internal/flow",
      ],
      {
        cwd,
        encoding: "utf8",
        env: {
          ...process.env,
          GOWORK: "off",
          GOENV: "off",
          GOPROXY: "off",
          GOFLAGS: "",
          CGO_ENABLED: "0",
        },
      },
    );
    assert.ifError(run.error);
    return run;
  }
  const reader = path.join(module, "internal/flow/rows.go");
  const original = fs.readFileSync(reader, "utf8");
  const broken = original.replace(
    "rows = append(rows, cells)",
    'if cells[1] != "s1" { rows = append(rows, cells) }',
  );
  assert.notEqual(broken, original);
  fs.writeFileSync(reader, broken);
  try {
    const failed = replay();
    assert.equal(failed.status, 1);
    assert.ok(
      failed.stdout.includes("--- FAIL: FuzzFlowRows/replay124 (") &&
        failed.stdout.includes(
          "logical row mismatch: got 1 writes and 0 rows, want 1 writes and 1 rows",
        ),
      "missing logical row mismatch",
    );
  } finally {
    fs.writeFileSync(reader, original);
  }

  for (let i = 0; i < 2; i++) {
    const clean = replay();
    assert.equal(clean.status, 0);
    requireReplay(clean.stdout);
    assert.throws(
      () =>
        requireReplay(
          clean.stdout.replace("--- PASS: FuzzFlowRows/replay124 (", ""),
        ),
      /missing replay124 pass/,
    );
  }
});
