import {
  loadWindowsKoffi,
  resolveWindowsSystemRoot,
} from "../platform/windows-koffi.ts";

export class WindowsPathCapabilityError extends Error {
  constructor(reason: string) {
    super(`Windows filename classification unavailable: ${reason}`);
    this.name = "WindowsPathCapabilityError";
  }
}

export function queryWindowsDeviceNames(
  names: readonly string[],
  options: { systemRoot?: string } = {},
): boolean[] {
  if (names.length === 0) return [];
  if (process.platform !== "win32")
    throw new WindowsPathCapabilityError("native Windows API required");
  const root = resolveWindowsSystemRoot(options.systemRoot);
  if (!root)
    throw new WindowsPathCapabilityError("absolute SystemRoot is required");
  let native;
  try {
    native = loadWindowsKoffi(root);
  } catch {
    throw new WindowsPathCapabilityError("cannot start native classifier");
  }
  return names.map((name) => native.isDosDeviceName(name));
}

function reservedBase(name: string): boolean {
  const upper = name.replace(/[a-z]/g, (letter) => letter.toUpperCase());
  return /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]|CONIN\$|CONOUT\$)$/.test(
    upper,
  );
}

export function createWindowsPathValidator(
  query: (
    names: readonly string[],
  ) => readonly boolean[] = queryWindowsDeviceNames,
): (path: string) => boolean {
  const cache = new Map<string, boolean>();
  return (path) => {
    if (/[\\:\0]/.test(path)) return false;
    const candidates: string[] = [];
    for (const part of path.split("/")) {
      const base = part.split(/[.:]/, 1)[0]!.replace(/ +$/, "");
      if (!reservedBase(base)) continue;
      if (part === base) return false;
      if (!cache.has(part) && !candidates.includes(part)) candidates.push(part);
    }
    if (candidates.length) {
      const results = query(candidates);
      if (
        results.length !== candidates.length ||
        results.some((value) => typeof value !== "boolean")
      )
        throw new WindowsPathCapabilityError("invalid classifier response");
      candidates.forEach((name, index) => cache.set(name, results[index]!));
    }
    return !path.split("/").some((part) => cache.get(part) === true);
  };
}
