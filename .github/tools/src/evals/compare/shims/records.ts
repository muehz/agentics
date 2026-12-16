import fs from "node:fs";
import { delimiter, isAbsolute, join, parse, sep } from "node:path";
import { decodeValues, type JsonValue } from "../../evidence/json-stream.ts";
import { maskEnv } from "./mask.ts";

export interface DirectoryMask {
  from: string;
  to: string;
}

export interface RecordsOptions {
  argvFileAliases?: readonly {
    lane: "codex";
    callIndex: number;
    valueIndex: number;
    from: string;
    to: string;
  }[];
  /**
   * Substring masks for packet-reader paths inside argv values: each `from`
   * is replaced wherever it appears, raw or in its TOML basic-string escaped
   * form, including inside Codex's `-c` value and Copilot's `@` value.
   */
  argvMasks?: readonly DirectoryMask[];
  /** The label that replaces each record's own working directory in argv. */
  argvCwdMask?: string;
}

type Code =
  | "DIRECTORY"
  | "CAPABILITY"
  | "NONREGULAR"
  | "READ"
  | "CLOSE"
  | "JSON"
  | "DUPLICATE_MEMBER"
  | "SCHEMA"
  | "IDENTITY"
  | "DUPLICATE_RECORD";
type Lane = "claude" | "codex" | "copilot" | "agy";
type Shim = {
  role: "shim";
  lane: Lane;
  scenario: string;
  configuration: string;
  asset: string;
  callIndex: number;
  argv: string[];
  env: Record<string, string>;
  cwd: string;
  cwdFiles: { path: string; sha256: string }[];
  stdin: string;
  stdinSha256: string;
  pid: number;
  ppid: number;
  heartbeat: string;
};
type Descendant = {
  role: "descendant";
  lane: Lane;
  parentPid: number;
  pid: number;
  heartbeat: string;
};
export type RawShimRecord = Shim | Descendant;
type Row = { value: RawShimRecord; ordinal: number };

function fail(code: Code, ordinal: number, cause?: unknown): never {
  throw new Error(
    `shim records ${code}: ${ordinal}`,
    cause === undefined ? undefined : { cause },
  );
}
function capability(cause: unknown): boolean {
  return ["ENOSYS", "ENOTSUP", "EOPNOTSUPP"].includes(
    (cause as NodeJS.ErrnoException | undefined)?.code ?? "",
  );
}
function scalar(value: unknown): value is string {
  return typeof value === "string" && !/[\ud800-\udfff]/u.test(value);
}
function byteOrder(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}
function scalarOrder(a: string, b: string): number {
  const left = Array.from(a, (c) => c.codePointAt(0)!),
    right = Array.from(b, (c) => c.codePointAt(0)!);
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] !== right[i]) return left[i]! - right[i]!;
  }
  return left.length - right.length;
}
function envOrder(a: string, b: string): number {
  return scalarOrder(a.toLowerCase(), b.toLowerCase()) || scalarOrder(a, b);
}
function nativePath(value: unknown): value is string {
  return (
    scalar(value) &&
    value.length > 0 &&
    !value.includes("\0") &&
    isAbsolute(value)
  );
}
function qualifiedPath(value: string, ordinal: number): void {
  if (process.platform === "win32" && !/^[\x20-\x7e]+$/.test(value))
    fail("CAPABILITY", ordinal);
}

