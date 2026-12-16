import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  identifyConfiguration,
  type ConfigurationInput,
} from "../packet/identity.ts";
import { artifactPrompt } from "../packet/artifact-prompt.ts";
import { renderConfigurationPrompt } from "../packet/prompt.ts";
import { decodeConfigurationManifest } from "./manifest.ts";
import {
  comparableIdentityFields,
  decodeRetainedPacket,
  inspectRetainedPacket,
  interpretRetainedPacket,
  sameComparableIdentity,
  validateRetainedPacket,
  type ComparableIdentity,
  type PacketSelection,
  type RetainedPacket,
} from "./retained-packet.ts";

const testdata = fileURLToPath(
  new URL("../compare/fixtures/", import.meta.url),
);

interface Case {
  selection: PacketSelection;
  packet: RetainedPacket;
  raw: Uint8Array;
  data: Map<string, Uint8Array>;
}

/** Builds validator inputs from a committed run the way the manifest reader does. */
function committed(
  fixture: string,
  configuration: string,
  scenario: string,
): Case {
  const root = join(testdata, fixture);
  const manifest = decodeConfigurationManifest(
    readFileSync(join(root, "configurations.json")),
  );
  const record = manifest.configurations!.find(
    (c) => c.name === configuration,
  )!;
  const raw = record.packets!.get(scenario)!;
  const directory = join(root, ...record.root.split("/"), "packets", scenario);
  const data = new Map<string, Uint8Array>();
  for (const path of inspectRetainedPacket(raw).paths ?? [])
    data.set(path, readFileSync(join(directory, ...path.split("/"))));
  data.set("prompt.md", readFileSync(join(directory, "prompt.md")));
  return {
    selection: {
      kind: manifest.kind,
      asset: manifest.asset,
      configuration,
      scenario,
    },
    packet: decodeRetainedPacket(raw),
    raw,
    data,
  };
}

const encode = (packet: RetainedPacket) => Buffer.from(JSON.stringify(packet));

/** Re-encodes the packet after a mutation, optionally recomputing its identity. */
function rebuild(c: Case, recompute: boolean): Case {
  const packet = structuredClone(c.packet);
  if (recompute)
    packet.identity = identifyConfiguration(
      c.data,
      (packet.inputs ?? []) as ConfigurationInput[],
      c.selection.scenario,
    );
  return { ...c, packet, raw: encode(packet) };
}

const validate = (c: Case, incomplete = false) =>
  validateRetainedPacket(c.selection, c.raw, c.data, incomplete);

function editContext(c: Case, edit: (context: Record<string, any>) => void) {
  const context = JSON.parse(
    Buffer.from(c.data.get("_eval/context.json")!).toString(),
  ) as Record<string, any>;
  edit(context);
  c.data.set("_eval/context.json", Buffer.from(JSON.stringify(context)));
}

const happy = () => committed("pinned-manifest", "with_skill", "happy");

const emptyPacket: RetainedPacket = {
  identity: {
    skill: "",
    shared: "",
    harness: "",
    bank: "",
    rubric: "",
    scenario: "",
    fixture: "",
  },
  inputs: null,
};

test("interpret yields a fresh empty packet for a missing or empty buffer", () => {
  for (const raw of [null, undefined, new Uint8Array()])
    assert.deepEqual(interpretRetainedPacket(raw), emptyPacket, String(raw));
  assert.notEqual(interpretRetainedPacket(null), interpretRetainedPacket(null));
});

test("interpret decodes a committed packet once per buffer", () => {
  const { raw } = happy();
  const first = interpretRetainedPacket(raw);
  assert.deepEqual(first, decodeRetainedPacket(raw));
  assert.equal(interpretRetainedPacket(raw), first);
  // An equal buffer that is a different object is decoded on its own.
  assert.notEqual(interpretRetainedPacket(Buffer.from(raw)), first);
});

