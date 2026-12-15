import { nodeFsPath } from "../platform/fs-path.ts";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { dirname, resolve } from "node:path";
import { decodeStruct, decodeValues } from "../evidence/json-stream.ts";
import {
  fromNodeError,
  FilesystemError,
  isNotExist,
} from "../platform/fs-error.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { fields, marshal } from "../encoding/json-write.ts";
import { compareBytes, quoteDiagnostic, trimSpace } from "../encoding/text.ts";
import {
  createWindowsFullPathResolver,
  windowsPathDir,
} from "../platform/windows-full-path.ts";
import {
  windowsLstat,
  WindowsLstatCapabilityError,
  type WindowsLstatInfo,
} from "../platform/windows-lstat.ts";

const windowsFullPath = createWindowsFullPathResolver();

export interface ConfigurationInput {
  path: string;
  role: "skill" | "shared" | "harness" | "bank" | "rubric" | "fixture";
}

export interface ConfigurationIdentity {
  skill: string;
  shared: string;
  harness: string;
  bank: string;
  rubric: string;
  scenario: string;
  fixture: string;
}

/** Hash named bytes with versioned framing and UTF-8 path ordering. */
export function configurationDigest(
  data: ReadonlyMap<string, Uint8Array>,
): string {
  const hash = createHash("sha256").update("agentics-packet-content-v1\0");
  for (const path of [...data.keys()].sort(compareBytes)) {
    const value = data.get(path)!;
    const pathBytes = encodeByteString(path);
    hash.update(`${pathBytes.byteLength}:`);
    hash.update(pathBytes);
    hash.update(`${value.byteLength}:`);
    hash.update(value);
  }
  return `sha256:${hash.digest("hex")}`;
}

function catalogDigest(data: Uint8Array | undefined): string {
  if (!data) return "";
  try {
    const values = decodeValues(decodeByteString(data));
    const first = values.next();
    // The shared decoder accepts streams; context uses json.Unmarshal's one-value contract.
    if (first.done || !values.next().done) return "";
    const context = decodeStruct(first.value, {
      Catalog: "string",
      CatalogDigest: "string",
    });
    return context.Catalog === "go-fleet-v1" ? context.CatalogDigest : "";
  } catch {
    // Discard the whole context when syntax or field validation fails.
    return "";
  }
}

/** Derive role identities, including bank, rubric and marked catalog in the harness. */
export function identifyConfiguration(
  data: ReadonlyMap<string, Uint8Array>,
  inputs: readonly ConfigurationInput[],
  scenario: string,
): ConfigurationIdentity {
  const groups = {
    skill: new Map<string, Uint8Array>(),
    shared: new Map<string, Uint8Array>(),
    harness: new Map<string, Uint8Array>(),
    bank: new Map<string, Uint8Array>(),
    rubric: new Map<string, Uint8Array>(),
    fixture: new Map<string, Uint8Array>(),
  };
  for (const input of inputs)
    groups[input.role].set(input.path, data.get(input.path) ?? Buffer.alloc(0));
  const digest = catalogDigest(data.get("_eval/context.json"));
  if (digest !== "") groups.harness.set("_eval/catalog", Buffer.from(digest));
  for (const role of ["bank", "rubric"] as const) {
    for (const [path, value] of groups[role]) groups.harness.set(path, value);
  }
  return {
    skill: configurationDigest(groups.skill),
    shared: configurationDigest(groups.shared),
    harness: configurationDigest(groups.harness),
    bank: configurationDigest(groups.bank),
    rubric: configurationDigest(groups.rubric),
    scenario: configurationDigest(
      new Map([["scenario", encodeByteString(scenario)]]),
    ),
    fixture: configurationDigest(groups.fixture),
  };
}

/** Validate all roster names before excluding the target, retaining original line bytes. */
export function configurationRoster(roster: string, skill: string): string {
  const rows: string[] = [];
  const seen = new Set<string>();
  for (const line of roster.split("\n")) {
    if (trimSpace(line) === "") {
      rows.push(line);
      continue;
    }
    const match = /^- ([a-z][a-z0-9-]*): ([^\t\n\f\r ][^\n]*)$/.exec(
      line.endsWith("\r") ? line.slice(0, -1) : line,
    );
    if (!match || seen.has(match[1]!))
      throw new Error(`ambiguous sibling roster row ${quoteDiagnostic(line)}`);
    seen.add(match[1]!);
    if (match[1] !== skill) rows.push(line);
  }
  return rows.join("\n");
}

/** Serialize captured catalog text in declared field order with HTML escaping. */
export function mustConfigurationContext(
  roster: string,
  category: { key: string; desc: string },
  catalogDigest = "",
): Buffer {
  const entries: [string, unknown][] = [
    ["Roster", roster],
    [
      "Category",
      fields([
        ["Key", category.key],
        ["Desc", category.desc],
      ]),
    ],
  ];
  if (catalogDigest !== "")
    entries.push(["Catalog", "go-fleet-v1"], ["CatalogDigest", catalogDigest]);
  return Buffer.from(marshal(fields(entries)));
}

/** Refuse observed links and non-directories while permitting missing output roots. */
export function configurationRoot(
  root: string,
  lstat: (path: string) => WindowsLstatInfo = process.platform === "win32"
    ? windowsLstat
    : (path) => fs.lstatSync(nodeFsPath(path)),
): void {
  if (trimSpace(root) === "") throw new Error("empty configuration root");
  const absolute =
    process.platform === "win32" ? windowsFullPath(root) : resolve(root);
  const parent = process.platform === "win32" ? windowsPathDir : dirname;
  for (let current = absolute; ; current = parent(current)) {
    let info: WindowsLstatInfo | undefined;
    try {
      info = lstat(current);
    } catch (error) {
      if (error instanceof WindowsLstatCapabilityError) throw error;
      if (
        process.platform !== "win32" &&
        current.includes("\0") &&
        (error as NodeJS.ErrnoException).code === "ERR_INVALID_ARG_VALUE"
      )
        throw new FilesystemError(
          "lstat",
          current,
          "other",
          "invalid argument",
          {
            cause: error,
          },
        );
      const translated =
        error instanceof FilesystemError
          ? error
          : fromNodeError("lstat", current, error as NodeJS.ErrnoException);
      if (!isNotExist(translated)) throw translated;
    }
    if (info && (info.isSymbolicLink() || !info.isDirectory()))
      throw new Error(`unsafe configuration root ${root}`);
    if (parent(current) === current) break;
  }
}
