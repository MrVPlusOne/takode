import {
  useCallback,
  useMemo,
  memo,
  useState,
  useEffect,
  useContext,
  Children,
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
} from "react";
import Markdown, { type Options as MarkdownOptions } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { rehypeCommitGroups } from "../utils/markdown-commit-groups.js";
import { api, type EditorKind } from "../api.js";
import { useShallow } from "zustand/react/shallow";
import { useStore } from "../store.js";
import { useSdkSessionRow } from "../hooks/useSdkSessionRow.js";
import { QuestCommitChip } from "./QuestCommitChip.js";
import { QuestInlineLink } from "./QuestInlineLink.js";
import type { QuestLinkSurface } from "./quest-link-surface.js";
import { CodeBlock } from "./MarkdownCodeBlock.js";
import { VisualBlock } from "./VisualBlock.js";
import { MarkdownTableWithViewer } from "./MarkdownTable.js";
import { SectionJumpList, jumpListSections, remarkSectionJumpList } from "./SectionJumpList.js";
import { showEditorOpenError } from "../utils/vscode-bridge.js";
import { editorOpenFor } from "../utils/editor-open.js";
import { useFileMachine } from "../remote-hosts.js";
import { isReservedQuestLinkHref, parseQuestLinkTarget, type QuestLinkTarget } from "../utils/quest-link-target.js";
import { writeClipboardText } from "../utils/copy-utils.js";
import { HighlightedText, buildHighlightPattern } from "./HighlightedText.js";
import { SessionInlineLink } from "./SessionInlineLink.js";
import { NotificationInlineLink } from "./NotificationInlineLink.js";
import { parseNotificationLinkHref } from "../../shared/notification-link.js";
import { parseTodoLinkHref } from "../../shared/todo-link.js";
import { TodoInlineLink } from "./TodoInlineLink.js";
import { ArtifactInlineLink } from "./ArtifactInlineLink.js";
import { splitPlainTakodeReferences } from "./composer-reference-utils.js";
import {
  KATEX_RENDER_OPTIONS,
  rehypeRestoreMathErrors,
  rehypeRestorePreparedMathMarkers,
  rehypeWrapMathSource,
  prepareMarkdownMathSource,
  remarkMathSourceCompatibility,
} from "../utils/markdown-math.js";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu.js";
import { useLongPress } from "../hooks/useLongPress.js";
import { Lightbox } from "./Lightbox.js";
import { ImagePathLinkContext, remarkImagePathLinks } from "./image-path-links.js";
import {
  InlineLocalImage,
  InlineLocalImagesContext,
  MarkdownLinkContext,
  ViewableImage,
  localImageOf,
  type ViewedImage,
} from "./inline-local-images.js";
import { openFileViewer, opensInBrowserTab } from "./FileViewer.js";
import {
  buildFileLinkBrowserUrl,
  buildFileLinkImageVariantUrl,
  downloadFileLink,
  fileLinkDownload,
  resolvedFileTarget,
  savesInSafari,
  savesThroughPage,
  savesThroughShareSheet,
  ShareNeedsTapError,
  resolveFileLinkAction,
  revealFileLinkInFinder,
  type FileLinkActionTarget,
  type FileLinkResolveResponse,
} from "../api/file-link-actions.js";
import { fileLinkMediaType } from "../../shared/file-link-media.js";
import { isNewWindowClick, newWindowClickLabel } from "../utils/artifact-window.js";
import { canOpenMediaWindow, openMediaWindow } from "../utils/media-window.js";
import { wrapSpacedFileLinkDestinations } from "../utils/markdown-file-link-destinations.js";
import { separateLazyLines } from "../utils/markdown-lazy-lines.js";
import { REMARK_GFM_OPTIONS } from "../utils/markdown-syntax.js";
import { remarkAllowedHtml, separateDetailsTags } from "../utils/markdown-allowed-html.js";
import {
  ARTIFACT_PLACEHOLDER_LANGUAGE,
  parseArtifactLinkHref,
  parseArtifactPlaceholder,
} from "../../shared/artifact-library.js";
import {
  DRAFT_POST_LANGUAGE,
  groupDraftPostsInMarkdown,
  parseDraftBlock,
  parseGroupedDraftPost,
} from "../../shared/draft-posts.js";
import { isSupportedLocalImagePath } from "../../shared/local-image-references.js";
import { CollapsedArtifact, FeedDraftPost } from "./ArtifactInline.js";

interface MarkdownAstNode {
  type: string;
  children?: MarkdownAstNode[];
  ordered?: boolean;
  start?: number | null;
  spread?: boolean;
  value?: string;
  url?: string;
  title?: string | null;
  position?: MarkdownAstPosition;
}

interface MarkdownAstPosition {
  start: { line: number; offset?: number };
  end: { line: number; offset?: number };
}

interface SessionLinkTarget {
  sessionNum: number;
  messageIndex?: number;
}

function parseSessionLinkFromHref(href?: string): SessionLinkTarget | null {
  if (!href) return null;
  const trimmed = href.trim();

  // session:304:1195 or session:304 (with optional // prefix)
  const match = trimmed.match(/^session:(?:\/\/)?(\d+)(?::(\d+))?$/i);
  if (!match) return null;

  const sessionNum = parseInt(match[1], 10);
  const messageIndex = match[2] != null ? parseInt(match[2], 10) : undefined;
  return { sessionNum, messageIndex };
}

function isMarkdownList(
  node: MarkdownAstNode | undefined,
  ordered: boolean,
): node is MarkdownAstNode & { type: "list"; children: MarkdownAstNode[]; ordered: boolean } {
  return Boolean(node && node.type === "list" && node.ordered === ordered && Array.isArray(node.children));
}

function isMarkdownListItem(
  node: MarkdownAstNode | undefined,
): node is MarkdownAstNode & { type: "listItem"; children: MarkdownAstNode[] } {
  return Boolean(node && node.type === "listItem" && Array.isArray(node.children));
}

function appendListToLastItem(targetList: MarkdownAstNode, nestedList: MarkdownAstNode): boolean {
  const lastItem = targetList.children?.[targetList.children.length - 1];
  if (!isMarkdownListItem(lastItem)) return false;
  lastItem.children = [...lastItem.children, nestedList];
  targetList.spread = Boolean(targetList.spread || nestedList.spread);
  return true;
}

function mergeOrderedListContinuations(children: MarkdownAstNode[]): void {
  let index = 0;
  while (index < children.length) {
    const current = children[index];
    if (!isMarkdownList(current, true)) {
      index += 1;
      continue;
    }

    let cursor = index + 1;
    let didMerge = false;

    while (true) {
      const bulletList = children[cursor];
      const nextOrderedList = children[cursor + 1];
      if (
        !isMarkdownList(bulletList, false) ||
        !isMarkdownList(nextOrderedList, true) ||
        (nextOrderedList.start != null && nextOrderedList.start !== 1)
      ) {
        break;
      }

      if (!appendListToLastItem(current, bulletList)) break;

      current.children = [...current.children, ...nextOrderedList.children];
      current.spread = Boolean(current.spread || nextOrderedList.spread);
      cursor += 2;
      didMerge = true;
    }

    if (!didMerge) {
      index += 1;
      continue;
    }

    while (isMarkdownList(children[cursor], false)) {
      if (!appendListToLastItem(current, children[cursor])) break;
      cursor += 1;
    }

    children.splice(index + 1, cursor - (index + 1));
  }
}

