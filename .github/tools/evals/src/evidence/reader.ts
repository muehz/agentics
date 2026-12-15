import { encodeByteString } from "../encoding/byte-string.ts";
import { portablePath } from "../storage/paths.ts";
import { readFileBounded, type RootedOpener } from "../storage/read.ts";
import { validateStoredArtifacts } from "./artifacts.ts";
import type { Binding, Case, Transcript } from "./bindings.ts";
import { decodeCase, digest, strictJSON } from "./validate.ts";

/** Passive inputs and transcript retained for regrading an observation. */
export interface Retained {
  case: Case;
  transcript: Transcript;
  inputs: Buffer;
}

/** Reads bounded, digest-bound evidence while borrowing the caller's root. */
export async function readObservationEvidence(
  root: RootedOpener,
  provider: string,
  binding: Binding,
  maxBytes: number,
  validAsset: ((asset: string) => boolean) | null,
): Promise<Retained> {
  portablePath(provider);
  const read = async (name: string, expected: string, label: string) => {
    const bytes = await readFileBounded(root, name, maxBytes);
    if (digest(bytes) !== expected)
      throw new Error(`observation ${label} digest mismatch`);
    return bytes;
  };
  await read("observation.rubric.md", binding.rubric_sha256, "rubric");
  const c = await read("observation.case.json", binding.case_sha256, "case");
  const bank = await read("observation.bank.md", binding.bank_sha256, "bank");
  const decoded = decodeCase(c, bank, validAsset);
  const bytes = await read(
    provider + ".transcript.json",
    binding.transcript_sha256,
    "transcript",
  );
  const transcript = strictJSON(bytes, "Transcript");
  if (transcript.case_sha256 !== binding.case_sha256)
    throw new Error("observation transcript case binding mismatch");
  const inputs = await readFileBounded(
    root,
    "observation.inputs.json",
    maxBytes,
  );
  if (
    digest(inputs) !== binding.inputs_sha256 ||
    transcript.inputs_sha256 !== binding.inputs_sha256
  )
    throw new Error("observation inputs digest mismatch");
  await validateStoredArtifacts(root, decoded, transcript, inputs);
  for (const [i, turn] of (transcript.turns ?? []).entries()) {
    const raw = await readFileBounded(
      root,
      `${provider}.turn-${String(i + 1).padStart(3, "0")}.stdout`,
      maxBytes,
    );
    if (!raw.equals(encodeByteString(turn.raw_output)))
      throw new Error(`observation raw transcript mismatch at turn ${i + 1}`);
  }
  return { case: decoded, transcript, inputs };
}
