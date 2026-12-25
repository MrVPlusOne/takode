import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { Hono, type Context } from "hono";
import { html } from "hono/html";
import { fileLinkVersion } from "../../shared/file-link-download.js";
import { fileLinkMediaType } from "../../shared/file-link-media.js";
import { machineFileResponse } from "../machine-file-response.js";
import { hostIsOnline, machineFor } from "../remote-host/session-machine.js";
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
): { routes: Hono; revokeAll: () => void } {
  const routes = new Hono();
  const savePages = new Map<string, { target: ResolvedFileLinkPath; expiresAt: number }>();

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
  routes.get("/api/fs/file-link/media", async (c) => {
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
  routes.get("/api/fs/file-link/download", async (c) => {
    const target = await linkedFile(c);
    if (target instanceof Response) return target;
    return fileBytes(c, target, downloadHeaders(target));
  });

  /**
   * A page in Safari that downloads one file. The iPhone's Home Screen app can't download, and its
   * share sheet fails on large files, but Safari downloads any size. Safari doesn't share the app's
   * login, so the page's address, made here for someone who is logged in, is the credential for that file.
   */
  routes.post("/api/fs/file-link/save-page", async (c) => {
    const target = await linkedFile(c);
    if (target instanceof Response) return target;
    const now = Date.now();
    for (const [token, page] of savePages) if (page.expiresAt <= now) savePages.delete(token);
    const token = randomUUID();
    savePages.set(token, { target, expiresAt: now + SAVE_PAGE_TTL_MS });
    return c.json({ path: `${SAVE_PAGE_PREFIX}/${token}` });
  });

  const savePage = (c: Context) => {
    const page = savePages.get(c.req.param("token") ?? "");
    return page && page.expiresAt > Date.now() ? page.target : null;
  };

  routes.get(`${SAVE_PAGE_PREFIX}/:token`, (c) => {
    const target = savePage(c);
    return c.html(savePageHtml(target, `${c.req.path}/file`), target ? 200 : 404, {
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
      "Referrer-Policy": "no-referrer",
    });
  });

  routes.get(`${SAVE_PAGE_PREFIX}/:token/file`, async (c) => {
    const target = savePage(c);
    if (!target) return c.text("This download link has expired. Open the file in Takode again.", 404);
    if (target.hostId && !hostIsOnline(target.hostId)) return c.text("The file's machine is offline.", 503);
    // As the file is now: it may have been written again since the page was made.
    const info = await machineFor(target.hostId).stat(target.absolutePath);
    if (!info?.isFile) return c.text(`No file at ${target.absolutePath}`, 404);
    return fileBytes(c, { ...target, size: info.size, modifiedAt: info.mtimeMs }, downloadHeaders(target));
  });

  return { routes, revokeAll: () => savePages.clear() };
}

const SAVE_PAGE_PREFIX = "/file-save";
const SAVE_PAGE_TTL_MS = 12 * 60 * 60 * 1000;

function savePageHtml(target: ResolvedFileLinkPath | null, fileUrl: string) {
  const isVideo = !!target && fileLinkMediaType(target.absolutePath)?.kind === "video";
  const size = `${((target?.size ?? 0) / (1024 * 1024)).toFixed(1)} MB`;
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${target ? basename(target.absolutePath) : "Link expired"}</title>
<style>
body { font: 17px/1.5 -apple-system, system-ui, sans-serif; max-width: 30rem; margin: 0 auto; padding: 2rem 1.25rem; }
h1 { font-size: 1.25rem; overflow-wrap: anywhere; margin: 0; }
.size { opacity: .65; margin: .25rem 0 1.5rem; }
a { display: block; text-align: center; padding: .85rem; border-radius: .75rem; background: #c4543a; color: #fff; font-weight: 600; text-decoration: none; }
li { margin: .5rem 0; }
</style>
</head>
<body>
${
  target
    ? html`<h1>${basename(target.absolutePath)}</h1>
<p class="size">${size}</p>
<a href="${fileUrl}" download="${basename(target.absolutePath)}">Download</a>
<ol>
<li>Tap Download. Safari shows how far it is in its downloads list, behind the arrow by the address.</li>
<li>${isVideo ? "Open the video from that list, tap Share, then Save Video to have it in Photos." : "The file is then in Files, under Downloads."}</li>
</ol>
<p>To go back, tap Takode at the top left of the screen.</p>`
    : html`<h1>This download link has expired</h1><p>Open the file in Takode again.</p>`
}
</body>
</html>`;
}

function downloadHeaders(target: ResolvedFileLinkPath): Record<string, string> {
  return {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": attachmentDisposition(basename(target.absolutePath)),
  };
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
