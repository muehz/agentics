import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  createOfflineHookAdapter,
  offlineHookExecutable,
  type HookCheck,
} from "../provider/hook-policy.ts";
import { removeWorkspaceTree } from "./cleanup.ts";
import type { HookBridgeContext } from "./hook-bridge.ts";
import type { HookInputs } from "./hook-inputs.ts";
import { readHookJournal } from "./hook-journal.ts";
import { verifyHookProfile, workspaceHookDefinition } from "./hook-profile.ts";
import { prepareHookStage } from "./hook-stage.ts";

function digest(value: string | Buffer) {
  return createHash("sha256").update(value).digest("hex");
}

function fixture(t: TestContext) {
  const base = mkdtempSync(join(realpathSync.native(tmpdir()), "hook stage "));
  t.after(() => removeWorkspaceTree(base));
  const sourceRoot = join(base, "source");
  const packet = join(base, "reader packet");
  const rootDir = join(base, "workspace");
  const repoDir = join(rootDir, "repo");
  const homeDir = join(rootDir, "home");
  const temp = join(base, "temp");
  for (const dir of [sourceRoot, packet, rootDir, repoDir, homeDir, temp])
    mkdirSync(dir);
  writeFileSync(join(homeDir, "auth.json"), "private login");
  writeFileSync(join(homeDir, "config.toml"), "private settings");

  const platform = process.platform === "win32" ? "win32" : "darwin";
  const definition = workspaceHookDefinition();
  const record = { key: "review id", trustedHash: "review hash" };
  const binary = Buffer.from("inert offline guard");
  const review = Buffer.from(JSON.stringify(record));
  const config = Buffer.from(
    JSON.stringify({
      version: 1,
      provider: "codex",
      event: "PreToolUse",
      matcher: "*",
      platform,
      definitionSha256: digest(definition),
      binarySha256: digest(binary),
      reviewSha256: digest(review),
    }),
  );
  const profile = verifyHookProfile({
    platform,
    config,
    configSha256: digest(config),
    binary,
    review,
  });
  const inputs: HookInputs = {
    sourceRoot,
    profile,
    assertSeparate() {},
    copyBytes: () => ({
      binary: Buffer.from(binary),
      review: Buffer.from(review),
      config: Buffer.from(config),
    }),
  };
  const checks: HookCheck[] = [];
  function discover(check: HookCheck) {
    checks.push(check);
    return {
      ...check,
      contained: true,
      registrations: [
        {
          definition: readFileSync(join(check.home, "hooks.json"), "utf8"),
          review: record,
          trusted: true,
          synchronous: true,
        },
      ],
    };
  }
  const options = {
    inputs,
    adapter: createOfflineHookAdapter(discover),
    executable: offlineHookExecutable,
    tempDir: async () => temp,
  };
  return {
    workspace: { rootDir, repoDir, homeDir },
    packet,
    temp,
    options,
    checks,
    discover,
    binary,
    config,
    review,
  };
}

