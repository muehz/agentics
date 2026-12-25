import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import { basename, dirname, join, sep } from "node:path";
import { after, test } from "node:test";
import { compareObservations, type Observation } from "./diff.ts";
import { snapshotLimits, type SnapshotLimits } from "./snapshot-contract.ts";
import {
  buildSnapshotHelper,
  darwinToolchain,
  disposeSnapshotHelper,
  snapshotDarwin,
  snapshotHelper,
  snapshotRequest,
  type SnapshotHelper,
} from "./snapshot-darwin.ts";
import { snapshotTree } from "./snapshot.ts";
import { snapshotSkip } from "./testing/snapshot.ts";
import { canonicalTmpdir } from "./testing/tmp.ts";

const skip = process.platform === "darwin" ? snapshotSkip : "macOS only";

function scratch(t: { after(fn: () => void): void }, prefix = "snap-mac-") {
  const dir = fs.mkdtempSync(join(canonicalTmpdir(), prefix));
  t.after(() => {
    // Restore access first so a mode-000 fixture cannot block removal.
    spawnSync("/bin/chmod", ["-R", "u+rwx", dir]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}
const limits = (patch: Partial<SnapshotLimits>): SnapshotLimits => ({
  ...snapshotLimits,
  ...patch,
});
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let hooked: SnapshotHelper | undefined;
/** The pause-point build; never used for a comparison. */
function hookHelper(): SnapshotHelper {
  if (!hooked) {
    hooked = buildSnapshotHelper({ hooks: true });
    process.once("exit", () => hooked?.dispose());
  }
  return hooked;
}

/** Block in open(2) of a FIFO until a reader appears, then write a receipt. */
async function blockedWriter(fifo: string, receipt: string) {
  const child = spawn(
    process.execPath,
    [
      "-e",
      `process.stdout.write('ready\\n');
       require('node:fs').closeSync(require('node:fs').openSync(process.argv[1], 'w'));
       require('node:fs').writeFileSync(process.argv[2], 'released');`,
      fifo,
      receipt,
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.stdout.once("data", () => resolve());
  });
  await sleep(300); // let the child reach the blocking open
  return {
    released: () => fs.existsSync(receipt),
    finish() {
      // Killing is enough: the FIFO may have moved, and the control test releases it itself.
      child.kill("SIGKILL");
    },
  };
}

/** Control: a deliberate reader open releases the writer, proving it was still waiting. */
async function controlOpen(
  fifo: string,
  writer: { released(): boolean },
): Promise<void> {
  fs.closeSync(
    fs.openSync(fifo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK),
  );
  for (let i = 0; i < 40 && !writer.released(); i++) await sleep(50);
  assert.equal(writer.released(), true, "control: the writer was not waiting");
}

type Operation =
  | ["rm", string]
  | ["rename", string, string]
  | ["symlink", string, string]
  | ["write", string, string];

/** Run a snapshot while another process changes the tree at one named pause point. */
async function race(
  t: { after(fn: () => void): void },
  root: string,
  point: string,
  name: string,
  operations: Operation[],
  options: {
    deadline?: number;
    limits?: SnapshotLimits;
    cloneParent?: string;
  } = {},
) {
  const control = join(scratch(t, "snap-ctl-"), "control");
  const replacer = spawn(
    process.execPath,
    [
      "-e",
      `const fs = require('node:fs');
       const [control, operations] = [process.argv[1], JSON.parse(process.argv[2])];
       const resolve = (path) => path.replace('$CLONE', () => fs.readFileSync(control + '.reached', 'utf8').split('\\n')[1] ?? '');
       const started = Date.now();
       (function poll() {
         if (fs.existsSync(control + '.reached')) {
           for (const [op, a, b] of operations) {
             if (op === 'rm') fs.rmSync(resolve(a), { recursive: true, force: true });
             else if (op === 'rename') fs.renameSync(resolve(a), resolve(b));
             else if (op === 'symlink') fs.symlinkSync(resolve(a), resolve(b));
             else if (op === 'write') fs.writeFileSync(resolve(a), b);
           }
           fs.writeFileSync(control + '.go', '');
         } else if (Date.now() - started > 20000) process.exit(3);
         else setTimeout(poll, 2);
       })();`,
      control,
      JSON.stringify(operations),
    ],
    { stdio: "ignore" },
  );
  const exited = new Promise<number | null>((resolve) =>
    replacer.once("exit", resolve),
  );
  let result: { files?: ReturnType<typeof snapshotDarwin>; error?: Error } = {};
  const started = Date.now();
  try {
    result.files = snapshotDarwin(root, [], {
      helper: hookHelper(),
      env: { AGENTICS_SNAPSHOT_HOOK: `${point}:${name}:${control}` },
      ...options,
    });
  } catch (error) {
    result.error = error as Error;
  }
  const elapsed = Date.now() - started;
  assert.equal(await exited, 0, "replacer ran");
  return { ...result, elapsed, reached: fs.existsSync(`${control}.reached`) };
}

/** A canonical tree with a file outside it that no snapshot may read. */
function withOutside(t: { after(fn: () => void): void }) {
  const base = scratch(t);
  const root = join(base, "tree");
  const outside = join(base, "outside");
  fs.mkdirSync(root);
  fs.mkdirSync(outside);
  fs.writeFileSync(join(outside, "secret"), "OUTSIDE-SECRET");
  return { base, root, outside };
}

test(
  "ordinary files keep every byte, empty files and hostile names",
  { skip },
  (t) => {
    const root = scratch(t);
    const everyByte = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
    fs.writeFileSync(join(root, "bytes"), everyByte);
    fs.writeFileSync(join(root, "empty"), "");
    const names = [
      "space name",
      'quote"and\\slash',
      "line\nbreak",
      "tab\there",
      "naïve-ü-日本語-😀",
    ];
    for (const name of names) fs.writeFileSync(join(root, name), name);
    // Sizes around the helper's read chunk catch an encoding carry error.
    for (const size of [1, 2, 3, 49151, 49152, 49153, 98304, 150001]) {
      fs.writeFileSync(
        join(root, `size-${size}`),
        Buffer.alloc(size, size % 251),
      );
    }
    const files = snapshotTree(root);
    assert.deepEqual(files.get("bytes")?.bytes, everyByte);
    assert.equal(files.get("empty")?.bytes.length, 0);
    assert.equal(files.get("empty")?.kind, "file");
    for (const name of names)
      assert.equal(files.get(name)?.bytes.toString(), name);
    for (const size of [1, 2, 3, 49151, 49152, 49153, 98304, 150001])
      assert.deepEqual(
        files.get(`size-${size}`)?.bytes,
        Buffer.alloc(size, size % 251),
        `size ${size}`,
      );
    assert.equal(files.size, 2 + names.length + 8);
  },
);

test(
  "link metadata keeps the stored target text and never follows it",
  { skip },
  (t) => {
    const { root, outside } = withOutside(t);
    fs.symlinkSync(join(outside, "secret"), join(root, "absolute"));
    fs.symlinkSync("../outside/secret", join(root, "relative"));
    fs.symlinkSync("missing", join(root, "dangling"));
    fs.symlinkSync(outside, join(root, "dir-link"));
    const files = snapshotTree(root);
    for (const [name, target] of [
      ["absolute", join(outside, "secret")],
      ["relative", "../outside/secret"],
      ["dangling", "missing"],
      ["dir-link", outside],
    ] as const) {
      assert.equal(files.get(name)?.kind, "symlink", name);
      assert.equal(files.get(name)?.bytes.toString(), target);
    }
    assert.equal(files.size, 4);
    assert.ok(
      ![...files.values()].some((v) => v.bytes.includes("OUTSIDE-SECRET")),
    );
  },
);

test(
  "a regular file whose bytes spell a link is a different entry kind",
  { skip },
  (t) => {
    const link = scratch(t),
      file = scratch(t);
    fs.symlinkSync("target.txt", join(link, "entry"));
    fs.writeFileSync(join(file, "entry"), "symlink -> target.txt");
    const a = snapshotTree(link),
      b = snapshotTree(file);
    assert.deepEqual(a.get("entry"), {
      kind: "symlink",
      bytes: Buffer.from("target.txt"),
    });
    assert.deepEqual(b.get("entry"), {
      kind: "file",
      bytes: Buffer.from("symlink -> target.txt"),
    });
    const side = (files: typeof a): Observation => ({
      exitCode: 0,
      stdout: Buffer.alloc(0),
      stderr: Buffer.alloc(0),
      files,
    });
    assert.ok(
      compareObservations(side(a), side(b)).some((line) =>
        /entry kind left=symlink right=file/.test(line),
      ),
    );
    assert.deepEqual(
      compareObservations(side(a), side(snapshotTree(link))),
      [],
    );
  },
);

test(
  "only the root .git entry and explicit exclusions are omitted",
  { skip },
  (t) => {
    const root = scratch(t);
    for (const dir of [".git", "nested/.git", "nested/skip", "keep"])
      fs.mkdirSync(join(root, dir), { recursive: true });
    for (const file of [
      ".git/index",
      "nested/.git/config",
      "nested/skip/a",
      "keep/b",
    ])
      fs.writeFileSync(join(root, file), file);
    assert.deepEqual([...snapshotTree(root).keys()].sort(), [
      "keep/b",
      "nested/.git/config",
      "nested/skip/a",
    ]);
    assert.deepEqual(
      [
        ...snapshotTree(root, { exclude: ["nested/skip", "keep"] }).keys(),
      ].sort(),
      ["nested/.git/config"],
    );
  },
);

test(
  "a test-owned FIFO is omitted and never opened",
  { skip, timeout: 30000 },
  async (t) => {
    const root = scratch(t),
      elsewhere = scratch(t);
    const fifo = join(root, "pipe");
    assert.equal(spawnSync("/usr/bin/mkfifo", [fifo]).status, 0);
    fs.writeFileSync(join(root, "plain"), "data");
    const receipt = join(elsewhere, "receipt");
    const writer = await blockedWriter(fifo, receipt);
    t.after(() => writer.finish());
    assert.equal(
      writer.released(),
      false,
      "writer is blocked before the snapshot",
    );
    const files = snapshotTree(root);
    await sleep(300);
    assert.equal(writer.released(), false, "snapshot opened the FIFO");
    assert.equal(files.has("pipe"), false, "FIFOs are omitted, as on Linux");
    assert.equal(files.get("plain")?.bytes.toString(), "data");
    // Control: a plain non-blocking read-open is visible to the writer, so the
    // probe above would have noticed an open by the snapshot.
    fs.closeSync(
      fs.openSync(fifo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK),
    );
    for (let i = 0; i < 40 && !writer.released(); i++) await sleep(50);
    assert.equal(writer.released(), true, "control open was not observable");
  },
);

test(
  "sockets are omitted without a connection",
  { skip, timeout: 15000 },
  async (t) => {
    const root = fs.mkdtempSync(join(canonicalTmpdir(), "sk-"));
    // A socket path must fit sockaddr_un (104 bytes on macOS).
    if (join(root, "s").length >= 100)
      return t.skip("temporary path too long for a socket");
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    let connections = 0;
    const server = net.createServer(() => {
      connections++;
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(join(root, "s"), resolve);
      });
    } catch (error) {
      // Some hosts deny local socket creation; that is a fixture limit, not a result.
      if (
        ["EPERM", "EACCES"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        )
      )
        return t.skip("local socket creation denied");
      throw error;
    }
    t.after(() => server.close());
    const files = snapshotTree(root);
    await sleep(200);
    assert.equal(connections, 0);
    assert.equal(files.has("s"), false, "sockets are omitted, as on Linux");
  },
);

test("entry, depth and byte limits fail at the first excess", { skip }, (t) => {
  const root = scratch(t);
  fs.mkdirSync(join(root, "a/b"), { recursive: true });
  fs.writeFileSync(join(root, "a/b/f"), "12345");
  fs.writeFileSync(join(root, "g"), "123");
  const run = (patch: Partial<SnapshotLimits>) =>
    snapshotDarwin(root, [], { limits: limits(patch) });
  // Four entries are counted: a, a/b, a/b/f and g.
  assert.equal(run({ entries: 4 }).size, 2);
  assert.throws(() => run({ entries: 3 }), /^Error: SNAPSHOT_ENTRY_LIMIT:/);
  // The deepest directory (a/b) sits at depth two.
  assert.equal(run({ depth: 2 }).size, 2);
  assert.throws(() => run({ depth: 1 }), /^Error: SNAPSHOT_DEPTH_LIMIT:/);
  assert.equal(run({ fileBytes: 5 }).size, 2);
  assert.throws(() => run({ fileBytes: 4 }), /^Error: SNAPSHOT_FILE_LIMIT:/);
  assert.equal(run({ totalBytes: 8 }).size, 2);
  assert.throws(() => run({ totalBytes: 7 }), /^Error: SNAPSHOT_BYTE_LIMIT:/);
});

test(
  "file size is checked before opening and link text counts toward the total",
  { skip },
  (t) => {
    const root = scratch(t);
    const fd = fs.openSync(join(root, "sparse"), "w");
    fs.ftruncateSync(fd, 10);
    fs.closeSync(fd);
    assert.throws(
      () => snapshotDarwin(root, [], { limits: limits({ fileBytes: 9 }) }),
      /^Error: SNAPSHOT_FILE_LIMIT:/,
    );
    // The total limit also counts link text.
    fs.rmSync(join(root, "sparse"));
    fs.symlinkSync("x".repeat(50), join(root, "link"));
    assert.throws(
      () => snapshotDarwin(root, [], { limits: limits({ totalBytes: 49 }) }),
      /^Error: SNAPSHOT_BYTE_LIMIT:/,
    );
  },
);

test(
  "filesystem failures are native errors, never partial evidence",
  { skip },
  (t) => {
    const root = scratch(t);
    fs.writeFileSync(join(root, "a"), "a");
    fs.writeFileSync(join(root, "locked"), "secret");
    fs.chmodSync(join(root, "locked"), 0);
    assert.throws(
      () => snapshotTree(root),
      /^Error: SNAPSHOT_NATIVE: .*\(EACCES\)/,
    );
    fs.chmodSync(join(root, "locked"), 0o600);
    fs.mkdirSync(join(root, "closed"));
    fs.chmodSync(join(root, "closed"), 0);
    assert.throws(
      () => snapshotTree(root),
      /^Error: SNAPSHOT_NATIVE: .*\(EACCES\)/,
    );
    assert.throws(
      () => snapshotTree(join(root, "absent")),
      /^Error: SNAPSHOT_NATIVE: .*\(ENOENT\)/,
    );
  },
);

test("root links and linked ancestors are refused", { skip }, (t) => {
  const { base, root, outside } = withOutside(t);
  fs.writeFileSync(join(root, "file"), "x");
  fs.symlinkSync(root, join(base, "root-link"));
  fs.symlinkSync(base, join(outside, "base-link"));
  for (const path of [
    join(base, "root-link"),
    join(outside, "base-link", "tree"),
  ])
    assert.throws(() => snapshotTree(path), /^Error: SNAPSHOT_ANCESTOR:/, path);
  assert.equal(snapshotTree(root).get("file")?.bytes.toString(), "x");
  // A regular file is not a directory either.
  assert.throws(
    () => snapshotTree(join(root, "file")),
    /^Error: SNAPSHOT_ANCESTOR:/,
  );
});

test(
  "a link swapped in for a file at capture time is refused, not followed",
  { skip, timeout: 60000 },
  async (t) => {
    const { root, outside } = withOutside(t);
    // The outside file matches the victim in size and time, so only the type of
    // what was captured can reject it.
    fs.writeFileSync(join(root, "victim"), "original");
    fs.writeFileSync(join(outside, "secret"), "SECRET!!");
    for (const file of [join(root, "victim"), join(outside, "secret")])
      fs.utimesSync(file, 1_700_000_000, 1_700_000_000);
    const result = await race(t, root, "open-file", "victim", [
      ["rm", join(root, "victim")],
      ["symlink", join(outside, "secret"), join(root, "victim")],
    ]);
    assert.ok(result.reached);
    assert.equal(result.files, undefined, "no evidence is returned");
    assert.match(result.error?.message ?? "", /^SNAPSHOT_IDENTITY:/);
  },
);

test(
  "a link with the victim's own size and time is still rejected by type",
  { skip, timeout: 60000 },
  async (t) => {
    const { base, root } = withOutside(t);
    fs.writeFileSync(join(root, "victim"), "original"); // 8 bytes
    fs.utimesSync(join(root, "victim"), 1_700_000_000, 1_700_000_000);
    // A link's size is the length of its target text, so this one is 8 bytes too.
    const decoy = join(base, "decoy");
    fs.symlinkSync("12345678", decoy);
    fs.lutimesSync(decoy, 1_700_000_000, 1_700_000_000);
    const result = await race(t, root, "open-file", "victim", [
      ["rm", join(root, "victim")],
      ["rename", decoy, join(root, "victim")],
    ]);
    assert.ok(result.reached);
    assert.equal(result.files, undefined);
    assert.match(result.error?.message ?? "", /^SNAPSHOT_IDENTITY:/);
  },
);

// The clone directory is trusted scratch: only the source tree is defended against
// mutators. These tests pause the helper between checking a clone and opening it
// and have a separate process of the same user tamper with the clone anyway. The
// guarantee they hold the helper to is the narrower one stated in the README: it
// returns no data from anything but the clone it checked, and it never hangs. They
// do not claim the tampering is invisible to a FIFO's other end.
test(
  "a clone replaced by another file before it is opened yields no data",
  { skip, timeout: 60000 },
  async (t) => {
    const { root } = withOutside(t);
    fs.writeFileSync(join(root, "victim"), "original");
    const result = await race(t, root, "clone-open", "victim", [
      ["rm", "$CLONE/c1"],
      ["write", "$CLONE/c1", "tampered"],
    ]);
    assert.ok(result.reached);
    assert.equal(result.files, undefined, "the replacement was returned");
    assert.match(result.error?.message ?? "", /^SNAPSHOT_IDENTITY:/);
  },
);

test(
  "a clone replaced by a link before it is opened is refused, not followed",
  { skip, timeout: 60000 },
  async (t) => {
    const { root, outside } = withOutside(t);
    fs.writeFileSync(join(root, "victim"), "original");
    const result = await race(t, root, "clone-open", "victim", [
      ["rm", "$CLONE/c1"],
      ["symlink", join(outside, "secret"), "$CLONE/c1"],
    ]);
    assert.ok(result.reached);
    assert.equal(result.files, undefined);
    assert.match(result.error?.message ?? "", /^SNAPSHOT_IDENTITY:/);
  },
);

test(
  "a clone replaced by a FIFO before it is opened fails without hanging or returning data",
  { skip, timeout: 60000 },
  async (t) => {
    const { base, root } = withOutside(t);
    fs.writeFileSync(join(root, "victim"), "original");
    // No writer exists, so a blocking open would wait until the deadline.
    const fifo = join(base, "pipe");
    assert.equal(spawnSync("/usr/bin/mkfifo", [fifo]).status, 0);
    const result = await race(
      t,
      root,
      "clone-open",
      "victim",
      [
        ["rm", "$CLONE/c1"],
        ["rename", fifo, "$CLONE/c1"],
      ],
      { deadline: Date.now() + 8000 },
    );
    assert.ok(result.reached);
    assert.equal(result.files, undefined);
    assert.match(result.error?.message ?? "", /^SNAPSHOT_IDENTITY:/);
  },
);

test(
  "a link swapped in for a directory at open time is refused",
  { skip, timeout: 60000 },
  async (t) => {
    const { root, outside } = withOutside(t);
    fs.mkdirSync(join(root, "dir"));
    fs.writeFileSync(join(root, "dir", "inside"), "inside");
    const result = await race(t, root, "classified", "dir", [
      ["rm", join(root, "dir")],
      ["symlink", outside, join(root, "dir")],
    ]);
    assert.ok(result.reached);
    assert.equal(result.files, undefined);
    assert.match(
      result.error?.message ?? "",
      /^SNAPSHOT_IDENTITY: .*\((ELOOP|ENOTDIR)\)/,
    );
  },
);

test(
  "an ancestor replaced by a link while the root opens is refused",
  { skip, timeout: 60000 },
  async (t) => {
    const { base, outside } = withOutside(t);
    const parent = join(base, "parent");
    const root = join(parent, "child");
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(join(root, "file"), "real");
    fs.writeFileSync(join(outside, "file"), "OUTSIDE-SECRET");
    for (const swapped of [
      { name: "parent", from: parent, to: outside },
      { name: "child", from: root, to: outside },
    ]) {
      const result = await race(t, root, "root-component", swapped.name, [
        ["rename", swapped.from, `${swapped.from}.moved`],
        ["symlink", swapped.to, swapped.from],
      ]);
      assert.ok(result.reached, swapped.name);
      assert.equal(result.files, undefined, swapped.name);
      assert.match(
        result.error?.message ?? "",
        /^SNAPSHOT_ANCESTOR: .*\(ENOTDIR\)/,
      );
      fs.rmSync(swapped.from);
      fs.renameSync(`${swapped.from}.moved`, swapped.from);
    }
  },
);

test(
  "a file that changes after classification is rejected, not captured",
  { skip, timeout: 60000 },
  async (t) => {
    const { root } = withOutside(t);
    fs.writeFileSync(join(root, "growing"), "123");
    const result = await race(
      t,
      root,
      "open-file",
      "growing",
      [["write", join(root, "growing"), "123456789"]],
      { limits: limits({ fileBytes: 5 }) },
    );
    assert.equal(result.files, undefined);
    assert.match(result.error?.message ?? "", /^SNAPSHOT_IDENTITY:/);
  },
);

test(
  "an oversized file is rejected by size without being opened",
  { skip },
  (t) => {
    const root = scratch(t);
    fs.writeFileSync(join(root, "big"), "0123456789");
    fs.chmodSync(join(root, "big"), 0); // an open would report EACCES instead
    assert.throws(
      () => snapshotDarwin(root, [], { limits: limits({ fileBytes: 9 }) }),
      /^Error: SNAPSHOT_FILE_LIMIT:/,
    );
  },
);

test(
  "a different file swapped in at the same name fails identity",
  { skip, timeout: 60000 },
  async (t) => {
    const { root } = withOutside(t);
    fs.writeFileSync(join(root, "victim"), "original");
    fs.writeFileSync(join(root, "..", "replacement"), "replacement");
    const result = await race(t, root, "classified", "victim", [
      ["rename", join(root, "..", "replacement"), join(root, "victim")],
    ]);
    assert.equal(result.files, undefined);
    assert.match(result.error?.message ?? "", /^SNAPSHOT_IDENTITY:/);
  },
);

test(
  "a FIFO swapped in for a directory is never opened",
  { skip, timeout: 60000 },
  async (t) => {
    const { base, root } = withOutside(t);
    fs.mkdirSync(join(root, "dir"));
    const fifo = join(base, "pipe");
    assert.equal(spawnSync("/usr/bin/mkfifo", [fifo]).status, 0);
    const writer = await blockedWriter(fifo, join(base, "receipt"));
    t.after(() => writer.finish());
    const result = await race(t, root, "classified", "dir", [
      ["rm", join(root, "dir")],
      ["rename", fifo, join(root, "dir")],
    ]);
    await sleep(300);
    assert.equal(result.files, undefined);
    assert.match(
      result.error?.message ?? "",
      /^SNAPSHOT_IDENTITY: .*\(ENOTDIR\)/,
    );
    assert.equal(
      writer.released(),
      false,
      "the directory open touched the FIFO",
    );
    await controlOpen(join(root, "dir"), writer);
  },
);

test(
  "a FIFO swapped in for a classified file is never opened",
  { skip, timeout: 60000 },
  async (t) => {
    const { base, root } = withOutside(t);
    fs.writeFileSync(join(root, "victim"), "original");
    const fifo = join(base, "pipe");
    assert.equal(spawnSync("/usr/bin/mkfifo", [fifo]).status, 0);
    const writer = await blockedWriter(fifo, join(base, "receipt"));
    t.after(() => writer.finish());
    const result = await race(t, root, "open-file", "victim", [
      ["rm", join(root, "victim")],
      ["rename", fifo, join(root, "victim")],
    ]);
    await sleep(500);
    assert.ok(result.reached);
    assert.equal(result.files, undefined);
    assert.match(result.error?.message ?? "", /^SNAPSHOT_IDENTITY:/);
    // The target must see nothing: a reader open would have released the writer.
    assert.equal(writer.released(), false, "the swapped-in FIFO was opened");
    await controlOpen(join(root, "victim"), writer);
  },
);

test(
  "a directory swapped in for a classified file is rejected and its clone is removed",
  { skip, timeout: 60000 },
  async (t) => {
    const { root } = withOutside(t);
    fs.writeFileSync(join(root, "victim"), "original");
    fs.mkdirSync(join(root, "replacement"));
    fs.writeFileSync(join(root, "replacement", "inner"), "inner");
    const cloneParent = scratch(t, "snap-clones-");
    const result = await race(
      t,
      root,
      "open-file",
      "victim",
      [
        ["rm", join(root, "victim")],
        ["rename", join(root, "replacement"), join(root, "victim")],
      ],
      { cloneParent },
    );
    assert.equal(result.files, undefined);
    assert.match(result.error?.message ?? "", /^SNAPSHOT_IDENTITY:/);
    assert.deepEqual(fs.readdirSync(cloneParent), []);
  },
);

test(
  "clone directories are removed after success, failure and a stopped helper",
  { skip, timeout: 60000 },
  (t) => {
    const root = scratch(t);
    fs.writeFileSync(join(root, "a"), "a");
    const cloneParent = scratch(t, "snap-clones-");
    assert.equal(snapshotDarwin(root, [], { cloneParent }).size, 1);
    assert.throws(
      () =>
        snapshotDarwin(root, [], {
          cloneParent,
          limits: limits({ fileBytes: 0 }),
        }),
      /^Error: SNAPSHOT_FILE_LIMIT:/,
    );
    const control = join(scratch(t), "control");
    assert.throws(
      () =>
        snapshotDarwin(root, [], {
          cloneParent,
          helper: hookHelper(),
          deadline: Date.now() + 700,
          env: { AGENTICS_SNAPSHOT_HOOK: `open-file:a:${control}` },
        }),
      /^Error: SNAPSHOT_TIMEOUT:/,
    );
    assert.ok(fs.existsSync(`${control}.reached`));
    assert.throws(
      () => snapshotDarwin(join(root, "absent"), [], { cloneParent }),
      /^Error: SNAPSHOT_NATIVE:/,
    );
    assert.deepEqual(fs.readdirSync(cloneParent), []);
  },
);

test(
  "the volume is checked before the walk, even when no file would need a clone",
  { skip },
  (t) => {
    // An empty directory on the sealed system volume: nothing to clone, so only the
    // up-front check can refuse it.
    const empty = ["Receipts", "StartupItems", "PrelinkedKernels"]
      .map((name) => join("/System/Library", name))
      .find((dir) => {
        try {
          return fs.readdirSync(dir).length === 0;
        } catch {
          return false;
        }
      });
    if (!empty) return t.skip("no empty directory on the system volume");
    const cloneParent = scratch(t, "snap-clones-");
    assert.throws(
      () => snapshotDarwin(empty, [], { cloneParent }),
      /^Error: SNAPSHOT_CAPABILITY_UNAVAILABLE: .*\(EXDEV\)/,
    );
  },
);

test(
  "a tree on another volume is an unavailable capability, not a fallback",
  { skip },
  (t) => {
    // The sealed system volume is a different APFS volume from the temporary directory.
    const cloneParent = scratch(t, "snap-clones-");
    assert.throws(
      () => snapshotDarwin("/bin", [], { cloneParent }),
      /^Error: SNAPSHOT_CAPABILITY_UNAVAILABLE: .*\(EXDEV\)/,
    );
    assert.deepEqual(fs.readdirSync(cloneParent), []);
  },
);

test(
  "the deadline stops a stalled helper and leaves no process",
  { skip, timeout: 60000 },
  (t) => {
    const root = scratch(t);
    fs.writeFileSync(join(root, "slow"), "x");
    const helper = hookHelper();
    // Nothing ever releases this pause point, so only the deadline can end the helper.
    const control = join(scratch(t), "control");
    const started = Date.now();
    assert.throws(
      () =>
        snapshotDarwin(root, [], {
          helper,
          deadline: Date.now() + 1000,
          env: { AGENTICS_SNAPSHOT_HOOK: `classified:slow:${control}` },
        }),
      /^Error: SNAPSHOT_TIMEOUT:/,
    );
    assert.ok(
      fs.existsSync(`${control}.reached`),
      "the helper stalled as planned",
    );
    assert.ok(Date.now() - started < 5000, "the helper was stopped promptly");
    const pid = Number(
      fs.readFileSync(`${control}.reached`, "utf8").split("\n")[0],
    );
    assert.ok(pid > 1, "the hook recorded the helper pid");
    assert.throws(
      () => process.kill(pid, 0),
      { code: "ESRCH" },
      "helper still running",
    );
  },
);

test(
  "an expired deadline is reported before the helper starts, and by the helper itself",
  { skip },
  (t) => {
    const root = scratch(t);
    fs.writeFileSync(join(root, "a"), "a");
    assert.throws(
      () => snapshotDarwin(root, [], { deadline: Date.now() - 1 }),
      /^Error: SNAPSHOT_TIMEOUT:/,
    );
    // The helper checks the same absolute deadline when it is already late.
    const direct = spawnSync(snapshotHelper().path, [], {
      input: snapshotRequest(
        root,
        scratch(t, "snap-clone-"),
        [],
        snapshotLimits,
        1,
      ),
      encoding: "utf8",
    });
    assert.equal(direct.status, 1);
    assert.equal(direct.stderr, '{"error":"SNAPSHOT_TIMEOUT"}');
  },
);

test("malformed requests are rejected before any walk", { skip }, (t) => {
  const root = scratch(t);
  const clones = scratch(t, "snap-clone-");
  const helper = snapshotHelper().path;
  const run = (fields: string[]) =>
    spawnSync(helper, [], {
      input: fields.map((f) => `${f}\0`).join(""),
      encoding: "utf8",
    });
  const good = ["9999999999999", "10", "10", "10", "10", clones, root];
  assert.equal(run(good).status, 0, run(good).stderr);
  const open = scratch(t, "snap-open-");
  fs.chmodSync(open, 0o755);
  const linked = join(scratch(t), "linked");
  fs.symlinkSync(clones, linked);
  for (const bad of [
    [],
    good.slice(0, 6),
    [...good.slice(0, 6), "relative/root"],
    [...good.slice(0, 5), "relative/clones", root],
    ["x", ...good.slice(1)],
    ["9999999999999", "-1", ...good.slice(2)],
    ["9999999999999", "99999999999999999999", ...good.slice(2)],
    [...good, ""],
    [...good, "/absolute-exclusion"],
    [...good.slice(0, 6), `${root}/../x`],
    // The clone directory must be private, owned by the caller and free of links.
    [...good.slice(0, 5), open, root],
    [...good.slice(0, 5), linked, root],
    [...good.slice(0, 5), "/private/tmp", root],
  ]) {
    const result = run(bad);
    assert.equal(result.status, 1, JSON.stringify(bad));
    assert.match(result.stderr, /^\{"error":"SNAPSHOT_PROTOCOL"/);
  }
  // A request missing its final NUL is rejected as well.
  const unterminated = spawnSync(helper, [], {
    input: good
      .map((f) => `${f}\0`)
      .join("")
      .slice(0, -1),
    encoding: "utf8",
  });
  assert.equal(unterminated.stderr, '{"error":"SNAPSHOT_PROTOCOL"}');
  assert.throws(
    () => snapshotRequest(`${root}\0/etc`, clones, [], snapshotLimits, 1),
    /SNAPSHOT_PROTOCOL/,
  );
  assert.throws(
    () => snapshotRequest(root, clones, ["a\0b"], snapshotLimits, 1),
    /SNAPSHOT_PROTOCOL/,
  );
});

test(
  "a missing or failing compiler is an unavailable capability and leaves nothing behind",
  { skip },
  (t) => {
    const parent = scratch(t);
    for (const compiler of [join(parent, "absent"), "/usr/bin/false"])
      assert.throws(
        () => buildSnapshotHelper({ compiler, parent }),
        /^Error: SNAPSHOT_CAPABILITY_UNAVAILABLE:/,
        compiler,
      );
    assert.deepEqual(fs.readdirSync(parent), []);
    assert.throws(
      () => buildSnapshotHelper({ deadline: Date.now() - 1, parent }),
      /^Error: SNAPSHOT_TIMEOUT:/,
    );
  },
);

const moduleHref = new URL("./snapshot-darwin.ts", import.meta.url).href;

function cacheDirForHome(homeDir: string): string {
  return join(homeDir, "Library", "Caches", "agentics", "snapshot-darwin");
}

function inspectFileSingleFd(filePath: string): { bytes: Buffer; ino: number } {
  const fd = fs.openSync(filePath, "r");
  try {
    const stat = fs.fstatSync(fd);
    const bytes = fs.readFileSync(fd);
    return { bytes, ino: stat.ino };
  } finally {
    fs.closeSync(fd);
  }
}

function runChildSnapshot(
  homeDir: string,
  root: string,
): {
  status: number | null;
  stderr: string;
  helperPath: string;
  dev: number;
  ino: number;
  mtimeMs: number;
  ctimeMs: number;
  files: Record<string, string>;
} {
  const script = `
    import fs from "node:fs";
    import * as m from ${JSON.stringify(moduleHref)};
    const files = m.snapshotDarwin(${JSON.stringify(root)}, []);
    const helperPath = m.snapshotHelper().path;
    const st = fs.lstatSync(helperPath);
    const out = {};
    for (const [k, v] of files) out[k] = v.bytes.toString();
    process.stdout.write(JSON.stringify({
      helperPath,
      dev: st.dev,
      ino: st.ino,
      mtimeMs: st.mtimeMs,
      ctimeMs: st.ctimeMs,
      files: out,
    }));
  `;
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    {
      encoding: "utf8",
      env: { ...process.env, HOME: homeDir },
      timeout: 30_000,
      killSignal: "SIGKILL",
    },
  );
  if (result.status !== 0) {
    return {
      status: result.status,
      stderr: result.stderr,
      helperPath: "",
      dev: 0,
      ino: 0,
      mtimeMs: 0,
      ctimeMs: 0,
      files: {},
    };
  }
  const parsed = JSON.parse(result.stdout) as {
    helperPath: string;
    dev: number;
    ino: number;
    mtimeMs: number;
    ctimeMs: number;
    files: Record<string, string>;
  };
  return { status: result.status, stderr: result.stderr, ...parsed };
}

test(
  "private helper builds clean up on dispose and exit while the shared helper persists in the verified cache",
  { skip, timeout: 60000 },
  (t) => {
    const parent = scratch(t);
    const helper = buildSnapshotHelper({ parent });
    const dir = fs.readdirSync(parent).map((name) => join(parent, name))[0]!;
    assert.equal(fs.lstatSync(dir).mode & 0o7777, 0o700);
    assert.equal(fs.lstatSync(helper.path).mode & 0o7777, 0o700);
    assert.ok(fs.existsSync(helper.path));
    helper.dispose();
    assert.equal(fs.existsSync(dir), false);

    // The shared helper persists in the verified per-user cache after exit and dispose.
    const cacheHome = scratch(t, "snap-cache-home-");
    const expectedCacheDir = cacheDirForHome(cacheHome);
    const cachedChild = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import * as m from ${JSON.stringify(moduleHref)};
         const p = m.snapshotHelper().path;
         m.disposeSnapshotHelper();
         process.stdout.write(p);`,
      ],
      {
        encoding: "utf8",
        env: { ...process.env, HOME: cacheHome },
        timeout: 30_000,
        killSignal: "SIGKILL",
      },
    );
    assert.equal(cachedChild.status, 0, cachedChild.stderr);
    assert.equal(dirname(cachedChild.stdout), expectedCacheDir);
    assert.ok(basename(cachedChild.stdout).startsWith("snapshot-darwin-"));
    assert.equal(fs.lstatSync(expectedCacheDir).mode & 0o7777, 0o700);
    assert.equal(fs.lstatSync(cachedChild.stdout).mode & 0o7777, 0o700);
    assert.equal(fs.existsSync(cachedChild.stdout), true);

    // A private fallback build (when the cache directory is refused) is still removed at exit.
    const fallbackHome = scratch(t, "snap-fallback-home-");
    const badCacheDir = cacheDirForHome(fallbackHome);
    fs.mkdirSync(badCacheDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(badCacheDir, 0o755);
    const fallbackChild = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import * as m from ${JSON.stringify(moduleHref)};
         process.stdout.write(m.snapshotHelper().path);`,
      ],
      {
        encoding: "utf8",
        env: { ...process.env, HOME: fallbackHome },
        timeout: 30_000,
        killSignal: "SIGKILL",
      },
    );
    assert.equal(fallbackChild.status, 0, fallbackChild.stderr);
    assert.ok(
      fallbackChild.stdout.endsWith("/snapshot-darwin"),
      fallbackChild.stdout,
    );
    assert.notEqual(dirname(fallbackChild.stdout), badCacheDir);
    assert.equal(fs.existsSync(fallbackChild.stdout), false);
    assert.equal(fs.existsSync(dirname(fallbackChild.stdout)), false);
  },
);

