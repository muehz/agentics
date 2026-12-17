/**
 * The packet reader: an MCP stdio server that snapshots a staged packet at
 * startup and serves its files in pages that fit a byte budget.
 *
 *   node src/reader/server.ts --root <dir> --page-bytes <N> --log <file>
 *
 * It answers newline-delimited JSON-RPC 2.0 on stdin, writes responses to fd 1
 * with `fs.writeSync`, and appends one JSON line per tool call to the log
 * after the call's response is written.
 */
import { createHash } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { sliceBankScenario } from "../bank/structure.ts";
import { stripBankForSubject } from "../bank/subject.ts";
import { compareBytes } from "../encoding/text.ts";
import { canonicalPath } from "./canonical.ts";
import {
  declaresSubjectInput,
  hiddenSubjectPaths,
  isTrackedForFullRead,
  ownedTargetPrefix,
  parsePromptRoles,
  type PromptRoles,
} from "./coverage.ts";
import {
  MAX_TRAILER_BYTES,
  type PageRange,
  type PendingFile,
  PageBudgetError,
  formatPendingTrailer,
  pagesFor,
  renderPage,
} from "./paging.ts";

const DEFAULT_PROTOCOL_VERSION = "2025-06-18";
const SERVER_INFO = { name: "packet-reader", version: "1.0.0" };

interface Entry {
  path: string;
  bytes: Buffer;
  sha256: string;
  pages: PageRange[];
}

class StartupError extends Error {}

const utf8 = (s: string): number => Buffer.byteLength(s, "utf8");

function parseArgv(argv: string[]): {
  root: string;
  pageBytes: number;
  log: string;
} {
  const { values } = parseArgs({
    args: argv,
    options: {
      root: { type: "string" },
      "page-bytes": { type: "string" },
      log: { type: "string" },
    },
    strict: true,
  });
  const root = values.root;
  const log = values.log;
  const raw = values["page-bytes"];
  if (root === undefined || log === undefined || raw === undefined)
    throw new StartupError(
      "usage: server.ts --root <dir> --page-bytes <N> --log <file>",
    );
  if (!/^[1-9][0-9]*$/.test(raw))
    throw new StartupError(
      `--page-bytes must be a positive integer, got ${JSON.stringify(raw)}`,
    );
  return { root, pageBytes: Number(raw), log };
}

/** Root-relative paths of the regular files under `root`, minus exclusions. */
function walk(root: string): string[] {
  const found: string[] = [];
  const visit = (dir: string, rel: string): void => {
    for (const name of readdirSync(dir)) {
      const path = rel === "" ? name : `${rel}/${name}`;
      if (
        rel === "" &&
        (name === "prompt.md" || name === "outputs" || name === ".agents")
      )
        continue;
      const stat = lstatSync(join(dir, name));
      if (stat.isDirectory()) visit(join(dir, name), path);
      else if (stat.isFile()) found.push(path);
    }
  };
  visit(root, "");
  return found.sort(compareBytes);
}

/** Reads and parses the root `prompt.md`, or null when absent or not a file. */
function readPrompt(root: string): string | null {
  const promptPath = join(root, "prompt.md");
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  let fd: number | undefined;
  try {
    fd = openSync(promptPath, flags);
    if (!fstatSync(fd).isFile()) return null;
    return readFileSync(fd, "utf8");
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore close errors
      }
    }
  }
}

