import { afterEach, describe, expect, it, vi } from "vitest";
import type { AttentionListEntry } from "../shared/attention-order.js";

const apiPost = vi.fn();
vi.mock("./takode-core.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./takode-core.js")>()),
  apiPost: (...args: unknown[]) => apiPost(...args),
}));

const { formatAttentionList, handleAttention } = await import("./takode-attention.js");

afterEach(() => {
  apiPost.mockReset();
  vi.restoreAllMocks();
});

describe("takode attention list", () => {
  // Agents read the list top to bottom: each lane under its section's name, the lane's own name only
  // where the section holds more than one.
  it("names each lane under its section", () => {
    const now = Date.UTC(2026, 11, 21, 18);
    const entry = (lane: AttentionListEntry["lane"], thread: string): AttentionListEntry => ({
      lane,
      kind: "unread",
      sessionId: "leader",
      sessionNum: 7,
      sessionName: "Leader",
      thread,
      title: thread,
      ref: thread,
      since: now - 3_600_000,
    });
    // Keep going leads, whatever lane its place belongs to afterwards.
    const flow = { ...entry("read", "q-0"), flow: true };
    const text = formatAttentionList([flow, entry("blocked", "q-1"), entry("read", "q-2"), entry("fyi", "q-3")], now);
    expect(text.split("\n").filter((line) => line.endsWith(":"))).toEqual([
      "Keep going:",
      "Your turn · Blocked:",
      "To read:",
      "To read · FYI:",
    ]);
  });

  // "Waiting" counts from a thread's oldest unread result; the newest can be much more recent.
  it("says how new a To read row's newest result is when it differs from its wait", () => {
    const now = Date.UTC(2026, 11, 21, 18);
    const row = (lane: AttentionListEntry["lane"]): AttentionListEntry => ({
      lane,
      kind: "unread",
      sessionId: "leader",
      sessionNum: 7,
      sessionName: "Leader",
      thread: "q-2",
      title: "q-2",
      ref: "q-2",
      since: now - 2 * 3_600_000,
      arrivedAt: now - 10 * 60_000,
    });
    expect(formatAttentionList([row("read")], now)).toContain("waiting 2h · newest 10m ago");
    expect(formatAttentionList([row("blocked")], now)).not.toContain("newest");
  });
});

describe("takode attention later", () => {
  // A leader puts an item off for the user, quoting their words: without a time to Later, with --in
  // or --at until then. Times go to the server as written: it reads them in its own time zone.
  it("sends the ref, the user's words, the leader and the time as written", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    apiPost.mockResolvedValueOnce({ ok: true, notNowCount: 1 });
    await handleAttention("http://takode", ["later", "q-7", "--why", "not now"]);
    expect(apiPost).toHaveBeenLastCalledWith("http://takode", "/attention/later", { ref: "q-7", why: "not now" });
    expect(log).toHaveBeenLastCalledWith("q-7 is in Later until something new arrives there.");

    apiPost.mockResolvedValueOnce({ ok: true, until: Date.now() + 3_600_000, untilText: "Mon 9:00 AM" });
    await handleAttention("http://takode", ["later", "n-3", "--why", "tomorrow", "--at", "9am", "--leader", "2957"]);
    expect(apiPost).toHaveBeenLastCalledWith("http://takode", "/attention/later", {
      ref: "n-3",
      why: "tomorrow",
      leader: "2957",
      at: "9am",
    });
    expect(log).toHaveBeenLastCalledWith("n-3 is in Later until Mon 9:00 AM, then back in its place.");

    apiPost.mockResolvedValueOnce({ ok: true, until: Date.now() + 7_200_000, untilText: "Mon 3:00 PM" });
    await handleAttention("http://takode", ["later", "t-5", "--why", "after lunch", "--in", "2h"]);
    expect(apiPost.mock.lastCall![2]).toEqual({ ref: "t-5", why: "after lunch", in: "2h" });
  });

  it("refuses to put anything off without the user's words", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation(((code: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(handleAttention("http://takode", ["later", "q-7"])).rejects.toThrow("exit 1");
    expect(apiPost).not.toHaveBeenCalled();
    exit.mockRestore();
  });
});
