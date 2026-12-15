import {
  loadWindowsKoffi,
  resolveWindowsSystemRoot,
} from "../platform/windows-koffi.ts";

type Options = {
  systemRoot?: string;
};

export class WindowsPublicationCapabilityError extends Error {
  constructor(reason: string, options?: ErrorOptions) {
    super(`Windows publication unavailable: ${reason}`, options);
    this.name = "WindowsPublicationCapabilityError";
  }
}

export class WindowsPublicationError extends Error {
  readonly nativeCode: number;
  constructor(code: number, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "WindowsPublicationError";
    this.nativeCode = code;
  }
}

function run(
  operation: "rename" | "link",
  oldPath: string,
  newPath: string,
  options: Options,
): void {
  if (oldPath.includes("\0") || newPath.includes("\0"))
    throw new WindowsPublicationError(536870951, "invalid argument");
  if (process.platform !== "win32")
    throw new WindowsPublicationCapabilityError("native Windows API required");
  const root = resolveWindowsSystemRoot(options.systemRoot);
  if (!root)
    throw new WindowsPublicationCapabilityError(
      "absolute SystemRoot is required",
    );
  let native;
  try {
    native = loadWindowsKoffi(root);
  } catch (cause) {
    throw new WindowsPublicationCapabilityError(
      "cannot start native operation",
      { cause },
    );
  }
  const { code, message } = native.publication(operation, oldPath, newPath);
  if (code !== 0) throw new WindowsPublicationError(code, message);
}

export function windowsRename(
  source: string,
  destination: string,
  options: Options = {},
): void {
  run("rename", source, destination, options);
}

export function windowsLink(
  source: string,
  destination: string,
  options: Options = {},
): void {
  run("link", source, destination, options);
}
