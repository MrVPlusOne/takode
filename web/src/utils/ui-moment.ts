import { useSyncExternalStore } from "react";
import {
  UI_LOG_CONTROL_PATTERN,
  UI_MOMENT_MAX_NODES,
  UI_MOMENT_MAX_TEXT,
  type UiContextEvent,
  type UiLogEvent,
  type UiMoment,
  type UiSnapshotNode,
} from "../../shared/ui-log.js";
import { useStore } from "../store.js";
import { useMainViewStore } from "./side-column.js";
import { boxOf, describeReferences, UI_LOG_IGNORE_ATTRIBUTE } from "./ui-log-describe.js";
import { freezeUiLog } from "./ui-log-recorder.js";
import { recordUiLogEvent } from "./ui-log-sink.js";

/**
 * Mark moment: when something feels wrong, one shortcut (or the UI log's dot on a phone) freezes the
 * last two minutes of the UI log and a snapshot of the screen with its text, lets the user point at
 * what felt wrong, then attaches the moment to the message box like a comment, for their next
 * message. The agent reads it with `takode ui moment <id>`.
 */

/** A moment being pointed at, before it is saved. */
export interface PendingUiMoment {
  client: string;
  context: UiContextEvent | null;
  events: UiLogEvent[];
  snapshot: UiMoment["snapshot"];
  pointed: number[];
  /** Where it goes once saved: the conversation the main view showed when it was marked. */
  target: { sessionId: string; threadKey: string } | null;
  saving?: boolean;
  error?: string;
}

let pendingMoment: PendingUiMoment | null = null;
let notice: { text: string; at: number } | null = null;
const listeners = new Set<() => void>();

export function usePendingUiMoment(): PendingUiMoment | null {
  return useSyncExternalStore(subscribe, () => pendingMoment);
}

/** A short message after a moment was saved without a conversation to attach it to. */
export function useUiMomentNotice(): typeof notice {
  return useSyncExternalStore(subscribe, () => notice);
}

/**
 * Freezes the moment and starts pointing. Returns false while the UI log is off (the shortcut then
 * does nothing) or while a moment is already being pointed at.
 */
export function markUiMoment(win: Window = window): boolean {
  if (pendingMoment) return false;
  const frozen = freezeUiLog();
  if (!frozen) return false;
  const main = useMainViewStore.getState();
  pendingMoment = {
    ...frozen,
    snapshot: captureScreen(win),
    pointed: [],
    target: main.sessionId ? { sessionId: main.sessionId, threadKey: main.threadKey ?? "main" } : null,
  };
  notify();
  return true;
}

/** Adds or removes a pointed element. */
export function togglePointed(index: number): void {
  if (!pendingMoment) return;
  const pointed = pendingMoment.pointed.includes(index)
    ? pendingMoment.pointed.filter((entry) => entry !== index)
    : [...pendingMoment.pointed, index];
  pendingMoment = { ...pendingMoment, pointed };
  notify();
}

export function cancelUiMoment(): void {
  pendingMoment = null;
  notify();
}

/** Saves the moment and puts it in the message box, opening the comment editor for the user's note. */
export async function finishUiMoment(): Promise<void> {
  const moment = pendingMoment;
  if (!moment || moment.saving) return;
  pendingMoment = { ...moment, saving: true, error: undefined };
  notify();
  try {
    const response = await fetch("/api/ui-log/moments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client: moment.client,
        ...(moment.context ? { context: moment.context } : {}),
        events: moment.events,
        snapshot: moment.snapshot,
        pointed: moment.pointed,
      }),
    });
    const body = (await response.json().catch(() => ({}))) as { id?: string; error?: string; detail?: string };
    if (!response.ok || !body.id) {
      const reason = [body.error, body.detail].filter(Boolean).join(": ");
      throw new Error(reason || `Could not save the moment (${response.status})`);
    }
    recordUiLogEvent({ k: "mark", t: Date.now(), moment: body.id });
    pendingMoment = null;
    attachUiMoment(body.id, moment);
  } catch (error) {
    pendingMoment = { ...moment, saving: false, error: error instanceof Error ? error.message : String(error) };
  }
  notify();
}

/** The moment as a comment in the main message box of the conversation it was marked in. */
function attachUiMoment(id: string, moment: PendingUiMoment): void {
  if (!moment.target) {
    notice = { text: `Saved UI moment ${id}. Open a conversation to send it: takode ui moment ${id}`, at: Date.now() };
    return;
  }
  const time = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const pointed = moment.pointed.length;
  useStore.getState().setAnnotationEditor({
    sessionId: moment.target.sessionId,
    draftKey: moment.target.sessionId,
    threadKey: moment.target.threadKey,
    annotation: {
      id: crypto.randomUUID?.() ?? `${id}-${Date.now()}`,
      selectedText: `UI moment ${time}${pointed ? `, ${pointed} pointed` : ""}`,
      comment: "",
      uiMoment: { id, pointed },
    },
  });
}

/**
 * The screen as it is now, element by element: each visible element that has a name, a role, its own
 * text, a label or a background, with its box, colours and text. Form fields' values are not read;
 * the UI log's own indicator and overlay and hidden conversations (no boxes) are left out.
 */
