/**
 * Renders visual blocks in a headless Chrome on the server, outside every browser
 * that shows them. Two callers:
 *
 * - `takode visual preview`, which shows the agent its visual at phone and desktop
 *   width in both themes and reports problems before it publishes;
 * - browsers that can't isolate a visual's scripts from the page (iPhone Safari, and
 *   any browser that keeps sandboxed frames in its own process), which ask for a
 *   snapshot: the visual after its scripts and helpers ran, with every script removed.
 *
 * A visual that never settles (an endless loop, a crash, a runaway page) costs only
 * this Chrome's page: it is closed after the time budget, and the browser restarted
 * if it no longer answers.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { readFile, readdir, access } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { buildVisualDocument, parseVisualBlock, visualSourceHash, type VisualTheme } from "../shared/visual-block.js";
import { readPhysFootprint } from "./process-footprint.js";
import { onSessionCpus } from "./session-cpus.js";
import { createChromeProfile, removeChromeProfile } from "./visual-chrome-profiles.js";

export interface VisualRenderRequest {
  source: string;
  width: number;
  theme: VisualTheme;
  /** Capture a PNG at device scale 2. */
  screenshot?: boolean;
  /** Return the script-free snapshot. */
  snapshot?: boolean;
}

export type VisualRenderStatus = "ok" | "timeout" | "crashed" | "unavailable";

export interface VisualRenderResult {
  status: VisualRenderStatus;
  width: number;
  theme: VisualTheme;
  height: number;
  /** Time from loading the document to the visual reporting it settled. */
  settleMs: number;
  elementCount: number;
  /** Widest content in CSS px; above `width` means the visual scrolls sideways. */
  contentWidth: number;
  /** Smallest font size of visible text after scaling, in CSS px. */
  smallestTextPx: number | null;
  /** Boxes behind text that are light although the theme is dark: fixed light fills that glare. */
  brightBoxes?: ColourFinding;
  /** Text under 3:1 contrast with what is behind it, like fixed dark text on the dark theme. */
  faintText?: ColourFinding;
  errors: string[];
  snapshotHtml?: string;
  screenshotPng?: string;
  detail?: string;
}

/** How many elements have a colour problem, with the first one described. */
export interface ColourFinding {
  count: number;
  example: string;
}

/** A standalone HTML document to print as a PDF or capture as one PNG, for exports. */
export interface DocumentRenderRequest {
  html: string;
  format: "pdf" | "png";
  /** Page width in CSS px (the PNG's width; a PDF lays out on its paper). */
  width: number;
}

export interface VisualRendererOptions {
  /** Origin headless Chrome loads helper libraries from, normally this server. */
  assetBase: string;
  chromePath?: string;
  /** Wall-clock budget for one visual to settle. */
  settleBudgetMs?: number;
  /** Most extra memory Chrome may take while rendering one visual, in MB; above it the render counts as crashed. */
  memoryLimitMb?: number;
}

const DEFAULT_SETTLE_BUDGET_MS = 6000;
const IDLE_SHUTDOWN_MS = 90_000;
const DEFAULT_MEMORY_LIMIT_MB = 1024;
const MEMORY_POLL_MS = 150;
const CACHE_LIMIT = 300;
const DOCUMENT_BUDGET_MS = 30_000;
/** Longest a cold Chrome start may take before a render; it is not counted in the render's own budget. */
const CHROME_START_BUDGET_MS = 30_000;
/** Tallest PNG side in device pixels: past it a long document is captured at a smaller scale. */
const MAX_PNG_PIXELS = 16_000;

export class VisualRenderer {
  private browser: Promise<ChromeConnection> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly cache = new Map<string, VisualRenderResult>();

  constructor(private readonly options: VisualRendererOptions) {}

