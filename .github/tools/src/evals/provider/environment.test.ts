import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  providerEnv,
  providerSecrets,
  renderSecrets,
  type ParentEnv,
} from "./environment.ts";
import type { Lane } from "./types.ts";
import { sortBytes } from "../encoding/text.ts";
import { decodeByteString } from "../encoding/byte-string.ts";
// Go 1.27.3 windows/amd64 fixture generated through the overlay runner.
// Authoritative environment.go SHA256: 6e3618641f9bdd02b49cb288e6d6e3e9dad34f292e7eff94bb5a15734667f04e.
// The generator and raw native output are retained with the task evidence.
const windowsPathCases = [
  {
    name: "empty",
    parent: [],
    lanes: {
      claude: {
        entries: [],
        secrets: [],
        short: [],
      },
      codex: {
        entries: [],
        secrets: [],
        short: [],
      },
      copilot: {
        entries: [],
        secrets: [],
        short: [],
      },
    },
  },
  {
    name: "leaks",
    parent: [
      ["HOME", "home"],
      ["TZ", ""],
      ["CLAUDE_CODE_SESSION_ACCESS_TOKEN", "SSSSSSSSSSSS"],
      ["OPENAI_API_KEY", "OOOOOOOOOOOO"],
      ["GH_TOKEN", "GGGGGGGGGGGG"],
      ["AWS_SECRET_ACCESS_KEY", "AAAAAAAAAAAA"],
      ["PWD", "/host/private"],
      ["ANTHROPIC_API_KEY", "CCCCCCCCCCCC"],
      ["AGENTICS_EVAL_BARRIER", "1"],
      ["AGENTICS_EVALUATOR", "2"],
      ["AGENTICS_EVAL_QUEUE_STATE", "/tmp/queue"],
      ["AGENTICS_OTHER", "3"],
    ],
    lanes: {
      claude: {
        entries: [
          ["AGENTICS_EVALUATOR", "2"],
          ["AGENTICS_EVAL_BARRIER", "1"],
          ["AGENTICS_EVAL_QUEUE_STATE", "/tmp/queue"],
          ["ANTHROPIC_API_KEY", "CCCCCCCCCCCC"],
          ["HOME", "home"],
          ["TZ", ""],
        ],
        secrets: [
          {
            name: "ANTHROPIC_API_KEY",
            value: "CCCCCCCCCCCC",
          },
        ],
        short: [],
      },
      codex: {
        entries: [
          ["AGENTICS_EVALUATOR", "2"],
          ["AGENTICS_EVAL_BARRIER", "1"],
          ["AGENTICS_EVAL_QUEUE_STATE", "/tmp/queue"],
          ["HOME", "home"],
          ["OPENAI_API_KEY", "OOOOOOOOOOOO"],
          ["TZ", ""],
        ],
        secrets: [
          {
            name: "OPENAI_API_KEY",
            value: "OOOOOOOOOOOO",
          },
        ],
        short: [],
      },
      copilot: {
        entries: [
          ["AGENTICS_EVALUATOR", "2"],
          ["AGENTICS_EVAL_BARRIER", "1"],
          ["AGENTICS_EVAL_QUEUE_STATE", "/tmp/queue"],
          ["GH_TOKEN", "GGGGGGGGGGGG"],
          ["HOME", "home"],
          ["TZ", ""],
        ],
        secrets: [
          {
            name: "GH_TOKEN",
            value: "GGGGGGGGGGGG",
          },
        ],
        short: [],
      },
    },
  },
  {
    name: "case",
    parent: [
      ["Path", "path-synthetic"],
      ["home", "home-synthetic"],
      ["systemroot", "root-synthetic"],
      ["anthropic_api_key", "aaaaaaaa"],
      ["openai_api_key", "oooooooo"],
      ["gh_token", "gggggggg"],
      ["agentics_eval_case", "1"],
      ["AGENTICS_EVAL_ß", "sharp"],
      ["AGENTICS_EVAL_ſ", "long"],
      ["AGENTICS_EVAL_İ", "dotted"],
      ["AGENTICS_EVAL_𐀀", "supplementary"],
      ["AGENTICS_EVAL_￿", "bmp"],
    ],
    lanes: {
      claude: {
        entries: [
          ["AGENTICS_EVAL_ß", "sharp"],
          ["AGENTICS_EVAL_İ", "dotted"],
          ["AGENTICS_EVAL_ſ", "long"],
          ["AGENTICS_EVAL_￿", "bmp"],
          ["AGENTICS_EVAL_𐀀", "supplementary"],
          ["Path", "path-synthetic"],
          ["agentics_eval_case", "1"],
          ["anthropic_api_key", "aaaaaaaa"],
          ["home", "home-synthetic"],
        ],
        secrets: [
          {
            name: "ANTHROPIC_API_KEY",
            value: "aaaaaaaa",
          },
        ],
        short: [],
      },
      codex: {
        entries: [
          ["AGENTICS_EVAL_ß", "sharp"],
          ["AGENTICS_EVAL_İ", "dotted"],
          ["AGENTICS_EVAL_ſ", "long"],
          ["AGENTICS_EVAL_￿", "bmp"],
          ["AGENTICS_EVAL_𐀀", "supplementary"],
          ["Path", "path-synthetic"],
          ["agentics_eval_case", "1"],
          ["home", "home-synthetic"],
          ["openai_api_key", "oooooooo"],
        ],
        secrets: [
          {
            name: "OPENAI_API_KEY",
            value: "oooooooo",
          },
        ],
        short: [],
      },
      copilot: {
        entries: [
          ["AGENTICS_EVAL_ß", "sharp"],
          ["AGENTICS_EVAL_İ", "dotted"],
          ["AGENTICS_EVAL_ſ", "long"],
          ["AGENTICS_EVAL_￿", "bmp"],
          ["AGENTICS_EVAL_𐀀", "supplementary"],
          ["Path", "path-synthetic"],
          ["agentics_eval_case", "1"],
          ["gh_token", "gggggggg"],
          ["home", "home-synthetic"],
        ],
        secrets: [
          {
            name: "GH_TOKEN",
            value: "gggggggg",
          },
        ],
        short: [],
      },
    },
  },
  {
    name: "threshold",
    parent: [
      ["ANTHROPIC_API_KEY", "éééx"],
      ["ANTHROPIC_AUTH_TOKEN", "éééé"],
      ["OPENAI_API_KEY", "xxxxxxxx"],
      ["COPILOT_GITHUB_TOKEN", "xxxxxxx"],
      ["GH_TOKEN", "xxxxxxxx"],
      ["GITHUB_TOKEN", "xxxxxxxx"],
    ],
    lanes: {
      claude: {
        entries: [
          ["ANTHROPIC_API_KEY", "éééx"],
          ["ANTHROPIC_AUTH_TOKEN", "éééé"],
        ],
        secrets: [
          {
            name: "ANTHROPIC_AUTH_TOKEN",
            value: "éééé",
          },
        ],
        short: ["ANTHROPIC_API_KEY"],
      },
      codex: {
        entries: [["OPENAI_API_KEY", "xxxxxxxx"]],
        secrets: [
          {
            name: "OPENAI_API_KEY",
            value: "xxxxxxxx",
          },
        ],
        short: [],
      },
      copilot: {
        entries: [
          ["COPILOT_GITHUB_TOKEN", "xxxxxxx"],
          ["GH_TOKEN", "xxxxxxxx"],
          ["GITHUB_TOKEN", "xxxxxxxx"],
        ],
        secrets: [
          {
            name: "GH_TOKEN",
            value: "xxxxxxxx",
          },
          {
            name: "GITHUB_TOKEN",
            value: "xxxxxxxx",
          },
        ],
        short: ["COPILOT_GITHUB_TOKEN"],
      },
    },
  },
  {
    name: "empty-values",
    parent: [
      ["ANTHROPIC_API_KEY", ""],
      ["ANTHROPIC_AUTH_TOKEN", "xxxxxxxx"],
      ["OPENAI_API_KEY", ""],
      ["COPILOT_GITHUB_TOKEN", ""],
      ["GH_TOKEN", ""],
      ["GITHUB_TOKEN", ""],
      ["SYSTEMROOT", ""],
    ],
    lanes: {
      claude: {
        entries: [
          ["ANTHROPIC_API_KEY", ""],
          ["ANTHROPIC_AUTH_TOKEN", "xxxxxxxx"],
        ],
        secrets: [
          {
            name: "ANTHROPIC_AUTH_TOKEN",
            value: "xxxxxxxx",
          },
        ],
        short: [],
      },
      codex: {
        entries: [["OPENAI_API_KEY", ""]],
        secrets: [],
        short: [],
      },
      copilot: {
        entries: [
          ["COPILOT_GITHUB_TOKEN", ""],
          ["GH_TOKEN", ""],
          ["GITHUB_TOKEN", ""],
        ],
        secrets: [],
        short: [],
      },
    },
  },
];
// oracle: TestEnvAllowedPlatformCase (codex keeps lowercase own names and withholds a foreign one on Windows)
test("Go-derived native Windows vectors pin provider environment and credentials", () => {
  for (const row of windowsPathCases)
    for (const lane of ["claude", "codex", "copilot"] as const) {
      const env = parent(
        ...row.parent.map(([name, value]): [string, string] => [name!, value!]),
      );
      const expected = row.lanes[lane];
      const root =
        row.parent.find(
          ([name]) => name!.toUpperCase() === "SYSTEMROOT",
        )?.[1] ?? "";
      assert.deepEqual(
        providerEnv(lane, env, "win32"),
        sortBytes([
          ...expected.entries.map(([name, value]) => `${name}=${value}`),
          `SYSTEMROOT=${root}`,
        ]),
        `Go Windows ${row.name}, ${lane}`,
      );
      assert.deepEqual(
        providerSecrets(lane, env, "win32"),
        { secrets: expected.secrets, short: expected.short },
        `Go Windows secrets ${row.name}, ${lane}`,
      );
    }
});
const lanes: Lane[] = ["claude", "codex", "copilot", "agy"];
const secretNames: Record<Lane, string[]> = {
  claude: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"],
  codex: ["OPENAI_API_KEY"],
  copilot: ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"],
  agy: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
};
const vendorNames: Record<Lane, string[]> = {
  claude: [...secretNames.claude, "ANTHROPIC_BASE_URL"],
  codex: ["CODEX_HOME", ...secretNames.codex, "OPENAI_BASE_URL"],
  copilot: [
    "COPILOT_CACHE_HOME",
    ...secretNames.copilot,
    "COPILOT_HOME",
    "EVAL_COPILOT_BIN",
    "XDG_CONFIG_HOME",
  ],
  agy: [
    "APPDATA",
    ...secretNames.agy,
    "GEMINI_HOME",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "GOOGLE_CLOUD_LOCATION",
    "GOOGLE_CLOUD_PROJECT",
    "HOMEDRIVE",
    "HOMEPATH",
    "LOCALAPPDATA",
    "TEMP",
    "TMP",
    "USERPROFILE",
  ],
};
const baseNames = [
  "HOME",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LOGNAME",
  "PATH",
  "SHELL",
  "TERM",
  "TMPDIR",
  "TZ",
  "USER",
  "__CF_USER_TEXT_ENCODING",
];
const synthetic = "x".repeat(8);
const parent = (...entries: [string, string | undefined][]): ParentEnv =>
  Object.fromEntries(entries);