function normalizeOrderedListContinuations(node: MarkdownAstNode): void {
  if (!Array.isArray(node.children) || node.children.length === 0) return;

  for (const child of node.children) {
    normalizeOrderedListContinuations(child);
  }

  mergeOrderedListContinuations(node.children);
}

function remarkNormalizeOrderedListContinuations() {
  return (tree: MarkdownAstNode) => {
    normalizeOrderedListContinuations(tree);
  };
}

function transformPlainTakodeReferences(node: MarkdownAstNode): void {
  if (!Array.isArray(node.children) || shouldSkipPlainTakodeReferenceChildren(node)) return;

  const nextChildren: MarkdownAstNode[] = [];
  for (const child of node.children) {
    if (child.type !== "text" || typeof child.value !== "string") {
      transformPlainTakodeReferences(child);
      nextChildren.push(child);
      continue;
    }

    const segments = splitPlainTakodeReferences(child.value);
    if (segments.length === 1 && segments[0]?.kind === "text") {
      nextChildren.push(child);
      continue;
    }

    for (const segment of segments) {
      if (segment.kind === "text") {
        if (segment.text) nextChildren.push({ type: "text", value: segment.text });
        continue;
      }

      nextChildren.push({
        type: "link",
        url: segment.kind === "quest" ? `quest:${segment.questId}` : `session:${segment.sessionNum}`,
        title: null,
        children: [{ type: "text", value: segment.text }],
      });
    }
  }

  node.children = nextChildren;
}

function shouldSkipPlainTakodeReferenceChildren(node: MarkdownAstNode): boolean {
  return (
    node.type === "link" ||
    node.type === "linkReference" ||
    node.type === "definition" ||
    node.type === "code" ||
    node.type === "inlineCode"
  );
}

function remarkPlainTakodeReferences() {
  return (tree: MarkdownAstNode) => {
    transformPlainTakodeReferences(tree);
  };
}

/** A larger file the page fetches itself is saved from the viewer, whose button shows how much has arrived. */
const MAX_UNSEEN_SAVE_BYTES = 5 * 1024 * 1024;

/**
 * Typed text keeps its headings as typed: `# Title` stays a line of text with its `#`, and a line of
 * text over `===` stays two lines. A line of text over `---` is text followed by a divider, since a
 * divider is what people mean when they type that.
 */
function remarkHeadingsAsTyped() {
  return (tree: MarkdownAstNode, file: { value: unknown }) => {
    keepHeadingsAsTyped(tree, String(file.value));
  };
}

function keepHeadingsAsTyped(node: MarkdownAstNode, source: string): void {
  if (!Array.isArray(node.children)) return;
  for (const child of node.children) keepHeadingsAsTyped(child, source);
  node.children = mergeAdjacentLineParagraphs(node.children.flatMap((child) => headingAsTyped(child, source)));
}

function headingAsTyped(node: MarkdownAstNode, source: string): MarkdownAstNode[] {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (node.type !== "heading" || start == null || end == null) return [node];
  const children = node.children ?? [];
  const paragraph: MarkdownAstNode = { type: "paragraph", children, position: node.position };

  if (source[start] === "#") {
    // The parser drops the opening and closing `#` runs; put back exactly what was typed around the text.
    const textStart = children[0]?.position?.start.offset ?? end;
    const textEnd = children.at(-1)?.position?.end.offset ?? end;
    const opening = source.slice(start, textStart);
    const closing = source.slice(textEnd, end);
    paragraph.children = [
      ...(opening ? [{ type: "text", value: opening }] : []),
      ...children,
      ...(closing ? [{ type: "text", value: closing }] : []),
    ];
    return [paragraph];
  }

  // The underline line may start with quote markers or list indentation; keep only the run itself.
  const underlineLine = source.slice(source.lastIndexOf("\n", end - 1) + 1, end);
  const underline = /(=+|-+)\s*$/.exec(underlineLine)?.[1] ?? underlineLine.trim();
  if (underline.startsWith("-")) return [paragraph, { type: "thematicBreak" }];
  paragraph.children = [...children, { type: "break" }, { type: "text", value: underline }];
  return [paragraph];
}

/** A heading kept as text sits on its own line, so join it to paragraphs typed on the lines next to it. */
function mergeAdjacentLineParagraphs(nodes: MarkdownAstNode[]): MarkdownAstNode[] {
  const merged: MarkdownAstNode[] = [];
  for (const node of nodes) {
    const previous = merged.at(-1);
    const previousEndLine = previous?.position?.end.line;
    const startLine = node.position?.start.line;
    if (
      previous?.type !== "paragraph" ||
      node.type !== "paragraph" ||
      previousEndLine == null ||
      startLine !== previousEndLine + 1
    ) {
      merged.push(node);
      continue;
    }
    merged[merged.length - 1] = {
      ...previous,
      children: [...(previous.children ?? []), { type: "break" }, ...(node.children ?? [])],
      position: previous.position && node.position && { start: previous.position.start, end: node.position.end },
    };
  }
  return merged;
}

interface FileLinkTarget {
  path: string;
  line: number;
  column: number;
  endLine?: number;
  isRelative: boolean;
}

interface ResolvedFileLinkTarget {
  absolutePath: string;
  fallbackAbsolutePath?: string;
  line: number;
  column: number;
  endLine?: number;
}

interface FileLinkBaseContext {
  cwd: string | null;
  repoRoot: string | null;
  isWorktree: boolean;
}

interface MarkdownContentProps {
  text: string;
  size?: "default" | "sm" | "md";
  /** "conservative" is for text people type: smaller text, and headings stay as typed instead of becoming sections. */
  variant?: "full" | "conservative";
  id?: string;
  "data-testid"?: string;
  sessionId?: string;
  /**
   * The file this Markdown is (a report, a `.md` file): its relative links resolve beside it, and its
   * images with local paths show as pictures, as in any Markdown viewer.
   */
  fileBasePath?: string;
  searchHighlight?: { query: string; mode: "strict" | "fuzzy"; isCurrent: boolean } | null;
  enableChatSelectionMenu?: boolean;
  wrapLongContent?: boolean;
  className?: string;
  onSessionNavigate?: () => void;
  stopLinkPropagation?: boolean;
  fileLinkMode?: "interactive" | "text-only";
  questLinkSurface?: QuestLinkSurface;
  /** A long report: list its `##` sections before the first one, to jump between them. */
  sectionJumpList?: boolean;
  /**
   * The text is a Markdown file's content (a report, a `.md` file, a memory note): a single newline
   * joins lines into one paragraph, as in any Markdown viewer, so files wrapped at a fixed width read
   * as paragraphs. Otherwise each newline shows as a line break, as people expect of typed messages,
   * and a line typed without its quote's `>` or its list item's indentation starts outside that quote
   * or item, as the message box draws it.
   */
  markdownFile?: boolean;
}

