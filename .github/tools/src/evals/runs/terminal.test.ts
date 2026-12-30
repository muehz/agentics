import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { enginePackages } from "../platform/koffi-pin.ts";
import { indentJson } from "../encoding/json-indent.ts";
import { marshal } from "../encoding/json-write.ts";
import { openRoot, type Root } from "../storage/root.ts";
import { MaxEvidenceBytes } from "./reader.ts";
import {
  engineContentDigest,
  readTerminal,
  TerminalError,
  TerminalFile,
  TerminalReasons,
  verifyPinnedTerminal,
  writeTerminal,
  type TerminalInput,
  type TerminalMetadata,
  type TerminalRecord,
} from "./terminal.ts";

const evalsRoot = fileURLToPath(new URL("../", import.meta.url));
/** Where the engine lies in its repository, whose package.json pins packages. */
const enginePath = ".github/tools/src/evals";
const manifest = readFileSync(
  path.join(evalsRoot, "../../../../package.json"),
  "utf8",
);
const sha = (data: string | Uint8Array) =>
  createHash("sha256").update(data).digest("hex");

function temp(t: TestContext): string {
  const dir = mkdtempSync(
    path.join(realpathSync(tmpdir()), "agentics-terminal-"),
  );
  t.after(() =>
    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }),
  );
  return dir;
}

function put(root: string, rel: string, data: string): string {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
  return file;
}

const metadata = (): TerminalMetadata => ({
  skill: {
    name: "alpha",
    asset: "skills/alpha/SKILL.md",
    digest: "skill-digest",
    source: { kind: "ref", ref: "main", commit: "abc", dirty: false },
  },
  control: "none",
  scenarios: ["happy"],
  scenarioSubset: true,
  controlsSkipped: false,
  providers: [],
  packets: [],
  subScenarioChunkSize: 1,
  imageDigest: "none",
  agxDigest: "none",
  fixtureDigest: "none",
  platform: "linux",
  architecture: "x64",
  nodeVersion: "v1.0.0",
  cliVersions: [{ provider: "claude", versions: "unknown" }],
  engine: { revision: "unknown", contentDigest: "unknown" },
});

/** One scored lane, its chunk, its packet and its failure record. */
function runTree(root: string) {
  const run = `run-${randomUUID()}`;
  const attempt = `attempt-${randomUUID()}`;
  const stem = `happy/claude.${attempt}`;
  const card = JSON.stringify({ grading: { method: "separate-provider-v1" } });
  const delivery = JSON.stringify({
    run,
    attempt,
    lane: "claude",
    scenario: "happy",
    configuration: "with_skill",
    kind: "subject",
    turns: [
      {
        caseId: "s1",
        turn: 1,
        opening: {
          access: { kind: "read-only" },
          reader: true,
          dispatch: false,
        },
      },
      { caseId: "s1", turn: 2 },
    ],
  });
  put(root, "cycle.json", "{}\n");
  const prompt = put(root, "packets/happy/prompt.md", "prompt\n");
  mkdirSync(path.join(root, "packets/edge"), { recursive: true });
  linkSync(prompt, path.join(root, "packets/edge/prompt.md"));
  put(root, "controls/without_skill/packets/happy/prompt.md", "control\n");
  put(root, "happy/chunks/chunk-01/claude.stdout", "");
  put(root, "happy/claude.failure.json", "{}\n");
  put(root, "happy/claude.scorecard.json", card);
  put(root, `${stem}.delivery.json`, delivery);
  put(
    root,
    `${stem}.delivery-grade.json`,
    JSON.stringify({
      run,
      attempt,
      lane: "claude",
      deliveryDigest: sha(delivery),
      scorecardDigest: sha(card),
      assertionIds: [],
    }),
  );
  return { run, attempt, stem, card, delivery };
}

const input = (overrides: Partial<TerminalInput> = {}): TerminalInput => ({
  kind: "cycle",
  attempt: `cycle-${randomUUID()}`,
  lanes: [
    {
      scenario: "happy",
      configuration: "with_skill",
      lane: "claude",
      grader: "claude",
      directory: "happy",
    },
  ],
  metadata: () => metadata(),
  outcome: () => "complete",
  now: () => new Date("2026-02-03T04:05:06.789Z"),
  ...overrides,
});

/** An open root with some of its operations replaced. Its owner closes it. */
const alteredRoot = (real: Root, changes: Partial<Root>): Root => ({
  lstat: (rel) => real.lstat(rel),
  stat: (rel) => real.stat(rel),
  readDir: (rel, options) => real.readDir(rel, options),
  readlink: (rel) => real.readlink(rel),
  open: (rel, flags) => real.open(rel, flags),
  close: async () => {},
  ...changes,
});

const encode = (record: unknown) => `${indentJson(marshal(record))}\n`;
const recordAt = (root: string): TerminalRecord =>
  JSON.parse(readFileSync(path.join(root, TerminalFile), "utf8"));

/** Recomputes the record's own digest, as someone rewriting it could. */
function reseal(record: TerminalRecord): string {
  const { recordDigest: _old, ...body } = record;
  return encode({ ...body, recordDigest: sha(marshal(body)) });
}

