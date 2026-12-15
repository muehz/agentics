import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { parseStrict, type JSONValue } from "../encoding/json-read.ts";
import { nodeFsPath } from "../platform/fs-path.ts";
import { readOpenedFileBounded } from "../storage/read.ts";
import { openRoot, type Root } from "../storage/root.ts";

const limit = 16 * 1024 * 1024;

class InputError extends Error {}

function unreadable(label: string, error?: unknown): InputError {
  if (error instanceof InputError) return error;
  const expected = label === "suite" ? "directory" : "regular file";
  return new InputError(`${label}: expected a readable ${expected}`);
}

export interface QualityInput {
  value: JSONValue;
  sha256: string;
}

function decode(bytes: Buffer, label: string) {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    throw new InputError(`${label}: invalid UTF-8`);
  }
  try {
    // Check keys and values before parseStrict replaces unpaired escapes.
    // In Unicode mode a valid pair is one code point outside this range.
    const surrogate = /[\ud800-\udfff]/u;
    JSON.parse(text, (key, value: unknown) => {
      if (
        surrogate.test(key) ||
        (typeof value === "string" && surrogate.test(value))
      )
        throw new InputError(`${label}: unpaired surrogate`);
      return value;
    });
    return parseStrict(bytes, { foldCase: false });
  } catch (error) {
    if (error instanceof InputError) throw error;
    if (
      error instanceof SyntaxError &&
      error.message.startsWith("duplicate JSON property ")
    )
      throw new InputError(`${label}: duplicate JSON property`);
    throw new InputError(`${label}: invalid JSON`);
  }
}

export function sha256(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

async function readLeaf(
  root: Root,
  label: string,
  name = label,
): Promise<QualityInput> {
  try {
    // Root.open resolves aliases, so check the named entry as well as the handle.
    if (!(await root.lstat(name)).isFile()) throw unreadable(label);
    const handle = await root.open(
      name,
      constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0),
    );
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw unreadable(label);
      if (info.size > limit)
        throw new InputError(`${label}: file exceeds 16 MiB`);
    } catch (error) {
      await handle.close();
      throw error;
    }
    const bytes = await readOpenedFileBounded(handle, label, limit);
    return { value: decode(bytes, label), sha256: sha256(bytes) };
  } catch (error) {
    throw unreadable(label, error);
  }
}

async function withRoot<T>(
  directory: string,
  label: string,
  read: (root: Root) => Promise<T>,
): Promise<T> {
  try {
    // openRoot opens before checking the handle type, which can block on a FIFO.
    if (!(await stat(nodeFsPath(directory))).isDirectory())
      throw unreadable(label);
    const root = await openRoot(directory);
    try {
      return await read(root);
    } finally {
      await root.close();
    }
  } catch (error) {
    throw unreadable(label, error);
  }
}

export async function readSuiteFiles(cwd: string, directory: string) {
  return withRoot(path.resolve(cwd, directory), "suite", async (root) => ({
    inputs: await readLeaf(root, "inputs.json"),
    rubrics: await readLeaf(root, "rubrics.json"),
    taxonomy: await readLeaf(root, "taxonomy.json"),
  }));
}

export async function readQualityFile(
  cwd: string,
  file: string,
  label: "evidence" | "labels",
): Promise<QualityInput> {
  const absolute = path.resolve(cwd, file);
  return withRoot(path.dirname(absolute), label, (root) =>
    readLeaf(root, label, path.basename(absolute)),
  );
}
