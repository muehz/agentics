import { spawnSync } from "node:child_process";
import path from "node:path";

const BACKUP_PRIVILEGES = new Set(["SeBackupPrivilege", "SeRestorePrivilege"]);

/**
 * True when `whoami /priv` text lists SeBackupPrivilege or SeRestorePrivilege
 * with the state Enabled. A disabled or absent privilege, or output in
 * another language, reads as false so that no test skips on a guess.
 */
export function parseBackupPrivilege(whoamiPriv: string): boolean {
  for (const line of whoamiPriv.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/);
    const name = fields[0];
    if (name === undefined || !BACKUP_PRIVILEGES.has(name)) continue;
    if (fields[fields.length - 1] === "Enabled") return true;
  }
  return false;
}

let cached: boolean | undefined;

/**
 * Whether this process holds an enabled backup or restore privilege. An
 * elevated administrator token (the hosted Windows runner's) does and defeats
 * per-user deny ACEs and share-none holders for backup-intent reads; a
 * filtered token does not. False on a non-Windows host or when the command
 * fails.
 */
export function hasBackupPrivilege(): boolean {
  if (cached !== undefined) return cached;
  cached = false;
  if (process.platform !== "win32") return cached;
  const systemRoot = process.env["SystemRoot"] ?? process.env["WINDIR"];
  if (systemRoot === undefined) return cached;
  const result = spawnSync(
    path.join(systemRoot, "System32", "whoami.exe"),
    ["/priv"],
    { encoding: "utf8", timeout: 30_000, windowsHide: true },
  );
  if (result.error !== undefined || result.status !== 0) return cached;
  cached = parseBackupPrivilege(result.stdout);
  return cached;
}

/** What the operation threw or rejected with, or undefined when it succeeded. */
export async function operationFailure(
  operation: () => unknown | Promise<unknown>,
): Promise<{ error: unknown } | undefined> {
  try {
    await operation();
    return undefined;
  } catch (error) {
    return { error };
  }
}

/** True when the operation throws or rejects. */
export async function operationFails(
  operation: () => unknown | Promise<unknown>,
): Promise<boolean> {
  return (await operationFailure(operation)) !== undefined;
}

/**
 * The reason to skip a denial or exclusivity assertion, or false to run it.
 * `enforced` is whether the subject's own open or create failed the way the
 * assertion expects (the expected error, not any throw). The assertion is
 * skipped only when this token also has a backup privilege; on a token
 * without one it always runs, so a broken ACE or holder helper fails the
 * test instead of passing as a skip.
 */
export function backupSkipReason(
  enforced: boolean,
  what: string,
  privileged: boolean = hasBackupPrivilege(),
): string | false {
  if (enforced || !privileged) return false;
  return `${what} is not enforced for this subject on a token with SeBackupPrivilege or SeRestorePrivilege enabled`;
}
