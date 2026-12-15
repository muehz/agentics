import { FailureKind } from "../runs/failure.ts";
import { CoverageError } from "./coverage.ts";
import { footerPrefix, headerPrefix } from "./paging.ts";

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isPageNumber = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 1;

const lines = (text: string): string[] =>
  text.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));

function parse(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/** Each distinct page an `ok` read served, in log order. */
function servedPages(
  logText: string,
): { path: string; page: number; pages: number }[] {
  const seen = new Set<string>();
  const served: { path: string; page: number; pages: number }[] = [];
  for (const line of lines(logText)) {
    const r = parse(line);
    if (
      !isRecord(r) ||
      r["tool"] !== "read_packet_file" ||
      r["ok"] !== true ||
      typeof r["path"] !== "string" ||
      !isPageNumber(r["page"]) ||
      !isPageNumber(r["pages"])
    )
      continue;
    const key = JSON.stringify([r["path"], r["page"], r["pages"]]);
    if (seen.has(key)) continue;
    seen.add(key);
    served.push({ path: r["path"], page: r["page"], pages: r["pages"] });
  }
  return served;
}

/**
 * The text of every completed tool result in a provider's JSON stream:
 * - Copilot: `type === "tool.execution_complete"` -> `data.result.content`
 * - Antigravity (`agy`): `event === "step_update"` with `step_update.step_type === "tool"` and `state === "DONE"` -> `step_update.tool_info.output`
 * Lines that are not JSON, and other events, are skipped.
 */
function shownResults(lane: string, stdout: string): string[][] {
  const shown: string[][] = [];
  for (const line of lines(stdout)) {
    const event = parse(line);
    if (!isRecord(event)) continue;
    if (lane === "agy") {
      if (event["event"] !== "step_update") continue;
      const update = event["step_update"];
      if (
        !isRecord(update) ||
        update["step_type"] !== "tool" ||
        update["state"] !== "DONE"
      )
        continue;
      const info = update["tool_info"];
      const output = isRecord(info) ? info["output"] : undefined;
      if (typeof output === "string") shown.push(lines(output));
      continue;
    }
    if (event["type"] !== "tool.execution_complete") continue;
    const data = event["data"];
    const result = isRecord(data) ? data["result"] : undefined;
    const content = isRecord(result) ? result["content"] : undefined;
    if (typeof content === "string") shown.push(lines(content));
  }
  return shown;
}

/**
 * Checks that the provider showed its model every page the reader served:
 * for each distinct served page, one tool result must hold a line starting
 * with the page's header prefix and a line matching its footer prefix
 * (either exact or followed by a space, e.g. an incomplete-read warning). A
 * result the provider spilled to a file and previewed lacks the footer. Throws
 * an `incomplete_read` CoverageError naming the first page, in log order, that
 * no result shows whole. Copilot and Antigravity streams expose what the model saw.
 */
export function checkDelivery(
  lane: string,
  logText: string,
  stdout: string,
): void {
  const shown = shownResults(lane, stdout);
  for (const { path, page, pages } of servedPages(logText)) {
    const head = headerPrefix(path, page, pages);
    const foot = footerPrefix(page, pages);
    const whole = shown.some(
      (result) =>
        result.some((l) => l.startsWith(head)) &&
        result.some((l) => l === foot || l.startsWith(`${foot} `)),
    );
    if (!whole)
      throw new CoverageError(
        FailureKind.IncompleteRead,
        `${lane} was not shown ${path} page ${page} of ${pages} in full`,
      );
  }
}
