import type { AssistantStatus } from "../../shared/assistant-status.js";
import { assistantApi } from "../api/assistant.js";
import { useStore } from "../store.js";
import { isDesktopShellLayout } from "../utils/layout.js";
import { navigateToSession } from "../utils/routing.js";
import { openSecondaryPage } from "../utils/secondary-view.js";
import { ASSISTANT_SETTINGS_ID, requestSettingsFocus } from "../utils/settings-focus.js";
import { ContextMenu } from "./ContextMenu.js";

/** The state the assistant's place names, in plain words for someone who never saw it. */
export interface AssistantTrouble {
  label: "Paused" | "Not updating";
  /** What it means for the user, and what ends it. */
  meaning: string;
}

/** Why the Threads list isn't being kept up; undefined while the assistant works as it should. */
export function assistantTrouble(status: AssistantStatus | undefined, now = Date.now()): AssistantTrouble | undefined {
  if (status?.paused) {
    return {
      label: "Paused",
      meaning: "Paused: your Threads list isn't being kept up. Resume updates in its menu to catch up.",
    };
  }
  if (!status?.failing) return undefined;
  const { retryAt, started } = status.failing;
  const next =
    retryAt > now
      ? `tries again at ${new Date(retryAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`
      : "is trying again now";
  return {
    label: "Not updating",
    meaning: `${started ? "The assistant's last turn failed" : "The assistant could not start"}, so your Threads list isn't being kept up. Takode ${next}; this clears once it works.`,
  };
}

export const ASSISTANT_MEANING = "Keeps your Threads list in order across leaders";

/**
 * The assistant's own menu, from its place in the sessions panel and from its title over its
 * conversation. There is always one assistant, so nothing here archives, deletes or herds it. It
 * opens with what the assistant is for, or why it isn't keeping the list up, since a phone has no
 * hover to say so.
 */
export function AssistantMenu({
  sessionId,
  x,
  y,
  onClose,
  onOpen,
}: {
  /** Its session; undefined before it has started. */
  sessionId: string | undefined;
  x: number;
  y: number;
  onClose: () => void;
  /** Opens its conversation; left out where that is already on screen. */
  onOpen?: () => void;
}) {
  const status = useStore((s) => s.assistantStatus);
  const paused = status?.paused === true;

  async function setPaused(next: boolean) {
    try {
      await assistantApi.setPaused(next);
      // Said by the server; its broadcast reaches only browsers with a conversation open.
      useStore.setState({ assistantStatus: await assistantApi.status() });
    } catch (error) {
      window.alert(error instanceof Error ? error.message : String(error));
    }
  }

  async function startFresh() {
    // Read before the old session goes away, which may move the view elsewhere.
    const wasOpen = !!sessionId && useStore.getState().currentSessionId === sessionId;
    try {
      const { sessionId: next } = await assistantApi.startFresh();
      if (wasOpen && next) navigateToSession(next);
    } catch (error) {
      window.alert(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <ContextMenu
      x={x}
      y={y}
      onClose={onClose}
      widthClassName="w-60 max-w-[calc(100vw-1rem)]"
      itemClassName="whitespace-normal break-words leading-snug"
      items={[
        {
          label: assistantTrouble(status)?.meaning ?? `${ASSISTANT_MEANING}.`,
          onClick: () => {},
          note: true,
          testId: "assistant-menu-note",
        },
        ...(onOpen
          ? [
              {
                label: "Open conversation",
                onClick: onOpen,
                testId: "assistant-menu-open",
              },
            ]
          : []),
        {
          label: paused ? "Resume updates" : "Pause updates",
          onClick: () => void setPaused(!paused),
          testId: "assistant-menu-pause",
        },
        {
          label: "Start fresh",
          onClick: () => void startFresh(),
          testId: "assistant-menu-fresh",
          confirm: {
            title: "Start the assistant fresh?",
            description:
              "Only its conversation is replaced: a new one starts, and this one moves to the archive. It keeps your instructions, and your Threads list keeps its order, names and notes.",
            confirmLabel: "Start fresh",
          },
        },
        {
          label: "Assistant settings",
          onClick: () => {
            requestSettingsFocus(ASSISTANT_SETTINGS_ID);
            openSecondaryPage("settings");
            // On phones the panel would cover the page.
            const { zoomLevel, setSidebarOpen } = useStore.getState();
            if (!isDesktopShellLayout(zoomLevel ?? 1)) setSidebarOpen(false);
          },
          testId: "assistant-menu-settings",
        },
      ]}
    />
  );
}
