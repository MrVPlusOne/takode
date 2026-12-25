import { fileLinkMediaType } from "../../shared/file-link-media.js";
import { fileLinkVersion, MAX_PAGE_SAVE_BYTES, MAX_SHARE_SHEET_BYTES } from "../../shared/file-link-download.js";
import { saveFile, saveUrl } from "../utils/artifact-export.js";
import { isIosHomeScreenApp, isTouchDevice } from "../utils/mobile.js";
import { recordUiLogEvent } from "../utils/ui-log-sink.js";

const BASE = "/api";

export interface FileLinkActionTarget {
  path: string;
  isRelative: boolean;
  sessionId?: string;
  /** The contents meant (`fileLinkVersion`), once known: the browser then keeps what it fetched of them. */
  version?: string;
  /** Its size and whether it is on another machine than the server, once known. */
  size?: number;
  remote?: boolean;
}

/** A resolved file as a target of its own, whatever link led to it. */
export function resolvedFileTarget(info: FileLinkResolveResponse, sessionId?: string): FileLinkActionTarget {
  return {
    path: info.absolutePath,
    isRelative: false,
    sessionId,
    version: fileLinkVersion(info),
    size: info.size,
    remote: !!info.hostId,
  };
}

export interface FileLinkResolveResponse {
  absolutePath: string;
  requestedPath: string;
  exists: boolean;
  isFile: boolean;
  isDirectory: boolean;
  isImage: boolean;
  mimeType?: string;
  size?: number;
  /** When the file was last modified (epoch ms). */
  modifiedAt?: number;
  canRevealInFinder: boolean;
  canOpenContainingFolder: boolean;
  openContainingFolderLabel: string;
  platform: string;
  /** The remote host holding the file; absent for the server's own machine. */
  hostId?: string;
}

export async function resolveFileLinkAction(target: FileLinkActionTarget): Promise<FileLinkResolveResponse> {
  return requestJson<FileLinkResolveResponse>("/fs/file-link/resolve", {
    method: "POST",
    body: JSON.stringify(target),
  });
}

export async function revealFileLinkInFinder(
  target: FileLinkActionTarget,
): Promise<{ ok: boolean; absolutePath: string; openedPath: string; platform: string }> {
  return requestJson<{ ok: boolean; absolutePath: string; openedPath: string; platform: string }>(
    "/fs/file-link/reveal",
    {
      method: "POST",
      body: JSON.stringify(target),
    },
  );
}

/** A linked text file's contents, read on the machine that holds the linking session's files. */
export async function readFileLinkText(
  target: FileLinkActionTarget,
  signal?: AbortSignal,
): Promise<{ absolutePath: string; content: string }> {
  return requestJson<{ absolutePath: string; content: string }>(`/fs/file-link/text?${fileLinkParams(target)}`, {
    method: "GET",
    signal,
  });
}

/** One entry of a linked folder, as `GET /fs/file-link/folder` lists it. */
export interface FileLinkFolderEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  modifiedAt: number;
}

/** A linked folder's files and subfolders, listed on the machine that holds the linking session's files. */
export async function readFileLinkFolder(
  target: FileLinkActionTarget,
  signal?: AbortSignal,
): Promise<{ path: string; entries: FileLinkFolderEntry[]; truncated: boolean }> {
  return requestJson(`/fs/file-link/folder?${fileLinkParams(target)}`, { method: "GET", signal });
}

function fileLinkParams(target: FileLinkActionTarget): string {
  const params = new URLSearchParams({
    path: target.path,
    isRelative: target.isRelative ? "1" : "0",
  });
  if (target.sessionId) params.set("sessionId", target.sessionId);
  if (target.version) params.set("v", target.version);
  return params.toString();
}

/**
 * Where a link to a page or PDF opens in a browser tab: HTML through the sandboxed file preview,
 * a PDF from the machine that holds it for the browser's own viewer.
 */
export function buildFileLinkBrowserUrl(target: FileLinkActionTarget): string {
  if (/\.pdf$/i.test(target.path)) return `${BASE}/fs/file-link/pdf?${fileLinkParams(target)}`;
  return `/file-preview/open?${fileLinkParams(target)}`;
}