  /** Render one visual. Calls run one at a time; a snapshot result is cached by source, width and theme. */
  render(request: VisualRenderRequest): Promise<VisualRenderResult> {
    const key = request.snapshot && !request.screenshot ? cacheKey(request) : null;
    const cached = key ? this.cache.get(key) : undefined;
    if (cached) return Promise.resolve(cached);
    // A render must never hold the queue: past its budget it counts as a timeout and Chrome starts over.
    const limit = (this.options.settleBudgetMs ?? DEFAULT_SETTLE_BUDGET_MS) + 8000;
    const run = this.queue.then(async (): Promise<VisualRenderResult> => {
      // Starting Chrome is not the visual's doing: a cold start on a busy machine must not use up
      // its budget and leave a cached timeout for a visual that is fine. The start has its own limit.
      const startFailure = await withTimeout(
        this.connection().then(
          () => null,
          (error: Error) => `No headless Chrome: ${error.message}`,
        ),
        CHROME_START_BUDGET_MS,
      );
      if (startFailure !== null) {
        const detail = startFailure === TIMED_OUT ? "Headless Chrome did not start in time." : startFailure;
        return { ...emptyResult(request), detail };
      }
      const result = await withTimeout(this.renderNow(request), limit);
      if (result !== TIMED_OUT) return result;
      await this.restart();
      return { ...emptyResult(request), status: "timeout", settleMs: limit, detail: "Rendering did not finish." };
    });
    this.queue = run.catch(() => undefined);
    return run.then((result) => {
      if (key && result.status !== "unavailable") {
        this.cache.set(key, result);
        if (this.cache.size > CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value!);
      }
      return result;
    });
  }