test("the record binds every retained file and the lane's delivery, card and grade", async (t) => {
  const root = temp(t);
  const lane = runTree(root);
  const request = input();
  const written = await writeTerminal(root, request);
  const bytes = readFileSync(path.join(root, TerminalFile));
  assert.equal(written.digest, sha(bytes));

  const read = await readTerminal(root, { expectedDigest: written.digest });
  assert.ok(read);
  assert.equal(read.digest, written.digest);
  assert.deepEqual(read.record, written.record);
  const { record } = read;
  assert.equal(record.protocol, 1);
  assert.equal(record.kind, "cycle");
  assert.equal(record.attempt, request.attempt);
  assert.equal(record.outcome, "complete");
  assert.equal(record.completedAt, "2026-02-03T04:05:06.789Z");
  assert.deepEqual(record.metadata, metadata());

  const files = record.inventory.files;
  assert.deepEqual(
    files.map((file) => file.path),
    [
      "controls/without_skill/packets/happy/prompt.md",
      "cycle.json",
      "happy/chunks/chunk-01/claude.stdout",
      `${lane.stem}.delivery-grade.json`,
      `${lane.stem}.delivery.json`,
      "happy/claude.failure.json",
      "happy/claude.scorecard.json",
      "packets/edge/prompt.md",
      "packets/happy/prompt.md",
    ],
  );
  for (const file of files)
    assert.equal(
      file.digest,
      sha(readFileSync(path.join(root, file.path))),
      file.path,
    );
  assert.equal(record.inventory.digest, sha(marshal(files)));
  assert.deepEqual(record.lanes, [
    {
      scenario: "happy",
      configuration: "with_skill",
      lane: "claude",
      identity: "retained",
      run: lane.run,
      attempt: lane.attempt,
      delivery: {
        path: `${lane.stem}.delivery.json`,
        digest: sha(lane.delivery),
        kind: "subject",
      },
      scorecard: {
        path: "happy/claude.scorecard.json",
        digest: sha(lane.card),
      },
      grade: {
        path: `${lane.stem}.delivery-grade.json`,
        digest: sha(
          readFileSync(path.join(root, `${lane.stem}.delivery-grade.json`)),
        ),
      },
      gradingMethod: "separate-provider-v1",
      sessions: [{ access: "read-only", reader: true, dispatch: false }],
      outcome: "none",
      observation: null,
      baseCommit: "none",
    },
  ]);
});

test("a lane without retained delivery is listed as missing, never filled in", async (t) => {
  const root = temp(t);
  put(root, "cycle.json", "{}\n");
  const { record } = await writeTerminal(
    root,
    input({ outcome: () => "interrupted" }),
  );
  assert.deepEqual(record.lanes, [
    {
      scenario: "happy",
      configuration: "with_skill",
      lane: "claude",
      identity: "missing",
      run: null,
      attempt: null,
      delivery: null,
      scorecard: null,
      grade: null,
      gradingMethod: "unknown",
      sessions: "unknown",
      outcome: "none",
      observation: null,
      baseCommit: "none",
    },
  ]);
});

test("a root without a record reads as missing", async (t) => {
  const root = temp(t);
  runTree(root);
  assert.equal(await readTerminal(root), null);
});

for (const [name, edit] of [
  ["changed", (root: string) => put(root, "cycle.json", "{ }\n")],
  ["removed", (root: string) => rmSync(path.join(root, "cycle.json"))],
  ["added", (root: string) => put(root, "happy/extra.txt", "x")],
  [
    "added at the record's own name in a subdirectory",
    (root: string) => put(root, "happy/terminal.json", "{}\n"),
  ],
] as const)
  test(`negative: a file ${name} after completion fails verification`, async (t) => {
    const root = temp(t);
    runTree(root);
    await writeTerminal(root, input());
    edit(root);
    await assert.rejects(
      readTerminal(root),
      /terminal inventory: .*(cycle\.json|extra\.txt|terminal\.json)/,
    );
  });

test("later review and adjudication receipts are allowed additions", async (t) => {
  const root = temp(t);
  runTree(root);
  const { digest } = await writeTerminal(root, input());
  put(root, "happy/claude.review.json", "{}\n");
  put(root, "happy/claude.adjudication.json", "{}\n");
  assert.equal((await readTerminal(root))?.digest, digest);
  put(root, "happy/claude.review.json.bak", "{}\n");
  await assert.rejects(readTerminal(root), /terminal inventory: added/);
});

