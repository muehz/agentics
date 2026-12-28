/**
 * Pre-launch diagnostics for files a scenario asks its subject to read
 * but does not supply.
 */
import {
  subjectInputPacketPath,
  parseSubjectInput,
} from "../bank/subject-input.ts";
import {
  describeUnsuppliedRead,
  unsuppliedReads,
} from "../bank/unsupplied-reads.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import { bankArtifactDeclarations } from "../evidence/schema.ts";
import { readConfigurationInputBounded } from "../packet/controlled-input.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { maxRawOutputBytes } from "../provider/redaction.ts";
import { parsePromptRoles } from "../reader/coverage.ts";
import { openRoot } from "../storage/root.ts";
import { bankWorkspaceDeclaration } from "../workspace/schema.ts";
import { readPacketGuidance } from "./grading-input.ts";

/**
 * Returns one line per file the packet at `packetDir` asks its subject to read
 * and does not supply. Only a cycle stages the declared artifact sources.
 * The run that stages an unreadable packet reports the reason.
 */
export async function unsuppliedReadWarnings(
  packetDir: string,
  mode: "cycle" | "standalone" = "cycle",
): Promise<string[]> {
  try {
    const root = await openRoot(packetDir);
    try {
      const read = (name: string) =>
        readConfigurationInputBounded(root, name, maxRawOutputBytes);
      const { scenario } = parsePromptRoles(
        (await read("prompt.md")).toString("utf8"),
      );
      if (scenario === null) return [];
      const bank = await read("_eval/bank.md");
      // A workspace scenario reads from its own disposable repository.
      if (bankWorkspaceDeclaration(bank, scenario) !== null) return [];
      let input = null;
      try {
        input = parseSubjectInput(
          decodeByteString(await read(subjectInputPacketPath)),
        );
      } catch (cause) {
        if (!isNotExist(cause)) throw cause;
      }
      const staged =
        mode === "cycle"
          ? new Set(
              bankArtifactDeclarations(bank, scenario)?.map((d) => d.source),
            )
          : undefined;
      return unsuppliedReads(
        decodeByteString(bank),
        scenario,
        input,
        staged,
        mode === "standalone" ? await readPacketGuidance(root) : undefined,
      ).map((finding) => describeUnsuppliedRead(scenario, finding));
    } finally {
      await root.close();
    }
  } catch {
    return [];
  }
}
