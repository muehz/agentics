/** Compare progress runs with fresh delivery identities but the same retained evidence. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { indentJson } from "../../encoding/json-indent.ts";
import { marshal } from "../../encoding/json-write.ts";
import {
  isClaudeCommandLifecycle,
  isClaudeSystemEvent,
} from "../../evidence/claude-stream.ts";
import { decodeValues, type JsonValue } from "../../evidence/json-stream.ts";
import type { DeliveryAttempt, TurnDelivery } from "../../runs/receipts.ts";
import type { TerminalRecord } from "../../runs/terminal.ts";
import type { SnapshotEntry } from "../snapshot-contract.ts";

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type DeliveryTurn = TurnDelivery & {
  opening?: { chunk?: string };
};

function turnStdoutPath(
  dir: string,
  lane: string,
  chunk: string | undefined,
  conversation: number,
  turnNumber: number,
): string {
  const sep = dir.endsWith("\\") ? "\\" : "/";
  const prefix = chunk ? `${dir}chunks${sep}${chunk}${sep}` : dir;
  if (conversation === 1 && turnNumber === 1) return `${prefix}${lane}.stdout`;
  const padded = (n: number) => String(n).padStart(3, "0");
  const tag =
    (conversation > 1 ? `.case-${padded(conversation)}` : "") +
    `.turn-${padded(turnNumber)}`;
  return `${prefix}${lane}${tag}.stdout`;
}

type Span = { start: number; end: number };
type Replacement = Span & { value: string };

interface ReplayNormalization {
  uuidSpan: Span;
  sessionId?: string;
  sessionSpans: Span[];
}

function skipJsonWhitespace(text: string, pos: number): number {
  while (pos < text.length) {
    const c = text.charCodeAt(pos);
    if (c === 32 || c === 9 || c === 13 || c === 10) pos++;
    else break;
  }
  return pos;
}

function skipJsonString(text: string, pos: number): number {
  pos++;
  while (pos < text.length) {
    const c = text.charCodeAt(pos++);
    if (c === 92) pos++;
    else if (c === 34) return pos;
  }
  return pos;
}

// Locate the exact source span of each top-level member value in an already-
// decoded JSON object, stepping over nested values by their raw byte length so
// nested fields and surrounding formatting are never inspected or rewritten.
function topLevelMemberSpans(
  rawStdout: string,
  eventStart: number,
  event: JsonValue,
): { key: string; value: JsonValue; span: Span }[] {
  const members = event.members;
  if (event.kind !== "object" || members === undefined) return [];
  const result: { key: string; value: JsonValue; span: Span }[] = [];
  let pos = eventStart + 1;
  for (const [key, value] of members) {
    pos = skipJsonWhitespace(rawStdout, pos);
    pos = skipJsonString(rawStdout, pos);
    pos = skipJsonWhitespace(rawStdout, pos);
    pos++;
    pos = skipJsonWhitespace(rawStdout, pos);
    const start = pos;
    const end = start + value.raw.length;
    result.push({ key, value, span: { start, end } });
    pos = skipJsonWhitespace(rawStdout, end);
    if (rawStdout.charCodeAt(pos) === 44) pos++;
  }
  return result;
}

function uniqueTopLevelSpan(
  members: readonly { key: string; value: JsonValue; span: Span }[],
  key: string,
): { value: JsonValue; span: Span } | undefined {
  let matched: { value: JsonValue; span: Span } | undefined;
  for (const member of members) {
    if (member.key !== key) continue;
    if (matched !== undefined) return undefined;
    matched = { value: member.value, span: member.span };
  }
  return matched;
}

function exactStringMember(event: JsonValue, key: string): string | undefined {
  if (event.kind !== "object" || event.members === undefined) return undefined;
  let matched: JsonValue | undefined;
  for (const [memberKey, memberValue] of event.members) {
    if (memberKey !== key) continue;
    if (matched !== undefined) return undefined;
    matched = memberValue;
  }
  return matched?.kind === "string" && typeof matched.value === "string"
    ? matched.value
    : undefined;
}

function isClaudeLifecycleEvent(event: JsonValue): boolean {
  return (
    isClaudeCommandLifecycle(event, "leading") ||
    isClaudeCommandLifecycle(event, "trailing") ||
    isClaudeSystemEvent(event) ||
    exactStringMember(event, "type") === "result"
  );
}

// Locate the sole top-level user replay event for `messageId` across a valid
// JSON stream and collect exact top-level spans for its `uuid` and matching
// lifecycle/replay `session_id` values, rejecting malformed streams, duplicate
// keys, nested replays, and multiple replay events.
function analyzeClaudeReplay(
  rawStdout: string,
  messageId: string,
): ReplayNormalization | undefined {
  const events: { start: number; value: JsonValue }[] = [];
  let cursor = 0;
  for (const value of decodeValues(rawStdout)) {
    cursor = skipJsonWhitespace(rawStdout, cursor);
    events.push({ start: cursor, value });
    cursor += value.raw.length;
  }

  let replayEntry:
    | { start: number; value: JsonValue; fields: Map<string, JsonValue> }
    | undefined;
  for (const entry of events) {
    const { value } = entry;
    if (value.kind !== "object" || value.members === undefined) continue;
    const hasReplay = value.members.some(
      ([key, member]) => key === "isReplay" && member.value === true,
    );
    const fields = new Map(value.members);
    if (!hasReplay || fields.get("type")?.value !== "user") continue;
    if (
      fields.size !== value.members.length ||
      fields.get("isReplay")?.value !== true ||
      (fields.has("parent_tool_use_id") &&
        fields.get("parent_tool_use_id")?.value !== null) ||
      fields.get("uuid")?.value !== messageId ||
      replayEntry !== undefined
    )
      return undefined;
    replayEntry = { ...entry, fields };
  }
  if (replayEntry === undefined) return undefined;

  const replayMembers = topLevelMemberSpans(
    rawStdout,
    replayEntry.start,
    replayEntry.value,
  );
  const uuidMember = uniqueTopLevelSpan(replayMembers, "uuid");
  if (uuidMember === undefined) return undefined;

  const sessionField = replayEntry.fields.get("session_id");
  if (sessionField?.kind !== "string" || typeof sessionField.value !== "string")
    return { uuidSpan: uuidMember.span, sessionSpans: [] };

  const sessionId = sessionField.value;
  const sessionSpans: Span[] = [];
  for (const entry of events) {
    if (entry.value === replayEntry.value) {
      const member = uniqueTopLevelSpan(replayMembers, "session_id");
      if (member !== undefined) sessionSpans.push(member.span);
      continue;
    }
    if (!isClaudeLifecycleEvent(entry.value)) continue;
    const members = topLevelMemberSpans(rawStdout, entry.start, entry.value);
    const member = uniqueTopLevelSpan(members, "session_id");
    if (member?.value.kind === "string" && member.value.value === sessionId)
      sessionSpans.push(member.span);
  }
  return { uuidSpan: uuidMember.span, sessionId, sessionSpans };
}

function applyReplacements(
  text: string,
  replacements: readonly Replacement[],
): string {
  const ordered = [...replacements].sort((a, b) => a.start - b.start);
  let out = "";
  let cursor = 0;
  for (const { start, end, value } of ordered) {
    out += text.slice(cursor, start) + value;
    cursor = end;
  }
  return out + text.slice(cursor);
}

const terminalName = /(?:^|[\\/])terminal\.json$/;
const laterReceipt = /\.(?:review|adjudication)\.json$/;

/**
 * Check a terminal record's own digest, its inventory and every bound file
 * against the original bytes. The digests are recomputed here rather than by
 * the module that writes them, so one defect cannot hide itself. Only a record
 * that passed may have its hashes masked.
 */
