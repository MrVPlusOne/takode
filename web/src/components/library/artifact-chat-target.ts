import { useSyncExternalStore } from "react";
import { useStore } from "../../store.js";
import { scopedGetItem, scopedKey, scopedSetItem } from "../../utils/scoped-storage.js";

/**
 * Who an artifact's side chat is with, as the user last chose it in its title bar: remembered per
 * artifact in this browser, like the chat's open or closed state. One entry maps artifact IDs to
 * session IDs; the least recently chosen drop out past {@link MAX_CHOICES}.
 */
const CHOICES_KEY = "cc-artifact-chat-with";
const MAX_CHOICES = 300;

let cache: { raw: string | null; choices: Map<string, string> } | null = null;
const listeners = new Set<() => void>();

/** The session the user chose for the artifact's side chat, if any. */
export function useChosenChatSession(artifactId: string): string | undefined {
  return useSyncExternalStore(subscribe, () => choices().get(artifactId));
}

/** Remembers the session the user chose for the artifact's side chat. */
export function chooseChatSession(artifactId: string, sessionId: string): void {
  const next = new Map(choices());
  next.delete(artifactId);
  next.set(artifactId, sessionId);
  while (next.size > MAX_CHOICES) next.delete(next.keys().next().value as string);
  const raw = JSON.stringify(Object.fromEntries(next));
  scopedSetItem(CHOICES_KEY, raw);
  cache = { raw, choices: next };
  notify();
}

/**
 * Moves the unsent comments on an artifact from one message box's draft to another's, so they go to
 * the session the side chat is now with. Text and images stay: they may belong to that box's own
 * conversation (a worker's side chat is its main message box). A moved comment loses the thread it
 * was tagged with, since the box it joins is the artifact's chat whatever thread its session shows.
 */
export function moveArtifactComments(artifactId: string, fromDraftKey: string, toDraftKey: string): void {
  if (fromDraftKey === toDraftKey) return;
  const state = useStore.getState();
  const from = state.composerDrafts.get(fromDraftKey);
  const moving = from?.annotations?.filter((annotation) => annotation.artifact?.id === artifactId) ?? [];
  if (!from || moving.length === 0) return;
  const to = state.composerDrafts.get(toDraftKey);
  state.setComposerDraft(fromDraftKey, {
    ...from,
    annotations: from.annotations!.filter((annotation) => !moving.includes(annotation)),
  });
  state.setComposerDraft(toDraftKey, {
    ...to,
    text: to?.text ?? "",
    images: to?.images ?? [],
    annotations: [...(to?.annotations ?? []), ...moving.map(({ threadKey: _thread, ...annotation }) => annotation)],
  });
}

/** Forgets the parsed entry, as on a fresh page load. */
export function resetChosenChatSessionsForTest(): void {
  cache = null;
}

function choices(): Map<string, string> {
  const raw = typeof localStorage === "undefined" ? null : scopedGetItem(CHOICES_KEY);
  if (!cache || cache.raw !== raw) cache = { raw, choices: parse(raw) };
  return cache.choices;
}

function parse(raw: string | null): Map<string, string> {
  if (raw === null) return new Map();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return new Map();
    return new Map(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch (error) {
    console.warn("[artifact-chat] Ignoring unreadable side chat choices:", error);
    return new Map();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify(): void {
  for (const listener of listeners) listener();
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    // A choice made in another window (the Library and an artifact's own window) shows here too.
    if (event.key === scopedKey(CHOICES_KEY) || event.key === null) notify();
  });
}
