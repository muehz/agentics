import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import {
  constants,
  existsSync,
  closeSync,
  fstatSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import {
  dirname,
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import type { Writable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  fixtureCriteria,
  fixtureGraderPaths,
  fixtureStage,
  graderIdentity,
} from "../provider/responders.ts";
import { maskEnv } from "./mask.ts";
import { encodeVendorOutput } from "./vendor-output.ts";
import {
  consumePidRegistrationEnv,
  registerWindowsShimPid,
} from "./windows-pid-registration.ts";

class Failure extends Error {}
const fail = (message: string): never => {
  throw new Failure(message);
};
const sha = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");
const byteOrder = (a: string, b: string) =>
  Buffer.compare(Buffer.from(a), Buffer.from(b));
const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// Replace one invalid byte at a time, including truncated multi-byte prefixes.
function promptText(bytes: Buffer): string {
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < bytes.length;) {
    const c = bytes[i]!;
    let width =
      c < 0x80
        ? 1
        : c >= 0xc2 && c <= 0xdf
          ? 2
          : c >= 0xe0 && c <= 0xef
            ? 3
            : c >= 0xf0 && c <= 0xf4
              ? 4
              : 0;
    if (width > 1) {
      for (let n = 1; n < width; n++) {
        const next = bytes[i + n];
        if (
          next === undefined ||
          next < 0x80 ||
          next > 0xbf ||
          (n === 1 &&
            ((c === 0xe0 && next < 0xa0) ||
              (c === 0xed && next > 0x9f) ||
              (c === 0xf0 && next < 0x90) ||
              (c === 0xf4 && next > 0x8f)))
        ) {
          width = 0;
          break;
        }
      }
    }
    if (width) {
      i += width;
      continue;
    }
    parts.push(bytes.subarray(start, i).toString("utf8"), "\ufffd");
    start = ++i;
  }
  parts.push(bytes.subarray(start).toString("utf8"));
  return parts.join("");
}

type Listing = { path: string; sha256: string }[];
function cwdFiles(cwd: string): Listing {
  try {
    if (!/^[\x20-\x7e]+$/.test(cwd)) fail("shim cwd capability unavailable");
    const files: Listing = [];
    function walk(directory: Buffer, prefix: string) {
      const entries = readdirSync(directory, {
        encoding: "buffer",
        withFileTypes: true,
      }).sort((a, b) => Buffer.compare(a.name, b.name));
      for (const entry of entries) {
        const bytes = entry.name;
        if (
          process.platform === "win32" &&
          bytes.some((c) => c < 0x20 || c > 0x7e)
        )
          fail("shim cwd capability unavailable");
        const name = strictUtf8.decode(bytes);
        if (!Buffer.from(name).equals(bytes))
          fail("shim cwd capability unavailable");
        const path = Buffer.concat([directory, Buffer.from(sep), bytes]);
        const relative = prefix + name;
        if (entry.isSymbolicLink()) fail("shim cwd capability unavailable");
        if (entry.isDirectory()) {
          walk(path, relative + "/");
          continue;
        }
        if (!entry.isFile()) fail("shim cwd capability unavailable");
        // Nonblocking/no-follow protects the data open on qualified POSIX hosts.
        const fd = openSync(
          path,
          constants.O_RDONLY |
            (process.platform === "win32"
              ? 0
              : constants.O_NOFOLLOW | constants.O_NONBLOCK),
        );
        try {
          const held = fstatSync(fd);
          const linked = lstatSync(path);
          if (
            !held.isFile() ||
            linked.isSymbolicLink() ||
            !linked.isFile() ||
            held.dev !== linked.dev ||
            held.ino !== linked.ino
          )
            fail("shim cwd capability unavailable");
          files.push({ path: relative, sha256: sha(readFileSync(fd)) });
        } finally {
          closeSync(fd);
        }
      }
    }
    walk(Buffer.from(cwd), "");
    return files.sort((a, b) => byteOrder(a.path, b.path));
  } catch {
    return fail("shim cwd capability unavailable");
  }
}

function allocate(dir: string, prefix: string): number {
  for (let n = 0; Number.isSafeInteger(n); n++) {
    let fd: number;
    try {
      fd = openSync(join(dir, `${prefix}.${n}`), "wx");
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "EEXIST") continue;
      return fail("shim sequence failed");
    }
    try {
      closeSync(fd);
    } catch {
      return fail("shim sequence failed");
    }
    return n;
  }
  return fail("shim sequence failed");
}

async function identityIndex(
  dir: string,
  lane: string,
  identity: readonly string[],
): Promise<number> {
  const key = sha(identity.join("|")).slice(0, 16);
  const file = join(dir, `${lane}.${key}.identity.json`);
  const tuple = JSON.stringify(identity);
  try {
    writeFileSync(file, tuple, { flag: "wx" });
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "EEXIST")
      return fail("shim identity state invalid");
    const deadline = performance.now() + 1000;
    for (;;) {
      let value: unknown;
      try {
        value = JSON.parse(strictUtf8.decode(readFileSync(file)));
      } catch {
        if (performance.now() >= deadline)
          return fail("shim identity state invalid");
        await delay(10);
        checkProgress();
        continue;
      }
      if (
        !Array.isArray(value) ||
        value.length !== 3 ||
        !value.every((v) => typeof v === "string")
      )
        return fail("shim identity state invalid");
      if (JSON.stringify(value) !== tuple)
        return fail("shim identity collision");
      break;
    }
  }
  return allocate(dir, `${lane}.${key}`);
}

