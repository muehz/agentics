import { scanBank } from "../bank/structure.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import { quoteDiagnostic, toLower, trimSpace } from "../encoding/text.ts";
import { EVALS_DATA_DIR } from "../repo/eval-paths.ts";
import { portablePath } from "../storage/paths.ts";
import { maxArtifacts, validateDeclarations } from "./artifacts.ts";
import type { ArtifactDeclaration, Case } from "./bindings.ts";
import { bankAssertions } from "./validate.ts";

const bankArtifactEntry =
  /^- \*\*([^:]+):\*\* turn ([0-9]+), source `([^`]+)`, output `([^`]+)`$/;

/** Rejects reserved and unsafe artifact source paths. */
export function artifactSourceAllowed(source: string): boolean {
  try {
    portablePath(source);
  } catch {
    return false;
  }
  const key = toLower(source);
  return !["prompt.md", "_eval", EVALS_DATA_DIR, "evals", ".claude/evals"].some(
    (reserved) => key === reserved || key.startsWith(reserved + "/"),
  );
}

/** Parses a scenario's artifact list and validates declarations incrementally. */
export function bankArtifactDeclarations(
  bank: Uint8Array,
  scenario: string,
): ArtifactDeclaration[] | null {
  let selected = false,
    collecting = false,
    found = false;
  const entries: string[] = [];
  const failure = (entry: number, cause: unknown): never => {
    throw new Error(
      `scenario ${quoteDiagnostic(scenario)} entry ${entry}: ${(cause as Error).message}`,
      { cause },
    );
  };
  for (const line of scanBank(decodeByteString(bank), {
    carriageReturns: "crlf",
  })) {
    if (line.kind === "text" && line.fenced) {
      collecting = false;
      continue;
    }
    if (line.kind === "section") {
      selected = trimSpace(line.name) === scenario;
      collecting = false;
      continue;
    }
    if (!selected) continue;
    if (line.kind === "label" && line.label === "Artifacts") {
      if (found)
        failure(entries.length + 1, new Error("duplicate Artifacts list"));
      found = collecting = true;
      continue;
    }
    const trimmed = line.kind === "sub" ? trimSpace(line.raw) : line.trimmed;
    if (!collecting || trimmed === "") continue;
    if (
      entries.length > 0 &&
      (line.raw.startsWith(" ") || line.raw.startsWith("\t")) &&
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
  if (!found) return null;
  if (!entries.length) failure(1, new Error("empty Artifacts list"));
  if (entries.length > maxArtifacts)
    failure(maxArtifacts + 1, new Error("too many Artifacts entries"));
  let assertions: Map<string, string>;
  try {
    assertions = bankAssertions(bank, scenario);
  } catch (cause) {
    failure(1, cause);
  }
  const c: Case = {
    version: 2,
    asset: "",
    scenario: "",
    bank_sha256: "",
    turns: [scenario],
    files: [],
    assertions: Array.from(assertions!, ([id, text]) => ({ id, text })),
    artifacts: [],
  };
  const files = new Set<string>();
  for (const [i, entry] of entries.entries()) {
    const match = bankArtifactEntry.exec(entry);
    if (!match)
      failure(
        i + 1,
        new Error(
          "want - **<assertion id>:** turn 1, source `<path>`, output `<path>`",
        ),
      );
    const turn = BigInt(match![2]!);
    if (turn > (1n << 63n) - 1n)
      failure(i + 1, new Error("observation artifact turn out of range"));
    const declaration: ArtifactDeclaration = {
      turn: turn <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(turn) : turn,
      source: match![3]!,
      path: match![4]!,
      assertion_id: match![1]!,
    };
    if (!artifactSourceAllowed(declaration.source))
      failure(
        i + 1,
        new Error(
          `artifact source forbidden ${quoteDiagnostic(declaration.source)}`,
        ),
      );
    if (!files.has(declaration.source)) {
      c.files!.push(declaration.source);
      files.add(declaration.source);
    }
    c.artifacts!.push(declaration);
    try {
      validateDeclarations(c);
    } catch (cause) {
      failure(i + 1, cause);
    }
  }
  return c.artifacts!;
}
