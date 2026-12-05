/**
 * Visual blocks: rich visuals agents write as a ```visual fence in any Markdown
 * (chat answers, reports, guided reviews). The fence body is HTML, CSS and SVG,
 * optionally with scripts and Takode's diagram helpers, under a short header:
 *
 *     ```visual
 *     title: How the landing queue works
 *     alt: Plain-text version, used by read aloud, copying and search.
 *     caption: Optional muted line under the visual saying what it shows.
 *     external: Optional https:// origins the visual may load from; nothing else is reachable.
 *     ---
 *     <div class="tk-flow">...</div>
 *     ```
 *
 * The visual always runs in a sandboxed frame (see VisualBlock.tsx); this module
 * holds what the browser, the server renderer and the CLI share: parsing, the
 * plain-text fallback and the frame document.
 */
import { VISUAL_KIT_BOOTSTRAP, VISUAL_KIT_CSS, VISUAL_KIT_DEFS } from "./visual-kit.js";

export interface VisualBlock {
  title?: string;
  /** Plain-text version written by the agent; the fallback wherever HTML can't go. */
  alt?: string;
  /** A line Takode shows muted under the visual, stating what it shows. */
  caption?: string;
  /**
   * Sites the visual may load scripts, styles, fonts, images and data from (`external:`), as
   * `https://` origins. Without it a visual loads nothing from outside Takode's own helpers.
   */
  external?: string[];
  html: string;
}

export type VisualTheme = "dark" | "light";

/**
 * How the frame runs: `live` runs the agent's scripts and helpers; `static` shows a
 * snapshot whose scripts were already run elsewhere (or a script-free visual), so
 * only Takode's own frame script runs.
 */
export type VisualFrameMode = "live" | "static";

/** Largest visual source Takode renders; bigger ones show their fallback text. */
export const VISUAL_MAX_SOURCE_BYTES = 256 * 1024;

/** Visuals with more elements than this are not drawn; their text is shown instead. */
export const VISUAL_MAX_ELEMENTS = 6000;

/** Largest script-free snapshot the server hands to a browser. */
export const VISUAL_MAX_SNAPSHOT_BYTES = 1024 * 1024;

/** Fence language that marks a visual block. */
export const VISUAL_FENCE_LANG = "visual";

const HEADER_KEYS = new Set(["title", "alt", "caption", "external"]);

/** Split a fence body into its optional `key: value` header and the HTML below `---`. */
export function parseVisualBlock(source: string): VisualBlock {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const separator = lines.findIndex((line) => line.trim() === "---");
  if (separator > 0) {
    const header = lines.slice(0, separator);
    const fields = new Map<string, string>();
    const isHeader = header.every((line) => {
      if (!line.trim()) return true;
      const match = /^\s*([a-z]+)\s*:\s*(.*)$/i.exec(line);
      if (!match || !HEADER_KEYS.has(match[1]!.toLowerCase())) return false;
      fields.set(match[1]!.toLowerCase(), match[2]!.trim());
      return true;
    });
    if (isHeader) {
      const external = parseExternal(fields.get("external") ?? "");
      return {
        title: fields.get("title") || undefined,
        alt: fields.get("alt") || undefined,
        caption: fields.get("caption") || undefined,
        ...(external.length ? { external } : {}),
        html: lines.slice(separator + 1).join("\n"),
      };
    }
  }
  return { html: source };
}

/**
 * True when the visual runs code: its own scripts, inline event handlers, `javascript:`
 * links, or a Takode helper. A visual without any shows the same with or without scripts.
 */
export function visualUsesScripts(html: string): boolean {
  return (
    /<script\b/i.test(html) ||
    /<[^>]+\son[a-z]+\s*=/i.test(html) ||
    /javascript:/i.test(html) ||
    usesMermaid(html) ||
    usesChart(html)
  );
}

/**
 * True when running the visual does something its still picture can't: scripts (including
 * charts, which respond to hover and inputs), inline handlers or `javascript:` links. A diagram
 * drawn by the Mermaid helper looks and behaves the same as its still picture.
 */
export function visualIsInteractive(html: string): boolean {
  return /<script\b/i.test(html) || /<[^>]+\son[a-z]+\s*=/i.test(html) || /javascript:/i.test(html);
}

/** Readable text for a visual where HTML can't go: its alt, else its title, else its visible text. */
export function visualFallbackText(block: VisualBlock): string {
  if (block.alt) return block.title ? `${block.title}: ${block.alt}` : block.alt;
  const text = block.html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
  return [block.title, text].filter(Boolean).join(": ");
}

/** A visual as text for plain-text surfaces: its fallback text, then its caption. */
export function visualPlainText(block: VisualBlock): string {
  const text = visualFallbackText(block);
  if (!block.caption) return text;
  return text ? `${text} ${block.caption}` : block.caption;
}

const VISUAL_FENCE_PATTERN = /^([ \t]*)(`{3,}|~{3,})[ \t]*visual[ \t]*\n([\s\S]*?)\n\1\2[ \t]*$/gm;

/** Replace every visual fence in Markdown with `render(block)`; used for plain-text surfaces. */
export function replaceVisualFences(markdown: string, render: (block: VisualBlock) => string): string {
  if (!markdown.includes("visual")) return markdown;
  return markdown.replace(VISUAL_FENCE_PATTERN, (_match, indent: string, _fence, body: string) => {
    return `${indent}${render(parseVisualBlock(body))}`;
  });
}

/** Markdown with each visual replaced by its plain-text fallback, as an italic-free paragraph. */
export function markdownWithVisualFallbacks(markdown: string): string {
  return replaceVisualFences(markdown, (block) => `[Visual] ${visualPlainText(block)}`);
}

export interface VisualDocumentOptions {
  html: string;
  theme: VisualTheme;
  mode: VisualFrameMode;
  /** Origin the frame loads helper libraries from, such as `https://takode.example`. */
  assetBase: string;
  /** Identifies the frame in its messages to the page. */
  frameId: string;
  /** Sites the visual may load from, from its `external:` header. */
  external?: string[];
  /**
   * Shown as a page of its own (its own browser tab) rather than in a frame: a title bar and how
   * to get back to Takode, `close` with a button that closes the tab, `app` for the iPhone Home
   * Screen app, which handed the page to Safari.
   */
  page?: { title: string; back: "close" | "app" };
}

