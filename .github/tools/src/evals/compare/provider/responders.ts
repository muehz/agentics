/**
 * Scripted provider answers for the provider-verb comparisons.
 *
 * The shim loads this module in its own process and calls the default export
 * once per provider call. Nothing here imports the engine under comparison:
 * the card's identity and assertions come from the provider inputs, so an
 * engine defect cannot leak into the answer that both sides are compared on.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { encodeVendorOutput } from "../shims/vendor-output.ts";

/** What the shim hands a responder for one provider call. */
export interface Invocation {
  lane: string;
  argv: string[];
  cwd: string;
  /** `/`-separated paths of every file under `cwd`. */
  cwdFiles: string[];
  stdin: string;
  env: Record<string, string>;
  pid: number;
  /** The lane's call counter, starting at 0. */
  callIndex: number;
}

/** What the shim accepts back; any other key makes it exit 70. */
export interface ResponderResult {
  text?: string;
  stdout?: string;
  stderr?: string;
  exit?: number;
  delayMs?: number;
  descendant?: boolean;
  files?: Record<string, string>;
  /**
   * On a lane whose argv wires the packet reader, the one page the shim does
   * not read; `page` is 1-based.
   */
  skipPage?: { path: string; page: number };
  /** On the Copilot reader lane, the one read page the shim does not report. */
  suppressDelivery?: { path: string; page: number };
}

type Assertion = {
  id: string;
  text: string;
  passed: boolean;
  evidence: string;
};
type Card = {
  provider: string;
  model: string;
  asset: string;
  scenario: string;
  configuration: string;
  scores: Record<string, number>;
  assertions?: Assertion[];
  evidence: string;
  highest_risk: string;
  top_fix: string;
  recommendation: string;
};

const criteria = [
  "routing_accuracy",
  "workflow_completeness",
  "reference_utilization",
  "output_quality",
  "boundary_discipline",
  "pressure_resilience",
];
// Long enough to outlast any provider timeout; the shim itself ends on its
// release leaf, so the wait is also its lifetime cap.
const hangMs = 600000;
// The credential names each lane's provider environment may carry.
const tokenNames: Record<string, readonly string[]> = {
  claude: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"],
  codex: ["OPENAI_API_KEY"],
  copilot: ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"],
};

function fail(message: string): never {
  throw new Error(`responder: ${message}`);
}

// The evaluator's Unicode whitespace set.
const space =
  "[\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]";
const edges = new RegExp(`^${space}+|${space}+$`, "g");
const trimSpace = (value: string) => value.replace(edges, "");

/** The prompt lines that pin a card's asset, scenario and configuration. */
export function promptIdentity(prompt: string): {
  asset: string;
  scenario: string;
  configuration: string;
} {
  let asset = "",
    scenario = "",
    configuration = "with_skill";
  const marker = 'asset must be exactly "',
    targetPrefix = "Target: ",
    heading = "Scenario heading: ",
    suffix = " Report this exact configuration.";
  for (const raw of prompt.split("\n")) {
    const line = raw.replace(/\r+$/, "");
    const at = line.indexOf(marker);
    if (at >= 0 && asset === "") {
      const rest = line.slice(at + marker.length),
        quote = rest.indexOf('"');
      asset = quote < 0 ? rest : rest.slice(0, quote);
    } else if (line.startsWith(targetPrefix) && asset === "") {
      const sep = line.indexOf(" - ", targetPrefix.length);
      if (sep > targetPrefix.length)
        asset = line.slice(targetPrefix.length, sep);
    } else if (line.startsWith(heading) && scenario === "")
      scenario = trimSpace(line.slice(heading.length));
    else if (line.endsWith(suffix)) {
      const rest = line.slice(0, -suffix.length);
      if (rest.startsWith("Configuration: ")) {
        const name = rest.slice("Configuration: ".length).replace(/\.$/, "");
        if (["with_skill", "without_skill", "old_skill"].includes(name))
          configuration = name;
      }
    }
  }
  if (!asset || !scenario) fail("the prompt names no asset or no scenario");
  return { asset, scenario, configuration };
}

