/**
 * A leader's Home shows Main, whose rows depend on the whole history before them: runs of other
 * threads' work fold into one row, and an attach command becomes a row once its marker follows. The
 * reading of older messages is kept from one window to the next, so after any change Main must look
 * the same as when it is read afresh.
 */
import { describe, expect, it } from "vitest";
import type { BrowserIncomingMessage } from "../server/session-types.js";
import { noteHistoryEdited } from "./thread-history-index.js";
import { buildThreadWindowSync, readMainAhead } from "./thread-window.js";

const message = (fields: Record<string, unknown>) => fields as unknown as BrowserIncomingMessage;
const user = (id: string, fields: Record<string, unknown> = {}) =>
  message({ type: "user_message", id, content: id, timestamp: 1, ...fields });
const assistant = (id: string, content: unknown[], threadKey?: string) =>
  message({
    type: "assistant",
    parent_tool_use_id: null,
    timestamp: 1,
    message: { id, content },
    ...(threadKey ? { threadKey, questId: threadKey } : {}),
  });
const bash = (id: string, command: string) => ({ type: "tool_use", id, name: "Bash", input: { command } });
const preview = (...ids: string[]) =>
  message({ type: "tool_result_preview", previews: ids.map((id) => ({ tool_use_id: id, content: id })) });

/** A leader's work in Main and in two quests, long enough that most of it is read once. */
function leaderHistory(rounds: number): BrowserIncomingMessage[] {
  return Array.from({ length: rounds }, (_, i) => [
    user(`u-${i}`),
    assistant(`m-${i}`, [bash(`main-${i}`, "ls")]),
    assistant(`q-${i}`, [bash(`quest-${i}`, "ls")], `q-${1 + (i % 2)}`),
    preview(`main-${i}`, `quest-${i}`),
    message({ type: "result", data: {} }),
  ]).flat();
}

const main = (messageHistory: BrowserIncomingMessage[]) =>
  buildThreadWindowSync({
    messageHistory,
    threadKey: "main",
    fromItem: 0,
    itemCount: 100_000,
    sectionItemCount: 10,
    visibleItemCount: 3,
  });
const expectAsReadAfresh = (history: BrowserIncomingMessage[]) =>
  expect(main(history)).toEqual(main(structuredClone(history)));

describe("Main's window over a long history", () => {
  it("looks as when read afresh after messages are added, moved and taken out", () => {
    const history = leaderHistory(400);
    expectAsReadAfresh(history);
    history.push(...leaderHistory(3).map((entry) => structuredClone(entry)));
    expectAsReadAfresh(history);

    // Attached, then handed off: the same thread, but now the message leaves Main.
    const moved = history[500]!;
    moved.threadRefs = [{ threadKey: "q-9", questId: "q-9", source: "backfill", attachedAt: 1 }];
    noteHistoryEdited(history);
    expectAsReadAfresh(history);
    expect(main(history).entries.some((entry) => entry.message === moved)).toBe(true);
    moved.threadRefs = [...moved.threadRefs, { threadKey: "q-9", questId: "q-9", source: "explicit", attachedAt: 2 }];
    noteHistoryEdited(history);
    expectAsReadAfresh(history);
    expect(main(history).entries.some((entry) => entry.message === moved)).toBe(false);

    history.length = 900;
    expectAsReadAfresh(history);
  });

  it("turns an old attach command into its row when the marker comes much later", () => {
    const history = [
      user("start"),
      assistant("attaching", [bash("attach", "takode thread attach q-7 --message 0")], "q-7"),
      ...leaderHistory(400),
    ];
    const attachRows = () =>
      main(history).entries.filter((entry) => JSON.stringify(entry.message).includes("thread-attach-audit:q-7"));
    expect(attachRows()).toHaveLength(0);
    history.push(
      message({
        type: "thread_attachment_marker",
        id: "marker",
        markerKey: "attach:1",
        timestamp: 2,
        threadKey: "q-7",
        questId: "q-7",
        attachedAt: 2,
        messageIds: ["start"],
        messageIndices: [0],
        count: 1,
      }),
    );
    expect(attachRows()).toHaveLength(1);
    expectAsReadAfresh(history);
  });

  it("reads older messages only once, also when they were read ahead in steps", () => {
    const history = leaderHistory(400);
    let reads = 0;
    const old = history[502]!;
    history[502] = new Proxy(old, {
      get: (target, key) => {
        // Reading which tools a message calls looks at this; checking whether it changed does not.
        if (key === "codexSubagent") reads++;
        return Reflect.get(target, key);
      },
    });
    for (let through = 0; through < history.length; through += 300) readMainAhead(history, undefined, through);
    expect(reads).toBeGreaterThan(0);
    main(history);
    const settled = reads;
    history.push(user("next"));
    main(history);
    expect(reads).toBe(settled);
  });
});
