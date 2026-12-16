import assert from "node:assert/strict";
import test from "node:test";
import {
  WindowsJobLedger,
  type WindowsJobNativeOps,
} from "./windows-job-ledger.ts";
import { WindowsNativeError } from "./windows-native.ts";

const ROOT = 1n;
const JOB = 2n;
const PORT = 3n;

type Process = {
  pid: bigint;
  startedAt: bigint;
  signaled: boolean;
  inJob: boolean;
};

function process(pid: bigint, startedAt = pid): Process {
  return { pid, startedAt, signaled: true, inJob: true };
}

function list(pids: bigint[], assigned = pids.length) {
  return {
    kind: "list" as const,
    byteLength: 8 + 8 * pids.length,
    assigned,
    listed: pids.length,
    pids,
  };
}

function fixture(root = process(1n)) {
  let clock = 0;
  let nextHandle = 100n;
  const handles = new Map([[ROOT, root]]);
  const processes = new Map([[root.pid, root]]);
  const closed: bigint[] = [];
  const waited: Process[] = [];
  const opened: bigint[] = [];
  const slept: number[] = [];
  const events: ReturnType<WindowsJobNativeOps["drainPort"]>[number][] = [];
  const settings = { total: 1, active: 0 };

  function open(member: Process) {
    const handle = nextHandle++;
    handles.set(handle, member);
    return handle;
  }

  function fromHandle(handle: bigint) {
    const member = handles.get(handle);
    assert.ok(member, `unknown fake handle ${handle}`);
    return member;
  }

  const ops: WindowsJobNativeOps = {
    drainPort(port, max) {
      assert.equal(port, PORT);
      assert.equal(max, 64);
      return events.splice(0, max);
    },
    queryPidList(job) {
      assert.equal(job, JOB);
      return list([]);
    },
    queryAccounting(job) {
      assert.equal(job, JOB);
      return { ...settings };
    },
    openMember(pid) {
      const member = processes.get(pid);
      assert.ok(member, `unknown fake PID ${pid}`);
      opened.push(pid);
      return open(member);
    },
    isProcessInJob: (handle, job) => job === JOB && fromHandle(handle).inJob,
    compareObjects: (a, b) => fromHandle(a) === fromHandle(b),
    processId: (handle) => fromHandle(handle).pid,
    creationTime: (handle) => fromHandle(handle).startedAt,
    waitZero(handle) {
      const member = fromHandle(handle);
      waited.push(member);
      return member.signaled;
    },
    terminateJob() {
      assert.fail("the ledger does not terminate the Job");
    },
    close(handle) {
      assert.ok(handles.delete(handle), `double or foreign close ${handle}`);
      closed.push(handle);
    },
  };

  const ledger = new WindowsJobLedger(ops, {
    job: JOB,
    port: PORT,
    clock: () => clock,
    async sleep(ms) {
      slept.push(ms);
      clock += ms;
    },
  });
  ledger.registerRoot(root.pid, ROOT);

  return {
    ops,
    ledger,
    open,
    closed,
    waited,
    opened,
    slept,
    settings,
    advance: (ms: number) => (clock += ms),
    notify(pid: bigint) {
      events.push({ message: 6, pid });
    },
    add(member: Process) {
      processes.set(member.pid, member);
      settings.total++;
    },
  };
}

test("the final reconcile waits for a newly discovered process", async () => {
  const f = fixture();
  const child = process(2n);
  let accountingQueries = 0;
  const accounting = f.ops.queryAccounting;
  f.ops.queryAccounting = (job) => {
    if (++accountingQueries === 1) {
      const first = accounting(job);
      f.add(child);
      f.notify(child.pid);
      return first;
    }
    assert.equal(f.waited.includes(child), accountingQueries > 2);
    return accounting(job);
  };
  assert.deepEqual(await f.ledger.waitComplete(75), { complete: true });
  assert.ok(f.waited.includes(child));
  f.ledger.close();
  assert.deepEqual(f.closed, [100n]);
});

for (const changed of [
  { active: 0, total: 2 },
  { active: 1, total: 1 },
]) {
  test(`final accounting with active=${changed.active} and total=${changed.total} disproves completion`, async () => {
    const f = fixture();
    let queries = 0;
    f.ops.queryAccounting = () =>
      ++queries === 1 ? { active: 0, total: 1 } : changed;
    const result = await f.ledger.waitComplete(25);
    assert.equal(result.complete, false);
    if (!result.complete) assert.equal(result.deadline, true);
    assert.equal(queries, 2);
  });
}

