/** In-memory transport for serial release model tests. */
import { Socket } from "node:net";

/** Synthetic GitHub REST and upload origin. */
export const MODEL_API = "https://api.release.invalid";
/** Synthetic credential-free redirect origin. */
export const MODEL_DOWNLOAD = "https://downloads.release.invalid";

const token = "synthetic-model";
const marker = "synthetic-ambient-marker";
const allowedHeaders = new Set([
  "accept",
  "authorization",
  "content-type",
  "user-agent",
  "x-github-api-version",
]);

async function hasUnexpectedCredential(
  request: Request,
  download: boolean,
): Promise<boolean> {
  if (
    request.headers.get("authorization") !==
    (download ? null : `Bearer ${token}`)
  )
    return true;
  for (const [name, value] of request.headers) {
    if (!allowedHeaders.has(name) || value.includes(marker)) return true;
  }
  // Leave the original body intact for upload and release-write handlers.
  return (
    request.url.includes(marker) ||
    (request.body !== null &&
      Buffer.from(await request.clone().arrayBuffer()).includes(marker))
  );
}

/** One permitted request in order, with its stateful service effect. */
export interface ModelStep {
  method: string;
  url: string;
  respond(request: Request): Response | Promise<Response>;
}

/** Run in an isolated test process. Only the explicit command environment authorizes API calls. */
export async function withModelService<T>(
  steps: readonly ModelStep[],
  run: (env: { GH_TOKEN: string; GITHUB_API_URL: string }) => Promise<T>,
): Promise<T> {
  const originalFetch = globalThis.fetch;
  const originalConnect = Socket.prototype.connect;
  const ambient = process.env;
  let next = 0;
  let violation: Error | undefined;

  // A command can catch a transport error and return an ordinary failure code.
  function reject(reason: string): never {
    violation ??= new Error(reason);
    throw violation;
  }

  try {
    Socket.prototype.connect = () => reject("model socket blocked");
    process.env = { GH_TOKEN: marker, GITHUB_TOKEN: marker };
    globalThis.fetch = async (input, init) => {
      if (violation) throw violation;
      const request = new Request(input, init);
      const step = steps[next];
      const { origin } = new URL(request.url);
      const download = origin === MODEL_DOWNLOAD && request.method === "GET";
      if (
        !step ||
        request.method !== step.method ||
        request.url !== step.url ||
        (!download && origin !== MODEL_API)
      )
        return reject(`unexpected model request at step ${next + 1}`);
      // Reserve the step before an asynchronous body check can yield to another request.
      next++;
      if (await hasUnexpectedCredential(request, download))
        return reject("unexpected model credential");
      return step.respond(request);
    };
    const result = await run({ GH_TOKEN: token, GITHUB_API_URL: MODEL_API });
    if (violation) throw violation;
    if (next !== steps.length)
      throw new Error(
        `incomplete model trace: ${next} of ${steps.length} requests`,
      );
    return result;
  } finally {
    globalThis.fetch = originalFetch;
    Socket.prototype.connect = originalConnect;
    process.env = ambient;
  }
}
