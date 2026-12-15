import { randomBytes } from "node:crypto";
import { tempDirectory } from "./temp-directory.ts";
import {
  openTempRoot,
  type PromptFile,
  type PromptTempRoot,
} from "./temp-root.ts";

export interface PromptInputOverrides {
  tempDir?: () => Promise<string>;
  name?: () => string;
  openRoot?: (path: string) => Promise<PromptTempRoot>;
}

export interface PromptInput {
  readonly path: string;
  readonly fd: number;
  release(): Promise<void>;
}

function joined(errors: readonly unknown[]): unknown {
  if (errors.length === 1) return errors[0];
  return new AggregateError(
    errors,
    errors
      .map((error) => (error instanceof Error ? error.message : String(error)))
      .join("\n"),
  );
}

function randomName(): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  return (
    "agentics-evals-stdin-" +
    [...randomBytes(26)].map((value) => alphabet[value & 31]).join("")
  );
}

/** Creates one owned prompt descriptor at offset zero and its cleanup function. */
export async function promptInput(
  bytes: Uint8Array,
  overrides: PromptInputOverrides = {},
): Promise<PromptInput> {
  const directory = await (overrides.tempDir ?? tempDirectory)();
  const root = await (overrides.openRoot ?? openTempRoot)(directory);
  let file: PromptFile | undefined;
  let name = "";
  const release = async () => {
    const failures: unknown[] = [];
    if (file) {
      try {
        await file.close();
      } catch (cause) {
        failures.push(cause);
      }
      try {
        await root.removeOwned(name, file);
      } catch (cause) {
        failures.push(cause);
      }
    }
    try {
      await root.close();
    } catch (cause) {
      failures.push(cause);
    }
    if (failures.length) throw joined(failures);
  };
  try {
    name = (overrides.name ?? randomName)();
    if (!/^agentics-evals-stdin-[A-Z2-7]{26}$/.test(name))
      throw new Error("invalid prompt input name");
    await root.verifyRoot();
    file = await root.createExclusive(name);
    await root.verifyRoot();
    await root.verifyLeaf(name, file);
    const written = await file.write(bytes, 0);
    if (written.error !== undefined && written.error !== null)
      throw written.error;
    if (written.bytesWritten !== bytes.byteLength)
      throw new Error("short write");
    await root.verifyRoot();
    await root.verifyLeaf(name, file);
    const last = directory.at(-1);
    const endsInSeparator =
      last === "/" || (process.platform === "win32" && last === "\\");
    return {
      path:
        directory +
        (endsInSeparator ? "" : process.platform === "win32" ? "\\" : "/") +
        name,
      fd: file.fd,
      release,
    };
  } catch (cause) {
    try {
      await release();
    } catch (cleanup) {
      throw joined([cause, cleanup]);
    }
    throw cause;
  }
}
