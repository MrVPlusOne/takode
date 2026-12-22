import { stripInlineMarkdown } from "../../shared/markdown-plain-text.js";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { readingMinutes, reportSections } from "../../shared/report-sections.js";
import { noteReportOpened } from "../utils/linked-artifacts.js";
import { registerShownReport, scrollToReportSection } from "../utils/report-section-request.js";
import { ArtifactMarkersContext, libraryMenuItems } from "./artifact-card-menu.js";
import { CardMoreMenu, useCardExport } from "./CardMoreMenu.js";
import { ArtifactPanel, ArtifactPanelButton } from "./ArtifactPanel.js";
import { useVersionContent } from "./DraftPostCard.js";
import { inPlaceVersionLabel } from "../../shared/artifact-library.js";
import type { ChatMessage } from "../types.js";
import { MarkdownContent } from "./MarkdownContent.js";
import { AnnotationSourceMarkers } from "./AnnotationAttachments.js";
import { exportContent, type ExportFormat } from "../utils/artifact-export.js";
import { writeClipboardText } from "../utils/copy-utils.js";
import { ReportCard } from "./ReportCard.js";
import { SessionInlineLink } from "./SessionInlineLink.js";
import { ReadAloudButton, ReadAloudMessageContext, ReadAloudPlayer } from "./ReadAloudPlayer.js";
import { startReadAloud } from "../read-aloud-player.js";
import { readAloudMessageText } from "../read-aloud-text.js";
import { GuidedReviewCard } from "./GuidedReviewCard.js";
import { isSlideDeck } from "../../shared/slides.js";
import { SlideDeckCard } from "./slides/SlideDeckCard.js";

/**
 * A source-labelled snapshot with the ordinary chat selection scope. Reports can
 * run many screens, so they always render clipped in a card, whether or not the
 * turn around them is collapsed.
 */
export function MarkdownReport({
  message: posted,
  feedSessionId,
  readOnly = false,
}: {
  message: ChatMessage;
  /** The session whose history holds the report, which owns whether it is expanded. */
  feedSessionId?: string;
  readOnly?: boolean;
}) {
  const message = useNewestVersion(posted);
  if (message.metadata?.sharedDraft) return <SharedDraft message={message} readOnly={readOnly} />;
  const guidedReview = message.metadata?.guidedReview;
  if (!guidedReview && isSlideDeck(message.content))
    return <MarkdownReportDeck message={message} feedSessionId={feedSessionId} readOnly={readOnly} />;
  if (!guidedReview) return <MarkdownReportBody message={message} feedSessionId={feedSessionId} readOnly={readOnly} />;
  const source = message.metadata!.markdownReport!;
  const reviewMarker = message.metadata?.artifacts?.find((marker) => marker.kind === "review");
  return (
    <>
      {!readOnly && <ReadAloudPlayer messageId={message.id} />}
      <GuidedReviewCard
        target={{
          messageId: message.id,
          sessionId: source.sessionId,
          threadKey: message.metadata?.threadKey ?? "main",
          ...(message.metadata?.questId ? { questId: message.metadata.questId } : {}),
          meta: guidedReview,
        }}
        actions={
          !readOnly ? (
            <>
              <ReportReadAloudButton message={message} sessionId={source.sessionId} />
              {reviewMarker && <CardMoreMenu items={libraryMenuItems(reviewMarker)} />}
            </>
          ) : undefined
        }
      />
    </>
  );
}

/**
 * The report message as if it held its newest version, when it is its thread's card for a report
 * revised since (`holds`), so everything on the card (comments, section links, copying, Read aloud)
 * works on the version it shows. The message's own version shows until the newest has loaded, and
 * stays when it can't be. A shared draft's card does this itself, as drafts in answers do.
 */
function useNewestVersion(message: ChatMessage): ChatMessage {
  const marker = message.metadata?.artifacts?.find((entry) => entry.holds !== undefined && entry.kind !== "post");
  const loaded = useVersionContent(marker, true);
  return useMemo(() => {
    if (!marker) return message;
    if (loaded?.version !== marker.version || loaded.content.kind !== "report") {
      return { ...message, metadata: { ...message.metadata, artifacts: [{ ...marker, version: marker.holds! }] } };
    }
    const { markdown, sourcePath, sha256 } = loaded.content;
    const source = message.metadata!.markdownReport!;
    return {
      ...message,
      content: markdown,
      timestamp: marker.newestAt ?? message.timestamp,
      metadata: {
        ...message.metadata,
        markdownReport: {
          ...source,
          sourcePath: sourcePath ?? source.sourcePath,
          sha256: sha256 ?? source.sha256,
        },
      },
    };
  }, [message, marker, loaded]);
}

