import assert from "node:assert/strict";
import { test } from "node:test";

import { batchSafe, buildArgv, readerMcpConfig } from "./argv.ts";
import { readerPageBytes } from "./output-budget.ts";
import { buildInvocation } from "../process/resolve.ts";
import { EFFORT_LEVELS, type Lane, type ProviderRequest } from "./types.ts";
import { decodeByteString, encodeByteString } from "../encoding/byte-string.ts";

test("tool-free Codex observation disables command, web, and MCP tools and refuses artifacts", () => {
  const selected = request("codex", { codexToolFree: true });
  const argv = buildArgv(selected, "win32");
  assert.deepEqual(argv.slice(0, 3), ["--ask-for-approval", "never", "exec"]);
  assert.equal(argv[argv.indexOf("--sandbox") + 1], "read-only");
  for (const option of [
    "shell_tool",
    "apps",
    "plugins",
    "multi_agent_v2",
    'web_search="disabled"',
    "mcp_servers={}",
    "project_doc_max_bytes=0",
  ])
    assert.ok(argv.includes(option), option);
  assert.throws(
    () => buildArgv({ ...selected, artifactWrites: ["outputs/x"] }),
    /cannot write artifacts/,
  );
});

test("the Codex todo-list tool is enabled only on request", () => {
  const option = "tools.update_plan={enabled=true}";
  assert.ok(!buildArgv(request("codex"), "linux").includes(option));
  const argv = buildArgv(request("codex", { codexPlanTool: true }), "linux");
  assert.equal(argv[argv.indexOf(option) - 1], "-c");
  assert.equal(argv.at(-1), "-");
});

type ArgvVector = {
  platform: "win32" | "linux";
  id: string;
  lane: string;
  model: string;
  jsonSchema: string;
  outputSchemaPath: string;
  artifacts: boolean;
  expected: string[] | string;
};

