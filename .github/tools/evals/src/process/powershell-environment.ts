import { toUpper } from "../encoding/text.ts";

const canonicalSpelling: Readonly<Record<string, string>> = {
  PSMODULEANALYSISCACHEPATH: "PSModuleAnalysisCachePath",
};

/**
 * Upper-case names of the host variables a Windows PowerShell child receives
 * besides its base environment. The runner image points PowerShell at a
 * prebuilt module analysis cache with `PSModuleAnalysisCachePath`; without it
 * the first cmdlet takes 12 to 32 seconds. `PSModulePath` is deliberately not
 * forwarded.
 */
export const powershellHostVariables: readonly string[] =
  Object.keys(canonicalSpelling);

/**
 * Returns a new environment holding `base` plus each variable of
 * `powershellHostVariables` the host reports a non-empty value for, under its
 * canonical spelling. A base that already holds the name in any letter case
 * wins. `host` is asked in upper case and defaults to a case-insensitive
 * lookup of the real process environment.
 */
export function powershellChildEnvironment(
  base: Readonly<Record<string, string>>,
  host: (name: string) => string | undefined = realHostValue,
): Record<string, string> {
  const result: Record<string, string> = { ...base };
  const present = new Set(Object.keys(base).map(toUpper));
  for (const name of powershellHostVariables) {
    if (present.has(name)) continue;
    const value = host(name);
    if (typeof value === "string" && value !== "") {
      result[canonicalSpelling[name]!] = value;
    }
  }
  return result;
}

function realHostValue(name: string): string | undefined {
  const key = Object.keys(process.env).find((entry) => toUpper(entry) === name);
  return key === undefined ? undefined : process.env[key];
}
