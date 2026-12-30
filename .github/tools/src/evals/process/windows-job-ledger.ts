import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { WindowsNativeError } from "./windows-native.ts";

const BATCH_SIZE = 64;
const MAX_MEMBERS = 4096;
const POLL_INTERVAL_MS = 25;
const POLL_BACKOFF_MS = [1, 2, 5, 10, 25] as const;
const NEW_PROCESS = 6;
const PID_HEADER_BYTES = 8;
const PID_SLOT_BYTES = 8;
const MAX_PID = BigInt(0xffffffff);
const INVALID_HANDLE = BigInt("0xffffffffffffffff");
/** OpenProcess reports a PID with no live process object as ERROR_INVALID_PARAMETER. */
const ERROR_INVALID_PARAMETER = 87;

type JobAccounting = { active: number; total: number };
type JobEvent = { message: number; pid: bigint };
type JobPidList =
  | {
      kind: "list";
      byteLength: number;
      assigned: number;
      listed: number;
      pids: readonly bigint[];
    }
  | { kind: "resize" };

/** Native operations use exact handles and never block on completion. */
export interface WindowsJobNativeOps {
  drainPort(port: bigint, max: number): readonly JobEvent[];
  queryPidList(job: bigint, slots: number): JobPidList;
  queryAccounting(job: bigint): JobAccounting;
  openMember(pid: bigint): bigint;
  isProcessInJob(process: bigint, job: bigint): boolean;
  compareObjects(a: bigint, b: bigint): boolean;
  processId(handle: bigint): bigint;
  creationTime(handle: bigint): bigint;
  waitZero(handle: bigint): boolean;
  terminateJob(job: bigint, code: number): void;
  close(handle: bigint): void;
}