const allVendors = parent(
  ...Object.values(vendorNames)
    .flat()
    .map((name): [string, string] => [name, synthetic]),
);

// oracle: TestProviderEnvKeepsBaseSessionVariables
// oracle: TestProviderEnvForwardsOwnVendorCredential
// oracle: TestProviderEnvKeepsCopilotBinaryPin (copilot keeps EVAL_COPILOT_BIN)
test("base names and each vendor's full allowlist retain only present values", () => {
  for (const lane of lanes) {
    const env = {
      ...parent(...baseNames.map((name): [string, string] => [name, name])),
      ...allVendors,
      SECRET_THING: synthetic,
      GORACE: synthetic,
    };
    assert.deepEqual(
      providerEnv(lane, env, "linux"),
      sortBytes([
        ...baseNames.map((name) => `${name}=${name}`),
        ...vendorNames[lane].map((name) => `${name}=${synthetic}`),
      ]),
    );
  }
});

// oracle: TestProviderEnvKeepsVendorsSeparate
// oracle: TestProviderEnvKeepsCopilotBinaryPin (claude and codex withhold EVAL_COPILOT_BIN)
test("negative: each lane withholds other vendors and host session credentials", () => {
  const forbidden = [
    "CLAUDE_CODE_SESSION_ACCESS_TOKEN",
    "ANTIGRAVITY_LS_ADDRESS",
    "ANTIGRAVITY_CONVERSATION_ID",
    "AGY_ACP_FORCE_FILE_STORAGE",
    "AWS_SECRET_ACCESS_KEY",
    "PWD",
  ];
  const env = {
    ...allVendors,
    ...parent(...forbidden.map((name): [string, string] => [name, synthetic])),
  };
  for (const platform of ["linux", "win32"] as const)
    for (const lane of lanes) {
      const actual = providerEnv(lane, env, platform);
      for (const name of [
        ...forbidden,
        ...lanes
          .filter((other) => other !== lane)
          .flatMap((other) => vendorNames[other]),
      ])
        assert.ok(
          !actual.some((entry) => entry.startsWith(`${name}=`)),
          `${lane} leaked ${name}`,
        );
      assert.ok(
        actual.includes(`${secretNames[lane][0]}=${synthetic}`),
        `${lane} lost its own credential`,
      );
    }
});

