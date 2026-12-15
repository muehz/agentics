import fs from "node:fs/promises";
import path from "node:path";
import {
  canonical,
  expandPathText,
  jsonPaths,
  namedPath,
  pathText,
  strictBase64,
  type NamedPath,
  type RootBindings,
  type TreeEntry,
} from "../encoding/vectors/fixture-inputs.ts";

interface Exit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

interface Request {
  version: 1;
  id: string;
  platform: NodeJS.Platform;
  roots: RootBindings;
  argv: unknown[];
  cwd: NamedPath;
  environment: Record<string, unknown>;
  inputs: unknown;
  trees: unknown;
  controls: unknown;
  codec: string;
  exits: Exit[];
}

interface FixtureCase {
  request: unknown;
  expected: unknown;
  exit: Exit;
}

function normalizeRequest(request: Request): string {
  if (!request.codec || !request.exits.length)
    throw new Error("invalid expectation request");
  for (const [name, binding] of Object.entries(request.roots)) {
    const text = Array.isArray(binding)
      ? String.fromCharCode(...binding)
      : Buffer.isBuffer(binding)
        ? binding.toString()
        : binding;
    if (!name || !(path.isAbsolute(text) || path.win32.isAbsolute(text)))
      throw new Error("expectation roots must be named absolute paths");
  }
  function validatePaths(item: unknown): void {
    if (!item || typeof item !== "object") return;
    if ("$path" in item) {
      const ref = (item as NamedPath).$path;
      if (
        Object.keys(item).join() !== "$path" ||
        !ref ||
        !Object.hasOwn(request.roots, ref.root) ||
        !["bytes", "utf16"].includes(ref.encoding)
      )
        throw new Error("invalid expectation path root");
      const bytes = strictBase64(ref.relative);
      if (ref.encoding === "utf16" && bytes.length % 2)
        throw new Error("invalid expectation UTF16 path");
    }
    for (const child of Object.values(item)) validatePaths(child);
  }
  const normalized = { ...request, roots: Object.keys(request.roots).sort() };
  validatePaths(normalized);
  return canonical(normalized);
}

async function readExpectation(request: Request): Promise<unknown> {
  if (!/^[a-z0-9][a-z0-9-]*(\/[a-z0-9][a-z0-9-]*)*$/.test(request.id))
    throw new Error(`invalid expectation ID ${request.id}`);
  const normalized = normalizeRequest(request);
  const file = new URL(
    `./fixtures/binary-expectations/${request.id}.${request.platform}.json`,
    import.meta.url,
  );
  const label = `${request.id} (${request.platform})`;
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new Error(`missing expectation fixture ${label}`, { cause: error });
    throw error;
  }
  const cases: unknown = JSON.parse(raw);
  if (!Array.isArray(cases))
    throw new Error(`invalid expectation fixture ${label}`);
  const matches = (cases as FixtureCase[]).filter(
    (entry) => canonical(entry.request) === normalized,
  );
  if (matches.length === 0)
    throw new Error(`no exact request in expectation fixture ${label}`);
  if (matches.length > 1)
    throw new Error(`duplicate request in expectation fixture ${label}`);
  const entry = matches[0]!;
  if (
    !entry.exit ||
    !request.exits.some(
      ({ code, signal }) =>
        entry.exit.code === code && entry.exit.signal === signal,
    )
  )
    throw new Error(`unexpected exit in expectation fixture ${label}`);
  return entry.expected;
}

export interface ExpectedJsonOptions {
  id: string;
  base: string;
  roots?: RootBindings;
  resultRoots?: RootBindings;
  input: unknown;
  trees: unknown;
  controls?: unknown;
  args?: string[];
  cwd?: string;
  environment?: Record<string, unknown>;
  outputTrees?: Record<string, { path: string | Buffer; modes?: boolean }>;
  paths?: { text?: string[]; base64?: string[]; omit?: string[] };
  codec?: string;
}

