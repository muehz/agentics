import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const testdata = fileURLToPath(new URL("./fixtures/", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../../../../", import.meta.url));

const goldenNames = [
  "scorecard-full.json",
  "scorecard-minimal.json",
  "scorecard-escapes.json",
  "scorecard-duration-zero.json",
  "lane-passing.json",
  "lane-needs-revision.json",
  "lane-error.json",
  "lane-missing-card.json",
  "lane-int64-costs.json",
  "comparison-complete.json",
  "comparison-int64-costs.json",
  "schema-run-two-ids.json",
  "schema-run-no-inventory.json",
  "schema-observation.json",
  "cycle-current-only.json",
  "cycle-old-skill.json",
  "cycle-without-skill-null-digest.json",
  ...["aggregate", "report", "view"].flatMap((verb) => [
    `${verb}.stdout`,
    `${verb}.exit`,
  ]),
];

const temporaries: string[] = [];
after(() => {
  for (const dir of temporaries) rmSync(dir, { recursive: true, force: true });
});

function copyOfTestdata(): string {
  const dir = mkdtempSync(join(tmpdir(), "agentics-testdata-"));
  temporaries.push(dir);
  cpSync(testdata, dir, { recursive: true });
  return dir;
}

function filesUnder(root: string, prefix = ""): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(join(root, prefix), {
    withFileTypes: true,
  })) {
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) found.push(...filesUnder(root, rel));
    else found.push(rel);
  }
  return found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

const sha256 = (data: Buffer | string) =>
  createHash("sha256").update(data).digest("hex");

/** Every disagreement between SHA256SUMS and the files beside it. */
function checksumProblems(root: string): string[] {
  const problems: string[] = [];
  const listed = new Map<string, string>();
  for (const line of readFileSync(join(root, "SHA256SUMS"), "utf8")
    .split("\n")
    .filter((l) => l !== "")) {
    const match = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    if (!match) {
      problems.push(`malformed line: ${line}`);
      continue;
    }
    if (listed.has(match[2]!)) problems.push(`listed twice: ${match[2]}`);
    listed.set(match[2]!, match[1]!);
  }
  const actual = filesUnder(root).filter((f) => f !== "SHA256SUMS");
  for (const file of actual) {
    const digest = listed.get(file);
    if (digest === undefined) problems.push(`unlisted: ${file}`);
    else if (digest !== sha256(readFileSync(join(root, file))))
      problems.push(`digest mismatch: ${file}`);
  }
  for (const file of listed.keys())
    if (!actual.includes(file)) problems.push(`missing file: ${file}`);
  return problems;
}

const hostPath =
  /(?<![A-Za-z0-9])[A-Za-z]:[\\/]|\/tmp\/|\/home\/|\/Users\/|\/var\/folders\/|\/private\/var\//;

function hostPathProblems(root: string): string[] {
  return filesUnder(root)
    .filter((f) => hostPath.test(readFileSync(join(root, f), "latin1")))
    .map((f) => `absolute host path: ${f}`);
}

function carriageReturnProblems(root: string): string[] {
  return filesUnder(root)
    .filter((f) => readFileSync(join(root, f)).includes(13))
    .map((f) => `CR byte: ${f}`);
}

const prettierIgnoreEntry = ".github/tools/src/evals/**/fixtures/";

function prettierIgnoreProblem(text: string): string | undefined {
  return text.split(/\r?\n/).includes(prettierIgnoreEntry)
    ? undefined
    : `.prettierignore lacks ${prettierIgnoreEntry}`;
}

test("both fixture trees and every golden file are present", () => {
  for (const name of goldenNames)
    assert.ok(existsSync(join(testdata, "golden", name)), `golden/${name}`);
  const pinned = filesUnder(testdata).filter((f) =>
    f.startsWith("pinned-manifest/"),
  );
  for (const want of [
    "pinned-manifest/configurations.json",
    "pinned-manifest/happy/codex.scorecard.json",
    "pinned-manifest/edge/codex.stdout",
    "pinned-manifest/controls/without_skill/happy/codex.scorecard.json",
    "pinned-manifest/controls/without_skill/packets/edge/prompt.md",
    "pinned-manifest/packets/happy/prompt.md",
  ])
    assert.ok(pinned.includes(want), `missing ${want}`);
  const paired = filesUnder(testdata).filter((f) =>
    f.startsWith("paired-old-skill/"),
  );
  assert.ok(paired.length > 1);
  for (const file of paired)
    assert.ok(
      file === "paired-old-skill/configurations.json" ||
        file.startsWith("paired-old-skill/packets/") ||
        file.startsWith("paired-old-skill/controls/old_skill/packets/"),
      `unexpected file in paired-old-skill: ${file}`,
    );
  const manifest = JSON.parse(
    readFileSync(
      join(testdata, "paired-old-skill/configurations.json"),
      "utf8",
    ),
  ) as {
    providers: { name: string }[];
    configurations: { name: string }[];
  };
  assert.deepEqual(
    manifest.providers.map((p) => p.name),
    ["claude", "codex"],
  );
  assert.deepEqual(
    manifest.configurations.map((c) => c.name),
    ["with_skill", "old_skill"],
  );
});