test("negative: interpret keeps throwing the decoder's error for one undecodable buffer", () => {
  const raw = Buffer.from('{"identity":');
  let expected = "";
  try {
    decodeRetainedPacket(raw);
  } catch (cause) {
    expected = (cause as Error).message;
  }
  assert.notEqual(expected, "");
  assert.throws(() => interpretRetainedPacket(raw), { message: expected });
  assert.throws(() => interpretRetainedPacket(raw), { message: expected });
});

test("comparable identity fields are the six non-skill digests in order", () => {
  assert.deepEqual(comparableIdentityFields, [
    "shared",
    "harness",
    "bank",
    "rubric",
    "scenario",
    "fixture",
  ]);
});

test("comparable identity ignores skill and compares each of the six fields", () => {
  const base = {
    skill: "skill-a",
    shared: "shared-a",
    harness: "harness-a",
    bank: "bank-a",
    rubric: "rubric-a",
    scenario: "scenario-a",
    fixture: "fixture-a",
  };
  const otherSkill = { ...base, skill: "other" };
  assert.equal(sameComparableIdentity(base, otherSkill), true);
  const six: (keyof ComparableIdentity)[] = [
    "shared",
    "harness",
    "bank",
    "rubric",
    "scenario",
    "fixture",
  ];
  for (const field of six)
    assert.equal(
      sameComparableIdentity(base, { ...base, [field]: "changed" }),
      false,
      field,
    );
});

const runs = [
  ["pinned-manifest", ["with_skill", "without_skill"]],
  ["paired-old-skill", ["with_skill", "old_skill"]],
] as const;

// oracle: TestRetainedPacketOwnedInvariants (with_skill, old_skill and without_skill pass)
test("committed packets validate for every scenario and configuration", () => {
  let validated = 0;
  for (const [fixture, configurations] of runs) {
    for (const configuration of configurations) {
      for (const scenario of ["happy", "edge"]) {
        const c = committed(fixture, configuration, scenario);
        assert.doesNotThrow(
          () => validate(c),
          `${fixture} ${configuration} ${scenario}`,
        );
        validated++;
      }
    }
  }
  assert.equal(validated, 8);
});

test("retained packet validation accepts Agentics headers and rejects other headers", () => {
  const c = happy();
  const prompt = Buffer.from(c.data.get("prompt.md")!).toString("latin1");
  assert.ok(
    prompt.startsWith("You are a READ-ONLY evaluator for the Agentics "),
  );
  assert.doesNotThrow(() => validate(c));
  c.data.set(
    "prompt.md",
    Buffer.from(
      prompt.replace(
        "You are a READ-ONLY evaluator for the Agentics ",
        "You are a READ-ONLY evaluator for the Other ",
      ),
      "latin1",
    ),
  );
  assert.throws(() => validate(c), { message: "packet prompt mismatch" });
});

