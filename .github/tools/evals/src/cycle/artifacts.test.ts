import assert from "node:assert/strict";
import {
  access,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { Artifact, ArtifactDeclaration } from "../evidence/bindings.ts";
import { digest } from "../evidence/validate.ts";
import { FilesystemError } from "../platform/fs-error.ts";
import type { ArtifactStage } from "../observation/artifacts.ts";
import { portablePacketPath } from "../packet/references.ts";
import { skillTarget, type PacketTarget } from "../packet/target.ts";
import { ArtifactInventoryError } from "../provider/types.ts";
import { testScorecard } from "../results/testing.ts";
import {
  cycleArtifactEvidenceName,
  parseCycleArtifactEvidence,
  validateStoredCycleArtifactsRoot,
} from "../runs/artifacts.ts";
import { FailureKind } from "../runs/failure.ts";
import type { Root, RootedFile } from "../storage/root.ts";
import { memoryRoot, type Tree } from "../storage/testing.ts";
import {
  artifactCapture,
  artifactLanes,
  artifactPacketSnapshot,
  artifactPlan,
  bindArtifacts,
  checkArtifactCacheAgreement,
  createArtifactLaneLifecycle,
  GraderFailure,
  stageArtifactInputs,
  verifyArtifactOutputs,
  verifyArtifactPacket,
  type RootOpener,
} from "./artifacts.ts";
import type { ArtifactScenario, DigestSnapshot } from "./config.ts";

const subject = skillTarget("demo");
const bankPath = ".github/evals/skills/demo.md";
// The in-memory tree stands for the checkout and the bundled fixture
// directory alike; the engine names a fixture by its path in this repository.
const fixturePath = "demo/docs/original.md";
const fixtureName = "evals/fixtures/demo/docs/original.md";
const original = Buffer.from("Original fixture bytes.\n");
const declaration: ArtifactDeclaration = {
  turn: 1,
  source: "docs/original.md",
  path: "outputs/copy.md",
  assertion_id: "H-1",
};

function bankText(artifacts = true): Buffer {
  return Buffer.from(
    [
      "## happy",
      "",
      "Assertions:",
      "",
      "- **H-1:** Copies the original.",
      "",
      ...(artifacts
        ? [
            "Artifacts:",
            "",
            "- **H-1:** turn 1, source `docs/original.md`, output `outputs/copy.md`",
            "",
          ]
        : []),
      "## edge",
      "",
      "Assertions:",
      "",
      "- **E-1:** Handles the edge.",
      "",
    ].join("\n"),
  );
}

// The packet reader asks the opened handle whether it is a regular file,
// which the shared in-memory root's handle does not answer.
function packetRoot(tree: Tree, onClose?: () => void): Root {
  const root = memoryRoot(tree, onClose);
  return {
    ...root,
    async open(name, flags) {
      const file = await root.open(name, flags);
      const stat = file.stat;
      return Object.assign(file, {
        stat: async () => {
          const info = await stat();
          return { ...info, isFile: () => !info.isDirectory() };
        },
      }) as RootedFile;
    },
  };
}
const opener = (tree: Tree, onClose?: () => void) => async () =>
  packetRoot(tree, onClose);
const refuse = async (): Promise<Root> => {
  throw new Error("opened a root");
};

async function message(action: () => Promise<unknown>): Promise<string> {
  try {
    await action();
  } catch (error) {
    return (error as Error).message;
  }
  assert.fail("expected a rejection");
}

function syncMessage(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    return (error as Error).message;
  }
  assert.fail("expected a throw");
}

