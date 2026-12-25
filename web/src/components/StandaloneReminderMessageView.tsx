import { useRef } from "react";
import type { ChatMessage, SessionNotification } from "../types.js";
import type { SearchHighlightInfo } from "../hooks/use-message-search-highlight.js";
import { buildNeedsInputResolutionNoticeViewModel } from "../utils/needs-input-resolution-notice.js";
import { buildNeedsInputReminderViewModel } from "../utils/needs-input-reminder.js";
import { buildQuestThreadReminderViewModel } from "../utils/quest-thread-reminder.js";
import {
  buildSystemReminderViewModel,
  isStandaloneReminderMessage,
  type SystemReminderViewModel,
} from "../utils/standalone-reminder-message.js";
import { buildThreadRoutingReminderViewModel } from "../utils/thread-routing-reminder.js";
import { useStore } from "../store.js";
import { celebrationAnchor, playCheckPop, usePlayOnArrival } from "./completion-celebration.js";
import { playScenicMoment } from "../scenic/scenic-moments.js";
import { HighlightedText } from "./HighlightedText.js";
import { InjectedMessageChip, InjectedMessageRow } from "./InjectedMessageChip.js";
import {
  BellIcon,
  BookIcon,
  ChatIcon,
  ClockIcon,
  LandingIcon,
  LockIcon,
  RestartIcon,
  TerminalIcon,
  WarningIcon,
  BatchIcon,
  CouncilIcon,
} from "./InjectedMessageIcons.js";
import { MarkdownContent } from "./MarkdownContent.js";
import type { QuestLinkSurface } from "./quest-link-surface.js";
import {
  NeedsInputReminderView,
  NeedsInputResolutionNoticeView,
  QuestThreadReminderView,
  ThreadRoutingReminderView,
} from "./MessageReminderViews.js";

export { isStandaloneReminderMessage };

export function StandaloneReminderMessageView({
  message,
  sessionId,
  showTimestamp,
  searchHighlight,
  questLinkSurface = "legacy",
}: {
  message: ChatMessage;
  sessionId?: string;
  showTimestamp: boolean;
  searchHighlight?: SearchHighlightInfo;
  questLinkSurface?: QuestLinkSurface;
}) {
  const notifications = useStore((s) => (sessionId ? s.sessionNotifications.get(sessionId) : undefined));
  const body = buildStandaloneReminderBody(message, notifications, searchHighlight, sessionId, questLinkSurface);
  if (!body) return null;

  return (
    <InjectedMessageRow timestamp={message.timestamp} showTimestamp={showTimestamp}>
      {body}
    </InjectedMessageRow>
  );
}

function buildStandaloneReminderBody(
  message: ChatMessage,
  notifications: ReadonlyArray<SessionNotification> | undefined,
  searchHighlight: SearchHighlightInfo | undefined,
  sessionId: string | undefined,
  questLinkSurface: QuestLinkSurface,
) {
  const threadRoutingReminder = buildThreadRoutingReminderViewModel(message);
  if (threadRoutingReminder) return <ThreadRoutingReminderView reminder={threadRoutingReminder} />;

  const questThreadReminder = buildQuestThreadReminderViewModel(message);
  if (questThreadReminder) return <QuestThreadReminderView reminder={questThreadReminder} />;

  const needsInputReminder = buildNeedsInputReminderViewModel(message, notifications);
  if (needsInputReminder) return <NeedsInputReminderView reminder={needsInputReminder} />;

  const needsInputResolutionNotice = buildNeedsInputResolutionNoticeViewModel(message);
  if (needsInputResolutionNotice) {
    return <NeedsInputResolutionNoticeView notice={needsInputResolutionNotice} />;
  }

  const systemReminder = buildSystemReminderViewModel(message);
  if (systemReminder) {
    return (
      <SystemReminderChip
        reminder={systemReminder}
        message={message}
        searchHighlight={searchHighlight}
        sessionId={sessionId}
        questLinkSurface={questLinkSurface}
      />
    );
  }
  return null;
}

function SystemReminderChip({
  reminder,
  message,
  searchHighlight,
  sessionId,
  questLinkSurface,
}: {
  reminder: SystemReminderViewModel;
  message: ChatMessage;
  searchHighlight?: SearchHighlightInfo;
  sessionId?: string;
  questLinkSurface: QuestLinkSurface;
}) {
  // A change that lands while the user watches gets a check popping on its "landed" badge.
  const badgeRef = useRef<HTMLSpanElement>(null);
  const landed = reminder.kind === "landing-queue" && reminder.badge === "landed";
  usePlayOnArrival(landed ? `landed:${message.id}` : null, message.timestamp, () => {
    playCheckPop(celebrationAnchor(badgeRef.current));
    playScenicMoment({ kind: "landed" }, badgeRef.current);
  });
  return (
    <InjectedMessageChip
      title={reminder.title}
      summary={reminder.summary}
      meta={reminder.meta}
      badge={reminder.badge}
      badgeRef={badgeRef}
      tone={reminder.tone}
      icon={<SystemReminderIcon kind={reminder.kind} />}
      testId="standalone-system-reminder-chip"
      kind={reminder.kind}
      searchHighlight={searchHighlight}
    >
      {reminder.detailFacts.length > 0 && (
        <dl
          className="mb-1.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-[12px] leading-snug"
          data-testid="system-reminder-detail-facts"
        >
          {reminder.detailFacts.map((fact) => (
            <div key={fact.label} className="contents">
              <dt className="text-cc-muted">{fact.label}</dt>
              <dd className="min-w-0 break-words text-cc-fg/85">
                {searchHighlight?.query ? (
                  <HighlightedText
                    text={fact.value}
                    query={searchHighlight.query}
                    mode={searchHighlight.mode}
                    isCurrent={searchHighlight.isCurrent}
                  />
                ) : (
                  fact.value
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <MarkdownContent
        text={reminder.detailContent}
        variant="conservative"
        sessionId={sessionId}
        searchHighlight={searchHighlight}
        questLinkSurface={questLinkSurface}
      />
    </InjectedMessageChip>
  );
}

function SystemReminderIcon({ kind }: { kind: SystemReminderViewModel["kind"] }) {
  if (kind === "resource-lease" || kind === "memory-lock") return <LockIcon />;
  if (kind === "landing-queue") return <LandingIcon />;
  if (
    kind === "long-sleep-guard" ||
    kind === "session-recovery" ||
    kind === "memory-guard" ||
    kind === "disk-space" ||
    kind === "request-cut"
  )
    return <WarningIcon />;
  if (kind === "skills-changed" || kind === "instructions-changed") return <BookIcon />;
  if (kind === "command-finished" || kind === "command-overrun" || kind === "command-stopped") return <TerminalIcon />;
  if (kind === "slack-updates" || kind === "reply-language") return <ChatIcon />;
  if (kind === "waiting-check" || kind === "working-ahead") return <ClockIcon />;
  if (kind === "stalled-attention") return <BellIcon />;
  if (kind === "batch") return <BatchIcon />;
  if (kind === "council") return <CouncilIcon />;
  return <RestartIcon />;
}