function plainDirectory(directory: string): void {
  if (!nativePath(directory)) fail("DIRECTORY", 0);
  qualifiedPath(directory, 0);
  // Check the supplied components, rather than resolving through an existing link.
  const root = parse(directory).root;
  const parts = directory
    .slice(root.length)
    .split(process.platform === "win32" ? /[\\/]/ : /\//);
  let current = root;
  for (const part of ["", ...parts]) {
    if (part === "." || part === "..") fail("DIRECTORY", 0);
    if (part) current = join(current, part);
    try {
      const info = fs.lstatSync(current);
      if (info.isSymbolicLink() || !info.isDirectory()) fail("DIRECTORY", 0);
    } catch (cause) {
      if (
        cause instanceof Error &&
        cause.message === "shim records DIRECTORY: 0"
      )
        throw cause;
      fail(capability(cause) ? "CAPABILITY" : "DIRECTORY", 0, cause);
    }
  }
}

function readEntry(
  path: string,
  ordinal: number,
  directory: boolean,
): Buffer | undefined {
  let info: fs.BigIntStats;
  try {
    info = fs.lstatSync(path, { bigint: true });
  } catch (cause) {
    fail(capability(cause) ? "CAPABILITY" : "READ", ordinal, cause);
  }
  if (
    info.isSymbolicLink() ||
    (directory ? !info.isDirectory() : !info.isFile())
  )
    fail("NONREGULAR", ordinal);
  if (directory) return;
  let fd: number;
  try {
    fd = fs.openSync(
      path,
      fs.constants.O_RDONLY |
        (process.platform === "win32"
          ? 0
          : fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK),
    );
  } catch (cause) {
    fail(capability(cause) ? "CAPABILITY" : "READ", ordinal, cause);
  }
  let data: Buffer | undefined,
    problem: { code: Code; cause?: unknown } | undefined;
  try {
    const held = fs.fstatSync(fd, { bigint: true });
    if (!held.isFile()) problem = { code: "NONREGULAR" };
    else if (held.dev !== info.dev || held.ino !== info.ino)
      problem = { code: "IDENTITY" };
    else data = fs.readFileSync(fd);
  } catch (cause) {
    problem = { code: capability(cause) ? "CAPABILITY" : "READ", cause };
  }
  let closeCause: unknown,
    closeFailed = false;
  try {
    fs.closeSync(fd);
  } catch (cause) {
    closeFailed = true;
    closeCause = cause;
  }
  if (problem)
    fail(
      problem.code,
      ordinal,
      closeFailed
        ? new AggregateError([problem.cause, closeCause])
        : problem.cause,
    );
  if (closeFailed) fail("CLOSE", ordinal, closeCause);
  return data!;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function fields(
  value: Record<string, unknown>,
  names: readonly string[],
  ordinal: number,
): void {
  const keys = Object.keys(value);
  if (
    keys.length !== names.length ||
    names.some((name) => !Object.hasOwn(value, name))
  )
    fail("SCHEMA", ordinal);
}
function safeInt(value: unknown, minimum: number): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value >= minimum
  );
}
function validHash(value: unknown): boolean {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function parseRecord(
  bytes: Buffer,
  name: string,
  ordinal: number,
): Shim | Descendant {
  let values: JsonValue[], text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
    if (text.startsWith("\ufeff")) fail("JSON", ordinal);
    values = [...decodeValues(text)];
    if (values.length !== 1) fail("JSON", ordinal);
  } catch (cause) {
    fail("JSON", ordinal, cause);
  }
  const pending = [values[0]!];
  while (pending.length) {
    const value = pending.pop()!;
    const names = new Set<string>();
    for (const [key, child] of value.members ?? []) {
      if (names.has(key)) fail("DUPLICATE_MEMBER", ordinal);
      names.add(key);
      pending.push(child);
    }
    pending.push(...(value.elements ?? []));
  }
  // The ordered reader replaces lone surrogates. Materialize
  // only after its framing/duplicate checks so original scalar validity survives.
  const value: unknown = JSON.parse(text);
  const strings: unknown[] = [value];
  while (strings.length) {
    const item = strings.pop();
    if (typeof item === "string" && !scalar(item)) fail("SCHEMA", ordinal);
    if (Array.isArray(item)) strings.push(...item);
    else if (object(item)) {
      if (Object.keys(item).some((key) => !scalar(key)))
        fail("SCHEMA", ordinal);
      strings.push(...Object.values(item));
    }
  }
  if (
    !object(value) ||
    !scalar(value.lane) ||
    !["claude", "codex", "copilot", "agy"].includes(value.lane) ||
    !safeInt(value.pid, 1)
  )
    fail("SCHEMA", ordinal);
  if (value.role === "descendant") {
    fields(value, ["role", "lane", "parentPid", "pid", "heartbeat"], ordinal);
    if (
      !safeInt(value.parentPid, 1) ||
      value.heartbeat !== `descendant-${value.pid}.hb` ||
      name !== `descendant-${value.pid}.record.json`
    )
      fail("SCHEMA", ordinal);
    return value as Descendant;
  }
  if (value.role !== "shim") fail("SCHEMA", ordinal);
  fields(
    value,
    [
      "role",
      "lane",
      "scenario",
      "configuration",
      "asset",
      "callIndex",
      "argv",
      "env",
      "cwd",
      "cwdFiles",
      "stdin",
      "stdinSha256",
      "pid",
      "ppid",
      "heartbeat",
    ],
    ordinal,
  );
  if (
    ![
      value.scenario,
      value.configuration,
      value.asset,
      value.cwd,
      value.stdin,
    ].every(scalar) ||
    !safeInt(value.callIndex, 0) ||
    !safeInt(value.ppid, 1) ||
    !validHash(value.stdinSha256) ||
    value.heartbeat !== `shim-${value.pid}.hb` ||
    name !== `${value.lane}-${value.callIndex}.record.json`
  )
    fail("SCHEMA", ordinal);
  if (
    !Array.isArray(value.argv) ||
    !value.argv.every(scalar) ||
    !object(value.env) ||
    !Object.values(value.env).every(scalar) ||
    !Array.isArray(value.cwdFiles)
  )
    fail("SCHEMA", ordinal);
  let previous: string | undefined;
  for (const file of value.cwdFiles) {
    if (!object(file)) fail("SCHEMA", ordinal);
    fields(file, ["path", "sha256"], ordinal);
    if (
      !scalar(file.path) ||
      file.path.includes("\0") ||
      file.path
        .split("/")
        .some((part) => !part || part === "." || part === "..") ||
      isAbsolute(file.path) ||
      !validHash(file.sha256)
    )
      fail("SCHEMA", ordinal);
    if (previous !== undefined && byteOrder(previous, file.path) >= 0)
      fail("SCHEMA", ordinal);
    qualifiedPath(file.path, ordinal);
    previous = file.path;
  }
  qualifiedPath(value.cwd as string, ordinal);
  return value as Shim;
}

