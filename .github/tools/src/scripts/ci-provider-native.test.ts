import assert from "node:assert/strict";
import {
  spawnSync,
  type SpawnSyncOptionsWithStringEncoding,
} from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  type CapabilityPin,
  checkProvider,
  type ProbeResult,
  providerCapabilityPins,
  qualifyProvider,
} from "./ci-provider-native.ts";

const [copilot, codex] = providerCapabilityPins;

const help = {
  copilot: `Usage: copilot plugin <COMMAND>

Manage plugins and plugin marketplaces.

Commands:
  install      Install a plugin
  uninstall    Uninstall a plugin
  update       Update a plugin
  list         List installed and --plugin-dir plugins
  enable       Enable a plugin
  disable      Disable a plugin
  marketplace  Manage plugin marketplaces

Options:
  -h, --help
          Print help (see a summary with '-h')
`,
  codex: `Manage Codex plugins

Usage: codex plugin [OPTIONS] <COMMAND>

Commands:
  add          Install a plugin from a configured or remote marketplace
  list         List plugins available from configured and remote marketplaces
  marketplace  Add, list, upgrade, or remove configured plugin marketplaces
  remove       Uninstall a plugin and remove its local cache
  help         Print this message or the help of the given subcommand(s)

Options:
  -h, --help
          Print help (see a summary with '-h')
`,
};

const version = {
  copilot:
    "GitHub Copilot CLI 1.0.124.\nRun 'copilot update' to check for updates.\n",
  codex: "codex-cli 0.167.0\n",
};

function success(stdout: string): ProbeResult {
  return { status: 0, stdout, stderr: "" };
}

// Synthetic adapter only. Neither reviewed provider advertises a validator.
const manifestPaths = {
  copilot: ".github/plugin/plugin.json",
  codex: ".codex-plugin/plugin.json",
};
const fixtureVersion = "9.8.7";
const fixtureBinary = `
  const fs = require("node:fs");
  const path = require("node:path");
  const [, binary, plugin, command, root] = process.argv;
  if (plugin !== "plugin" || command !== "validate") process.exit(2);
  const manifest = ${JSON.stringify(manifestPaths)}[path.basename(binary)];
  const text = fs.readFileSync(path.join(root, manifest), "utf8");
  try {
    const plugin = JSON.parse(text);
    if (plugin.hooks && !fs.existsSync(path.join(root, plugin.hooks))) process.exit(3);
  } catch {
    console.error("invalid plugin JSON");
    process.exit(1);
  }
`;
const fixtureHash = createHash("sha256").update(fixtureBinary).digest("hex");
const rejected = { status: 1, stdout: "", stderr: "invalid plugin JSON\n" };

function enabledPin(provider: CapabilityPin["provider"]): CapabilityPin {
  return {
    provider,
    package: `fixture-${provider}@${fixtureVersion}`,
    version: fixtureVersion,
    sha256: fixtureHash,
    review: {
      version: fixtureVersion,
      sha256: fixtureHash,
      status: "enabled",
      pluginCommands: ["validate"],
      validator: {
        command: "validate",
        validManifest: { name: "control", version: "1.0.0" },
        rejectionStderr: "invalid plugin JSON",
      },
    },
  };
}

function fixtureProbe(
  pin: CapabilityPin,
  args: readonly string[],
): ProbeResult {
  if (args[0] === "--version") {
    return success(version[pin.provider].replace(/\d+\.\d+\.\d+/, pin.version));
  }
  if (args[1] === "--help") {
    return success(
      help[pin.provider].replace(
        /Commands:[\s\S]*Options:/,
        "Commands:\n  validate  Check a fixture\n\nOptions:",
      ),
    );
  }
  assert.deepEqual(args.slice(0, 2), ["plugin", "validate"]);
  const manifest = fs.readFileSync(
    path.join(args[2]!, manifestPaths[pin.provider]),
    "utf8",
  );
  try {
    JSON.parse(manifest);
    return success("");
  } catch {
    return rejected;
  }
}