function MarkdownReportBody({
  message,
  feedSessionId,
  readOnly,
}: {
  message: ChatMessage;
  feedSessionId?: string;
  readOnly: boolean;
}) {
  const [panelOpen, setPanelOpen] = useState(false);
  // The section the panel was opened at (a section link or the card's Sections menu), until shown.
  const [panelSection, setPanelSection] = useState<string | null>(null);
  const panelContentRef = useRef<HTMLDivElement>(null);
  const source = message.metadata!.markdownReport!;
  const sharedReport = message.metadata?.sharedReport;
  const reportMarker = message.metadata?.artifacts?.find(
    (marker) => marker.kind === "report" || marker.kind === "deck",
  );
  const markerId = reportMarker?.id;
  const markerVersion = reportMarker?.version;
  const noteOpened = useCallback(() => {
    if (!readOnly && markerId && markerVersion !== undefined) noteReportOpened(markerId, markerVersion);
  }, [readOnly, markerId, markerVersion]);
  const openAtSection = useCallback(
    (section: string | null) => {
      noteOpened();
      setPanelSection(section);
      setPanelOpen(true);
    },
    [noteOpened],
  );
  useEffect(() => {
    const container = panelContentRef.current;
    if (!panelOpen || !panelSection || !container) return;
    setPanelSection(null);
    requestAnimationFrame(() => scrollToReportSection(container, panelSection));
  }, [panelOpen, panelSection]);
  // Section links to this report open its panel here while the conversation shows it.
  const articleRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!markerId || markerVersion === undefined || readOnly) return;
    return registerShownReport({
      artifactId: markerId,
      version: markerVersion,
      element: () => articleRef.current,
      openAt: openAtSection,
    });
  }, [markerId, markerVersion, readOnly, openAtSection]);
  const version = inPlaceVersionLabel(reportMarker);
  const outline = useMemo(
    () => ({ sections: reportSections(message.content), minutes: readingMinutes(message.content) }),
    [message.content],
  );
  // The Library's name for the report (the agent's or the user's), else its first heading or file name.
  const title = reportMarker?.title || reportTitleOf(message.content, source.sourcePath);
  const cardContentRef = useRef<HTMLDivElement>(null);
  const { saveItems, task } = useCardExport(
    useCallback(
      (format: ExportFormat) =>
        exportContent(format, { markdown: message.content, content: cardContentRef.current, title }),
      [message.content, title],
    ),
  );
  // The card opens in a panel; opening it in the Library or the side column, copying and exporting are in More.
  const menuItems = [
    ...(!readOnly && reportMarker ? libraryMenuItems(reportMarker) : []),
    { label: "Copy Markdown", onClick: () => void writeClipboardText(message.content).catch(console.error) },
    ...saveItems(["markdown", "pdf", "png", "html"]),
  ];
  const actions = (
    <>
      {!readOnly && <ReportReadAloudButton message={message} sessionId={source.sessionId} />}
      <CardMoreMenu items={menuItems} task={task} />
    </>
  );
  return (
    <>
      {!readOnly && <ReadAloudPlayer messageId={message.id} />}
      <ReportCard
        sessionId={feedSessionId}
        messageId={message.id}
        title={title}
        outline={{ ...outline, onOpenSection: openAtSection }}
        onOpened={noteOpened}
      >
        <article
          ref={articleRef}
          className="relative min-w-0 space-y-3"
          data-markdown-report-source={JSON.stringify(source)}
        >
          <div className="flex items-start gap-2 text-xs text-cc-muted">
            <div className="min-w-0 flex-1">
              <div className="font-medium text-cc-fg">
                {sharedReport ? (
                  <>
                    Report by{" "}
                    <SessionInlineLink
                      sessionId={sharedReport.sessionId}
                      sessionNum={sharedReport.sessionNum}
                      className="text-cc-primary hover:underline"
                    >
                      {sharedReport.sessionNum != null ? `#${sharedReport.sessionNum}` : "its session"}
                    </SessionInlineLink>
                  </>
                ) : (
                  "Markdown report"
                )}
              </div>
              <div className="break-all">{source.sourcePath}</div>
              <details>
                <summary className="cursor-pointer">
                  {version && `${version} · `}Saved snapshot · {new Date(message.timestamp).toLocaleString()}
                </summary>
                <div className="break-all">{source.sha256}</div>
              </details>
            </div>
            <ArtifactPanelButton onClick={() => openAtSection(null)} />
            {actions}
          </div>
          <ReportContent message={message} readOnly={readOnly} className="mr-5" contentRef={cardContentRef} />
        </article>
      </ReportCard>
      {panelOpen && (
        <ArtifactPanel
          title={title}
          size="reading"
          // Covering the window, a long report (one with a jump list) reads in a wider column.
          fullScreenColumn="max-w-4xl has-[[data-section-jump-list]]:max-w-6xl"
          actions={actions}
          selection={readOnly ? undefined : { sessionId: feedSessionId ?? source.sessionId, messageId: message.id }}
          onClose={() => setPanelOpen(false)}
        >
          <article
            className="min-w-0"
            data-markdown-report-source={JSON.stringify(source)}
            data-testid="markdown-report-panel"
          >
            <ReportContent message={message} readOnly={readOnly} sectionJumpList contentRef={panelContentRef} />
          </article>
        </ArtifactPanel>
      )}
    </>
  );
}

