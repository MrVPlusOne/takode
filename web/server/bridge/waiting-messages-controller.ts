import { readComposerDraftWrite, type DraftFile, type WaitingMessage } from "../../shared/session-drafts.js";
import { formatReplyContentForAssistant } from "../../shared/reply-context.js";
import { formatFileSize, type StoredUpload } from "../../shared/uploads.js";
import { deriveAttachmentPaths, formatAttachmentPathAnnotation } from "../attachment-paths.js";
import type { BrowserIncomingMessage, BrowserOutgoingMessage } from "../session-types.js";
import type { UploadStore } from "../upload-store.js";
import type { DraftSession } from "./session-drafts-controller.js";

type UserMessage = Extract<BrowserOutgoingMessage, { type: "user_message" }>;

export interface WaitingMessageDeps<S extends DraftSession = DraftSession> {
  uploads: Pick<UploadStore, "get" | "setSession">;
  broadcastToBrowsers: (session: S, message: BrowserIncomingMessage) => void;
  persistSession: (session: S) => void;
  /** Sends the message on as if the user had just sent it from a composer. */
  deliver: (session: S, message: UserMessage) => Promise<void>;
  /** This machine's name, when the session runs on another one and has to copy the files over. */
  copyFrom: (session: S) => string | null;
  now?: () => number;
}

/** Reads a message a browser sends with files; throws on a malformed one. */
export function readWaitingMessage(id: string, value: unknown, now: number): WaitingMessage {
  const body = (value ?? {}) as Record<string, unknown>;
  const read = readComposerDraftWrite(body.draft);
  if ("error" in read) throw new Error(read.error);
  if (!read.value?.files?.length) throw new Error("The message has no files.");
  const text = (key: "threadKey" | "questId" | "draftKey") =>
    typeof body[key] === "string" ? { [key]: body[key] as string } : {};
  return {
    id,
    draft: { ...read.value, files: read.value.files },
    received: {},
    createdAt: now,
    ...text("threadKey"),
    ...text("questId"),
    ...text("draftKey"),
    ...(body.replyContext ? { replyContext: body.replyContext as WaitingMessage["replyContext"] } : {}),
    ...(body.vscodeSelection ? { vscodeSelection: body.vscodeSelection as WaitingMessage["vscodeSelection"] } : {}),
  };
}

/**
 * Takes a message with files: sends it right away when the server has all of them, and otherwise
 * keeps it until it does. Sent again under the same ID (the answer got lost, or a file was picked
 * again), it replaces the kept one.
 */
export async function acceptWaitingMessage<S extends DraftSession>(
  session: S,
  message: WaitingMessage,
  deps: WaitingMessageDeps<S>,
): Promise<{ sent: boolean }> {
  const kept = session.drafts?.waitingMessages ?? [];
  const known = kept.find(({ id }) => id === message.id);
  const accepted = known ? { ...message, createdAt: known.createdAt } : message;
  setWaiting(session, known ? kept.map((item) => (item === known ? accepted : item)) : [...kept, accepted], deps);
  await updateWaitingMessages(session, deps);
  return { sent: !session.drafts?.waitingMessages?.some(({ id }) => id === message.id) };
}

/** Brings the kept messages up to date with their uploads, and sends each that now has all its files. */
export async function updateWaitingMessages<S extends DraftSession>(
  session: S,
  deps: WaitingMessageDeps<S>,
): Promise<void> {
  for (const { id } of session.drafts?.waitingMessages ?? []) {
    const stored = new Map<string, StoredUpload>();
    const files = find(session, id)?.draft.files ?? [];
    for (const file of files) {
      const upload = await deps.uploads.get(file.id);
      if (upload && upload.sessionId !== session.id) await deps.uploads.setSession(file.id, session.id);
      if (upload) stored.set(file.id, upload);
    }
    // Cancelled, or sent by another part arriving, while the uploads were read.
    const message = find(session, id);
    if (!message) continue;
    if (message.draft.files.every((file) => stored.get(file.id)?.finished)) {
      setWaiting(
        session,
        session.drafts!.waitingMessages!.filter((item) => item.id !== id),
        deps,
      );
      const uploads = message.draft.files.map((file) => stored.get(file.id)!);
      await deps.deliver(session, userMessage(session.id, message, uploads, deps.copyFrom(session)));
      continue;
    }
    // The same film picked again can come with another size, so the upload's own facts win.
    const draftFiles = message.draft.files.map((file): DraftFile => {
      const upload = stored.get(file.id);
      if (!upload) return { id: file.id, name: file.name, size: file.size };
      const { name, size, finished } = upload;
      return { id: file.id, name, size, ...(finished ? { uploaded: true } : {}) };
    });
    const updated: WaitingMessage = {
      ...message,
      draft: { ...message.draft, files: draftFiles },
      received: Object.fromEntries([...stored].map(([fileId, upload]) => [fileId, upload.received])),
    };
    setWaiting(
      session,
      session.drafts!.waitingMessages!.map((item) => (item.id === id ? updated : item)),
      deps,
    );
  }
}

