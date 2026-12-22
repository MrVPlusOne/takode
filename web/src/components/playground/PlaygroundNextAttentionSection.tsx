import type { ThreadMonitoringEntry } from "../../../shared/thread-monitoring.js";
import { LEADER_PROFILE_PORTRAITS } from "../../../shared/leader-profile-portraits.js";
import { useAttentionNavigator } from "../../hooks/useAttentionNavigator.js";
import type { ChatMessage, SessionNotification } from "../../types.js";
import { attentionPlaceIndex, buildAttentionBacklog, buildNextAttentionQueue } from "../../utils/next-attention.js";
import { AttentionListPanel } from "../AttentionListPanel.js";
import { AttentionCountButton } from "../AttentionCount.js";
import type { AttentionThreadCount } from "../../utils/attention-threads.js";
import { ThreadRowButton } from "../sidebar-threads/ThreadsList.js";
import type { ThreadRow } from "../sidebar-threads/SidebarThreadsMode.js";
import type { RecentSessionNode } from "../../utils/recent-sessions.js";
import { MessageBubble } from "../MessageBubble.js";
import { NavigationButtons, NavigationHistoryPanel } from "../NavigationButtons.js";
import { SidebarLockToggle } from "../SidebarFold.js";
import { SidebarTitleRow } from "../SidebarTitleRow.js";
import { SidebarGlobalSearch } from "../SidebarGlobalSearch.js";
import { Card, PlaygroundSectionGroup, Section } from "./shared.js";
import { YourTurnNoteHeader } from "../YourTurnRows.js";
import { TurnThreadStatusFooter } from "../MessageFeedThreadStatus.js";
import type { LeaderThreadStatus } from "../../../shared/thread-status-marker.js";
import { plainYourTurnFace } from "../../utils/attention-state.js";
import type { YourTurnItem } from "../../utils/your-turn.js";
import type { AttentionTriage } from "../../../shared/attention-triage.js";
import { assistantAttentionOrder } from "../../utils/assistant-attention.js";

const NOW = Date.now();
const SESSIONS = [
  {
    sessionId: "playground-attention-leader",
    sessionNum: 2851,
    name: "DevBox takode",
    leaderProfilePortrait: LEADER_PROFILE_PORTRAITS[0],
  },
  { sessionId: "playground-attention-worker", sessionNum: 2920, name: "Redesign the attention navigators" },
  { sessionId: "playground-attention-other", sessionNum: 2855, name: "Codex login refresh" },
];
const QUEST_TITLES: Record<string, string> = {
  "q-3518": "Game dev landscape and roadmap",
  "q-3490": "Plans A and C deep brainstorm",
  "q-2428": "Make offline hosts obvious in the session list",
  "q-2416": "Restart Server pulls the latest published code",
  "q-2415": "Restart must not hang waiting for accepted work",
};

function prompt(sessionId: string, id: string, summary: string, minutesAgo: number, threadKey?: string) {
  const notification = {
    id,
    category: "needs-input",
    summary,
    timestamp: NOW - minutesAgo * 60_000,
    messageId: `mock-${id}`,
    ...(threadKey ? { threadKey, questId: threadKey } : {}),
    done: false,
  } as SessionNotification;
  return { sessionId, sessionName: "", sessionNum: null, notification };
}

function mutedPrompt(sessionId: string, id: string, summary: string, minutesAgo: number) {
  const entry = prompt(sessionId, id, summary, minutesAgo);
  return { ...entry, notification: { ...entry.notification, muted: true } };
}

const NOTIFY_ME: ThreadMonitoringEntry = {
  sessionId: "playground-attention-leader",
  sessionName: "DevBox takode",
  sessionNum: 2851,
  threadKey: "q-2416",
  title: "q-2416 Restart Server pulls the latest published code",
  trackedAt: 0,
  pending: { id: "7", messageId: "mock-notify", timestamp: NOW - 20 * 60_000, summary: "Landed; restart picks it up." },
};

/** A "Remind me later" on an answer that came due: shown right after the questions. */
const DUE_REMINDER: ThreadMonitoringEntry = {
  ...NOTIFY_ME,
  threadKey: "q-2428",
  title: "q-2428 Make offline hosts obvious in the session list",
  pending: {
    id: "8",
    messageId: "mock-reminder",
    timestamp: NOW - 2 * 60_000,
    summary: "Reminder: q-2428 Make offline hosts obvious in the session list",
    reminder: true,
  },
};

