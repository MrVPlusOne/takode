import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { BrowserIncomingMessage } from "../session-types.js";
import { registerSessionInjectedInstructionsRoute } from "./session-injected-instructions-route.js";

function toolUse(name: string, input: Record<string, unknown>): BrowserIncomingMessage {
  return {
    type: "assistant",
    message: { id: "m", role: "assistant", content: [{ type: "tool_use", id: "t", name, input }] },
    timestamp: 1,
  } as unknown as BrowserIncomingMessage;
}

describe("GET /sessions/:id/system-prompt", () => {
  // A leader debugging a worker needs the text it started with and what it read afterwards, whichever
  // backend's tools opened it.
  it("returns the injected instructions with the skills and phase briefs the session opened", async () => {
    const api = new Hono();
    registerSessionInjectedInstructionsRoute(api, {
      resolveId: (id: string) => (id === "12" ? "s-12" : null),
      launcher: { getSession: () => ({ injectedSystemPrompt: "## Waiting" }) },
      wsBridge: {
        getSession: () => ({
          messageHistory: [
            toolUse("Skill", { skill: "quest" }),
            toolUse("Bash", { command: "cat ~/.companion/quest-journey-phases/work/assignee.md" }),
            toolUse("Read", { file_path: "/home/u/.claude/skills/memory/SKILL.md" }),
            toolUse("Skill", { skill: "quest" }),
          ],
        }),
      },
    } as never);

    expect(await (await api.request("/sessions/12/system-prompt")).json()).toEqual({
      prompt: "## Waiting",
      skills: ["quest", "memory"],
      phaseBriefs: ["~/.companion/quest-journey-phases/work/assignee.md"],
    });
    expect((await api.request("/sessions/99/system-prompt")).status).toBe(404);
  });
});
