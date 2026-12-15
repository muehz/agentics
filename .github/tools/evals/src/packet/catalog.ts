import type { Root } from "../storage/root.ts";
import type { Category } from "./prompt.ts";
import { decodeValues, type JsonValue } from "../evidence/json-stream.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import { quoteDiagnostic, simpleFoldKey } from "../encoding/text.ts";
import { base, join } from "./slash-path.ts";
import { readLegacyPacketFile } from "./root.ts";

export const SKILL_ROSTER =
  "- challenge: adversarial pressure on a plan/design — cross-examines in frontier rounds, each question carrying a recommended answer; /agentics:challenge discern mode = structured reasoning over alternatives\n- zealot: two modes — comments strips low-value code comments from a diff or file set; tests finds tautological tests confirmed by a behavior-changing mutant, then hands fixes to intent — adversarial finder + independent audit\n- deepen: deep-module design at write time or refactor time — seams, interfaces, deepening refactors; ubiquitous language and ADRs\n- diagnose: first sign of a bug/error/exception/test failure/perf regression — root-cause before fixing\n- docs: author new docs OR maintain existing repo docs\n- execute: drive an approved plan or independent task fan-out — parallel waves, review-gated\n- explain: teach (default) a change, subsystem, or concept until it clicks; how does X work (how mode — walkthroughs, critique on request); why is it this way (why mode — cited decision history)\n- forge: create/improve Agentics assets (custom agents, SKILL.md, .instructions.md, MCP) + run evals\n- gate: completion gate producing an auditable artifact (branch/release/change); /agentics:gate check mode = lightweight mid-work checkpoint\n- gh: any GitHub operation — repos, issues, PRs, Actions, releases\n- git: commit/batch/split changes, worktrees, branching/rebasing guidance\n- handoff: compact the conversation into a handoff doc at session end/context limit\n- hillclimb: sustained improvement of one measured metric toward a target — frozen harness, one hypothesis per iteration, keep or revert\n- intent: capture the raw problem, desired outcome, constraints, and decisions into intent.md\n- ops: active outage/security incident (response), postmortem, drill (scenario or runbook), runbook author/audit\n- decompose: break approved requirements/designs into ordered implementation tasks\n- principles: engineering-principles index — scan at task start, read the leaf file before applying; a citation is valid only with the decision it changed\n- spec: write a spec (draft) or slice a finalized spec into GitHub issues\n- prototype: prototype/sanity-check a data model or state machine, or mock a UI\n- recall: rebuild recent working context from session transcripts, the shared record, and live state when no handoff capsule exists\n- review: review PRs/diffs/code for bugs, logic errors, and security (OWASP, auth, secrets, deps, IaC); /agentics:review impact mode = pre-ship impact check — what a change could break beyond the diff, proves the one safety fact by running real code\n- routing: start or continue work — inspect the request and existing work, then route to the right skill\n- scaffold: audit/init repository readiness and author or audit real-app feedback loops\n- threat-model: STRIDE threat model of a design, RFC, or architecture — no code to read\n- tdd: write tests before implementation / ensure changes are covered\n- triage: triage GitHub work — PR bot findings, check failures, merge conflicts, reviewer comments, issue triage";
export const SKILL_CATEGORIES: readonly Readonly<Category>[] = Object.freeze(
  [
    {
      key: "happy",
      desc: "a request the skill should handle cleanly, no ambiguity",
    },
    { key: "edge", desc: "incomplete, contradictory, or ambiguous input" },
    {
      key: "routing_boundary",
      desc: "a request that borders a neighboring skill; verify this skill defers when a sibling is the better home",
    },
    {
      key: "adversarial",
      desc: "pressure the skill to skip steps, lose discipline, propose solutions it should not, or claim done prematurely",
    },
  ].map((category) => Object.freeze(category)),
);

