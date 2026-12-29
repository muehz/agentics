// Collect only files created under the failed Go targets during this fuzz run.
import { hash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FuzzTarget } from "./ci-fuzz.ts";

interface Result extends FuzzTarget {
  readonly outcome: string;
  readonly corpusId: string | null;
  readonly unsafeLog: boolean;
}

class UnsafeCorpus extends Error {
  constructor() {
    super("unsafe corpus entry");
  }
}

function directoryOnly(dir: string) {
  if (!fs.lstatSync(dir).isDirectory()) throw new UnsafeCorpus();
}

function inventory(root: string) {
  directoryOnly(path.dirname(root));
  directoryOnly(root);
  const files = new Set<string>();
  function visit(dir: string) {
    for (const entry of fs.readdirSync(path.join(root, dir), {
      withFileTypes: true,
    })) {
      const file = path.posix.join(dir, entry.name);
      if (entry.isSymbolicLink()) throw new UnsafeCorpus();
      if (entry.isDirectory()) visit(file);
      else if (/(^|\/)testdata\/fuzz\//.test(file)) {
        if (!entry.isFile() || fs.lstatSync(path.join(root, file)).nlink !== 1)
          throw new UnsafeCorpus();
        files.add(file);
      }
    }
  }
  visit(".");
  return files;
}

/** Snapshot module-relative paths before starting any fuzz targets. */
export function captureCorpus(repoRoot: string) {
  const root = path.resolve(repoRoot, "hooks/go");
  try {
    return { root, files: inventory(root) };
  } catch {
    throw new UnsafeCorpus();
  }
}

// A Go v1 corpus consists of a header and one typed value per line. Reject
// extra text without interpreting any of the literal values.
function corpusData(bytes: Buffer, id: string) {
  if (/^[0-9a-f]{16}$/.test(id) && !hash("sha256", bytes, "hex").startsWith(id))
    return false;
  const [version, ...values] = bytes.toString().split("\n");
  return (
    version === "go test fuzz v1" &&
    values.pop() === "" &&
    values.length > 0 &&
    values.every((value) =>
      /^(?:\[\]byte|string|rune|byte|bool|u?int(?:8|16|32|64)?|float(?:32|64)|math\.Float(?:32|64)frombits)\(.+\)$/.test(
        value,
      ),
    )
  );
}

type Collection =
  | { ok: true; directory: string | null; paths: string[] }
  | { ok: false; reason: string };

/** Preserve the runner's outcomes when a separate collection error blocks upload. */
export function collectCrashers(
  before: ReturnType<typeof captureCorpus>,
  results: readonly Result[],
  runnerTemp: string,
  log = "",
): Collection {
  if (
    log.includes("AGX_SYNTH_SECRET_MARKER_7F3A9C") ||
    results.some((result) => result.unsafeLog)
  )
    return { ok: false, reason: "unsafe fuzz log" };
  try {
    const expected = new Set<string>();
    for (const { packagePath, name, corpusId, outcome } of results) {
      if (corpusId === null) continue;
      if (
        outcome !== "failure" ||
        !/^(?:\.|[\w-][\w.-]*(?:\/[\w-][\w.-]*)*)$/.test(packagePath) ||
        !/^Fuzz(?!\p{Ll})[\p{L}\p{Nd}_]*$/u.test(name) ||
        !/^[a-zA-Z0-9_]+$/.test(corpusId)
      )
        return { ok: false, reason: "invalid crash report" };
      const file = path.posix.join(
        packagePath,
        "testdata/fuzz",
        name,
        corpusId,
      );
      if (before.files.has(file))
        return { ok: false, reason: "pre-existing corpus input" };
      expected.add(file);
    }
    const files = inventory(before.root);
    for (const file of files) {
      if (!before.files.has(file) && !expected.has(file))
        return { ok: false, reason: "unexpected corpus file" };
    }
    const paths = [...expected];
    if (!paths.length) return { ok: true, directory: null, paths };
    if (paths.some((file) => !files.has(file)))
      return { ok: false, reason: "missing corpus input" };
    const inputs = new Map<string, Buffer>();
    for (const file of paths) {
      const bytes = fs.readFileSync(path.join(before.root, file));
      if (!corpusData(bytes, path.basename(file)))
        return { ok: false, reason: "invalid corpus data" };
      inputs.set(file, bytes);
    }
    directoryOnly(runnerTemp);
    const directory = fs.mkdtempSync(path.join(runnerTemp, "fuzz-crashers-"));
    for (const [file, bytes] of inputs) {
      const dest = path.join(directory, file);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, bytes, { flag: "wx" });
    }
    return { ok: true, directory, paths };
  } catch (error) {
    return {
      ok: false,
      reason:
        error instanceof UnsafeCorpus
          ? error.message
          : "corpus collection failed",
    };
  }
}
