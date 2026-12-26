import { useEffect, useState } from "react";
import { fileLinkVersion } from "../../shared/file-link-download.js";
import { fileLinkMediaType } from "../../shared/file-link-media.js";
import { resolveFileLinkAction } from "../api/file-link-actions.js";
import type { MediaWindowTarget } from "../utils/media-window.js";
import { MediaPlayer } from "./MediaPlayer.js";

type Resolved = { path: string; version: string; kind: "video" | "audio" } | { error: string };

/** The page of a media window: the file's player and nothing else (see `media-window.ts`). */
export function MediaWindow({ target }: { target: MediaWindowTarget }) {
  const { path, isRelative, sessionId } = target;
  const [file, setFile] = useState<Resolved | null>(null);
  const name = path.split(/[\\/]/).pop() || path;
  useEffect(() => {
    document.title = name;
  }, [name]);
  useEffect(() => {
    let cancelled = false;
    resolveFileLinkAction({ path, isRelative, sessionId })
      .then((info): Resolved => {
        const media = fileLinkMediaType(info.absolutePath);
        if (!info.exists) return { error: `Nothing at ${info.absolutePath}` };
        if (!media) return { error: "Not a video or audio file" };
        return { path: info.absolutePath, version: fileLinkVersion(info), kind: media.kind };
      })
      .catch((error: unknown): Resolved => ({ error: error instanceof Error ? error.message : String(error) }))
      .then((resolved) => !cancelled && setFile(resolved));
    return () => {
      cancelled = true;
    };
  }, [path, isRelative, sessionId]);
  return (
    <div className="h-[100dvh] bg-black font-sans-ui antialiased" data-testid="media-window">
      {file && "error" in file && (
        <p className="p-4 text-sm text-white" role="alert">
          Cannot open this: {file.error}
        </p>
      )}
      {file && "path" in file && (
        <MediaPlayer
          kind={file.kind}
          target={{ path: file.path, isRelative: false, sessionId, version: file.version }}
          name={name}
          fill
        />
      )}
    </div>
  );
}
