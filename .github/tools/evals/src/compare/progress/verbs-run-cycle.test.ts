import { registerVerbSuites } from "./verbs-harness.ts";

registerVerbSuites(
  ["run", "cycle"],
  ["lane.end", "lane.start", "run.end", "run.start"],
);
