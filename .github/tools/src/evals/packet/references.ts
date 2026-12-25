import { decodeByteString } from "../encoding/byte-string.ts";
import { quoteDiagnostic } from "../encoding/text.ts";
import { FenceContainer } from "../fence/container.ts";
import { recordPath } from "../record/evalrecord.ts";
import { portablePath } from "../storage/paths.ts";
import { clean, dir, isInsideRepo, join } from "./slash-path.ts";
import type { PacketTarget } from "./target.ts";

// RE2 whitespace is ASCII-only; JavaScript's \s would exclude valid NBSP paths.
const backtickPath =
  /`((?:skills|\.github\/evals|evals|\.claude)\/[^`\t\n\f\r ]+?\.md|references\/[^`\t\n\f\r ]+?\.md)`/g;
// The controlled form is broader so validation can reject what discovery ignores.
const backtickCandidate =
  /`((?:skills|\.github\/evals|evals|references|\.claude)[/\\][^`]+)`/g;
const documentationSlot =
  /<(?:[a-z][a-z0-9]*(?:-[a-z0-9]+)*|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*)>|\{(?:[a-z][a-z0-9]*(?:-[a-z0-9]+)*|[A-Z][A-Z0-9]*(?:[-_][A-Z0-9]+)*)\}/g;

/** Recognizes portable documentation slots without changing ordinary reference handling. */
export function documentationTemplate(base: string, ref: string): boolean {
  const concrete = ref.replace(documentationSlot, "template");
  if (
    concrete === ref ||
    clean(concrete) !== concrete ||
    /[ \\:\t\r\n]/.test(concrete) ||
    concrete.startsWith("/")
  )
    return false;
  const resolved = join(base, concrete);
  try {
    portablePacketPath(resolved);
  } catch {
    return false;
  }
  return !resolved.startsWith("_eval/");
}

function isAsciiSpace(code: number): boolean {
  return (
    code === 0x20 ||
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0c ||
    code === 0x0d
  );
}

/** Extracts Markdown destinations in linear time without regex backtracking. */
export function markdownLinkTargets(text: string): string[] {
  const targets: string[] = [];
  const len = text.length;
  let pos = 0;
  while (pos < len) {
    const start = text.indexOf("](", pos);
    if (start < 0) break;
    const i = start + 2;
    if (i >= len) break;
    const first = text.charCodeAt(i);
    if (first === 0x29 || isAsciiSpace(first)) {
      pos = i + 1;
      continue;
    }
    let j = i + 1;
    while (j < len) {
      const code = text.charCodeAt(j);
      if (code === 0x29 || code === 0x23 || isAsciiSpace(code)) break;
      j++;
    }
    if (j >= len) break;
    const stop = text.charCodeAt(j);
    if (stop === 0x29) {
      targets.push(text.slice(i, j));
      pos = j + 1;
    } else if (stop === 0x23) {
      const close = text.indexOf(")", j + 1);
      if (close < 0) break;
      targets.push(text.slice(i, j));
      pos = close + 1;
    } else {
      pos = j + 1;
    }
  }
  return targets;
}

/** Checks the shared portable packet path contract without wrapping its error. */
export function portablePacketPath(p: string): void {
  portablePath(p);
}

function hasFenceMarker(text: string): boolean {
  return text.includes("```") || text.includes("~~~");
}

/** Blanks fenced lines, preserving line count and every unfenced byte. */
export function unfenced(text: string): string {
  if (!hasFenceMarker(text)) return text;
  const fence = new FenceContainer();
  const lines = text.split("\n");
  let changed = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const stripped = line.endsWith("\r") ? line.replace(/\r+$/, "") : line;
    if (fence.step(stripped)) {
      lines[i] = "";
      changed = true;
    }
  }
  return changed ? lines.join("\n") : text;
}

/** The raw reference facts of one unfenced guidance text, each list in document order with duplicates. */
export interface GuidanceScan {
  links: string[];
  backtickPaths: string[];
  backtickCandidates: string[];
}

function scanUnfenced(text: string): GuidanceScan {
  const hasBacktick = text.includes("`");
  return {
    links: markdownLinkTargets(text),
    backtickPaths: hasBacktick
      ? Array.from(text.matchAll(backtickPath), (m) => m[1]!)
      : [],
    backtickCandidates: hasBacktick
      ? Array.from(text.matchAll(backtickCandidate), (m) => m[1]!)
      : [],
  };
}

/** Unfences `passes` times, since two passes can differ from one, and collects links and both backtick forms unfiltered. */
export function scanGuidance(text: string, passes: 1 | 2 = 1): GuidanceScan {
  for (let pass = 0; pass < passes; pass++) {
    const next = unfenced(text);
    if (next === text) break;
    text = next;
  }
  return scanUnfenced(text);
}