function snapshot(
  root: string,
  pageBytes: number,
  roles: PromptRoles | null,
  declared: boolean,
): Entry[] {
  const isSubjectPacket =
    roles !== null &&
    (roles.bank !== null ||
      roles.rubric !== null ||
      roles.target !== null ||
      roles.absent);
  const hidden = isSubjectPacket
    ? hiddenSubjectPaths(roles)
    : new Set<string>();
  const slicePath =
    roles !== null && roles.bank !== null && roles.scenario !== null
      ? roles.bank
      : null;
  const scenario = roles?.scenario ?? null;
  return walk(root)
    .filter((path) => !hidden.has(path))
    .map((path) => {
      const raw = readFileSync(join(root, ...path.split("/")));
      // Pages are cut from the decoded text, so a page never renders larger
      // than its range; for valid UTF-8 these are the file's own bytes. Invalid
      // bytes are served as U+FFFD, so the sizes and the hash describe the
      // served bytes, not the file's. When prompt.md names a scenario bank and
      // heading, the bank is blinded and sliced to ONLY the evaluated scenario's
      // subject-safe content (removing preamble, assertions, expected answers,
      // and failure modes) while grader workspaces (no root prompt.md) receive
      // the full unstripped bank and rubric verbatim.
      let decoded = raw.toString("utf8");
      if (
        !declared &&
        slicePath !== null &&
        scenario !== null &&
        (path === slicePath || path === "_eval/bank.md")
      ) {
        const stripped =
          stripBankForSubject(decoded, scenario) ??
          sliceBankScenario(decoded, scenario);
        if (stripped !== null) decoded = stripped;
      }
      const bytes = Buffer.from(decoded, "utf8");
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      try {
        return {
          path,
          bytes,
          sha256,
          pages: pagesFor(bytes, utf8(path), pageBytes),
        };
      } catch (err) {
        if (err instanceof PageBudgetError)
          throw new StartupError(`${path}: ${err.message}`);
        throw err;
      }
    });
}

function listText(entries: readonly Entry[]): string {
  return entries
    .map((e) => `${e.path}\t${e.bytes.length}\t${e.pages.length}`)
    .join("\n");
}

const sleeper = new Int32Array(new SharedArrayBuffer(4));

/** Writes all of `text` to fd 1, retrying while the pipe is full. */
function writeOut(text: string): void {
  const buf = Buffer.from(text, "utf8");
  let off = 0;
  while (off < buf.length) {
    try {
      off += writeSync(1, buf, off, buf.length - off);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EAGAIN") throw err;
      Atomics.wait(sleeper, 0, 0, 1);
    }
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const TOOLS = [
  {
    name: "list_packet_files",
    description:
      "Lists every file in the packet, one per line: <path>\\t<bytes>\\t<pages>, sorted by path.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "read_packet_file",
    description:
      "Reads one page of a packet file. Returns a header line, the page text, an end-of-page line (with an INCOMPLETE warning when required/tracked pages remain), and a pending-incomplete-files trailer whenever any tracked file still has unread pages. Read every page 1..N of required files (target, scenario bank) and any opened file belonging to the target skill, or the run fails incomplete_read.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "The file's path as list_packet_files prints it.",
        },
        page: {
          type: "integer",
          minimum: 1,
          description: "The 1-based page number.",
        },
      },
      required: ["path", "page"],
      additionalProperties: false,
    },
  },
];

/** The outcome of one tool call: the result text and the log line. */
interface Outcome {
  text: string;
  isError: boolean;
  log: Record<string, unknown>;
}

class Reader {
  private readonly byPath = new Map<string, Entry>();
  private readonly list: string;
  private readonly pageBytes: number;
  private readonly hasRoles: boolean;
  private readonly requiredOrder: readonly string[];
  private readonly requiredSet: ReadonlySet<string>;
  private readonly ownedPrefix: string | null;
  private readonly readPages = new Map<string, Set<number>>();

  constructor(
    entries: readonly Entry[],
    pageBytes: number,
    roles: PromptRoles | null = null,
  ) {
    this.pageBytes = pageBytes;
    for (const e of entries) this.byPath.set(e.path, e);
    this.list = listText(entries);
    const hasRoles =
      roles !== null &&
      (roles.target !== null || roles.absent) &&
      roles.bank !== null;
    this.hasRoles = hasRoles;
    if (hasRoles) {
      const req: string[] = [];
      for (const p of roles.target === null
        ? [roles.bank!]
        : [roles.target, roles.bank!]) {
        if (!req.includes(p)) req.push(p);
      }
      this.ownedPrefix = ownedTargetPrefix(req);
      this.requiredOrder = req.filter((p) => this.byPath.has(p));
      this.requiredSet = new Set(req);
    } else {
      this.ownedPrefix = null;
      this.requiredOrder = [];
      this.requiredSet = new Set();
    }
  }

