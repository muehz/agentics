import type { ManagedCommand, ManagedSpec } from "./types.ts";
import { requireQualifiedDarwinArch } from "./darwin-libc.ts";
import { startManaged as start } from "./managed.ts";
import { posixAdapter } from "./posix.ts";
import { windowsAdapter } from "./windows.ts";

export type {
  ManagedCommand,
  ManagedSpec,
  ManagedResult,
  ManagedOutput,
  ManagedExit,
} from "./types.ts";
export { lookPath } from "./resolve.ts";

/** Select the qualified native owner and start one command. */
export function startManaged(
  spec: ManagedSpec,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): ManagedCommand {
  if (platform === "win32") return start(spec, windowsAdapter);
  if (platform === "linux") return start(spec, posixAdapter);
  if (platform === "darwin") {
    requireQualifiedDarwinArch(arch, "LE");
    return start(spec, posixAdapter);
  }
  throw new Error("unsupported platform for managed processes");
}
/** Await the same native owner through terminal cleanup. */
export async function runManaged(spec: ManagedSpec) {
  return startManaged(spec).wait();
}
