import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { PlatformAdapter } from "../types.ts";

export interface PosixCaptureTrace {
  pids: number[];
  pipes: string[];
  sockets: { readonly destroyed: boolean }[];
}

/** Exercise the real adapter while failing before its second reader adopts an fd. */
export async function failedSecondPipeAdoption(directory: string) {
  const root = path.join(directory, "source");
  mkdirSync(root);
  const nativeUrl = new URL("../posix-native.ts", import.meta.url).href;
  let source = readFileSync(new URL("../posix.ts", import.meta.url), "utf8");
  const nativeAnchor = 'from "./posix-native.ts"';
  assert.equal(
    source.split(nativeAnchor).length,
    2,
    "native import anchor changed",
  );
  source = source.replace(nativeAnchor, 'from "./trace-native.mts"');
  const netAnchor = 'from "node:net"';
  if (source.includes(netAnchor)) {
    assert.equal(
      source.split(netAnchor).length,
      2,
      "socket import anchor changed",
    );
    source = source.replace(netAnchor, 'from "./failed-net.mts"');
  } else {
    source = 'import { Socket } from "./failed-net.mts";\n' + source;
  }
  writeFileSync(path.join(root, "adapter.mts"), source);
  writeFileSync(
    path.join(root, "trace-native.mts"),
    `export * from ${JSON.stringify(nativeUrl)};
import { posixNative as original } from ${JSON.stringify(nativeUrl)};
export const trace = { pids: [], pipes: [], sockets: [] };
export function posixNative() {
  const native = original();
  return {
    ...native,
    spawnFiles(...args) {
      const child = native.spawnFiles(...args);
      trace.pids.push(child.pid);
      return child;
    }
  };
}
`,
  );
  writeFileSync(
    path.join(root, "failed-net.mts"),
    `import { Socket as OriginalSocket } from "node:net";
import { readlinkSync } from "node:fs";
import { trace } from "./trace-native.mts";
export class Socket extends OriginalSocket {
  constructor(options) {
    trace.pipes.push(readlinkSync("/proc/self/fd/" + options.fd));
    if (trace.pipes.length === 2) throw new Error("injected failure before second pipe adoption");
    super(options);
    trace.sockets.push(this);
  }
}
`,
  );
  const traced = await import(
    pathToFileURL(path.join(root, "trace-native.mts")).href
  );
  const copied: { posixAdapter: PlatformAdapter } = await import(
    pathToFileURL(path.join(root, "adapter.mts")).href
  );
  return {
    adapter: copied.posixAdapter,
    trace: traced.trace as PosixCaptureTrace,
  };
}
