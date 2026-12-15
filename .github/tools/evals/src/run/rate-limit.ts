import { open } from "node:fs/promises";
import { nodeFsPath } from "../platform/fs-path.ts";

// Bounded tail/head sample read from failed provider streams for rate-limit
// classification. Large enough to cover CLI error banners and JSON envelopes
// without buffering multi-megabyte outputs.
const maxInspectBytes = 64 * 1024;

interface RateLimitPattern {
  readonly label: string;
  readonly pattern: RegExp;
}

const rateLimitPatterns: readonly RateLimitPattern[] = [
  { label: "rate limit", pattern: /\brate[_ -]?limit(?:ed|s|ing|_error)?\b/i },
  { label: "too many requests", pattern: /\btoo many requests\b/i },
  {
    label: "HTTP 429",
    pattern:
      /(?:\bhttp(?:\/\d(?:\.\d)?)?\s*429\b|\bstatus(?:[_ -]?code)?\s*[:=]\s*429\b|\berror\s+429\b|\b429\s+too\s+many\b)/i,
  },
  {
    label: "provider overloaded",
    pattern:
      /(?:\boverloaded_error\b|\b(?:api|server|service)\s+(?:is\s+)?(?:temporarily\s+)?overloaded\b|\b529\b.*overloaded)/i,
  },
  {
    label: "concurrency limit",
    pattern: /\bconcurren(?:t|cy)\s+(?:requests?\s+)?limit\b/i,
  },
  {
    label: "quota/usage limit",
    pattern:
      /(?:\binsufficient_quota\b|\bquota\s+exceeded\b|\busage\s+limit\b|\byou(?:'|’)?ve\s+hit\s+your\s+limit\b)/i,
  },
];

/** Classifies text from a failed provider process for rate-limit or overload signals. */
export function matchRateLimitText(text: string): string | null {
  for (const { label, pattern } of rateLimitPatterns) {
    if (pattern.test(text)) return label;
  }
  return null;
}

function matchStdoutDiagnostic(text: string): string | null {
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("{")) {
      let event: Record<string, unknown>;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      const agyResult =
        typeof event.result === "object" && event.result !== null
          ? (event.result as Record<string, unknown>)
          : null;
      if (
        event.is_error !== true &&
        event.type !== "error" &&
        event.type !== "turn.failed" &&
        event.error == null &&
        !(
          event.event === "result" &&
          agyResult !== null &&
          (agyResult.status === "ERROR" || agyResult.error != null)
        )
      )
        continue;
    } else if (
      !/^(?:error\b|api error\b|fatal\b|http\b|429\b|too many requests\b|you(?:'|’)ve hit your limit\b|rate_limit_error\b|overloaded_error\b|insufficient_quota\b)/i.test(
        line,
      )
    ) {
      continue;
    }
    const match = matchRateLimitText(line);
    if (match !== null) return match;
  }
  return null;
}

async function inspectStream(
  path: string,
  match: (text: string) => string | null,
): Promise<string | null> {
  let file;
  try {
    file = await open(nodeFsPath(path), "r");
  } catch {
    return null;
  }
  try {
    const buffer = Buffer.alloc(maxInspectBytes);
    const { bytesRead } = await file.read(buffer, 0, maxInspectBytes, 0);
    const head = match(buffer.subarray(0, bytesRead).toString("utf8"));
    if (head !== null || bytesRead < maxInspectBytes) return head;
    const { size } = await file.stat();
    if (size <= bytesRead) return null;
    const tail = await file.read(
      buffer,
      0,
      maxInspectBytes,
      size - maxInspectBytes,
    );
    return match(buffer.subarray(0, tail.bytesRead).toString("utf8"));
  } catch {
    return null;
  } finally {
    await file.close().catch(() => {});
  }
}

/**
 * Inspects a failed provider attempt's retained stderr and stdout for
 * rate-limit or overload errors. Only call this after a non-zero exit so
 * normal subject output that merely discusses rate limiting is never matched.
 */
export async function detectRateLimit(
  stdoutPath: string,
  stderrPath: string,
): Promise<string | null> {
  return (
    (await inspectStream(stderrPath, matchRateLimitText)) ??
    (await inspectStream(stdoutPath, matchStdoutDiagnostic))
  );
}
