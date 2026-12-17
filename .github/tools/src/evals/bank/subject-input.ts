/**
 * Declared subject input: the text an evaluation subject is served, written
 * out in its own file beside the bank instead of being derived from the bank
 * by stripping grading text.
 *
 * A bank at `<dir>/<name>.md` declares its subject input in
 * `<dir>/subjects/<name>.md`. The file is Markdown split by directive lines:
 *
 * - `%% scenario <name>` starts a `## <name>` scenario of the bank.
 * - `%% lead` holds text served above the scenario's cases.
 * - `%% case` starts one `###` case, in bank order. Its first line is the
 *   heading the subject sees. Text under it is served with every turn.
 * - `%% turn` starts the next user turn of the current case. A case without
 *   turns is served whole, as a single turn.
 * - `%% independent` starts another conversation inside the current case. Its
 *   text is served with each of that conversation's turns.
 * - `%% alone` holds the text served for the current case when no case in the
 *   same call has a second turn, in place of the case's other text.
 * - `%% file <path>` supplies a file for the subject to read, as one fenced
 *   block. Before a case's first turn it comes with every turn; after a
 *   `%% turn` it comes with that turn and the ones after it.
 * - `%% unsupplied <path>` states why the current case supplies no file at a
 *   path its assertions name. Nothing is served.
 */
import { portablePath } from "../storage/paths.ts";
import { scanBank } from "./structure.ts";
import type { ParsedScenarioTurns } from "./subject.ts";

/** A file a case supplies for the subject to read. */
export interface SubjectInputFile {
  /** The path the case names, relative to the case's repository. */
  path: string;
  /** The file's contents, as a byte string. */
  content: string;
}

/** One conversation inside a case: text served with its turns, then the turns. */
interface SubjectInputConversation {
  setup: string;
  turns: string[];
  /** Files first supplied with a turn, by 0-based turn index. */
  turnFiles?: SubjectInputFile[][];
}

export interface SubjectInputCase {
  /** The served `### ` line, or null for input outside any `###` case. */
  heading: string | null;
  /** Text served with every turn of every conversation in the case. */
  setup: string;
  conversations: SubjectInputConversation[];
  /**
   * Text served in place of `setup` and `conversations` when no case in the
   * same call has a second turn. Empty when the case is served one way.
   */
  alone: string;
  /** 1-based position in the whole scenario, which a chunk's slice keeps. */
  position?: number;
  /** Files supplied with every turn of the case. */
  files?: SubjectInputFile[];
  /** Why the case supplies no file at a path, by path. */
  unsupplied?: Map<string, string>;
}

export interface SubjectInputScenario {
  lead: string;
  cases: SubjectInputCase[];
}

/** A bank's declared subject input, by scenario name in file order. */
export type SubjectInput = ReadonlyMap<string, SubjectInputScenario>;

/** Where a packet carries its bank's declared subject input. */
export const subjectInputPacketPath = "_eval/subject-input.md";

/** Returns the declared-input path for a bank at `bankPath` (slash-separated). */
export function subjectInputPath(bankPath: string): string {
  const slash = bankPath.lastIndexOf("/") + 1;
  return `${bankPath.slice(0, slash)}subjects/${bankPath.slice(slash)}`;
}

const directive =
  /^%% (scenario .+|lead|case|turn|independent|alone|file .+|unsupplied .+)$/;

type Target =
  | { kind: "file"; path: string; files: SubjectInputFile[] }
  | { kind: "unsupplied"; unit: SubjectInputCase; path: string }
  | { kind: "lead"; scenario: SubjectInputScenario }
  | { kind: "case"; unit: SubjectInputCase }
  | { kind: "alone"; unit: SubjectInputCase }
  | { kind: "independent"; conversation: SubjectInputConversation }
  | { kind: "turn"; conversation: SubjectInputConversation };

/** Returns the contents of `block`, which must be exactly one fenced block. */
function fencedContent(block: string): string | null {
  const lines = block.split("\n");
  const open = /^(`{3,}|~{3,})[^`]*$/.exec(lines[0]!);
  if (open === null || lines.length < 3) return null;
  const fence = open[1]!;
  const closes = (line: string) =>
    line.length >= fence.length && line === fence[0]!.repeat(line.length);
  const inner = lines.slice(1, -1);
  if (!closes(lines.at(-1)!) || inner.some(closes)) return null;
  return inner.join("\n") + "\n";
}

function trimBlankLines(lines: readonly string[]): string {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start]!.trim() === "") start++;
  while (end > start && lines[end - 1]!.trim() === "") end--;
  return lines.slice(start, end).join("\n");
}

