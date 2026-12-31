import { readConversationAnnotations, type ConversationAnnotation } from "./conversation-annotations.js";
import type { GuidedReviewHome } from "./guided-review.js";
import { UPLOAD_ID_PATTERN } from "./uploads.js";

/**
 * Unsent drafts the server keeps per session so every browser of the user shares
 * them: the message box (composer) and partly answered needs-input prompts.
 *
 * Writes follow "last write the server receives wins", per draft. The server
 * numbers every write with a per-session revision; browsers use it to tell which
 * of two competing writes is newer and to ignore echoes of their own writes.
 */

/** The composer fields that sync. Images sync once uploaded; uploads in progress stay in their tab. */
export interface SyncedComposerDraft {
  text: string;
  annotations?: ConversationAnnotation[];
  images?: SyncedDraftImage[];
  files?: DraftFile[];
}

/**
 * A file other than a picture attached to a draft (a video). It syncs from the moment it is attached,
 * so the draft still names it after a reload cut its upload short: attached again, the upload goes on.
 */
export interface DraftFile {
  /** Its upload's ID (`shared/uploads.ts`). */
  id: string;
  name: string;
  size: number;
  /** The server has all of it. */
  uploaded?: boolean;
}

/**
 * A message sent while its files were still uploading. The server keeps it and sends it to the agent
 * once it has every file, so the user can go on writing or close the page's thread meanwhile.
 */
export interface WaitingMessage {
  /** The message's `client_msg_id`. */
  id: string;
  draft: SyncedComposerDraft & { files: DraftFile[] };
  /** How many bytes of each file the server has, by file ID. */
  received: Record<string, number>;
  createdAt: number;
  threadKey?: string;
  questId?: string;
  replyContext?: import("./reply-context.js").ReplyContext;
  vscodeSelection?: import("../server/session-types.js").VsCodeSelectionMetadata;
  /** The composer it was sent from, when not the session's main one: Cancel puts it back there. */
  draftKey?: string;
}

/** The server's reference to an uploaded image, as returned by image preparation. */
export interface SyncedDraftImageRef {
  imageId: string;
  media_type: string;
  optimized?: boolean;
  sourceName?: string;
}

/**
 * An image attached to the draft and already uploaded to the server. `path` is
 * where the agent reads it; the server derives it from the image reference and
 * never takes it from a browser.
 */
export interface SyncedDraftImage {
  imageRef: SyncedDraftImageRef;
  name: string;
  path: string;
}

/**
 * A guided review's answers by stop index (the text of each answer field), the message about the
 * whole review, and when they were sent. Once sent, the server keeps the entry and refuses further
 * changes, so every browser shows the review as answered and none can send it again.
 */
export interface SyncedGuidedReviewDraft {
  answers: Record<string, string>;
  /** The user's message about the review as a whole, such as what should happen next. */
  message?: string;
  /** Comments on lines of a stop's code, in the order they were made. */
  lineComments?: GuidedReviewLineComment[];
  sentAt?: number;
}

/**
 * A comment on a range of lines in the code a guided review shows. A range can mix lines the
 * change kept or added with lines it removed, which have no number in the file after the change,
 * so it keeps the new-file numbers of the first and the old-file numbers of the second.
 */
export interface GuidedReviewLineComment {
  id: string;
  /** The stop (index in the map's stops) whose code the lines were selected in. */
  stop: number;
  /** Repository-relative path of the file, as the stop's code reference names it. */
  path: string;
  /** First and last new-file line number of the commented lines that exist after the change. */
  lines?: [number, number];
  /** First and last old-file line number of the commented lines the change removed. */
  removedLines?: [number, number];
  /** The commented lines as shown, each starting with its diff marker (`+`, `-` or a space). */
  code: string;
  comment: string;
}

/** Answers per question key for one unsubmitted needs-input prompt. */
export type SyncedNeedsInputAnswers = Record<string, string>;

