import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  unlinkSync,
  writeFileSync,
  writeSync,
  opendirSync,
  lstatSync,
  openSync,
  fstatSync,
  constants,
  readSync,
  closeSync,
} from "node:fs";
import { join } from "node:path";

import { publishNoReplace } from "../storage/publication.ts";

export interface HookJournal {
  readonly directory: string;
  readonly id: string;
}

interface Position {
  readonly turn: number;
  readonly sequence: number;
}
export interface HookReservation extends Position {
  readonly attempt: string;
}
export interface HookEvent extends Position {
  readonly outcome: "deny" | "no_objection" | "error";
}
export interface HookSummary {
  readonly version: 1;
  readonly status: "observed" | "unobserved" | "error";
  readonly events: readonly HookEvent[];
}

const limit = 256;
const failure = "workspace hook journal failure";
const exclusive = { mode: 0o600, flag: "wx" };

/** Only the engine can write this private stage outside the disposable repo.
 * The stage owner cleans it up even if initialization fails. */
export function createHookJournal(directory: string): HookJournal {
  try {
    const id = randomUUID();
    mkdirSync(directory, { mode: 0o700 });
    writeFileSync(
      join(directory, "attempt"),
      id + "0".repeat(limit),
      exclusive,
    );
    writeFileSync(join(directory, "healthy"), id, exclusive);
    return { directory, id };
  } catch {
    throw new Error(failure);
  }
}

// Exclusive creation orders concurrent writers. Check for lost slots before
// creating a file and again on the descriptor used to mark the winning slot.
export function reserveHookEvent(
  journal: HookJournal,
  turn: number,
): HookReservation {
  if (hookJournalFaulted(journal)) throw new Error(failure);
  try {
    if (!Number.isSafeInteger(turn) || turn < 1) throw new Error(failure);
    const slots = attemptSlots(journal);
    if (!slots) throw new Error(failure);
    for (let sequence = 1; sequence <= limit; sequence++) {
      const path = join(journal.directory, "issued-" + sequence);
      if (slots[sequence - 1] !== "0") {
        // Already issued in the attempt bitmap; confirm the marker file still exists
        // via an atomic open instead of recreating a deleted slot.
        const fd = openSync(
          path,
          constants.O_RDONLY |
            (constants.O_NOFOLLOW ?? 0) |
            (constants.O_NONBLOCK ?? 0),
        );
        closeSync(fd);
        continue;
      }
      try {
        writeFileSync(path, prefix(journal, sequence, turn), exclusive);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EEXIST") continue;
        throw e;
      }
      if (!attemptSlots(journal, sequence)) throw new Error(failure);
      writeFileSync(
        join(journal.directory, "reserved-" + sequence),
        prefix(journal, sequence, turn),
        exclusive,
      );
      return { turn, sequence, attempt: journal.id };
    }
  } catch {
    // Partial reservations must also stop the live attempt.
  }
  faultHookJournal(journal);
  throw new Error(failure);
}

export async function settleHookEvent(
  journal: HookJournal,
  { turn, sequence, attempt }: HookReservation,
  outcome: HookEvent["outcome"],
) {
  try {
    if (
      attempt !== journal.id ||
      !ownsJournal(journal) ||
      readRecord(journal, "reserved-" + sequence) !==
        prefix(journal, sequence, turn)
    )
      throw new Error(failure);
    await publishNoReplace(
      join(journal.directory, "completed-" + sequence),
      Buffer.from(prefix(journal, sequence, turn) + ":" + outcome),
      "hook completion",
    );
  } catch {
    faultHookJournal(journal);
    throw new Error(failure);
  }
  if (outcome === "error") faultHookJournal(journal);
}

function prefix(journal: HookJournal, sequence: number, turn: number) {
  return `${journal.id}:${sequence}:${turn}`;
}

function withRecord<T>(
  journal: HookJournal,
  name: string,
  flags: number,
  consume: (fd: number, bytes: Buffer) => T,
): T | undefined {
  try {
    const path = join(journal.directory, name);
    const fd = openSync(
      path,
      flags | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const stat = fstatSync(fd, { bigint: true });
      const link = lstatSync(path, { bigint: true });
      if (
        !stat.isFile() ||
        stat.nlink !== 1n ||
        link.isSymbolicLink() ||
        !link.isFile() ||
        link.nlink !== 1n ||
        link.dev !== stat.dev ||
        link.ino !== stat.ino ||
        stat.size > BigInt(journal.id.length + limit)
      )
        return;
      const bytes = Buffer.alloc(Number(stat.size));
      if (readSync(fd, bytes) !== bytes.length) return;
      return consume(fd, bytes);
    } finally {
      closeSync(fd);
    }
  } catch {
    return;
  }
}

