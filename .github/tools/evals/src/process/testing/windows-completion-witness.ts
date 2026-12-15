import assert from "node:assert/strict";
import { WindowsJobLedger } from "../windows-job-ledger.ts";

// The kernel can finish termination before either caller returns even when
// the adapter skips its wait. Record the real ledger result in the test worker.
export function witnessWindowsCompletion() {
  const ledger = WindowsJobLedger.prototype;
  const waitComplete = ledger.waitComplete;
  let confirmed = 0;
  let observing = true;
  ledger.waitComplete = async function (...args) {
    const result = await waitComplete.apply(this, args);
    if (observing && result.complete) confirmed++;
    return result;
  };
  return {
    assertConfirmed() {
      assert.equal(
        confirmed,
        1,
        "caller returned without confirming exact Job completion",
      );
    },
    release() {
      observing = false;
      ledger.waitComplete = waitComplete;
    },
  };
}
