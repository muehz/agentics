import { errnoTables } from "./errno-tables.ts";

type Target = { platform: "linux" | "darwin"; arch: "x64" | "arm64" };
type Table = {
  errors: Readonly<Record<string, string>>;
  symbols: Readonly<Record<string, number>>;
};

function tableFor(target?: Target): Table | undefined {
  const platform = target?.platform ?? process.platform;
  const arch = target?.arch ?? process.arch;
  if (platform !== "linux" && platform !== "darwin") return undefined;
  if (arch !== "x64" && arch !== "arm64") return undefined;
  const key =
    `${platform}_${arch === "x64" ? "amd64" : "arm64"}` as keyof typeof errnoTables;
  return errnoTables[key];
}

export function posixErrnoText(
  errno: number,
  target?: Target,
): string | undefined {
  if (!Number.isInteger(errno) || errno < 0 || errno > 0x7fffffff)
    return undefined;
  const table = tableFor(target);
  return table ? (table.errors[String(errno)] ?? `errno ${errno}`) : undefined;
}

export function posixNodeErrorText(
  code: string,
  target?: Target,
): string | undefined {
  const table = tableFor(target);
  if (!table || !Object.hasOwn(table.symbols, code)) return undefined;
  const errno = table.symbols[code]!;
  return table.errors[String(errno)] ?? `errno ${errno}`;
}