// oracle: TestProviderEnvWithholdsHostSessionState
test("negative: no lane receives a host session variable or its value", () => {
  const hostSession = [
    "AI_AGENT",
    "CLAUDECODE",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_CODE_MESSAGING_TOKEN",
    "CLAUDE_CODE_SESSION_ACCESS_TOKEN",
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_PID",
  ];
  const env = parent(
    ...hostSession.map((name): [string, string] => [name, `leaked-${name}`]),
  );
  for (const platform of ["linux", "win32"] as const)
    for (const lane of lanes)
      for (const entry of providerEnv(lane, env, platform)) {
        const name = entry.slice(0, entry.indexOf("="));
        assert.ok(!hostSession.includes(name), `${lane} received ${name}`);
        assert.ok(
          !entry.slice(name.length + 1).startsWith("leaked-"),
          `${lane} received a leaked value under ${name}`,
        );
      }
});

test("agy withholds ACP-injected GEMINI_HOME while forwarding standalone GEMINI_HOME", () => {
  for (const platform of ["linux", "win32"] as const) {
    const standalone = providerEnv(
      "agy",
      { GEMINI_HOME: "/custom/gemini" },
      platform,
    );
    assert.ok(standalone.includes("GEMINI_HOME=/custom/gemini"));

    for (const acpVar of ["ANTIGRAVITY_AGENT", "AGY_ACP_FORCE_FILE_STORAGE"]) {
      const nested = providerEnv(
        "agy",
        { GEMINI_HOME: "/acp/session/dir", [acpVar]: "1" },
        platform,
      );
      assert.ok(
        !nested.some((entry) => entry.startsWith("GEMINI_HOME=")),
        `agy forwarded ACP-injected GEMINI_HOME when ${acpVar} was set`,
      );
    }
  }
});