// Go 1.27.3 windows/amd64 and linux/amd64, process.go SHA256 1b99c8df3a13a556ef2712130997931e6c7cef55dfd2e54b86e752019074902d.
// Native Go Command captures use an absolute sentinel executable and inspect
// Args[1:] without starting it. Raw byte strings use the shared lossless codec.
const argvVectors: ArgvVector[] = JSON.parse(String.raw`[
  {"platform":"win32","id":"base","lane":"claude","model":"claude-haiku-5-5","jsonSchema":"","outputSchemaPath":"","artifacts":false,"expected":["-p","--model","claude-haiku-5-5","--safe-mode","--no-session-persistence","--output-format","json"]},
  {"platform":"win32","id":"artifacts","lane":"claude","model":"claude-haiku-5-5","jsonSchema":"","outputSchemaPath":"","artifacts":true,"expected":["-p","--model","claude-haiku-5-5","--safe-mode","--no-session-persistence","--output-format","json","--setting-sources","","--permission-mode","dontAsk","--allowedTools","Read","Edit(./outputs/**)"]},
  {"platform":"win32","id":"inline","lane":"claude","model":"claude-haiku-5-5","jsonSchema":"{\"a\":1}","outputSchemaPath":"","artifacts":false,"expected":["-p","--model","claude-haiku-5-5","--safe-mode","--no-session-persistence","--output-format","json","--json-schema","{\"a\":1}"]},
  {"platform":"win32","id":"output","lane":"claude","model":"claude-haiku-5-5","jsonSchema":"","outputSchemaPath":"P schema.json","artifacts":false,"expected":["-p","--model","claude-haiku-5-5","--safe-mode","--no-session-persistence","--output-format","json"]},
  {"platform":"win32","id":"empty","lane":"claude","model":"claude-haiku-5-5","jsonSchema":"","outputSchemaPath":"","artifacts":false,"expected":["-p","--model","claude-haiku-5-5","--safe-mode","--no-session-persistence","--output-format","json"]},
  {"platform":"win32","id":"whitespace","lane":"claude","model":"Gpt-6-Luna:high/x.y","jsonSchema":" \t\r\n","outputSchemaPath":" \t\r\n","artifacts":true,"expected":["-p","--model","Gpt-6-Luna:high/x.y","--safe-mode","--no-session-persistence","--output-format","json","--setting-sources","","--permission-mode","dontAsk","--allowedTools","Read","Edit(./outputs/**)","--json-schema"," \t\r\n"]},
  {"platform":"win32","id":"unicode","lane":"claude","model":" Modèle:高/🧪.X-6 \n","jsonSchema":" { \"clé\": \"🧪é\", \"$\": \"$&\" } ","outputSchemaPath":" schema/高 \"é\".json ","artifacts":true,"expected":["-p","--model"," Modèle:高/🧪.X-6 \n","--safe-mode","--no-session-persistence","--output-format","json","--setting-sources","","--permission-mode","dontAsk","--allowedTools","Read","Edit(./outputs/**)","--json-schema"," { \"clé\": \"🧪é\", \"$\": \"$&\" } "]},
  {"platform":"win32","id":"bytes","lane":"claude","model":"m\u0000\udcfe\udcff\udce2\udc82-�","jsonSchema":"{raw:\udcfe\udcff\udce2\udc82}","outputSchemaPath":"P-\udcfe\udcff\udce2\udc82","artifacts":true,"expected":["-p","--model","m\u0000\udcfe\udcff\udce2\udc82-�","--safe-mode","--no-session-persistence","--output-format","json","--setting-sources","","--permission-mode","dontAsk","--allowedTools","Read","Edit(./outputs/**)","--json-schema","{raw:\udcfe\udcff\udce2\udc82}"]},
  {"platform":"win32","id":"base","lane":"codex","model":"gpt-6-luna","jsonSchema":"","outputSchemaPath":"","artifacts":false,"expected":["exec","--model","gpt-6-luna","--ephemeral","--ignore-user-config","--ignore-rules","--skip-git-repo-check","--json","-c","windows.sandbox=\"elevated\"","-"]},
  {"platform":"win32","id":"artifacts","lane":"codex","model":"gpt-6-luna","jsonSchema":"","outputSchemaPath":"","artifacts":true,"expected":["exec","--model","gpt-6-luna","--ephemeral","--ignore-user-config","--ignore-rules","--skip-git-repo-check","--json","-c","windows.sandbox=\"elevated\"","--sandbox","workspace-write","-"]},
  {"platform":"win32","id":"inline","lane":"codex","model":"gpt-6-luna","jsonSchema":"{\"a\":1}","outputSchemaPath":"","artifacts":false,"expected":["exec","--model","gpt-6-luna","--ephemeral","--ignore-user-config","--ignore-rules","--skip-git-repo-check","--json","-c","windows.sandbox=\"elevated\"","-"]},
  {"platform":"win32","id":"output","lane":"codex","model":"gpt-6-luna","jsonSchema":"","outputSchemaPath":"P schema.json","artifacts":false,"expected":["exec","--model","gpt-6-luna","--ephemeral","--ignore-user-config","--ignore-rules","--skip-git-repo-check","--json","-c","windows.sandbox=\"elevated\"","--output-schema","P schema.json","-"]},
  {"platform":"win32","id":"empty","lane":"codex","model":"gpt-6-luna","jsonSchema":"","outputSchemaPath":"","artifacts":false,"expected":["exec","--model","gpt-6-luna","--ephemeral","--ignore-user-config","--ignore-rules","--skip-git-repo-check","--json","-c","windows.sandbox=\"elevated\"","-"]},
  {"platform":"win32","id":"whitespace","lane":"codex","model":"Gpt-6-Luna:high/x.y","jsonSchema":" \t\r\n","outputSchemaPath":" \t\r\n","artifacts":true,"expected":["exec","--model","Gpt-6-Luna:high/x.y","--ephemeral","--ignore-user-config","--ignore-rules","--skip-git-repo-check","--json","-c","windows.sandbox=\"elevated\"","--output-schema"," \t\r\n","--sandbox","workspace-write","-"]},
  {"platform":"win32","id":"unicode","lane":"codex","model":" Modèle:高/🧪.X-6 \n","jsonSchema":" { \"clé\": \"🧪é\", \"$\": \"$&\" } ","outputSchemaPath":" schema/高 \"é\".json ","artifacts":true,"expected":["exec","--model"," Modèle:高/🧪.X-6 \n","--ephemeral","--ignore-user-config","--ignore-rules","--skip-git-repo-check","--json","-c","windows.sandbox=\"elevated\"","--output-schema"," schema/高 \"é\".json ","--sandbox","workspace-write","-"]},
  {"platform":"win32","id":"bytes","lane":"codex","model":"m\u0000\udcfe\udcff\udce2\udc82-�","jsonSchema":"{raw:\udcfe\udcff\udce2\udc82}","outputSchemaPath":"P-\udcfe\udcff\udce2\udc82","artifacts":true,"expected":["exec","--model","m\u0000\udcfe\udcff\udce2\udc82-�","--ephemeral","--ignore-user-config","--ignore-rules","--skip-git-repo-check","--json","-c","windows.sandbox=\"elevated\"","--output-schema","P-\udcfe\udcff\udce2\udc82","--sandbox","workspace-write","-"]},
  {"platform":"win32","id":"base","lane":"copilot","model":"gpt-6-luna","jsonSchema":"","outputSchemaPath":"","artifacts":false,"expected":["--model","gpt-6-luna","--no-custom-instructions","--disable-builtin-mcps","--silent","--output-format","json"]},
  {"platform":"win32","id":"artifacts","lane":"copilot","model":"gpt-6-luna","jsonSchema":"","outputSchemaPath":"","artifacts":true,"expected":["--model","gpt-6-luna","--no-custom-instructions","--disable-builtin-mcps","--silent","--output-format","json"]},
  {"platform":"win32","id":"inline","lane":"copilot","model":"gpt-6-luna","jsonSchema":"{\"a\":1}","outputSchemaPath":"","artifacts":false,"expected":["--model","gpt-6-luna","--no-custom-instructions","--disable-builtin-mcps","--silent","--output-format","json"]},
  {"platform":"win32","id":"output","lane":"copilot","model":"gpt-6-luna","jsonSchema":"","outputSchemaPath":"P schema.json","artifacts":false,"expected":["--model","gpt-6-luna","--no-custom-instructions","--disable-builtin-mcps","--silent","--output-format","json"]},
  {"platform":"win32","id":"empty","lane":"copilot","model":"gpt-6-luna","jsonSchema":"","outputSchemaPath":"","artifacts":false,"expected":["--model","gpt-6-luna","--no-custom-instructions","--disable-builtin-mcps","--silent","--output-format","json"]},
  {"platform":"win32","id":"whitespace","lane":"copilot","model":"Gpt-6-Luna:high/x.y","jsonSchema":" \t\r\n","outputSchemaPath":" \t\r\n","artifacts":true,"expected":["--model","Gpt-6-Luna:high/x.y","--no-custom-instructions","--disable-builtin-mcps","--silent","--output-format","json"]},
  {"platform":"win32","id":"unicode","lane":"copilot","model":" Modèle:高/🧪.X-6 \n","jsonSchema":" { \"clé\": \"🧪é\", \"$\": \"$&\" } ","outputSchemaPath":" schema/高 \"é\".json ","artifacts":true,"expected":["--model"," Modèle:高/🧪.X-6 \n","--no-custom-instructions","--disable-builtin-mcps","--silent","--output-format","json"]},
  {"platform":"win32","id":"bytes","lane":"copilot","model":"m\u0000\udcfe\udcff\udce2\udc82-�","jsonSchema":"{raw:\udcfe\udcff\udce2\udc82}","outputSchemaPath":"P-\udcfe\udcff\udce2\udc82","artifacts":true,"expected":["--model","m\u0000\udcfe\udcff\udce2\udc82-�","--no-custom-instructions","--disable-builtin-mcps","--silent","--output-format","json"]},
  {"platform":"win32","id":"unknown","lane":"gemini","model":"m","jsonSchema":"","outputSchemaPath":"","artifacts":false,"expected":"unknown provider \"gemini\""},
  {"platform":"win32","id":"unknown","lane":"","model":"m","jsonSchema":"","outputSchemaPath":"","artifacts":false,"expected":"unknown provider \"\""},
  {"platform":"win32","id":"unknown","lane":"x\"\\\n\u0000","model":"m","jsonSchema":"","outputSchemaPath":"","artifacts":false,"expected":"unknown provider \"x\\\"\\\\\\n\\x00\\u0085\""},
  {"platform":"win32","id":"unknown","lane":"\udcfe\udcff�","model":"m","jsonSchema":"","outputSchemaPath":"","artifacts":false,"expected":"unknown provider \"\\xfe\\xff�\""},
  {"platform":"linux","id":"base","lane":"claude","model":"claude-haiku-5-5","jsonSchema":"","outputSchemaPath":"","artifacts":false,"expected":["-p","--model","claude-haiku-5-5","--safe-mode","--no-session-persistence","--output-format","json"]},
  {"platform":"linux","id":"artifacts","lane":"claude","model":"claude-haiku-5-5","jsonSchema":"","outputSchemaPath":"","artifacts":true,"expected":["-p","--model","claude-haiku-5-5","--safe-mode","--no-session-persistence","--output-format","json","--setting-sources","","--permission-mode","dontAsk","--allowedTools","Read","Edit(./outputs/**)"]},
  {"platform":"linux","id":"inline","lane":"claude","model":"claude-haiku-5-5","jsonSchema":"{\"a\":1}","outputSchemaPath":"","artifacts":false,"expected":["-p","--model","claude-haiku-5-5","--safe-mode","--no-session-persistence","--output-format","json","--json-schema","{\"a\":1}"]},
  {"platform":"linux","id":"output","lane":"claude","model":"claude-haiku-5-5","jsonSchema":"","outputSchemaPath":"P schema.json","artifacts":false,"expected":["-p","--model","claude-haiku-5-5","--safe-mode","--no-session-persistence","--output-format","json"]},
  {"platform":"linux","id":"empty","lane":"claude","model":"claude-haiku-5-5","jsonSchema":"","outputSchemaPath":"","artifacts":false,"expected":["-p","--model","claude-haiku-5-5","--safe-mode","--no-session-persistence","--output-format","json"]},
  {"platform":"linux","id":"whitespace","lane":"claude","model":"Gpt-6-Luna:high/x.y","jsonSchema":" \t\r\n","outputSchemaPath":" \t\r\n","artifacts":true,"expected":["-p","--model","Gpt-6-Luna:high/x.y","--safe-mode","--no-session-persistence","--output-format","json","--setting-sources","","--permission-mode","dontAsk","--allowedTools","Read","Edit(./outputs/**)","--json-schema"," \t\r\n"]},
  {"platform":"linux","id":"unicode","lane":"claude","model":" Modèle:高/🧪.X-6 \n","jsonSchema":" { \"clé\": \"🧪é\", \"$\": \"$&\" } ","outputSchemaPath":" schema/高 \"é\".json ","artifacts":true,"expected":["-p","--model"," Modèle:高/🧪.X-6 \n","--safe-mode","--no-session-persistence","--output-format","json","--setting-sources","","--permission-mode","dontAsk","--allowedTools","Read","Edit(./outputs/**)","--json-schema"," { \"clé\": \"🧪é\", \"$\": \"$&\" } "]},
  {"platform":"linux","id":"bytes","lane":"claude","model":"m\u0000\udcfe\udcff\udce2\udc82-�","jsonSchema":"{raw:\udcfe\udcff\udce2\udc82}","outputSchemaPath":"P-\udcfe\udcff\udce2\udc82","artifacts":true,"expected":["-p","--model","m\u0000\udcfe\udcff\udce2\udc82-�","--safe-mode","--no-session-persistence","--output-format","json","--setting-sources","","--permission-mode","dontAsk","--allowedTools","Read","Edit(./outputs/**)","--json-schema","{raw:\udcfe\udcff\udce2\udc82}"]},
  {"platform":"linux","id":"base","lane":"codex","model":"gpt-6-luna","jsonSchema":"","outputSchemaPath":"","artifacts":false,"expected":["exec","--model","gpt-6-luna","--ephemeral","--ignore-user-config","--ignore-rules","--skip-git-repo-check","--json","-"]},
  {"platform":"linux","id":"artifacts","lane":"codex","model":"gpt-6-luna","jsonSchema":"","outputSchemaPath":"","artifacts":true,"expected":["exec","--model","gpt-6-luna","--ephemeral","--ignore-user-config","--ignore-rules","--skip-git-repo-check","--json","--sandbox","workspace-write","-"]},
  {"platform":"linux","id":"inline","lane":"codex","model":"gpt-6-luna","jsonSchema":"{\"a\":1}","outputSchemaPath":"","artifacts":false,"expected":["exec","--model","gpt-6-luna","--ephemeral","--ignore-user-config","--ignore-rules","--skip-git-repo-check","--json","-"]},
  {"platform":"linux","id":"output","lane":"codex","model":"gpt-6-luna","jsonSchema":"","outputSchemaPath":"P schema.json","artifacts":false,"expected":["exec","--model","gpt-6-luna","--ephemeral","--ignore-user-config","--ignore-rules","--skip-git-repo-check","--json","--output-schema","P schema.json","-"]},
  {"platform":"linux","id":"empty","lane":"codex","model":"gpt-6-luna","jsonSchema":"","outputSchemaPath":"","artifacts":false,"expected":["exec","--model","gpt-6-luna","--ephemeral","--ignore-user-config","--ignore-rules","--skip-git-repo-check","--json","-"]},
  {"platform":"linux","id":"whitespace","lane":"codex","model":"Gpt-6-Luna:high/x.y","jsonSchema":" \t\r\n","outputSchemaPath":" \t\r\n","artifacts":true,"expected":["exec","--model","Gpt-6-Luna:high/x.y","--ephemeral","--ignore-user-config","--ignore-rules","--skip-git-repo-check","--json","--output-schema"," \t\r\n","--sandbox","workspace-write","-"]},
  {"platform":"linux","id":"unicode","lane":"codex","model":" Modèle:高/🧪.X-6 \n","jsonSchema":" { \"clé\": \"🧪é\", \"$\": \"$&\" } ","outputSchemaPath":" schema/高 \"é\".json ","artifacts":true,"expected":["exec","--model"," Modèle:高/🧪.X-6 \n","--ephemeral","--ignore-user-config","--ignore-rules","--skip-git-repo-check","--json","--output-schema"," schema/高 \"é\".json ","--sandbox","workspace-write","-"]},
  {"platform":"linux","id":"bytes","lane":"codex","model":"m\u0000\udcfe\udcff\udce2\udc82-�","jsonSchema":"{raw:\udcfe\udcff\udce2\udc82}","outputSchemaPath":"P-\udcfe\udcff\udce2\udc82","artifacts":true,"expected":["exec","--model","m\u0000\udcfe\udcff\udce2\udc82-�","--ephemeral","--ignore-user-config","--ignore-rules","--skip-git-repo-check","--json","--output-schema","P-\udcfe\udcff\udce2\udc82","--sandbox","workspace-write","-"]},
  {"platform":"linux","id":"base","lane":"copilot","model":"gpt-6-luna","jsonSchema":"","outputSchemaPath":"","artifacts":false,"expected":["--model","gpt-6-luna","--no-custom-instructions","--disable-builtin-mcps","--silent","--output-format","json"]},
  {"platform":"linux","id":"artifacts","lane":"copilot","model":"gpt-6-luna","jsonSchema":"","outputSchemaPath":"","artifacts":true,"expected":["--model","gpt-6-luna","--no-custom-instructions","--disable-builtin-mcps","--silent","--output-format","json"]},
  {"platform":"linux","id":"inline","lane":"copilot","model":"gpt-6-luna","jsonSchema":"{\"a\":1}","outputSchemaPath":"","artifacts":false,"expected":["--model","gpt-6-luna","--no-custom-instructions","--disable-builtin-mcps","--silent","--output-format","json"]},
  {"platform":"linux","id":"output","lane":"copilot","model":"gpt-6-luna","jsonSchema":"","outputSchemaPath":"P schema.json","artifacts":false,"expected":["--model","gpt-6-luna","--no-custom-instructions","--disable-builtin-mcps","--silent","--output-format","json"]},
  {"platform":"linux","id":"empty","lane":"copilot","model":"gpt-6-luna","jsonSchema":"","outputSchemaPath":"","artifacts":false,"expected":["--model","gpt-6-luna","--no-custom-instructions","--disable-builtin-mcps","--silent","--output-format","json"]},
  {"platform":"linux","id":"whitespace","lane":"copilot","model":"Gpt-6-Luna:high/x.y","jsonSchema":" \t\r\n","outputSchemaPath":" \t\r\n","artifacts":true,"expected":["--model","Gpt-6-Luna:high/x.y","--no-custom-instructions","--disable-builtin-mcps","--silent","--output-format","json"]},
  {"platform":"linux","id":"unicode","lane":"copilot","model":" Modèle:高/🧪.X-6 \n","jsonSchema":" { \"clé\": \"🧪é\", \"$\": \"$&\" } ","outputSchemaPath":" schema/高 \"é\".json ","artifacts":true,"expected":["--model"," Modèle:高/🧪.X-6 \n","--no-custom-instructions","--disable-builtin-mcps","--silent","--output-format","json"]},
  {"platform":"linux","id":"bytes","lane":"copilot","model":"m\u0000\udcfe\udcff\udce2\udc82-�","jsonSchema":"{raw:\udcfe\udcff\udce2\udc82}","outputSchemaPath":"P-\udcfe\udcff\udce2\udc82","artifacts":true,"expected":["--model","m\u0000\udcfe\udcff\udce2\udc82-�","--no-custom-instructions","--disable-builtin-mcps","--silent","--output-format","json"]},
  {"platform":"linux","id":"unknown","lane":"gemini","model":"m","jsonSchema":"","outputSchemaPath":"","artifacts":false,"expected":"unknown provider \"gemini\""},
  {"platform":"linux","id":"unknown","lane":"","model":"m","jsonSchema":"","outputSchemaPath":"","artifacts":false,"expected":"unknown provider \"\""},
  {"platform":"linux","id":"unknown","lane":"x\"\\\n\u0000","model":"m","jsonSchema":"","outputSchemaPath":"","artifacts":false,"expected":"unknown provider \"x\\\"\\\\\\n\\x00\\u0085\""},
  {"platform":"linux","id":"unknown","lane":"\udcfe\udcff�","model":"m","jsonSchema":"","outputSchemaPath":"","artifacts":false,"expected":"unknown provider \"\\xfe\\xff�\""}
]`);

