import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  observationBudgetMs,
  type ShimServicesOptions,
} from "../provider/shim-services.ts";
import { scenarios } from "../scenarios/baseline.ts";
import type { ScenarioContext, ScenarioService } from "../scenario.ts";
import { ownerUnavailable } from "../testing/owner.ts";
import { leftInPrivateTmpdir } from "../testing/tmp.ts";
import { type Invocation } from "../provider/responders.ts";
import { writeStoredBaseline } from "./chain-fixture.ts";
import {
  baselineModel,
  baselineServices,
  chainCriterion,
  sideTmpPrefix,
} from "./fixtures.ts";
import respond from "./responder.ts";

/*
Mutation proof (each change made, the named test seen red, then restored):
file | mutation | test that fails | distinctive message
fixtures.ts | finish does not remove the side directory | it is the temporary directory of the engines and is removed with the side | side directory still exists
fixtures.ts | the TMPDIR overlay dropped | it is the temporary directory of the engines and is removed with the side | TMPDIR not redirected
fixtures.ts | a failed start leaves the directory | a failed start removes the side directory | side temporary directory left behind
fixtures.ts | the run-root mask dropped | the masks make two sides' run roots equal | run roots differ after masking
responder.ts | the criterion is not set | the lower mode sets only the named criterion | criterion not lowered
responder.ts | every identity is lowered | a card of another identity is the ok card | other identity lowered
responder.ts | an unknown mode answers ok | negative: an unknown mode is refused | Missing expected exception
baseline.ts | the compare-rebanked mode lowers intent | the scenarios name the modes of the comparison | baseline:compare-rebanked: mode
baseline.ts | scenarioTimeoutMs dropped | the scenarios name the modes of the comparison | baseline:capture: observation deadline
chain-fixture.ts | the banks without criterion lines or tolerated file, so both engines refuse before launching | the unaltered comparison matches the launching scenarios, each run to its outcome | exit code go=1 ts=70
fixtures.test.ts | the same refusing banks, and the match test without outcomeWrapper | none: the test passes, which is the gap outcomeWrapper closes | (none)
*/

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const windows = process.platform === "win32";
const launching = [
  "baseline:capture",
  "baseline:compare-clean",
  "baseline:compare-regression",
  "baseline:compare-rebanked",
];
const nonLaunching = [
  "baseline:preflight-retired",
  "baseline:preflight-ineligible",
  "baseline:preflight-null-model",
  "baseline:no-arguments",
  "baseline:unknown-mode",
  "baseline:bad-model",
];

test("the baseline list holds the ten scenarios, each with services and masks", () => {
  const list = scenarios({ repoRoot: repo });
  assert.deepEqual(
    list.map(({ name }) => name),
    [...launching, ...nonLaunching],
  );
  for (const scenario of list) {
    assert.ok(scenario.name.startsWith("baseline:"), scenario.name);
    assert.equal(typeof scenario.services, "function", scenario.name);
    assert.equal(scenario.masks?.length, 3, `${scenario.name}: masks`);
    // A side runs 16 launches, which outlast the default limit, and the short
    // comparison must leave such a scenario out on every platform.
    const slow = launching.includes(scenario.name);
    assert.equal(scenario.slow ?? false, slow, `${scenario.name}: slow`);
    assert.equal(
      scenario.timeoutMs,
      slow ? (windows ? 7_200_000 : 900_000) : undefined,
      `${scenario.name}: timeout`,
    );
  }
});

test("the scenarios name the arguments of the comparison", async () => {
  const args = async (name: string) =>
    (await scenarios({ repoRoot: repo })
      .find((scenario) => scenario.name === name)!
      .args(undefined as never)) as string[];
  assert.deepEqual(await args("baseline:capture"), [
    "baseline",
    "--capture",
    "cap",
    "--model",
    baselineModel,
  ]);
  assert.deepEqual(await args("baseline:compare-clean"), [
    "baseline",
    "--compare",
    "base",
    "--model",
    baselineModel,
  ]);
  assert.deepEqual(await args("baseline:no-arguments"), ["baseline"]);
  assert.deepEqual(await args("baseline:unknown-mode"), [
    "baseline",
    "--bogus",
  ]);
  assert.deepEqual(await args("baseline:bad-model"), [
    "baseline",
    "--capture",
    "cap",
    "--model",
    "bad model",
  ]);
});

