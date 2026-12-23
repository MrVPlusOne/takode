import type { AttentionLabel } from "../../../shared/attention-triage.js";

/**
 * What kind of step a waiting row asks of the user, shown as one small icon before the assistant's
 * step, so the step needn't say it in words. The user found rows spending their one line on
 * "看一眼就行：" and the like (Dec 21) and asked for a recognizable symbol per kind instead. Four
 * kinds, from the assistant's label: a result to glance at, a quick reply, an errand, something to
 * read before deciding.
 */
export type StepKind = "look" | "reply" | "errand" | "read" | "unfinished";

export const STEP_KIND: Record<StepKind, { name: string; meaning: string }> = {
  look: { name: "Just look", meaning: "A result to glance at; nothing waits on it" },
  reply: { name: "Quick reply", meaning: "Settle it in a word or two" },
  errand: { name: "Errand", meaning: "Needs your hands, a device or someone else" },
  read: { name: "Read first", meaning: "Read or weigh something before you decide" },
  unfinished: {
    name: "Still to read or watch",
    meaning: "You were here, but something it points to is left to read, watch or hear",
  },
};

/**
 * The kind of a label's step; none for FYI, which asks nothing. Once the user has `read` the result
 * the icon says what is left: nothing to glance at or read first any more, so a reply (Jiayi, Dec 22:
 * rows they had read still said Read first). Only when the assistant judged the thread again after that
 * (not `beforeRead`) does a read mean something is still unread or unwatched there.
 */
export function stepKindOf(
  label: Pick<AttentionLabel, "effort" | "waits"> | undefined,
  { read = false, beforeRead = false }: { read?: boolean; beforeRead?: boolean } = {},
): StepKind | undefined {
  if (!label) return undefined;
  switch (label.effort) {
    case "quick":
      return label.waits === "none" && !read ? "look" : "reply";
    case "errand":
      return "errand";
    case "think":
      if (!read) return "read";
      return beforeRead ? "reply" : "unfinished";
    default:
      return undefined;
  }
}

/** One line for a tooltip or a menu: "Just look: a result to glance at; nothing waits on it". */
export function stepKindText(kind: StepKind): string {
  const { name, meaning } = STEP_KIND[kind];
  return `${name}: ${meaning.charAt(0).toLowerCase()}${meaning.slice(1)}`;
}

const OPEN_BOOK = [
  "M8 4.5C6.6 3.4 4.6 3 2 3v9c2.6 0 4.6.4 6 1.5 1.4-1.1 3.4-1.5 6-1.5V3c-2.6 0-4.6.4-6 1.5Z",
  "M8 4.5v9",
];

const PATHS: Record<StepKind, string[]> = {
  // An eye.
  look: [
    "M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z",
    "M8 9.75a1.75 1.75 0 1 0 0-3.5 1.75 1.75 0 0 0 0 3.5Z",
  ],
  // A speech bubble.
  reply: ["M3 3h10a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1H7.5L4.5 13v-2.5H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z"],
  // A wrench (a thing to do with your hands).
  errand: [
    "M10.2 2.6a3.2 3.2 0 0 0-3.9 4.1L2.6 10.4a1.4 1.4 0 0 0 2 2l3.7-3.7a3.2 3.2 0 0 0 4.1-3.9l-2 2-1.8-.4-.4-1.8 2-2Z",
  ],
  read: OPEN_BOOK,
  unfinished: OPEN_BOOK,
};

/** The kind's icon, in the place of the step's arrow; it explains itself on hover. */
export function StepKindIcon({ kind }: { kind: StepKind }) {
  return (
    <span
      className="flex shrink-0 self-center"
      title={stepKindText(kind)}
      data-testid="threads-mode-step-kind"
      data-kind={kind}
    >
      <svg
        viewBox="0 0 16 16"
        fill="none"
        className="h-3.5 w-3.5 text-cc-muted"
        role="img"
        aria-label={STEP_KIND[kind].name}
      >
        {PATHS[kind].map((d) => (
          <path key={d} d={d} stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        ))}
      </svg>
    </span>
  );
}
