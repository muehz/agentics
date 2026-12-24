import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  createSandbox,
  tinyCheckout,
  type Sandbox,
} from "../compare/fixture.ts";
import { cycleRecordText } from "../compare/results-fixtures/runs.ts";
import { computeDigest, computeRootDigest } from "../digest/digest.ts";
import { FilesystemError, isNotExist } from "../platform/fs-error.ts";
import { artifactPrompt } from "../packet/artifact-prompt.ts";
import { SKILL_CATEGORIES } from "../packet/catalog.ts";
import { buildLegacy } from "../packet/legacy.ts";
import { RUBRIC_FILE, SKILL_RUNNER_FILE } from "../packet/target.ts";
import { dirTree, type Tree } from "../repo/tree.ts";
import { decodeCycleRecord, type CycleRecord } from "../runs/schema.ts";
import {
  defaultScenarios,
  type ArtifactScenario,
  type Config,
  type ConfigurationRecord,
  type PacketDigest,
  type Provider,
  type Source,
} from "./config.ts";
import {
  checkPacketAgreement,
  digestAsset,
  overlayFs,
  publishRecord,
  requireRecorded,
  verifyPackets,
} from "./digest.ts";
import { preparePackets } from "./packets.ts";
import { unusedReader } from "./testing/run.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const target = "skills/alpha/SKILL.md";
const bank = ".github/evals/skills/alpha.md";
const guide = "skills/alpha/references/guide.md";
const worktreeTail = "; rerun with --ref";
const refTail =
  "; the --ref export cannot change, so this is a packet-builder or host defect; report it";

const temporary: string[] = [];
const sandboxes: Sandbox[] = [];

after(() => {
  for (const sandbox of sandboxes) sandbox.dispose();
  for (const directory of temporary)
    rmSync(directory, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
});

function tempDir(): string {
  const directory = mkdtempSync(
    path.join(realpathSync(tmpdir()), "agentics-cycle-digest-"),
  );
  temporary.push(directory);
  return directory;
}

function write(root: string, rel: string, data: string | Uint8Array): void {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
}

function checkout(): Sandbox {
  const sandbox = createSandbox();
  sandboxes.push(sandbox);
  tinyCheckout(sandbox, { repoRoot });
  return sandbox;
}

function mismatch(
  configuration: string,
  scenario: string,
  rel: string,
  tail = worktreeTail,
): string {
  return `packet ${configuration}/${scenario} does not match the digested content at ${rel}${tail}`;
}

function thrown(action: () => void): Error {
  try {
    action();
  } catch (error) {
    assert.ok(error instanceof Error);
    return error;
  }
  assert.fail("expected the call to throw");
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof Error);
    return error;
  }
  assert.fail("expected the call to reject");
}

const handSnapshot = (): PacketDigest => ({
  digest: "",
  guidance: new Set([target]),
  files: new Map<string, Uint8Array>([
    [target, Buffer.from("S")],
    [bank, Buffer.from("B")],
    [guide, Buffer.from("R")],
  ]),
});

/** A configuration-layout packet: the bank sits at `_eval/bank.md`. */
function handPacket(files: Record<string, string | null> = {}): string {
  const directory = tempDir();
  const content: Record<string, string | null> = {
    [target]: "S",
    "_eval/bank.md": "B",
    [guide]: "R",
    ...files,
  };
  for (const [rel, data] of Object.entries(content))
    if (data !== null) write(directory, rel, data);
  return directory;
}

function agree(
  directory: string,
  snapshot = handSnapshot(),
  sourceKind = "worktree",
): void {
  checkPacketAgreement(
    directory,
    "with_skill",
    "happy",
    sourceKind,
    snapshot,
    target,
    bank,
  );
}

describe("a packet from the real builder", () => {
  let checkoutRoot = "";
  let packet = "";
  let snapshot: PacketDigest;

  before(async () => {
    const sandbox = checkout();
    sandbox.write(RUBRIC_FILE, "# Rubric\n");
    sandbox.write(SKILL_RUNNER_FILE, "# Runner\n");
    checkoutRoot = sandbox.root;
    packet = path.join(tempDir(), "packet");
    await buildLegacy(
      sandbox.root,
      "alpha",
      "happy",
      packet,
      2,
      artifactPrompt,
      {
        catalog: async () => ({
          roster: "- alpha: test skill\n- beta: test skill",
          categories: SKILL_CATEGORIES.map((category) => ({ ...category })),
        }),
      },
    );
    snapshot = digestAsset(dirTree(sandbox.root), "skill", "alpha");
  });

  function copy(): string {
    const directory = path.join(tempDir(), "packet");
    cpSync(packet, directory, { recursive: true });
    return directory;
  }

  test("the untouched packet agrees with the digested checkout", () => {
    assert.deepEqual(
      [...snapshot.files.keys()].sort(),
      [bank, target, guide].sort(),
    );
    assert.deepEqual(
      readFileSync(path.join(packet, target)),
      readFileSync(path.join(checkoutRoot, target)),
    );
    agree(copy(), snapshot);
  });

  test("negative: a SKILL.md altered inside the packet is refused for a worktree source", () => {
    const directory = copy();
    write(directory, target, "tampered\n");
    assert.equal(
      thrown(() => agree(directory, snapshot)).message,
      "packet with_skill/happy does not match the digested content at skills/alpha/SKILL.md; rerun with --ref",
    );
  });

  // oracle: TestCycleRecordUnitAgreement (ref)
  test("negative: the same alteration under a ref source is reported as a defect", () => {
    const directory = copy();
    write(directory, target, "tampered\n");
    const text = thrown(() => agree(directory, snapshot, "ref")).message;
    assert.equal(
      text,
      "packet with_skill/happy does not match the digested content at skills/alpha/SKILL.md; the --ref export cannot change, so this is a packet-builder or host defect; report it",
    );
    assert.ok(!text.includes("rerun with --ref"));
  });
});