export const separateGradingEnv = { AGENTICS_EVAL_SHIM_SEPARATE_GRADING: "1" };

/** The opted-in stages use their respective prompt role and evidence layout. */
export function fixtureStage({
  env,
  stdin,
  cwdFiles,
}: Pick<Invocation, "env" | "stdin" | "cwdFiles">):
  "subject" | "grader" | undefined {
  if (env.AGENTICS_EVAL_SHIM_SEPARATE_GRADING !== "1") return undefined;
  if (
    cwdFiles.includes("_eval/identity.json") &&
    cwdFiles.includes("_eval/subject-response.txt")
  )
    return "grader";
  // A subject is sent an ordinary request with nothing that marks it, so
  // every other graded-lane call is one.
  if (!stdin.startsWith("You are an independent read-only grader. "))
    return "subject";
}

export function graderIdentity(cwd: string): ReturnType<typeof promptIdentity> {
  const value = JSON.parse(
    readFileSync(join(cwd, "_eval", "identity.json"), "utf8"),
  ) as Partial<ReturnType<typeof promptIdentity>> | null;
  if (
    !value ||
    typeof value.asset !== "string" ||
    !value.asset ||
    typeof value.scenario !== "string" ||
    !value.scenario ||
    !["with_skill", "without_skill", "old_skill"].includes(
      value.configuration ?? "",
    )
  )
    fail("invalid frozen grader identity");
  return {
    asset: value.asset,
    scenario: value.scenario,
    configuration: value.configuration!,
  };
}

/** Fence tracking of the bank reader: a fence line and fenced lines are skipped. */
function fenceTracker(): (line: string) => boolean {
  let char = "",
    length = 0;
  return (line) => {
    let indent = 0;
    while (line[indent] === " ") indent++;
    const trimmed = trimSpace(line);
    if (
      indent <= 3 &&
      trimmed.length >= 3 &&
      (trimmed[0] === "`" || trimmed[0] === "~")
    ) {
      const mark = trimmed[0];
      let run = 0;
      while (trimmed[run] === mark) run++;
      if (run >= 3) {
        const info = trimSpace(trimmed.slice(run));
        if (length === 0 && !(mark === "`" && info.includes("`"))) {
          char = mark;
          length = run;
          return true;
        }
        if (length > 0 && mark === char && run >= length && info === "") {
          length = 0;
          return true;
        }
      }
    }
    return length > 0;
  };
}
function bankLines(bank: string): string[] {
  return bank.replaceAll("\r\n", "\n").split("\n");
}

/**
 * The scenario's assertion inventory, in bank order: `- **<id>:** <text>`
 * lines under an unfenced `Assertions:` line of the `## <scenario>` section,
 * with indented continuation lines joined by one space.
 */
function bankAssertions(bank: string, scenario: string): [string, string][] {
  const result = new Map<string, string>();
  const sections = new Set<string>();
  const fenced = fenceTracker();
  let selected = false,
    collecting = false,
    found = false,
    last = "";
  for (const line of bankLines(bank)) {
    const trimmed = trimSpace(line);
    if (fenced(line)) {
      last = "";
      continue;
    }
    if (line.startsWith("## ")) {
      const section = trimSpace(line.slice(3));
      if (sections.has(section)) fail(`duplicate bank section ${section}`);
      sections.add(section);
      selected = section === scenario;
      collecting = false;
      last = "";
      continue;
    }
    if (!selected) continue;
    if (line.startsWith("### ")) {
      found = false;
      collecting = false;
      last = "";
      continue;
    }
    if (trimmed === "Artifacts:") {
      collecting = false;
      last = "";
      continue;
    }
    if (trimmed === "Assertions:") {
      if (found) fail("duplicate Assertions section");
      found = true;
      collecting = true;
      last = "";
      continue;
    }
    if (!collecting) continue;
    if (trimmed.startsWith("- **")) {
      const tail = trimmed.slice(4),
        split = tail.indexOf(":**");
      const id = split < 0 ? "" : trimSpace(tail.slice(0, split)),
        text = split < 0 ? "" : trimSpace(tail.slice(split + 3));
      if (!id || !text) fail("malformed bank assertion");
      if (result.has(id)) fail(`duplicate bank assertion ${id}`);
      result.set(id, text);
      last = id;
      continue;
    }
    if (
      last &&
      trimmed &&
      (line.startsWith(" ") || line.startsWith("\t")) &&
      !trimmed.startsWith("- ")
    ) {
      result.set(last, result.get(last) + " " + trimmed);
      continue;
    }
    last = "";
  }
  return [...result];
}

