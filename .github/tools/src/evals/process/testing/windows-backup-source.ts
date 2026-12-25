import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

function replaceUnique(
  source: string,
  anchor: string,
  replacement: string,
): string {
  assert.equal(
    source.split(anchor).length,
    2,
    `backup fixture anchor must be unique: ${anchor}`,
  );
  return source.replace(anchor, replacement);
}

/** Copy the adapter with either a missing pre-adoption helper or refused Job termination. */
export async function refusedPrimaryAdapter(
  directory: string,
  mode: "missing-helper" | "fallback",
): Promise<string> {
  const sourceDirectory = join(directory, "source");
  await mkdir(sourceDirectory);
  let source = await readFile(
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
  ])
    source = replaceUnique(
      source,
      `from "./${file}"`,
      `from ${JSON.stringify(new URL(`../${file}`, import.meta.url).href)}`,
    );
  source = replaceUnique(
    source,
    'from "../encoding/text.ts"',
    `from ${JSON.stringify(new URL("../../encoding/text.ts", import.meta.url).href)}`,
  );
  source = replaceUnique(
    source,
    'new URL("./windows-launcher.ps1", import.meta.url)',
    `new URL(${JSON.stringify(new URL("../windows-launcher.ps1", import.meta.url).href)})`,
  );
  const helper = 'new URL("./windows-cleanup.ps1", import.meta.url)';
  const url =
    mode === "missing-helper"
      ? pathToFileURL(join(sourceDirectory, "missing-cleanup.ps1"))
      : new URL("../windows-cleanup.ps1", import.meta.url);
  source = replaceUnique(
    source,
    helper,
    `new URL(${JSON.stringify(url.href)})`,
  );
  if (mode === "missing-helper") {
    source = replaceUnique(
      source,
      "native = loadNative();",
      'throw failed("injected pre-adoption binding refusal");',
    );
  } else {
    source = replaceUnique(
      source,
      "operations.terminateJob(ownedJob, 1);",
      'throw failed("injected Job termination refusal");',
    );
    // The parent observes real Job members after the refusal is reported.
    // Hold the best-effort close until the fixture releases those members.
    source = replaceUnique(
      source,
      "setImmediate(() => {",
      "deferJobClose(() => {",
    );
    source += `
let deferredJobClose: (() => void) | undefined;
function deferJobClose(close: () => void) {
  deferredJobClose = close;
}
export function closeDeferredJob(): boolean {
  const close = deferredJobClose;
  deferredJobClose = undefined;
  if (!close) return false;
  close();
  return true;
}
`;
  }
  const output = join(sourceDirectory, "refused-adapter.ts");
  await writeFile(output, source);
  return output;
}