const lanes: Lane[] = ["claude", "codex", "copilot"];

function request(
  lane: Lane,
  overrides: Partial<ProviderRequest> = {},
): ProviderRequest {
  return {
    lane,
    model: "Gpt-6-Luna:high/x.y",
    packetDir: "SENTINEL-PACKET",
    promptFile: "SENTINEL-PROMPT",
    executable: "SENTINEL-EXECUTABLE",
    artifactWrites: [],
    timeoutMs: 1000,
    stdout: { path: "SENTINEL-STDOUT", fd: -1 },
    stderr: { path: "SENTINEL-STDERR", fd: -1 },
    ...overrides,
  };
}

for (const vector of argvVectors) {
  // oracle: TestProviderCommandPlacesOutputSchemaBeforeStdin (codex output vectors)
  // oracle: TestProviderCommandPassesClaudeJSONSchemaInline (claude inline and base vectors)
  test(`Go Command ${vector.platform} ${JSON.stringify(vector.lane)} ${vector.id}`, () => {
    const selected = request(vector.lane as Lane, {
      model: vector.model,
      jsonSchema: vector.jsonSchema,
      outputSchemaPath: vector.outputSchemaPath,
      artifactWrites: vector.artifacts ? ["outputs/report.txt"] : [],
    });
    if (typeof vector.expected === "string") {
      assert.throws(() => buildArgv(selected, vector.platform), {
        message: vector.expected,
      });
    } else {
      const actual = buildArgv(selected, vector.platform);
      assert.deepEqual(actual, vector.expected);
      assert.deepEqual(
        actual.map((value) => Buffer.from(encodeByteString(value))),
        vector.expected.map((value) => Buffer.from(encodeByteString(value))),
      );
    }
  });
}