// oracle: TestCycleRecordUnitAgreement (legacy and configuration layouts)
test("checkPacketAgreement accepts the bank at its repository path or at _eval/bank.md", () => {
  agree(handPacket({ "_eval/bank.md": null, [bank]: "B" }));
  agree(handPacket());
});

const declaredPath = ".github/evals/skills/subjects/alpha.md";
const declaredSnapshot = (): PacketDigest => {
  const snapshot = handSnapshot();
  snapshot.files.set(declaredPath, Buffer.from("D"));
  return snapshot;
};

test("checkPacketAgreement accepts declared subject input at _eval/subject-input.md", () => {
  agree(handPacket({ "_eval/subject-input.md": "D" }), declaredSnapshot());
});

test("negative: a packet without the declared subject input the digest covers is refused", () => {
  assert.equal(
    thrown(() => agree(handPacket(), declaredSnapshot())).message,
    mismatch("with_skill", "happy", declaredPath),
  );
});

test("negative: a packet with declared subject input the digest does not cover is refused", () => {
  assert.equal(
    thrown(() => agree(handPacket({ "_eval/subject-input.md": "D" }))).message,
    mismatch("with_skill", "happy", declaredPath),
  );
});

// oracle: TestCycleRecordUnitAgreement (changed reference)
test("negative: a changed input the packet need not hold is refused by its path", () => {
  assert.equal(
    thrown(() => agree(handPacket({ [guide]: "other" }))).message,
    mismatch("with_skill", "happy", guide),
  );
});

test("an unlinked owned reference may be absent from the packet", () => {
  agree(handPacket({ [guide]: null }));
});

// oracle: TestCycleRecordUnitAgreement (missing target)
test("negative: a packet without the target is refused", () => {
  assert.equal(
    thrown(() => agree(handPacket({ [target]: null }))).message,
    mismatch("with_skill", "happy", target),
  );
});

// oracle: TestCycleRecordUnitAgreement (missing bank)
test("negative: a packet without the bank at either place is refused by the repository path", () => {
  assert.equal(
    thrown(() => agree(handPacket({ "_eval/bank.md": null }))).message,
    mismatch("with_skill", "happy", bank),
  );
});

// oracle: TestCycleRecordUnitAgreement (changed bank)
test("negative: a changed _eval/bank.md is refused by the repository path", () => {
  assert.equal(
    thrown(() => agree(handPacket({ "_eval/bank.md": "other" }))).message,
    mismatch("with_skill", "happy", bank),
  );
});

test("negative: a correct bank at its repository path does not excuse a changed _eval/bank.md", () => {
  assert.equal(
    thrown(() => agree(handPacket({ [bank]: "B", "_eval/bank.md": "other" })))
      .message,
    mismatch("with_skill", "happy", bank),
  );
});

test("negative: with two differing inputs the path that sorts first is reported", () => {
  const reversed: PacketDigest = {
    digest: "",
    guidance: new Set([target]),
    files: new Map<string, Uint8Array>([
      [guide, Buffer.from("R")],
      [target, Buffer.from("S")],
      [bank, Buffer.from("B")],
    ]),
  };
  assert.equal(
    thrown(() =>
      agree(handPacket({ [guide]: "other", [target]: "other" }), reversed),
    ).message,
    mismatch("with_skill", "happy", target),
  );
});

// oracle: TestCycleRecordUnitAgreement (changed target)
test("negative: a mismatch under any source kind but ref advises a rerun", () => {
  for (const kind of ["worktree", "", "REF"])
    assert.equal(
      thrown(() =>
        agree(handPacket({ [target]: "other" }), handSnapshot(), kind),
      ).message,
      mismatch("with_skill", "happy", target, worktreeTail),
    );
  assert.equal(
    thrown(() =>
      agree(handPacket({ "_eval/bank.md": null }), handSnapshot(), "ref"),
    ).message,
    mismatch("with_skill", "happy", bank, refTail),
  );
});

test("negative: a directory replacing the selected target is a packet mismatch", () => {
  const directory = handPacket({ [target]: null });
  mkdirSync(path.join(directory, target), { recursive: true });
  assert.equal(
    thrown(() => agree(directory)).message,
    mismatch("with_skill", "happy", target),
  );
});

