import { after } from "node:test";
if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}
import assert from "node:assert/strict";
import fs, { type FileHandle } from "node:fs/promises";
import { constants } from "node:fs";
import { spawn } from "node:child_process";
import {
  createPosixFixtureTree,
  readPosixFixtureFile,
  removePosixFixtureTree,
  runWithFdLimit,
  type FixtureEntry,
} from "../platform/testing/fs-fixtures.ts";
import { fixtureTempDir as tmpdir } from "../platform/testing/fs-fixtures.ts";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";
import { openRoot, type Root } from "./root.ts";

const deep = Array(22).fill("x".repeat(200)).join("/");
const fdDeep = Array(96).fill("d").join("/");
const stepsDeep = Array(260).fill("d").join("/");
const raw = decodeByteString(Buffer.from([0xfe]));
interface Row {
  Op: string;
  Name: string;
  Error: string;
  Data: string | null;
  Directory: boolean;
  Link: boolean;
  Names: string[] | null;
}

async function child(
  t: TestContext,
  command: string,
  args: string[],
  uid?: number,
  timeoutMs = 90_000,
) {
  const proc = spawn(command, args, {
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    ...(uid === undefined ? {} : { uid, gid: uid }),
  });
  const out: Buffer[] = [],
    err: Buffer[] = [];
  proc.stdout.on("data", (b: Buffer) => out.push(b));
  proc.stderr.on("data", (b: Buffer) => err.push(b));
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    if (proc.pid)
      try {
        process.kill(-proc.pid, "SIGKILL");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
      }
  }, timeoutMs);
  let code: number | null;
  try {
    code = await new Promise((resolve, reject) => {
      proc.on("error", reject);
      proc.on("close", resolve);
    });
  } finally {
    clearTimeout(timer);
  }
  assert.equal(expired, false, `${command} exceeded its bounded lifetime`);
  assert.equal(code, 0, Buffer.concat(err).toString());
  if (proc.pid) {
    assert.throws(() => process.kill(proc.pid!, 0), { code: "ESRCH" });
    t.diagnostic(`observed child PID ${proc.pid} exited`);
  }
  return Buffer.concat(out).toString();
}

async function observe(root: Root, op: string, name: string): Promise<Row> {
  const row: Row = {
    Op: op,
    Name: Buffer.from(encodeByteString(name)).toString("base64"),
    Error: "",
    Data: null,
    Directory: false,
    Link: false,
    Names: null,
  };
  try {
    if (op === "open") {
      const file = await root.open(name);
      try {
        const bytes: Buffer[] = [];
        let buffer = Buffer.alloc(64);
        for (;;) {
          const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
          if (!bytesRead) break;
          bytes.push(Buffer.from(buffer.subarray(0, bytesRead)));
        }
        row.Data = Buffer.concat(bytes).toString("base64");
      } finally {
        await file.close();
      }
    } else if (op === "stat" || op === "lstat") {
      const info = await root[op](name);
      row.Directory = info.isDirectory();
      row.Link = info.isSymbolicLink();
    } else if (op === "readlink")
      row.Data = Buffer.from(
        encodeByteString(await root.readlink(name)),
      ).toString("base64");
    else if (op === "readDir")
      row.Names = (await root.readDir(name)).map((entry) =>
        Buffer.from(encodeByteString(entry.name)).toString("base64"),
      );
    else throw new Error(`unknown operation ${op}`);
  } catch (error) {
    row.Error = (error as Error).message;
  }
  return row;
}