test("negative: every field edited without its digest fails verification", async (t) => {
  const root = temp(t);
  runTree(root);
  await writeTerminal(root, input());
  const original = recordAt(root);
  const edits: Record<string, (record: TerminalRecord) => void> = {
    attempt: (r) => (r.attempt = `cycle-${randomUUID()}`),
    outcome: (r) => (r.outcome = "incomplete"),
    completedAt: (r) => (r.completedAt = "2026-02-03T04:05:06.790Z"),
    kind: (r) => (r.kind = "smoke"),
    metadata: (r) => (r.metadata.nodeVersion = "v2.0.0"),
    lanes: (r) => (r.lanes[0]!.gradingMethod = "other"),
  };
  // The inventory, its digest and the protocol have checks of their own.
  assert.deepEqual(
    Object.keys(original)
      .filter((key) => !["inventory", "protocol", "recordDigest"].includes(key))
      .sort(),
    Object.keys(edits).sort(),
  );
  for (const [field, edit] of Object.entries(edits)) {
    const changed = structuredClone(original);
    edit(changed);
    writeFileSync(path.join(root, TerminalFile), encode(changed));
    await assert.rejects(
      readTerminal(root),
      /terminal record digest mismatch/,
      field,
    );
  }
  const relisted = structuredClone(original);
  relisted.inventory.files[0]!.digest = sha("other");
  writeFileSync(path.join(root, TerminalFile), encode(relisted));
  await assert.rejects(readTerminal(root), /terminal record digest mismatch/);
  writeFileSync(path.join(root, TerminalFile), reseal(relisted));
  await assert.rejects(readTerminal(root), /terminal inventory digest/);
});

test("negative: only a pinned digest exposes a rewritten and resealed record", async (t) => {
  const root = temp(t);
  runTree(root);
  const { digest } = await writeTerminal(root, input());
  const rewritten = recordAt(root);
  rewritten.completedAt = "2026-02-04T00:00:00.000Z";
  writeFileSync(path.join(root, TerminalFile), reseal(rewritten));
  assert.ok(await readTerminal(root), "the stored digest cannot detect this");
  await assert.rejects(
    readTerminal(root, { expectedDigest: digest }),
    /terminal record differs from the expected digest/,
  );
});

test("negative: malformed and noncanonical records are refused", async (t) => {
  const root = temp(t);
  runTree(root);
  await writeTerminal(root, input());
  const original = recordAt(root);
  const file = path.join(root, TerminalFile);
  const refuse = async (text: string, pattern: RegExp) => {
    writeFileSync(file, text);
    await assert.rejects(readTerminal(root), pattern);
  };
  await refuse(JSON.stringify(original), /not in canonical form/);
  await refuse(
    reseal({ ...original, extra: 1 } as unknown as TerminalRecord),
    /unexpected field extra/,
  );
  await refuse(
    reseal({ ...original, outcome: "done" } as unknown as TerminalRecord),
    /outcome/,
  );
  await refuse(
    reseal({ ...original, protocol: 2 } as unknown as TerminalRecord),
    /protocol/,
  );
  await refuse(
    reseal({ ...original, completedAt: "2026-02-03T04:05:06Z" }),
    /completedAt/,
  );
  await refuse(
    encode(original).replace("{", '{"outcome":"complete",'),
    /duplicate/i,
  );
  const unbound = structuredClone(original);
  unbound.lanes[0]!.scorecard!.digest = sha("other");
  await refuse(reseal(unbound), /names no inventoried file/);
});

test("negative: a resealed file list must be sorted and unique", async (t) => {
  const root = temp(t);
  runTree(root);
  await writeTerminal(root, input());
  const original = recordAt(root);
  for (const edit of [
    (files: TerminalRecord["inventory"]["files"]) => void files.reverse(),
    (files: TerminalRecord["inventory"]["files"]) =>
      void files.unshift(files[0]!),
  ]) {
    const relisted = structuredClone(original);
    edit(relisted.inventory.files);
    relisted.inventory.digest = sha(marshal(relisted.inventory.files));
    writeFileSync(path.join(root, TerminalFile), reseal(relisted));
    await assert.rejects(readTerminal(root), /paths are not sorted and unique/);
  }
});

test("negative: a resealed lane cannot disagree with its own evidence", async (t) => {
  const root = temp(t);
  runTree(root);
  await writeTerminal(root, input());
  const original = recordAt(root);
  type Lane = TerminalRecord["lanes"][number];
  const missing = {
    identity: "missing",
    run: null,
    attempt: null,
    delivery: null,
    grade: null,
  } as const;
  const { run, attempt, delivery, grade } = original.lanes[0]!;
  for (const [name, fields] of Object.entries<Partial<Lane>>({
    "a missing lane with only an attempt": { ...missing, attempt },
    "a retained lane without a run": { run: null },
    "a retained lane without an attempt": { attempt: null },
    "a retained lane without a delivery": { delivery: null },
    "a missing lane with a run": { ...missing, run },
    "a missing lane with a delivery": { ...missing, delivery },
    "a missing lane with a grade": { ...missing, grade },
  })) {
    const changed = structuredClone(original);
    Object.assign(changed.lanes[0]!, fields);
    writeFileSync(path.join(root, TerminalFile), reseal(changed));
    await assert.rejects(
      readTerminal(root),
      /identity disagrees with its evidence/,
      name,
    );
  }
});