test("negative: an unreadable unlinked owned reference reports a read error", () => {
  const directory = handPacket({ [guide]: null });
  mkdirSync(path.join(directory, guide), { recursive: true });
  const error = thrown(() => agree(directory));
  assert.ok(error instanceof FilesystemError);
  assert.equal(isNotExist(error), false);
  assert.ok(!error.message.includes("does not match"));
  // Windows reports a different text for a directory read than Go does there.
  if (process.platform !== "win32")
    assert.equal(
      error.message,
      `read ${path.join(directory, guide)}: is a directory`,
    );
});

// oracle: TestCycleRecordUnitRequireRecorded
test("requireRecorded accepts a recording that holds the target and the bank", () => {
  requireRecorded(handSnapshot(), target, bank);
});

// oracle: TestCycleRecordUnitRequireRecorded
test("negative: requireRecorded refuses a recording without the target", () => {
  const snapshot = handSnapshot();
  snapshot.files.delete(target);
  assert.equal(
    thrown(() => requireRecorded(snapshot, target, bank)).message,
    "digest recorded no bytes for skills/alpha/SKILL.md",
  );
});

// oracle: TestCycleRecordUnitRequireRecorded
test("negative: requireRecorded refuses a recording without the bank", () => {
  const snapshot = handSnapshot();
  snapshot.files.delete(bank);
  assert.equal(
    thrown(() => requireRecorded(snapshot, target, bank)).message,
    "digest recorded no bytes for .github/evals/skills/alpha.md",
  );
});

test("negative: requireRecorded names the target when both are missing", () => {
  assert.equal(
    thrown(() =>
      requireRecorded({ digest: "", files: new Map() }, target, bank),
    ).message,
    "digest recorded no bytes for skills/alpha/SKILL.md",
  );
});

function stubTree(label: string, calls: string[]): Tree {
  return {
    lstat(rel) {
      calls.push(`${label} lstat ${rel}`);
      if (rel === "skills") return { kind: "dir", size: 0 };
      return { kind: "file", size: 0 };
    },
    stat(rel) {
      calls.push(`${label} stat ${rel}`);
      return { kind: "file", size: 0 };
    },
    readFile(rel) {
      calls.push(`${label} readFile ${rel}`);
      return Buffer.from(label);
    },
    readDir(rel) {
      calls.push(`${label} readDir ${rel}`);
      if (rel === ".") return [{ name: "skills", kind: "dir" }];
      return [];
    },
  };
}

test("negative: digestAsset refuses an unknown kind before reading anything", () => {
  const calls: string[] = [];
  assert.equal(
    thrown(() => digestAsset(stubTree("tree", calls), "agent", "alpha"))
      .message,
    'unknown asset kind "agent"',
  );
  assert.deepEqual(calls, []);
});

// oracle: TestCycleRecordUnitDigestRecordsHashedBytes
test("negative: the recording holds exactly the digest inputs with their raw bytes", () => {
  const root = tempDir();
  const skill =
    "---\r\nname: a\r\n---\r\n[guide](references/r.md) [run](scripts/run.sh) [ext](../../ext.sh)\r\n";
  write(root, "skills/a/SKILL.md", skill);
  write(root, "skills/a/references/r.md", "[again](../scripts/run.sh)\n");
  write(root, "skills/a/scripts/run.sh", "raw\r\n");
  write(root, "ext.sh", "external not hashed\r\n");
  write(root, "skills/a/scripts/x.sh", "not an input\n");
  write(root, ".github/evals/skills/a.md", "bank\n");
  const reads: string[] = [];
  const real = dirTree(root);
  const counting: Tree = {
    ...real,
    readFile(rel) {
      reads.push(rel);
      return real.readFile(rel);
    },
  };
  const snapshot = digestAsset(counting, "skill", "a");
  assert.equal(snapshot.digest, computeRootDigest(root, "a"));
  assert.deepEqual([...snapshot.files.keys()].sort(), [
    ".github/evals/skills/a.md",
    "skills/a/SKILL.md",
    "skills/a/references/r.md",
    "skills/a/scripts/run.sh",
  ]);
  assert.equal(
    Buffer.from(snapshot.files.get("skills/a/SKILL.md")!).toString(),
    skill,
  );
  assert.equal(
    Buffer.from(snapshot.files.get("skills/a/references/r.md")!).toString(),
    "[again](../scripts/run.sh)\n",
  );
  assert.deepEqual(
    snapshot.files.get("skills/a/scripts/run.sh"),
    Buffer.from("raw\r\n"),
  );
  assert.equal(snapshot.files.has("skills/a/scripts/x.sh"), false);
  assert.equal(snapshot.files.has("ext.sh"), false);
  // One read per input: a second read could see bytes the hash did not.
  assert.deepEqual(reads.sort(), [...snapshot.files.keys()].sort());
});

test("a failed read fails the digest", () => {
  const real = dirTree(checkout().root);
  const failing: Tree = {
    ...real,
    readFile(rel) {
      if (rel === bank) throw new Error("read failed");
      return real.readFile(rel);
    },
  };
  assert.equal(
    thrown(() => digestAsset(failing, "skill", "alpha")).message,
    "read failed",
  );
});

test("digestAsset returns the digest of the unwrapped tree", () => {
  const sandbox = checkout();
  const snapshot = digestAsset(dirTree(sandbox.root), "skill", "alpha");
  assert.equal(snapshot.digest, computeDigest(dirTree(sandbox.root), "alpha"));
  assert.match(snapshot.digest, /^[0-9a-f]{64}$/);
  assert.deepEqual(
    Buffer.from(snapshot.files.get(target)!),
    sandbox.read(target),
  );
});