  /**
   * An exported document as PDF or PNG bytes. Its own scripts never run (a Content Security
   * Policy blocks them), so it shows only what it was written with. Shares the visuals' queue.
   */
  renderDocument(request: DocumentRenderRequest): Promise<Buffer> {
    const run = this.queue.then(async () => {
      const result = await withTimeout(this.renderDocumentNow(request), DOCUMENT_BUDGET_MS);
      if (result !== TIMED_OUT) return result;
      await this.restart();
      throw new Error("Rendering did not finish.");
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async close(): Promise<void> {
    const browser = this.browser;
    this.browser = null;
    if (browser) (await browser.catch(() => null))?.close();
  }

  private async renderNow(request: VisualRenderRequest): Promise<VisualRenderResult> {
    const base = emptyResult(request);
    let browser: ChromeConnection;
    try {
      browser = await this.connection();
    } catch (error) {
      return { ...base, detail: `No headless Chrome: ${(error as Error).message}` };
    }
    this.touch();
    const budget = this.options.settleBudgetMs ?? DEFAULT_SETTLE_BUDGET_MS;
    const page = await browser.openPage().catch(() => null);
    if (!page) {
      await this.restart();
      return { ...base, detail: "Headless Chrome did not open a page." };
    }
    // A visual can allocate gigabytes in a second (typed arrays live outside V8's heap limit),
    // so the whole Chrome process tree is measured while it renders and killed above the limit.
    const limitMb = this.options.memoryLimitMb ?? DEFAULT_MEMORY_LIMIT_MB;
    let overLimit = false;
    const watch = watchProcessTreeMemory(browser.pid, limitMb * 1024 * 1024, () => {
      overLimit = true;
      page.crashed = true;
      void this.restart();
    });
    await watch.ready;
    try {
      const result = await renderInPage(page, request, this.options.assetBase, budget, base);
      if (result.status !== "ok") return result;
      // A visual can settle and be measured while it still allocates, faster than the polls
      // see, and then crash its page: check both before calling it fine.
      await watch.checkNow();
      if (overLimit) return { ...base, status: "crashed", detail: `It used more than ${limitMb} MB of memory.` };
      if (page.crashed) return { ...base, status: "crashed", detail: "The page crashed (often memory)." };
      return result;
    } catch (error) {
      if (overLimit) return { ...base, status: "crashed", detail: `It used more than ${limitMb} MB of memory.` };
      throw error;
    } finally {
      watch.stop();
      if (overLimit) {
        // Already being restarted.
      } else {
        const closed = await withTimeout(page.close(), 2000).catch(() => false);
        // A page stuck in a script can keep Chrome from answering; start over next time.
        if (closed === false || page.hung) await this.restart();
      }
    }
  }

  private async renderDocumentNow(request: DocumentRenderRequest): Promise<Buffer> {
    const browser = await this.connection();
    this.touch();
    const page = await browser.openPage();
    try {
      await page.send("Emulation.setDeviceMetricsOverride", {
        width: request.width,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await page.send("Page.enable");
      const tree = (await page.send("Page.getFrameTree")) as { frameTree: { frame: { id: string } } };
      await page.send("Page.setDocumentContent", {
        frameId: tree.frameTree.frame.id,
        html: withoutScripts(request.html),
      });
      // Images and fonts load after the document is written.
      const started = Date.now();
      while (Date.now() - started < 10_000) {
        if (await page.evaluate(LOADED_SCRIPT)) break;
        await sleep(100);
      }
      if (request.format === "pdf") {
        const pdf = (await page.send("Page.printToPDF", { printBackground: true, preferCSSPageSize: true })) as {
          data: string;
        };
        return Buffer.from(pdf.data, "base64");
      }
      const height = Math.max(1, Number(await page.evaluate("document.documentElement.scrollHeight")) || 1);
      const shot = (await page.send("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: true,
        clip: { x: 0, y: 0, width: request.width, height, scale: Math.min(2, MAX_PNG_PIXELS / height) },
      })) as { data: string };
      return Buffer.from(shot.data, "base64");
    } finally {
      await withTimeout(page.close(), 2000).catch(() => undefined);
    }
  }

  private connection(): Promise<ChromeConnection> {
    if (!this.browser) {
      this.browser = launchChrome(this.options.chromePath);
      this.browser.catch(() => {
        this.browser = null;
      });
    }
    return this.browser;
  }

  private async restart(): Promise<void> {
    await this.close();
  }

  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => void this.close(), IDLE_SHUTDOWN_MS);
    this.idleTimer.unref?.();
  }
}

/** A result with nothing measured, reported as unavailable unless the caller says otherwise. */
function emptyResult(request: VisualRenderRequest): VisualRenderResult {
  return {
    status: "unavailable",
    width: request.width,
    theme: request.theme,
    height: 0,
    settleMs: 0,
    elementCount: 0,
    contentWidth: 0,
    smallestTextPx: null,
    errors: [],
  };
}

async function renderInPage(
  page: ChromePage,
  request: VisualRenderRequest,
  assetBase: string,
  budget: number,
  base: VisualRenderResult,
): Promise<VisualRenderResult> {
  const block = parseVisualBlock(request.source);
  const html = buildVisualDocument({
    html: block.html,
    theme: request.theme,
    mode: "live",
    assetBase,
    frameId: "render",
    external: block.external,
  });
  await page.send("Emulation.setDeviceMetricsOverride", {
    width: request.width,
    height: 900,
    deviceScaleFactor: request.screenshot ? 2 : 1,
    mobile: false,
  });
  // Screenshots show the visual on the feed's background, as it will look.
  const background = request.theme === "dark" ? { r: 30, g: 30, b: 30, a: 1 } : { r: 245, g: 245, b: 240, a: 1 };
  await page.send("Emulation.setDefaultBackgroundColorOverride", { color: background });
  await page.send("Page.enable");
  const tree = (await page.send("Page.getFrameTree")) as { frameTree: { frame: { id: string } } };
  const started = Date.now();
  // Writing the document runs its inline scripts, so a script that never returns holds this call.
  const written = await withTimeout(
    page.send("Page.setDocumentContent", { frameId: tree.frameTree.frame.id, html }),
    budget,
  );
  if (written === TIMED_OUT) {
    page.hung = true;
    return { ...base, status: "timeout", settleMs: Date.now() - started, detail: "A script kept the page busy." };
  }

  let settled = false;
  while (Date.now() - started < budget) {
    if (page.crashed) return { ...base, status: "crashed", detail: "The page crashed (often memory)." };
    const ready = await withTimeout(page.evaluate("window.__tkVisual && window.__tkVisual.ready === true"), 1500);
    if (ready === TIMED_OUT) {
      page.hung = true;
      return { ...base, status: "timeout", settleMs: Date.now() - started, detail: "A script kept the page busy." };
    }
    if (ready === true) {
      settled = true;
      break;
    }
    await sleep(60);
  }
  if (!settled) {
    if (page.crashed) return { ...base, status: "crashed", detail: "The page crashed (often memory)." };
    return { ...base, status: "timeout", settleMs: Date.now() - started, detail: "The visual did not settle in time." };
  }
  const settleMs = Date.now() - started;
  // Text below the first screen must be hit-testable for the colour checks.
  const fullHeight = await withTimeout(page.evaluate("document.body.scrollHeight"), 1500);
  if (typeof fullHeight === "number" && fullHeight > 900) {
    await page.send("Emulation.setDeviceMetricsOverride", {
      width: request.width,
      height: Math.min(fullHeight, 12_000),
      deviceScaleFactor: request.screenshot ? 2 : 1,
      mobile: false,
    });
  }
  const metrics = (await withTimeout(page.evaluate(MEASURE_SCRIPT), 3000)) as
    | Omit<VisualRenderResult, "status" | "width" | "theme" | "settleMs">
    | typeof TIMED_OUT;
  if (metrics === TIMED_OUT || !metrics) {
    page.hung = true;
    return { ...base, status: "timeout", settleMs, detail: "The page stopped answering after it settled." };
  }
  const result: VisualRenderResult = { ...base, ...metrics, status: "ok", settleMs };
  if (request.screenshot) {
    const shot = (await page.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: request.width, height: Math.max(1, result.height), scale: 1 },
    })) as { data: string };
    result.screenshotPng = shot.data;
  }
  if (request.snapshot) {
    const snapshot = await withTimeout(page.evaluate(SNAPSHOT_SCRIPT), 3000);
    if (typeof snapshot === "string") result.snapshotHtml = snapshot;
  }
  return result;
}

