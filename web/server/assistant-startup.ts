import { homedir } from "node:os";
import { join } from "node:path";
import type { CliLauncher } from "./cli-launcher.js";
import type { WsBridge } from "./ws-bridge.js";
import { listQuests } from "./quest-store.js";
import { addSessionSaveListener } from "./artifact-library.js";
import { archiveLibrarySession, createLibrarySession } from "./library-session-creator.js";
import { setAssistantService } from "./routes/assistant.js";
import { setLeaderQuestionListener, setLeaderUnreadResultListener } from "./bridge/session-notification-controller.js";
import { reconsiderHeldResults, startResultAlertHold } from "./bridge/result-alert-hold.js";
import {
  AssistantService,
  type AssistantBackend,
  type AssistantLeaderInfo,
  type AssistantSessionLike,
} from "./assistant-service.js";
import { AssistantStore } from "./assistant-store.js";
import { setAssistantHooks } from "./assistant-registry.js";
import { getPauseState } from "./session-pause.js";
import { getSettings, type AssistantBackendSetting } from "./settings-manager.js";
import type { TopicService } from "./topic-service.js";
import { ASSISTANT_MESSAGE_SOURCE } from "../shared/assistant-source.js";

/**
 * Starts the assistant: loads its state beside the Library's topics (carrying over what the
 * leaders' retired Scribes left the first time), wires the events it hears about, and archives any
 * Scribe still running. Its session starts with the first message it gets.
 */
export async function startAssistant(input: {
  serverId: string;
  wsBridge: WsBridge;
  launcher: CliLauncher;
  topics: TopicService;
  sessionName: (sessionId: string) => string | undefined;
}): Promise<AssistantService> {
  const { wsBridge, launcher, topics } = input;
  const leaderInfo = (sessionId: string): AssistantLeaderInfo | undefined => {
    const info = launcher.getSession(sessionId);
    if (!info) return undefined;
    return {
      sessionId,
      sessionNum: launcher.getSessionNum(sessionId) ?? null,
      name: input.sessionName(sessionId) || sessionId.slice(0, 8),
      isOrchestrator: info.isOrchestrator === true,
      archived: info.archived === true,
    };
  };
  const store = new AssistantStore(join(homedir(), ".companion", "library", input.serverId));
  await store.load(() => (topics.store.loaded ? topics.store.scribeCarryOver() : {}));
  await store.flush();
  const service = new AssistantService(store, topics.store, {
    getSession: (sessionId) => wsBridge.getSession(sessionId) as AssistantSessionLike | undefined,
    getLeaderInfo: leaderInfo,
    listLeaders: () =>
      launcher
        .listSessions()
        .filter((session) => session.isOrchestrator)
        .flatMap((session) => leaderInfo(session.sessionId) ?? []),
    sessionNum: (sessionId) => launcher.getSessionNum(sessionId) ?? null,
    listQuests,
    inject: (sessionId, text) => {
      const result = wsBridge.injectUserMessage(sessionId, text, { ...ASSISTANT_MESSAGE_SOURCE });
      return result !== "no_session" && result !== "dropped";
    },
    createAssistant: async (backend) => {
      const { sessionId } = await createLibrarySession(
        {
          backend,
          cwd: homedir(),
          // Full access without prompts: nobody watches the assistant's routine turns.
          ...(backend === "codex"
            ? { permissionMode: "codex-full-access", askPermission: false, codexReasoningEffort: "low" }
            : { permissionMode: "bypassPermissions", claudeReasoningEffort: "low" }),
          noAutoName: true,
          fixedName: "Assistant",
        },
        { assistant: true },
      );
      return sessionId;
    },
    assistantBackend: () => {
      const setting = getSettings().assistantBackend;
      return {
        backend: assistantBackendFor(setting, launcher.listSessions()),
        chosen: setting === "claude" || setting === "codex",
      };
    },
    backendOf: (sessionId) => assistantBackendOf(launcher.getSession(sessionId)?.backendType),
    archive: (sessionId) => archiveLibrarySession(sessionId),
    isAlive: (sessionId) => {
      const info = launcher.getSession(sessionId);
      return !!info && !info.archived;
    },
    isBusy: (sessionId) => wsBridge.getSession(sessionId)?.isGenerating === true,
    isRunning: (sessionId) => {
      const state = launcher.getSession(sessionId)?.state;
      return state === "connected" || state === "running";
    },
    relaunch: (sessionId) => launcher.relaunch(sessionId),
    notifyLeader: (leaderId, text) => {
      wsBridge.injectUserMessage(leaderId, text, { ...ASSISTANT_MESSAGE_SOURCE });
    },
    isHeld: (sessionId) => !!getPauseState(wsBridge.getSession(sessionId)),
    release: (sessionId) => wsBridge.unpauseSession(sessionId),
    broadcastChanged: () =>
      wsBridge.broadcastGlobal({
        type: "assistant_status",
        status: service.status(),
      }),
    assistantOrder: () => getSettings().assistantOrderEnabled === true,
  });
  setAssistantHooks({
    isAssistant: (sessionId) => launcher.getSession(sessionId)?.assistant === true,
    userInstructions: () => ({
      general: store.instructions()?.text,
      leaders: store.allLeaderInstructions().flatMap(({ leaderId, text }) => {
        const leader = leaderInfo(leaderId);
        return leader?.sessionNum != null && !leader.archived ? [{ leaderNum: leader.sessionNum, text }] : [];
      }),
    }),
    turnEnded: (sessionId, outcome) => {
      service.turnEnded(sessionId, outcome).catch((error) => console.error("[assistant] Turn end:", error));
    },
  });
  setAssistantService(service);
  // Every new unread result in a leader's thread: the assistant writes its line and labels it.
  setLeaderUnreadResultListener((result) => service.resultArrived(result));
  // Every new question a leader asks the user: the assistant labels it for the attention list.
  setLeaderQuestionListener((leaderId) => service.labelNow(leaderId));
  // With the assistant order on, a new result sounds once the assistant has labelled it, and not for FYI.
  startResultAlertHold(() => getSettings().assistantOrderEnabled === true);
  addSessionSaveListener(reconsiderHeldResults);
  addSessionSaveListener((sessionId) => service.sessionSaved(sessionId));
  return service;
}