const isolationCases: {
  lane: Lane;
  platform: "linux" | "win32";
  flag: string;
  values?: string[];
}[] = [
  { lane: "claude", platform: "linux", flag: "--safe-mode" },
  { lane: "claude", platform: "linux", flag: "--no-session-persistence" },
  {
    lane: "claude",
    platform: "linux",
    flag: "--setting-sources",
    values: [""],
  },
  {
    lane: "claude",
    platform: "linux",
    flag: "--permission-mode",
    values: ["dontAsk"],
  },
  {
    lane: "claude",
    platform: "linux",
    flag: "--allowedTools",
    values: ["Read", "Edit(./outputs/**)"],
  },
  { lane: "codex", platform: "linux", flag: "--ephemeral" },
  { lane: "codex", platform: "linux", flag: "--ignore-user-config" },
  { lane: "codex", platform: "linux", flag: "--ignore-rules" },
  { lane: "codex", platform: "linux", flag: "--skip-git-repo-check" },
  {
    lane: "codex",
    platform: "linux",
    flag: "--sandbox",
    values: ["workspace-write"],
  },
  {
    lane: "codex",
    platform: "win32",
    flag: "-c",
    values: ['windows.sandbox="elevated"'],
  },
  { lane: "copilot", platform: "linux", flag: "--no-custom-instructions" },
  { lane: "copilot", platform: "linux", flag: "--disable-builtin-mcps" },
];