  private isTracked(path: string): boolean {
    if (!this.hasRoles) return true;
    return isTrackedForFullRead(path, this.requiredSet, this.ownedPrefix);
  }

  private pendingIncomplete(): PendingFile[] {
    const pending: PendingFile[] = [];
    const check = (path: string): void => {
      const entry = this.byPath.get(path);
      if (entry === undefined) return;
      const seen = this.readPages.get(path);
      const missing: number[] = [];
      for (let k = 1; k <= entry.pages.length; k++) {
        if (!seen?.has(k)) missing.push(k);
      }
      if (missing.length > 0) pending.push({ path, missing });
    };
    for (const path of this.requiredOrder) check(path);
    const openedTracked = [...this.readPages.keys()]
      .filter((p) => !this.requiredSet.has(p) && this.isTracked(p))
      .sort(compareBytes);
    for (const path of openedTracked) check(path);
    return pending;
  }

  call(name: unknown, args: unknown): Outcome {
    const a = isRecord(args) ? args : {};
    const tool = typeof name === "string" ? name : "invalid";
    const fail = (cause: string): Outcome => {
      const text = truncate(cause, this.pageBytes);
      return {
        text,
        isError: true,
        log: {
          ts: now(),
          tool,
          ok: false,
          requested: a["path"] ?? null,
          page: a["page"] ?? null,
          error: text,
        },
      };
    };
    if (typeof name !== "string")
      return fail("tools/call needs a string tool name");
    if (name === "list_packet_files")
      return {
        text: this.list,
        isError: false,
        log: { ts: now(), tool, ok: true },
      };
    if (name !== "read_packet_file")
      return fail(
        `unknown tool ${quote(name)}; the tools are list_packet_files and read_packet_file`,
      );

    const requested = a["path"];
    if (typeof requested !== "string" || requested === "")
      return fail("path must be a non-empty string");
    const resolved = this.resolve(requested);
    if (typeof resolved === "string") return fail(resolved);
    const n = resolved.pages.length;
    const page = a["page"];
    if (
      typeof page !== "number" ||
      !Number.isInteger(page) ||
      page < 1 ||
      page > n
    )
      return fail(
        `page ${quote(page)} is out of range: ${resolved.path} has pages 1 to ${n}`,
      );
    let pages = this.readPages.get(resolved.path);
    if (pages === undefined) {
      pages = new Set();
      this.readPages.set(resolved.path, pages);
    }
    pages.add(page);

    const range = resolved.pages[page - 1]!;
    const pageText = renderPage(
      resolved.path,
      resolved.bytes,
      resolved.pages,
      page,
      resolved.sha256,
      this.isTracked(resolved.path),
    );
    const pending = this.pendingIncomplete();
    const available = this.pageBytes - utf8(pageText) - 1;
    const trailer =
      pending.length > 0
        ? formatPendingTrailer(pending, Math.min(MAX_TRAILER_BYTES, available))
        : "";
    const text = trailer !== "" ? `${pageText}\n${trailer}` : pageText;
    return {
      text,
      isError: false,
      log: {
        ts: now(),
        tool,
        path: resolved.path,
        page,
        pages: n,
        bytes: range.end - range.start,
        sha256: resolved.sha256,
        ok: true,
      },
    };
  }

  /** The snapshot entry for a requested path, or the refusal's cause. */
  private resolve(requested: string): Entry | string {
    const canonical = canonicalPath(requested);
    if ("refusal" in canonical)
      return `refused ${quote(requested)}: ${canonical.refusal}`;
    const path = canonical.path;
    const entry = this.byPath.get(path);
    if (entry !== undefined) return entry;
    const lower = path.toLowerCase();
    const matches = [...this.byPath.keys()].filter(
      (p) => p.toLowerCase() === lower,
    );
    if (matches.length === 1)
      return `${quote(requested)} is not in the packet; the path is ${matches[0]}`;
    return `${quote(requested)} is not in the packet; list_packet_files lists the files`;
  }
}