test(
  "negative: POSIX component Root and publication preserve descriptor boundaries",
  {
    timeout: 180_000,
    skip:
      process.platform !== "linux"
        ? "qualified Linux descriptor aliases and UID semantics"
        : false,
  },
  async (t) => {
    const base = await fs.mkdtemp(
      path.join(tmpdir(), "agentics-component-root-"),
    );
    await fs.chmod(base, 0o777);
    const roots: string[] = [];
    t.after(async () => {
      for (const root of roots) await removePosixFixtureTree(root);
      await fs.rm(base, { recursive: true, force: true });
    });
    const uid = process.getuid!() === 0 ? 1097 : undefined;
    const recipe: FixtureEntry[] = [];
    for (const name of [
      deep,
      Array(300).fill("d").join("/"),
      "locked",
      "source",
    ])
      recipe.push({
        kind: "directory",
        name: Buffer.from(name),
        mode: name === "locked" ? 0o111 : 0o700,
      });
    for (const [name, data] of [
      ["leaf", "leaf-data"],
      [deep + "/leaf", "deep-data"],
      [deep + "/" + raw, "raw-data"],
      [fdDeep + "/leaf", "fd-data"],
      [stepsDeep + "/leaf", "steps-data"],
      ["locked/leaf", "locked-data"],
    ])
      recipe.push({
        kind: "file",
        name: Buffer.from(encodeByteString(name!)),
        data: Buffer.from(data!),
        mode: 0o600,
      });
    recipe.push({
      kind: "symlink",
      name: Buffer.from(deep + "/alias"),
      target: Buffer.from([254]),
    });
    for (let i = 1; i <= 9; i++)
      recipe.push({
        kind: "symlink",
        name: Buffer.from("link" + i),
        target: Buffer.from(i === 1 ? "leaf" : "link" + (i - 1)),
      });
    const recipePath = path.join(base, "recipe.json");
    await fs.writeFile(
      recipePath,
      JSON.stringify(
        recipe.map((entry) => ({
          ...entry,
          name: entry.name.toString("base64"),
          ...("data" in entry ? { data: entry.data.toString("base64") } : {}),
          ...("target" in entry
            ? { target: entry.target.toString("base64") }
            : {}),
        })),
      ),
    );
    const makeRoot = async (label: string, identity?: number) => {
      const root = path.join(base, label);
      if (identity === undefined) {
        await createPosixFixtureTree(root, recipe);
        roots.push(root);
        return root;
      }
      const script = `import fs from 'node:fs/promises';import {createPosixFixtureTree} from ${JSON.stringify(new URL("../platform/testing/fs-fixtures.ts", import.meta.url).href)};const [root,recipePath]=process.argv.slice(1);const recipe=JSON.parse(await fs.readFile(recipePath,'utf8')).map(entry=>({...entry,name:Buffer.from(entry.name,'base64'),...(entry.data!==undefined?{data:Buffer.from(entry.data,'base64')}:{}),...(entry.target!==undefined?{target:Buffer.from(entry.target,'base64')}:{})}));await createPosixFixtureTree(root,recipe);`;
      await child(
        t,
        process.execPath,
        ["--input-type=module", "-e", script, root, recipePath],
        identity,
      );
      roots.push(root);
      return root;
    };
    const rootDir = await makeRoot("operations");
    const root = await openRoot(rootDir);
    t.after(() => root.close());
    const rowOf = (
      Op: string,
      name: string,
      override: Partial<Omit<Row, "Op" | "Name">> = {},
    ): Row => ({
      Op,
      Name: Buffer.from(encodeByteString(name)).toString("base64"),
      Error: "",
      Data: null,
      Directory: false,
      Link: false,
      Names: null,
      ...override,
    });
    const b64 = (value: string | Buffer) =>
      (typeof value === "string" ? Buffer.from(value) : value).toString(
        "base64",
      );
    const operations: { Op: string; name: string; expected: Row }[] = [
      {
        Op: "open",
        name: deep + "/leaf",
        expected: rowOf("open", deep + "/leaf", { Data: b64("deep-data") }),
      },
      {
        Op: "stat",
        name: deep + "/leaf",
        expected: rowOf("stat", deep + "/leaf"),
      },
      {
        Op: "lstat",
        name: deep + "/leaf",
        expected: rowOf("lstat", deep + "/leaf"),
      },
      {
        Op: "open",
        name: deep + "/" + raw,
        expected: rowOf("open", deep + "/" + raw, { Data: b64("raw-data") }),
      },
      {
        Op: "readlink",
        name: deep + "/alias",
        expected: rowOf("readlink", deep + "/alias", {
          Data: b64(Buffer.from([0xfe])),
        }),
      },
      {
        Op: "readDir",
        name: deep,
        expected: rowOf("readDir", deep, {
          Names: [b64("alias"), b64("leaf"), b64(Buffer.from([0xfe]))],
        }),
      },
      {
        Op: "stat",
        name: "locked",
        expected: rowOf("stat", "locked", { Directory: true }),
      },
      {
        Op: "open",
        name: "link8",
        expected: rowOf("open", "link8", { Data: b64("leaf-data") }),
      },
      {
        Op: "open",
        name: "link9",
        expected: rowOf("open", "link9", {
          Error: "openat link9: too many levels of symbolic links",
        }),
      },
      {
        Op: "open",
        name: "../leaf",
        expected: rowOf("open", "../leaf", {
          Error: "openat ../leaf: path escapes from parent",
        }),
      },
      ...([8, 9, 127, 128, 130] as const).map((count) => {
        const name = "d/../".repeat(count) + "leaf";
        return {
          Op: "open",
          name,
          expected:
            count <= 127
              ? rowOf("open", name, { Data: b64("leaf-data") })
              : rowOf("open", name, {
                  Error: `openat ${name}: file name too long`,
                }),
        };
      }),
      {
        Op: "open",
        name: fdDeep + "/leaf",
        expected: rowOf("open", fdDeep + "/leaf", { Data: b64("fd-data") }),
      },
      {
        Op: "open",
        name: stepsDeep + "/leaf",
        expected: rowOf("open", stepsDeep + "/leaf", {
          Data: b64("steps-data"),
        }),
      },
      {
        Op: "open",
        name: stepsDeep + "/" + "../".repeat(260) + "leaf",
        expected: rowOf("open", stepsDeep + "/" + "../".repeat(260) + "leaf", {
          Data: b64("leaf-data"),
        }),
      },
    ];
    assert.equal(Buffer.byteLength(deep + "/leaf"), 4426);
    for (let i = 0; i < operations.length; i++) {
      const { Op, name, expected } = operations[i]!;
      await t.test(
        `${Op} ${i}: ${name.length > 90 ? name.length + " chars" : name}`,
        async () => {
          assert.deepEqual(await observe(root, Op, name), expected);
          assert.equal(
            (await observe(root, "open", "leaf")).Data,
            b64("leaf-data"),
            "borrowed root remains reusable",
          );
        },
      );
    }

    await t.test(
      "nonroot mode-0111 ancestor refuses traversal but final Stat succeeds",
      async (p) => {
        const permissionRoot = await makeRoot("permission", uid);
        const expected = [
          { Error: "openat locked/leaf: permission denied", Directory: false },
          { Error: "statat locked/leaf: permission denied", Directory: false },
          { Error: "statat locked/leaf: permission denied", Directory: false },
          {
            Error: "readlinkat locked/leaf: permission denied",
            Directory: false,
          },
          { Error: "openat locked: permission denied", Directory: false },
          { Error: "", Directory: true },
        ];
        const script = `import {openRoot} from ${JSON.stringify(new URL("./root.ts", import.meta.url).href)};const root=await openRoot(${JSON.stringify(permissionRoot)});const rows=[];for(const [op,name]of ${JSON.stringify(["open", "stat", "lstat", "readlink", "readDir"].map((op) => [op, op === "readDir" ? "locked" : "locked/leaf"]).concat([["stat", "locked"]]))}){let error="",directory=false;try{if(op==="open"){const f=await root.open(name);await f.close()}else if(op==="readDir")await root.readDir(name);else if(op==="readlink")await root.readlink(name);else directory=(await root[op](name)).isDirectory()}catch(e){error=e.message}rows.push({Error:error,Directory:directory})}await root.close();console.log(JSON.stringify(rows));`;
        const actual = JSON.parse(
          await child(
            t,
            process.execPath,
            ["--input-type=module", "-e", script],
            uid,
          ),
        );
        for (let i = 0; i < expected.length; i++)
          await p.test(`permission operation ${i}`, () =>
            assert.deepEqual(actual[i], expected[i]),
          );
      },
    );

    await t.test(
      "intermediate directory descriptors use nofollow and release before return",
      async () => {
        const open = fs.open.bind(fs);
        const handles = new Set<FileHandle>();
        let peak = 0,
          intermediates = 0;
        t.mock.method(
          fs,
          "open",
          async (...args: Parameters<typeof fs.open>) => {
            const file = await open(...args);
            handles.add(file);
            peak = Math.max(peak, handles.size);
            if ((await file.stat()).isDirectory()) {
              intermediates++;
              assert.equal(typeof args[1], "number");
              assert.equal(
                Number(args[1]) &
                  (constants.O_DIRECTORY | constants.O_NOFOLLOW),
                constants.O_DIRECTORY | constants.O_NOFOLLOW,
              );
            }
            const close = file.close.bind(file);
            t.mock.method(file, "close", async () => {
              try {
                await close();
              } finally {
                handles.delete(file);
              }
            });
            return file;
          },
        );
        try {
          const file = await root.open(fdDeep + "/leaf");
          assert.equal(
            handles.size,
            1,
            "only returned file remains owned after the awaited operation",
          );
          await file.close();
          assert.equal(handles.size, 0);
          await assert.rejects(root.open(fdDeep + "/missing/leaf"));
          assert.equal(
            handles.size,
            0,
            "failed walks release every intermediate descriptor",
          );
          assert.ok(
            intermediates >= 96,
            "the consumed Root walk must actually open each intermediate",
          );
          assert.ok(
            peak <= 3,
            `current/next/final descriptor bound exceeded: ${peak}`,
          );
        } finally {
          t.mock.restoreAll();
          for (const handle of handles) await handle.close().catch(() => {});
        }
      },
    );

    await t.test(
      "low FD limit accepts deep paths and repeated calls leave no handles",
      async () => {
        const script = `import fs from 'node:fs/promises';import {openRoot} from ${JSON.stringify(new URL("./root.ts", import.meta.url).href)};const root=await openRoot(${JSON.stringify(rootDir)});const warm=await root.open('leaf');await warm.close();const before=(await fs.readdir('/proc/self/fd')).length;for(let i=0;i<64;i++){const f=await root.open(${JSON.stringify(fdDeep + "/leaf")});await f.close();await root.stat("d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/leaf");await root.lstat("d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/leaf");await root.readlink('link1');await root.readDir("d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d/d")}const after=(await fs.readdir('/proc/self/fd')).length;await root.close();console.log(JSON.stringify({before,after}));`;
        const limited = await runWithFdLimit({
          command: process.execPath,
          args: ["--input-type=module", "-e", script],
          limit: 40,
          umask: 0o022,
          timeoutMs: 150_000,
        });
        assert.equal(limited.exitCode, 0, limited.stderr.toString());
        assert.equal(limited.signal, null);
        const actual = JSON.parse(limited.stdout.toString());
        assert.equal(actual.after, actual.before);
      },
    );

    const fileRow = (name: string, data: string | null) =>
      data === null
        ? rowOf("open", name, {
            Error: `openat ${name}: no such file or directory`,
          })
        : rowOf("open", name, { Data: b64(data) });
    const publicationExpectations: Record<
      string,
      { Error: string; Published: boolean; CloseCalls: number; Files: Row[] }
    > = {
      deep: {
        Error: "",
        Published: false,
        CloseCalls: 1,
        Files: [
          fileRow(deep + "/final", "new-data"),
          fileRow(".candidate", null),
        ],
      },
      "deep-source": {
        Error: "",
        Published: false,
        CloseCalls: 1,
        Files: [
          fileRow(deep + "/final", "new-data"),
          fileRow(deep + "/.candidate", null),
        ],
      },
      "deep-cleanup": {
        Error: "publication failed: short write",
        Published: false,
        CloseCalls: 1,
        Files: [
          fileRow(deep + "/final", null),
          fileRow(deep + "/.candidate", null),
        ],
      },
      "deep-retained": {
        Error: `publish missing/final: complete candidate retained at <ROOT>/${deep}/.candidate: renameat ${deep}/.candidate missing/final: no such file or directory`,
        Published: false,
        CloseCalls: 1,
        Files: [
          fileRow("missing/final", null),
          fileRow(deep + "/.candidate", "new-data"),
        ],
      },
      locked: {
        Error:
          "publish locked/final: complete candidate retained at <ROOT>/.candidate: renameat .candidate locked/final: permission denied",
        Published: false,
        CloseCalls: 1,
        Files: [
          fileRow("locked/final", null),
          fileRow(".candidate", "new-data"),
        ],
      },
      precedence: {
        Error:
          "publish missing/final: complete candidate retained at <ROOT>/source/item: renameat source/item missing/final: permission denied",
        Published: false,
        CloseCalls: 1,
        Files: [
          fileRow("missing/final", null),
          fileRow("source/item", "new-data"),
        ],
      },
      retained: {
        Error:
          "publish missing/final: complete candidate retained at <ROOT>/.candidate: renameat .candidate missing/final: no such file or directory",
        Published: false,
        CloseCalls: 1,
        Files: [
          fileRow("missing/final", null),
          fileRow(".candidate", "new-data"),
        ],
      },
      "close-success": {
        Error:
          "publish final: publication succeeded; close output root: root close failed",
        Published: true,
        CloseCalls: 1,
        Files: [fileRow("final", "new-data"), fileRow(".candidate", null)],
      },
      "close-failure": {
        Error: "candidate failed\nclose output root: root close failed",
        Published: false,
        CloseCalls: 1,
        Files: [fileRow("final", null), fileRow(".candidate", null)],
      },
      "cleanup-failure": {
        Error:
          "publication failed: incomplete candidate retained at <ROOT>/.candidate: short write\nremove failed\nclose output root: root close failed",
        Published: false,
        CloseCalls: 1,
        Files: [fileRow("final", null), fileRow(".candidate", "n")],
      },
    };
    for (const [scenario, expected] of Object.entries(publicationExpectations))
      await t.test(`replacement publication ${scenario}`, async (p) => {
        const tsRoot = await makeRoot("ts-" + scenario, uid);
        const script = `import assert from 'node:assert/strict';import fs from 'node:fs/promises';import * as publication from ${JSON.stringify(new URL("./publication.ts", import.meta.url).href)};import {openRoot} from ${JSON.stringify(new URL("./root.ts", import.meta.url).href)};const root=${JSON.stringify(tsRoot)},scenario=${JSON.stringify(scenario)},deep=${JSON.stringify(deep)};let final='final',candidate='.candidate';if(scenario==='deep')final=deep+'/final';if(scenario==='deep-source'||scenario==='deep-cleanup'){final=deep+'/final';candidate=deep+'/.candidate'}if(scenario==='deep-retained'){final='missing/final';candidate=deep+'/.candidate'}if(scenario==='locked')final='locked/final';if(scenario==='precedence'){final='missing/final';candidate='source/item'}if(scenario==='retained')final='missing/final';let calls=0;const rootFailure=new Error('root close failed');const deps={candidate:()=>{if(scenario==='close-failure')throw new Error('candidate failed');return candidate},closeRoot:async root=>{calls++;await root.close();if(scenario.startsWith('close-')||scenario==='cleanup-failure')throw rootFailure}};if(scenario==='precedence')deps.chmod=async(name,mode)=>{await fs.chmod(name,mode);await fs.chmod(root+'/source',0o111)};if(scenario==='deep-cleanup')deps.write=async(f,b)=>({bytesWritten:(await f.write(b.subarray(0,1))).bytesWritten});if(scenario==='cleanup-failure'){deps.write=async(f,b)=>({bytesWritten:(await f.write(b.subarray(0,1))).bytesWritten});deps.remove=()=>{throw new Error('remove failed')}}let error='',published=false,cause=false;try{await publication.publishFile(root,final,Buffer.from('new-data'),0o600,deps)}catch(e){error=e.message;const visit=(e,p)=>!!e&&(p(e)||e instanceof AggregateError&&e.errors.some(x=>visit(x,p))||e instanceof Error&&visit(e.cause,p));published=visit(e,x=>typeof publication.PublishedCloseError==='function'&&x instanceof publication.PublishedCloseError);cause=visit(e,x=>x===rootFailure)}await fs.chmod(root+'/source',0o700);await fs.chmod(root+'/locked',0o700);console.log(JSON.stringify({Error:error,Published:published,CloseCalls:calls,Cause:cause}));`;
        const actual = JSON.parse(
          await child(
            t,
            process.execPath,
            ["--input-type=module", "-e", script],
            uid,
          ),
        );
        const normalize = (message: string, root: string) =>
          message.split(root).join("<ROOT>");
        await p.test("original error and operation precedence", () =>
          assert.equal(
            normalize(actual.Error, tsRoot),
            normalize(expected.Error, tsRoot),
          ),
        );
        await p.test("owned-root close lifecycle and cause identity", () => {
          assert.equal(
            actual.CloseCalls,
            expected.CloseCalls,
            "owned output root closes exactly once",
          );
          assert.equal(
            actual.Published,
            expected.Published,
            "landed publication has the exported close-error type",
          );
          assert.equal(
            actual.Cause,
            scenario.startsWith("close-") || scenario === "cleanup-failure",
            "root-close identity remains discoverable",
          );
        });
        const final =
          scenario === "deep"
            ? deep + "/final"
            : ["deep-source", "deep-cleanup"].includes(scenario)
              ? deep + "/final"
              : scenario === "locked"
                ? "locked/final"
                : ["precedence", "retained", "deep-retained"].includes(scenario)
                  ? "missing/final"
                  : "final";
        const candidate =
          scenario === "precedence"
            ? "source/item"
            : ["deep-source", "deep-cleanup", "deep-retained"].includes(
                  scenario,
                )
              ? deep + "/.candidate"
              : ".candidate";
        const inspectionRoot = await openRoot(tsRoot);
        let files: Row[];
        try {
          files = await Promise.all(
            [final, candidate].map((name) =>
              observe(inspectionRoot, "open", name),
            ),
          );
        } finally {
          await inspectionRoot.close();
        }
        const physical = await Promise.all(
          [final, candidate].map((name) =>
            readPosixFixtureFile(tsRoot, Buffer.from(encodeByteString(name))),
          ),
        );
        assert.deepEqual(
          physical.map((bytes) =>
            bytes === null ? null : bytes.toString("base64"),
          ),
          expected.Files.map((row) => row.Data),
          "independent physical file bytes and absence",
        );
        await p.test("physical retained candidate and winner bytes", () =>
          assert.deepEqual(
            files,
            expected.Files,
            "physical winner/candidate bytes retain Go's partial-publication state",
          ),
        );
      });
  },
);

