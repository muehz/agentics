import { AssetKind } from "../results/kind.ts";
import { criteriaForAsset } from "../results/scorecard.ts";
import { targetForAsset, validateName } from "../packet/target.ts";
import { renderSecrets } from "../provider/environment.ts";
import { extractProviderOutput } from "../provider/response-core.ts";
import { redactSecrets } from "../provider/redaction.ts";
import type { Reader } from "../runs/reader.ts";
import {
  inspectRetainedPacket,
  validateRetainedPacket,
} from "../runs/retained-packet.ts";

/**
 * Supplies the hooks the retained-run readers consume. Every asset is a skill,
 * so the kind resolver ignores its argument and the asset must name
 * `skills/<name>/SKILL.md` for a safe `<name>`.
 */
export const retainedRunReader: Reader = {
  assetIdentity(asset) {
    const target = targetForAsset(asset);
    return { kind: target.kind, name: target.name };
  },
  validateName,
  inspectPacket: inspectRetainedPacket,
  validatePacket: validateRetainedPacket,
  validAsset: (asset) => asset.endsWith("/SKILL.md"),
  kindForAsset: () => AssetKind.Skill,
  extractOutput: extractProviderOutput,
};

/**
 * Names the criteria an aggregate prints for an asset, or null when the asset
 * is not a supported target. A bare suffix match is not enough here: the
 * rubric is only meaningful for an asset the packet owner recognizes.
 */
export function rubricForAsset(asset: string): readonly string[] | null {
  try {
    targetForAsset(asset);
  } catch {
    return null;
  }
  return criteriaForAsset(retainedRunReader.kindForAsset(asset));
}

/**
 * Masks the secrets of the current environment in rendered output. The
 * environment is read on every call because a report is rendered long after
 * this module loads, and a credential exported since must still be hidden.
 */
export function redactRendered(rendered: Uint8Array): Buffer {
  return redactSecrets(rendered, renderSecrets()).data;
}
