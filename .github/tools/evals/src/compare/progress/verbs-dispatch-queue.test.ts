import { registerVerbSuites } from "./verbs-harness.ts";

registerVerbSuites(
  ["dispatch", "queue"],
  [
    "lane.end",
    "lane.start",
    "queue.entry.end",
    "queue.entry.start",
    "retry",
    "run.end",
    "run.start",
  ],
);
