import assert from "node:assert/strict";
import test from "node:test";
import { AREAS as repositoryAreas, AREA_ROOTS } from "../repository-areas.ts";
import {
  AREAS,
  SHARDS,
  SHARD_INPUTS,
  TS_SHARDS,
  TS_SHARD_INPUTS,
  RACE_INPUTS,
  areaOf,
  assessJobs,
  expectedJobResult,
  fullSelection,
  JOB_ORDER,
  planFor,
  selectPaths,
  SUMMARY_JOBS,
  type DispatchContext,
  type Job,
  type JobId,
} from "./ci-areas.ts";

test("analysis follows each selected suite and requires both on uncertainty", () => {
  const identity = {
    base: "a".repeat(40),
    head: "b".repeat(40),
    merge: "c".repeat(40),
  };
  for (const id of ["go-analysis", "tools-analysis"] as const) {
    assert.ok(Object.hasOwn(SUMMARY_JOBS, id), id);
    for (const [file, go, tools] of [
      ["skills/diagnose/references/find-polluter.sh", "success", "skipped"],
      [".github/tools/src/plugin/args.ts", "skipped", "success"],
      [".github/tools/src/scripts/ci-areas.ts", "success", "success"],
      ["docs/README.md", "skipped", "skipped"],
    ] as const) {
      const selection = selectPaths(identity, [file]);
      assert.equal(
        expectedJobResult(id, "pull_request", selection),
        id === "go-analysis" ? go : tools,
        file,
      );
    }
    assert.equal(expectedJobResult(id, "pull_request", null), "success");
  }
});

test("the reusable platform job is required on schedule and dispatch, even if scope fails", () => {
  for (const [event, expected] of [
    ["pull_request", "skipped"],
    ["push", "skipped"],
    ["schedule", "success"],
    ["workflow_dispatch", "success"],
  ] as const) {
    for (const selection of [fullSelection("event-full"), null]) {
      assert.equal(
        expectedJobResult("manual", event, selection),
        expected,
        event,
      );
    }
  }
});

test("the four areas and hook shard are fixed and ordered", () => {
  assert.equal(AREAS, repositoryAreas);
  assert.deepEqual(AREAS, ["hooks", "evals", "tools", "skills"]);
  assert.deepEqual(AREA_ROOTS, {
    hooks: "hooks",
    evals: ".github/evals",
    tools: ".github/tools",
    skills: "skills",
  });
  assert.deepEqual(SHARDS, ["hooks"]);
});

test("TypeScript shard names and inputs are fixed and ordered", () => {
  assert.deepEqual(TS_SHARDS, ["ts-tools"]);
  assert.deepEqual(TS_SHARD_INPUTS, {
    "ts-tools": ["tools", "hooks", "evals"],
  });
});

test("a skills-only change runs the hooks shard but no TypeScript suite and no race job", () => {
  // The tools tests that read the real skills tree repeat the conformance job, which always runs. Only the hook guard sweep over the skill commands depends on skills.
  assert.deepEqual(planFor(["skills"]), {
    shards: ["hooks"],
    tsShards: [],
    race: false,
  });
  assert.ok(!RACE_INPUTS.includes("skills"));
});

test("canonical directory paths map to their area and unmapped root paths return null", () => {
  assert.equal(areaOf("hooks/go/cmd/hook/main.go"), "hooks");
  assert.equal(areaOf(".github/evals/skills/example.md"), "evals");
  assert.equal(areaOf("evals/references/example.md"), null);
  assert.equal(areaOf(".github/evals"), null);
  assert.equal(areaOf(".github/evals-extra/skills/example.md"), null);
  assert.equal(areaOf("skills/diagnose/references/find-polluter.sh"), "skills");
  assert.equal(areaOf(".github/tools/src/file.ts"), "tools");
  assert.equal(areaOf("tools/src/file.ts"), null);
  assert.equal(areaOf(".github/tools"), null);
  assert.equal(areaOf(".github/tools-extra/src/file.ts"), null);
  assert.equal(areaOf("lib/src/index.ts"), null);
  assert.equal(areaOf("hooks"), null);
  assert.equal(areaOf("docs/x.md"), null);
  assert.equal(areaOf(".github/workflows/validate.yml"), null);
  assert.equal(areaOf("package.json"), null);
});