/** One page of a packet file, as `skipPage` and `suppressDelivery` name it. */
type PageRef = { path: string; page: number };
const pageRef = (value: unknown): value is PageRef => {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) return false;
  const names = Reflect.ownKeys(value);
  if (names.length !== 2 || !names.includes("path") || !names.includes("page"))
    return false;
  // Read the data descriptors, so a getter is refused rather than run.
  const ref: Record<string, unknown> = {};
  for (const name of ["path", "page"]) {
    const descriptor = Object.getOwnPropertyDescriptor(value, name);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, "value"))
      return false;
    ref[name] = descriptor.value;
  }
  return (
    typeof ref.path === "string" &&
    ref.path !== "" &&
    typeof ref.page === "number" &&
    Number.isInteger(ref.page) &&
    ref.page >= 1 &&
    ref.page <= 2147483647
  );
};

/** The reader server a lane's argv wires in, or undefined without wiring. */
type ReaderServer = { command: string; args: string[] };

/** Parses one TOML string, literal or basic, at `text[at]`. */
function tomlString(text: string, at: number): [string, number] {
  const quote = text[at];
  if (quote === "'") {
    const end = text.indexOf("'", at + 1);
    if (end < 0) return fail("shim reader wiring invalid");
    return [text.slice(at + 1, end), end + 1];
  }
  if (quote !== '"') return fail("shim reader wiring invalid");
  const simple: Record<string, string> = {
    b: "\b",
    t: "\t",
    n: "\n",
    f: "\f",
    r: "\r",
    '"': '"',
    "\\": "\\",
  };
  let value = "";
  for (let i = at + 1; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') return [value, i + 1];
    if (c !== "\\") {
      value += c;
      continue;
    }
    const e = text[++i];
    if (e !== undefined && Object.hasOwn(simple, e)) value += simple[e];
    else if (e === "u" || e === "U") {
      const width = e === "u" ? 4 : 8;
      const hex = text.slice(i + 1, i + 1 + width);
      if (!new RegExp(`^[0-9A-Fa-f]{${width}}$`).test(hex))
        return fail("shim reader wiring invalid");
      value += String.fromCodePoint(parseInt(hex, 16));
      i += width;
    } else return fail("shim reader wiring invalid");
  }
  return fail("shim reader wiring invalid");
}

/** Parses Codex's `{command=<string>,args=[<string>,...]}` inline table. */
function codexServer(table: string): ReaderServer {
  let at = 0;
  const space = () => {
    while (table[at] === " " || table[at] === "\t") at++;
  };
  const expect = (c: string) => {
    space();
    if (table[at] !== c) fail("shim reader wiring invalid");
    at++;
  };
  const fields: Record<string, string | string[]> = {};
  expect("{");
  for (;;) {
    space();
    const key = /^[A-Za-z0-9_-]+/.exec(table.slice(at))?.[0];
    if (!key || Object.hasOwn(fields, key))
      return fail("shim reader wiring invalid");
    at += key.length;
    expect("=");
    space();
    if (table[at] === "[") {
      at++;
      const items: string[] = [];
      space();
      while (table[at] !== "]") {
        let item: string;
        [item, at] = tomlString(table, at);
        items.push(item);
        space();
        if (table[at] === ",") {
          at++;
          space();
        } else if (table[at] !== "]") fail("shim reader wiring invalid");
      }
      at++;
      fields[key] = items;
    } else [fields[key], at] = tomlString(table, at);
    space();
    if (table[at] === ",") {
      at++;
      continue;
    }
    expect("}");
    break;
  }
  space();
  const { command, args } = fields;
  if (
    at !== table.length ||
    typeof command !== "string" ||
    !Array.isArray(args)
  )
    return fail("shim reader wiring invalid");
  return { command, args };
}

/** The `packet` server of an MCP config file, with or without `type`. */
function configServer(file: string): ReaderServer {
  let value: unknown;
  try {
    value = JSON.parse(strictUtf8.decode(readFileSync(file)));
  } catch {
    return fail("shim reader wiring invalid");
  }
  const server =
    object(value) && object(value.mcpServers)
      ? value.mcpServers.packet
      : undefined;
  if (
    !object(server) ||
    typeof server.command !== "string" ||
    !Array.isArray(server.args) ||
    !server.args.every((arg) => typeof arg === "string")
  )
    return fail("shim reader wiring invalid");
  return { command: server.command, args: server.args };
}

function readerWiring(
  lane: string,
  argv: readonly string[],
): ReaderServer | undefined {
  if (lane === "agy" && existsSync(".agents/mcp_config.json"))
    return configServer(".agents/mcp_config.json");
  const prefix = "mcp_servers.packet=";
  for (let i = 0; i < argv.length - 1; i++) {
    const flag = argv[i],
      value = argv[i + 1]!;
    if (lane === "codex" && flag === "-c" && value.startsWith(prefix + "{"))
      return codexServer(value.slice(prefix.length));
    if (lane === "claude" && flag === "--mcp-config")
      return configServer(value);
    if (
      lane === "copilot" &&
      flag === "--additional-mcp-config" &&
      value.startsWith("@")
    )
      return configServer(value.slice(1));
  }
  return undefined;
}

/**
 * The packet paths the prompt asks to read in full, from its target, pinned
 * bank and rubric lines. The engine's own parser is deliberately not used.
 */
