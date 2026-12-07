import { readConversationAnnotations } from "../shared/conversation-annotations.js";
import {
  normalizeSyncedNeedsInputAnswers,
  sessionDraftKey,
  type SessionDraftChange,
  type SessionDraftWrite,
  type SessionDraftsState,
  type SyncedComposerDraft,
  type SyncedGuidedReviewDraft,
  type SyncedNeedsInputAnswers,
} from "../shared/session-drafts.js";
import {
  applySyncedGuidedReviewDraft,
  getGuidedReviewDraft,
  guidedReviewIdsForSession,
} from "./guided-review-state.js";
import { DraftWriteRejectedError, writeSessionDraft } from "./api/session-drafts.js";
import {
  composerDraftOwner,
  setLocalDraftChangeListener,
  sideComposerDraftKey,
  type LocalDraftChangeOptions,
  type LocalDraftTarget,
} from "./draft-sync-bridge.js";
import { useStore } from "./store.js";
import { traceInputEvent } from "./utils/input-trace.js";
import { scopedGetItem, scopedRemoveItem } from "./utils/scoped-storage.js";
import { toSyncedComposerDraft } from "./utils/synced-composer-draft.js";

/**
 * Shares unsent drafts (composer text and comments, the side column's message boxes, needs-input and
 * guided review answers) between the
 * user's browsers through the server, so a draft started on one device continues on
 * another and survives reloads.
 *
 * - Images are shared once uploaded; their bytes are already on the server, so only
 *   the reference travels (utils/synced-composer-draft.ts).
 * - Traffic: edits are sent after a short pause in typing (at most every
 *   DRAFT_SYNC_MAX_WAIT_MS while typing continues), clears at once, and everything
 *   pending is flushed when the page is hidden.
 * - Concurrent edits: the write the server receives last wins, per draft. A tab never
 *   lets another browser's change overwrite its own unsent edit; it sends its edit,
 *   and adopts the other change only if the server ordered that one after its own.
 */
export const DRAFT_SYNC_DELAY_MS = 400;
export const DRAFT_SYNC_MAX_WAIT_MS = 1500;
const DRAFT_SYNC_RETRY_MS = 5000;
/** A `serverValue` no draft serializes to: what the server holds is not known. */
const UNKNOWN_SERVER_VALUE = "";

type DraftValue = SyncedComposerDraft | SyncedNeedsInputAnswers | SyncedGuidedReviewDraft | null;

interface DraftSlot {
  target: LocalDraftTarget;
  /** JSON of the value the server is known to hold ("null" when it holds none). */
  serverValue: string;
  /** Highest server revision this tab has seen for the draft. */
  revision: number;
  timer: ReturnType<typeof setTimeout> | null;
  firstQueuedAt: number | null;
  inFlight: boolean;
  resendAfterFlight: boolean;
  /** Another browser's change that arrived while this tab had its own edit pending. */
  deferred: SessionDraftChange | null;
}

const clientId = createClientId();
const slots = new Map<string, Map<string, DraftSlot>>();

export function getDraftSyncClientId(): string {
  return clientId;
}

