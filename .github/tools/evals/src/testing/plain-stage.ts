import fs from "node:fs/promises";
import path from "node:path";
import { launch } from "../run/run.ts";
import type { StageOverrides } from "../provider/stage.ts";
import type { StageSource } from "../provider/stage-source.ts";
import type { StageParent } from "../provider/stage-root.ts";

// Plain `fs` stand-ins for the owned-stage ownership checks. On Windows each
// of those checks starts the native worker, which a lane that only talks to an
// in-process transport does not need to pay for. They have the real shapes, so
// the real stagePacket still walks the packet, but they verify no identity:
// tests of the staging itself use the real source and parent.

async function openPlainStageSource(directory: string): Promise<StageSource> {
  const at = (rel: string) => path.join(directory, ...rel.split("/"));
  return {
    async lstat(rel) {
      const info = await fs.lstat(at(rel));
      return {
        isFile: () => info.isFile(),
        isDirectory: () => info.isDirectory(),
        isSymbolicLink: () => info.isSymbolicLink(),
        isIrregular: () => false,
      };
    },
    async readDir(rel) {
      const entries = await fs.readdir(at(rel), { withFileTypes: true });
      return entries.map((entry) => ({
        name: entry.name,
        isDirectory: entry.isDirectory(),
      }));
    },
    async openRegular(rel) {
      const handle = await fs.open(at(rel), "r");
      return {
        async read(buffer, offset, length, position) {
          return handle.read(buffer, offset, length, position);
        },
        close: () => handle.close(),
      };
    },
    async close() {},
  };
}

async function openPlainStageParent(directory: string): Promise<StageParent> {
  return {
    async createDirectoryExclusive(name) {
      const root = path.join(directory, name);
      await fs.mkdir(root, { mode: 0o700 });
      return {
        async verify() {},
        async openDestination() {
          return {
            async mkdirAll(rel) {
              await fs.mkdir(path.join(root, rel), { recursive: true });
            },
            async createExclusive(rel) {
              const handle = await fs.open(path.join(root, rel), "wx", 0o600);
              return {
                async write(chunk) {
                  return {
                    bytesWritten: (await handle.write(chunk)).bytesWritten,
                  };
                },
                close: () => handle.close(),
              };
            },
            async verify() {},
            async close() {},
          };
        },
        removeOwnedTree: () => fs.rm(root, { recursive: true, force: true }),
      };
    },
    async close() {},
  };
}

/** The `staging` dependency of a lane whose transport runs in-process. */
export const plainStaging: StageOverrides = {
  openSource: openPlainStageSource,
  openParent: openPlainStageParent,
};

/** Adds `plainStaging` to the dependencies of a lane whose transport runs in-process. */
export function withPlainStaging<T extends object>(
  deps: T,
): T & { staging: StageOverrides } {
  return { staging: plainStaging, ...deps };
}

/** The lane launcher with `plainStaging` added to whatever dependencies the caller gives. */
export const launchWithPlainStaging: typeof launch = (
  parent,
  selections,
  packet,
  prompt,
  timeout,
  deps,
  lanes,
) =>
  launch(
    parent,
    selections,
    packet,
    prompt,
    timeout,
    withPlainStaging(deps ?? {}),
    lanes,
  );