test("every lane withholds exactly the three operator inputs with platform case handling", () => {
  const env = {
    AGENTICS_EVAL_WORKSPACE_HOOK_ROOT: "private",
    AGENTICS_EVAL_WORKSPACE_HOOK_SHA256: "private",
    AGENTICS_EVAL_WORKSPACE_SOURCE_ROOT: "private",
    AGENTICS_EVAL_workspace_hook_root: "mixed",
    AGENTICS_EVAL_workspace_hook_sha256: "mixed",
    AGENTICS_EVAL_workspace_source_root: "mixed",
    AGENTICS_EVAL_WORKSPACE_HOOK_ROOT_SUFFIX: "keep",
  };
  for (const lane of lanes) {
    assert.deepEqual(providerEnv(lane, env, "win32"), [
      "AGENTICS_EVAL_WORKSPACE_HOOK_ROOT_SUFFIX=keep",
      "SYSTEMROOT=",
    ]);
    assert.deepEqual(providerEnv(lane, env, "darwin"), [
      "AGENTICS_EVAL_WORKSPACE_HOOK_ROOT_SUFFIX=keep",
      "AGENTICS_EVAL_workspace_hook_root=mixed",
      "AGENTICS_EVAL_workspace_hook_sha256=mixed",
      "AGENTICS_EVAL_workspace_source_root=mixed",
    ]);
  }
});

