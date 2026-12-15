import { test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { ENV_VAR, evalsHome, reserve, runDir } from "./evalroot.ts";

const windows = process.platform === "win32";

function withTemp(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "agentics-evalroot-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function withProcessHome(value: string, run: () => void): void {
  const previous = process.env[ENV_VAR];
  process.env[ENV_VAR] = value;
  try {
    run();
  } finally {
    if (previous === undefined) delete process.env[ENV_VAR];
    else process.env[ENV_VAR] = previous;
  }
}

const cacheRefusal = (cause: string) =>
  `no user cache directory for eval evidence (${cause}); set AGENTICS_EVALS_HOME to an absolute path`;

test("the override variable is AGENTICS_EVALS_HOME", () => {
  assert.equal(ENV_VAR, "AGENTICS_EVALS_HOME");
});

// oracle: TestEvalRootOverride
test("an absolute AGENTICS_EVALS_HOME is returned cleaned and nothing is created", () => {
  withTemp((dir) => {
    const home = join(dir, "home");
    const spelled = `${home}${windows ? "\\" : "/"}a${windows ? "\\" : "/"}..${windows ? "\\" : "/"}b${windows ? "\\" : "/"}`;
    assert.equal(
      evalsHome({ AGENTICS_EVALS_HOME: spelled }, "linux"),
      join(home, "b"),
    );
    assert.equal(existsSync(home), false);
  });
});

// oracle: TestEvalRootRejectsRelative
test("negative: a relative AGENTICS_EVALS_HOME is refused with the Go text", () => {
  const value = join("rel", "evals");
  assert.throws(() => evalsHome({ AGENTICS_EVALS_HOME: value }), {
    message: `AGENTICS_EVALS_HOME must be an absolute path, got ${windows ? '"rel\\\\evals"' : '"rel/evals"'}`,
  });
});

test("negative: AGENTICS_EVALS_HOME absoluteness follows Go rather than node:path", () => {
  const refused = windows ? ["\\rel", "/rel", "C:rel"] : ["C:\\x"];
  for (const value of refused)
    assert.throws(
      () => evalsHome({ AGENTICS_EVALS_HOME: value }, "linux"),
      /^Error: AGENTICS_EVALS_HOME must be an absolute path, got "/,
      value,
    );
});

test("an empty AGENTICS_EVALS_HOME counts as unset", () => {
  withTemp((dir) => {
    assert.equal(
      evalsHome({ AGENTICS_EVALS_HOME: "", XDG_CACHE_HOME: dir }, "linux"),
      join(dir, "agentics", "evals"),
    );
  });
});

// oracle: TestEvalRootDefault (linux and other Unix)
test("linux: XDG_CACHE_HOME wins over HOME/.cache", () => {
  withTemp((dir) => {
    const xdg = join(dir, "xdg");
    const home = join(dir, "home");
    assert.equal(
      evalsHome({ XDG_CACHE_HOME: xdg, HOME: home }, "linux"),
      join(xdg, "agentics", "evals"),
    );
    assert.equal(
      evalsHome({ XDG_CACHE_HOME: "", HOME: home }, "linux"),
      join(home, ".cache", "agentics", "evals"),
    );
    assert.equal(existsSync(xdg) || existsSync(home), false);
  });
});

test("negative: linux refuses a relative XDG_CACHE_HOME", () => {
  assert.throws(
    () => evalsHome({ XDG_CACHE_HOME: "rel", HOME: tmpdir() }, "linux"),
    { message: cacheRefusal("path in $XDG_CACHE_HOME is relative") },
  );
});

test("negative: linux refuses when neither XDG_CACHE_HOME nor HOME is set", () => {
  assert.throws(() => evalsHome({ HOME: "" }, "linux"), {
    message: cacheRefusal("neither $XDG_CACHE_HOME nor $HOME are defined"),
  });
});

// oracle: TestEvalRootDefault (darwin and ios)
test("darwin: HOME/Library/Caches, ignoring XDG_CACHE_HOME", () => {
  withTemp((dir) => {
    for (const platform of ["darwin", "ios"])
      assert.equal(
        evalsHome({ HOME: dir, XDG_CACHE_HOME: join(dir, "xdg") }, platform),
        join(dir, "Library", "Caches", "agentics", "evals"),
      );
  });
});

test("negative: darwin refuses an unset HOME", () => {
  assert.throws(() => evalsHome({ XDG_CACHE_HOME: tmpdir() }, "darwin"), {
    message: cacheRefusal("$HOME is not defined"),
  });
});

// oracle: TestEvalRootDefault (windows)
test("win32: LocalAppData, looked up case-insensitively", () => {
  withTemp((dir) => {
    assert.equal(
      evalsHome({ LOCALAPPDATA: dir, HOME: join(dir, "home") }, "win32"),
      join(dir, "agentics", "evals"),
    );
    assert.equal(
      evalsHome({ LocalAppData: dir }, "win32"),
      join(dir, "agentics", "evals"),
    );
    const home = join(dir, "override");
    assert.equal(evalsHome({ agentics_evals_home: home }, "win32"), home);
  });
});

test("negative: win32 refuses an unset LocalAppData", () => {
  assert.throws(
    () => evalsHome({ HOME: tmpdir(), LocalAppData: "" }, "win32"),
    {
      message: cacheRefusal("%LocalAppData% is not defined"),
    },
  );
});

test("negative: lookup is exact off win32", () => {
  assert.throws(() => evalsHome({ home: tmpdir() }, "linux"), {
    message: cacheRefusal("neither $XDG_CACHE_HOME nor $HOME are defined"),
  });
});

// oracle: TestEvalRootRunDirLayout
test("runDir names the UTC stamp and verb under the home", () => {
  withTemp((dir) => {
    const now = new Date("2026-09-29T10:15:00.999+02:00");
    const got = runDir("skills", "forge", "cycle", now, {
      AGENTICS_EVALS_HOME: dir,
    });
    assert.equal(got, join(dir, "skills", "forge", "20260929T081500Z-cycle"));
    assert.equal(existsSync(join(dir, "skills")), false);
  });
});

test("negative: runDir propagates an evalsHome refusal", () => {
  assert.throws(
    () =>
      runDir("skills", "forge", "cycle", new Date(), {
        AGENTICS_EVALS_HOME: "rel",
      }),
    { message: 'AGENTICS_EVALS_HOME must be an absolute path, got "rel"' },
  );
});

// oracle: TestEvalRootOverride (process environment)
test("runDir and evalsHome default to the process environment", () => {
  withTemp((dir) => {
    withProcessHome(dir, () => {
      assert.equal(evalsHome(), dir);
      assert.equal(
        runDir(
          "skills",
          "forge",
          "trigger",
          new Date(Date.UTC(2026, 0, 2, 3, 4, 5)),
        ),
        join(dir, "skills", "forge", "20260102T030405Z-trigger"),
      );
    });
  });
});

test("negative: an explicit env wins over the process environment", () => {
  withTemp((dir) => {
    const explicit = join(dir, "explicit");
    withProcessHome(join(dir, "process"), () => {
      assert.equal(evalsHome({ AGENTICS_EVALS_HOME: explicit }), explicit);
      assert.equal(
        runDir("skills", "forge", "cycle", new Date(0), {
          AGENTICS_EVALS_HOME: explicit,
        }),
        join(explicit, "skills", "forge", "19700101T000000Z-cycle"),
      );
    });
  });
});

// oracle: TestEvalRootReserveIsExclusive
test("negative: reserve hands each call its own directory", () => {
  withTemp((root) => {
    const dir = join(root, "skills", "forge", "20260929T081500Z-cycle");
    const got = [reserve(dir), reserve(dir), reserve(dir)];
    assert.deepEqual(got, [dir, `${dir}-2`, `${dir}-3`]);
    for (const reserved of got) assert.ok(statSync(reserved).isDirectory());
  });
});

// Each worker loads the module, then blocks on a shared barrier so every reserve call starts together.
const reserveWorker = `
const { parentPort, workerData } = require("node:worker_threads");
import(workerData.module).then(({ reserve }) => {
  const barrier = new Int32Array(workerData.barrier);
  parentPort.postMessage({ ready: true });
  Atomics.wait(barrier, 0, 0);
  try {
    parentPort.postMessage({ reserved: reserve(workerData.dir) });
  } catch (error) {
    parentPort.postMessage({ error: String(error) });
  }
});
`;

// oracle: TestEvalRootReserveConcurrent
test("negative: concurrent reserve calls never hand one directory to two runs", async () => {
  const root = mkdtempSync(join(tmpdir(), "agentics-evalroot-"));
  try {
    const dir = join(root, "skills", "forge", "20260929T081500Z-trigger");
    const runs = 8;
    const barrier = new SharedArrayBuffer(4);
    const module = new URL("./evalroot.ts", import.meta.url).href;
    let ready = 0;
    const results = await Promise.all(
      Array.from({ length: runs }, () => {
        const worker = new Worker(reserveWorker, {
          eval: true,
          workerData: { module, barrier, dir },
        });
        return new Promise<{ reserved?: string; error?: string }>(
          (settle, fail) => {
            worker.on("error", fail);
            worker.on("message", (message) => {
              if (!message.ready) {
                settle(message);
                return;
              }
              if (++ready < runs) return;
              const flag = new Int32Array(barrier);
              Atomics.store(flag, 0, 1);
              Atomics.notify(flag, 0);
            });
          },
        ).finally(() => worker.terminate());
      }),
    );
    const reserved = results.map((result) => {
      assert.equal(result.error, undefined);
      return result.reserved!;
    });
    assert.equal(new Set(reserved).size, runs, reserved.join("\n"));
    for (const one of reserved) assert.ok(statSync(one).isDirectory());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("reserve skips a regular file holding the name", () => {
  withTemp((root) => {
    const dir = join(root, "run");
    writeFileSync(dir, "");
    assert.equal(reserve(dir), `${dir}-2`);
  });
});

test(
  "reserve creates the directory with mode 0700",
  { skip: windows && "Windows ignores POSIX mode bits, as Go does" },
  () => {
    withTemp((root) => {
      const reserved = reserve(join(root, "a", "b", "run"));
      assert.equal(statSync(reserved).mode & 0o777, 0o700);
      assert.equal(statSync(join(root, "a", "b")).mode & 0o777, 0o700);
    });
  },
);

test("negative: reserve reports a parent that cannot be created", () => {
  withTemp((root) => {
    writeFileSync(join(root, "file"), "");
    assert.throws(
      () => reserve(join(root, "file", "sub", "run")),
      (error) => {
        assert.ok(error instanceof Error);
        assert.match(
          error.message,
          /^create eval evidence directory: mkdir .+: .+/,
        );
        assert.ok(error.cause instanceof Error);
        return true;
      },
    );
  });
});

test("negative: reserve reports a candidate failure other than an existing name", () => {
  withTemp((root) => {
    const dir = join(root, "x".repeat(300));
    assert.throws(
      () => reserve(dir),
      (error) => {
        assert.ok(error instanceof Error);
        assert.ok(
          error.message.startsWith(`reserve run directory: mkdir ${dir}: `),
          error.message,
        );
        assert.ok(!error.message.endsWith("all exist"), error.message);
        return true;
      },
    );
  });
});

test("negative: reserve stops after 1000 occupied names", () => {
  withTemp((root) => {
    const dir = join(root, "run");
    mkdirSync(dir);
    for (let n = 2; n <= 1000; n++) mkdirSync(`${dir}-${n}`);
    assert.throws(() => reserve(dir), {
      message: `reserve run directory: ${dir} through -1000 all exist`,
    });
    assert.equal(existsSync(`${dir}-1001`), false);
  });
});