async function withTemp(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), "agentics-cycle-artifacts-"));
  try {
    await body(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const exists = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  );

// artifactPlan

test("artifactPlan returns an empty plan for a bank without declarations", async () => {
  const plan = await artifactPlan(
    "repo",
    subject,
    ["happy", "edge"],
    opener({ [bankPath]: bankText(false) }),
  );
  assert.equal(plan.size, 0);
});

test("artifactPlan returns an empty plan for another subject kind without opening the repository", async () => {
  const other: PacketTarget = { ...subject, kind: "agent" };
  const plan = await artifactPlan("repo", other, ["happy"], refuse);
  assert.equal(plan.size, 0);
});

test("artifactPlan holds each declaring scenario's declarations and fixture bytes", async () => {
  const plan = await artifactPlan(
    "repo",
    subject,
    ["happy", "edge"],
    opener({ [bankPath]: bankText(), [fixturePath]: original }),
  );
  assert.deepEqual([...plan.keys()], ["happy"]);
  const happy = plan.get("happy")!;
  assert.deepEqual(happy.declarations, [declaration]);
  assert.deepEqual(
    [...happy.inputs!].map(([name, bytes]) => [
      name,
      Buffer.from(bytes).toString(),
    ]),
    [["docs/original.md", original.toString()]],
  );
});

test("artifactPlan names the scenario and fixture when the fixture is missing", async () => {
  const text = await message(() =>
    artifactPlan(
      "repo",
      subject,
      ["happy"],
      opener({ [bankPath]: bankText() }),
    ),
  );
  assert.ok(
    text.startsWith(
      `${bankPath}: scenario happy: artifact source ${fixtureName}: `,
    ),
    text,
  );
});

test("negative: artifactPlan refuses a fixture over the per-file limit while reading it", async () => {
  const text = await message(() =>
    artifactPlan(
      "repo",
      subject,
      ["happy"],
      opener({
        [bankPath]: bankText(),
        [fixturePath]: Buffer.alloc((1 << 20) + 1, 0x61),
      }),
    ),
  );
  assert.ok(
    text.startsWith(
      `${bankPath}: scenario happy: artifact source ${fixtureName}: `,
    ),
    text,
  );
});

test("artifactPlan prefixes a declaration error with the bank only", async () => {
  const bank = Buffer.from(
    "## happy\nAssertions:\n- **H-1:** x\nArtifacts:\n- bad\n",
  );
  const text = await message(() =>
    artifactPlan("repo", subject, ["happy"], opener({ [bankPath]: bank })),
  );
  assert.equal(
    text,
    `${bankPath}: scenario "happy" entry 1: want - **<assertion id>:** turn 1, source \`<path>\`, output \`<path>\``,
  );
});

test("artifactPlan prefixes a preflight error with the bank and scenario", async () => {
  const names = ["a", "b", "c", "d", "e"];
  const bank = Buffer.from(
    [
      "## happy",
      "Assertions:",
      "- **H-1:** x",
      "Artifacts:",
      ...names.map(
        (n) => `- **H-1:** turn 1, source \`in/${n}\`, output \`outputs/${n}\``,
      ),
      "",
    ].join("\n"),
  );
  const tree: Tree = { [bankPath]: bank };
  for (const n of names) tree[`demo/in/${n}`] = Buffer.alloc(1 << 20, 0x61);
  const text = await message(() =>
    artifactPlan("repo", subject, ["happy"], opener(tree)),
  );
  assert.equal(
    text,
    `${bankPath}: scenario happy: observation artifact sources exceed total limit`,
  );
});

// Packet snapshot and verification

const packet: Tree = {
  "prompt.md": Buffer.from("prompt"),
  "docs/guide.md": Buffer.from("guide"),
  "docs/original.md": original,
  "docs/outputs/kept.md": Buffer.from("nested outputs are guidance"),
  "outputs/copy.md": Buffer.from("output"),
  "zeta.md": Buffer.from("zeta"),
};
const inputs = new Map([["docs/original.md", new Uint8Array(original)]]);

test("artifactPacketSnapshot leaves out declared inputs and top-level outputs/", async () => {
  const snapshot = await artifactPacketSnapshot("ws", inputs, opener(packet));
  assert.deepEqual(
    [...snapshot],
    [
      ["docs/guide.md", digest(Buffer.from("guide"))],
      [
        "docs/outputs/kept.md",
        digest(Buffer.from("nested outputs are guidance")),
      ],
      ["prompt.md", digest(Buffer.from("prompt"))],
      ["zeta.md", digest(Buffer.from("zeta"))],
    ],
  );
});

test("artifactPacketSnapshot stops at a top-level outputs file as Go's SkipDir does", async () => {
  const snapshot = await artifactPacketSnapshot(
    "ws",
    null,
    opener({
      "a.md": Buffer.from("a"),
      outputs: Buffer.from("file"),
      "z.md": Buffer.from("z"),
    }),
  );
  assert.deepEqual([...snapshot.keys()], ["a.md"]);
});

test("verifyArtifactPacket passes when only outputs/ gained a file", async () => {
  const before = await artifactPacketSnapshot("ws", inputs, opener(packet));
  await verifyArtifactPacket(
    "ws",
    inputs,
    before,
    opener({ ...packet, "outputs/new.md": Buffer.from("new") }),
  );
});

const changedMessage =
  "artifact staged packet changed: non-output file inventory or bytes differ";

test("negative: verifyArtifactPacket refuses an edited packet file", async () => {
  const before = await artifactPacketSnapshot("ws", inputs, opener(packet));
  const text = await message(() =>
    verifyArtifactPacket(
      "ws",
      inputs,
      before,
      opener({ ...packet, "docs/guide.md": Buffer.from("edited") }),
    ),
  );
  assert.equal(text, changedMessage);
});

test("negative: verifyArtifactPacket refuses an added packet file", async () => {
  const before = await artifactPacketSnapshot("ws", inputs, opener(packet));
  const text = await message(() =>
    verifyArtifactPacket(
      "ws",
      inputs,
      before,
      opener({ ...packet, "docs/added.md": Buffer.from("added") }),
    ),
  );
  assert.equal(text, changedMessage);
});

test("negative: verifyArtifactPacket refuses a removed packet file", async () => {
  const before = await artifactPacketSnapshot("ws", inputs, opener(packet));
  const { "zeta.md": _removed, ...rest } = packet;
  const text = await message(() =>
    verifyArtifactPacket("ws", inputs, before, opener(rest)),
  );
  assert.equal(text, changedMessage);
});

test("verifyArtifactPacket wraps a snapshot failure", async () => {
  const text = await message(() =>
    verifyArtifactPacket("ws", inputs, new Map(), refuse),
  );
  assert.equal(text, "artifact staged packet changed: opened a root");
});

test("artifactPacketSnapshot reads a real workspace through the default root", async () => {
  await withTemp(async (dir) => {
    await writeFile(path.join(dir, "prompt.md"), "prompt");
    const snapshot = await artifactPacketSnapshot(dir, null);
    assert.deepEqual(
      [...snapshot],
      [["prompt.md", digest(Buffer.from("prompt"))]],
    );
  });
});

// Output inventory

function inventoryFailure(
  action: () => Promise<void>,
  name: string,
  check?: (error: Error & { readonly inspectionDetail?: string }) => void,
): Promise<void> {
  return assert.rejects(action, (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.name, "ArtifactInventoryError");
    assert.equal((error as Error & { path: string }).path, name);
    if (name !== "outputs") assert.equal(error.message.includes(name), false);
    check?.(error);
    return true;
  });
}

