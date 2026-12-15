/**
 * The repository the trigger comparisons run on.
 *
 * Every byte is fixed text written with plain file calls: nothing here uses
 * the engine's parsers or writers, so an engine defect cannot shape the
 * inputs both engines are compared on. Each query carries a `ROUTE:<answer>`
 * marker that the responder reads, so the comparison needs no real provider.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** The variants the scenarios need; each defaults to the plain fixture. */
export interface RoutingFixtureOptions {
  /** `d01` hangs, or `d07` leaves a descendant, or `d01`/`d02` return a bad answer and a failure. */
  marker?: "hang" | "descendant" | "failures";
  /** `mixed` relabels classes and markers; `none` writes no trigger bank. */
  bank?: "default" | "mixed" | "none";
  /** Add a valid bank for a skill that has no directory. */
  ghostBank?: boolean;
}

/** The absolute paths and names `writeRoutingFixture` set up. */
export interface RoutingFixture {
  /** The repository root, for `--repo`. */
  repo: string;
  /** The trigger target. */
  skill: "gate";
  /** The skill that has a trigger bank and no directory under `ghostBank`. */
  ghost: "ghost";
}

/** The default bank's query ids: twelve development, then eight holdout. */
export const routingQueryIds: readonly string[] = [
  ...Array.from({ length: 12 }, (_, i) => `d${String(i + 1).padStart(2, "0")}`),
  ...Array.from({ length: 8 }, (_, i) => `h${String(i + 1).padStart(2, "0")}`),
];

const skillFiles: Record<string, string> = {
  gate: "---\nname: gate\ndescription: Checks whether work is ready to ship.\n---\n\n# gate\n",
  ops: "---\nname: ops\ndescription: Runs incident response and operational runbooks.\n---\n\n# ops\n",
  // A plain scalar that holds `<` and `&`, and still reads as a string.
  review:
    "---\nname: review\ndescription: Reviews <diff> & notes.\n---\n\n# review\n",
  // Excluded from the invocable roster, yet still a skill directory.
  quiet:
    "---\nname: quiet\ndescription: Stays out of model routing.\ndisable-model-invocation: true\n---\n\n# quiet\n",
};

type Queries = Record<string, { positive: boolean; answer: string }>;

// Positives route to the target. A negative that selects another skill is
// still a correct negative, so `d12` and `h08` answer `ops`.
function defaultQueries(): Queries {
  const queries: Queries = {};
  for (const id of routingQueryIds) {
    const number = Number(id.slice(1));
    const positive = id.startsWith("d") ? number <= 6 : number <= 4;
    queries[id] = {
      positive,
      answer: positive ? "gate" : id === "d12" || id === "h08" ? "ops" : "NONE",
    };
  }
  return queries;
}

// Eight development positives of which one is answered, one development
// negative answered with the target, and two holdout positives: the
// development line reads 3 hits in 24 attempts and 3 false positives in 12.
function mixedQueries(): Queries {
  const queries: Queries = {};
  for (const id of routingQueryIds) {
    const number = Number(id.slice(1));
    const positive = id.startsWith("d") ? number <= 8 : number <= 2;
    const answered = ["d01", "d09", "h01", "h02"].includes(id);
    queries[id] = { positive, answer: answered ? "gate" : "NONE" };
  }
  return queries;
}

const queryTexts: Record<string, string> = {
  d01: "Is this change ready to ship?",
  d02: "Can you confirm the release is safe to cut?",
  d03: "Before I merge, does this pass the readiness check?",
  d04: "Gate this branch for me.",
  d05: "Tell me whether this work is complete.",
  d06: "Is the pull request good to go?",
  d07: "Please summarize the meeting notes.",
  d08: "Rename these variables for clarity.",
  d09: "Draft a short welcome message.",
  d10: "Translate this paragraph into French.",
  d11: "Suggest a name for the new tool.",
  d12: "The service is down and the pager is firing.",
  h01: "Can this ship today?",
  h02: "Check that the work is done.",
  h03: "Is the branch ready for release?",
  h04: "Run the readiness check on this change.",
  h05: "Write a limerick about databases.",
  h06: "Convert this table to a list.",
  h07: "What is a good book about gardening?",
  h08: "Walk me through the incident runbook.",
};

function bankText(queries: Queries, overrides: Record<string, string>): string {
  const entries = routingQueryIds.map((id) => {
    const { positive, answer } = queries[id]!;
    return {
      id,
      query: `${queryTexts[id]} ROUTE:${overrides[id] ?? answer}`,
      should_trigger: positive,
      split: id.startsWith("d") ? "development" : "holdout",
    };
  });
  return JSON.stringify({ version: 1, queries: entries }, null, 2) + "\n";
}

function put(root: string, path: string, text: string): void {
  const file = join(root, ...path.split("/"));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** Write the repository and the variants `options` name under `root` (created when absent). */
export function writeRoutingFixture(
  root: string,
  options: RoutingFixtureOptions = {},
): RoutingFixture {
  const repo = resolve(root);
  const overrides: Record<string, string> = {};
  if (options.marker === "hang") {
    overrides.d01 = "HANG";
  } else if (options.marker === "descendant") {
    overrides.d07 = "DESCENDANT";
  } else if (options.marker === "failures") {
    overrides.d01 = "BAD";
    overrides.d02 = "FAIL";
  }
  for (const [name, text] of Object.entries(skillFiles))
    put(repo, `skills/${name}/SKILL.md`, text);
  const bank = options.bank ?? "default";
  if (bank !== "none")
    put(
      repo,
      ".github/evals/skills/gate.trigger.json",
      bankText(bank === "mixed" ? mixedQueries() : defaultQueries(), overrides),
    );
  if (options.ghostBank)
    put(
      repo,
      ".github/evals/skills/ghost.trigger.json",
      bankText(defaultQueries(), overrides),
    );
  return { repo, skill: "gate", ghost: "ghost" };
}