test("probe is released before two attempts install the same registration in independent private homes", async (t) => {
  const { workspace, packet, temp, options, checks, binary, config, review } =
    fixture(t);
  const factory = await prepareHookStage(options);
  assert.ok(factory, "expected a factory for private per-attempt hook homes");
  assert.deepEqual(readdirSync(temp), []);
  assert.equal(checks[0]?.home, factory.probe.home);
  assert.ok(!existsSync(factory.probe.home));
  const [a, b] = await Promise.all([
    factory.stage(workspace),
    factory.stage(workspace),
  ]);
  assert.notEqual(a.home, b.home);
  assert.notEqual(a.journal.id, b.journal.id);
  assert.notEqual(a.journal.directory, b.journal.directory);
  for (const stage of [a, b]) {
    assert.equal(dirname(stage.privateDir), workspace.rootDir);
    assert.equal(dirname(stage.home), stage.privateDir);
    assert.deepEqual(readdirSync(stage.home), ["hooks.json"]);
    assert.equal(
      readFileSync(join(stage.home, "hooks.json"), "utf8"),
      workspaceHookDefinition(),
    );
    assert.deepEqual(
      readFileSync(join(stage.privateDir, "review.json")),
      review,
    );
    assert.deepEqual(readFileSync(join(stage.privateDir, "hook.json")), config);
    const ephemeralPacket = join(workspace.rootDir, "staged-packet");
    const capability = stage.bindTurn(1, 12345, [packet], [ephemeralPacket]);
    assert.equal(capability.home, stage.home);
    const context: HookBridgeContext = JSON.parse(
      readFileSync(join(stage.privateDir, "turn.json"), "utf8"),
    );
    assert.equal(context.turn, 1);
    assert.equal(context.deadlineMs, 12345);
    assert.deepEqual(context.journal, stage.journal);
    assert.equal(readHookJournal(stage.journal, 1).status, "unobserved");
    assert.equal(context.guardHome, join(stage.privateDir, "guard"));
    assert.deepEqual(readdirSync(context.guardHome), []);
    assert.deepEqual(readdirSync(join(stage.privateDir, "tmp")), []);
    assert.equal(context.repoDir, workspace.repoDir);
    assert.equal(
      context.binary,
      join(stage.privateDir, process.platform === "win32" ? "agx.exe" : "agx"),
    );
    assert.deepEqual(readFileSync(context.binary), binary);
    assert.equal(statSync(context.binary).mode & 0o222, 0);
    assert.equal(context.sandbox.command, process.execPath);
    const args = context.sandbox.args.join(" ");
    for (const path of [stage.privateDir, workspace.homeDir, ephemeralPacket])
      assert.ok(args.includes(JSON.stringify(path) + '="none"'), path);
    for (const path of [options.inputs.sourceRoot, packet]) {
      const hasNone = args.includes(JSON.stringify(path) + '="none"');
      assert.equal(hasNone, process.platform !== "win32", path);
    }
    assert.ok(args.includes(JSON.stringify(context.guardHome) + '="write"'));
    assert.ok(args.includes(JSON.stringify(context.binary) + '="read"'));
    assert.ok(args.includes("--ignore-user-config"));
    assert.ok(args.includes("--ignore-rules"));
    assert.ok(args.includes("network={enabled=false}"));
    assert.ok(args.includes('":workspace_roots"={"."="read",".git"="read"}'));
  }
  assert.deepEqual(
    checks.map((c) => c.phase),
    ["probe", "turn", "turn"],
  );
  assert.deepEqual(readdirSync(workspace.repoDir), []);
  assert.deepEqual(readdirSync(packet), []);
  await Promise.all([a.release(), a.release()]);
  assert.ok(!existsSync(a.privateDir));
  assert.ok(existsSync(b.privateDir));
  await b.release();
  assert.deepEqual(readdirSync(workspace.rootDir).sort(), ["home", "repo"]);
});

test("every partial installation is removed on separation failure or exclusive-creation collision", async (t) => {
  const { workspace, options, packet, temp, binary, config, review } =
    fixture(t);
  const pinned = options.inputs.copyBytes;
  let collision = "";
  let copies = 0;
  const checked: string[] = [];
  options.inputs.assertSeparate = (...roots) => {
    checked.push(...roots);
    for (const dir of roots) {
      if (dir === workspace.rootDir && collision === "overlap")
        throw new Error("PRIVATE_SENTINEL");
      if (dirname(dir) === workspace.rootDir && collision !== "overlap")
        writeFileSync(join(dir, collision), "preexisting");
    }
  };
  options.inputs.copyBytes = () => {
    copies++;
    return pinned();
  };
  const factory = await prepareHookStage(options);
  const before = copies;
  for (const name of [
    "overlap",
    "journal",
    "codex",
    "guard",
    "tmp",
    process.platform === "win32" ? "agx.exe" : "agx",
    "hook.json",
    "review.json",
  ]) {
    collision = name;
    await assert.rejects(
      factory.stage(workspace),
      { message: "workspace hook staging failed" },
      name,
    );
    if (name === "overlap") assert.equal(copies, before);
    assert.deepEqual(readdirSync(workspace.rootDir).sort(), ["home", "repo"]);
    assert.deepEqual(readdirSync(workspace.repoDir), []);
    assert.deepEqual(readdirSync(packet), []);
    assert.deepEqual(readdirSync(temp), []);
    assert.deepEqual(pinned(), { binary, config, review });
  }
  assert.ok(checked.includes(workspace.rootDir));
  assert.ok(checked.includes(dirname(factory.probe.home)));
});