function shimOrder(a: Shim, b: Shim): number {
  for (const key of [
    "lane",
    "asset",
    "scenario",
    "configuration",
    "role",
  ] as const) {
    const order = byteOrder(a[key], b[key]);
    if (order) return order;
  }
  return a.callIndex - b.callIndex;
}

const pathControls = new Set([
  "PWD",
  "AGENTICS_EVAL_SHIM_DIR",
  "AGENTICS_EVAL_SHIM_SCRIPT",
  "AGENTICS_EVAL_SHIM_RESPONDER",
  "AGENTICS_EVAL_SHIM_WATCH",
  "AGENTICS_EVAL_QUEUE_STATE",
  "HOME",
  "USERPROFILE",
  "TEMP",
  "TMP",
  "TMPDIR",
]);
/** The TOML basic-string body of `value`, as task-4's argv writes it. */
function tomlEscaped(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i]!;
    const code = value.charCodeAt(i);
    if (char === "\\" || char === '"') {
      out += `\\${char}`;
    } else if (code <= 0x1f || code === 0x7f) {
      out += `\\u${code.toString(16).padStart(4, "0")}`;
    } else {
      out += char;
    }
  }
  return out;
}
/** Replaces every mask occurrence in one left-to-right pass, longest first. */
function maskSubstrings(
  value: string,
  masks: readonly (readonly [string, string])[],
): string {
  if (!masks.length) return value;
  let result = "";
  for (let i = 0; i < value.length;) {
    const hit = masks.find(([from]) => value.startsWith(from, i));
    if (hit) {
      result += hit[1];
      i += hit[0].length;
    } else result += value[i++];
  }
  return result;
}

function boundary(value: string): boolean {
  return value === sep || (process.platform === "win32" && value === "/");
}

