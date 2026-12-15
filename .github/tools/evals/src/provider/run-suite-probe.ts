// Closed inventory shared by the fixed runner and fixture; never a user-selected test pattern.
export const providerGroups = Object.freeze([
  "binary",
  "absolute-parent",
  "exit3",
  "missing-lane",
  "timeout",
  "parent-abort",
  "redaction",
  "model-display",
  "cancel-descendant",
]);
export const providerCases = Object.freeze(
  Object.fromEntries(
    providerGroups.map((name) => [name, `default provider ${name}`]),
  ),
);

// Separate native-reader inventory; never a provider fixture scenario.
export const retainedReaderCases = Object.freeze([
  "response module reexports the approved pure extractors",
  "negative: Claude schema output preserves original structured JSON bytes",
  "Claude absent or empty schema selects free text; whitespace selects structured",
  "negative: Codex and Copilot ignore the Claude structured-output selector",
  "Codex recovered warnings remain in their original order and spelling",
  "retained stdout accepts exactly the 16 MiB bound",
  "negative: bound plus one fails before parsing and has no provider prefix",
  "negative: missing file errors win over unsupported-lane parsing",
  "negative: malformed provider output gains exactly one prefix and retains its cause",
  "negative: readable unsupported lane is a prefixed parse failure",
  "negative: failed final event exposes neither a partial answer nor warnings",
]);
export const retainedReaderPattern = `^(?:${retainedReaderCases
  .map((title) => title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .join("|")})$`;