test("darwinToolchain memoizes per DEVELOPER_DIR", { skip }, (t) => {
  const original = process.env.DEVELOPER_DIR;
  t.after(() => {
    if (original === undefined) delete process.env.DEVELOPER_DIR;
    else process.env.DEVELOPER_DIR = original;
  });

  const devWithClang = scratch(t, "snap-dev-ok-");
  const fakeClang = join(devWithClang, "usr", "bin", "clang");
  fs.mkdirSync(dirname(fakeClang), { recursive: true });
  fs.writeFileSync(fakeClang, "");

  process.env.DEVELOPER_DIR = devWithClang;
  assert.equal(darwinToolchain(), true);
  // Deleting the binary under the same DEVELOPER_DIR proves the result is memoized.
  fs.rmSync(fakeClang);
  assert.equal(
    darwinToolchain(),
    true,
    "expected memoized true result under unchanged DEVELOPER_DIR",
  );

  // Switching DEVELOPER_DIR uses a distinct cache entry and also memoizes false.
  const devEmpty = scratch(t, "snap-dev-empty-");
  process.env.DEVELOPER_DIR = devEmpty;
  assert.equal(darwinToolchain(), false);
  const laterClang = join(devEmpty, "usr", "bin", "clang");
  fs.mkdirSync(dirname(laterClang), { recursive: true });
  fs.writeFileSync(laterClang, "");
  assert.equal(
    darwinToolchain(),
    false,
    "expected memoized false result under unchanged DEVELOPER_DIR",
  );

  if (original === undefined) delete process.env.DEVELOPER_DIR;
  else process.env.DEVELOPER_DIR = original;
  assert.equal(darwinToolchain(), true);
});