test("verifyArtifactOutputs refuses an extra file in an otherwise unchanged packet", async () => {
  const extra = "outputs/extra.md";
  const after = opener({ ...packet, [extra]: Buffer.from("extra") });
  await inventoryFailure(
    () => verifyArtifactOutputs("ws", [declaration.path], after),
    extra,
  );
});

test("verifyArtifactOutputs accepts nested declared files in a real staged workspace", async () => {
  await withTemp(async (dir) => {
    await stageArtifactInputs(dir, inputs);
    const nested = "outputs/reports/copy.md";
    await mkdir(path.join(dir, "outputs", "reports"), { recursive: true });
    await writeFile(path.join(dir, nested), original);
    await verifyArtifactOutputs(dir, [nested]);
  });
});

for (const { name, tree } of [
  { name: "absent outputs root", tree: {} },
  { name: "absent declared directory", tree: { outputs: "dir" } },
  {
    name: "absent declared leaf",
    tree: { "outputs/reports": "dir" },
  },
] satisfies { name: string; tree: Tree }[]) {
  test(`verifyArtifactOutputs defers ${name} to capture`, async () => {
    let closed = 0;
    await verifyArtifactOutputs(
      "ws",
      ["outputs/reports/copy.md"],
      opener(tree, () => closed++),
    );
    assert.equal(closed, 1);
  });
}

for (const { name, tree, rejected } of [
  {
    name: "an undeclared empty directory",
    tree: { "outputs/empty": "dir" },
    rejected: "outputs/empty",
  },
  {
    name: "a file at the outputs root",
    tree: { outputs: original },
    rejected: "outputs",
  },
  {
    name: "a file at a required directory",
    tree: { "outputs/reports": original },
    rejected: "outputs/reports",
  },
  {
    name: "a directory at a declared leaf",
    tree: { "outputs/reports/copy.md": "dir" },
    rejected: "outputs/reports/copy.md",
  },
  {
    name: "a differently cased leaf",
    tree: { "outputs/reports/Copy.md": original },
    rejected: "outputs/reports/Copy.md",
  },
] satisfies { name: string; tree: Tree; rejected: string }[]) {
  test(`verifyArtifactOutputs refuses ${name}`, async () => {
    let closed = 0;
    await inventoryFailure(
      () =>
        verifyArtifactOutputs(
          "ws",
          ["outputs/reports/copy.md"],
          opener(tree, () => closed++),
        ),
      rejected,
    );
    assert.equal(closed, 1);
  });
}

test("verifyArtifactOutputs refuses a symlink at a declared leaf", async (t) => {
  await withTemp(async (dir) => {
    await mkdir(path.join(dir, "outputs"));
    const source = path.join(dir, "original.md");
    await writeFile(source, original);
    try {
      await symlink(source, path.join(dir, declaration.path), "file");
    } catch (error) {
      if (
        process.platform === "win32" &&
        (error as NodeJS.ErrnoException).code === "EPERM"
      ) {
        t.skip("creating a file symlink needs the symlink privilege");
        return;
      }
      throw error;
    }
    await inventoryFailure(
      () => verifyArtifactOutputs(dir, [declaration.path]),
      declaration.path,
    );
  });
});

test("verifyArtifactOutputs accepts a regular hard link at a declared leaf", async () => {
  await withTemp(async (dir) => {
    await mkdir(path.join(dir, "outputs"));
    const source = path.join(dir, "original.md");
    await writeFile(source, original);
    await link(source, path.join(dir, declaration.path));
    await verifyArtifactOutputs(dir, [declaration.path]);
  });
});

