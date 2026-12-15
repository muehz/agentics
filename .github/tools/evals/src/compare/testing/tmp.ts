import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The temporary directory with links resolved; snapshot roots may not traverse links. */
export const canonicalTmpdir = (): string => realpathSync(tmpdir());

// `os.tmpdir()` reads TMPDIR first on POSIX and TEMP, then TMP, on Windows.
const tmpdirNames = ["TMPDIR", "TEMP", "TMP"] as const;

/**
 * Runs `body` with the temporary directory pointed at a new private one and
 * returns the names starting with `prefix` that it left there. Test files run
 * at the same time create entries in the shared temporary directory, so only
 * a private one shows what this body alone left behind.
 */
export async function leftInPrivateTmpdir(
  prefix: string,
  body: () => Promise<void>,
): Promise<string[]> {
  const dir = mkdtempSync(join(canonicalTmpdir(), "agentics-private-tmp-"));
  const saved = tmpdirNames.map((name) => process.env[name]);
  for (const name of tmpdirNames) process.env[name] = dir;
  try {
    await body();
    return readdirSync(dir)
      .filter((name) => name.startsWith(prefix))
      .sort();
  } finally {
    tmpdirNames.forEach((name, i) => {
      if (saved[i] === undefined) delete process.env[name];
      else process.env[name] = saved[i];
    });
    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
}