interface DraftEntryMeta {
  /** Per-session server write number; higher is newer. */
  revision: number;
  /** Browser tab that wrote it. */
  clientId: string;
  updatedAt: number;
}

export interface SyncedComposerDraftEntry extends DraftEntryMeta {
  draft: SyncedComposerDraft;
}

export interface SyncedNeedsInputDraftEntry extends DraftEntryMeta {
  answers: SyncedNeedsInputAnswers;
}

export interface SyncedGuidedReviewDraftEntry extends DraftEntryMeta {
  draft: SyncedGuidedReviewDraft;
}

export interface SessionDraftsState {
  /** Latest write revision for this session, kept even after drafts are cleared. */
  revision: number;
  composer?: SyncedComposerDraftEntry;
  /**
   * The message boxes of a leader's side column and Home, by place: the thread a side conversation
   * shows, or a box that starts a thread (see SIDE_DRAFT_PLACE_PATTERN). At most
   * MAX_SIDE_COMPOSER_DRAFTS, newest kept.
   */
  sideComposers?: Record<string, SyncedComposerDraftEntry>;
  needsInput?: Record<string, SyncedNeedsInputDraftEntry>;
  /** Guided review answers by review ID, including sent ones. */
  guidedReviews?: Record<string, SyncedGuidedReviewDraftEntry>;
  /**
   * Where the answers of reviews this session published are kept and sent, once a review was
   * shared into another session or thread. Written by the server when it shares a review.
   */
  guidedReviewHomes?: Record<string, GuidedReviewHome>;
  /** Finished voice transcriptions no browser has put into its draft yet, by request ID. */
  voiceResults?: Record<string, import("./voice-results.js").PendingVoiceResult>;
  /** Messages sent before their files were uploaded, oldest first. */
  waitingMessages?: WaitingMessage[];
}

/** One browser write. A null value clears that draft. */
export type SessionDraftWrite =
  | { kind: "composer"; draft: SyncedComposerDraft | null }
  | { kind: "side-composer"; place: string; draft: SyncedComposerDraft | null }
  | { kind: "needs-input"; notificationId: string; answers: SyncedNeedsInputAnswers | null }
  | { kind: "guided-review"; reviewId: string; draft: SyncedGuidedReviewDraft | null };

export interface SessionDraftWriteRequest {
  clientId: string;
  write: SessionDraftWrite;
}

/** An applied write, as acknowledged to its writer and broadcast to the session's browsers. */
export type SessionDraftChange = SessionDraftWrite & DraftEntryMeta;

export const MAX_COMPOSER_DRAFT_TEXT_CHARS = 200_000;
export const MAX_COMPOSER_DRAFT_IMAGES = 20;
export const MAX_NEEDS_INPUT_DRAFT_QUESTIONS = 50;
export const MAX_NEEDS_INPUT_DRAFT_ANSWER_CHARS = 20_000;
const MAX_CLIENT_ID_CHARS = 100;
const MAX_GUIDED_REVIEW_ANSWERS = 60;
const MAX_GUIDED_REVIEW_LINE_COMMENTS = 200;
const REVIEW_ID_PATTERN = /^[A-Za-z0-9-]{1,100}$/;
export const MAX_SIDE_COMPOSER_DRAFTS = 30;
/**
 * A side message box's place: Main, a quest or topic thread, or a box whose thread is not started
 * yet: `new` (the side chat), `home` (the leader's Home) or `artifact:<id>` (a Library artifact's
 * chat). Browsers drop a local draft whose place the server does not hold on the next subscribe, so
 * a box whose place is refused here loses its draft on every reconnect.
 */
const SIDE_DRAFT_PLACE_PATTERN = /^(new|home|main|q-\d{1,9}|topic:[a-z0-9-]{1,64}|artifact:[a-z0-9-]{1,64})$/;