/** One unread answer, report or finished quest of the leader, as the per-message list shows it. */
function unreadMessage(
  id: string,
  threadKey: string,
  label: string,
  minutesAgo: number,
  summary: string,
  urgent = false,
) {
  const timestamp = NOW - minutesAgo * 60_000;
  return {
    sessionId: "playground-attention-leader",
    threadKey,
    label,
    timestamp,
    summary,
    notification: {
      id,
      category: "review",
      unreadReason: "answer",
      summary,
      timestamp,
      messageId: `mock-${id}`,
      threadKey,
      ...(urgent ? { urgent: true } : {}),
      done: false,
    } as SessionNotification,
  };
}

/**
 * Threads whose next step is the user's: the assistant's note each; one an agent saw evidence is done
 * (Looks done beside Dismiss), one put off until tomorrow.
 */
function yourTurn(
  threadKey: string,
  note: string,
  hoursAgo: number,
  snoozedHours?: number,
  looksDone?: string,
): YourTurnItem {
  return {
    key: `your-turn:playground-attention-leader:${threadKey}`,
    sessionId: "playground-attention-leader",
    threadKey,
    note,
    setAt: NOW - hoursAgo * 3_600_000,
    messageId: `mock-${threadKey}`,
    ...(snoozedHours ? { snoozedUntil: NOW + snoozedHours * 3_600_000 } : {}),
    ...(looksDone ? { looksDone } : {}),
  };
}
const YOUR_TURN = {
  shown: [
    yourTurn("q-3518", "Choose a first game milestone", 46),
    yourTurn(
      "q-3490",
      "Decide whether to adopt the brainstorm's changes to plans A and C",
      5,
      undefined,
      "Sam in #planning: after talking it through with you, plan A goes into Monday's run",
    ),
  ],
  snoozed: [yourTurn("q-2415", "Pick which restart guard to keep", 20, 16)],
};

/**
 * A realistic cross-session queue: questions, an answer the leader marked urgent, a reminder that
 * came due, unread answers by thread (Main and two quests), a watched quest's result, and two
 * threads that are the user's turn.
 */
function readyStatus(threadKey: string, summary: string): LeaderThreadStatus {
  return {
    kind: "ready",
    label: "Thread Ready",
    threadKey,
    questId: threadKey,
    summary,
    messageId: `mock-ready-${threadKey}`,
    timestamp: NOW,
    updatedAt: NOW,
  };
}
const QUEUE = buildNextAttentionQueue({
  needsInput: [
    prompt("playground-attention-leader", "n-1", "Make offline hosts obvious: pick a chip style", 59, "q-2428"),
    prompt("playground-attention-other", "n-2", "Rotate the Codex token now or after the Execute window?", 45),
  ],
  notifyMe: [NOTIFY_ME, DUE_REMINDER],
  unread: [
    unreadMessage(
      "r-0",
      "main",
      "Main",
      3,
      "Answer in Main | Encore replied: they can start Monday if you confirm today.",
      true,
    ),
    unreadMessage("r-1", "main", "Main", 18, "Answer in Main | The phone fix landed; restart when convenient."),
    unreadMessage("r-2", "q-2416", QUEST_TITLES["q-2416"]!, 12, "Restart now updates the checkout first."),
    unreadMessage("r-3", "q-2415", QUEST_TITLES["q-2415"]!, 240, "A restart no longer waits on accepted work."),
    {
      sessionId: "playground-attention-worker",
      threadKey: null,
      label: "Redesign the attention navigators",
      timestamp: NOW - 5 * 3_600_000,
    },
  ],
  yourTurn: YOUR_TURN.shown,
});

/**
 * Below the queue, collapsed: one muted prompt, one tracked thread still waiting for a result, and
 * a Your turn put off until tomorrow.
 */
const BACKLOG = buildAttentionBacklog({
  yourTurnSnoozed: YOUR_TURN.snoozed,
  muted: [mutedPrompt("playground-attention-worker", "n-9", "Rename the attention sections now or later?", 300)],
  tracked: [
    {
      sessionId: "playground-attention-leader",
      sessionName: "DevBox takode",
      sessionNum: 2851,
      threadKey: "q-2415",
      title: "q-2415 Restart must not hang waiting for accepted work",
      trackedAt: NOW - 26 * 3_600_000,
      pending: null,
    },
  ],
});

