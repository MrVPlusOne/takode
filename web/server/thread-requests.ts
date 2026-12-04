import { normalizeThreadKey } from "../shared/leader-projection.js";
import {
  leaderResponseOriginalThreadKey,
  leaderResponseOwnerThreadKey,
} from "../shared/leader-thread-response-routing.js";
import { questSources } from "./quest-source-index.js";
import type { BrowserIncomingMessage } from "./session-types.js";

/**
 * The quests a thread's requests went to: quests filed from its messages (`--source-message`) and
 * quests its messages were handed off to. A thread "started from" a quest (opened while the user
 * looked at it) has not gone there.
 */
export function questsOfThread(history: readonly BrowserIncomingMessage[], threadKey: string): string[] {
  return questsOfThreads(history, [threadKey]).get(normalizeThreadKey(threadKey)) ?? [];
}

/** `questsOfThread` for several threads in one pass over the history, keyed by normalized thread key. */
export function questsOfThreads(
  history: readonly BrowserIncomingMessage[],
  threadKeys: Iterable<string>,
): Map<string, string[]> {
  const byThread = new Map<string, Set<string>>();
  for (const threadKey of threadKeys) {
    const key = normalizeThreadKey(threadKey);
    byThread.set(key, new Set(questSources.startedIn(key)));
  }
  for (const message of history) {
    if (message.type !== "user_message") continue;
    const fields = message as Parameters<typeof leaderResponseOwnerThreadKey>[0];
    const quests = byThread.get(normalizeThreadKey(leaderResponseOriginalThreadKey(fields) ?? ""));
    if (!quests) continue;
    const owner = leaderResponseOwnerThreadKey(fields);
    if (owner && /^q-\d+$/.test(owner)) quests.add(owner);
  }
  return new Map([...byThread].map(([key, quests]) => [key, [...quests]]));
}