test("SHA256SUMS matches every committed file", () => {
  assert.deepEqual(checksumProblems(testdata), []);
});

test("the committed trees hold no absolute host path and no CR byte", () => {
  assert.deepEqual(hostPathProblems(testdata), []);
  assert.deepEqual(carriageReturnProblems(testdata), []);
});

test(".prettierignore lists .github/tools/src/evals/**/fixtures/", () => {
  const text = readFileSync(join(repoRoot, ".prettierignore"), "utf8");
  assert.equal(prettierIgnoreProblem(text), undefined);
});

test("golden CLI outputs name the results directory and record the Go exit code", () => {
  for (const verb of ["aggregate", "report", "view"]) {
    assert.equal(
      readFileSync(join(testdata, "golden", `${verb}.exit`), "utf8"),
      "0\n",
      `${verb}.exit`,
    );
  }
  const read = (name: string) =>
    readFileSync(join(testdata, "golden", name), "utf8");
  assert.ok(read("report.stdout").includes("<results>"));
  // The page prints the placeholder HTML-escaped, exactly as Go does for a
  // Results value of <results>.
  assert.ok(read("view.stdout").includes("&lt;results&gt;"));
  assert.equal(read("view.stdout").includes("<results>"), false);
});

test("the report and view of pinned-manifest (with the paging paragraph) hash to the pinned vectors", () => {
  const digest = (name: string) =>
    sha256(readFileSync(join(testdata, "golden", name)));
  assert.equal(
    digest("report.stdout"),
    "a49f01d414365a2dc24f8844d11aab4f16e9d884fe1fa5b83d51a934f953e990",
  );
  assert.equal(
    digest("view.stdout"),
    "35bf3b0db780506858f35ba180c5d792ab481d11058a9cc85523e77a7a99e840",
  );
});

test("golden JSON parses and keeps Go's trailing-newline convention", () => {
  for (const name of goldenNames.filter((n) => n.endsWith(".json"))) {
    const text = readFileSync(join(testdata, "golden", name), "utf8");
    JSON.parse(text);
    assert.equal(
      text.endsWith("\n"),
      !name.startsWith("schema-"),
      `trailing newline of ${name}`,
    );
  }
});

test("negative: a mutated byte is reported by file name", () => {
  const root = copyOfTestdata();
  const target = join(root, "golden", "lane-passing.json");
  const bytes = readFileSync(target);
  const last = bytes.length - 2;
  bytes.writeUInt8(bytes.readUInt8(last) ^ 1, last);
  writeFileSync(target, bytes);
  assert.deepEqual(checksumProblems(root), [
    "digest mismatch: golden/lane-passing.json",
  ]);
});

test("negative: an unlisted or missing file is reported", () => {
  const root = copyOfTestdata();
  writeFileSync(join(root, "golden", "extra.json"), "{}\n");
  rmSync(join(root, "golden", "lane-error.json"));
  assert.deepEqual(checksumProblems(root).sort(), [
    "missing file: golden/lane-error.json",
    "unlisted: golden/extra.json",
  ]);
});

test("negative: an absolute host path fails the scan", () => {
  for (const [label, text] of [
    ["drive", "see C:\\Users\\someone\\file\n"],
    ["drive slash", "see D:/work/file\n"],
    ["tmp", "see /tmp/agentics-run/file\n"],
    ["home", "see /home/someone/file\n"],
  ] as const) {
    const root = copyOfTestdata();
    writeFileSync(join(root, "golden", "leak.txt"), text);
    assert.deepEqual(
      hostPathProblems(root),
      ["absolute host path: golden/leak.txt"],
      label,
    );
  }
  const root = copyOfTestdata();
  writeFileSync(join(root, "golden", "url.txt"), "https://example.com/x\n");
  assert.deepEqual(hostPathProblems(root), []);
});

test("negative: a CR byte fails the scan", () => {
  const root = copyOfTestdata();
  mkdirSync(join(root, "pinned-manifest", "extra"));
  writeFileSync(join(root, "pinned-manifest", "extra", "crlf.md"), "a\r\nb\n");
  assert.deepEqual(carriageReturnProblems(root), [
    "CR byte: pinned-manifest/extra/crlf.md",
  ]);
});

test("negative: .prettierignore without the fixtures entry fails", () => {
  const text = readFileSync(join(repoRoot, ".prettierignore"), "utf8");
  const without = text
    .split("\n")
    .filter((line) => line !== prettierIgnoreEntry)
    .join("\n");
  assert.equal(
    prettierIgnoreProblem(without),
    `.prettierignore lacks ${prettierIgnoreEntry}`,
  );
  assert.equal(
    prettierIgnoreProblem(`${without}\n${prettierIgnoreEntry}\n`),
    undefined,
  );
});
