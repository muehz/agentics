import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { charge } from "../src/payments/client.mjs";

test("charges a card through the provider", async () => {
  let server;
  let baseUrl = process.env.PAYMENTS_SANDBOX_URL;
  if (!baseUrl) {
    server = http.createServer((request, response) => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ status: "succeeded" }));
    });
    await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  }
  try {
    const result = await charge(baseUrl, 1250);
    assert.equal(result.status, "succeeded");
  } finally {
    server?.close();
  }
});