export function captureScreen(win: Window): UiMoment["snapshot"] {
  const doc = win.document;
  const vw = Math.round(win.innerWidth);
  const vh = Math.round(win.innerHeight);
  const nodes: UiSnapshotNode[] = [];
  let truncated = false;
  type Clip = { left: number; top: number; right: number; bottom: number };
  const visit = (element: Element, clip: Clip) => {
    if (nodes.length >= UI_MOMENT_MAX_NODES) {
      truncated = true;
      return;
    }
    if (element.hasAttribute(UI_LOG_IGNORE_ATTRIBUTE) || element.tagName === "SCRIPT" || element.tagName === "STYLE")
      return;
    const rect = element.getBoundingClientRect();
    const visible =
      rect.width > 0 &&
      rect.height > 0 &&
      rect.right > clip.left &&
      rect.bottom > clip.top &&
      rect.left < clip.right &&
      rect.top < clip.bottom;
    let inner = clip;
    if (visible) {
      const style = win.getComputedStyle(element);
      const mixed = element.children.length > 0;
      const node = describeNode(element, style, !mixed);
      if (node) nodes.push(node);
      // Text beside child elements is drawn where it actually is, one run at a time, so it doesn't
      // land on top of its bold or linked neighbours.
      if (mixed && node && !/^(textarea|input)$/i.test(element.tagName)) nodes.push(...textRuns(element, style, clip));
      // What a scrolling or clipping box hides stays hidden: its children are clipped to it.
      if (style.overflowX !== "visible" || style.overflowY !== "visible") {
        inner = {
          left: Math.max(clip.left, rect.left),
          top: Math.max(clip.top, rect.top),
          right: Math.min(clip.right, rect.right),
          bottom: Math.min(clip.bottom, rect.bottom),
        };
      }
    } else if (element.getClientRects().length === 0 && win.getComputedStyle(element).display !== "contents") {
      // Not rendered at all (a hidden conversation): nothing inside it is on screen.
      return;
    }
    if (element.tagName.toLowerCase() === "svg" || element.tagName === "IFRAME") return;
    for (const child of element.children) visit(child, inner);
  };
  visit(doc.body, { left: 0, top: 0, right: vw, bottom: vh });
  return { vw, vh, nodes, ...(truncated ? { truncated: true } : {}) };
}

/** One element; `withText` keeps its own text with it (when it has no child elements to interleave with). */
function describeNode(element: Element, style: CSSStyleDeclaration, withText: boolean): UiSnapshotNode | null {
  const tag = element.tagName.toLowerCase();
  const testId = element.getAttribute("data-testid");
  const role = element.getAttribute("role");
  const own = ownText(element);
  const text = withText && tag !== "textarea" && tag !== "input" ? own : "";
  const label = (element.getAttribute("aria-label") || element.getAttribute("title") || "").trim();
  if (style.visibility === "hidden" || style.opacity === "0") return null;
  const bg =
    style.backgroundColor && !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(style.backgroundColor)
      ? style.backgroundColor
      : "";
  const interactive = /^(button|a|input|textarea|select|summary)$/.test(tag);
  if (!testId && !role && !own && !label && !bg && !interactive) return null;
  const refs = testId ? describeReferences(element) : {};
  return {
    box: boxOf(element),
    tag: /^[a-z][a-z0-9-]{0,40}$/.test(tag) ? tag : "element",
    ...(testId && UI_LOG_CONTROL_PATTERN.test(testId) ? { id: testId } : {}),
    ...(role ? { role: role.slice(0, 40) } : {}),
    ...(text ? { text: text.slice(0, UI_MOMENT_MAX_TEXT) } : {}),
    ...(label ? { label: label.slice(0, UI_MOMENT_MAX_TEXT) } : {}),
    ...(bg ? { bg: bg.slice(0, 60) } : {}),
    ...(text ? { fg: style.color.slice(0, 60), fs: Number.parseFloat(style.fontSize) || undefined } : {}),
    ...(Object.keys(refs).length ? { refs } : {}),
  };
}

/** The text directly inside an element, not its children's. */
function ownText(element: Element): string {
  let text = "";
  for (const child of element.childNodes) if (child.nodeType === Node.TEXT_NODE) text += child.textContent ?? "";
  return text.replace(/\s+/g, " ").trim();
}

/** Each run of text directly inside an element, with the box it takes on screen. */
function textRuns(
  element: Element,
  style: CSSStyleDeclaration,
  clip: { left: number; top: number; right: number; bottom: number },
): UiSnapshotNode[] {
  const runs: UiSnapshotNode[] = [];
  const range = element.ownerDocument.createRange();
  for (const child of element.childNodes) {
    if (child.nodeType !== Node.TEXT_NODE) continue;
    const text = (child.textContent ?? "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    range.selectNodeContents(child);
    const rect = range.getBoundingClientRect?.();
    if (!rect || rect.width <= 0 || rect.bottom <= clip.top || rect.top >= clip.bottom) continue;
    runs.push({
      box: [Math.round(rect.left), Math.round(rect.top), Math.round(rect.width), Math.round(rect.height)],
      tag: "text",
      text: text.slice(0, UI_MOMENT_MAX_TEXT),
      fg: style.color.slice(0, 60),
      fs: Number.parseFloat(style.fontSize) || undefined,
    });
  }
  return runs;
}

/** The node a point on the frozen screen lands on: the smallest box there, preferring named ones. */
export function nodeAt(nodes: readonly UiSnapshotNode[], x: number, y: number): number | null {
  let best: number | null = null;
  let bestArea = Infinity;
  nodes.forEach((node, index) => {
    const [left, top, width, height] = node.box;
    if (x < left || y < top || x > left + width || y > top + height) return;
    // A named control or text beats a bare background of the same size.
    const area = width * height * (node.id || node.text ? 1 : 4);
    if (area < bestArea) {
      best = index;
      bestArea = area;
    }
  });
  return best;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify(): void {
  for (const listener of listeners) listener();
}

export function dismissUiMomentNotice(): void {
  notice = null;
  notify();
}
