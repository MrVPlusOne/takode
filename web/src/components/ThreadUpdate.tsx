/**
 * A thread is named by one stable title: its quest's title, else the thread's name. After it comes
 * its update, marked as one: a short line of what its newest result is about, so a glance says
 * what the user will find there (Jiayi, Nov 3: a reopened quest's round title as a second title
 * read as two similar names). The update is the thread's news line (the assistant's, else a stand-in),
 * or the leader's newer Waiting words for the thread.
 */
import type { ReactNode, SVGProps } from "react";
import { TruncatedLine } from "./TruncatedLine.js";

/** A thread's update: its news line, or the leader's Waiting words while they are newer. */
export interface ThreadNews {
  text: string;
  /**
   * The leader's Thread Waiting words: work on a newer request goes on, so they are marked as in
   * progress rather than as the latest result (Jiayi, Dec 1).
   */
  waiting?: boolean;
}

/** Three lines of text: news that asks nothing, on a row and on the FYI tab. */
export function NewsIcon(props: SVGProps<SVGSVGElement> & { "data-testid"?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" {...props}>
      <path d="M3 4.5h10M3 8h10M3 11.5h6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/**
 * The mark before an update's words: a few short lines of text in the info blue, small and light
 * (Jiayi, Nov 3: B's quiet look, but not the ↳ arrow, which is the side-quest mark). Work in
 * progress has the In progress dot instead.
 */
export function UpdateMarker({ waiting = false }: { waiting?: boolean }) {
  if (waiting) {
    return (
      <span
        className="flex h-3 w-3 shrink-0 items-center justify-center self-center"
        role="img"
        aria-label="In progress"
        title="Work is going on here; the words say what it waits for"
        data-testid="thread-update-mark"
        data-waiting="true"
      >
        <span className="h-1.5 w-1.5 rounded-full bg-cc-success" />
      </span>
    );
  }
  return (
    <span className="flex shrink-0 self-center" title="The latest news in this thread">
      <NewsIcon className="h-3 w-3 text-cc-info" role="img" aria-label="Latest" data-testid="thread-update-mark" />
    </span>
  );
}

/**
 * An update on the title's line (a strip or a title bar), after the title. It takes only the room
 * the title leaves, and is left out whole where there is too little for the mark and a few words.
 * Place it in a flex row after the title.
 */
export function InlineThreadUpdate({ news }: { news: ThreadNews | undefined }) {
  if (!news?.text) return null;
  return (
    <span
      className="@container min-w-0 flex-[1_1_0%] overflow-hidden font-normal text-cc-muted"
      title={news.text}
      data-testid="thread-update"
    >
      <span className="hidden min-w-0 items-baseline gap-1 @[8rem]:flex">
        <UpdateMarker waiting={news.waiting} />
        <span className="min-w-0 truncate">{news.text}</span>
      </span>
    </span>
  );
}

/** An update as a row's own line: the mark, then the words cut to one line (full text on hover). */
export function ThreadUpdateLine({
  news,
  className = "",
  testId,
  lead,
}: {
  news: ThreadNews;
  className?: string;
  testId?: string;
  /** Shown before the mark, such as the leader's portrait. */
  lead?: ReactNode;
}) {
  return (
    <span className={`flex min-w-0 items-baseline gap-1.5 ${className}`}>
      {lead}
      <UpdateMarker waiting={news.waiting} />
      <TruncatedLine text={news.text} className="min-w-0 flex-1" testId={testId} />
    </span>
  );
}
