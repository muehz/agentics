import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";

function volumeLength(name: string): number {
  if (name.length >= 2 && name[1] === ":") return 2;
  if (!name.startsWith("/")) return 0;
  const prefix = (value: string, start: string) =>
    value.slice(0, start.length).replace(/[a-z]/g, (c) => c.toUpperCase()) ===
      start &&
    (value.length === start.length || value[start.length] === "/");
  const unc = (start: number) => {
    let separators = 0;
    for (let i = start; i < name.length; i++)
      if (name[i] === "/" && ++separators === 2) return i;
    return name.length;
  };
  let length: number;
  if (["//.", "//?", "/??"].some((start) => prefix(name, start))) {
    if (name.length === 3) return 3;
    if (prefix(name.slice(4), "UNC")) length = unc(8);
    else {
      const separator = name.indexOf("/", 4);
      length = separator === -1 ? name.length : separator;
    }
  } else if (name.startsWith("//")) length = unc(2);
  else return 0;
  return name.slice(0, length).split("/").includes("..") ? 0 : length;
}

function volumeBytes(path: string) {
  const bytes = Buffer.from(encodeByteString(path));
  const length = volumeLength(bytes.toString("latin1").replaceAll("\\", "/"));
  return { bytes, length };
}

/** Length in bytes of a Windows volume prefix, independent of the host platform. */
export function windowsVolumeLength(path: string): number {
  return volumeBytes(path).length;
}

export function splitWindowsVolume(path: string): {
  volume: string;
  tail: string;
} {
  const { bytes, length } = volumeBytes(path);
  // Repository paths convert the byte boundary to a decoded width while
  // keeping the original spelling, including unpaired UTF-16 units.
  const end = decodeByteString(bytes.subarray(0, length)).length;
  return { volume: path.slice(0, end), tail: path.slice(end) };
}

export function windowsIsAbs(path: string): boolean {
  const { volume, tail } = splitWindowsVolume(path);
  return volume !== "" && (/^[\\/]{2}/.test(path) || /^[\\/]/.test(tail));
}

type SplitVolume = typeof splitWindowsVolume;

function splitNativeVolume(path: string): ReturnType<SplitVolume> {
  const end = volumeLength(path.replaceAll("\\", "/"));
  return { volume: path.slice(0, end), tail: path.slice(end) };
}

function clean(input: string, split: SplitVolume): string {
  const path = input.replaceAll("/", "\\");
  const { volume, tail } = split(path);
  if (tail === "")
    return volume.length > 1 && path.startsWith("\\\\") ? path : path + ".";
  const rooted = tail.startsWith("\\");
  const parts: string[] = [];
  for (const part of tail.split("\\")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length && parts.at(-1) !== "..") parts.pop();
      else if (!rooted) parts.push(part);
    } else parts.push(part);
  }
  let normalized = (rooted ? "\\" : "") + parts.join("\\") || ".";
  if (
    !volume &&
    (normalized.split("\\")[0]!.includes(":") ||
      /^\\\?\?(?:\\|$)/.test(normalized))
  )
    normalized = (rooted ? "\\." : ".\\") + normalized;
  return volume + normalized;
}

export function windowsClean(input: string): string {
  return clean(input, splitWindowsVolume);
}

/** Clean a native path using its original UTF-16 volume boundaries. */
export function windowsCleanNative(input: string): string {
  return clean(input, splitNativeVolume);
}

export function windowsDir(input: string): string {
  const { volume, tail } = splitNativeVolume(input.replaceAll("/", "\\"));
  const parent = windowsCleanNative(tail.slice(0, tail.lastIndexOf("\\") + 1));
  return volume + (parent === "." && volume.length > 2 ? "" : parent);
}

export function windowsBase(input: string): string {
  const { tail } = splitWindowsVolume(input.replace(/[\\/]+$/, ""));
  return (
    tail.slice(Math.max(tail.lastIndexOf("/"), tail.lastIndexOf("\\")) + 1) ||
    "."
  );
}

export function windowsJoin(...elements: string[]): string {
  let result = "";
  for (let element of elements) {
    if (/[\\/]$/.test(result)) {
      element = element.replace(/^[\\/]+/, "");
      if (result.length === 1 && /^\?\?(?:[\\/]|$)/.test(element))
        result += ".\\";
    } else if (result && !result.endsWith(":")) result += "\\";
    result += element;
  }
  return result ? windowsClean(result) : "";
}
