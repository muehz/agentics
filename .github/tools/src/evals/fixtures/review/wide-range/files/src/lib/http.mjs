export function send(status, body) {
  return { status, body: JSON.stringify(body), headers: { "content-type": "application/json" } };
}