test("negative: the overlay serves the skill directory from the snapshot and sibling paths from the rest", () => {
  const calls: string[] = [];
  const overlay = overlayFs(
    "skills/alpha/",
    stubTree("skill", calls),
    stubTree("rest", calls),
  );
  assert.deepEqual(calls, ["skill readDir .", "skill lstat skills"]);
  const routed = (rel: string): string[] => {
    calls.length = 0;
    overlay.lstat(rel);
    overlay.stat(rel);
    overlay.readFile(rel);
    overlay.readDir(rel);
    return [...calls];
  };
  const all = (label: string, rel: string) =>
    ["lstat", "stat", "readFile", "readDir"].map(
      (method) => `${label} ${method} ${rel}`,
    );
  for (const rel of ["skills/alpha", "skills/alpha/SKILL.md"])
    assert.deepEqual(routed(rel), all("skill", rel));
  for (const rel of [
    ".github/evals/skills/alpha.md",
    "skills/alphabet/SKILL.md",
  ])
    assert.deepEqual(routed(rel), all("rest", rel));
  assert.deepEqual(routed("skills"), [
    ...all("rest", "skills"),
    "skill readDir skills",
  ]);
});

test("the overlay rejects a linked snapshot parent before probing owned paths", () => {
  const current = dirTree(checkout().root);
  const old = dirTree(oldSnapshot());
  const calls: string[] = [];
  const snapshot: Tree = {
    ...old,
    lstat(rel) {
      calls.push(`lstat ${rel}`);
      if (rel === "skills") return { kind: "symlink", size: 0 };
      return old.lstat(rel);
    },
    readDir(rel) {
      calls.push(`readDir ${rel}`);
      return old.readDir(rel);
    },
  };
  assert.throws(
    () =>
      digestAsset(
        overlayFs("skills/alpha/", snapshot, current),
        "skill",
        "alpha",
      ),
    /skills: symlinks are not supported/,
  );
  assert.deepEqual(calls, ["readDir .", "lstat skills"]);
});

test("the overlay checks snapshot spelling for the target and keeps current siblings", () => {
  const current = dirTree(checkout().root);
  const snapshot = oldSnapshot("[other](../beta/SKILL.md)\n");
  const tree = dirTree(snapshot);
  const overlay = overlayFs("skills/alpha/", tree, current);
  assert.deepEqual(
    overlay.readFile("skills/beta/SKILL.md"),
    current.readFile("skills/beta/SKILL.md"),
  );
  const capture = (old: Tree) =>
    digestAsset(overlayFs("skills/alpha/", old, current), "skill", "alpha");
  assert.equal(capture(tree).files.has("skills/beta/SKILL.md"), false);
  for (const [path, alias] of [
    [".", "Skills"],
    ["skills", "Alpha"],
  ] as const) {
    const ambiguous: Tree = {
      ...tree,
      readDir(rel) {
        const entries = tree.readDir(rel);
        if (rel === path) entries.push({ name: alias, kind: "dir" });
        return entries;
      },
    };
    assert.throws(() => capture(ambiguous), /ambiguous case alias skills/);
  }
});

// oracle: TestCycleRecordUnitOverlay
test("a digest over the overlay hashes the snapshot's skill and the evaluated bank", () => {
  const tree = tempDir();
  const old = tempDir();
  write(tree, "skills/a/SKILL.md", "current\n");
  write(tree, "skills/a/references/r.md", "ref\n");
  write(tree, ".github/evals/skills/a.md", "bank\n");
  write(old, "skills/a/SKILL.md", "old\n");
  const snapshot = digestAsset(
    overlayFs("skills/a/", dirTree(old), dirTree(tree)),
    "skill",
    "a",
  );
  assert.deepEqual([...snapshot.files.keys()].sort(), [
    ".github/evals/skills/a.md",
    "skills/a/SKILL.md",
  ]);
  assert.equal(
    Buffer.from(snapshot.files.get("skills/a/SKILL.md")!).toString(),
    "old\n",
  );
  assert.equal(
    Buffer.from(snapshot.files.get(".github/evals/skills/a.md")!).toString(),
    "bank\n",
  );
});

const noArtifacts = new Map<string, ArtifactScenario>();
const worktreeRecord = { kind: "worktree", commit: null, dirty: null };

interface Cycle {
  sandbox: Sandbox;
  config: Config;
  source: Source;
}

function cycle(
  providers: Provider[] = [{ name: "claude", model: "claude-test-model" }],
): Cycle {
  const sandbox = checkout();
  return {
    sandbox,
    config: {
      repoRoot: sandbox.root,
      skill: "alpha",
      providers,
      outputDir: tempDir(),
      timeout: 0n,
      baseline: "",
      baselineSet: false,
      ref: "",
      outputDefaulted: false,
    },
    source: {
      root: sandbox.root,
      record: { ...worktreeRecord },
      remove: async () => {},
    },
  };
}

function lane(name: string, root: string, snapshot = ""): ConfigurationRecord {
  return { name, root, snapshot, packets: null };
}