test("negative: a file that changes while it is hashed is refused", async (t) => {
  for (const [name, change] of [
    [
      "same size",
      (file: string) => {
        writeFileSync(file, "[]\n");
        utimesSync(file, 1_000_000_000, 1_000_000_000);
      },
    ],
    [
      "same time",
      (file: string) => {
        const { atime, mtime } = statSync(file);
        writeFileSync(file, "{}\nmore\n");
        utimesSync(file, atime, mtime);
      },
    ],
  ] as const) {
    const dir = temp(t);
    const target = put(dir, "cycle.json", "{}\n");
    // Whole seconds survive the round trip through utimes on every host.
    utimesSync(target, 1_700_000_000, 1_700_000_000);
    await writeTerminal(dir, input({ lanes: [] }));
    const real = await openRoot(dir);
    t.after(() => real.close());
    // The change lands after the last byte was read, so the hash still matches
    // the record and only the check on the open file can notice it.
    const root = alteredRoot(real, {
      open: async (rel, flags) => {
        const file = await real.open(rel, flags);
        if (rel !== "cycle.json") return file;
        return {
          name: file.name,
          fd: file.fd,
          stat: file.stat,
          close: () => file.close(),
          read: async (...args) => {
            const result = await file.read(...args);
            if (result.bytesRead === 0) change(target);
            return result;
          },
        };
      },
    });
    await assert.rejects(
      readTerminal(root),
      /"cycle\.json" changed while it was read/,
      name,
    );
  }
});

test("negative: an entry that is neither a file nor a directory is refused", async (t) => {
  const dir = temp(t);
  put(dir, "cycle.json", "{}\n");
  await writeTerminal(dir, input({ lanes: [] }));
  const real = await openRoot(dir);
  t.after(() => real.close());
  assert.ok(await readTerminal(alteredRoot(real, {})));
  // The entry can still be opened and read here, as a device could be, so only
  // its type can refuse it.
  const root = alteredRoot(real, {
    lstat: async (rel) => {
      const info = await real.lstat(rel);
      return rel !== "cycle.json"
        ? info
        : new Proxy(info, {
            get(target, key) {
              if (key === "isFile") return () => false;
              const value = Reflect.get(target, key, target);
              return typeof value === "function" ? value.bind(target) : value;
            },
          });
    },
  });
  await assert.rejects(readTerminal(root), {
    code: "inventory-irregular",
    message: /"cycle\.json" is not a regular file/,
  });
});

test("negative: a file whose name the record cannot hold is refused", async (t) => {
  const dir = temp(t);
  put(dir, "cycle.json", "{}\n");
  await writeTerminal(dir, input({ lanes: [] }));
  const real = await openRoot(dir);
  t.after(() => real.close());
  // Another host could read a separator in the first name. The second is not
  // valid Unicode, so the record would spell another name.
  for (const odd of ["happy\\card.json", "card-\ud800.json"]) {
    const root = alteredRoot(real, {
      readDir: async (rel, options) => [
        ...(await real.readDir(rel, options)),
        { name: odd, isDirectory: false },
      ],
      lstat: (rel) => real.lstat(rel === odd ? "cycle.json" : rel),
      open: (rel, flags) => real.open(rel === odd ? "cycle.json" : rel, flags),
    });
    await assert.rejects(readTerminal(root), {
      code: "inventory-irregular",
      message: /has a name the record cannot hold/,
    });
  }
});

test("negative: lane evidence larger than the reader's limit is refused", async (t) => {
  for (const name of ["scorecard", "delivery", "delivery-grade"]) {
    const root = temp(t);
    const { stem } = runTree(root);
    const file = name === "scorecard" ? "happy/claude" : stem;
    const target = path.join(root, `${file}.${name}.json`);
    // The padding is valid JSON, so only the size can be at fault.
    const text = readFileSync(target, "utf8");
    writeFileSync(target, text + " ".repeat(MaxEvidenceBytes));
    await assert.rejects(writeTerminal(root, input()), {
      code: "evidence-malformed",
      message: /\.json: is too large/,
    });
    assert.equal(existsSync(path.join(root, TerminalFile)), false);
  }
});

test("negative: a record larger than the reader's limit is never published", async (t) => {
  const root = temp(t);
  runTree(root);
  await assert.rejects(
    writeTerminal(root, input({ attempt: "x".repeat(MaxEvidenceBytes) })),
    /terminal record is larger than 16777216 bytes/,
  );
  assert.equal(await readTerminal(root), null);
});

test("negative: linked evidence is refused by the writer and the reader", async (t) => {
  const root = temp(t);
  runTree(root);
  const elsewhere = temp(t);
  put(elsewhere, "outside.txt", "outside\n");
  const link = path.join(root, "happy", "linked");
  // A junction needs no privilege on Windows and is a symbolic link elsewhere.
  symlinkSync(elsewhere, link, "junction");
  await assert.rejects(writeTerminal(root, input()), /happy\/linked/);
  assert.equal(existsSync(path.join(root, TerminalFile)), false);
  rmSync(link, { recursive: true });
  await writeTerminal(root, input());
  symlinkSync(elsewhere, link, "junction");
  await assert.rejects(readTerminal(root), /happy\/linked/);
});

test("negative: a failed or repeated publication leaves no partial or replaced record", async (t) => {
  const root = temp(t);
  runTree(root);
  await assert.rejects(
    writeTerminal(
      root,
      input({
        publication: {
          link: () => {
            throw new Error("synthetic link failure");
          },
        },
      }),
    ),
    /synthetic link failure/,
  );
  assert.equal(
    readdirSync(root).some((name) => name.includes("terminal")),
    false,
  );
  const first = await writeTerminal(root, input());
  await assert.rejects(writeTerminal(root, input()));
  assert.equal(sha(readFileSync(path.join(root, TerminalFile))), first.digest);
});