test("qualification requires a valid control and a specific rejection of malformed JSON", () => {
  const pin = enabledPin("codex");
  const controls: string[] = [];
  const result = qualifyProvider(pin, (args) => {
    if (args[1] === "validate") {
      controls.push(
        fs.readFileSync(path.join(args[2]!, manifestPaths.codex), "utf8"),
      );
    }
    return fixtureProbe(pin, args);
  });
  assert.equal(result.status, "qualified");
  assert.deepEqual(JSON.parse(controls[0]!), {
    name: "control",
    version: "1.0.0",
  });
  assert.throws(() => JSON.parse(controls[1]!), SyntaxError);
  assert.equal(controls.length, 2);
});

test("a generic failure, signal, timeout or successful exit cannot prove malformed control rejection", () => {
  const pin = enabledPin("copilot");
  for (const inconclusive of [
    success(""),
    { ...rejected, status: 2 },
    { ...rejected, stderr: "unknown command" },
    { ...rejected, signal: "SIGTERM" as const },
    { ...rejected, error: new Error("ETIMEDOUT") },
  ]) {
    assert.throws(
      () =>
        qualifyProvider(pin, (args) => {
          const result = fixtureProbe(pin, args);
          return result.status === 1 ? inconclusive : result;
        }),
      /expected malformed control rejection/,
    );
  }
});

function fixture(t: test.TestContext, provider: CapabilityPin["provider"]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentics-provider-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, provider);
  fs.writeFileSync(file, fixtureBinary, { mode: 0o755 });
  const pin = enabledPin(provider);
  const repo = path.join(dir, "checkout");
  const manifest = path.join(repo, manifestPaths[provider]);
  fs.mkdirSync(path.dirname(manifest), { recursive: true });
  fs.writeFileSync(manifest, '{"name":"checkout","version":"2.0.0"}');
  return { dir, file, pin, repo, manifest };
}

test("enabled checks fail before any probe if the executable is missing or unverifiable", (t) => {
  const { dir, file, pin, repo } = fixture(t, "codex");
  const spawn = () => assert.fail("unverified executable ran");
  assert.throws(
    () => checkProvider(pin, repo, { searchPath: [], spawn }),
    /missing fixture-codex@9\.8\.7 executable/,
  );
  fs.appendFileSync(file, "changed");
  assert.throws(
    () => checkProvider(pin, repo, { searchPath: [dir], spawn }),
    /executable checksum differs from fixture-codex@9\.8\.7/,
  );
});

test("an enabled wrong version or unavailable command is fatal", (t) => {
  const { dir, pin, repo } = fixture(t, "copilot");
  assert.throws(
    () =>
      checkProvider(pin, repo, {
        searchPath: [dir],
        spawn: () => success(version.copilot),
      }),
    /expected exact version 9\.8\.7/,
  );
  assert.throws(
    () =>
      checkProvider(pin, repo, {
        searchPath: [dir],
        spawn: (_, args) =>
          args[1] === "validate"
            ? { status: 2, stderr: "unknown command", stdout: "" }
            : fixtureProbe(pin, args),
      }),
    /valid control probe failed \(exit 2\)/,
  );
});

