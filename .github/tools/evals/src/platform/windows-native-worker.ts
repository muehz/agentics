import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { childEnvironment } from "./child-environment.ts";

export interface QuerySettings {
  input: string;
  timeout?: number;
  maxBuffer?: number;
  env?: NodeJS.ProcessEnv;
}
export interface QueryResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

export type WindowsPowerShellQuerySettings = {
  input: string;
  encoding: "utf8";
  shell: false;
  windowsHide: true;
  timeout: number;
  maxBuffer: number;
  env?: NodeJS.ProcessEnv;
};

export interface PreparedWindowsPowerShellQuery {
  readonly root: string;
  readonly command: string;
  readonly args: string[];
  readonly settings: WindowsPowerShellQuerySettings;
}

export type WindowsQueryRunner = (
  command: string,
  args: string[],
  settings: WindowsPowerShellQuerySettings & Record<string, unknown>,
) => QueryResult;

/** Validates and returns an absolute drive-qualified Windows SystemRoot, or null. */
export function resolveWindowsSystemRoot(systemRoot?: string): string | null {
  const root = systemRoot ?? process.env.SystemRoot ?? process.env.SYSTEMROOT;
  if (!root || !win32.isAbsolute(root) || !win32.parse(root).root.includes(":"))
    return null;
  return root;
}

