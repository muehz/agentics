import { type FlagSet } from "../flags/flagset.ts";

/**
 * Registers the hidden `--progress` string flag on a verb's flag set and
 * returns a getter for its value. An empty value disables the progress stream.
 */
export function addProgressFlag(set: FlagSet): () => string {
  const handle = set.string(
    "progress",
    "",
    "append progress events as JSON lines to FILE, or - for stderr",
  );
  set.hide("progress");
  return () => handle.value;
}
