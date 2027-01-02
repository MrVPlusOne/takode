import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "./conversation-portal.js";
import { create } from "zustand";
import { api, type EditorKind } from "../api.js";
import {
  FileLinkRequestError,
  buildFileLinkBrowserUrl,
  buildFileLinkImageVariantUrl,
  downloadFileLink,
  readFileLinkFolder,
  readFileLinkText,
  resolveFileLinkAction,
  resolvedFileTarget,
  safariSaveUrl,
  savesInSafari,
  savesThroughShareSheet,
  type FileLinkActionTarget,
  type FileLinkFolderEntry,
  type FileLinkResolveResponse,
  type SaveOptions,
} from "../api/file-link-actions.js";
import { fileLinkVersion } from "../../shared/file-link-download.js";
import { fileLinkMediaType } from "../../shared/file-link-media.js";
import { useFileMachine } from "../remote-hosts.js";
import { MarkdownContent } from "./MarkdownContent.js";
import { usePreviewSheetHistoryEntry } from "./quest-preview-sheet-history.js";
import { SECONDARY_VIEWER_LAYER_CLASS, useSecondaryViewTarget } from "../utils/secondary-view.js";
import { backdropClickProps } from "../utils/backdrop-click.js";
import { highlightCode, inferLanguageFromPath, splitHighlightedHtmlByLine } from "../utils/syntax-highlighting.js";
import { editorOpenFor } from "../utils/editor-open.js";
import { isIosHomeScreenApp, isTouchDevice } from "../utils/mobile.js";
import { writeClipboardText } from "../utils/copy-utils.js";
import { recordUiLogEvent } from "../utils/ui-log-sink.js";
import { exportContent, type ExportFormat } from "../utils/artifact-export.js";
import { DownloadButton, useCardExport } from "./CardMoreMenu.js";
import { isSaving, saveLabel, useSaveToDevice } from "./SaveFileButton.js";
import { canFloatVideo, floatVideo, MediaPlayer } from "./MediaPlayer.js";
import { canOpenMediaWindow, openMediaWindow } from "../utils/media-window.js";
import { RetryingImage } from "./RetryingImage.js";

/** A file or folder to show, with the lines a link points at. */
export interface FileViewerTarget extends FileLinkActionTarget {
  line?: number;
  endLine?: number;
  /** Start saving the file at once, for a save from a link's menu that takes a while: here its progress shows. */
  save?: boolean;
}

/**
 * Open viewers, bottom first. They live outside the link that opened them, so a viewer stays open
 * when that link unmounts: a notification popover closing, or the feed moving its window.
 */
const useViewerStack = create<{ stack: OpenViewer[] }>(() => ({ stack: [] }));

interface OpenViewer {
  id: number;
  target: FileViewerTarget;
  /** Its video floats over the screen (picture in picture), so the viewer stays, out of sight. */
  floating?: boolean;
}
let nextViewerId = 0;

/** Whether a linked file is Markdown, which the viewer renders rather than showing as text. */
export function isMarkdownFilePath(path: string): boolean {
  return /\.(md|markdown)$/i.test(path);
}

/**
 * Show a linked file or folder inside Takode, above anything already open. It is read on the
 * machine that holds the linking session's files, so it works on a phone and for files on another
 * machine than the browser's, where a local editor cannot reach them.
 */
export function openFileViewer(target: FileViewerTarget): void {
  // One film at a time: opening another ends the floating one, which keeps its place.
  const endsFloating = fileLinkMediaType(target.path) !== null;
  useViewerStack.setState(({ stack }) => ({
    stack: [...stack.filter((viewer) => !endsFloating || !viewer.floating), { id: nextViewerId++, target }],
  }));
}

/** Close every open file viewer, as following a session link from one does. A floating film plays on. */
export function closeFileViewers(): void {
  useViewerStack.setState(({ stack }) => ({ stack: stack.filter((viewer) => viewer.floating) }));
}

/** Renders the open file viewers; mount once at the app root. */
export function FileViewerHost() {
  const stack = useViewerStack((state) => state.stack);
  return stack.map(({ id, target, floating = false }) => (
    <FileViewer
      key={id}
      target={target}
      isTop={id === stack.findLast((viewer) => !viewer.floating)?.id}
      floating={floating}
      onFloating={(floats) =>
        useViewerStack.setState((state) => ({
          stack: state.stack.map((viewer) => (viewer.id === id ? { ...viewer, floating: floats } : viewer)),
        }))
      }
      // Closing a viewer closes those opened above it.
      onClose={() =>
        useViewerStack.setState((state) => ({
          stack: state.stack.filter((viewer) => (floating ? viewer.id !== id : viewer.id < id || viewer.floating)),
        }))
      }
    />
  ));
}

