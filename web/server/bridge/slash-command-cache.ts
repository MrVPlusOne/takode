import type { SessionState } from "../session-types.js";

/** What a project's sessions can suggest in the composer before their backend reports it. */
interface ProjectSuggestions {
  slash_commands: string[];
  skills: string[];
  skill_metadata: NonNullable<SessionState["skill_metadata"]>;
  apps: NonNullable<SessionState["apps"]>;
}

interface SuggestionSession {
  id: string;
  state: SessionState;
  browserSockets: { size: number };
}

/**
 * Per-project cache of slash commands, skills and apps, so a new session shows them before its
 * backend sends them (Claude's system/init only arrives after the first user message). Keyed by
 * the session's repo root, or its folder outside a repository.
 */
export class SlashCommandCache {
  private readonly byProject = new Map<string, ProjectSuggestions>();

  /** Fill a session's empty suggestion lists from its project's cache. */
  prefill(session: SuggestionSession): void {
    const cached = this.byProject.get(projectKeyOf(session));
    if (!cached) return;
    if (!session.state.slash_commands?.length) session.state.slash_commands = cached.slash_commands;
    if (!session.state.skills?.length) session.state.skills = cached.skills;
    if (!session.state.skill_metadata?.length) session.state.skill_metadata = cached.skill_metadata;
    if (!session.state.apps?.length) session.state.apps = cached.apps;
  }

  /**
   * Remember what `source` now suggests for its project, and give it to the project's other
   * sessions that still have none, telling their connected browsers at once.
   */
  record(
    source: SuggestionSession,
    sessions: Iterable<[string, SuggestionSession]>,
    broadcast: (session: SuggestionSession, update: Partial<SessionState>) => void,
  ): void {
    const projectKey = projectKeyOf(source);
    if (!projectKey) return;
    const cached: ProjectSuggestions = {
      slash_commands: source.state.slash_commands ?? [],
      skills: source.state.skills ?? [],
      skill_metadata: source.state.skill_metadata ?? [],
      apps: source.state.apps ?? [],
    };
    this.byProject.set(projectKey, cached);
    for (const [id, session] of sessions) {
      if (id === source.id || projectKeyOf(session) !== projectKey) continue;
      const update: Partial<SessionState> = {};
      for (const key of ["slash_commands", "skills", "skill_metadata", "apps"] as const) {
        if (session.state[key]?.length || !cached[key].length) continue;
        (session.state as unknown as Record<string, unknown>)[key] = cached[key];
        (update as Record<string, unknown>)[key] = cached[key];
      }
      if (Object.keys(update).length > 0 && session.browserSockets.size > 0) broadcast(session, update);
    }
  }
}

function projectKeyOf(session: SuggestionSession): string {
  return session.state.repo_root || session.state.cwd;
}