const withSkill = lane("with_skill", ".");

function guidanceCycle() {
  const run = cycle();
  run.config.scenarios = ["happy"];
  run.sandbox.write(
    ".claude-plugin/plugin.json",
    '{"skills":["./skills/forge"]}\n',
  );
  run.sandbox.write(RUBRIC_FILE, "# Rubric\n");
  run.sandbox.write(SKILL_RUNNER_FILE, "# Runner\n");
  return run;
}

test("legacy batch keeps a selected root prompt even after its source disappears", async () => {
  const { sandbox, config, source } = guidanceCycle();
  const lanes = [lane("with_skill", ".")];
  // The legacy harness can select a path outside the digest's discovery roots.
  sandbox.write(SKILL_RUNNER_FILE, "[prompt](../../../../prompt.md)\n");
  sandbox.write("prompt.md", "source\n");
  await preparePackets(config, lanes, { reader: unusedReader });
  rmSync(path.join(sandbox.root, "prompt.md"));
  const err = await rejection(
    verifyPackets(config, lanes, source, noArtifacts),
  );
  assert.equal(err.message, mismatch("with_skill", "happy", "prompt.md"));
});

for (const mode of ["legacy", "paired"]) {
  async function stageMissingPrompt() {
    const { sandbox, config, source } = guidanceCycle();
    const lanes = [lane("with_skill", ".")];
    if (mode === "paired") {
      config.baselineSet = true;
      config.baseline = "none";
      lanes.push(lane("without_skill", "controls/without_skill"));
    }
    sandbox.write(target, `${sandbox.read(target)}\n[root](../../Prompt.md)\n`);
    assert.ok(
      !readdirSync(sandbox.root).some((name) => /^prompt\.md$/i.test(name)),
    );
    await preparePackets(config, lanes, {
      reader: unusedReader,
      validateManifest: async () => {},
    });
    const packet = path.join(config.outputDir, "packets/happy");
    const generated = readFileSync(path.join(packet, "prompt.md"));
    const verify = () => verifyPackets(config, lanes, source, noArtifacts);
    return { sandbox, packet, generated, current: lanes[0]!, verify };
  }

  test(`${mode} ignores the generated prompt for a missing mixed-case root link`, async () => {
    const { sandbox, verify } = await stageMissingPrompt();
    assert.equal(
      (await verify()).digest,
      computeRootDigest(sandbox.root, "alpha"),
    );
  });

  test(`${mode} rejects a mixed-case root link when a selected source disappeared after rendering`, async () => {
    const { current, verify } = await stageMissingPrompt();
    // Model the pre-render source list after only the generated prompt remains.
    if (mode === "legacy")
      current.legacyInputs!.get("happy")!.push("Prompt.md");
    else
      current
        .packets!.get("happy")!
        .inputs.push({ path: "Prompt.md", role: "shared" });
    assert.equal(
      (await rejection(verify())).message,
      mismatch("with_skill", "happy", "Prompt.md"),
    );
  });

  test(`${mode} requires a distinct staged source when a mixed-case root link was selected`, async () => {
    const { sandbox, packet, generated, current, verify } =
      await stageMissingPrompt();
    if (mode === "legacy")
      current.legacyInputs!.get("happy")!.push("Prompt.md");
    else
      current
        .packets!.get("happy")!
        .inputs.push({ path: "Prompt.md", role: "shared" });
    assert.equal(
      (await rejection(verify())).message,
      mismatch("with_skill", "happy", "Prompt.md"),
    );
    // A case-sensitive packet directory can hold both files independently.
    if (!existsSync(path.join(packet, "Prompt.md"))) {
      write(packet, "Prompt.md", generated);
      assert.equal(
        (await verify()).digest,
        computeRootDigest(sandbox.root, "alpha"),
      );
    }
  });

  test(`${mode} ignores a generated root prompt but checks nested owned prompt guidance`, async () => {
    const run = guidanceCycle();
    const { sandbox, config, source } = run;
    const lanes = [lane("with_skill", ".")];
    if (mode === "paired") {
      config.baselineSet = true;
      config.baseline = "none";
      lanes.push(lane("without_skill", "controls/without_skill"));
    }
    sandbox.write(
      target,
      `${sandbox.read(target)}\n[root](../../prompt.md) [dir](docs) [nested](docs/prompt.md) [missing](missing/dir)\n`,
    );
    sandbox.write("skills/alpha/docs/prompt.md", "nested\n");
    await preparePackets(config, lanes, {
      reader: unusedReader,
      validateManifest: async () => {},
    });
    const verify = () => verifyPackets(config, lanes, source, noArtifacts);
    const record = await verify();
    assert.deepEqual(
      record.control,
      mode === "paired"
        ? { configuration: "without_skill", digest: null }
        : null,
    );
    const packet = path.join(config.outputDir, "packets/happy");
    write(packet, "skills/alpha/docs/prompt.md", "changed\n");
    assert.equal(
      (await rejection(verify())).message,
      mismatch("with_skill", "happy", "skills/alpha/docs/prompt.md"),
    );
    write(packet, "skills/alpha/docs/prompt.md", "nested\n");
    assert.equal(
      (await verify()).digest,
      computeRootDigest(sandbox.root, "alpha"),
    );
  });
}

