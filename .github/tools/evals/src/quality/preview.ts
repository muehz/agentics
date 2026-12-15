import type { SuiteCase } from "./suite.ts";

// The final LF is part of the public view identity.
export function publicView({ request, facts }: SuiteCase): Buffer {
  return Buffer.from(JSON.stringify({ request, facts }) + "\n");
}