/** An answer its leader marked urgent, as the feed shows it. */
const URGENT_ANSWER: ChatMessage = {
  id: "playground-urgent-answer",
  role: "assistant",
  content: "Encore replied: they can start Monday if you confirm today. Their offer is attached in the thread.",
  timestamp: NOW - 3 * 60_000,
  metadata: {
    threadAnswer: { version: 2, answerUserMessageIds: ["u1"], observedHistoryLength: 1, urgent: true },
  },
};

const VIEWED_TABS = [
  { sessionId: "playground-attention-leader", threadKey: "q-2428", viewedAt: NOW - 10_000 },
  { sessionId: "playground-attention-leader", threadKey: "main", viewedAt: NOW - 3 * 60_000 },
  { sessionId: "playground-attention-worker", threadKey: null, viewedAt: NOW - 9 * 60_000 },
  { sessionId: "playground-attention-leader", threadKey: "q-2416", viewedAt: NOW - 40 * 60_000 },
  { sessionId: "playground-attention-other", threadKey: null, viewedAt: NOW - 2 * 3_600_000 },
];

/**
 * A thread that is both unread and the user's turn (q-3518's roadmap report, marked by the assistant
 * before it was read): one Unread row with a quiet Your turn line, counted once; once read it moves
 * to the Your turn section, beside a mark whose result was already read.
 */
const MIXED_QUEUE = buildNextAttentionQueue({
  needsInput: [],
  notifyMe: [],
  unread: [unreadMessage("r-9", "q-3518", QUEST_TITLES["q-3518"]!, 4, "Report in q-3518 | Game dev roadmap")],
  yourTurn: [
    yourTurn("q-3518", "Choose a first game milestone", 0.05),
    yourTurn(
      "q-3490",
      "Decide whether to adopt the brainstorm's changes to plans A and C",
      5,
      undefined,
      "Sam in #planning: after talking it through with you, plan A goes into Monday's run",
    ),
  ],
});

/** One session's list (the feed's Next chip), shown in place. */
const SESSION_SCOPE = { topicFor: () => null, position: { className: "", style: {} } };

/** The count's states: one number in one colour, or a quiet bell with nothing but muted or tracked things. */
const COUNT_STATES: { label: string; count: AttentionThreadCount | null }[] = [
  { label: "questions", count: { count: 2, kind: "needs-input", questionThreads: 2, threads: 5 } },
  { label: "urgent", count: { count: 3, kind: "urgent", questionThreads: 0, threads: 3 } },
  { label: "results", count: { count: 4, kind: "unread", questionThreads: 0, threads: 4 } },
  { label: "your turn", count: { count: 1, kind: "your-turn", questionThreads: 0, threads: 1 } },
  { label: "only muted", count: null },
];

function CountStates({ cell = false, compact = false }: { cell?: boolean; compact?: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      {COUNT_STATES.map(({ label, count }) => (
        <span key={label} className="flex items-center gap-1.5 text-[10px] text-cc-muted">
          <span
            className={
              cell
                ? "flex items-center divide-x divide-cc-border/60 rounded-lg border border-cc-border/70 bg-cc-card/60"
                : ""
            }
          >
            {cell && <span className="flex h-7 w-8 items-center justify-center text-cc-muted">≡</span>}
            <AttentionCountButton
              state={{ count, questionCue: 0, countCue: 0 }}
              open={false}
              cell={cell}
              compact={compact}
            />
          </span>
          {label}
        </span>
      ))}
    </div>
  );
}

const LEADER_NODE = {
  leader: {
    id: "playground-attention-leader",
    name: "DevBox takode",
    sessionNum: 2851,
    leaderProfilePortrait: LEADER_PROFILE_PORTRAITS[0],
  },
  workers: [],
  reviewers: [],
  spaceId: "playground",
  spaceName: "Takode",
  recentAt: NOW,
} as unknown as RecentSessionNode;
const SESSION_NODE = {
  ...LEADER_NODE,
  leader: { id: "playground-attention-other", name: "Codex login refresh", sessionNum: 2855 },
} as unknown as RecentSessionNode;

