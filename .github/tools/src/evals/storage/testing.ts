import { FilesystemError } from "../platform/fs-error.ts";
import { readDirLimit, type Root, type RootedFile } from "./root.ts";

/** Slash paths to file bytes; "dir" marks an empty directory. */
export type Tree = Record<string, Buffer | "dir">;

/**
 * Serves slash paths from memory so a case pays no host-root queries. `onClose`
 * runs each time the root is closed.
 */
export function memoryRoot(tree: Tree, onClose: () => void = () => {}): Root {
  const files = new Map<string, Buffer>();
  const dirs = new Set<string>(["."]);
  for (const [name, value] of Object.entries(tree)) {
    const parts = name.split("/");
    for (let i = 1; i < parts.length; i++)
      dirs.add(parts.slice(0, i).join("/"));
    if (value === "dir") dirs.add(name);
    else files.set(name, value);
  }
  const key = (name: string) => name.replaceAll("\\", "/");
  const absent = (op: string, name: string) =>
    new FilesystemError(op, name, "not-exist", "no such file or directory");
  const info = (file: boolean) => ({
    isFile: () => file,
    isDirectory: () => !file,
    isSymbolicLink: () => false,
    isIrregular: () => false,
  });
  const metadata = async (name: string) => {
    if (files.has(key(name))) return info(true);
    if (dirs.has(key(name))) return info(false);
    throw absent("statat", name);
  };
  return {
    async open(name) {
      const data = files.get(key(name));
      if (data === undefined && !dirs.has(key(name)))
        throw absent("openat", name);
      let offset = 0;
      return {
        name,
        fd: -1,
        stat: async () => ({ isDirectory: () => data === undefined }),
        async read(buffer: Buffer, at: number, length: number) {
          if (data === undefined) throw new Error("is a directory");
          const n = data.copy(
            buffer,
            at,
            offset,
            Math.min(data.length, offset + length),
          );
          offset += n;
          return { bytesRead: n };
        },
        close: async () => {},
      } as unknown as RootedFile;
    },
    lstat: metadata,
    stat: metadata,
    async readDir(name, options) {
      const limit = readDirLimit(options);
      if (!dirs.has(key(name))) throw absent("openat", name);
      const prefix = name === "." ? "" : `${name}/`;
      const children = new Map<string, boolean>();
      for (const entry of [...files.keys(), ...dirs]) {
        if (!entry.startsWith(prefix) || entry === name || entry === ".")
          continue;
        const head = entry.slice(prefix.length).split("/")[0]!;
        children.set(head, dirs.has(prefix + head));
      }
      return [...children]
        .slice(0, limit)
        .map(([child, isDirectory]) => ({ name: child, isDirectory }));
    },
    readlink: async (name) => {
      throw new FilesystemError(
        "readlinkat",
        name,
        "other",
        "invalid argument",
      );
    },
    close: async () => onClose(),
  };
}
