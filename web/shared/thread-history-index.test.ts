/**
 * The index of a leader's history: opening a thread reads that thread through it instead of every
 * message. It must stay right as the history changes, in each of the ways stored messages change:
 * appended, replaced, taken out, and edited in place (attached to a thread, an answer accepted).
 */
import { describe, expect, it } from "vitest";
import type { BrowserIncomingMessage } from "../server/session-types.js";
import { keptThreadHistoryIndex, noteHistoryEdited, threadHistoryIndex } from "./thread-history-index.js";
import { toolRelationKey } from "./tool-relation-key.js";

type Fields = Record<string, unknown>;
const message = (fields: Fields) => fields as unknown as BrowserIncomingMessage;
const user = (id: string, threadKey?: string, fields: Fields = {}) =>
  message({ type: "user_message", id, content: id, timestamp: 1, ...(threadKey ? { threadKey } : {}), ...fields });
const assistant = (id: string, content: unknown[], fields: Fields = {}) =>
  message({ type: "assistant", parent_tool_use_id: null, message: { id, content }, ...fields });
const tool = (id: string) => ({ type: "tool_use", id, name: "Read", input: {} });
const preview = (id: string) => message({ type: "tool_result_preview", previews: [{ tool_use_id: id, content: "" }] });
const attach = (entry: BrowserIncomingMessage, threadKey: string) => {
  entry.threadRefs = [...(entry.threadRefs ?? []), { threadKey, source: "backfill" } as never];
};
/** Enough messages after it that a stored message is not among those read again on every use. */
const filler = (count: number) => Array.from({ length: count }, (_, index) => user(`filler-${index}`));

describe("threadHistoryIndex", () => {
  it("finds a thread's messages, its tools' rows, turn marks and answers", () => {
    const key = toolRelationKey({}, "t1");
    const history = [
      user("u1", "q-1"),
      assistant("a1", [tool("t1")], { threadKey: "q-1" }),
      preview("t1"),
      message({ type: "result", data: {} }),
      user("u2"),
      assistant("a2", [{ type: "text", text: "Done" }], { leaderThreadRole: "answer" }),
    ];
    const index = threadHistoryIndex(history);
    expect(index.inThread("q-1")).toEqual([0, 1]);
    expect(index.withTool(key)).toEqual([1]);
    expect(index.previewsOf(key)).toEqual([2]);
    expect(index.turns).toEqual([0, 3, 4]);
    expect(index.users).toEqual([0, 4]);
    expect(index.answers).toEqual([5]);
  });

  it("follows messages that are appended, replaced and taken out", () => {
    const history = [user("u1", "q-1"), user("u2", "q-2"), user("u3", "q-1")];
    expect(threadHistoryIndex(history).inThread("q-1")).toEqual([0, 2]);
    history.push(user("u4", "q-1"));
    expect(threadHistoryIndex(history).inThread("q-1")).toEqual([0, 2, 3]);
    history[1] = user("u2", "q-1");
    expect(threadHistoryIndex(history).inThread("q-1")).toEqual([0, 1, 2, 3]);
    history.splice(1, 2);
    expect(threadHistoryIndex(history).inThread("q-1")).toEqual([0, 1]);
    expect(threadHistoryIndex(history).inThread("q-2")).toEqual([]);
  });

  it("sees a recent message edited in place on its own", () => {
    const history = [user("u1"), assistant("a1", [tool("t1")]), ...filler(100)];
    threadHistoryIndex(history);
    attach(history[0]!, "q-1");
    (history[1] as { leaderThreadRole?: string }).leaderThreadRole = "answer";
    const index = threadHistoryIndex(history);
    expect(index.inThread("q-1")).toEqual([0]);
    expect(index.answers).toEqual([1]);
  });

  // Attaching an old message to a thread changes it far behind the newest messages; the save that
  // follows reports it, so the next open shows it.
  it("sees an old message edited in place once the edit is reported", () => {
    const history = [...filler(3000), user("old"), ...filler(3000)];
    threadHistoryIndex(history);
    attach(history[3000]!, "q-1");
    expect(threadHistoryIndex(history).inThread("q-1")).toEqual([]);
    noteHistoryEdited(history);
    expect(threadHistoryIndex(history).inThread("q-1")).toEqual([3000]);
  });

  it("sees an unreported old edit within a few uses", () => {
    const history = [...filler(3000), user("old"), ...filler(3000)];
    threadHistoryIndex(history);
    attach(history[3000]!, "q-1");
    for (let use = 0; use < 7; use++) threadHistoryIndex(history);
    expect(threadHistoryIndex(history).inThread("q-1")).toEqual([3000]);
  });

  it("leaves out messages its filter refuses, also when that changes later", () => {
    const accepts = (entry: BrowserIncomingMessage) => (entry as { hidden?: boolean }).hidden !== true;
    const history = [user("u1", "q-1"), user("u2", "q-1"), ...filler(40)];
    expect(threadHistoryIndex(history, accepts).inThread("q-1")).toEqual([0, 1]);
    (history[0] as { hidden?: boolean }).hidden = true;
    expect(threadHistoryIndex(history, accepts).inThread("q-1")).toEqual([1]);
  });

  it("is kept only for a history something opened, not for its copies", () => {
    const history = [user("u1", "q-1")];
    expect(keptThreadHistoryIndex(history)).toBeNull();
    threadHistoryIndex(history);
    expect(keptThreadHistoryIndex(history)?.users).toEqual([0]);
    expect(keptThreadHistoryIndex([...history])).toBeNull();
  });
});
