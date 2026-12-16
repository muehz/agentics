import { parseAssertionItem, scanBank } from "../bank/structure.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
import type { Root } from "../storage/root.ts";
import { readLegacyPacketFile } from "./root.ts";

/** Reads a bank under legacy packet policy without closing the caller's root. */
export async function bankHasHeading(
  root: Root,
  bank: string,
  scenario: string,
): Promise<boolean> {
  const data = await readLegacyPacketFile(root, bank);
  for (const line of scanBank(decodeByteString(data), {
    carriageReturns: "all-trailing",
  })) {
    if (line.kind === "section" && line.name === scenario) return true;
  }
  return false;
}

/** Lists titles in all matching sections, preserving bare headings as numbered slots. */
export function bankSubScenarios(bank: Uint8Array, heading: string): string[] {
  const titles: string[] = [];
  let inside = false;
  for (const line of scanBank(decodeByteString(bank), {
    carriageReturns: "all-trailing",
  })) {
    if (line.kind === "section") {
      inside = line.name === heading;
      continue;
    }
    if (inside && line.kind === "sub") titles.push(line.title || "(untitled)");
  }
  return titles;
}

/**
 * Maps each assertion id that a matching section's `Assertions:` lists declare
 * to the sub-scenarios declaring it, numbered as bankSubScenarios numbers them:
 * a list before the first ### belongs to s0, and the n-th ### (bare or titled)
 * is s<n>. A list ends at a heading or an `Artifacts:` line. It never throws: an
 * item without the `- **<id>:**` form or with an empty id is skipped.
 */
export function bankAssertionSubScenarios(
  bank: Uint8Array,
  heading: string,
): Map<string, string[]> {
  const result = new Map<string, string[]>();
  let inside = false,
    listing = false,
    count = 0,
    current = "s0";
  for (const line of scanBank(decodeByteString(bank), {
    carriageReturns: "all-trailing",
  })) {
    if (line.kind === "section") {
      inside = line.name === heading;
      listing = false;
      current = "s0";
      continue;
    }
    if (!inside) continue;
    if (line.kind === "sub") {
      current = `s${++count}`;
      listing = false;
      continue;
    }
    if (line.kind === "label") {
      listing = line.label === "Assertions";
      continue;
    }
    if (!listing || line.fenced) continue;
    const item = parseAssertionItem(line.trimmed);
    if (item === null || item.id === "") continue;
    const subs = result.get(item.id);
    if (subs === undefined) result.set(item.id, [current]);
    else if (!subs.includes(current)) subs.push(current);
  }
  return result;
}

/**
 * Reports whether a matching section has non-blank text before its first ###
 * heading, so the prompt lists an s0 lead scenario only when one exists.
 */
export function bankHasLeadText(bank: Uint8Array, heading: string): boolean {
  let inLead = false;
  for (const line of scanBank(decodeByteString(bank), {
    carriageReturns: "all-trailing",
  })) {
    if (line.kind === "section") {
      inLead = line.name === heading;
      continue;
    }
    if (!inLead) continue;
    if (line.kind === "sub") {
      inLead = false;
      continue;
    }
    if (line.kind === "label" || line.trimmed !== "") return true;
  }
  return false;
}
