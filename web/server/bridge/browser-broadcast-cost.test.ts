/**
 * A change that concerns every browser is broadcast to every session, and nearly two thousand of them have no
 * browser open. Such a session must cost nothing beyond keeping the event for a browser that comes back:
 * writing a 350 KB message out for each of them held the server for seven seconds.
 */
import { describe, expect, it, vi } from "vitest";
import type { BrowserIncomingMessage } from "../session-types.js";
import { broadcastToBrowsers, type BrowserTransportSessionLike } from "./browser-transport-controller.js";

function setup(sockets: unknown[], isRecording?: (id: string) => boolean) {
  const session = {
    id: "s",
    backendType: "claude",
    browserSockets: new Set(sockets),
    messageHistory: [],
    state: {},
    nextEventSeq: 1,
    eventBuffer: [],
  } as unknown as BrowserTransportSessionLike;
  const deps = { eventBufferLimit: 10, persistSession: vi.fn(), recordOutgoingRaw: vi.fn(), isRecording };
  const written = vi.fn();
  // Counts how often the message is written out as JSON.
  const part = { toJSON: () => (written(), "part") };
  const send = (message: object, options?: { skipBuffer?: boolean }) =>
    broadcastToBrowsers(session, { ...message, part } as unknown as BrowserIncomingMessage, deps, options);
  return { session, deps, written, send };
}

describe("broadcasting to a session", () => {
  it("does not write the message out when no browser shows the session, and still keeps it for a replay", () => {
    const { session, deps, written, send } = setup([]);
    send({ type: "tree_groups_update" }, { skipBuffer: true });
    send({ type: "status_change", status: "idle" });
    expect(written).not.toHaveBeenCalled();
    expect(session.eventBuffer.map((event) => [event.seq, event.message.type])).toEqual([[2, "status_change"]]);
    expect(deps.persistSession).toHaveBeenCalledTimes(1);
  });

  it("writes it out once for the session's browsers", () => {
    const browsers = [{ send: vi.fn() }, { send: vi.fn() }];
    const { written, send } = setup(browsers);
    send({ type: "status_change", status: "idle" });
    expect(written).toHaveBeenCalledTimes(1);
    for (const browser of browsers) expect(browser.send).toHaveBeenCalledTimes(1);
  });

  it("still records what a recorded session sends without a browser", () => {
    const { deps, send } = setup([], () => true);
    send({ type: "status_change", status: "idle" });
    expect(deps.recordOutgoingRaw).toHaveBeenCalledTimes(1);
  });
});
