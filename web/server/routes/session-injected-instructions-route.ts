import type { Hono } from "hono";
import type { BrowserIncomingMessage } from "../session-types.js";
import {
  isLeaderSkillPreloadSourceId,
  LEADER_SKILL_PRELOAD_SOURCE_ID_PREFIX,
} from "../../shared/injected-event-message.js";
import { skillsLoadedByToolUse } from "../skill-change-notice.js";
import { getQuestJourneyPhaseDisplayRoot } from "../quest-journey-phases.js";
import type { RouteContext } from "./context.js";

const PHASE_BRIEF_PATTERN = /quest-journey-phases\/([a-z0-9-]+\/[a-z]+\.md)/g;

/**
 * What Takode told a session: its injected instructions as its process started with them, and the
 * skills and phase briefs it opened since. Session Info shows the first; a leader finding out why a
 * worker did something odd needs both (`takode info <session> --instructions`).
 */
export function registerSessionInjectedInstructionsRoute(
  api: Hono,
  { resolveId, launcher, wsBridge }: Pick<RouteContext, "resolveId" | "launcher" | "wsBridge">,
): void {
  api.get("/sessions/:id/system-prompt", (c) => {
    const id = resolveId(c.req.param("id"));
    const session = id ? launcher.getSession(id) : undefined;
    if (!id || !session) return c.json({ error: "Session not found" }, 404);
    return c.json({
      prompt: session.injectedSystemPrompt ?? null,
      ...instructionsOpenedIn(wsBridge.getSession(id)?.messageHistory ?? []),
    });
  });
}

export function instructionsOpenedIn(history: readonly BrowserIncomingMessage[]): {
  skills: string[];
  phaseBriefs: string[];
} {
  const skills = new Set<string>();
  const phaseBriefs = new Set<string>();
  for (const entry of history) {
    if (entry.type === "user_message") {
      const source = entry.agentSource?.sessionId;
      if (isLeaderSkillPreloadSourceId(source)) skills.add(source!.slice(LEADER_SKILL_PRELOAD_SOURCE_ID_PREFIX.length));
      continue;
    }
    if (entry.type !== "assistant" || !Array.isArray(entry.message.content)) continue;
    for (const block of entry.message.content) {
      if (block.type !== "tool_use") continue;
      for (const name of skillsLoadedByToolUse(block.name, block.input)) skills.add(name);
      for (const field of [block.input?.file_path, block.input?.command]) {
        if (typeof field !== "string") continue;
        for (const match of field.matchAll(PHASE_BRIEF_PATTERN))
          phaseBriefs.add(`${getQuestJourneyPhaseDisplayRoot()}/${match[1]}`);
      }
    }
  }
  return { skills: [...skills], phaseBriefs: [...phaseBriefs] };
}
