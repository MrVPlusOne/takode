// @vitest-environment jsdom
/**
 * Loading the threads the user is likely to open next before they open them, so a press shows the
 * result at once. It must not cost more than it saves: a few threads, each once per new result, and
 * never replacing a thread that is on screen or a whole conversation with a piece of one.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
const apply = vi.hoisted(() => vi.fn());
vi.mock("./ws.js", () => ({ applyPreloadedThreadWindow: apply, sendToSession: vi.fn() }));
const view = vi.hoisted(() => ({ main: null as string | null }));
vi.mock("./thread-attachment-update-handler.js", () => ({ mainViewThreadKey: () => view.main }));
import { useStore } from "./store.js";
import { preloadThreads, resetThreadPreloadForTest } from "./thread-window-preload.js";
import type { NextAttentionItem } from "./utils/next-attention.js";

const unread = (threadKey: string, messageId: string | null = `m-${threadKey}`, timestamp = 1) =>
  ({
    kind: "unread",
    key: `unread:lead:${threadKey}`,
    sessionId: "lead",
    threadKey,
    label: "",
    timestamp,
    ...(messageId ? { notification: { id: `n-${threadKey}`, messageId } } : {}),
  }) as unknown as NextAttentionItem;

const fetchMock = vi.fn();
const asked = () => fetchMock.mock.calls.map(([url]) => new URL(String(url), "http://x").searchParams);

beforeEach(() => {
  resetThreadPreloadForTest();
  apply.mockReset();
  view.main = null;
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string) => {
    const thread = new URL(url, "http://x").searchParams.get("thread");
    const message = { type: "thread_window_sync", thread_key: thread, entries: [], window: { partial: true } };
    return new Response(JSON.stringify({ message }), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  useStore.setState({
    sdkSessions: [{ sessionId: "lead", isOrchestrator: true }, { sessionId: "worker" }] as never,
    threadWindows: new Map(),
    threadWindowMessages: new Map(),
  });
});

describe("preloadThreads", () => {
  it("loads the first waiting threads, each at the message it opens at, and again only for a newer result", async () => {
    const queue = Array.from({ length: 9 }, (_, index) => unread(`q-${index + 1}`));
    await preloadThreads(queue);
    expect(asked().map((query) => [query.get("thread"), query.get("message")])).toEqual(
      ["q-1", "q-2", "q-3", "q-4", "q-5", "q-6"].map((key) => [key, `m-${key}`]),
    );
    expect(apply).toHaveBeenCalledTimes(6);
    await preloadThreads(queue);
    expect(fetchMock).toHaveBeenCalledTimes(6);
    await preloadThreads([unread("q-1", "m-newer", 2), ...queue.slice(1)]);
    expect(asked().at(-1)!.get("message")).toBe("m-newer");
    expect(fetchMock).toHaveBeenCalledTimes(7);
  });

  it("leaves the server to find the message of a leader whose notifications aren't here", async () => {
    await preloadThreads([unread("q-1", null)]);
    expect(asked()[0]!.has("message")).toBe(false);
  });

  it("asks for what changed when it holds the whole thread", async () => {
    const window = { window_hash: "abc", item_count: 30, section_item_count: 10, visible_item_count: 3 };
    useStore.setState({ threadWindows: new Map([["lead", new Map([["q-1", window]])]]) as never });
    await preloadThreads([unread("q-1")]);
    expect(Object.fromEntries(asked()[0]!)).toMatchObject({ held: "abc", items: "30", section: "10", visible: "3" });
    // The mock's answer is a piece of the thread: it must not replace the whole one.
    expect(apply).not.toHaveBeenCalled();
  });

  it("skips the thread on screen, one that has the message, Main and sessions that lead nobody", async () => {
    view.main = "q-1";
    useStore.setState({
      threadWindowMessages: new Map([["lead", new Map([["q-2", [{ id: "m-q-2" }]]])]]) as never,
    });
    await preloadThreads([
      unread("q-1"),
      unread("q-2"),
      unread("main"),
      { ...unread("q-4"), sessionId: "worker" } as NextAttentionItem,
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("gives up quietly when the server can't answer; opening the thread loads it as ever", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fetchMock.mockResolvedValue(new Response("", { status: 500 }));
    await preloadThreads([unread("q-1"), unread("q-2")]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(apply).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });
});
