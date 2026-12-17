import { createRequire } from "node:module";
import { fromWindowsPathUnits } from "../platform/fs-path.ts";
import { pinnedKoffiVersion } from "../process/koffi-pin.ts";

type TempPathQuery = (capacity: number, output: Buffer) => number;

const require = createRequire(import.meta.url);
const BACKSLASH = 92;
const COLON = 58;
// Win32 documents a maximum return of MAX_PATH + 1. Leave room for the NUL.
const BUFFER_UNITS = 262;
let windowsQuery: TempPathQuery | undefined;

export class TempDirectoryCapabilityError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(`native temporary directory unavailable: ${message}`, options);
    this.name = "TempDirectoryCapabilityError";
  }
}

function bindWindowsQuery(): TempPathQuery {
  try {
    const koffi: typeof import("koffi") = require("koffi");
    if (koffi.version !== pinnedKoffiVersion())
      throw new TempDirectoryCapabilityError(
        `pinned koffi ${pinnedKoffiVersion()}`,
      );

    // The Windows loader supplies its already-loaded Kernel32 system module.
    const kernel32 = koffi.load("kernel32.dll");
    try {
      return kernel32.func("__stdcall", "GetTempPath2W", "uint32_t", [
        "uint32_t",
        "void *",
      ]);
    } catch {
      return kernel32.func("__stdcall", "GetTempPathW", "uint32_t", [
        "uint32_t",
        "void *",
      ]);
    }
  } catch (cause) {
    if (cause instanceof TempDirectoryCapabilityError) throw cause;
    throw new TempDirectoryCapabilityError("native query unavailable", {
      cause,
    });
  }
}

/** Returns the native temporary directory spelling used for prompt files. */
export async function tempDirectory(): Promise<string> {
  if (process.platform !== "win32") return process.env.TMPDIR || "/tmp";

  const query = (windowsQuery ??= bindWindowsQuery());
  const output = Buffer.alloc(BUFFER_UNITS * 2);
  const count = query(BUFFER_UNITS, output);
  if (count === 0)
    throw new TempDirectoryCapabilityError("native query failed");
  if (count >= BUFFER_UNITS || output.readUInt16LE(count * 2) !== 0)
    throw new TempDirectoryCapabilityError("invalid query response");

  const units = Array.from({ length: count }, (_, i) =>
    output.readUInt16LE(i * 2),
  );
  if (units.includes(0))
    throw new TempDirectoryCapabilityError("invalid query response");

  const driveRoot = count === 3 && units[1] === COLON;
  if (!driveRoot && units.at(-1) === BACKSLASH) units.pop();
  return fromWindowsPathUnits(units);
}