for (const { lane, platform, flag, values = [] } of isolationCases) {
  test(`negative: ${lane} ${platform} ${flag}`, () => {
    const actual = buildArgv(
      request(lane, { artifactWrites: ["outputs/report.txt"] }),
      platform,
    );
    const index = actual.indexOf(flag);
    assert.ok(index >= 0, `${lane} missing isolation flag ${flag}`);
    assert.deepEqual(
      actual.slice(index + 1, index + 1 + values.length),
      values,
      `${lane} isolation flag ${flag} values changed`,
    );
  });
}

test("negative: exact model", () => {
  const models = [
    "Gpt-6-Luna:high/x.y",
    " Modèle:高/🧪.X-6 \n",
    "",
    decodeByteString(Buffer.from([0x6d, 0x00, 0xfe, 0xff, 0xe2, 0x82])),
  ];
  for (const lane of lanes) {
    for (const model of models) {
      const actual = buildArgv(request(lane, { model }), "linux");
      const index = actual.indexOf("--model");
      assert.ok(index >= 0, `${lane}: model not passed verbatim`);
      assert.equal(
        actual[index + 1],
        model,
        `${lane}: model not passed verbatim`,
      );
    }
  }
});

for (const lane of lanes) {
  test(`${lane} excludes executable, prompt, packet and stream paths`, () => {
    const actual = buildArgv(request(lane), "linux");
    for (const sentinel of [
      "SENTINEL-EXECUTABLE",
      "SENTINEL-PROMPT",
      "SENTINEL-PACKET",
      "SENTINEL-STDOUT",
      "SENTINEL-STDERR",
    ]) {
      assert.ok(
        actual.every((arg) => !arg.includes(sentinel)),
        sentinel,
      );
    }
    if (lane === "copilot") assert.ok(!actual.includes("-p"));
  });

  test(`${lane} ignores schema preparation and lifecycle inputs`, () => {
    const selected = request(lane);
    const ignored = [
      "schema",
      "executable",
      "promptFile",
      "packetDir",
      "env",
      "stage",
      "progress",
      "preExecution",
      "postExecution",
      "verify",
    ];
    if (lane !== "claude") ignored.push("jsonSchema");
    if (lane !== "codex") ignored.push("outputSchemaPath");
    for (const key of ignored) {
      Object.defineProperty(selected, key, {
        get() {
          throw new Error(`unexpected ${key} access`);
        },
      });
    }
    assert.deepEqual(
      buildArgv(selected, "linux"),
      buildArgv(request(lane), "linux"),
    );
  });

  test(`${lane} uses only artifact declaration length`, () => {
    assert.deepEqual(
      buildArgv(request(lane, { artifactWrites: [""] }), "win32"),
      buildArgv(
        request(lane, { artifactWrites: ["outputs/a", "outputs/b"] }),
        "win32",
      ),
    );
  });

  test(`${lane} returns fresh arrays without changing the request`, () => {
    const selected = request(lane, {
      artifactWrites: ["outputs/report.txt"],
      jsonSchema: '{"a":1}',
      outputSchemaPath: "P schema.json",
      schema: { ignored: true },
      env: { AGENTICS_EVAL_SYNTHETIC: "value" },
    });
    const before = structuredClone(selected);
    for (const value of [
      selected.artifactWrites,
      selected.stdout,
      selected.stderr,
      selected.schema,
      selected.env,
      selected,
    ]) {
      Object.freeze(value);
    }
    const first = buildArgv(selected, "win32");
    const second = buildArgv(selected, "win32");
    assert.notEqual(first, second);
    assert.deepEqual(first, second);
    first.splice(0, first.length, "changed");
    assert.deepEqual(buildArgv(selected, "win32"), second);
    assert.deepEqual(selected, before);
  });
}