/** Measured inside the rendered page. */
const MEASURE_SCRIPT = String.raw`(() => {
  const body = document.body;
  let smallest = null;
  // Colours that don't follow the theme. Each text is checked against what is painted behind
  // it: the page (the kit's --tk-bg) under every ancestor's background, composited.
  const dark = document.documentElement.classList.contains("dark");
  const parse = (value) => {
    let m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value);
    if (m) return [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255, 1];
    m = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/.exec(value);
    if (m) return [m[1] / 255, m[2] / 255, m[3] / 255, m[4] === undefined ? 1 : +m[4]];
    m = /^color\(srgb ([-\d.e]+) ([-\d.e]+) ([-\d.e]+)(?: \/ ([\d.]+))?\)$/.exec(value);
    if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
    return null;
  };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const luminance = (c) =>
    [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
      const v = c[i] <= 0.04045 ? c[i] / 12.92 : Math.pow((c[i] + 0.055) / 1.055, 2.4);
      return sum + weight * v;
    }, 0);
  const contrast = (a, b) => {
    const x = luminance(a), y = luminance(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };
  const hex = (c) => "#" + c.slice(0, 3).map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0")).join("");
  const page = parse(getComputedStyle(document.documentElement).getPropertyValue("--tk-bg").trim()) || (dark ? [0.12, 0.12, 0.12, 1] : [1, 1, 1, 1]);
  const behindCache = new Map();
  // The colour behind an element and the nearest mostly opaque box that paints it.
  const behind = (el) => {
    if (!el || el === document.documentElement) return { color: page, box: null };
    if (behindCache.has(el)) return behindCache.get(el);
    const under = behind(el.parentElement);
    const own = parse(getComputedStyle(el).backgroundColor);
    const result = own && own[3] > 0 ? { color: over(own, under.color), box: own[3] >= 0.5 ? el : under.box } : under;
    behindCache.set(el, result);
    return result;
  };
  // SVG text sits on the shapes drawn before it, not on its ancestors' backgrounds: the topmost
  // filled shape under the text's middle paints what is behind it.
  const behindSvgText = (text) => {
    const rect = text.getBoundingClientRect();
    for (const el of document.elementsFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)) {
      if (!(el instanceof SVGGeometryElement) || el.closest("text")) continue;
      const style = getComputedStyle(el);
      const fill = parse(style.fill);
      if (!fill) continue;
      const fillOpacity = parseFloat(style.fillOpacity);
      const opacity = parseFloat(style.opacity);
      const alpha = fill[3] * (isNaN(fillOpacity) ? 1 : fillOpacity) * (isNaN(opacity) ? 1 : opacity);
      if (alpha <= 0) continue;
      const under = behind(el.parentElement);
      return { color: over([fill[0], fill[1], fill[2], alpha], under.color), box: alpha >= 0.5 ? el : under.box };
    }
    return null;
  };
  const area = (el) => {
    const box = el.getBoundingClientRect();
    return box.width * box.height;
  };
  const brightBoxes = new Set();
  let brightExample = "";
  let faintCount = 0;
  let faintExample = "";
  const quote = (text) => '"' + text.trim().replace(/\s+/g, " ").slice(0, 40) + '"';
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  let checked = 0;
  while (walker.nextNode() && checked < 4000) {
    const node = walker.currentNode;
    if (!node.textContent.trim() || !node.parentElement) continue;
    checked++;
    const element = node.parentElement;
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    const style = getComputedStyle(element);
    let size = parseFloat(style.fontSize) || 0;
    // Text inside a scaled SVG renders at its size times the SVG's scale.
    const svg = element.closest("svg");
    if (svg && svg.viewBox && svg.viewBox.baseVal && svg.viewBox.baseVal.width) {
      size *= svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
    }
    if (size && (smallest === null || size < smallest)) smallest = size;
    const ink = parse(element instanceof SVGElement ? style.fill : style.color);
    const back = (element instanceof SVGElement && behindSvgText(element)) || behind(element);
    // Glare needs area: a small bright badge or dot is an accent, not a light box.
    if (dark && back.box && luminance(back.color) > 0.35 && !brightBoxes.has(back.box) && area(back.box) >= 2000) {
      brightBoxes.add(back.box);
      if (!brightExample) brightExample = hex(back.color) + " behind " + quote(back.box.textContent || node.textContent);
    }
    if (ink && contrast(over(ink, back.color), back.color) < 3) {
      faintCount++;
      if (!faintExample) faintExample = hex(ink) + " on " + hex(back.color) + " in " + quote(node.textContent);
    }
  }
  let contentWidth = document.documentElement.scrollWidth;
  for (const el of body.querySelectorAll("*")) {
    if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== "visible") {
      contentWidth = Math.max(contentWidth, el.scrollWidth + el.getBoundingClientRect().left);
    }
  }
  return {
    height: Math.ceil(body.scrollHeight),
    elementCount: body.getElementsByTagName("*").length,
    contentWidth: Math.ceil(contentWidth),
    smallestTextPx: smallest === null ? null : Math.round(smallest * 10) / 10,
    brightBoxes: { count: brightBoxes.size, example: brightExample },
    faintText: { count: faintCount, example: faintExample },
    errors: (window.__tkVisual.errors || []).slice(0, 8),
  };
})()`;