function createClientId(): string {
  const random = globalThis.crypto?.randomUUID?.();
  return random ?? `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function slotFor(sessionId: string, target: LocalDraftTarget): DraftSlot {
  let sessionSlots = slots.get(sessionId);
  if (!sessionSlots) {
    sessionSlots = new Map();
    slots.set(sessionId, sessionSlots);
  }
  const key = sessionDraftKey(target);
  let slot = sessionSlots.get(key);
  if (!slot) {
    slot = {
      target,
      serverValue: "null",
      revision: 0,
      timer: null,
      firstQueuedAt: null,
      inFlight: false,
      resendAfterFlight: false,
      deferred: null,
    };
    sessionSlots.set(key, slot);
  }
  return slot;
}

function isPending(slot: DraftSlot): boolean {
  return slot.timer !== null || slot.inFlight;
}

function localValue(sessionId: string, target: LocalDraftTarget): DraftValue {
  const state = useStore.getState();
  if (target.kind === "composer") return toSyncedComposerDraft(state.composerDrafts.get(sessionId));
  if (target.kind === "side-composer") {
    return toSyncedComposerDraft(state.composerDrafts.get(sideComposerDraftKey(sessionId, target.place)));
  }
  if (target.kind === "guided-review") return getGuidedReviewDraft(target.reviewId);
  return normalizeSyncedNeedsInputAnswers(state.needsInputDrafts.get(sessionId)?.get(target.notificationId) ?? null);
}

function serialize(value: DraftValue): string {
  return JSON.stringify(value ?? null);
}

function handleLocalDraftChange(sessionId: string, target: LocalDraftTarget, options?: LocalDraftChangeOptions): void {
  const slot = slotFor(sessionId, target);
  // What the server holds is treated as unknown, so even a clear goes out; a snapshot arriving
  // meanwhile is older than this write and is not adopted.
  if (options?.replace) slot.serverValue = UNKNOWN_SERVER_VALUE;
  const value = serialize(localValue(sessionId, target));
  if (!isPending(slot) && value === slot.serverValue) return;
  if (value === "null") {
    sendDraft(sessionId, slot);
    return;
  }
  if (slot.inFlight) {
    slot.resendAfterFlight = true;
    return;
  }
  const now = Date.now();
  slot.firstQueuedAt ??= now;
  const delay = Math.min(DRAFT_SYNC_DELAY_MS, Math.max(0, slot.firstQueuedAt + DRAFT_SYNC_MAX_WAIT_MS - now));
  if (slot.timer) clearTimeout(slot.timer);
  slot.timer = setTimeout(() => sendDraft(sessionId, slot), delay);
}

function sendDraft(sessionId: string, slot: DraftSlot, options: { keepalive?: boolean } = {}): void {
  if (slot.timer) clearTimeout(slot.timer);
  slot.timer = null;
  slot.firstQueuedAt = null;
  if (slot.inFlight) {
    slot.resendAfterFlight = true;
    return;
  }
  const value = localValue(sessionId, slot.target);
  const sent = serialize(value);
  if (sent === slot.serverValue) {
    afterSettled(sessionId, slot);
    return;
  }
  const write = writeOf(slot.target, value);
  slot.inFlight = true;
  slot.resendAfterFlight = false;
  writeSessionDraft(sessionId, { clientId, write }, options)
    .then((change) => {
      slot.inFlight = false;
      slot.serverValue = sent;
      slot.revision = Math.max(slot.revision, change.revision);
      afterSettled(sessionId, slot);
    })
    .catch((error: unknown) => {
      slot.inFlight = false;
      if (error instanceof DraftWriteRejectedError) {
        // The server refused this draft for good (resolved prompt, unknown session,
        // oversized text); stop retrying and keep the local copy.
        console.warn("[takode] Draft was not saved:", error.message);
        slot.serverValue = sent;
        afterSettled(sessionId, slot);
        return;
      }
      slot.timer = setTimeout(() => sendDraft(sessionId, slot), DRAFT_SYNC_RETRY_MS);
    });
}

function writeOf(target: LocalDraftTarget, value: DraftValue): SessionDraftWrite {
  switch (target.kind) {
    case "composer":
      return { kind: "composer", draft: value as SyncedComposerDraft | null };
    case "side-composer":
      return { kind: "side-composer", place: target.place, draft: value as SyncedComposerDraft | null };
    case "guided-review":
      return { kind: "guided-review", reviewId: target.reviewId, draft: value as SyncedGuidedReviewDraft | null };
    case "needs-input":
      return {
        kind: "needs-input",
        notificationId: target.notificationId,
        answers: value as SyncedNeedsInputAnswers | null,
      };
  }
}

/** After a write settles: send newer local edits, or adopt a later change from another browser. */
function afterSettled(sessionId: string, slot: DraftSlot): void {
  const localChanged = serialize(localValue(sessionId, slot.target)) !== slot.serverValue;
  if (slot.resendAfterFlight || localChanged) {
    slot.deferred = null;
    handleLocalDraftChange(sessionId, slot.target);
    return;
  }
  const deferred = slot.deferred;
  slot.deferred = null;
  if (deferred && deferred.revision > slot.revision) applyChange(sessionId, slot, deferred);
}

function changeValue(change: SessionDraftChange): DraftValue {
  return change.kind === "needs-input" ? change.answers : change.draft;
}

function applyChange(sessionId: string, slot: DraftSlot, change: SessionDraftChange): void {
  const value = changeValue(change);
  const state = useStore.getState();
  if (change.kind === "composer" || change.kind === "side-composer") {
    const draftKey = change.kind === "composer" ? sessionId : sideComposerDraftKey(sessionId, change.place);
    traceInputEvent({
      type: "draft-sync",
      detail: draftKey,
      before: state.composerDrafts.get(draftKey)?.text.length ?? 0,
      after: change.draft?.text.length ?? 0,
    });
  }
  if (change.kind === "composer") state.applySyncedComposerDraft(sessionId, value as SyncedComposerDraft | null);
  else if (change.kind === "side-composer") {
    state.applySyncedComposerDraft(sideComposerDraftKey(sessionId, change.place), change.draft);
  } else if (change.kind === "guided-review") applySyncedGuidedReviewDraft(sessionId, change.reviewId, change.draft);
  else state.applySyncedNeedsInputDraft(sessionId, change.notificationId, value as SyncedNeedsInputAnswers | null);
  slot.serverValue = serialize(value);
  slot.revision = Math.max(slot.revision, change.revision);
}

function targetOf(change: SessionDraftChange): LocalDraftTarget {
  if (change.kind === "composer") return { kind: "composer" };
  if (change.kind === "side-composer") return { kind: "side-composer", place: change.place };
  if (change.kind === "guided-review") return { kind: "guided-review", reviewId: change.reviewId };
  return { kind: "needs-input", notificationId: change.notificationId };
}

/** Applies another browser's draft change broadcast by the server. */
export function applyRemoteDraftChange(sessionId: string, change: SessionDraftChange): void {
  const slot = slotFor(sessionId, targetOf(change));
  if (change.clientId === clientId) {
    // Our own write's echo; the write's acknowledgement already updated this slot.
    return;
  }
  if (change.revision <= slot.revision) return;
  if (isPending(slot)) {
    if (!slot.deferred || slot.deferred.revision < change.revision) slot.deferred = change;
    return;
  }
  applyChange(sessionId, slot, change);
}

/**
 * Replaces this tab's drafts for a session with the server's, except drafts this tab
 * is still sending. Runs on every subscribe (state_snapshot).
 */
export function applySessionDraftsSnapshot(sessionId: string, drafts: SessionDraftsState | undefined): void {
  const changes = new Map<string, SessionDraftChange>();
  const revision = drafts?.revision ?? 0;
  const remember = (change: SessionDraftChange) => changes.set(sessionDraftKey(change), change);
  remember({ kind: "composer", draft: drafts?.composer?.draft ?? null, ...meta(drafts?.composer, revision) });
  for (const [notificationId, entry] of Object.entries(drafts?.needsInput ?? {})) {
    remember({ kind: "needs-input", notificationId, answers: entry.answers, ...meta(entry, revision) });
  }
  for (const [reviewId, entry] of Object.entries(drafts?.guidedReviews ?? {})) {
    remember({ kind: "guided-review", reviewId, draft: entry.draft, ...meta(entry, revision) });
  }
  for (const [place, entry] of Object.entries(drafts?.sideComposers ?? {})) {
    remember({ kind: "side-composer", place, draft: entry.draft, ...meta(entry, revision) });
  }
  // Local side drafts the server no longer holds were sent or cleared elsewhere.
  for (const key of useStore.getState().composerDrafts.keys()) {
    const owner = composerDraftOwner(key);
    if (owner.sessionId !== sessionId || owner.target.kind !== "side-composer") continue;
    const change: SessionDraftChange = {
      kind: "side-composer",
      place: owner.target.place,
      draft: null,
      ...meta(undefined, revision),
    };
    if (!changes.has(sessionDraftKey(change))) remember(change);
  }
  // Local review answers the server no longer holds were cleared elsewhere.
  for (const reviewId of guidedReviewIdsForSession(sessionId)) {
    const change: SessionDraftChange = { kind: "guided-review", reviewId, draft: null, ...meta(undefined, revision) };
    if (!changes.has(sessionDraftKey(change))) remember(change);
  }
  // Local needs-input drafts the server no longer holds were cleared or resolved elsewhere.
  for (const notificationId of useStore.getState().needsInputDrafts.get(sessionId)?.keys() ?? []) {
    const change: SessionDraftChange = {
      kind: "needs-input",
      notificationId,
      answers: null,
      ...meta(undefined, revision),
    };
    if (!changes.has(sessionDraftKey(change))) remember(change);
  }
  for (const change of changes.values()) {
    const slot = slotFor(sessionId, targetOf(change));
    // Older than what this tab already saw (a fetched snapshot racing a live change).
    if (change.revision < slot.revision) continue;
    if (isPending(slot)) {
      if (change.revision > slot.revision && (!slot.deferred || slot.deferred.revision < change.revision)) {
        slot.deferred = change;
      }
      continue;
    }
    if (serialize(localValue(sessionId, slot.target)) === serialize(changeValue(change))) {
      slot.serverValue = serialize(changeValue(change));
      slot.revision = Math.max(slot.revision, change.revision);
      continue;
    }
    applyChange(sessionId, slot, change);
  }
  adoptLegacyReportCommentDraft(sessionId);
}

function meta(entry: { revision: number; clientId: string; updatedAt: number } | undefined, revision: number) {
  return entry ?? { revision, clientId: "", updatedAt: 0 };
}

/** Sends every pending draft now; used when the page is hidden or closed. */
export function flushPendingDrafts(options: { keepalive?: boolean } = {}): void {
  for (const [sessionId, sessionSlots] of slots) {
    for (const slot of sessionSlots.values()) if (slot.timer) sendDraft(sessionId, slot, options);
  }
}

/**
 * One-time move of report comments that the previous build saved in this browser's
 * storage: they become this session's composer draft, which now syncs.
 */
function adoptLegacyReportCommentDraft(sessionId: string): void {
  const key = `report-comment-draft:${sessionId}`;
  let stored: string | null;
  try {
    stored = scopedGetItem(key);
  } catch {
    return;
  }
  if (!stored) return;
  try {
    const state = useStore.getState();
    const current = state.composerDrafts.get(sessionId);
    const parsed = JSON.parse(stored) as { text?: unknown; annotations?: unknown };
    const annotations = readConversationAnnotations(parsed.annotations);
    if (!current?.text && !current?.annotations?.length && typeof parsed.text === "string") {
      if (annotations.some((annotation) => annotation.reportSource)) {
        state.setComposerDraft(sessionId, {
          text: parsed.text,
          images: current?.images ?? [],
          annotations,
        });
      }
    }
    scopedRemoveItem(key);
  } catch (error) {
    console.warn("[takode] Could not restore saved report comments; the saved copy was kept.", error);
  }
}

export function resetDraftSyncForTests(): void {
  for (const sessionSlots of slots.values()) {
    for (const slot of sessionSlots.values()) if (slot.timer) clearTimeout(slot.timer);
  }
  slots.clear();
}

setLocalDraftChangeListener(handleLocalDraftChange);

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => flushPendingDrafts({ keepalive: true }));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushPendingDrafts({ keepalive: true });
  });
}
