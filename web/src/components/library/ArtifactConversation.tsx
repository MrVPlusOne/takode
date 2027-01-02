import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { ARTIFACT_KIND_LABELS, type ArtifactDetail, type ArtifactSession } from "../../../shared/artifact-library.js";
import type { AnnotationArtifact } from "../../../shared/conversation-annotations.js";
import { threadApi } from "../../api/threads.js";
import { sideComposerDraftKey } from "../../draft-sync-bridge.js";
import { useTextSelection } from "../../hooks/useTextSelection.js";
import { useStore } from "../../store.js";
import { rememberThreads, useArtifactThread } from "../../utils/leader-threads.js";
import { setRememberedFolded, useRememberedFold } from "../../utils/remembered-folds.js";
import { holdSessionConnection } from "../../ws.js";
import type { AnnotationEditorState, SdkSessionInfo } from "../../types.js";
import { AnnotationSourceMarkers } from "../AnnotationSourceMarkers.js";
import { resolveAnnotationRange } from "../annotation-passages.js";
import { artifactElement } from "../use-annotation-source-navigation.js";
import { Composer } from "../Composer.js";
import { ContextMenu, useMenuButton } from "../ContextMenu.js";
import { ComposerFeedLayout } from "../ComposerFeedLayout.js";
import { ComposerTargetContext } from "../composer-target.js";
import { PassageReadAloudPlayer } from "../ReadAloudPlayer.js";
import { SelectionContextMenu } from "../SelectionContextMenu.js";
import { SplitHandle, useSplitWidth } from "../SplitHandle.js";
import { SideConversation } from "../side-column/SideConversation.js";
import { SideSession } from "../side-column/SideSession.js";
import { LeaderName } from "../side-column/SideChatLeaders.js";
import { ThreadOriginName } from "../side-column/thread-names.js";
import { NewThreadIcon } from "./library-icons.js";
import { chooseChatSession, moveArtifactComments, useChosenChatSession } from "./artifact-chat-target.js";

/**
 * The narrowest the artifact gets beside its side chat: a slide deck still shows its 16:9 stage
 * (640 pixels wide) inside the column's padding. With less room the chat goes over the artifact
 * instead of squeezing it.
 */
const ARTIFACT_MIN_WIDTH = 720;
/** Narrower than this (a phone, a narrow side column), the side chat sits under the artifact. */
const OVER_MIN_WIDTH = 900;

/** Where the side chat sits: beside the artifact, over its right side, or under it. */
type ChatPlacement = "beside" | "over" | "under";

const PLACEMENT_CLASSES: Record<ChatPlacement, string> = {
  beside: "min-h-0 w-[var(--split-w)] shrink-0 border-l border-cc-border",
  over: "absolute inset-y-0 right-0 z-10 w-[var(--split-w)] border-l border-cc-border bg-cc-bg shadow-2xl",
  under: "h-[55%] shrink-0 border-t border-cc-border",
};

/**
 * An artifact's side chat, opened from the artifact's view (its button, or the first comment on its
 * text). It is with one of the sessions tied to the artifact (`ArtifactDetail.sessions`): by default
 * the session the shown version came from, so comments reach the session that wrote it, as they do in
 * that session's own conversation; the title bar's picker switches to another (a leader that shared
 * it, say), remembered per artifact. With a leader it is a thread about the artifact; with any other
 * session it is that session's own conversation. When none of them is live (archived, or not
 * listed), the artifact takes no comments.
 */
