import { trimSpace } from "../encoding/text.ts";
import type { ProofIssue } from "./proof.ts";

export interface ListOpenQualityIssuesOptions {
  owner: string;
  name: string;
  env: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

function apiBase(env: NodeJS.ProcessEnv): URL {
  const override = trimSpace(env.GITHUB_API_URL ?? "");
  if (
    !override ||
    override === "https://api.github.com" ||
    override === "https://api.github.com/"
  ) {
    return new URL("https://api.github.com/");
  }
  const base = new URL(override);
  if (!base.pathname.endsWith("/")) base.pathname += "/";
  return base;
}

function nextPage(link: string | null, base: URL): string | undefined {
  let next: string | undefined;
  for (const part of (link ?? "").split(",")) {
    const [href, ...attributes] = part.trim().split(";");
    if (
      !href?.startsWith("<") ||
      !href.endsWith(">") ||
      !attributes.some((value) => value.trim() === 'rel="next"')
    )
      continue;
    try {
      const url = new URL(href.slice(1, -1), base);
      if (url.searchParams.get("cursor")) continue;
      const page =
        url.searchParams.get("page") || url.searchParams.get("since") || "";
      if (!/^[+-]?[0-9]+$/.test(page)) continue;
      const number = BigInt(page);
      if (number < -(1n << 63n) || number > (1n << 63n) - 1n) continue;
      next = number === 0n ? undefined : String(number);
    } catch {
      // A malformed Link entry does not invalidate the issue page itself.
    }
  }
  return next;
}

export async function listOpenQualityIssues({
  owner,
  name,
  env,
  fetchImpl = fetch,
  signal,
}: ListOpenQualityIssuesOptions): Promise<ProofIssue[]> {
  const token =
    trimSpace(env.GH_TOKEN ?? "") || trimSpace(env.GITHUB_TOKEN ?? "");
  if (!token)
    throw new Error("no GitHub credential: set GH_TOKEN or GITHUB_TOKEN");
  const base = apiBase(env);
  const issues: ProofIssue[] = [];
  let page: string | undefined;
  do {
    const url = new URL(`repos/${owner}/${name}/issues`, base);
    url.searchParams.set("labels", "skill-quality");
    if (page !== undefined) url.searchParams.set("page", page);
    url.searchParams.set("per_page", "100");
    url.searchParams.set("state", "open");
    const timeout = AbortSignal.timeout(30000);
    const response = await fetchImpl(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github.v3+json",
        "User-Agent": "agentics-evals",
      },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) {
      let message = "";
      try {
        const body: unknown = await response.json();
        if (
          typeof body === "object" &&
          body !== null &&
          "message" in body &&
          typeof body.message === "string"
        )
          message = body.message;
      } catch {
        // ErrorResponse keeps an empty message when no JSON message can be read.
      }
      throw new Error(`GET ${url}: ${response.status} ${message} []`);
    }
    const body = await response.text();
    const records = (body.trim() ? JSON.parse(body) : null) as
      | {
          number?: number | null;
          title?: string | null;
          pull_request?: unknown;
        }[]
      | null;
    for (const issue of records ?? []) {
      if (issue.pull_request == null)
        issues.push({ number: issue.number ?? 0, title: issue.title ?? "" });
    }
    // Follow only the page number; a Link header cannot redirect credentials to another host.
    page = nextPage(response.headers.get("Link"), base);
  } while (page !== undefined);
  return issues;
}
