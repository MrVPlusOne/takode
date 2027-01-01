import { create } from "zustand";
import { MAX_UPLOAD_PART_BYTES } from "../shared/uploads.js";
import { sendUploadPart, startUpload, UploadPartTooLargeError, UploadRefusedError } from "./api/uploads.js";
import { useStore } from "./store.js";
import { holdScreenWakeLock } from "./utils/screen-wake-lock.js";

/**
 * Uploads the files attached in this tab, whatever is on screen: the user can send the message,
 * open another thread or write on while a long film goes up.
 *
 * A file goes up in parts, one after another, and the server says after each how much it has. When
 * the connection drops or the phone sleeps, the upload asks where it was and goes on from there as
 * soon as the page is back. What it can't survive is the page itself being closed; the draft or
 * message then still names the file, and picking it again continues it.
 */
export interface FileUploadState {
  sentBytes: number;
  size: number;
  /** `queued`: behind another file. `waiting`: for the connection. */
  status: "queued" | "uploading" | "waiting" | "failed";
  /** Why it failed, for the user. */
  error?: string;
  bytesPerSecond?: number;
}

/** This tab's unfinished uploads by file ID. A file that isn't here is uploaded, or not going up in this tab. */
export const useFileUploads = create<{ uploads: Record<string, FileUploadState> }>(() => ({ uploads: {} }));

const FIRST_PART_BYTES = 512 * 1024;
const MIN_PART_BYTES = 256 * 1024;
/** Parts are sized to take about this long, so a lost connection costs little and progress is steady. */
const PART_SECONDS = 5;
const RETRY_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 15_000];

/** With less than this per request something else is wrong, and a film would take thousands of them. */
const SMALLEST_PART_BYTES = 16 * 1024;

/** The most a part may carry on this page's way to the server: less once a proxy refused one as too large. */
let partLimitBytes = MAX_UPLOAD_PART_BYTES;

const files = new Map<string, { file: File; cancel: AbortController }>();
let last: Promise<void> = Promise.resolve();

/**
 * Uploads a file under an ID its draft or message knows. Call it from the tap that picked the file:
 * the phone allows keeping its screen on only then.
 */
export function uploadFile(id: string, file: File): void {
  files.get(id)?.cancel.abort();
  const cancel = new AbortController();
  files.set(id, { file, cancel });
  setUpload(id, { sentBytes: 0, size: file.size, status: "queued" });
  const releaseScreen = holdScreenWakeLock();
  // One at a time: the first film is whole sooner, and they share one connection anyway.
  last = last
    .then(() => run(id, file, cancel.signal))
    .catch((error: unknown) => {
      if (cancel.signal.aborted) return;
      console.warn(`[uploads] ${file.name} failed:`, error);
      const message = error instanceof Error ? error.message : String(error);
      updateUpload(id, { status: "failed", error: message });
    })
    .finally(releaseScreen);
}

/** Tries a failed upload again. */
export function retryUpload(id: string): void {
  const upload = files.get(id);
  if (upload) uploadFile(id, upload.file);
}

/** Stops an upload; what the server already has stays until it is told to drop it. */
export function cancelUpload(id: string): void {
  files.get(id)?.cancel.abort();
  forget(id);
}

