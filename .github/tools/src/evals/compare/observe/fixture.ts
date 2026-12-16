/**
 * The configuration packet and the two cases the observe comparison runs.
 *
 * The comparison digests the cases and the packet. Fixed contents and key
 * order make those digests reproducible.
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const bank = "## happy\n\nAssertions:\n- **A1:** Says the observed answer.\n";
const asset = "skills/x/SKILL.md";
const artifactSource = "fixtures/original.txt";

const packetFiles: Record<string, string> = {
  "_eval/bank.md": bank,
  "_eval/rubric.md": "grade six criteria",
  [asset]: "SUBJECT_GUIDANCE",
  "prompt.md": "BANK_CANARY evaluator only",
  // A CRLF and a multi-byte character, so a capture that is not a byte copy
  // of its source shows up as a mismatch.
  [artifactSource]: "EXACT baseline\r\nα\n",
};

/** The absolute paths `writeObserveFixture` wrote. */
export interface ObserveFixture {
  /** The configuration packet directory, for `observe --packet`. */
  packet: string;
  /** A version-1 case: two turns, one assertion, no artifacts. */
  caseV1: string;
  /** A version-2 case: the same turns plus one declared output on turn 1. */
  caseV2: string;
}

/**
 * Write the observe packet and cases under `root` (created when absent):
 * `root/packet/`, `root/case-v1.json` and `root/case-v2.json`.
 */
export function writeObserveFixture(root: string): ObserveFixture {
  const base = resolve(root);
  const packet = join(base, "packet");
  for (const [name, text] of Object.entries(packetFiles)) {
    const path = join(packet, ...name.split("/"));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  const bankSha256 = createHash("sha256").update(bank).digest("hex");
  const turns = ["First input", "Second input"];
  const assertions = [{ id: "A1", text: "Says the observed answer." }];
  // Field order keeps the recorded byte layout stable.
  const v1 = {
    version: 1,
    asset,
    scenario: "happy",
    bank_sha256: bankSha256,
    files: [asset],
    turns,
    assertions,
  };
  const v2 = {
    artifacts: [
      {
        turn: 1,
        source: artifactSource,
        path: "outputs/baseline.txt",
        assertion_id: "A1",
      },
    ],
    ...v1,
    version: 2,
    files: [asset, artifactSource],
  };
  const caseV1 = join(base, "case-v1.json");
  const caseV2 = join(base, "case-v2.json");
  writeFileSync(caseV1, JSON.stringify(v1));
  writeFileSync(caseV2, JSON.stringify(v2));
  return { packet, caseV1, caseV2 };
}
