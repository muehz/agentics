import { TextDecoder } from "node:util";

/** Returns the vendor-reported model for display, never attribution or pin proof. */
export function resolvedModel(
  lane: string,
  raw: Uint8Array,
): string | undefined {
  if (lane === "agy") {
    try {
      const text = new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: true,
      }).decode(raw);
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
        ) {
          return parsed.init.model;
        }
      }
      return undefined;
    } catch {
      return undefined;
    }
  }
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
