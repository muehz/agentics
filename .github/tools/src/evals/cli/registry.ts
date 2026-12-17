import type { Verb } from "./io.ts";

export type Registry = Readonly<Record<string, () => Promise<{ run: Verb }>>>;

export const registry: Registry = {
  observe: () => import("./verbs/observe.ts"),
  trigger: () => import("./verbs/trigger.ts"),
  dispatch: () => import("./verbs/dispatch.ts"),
  digest: () => import("./verbs/digest.ts"),
  check: () => import("./verbs/check.ts"),
  quality: () => import("./verbs/quality.ts"),
  settings: () => import("./verbs/settings.ts"),
  stamps: () => import("./verbs/stamps.ts"),
  stamp: () => import("./verbs/stamp.ts"),
  proof: () => import("./verbs/proof.ts"),
  cycle: () => import("./verbs/cycle.ts"),
  queue: () => import("./verbs/queue.ts"),
  baseline: () => import("./verbs/baseline.ts"),
  run: () => import("./verbs/run.ts"),
  workspace: () => import("./verbs/workspace.ts"),
  packet: () => import("./verbs/packet.ts"),
  aggregate: () => import("./verbs/aggregate.ts"),
  report: () => import("./verbs/report.ts"),
  view: () => import("./verbs/view.ts"),
  decide: () => import("./verbs/decide.ts"),
  audit: () => import("./verbs/audit.ts"),
};