test(
  "shared helper cache is reused across separate processes without recompiling",
  { skip, timeout: 60000 },
  (t) => {
    const home = scratch(t, "snap-cross-proc-");
    const root = scratch(t);
    fs.writeFileSync(join(root, "hello"), "world");

    const first = runChildSnapshot(home, root);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.files.hello, "world");

    const second = runChildSnapshot(home, root);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.files.hello, "world");

    const cacheDir = cacheDirForHome(home);
    assert.equal(dirname(first.helperPath), cacheDir);
    assert.equal(second.helperPath, first.helperPath);
    assert.equal(second.dev, first.dev);
    assert.equal(second.ino, first.ino);
    assert.equal(second.mtimeMs, first.mtimeMs);
    assert.equal(second.ctimeMs, first.ctimeMs);
    assert.deepEqual(fs.readdirSync(cacheDir), [basename(first.helperPath)]);
  },
);

test(
  "concurrent cold-cache processes race safely and converge on one valid binary",
  { skip, timeout: 60000 },
  async (t) => {
    const home = scratch(t, "snap-race-cache-");
    const root = scratch(t);
    fs.writeFileSync(join(root, "item"), "payload");

    const script = `
      import fs from "node:fs";
      import * as m from ${JSON.stringify(moduleHref)};
      const files = m.snapshotDarwin(${JSON.stringify(root)}, []);
      const helperPath = m.snapshotHelper().path;
      const st = fs.lstatSync(helperPath);
      process.stdout.write(JSON.stringify({
        helperPath,
        dev: st.dev,
        ino: st.ino,
        value: files.get("item")?.bytes.toString(),
      }));
    `;

    const spawnWorker = () =>
      new Promise<{
        status: number | null;
        stdout: string;
        stderr: string;
      }>((resolve, reject) => {
        const child = spawn(
          process.execPath,
          ["--input-type=module", "-e", script],
          {
            stdio: ["ignore", "pipe", "pipe"],
            env: { ...process.env, HOME: home },
          },
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk: Buffer) => {
          stdout += chunk.toString("utf8");
        });
        child.stderr.on("data", (chunk: Buffer) => {
          stderr += chunk.toString("utf8");
        });
        child.once("error", reject);
        child.once("close", (status) => resolve({ status, stdout, stderr }));
      });

    const [a, b] = await Promise.all([spawnWorker(), spawnWorker()]);
    assert.equal(a.status, 0, a.stderr);
    assert.equal(b.status, 0, b.stderr);

    const parsedA = JSON.parse(a.stdout) as {
      helperPath: string;
      dev: number;
      ino: number;
      value: string;
    };
    const parsedB = JSON.parse(b.stdout) as {
      helperPath: string;
      dev: number;
      ino: number;
      value: string;
    };
    assert.equal(parsedA.value, "payload");
    assert.equal(parsedB.value, "payload");
    assert.equal(parsedA.helperPath, parsedB.helperPath);
    assert.equal(parsedA.dev, parsedB.dev);
    assert.equal(parsedA.ino, parsedB.ino);

    const uid = process.geteuid!();
    const cacheDir = cacheDirForHome(home);
    assert.equal(dirname(parsedA.helperPath), cacheDir);
    assert.deepEqual(fs.readdirSync(cacheDir), [basename(parsedA.helperPath)]);
    const st = fs.lstatSync(parsedA.helperPath);
    assert.equal(st.isFile(), true);
    assert.equal(st.uid, uid);
    assert.equal(st.mode & 0o7777, 0o700);
  },
);