/** Takes a kept message back, for the composer; null when it was sent or taken back already. */
export async function withdrawWaitingMessage<S extends DraftSession>(
  session: S,
  id: string,
  deps: WaitingMessageDeps<S>,
): Promise<WaitingMessage | null> {
  const message = find(session, id);
  if (!message) return null;
  setWaiting(
    session,
    session.drafts!.waitingMessages!.filter((item) => item.id !== id),
    deps,
  );
  // Files of a draft again: taking one out of it deletes the upload.
  for (const file of message.draft.files) {
    if (await deps.uploads.get(file.id)) await deps.uploads.setSession(file.id, null);
  }
  return message;
}

function find(session: DraftSession, id: string): WaitingMessage | undefined {
  return session.drafts?.waitingMessages?.find((message) => message.id === id);
}

function setWaiting<S extends DraftSession>(session: S, messages: WaitingMessage[], deps: WaitingMessageDeps<S>): void {
  const { waitingMessages: _before, ...drafts } = session.drafts ?? { revision: 0 };
  session.drafts = messages.length > 0 ? { ...drafts, waitingMessages: messages } : drafts;
  deps.persistSession(session);
  deps.broadcastToBrowsers(session, { type: "waiting_messages_update", messages });
}

/** The message with a link to each file, so it opens from the bubble and any agent sees its path. */
function userMessage(
  sessionId: string,
  { id, draft, threadKey, questId, replyContext, vscodeSelection }: WaitingMessage,
  uploads: StoredUpload[],
  copyFrom: string | null,
): UserMessage {
  const links = uploads.map(({ name, path, size }) => `[${linkLabel(name)}](<file:${path}>) (${formatFileSize(size)})`);
  const content = [draft.text.trim(), links.join("\n\n")].filter(Boolean).join("\n\n");
  const imageRefs = draft.images?.map(({ imageRef }) => imageRef) ?? [];
  const attachedFilesNote = filesNote(uploads, copyFrom);
  return {
    type: "user_message",
    content,
    deliveryContent:
      formatReplyContentForAssistant(content, replyContext) +
      formatAttachmentPathAnnotation(deriveAttachmentPaths(sessionId, imageRefs)) +
      attachedFilesNote,
    attachedFilesNote,
    ...(imageRefs.length ? { imageRefs } : {}),
    ...(draft.annotations ? { annotations: draft.annotations } : {}),
    ...(replyContext ? { replyContext } : {}),
    ...(vscodeSelection ? { vscodeSelection } : {}),
    ...(threadKey ? { threadKey } : {}),
    ...(questId ? { questId } : {}),
    session_id: sessionId,
    client_msg_id: id,
    inputSource: "composer",
  };
}

/** What only the agent needs to know about the files. */
function filesNote(uploads: StoredUpload[], copyFrom: string | null): string {
  const lines = [
    "📎 The linked files are the user's originals, uploaded from their device. Write your results elsewhere, and never change, move or delete them: only the user does, in Settings > Sessions > Uploaded Files.",
  ];
  if (copyFrom) {
    lines.push(
      `They are on ${copyFrom}, not on your machine. Copy over what you need:`,
      ...uploads.map(({ path }) => `takode cp '${copyFrom}:${path!.replaceAll("'", "'\\''")}' ./`),
    );
  }
  return `\n[${lines.join("\n")}]`;
}

/** The file's name as link text. Square brackets would end it, and escaped they mean a formula in Takode's Markdown. */
function linkLabel(name: string): string {
  return name.replaceAll("[", "(").replaceAll("]", ")").replace(/[*`]/g, "\\$&");
}
