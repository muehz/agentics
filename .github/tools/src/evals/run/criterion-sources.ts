/** Bind observations to the runner's original turn boundaries and staged packet. */
import { encodeByteString } from "../encoding/byte-string.ts";
import {
  isGapSource,
  type CriterionDeclarations,
  type CriterionObservation,
} from "../results/criterion-evidence.ts";
import { dispatchTranscript } from "../standin/script.ts";
import type { SubjectCaseEvidence } from "./grading-evidence.ts";
import { markdownQuotes } from "./quote-match.ts";

/** Private to one grader invocation. Never resolve a citation against the filesystem. */
export interface CriterionSources {
  /** Return a copy of exactly the bytes staged under this packet-relative name. */
  read(source: string): Buffer | undefined;
  /** Attach the exact staged path to a failed check only when the packet knows it. */
  failure(code: string, source: string): { code: string; source?: string };
  /** Keep supported observations and record the reason each other observation failed. */
  bind(input: CriterionDeclarations): CriterionDeclarations;
}

/** Frame the verbatim replies once per case, leaving the unnamed conversation unlabelled. */
export function subjectTranscript(
  cases: readonly SubjectCaseEvidence[],
): Buffer {
  const parts: Buffer[] = [];
  for (const [index, { id, turns }] of cases.entries()) {
    if (index) parts.push(Buffer.from("\n\n"));
    if (id !== "s0" || cases.length !== 1)
      parts.push(Buffer.from(`=== CASE ${id} ===\n`));
    for (const [i, turn] of turns.entries()) {
      if (i) parts.push(Buffer.from("\n\n"));
      if (turns.length > 1) parts.push(Buffer.from(`=== TURN ${i + 1} ===\n`));
      if (!turn.final) throw new Error("missing subject reply");
      parts.push(turn.final);
    }
  }
  return Buffer.concat(parts);
}

const response = "_eval/subject-response.txt";
const turnRecord = "_eval/subject-turns.json";
const calls = "_eval/dispatch-calls.txt";
const commands = "_eval/workspace-commands.txt";

type Passages = Map<string, readonly Buffer[]>;
type Matcher = ReturnType<typeof markdownQuotes>;

function finalSource(source: string): boolean {
  return (
    source.startsWith("_eval/workspace") ||
    source === "_eval/artifacts.json" ||
    source.startsWith("_eval/artifacts/") ||
    source === "_eval/reader-receipts.json"
  );
}

/** Take ownership of the staging buffers before the first write. Only return copies to consumers. */
export function freezeCriterionSources(
  files: Map<string, Buffer>,
  cases: readonly SubjectCaseEvidence[],
  projected: readonly { turns: readonly unknown[] }[],
  commandRecords: readonly string[],
  artifacts: readonly { file: string; path: string }[] = [],
): CriterionSources {
  // Declared artifacts are staged as .bin, so only their record shows the type.
  const markdownArtifacts = new Set(
    artifacts
      .filter(({ path }) => path.endsWith(".md"))
      .map(({ file }) => `_eval/artifacts/${file}`),
  );
  const packet = new Map<string, Buffer>();
  for (const [name, data] of files) {
    if (!name.startsWith("work/")) continue;
    const bytes = Buffer.from(data);
    files.set(name, bytes);
    packet.set(name.slice("work/".length), bytes);
  }

  // Even a genuine reply cannot support a grade if the combined transcript differs.
  const framed =
    cases.every(({ turns }) => turns.every((turn) => turn.final)) &&
    packet.get(response)?.equals(subjectTranscript(cases));
  const scopes = new Map<string, Passages[]>();
  for (const [index, { id, turns }] of cases.entries()) {
    scopes.set(
      id,
      turns.map((turn, i) => {
        const passages: Passages = new Map();
        if (framed) passages.set(response, [Buffer.from(turn.final!)]);
        // A turn is nested four levels deep in the staged, pretty-printed JSON.
        const json = JSON.stringify(
          projected[index]!.turns[i],
          null,
          2,
        ).replaceAll("\n", "\n        ");
        passages.set(turnRecord, [Buffer.from(json)]);
        for (const [path, text] of turn.files ?? [])
          passages.set(`_files/${id}/${path}`, [
            Buffer.from(encodeByteString(text)),
          ]);
        if (turn.dispatch?.length)
          passages.set(
            calls,
            turn.dispatch.map((call) =>
              Buffer.from(
                dispatchTranscript([{ session: id, call }]).slice(0, -1),
              ),
            ),
          );
        else if (
          turn.dispatch &&
          i === turns.length - 1 &&
          packet.get(calls)?.equals(Buffer.from(dispatchTranscript([])))
        )
          passages.set(calls, [packet.get(calls)!]);

        // Aggregate captures lack per-turn provenance. Bind only the final state
        // of a single conversation, never infer which earlier turn produced it.
        if (cases.length === 1 && i === turns.length - 1) {
          for (const [source, bytes] of packet) {
            if (source === commands)
              passages.set(
                source,
                commandRecords.map((line) => Buffer.from(line)),
              );
            else if (finalSource(source)) passages.set(source, [bytes]);
          }
        }
        return passages;
      }),
    );
  }

  // Several criteria can cite one reply, which is only parsed once.
  const matchers = new Map<Buffer, Matcher>();
  function matches(passage: Buffer, quote: string) {
    const matcher = matchers.get(passage) ?? markdownQuotes(passage);
    matchers.set(passage, matcher);
    return matcher(quote);
  }

  function gap(observation: CriterionObservation): string | undefined {
    const { source, quote, turn } = observation;
    const bytes = packet.get(source);
    if (
      !bytes ||
      (!source.startsWith("_files/") &&
        !finalSource(source) &&
        ![response, turnRecord, calls].includes(source))
    )
      return "observation_source";
    const passages = scopes.get(observation.case)?.[turn - 1]?.get(source);
    if (!passages) return "observation_scope";
    // Whitespace and backticks can change a command or a structured record.
    const markdown =
      source === response ||
      source.endsWith(".md") ||
      markdownArtifacts.has(source);
    if (
      !passages.some(
        (passage) =>
          (markdown ? matches(passage, quote) : passage.includes(quote)) &&
          (passage === bytes || bytes.includes(passage)),
      )
    )
      return "observation_quote";
  }

  function failure(code: string, source: string) {
    return packet.has(source) && isGapSource(source)
      ? { code, source }
      : { code };
  }

  return {
    failure,
    read(source) {
      const bytes = packet.get(source);
      return bytes && Buffer.from(bytes);
    },
    bind(input) {
      const result: CriterionDeclarations = {
        records: {},
        gaps: [...input.gaps],
      };
      for (const [criterion, entry] of Object.entries(input.records)) {
        const code = gap(entry.observation);
        if (code)
          result.gaps.push({
            criterion,
            ...failure(code, entry.observation.source),
          });
        else result.records[criterion] = entry;
      }
      return result;
    },
  };
}
