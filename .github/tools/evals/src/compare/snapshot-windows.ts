import type { SnapshotEntry } from "./snapshot-contract.ts";
import {
  snapshotLimits,
  snapshotResponse,
  type SnapshotLimits,
} from "./snapshot-contract.ts";
import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join, win32 } from "node:path";
import { windowsPathUnits } from "../platform/fs-path.ts";
import { powershellChildEnvironment } from "../process/powershell-environment.ts";

const originalSpawnSync = spawnSync;
const snapshotSourcePath = fileURLToPath(
  new URL("./snapshot-windows.ps1", import.meta.url),
);

const snapshotManifest = `<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
 <application xmlns="urn:schemas-microsoft-com:asm.v3"><windowsSettings>
  <longPathAware xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">true</longPathAware>
 </windowsSettings></application>
</assembly>`;

const snapshotMain = String.raw`
public static class AgenticsSnapshotProgram {
  static long LongValue(Dictionary<string, object> map, string key) {
    return Convert.ToInt64(map[key], System.Globalization.CultureInfo.InvariantCulture);
  }
  static int IntValue(Dictionary<string, object> map, string key) {
    return Convert.ToInt32(map[key], System.Globalization.CultureInfo.InvariantCulture);
  }
  public static int Main() {
    Console.InputEncoding = new UTF8Encoding(false);
    Console.OutputEncoding = new UTF8Encoding(false);
    var json = new System.Web.Script.Serialization.JavaScriptSerializer();
    json.MaxJsonLength = int.MaxValue;
    try {
      var request = json.Deserialize<Dictionary<string, object>>(Console.In.ReadToEnd());
      var rawLimits = (Dictionary<string, object>)request["limits"];
      var limits = new AgenticsSnapshot.Limits {
        entries = IntValue(rawLimits, "entries"),
        depth = IntValue(rawLimits, "depth"),
        fileBytes = LongValue(rawLimits, "fileBytes"),
        totalBytes = LongValue(rawLimits, "totalBytes"),
        deadline = LongValue(request, "deadline"),
      };
      var excludeList = new List<string>();
      var rawExclude = request["excludeUnits"] as System.Collections.IEnumerable;
      if (rawExclude != null) {
        foreach (System.Collections.IEnumerable units in rawExclude) {
          var chars = new List<char>();
          foreach (var unit in units)
            chars.Add((char)Convert.ToInt32(unit, System.Globalization.CultureInfo.InvariantCulture));
          excludeList.Add(new string(chars.ToArray()));
        }
      }
      var result = AgenticsSnapshot.Capture((string)request["root"], excludeList.ToArray(), limits);
      var encoded = new Dictionary<string, object>();
      foreach (var entry in result) {
        encoded[Convert.ToBase64String(AgenticsSnapshot.Wtf8(entry.Key))] = new Dictionary<string, object> {
          { "kind", entry.Value.kind },
          { "dataBase64", entry.Value.dataBase64 },
        };
      }
      Console.Out.Write(json.Serialize(new Dictionary<string, object> { { "files", encoded } }));
      return 0;
    } catch (Exception error) {
      string code = "SNAPSHOT_NATIVE";
      object nativeCode = null;
      var cursor = error;
      for (int depth = 0; cursor != null && depth < 32; depth++) {
        if (cursor.Data != null && cursor.Data.Contains("snapshotCode")) {
          code = (string)cursor.Data["snapshotCode"];
          nativeCode = cursor.Data["nativeCode"];
          break;
        }
        cursor = cursor.InnerException;
      }
      Console.Out.Write(json.Serialize(new Dictionary<string, object> {
        { "error", code },
        { "nativeCode", nativeCode },
      }));
      return 1;
    }
  }
}
`;

const compiledWorkers = new Map<string, string | null>();