/** Writes one lane's four packets in the configuration layout. */
function writePackets(
  run: Cycle,
  root: string,
  skill: string | Uint8Array = run.sandbox.read(target),
  only: readonly string[] = defaultScenarios,
): void {
  for (const scenario of only) {
    const directory = path.join(
      run.config.outputDir,
      root,
      "packets",
      scenario,
    );
    write(directory, target, skill);
    write(directory, "_eval/bank.md", run.sandbox.read(bank));
    write(directory, guide, run.sandbox.read(guide));
  }
}

function oldSnapshot(skill: string | null = "old body\n"): string {
  const directory = tempDir();
  mkdirSync(path.join(directory, "skills/alpha"), { recursive: true });
  if (skill !== null) write(directory, target, skill);
  return directory;
}

test("verifyPackets builds the record of a current-only run", async () => {
  const run = cycle();
  writePackets(run, ".");
  const record = await verifyPackets(
    run.config,
    [withSkill],
    run.source,
    noArtifacts,
  );
  assert.deepEqual(record, {
    version: 1n,
    kind: "skill",
    name: "alpha",
    asset: target,
    digest: computeRootDigest(run.sandbox.root, "alpha"),
    source: worktreeRecord,
    control: null,
    providers: [{ name: "claude", requestedModel: "claude-test-model" }],
    scenarios: ["happy", "edge", "routing_boundary", "adversarial"],
    startedAt: "",
  });
  assert.equal(record.source, run.source.record);
  assert.notEqual(record.scenarios, defaultScenarios);
  assert.equal(Object.isFrozen(record.scenarios), false);
});

test("negative: every scenario's with_skill packet is checked", async () => {
  for (const scenario of defaultScenarios) {
    const run = cycle();
    writePackets(run, ".");
    writePackets(run, ".", "tampered\n", [scenario]);
    assert.equal(
      (
        await rejection(
          verifyPackets(run.config, [withSkill], run.source, noArtifacts),
        )
      ).message,
      mismatch("with_skill", scenario, target),
    );
  }
});

test("negative: the source kind chooses the wording", async () => {
  const run = cycle();
  writePackets(run, ".", "tampered\n");
  run.source.record = { kind: "ref", ref: "HEAD", commit: "0".repeat(40) };
  assert.equal(
    (
      await rejection(
        verifyPackets(run.config, [withSkill], run.source, noArtifacts),
      )
    ).message,
    mismatch("with_skill", "happy", target, refTail),
  );
  run.source.record = { kind: 7 };
  assert.equal(
    (
      await rejection(
        verifyPackets(run.config, [withSkill], run.source, noArtifacts),
      )
    ).message,
    mismatch("with_skill", "happy", target, worktreeTail),
  );
});

test("negative: the record pins each provider's requested model in configuration order", async () => {
  const run = cycle([
    { name: "codex", model: "codex-pin-1" },
    { name: "claude", model: "claude-pin-2" },
  ]);
  writePackets(run, ".");
  const record = await verifyPackets(
    run.config,
    [withSkill],
    run.source,
    noArtifacts,
  );
  assert.deepEqual(record.providers, [
    { name: "codex", requestedModel: "codex-pin-1" },
    { name: "claude", requestedModel: "claude-pin-2" },
  ]);
  await publishRecord(run.config.outputDir, record);
  const text = readFileSync(
    path.join(run.config.outputDir, "cycle.json"),
    "utf8",
  );
  assert.ok(
    text.includes(
      '      "name": "codex",\n      "requested_model": "codex-pin-1"\n',
    ),
  );
  assert.ok(
    text.includes(
      '      "name": "claude",\n      "requested_model": "claude-pin-2"\n',
    ),
  );
});

test("a run without providers records a null provider list", async () => {
  const run = cycle([]);
  writePackets(run, ".");
  const record = await verifyPackets(
    run.config,
    [withSkill],
    run.source,
    noArtifacts,
  );
  assert.equal(record.providers, null);
});

test("old_skill digests only its own snapshot files while still staging shared files from the evaluated tree", async () => {
  const { sandbox, config, source } = guidanceCycle();
  const old = oldSnapshot(
    "[local](scripts/run.sh) [shared](../beta/shared.md)\n",
  );
  const local = "skills/alpha/scripts/run.sh";
  const shared = "skills/beta/shared.md";
  write(old, local, "snapshot\n");
  write(old, shared, "ignored\n");
  sandbox.write(local, "current\n");
  sandbox.write(shared, "evaluated\n");
  sandbox.write(
    target,
    `${sandbox.read(target)}\n[injected](../../current.md)\n`,
  );
  sandbox.write("current.md", "[current only](extra.md)\n");
  sandbox.write("extra.md", "extra\n");
  config.baselineSet = true;
  config.baseline = old;
  const control = lane("old_skill", "controls/old_skill", old);
  const lanes = [lane("with_skill", "."), control];
  await preparePackets(config, lanes, {
    reader: unusedReader,
    validateManifest: async () => {},
  });
  const verify = () => verifyPackets(config, lanes, source, noArtifacts);
  const digest = (await verify()).control!.digest;
  // The control digest depends only on old_skill's owned snapshot files + bank.
  const merged = tempDir();
  for (const rel of [target, local])
    write(merged, rel, readFileSync(path.join(old, rel)));
  write(merged, bank, sandbox.read(bank));
  assert.equal(digest, computeRootDigest(merged, "alpha"));
  const packet = path.join(config.outputDir, control.root, "packets/happy");
  assert.equal(readFileSync(path.join(packet, shared), "utf8"), "evaluated\n");
  rmSync(path.join(packet, local));
  assert.equal(
    (await rejection(verify())).message,
    mismatch("old_skill", "happy", local),
  );
  write(packet, local, "snapshot\n");
  // Editing a linked file in another skill does not invalidate old_skill's digest.
  sandbox.write(shared, "changed\n");
  assert.equal((await verify()).control!.digest, digest);
});

