import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  linkSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  offlineHookImage,
  writeOfflineHookImage,
} from "../testing/hook-sandbox-double.ts";
import { loadHookInputs, verifyHookImage } from "./hook-inputs.ts";
import {
  HOOK_BINARY_LIMIT,
  HOOK_JSON_LIMIT,
  verifyHookProfile,
  workspaceHookDefinition,
} from "./hook-profile.ts";

const windows = process.platform === "win32";
const supported =
  (windows && process.arch === "x64") ||
  (process.platform === "darwin" && process.arch === "arm64");
const native = { skip: !supported && "requires Windows x64 or macOS arm64" };

test("hook preflight requires an explicit source even for a self-contained packet", async () => {
  await assert.rejects(
    loadHookInputs({ env: {}, protectedRoots: [process.cwd()] }),
    {
      message: "invalid workspace hook source root",
    },
  );
});

function directories(t: TestContext) {
  const base = mkdtempSync(join(realpathSync.native(tmpdir()), "hook inputs "));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "trusted");
  const packet = join(base, "packet");
  const checkout = join(base, "checkout");
  for (const dir of [root, packet, checkout]) mkdirSync(dir);
  const env: NodeJS.ProcessEnv = {
    AGENTICS_EVAL_WORKSPACE_SOURCE_ROOT: packet,
    AGENTICS_EVAL_WORKSPACE_HOOK_ROOT: root,
    AGENTICS_EVAL_WORKSPACE_HOOK_SHA256: "0".repeat(64),
  };
  return {
    base,
    root,
    packet,
    checkout,
    env,
    options: { env, protectedRoots: [packet] },
  };
}

test(
  "source must be an accessible local directory and agree with checkout",
  native,
  async (t) => {
    const { base, env, options, checkout, packet } = directories(t);
    const link = join(base, "link");
    symlinkSync(packet, link, windows ? "junction" : "dir");
    const expected = { message: "invalid workspace hook source root" };
    await assert.rejects(
      loadHookInputs({ ...options, hostRepoRoot: checkout }),
      expected,
    );
    for (const source of [
      "relative",
      join(base, "missing"),
      link,
      packet + ":stream",
      windows ? "\\\\server\\share" : "//network/share",
      base + "/../" + packet,
    ]) {
      env.AGENTICS_EVAL_WORKSPACE_SOURCE_ROOT = source;
      await assert.rejects(loadHookInputs(options), expected);
    }
    await assert.rejects(
      loadHookInputs({
        ...options,
        env: {},
        hostRepoRoot: packet,
        exportedSourceRoot: link,
      }),
      expected,
    );
    if (windows)
      await assert.rejects(
        loadHookInputs({
          ...options,
          env: {
            ...env,
            agentics_eval_workspace_source_root: packet,
            AGENTICS_EVAL_WORKSPACE_SOURCE_ROOT: packet,
          },
        }),
        expected,
      );
  },
);

test(
  "dedicated root refuses aliases, reparse components and overlap in either direction",
  native,
  async (t) => {
    const { env, base, root, packet, checkout, options } = directories(t);
    const link = join(base, "alias");
    const inside = join(root, "inside");
    mkdirSync(inside);
    symlinkSync(root, link, windows ? "junction" : "dir");
    const expected = { message: "invalid workspace hook root" };
    for (const path of [
      undefined,
      "relative",
      root + ":stream",
      windows ? "\\\\server\\share" : "//remote/path",
      packet,
      base,
      link,
      join(link, "inside"),
    ]) {
      await assert.rejects(
        loadHookInputs({
          ...options,
          env: { ...env, AGENTICS_EVAL_WORKSPACE_HOOK_ROOT: path },
        }),
        expected,
      );
    }
    for (const protectedRoot of [
      base,
      root,
      inside,
      root.toUpperCase(),
      link,
    ]) {
      await assert.rejects(
        loadHookInputs({
          ...options,
          protectedRoots: [checkout, protectedRoot],
        }),
        expected,
      );
    }
    await assert.rejects(
      loadHookInputs({ ...options, exportedSourceRoot: inside }),
      expected,
    );
    await assert.rejects(
      loadHookInputs({
        ...options,
        hostRepoRoot: checkout,
        env: { AGENTICS_EVAL_WORKSPACE_HOOK_ROOT: checkout },
      }),
      expected,
    );
    if (windows)
      await assert.rejects(
        loadHookInputs({
          ...options,
          env: { ...env, agentics_eval_workspace_hook_root: root },
        }),
        expected,
      );
  },
);

