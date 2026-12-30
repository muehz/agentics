/**
 * The versions the root package.json pins for the packages the engine loads.
 *
 * The koffi version the engine accepts is the pinned one. Callers compare it
 * with the loaded module's version, so an install left over from before the pin
 * moved is refused before any native call.
 */
import { readFileSync } from "node:fs";

let pinned: string | undefined;

/** Every package the engine loads at run time that Node does not include. */
export const enginePackages = [
  "koffi",
  "micromark",
  "micromark-extension-gfm",
  "yaml",
] as const;

/** Reads one package's exact version from the text of a package manifest. */
export function parsePin(
  manifest: string,
  name: (typeof enginePackages)[number],
): string {
  const { devDependencies } = JSON.parse(manifest) as {
    devDependencies?: Record<string, unknown>;
  };
  const version = devDependencies?.[name];
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version))
    throw new Error(
      `package.json must pin devDependencies.${name} to an exact version`,
    );
  return version;
}

/** Reads the koffi pin from the text of a package manifest. */
export function parseKoffiPin(manifest: string): string {
  return parsePin(manifest, "koffi");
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
