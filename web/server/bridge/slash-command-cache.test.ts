import { describe, expect, it, vi } from "vitest";
import { SlashCommandCache } from "./slash-command-cache.js";

// A new session shows its project's slash commands and skills before its backend reports them,
// and sessions already open on the project get them as soon as one session reports them.
describe("SlashCommandCache", () => {
  const session = (id: string, cwd: string, state: Record<string, unknown> = {}, browsers = 0) => ({
    id,
    state: { cwd, ...state } as any,
    browserSockets: { size: browsers },
  });

  it("fills empty lists from the project's cache and tells open sessions of the same project", () => {
    const cache = new SlashCommandCache();
    const source = session("a", "/repo", { slash_commands: ["/review"], skills: ["review"] });
    const open = session("b", "/repo", { skills: ["own"] }, 1);
    const other = session("c", "/elsewhere", {}, 1);
    const broadcast = vi.fn();

    cache.record(
      source,
      [
        ["a", source],
        ["b", open],
        ["c", other],
      ] as any,
      broadcast,
    );

    // Only empty lists are filled, and only the same project's sessions with a browser are told.
    expect(open.state.slash_commands).toEqual(["/review"]);
    expect(open.state.skills).toEqual(["own"]);
    expect(broadcast).toHaveBeenCalledWith(open, { slash_commands: ["/review"] });
    expect(broadcast).toHaveBeenCalledTimes(1);

    const fresh = session("d", "/repo");
    cache.prefill(fresh);
    expect(fresh.state).toMatchObject({ slash_commands: ["/review"], skills: ["review"] });
    const unknown = session("e", "/new");
    cache.prefill(unknown);
    expect(unknown.state.slash_commands).toBeUndefined();
  });
});
