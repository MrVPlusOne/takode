import { updateThreadMonitoring } from "../api/thread-monitoring.js";
import { cancelThreadReminder, setThreadReminder } from "../api/thread-reminders.js";
import { api } from "../api.js";
import type { ContextMenuItem } from "../components/ContextMenu.js";
import { placeMenuItems } from "../components/AttentionAssistantParts.js";
import type { AssistantPlace } from "./assistant-attention.js";
import { NEEDS_INPUT_SNOOZE_PRESETS } from "../components/NeedsInputSnoozeControl.js";
import { itemRemindPresets } from "../components/RemindLaterChoices.js";
import { applyServerNotification } from "../notification-status.js";
import { useStore } from "../store.js";
import type { SessionNotification } from "../types.js";
import { parseQuestIdsFromReviewSummary } from "./attention-records.js";
import { proceedPlanNote } from "./proceed-plan.js";
import type { NextAttentionItem } from "./next-attention.js";
import { resolveNotificationOwnerThreadKey } from "./notification-thread.js";
import { ALL_THREADS_KEY, MAIN_THREAD_KEY, normalizeThreadKey } from "./thread-projection.js";
import {
  absoluteUrlForHash,
  navigateToSession,
  openQuestOverlayRouteAware,
  routeSessionRefForId,
  sessionThreadHash,
} from "./routing.js";
import { canOpenInSide, openConversationInSide, openQuestInSide } from "./side-column.js";
import { writeClipboardText } from "./copy-utils.js";
import { yourMoveMenuItems } from "./your-move.js";

function logFailure(action: string) {
  return (error: unknown) => console.error(`[attention-menu] ${action} failed:`, error);
}

/**
 * Context-menu actions for an unresolved needs-input prompt: Mute or Unmute,
 * and Remind me later (presets) or Cancel snooze. Answering stays on the row.
 */
export function needsInputMenuItems(sessionId: string, notification: SessionNotification): ContextMenuItem[] {
  if (notification.category !== "needs-input" || notification.done) return [];
  const apply = (request: Promise<{ notification: SessionNotification }>, action: string) =>
    request.then((result) => applyServerNotification(sessionId, result.notification)).catch(logFailure(action));
  // A question with a default may go ahead even while set aside: the user can always hold it.
  const plan = proceedPlanNote(notification);
  const hold: ContextMenuItem[] = plan
    ? [
        {
          label: notification.proceededAt !== undefined ? "Stop and wait" : "Wait for me",
          onClick: () => apply(api.holdNotificationProceed(sessionId, notification.id), "Wait for me"),
        },
      ]
    : [];
  if (notification.snoozedUntil !== undefined) {
    return [
      ...hold,
      {
        label: "Cancel snooze",
        onClick: () => apply(api.setNotificationMuted(sessionId, notification.id, false), "Cancel snooze"),
      },
    ];
  }
  return [
    ...hold,
    notification.muted
      ? { label: "Unmute", onClick: () => apply(api.setNotificationMuted(sessionId, notification.id, false), "Unmute") }
      : { label: "Mute", onClick: () => apply(api.setNotificationMuted(sessionId, notification.id, true), "Mute") },
    {
      label: "Remind me later",
      onClick: () => {},
      children: itemRemindPresets().map((preset) => ({
        label: preset.label,
        onClick: () => apply(api.snoozeNotification(sessionId, notification.id, preset.durationMs), "Snooze"),
      })),
    },
  ];
}

/**
 * The actions an attention list offers for one item, by kind: prompt actions,
 * Acknowledge, Remind me later and Stop tracking for Notify Me results, and Remind me later and
 * Mark as read for unread results. Opening stays on the row's Go to.
 */