for (const flag of ["isSymbolicLink", "isIrregular"] as const) {
  test(`verifyArtifactOutputs rejects ${flag} directory metadata before descent`, async () => {
    const nested = "outputs/reports/copy.md";
    const root = memoryRoot({ [nested]: original });
    const listed: string[] = [];
    const openDir: RootOpener = async () => ({
      ...root,
      async lstat(name) {
        const info = await root.lstat(name);
        return name === "outputs/reports"
          ? { ...info, [flag]: () => true }
          : info;
      },
      async readDir(name, options) {
        listed.push(name);
        return root.readDir(name, options);
      },
    });
    await inventoryFailure(
      () => verifyArtifactOutputs("ws", [nested], openDir),
      "outputs/reports",
    );
    assert.deepEqual(listed, ["outputs"]);
  });
}

function tracedInventory(tree: Tree) {
  const calls: unknown[][] = [];
  const root = memoryRoot(tree, () => calls.push(["close"]));
  const openDir: RootOpener = async (dir) => {
    calls.push(["openRoot", dir]);
    return {
      ...root,
      open: async () => assert.fail("inventory must not open file contents"),
      stat: async () => assert.fail("inventory must not follow links"),
      readlink: async () => assert.fail("inventory must not read link targets"),
      async lstat(name) {
        calls.push(["lstat", name]);
        return root.lstat(name);
      },
      async readDir(name, options) {
        calls.push(["readDir", name, options?.limit]);
        return root.readDir(name, options);
      },
    };
  };
  return { openDir, calls };
}

test("verifyArtifactOutputs inspects slash paths and bounds each directory independently", async () => {
  const { openDir, calls } = tracedInventory({
    "outputs/reports/b.md": original,
    "outputs/reports/a.md": original,
  });
  await verifyArtifactOutputs(
    "ws",
    ["outputs/reports/b.md", "outputs/reports/a.md"],
    openDir,
  );
  assert.deepEqual(calls, [
    ["openRoot", "ws"],
    ["lstat", "outputs"],
    ["readDir", "outputs", 2],
    ["lstat", "outputs/reports"],
    ["readDir", "outputs/reports", 3],
    ["lstat", "outputs/reports/a.md"],
    ["lstat", "outputs/reports/b.md"],
    ["close"],
  ]);
});

test("verifyArtifactOutputs byte-sorts returned names and leaves rejected children unopened", async () => {
  // U+10000 sorts before U+E000 as UTF-16 and after it as UTF-8.
  const { openDir, calls } = tracedInventory({
    "outputs/\u{10000}/child": original,
    "outputs/\uE000/child": original,
    [declaration.path]: original,
  });
  await inventoryFailure(
    () => verifyArtifactOutputs("ws", [declaration.path], openDir),
    "outputs/\uE000",
  );
  assert.deepEqual(calls, [
    ["openRoot", "ws"],
    ["lstat", "outputs"],
    ["readDir", "outputs", 2],
    ["close"],
  ]);
});

for (const { method, name, kind } of [
  { method: "lstat", name: "outputs", kind: "permission" },
  { method: "readDir", name: "outputs", kind: "not-exist" },
  { method: "readDir", name: "outputs/reports", kind: "not-exist" },
  { method: "lstat", name: "outputs/reports/copy.md", kind: "not-exist" },
] as const) {
  test(`verifyArtifactOutputs treats ${method} failure at ${name} as inspection failure`, async () => {
    const nested = "outputs/reports/copy.md";
    const failure = new FilesystemError(
      method,
      name,
      kind,
      "injected inspection detail",
    );
    let closed = 0;
    const root = memoryRoot({ [nested]: original }, () => closed++);
    const openDir: RootOpener = async () => ({
      ...root,
      async lstat(child) {
        if (method === "lstat" && child === name) throw failure;
        return root.lstat(child);
      },
      async readDir(child, options) {
        if (method === "readDir" && child === name) throw failure;
        return root.readDir(child, options);
      },
    });
    await inventoryFailure(
      () => verifyArtifactOutputs("ws", [nested], openDir),
      name,
      (error) => {
        assert.equal(error.cause, failure);
        assert.equal(
          error.message.includes("injected inspection detail"),
          false,
        );
        assert.match(
          error.inspectionDetail ?? "",
          /injected inspection detail/,
        );
      },
    );
    assert.equal(closed, 1);
  });
}

test("verifyArtifactOutputs classifies a workspace open failure at outputs", async () => {
  const failure = new Error("private open detail");
  await inventoryFailure(
    () =>
      verifyArtifactOutputs("ws", [declaration.path], async () => {
        throw failure;
      }),
    "outputs",
    (error) => assert.equal(error.cause, failure),
  );
});

test("verifyArtifactOutputs classifies a lone close failure at outputs", async () => {
  let closed = 0;
  const failure = new Error("private close detail");
  const openDir = opener(packet, () => {
    closed++;
    throw failure;
  });
  await inventoryFailure(
    () => verifyArtifactOutputs("ws", [declaration.path], openDir),
    "outputs",
    (error) => {
      assert.equal(error.cause, failure);
      assert.equal(error.message.includes("private close detail"), false);
    },
  );
  assert.equal(closed, 1);
});