function verifyTerminal(
  files: ReadonlyMap<string, unknown>,
  name: string,
  text: string,
  hash: (name: string) => string,
): TerminalRecord {
  const sha256 = (value: unknown) =>
    createHash("sha256").update(marshal(value)).digest("hex");
  const record = JSON.parse(text) as TerminalRecord;
  const { recordDigest, ...body } = record;
  assert.equal(recordDigest, sha256(body), "terminal record digest");
  const { digest, files: entries } = record.inventory;
  assert.equal(digest, sha256(entries), "terminal inventory digest");
  assert.match(record.attempt, /^cycle-/);
  assert.match(record.attempt.slice("cycle-".length), uuid);
  assert.equal(
    new Date(record.completedAt).toISOString(),
    record.completedAt,
    "terminal completion time",
  );

  const root = name.slice(0, -"terminal.json".length);
  const portable = (key: string) => key.replaceAll("\\", "/");
  const names = new Map<string, string>();
  for (const key of files.keys())
    // Some callers list directories, with a trailing slash.
    if (key !== name && key.startsWith(root) && !/[\\/]$/.test(key))
      names.set(portable(key.slice(root.length)), key);
  const listed = new Set(entries.map(({ path }) => path));
  assert.deepEqual(
    [...names.keys()]
      .filter((path) => listed.has(path) || !laterReceipt.test(path))
      .sort(),
    [...listed].sort(),
    "terminal file list",
  );
  const digests = new Map(entries.map((entry) => [entry.path, entry.digest]));
  for (const [path, expected] of digests)
    assert.equal(hash(names.get(path)!), expected, "terminal file digest");
  for (const lane of record.lanes)
    for (const bound of [lane.delivery, lane.scorecard, lane.grade])
      if (bound)
        assert.equal(
          bound.digest,
          digests.get(bound.path),
          "terminal lane digest",
        );
  return record;
}

