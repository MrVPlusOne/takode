import { Hono, type Context } from "hono";
import { readFile, writeFile, stat, readdir } from "node:fs/promises";
import { resolve, join, dirname, extname, relative, basename, sep, isAbsolute } from "node:path";
import { homedir } from "node:os";
import * as childProcess from "node:child_process";
import { promisify } from "node:util";
import { ensureAssistantWorkspace, ASSISTANT_DIR } from "../assistant-workspace.js";
import { expandTilde } from "../path-resolver.js";
import { getRipgrepPath } from "../ripgrep.js";
import { GIT_CMD_TIMEOUT, SERVER_GIT_CMD } from "../constants.js";
import { normalizeForSearch } from "../../shared/search-utils.js";
import type { RouteContext } from "./context.js";
import {
  sharedLocalImageVariantStore,
  type LocalImageVariant,
  type LocalImageVariantKind,
} from "../local-image-variant-store.js";
import { getLocalPathOpenCapability, openLocalPathContainingFolder } from "../local-path-actions.js";
import { hostIsOnline, machineFor, type Machine, type MachineFileStat } from "../remote-host/session-machine.js";
import { localCopyOfHostFile, MAX_CACHED_FILE_BYTES } from "../remote-host/host-file-cache.js";
import { onMachine } from "../remote-host/host-operations.js";
import { remoteHostFailure } from "./session-remote-host.js";
import { MAX_FILE_LINK_DOWNLOAD_BYTES } from "../../shared/file-link-download.js";
import { fileLinkMediaType } from "../../shared/file-link-media.js";
import { byteRangeResponse } from "../byte-range-response.js";
import { listAntigravityInstructionFiles } from "../antigravity-instruction-files.js";

const execPromise = promisify(childProcess.exec);

/** 10 MB — generous maxBuffer for git diff commands that may produce large output. */
const DIFF_MAX_BUFFER = 10 * 1024 * 1024;
/** 512 KB — cap diff text sent to the browser. Larger diffs are truncated. */
const MAX_DIFF_BYTES = 512 * 1024;
/** Cap file list returned by diff-files to avoid overwhelming the frontend. */
const MAX_DIFF_FILES = 500;
/** Paths one `GET /api/fs/folders` request checks at most. */
const MAX_FOLDER_CHECKS = 20;
const GIT_SHA_REF_RE = /^[0-9a-f]{7,40}$/i;
const MAX_FILE_LINK_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_FILE_LINK_PDF_BYTES = 100 * 1024 * 1024;
export const IMAGE_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".heic": "image/heic",
  ".heif": "image/heif",
};

export interface FileLinkResolveRequest {
  path: string;
  isRelative?: boolean;
  sessionId?: string;
}

interface FileLinkBaseContext {
  cwd: string | null;
  repoRoot: string | null;
  isWorktree: boolean;
  /** Remote host holding the session's files; absent for this machine. */
  hostId?: string;
}

export interface ResolvedFileLinkPath {
  absolutePath: string;
  requestedPath: string;
  exists: boolean;
  isFile: boolean;
  isDirectory: boolean;
  isImage: boolean;
  mimeType?: string;
  size?: number;
  /** When the file was last modified (epoch ms): a file rewritten in place gets a new value. */
  modifiedAt?: number;
  canRevealInFinder: boolean;
  canOpenContainingFolder: boolean;
  openContainingFolderLabel: string;
  platform: NodeJS.Platform;
  /** Remote host the file lives on; absent when it is on this machine. */
  hostId?: string;
}

function resolveWorktreeDiffAnchor(
  wsBridge: RouteContext["wsBridge"],
  sessionId: string | undefined,
  requestedBase: string,
): string {
  if (!sessionId) return requestedBase;
  const session = wsBridge.getSession(sessionId);
  const state = session?.state;
  if (!state?.is_worktree) return requestedBase;
  if (GIT_SHA_REF_RE.test(requestedBase.trim())) return requestedBase;
  return state.diff_base_start_sha?.trim() || requestedBase;
}

function getFileLinkBaseContext(
  wsBridge: RouteContext["wsBridge"],
  sessionId: string | undefined,
): FileLinkBaseContext {
  const session = sessionId ? wsBridge.getSession(sessionId) : null;
  const state = session?.state as
    | {
        cwd?: string;
        repo_root?: string;
        repoRoot?: string;
        is_worktree?: boolean;
        isWorktree?: boolean;
        host_id?: string;
      }
    | undefined;
  return {
    cwd: state?.cwd ?? null,
    repoRoot: state?.repo_root ?? state?.repoRoot ?? null,
    isWorktree: Boolean(state?.is_worktree ?? state?.isWorktree),
    ...(state?.host_id ? { hostId: state.host_id } : {}),
  };
}

function getFileLinkRoot(base: FileLinkBaseContext): string | null {
  if (base.isWorktree && base.cwd) return base.cwd;
  return base.repoRoot || base.cwd;
}

export function getFileLinkRootForSession(
  wsBridge: RouteContext["wsBridge"],
  sessionId: string | undefined,
): string | null {
  return getFileLinkRoot(getFileLinkBaseContext(wsBridge, sessionId));
}

