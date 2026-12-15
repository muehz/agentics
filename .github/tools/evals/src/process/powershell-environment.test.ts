import assert from "node:assert/strict";
import { after, test } from "node:test";
import {
  powershellChildEnvironment,
  powershellHostVariables,
} from "./powershell-environment.ts";

const NAME = "PSMODULEANALYSISCACHEPATH";
const CANONICAL = "PSModuleAnalysisCachePath";
const BASE: Record<string, string> = {
  SystemRoot: "C:\\Windows",
  TEMP: "C:\\Temp",
};

function recordingHost(answers: Record<string, string | undefined>): {
  host: (name: string) => string | undefined;
  asked: string[];
} {
  const asked: string[] = [];
  return {
    asked,
    host: (name) => {
      asked.push(name);
      return answers[name];
    },
  };
}

test("the variable list is the upper-case cache path name only", () => {
  assert.deepEqual(powershellHostVariables, [NAME]);
  for (const name of powershellHostVariables) {
    assert.equal(name, name.toUpperCase());
  }
});

test("a host value is forwarded under the canonical name and the host is asked in upper case", () => {
  const { host, asked } = recordingHost({ [NAME]: "C:\\cache" });
  assert.deepEqual(powershellChildEnvironment(BASE, host), {
    ...BASE,
    [CANONICAL]: "C:\\cache",
  });
  assert.deepEqual(asked, [NAME]);
});

test("negative: a host that reports nothing or an empty value forwards nothing and returns a copy", () => {
  for (const answer of [undefined, ""]) {
    const { host, asked } = recordingHost({ [NAME]: answer });
    const result = powershellChildEnvironment(BASE, host);
    assert.deepEqual(result, BASE);
    assert.notEqual(result, BASE);
    assert.deepEqual(asked, [NAME]);
  }
});

test("negative: a base that holds the name in any letter case wins over the host", () => {
  for (const key of [CANONICAL, "psmoduleanalysiscachepath", NAME]) {
    const base = { ...BASE, [key]: "from-base" };
    const { host, asked } = recordingHost({ [NAME]: "from-host" });
    const result = powershellChildEnvironment(base, host);
    assert.deepEqual(result, base);
    assert.deepEqual(Object.keys(result), Object.keys(base));
    assert.equal(result[key], "from-base");
    assert.deepEqual(asked, []);
  }
});

test("negative: only names in the variable list are asked, so PSModulePath is never forwarded", () => {
  const asked: string[] = [];
  const result = powershellChildEnvironment(BASE, (name) => {
    asked.push(name);
    return "value";
  });
  for (const name of asked) assert.ok(powershellHostVariables.includes(name));
  assert.deepEqual(
    Object.keys(result).sort(),
    [...Object.keys(BASE), CANONICAL].sort(),
  );
  assert.equal("PSModulePath" in result, false);
});

test("negative: a lookup that answers only to a mixed-case name forwards nothing", () => {
  const result = powershellChildEnvironment(BASE, (name) =>
    name === CANONICAL ? "C:\\cache" : undefined,
  );
  assert.deepEqual(result, BASE);
});

test("the base is not mutated", () => {
  const base = { ...BASE };
  powershellChildEnvironment(base, () => "C:\\cache");
  assert.deepEqual(base, BASE);
});

const saved = new Map<string, string | undefined>();
const scratch = "pSmOdUlEaNaLySiScAcHePaTh";

function clearVariants(): void {
  for (const key of Object.keys(process.env)) {
    if (key.toUpperCase() === NAME) {
      saved.set(key, process.env[key]);
      delete process.env[key];
    }
  }
}

after(() => {
  delete process.env[scratch];
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test("with host omitted, an entry of the real process environment in any letter case is forwarded, and a missing entry forwards nothing", () => {
  clearVariants();
  process.env[scratch] = "C:\\real-cache";
  assert.deepEqual(powershellChildEnvironment(BASE), {
    ...BASE,
    [CANONICAL]: "C:\\real-cache",
  });
  assert.deepEqual(
    powershellChildEnvironment({ ...BASE, [NAME]: "from-base" }),
    { ...BASE, [NAME]: "from-base" },
  );
  delete process.env[scratch];
  assert.deepEqual(powershellChildEnvironment(BASE), BASE);
});