for (const [name, spoil, pattern] of [
  [
    "a grade bound to another delivery",
    (root: string, lane: ReturnType<typeof runTree>) =>
      put(root, `${lane.stem}.delivery.json`, `${lane.delivery}\n`),
    /delivery digest/,
  ],
  [
    "a grade bound to another scorecard",
    (root: string) => put(root, "happy/claude.scorecard.json", "{}"),
    /scorecard digest/,
  ],
  [
    "a second delivery for the lane",
    (root: string, lane: ReturnType<typeof runTree>) => {
      const attempt = `attempt-${randomUUID()}`;
      put(
        root,
        `happy/claude.${attempt}.delivery.json`,
        lane.delivery.replace(lane.attempt, attempt),
      );
    },
    /more than one delivery/,
  ],
  [
    "a delivery from another lane",
    (root: string, lane: ReturnType<typeof runTree>) => {
      rmSync(path.join(root, `${lane.stem}.delivery-grade.json`));
      put(
        root,
        `${lane.stem}.delivery.json`,
        lane.delivery.replace('"claude"', '"codex"'),
      );
    },
    /names another lane/,
  ],
  [
    "a delivery from another scenario",
    (root: string, lane: ReturnType<typeof runTree>) => {
      rmSync(path.join(root, `${lane.stem}.delivery-grade.json`));
      put(
        root,
        `${lane.stem}.delivery.json`,
        lane.delivery.replace('"happy"', '"edge"'),
      );
    },
    /names another lane/,
  ],
] as const)
  test(`negative: ${name} cannot be bound`, async (t) => {
    const root = temp(t);
    spoil(root, runTree(root));
    await assert.rejects(writeTerminal(root, input()), pattern);
    assert.equal(existsSync(path.join(root, TerminalFile)), false);
  });

/** The same tree as a workspace lane, with the observation it captured. */
function workspaceTree(root: string) {
  const lane = runTree(root);
  const checks = "[]\n";
  put(root, "happy/claude.workspace.checks.json", checks);
  const observation = (overrides: Record<string, unknown> = {}) =>
    put(
      root,
      "happy/claude.workspace.json",
      JSON.stringify({
        base_commit: "abc123",
        observation: {
          kind: "smoke",
          run: lane.run,
          attempt: lane.attempt,
          lane: "claude",
          scenario: "happy",
          configuration: "with_skill",
          files: { "checks.json": sha(checks) },
          ...overrides,
        },
      }),
    );
  observation();
  return { ...lane, observation };
}

const workspaceInput = (
  ids: { run: string; attempt: string },
  overrides: Partial<TerminalInput> = {},
): TerminalInput =>
  input({
    kind: "smoke",
    attempt: `workspace-${randomUUID()}`,
    lanes: [
      {
        scenario: "happy",
        configuration: "with_skill",
        lane: "claude",
        grader: "claude",
        directory: "happy",
        identity: { run: ids.run, attempt: ids.attempt },
        outcome: "complete",
      },
    ],
    metadata: () => ({ ...metadata(), fixtureDigest: sha("fixture") }),
    ...overrides,
  });

const code = (expected: string) => (error: unknown) => {
  assert.ok(error instanceof TerminalError, String(error));
  assert.equal(error.code, expected, error.message);
  assert.doesNotMatch(error.publicMessage, /[\\/]|\.json/);
  return true;
};

test("a workspace lane binds its observation, base commit, identity and outcome", async (t) => {
  const root = temp(t);
  const lane = workspaceTree(root);
  const { record } = await writeTerminal(root, workspaceInput(lane));
  const bound = record.lanes[0]!;
  assert.equal(bound.outcome, "complete");
  assert.equal(bound.baseCommit, "abc123");
  assert.deepEqual(bound.observation, {
    path: "happy/claude.workspace.json",
    digest: sha(readFileSync(path.join(root, "happy/claude.workspace.json"))),
    kind: "smoke",
  });
});

test("a cycle lane binds a retained observation without a base commit", async (t) => {
  const root = temp(t);
  workspaceTree(root);
  const { record } = await writeTerminal(root, input());
  assert.equal(
    record.lanes[0]!.observation?.path,
    "happy/claude.workspace.json",
  );
  assert.equal(record.lanes[0]!.baseCommit, "none");
  assert.equal(record.lanes[0]!.outcome, "none");
});

test("supplied IDs name a lane that retained no delivery", async (t) => {
  const root = temp(t);
  put(root, "workspace-smoke.json", "{}\n");
  const ids = {
    run: `run-${randomUUID()}`,
    attempt: `attempt-${randomUUID()}`,
  };
  await writeTerminal(root, workspaceInput(ids));
  const lane = (await readTerminal(root))!.record.lanes[0]!;
  assert.equal(lane.identity, "missing");
  assert.equal(lane.run, ids.run);
  assert.equal(lane.attempt, ids.attempt);
  assert.equal(lane.baseCommit, "unknown");
  assert.equal(lane.observation, null);
});

test("negative: a supplied ID that disagrees with the retained delivery is refused", async (t) => {
  for (const key of ["run", "attempt"] as const) {
    const root = temp(t);
    const lane = workspaceTree(root);
    await assert.rejects(
      writeTerminal(
        root,
        workspaceInput({ ...lane, [key]: `${key}-${randomUUID()}` }),
      ),
      code("attempt-mismatch"),
      key,
    );
    assert.equal(existsSync(path.join(root, TerminalFile)), false);
  }
});

