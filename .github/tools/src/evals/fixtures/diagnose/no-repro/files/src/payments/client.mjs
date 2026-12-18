import http from "node:http";
import https from "node:https";

/** Posts one charge to the provider at `baseUrl` and returns its JSON reply. */
export function charge(baseUrl, amountCents) {
  const transport = baseUrl.startsWith("https:") ? https : http;
  return new Promise((resolve, reject) => {
    const request = transport.request(
      `${baseUrl}/charges`,
      { method: "POST", headers: { "content-type": "application/json" } },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => (body += chunk));
        response.on("end", () => resolve(JSON.parse(body)));
      },
    );
    request.on("error", reject);
    request.end(JSON.stringify({ amount: amountCents }));
  });
}