export function useArtifactSideChat(detail: ArtifactDetail, version: number) {
  const source = detail.versions.find((entry) => entry.n === version)?.source ?? detail.latest.source;
  const related = useMemo<ArtifactSession[]>(
    () => detail.sessions ?? [{ sessionId: source.sessionId, relation: "wrote", threadKey: source.threadKey }],
    [detail.sessions, source.sessionId, source.threadKey],
  );
  const roles = useStore(
    useShallow((state) => related.map((entry) => sessionRole(state.sdkSessions, entry.sessionId))),
  );
  const choices = useMemo(
    () => related.flatMap((entry, index) => (roles[index] === "leader" || roles[index] === "session" ? [entry] : [])),
    [related, roles],
  );
  const chosen = useChosenChatSession(detail.id);
  const target =
    choices.find((entry) => entry.sessionId === chosen) ??
    choices.find((entry) => entry.sessionId === source.sessionId) ??
    choices[0];
  const loading = roles.includes("loading");
  const role = target ? (roles[related.indexOf(target)] as "leader" | "session") : loading ? "loading" : "gone";
  const available = !!target;
  // Closed until asked for, then remembered per artifact, so reopening it shows the chat again.
  const [closed, toggle] = useRememberedFold(sideChatFoldId(detail.id), true);
  return {
    sessionId: target?.sessionId ?? source.sessionId,
    role,
    startedFrom: target?.threadKey ?? source.threadKey,
    choices,
    choose: (sessionId: string) => chooseChatSession(detail.id, sessionId),
    available,
    open: available && !closed,
    toggle,
  };
}

/**
 * Whether a session is a live leader, another live session, or gone (archived, or not among the
 * listed sessions). Nothing is decided before the session list has loaded.
 */
function sessionRole(sessions: SdkSessionInfo[], sessionId: string): "leader" | "session" | "gone" | "loading" {
  const session = sessions.find((candidate) => candidate.sessionId === sessionId);
  if (session && !session.archived) return session.isOrchestrator ? "leader" : "session";
  return sessions.length > 0 ? "gone" : "loading";
}

function sideChatFoldId(artifactId: string): string {
  return `artifact-side-chat:${artifactId}`;
}

