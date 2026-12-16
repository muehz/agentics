import type { Root } from "./root.ts";

/** Closes a read-only root without replacing the read result. */
export async function closeQuietly(root: Root): Promise<void> {
  try {
    await root.close();
  } catch {
    // The read result has already been decided.
  }
}
