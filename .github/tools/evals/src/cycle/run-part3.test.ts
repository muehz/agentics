import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { retainedRunReader } from "../cli/retained-reader.ts";
import { readCycleRecord } from "../runs/evalrun.ts";
import { FailureKind } from "../runs/failure.ts";
import { Status } from "./config.ts";
import { run } from "./run.ts";
import { SymlinkError } from "./source.ts";
import {
  assertRejected,
  asset,
  checkout,
  committed,
  config,
  git,
  legacyBuilder,
  live,
  noEnv,
  passingLoader,
  recordAt,
  recorder,
  sandboxes,
  temporary,
  unusedReader,
  write,
} from "./testing/run.ts";

after(() => {
  for (const sandbox of sandboxes) sandbox.dispose();
  for (const directory of temporary)
    rmSync(directory, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
});

test("negative: blocked results after publication keep the record, run remaining scenarios, and still aggregate", async () => {
  const sandbox = checkout();
  const cycle = config(sandbox);
  const broke = new Error("exit status 2");
  const builder = legacyBuilder((call) => {
    if (call.scenario === "adversarial")
      writeFileSync(path.join(cycle.outputDir, "edge"), "in the way");
  });
  const lanes = recorder({
    attempts: (request) =>
      request.scenario === "happy"
        ? [
            {
              provider: "claude",
              kind: FailureKind.Timeout,
              err: broke,
              warnings: ["kept"],
            },
          ]
        : [{ provider: "claude", kind: "", err: null, warnings: null }],
  });
  const outcome = await run(
    live(),
    cycle,
    {
      reader: retainedRunReader,
      preflight: async () => {},
      packetBuilder: builder.packetBuilder,
      launch: lanes.launch,
    },
    noEnv,
  );

  assert.equal(outcome.status, Status.Incomplete);
  assert.notEqual(outcome.report, null);
  assert.deepEqual(outcome.record, recordAt(cycle.outputDir));
  assert.deepEqual(outcome.diagnostics, [outcome.err]);
  assert.ok(existsSync(path.join(cycle.outputDir, "packets", "happy")));
  assert.deepEqual(lanes.requests.map((request) => request.scenario).sort(), [
    "adversarial",
    "happy",
    "routing_boundary",
  ]);
  assert.deepEqual(outcome.failures, [
    {
      scenario: "happy",
      configuration: "with_skill",
      provider: "claude",
      kind: "timeout",
      err: broke,
    },
  ]);
  assert.deepEqual(outcome.report?.warnings, [
    { scenario: "happy", provider: "claude", message: "kept" },
  ]);
  for (const scenario of ["adversarial", "happy", "routing_boundary"])
    assert.ok(
      existsSync(path.join(cycle.outputDir, scenario, "claude.scorecard.json")),
      `expected ${scenario} scorecard on disk`,
    );
  assert.notEqual(outcome.report?.aggregateErr, null);
  assert.match(outcome.err?.message ?? "", /^create edge results: /);
});

test("negative: a rejected launch does not cancel sibling scenarios and still reports present cards", async () => {
  const sandbox = checkout();
  const cycle = config(sandbox);
  const refused = new Error("no workspace");
  const ok = recorder();
  let launches = 0;
  const outcome = await run(
    live(),
    cycle,
    {
      reader: retainedRunReader,
      preflight: async () => {},
      packetBuilder: legacyBuilder().packetBuilder,
      launch: async (signal, request) => {
        launches++;
        if (request.scenario === "edge") throw refused;
        return ok.launch(signal, request);
      },
    },
    noEnv,
  );

  assert.equal(launches, 4);
  assert.equal(outcome.status, Status.Incomplete);
  assert.equal(outcome.err?.message, "prepare edge results: no workspace");
  assert.equal(outcome.err?.cause, refused);
  assert.deepEqual(outcome.diagnostics, [outcome.err]);
  assert.deepEqual(outcome.failures, []);
  assert.notEqual(outcome.report, null);
  assert.equal(outcome.report?.lanes?.[0]?.N, 3);
  assert.deepEqual(outcome.report?.lanes?.[0]?.Missing, ["edge"]);
  assert.deepEqual(outcome.record, recordAt(cycle.outputDir));
});

test("negative: a cycle.json that cannot be published refuses the launch", async () => {
  const sandbox = checkout();
  const cycle = config(sandbox);
  const builder = legacyBuilder((call) => {
    if (call.scenario === "adversarial")
      write(path.join(cycle.outputDir, "cycle.json"), "occupied", "x");
  });
  const lanes = recorder();

  const outcome = await run(
    live(),
    cycle,
    {
      reader: unusedReader,
      preflight: async () => {},
      packetBuilder: builder.packetBuilder,
      launch: lanes.launch,
      aggregateLoader: passingLoader,
    },
    noEnv,
  );

  assert.equal(lanes.requests.length, 0);
  const err = assertRejected(outcome, Status.PreflightRejected);
  assert.ok(err.message.startsWith("publish cycle.json: "), err.message);
  assert.ok(err.cause instanceof Error);
  assert.equal(existsSync(path.join(cycle.outputDir, "packets")), false);
});

test("negative: a packet that cannot be built refuses the launch", async () => {
  const sandbox = checkout();
  const cycle = config(sandbox);
  const refused = new Error("no bank");
  const lanes = recorder();

  const outcome = await run(
    live(),
    cycle,
    {
      reader: unusedReader,
      preflight: async () => {},
      packetBuilder: async () => {
        throw refused;
      },
      launch: lanes.launch,
      aggregateLoader: passingLoader,
    },
    noEnv,
  );

  assert.equal(lanes.requests.length, 0);
  const err = assertRejected(outcome, Status.PreflightRejected);
  assert.equal(err.message, "prepare packets: build happy packet: no bank");
  assert.equal((err.cause as Error).cause, refused);
  assert.deepEqual(outcome.diagnostics, [err]);
});

test("negative: a ref export is removed before the first launch and recorded as the source", async () => {
  const sandbox = committed();
  const commit = git(sandbox.root, ["rev-parse", "HEAD"]);
  // The checkout moves on after the commit; the packets must not see it.
  sandbox.write(asset, "uncommitted edit\n");
  const cycle = config(sandbox, { ref: "HEAD" });
  const builder = legacyBuilder();
  let exportAtFirstLaunch: boolean | undefined;
  const lanes = recorder({
    before(_request, call) {
      if (call === 1) exportAtFirstLaunch = existsSync(builder.calls[0]!.repo);
    },
  });

  const outcome = await run(
    live(),
    cycle,
    {
      reader: unusedReader,
      preflight: async () => {},
      packetBuilder: builder.packetBuilder,
      launch: lanes.launch,
      aggregateLoader: passingLoader,
    },
    noEnv,
  );

  assert.equal(outcome.err, null);
  assert.equal(outcome.diagnostics, null);
  assert.equal(outcome.status, Status.Complete);
  const exported = builder.calls[0]!.repo;
  assert.notEqual(exported, sandbox.root);
  assert.match(path.basename(exported), /^agentics-evals-ref-/);
  assert.equal(exportAtFirstLaunch, false);
  assert.equal(lanes.requests[0]!.config.repoRoot, exported);
  assert.equal(cycle.repoRoot, sandbox.root);
  assert.deepEqual(recordAt(cycle.outputDir).source, {
    kind: "ref",
    ref: "HEAD",
    commit,
  });
  assert.notEqual(
    readFileSync(path.join(cycle.outputDir, "packets", "happy", asset), "utf8"),
    "uncommitted edit\n",
  );
});

test("a worktree source records the checkout's commit after verification", async () => {
  const sandbox = committed();
  const commit = git(sandbox.root, ["rev-parse", "HEAD"]);
  const cycle = config(sandbox);
  const outcome = await run(
    live(),
    cycle,
    {
      reader: unusedReader,
      preflight: async () => {},
      packetBuilder: legacyBuilder().packetBuilder,
      launch: recorder().launch,
      aggregateLoader: passingLoader,
    },
    noEnv,
  );

  assert.equal(outcome.err, null);
  assert.deepEqual(recordAt(cycle.outputDir).source, {
    kind: "worktree",
    commit,
    dirty: false,
  });
});

test("negative: an unknown ref is refused at preflight", async () => {
  const sandbox = committed();
  const cycle = config(sandbox, { ref: "nope" });
  const outcome = await run(
    live(),
    cycle,
    { reader: unusedReader, preflight: async () => {} },
    noEnv,
  );

  const err = assertRejected(outcome, Status.PreflightRejected);
  assert.equal(
    err.message,
    `unknown ref "nope": not a commit in ${sandbox.root}`,
  );
  assert.equal(existsSync(cycle.outputDir), false);
});

test("negative: a committed symlink the host cannot recreate is an argument error", async () => {
  const sandbox = committed();
  const blob = git(sandbox.root, ["hash-object", "-w", "--stdin"], "../a.md");
  git(sandbox.root, [
    "update-index",
    "--add",
    "--cacheinfo",
    `120000,${blob},docs/link.md`,
  ]);
  const commit = git(
    sandbox.root,
    ["commit-tree", git(sandbox.root, ["write-tree"])],
    "fixture\n",
  );
  const cycle = config(sandbox, { ref: commit });
  let preflights = 0;

  const outcome = await run(
    live(),
    cycle,
    {
      reader: unusedReader,
      exportSymlink: async () => {
        throw new Error("symlink refused");
      },
      preflight: async () => {
        preflights++;
      },
    },
    noEnv,
  );

  const err = assertRejected(outcome, Status.ArgumentRejected);
  assert.ok(err instanceof SymlinkError);
  assert.equal(
    err.message,
    "--ref cannot recreate symlink docs/link.md: symlink refused",
  );
  assert.equal(preflights, 0);
  assert.equal(existsSync(cycle.outputDir), false);
});

test("negative: a missing launch hook rejects the run and still removes the export", async () => {
  const sandbox = committed();
  const cycle = config(sandbox, { ref: "HEAD" });
  const builder = legacyBuilder();

  await assert.rejects(
    run(
      live(),
      cycle,
      {
        reader: unusedReader,
        preflight: async () => {},
        packetBuilder: builder.packetBuilder,
      },
      noEnv,
    ),
    { message: "cycle dependencies have no launch hook" },
  );

  assert.equal(builder.calls.length, 4);
  assert.equal(existsSync(builder.calls[0]!.repo), false);
  assert.ok(existsSync(path.join(cycle.outputDir, "cycle.json")));
});

test("the returned record equals the record cycle.json holds: ref source", async () => {
  const sandbox = committed();
  const cycle = config(sandbox, { ref: "HEAD" });
  const outcome = await run(
    live(),
    cycle,
    {
      reader: unusedReader,
      preflight: async () => {},
      packetBuilder: legacyBuilder().packetBuilder,
      launch: recorder().launch,
      aggregateLoader: passingLoader,
    },
    noEnv,
  );

  assert.equal(outcome.err, null);
  assert.equal(outcome.record?.source?.["kind"], "ref");
  assert.deepEqual(
    await readCycleRecord(retainedRunReader, cycle.outputDir),
    outcome.record,
  );
});

test("the returned record equals the record cycle.json holds: worktree source with a commit", async () => {
  const sandbox = committed();
  const cycle = config(sandbox);
  const outcome = await run(
    live(),
    cycle,
    {
      reader: unusedReader,
      preflight: async () => {},
      packetBuilder: legacyBuilder().packetBuilder,
      launch: recorder().launch,
      aggregateLoader: passingLoader,
    },
    noEnv,
  );

  assert.equal(outcome.err, null);
  assert.equal(outcome.record?.source?.["kind"], "worktree");
  assert.equal(typeof outcome.record?.source?.["commit"], "string");
  assert.deepEqual(
    await readCycleRecord(retainedRunReader, cycle.outputDir),
    outcome.record,
  );
});
