import { useState } from "react";
import { writeClipboardText } from "../utils/copy-utils.js";

/**
 * The session's raw identity at the foot of its details panel: its Takode session ID and the
 * backend's own (CLI) session ID, each shortened and copied whole on click, and when it was
 * created. These left the session hover card to make it less dense (Jiayi, Dec 4, 2026), so this
 * one quiet row is where they are found now.
 */
export function SessionIdentityRow({
  sessionId,
  cliSessionId,
  createdAt,
}: {
  sessionId: string;
  cliSessionId?: string;
  createdAt?: number;
}) {
  return (
    <div
      className="flex min-w-0 items-center gap-2 border-t border-cc-border/50 px-4 py-2 text-[10px] text-cc-muted"
      data-testid="session-info-identity"
    >
      <CopyId label="session" value={sessionId} />
      {cliSessionId && (
        <>
          <span className="text-cc-muted/40">·</span>
          <CopyId label="cli" value={cliSessionId} />
        </>
      )}
      {!!createdAt && createdAt > 0 && (
        <>
          <span className="text-cc-muted/40">·</span>
          <span className="min-w-0 truncate" title={new Date(createdAt).toLocaleString()}>
            created {formatCreated(createdAt)}
          </span>
        </>
      )}
    </div>
  );
}

/** A label and the ID's first 8 characters; a click copies the whole ID. */
function CopyId({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        writeClipboardText(value)
          .then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          })
          .catch(console.error);
      }}
      className="flex shrink-0 cursor-pointer items-center gap-1 rounded px-1 -mx-1 transition-colors hover:bg-cc-hover hover:text-cc-fg"
      title={copied ? "Copied" : `Copy ${label === "cli" ? "CLI session" : "session"} ID ${value}`}
      data-testid={`session-info-copy-${label}-id`}
    >
      <span className="text-cc-muted/70">{label}</span>
      <span className="font-mono-code">{copied ? "copied" : value.slice(0, 8)}</span>
    </button>
  );
}

function formatCreated(timestamp: number): string {
  return new Date(timestamp).toLocaleString([], {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