test("verifyArtifactOutputs preserves the first inspection path when close also fails", async () => {
  const first = new Error("private inspection detail");
  const second = new Error("private close detail");
  let closed = 0;
  const root = memoryRoot(packet, () => {
    closed++;
    throw second;
  });
  const openDir: RootOpener = async () => ({
    ...root,
    async lstat(name) {
      if (name === declaration.path) throw first;
      return root.lstat(name);
    },
  });
  await inventoryFailure(
    () => verifyArtifactOutputs("ws", [declaration.path], openDir),
    declaration.path,
    (error) => {
      assert.ok(error.cause instanceof AggregateError);
      assert.deepEqual(error.cause.errors, [first, second]);
      assert.equal(error.message.includes("private"), false);
      assert.match(error.inspectionDetail ?? "", /private inspection detail/);
    },
  );
  assert.equal(closed, 1);
});

test("verifyArtifactOutputs preserves a policy refusal when close also fails", async () => {
  let closed = 0;
  const failure = new Error("private close detail");
  const rejected = "outputs/extra.md";
  const openDir = opener({ ...packet, [rejected]: original }, () => {
    closed++;
    throw failure;
  });
  await inventoryFailure(
    () => verifyArtifactOutputs("ws", [declaration.path], openDir),
    rejected,
    (error) => {
      assert.equal(error.cause, failure);
      assert.equal(error.inspectionDetail, undefined);
    },
  );
  assert.equal(closed, 1);
});

// Staging

const outputsMessage =
  "artifact workspace already holds outputs/; declared outputs must be absent at launch";

// oracle: TestStageArtifactInputsRefusesCollisions (outputs/ present)
test("negative: stageArtifactInputs refuses a workspace that already holds outputs/", async () => {
  await withTemp(async (dir) => {
    await mkdir(path.join(dir, "outputs"));
    const text = await message(() =>
      stageArtifactInputs(dir, new Map([["docs/original.md", original]])),
    );
    assert.equal(text, outputsMessage);
    assert.equal(await exists(path.join(dir, "docs")), false);
  });
});

// oracle: TestStageArtifactInputsRefusesCollisions (no inputs)
test("stageArtifactInputs with nothing to stage passes on a workspace holding outputs/", async () => {
  await withTemp(async (dir) => {
    await mkdir(path.join(dir, "outputs"));
    await stageArtifactInputs(dir, new Map());
    await stageArtifactInputs(dir, null);
  });
});

// oracle: TestStageArtifactInputsRefusesCollisions (packet file collision)
test("negative: stageArtifactInputs refuses to replace a packet file", async () => {
  await withTemp(async (dir) => {
    await mkdir(path.join(dir, "docs"));
    await writeFile(path.join(dir, "docs", "original.md"), "packet bytes\n");
    const text = await message(() =>
      stageArtifactInputs(dir, new Map([["docs/original.md", original]])),
    );
    assert.ok(text.startsWith("artifact source docs/original.md: "), text);
    assert.equal(
      await readFile(path.join(dir, "docs", "original.md"), "utf8"),
      "packet bytes\n",
    );
  });
});

test("negative: stageArtifactInputs refuses a non-portable source name before writing", async () => {
  await withTemp(async (dir) => {
    const workspace = path.join(dir, "ws");
    await mkdir(workspace);
    const expected = syncMessage(() => portablePacketPath("../escaped.md"));
    const text = await message(() =>
      stageArtifactInputs(
        workspace,
        new Map([["../escaped.md", Buffer.from("x")]]),
      ),
    );
    assert.equal(text, expected);
    assert.equal(await exists(path.join(dir, "escaped.md")), false);
  });
});

test("negative: stageArtifactInputs creates nothing through a parent that leaves the workspace", async (t) => {
  await withTemp(async (dir) => {
    const workspace = path.join(dir, "ws");
    const outside = path.join(dir, "outside");
    await mkdir(workspace);
    await mkdir(outside);
    try {
      await symlink(outside, path.join(workspace, "docs"), "dir");
    } catch (error) {
      if (
        process.platform === "win32" &&
        (error as NodeJS.ErrnoException).code === "EPERM"
      ) {
        t.skip("creating a directory symlink needs the symlink privilege");
        return;
      }
      throw error;
    }
    // Go's Root.MkdirAll stats a final link to report its escape, and names
    // the whole parent when an earlier link escapes.
    const deep = path.join("docs", "deep");
    for (const [name, cause] of [
      ["docs/x.md", "mkdirat docs: statat docs: path escapes from parent"],
      ["docs/deep/x.md", `mkdirat ${deep}: path escapes from parent`],
    ] as const) {
      const text = await message(() =>
        stageArtifactInputs(workspace, new Map([[name, Buffer.from("x")]])),
      );
      assert.equal(text, `artifact source ${name}: ${cause}`);
    }
    assert.deepEqual(await readdir(outside), []);
  });
});