test("defaults to the native platform", () => {
  assert.deepEqual(
    buildArgv(request("codex")),
    buildArgv(request("codex"), process.platform),
  );
});

test("Claude task tools switch subject turns to stream-json with only read and task tools", () => {
  assert.equal(
    buildArgv(request("claude"), "linux").includes("stream-json"),
    false,
  );
  const argv = buildArgv(request("claude", { claudeTaskTools: true }), "linux");
  assert.equal(argv[argv.indexOf("--output-format") + 1], "stream-json");
  assert.ok(argv.includes("--verbose"));
  assert.equal(
    argv[argv.indexOf("--tools") + 1],
    "Read,Glob,Grep,TaskCreate,TaskUpdate,TaskList,TaskGet",
  );
  assert.throws(
    () =>
      buildArgv(
        request("claude", { claudeTaskTools: true, jsonSchema: "{}" }),
        "linux",
      ),
    /read-only subject turns/,
  );
});

const node = process.execPath;

function readerRequest(
  lane: Lane,
  overrides: Partial<ProviderRequest> = {},
  paths = {
    script: "/work tree/src/reader/server.ts",
    log: `/out dir/${lane}.reader.jsonl`,
    mcpConfig: `/out dir/${lane}.mcp.json`,
  },
): ProviderRequest {
  return request(lane, {
    reader: {
      script: paths.script,
      pageBytes: readerPageBytes.get(lane)!,
      log: { path: paths.log, fd: -1 },
      mcpConfig: { path: paths.mcpConfig, fd: -1 },
    },
    ...overrides,
  });
}

const readerTools = [
  "mcp__packet__list_packet_files",
  "mcp__packet__read_packet_file",
];

test("reader page sizes follow the spike: Claude 48,000, Codex 30,000, Copilot 8,000, Antigravity 8,000", () => {
  assert.deepEqual([...readerPageBytes].sort(), [
    ["agy", 8000],
    ["claude", 48000],
    ["codex", 30000],
    ["copilot", 8000],
  ]);
});

test("a reader request needs the staged root", () => {
  for (const lane of lanes)
    assert.throws(() => buildArgv(readerRequest(lane), "linux"), /staged/);
});

test("a reader combined with tool-free Codex or Claude task tools is refused", () => {
  assert.throws(
    () =>
      buildArgv(readerRequest("codex", { codexToolFree: true }), "linux", "/s"),
    /reader/,
  );
  assert.throws(
    () =>
      buildArgv(
        readerRequest("claude", { claudeTaskTools: true }),
        "linux",
        "/s",
      ),
    /reader/,
  );
});

function codexServer(
  script: string,
  staged: string,
  pageBytes: string,
  log: string,
): string {
  const quoted = [script, "--root", staged, "--page-bytes", pageBytes]
    .concat(["--log", log])
    .map((value) => `'${value}'`);
  return `mcp_servers.packet={command='${node}',args=[${quoted.join(",")}]}`;
}
const codexReaderTail = (server: string) => [
  "-c",
  server,
  "-c",
  'mcp_servers.packet.omit_tools_from=["code_mode","deferred"]',
  "--disable",
  "shell_tool",
  "-c",
  'mcp_servers.packet.default_tools_approval_mode="approve"',
  "-",
];
const codexBase = [
  "exec",
  "--model",
  "Gpt-6-Luna:high/x.y",
  "--ephemeral",
  "--ignore-user-config",
  "--ignore-rules",
  "--skip-git-repo-check",
  "--json",
];

test("Codex reader, plain on linux: the reader pairs, shell off and approval sit before the final -", () => {
  const argv = buildArgv(readerRequest("codex"), "linux", "/stage/pkt dir");
  assert.deepEqual(argv, [
    ...codexBase,
    ...codexReaderTail(
      codexServer(
        "/work tree/src/reader/server.ts",
        "/stage/pkt dir",
        "30000",
        "/out dir/codex.reader.jsonl",
      ),
    ),
  ]);
  assert.equal(argv.at(-1), "-");
});