async function run(id: string, file: File, signal: AbortSignal): Promise<void> {
  updateUpload(id, { status: "uploading" });
  const fingerprint = await fingerprintOf(file);
  let failures = 0;
  let partBytes = FIRST_PART_BYTES;
  while (!signal.aborted) {
    try {
      let { received, finished } = await startUpload(
        { id, name: file.name || "file", size: file.size, fingerprint },
        signal,
      );
      while (!finished) {
        updateUpload(id, { status: "uploading", sentBytes: received });
        const part = await read(file.slice(received, received + Math.min(partBytes, partLimitBytes)));
        const startedAt = performance.now();
        const offset = received;
        try {
          ({ received, finished } = await sendUploadPart(id, offset, part, {
            signal,
            onProgress: (sent) => updateUpload(id, { sentBytes: offset + Math.min(sent, part.byteLength) }),
          }));
        } catch (error) {
          if (!(error instanceof UploadPartTooLargeError)) throw error;
          partLimitBytes = Math.floor(part.byteLength / 2);
          if (partLimitBytes >= SMALLEST_PART_BYTES) continue;
          partLimitBytes = MAX_UPLOAD_PART_BYTES;
          throw new UploadRefusedError("A proxy in front of Takode refuses uploads, even in small parts (413).");
        }
        failures = 0;
        const bytesPerSecond = part.byteLength / Math.max(0.05, (performance.now() - startedAt) / 1000);
        partBytes = Math.round(
          Math.min(MAX_UPLOAD_PART_BYTES, Math.max(MIN_PART_BYTES, bytesPerSecond * PART_SECONDS, partBytes / 2)),
        );
        smoothSpeed(id, bytesPerSecond);
      }
      markUploaded(id);
      forget(id);
      return;
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof UploadRefusedError || error instanceof UnreadableFileError) throw error;
      updateUpload(id, { status: "waiting", bytesPerSecond: undefined });
      partBytes = Math.max(MIN_PART_BYTES, partBytes / 2);
      await untilWorthRetrying(RETRY_DELAYS_MS[Math.min(failures++, RETRY_DELAYS_MS.length - 1)]!, signal);
    }
  }
}

class UnreadableFileError extends Error {}

/** Reads before sending, so a file that is gone is told apart from a lost connection. */
async function read(part: Blob): Promise<ArrayBuffer> {
  try {
    return await part.arrayBuffer();
  } catch {
    throw new UnreadableFileError("This file can't be read any more. Remove it and attach it again.");
  }
}

/** Resolves after the delay, or as soon as the page is on screen again or back online. */
function untilWorthRetrying(delayMs: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener("online", done);
      document.removeEventListener("visibilitychange", onVisible);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") done();
    };
    const timer = setTimeout(done, delayMs);
    window.addEventListener("online", done);
    document.addEventListener("visibilitychange", onVisible);
    signal.addEventListener("abort", done);
  });
}

/**
 * Whether a file picked again is the same one, from its size, its beginning and its end. A film the
 * iPhone converted anew has the same name but differs there. Not a cryptographic hash, which pages
 * opened over plain HTTP don't have; nobody gains by fooling it.
 */
async function fingerprintOf(file: File): Promise<string> {
  const sample = 256 * 1024;
  const start = new Uint8Array(await read(file.slice(0, sample)));
  const end = new Uint8Array(await read(file.slice(Math.max(0, file.size - sample))));
  let [a, b] = [0xdeadbeef, 0x41c6ce57];
  for (const bytes of [start, end]) {
    for (const byte of bytes) {
      a = Math.imul(a ^ byte, 2654435761);
      b = Math.imul(b ^ byte, 1597334677);
    }
  }
  return `${file.size}-${(a >>> 0).toString(16)}${(b >>> 0).toString(16)}`;
}

function setUpload(id: string, upload: FileUploadState): void {
  useFileUploads.setState(({ uploads }) => ({ uploads: { ...uploads, [id]: upload } }));
}

function updateUpload(id: string, change: Partial<FileUploadState>): void {
  const upload = useFileUploads.getState().uploads[id];
  if (upload) setUpload(id, { ...upload, ...change });
}

function smoothSpeed(id: string, bytesPerSecond: number): void {
  const before = useFileUploads.getState().uploads[id]?.bytesPerSecond;
  updateUpload(id, { bytesPerSecond: before ? before * 0.7 + bytesPerSecond * 0.3 : bytesPerSecond });
}

function forget(id: string): void {
  files.delete(id);
  useFileUploads.setState(({ uploads: { [id]: _done, ...uploads } }) => ({ uploads }));
}

/** Tells the drafts that hold the file, which tell the user's other browsers. */
function markUploaded(id: string): void {
  const store = useStore.getState();
  for (const [draftKey, draft] of store.composerDrafts) {
    if (!draft.files?.some((file) => file.id === id)) continue;
    store.setComposerDraft(draftKey, {
      ...draft,
      files: draft.files.map((file) => (file.id === id ? { ...file, uploaded: true } : file)),
    });
  }
}

if (typeof window !== "undefined") {
  // On a computer, closing the tab asks first. Phones close pages without asking.
  window.addEventListener("beforeunload", (event) => {
    const { uploads } = useFileUploads.getState();
    if (Object.values(uploads).some(({ status }) => status !== "failed")) event.preventDefault();
  });
}