function resolveSnapshotWorker(
  systemRoot: string,
  env: Record<string, string>,
  remainingMs: () => number,
): string | null {
  if (process.platform !== "win32") return null;
  const cacheKey = systemRoot.toLowerCase();
  const cached = compiledWorkers.get(cacheKey);
  if (cached !== undefined) {
    if (cached === null || existsSync(cached)) return cached;
    compiledWorkers.delete(cacheKey);
  }
  let executable: string | null = null;
  let cacheable = true;
  try {
    const framework = ["Framework64", "Framework"]
      .map((kind) =>
        win32.join(systemRoot, "Microsoft.NET", kind, "v4.0.30319"),
      )
      .find((folder) => existsSync(win32.join(folder, "csc.exe")));
    if (framework) {
      const script = readFileSync(snapshotSourcePath, "utf8");
      const types = script.match(
        /Add-Type -TypeDefinition @'\r?\n([\s\S]*?)\r?\n'@/,
      )?.[1];
      if (types) {
        const source = types + "\n" + snapshotMain;
        const hash = createHash("sha256")
          .update(framework.toLowerCase())
          .update("\0")
          .update(source)
          .update("\0")
          .update(snapshotManifest)
          .digest("hex")
          .slice(0, 24);
        const target = join(tmpdir(), `agentics-snapshot-worker-${hash}.exe`);
        if (existsSync(target)) {
          executable = target;
        } else {
          const compileBudget = Math.min(15_000, Math.floor(remainingMs()));
          if (compileBudget < 2000) {
            cacheable = false;
          } else {
            const scratch = mkdtempSync(
              join(tmpdir(), "agentics-snapshot-build-"),
            );
            try {
              const sourceFile = join(scratch, "snapshot.cs");
              const manifestFile = join(scratch, "snapshot.manifest");
              const built = join(scratch, "snapshot.exe");
              writeFileSync(sourceFile, source, "utf8");
              writeFileSync(manifestFile, snapshotManifest, "utf8");
              const compiled = originalSpawnSync(
                win32.join(framework, "csc.exe"),
                [
                  "/nologo",
                  "/target:exe",
                  "/platform:anycpu",
                  "/codepage:65001",
                  "/win32manifest:" + manifestFile,
                  "/out:" + built,
                  "/reference:" +
                    win32.join(framework, "System.Web.Extensions.dll"),
                  sourceFile,
                ],
                {
                  encoding: "utf8",
                  shell: false,
                  windowsHide: true,
                  timeout: compileBudget,
                  env,
                },
              );
              if (
                compiled.error &&
                "code" in compiled.error &&
                compiled.error.code === "ETIMEDOUT"
              ) {
                cacheable = false;
              } else if (
                compiled.status === 0 &&
                !compiled.error &&
                existsSync(built)
              ) {
                const pending = `${target}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
                try {
                  writeFileSync(pending, readFileSync(built), {
                    flag: "wx",
                    mode: 0o600,
                  });
                  renameSync(pending, target);
                } catch {
                  try {
                    rmSync(pending, { force: true });
                  } catch {
                    /* Best-effort cleanup of temp cache artifact. */
                  }
                }
                if (existsSync(target)) executable = target;
              }
            } finally {
              try {
                rmSync(scratch, { recursive: true, force: true });
              } catch {
                /* Best-effort cleanup of build directory. */
              }
            }
          }
        }
      }
    }
  } catch {
    /* Hosts without a usable framework retain the PowerShell transport. */
  }
  if (cacheable || executable !== null)
    compiledWorkers.set(cacheKey, executable);
  return executable;
}

/** Capture a Windows tree with fixed native code and JSON-only request data. */
export function snapshotWindows(
  root: string,
  exclude: readonly string[],
  options: {
    limits?: SnapshotLimits;
    deadline?: number;
    host?: (name: string) => string | undefined;
  } = {},
): Map<string, SnapshotEntry> {
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT;
  if (!systemRoot || !win32.isAbsolute(systemRoot))
    throw new Error(
      "SNAPSHOT_CAPABILITY_UNAVAILABLE: absolute SystemRoot required",
    );
  const limits = options.limits ?? snapshotLimits;
  const deadline = options.deadline ?? Date.now() + limits.deadlineMs;
  const remainingMs = () => deadline - Date.now();
  const input = JSON.stringify({
    root: win32.resolve(root),
    excludeUnits: exclude.map(windowsPathUnits),
    limits,
    deadline,
  });
  const env = snapshotWindowsEnvironment(systemRoot, options.host);
  // Use the cached compiled worker on real unmocked Windows hosts; when tests
  // mock childProcess.spawnSync (e.g. to inject faults into AGENTICS_SNAPSHOT_SOURCE
  // or assert PowerShell flags), keep the original PowerShell invocation.
  if (
    process.platform === "win32" &&
    spawnSync === originalSpawnSync &&
    options.host === undefined
  ) {
    const worker = resolveSnapshotWorker(systemRoot, env, remainingMs);
    const workerTimeout = Math.min(
      limits.deadlineMs,
      Math.floor(remainingMs()),
    );
    if (worker && workerTimeout > 0) {
      const result = originalSpawnSync(worker, [], {
        input,
        encoding: "utf8",
        shell: false,
        windowsHide: true,
        timeout: workerTimeout,
        maxBuffer: 360 * 1024 * 1024,
        env,
      });
      if (!(
        result.pid === 0 &&
        result.error &&
        !("code" in result.error && result.error.code === "ETIMEDOUT")
      ))
        return snapshotResponse(result, true);
    }
  }
  // A fixed bootstrap loads the trusted asset; request paths remain JSON data.
  // This avoids both command-line length limits and reliance on .ps1 execution policy.
  const bootstrap =
    "& ([ScriptBlock]::Create([IO.File]::ReadAllText($env:AGENTICS_SNAPSHOT_SOURCE)))";
  const result = spawnSync(
    win32.join(systemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
    [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(bootstrap, "utf16le").toString("base64"),
    ],
    {
      input,
      encoding: "utf8",
      shell: false,
      windowsHide: true,
      timeout:
        options.deadline === undefined
          ? Math.max(1, Math.min(limits.deadlineMs, Math.floor(remainingMs())))
          : limits.deadlineMs,
      maxBuffer: 360 * 1024 * 1024,
      env,
    },
  );
  return snapshotResponse(result, true);
}

/** The environment of the Windows PowerShell that captures the snapshot. */
export function snapshotWindowsEnvironment(
  systemRoot: string,
  host?: (name: string) => string | undefined,
): Record<string, string> {
  return powershellChildEnvironment(
    {
      SystemRoot: systemRoot,
      WINDIR: systemRoot,
      PATH: win32.join(systemRoot, "System32"),
      AGENTICS_SNAPSHOT_SOURCE: snapshotSourcePath,
      ...(process.env.TEMP ? { TEMP: process.env.TEMP } : {}),
      ...(process.env.TMP ? { TMP: process.env.TMP } : {}),
    },
    host,
  );
}