function isAbsoluteFilePath(path: string): boolean {
  return path.startsWith("/") || /^\/[A-Za-z]:\//.test(path) || /^[A-Za-z]:[\\/]/.test(path);
}

function normalizeRepoRelativePath(path: string): string | null {
  const normalized = path.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!normalized) return null;

  const parts = normalized.split("/");
  const safeParts: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") return null;
    safeParts.push(part);
  }

  return safeParts.length > 0 ? safeParts.join("/") : null;
}

function normalizePathSeparators(path: string): string {
  return path.replace(/\\/g, "/");
}

function getPathBasename(path: string | null): string | null {
  if (!path) return null;
  const normalized = normalizePathSeparators(path).replace(/\/+$/, "");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) || null : normalized || null;
}

function getCurrentFileLinkRoot(base: FileLinkBaseContext): string | null {
  if (base.isWorktree && base.cwd) return base.cwd;
  return base.repoRoot || base.cwd;
}

function parseStaleWorktreePath(targetPath: string): { staleRepoName: string; relativeWithinRepo: string } | null {
  const normalizedTarget = normalizePathSeparators(targetPath);
  const match = normalizedTarget.match(/^(.+\/\.companion\/worktrees\/([^/]+)\/[^/]+)(\/.+)$/);
  if (!match) return null;

  return { staleRepoName: match[2], relativeWithinRepo: match[3] };
}

function remapStaleWorktreePath(
  targetPath: string,
  root: string | null,
  expectedRepoName: string | null,
): string | null {
  if (!root || !expectedRepoName) return null;

  const parsed = parseStaleWorktreePath(targetPath);
  if (!parsed) return null;
  const { staleRepoName, relativeWithinRepo } = parsed;
  if (staleRepoName !== expectedRepoName) return null;

  const normalizedRoot = root.replace(/[\\/]+$/, "");
  return `${normalizedRoot}${relativeWithinRepo}`;
}

function resolveFileLinkTarget(target: FileLinkTarget, base: FileLinkBaseContext): ResolvedFileLinkTarget | null {
  if (!target.isRelative) {
    const currentRoot = getCurrentFileLinkRoot(base);
    const repoName = getPathBasename(base.repoRoot) || getPathBasename(base.cwd);
    const remappedAbsolutePath = remapStaleWorktreePath(target.path, currentRoot, repoName);
    const repoRootFallback = remapStaleWorktreePath(target.path, base.repoRoot, getPathBasename(base.repoRoot));
    return {
      absolutePath: remappedAbsolutePath || target.path,
      ...(repoRootFallback && repoRootFallback !== remappedAbsolutePath && repoRootFallback !== target.path
        ? { fallbackAbsolutePath: repoRootFallback }
        : {}),
      line: target.line,
      column: target.column,
      ...(Number.isFinite(target.endLine) ? { endLine: Number(target.endLine) } : {}),
    };
  }

  const normalizedRelativePath = normalizeRepoRelativePath(target.path);
  const repoRoot = getCurrentFileLinkRoot(base);
  if (!normalizedRelativePath || !repoRoot) return null;

  const separator = repoRoot.includes("\\") ? "\\" : "/";
  const normalizedRepoRoot = repoRoot.replace(/[\\/]+$/, "");
  const relativePath = separator === "\\" ? normalizedRelativePath.replace(/\//g, "\\") : normalizedRelativePath;

  return {
    absolutePath: `${normalizedRepoRoot}${separator}${relativePath}`,
    line: target.line,
    column: target.column,
    ...(Number.isFinite(target.endLine) ? { endLine: Number(target.endLine) } : {}),
  };
}

function formatFileLinkLocation(target: Pick<FileLinkTarget, "line" | "column" | "endLine">): string {
  if (Number.isFinite(target.endLine) && Number(target.endLine) >= target.line) {
    return `:${target.line}-${Number(target.endLine)}`;
  }
  if (target.column > 1) {
    return `:${target.line}:${target.column}`;
  }
  return `:${target.line}`;
}

function getFileLinkBasePath(
  sessionId: string | undefined,
  currentSessionId: string | null,
  sessions: Map<string, { cwd?: string; repo_root?: string; is_worktree?: boolean }>,
  sdkSessions: Array<{ sessionId: string; cwd?: string; repoRoot?: string; isWorktree?: boolean }>,
): FileLinkBaseContext {
  const activeSessionId = sessionId ?? currentSessionId;
  if (!activeSessionId) {
    return { cwd: null, repoRoot: null, isWorktree: false };
  }

  const bridgeState = sessions.get(activeSessionId);
  const sdkState = sdkSessions.find((session) => session.sessionId === activeSessionId);
  const sessionCwd = bridgeState?.cwd || sdkState?.cwd || null;
  const repoRoot = bridgeState?.repo_root || sdkState?.repoRoot || null;
  const isWorktree = bridgeState?.is_worktree || sdkState?.isWorktree || false;

  return { cwd: sessionCwd, repoRoot, isWorktree };
}

function parseFileLinkFromHref(href?: string): FileLinkTarget | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (!/^file:/i.test(trimmed)) return null;

  let raw = trimmed.slice(5);
  if (!raw) return null;
  if (raw.startsWith("///")) {
    raw = raw.slice(2);
  } else if (raw.startsWith("//")) {
    const slashAt = raw.indexOf("/", 2);
    raw = slashAt >= 0 ? raw.slice(slashAt) : "/";
  }

  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }

  let path = decoded;
  let line = 1;
  let column = 1;
  let endLine: number | undefined;

  const lineRangeMatch = decoded.match(/^(.*):(\d+)-(\d+)$/);
  if (lineRangeMatch) {
    path = lineRangeMatch[1];
    line = Number.parseInt(lineRangeMatch[2], 10);
    endLine = Number.parseInt(lineRangeMatch[3], 10);
  } else {
    const lineColMatch = decoded.match(/^(.*):(\d+):(\d+)$/);
    if (lineColMatch) {
      path = lineColMatch[1];
      line = Number.parseInt(lineColMatch[2], 10);
      column = Number.parseInt(lineColMatch[3], 10);
    } else {
      const lineOnlyMatch = decoded.match(/^(.*):(\d+)$/);
      if (lineOnlyMatch) {
        path = lineOnlyMatch[1];
        line = Number.parseInt(lineOnlyMatch[2], 10);
      }
    }
  }

  const isAbsolute = isAbsoluteFilePath(path);
  if (line < 1 || column < 1) return null;
  if (Number.isFinite(endLine) && Number(endLine) < line) return null;

  return {
    path,
    line,
    column,
    ...(Number.isFinite(endLine) ? { endLine: Number(endLine) } : {}),
    isRelative: !isAbsolute,
  };
}

