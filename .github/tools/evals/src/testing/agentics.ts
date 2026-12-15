import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const enclosingRoot = fileURLToPath(new URL("../../../../..", import.meta.url));

/**
 * The Agentics checkout root for tests that read skills, banks, or Agentics's
 * own tools. Honors AGENTICS_CHECKOUT when set; otherwise defaults to the
 * enclosing muehz/agentics repository.
 */
export const agenticsCheckout: string | undefined = process.env
  .AGENTICS_CHECKOUT
  ? path.resolve(process.env.AGENTICS_CHECKOUT)
  : existsSync(path.join(enclosingRoot, ".claude-plugin", "plugin.json"))
    ? enclosingRoot
    : undefined;

/** The `skip` option for a test that needs `agenticsCheckout`. */
export const needsAgenticsCheckout: string | false =
  agenticsCheckout === undefined
    ? "reads a whole muehz/agentics checkout; set AGENTICS_CHECKOUT to one"
    : false;

/** Returns the Agentics checkout root or throws when unavailable. */
export function requireAgenticsCheckout(): string {
  if (agenticsCheckout === undefined) {
    throw new Error(
      "Agentics checkout unavailable; set AGENTICS_CHECKOUT to one",
    );
  }
  return agenticsCheckout;
}
