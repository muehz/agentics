import { after } from "node:test";
if (process.platform !== "win32") {
  const originalUmask = process.umask(0o022);
  after(() => {
    process.umask(originalUmask);
  });
}
import assert from "node:assert/strict";
import { test } from "node:test";
import { realpathSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fixtureTempDir as tmpdir } from "../platform/testing/fs-fixtures.ts";
import { expectedJson } from "../testing/binary-expectations.ts";
import { runOwnedProcess } from "../testing/owned-process.ts";
import { inputTree } from "../encoding/vectors/fixture-inputs.ts";
import { withWindowsHandle } from "../platform/testing/fs-fixtures.ts";
import { publishMetadata } from "./publication.ts";
import { FilesystemError } from "../platform/fs-error.ts";
import {
  windowsRename,
  windowsLink,
  WindowsPublicationCapabilityError,
  WindowsPublicationError,
} from "./windows-publication.ts";
test(
  "native Windows Go overlay verifies held handles, reparse destinations and exact filesystem failures",
  { skip: process.platform !== "win32" && "Native Windows API contract" },
  async (t) => {
    const base = await fs.mkdtemp(
      path.join(tmpdir(), "agentics-publication-native-"),
    );
    t.after(() => fs.rm(base, { recursive: true, force: true }));
    await fs.writeFile(
      path.join(base, "config.json"),
      JSON.stringify({
        node: process.execPath,
        adapter: new URL("./windows-publication.ts", import.meta.url).href,
        publication: new URL("./publication.ts", import.meta.url).href,
      }),
    );
    await fs.writeFile(
      path.join(base, "child.mjs"),
      String.raw`
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
const [base,name,dir]=process.argv.slice(2);
const config=JSON.parse(fs.readFileSync(path.join(base,'config.json'),'utf8'));
const {windowsRename,windowsLink}=await import(config.adapter);
const {publishMetadata}=await import(config.publication);
const pids=[process.pid];
const options={run(command,args,settings){const result=spawnSync(command,args,settings);pids.push(result.pid);return result}};
let error='',code=0;
try {
 if(name==='collision'||name==='missing-parent') await publishMetadata(dir,'final',Buffer.from('new'),{candidate:()=>name==='collision'?'candidate':'missing/candidate'});
 else if(name==='link-existing') windowsLink(path.join(dir,'candidate'),path.join(dir,'final'),options);
 else windowsRename(path.join(dir,'candidate'),path.join(dir,'final'),options);
}catch(e){
 error=e.message;
 let cause=e;while(cause){if(cause.nativeCode!==undefined)code=cause.nativeCode;cause=cause.cause}
 if(name==='link-existing')error='link '+path.join(dir,'candidate')+' '+path.join(dir,'final')+': '+error;
 else if(name!=='collision'&&name!=='missing-parent')error='renameat candidate final: '+error;
}
console.log(JSON.stringify({error,code,pids}));
`,
    );
    type PublicationRow = {
      Engine: string;
      Case: string;
      Error: string;
      Code: number;
      Final: string;
      Candidate: string;
      Held: string;
      Target: string;
    };
    const cases = [
      "collision",
      "missing-parent",
      "link-existing",
      "rename-directory",
      "rename-directory-link",
      "rename-junction",
      "rename-shared-dest",
      "rename-ordinary-dest",
      "rename-ordinary-source",
    ];
    const report = await expectedJson<{ Rows: PublicationRow[] }>({
      id: "storage/windows-publication",
      base,
      input: { cases, initial: "old", candidate: "new", target: "untouched" },
      trees: inputTree(base, {
        exclude: ["config.json", "child.mjs"],
      }),
      controls: {
        sharedDestination: { access: "readwrite", share: 7 },
        ordinaryDestination: { access: "read", share: 3 },
        ordinarySource: { access: "read", share: 3 },
      },
      paths: { text: ["Rows.*.Error"] },
    });
    assert.equal(report.Rows.length, 9);
    const state = async (name: string): Promise<string> => {
      try {
        return await fs.readFile(name, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return "ABSENT";
        try {
          if ((await fs.stat(name)).isDirectory()) return "DIRECTORY";
        } catch {}
        return "ERROR";
      }
    };
    const actualRows: PublicationRow[] = [];
    for (const name of cases) {
      const dir = path.join(base, name + "-typescript"),
        src = path.join(dir, "candidate"),
        dst = path.join(dir, "final"),
        target = path.join(dir, "target");
      await fs.mkdir(dir);
      await fs.writeFile(src, "new");
      await fs.writeFile(dst, "old");
      await fs.mkdir(target);
      await fs.writeFile(path.join(target, "sentinel"), "untouched");
      if (name === "rename-directory") {
        await fs.unlink(dst);
        await fs.mkdir(dst);
      }
      if (name === "rename-directory-link") {
        await fs.unlink(dst);
        await fs.symlink("target", dst, "dir");
      }
      if (name === "rename-junction") {
        await fs.unlink(dst);
        await fs.symlink(target, dst, "junction");
      }
      const observe = async (held?: { read: () => Promise<Buffer> }) => {
        const result = await runOwnedProcess(
          process.execPath,
          [path.join(base, "child.mjs"), base, name, dir],
          { cwd: base, timeoutMs: 10_000, maxBytes: 1024 * 1024 },
        );
        assert.equal(result.exitCode, 0, result.stderr.toString());
        assert.equal(result.signal, null);
        const child = JSON.parse(result.stdout.toString()) as {
          error: string;
          code: number;
          pids: number[];
        };
        for (const pid of new Set(child.pids)) {
          assert.ok(Number.isSafeInteger(pid) && pid > 0);
          assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
        }
        return {
          Engine: "typescript",
          Case: name,
          Error: child.error.replaceAll(dir, "<dir>"),
          Code: child.code,
          Held: held ? (await held.read()).toString() : "",
          Final: await state(dst),
          Candidate: await state(src),
          Target: await state(path.join(target, "sentinel")),
        };
      };
      actualRows.push(
        name === "rename-shared-dest"
          ? await withWindowsHandle(
              { name: dst, access: "readwrite", share: 7 },
              observe,
            )
          : name === "rename-ordinary-dest"
            ? await withWindowsHandle(
                { name: dst, access: "read", share: 3 },
                observe,
              )
            : name === "rename-ordinary-source"
              ? await withWindowsHandle(
                  { name: src, access: "read", share: 3 },
                  observe,
                )
              : await observe(),
      );
    }
    assert.equal(
      actualRows.length,
      9,
      "every TypeScript child must execute during replay",
    );
    for (let i = 0; i < report.Rows.length; i++) {
      const go = report.Rows[i]!,
        actual = actualRows[i]!;
      assert.deepEqual({ ...actual, Engine: "go" }, go, go.Case);
      assert.equal(actual.Target, "untouched", go.Case);
      if (go.Case === "rename-shared-dest")
        assert.deepEqual(
          [actual.Final, actual.Candidate, actual.Held, actual.Code],
          ["new", "ABSENT", "old", 0],
        );
      if (go.Case === "rename-ordinary-dest")
        assert.deepEqual(
          [actual.Final, actual.Candidate, actual.Held, actual.Code],
          ["old", "new", "old", 5],
        );
      if (go.Case === "rename-ordinary-source")
        assert.deepEqual(
          [actual.Final, actual.Candidate, actual.Held, actual.Code],
          ["old", "new", "new", 32],
        );
    }
  },
);

test(
  "publishMetadata replaces a shared-delete destination while its held reader keeps old bytes",
  {
    skip:
      process.platform !== "win32" &&
      "Native Windows publication wrapper contract",
    timeout: 60000,
  },
  async () => {
    const directory = await fs.mkdtemp(
      path.join(tmpdir(), "agentics-metadata-shared-reader-"),
    );
    const final = path.join(directory, "run.json");
    const oldData = Buffer.from("old metadata\n");
    const newData = Buffer.from("new metadata\n");
    const modes: number[] = [];
    let rootCloses = 0;
    let holder = 0;
    try {
      await fs.writeFile(final, oldData, { mode: 0o600 });
      await withWindowsHandle(
        { name: final, access: "readwrite", share: 7, timeoutMs: 45000 },
        async (held) => {
          holder = held.pid;
          assert.doesNotThrow(() => process.kill(holder, 0));
          assert.deepEqual(await held.read(), oldData);
          await assert.doesNotReject(
            publishMetadata(directory, "run.json", newData, {
              chmod: async (name, mode) => {
                modes.push(mode);
                await fs.chmod(name, mode);
              },
              closeRoot: async (root) => {
                await root.close();
                rootCloses++;
              },
            }),
          );
          assert.deepEqual(await held.read(), oldData);
          assert.deepEqual(await fs.readFile(final), newData);
          assert.deepEqual(modes, [0o600]);
          assert.equal(rootCloses, 1);
          assert.deepEqual(await fs.readdir(directory), ["run.json"]);
        },
      );
      assert.throws(() => process.kill(holder, 0), { code: "ESRCH" });
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  "publishMetadata retains the complete candidate for an ordinary-reader same-temp retry",
  {
    skip:
      process.platform !== "win32" &&
      "Native Windows publication wrapper contract",
    timeout: 60000,
  },
  async () => {
    const directory = await fs.mkdtemp(
      path.join(tmpdir(), "agentics-metadata-ordinary-reader-"),
    );
    const final = path.join(directory, "run.json");
    const candidate = "fixed-candidate";
    const retained = path.join(directory, candidate);
    const resolvedRetained = path.join(
      realpathSync.native(directory),
      candidate,
    );
    const oldData = Buffer.from("old metadata\n");
    const newData = Buffer.from("new metadata\n");
    let candidates = 0;
    let rootCloses = 0;
    let holder = 0;
    const modes: number[] = [];
    try {
      await fs.writeFile(final, oldData, { mode: 0o600 });
      await withWindowsHandle(
        { name: final, access: "read", share: 3, timeoutMs: 45000 },
        async (held) => {
          holder = held.pid;
          assert.doesNotThrow(() => process.kill(holder, 0));
          await assert.rejects(
            publishMetadata(directory, "run.json", newData, {
              candidate: (name) => {
                assert.equal(name, "run.json");
                candidates++;
                return candidate;
              },
              chmod: async (name, mode) => {
                assert.equal(name, resolvedRetained);
                modes.push(mode);
                await fs.chmod(name, mode);
              },
              closeRoot: async (root) => {
                await root.close();
                rootCloses++;
              },
            }),
            (error) => {
              assert.ok(error instanceof Error);
              assert.equal(
                error.message,
                `publish run.json: complete candidate retained at ${retained}: renameat fixed-candidate run.json: Access is denied.`,
              );
              assert.ok(error.cause instanceof FilesystemError);
              assert.equal(error.cause.op, "renameat");
              assert.equal(error.cause.path, "fixed-candidate run.json");
              assert.equal(error.cause.kind, "permission");
              assert.ok(error.cause.cause instanceof WindowsPublicationError);
              assert.equal(error.cause.cause.nativeCode, 5);
              return true;
            },
          );
          assert.deepEqual(await held.read(), oldData);
          assert.deepEqual(await fs.readFile(final), oldData);
          let retainedBytes: Buffer | undefined;
          await assert.doesNotReject(async () => {
            retainedBytes = await fs.readFile(retained);
          });
          assert.deepEqual(retainedBytes, newData);
          assert.deepEqual(modes, [0o600]);
          assert.equal(candidates, 1);
          assert.equal(rootCloses, 1);
          assert.deepEqual((await fs.readdir(directory)).sort(), [
            candidate,
            "run.json",
          ]);
        },
      );
      assert.throws(() => process.kill(holder, 0), { code: "ESRCH" });
      // The failed publication has completed; retry its retained file, without another producer call.
      windowsRename(retained, final);
      assert.deepEqual(await fs.readFile(final), newData);
      await assert.rejects(fs.stat(retained), { code: "ENOENT" });
      assert.deepEqual(await fs.readdir(directory), ["run.json"]);
      assert.equal(candidates, 1);
      assert.equal(rootCloses, 1);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  },
);

test("negative: invalid SystemRoot throws WindowsPublicationCapabilityError", () => {
  assert.throws(
    () => windowsRename("C:\\a", "C:\\b", { systemRoot: "relative" }),
    WindowsPublicationCapabilityError,
  );
  assert.throws(
    () => windowsLink("C:\\a", "C:\\b", { systemRoot: "" }),
    WindowsPublicationCapabilityError,
  );
});
