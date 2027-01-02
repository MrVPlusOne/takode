import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createHoverPreviewPortal } from "./HoverPreview.js";
import type { ArtifactDetail } from "../../shared/artifact-library.js";
import { sectionMarkdown } from "../../shared/report-sections.js";
import { artifactApi } from "../api/artifacts.js";
import { useOutsidePress } from "../hooks/useOutsidePress.js";
import { openLibraryArtifact } from "../utils/library-nav.js";
import { openArtifactInSide } from "../utils/side-column.js";
import { openSectionInShownReport, requestReportSection } from "../utils/report-section-request.js";
import { LibraryIcon } from "./ArtifactInline.js";
import { useHoverCardsSuppressed } from "./hover-card-suppression-context.js";
import { MarkdownContent } from "./MarkdownContent.js";

type SectionTarget = { id: string; version?: number; section: string };
type SectionState = { reportTitle: string; title: string; markdown: string } | null | undefined;

/**
 * A link to one section of a report (`artifact:<id>#<heading>`), as the short answer beside a report
 * writes them. It previews the section where the reader is, so their place stays put: a mouse
 * hovering it, or a tap, shows the section in a card. Clicking it, or the card's Open in report,
 * opens the report at that section: in its reading panel when the conversation on screen shows the
 * report (closing the panel returns to the same place), else in the Library. The open-in-side click
 * (Shift by default) opens it in the side column.
 */
export function ReportSectionLink({
  target,
  children,
  className,
  stopPropagation = false,
}: {
  target: SectionTarget;
  children: ReactNode;
  className?: string;
  stopPropagation?: boolean;
}) {
  const suppressed = useHoverCardsSuppressed();
  const linkRef = useRef<HTMLAnchorElement>(null);
  // How the last press came: a tap shows the preview, a mouse click opens the report.
  const pressType = useRef<string>("mouse");
  const [preview, setPreview] = useState<{ anchor: DOMRect; pinned: boolean } | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (hideTimer.current && clearTimeout(hideTimer.current)), []);
  const keepOpen = () => hideTimer.current && clearTimeout(hideTimer.current);
  const closeSoon = () => {
    keepOpen();
    hideTimer.current = setTimeout(() => setPreview((open) => (open?.pinned ? open : null)), 120);
  };
  const openReport = () => {
    setPreview(null);
    if (openSectionInShownReport(target)) return;
    requestReportSection(target.id, target.section);
    openLibraryArtifact(target.id, target.version);
  };
  return (
    <>
      <a
        ref={linkRef}
        href="#/library"
        onPointerDown={(event) => {
          pressType.current = event.pointerType;
        }}
        onClick={(event) => {
          if (stopPropagation) event.stopPropagation();
          if (event.button !== 0) return;
          event.preventDefault();
          if (event.shiftKey) {
            setPreview(null);
            requestReportSection(target.id, target.section);
            if (!openArtifactInSide(target)) openReport();
            return;
          }
          if (pressType.current === "mouse") {
            openReport();
            return;
          }
          // A tap toggles the preview, so tapping the link again closes it.
          const anchor = event.currentTarget.getBoundingClientRect();
          setPreview((open) => (open ? null : { anchor, pinned: true }));
        }}
        onPointerEnter={(event) => {
          if (suppressed || event.pointerType !== "mouse") return;
          keepOpen();
          const anchor = event.currentTarget.getBoundingClientRect();
          setPreview((open) => open ?? { anchor, pinned: false });
        }}
        onPointerLeave={(event) => event.pointerType === "mouse" && closeSoon()}
        className={className ?? "text-cc-primary hover:underline"}
        data-testid="report-section-link"
        data-tooltip="off"
      >
        <LibraryIcon className="mr-[0.2em] inline-block h-[1em] w-[1em] align-[-0.15em]" />
        {children}
      </a>
      {preview && (
        <SectionPreviewCard
          target={target}
          anchor={preview.anchor}
          link={linkRef}
          onEnter={keepOpen}
          onLeave={() => !preview.pinned && setPreview(null)}
          onClose={() => setPreview(null)}
          onOpen={openReport}
        />
      )}
    </>
  );
}

function SectionPreviewCard({
  target,
  anchor,
  link,
  onEnter,
  onLeave,
  onClose,
  onOpen,
}: {
  target: SectionTarget;
  anchor: DOMRect;
  link: React.RefObject<HTMLAnchorElement | null>;
  onEnter: () => void;
  onLeave: () => void;
  onClose: () => void;
  onOpen: () => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const section = useSection(target);
  useOutsidePress([cardRef, link], onClose);
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const rect = card.getBoundingClientRect();
    if (rect.right > window.innerWidth - 8) card.style.left = `${Math.max(8, window.innerWidth - rect.width - 8)}px`;
    if (rect.bottom > window.innerHeight - 8) card.style.top = `${Math.max(8, anchor.top - rect.height - 4)}px`;
  }, [anchor, section]);
  return createHoverPreviewPortal(
    <div
      ref={cardRef}
      className="fixed z-50 flex max-h-[min(var(--app-height)*0.6,420px)] w-[min(420px,calc(100vw-16px))] flex-col overflow-hidden rounded-xl border border-cc-border bg-cc-card shadow-xl"
      style={{ left: anchor.left, top: anchor.bottom + 4 }}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      data-testid="report-section-preview"
    >
      <div className="border-b border-cc-border px-3 py-2">
        <div className="truncate text-[13px] font-medium text-cc-fg">{section?.title ?? target.section}</div>
        {section?.reportTitle && <div className="truncate text-[11.5px] text-cc-muted">{section.reportTitle}</div>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2 text-[13px]">
        {section === undefined ? (
          <p className="text-cc-muted">Loading…</p>
        ) : section === null ? (
          <p className="text-cc-muted">This version of the report has no section with that name.</p>
        ) : (
          <MarkdownContent text={section.markdown} />
        )}
      </div>
      <div className="flex justify-end border-t border-cc-border px-3 py-1.5">
        <button
          type="button"
          onClick={onOpen}
          className="cursor-pointer rounded-md px-2 py-1 text-[12px] font-medium text-cc-primary hover:bg-cc-hover pointer-coarse:min-h-9"
          data-testid="report-section-preview-open"
        >
          Open in report
        </button>
      </div>
    </div>,
    document.body,
  );
}

/** The linked section of the linked version (the newest when the link names none). */
function useSection(target: SectionTarget): SectionState {
  const [state, setState] = useState<SectionState>(undefined);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const detail: ArtifactDetail = await artifactApi.get(target.id);
      const content = await artifactApi.versionContent(detail.id, target.version ?? detail.latest.n);
      const section = content.kind === "report" ? sectionMarkdown(content.markdown, target.section) : null;
      return section ? { reportTitle: detail.title, ...section } : null;
    };
    load()
      .then((next) => !cancelled && setState(next))
      .catch((error: Error) => {
        console.warn(`[library] Section preview failed for ${target.id}:`, error.message);
        if (!cancelled) setState(null);
      });
    return () => {
      cancelled = true;
    };
  }, [target.id, target.version, target.section]);
  return state;
}