test("per-turn discovery refuses a review bound to the probe location and late trust loss", async (t) => {
  const { workspace, options, checks, discover, packet, temp } = fixture(t);
  const reviewed = new Set<string>();
  const adapter = createOfflineHookAdapter((check) => {
    const found = discover(check);
    return {
      ...found,
      registrations: found.registrations.map((reg) => ({
        ...reg,
        trusted: reviewed.has(check.home),
      })),
    };
  });
  await assert.rejects(prepareHookStage({ ...options, adapter }), {
    message: "workspace hook discovery failed",
  });
  assert.deepEqual(readdirSync(temp), []);
  const factory = await prepareHookStage({
    ...options,
    adapter: createOfflineHookAdapter((check) => {
      if (check.phase === "probe") reviewed.add(check.home);
      return adapter.discover(check);
    }),
  });
  const failed = await factory.stage(workspace);
  assert.throws(() => failed.bindTurn(1, 0, [packet]), {
    message: "workspace hook discovery failed",
  });
  assert.ok(!existsSync(join(failed.privateDir, "turn.json")));
  assert.equal(readHookJournal(failed.journal, 1).status, "error");
  await failed.release();

  const stage = await factory.stage(workspace);
  reviewed.add(stage.home);
  const first = stage.bindTurn(1, 0, [packet]);
  const second = stage.bindTurn(2, 5000, [packet]);
  assert.notEqual(first, second);
  const path = join(stage.privateDir, "turn.json");
  const context: HookBridgeContext = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(context.turn, 2);
  assert.equal(context.deadlineMs, 5000);
  reviewed.delete(stage.home);
  assert.throws(() => stage.bindTurn(3, 0, [packet]), {
    message: "workspace hook discovery failed",
  });
  assert.deepEqual(
    checks.map((c) => c.phase),
    ["probe", "probe", "turn", "turn", "turn", "turn"],
  );
  assert.ok(!existsSync(path));
  assert.equal(readHookJournal(stage.journal, 3).status, "error");
  await stage.release();
});

test("only pinned read-only files survive setup and each fresh turn check", async (t) => {
  const { options, workspace, packet, temp } = fixture(t);
  const pinned = options.inputs.copyBytes;
  options.inputs.copyBytes = () => ({
    ...pinned(),
    binary: Buffer.from("unverified"),
  });
  await assert.rejects(prepareHookStage(options), {
    message: "workspace hook staging failed",
  });
  assert.deepEqual(readdirSync(temp), []);
  options.inputs.copyBytes = pinned;
  const factory = await prepareHookStage(options);
  for (const file of [
    "hook.json",
    "review.json",
    "codex/hooks.json",
    process.platform === "win32" ? "agx.exe" : "agx",
  ]) {
    const stage = await factory.stage(workspace);
    stage.bindTurn(1, 0, [packet]);
    const path = join(stage.privateDir, file);
    const original = readFileSync(path);
    chmodSync(path, 0o600);
    writeFileSync(path, Buffer.alloc(original.length, 42));
    chmodSync(path, 0o500);
    assert.throws(
      () => stage.bindTurn(2, 0, [packet]),
      { message: "workspace hook staging failed" },
      file,
    );
    assert.ok(!existsSync(join(stage.privateDir, "turn.json")));
    assert.equal(readHookJournal(stage.journal, 2).status, "error");
    await stage.release();
  }
});