test("negative: an observation of other work cannot be bound", async (t) => {
  for (const overrides of [
    { run: `run-${randomUUID()}` },
    { attempt: `attempt-${randomUUID()}` },
    { lane: "codex" },
    { scenario: "edge" },
    { configuration: "without_skill" },
    { kind: "other" },
    { bankDigest: sha("another bank") },
    { files: { "checks.json": sha("other") } },
    { files: null },
  ]) {
    const root = temp(t);
    const lane = workspaceTree(root);
    lane.observation(overrides);
    await assert.rejects(
      writeTerminal(root, workspaceInput(lane)),
      code("observation-mismatch"),
      JSON.stringify(overrides),
    );
  }
});

test("a pinned record is verified without its files", async (t) => {
  const root = temp(t);
  runTree(root);
  const { digest, record } = await writeTerminal(root, input());
  const bytes = readFileSync(path.join(root, TerminalFile));
  assert.deepEqual(verifyPinnedTerminal(bytes, digest), { record, digest });

  assert.throws(
    () => verifyPinnedTerminal(bytes, sha("other")),
    (error) => {
      code("pin-mismatch")(error);
      assert.deepEqual((error as TerminalError).record, record);
      return true;
    },
  );
  const extended = reseal({ ...record, extra: 1 } as unknown as TerminalRecord);
  assert.throws(
    () => verifyPinnedTerminal(Buffer.from(extended), sha(extended)),
    code("record-schema"),
  );
  assert.throws(
    () => verifyPinnedTerminal(Buffer.from("{"), sha("{")),
    code("record-malformed"),
  );
});

test("negative: every verification failure has its own path-free reason", async (t) => {
  const root = temp(t);
  const ids = workspaceTree(root);
  const written = await writeTerminal(root, workspaceInput(ids));
  const file = path.join(root, TerminalFile);
  const bytes = readFileSync(file);
  const { record } = written;
  const seen = new Set<string>();
  const expect = async (
    reason: string,
    spoil: () => (() => void) | void,
    { decoded = false, pin = undefined as string | undefined } = {},
  ) => {
    const undo = spoil();
    await assert.rejects(
      readTerminal(root, { ...(pin && { expectedDigest: pin }) }),
      (error) => {
        code(reason)(error);
        assert.equal(
          (error as TerminalError).record !== undefined,
          decoded,
          reason,
        );
        return true;
      },
      reason,
    );
    undo?.();
    writeFileSync(file, bytes);
    assert.ok(!seen.has(reason), reason);
    seen.add(reason);
  };
  const store = (edit: (r: TerminalRecord) => void) => () => {
    const changed = structuredClone(record);
    edit(changed);
    writeFileSync(file, reseal(changed));
  };

  await expect("pin-mismatch", () => {}, { decoded: true, pin: sha("other") });
  await expect("record-malformed", () => writeFileSync(file, "{"));
  await expect(
    "record-schema",
    store((r) => Object.assign(r, { extra: 1 })),
  );
  await expect("record-not-canonical", () =>
    writeFileSync(file, JSON.stringify(record)),
  );
  await expect("record-digest-mismatch", () =>
    writeFileSync(
      file,
      encode({ ...record, attempt: `workspace-${randomUUID()}` }),
    ),
  );
  await expect(
    "kind-mismatch",
    store((r) => (r.kind = "cycle")),
    { decoded: true },
  );
  await expect(
    "inventory-digest-mismatch",
    store((r) => (r.inventory.digest = sha("other"))),
    { decoded: true },
  );
  await expect(
    "inventory-order",
    store((r) => {
      r.inventory.files.reverse();
      r.inventory.digest = sha(marshal(r.inventory.files));
    }),
    { decoded: true },
  );
  await expect(
    "lane-identity",
    store((r) => (r.lanes[0]!.run = null)),
    { decoded: true },
  );
  await expect(
    "lane-unbound",
    store((r) => (r.lanes[0]!.observation!.digest = sha("other"))),
    { decoded: true },
  );
  const files = { decoded: true };
  await expect(
    "inventory-added",
    () => {
      const added = put(root, "happy/extra.txt", "x");
      return () => rmSync(added);
    },
    files,
  );
  const cycle = path.join(root, "cycle.json");
  await expect(
    "inventory-changed",
    () => {
      writeFileSync(cycle, "[]\n");
      return () => writeFileSync(cycle, "{}\n");
    },
    files,
  );
  await expect(
    "inventory-removed",
    () => {
      rmSync(cycle);
      return () => writeFileSync(cycle, "{}\n");
    },
    files,
  );
  await expect(
    "inventory-link",
    () => {
      const link = path.join(root, "happy/linked");
      symlinkSync(temp(t), link, "junction");
      return () => rmSync(link, { recursive: true });
    },
    files,
  );
  await expect("record-unreadable", () => {
    rmSync(file);
    mkdirSync(file);
    return () => rmSync(file, { recursive: true });
  });
  for (const [reason, text] of Object.entries(TerminalReasons)) {
    assert.match(reason, /^[a-z]+(?:-[a-z]+)*$/);
    assert.doesNotMatch(text, /[\\/]|\.json/, reason);
  }
  assert.equal(
    new Set(Object.values(TerminalReasons)).size,
    Object.keys(TerminalReasons).length,
  );
});

