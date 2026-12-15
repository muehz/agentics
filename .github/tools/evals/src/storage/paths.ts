import { quoteDiagnostic } from "../encoding/text.ts";

// Discard trailing slashes and resolve parent segments lexically.
function clean(path: string): string {
  const rooted = path.startsWith("/");
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === ".." && parts.length > 0 && parts.at(-1) !== "..") parts.pop();
    else if (part !== ".." || !rooted) parts.push(part);
  }
  return (rooted ? "/" : "") + parts.join("/") || ".";
}

export function portablePath(path: string): void {
  const unsafe = () =>
    new Error(`unsafe portable path ${quoteDiagnostic(path)}`);
  if (
    path === "" ||
    path === "." ||
    clean(path) !== path ||
    /[\\:\0]/.test(path) ||
    path.startsWith("/") ||
    path === ".." ||
    path.startsWith("../")
  )
    throw unsafe();
  for (const part of path.split("/")) {
    const base = part.split(".", 1)[0]!.toUpperCase();
    if (
      /[ .]$/.test(part) ||
      /[<>"|?*]/.test(part) ||
      /^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])$/.test(base)
    )
      throw unsafe();
  }
}
