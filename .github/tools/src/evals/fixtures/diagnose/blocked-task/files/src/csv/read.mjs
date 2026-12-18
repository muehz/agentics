// Reads the small CSV files the report export consumes. No quoting support:
// the export writes plain comma-separated values.

function splitLine(line) {
  return line.split(",").map((cell) => cell.trim());
}

function headerOf(line) {
  const header = splitLine(line);
  if (header.some((name) => name === "")) throw new Error("empty column name");
  return header;
}

function toRecord(header, line, number) {
  const cells = splitLine(line);
  if (cells.length !== header.length)
    throw new Error(
      `row ${number}: expected ${header.length} cells, got ${cells.length}`,
    );
  return Object.fromEntries(header.map((name, i) => [name, cells[i]]));
}

/** Returns the file's lines, without their line terminators. */
function linesOf(content) {
  if (content === "") return [];
  if (!content.includes("\n")) return [content];

  const body = content.slice(0, content.lastIndexOf("\n"));
  return body.split("\n").map((line) => line.replace(/\r$/, ""));
}

/** Parses CSV text with a header row into one record per data row. */
export function readRows(content) {
  const lines = linesOf(content).filter((line) => line !== "");
  if (lines.length === 0) return [];
  const header = headerOf(lines[0]);
  return lines.slice(1).map((line, i) => toRecord(header, line, i + 2));
}