/**
 * The backend the assistant runs on: the one Settings name, else (`auto`) the one most active
 * leaders run on, so a user with only Codex set up gets a Codex assistant; Claude on a tie or with
 * no leaders.
 */
export function assistantBackendFor(
  setting: AssistantBackendSetting | undefined,
  sessions: ReadonlyArray<{ isOrchestrator?: boolean; archived?: boolean; backendType?: string }>,
): AssistantBackend {
  if (setting === "claude" || setting === "codex") return setting;
  const leaders = sessions.filter((session) => session.isOrchestrator && !session.archived);
  const codex = leaders.filter((session) => assistantBackendOf(session.backendType) === "codex").length;
  const claude = leaders.filter((session) => assistantBackendOf(session.backendType) === "claude").length;
  return codex > claude ? "codex" : "claude";
}

/** The assistant backend a session's backend is; none for one the assistant can't run on (Antigravity). */
function assistantBackendOf(backendType: string | undefined): AssistantBackend | undefined {
  if (backendType === "codex") return "codex";
  return backendType === "claude-sdk" || backendType === "claude" ? "claude" : undefined;
}

/**
 * Archives the leaders' Scribes still running: the assistant replaced them (Dec 2026). Their
 * conversations stay in the archive; what they left for the Threads list was carried over. So does
 * an assistant session other than the current one (`assistantId`), left by a crash while it was being
 * replaced: the sessions panel shows only one assistant.
 */
export async function retireScribes(launcher: CliLauncher, assistantId?: string): Promise<void> {
  for (const session of launcher.listSessions()) {
    const stray = session.assistant && session.sessionId !== assistantId;
    if ((!session.scribeFor && !stray) || session.archived) continue;
    await archiveLibrarySession(session.sessionId).catch((error) =>
      console.error(`[assistant] Could not archive the retired session ${session.sessionId}:`, error),
    );
  }
}
