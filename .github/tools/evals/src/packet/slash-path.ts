/** Normalizes a slash-delimited path lexically. */
export function clean(input: string): string {
  const rooted = input.startsWith("/");
  const segments: string[] = [];
  for (const segment of input.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (segments.length > 0 && segments[segments.length - 1] !== "..") {
        segments.pop();
      } else if (!rooted) {
        segments.push("..");
      }
    } else {
      segments.push(segment);
    }
  }
  return (rooted ? "/" : "") + segments.join("/") || ".";
}

/** Join ignores empty elements, then cleans their slash-separated concatenation. */
export function join(...elements: string[]): string {
  const nonempty = elements.filter((element) => element !== "");
  return nonempty.length === 0 ? "" : clean(nonempty.join("/"));
}

/** Normalizes the prefix through the last slash in the original path. */
export function dir(input: string): string {
  return clean(input.slice(0, input.lastIndexOf("/") + 1));
}

/** Base returns the last nonempty slash-delimited element without cleaning it. */
export function base(input: string): string {
  if (input === "") return ".";
  let end = input.length;
  while (end > 0 && input[end - 1] === "/") end--;
  if (end === 0) return "/";
  return input.slice(input.lastIndexOf("/", end - 1) + 1, end);
}

/**
 * isInsideRepo matches packet.InsideRepo's raw lexical predicate. Callers must
 * clean repo-relative paths first; this does not provide filesystem confinement.
 */
export function isInsideRepo(input: string): boolean {
  return input !== ".." && !input.startsWith("../");
}