/** Where the file viewer's player streams a linked video or audio file from, with byte ranges. */
export function buildFileLinkMediaUrl(target: FileLinkActionTarget): string {
  return `${BASE}/fs/file-link/media?${fileLinkParams(target)}`;
}

/**
 * Whether files are saved through the system share sheet rather than downloaded: on phones that
 * can share files. There a download replaces Takode with the system's file page (in the iPhone Home
 * Screen app with no way back), and the share sheet offers Save Video, Save Image and Save to Files.
 */
export function savesThroughShareSheet(): boolean {
  if (!isTouchDevice() || typeof navigator.canShare !== "function") return false;
  try {
    return navigator.canShare({ files: [new File([""], "check.txt", { type: "text/plain" })] });
  } catch {
    return false;
  }
}

/**
 * Thrown when the share sheet needs another tap: fetching the file took longer than a tap lets a
 * page open the share sheet. The file is kept, so the next save opens the sheet at once.
 */
export class ShareNeedsTapError extends Error {
  constructor() {
    super("The file is ready: tap again to save it.");
  }
}

const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
};

/** The type a shared file is given: the share sheet offers Save Video or Save Image only for a file of that type. */
function shareTypeFor(name: string): string {
  const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  return fileLinkMediaType(name)?.mimeType ?? IMAGE_TYPES[extension] ?? "application/octet-stream";
}

/** A file the browser can save to its device: where to fetch it, and the name to save it under. */
export interface SaveableFile {
  url: string;
  name: string;
  size?: number;
  remote?: boolean;
}

/**
 * Whether the page fetches the file itself before saving it: on phones for the share sheet, and for
 * another machine's file, whose length the browser's own download could not show.
 */
export function savesThroughPage({ size = 0, remote = false }: { size?: number; remote?: boolean }): boolean {
  return savesThroughShareSheet() ? size <= MAX_SHARE_SHEET_BYTES : remote && size <= MAX_PAGE_SAVE_BYTES;
}

/** Whether a file is too large for the share sheet in the Home Screen app, so Safari downloads it (`safariSaveUrl`). */
export function savesInSafari(size = 0): boolean {
  return isIosHomeScreenApp() && size > MAX_SHARE_SHEET_BYTES;
}

/** A link that opens a page in Safari, outside the Home Screen app, which downloads the file. */
export async function safariSaveUrl(target: FileLinkActionTarget): Promise<string> {
  const response = await fetch(`${BASE}/fs/file-link/save-page?${fileLinkParams(target)}`, { method: "POST" });
  if (!response.ok) throw new Error((await response.text()) || `Request failed with status ${response.status}`);
  const { path } = (await response.json()) as { path: string };
  return `x-safari-${location.origin}${path}`;
}

/** A linked file as saved: its original bytes, read on the machine that holds the session's files. */
export function fileLinkDownload(target: FileLinkActionTarget): SaveableFile {
  const name = target.path.split(/[\\/]/).pop() || "file";
  // A video is saved from where it plays, so the browser reuses what it kept from watching.
  const url = fileLinkMediaType(name)
    ? buildFileLinkMediaUrl(target)
    : `${BASE}/fs/file-link/download?${fileLinkParams(target)}`;
  return { url, name, size: target.size, remote: target.remote };
}

/**
 * `name` with the extension of `mimeType`, for a stored copy kept in another format than the
 * upload it is named after (an uploaded PNG is stored as WebP), so the saved file opens.
 */
export function nameForType(name: string, mimeType: string): string {
  const extension = Object.entries(IMAGE_TYPES).find(([, type]) => type === mimeType)?.[0];
  if (!extension || shareTypeFor(name) === mimeType) return name;
  return `${name.replace(/\.[a-z0-9]+$/i, "") || "image"}.${extension}`;
}

/** The file last fetched for the share sheet, kept for the second tap a slow fetch needs. */
let sharedFile: { url: string; file: File } | null = null;

