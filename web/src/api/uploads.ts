import type { WaitingMessage } from "../../shared/session-drafts.js";
import type { StoredUploadList, UploadProgress, UploadStart } from "../../shared/uploads.js";

/** The server won't take this upload, and says why; anything else that goes wrong is worth another try. */
export class UploadRefusedError extends Error {}

/** A proxy in front of Takode takes no request this large; nginx allows 1 MB unless told otherwise. */
export class UploadPartTooLargeError extends Error {}

/** A connection that moves nothing for this long is taken for dead: a phone's can hang after sleep. */
const STALLED_AFTER_MS = 30_000;

async function answer<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error || res.statusText);
  return body;
}

/** Starts an upload, or picks up one of the same file; says how much of it the server has. */
export async function startUpload(start: UploadStart, signal: AbortSignal): Promise<UploadProgress> {
  const res = await fetch("/api/uploads", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(start),
    signal: AbortSignal.any([signal, AbortSignal.timeout(STALLED_AFTER_MS)]),
  });
  if (refused(res.status)) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new UploadRefusedError(body.error || res.statusText);
  }
  return answer(res);
}

/**
 * Sends the part of a file that begins at `offset`. An XMLHttpRequest because `fetch` tells nothing
 * while it sends, and on a slow phone connection a part takes long enough to look stuck.
 */
export function sendUploadPart(
  id: string,
  offset: number,
  part: ArrayBuffer,
  options: { signal: AbortSignal; onProgress: (sentBytes: number) => void },
): Promise<UploadProgress> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    let stalled: ReturnType<typeof setTimeout>;
    const watch = () => {
      clearTimeout(stalled);
      stalled = setTimeout(() => request.abort(), STALLED_AFTER_MS);
    };
    const abort = () => request.abort();
    request.open("PUT", `/api/uploads/${encodeURIComponent(id)}?offset=${offset}`);
    request.setRequestHeader("Content-Type", "application/octet-stream");
    request.upload.onprogress = (event) => {
      watch();
      options.onProgress(event.loaded);
    };
    request.onload = () => {
      const body = parse(request.responseText);
      if (request.status === 200 && body) resolve(body);
      else if (request.status === 413) reject(new UploadPartTooLargeError("The part is too large"));
      else if (refused(request.status)) reject(new UploadRefusedError(body?.error || request.statusText));
      else reject(new Error(body?.error || `Upload failed (${request.status})`));
    };
    request.onerror = () => reject(new Error("Connection lost"));
    request.onabort = () => reject(new Error("Connection stalled"));
    request.onloadend = () => {
      clearTimeout(stalled);
      options.signal.removeEventListener("abort", abort);
    };
    options.signal.addEventListener("abort", abort);
    watch();
    request.send(part);
  });
}

/** Lets the server drop a file taken out of a draft; one a message carries stays. */
export async function dropUnsentUpload(id: string): Promise<void> {
  await answer(await fetch(`/api/uploads/${encodeURIComponent(id)}/unsent`, { method: "DELETE" }));
}

/** Deletes an uploaded original for good. */
export async function deleteUpload(id: string): Promise<void> {
  await answer(await fetch(`/api/uploads/${encodeURIComponent(id)}`, { method: "DELETE" }));
}

export async function listUploads(): Promise<StoredUploadList> {
  return answer(await fetch("/api/uploads"));
}

/** Hands the server a message with files; it goes to the agent once every file is there. */
export async function sendMessageWithFiles(
  sessionId: string,
  { id, ...message }: Omit<WaitingMessage, "received" | "createdAt">,
): Promise<{ sent: boolean }> {
  return answer(
    await fetch(waitingMessageUrl(sessionId, id), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(message),
    }),
  );
}

/** Takes a message back that still waits for its files; null when it has just gone out. */
export async function takeBackWaitingMessage(sessionId: string, id: string): Promise<WaitingMessage | null> {
  const res = await fetch(waitingMessageUrl(sessionId, id), { method: "DELETE" });
  if (res.status === 409) return null;
  return (await answer<{ message: WaitingMessage }>(res)).message;
}

function waitingMessageUrl(sessionId: string, id: string): string {
  return `/api/sessions/${encodeURIComponent(sessionId)}/waiting-messages/${encodeURIComponent(id)}`;
}

/** 408, 425 and 429 ask for another try; so does a server that is starting or behind a dead tunnel. */
function refused(status: number): boolean {
  return (status >= 400 && status < 500 && ![408, 425, 429].includes(status)) || status === 507;
}

function parse(text: string): (UploadProgress & { error?: string }) | null {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