/** Whether a written document finished loading its images and fonts. */
const LOADED_SCRIPT = `document.readyState === "complete" && [...document.images].every((image) => image.complete) && document.fonts.status === "loaded"`;

/** The document with a policy that blocks every script in it; DevTools' own evaluation still works. */
function withoutScripts(html: string): string {
  const policy = `<meta http-equiv="Content-Security-Policy" content="script-src 'none'">`;
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (head) => head + policy) : policy + html;
}

/** The settled visual without scripts, made by the frame script itself (the same still picture browsers keep). */
const SNAPSHOT_SCRIPT = "window.__tkVisual.snapshot()";

const TIMED_OUT = Symbol("timed-out");

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(TIMED_OUT), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cacheKey(request: VisualRenderRequest): string {
  return `${request.width}:${request.theme}:${visualSourceHash(request.source)}:${request.source.length}`;
}

/**
 * Poll the memory of a process and all its descendants; call `onExceeded` once when the
 * total has grown by more than `limitBytes` since the first poll. Growth, because Chrome's
 * processes share pages that every process's RSS counts again (an idle headless Chrome adds
 * up to over 1 GB). `ps` lists the tree and its resident sizes; on macOS each process's
 * physical footprint is counted instead, since memory macOS compresses leaves the resident
 * size, and a visual filling buffers with one value can grow by gigabytes unseen.
 *
 * `ready` settles once the first poll has set the baseline, so a visual started after it
 * cannot count toward it. `checkNow` polls once more right away: a runaway visual can let
 * its page settle and be measured between two polls.
 */
