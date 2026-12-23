import { createContext, useContext, useEffect, useState } from "react";
import { findLocalImageReferences } from "../../shared/local-image-references.js";
import {
  fileLinkDownload,
  resolveFileLinkAction,
  type FileLinkActionTarget,
  type SaveableFile,
} from "../api/file-link-actions.js";
import { RetryingImage } from "./RetryingImage.js";

/**
 * Markdown images with local paths shown inline, where chat would show them as thumbnails, for
 * surfaces that render Markdown on their own (topic pages). The images are read through the
 * session whose files they are, so a remote host's images show too. A change of `refreshKey` asks
 * for each file's version again, so a file rewritten in place (a monitor's plot) shows its current
 * version while the page stays open.
 */
export const InlineLocalImagesContext = createContext<{
  sessionId?: string;
  refreshKey: string;
  /** When each image was last modified, by the path the Markdown uses: shown under it as "Redrawn …". */
  modifiedAt?: Record<string, number>;
} | null>(null);

/**
 * When the message showing these images was sent (epoch ms). A local image rewritten after it
 * says so ("Redrawn …"), since the picture then differs from what the message first showed.
 */
export const MessageSentAtContext = createContext<number | undefined>(undefined);

/** True inside a Markdown link: an image there follows the link instead of opening the image viewer. */
export const MarkdownLinkContext = createContext(false);

/**
 * The local image a Markdown image's source names, or null when it is not one: a local path, or
 * the server's own image URL for a local file (`/api/fs/file-link/image?path=…`, as agents embed
 * plots), so both forms get the page's refresh. Such a URL may name the session to read through, and
 * the size shown on the page: agents ask for the full image, which keeps plots legible.
 */
export function localImageOf(source: string): LocalImage | null {
  const served = servedLocalImageOf(source);
  if (served) return served;
  const reference = findLocalImageReferences(`![](${source})`)[0];
  return reference ? { path: reference.path, isRelative: reference.isRelative } : null;
}

export type LocalImage = { path: string; isRelative: boolean; sessionId?: string; variant?: ImageVariant };
type ImageVariant = "thumbnail" | "full";

function servedLocalImageOf(source: string): LocalImage | null {
  if (!source.startsWith(SERVED_IMAGE_PATH)) return null;
  const params = new URLSearchParams(source.slice(SERVED_IMAGE_PATH.length));
  const path = params.get("path");
  if (!path) return null;
  const sessionId = params.get("sessionId");
  const isRelative = params.get("isRelative");
  const variant = params.get("variant");
  return {
    path,
    isRelative: isRelative === "1" || isRelative === "true",
    ...(sessionId ? { sessionId } : {}),
    ...(variant === "thumbnail" || variant === "full" ? { variant } : {}),
  };
}

const SERVED_IMAGE_PATH = "/api/fs/file-link/image?";

/** An image for the image viewer: its full-size source, its description and the file Download saves. */
export interface ViewedImage {
  src: string;
  alt: string;
  download?: SaveableFile;
}

/**
 * An image embedded in Markdown that opens in the image viewer on click or tap, unless it sits
 * inside a link, which it then follows. The Markdown renderer owns the viewer: its components are
 * rebuilt when their inputs change, which would close a viewer kept here.
 */
export function ViewableImage({
  src,
  fullSrc = src,
  alt,
  title,
  className,
  loading,
  onError,
  onOpen,
  download,
}: {
  src: string;
  /** The image the viewer shows, when `src` is a smaller version. */
  fullSrc?: string;
  /** The file the viewer's Download saves; images from other sites have none. */
  download?: SaveableFile;
  alt: string;
  title?: string;
  className?: string;
  loading?: "lazy" | "eager";
  onError?: () => void;
  onOpen: (image: ViewedImage) => void;
}) {
  const insideLink = useContext(MarkdownLinkContext);
  const image = (
    <RetryingImage src={src} alt={alt} title={title} loading={loading} onError={onError} className={className} />
  );
  if (insideLink) return image;
  return (
    <button
      type="button"
      onClick={(event) => {
        // Surfaces that open on a click (a collapsed card, a list row) must not also react.
        event.stopPropagation();
        onOpen({ src: fullSrc, alt: alt || title || "Full-size image", ...(download ? { download } : {}) });
      }}
      className="my-1 block max-w-full cursor-zoom-in"
      title={title ?? alt}
      data-testid="viewable-image"
    >
      {image}
    </button>
  );
}