/**
 * The complete frame document: Takode's kit stylesheet and theme, the visual, and
 * Takode's frame script (size reports, heartbeats, helpers). In `static` mode no
 * helper libraries load and the frame script renders nothing itself.
 *
 * Its content security policy comes first, so nothing the visual writes can loosen it:
 * the visual loads nothing from outside except Takode's helpers and its `external:` sites.
 */
export function buildVisualDocument(options: VisualDocumentOptions): string {
  const { html, theme, mode, assetBase, frameId, external = [], page } = options;
  const helpers: string[] = [];
  if (mode === "live" && usesMermaid(html)) helpers.push("mermaid.min.js");
  if (mode === "live" && usesChart(html)) helpers.push("vega.min.js", "vega-lite.min.js", "vega-embed.min.js");
  const helperScripts = helpers
    .map((file) => `<script src="${escapeAttribute(`${assetBase}/visual-kit/lib/${file}`)}"></script>`)
    .join("");
  const config = JSON.stringify({ id: frameId, theme, mode }).replace(/</g, "\\u003c");
  return [
    "<!doctype html>",
    `<html class="${theme}" data-tk-mode="${mode}">`,
    "<head>",
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(visualContentPolicy(assetBase, external))}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<style id="tk-kit">${VISUAL_KIT_CSS}</style>`,
    `<script id="tk-frame">window.__tkVisualConfig=${config};${VISUAL_KIT_BOOTSTRAP}</script>`,
    helperScripts,
    page ? `<title>${escapeHtml(page.title)}</title><style id="tk-page">${PAGE_CSS}</style>` : "",
    "</head>",
    `<body>${page ? pageBar(page) : ""}${VISUAL_KIT_DEFS}${html}</body>`,
    "</html>",
  ].join("");
}

const PAGE_CSS =
  "html { background: var(--tk-bg); } body { max-width: 980px; margin: 0 auto; padding: 0 14px 40px; overflow-y: auto; }" +
  " .tk-page-bar { position: sticky; top: 0; z-index: 10; display: flex; gap: 10px; align-items: center; margin: 0 -14px 14px; padding: 10px 14px; background: var(--tk-bg); border-bottom: 1px solid var(--tk-border); font-size: 13px; color: var(--tk-muted); }" +
  " .tk-page-bar b { flex: 1; min-width: 0; color: var(--tk-fg); font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }" +
  " .tk-page-bar button { font: inherit; color: var(--tk-fg); background: var(--tk-card); border: 1px solid var(--tk-border); border-radius: 8px; padding: 6px 12px; }";

function pageBar(page: { title: string; back: "close" | "app" }): string {
  const back =
    page.back === "app"
      ? "<span>Tap ◀ Takode at the top left to go back.</span>"
      : // A tab a link opened can close itself; if this one can't, say what to do instead.
        `<button type="button" onclick="window.close();setTimeout(function(){document.getElementById('tk-back-hint').hidden=false},300)">Back to Takode</button><span id="tk-back-hint" hidden>Switch back to Takode's tab.</span>`;
  return `<div class="tk-page-bar"><b>${escapeHtml(page.title)}</b>${back}</div>`;
}

/** Stable short hash of a visual's source, for caches and remembered failures. */
export function visualSourceHash(source: string): string {
  // FNV-1a, 52 bits: cheap, synchronous and the same in the browser and on the server.
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < source.length; i++) {
    hash ^= BigInt(source.charCodeAt(i));
    hash = (hash * 0x100000001b3n) & 0xfffffffffffffn;
  }
  return hash.toString(36);
}

/**
 * What a visual document may load: inline code and styles, Takode's helper libraries, data and
 * blob URLs, and the visual's `external:` sites. Scripts may `eval` (the chart helper compiles
 * expressions); the frame's sandbox, not this policy, keeps them away from Takode.
 */
export function visualContentPolicy(assetBase: string, external: string[] = []): string {
  const sites = external.map((origin) => ` ${origin}`).join("");
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' ${assetBase}/visual-kit/lib/${sites}`,
    `style-src 'unsafe-inline'${sites}`,
    `img-src data: blob:${sites}`,
    `font-src data:${sites}`,
    `media-src data: blob:${sites}`,
    `connect-src data: blob:${sites}`,
  ].join("; ");
}

/** The `https://` origins in an `external:` header; anything else is left out. */
function parseExternal(value: string): string[] {
  const origins: string[] = [];
  for (const entry of value.split(/[\s,]+/)) {
    try {
      const url = new URL(entry);
      if (url.protocol === "https:" && !origins.includes(url.origin)) origins.push(url.origin);
    } catch {
      // Not a URL: the preview reports what the visual then fails to load.
    }
  }
  return origins;
}

function usesMermaid(html: string): boolean {
  return /class\s*=\s*["'][^"']*\btk-mermaid\b/i.test(html);
}

function usesChart(html: string): boolean {
  return /class\s*=\s*["'][^"']*\btk-chart\b/i.test(html);
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}