describe("the private temporary directory of a side", () => {
  const ctx = {} as ScenarioContext;
  const key = (env: NodeJS.ProcessEnv, name: string) =>
    env[Object.keys(env).find((k) => k.toUpperCase() === name) ?? name];

  test("it is the temporary directory of the engines and is removed with the side", async () => {
    let seen: ShimServicesOptions | undefined;
    let tmp = "";
    const left = await leftInPrivateTmpdir(sideTmpPrefix, async () => {
      const services = baselineServices({ lanes: ["copilot"] }, (options) => {
        seen = options;
        return async () => ({ finish: () => ({ records: {} }) });
      });
      const service = await services(ctx);
      assert.ok(seen, "make was not called");
      const env = seen.env ?? {};
      tmp = key(env, "TMPDIR") as string;
      assert.ok(
        tmp && key(env, "TEMP") === tmp && key(env, "TMP") === tmp,
        "TMPDIR not redirected",
      );
      assert.ok(
        path.basename(tmp).startsWith(sideTmpPrefix),
        `unexpected directory ${tmp}`,
      );
      assert.deepEqual(seen.lanes, ["copilot"]);
      mkdirSync(path.join(tmp, "agentics-eval-baseline-123"));
      writeFileSync(path.join(tmp, "agentics-eval-baseline-123", "x"), "x");
      await service.finish();
      assert.equal(existsSync(tmp), false, "side directory still exists");
    });
    assert.deepEqual(left, [], "side temporary directory left behind");
  });

  test("a failed start removes the side directory", async () => {
    const left = await leftInPrivateTmpdir(sideTmpPrefix, async () => {
      const services = baselineServices({}, () => async () => {
        throw new Error("start failed");
      });
      await assert.rejects(services(ctx), { message: "start failed" });
    });
    assert.deepEqual(left, [], "side temporary directory left behind");
  });

  test("the directory is removed when the inner finish fails", async () => {
    const left = await leftInPrivateTmpdir(sideTmpPrefix, async () => {
      const services = baselineServices(
        {},
        () => async () =>
          ({
            finish() {
              throw new Error("finish failed");
            },
          }) as ScenarioService,
      );
      const service = await services(ctx);
      await assert.rejects(
        Promise.resolve().then(() => service.finish()),
        {
          message: "finish failed",
        },
      );
    });
    assert.deepEqual(left, [], "side temporary directory left behind");
  });

  test("the services keep the options of the caller", async () => {
    await leftInPrivateTmpdir(sideTmpPrefix, async () => {
      let seen: ShimServicesOptions | undefined;
      const service = await baselineServices(
        { mode: "ok", env: { KEPT: "1" }, scenarioTimeoutMs: 5 },
        (options) => {
          seen = options;
          return async () => ({ finish: () => ({ records: {} }) });
        },
      )(ctx);
      assert.equal(seen?.mode, "ok");
      assert.equal(seen?.scenarioTimeoutMs, 5);
      assert.equal(seen?.env?.KEPT, "1");
      await service.finish();
    });
  });
});

test("the masks make two sides' run roots equal", () => {
  const scenario = scenarios({ repoRoot: repo })[0]!;
  const masked = (text: string) => {
    for (const mask of scenario.masks ?? [])
      text = text.replace(mask.pattern, mask.replacement);
    return text;
  };
  const side = (tmp: string, root: string) =>
    `current run: /t/agentics-baseline-tmp-${tmp}/agentics-eval-baseline-${root}/intent\n` +
    `{"cwd":"/t/agentics-baseline-tmp-${tmp}/agentics-evals-stage-${"A".repeat(26)}"}`;
  assert.equal(
    masked(side("Ab12Cd", "1234567890")),
    masked(side("Zy98Xw", "a1B2c3")),
    "run roots differ after masking",
  );
  assert.equal(
    masked(side("Ab12Cd", "1234567890")),
    `current run: /t/agentics-baseline-tmp-<TMP>/agentics-eval-baseline-<ID>/intent\n{"cwd":"/t/agentics-baseline-tmp-<TMP>/agentics-evals-stage-<ID>"}`,
  );
});