test("stageArtifactInputs writes each source under its slash name", async () => {
  await withTemp(async (dir) => {
    await stageArtifactInputs(
      dir,
      new Map([
        ["top.md", Buffer.from("top")],
        ["docs/deep/original.md", original],
      ]),
    );
    assert.equal(await readFile(path.join(dir, "top.md"), "utf8"), "top");
    assert.deepEqual(
      await readFile(path.join(dir, "docs", "deep", "original.md")),
      original,
    );
  });
});

// Cache agreement

function snapshotOf(files: Record<string, Uint8Array>): DigestSnapshot {
  return { digest: "d", files: new Map(Object.entries(files)) };
}
const cached = (): Map<string, ArtifactScenario> =>
  new Map([
    [
      "happy",
      {
        declarations: [{ ...declaration }],
        inputs: new Map([["docs/original.md", new Uint8Array(original)]]),
      },
    ],
  ]);

test("checkArtifactCacheAgreement passes for another subject kind", () => {
  checkArtifactCacheAgreement(
    snapshotOf({}),
    { ...subject, kind: "agent" },
    "with_skill",
    cached(),
  );
});

const readOriginal = () => new Uint8Array(original);

test("checkArtifactCacheAgreement passes for a cache matching the digested bank and the bundled fixtures", () => {
  checkArtifactCacheAgreement(
    snapshotOf({ [bankPath]: bankText() }),
    subject,
    "with_skill",
    cached(),
    readOriginal,
  );
});

test("checkArtifactCacheAgreement treats an absent bank and plan as no declarations", () => {
  checkArtifactCacheAgreement(snapshotOf({}), subject, "with_skill", new Map());
});

test("negative: checkArtifactCacheAgreement refuses cached fixture bytes that differ from the bundled ones", () => {
  const text = syncMessage(() =>
    checkArtifactCacheAgreement(
      snapshotOf({ [bankPath]: bankText() }),
      subject,
      "with_skill",
      cached(),
      () => new Uint8Array(Buffer.from("x")),
    ),
  );
  assert.equal(
    text,
    `artifact cache with_skill/happy does not match the bundled fixture at ${fixtureName}`,
  );
});

test("checkArtifactCacheAgreement refuses a fixture the engine does not ship", () => {
  const text = syncMessage(() =>
    checkArtifactCacheAgreement(
      snapshotOf({ [bankPath]: bankText() }),
      subject,
      "with_skill",
      cached(),
      () => undefined,
    ),
  );
  assert.equal(
    text,
    `artifact cache with_skill/happy does not match the bundled fixture at ${fixtureName}`,
  );
});

test("checkArtifactCacheAgreement ignores a fixture the digest snapshot holds", () => {
  // The digest no longer covers fixtures, so a stale copy in the snapshot is not evidence.
  checkArtifactCacheAgreement(
    snapshotOf({
      [bankPath]: bankText(),
      [fixtureName]: Buffer.from("stale"),
    }),
    subject,
    "with_skill",
    cached(),
    readOriginal,
  );
});

test("negative: checkArtifactCacheAgreement refuses cached declarations that differ", () => {
  const plan = cached();
  plan.get("happy")!.declarations![0]!.path = "outputs/other.md";
  const text = syncMessage(() =>
    checkArtifactCacheAgreement(
      snapshotOf({ [bankPath]: bankText() }),
      subject,
      "with_skill",
      plan,
      readOriginal,
    ),
  );
  assert.equal(
    text,
    `artifact cache with_skill/happy declarations do not match the digested bank at ${bankPath}`,
  );
});

test("checkArtifactCacheAgreement compares a bigint turn numerically", () => {
  const plan = cached();
  plan.get("happy")!.declarations![0]!.turn = 1n;
  checkArtifactCacheAgreement(
    snapshotOf({ [bankPath]: bankText() }),
    subject,
    "with_skill",
    plan,
    readOriginal,
  );
});

// Binding and lanes

const presentRecord = (present: boolean, matches: boolean): Artifact => ({
  file: "codex.artifact-000.md",
  source: declaration.source,
  path: declaration.path,
  assertion_id: declaration.assertion_id,
  present,
  bytes: present ? original.length : 0,
  sha256: present ? digest(original) : "",
  matches,
});
const stageWith = (records: Artifact[]): ArtifactStage => ({
  declarations: [declaration],
  records,
  totalBytes: { value: 0 },
});
const passedCard = (passed = true) =>
  testScorecard({
    assertions: [{ id: "H-1", text: "Copies.", passed, evidence: '"e"' }],
  });

test("bindArtifacts returns for a backed claim and stores a copy of the records", () => {
  const stage = stageWith([presentRecord(true, true)]);
  const card = passedCard();
  bindArtifacts(card, stage);
  assert.deepEqual(card.artifacts, stage.records);
  assert.notEqual(card.artifacts, stage.records);
});

