import assert from "node:assert/strict";
import test from "node:test";
import {
  type CapabilityPin,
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