test(
  "security: symlinked, non-directory, loosely-moded, or writable-ancestor cache directories are refused",
  { skip, timeout: 60000 },
  (t) => {
    const root = scratch(t);
    fs.writeFileSync(join(root, "ok"), "yes");

    // 1. Symlink pointing to a valid 0700 target directory (only O_NOFOLLOW catches this).
    const linkHome = scratch(t, "snap-sec-linkdir-");
    const targetDir = scratch(t, "snap-sec-target-");
    fs.chmodSync(targetDir, 0o700);
    const linkedCacheDir = cacheDirForHome(linkHome);
    fs.mkdirSync(dirname(linkedCacheDir), { recursive: true, mode: 0o700 });
    fs.symlinkSync(targetDir, linkedCacheDir);
    const linkRun = runChildSnapshot(linkHome, root);
    assert.equal(linkRun.status, 0, linkRun.stderr);
    assert.equal(linkRun.files.ok, "yes");
    assert.equal(linkRun.helperPath.startsWith(linkedCacheDir + sep), false);
    assert.equal(linkRun.helperPath.startsWith(targetDir + sep), false);
    assert.deepEqual(fs.readdirSync(targetDir), []);
    assert.equal(fs.existsSync(linkRun.helperPath), false);

    // 2. Real cache directories with loose modes (0755 and 0777).
    for (const mode of [0o755, 0o777]) {
      const modeHome = scratch(t, `snap-sec-mode-${mode.toString(8)}-`);
      const badDir = cacheDirForHome(modeHome);
      fs.mkdirSync(badDir, { recursive: true, mode: 0o700 });
      fs.chmodSync(badDir, mode);
      const modeRun = runChildSnapshot(modeHome, root);
      assert.equal(modeRun.status, 0, modeRun.stderr);
      assert.equal(modeRun.files.ok, "yes");
      assert.equal(modeRun.helperPath.startsWith(badDir + sep), false);
      assert.deepEqual(fs.readdirSync(badDir), []);
      assert.equal(fs.existsSync(modeRun.helperPath), false);
    }

    // 3. Regular file at the cache directory path.
    const fileHome = scratch(t, "snap-sec-filedir-");
    const fileAtCacheDir = cacheDirForHome(fileHome);
    fs.mkdirSync(dirname(fileAtCacheDir), { recursive: true, mode: 0o700 });
    fs.writeFileSync(fileAtCacheDir, "not a directory", { mode: 0o700 });
    fs.chmodSync(fileAtCacheDir, 0o700);
    const fileRun = runChildSnapshot(fileHome, root);
    assert.equal(fileRun.status, 0, fileRun.stderr);
    assert.equal(fileRun.files.ok, "yes");
    assert.notEqual(fileRun.helperPath, fileAtCacheDir);
    assert.equal(fs.existsSync(fileRun.helperPath), false);

    // 4. Writable non-sticky HOME or ancestor refuses caching so directories cannot be swapped.
    const writableHome = scratch(t, "snap-sec-writable-home-");
    fs.chmodSync(writableHome, 0o777);
    const writableHomeRun = runChildSnapshot(writableHome, root);
    assert.equal(writableHomeRun.status, 0, writableHomeRun.stderr);
    assert.equal(writableHomeRun.files.ok, "yes");
    assert.equal(fs.existsSync(join(writableHome, "Library")), false);
    assert.equal(fs.existsSync(writableHomeRun.helperPath), false);

    const unsafeParent = scratch(t, "snap-sec-unsafe-parent-");
    fs.chmodSync(unsafeParent, 0o777);
    const nestedHome = join(unsafeParent, "home");
    fs.mkdirSync(nestedHome, { mode: 0o700 });
    fs.chmodSync(nestedHome, 0o700);
    const nestedRun = runChildSnapshot(nestedHome, root);
    assert.equal(nestedRun.status, 0, nestedRun.stderr);
    assert.equal(nestedRun.files.ok, "yes");
    assert.equal(fs.existsSync(join(nestedHome, "Library")), false);
    assert.equal(fs.existsSync(nestedRun.helperPath), false);
  },
);

