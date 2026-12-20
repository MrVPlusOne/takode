/**
 * A leader's Home list as the Playground shows it: the Threads list's rows in Home's look (a status
 * ring instead of the portrait, the quest number before the title, larger words, on wide screens the
 * phase, worker and time), the first lane's name sharing its line with Recent | By topic, at phone
 * and desktop widths.
 */
import type { LeaderThreadTabsProjectionTab } from "../../../shared/leader-thread-tabs-projection.js";
import { LEADER_PROFILE_PORTRAITS } from "../../../shared/leader-profile-portraits.js";
import type { AttentionLane } from "../../../shared/attention-order.js";
import type { RecentSessionNode } from "../../utils/recent-sessions.js";
import { HomeViewSwitch } from "../home/HomeExtras.js";
import type { ThreadRow } from "../sidebar-threads/SidebarThreadsMode.js";
import { HOME_LIST_CLASS, LaneLabel, ThreadRowButton, WaitingEndLine } from "../sidebar-threads/ThreadsList.js";
import type { ThreadNews } from "../ThreadUpdate.js";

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
  line?: ThreadNews;
  waiting?: boolean;
  /** The line under the waiting rows comes after this one. */
  lastWaiting?: boolean;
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

const ROWS: PreviewRow[] = [
  {
    row: row(
      "q-3668",
      "Quest source reminders for leaders",
      { group: "new-results", counts: { permission: 0, unread: 1, running: 0 } },
      540,
    ),
    lane: "new",
    waiting: true,
    step: "Read what the reminder now says, then try filing a side quest",
  },
  {
    row: row("q-3623", "Voice transcription latency", { group: "idle" }, 1),
    lane: "errand",
    waiting: true,
    step: "Restart, then check on the iPhone that long transcripts no longer flicker",
    lastWaiting: true,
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
            {preview.lane && preview.lane !== ROWS[index - 1]?.lane && (
              <LaneLabel
                lane={preview.lane}
                look="home"
                {...(index === 0 ? { end: <HomeViewSwitch value="recent" onChange={() => {}} /> } : {})}
              />
            )}
            <ThreadRowButton
              row={preview.row}
              look="home"
              waiting={!!preview.waiting}
              {...(preview.lane ? { lane: preview.lane } : {})}
              {...(preview.step ? { step: preview.step } : {})}
              {...(preview.line ? { line: preview.line } : {})}
              current={false}
              onOpen={() => {}}
              onOpenMenu={() => {}}
              onHoverStart={() => {}}
              onHoverEnd={() => {}}
            />
            {preview.lastWaiting && <WaitingEndLine />}
          </div>
        ))}
      </div>
    </div>
  );
}
