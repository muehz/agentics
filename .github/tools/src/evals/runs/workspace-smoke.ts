import { hash } from "node:crypto";
import { decodeValues } from "../evidence/json-stream.ts";
import { validateName } from "../packet/target.ts";
import { workspaceBankSource } from "../packet/workspace-bank.ts";
import { ErrNotExist } from "../platform/fs-error.ts";
import type { Root } from "../storage/root.ts";
import {
  MaxEvidenceBytes,
  readInputBounded,
  validateAggregateSelection,
} from "./reader.ts";

export const WorkspaceSmokeFile = "workspace-smoke.json";

export function validateWorkspaceSelection(
  skill: string,
  scenario: string,
): void {
  validateName(skill);
  validateAggregateSelection([skill], null);
  try {
    validateName(scenario);
    validateAggregateSelection([scenario], null);
  } catch (cause) {
    throw new Error("unsafe workspace scenario identifier", { cause });
  }
  if (scenario.toLowerCase() === "packets")
    throw new Error("reserved workspace scenario packets");
}

interface SmokeInputs {
  skill: string;
  scenario: string;
  providers: readonly string[];
  bank_sha256: string;
  prompt_sha256: string;
}

export interface WorkspaceSmoke extends SmokeInputs {
  version: 1;
  kind: "workspace-smoke";
  bank: string;
}

export function workspaceSha256(bytes: Uint8Array): string {
  return hash("sha256", bytes);
}

function smokeRecord(input: SmokeInputs): WorkspaceSmoke {
  const { skill, scenario, providers, bank_sha256, prompt_sha256 } = input;
  validateWorkspaceSelection(skill, scenario);
  for (const key of ["bank_sha256", "prompt_sha256"] as const) {
    if (!/^[a-f0-9]{64}$/.test(input[key])) throw new Error(`invalid ${key}`);
  }
  // A report may inspect a run from another host with a different provider policy.
  const order = ["claude", "codex"];
  if (providers.length === 0)
    throw new Error("missing workspace subject providers");
  let previous = -1;
  for (const provider of providers) {
    const index = order.indexOf(provider);
    if (index <= previous)
      throw new Error("invalid workspace subject provider or order");
    previous = index;
  }
  return {
    version: 1,
    kind: "workspace-smoke",
    skill,
    scenario,
    providers,
    bank: workspaceBankSource(skill),
    bank_sha256,
    prompt_sha256,
  };
}

export function encodeWorkspaceSmoke(input: SmokeInputs): Buffer {
  return Buffer.from(JSON.stringify(smokeRecord(input), null, 2) + "\n");
}

export function decodeWorkspaceSmoke(bytes: Uint8Array): WorkspaceSmoke {
  try {
    const text = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes);
    const [value, trailing] = decodeValues(text);
    if (!value?.members || trailing)
      throw new Error("expected one JSON object");
    const fields = new Map(value.members);
    if (fields.size !== value.members.length) throw new Error("duplicate key");
    if (
      fields.get("version")?.raw !== "1" ||
      fields.get("kind")?.value !== "workspace-smoke"
    )
      throw new Error("invalid version or kind");
    const stringField = (key: string) => {
      const field = fields.get(key)?.value;
      if (typeof field !== "string")
        throw new Error(`expected string for ${key}`);
      return field;
    };
    const providers = fields.get("providers")?.elements?.map(({ value }) => {
      if (typeof value !== "string") throw new Error("invalid provider");
      return value;
    });
    if (!providers) throw new Error("expected providers array");
    const record = smokeRecord({
      skill: stringField("skill"),
      scenario: stringField("scenario"),
      providers,
      bank_sha256: stringField("bank_sha256"),
      prompt_sha256: stringField("prompt_sha256"),
    });
    if (stringField("bank") !== record.bank)
      throw new Error("bank does not match skill");
    if (fields.size !== Object.keys(record).length)
      throw new Error("unexpected field");
    return record;
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`invalid ${WorkspaceSmokeFile}: ${detail}`, { cause });
  }
}

/** Only an absent directory entry permits historical discovery. */
export async function readWorkspaceSmoke(
  root: Root,
): Promise<WorkspaceSmoke | null> {
  let bytes: Buffer;
  try {
    bytes = await readInputBounded(root, WorkspaceSmokeFile, MaxEvidenceBytes);
  } catch (error) {
    // Missing at enumeration is distinct from an error opening a listed record.
    if (error instanceof Error && error.cause === ErrNotExist) return null;
    throw error;
  }
  return decodeWorkspaceSmoke(bytes);
}