export function attentionItemMenuItems(item: NextAttentionItem): ContextMenuItem[] {
  if (item.kind === "needs-input") return needsInputMenuItems(item.sessionId, item.entry.notification);
  if (item.kind === "your-move") return yourMoveMenuItems(item.sessionId, item.mark.threadKey);
  if (item.kind === "unread" && item.remindAt !== undefined && item.threadKey) {
    return threadReminderMenuItems(item.sessionId, item.threadKey);
  }
  const items: ContextMenuItem[] = [];
  if (item.kind === "notify-me") {
    const { threadKey, pending } = item.entry;
    if (pending) {
      items.push({
        label: "Acknowledge",
        onClick: () =>
          void updateThreadMonitoring(item.sessionId, threadKey, "acknowledge", pending.id).catch(
            logFailure("Acknowledge"),
          ),
      });
      // It comes back as a reminder at the same message; acknowledged until then.
      items.push({
        label: "Remind me later",
        onClick: () => {},
        children: itemRemindPresets().map((preset) => ({
          label: preset.label,
          onClick: () =>
            void setThreadReminder(
              item.sessionId,
              normalizeThreadKey(threadKey),
              preset.durationMs,
              pending.messageId || undefined,
            )
              .then(() => updateThreadMonitoring(item.sessionId, threadKey, "acknowledge", pending.id))
              .catch(logFailure("Remind me later")),
        })),
      });
    }
    items.push({
      label: "Stop tracking",
      onClick: () =>
        void updateThreadMonitoring(item.sessionId, threadKey, "untrack").catch(logFailure("Stop tracking")),
    });
  } else {
    // One unread answer comes back later where it is; it counts as read until then.
    const { notification } = item;
    if (notification && item.threadKey) {
      const { sessionId, threadKey } = item;
      items.push({
        label: "Remind me later",
        onClick: () => {},
        children: itemRemindPresets().map((preset) => ({
          label: preset.label,
          onClick: () =>
            void remindMessageLater(sessionId, threadKey, notification, preset.durationMs).catch(
              logFailure("Remind me later"),
            ),
        })),
      });
    }
    items.push({
      label: "Mark as read",
      onClick: () =>
        void (
          notification
            ? api.markNotificationDone(item.sessionId, notification.id, true)
            : item.threadKey === null
              ? api.markSessionRead(item.sessionId)
              : markThreadRead(item.sessionId, item.threadKey)
        ).catch(logFailure("Mark as read")),
    });
  }
  return items;
}

/**
 * Actions for one place of new answers in the attention list: Remind me later (it comes back at
 * its first unread, and everything in it counts as read until then) and Mark as read.
 */
export function attentionPlaceMenuItems(
  items: readonly NextAttentionItem[],
  first: NextAttentionItem,
): ContextMenuItem[] {
  const notifications = items.flatMap((item) =>
    item.kind === "unread" && item.notification ? [item.notification] : [],
  );
  const markAllRead = () =>
    Promise.all(
      items.map((item) =>
        item.kind === "unread" && item.notification
          ? api.markNotificationDone(item.sessionId, item.notification.id, true)
          : item.threadKey === null
            ? api.markSessionRead(item.sessionId)
            : markThreadRead(item.sessionId, item.threadKey),
      ),
    );
  const menu: ContextMenuItem[] = [];
  if (first.kind === "unread" && first.notification && first.threadKey) {
    const { sessionId, threadKey, notification } = first;
    menu.push({
      label: "Remind me later",
      onClick: () => {},
      children: itemRemindPresets().map((preset) => ({
        label: preset.label,
        onClick: () =>
          void remindMessageLater(sessionId, threadKey, notification, preset.durationMs)
            .then(markAllRead)
            .catch(logFailure("Remind me later")),
      })),
    });
  }
  menu.push({
    label: notifications.length > 1 ? "Mark all as read" : "Mark as read",
    onClick: () => void markAllRead().catch(logFailure("Mark as read")),
  });
  return menu;
}

/**
 * Read a thread's Ready results without opening it: mark done the same review
 * notifications that viewing the thread clears. Loads the session's
 * notifications first when this browser has not seen them.
 */
