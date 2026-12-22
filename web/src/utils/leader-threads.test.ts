// @vitest-environment jsdom
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../api.js", () => ({ api: {} }));

import { threadApi } from "../api/threads.js";
import { loadLeaderNamesOnce, resetLeaderThreadsForTest, useThreadKeyNamer } from "./leader-threads.js";

/**
 * Names shown outside a leader's tab bar (the attention list, a message's thread label) come from
 * the leader's threads, loaded once. A Library topic's old conversation shares the `topic:` key
 * form and has no name here.
 */
afterEach(() => {
  resetLeaderThreadsForTest();
  vi.restoreAllMocks();
});

describe("leader threads", () => {
  it("names a thread key from the leader's threads, loaded once, and nothing else", async () => {
    const threads = vi.spyOn(threadApi, "threads").mockResolvedValue({
      threads: [
        { id: "aa11", key: "topic:aa11", name: "Composer sits low", leaderId: "l1", createdAt: 1, activityAt: 1 },
      ],
    });
    loadLeaderNamesOnce("l1");
    loadLeaderNamesOnce("l1");
    expect(threads).toHaveBeenCalledTimes(1);
    const namer = renderHook(() => useThreadKeyNamer());
    await waitFor(() => expect(namer.result.current("l1", "topic:AA11")).toBe("Composer sits low"));
    expect(namer.result.current("l1", "topic:bb22")).toBeUndefined();
    expect(namer.result.current("l1", "q-12")).toBeUndefined();
  });
});
