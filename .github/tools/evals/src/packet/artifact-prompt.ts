import type { ArtifactDeclaration } from "../evidence/bindings.ts";
import { bankArtifactDeclarations } from "../evidence/schema.ts";
import { quoteDiagnostic } from "../encoding/text.ts";
import { bankWorkspaceDeclaration } from "../workspace/schema.ts";

/** Describes the declared output paths in their original order. */
export function artifactPermission(
  declarations: readonly ArtifactDeclaration[] | null,
): string {
  return (
    "You may create files only at these declared output paths: " +
    (declarations ?? []).map((declaration) => declaration.path).join(", ") +
    ". Do not modify any other file; describe every other change in your answer instead of applying it."
  );
}

/** Describes permissions for disposable temp-repo workspace execution scenarios. */
export function workspacePermission(): string {
  return (
    "You are running inside a real disposable temporary git repository in the current working directory. " +
    "Use your file and shell tools to execute the scenario directly inside this repository. " +
    "Do not access files outside the current working directory, add remotes, or contact external services."
  );
}

/** Rewrites a packet's permissions only when its scenario declares artifacts or a disposable workspace. */
export function artifactPrompt(
  prompt: string,
  bank: Uint8Array,
  scenario: string,
): string {
  const declarations = bankArtifactDeclarations(bank, scenario);
  const workspace = bankWorkspaceDeclaration(bank, scenario);
  if (declarations?.length && workspace !== null) {
    throw new Error(
      `scenario ${quoteDiagnostic(scenario)} declares both Artifacts: and Workspace:; choose one execution mode`,
    );
  }
  if (!declarations?.length && workspace === null) return prompt;
  const permissionLine = declarations?.length
    ? artifactPermission(declarations)
    : workspacePermission();
  const replacements = [
    [
      "You are a READ-ONLY evaluator for the Agentics ",
      "You are an evaluator for the Agentics ",
    ],
    [" skill. Do NOT modify any files.\n", " skill. " + permissionLine + "\n"],
    [
      "Do not edit files or call external\nservices.\n",
      "Do not call external services.\n",
    ],
  ] as const;
  for (const [anchor, replacement] of replacements) {
    if (!prompt.includes(anchor)) {
      throw new Error(
        `artifact prompt: the packet prompt lacks ${quoteDiagnostic(anchor)}`,
      );
    }
    prompt = prompt.replace(anchor, () => replacement);
  }
  return prompt;
}