/** Builds the canonical PowerShell command, encoded-script argv, and process settings. */
export function prepareWindowsPowerShellQuery(options: {
  root: string;
  script: string;
  input: string;
  timeout: number;
  maxBuffer: number;
  env?: NodeJS.ProcessEnv;
}): PreparedWindowsPowerShellQuery {
  const command = win32.join(
    options.root,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const args = [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-EncodedCommand",
    Buffer.from(options.script, "utf16le").toString("base64"),
  ];
  const settings: WindowsPowerShellQuerySettings = {
    input: options.input,
    encoding: "utf8",
    shell: false,
    windowsHide: true,
    timeout: options.timeout,
    maxBuffer: options.maxBuffer,
    env: childEnvironment(options.env ?? process.env, "win32"),
  };
  return { root: options.root, command, args, settings };
}

// Callers may supply a prepared query or worker settings directly.
function queryLaunchSettings<T extends QuerySettings>(settings: T) {
  return {
    ...settings,
    env: childEnvironment(settings.env ?? process.env, "win32"),
  };
}

/** Executes a prepared Windows native query synchronously through an injected runner, worker, or spawnSync. */
export function executeWindowsPowerShellQuery(
  prepared: PreparedWindowsPowerShellQuery,
  options: {
    run?: WindowsQueryRunner;
    useWorker?: boolean;
    onStartError: (cause: unknown) => never;
  },
): QueryResult {
  try {
    if (options.run)
      return options.run(
        prepared.command,
        prepared.args,
        queryLaunchSettings(prepared.settings),
      );
    if (options.useWorker === false)
      return childProcess.spawnSync(prepared.command, prepared.args, {
        ...queryLaunchSettings(prepared.settings),
        encoding: "utf8",
      });
    return runWindowsNativeQuery(
      prepared.root,
      prepared.command,
      prepared.args,
      prepared.settings,
    );
  } catch (cause) {
    options.onStartError(cause);
  }
}

/** Executes a prepared Windows native query asynchronously through an injected runner or async worker. */
export async function executeWindowsPowerShellQueryAsync(
  prepared: PreparedWindowsPowerShellQuery,
  options: {
    run?: WindowsQueryRunner;
    onStartError: (cause: unknown) => never;
  },
): Promise<QueryResult> {
  try {
    return options.run
      ? options.run(
          prepared.command,
          prepared.args,
          queryLaunchSettings(prepared.settings),
        )
      : await runWindowsNativeQueryAsync(
          prepared.root,
          prepared.command,
          prepared.args,
          prepared.settings,
        );
  } catch (cause) {
    options.onStartError(cause);
  }
}

/** Checks a Windows native query's exit status and parses its UTF-8 (optional BOM) JSON stdout. */
export function parseWindowsPowerShellJson(
  result: QueryResult,
  options: {
    onFailure: (cause: Error) => never;
    onInvalidJson: (cause: unknown) => never;
  },
): unknown {
  if (result.error || result.status !== 0) {
    options.onFailure(
      result.error ?? new Error(result.stderr || `exit ${result.status}`),
    );
  }
  try {
    return JSON.parse(result.stdout.replace(/^\uFEFF/, ""));
  } catch (cause) {
    options.onInvalidJson(cause);
  }
}

const workers = new Map<string, string | null>();
let directory: string | undefined;

// PowerShell enables modern Win32 and System.IO path handling in its host.
const manifest = `<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
 <application xmlns="urn:schemas-microsoft-com:asm.v3"><windowsSettings>
  <longPathAware xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">true</longPathAware>
 </windowsSettings></application>
</assembly>`;

const declarations = String.raw`
[System.Runtime.Serialization.DataContract]
public class WirePart { [System.Runtime.Serialization.DataMember] public ushort[] units; }
[System.Runtime.Serialization.DataContract]
public class WirePath {
 [System.Runtime.Serialization.DataMember] public ushort[] nameUnits;
 [System.Runtime.Serialization.DataMember] public int bytes;
 [System.Runtime.Serialization.DataMember] public bool absolute;
}
[System.Runtime.Serialization.DataContract]
public class WireRequest : WirePath {
 [System.Runtime.Serialization.DataMember] public ushort[] cwdUnits;
 [System.Runtime.Serialization.DataMember] public string operation;
 [System.Runtime.Serialization.DataMember] public bool follow;
 [System.Runtime.Serialization.DataMember] public WirePath[] candidates;
 [System.Runtime.Serialization.DataMember] public WirePart[] prefix;
 [System.Runtime.Serialization.DataMember] public WirePart[] suffix;
 [System.Runtime.Serialization.DataMember] public WirePart[] names;
 [System.Runtime.Serialization.DataMember] public ushort[] sourceUnits;
 [System.Runtime.Serialization.DataMember] public ushort[] destinationUnits;
}
[System.Runtime.Serialization.DataContract]
public class WirePublication {
 [System.Runtime.Serialization.DataMember] public uint code;
 [System.Runtime.Serialization.DataMember] public string message;
}
public static class Program {
 static System.Runtime.Serialization.Json.DataContractJsonSerializer Serializer(System.Type type) {
  return new System.Runtime.Serialization.Json.DataContractJsonSerializer(type, new System.Runtime.Serialization.Json.DataContractJsonSerializerSettings {MaxItemsInObjectGraph=int.MaxValue,EmitTypeInformation=System.Runtime.Serialization.EmitTypeInformation.Never});
 }
 static T Read<T>() { return (T)Serializer(typeof(T)).ReadObject(System.Console.OpenStandardInput()); }
 static void Write<T>(T value) { Serializer(typeof(T)).WriteObject(System.Console.OpenStandardOutput(),value); }
 public static int Main() {
  try {
   System.AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling",false);
   System.AppContext.SetSwitch("Switch.System.IO.BlockLongPaths",false);
   BODY return 0;
  }
  catch(System.Exception error) { System.Console.Error.Write(error.Message); return 1; }
 }
}
`;

function body(script: string): string | undefined {
  if (script.includes("public static class AgenticsFullPath"))
    return String.raw`
var request=Read<WireRequest>();
if(request.cwdUnits!=null&&!AgenticsFullPath.SetCurrentDirectoryW(AgenticsFullPath.Units(request.cwdUnits)))throw new System.Exception("cannot bind native current directory");
Write(System.Array.ConvertAll(request.names,p=>AgenticsFullPath.Resolve(AgenticsFullPath.Units(p.units))));
`;
  if (script.includes("public static class AgenticsPublication"))
    return String.raw`
var request=Read<WireRequest>();
uint code=AgenticsPublication.Run(request.operation,AgenticsPublication.Units(request.sourceUnits),AgenticsPublication.Units(request.destinationUnits));
Write(new WirePublication {code=code,message=AgenticsPublication.Message(code)});
`;
  if (script.includes("public static class AgenticsRootFullPath"))
    return String.raw`
var requests=Read<WireRequest[]>();
Write(System.Array.ConvertAll(requests,r=>AgenticsRootFullPath.Clean(AgenticsRootFullPath.Units(r.nameUnits),System.Array.ConvertAll(r.prefix,p=>AgenticsRootFullPath.Units(p.units)),System.Array.ConvertAll(r.suffix,p=>AgenticsRootFullPath.Units(p.units)))));
`;
  if (script.includes("public static class AgenticsFileInfo"))
    return String.raw`Write(System.Array.ConvertAll(Read<WireRequest[]>(),r=>AgenticsFileInfo.Read(AgenticsFileInfo.Units(r.nameUnits))));`;
  if (script.includes("public static class AgenticsDirectory"))
    return String.raw`
var units=Read<ushort[]>();
var text=System.Environment.GetEnvironmentVariable("AGENTICS_READDIR_LIMIT");
int limit=text==null?0:int.Parse(text,System.Globalization.CultureInfo.InvariantCulture);
Write(AgenticsDirectory.Read(AgenticsDirectory.Units(units),limit));
`;
  if (script.includes("public static class AgenticsLstat")) {
    const setup = String.raw`
var request=Read<WireRequest>();
bool modern=AgenticsWindowsPath.Initialize();
if(request.cwdUnits!=null&&!AgenticsWindowsPath.BindDirectory(AgenticsWindowsPath.Units(request.cwdUnits)))throw new System.Exception("cannot bind native lookup cwd");
int cwdBytes=modern?0:AgenticsWindowsPath.CurrentDirectoryBytes();
`;
    if (script.includes("$request.candidates"))
      return (
        setup +
        String.raw`
var results=new System.Collections.Generic.List<AgenticsLstatResult>();
foreach(var candidate in request.candidates) {
 var name=AgenticsWindowsPath.Prepare(AgenticsWindowsPath.Units(candidate.nameUnits),candidate.bytes,cwdBytes,candidate.absolute,modern);
 var result=AgenticsLstat.Read(name,request.operation,request.follow);
 results.Add(result);
 if(result.operation==""&&!result.directory)break;
}
Write(results.ToArray());
`
      );
    return (
      setup +
      String.raw`
var name=AgenticsWindowsPath.Prepare(AgenticsWindowsPath.Units(request.nameUnits),request.bytes,cwdBytes,request.absolute,modern);
Write(AgenticsLstat.Read(name,request.operation,request.follow));
`
    );
  }
  return undefined;
}

function resolveWorker(
  root: string,
  args: string[],
  compile: (executable: string, argv: string[]) => QueryResult,
): string | null {
  if (process.platform !== "win32") return null;
  const encodedIndex = args.indexOf("-EncodedCommand");
  const encoded = encodedIndex < 0 ? undefined : args[encodedIndex + 1];
  if (!encoded) return null;
  const script = Buffer.from(encoded, "base64").toString("utf16le");
  const types = script.match(
    /Add-Type -TypeDefinition @'\r?\n([\s\S]*?)\r?\n'@/,
  )?.[1];
  const main = body(script);
  if (!types || !main) return null;
  const source = types + "\n" + declarations.replace("BODY", main);
  const key = createHash("sha256")
    .update(root)
    .update(source)
    .update(manifest)
    .digest("hex");
  let executable = workers.get(key);
  if (executable === undefined) {
    executable = null;
    try {
      const framework = ["Framework64", "Framework"]
        .map((kind) => win32.join(root, "Microsoft.NET", kind, "v4.0.30319"))
        .find((folder) => existsSync(win32.join(folder, "csc.exe")));
      if (framework) {
        if (!directory) {
          directory = mkdtempSync(join(tmpdir(), "agentics-native-query-"));
          process.once("exit", () => {
            try {
              rmSync(directory!, {
                recursive: true,
                force: true,
                maxRetries: 3,
                retryDelay: 10,
              });
            } catch {
              /* A scanner may still hold the executable; never change a successful query's exit. */
            }
          });
        }
        const folder = join(directory, key);
        mkdirSync(folder);
        const file = join(folder, "worker.cs");
        const output = join(folder, "worker.exe");
        const manifestFile = join(folder, "worker.manifest");
        writeFileSync(file, source);
        writeFileSync(manifestFile, manifest);
        const compiled = compile(win32.join(framework, "csc.exe"), [
          "/nologo",
          "/target:exe",
          "/platform:anycpu",
          "/codepage:65001",
          "/win32manifest:" + manifestFile,
          "/out:" + output,
          "/reference:" +
            win32.join(framework, "System.Runtime.Serialization.dll"),
          file,
        ]);
        if (compiled.status === 0 && !compiled.error && existsSync(output))
          executable = output;
      }
    } catch {
      /* Hosts without a usable framework retain the original transport. */
    }
    workers.set(key, executable);
  }
  return executable;
}

/** Reuses only fixed interop code; each invocation still makes fresh Win32 observations. */
export function runWindowsNativeQuery(
  root: string,
  command: string,
  args: string[],
  settings: QuerySettings,
): QueryResult {
  const started = Date.now();
  const launch = queryLaunchSettings(settings);
  const budget = settings.timeout ?? 0;
  const remaining = () =>
    budget === 0 ? 0 : Math.max(1, budget - (Date.now() - started));
  const run = (executable: string, argv: string[], input = settings.input) =>
    childProcess.spawnSync(executable, argv, {
      ...launch,
      input,
      encoding: "utf8",
      shell: false,
      windowsHide: true,
      timeout: remaining(),
    });
  const fallback = () => run(command, args);
  const executable = resolveWorker(root, args, (compiler, argv) =>
    run(compiler, argv, ""),
  );
  if (budget !== 0 && Date.now() - started >= budget)
    return {
      status: null,
      stdout: "",
      stderr: "",
      error: Object.assign(new Error("native query timed out"), {
        code: "ETIMEDOUT",
      }),
    };
  if (!executable) return fallback();
  const result = run(executable, []);
  return result.pid === 0 &&
    result.error &&
    !("code" in result.error && result.error.code === "ETIMEDOUT")
    ? fallback()
    : result;
}

function spawnAsync(
  executable: string,
  argv: string[],
  settings: QuerySettings,
  timeoutMs: number,
): Promise<QueryResult & { pid: number }> {
  return new Promise((resolve) => {
    const maxBuffer = settings.maxBuffer ?? 1024 * 1024;
    let error: Error | undefined;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;

    let child: childProcess.ChildProcess;
    try {
      child = childProcess.spawn(executable, argv, {
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
        windowsHide: true,
        env: settings.env,
      });
    } catch (cause) {
      resolve({
        status: null,
        stdout: "",
        stderr: "",
        error: cause instanceof Error ? cause : new Error(String(cause)),
        pid: 0,
      });
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    child.on("close", (status) => {
      if (timer !== undefined) clearTimeout(timer);
      resolve({
        status: error ? null : status,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        ...(error ? { error } : {}),
        pid: child.pid ?? 0,
      });
    });

    const terminate = (message: string, code: string) => {
      if (error) return;
      error = Object.assign(new Error(message), { code });
      child.kill();
    };

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        terminate("native query timed out", "ETIMEDOUT");
      }, timeoutMs);
      timer.unref();
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxBuffer) {
        terminate("stdout maxBuffer length exceeded", "ENOBUFS");
        return;
      }
      stdoutChunks.push(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes > maxBuffer) {
        terminate("stderr maxBuffer length exceeded", "ENOBUFS");
        return;
      }
      stderrChunks.push(chunk);
    });
    child.on("error", (err) => {
      error ??= err;
    });
    child.stdin?.on("error", () => {
      /* Child may exit before consuming stdin. */
    });
    child.stdin?.end(settings.input, "utf8");
  });
}