test("Codex reader, plain on win32: TOML literal strings keep backslashes and spaces verbatim", () => {
  const argv = buildArgv(
    readerRequest(
      "codex",
      {},
      {
        script: "C:\\Work Tree\\src\\reader\\server.ts",
        log: "C:\\Out Dir\\codex.reader.jsonl",
        mcpConfig: "C:\\Out Dir\\codex.mcp.json",
      },
    ),
    "win32",
    "C:\\Temp\\stage\\pkt dir",
  );
  const server =
    "mcp_servers.packet={command='" +
    node +
    "',args=['C:\\Work Tree\\src\\reader\\server.ts','--root','C:\\Temp\\stage\\pkt dir','--page-bytes','30000','--log','C:\\Out Dir\\codex.reader.jsonl']}";
  assert.deepEqual(argv, [
    ...codexBase,
    "-c",
    'windows.sandbox="elevated"',
    ...codexReaderTail(server),
  ]);
  assert.equal(argv.at(-1), "-");
});

test("Codex reader, artifact on win32: the reader pairs go after --sandbox", () => {
  const argv = buildArgv(
    readerRequest("codex", { artifactWrites: ["outputs/x.md"] }),
    "win32",
    "/stage/pkt",
  );
  assert.deepEqual(argv, [
    ...codexBase,
    "-c",
    'windows.sandbox="elevated"',
    "--sandbox",
    "workspace-write",
    ...codexReaderTail(
      codexServer(
        "/work tree/src/reader/server.ts",
        "/stage/pkt",
        "30000",
        "/out dir/codex.reader.jsonl",
      ),
    ),
  ]);
  assert.equal(argv.at(-1), "-");
});

test("Codex reader, schema on linux: the reader pairs follow --output-schema", () => {
  const argv = buildArgv(
    readerRequest("codex", { outputSchemaPath: "/out dir/schema.json" }),
    "linux",
    "/stage/pkt",
  );
  assert.deepEqual(argv, [
    ...codexBase,
    "--output-schema",
    "/out dir/schema.json",
    ...codexReaderTail(
      codexServer(
        "/work tree/src/reader/server.ts",
        "/stage/pkt",
        "30000",
        "/out dir/codex.reader.jsonl",
      ),
    ),
  ]);
  assert.equal(argv.at(-1), "-");
});

test("Codex reader: a path holding ' becomes a TOML basic string with escaped backslashes", () => {
  const argv = buildArgv(readerRequest("codex"), "win32", "C:\\it's\\pkt");
  const server =
    argv.find((arg) => arg.startsWith("mcp_servers.packet={")) ?? "";
  assert.ok(
    server.includes(`'--root',"C:\\\\it's\\\\pkt",'--page-bytes'`),
    server,
  );
});

const claudeBase = [
  "-p",
  "--model",
  "Gpt-6-Luna:high/x.y",
  "--no-session-persistence",
  "--output-format",
  "json",
];

test("Claude reader, plain: safe mode is replaced and only the reader tools are offered", () => {
  for (const platform of ["linux", "win32"] as const)
    assert.deepEqual(
      buildArgv(readerRequest("claude"), platform, "/stage/pkt"),
      [
        ...claudeBase,
        "--setting-sources",
        "",
        "--mcp-config",
        "/out dir/claude.mcp.json",
        "--strict-mcp-config",
        "--tools",
        "",
        "--allowedTools",
        ...readerTools,
      ],
    );
});

test("Claude reader, artifact: Edit and Write only, with --setting-sources once and no Read", () => {
  const argv = buildArgv(
    readerRequest("claude", { artifactWrites: ["outputs/x.md"] }),
    "linux",
    "/stage/pkt",
  );
  assert.deepEqual(argv, [
    ...claudeBase,
    "--mcp-config",
    "/out dir/claude.mcp.json",
    "--strict-mcp-config",
    "--tools",
    "Edit,Write",
    "--setting-sources",
    "",
    "--permission-mode",
    "dontAsk",
    "--allowedTools",
    "Edit(./outputs/**)",
    "Write(./outputs/**)",
    ...readerTools,
  ]);
  assert.equal(argv.filter((arg) => arg === "--setting-sources").length, 1);
  assert.ok(!argv.includes("Read"));
  assert.ok(!argv.includes("--safe-mode"));
});

function invokesAsBatch(args: readonly string[]): boolean {
  try {
    buildInvocation(
      { command: "C:\\bin\\copilot.cmd", args },
      "win32",
      {},
      {
        stat: () => ({ mode: 0o100755, uid: 0, gid: 0, isDirectory: false }),
        access: () => 0,
        systemDirectory: () => "C:\\Windows\\System32",
      },
    );
    return true;
  } catch (error) {
    if (/unsupported shell metacharacter/.test((error as Error).message))
      return false;
    throw error;
  }
}

