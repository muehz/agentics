import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { detectRateLimit, matchRateLimitText } from "./rate-limit.ts";

const temps: string[] = [];
after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "agentics-rate-limit-"));
  temps.push(dir);
  return dir;
}

test("matchRateLimitText recognizes provider rate-limit and overload diagnostics", () => {
  assert.equal(
    matchRateLimitText("Error: 429 Too Many Requests from api.anthropic.com"),
    "too many requests",
  );
  assert.equal(
    matchRateLimitText(
      '{"error":{"type":"rate_limit_error","message":"slow"}}',
    ),
    "rate limit",
  );
  assert.equal(
    matchRateLimitText("HTTP/2 429 received while calling endpoint"),
    "HTTP 429",
  );
  assert.equal(
    matchRateLimitText('{"type":"overloaded_error","message":"Overloaded"}'),
    "provider overloaded",
  );
  assert.equal(
    matchRateLimitText("Exceeded concurrency limit for organization"),
    "concurrency limit",
  );
  assert.equal(
    matchRateLimitText("You've hit your limit · resets 8pm"),
    "quota/usage limit",
  );
  assert.equal(
    matchRateLimitText("Error: insufficient_quota on gpt-6-luna"),
    "quota/usage limit",
  );
});

test("negative: matchRateLimitText ignores unrelated errors and bare numbers", () => {
  assert.equal(matchRateLimitText("exit status 1: syntax error"), null);
  assert.equal(matchRateLimitText("processed 429 items successfully"), null);
  assert.equal(
    matchRateLimitText("authentication failed: 401 unauthorized"),
    null,
  );
  assert.equal(matchRateLimitText(""), null);
});

test("detectRateLimit inspects stderr first, then stdout, and ignores missing files", async () => {
  const dir = tempDir();
  const stdout = join(dir, "lane.stdout");
  const stderr = join(dir, "lane.stderr");
  writeFileSync(
    stdout,
    '{"type":"result","is_error":true,"result":"429 Too Many Requests"}',
  );
  writeFileSync(stderr, "rate_limit_error: slow down\n");
  assert.equal(await detectRateLimit(stdout, stderr), "rate limit");

  writeFileSync(stderr, "plain cli error\n");
  assert.equal(await detectRateLimit(stdout, stderr), "too many requests");

  writeFileSync(stdout, "x".repeat(256 * 1024) + "\nHTTP 429\n");
  assert.equal(await detectRateLimit(stdout, stderr), "HTTP 429");

  writeFileSync(
    stdout,
    '{"type":"result","is_error":false,"result":"The API should enforce a rate limit."}\n',
  );
  assert.equal(await detectRateLimit(stdout, stderr), null);

  assert.equal(
    await detectRateLimit(join(dir, "missing-out"), join(dir, "missing-err")),
    null,
  );
});