function normalizeRelativeFileLinkPath(path: string): string | null {
  const normalized = path.replace(/\\/g, "/").replace(/^\.\//, "");
  const safeParts: string[] = [];
  for (const part of normalized.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") return null;
    safeParts.push(part);
  }
  return safeParts.length > 0 ? safeParts.join("/") : null;
}

function parseStaleWorktreePath(targetPath: string): { staleRepoName: string; relativeWithinRepo: string } | null {
  const normalizedTarget = targetPath.replace(/\\/g, "/");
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
  if (!parsed || parsed.staleRepoName !== expectedRepoName) return null;
  return `${root.replace(/[\\/]+$/, "")}${parsed.relativeWithinRepo}`;
}

async function statIfExists(path: string, machine: Machine): Promise<MachineFileStat | null> {
  try {
    return await machine.stat(path);
  } catch {
    return null;
  }
}

async function chooseExistingFileLinkPath(candidates: string[], machine: Machine): Promise<string> {
  for (const candidate of candidates) {
    if (await statIfExists(candidate, machine)) return candidate;
  }
  return candidates[0] ?? "";
}

export async function resolveFileLinkPath(
  request: FileLinkResolveRequest,
  wsBridge: RouteContext["wsBridge"],
): Promise<ResolvedFileLinkPath> {
  const requestedPath = request.path.trim();
  if (!requestedPath) {
    throw new Error("path is required");
  }

  const base = getFileLinkBaseContext(wsBridge, request.sessionId);
  const machine = machineFor(base.hostId);
  let absolutePath: string;
  if (request.isRelative) {
    const root = getFileLinkRoot(base);
    const normalizedRelative = normalizeRelativeFileLinkPath(requestedPath);
    if (!root) {
      throw new Error("Cannot resolve relative file link without a session filesystem root");
    }
    if (!normalizedRelative) {
      throw new Error("Relative file link escapes the session filesystem root");
    }
    absolutePath = resolve(root, normalizedRelative);
    const rootRelative = relative(resolve(root), absolutePath);
    if (rootRelative === "" || rootRelative === ".." || rootRelative.startsWith(`..${sep}`)) {
      throw new Error("Relative file link escapes the session filesystem root");
    }
  } else {
    const currentRoot = getFileLinkRoot(base);
    const repoName = basename(base.repoRoot || base.cwd || "");
    const currentWorktreePath = remapStaleWorktreePath(requestedPath, currentRoot, repoName);
    const repoRootFallback = remapStaleWorktreePath(requestedPath, base.repoRoot, basename(base.repoRoot || ""));
    absolutePath = await chooseExistingFileLinkPath(
      [currentWorktreePath, requestedPath, repoRootFallback].filter((path): path is string => Boolean(path)),
      machine,
    );
    absolutePath = resolve(absolutePath);
  }

  const info = await statIfExists(absolutePath, machine);
  const mimeType = IMAGE_MIME_BY_EXT[extname(absolutePath).toLowerCase()];
  const isFile = Boolean(info?.isFile);
  const isDirectory = Boolean(info?.isDirectory);
  const openCapability = getLocalPathOpenCapability();
  // Finder and folder actions only reach files on this machine.
  const local = !base.hostId;
  const canOpenContainingFolder = Boolean(local && info && openCapability.canOpenContainingFolder);
  return {
    absolutePath,
    requestedPath,
    exists: Boolean(info),
    isFile,
    isDirectory,
    isImage: Boolean(isFile && mimeType),
    ...(mimeType ? { mimeType } : {}),
    ...(info ? { size: info.size, modifiedAt: info.mtimeMs } : {}),
    canRevealInFinder: local && process.platform === "darwin" && Boolean(info),
    canOpenContainingFolder,
    openContainingFolderLabel: openCapability.openContainingFolderLabel,
    platform: process.platform,
    ...(base.hostId ? { hostId: base.hostId } : {}),
  };
}

function fileLinkRequestFromBody(body: unknown): FileLinkResolveRequest | null {
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  if (!record || typeof record.path !== "string") return null;
  return {
    path: record.path,
    isRelative: record.isRelative === true,
    ...(typeof record.sessionId === "string" && record.sessionId.trim() ? { sessionId: record.sessionId } : {}),
  };
}

function fileLinkRequestFromQuery(
  path: string | undefined,
  isRelative: string | undefined,
  sessionId: string | undefined,
): FileLinkResolveRequest | null {
  if (!path) return null;
  return {
    path,
    isRelative: isRelative === "1" || isRelative === "true",
    ...(sessionId ? { sessionId } : {}),
  };
}

function parseImageVariantKind(raw: string | undefined): LocalImageVariantKind | null {
  if (raw === "thumbnail" || raw === "full") return raw;
  return null;
}

/** A Content-Disposition that saves a file under its own name; `filename` is an ASCII fallback for old browsers. */
function attachmentDisposition(name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  // RFC 5987 also reserves the few characters encodeURIComponent leaves alone.
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/**
 * Serve an image variant under a stable, path-based URL. The file at that path can
 * change, so browsers must revalidate; the ETag lets them do it with a bodiless 304.
 */
async function localImageVariantResponse(c: Context, variant: LocalImageVariant): Promise<Response> {
  const headers = {
    "Content-Type": variant.contentType,
    "Cache-Control": "private, max-age=0, must-revalidate",
    ETag: variant.etag,
    "X-Takode-Image-Variant-Cache": variant.cacheHit ? "hit" : "miss",
  };
  if (c.req.header("If-None-Match") === variant.etag) return c.body(null, 304, headers);
  return c.body(await readFile(variant.path), 200, headers);
}

export function createFilesystemRoutes(ctx: RouteContext) {
  const api = new Hono();
  const { wsBridge } = ctx;

  /**
   * Shell and file access on the machine that holds a session's files: its
   * remote host when it has one, otherwise this machine (the original helpers).
   */
  const filesFor = (sessionId: string | undefined) => {
    const hostId = sessionId ? wsBridge.getSession(sessionId)?.state.host_id : undefined;
    if (!hostId) {
      return {
        execAsync: ctx.execAsync,
        execCaptureStdoutAsync: ctx.execCaptureStdoutAsync,
        readText: (path: string) => readFile(path, "utf-8"),
        size: async (path: string) => (await stat(path)).size,
      };
    }
    const machine = machineFor(hostId);
    const run = (command: string, cwd: string, opts?: { maxBuffer?: number }) =>
      machine.exec(command, {
        cwd,
        timeout: GIT_CMD_TIMEOUT,
        ...(opts?.maxBuffer ? { maxBuffer: opts.maxBuffer } : {}),
      });
    return {
      execAsync: async (command: string, cwd: string, opts?: { maxBuffer?: number }) =>
        (await run(command, cwd, opts)).stdout.trim(),
      // Like the local helper: stdout even when the command exits non-zero.
      execCaptureStdoutAsync: async (command: string, cwd: string, opts?: { maxBuffer?: number }) => {
        try {
          return (await run(command, cwd, opts)).stdout.trim();
        } catch (error) {
          const stdout = (error as { stdout?: unknown }).stdout;
          if (typeof stdout === "string") return stdout.trim();
          throw error;
        }
      },
      readText: async (path: string) => (await machine.readFile(path)).toString("utf-8"),
      size: async (path: string) => {
        const info = await machine.stat(path);
        if (!info) throw new Error(`No such file: ${path}`);
        return info.size;
      },
    };
  };
  const localImageVariantStore = ctx.localImageVariantStore ?? sharedLocalImageVariantStore();

  // ─── Filesystem browsing ─────────────────────────────────────

  /** Subfolders of `path` on this machine, or on the registered remote host `host` (starting in its home). */
  api.get("/fs/list", async (c) => {
    const path = c.req.query("path") || undefined;
    const showHidden = c.req.query("hidden") === "1";
    const host = c.req.query("host") || undefined;
    try {
      return c.json(await onMachine(host, "listDirectories", path, showHidden));
    } catch (error) {
      if (host) return remoteHostFailure(c, error, host, ctx.launcher.remoteHosts?.registry);
      const basePath = resolve(expandTilde(path || homedir()));
      return c.json({ error: "Cannot read directory", path: basePath, dirs: [], home: homedir() }, 400);
    }
  });

  /**
   * Which of the `path` values are folders on this machine, or on the registered
   * remote host `host`. The new-session dialog checks remembered folders with it,
   * since a path saved on one machine names nothing (or something else) on another.
   */
  api.get("/fs/folders", async (c) => {
    const host = c.req.query("host") || undefined;
    const paths = (c.req.queries("path") ?? []).slice(0, MAX_FOLDER_CHECKS);
    try {
      const machine = machineFor(host);
      const folders = await Promise.all(
        paths.map(async (path) => {
          // Sessions on a host need an absolute folder; this machine expands `~` like session creation.
          if (host && !isAbsolute(path)) return { path, exists: false };
          const target = host ? path : resolve(expandTilde(path));
          const info = host ? await machine.stat(target) : await machine.stat(target).catch(() => null);
          return { path, exists: info?.isDirectory ?? false };
        }),
      );
      return c.json({ folders });
    } catch (error) {
      if (host) return remoteHostFailure(c, error, host, ctx.launcher.remoteHosts?.registry);
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 500);
    }
  });

  api.get("/fs/home", (c) => {
    const home = homedir();
    const cwd = process.cwd();
    // Only report cwd if the user launched companion from a real project directory
    // (not from the package root or the home directory itself)
    const packageRoot = process.env.__COMPANION_PACKAGE_ROOT;
    const isProjectDir = cwd !== home && (!packageRoot || !cwd.startsWith(packageRoot));
    return c.json({ home, cwd: isProjectDir ? cwd : home });
  });

  // ─── Editor filesystem APIs ─────────────────────────────────────

  /** Recursive directory tree for the editor file explorer */
  api.get("/fs/tree", async (c) => {
    const rawPath = c.req.query("path");
    if (!rawPath) return c.json({ error: "path required" }, 400);
    const basePath = resolve(rawPath);

    interface TreeNode {
      name: string;
      path: string;
      type: "file" | "directory";
      children?: TreeNode[];
    }

    async function buildTree(dir: string, depth: number): Promise<TreeNode[]> {
      if (depth > 10) return []; // Safety limit
      try {
        const entries = await readdir(dir, { withFileTypes: true });
        const nodes: TreeNode[] = [];
        for (const entry of entries) {
          if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
          const fullPath = join(dir, entry.name);
          if (entry.isDirectory()) {
            const children = await buildTree(fullPath, depth + 1);
            nodes.push({
              name: entry.name,
              path: fullPath,
              type: "directory",
              children,
            });
          } else if (entry.isFile()) {
            nodes.push({ name: entry.name, path: fullPath, type: "file" });
          }
        }
        nodes.sort((a, b) => {
          if (a.type !== b.type) return a.type === "directory" ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
        return nodes;
      } catch {
        return [];
      }
    }

    const tree = await buildTree(basePath, 0);
    return c.json({ path: basePath, tree });
  });

  /** Read a single file */
  api.get("/fs/read", async (c) => {
    const filePath = c.req.query("path");
    if (!filePath) return c.json({ error: "path required" }, 400);
    const absPath = resolve(filePath);
    const files = filesFor(c.req.query("sessionId") || undefined);
    try {
      if ((await files.size(absPath)) > 2 * 1024 * 1024) {
        return c.json({ error: "File too large (>2MB)" }, 413);
      }
      const content = await files.readText(absPath);
      return c.json({ path: absPath, content });
    } catch (e: unknown) {
      return c.json({ error: e instanceof Error ? e.message : "Cannot read file" }, 404);
    }
  });

  api.get("/fs/file-link/image", async (c) => {
    const request = fileLinkRequestFromQuery(c.req.query("path"), c.req.query("isRelative"), c.req.query("sessionId"));
    const variantKind = parseImageVariantKind(c.req.query("variant"));
    if (!request || !variantKind) {
      return c.json({ error: "path and variant are required" }, 400);
    }
    const target = await resolveFileLinkPath(request, wsBridge).catch((error: unknown) =>
      error instanceof Error ? error : new Error("Cannot resolve image path"),
    );
    if (target instanceof Error) return c.json({ error: target.message }, 400);
    try {
      if (!target.exists) {
        // Asked again on its own, so a machine that cannot answer is told apart from a file that is
        // not there: browsers try the first again and show only the second as missing.
        if (await machineFor(target.hostId).stat(target.absolutePath)) throw new Error("Cannot read image file");
        return c.json({ error: `File not found: ${target.absolutePath}` }, 404);
      }
      if (!target.isImage || !target.mimeType) {
        return c.json({ error: "file is not a supported image type" }, 400);
      }
      // Variants are built from a local file; a remote host's image is copied into a local cache first.
      const localPath = target.hostId
        ? await localCopyOfHostFile(target.hostId, target.absolutePath, target.size)
        : target.absolutePath;
      const variant = await localImageVariantStore.getVariant(localPath, target.mimeType, variantKind);
      return await localImageVariantResponse(c, variant);
    } catch (error) {
      if (target.hostId) return remoteHostFailure(c, error, target.hostId, ctx.launcher.remoteHosts?.registry);
      return c.json({ error: error instanceof Error ? error.message : "Cannot read image file" }, 500);
    }
  });

  api.post("/fs/file-link/resolve", async (c) => {
    const request = fileLinkRequestFromBody(await c.req.json().catch(() => null));
    if (!request) return c.json({ error: "Invalid file-link resolve payload" }, 400);
    try {
      return c.json(await resolveFileLinkPath(request, wsBridge));
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "Cannot resolve file link" }, 400);
    }
  });

  /**
   * A linked text file's contents, read on the machine that holds the linking
   * session's files, so Takode can show it in place of a local editor.
   */
  api.get("/fs/file-link/text", async (c) => {
    const request = fileLinkRequestFromQuery(c.req.query("path"), c.req.query("isRelative"), c.req.query("sessionId"));
    if (!request) return c.json({ error: "path required" }, 400);
    try {
      const target = await resolveFileLinkPath(request, wsBridge);
      if (!target.exists) {
        if (target.hostId && !hostIsOnline(target.hostId)) {
          return remoteHostFailure(c, null, target.hostId, ctx.launcher.remoteHosts?.registry);
        }
        return c.json({ error: "File not found", absolutePath: target.absolutePath }, 404);
      }
      if (!target.isFile) return c.json({ error: "Not a file", absolutePath: target.absolutePath }, 400);
      if ((target.size ?? 0) > MAX_FILE_LINK_TEXT_BYTES) {
        return c.json({ error: "File too large (>2MB)", absolutePath: target.absolutePath, size: target.size }, 413);
      }
      const bytes = await machineFor(target.hostId).readFile(target.absolutePath);
      // A NUL byte in the first 8 KB marks a binary file, as git and most editors decide.
      if (bytes.subarray(0, 8192).includes(0)) {
        return c.json({ error: "Not a text file", absolutePath: target.absolutePath, size: target.size }, 415);
      }
      return c.json({ absolutePath: target.absolutePath, content: bytes.toString("utf-8") });
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "Cannot read file" }, 404);
    }
  });

  /**
   * A linked PDF's bytes, read on the machine that holds the linking session's files, for the
   * browser's own PDF viewer in a new tab. Only PDFs: other files are not served raw from Takode's origin.
   */
  api.get("/fs/file-link/pdf", async (c) => {
    const request = fileLinkRequestFromQuery(c.req.query("path"), c.req.query("isRelative"), c.req.query("sessionId"));
    if (!request) return c.text("path required", 400);
    try {
      const target = await resolveFileLinkPath(request, wsBridge);
      if (extname(target.absolutePath).toLowerCase() !== ".pdf") return c.text("Not a PDF", 400);
      if (!target.exists || !target.isFile) {
        if (target.hostId && !hostIsOnline(target.hostId)) {
          const host = await ctx.launcher.remoteHosts?.registry.get(target.hostId);
          return c.text(`The PDF is on ${host?.name ?? "a remote host"}, which is offline.`, 503);
        }
        return c.text(`No PDF at ${target.absolutePath}`, 404);
      }
      if ((target.size ?? 0) > MAX_FILE_LINK_PDF_BYTES) return c.text("The PDF is larger than 100 MB", 413);
      const bytes = await machineFor(target.hostId).readFile(target.absolutePath);
      return c.body(new Uint8Array(bytes), 200, {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(basename(target.absolutePath))}`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      });
    } catch (error) {
      return c.text(error instanceof Error ? error.message : "Cannot read the PDF", 404);
    }
  });

  /**
   * A linked video or audio file for the file viewer's player, with its media type and byte
   * ranges, which Safari needs to play and seek. Only media: other files are not served raw from
   * Takode's origin. A remote host's file is played from a local copy, so seeking doesn't move
   * the whole file across the host link again for every range.
   */
  api.get("/fs/file-link/media", async (c) => {
    const request = fileLinkRequestFromQuery(c.req.query("path"), c.req.query("isRelative"), c.req.query("sessionId"));
    if (!request) return c.text("path required", 400);
    try {
      const target = await resolveFileLinkPath(request, wsBridge);
      const media = fileLinkMediaType(target.absolutePath);
      if (!media) return c.text("Not a video or audio file", 400);
      if (!target.exists || !target.isFile) {
        if (target.hostId && !hostIsOnline(target.hostId)) {
          const host = await ctx.launcher.remoteHosts?.registry.get(target.hostId);
          return c.text(`The file is on ${host?.name ?? "a remote host"}, which is offline.`, 503);
        }
        return c.text(`No file at ${target.absolutePath}`, 404);
      }
      if (target.hostId && (target.size ?? 0) > MAX_CACHED_FILE_BYTES) {
        return c.text("Files over 50 MB on a remote host can't be played here; download it instead.", 413);
      }
      const localPath = target.hostId
        ? await localCopyOfHostFile(target.hostId, target.absolutePath, target.size)
        : target.absolutePath;
      return byteRangeResponse(Bun.file(localPath), target.size ?? 0, c.req.header("Range"), {
        "Content-Type": media.mimeType,
        "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(basename(target.absolutePath))}`,
        "Content-Security-Policy": "sandbox",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      });
    } catch (error) {
      return c.text(error instanceof Error ? error.message : "Cannot read the file", 404);
    }
  });

  /**
   * A linked file's original bytes as a download to the browser's device, read on the machine that
   * holds the linking session's files. Served as an attachment of no particular type, so the browser
   * saves it and never shows it as a page from Takode's origin.
   */
  api.get("/fs/file-link/download", async (c) => {
    const request = fileLinkRequestFromQuery(c.req.query("path"), c.req.query("isRelative"), c.req.query("sessionId"));
    if (!request) return c.text("path required", 400);
    try {
      const target = await resolveFileLinkPath(request, wsBridge);
      if (!target.exists) {
        if (target.hostId && !hostIsOnline(target.hostId)) {
          const host = await ctx.launcher.remoteHosts?.registry.get(target.hostId);
          return c.text(`The file is on ${host?.name ?? "a remote host"}, which is offline.`, 503);
        }
        return c.text(`No file at ${target.absolutePath}`, 404);
      }
      if (!target.isFile) return c.text("Only files can be downloaded", 400);
      if ((target.size ?? 0) > MAX_FILE_LINK_DOWNLOAD_BYTES) return c.text("The file is larger than 100 MB", 413);
      const bytes = await machineFor(target.hostId).readFile(target.absolutePath);
      return c.body(new Uint8Array(bytes), 200, {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": attachmentDisposition(basename(target.absolutePath)),
        "Content-Security-Policy": "sandbox",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      });
    } catch (error) {
      return c.text(error instanceof Error ? error.message : "Cannot read the file", 404);
    }
  });

  /** A linked folder's files and subfolders, listed on the machine that holds the linking session's files. */
  api.get("/fs/file-link/folder", async (c) => {
    const request = fileLinkRequestFromQuery(c.req.query("path"), c.req.query("isRelative"), c.req.query("sessionId"));
    if (!request) return c.json({ error: "path required" }, 400);
    try {
      const target = await resolveFileLinkPath(request, wsBridge);
      if (!target.exists) {
        if (target.hostId && !hostIsOnline(target.hostId)) {
          return remoteHostFailure(c, null, target.hostId, ctx.launcher.remoteHosts?.registry);
        }
        return c.json({ error: "Folder not found", absolutePath: target.absolutePath }, 404);
      }
      if (!target.isDirectory) return c.json({ error: "Not a folder", absolutePath: target.absolutePath }, 400);
      return c.json(await onMachine(target.hostId, "listFolderEntries", target.absolutePath, false));
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "Cannot list folder" }, 404);
    }
  });

  api.post("/fs/file-link/reveal", async (c) => {
    const request = fileLinkRequestFromBody(await c.req.json().catch(() => null));
    if (!request) return c.json({ error: "Invalid file-link reveal payload" }, 400);
    try {
      const target = await resolveFileLinkPath(request, wsBridge);
      if (!target.exists) return c.json({ error: "File not found", absolutePath: target.absolutePath }, 404);
      return c.json(
        await openLocalPathContainingFolder({
          absolutePath: target.absolutePath,
          isDirectory: target.isDirectory,
        }),
      );
    } catch (error) {
      const status = getLocalPathOpenCapability().canOpenContainingFolder ? 400 : 501;
      return c.json({ error: error instanceof Error ? error.message : "Cannot reveal file link" }, status);
    }
  });

  /** Write a single file */
  api.put("/fs/write", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const { path: filePath, content } = body;
    if (!filePath || typeof content !== "string") {
      return c.json({ error: "path and content required" }, 400);
    }
    const absPath = resolve(filePath);
    try {
      await writeFile(absPath, content, "utf-8");
      return c.json({ ok: true, path: absPath });
    } catch (e: unknown) {
      return c.json({ error: e instanceof Error ? e.message : "Cannot write file" }, 500);
    }
  });

  /** Git diff for a single file (unified diff) */
  api.get("/fs/diff", async (c) => {
    const filePath = c.req.query("path");
    if (!filePath) return c.json({ error: "path required" }, 400);
    const base = c.req.query("base");
    if (!base) return c.json({ error: "base branch required" }, 400);
    const sessionId = c.req.query("sessionId") || undefined;
    const includeContents = c.req.query("includeContents") === "1";
    const absPath = resolve(filePath);
    const { execAsync, execCaptureStdoutAsync, readText, size } = filesFor(sessionId);
    try {
      const repoRoot = await execAsync(`${SERVER_GIT_CMD} rev-parse --show-toplevel`, dirname(absPath));
      const relPath =
        (await execAsync(`${SERVER_GIT_CMD} -C "${repoRoot}" ls-files --full-name -- "${absPath}"`, repoRoot)) ||
        absPath;
      const diffRef = resolveWorktreeDiffAnchor(wsBridge, sessionId, base);

      let diff = "";
      try {
        // Default behavior compares directly to the selected base ref tip.
        // When sessionId points at a worktree session, use the session-owned
        // anchor SHA instead so behind-the-branch drift does not pollute the
        // detailed diff surfaces for that session.
        diff = await execCaptureStdoutAsync(`${SERVER_GIT_CMD} diff "${diffRef}" -- "${relPath}"`, repoRoot, {
          maxBuffer: DIFF_MAX_BUFFER,
        });
      } catch {
        // Base ref unavailable — leave diff empty
      }

      // For untracked files, base-branch diff is empty. Show full file as added.
      if (!diff.trim()) {
        const untracked = await execAsync(
          `${SERVER_GIT_CMD} ls-files --others --exclude-standard -- "${relPath}"`,
          repoRoot,
        );
        if (untracked) {
          diff = await execCaptureStdoutAsync(`${SERVER_GIT_CMD} diff --no-index -- /dev/null "${absPath}"`, repoRoot, {
            maxBuffer: DIFF_MAX_BUFFER,
          });
        }
      }

      let oldText: string | undefined;
      let newText: string | undefined;

      if (includeContents) {
        const escapedRelPath = relPath.replace(/[\\`"$]/g, "\\$&");

        try {
          const baseContent = await execCaptureStdoutAsync(
            `${SERVER_GIT_CMD} show "${diffRef}":"${escapedRelPath}"`,
            repoRoot,
            { maxBuffer: DIFF_MAX_BUFFER },
          );
          if (Buffer.byteLength(baseContent, "utf-8") <= 1024 * 1024) {
            oldText = baseContent.replace(/\r\n/g, "\n");
          }
        } catch {
          // File may not exist on base branch (e.g. untracked/new file).
        }

        try {
          // Avoid sending very large files into the browser diff renderer.
          if ((await size(absPath)) <= 1024 * 1024) {
            const currentContent = await readText(absPath);
            newText = currentContent.replace(/\r\n/g, "\n");
          }
        } catch {
          // File may not exist in working tree (e.g. deleted file).
        }

        // If only one side is available for a mixed add+del patch, we cannot
        // reconstruct a trustworthy full-file diff view. Fall back to unified.
        const hasAdds = diff.split("\n").some((line) => line.startsWith("+") && !line.startsWith("+++"));
        const hasDels = diff.split("\n").some((line) => line.startsWith("-") && !line.startsWith("---"));
        if ((oldText === undefined || newText === undefined) && hasAdds && hasDels) {
          oldText = undefined;
          newText = undefined;
        }
      }

      // Cap diff output sent to the browser to avoid multi-MB payloads.
      // Use Buffer to truncate by byte length (not character count) since
      // MAX_DIFF_BYTES is a byte limit. Re-decoding may drop a partial
      // multi-byte character at the boundary, which is safe for display.
      let truncated = false;
      if (Buffer.byteLength(diff, "utf-8") > MAX_DIFF_BYTES) {
        diff = Buffer.from(diff, "utf-8").subarray(0, MAX_DIFF_BYTES).toString("utf-8");
        truncated = true;
      }

      return c.json({
        path: absPath,
        diff,
        truncated,
        baseBranch: base,
        ...(includeContents ? { oldText, newText } : {}),
      });
    } catch {
      return c.json({ path: absPath, diff: "" });
    }
  });

  /**
   * Bulk diff stats — returns per-file additions/deletions for a list of files
   * in a single `git diff --numstat` call. Much cheaper than fetching full diffs.
   */
  api.post("/fs/diff-stats", async (c) => {
    const body = await c.req.json<{ files: string[]; base?: string; repoRoot: string; sessionId?: string }>();
    if (!body?.files?.length || !body.repoRoot) {
      return c.json({ error: "files[] and repoRoot required" }, 400);
    }
    if (!body.base) {
      return c.json({ error: "base branch required" }, 400);
    }
    const repoRoot = resolve(body.repoRoot);
    const { execCaptureStdoutAsync } = filesFor(body.sessionId);
    try {
      // git diff --numstat returns: "additions\tdeletions\tfilepath" per line
      const rootPrefix = `${repoRoot}/`;
      const relFiles = body.files.map((f) => (f.startsWith(rootPrefix) ? f.slice(rootPrefix.length) : f));
      const fileArgs = relFiles.map((f) => `"${f}"`).join(" ");
      const diffRef = resolveWorktreeDiffAnchor(wsBridge, body.sessionId, body.base);
      const raw = await execCaptureStdoutAsync(
        `${SERVER_GIT_CMD} diff --numstat "${diffRef}" -- ${fileArgs}`,
        repoRoot,
        { maxBuffer: DIFF_MAX_BUFFER },
      );

      const stats: Record<string, { additions: number; deletions: number }> = {};
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        const [add, del, file] = line.split("\t");
        if (file) {
          const absPath = `${repoRoot}/${file}`;
          stats[absPath] = {
            additions: add === "-" ? 0 : parseInt(add, 10) || 0,
            deletions: del === "-" ? 0 : parseInt(del, 10) || 0,
          };
        }
      }
      return c.json({ stats, baseBranch: body.base });
    } catch {
      return c.json({ stats: {} });
    }
  });

  /**
   * List files changed between the working tree and a base ref.
   * Uses `git diff --name-status` to detect additions, modifications,
   * and deletions. Rename detection (-M) is intentionally omitted — it
   * requires git to compute content similarity scores, which triggers
   * full file reads over NFS and can block for 30+ seconds on large repos.
   * Renames appear as separate A + D entries; the UI handles this gracefully.
   *
   * Untracked file listing (git ls-files --others) is also omitted because
   * it walks the entire working tree — another expensive NFS scan. New files
   * are already tracked via tool-call observations (Write/Edit events) on
   * the frontend, so they appear in the file list without git.
   *
   * Returns an array of { path, status } where status is one of:
   *   A = added, M = modified, D = deleted
   */
  api.get("/fs/diff-files", async (c) => {
    const cwd = c.req.query("cwd");
    if (!cwd) return c.json({ error: "cwd required" }, 400);
    const base = c.req.query("base");
    if (!base) return c.json({ error: "base ref required" }, 400);
    const sessionId = c.req.query("sessionId") || undefined;

    const repoRoot = resolve(cwd);
    const { execCaptureStdoutAsync } = filesFor(sessionId);
    try {
      const diffRef = resolveWorktreeDiffAnchor(wsBridge, sessionId, base);
      // --no-optional-locks avoids NFS lock contention on .git/index.lock
      // No -M flag: rename detection is too expensive on NFS (reads full file contents)
      const raw = await execCaptureStdoutAsync(`${SERVER_GIT_CMD} diff --name-status "${diffRef}"`, repoRoot, {
        maxBuffer: DIFF_MAX_BUFFER,
      });

      const files: Array<{
        path: string;
        status: "A" | "M" | "D" | "R";
        oldPath?: string;
      }> = [];

      let truncated = false;
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        if (files.length >= MAX_DIFF_FILES) {
          truncated = true;
          break;
        }
        const parts = line.split("\t");
        const statusCode = parts[0];

        if (statusCode === "D") {
          files.push({ path: `${repoRoot}/${parts[1]}`, status: "D" });
        } else if (statusCode === "A") {
          files.push({ path: `${repoRoot}/${parts[1]}`, status: "A" });
        } else if (statusCode === "M") {
          files.push({ path: `${repoRoot}/${parts[1]}`, status: "M" });
        } else if (parts[1]) {
          files.push({ path: `${repoRoot}/${parts[1]}`, status: "M" });
        }
      }

      return c.json({ files, repoRoot, base, truncated });
    } catch {
      return c.json({ files: [], repoRoot, base });
    }
  });

  /** Find Claude config files for a project (CLAUDE.md + .claude/settings*.json) */
  api.get("/fs/claude-md", async (c) => {
    const cwd = c.req.query("cwd");
    if (!cwd) return c.json({ error: "cwd required" }, 400);

    // Resolve to absolute path to prevent path traversal
    const resolvedCwd = resolve(cwd);

    const candidates: Array<{ path: string; writable: boolean }> = [
      { path: join(resolvedCwd, "CLAUDE.md"), writable: true },
      { path: join(resolvedCwd, ".claude", "CLAUDE.md"), writable: true },
      { path: join(resolvedCwd, ".claude", "settings.json"), writable: false },
      { path: join(resolvedCwd, ".claude", "settings.local.json"), writable: false },
    ];

    const files: { path: string; content: string; writable: boolean }[] = [];
    for (const { path: p, writable } of candidates) {
      try {
        const content = await readFile(p, "utf-8");
        files.push({ path: p, content, writable });
      } catch {
        // file doesn't exist — skip
      }
    }

    return c.json({ cwd: resolvedCwd, files });
  });

  /** The instruction files an Antigravity session reads, found on its machine (see `antigravity-instruction-files.ts`). */
  api.get("/fs/antigravity-instructions", async (c) => {
    const sessionId = c.req.query("sessionId");
    const cwd = sessionId ? wsBridge.getSession(sessionId)?.state.cwd : undefined;
    if (!sessionId || !cwd) return c.json({ error: "a session with a working directory is required" }, 400);
    try {
      const files = await listAntigravityInstructionFiles(cwd, filesFor(sessionId).execCaptureStdoutAsync);
      return c.json({ files });
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "Cannot list instruction files" }, 500);
    }
  });

  /** Create or update a CLAUDE.md file */
  api.put("/fs/claude-md", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const { path: filePath, content } = body;
    if (!filePath || typeof content !== "string") {
      return c.json({ error: "path and content required" }, 400);
    }
    // Only allow writing CLAUDE.md files
    const base = filePath.split("/").pop();
    if (base !== "CLAUDE.md") {
      return c.json({ error: "Can only write CLAUDE.md files" }, 400);
    }
    const absPath = resolve(filePath);
    // Verify the resolved path ends with CLAUDE.md or .claude/CLAUDE.md
    if (!absPath.endsWith("/CLAUDE.md") && !absPath.endsWith("/.claude/CLAUDE.md")) {
      return c.json({ error: "Invalid CLAUDE.md path" }, 400);
    }
    try {
      // Ensure parent directory exists
      const { mkdir } = await import("node:fs/promises");
      await mkdir(dirname(absPath), { recursive: true });
      await writeFile(absPath, content, "utf-8");
      return c.json({ ok: true, path: absPath });
    } catch (e: unknown) {
      return c.json({ error: e instanceof Error ? e.message : "Cannot write file" }, 500);
    }
  });

  // ─── File search for @ mentions ─────────────────────────────────

  /**
   * Fast file search using ripgrep's --files mode + case-insensitive substring filter.
   * Respects .gitignore by default. Returns relative paths sorted by relevance:
   * filename matches first, then by path length (shorter = more likely what user wants).
   */
  api.get("/fs/search", async (c) => {
    const query = c.req.query("q")?.trim();
    const root = c.req.query("root");
    if (!root) return c.json({ error: "root required" }, 400);
    if (!query || query.length < 1) return c.json({ results: [] });

    const searchRoot = resolve(root);
    const rgPath = await getRipgrepPath();

    try {
      // rg --files lists all non-ignored files, piped through head to cap at 5000.
      // Then we filter by case-insensitive substring match on the relative path.
      // Pass "." as explicit positional dir for compatibility with the companion
      // rg shim, whose --files handler only reads the first positional arg as root.
      const { stdout } = await execPromise(
        `"${rgPath}" --files . --no-messages --hidden --glob '!.git' 2>/dev/null | head -5000`,
        { cwd: searchRoot, timeout: 5000 },
      );

      const queryNorm = normalizeForSearch(query);
      if (!queryNorm) return c.json({ results: [] });
      const files = stdout
        .split("\n")
        .filter(Boolean)
        .map((p) => (p.startsWith("./") ? p.slice(2) : p));
      const matches: Array<{ path: string; name: string; score: number }> = [];

      for (const relPath of files) {
        const pathNorm = normalizeForSearch(relPath);
        if (!pathNorm.includes(queryNorm)) continue;

        // Score: prefer filename matches over directory-only matches,
        // then shorter paths over longer ones
        const name = relPath.split("/").pop() || relPath;
        const nameNorm = normalizeForSearch(name);
        const nameMatch = nameNorm.includes(queryNorm);
        const score = (nameMatch ? 0 : 1000) + relPath.length;

        matches.push({ path: relPath, name, score });
      }

      matches.sort((a, b) => a.score - b.score);

      const results = matches.slice(0, 15).map((m) => ({
        relativePath: m.path,
        absolutePath: join(searchRoot, m.path),
        fileName: m.name,
      }));

      return c.json({ results, root: searchRoot });
    } catch {
      // rg failed or timed out — return empty results gracefully
      return c.json({ results: [], root: searchRoot });
    }
  });

  /**
   * Resolve @ mentions: reads file contents (optionally a line range) for each mentioned path.
   * Used by the Composer to inject file context before sending a user message.
   */
  api.post("/fs/resolve-mentions", async (c) => {
    const body = await c.req
      .json<{ mentions: Array<{ path: string; startLine?: number; endLine?: number }> }>()
      .catch(() => null);
    if (!body?.mentions?.length) return c.json({ error: "mentions[] required" }, 400);

    const resolved = await Promise.all(
      body.mentions.map(async (m) => {
        const absPath = resolve(m.path);
        try {
          const info = await stat(absPath);
          if (info.size > 2 * 1024 * 1024) {
            return { path: absPath, error: "File too large (>2MB)" };
          }
          const full = await readFile(absPath, "utf-8");
          let content = full;
          if (m.startLine != null || m.endLine != null) {
            const lines = full.split("\n");
            const start = Math.max(0, (m.startLine ?? 1) - 1);
            const end = m.endLine ?? lines.length;
            content = lines.slice(start, end).join("\n");
          }
          return { path: absPath, content, totalLines: full.split("\n").length };
        } catch (e: unknown) {
          return { path: absPath, error: e instanceof Error ? e.message : "Cannot read file" };
        }
      }),
    );

    return c.json({ resolved });
  });

  return api;
}
