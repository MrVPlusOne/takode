import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createHoverPreviewPortal } from "./HoverPreview.js";
import {
  ARTIFACT_KIND_LABELS,
  reportReadState,
  shortArtifactId,
  type ArtifactDetail,
} from "../../shared/artifact-library.js";
import { isDraftCopied, useLinkedArtifact } from "../utils/linked-artifacts.js";
import { LinkStatusMarker, LinkStatusWord, type LinkMarkerLook } from "./LinkStatusMarker.js";
import { openLibraryArtifact } from "../utils/library-nav.js";
import { handleOpenInSideClick, openArtifactInSide } from "../utils/side-column.js";
import { isNewWindowClick, openArtifactWindow } from "../utils/artifact-window.js";
import { LibraryIcon } from "./ArtifactInline.js";
import { useHoverCardsSuppressed } from "./hover-card-suppression-context.js";
import { ArtifactThumbnail } from "./library/ArtifactThumbnail.js";
import { ReportSectionLink } from "./ReportSectionLink.js";

/**
 * Inline link for `artifact:<id>` and `artifact:<id>:v<n>` hrefs: a small Library marker sets it
 * apart from web links. A mouse hovering it shows a card with the artifact's thumbnail, kind and
 * versions; clicking or tapping opens it in the Library, at the linked version, and the open-in-side
 * click puts it in the side column of the leader on screen. The marker is a green check once the user
 * copied the whole draft it links to. A report or deck gets a grey check and "Read" once the user opened
 * it in full, and a blue dot until then. A link to one section of a report
 * (`artifact:<id>#<heading>`) previews and opens that section instead (`ReportSectionLink`).
 */
export function ArtifactInlineLink(props: {
  target: { id: string; version?: number; section?: string };
  children: ReactNode;
  className?: string;
  stopPropagation?: boolean;
}) {
  const { section } = props.target;
  if (section) return <ReportSectionLink {...props} target={{ ...props.target, section }} />;
  return <WholeArtifactLink {...props} />;
}

const READ_LOOKS = {
  read: { shape: "done", color: "text-cc-muted" },
  unread: { shape: "unread", color: "text-cc-info" },
} satisfies Record<string, LinkMarkerLook>;

/** What a report link's card says about reading it. */
function readLabel(detail: ArtifactDetail, version: number | undefined): string {
  const state = reportReadState(detail, version);
  if (state === "read") return " · Read";
  if (state === null) return "";
  return detail.versions.some((entry) => entry.openedAt) ? " · Changed since you read it" : " · Not opened yet";
}

function WholeArtifactLink({
  target,
  children,
  className,
  stopPropagation = false,
}: {
  target: { id: string; version?: number };
  children: ReactNode;
  className?: string;
  stopPropagation?: boolean;
}) {
  const suppressed = useHoverCardsSuppressed();
  const artifact = useLinkedArtifact(target.id);
  const readState = artifact ? reportReadState(artifact, target.version) : null;
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (hideTimer.current && clearTimeout(hideTimer.current)), []);
  const keepOpen = () => hideTimer.current && clearTimeout(hideTimer.current);
  const closeSoon = () => {
    keepOpen();
    hideTimer.current = setTimeout(() => setAnchor(null), 120);
  };
  return (
    <>
      <a
        href="#/library"
        onClick={(event) => {
          if (stopPropagation) event.stopPropagation();
          const open = () => openLibraryArtifact(target.id, target.version);
          // The open-in-side click (Shift by default) puts it beside the leader's conversation.
          if (event.button === 0) {
            setAnchor(null);
            if (handleOpenInSideClick(event, () => openArtifactInSide(target), open)) return;
          }
          // Cmd/Ctrl-click: a window of its own, also in the installed app (see artifact-window.ts).
          if (event.button === 0 && isNewWindowClick(event)) {
            event.preventDefault();
            setAnchor(null);
            openArtifactWindow(target);
            return;
          }
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          open();
        }}
        onPointerEnter={(event) => {
          // Only a mouse hovers; a tap opens the Library straight away.
          if (suppressed || event.pointerType !== "mouse") return;
          keepOpen();
          setAnchor(event.currentTarget.getBoundingClientRect());
        }}
        onPointerLeave={(event) => event.pointerType === "mouse" && closeSoon()}
        className={className ?? "text-cc-primary hover:underline"}
        data-testid="artifact-inline-link"
      >
        {isDraftCopied(artifact) ? (
          <LinkStatusMarker shape="done" color="text-emerald-500" testId="artifact-link-marker" status="copied" />
        ) : readState ? (
          <LinkStatusMarker {...READ_LOOKS[readState]} testId="artifact-link-marker" status={readState} />
        ) : (
          <LibraryIcon className="mr-[0.2em] inline-block h-[1em] w-[1em] align-[-0.15em]" />
        )}
        {children}
        {readState === "read" && <LinkStatusWord testId="artifact-link-state">Read</LinkStatusWord>}
      </a>
      {anchor && (
        <ArtifactLinkCard
          target={target}
          detail={artifact}
          anchor={anchor}
          onEnter={keepOpen}
          onLeave={() => setAnchor(null)}
        />
      )}
    </>
  );
}

function ArtifactLinkCard({
  target,
  detail,
  anchor,
  onEnter,
  onLeave,
}: {
  target: { id: string; version?: number };
  detail: ArtifactDetail | null | undefined;
  anchor: DOMRect;
  onEnter: () => void;
  onLeave: () => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const rect = card.getBoundingClientRect();
    if (rect.right > window.innerWidth - 8) card.style.left = `${Math.max(8, window.innerWidth - rect.width - 8)}px`;
    if (rect.bottom > window.innerHeight - 8) card.style.top = `${Math.max(8, anchor.top - rect.height - 4)}px`;
  }, [anchor, detail]);
  return createHoverPreviewPortal(
    <div
      ref={cardRef}
      className="fixed z-50 w-[280px] overflow-hidden rounded-xl border border-cc-border bg-cc-card p-2 shadow-xl"
      style={{ left: anchor.left, top: anchor.bottom + 4 }}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      data-testid="artifact-link-card"
    >
      {detail === undefined ? (
        <div className="px-1 py-3 text-[12px] text-cc-muted">Loading…</div>
      ) : detail === null ? (
        <div className="px-1 py-3 text-[12px] text-cc-muted">Artifact {target.id} not found.</div>
      ) : (
        <>
          <ArtifactThumbnail artifact={detail} className="aspect-[16/10] w-full" />
          <div className="px-0.5 pt-1.5">
            <div className="line-clamp-2 text-[13.5px] leading-snug text-cc-fg">{detail.title}</div>
            <div className="mt-0.5 text-[12px] text-cc-muted">
              {ARTIFACT_KIND_LABELS[detail.kind]}
              {target.version
                ? ` · version ${target.version} of ${detail.versionCount}`
                : detail.versionCount > 1
                  ? ` · ${detail.versionCount} versions`
                  : ""}
              {` · ${shortArtifactId(detail.id)}`}
              {isDraftCopied(detail) && " · Copied"}
              {readLabel(detail, target.version)}
            </div>
          </div>
        </>
      )}
    </div>,
    document.body,
  );
}