/** Identifies a draft within a session, for per-draft bookkeeping. */
export function sessionDraftKey(
  write: Pick<SessionDraftWrite, "kind"> & { notificationId?: string; reviewId?: string; place?: string },
): string {
  if (write.kind === "composer") return "composer";
  if (write.kind === "side-composer") return `side-composer:${write.place}`;
  if (write.kind === "guided-review") return `guided-review:${write.reviewId}`;
  return `needs-input:${write.notificationId}`;
}

/** Empty answers and messages are dropped; a draft with nothing left that was never sent is stored as cleared. */
export function normalizeSyncedGuidedReviewDraft(
  draft: SyncedGuidedReviewDraft | null,
): SyncedGuidedReviewDraft | null {
  if (!draft) return null;
  const answers = Object.fromEntries(Object.entries(draft.answers).filter(([, value]) => value.trim() !== ""));
  const message = draft.message?.trim() ? draft.message : undefined;
  const lineComments = draft.lineComments?.length ? draft.lineComments : undefined;
  if (!Object.keys(answers).length && message === undefined && !lineComments && draft.sentAt === undefined) return null;
  return {
    answers,
    ...(message !== undefined ? { message } : {}),
    ...(lineComments ? { lineComments } : {}),
    ...(draft.sentAt !== undefined ? { sentAt: draft.sentAt } : {}),
  };
}

function readGuidedReviewLineComments(value: unknown): GuidedReviewLineComment[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_GUIDED_REVIEW_LINE_COMMENTS)
    throw new Error("draft.lineComments must be a list of at most 200 comments.");
  const isRange = (range: unknown) =>
    Array.isArray(range) &&
    range.length === 2 &&
    range.every((line) => Number.isSafeInteger(line) && line > 0) &&
    range[0] <= range[1];
  return value.map((entry) => {
    if (
      !isRecord(entry) ||
      typeof entry.id !== "string" ||
      !entry.id ||
      entry.id.length > 100 ||
      !Number.isSafeInteger(entry.stop) ||
      (entry.stop as number) < 0 ||
      typeof entry.path !== "string" ||
      !entry.path ||
      entry.path.length > 1000 ||
      (entry.lines === undefined && entry.removedLines === undefined) ||
      (entry.lines !== undefined && !isRange(entry.lines)) ||
      (entry.removedLines !== undefined && !isRange(entry.removedLines)) ||
      typeof entry.code !== "string" ||
      entry.code.length > MAX_NEEDS_INPUT_DRAFT_ANSWER_CHARS ||
      typeof entry.comment !== "string" ||
      !entry.comment.trim() ||
      entry.comment.length > MAX_NEEDS_INPUT_DRAFT_ANSWER_CHARS
    )
      throw new Error("Each line comment needs an ID, its stop, file and lines, the code, and a comment.");
    return {
      id: entry.id,
      stop: entry.stop as number,
      path: entry.path,
      ...(entry.lines ? { lines: entry.lines as [number, number] } : {}),
      ...(entry.removedLines ? { removedLines: entry.removedLines as [number, number] } : {}),
      code: entry.code,
      comment: entry.comment,
    };
  });
}

function readGuidedReviewDraft(value: unknown): SyncedGuidedReviewDraft {
  if (!isRecord(value) || !isRecord(value.answers)) throw new Error("draft.answers must be an object.");
  const entries = Object.entries(value.answers);
  if (entries.length > MAX_GUIDED_REVIEW_ANSWERS) throw new Error("Too many answers.");
  for (const [key, answer] of entries) {
    if (!/^\d{1,3}$/.test(key) || typeof answer !== "string") throw new Error("Each answer must be a string.");
    if (answer.length > MAX_NEEDS_INPUT_DRAFT_ANSWER_CHARS) throw new Error("An answer is too long.");
  }
  if (
    value.message !== undefined &&
    (typeof value.message !== "string" || value.message.length > MAX_NEEDS_INPUT_DRAFT_ANSWER_CHARS)
  ) {
    throw new Error("draft.message must be a string of at most 20,000 characters.");
  }
  if (value.sentAt !== undefined && (typeof value.sentAt !== "number" || !Number.isFinite(value.sentAt))) {
    throw new Error("draft.sentAt must be a time.");
  }
  const lineComments = readGuidedReviewLineComments(value.lineComments);
  return {
    answers: value.answers as Record<string, string>,
    ...(value.message !== undefined ? { message: value.message as string } : {}),
    ...(lineComments ? { lineComments } : {}),
    ...(value.sentAt !== undefined ? { sentAt: value.sentAt as number } : {}),
  };
}

