import type { ThreadMonitoringEntry } from "../../../shared/thread-monitoring.js";
import { LEADER_PROFILE_PORTRAITS } from "../../../shared/leader-profile-portraits.js";
import { useAttentionNavigator } from "../../hooks/useAttentionNavigator.js";
import type { ChatMessage, SessionNotification } from "../../types.js";
import { attentionPlaceIndex, buildAttentionBacklog, buildNextAttentionQueue } from "../../utils/next-attention.js";
import { AttentionListPill, AttentionListPanel } from "../GlobalAttentionMenu.js";
import { MessageBubble } from "../MessageBubble.js";
import { NavigationButtons, NavigationHistoryPanel } from "../NavigationButtons.js";
import { SidebarLockToggle } from "../SidebarFold.js";
import { SidebarTitleRow } from "../SidebarTitleRow.js";
import { SidebarGlobalSearch } from "../SidebarGlobalSearch.js";
import { Card, PlaygroundSectionGroup, Section } from "./shared.js";
import { YourMoveNoteHeader } from "../YourMoveRows.js";
import { TurnThreadStatusFooter } from "../MessageFeedThreadStatus.js";
import type { LeaderThreadStatus } from "../../../shared/thread-status-marker.js";
import type { YourMoveItem } from "../../utils/your-move.js";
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
 * Threads whose next step is the user's: a Scribe's note each; one an agent saw evidence is done
 * (Looks done beside Dismiss), one put off until tomorrow.
 */
function yourMove(
  threadKey: string,
  note: string,
  hoursAgo: number,
  snoozedHours?: number,
  looksDone?: string,
): YourMoveItem {
  return {
    key: `your-move:playground-attention-leader:${threadKey}`,
    sessionId: "playground-attention-leader",
    threadKey,
    note,
    setAt: NOW - hoursAgo * 3_600_000,
    messageId: `mock-${threadKey}`,
    ...(snoozedHours ? { snoozedUntil: NOW + snoozedHours * 3_600_000 } : {}),
    ...(looksDone ? { looksDone } : {}),
  };
}
const YOUR_MOVE = {
  shown: [
    yourMove("q-3518", "Choose a first game milestone", 46),
    yourMove(
      "q-3490",
      "Decide whether to adopt the brainstorm's changes to plans A and C",
      5,
      undefined,
      "Sam in #planning: after talking it through with you, plan A goes into Monday's run",
    ),
  ],
  snoozed: [yourMove("q-2415", "Pick which restart guard to keep", 20, 16)],
};

/**
 * A realistic cross-session queue: questions, an answer the leader marked urgent, a reminder that
 * came due, unread answers by thread (Main and two quests), a watched quest's result, and two
 * threads that are the user's move.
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
  yourMove: YOUR_MOVE.shown,
});

/**
 * Below the queue, collapsed: one muted prompt, one tracked thread still waiting for a result, and
 * a Your move put off until tomorrow.
 */
const BACKLOG = buildAttentionBacklog({
  yourMoveSnoozed: YOUR_MOVE.snoozed,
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
 * A thread that is both unread and the user's move (q-3518's roadmap report, marked by the Scribe
 * before it was read): one Unread row with a quiet Your move line, counted once; once read it moves
 * to the Your move section, beside a mark whose result was already read.
 */
const MIXED_QUEUE = buildNextAttentionQueue({
  needsInput: [],
  notifyMe: [],
  unread: [unreadMessage("r-9", "q-3518", QUEST_TITLES["q-3518"]!, 4, "Report in q-3518 | Game dev roadmap")],
  yourMove: [
    yourMove("q-3518", "Choose a first game milestone", 0.05),
    yourMove(
      "q-3490",
      "Decide whether to adopt the brainstorm's changes to plans A and C",
      5,
      undefined,
      "Sam in #planning: after talking it through with you, plan A goes into Monday's run",
    ),
  ],
});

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
        sessionsOverride={SESSIONS}
        threadsOverride={{
          titleFor: (_sessionId, threadKey) => QUEST_TITLES[threadKey],
          hasThreadTabs: (sessionId) => sessionId === "playground-attention-leader",
        }}
      />
    </div>
  );
}

/**
 * The Scribes' labels for the realistic queue, as a leader's tab projection carries them: a
 * question that needs reading, a one-line decision (the Your move roadmap), an errand with a stated
 * time today, and an unread thread judged before its newest answer (so it sorts as new again).
 */
const PLAYGROUND_TRIAGE: Record<string, AttentionTriage> = {
  // Not looked at yet, a quest paused on it: top of New.
  "n-1": {
    label: { effort: "think", waits: "agent", step: "Compare the three chip styles in the report", at: NOW },
    paused: true,
  },
  // Looked at and left: Quick.
  "q-3518": { label: { effort: "quick", waits: "next", step: "Say which milestone goes first", at: NOW } },
  // Its step waits on a quest round still running: Waiting on agents.
  "q-3490": {
    label: { effort: "errand", waits: "not-yet", step: "After round 2 lands, restart once", at: NOW },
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

/** The same list in the assistant order (the setting on): lanes, each row's next step and Not now. */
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
        sessionsOverride={SESSIONS}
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
      <AttentionListPill count={2} topKind="needs-input" compact />
    </div>
  );
}

