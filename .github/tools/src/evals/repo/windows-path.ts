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
  const len = name.length;
  // CON/PRN/AUX/NUL (3), COM1..9/¹²³/LPT1..9/¹²³ (4), CONIN$ (6), CONOUT$ (7).
  if (len < 3 || len > 7 || len === 5) return false;
  let c0 = name.charCodeAt(0);
  if (c0 >= 97 && c0 <= 122) c0 -= 32;
  if (c0 !== 67 && c0 !== 80 && c0 !== 65 && c0 !== 78 && c0 !== 76)
    return false;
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
    const checkedParts: string[] = [];
    let pos = 0;
    const len = path.length;
    while (pos <= len) {
      const slash = path.indexOf("/", pos);
      const end = slash === -1 ? len : slash;
      const part = path.slice(pos, end);
      pos = end + 1;

      let baseEnd = part.length;
      for (let i = 0; i < part.length; i++) {
        const ch = part.charCodeAt(i);
        if (ch === 46 /* '.' */ || ch === 58 /* ':' */) {
          baseEnd = i;
          break;
        }
      }
      while (baseEnd > 0 && part.charCodeAt(baseEnd - 1) === 32) baseEnd--;
      const base = baseEnd === part.length ? part : part.slice(0, baseEnd);
      if (!reservedBase(base)) {
        if (slash === -1) break;
        continue;
      }
      if (part === base) return false;
      checkedParts.push(part);
      if (!cache.has(part) && !candidates.includes(part)) candidates.push(part);
      if (slash === -1) break;
    }
    if (checkedParts.length === 0) return true;
    if (candidates.length) {
      const results = query(candidates);
      if (
        results.length !== candidates.length ||
        results.some((value) => typeof value !== "boolean")
      )
        throw new WindowsPathCapabilityError("invalid classifier response");
      candidates.forEach((name, index) => cache.set(name, results[index]!));
    }
    return !checkedParts.some((part) => cache.get(part) === true);
  };
}
