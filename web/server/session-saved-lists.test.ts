/**
 * The lists of a session that grow with its age are saved entry by entry: an entry's JSON is reused
 * while the entry still holds exactly the values it was saved with. The server changes entries in
 * place everywhere, so this must notice every kind of change, or a save would quietly keep an old
 * notification or board row.
 */
import { describe, expect, it, vi } from "vitest";
import { captureGrowingLists, jsonWithLists, withoutGrowingLists } from "./session-saved-lists.js";
import type { PersistedSession } from "./session-store.js";

type Entry = Record<string, any>;
const session = (lists: Record<string, unknown>) => ({ id: "s", ...lists }) as unknown as PersistedSession;

/** What a save would write now, read back. */
function saved(value: PersistedSession): unknown {
  const { texts, copies } = captureGrowingLists(value);
  const written = JSON.parse([...jsonWithLists(JSON.stringify(withoutGrowingLists(value)), texts)].join(""));
  // The copies a failed save would be retried from say the same.
  expect(JSON.parse(JSON.stringify({ ...withoutGrowingLists(value), ...copies }))).toEqual(written);
  return written;
}
const asJson = (value: unknown) => JSON.parse(JSON.stringify(value));

describe("captureGrowingLists", () => {
  it.each<[string, (entry: Entry) => void]>([
    ["a changed value", (entry) => (entry.done = true)],
    ["a new field", (entry) => (entry.doneAt = 5)],
    ["a removed field", (entry) => delete entry.summary],
    ["a field set to undefined", (entry) => (entry.summary = undefined)],
    ["a field that was undefined", (entry) => (entry.later = 1)],
    ["one field swapped for another", (entry) => (delete entry.summary, (entry.note = "n"))],
    ["a value deep inside", (entry) => (entry.questions[1].options[0].label = "changed")],
    ["an item added deep inside", (entry) => entry.questions[0].options.push({ label: "c" })],
    ["an item removed deep inside", (entry) => entry.questions.pop()],
    ["items in another order", (entry) => entry.questions.reverse()],
    ["a list become an object", (entry) => (entry.questions = { 0: "a" })],
    ["an object become a list", (entry) => (entry.route = [])],
    ["an object become a value", (entry) => (entry.route = "main")],
    ["a value become null", (entry) => (entry.summary = null)],
    ["a number that has no JSON", (entry) => (entry.timestamp = Number.NaN)],
    ["an empty object become a date", (entry) => (entry.empty = new Date(0))],
    ["an empty object become a boxed number", (entry) => (entry.empty = new Number(7))],
    ["a list that writes itself another way", (entry) => (entry.questions.toJSON = () => ["other"])],
    ["a field named like an inherited one", (entry) => (entry.named = JSON.parse('{"__proto__":{}}'))],
  ])("sees %s in an entry it saved before", (_name, change) => {
    const entry: Entry = {
      id: "n-1",
      summary: "Pick one",
      empty: {},
      named: { a: 1 },
      timestamp: 1,
      later: undefined,
      route: { threadKey: "q-1" },
      questions: [{ options: [{ label: "a" }] }, { options: [{ label: "b" }] }],
    };
    const value = session({ notifications: [{ id: "n-0" }, entry] });
    expect(saved(value)).toEqual(asJson(value));
    change(entry);
    expect(saved(value)).toEqual(asJson(value));
  });

  it("follows entries added, removed, replaced and moved, and lists a session doesn't have", () => {
    const rows = [{ questId: "q-1" }, { questId: "q-2" }, { questId: "q-3" }];
    const value = session({ completedBoard: rows, eventBuffer: [], notifications: undefined });
    expect(saved(value)).toEqual(asJson(value));
    rows.splice(0, 1);
    rows.reverse();
    rows[0] = { questId: "q-9" };
    rows.push({ questId: "q-10" });
    expect(saved(value)).toEqual(asJson(value));
  });

  // Nearly every save of a big leader changes one entry of thousands, or none.
  it("writes a missing entry as null, as JSON does", () => {
    const list = [{ id: "a" }, { id: "b" }];
    delete list[0];
    expect(saved(session({ notifications: list }))).toEqual({ id: "s", notifications: [null, { id: "b" }] });
  });

  it("serializes only the entries that changed", () => {
    const notifications = Array.from({ length: 500 }, (_, index) => ({ id: `n-${index}`, done: false }));
    const value = session({ notifications });
    saved(value);
    const stringify = vi.spyOn(JSON, "stringify");
    notifications[7]!.done = true;
    captureGrowingLists(value);
    expect(stringify.mock.calls.map(([entry]) => entry)).toEqual([{ id: "n-7", done: true }]);
    stringify.mockRestore();
  });

  it("captures what was there: later changes belong to the next save", () => {
    const entry = { id: "n-1", done: false };
    const value = session({ notifications: [entry] });
    const { texts, copies } = captureGrowingLists(value);
    entry.done = true;
    expect(texts.get("notifications")).toEqual(['{"id":"n-1","done":false}']);
    expect(copies.notifications).toEqual([{ id: "n-1", done: false }]);
  });

  it("matches plain JSON through random changes", () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const make = (depth: number): unknown => {
      const kind = random(depth > 2 ? 4 : 6);
      if (kind === 0) return random(5);
      if (kind === 1) return `s${random(5)}`;
      if (kind === 2) return random(2) === 0 ? null : undefined;
      if (kind === 3) return random(2) === 0;
      const items = Array.from({ length: random(4) }, () => make(depth + 1));
      return kind === 4 ? items : Object.fromEntries(items.map((item, index) => [`k${index}`, item]));
    };
    const change = (target: any, depth = 0): void => {
      const keys = Object.keys(target);
      const key = keys[random(Math.max(1, keys.length))];
      if (key !== undefined && target[key] && typeof target[key] === "object" && random(3) > 0)
        return change(target[key], depth + 1);
      if (Array.isArray(target)) {
        if (random(2)) target.push(make(depth));
        else target.pop();
      } else if (random(3) === 0) delete target[key ?? "k0"];
      else target[`k${random(4)}`] = make(depth);
    };
    const entries: unknown[] = Array.from({ length: 20 }, () => ({ k0: make(0), k1: make(0) }));
    const value = session({ attentionRecords: entries });
    for (let round = 0; round < 400; round++) {
      change(entries[random(entries.length)]);
      expect(saved(value)).toEqual(asJson(value));
    }
  });
});