/**
 * Parses a declared subject-input file. `text` is a byte string, like bank
 * text. Throws on any structure it does not recognize, so a typo cannot
 * silently change what a subject is served.
 */
export function parseSubjectInput(text: string): SubjectInput {
  const scenarios = new Map<string, SubjectInputScenario>();
  let scenario: SubjectInputScenario | null = null;
  let unit: SubjectInputCase | null = null;
  let target: Target | null = null;
  let body: string[] = [];
  let start = 0;
  const fail = (line: number, problem: string): never => {
    throw new Error(`subject input line ${line}: ${problem}`);
  };
  const flush = (): void => {
    const content = trimBlankLines(body);
    body = [];
    if (target === null) {
      if (content !== "") fail(start + 1, "text outside a directive");
      return;
    }
    switch (target.kind) {
      case "file":
        target.files.push({
          path: target.path,
          content:
            fencedContent(content) ??
            fail(start, "%% file takes one fenced block holding the file"),
        });
        break;
      case "unsupplied":
        if (content === "") fail(start, "%% unsupplied needs a reason");
        (target.unit.unsupplied ??= new Map()).set(target.path, content);
        break;
      case "lead":
        if (content === "") fail(start, "empty %% lead");
        target.scenario.lead = content;
        break;
      case "case": {
        const newline = content.indexOf("\n");
        const first = newline === -1 ? content : content.slice(0, newline);
        if (first.startsWith("### ")) {
          target.unit.heading = first;
          target.unit.setup =
            newline === -1
              ? ""
              : trimBlankLines(content.slice(newline + 1).split("\n"));
        } else {
          target.unit.setup = content;
        }
        break;
      }
      case "alone":
        if (content === "") fail(start, "empty %% alone");
        target.unit.alone = content;
        break;
      case "independent":
        target.conversation.setup = content;
        break;
      case "turn":
        if (content === "") fail(start, "empty %% turn");
        target.conversation.turns.push(content);
        break;
    }
  };
  // Paths the current case has already declared, supplied or not.
  let paths = new Set<string>();
  const declarePath = (path: string): string => {
    try {
      portablePath(path);
    } catch {
      fail(start, `${path} is not a portable relative path`);
    }
    if (path.includes("`")) fail(start, `${path} holds a backtick`);
    if (paths.has(path.toLowerCase()))
      fail(start, `${path} is declared twice in this case`);
    paths.add(path.toLowerCase());
    return path;
  };
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!.replace(/\r+$/, "");
    if (!line.startsWith("%%")) {
      body.push(line);
      continue;
    }
    const match =
      directive.exec(line) ?? fail(index + 1, "unrecognized directive");
    flush();
    start = index + 1;
    const name = match[1]!;
    if (name.startsWith("scenario ")) {
      const key = name.slice("scenario ".length).trim();
      if (scenarios.has(key)) fail(start, `scenario ${key} is declared twice`);
      scenario = { lead: "", cases: [] };
      scenarios.set(key, scenario);
      unit = null;
      target = null;
    } else if (scenario === null) {
      fail(start, `%% ${name} before any %% scenario`);
    } else if (name === "lead") {
      if (unit !== null || scenario.lead !== "")
        fail(start, "%% lead must come once, before the first %% case");
      target = { kind: "lead", scenario };
    } else if (name === "case") {
      unit = {
        heading: null,
        setup: "",
        conversations: [],
        alone: "",
        position: scenario.cases.length + 1,
      };
      paths = new Set();
      scenario.cases.push(unit);
      target = { kind: "case", unit };
    } else if (unit === null) {
      fail(start, `%% ${name} before any %% case`);
    } else if (name.startsWith("file ")) {
      if (unit.alone !== "") fail(start, "%% file must come before %% alone");
      const path = declarePath(name.slice("file ".length).trim());
      const conversation = unit.conversations.at(-1);
      let files: SubjectInputFile[];
      if (conversation === undefined) files = unit.files ??= [];
      else {
        const turn = Math.max(conversation.turns.length, 1) - 1;
        files = (conversation.turnFiles ??= [])[turn] ??= [];
      }
      target = { kind: "file", path, files };
    } else if (name.startsWith("unsupplied ")) {
      target = {
        kind: "unsupplied",
        unit,
        path: declarePath(name.slice("unsupplied ".length).trim()),
      };
    } else if (name === "alone") {
      if (unit.alone !== "") fail(start, "a case can have one %% alone");
      target = { kind: "alone", unit };
    } else if (name === "independent") {
      const conversation = { setup: "", turns: [] };
      unit.conversations.push(conversation);
      target = { kind: "independent", conversation };
    } else {
      let conversation = unit.conversations.at(-1);
      if (conversation === undefined) {
        conversation = { setup: "", turns: [] };
        unit.conversations.push(conversation);
      }
      target = { kind: "turn", conversation };
    }
  }
  flush();
  if (scenarios.size === 0) throw new Error("subject input: no %% scenario");
  return scenarios;
}