/** Rows of the Threads list: a thread with two questions, a session that is no leader's, a quiet muted one. */
const THREAD_ROWS: { row: ThreadRow; step?: string; second?: boolean }[] = [
  {
    row: {
      key: "a",
      leader: LEADER_NODE,
      threadKey: "q-3518",
      questId: "q-3518",
      title: QUEST_TITLES["q-3518"]!,
      counts: { permission: 2, unread: 0, running: 1 },
      group: "needs-input",
      at: NOW,
      activityAt: NOW,
    },
    step: "Pick the first milestone, then the second question",
    second: true,
  },
  {
    row: {
      key: "b",
      leader: SESSION_NODE,
      threadKey: "main",
      questId: null,
      title: "Codex login refresh",
      label: "Session #2855",
      counts: { permission: 1, unread: 0, running: 0 },
      group: "needs-input",
      at: 0,
      activityAt: NOW,
      session: true,
    },
  },
  {
    row: {
      key: "c",
      leader: LEADER_NODE,
      threadKey: "q-2416",
      questId: "q-2416",
      title: QUEST_TITLES["q-2416"]!,
      label: "Muted: Restart now or after the landing?",
      counts: { permission: 0, unread: 0, running: 0 },
      group: "idle",
      at: 0,
      activityAt: NOW,
    },
  },
];

/** The list with a working Next: the "Next" marker and position move through the whole list. */
function InteractiveAttentionList() {
  const { next, goNext, open } = useAttentionNavigator("playground:global-attention", QUEUE, { navigate: false });
  return (
    <div className="max-w-md space-y-2">
      <AttentionListPanel
        inline
        items={QUEUE}
        nextKey={next?.item.key ?? null}
        nextPosition={next ? attentionPlaceIndex(QUEUE, next.item) + 1 : null}
        onClose={() => {}}
        onNext={() => goNext()}
        onOpen={open}
        backlog={BACKLOG}
        session={SESSION_SCOPE}
        threadsOverride={{
          titleFor: (_sessionId, threadKey) => QUEST_TITLES[threadKey],
          hasThreadTabs: (sessionId) => sessionId === "playground-attention-leader",
        }}
      />
    </div>
  );
}

/**
 * The assistant's labels for the realistic queue, as a leader's tab projection carries them: a
 * question a quest is paused on, a one-line decision (the Your turn roadmap), an errand with a stated
 * time today, and an unread thread judged before its newest answer (it keeps that judgment's place).
 */
const PLAYGROUND_TRIAGE: Record<string, AttentionTriage> = {
  // A quest paused on it: Your turn, blocked.
  "n-1": {
    label: { effort: "think", waits: "agent", step: "Compare the three chip styles in the report", at: NOW },
    paused: true,
  },
  // A one-line decision: a quick next step.
  "q-3518": { label: { effort: "quick", waits: "next", step: "Say which milestone goes first", at: NOW } },
  // A thread's step while its quest round still runs: Still being worked on, until the work settles.
  "q-3490": {
    label: { effort: "errand", waits: "next", step: "After round 2 lands, restart once", at: NOW },
    working: true,
  },
  "q-2415": {
    label: { effort: "errand", waits: "person", step: "Post the drafted note", at: NOW, by: NOW + 2 * 3_600_000 },
  },
  // A progress note: FYI.
  "q-2416": {
    label: { effort: "fyi", waits: "none", step: "Restart now updates the checkout first", at: NOW, through: NOW },
  },
  main: {
    label: { effort: "quick", waits: "none", step: "Restart when convenient", at: NOW, through: NOW - 30 * 60_000 },
  },
};

/** The same list in the assistant order (the setting on): sections, each row's next step and Not now. */
function AssistantOrderList() {
  const assistant = assistantAttentionOrder(
    QUEUE,
    {
      has: (sessionId) => sessionId === "playground-attention-leader",
      triage: (_sessionId, ref) => PLAYGROUND_TRIAGE[ref],
    },
    NOW,
  );
  const items = assistant.queue;
  return (
    <div className="max-w-md">
      <AttentionListPanel
        inline
        items={items}
        nextKey={items[0]?.key ?? null}
        nextPosition={1}
        onClose={() => {}}
        onNext={() => {}}
        onOpen={() => {}}
        session={SESSION_SCOPE}
        threadsOverride={{
          titleFor: (_sessionId, threadKey) => QUEST_TITLES[threadKey],
          hasThreadTabs: (sessionId) => sessionId === "playground-attention-leader",
        }}
        order={{
          mode: "assistant",
          assistant,
          byType: QUEUE,
          onNotNow: () => {},
          current: items[0],
          onNotNowAndNext: () => {},
        }}
      />
    </div>
  );
}

