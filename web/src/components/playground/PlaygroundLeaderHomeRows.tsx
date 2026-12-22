/**
 * A leader's Home list as the Playground shows it: the Threads list's rows in Home's look (the quest
 * number before the title, larger words, on wide screens the phase, worker and time), in the
 * assistant order's three sections (the first section's name sharing its line with Recent | By
 * topic), each row's step kind icon (look, reply, errand, read), its reason (words only for what
 * presses or has a time, a symbol for the rest: a clock for put off, a green dot for in progress), a
 * row just dealt with, and its Later button (in plain sight on a row the user opened and left, on
 * hover otherwise), at phone and desktop widths.
 */
import type { LeaderThreadTabsProjectionTab } from "../../../shared/leader-thread-tabs-projection.js";
import { LEADER_PROFILE_PORTRAITS } from "../../../shared/leader-profile-portraits.js";
import { ORDER_SECTION_OF, type AttentionLane } from "../../../shared/attention-order.js";
import type { RecentSessionNode } from "../../utils/recent-sessions.js";
import { attentionReason, type AttentionReason } from "../../utils/attention-state.js";
import type { AssistantPlace } from "../../utils/assistant-attention.js";
import type { ThreadRow } from "../sidebar-threads/SidebarThreadsMode.js";
import { HOME_LIST_CLASS, LaneLabel, ThreadRowButton } from "../sidebar-threads/ThreadsList.js";
import type { ThreadNews } from "../ThreadUpdate.js";
import type { StepKind } from "../sidebar-threads/StepKind.js";

const NOW = Date.now();
const MINUTE = 60_000;

const LEADER = {
  leader: { id: "playground-home-leader", name: "DevBox takode", leaderProfilePortrait: LEADER_PROFILE_PORTRAITS[0] },
  workers: [],
  reviewers: [],
  spaceId: "playground",
  spaceName: "Takode",
  recentAt: NOW,
} as unknown as RecentSessionNode;

/** A quest thread's tab, as the leader's tab projection carries it (phase and worker for the row's details). */
function questTab(
  questId: string,
  phaseId: string | null,
  workerSessionNum: number | null,
): LeaderThreadTabsProjectionTab {
  return {
    threadKey: questId,
    questId,
    completed: !phaseId,
    workerSessionNum,
    journey: phaseId ? { currentPhaseId: phaseId } : null,
  } as unknown as LeaderThreadTabsProjectionTab;
}

interface PreviewRow {
  row: ThreadRow;
  lane?: AttentionLane;
  step?: string;
  /** The step's kind, shown as its icon. */
  kind?: StepKind;
  line?: ThreadNews;
  waiting?: boolean;
  reason?: AttentionReason;
  /** Its Later button: always shown (the user opened it and left), or on hover. */
  later?: "shown" | "hover";
  /** Dealt with, and still in place only until the user leaves its thread. */
  moved?: "held";
}

function row(
  threadKey: string,
  title: string,
  overrides: Partial<ThreadRow> & Pick<ThreadRow, "group">,
  minutesAgo: number,
): ThreadRow {
  const quest = threadKey.startsWith("q-");
  return {
    key: `home:${threadKey}`,
    leader: LEADER,
    threadKey,
    questId: quest ? threadKey : null,
    title,
    counts: { permission: 0, unread: 0, running: 0 },
    at: NOW - minutesAgo * MINUTE,
    activityAt: NOW - minutesAgo * MINUTE,
    ...(quest ? { tab: questTab(threadKey, null, null) } : { label: "Thread" }),
    ...overrides,
  };
}

const sectionOf = (lane: AttentionLane | undefined) => (lane ? ORDER_SECTION_OF[lane] : undefined);

const LABEL = { effort: "errand", waits: "next", step: "", at: NOW } as const;
const reasonIn = (place: Omit<AssistantPlace, "since">) => attentionReason({ since: NOW, ...place }, NOW)!;

