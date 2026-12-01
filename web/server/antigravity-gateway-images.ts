/**
 * Images Antigravity reads with `read_file`, made visible to the model.
 *
 * Through Takode's gateway (`openai` wire protocol), Antigravity 1.5.20 answers
 * a `read_file` of an image with only the text "Showing binary file of type
 * image/png": the image it attaches to the tool result is lost, because
 * chat-completions tool messages carry text only. Without this the model sees
 * neither the screenshots it reads nor the user's image attachments, which
 * Takode hands every agent as files to read. So the gateway reads each such
 * image from the session's machine and adds it as a user message right after
 * the tool results, compressed like every image Takode gives a model (WebP, at
 * most 1920 px; Claude's Read gets the same from `claude-read-image-hook.ts`).
 *
 * Antigravity sends the whole conversation with every request, so each image is
 * added again each time. Images are kept per session and tool call: later
 * requests repeat the same bytes even if the file changed, and the file is not
 * read and encoded again.
 */
import { optimizeImageBufferForStore } from "./image-optimizer.js";

const BINARY_IMAGE_RESULT = /Showing binary file of type (image\/[a-z0-9.+-]+)/i;
/** Images Copilot's Gemini models accept; others (such as SVG) are left as text. */
const MODEL_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
/** Larger files are not read: no screenshot comes near this. */
const MAX_SOURCE_BYTES = 50 * 1024 * 1024;
/** Encoded images kept for later requests, across sessions; the oldest go first. */
const CACHE_BUDGET_BYTES = 64 * 1024 * 1024;

/** Reads up to `maxBytes` of a file on the session's machine. */
export type ReadSessionFile = (path: string, maxBytes: number) => Promise<Buffer>;

/** Data URL per session and tool call; null when the image could not be read, so it is not retried. */
const cache = new Map<string, string | null>();
let cachedBytes = 0;

/**
 * The request with each image `read_file` read added after its tool results,
 * or the same request when it has none.
 */
export async function attachReadImages(
  body: Record<string, any>,
  sessionId: string,
  readFile: ReadSessionFile,
): Promise<Record<string, any>> {
  const messages = body.messages;
  if (!Array.isArray(messages)) return body;
  const readPaths = readFileCallPaths(messages);
  if (readPaths.size === 0) return body;

  const next: any[] = [];
  let pending: any[] = [];
  for (const message of messages) {
    // Tool results must follow their assistant message directly, so images go after the last one.
    if (message?.role !== "tool" && pending.length) {
      next.push(...pending);
      pending = [];
    }
    next.push(message);
    if (message?.role !== "tool") continue;
    const path = readPaths.get(message.tool_call_id);
    const mimeType = path ? binaryImageType(message.content) : null;
    if (!path || !mimeType) continue;
    const url = await imageDataUrl(`${sessionId}\0${message.tool_call_id}`, path, mimeType, readFile);
    if (!url) continue;
    pending.push({
      role: "user",
      content: [
        { type: "text", text: `The image read_file read from ${path}:` },
        { type: "image_url", image_url: { url } },
      ],
    });
  }
  next.push(...pending);
  return next.length === messages.length ? body : { ...body, messages: next };
}

/** For tests: forget the kept images. */
export function resetReadImageCacheForTest(): void {
  cache.clear();
  cachedBytes = 0;
}

/** Path of every `read_file` call in the conversation, by tool call id. */
function readFileCallPaths(messages: any[]): Map<string, string> {
  const paths = new Map<string, string>();
  for (const message of messages) {
    if (!Array.isArray(message?.tool_calls)) continue;
    for (const call of message.tool_calls) {
      if (call?.function?.name !== "read_file" || typeof call.id !== "string") continue;
      try {
        const path = JSON.parse(call.function.arguments ?? "{}").Path;
        if (typeof path === "string" && path) paths.set(call.id, path);
      } catch {
        // Arguments that are not JSON name no file.
      }
    }
  }
  return paths;
}

function binaryImageType(content: unknown): string | null {
  const text = typeof content === "string" ? content : JSON.stringify(content ?? "");
  const mimeType = BINARY_IMAGE_RESULT.exec(text)?.[1]?.toLowerCase();
  return mimeType && MODEL_IMAGE_TYPES.has(mimeType) ? mimeType : null;
}

async function imageDataUrl(
  key: string,
  path: string,
  mimeType: string,
  readFile: ReadSessionFile,
): Promise<string | null> {
  const kept = cache.get(key);
  if (kept !== undefined) return kept;
  let url: string | null = null;
  try {
    const data = await readFile(path, MAX_SOURCE_BYTES + 1);
    if (data.length > MAX_SOURCE_BYTES) throw new Error(`larger than ${MAX_SOURCE_BYTES} bytes`);
    const optimized = await optimizeImageBufferForStore(data, mimeType);
    url = `data:${optimized.mediaType};base64,${optimized.data.toString("base64")}`;
  } catch (err) {
    console.warn(
      `[antigravity-gateway] Could not add the image read from ${path}:`,
      err instanceof Error ? err.message : err,
    );
  }
  keep(key, url);
  return url;
}

function keep(key: string, url: string | null): void {
  cache.set(key, url);
  cachedBytes += url?.length ?? 0;
  for (const [oldKey, oldUrl] of cache) {
    if (cachedBytes <= CACHE_BUDGET_BYTES) break;
    cache.delete(oldKey);
    cachedBytes -= oldUrl?.length ?? 0;
  }
}