/**
 * A draft shared from the session that wrote it (`takode artifact share`): its normal card, under a
 * line naming that session, where its links and attachments resolve. The card is that draft's
 * Library artifact, so its copy marks and versions are the same everywhere it is shown.
 */
function SharedDraft({ message, readOnly }: { message: ChatMessage; readOnly: boolean }) {
  const draft = message.metadata!.sharedDraft!;
  const source = message.metadata!.markdownReport!;
  const contentRef = useRef<HTMLDivElement>(null);
  // Its draft cards read aloud from their headers; the report itself has no other Read aloud.
  const readAloud = useMemo(
    () =>
      readOnly ? null : { sessionId: source.sessionId, messageId: message.id, historyIndex: message.historyIndex },
    [readOnly, source.sessionId, message.id, message.historyIndex],
  );
  return (
    <div ref={contentRef} className="relative min-w-0" data-testid="shared-draft">
      {!readOnly && <ReadAloudPlayer messageId={message.id} />}
      <div className="mb-1 text-xs text-cc-muted">
        Draft by{" "}
        <SessionInlineLink
          sessionId={draft.sessionId}
          sessionNum={draft.sessionNum}
          className="text-cc-primary hover:underline"
        >
          {draft.sessionNum != null ? `#${draft.sessionNum}` : "its session"}
        </SessionInlineLink>
      </div>
      <ArtifactMarkersContext.Provider value={readOnly ? undefined : message.metadata?.artifacts}>
        <ReadAloudMessageContext.Provider value={readAloud}>
          <MarkdownContent
            text={message.content}
            sessionId={draft.sessionId}
            enableChatSelectionMenu={!readOnly}
            fileLinkMode={readOnly ? "text-only" : "interactive"}
            questLinkSurface="chat-feed"
          />
        </ReadAloudMessageContext.Provider>
      </ArtifactMarkersContext.Provider>
      {!readOnly && (
        <AnnotationSourceMarkers sessionId={source.sessionId} messageId={message.id} contentRef={contentRef} />
      )}
    </div>
  );
}

/**
 * A report written as a slide deck: one slide at a time with Present and Play, in place of the long
 * card. Slides render like the report's text (file links resolve against its file, text can be
 * commented on, and so can a whole slide); its More menu holds what the report card's does, with the
 * deck's own exports. Play replaces Read aloud: it reads the deck slide by slide.
 */
