import { useEffect, useState } from "react";
import { formatFileSize, type StoredUpload, type StoredUploadList } from "../../shared/uploads.js";
import { deleteUpload, listUploads } from "../api/uploads.js";
import { usePendingAction } from "../hooks/usePendingAction.js";
import { useSdkSessionRow } from "../hooks/useSdkSessionRow.js";
import { timeAgo } from "../utils/quest-helpers.js";
import { openFileViewer } from "./FileViewer.js";
import { SessionInlineLink } from "./SessionInlineLink.js";
import { SettingsSubsection } from "./settings-controls.js";

const SMALL_BUTTON_CLASS =
  "shrink-0 cursor-pointer rounded-md border border-cc-border px-2.5 py-1.5 text-xs font-medium text-cc-fg hover:bg-cc-hover disabled:opacity-50";

/** The files the user uploaded from a message box, what they take up, and the only place that deletes them. */
export function SettingsUploadsSection({ hidden = false }: { hidden?: boolean }) {
  const [list, setList] = useState<StoredUploadList | null>(null);
  const [loadError, setLoadError] = useState("");
  const action = usePendingAction("Could not delete the file.");

  useEffect(() => {
    listUploads()
      .then(setList)
      .catch((cause: unknown) => setLoadError(cause instanceof Error ? cause.message : String(cause)));
  }, []);

  const uploads = list?.uploads ?? [];
  const total = uploads.reduce((sum, upload) => sum + upload.received, 0);
  const error = loadError || action.error;
  return (
    <SettingsSubsection
      title="Uploaded Files"
      description="Videos and other files you attached to messages. They stay as you uploaded them until you delete them here; agents are told not to change them. Only an upload left unfinished for 7 days is removed by itself. Backups don't include them."
      hidden={hidden}
    >
      {list && (
        <p className="text-xs text-cc-muted" data-testid="settings-uploads-total">
          {uploads.length === 0
            ? "Nothing uploaded yet. Attach a file with the paperclip in a message box."
            : `${uploads.length} ${uploads.length === 1 ? "file" : "files"}, ${formatFileSize(total)} on ${list.machine}, which has ${formatFileSize(list.freeBytes)} free.`}
        </p>
      )}
      {uploads.length > 0 && (
        <ul className="divide-y divide-cc-border/70 rounded-lg border border-cc-border">
          {uploads.map((upload) => (
            <UploadRow
              key={upload.id}
              upload={upload}
              busy={action.pending}
              onDelete={() =>
                void action.run(async () => {
                  await deleteUpload(upload.id);
                  setList(await listUploads());
                })
              }
            />
          ))}
        </ul>
      )}
      {error && <p className="text-xs text-cc-error">{error}</p>}
    </SettingsSubsection>
  );
}

function UploadRow({ upload, busy, onDelete }: { upload: StoredUpload; busy: boolean; onDelete: () => void }) {
  // Asked here: some browsers silently suppress `confirm()`.
  const [confirming, setConfirming] = useState(false);
  const { path } = upload;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2" data-testid="settings-upload">
      <div className="min-w-0 flex-1 basis-48">
        {path ? (
          <button
            type="button"
            data-testid="settings-upload-open"
            className="block max-w-full cursor-pointer truncate text-left text-sm text-cc-fg hover:text-cc-primary hover:underline"
            onClick={() => openFileViewer({ path, isRelative: false })}
          >
            {upload.name}
          </button>
        ) : (
          <span className="block truncate text-sm text-cc-fg">{upload.name}</span>
        )}
        <div className="text-xs text-cc-muted">
          {upload.finished
            ? formatFileSize(upload.size)
            : `Unfinished: ${formatFileSize(upload.received)} of ${formatFileSize(upload.size)}`}
          {" · "}
          {timeAgo(upload.createdAt)}
          {" · "}
          {upload.sessionId ? <UploadSession sessionId={upload.sessionId} /> : "not sent"}
        </div>
      </div>
      {confirming ? (
        <div className="flex items-center gap-2">
          <span className="text-xs text-cc-muted">Delete for good?</span>
          <button
            type="button"
            data-testid="settings-upload-delete-confirm"
            disabled={busy}
            className={`${SMALL_BUTTON_CLASS} text-cc-error`}
            onClick={onDelete}
          >
            Delete
          </button>
          <button
            type="button"
            data-testid="settings-upload-keep"
            className={SMALL_BUTTON_CLASS}
            onClick={() => setConfirming(false)}
          >
            Keep
          </button>
        </div>
      ) : (
        <button
          type="button"
          data-testid="settings-upload-delete"
          className={SMALL_BUTTON_CLASS}
          onClick={() => setConfirming(true)}
        >
          Delete
        </button>
      )}
    </li>
  );
}

function UploadSession({ sessionId }: { sessionId: string }) {
  const session = useSdkSessionRow(sessionId);
  if (!session) return <>sent to a deleted session</>;
  return (
    <>
      sent to{" "}
      <SessionInlineLink
        sessionId={sessionId}
        sessionNum={session.sessionNum}
        className="cursor-pointer text-cc-primary hover:underline"
      >
        {session.name || `#${session.sessionNum}`}
      </SessionInlineLink>
    </>
  );
}