export async function markThreadRead(sessionId: string, threadKey: string): Promise<void> {
  const target = normalizeThreadKey(threadKey);
  const notifications =
    useStore.getState().sessionNotifications.get(sessionId) ?? (await api.getSessionNotifications(sessionId));
  const reviews = notifications.filter((notification) => {
    if (notification.category !== "review" || notification.done) return false;
    const quests = parseQuestIdsFromReviewSummary(notification.summary).map(normalizeThreadKey);
    return quests.length > 1 ? quests.includes(target) : resolveNotificationOwnerThreadKey(notification) === target;
  });
  await Promise.all(reviews.map((notification) => api.markNotificationDone(sessionId, notification.id, true)));
}

/** A thread's newest read result: the one "Mark as unread" brings back. */
export function latestReadThreadResult(
  notifications: readonly SessionNotification[] | undefined,
  threadKey: string,
): SessionNotification | undefined {
  const target = normalizeThreadKey(threadKey);
  return (notifications ?? [])
    .filter(
      (notification) =>
        notification.category === "review" &&
        notification.done &&
        resolveNotificationOwnerThreadKey(notification) === target,
    )
    .sort((a, b) => b.timestamp - a.timestamp)[0];
}

/** Brings a thread's newest read result back as unread, as a session's "Mark as unread" does for the session. */
export async function markThreadUnread(sessionId: string, threadKey: string): Promise<void> {
  const notifications =
    useStore.getState().sessionNotifications.get(sessionId) ?? (await api.getSessionNotifications(sessionId));
  const latest = latestReadThreadResult(notifications, threadKey);
  if (latest) await api.markNotificationDone(sessionId, latest.id, false);
}

/**
 * Remind the user about a thread later: it counts as read now and comes back as unread,
 * with a phone alert, when the time comes. `messageId` is the message it was set from.
 */
export async function remindThreadLater(
  sessionId: string,
  threadKey: string,
  durationMs: number,
  messageId?: string,
): Promise<void> {
  const target = normalizeThreadKey(threadKey);
  await setThreadReminder(sessionId, target, durationMs, messageId);
  await markThreadRead(sessionId, target);
}

/**
 * Remind the user about one unread message later: its thread comes back with a reminder that
 * opens at the message, and this message counts as read until then (other unread in the thread
 * stay unread).
 */
export async function remindMessageLater(
  sessionId: string,
  threadKey: string,
  notification: SessionNotification,
  durationMs: number,
): Promise<void> {
  await setThreadReminder(sessionId, normalizeThreadKey(threadKey), durationMs, notification.messageId ?? undefined);
  await api.markNotificationDone(sessionId, notification.id, true);
}

/**
 * Menu items for a thread's pending reminder: "Change reminder" with the snooze presets,
 * and "Cancel reminder". The full picker is in the thread's Notify menu.
 */
export function threadReminderMenuItems(sessionId: string, threadKey: string): ContextMenuItem[] {
  const presets: ContextMenuItem[] = NEEDS_INPUT_SNOOZE_PRESETS.map((preset) => ({
    label: preset.label,
    onClick: () => void remindThreadLater(sessionId, threadKey, preset.durationMs).catch(logFailure("Remind me later")),
  }));
  return [
    { label: "Change reminder", onClick: () => {}, children: presets },
    {
      label: "Cancel reminder",
      onClick: () => void cancelThreadReminder(sessionId, threadKey).catch(logFailure("Cancel reminder")),
    },
  ];
}

/**
 * Actions for one of a leader's threads in its status row (a quest's or another thread): open it in
 * the side column (where there is one) or, for a quest, its worker's session; bring it back later as
 * a reminder; copy a link to it. Tapping the row already opens the thread. `onLeave` runs after an
 * opening, so a list holding the row can close.
 */
