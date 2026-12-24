import { basename } from "node:path";
import { Hono, type Context } from "hono";
import { fileLinkVersion } from "../../shared/file-link-download.js";
import { fileLinkMediaType } from "../../shared/file-link-media.js";
import { machineFileResponse } from "../machine-file-response.js";
import { hostIsOnline } from "../remote-host/session-machine.js";
import type { RouteContext } from "./context.js";
import { fileLinkRequestFromQuery, resolveFileLinkPath, type ResolvedFileLinkPath } from "./filesystem.js";

/**
 * Linked files as they are, for the viewer's player and for downloads.
 *
 * The server mounts these ahead of the API's middleware, and they must stay there. Hono rebuilds an
 * answer when a middleware sets a header on it, and Bun (1.3.10) then forgets which part of the file
 * it was: asked for 2 bytes, it sent everything from there to the end, without a length. iPhones
 * first ask for 2 bytes to see whether a server does ranges, and refused every video for it.
 */
export function createFileLinkBytesRoutes(
  wsBridge: RouteContext["wsBridge"],
  options: { hostName?: (hostId: string) => Promise<string | undefined> } = {},
): Hono {
  const routes = new Hono();

  /** The linked file, or the answer saying why there is none. */
  const linkedFile = async (c: Context): Promise<ResolvedFileLinkPath | Response> => {
    const request = fileLinkRequestFromQuery(c.req.query("path"), c.req.query("isRelative"), c.req.query("sessionId"));
    if (!request) return c.text("path required", 400);
    try {
      const target = await resolveFileLinkPath(request, wsBridge);
      if (target.isFile) return target;
      if (target.exists) return c.text("Only files can be downloaded", 400);
      if (target.hostId && !hostIsOnline(target.hostId)) {
        const name = await options.hostName?.(target.hostId);
        return c.text(`The file is on ${name ?? "a remote host"}, which is offline.`, 503);
      }
      return c.text(`No file at ${target.absolutePath}`, 404);
    } catch (error) {
      return c.text(error instanceof Error ? error.message : "Cannot read the file", 404);
    }
  };

  /**
   * A linked video or audio file for the player, with its media type and byte ranges. Only media:
   * other files are not served raw from Takode's origin.
   */
  routes.get("/fs/file-link/media", async (c) => {
    const target = await linkedFile(c);
    if (target instanceof Response) return target;
    const media = fileLinkMediaType(target.absolutePath);
    if (!media) return c.text("Not a video or audio file", 400);
    return fileBytes(c, target, {
      "Content-Type": media.mimeType,
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(basename(target.absolutePath))}`,
    });
  });

  /**
   * A linked file's original bytes as a download to the browser's device. Served as an attachment of
   * no particular type, so the browser saves it and never shows it as a page from Takode's origin.
   */
  routes.get("/fs/file-link/download", async (c) => {
    const target = await linkedFile(c);
    if (target instanceof Response) return target;
    return fileBytes(c, target, {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": attachmentDisposition(basename(target.absolutePath)),
    });
  });

  return routes;
}

/**
 * A browser may keep what it got when the link names the file's version (`v`), so watching again or
 * saving after watching doesn't fetch it again; other links always ask.
 */
function fileBytes(c: Context, target: ResolvedFileLinkPath, headers: Record<string, string>): Response {
  const info = { size: target.size ?? 0, mtimeMs: target.modifiedAt ?? 0 };
  const versioned = c.req.query("v") === fileLinkVersion(target);
  return machineFileResponse(c.req.raw, target.hostId, target.absolutePath, info, {
    ...headers,
    "Content-Security-Policy": "sandbox",
    "Cache-Control": versioned ? "private, max-age=86400" : "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });
}

/** A Content-Disposition that saves a file under its own name; `filename` is an ASCII fallback for old browsers. */
function attachmentDisposition(name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  // RFC 5987 also reserves the few characters encodeURIComponent leaves alone.
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
