import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

function digest(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

async function save(file: string, value: unknown) {
  const text = JSON.stringify(value) + "\n";
  await writeFile(file, text, { flag: "wx" });
  if ((await readFile(file, "utf8")) !== text)
    throw new Error("Synthetic calibration file differs on readback");
  return digest(text);
}

/** Write synthetic cohorts in a fresh directory owned by the calling test. */
export async function writeCalibrationFixture(cwd: string) {
  const suite = path.join(cwd, "suite");
  await mkdir(suite);
  const request = "Is the flight on time?";
  const inputs = [
    { id: "A", request, facts: "Arrival matches the schedule." },
    { id: "B", request, facts: "Arrival is ten minutes late." },
  ];
  const rubrics = [
    {
      group: "AB",
      skill: "travel",
      mode: "Timing",
      stage: "development",
      protocol: "text",
      expected: { A: "Confirm timely arrival.", B: "Report a delay." },
      check: "Compare the answer to the arrival time.",
    },
  ];
  const taxonomy = {
    version: 1,
    revision: "synthetic",
    modes: [
      {
        id: "Timing",
        name: "Arrival time",
        applies: "A schedule is provided.",
        pass: "Correct delay status.",
        fail: "Incorrect delay status.",
        exclude: "No arrival information.",
        evidence: "The stated status.",
        distinguish: "Ignore departure time.",
      },
    ],
  };
  const suite_sha256 = digest(
    [
      await save(path.join(suite, "inputs.json"), inputs),
      await save(path.join(suite, "rubrics.json"), rubrics),
      await save(path.join(suite, "taxonomy.json"), taxonomy),
    ].join("\n"),
  );

  const frozen = inputs.flatMap(({ id, request, facts }) =>
    Array.from({ length: 50 }, (_, i) => {
      const execution_id = id + (i + 1);
      const answer = id === "A" || i >= 45 ? "On time" : "Delayed";
      const response = execution_id + ": " + answer;
      return {
        case_id: id,
        configuration: "with_skill",
        attempt: i + 1,
        view_sha256: digest(JSON.stringify({ request, facts }) + "\n"),
        execution_id,
        status: "ok",
        response,
        response_sha256: digest(response),
      };
    }),
  );
  const reviews = frozen.map(({ execution_id, response_sha256 }, i) => ({
    execution_id,
    response_sha256,
    reviewer: "Synthetic",
    independent: true,
    verdict: i < 95 ? "pass" : "fail",
  }));

  async function judge(
    model: string,
    decide: (index: number) => "pass" | "fail" | "withhold",
  ) {
    const evidence = path.join(cwd, model + ".json");
    const labels = path.join(cwd, model + "-labels.json");
    const evidence_sha256 = await save(evidence, {
      version: 1,
      suite_sha256,
      skill: "travel",
      engine: "synthetic",
      environment: "offline",
      method: "synthetic",
      subject: { provider: "offline", model: "subject", effort: null },
      grader: { provider: "offline", model, effort: null },
      configurations: { with_skill: digest("travel") },
      attempts: 50,
      readings: 1,
      rows: frozen.map((row, i) => {
        const verdict = decide(i);
        const reading = { reading: 1, verdict, reason: "synthetic" };
        return {
          ...row,
          judgments: [
            verdict === "withhold"
              ? reading
              : { ...reading, quote: row.response },
          ],
        };
      }),
    });
    const labels_sha256 = await save(labels, {
      version: 1,
      suite_sha256,
      evidence_sha256,
      splits: { AB: "qualification" },
      rows: reviews,
    });
    const args = [
      "calibrate",
      "--suite",
      suite,
      "--evidence",
      evidence,
      "--labels",
      labels,
    ];
    return { args, evidence, labels, evidence_sha256, labels_sha256 };
  }
  return {
    suite,
    suite_sha256,
    always: await judge("always", () => "pass"),
    strict: await judge("strict", (i) => (i < 90 ? "pass" : "fail")),
    abstain: await judge("abstain", (i) => (i < 95 ? "pass" : "withhold")),
  };
}