/** Lists Markdown links, then backticked paths, retaining each pass's order and duplicates. */
export function references(rel: string, text: string): string[] {
  return resolveReferences(rel, scanGuidance(text));
}

/**
 * If `rel` is a non-target-owned skill entrypoint (`skills/<name>/SKILL.md`),
 * returns its local references directory prefix (`skills/<name>/references/`).
 * Packet closure uses this at the depth boundary (`depth >= 2`) so a shared
 * skill index reached through an intermediate contract (for example
 * `skill -> contract -> skills/principles/SKILL.md`) still stages the local
 * reference leaves it indexes without recursing further or pulling in unrelated
 * skills.
 */
export function sharedSkillReferencePrefix(
  rel: string,
  owned: boolean,
): string | null {
  if (owned) return null;
  const parts = rel.split("/");
  if (
    parts.length === 3 &&
    parts[0] === "skills" &&
    parts[1] !== "" &&
    parts[2] === "SKILL.md"
  ) {
    return `skills/${parts[1]}/references/`;
  }
  return null;
}

/** Applies discovery filtering to a scan: links first, then discovery backtick paths. */
export function resolveReferences(rel: string, scan: GuidanceScan): string[] {
  const base = dir(rel);
  const refs: string[] = [];
  for (const link of scan.links) {
    if (documentationTemplate(base, link)) continue;
    if (
      link.includes("\\") ||
      link.startsWith("http://") ||
      link.startsWith("https://") ||
      link.startsWith("/") ||
      link.startsWith("#")
    )
      continue;
    const joined = clean(join(base, link));
    if (isInsideRepo(joined)) refs.push(joined);
  }
  for (let name of scan.backtickPaths) {
    const relative = name.startsWith("references/");
    if (documentationTemplate(relative ? base : ".", name)) continue;
    if (name.includes("\\")) continue;
    if (relative) name = join(base, name);
    name = clean(name);
    if (isInsideRepo(name)) refs.push(name);
  }
  return refs;
}

function configurationReferences(rel: string, bytes: Uint8Array): string[] {
  const guidance = decodeByteString(bytes);
  // Refusals check the text unfenced once; following unfences twice, which can differ.
  const once = unfenced(guidance);
  const checked = scanUnfenced(once);
  const base = dir(rel);
  for (const link of checked.links) {
    if (documentationTemplate(base, link)) continue;
    if (
      link.startsWith("https://") ||
      link.startsWith("http://") ||
      link.startsWith("#")
    )
      continue;
    if (link.startsWith("/") || /[\\:]/.test(link))
      throw new Error(`unsafe guidance reference ${quoteDiagnostic(link)}`);
    portablePacketPath(clean(join(base, link)));
  }
  for (const candidate of checked.backtickCandidates) {
    if (/[\\:]/.test(candidate))
      throw new Error(
        `unsafe guidance reference ${quoteDiagnostic(candidate)}`,
      );
  }
  if (checked.links.length === 0 && checked.backtickPaths.length === 0)
    return [];
  const twice = unfenced(once);
  return resolveReferences(rel, twice === once ? checked : scanUnfenced(twice));
}

function isExcludedGuidancePath(rel: string): boolean {
  const lower = rel.toLowerCase();
  return (
    lower === recordPath ||
    lower === "evals/skills.yaml" ||
    /^(?:(?:\.github\/)?evals\/)?fixtures(?:\/|$)/i.test(rel) ||
    rel.split("/").some((part) => part.toLowerCase() === ".git")
  );
}

/**
 * Visits guidance breadth first, once per exact path. Readers call expand
 * with the captured bytes before advancing, or skip absent destinations.
 */
export function* configurationGuidance(
  subject: PacketTarget,
  limit: number,
  configuration: string,
) {
  if (configuration === "without_skill") return;
  const queue = [{ rel: subject.asset, depth: 0 }];
  if (subject.owns(subject.runner))
    queue.push({ rel: subject.runner, depth: 0 });
  const seen = new Set<string>();
  for (const { rel, depth } of queue) {
    if (seen.has(rel)) continue;
    seen.add(rel);
    portablePacketPath(rel);
    if (rel.startsWith("_eval/"))
      throw new Error("guidance references reserved harness namespace");
    if (isExcludedGuidancePath(rel)) continue;
    const owned = subject.owns(rel);
    yield {
      rel,
      owned,
      expand(bytes: Uint8Array) {
        // At the boundary only a shared skill index may add local terminal leaves.
        const prefix =
          depth === limit && limit >= 2
            ? sharedSkillReferencePrefix(rel, owned)
            : null;
        if ((depth < limit || prefix !== null) && rel.endsWith(".md")) {
          for (const next of configurationReferences(rel, bytes)) {
            if (prefix === null || next.startsWith(prefix))
              queue.push({ rel: next, depth: depth + 1 });
          }
        }
      },
    };
  }
}
