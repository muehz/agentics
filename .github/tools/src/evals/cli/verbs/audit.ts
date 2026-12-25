import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { servedSessions } from "../../bank/sessions.ts";
import { scanBank } from "../../bank/structure.ts";
import type { DispatchScript } from "../../standin/script.ts";
import {
  parseSubjectInput,
  subjectInputPath,
  type SubjectInput,
} from "../../bank/subject-input.ts";
import {
  defaultSubScenarioChunkSize,
  defaultScenarios,
  effectiveSubScenarioChunkSize,
  parseSubScenarioChunkSize,
  subScenarioChunkSizeEnv,
} from "../../cycle/config.ts";
import {
  decodeByteString,
  encodeByteString,
} from "../../encoding/byte-string.ts";
import { terminalLiteral, trimSpace } from "../../encoding/text.ts";
import { FlagSet, repeatRejecting } from "../../flags/flagset.ts";
import { parseVerbFlags } from "../../flags/usage.ts";
import { message } from "../../platform/error-message.ts";
import { nodeFsPath } from "../../platform/fs-path.ts";
import { workspaceBankSource } from "../../packet/workspace-bank.ts";
import { resolveRepoPaths } from "../../repo/paths.ts";
import { repoRoot } from "../../repo/root.ts";
import type { ScorecardAssertion } from "../../results/scorecard.ts";
import { bankWorkspaceDeclaration } from "../../workspace/schema.ts";
import type { Io } from "../io.ts";

/** The seam a test may replace; the verb uses the real one. */
export interface AuditDependencies {
  servedSessions?: typeof servedSessions;
}

/**
 * Checks a bank before it is trusted with a full run. With `--skill` it prints
 * the messages each subject session is sent and calls no provider. With `--results` it
 * lists the assertions of a retained run that passed without the skill loaded.
 * Exits 2 for a flag or argument refusal and 1 when the input cannot be read.
 */
export function run(argv: string[], io: Io): Promise<number> {
  return runAudit(argv, io);
}

