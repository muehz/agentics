import { readFileSync } from "node:fs";
import { snapshotLinux } from "./snapshot-linux.ts";
import { snapshotFailure, type SnapshotLimits } from "./snapshot-contract.ts";
try {
  const request = JSON.parse(readFileSync(0, "utf8")) as {
    root: string;
    exclude: string[];
    limits: SnapshotLimits;
    deadline: number;
  };
  const files = snapshotLinux(
    request.root,
    request.exclude,
    request.limits,
    request.deadline,
  );
  process.stdout.write(
    JSON.stringify({
      files: Object.fromEntries(
        [...files].map(([name, entry]) => [
          name,
          { kind: entry.kind, dataBase64: entry.bytes.toString("base64") },
        ]),
      ),
    }),
  );
} catch (error) {
  process.stdout.write(
    JSON.stringify({
      error: snapshotFailure(error),
      nativeCode: (error as NodeJS.ErrnoException).code,
    }),
  );
  process.exitCode = 1;
}