test("Copilot reader, plain: the config file, the two reader tools and the packet allow rule", () => {
  const argv = buildArgv(
    readerRequest(
      "copilot",
      {},
      {
        script: "C:\\Work Tree\\server.ts",
        log: "C:\\Out Dir\\copilot.reader.jsonl",
        mcpConfig: "C:\\Out Dir\\copilot.mcp.json",
      },
    ),
    "win32",
    "C:\\Temp\\pkt dir",
  );
  assert.deepEqual(argv, [
    "--model",
    "Gpt-6-Luna:high/x.y",
    "--no-custom-instructions",
    "--disable-builtin-mcps",
    "--silent",
    "--output-format",
    "json",
    "--additional-mcp-config",
    "@C:\\Out Dir\\copilot.mcp.json",
    "--available-tools",
    "packet-list_packet_files",
    "packet-read_packet_file",
    "--allow-tool",
    "packet",
  ]);
  for (const arg of argv) assert.doesNotMatch(arg, /[()"%!^&|<>]/, arg);
  assert.ok(invokesAsBatch(argv), "the batch launcher accepts every argument");
});

test("the engine's batch rule agrees with the batch launcher's", () => {
  const probes = [
    "plain",
    "space here",
    "tab\there",
    "C:\\dir\\",
    "C:\\a dir\\",
    "a\tb\\",
    "",
    ...[...'%!^&|<>"()\r\n'].map((char) => `a${char}b`),
    ...Array.from(
      { length: 32 },
      (_, code) => `a${String.fromCharCode(code)}b`,
    ),
  ];
  for (const probe of probes)
    assert.equal(
      batchSafe(probe),
      invokesAsBatch([probe]),
      JSON.stringify(probe),
    );
});

test("reader MCP config: Claude leaves type out, Codex and Copilot use type local", () => {
  for (const lane of lanes) {
    const text = readerMcpConfig(readerRequest(lane), "/stage/pkt dir");
    const server = {
      command: node,
      args: [
        "/work tree/src/reader/server.ts",
        "--root",
        "/stage/pkt dir",
        "--page-bytes",
        String(readerPageBytes.get(lane)),
        "--log",
        `/out dir/${lane}.reader.jsonl`,
      ],
    };
    const expected = {
      mcpServers: {
        packet: lane === "claude" ? server : { type: "local", ...server },
      },
    };
    assert.equal(text, JSON.stringify(expected));
  }
});

test("a request without reader ignores the staged root", () => {
  for (const lane of lanes)
    for (const artifactWrites of [[], ["outputs/x.md"]])
      assert.deepEqual(
        buildArgv(request(lane, { artifactWrites }), "win32", "/s"),
        buildArgv(request(lane, { artifactWrites }), "win32"),
      );
});

test("effort level passes provider-specific flags on Claude, Codex, and Copilot and omits them when unset", () => {
  for (const lane of lanes) {
    const plain = buildArgv(request(lane), "linux");
    assert.ok(!plain.includes("--effort"), lane);
    assert.ok(!plain.includes("--reasoning-effort"), lane);
    assert.ok(
      !plain.some((arg) => arg.startsWith("model_reasoning_effort=")),
      lane,
    );
  }

  for (const level of EFFORT_LEVELS) {
    // Claude non-reader
    const claudePlain = buildArgv(
      request("claude", { effort: level }),
      "linux",
    );
    const claudeIdx = claudePlain.indexOf("--effort");
    assert.ok(claudeIdx >= 0, `claude plain missing --effort for ${level}`);
    assert.equal(claudePlain[claudeIdx + 1], level);

    // Claude reader
    const claudeReader = buildArgv(
      readerRequest("claude", { effort: level }),
      "linux",
      "/stage/pkt",
    );
    const claudeReaderIdx = claudeReader.indexOf("--effort");
    assert.ok(
      claudeReaderIdx >= 0,
      `claude reader missing --effort for ${level}`,
    );
    assert.equal(claudeReader[claudeReaderIdx + 1], level);

    // Codex plain & reader (before trailing "-")
    for (const platform of ["linux", "win32"] as const) {
      const codexPlain = buildArgv(
        request("codex", { effort: level }),
        platform,
      );
      const codexFlag = `model_reasoning_effort="${level}"`;
      const codexIdx = codexPlain.indexOf(codexFlag);
      assert.ok(codexIdx >= 1, `codex ${platform} missing ${codexFlag}`);
      assert.equal(codexPlain[codexIdx - 1], "-c");
      assert.equal(codexPlain.at(-1), "-");

      const codexReader = buildArgv(
        readerRequest("codex", { effort: level }),
        platform,
        "/stage/pkt",
      );
      const codexReaderIdx = codexReader.indexOf(codexFlag);
      assert.ok(
        codexReaderIdx >= 1,
        `codex reader ${platform} missing ${codexFlag}`,
      );
      assert.equal(codexReader[codexReaderIdx - 1], "-c");
      assert.equal(codexReader.at(-1), "-");
    }

    // Copilot plain & reader (uses official --reasoning-effort and remains batch-safe)
    const copilotPlain = buildArgv(
      request("copilot", { effort: level }),
      "win32",
    );
    const copilotIdx = copilotPlain.indexOf("--reasoning-effort");
    assert.ok(
      copilotIdx >= 0,
      `copilot plain missing --reasoning-effort for ${level}`,
    );
    assert.equal(copilotPlain[copilotIdx + 1], level);
    assert.ok(invokesAsBatch(copilotPlain), `copilot batchSafe for ${level}`);

    const copilotReader = buildArgv(
      readerRequest("copilot", { effort: level }),
      "win32",
      "/stage/pkt",
    );
    const copilotReaderIdx = copilotReader.indexOf("--reasoning-effort");
    assert.ok(
      copilotReaderIdx >= 0,
      `copilot reader missing --reasoning-effort for ${level}`,
    );
    assert.equal(copilotReader[copilotReaderIdx + 1], level);
    assert.ok(
      invokesAsBatch(copilotReader),
      `copilot reader batchSafe for ${level}`,
    );
  }
});

test("negative: buildArgv rejects invalid effort levels fail-closed on every lane", () => {
  const invalid = [
    "",
    " ",
    " high",
    "high ",
    "HIGH",
    "ultra",
    "none",
    "minimal",
    "high;id",
    'high"foo',
    "high'foo",
    "high\n",
  ];
  for (const lane of lanes) {
    for (const effort of invalid) {
      assert.throws(
        () => buildArgv(request(lane, { effort }), "linux"),
        /effort must be one of low, medium, high, xhigh, max/,
        `${lane} plain accepted ${JSON.stringify(effort)}`,
      );
      assert.throws(
        () => buildArgv(readerRequest(lane, { effort }), "linux", "/stage/pkt"),
        /effort must be one of low, medium, high, xhigh, max/,
        `${lane} reader accepted ${JSON.stringify(effort)}`,
      );
    }
  }
});
