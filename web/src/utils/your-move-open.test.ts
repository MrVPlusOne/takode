// @vitest-environment jsdom
/**
 * Opening a Your move mark whose result ID was too long for the tab projection: the mark carries the
 * ID's fingerprint, so the thread opens at once and jumps to the result once the server names it,
 * only if the user is still on that page.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const resolveYourMoveTarget = vi.hoisted(() => vi.fn());
vi.mock("../api/your-move.js", () => ({
  resolveYourMoveTarget,
  dismissYourMove: vi.fn(),
  snoozeYourMove: vi.fn(),
}));
const navigateToSessionMessageId = vi.hoisted(() => vi.fn());
const navigateToSessionThread = vi.hoisted(() => vi.fn());
vi.mock("./routing.js", () => ({
  navigateToSessionMessageId,
  navigateToSessionThread,
  routeSessionRefForId: () => 7,
}));

import { openYourMove } from "./your-move.js";

afterEach(() => {
  vi.clearAllMocks();
  window.location.hash = "";
});

describe("openYourMove", () => {
  it("opens the thread, then jumps to the result the server names for the fingerprint", async () => {
    resolveYourMoveTarget.mockResolvedValue("codex-agent-long");
    await openYourMove({ sessionId: "leader", threadKey: "q-1", messageIdHash: "a".repeat(32) }, []);

    expect(navigateToSessionThread).toHaveBeenCalledWith("leader", "q-1", false, 7, { preserveMainThreadRoute: true });
    expect(resolveYourMoveTarget).toHaveBeenCalledWith("leader", "q-1", "a".repeat(32));
    expect(navigateToSessionMessageId).toHaveBeenCalledWith("leader", "codex-agent-long", {
      routeSessionId: 7,
      threadKey: "q-1",
      preserveMainThreadRoute: true,
      replace: true,
    });
  });

  it("stays where the user went meanwhile, and at the thread when the mark is gone", async () => {
    let answer!: (id: string | null) => void;
    resolveYourMoveTarget.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const opening = openYourMove({ sessionId: "leader", threadKey: "q-1", messageIdHash: "b".repeat(32) }, []);
    window.location.hash = "#/session/9";
    answer("codex-agent-long");
    await opening;
    expect(navigateToSessionMessageId).not.toHaveBeenCalled();

    resolveYourMoveTarget.mockResolvedValue(null);
    await openYourMove({ sessionId: "leader", threadKey: "q-1", messageIdHash: "b".repeat(32) }, []);
    expect(navigateToSessionMessageId).not.toHaveBeenCalled();
  });
});