/**
 * Mask what a fresh run always changes. Every hash was already checked against
 * the original bytes, and the files behind them stay in the comparison, so a
 * content difference still shows there.
 */
function maskTerminal(
  record: TerminalRecord,
  runs: ReadonlyMap<string, number>,
): string {
  const path = (value: string) =>
    value.replace(/\.attempt-[0-9a-f-]{36}\./, ".<ATTEMPT>.");
  const bound = <T extends { path: string; digest: string }>(entry: T | null) =>
    entry && { ...entry, path: path(entry.path), digest: "<SHA256>" };
  const masked = {
    ...record,
    attempt: "<CYCLE>",
    completedAt: "<COMPLETED>",
    lanes: record.lanes.map((lane) => ({
      ...lane,
      run: lane.run && "<RUN-" + runs.get(lane.run) + ">",
      attempt: lane.attempt && "<ATTEMPT>",
      delivery: bound(lane.delivery),
      scorecard: bound(lane.scorecard),
      grade: bound(lane.grade),
    })),
    inventory: {
      digest: "<SHA256>",
      files: record.inventory.files.map((entry) => bound(entry)),
    },
    recordDigest: "<SHA256>",
  };
  return indentJson(marshal(masked)) + "\n";
}

/**
 * Check the links against the original bytes before masking timestamps or IDs.
 * Both linked files remain in the comparison, including the independent hashes
 * of staged messages and provider output. A terminal record binds all of them,
 * so it is checked before the first file changes and masked after the last.
 */