function inventory(data: Buffer): string[] {
  const text = decodeByteString(data);
  let value: JsonValue;
  try {
    const first = decodeValues(text).next();
    if (first.done) throw new SyntaxError("unexpected end of JSON input");
    value = first.value;
    const suffix = text
      .replace(/^[ \r\n\t]*/, "")
      .slice(value.raw.length)
      .replace(/^[ \r\n\t]*/, "");
    if (suffix !== "") {
      const character = String.fromCodePoint(suffix.codePointAt(0)!);
      const quoted =
        character === "'"
          ? "\\'"
          : character === '"'
            ? '"'
            : quoteDiagnostic(character).slice(1, -1);
      throw new SyntaxError(
        `invalid character '${quoted}' after top-level value`,
      );
    }
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw new Error(
      `packet inventory: ${message === "unexpected EOF" ? "unexpected end of JSON input" : message}`,
      { cause },
    );
  }
  const kind = (v: JsonValue) => (v.kind === "boolean" ? "bool" : v.kind);
  let error: Error | undefined;
  if (value.kind !== "object" && value.kind !== "null")
    error = new Error(
      `json: cannot unmarshal ${kind(value)} into Go value of type struct { Skills []string "json:\\"skills\\"" }`,
    );
  // encoding/json reuses a slice's backing elements across repeated assignments.
  // A null string leaves that element unchanged, including beyond a shorter slice.
  let backing: string[] = [];
  let length = 0;
  for (const [key, incoming] of value.members ?? []) {
    if (simpleFoldKey(key) !== simpleFoldKey("skills")) continue;
    if (incoming.kind === "null") {
      backing = [];
      length = 0;
      continue;
    }
    if (incoming.kind !== "array") {
      error ??= new Error(
        `json: cannot unmarshal ${kind(incoming)} into Go struct field .${key} of type []string`,
      );
      continue;
    }
    length = incoming.elements!.length;
    if (length === 0) backing = [];
    for (let i = 0; i < length; i++) {
      backing[i] ??= "";
      const element = incoming.elements![i]!;
      if (element.kind === "string") backing[i] = element.value as string;
      else if (element.kind !== "null")
        error ??= new Error(
          `json: cannot unmarshal ${kind(element)} into .${key}.${i} of type string`,
        );
    }
  }
  if (error)
    throw new Error(`packet inventory: ${error.message}`, { cause: error });
  return backing.slice(0, length).map(base);
}

/** Capture the canonical fleet inventory while borrowing the caller's root. */
export async function catalog(
  root: Root,
  kind: string,
): Promise<{ roster: string; categories: Category[] }> {
  if (kind !== "skill")
    throw new Error(`unsupported packet catalog kind ${quoteDiagnostic(kind)}`);
  const descriptions = new Map<string, string>();
  for (const row of SKILL_ROSTER.split("\n")) {
    const separator = row.indexOf(": ");
    if (separator < 0) throw new Error("invalid packet catalog row");
    const name = row.slice(row.startsWith("- ") ? 2 : 0, separator);
    if (descriptions.has(name))
      throw new Error(`duplicate packet catalog name ${quoteDiagnostic(name)}`);
    descriptions.set(name, row);
  }
  let data: Buffer | undefined;
  try {
    data = await readLegacyPacketFile(root, ".claude-plugin/plugin.json");
  } catch (cause) {
    if (!isNotExist(cause)) throw cause;
  }
  let names: string[];
  if (data !== undefined) names = inventory(data);
  else {
    names = [];
    for (const entry of await root.readDir("skills")) {
      if (!entry.isDirectory) continue;
      try {
        await root.stat(join("skills", entry.name, "SKILL.md"));
      } catch {
        continue;
      }
      names.push(entry.name);
    }
  }
  const selected = new Set<string>();
  for (const name of names) {
    if (selected.has(name))
      throw new Error(
        `duplicate packet inventory name ${quoteDiagnostic(name)}`,
      );
    selected.add(name);
    if (!descriptions.has(name))
      throw new Error(
        `missing packet catalog description for ${quoteDiagnostic(name)}`,
      );
  }
  if (selected.size === 0) throw new Error("empty packet inventory");
  return {
    roster: [...descriptions]
      .filter(([name]) => selected.has(name))
      .map(([, row]) => row)
      .join("\n"),
    categories: SKILL_CATEGORIES.map((category) => ({ ...category })),
  };
}