test("inspect returns identity digests and listed paths in order", () => {
  const c = happy();
  const inventory = inspectRetainedPacket(c.raw);
  assert.equal(inventory.skill, c.packet.identity.skill);
  assert.equal(inventory.bank, c.packet.identity.bank);
  assert.equal(inventory.rubric, c.packet.identity.rubric);
  assert.equal(inventory.harness, c.packet.identity.harness);
  assert.equal(inventory.shared, c.packet.identity.shared);
  assert.equal(inventory.scenario, c.packet.identity.scenario);
  assert.equal(inventory.fixture, c.packet.identity.fixture);
  assert.match(inventory.skill, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(
    inventory.paths,
    c.packet.inputs!.map((input) => input.path),
  );
  assert.equal(inventory.paths![0], "_eval/bank.md");
  assert.equal(inspectRetainedPacket(Buffer.from('{"inputs":[]}')).paths, null);
});

// oracle: TestRetainedPacketOwnedInvariants (prompt bytes)
test("negative: one appended prompt byte fails the prompt comparison", () => {
  const c = happy();
  c.data.set(
    "prompt.md",
    Buffer.concat([c.data.get("prompt.md")!, Buffer.from("\n")]),
  );
  assert.throws(() => validate(c), { message: "packet prompt mismatch" });
});

// oracle: TestRetainedPacketOwnedInvariants (identity)
test("negative: one changed bank byte fails the copied identity", () => {
  const c = happy();
  const bank = Buffer.from(c.data.get("_eval/bank.md")!);
  bank[0] = bank[0]! ^ 1;
  c.data.set("_eval/bank.md", bank);
  assert.throws(() => validate(c), {
    message: "copied input identity mismatch",
  });
});

// oracle: TestRetainedPacketOwnedInvariants (roster)
test("negative: a saved roster naming the target fails", () => {
  const c = happy();
  editContext(c, (context) => {
    context.Roster += "\n- x: the target itself";
  });
  assert.throws(() => validate(rebuild(c, true)), {
    message: "saved sibling roster contains target guidance",
  });
});

// oracle: TestRetainedPacketOwnedInvariants (scenario)
test("negative: a context for another scenario fails", () => {
  const c = happy();
  editContext(c, (context) => {
    context.Category.Key = "edge";
  });
  assert.throws(() => validate(rebuild(c, true)), {
    message: "scenario context mismatch",
  });
});

test("negative: a context mutation without a recomputed identity fails the identity first", () => {
  const c = happy();
  editContext(c, (context) => {
    context.Category.Key = "edge";
  });
  assert.throws(() => validate(c), {
    message: "copied input identity mismatch",
  });
});

// oracle: TestRetainedPacketOwnedInvariants (without)
test("negative: a without_skill packet listing a skill input fails ownership", () => {
  const c = committed("pinned-manifest", "without_skill", "happy");
  c.packet.inputs!.push({ path: "skills/x/SKILL.md", role: "skill" });
  assert.throws(() => validate(rebuild(c, false)), {
    message: "mixed packet input ownership",
  });
  // The same role claim from a with_skill selection is legitimate.
  const owned = committed("pinned-manifest", "without_skill", "happy");
  owned.packet.inputs!.push({ path: "skills/x/SKILL.md", role: "skill" });
  owned.selection.configuration = "with_skill";
  assert.throws(() => validate(rebuild(owned, false)), {
    message: "copied input identity mismatch",
  });
});

// oracle: TestRetainedPacketOwnedInvariants (role)
test("negative: a role that disagrees with its path fails ownership", () => {
  for (const [index, role] of [
    [0, "shared"],
    [4, "skill"],
    [5, "shared"],
  ] as const) {
    const c = happy();
    c.packet.inputs![index]!.role = role;
    assert.throws(
      () => validate(rebuild(c, false)),
      { message: "mixed packet input ownership" },
      `${index} ${role}`,
    );
  }
});

// oracle: TestRetainedPacketOwnedInvariants (unexpected)
test("negative: harness and prompt paths are unexpected inputs", () => {
  for (const path of ["_eval/extra", "prompt.md"]) {
    const c = happy();
    c.packet.inputs!.push({ path, role: "shared" });
    assert.throws(
      () => validate(rebuild(c, false)),
      { message: "unexpected packet input" },
      path,
    );
  }
});

test("negative: each input is judged in listed order, path before role", () => {
  const unexpectedFirst = happy();
  unexpectedFirst.packet.inputs!.unshift({ path: "_eval/extra", role: "x" });
  unexpectedFirst.packet.inputs![1]!.role = "shared";
  assert.throws(() => validate(rebuild(unexpectedFirst, false)), {
    message: "unexpected packet input",
  });
  const roleFirst = happy();
  roleFirst.packet.inputs![0]!.role = "shared";
  roleFirst.packet.inputs!.push({ path: "_eval/extra", role: "x" });
  assert.throws(() => validate(rebuild(roleFirst, false)), {
    message: "mixed packet input ownership",
  });
});

// oracle: TestRetainedPacketOwnedInvariants (inventory)
test("negative: a missing or repeated harness entry or a missing target is an incomplete inventory", () => {
  const mutations: [string, (inputs: RetainedPacket["inputs"] & {}) => void][] =
    [
      ["missing rubric", (inputs) => inputs.splice(2, 1)],
      ["repeated bank", (inputs) => inputs.push({ ...inputs[0]! })],
      [
        "missing target",
        (inputs) =>
          inputs.splice(
            inputs.findIndex((input) => input.path === "skills/x/SKILL.md"),
            1,
          ),
      ],
    ];
  for (const [name, mutate] of mutations) {
    const c = happy();
    mutate(c.packet.inputs!);
    assert.throws(
      () => validate(rebuild(c, true)),
      { message: "incomplete packet inventory" },
      name,
    );
  }
  // Only a without_skill packet may omit the target.
  const control = committed("pinned-manifest", "without_skill", "happy");
  assert.ok(!control.data.has("skills/x/SKILL.md"));
  assert.doesNotThrow(() => validate(control));
});

// oracle: TestRetainedPacketOwnedInvariants (prompt missing, incomplete)
test("negative: a missing prompt fails unless the packet is incomplete", () => {
  const c = happy();
  c.data.delete("prompt.md");
  assert.throws(() => validate(c), { message: "packet prompt missing" });
  assert.doesNotThrow(() => validate(c, true));
});

// oracle: TestIncompleteRetainedPacketStillRejectsMalformedContext
test("negative: an incomplete packet skips the identity but still parses its context", () => {
  const changed = happy();
  changed.data.set("_eval/bank.md", Buffer.from("changed"));
  changed.data.delete("prompt.md");
  assert.doesNotThrow(() => validate(changed, true));
  assert.throws(() => validate(changed), {
    message: "copied input identity mismatch",
  });

  for (const missing of ["_eval/bank.md", "skills/x/SKILL.md"]) {
    const c = happy();
    c.data.delete(missing);
    c.data.set("_eval/context.json", Buffer.from('{"Roster":'));
    assert.throws(
      () => validate(c, true),
      { message: "unexpected end of JSON input" },
      missing,
    );
  }
});

test("negative: an absent context ends validation only after the identity check", () => {
  const c = happy();
  c.data.delete("_eval/context.json");
  c.data.delete("prompt.md");
  assert.throws(() => validate(c), {
    message: "copied input identity mismatch",
  });
  assert.doesNotThrow(() => validate(rebuild(c, true)));
});

/** A hand-built packet whose bank declares artifacts for the scenario. */
function artifactCase(): { c: Case; plain: string; rewritten: string } {
  const data = new Map<string, Uint8Array>([
    [
      "_eval/bank.md",
      Buffer.from(
        "## happy\nAssertions:\n\n- **H-1:** Copy source.\n\nArtifacts:\n\n- **H-1:** turn 1, source `inputs/source.txt`, output `outputs/result.txt`\n",
      ),
    ],
    ["_eval/rubric.md", Buffer.from("rubric")],
    ["_eval/runner.md", Buffer.from("runner")],
    [
      "_eval/context.json",
      Buffer.from(
        '{"Roster":"- sibling: sibling","Category":{"Key":"happy","Desc":"exercise"}}',
      ),
    ],
    ["skills/x/SKILL.md", Buffer.from("charter `bro`")],
  ]);
  const inputs: ConfigurationInput[] = [
    { path: "_eval/bank.md", role: "bank" },
    { path: "_eval/rubric.md", role: "rubric" },
    { path: "_eval/runner.md", role: "harness" },
    { path: "_eval/context.json", role: "fixture" },
    { path: "skills/x/SKILL.md", role: "skill" },
  ];
  const packet = {
    identity: identifyConfiguration(data, inputs, "happy"),
    inputs,
  };
  const plain = renderConfigurationPrompt(
    "x",
    "skills/x/SKILL.md",
    "_eval/bank.md",
    "_eval/rubric.md",
    "_eval/runner.md",
    "with_skill",
    { key: "happy", desc: "exercise" },
    "- sibling: sibling",
    [],
  );
  const rewritten = artifactPrompt(plain, data.get("_eval/bank.md")!, "happy");
  return {
    c: {
      selection: {
        kind: "skill",
        asset: "x",
        configuration: "with_skill",
        scenario: "happy",
      },
      packet,
      raw: encode(packet),
      data,
    },
    plain,
    rewritten,
  };
}

// oracle: TestRetainedArtifactPromptAgreement
test("negative: a bank that declares artifacts requires the rewritten prompt", () => {
  const { c, plain, rewritten } = artifactCase();
  assert.notEqual(plain, rewritten);
  c.data.set("prompt.md", Buffer.from(rewritten));
  assert.doesNotThrow(() => validate(c));
  c.data.set("prompt.md", Buffer.from(plain));
  assert.throws(() => validate(c), { message: "packet prompt mismatch" });
});

test("negative: an artifact declaration error follows the prompt-missing check", () => {
  const { c } = artifactCase();
  c.data.set(
    "_eval/bank.md",
    Buffer.from("## happy\nArtifacts:\n- a\nArtifacts:\n- b\n"),
  );
  const rebuilt = rebuild(c, true);
  assert.throws(() => validate(rebuilt), { message: "packet prompt missing" });
  rebuilt.data.set("prompt.md", Buffer.from("anything"));
  assert.throws(() => validate(rebuilt), {
    message: 'scenario "happy" entry 2: duplicate Artifacts list',
  });
});

test("negative: precedence runs identity, roster, scenario, then prompt", () => {
  const both = happy();
  editContext(both, (context) => {
    context.Roster += "\n- x: target";
    context.Category.Key = "edge";
  });
  both.data.delete("prompt.md");
  assert.throws(() => validate(both), {
    message: "copied input identity mismatch",
  });
  const rebuilt = rebuild(both, true);
  assert.throws(() => validate(rebuilt), {
    message: "saved sibling roster contains target guidance",
  });
  editContext(rebuilt, (context) => {
    context.Roster = "- y: does y";
  });
  const scenario = rebuild(rebuilt, true);
  assert.throws(() => validate(scenario), {
    message: "scenario context mismatch",
  });
});

test("negative: invalid UTF-8 in a bank title is compared as bytes", () => {
  const { c } = artifactCase();
  const bank = Buffer.concat([
    Buffer.from("## happy\n### caf"),
    Buffer.from([0xe9]),
    Buffer.from("\n"),
  ]);
  c.data.set("_eval/bank.md", bank);
  const rebuilt = rebuild(c, true);
  // Render with a placeholder byte, then splice in the raw title byte.
  const rendered = Buffer.from(
    renderConfigurationPrompt(
      "x",
      "skills/x/SKILL.md",
      "_eval/bank.md",
      "_eval/rubric.md",
      "_eval/runner.md",
      "with_skill",
      { key: "happy", desc: "exercise" },
      "- sibling: sibling",
      ["caf\u0000"],
      // The bank goes straight to its first ###, so the prompt lists no s0.
      false,
    ),
  );
  const at = rendered.indexOf(0);
  const prompt = Buffer.concat([
    rendered.subarray(0, at),
    Buffer.from([0xe9]),
    rendered.subarray(at + 1),
  ]);
  rebuilt.data.set("prompt.md", prompt);
  assert.doesNotThrow(() => validate(rebuilt));
  rebuilt.data.set("prompt.md", Buffer.from(prompt.toString("utf8"), "utf8"));
  assert.throws(() => validate(rebuilt), { message: "packet prompt mismatch" });
});

// Expected results below were produced by Go 1.27.3 InspectRetainedPacket.
const strictVectors: [string, string | null][] = [
  ['{"inputs":[],"inputs":[]}', 'duplicate JSON property "inputs"'],
  ['{"Inputs":[],"inputs":[]}', 'duplicate JSON property "inputs"'],
  ['{"unknown":true}', 'json: unknown field "unknown"'],
  ["{} {}", "expected exactly one JSON value"],
  ["{}x", "invalid character 'x' looking for beginning of value"],
  ["", "EOF"],
  ["{", "unexpected end of JSON input"],
  ['{"identity":{"skill":"a","skill":"b"}}', 'duplicate JSON property "skill"'],
  ['{"inputs":[{"path":"a","path":"b"}]}', 'duplicate JSON property "path"'],
  ['{"identity":{"unknown":"x"}}', 'json: unknown field "unknown"'],
  ['{"inputs":[{"path":"a","role":"b","x":1}]}', 'json: unknown field "x"'],
  ['{"files":[]}', 'json: unknown field "files"'],
  ['{"Files":1}', 'json: unknown field "Files"'],
  ['{"sharedinputs":1}', 'json: unknown field "sharedinputs"'],
  [
    '{"identity":1}',
    "json: cannot unmarshal number into Go struct field ConfigurationPacket.identity of type packet.ConfigurationIdentity",
  ],
  [
    '{"identity":{"skill":1}}',
    "json: cannot unmarshal number into Go struct field ConfigurationPacket.identity.skill of type string",
  ],
  [
    '{"inputs":[{"path":1}]}',
    "json: cannot unmarshal number into Go struct field ConfigurationPacket.inputs.0.path of type string",
  ],
  [
    '{"inputs":[{"path":"a"},{"role":true}]}',
    "json: cannot unmarshal bool into Go struct field ConfigurationPacket.inputs.1.role of type string",
  ],
  [
    '{"inputs":{}}',
    "json: cannot unmarshal object into Go struct field ConfigurationPacket.inputs of type []packet.ConfigurationInput",
  ],
  [
    '{"inputs":[1]}',
    "json: cannot unmarshal number into ConfigurationPacket.inputs.0 of type packet.ConfigurationInput",
  ],
  [
    "[]",
    "json: cannot unmarshal array into Go value of type packet.ConfigurationPacket",
  ],
  [
    '"x"',
    "json: cannot unmarshal string into Go value of type packet.ConfigurationPacket",
  ],
  [
    '{"inputs":[1],"unknown":1}',
    "json: cannot unmarshal number into ConfigurationPacket.inputs.0 of type packet.ConfigurationInput",
  ],
  ['{"unknown":1,"inputs":[1]}', 'json: unknown field "unknown"'],
  [
    '{"inputs":[1],"identity":{"skill":1}}',
    "json: cannot unmarshal number into ConfigurationPacket.inputs.0 of type packet.ConfigurationInput",
  ],
  [
    '{"Identity":1}',
    "json: cannot unmarshal number into Go struct field ConfigurationPacket.Identity of type packet.ConfigurationIdentity",
  ],
  [
    '{"INPUTS":[{"PATH":1}]}',
    "json: cannot unmarshal number into Go struct field ConfigurationPacket.INPUTS.0.PATH of type string",
  ],
  [
    '{"identity":{"SKILL":2}}',
    "json: cannot unmarshal number into Go struct field ConfigurationPacket.identity.SKILL of type string",
  ],
  ["null", null],
  ['{"inputs":null,"identity":null}', null],
];

// oracle: TestRetainedPacketStrictDecode
test("negative: strict decode refuses duplicate, unknown, wrong-type and extra values", () => {
  for (const [raw, message] of strictVectors) {
    if (message === null)
      assert.doesNotThrow(() => inspectRetainedPacket(Buffer.from(raw)), raw);
    else
      assert.throws(
        () => inspectRetainedPacket(Buffer.from(raw)),
        { message },
        raw,
      );
  }
});

test("strict decode matches fields case-insensitively and lets a differently cased repeat win", () => {
  const cases: [string, Partial<Record<string, unknown>>][] = [
    ['{"identity":{"skill":"a","Skill":"b"}}', { skill: "b", paths: null }],
    [
      '{"Identity":{"Skill":"a"},"INPUTS":[{"PATH":"p","Role":"r"}]}',
      { skill: "a", paths: ["p"] },
    ],
    ['{"inputs":[{"path":"a","Path":"b"}]}', { paths: ["b"] }],
    ['{"identity":{"ſkill":"a"}}', { skill: "a" }],
    ['{"inputs":[null]}', { paths: [""] }],
    ['{"identity":{"skill":null}}', { skill: "" }],
    ['{"inputs":[{"path":"\\ud800"}]}', { paths: ["�"] }],
  ];
  for (const [raw, expected] of cases) {
    const inventory = inspectRetainedPacket(Buffer.from(raw));
    for (const [key, value] of Object.entries(expected))
      assert.deepEqual(
        inventory[key as keyof typeof inventory],
        value,
        `${raw} ${key}`,
      );
  }
});

const looseSelection: PacketSelection = {
  kind: "skill",
  asset: "x",
  configuration: "with_skill",
  scenario: "happy",
};

// Go 1.27.3 ValidateRetainedPacket with nil data and incomplete set.
const looseVectors: [string, string][] = [
  ["", "unexpected end of JSON input"],
  ["{", "unexpected end of JSON input"],
  ["{} {}", "invalid character '{' after top-level value"],
  [
    "[]",
    "json: cannot unmarshal array into Go value of type packet.ConfigurationPacket",
  ],
  ["null", "incomplete packet inventory"],
  [
    '{"identity":1}',
    "json: cannot unmarshal number into Go struct field ConfigurationPacket.identity of type packet.ConfigurationIdentity",
  ],
  [
    '{"inputs":[{"path":1,"role":"bank"}]}',
    "json: cannot unmarshal number into Go struct field ConfigurationPacket.inputs.0.path of type string",
  ],
  [
    '{"inputs":[{"path":"_eval/bank.md","role":1}]}',
    "json: cannot unmarshal number into Go struct field ConfigurationPacket.inputs.0.role of type string",
  ],
  [
    '{"inputs":[{"path":"_eval/bank.md","role":"bank"},{"path":"_eval/extra","role":"x"}]}',
    "unexpected packet input",
  ],
  [
    '{"inputs":[{"path":"_eval/bank.md","role":"bank","path":"_eval/x"}]}',
    "unexpected packet input",
  ],
  ['{"unknown":1,"inputs":[]}', "incomplete packet inventory"],
  [
    '{"inputs":[{"path":"a","role":1}],"inputs":[{"path":"_eval/x","role":"bank"}]}',
    "json: cannot unmarshal number into Go struct field ConfigurationPacket.inputs.0.role of type string",
  ],
];

test("negative: validation re-decodes the packet loosely with Go's diagnostics", () => {
  for (const [raw, message] of looseVectors)
    assert.throws(
      () =>
        validateRetainedPacket(looseSelection, Buffer.from(raw), null, true),
      { message },
      raw,
    );
});

test("negative: loose re-decode reuses repeated inputs elements until an empty list releases them", () => {
  const harness = [
    { path: "_eval/rubric.md", role: "rubric" },
    { path: "_eval/runner.md", role: "harness" },
    { path: "_eval/context.json", role: "fixture" },
    { path: "skills/x/SKILL.md", role: "skill" },
  ];
  const rest = harness.map((input) => JSON.stringify(input)).join(",");
  // The second spelling keeps the first spelling's role for element 0.
  const merged = `{"inputs":[{"path":"_eval/bank.md","role":"bank"},${rest}],"inputs":[{"path":"_eval/bank.md"},${rest}]}`;
  assert.doesNotThrow(() =>
    validateRetainedPacket(looseSelection, Buffer.from(merged), null, true),
  );
  // An empty list in between releases the reused elements.
  const released = `{"inputs":[{"path":"_eval/bank.md","role":"bank"},${rest}],"inputs":[],"inputs":[{"path":"_eval/bank.md"},${rest}]}`;
  assert.throws(
    () =>
      validateRetainedPacket(looseSelection, Buffer.from(released), null, true),
    { message: "mixed packet input ownership" },
  );
});

/** The context probe packet: a valid inventory whose context is replaced. */
function contextCase(context: string): Case {
  const data = new Map<string, Uint8Array>([
    ["_eval/bank.md", Buffer.from("## happy\n### first\n")],
    ["_eval/rubric.md", Buffer.from("rubric")],
    ["_eval/runner.md", Buffer.from("runner")],
    ["_eval/context.json", Buffer.from(context)],
    ["skills/x/SKILL.md", Buffer.from("skill")],
  ]);
  const inputs: ConfigurationInput[] = [
    { path: "_eval/bank.md", role: "bank" },
    { path: "_eval/rubric.md", role: "rubric" },
    { path: "_eval/runner.md", role: "harness" },
    { path: "_eval/context.json", role: "fixture" },
    { path: "skills/x/SKILL.md", role: "skill" },
  ];
  const packet = {
    identity: identifyConfiguration(data, inputs, "happy"),
    inputs,
  };
  return { selection: looseSelection, packet, raw: encode(packet), data };
}

// Go 1.27.3 results for [complete, incomplete] validation with no prompt.
const contextVectors: [string, [string | null, string | null]][] = [
  [
    '{"Roster":',
    ["unexpected end of JSON input", "unexpected end of JSON input"],
  ],
  [
    '{"Roster":1,"Category":{"Key":"happy"}}',
    [
      "json: cannot unmarshal number into Go struct field .Roster of type string",
      "json: cannot unmarshal number into Go struct field .Roster of type string",
    ],
  ],
  [
    '{"Roster":"","Category":1}',
    [
      "json: cannot unmarshal number into Go struct field .Category of type packet.Category",
      "json: cannot unmarshal number into Go struct field .Category of type packet.Category",
    ],
  ],
  [
    '{"Roster":"","Category":{"Key":1}}',
    [
      "json: cannot unmarshal number into Go struct field .Category.Key of type string",
      "json: cannot unmarshal number into Go struct field .Category.Key of type string",
    ],
  ],
  ['{"roster":"","category":{"key":"happy"}}', ["packet prompt missing", null]],
  [
    '{"Roster":"- x: a","Roster":"","Category":{"Key":"happy"}}',
    ["packet prompt missing", null],
  ],
  [
    '{"Roster":"","Category":{"Key":"happy","Key":"edge"}}',
    ["scenario context mismatch", null],
  ],
  [
    '{"Roster":"","Category":{"Key":"happy"},"Extra":1}',
    ["packet prompt missing", null],
  ],
  [
    '{"Roster":"","Category":{"Key":"happy"}} {}',
    [
      "invalid character '{' after top-level value",
      "invalid character '{' after top-level value",
    ],
  ],
  [
    "[]",
    [
      "json: cannot unmarshal array into Go value of type struct { Roster string; Category packet.Category }",
      "json: cannot unmarshal array into Go value of type struct { Roster string; Category packet.Category }",
    ],
  ],
  ["null", ["scenario context mismatch", null]],
  [
    '{"Roster":"bad row","Category":{"Key":"happy"}}',
    ['ambiguous sibling roster row "bad row"', null],
  ],
  [
    '{"Roster":"","Category":{"Key":"edge"}}',
    ["scenario context mismatch", null],
  ],
  [
    '{"Roster":"","category":{"KEY":1}}',
    [
      "json: cannot unmarshal number into Go struct field .category.KEY of type string",
      "json: cannot unmarshal number into Go struct field .category.KEY of type string",
    ],
  ],
  [
    '{"CATEGORY":true}',
    [
      "json: cannot unmarshal bool into Go struct field .CATEGORY of type packet.Category",
      "json: cannot unmarshal bool into Go struct field .CATEGORY of type packet.Category",
    ],
  ],
  [
    '{"Roster":1,"Roster":"","Category":{"Key":"happy"}}',
    [
      "json: cannot unmarshal number into Go struct field .Roster of type string",
      "json: cannot unmarshal number into Go struct field .Roster of type string",
    ],
  ],
];

test("negative: the saved context decodes loosely with Go's diagnostics", () => {
  for (const [context, results] of contextVectors) {
    const c = contextCase(context);
    results.forEach((message, index) => {
      const run = () => validate(c, index === 1);
      if (message === null) assert.doesNotThrow(run, context);
      else assert.throws(run, { message }, `${context} ${index}`);
    });
  }
});