/** Read validated shim evidence as one canonical comparison document plus LF. */
export function shimRecordsArtifact(
  recordDir: string,
  masks: readonly DirectoryMask[],
  options: RecordsOptions = {},
): string {
  checkRecordDirectory(recordDir);
  const roots = new Map<string, string>(),
    labels = new Map<string, string>();
  for (const mask of masks) {
    if (!nativePath(mask.from) || !scalar(mask.to) || !mask.to)
      fail("SCHEMA", 0);
    qualifiedPath(mask.from, 0);
    if (
      (roots.has(mask.from) && roots.get(mask.from) !== mask.to) ||
      (labels.has(mask.to) && labels.get(mask.to) !== mask.from)
    )
      fail("SCHEMA", 0);
    roots.set(mask.from, mask.to);
    labels.set(mask.to, mask.from);
  }
  const directories = [...roots].sort(
    ([a], [b]) => b.length - a.length || byteOrder(a, b),
  );
  const pathValue = (
    value: string,
  ): string | { root: string; suffix: string } => {
    for (const [from, to] of directories) {
      if (
        value.startsWith(from) &&
        (value.length === from.length ||
          boundary(value[from.length]!) ||
          boundary(from.at(-1)!))
      )
        return { root: to, suffix: value.slice(from.length) };
    }
    return value;
  };
  const aliases = options.argvFileAliases ?? [],
    bindings = new Set<string>();
  for (const alias of aliases) {
    if (
      alias.lane !== "codex" ||
      !safeInt(alias.callIndex, 0) ||
      !safeInt(alias.valueIndex, 1) ||
      !nativePath(alias.from) ||
      !scalar(alias.to) ||
      !alias.to
    )
      fail("SCHEMA", 0);
    qualifiedPath(alias.from, 0);
    const key = `${alias.callIndex}:${alias.valueIndex}`;
    if (bindings.has(key)) fail("SCHEMA", 0);
    bindings.add(key);
  }
  const argvMasks = options.argvMasks ?? [];
  for (const mask of argvMasks)
    if (!nativePath(mask.from) || !scalar(mask.to) || !mask.to)
      fail("SCHEMA", 0);
  const cwdLabel = options.argvCwdMask;
  if (cwdLabel !== undefined && (!scalar(cwdLabel) || !cwdLabel))
    fail("SCHEMA", 0);
  const substitutions = (cwd: string) => {
    const pairs = new Map<string, string>();
    for (const { from, to } of [
      ...argvMasks,
      ...(cwdLabel === undefined ? [] : [{ from: cwd, to: cwdLabel }]),
    ])
      for (const form of [from, tomlEscaped(from)])
        if (!pairs.has(form)) pairs.set(form, to);
    return [...pairs].sort(
      ([a], [b]) => b.length - a.length || byteOrder(a, b),
    );
  };
  const rows = readShimRecords(recordDir);
  const shims = rows
    .filter(
      (row): row is { value: Shim; ordinal: number } =>
        row.value.role === "shim",
    )
    .sort((a, b) => shimOrder(a.value, b.value));
  const shimIds = new Map(
    shims.map(({ value }, i) => [value.pid, `shim:${i}`]),
  );
  const descendants = rows.filter(
    (row): row is { value: Descendant; ordinal: number } =>
      row.value.role === "descendant",
  );
  const parentOwners = new Set<number>();
  for (const { value, ordinal } of descendants) {
    const parent = shims.find((row) => row.value.pid === value.parentPid);
    if (
      !parent ||
      parent.value.lane !== value.lane ||
      parentOwners.has(value.parentPid) ||
      shimIds.has(value.pid)
    )
      fail("IDENTITY", ordinal);
    parentOwners.add(value.parentPid);
  }
  descendants.sort(
    (a, b) =>
      shims.findIndex((row) => row.value.pid === a.value.parentPid) -
        shims.findIndex((row) => row.value.pid === b.value.parentPid) ||
      byteOrder(a.value.lane, b.value.lane),
  );
  const ids = new Map(shimIds);
  descendants.forEach(({ value }, i) => ids.set(value.pid, `descendant:${i}`));
  const externalIds = new Map<number, string>();
  const parentId = (pid: number): string => {
    if (ids.has(pid)) return ids.get(pid)!;
    if (!externalIds.has(pid))
      externalIds.set(pid, `external:${externalIds.size}`);
    return externalIds.get(pid)!;
  };
  for (const alias of aliases) {
    const row = shims.find(
      (row) =>
        row.value.lane === alias.lane &&
        row.value.callIndex === alias.callIndex,
    );
    if (
      row &&
      (row.value.argv[alias.valueIndex - 1] !== "--output-schema" ||
        row.value.argv[alias.valueIndex] === undefined)
    )
      fail("SCHEMA", 0);
  }
  const shimJson = shims.map(({ value }) => {
    const env = maskEnv(value.env);
    const envJson =
      "{" +
      Object.keys(env)
        .sort(envOrder)
        .map((name) => {
          const control =
            process.platform === "win32" ? name.toUpperCase() : name;
          const original = env[name]!;
          const normalized = /KEY|TOKEN|SECRET|PASSWORD/i.test(name)
            ? original
            : control === "PATH"
              ? original.split(delimiter).map(pathValue)
              : pathControls.has(control)
                ? pathValue(original)
                : original;
          return `${JSON.stringify(name)}:${JSON.stringify(normalized)}`;
        })
        .join(",") +
      "}";
    const markers = value.argv.flatMap((arg, i) =>
      arg === "--output-schema" ? [i] : [],
    );
    const masked = substitutions(value.cwd);
    const argv = value.argv.map((arg, i) => {
      if (value.lane !== "codex") return maskSubstrings(arg, masked);
      const alias = aliases.find(
        (alias) =>
          alias.callIndex === value.callIndex && alias.valueIndex === i,
      );
      if (alias) return arg === alias.from ? { file: alias.to } : arg;
      return markers.length === 1 && markers[0]! + 1 === i
        ? pathValue(arg)
        : maskSubstrings(arg, masked);
    });
    const id = ids.get(value.pid)!;
    const canonical = {
      role: value.role,
      lane: value.lane,
      scenario: value.scenario,
      configuration: value.configuration,
      asset: value.asset,
      callIndex: value.callIndex,
      argv,
      env: null,
      cwd: pathValue(value.cwd),
      cwdFiles: value.cwdFiles,
      stdin: value.stdin,
      stdinSha256: value.stdinSha256,
      pid: id,
      ppid: parentId(value.ppid),
      heartbeat: `${id}.hb`,
    };
    return (
      "{" +
      Object.entries(canonical)
        .map(
          ([key, field]) =>
            `${JSON.stringify(key)}:${key === "env" ? envJson : JSON.stringify(field)}`,
        )
        .join(",") +
      "}"
    );
  });
  const descendantJson = descendants.map(({ value }) => {
    const id = ids.get(value.pid)!;
    return JSON.stringify({
      role: value.role,
      lane: value.lane,
      parentPid: parentId(value.parentPid),
      pid: id,
      heartbeat: `${id}.hb`,
    });
  });
  return (
    `{"shims":[${shimJson.join(",")}],"descendants":[${descendantJson.join(",")}]}` +
    "\n"
  );
}