/** The `audit` verb with its session grouping injectable. */
export async function runAudit(
  argv: string[],
  io: Io,
  deps: AuditDependencies = {},
): Promise<number> {
  const groupSessions = deps.servedSessions ?? servedSessions;
  const flags = new FlagSet("evals audit");
  const skill = flags.string(
    "skill",
    "",
    "print the messages each subject session is sent from this skill's bank",
  );
  const scenario = flags.string(
    "scenario",
    "",
    "with --skill, print only this scenario heading",
  );
  const repo = flags.string(
    "repo",
    "",
    "with --skill, the checkout root (default: the checkout enclosing the working directory)",
  );
  const chunkSizeFlag = flags.value(
    "sub-scenario-chunk-size",
    repeatRejecting(),
    `with --skill, max ### sub-scenarios per grading group (default ${defaultSubScenarioChunkSize}, or ${subScenarioChunkSizeEnv}; 0 disables chunking)`,
  );
  const results = flags.string(
    "results",
    "",
    "list the assertions that passed without the skill in this retained run",
  );
  const parsed = parseVerbFlags(flags, argv, io);
  if (parsed.status !== "ok") return parsed.status === "help" ? 0 : 2;
  const fail = (text: string, code = 2) => {
    io.stderr.write(encodeByteString(`evals audit: ${terminalText(text)}\n`));
    return code;
  };
  if (
    flags.args().length !== 0 ||
    (skill.value === "") === (results.value === "")
  )
    return fail("pass exactly one of --skill NAME or --results DIR");

  if (results.value !== "") {
    if (scenario.value !== "" || repo.value !== "" || chunkSizeFlag.wasSet)
      return fail("--results takes no other flags");
    try {
      resolveRepoPaths("", [{ name: "results", value: results }], io.cwd);
      return await reportWithoutSkill(results.value, io);
    } catch (cause) {
      return fail(message(cause), 1);
    }
  }

  if (!/^[a-z0-9][a-z0-9-]*$/.test(skill.value))
    return fail("--skill must be a skill name, such as diagnose");
  let chunkSize: number;
  try {
    chunkSize = chunkSizeFlag.wasSet
      ? parseSubScenarioChunkSize(
          chunkSizeFlag.value,
          "--sub-scenario-chunk-size",
        )
      : effectiveSubScenarioChunkSize({}, io.env);
  } catch (cause) {
    return fail(message(cause));
  }
  const root = repo.value || repoRoot(io.cwd);
  if (root === "") return fail("no checkout found; pass --repo");
  const bankPath = `.github/evals/skills/${skill.value}.md`;
  const read = async (path: string) =>
    decodeByteString(await readFile(nodeFsPath(join(root, path))));
  let workspaceBank: Uint8Array | null = null;
  try {
    workspaceBank = await readFile(
      nodeFsPath(join(root, workspaceBankSource(skill.value))),
    );
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "ENOENT")
      return fail(message(cause), 1);
  }
  let bank: string | null = null;
  let input: SubjectInput | null = null;
  try {
    bank = await read(bankPath);
  } catch (cause) {
    if (
      workspaceBank === null ||
      (cause as NodeJS.ErrnoException).code !== "ENOENT"
    )
      return fail(message(cause), 1);
  }
  if (bank !== null)
    try {
      input = parseSubjectInput(await read(subjectInputPath(bankPath)));
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT")
        return fail(message(cause), 1);
    }
  const wanted = scenario.value === "" ? defaultScenarios : [scenario.value];
  let printed = 0;
  for (const name of bank === null ? [] : wanted) {
    let groups;
    try {
      groups = groupSessions(bank!, name, chunkSize, input);
    } catch (cause) {
      return fail(message(cause), 1);
    }
    if (groups === null) continue;
    for (const { id, messages, files, dispatch } of groups.flatMap(
      (group) => group.sessions,
    )) {
      for (const [turn, text] of messages.entries()) {
        const where = [name, ...sessionLabel(id)];
        if (messages.length > 1)
          where.push(`turn ${turn + 1} of ${messages.length}`);
        io.stdout.write(
          encodeByteString(
            terminalText(
              `===== ${where.join(", ")}\n${text.replace(/\s+$/, "")}\n\n`,
            ),
          ),
        );
        printed++;
        for (const [path, content] of files?.[turn] ?? [])
          io.stdout.write(
            encodeByteString(
              terminalText(
                `===== ${where.join(", ")}, file ${path}\n${content.replace(/\s+$/, "")}\n\n`,
              ),
            ),
          );
      }
      // The subject is served these as tool results, so they are read like
      // any other text it is shown.
      for (const block of dispatchBlocks(dispatch)) {
        io.stdout.write(
          encodeByteString(
            terminalText(
              `===== ${[name, ...sessionLabel(id)].join(", ")}, ${block.title}\n${block.text.replace(/\s+$/, "")}\n\n`,
            ),
          ),
        );
        printed++;
      }
    }
  }
  if (workspaceBank !== null) {
    // A `Workspace:` scenario scripts its results in the bank itself. Its
    // subject is served them as tool results, and the run skips the leak
    // check for workspace subjects, so this print is where they are read.
    const names: string[] = [];
    for (const line of scanBank(decodeByteString(workspaceBank), {
      carriageReturns: "crlf",
    }))
      if (line.kind === "section") {
        const name = trimSpace(line.name);
        if (!names.includes(name)) names.push(name);
      }
    for (const name of names) {
      if (scenario.value !== "" && name !== scenario.value) continue;
      let script: DispatchScript | undefined;
      try {
        script = bankWorkspaceDeclaration(
          workspaceBank,
          name,
          skill.value,
        )?.dispatch;
      } catch (cause) {
        return fail(message(cause), 1);
      }
      for (const block of dispatchBlocks(script)) {
        io.stdout.write(
          encodeByteString(
            terminalText(
              `===== ${name}, workspace, ${block.title}\n${block.text.replace(/\s+$/, "")}\n\n`,
            ),
          ),
        );
        printed++;
      }
    }
  }
  if (printed === 0)
    return fail(
      scenario.value === ""
        ? "the bank has no scenario headings"
        : `the bank has no scenario ${terminalLiteral(scenario.value)}`,
      1,
    );
  return 0;
}

/** The results a case scripts for the dispatch stand-in, one block each, in the order they are served. */
function dispatchBlocks(
  script: DispatchScript | undefined,
): { title: string; text: string }[] {
  if (script === undefined) return [];
  return [
    ...script.agent.flatMap((entry, index) => [
      {
        title: `Agent tool result ${index + 1}${entry.subagentType === undefined ? "" : ` for subagent_type ${entry.subagentType}`}${entry.descriptionPrefix ? ` for description prefix ${entry.descriptionPrefix}` : ""}`,
        text: entry.result,
      },
      ...(entry.files ?? []).map((file) => ({
        title: `Agent tool result ${index + 1} file ${file.path}`,
        text: file.content,
      })),
    ]),
    ...script.schedule.map((entry, index) => ({
      title: `ScheduleWakeup tool result ${index + 1}`,
      text: entry.result,
    })),
  ];
}

function sessionLabel(id: string): string[] {
  const [caseNumber, conversation] = id.slice(1).split(".");
  const label = caseNumber === "0" ? [] : [`case ${caseNumber}`];
  if (conversation !== undefined) label.push(`conversation ${conversation}`);
  return label;
}