/** Phone top bar mock: ≡, two-line identity and the attention list. */
function PhoneTopBar() {
  return (
    <div className="flex w-[390px] shrink-0 items-center gap-2 rounded-lg border border-cc-border bg-cc-card px-2 py-1.5">
      <span className="h-9 w-9 shrink-0 rounded-lg bg-cc-hover/60" aria-hidden="true" />
      <span className="relative shrink-0" aria-hidden="true">
        <span className="block h-8 w-8 rounded-full bg-cc-hover" />
        <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-cc-success ring-2 ring-cc-card" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13px] font-semibold leading-tight text-cc-fg">
          Remote terminal and host setup cleanup
        </span>
        <span className="text-[11px] leading-tight text-cc-muted">#2851</span>
      </span>
      <AttentionCountButton
        state={{ count: COUNT_STATES[0]!.count, questionCue: 0, countCue: 0 }}
        open={false}
        compact
      />
    </div>
  );
}

export function PlaygroundNextAttentionSection() {
  return (
    <PlaygroundSectionGroup groupId="overview">
      <Section
        title="Attention List, Phone Top Bar and Desktop Navigation"
        description="What needs the user across sessions is one list, the sessions panel's Threads view: every thread something waits on the user in first (one row per thread, in the attention order and, with the Assistant Order setting, its three sections with each row's reason and a Later button), a quiet folded Set aside line for muted and snoozed threads, then a line and every other thread. A count opens that same list as a card under it, alone: beside ≡ while the desktop panel is closed or folded, in the panel's view row while it shows Spaces or Recent, at the top bar's right on phones, and nowhere while the docked panel already shows Threads. The count is the bell and one number in one colour: while a question waits it counts the threads with a question (amber), otherwise every waiting thread (red when an urgent answer leads, blue for results, plain for Your turn only); with only muted or snoozed things it is a quiet bell. A row opens its thread at what waits there; with two questions in one thread its count opens the second. Right-click or long-press a row for the actions of what waits there (Mute, Cancel snooze, Acknowledge, Stop tracking, Dismiss a Your turn), then Not now (or Bring back from Later), then the thread's own. The Next Item Across Sessions shortcut walks the same order. Each session's Next chip keeps its own list of that session (below). On desktop the sidebar header carries Back and Forward, which walk browser history and fade when there is no step, and Recently viewed, which lists the sessions and leader tabs viewed in this browser, newest first."
      >
        <div className="grid gap-4" data-testid="playground-next-attention">
          <Card label="Attention count (the bell and one number in one colour: amber counts threads with a question, red leads with an urgent answer, blue counts every waiting thread, plain for Your turn only; the bell alone when only muted or snoozed things remain). Joined to ≡ on desktop, on its own in the panel's view row, and the phone's larger square">
            <div className="space-y-2">
              <CountStates cell />
              <CountStates />
              <CountStates compact />
            </div>
          </Card>
          <Card label="Threads list rows: two questions in one thread (the count opens the second), a session that is no leader's, and a muted one in the folded Set aside line">
            <div className="w-[300px] space-y-0.5 rounded-xl border border-cc-border bg-cc-sidebar p-1.5">
              {THREAD_ROWS.map(({ row, step, second }) => (
                <ThreadRowButton
                  key={row.key}
                  row={row}
                  waiting={row.group !== "idle"}
                  {...(step ? { step } : {})}
                  current={false}
                  onOpen={() => {}}
                  {...(second ? { onOpenSecond: () => {} } : {})}
                  onOpenMenu={() => {}}
                  onHoverStart={() => {}}
                  onHoverEnd={() => {}}
                />
              ))}
            </div>
          </Card>
          <Card label="Your turn at the bottom of a thread, in the Ready chip's place: the assistant's note, then its actions together at the end (with the Assistant Order setting, Not now beside Dismiss; on a phone they wrap under the note), evidence an agent saw that it looks done, and a menu with Dismiss and Remind me later; snoozed, it says when it comes back">
            <div className="max-w-xl space-y-4">
              <TurnThreadStatusFooter
                statuses={[readyStatus("q-3518", "Roadmap drafted; pick the first milestone")]}
                yourTurn={{
                  sessionId: "playground-attention-leader",
                  threadKey: "q-3518",
                  mark: YOUR_TURN.shown[0]!,
                  // As with the Assistant Order setting on: Not now beside Dismiss.
                  standingPreview: { inLater: false, lookedAt: true },
                }}
                currentThreadKey="q-3518"
              />
              <TurnThreadStatusFooter
                statuses={[]}
                yourTurn={{ sessionId: "playground-attention-leader", threadKey: "q-3490", mark: YOUR_TURN.shown[1]! }}
                currentThreadKey="q-3490"
              />
              <TurnThreadStatusFooter
                statuses={[readyStatus("q-2415", "Both guards compared")]}
                yourTurn={{
                  sessionId: "playground-attention-leader",
                  threadKey: "q-2415",
                  mark: YOUR_TURN.snoozed[0]!,
                }}
                currentThreadKey="q-2415"
              />
              <div className="w-72 rounded-lg border border-cc-border bg-cc-card py-1 shadow-lg">
                <YourTurnNoteHeader mark={YOUR_TURN.shown[0]!} face={plainYourTurnFace(YOUR_TURN.shown[0]!)} />
                <div className="px-3 py-1.5 text-[12px] text-cc-fg">Dismiss</div>
                <div className="px-3 py-1.5 text-[12px] text-cc-fg">Remind me later ›</div>
              </div>
            </div>
          </Card>
          <Card label="Urgent answer in the feed (a leader marked it with [thread:main:A!:u1])">
            <div className="max-w-xl">
              <MessageBubble message={URGENT_ANSWER} />
            </div>
          </Card>
          <Card label="A session's Next chip list with Next (click Next to walk it)">
            <InteractiveAttentionList />
          </Card>
          <Card label="A session's list in the assistant order (Settings > Notifications): Your turn (urgent, blocked, next steps), To read, then Everything else (Later, waiting on agents, FYI); each row's next step and why it sits there, the Your turn badge, Not now or Bring back in the row's menu and Not now beside Next">
            <AssistantOrderList />
          </Card>
          <Card label="Phone width: an unread thread that is also Your turn shows once, under Unread, with a Your turn line (long-press for Dismiss Your turn); a read one sits in Your turn">
            <div className="w-[390px] max-w-full">
              <AttentionListPanel
                inline
                items={MIXED_QUEUE}
                nextKey={MIXED_QUEUE[0]?.key ?? null}
                nextPosition={1}
                onClose={() => {}}
                onNext={() => {}}
                onOpen={() => {}}
                session={SESSION_SCOPE}
                threadsOverride={{
                  titleFor: (_sessionId, threadKey) => QUEST_TITLES[threadKey],
                  hasThreadTabs: (sessionId) => sessionId === "playground-attention-leader",
                }}
              />
            </div>
          </Card>
          <Card label="Phone top bar">
            <div className="overflow-x-auto">
              <PhoneTopBar />
            </div>
          </Card>
          <Card label="Desktop sidebar header: back, forward and Recently viewed (newest first, the tab on screen marked Current)">
            <div className="max-w-sm space-y-3">
              <div className="flex justify-end">
                <NavigationButtons />
              </div>
              <NavigationHistoryPanel
                inline
                onClose={() => {}}
                entriesOverride={VIEWED_TABS}
                sessionsOverride={SESSIONS}
                threadsOverride={{
                  titleFor: (_sessionId, threadKey) => QUEST_TITLES[threadKey],
                  hasThreadTabs: (sessionId) => sessionId === "playground-attention-leader",
                }}
              />
            </div>
          </Card>
          <Card label="Sessions panel global search (desktop and phone), with the desktop lock that folds the panel">
            <div className="flex w-[228px] items-center gap-2">
              <div className="min-w-0 flex-1">
                <SidebarGlobalSearch closePanelOnOpen={false} />
              </div>
              <SidebarLockToggle />
            </div>
          </Card>
          <Card label="Unlocked desktop sessions panel: folded to its top row, which sits in the top bar's row (the rest drops down on hover)">
            <div className="flex h-12 w-[260px] items-center border border-cc-border bg-cc-sidebar px-4">
              <SidebarTitleRow compact />
            </div>
          </Card>
        </div>
      </Section>
    </PlaygroundSectionGroup>
  );
}
