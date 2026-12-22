/**
 * The small symbol before a link that says where the thing it links to stands for the user: whether it
 * still needs something from them. One look for every kind of link (to-dos, questions, drafts), so the
 * same state looks the same: a green check needs nothing more, a bell waits on the user.
 */
export interface LinkMarkerLook {
  /**
   * `ring` not started, `started` under way, `done` nothing left to do, `waiting` asks the user (the
   * bell of the Threads list), `unread` not opened yet (its dot), `later` put off by them (its clock), `archived`, `missing` not found.
   */
  shape: "ring" | "started" | "done" | "waiting" | "unread" | "later" | "archived" | "missing";
  color: string;
}

/**
 * Text-sized, with the same box in every state. Without a look (its state is still loading) it is
 * invisible but keeps its place, so nothing moves or shows a wrong state.
 */
export function LinkStatusMarker({
  shape = "ring",
  color = "invisible",
  testId,
  status,
}: Partial<LinkMarkerLook> & { testId: string; status: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`mr-[0.2em] inline-block h-[1em] w-[1em] align-[-0.15em] ${color}`}
      data-testid={testId}
      data-status={status}
    >
      {SHAPES[shape]}
    </svg>
  );
}

/** The state's word, after the link's own words: smaller and quiet, and kept on the line the link ends on. */
export function LinkStatusWord({
  className = "text-cc-muted",
  testId,
  children,
}: {
  className?: string;
  testId: string;
  children: React.ReactNode;
}) {
  return (
    <span className="select-none">
      {"\u2060"}
      <span className={`ml-[0.4em] whitespace-nowrap text-[0.8em] font-normal ${className}`} data-testid={testId}>
        {children}
      </span>
    </span>
  );
}

const SHAPES = {
  ring: <circle cx="8" cy="8" r="6.25" />,
  started: (
    <>
      <circle cx="8" cy="8" r="6.25" />
      <circle cx="8" cy="8" r="2.5" fill="currentColor" stroke="none" />
    </>
  ),
  done: (
    <>
      <circle cx="8" cy="8" r="6.5" fill="currentColor" stroke="none" />
      <path d="M5.25 8.25l1.9 1.9 3.6-4" stroke="white" strokeWidth="1.75" />
    </>
  ),
  waiting: (
    <>
      <path d="M8 1.5a4.5 4.5 0 0 0-4.5 4.5c0 2.5-1.5 4-1.5 4h12s-1.5-1.5-1.5-4A4.5 4.5 0 0 0 8 1.5z" />
      <path d="M6 12.5a2 2 0 0 0 4 0" />
    </>
  ),
  unread: <circle cx="8" cy="8" r="3.5" fill="currentColor" stroke="none" />,
  later: (
    <>
      <circle cx="8" cy="8" r="6.25" />
      <path d="M8 4.75V8l2.25 1.5" />
    </>
  ),
  archived: (
    <>
      <rect x="2" y="3" width="12" height="3.25" rx="0.75" />
      <path d="M3.25 6.25v6a1 1 0 0 0 1 1h7.5a1 1 0 0 0 1-1v-6M6.5 9h3" />
    </>
  ),
  missing: <circle cx="8" cy="8" r="6.25" pathLength={40} strokeDasharray="3 2" />,
} satisfies Record<LinkMarkerLook["shape"], React.ReactNode>;