/** Empty drafts are stored as cleared, so "nothing typed" never lingers as a draft. */
export function normalizeSyncedComposerDraft(draft: SyncedComposerDraft | null): SyncedComposerDraft | null {
  if (!draft) return null;
  const annotations = draft.annotations?.length ? draft.annotations : undefined;
  const images = draft.images?.length ? draft.images : undefined;
  const files = draft.files?.length ? draft.files : undefined;
  if (!draft.text && !annotations && !images && !files) return null;
  return {
    text: draft.text,
    ...(annotations ? { annotations } : {}),
    ...(images ? { images } : {}),
    ...(files ? { files } : {}),
  };
}

const MAX_DRAFT_FILES = 50;

/** Validates draft file references; throws on malformed ones. */
export function readDraftFiles(value: unknown): DraftFile[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_DRAFT_FILES) throw new Error("draft.files must be a short list.");
  return value.map((file) => {
    if (
      !isRecord(file) ||
      typeof file.id !== "string" ||
      !UPLOAD_ID_PATTERN.test(file.id) ||
      typeof file.name !== "string" ||
      file.name.length > 500 ||
      !Number.isSafeInteger(file.size) ||
      (file.size as number) < 0
    )
      throw new Error("Each draft file needs an upload ID, a name and a size.");
    return {
      id: file.id,
      name: file.name,
      size: file.size as number,
      ...(file.uploaded === true ? { uploaded: true } : {}),
    };
  });
}

const IMAGE_ID_PATTERN = /^[0-9]+-[0-9]+-[0-9a-f]+$/;
/** Whether a value sent by a browser has the shape of the server's uploaded image IDs, so it is safe in a file path. */
export function isUploadedImageId(value: unknown): value is string {
  return typeof value === "string" && IMAGE_ID_PATTERN.test(value);
}
const IMAGE_MEDIA_TYPE_PATTERN = /^image\/[a-z0-9.+-]+$/i;

/**
 * Validates draft image references; throws on malformed ones. The image ID shape is
 * checked strictly because the server builds the agent-visible file path from it.
 */
export function readSyncedDraftImages(value: unknown): SyncedDraftImage[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("draft.images must be an array.");
  if (value.length > MAX_COMPOSER_DRAFT_IMAGES) throw new Error("Too many draft images.");
  return value.map((image) => {
    if (!isRecord(image) || !isRecord(image.imageRef)) throw new Error("Each draft image needs an imageRef.");
    const ref = image.imageRef;
    if (!isUploadedImageId(ref.imageId)) {
      throw new Error("Invalid draft image ID.");
    }
    if (typeof ref.media_type !== "string" || !IMAGE_MEDIA_TYPE_PATTERN.test(ref.media_type)) {
      throw new Error("Invalid draft image media type.");
    }
    if (typeof image.name !== "string" || image.name.length > 500) throw new Error("Invalid draft image name.");
    return {
      imageRef: {
        imageId: ref.imageId,
        media_type: ref.media_type,
        ...(ref.optimized === true ? { optimized: true } : {}),
        ...(typeof ref.sourceName === "string" ? { sourceName: ref.sourceName.slice(0, 500) } : {}),
      },
      name: image.name,
      path: typeof image.path === "string" ? image.path : "",
    };
  });
}