/** Text files larger than this are shown without colours; highlighting them would stall the page. */
const MAX_HIGHLIGHT_BYTES = 200 * 1024;
/** Lines a text file shows at most. */
const MAX_TEXT_LINES = 20_000;

type ViewerContent =
  | { status: "loading" }
  | { status: "markdown"; absolutePath: string; content: string }
  | { status: "text"; absolutePath: string; content: string }
  | { status: "folder"; absolutePath: string; entries: FileLinkFolderEntry[]; truncated: boolean }
  | { status: "image"; absolutePath: string }
  | { status: "media"; absolutePath: string; kind: "video" | "audio"; version: string }
  | { status: "unsupported"; absolutePath: string; reason: string }
  | { status: "error"; message: string };

async function loadContent(
  target: FileViewerTarget,
  signal: AbortSignal,
  onResolved: (info: FileLinkResolveResponse) => void,
): Promise<ViewerContent> {
  const info = await resolveFileLinkAction(target);
  if (!signal.aborted) onResolved(info);
  if (!info.exists) return { status: "error", message: `Nothing at ${info.absolutePath}` };
  const absolutePath = info.absolutePath;
  if (info.isDirectory) {
    const folder = await readFileLinkFolder(target, signal);
    return { status: "folder", absolutePath, entries: folder.entries, truncated: folder.truncated };
  }
  if (info.isImage) return { status: "image", absolutePath };
  const media = fileLinkMediaType(absolutePath);
  if (media) return { status: "media", absolutePath, kind: media.kind, version: fileLinkVersion(info) };
  try {
    const file = await readFileLinkText(target, signal);
    return isMarkdownFilePath(file.absolutePath)
      ? { status: "markdown", ...file }
      : { status: "text", absolutePath: file.absolutePath, content: file.content };
  } catch (error) {
    if (!(error instanceof FileLinkRequestError)) throw error;
    if (error.status === 415) {
      return {
        status: "unsupported",
        absolutePath,
        reason: `Takode can't show this kind of file (${formatSize(info.size)}).`,
      };
    }
    if (error.status === 413) {
      return {
        status: "unsupported",
        absolutePath,
        reason: `This file is ${formatSize(info.size)}, too large to show here (up to 2 MB).`,
      };
    }
    throw error;
  }
}