function parseStandardFileLinkFromHref(href?: string): FileLinkTarget | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//") || /^file:/i.test(trimmed)) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^[A-Za-z]:[\\/]/.test(trimmed)) return null;

  let decoded = trimmed;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {
    return null;
  }

  const hashIndex = decoded.indexOf("#");
  const queryIndex = decoded.indexOf("?");
  const endIndex = Math.min(...[hashIndex, queryIndex].filter((index) => index >= 0), decoded.length);
  const rawPath = decoded.slice(0, endIndex);
  const fragment = hashIndex >= 0 ? decoded.slice(hashIndex + 1).split("?")[0] : "";
  const target = parseFilePathLocation(rawPath, parseLineFragment(fragment));
  if (!target || !looksLikeLocalFilePath(target.path) || hasUnsafePathTraversal(target.path)) return null;
  return target;
}

function parseFilePathLocation(rawPath: string, fragmentLocation?: Partial<FileLinkTarget>): FileLinkTarget | null {
  let path = rawPath.replace(/^\.\//, "");
  if (!path) return null;
  let line = fragmentLocation?.line ?? 1;
  let column = fragmentLocation?.column ?? 1;
  let endLine = fragmentLocation?.endLine;

  if (!fragmentLocation?.line) {
    const lineRangeMatch = path.match(/^(.*):(\d+)-(\d+)$/);
    const lineColMatch = path.match(/^(.*):(\d+):(\d+)$/);
    const lineOnlyMatch = path.match(/^(.*):(\d+)$/);
    const match = lineRangeMatch || lineColMatch || lineOnlyMatch;
    if (match) {
      path = match[1];
      line = Number.parseInt(match[2], 10);
      if (lineRangeMatch) endLine = Number.parseInt(lineRangeMatch[3], 10);
      if (lineColMatch) column = Number.parseInt(lineColMatch[3], 10);
    }
  }

  if (line < 1 || column < 1) return null;
  if (Number.isFinite(endLine) && Number(endLine) < line) return null;
  return {
    path,
    line,
    column,
    ...(Number.isFinite(endLine) ? { endLine: Number(endLine) } : {}),
    isRelative: !isAbsoluteFilePath(path),
  };
}

function parseLineFragment(fragment: string): Partial<FileLinkTarget> | undefined {
  const match = fragment.match(/^L(\d+)(?:-L?(\d+))?$/i);
  if (!match) return undefined;
  const line = Number.parseInt(match[1], 10);
  const endLine = match[2] ? Number.parseInt(match[2], 10) : undefined;
  return { line, column: 1, ...(Number.isFinite(endLine) ? { endLine } : {}) };
}

function looksLikeLocalFilePath(path: string): boolean {
  const basename = getPathBasename(path);
  const extensionlessFiles = new Set(["readme", "makefile", "dockerfile", "claude", "agents"]);
  return Boolean(basename && (basename.includes(".") || extensionlessFiles.has(basename.toLowerCase())));
}

function hasUnsafePathTraversal(path: string): boolean {
  return normalizePathSeparators(path)
    .split("/")
    .some((part) => part === "..");
}

function transformMarkdownUrl(url: string): string {
  if (
    parseQuestLinkTarget(url) ||
    parseSessionLinkFromHref(url) != null ||
    parseNotificationLinkHref(url) ||
    parseArtifactLinkHref(url) ||
    parseFileLinkFromHref(url)
  ) {
    return url;
  }
  if (isReservedQuestLinkHref(url) || /^file:/i.test(url.trim())) return "";
  // Block dangerous protocols while preserving normal links.
  const normalized = url.toLowerCase().replace(/[\u0000-\u001f\u007f\s]+/g, "");
  if (
    normalized.startsWith("javascript:") ||
    normalized.startsWith("vbscript:") ||
    normalized.startsWith("data:text/html")
  ) {
    return "";
  }
  return url;
}

function TextOnlyFileMarkdownLink({ children, wrapLongContent }: { children: ReactNode; wrapLongContent: boolean }) {
  return (
    <span
      className={`inline-block max-w-full align-baseline text-cc-primary ${
        wrapLongContent ? "break-words [overflow-wrap:anywhere]" : ""
      }`}
      data-read-only-file-link="true"
    >
      {children}
    </span>
  );
}

export const MarkdownContent = memo(function MarkdownContent({
  text,
  size = "default",
  variant = "full",
  id,
  "data-testid": dataTestId,
  sessionId,
  fileBasePath,
  searchHighlight,
  enableChatSelectionMenu = false,
  wrapLongContent = false,
  className = "",
  onSessionNavigate,
  stopLinkPropagation = false,
  fileLinkMode = "interactive",
  questLinkSurface = "legacy",
  sectionJumpList = false,
  markdownFile = false,
}: MarkdownContentProps) {
  const sizeClass =
    size === "sm"
      ? "text-xs"
      : size === "md"
        ? "text-sm"
        : variant === "conservative"
          ? "text-[13px] sm:text-[14px]"
          : "text-[14px] sm:text-[15px]";

  const isConservative = variant === "conservative";
  const chatMessageLineHeight = useStore((s) => s.chatMessageLineHeight);
  const preparedMath = useMemo(
    () =>
      prepareMarkdownMathSource(
        wrapSpacedFileLinkDestinations(
          separateDetailsTags(groupDraftPostsInMarkdown(markdownFile ? text : separateLazyLines(text))),
        ),
      ),
    [text, markdownFile],
  );
  const imagePathLinks = useContext(ImagePathLinkContext);
  const inlineLocalImages = useContext(InlineLocalImagesContext);
  // Kept here, not in the image: the components below are rebuilt when a search highlight or the
  // line height changes, which would close a viewer kept in the image.
  const [viewedImage, setViewedImage] = useState<ViewedImage | null>(null);
  const imagePathLinksPlugin = useMemo<NonNullable<MarkdownOptions["remarkPlugins"]>>(
    () =>
      imagePathLinks
        ? [[remarkImagePathLinks, { isLinkable: (path: string) => imagePathLinks.has({ path, isRelative: false }) }]]
        : [],
    [imagePathLinks],
  );

  // Helper: replaces string children with HighlightedText when search is active
  const hl = searchHighlight;
  const highlightChildren = useCallback(
    (children: ReactNode): ReactNode => {
      if (!hl || !hl.query) return children;
      return Children.map(children, (child) => {
        if (typeof child === "string") {
          return <HighlightedText text={child} query={hl.query} mode={hl.mode} isCurrent={hl.isCurrent} />;
        }
        return child;
      });
    },
    [hl],
  );

  const mathHighlightClass = useCallback(
    (source: string | undefined): string => {
      if (!source || !hl?.query) return "";
      const pattern = buildHighlightPattern(hl.query, hl.mode);
      if (!pattern || !pattern.test(source)) return "";
      return hl.isCurrent
        ? "bg-amber-400/70 dark:bg-amber-400/50 rounded-sm"
        : "bg-amber-400/25 dark:bg-amber-400/20 rounded-sm";
    },
    [hl],
  );

  const renderFileLink = useCallback(
    (href: string, children: ReactNode): ReactNode | null => {
      let fileTarget = parseFileLinkFromHref(href);
      if (!fileTarget && fileBasePath) {
        const besideFile = pathBesideFile(href, fileBasePath);
        fileTarget = besideFile ? parseFileLinkFromHref(`file:${besideFile}`) : null;
      }
      fileTarget ??= parseStandardFileLinkFromHref(href);
      if (!fileTarget) return null;
      if (fileLinkMode === "text-only") {
        return <TextOnlyFileMarkdownLink wrapLongContent={wrapLongContent}>{children}</TextOnlyFileMarkdownLink>;
      }
      return (
        <FileMarkdownLink
          target={fileTarget}
          sessionId={sessionId}
          wrapLongContent={wrapLongContent}
          stopPropagation={stopLinkPropagation}
        >
          {children}
        </FileMarkdownLink>
      );
    },
    [fileBasePath, fileLinkMode, wrapLongContent, sessionId, stopLinkPropagation],
  );

  // Stable between renders: a new component type for a tag makes React rebuild every element
  // rendered with it, so opening the image viewer would reload the document's images and
  // collapse a long report around the reader.
  const components = useMemo<NonNullable<MarkdownOptions["components"]>>(
    () => ({
      span: ({ children, className, node: _node, ...props }) => {
        const rawMathSource = (props as unknown as Record<string, unknown>)["data-math-source"];
        const mathSource = typeof rawMathSource === "string" ? rawMathSource : undefined;
        const highlightClass = mathHighlightClass(mathSource);
        return (
          <span
            {...props}
            className={`${className ?? ""} ${highlightClass}`.trim() || undefined}
            data-math-highlighted={highlightClass ? "true" : undefined}
          >
            {children}
          </span>
        );
      },
      p: ({ children }) => <p className="mb-2.5 last:mb-0">{highlightChildren(children)}</p>,
      strong: ({ children }) => <strong className="font-semibold text-cc-fg">{highlightChildren(children)}</strong>,
      em: ({ children }) => <em className="italic">{highlightChildren(children)}</em>,
      u: ({ children }) => <u>{highlightChildren(children)}</u>,
      details: ({ children, open }) => (
        <details
          open={open}
          className="group/details mb-2.5 rounded-lg border border-cc-border px-3 py-1.5 last:mb-0 open:pb-2.5"
        >
          {children}
        </details>
      ),
      summary: ({ children }) => (
        <summary className="-mx-3 -my-1.5 cursor-pointer select-none px-3 py-1.5 font-medium text-cc-fg marker:text-cc-muted group-open/details:mb-2">
          {highlightChildren(children)}
        </summary>
      ),
      h1: ({ children }) => <h1 className="text-xl font-bold text-cc-fg mt-4 mb-2">{highlightChildren(children)}</h1>,
      h2: ({ children }) => (
        <h2 className="text-lg font-bold text-cc-fg mt-3 mb-2 scroll-mt-4">{highlightChildren(children)}</h2>
      ),
      h3: ({ children }) => (
        <h3 className="text-base font-semibold text-cc-fg mt-3 mb-1">{highlightChildren(children)}</h3>
      ),
      ul: ({ children }) => <ul className="list-disc pl-5 mb-2.5 space-y-0.5">{children}</ul>,
      ol: ({ children, start }) => (
        <ol start={start} className="list-decimal pl-5 mb-2.5 space-y-0.5">
          {children}
        </ol>
      ),
      li: ({ children }) => (
        <li className="text-cc-fg" style={{ lineHeight: chatMessageLineHeight }}>
          {highlightChildren(children)}
        </li>
      ),
      a: ({ href, children: content }) => {
        // An image inside a link follows the link instead of opening the image viewer.
        const children =
          content == null ? content : <MarkdownLinkContext.Provider value>{content}</MarkdownLinkContext.Provider>;
        const questTarget = parseQuestLinkTarget(href);
        if (questTarget?.delivery) {
          return (
            <QuestCommitChip
              questId={questTarget.questId}
              deliveryId={questTarget.delivery.id}
              sha={questTarget.delivery.sha}
              range={questTarget.delivery.range}
            >
              {children}
            </QuestCommitChip>
          );
        }
        if (questTarget) {
          return (
            <QuestMarkdownLink
              target={questTarget}
              wrapLongContent={wrapLongContent}
              stopPropagation={stopLinkPropagation}
              surface={questLinkSurface}
              onSessionNavigate={onSessionNavigate}
            >
              {children}
            </QuestMarkdownLink>
          );
        }
        if (!href) {
          return <span>{children}</span>;
        }
        const notificationLink = parseNotificationLinkHref(href);
        if (notificationLink) {
          return (
            <NotificationInlineLink
              sessionNum={notificationLink.sessionNum}
              notificationId={notificationLink.notificationId}
              className={`text-cc-primary hover:underline ${wrapLongContent ? "break-words [overflow-wrap:anywhere]" : ""}`}
              onNavigate={onSessionNavigate}
              stopPropagation={stopLinkPropagation}
            >
              {children}
            </NotificationInlineLink>
          );
        }
        const todoTarget = parseTodoLinkHref(href);
        if (todoTarget) {
          return (
            <TodoInlineLink
              target={todoTarget}
              className={`text-cc-primary hover:underline ${wrapLongContent ? "break-words [overflow-wrap:anywhere]" : ""}`}
              stopPropagation={stopLinkPropagation}
            >
              {children}
            </TodoInlineLink>
          );
        }
        const artifactTarget = parseArtifactLinkHref(href);
        if (artifactTarget) {
          return (
            <ArtifactInlineLink
              target={artifactTarget}
              className={`text-cc-primary hover:underline ${wrapLongContent ? "break-words [overflow-wrap:anywhere]" : ""}`}
              stopPropagation={stopLinkPropagation}
            >
              {children}
            </ArtifactInlineLink>
          );
        }
        const sessionLink = parseSessionLinkFromHref(href);
        if (sessionLink != null) {
          return (
            <SessionMarkdownLink
              sessionNum={sessionLink.sessionNum}
              messageIndex={sessionLink.messageIndex}
              wrapLongContent={wrapLongContent}
              onNavigate={onSessionNavigate}
              stopPropagation={stopLinkPropagation}
            >
              {children}
            </SessionMarkdownLink>
          );
        }
        const fileLink = renderFileLink(href, children);
        if (fileLink) return fileLink;
        return (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={stopLinkPropagation ? (e) => e.stopPropagation() : undefined}
            className={`inline-block max-w-full align-baseline text-cc-primary hover:underline ${
              wrapLongContent ? "break-words [overflow-wrap:anywhere]" : ""
            }`}
          >
            {children}
          </a>
        );
      },
      img: ({ node: _node, src, alt, title }) => {
        // A browser cannot load a local path as <img src>. In chat it stays a file link, as feed
        // surfaces show local image paths as thumbnails below the text; a Markdown file (a report)
        // and surfaces that ask for it show the picture, read through the session whose file it is.
        const source = typeof src === "string" ? src : "";
        const fileLink = source ? renderFileLink(source, alt || getPathBasename(source) || source) : null;
        const localImage = source && (inlineLocalImages || fileBasePath) ? localImageOf(source) : null;
        const besideFile = !localImage && source && fileBasePath ? pathBesideFile(source, fileBasePath) : null;
        const shownImage =
          localImage ??
          (besideFile && isSupportedLocalImagePath(besideFile) ? { path: besideFile, isRelative: false } : null);
        if (shownImage) {
          return (
            <InlineLocalImage
              path={shownImage.path}
              isRelative={shownImage.isRelative}
              // A report's pictures are part of the document, so they show at full size.
              variant={shownImage.variant ?? (inlineLocalImages ? undefined : "full")}
              alt={alt ?? ""}
              sessionId={shownImage.sessionId ?? inlineLocalImages?.sessionId ?? sessionId}
              refreshKey={inlineLocalImages?.refreshKey ?? ""}
              modifiedAt={inlineLocalImages?.modifiedAt?.[source]}
              fallback={fileLink ?? alt}
              onOpen={setViewedImage}
            />
          );
        }
        if (fileLink) return fileLink;
        return source ? (
          <ViewableImage src={source} alt={alt ?? ""} title={title} onOpen={setViewedImage} />
        ) : (
          <img alt={alt} />
        );
      },
      blockquote: ({ children }) => (
        <blockquote className="border-l-2 border-cc-primary/30 pl-3 my-2 text-cc-muted italic">{children}</blockquote>
      ),
      hr: () => <hr className="border-cc-border my-4" />,
      code: (props: ComponentProps<"code">) => {
        const { children, className } = props;
        const match = /language-(\w+)/.exec(className || "");
        const isBlock = match || (typeof children === "string" && children.includes("\n"));

        // A post's draft blocks, gathered into one fence: one card with the message and its replies.
        const postFence = className?.split(/\s+/).includes(`language-${DRAFT_POST_LANGUAGE}`);
        if (postFence || match?.[1] === "draft") {
          const post = postFence
            ? parseGroupedDraftPost(String(children).trim())
            : (() => {
                const block = parseDraftBlock(String(children).replace(/\n$/, ""));
                return { ...(block.title ? { title: block.title } : {}), blocks: [block] };
              })();
          if (post) {
            return (
              <FeedDraftPost
                post={post}
                renderMarkdown={(markdown) => (
                  <MarkdownContent
                    text={markdown}
                    size={size}
                    sessionId={sessionId}
                    fileBasePath={fileBasePath}
                    enableChatSelectionMenu={enableChatSelectionMenu}
                    wrapLongContent={wrapLongContent}
                    onSessionNavigate={onSessionNavigate}
                    stopLinkPropagation={stopLinkPropagation}
                    fileLinkMode={fileLinkMode}
                    questLinkSurface={questLinkSurface}
                  />
                )}
                attachments={{
                  render: (attachment) =>
                    isSupportedLocalImagePath(attachment.path) ? (
                      <InlineLocalImage
                        path={attachment.path}
                        isRelative={false}
                        alt=""
                        sessionId={inlineLocalImages?.sessionId ?? sessionId}
                        refreshKey={inlineLocalImages?.refreshKey ?? ""}
                        fallback={renderFileLink(`file:${attachment.path}`, getPathBasename(attachment.path))}
                        onOpen={setViewedImage}
                      />
                    ) : (
                      renderFileLink(`file:${attachment.path}`, getPathBasename(attachment.path) || attachment.path)
                    ),
                  copySource: (attachment) =>
                    isSupportedLocalImagePath(attachment.path)
                      ? localImageFileUrl(attachment.path, inlineLocalImages?.sessionId ?? sessionId)
                      : null,
                }}
              />
            );
          }
        }

        // A library version a newer one replaced: one collapsed line; its content was not sent.
        if (className?.split(/\s+/).includes(`language-${ARTIFACT_PLACEHOLDER_LANGUAGE}`)) {
          const marker = parseArtifactPlaceholder(String(children).trim());
          if (marker) {
            return (
              <CollapsedArtifact
                marker={marker}
                renderMarkdown={(markdown, options) => (
                  <MarkdownContent
                    text={markdown}
                    size={size}
                    sessionId={sessionId}
                    fileBasePath={fileBasePath}
                    markdownFile={options?.markdownFile}
                    wrapLongContent={wrapLongContent}
                    onSessionNavigate={onSessionNavigate}
                    stopLinkPropagation={stopLinkPropagation}
                    fileLinkMode={fileLinkMode}
                    questLinkSurface={questLinkSurface}
                  />
                )}
              />
            );
          }
        }

        if (match?.[1] === "visual") {
          return <VisualBlock source={String(children).replace(/\n$/, "")} />;
        }

        if (isBlock) {
          return (
            <CodeBlock lang={match?.[1] || ""} wrapLongContent={wrapLongContent}>
              {children}
            </CodeBlock>
          );
        }

        return (
          <code
            className={`px-1 py-0.5 rounded bg-cc-code-bg/30 text-[13px] font-mono-code text-cc-primary ${
              wrapLongContent ? "whitespace-normal break-all" : ""
            }`}
          >
            {highlightChildren(children)}
          </code>
        );
      },
      pre: ({ children }) => <>{children}</>,
      nav: ({ node: _node, ...props }) => {
        const sections = jumpListSections((props as Record<string, unknown>)["data-sections"]);
        return sections ? <SectionJumpList sections={sections} /> : <nav {...props} />;
      },
      table: ({ children }) => <MarkdownTableWithViewer>{children}</MarkdownTableWithViewer>,
      thead: ({ children }) => <thead className="bg-cc-code-bg/50">{children}</thead>,
      th: ({ children }) => (
        <th className="px-3 py-1.5 text-left text-xs font-semibold text-cc-fg border-b border-cc-border">
          {highlightChildren(children)}
        </th>
      ),
      td: ({ children }) => (
        <td className="px-3 py-1.5 text-xs text-cc-fg border-b border-cc-border">{highlightChildren(children)}</td>
      ),
    }),
    [
      chatMessageLineHeight,
      enableChatSelectionMenu,
      fileBasePath,
      fileLinkMode,
      highlightChildren,
      inlineLocalImages,
      mathHighlightClass,
      onSessionNavigate,
      questLinkSurface,
      renderFileLink,
      sessionId,
      size,
      stopLinkPropagation,
      wrapLongContent,
    ],
  );

  return (
    <div
      id={id}
      data-testid={dataTestId}
      className={`markdown-body ${sizeClass} text-cc-fg overflow-hidden break-words ${
        wrapLongContent ? "min-w-0 max-w-full [overflow-wrap:anywhere]" : ""
      } ${className}`}
      style={{ lineHeight: chatMessageLineHeight }}
      data-chat-selection-scope={enableChatSelectionMenu ? "true" : undefined}
    >
      <Markdown
        remarkPlugins={[
          [remarkGfm, REMARK_GFM_OPTIONS],
          remarkAllowedHtml,
          remarkMath,
          ...(markdownFile ? [] : [remarkBreaks]),
          remarkNormalizeOrderedListContinuations,
          ...(isConservative ? [remarkHeadingsAsTyped] : []),
          remarkPlainTakodeReferences,
          ...imagePathLinksPlugin,
          [remarkMathSourceCompatibility, preparedMath],
          ...(sectionJumpList ? [remarkSectionJumpList] : []),
        ]}
        rehypePlugins={[
          rehypeCommitGroups,
          [rehypeRestorePreparedMathMarkers, preparedMath],
          rehypeWrapMathSource,
          [rehypeKatex, KATEX_RENDER_OPTIONS],
          rehypeRestoreMathErrors,
        ]}
        urlTransform={transformMarkdownUrl}
        components={components}
      >
        {preparedMath.renderText}
      </Markdown>
      {viewedImage && (
        <Lightbox
          src={viewedImage.src}
          alt={viewedImage.alt}
          download={viewedImage.download}
          onClose={() => setViewedImage(null)}
        />
      )}
    </div>
  );
}, areMarkdownContentPropsEqual);

function areMarkdownContentPropsEqual(prev: MarkdownContentProps, next: MarkdownContentProps): boolean {
  return (
    prev.text === next.text &&
    prev.size === next.size &&
    prev.variant === next.variant &&
    prev.id === next.id &&
    prev["data-testid"] === next["data-testid"] &&
    prev.sessionId === next.sessionId &&
    prev.fileBasePath === next.fileBasePath &&
    prev.enableChatSelectionMenu === next.enableChatSelectionMenu &&
    prev.wrapLongContent === next.wrapLongContent &&
    prev.className === next.className &&
    prev.onSessionNavigate === next.onSessionNavigate &&
    prev.stopLinkPropagation === next.stopLinkPropagation &&
    prev.fileLinkMode === next.fileLinkMode &&
    prev.questLinkSurface === next.questLinkSurface &&
    prev.sectionJumpList === next.sectionJumpList &&
    searchHighlightEqual(prev.searchHighlight, next.searchHighlight)
  );
}

function searchHighlightEqual(
  prev: MarkdownContentProps["searchHighlight"],
  next: MarkdownContentProps["searchHighlight"],
): boolean {
  if (prev === next) return true;
  if (!prev || !next) return !prev && !next;
  return prev.query === next.query && prev.mode === next.mode && prev.isCurrent === next.isCurrent;
}

function QuestMarkdownLink({
  target,
  children,
  wrapLongContent,
  stopPropagation,
  surface,
  onSessionNavigate,
}: {
  target: QuestLinkTarget;
  children: ReactNode;
  wrapLongContent: boolean;
  stopPropagation: boolean;
  surface: QuestLinkSurface;
  onSessionNavigate?: () => void;
}) {
  const className = `cc-quest-link hover:underline ${wrapLongContent ? "break-words [overflow-wrap:anywhere]" : ""}`;
  return (
    <QuestInlineLink
      questId={target.questId}
      feedbackIndex={target.feedbackIndex}
      round={target.round}
      className={className}
      stopPropagation={stopPropagation}
      surface={surface}
      onSessionNavigate={onSessionNavigate}
    >
      {children}
    </QuestInlineLink>
  );
}

function SessionMarkdownLink({
  sessionNum,
  messageIndex,
  children,
  wrapLongContent,
  onNavigate,
  stopPropagation,
}: {
  sessionNum: number;
  messageIndex?: number;
  children: ReactNode;
  wrapLongContent: boolean;
  onNavigate?: () => void;
  stopPropagation: boolean;
}) {
  const sessionId = useSdkSessionRow(null, sessionNum)?.sessionId ?? null;

  return (
    <SessionInlineLink
      sessionId={sessionId}
      sessionNum={sessionNum}
      messageIndex={messageIndex}
      className={`text-cc-primary hover:underline ${wrapLongContent ? "break-words [overflow-wrap:anywhere]" : ""}`}
      onNavigate={onNavigate}
      stopPropagation={stopPropagation}
    >
      {children}
    </SessionInlineLink>
  );
}

function FileMarkdownLink({
  target,
  sessionId,
  children,
  wrapLongContent,
  stopPropagation,
}: {
  target: FileLinkTarget;
  sessionId?: string;
  children: ReactNode;
  wrapLongContent: boolean;
  stopPropagation: boolean;
}) {
  const currentSessionId = useStore((s) => s.currentSessionId);
  // Select only the three base-path fields, so other session updates do not re-render every file link.
  const basePath = useStore(
    useShallow((s) => getFileLinkBasePath(sessionId, s.currentSessionId, s.sessions, s.sdkSessions)),
  );
  const activeSessionId = sessionId ?? currentSessionId ?? undefined;
  const imagePathLinks = useContext(ImagePathLinkContext);
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);
  const [fileInfo, setFileInfo] = useState<FileLinkResolveResponse | null>(null);
  const [fileInfoError, setFileInfoError] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorKind | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const resolvedTarget = useMemo(() => resolveFileLinkTarget(target, basePath), [basePath, target]);
  const actionTarget = useMemo<FileLinkActionTarget>(
    () => ({
      path: target.path,
      isRelative: target.isRelative,
      ...(activeSessionId ? { sessionId: activeSessionId } : {}),
    }),
    [activeSessionId, target.isRelative, target.path],
  );

  useEffect(() => {
    if (!menuPosition) return;
    let cancelled = false;
    setFileInfo(null);
    setFileInfoError(null);
    api
      .getSettings()
      .then((settings) => !cancelled && setEditor(settings.editorConfig?.editor ?? "none"))
      .catch(() => !cancelled && setEditor("none"));
    resolveFileLinkAction(actionTarget)
      .then((info) => {
        if (!cancelled) setFileInfo(info);
      })
      .catch((error) => {
        if (!cancelled) setFileInfoError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      cancelled = true;
    };
  }, [actionTarget, menuPosition]);

  // Images open in the image preview; everything else in Takode's file viewer, read on the
  // machine that holds the file, which works on phones and across machines. The editor is an
  // explicit action in the viewer and the link's menu.
  const openDefaultTarget = useCallback(async () => {
    try {
      const info = await resolveFileLinkAction(actionTarget);
      if (info.isImage) {
        setPreviewUrl(buildFileLinkImageVariantUrl(actionTarget, "full"));
        return;
      }
    } catch (error) {
      console.warn("[MarkdownContent] Failed to resolve file link before opening it; opening the viewer.", error);
    }
    openFileViewer({
      ...actionTarget,
      ...(target.line > 1 || Number.isFinite(target.endLine) ? { line: target.line } : {}),
      ...(Number.isFinite(target.endLine) ? { endLine: Number(target.endLine) } : {}),
    });
  }, [actionTarget, target.endLine, target.line]);

  const opensInBrowser = opensInBrowserTab(target.path);
  const opensInWindow = canOpenMediaWindow() && fileLinkMediaType(target.path) !== null;
  const onClick = useCallback(
    (e: MouseEvent<HTMLAnchorElement>) => {
      if (stopPropagation) e.stopPropagation();
      if (opensInBrowser) return;
      e.preventDefault();
      // An image the message already previews opens in that preview's viewer.
      if (imagePathLinks?.open({ path: target.path, isRelative: target.isRelative })) return;
      // Cmd/Ctrl-click: a film in a window of its own, as artifacts open.
      if (opensInWindow && isNewWindowClick(e)) return openMediaWindow(actionTarget);
      void openDefaultTarget();
    },
    [
      actionTarget,
      imagePathLinks,
      opensInWindow,
      openDefaultTarget,
      opensInBrowser,
      stopPropagation,
      target.isRelative,
      target.path,
    ],
  );

  const locationSuffix = formatFileLinkLocation(target);
  const href = opensInBrowser ? buildFileLinkBrowserUrl(actionTarget) : `file:${target.path}${locationSuffix}`;
  const title = resolvedTarget
    ? `${target.path}${locationSuffix}`
    : `${target.path}${locationSuffix} (unable to resolve repo-relative path)`;
  // Long-press on touch, right-click on desktop.
  const longPress = useLongPress((x, y) => setMenuPosition({ x, y }));
  // Editor links open on the user's own computer: the machine holding the file decides whether
  // that works directly, over Remote-SSH, or not at all (see editorOpenFor).
  const machine = useFileMachine(fileInfo ? (fileInfo.hostId ?? null) : undefined);
  const editorOpen = fileInfo && editor ? editorOpenFor(editor, machine) : null;
  const openInEditor = useCallback(() => {
    if (editorOpen?.kind !== "available" || !fileInfo) return;
    editorOpen
      .open({
        absolutePath: fileInfo.absolutePath,
        ...(fileInfo.isDirectory
          ? { targetKind: "directory" as const }
          : {
              line: target.line,
              column: target.column,
              ...(Number.isFinite(target.endLine) ? { endLine: Number(target.endLine) } : {}),
            }),
      })
      .catch((error: unknown) => showEditorOpenError(error instanceof Error ? error.message : String(error)));
  }, [editorOpen, fileInfo, target.column, target.endLine, target.line]);
  const copyBackendResolvedPath = useCallback(async () => {
    try {
      const info = await resolveFileLinkAction(actionTarget);
      await writeClipboardText(info.absolutePath);
    } catch (error) {
      showEditorOpenError(error instanceof Error ? error.message : String(error));
    }
  }, [actionTarget]);
  const revealBackendResolvedPath = useCallback(async () => {
    try {
      await revealFileLinkInFinder(actionTarget);
    } catch (error) {
      showEditorOpenError(error instanceof Error ? error.message : String(error));
    }
  }, [actionTarget]);
  const previewBackendResolvedImage = useCallback(() => {
    setPreviewUrl(buildFileLinkImageVariantUrl(actionTarget, "full"));
  }, [actionTarget]);
  const menuItems = useMemo<ContextMenuItem[]>(() => {
    const items: ContextMenuItem[] = [];
    if (opensInWindow) {
      items.push({
        label: `Open in new window (${newWindowClickLabel()})`,
        onClick: () => openMediaWindow(actionTarget),
      });
    }
    if (editorOpen?.kind === "available") items.push({ label: editorOpen.label, onClick: openInEditor });
    if (editorOpen?.kind === "unavailable") {
      items.push({
        label: `${editorOpen.label}: not set up for ${machine?.name ?? "this machine"}`,
        onClick: () => {},
        disabled: true,
      });
    }
    items.push({ label: "Copy File Path", onClick: () => void copyBackendResolvedPath() });
    if (!fileInfo && !fileInfoError) {
      items.push({ label: "Checking file...", onClick: () => {}, disabled: true });
      return items;
    }
    if (fileInfo?.canOpenContainingFolder || fileInfo?.canRevealInFinder) {
      items.push({
        label: fileInfo.openContainingFolderLabel || "Open in Finder",
        onClick: () => void revealBackendResolvedPath(),
      });
    }
    if (fileInfo?.isImage) {
      items.push({ label: "Preview in Takode", onClick: previewBackendResolvedImage });
    }
    if (fileInfo?.exists && fileInfo.isFile) {
      const size = fileInfo.size ?? 0;
      const shares = savesThroughShareSheet();
      const saveTarget = resolvedFileTarget(fileInfo, actionTarget.sessionId);
      items.push({
        label: shares ? "Save" : "Download",
        onClick: () => {
          // The viewer shows how far a longer one is, and has the link to Safari for what a phone can't save itself.
          if (savesInSafari(size)) return openFileViewer(saveTarget);
          if (savesThroughPage(saveTarget) && size > MAX_UNSEEN_SAVE_BYTES)
            return openFileViewer({ ...saveTarget, save: true });
          downloadFileLink(saveTarget).catch((error: unknown) => {
            // The share sheet needs a fresh tap after a slow fetch; the viewer's Save gives it one.
            if (error instanceof ShareNeedsTapError) openFileViewer(saveTarget);
            else showEditorOpenError(error instanceof Error ? error.message : String(error));
          });
        },
      });
    }
    if (fileInfo && !fileInfo.exists) {
      items.push({ label: "File unavailable", onClick: () => {}, disabled: true });
    } else if (fileInfoError) {
      items.push({ label: fileInfoError, onClick: () => {}, disabled: true });
    }
    return items;
  }, [
    actionTarget,
    opensInWindow,
    copyBackendResolvedPath,
    editorOpen,
    fileInfo,
    fileInfoError,
    machine?.name,
    openInEditor,
    previewBackendResolvedImage,
    revealBackendResolvedPath,
  ]);

  return (
    <>
      <a
        href={href}
        target={opensInBrowser ? "_blank" : undefined}
        rel={opensInBrowser ? "noopener noreferrer" : undefined}
        onClick={(e) => {
          void onClick(e);
        }}
        {...longPress.handlers}
        // Only the native link callout is disabled: select-none would drop the
        // link text from copied message selections.
        className={`[-webkit-touch-callout:none] ${resolvedTarget ? "text-cc-primary hover:underline" : "text-cc-muted"} ${
          wrapLongContent ? "break-words [overflow-wrap:anywhere]" : ""
        }`}
        title={title}
      >
        {children}
      </a>
      {menuPosition && (
        <ContextMenu x={menuPosition.x} y={menuPosition.y} items={menuItems} onClose={() => setMenuPosition(null)} />
      )}
      {previewUrl && (
        <Lightbox
          src={previewUrl}
          alt={`Preview of ${target.path}`}
          download={fileLinkDownload(actionTarget)}
          onClose={() => setPreviewUrl(null)}
        />
      )}
    </>
  );
}

/** The URL of a local image's full file, as the image viewer loads it (see `InlineLocalImage`). */
function localImageFileUrl(path: string, sessionId: string | undefined): string {
  const params = new URLSearchParams({ path, isRelative: "0", variant: "full", v: "" });
  if (sessionId) params.set("sessionId", sessionId);
  return `/api/fs/file-link/image?${params.toString()}`;
}

/**
 * The absolute path a link or image in a Markdown file names, resolved beside that file, or null for
 * a URL, an in-page anchor or a malformed target.
 */
function pathBesideFile(href: string, filePath: string): string | null {
  if (/^[a-z][a-z\d+.-]*:/i.test(href) || href.startsWith("#") || href.startsWith("//")) return null;
  try {
    const base = new URL("file:///");
    base.pathname = filePath;
    return decodeURIComponent(new URL(href, base).pathname);
  } catch {
    // Keep malformed source links readable; they must not crash the entire report.
    return null;
  }
}