test("probe and real turn use the same pinned adapter, isolated guard policy and reader denials", async (t) => {
  const { workspace, options, discover, packet, checks } = fixture(t);
  const contexts: HookBridgeContext[] = [];
  options.adapter = createOfflineHookAdapter((check) => {
    const path = join(dirname(check.home), "turn.json");
    if (existsSync(path)) contexts.push(JSON.parse(readFileSync(path, "utf8")));
    return discover(check);
  });
  const request = { ...options, denyReadPaths: [packet] };
  const preparation = prepareHookStage(request);
  request.denyReadPaths.length = 0;
  request.adapter = createOfflineHookAdapter(() => {
    throw new Error("unexpected adapter");
  });
  const factory = await preparation;
  request.executable = "unqualified replacement";
  assert.equal(
    contexts.length,
    1,
    "probe needs the isolated guard profile during discovery",
  );
  assert.ok(!existsSync(contexts[0]!.privateDir));
  const stage = await factory.stage(workspace);
  stage.bindTurn(1, 0, []);
  assert.deepEqual(
    checks.map((c) => c.phase),
    ["probe", "turn"],
  );
  assert.equal(contexts.length, 2);
  for (const context of contexts) {
    const args = context.sandbox.args.join(" ");
    assert.equal(
      args.includes(JSON.stringify(packet) + '="none"'),
      process.platform !== "win32",
    );
    assert.ok(args.includes(JSON.stringify(context.privateDir) + '="none"'));
    assert.ok(args.includes("network={enabled=false}"));
  }
  await stage.release();
});

test("setup failures are sanitized and an invalid, faulted or released turn cannot bind", async (t) => {
  const { workspace, options, checks, temp } = fixture(t);
  const expected = { message: "workspace hook staging failed" };
  await assert.rejects(
    prepareHookStage({
      ...options,
      tempDir: async () => join(temp, "PRIVATE_SENTINEL"),
    }),
    expected,
  );
  const factory = await prepareHookStage(options);
  for (const args of [
    [0, 0],
    [2, 0],
    [1, -1],
    [1, NaN],
  ] as const) {
    const stage = await factory.stage(workspace);
    assert.throws(() => stage.bindTurn(args[0], args[1], []), expected);
    assert.throws(() => stage.bindTurn(1, 0, []), expected);
    assert.equal(readHookJournal(stage.journal, 1).status, "error");
    await stage.release();
  }
  const stage = await factory.stage(workspace);
  stage.bindTurn(1, 0, []);
  assert.throws(() => stage.bindTurn(1, 0, []), expected);
  const release = stage.release();
  assert.throws(() => stage.bindTurn(2, 0, []), expected);
  await release;
  assert.throws(() => stage.bindTurn(2, 0, []), expected);
  assert.deepEqual(
    checks.map((c) => c.phase),
    ["probe", "turn"],
  );
});

test("engine-created probe and stage directories are canonicalized before strict separation checks", async (t) => {
  const { workspace, options, temp } = fixture(t);
  const aliasBase = mkdtempSync(
    join(realpathSync.native(tmpdir()), "hook-alias-"),
  );
  t.after(() => removeWorkspaceTree(aliasBase));
  const tempAlias = join(aliasBase, "temp-link");
  const workspaceAlias = join(aliasBase, "workspace-link");
  symlinkSync(
    temp,
    tempAlias,
    process.platform === "win32" ? "junction" : "dir",
  );
  symlinkSync(
    workspace.rootDir,
    workspaceAlias,
    process.platform === "win32" ? "junction" : "dir",
  );
  const seen: string[] = [];
  options.inputs.assertSeparate = (...roots) => {
    for (const dir of roots) {
      seen.push(dir);
      assert.equal(dir, realpathSync.native(dir));
    }
  };
  const factory = await prepareHookStage({
    ...options,
    tempDir: async () => tempAlias,
  });
  const stage = await factory.stage({
    rootDir: workspaceAlias,
    repoDir: join(workspaceAlias, "repo"),
    homeDir: join(workspaceAlias, "home"),
  });
  assert.ok(seen.length >= 3);
  assert.equal(
    dirname(stage.privateDir),
    realpathSync.native(workspace.rootDir),
  );
  await stage.release();
});
