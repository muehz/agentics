import { strict as assert } from "node:assert";
import {
  mkdir,
  mkdtemp,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { marshal } from "../encoding/json-write.ts";
import { openRoot, type Root } from "../storage/root.ts";
import {
  captureRoster,
  readRoster,
  rosterEntryFields,
  type RosterEntry,
} from "./roster.ts";

// Every expected text below is what the Go ReadRoster printed for the same
// SKILL.md bytes, found with a probe built against the vendored yaml.v3.
// Parser messages from the npm parser differ from yaml.v3's, so cases that
// reach them assert the prefix only.

type Skill = string | Uint8Array | { missing: true } | { directory: true };

async function withSkills<T>(
  skills: Record<string, Skill>,
  body: (root: Root, dir: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "agentics-trigger-roster-"));
  try {
    await mkdir(path.join(dir, "skills"), { recursive: true });
    for (const [name, skill] of Object.entries(skills)) {
      const home = path.join(dir, "skills", name);
      await mkdir(home, { recursive: true });
      if (typeof skill === "string" || skill instanceof Uint8Array)
        await writeFile(path.join(home, "SKILL.md"), skill);
      else if ("directory" in skill)
        await mkdir(path.join(home, "SKILL.md"), { recursive: true });
    }
    const root = await openRoot(dir);
    try {
      return await body(root, dir);
    } finally {
      await root.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const frontmatter = (body: string) => `---\n${body}\n---\nbody\n`;
const entry = (name: string, description = "d") =>
  frontmatter(`name: ${name}\ndescription: ${description}`);

const rel = "skills/x/SKILL.md";

// Tests in this file run one after another, so the fixture a test made is
// the one its helpers read. Each test makes and removes its own directory.
let current: { dir: string; root: Root } | undefined;

function skillTest(name: string, body: () => Promise<void>): void {
  test(name, async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "agentics-trigger-roster-"));
    try {
      await mkdir(path.join(dir, "skills", "x"), { recursive: true });
      const root = await openRoot(dir);
      current = { dir, root };
      try {
        await body();
      } finally {
        current = undefined;
        await root.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}

async function read(content: string | Uint8Array): Promise<RosterEntry[]> {
  assert.ok(current, "read needs a skillTest fixture");
  await writeFile(path.join(current.dir, "skills", "x", "SKILL.md"), content);
  return readRoster(current.root);
}

async function readsAs(
  content: string | Uint8Array,
  expected: RosterEntry,
): Promise<void> {
  assert.deepEqual(await read(content), [expected]);
}

/** Asserts that the SKILL.md in `skills/x` fails with exactly `${rel}: ${text}`. */
async function refuses(
  content: string | Uint8Array,
  text: string,
): Promise<void> {
  await assert.rejects(read(content), (thrown: unknown) => {
    assert.ok(thrown instanceof Error);
    assert.equal(thrown.message, `${rel}: ${text}`);
    return true;
  });
}

/** Asserts that the failure starts with the frontmatter prefix; the npm parser words the rest. */
async function refusesWithPrefix(
  content: string | Uint8Array,
  prefix: string,
): Promise<void> {
  await assert.rejects(read(content), (thrown: unknown) => {
    assert.ok(thrown instanceof Error);
    assert.ok(
      thrown.message.startsWith(`${rel}: ${prefix}`),
      `${thrown.message} does not start with ${prefix}`,
    );
    return true;
  });
}

// Links in a directory tree need privileges Windows does not grant by default.
const posixOnly =
  process.platform === "win32"
    ? "symbolic links are unavailable on win32"
    : false;

const strings = "roster fields must be strings";
const identity = "missing or duplicate roster identity";
const merge = "yaml: map merge requires map or sequence of maps as the value";

test("three skill directories and a stray file come back in name order", async () => {
  const roster = await withSkills(
    { b: entry("bee", "B"), a: entry("ay", "A"), c: entry("sea", "C") },
    async (root, dir) => {
      await writeFile(path.join(dir, "skills", "README.md"), "# skills\n");
      return readRoster(root);
    },
  );
  assert.deepEqual(roster, [
    { name: "ay", description: "A" },
    { name: "bee", description: "B" },
    { name: "sea", description: "C" },
  ]);
});

skillTest(
  "entries hold name then description, whatever the frontmatter order",
  async () => {
    const [one] = await read(frontmatter("description: d\nname: a"));
    assert.deepEqual(Object.keys(one!), ["name", "description"]);
  },
);

test("a repository without skills holds an empty roster", async () => {
  assert.deepEqual(await withSkills({}, (root) => readRoster(root)), []);
});

test("negative: directories sort by their UTF-8 bytes, not UTF-16 units", async () => {
  // U+FF5A is bytes EF BD 9A and U+1F600 is F0 9F 98 80; the surrogate pair
  // sorts first as UTF-16 units, which is where the default sort goes wrong.
  const roster = await withSkills(
    { "\u{1f600}": entry("emoji"), "\u{ff5a}": entry("wide") },
    (root) => readRoster(root),
  );
  assert.deepEqual(
    roster.map((skill) => skill.name),
    ["wide", "emoji"],
  );
});

test("negative: the first broken skill in name order is the one reported", async () => {
  await assert.rejects(
    withSkills(
      {
        "b-bad": "no frontmatter\n",
        "a-bad": "also none\n",
        "c-ok": entry("c"),
      },
      (root) => readRoster(root),
    ),
    { message: "skills/a-bad/SKILL.md: missing frontmatter" },
  );
});

skillTest("CRLF line endings read the same as LF", async () => {
  await readsAs("---\r\nname: a\r\ndescription: d\r\n---\r\nbody\r\n", {
    name: "a",
    description: "d",
  });
  await readsAs(
    "---\r\nname: a\r\ndescription: >\r\n  one\r\n  two\r\n---\r\n",
    { name: "a", description: "one two\n" },
  );
});

skillTest("extra frontmatter keys are ignored", async () => {
  await readsAs(
    frontmatter("name: a\ndescription: d\ndisable-model-invocation: true"),
    { name: "a", description: "d" },
  );
  await readsAs(frontmatter("name: a\ndescription: d\nextra: !!int abc"), {
    name: "a",
    description: "d",
  });
});

skillTest("the body after the closing line is never read as YAML", async () => {
  await readsAs(
    Buffer.concat([
      Buffer.from("---\nname: a\ndescription: d\n---\n"),
      Buffer.from([0xff, 0xfe, 0x80]),
    ]),
    { name: "a", description: "d" },
  );
  await readsAs("---\nname: a\ndescription: d\n---", {
    name: "a",
    description: "d",
  });
});

skillTest(
  "a description with markup characters returns unchanged",
  async () => {
    await readsAs(frontmatter("name: a\ndescription: Use <b> & the é path"), {
      name: "a",
      description: "Use <b> & the é path",
    });
    await readsAs(frontmatter('name: a\ndescription: "a\\u200bb"'), {
      name: "a",
      description: "a\u{200b}b",
    });
  },
);

skillTest(
  "folded, literal, stripped and multi-line plain descriptions decode as yaml.v3 does",
  async () => {
    await readsAs(
      frontmatter("name: a\ndescription: >\n  one\n  two\n\n  three"),
      { name: "a", description: "one two\nthree\n" },
    );
    await readsAs(frontmatter("name: a\ndescription: |\n  one\n  two\n"), {
      name: "a",
      description: "one\ntwo\n",
    });
    await readsAs(frontmatter("name: a\ndescription: |-\n  one\n  two"), {
      name: "a",
      description: "one\ntwo",
    });
    await readsAs(frontmatter("name: a\ndescription: one\n  two\n  three"), {
      name: "a",
      description: "one two three",
    });
    await readsAs(frontmatter("{name: a,\n description: d}"), {
      name: "a",
      description: "d",
    });
    await readsAs(frontmatter("&m {name: a, description: d}"), {
      name: "a",
      description: "d",
    });
  },
);

skillTest(
  "quoted scalars and explicit string tags read as strings",
  async () => {
    await readsAs(frontmatter("name: \"123\"\ndescription: '4'"), {
      name: "123",
      description: "4",
    });
    await readsAs(frontmatter("name: !!str 123\ndescription: d"), {
      name: "123",
      description: "d",
    });
    await readsAs(
      frontmatter("name: !<tag:yaml.org,2002:str> 123\ndescription: d"),
      { name: "123", description: "d" },
    );
    await readsAs(frontmatter('name: ! "123"\ndescription: d'), {
      name: "123",
      description: "d",
    });
  },
);

skillTest("a name with inner spaces is kept as written", async () => {
  await readsAs(frontmatter("name: a b\ndescription:   d   "), {
    name: "a b",
    description: "d",
  });
});

skillTest("flow-style frontmatter is a mapping", async () => {
  await readsAs(frontmatter("{name: a, description: d}"), {
    name: "a",
    description: "d",
  });
});

skillTest(
  "an explicit document start on the first frontmatter line is one document",
  async () => {
    await readsAs("---\n--- \nname: a\ndescription: d\n---\n", {
      name: "a",
      description: "d",
    });
    await readsAs("---\nname: a\ndescription: d\n...\n---\n", {
      name: "a",
      description: "d",
    });
    await readsAs("---\nname: a\ndescription: d\n...\n# trailing\n---\n", {
      name: "a",
      description: "d",
    });
  },
);

skillTest(
  "negative: fewer than three lines is missing frontmatter",
  async () => {
    await refuses("---\nname: a", "missing frontmatter");
    await refuses("---", "missing frontmatter");
    await refuses("", "missing frontmatter");
  },
);

skillTest(
  "negative: a first line other than the opening marker is missing frontmatter",
  async () => {
    await refuses("x\nname: a\n---\n", "missing frontmatter");
    await refuses("--- \nname: a\n---\n", "missing frontmatter");
    await refuses(
      "\u{feff}---\nname: a\ndescription: d\n---\n",
      "missing frontmatter",
    );
  },
);

skillTest(
  "negative: a missing closing marker is unclosed frontmatter",
  async () => {
    await refuses("---\nname: a\ndescription: d\n", "unclosed frontmatter");
    await refuses(
      "---\nname: a\ndescription: d\n--- \nbody\n",
      "unclosed frontmatter",
    );
  },
);

skillTest(
  "negative: empty or comment-only frontmatter has no document",
  async () => {
    await refuses("---\n---\n", "invalid frontmatter: EOF");
    await refuses(frontmatter("# only a comment"), "invalid frontmatter: EOF");
  },
);

skillTest("negative: frontmatter that is not UTF-8 is refused", async () => {
  await refuses(
    Buffer.concat([
      Buffer.from("---\nname: a"),
      Buffer.from([0xff]),
      Buffer.from("\ndescription: d\n---\n"),
    ]),
    "invalid frontmatter: yaml: invalid leading UTF-8 octet",
  );
});

skillTest(
  "negative: control characters in the frontmatter are refused",
  async () => {
    await refuses(
      "---\nname: a\ndescription: d\u0001e\n---\n",
      "invalid frontmatter: yaml: control characters are not allowed",
    );
    await refuses(
      "---\nname: a\ndescription: d\u0000e\n---\n",
      "invalid frontmatter: yaml: control characters are not allowed",
    );
  },
);

skillTest("negative: broken YAML is invalid frontmatter", async () => {
  await refusesWithPrefix(
    frontmatter("name: a\n\tdescription: d"),
    "invalid frontmatter: yaml:",
  );
  await refusesWithPrefix(
    frontmatter("name: [a\ndescription: d"),
    "invalid frontmatter: yaml:",
  );
});

skillTest(
  "negative: an alias to an anchor that is not yet defined is refused",
  async () => {
    await refuses(
      frontmatter("name: *zz\ndescription: d"),
      "invalid frontmatter: yaml: unknown anchor 'zz' referenced",
    );
    await refuses(
      frontmatter("name: *b\nb: &b x\ndescription: d"),
      "invalid frontmatter: yaml: unknown anchor 'b' referenced",
    );
  },
);

skillTest("negative: frontmatter must be a mapping", async () => {
  await refuses(frontmatter("- a\n- b"), "frontmatter must be a mapping");
  await refuses(frontmatter("hello"), "frontmatter must be a mapping");
  await refuses(frontmatter("~"), "frontmatter must be a mapping");
  await refuses("---\n--- \n---\n", "frontmatter must be a mapping");
});

skillTest(
  "negative: a list followed by a second document still reads as not a mapping",
  async () => {
    await refuses(
      "---\n- a\n--- \nx: 1\n---\n",
      "frontmatter must be a mapping",
    );
  },
);

skillTest(
  "negative: a second document is refused, even a broken one",
  async () => {
    const one = "frontmatter must contain one document";
    await refuses("---\nname: a\ndescription: d\n--- \nx: 1\n---\n", one);
    await refuses("---\nname: a\ndescription: d\n...\nx: 1\n---\n", one);
    await refuses("---\nname: a\ndescription: d\n--- \n[\n---\n", one);
    await refuses("---\nname: a\ndescription: d\n--- \n---\n", one);
    await refuses("---\nname: a\ndescription: d\n--- {}\n---\n", one);
  },
);

skillTest(
  "negative: a duplicate key is an invalid roster field, not a string error",
  async () => {
    await refuses(
      frontmatter("name: a\ndescription: d\nname: b"),
      'invalid roster fields: yaml: unmarshal errors:\n  line 3: mapping key "name" already defined at line 1',
    );
    await refuses(
      frontmatter("name: 1\nname: 2\ndescription: d"),
      'invalid roster fields: yaml: unmarshal errors:\n  line 2: mapping key "name" already defined at line 1',
    );
    await refuses(
      frontmatter("name: a\ndescription: d\nextra: 1\nextra: 2"),
      'invalid roster fields: yaml: unmarshal errors:\n  line 4: mapping key "extra" already defined at line 3',
    );
    await refuses(
      frontmatter('name: a\n"name": b\ndescription: d'),
      'invalid roster fields: yaml: unmarshal errors:\n  line 2: mapping key "name" already defined at line 1',
    );
    await refuses(
      frontmatter("name: &a x\ndescription: d\nname: y"),
      'invalid roster fields: yaml: unmarshal errors:\n  line 3: mapping key "name" already defined at line 1',
    );
  },
);

skillTest("negative: every pair of equal keys is reported", async () => {
  await refuses(
    frontmatter("name: a\nname: b\nname: c\ndescription: d"),
    'invalid roster fields: yaml: unmarshal errors:\n  line 2: mapping key "name" already defined at line 1\n  line 3: mapping key "name" already defined at line 1\n  line 3: mapping key "name" already defined at line 2',
  );
});

skillTest(
  "negative: a collection where a string belongs is an unmarshal error",
  async () => {
    await refuses(
      frontmatter("name: [a]\ndescription: d"),
      "invalid roster fields: yaml: unmarshal errors:\n  line 1: cannot unmarshal !!seq into string",
    );
    await refuses(
      frontmatter("name: {x: 1}\ndescription: d"),
      "invalid roster fields: yaml: unmarshal errors:\n  line 1: cannot unmarshal !!map into string",
    );
    await refuses(
      frontmatter("name: a\nx: 1\ndescription:\n  - a"),
      "invalid roster fields: yaml: unmarshal errors:\n  line 4: cannot unmarshal !!seq into string",
    );
    await refuses(
      frontmatter("name:\n  x: 1\ndescription: d"),
      "invalid roster fields: yaml: unmarshal errors:\n  line 2: cannot unmarshal !!map into string",
    );
    await refuses(
      frontmatter("name: !foo [a]\ndescription: d"),
      "invalid roster fields: yaml: unmarshal errors:\n  line 1: cannot unmarshal !foo `` into string",
    );
    await refuses(
      frontmatter("m: &m {x: 1}\nname: *m\ndescription: d"),
      "invalid roster fields: yaml: unmarshal errors:\n  line 1: cannot unmarshal !!map into string",
    );
    await refuses(
      frontmatter("? [a]\n: b\nname: a\ndescription: d"),
      "invalid roster fields: yaml: unmarshal errors:\n  line 1: cannot unmarshal !!seq into string",
    );
  },
);

skillTest(
  "negative: a duplicate key inside a collection value is reported before its type",
  async () => {
    await refuses(
      frontmatter("name: {x: 1, x: 2}\ndescription: d"),
      'invalid roster fields: yaml: unmarshal errors:\n  line 1: mapping key "x" already defined at line 1',
    );
  },
);

skillTest(
  "negative: an explicit tag that does not fit its value is refused",
  async () => {
    await refuses(
      frontmatter("name: !!int abc\ndescription: d"),
      "invalid roster fields: yaml: cannot decode !!str `abc` as a !!int",
    );
    await refuses(
      frontmatter("name: a\ndescription: !!float xyz"),
      "invalid roster fields: yaml: cannot decode !!str `xyz` as a !!float",
    );
    await refuses(
      frontmatter("name: !!bool maybe\ndescription: d"),
      "invalid roster fields: yaml: cannot decode !!str `maybe` as a !!bool",
    );
    await refuses(
      frontmatter("name: !!null x\ndescription: d"),
      "invalid roster fields: yaml: cannot decode !!str `x` as a !!null",
    );
    await refuses(
      frontmatter("name: !!timestamp x\ndescription: d"),
      "invalid roster fields: yaml: cannot decode !!str `x` as a !!timestamp",
    );
    await refuses(
      frontmatter("!!int x: y\nname: a\ndescription: d"),
      "invalid roster fields: yaml: cannot decode !!str `x` as a !!int",
    );
  },
);

skillTest(
  "negative: a binary value must be valid base64, and any binary value is not a string",
  async () => {
    await refuses(
      frontmatter("name: !!binary '!!!'\ndescription: d"),
      "invalid roster fields: yaml: !!binary value contains invalid base64 data",
    );
    await refuses(frontmatter("name: !!binary YQ==\ndescription: d"), strings);
  },
);

skillTest(
  "negative: an alias whose anchor is the value itself is refused",
  async () => {
    await refuses(
      frontmatter("&a {<<: *a, name: x}"),
      "invalid roster fields: yaml: anchor 'a' value contains itself",
    );
  },
);

skillTest(
  "negative: two keys that decode to one field are refused",
  async () => {
    await refuses(
      frontmatter("&n name: a\ndescription: d\n*n : b"),
      "invalid roster fields: yaml: unmarshal errors:\n  line 3: field name already set in type trigger.RosterEntry",
    );
  },
);

skillTest("negative: name and description must be string scalars", async () => {
  await refuses(frontmatter("name: 123\ndescription: d"), strings);
  await refuses(frontmatter("name: true\ndescription: d"), strings);
  await refuses(frontmatter("name: a\ndescription: null"), strings);
  await refuses(frontmatter("name: a\ndescription:"), strings);
  await refuses(frontmatter("name: 1_000\ndescription: d"), strings);
  await refuses(frontmatter("name: 2024-01-01\ndescription: d"), strings);
  await refuses(frontmatter("name: <<\ndescription: d"), strings);
  await refuses(frontmatter("name: ! 123\ndescription: d"), strings);
  await refuses(frontmatter("name: !custom a\ndescription: d"), strings);
  await refuses(frontmatter("name: !!int 5\ndescription: d"), strings);
});

skillTest("negative: an alias value is not a string scalar", async () => {
  await refuses(frontmatter("name: a\nx: &x hello\ndescription: *x"), strings);
  await refuses(frontmatter("name: &n a\ndescription: *n"), strings);
});

skillTest(
  "negative: the type check names only name and description",
  async () => {
    await readsAs(
      frontmatter("name: a\ndescription: d\nversion: 1\nok: true"),
      {
        name: "a",
        description: "d",
      },
    );
  },
);

skillTest("negative: a blank name or description is refused", async () => {
  await refuses(frontmatter('name: "   "\ndescription: d'), identity);
  await refuses(frontmatter('name: a\ndescription: ""'), identity);
  await refuses(frontmatter('name: a\ndescription: "   "'), identity);
  await refuses(
    frontmatter('name: "\\u00a0\\u2003"\ndescription: d'),
    identity,
  );
  await refuses(frontmatter("description: d"), identity);
  await refuses(frontmatter("{}"), identity);
  await refuses(frontmatter("name: !!str\ndescription: d"), identity);
});

// oracle: TestTriggerPreflightBoundaries (duplicate-name)
test("negative: a repeated name is refused at the second skill", async () => {
  await assert.rejects(
    withSkills({ one: entry("same"), two: entry("same") }, (root) =>
      readRoster(root),
    ),
    { message: `skills/two/SKILL.md: ${identity}` },
  );
});

test("a name and the same name with a trailing space are distinct", async () => {
  const roster = await withSkills(
    { one: entry("a"), two: entry('"a "') },
    (root) => readRoster(root),
  );
  assert.deepEqual(
    roster.map((skill) => skill.name),
    ["a", "a "],
  );
});

skillTest(
  "merge keys fill fields that are not written explicitly",
  async () => {
    await readsAs(frontmatter("<<: {name: a}\ndescription: d"), {
      name: "a",
      description: "d",
    });
    await readsAs(frontmatter("<<: {name: 123}\ndescription: d"), {
      name: "123",
      description: "d",
    });
    await readsAs(frontmatter("base: &b {name: a, description: dd}\n<<: *b"), {
      name: "a",
      description: "dd",
    });
    await readsAs(
      frontmatter(
        "a: &a {name: a}\nb: &b {name: b, description: bd}\n<<: [*a, *b]",
      ),
      { name: "a", description: "bd" },
    );
    await readsAs(
      frontmatter("x: &x {description: xd}\ny: &y {<<: *x, name: yn}\n<<: *y"),
      { name: "yn", description: "xd" },
    );
    await readsAs(
      frontmatter(
        "a: &a {name: a1}\n<<: [*a, {description: dd}]\ndescription: d2",
      ),
      { name: "a1", description: "d2" },
    );
    await readsAs(frontmatter("!!merge <<: {name: a}\ndescription: d"), {
      name: "a",
      description: "d",
    });
  },
);

skillTest(
  "negative: an explicit key wins over a merged one, wherever the merge sits",
  async () => {
    await readsAs(
      frontmatter("name: x\n<<: {name: a, description: dd}\ndescription: d"),
      { name: "x", description: "d" },
    );
    await readsAs(frontmatter("<<: {name: m}\nname: x\ndescription: d"), {
      name: "x",
      description: "d",
    });
    await readsAs(
      frontmatter("name: x\n<<: {description: m}\ndescription: d"),
      {
        name: "x",
        description: "d",
      },
    );
  },
);

skillTest("negative: a second merge key is a duplicate key", async () => {
  await refuses(
    frontmatter("<<: {name: m1}\n<<: {description: m2}\nname: n"),
    'invalid roster fields: yaml: unmarshal errors:\n  line 2: mapping key "<<" already defined at line 1',
  );
});

skillTest(
  "negative: a merged value that an explicit key shadows is never decoded",
  async () => {
    await readsAs(
      frontmatter("a: &a {name: !!int bad}\nname: x\ndescription: d\n<<: *a"),
      { name: "x", description: "d" },
    );
    await readsAs(
      frontmatter("name: a\ndescription: d\n<<: {extra: !!int bad}"),
      {
        name: "a",
        description: "d",
      },
    );
  },
);

skillTest(
  "a merged value is taken as written, since the string check sees only the literal keys",
  async () => {
    await readsAs(frontmatter("<<: {name: !!binary YQ==}\ndescription: d"), {
      name: "a",
      description: "d",
    });
  },
);

skillTest("negative: a merged value that is decoded must decode", async () => {
  await refuses(
    frontmatter("<<: {name: !!int bad}\ndescription: d"),
    "invalid roster fields: yaml: cannot decode !!str `bad` as a !!int",
  );
  await refuses(
    frontmatter("<<: {name: a, name: b}\ndescription: d"),
    'invalid roster fields: yaml: unmarshal errors:\n  line 1: mapping key "name" already defined at line 1',
  );
});

skillTest(
  "negative: a merge value must be a mapping or a sequence of mappings",
  async () => {
    const bad = `invalid roster fields: ${merge}`;
    await refuses(frontmatter("<<: 5\nname: a\ndescription: d"), bad);
    await refuses(frontmatter("<<:\nname: a\ndescription: d"), bad);
    await refuses(frontmatter("<<: [1]\nname: a\ndescription: d"), bad);
    await refuses(frontmatter("s: &s 5\n<<: *s\nname: a\ndescription: d"), bad);
    await refuses(
      frontmatter("s: &s [1]\n<<: *s\nname: a\ndescription: d"),
      bad,
    );
  },
);

skillTest("a quoted << is an ordinary key", async () => {
  await refuses(frontmatter('"<<": {name: a}\ndescription: d'), identity);
});

skillTest(
  "negative: an explicit empty name is not replaced by a merged one",
  async () => {
    await refuses(frontmatter("name:\n<<: {name: a}\ndescription: d"), strings);
  },
);

skillTest(
  "negative: a merged null leaves the field empty, not the text of the null",
  async () => {
    await refuses(frontmatter("<<: {name: ~, description: d}"), identity);
    await refuses(frontmatter("<<: {name: , description: d}"), identity);
  },
);

test("negative: a skill directory without SKILL.md names the missing file", async () => {
  await assert.rejects(
    withSkills({ x: { missing: true } }, (root) => readRoster(root)),
    (thrown: unknown) => {
      assert.ok(thrown instanceof Error);
      assert.ok(
        thrown.message.startsWith(`${rel}: `),
        `unexpected message ${thrown.message}`,
      );
      return true;
    },
  );
});

test("negative: a SKILL.md that is a directory is not a regular file", async () => {
  await assert.rejects(
    withSkills({ x: { directory: true } }, (root) => readRoster(root)),
    { message: `${rel}: not a regular file` },
  );
});

test("negative: a SKILL.md over the input limit is refused without a prefix", async () => {
  await assert.rejects(
    withSkills({ x: entry("a") }, async (root, dir) => {
      await truncate(
        path.join(dir, "skills", "x", "SKILL.md"),
        2 * 1024 * 1024 + 1,
      );
      return readRoster(root);
    }),
    { message: `${rel} exceeds trigger input limit` },
  );
});

test("a repository without a skills directory fails with the listing error", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "agentics-trigger-roster-"));
  try {
    const root = await openRoot(dir);
    try {
      await assert.rejects(readRoster(root), (thrown: unknown) => {
        assert.ok(thrown instanceof Error);
        assert.ok(!thrown.message.includes("SKILL.md"));
        return true;
      });
    } finally {
      await root.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test(
  "negative: a dangling link in skills fails the whole roster",
  { skip: posixOnly },
  async () => {
    await withSkills({ a: entry("a") }, async (root, dir) => {
      await symlink("missing", path.join(dir, "skills", "dangling"));
      await assert.rejects(readRoster(root), {
        message: "statat skills/dangling: no such file or directory",
      });
    });
  },
);

test(
  "a link to a skill directory is listed under the link's name",
  { skip: posixOnly },
  async () => {
    const roster = await withSkills(
      { real: entry("real") },
      async (root, dir) => {
        await mkdir(path.join(dir, "other"));
        await writeFile(path.join(dir, "other", "SKILL.md"), entry("linked"));
        await symlink("../other", path.join(dir, "skills", "alias"));
        return readRoster(root);
      },
    );
    assert.deepEqual(roster, [
      { name: "linked", description: "d" },
      { name: "real", description: "d" },
    ]);
  },
);

/** Delegates to `root` and counts listings and opens by slash-separated path. */
function countingRoot(root: Root): {
  root: Root;
  readDirs: string[];
  opens: Map<string, number>;
} {
  const readDirs: string[] = [];
  const opens = new Map<string, number>();
  const slash = (name: string) => name.replaceAll("\\", "/");
  return {
    readDirs,
    opens,
    root: {
      open: (name, flags) => {
        const key = slash(name);
        opens.set(key, (opens.get(key) ?? 0) + 1);
        return root.open(name, flags);
      },
      lstat: (name) => root.lstat(name),
      stat: (name) => root.stat(name),
      readDir: (name, options) => {
        readDirs.push(slash(name));
        return root.readDir(name, options);
      },
      readlink: (name) => root.readlink(name),
      close: () => root.close(),
    },
  };
}

const notUtf8Body = Buffer.concat([
  Buffer.from("---\nname: bee\ndescription: B\n---\n"),
  Buffer.from([0xff, 0xfe, 0x80]),
]);

test("captureRoster returns path, exact bytes and entry in directory order", async () => {
  const aBytes = Buffer.from(entry("ay", "A"));
  await withSkills({ b: notUtf8Body, a: aBytes }, async (root) => {
    const captured = await captureRoster(root);
    const roster = await readRoster(root);
    assert.deepEqual(
      captured.map((skill) => skill.path),
      ["skills/a/SKILL.md", "skills/b/SKILL.md"],
    );
    assert.ok(captured[0]!.bytes.equals(aBytes));
    assert.ok(captured[1]!.bytes.equals(notUtf8Body));
    assert.deepEqual(
      captured.map((skill) => skill.entry),
      roster,
    );
    assert.deepEqual(roster, [
      { name: "ay", description: "A" },
      { name: "bee", description: "B" },
    ]);
  });
});

test("captureRoster lists skills once and opens each SKILL.md once", async () => {
  await withSkills({ b: entry("bee"), a: entry("ay") }, async (root) => {
    const counted = countingRoot(root);
    await captureRoster(counted.root);
    assert.deepEqual(counted.readDirs, ["skills"]);
    assert.deepEqual(
      [...counted.opens.entries()]
        .filter(([name]) => name.endsWith("SKILL.md"))
        .sort(([a], [b]) => (a < b ? -1 : 1)),
      [
        ["skills/a/SKILL.md", 1],
        ["skills/b/SKILL.md", 1],
      ],
    );
  });
});

test("captureRoster skips a regular file under skills", async () => {
  const captured = await withSkills({ a: entry("ay") }, async (root, dir) => {
    await writeFile(path.join(dir, "skills", "README.md"), "# skills\n");
    return captureRoster(root);
  });
  assert.deepEqual(
    captured.map((skill) => skill.path),
    ["skills/a/SKILL.md"],
  );
});

test("negative: captureRoster refuses a skill without a name", async () => {
  await assert.rejects(
    withSkills({ x: frontmatter("description: d") }, (root) =>
      captureRoster(root),
    ),
    { message: `skills/x/SKILL.md: ${identity}` },
  );
});

test("rosterEntryFields writes name then description", () => {
  assert.equal(
    marshal(rosterEntryFields({ name: "b", description: "a" })),
    '{"name":"b","description":"a"}',
  );
  assert.equal(
    marshal(rosterEntryFields({ name: "n", description: "x < y & z" })),
    '{"name":"n","description":"x \\u003c y \\u0026 z"}',
  );
});
