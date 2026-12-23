import { isUrgentAttentionItem, type NextAttentionItem } from "../utils/next-attention.js";
import type { YourTurnFace } from "../utils/attention-state.js";
import { NotifyMeIcon } from "./NotifyMe.js";

/**
 * Pieces the attention count, a leader's tabs and each feed's Next share, so they name, colour and mark
 * each kind of item the same way. `fyi`: an unread result the assistant judged just so you know, which
 * only its row's lane says.
 */
export type AttentionKind = NextAttentionItem["kind"] | "urgent" | "fyi";

/** How an item looks: its kind, except that an unread answer marked urgent looks urgent. */
export function attentionKindOf(item: NextAttentionItem): AttentionKind {
  return isUrgentAttentionItem(item) ? "urgent" : item.kind;
}

/** Kind names for accessible labels. */
export const ATTENTION_KIND_TITLE: Record<AttentionKind, string> = {
  "needs-input": "Needs input",
  urgent: "Urgent result",
  "notify-me": "Notify Me result",
  unread: "Unread result",
  "your-turn": "Your turn",
  fyi: "Just so you know",
};

/**
 * Text, border and background classes: amber for prompts, red for urgent results, blue for other
 * results, and the plain text colour for the user's turn, which waits on no one. Light blue: only
 * results that are just so you know are left, so the user can see from afar that what is worth reading
 * is done.
 */
export function attentionTone(kind: AttentionKind) {
  if (kind === "your-turn") return { text: "text-cc-fg/80", border: "border-cc-border", bg: "bg-transparent" };
  if (kind === "needs-input")
    return { text: "text-cc-attention", border: "border-cc-attention-border", bg: "bg-cc-attention-bg" };
  if (kind === "urgent") return { text: "text-cc-error", border: "border-cc-error/30", bg: "bg-cc-error/10" };
  if (kind === "fyi") return { text: "text-cc-info/60", border: "border-cc-info-border/50", bg: "bg-cc-info-bg/40" };
  return { text: "text-cc-info", border: "border-cc-info-border", bg: "bg-cc-info-bg" };
}

/** The exclamation mark that marks an urgent result, in the attention lists and on the answer in the feed. */
export function UrgentIcon({ className = "h-3.5 w-3.5" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 4.5v4.25" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
      <circle cx="8" cy="11.25" r="1" fill="currentColor" />
    </svg>
  );
}

/**
 * "Your turn": an arrow turning back toward the user, for threads whose next step is theirs. Drawn in
 * the text colour by its callers, never amber or blue: it waits on no one and is not unread.
 */
export function YourTurnIcon({ className = "h-3.5 w-3.5" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 3.5 2.75 6.75 6 10" />
      <path d="M3 6.75h6.25a3.75 3.75 0 0 1 0 7.5H8" />
    </svg>
  );
}

/**
 * A row's quiet "↩ Your turn · note" line: the thread is also the user's turn, named as the list and
 * the thread's message box name it (`YourTurnFace`). The attention lists put it under the row that already
 * stands for the thread, and a leader's thread group lists under the thread's row.
 */
export function YourTurnLine({ face, testId }: { face: Pick<YourTurnFace, "name" | "text">; testId: string }) {
  return (
    <span
      className="mt-0.5 flex min-w-0 items-center gap-1 text-[11px] text-cc-fg/75"
      title={`${face.name}: ${face.text}`}
      data-testid={testId}
    >
      <YourTurnIcon className="h-3 w-3 shrink-0" />
      <span className="shrink-0 font-medium">{face.name}</span>
      <span className="min-w-0 truncate">· {face.text}</span>
    </span>
  );
}

export function BellIcon({ className = "" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M8 1.5a4.5 4.5 0 0 0-4.5 4.5c0 2.5-1.5 4-1.5 4h12s-1.5-1.5-1.5-4A4.5 4.5 0 0 0 8 1.5z" />
      <path d="M6 12a2 2 0 0 0 4 0" />
    </svg>
  );
}

export function AttentionKindIcon({ kind, className = "h-3.5 w-3.5" }: { kind: AttentionKind; className?: string }) {
  if (kind === "needs-input") return <BellIcon className={`${className} shrink-0 text-cc-attention`} />;
  if (kind === "urgent") return <UrgentIcon className={`${className} shrink-0 text-cc-error`} />;
  if (kind === "notify-me") return <NotifyMeIcon pending className={className} />;
  if (kind === "your-turn") return <YourTurnIcon className={`${className} shrink-0 text-cc-fg/70`} />;
  return (
    <span className={`${className} inline-flex shrink-0 items-center justify-center`} aria-hidden="true">
      <span className={`h-2 w-2 rounded-full ${kind === "fyi" ? "bg-cc-info/50" : "bg-cc-info"}`} />
    </span>
  );
}

/** Above an answer its leader marked urgent, so it stands out in the feed. */
export function UrgentAnswerLabel() {
  return (
    <div
      className="mb-1.5 inline-flex items-center gap-1 rounded-full border border-cc-error/30 bg-cc-error/10 px-2 py-0.5 text-[11px] font-medium text-cc-error"
      data-testid="urgent-answer-label"
    >
      <UrgentIcon className="h-3 w-3" />
      Urgent
    </div>
  );
}

export function NextChevron({ className = "h-3.5 w-3.5" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M6 3.5L10.5 8 6 12.5" />
    </svg>
  );
}

export function formatRelativeTime(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return `${Math.floor(diff / 86_400_000)}d ago`;
}

/** "40m", "5h", "2d". */
export function waitedText(ms: number): string {
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 1) return `${Math.max(1, Math.floor(ms / 60_000))}m`;
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}