for (const provider of ["copilot", "codex"] as const) {
  test(`${provider} requires native acceptance of the checkout after qualifying both controls`, (t) => {
    const { dir, file, pin, repo, manifest } = fixture(t, provider);
    const homes = new Set<string>();
    const spawn = (
      binary: string,
      args: readonly string[],
      options: SpawnSyncOptionsWithStringEncoding,
    ) => {
      assert.equal(binary, fs.realpathSync(file));
      const env = options.env!;
      assert.equal(options.cwd, env.HOME);
      assert.notEqual(env.HOME, os.homedir());
      assert.notEqual(env.HOME, repo);
      assert.equal(env.CI, "true");
      assert.equal(env.GITHUB_TOKEN, undefined);
      assert.equal(env.OPENAI_API_KEY, undefined);
      assert.equal(env.USERPROFILE, undefined);
      assert.deepEqual(options.stdio, ["ignore", "pipe", "pipe"]);
      homes.add(env.HOME!);
      if (args[1] !== "validate") return fixtureProbe(pin, args);
      return spawnSync(process.execPath, [binary, ...args], options);
    };
    const check = () => checkProvider(pin, repo, { searchPath: [dir], spawn });
    const original = '{"name":"checkout","hooks":"./hooks.json"}';
    fs.writeFileSync(manifest, original);
    assert.throws(check, /checkout validation probe failed \(exit 3\)/);
    fs.writeFileSync(path.join(repo, "hooks.json"), "{}");
    assert.deepEqual(check(), { status: "passed", version: fixtureVersion });
    assert.equal(fs.readFileSync(manifest, "utf8"), original);
    fs.writeFileSync(manifest, "{");
    assert.throws(check, /checkout validation probe failed \(exit 1\)/);
    for (const home of homes) assert.equal(fs.existsSync(home), false);
  });
}

function probe(
  pin: CapabilityPin,
  pluginHelp = help[pin.provider],
  actualVersion = version[pin.provider],
) {
  return (args: readonly string[]) => {
    if (args[0] === "--version") return success(actualVersion);
    assert.deepEqual(args, ["plugin", "--help"]);
    return success(pluginHelp);
  };
}

for (const pin of [copilot, codex]) {
  test(`${pin.provider} install, list and help yield unsupported for the reviewed Ubuntu pin`, () => {
    const calls: (readonly string[])[] = [];
    const run = probe(pin);
    const result = qualifyProvider(pin, (args) => {
      calls.push(args);
      return run(args);
    });
    assert.equal(result.status, "unsupported");
    assert.equal(result.version, pin.version);
    assert.deepEqual(calls, [["--version"], ["plugin", "--help"]]);
  });
}

test("qualification rejects missing, conflicting and unreviewed capability metadata before probing", () => {
  const run = () => assert.fail("unreviewed metadata invoked a provider");
  assert.throws(
    () => qualifyProvider({ ...copilot, review: undefined }, run),
    /missing capability review/,
  );
  assert.throws(
    () => qualifyProvider({ ...copilot, version: "1.0.125" }, run),
    /conflicting capability review/,
  );
  assert.throws(
    () =>
      qualifyProvider(
        { ...copilot, review: { ...copilot.review, status: "qualified" } },
        run,
      ),
    /capability status has no reviewed controls/,
  );
});

test("enabled validation cannot be relabeled unsupported or run with an unreviewed status", () => {
  const pin = enabledPin("codex");
  const check = (status: string) =>
    checkProvider({ ...pin, review: { ...pin.review!, status } }, ".", {
      searchPath: [],
    });
  assert.throws(() => check("unsupported"), /conflicting capability review/);
  assert.throws(
    () => check("unreviewed"),
    /capability status has no reviewed controls/,
  );
});

test("an advertised validator and incomplete help both require a fresh review", () => {
  const advertised = help.codex.replace(
    "  help",
    "  validate     Validate a plugin\n  help",
  );
  assert.throws(
    () => qualifyProvider(codex, probe(codex, advertised)),
    /command inventory differs/,
  );
  assert.throws(
    () =>
      qualifyProvider(
        codex,
        probe(codex, "Usage: codex plugin [OPTIONS] <COMMAND>\n"),
      ),
    /inconclusive plugin --help/,
  );
});

test("an unavailable or wrong-version executable cannot qualify as unsupported", () => {
  assert.throws(
    () =>
      qualifyProvider(copilot, () => ({
        status: null,
        stdout: "",
        stderr: "",
        error: new Error("ENOENT"),
      })),
    /--version probe failed.*ENOENT/,
  );
  assert.throws(
    () =>
      qualifyProvider(
        copilot,
        probe(copilot, help.copilot, "GitHub Copilot CLI 1.0.125.\n"),
      ),
    /expected exact version 1\.0\.124/,
  );
});
