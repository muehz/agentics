import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  existsSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { EOL } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  describeExit,
  git,
  gitBuffer,
  runCommand,
  runGit,
  succeeded,
  writeOutputs,
  type CommandResult,
} from "./github.ts";
import {
  captureIo,
  commitFiles,
  initRepo,
  scratchDir,
  startServer,
} from "./testing/support.ts";

function repo(): string {
  const dir = scratchDir("agentics-github-");
  initRepo(dir);
  return dir;
}

// The output is returned untrimmed.
test("git resolves standard output untrimmed", async () => {
  assert.equal(
    await git(repo(), ["rev-parse", "--is-inside-work-tree"]),
    "true\n",
  );
});

test("git rejects with the command, the exit and the trimmed stderr", async () => {
  const dir = repo();
  const zeros = "0".repeat(40);
  await assert.rejects(git(dir, ["cat-file", "-t", zeros]), (error: Error) => {
    assert.match(
      error.message,
      new RegExp(
        `^git cat-file -t ${zeros}: git exited with code 128: fatal: `,
      ),
    );
    assert.match(error.message, /could not get object info/);
    assert.equal(error.message.endsWith("\n"), false);
    return true;
  });
});

test("gitBuffer returns the exact bytes git wrote", async () => {
  const dir = repo();
  const bytes = Buffer.from([0, 1, 2, 255, 254, 13, 10, 0]);
  const sha = commitFiles(dir, { "blob.bin": bytes }, "bytes");
  assert.deepEqual(await gitBuffer(dir, ["show", `${sha}:blob.bin`]), bytes);
});

test("gitBuffer rejects like git does", async () => {
  await assert.rejects(
    gitBuffer(repo(), ["rev-parse", "--verify", "nope"]),
    /^Error: git rev-parse --verify nope: git exited with code 128: /,
  );
});

test("git writes options.input to standard input", async () => {
  assert.equal(
    await git(repo(), ["hash-object", "--stdin"], { input: "hello\n" }),
    "ce013625030ba8dba906f756967f9e9ca394464a\n",
  );
});

test("git runs with options.env instead of the process environment", async () => {
  const dir = repo();
  const identity = await git(dir, ["var", "GIT_AUTHOR_IDENT"], {
    env: { ...process.env, GIT_AUTHOR_NAME: "Env Author" },
  });
  assert.match(identity, /^Env Author </);
});

test("git says that a missing executable could not start", async () => {
  await assert.rejects(
    git(repo(), ["--version"], { env: { PATH: "" } }),
    /^Error: git --version: git could not start: spawn git ENOENT: $/,
  );
});

// A git that never started has no exit code of its own; the spawn error says what happened.
test("runGit settles a missing executable with no status and no signal", async () => {
  const result = await runGit(repo(), ["--version"], { env: { PATH: "" } });
  assert.equal(result.status, null);
  assert.equal(result.signal, null);
  assert.equal((result.spawnError as { code?: unknown }).code, "ENOENT");
});

const NODE = process.execPath;

test("runCommand runs any program and names a nonzero exit by its code", async () => {
  const result = await runCommand(NODE, ["-e", "process.exit(3)"], {
    name: "node",
  });
  assert.equal(result.status, 3);
  assert.equal(succeeded(result), false);
  assert.equal(describeExit(result), "node exited with code 3");
});

test(
  "runCommand names the signal that killed the program",
  { skip: process.platform === "win32" && "Windows has no POSIX signals" },
  async () => {
    const result = await runCommand(
      NODE,
      ["-e", "process.kill(process.pid, 'SIGKILL')"],
      { name: "node" },
    );
    assert.equal(succeeded(result), false);
    assert.equal(describeExit(result), "node was killed by SIGKILL");
  },
);

test("runCommand names a program that could not start by the name the call site gives, never its arguments", async () => {
  const result = await runCommand("agentics-no-such-program", ["--flag"], {
    env: { PATH: "" },
  });
  assert.equal(succeeded(result), false);
  assert.equal(
    describeExit(result),
    "agentics-no-such-program could not start: spawn agentics-no-such-program ENOENT",
  );
});

// Two pipes give no order between writes that land together, so the child
// pauses between them.
test("runCommand keeps stdout, stderr and their combined output in arrival order", async () => {
  const script = [
    "const fs = require('node:fs');",
    "fs.writeSync(1, 'one ');",
    "setTimeout(() => fs.writeSync(2, 'two '), 200);",
    "setTimeout(() => fs.writeSync(1, 'three'), 400);",
  ].join("");
  const result = await runCommand(NODE, ["-e", script]);
  assert.equal(succeeded(result), true);
  assert.equal(result.stdout.toString("utf8"), "one three");
  assert.equal(result.stderr.toString("utf8"), "two ");
  assert.equal(result.output.toString("utf8"), "one two three");
});