test(
  "security: symlinked, non-regular, or loosely-moded cached binary is refused and never executed",
  { skip, timeout: 60000 },
  (t) => {
    const uid = process.geteuid!();
    const home = scratch(t, "snap-sec-bin-");
    const root = scratch(t);
    fs.writeFileSync(join(root, "f"), "ok");

    // Prime the cache once to learn the exact content-addressed path.
    const primed = runChildSnapshot(home, root);
    assert.equal(primed.status, 0, primed.stderr);
    const cachedPath = primed.helperPath;
    const cacheDir = dirname(cachedPath);
    const realBinary = fs.readFileSync(cachedPath);

    const decoyDir = scratch(t, "snap-sec-decoy-");
    const marker = join(decoyDir, "executed");
    const decoyScript = join(decoyDir, "decoy.sh");
    fs.writeFileSync(
      decoyScript,
      `#!/bin/sh\necho executed > ${JSON.stringify(marker)}\nexit 0\n`,
      { mode: 0o700 },
    );
    fs.chmodSync(decoyScript, 0o700);

    const verifyRefused = (label: string) => {
      const run = runChildSnapshot(home, root);
      assert.equal(run.status, 0, `${label}: ${run.stderr}`);
      assert.equal(run.files.f, "ok", label);
      assert.notEqual(run.helperPath, cachedPath, label);
      assert.equal(run.helperPath.startsWith(cacheDir + sep), false, label);
      assert.equal(
        fs.existsSync(marker),
        false,
        `${label}: decoy was executed`,
      );
      assert.equal(fs.existsSync(run.helperPath), false, label);
    };

    // 1. Symlink pointing to a valid 0700 executable decoy (only O_NOFOLLOW catches this).
    fs.rmSync(cachedPath, { recursive: true, force: true });
    fs.symlinkSync(decoyScript, cachedPath);
    verifyRefused("symlinked cached binary");

    // 2. Directory at the cached binary path (0700, non-regular).
    fs.rmSync(cachedPath, { recursive: true, force: true });
    fs.mkdirSync(cachedPath, { mode: 0o700 });
    fs.chmodSync(cachedPath, 0o700);
    verifyRefused("directory at cached binary path");

    // 3. FIFO at the cached binary path (0700, non-regular, must not block).
    fs.rmSync(cachedPath, { recursive: true, force: true });
    assert.equal(spawnSync("/usr/bin/mkfifo", [cachedPath]).status, 0);
    fs.chmodSync(cachedPath, 0o700);
    verifyRefused("FIFO at cached binary path");

    // 4. Loose or non-executable modes on a regular file at the cached binary path.
    for (const mode of [0o755, 0o777, 0o600]) {
      fs.rmSync(cachedPath, { recursive: true, force: true });
      fs.copyFileSync(decoyScript, cachedPath);
      fs.chmodSync(cachedPath, mode);
      verifyRefused(`mode ${mode.toString(8)} cached binary`);
    }

    // 5. Mid-process tampering with cached binary, cache dir, or parent is detected before reuse.
    fs.rmSync(cachedPath, { recursive: true, force: true });
    fs.writeFileSync(cachedPath, realBinary, { mode: 0o700 });
    fs.chmodSync(cachedPath, 0o700);
    const savedHome = process.env.HOME;
    t.after(() => {
      disposeSnapshotHelper();
      if (savedHome === undefined) delete process.env.HOME;
      else process.env.HOME = savedHome;
    });
    process.env.HOME = home;
    disposeSnapshotHelper();
    assert.equal(snapshotHelper().path, cachedPath);

    fs.chmodSync(cachedPath, 0o755);
    const afterBinTamper = snapshotHelper();
    assert.notEqual(afterBinTamper.path, cachedPath);
    assert.equal(afterBinTamper.path.startsWith(cacheDir + sep), false);

    fs.chmodSync(cachedPath, 0o700);
    disposeSnapshotHelper();
    assert.equal(snapshotHelper().path, cachedPath);
    fs.chmodSync(cacheDir, 0o755);
    const afterDirTamper = snapshotHelper();
    assert.notEqual(afterDirTamper.path, cachedPath);
    assert.equal(afterDirTamper.path.startsWith(cacheDir + sep), false);
    assert.equal(fs.lstatSync(cacheDir).uid, uid);
    fs.chmodSync(cacheDir, 0o700);
  },
);