test("negative: an old_skill control is digested from its snapshot and its packets are checked against it", async () => {
  const run = cycle();
  const snapshot = oldSnapshot();
  const lanes = [withSkill, lane("old_skill", "controls/old_skill", snapshot)];
  writePackets(run, ".");
  writePackets(run, "controls/old_skill", "old body\n");
  // The snapshot has no references, so the control packets hold none either.
  for (const scenario of defaultScenarios)
    rmSync(
      path.join(
        run.config.outputDir,
        "controls/old_skill/packets",
        scenario,
        guide,
      ),
    );

  const record = await verifyPackets(
    run.config,
    lanes,
    run.source,
    noArtifacts,
  );
  const merged = tempDir();
  cpSync(run.sandbox.root, merged, { recursive: true });
  rmSync(path.join(merged, "skills/alpha"), { recursive: true });
  cpSync(
    path.join(snapshot, "skills/alpha"),
    path.join(merged, "skills/alpha"),
    { recursive: true },
  );
  assert.equal(record.digest, computeRootDigest(run.sandbox.root, "alpha"));
  assert.deepEqual(record.control, {
    configuration: "old_skill",
    digest: computeRootDigest(merged, "alpha"),
  });
  assert.notEqual(record.control!.digest, record.digest);

  writePackets(run, "controls/old_skill", run.sandbox.read(target), ["happy"]);
  assert.equal(
    (await rejection(verifyPackets(run.config, lanes, run.source, noArtifacts)))
      .message,
    "packet old_skill/happy does not match the digested content at skills/alpha/SKILL.md; rerun with --ref",
  );
});

test("negative: a without_skill control records no digest and its packets are not examined", async () => {
  const run = cycle();
  const lanes = [withSkill, lane("without_skill", "controls/without_skill")];
  writePackets(run, ".");
  const record = await verifyPackets(
    run.config,
    lanes,
    run.source,
    noArtifacts,
  );
  assert.deepEqual(record.control, {
    configuration: "without_skill",
    digest: null,
  });

  writePackets(run, "controls/without_skill", "tampered\n");
  assert.deepEqual(
    (await verifyPackets(run.config, lanes, run.source, noArtifacts)).control,
    { configuration: "without_skill", digest: null },
  );
});

test("negative: the artifact cache is compared with the digested bank before any packet is read", async () => {
  const run = cycle();
  const plan = new Map<string, ArtifactScenario>([
    [
      "happy",
      {
        declarations: [
          {
            turn: 1,
            source: "docs/original.md",
            path: "outputs/copy.md",
            assertion_id: "H-1",
          },
        ],
        inputs: new Map(),
      },
    ],
  ]);
  assert.equal(
    (await rejection(verifyPackets(run.config, [withSkill], run.source, plan)))
      .message,
    "artifact cache with_skill/happy declarations do not match the digested bank at .github/evals/skills/alpha.md",
  );
});

test("a failed digest of the evaluated tree is reported with the asset and keeps its cause", async () => {
  const run = cycle();
  writePackets(run, ".");
  run.sandbox.remove(bank);
  const error = await rejection(
    verifyPackets(run.config, [withSkill], run.source, noArtifacts),
  );
  assert.ok(error.cause instanceof Error);
  assert.equal(
    error.message,
    `digest skills/alpha/SKILL.md: ${error.cause.message}`,
  );
  assert.equal(isNotExist(error), true);
});

test("a failed old_skill digest is reported after the with_skill packets are checked", async () => {
  const run = cycle();
  const lanes = [
    withSkill,
    lane("old_skill", "controls/old_skill", oldSnapshot(null)),
  ];
  writePackets(run, ".");
  const error = await rejection(
    verifyPackets(run.config, lanes, run.source, noArtifacts),
  );
  assert.ok(error.cause instanceof Error);
  assert.equal(
    error.message,
    `digest old_skill skills/alpha/SKILL.md: ${error.cause.message}`,
  );

  writePackets(run, ".", "tampered\n", ["happy"]);
  assert.equal(
    (await rejection(verifyPackets(run.config, lanes, run.source, noArtifacts)))
      .message,
    mismatch("with_skill", "happy", target),
  );
});

const digestA = "a".repeat(64);

function record(overrides: Partial<CycleRecord> = {}): CycleRecord {
  return {
    version: 1n,
    kind: "skill",
    name: "alpha",
    asset: target,
    digest: digestA,
    source: { kind: "worktree", commit: null, dirty: null },
    control: null,
    providers: [{ name: "claude", requestedModel: "claude-test-model" }],
    scenarios: [...defaultScenarios],
    startedAt: "",
    ...overrides,
  };
}