test("runCommand runs in options.cwd", async () => {
  const dir = scratchDir("agentics-github-");
  const result = await runCommand(
    NODE,
    ["-e", "process.stdout.write(process.cwd())"],
    { cwd: dir },
  );
  assert.equal(realpathSync(result.stdout.toString("utf8")), realpathSync(dir));
});

function ended(fields: Partial<CommandResult>): CommandResult {
  return {
    command: "git",
    status: null,
    signal: null,
    spawnError: undefined,
    stdout: Buffer.alloc(0),
    stderr: Buffer.alloc(0),
    output: Buffer.alloc(0),
    ...fields,
  };
}

test("describeExit renders the three failure sentences", () => {
  assert.equal(
    describeExit(ended({ status: 128 })),
    "git exited with code 128",
  );
  assert.equal(
    describeExit(ended({ signal: "SIGTERM" })),
    "git was killed by SIGTERM",
  );
  const denied = Object.assign(new Error("spawn git EACCES"), {
    code: "EACCES",
  });
  assert.equal(
    describeExit(ended({ spawnError: denied })),
    "git could not start: spawn git EACCES",
  );
});

const DELIMITER = "_GitHubActionsFileCommandDelimeter_";

// The whole file is compared, and the keys are given out of order on purpose.
test("writeOutputs appends sorted multi-line file commands to GITHUB_OUTPUT", () => {
  const path = join(scratchDir("agentics-github-"), "outputs");
  writeFileSync(path, `before=1${EOL}`);
  writeOutputs({ tag: "v1.2.3", sha: "abc" }, { GITHUB_OUTPUT: path });
  assert.equal(
    readFileSync(path, "utf8"),
    `before=1${EOL}` +
      `sha<<${DELIMITER}${EOL}abc${EOL}${DELIMITER}${EOL}` +
      `tag<<${DELIMITER}${EOL}v1.2.3${EOL}${DELIMITER}${EOL}`,
  );
});

test("writeOutputs writes an empty value and a multi-line value as given", () => {
  const path = join(scratchDir("agentics-github-"), "outputs");
  writeOutputs({ resume_tag: "", notes: "a\nb" }, { GITHUB_OUTPUT: path });
  assert.equal(
    readFileSync(path, "utf8"),
    `notes<<${DELIMITER}${EOL}a\nb${EOL}${DELIMITER}${EOL}` +
      `resume_tag<<${DELIMITER}${EOL}${EOL}${DELIMITER}${EOL}`,
  );
});

// Windows has no POSIX permission bits to compare.
test(
  "writeOutputs creates GITHUB_OUTPUT with mode 0644 even under an open umask",
  { skip: process.platform === "win32" },
  () => {
    const path = join(scratchDir("agentics-github-"), "outputs");
    const previous = process.umask(0);
    try {
      writeOutputs({ tag: "v1.2.3" }, { GITHUB_OUTPUT: path });
    } finally {
      process.umask(previous);
    }
    assert.equal(statSync(path).mode & 0o777, 0o644);
  },
);

test("writeOutputs creates no file when there is nothing to write", () => {
  const path = join(scratchDir("agentics-github-"), "outputs");
  writeOutputs({}, { GITHUB_OUTPUT: path });
  assert.equal(existsSync(path), false);
});

// An empty GITHUB_OUTPUT is unset.
test("writeOutputs writes sorted key=value lines when GITHUB_OUTPUT is unset or empty", () => {
  for (const env of [{}, { GITHUB_OUTPUT: undefined }, { GITHUB_OUTPUT: "" }]) {
    const captured = captureIo();
    writeOutputs(
      { tag: "v1.2.3", sha: "abc", bundle: "agentics.tar.gz" },
      env,
      captured.io.stdout,
    );
    assert.equal(
      captured.stdout(),
      "bundle=agentics.tar.gz\nsha=abc\ntag=v1.2.3\n",
    );
    assert.equal(captured.stderr(), "");
  }
});

test("writeOutputs throws a GITHUB_OUTPUT error for an unwritable path", () => {
  const path = join(scratchDir("agentics-github-"), "absent", "outputs");
  assert.throws(
    () => writeOutputs({ tag: "v1.2.3" }, { GITHUB_OUTPUT: path }),
    {
      message: `write GITHUB_OUTPUT: unable to write command to the environment file: ${path}: does not exist`,
    },
  );
});