function watchProcessTreeMemory(
  rootPid: number,
  limitBytes: number,
  onExceeded: () => void,
): { ready: Promise<void>; checkNow(): Promise<void>; stop(): void } {
  let stopped = false;
  let baseline: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const measure = () =>
    new Promise<void>((resolve) => {
      if (stopped || !rootPid) return resolve();
      execFile("ps", ["-A", "-o", "pid=,ppid=,rss="], { maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
        if (!error && !stopped) {
          const total = treeMemory(rootPid, stdout);
          baseline ??= total;
          if (total - baseline > limitBytes) {
            stopped = true;
            onExceeded();
          }
        }
        resolve();
      });
    });
  const poll = () => {
    timer = null;
    void measure().then(() => {
      if (!stopped) timer = setTimeout(poll, MEMORY_POLL_MS);
    });
  };
  const ready = measure().then(() => {
    if (!stopped) timer = setTimeout(poll, MEMORY_POLL_MS);
  });
  return {
    ready,
    checkNow: measure,
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}

/** The memory of `rootPid` and its descendants, from `ps -A -o pid=,ppid=,rss=` output. */
function treeMemory(rootPid: number, psOutput: string): number {
  const children = new Map<number, number[]>();
  const rss = new Map<number, number>();
  for (const line of psOutput.split("\n")) {
    const [pid, ppid, kb] = line.trim().split(/\s+/).map(Number);
    if (!pid || ppid === undefined || kb === undefined) continue;
    rss.set(pid, kb * 1024);
    children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  }
  let total = 0;
  const pending = [rootPid];
  while (pending.length) {
    const pid = pending.pop()!;
    total += readPhysFootprint(pid) ?? rss.get(pid) ?? 0;
    pending.push(...(children.get(pid) ?? []));
  }
  return total;
}

// ---- Minimal Chrome DevTools Protocol client --------------------------------

interface ChromePage {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  evaluate(expression: string): Promise<unknown>;
  close(): Promise<boolean>;
  crashed: boolean;
  hung: boolean;
}

interface ChromeConnection {
  openPage(): Promise<ChromePage>;
  close(): void;
  /** The browser process; its renderers are its descendants. */
  pid: number;
}

/**
 * Find a Chrome: TAKODE_VISUAL_CHROME, else agent-browser's download (in HOME or the
 * account's home from /etc/passwd), else Chrome or Chromium on PATH or in the usual macOS place.
 */
export async function findChrome(explicit?: string): Promise<string> {
  const candidates = [explicit, process.env.TAKODE_VISUAL_CHROME].filter((path): path is string => !!path);
  for (const home of new Set([homedir(), await accountHome()])) {
    if (!home) continue;
    const dir = join(home, ".agent-browser", "browsers");
    const downloads = await readdir(dir).catch(() => [] as string[]);
    for (const name of downloads
      .filter((entry) => entry.startsWith("chrome-"))
      .sort()
      .reverse()) {
      candidates.push(join(dir, name, "chrome"));
      candidates.push(
        join(dir, name, "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
      );
    }
  }
  for (const dir of (process.env.PATH ?? "").split(":")) {
    for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome"]) {
      candidates.push(join(dir, name));
    }
  }
  candidates.push("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
  for (const candidate of candidates) {
    if (
      await access(candidate).then(
        () => true,
        () => false,
      )
    )
      return candidate;
  }
  throw new Error("set TAKODE_VISUAL_CHROME to a Chrome or Chromium binary");
}

/**
 * The account's home from /etc/passwd. Validation servers and tests run with a temporary
 * HOME, but agent-browser's Chrome lives in the real one.
 */
async function accountHome(): Promise<string | null> {
  const uid = process.getuid?.();
  if (uid === undefined) return null;
  const passwd = await readFile("/etc/passwd", "utf8").catch(() => "");
  for (const line of passwd.split("\n")) {
    const fields = line.split(":");
    if (fields[2] === String(uid) && fields[5]) return fields[5];
  }
  return null;
}

async function launchChrome(explicit?: string): Promise<ChromeConnection> {
  const chromePath = await findChrome(explicit);
  const profile = await createChromeProfile();
  const child: ChildProcess = onSessionCpus(() =>
    spawn(
      chromePath,
      [
        "--headless=new",
        "--remote-debugging-port=0",
        `--user-data-dir=${profile}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--hide-scrollbars",
        "--mute-audio",
        // Never touch the user's credential store: on macOS a Chrome that looks for its
        // keychain (none under a disposable HOME) pops up "Keychain Not Found" dialogs.
        "--use-mock-keychain",
        "--password-store=basic",
        // A visual that hogs memory crashes its own page instead of growing without bound.
        "--js-flags=--max-old-space-size=512",
        "about:blank",
      ],
      { stdio: "ignore" },
    ),
  );
  // Chrome must not outlive the server, however the server stops.
  const killOnExit = () => {
    if (child.exitCode === null) child.kill("SIGKILL");
  };
  process.once("exit", killOnExit);
  const cleanup = () => {
    process.off("exit", killOnExit);
    killOnExit();
    void removeChromeProfile(profile).catch(() => undefined);
  };
  // A busy machine can take well over 10 s to open the DevTools port; wait as long as the start budget allows.
  const deadline = Date.now() + CHROME_START_BUDGET_MS;
  let port = "";
  while (!port && Date.now() < deadline) {
    await sleep(100);
    if (child.exitCode !== null) break;
    const file = await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "");
    port = file.split("\n")[0] ?? "";
  }
  if (!port) {
    cleanup();
    throw new Error("Chrome did not start");
  }
  const version = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()) as {
    webSocketDebuggerUrl: string;
  };
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error("Chrome DevTools connection failed"));
  });
  let nextId = 0;
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const pages = new Map<string, ChromePage>();
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data)) as {
      id?: number;
      result?: unknown;
      error?: { message: string };
      method?: string;
      sessionId?: string;
    };
    if (message.id !== undefined) {
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) waiter?.reject(new Error(message.error.message));
      else waiter?.resolve(message.result);
      return;
    }
    if (message.method === "Inspector.targetCrashed" && message.sessionId) {
      const page = pages.get(message.sessionId);
      if (page) page.crashed = true;
    }
  };
  socket.onclose = () => {
    for (const waiter of pending.values()) waiter.reject(new Error("Chrome closed"));
    pending.clear();
  };
  const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string) =>
    new Promise<unknown>((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });

  return {
    async openPage() {
      const { targetId } = (await send("Target.createTarget", { url: "about:blank" })) as { targetId: string };
      const { sessionId } = (await send("Target.attachToTarget", { targetId, flatten: true })) as {
        sessionId: string;
      };
      const page: ChromePage = {
        crashed: false,
        hung: false,
        send: (method, params) => send(method, params, sessionId),
        async evaluate(expression) {
          const response = (await send("Runtime.evaluate", { expression, returnByValue: true }, sessionId)) as {
            result?: { value?: unknown };
          };
          return response.result?.value;
        },
        async close() {
          pages.delete(sessionId);
          await send("Target.closeTarget", { targetId });
          return true;
        },
      };
      pages.set(sessionId, page);
      await send("Inspector.enable", {}, sessionId);
      return page;
    },
    close() {
      socket.close();
      cleanup();
    },
    pid: child.pid ?? 0,
  };
}
