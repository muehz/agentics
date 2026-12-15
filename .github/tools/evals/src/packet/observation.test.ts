import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { ErrNotExist, isNotExist } from "../platform/fs-error.ts";
import { openRoot, type Root, type RootedFile } from "../storage/root.ts";
import {
  selectObservationInputs,
  validObservationAsset,
} from "./observation.ts";
import {
  buildLegacy,
  buildConfiguration,
  catalog,
  skillTarget,
  targetForAsset,
  validateName,
  validConfiguration,
  DEFAULT_SCENARIOS,
  selectObservationInputs as publicSelectObservationInputs,
  validObservationAsset as publicValidObservationAsset,
  artifactPrompt,
  configurationDigest,
  identifyConfiguration,
  RUBRIC_FILE,
  SKILL_RUNNER_FILE,
  MAX_GUIDANCE_LINKS,
  type PacketTarget,
  type Category,
  type ConfigurationInput,
  type ConfigurationIdentity,
  type ConfigurationPacketOptions,
  type ConfigurationPacket,
  type ObservationInputRequest,
  type ObservationInputs,
} from "./index.ts";

const asset = "skills/docs/SKILL.md";
const reference = "skills/docs/references/a.md";
const other = "skills/git/SKILL.md";
const raw = Buffer.from([0, 13, 10, 254, 255, 239, 191, 189]);

test("packet surface exposes the named builders, helpers, constants and packet types", async () => {
  for (const value of [
    buildLegacy,
    buildConfiguration,
    catalog,
    skillTarget,
    targetForAsset,
    validateName,
    validConfiguration,
    artifactPrompt,
    configurationDigest,
    identifyConfiguration,
  ])
    assert.equal(typeof value, "function");
  const select: (
    root: Root,
    request: ObservationInputRequest,
  ) => Promise<ObservationInputs> = publicSelectObservationInputs;
  assert.equal(select, selectObservationInputs);
  assert.equal(publicValidObservationAsset, validObservationAsset);
  assert.deepEqual(DEFAULT_SCENARIOS, [
    "happy",
    "edge",
    "routing_boundary",
    "adversarial",
  ]);
  assert.equal(
    RUBRIC_FILE,
    "skills/forge/references/evals/skill-eval-criteria.md",
  );
  assert.equal(
    SKILL_RUNNER_FILE,
    "skills/forge/references/evals/skill-eval-runner-prompt.md",
  );
  assert.equal(MAX_GUIDANCE_LINKS, 40);
  const target: PacketTarget = skillTarget("docs");
  const category: Category = { key: "happy", desc: "happy path" };
  const input: ConfigurationInput = { path: target.asset, role: "skill" };
  const controlled: (
    options: ConfigurationPacketOptions,
  ) => Promise<ConfigurationPacket> = buildConfiguration;
  const identify: (
    ...args: Parameters<typeof identifyConfiguration>
  ) => ConfigurationIdentity = identifyConfiguration;
  assert.equal(input.path, asset);
  assert.equal(category.key, DEFAULT_SCENARIOS[0]);
  assert.equal(controlled, buildConfiguration);
  assert.equal(identify, identifyConfiguration);
  await assert.rejects(
    buildLegacy("", "../unsafe", "", "", 1, undefined as never),
    { message: "packet artifact prompt renderer is required" },
  );
  await assert.rejects(buildConfiguration({} as ConfigurationPacketOptions), {
    message: "packet artifact prompt renderer is required",
  });
});