test("owned AGENTICS_EVAL prefix passes to every lane with bytewise ordering", () => {
  const env = {
    AGENTICS_EVAL_BARRIER: "1",
    AGENTICS_EVALUATOR: "2",
    AGENTICS_EVAL_QUEUE_STATE: "/tmp/q",
    AGENTICS_OTHER: "3",
    OTHER_EVAL_LEGACY: "4",
    "AGENTICS_EVAL_\u{10000}": "supplementary",
    "AGENTICS_EVAL_\uffff": "bmp",
  };
  for (const lane of lanes)
    assert.deepEqual(providerEnv(lane, env, "linux"), [
      "AGENTICS_EVALUATOR=2",
      "AGENTICS_EVAL_BARRIER=1",
      "AGENTICS_EVAL_QUEUE_STATE=/tmp/q",
      "AGENTICS_EVAL_\uffff=bmp",
      "AGENTICS_EVAL_\u{10000}=supplementary",
    ]);
});

test("negative: empty values are forwarded while absent and undefined values are omitted", () => {
  const env = parent(
    ["TZ", ""],
    ["LANG", undefined],
    ["ANTHROPIC_API_KEY", ""],
    ["ANTHROPIC_AUTH_TOKEN", undefined],
  );
  assert.deepEqual(providerEnv("claude", env, "linux"), [
    "ANTHROPIC_API_KEY=",
    "TZ=",
  ]);
  assert.deepEqual(providerSecrets("claude", env, "linux"), {
    secrets: [],
    short: [],
  });
});

// oracle: TestEnvAllowedPlatformCase
test("negative: Windows compares names with Go uppercase and preserves forwarded spelling", () => {
  const env = parent(
    ["Path", "p"],
    ["home", "h"],
    ["systemroot", "r"],
    ["anthropic_api_key", synthetic],
    ["agentics_eval_case", "1"],
    ["ſHELL", "long-s"],
    ["KOME", "kelvin"],
  );
  assert.deepEqual(providerEnv("claude", env, "win32"), [
    "Path=p",
    "SYSTEMROOT=r",
    "agentics_eval_case=1",
    `anthropic_api_key=${synthetic}`,
    "home=h",
    "ſHELL=long-s",
  ]);
  assert.deepEqual(providerEnv("claude", env, "linux"), []);
  assert.deepEqual(providerSecrets("claude", env, "win32"), {
    secrets: [{ name: "ANTHROPIC_API_KEY", value: synthetic }],
    short: [],
  });
  assert.deepEqual(providerSecrets("claude", env, "linux"), {
    secrets: [],
    short: [],
  });
});