/** Serializes declared subject input in the form {@link parseSubjectInput} reads. */
export function formatSubjectInput(input: SubjectInput): string {
  const blocks: string[] = [];
  const add = (name: string, ...content: (string | null)[]): void => {
    const text = content.filter((part) => part !== null && part !== "");
    for (const part of text)
      if (/^%%/m.test(part!))
        throw new Error("subject text has a line starting with %%");
    blocks.push([`%% ${name}`, ...text].join("\n\n"));
  };
  for (const [name, scenario] of input) {
    blocks.push(`%% scenario ${name}`);
    if (scenario.lead !== "") add("lead", scenario.lead);
    const addFiles = (files: readonly SubjectInputFile[] = []): void => {
      for (const file of files) {
        let fence = "```";
        while (file.content.includes(fence)) fence += "`";
        add(`file ${file.path}`, `${fence}\n${file.content}${fence}`);
      }
    };
    const addTurns = (conversation: SubjectInputConversation): void => {
      conversation.turns.forEach((turn, index) => {
        add("turn", turn);
        addFiles(conversation.turnFiles?.[index]);
      });
    };
    for (const unit of scenario.cases) {
      add("case", unit.heading, unit.setup);
      addFiles(unit.files);
      for (const [path, reason] of unit.unsupplied ?? [])
        add(`unsupplied ${path}`, reason);
      const [first, ...rest] = unit.conversations;
      if (first !== undefined && (first.setup !== "" || rest.length > 0))
        add("independent", first.setup);
      if (first !== undefined) addTurns(first);
      for (const conversation of rest) {
        add("independent", conversation.setup);
        addTurns(conversation);
      }
      if (unit.alone !== "") add("alone", unit.alone);
    }
  }
  return blocks.join("\n\n") + "\n";
}

/**
 * Returns the part of `input` that one chunk of a scenario serves: the cases
 * at the given 1-based `###` positions, plus any input outside a case.
 */
export function sliceSubjectInput(
  input: SubjectInput,
  scenario: string,
  subIndices: readonly number[],
): SubjectInput {
  const declared = input.get(scenario);
  if (declared === undefined) return input;
  let position = 0;
  const cases = declared.cases.filter(
    (unit) => unit.heading === null || subIndices.includes(++position),
  );
  return new Map(input).set(scenario, { lead: declared.lead, cases });
}

/** Where a subject's packet holds a file that `unit` supplies. */
function suppliedPacketPath(
  unit: SubjectInputCase,
  file: SubjectInputFile,
): string {
  return `_files/case-${unit.position}/${file.path}`;
}

/** `text` followed by where to read `files`, or `text` alone when there are none. */
function withFileList(
  text: string,
  unit: SubjectInputCase,
  files: readonly SubjectInputFile[] = [],
): string {
  if (files.length === 0) return text;
  const list = [
    "Files supplied with this case, at these packet paths:",
    "",
    ...files.map(
      (file) => `- \`${file.path}\`: \`${suppliedPacketPath(unit, file)}\``,
    ),
  ].join("\n");
  return text === "" ? list : `${text}\n\n${list}`;
}

function allFiles(unit: SubjectInputCase): SubjectInputFile[] {
  return [
    ...(unit.files ?? []),
    ...unit.conversations.flatMap((item) =>
      (item.turnFiles ?? []).flatMap((files) => files ?? []),
    ),
  ];
}

/** Whether a call serves `unit` as one text holding all of it. */
function servedWhole(unit: SubjectInputCase, multiTurn: boolean): boolean {
  return (!multiTurn && unit.alone !== "") || unit.conversations.length === 0;
}

const hasSecondTurn = (declared: SubjectInputScenario): boolean =>
  declared.cases.some((unit) =>
    unit.conversations.some((item) => item.turns.length > 1),
  );

/**
 * Returns the files a subject can read on 1-based `turn` of a call serving
 * `input`, as byte strings by packet path. Pass `Infinity` for every file the
 * call supplies on any turn.
 */