function sha(bytes: Buffer | string) {
  return createHash("sha256").update(bytes).digest("hex");
}
const executable = windows ? "agx.exe" : "agx";
function profileInputs(binary: Buffer, platform: NodeJS.Platform) {
  const review = Buffer.from(
    JSON.stringify({ key: "private key", trustedHash: "private review" }),
  );
  const binarySha256 = sha(binary);
  const config = Buffer.from(
    JSON.stringify({
      version: 1,
      provider: "codex",
      event: "PreToolUse",
      matcher: "*",
      platform,
      definitionSha256: sha(workspaceHookDefinition()),
      binarySha256,
      reviewSha256: sha(review),
    }),
  );
  return {
    config,
    configSha256: sha(config),
    review,
    binary,
    binarySha256,
    platform,
  };
}
function pin(root: string, env: NodeJS.ProcessEnv) {
  const { config, configSha256, review, binarySha256 } = profileInputs(
    readFileSync(join(root, executable)),
    process.platform,
  );
  env.AGENTICS_EVAL_WORKSPACE_HOOK_SHA256 = configSha256;
  writeFileSync(join(root, "review.json"), review);
  writeFileSync(join(root, "hook.json"), config);
  return { config, review, binarySha256 };
}
test(
  "pinning an explicit packet-as-source returns independent private copies after complete input replacement",
  native,
  async (t) => {
    const { options, base, env, packet, root, checkout } = directories(t);
    writeOfflineHookImage(join(root, executable), process.platform);
    const pins = pin(root, env);
    const inputs = await loadHookInputs(options);
    assert.ok(inputs, "expected pinned inputs");
    assert.equal(inputs.sourceRoot, packet);
    assert.equal(inputs.profile.binarySha256, pins.binarySha256);
    renameSync(root, join(base, "before"));
    mkdirSync(root);
    for (const name of [executable, "hook.json", "review.json"])
      writeFileSync(join(root, name), "replacement");
    const first = inputs.copyBytes();
    for (const bytes of Object.values(first)) {
      assert.equal(
        bytes.buffer.byteLength,
        bytes.length,
        "each caller owns the full backing store",
      );
      bytes.fill(0);
    }
    const next = inputs.copyBytes();
    assert.equal(sha(next.binary), pins.binarySha256);
    assert.deepEqual(next.config, pins.config);
    assert.deepEqual(next.review, pins.review);
    inputs.assertSeparate(checkout);
    for (const candidate of [base, root, join(base, "before")])
      assert.throws(() => inputs.assertSeparate(candidate), {
        message: "invalid workspace hook root",
      });
  },
);

test(
  "individual inputs must be bounded regular single-link files with sanitized refusals",
  native,
  async (t) => {
    const { root, options, env, base } = directories(t);
    writeOfflineHookImage(join(root, executable), process.platform);
    pin(root, env);
    for (const [name, category, limit] of [
      ["hook.json", "configuration", HOOK_JSON_LIMIT],
      ["review.json", "review", HOOK_JSON_LIMIT],
      [executable, "binary", HOOK_BINARY_LIMIT],
    ] as const) {
      const path = join(root, name),
        backup = join(base, "private sentinel");
      const expected = { message: "invalid workspace hook " + category };
      renameSync(path, backup);
      linkSync(backup, path);
      await assert.rejects(loadHookInputs(options), expected);
      unlinkSync(path);
      await assert.rejects(loadHookInputs(options), expected);
      symlinkSync(windows ? base : backup, path, windows ? "junction" : "file");
      await assert.rejects(loadHookInputs(options), expected);
      unlinkSync(path);
      mkdirSync(path);
      await assert.rejects(loadHookInputs(options), expected);
      rmSync(path, { recursive: true });
      writeFileSync(path, "", { mode: 0o700 });
      await assert.rejects(loadHookInputs(options), expected);
      truncateSync(path, limit + 1);
      await assert.rejects(loadHookInputs(options), expected);
      unlinkSync(path);
      renameSync(backup, path);
    }
  },
);