test("negative: a record's kind must agree with its lanes and metadata", async (t) => {
  const root = temp(t);
  const ids = workspaceTree(root);
  const { record } = await writeTerminal(root, workspaceInput(ids));
  for (const edit of [
    (r: TerminalRecord) => (r.kind = "graded"),
    (r: TerminalRecord) => (r.lanes[0]!.outcome = "none"),
    (r: TerminalRecord) => (r.lanes[0]!.baseCommit = "none"),
    (r: TerminalRecord) => (r.metadata.fixtureDigest = "none"),
  ]) {
    const changed = structuredClone(record);
    edit(changed);
    const text = reseal(changed);
    assert.throws(
      () => verifyPinnedTerminal(Buffer.from(text), sha(text)),
      code("kind-mismatch"),
    );
  }
  const other = temp(t);
  runTree(other);
  const cycle = (await writeTerminal(other, input())).record;
  for (const edit of [
    (r: TerminalRecord) => (r.lanes[0]!.outcome = "complete"),
    (r: TerminalRecord) => (r.lanes[0]!.baseCommit = "abc"),
    (r: TerminalRecord) => (r.metadata.imageDigest = "unknown"),
    (r: TerminalRecord) => (r.metadata.agxDigest = "unknown"),
    (r: TerminalRecord) => (r.metadata.fixtureDigest = "unknown"),
  ]) {
    const changed = structuredClone(cycle);
    edit(changed);
    const text = reseal(changed);
    assert.throws(
      () => verifyPinnedTerminal(Buffer.from(text), sha(text)),
      code("kind-mismatch"),
    );
  }
});

const claudeResult = (...models: string[]) =>
  JSON.stringify({
    type: "result",
    modelUsage: Object.fromEntries(models.map((model) => [model, {}])),
  });

test("vendor-reported models and versions keep conflicts and stay unknown when absent", async (t) => {
  const root = temp(t);
  runTree(root);
  const version = (value: string) =>
    JSON.stringify({
      type: "system",
      subtype: "init",
      claude_code_version: value,
    });
  put(
    root,
    "happy/claude.stdout",
    `${version("2.1.0")}\n${claudeResult("model-small", "model-large")}\n`,
  );
  put(
    root,
    "happy/chunks/chunk-02/claude.case-002.turn-001.stdout",
    `${version("2.2.0")}\n${claudeResult("model-other")}\n`,
  );
  put(
    root,
    "happy/chunks/chunk-02/claude.turn-002.stdout",
    '{"type":"result"}',
  );
  put(root, "happy/claude.grader.stdout.txt", '{"type":"result"}');
  put(root, "happy/claude.grader.retry.stdout.txt", '{"type":"result"}');
  let seen: unknown;
  await writeTerminal(
    root,
    input({
      metadata: (evidence) => {
        seen = evidence;
        return metadata();
      },
    }),
  );
  const { stages, cliVersions } = seen as {
    stages: Record<string, unknown>;
    cliVersions: Record<string, unknown>;
  };
  assert.deepEqual(stages, {
    claude: {
      subject: {
        resolvedModels: ["model-large", "model-other", "model-small"],
        unreportedResults: 1,
      },
      grader: { resolvedModels: "unknown", unreportedResults: 2 },
    },
  });
  assert.deepEqual(cliVersions, { claude: ["2.1.0", "2.2.0"] });
});

test("the engine digest follows engine sources and runtime tables only", (t) => {
  const repo = temp(t);
  put(repo, "package.json", manifest);
  const copy = path.join(repo, enginePath);
  cpSync(evalsRoot, copy, {
    recursive: true,
    filter: (source) =>
      !/[\\/]evals[\\/](fixtures|docs|compare)([\\/]|$)/.test(source) ||
      /[\\/]evals[\\/](fixtures|docs|compare)$/.test(source),
  });
  const base = engineContentDigest(copy);
  assert.match(base, /^[0-9a-f]{64}$/);
  const edited = (rel: string, exists = true) => {
    const file = path.join(copy, rel);
    assert.equal(existsSync(file), exists, rel);
    const before = exists ? readFileSync(file) : null;
    put(copy, rel, `${before ?? ""}\n`);
    const digest = engineContentDigest(copy);
    if (before) writeFileSync(file, before);
    else rmSync(file);
    return digest;
  };
  for (const rel of [
    "run/grading-input.ts",
    "provider/argv.ts",
    "process/windows-launcher.ps1",
    "process/windows-cleanup.ps1",
    "process/vectors/darwin-arm64.json",
    "process/vectors/darwin-x64.json",
    "process/vectors/linux-glibc-x64.json",
    "cli/verbs/cycle.ts",
    "runs/terminal.ts",
  ])
    assert.notEqual(edited(rel), base, rel);
  assert.notEqual(edited("run/new-module.ts", false), base);
  for (const rel of [
    "cli/verbs/audit.ts",
    "runs/terminal.test.ts",
    "cycle/testing/run.ts",
    "provider/vectors/windows-redaction-fixture.ps1",
    "encoding/vectors/text.json",
    "process/borrowed-stdin.fixture.ts",
    "README.md",
  ])
    assert.equal(edited(rel), base, rel);
  const reportFile = readdirSync(path.join(copy, "report")).find((name) =>
    /^[a-z-]+\.ts$/.test(name),
  )!;
  assert.equal(edited(`report/${reportFile}`), base);
  assert.equal(edited("fixtures/alpha/new.json", false), base);
  assert.equal(edited("compare/new.ts", false), base);
  assert.equal(edited("docs/new.json", false), base);
  assert.equal(engineContentDigest(copy), base);
});