test("negative: bindArtifacts turns a contradicted claim into a grader failure", () => {
  const stage = stageWith([presentRecord(false, false)]);
  const card = passedCard();
  let thrown: unknown;
  try {
    bindArtifacts(card, stage);
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown instanceof GraderFailure);
  assert.equal(thrown.kind, FailureKind.Grader);
  assert.equal(
    thrown.message,
    "artifact assertion H-1 passed but outputs/copy.md is missing or differs from docs/original.md",
  );
  assert.ok(thrown.cause instanceof Error);
  assert.equal(thrown.cause.message, thrown.message);
  assert.deepEqual(card.artifacts, stage.records);
});

test("artifactLanes returns no lanes without declarations", () => {
  const providers = [{ name: "codex", model: "m" }];
  assert.equal(artifactLanes("out", providers, undefined, {}).size, 0);
  assert.equal(
    artifactLanes("out", providers, { declarations: [], inputs: null }, {})
      .size,
    0,
  );
});

test("artifactLanes builds one lane per provider with independent counters", () => {
  const scenario: ArtifactScenario = {
    declarations: [declaration],
    inputs: new Map([["docs/original.md", new Uint8Array(original)]]),
  };
  const lanes = artifactLanes(
    "out",
    [
      { name: "claude", model: "a" },
      { name: "codex", model: "b" },
    ],
    scenario,
    {},
  );
  assert.deepEqual([...lanes.keys()], ["claude", "codex"]);
  const claude = lanes.get("claude")!;
  const codex = lanes.get("codex")!;
  assert.equal(claude.inputs, scenario.inputs);
  assert.equal(codex.inputs, scenario.inputs);
  assert.deepEqual(claude.stage!.declarations, [declaration]);
  assert.notEqual(claude.stage, codex.stage);
  assert.notEqual(claude.stage!.totalBytes, codex.stage!.totalBytes);
  claude.stage!.totalBytes.value += 5;
  assert.equal(codex.stage!.totalBytes.value, 0);
  assert.equal(typeof claude.capture, "function");
});

// Capture hook

// A made-up placeholder long enough to be redacted; it reaches the hook only
// through its environment parameter.
const sample = "O".repeat(24);
const laneEnv = Object.fromEntries([["OPENAI_API_KEY", sample]]);
const marker = "[REDACTED:OPENAI_API_KEY]";

for (const row of [
  {
    name: "exact match",
    source: sample,
    output: sample,
    present: true,
    matches: true,
  },
  {
    name: "redaction collision",
    source: marker,
    output: sample,
    present: true,
    matches: false,
  },
  {
    name: "missing",
    source: marker,
    output: "",
    present: false,
    matches: false,
  },
]) {
  // oracle: TestRunCycleCapturesDeclaredArtifactsPrivateRawProofs (exact match, redaction collision, missing)
  test(`artifactCapture publishes the lane's evidence record: ${row.name}`, async () => {
    await withTemp(async (out) => {
      const source = Buffer.from(row.source);
      const workspace: Tree = { "docs/original.md": source };
      if (row.present) workspace["outputs/copy.md"] = Buffer.from(row.output);
      let closed = 0;
      const scenario: ArtifactScenario = {
        declarations: [declaration],
        inputs: new Map([["docs/original.md", new Uint8Array(source)]]),
      };
      const stage: ArtifactStage = {
        declarations: [declaration],
        records: [],
        totalBytes: { value: 0 },
      };
      await artifactCapture(
        out,
        "codex",
        scenario,
        stage,
        laneEnv,
        opener(workspace, () => closed++),
      )("ws");
      assert.equal(closed, 1);
      assert.equal(stage.captureProof, undefined);
      const evidence = parseCycleArtifactEvidence(
        await readFile(path.join(out, cycleArtifactEvidenceName("codex"))),
      );
      assert.equal(evidence.proofs?.length, 1);
      const proof = evidence.proofs![0]!;
      const record = stage.records[0]!;
      assert.deepEqual(
        { ...proof.declaration, turn: Number(proof.declaration.turn) },
        declaration,
      );
      assert.equal(proof.source_sha256, digest(source));
      assert.equal(
        proof.raw_output_sha256,
        row.present ? digest(Buffer.from(row.output)) : "",
      );
      assert.equal(proof.file, record.file);
      assert.equal(proof.present, row.present);
      assert.equal(Number(proof.bytes), Number(record.bytes));
      assert.equal(proof.sha256, record.sha256);
      assert.equal(record.matches, row.matches);
      if (row.present) {
        const captured = await readFile(path.join(out, record.file));
        assert.equal(captured.toString(), marker);
        assert.equal(record.sha256, digest(captured));
      }
      const card = testScorecard({
        provider: "codex",
        assertions: [
          {
            id: "H-1",
            text: "Copies the original.",
            passed: row.matches,
            evidence: '"e"',
          },
        ],
      });
      bindArtifacts(card, stage);
      await validateStoredCycleArtifactsRoot(out, card);
    });
  });
}