test("negative: verbatim score text survives the masks", () => {
  const scenario = scenarios({ repoRoot: repo })[2]!;
  const masked = (text: string) => {
    for (const mask of scenario.masks ?? [])
      text = text.replace(mask.pattern, mask.replacement);
    return text;
  };
  const line = (score: string) =>
    `regression: intent copilot happy ${chainCriterion} 4.0 -> ${score}`;
  assert.notEqual(
    masked(line("3")),
    masked(`regression: intent copilot happy ${chainCriterion} 4 -> 3`),
    "score text masked",
  );
  assert.equal(
    masked(line("3")),
    `regression: intent copilot happy ${chainCriterion} 4.0 -> 3`,
  );
});

test("the stored baseline holds 4.0 for the lowered card and an integer of 4 or more for spec", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "agentics-baseline-store-"));
  try {
    writeStoredBaseline(dir, { model: baselineModel });
    const card = (skill: string) =>
      readFileSync(
        path.join(dir, skill, "happy", "copilot.scorecard.json"),
        "utf8",
      );
    assert.ok(
      card("intent").includes(`"${chainCriterion}":4.0,`) ||
        card("intent").includes(`"${chainCriterion}":4.0}`),
      "intent/happy criterion is not the text 4.0",
    );
    const spec = JSON.parse(card("spec")).scores[chainCriterion];
    assert.ok(Number.isInteger(spec) && spec >= 4, `spec score ${spec}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  "the scenarios name the modes of the comparison",
  { skip: ownerUnavailable },
  async () => {
    const want: Record<string, string> = {
      "baseline:capture": "ok",
      "baseline:compare-clean": "ok",
      "baseline:compare-regression": `lower:intent/happy/${chainCriterion}`,
      "baseline:compare-rebanked": `lower:spec/happy/${chainCriterion}`,
    };
    await leftInPrivateTmpdir(sideTmpPrefix, async () => {
      for (const scenario of scenarios({ repoRoot: repo })) {
        const ctx = { sandbox: { root: "unused" } } as ScenarioContext;
        const before = performance.now();
        const service = await scenario.services!(ctx);
        const after = performance.now();
        try {
          // The observation deadline is the service's start plus its
          // scenario timeout (the default when unset) and the observation
          // budget, so a launching side that left the timeout out would be
          // reported inconclusive after the default limit.
          const wanted =
            (scenario.slow ? scenario.timeoutMs! : 120_000) +
            observationBudgetMs;
          const deadline = service.observationDeadlineMs!;
          assert.ok(
            deadline >= before + wanted && deadline <= after + wanted,
            `${scenario.name}: observation deadline ${deadline - before} is not ${wanted}`,
          );
          const env = service.env ?? {};
          assert.equal(
            env.AGENTICS_EVAL_SHIM_MODE,
            want[scenario.name] ?? "ok",
            `${scenario.name}: mode`,
          );
          const tmp = env.TMPDIR ?? env.TEMP ?? env.TMP ?? "";
          assert.ok(
            path.basename(tmp).startsWith(sideTmpPrefix),
            `${scenario.name}: private temporary directory`,
          );
        } finally {
          // No shim ran, so its record document is empty and unreadable; the
          // finish still removes both directories.
          await Promise.resolve(service.finish()).catch(() => {});
        }
      }
    });
  },
);

// The bank `ok` reads from the working directory, and the prompt lines that
// pin a card's identity.
function invocation(
  cwd: string,
  mode: string | undefined,
  skill: string,
  scenario: string,
  lane = "copilot",
): Invocation {
  return {
    lane,
    argv: [],
    cwd,
    cwdFiles: [".github/evals/skills/intent.md"],
    stdin: `The asset must be exactly "skills/${skill}/SKILL.md".\nScenario heading: ${scenario}\n`,
    env: mode === undefined ? {} : { AGENTICS_EVAL_SHIM_MODE: mode },
    pid: 1,
    callIndex: 0,
  };
}

describe("the baseline responder", () => {
  let cwd: string;
  before(() => {
    cwd = mkdtempSync(path.join(tmpdir(), "agentics-baseline-responder-"));
    mkdirSync(path.join(cwd, ".github", "evals", "skills"), {
      recursive: true,
    });
    writeFileSync(
      path.join(cwd, ".github", "evals", "skills", "intent.md"),
      "# intent scenario bank\n\n## happy\n\n```text\nHappy.\n```\n\nAssertions:\n\n- **I-H01:** Does it.\n\n## edge\n\n```text\nEdge.\n```\n",
    );
  });
  after(() => rmSync(cwd, { recursive: true, force: true }));

  const card = (text: string | undefined) =>
    JSON.parse(text!) as { scores: Record<string, number> };

  test("ok mode answers the ok card", () => {
    const answer = respond(invocation(cwd, "ok", "intent", "happy"));
    assert.equal(card(answer.text).scores[chainCriterion], 5);
    assert.deepEqual(
      respond(invocation(cwd, undefined, "intent", "happy")),
      answer,
    );
  });

  test("the lower mode sets only the named criterion", () => {
    const base = card(respond(invocation(cwd, "ok", "intent", "happy")).text);
    const lowered = respond(
      invocation(
        cwd,
        `lower:intent/happy/${chainCriterion}`,
        "intent",
        "happy",
      ),
    );
    const got = card(lowered.text);
    assert.equal(got.scores[chainCriterion], 3, "criterion not lowered");
    assert.deepEqual(got, {
      ...base,
      scores: { ...base.scores, [chainCriterion]: 3 },
    });
    // Key order is kept.
    assert.deepEqual(Object.keys(got), Object.keys(base));
    assert.deepEqual(Object.keys(got.scores), Object.keys(base.scores));
  });

  test("a card of another identity is the ok card", () => {
    const mode = `lower:intent/happy/${chainCriterion}`;
    for (const [skill, scenario] of [
      ["intent", "edge"],
      ["spec", "happy"],
    ] as const) {
      const lane = invocation(cwd, mode, skill, scenario);
      // The bank of `spec` is not present; the intent bank stands in for it.
      lane.cwdFiles = ["_eval/bank.md"];
      mkdirSync(path.join(cwd, "_eval"), { recursive: true });
      writeFileSync(
        path.join(cwd, "_eval", "bank.md"),
        readFileSync(path.join(cwd, ".github", "evals", "skills", "intent.md")),
      );
      assert.equal(
        respond(lane).text,
        respond({ ...lane, env: {} }).text,
        `other identity lowered: ${skill}/${scenario}`,
      );
    }
  });

  test("a lane entry wins over the default", () => {
    const mode = `ok,copilot=lower:intent/happy/${chainCriterion}`;
    assert.equal(
      card(respond(invocation(cwd, mode, "intent", "happy")).text).scores[
        chainCriterion
      ],
      3,
    );
    assert.equal(
      card(respond(invocation(cwd, mode, "intent", "happy", "claude")).text)
        .scores[chainCriterion],
      5,
    );
  });

  test("negative: an unknown mode is refused", () => {
    assert.throws(
      () => respond(invocation(cwd, "fail-all", "intent", "happy")),
      {
        message: 'responder: AGENTICS_EVAL_SHIM_MODE: unknown mode "fail-all"',
      },
    );
    assert.throws(
      () => respond(invocation(cwd, "lower:intent/happy", "intent", "happy")),
      {
        message:
          'responder: AGENTICS_EVAL_SHIM_MODE: unknown mode "lower:intent/happy"',
      },
    );
  });

  test("a criterion the card does not score is refused", () => {
    assert.throws(
      () =>
        respond(invocation(cwd, "lower:intent/happy/nope", "intent", "happy")),
      { message: "responder: criterion nope is not scored" },
    );
  });
});
