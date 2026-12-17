/**
 * The koffi version the engine accepts is the one the root package.json pins.
 * Callers compare it with the loaded module's version, so an install left over
 * from before the pin moved is refused before any native call.
 */
import { readFileSync } from "node:fs";

let pinned: string | undefined;

/** Reads the koffi pin from the text of a package manifest. */
export function parseKoffiPin(manifest: string): string {
  const { devDependencies } = JSON.parse(manifest) as {
    devDependencies?: Record<string, unknown>;
  };
  const version = devDependencies?.koffi;
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version))
    throw new Error(
      "package.json must pin devDependencies.koffi to an exact version",
    );
  return version;
}

/** The exact `devDependencies.koffi` version from the root package.json. */
export function pinnedKoffiVersion(): string {
  pinned ??= parseKoffiPin(
    readFileSync(
      new URL("../../../../../package.json", import.meta.url),
      "utf8",
    ),
  );
  return pinned;
}
