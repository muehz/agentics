import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

function replaceUnique(
  source: string,
  anchor: string,
  replacement: string,
): string {
  assert.equal(
    source.split(anchor).length,
    2,
    `startup fixture anchor must be unique: ${anchor}`,
  );
  return source.replace(anchor, replacement);
}

async function copyAdapter(sourceDirectory: string, launcherPath: string) {
  let adapter = await readFile(
    new URL("../windows.ts", import.meta.url),
    "utf8",
  );
  for (const file of [
    "powershell-environment.ts",
    "resolve.ts",
    "types.ts",
    "windows-job-ledger.ts",
    "windows-native.ts",
    "windows-native-launcher.ts",
  ]) {
    adapter = replaceUnique(
      adapter,
      `from "./${file}"`,
      `from ${JSON.stringify(new URL(`../${file}`, import.meta.url).href)}`,
    );
  }
  adapter = replaceUnique(
    adapter,
    'from "../encoding/text.ts"',
    `from ${JSON.stringify(new URL("../../encoding/text.ts", import.meta.url).href)}`,
  );
  adapter = replaceUnique(
    adapter,
    'new URL("./windows-cleanup.ps1", import.meta.url)',
    `new URL(${JSON.stringify(new URL("../windows-cleanup.ps1", import.meta.url).href)})`,
  );
  adapter = replaceUnique(
    adapter,
    'new URL("./windows-launcher.ps1", import.meta.url)',
    `new URL(${JSON.stringify(pathToFileURL(launcherPath).href)})`,
  );
  return { adapter, adapterPath: join(sourceDirectory, "held-adapter.ts") };
}

/** Copy the exact adapter, holding its launcher only after Job assignment. */
export async function heldStartupAdapter(directory: string): Promise<string> {
  const sourceDirectory = join(directory, "source");
  await mkdir(sourceDirectory);
  const launcherPath = join(sourceDirectory, "held-launcher.ps1");
  const readiness = "  $stage = 'await readiness'";
  const launcher = await readFile(
    new URL("../windows-launcher.ps1", import.meta.url),
    "utf8",
  );
  await writeFile(
    launcherPath,
    replaceUnique(
      launcher,
      readiness,
      "  [IO.File]::WriteAllText([IO.Path]::Combine($status,'startup-held'),'held')\n  [Threading.Thread]::Sleep(4000)\n" +
        readiness,
    ),
  );
  const { adapter, adapterPath } = await copyAdapter(
    sourceDirectory,
    launcherPath,
  );
  await writeFile(adapterPath, adapter);
  return fileURLToPath(pathToFileURL(adapterPath));
}

type HandshakeFixture =
  | "exited-launcher"
  | "exited-target"
  | "released-target"
  | "wrong-receipt"
  | "missing-receipt"
  | "bad-target"
  | "post-ready-reject";

/** Retain the actual startup code and inject only the requested handshake fault. */
export async function handshakeFixtureAdapter(
  directory: string,
  mode: HandshakeFixture,
): Promise<string> {
  const sourceDirectory = join(directory, "source");
  await mkdir(sourceDirectory);
  const launcherPath = join(sourceDirectory, "handshake-launcher.ps1");
  let launcher = await readFile(
    new URL("../windows-launcher.ps1", import.meta.url),
    "utf8",
  );
  let { adapter, adapterPath } = await copyAdapter(
    sourceDirectory,
    launcherPath,
  );
  const readyReader =
    "    $targetReadyPath = [IO.Path]::Combine($status,'target.ready')";
  if (mode === "exited-launcher") {
    // Let Node flush the launcher's stdio before the adapter reads the receipt.
    const receipt =
      'const receiptStage = "invalid target acknowledgement receipt";';
    adapter = replaceUnique(
      adapter,
      receipt,
      "await rawExit; await new Promise(resolve => setImmediate(resolve));\n      " +
        receipt,
    );
  } else if (mode === "exited-target" || mode === "released-target") {
    launcher = replaceUnique(
      launcher,
      readyReader,
      "    if ($targetApi::WaitForSingleObject($targetProcess,5000) -ne 0) { throw 'fixture target did not exit' }\n" +
        (mode === "released-target"
          ? "    if (-not $targetApi::CloseHandle($targetProcess)) { throw 'fixture could not release target' }\n    $targetProcess = [IntPtr]::Zero\n"
          : "") +
        "    Publish-TargetRecord 'target-signaled' '1'\n" +
        readyReader,
    );
    const duplicate = "const targetHandle = native.duplicateFrom(";
    adapter = replaceUnique(
      adapter,
      duplicate,
      'await waitForStartupFile("target-signaled", 1, "fixture target signal missing");\n      ' +
        duplicate,
    );
    if (mode === "released-target") {
      const acknowledgement = 'await publish("target.ready", {';
      adapter = replaceUnique(
        adapter,
        acknowledgement,
        `await writeFile(${JSON.stringify(join(directory, "fixture-target-ready-attempt"))}, "attempt", { flag: "wx" });\n      ` +
          acknowledgement,
      );
      const receipt =
        "[IO.File]::Move($targetReadyPath,[IO.Path]::Combine($status,'target.accepted'))";
      const witness = join(directory, "fixture-target-accepted").replaceAll(
        "'",
        "''",
      );
      launcher = replaceUnique(
        launcher,
        receipt,
        receipt + `\n    [IO.File]::WriteAllText('${witness}','accepted')`,
      );
    }
  } else if (mode === "bad-target") {
    launcher = replaceUnique(
      launcher,
      "Publish-TargetRecord 'pid' $targetPid",
      "Publish-TargetRecord 'pid' '1'",
    );
  } else if (mode === "post-ready-reject") {
    adapter = replaceUnique(
      adapter,
      'const targetStage = "invalid target identity";',
      `for (;;) {
        checkStartup();
        try {
          if (await readFile(${JSON.stringify(join(directory, "reject-startup"))}, "utf8") === "reject")
            throw failed("fixture post-ready rejection");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        await delay(20);
      }
      const targetStage = "invalid target identity";`,
    );
  } else {
    launcher = replaceUnique(
      launcher,
      readyReader,
      "    while (-not [IO.File]::Exists([IO.Path]::Combine($status,'receipt-release'))) {\n" +
        "      if ($startupClock.ElapsedMilliseconds -ge $startupLimit) { throw 'fixture receipt barrier timed out' }\n" +
        "      [Threading.Thread]::Sleep(10)\n    }\n" +
        readyReader,
    );
    const afterPublish =
      'const receiptStage = "invalid target acknowledgement receipt";';
    adapter = replaceUnique(
      adapter,
      afterPublish,
      (mode === "missing-receipt"
        ? 'await rm(path.join(directory, "target.ready"));'
        : 'await writeFile(path.join(directory, "target.ready"), "{}");') +
        '\n      await writeFile(path.join(directory, "receipt-release"), "1");\n      ' +
        afterPublish,
    );
    if (mode === "missing-receipt")
      adapter = replaceUnique(
        adapter,
        "readyTimeoutMs = 30_000",
        "readyTimeoutMs = 6_000",
      );
  }
  await writeFile(launcherPath, launcher);
  await writeFile(adapterPath, adapter);
  return adapterPath;
}
