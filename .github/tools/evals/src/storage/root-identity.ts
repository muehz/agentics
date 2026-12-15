import type { BigIntStats } from "node:fs";

/** Compares two file identities by device and inode. */
export const sameFileIdentity = (a: BigIntStats, b: BigIntStats): boolean =>
  a.dev === b.dev && a.ino === b.ino;