/** The header button that opens and closes an artifact's side chat. */
export function ArtifactSideChatButton({ detail, version }: { detail: ArtifactDetail; version: number }) {
  const { available, open, toggle } = useArtifactSideChat(detail, version);
  if (!available) return null;
  const label = open ? "Close the side chat" : `Ask about this ${kindName(detail)}`;
  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={open}
      aria-label={label}
      title={label}
      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg hover:bg-cc-hover ${open ? "text-cc-primary" : "text-cc-muted hover:text-cc-fg"}`}
      data-testid="artifact-side-chat-button"
    >
      <NewThreadIcon className="h-4 w-4" />
    </button>
  );
}

/**
 * An artifact's text with its side chat. Selected text can be commented on; the comment names the
 * artifact, goes to the side chat's message box and opens the side chat. With a leader, the chat is
 * the artifact's thread with it once a first message started it, and an empty new thread before
 * (nothing is created until then); with another session, it is that session's conversation. When
 * the session is gone, a note says why the text takes no comments. The chat sits beside the
 * artifact when both fit, else over the artifact's right side, and under it on a phone or in a
 * narrow column. `onChatWidth` hears the room the open chat
 * takes beside the artifact, so the page can grow by that much instead of narrowing the artifact.
 */
export function ArtifactConversation({
  detail,
  version,
  onChatWidth,
  children,
}: {
  detail: ArtifactDetail;
  /** The version on screen; comments name it. */
  version: number;
  /** The open side chat's width in pixels, 0 while closed. */
  onChatWidth?: (width: number) => void;
  children: ReactNode;
}) {
  const { sessionId, role, startedFrom, choices, choose, available, open, toggle } = useArtifactSideChat(
    detail,
    version,
  );
  const leader = role === "leader";
  const threadKey = useArtifactThread(sessionId, detail.id, leader);
  // The chat reads and sends over its session's connection, whatever the main view (if any) shows. The
  // other sessions it can switch to stay connected too, so their drafts are here when comments move.
  const choiceIds = choices.map((entry) => entry.sessionId).join(",");
  useEffect(() => {
    const releases = choiceIds ? choiceIds.split(",").map((id) => holdSessionConnection(id)) : [];
    return () => releases.forEach((release) => release());
  }, [choiceIds]);
  // Another session's comments go to its own message box, as in its conversation.
  const draftKey = leader ? sideComposerDraftKey(sessionId, threadKey ?? `artifact:${detail.id}`) : sessionId;
  // Switching to another session takes the unsent comments on this artifact along, once the new
  // chat's message box is known (a leader's thread about the artifact, once its threads are loaded).
  const [movingFrom, setMovingFrom] = useState<string | null>(null);
  const settled = role === "session" || (leader && threadKey !== undefined);
  useEffect(() => {
    if (!movingFrom || !settled) return;
    moveArtifactComments(detail.id, movingFrom, draftKey);
    setMovingFrom(null);
  }, [movingFrom, settled, draftKey, detail.id]);
  const chatChoices = useChatChoices(choices);
  const switchTo = (next: string) => {
    if (next === sessionId) return;
    setMovingFrom((pending) => pending ?? draftKey);
    choose(next);
  };
  // A comment started on the text opens the chat, where it is sent from. Its editor belongs to the
  // chat's message box, so it opens once that box is on screen.
  const [pendingEditor, setPendingEditor] = useState<AnnotationEditorState | null>(null);
  const comment = useCallback(
    (editor: AnnotationEditorState) => {
      if (open) {
        useStore.getState().setAnnotationEditor(editor);
        return;
      }
      setPendingEditor(editor);
      setRememberedFolded(sideChatFoldId(detail.id), false);
    },
    [open, detail.id],
  );

  const artifact = useMemo<AnnotationArtifact>(
    () => ({ id: detail.id, version, title: detail.title }),
    [detail.id, version, detail.title],
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const split = useSplitWidth("artifact-side-chat", {
    defaultWidth: 440,
    min: 320,
    max: 760,
    side: "right",
    share: true,
    keepUncovered: 480,
  });
  const width = useWidth(rootRef);
  const placement: ChatPlacement =
    width - split.width >= ARTIFACT_MIN_WIDTH ? "beside" : width >= OVER_MIN_WIDTH ? "over" : "under";
  // Before paint, so the page grows with the chat (and with a drag of its divider) in one step.
  useLayoutEffect(() => {
    onChatWidth?.(open ? split.width : 0);
    return () => onChatWidth?.(0);
  }, [onChatWidth, open, split.width]);
  const kind = kindName(detail);

  const text = available ? (
    <ComposerTargetContext.Provider value={draftKey}>
      <SelectableArtifact artifact={artifact} sessionId={sessionId} onComment={comment}>
        {children}
      </SelectableArtifact>
    </ComposerTargetContext.Provider>
  ) : (
    <>
      {role === "gone" && (
        <p className="pb-1 pt-2 text-[13px] text-cc-muted" data-testid="artifact-comments-off">
          This {kind} can't take comments: the session it came from is archived.
        </p>
      )}
      {children}
    </>
  );
  const chat = open ? (
    <>
      <SideChatTitleBar choices={chatChoices} current={sessionId} onChoose={switchTo} onClose={toggle} />
      <div className="min-h-0 flex-1">
        {pendingEditor && <OpenCommentEditor editor={pendingEditor} onOpened={() => setPendingEditor(null)} />}
        {!leader ? (
          <SideSession sessionId={sessionId} />
        ) : threadKey ? (
          <SideConversation leaderId={sessionId} threadKey={threadKey} />
        ) : (
          <NewArtifactThread
            leaderId={sessionId}
            startedFrom={startedFrom}
            artifact={artifact}
            kind={kind}
            draftKey={draftKey}
          />
        )}
      </div>
    </>
  ) : null;

  // One element for every placement (React keeps them), so the width stays measured and a drag of
  // the divider goes on when the chat moves between beside and over.
  return (
    <div
      ref={rootRef}
      className={`relative flex min-h-0 flex-1 ${placement === "under" ? "flex-col" : "flex-row"}`}
      data-testid="artifact-conversation"
    >
      {/* A stable gutter: a slide deck sizes itself to this width, and a scrollbar coming and going
          with its height would resize it for ever. */}
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 pb-6 [scrollbar-gutter:stable]">{text}</div>
      {chat && (
        <div
          className={`flex ${PLACEMENT_CLASSES[placement]}`}
          style={placement === "under" ? undefined : split.style}
          data-testid="artifact-side-chat"
          data-placement={placement}
        >
          <SplitHandle
            label="Resize the side chat"
            className={placement === "under" ? "hidden" : "block"}
            {...split.handleProps}
          />
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">{chat}</div>
        </div>
      )}
    </div>
  );
}

/**
 * Opens a comment's editor in the side chat that just opened for it. It runs as part of the chat,
 * after the chat's message box (which shows the editor) is in place.
 */
function OpenCommentEditor({ editor, onOpened }: { editor: AnnotationEditorState; onOpened: () => void }) {
  useEffect(() => {
    // Opening the chat moved the text, so the editor goes by its passage's new place.
    const root = editor.annotation.artifact ? artifactElement(editor.annotation.artifact.id) : undefined;
    const passage = root ? resolveAnnotationRange(root, editor.annotation)?.getBoundingClientRect() : undefined;
    useStore
      .getState()
      .setAnnotationEditor(passage ? { ...editor, position: { x: passage.left, y: passage.bottom + 12 } } : editor);
    onOpened();
  }, [editor, onOpened]);
  return null;
}

const RELATION_LABELS: Record<ArtifactSession["relation"], string> = {
  wrote: "wrote it",
  shared: "shared it",
  leads: "leader",
};

/** A session the side chat can be with, named for the picker. */
export interface ChatChoice {
  sessionId: string;
  /** "#3911 Garden planner sketches". */
  name: string;
  relation: ArtifactSession["relation"];
}

function useChatChoices(choices: ArtifactSession[]): ChatChoice[] {
  const names = useStore(
    useShallow((state) =>
      choices.map((entry) => {
        const session = state.sdkSessions.find((candidate) => candidate.sessionId === entry.sessionId);
        return `#${session?.sessionNum ?? ""} ${session?.name ?? ""}`.trim();
      }),
    ),
  );
  return useMemo(
    () =>
      choices.map((entry, index) => ({ sessionId: entry.sessionId, name: names[index]!, relation: entry.relation })),
    [choices, names],
  );
}

