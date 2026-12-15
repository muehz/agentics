import { failureScenarios } from "../queue/failure-scenarios.ts";
import { queueScenario, sortedQueueLines } from "../queue/fixtures.ts";
import type { Scenario } from "../scenario.ts";

// A distinct model per lane, so that a swapped lane cannot compare equal.
const claude = "claude-model-a";
const codex = "codex-model-b";

const claudeLine = `--skill handoff --claude ${claude}`;
const codexLine = `--skill handoff --codex ${codex}`;

export function scenarios(options: { repoRoot: string }): Scenario[] {
  return [
    queueScenario({
      name: "queue:basic",
      lines: [claudeLine, codexLine],
      jobs: 1,
      cycles: 2,
    }),
    queueScenario({
      name: "queue:parallel",
      lines: [claudeLine, codexLine],
      jobs: 2,
      cycles: 2,
      normalize: sortedQueueLines,
    }),
    queueScenario({
      // The same line twice: the second entry gets the suffix -2.
      name: "queue:duplicate-line",
      lines: [claudeLine, claudeLine],
      jobs: 1,
      cycles: 2,
    }),
    queueScenario({
      // The comment and the blank line push the entry to physical line 3; an
      // unstripped BOM would make the comment a word, and an unstripped CR
      // would change the model and so the id.
      name: "queue:bom-crlf",
      lines: ["# queue file", "", claudeLine],
      jobs: 1,
      cycles: 1,
      bom: true,
      crlf: true,
    }),
    queueScenario({
      // The three spellings, and a different flag order, hash to one stem, so
      // the repeat counter gives -2 and -3 and three cycles run.
      name: "queue:flag-spellings",
      lines: [
        `--skill handoff --claude ${claude}`,
        `--skill=handoff --claude=${claude}`,
        `-claude ${claude} -skill handoff`,
      ],
      jobs: 1,
      cycles: 3,
    }),
    ...failureScenarios(options),
  ];
}