test("PID list backfill retains reused PIDs as distinct native objects", async () => {
  const f = fixture();
  const first = process(42n, 100n);
  const second = process(42n, 101n);
  f.add(first);
  f.notify(first.pid);
  f.ledger.drain();
  f.add(second);
  f.ops.queryPidList = () => list([42n]);
  assert.deepEqual(await f.ledger.waitComplete(75), { complete: true });
  assert.ok(f.waited.includes(first));
  assert.ok(f.waited.includes(second));
  f.ledger.close();
  assert.ok(f.closed.includes(100n));
  assert.ok(f.closed.includes(101n));
  assert.ok(!f.closed.includes(ROOT));
});

test("retains an exact already-signaled target and closes a duplicate notification", async () => {
  const f = fixture();
  const child = process(12n, 0x10000000000031n);
  f.add(child);
  const target = f.open(child);
  f.ledger.registerTarget(child.pid, child.startedAt, target);
  f.notify(child.pid);
  assert.deepEqual(await f.ledger.waitComplete(75), { complete: true });
  assert.deepEqual(f.closed, [101n]);
  f.ledger.close();
  f.ledger.close();
  assert.deepEqual(f.closed, [101n, target]);
});

test("target handoff does not join a process which merely reused its PID", async () => {
  const f = fixture();
  const old = process(10n, 123n);
  const replacement = process(10n, 124n);
  f.add(old);
  f.notify(old.pid);
  f.ledger.drain();
  f.add(replacement);
  const candidate = f.open(replacement);
  assert.throws(() =>
    f.ledger.registerTarget(old.pid, old.startedAt, candidate),
  );
  assert.deepEqual(f.closed, [candidate]);
  assert.equal((await f.ledger.waitComplete(75)).complete, false);
  f.ledger.close();
  assert.deepEqual(f.closed, [candidate, 100n]);
});

for (const field of ["PID", "creation time"] as const) {
  test(`target handoff consumes its candidate when native ${field} disagrees`, async () => {
    const f = fixture();
    const child = process(12n, 42n);
    const candidate = f.open(child);
    assert.throws(() =>
      f.ledger.registerTarget(
        field === "PID" ? 13n : child.pid,
        field === "creation time" ? 41n : child.startedAt,
        candidate,
      ),
    );
    assert.deepEqual(f.closed, [candidate]);
    assert.equal((await f.ledger.waitComplete(75)).complete, false);
    f.ledger.close();
    assert.deepEqual(f.closed, [candidate]);
  });
}

test("target handoff closes its acquired candidate when native comparison fails", async () => {
  const f = fixture();
  const child = process(11n);
  f.add(child);
  f.notify(child.pid);
  f.ledger.drain();
  const candidate = f.open(child);
  const failure = new Error("fake compare failure");
  f.ops.compareObjects = () => {
    throw failure;
  };
  assert.throws(
    () => f.ledger.registerTarget(child.pid, child.startedAt, candidate),
    (error) => error === failure,
  );
  const result = await f.ledger.waitComplete(75);
  assert.equal(result.complete, false);
  if (!result.complete) assert.ok(result.failures.includes(failure));
  assert.deepEqual(f.closed, [candidate]);
  f.ledger.close();
  assert.deepEqual(f.closed, [candidate, 100n]);
});

test("target handoff rejects identical metadata for different native objects", async () => {
  const f = fixture();
  const child = process(11n);
  f.add(child);
  f.notify(child.pid);
  f.ledger.drain();
  const candidate = f.open({ ...child });
  assert.throws(() =>
    f.ledger.registerTarget(child.pid, child.startedAt, candidate),
  );
  assert.deepEqual(f.closed, [candidate]);
  f.ledger.close();
  assert.deepEqual(f.closed, [candidate, 100n]);
});

test("rejects an opened event process outside the owned Job", async () => {
  const f = fixture();
  f.add({ ...process(4n), inJob: false });
  f.notify(4n);
  assert.equal((await f.ledger.waitComplete(75)).complete, false);
  assert.deepEqual(f.closed, [100n]);
  f.ledger.close();
  assert.deepEqual(f.closed, [100n]);
});

test("takes an exact 4096-slot PID list and gives duplicate objects priority over capacity", async () => {
  const f = fixture();
  const pids = Array.from({ length: 4096 }, (_, i) => BigInt(i + 1));
  for (const pid of pids.slice(1)) f.add(process(pid));
  const attempts: number[] = [];
  f.ops.queryPidList = (_job, slots) => {
    attempts.push(slots);
    return slots === 4096 ? list(pids) : { kind: "resize" };
  };
  f.ledger.drain();
  assert.equal(f.opened.length, 64);
  for (let i = 1; i < 64; i++) f.ledger.drain();
  assert.deepEqual(attempts, [64, 128, 256, 512, 1024, 2048, 4096]);
  f.notify(4096n);
  f.ops.queryPidList = () => list([]);
  assert.deepEqual(await f.ledger.waitComplete(75), { complete: true });
  assert.equal(f.closed.length, 2);
  f.ledger.close();
  assert.equal(f.closed.length, 4097);
});

