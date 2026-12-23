import {
  FLOW_MEANING,
  FLOW_TITLE,
  ORDER_SECTION_MEANING,
  ORDER_SECTION_TITLE,
} from "../../../shared/attention-order.js";
import type { AttentionReason } from "../../utils/attention-state.js";
import type { ContextMenuItem } from "../ContextMenu.js";
import type { ThreadCounts, ThreadRow } from "./SidebarThreadsMode.js";
import type { ListSection } from "./assistant-thread-order.js";
import { stepKindText, type StepKind } from "./StepKind.js";

/**
 * What a Threads row's labels and symbols mean, in plain words for someone who never saw them (Jiayi,
 * Dec 22: never assume the user knows a new label or symbol). Each shows where the user hovers it; a
 * phone has no hover, so the row's menu lists them all (`rowMeaningItems`).
 */

/** The ring around a row's portrait. */
export const RING_MEANING: Record<ThreadRow["group"], string> = {
  "needs-input": "Yellow ring: a question here waits for your answer",
  "new-results": "Blue ring: there is a result here you haven't read",
  "in-progress": "Green ring: agents are working here",
  idle: "Gray ring: nothing is going on here",
};

/** What each coloured number counts in a thread, or for a leader across its threads. */
export function countMeanings(
  counts: Pick<ThreadCounts, "permission" | "unread" | "running">,
  across: "thread" | "leader" = "thread",
): Record<"permission" | "unread" | "running", string> {
  const of = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  return across === "thread"
    ? {
        permission: of(counts.permission, "question waits", "questions wait") + " for your answer",
        unread: of(counts.unread, "result", "results") + " you haven't read",
        running: "Agents are working here",
      }
    : {
        permission: of(counts.permission, "thread", "threads") + " with a question for you",
        unread: of(counts.unread, "thread", "threads") + " with results you haven't read",
        running: of(counts.running, "thread", "threads") + " where agents are working",
      };
}

/** The menu's one line that opens what every label and symbol on this row means. */
export function rowMeaningItems(shown: {
  section?: ListSection;
  reason?: AttentionReason;
  kind?: StepKind;
  ring?: ThreadRow["group"];
  /** What the row's picture says, when it isn't a leader's own portrait. */
  picture?: string | null;
  /** Dealt with, and still where it was only until the user leaves it. */
  moved?: boolean;
  counts: ThreadCounts;
}): ContextMenuItem[] {
  const { section, reason, kind, ring, picture, moved, counts } = shown;
  const meanings = countMeanings(counts);
  const notes = [
    section === "flow"
      ? `${FLOW_TITLE}: ${FLOW_MEANING}`
      : section && `${ORDER_SECTION_TITLE[section]}: ${ORDER_SECTION_MEANING[section]}`,
    reason && `${reason.text}: ${reason.meaning}`,
    moved && "Dimmed: dealt with. It stays here while you go down the list, then moves to Other",
    kind && stepKindText(kind),
    picture,
    ring && RING_MEANING[ring],
    counts.permission > 0 && `Yellow number: ${meanings.permission}`,
    counts.unread > 0 && `Blue number: ${meanings.unread}`,
  ].filter((note): note is string => !!note);
  if (notes.length === 0) return [];
  return [
    {
      label: "What this row shows",
      onClick: () => {},
      children: notes.map((note) => ({ label: note, onClick: () => {}, note: true, testId: "threads-mode-meaning" })),
    },
  ];
}
