import { registerVerbSuites } from "./verbs-harness.ts";

registerVerbSuites(
  ["observe", "trigger", "baseline"],
  ["lane.end", "lane.start", "run.end", "run.start"],
);
