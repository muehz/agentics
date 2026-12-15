import { createHash } from "node:crypto";
import { join, sep } from "node:path";
import { isJSONNumber, parseStrict } from "../encoding/json-read.ts";

export const HOOK_JSON_LIMIT = 16 * 1024;
export const HOOK_BINARY_LIMIT = 128 * 1024 * 1024;
const invalidConfig = "invalid workspace hook configuration";
const invalidReview = "invalid workspace hook review";
const invalidDefinition = "invalid workspace hook definition";

function decodeObject(
  bytes: Uint8Array,
  fields: readonly string[],
  reason: string,
) {
  if (!bytes.length || bytes.length > HOOK_JSON_LIMIT) throw new Error(reason);
  try {
    const text = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes);
    // parseStrict replaces unpaired escapes. Never compare a rewritten review identity.
    if (text.includes("\\u"))
      JSON.parse(text, (key, value: unknown) => {
        const unpaired = /[\ud800-\udfff]/u;
        if (
          unpaired.test(key) ||
          (typeof value === "string" && unpaired.test(value))
        )
          throw new Error(reason);
        return value;
      });
    const value = parseStrict(text);
    if (
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      !isJSONNumber(value) &&
      Object.keys(value).length === fields.length &&
      fields.every((field) => Object.hasOwn(value, field))
    )
      return value;
  } catch {
    // Decoder diagnostics can contain private fields.
  }
  throw new Error(reason);
}

export interface HookReview {
  readonly key: string;
  readonly trustedHash: string;
}

export interface HookProfile {
  readonly platform: "win32" | "darwin";
  readonly definition: string;
  readonly definitionSha256: string;
  readonly binarySha256: string;
  readonly reviewSha256: string;
  readonly review: HookReview;
}

/** Compare independent provider discovery. A match by itself grants no trust. */
export function requireHookReview(
  profile: HookProfile,
  discovered: HookReview | null | undefined,
): void {
  if (
    discovered?.key !== profile.review.key ||
    discovered.trustedHash !== profile.review.trustedHash
  )
    throw new Error(invalidReview);
}

function sha256(bytes: string | Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

interface HookProfileInputs {
  readonly config: Uint8Array;
  readonly configSha256: string;
  readonly review: Uint8Array;
  readonly binary: Uint8Array;
  readonly platform?: NodeJS.Platform;
}

export function encodeHookPath(path: string) {
  // Only local absolute installation paths whose components are literal inside
  // double quotes. Reject shell syntax instead of guessing a provider shell.
  const root = process.platform === "win32" ? /^[A-Za-z]:\\/ : /^\//;
  if (
    !root.test(path) ||
    path
      .replace(root, "")
      .split(sep)
      .some(
        (part) => !/^[\p{L}\p{N}\p{M} ._-]+$/u.test(part) || /[. ]$/.test(part),
      )
  )
    throw new Error(invalidDefinition);
  return '"' + path + '"';
}

export function workspaceHookDefinition() {
  const bridge = join(import.meta.dirname, "hook-bridge.ts");
  const command = [process.execPath, bridge].map(encodeHookPath).join(" ");
  return JSON.stringify({
    hooks: {
      PreToolUse: [
        { matcher: "*", hooks: [{ type: "command", command, timeout: 25 }] },
      ],
    },
  });
}

export function verifyHookProfile(input: HookProfileInputs): HookProfile {
  const platform = input.platform ?? process.platform;
  const config = decodeObject(
    input.config,
    [
      "version",
      "provider",
      "platform",
      "event",
      "matcher",
      "binarySha256",
      "definitionSha256",
      "reviewSha256",
    ],
    invalidConfig,
  );
  if (
    sha256(input.config) !== input.configSha256 ||
    (platform !== "win32" && platform !== "darwin") ||
    config.platform !== platform ||
    !isJSONNumber(config.version) ||
    config.version.text !== "1" ||
    config.provider !== "codex" ||
    config.event !== "PreToolUse" ||
    config.matcher !== "*"
  )
    throw new Error(invalidConfig);
  const { key, trustedHash } = decodeObject(
    input.review,
    ["key", "trustedHash"],
    invalidReview,
  );
  if (
    typeof key !== "string" ||
    !key.trim() ||
    typeof trustedHash !== "string" ||
    !trustedHash.trim()
  )
    throw new Error(invalidReview);
  const { binarySha256, definitionSha256, reviewSha256 } = config;
  if (reviewSha256 !== sha256(input.review)) throw new Error(invalidReview);
  const definition = workspaceHookDefinition();
  if (definitionSha256 !== sha256(definition))
    throw new Error(invalidDefinition);
  if (
    !input.binary.length ||
    input.binary.length > HOOK_BINARY_LIMIT ||
    binarySha256 !== sha256(input.binary)
  )
    throw new Error("invalid workspace hook binary");
  return Object.freeze({
    platform,
    definition,
    binarySha256,
    definitionSha256,
    reviewSha256,
    review: Object.freeze({ key, trustedHash }),
  });
}