test("negative: Windows adds canonical SYSTEMROOT including absent and empty parents", () => {
  for (const env of [{}, { systemroot: "" }, { SYSTEMROOT: undefined }])
    assert.deepEqual(providerEnv("copilot", env, "win32"), ["SYSTEMROOT="]);
  assert.deepEqual(
    providerEnv("copilot", { systemroot: "r", PATH: "p", TZ: "t" }, "win32"),
    ["PATH=p", "SYSTEMROOT=r", "TZ=t"],
  );
  assert.deepEqual(providerEnv("copilot", { SYSTEMROOT: "r" }, "linux"), []);
});

test("negative: allowlist filtering retains case collisions before child-list deduplication", () => {
  for (const env of [
    { PATH: "upper", Path: "mixed", path: "lower" },
    { path: "lower", Path: "mixed", PATH: "upper" },
  ])
    assert.deepEqual(providerEnv("claude", env, "win32"), [
      "PATH=upper",
      "Path=mixed",
      "SYSTEMROOT=",
      "path=lower",
    ]);
});

// oracle: TestProviderSecretsReturnsOwnVendorValuesOnly (a short credential is named, not returned)
test("negative: credential minimum is eight Go bytes rather than characters or UTF16 units", () => {
  for (const [short, accepted] of [
    ["1234567", synthetic],
    ["éééx", "éééé"],
    ["😀abc", "😀abcd"],
    [
      decodeByteString(Buffer.alloc(7, 0xff)),
      decodeByteString(Buffer.alloc(8, 0xff)),
    ],
  ]) {
    const env = parent(
      ["ANTHROPIC_API_KEY", short],
      ["ANTHROPIC_AUTH_TOKEN", accepted],
    );
    assert.deepEqual(providerSecrets("claude", env, "linux"), {
      secrets: [{ name: "ANTHROPIC_AUTH_TOKEN", value: accepted }],
      short: ["ANTHROPIC_API_KEY"],
    });
  }
});

// oracle: TestProviderSecretNamesStayOnAllowlist
// oracle: TestProviderSecretsReturnsOwnVendorValuesOnly
// oracle: TestRenderSecretsSpanProviders
test("secret names and render order are canonical, retain duplicate values, and exclude URLs", () => {
  const expected = lanes.flatMap((lane) =>
    secretNames[lane].map((name) => ({ name, value: synthetic })),
  );
  for (const platform of ["linux", "win32"] as const) {
    assert.deepEqual(renderSecrets(allVendors, platform), expected);
    for (const lane of lanes) {
      const { secrets, short } = providerSecrets(lane, allVendors, platform);
      assert.deepEqual(
        secrets,
        expected.filter(({ name }) => secretNames[lane].includes(name)),
      );
      assert.deepEqual(short, []);
      for (const { name } of secrets)
        assert.ok(
          providerEnv(lane, allVendors, platform).includes(
            `${name}=${synthetic}`,
          ),
          `${name} is not forwarded`,
        );
    }
  }
  const env = parent(
    ["anthropic_api_key", synthetic],
    ["openai_api_key", synthetic],
    ["gh_token", synthetic],
  );
  assert.deepEqual(
    renderSecrets(env, "win32"),
    ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GH_TOKEN"].map((name) => ({
      name,
      value: synthetic,
    })),
  );
});

