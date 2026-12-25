import { posix } from "node:path";
import type { Coverage } from "./lcov.ts";

interface CoberturaCount {
  covered: number;
  valid: number;
}

interface CoberturaMetrics {
  lineCount: CoberturaCount;
  branchCount?: CoberturaCount;
}

export interface CoberturaLine {
  number: number;
  hits: number;
  branchCount?: CoberturaCount;
}

export interface CoberturaMethod extends CoberturaMetrics {
  name: string;
  lines: readonly CoberturaLine[];
}

interface CoberturaClass extends CoberturaMetrics {
  name: string;
  filename: string;
  methods: readonly CoberturaMethod[];
  lines: readonly CoberturaLine[];
}

export interface CoberturaPackage extends CoberturaMetrics {
  name: string;
  classes: CoberturaClass[];
}

export interface CoberturaDocument extends CoberturaMetrics {
  timestamp: number;
  packages: readonly CoberturaPackage[];
}

type CoberturaLayout = "lcov" | "go";

const XML_SPECIAL = /[&"<>]/;
const XML_SPECIAL_APOS = /[&"<>']/;

function escape(value: string, escapeApostrophe: boolean): string {
  if (!(escapeApostrophe ? XML_SPECIAL_APOS : XML_SPECIAL).test(value))
    return value;
  const xml = value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return escapeApostrophe ? xml.replaceAll("'", "&apos;") : xml;
}

const zero: CoberturaCount = { covered: 0, valid: 0 };
const rate = ({ covered, valid }: CoberturaCount) =>
  (valid === 0 ? 0 : covered / valid).toFixed(8);

function rateAttributes(metrics: CoberturaMetrics, decimalBranches: boolean) {
  const branches = metrics.branchCount ?? zero;
  return `line-rate="${rate(metrics.lineCount)}" branch-rate="${decimalBranches ? rate(branches) : "0"}"`;
}

function lineXml({ number, hits, branchCount }: CoberturaLine, lcov: boolean) {
  let branches = "";
  if (lcov) {
    branches =
      branchCount === undefined
        ? ' branch="false"'
        : ` branch="true" condition-coverage="${Math.floor((100 * branchCount.covered) / branchCount.valid)}% (${branchCount.covered}/${branchCount.valid})"`;
  }
  return `<line number="${number}" hits="${hits}"${branches}/>`;
}

function appendClassXml(
  out: string[],
  entry: CoberturaClass,
  lcov: boolean,
  prefix: string,
): void {
  const indent = lcov ? "        " : "      ";
  const child = indent + "  ";
  const lineIndent = child + "  ";
  const renderedName = escape(entry.name, lcov);
  const renderedPath = escape(
    prefix ? `${prefix}/${entry.filename}` : entry.filename,
    lcov,
  );
  out.push(
    `${indent}<class name="${renderedName}" filename="${renderedPath}" ${rateAttributes(entry, lcov)} complexity="0">`,
  );
  if (lcov) {
    out.push(`${child}<methods/>`);
  } else {
    out.push(`${child}<methods>`);
    for (const method of entry.methods) {
      let lines = "";
      for (const line of method.lines) lines += lineXml(line, false);
      out.push(
        `${lineIndent}<method name="${escape(method.name, false)}" signature="" ${rateAttributes(method, false)} complexity="0"><lines>${lines}</lines></method>`,
      );
    }
    out.push(`${child}</methods>`);
  }
  out.push(`${child}<lines>`);
  for (const line of entry.lines) out.push(`${lineIndent}${lineXml(line, lcov)}`);
  out.push(`${child}</lines>`, `${indent}</class>`);
}

function appendPackageXml(
  out: string[],
  pkg: CoberturaPackage,
  lcov: boolean,
  prefix: string,
): void {
  const tag = `    <package name="${escape(pkg.name, lcov)}" ${rateAttributes(pkg, lcov)} complexity="0">`;
  if (lcov) {
    out.push(tag, "      <classes>");
    for (const entry of pkg.classes) appendClassXml(out, entry, lcov, prefix);
    out.push("      </classes>", "    </package>");
  } else {
    out.push(tag + "<classes>");
    for (const entry of pkg.classes) appendClassXml(out, entry, lcov, prefix);
    out.push("    </classes></package>");
  }
}

export function serializeCobertura(
  document: CoberturaDocument,
  layout: CoberturaLayout,
  prefix = "",
): string {
  const lcov = layout === "lcov";
  const { lineCount, branchCount = zero } = document;
  const out: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE coverage SYSTEM "http://cobertura.sourceforge.net/xml/coverage-04.dtd">',
    `<coverage ${rateAttributes(document, true)} version="" timestamp="${document.timestamp}" lines-covered="${lineCount.covered}" lines-valid="${lineCount.valid}" branches-covered="${branchCount.covered}" branches-valid="${branchCount.valid}" complexity="0">`,
    "  <sources>",
    "    <source>.</source>",
    "  </sources>",
    "  <packages>",
  ];
  const beforePackages = out.length;
  for (const pkg of document.packages) appendPackageXml(out, pkg, lcov, prefix);
  // The old prefix step emitted an empty package block as a blank line.
  if (!lcov && out.length === beforePackages) out.push("");
  out.push("  </packages>", "</coverage>", "");
  return out.join("\n");
}

function branchLineNumber(key: string): number | undefined {
  const comma = key.indexOf(",");
  const end = comma === -1 ? key.length : comma;
  if (end === 0) return undefined;
  const first = key.charCodeAt(0);
  if (first >= 48 && first <= 57) {
    let value = first - 48;
    let digitsOnly = true;
    for (let i = 1; i < end; i++) {
      const digit = key.charCodeAt(i) - 48;
      if (digit < 0 || digit > 9) {
        digitsOnly = false;
        break;
      }
      value = value * 10 + digit;
    }
    if (
      digitsOnly &&
      !(end > 1 && first === 48) &&
      value <= Number.MAX_SAFE_INTEGER
    )
      return value;
  }
  const text = comma === -1 ? key : key.slice(0, comma);
  const parsed = Number(text);
  return String(parsed) === text ? parsed : undefined;
}

export function toCobertura(coverage: Coverage): string {
  const lineCount: CoberturaCount = { covered: 0, valid: 0 };
  const branchCount: CoberturaCount = { covered: 0, valid: 0 };
  const classes: CoberturaClass[] = [];
  const filenames = [...coverage.keys()].sort((a, b) => a.localeCompare(b));
  for (const filename of filenames) {
    const file = coverage.get(filename)!;
    let covered = 0;
    const lineNumbers: number[] = [];
    file.lines.forEach((hits, number) => {
      if (hits > 0) covered++;
      lineNumbers.push(number);
    });
    let branchCovered = 0;
    let branchesByLine: Map<number, CoberturaCount> | undefined;
    if (file.branches.size > 0) {
      branchesByLine = new Map<number, CoberturaCount>();
      file.branches.forEach((hits, key) => {
        const hit = hits > 0 ? 1 : 0;
        branchCovered += hit;
        const lineNum = branchLineNumber(key);
        if (lineNum === undefined) return;
        const existing = branchesByLine!.get(lineNum);
        if (existing === undefined) {
          branchesByLine!.set(lineNum, { covered: hit, valid: 1 });
        } else {
          existing.covered += hit;
          existing.valid++;
        }
      });
    }
    lineCount.valid += file.lines.size;
    lineCount.covered += covered;
    branchCount.valid += file.branches.size;
    branchCount.covered += branchCovered;
    lineNumbers.sort((a, b) => a - b);
    const lines: CoberturaLine[] = [];
    for (let i = 0; i < lineNumbers.length; i++) {
      const number = lineNumbers[i]!;
      lines.push({
        number,
        hits: file.lines.get(number)!,
        branchCount: branchesByLine?.get(number),
      });
    }
    classes.push({
      name: posix.basename(filename),
      filename,
      lineCount: { covered, valid: file.lines.size },
      branchCount: { covered: branchCovered, valid: file.branches.size },
      methods: [],
      lines,
    });
  }
  return serializeCobertura(
    {
      timestamp: 0,
      lineCount,
      branchCount,
      packages: [{ name: "typescript", classes, lineCount, branchCount }],
    },
    "lcov",
  );
}