test("rejects a distinct member beyond capacity and keeps its close separate", async () => {
  const f = fixture();
  for (let i = 2n; i <= 4096n; i++) {
    f.ledger.registerTarget(i, i, f.open(process(i)));
  }
  const extra = f.open(process(4097n));
  assert.throws(
    () => f.ledger.registerTarget(4097n, 4097n, extra),
    /capacity/i,
  );
  assert.deepEqual(f.closed, [extra]);
  f.ledger.close();
  assert.equal(f.closed.length, 4096);
});

test("resizes on a truncated full list but accepts a terminating-process mismatch with spare capacity", async () => {
  const f = fixture();
  const attempts: number[] = [];
  f.ops.queryPidList = (_job, slots) => {
    attempts.push(slots);
    return slots === 64 ? list(Array<bigint>(64).fill(1n), 65) : list([1n], 2);
  };
  assert.deepEqual(await f.ledger.waitComplete(75), { complete: true });
  assert.deepEqual(attempts, [64, 128, 64, 128]);
  assert.deepEqual(f.opened, [1n, 1n]);
});

test("fails closed after seven PID-list resize attempts", async () => {
  const f = fixture();
  const attempts: number[] = [];
  f.ops.queryPidList = (_job, slots) => {
    attempts.push(slots);
    return { kind: "resize" };
  };
  const result = await f.ledger.waitComplete(75);
  assert.equal(result.complete, false);
  if (!result.complete) {
    assert.equal(result.deadline, false);
    assert.match(result.failures[0]?.message ?? "", /resize/i);
  }
  assert.deepEqual(attempts, [64, 128, 256, 512, 1024, 2048, 4096]);
});

for (const invalid of [
  { ...list([1n]), byteLength: 8 },
  { ...list([1n]), assigned: 0 },
  { ...list([1n]), listed: 2 },
  list([0n]),
  list([0x100000000n]),
]) {
  test(`malformed PID list is rejected before opening a member (${invalid.byteLength}, ${invalid.assigned}, ${invalid.listed}, ${invalid.pids.join("/")})`, async () => {
    const f = fixture();
    f.ops.queryPidList = () => invalid;
    assert.equal((await f.ledger.waitComplete(75)).complete, false);
    assert.deepEqual(f.opened, []);
  });
}

test("PID resize attempts stop at the original deadline", async () => {
  const f = fixture();
  const attempts: number[] = [];
  f.ops.queryPidList = (_job, slots) => {
    attempts.push(slots);
    f.advance(4);
    return { kind: "resize" };
  };
  const result = await f.ledger.waitComplete(10);
  assert.equal(result.complete, false);
  if (!result.complete) assert.equal(result.deadline, true);
  assert.deepEqual(attempts, [64, 128, 256]);
  assert.deepEqual(f.slept, []);
});

test("backfill stops at the shared deadline and keeps ownership for explicit release", async () => {
  const f = fixture();
  const members = [process(2n), process(3n), process(4n), process(5n)];
  for (const member of members) f.add(member);
  f.ops.queryPidList = () => list(members.map(({ pid }) => pid));
  const open = f.ops.openMember;
  f.ops.openMember = (pid) => {
    f.advance(4);
    return open(pid);
  };
  const result = await f.ledger.waitComplete(10);
  assert.equal(result.complete, false);
  if (!result.complete) assert.equal(result.deadline, true);
  assert.deepEqual(f.opened, [2n, 3n, 4n]);
  assert.deepEqual(f.closed, [102n]);
  f.ledger.close();
  assert.deepEqual(f.closed, [102n, 100n, 101n]);
});

test("checks for a decreasing Job accounting total", async () => {
  const f = fixture();
  f.settings.total = 2;
  f.ledger.drain();
  f.settings.total = 1;
  const result = await f.ledger.waitComplete(75);
  assert.equal(result.complete, false);
  if (!result.complete) {
    assert.equal(result.deadline, false);
    assert.match(result.failures[0]?.message ?? "", /accounting/i);
  }
});

test("wait and close failures still allow later retained members to be visited", async () => {
  const f = fixture();
  const first = process(4n);
  const second = process(5n);
  f.add(first);
  f.add(second);
  f.notify(first.pid);
  f.notify(second.pid);
  f.ledger.drain();
  const waitFailure = new Error("jailed wait");
  const wait = f.ops.waitZero;
  f.ops.waitZero = (handle) => {
    if (handle === 100n) throw waitFailure;
    return wait(handle);
  };
  const result = await f.ledger.waitComplete(75);
  assert.deepEqual(result, {
    complete: false,
    deadline: false,
    failures: [waitFailure],
  });
  assert.ok(f.waited.includes(second));
  const closeFailure = new Error("jailed close");
  const close = f.ops.close;
  f.ops.close = (handle) => {
    close(handle);
    if (handle === 100n) throw closeFailure;
  };
  assert.throws(
    () => f.ledger.close(),
    (error) => error === closeFailure,
  );
  f.ledger.close();
  assert.deepEqual(f.closed, [100n, 101n]);
});