test(
  "a matching digest cannot authorize malformed, foreign or non-executable images",
  native,
  async (t) => {
    const { root, options, env } = directories(t);
    const file = join(root, executable);
    const runtime = offlineHookImage(process.platform);
    writeOfflineHookImage(file, process.platform);
    pin(root, env);
    await loadHookInputs(options);
    const machine = windows ? runtime.readUInt32LE(0x3c) + 4 : 4;
    const flags = windows ? machine + 18 : 12;
    const originalMachine = runtime.readUInt16LE(machine);
    const expected = { message: "invalid workspace hook binary" };
    const rejected = async (image: Buffer, mode = 0o700) => {
      writeFileSync(file, image);
      chmodSync(file, mode);
      pin(root, env);
      await assert.rejects(loadHookInputs(options), expected);
    };
    await rejected(Buffer.from("#!/bin/sh"));
    await rejected(runtime.subarray(0, flags + 2));
    if (!windows) await rejected(runtime, 0o600);
    if (windows) {
      const subsystem = machine + 20 + 68;
      const original = runtime.readUInt16LE(subsystem);
      runtime.writeUInt16LE(10, subsystem); // IMAGE_SUBSYSTEM_EFI_APPLICATION
      await rejected(runtime);
      runtime.writeUInt16LE(original, subsystem);
    }
    runtime.writeUInt16LE(windows ? 0xaa64 : 7, machine);
    await rejected(runtime);
    runtime.writeUInt16LE(originalMachine, machine);
    runtime.writeUInt16LE(windows ? 0x2002 : 6, flags);
    await rejected(runtime);
  },
);

test(
  "operator pin, registration, review and image must all match before use",
  native,
  async (t) => {
    const { env, options, root, checkout } = directories(t);
    const path = join(root, executable);
    writeFileSync(path, "image", { mode: 0o700 });
    pin(root, env);
    delete env.AGENTICS_EVAL_WORKSPACE_SOURCE_ROOT;
    const request = { ...options, hostRepoRoot: checkout };
    const configError = { message: "invalid workspace hook configuration" };
    if (windows)
      await assert.rejects(
        loadHookInputs({
          ...request,
          env: {
            ...env,
            agentics_eval_workspace_hook_sha256:
              env.AGENTICS_EVAL_WORKSPACE_HOOK_SHA256,
          },
        }),
        configError,
      );
    for (const pin of [undefined, "invalid", "0".repeat(64)]) {
      await assert.rejects(
        loadHookInputs({
          ...request,
          env: { ...env, AGENTICS_EVAL_WORKSPACE_HOOK_SHA256: pin },
        }),
        configError,
      );
    }
    const configPath = join(root, "hook.json");
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    config.definitionSha256 = "0".repeat(64);
    writeFileSync(configPath, JSON.stringify(config));
    env.AGENTICS_EVAL_WORKSPACE_HOOK_SHA256 = sha(readFileSync(configPath));
    await assert.rejects(loadHookInputs(request), {
      message: "invalid workspace hook definition",
    });
    pin(root, env);
    writeFileSync(
      join(root, "review.json"),
      JSON.stringify({ key: "substitute", trustedHash: "changed" }),
    );
    await assert.rejects(loadHookInputs(request), {
      message: "invalid workspace hook review",
    });
    pin(root, env);
    writeFileSync(path, "substitute");
    await assert.rejects(loadHookInputs(request), {
      message: "invalid workspace hook binary",
    });
  },
);

test(
  "operator arguments are captured together before the first input read",
  native,
  async (t) => {
    const { options, env, root } = directories(t);
    writeOfflineHookImage(join(root, executable), process.platform);
    const pins = pin(root, env);
    const pending = loadHookInputs(options);
    env.AGENTICS_EVAL_WORKSPACE_HOOK_SHA256 = "0".repeat(64);
    assert.equal((await pending).profile.binarySha256, pins.binarySha256);
  },
);

// Synthetic, never executed. Include an executable segment and LC_MAIN so
// the target command is the only difference between accepted and refused images.
function machImage(targets: number[][]) {
  const image = Buffer.alloc(512);
  const commands = [[0x19, 72], [0x80000028, 24, 400], ...targets];
  image.writeUInt32LE(0xfeedfacf, 0);
  image.writeUInt32LE(0x0100000c, 4);
  image.writeUInt32LE(2, 12);
  image.writeUInt32LE(commands.length, 16);
  let offset = 32;
  for (const words of commands) {
    words.forEach((value, index) =>
      image.writeUInt32LE(value, offset + index * 4),
    );
    offset += words[1]!;
  }
  image.writeUInt32LE(offset - 32, 20);
  image.writeBigUInt64LE(BigInt(image.length), 32 + 48);
  image.writeUInt32LE(5, 32 + 60);
  return image;
}

test("an arm64 Mach-O requires one valid macOS target even when every digest matches", () => {
  const mac = [0x32, 24, 1, 0x000b0000];
  const legacy = [0x24, 16, 0x000b0000];
  const ios = [0x32, 24, 2, 0x000b0000];
  function verifiedImage(targets: number[][]) {
    const binary = machImage(targets);
    const profile = verifyHookProfile(profileInputs(binary, "darwin"));
    return () => verifyHookImage(profile.platform, binary);
  }
  assert.doesNotThrow(verifiedImage([mac]));
  assert.doesNotThrow(verifiedImage([legacy]));
  for (const targets of [
    [ios],
    [],
    [mac, ios],
    [mac, legacy],
    [mac, mac],
    [[0x32, 24, 99, 0x000b0000]],
    [[0x32, 16, 1, 0x000b0000]],
    [[...mac, 0, 1]],
    [[0x24, 8]],
    [[0x24, 16, 0]],
    ...[0x25, 0x2f, 0x30].map((command) => [mac, [command, 16, 0x000b0000]]),
  ]) {
    assert.throws(
      verifiedImage(targets),
      { message: "invalid workspace hook binary" },
      JSON.stringify(targets),
    );
  }
});

