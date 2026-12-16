import { scanBank } from "../bank/structure.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import { quoteDiagnostic, trimSpace } from "../encoding/text.ts";
import { MaxEvidenceBytes } from "../runs/reader.ts";
import type { Root } from "../storage/root.ts";
import { bankWorkspaceDeclaration } from "../workspace/schema.ts";
import type { WorkspaceSpec } from "../workspace/types.ts";
import { readConfigurationInputBounded } from "./controlled-input.ts";
import { EVALS_WORKSPACE_DIR } from "../repo/eval-paths.ts";
import { validateName } from "./target.ts";

export interface WorkspaceBank {
  source: string;
  skill: string;
  scenario: string;
  bytes: Buffer;
  declaration: WorkspaceSpec;
}

export function workspaceBankSource(skill: string): string {
  validateName(skill);
  return `${EVALS_WORKSPACE_DIR}/${skill}.md`;
}

/** Capture the entire source from the borrowed checkout root before preparing any packet. */
export async function readWorkspaceBank(
  root: Root,
  skill: string,
  scenario: string,
): Promise<WorkspaceBank> {
  const source = workspaceBankSource(skill);
  const bytes = await readConfigurationInputBounded(
    root,
    source,
    MaxEvidenceBytes,
  );
  const declaration = selectedDeclaration(bytes, skill, scenario);
  return { source, skill, scenario, bytes, declaration };
}

function selectedDeclaration(
  bytes: Buffer,
  skill: string,
  scenario: string,
): WorkspaceSpec {
  // Workspace parsing trims section names, but the packet roster compares them exactly.
  let matches = 0;
  let selected = false;
  let found = false;
  for (const line of scanBank(decodeByteString(bytes), {
    carriageReturns: "crlf",
  })) {
    if (line.kind === "section") {
      selected = line.name === scenario;
      if (selected) found = true;
      if (trimSpace(line.name) === scenario) matches++;
    } else if (
      selected &&
      line.kind === "label" &&
      line.label === "Artifacts"
    ) {
      throw new Error(
        `scenario ${quoteDiagnostic(scenario)} cannot declare Artifacts: in a workspace bank`,
      );
    }
  }
  if (!found || matches !== 1) {
    throw new Error(
      `workspace bank requires exactly one unambiguous heading ${quoteDiagnostic("## " + scenario)}`,
    );
  }
  const declaration = bankWorkspaceDeclaration(bytes, scenario, skill);
  if (!declaration)
    throw new Error(
      `scenario ${quoteDiagnostic(scenario)} requires a Workspace: declaration`,
    );
  return declaration;
}