test("a sticky query failure still visits waitable retained handles and survives verified release", async () => {
  const f = fixture();
  const child = process(7n);
  f.add(child);
  f.notify(child.pid);
  const failure = new Error("native query failure");
  f.ops.queryPidList = () => {
    throw failure;
  };
  assert.deepEqual(await f.ledger.waitComplete(75), {
    complete: false,
    deadline: false,
    failures: [failure],
  });
  assert.ok(f.waited.includes(child));
  assert.deepEqual(f.ledger.observeRelease(), {
    quiescent: true,
    failures: [],
  });
  assert.deepEqual(await f.ledger.waitComplete(75), {
    complete: false,
    deadline: false,
    failures: [failure],
  });
});

test("sticky observer failures surface once before a pending Job wait settles", async () => {
  const root = { ...process(1n), signaled: false };
  const f = fixture(root);
  const child = process(7n);
  f.add(child);
  f.notify(child.pid);
  const queryFailure = new Error("previous native query failure");
  f.ops.queryAccounting = () => {
    throw queryFailure;
  };
  f.ledger.drain();
  const waitFailure = new Error("current native wait failure");
  const wait = f.ops.waitZero;
  f.ops.waitZero = (handle) => {
    if (handle !== ROOT) throw waitFailure;
    return wait(handle);
  };
  const early: Error[] = [];
  const completion = f.ledger.waitComplete(75, (failure) =>
    early.push(failure),
  );
  assert.deepEqual(early, [queryFailure, waitFailure]);
  assert.deepEqual(f.slept, [25]);
  root.signaled = true;
  assert.deepEqual(await completion, {
    complete: false,
    deadline: false,
    failures: [queryFailure, waitFailure],
  });
  assert.deepEqual(early, [queryFailure, waitFailure]);
});

test("release observation is one pass which still waits when its query is unverifiable", () => {
  const f = fixture();
  const child = { ...process(7n), signaled: false };
  f.add(child);
  f.notify(child.pid);
  f.ledger.drain();
  assert.deepEqual(f.ledger.observeRelease(), {
    quiescent: false,
    failures: [],
  });
  const failure = new Error("release query failure");
  f.ops.queryAccounting = () => {
    throw failure;
  };
  assert.deepEqual(f.ledger.observeRelease(), {
    quiescent: false,
    failures: [failure],
  });
  assert.equal(f.waited.filter((waited) => waited === child).length, 2);
  assert.deepEqual(f.slept, []);
});

function vanish(f: ReturnType<typeof fixture>, gone: bigint, code: number) {
  const open = f.ops.openMember;
  f.settings.total++;
  f.ops.openMember = (pid) => {
    if (pid === gone) throw new WindowsNativeError("OpenProcess", code);
    return open(pid);
  };
}

test("an event member which exited before it could be opened counts as ended", async () => {
  const f = fixture();
  vanish(f, 7n, 87);
  f.notify(7n);
  assert.deepEqual(await f.ledger.waitComplete(75), { complete: true });
  assert.deepEqual(f.closed, []);
  f.ledger.close();
});

test("an exited member reported by both its event and the PID list counts once", async () => {
  const f = fixture();
  const child = process(8n);
  f.add(child);
  vanish(f, 7n, 87);
  f.notify(7n);
  f.notify(child.pid);
  f.ops.queryPidList = () => list([7n]);
  assert.deepEqual(await f.ledger.waitComplete(75), { complete: true });
  assert.ok(f.waited.includes(child));
  f.ledger.close();
});

test("an exited member still leaves an uncovered Job total incomplete", async () => {
  const f = fixture();
  vanish(f, 7n, 87);
  f.settings.total++;
  f.notify(7n);
  const result = await f.ledger.waitComplete(75);
  assert.equal(result.complete, false);
  if (!result.complete) assert.equal(result.deadline, true);
});

for (const code of [5, 6, 1460]) {
  test(`OpenProcess error ${code} on a Job member fails the ledger`, async () => {
    const f = fixture();
    vanish(f, 7n, code);
    f.notify(7n);
    const result = await f.ledger.waitComplete(75);
    assert.equal(result.complete, false);
    if (result.complete) return;
    assert.equal(result.deadline, false);
    assert.equal(result.failures.length, 1);
    assert.ok(result.failures[0] instanceof WindowsNativeError);
    assert.equal(result.failures[0].code, code);
  });
}