test("offline synthetic fixture images satisfy native PE32+ and arm64 Mach-O checks within HOOK_BINARY_LIMIT", () => {
  for (const platform of ["win32", "darwin"] as const) {
    const binary = offlineHookImage(platform);
    assert.ok(binary.length > 0 && binary.length <= HOOK_BINARY_LIMIT);
    const profile = verifyHookProfile(profileInputs(binary, platform));
    assert.doesNotThrow(() => verifyHookImage(profile.platform, binary));
  }
});

test(
  "repeated and concurrent hook input loads isolate reused scratch buffers across valid and rejected calls",
  native,
  async (t) => {
    const { options, env, root, checkout, base } = directories(t);
    writeOfflineHookImage(join(root, executable), process.platform);
    const pins = pin(root, env);
    const alias = join(base, "alias");
    symlinkSync(root, alias, windows ? "junction" : "dir");

    const results = await Promise.all([
      loadHookInputs(options),
      assert.rejects(
        loadHookInputs({
          ...options,
          env: { ...env, AGENTICS_EVAL_WORKSPACE_HOOK_ROOT: alias },
        }),
        { message: "invalid workspace hook root" },
      ),
      loadHookInputs(options),
      loadHookInputs(options),
    ]);
    for (const inputs of [results[0], results[2], results[3]]) {
      assert.equal(inputs.profile.binarySha256, pins.binarySha256);
      assert.equal(sha(inputs.copyBytes().binary), pins.binarySha256);
      inputs.assertSeparate(checkout);
      assert.throws(() => inputs.assertSeparate(root), {
        message: "invalid workspace hook root",
      });
    }
  },
);

test(
  "macOS hook input loading memoizes libSystem.B.dylib and its three koffi bindings across repeated calls",
  { skip: !(process.platform === "darwin" && process.arch === "arm64") },
  async (t) => {
    const { base, root, packet, checkout, env } = directories(t);
    writeOfflineHookImage(join(root, executable), "darwin");
    const pins = pin(root, env);
    const preload = join(base, "count-koffi.cjs");
    const probe = join(base, "probe.mjs");
    const countsFile = join(base, "counts.json");
    const koffiPath = createRequire(import.meta.url).resolve("koffi");

    writeFileSync(
      preload,
      `const fs = require("node:fs");
const koffi = require(${JSON.stringify(koffiPath)});
const counts = { loads: 0, funcs: 0 };
const origLoad = koffi.load;
koffi.load = function (path, ...rest) {
  const lib = origLoad.call(this, path, ...rest);
  if (path === "/usr/lib/libSystem.B.dylib") {
    counts.loads++;
    const origFunc = lib.func;
    lib.func = function (...args) {
      counts.funcs++;
      return origFunc.apply(this, args);
    };
  }
  return lib;
};
process.on("exit", () => {
  fs.writeFileSync(${JSON.stringify(countsFile)}, JSON.stringify(counts));
});`,
    );
    writeFileSync(
      probe,
      `import assert from "node:assert/strict";
import { loadHookInputs } from ${JSON.stringify(new URL("./hook-inputs.ts", import.meta.url).href)};
const options = {
  env: ${JSON.stringify(env)},
  protectedRoots: [${JSON.stringify(packet)}],
};
for (let i = 0; i < 3; i++) {
  const inputs = await loadHookInputs(options);
  assert.equal(inputs.profile.binarySha256, ${JSON.stringify(pins.binarySha256)});
  inputs.assertSeparate(${JSON.stringify(checkout)});
}`,
    );

    const child = spawn(process.execPath, ["--require", preload, probe], {
      stdio: "pipe",
    });
    const stderr: Buffer[] = [];
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    const code = await new Promise<number | null>((resolve) =>
      child.once("exit", (status) => resolve(status)),
    );
    assert.equal(code, 0, Buffer.concat(stderr).toString("utf8"));
    const counts = JSON.parse(readFileSync(countsFile, "utf8")) as {
      loads: number;
      funcs: number;
    };
    assert.deepEqual(counts, { loads: 1, funcs: 3 });
  },
);