export function normalizeDelivery(
  files: Map<string, string> | Map<string, SnapshotEntry>,
  encoding: BufferEncoding = "utf8",
): void {
  const runs = new Map<string, number>();
  const messages = new Set<string>();
  const seenSessions = new Set<string>();
  const bytes = (name: string) => {
    const entry = files.get(name);
    assert.ok(entry !== undefined, name);
    return typeof entry === "string"
      ? Buffer.from(entry, encoding)
      : entry.bytes;
  };
  const hash = (name: string) =>
    createHash("sha256").update(bytes(name)).digest("hex");
  function replace(name: string, key: string, text: string) {
    if (key !== name) assert.ok(!files.has(key), key);
    const entry = files.get(name)!;
    if (key !== name) files.delete(name);
    if (typeof entry === "string")
      (files as Map<string, string>).set(
        key,
        Buffer.from(text).toString(encoding),
      );
    else
      (files as Map<string, SnapshotEntry>).set(key, {
        ...entry,
        bytes: Buffer.from(text),
      });
  }

  function rename(name: string, key: string) {
    if (key === name) return;
    assert.ok(!files.has(key), key);
    const entry = files.get(name)!;
    files.delete(name);
    if (typeof entry === "string")
      (files as Map<string, string>).set(key, entry);
    else (files as Map<string, SnapshotEntry>).set(key, entry);
  }

  const terminals = [...files.keys()]
    .filter((name) => terminalName.test(name))
    .map((name) => ({
      name,
      record: verifyTerminal(files, name, bytes(name).toString(), hash),
    }));

  for (const name of [...files.keys()].sort()) {
    if (!name.endsWith(".delivery.json")) continue;
    const text = bytes(name).toString();
    const {
      run,
      attempt,
      lane,
      turns,
      retainedInputs,
      bankDigest,
      inputDigest,
      promptDigest,
    } = JSON.parse(text) as DeliveryAttempt & {
      turns: DeliveryTurn[];
      retainedInputs?: unknown;
      bankDigest?: string;
      inputDigest?: string;
      promptDigest?: string;
    };
    assert.ok(
      retainedInputs === undefined || retainedInputs === true,
      "retained inputs flag",
    );
    assert.match(run, /^run-/);
    assert.match(run.slice(4), uuid);
    assert.match(attempt, /^attempt-/);
    assert.match(attempt.slice(8), uuid);
    const stem = name.slice(0, -".delivery.json".length);
    assert.ok(stem.endsWith(lane + "." + attempt), name);
    const base = stem.slice(0, -attempt.length);
    const dir = base.slice(0, -(lane.length + 1));
    if (!runs.has(run)) runs.set(run, runs.size);
    const mask = (value: string) =>
      value
        .replace(JSON.stringify(run), '"<RUN-' + runs.get(run) + '>"')
        .replace(JSON.stringify(attempt), '"<ATTEMPT>"');
    const grade = stem + ".delivery-grade.json";
    if (files.has(grade)) {
      const raw = bytes(grade).toString();
      const binding = JSON.parse(raw) as DeliveryAttempt & {
        deliveryDigest: string;
        scorecardDigest: string;
      };
      assert.equal(binding.run, run);
      assert.equal(binding.attempt, attempt);
      assert.equal(binding.lane, lane);
      assert.equal(binding.deliveryDigest, hash(name), "delivery digest");
      assert.equal(
        binding.scorecardDigest,
        hash(base + "scorecard.json"),
        "scorecard digest",
      );
      replace(
        grade,
        base + "<ATTEMPT>.delivery-grade.json",
        mask(raw)
          .replace(binding.deliveryDigest, "<DELIVERY>")
          .replace(binding.scorecardDigest, "<SCORECARD>"),
      );
    }
    if (retainedInputs === true) {
      for (const [suffix, expected, label] of [
        [".delivery-bank.md", bankDigest, "bank digest"],
        [".delivery-subject-input.md", inputDigest, "subject input digest"],
        [".delivery-prompt.md", promptDigest, "prompt digest"],
      ] as const) {
        const retained = stem + suffix;
        assert.equal(hash(retained), expected, label);
        rename(retained, base + "<ATTEMPT>" + suffix);
      }
    }
    let normalized = mask(text);
    const caseChunk = new Map<string, string>();
    const scopeCases = new Map<string, Map<string, number>>();
    const caseSessions = new Map<string, string>();
    for (const turn of turns) {
      const caseId = turn.caseId ?? "";
      const turnNumber = turn.turn ?? 1;
      if (turnNumber === 1 && typeof turn.opening?.chunk === "string")
        caseChunk.set(caseId, turn.opening.chunk);
      const chunk = caseChunk.get(caseId);
      const scope = chunk ?? "";
      let cases = scopeCases.get(scope);
      if (!cases) {
        cases = new Map<string, number>();
        scopeCases.set(scope, cases);
      }
      if (!cases.has(caseId)) cases.set(caseId, cases.size + 1);
      const conversation = cases.get(caseId)!;

      const { messageId } = turn;
      if (messageId === undefined) continue;
      assert.match(messageId, uuid);
      assert.ok(!messages.has(messageId), "reused message ID");
      messages.add(messageId);
      normalized = normalized.replace(JSON.stringify(messageId), '"<MESSAGE>"');

      const stdoutName = turnStdoutPath(
        dir,
        lane,
        chunk,
        conversation,
        turnNumber,
      );
      if (!files.has(stdoutName)) continue;
      assert.equal(turn.stdoutDigest, hash(stdoutName), "stdout digest");
      const rawStdout = bytes(stdoutName).toString();
      let analysis: ReplayNormalization | undefined;
      try {
        analysis = analyzeClaudeReplay(rawStdout, messageId);
      } catch {
        continue;
      }
      if (analysis === undefined) continue;
      const replacements: Replacement[] = [
        { ...analysis.uuidSpan, value: '"<MESSAGE>"' },
      ];
      if (analysis.sessionId !== undefined) {
        const { sessionId } = analysis;
        assert.match(sessionId, uuid);
        const caseKey = `${scope}\0${caseId}`;
        const prior = caseSessions.get(caseKey);
        if (prior !== undefined) {
          assert.equal(sessionId, prior, "session ID mismatch");
        } else {
          assert.ok(!seenSessions.has(sessionId), "reused session ID");
          seenSessions.add(sessionId);
          caseSessions.set(caseKey, sessionId);
        }
        for (const span of analysis.sessionSpans)
          replacements.push({ ...span, value: '"<SESSION>"' });
      }
      replace(
        stdoutName,
        stdoutName,
        applyReplacements(rawStdout, replacements),
      );
      normalized = normalized.replace(
        JSON.stringify(turn.stdoutDigest),
        '"<STDOUT>"',
      );
    }
    replace(name, base + "<ATTEMPT>.delivery.json", normalized);
  }
  for (const { name, record } of terminals)
    replace(name, name, maskTerminal(record, runs));
}
