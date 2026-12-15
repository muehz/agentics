import type { FleetLane, FleetResults } from "./fleet-results.ts";

// Insert whitespace markup only after escaping user-supplied labels.
function preserveWhitespace(escaped: string): string {
  return escaped
    .replace(/ {2,}/g, (spaces) => "&nbsp;".repeat(spaces.length))
    .replaceAll("\t", "<kbd>⇥</kbd>")
    .replace(/\r\n?|\n/g, "<br>");
}

function htmlLabel(value: string | number): string {
  const escaped = String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return preserveWhitespace(escaped);
}

// Entity references keep Markdown punctuation out of link, emphasis and table syntax.
function markdownLabel(value: string | number): string {
  const escaped = String(value).replace(
    /[^a-z0-9 .\t\r\n\u0080-\uFFFF-]|(?<=www)\./gi,
    (char) => {
      if (char === "&" || char === "<" || char === ">") return htmlLabel(char);
      return `&#${char.charCodeAt(0)};`;
    },
  );
  return preserveWhitespace(escaped);
}

function laneTables(lane: FleetLane, roster: string[]) {
  return [
    {
      title: "Ranked collisions",
      headers: ["Expected", "Selected", "Attempts"],
      rows: lane.collisions.map((pair) => [
        pair.expected,
        pair.selected,
        pair.count,
      ]),
    },
    {
      title: "Positive selections",
      headers: ["Expected", ...roster, "NONE"],
      rows: lane.rows.map((row) => [row.skill, ...row.selections]),
    },
    {
      title: "Negatives and failures",
      headers: [
        "Bank",
        "False positives",
        "Correct negatives",
        "Positive failures",
        "Negative failures",
      ],
      rows: lane.rows.map((row) => [
        row.skill,
        row.falsePositives,
        row.correctNegatives,
        row.positiveFailures,
        row.negativeFailures,
      ]),
    },
  ];
}

function overview(report: FleetResults, label: (value: string) => string) {
  const attempts = report.lanes.reduce((sum, lane) => sum + lane.attempts, 0);
  return [
    report.split === "holdout"
      ? "holdout · Final evaluation only"
      : report.split,
    `${report.cancelled ? "Cancelled · " : ""}${report.complete ? "Complete" : "Incomplete"} · ${attempts} of ${report.expectedAttempts} attempts recorded`,
    `${report.banks.length} of ${report.roster.length} ${report.roster.length === 1 ? "bank" : "banks"} available`,
    `Missing banks (${report.missingBanks.length}) · ${report.missingBanks.map(label).join(", ") || "none"}`,
  ];
}

function collisionCount(lane: FleetLane): number {
  return lane.collisions.reduce((sum, pair) => sum + pair.count, 0);
}

function laneSummary(lane: FleetLane): string {
  const collisions = collisionCount(lane);
  return [
    `${lane.attempts} of ${lane.expectedAttempts} attempts recorded`,
    `${lane.failures} ${lane.failures === 1 ? "failure" : "failures"}`,
    `${collisions} ${collisions === 1 ? "collision" : "collisions"}`,
  ].join(" · ");
}

export function renderFleetMarkdown(report: FleetResults): string {
  const blocks = [
    "# Fleet trigger report",
    ...overview(report, markdownLabel).map((line) => `**${line}**`),
  ];
  const row = (cells: (string | number)[]) =>
    `| ${cells.map(markdownLabel).join(" | ")} |`;
  for (const lane of report.lanes) {
    blocks.push(
      `## ${markdownLabel(lane.provider)} · ${markdownLabel(lane.requestedModel)}`,
      laneSummary(lane),
    );
    for (const table of laneTables(lane, report.roster)) {
      blocks.push(
        `### ${table.title}`,
        table.rows.length === 0
          ? "No collisions recorded."
          : [
              row(table.headers),
              row(table.headers.map(() => "---")),
              ...table.rows.map(row),
            ].join("\n"),
      );
    }
  }
  return blocks.join("\n\n") + "\n";
}

const styles = `
  body { margin: 0; color: #173145; background: #f3f6f9; font: 1rem/1.5 system-ui, sans-serif; }
  main { max-width: 72rem; margin: auto; padding: clamp(1rem, 4vw, 3rem); overflow-wrap: anywhere; }
  header { background: #123047; color: white; border-top: .3rem solid #32baac; }
  header, section { padding: clamp(1rem, 3vw, 2rem); border-radius: .75rem; }
  section { background: white; border: 1px solid #d8e1ea; margin-top: 1.5rem; }
  h1, h2, p { margin: 0; }
  header p:first-of-type, h2 { font-weight: 700; }
  header p:first-of-type { color: #74e7d5; }
  p + p { margin-top: .4rem; }
  h3 { font-size: 1rem; margin: 1.5rem 0 .5rem; color: #05635c; }
  kbd { border: 1px solid currentColor; border-radius: .2em; padding: 0 .2em; font-size: .9em; }
  .scroll { overflow-x: auto; }
  table { border-spacing: 0; width: 100%; text-align: left; font-variant-numeric: tabular-nums; }
  th, td { padding: .55rem .8rem; border-bottom: 1px solid #d8e1ea; min-width: 4rem; }
  th { position: sticky; left: 0; background: #f5f8fa; }
  thead th { position: static; background: #e5eff5; }
  thead th:first-child { position: sticky; }
  tbody tr:hover > * { background: #e9f8f5; }
`;

export function renderFleetHtml(report: FleetResults): string {
  const parts = [
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Fleet trigger report</title>
<style>${styles}</style>
</head>
<body><main>
<header><h1>Fleet trigger report</h1>`,
    ...overview(report, htmlLabel).map((line) => `<p>${line}</p>`),
    "</header>",
  ];
  for (const lane of report.lanes) {
    parts.push(
      `<section><h2>${htmlLabel(lane.provider)} · ${htmlLabel(lane.requestedModel)}</h2>`,
      `<p>${laneSummary(lane)}</p>`,
    );
    for (const table of laneTables(lane, report.roster)) {
      parts.push(`<h3>${table.title}</h3>`);
      if (table.rows.length === 0) {
        parts.push("<p>No collisions recorded.</p>");
        continue;
      }
      parts.push(
        `<div class="scroll" role="region" aria-label="${table.title}" tabindex="0"><table>`,
        `<thead><tr>${table.headers.map((label) => `<th scope="col">${htmlLabel(label)}</th>`).join("")}</tr></thead>`,
        "<tbody>",
        ...table.rows.map(
          ([first, ...cells]) =>
            `<tr><th scope="row">${htmlLabel(first!)}</th>${cells.map((value) => `<td>${htmlLabel(value)}</td>`).join("")}</tr>`,
        ),
        "</tbody></table></div>",
      );
    }
    parts.push("</section>");
  }
  return [...parts, "</main></body></html>", ""].join("\n");
}

/** One stdout line per lane, without trailing newlines. */
export function formatFleetSummaries(report: FleetResults): string[] {
  return report.lanes.map((lane) => {
    return (
      `${lane.provider}/${report.split}: banks=${report.banks.length} missing=${report.missingBanks.length}` +
      ` attempts=${lane.attempts} expected=${lane.expectedAttempts}` +
      ` failures=${lane.failures} collisions=${collisionCount(lane)}`
    );
  });
}