function MarkdownReportDeck({
  message,
  feedSessionId,
  readOnly,
}: {
  message: ChatMessage;
  feedSessionId?: string;
  readOnly: boolean;
}) {
  const source = message.metadata!.markdownReport!;
  const reportMarker = message.metadata?.artifacts?.find(
    (marker) => marker.kind === "report" || marker.kind === "deck",
  );
  const title = reportMarker?.title || reportTitleOf(message.content, source.sourcePath);
  const filesSessionId = filesSessionOf(message);
  const renderSlide = useCallback(
    (markdown: string) => (
      <MarkdownContent
        text={markdown}
        sessionId={filesSessionId}
        enableChatSelectionMenu={!readOnly}
        fileLinkMode={readOnly ? "text-only" : "interactive"}
        fileBasePath={source.sourcePath}
        markdownFile
        questLinkSurface="chat-feed"
      />
    ),
    [readOnly, filesSessionId, source.sourcePath],
  );
  const deckMessage = useMemo(
    () => ({ sessionId: source.sessionId, messageId: message.id, historyIndex: message.historyIndex }),
    [source.sessionId, message.id, message.historyIndex],
  );
  const comments = useMemo(
    () => ({ sessionId: feedSessionId ?? source.sessionId, messageId: message.id, source }),
    [feedSessionId, message.id, source],
  );
  return (
    <article className="min-w-0" data-markdown-report-source={JSON.stringify(source)}>
      <SlideDeckCard
        title={title}
        markdown={message.content}
        render={renderSlide}
        message={readOnly ? undefined : deckMessage}
        comments={readOnly ? undefined : comments}
        version={inPlaceVersionLabel(reportMarker)}
        onOpened={() => !readOnly && reportMarker && noteReportOpened(reportMarker.id, reportMarker.version)}
        menuItems={[
          ...(!readOnly && reportMarker ? libraryMenuItems(reportMarker) : []),
          { label: "Copy Markdown", onClick: () => void writeClipboardText(message.content).catch(console.error) },
        ]}
      />
    </article>
  );
}

/**
 * A report's text, as the feed shows it: file links resolve against the report's file, selected
 * text can be commented on, and comments show where they point.
 */
function ReportContent({
  message,
  readOnly,
  className = "",
  contentRef: givenRef,
  sectionJumpList = false,
}: {
  message: ChatMessage;
  readOnly: boolean;
  className?: string;
  /** List a long report's sections before the first one. */
  sectionJumpList?: boolean;
  /** Receives the element showing the report, for exports. */
  contentRef?: RefObject<HTMLDivElement | null>;
}) {
  const ownRef = useRef<HTMLDivElement>(null);
  const contentRef = givenRef ?? ownRef;
  const source = message.metadata!.markdownReport!;
  return (
    <div ref={contentRef} className={`relative min-w-0 ${className}`}>
      <MarkdownContent
        text={message.content}
        sessionId={filesSessionOf(message)}
        enableChatSelectionMenu={!readOnly}
        fileLinkMode={readOnly ? "text-only" : "interactive"}
        fileBasePath={source.sourcePath}
        markdownFile
        questLinkSurface="chat-feed"
        sectionJumpList={sectionJumpList}
      />
      {!readOnly && (
        <AnnotationSourceMarkers sessionId={source.sessionId} messageId={message.id} contentRef={contentRef} />
      )}
    </div>
  );
}

/**
 * The session whose files a report's links and pictures are: the session that wrote a shared report,
 * else the worker it was published for, else the publisher.
 */
function filesSessionOf(message: ChatMessage): string {
  const source = message.metadata!.markdownReport!;
  return message.metadata?.sharedReport?.sessionId ?? source.responsibleWorkerId ?? source.sessionId;
}

/** A report's title from its text: its top-level heading, else its file's name. */
function reportTitleOf(markdown: string, sourcePath: string): string {
  const heading = /^#[ \t]+(.+?)[ \t#]*$/m.exec(markdown)?.[1];
  return (heading && stripInlineMarkdown(heading)) || sourcePath.split("/").pop() || "Report";
}

/** Reports have no message menu, so their header carries Read aloud (and Stop while reading). */
function ReportReadAloudButton({ message, sessionId }: { message: ChatMessage; sessionId: string }) {
  return (
    <ReadAloudButton
      messageId={message.id}
      start={() =>
        startReadAloud({
          sessionId,
          messageId: message.id,
          text: readAloudMessageText(message),
          historyIndex: message.historyIndex,
        })
      }
    />
  );
}
