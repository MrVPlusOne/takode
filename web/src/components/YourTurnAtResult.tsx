import type { ReactNode } from "react";
import type { YourTurnMark } from "../../shared/your-turn.js";
import { useYourTurnFace, useYourTurnOfResult } from "../utils/your-turn.js";
import { YourTurnIcon } from "./AttentionKind.js";

/**
 * The step a result asks of the user, on one line where the result starts, in the same words as the
 * thread's message box and its row in the list. `time`: the result's own time, which the line starts with
 * when it stands in for the answer's header ("New result").
 */
export function YourTurnAtResultLine({
  sessionId,
  threadKey,
  mark,
  time,
  hooks,
}: {
  sessionId: string;
  threadKey: string;
  mark: YourTurnMark;
  time?: ReactNode;
  /** The replaced header's test hooks. */
  hooks?: Record<string, string | number>;
}) {
  const face = useYourTurnFace(sessionId, threadKey, mark);
  return (
    <div className="relative mb-1.5 flex items-center gap-1.5 text-[12px] leading-none text-cc-muted" {...hooks}>
      {time}
      <span
        className="flex min-w-0 items-center gap-1 leading-4"
        title={`${face.text}${face.meaning ? `. ${face.meaning}` : ""}`}
        data-testid="your-turn-at-result"
      >
        <YourTurnIcon className={`h-3.5 w-3.5 shrink-0 ${face.quiet ? "" : "text-cc-primary"}`} />
        <span className={`shrink-0 font-medium ${face.quiet ? "" : "text-cc-fg"}`}>
          {face.name}
          {face.reason && ` · ${face.reason.text}`}
        </span>
        <span className={`min-w-0 truncate ${face.quiet ? "" : "text-cc-fg/80"}`}>· {face.text}</span>
      </span>
    </div>
  );
}

/** The same line above a result without an answer header (a report); nothing when it asks for no step. */
export function YourTurnAtResult({ sessionId, messageId }: { sessionId?: string; messageId: string }) {
  const turn = useYourTurnOfResult(sessionId, messageId);
  return turn && sessionId ? <YourTurnAtResultLine sessionId={sessionId} {...turn} /> : null;
}
