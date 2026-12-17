/**
 * Writes the declared subject input for eval banks that do not have one.
 *
 *   node .github/tools/src/evals/scripts/declare-subject-input.ts <bank.md | dir>...
 *
 * A directory stands for every `.md` bank directly inside it. For each bank
 * the script derives the input from what the bank serves today, checks that
 * serving from the new file changes no view's words, and only then writes
 * `subjects/<name>.md` beside the bank.
 *
 * Its output names files, scenarios and counts and never quotes bank text, so
 * it can run on holdout banks without exposing them to whoever runs it.
 */
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  formatSubjectInput,
  parseSubjectInput,
  subjectInputPath,
} from "../bank/subject-input.ts";
import {
  compareServedInput,
  deriveSubjectInput,
} from "../bank/subject-migration.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";

// Run sizes to verify: unchunked, the default, and the sizes around it.
const chunkSizes = [0, 1, 2, 3, 4, 5, 6, 8];

async function banksUnder(path: string): Promise<string[]> {
  if (!(await stat(path)).isDirectory()) return [path];
  return (await readdir(path))
    .filter((name) => name.endsWith(".md") && name !== "README.md")
    .sort()
    .map((name) => join(path, name));
}

async function declare(bankPath: string): Promise<boolean> {
  const name = basename(bankPath);
  const output = join(dirname(bankPath), subjectInputPath(name));
  const bank = decodeByteString(await readFile(bankPath));
  const text = formatSubjectInput(deriveSubjectInput(bank));
  const result = compareServedInput(bank, parseSubjectInput(text), chunkSizes);
  if (result.changed.length > 0) {
    console.log(
      `${name}: not written, ${result.changed.length} served views would change`,
    );
    for (const at of result.changed)
      console.log(
        `  ${at.scenario}: chunk size ${at.chunkSize}, call ${at.call}, turn ${at.turn}`,
      );
    return false;
  }
  await mkdir(dirname(output), { recursive: true });
  try {
    await writeFile(output, encodeByteString(text), { flag: "wx" });
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
    console.log(`${name}: already declared, left as is`);
    return true;
  }
  console.log(
    `${name}: written, ${result.identical} views identical, ${result.formatting.length} differ only in blank lines or fence labels`,
  );
  return true;
}

const paths = process.argv.slice(2);
if (paths.length === 0) {
  console.error("usage: declare-subject-input.ts <bank.md | dir>...");
  process.exit(2);
}
let ok = true;
for (const path of paths)
  for (const bank of await banksUnder(path)) {
    try {
      ok = (await declare(bank)) && ok;
    } catch {
      // Error messages from parsing can carry bank text.
      console.log(
        `${basename(bank)}: not written, the bank could not be read or converted`,
      );
      ok = false;
    }
  }
process.exit(ok ? 0 : 1);
