import type { SnapshotEntry } from "./snapshot-contract.ts";
import { normalizeBytes, type RegexMask } from "./normalize.ts";
import type { C4Observation } from "./shims/survivors.ts";

export interface Observation {
  exitCode: number;
  stdout: Buffer;
  stderr: Buffer;
  files: Map<string, SnapshotEntry>;
  records?: Map<string, Buffer>;
  exactRecords?: Map<string, Buffer>;
  c4?: C4Observation;
  root?: string;
}

export interface CompareOptions {
  masks?: readonly RegexMask[];
  /** Avoid normalizing observations twice. */
  alreadyNormalized?: boolean;
}

function firstDifferent(a: Buffer, b: Buffer): number {
  let index = 0;
  while (index < Math.min(a.length, b.length) && a[index] === b[index]) index++;
  return index;
}

/** Compare complete observations after the same normalization on each side. */
export function compareObservations(
  left: Observation,
  right: Observation,
  options: CompareOptions = {},
): string[] {
  const differences: string[] = [];
  const normalized = (bytes: Buffer, root?: string): Buffer =>
    options.alreadyNormalized
      ? bytes
      : normalizeBytes(bytes, { root, extra: options.masks });
  if (left.exitCode !== right.exitCode)
    differences.push(`exit code left=${left.exitCode} right=${right.exitCode}`);
  const leftOut = normalized(left.stdout, left.root),
    rightOut = normalized(right.stdout, right.root);
  const stdoutEqual = Buffer.compare(leftOut, rightOut) === 0;
  if (!stdoutEqual) {
    const index = firstDifferent(leftOut, rightOut);
    differences.push(
      `stdout differs at byte ${index}: left=${JSON.stringify(leftOut.subarray(index, index + 40).toString())} right=${JSON.stringify(rightOut.subarray(index, index + 40).toString())}`,
    );
  }
  const leftErr = normalized(left.stderr, left.root),
    rightErr = normalized(right.stderr, right.root);
  if (!leftErr.equals(rightErr))
    differences.push(
      `stderr differs at byte ${firstDifferent(leftErr, rightErr)}: left=${JSON.stringify(leftErr.toString())} right=${JSON.stringify(rightErr.toString())}`,
    );
  function compareMaps(
    kind: string,
    a: Map<string, SnapshotEntry>,
    b: Map<string, SnapshotEntry>,
    exact = false,
  ): void {
    const names = [...new Set([...a.keys(), ...b.keys()])].sort();
    for (const name of names) {
      const av = a.get(name),
        bv = b.get(name);
      if (av === undefined) differences.push(`${kind} only in right: ${name}`);
      else if (bv === undefined)
        differences.push(`${kind} only in left: ${name}`);
      else if (av.kind !== bv.kind)
        differences.push(
          `${kind} ${name} entry kind left=${av.kind} right=${bv.kind}`,
        );
      else {
        const an = exact ? av.bytes : normalized(av.bytes, left.root),
          bn = exact ? bv.bytes : normalized(bv.bytes, right.root);
        if (Buffer.compare(an, bn) !== 0)
          differences.push(
            `${kind} ${name} differs at byte ${firstDifferent(an, bn)}`,
          );
      }
    }
  }
  compareMaps("file", left.files, right.files);
  const recordEntries = (records?: Map<string, Buffer>) =>
    new Map<string, SnapshotEntry>(
      [...(records ?? [])].map(([name, bytes]) => [
        name,
        { kind: "file", bytes },
      ]),
    );
  compareMaps(
    "record",
    recordEntries(left.records),
    recordEntries(right.records),
  );
  compareMaps(
    "record",
    recordEntries(left.exactRecords),
    recordEntries(right.exactRecords),
    true,
  );
  return differences;
}