test(
  "POSIX Root close returns during an active operation and releases the last lease afterward",
  { skip: process.platform !== "linux", timeout: 5000 },
  async (t) => {
    const directory = await fs.mkdtemp(
      path.join(tmpdir(), "agentics-root-lease-"),
    );
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    await fs.writeFile(path.join(directory, "leaf"), "leased-data");
    const open = fs.open.bind(fs);
    let handle: FileHandle | undefined,
      paused = false;
    let entered!: () => void, release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const resumed = new Promise<void>((resolve) => {
      release = resolve;
    });
    t.mock.method(fs, "open", async (...args: Parameters<typeof fs.open>) => {
      const file = await open(...args);
      if (args[0] === directory) handle = file;
      if (args[0] === path.join(directory, "leaf") && !paused) {
        paused = true;
        entered();
        await resumed;
      }
      return file;
    });
    const root = await openRoot(directory);
    const operation = root.open("leaf");
    try {
      await blocked;
      await root.close();
      assert.equal(
        (await handle!.stat()).isDirectory(),
        true,
        "Close must not release a leased root FD",
      );
      await assert.rejects(root.open("leaf"), {
        message: "openat leaf: file already closed",
      });
      release();
      const file = await operation;
      try {
        const buffer = Buffer.alloc(64);
        const result = await file.read(buffer, 0, buffer.length, null);
        assert.equal(
          buffer.subarray(0, result.bytesRead).toString(),
          "leased-data",
        );
      } finally {
        await file.close();
      }
      await assert.rejects(handle!.stat(), { code: "EBADF" });
      await root.close();
    } finally {
      release();
      await operation.then(
        (file) => file.close().catch(() => {}),
        () => {},
      );
      await root.close();
      t.mock.restoreAll();
    }
  },
);

