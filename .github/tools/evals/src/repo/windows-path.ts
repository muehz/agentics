import {
  executeWindowsPowerShellQuery,
  parseWindowsPowerShellJson,
  prepareWindowsPowerShellQuery,
  resolveWindowsSystemRoot,
} from "../platform/windows-native-worker.ts";
import { win32 } from "node:path";
import { loadWindowsKoffi } from "../platform/windows-koffi.ts";
import { powershellChildEnvironment } from "../process/powershell-environment.ts";

export class WindowsPathCapabilityError extends Error {
  constructor(reason: string) {
    super(`Windows filename classification unavailable: ${reason}`);
    this.name = "WindowsPathCapabilityError";
  }
}

interface QueryResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}
type Runner = (
  command: string,
  args: string[],
  options: Record<string, unknown>,
) => QueryResult;

// Names enter only through stdin; the native call classifies strings without opening devices.
const classifierSource = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AgenticsDeviceName {
  [DllImport("ntdll.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
  public static extern uint RtlIsDosDeviceName_U(string name);
}
'@
$names = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$results = @($names | ForEach-Object { [AgenticsDeviceName]::RtlIsDosDeviceName_U([string]$_) -ne 0 })
ConvertTo-Json -InputObject $results -Compress
`;

/** The environment of the Windows PowerShell that classifies device names. */
export function windowsPathEnvironment(
  systemRoot: string,
  host?: (name: string) => string | undefined,
): Record<string, string> {
  return powershellChildEnvironment(
    {
      SystemRoot: systemRoot,
      WINDIR: systemRoot,
      PATH: win32.join(systemRoot, "System32"),
      ...(process.env.TEMP ? { TEMP: process.env.TEMP } : {}),
      ...(process.env.TMP ? { TMP: process.env.TMP } : {}),
    },
    host,
  );
}

export function queryWindowsDeviceNames(
  names: readonly string[],
  options: {
    systemRoot?: string;
    run?: Runner;
    host?: (name: string) => string | undefined;
  } = {},
): boolean[] {
  if (names.length === 0) return [];
  const root = resolveWindowsSystemRoot(options.systemRoot);
  if (!root)
    throw new WindowsPathCapabilityError("absolute SystemRoot is required");
  if (!options.run && process.platform === "win32") {
    let native;
    try {
      native = loadWindowsKoffi(root);
    } catch {
      throw new WindowsPathCapabilityError("cannot start native classifier");
    }
    return names.map((name) => native.isDosDeviceName(name));
  }
  const prepared = prepareWindowsPowerShellQuery({
    root,
    script: classifierSource,
    input: JSON.stringify(names),
    timeout: 10000,
    maxBuffer: 1024 * 1024,
    env: windowsPathEnvironment(root, options.host),
  });
  const result = executeWindowsPowerShellQuery(prepared, {
    run: options.run,
    useWorker: false,
    onStartError: () => {
      throw new WindowsPathCapabilityError("cannot start native classifier");
    },
  });
  const values = parseWindowsPowerShellJson(result, {
    onFailure: () => {
      throw new WindowsPathCapabilityError(
        "PowerShell native classifier failed",
      );
    },
    onInvalidJson: () => {
      throw new WindowsPathCapabilityError("invalid classifier response");
    },
  });
  if (
    !Array.isArray(values) ||
    values.length !== names.length ||
    values.some((value) => typeof value !== "boolean")
  )
    throw new WindowsPathCapabilityError("invalid classifier response");
  return values;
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