/**
 * Asynchronous counterpart to `runWindowsNativeQuery` so concurrent Windows
 * staging and rooted-filesystem checks overlap across CPU cores without
 * blocking the Node.js event loop.
 */
export async function runWindowsNativeQueryAsync(
  root: string,
  command: string,
  args: string[],
  settings: QuerySettings,
): Promise<QueryResult> {
  const started = Date.now();
  const launch = queryLaunchSettings(settings);
  const budget = settings.timeout ?? 0;
  const remaining = () =>
    budget === 0 ? 0 : Math.max(1, budget - (Date.now() - started));
  const executable = resolveWorker(root, args, (compiler, argv) =>
    childProcess.spawnSync(compiler, argv, {
      ...launch,
      input: "",
      encoding: "utf8",
      shell: false,
      windowsHide: true,
      timeout: remaining(),
    }),
  );
  const run = (file: string, argv: string[]) =>
    budget !== 0 && Date.now() - started >= budget
      ? {
          status: null,
          stdout: "",
          stderr: "",
          error: Object.assign(new Error("native query timed out"), {
            code: "ETIMEDOUT",
          }),
          pid: 0,
        }
      : spawnAsync(file, argv, launch, remaining());
  if (!executable) return run(command, args);
  const result = await run(executable, []);
  return result.pid === 0 &&
    result.error &&
    !("code" in result.error && result.error.code === "ETIMEDOUT")
    ? run(command, args)
    : result;
}