/** Read the JSON and filesystem effects for this exact case on the current platform. */
export async function expectedJson<T = unknown>(
  options: ExpectedJsonOptions,
): Promise<T> {
  const roots = options.roots ?? { case: options.base };
  if (
    Object.keys(options.resultRoots ?? {}).some(
      (name) => !Object.hasOwn(roots, name),
    )
  )
    throw new Error(
      "result binding names must belong to the expectation request",
    );
  const codec = jsonPaths({
    ...options.paths,
    trees: options.outputTrees ? ["effects.*"] : [],
    base64: [
      ...(options.paths?.base64 ?? []),
      ...(options.outputTrees ? ["effects.*.*.target"] : []),
    ],
    omit: [
      ...(options.paths?.omit ?? []),
      "Pid",
      "Pids",
      "report.Pid",
      "report.Pids",
    ],
  });
  const argv = options.args ?? [options.base];
  const expected = await readExpectation({
    version: 1,
    id: options.id,
    platform: process.platform,
    roots,
    argv: jsonPaths({ text: ["*"] }).encode(argv, roots) as unknown[],
    cwd: namedPath(
      "case",
      Buffer.from(path.relative(options.base, options.cwd ?? options.base)),
    ),
    environment: options.environment ?? {},
    inputs: options.input,
    trees: options.trees,
    controls: options.outputTrees
      ? {
          conditions: options.controls ?? {},
          outputTrees: Object.fromEntries(
            Object.entries(options.outputTrees).map(([name, tree]) => [
              name,
              { path: pathText(tree.path, roots), modes: tree.modes ?? true },
            ]),
          ),
        }
      : (options.controls ?? {}),
    codec: options.codec ?? `${options.id}-v1`,
    exits: [{ code: 0, signal: null }],
  });
  return codec.decode(expected, { ...roots, ...options.resultRoots }) as T;
}

interface CliExpectation {
  result: {
    stdout: Buffer;
    stderr: Buffer;
    exitCode: number;
    signal: NodeJS.Signals | null;
    timedOut: false;
  };
  effects: Record<string, TreeEntry[]>;
}

/** Read the CLI streams, status, and filesystem effects for this exact invocation. */
export async function expectedCli(options: {
  id: string;
  base: string;
  args: string[];
  input: unknown;
  trees: unknown;
  outputTrees?: Record<string, string>;
  exits: number[];
  streamPaths: { stdout: boolean; stderr: boolean };
}): Promise<CliExpectation> {
  const roots = { case: options.base };
  const expected = await readExpectation({
    version: 1,
    id: options.id,
    platform: process.platform,
    roots,
    argv: jsonPaths({ text: ["*"] }).encode(options.args, roots) as unknown[],
    cwd: namedPath("case"),
    environment: {},
    inputs: { arguments: options.input },
    trees: options.trees,
    controls: {
      umask: process.umask(),
      outputTrees: Object.fromEntries(
        Object.entries(options.outputTrees ?? {}).map(([name, value]) => [
          name,
          pathText(value, roots),
        ]),
      ),
    },
    codec: "evals-cli-process-and-tree-v1",
    exits: options.exits.map((code) => ({ code, signal: null })),
  });
  const row = expected as {
    result: Omit<CliExpectation["result"], "stdout" | "stderr"> & {
      stdout: unknown;
      stderr: unknown;
    };
    effects: unknown;
  };
  if (
    !row?.result ||
    row.result.timedOut !== false ||
    !options.exits.includes(row.result.exitCode) ||
    row.result.signal !== null
  )
    throw new Error("invalid CLI result");
  const expand = (value: unknown, declared: boolean): Buffer => {
    const bytes = declared ? expandPathText(value, roots) : strictBase64(value);
    if (!Buffer.isBuffer(bytes)) throw new Error("invalid CLI byte stream");
    return bytes;
  };
  return {
    result: {
      ...row.result,
      stdout: expand(row.result.stdout, options.streamPaths.stdout),
      stderr: expand(row.result.stderr, options.streamPaths.stderr),
    },
    effects: jsonPaths({ base64: ["*.*.target"], trees: ["*"] }).decode(
      row.effects,
      roots,
    ) as unknown as Record<string, TreeEntry[]>,
  };
}
