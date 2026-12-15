import { posixNative } from "../../process/posix-native.ts";

/**
 * The skip reason for a test that starts a managed process, or false where it
 * can run. The managed owner is qualified on Windows and on one Linux ABI
 * only; elsewhere every managed launch throws, so such a test would fail
 * instead of saying why it cannot run.
 */
export const ownerUnavailable: string | false = ((): string | false => {
  if (process.platform === "win32") return false;
  if (process.platform === "darwin")
    return "managed process owner is unqualified on Darwin";
  try {
    posixNative();
    return false;
  } catch (error) {
    return `managed process owner unavailable: ${(error as Error).message}`;
  }
})();