// A workflow redirects the producer's stdout to the file consumed by --published.
// A late error must leave it empty even after valid pages have been read.
async function produceListing(apiUrl: string) {
  return new Promise<{
    code: number | string | null | undefined;
    stdout: string;
    stderr: string;
  }>((resolve, reject) => {
    execFile(
      NODE,
      [join(import.meta.dirname, "github.ts")],
      {
        encoding: "utf8",
        timeout: 10000,
        env: {
          GITHUB_REPOSITORY: "o/r",
          GITHUB_API_URL: apiUrl,
          GH_TOKEN: "fixture",
        },
      },
      (error, stdout, stderr) => {
        if (error && (error.killed || typeof error.code !== "number"))
          return reject(error);
        resolve({ code: error ? error.code : 0, stdout, stderr });
      },
    );
  });
}

function releaseRow(id: number) {
  return { id, tag_name: `v1.0.${id}`, draft: false, prerelease: false };
}

function nextLink(url: string, page: string | number) {
  return `<${url}/repos/o/r/releases?per_page=100&page=${page}>; rel="next"`;
}

test("the published listing exhausts more than 1000 releases, including published prereleases and excluding drafts", async () => {
  const rows = Array.from({ length: 1001 }, (_, i) => releaseRow(i + 1));
  rows[0]!.draft = true;
  rows[1000]!.prerelease = true;
  const server = await startServer((req, _body, res) => {
    const page = Number(
      new URL(req.url!, server.url).searchParams.get("page") ?? 1,
    );
    if (page !== server.requests.length || page > 11)
      throw new Error("unexpected page");
    if (page < 11) res.setHeader("Link", nextLink(server.url, page + 1));
    res.end(JSON.stringify(rows.slice((page - 1) * 100, page * 100)));
  });
  try {
    const result = await produceListing(server.url);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(server.requests.length, 11, "read every page");
    for (const request of server.requests) {
      assert.equal(request.method, "GET");
      assert.equal(
        new URL(request.url, server.url).pathname,
        "/repos/o/r/releases",
      );
      assert.equal(request.headers.authorization, "Bearer fixture");
    }
    const listing = JSON.parse(result.stdout);
    assert.deepEqual(Object.keys(listing).sort(), [
      "complete",
      "publishedTags",
    ]);
    assert.equal(listing.complete, true);
    assert.deepEqual(
      listing.publishedTags.sort(),
      rows
        .slice(1)
        .map((row) => row.tag_name)
        .sort(),
    );
  } finally {
    await server.close();
  }
});

const lastPage = releaseRow(101);

// A full response without rel=next could be the exact end or a lost Link
// header. The next page can confirm the former or contradict the latter.
for (const count of [100, 200]) {
  test(`an exact multiple of ${count} releases needs an empty terminal probe without rel=last`, async () => {
    const rows = Array.from({ length: count }, (_, i) => releaseRow(i + 1));
    const server = await startServer((req, _body, res) => {
      const page = Number(
        new URL(req.url!, server.url).searchParams.get("page") ?? 1,
      );
      if (page * 100 < count)
        res.setHeader("Link", nextLink(server.url, page + 1));
      res.end(JSON.stringify(rows.slice((page - 1) * 100, page * 100)));
    });
    try {
      const result = await produceListing(server.url);
      assert.equal(result.code, 0, result.stderr);
      assert.deepEqual(
        server.requests.map((r) =>
          Number(new URL(r.url, server.url).searchParams.get("page") ?? 1),
        ),
        count === 100 ? [1, 2] : [1, 2, 3],
      );
      assert.deepEqual(JSON.parse(result.stdout), {
        complete: true,
        publishedTags: rows.map((row) => row.tag_name),
      });
    } finally {
      await server.close();
    }
  });
}

