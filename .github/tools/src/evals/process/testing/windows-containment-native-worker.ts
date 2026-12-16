import { writeSync } from "node:fs";
import { join } from "node:path";
import koffi from "koffi";

export function closeInheritedPipe(pipe: "stdin" | "stdout"): void {
  const kernel = koffi.load(
    join(process.env.SystemRoot!, "System32", "kernel32.dll"),
  );
  const getStdHandle = kernel.func("__stdcall", "GetStdHandle", "void *", [
    "int32_t",
  ]);
  const closeHandle = kernel.func("__stdcall", "CloseHandle", "int32_t", [
    "void *",
  ]);
  const handle = getStdHandle(pipe === "stdin" ? -10 : -11);
  // Node keeps its standard descriptors open. Close the OS handle so the
  // other pipe end observes the closure while the worker is still alive.
  if (!closeHandle(handle))
    throw new Error(`could not close inherited ${pipe}`);
}

if (import.meta.main) {
  switch (process.argv[2]) {
    case "partial-eof":
      writeSync(1, '{"kind":"data"');
      closeInheritedPipe("stdout");
      break;
    case "clean-eof":
      closeInheritedPipe("stdout");
      break;
    case "broken-pipe":
      closeInheritedPipe("stdin");
      writeSync(1, '{"kind":"data","payload":"stdin-closed"}\n');
      break;
    default:
      throw new Error("unknown containment pipe fixture role");
  }
  setTimeout(() => process.exit(0), 15_000);
}
