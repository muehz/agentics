import assert from "node:assert/strict";
import { test } from "node:test";
import { queryWindowsReadDir } from "./windows-read-dir.ts";

test("staging can opt into uncapped native name transport while existing callers stay capped", () => {
  for (const unboundedResponse of [undefined, true]) {
    queryWindowsReadDir("C:\\fixture", {
      systemRoot: "C:\\Windows",
      unboundedResponse,
      run(_command, _args, settings) {
        assert.equal(
          settings.maxBuffer,
          unboundedResponse ? Infinity : 1024 * 1024,
        );
        return {
          status: 0,
          stderr: "",
          stdout: JSON.stringify({
            entries: [],
            volume: "1",
            id: "2",
            errorCode: 0,
            errorMessage: "",
            operation: "",
          }),
        };
      },
    });
  }
});