test("negative: a lane's capture redacts the credentials of the environment it was given", async () => {
  assert.equal(process.env.OPENAI_API_KEY === sample, false);
  await withTemp(async (out) => {
    const lanes = artifactLanes(
      out,
      [{ name: "codex", model: "m" }],
      {
        declarations: [declaration],
        inputs: new Map([["docs/original.md", new Uint8Array(original)]]),
      },
      laneEnv,
      opener(
        {
          "docs/original.md": Buffer.from(original),
          "outputs/copy.md": Buffer.from(sample),
        },
        () => {},
      ),
    );
    await lanes.get("codex")!.capture!("ws");
    const record = lanes.get("codex")!.stage!.records[0]!;
    assert.equal(
      (await readFile(path.join(out, record.file))).toString(),
      marker,
    );
  });
});

test("artifactCapture publishes nothing, closes the root and clears the proof hook when capture fails", async () => {
  await withTemp(async (out) => {
    let closed = 0;
    const stage: ArtifactStage = {
      declarations: [declaration],
      records: [],
      totalBytes: { value: 0 },
    };
    const text = await message(() =>
      artifactCapture(
        out,
        "codex",
        {
          declarations: [declaration],
          inputs: new Map([["docs/original.md", new Uint8Array(original)]]),
        },
        stage,
        {},
        opener({ "docs/original.md": Buffer.from("changed") }, () => closed++),
      )("ws"),
    );
    assert.equal(
      text,
      "observation artifact staged input changed: docs/original.md",
    );
    assert.equal(closed, 1);
    assert.equal(stage.captureProof, undefined);
    assert.equal(
      await exists(path.join(out, cycleArtifactEvidenceName("codex"))),
      false,
    );
  });
});

test("artifactLanes lifecycle owns staging, snapshotting, output verification, capture, verify, and card binding", async () => {
  await withTemp(async (root) => {
    const out = path.join(root, "out");
    const ws = path.join(root, "ws");
    await mkdir(out);
    await mkdir(ws);
    await writeFile(path.join(ws, "prompt.md"), "evaluate carefully\n");

    const source = Buffer.from(sample);
    const scenario: ArtifactScenario = {
      declarations: [declaration],
      inputs: new Map([["docs/original.md", new Uint8Array(source)]]),
    };
    const lane = artifactLanes(
      out,
      [{ name: "codex", model: "m" }],
      scenario,
      laneEnv,
    ).get("codex")!;
    assert.ok(lane.lifecycle, "artifactLanes must attach lifecycle owner");
    assert.deepEqual(lane.lifecycle.artifactWrites, ["outputs/copy.md"]);

    // Non-capture turn keeps inputs staged while omitting output verification/capture.
    const nonCapture = lane.lifecycle.prepareExecution({
      captureOutputs: false,
    });
    assert.deepEqual(nonCapture.artifactWrites, []);
    assert.equal("postExecution" in nonCapture, false);

    // Capture turn runs the full lifecycle end to end.
    const hooks = lane.lifecycle.prepareExecution();
    assert.deepEqual(hooks.artifactWrites, ["outputs/copy.md"]);
    await hooks.preExecution(ws);
    assert.deepEqual(
      await readFile(path.join(ws, "docs", "original.md")),
      source,
    );

    // Undeclared output is refused before capture runs.
    await mkdir(path.join(ws, "outputs"));
    await writeFile(path.join(ws, "outputs", "copy.md"), source);
    await writeFile(path.join(ws, "outputs", "extra.md"), "unexpected");
    await assert.rejects(
      () => hooks.postExecution!(ws),
      (err: unknown) =>
        err instanceof ArtifactInventoryError &&
        err.path === "outputs/extra.md",
    );
    assert.deepEqual(lane.stage!.records, []);

    // Removing the undeclared output allows capture, proof publication, verify, and binding.
    await rm(path.join(ws, "outputs", "extra.md"));
    await hooks.postExecution!(ws);
    await hooks.verify(ws);

    const snapshot = lane.lifecycle.snapshotCapture();
    assert.ok(snapshot);
    assert.equal(snapshot.records.length, 1);
    assert.equal(snapshot.records[0]!.matches, true);
    assert.equal(
      await readFile(path.join(out, snapshot.records[0]!.file), "utf8"),
      marker,
    );
    const card = passedCard(true);
    lane.lifecycle.bindCard(card, snapshot);
    assert.deepEqual(card.artifacts, snapshot.records);
    await validateStoredCycleArtifactsRoot(out, card);
  });
});

test("createArtifactLaneLifecycle preserves standalone postExecution reference when no stage exists", () => {
  const hook = async () => {};
  const lifecycle = createArtifactLaneLifecycle({ capture: hook });
  assert.equal(lifecycle.prepareExecution().postExecution, hook);
  assert.equal(lifecycle.snapshotCapture(), undefined);
  assert.equal(
    "postExecution" in createArtifactLaneLifecycle({}).prepareExecution(),
    false,
  );
});
