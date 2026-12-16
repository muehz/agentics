import { calibrate } from "../../quality/calibration.ts";
import { bindCohort } from "../../quality/cohort.ts";
import { readQualityFile } from "../../quality/input.ts";
import {
  resolveJudgments,
  type ResolvedCohort,
} from "../../quality/judgments.ts";
import { bindLabels } from "../../quality/labels.ts";
import { publicView } from "../../quality/preview.ts";
import { identifier, QualityError, readSuite } from "../../quality/suite.ts";
import { summarize } from "../../quality/summary.ts";
import { compareOutcomes } from "../../quality/transitions.ts";
import type { Io } from "../io.ts";

const usage = `Usage of evals quality:
  evals quality check --suite DIR
  evals quality preview --suite DIR --case ID
  evals quality report --suite DIR --evidence FILE
  evals quality calibrate --suite DIR --evidence FILE --labels FILE
`;

function result(operation: string, suite_sha256: string, fields: object) {
  return (
    JSON.stringify({ version: 1, operation, suite_sha256, ...fields }) + "\n"
  );
}

function report(resolved: ResolvedCohort) {
  const { suite_sha256, evidence_sha256, groups, slots, ...cohort } = resolved;
  return result("report", suite_sha256, {
    evidence_sha256,
    cohort,
    groups,
    slots: slots.map((slot) => ({
      group: slot.group.group,
      case_id: slot.case_id,
      configuration: slot.configuration,
      attempt: slot.attempt,
      execution_id: slot.execution_id,
      disposition: slot.disposition,
      reading: slot.reading,
      judgments: slot.judgments,
    })),
    ...summarize(resolved),
    ...compareOutcomes(resolved),
  });
}

function parse([operation, ...args]: string[]) {
  if (!operation) return "operation: required";
  if (
    operation !== "check" &&
    operation !== "preview" &&
    operation !== "report" &&
    operation !== "calibrate"
  )
    return "operation: unknown";

  const values = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    if (
      flag !== "--suite" &&
      flag !== "--case" &&
      flag !== "--evidence" &&
      flag !== "--labels"
    )
      return `argument ${i + 2}: unexpected`;
    if (
      (flag === "--case" && operation !== "preview") ||
      (flag === "--evidence" &&
        operation !== "report" &&
        operation !== "calibrate") ||
      (flag === "--labels" && operation !== "calibrate")
    )
      return `${flag}: not allowed for ${operation}`;
    if (values.has(flag)) return `${flag}: repeated`;
    const value = args[i + 1];
    if (!value?.trim() || value.startsWith("-"))
      return `${flag}: missing value`;
    values.set(flag, value);
  }
  const directory = values.get("--suite");
  if (!directory) return "--suite: required";
  if (operation === "check") return { operation, directory } as const;
  if (operation === "preview") {
    const caseId = values.get("--case");
    if (!caseId) return "--case: required";
    return { operation, directory, caseId } as const;
  }
  const evidence = values.get("--evidence");
  if (!evidence) return "--evidence: required";
  if (operation === "report")
    return { operation, directory, evidence } as const;
  const labels = values.get("--labels");
  if (!labels) return "--labels: required";
  return { operation, directory, evidence, labels } as const;
}

export async function run(argv: string[], io: Io): Promise<number> {
  if (argv.length === 1 && argv[0] === "--help") {
    io.stdout.write(usage);
    return 0;
  }
  const options = parse(argv);
  if (typeof options === "string") {
    io.stderr.write(`evals quality: ${options}\n${usage}`);
    return 2;
  }
  const { operation, directory } = options;
  if (operation === "preview") {
    let id: string;
    try {
      id = identifier(options.caseId, "--case");
    } catch (error) {
      if (!(error instanceof QualityError)) throw error;
      io.stderr.write("evals quality: " + error.message + "\n");
      return 2;
    }
    const suite = await readSuite(io.cwd, directory);
    const task = suite.cases.get(id);
    if (!task) {
      io.stderr.write("evals quality: --case: unknown case " + id + "\n");
      return 2;
    }
    io.stdout.write(publicView(task));
  } else if (operation === "report" || operation === "calibrate") {
    const suite = await readSuite(io.cwd, directory);
    const evidence = await readQualityFile(
      io.cwd,
      options.evidence,
      "evidence",
    );
    const resolved = resolveJudgments(bindCohort(suite, evidence));
    if (operation === "report") {
      io.stdout.write(report(resolved));
    } else {
      const labels = await readQualityFile(io.cwd, options.labels, "labels");
      const join = bindLabels(resolved, labels);
      io.stdout.write(
        result(operation, resolved.suite_sha256, {
          evidence_sha256: resolved.evidence_sha256,
          labels_sha256: join.labels_sha256,
          calibration: calibrate(join),
        }),
      );
    }
  } else {
    const { sha256, counts, groups } = await readSuite(io.cwd, directory);
    io.stdout.write(result(operation, sha256, { counts, groups }));
  }
  return 0;
}
