import { fileURLToPath } from "node:url";

/** The script the dispatch stand-in's MCP server runs as. */
export const standInServerScript = fileURLToPath(
  new URL("./server.ts", import.meta.url),
);