async function fixture(t: TestContext) {
  const directory = await fs.mkdtemp(
    path.join(tmpdir(), "agentics-observation-"),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  for (const [name, bytes] of [
    [asset, raw],
    [reference, Buffer.from("reference\r\n")],
    [other, Buffer.from("other")],
    ["empty", Buffer.alloc(0)],
    ["custom/İ/note.md", Buffer.from("dotted I")],
    ["custom/ς/note.md", Buffer.from("final sigma")],
    ["custom/ſ/note.md", Buffer.from("long s")],
    ["docs2/note.md", Buffer.from("sibling")],
  ] as const) {
    await fs.mkdir(path.dirname(path.join(directory, name)), {
      recursive: true,
    });
    await fs.writeFile(path.join(directory, name), bytes);
  }
  const root = await openRoot(directory);
  t.after(() => root.close());
  return { directory, root };
}

function request(
  overrides: Partial<ObservationInputRequest> = {},
): ObservationInputRequest {
  return {
    asset,
    configuration: "with_skill",
    files: [asset, reference, other],
    maxBytes: 0,
    ...overrides,
  };
}

test("observation assets use only the case-sensitive suffix", () => {
  for (const value of [
    asset,
    "/SKILL.md",
    "custom/../SKILL.md",
    "agents/x/SKILL.md",
  ])
    assert.equal(validObservationAsset(value), true, value);
  for (const value of [
    "SKILL.md",
    "skills/docs/skill.md",
    "agents/x.md",
    asset + "/",
    asset + "\n",
  ])
    assert.equal(validObservationAsset(value), false, value);
});

test("observation captures exact raw bytes and reuses the borrowed root", async (t) => {
  const { root } = await fixture(t);
  for (const configuration of ["with_skill", "old_skill", "unknown", ""]) {
    const result = await selectObservationInputs(
      root,
      request({ configuration }),
    );
    assert.deepEqual([...result.files.keys()], [asset, reference, other]);
    assert.deepEqual(result.files.get(asset), raw);
    assert.deepEqual(result.files.get(reference), Buffer.from("reference\r\n"));
    assert.deepEqual(result.files.get(other), Buffer.from("other"));
  }
});

test("negative: without_skill excludes each owned filename before validation or read", async (t) => {
  const { root } = await fixture(t);
  const files = [
    asset,
    reference,
    "skills/docs/missing.md",
    "skills/docs/../unsafe",
    other,
  ];
  const result = await selectObservationInputs(
    root,
    request({ configuration: "without_skill", files }),
  );
  for (const name of files.slice(0, -1))
    assert.equal(
      result.files.has(name),
      false,
      `owned filename leaked: ${name}`,
    );
  assert.deepEqual([...result.files.keys()], [other]);
  assert.deepEqual(result.files.get(other), Buffer.from("other"));
});

test("negative: supported target ownership remains case-sensitive", async (t) => {
  const { root } = await fixture(t);
  const name = "Skills/Docs/missing.md";
  await assert.rejects(
    selectObservationInputs(
      root,
      request({ configuration: "without_skill", files: [name] }),
    ),
    {
      message: `subject input ${name}: ambiguous case alias ${name}`,
    },
  );
});

test("unsupported targets use cleaned slash directories and Go simple lowercase", async (t) => {
  const { root } = await fixture(t);
  const cases = [
    [
      "custom/demo/SKILL.md",
      ["CUSTOM/DEMO/missing.md", "custom/demo/../unsafe"],
      [],
    ],
    [
      "skills/../docs/SKILL.md",
      ["DOCS/missing.md", "docs2/note.md"],
      ["docs2/note.md"],
    ],
    ["custom/i/SKILL.md", ["CUSTOM/İ/note.md"], []],
    ["custom/Σ/SKILL.md", ["custom/ς/note.md"], ["custom/ς/note.md"]],
    ["custom/S/SKILL.md", ["custom/ſ/note.md"], ["custom/ſ/note.md"]],
  ] as const;
  for (const [target, files, expected] of cases) {
    const result = await selectObservationInputs(
      root,
      request({ asset: target, configuration: "without_skill", files }),
    );
    assert.deepEqual([...result.files.keys()], expected, target);
  }
});

test("negative: every configuration except exact without_skill requires the exact target key", async (t) => {
  const { root } = await fixture(t);
  for (const configuration of [
    "with_skill",
    "old_skill",
    "unknown",
    "",
    "WITHOUT_SKILL",
  ]) {
    await assert.rejects(
      selectObservationInputs(root, request({ configuration, files: [other] })),
      {
        message: "subject input must include target asset",
      },
    );
  }
  await assert.rejects(
    selectObservationInputs(
      root,
      request({ asset: "EMPTY", files: ["empty"] }),
    ),
    { message: "subject input must include target asset" },
  );
  assert.equal(
    (
      await selectObservationInputs(
        root,
        request({ configuration: "without_skill", files: [] }),
      )
    ).files.size,
    0,
  );
});

test("negative: first read failure precedes required-target membership and retains its cause", async (t) => {
  const { root } = await fixture(t);
  await assert.rejects(
    selectObservationInputs(root, request({ files: ["missing", "CON.md"] })),
    (error) => {
      assert.ok(error instanceof Error);
      assert.equal(
        error.message,
        "subject input missing: missing: file does not exist",
      );
      assert.equal((error.cause as Error).cause, ErrNotExist);
      assert.equal(isNotExist(error), true);
      return true;
    },
  );
  await assert.rejects(
    selectObservationInputs(root, request({ files: ["CON.md", "missing"] })),
    {
      message: 'subject input CON.md: unsafe portable path "CON.md"',
    },
  );
  assert.deepEqual(
    (await selectObservationInputs(root, request())).files.get(asset),
    raw,
  );
});

test("negative: limits apply independently with zero unbounded and exact doubled failure prefixes", async (t) => {
  const { root } = await fixture(t);
  assert.deepEqual(
    (
      await selectObservationInputs(
        root,
        request({ files: [asset, other], maxBytes: raw.length }),
      )
    ).files.get(asset),
    raw,
  );
  assert.deepEqual(
    (await selectObservationInputs(root, request({ maxBytes: 0 }))).files.get(
      asset,
    ),
    raw,
  );
  assert.deepEqual(
    (
      await selectObservationInputs(
        root,
        request({ asset: "empty", files: ["empty"], maxBytes: 1 }),
      )
    ).files.get("empty"),
    Buffer.alloc(0),
  );
  await assert.rejects(
    selectObservationInputs(
      root,
      request({ files: [asset], maxBytes: raw.length - 1 }),
    ),
    {
      message: `subject input ${asset}: ${asset}: input exceeds ${raw.length - 1}-byte limit`,
    },
  );
});

function controlledRoot(open: Root["open"]): Root {
  return {
    open,
    readDir: async () => [
      { name: "input", isDirectory: false },
      { name: "later", isDirectory: false },
    ],
    lstat: async () => ({
      isFile: () => true,
      isDirectory: () => false,
      isSymbolicLink: () => false,
      isIrregular: () => false,
    }),
    stat: async () => assert.fail("unexpected root stat"),
    readlink: async () => assert.fail("unexpected readlink"),
    close: async () => assert.fail("observation closed its caller's root"),
  };
}

test("duplicates are sequential reads whose last successful bytes replace the earlier map value", async () => {
  const order: string[] = [];
  let opens = 0;
  let closes = 0;
  let active = false;
  const root = controlledRoot(async (name) => {
    assert.equal(active, false, "overlapping reads");
    active = true;
    order.push(name);
    const bytes = Buffer.from(String(++opens));
    let consumed = false;
    return {
      stat: async () => ({ isFile: () => true }),
      read: async (buffer: Buffer, offset: number) => {
        await Promise.resolve();
        if (consumed) return { bytesRead: 0 };
        consumed = true;
        bytes.copy(buffer, offset);
        return { bytesRead: bytes.length };
      },
      close: async () => {
        active = false;
        closes++;
      },
    } as unknown as RootedFile;
  });
  const result = await selectObservationInputs(
    root,
    request({
      asset: "input",
      files: ["input", "later", "input"],
      maxBytes: 1,
    }),
  );
  assert.deepEqual(order, ["input", "later", "input"]);
  assert.deepEqual(
    [...result.files],
    [
      ["input", Buffer.from("3")],
      ["later", Buffer.from("2")],
    ],
  );
  assert.equal(closes, 3);
});

test("negative: read failures expose no partial result, preserve cause and ignore controlled close failures", async () => {
  const failure = new Error("read failure");
  let closes = 0;
  let broken = true;
  const root = controlledRoot(async () => {
    let consumed = false;
    return {
      stat: async () => ({ isFile: () => true }),
      read: async (buffer: Buffer, offset: number) => {
        if (!consumed) {
          consumed = true;
          buffer[offset] = 255;
          return { bytesRead: 1 };
        }
        if (broken) throw failure;
        return { bytesRead: 0 };
      },
      close: async () => {
        closes++;
        throw new Error("ignored close");
      },
    } as unknown as RootedFile;
  });
  for (const maxBytes of [0, 2]) {
    let returned = false;
    await assert.rejects(
      selectObservationInputs(
        root,
        request({ asset: "input", files: ["input"], maxBytes }),
      ).then(() => {
        returned = true;
      }),
      (error) => {
        assert.ok(error instanceof Error);
        assert.equal(error.message, "subject input input: input: read failure");
        assert.equal((error.cause as Error).cause, failure);
        return true;
      },
    );
    assert.equal(returned, false);
  }
  broken = false;
  assert.deepEqual(
    (
      await selectObservationInputs(
        root,
        request({ asset: "input", files: ["input"] }),
      )
    ).files.get("input"),
    Buffer.from([255]),
  );
  assert.equal(closes, 3);
});

test("observation loader retains file bytes, filtering, fallback, limits and failure order", async (t) => {
  const { root } = await fixture(t);
  const requests = [
    request(),
    request({ configuration: "old_skill" }),
    request({ configuration: "unknown" }),
    request({ configuration: "without_skill" }),
    request({
      configuration: "without_skill",
      files: ["skills/docs/missing", "skills/docs/../unsafe", other],
    }),
    request({
      configuration: "without_skill",
      files: ["Skills/Docs/missing.md"],
    }),
    request({
      asset: "custom/demo/SKILL.md",
      configuration: "without_skill",
      files: ["CUSTOM/DEMO/missing", other],
    }),
    request({
      asset: "skills/../docs/SKILL.md",
      configuration: "without_skill",
      files: ["DOCS/missing", "docs2/note.md"],
    }),
    request({
      asset: "custom/i/SKILL.md",
      configuration: "without_skill",
      files: ["CUSTOM/İ/note.md"],
    }),
    request({
      asset: "custom/Σ/SKILL.md",
      configuration: "without_skill",
      files: ["custom/ς/note.md"],
    }),
    request({
      asset: "custom/S/SKILL.md",
      configuration: "without_skill",
      files: ["custom/ſ/note.md"],
    }),
    request({ files: [asset, asset, other], maxBytes: raw.length }),
    request({ files: [asset], maxBytes: raw.length - 1 }),
    request({ asset: "empty", files: ["empty"], maxBytes: 1 }),
    request({ files: [other] }),
    request({ configuration: "", files: [] }),
    request({ files: ["missing", "CON.md"] }),
    request({ files: ["CON.md", "missing"] }),
    request({ asset: "empty", configuration: "unknown", files: ["empty"] }),
  ];
  const rows = JSON.parse(
    await fs.readFile(
      new URL(
        "./fixtures/recorded-cases/observation-input-selection.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as { Files: Record<string, string> | null; Error: string }[];
  assert.equal(rows.length, requests.length);
  for (const [i, q] of requests.entries()) {
    const expected = rows[i]!;
    if (expected.Error)
      await assert.rejects(selectObservationInputs(root, q), {
        message: expected.Error,
      });
    else {
      const actual = await selectObservationInputs(root, q);
      assert.deepEqual(
        Object.fromEntries(
          [...actual.files].map(([name, bytes]) => [
            name,
            bytes.toString("base64"),
          ]),
        ),
        expected.Files,
        `observation input case ${i}`,
      );
    }
  }
});