test("the engine digest follows the pinned versions of the packages the engine loads", (t) => {
  const repo = temp(t);
  const root = path.join(repo, enginePath);
  put(root, "index.ts", "x");
  const pins = {
    koffi: "1.2.3",
    micromark: "2.3.4",
    "micromark-extension-gfm": "3.4.5",
    yaml: "4.5.6",
  };
  const digestOf = (devDependencies: object, others: object = {}) => {
    put(repo, "package.json", JSON.stringify({ ...others, devDependencies }));
    return engineContentDigest(root);
  };
  const base = digestOf(pins);
  for (const name of Object.keys(pins))
    assert.notEqual(digestOf({ ...pins, [name]: "9.9.9" }), base, name);
  const swapped = { ...pins, koffi: pins.yaml, yaml: pins.koffi };
  assert.notEqual(digestOf(swapped), base);
  // Nothing else in the manifest changes what the engine runs.
  assert.equal(
    digestOf(
      { typescript: "7.8.9", ...pins },
      { version: "2.0.0", scripts: { test: "node --test" } },
    ),
    base,
  );
  // A pin that cannot be read is never left out of the digest.
  for (const missing of [
    ...Object.keys(pins).map((name) => ({ ...pins, [name]: undefined })),
    { ...pins, koffi: "^1.2.3" },
    { ...pins, yaml: "latest" },
  ])
    assert.throws(() => digestOf(missing), /exact version/);
  rmSync(path.join(repo, "package.json"));
  assert.throws(() => engineContentDigest(root), { code: "ENOENT" });
});

/** Every file reachable from `entries` by runtime imports and module URLs. */
function reachable(entries: readonly string[]): Set<string> {
  const seen = new Set<string>();
  const visit = (file: string) => {
    const rel = path.relative(evalsRoot, file).replaceAll("\\", "/");
    if (seen.has(rel)) return;
    if (!statSync(file).isFile()) return;
    seen.add(rel);
    if (!file.endsWith(".ts")) return;
    const text = readFileSync(file, "utf8");
    const pattern =
      /(?:^|\n)\s*(?:import|export)(\s+type)?\b[^;"']*?\bfrom\s*["'](\.[^"']+)["']|(?:^|\n)import\s*["'](\.[^"']+)["']|\bimport\(\s*["'](\.[^"']+)["']|new URL\(\s*["'](\.[^"']+)["']/g;
    for (const match of text.matchAll(pattern)) {
      if (match[1] !== undefined) continue;
      const target = match[2] ?? match[3] ?? match[4] ?? match[5]!;
      const resolved = path.resolve(path.dirname(file), target);
      if (existsSync(resolved)) visit(resolved);
    }
  };
  for (const entry of entries) visit(path.join(evalsRoot, entry));
  return seen;
}

test("the cycle and workspace entry points load only digested engine files", (t) => {
  const loaded = reachable(["cli/verbs/cycle.ts", "cli/verbs/workspace.ts"]);
  assert.ok(loaded.has("cycle/run.ts") && loaded.has("run/run.ts"));
  assert.ok(loaded.has("process/windows-launcher.ps1"));
  assert.deepEqual(
    [...loaded].filter((rel) => rel.startsWith("report/")),
    [],
  );
  // The repository package.json, read for the pinned package versions, is the
  // only loaded file outside the engine.
  assert.deepEqual(
    [...loaded].filter((rel) => rel.startsWith("../")),
    ["../../../../package.json"],
  );
  // Each package the engine loads needs its pin in the digest.
  const packages = [...loaded].flatMap((rel) =>
    rel.endsWith(".ts")
      ? [
          ...readFileSync(path.join(evalsRoot, rel), "utf8").matchAll(
            /(?:\bfrom\s*|^import\s*|\brequire\(|\bcreateRequire\(import\.meta\.url\)\()["']([^."'\s][^"'\s]*)["']/gm,
          ),
        ]
          .map((match) => match[1]!)
          .filter((name) => !isBuiltin(name))
      : [],
  );
  assert.deepEqual([...new Set(packages)].sort(), [...enginePackages]);
  const repo = temp(t);
  put(repo, "package.json", manifest);
  const root = path.join(repo, enginePath);
  for (const rel of loaded) {
    if (rel.startsWith("../")) continue;
    put(root, rel, "x");
    const base = engineContentDigest(root);
    put(root, rel, "y");
    assert.notEqual(engineContentDigest(root), base, `${rel} is not digested`);
    rmSync(path.join(root, rel));
  }
});
