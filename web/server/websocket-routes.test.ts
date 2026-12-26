import { describe, expect, it } from "vitest";
import { matchWebSocketRoute } from "./websocket-routes.js";

describe("websocket route matching", () => {
  it("accepts non-hex browser session ids returned by persisted session state", () => {
    // Archived/imported fixture sessions can be restored from persisted state
    // with non-UUID ids; browser history viewing should still be able to open
    // the session WebSocket and subscribe to persisted history.
    expect(matchWebSocketRoute("/ws/browser/q1603-archived-session")).toEqual({
      kind: "browser",
      sessionId: "q1603-archived-session",
      packed: false,
    });
  });

  it("keeps terminal routes constrained to UUID-like ids and no longer serves CLI sockets", () => {
    // Claude runs through the Agent SDK over stdio, so the old CLI socket route is gone.
    expect(matchWebSocketRoute("/ws/cli/q1603-archived-session")).toBeNull();
    expect(matchWebSocketRoute("/ws/terminal/q1603-archived-session")).toBeNull();
    expect(matchWebSocketRoute("/ws/cli/abc123-456")).toBeNull();
    expect(matchWebSocketRoute("/ws/terminal/abc123-456")).toEqual({
      kind: "terminal",
      terminalId: "abc123-456",
      client: "",
      from: null,
      takesOver: false,
    });
    // A page's reconnect names itself and how much output it has.
    const params = new URLSearchParams({ client: "page-1", from: "120", window: "1" });
    expect(matchWebSocketRoute("/ws/terminal/abc123-456", params)).toEqual({
      kind: "terminal",
      terminalId: "abc123-456",
      client: "page-1",
      from: 120,
      takesOver: true,
    });
  });

  it("rejects empty, nested, or slash-decoded browser ids", () => {
    expect(matchWebSocketRoute("/ws/browser/")).toBeNull();
    expect(matchWebSocketRoute("/ws/browser/a/b")).toBeNull();
    expect(matchWebSocketRoute("/ws/browser/a%2Fb")).toBeNull();
  });
});