/** How a save the page fetches itself (`savesThroughPage`) reports back; the browser's downloads show their own progress. */
export interface SaveOptions {
  /** The part fetched so far, 0 to 1. */
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

/**
 * Save a file to the device the browser runs on: through the share sheet on phones (see
 * `savesThroughShareSheet`), else as a download. Rejects with `ShareNeedsTapError` when the share
 * sheet needs another tap, and says what went wrong when it didn't open; closing it is not an error.
 */
export async function saveFileToDevice(saved: SaveableFile, options: SaveOptions = {}): Promise<void> {
  const { url, name } = saved;
  if (!savesThroughPage(saved)) return saveUrl(url, name);
  if (!savesThroughShareSheet()) return saveFile(await fetchBlob(saved, options), name);
  let file = sharedFile?.url === url ? sharedFile.file : null;
  if (!file) {
    file = new File([await fetchBlob(saved, options)], name, { type: shareTypeFor(name) });
    sharedFile = { url, file };
  }
  const askedAt = Date.now();
  const log = (what: "shared" | "closed" | "needs-tap" | "failed", error?: unknown) =>
    recordUiLogEvent({
      k: "save",
      t: Date.now(),
      what,
      ms: Date.now() - askedAt,
      size: file.size,
      ...(error ? { reason: String(error).slice(0, 160) } : {}),
    });
  try {
    await navigator.share({ files: [file] });
    log("shared");
  } catch (error) {
    if (error instanceof DOMException && error.name === "NotAllowedError") {
      log("needs-tap", error);
      throw new ShareNeedsTapError();
    }
    // WebKit calls it an abort both when the user closes the sheet and when it could not open it.
    const closed =
      error instanceof DOMException &&
      error.name === "AbortError" &&
      !/reading files/i.test(error.message) &&
      Date.now() - askedAt >= MIN_SHEET_MS;
    log(closed ? "closed" : "failed", error);
    if (closed) return;
    throw new Error(`The phone's share sheet did not open (${error instanceof Error ? error.message : String(error)})`);
  }
}

/** Nobody closes a share sheet sooner than this, so an earlier end means it never opened. */
const MIN_SHEET_MS = 700;

/**
 * The file's bytes, with progress. XMLHttpRequest rather than a streamed fetch: the browser collects
 * a film itself instead of holding it in the page's memory, and Safari reports progress steadily.
 */
function fetchBlob({ url, size }: SaveableFile, { onProgress, signal }: SaveOptions): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    const stop = () => request.abort();
    const fail = (message: string) => reject(new Error(message));
    request.open("GET", url);
    request.responseType = "blob";
    request.onprogress = (event) => {
      // A file streamed from another machine comes without its length.
      const total = event.lengthComputable ? event.total : size;
      if (total) onProgress?.(Math.min(1, event.loaded / total));
    };
    request.onload = () => {
      const blob = request.response as Blob;
      if (request.status === 200) resolve(blob);
      else void blob.text().then((text) => fail(text || `Download failed with status ${request.status}`), reject);
    };
    request.onerror = () => fail("The connection was lost before the file was complete.");
    request.onabort = () => fail("Stopped");
    request.onloadend = () => signal?.removeEventListener("abort", stop);
    signal?.addEventListener("abort", stop);
    request.send();
  });
}

/**
 * Save a linked file, as its original bytes and name, to the device the browser runs on (see
 * `saveFileToDevice`). The file is read on the machine that holds the linking session's files, so
 * this works for remote hosts too.
 */
export function downloadFileLink(target: FileLinkActionTarget, options?: SaveOptions): Promise<void> {
  return saveFileToDevice(fileLinkDownload(target), options);
}

export function buildFileLinkImageVariantUrl(target: FileLinkActionTarget, variant: "thumbnail" | "full"): string {
  const params = new URLSearchParams({
    path: target.path,
    isRelative: target.isRelative ? "1" : "0",
    variant,
  });
  if (target.sessionId) params.set("sessionId", target.sessionId);
  return `${BASE}/fs/file-link/image?${params.toString()}`;
}

async function requestJson<T>(path: string, init: RequestInit): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json" },
  });
  const body = (await response.json().catch(() => null)) as { error?: string; size?: number } | T | null;
  if (!response.ok) {
    const failure = body && typeof body === "object" && "error" in body ? body : null;
    throw new FileLinkRequestError(
      failure?.error || response.statusText || `Request failed with status ${response.status}`,
      response.status,
      typeof failure?.size === "number" ? failure.size : undefined,
    );
  }
  return body as T;
}

/** A file-link request the server refused, with its HTTP status (415: not a text file, 413: too large, 503: host offline). */
export class FileLinkRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** The file's size, when the server reported it. */
    readonly size?: number,
  ) {
    super(message);
  }
}