const now = (): string => new Date().toISOString();

function quote(v: unknown): string {
  const s = JSON.stringify(v) ?? "undefined";
  return s.length > 200 ? `${s.slice(0, 200)}…` : s;
}

/** Cuts `text` to at most `max` UTF-8 bytes at a code-point boundary. */
function truncate(text: string, max: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= max) return text;
  let cut = max;
  while (cut > 0 && (buf[cut]! & 0xc0) === 0x80) cut--;
  return buf.subarray(0, cut).toString("utf8");
}

type Id = string | number | null;

function respond(
  id: Id,
  body: { result: unknown } | { error: { code: number; message: string } },
): void {
  writeOut(JSON.stringify({ jsonrpc: "2.0", id, ...body }) + "\n");
}

function handle(line: string, reader: Reader, logPath: string): void {
  let msg: unknown;
  try {
    msg = JSON.parse(line);
  } catch {
    respond(null, { error: { code: -32700, message: "parse error" } });
    return;
  }
  if (!isRecord(msg)) {
    respond(null, { error: { code: -32600, message: "invalid request" } });
    return;
  }
  const id = msg["id"];
  const hasId = "id" in msg;
  const validId =
    typeof id === "string" || typeof id === "number" || id === null;
  if (
    msg["jsonrpc"] !== "2.0" ||
    typeof msg["method"] !== "string" ||
    (hasId && !validId)
  ) {
    respond(validId && hasId ? (id as Id) : null, {
      error: { code: -32600, message: "invalid request" },
    });
    return;
  }
  if (!hasId) return; // a notification gets no response
  const reqId = id as Id;
  const params = isRecord(msg["params"]) ? msg["params"] : {};
  switch (msg["method"]) {
    case "initialize": {
      const version =
        typeof params["protocolVersion"] === "string"
          ? params["protocolVersion"]
          : DEFAULT_PROTOCOL_VERSION;
      respond(reqId, {
        result: {
          protocolVersion: version,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      });
      return;
    }
    case "tools/list":
      respond(reqId, { result: { tools: TOOLS } });
      return;
    case "tools/call": {
      const outcome = reader.call(params["name"], params["arguments"]);
      const result: Record<string, unknown> = {
        content: [{ type: "text", text: outcome.text }],
      };
      if (outcome.isError) result["isError"] = true;
      respond(reqId, { result });
      appendFileSync(logPath, JSON.stringify(outcome.log) + "\n");
      return;
    }
    default:
      respond(reqId, {
        error: { code: -32601, message: `method not found: ${msg["method"]}` },
      });
  }
}

function main(): void {
  let reader: Reader;
  let logPath: string;
  try {
    const args = parseArgv(process.argv.slice(2));
    const prompt = readPrompt(args.root);
    const roles = prompt === null ? null : parsePromptRoles(prompt);
    const declared = prompt !== null && declaresSubjectInput(prompt);
    const entries = snapshot(args.root, args.pageBytes, roles, declared);
    const list = listText(entries);
    if (utf8(list) > args.pageBytes)
      throw new StartupError(
        `the file list is ${utf8(list)} bytes, over pageBytes ${args.pageBytes}`,
      );
    reader = new Reader(entries, args.pageBytes, roles);
    logPath = args.log;
    appendFileSync(
      logPath,
      JSON.stringify({
        ts: now(),
        tool: "start",
        files: entries.length,
        pageBytes: args.pageBytes,
      }) + "\n",
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[packet-reader] cannot start: ${message}\n`);
    process.exitCode = 1;
    return;
  }

  let buffer = "";
  const drain = (final: boolean): void => {
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).replace(/\r$/, "");
      buffer = buffer.slice(nl + 1);
      if (line.trim() !== "") handle(line, reader, logPath);
    }
    if (final && buffer.trim() !== "") {
      handle(buffer.replace(/\r$/, ""), reader, logPath);
      buffer = "";
    }
  };
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buffer += chunk;
    drain(false);
  });
  process.stdin.on("end", () => {
    drain(true);
    process.exitCode = 0;
  });
}

main();