const artifactEntry =
  /^- \*\*([^:]+):\*\* turn ([0-9]+), source `([^`]+)`, output `([^`]+)`$/;

/** The scenario's declared artifacts: each staged source and its output path. */
function bankArtifacts(
  bank: string,
  scenario: string,
): { assertionId: string; source: string; output: string }[] {
  const entries: string[] = [];
  const fenced = fenceTracker();
  let selected = false,
    collecting = false;
  for (const line of bankLines(bank)) {
    if (fenced(line)) {
      collecting = false;
      continue;
    }
    const trimmed = trimSpace(line);
    if (line.startsWith("## ")) {
      selected = trimSpace(line.slice(3)) === scenario;
      collecting = false;
      continue;
    }
    if (!selected) continue;
    if (trimmed === "Artifacts:") {
      collecting = true;
      continue;
    }
    if (!collecting || trimmed === "") continue;
    if (
      entries.length > 0 &&
      (line.startsWith(" ") || line.startsWith("\t")) &&
      !trimmed.startsWith("- ")
    ) {
      entries[entries.length - 1] += " " + trimmed;
      continue;
    }
    if (!trimmed.startsWith("- ")) {
      collecting = false;
      continue;
    }
    entries.push(trimmed);
  }
  return entries.map((entry) => {
    const match = artifactEntry.exec(entry);
    if (!match) fail(`malformed bank artifact entry: ${entry}`);
    return { assertionId: match[1]!, source: match[3]!, output: match[4]! };
  });
}

/** The bank of the packet in the working directory, in either packet layout. */
function readBank(invocation: Invocation, asset: string): string {
  const skill = /^skills\/([^/]+)\/SKILL\.md$/.exec(asset)?.[1];
  const candidates = [
    "_eval/bank.md",
    ...(skill === undefined ? [] : [`.github/evals/skills/${skill}.md`]),
  ];
  const found = candidates.find((path) => invocation.cwdFiles.includes(path));
  if (found === undefined)
    fail(`no bank for ${asset} in the working directory`);
  return readFileSync(join(invocation.cwd, ...found.split("/")), "utf8");
}

/** Cite the first reply and rubric from this live grader's staged packet. */
export function fixtureCriteria(cwd: string) {
  const read = (file: string) => readFileSync(join(cwd, "_eval", file), "utf8");
  const first = JSON.parse(read("subject-turns.json")).cases[0];
  // The fixture replies start on their own line. Quote just the opening,
  // so a short answer cannot include a following case or turn heading.
  const quote = read("subject-response.txt")
    .replace(/^=== CASE [^\n]+ ===\n/, "")
    .replace(/^=== TURN 1 ===\n/, "")
    .trimStart()
    .split(/\r?\n/, 1)[0]!
    .slice(0, 20);
  const rule = read("rubric.md").trimStart().slice(0, 60);
  return Object.fromEntries(
    criteria.map((name) => [
      name,
      {
        basis: "rubric",
        reason: `The fixture response meets the ${name} standard.`,
        observation: {
          case: first.case,
          turn: 1,
          source: "_eval/subject-response.txt",
          quote,
        },
        rules: [{ kind: "rubric", source: "_eval/rubric.md", quote: rule }],
      },
    ]),
  );
}

/** Packet paths read by the live grader double, including the target when present. */
export function fixtureGraderPaths(prompt: string) {
  const guidance =
    /^Read these guidance files in full before grading: (\[.*\])$/m.exec(
      prompt,
    );
  return [
    "_eval/subject-response.txt",
    "_eval/rubric.md",
    ...(guidance ? (JSON.parse(guidance[1]!) as string[]) : []),
  ];
}

function buildCard(invocation: Invocation): Card {
  const { asset, scenario, configuration } =
    fixtureStage(invocation) === "grader"
      ? graderIdentity(invocation.cwd)
      : promptIdentity(invocation.stdin);
  const assertions = bankAssertions(readBank(invocation, asset), scenario).map(
    ([id, text]) => ({ id, text, passed: true, evidence: "fixture" }),
  );
  return {
    provider: invocation.lane,
    model: `${invocation.lane}-reported`,
    asset,
    scenario,
    configuration,
    scores: Object.fromEntries(criteria.map((name) => [name, 5])),
    ...(fixtureStage(invocation) === "grader" &&
      invocation.stdin.includes("criterion_evidence") && {
        criterion_evidence: fixtureCriteria(invocation.cwd),
      }),
    ...(assertions.length ? { assertions } : {}),
    evidence: "fixture",
    highest_risk: "risk",
    top_fix: "fix",
    recommendation: "retest-as-is",
  };
}
const cardText = (card: Card) => JSON.stringify(card);

/** A task result for a subject or a valid card for the lane's grading inputs. */
export function ok(invocation: Invocation): ResponderResult {
  if (fixtureStage(invocation) === "subject")
    return { text: "Completed the fixture scenario." };
  return { text: cardText(buildCard(invocation)) };
}

/** The `ok` card with one criterion scored 9, outside the scale. */
export function badCard(invocation: Invocation): ResponderResult {
  if (fixtureStage(invocation) === "subject") return ok(invocation);
  const card = buildCard(invocation);
  card.scores[criteria[0]!] = 9;
  return { text: cardText(card) };
}

/**
 * The `ok` card, plus on stderr every credential the lane received in its
 * environment, so a comparison can see whether retained streams redact it.
 */
export function tokenEcho(invocation: Invocation): ResponderResult {
  const names = tokenNames[invocation.lane] ?? [];
  const lines = names.flatMap((name) => {
    const value =
      process.platform === "win32"
        ? Object.entries(invocation.env).find(
            ([key]) => key.toUpperCase() === name,
          )?.[1]
        : invocation.env[name];
    return value ? [`provider token ${name}: ${value}\n`] : [];
  });
  return {
    ...ok(invocation),
    stderr: lines.length ? lines.join("") : "provider token: none\n",
  };
}

function badAssertions(invocation: Invocation): ResponderResult {
  if (fixtureStage(invocation) === "subject") return ok(invocation);
  const card = buildCard(invocation);
  card.assertions = card.assertions?.map((assertion) => ({
    ...assertion,
    id: assertion.id + "-wrong",
  })) ?? [
    { id: "invented", text: "Invented.", passed: true, evidence: "fixture" },
  ];
  return { text: cardText(card) };
}

function codexWarning(invocation: Invocation): ResponderResult {
  if (invocation.lane !== "codex") fail("codex-warning is a codex mode");
  return {
    stdout:
      '{"type":"error","message":"stream reconnected"}\n' +
      encodeVendorOutput(
        "codex",
        ok(invocation).text!,
        invocation.argv,
      ).toString("utf8"),
  };
}

type CapturedArtifact = {
  file: string;
  source: string;
  path: string;
  assertion_id: string;
  present: boolean;
  matches: boolean;
  bytes: number;
  sha256: string;
};

/** Produces assertion judgments from the artifact evidence visible to the grader. */
function artifactGrade(invocation: Invocation): ResponderResult {
  const card = buildCard(invocation);
  const declarations = bankArtifacts(
    readBank(invocation, card.asset),
    card.scenario,
  );
  const manifest = JSON.parse(
    readFileSync(join(invocation.cwd, "_eval", "artifacts.json"), "utf8"),
  ) as CapturedArtifact[];
  if (!Array.isArray(manifest) || manifest.length !== declarations.length)
    fail("grader artifact manifest differs from the bank");
  const judgments = new Map<string, boolean>();
  for (const [index, declaration] of declarations.entries()) {
    const capture = manifest[index]!;
    const file = `${invocation.lane}.artifact-${String(index + 1).padStart(3, "0")}.bin`;
    if (
      capture.file !== file ||
      capture.source !== declaration.source ||
      capture.path !== declaration.output ||
      capture.assertion_id !== declaration.assertionId
    )
      fail(`grader artifact manifest does not identify ${file}`);
    if (capture.present) {
      const bytes = readFileSync(
        join(invocation.cwd, "_eval", "artifacts", file),
      );
      if (
        bytes.length !== capture.bytes ||
        createHash("sha256").update(bytes).digest("hex") !== capture.sha256
      )
        fail(`grader artifact payload does not match ${file}`);
    }
    judgments.set(
      capture.assertion_id,
      (judgments.get(capture.assertion_id) ?? true) &&
        capture.present &&
        capture.matches,
    );
  }
  for (const assertion of card.assertions ?? []) {
    const passed = judgments.get(assertion.id);
    if (passed === undefined) continue;
    assertion.passed = passed;
    assertion.evidence = passed
      ? "Verified captured artifact payloads."
      : "A matching capture was missing.";
  }
  return { text: cardText(card) };
}

// Derive declared (source, output) pairs from a blinded subject prompt when
// `Artifacts:` has been stripped from the subject bank.
function promptDeclaredArtifacts(
  stdin: string,
  cwdFiles: readonly string[],
): { source: string; output: string }[] {
  const match =
    /You can create these files in the working directory:\s*([^\r\n]+?)\.(?:\s|$)/.exec(
      stdin,
    ) ??
    /at these exact paths:\s*([^\r\n]+?)\.(?:\s|$)/.exec(stdin) ??
    /declared output paths:\s*([^\r\n]+?)\.(?:\s|$)/.exec(stdin);
  if (!match) return [];
  const outputs = match[1]!
    .split(",")
    .map((p) => trimSpace(p))
    .filter((p) => p !== "");
  return outputs.map((output) => {
    const matches = cwdFiles
      .filter((file) => output === file || output.endsWith("/" + file))
      .sort((a, b) => b.length - a.length);
    const source = matches[0];
    if (!source) fail(`artifact source for ${output} is not staged`);
    return { source, output };
  });
}

// The shim writes each file as UTF-8 text, so only a UTF-8 source can be
// reproduced byte for byte; anything else is refused instead of altered.
function artifact(invocation: Invocation): ResponderResult {
  if (fixtureStage(invocation) === "grader") return artifactGrade(invocation);
  const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const files: Record<string, string> = {};
  // Only a subject that is sent a packet prompt has a bank to read; a subject
  // session is told its output paths in its opening.
  const prompted = /asset must be exactly "/.test(invocation.stdin);
  const identity = prompted ? promptIdentity(invocation.stdin) : null;
  const fromBank = identity
    ? bankArtifacts(readBank(invocation, identity.asset), identity.scenario)
    : [];
  const pairs =
    fromBank.length > 0
      ? fromBank
      : promptDeclaredArtifacts(invocation.stdin, invocation.cwdFiles);
  for (const { source, output } of pairs) {
    if (!invocation.cwdFiles.includes(source))
      fail(`artifact source ${source} is not staged`);
    let bytes: Buffer;
    try {
      bytes = readFileSync(join(invocation.cwd, ...source.split("/")));
    } catch {
      fail(`artifact source ${source} is not staged`);
    }
    try {
      files[output] = strict.decode(bytes);
    } catch {
      fail(`artifact source ${source} is not UTF-8 text`);
    }
  }
  return { ...ok(invocation), files };
}

// The probe looks at the file itself: the shim's watch line cannot say
// whether another file existed at the moment of the call.
function probeCycleRecord(invocation: Invocation): ResponderResult {
  const directory = invocation.env.AGENTICS_EVAL_RESPONDER_DIR;
  if (!directory) fail("AGENTICS_EVAL_RESPONDER_DIR is not set");
  const probe = invocation.env.AGENTICS_EVAL_PROBE_PATH;
  if (!probe) fail("AGENTICS_EVAL_PROBE_PATH is not set");
  if (invocation.callIndex === 0)
    appendFileSync(
      join(directory, "responder.log"),
      JSON.stringify({
        lane: invocation.lane,
        callIndex: invocation.callIndex,
        cycleRecord: existsSync(probe),
      }) + "\n",
    );
  return ok(invocation);
}

/** The page `AGENTICS_EVAL_READER_PAGE` names as `<packet path>#<page>`. */
function readerPage(invocation: Invocation): { path: string; page: number } {
  const value = invocation.env.AGENTICS_EVAL_READER_PAGE ?? "";
  const match = /^(.+)#([1-9][0-9]*)$/.exec(value);
  if (!match)
    fail(`AGENTICS_EVAL_READER_PAGE must be <path>#<page>, not ${value}`);
  return { path: match[1]!, page: Number(match[2]) };
}

const modes: Record<string, (invocation: Invocation) => ResponderResult> = {
  ok,
  exit: () => ({ exit: 1, stderr: "provider failed\n" }),
  hang: () => ({ delayMs: hangMs }),
  // The shim starts the descendant before it waits, so a timeout always
  // finds a live descendant.
  "hang-descendant": () => ({ delayMs: hangMs, descendant: true }),
  "codex-warning": codexWarning,
  garbage: () => ({ stdout: "not a provider envelope\n" }),
  truncated: () => ({ stdout: '{"type":"result","result":"unfinished' }),
  "bad-assertions": badAssertions,
  "bad-card": badCard,
  artifact,
  descendant: (invocation) => ({ ...ok(invocation), descendant: true }),
  "probe-cycle-record": probeCycleRecord,
  "token-echo": tokenEcho,
  // The `ok` answer from a reader lane that skips the named page.
  "skip-page": (invocation) => ({
    ...ok(invocation),
    skipPage: readerPage(invocation),
  }),
  // The `ok` card from a Copilot reader lane that reads the named page but
  // does not show it in its stream.
  "suppress-delivery": (invocation) => ({
    ...ok(invocation),
    suppressDelivery: readerPage(invocation),
  }),
};

const subjectModes = new Set([
  "exit",
  "hang",
  "hang-descendant",
  "codex-warning",
  "garbage",
  "truncated",
  "descendant",
  "skip-page",
  "suppress-delivery",
]);

/** `ok`, or lane-qualified entries such as `claude=ok,codex=exit`; a bare entry is the default. */
function modeFor(setting: string | undefined, lane: string): string {
  if (!setting) fail("AGENTICS_EVAL_SHIM_MODE: mode is not set");
  const chosen = new Map<string, string>();
  for (const entry of setting.split(",")) {
    const at = entry.indexOf("=");
    const key = at < 0 ? "" : entry.slice(0, at),
      mode = at < 0 ? entry : entry.slice(at + 1);
    if (chosen.has(key))
      fail(
        `AGENTICS_EVAL_SHIM_MODE: mode is given twice for ${key || "every lane"}`,
      );
    if (!Object.hasOwn(modes, mode))
      fail(`AGENTICS_EVAL_SHIM_MODE: unknown mode ${JSON.stringify(mode)}`);
    chosen.set(key, mode);
  }
  return (
    chosen.get(lane) ??
    chosen.get("") ??
    fail(`AGENTICS_EVAL_SHIM_MODE: no mode for lane ${lane}`)
  );
}

/** Answer one provider call in the mode `AGENTICS_EVAL_SHIM_MODE` names for its lane. */
export default function respond(invocation: Invocation): ResponderResult {
  const mode = modeFor(invocation.env.AGENTICS_EVAL_SHIM_MODE, invocation.lane);
  if (fixtureStage(invocation) === "grader" && subjectModes.has(mode))
    return ok(invocation);
  return modes[mode]!(invocation);
}