type LedgerOptions = {
  job: bigint;
  port: bigint;
  clock?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

type Member = {
  handle: bigint;
  borrowed: boolean;
  state: "pending" | "signaled" | "failed";
};

type Completion =
  | { complete: true }
  | { complete: false; deadline: boolean; failures: Error[] };

class CompletionDeadline extends Error {
  constructor() {
    super("Windows Job completion deadline exceeded");
  }
}

function nativeFailure(cause: unknown): Error {
  return cause instanceof Error
    ? cause
    : new Error("Windows Job native observation failed", { cause });
}

function validatePid(pid: bigint) {
  if (pid <= 0n || pid > MAX_PID) throw new Error("Invalid Windows Job PID");
}

function validateHandle(handle: bigint) {
  if (handle <= 0n || handle >= INVALID_HANDLE)
    throw new Error("Invalid Windows Job member handle");
}

/** Owns retained member handles while borrowing the Job, port, and launcher. */
export class WindowsJobLedger {
  readonly #ops: WindowsJobNativeOps;
  readonly #job: bigint;
  readonly #port: bigint;
  readonly #clock: () => number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #useBackoff: boolean;
  readonly #members: Member[] = [];
  readonly #byPid = new Map<bigint, Member[]>();
  readonly #failures: Error[] = [];
  /** Job members that exited and were released before the ledger could open them. */
  readonly #exited = new Set<bigint>();
  #backfill: readonly bigint[] = [];
  #nextPid = 0;
  #lastTotal = 0;
  #closed = false;

  constructor(ops: WindowsJobNativeOps, options: LedgerOptions) {
    this.#ops = ops;
    this.#job = options.job;
    this.#port = options.port;
    this.#clock = options.clock ?? (() => performance.now());
    this.#sleep = options.sleep ?? delay;
    this.#useBackoff =
      options.clock === undefined && options.sleep === undefined;
  }

  /** Seed the ledger with the verified, borrowed launcher handle. */
  registerRoot(pid: bigint, handle: bigint): void {
    try {
      this.#ensureOpen();
      validatePid(pid);
      validateHandle(handle);
      this.#retain(pid, handle, true, Infinity);
    } catch (cause) {
      const failure = nativeFailure(cause);
      this.#failures.push(failure);
      throw failure;
    }
  }

  /** Adopt the adapter's exact duplicate or close it once on rejection. */
  registerTarget(pid: bigint, startedAt: bigint, ownedHandle: bigint): void {
    try {
      this.#adopt(ownedHandle, () => {
        this.#ensureOpen();
        validatePid(pid);
        if (
          this.#ops.processId(ownedHandle) !== pid ||
          this.#ops.creationTime(ownedHandle) !== startedAt
        ) {
          throw new Error("Windows Job target identity mismatch");
        }
        return this.#retain(pid, ownedHandle, false, Infinity, startedAt);
      });
    } catch (cause) {
      const failure = nativeFailure(cause);
      this.#failures.push(failure);
      throw failure;
    }
  }

  /** Incrementally reconcile one batch while the adapter is running. */
  drain(): void {
    this.#ensureOpen();
    this.#reconcile(Infinity);
  }

  /** Wait for exact coverage and report sticky failures before yielding. */
  async waitComplete(
    deadlineMs: number,
    reportFailure?: (error: Error) => void,
  ): Promise<Completion> {
    let reported = 0;
    const reportPending = () => {
      if (!reportFailure) return;
      while (reported < this.#failures.length)
        reportFailure(this.#failures[reported++]!);
    };
    try {
      reportPending();
      let pollStep = 0;
      for (;;) {
        this.#ensureOpen();
        this.#remaining(deadlineMs);
        const accounting = this.#reconcile(deadlineMs);
        const memberCount = this.#members.length;
        if (this.#pollWaits(deadlineMs)) {
          if (this.#failures.length > 0) return this.#incomplete(false);
          if (this.#covered(accounting)) {
            const final = this.#reconcile(deadlineMs);
            if (this.#members.length !== memberCount) {
              this.#pollWaits(deadlineMs);
            } else if (this.#covered(final)) {
              this.#remaining(deadlineMs);
              return { complete: true };
            }
          }
        }
        reportPending();
        const pollMs = this.#useBackoff
          ? POLL_BACKOFF_MS[Math.min(pollStep++, POLL_BACKOFF_MS.length - 1)]!
          : POLL_INTERVAL_MS;
        await this.#sleep(Math.min(pollMs, this.#remaining(deadlineMs)));
      }
    } catch (cause) {
      const deadline = cause instanceof CompletionDeadline;
      const failure = cause === undefined ? undefined : nativeFailure(cause);
      reportPending();
      if (!deadline && failure) reportFailure?.(failure);
      return this.#incomplete(deadline, failure);
    } finally {
      reportPending();
    }
  }

  /** Observe current quiescence for deferred release without changing proof of completion. */
  observeRelease(): { quiescent: boolean; failures: Error[] } {
    this.#ensureOpen();
    const failures: Error[] = [];
    let quiescent = false;
    try {
      quiescent = this.#readAccounting().active === 0;
    } catch (cause) {
      failures.push(nativeFailure(cause));
    }
    for (const { handle } of this.#members) {
      try {
        if (!this.#ops.waitZero(handle)) quiescent = false;
      } catch (cause) {
        failures.push(nativeFailure(cause));
        quiescent = false;
      }
    }
    return { quiescent, failures };
  }

  /** Attempt every owned close once, even when an earlier close fails. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    const failures: Error[] = [];
    for (const { borrowed, handle } of this.#members) {
      if (borrowed) continue;
      try {
        this.#ops.close(handle);
      } catch (cause) {
        failures.push(nativeFailure(cause));
      }
    }
    this.#members.length = 0;
    this.#byPid.clear();
    this.#exited.clear();
    this.#backfill = [];
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
      throw new AggregateError(failures, "Windows Job member close failed");
    }
  }

  #ensureOpen() {
    if (this.#closed) throw new Error("Windows Job ledger is closed");
  }

  #remaining(deadlineMs: number): number {
    const remaining = deadlineMs - this.#clock();
    if (!(remaining > 0)) throw new CompletionDeadline();
    return remaining;
  }

  #incomplete(deadline: boolean, cause?: unknown): Completion {
    const failures = [...this.#failures];
    if (cause !== undefined) failures.push(nativeFailure(cause));
    return { complete: false, deadline, failures };
  }

  #retain(
    pid: bigint,
    handle: bigint,
    borrowed: boolean,
    deadlineMs: number,
    targetStartedAt?: bigint,
  ): boolean {
    const bucket = this.#byPid.get(pid) ?? [];
    for (const member of bucket) {
      this.#remaining(deadlineMs);
      if (this.#ops.compareObjects(member.handle, handle)) return false;
      if (targetStartedAt !== undefined) {
        this.#remaining(deadlineMs);
        if (this.#ops.creationTime(member.handle) === targetStartedAt) {
          throw new Error("Ambiguous Windows Job target identity");
        }
      }
    }
    if (this.#members.length >= MAX_MEMBERS) {
      throw new Error("Windows Job member capacity exceeded");
    }
    const member: Member = { handle, borrowed, state: "pending" };
    bucket.push(member);
    this.#byPid.set(pid, bucket);
    this.#members.push(member);
    return true;
  }

  #adopt(handle: bigint, retain: () => boolean): void {
    validateHandle(handle);
    try {
      if (retain()) return;
    } catch (cause) {
      try {
        this.#ops.close(handle);
      } catch (closeCause) {
        if (cause instanceof CompletionDeadline) {
          this.#failures.push(nativeFailure(closeCause));
        } else {
          throw new AggregateError(
            [nativeFailure(cause), nativeFailure(closeCause)],
            "Windows Job member observation and close failed",
          );
        }
      }
      throw cause;
    }
    this.#ops.close(handle);
  }

  #openMember(pid: bigint, deadlineMs: number): void {
    validatePid(pid);
    this.#remaining(deadlineMs);
    let handle: bigint;
    try {
      handle = this.#ops.openMember(pid);
    } catch (cause) {
      if (
        cause instanceof WindowsNativeError &&
        cause.code === ERROR_INVALID_PARAMETER
      ) {
        this.#exited.add(pid);
        return;
      }
      throw cause;
    }
    this.#adopt(handle, () => {
      this.#remaining(deadlineMs);
      if (!this.#ops.isProcessInJob(handle, this.#job)) {
        throw new Error("Process is outside the owned Windows Job");
      }
      return this.#retain(pid, handle, false, deadlineMs);
    });
  }

  #listPids(deadlineMs: number): readonly bigint[] {
    for (let slots = BATCH_SIZE; slots <= MAX_MEMBERS; slots *= 2) {
      this.#remaining(deadlineMs);
      const result = this.#ops.queryPidList(this.#job, slots);
      this.#remaining(deadlineMs);
      if (result.kind === "resize") continue;
      const { assigned, listed, byteLength, pids } = result;
      if (
        !Number.isInteger(assigned) ||
        assigned < 0 ||
        assigned > MAX_MEMBERS ||
        !Number.isInteger(listed) ||
        listed < 0 ||
        listed > Math.min(assigned, slots) ||
        pids.length !== listed ||
        !Number.isInteger(byteLength) ||
        byteLength < PID_HEADER_BYTES + listed * PID_SLOT_BYTES ||
        byteLength > PID_HEADER_BYTES + slots * PID_SLOT_BYTES
      ) {
        throw new Error("Malformed Windows Job PID list");
      }
      if (listed === slots && assigned > listed) continue;
      for (const pid of pids) validatePid(pid);
      return pids;
    }
    throw new Error("Windows Job PID list resize exhausted");
  }

  #readAccounting(): JobAccounting {
    const accounting = this.#ops.queryAccounting(this.#job);
    const { active, total } = accounting;
    if (
      !Number.isInteger(total) ||
      total < 0 ||
      total > Number(MAX_PID) ||
      !Number.isInteger(active) ||
      active < 0 ||
      active > total
    ) {
      throw new Error("Invalid Windows Job accounting counters");
    }
    return accounting;
  }

  #reconcile(deadlineMs: number): JobAccounting | undefined {
    if (this.#failures.length > 0) return;
    try {
      this.#remaining(deadlineMs);
      const events = this.#ops.drainPort(this.#port, BATCH_SIZE);
      if (events.length > BATCH_SIZE) {
        throw new Error("Windows Job completion batch exceeded its bound");
      }
      for (const { message, pid } of events) {
        if (message === NEW_PROCESS) this.#openMember(pid, deadlineMs);
      }
      if (this.#nextPid === this.#backfill.length) {
        this.#backfill = this.#listPids(deadlineMs);
        this.#nextPid = 0;
      }
      const end = Math.min(this.#nextPid + BATCH_SIZE, this.#backfill.length);
      for (const pid of this.#backfill.slice(this.#nextPid, end)) {
        this.#nextPid++;
        this.#openMember(pid, deadlineMs);
      }
      this.#remaining(deadlineMs);
      const accounting = this.#readAccounting();
      if (
        accounting.total < Math.max(this.#lastTotal, this.#accounted()) ||
        accounting.total > MAX_MEMBERS
      ) {
        throw new Error("Invalid Windows Job accounting coverage");
      }
      this.#lastTotal = accounting.total;
      if (
        events.length < BATCH_SIZE &&
        this.#nextPid === this.#backfill.length
      ) {
        return accounting;
      }
    } catch (cause) {
      if (cause instanceof CompletionDeadline) throw cause;
      this.#failures.push(nativeFailure(cause));
    }
  }

  #pollWaits(deadlineMs: number): boolean {
    let pending = false;
    for (const member of this.#members) {
      if (member.state !== "pending") continue;
      this.#remaining(deadlineMs);
      try {
        if (this.#ops.waitZero(member.handle)) member.state = "signaled";
        else pending = true;
      } catch (cause) {
        member.state = "failed";
        this.#failures.push(nativeFailure(cause));
      }
    }
    this.#remaining(deadlineMs);
    return !pending;
  }

  #accounted(): number {
    return this.#members.length + this.#exited.size;
  }

  #covered(accounting: JobAccounting | undefined): boolean {
    return (
      accounting !== undefined &&
      accounting.active === 0 &&
      accounting.total === this.#accounted() &&
      this.#failures.length === 0
    );
  }
}