function readRecord(journal: HookJournal, name: string) {
  return withRecord(journal, name, constants.O_RDONLY, (_, bytes) =>
    bytes.toString(),
  );
}

// Each exclusive issuer owns one byte in the fixed-size attempt marker.
// Concurrent writers never overwrite one another's high-water evidence.
function attemptSlots(journal: HookJournal, issue?: number) {
  return withRecord(
    journal,
    "attempt",
    issue === undefined ? constants.O_RDONLY : constants.O_RDWR,
    (fd, bytes) => {
      const marker = bytes.toString();
      const slots = marker.slice(journal.id.length);
      if (
        !marker.startsWith(journal.id) ||
        slots.length !== limit ||
        /[^01]/.test(slots)
      )
        return;
      if (issue !== undefined) {
        if (
          slots[issue - 1] !== "0" ||
          writeSync(fd, "1", journal.id.length + issue - 1, "utf8") !== 1
        )
          return;
      }
      return slots;
    },
  );
}

function verifiedEvent(
  journal: HookJournal,
  sequence: number,
): HookEvent | undefined {
  const issued = readRecord(journal, "issued-" + sequence);
  const turn = Number(issued?.split(":")[2]);
  if (
    !Number.isSafeInteger(turn) ||
    turn < 1 ||
    issued !== prefix(journal, sequence, turn) ||
    readRecord(journal, "reserved-" + sequence) !== issued
  )
    return;
  const completed = readRecord(journal, "completed-" + sequence);
  for (const outcome of ["deny", "no_objection", "error"] as const)
    if (completed === issued + ":" + outcome)
      return { turn, sequence, outcome };
}

function journalNames(journal: HookJournal) {
  const names = new Set<string>();
  const directory = opendirSync(journal.directory);
  try {
    // Two markers, three files per invocation, and one extra to detect overflow.
    for (let i = 0; i <= 3 * limit + 2; i++) {
      const entry = directory.readSync();
      if (!entry) break;
      names.add(entry.name);
    }
    if (directory.readSync()) throw new Error(failure);
  } finally {
    directory.closeSync();
  }
  names.delete("attempt");
  names.delete("healthy");
  return names;
}

/** Reconcile only after all bridge writers have exited. */
export function readHookJournal(
  journal: HookJournal,
  lastTurn: number,
): HookSummary {
  const events: HookEvent[] = [];
  let failed = hookJournalFaulted(journal);
  try {
    if (!lstatSync(journal.directory).isDirectory())
      return { version: 1, status: "error", events };
    const names = journalNames(journal);
    const slots = attemptSlots(journal);
    let previous = 0;
    for (let sequence = 1; sequence <= limit; sequence++) {
      const count = names.size;
      for (const kind of ["issued", "reserved", "completed"])
        names.delete(kind + "-" + sequence);
      if (count === names.size) continue;
      if (sequence !== previous + 1) failed = true;
      previous = sequence;
      const event =
        count - names.size === 3 ? verifiedEvent(journal, sequence) : undefined;
      if (
        !event ||
        event.turn > lastTurn ||
        event.turn < (events.at(-1)?.turn ?? 1)
      )
        failed = true;
      else {
        if (event.outcome === "error") failed = true;
        events.push(event);
      }
    }
    if (
      names.size ||
      slots !== "1".repeat(previous) + "0".repeat(limit - previous)
    )
      failed = true;
  } catch {
    failed = true;
  }
  return {
    version: 1,
    status: failed ? "error" : events.length ? "observed" : "unobserved",
    events,
  };
}

function ownsJournal(journal: HookJournal) {
  return (
    lstatSync(journal.directory).isDirectory() &&
    attemptSlots(journal) !== undefined
  );
}

/** Safe while other writers are in flight. Reconcile records only after exit. */
export function hookJournalFaulted(journal: HookJournal) {
  try {
    return (
      !ownsJournal(journal) || readRecord(journal, "healthy") !== journal.id
    );
  } catch {
    return true;
  }
}

// Consume the healthy marker so even a full journal can record a fault.
export function faultHookJournal(journal: HookJournal) {
  try {
    if (!ownsJournal(journal)) throw new Error(failure);
    unlinkSync(join(journal.directory, "healthy"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      throw new Error(failure);
  }
}