for (const [name, status, body, reason, link] of [
  [
    "lost next link hiding another release",
    200,
    JSON.stringify([lastPage]),
    /truncated|missing next|contradict/i,
  ],
  ["failed terminal probe", 503, '{"message":"unavailable"}', /503/],
  ["malformed terminal probe", 200, "[", /unreadable|JSON/i],
  [
    "terminal probe advertising more rows",
    200,
    "[]",
    /truncated|contradict/i,
    "next",
  ],
  [
    "terminal probe contradicting the last page",
    200,
    "[]",
    /truncated|contradict/i,
    "last",
  ],
] as const) {
  test("the published listing refuses a " + name, async () => {
    const server = await startServer((_req, _body, res) => {
      if (server.requests.length === 1) {
        res.end(
          JSON.stringify(
            Array.from({ length: 100 }, (_, i) => releaseRow(i + 1)),
          ),
        );
        return;
      }
      res.statusCode = status;
      if (link)
        res.setHeader(
          "Link",
          nextLink(server.url, 3).replace('rel="next"', `rel="${link}"`),
        );
      res.end(body);
    });
    try {
      const result = await produceListing(server.url);
      assert.equal(result.code, 1, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(server.requests.length, 2);
      assert.equal(
        new URL(server.requests[1]!.url, server.url).searchParams.get("page"),
        "2",
      );
      assert.match(result.stderr, reason);
    } finally {
      await server.close();
    }
  });
}

test("an advertised last page proves completion at exactly 200 releases", async () => {
  const server = await startServer((_req, _body, res) => {
    const page = server.requests.length;
    if (page > 2) throw new Error("unexpected probe past advertised end");
    if (page === 1) {
      const next = nextLink(server.url, 2);
      res.setHeader(
        "Link",
        next + ", " + next.replace('rel="next"', 'rel="last"'),
      );
    }
    res.end(
      JSON.stringify(
        Array.from({ length: 100 }, (_, i) =>
          releaseRow((page - 1) * 100 + i + 1),
        ),
      ),
    );
  });
  try {
    const result = await produceListing(server.url);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(server.requests.length, 2);
    assert.equal(JSON.parse(result.stdout).publishedTags.length, 200);
  } finally {
    await server.close();
  }
});

test("a changing last page cannot certify a full response", async () => {
  const server = await startServer((_req, _body, res) => {
    const page = server.requests.length;
    if (page > 2) throw new Error("unexpected page");
    const next = nextLink(server.url, page + 1);
    res.setHeader(
      "Link",
      next + ", " + next.replace('rel="next"', 'rel="last"'),
    );
    res.end(
      JSON.stringify(
        Array.from({ length: 100 }, (_, i) =>
          releaseRow((page - 1) * 100 + i + 1),
        ),
      ),
    );
  });
  try {
    const result = await produceListing(server.url);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /pagination changed/i);
    assert.equal(server.requests.length, 2);
  } finally {
    await server.close();
  }
});

const failures: [
  string,
  { status?: number; body?: unknown; next?: string; truncated?: boolean },
  RegExp,
][] = [
  [
    "failed page",
    { status: 503, body: { message: "service unavailable" } },
    /503/,
  ],
  ["partial content", { status: 206 }, /206|partial/i],
  ["truncated JSON", { truncated: true }, /unreadable|JSON/i],
  ["non-array page", { body: { items: [lastPage] } }, /shape|array/i],
  ["empty advertised page", { body: [] }, /page size|empty page/i],
  [
    "missing draft status",
    { body: [{ id: 101, tag_name: lastPage.tag_name, prerelease: false }] },
    /draft/i,
  ],
  [
    "mistyped draft status",
    { body: [{ ...lastPage, draft: "false" }] },
    /draft/i,
  ],
  [
    "noncanonical published tag",
    { body: [{ ...lastPage, tag_name: "v1.0.0101" }] },
    /tag/i,
  ],
  [
    "duplicate across pages",
    { body: [{ ...lastPage, tag_name: releaseRow(1).tag_name }] },
    /duplicate/i,
  ],
  ["malformed next link", { next: "bad" }, /page|pagination|link/i],
  ["repeated next page", { next: "2" }, /page|pagination|link/i],
  ["skipped next page", { next: "4" }, /page|pagination|link/i],
];
for (const [name, failure, reason] of failures) {
  test(
    "the published listing emits nothing on a second-page failure: " + name,
    async () => {
      const server = await startServer((_req, _body, res) => {
        if (server.requests.length === 1) {
          res.setHeader("Link", nextLink(server.url, 2));
          res.end(
            JSON.stringify(
              Array.from({ length: 100 }, (_, i) => releaseRow(i + 1)),
            ),
          );
          return;
        }
        if (server.requests.length > 2)
          throw new Error("followed invalid pagination");
        res.statusCode = failure.status ?? 200;
        if (failure.next)
          res.setHeader("Link", nextLink(server.url, failure.next));
        res.end(
          failure.truncated ? "[" : JSON.stringify(failure.body ?? [lastPage]),
        );
      });
      try {
        const result = await produceListing(server.url);
        assert.equal(result.code, 1, result.stderr);
        assert.equal(server.requests.length, 2);
        assert.equal(
          new URL(server.requests[1]!.url, server.url).searchParams.get("page"),
          "2",
        );
        assert.match(result.stderr, reason);
        assert.equal(result.stdout, "");
      } finally {
        await server.close();
      }
    },
  );
}
