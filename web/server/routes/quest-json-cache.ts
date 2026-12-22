import { createHash } from "node:crypto";
import type { Context } from "hono";

/**
 * Quest JSON answers with an ETag of their content, so a browser that already has the same answer
 * gets a 304 instead of the body again.
 */
function questJsonEtag(value: unknown): string {
  return `"quest-${createHash("sha256").update(JSON.stringify(value)).digest("base64url")}"`;
}

function requestHasMatchingEtag(c: Context, etag: string): boolean {
  const header = c.req.header("if-none-match");
  if (!header) return false;
  return header
    .split(",")
    .map((part) => part.trim())
    .some((part) => part === etag || part === "*");
}

export function cacheValidatedJson(c: Context, value: unknown) {
  const etag = questJsonEtag(value);
  c.header("ETag", etag);
  c.header("Cache-Control", "private, no-cache");
  if (requestHasMatchingEtag(c, etag)) return c.body(null, 304);
  return c.json(value);
}