test("default arguments use the current synthetic parent and platform", () => {
  const moduleURL = new URL("./environment.ts", import.meta.url).href;
  const script =
    "setTimeout(()=>process.exit(124),5000).unref(); const assert = (await import('node:assert/strict')).default; const {providerEnv,providerSecrets,renderSecrets} = await import(process.argv[1]); for(const lane of ['claude','codex','copilot']) { assert.deepEqual(providerEnv(lane),providerEnv(lane,process.env,process.platform)); assert.deepEqual(providerSecrets(lane),providerSecrets(lane,process.env,process.platform)); } assert.deepEqual(renderSecrets(),renderSecrets(process.env,process.platform));";
  const run = spawnSync(
    process.execPath,
    ["--input-type=module", "--eval", script, moduleURL],
    {
      encoding: "utf8",
      timeout: 10000,
      windowsHide: true,
      env: {
        ...allVendors,
        SYSTEMROOT: process.env.SYSTEMROOT || "",
        AGENTICS_EVAL_SYNTHETIC: "1",
      },
    },
  );
  assert.equal(run.status, 0, run.stderr);
  assert.throws(() => process.kill(run.pid, 0), { code: "ESRCH" });
});

test("recorded Go provider environment and credential boundary on this native platform", () => {
  const cases: ParentEnv[] = [
    {},
    {
      ...allVendors,
      ...parent(
        ["HOME", "h"],
        ["TZ", ""],
        ["LANG", undefined],
        ["CLAUDE_CODE_SESSION_ACCESS_TOKEN", synthetic],
        ["AWS_SECRET_ACCESS_KEY", synthetic],
        ["PWD", "/host/private"],
        ["AGENTICS_EVAL_QUEUE_STATE", "/tmp/q"],
      ),
    },
    parent(
      ["Path", "p"],
      ["home", "h"],
      ["systemroot", "r"],
      ["anthropic_api_key", synthetic],
      ["openai_api_key", synthetic],
      ["gh_token", synthetic],
      ["ſHELL", "long-s"],
    ),
    parent(
      ["ANTHROPIC_API_KEY", "éééx"],
      ["ANTHROPIC_AUTH_TOKEN", "éééé"],
      ["COPILOT_GITHUB_TOKEN", ""],
      ["GH_TOKEN", synthetic],
      ["GITHUB_TOKEN", synthetic],
    ),
    parent(
      ["ANTHROPIC_API_KEY", ""],
      ["ANTHROPIC_AUTH_TOKEN", undefined],
      ["SYSTEMROOT", ""],
    ),
  ];
  const platform = process.platform === "win32" ? "win32" : "posix";
  const fixture = JSON.parse(
    readFileSync(
      new URL(
        `./fixtures/recorded-cases/environment.${platform}.json`,
        import.meta.url,
      ),
      "utf8",
    ),
  );
  for (const [index, env] of cases.entries())
    for (const lane of ["claude", "codex", "copilot"] as const) {
      const row = fixture.cases[index][lane];
      const expected = [...row.filter];
      if (process.platform === "win32")
        expected.push(
          ...row.child.filter((entry: string) =>
            entry.startsWith("SYSTEMROOT="),
          ),
        );
      assert.deepEqual(
        providerEnv(lane, env),
        sortBytes(expected),
        `Go environment case ${index}, ${lane}`,
      );
      assert.deepEqual(
        providerSecrets(lane, env),
        { secrets: row.secrets, short: row.short },
        `Go secrets case ${index}, ${lane}`,
      );
    }
  const critical = process.platform === "win32" ? ["SYSTEMROOT="] : [];
  assert.deepEqual(
    fixture.childCollisions[0],
    process.platform === "win32"
      ? ["path=lower", ...critical]
      : ["PATH=upper", "Path=mixed", "path=lower"],
  );
  assert.deepEqual(
    fixture.childCollisions[1],
    process.platform === "win32"
      ? ["PATH=upper", ...critical]
      : ["path=lower", "Path=mixed", "PATH=upper"],
  );
  assert.deepEqual(
    fixture.childCollisions[2],
    process.platform === "win32"
      ? ["i=y", "ſ=s", "S=t", "K=l", ...critical]
      : ["İ=x", "i=y", "ſ=s", "S=t", "K=k", "K=l"],
  );
});