interface ControlAssertion extends Pick<
  ScorecardAssertion,
  "id" | "text" | "passed"
> {
  /** The retained JSON value: a citation string or a citation object. */
  evidence: string | object;
  invalid?: unknown;
}

interface ControlCard {
  configuration: "without_skill";
  provider: string;
  scenario: string;
  /** The scorecard writer omits an empty list. */
  assertions?: ControlAssertion[];
}

function isControlAssertion(value: unknown): value is ControlAssertion {
  if (typeof value !== "object" || value === null) return false;
  const { id, text, passed, evidence } = value as Record<string, unknown>;
  return (
    typeof id === "string" &&
    typeof text === "string" &&
    typeof passed === "boolean" &&
    (typeof evidence === "string" ||
      (typeof evidence === "object" &&
        evidence !== null &&
        !Array.isArray(evidence)))
  );
}

function isControlCard(value: unknown): value is ControlCard {
  if (typeof value !== "object" || value === null) return false;
  const card = value as Record<string, unknown>;
  return (
    card["configuration"] === "without_skill" &&
    typeof card["provider"] === "string" &&
    typeof card["scenario"] === "string" &&
    (card["assertions"] === undefined ||
      (Array.isArray(card["assertions"]) &&
        card["assertions"].every(isControlAssertion)))
  );
}

const scorecardSuffix = ".scorecard.json";
const chunkDirectory = /(^|\/)chunks\/chunk-\d+\/([^/]+)$/;

async function reportWithoutSkill(root: string, io: Io): Promise<number> {
  const entries = await readdir(nodeFsPath(root), {
    recursive: true,
    withFileTypes: false,
  });
  const paths = new Set(
    entries
      .map((entry) => String(entry).replaceAll("\\", "/"))
      .filter((path) => path.endsWith(scorecardSuffix)),
  );
  const cards: ControlCard[] = [];
  for (const path of [...paths].sort()) {
    // A chunk's grades are already in its scenario's card when that exists. When
    // a sibling chunk was withheld there is no scenario card, so read the chunk.
    if (
      chunkDirectory.test(path) &&
      paths.has(path.replace(chunkDirectory, "$1$2"))
    )
      continue;
    const raw = await readFile(nodeFsPath(join(root, path)), "utf8");
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch (cause) {
      throw new Error(`${terminalLiteral(path)}: ${message(cause)}`, { cause });
    }
    if (isControlCard(value)) cards.push(value);
  }
  if (cards.length === 0)
    throw new Error(
      "no without_skill scorecards under --results; run a cycle with --baseline none",
    );

  const passed: string[] = [];
  let failed = 0;
  let invalid = 0;
  for (const card of cards)
    for (const assertion of card.assertions ?? []) {
      if (assertion.invalid !== undefined) invalid++;
      else if (!assertion.passed) failed++;
      else
        passed.push(
          `${oneLine(`${card.scenario}/${assertion.id} (${card.provider})`)}\n  asserts: ${oneLine(assertion.text)}\n  grader:  ${oneLine(typeof assertion.evidence === "string" ? assertion.evidence : JSON.stringify(assertion.evidence))}\n`,
        );
    }
  const total = passed.length + failed + invalid;
  let report = `${passed.length} of ${total} ${total === 1 ? "assertion" : "assertions"} passed without the skill loaded (${failed} failed, ${invalid} could not be judged).\n`;
  if (passed.length > 0)
    report += `Each one is answered by what the subject was shown, or does not measure the skill.\n\n${passed.join("\n")}`;
  io.stdout.write(encodeByteString(report));
  return 0;
}

const unsafeTerminalChars = /(?:(?!\n|\t)\p{Cc}|[\udc80-\udcff])/gu;

function isSafeTerminalAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if ((code < 0x20 && code !== 0x0a && code !== 0x09) || code >= 0x7f) {
      return false;
    }
  }
  return true;
}

/**
 * Escapes what a terminal could act on, keeping line breaks and tabs. Bank text
 * and scorecards can come from a contributor. Undecodable bytes are escaped
 * too, since a lone 0x9b is a control sequence introducer on some terminals.
 */
function terminalText(text: string): string {
  if (isSafeTerminalAscii(text)) return text;
  const normalized = text.includes("\r\n") ? text.replace(/\r\n/g, "\n") : text;
  if (isSafeTerminalAscii(normalized)) return normalized;
  return normalized.replace(unsafeTerminalChars, (char) => {
    const code = char.codePointAt(0)!;
    return code >= 0xdc80 && code <= 0xdcff
      ? `\\x${(code - 0xdc00).toString(16)}`
      : terminalLiteral(char);
  });
}

function oneLine(text: string): string {
  return terminalText(text.replace(/\s+/g, " ").trim());
}
