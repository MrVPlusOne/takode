import { LEADER_PROFILE_PORTRAITS } from "../../../shared/leader-profile-portraits.js";
import { Fragment } from "react";
import type { ChatMessage } from "../../types.js";
import { AttentionCountButton } from "../AttentionCount.js";
import type { AttentionThreadCount } from "../../utils/attention-threads.js";
import { LaneLabel, ThreadRowButton } from "../sidebar-threads/ThreadsList.js";
import type { ThreadRow } from "../sidebar-threads/SidebarThreadsMode.js";
import type { RecentSessionNode } from "../../utils/recent-sessions.js";
import { MessageBubble } from "../MessageBubble.js";
import { NavigationButtons } from "../NavigationButtons.js";
import { SearchBoxButton } from "../SearchBoxButton.js";
import { SidebarLockToggle } from "../SidebarFold.js";
import { SidebarTitleRow } from "../SidebarTitleRow.js";
import { SidebarGlobalSearch } from "../SidebarGlobalSearch.js";
import { Card, PlaygroundSectionGroup, Section } from "./shared.js";
import { YourTurnNoteHeader } from "../YourTurnRows.js";
import { ComposerYourTurn } from "../ComposerYourTurn.js";
import { PlaygroundSessionPortraits } from "./PlaygroundSessionPortraits.js";
import {
  PlaygroundComposerQuestions,
  PlaygroundComposerWayBack,
  PlaygroundMessageBox,
} from "./PlaygroundComposerTopLine.js";
import { plainYourTurnFace } from "../../utils/attention-state.js";
import type { YourTurnItem } from "../../utils/your-turn.js";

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

const YOUR_TURN_LINES = [
  // As with the Assistant Order setting on: Later beside Dismiss.
  { threadKey: "q-3518", mark: YOUR_TURN.shown[0]!, standingPreview: { inLater: false, lookedAt: true } },
  { threadKey: "q-3490", mark: YOUR_TURN.shown[1]! },
  { threadKey: "q-2415", mark: YOUR_TURN.snoozed[0]! },
];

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