test("unmapped root tools and evals paths fall back to full selection", () => {
  const identity = {
    base: "a".repeat(40),
    head: "b".repeat(40),
    merge: "c".repeat(40),
  };
  for (const unmapped of ["tools/src/file.ts", "evals/references/example.md"]) {
    const selection = selectPaths(identity, [unmapped]);
    assert.equal(selection.mode, "full", unmapped);
    assert.equal(selection.reason, "other-path", unmapped);
  }
  assert.equal(
    selectPaths(identity, [".github/tools/src/file.ts"]).areas,
    "tools",
  );
  assert.equal(
    selectPaths(identity, [".github/evals/skills/example.md"]).areas,
    "evals",
  );
});

test("scripts and the two exact inventory paths retain CI infrastructure scope", () => {
  assert.equal(areaOf(".github/tools/src/scripts/check.ts"), null);
  assert.equal(areaOf(".github/tools/src/plugin-manifests.ts"), null);
  assert.equal(areaOf(".github/tools/src/repository-areas.ts"), null);
  assert.equal(areaOf(".github/tools/src/plugin-manifests.test.ts"), "tools");
  assert.equal(areaOf(".github/tools/src/repository-areas.test.ts"), "tools");
});

test("the plan matches the spec table for single-area changes", () => {
  const rows = [
    [["hooks"], ["hooks"], true],
    [["evals"], [], false],
    [["tools"], [], false],
    [["skills"], [...SHARDS], false],
  ] as const;
  const tsByArea: Record<string, readonly string[]> = {
    hooks: ["ts-tools"],
    evals: ["ts-tools"],
    tools: ["ts-tools"],
    skills: [],
  };
  for (const [areas, shards, race] of rows) {
    assert.deepEqual(
      planFor(areas),
      { shards, tsShards: tsByArea[areas[0]!], race },
      areas.join(),
    );
  }
});

test("every subset of areas runs exactly the shards whose inputs changed", () => {
  for (let mask = 0; mask < 1 << AREAS.length; mask += 1) {
    const subset: readonly string[] = AREAS.filter((_, i) => mask & (1 << i));
    const plan = planFor(subset);
    for (const shard of SHARDS) {
      const needed = SHARD_INPUTS[shard].some((a) => subset.includes(a));
      assert.equal(
        plan.shards.includes(shard),
        needed,
        `${shard} for ${subset.join()}`,
      );
    }
    for (const shard of TS_SHARDS) {
      assert.equal(
        plan.tsShards.includes(shard),
        TS_SHARD_INPUTS[shard].some((area) => subset.includes(area)),
        `${shard} for ${subset.join()}`,
      );
    }
    assert.equal(
      plan.race,
      RACE_INPUTS.some((a) => subset.includes(a)),
      `race for ${subset.join()}`,
    );
  }
});

test("no area is left out of every shard, so a change always runs something", () => {
  for (const area of AREAS)
    assert.ok(
      planFor([area]).shards.length + planFor([area]).tsShards.length > 0,
      area,
    );
});

