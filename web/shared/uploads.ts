/**
 * Files the user hands to agents from a browser: anything the message box takes that is not a
 * picture, such as a video from the phone. They go up in parts, so a lost connection or a locked
 * phone continues where it stopped (`server/upload-store.ts`, `src/file-uploads.ts`).
 */

/**
 * The most one part may carry. A proxy in front of Takode can allow less per request (nginx 1 MB by
 * default); the browser then sends smaller parts.
 */
export const MAX_UPLOAD_PART_BYTES = 8 * 2 ** 20;

/** Ids are made by the browser that picks the file and end up in a folder name. */
export const UPLOAD_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

export interface UploadStart {
  id: string;
  name: string;
  size: number;
  /** Tells whether a file picked again is the same one, so its upload can go on. */
  fingerprint: string;
}

/** How much of an upload the server has. */
export interface UploadProgress {
  received: number;
  finished: boolean;
}

/** An upload kept on the server, for the list in Settings. */
export interface StoredUpload extends UploadProgress {
  id: string;
  name: string;
  size: number;
  /** Absolute path on the Takode server's machine; only while `finished`. */
  path?: string;
  createdAt: number;
  /** The session it was sent to. */
  sessionId?: string;
}

export interface StoredUploadList {
  uploads: StoredUpload[];
  /** The machine the files are on. */
  machine: string;
  freeBytes: number;
}

/** A file's size as people read it: `820 KB`, `41 MB`, `1.2 GB`. */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 2 ** 20) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 2 ** 30) return `${(bytes / 2 ** 20).toFixed(bytes < 10 * 2 ** 20 ? 1 : 0)} MB`;
  return `${(bytes / 2 ** 30).toFixed(1)} GB`;
}
