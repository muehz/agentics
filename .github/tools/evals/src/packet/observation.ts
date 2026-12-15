import type { Root } from "../storage/root.ts";
import { toLower } from "../encoding/text.ts";
import { readConfigurationInputBounded } from "./controlled-input.ts";
import { dir } from "./slash-path.ts";
import { targetForAsset, type PacketTarget } from "./target.ts";

/** Selects the files delivered to an observation subject. */
export interface ObservationInputRequest {
  asset: string;
  configuration: string;
  files: readonly string[];
  maxBytes: number;
}

/** Captured subject inputs, keyed by the original requested name. */
export interface ObservationInputs {
  files: Map<string, Buffer>;
}

/** Identifies assets accepted by observation case decoding. */
export function validObservationAsset(asset: string): boolean {
  return asset.endsWith("/SKILL.md");
}

/** Filters absent target guidance and captures controlled inputs over a borrowed root. */
export async function selectObservationInputs(
  root: Root,
  request: ObservationInputRequest,
): Promise<ObservationInputs> {
  const files = new Map<string, Buffer>();
  let target: PacketTarget | undefined;
  try {
    target = targetForAsset(request.asset);
  } catch {
    // Unsupported assets still exclude their cleaned directory in an absence control.
  }
  const assetDir = toLower(dir(request.asset) + "/");
  for (const name of request.files) {
    const owned = target
      ? target.owns(name)
      : toLower(name).startsWith(assetDir);
    if (request.configuration === "without_skill" && owned) continue;
    try {
      files.set(
        name,
        await readConfigurationInputBounded(root, name, request.maxBytes),
      );
    } catch (cause) {
      throw new Error(
        `subject input ${name}: ${cause instanceof Error ? cause.message : String(cause)}`,
        { cause },
      );
    }
  }
  if (request.configuration !== "without_skill" && !files.has(request.asset))
    throw new Error("subject input must include target asset");
  return { files };
}