const ROWS: PreviewRow[] = [
  {
    row: row(
      "q-3592",
      "Settle the S1 safety threshold",
      { group: "needs-input", counts: { permission: 1, unread: 0, running: 0 } },
      5760,
    ),
    lane: "blocked",
    waiting: true,
    step: "Pick a threshold so the paused eval can continue",
    kind: "reply",
    reason: reasonIn({ lane: "blocked", paused: true }),
    later: "shown",
  },
  {
    row: row(
      "q-3668",
      "Quest source reminders for leaders",
      { group: "new-results", counts: { permission: 0, unread: 1, running: 0 } },
      540,
    ),
    lane: "step",
    waiting: true,
    step: "Read what the reminder now says, then try filing a side quest",
    kind: "read",
    later: "hover",
  },
  {
    row: row("q-3623", "Voice transcription latency", { group: "idle" }, 1),
    lane: "read",
    waiting: true,
    step: "Restart, then check on the iPhone that long transcripts no longer flicker",
    kind: "look",
    later: "hover",
  },
  {
    row: row("q-3640", "Threads list words", { group: "idle" }, 4),
    lane: "read",
    waiting: true,
    step: "Say whether the new words read well",
    kind: "reply",
    reason: reasonIn({ lane: "optional" }),
    moved: "held",
  },
  {
    row: row("q-3601", "Licensed game assets", { group: "idle" }, 95),
    lane: "optional",
    waiting: true,
    step: "Say if a question to the asset owner should be drafted",
    kind: "reply",
    reason: reasonIn({ lane: "optional" }),
  },
  {
    row: row("q-3727", "Keep the laptop on for Tuesday's restart", { group: "idle" }, 60),
    lane: "scheduled",
    waiting: true,
    step: "Leave the laptop open, plugged in and online",
    kind: "errand",
    reason: reasonIn({ lane: "scheduled", label: { ...LABEL, from: NOW + 26 * 60 * MINUTE } }),
  },
  {
    row: row("q-3655", "Cluster quota report", { group: "idle" }, 300),
    lane: "later",
    waiting: true,
    step: "Skim the weekly quota numbers",
    kind: "look",
    reason: reasonIn({ lane: "later" }),
  },
  {
    row: row(
      "q-3671",
      "Assistant label latency",
      { group: "in-progress", counts: { permission: 0, unread: 1, running: 1 } },
      3,
    ),
    lane: "fyi",
    waiting: true,
    line: { text: "Forwarded to the worker, will report back" },
    reason: reasonIn({ lane: "fyi" }),
  },
  {
    row: row(
      "q-3660",
      "Course loading in mainland China",
      {
        group: "in-progress",
        counts: { permission: 0, unread: 0, running: 1 },
        tab: questTab("q-3660", "work", 4084),
      },
      45,
    ),
    line: { text: "#4084 is fixing the loading on old iPhones", waiting: true },
  },
  {
    row: row("q-3627", "Assistant order for Needs attention", { group: "idle" }, 11),
    line: { text: "The duplicate FYI group is fixed and the group is called FYI; it takes effect after a restart" },
  },
  {
    row: row("topic:home-drafts", "Home composer loses draft on app switch", { group: "idle" }, 180),
    line: { text: "Home drafts now survive phone app switches" },
  },
];

/** The list at one width, as a Home's column holds it (`@container`: the wide details need the room). */
export function LeaderHomeRowsPreview({ width }: { width: number }) {
  return (
    <div className="@container max-w-full rounded-xl border border-cc-border bg-cc-bg p-2" style={{ width }}>
      <div className={HOME_LIST_CLASS}>
        {ROWS.map((preview, index) => (
          <div key={preview.row.key}>
            {preview.lane && sectionOf(preview.lane) !== sectionOf(ROWS[index - 1]?.lane) && (
              <LaneLabel section={ORDER_SECTION_OF[preview.lane]} look="home" />
            )}
            <ThreadRowButton
              row={preview.row}
              look="home"
              waiting={!!preview.waiting}
              {...(preview.lane ? { lane: preview.lane } : {})}
              {...(preview.step ? { step: preview.step } : {})}
              {...(preview.kind ? { kind: preview.kind } : {})}
              {...(preview.line ? { line: preview.line } : {})}
              {...(preview.reason ? { reason: preview.reason } : {})}
              {...(preview.moved ? { moved: preview.moved } : {})}
              {...(preview.later ? { onLater: () => {}, laterShown: preview.later === "shown" } : {})}
              current={false}
              onOpen={() => {}}
              onOpenMenu={() => {}}
              onHoverStart={() => {}}
              onHoverEnd={() => {}}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
