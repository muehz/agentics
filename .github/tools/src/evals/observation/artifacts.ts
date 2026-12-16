import {
  artifactStageName,
  maxArtifactBytes,
  maxArtifactTotalBytes,
} from "../evidence/artifacts.ts";
import type { Artifact, ArtifactDeclaration } from "../evidence/bindings.ts";
import { digest } from "../evidence/validate.ts";
import { isNotExist } from "../platform/fs-error.ts";
import { message } from "../platform/error-message.ts";
import {
  providerSecrets,
  type EnvSecret,
  type ParentEnv,
} from "../provider/environment.ts";
import { maxRawOutputBytes, redactSecrets } from "../provider/redaction.ts";
import type { Lane } from "../provider/types.ts";
import { publishMetadata } from "../storage/publication.ts";
import { openRoot, type Root } from "../storage/root.ts";

/** Reads controlled inputs while preserving alias and case checks. */
export type InputReader = (
  root: Root,
  rel: string,
  maxBytes: number,
) => Promise<Uint8Array>;

/** Binds declarations to capture records and an execution-wide byte budget. */
export interface ArtifactStage {
  declarations: readonly ArtifactDeclaration[];
  records: Artifact[];
  /** Shared by every stage that draws on the same evidence budget. */
  totalBytes: { value: number };
  /**
   * Sees the raw digest from the capture read and the final published record,
   * avoiding a second read of provider-controlled output.
   */
  captureProof?: (
    declaration: ArtifactDeclaration,
    record: Artifact,
    rawDigest: string,
  ) => void;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(b);
}

/** Refuses changes to supplied files before capturing outputs. */
export async function verifyInputs(
  root: Root,
  files: ReadonlyMap<string, Uint8Array>,
  read: InputReader,
): Promise<void> {
  for (const [name, original] of files) {
    let actual: Uint8Array = new Uint8Array();
    let failed = false;
    try {
      actual = await read(root, name, maxRawOutputBytes);
    } catch {
      failed = true;
    }
    if (failed || !sameBytes(actual, original))
      throw new Error(`observation artifact staged input changed: ${name}`);
  }
}

/** Compares raw outputs and publishes redacted immutable evidence. */
export async function captureArtifacts(
  root: Root,
  files: ReadonlyMap<string, Uint8Array>,
  output: string,
  stage: string,
  request: ArtifactStage,
  secrets: readonly EnvSecret[],
  read: InputReader,
): Promise<void> {
  await verifyInputs(root, files, read);
  for (const [i, declaration] of request.declarations.entries()) {
    let data: Uint8Array = new Uint8Array();
    let present = true;
    try {
      data = await read(root, declaration.path, maxArtifactBytes);
    } catch (cause) {
      if (!isNotExist(cause)) {
        const text = cause instanceof Error ? cause.message : String(cause);
        throw new Error(
          `observation artifact capture ${declaration.path}: ${text}`,
          { cause },
        );
      }
      present = false;
    }
    const matches =
      present &&
      sameBytes(data, files.get(declaration.source) ?? new Uint8Array());
    let rawDigest = "";
    if (present && request.captureProof) rawDigest = digest(data);
    // Redact after the source comparison and before size, digest, and
    // publication, so every stored byte and every record field agree.
    if (present) data = redactSecrets(data, secrets).data;
    const file = artifactStageName(stage, i);
    const record: Artifact = {
      file,
      source: declaration.source,
      path: declaration.path,
      assertion_id: declaration.assertion_id,
      present,
      bytes: 0,
      sha256: "",
      matches,
    };
    if (present) {
      request.totalBytes.value += data.byteLength;
      if (request.totalBytes.value > maxArtifactTotalBytes)
        throw new Error("observation artifact captures exceed total limit");
      record.bytes = data.byteLength;
      record.sha256 = digest(data);
      await publishMetadata(output, file, data);
    }
    request.records.push(record);
    request.captureProof?.(declaration, record, rawDigest);
  }
}

const knownLanes: readonly string[] = ["claude", "codex", "copilot", "agy"];

/** Parameters for building a rooted, secret-redacted post-execution artifact capture hook. */
export interface RootedArtifactCaptureOptions {
  provider: string;
  env?: ParentEnv;
  files: ReadonlyMap<string, Uint8Array>;
  output: string;
  stageName: string;
  stage: ArtifactStage;
  readInput: InputReader;
  openDir?: (directory: string) => Promise<Root>;
}

/**
 * Samples forwarded credentials once before launch, then returns a hook that
 * opens the workspace root confined, captures declared outputs into `stage`,
 * and always closes the root (joining any close failure after a capture error).
 */
export function createRootedArtifactCapture(
  options: RootedArtifactCaptureOptions,
): (directory: string) => Promise<void> {
  // Sampled once, before the run: a credential the provider changes or
  // unsets while running is still redacted from what it wrote.
  // An unknown provider forwards no credentials.
  const secrets: readonly EnvSecret[] = knownLanes.includes(options.provider)
    ? providerSecrets(options.provider as Lane, options.env).secrets
    : [];
  const openDir = options.openDir ?? openRoot;
  return async (directory) => {
    const root = await openDir(directory);
    let failure: unknown;
    try {
      await captureArtifacts(
        root,
        options.files,
        options.output,
        options.stageName,
        options.stage,
        secrets,
        options.readInput,
      );
    } catch (error) {
      failure = error;
    }
    let closeFailure: unknown;
    try {
      await root.close();
    } catch (error) {
      closeFailure = error;
    }
    const errors = [failure, closeFailure].filter((value) => value != null);
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1)
      throw new AggregateError(errors, errors.map(message).join("\n"));
  };
}