test(
  "security: hooks build never reads from or writes to the production cache",
  { skip, timeout: 60000 },
  (t) => {
    const home = scratch(t, "snap-hooks-iso-");
    const cacheDir = cacheDirForHome(home);
    const savedHome = process.env.HOME;
    t.after(() => {
      disposeSnapshotHelper();
      if (savedHome === undefined) delete process.env.HOME;
      else process.env.HOME = savedHome;
    });
    process.env.HOME = home;
    disposeSnapshotHelper();

    // Cold cache: hooks:true must not create or write into the production cache.
    const coldHooked = buildSnapshotHelper({ hooks: true });
    try {
      assert.equal(fs.existsSync(cacheDir), false);
      assert.equal(
        fs.readFileSync(coldHooked.path).includes("AGENTICS_SNAPSHOT_HOOK"),
        true,
      );
    } finally {
      coldHooked.dispose();
    }

    // Warm production cache: production helper has no test hooks.
    const prod = snapshotHelper();
    assert.equal(dirname(prod.path), cacheDir);
    const prodBefore = inspectFileSingleFd(prod.path);
    assert.equal(prodBefore.bytes.includes("AGENTICS_SNAPSHOT_HOOK"), false);

    // Warm cache: hooks:true must not reuse or modify the production cache entry.
    const warmHooked = buildSnapshotHelper({ hooks: true });
    try {
      assert.notEqual(warmHooked.path, prod.path);
      assert.notEqual(dirname(warmHooked.path), cacheDir);
      assert.equal(
        fs.readFileSync(warmHooked.path).includes("AGENTICS_SNAPSHOT_HOOK"),
        true,
      );
      const prodAfter = inspectFileSingleFd(prod.path);
      assert.equal(prodAfter.bytes.includes("AGENTICS_SNAPSHOT_HOOK"), false);
      assert.equal(prodAfter.ino, prodBefore.ino);
      assert.deepEqual(fs.readdirSync(cacheDir), [basename(prod.path)]);
    } finally {
      warmHooked.dispose();
    }
  },
);

test(
  "production code carries no test hook and ignores its environment",
  { skip },
  (t) => {
    const production = fs.readFileSync(snapshotHelper().path);
    assert.equal(production.includes("AGENTICS_SNAPSHOT_HOOK"), false);
    assert.ok(
      fs.readFileSync(hookHelper().path).includes("AGENTICS_SNAPSHOT_HOOK"),
    );
    const root = scratch(t);
    fs.writeFileSync(join(root, "a"), "a");
    const control = join(scratch(t), "control");
    process.env.AGENTICS_SNAPSHOT_HOOK = `classified:a:${control}`;
    t.after(() => delete process.env.AGENTICS_SNAPSHOT_HOOK);
    assert.equal(snapshotTree(root).get("a")?.bytes.toString(), "a");
    assert.equal(fs.existsSync(`${control}.reached`), false);
  },
);

after(() => disposeSnapshotHelper());