export function declaredScenarioFiles(
  input: SubjectInput,
  scenario: string,
  turn: number,
): Map<string, string> {
  const files = new Map<string, string>();
  const declared = input.get(scenario.trim());
  if (declared === undefined) return files;
  const multiTurn = hasSecondTurn(declared);
  for (const unit of declared.cases) {
    const visible = servedWhole(unit, multiTurn)
      ? allFiles(unit)
      : [
          ...(unit.files ?? []),
          ...unit.conversations.flatMap((item) =>
            (item.turnFiles ?? []).slice(0, turn).flatMap((list) => list ?? []),
          ),
        ];
    for (const file of visible)
      files.set(suppliedPacketPath(unit, file), file.content);
  }
  return files;
}

function bankHeadings(bankText: string, scenario: string): string[] | null {
  const headings: string[] = [];
  let inside = false;
  let found = false;
  for (const line of scanBank(bankText, { carriageReturns: "all-trailing" })) {
    if (line.kind === "section") {
      inside = line.name.trim() === scenario;
      found ||= inside;
    } else if (inside && line.kind === "sub") {
      headings.push(line.title || "(untitled)");
    }
  }
  return found ? headings : null;
}

function declaredScenario(
  bankText: string,
  scenario: string,
  input: SubjectInput,
): { declared: SubjectInputScenario; titles: string[] } | null {
  const titles = bankHeadings(bankText, scenario);
  if (titles === null) return null;
  const declared = input.get(scenario);
  if (declared === undefined)
    throw new Error(`subject input has no scenario ${scenario}`);
  const cases = declared.cases.filter((unit) => unit.heading !== null).length;
  if (cases !== titles.length)
    throw new Error(
      `subject input scenario ${scenario} declares ${cases} ### cases; the bank has ${titles.length}`,
    );
  return { declared, titles };
}

/**
 * Returns the turns a subject is served for `scenario`, or null when the bank
 * has no such scenario. Throws when the bank has the scenario and the declared
 * input does not match it, so an undeclared case never falls back to text
 * derived from the answer key.
 */
export function declaredScenarioTurns(
  bankText: string,
  scenario: string,
  input: SubjectInput,
): ParsedScenarioTurns | null {
  const target = scenario.trim();
  const found = declaredScenario(bankText, target, input);
  if (found === null) return null;
  const multiTurn = hasSecondTurn(found.declared);
  let position = 0;
  let maxTurns = 0;
  const units = found.declared.cases.map((unit) => {
    const alone = !multiTurn && unit.alone !== "";
    // A case without turns is one turn holding all of its text.
    const whole = servedWhole(unit, multiTurn);
    const conversations: readonly SubjectInputConversation[] = whole
      ? [
          {
            setup: "",
            turns: [
              withFileList(
                alone ? unit.alone : unit.setup,
                unit,
                allFiles(unit),
              ),
            ],
          },
        ]
      : unit.conversations;
    const cases = conversations.map((conversation, index) => {
      maxTurns = Math.max(maxTurns, conversation.turns.length);
      return {
        caseIndex: index + 1,
        label: null,
        sharedSetup: conversation.setup,
        turns: conversation.turns.map((text, turn) => ({
          turnIndex: turn + 1,
          fixtureBefore: "",
          userPrompt: "",
          fixtureAfter: "",
          text: withFileList(text, unit, conversation.turnFiles?.[turn]),
        })),
      };
    });
    return {
      subIndex: unit.heading === null ? 0 : ++position,
      heading: unit.heading,
      sharedSetup: whole ? "" : withFileList(unit.setup, unit, unit.files),
      cases,
      turns: cases.flatMap((item) => item.turns),
    };
  });
  return {
    scenario: target,
    categoryLead: found.declared.lead,
    units,
    maxTurns,
  };
}

/**
 * Maps each bank case title of `scenario` to the title the subject sees, for
 * the case roster in the subject's prompt. Titles that do not differ are
 * omitted.
 */
export function declaredTitleMap(
  bankText: string,
  scenario: string,
  input: SubjectInput,
): Map<string, string> {
  const found = declaredScenario(bankText, scenario.trim(), input);
  const titles = new Map<string, string>();
  if (found === null) return titles;
  const headed = found.declared.cases.filter((unit) => unit.heading !== null);
  // The roster is rewritten by title, so a title can have only one heading.
  const headings = new Map<string, string>();
  headed.forEach((unit, index) => {
    const title = found.titles[index]!;
    const served = unit.heading!.slice(4).trim();
    if ((headings.get(title) ?? served) !== served)
      throw new Error(
        `subject input scenario ${scenario.trim()} gives different headings to cases that share a bank title`,
      );
    headings.set(title, served);
    if (served !== title) titles.set(title, served);
  });
  return titles;
}