/** The count's states: one number in one colour, which steps down as the user goes through what waits. */
const COUNT_STATES: { label: string; count: AttentionThreadCount }[] = [
  { label: "questions", count: { count: 2, kind: "needs-input", questionThreads: 2, threads: 5 } },
  { label: "urgent", count: { count: 3, kind: "urgent", questionThreads: 0, threads: 3 } },
  { label: "results", count: { count: 4, kind: "unread", questionThreads: 0, threads: 4 } },
  { label: "your turn", count: { count: 1, kind: "your-turn", questionThreads: 0, threads: 1 } },
  { label: "only FYI left", count: { count: 6, kind: "fyi", questionThreads: 0, threads: 6 } },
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

function unreadRow(key: string, title: string, label: string): ThreadRow {
  return {
    key,
    leader: LEADER_NODE,
    threadKey: key,
    questId: key,
    title,
    label,
    counts: { permission: 0, unread: 1, running: 0 },
    group: "new-results",
    at: 0,
    activityAt: NOW,
  };
}

/** To read's tiers: a report to read first, then two results that ask nothing. */
const TO_READ_ROWS: { row: ThreadRow; lane: "read" | "fyi"; step?: string }[] = [
  {
    row: unreadRow("q-3518", QUEST_TITLES["q-3518"]!, ""),
    lane: "read",
    step: "Read the report, then pick a direction",
  },
  { row: unreadRow("q-2416", QUEST_TITLES["q-2416"]!, "Done, live after the next restart"), lane: "fyi" },
  { row: unreadRow("q-2415", QUEST_TITLES["q-2415"]!, "Landed as you approved"), lane: "fyi" },
];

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
        description="What needs the user across sessions is one list, the sessions panel's Threads view: every thread something waits on the user in first (one row per thread, in the attention order and, with the Assistant Order setting, its sections with each row's reason and a Later button), a quiet folded Set aside line for muted and snoozed threads, then a line and every other thread. A count opens that same list as a card under it, alone: beside ≡ while the desktop panel is closed or folded, in the panel's view row while it shows Spaces or Recent, at the top bar's right on phones, and nowhere while the docked panel already shows Threads. The count is the bell and one number in one colour: while a question waits it counts the threads with a question (amber), otherwise every waiting thread (red when an urgent answer leads, blue for results, plain for Your turn only, light blue when only FYI is left), and it is gone when everything above Other is empty. A row opens its thread at what waits there; with two questions in one thread its count opens the second. Right-click or long-press a row for the actions of what waits there (Mute, Cancel snooze, Acknowledge, Stop tracking, Dismiss a Your turn), then Later (or Bring back), then the thread's own. The Next Item Across Sessions shortcut walks the same order. A leader's Next chip and its Your turn, To read and FYI tabs show the same rows for that leader alone. On desktop the sidebar header carries Back and Forward, which walk browser history and fade when there is no step, and Recently viewed, which lists the threads and sessions viewed last on any device, newest first; a phone has it at the left of the Next chip."
      >
        <div className="grid gap-4" data-testid="playground-next-attention">
          <Card label="Attention count (the bell and one number in one colour: amber counts threads with a question, red leads with an urgent answer, blue counts every waiting thread, plain for Your turn only, light blue once only FYI is left; nothing when all is done). Joined to ≡ on desktop, on its own in the panel's view row, and the phone's larger square">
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
          <Card label="A session's picture in rows and hover cards: a leader's portrait; for a worker, its leader's with a worker mark; for a session with neither, its backend's logo">
            <PlaygroundSessionPortraits />
          </Card>
          <Card label="To read: a result worth reading; then FYI, results that are just so you know, in a paler blue">
            <div className="w-[300px] space-y-0.5 rounded-xl border border-cc-border bg-cc-sidebar p-1.5">
              <LaneLabel section="read" />
              {TO_READ_ROWS.map(({ row, lane, step }, index) => (
                <Fragment key={row.key}>
                  {lane === "fyi" && TO_READ_ROWS[index - 1]?.lane !== "fyi" && <LaneLabel section="fyi" />}
                  <ThreadRowButton
                    row={row}
                    waiting
                    lane={lane}
                    {...(step ? { step, kind: "read" as const } : {})}
                    current={false}
                    onOpen={() => {}}
                    onOpenMenu={() => {}}
                    onHoverStart={() => {}}
                    onHoverEnd={() => {}}
                  />
                </Fragment>
              ))}
            </div>
          </Card>
          <Card label="The message box's top line. Your turn: the assistant's note in two rows at most, then Later (with the Assistant Order setting; in the menu on a phone) and Dismiss; with evidence an agent saw that it looks done; put off, quiet and saying so; and its menu, with the note in full">
            <div className="max-w-xl space-y-4">
              {YOUR_TURN_LINES.map((line) => (
                <PlaygroundMessageBox key={line.threadKey}>
                  <ComposerYourTurn sessionId="playground-attention-leader" {...line} />
                </PlaygroundMessageBox>
              ))}
              <div className="w-72 rounded-lg border border-cc-border bg-cc-card py-1 shadow-lg">
                <YourTurnNoteHeader mark={YOUR_TURN.shown[0]!} face={plainYourTurnFace(YOUR_TURN.shown[0]!)} />
                <div className="px-3 py-1.5 text-[12px] text-cc-fg">Dismiss</div>
                <div className="px-3 py-1.5 text-[12px] text-cc-fg">Remind me later ›</div>
              </div>
            </div>
          </Card>
          <Card label="The message box's top line with open questions whose cards are off screen: one line however many there are, with the count and an arrow to the next. A press goes to the question in the conversation, and there Back returns; Answer unfolds its card here, which scrolls inside a fixed share of the screen. Below: what is left once that question is answered">
            <div className="max-w-xl space-y-3">
              <PlaygroundComposerQuestions />
              <PlaygroundComposerWayBack />
            </div>
          </Card>
          <Card label="Urgent answer in the feed (a leader marked it with [thread:main:A!:u1])">
            <div className="max-w-xl">
              <MessageBubble message={URGENT_ANSWER} />
            </div>
          </Card>
          <Card label="Phone top bar">
            <div className="overflow-x-auto">
              <PhoneTopBar />
            </div>
          </Card>
          <Card label="Desktop sidebar header: back, forward and Recently viewed; and the list's rows, each with when you last viewed it (on a phone its clock is at the left of the Next chip)">
            <div className="max-w-sm space-y-3">
              <div className="flex justify-end">
                <NavigationButtons />
              </div>
              <div className="space-y-0.5 rounded-xl border border-cc-border bg-cc-sidebar p-1.5">
                {THREAD_ROWS.map(({ row }, index) => (
                  <ThreadRowButton
                    key={row.key}
                    row={row}
                    waiting={row.group !== "idle"}
                    viewedAt={NOW - (index * 40 + 3) * 60_000}
                    current={false}
                    onOpen={() => {}}
                    onOpenMenu={() => {}}
                    onHoverStart={() => {}}
                    onHoverEnd={() => {}}
                  />
                ))}
              </div>
            </div>
          </Card>
          <Card label="The search box on a leader's Home">
            <SearchBoxButton label="Search this leader…" tall onClick={() => {}} testId="playground-home-search" />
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
