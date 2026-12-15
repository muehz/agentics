/**
 * The packet reader's path canonicalization, shared by the server (which
 * resolves a requested path with it) and the coverage check (which names the
 * required files with it), so the two cannot drift apart.
 */

/** A path the reader accepts, or the cause it refuses one. */
export type Canonical = { path: string } | { refusal: string };

/**
 * Canonicalizes a requested packet path: backslashes become slashes and one
 * leading `./` is dropped. Absolute paths, `..` segments, the root `prompt.md`
 * and `outputs` are refused; `refusal` is the cause that follows
 * `refused <path>: `.
 */
export function canonicalPath(requested: string): Canonical {
  let path = requested.replaceAll("\\", "/");
  if (path.startsWith("./")) path = path.slice(2);
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path))
    return { refusal: "absolute paths are not served" };
  if (path.split("/").includes(".."))
    return { refusal: "paths may not contain .." };
  if (path === "prompt.md")
    return { refusal: "prompt.md is not served; it is the prompt itself" };
  if (path === "outputs" || path.startsWith("outputs/"))
    return { refusal: "output files are not served" };
  return { path };
}
