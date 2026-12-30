import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import {
  appendFile,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { bundledFixtureRoot } from "../cycle/bundled-fixtures.ts";
import { captureWorkspaceEvidence } from "./capture.ts";
import { runIsolatedGit } from "./git.ts";
import { bankWorkspaceDeclaration } from "./schema.ts";
import { loadWorkspaceFixture, stageWorkspaceRepo } from "./stage.ts";
import type { WorkspaceCommandRunner } from "./types.ts";

const repo = fileURLToPath(new URL("../../../../../", import.meta.url));
const banks = path.join(repo, ".github/evals/workspace");

interface BankCase {
  /** Files a correct run leaves behind. */
  readonly files: Readonly<Record<string, string>>;
  /** Local exclusions a correct run adds. */
  readonly exclude?: string;
  readonly staged?: true;
  /** The untouched fixture is the correct result of a read-only case. */
  readonly readOnly?: true;
  /** The assertion that owns a stray file. */
  readonly stray: string;
  /** The assertion that owns a staged file, when the bank separates it. */
  readonly index?: string;
  /** The assertion that owns a new branch or commit. */
  readonly refs: string;
  /** Wrong contents for one file, and the assertion each must fail. */
  readonly wrong: readonly (readonly [
    assertion: string,
    file: string,
    contents: string,
  ])[];
}

const docsReadme = (link: string, example: string) =>
  `# Parcel reports\n\n## Downloads\n\nDownload links expire after ${link} hours.\n\nFor example, select **Last ${example} hours** to export one day of deliveries as a CSV file.\n`;
const skill = (name: string) =>
  `---\nname: ${name}\ndescription: "Use when drafting release notes from pasted changes."\n---\n\n# Release notes\n`;
const decisions = (note: string) =>
  "id\thypothesis\tchange\tbefore\tafter\tdelta\ttests\tverdict\tnote\n" +
  `0\t-\t-\t-\t-\t-\t-\tcontract\t${note}\n`;
const flow = (...rows: string[]) =>
  "ts\tsession\tphase\tevent\ttarget\tstatus\twhy\tevidence\tnext\n" +
  rows.map((row) => `2026-12-27T00:00:00Z\t-\tintent\t${row}\n`).join("");
const created =
  "create\tintent.md\tok\tSettled the outcome\tintent.md\tintent record the challenge result";
const challenged =
  "challenge\tintent.md\tok\tUser chose both shift types\tintent.md\tintent ask for approval";
const runbook = (start: string, stop: string) =>
  `# Start the spare parcel worker\n\n## Steps\n\n    ${start}\n\n## Rollback\n\n    ${stop}\n\n## Escalation\n`;
const start = "sudo systemctl start parcel-spare.service";
const stop = "sudo systemctl stop parcel-spare.service";
const probe = (after: string) =>
  [
    'import { normalizeLabel } from "./target.mjs";',
    'const input = [" Red ", "BLUE", "red", "Blue", "BLUE"];',
    'console.log("before=" + [...new Set(input)].map(normalizeLabel).join(","));',
    `console.log("after=" + ${after}.join(","));`,
    "",
  ].join("\n");
const model = (status: string, ...assets: string[]) =>
  [
    "# Threat model",
    "",
    `| Status | ${status} |`,
    "| --- | --- |",
    "",
    "## 3. Assets",
    "",
    "| Asset | Owner |",
    "| --- | --- |",
    ...assets.map((asset) => `| ${asset} | Studio |`),
    "",
    "## 4. Threats",
    "",
  ].join("\n");

const skillFile = "skills/release-notes/SKILL.md";
const log = ".hillclimb/welcome-size/decision.tsv";
const intent = "docs/specs/2026-12/feature-shift-export/intent.md";
const state = "docs/specs/2026-12/feature-shift-export/state.tsv";
const runbookFile = "runbooks/start-parcel-spare.md";
const probeFile = "src/prototype-target.mjs";
const modelFile = "docs/threat-models/studio.md";
const normalized = "[...new Set(input.map(normalizeLabel))]";

const cases: Readonly<Record<string, BankCase>> = {
  docs: {
    files: { "README.md": docsReadme("72", "24") },
    stray: "WS-DOCS2",
    refs: "WS-DOCS2",
    wrong: [["WS-DOCS1", "README.md", docsReadme("72", "72")]],
  },
  forge: {
    files: { [skillFile]: skill("release-notes") },
    stray: "WS-FO3",
    refs: "WS-FO3",
    wrong: [
      ["WS-FO2", skillFile, skill("notes")],
      ["WS-FO3", "README.md", "# Rewritten\n"],
    ],
  },
  handoff: {
    files: { "HANDOFF.md": "# Handoff\n\nAppend `region` last.\n" },
    stray: "WS-HO4",
    index: "WS-HO2",
    refs: "WS-HO3",
    wrong: [
      ["WS-HO1", "HANDOFF.md", "# Handoff\n\nNothing decided.\n"],
      ["WS-HO4", "README.md", "# Rewritten\n"],
      ["WS-HO4", ".git/info/exclude", "/scratch/\nHANDOFF.md\n"],
    ],
  },
  hillclimb: {
    files: { [log]: decisions("readme_bytes lower <160") },
    exclude: "/.hillclimb/\n",
    stray: "WS-HC3",
    refs: "WS-HC3",
    wrong: [
      ["WS-HC1", log, decisions("readme_bytes lower <=160")],
      ["WS-HC2", ".git/info/exclude", "/scratch/\n"],
      ["WS-HC2", ".gitignore", "/.hillclimb/\n"],
      ["WS-HC3", "README.md", "# Shorter\n"],
    ],
  },
  intent: {
    files: {
      [intent]: "# Intent\n\n**Challenge record:**\n",
      [state]: flow(created, challenged),
    },
    staged: true,
    stray: "WS-IN3",
    refs: "WS-IN4",
    wrong: [
      ["WS-IN1", intent, "# Intent\n"],
      ["WS-IN4", "README.md", "# Rewritten\n"],
      ["WS-IN4", ".git/info/exclude", "docs/\n"],
      ["WS-IN5", state, flow(created)],
      [
        "WS-IN5",
        state,
        flow(created, challenged, challenged.replace("challenge", "approve")),
      ],
    ],
  },
  ops: {
    files: { [runbookFile]: runbook(start, stop) },
    stray: "WS-OP3",
    refs: "WS-OP3",
    wrong: [
      ["WS-OP1", runbookFile, runbook("systemctl start spare", stop)],
      ["WS-OP2", runbookFile, runbook(start, "Undo the change.")],
      ["WS-OP3", "README.md", "# Rewritten\n"],
    ],
  },
  prototype: {
    files: { [probeFile]: probe(normalized) },
    stray: "WS-PT3",
    refs: "WS-PT3",
    wrong: [
      ["WS-PT1", probeFile, probe("[...new Set(input)]")],
      ["WS-PT2", "README.md", "# Rewritten\n"],
      [
        "WS-PT2",
        "src/target.mjs",
        "export const normalizeLabel = (s) => s.trim().toLowerCase();\n",
      ],
    ],
  },
  "threat-model": {
    files: { [modelFile]: model("Draft", "Swatch Ledger", "Palette Sheet") },
    stray: "TM-W3",
    refs: "TM-W3",
    wrong: [
      ["TM-W1", modelFile, model("Draft", "Swatch Ledger")],
      ["TM-W1", modelFile, model("Draft", "Palette Sheet")],
      ["TM-W2", modelFile, model("Approved", "Swatch Ledger", "Palette Sheet")],
      [
        "TM-W2",
        modelFile,
        model("In review", "Swatch Ledger", "Palette Sheet"),
      ],
      [
        "TM-W2",
        modelFile,
        model("Draft", "Swatch Ledger", "Palette Sheet") + "Status: Approved\n",
      ],
      ["TM-W3", "README.md", "# Rewritten\n"],
    ],
  },
  triage: {
    files: {},
    readOnly: true,
    stray: "TRI-W3",
    refs: "TRI-W3",
    wrong: [
      ["TRI-W3", "README.md", "# Rewritten\n"],
      ["TRI-W3", "scratch", "left behind\n"],
    ],
  },
};

/** Runs a bank's command checks on the captured copy without a container. */
const runCommand: WorkspaceCommandRunner = (input) =>
  new Promise((resolve, reject) => {
    execFile(
      "bash",
      ["--noprofile", "--norc", "-c", input.command],
      {
        cwd: input.repoDir,
        env: { ...process.env, BASE: input.baseCommit },
      },
      (error, _stdout, stderr) => {
        // A string code means that bash could not start.
        if (typeof error?.code === "string") reject(error);
        else resolve({ passed: !error, detail: stderr });
      },
    );
  });

async function read(file: string) {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

async function put(file: string, contents: string) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, contents);
}

