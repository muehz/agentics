import assert from "node:assert/strict";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import test from "node:test";
import { listOpenQualityIssues } from "./issues.ts";

async function stub(
  reply: (req: IncomingMessage, res: ServerResponse, base: string) => void,
) {
  const requests: {
    method?: string;
    url?: string;
    auth?: string;
    accept?: string;
    agent?: string;
  }[] = [];
  let base = "";
  const server = createServer((req, res) => {
    requests.push({
      method: req.method,
      url: req.url,
      auth: req.headers.authorization,
      accept: req.headers.accept,
      agent: req.headers["user-agent"],
    });
    res.setHeader("Content-Type", "application/json");
    reply(req, res, base);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  base = `http://127.0.0.1:${address.port}`;
  return {
    base,
    requests,
    async close() {
      const closed = new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
      server.closeAllConnections();
      await closed;
    },
  };
}

test("negative: fetches every page and omits pull requests", async () => {
  const host = await stub((req, res, base) => {
    if (req.url?.includes("page=2")) res.end('[{"number":3,"title":"third"}]');
    else {
      res.setHeader(
        "Link",
        `<${base}/repos/o/r/issues?page=2>; rel="next", <${base}/repos/o/r/issues?page=9>; rel="last"`,
      );
      res.end(
        JSON.stringify([
          { number: 1, title: "first", pull_request: null },
          { number: 2, title: "pull request", pull_request: {} },
        ]),
      );
    }
  });
  try {
    const issues = await listOpenQualityIssues({
      owner: "o",
      name: "r",
      env: {
        GH_TOKEN: " x ",
        GITHUB_TOKEN: "y",
        GITHUB_API_URL: host.base,
      },
    });
    assert.equal(host.requests.length, 2, "second page not fetched");
    assert.ok(
      !issues.some((issue) => issue.number === 2),
      "pull request listed as issue",
    );
    assert.deepEqual(issues, [
      { number: 1, title: "first" },
      { number: 3, title: "third" },
    ]);
    assert.deepEqual(
      host.requests.map(({ method, url }) => `${method} ${url}`),
      [
        "GET /repos/o/r/issues?labels=skill-quality&per_page=100&state=open",
        "GET /repos/o/r/issues?labels=skill-quality&page=2&per_page=100&state=open",
      ],
    );
    for (const req of host.requests) {
      assert.equal(req.auth, "Bearer x");
      assert.equal(req.accept, "application/vnd.github.v3+json");
      assert.ok(req.agent);
    }
  } finally {
    await host.close();
  }
});

test("uses fallback credential and normalizes override path slash", async () => {
  const host = await stub((_req, res) => res.end("[]"));
  try {
    for (const base of [
      host.base,
      host.base + "/",
      host.base + "/api/v3",
      host.base + "/api/v3/",
    ]) {
      await listOpenQualityIssues({
        owner: "o",
        name: "r",
        env: {
          GH_TOKEN: " \t ",
          GITHUB_TOKEN: " y ",
          GITHUB_API_URL: ` ${base} `,
        },
      });
    }
    assert.deepEqual(
      host.requests.map((req) => req.url?.split("?")[0]),
      [
        "/repos/o/r/issues",
        "/repos/o/r/issues",
        "/api/v3/repos/o/r/issues",
        "/api/v3/repos/o/r/issues",
      ],
      "request path lost its slash",
    );
    assert.ok(host.requests.every((req) => req.auth === "Bearer y"));
  } finally {
    await host.close();
  }
});

test("missing caller credential fails before fetching", async () => {
  let calls = 0;
  await assert.rejects(
    listOpenQualityIssues({
      owner: "o",
      name: "r",
      env: {},
      fetchImpl: async () => {
        calls++;
        return new Response("[]");
      },
    }),
    { message: "no GitHub credential: set GH_TOKEN or GITHUB_TOKEN" },
  );
  assert.equal(calls, 0);
});

test("pagination keeps the configured host and Go whitespace semantics", async () => {
  const urls: string[] = [];
  const result = await listOpenQualityIssues({
    owner: "o",
    name: "r",
    env: {
      GH_TOKEN: "\u0085x\u00a0",
      GITHUB_API_URL: "http://127.0.0.1:1234/api/",
    },
    fetchImpl: async (input, options) => {
      urls.push(String(input));
      assert.equal(
        new Headers(options?.headers).get("Authorization"),
        "Bearer x",
      );
      if (urls.length === 1)
        return new Response('[{"number":1}]', {
          headers: {
            Link: '<https://never-contact.invalid/issues?page=2>; rel="next"',
          },
        });
      return new Response('[{"title":"untitled number"}]');
    },
  });
  assert.deepEqual(urls, [
    "http://127.0.0.1:1234/api/repos/o/r/issues?labels=skill-quality&per_page=100&state=open",
    "http://127.0.0.1:1234/api/repos/o/r/issues?labels=skill-quality&page=2&per_page=100&state=open",
  ]);
  assert.deepEqual(result, [
    { number: 1, title: "" },
    { number: 0, title: "untitled number" },
  ]);
});

test("formats HTTP errors with sorted original request URL", async () => {
  const host = await stub((_req, res) => {
    res.statusCode = 500;
    res.end('{"message":"boom"}');
  });
  try {
    await assert.rejects(
      listOpenQualityIssues({
        owner: "o",
        name: "r",
        env: { GH_TOKEN: "x", GITHUB_API_URL: host.base },
      }),
      {
        message: `GET ${host.base}/repos/o/r/issues?labels=skill-quality&per_page=100&state=open: 500 boom []`,
      },
    );
  } finally {
    await host.close();
  }
  await assert.rejects(
    listOpenQualityIssues({
      owner: "o",
      name: "r",
      env: { GH_TOKEN: "x" },
      fetchImpl: async () => new Response("not JSON", { status: 503 }),
    }),
    {
      message:
        "GET https://api.github.com/repos/o/r/issues?labels=skill-quality&per_page=100&state=open: 503  []",
    },
  );
});

test("production defaults use injected fetch with bounded caller cancellation", async () => {
  for (const override of [
    undefined,
    "",
    " https://api.github.com ",
    "https://api.github.com/",
  ]) {
    let seen = "";
    await listOpenQualityIssues({
      owner: "o",
      name: "r",
      env: { GH_TOKEN: "x", GITHUB_API_URL: override },
      fetchImpl: async (input, options) => {
        seen = String(input);
        assert.ok(
          options?.signal instanceof AbortSignal,
          "request has no timeout signal",
        );
        assert.equal(options.signal.aborted, false);
        return new Response("[]");
      },
    });
    assert.equal(
      seen,
      "https://api.github.com/repos/o/r/issues?labels=skill-quality&per_page=100&state=open",
    );
  }
  const controller = new AbortController();
  const reason = new Error("caller cancelled");
  controller.abort(reason);
  await assert.rejects(
    listOpenQualityIssues({
      owner: "o",
      name: "r",
      env: { GH_TOKEN: "x" },
      signal: controller.signal,
      fetchImpl: async (_input, options) => {
        assert.equal(options?.signal?.aborted, true);
        throw options?.signal?.reason;
      },
    }),
    reason,
  );
});

test("empty and null issue pages produce an empty result", async () => {
  for (const response of [
    new Response(null, { status: 204 }),
    new Response("null"),
  ]) {
    assert.deepEqual(
      await listOpenQualityIssues({
        owner: "o",
        name: "r",
        env: { GH_TOKEN: "x" },
        fetchImpl: async () => response,
      }),
      [],
    );
  }
});

// Go TestNewClientPrefersGHToken also requires a 30-second HTTP client timeout.
test(
  "GitHub issue requests use a 30000 ms timeout that cancels pending fetch",
  { timeout: 2000 },
  async (t) => {
    for (const withCallerSignal of [false, true]) {
      const timeout = new AbortController();
      const caller = new AbortController();
      const reason = new Error("controlled GitHub request timeout");
      const delays: number[] = [];
      const factory = t.mock.method(AbortSignal, "timeout", (delay: number) => {
        delays.push(delay);
        return timeout.signal;
      });
      let received: AbortSignal | null | undefined;
      let dispose = () => {};
      try {
        const pending = listOpenQualityIssues({
          owner: "o",
          name: "r",
          env: { GH_TOKEN: "synthetic" },
          signal: withCallerSignal ? caller.signal : undefined,
          fetchImpl: async (_input, options) => {
            received = options?.signal;
            return new Promise<Response>((_resolve, reject) => {
              const abort = () => reject(received?.reason);
              const guard = setTimeout(
                () =>
                  reject(
                    new Error("pending fetch missed timeout cancellation"),
                  ),
                500,
              );
              received?.addEventListener("abort", abort, { once: true });
              dispose = () => {
                clearTimeout(guard);
                received?.removeEventListener("abort", abort);
                reject(new Error("pending fetch disposed"));
              };
            });
          },
        });
        // Keep cleanup safe even when an assertion fails before awaiting the request.
        void pending.catch(() => {});
        assert.deepEqual(delays, [30000]);
        assert.ok(received instanceof AbortSignal);
        assert.equal(received.aborted, false);
        timeout.abort(reason);
        await assert.rejects(pending, (error) => error === reason);
        assert.equal(received.aborted, true);
        assert.equal(caller.signal.aborted, false);
      } finally {
        dispose();
        factory.mock.restore();
      }
    }
  },
);

// Returns the page the second request asked for, or null when the Link header
// on the first page did not lead to a second request.
async function followedPage(link: string): Promise<string | null> {
  const urls: URL[] = [];
  await listOpenQualityIssues({
    owner: "o",
    name: "r",
    env: { GH_TOKEN: "x", GITHUB_API_URL: "http://127.0.0.1:1234/" },
    fetchImpl: async (input) => {
      urls.push(new URL(String(input)));
      return urls.length === 1
        ? new Response("[]", { headers: { Link: link } })
        : new Response("[]");
    },
  });
  assert.ok(urls.length <= 2, `followed ${urls.length - 1} pages`);
  return urls[1]?.searchParams.get("page") ?? null;
}

test("a rel=next page must be a whole signed decimal within int64 to be followed", async () => {
  const next = (page: string) =>
    followedPage(`<https://x.invalid/issues?page=${page}>; rel="next"`);
  assert.equal(await next("12"), "12");
  assert.equal(await next("%2B5"), "5");
  assert.equal(await next("9223372036854775807"), "9223372036854775807");
  assert.equal(await next("-9223372036854775808"), "-9223372036854775808");
  for (const rejected of [
    "9223372036854775808",
    "-9223372036854775809",
    "0x10",
    "%205",
    "7%20",
  ])
    assert.equal(await next(rejected), null, rejected);
});

test("a rel=next link reads since when it has no page, and its target must close with >", async () => {
  assert.equal(
    await followedPage(`<https://x.invalid/issues?since=7>; rel="next"`),
    "7",
  );
  assert.equal(
    await followedPage(`<https://x.invalid/issues?page=23x; rel="next"`),
    null,
  );
});

test("an error body whose message is not a string leaves the message empty", async () => {
  await assert.rejects(
    listOpenQualityIssues({
      owner: "o",
      name: "r",
      env: { GH_TOKEN: "x" },
      fetchImpl: async () => new Response('{"message":42}', { status: 502 }),
    }),
    {
      message:
        "GET https://api.github.com/repos/o/r/issues?labels=skill-quality&per_page=100&state=open: 502  []",
    },
  );
});