function checkRecordDirectory(recordDir: string): void {
  plainDirectory(recordDir);
  if (
    process.platform !== "win32" &&
    (!Number.isInteger(fs.constants.O_NOFOLLOW) ||
      !Number.isInteger(fs.constants.O_NONBLOCK))
  )
    fail("CAPABILITY", 0);
}

/** Shared internal raw reader; returned IDs are evidence, never process authority. */
export function readShimRecords(recordDir: string): Row[] {
  checkRecordDirectory(recordDir);
  let names: Buffer[];
  try {
    names = fs
      .readdirSync(recordDir, { encoding: "buffer" })
      .sort(Buffer.compare);
  } catch (cause) {
    fail(capability(cause) ? "CAPABILITY" : "DIRECTORY", 0, cause);
  }
  const rows: Row[] = [];
  for (let i = 0; i < names.length; i++) {
    const ordinal = i + 1,
      raw = names[i]!;
    let name: string;
    try {
      name = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        raw,
      );
    } catch (cause) {
      fail("CAPABILITY", ordinal, cause);
    }
    if (!scalar(name) || !Buffer.from(name).equals(raw))
      fail("CAPABILITY", ordinal);
    qualifiedPath(name, ordinal);
    const data = readEntry(join(recordDir, name), ordinal, name === "seq");
    const sidecar =
      /^(?:shim-([1-9]\d*)\.hb|descendant-([1-9]\d*)\.(?:hb|pid))$/.exec(name);
    if (sidecar && !safeInt(Number(sidecar[1] ?? sidecar[2]), 1))
      fail("SCHEMA", ordinal);
    if (name === "seq" || name === "release" || sidecar) continue;
    if (
      !/^(?:(?:claude|codex|copilot|agy)-\d+|descendant-\d+)\.record\.json$/.test(
        name,
      )
    )
      fail("SCHEMA", ordinal);
    rows.push({ value: parseRecord(data!, name, ordinal), ordinal });
  }
  const seenPids = new Set<string>(),
    invocations = new Set<string>();
  for (const { value, ordinal } of rows) {
    const identity = `${value.role}:${value.pid}`;
    const invocation =
      value.role === "shim" ? `${value.lane}:${value.callIndex}` : undefined;
    if (
      seenPids.has(identity) ||
      (invocation !== undefined && invocations.has(invocation))
    )
      fail("DUPLICATE_RECORD", ordinal);
    seenPids.add(identity);
    if (invocation !== undefined) invocations.add(invocation);
  }
  return rows;
}