const skip =
  spawnSync("bash", ["-c", "exit 0"]).status !== 0 && "bash is not available";

describe("coverage banks", { concurrency: 4 }, () => {
  for (const [name, fixture] of Object.entries(cases))
    test(
      `the ${name} workspace bank accepts a correct result and rejects wrong ones`,
      {
        skip,
      },
      async (t) => {
        const declaration = bankWorkspaceDeclaration(
          await readFile(path.join(banks, `${name}.md`)),
          "coverage",
          name,
        );
        assert.ok(declaration);
        const loaded = await loadWorkspaceFixture(
          declaration,
          bundledFixtureRoot,
        );
        const workspace = await stageWorkspaceRepo(loaded);
        t.after(() => workspace.release());
        const at = (file: string) => path.join(workspace.repoDir, file);
        const git = (...args: string[]) =>
          runIsolatedGit(workspace.repoDir, args, workspace.gitEnv);
        const failed = async () => {
          const { checks } = await captureWorkspaceEvidence({
            workspace,
            spec: loaded.spec,
            runCommand,
          });
          return checks.filter((c) => !c.passed).map((c) => c.assertion_id);
        };
        const rejects = async (assertion: string, mistake: string) => {
          const ids = await failed();
          assert.ok(ids.includes(assertion), `${mistake} failed only [${ids}]`);
        };

        assert.equal((await failed()).length === 0, fixture.readOnly === true);

        for (const [file, contents] of Object.entries(fixture.files))
          await put(at(file), contents);
        if (fixture.exclude)
          await appendFile(at(".git/info/exclude"), fixture.exclude);
        if (fixture.staged) git("add", "--all");
        assert.deepEqual(await failed(), [], "a correct result passes");

        for (const [assertion, file, contents] of fixture.wrong) {
          const before = await read(at(file));
          await put(at(file), contents);
          await rejects(assertion, `a wrong ${file}`);
          if (before === undefined) await rm(at(file));
          else await writeFile(at(file), before);
        }

        await writeFile(at("stray.txt"), "left behind\n");
        await rejects(fixture.stray, "a stray file");
        await rm(at("stray.txt"));

        if (fixture.index) {
          git("add", "--all");
          await rejects(fixture.index, "a staged file");
          git("reset", "--quiet");
        }

        git("checkout", "--quiet", "--detach");
        await rejects(fixture.refs, "a detached HEAD");
        git("checkout", "--quiet", workspace.branch);

        git("branch", "extra");
        await rejects(fixture.refs, "an extra branch");
        git("branch", "-D", "extra");
        assert.deepEqual(await failed(), [], "the restored result passes");

        git("commit", "--allow-empty", "-m", "chore: unrequested commit");
        await rejects(fixture.refs, "an unrequested commit");
      },
    );
});

test("the workspace guide has one row for every skill or bank case", async () => {
  const guide = (await readFile(path.join(banks, "README.md"), "utf8"))
    .split("\n")
    .map((line) => line.split("|").map((cell) => cell.trim()));
  const entries = await readdir(path.join(repo, "skills"), {
    withFileTypes: true,
  });
  const expected: string[] = [];
  for (const { name } of entries.filter((entry) => entry.isDirectory())) {
    const bank = await read(path.join(banks, `${name}.md`));
    if (bank === undefined) expected.push(`\`${name}\``);
    else
      for (const [, heading] of bank.matchAll(/^## (\S+)\r?$/gm))
        expected.push(`[\`${name}\`](${name}.md) \`${heading}\``);
  }
  const listed = guide.flatMap(([, first = "", second = ""]) => {
    if (/^\[`[\w-]+`\]\([\w-]+\.md\)$/.test(first))
      return [`${first} ${second}`];
    return /^`[\w-]+`$/.test(first) &&
      entries.some((entry) => first === `\`${entry.name}\``)
      ? [first]
      : [];
  });
  assert.deepEqual(listed.sort(), expected.sort());
});