function FileViewer({
  target,
  isTop,
  floating,
  onFloating,
  onClose,
}: {
  target: FileViewerTarget;
  isTop: boolean;
  floating: boolean;
  onFloating: (floating: boolean) => void;
  onClose: () => void;
}) {
  const sheetRef = useRef<HTMLDivElement>(null);
  // The rendered Markdown, which its exports are made from.
  const markdownRef = useRef<HTMLDivElement>(null);
  const [content, setContent] = useState<ViewerContent>({ status: "loading" });
  // Where the file is and what it is; undefined until resolved.
  const [info, setInfo] = useState<FileLinkResolveResponse | undefined>(undefined);
  usePreviewSheetHistoryEntry(!floating, sheetRef, onClose);
  // Wide screens show the file in the secondary view, over the app's right side; code needs the width.
  const dockTarget = useSecondaryViewTarget(true, onClose, content.status === "text" ? "wide" : "reading");
  const docked = dockTarget !== null;

  useEffect(() => {
    const controller = new AbortController();
    loadContent(target, controller.signal, setInfo)
      .then((loaded) => {
        if (!controller.signal.aborted) setContent(loaded);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setContent({ status: "error", message: error instanceof Error ? error.message : String(error) });
      });
    return () => controller.abort();
  }, [target]);

  useEffect(() => {
    if (!isTop) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isTop, onClose]);

  useEffect(() => {
    if (docked || floating) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [docked, floating]);

  const path = "absolutePath" in content ? content.absolutePath : target.path;
  const name =
    path
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .pop() || path;
  const backdropClick = backdropClickProps<HTMLDivElement>(() => {
    if (!docked) onClose();
  });
  const mediaTarget = (media: { absolutePath: string; version: string }) => ({
    sessionId: target.sessionId,
    path: media.absolutePath,
    isRelative: false,
    version: media.version,
  });
  const openEntry = (entry: FileLinkFolderEntry) =>
    openFileViewer({ path: entry.path, isRelative: false, sessionId: target.sessionId });

  return createPortal(
    <div
      className={
        docked
          ? SECONDARY_VIEWER_LAYER_CLASS
          : floating
            ? FLOATING_VIEWER_CLASS
            : "fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-3 py-4 sm:px-6"
      }
      inert={floating}
      {...backdropClick}
      onClick={(event) => {
        // Portal clicks still bubble through React to the link's own ancestors, such as a message row.
        event.stopPropagation();
        backdropClick.onClick(event);
      }}
      data-testid="file-viewer-backdrop"
    >
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal={docked ? undefined : "true"}
        aria-label={name}
        className={
          docked
            ? "flex min-h-0 w-full flex-1 flex-col overflow-hidden bg-cc-bg"
            : "flex h-[calc(var(--app-height)-2rem)] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-cc-border bg-cc-bg shadow-2xl sm:h-[calc(var(--app-height)-3rem)]"
        }
        onClick={(event) => event.stopPropagation()}
      >
        <ViewerHeader
          name={name}
          path={path}
          content={content}
          info={info}
          sessionId={target.sessionId}
          line={target.line}
          save={target.save}
          markdownRef={markdownRef}
          playOutside={
            content.status === "media" && (
              <PlayOutsideButton
                kind={content.kind}
                viewerRef={sheetRef}
                openWindow={(picture) => {
                  openMediaWindow(mediaTarget(content), picture);
                  onClose();
                }}
              />
            )
          }
          onClose={onClose}
        />
        <div className={`min-h-0 flex-1 overflow-y-auto ${content.status === "text" ? "" : "px-4 py-3"}`}>
          {content.status === "loading" && <div className="text-sm text-cc-muted">Loading…</div>}
          {content.status === "error" && (
            <div className="text-sm text-cc-error" role="alert">
              Cannot open this: {content.message}
            </div>
          )}
          {content.status === "unsupported" && (
            <div className="space-y-1 text-sm text-cc-muted">
              <p>{content.reason}</p>
              <p>Download it, copy its path, or open it in your editor if your editor can reach this machine.</p>
            </div>
          )}
          {content.status === "markdown" && (
            <div ref={markdownRef}>
              <MarkdownContent
                text={content.content}
                // Links in the file resolve beside it, on the same machine as the file itself.
                sessionId={target.sessionId}
                fileBasePath={content.absolutePath}
                markdownFile
                wrapLongContent
                onSessionNavigate={closeFileViewers}
                questLinkSurface="chat-feed"
              />
            </div>
          )}
          {content.status === "text" && (
            <TextFileView
              path={content.absolutePath}
              content={content.content}
              line={target.line}
              endLine={target.endLine}
            />
          )}
          {content.status === "image" && (
            <RetryingImage
              src={buildFileLinkImageVariantUrl({ ...target, path: content.absolutePath, isRelative: false }, "full")}
              alt={name}
              className="mx-auto max-h-full max-w-full"
            />
          )}
          {content.status === "media" && (
            <MediaPlayer
              kind={content.kind}
              target={mediaTarget(content)}
              // A docked viewer's place closes with it, so there a film goes to a window instead.
              onFloat={
                docked
                  ? undefined
                  : (floats, video) => {
                      // Closing the floating film pauses it; sending it back to Takode leaves it playing.
                      if (floats || !video.paused) onFloating(floats);
                      else onClose();
                    }
              }
              name={name}
            />
          )}
          {content.status === "folder" && (
            <FolderView
              sessionId={target.sessionId}
              entries={content.entries}
              truncated={content.truncated}
              onOpen={openEntry}
            />
          )}
        </div>
      </div>
    </div>,
    dockTarget ?? document.body,
  );
}

/** Name, folder, the machine holding the file, and what else can be done with it. */
function ViewerHeader({
  name,
  path,
  content,
  info,
  sessionId,
  line,
  save,
  markdownRef,
  playOutside,
  onClose,
}: {
  name: string;
  path: string;
  content: ViewerContent;
  info: FileLinkResolveResponse | undefined;
  sessionId?: string;
  line?: number;
  save?: boolean;
  markdownRef: RefObject<HTMLDivElement | null>;
  /** Plays a film outside the viewer. */
  playOutside: ReactNode;
  onClose: () => void;
}) {
  // The remote host holding the file, or null for the server's machine; undefined until resolved.
  const machine = useFileMachine(info ? (info.hostId ?? null) : undefined);
  const editor = useEditorChoice();
  const [copied, setCopied] = useState(false);
  const loaded = content.status !== "loading" && content.status !== "error";
  const editorOpen = loaded && editor && !isTouchDevice() ? editorOpenFor(editor, machine) : { kind: "none" as const };
  const folder = path.replace(/[\\/][^\\/]*[\\/]?$/, "");
  return (
    <div className="flex items-start gap-3 border-b border-cc-border bg-cc-card px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-semibold text-cc-fg">
          {name}
          {content.status === "folder" && "/"}
        </div>
        <div className="break-all text-xs text-cc-muted">
          {machine && <span className="text-cc-fg/80">{machine.name} · </span>}
          <span>{folder || path}</span>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {editorOpen.kind !== "none" && (
          // Narrow screens are phones, where an editor link can't open.
          <span
            className="hidden sm:inline-flex"
            title={editorOpen.kind === "unavailable" ? editorOpen.reason : undefined}
          >
            <HeaderButton
              testId="open-file-in-editor"
              label={editorOpen.label}
              disabled={editorOpen.kind === "unavailable"}
              onClick={() => {
                if (editorOpen.kind !== "available") return;
                void editorOpen.open({
                  absolutePath: path,
                  ...(content.status === "folder" ? { targetKind: "directory" as const } : line ? { line } : {}),
                });
              }}
            />
          </span>
        )}
        {playOutside}
        {loaded && info?.isFile && (
          <FileDownloadButton
            info={info}
            sessionId={sessionId}
            name={name}
            save={save}
            markdown={content.status === "markdown" ? content.content : null}
            markdownRef={markdownRef}
          />
        )}
        {loaded && (
          <button
            type="button"
            onClick={() => {
              void writeClipboardText(path).then(() => setCopied(true));
            }}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-cc-muted hover:bg-cc-hover hover:text-cc-fg transition-colors cursor-pointer"
            aria-label={copied ? "Path copied" : "Copy path"}
            title={copied ? "Path copied" : "Copy path"}
          >
            {copied ? (
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-4 w-4">
                <path d="M3.5 8.5l3 3 6-7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            ) : (
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" className="h-4 w-4">
                <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
                <path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" />
              </svg>
            )}
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-cc-muted hover:bg-cc-hover hover:text-cc-fg transition-colors cursor-pointer"
          aria-label="Close file"
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="h-4 w-4">
            <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </div>
  );
}

/** Out of sight but still drawn: browsers stop a floating video whose place in the page is gone. */
const FLOATING_VIEWER_CLASS = "pointer-events-none fixed bottom-0 right-0 h-px w-px overflow-hidden opacity-0";

/**
 * Plays the film beside the conversation: in a window of its own, or on a phone, which has none,
 * floating over the screen. Nothing where the browser can do neither.
 */
function PlayOutsideButton({
  kind,
  viewerRef,
  openWindow,
}: {
  kind: "video" | "audio";
  viewerRef: RefObject<HTMLElement | null>;
  openWindow: (picture?: { width: number; height: number }) => void;
}) {
  const [refused, setRefused] = useState(false);
  const inWindow = canOpenMediaWindow();
  if (!inWindow && (kind === "audio" || !canFloatVideo())) return null;
  const label = inWindow ? "Open in new window" : refused ? "Didn't float: retry" : "Play over Takode";
  const run = () => {
    const video = viewerRef.current?.querySelector("video") ?? null;
    if (inWindow) return openWindow(video ? { width: video.videoWidth, height: video.videoHeight } : undefined);
    if (!video) return;
    setRefused(false);
    floatVideo(video).catch((error: unknown) => {
      console.warn("[file-viewer] The video did not float:", error);
      setRefused(true);
    });
  };
  return (
    <button
      type="button"
      onClick={run}
      className={
        refused
          ? HEADER_BUTTON_CLASS
          : "inline-flex h-8 w-8 items-center justify-center rounded-lg text-cc-muted hover:bg-cc-hover hover:text-cc-fg transition-colors cursor-pointer"
      }
      aria-label={label}
      title={label}
      data-testid="play-outside-viewer"
    >
      {refused ? (
        label
      ) : (
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" className="h-4 w-4">
          {inWindow ? (
            <path
              d="M9.5 2.5h4v4M13.5 2.5 8 8M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : (
            <path
              d="M14 7V4a1 1 0 0 0-1-1H3a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h3.5M8.5 9.5h5.5v4H8.5z"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
        </svg>
      )}
    </button>
  );
}

/**
 * Saves the file to the device the browser runs on: Download is the file itself, and a Markdown
 * file adds the exports reports have, made from it as the viewer renders it.
 */
function FileDownloadButton({
  info,
  sessionId,
  name,
  save,
  markdown,
  markdownRef,
}: {
  info: FileLinkResolveResponse;
  sessionId?: string;
  name: string;
  save?: boolean;
  /** The file's text when it is Markdown, else null. */
  markdown: string | null;
  markdownRef: RefObject<HTMLDivElement | null>;
}) {
  const download = useCallback(
    (options?: SaveOptions) => downloadFileLink(resolvedFileTarget(info, sessionId), options),
    [info, sessionId],
  );
  const { saveItems, task } = useCardExport(
    useCallback(
      async (format: ExportFormat) => {
        if (format === "markdown") return download();
        await exportContent(format, { markdown: markdown ?? "", content: markdownRef.current, title: name });
      },
      [download, markdown, markdownRef, name],
    ),
  );
  if (markdown !== null) {
    return <DownloadButton items={saveItems(["markdown", "pdf", "png", "html"], { flat: true })} task={task} />;
  }
  if (!savesThroughShareSheet()) return <FileDownload save={download} startNow={save} />;
  const target = resolvedFileTarget(info, sessionId);
  if (savesInSafari(info.size)) return <SafariSaveLink target={target} className={HEADER_BUTTON_CLASS} />;
  const type = fileLinkMediaType(name)?.mimeType;
  return (
    <ShareSaveButton
      save={download}
      target={target}
      toPhotos={type === "video/mp4" || type === "video/quicktime"}
      startNow={save}
    />
  );
}

/**
 * Opens a page in Safari that downloads the file: from the iPhone's Home Screen app, the way to save
 * what its share sheet can't take. A real link, since only a tap may leave the app.
 */
function SafariSaveLink({ target, className }: { target: FileLinkActionTarget; className: string }) {
  const [link, setLink] = useState<{ url: string } | { error: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [stayed, setStayed] = useState(false);
  const [copied, setCopied] = useState(false);
  const { path, sessionId, size = 0 } = target;
  // Leaving for Safari hides the page; iOS says nothing when it doesn't open the link.
  const checkLeft = () => {
    const tappedAt = Date.now();
    setStayed(false);
    setTimeout(() => {
      const left = document.visibilityState === "hidden" || Date.now() - tappedAt > 2 * SAFARI_OPENS_WITHIN_MS;
      setStayed(!left);
      const what = left ? "safari" : "failed";
      const reason = left ? {} : { reason: "Safari did not open" };
      recordUiLogEvent({ k: "save", t: Date.now(), what, ms: Date.now() - tappedAt, size, ...reason });
    }, SAFARI_OPENS_WITHIN_MS);
  };
  useEffect(() => {
    let cancelled = false;
    setLink(null);
    safariSaveUrl({ path, isRelative: false, sessionId }).then(
      (url) => !cancelled && setLink({ url }),
      (error: unknown) => !cancelled && setLink({ error: error instanceof Error ? error.message : String(error) }),
    );
    return () => {
      cancelled = true;
    };
  }, [path, sessionId, attempt]);
  if (link && "error" in link) {
    return (
      <button
        type="button"
        className={className}
        onClick={() => setAttempt((count) => count + 1)}
        title={link.error}
        data-testid="retry-safari-link"
      >
        Safari link failed: retry
      </button>
    );
  }
  return (
    <span className="relative inline-flex">
      <a
        href={link?.url}
        aria-disabled={!link || undefined}
        onClick={() => link && checkLeft()}
        className={`${className} inline-flex items-center ${link ? "" : "opacity-60"}`}
        data-testid="save-in-safari"
      >
        Save in Safari
      </a>
      {stayed && link && (
        <span role="alert" className={SAVE_NOTICE_CLASS}>
          <span className="block">Safari did not open. Copy the link and paste it into Safari.</span>
          <button
            type="button"
            className={HEADER_BUTTON_CLASS}
            onClick={() =>
              void writeClipboardText(link.url.replace(/^x-safari-/, "")).then(
                () => setCopied(true),
                (error: unknown) => setLink({ error: String(error) }),
              )
            }
            data-testid="copy-safari-link"
          >
            {copied ? "Copied" : "Copy link"}
          </button>
        </span>
      )}
    </span>
  );
}

const SAFARI_OPENS_WITHIN_MS = 2_000;

/** Download on a desktop: the browser's own, or another machine's file fetched here with its progress beside the button. */
function FileDownload({
  save,
  startNow = false,
}: {
  save: (options: SaveOptions) => Promise<void>;
  startNow?: boolean;
}) {
  const { state, run, dismiss } = useSaveToDevice(save);
  useEffect(() => {
    if (startNow) run();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <DownloadButton
      items={[{ label: "Download", onClick: run }]}
      task={{
        running: isSaving(state) ? saveLabel(state, "") : null,
        error: typeof state === "object" && "error" in state ? state.error : null,
        dismiss,
      }}
    />
  );
}

/**
 * Save on a phone, through the share sheet, which offers Save Video for a video (to the camera
 * roll) and Save to Files for anything. A download would replace Takode with the system's file page.
 */
function ShareSaveButton({
  save,
  target,
  toPhotos,
  startNow = false,
}: {
  save: (options: SaveOptions) => Promise<void>;
  target: FileLinkActionTarget;
  /** A video the phone's Photos app takes. */
  toPhotos: boolean;
  startNow?: boolean;
}) {
  const { state, run } = useSaveToDevice(save);
  useEffect(() => {
    if (startNow) run();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const error = typeof state === "object" && "error" in state ? state.error : null;
  return (
    <span className="relative">
      <HeaderButton
        testId="save-on-phone"
        label={saveLabel(state, toPhotos ? "Save to Photos" : "Save")}
        disabled={isSaving(state)}
        onClick={run}
      />
      {error && (
        <span role="alert" className={SAVE_NOTICE_CLASS}>
          <span className="block">Not saved. {error}</span>
          {isIosHomeScreenApp() && <SafariSaveLink target={target} className={HEADER_BUTTON_CLASS} />}
        </span>
      )}
    </span>
  );
}

const SAVE_NOTICE_CLASS =
  "absolute right-0 top-full z-20 mt-1 block w-64 max-w-[calc(100vw-4rem)] space-y-2 rounded-md border border-cc-error/40 bg-cc-card p-2.5 text-xs text-cc-error shadow-md";

const HEADER_BUTTON_CLASS =
  "h-8 rounded-lg border border-cc-border px-2.5 text-xs text-cc-fg transition-colors cursor-pointer hover:bg-cc-hover";

function HeaderButton({
  label,
  testId,
  disabled = false,
  onClick,
}: {
  label: string;
  /** Names the button in the UI log. */
  testId: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={testId}
      // aria-disabled rather than disabled, so the explaining tooltip still shows on hover.
      aria-disabled={disabled || undefined}
      className={`h-8 rounded-lg border border-cc-border px-2.5 text-xs transition-colors ${
        disabled ? "cursor-default text-cc-muted/60" : "cursor-pointer text-cc-fg hover:bg-cc-hover"
      }`}
    >
      {label}
    </button>
  );
}

/** The editor chosen in Settings, or null until it is known. */
function useEditorChoice(): EditorKind | null {
  const [editor, setEditor] = useState<EditorKind | null>(null);
  useEffect(() => {
    let cancelled = false;
    api
      .getSettings()
      .then((settings) => !cancelled && setEditor(settings.editorConfig?.editor ?? "none"))
      .catch(() => !cancelled && setEditor("none"));
    return () => {
      cancelled = true;
    };
  }, []);
  return editor;
}

/** A text file with line numbers and colours, scrolled to the lines a link points at. */
function TextFileView({
  path,
  content,
  line,
  endLine,
}: {
  path: string;
  content: string;
  line?: number;
  endLine?: number;
}) {
  const targetRef = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => {
    const language = content.length <= MAX_HIGHLIGHT_BYTES ? inferLanguageFromPath(path) : null;
    const highlighted = language ? highlightCode(content, language) : null;
    const all = highlighted ? splitHighlightedHtmlByLine(highlighted) : content.split("\n").map(escapeHtml);
    return all.slice(0, MAX_TEXT_LINES);
  }, [content, path]);
  const total = content.split("\n").length;
  const first = line && line > 0 ? line : undefined;
  const last = first ? Math.max(first, endLine ?? first) : undefined;

  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (first) targetRef.current?.scrollIntoView?.({ block: "center" });
    // Logs are read from the end, where the latest lines are.
    else if (/\.log$/i.test(path)) endRef.current?.scrollIntoView?.({ block: "end" });
  }, [first, path]);

  return (
    <div className="min-w-0 overflow-x-auto bg-cc-code-bg py-2 font-mono-code text-[12px] leading-relaxed text-cc-code-fg sm:text-[13px]">
      <div className="min-w-max">
        {lines.map((html, index) => {
          const number = index + 1;
          const marked = first !== undefined && number >= first && number <= last!;
          return (
            <div
              key={number}
              ref={number === first ? targetRef : undefined}
              className={`flex ${marked ? "bg-cc-primary/15" : ""}`}
              data-line={number}
              data-marked={marked || undefined}
            >
              <span className="w-12 shrink-0 select-none pr-3 text-right text-cc-muted/70">{number}</span>
              <span className="whitespace-pre pr-4" dangerouslySetInnerHTML={{ __html: html || " " }} />
            </div>
          );
        })}
      </div>
      <div ref={endRef} />
      {total > MAX_TEXT_LINES && (
        <div className="px-4 pt-2 text-xs text-cc-muted">
          Showing the first {MAX_TEXT_LINES.toLocaleString()} of {total.toLocaleString()} lines.
        </div>
      )}
    </div>
  );
}

/** A folder's files and subfolders; opening one shows it in a viewer above this one. */
function FolderView({
  sessionId,
  entries,
  truncated,
  onOpen,
}: {
  sessionId?: string;
  entries: FileLinkFolderEntry[];
  truncated: boolean;
  onOpen: (entry: FileLinkFolderEntry) => void;
}) {
  if (!entries.length) return <div className="text-sm text-cc-muted">This folder is empty.</div>;
  return (
    <div>
      <ul className="-mx-2 divide-y divide-cc-border/60">
        {entries.map((entry) => {
          const row = (
            <>
              {!entry.isDirectory && isImagePath(entry.name) ? (
                <RetryingImage
                  src={buildFileLinkImageVariantUrl({ path: entry.path, isRelative: false, sessionId }, "thumbnail")}
                  alt=""
                  loading="lazy"
                  className="h-8 w-8 shrink-0 rounded object-cover"
                />
              ) : (
                <EntryIcon folder={entry.isDirectory} />
              )}
              <span className="min-w-0 flex-1 truncate text-[14px] text-cc-fg">{entry.name}</span>
              <span className="shrink-0 text-[12px] tabular-nums text-cc-muted">
                {entry.isDirectory ? "" : formatSize(entry.size)}
              </span>
              <span className="hidden w-24 shrink-0 text-right text-[12px] text-cc-muted sm:block">
                {formatModified(entry.modifiedAt)}
              </span>
            </>
          );
          const rowClass = "flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left hover:bg-cc-hover";
          // HTML pages and PDFs open in a browser tab, as their links do.
          return (
            <li key={entry.path}>
              {!entry.isDirectory && opensInBrowserTab(entry.path) ? (
                <a
                  href={buildFileLinkBrowserUrl({ path: entry.path, isRelative: false, sessionId })}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={rowClass}
                >
                  {row}
                </a>
              ) : (
                <button type="button" className={rowClass} onClick={() => onOpen(entry)}>
                  {row}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {truncated && <div className="pt-2 text-xs text-cc-muted">Showing the first {entries.length} entries.</div>}
    </div>
  );
}

function isImagePath(path: string): boolean {
  return /\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(path);
}

/** Pages and documents the browser shows itself, in a new tab. */
export function opensInBrowserTab(path: string): boolean {
  return /\.(html|pdf)$/i.test(path);
}

function EntryIcon({ folder }: { folder: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      aria-hidden="true"
      className="h-4 w-8 shrink-0 text-cc-muted"
    >
      {folder ? (
        <path
          d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.5 1.5h4.5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z"
          strokeLinejoin="round"
        />
      ) : (
        <path d="M4 2h5l3 3v8.5a.5.5 0 0 1-.5.5h-7a.5.5 0 0 1-.5-.5zM9 2v3h3" strokeLinejoin="round" />
      )}
    </svg>
  );
}

function formatSize(bytes: number | undefined): string {
  if (bytes === undefined) return "unknown size";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatModified(modifiedAt: number): string {
  const date = new Date(modifiedAt);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
