import type { WaitingMessage } from "../../shared/session-drafts.js";
import { formatFileSize } from "../../shared/uploads.js";
import { retryUpload, useFileUploads, type FileUploadState } from "../file-uploads.js";
import { pickMissingFiles, takeBackMessage } from "../waiting-messages.js";
import { BubbleStatusPill } from "./BubbleStatusPill.js";
import { describeUpload, uploadPercent } from "./ComposerFiles.js";
import { StatusAction } from "./PendingMessages.js";

/** How far the files of a sent message are, and what can be done about it. It goes out by itself once they are there. */
export function WaitingMessagePill({ sessionId, message }: { sessionId: string; message: WaitingMessage }) {
  const uploads = useFileUploads((state) => state.uploads);
  const missing = message.draft.files.filter((file) => !file.uploaded);
  const here = missing.flatMap((file) => (uploads[file.id] ? [{ id: file.id, ...uploads[file.id]! }] : []));
  const failed = here.find(({ status }) => status === "failed");
  // Of a file that isn't going up in this tab, only what the server last had is known.
  const elsewhere = here.length === 0 && missing.length > 0;
  return (
    <BubbleStatusPill testId="waiting-message-status" failed={!!failed}>
      <span className="min-w-0 truncate">
        {failed ? (failed.error ?? "Upload failed") : describeWaiting(message, uploads, here)}
      </span>
      {failed && (
        <StatusAction label="Retry" title="Upload this file again" onClick={() => retryUpload(failed.id)} primary />
      )}
      {elsewhere && (
        <StatusAction
          label="Continue"
          title="The upload goes on while Takode is open on the device that has the file. Continue picks the file again here."
          onClick={() => pickMissingFiles(message)}
          primary
        />
      )}
      <StatusAction
        label="Cancel"
        title="Put this message back in the composer"
        onClick={() =>
          void takeBackMessage(sessionId, message.id).catch((error: unknown) =>
            console.warn("[uploads] Could not take the message back:", error),
          )
        }
      />
    </BubbleStatusPill>
  );
}

function describeWaiting(
  message: WaitingMessage,
  uploads: Record<string, FileUploadState>,
  here: FileUploadState[],
): string {
  const size = message.draft.files.reduce((sum, file) => sum + file.size, 0);
  const sentBytes = message.draft.files.reduce(
    (sum, file) =>
      sum + (uploads[file.id]?.sentBytes ?? (file.uploaded ? file.size : (message.received[file.id] ?? 0))),
    0,
  );
  if (here.length === 0) return `${uploadPercent(sentBytes, size)}% of ${formatFileSize(size)} uploaded`;
  const status = here.find((upload) => upload.status === "waiting")
    ? "waiting"
    : ("uploading" satisfies FileUploadState["status"]);
  const bytesPerSecond = here.find((upload) => upload.bytesPerSecond)?.bytesPerSecond;
  const progress = describeUpload({ status, sentBytes, size, ...(bytesPerSecond ? { bytesPerSecond } : {}) });
  return status === "waiting" ? progress : `Uploading ${progress}`;
}