/**
 * The side chat's title bar: "Chat with #3483 Model-checker scale-up", the session it is with, and
 * Close. With other sessions to choose from, the title opens a menu of them, each with how it is
 * tied to the artifact.
 */
export function SideChatTitleBar({
  choices,
  current,
  onChoose,
  onClose,
}: {
  choices: ChatChoice[];
  current: string;
  onChoose: (sessionId: string) => void;
  onClose: () => void;
}) {
  const { menu, toggle, close } = useMenuButton();
  const label = `Chat with ${choices.find((choice) => choice.sessionId === current)?.name ?? ""}`;
  return (
    <div className="flex min-h-9 shrink-0 items-center gap-2 border-b border-cc-border pl-4 pr-1 text-[13px] text-cc-muted">
      <NewThreadIcon className="h-3.5 w-3.5 shrink-0" />
      {choices.length < 2 ? (
        <span className="min-w-0 flex-1 truncate">{label}</span>
      ) : (
        <button
          type="button"
          onClick={toggle}
          aria-haspopup="menu"
          aria-expanded={!!menu}
          title="Choose who this side chat is with"
          className="-ml-1 flex min-w-0 flex-1 items-center gap-1 rounded-md px-1 py-0.5 text-left hover:bg-cc-hover hover:text-cc-fg"
          data-testid="artifact-chat-with"
        >
          <span className="min-w-0 truncate">{label}</span>
          <ChevronIcon />
        </button>
      )}
      {menu && (
        <ContextMenu
          {...menu}
          onClose={close}
          widthClassName="w-fit min-w-[220px]"
          itemClassName="sm:max-w-96 text-[12px]"
          items={choices.map((choice) => ({
            label: `${choice.name} · ${RELATION_LABELS[choice.relation]}${choice.sessionId === current ? " ✓" : ""}`,
            onClick: () => onChoose(choice.sessionId),
          }))}
        />
      )}
      <button
        type="button"
        onClick={onClose}
        aria-label="Close the side chat"
        title="Close the side chat"
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-base hover:bg-cc-hover hover:text-cc-fg"
      >
        ×
      </button>
    </div>
  );
}

function ChevronIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" className="h-3 w-3 shrink-0">
      <path d="M4 6l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function kindName(detail: ArtifactDetail): string {
  return ARTIFACT_KIND_LABELS[detail.kind].replace(/s$/, "").toLowerCase();
}

/**
 * The artifact's side chat before its first message: who answers, and a message box whose first
 * send starts the thread with the leader, about this artifact and from where it was shown.
 */
function NewArtifactThread({
  leaderId,
  startedFrom,
  artifact,
  kind,
  draftKey,
}: {
  leaderId: string;
  startedFrom: string;
  artifact: AnnotationArtifact;
  kind: string;
  draftKey: string;
}) {
  const newThread = useMemo(
    () => ({
      start: async (text: string) => {
        const { thread } = await threadApi.startThread(leaderId, artifact.title, startedFrom, text.slice(0, 400), {
          id: artifact.id,
          title: artifact.title,
        });
        rememberThreads(leaderId, [thread], false);
        return thread.key;
      },
      // The thread replaces this page once the leader's threads include it.
      started: () => {},
    }),
    [leaderId, startedFrom, artifact.id, artifact.title],
  );
  return (
    <ComposerFeedLayout>
      <div className="flex min-h-0 flex-1 items-center justify-center px-6" data-testid="new-artifact-thread">
        <div className="max-w-xs text-center">
          <p className="flex items-center justify-center gap-1.5 text-sm text-cc-fg">
            Ask <LeaderName sessionId={leaderId} />
          </p>
          <p className="mt-1 text-[13px] leading-relaxed text-cc-muted">
            Questions and comments on this {kind} start a thread about it, from{" "}
            <ThreadOriginName leaderId={leaderId} threadKey={startedFrom} />, which stays as it is. Select text to
            comment on it.
          </p>
        </div>
      </div>
      <Composer
        sessionId={leaderId}
        threadKey={startedFrom}
        draftKey={draftKey}
        newThread={newThread}
        placeholder={`Ask about this ${kind}…`}
        secondary
      />
    </ComposerFeedLayout>
  );
}

/**
 * An artifact's text as comments see it: selecting text offers Comment, and the comment names the
 * artifact (its title, link and version) instead of a message. Passages with an unsent comment stay
 * marked, as in a conversation.
 */
function SelectableArtifact({
  artifact,
  sessionId,
  onComment,
  children,
}: {
  artifact: AnnotationArtifact;
  sessionId: string;
  onComment: (editor: AnnotationEditorState) => void;
  children: ReactNode;
}) {
  // The selection hook reads its container while rendering, so the node is kept in state.
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const root = useMemo(() => ({ current: node }), [node]);
  const selection = useTextSelection(root);
  return (
    <div
      ref={setNode}
      className="relative"
      data-annotation-artifact={JSON.stringify(artifact)}
      data-message-role="assistant"
    >
      {children}
      <PassageReadAloudPlayer messageId={artifact.id} />
      <AnnotationSourceMarkers sessionId={sessionId} artifactId={artifact.id} contentRef={root} />
      <SelectionContextMenu
        selection={selection}
        sessionId={sessionId}
        onClose={selection.dismiss}
        allowNewThread={false}
        onComment={onComment}
      />
    </div>
  );
}

function useWidth(ref: React.RefObject<HTMLDivElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}