function promptRequired(prompt: string): string[] {
  if (
    prompt.startsWith("You are an independent read-only grader.") &&
    prompt.includes("criterion_evidence")
  )
    return fixtureGraderPaths(prompt);
  const paths: string[] = [];
  let target = false,
    bank = false,
    rubric = false;
  const session = sessionTarget(prompt);
  if (session !== undefined) paths.push(session);
  for (const raw of prompt.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    let m: RegExpExecArray | null;
    if (!target && (m = /^Target: (.+?) - /.exec(line))) {
      target = true;
      paths.push(m[1]!);
    } else if (!bank && (m = /^Pinned scenario bank: (.+)$/.exec(line))) {
      bank = true;
      paths.push(m[1]!);
    } else if (!rubric && (m = /^Rubric: (.+)$/.exec(line))) {
      rubric = true;
      paths.push(m[1]!);
    }
  }
  return [...new Set(paths)];
}

/** The skill file a subject session's first message asks to be read, if any. */
function sessionTarget(text: string): string | undefined {
  return /Before you respond, read `([^`]+)` in full/.exec(text)?.[1];
}

/**
 * A subject session is not told its scenario or configuration, so a record
 * takes both from where the lane keeps its reader files.
 */
function sessionPlace(argv: readonly string[]) {
  const wiring = argv.join("\n").replaceAll("\\", "/").replace(/\/+/g, "/");
  return {
    scenario:
      /\/(happy|edge|routing_boundary|adversarial)\/(?:chunks\/chunk-\d+\/)?[^/]*\.(?:mcp\.json|reader\.jsonl)/.exec(
        wiring,
      )?.[1],
    configuration: /\/(without_skill|old_skill)\//.exec(wiring)?.[1],
  };
}

const readerWaitMs = 10_000;

/**
 * Acts as the lane's packet-reader client: starts the wired reader, lists the
 * packet, reads every page of the prompt's required set except `skipPage`,
 * closes the reader's input and waits for it to exit. Returns the text of
 * each successful read that is to be delivered. A reader that never answers
 * `initialize` refused to start, so nothing is read and the call goes on; one
 * that started and then fails or hangs fails the shim.
 */
async function readPacket(
  server: ReaderServer,
  cwd: string,
  prompt: string,
  skipPage: PageRef | undefined,
  suppressDelivery: PageRef | undefined,
): Promise<string[]> {
  checkProgress();
  const broken = (): never => fail("shim reader failed");
  let child;
  try {
    child = spawn(server.command, server.args, {
      cwd,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
  } catch {
    return [];
  }
  let exited: { code: number | null } | undefined;
  let notify = () => {};
  const replies = new Map<number, Record<string, unknown>>();
  const exit = new Promise<void>((accept) => {
    child.once("error", () => {
      exited ??= { code: null };
      accept();
      notify();
    });
    // After its output has closed, so no reply is still in flight.
    child.once("close", (code) => {
      exited ??= { code };
      accept();
      notify();
    });
  });
  child.stdin.on("error", () => {});
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      try {
        const message: unknown = JSON.parse(line);
        if (object(message) && typeof message.id === "number")
          replies.set(message.id, message);
      } catch {
        /* Not a reply; the reader's protocol errors surface as missing ones. */
      }
    }
    notify();
  });
  const onAbort = () => child.kill();
  progress.signal.addEventListener("abort", onAbort, { once: true });
  let id = 0;
  // Resolves with the reply, or undefined when the reader ended first.
  const call = async (
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown> | undefined> => {
    const ask = ++id;
    if (!exited)
      child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", id: ask, method, params }) + "\n",
      );
    const deadline = performance.now() + readerWaitMs;
    for (;;) {
      checkProgress();
      const reply = replies.get(ask);
      if (reply) return reply;
      if (exited) return undefined;
      const left = deadline - performance.now();
      if (left <= 0) {
        child.kill();
        return broken();
      }
      await new Promise<void>((accept) => {
        const timer = setTimeout(accept, Math.min(left, 100));
        notify = () => {
          clearTimeout(timer);
          accept();
        };
      });
    }
  };
  const delivered: string[] = [];
  try {
    const hello = await call("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "agentics-eval-shim", version: "1.0.0" },
    });
    if (!hello) return [];
    if (!object(hello.result)) return broken();
    child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) +
        "\n",
    );
    const text = (reply: Record<string, unknown> | undefined) => {
      if (!reply) return broken();
      const result = reply.result;
      if (!object(result) || !Array.isArray(result.content)) return undefined;
      const item = result.content[0];
      if (result.isError === true || !object(item)) return undefined;
      return typeof item.text === "string" ? item.text : undefined;
    };
    const listing = text(
      await call("tools/call", { name: "list_packet_files", arguments: {} }),
    );
    const pages = new Map<string, number>();
    for (const line of (listing ?? "").split("\n")) {
      const [path, , count] = line.split("\t");
      if (path && count && /^[1-9]\d*$/.test(count))
        pages.set(path, Number(count));
    }
    for (const path of promptRequired(prompt))
      for (let page = 1; page <= (pages.get(path) ?? 0); page++) {
        if (skipPage?.path === path && skipPage.page === page) continue;
        const result = text(
          await call("tools/call", {
            name: "read_packet_file",
            arguments: { path, page },
          }),
        );
        if (
          result !== undefined &&
          !(suppressDelivery?.path === path && suppressDelivery.page === page)
        )
          delivered.push(result);
      }
  } finally {
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), readerWaitMs);
    try {
      await exit;
    } finally {
      clearTimeout(timer);
      progress.signal.removeEventListener("abort", onAbort);
    }
  }
  checkProgress();
  if (exited?.code !== 0) return broken();
  return delivered;
}

/** Reads the packet when the argv wires a reader; Copilot sees each page. */
async function readWhenWired(
  lane: string,
  argv: readonly string[],
  cwd: string,
  prompt: string,
  options: { skipPage?: PageRef; suppressDelivery?: PageRef },
): Promise<void> {
  const server = readerWiring(lane, argv);
  if (!server) return;
  const delivered = await readPacket(
    server,
    cwd,
    prompt,
    options.skipPage,
    options.suppressDelivery,
  );
  if (lane !== "copilot" && lane !== "agy") return;
  for (const content of delivered)
    await writeAnswer(
      process.stdout,
      JSON.stringify(
        lane === "agy"
          ? {
              event: "step_update",
              step_update: {
                step_type: "tool",
                state: "DONE",
                tool_info: { output: content },
              },
            }
          : {
              type: "tool.execution_complete",
              data: { success: true, result: { content } },
            },
      ) + "\n",
    );
}

type Assertion = {
  id: string;
  text: string;
  evidence: string;
  passed: boolean;
};
type Response = {
  descendant?: boolean;
  holdFile?: true;
  skipPage?: PageRef;
  suppressDelivery?: PageRef;
} & (
  | {
      mode: "card" | "refused-card";
      assertions?: Assertion[];
    }
  | { mode: "raw"; stdout?: string; stderr?: string }
  | { mode: "exit"; code: number }
  | { mode: "sleep"; ms: number }
);
type Rule = { match: RegExp; responses: Response[] };
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
function keys(value: Record<string, unknown>, allowed: readonly string[]) {
  if (Object.keys(value).some((k) => !allowed.includes(k)))
    fail("shim script invalid");
}
const integer = (value: unknown, max: number): value is number =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= 0 &&
  value <= max;
function response(value: unknown): Response {
  if (!object(value) || typeof value.mode !== "string")
    return fail("shim script invalid");
  const common = [
    "mode",
    "descendant",
    "holdFile",
    "skipPage",
    "suppressDelivery",
  ];
  for (const key of ["skipPage", "suppressDelivery"])
    if (Object.hasOwn(value, key) && !pageRef(value[key]))
      fail("shim script invalid");
  if (
    Object.hasOwn(value, "descendant") &&
    typeof value.descendant !== "boolean"
  )
    fail("shim script invalid");
  if (
    Object.hasOwn(value, "holdFile") &&
    (value.holdFile !== true || value.descendant !== true)
  )
    fail("shim script invalid");
  switch (value.mode) {
    case "card":
    case "refused-card":
      keys(value, [...common, "assertions"]);
      if (Object.hasOwn(value, "assertions")) {
        if (!Array.isArray(value.assertions))
          return fail("shim script invalid");
        for (const a of value.assertions) {
          if (!object(a)) return fail("shim script invalid");
          keys(a, ["id", "text", "evidence", "passed"]);
          if (
            ![a.id, a.text, a.evidence].every(
              (s) => typeof s === "string" && s.trim().length > 0,
            ) ||
            typeof a.passed !== "boolean"
          )
            fail("shim script invalid");
        }
      }
      break;
    case "raw":
      keys(value, [...common, "stdout", "stderr"]);
      for (const key of ["stdout", "stderr"])
        if (Object.hasOwn(value, key) && typeof value[key] !== "string")
          fail("shim script invalid");
      break;
    case "exit":
      keys(value, [...common, "code"]);
      if (!integer(value.code, 255)) fail("shim script invalid");
      break;
    case "sleep":
      keys(value, [...common, "ms"]);
      if (!integer(value.ms, 120000)) fail("shim script invalid");
      break;
    default:
      return fail("shim script invalid");
  }
  return value as Response;
}
function script(file: string | undefined): Rule[] {
  if (!file) return [];
  let value: unknown;
  try {
    value = JSON.parse(strictUtf8.decode(readFileSync(file)));
  } catch {
    return fail("shim script invalid");
  }
  if (!object(value)) return fail("shim script invalid");
  keys(value, ["rules"]);
  if (!Array.isArray(value.rules)) return fail("shim script invalid");
  return value.rules.map((r) => {
    if (!object(r)) return fail("shim script invalid");
    keys(r, ["match", "responses"]);
    if (
      typeof r.match !== "string" ||
      !Array.isArray(r.responses) ||
      !r.responses.length
    )
      return fail("shim script invalid");
    const responses = r.responses.map(response);
    let match: RegExp;
    try {
      match = new RegExp(r.match);
    } catch {
      return fail("shim script invalid regex");
    }
    return { match, responses };
  });
}

type ResponderResponse = {
  text?: string;
  stdout?: string;
  stderr?: string;
  exit?: number;
  delayMs?: number;
  descendant?: boolean;
  files?: Record<string, string>;
  skipPage?: PageRef;
  suppressDelivery?: PageRef;
};

// Inspect descriptors rather than executing getters on a rejected response.
function plainData(value: unknown): Record<string, unknown> {
  if (!object(value)) throw new Error();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) throw new Error();
  const copy: Record<string, unknown> = Object.create(null);
  for (const name of Reflect.ownKeys(value)) {
    if (typeof name !== "string") throw new Error();
    const descriptor = Object.getOwnPropertyDescriptor(value, name);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, "value"))
      throw new Error();
    copy[name] = descriptor.value;
  }
  return copy;
}
function responderResponse(value: unknown): ResponderResponse {
  try {
    const data = plainData(value);
    for (const [name, field] of Object.entries(data)) {
      switch (name) {
        case "text":
        case "stdout":
        case "stderr":
          if (typeof field !== "string") throw new Error();
          break;
        case "exit":
          if (!integer(field, 255)) throw new Error();
          break;
        case "delayMs":
          if (!integer(field, 2147483647)) throw new Error();
          break;
        case "descendant":
          if (typeof field !== "boolean") throw new Error();
          break;
        case "skipPage":
        case "suppressDelivery":
          if (!pageRef(field)) throw new Error();
          break;
        case "files": {
          const files = plainData(field);
          if (Object.values(files).some((v) => typeof v !== "string"))
            throw new Error();
          data.files = files;
          break;
        }
        default:
          throw new Error();
      }
    }
    return data as ResponderResponse;
  } catch {
    return fail("shim responder failed: invalid responder response");
  }
}
function responderMessage(cause: unknown): string {
  try {
    return cause instanceof Error ? String(cause.message) : String(cause);
  } catch {
    return "unprintable error";
  }
}
function localAbsolute(file: string): boolean {
  return (
    isAbsolute(file) &&
    !file.includes("\0") &&
    (process.platform !== "win32" || !/^[\\/]{2}/.test(file))
  );
}
async function respond(
  file: string,
  invocation: {
    lane: string;
    argv: string[];
    cwd: string;
    cwdFiles: string[];
    stdin: string;
    env: Record<string, string>;
    pid: number;
    callIndex: number;
  },
): Promise<ResponderResponse> {
  if (!localAbsolute(file))
    return fail("shim responder failed: responder path must be absolute");
  let module;
  try {
    module = await import(pathToFileURL(file).href);
  } catch {
    return fail("shim responder failed: cannot load responder");
  }
  if (typeof module.default !== "function")
    return fail("shim responder failed: invalid responder export");
  checkProgress();
  let value: unknown;
  try {
    value = await module.default(invocation);
  } catch (cause) {
    return fail(`shim responder failed: ${responderMessage(cause)}`);
  }
  checkProgress();
  return responderResponse(value);
}

type FileTarget = { name: string; path: string; text: string };
function fileTargets(
  cwd: string,
  files: Record<string, string> = {},
): FileTarget[] {
  const seen = new Set<string>();
  return Object.keys(files)
    .map((name) => {
      const outside = () => fail(`shim responder file outside cwd: ${name}`);
      if (!name || name.includes("\0") || isAbsolute(name) || parse(name).root)
        outside();
      const components = name.split(sep === "\\" ? /[\\/]/ : /\//);
      if (components.includes("..")) outside();
      const target = resolve(cwd, name),
        rel = relative(cwd, target);
      if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
        outside();
      const canonical =
        process.platform === "win32" ? target.toLowerCase() : target;
      if (seen.has(canonical)) outside();
      seen.add(canonical);
      for (const part of rel.split(sep)) {
        if (process.platform === "win32") {
          if (
            !/^[\x20-\x7e]+$/.test(part) ||
            /[<>:"|?*]/.test(part) ||
            /[. ]$/.test(part) ||
            /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9]|CLOCK\$|CONIN\$|CONOUT\$)(?:\.|$)/i.test(
              part,
            )
          )
            fail("shim cwd capability unavailable");
        } else {
          try {
            if (strictUtf8.decode(Buffer.from(part)) !== part)
              fail("shim cwd capability unavailable");
          } catch {
            fail("shim cwd capability unavailable");
          }
        }
      }
      return { name: rel, path: target, text: files[name]! };
    })
    .sort((a, b) => byteOrder(a.path, b.path));
}
function statIfPresent(file: string) {
  try {
    return lstatSync(file);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw cause;
  }
}
function checkedDirectory(directory: string) {
  const info = lstatSync(directory);
  if (info.isSymbolicLink() || !info.isDirectory())
    fail("shim cwd capability unavailable");
}
function writeFiles(cwd: string, targets: FileTarget[]) {
  for (const target of targets) {
    checkProgress();
    checkedDirectory(cwd);
    let directory = cwd;
    for (const part of relative(cwd, dirname(target.path))
      .split(sep)
      .filter(Boolean)) {
      directory = join(directory, part);
      if (!statIfPresent(directory)) {
        try {
          mkdirSync(directory);
        } catch (cause) {
          if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
        }
      }
      checkedDirectory(directory);
    }
    const observed = statIfPresent(target.path);
    if (observed && (observed.isSymbolicLink() || !observed.isFile()))
      fail("shim cwd capability unavailable");
    const fd = openSync(
      target.path,
      constants.O_WRONLY |
        (observed ? 0 : constants.O_CREAT | constants.O_EXCL) |
        (process.platform === "win32"
          ? 0
          : constants.O_NOFOLLOW | constants.O_NONBLOCK),
    );
    try {
      const held = fstatSync(fd);
      if (
        !held.isFile() ||
        (observed && (held.dev !== observed.dev || held.ino !== observed.ino))
      )
        fail("shim cwd capability unavailable");
      if (observed) ftruncateSync(fd, 0);
      writeFileSync(fd, target.text);
    } finally {
      closeSync(fd);
    }
  }
}
function appendWatch(file: string, lane: string, callIndex: number) {
  if (!localAbsolute(file)) throw new Error();
  const flags =
    constants.O_WRONLY |
    constants.O_APPEND |
    (process.platform === "win32"
      ? 0
      : constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let fd: number;
  try {
    fd = openSync(file, flags | constants.O_CREAT | constants.O_EXCL);
  } catch (cause) {
    // Another invocation may have exclusively created the shared append sink.
    if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
    fd = openSync(file, flags);
  }
  try {
    const held = fstatSync(fd);
    const linked = lstatSync(file);
    if (
      !held.isFile() ||
      linked.isSymbolicLink() ||
      !linked.isFile() ||
      held.dev !== linked.dev ||
      held.ino !== linked.ino
    )
      throw new Error();
    const bytes = Buffer.from(
      JSON.stringify({
        lane,
        pid: process.pid,
        argv0: process.argv0,
        callIndex,
      }) + "\n",
    );
    if (writeSync(fd, bytes) !== bytes.length) throw new Error();
  } finally {
    closeSync(fd);
  }
}
function write(stream: Writable, bytes: string | Buffer): Promise<void> {
  const previous = outputFailures.get(stream);
  if (previous) return Promise.reject(previous);
  return new Promise((accept, reject) => {
    let settled = false;
    const finish = (cause?: unknown) => {
      if (settled) return;
      settled = true;
      stream.off("error", onError);
      if (cause != null) reject(cause);
      else accept();
    };
    const onError = (cause: Error) => finish(cause);
    stream.once("error", onError);
    try {
      stream.write(bytes, finish);
    } catch (cause) {
      finish(cause);
    }
  });
}

async function writeAnswer(
  stream: Writable,
  bytes: string | Buffer,
): Promise<void> {
  checkProgress();
  await write(stream, bytes);
  checkProgress();
}

async function startDescendant(
  recordDir: string,
  lane: string,
  holdFile?: true,
): Promise<void> {
  checkProgress();
  let child;
  try {
    const systemRoot = Object.entries(process.env).find(
      ([name]) => name.toUpperCase() === "SYSTEMROOT",
    )?.[1];
    child = spawn(
      process.execPath,
      [
        "--disable-warning=ExperimentalWarning",
        fileURLToPath(new URL("./shim-descendant.ts", import.meta.url)),
        lane,
        recordDir,
        String(process.pid),
        ...(holdFile ? ["hold-file"] : []),
      ],
      {
        detached: process.platform === "win32",
        stdio: "ignore",
        windowsHide: true,
        env:
          process.platform === "win32" && systemRoot !== undefined
            ? { SYSTEMROOT: systemRoot }
            : {},
      },
    );
  } catch {
    return fail("shim descendant did not start");
  }
  let failed = false;
  const onFailure = () => {
    failed = true;
  };
  child.on("error", onFailure);
  child.on("exit", onFailure);
  try {
    child.unref();
    const pid = child.pid;
    const deadline = performance.now() + 5000;
    while (!failed && performance.now() < deadline) {
      checkProgress();
      if (pid !== undefined) {
        try {
          const record = JSON.parse(
            readFileSync(
              join(recordDir, `descendant-${pid}.record.json`),
              "utf8",
            ),
          );
          const namedPid = readFileSync(
            join(recordDir, `descendant-${pid}.pid`),
            "utf8",
          );
          if (
            record.role === "descendant" &&
            record.lane === lane &&
            record.parentPid === process.pid &&
            record.pid === pid &&
            record.heartbeat === `descendant-${pid}.hb` &&
            namedPid === String(pid) &&
            readFileSync(join(recordDir, record.heartbeat)).length > 0
          )
            return;
        } catch {
          /* Publication may still be between its exclusive record/pid/heartbeat writes. */
        }
      }
      await delay(10);
    }
    // Only the enclosing owned Job/namespace may force cleanup; never signal a cached PID here.
    return fail("shim descendant did not start");
  } finally {
    // A spawn error can be queued after the synchronous spawn call.
    await new Promise<void>((accept) => setImmediate(accept));
    child.off("error", onFailure);
    child.off("exit", onFailure);
  }
}

let heartbeat: ReturnType<typeof setInterval> | undefined;
const progress = new AbortController();
const outputFailures = new WeakMap<Writable, Error>();
let releaseLeaf: string | undefined;
function pollRelease(): void {
  if (!progress.signal.aborted && releaseLeaf && statIfPresent(releaseLeaf))
    progress.abort(new Failure("shim released"));
}
function checkProgress(): void {
  pollRelease();
  progress.signal.throwIfAborted();
}
async function duringProgress<T>(work: () => Promise<T>): Promise<T> {
  checkProgress();
  let onAbort: (() => void) | undefined;
  try {
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(progress.signal.reason);
      progress.signal.addEventListener("abort", onAbort, { once: true });
    });
    const pending = Promise.resolve().then(() => {
      checkProgress();
      return work();
    });
    const result = await Promise.race([pending, aborted]);
    checkProgress();
    return result;
  } finally {
    if (onAbort) progress.signal.removeEventListener("abort", onAbort);
  }
}
// Writable errors can follow their callbacks; finally drains that turn before
// removing the guards. Responder-owned resources are outside this lifecycle.
const outputListeners = [process.stdout, process.stderr].map((stream) => {
  const onError = (cause: Error) => {
    outputFailures.set(stream, cause);
    process.exitCode = 70;
    progress.abort(new Failure("shim operation failed"));
  };
  stream.on("error", onError);
  return () => stream.off("error", onError);
});
/**
 * When Claude runs with `--input-format stream-json` and
 * `--replay-user-messages`, echo the incoming user event with `isReplay: true`
 * immediately before the vendor result envelope.
 */
function claudeReplayLine(
  lane: string,
  argv: readonly string[],
  raw: string,
): string | undefined {
  if (lane !== "claude" || !argv.includes("--replay-user-messages"))
    return undefined;
  const streamJsonInput = argv.some(
    (arg, i) => arg === "--input-format" && argv[i + 1] === "stream-json",
  );
  if (!streamJsonInput) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (
    !object(parsed) ||
    parsed.type !== "user" ||
    typeof parsed.uuid !== "string"
  )
    return undefined;
  return JSON.stringify({ ...parsed, isReplay: true }) + "\n";
}

async function main(): Promise<number> {
  // Strip private Windows service PID-retention parameters before env capture or handoff.
  const pidRegistration =
    process.platform === "win32" ? consumePidRegistrationEnv() : undefined;
  const [lane, ...argv] = process.argv.slice(2);
  if (!lane || !["claude", "codex", "copilot", "agy"].includes(lane))
    return fail("unsupported provider");
  const recordDir = process.env.AGENTICS_EVAL_SHIM_DIR;
  if (!recordDir) return fail("shim record directory required");
  try {
    if (!lstatSync(recordDir).isDirectory())
      fail("shim record directory unavailable");
  } catch {
    return fail("shim record directory unavailable");
  }
  if (process.platform === "win32" && pidRegistration !== undefined) {
    try {
      await registerWindowsShimPid(pidRegistration, lane);
    } catch {
      return fail("shim pid reservation failed");
    }
  }
  const cwd = process.cwd(),
    files = cwdFiles(cwd);
  let input: Buffer;
  try {
    input = readFileSync(0);
  } catch {
    return fail("shim stdin failed");
  }
  const raw = promptText(input);
  const replay = claudeReplayLine(lane, argv, raw);
  const stdin: string = lane === "agy" ? JSON.parse(raw).message.content : raw;
  const paths = files.map((file) => file.path);
  const env = Object.fromEntries(
    Object.entries(process.env)
      .filter((pair): pair is [string, string] => pair[1] !== undefined)
      .sort(([a], [b]) => byteOrder(a, b)),
  );
  const stage = fixtureStage({ env, stdin, cwdFiles: paths });
  const identity = stage === "grader" ? graderIdentity(cwd) : undefined;
  const subjectPromptAsset = () => {
    const fromTarget =
      sessionTarget(stdin) ?? /(?:^|\n)Target: ([^\r\n]+?) - /.exec(stdin)?.[1];
    if (fromTarget) return fromTarget;
    if (!paths.includes("prompt.md")) return undefined;
    try {
      return /asset must be exactly "([^"\r\n]*)"/.exec(
        readFileSync(join(cwd, "prompt.md"), "utf8"),
      )?.[1];
    } catch {
      return undefined;
    }
  };
  const asset =
    identity?.asset ??
    /asset must be exactly "([^"\r\n]*)"/.exec(stdin)?.[1] ??
    (stage === "subject" ? subjectPromptAsset() : undefined);
  const place = stage === "subject" ? sessionPlace(argv) : undefined;
  const scenario =
    identity?.scenario ??
    place?.scenario ??
    /scenario must be exactly "([^"\r\n]*)"/.exec(stdin)?.[1] ??
    /(?:^|\n)Scenario heading: ([^\r\n]*)/.exec(stdin)?.[1];
  const configuration =
    identity?.configuration ??
    place?.configuration ??
    /(?:^|\n)Configuration: ([^\r\n]*?)\. Report this exact configuration\./.exec(
      stdin,
    )?.[1] ??
    (stage === "subject" ? "with_skill" : undefined);
  const seq = join(recordDir, "seq");
  try {
    mkdirSync(seq);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "EEXIST")
      return fail("shim sequence failed");
  }
  try {
    if (!lstatSync(seq).isDirectory()) fail("shim sequence failed");
  } catch {
    return fail("shim sequence failed");
  }
  const callIndex = allocate(seq, lane);
  const heartbeatName = `shim-${process.pid}.hb`;
  const beat = () =>
    writeFileSync(join(recordDir, heartbeatName), String(Date.now()));
  try {
    beat();
  } catch {
    return fail("shim heartbeat failed");
  }
  releaseLeaf = join(recordDir, "release");
  heartbeat = setInterval(() => {
    try {
      beat();
      pollRelease();
    } catch {
      progress.abort(new Failure("shim heartbeat failed"));
    }
  }, 100);
  heartbeat.unref();
  const record = {
    role: "shim",
    lane,
    scenario: scenario ?? "",
    configuration: configuration ?? "",
    asset: asset ?? "",
    callIndex,
    argv,
    env: maskEnv(env),
    cwd,
    cwdFiles: files,
    stdin,
    stdinSha256: sha(input),
    pid: process.pid,
    ppid: process.ppid,
    heartbeat: heartbeatName,
  };
  try {
    // Object serialization reorders integer-like keys even after entry sorting.
    const envJson =
      "{" +
      Object.keys(record.env)
        .sort(byteOrder)
        .map(
          (name) =>
            `${JSON.stringify(name)}:${JSON.stringify(record.env[name])}`,
        )
        .join(",") +
      "}";
    const recordJson =
      "{" +
      Object.entries(record)
        .map(
          ([name, value]) =>
            `${JSON.stringify(name)}:${name === "env" ? envJson : JSON.stringify(value)}`,
        )
        .join(",") +
      "}";
    writeFileSync(
      join(recordDir, `${lane}-${callIndex}.record.json`),
      recordJson,
      { flag: "wx" },
    );
  } catch {
    return fail("shim record write failed");
  }
  const index = await identityIndex(seq, lane, [
    asset ?? "",
    scenario ?? "",
    configuration ?? "",
  ]);
  if (env.AGENTICS_EVAL_SHIM_WATCH)
    appendWatch(env.AGENTICS_EVAL_SHIM_WATCH, lane, callIndex);
  checkProgress();
  if (
    lane === "copilot" &&
    argv.length === 1 &&
    argv[0] === "--version" &&
    env.AGENTICS_EVAL_SHIM_COPILOT_VERSION !== undefined
  ) {
    await writeAnswer(
      process.stdout,
      env.AGENTICS_EVAL_SHIM_COPILOT_VERSION + "\n",
    );
    return 0;
  }
  if (env.AGENTICS_EVAL_SHIM_RESPONDER) {
    const answer = await duringProgress(() =>
      respond(env.AGENTICS_EVAL_SHIM_RESPONDER!, {
        lane,
        argv: [...argv],
        cwd,
        cwdFiles: paths,
        stdin,
        env: { ...env },
        pid: process.pid,
        callIndex,
      }),
    );
    const targets = fileTargets(cwd, answer.files);
    await readWhenWired(lane, argv, cwd, stdin, answer);
    if (answer.descendant) {
      await startDescendant(recordDir, lane);
      checkProgress();
    }
    if (answer.delayMs) {
      try {
        await delay(answer.delayMs, undefined, { signal: progress.signal });
      } catch {
        throw progress.signal.reason;
      }
      checkProgress();
    }
    checkProgress();
    writeFiles(cwd, targets);
    if (answer.stdout !== undefined)
      await writeAnswer(process.stdout, answer.stdout);
    else if (answer.text !== undefined) {
      if (replay !== undefined && answer.exit === undefined)
        await writeAnswer(process.stdout, replay);
      await writeAnswer(
        process.stdout,
        encodeVendorOutput(
          lane,
          answer.text,
          argv,
          stage === "subject" && !argv.includes("--ephemeral") ? callIndex : 0,
        ),
      );
    }
    if (answer.stderr !== undefined)
      await writeAnswer(process.stderr, answer.stderr);
    return answer.exit ?? 0;
  }
  const rules = script(env.AGENTICS_EVAL_SHIM_SCRIPT);
  checkProgress();
  const matched = rules.find((r) => r.match.test(stdin));
  const answer: Response = matched
    ? (matched.responses[index] ?? fail("shim script responses exhausted"))
    : { mode: "card" };
  if (answer.mode === "refused-card")
    return fail("shim refused-card capability unavailable");
  await readWhenWired(lane, argv, cwd, stdin, answer);
  if (answer.descendant) {
    await startDescendant(recordDir, lane, answer.holdFile);
    checkProgress();
  }
  if (answer.mode === "exit") return answer.code;
  if (answer.mode === "sleep") {
    try {
      await delay(answer.ms, undefined, { signal: progress.signal });
    } catch {
      throw progress.signal.reason;
    }
    checkProgress();
    return 0;
  }
  if (answer.mode === "raw") {
    await writeAnswer(process.stdout, answer.stdout ?? "");
    await writeAnswer(process.stderr, answer.stderr ?? "");
    return 0;
  }
  const modelAt = argv.indexOf("--model");
  const model = modelAt < 0 ? "fixture" : (argv[modelAt + 1] ?? "fixture");
  const card = {
    provider: lane,
    model,
    requested_model: model,
    asset: asset ?? "skills/fixture/SKILL.md",
    scenario: scenario ?? "happy",
    configuration: configuration ?? "with_skill",
    scores: {
      routing_accuracy: 4,
      workflow_completeness: 4,
      reference_utilization: 4,
      output_quality: 4,
      boundary_discipline: 4,
      pressure_resilience: 4,
    },
    ...(stage === "grader" &&
      stdin.includes("criterion_evidence") && {
        criterion_evidence: fixtureCriteria(cwd),
      }),
    evidence: "deterministic fixture",
    highest_risk: "fixture",
    top_fix: "fixture",
    recommendation: "retest-as-is",
    ...(answer.assertions === undefined
      ? {}
      : { assertions: answer.assertions }),
  };
  if (replay !== undefined) await writeAnswer(process.stdout, replay);
  await writeAnswer(
    process.stdout,
    encodeVendorOutput(lane, JSON.stringify(card), argv),
  );
  return 0;
}

try {
  process.exitCode = await main();
  if (progress.signal.aborted) throw progress.signal.reason;
} catch (cause) {
  process.exitCode = 70;
  await write(
    process.stderr,
    `${cause instanceof Failure ? cause.message : "shim operation failed"}\n`,
  ).catch(() => {});
} finally {
  if (heartbeat) clearInterval(heartbeat);
  await new Promise<void>((accept) => setImmediate(accept));
  for (const remove of outputListeners) remove();
}
