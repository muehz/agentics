import { TextDecoder } from "node:util";
import type { JsonValue } from "../evidence/json-stream.ts";
import { parseJsonStream } from "./response-core.ts";

/** Returns the vendor-reported model for display, never attribution or pin proof. */
export function resolvedModel(
  lane: string,
  raw: Uint8Array,
): string | undefined {
  if (lane === "agy") return agyModels(raw)[0];
  if (lane !== "claude") return undefined;
  try {
    // Preserve a BOM so JSON.parse rejects it rather than silently stripping it.
    const text = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(raw);
    const envelope: unknown = JSON.parse(text);
    if (
      !isRecord(envelope) ||
      envelope.type !== "result" ||
      !isRecord(envelope.modelUsage)
    ) {
      return undefined;
    }
    const usage = envelope.modelUsage;
    const model = Object.keys(usage)[0];
    if (model === undefined || !isRecord(usage[model])) return undefined;
    return model;
  } catch {
    return undefined;
  }
}

/** What one retained output says about the vendor that wrote it. */
export interface VendorReport {
  /** Every distinct model named, in output order. Empty when none is. */
  readonly models: readonly string[];
  /** Every distinct CLI version named, in output order. */
  readonly versions: readonly string[];
}

/**
 * Collects every model and CLI version the vendor's own events name. Unlike the
 * display value above, one result with several model keys reports all of them:
 * the first key is often an internal helper model. Requested models and answer
 * text never count, and a lane whose output names neither reports nothing.
 *
 * Copilot names the model that made each tool call or message in that event's
 * `data.model`. The model its session events name is only the selected one.
 */
export function vendorReport(lane: string, raw: Uint8Array): VendorReport {
  const models = new Set<string>();
  const versions = new Set<string>();
  const version = (value: JsonValue | undefined) => {
    if (typeof value?.value === "string" && versionToken.test(value.value))
      versions.add(value.value);
  };
  if (lane === "agy") for (const model of agyModels(raw)) models.add(model);
  if (lane === "claude" || lane === "copilot")
    for (const event of parseJsonStream(raw).values) {
      const type = member(event, "type")?.value;
      if (lane === "copilot") {
        const data = member(event, "data");
        if (type === "session.start") version(member(data, "copilotVersion"));
        else if (
          type === "tool.execution_start" ||
          type === "tool.execution_complete" ||
          type === "assistant.message"
        ) {
          const model = member(data, "model")?.value;
          if (typeof model === "string" && model.trim() !== "")
            models.add(model);
        }
      } else if (type === "system") {
        if (member(event, "subtype")?.value === "init")
          version(member(event, "claude_code_version"));
      } else if (type === "result") {
        for (const [model, usage] of member(event, "modelUsage")?.members ?? [])
          if (usage.kind === "object" && model.trim() !== "") models.add(model);
      }
    }
  return { models: [...models], versions: [...versions] };
}

/** A version is one short token, so no other output can be recorded as one. */
const versionToken = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/;

function member(
  value: JsonValue | undefined,
  name: string,
): JsonValue | undefined {
  return value?.members?.find(([key]) => key === name)?.[1];
}

/** Reads the models agy's own init events name, skipping lines that are not JSON. */
function agyModels(raw: Uint8Array): string[] {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      raw,
    );
  } catch {
    return [];
  }
  const models: string[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (
      isRecord(parsed) &&
      parsed.event === "init" &&
      isRecord(parsed.init) &&
      typeof parsed.init.model === "string" &&
      parsed.init.model.trim() !== ""
    )
      models.push(parsed.init.model);
  }
  return models;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
