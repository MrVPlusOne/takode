import { ObjectMemo } from "../shared/object-memo.js";
import { captureJson } from "./session-history-codec.js";
import type { PersistedSession } from "./session-store.js";

/**
 * The lists of a session's saved state that grow with its age: a leader's hold thousands of settled
 * entries (7 MB on the biggest), and nearly every save changes one of them or none. Copying and
 * serializing them all on each save held the server for about 0.1 s, several times a minute.
 *
 * Each entry's JSON text is therefore kept with a copy of the entry as it was then. A save compares
 * every entry with its copy, which is a few times cheaper than serializing it, and serializes only the
 * ones that differ. Entries are changed in place all over the server, so nothing is assumed about who
 * changed what: an entry is reused only when every value in it is the one that was saved.
 */
const GROWING_LISTS = ["completedBoard", "notifications", "attentionRecords", "eventBuffer"] as const;
type GrowingList = (typeof GROWING_LISTS)[number];

interface SavedEntry {
  copy: unknown;
  text: string;
}

const savedEntries = new ObjectMemo<SavedEntry>("savedEntry");

/** A session's growing lists as one save writes them. */
export interface CapturedLists {
  /** The lists as they were, sharing the copies of entries that did not change. */
  copies: Partial<Pick<PersistedSession, GrowingList>>;
  /** Each list's entries as JSON text. */
  texts: ReadonlyMap<GrowingList, readonly string[]>;
}

/** Captures the growing lists, synchronously: what changes afterwards belongs to the next save. */
export function captureGrowingLists(session: PersistedSession): CapturedLists {
  const copies: Record<string, unknown[]> = {};
  const texts = new Map<GrowingList, string[]>();
  for (const field of GROWING_LISTS) {
    const list: unknown = session[field];
    if (!Array.isArray(list)) continue;
    const entries = Array.from(list, captureEntry);
    copies[field] = entries.map((entry) => entry.copy);
    texts.set(
      field,
      entries.map((entry) => entry.text),
    );
  }
  return { copies, texts };
}

/** `session` without its growing lists, to be captured and serialized as before. */
export function withoutGrowingLists(session: PersistedSession): PersistedSession {
  const rest = { ...session };
  for (const field of GROWING_LISTS) if (Array.isArray(rest[field])) delete rest[field];
  return rest;
}

/** The JSON of an object (`rest`, already serialized) with the captured lists added to it, in pieces. */
export function* jsonWithLists(rest: string, lists: CapturedLists["texts"]): Generator<string> {
  yield rest.slice(0, -1);
  let empty = rest === "{}";
  for (const [field, texts] of lists) {
    yield `${empty ? "" : ","}${JSON.stringify(field)}:[`;
    empty = false;
    for (let index = 0; index < texts.length; index++) yield index ? `,${texts[index]}` : texts[index]!;
    yield "]";
  }
  yield "}";
}

function captureEntry(entry: unknown): SavedEntry {
  if (!entry || typeof entry !== "object") return newEntry(entry);
  const saved = savedEntries.get(entry);
  if (saved && isUnchanged(entry, saved.copy)) return saved;
  const next = newEntry(entry);
  savedEntries.set(entry, next);
  return next;
}

function newEntry(entry: unknown): SavedEntry {
  // As JSON writes an array's entries: one with no JSON of its own is null.
  const copy = captureJson(entry) ?? null;
  return { copy, text: JSON.stringify(copy) };
}

/**
 * Whether plain data `value` would be captured as `copy` again (`captureJson`). A save runs this over
 * some 100,000 values, so it looks each value up once and calls itself only for nested ones.
 */
function isUnchanged(value: unknown, copy: unknown): boolean {
  if (value === copy) return true;
  if (typeof value !== "object" || typeof copy !== "object" || value === null || copy === null) return false;
  // Anything JSON writes its own way, such as a date, is captured again.
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null) return false;
  if ("toJSON" in value) return false;
  if (Array.isArray(value)) {
    if (!Array.isArray(copy) || copy.length !== value.length) return false;
    for (let index = 0; index < value.length; index++) {
      if (value[index] !== copy[index] && !isUnchanged(value[index], copy[index])) return false;
    }
    return true;
  }
  if (Array.isArray(copy)) return false;
  const keys = Object.keys(value);
  let kept = keys.length;
  for (const key of keys) {
    const child = (value as Record<string, unknown>)[key];
    const saved = Object.hasOwn(copy, key) ? (copy as Record<string, unknown>)[key] : undefined;
    // JSON leaves an undefined field out; a copy never has one.
    if (child === undefined && saved === undefined) kept--;
    else if (child !== saved && !isUnchanged(child, saved)) return false;
  }
  return kept === Object.keys(copy).length;
}