export function normalizeSyncedNeedsInputAnswers(
  answers: SyncedNeedsInputAnswers | null,
): SyncedNeedsInputAnswers | null {
  if (!answers) return null;
  const kept = Object.entries(answers).filter(([, value]) => value !== "");
  return kept.length > 0 ? Object.fromEntries(kept) : null;
}

/** Validates an untrusted write request; returns an error message when it is malformed or too large. */
export function readSessionDraftWriteRequest(value: unknown): SessionDraftWriteRequest | { error: string } {
  if (!isRecord(value)) return { error: "Request body must be an object." };
  const { clientId, write } = value;
  if (typeof clientId !== "string" || !clientId || clientId.length > MAX_CLIENT_ID_CHARS) {
    return { error: "clientId must be a short non-empty string." };
  }
  if (!isRecord(write)) return { error: "write must be an object." };
  if (write.kind === "composer") {
    const draft = readComposerDraftWrite(write.draft);
    return "error" in draft ? draft : { clientId, write: { kind: "composer", draft: draft.value } };
  }
  if (write.kind === "side-composer") {
    const { place } = write;
    if (typeof place !== "string" || !SIDE_DRAFT_PLACE_PATTERN.test(place)) return { error: "place is required." };
    const draft = readComposerDraftWrite(write.draft);
    return "error" in draft ? draft : { clientId, write: { kind: "side-composer", place, draft: draft.value } };
  }
  if (write.kind === "needs-input") {
    const { notificationId, answers } = write;
    if (typeof notificationId !== "string" || !notificationId) return { error: "notificationId is required." };
    if (answers === null) return { clientId, write: { kind: "needs-input", notificationId, answers: null } };
    if (!isRecord(answers)) return { error: "answers must be an object." };
    const entries = Object.entries(answers);
    if (entries.length > MAX_NEEDS_INPUT_DRAFT_QUESTIONS) return { error: "Too many answers." };
    for (const [, answer] of entries) {
      if (typeof answer !== "string") return { error: "Each answer must be a string." };
      if (answer.length > MAX_NEEDS_INPUT_DRAFT_ANSWER_CHARS) return { error: "An answer is too long." };
    }
    return {
      clientId,
      write: {
        kind: "needs-input",
        notificationId,
        answers: normalizeSyncedNeedsInputAnswers(answers as SyncedNeedsInputAnswers),
      },
    };
  }
  if (write.kind === "guided-review") {
    const { reviewId } = write;
    if (typeof reviewId !== "string" || !REVIEW_ID_PATTERN.test(reviewId)) return { error: "reviewId is required." };
    if (write.draft === null) return { clientId, write: { kind: "guided-review", reviewId, draft: null } };
    try {
      return {
        clientId,
        write: {
          kind: "guided-review",
          reviewId,
          draft: normalizeSyncedGuidedReviewDraft(readGuidedReviewDraft(write.draft)),
        },
      };
    } catch (error) {
      return { error: error instanceof Error ? error.message : "Invalid review answers." };
    }
  }
  return { error: "write.kind must be composer, side-composer, needs-input or guided-review." };
}

/** An untrusted composer draft, or what is wrong with it. An empty one reads as null. */
export function readComposerDraftWrite(draft: unknown): { value: SyncedComposerDraft | null } | { error: string } {
  if (draft === null) return { value: null };
  if (!isRecord(draft) || typeof draft.text !== "string") return { error: "draft.text must be a string." };
  if (draft.text.length > MAX_COMPOSER_DRAFT_TEXT_CHARS) return { error: "Draft text is too long." };
  try {
    return {
      value: normalizeSyncedComposerDraft({
        text: draft.text,
        annotations: readConversationAnnotations(draft.annotations),
        images: readSyncedDraftImages(draft.images),
        files: readDraftFiles(draft.files),
      }),
    };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Invalid draft." };
  }
}