export function PlaygroundNextAttentionSection() {
  return (
    <PlaygroundSectionGroup groupId="overview">
      <Section
        title="Attention List, Phone Top Bar and Desktop Navigation"
        description="The top-bar count opens everything across sessions that needs the user, grouped as needs-input prompts, then Notify Me results, then unread results (newest first in each group); tapping a row opens it. A row's second line names the thread tab it belongs to (quest ID and tab title, or Main, then the session number and age) and otherwise its session; Notify Me rows lead with the result, unread rows with the unread result itself (the answer, report or finished quest), never a later Thread Ready summary. Rows have no buttons of their own; right-click or long-press a row for the actions that fit its kind (Mute and Remind me later for prompts, Acknowledge and Stop tracking for Notify Me, and Mark as read). Next in the list (and the Next Item Across Sessions shortcut) walks the whole list into the lower groups and wraps; the row it opens next is marked. No banner says where a step went: the session and tab it opens show that. Answers a leader marks urgent ([thread:q-N:A!]) get their own Urgent section right after the questions, one row each with a red exclamation mark, and turn the pill red when they lead the list. The pill takes the color of the most urgent kind waiting; while a prompt is open it counts only the open prompts, otherwise everything in the list. Last in the list comes Your move: threads whose next step is the user's, each with its Scribe's note and a Dismiss button; they count and Next visits them, but they never sound or alert, and with nothing else waiting the pill shows them in a quiet grey. Below that, collapsed and skipped by Next, sit Muted questions, tracked Notify Me threads with no result yet and Snoozed; with only those, the pill is a quiet bell without a count. The top bar keeps only ≡, the title and this list (leaders also get the Board button); diffs open from the quest banner chip. On desktop the sidebar header carries Back and Forward, which walk browser history and fade when there is no step, and Recently viewed, which lists the sessions and leader tabs viewed in this browser, newest first."
      >
        <div className="grid gap-4" data-testid="playground-next-attention">
          <Card label="Attention list pill (desktop and phone; amber counts only open questions, red leads with an urgent answer, blue counts everything waiting, grey with the Your move arrow when only threads that are the user's move remain, quiet bell when only muted or tracked items remain)">
            <div className="flex items-center gap-3">
              <AttentionListPill count={1} topKind="needs-input" />
              <AttentionListPill count={2} topKind="unread" />
              <AttentionListPill count={3} topKind="urgent" />
              <AttentionListPill count={2} topKind="needs-input" compact open />
              <AttentionListPill count={1} topKind="notify-me" compact />
              <AttentionListPill count={0} topKind={undefined} />
              <AttentionListPill count={2} topKind="your-move" />
            </div>
          </Card>
          <Card label="Your move at the bottom of a thread, in the Ready chip's place: the Scribe's note, evidence an agent saw that it looks done, Dismiss on the chip, and a menu with Dismiss and Remind me later; snoozed, it says when it comes back">
            <div className="max-w-xl space-y-4">
              <TurnThreadStatusFooter
                statuses={[readyStatus("q-3518", "Roadmap drafted; pick the first milestone")]}
                yourMove={{ sessionId: "playground-attention-leader", threadKey: "q-3518", mark: YOUR_MOVE.shown[0]! }}
                currentThreadKey="q-3518"
              />
              <TurnThreadStatusFooter
                statuses={[]}
                yourMove={{ sessionId: "playground-attention-leader", threadKey: "q-3490", mark: YOUR_MOVE.shown[1]! }}
                currentThreadKey="q-3490"
              />
              <TurnThreadStatusFooter
                statuses={[readyStatus("q-2415", "Both guards compared")]}
                yourMove={{
                  sessionId: "playground-attention-leader",
                  threadKey: "q-2415",
                  mark: YOUR_MOVE.snoozed[0]!,
                }}
                currentThreadKey="q-2415"
              />
              <div className="w-72 rounded-lg border border-cc-border bg-cc-card py-1 shadow-lg">
                <YourMoveNoteHeader mark={YOUR_MOVE.shown[0]!} />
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
          <Card label="Attention list with Next (click Next to walk it)">
            <InteractiveAttentionList />
          </Card>
          <Card label="Assistant order (Settings > Notifications): Now, New (not looked at yet, paused work first), what was looked at under Quick, Errands and Think, then Waiting on agents and FYI; each row's next step, paused, the Your move badge, Not now and Bring to top in the row's menu and Not now beside Next">
            <AssistantOrderList />
          </Card>
          <Card label="Phone width: an unread thread that is also Your move shows once, under Unread, with a Your move line (long-press for Dismiss Your move); a read one sits in Your move">
            <div className="w-[390px] max-w-full">
              <AttentionListPanel
                inline
                items={MIXED_QUEUE}
                nextKey={MIXED_QUEUE[0]?.key ?? null}
                nextPosition={1}
                onClose={() => {}}
                onNext={() => {}}
                onOpen={() => {}}
                sessionsOverride={SESSIONS}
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