export function threadMenuItems(input: {
  leaderId: string;
  threadKey: string;
  workerId?: string;
  workerNum?: number;
  /** Adds "Open quest" (its details) for a quest's thread. */
  questId?: string;
  /** Adds "Mark as read" for a thread with unread results, else "Mark as unread" for one that has read ones. */
  read?: { unread: boolean; canMarkUnread: boolean };
  onLeave?: () => void;
}): ContextMenuItem[] {
  const { leaderId, threadKey, workerId, workerNum, questId, read, onLeave } = input;
  const items: ContextMenuItem[] = [];
  if (canOpenInSide()) {
    items.push({
      label: "Open in side column",
      onClick: () => {
        if (!openConversationInSide(leaderId, threadKey) && /^q-\d+$/.test(threadKey)) openQuestInSide(threadKey);
        onLeave?.();
      },
    });
  }
  if (questId) {
    items.push({
      label: "Open quest",
      onClick: () => {
        openQuestOverlayRouteAware(questId);
        onLeave?.();
      },
    });
  }
  if (workerId) {
    items.push({
      label: workerNum != null ? `Open worker #${workerNum}` : "Open worker",
      onClick: () => {
        navigateToSession(workerId);
        onLeave?.();
      },
    });
  }
  if (read?.unread) {
    items.push({
      label: "Mark as read",
      onClick: () => void markThreadRead(leaderId, threadKey).catch(logFailure("Mark as read")),
    });
  } else if (read?.canMarkUnread) {
    items.push({
      label: "Mark as unread",
      onClick: () => void markThreadUnread(leaderId, threadKey).catch(logFailure("Mark as unread")),
    });
  }
  items.push(
    {
      label: "Remind me later",
      onClick: () => {},
      children: itemRemindPresets().map((preset) => ({
        label: preset.label,
        onClick: () =>
          void remindThreadLater(leaderId, threadKey, preset.durationMs).catch(logFailure("Remind me later")),
      })),
    },
    copyThreadLinkItem(leaderId, threadKey),
  );
  return items;
}

/**
 * A row's actions in a list of a leader's threads (the Threads view, a leader's Home): open it (also
 * in the side column), its quest and worker, mark it read or unread, remind me later, copy link. The
 * leader log only opens and marks Main's results read.
 */
export function threadListRowMenuItems(input: {
  leaderId: string;
  threadKey: string;
  questId?: string;
  unread: boolean;
  open: () => void;
  /** In the assistant order: the thread's place in the attention list, whose Not now or Bring back comes first. */
  place?: AssistantPlace;
}): ContextMenuItem[] {
  const { leaderId, threadKey, questId, unread, open, place } = input;
  const items: ContextMenuItem[] = [...placeMenuItems(place), { label: "Open", onClick: open }];
  if (normalizeThreadKey(threadKey) === ALL_THREADS_KEY) {
    if (unread) {
      items.push({
        label: "Mark as read",
        onClick: () => void markThreadRead(leaderId, MAIN_THREAD_KEY).catch(logFailure("Mark as read")),
      });
    }
    return items;
  }
  const state = useStore.getState();
  const boardRow = questId
    ? state.sessionBoards.get(leaderId)?.find((candidate) => normalizeThreadKey(candidate.questId) === questId)
    : undefined;
  items.push(
    ...threadMenuItems({
      leaderId,
      threadKey,
      ...(questId ? { questId } : {}),
      ...(boardRow?.worker ? { workerId: boardRow.worker, workerNum: boardRow.workerNum } : {}),
      read: {
        unread,
        canMarkUnread: !!latestReadThreadResult(state.sessionNotifications.get(leaderId), threadKey),
      },
    }),
  );
  return items;
}

function copyThreadLinkItem(leaderId: string, threadKey: string): ContextMenuItem {
  return {
    label: "Copy link",
    onClick: () => {
      const ref = routeSessionRefForId(leaderId, useStore.getState().sdkSessions);
      void writeClipboardText(absoluteUrlForHash(sessionThreadHash(ref, threadKey))).catch(logFailure("Copy link"));
    },
  };
}