test(
  "POSIX default Root close ignores directory close errors and closes only once",
  { skip: process.platform !== "linux" },
  async (t) => {
    const directory = await fs.mkdtemp(
      path.join(tmpdir(), "agentics-root-close-"),
    );
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const open = fs.open.bind(fs);
    let closes = 0;
    t.mock.method(fs, "open", async (...args: Parameters<typeof fs.open>) => {
      const file = await open(...args),
        close = file.close.bind(file);
      t.mock.method(file, "close", async () => {
        closes++;
        await close();
        throw new Error("directory close failed");
      });
      return file;
    });
    const root = await openRoot(directory);
    await root.close();
    await root.close();
    assert.equal(closes, 1);
  },
);

test(
  "negative: POSIX buffered directory reads and checked snapshot verification reject ancestor swaps including symlink-to-original replacements",
  { skip: process.platform !== "linux" },
  async (t) => {
    const base = await fs.mkdtemp(
      path.join(tmpdir(), "agentics-root-snapshot-verify-"),
    );
    t.after(() => fs.rm(base, { recursive: true, force: true }));
    const directory = path.join(base, "root");
    const nested = path.join(directory, "a", "b", "c", "d");
    await fs.mkdir(nested, { recursive: true });
    const expected: string[] = [];
    for (let i = 0; i < 80; i++) {
      const name = `file-${String(i).padStart(3, "0")}`;
      expected.push(name);
      await fs.writeFile(path.join(nested, name), "ok");
    }
    const root = await openRoot(directory);
    t.after(() => root.close());

    // Buffered directory enumeration (bufferSize: 64) reads across multiple refills.
    const entries = await root.readDir("a/b/c/d");
    assert.deepEqual(
      entries.map((entry) => entry.name),
      expected,
    );

    // Negative: replacing an ancestor with a symlink to its renamed original right
    // after that ancestor's lstat during snapshot re-verification must be rejected
    // by the checked O_NOFOLLOW directory reopen (descendant dev/ino stay identical).
    const lstat = fs.lstat.bind(fs);
    const ancestorA = path.join(directory, "a");
    const movedA = path.join(base, "a-moved");
    let lstatACalls = 0;
    t.mock.method(fs, "lstat", async (...args: Parameters<typeof fs.lstat>) => {
      const info = await lstat(...args);
      if (String(args[0]) === ancestorA && ++lstatACalls === 2) {
        await fs.rename(ancestorA, movedA);
        await fs.symlink(movedA, ancestorA);
      }
      return info;
    });
    try {
      await assert.rejects(
        root.stat("a/b/c/d"),
        /too many levels of symbolic links|not a directory|path changed during rooted open/,
      );
    } finally {
      t.mock.restoreAll();
      await fs.unlink(ancestorA).catch(() => {});
      await fs.rename(movedA, ancestorA).catch(() => {});
    }

    // Negative: swapping an ancestor during enumeration must still be caught.
    const originalOpendir = fs.opendir.bind(fs);
    let swapped = false;
    t.mock.method(
      fs,
      "opendir",
      async (...args: Parameters<typeof fs.opendir>) => {
        const dir = await originalOpendir(...args);
        const read = dir.read.bind(dir);
        t.mock.method(dir, "read", async () => {
          const item = await read();
          if (item && !swapped) {
            swapped = true;
            await fs.rename(
              path.join(directory, "a", "b"),
              path.join(directory, "a", "b-old"),
            );
            await fs.mkdir(path.join(directory, "a", "b", "c", "d"), {
              recursive: true,
            });
          }
          return item;
        });
        return dir;
      },
    );
    try {
      await assert.rejects(
        root.readDir("a/b/c/d"),
        /path changed during rooted open/,
      );
    } finally {
      t.mock.restoreAll();
    }
  },
);