test("published hook compatibility jobs are required on PRs, pushes and tagged dispatches independent of area selection", () => {
  const hookJobs: readonly JobId[] = [
    "published-hooks-select",
    "published-hooks-linux",
    "published-hooks-windows",
  ];
  for (const id of hookJobs) {
    assert.ok(Object.hasOwn(SUMMARY_JOBS, id), id);
    assert.ok(JOB_ORDER.includes(id), id);
  }
  const identity = {
    base: "a".repeat(40),
    head: "b".repeat(40),
    merge: "c".repeat(40),
  };
  const selections = [
    selectPaths(identity, ["docs/README.md"]),
    selectPaths(identity, [".github/tools/src/plugin/args.ts"]),
    selectPaths(identity, ["skills/diagnose/references/find-polluter.sh"]),
    fullSelection("event-full"),
    null,
  ];
  const hosts: readonly JobId[] = [
    "published-hooks-linux",
    "published-hooks-windows",
  ];
  const taggedContext: DispatchContext = {
    ref: "refs/heads/main",
    expectedTag: "v1.2.3",
  };
  const untaggedContext: DispatchContext = {
    ref: "refs/heads/main",
    expectedTag: "",
  };
  for (const selection of selections) {
    for (const host of hosts) {
      assert.equal(
        expectedJobResult(host, "pull_request", selection),
        "success",
        `${host} pull_request ${selection?.mode ?? "null"}`,
      );
      assert.equal(
        expectedJobResult(host, "push", selection),
        "success",
        `${host} push ${selection?.mode ?? "null"}`,
      );
      assert.equal(
        expectedJobResult(host, "workflow_dispatch", selection, taggedContext),
        "success",
        `${host} tagged dispatch ${selection?.mode ?? "null"}`,
      );
      assert.equal(
        expectedJobResult(
          host,
          "workflow_dispatch",
          selection,
          untaggedContext,
        ),
        "skipped",
        `${host} untagged dispatch`,
      );
      assert.equal(
        expectedJobResult(host, "schedule", selection),
        "skipped",
        `${host} schedule`,
      );
    }
    assert.equal(
      expectedJobResult("published-hooks-select", "pull_request", selection),
      "success",
    );
    for (const event of ["push", "schedule", "workflow_dispatch"]) {
      assert.equal(
        expectedJobResult(
          "published-hooks-select",
          event,
          selection,
          event === "workflow_dispatch" ? taggedContext : untaggedContext,
        ),
        "skipped",
        `select ${event}`,
      );
    }
  }
});

test("assessJobs rejects skipped or failed published-hooks hosts on PR, push and tagged dispatch", () => {
  const fullOutputs = {
    mode: "full",
    complete: "false",
    base: "",
    head: "",
    merge: "",
    reason: "event-full",
    areas: "",
    shards: '["hooks"]',
    ts_shards: '["ts-tools"]',
    race: "true",
    effective_selection:
      'full|false||||event-full||["hooks"]|["ts-tools"]|true',
  };
  const makeNeeds = (event: string, expectedTag = ""): Record<JobId, Job> => {
    const needs = {} as Record<JobId, Job>;
    for (const id of JOB_ORDER) {
      needs[id] = {
        result: expectedJobResult(id, event, fullSelection("event-full"), {
          expectedTag,
        }),
        ...(id === "scope" ? { outputs: fullOutputs } : {}),
      };
    }
    return needs;
  };
  const hosts: readonly JobId[] = [
    "published-hooks-linux",
    "published-hooks-windows",
  ];
  for (const host of hosts) {
    const tagged = makeNeeds("workflow_dispatch", "v1.2.3");
    tagged[host] = { result: "skipped" };
    const assessed = assessJobs(tagged, "workflow_dispatch", {
      ref: "refs/heads/main",
      expectedTag: "v1.2.3",
    });
    assert.ok(
      assessed.errors.includes(`published-hooks-job:${host}`),
      assessed.errors.join(","),
    );
    const untagged = makeNeeds("workflow_dispatch", "");
    untagged[host] = { result: "success" };
    const untaggedAssessed = assessJobs(untagged, "workflow_dispatch", {
      ref: "refs/heads/main",
      expectedTag: "",
    });
    assert.ok(
      untaggedAssessed.errors.includes(`published-hooks-job:${host}`),
      untaggedAssessed.errors.join(","),
    );
  }
});
