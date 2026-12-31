import type { DraftFile } from "../../shared/session-drafts.js";
import { formatFileSize } from "../../shared/uploads.js";
import { retryUpload, useFileUploads, type FileUploadState } from "../file-uploads.js";
import { isIos } from "../utils/app-viewport.js";
import { isTouchDevice } from "../utils/mobile.js";
import { PAPERCLIP_PATH } from "./ComposerMetaToolbar.js";

const VIDEO_NAME = /\.(mov|mp4|m4v)$/i;

/** The files attached to a draft that are not pictures, with how far each upload is. */
export function ComposerFiles({ files, onRemove }: { files: DraftFile[]; onRemove: (id: string) => void }) {
  const uploads = useFileUploads((state) => state.uploads);
  const active = files.filter((file) => {
    const upload = uploads[file.id];
    return upload && upload.status !== "failed";
  });
  return (
    <div className="mb-2 flex flex-col gap-1.5" data-testid="composer-files">
      {files.map((file) => (
        <FileRow key={file.id} file={file} upload={uploads[file.id]} onRemove={() => onRemove(file.id)} />
      ))}
      {active.length > 0 && isTouchDevice() && (
        <p className="px-1 text-xs text-cc-muted" data-testid="composer-files-hint">
          You can send already. Keep Takode open while it uploads.
          {isIos() && active.some((file) => VIDEO_NAME.test(file.name)) && (
            <span className="block">
              iPhone may convert videos. For the original, choose Options &gt; Current in Photos.
            </span>
          )}
        </p>
      )}
    </div>
  );
}

function FileRow({
  file,
  upload,
  onRemove,
}: {
  file: DraftFile;
  upload: FileUploadState | undefined;
  onRemove: () => void;
}) {
  const failed = upload?.status === "failed";
  return (
    <div
      className="relative flex items-center gap-2.5 overflow-hidden rounded-lg border border-cc-border bg-cc-hover/40 py-1 pl-3 pr-1"
      data-testid="composer-file"
      data-upload-status={upload?.status ?? (file.uploaded ? "uploaded" : "missing")}
    >
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        className="h-4 w-4 shrink-0 text-cc-muted"
      >
        <path d={PAPERCLIP_PATH} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <div className="min-w-0 flex-1 py-0.5">
        <div className="truncate text-sm text-cc-fg" title={file.name}>
          {file.name}
        </div>
        <div className={`text-xs ${failed ? "text-cc-error" : "text-cc-muted"}`} data-testid="composer-file-status">
          {describeFile(file, upload)}
        </div>
      </div>
      {failed && (
        <button
          type="button"
          data-testid="composer-file-retry"
          onClick={() => retryUpload(file.id)}
          className="h-9 shrink-0 cursor-pointer rounded-lg px-2.5 text-xs font-medium text-cc-primary hover:bg-cc-hover"
        >
          Retry
        </button>
      )}
      <button
        type="button"
        data-testid="composer-file-remove"
        onClick={onRemove}
        aria-label={`Remove ${file.name}`}
        className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-lg text-cc-muted hover:bg-cc-hover hover:text-cc-fg sm:h-8 sm:w-8"
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-4 w-4">
          <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
        </svg>
      </button>
      {upload && !failed && (
        <div className="absolute inset-x-0 bottom-0 h-0.5 bg-cc-border/60">
          <div
            className="h-full bg-cc-primary transition-[width] duration-500"
            style={{ width: `${uploadPercent(upload.sentBytes, upload.size)}%` }}
          />
        </div>
      )}
    </div>
  );
}

function describeFile(file: DraftFile, upload: FileUploadState | undefined): string {
  const size = formatFileSize(file.size);
  if (upload) return upload.status === "failed" ? (upload.error ?? "Upload failed") : describeUpload(upload);
  if (file.uploaded) return `${size} · uploaded`;
  return `${size} · not uploaded yet. It goes on while Takode is open on the device that has it, or attach it again here.`;
}

/** Where an upload under way is: `42% of 1.2 GB · 3 min left`. */
export function describeUpload(upload: FileUploadState): string {
  const { status, sentBytes, size, bytesPerSecond } = upload;
  if (status === "queued") return `${formatFileSize(size)} · after the file before it`;
  const share = `${uploadPercent(sentBytes, size)}% of ${formatFileSize(size)}`;
  if (status === "waiting") return `${share} · waiting for connection`;
  return bytesPerSecond ? `${share} · ${timeLeft((size - sentBytes) / bytesPerSecond)}` : share;
}

/** Whole percent, and 100 only once everything is there. */
export function uploadPercent(sentBytes: number, size: number): number {
  return size === 0 ? 100 : Math.floor((sentBytes / size) * 100);
}

function timeLeft(seconds: number): string {
  if (seconds < 60) return "less than a minute left";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min left`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min left`;
}

/** Attached files in the collapsed composer: how many, or how far they are while they upload. */
export function CompactFileCount({ files }: { files: DraftFile[] }) {
  const uploads = useFileUploads((state) => state.uploads);
  if (files.length === 0) return null;
  const size = files.reduce((sum, file) => sum + file.size, 0);
  const sentBytes = files.reduce((sum, file) => sum + (uploads[file.id]?.sentBytes ?? file.size), 0);
  const failed = files.some((file) => uploads[file.id]?.status === "failed");
  const uploading = files.some((file) => uploads[file.id]);
  return (
    <span
      data-testid="compact-file-count"
      className={`inline-flex shrink-0 items-center gap-1 text-xs tabular-nums ${failed ? "text-cc-error" : "text-cc-muted"}`}
    >
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-3.5 w-3.5">
        <path d={PAPERCLIP_PATH} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {failed ? "Failed" : uploading ? `${uploadPercent(sentBytes, size)}%` : files.length}
    </span>
  );
}