/** Reads persisted drafts defensively; malformed parts are dropped. */
export function readSessionDraftsState(value: unknown): SessionDraftsState | undefined {
  if (!isRecord(value) || typeof value.revision !== "number") return undefined;
  const state: SessionDraftsState = { revision: value.revision };
  const composer = readComposerDraftEntry(value.composer);
  if (composer) state.composer = composer;
  if (isRecord(value.sideComposers)) {
    const sideComposers: Record<string, SyncedComposerDraftEntry> = {};
    for (const [place, entry] of Object.entries(value.sideComposers)) {
      const read = SIDE_DRAFT_PLACE_PATTERN.test(place) ? readComposerDraftEntry(entry) : undefined;
      if (read) sideComposers[place] = read;
    }
    if (Object.keys(sideComposers).length > 0) state.sideComposers = sideComposers;
  }
  if (isRecord(value.needsInput)) {
    const needsInput: Record<string, SyncedNeedsInputDraftEntry> = {};
    for (const [notificationId, entry] of Object.entries(value.needsInput)) {
      if (!isRecord(entry) || !isEntryMeta(entry) || !isRecord(entry.answers)) continue;
      const answers = normalizeSyncedNeedsInputAnswers(
        Object.fromEntries(
          Object.entries(entry.answers).filter((pair): pair is [string, string] => typeof pair[1] === "string"),
        ),
      );
      if (answers) needsInput[notificationId] = { ...entryMeta(entry), answers };
    }
    if (Object.keys(needsInput).length > 0) state.needsInput = needsInput;
  }
  if (isRecord(value.guidedReviews)) {
    const guidedReviews: Record<string, SyncedGuidedReviewDraftEntry> = {};
    for (const [reviewId, entry] of Object.entries(value.guidedReviews)) {
      if (!isRecord(entry) || !isEntryMeta(entry)) continue;
      try {
        const draft = normalizeSyncedGuidedReviewDraft(readGuidedReviewDraft(entry.draft));
        if (draft) guidedReviews[reviewId] = { ...entryMeta(entry), draft };
      } catch {
        // An unreadable entry is dropped; the others are kept.
      }
    }
    if (Object.keys(guidedReviews).length > 0) state.guidedReviews = guidedReviews;
  }
  if (isRecord(value.guidedReviewHomes)) {
    const homes: Record<string, GuidedReviewHome> = {};
    for (const [reviewId, home] of Object.entries(value.guidedReviewHomes)) {
      if (!isRecord(home) || typeof home.sessionId !== "string" || typeof home.threadKey !== "string") continue;
      homes[reviewId] = {
        sessionId: home.sessionId,
        threadKey: home.threadKey,
        ...(typeof home.questId === "string" ? { questId: home.questId } : {}),
      };
    }
    if (Object.keys(homes).length > 0) state.guidedReviewHomes = homes;
  }
  // Written by the server from a validated draft.
  if (Array.isArray(value.waitingMessages)) state.waitingMessages = value.waitingMessages as WaitingMessage[];
  return state;
}

/** A saved message box draft, or undefined when it is malformed (unreadable annotations or images). */
function readComposerDraftEntry(value: unknown): SyncedComposerDraftEntry | undefined {
  if (!isRecord(value) || !isEntryMeta(value) || !isRecord(value.draft) || typeof value.draft.text !== "string") {
    return undefined;
  }
  const read = readComposerDraftWrite(value.draft);
  return "value" in read && read.value ? { ...entryMeta(value), draft: read.value } : undefined;
}

function isEntryMeta(value: Record<string, unknown>): boolean {
  return (
    typeof value.revision === "number" && typeof value.clientId === "string" && typeof value.updatedAt === "number"
  );
}

function entryMeta(value: Record<string, unknown>): DraftEntryMeta {
  return {
    revision: value.revision as number,
    clientId: value.clientId as string,
    updatedAt: value.updatedAt as number,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