export function InlineLocalImage({
  path,
  isRelative,
  alt,
  sessionId,
  refreshKey,
  variant = "thumbnail",
  fallback,
  onOpen,
  modifiedAt,
}: {
  path: string;
  isRelative: boolean;
  /** The size shown on the page; the viewer always shows the full image. */
  variant?: ImageVariant;
  alt: string;
  sessionId?: string;
  /** A change asks for the file's version again: pages that stay open pass a clock. */
  refreshKey: string;
  /** Shown when the image cannot be loaded: the link chat would show. */
  fallback: React.ReactNode;
  onOpen: (image: ViewedImage) => void;
  /** When the file was last modified: a picture rewritten in place says how current it is. */
  modifiedAt?: number;
}) {
  const [failed, setFailed] = useState(false);
  const version = useLocalFileVersion({ path, isRelative, ...(sessionId ? { sessionId } : {}) }, refreshKey);
  const sentAt = useContext(MessageSentAtContext);
  if (failed) return <>{fallback}</>;
  // Until the version is known there is no URL that is sure to show the file as it is now.
  if (!version) return null;
  const url = (size: ImageVariant) => {
    const params = new URLSearchParams({ path, isRelative: isRelative ? "1" : "0", variant: size, v: version.key });
    if (sessionId) params.set("sessionId", sessionId);
    return `/api/fs/file-link/image?${params.toString()}`;
  };
  const redrawnAt =
    modifiedAt ??
    (sentAt !== undefined && version.modifiedAt !== undefined && version.modifiedAt > sentAt
      ? version.modifiedAt
      : undefined);
  const image = (
    <ViewableImage
      src={url(variant)}
      fullSrc={url("full")}
      alt={alt}
      title={alt || path}
      loading="lazy"
      onError={() => setFailed(true)}
      download={fileLinkDownload({ path, isRelative, ...(sessionId ? { sessionId } : {}) })}
      // A full image (a plot) takes the page's width; a thumbnail stays small.
      className={`${variant === "thumbnail" ? "max-h-80 " : ""}max-w-full rounded-lg border border-cc-border bg-cc-code-bg object-contain`}
      onOpen={onOpen}
    />
  );
  return redrawnAt === undefined ? image : <RedrawnImage at={redrawnAt}>{image}</RedrawnImage>;
}

/** A picture whose file was rewritten in place, with when that happened under it. */
export function RedrawnImage({ at, children }: { at: number; children: React.ReactNode }) {
  return (
    <span className="inline-flex max-w-full flex-col">
      {children}
      <span className="mt-0.5 text-[11px] text-cc-muted" data-testid="inline-image-modified">
        Redrawn{" "}
        {new Date(at).toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        })}
      </span>
    </span>
  );
}

/** A local file's version: `key` changes whenever the file is rewritten. */
export interface LocalFileVersion {
  key: string;
  /** When the file was last modified (epoch ms), when known. */
  modifiedAt?: number;
}

/**
 * The current version of a local file, asked for on mount and whenever `refreshKey` changes;
 * undefined until the first answer. Image URLs name it because a browser keeps showing the picture
 * it first loaded for a URL as long as the page is open, whatever the server says about caching,
 * so a file rewritten at the same path (a regenerated figure) needs a new URL to show its new
 * content. When the file cannot be asked about, `refreshKey` stands in for its version.
 */
export function useLocalFileVersion(target: FileLinkActionTarget, refreshKey: string): LocalFileVersion | undefined {
  const file = `${target.sessionId ?? ""}\0${target.isRelative ? 1 : 0}\0${target.path}`;
  const [resolved, setResolved] = useState<{ file: string; version: LocalFileVersion }>();
  useEffect(() => {
    let cancelled = false;
    void fileVersion(target, `${file}\0${refreshKey}`, refreshKey).then(
      (version) => !cancelled && setResolved({ file, version }),
    );
    return () => {
      cancelled = true;
    };
    // `file` covers the target's identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, refreshKey]);
  // A newer answer replaces the shown version without blanking the picture meanwhile.
  return resolved?.file === file ? resolved.version : undefined;
}

/** Requests in flight, by file and refresh key, so the same picture shown twice asks once. */
const versionRequests = new Map<string, Promise<LocalFileVersion>>();

function fileVersion(target: FileLinkActionTarget, requestKey: string, refreshKey: string): Promise<LocalFileVersion> {
  let request = versionRequests.get(requestKey);
  if (!request) {
    request = resolveFileLinkAction(target)
      .then((file) =>
        file.modifiedAt === undefined
          ? { key: refreshKey }
          : { key: `${file.modifiedAt}-${file.size ?? 0}`, modifiedAt: file.modifiedAt },
      )
      .catch(() => ({ key: refreshKey }))
      .finally(() => versionRequests.delete(requestKey));
    versionRequests.set(requestKey, request);
  }
  return request;
}