const wholeSecond = () => Math.floor(Date.now() / 1000) * 1000;

test("negative: publishRecord stamps a UTC second and writes Go's cycle.json", async () => {
  const output = tempDir();
  const input = record({
    control: { configuration: "without_skill", digest: null },
  });
  const earliest = wholeSecond();
  const written = await publishRecord(output, input);
  const latest = wholeSecond();

  assert.match(written.startedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  const stamped = Date.parse(written.startedAt);
  assert.ok(stamped >= earliest && stamped <= latest);
  assert.equal(input.startedAt, "");
  assert.notEqual(written, input);

  const data = readFileSync(path.join(output, "cycle.json"));
  assert.equal(
    data.toString(),
    `{
  "version": 1,
  "kind": "skill",
  "name": "alpha",
  "asset": "skills/alpha/SKILL.md",
  "digest": "${digestA}",
  "source": {
    "commit": null,
    "dirty": null,
    "kind": "worktree"
  },
  "control": {
    "configuration": "without_skill",
    "digest": null
  },
  "providers": [
    {
      "name": "claude",
      "requested_model": "claude-test-model"
    }
  ],
  "scenarios": [
    "happy",
    "edge",
    "routing_boundary",
    "adversarial"
  ],
  "started_at": "${written.startedAt}"
}
`,
  );
  assert.deepEqual(decodeCycleRecord(data), written);
});

test("negative: started_at truncates the second and never rounds it", async () => {
  const output = tempDir();
  mock.timers.enable({
    apis: ["Date"],
    now: Date.UTC(2026, 10, 10, 21, 52, 3, 999),
  });
  let written: CycleRecord;
  try {
    written = await publishRecord(output, record());
  } finally {
    mock.timers.reset();
  }
  assert.equal(written.startedAt, "2026-11-10T21:52:03Z");
  assert.ok(
    readFileSync(path.join(output, "cycle.json"), "utf8").endsWith(
      '  "started_at": "2026-11-10T21:52:03Z"\n}\n',
    ),
  );
});

test("negative: a current-only record has no control key and a later publication replaces it", async () => {
  const output = tempDir();
  const first = await publishRecord(output, record());
  assert.equal(
    readFileSync(path.join(output, "cycle.json"), "utf8"),
    cycleRecordText({
      name: "alpha",
      digest: digestA,
      control: null,
      providers: [{ name: "claude", requestedModel: "claude-test-model" }],
      startedAt: first.startedAt,
    }),
  );

  const paired = record({
    source: { kind: "ref", ref: "HEAD", commit: "c".repeat(40) },
    control: { configuration: "old_skill", digest: "b".repeat(64) },
    providers: [
      { name: "claude", requestedModel: "claude-test-model" },
      { name: "codex", requestedModel: "codex-test-model" },
    ],
  });
  const second = await publishRecord(output, paired);
  assert.equal(
    readFileSync(path.join(output, "cycle.json"), "utf8"),
    cycleRecordText({
      name: "alpha",
      digest: digestA,
      source: { kind: "ref", ref: "HEAD", commit: "c".repeat(40) },
      control: { configuration: "old_skill", digest: "b".repeat(64) },
      providers: paired.providers!,
      startedAt: second.startedAt,
    }),
  );
  assert.deepEqual(readdirSync(output), ["cycle.json"]);
});

test("negative: null lists and a null source are written as null", async () => {
  const output = tempDir();
  const written = await publishRecord(
    output,
    record({ digest: null, source: null, providers: null, scenarios: null }),
  );
  const data = readFileSync(path.join(output, "cycle.json"));
  assert.equal(
    data.toString(),
    `{
  "version": 1,
  "kind": "skill",
  "name": "alpha",
  "asset": "skills/alpha/SKILL.md",
  "digest": null,
  "source": null,
  "providers": null,
  "scenarios": null,
  "started_at": "${written.startedAt}"
}
`,
  );
  assert.deepEqual(decodeCycleRecord(data), written);
});

test("a publication failure rejects with the storage error unchanged", async () => {
  const output = path.join(tempDir(), "missing");
  const error = await rejection(publishRecord(output, record()));
  assert.ok(!error.message.startsWith("publish cycle.json: publish"));
  assert.ok(isNotExist(error));
});

test("publishRecord and decodeCycleRecord round-trip effort and grader_effort on providers", async () => {
  const output = tempDir();
  const written = await publishRecord(
    output,
    record({
      providers: [
        {
          name: "claude",
          requestedModel: "claude-haiku-5-5",
          graderModel: "claude-sonnet-5-6",
          effort: "medium",
          graderEffort: "high",
        },
        {
          name: "codex",
          requestedModel: "gpt-6-luna",
          effort: "high",
        },
      ],
    }),
  );
  const data = readFileSync(path.join(output, "cycle.json"));
  const text = data.toString("utf8");
  assert.match(text, /"effort": "medium"/);
  assert.match(text, /"grader_effort": "high"/);
  assert.deepEqual(decodeCycleRecord(data), written);
});
