/**
 * Voice text changes shown as a change rather than a jump: when voice input puts text into a text
 * box (the raw transcript of Show raw transcript first, the cleaned text replacing it, or any
 * dictated or appended result), only what changed moves. Unchanged text stays still; removed text
 * fades out, then closes up in the same move that opens the room for new text, so the text around
 * them slides once, straight to its new place; then the new text fades in where it now stands
 * (Dec 19, 2026: replacing the whole text made it all blink even when almost nothing changed).
 * Text grows only while it is invisible, so nothing visibly zooms.
 *
 * While a raw transcript waits for its cleanup, the box's text is dimmed with a bright band
 * sweeping across it (`data-voice-raw` in voice-text.css, a repainted background clipped to the text).
 * The band stops as a change starts. Unchanged text brightens or dims during a change by colour
 * alone, which the user found fine: the old flash made text vanish and reappear.
 *
 * A text box draws its text as one piece, so for the half second of the change the text is drawn
 * by a copy laid behind the box, with the box's own text transparent; its caret and selection still
 * show on top. Only colours and font sizes animate: no opacity or transform, which give elements
 * compositing layers of their own, and on an iPhone (Dec 19, 2026) the message box and then the
 * sessions panel lost their backgrounds after an opacity fade on the text box. The copy sits behind
 * the box so it never overlaps a scrolling box from above, which would give it a layer too.
 */
import { keepGrowingFieldInView } from "../utils/keep-typing-in-view.js";
import * as Diff from "diff";
import "./voice-text.css";
import { copyTextStyle, offsetIn } from "../scenic/typing-feel.js";
import { TRANSCRIPTION_TAG } from "../../shared/transcription-tag.js";

/** One run of the change from the text before a voice change to the text after it. */
export interface VoiceTextChange {
  kind: "same" | "removed" | "added";
  text: string;
}

const CJK = "\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}";
/**
 * The units text changes by: each Chinese or Japanese character on its own, and runs of other
 * letters and digits as whole words, so English changes word by word instead of in scattered
 * letters; spaces and punctuation are units of their own.
 */
const TOKEN = new RegExp(`[${CJK}]|(?:(?![${CJK}])[\\p{L}\\p{N}\\p{M}_'’])+|\\s+|[\\s\\S]`, "gu");
/** Past this many units, or this much diff work, the text simply changes without a show. */
const MAX_TOKENS = 8000;
const DIFF_TIMEOUT_MS = 50;

/**
 * The three steps of a change, in milliseconds: fade out, close up and open room, fade in. Half a
 * second in all, the user's choice.
 */
export const VOICE_TEXT_FADE_OUT_MS = 150;
export const VOICE_TEXT_MOVE_MS = 150;
export const VOICE_TEXT_FADE_IN_MS = 200;

/** The runs that turn `before` into `after`, or null when the texts are too long to compare quickly. */
export function voiceTextChanges(before: string, after: string): VoiceTextChange[] | null {
  const oldTokens = before.match(TOKEN) ?? [];
  const newTokens = after.match(TOKEN) ?? [];
  if (oldTokens.length + newTokens.length > MAX_TOKENS) return null;
  const diff = Diff.diffArrays(oldTokens, newTokens, { timeout: DIFF_TIMEOUT_MS });
  if (!diff) return null;
  const changes: VoiceTextChange[] = [];
  // Removed and added text gather until unchanged text ends them. A space or punctuation mark left
  // unchanged between two changes joins them, so "so ship et" becomes "Ship it" as one change
  // rather than three changes split by kept spaces.
  let removed = "";
  let added = "";
  let gap = "";
  const flush = () => {
    if (removed) changes.push({ kind: "removed", text: removed });
    if (added) changes.push({ kind: "added", text: added });
    if (gap) changes.push({ kind: "same", text: gap });
    removed = added = gap = "";
  };
  for (const part of diff) {
    const text = part.value.join("");
    if (!text) continue;
    if (part.added || part.removed) {
      removed += gap;
      added += gap;
      gap = "";
      if (part.added) added += text;
      else removed += text;
      continue;
    }
    if ((removed || added) && !gap && SEPARATOR.test(text)) {
      gap = text;
      continue;
    }
    flush();
    const last = changes.at(-1);
    if (last?.kind === "same") last.text += text;
    else changes.push({ kind: "same", text });
  }
  flush();
  return changes;
}

/** Unchanged text short and plain enough to belong to the changes on both sides of it. */
const SEPARATOR = /^[\s\p{P}]{1,2}$/u;

/** Marks a box whose text a copy behind it draws; voice-text.css makes the box's own text transparent. */
export const VOICE_SWAP_ATTRIBUTE = "data-voice-swap";
/** Marks a box holding a raw transcript that its cleanup will replace; voice-text.css dims its text. */
export const VOICE_RAW_ATTRIBUTE = "data-voice-raw";
const running = new WeakMap<HTMLElement, () => void>();

/**
 * Shows `box` changing from `before` to `after`. Call it just before the box gets `after`, in the
 * same task, so the copy is in place before the new text is drawn. The box's value is never held
 * back: it holds `after` at once and the show is drawing only. `dimmedAfter` says whether the box
 * will be dimmed as a raw transcript once it holds `after` (its caller renders `data-voice-raw`);
 * whether it is dimmed now is read from the box. Typing in the box ends the show at once. On a
 * phone, a box growing with the text stays in view with its buttons. Shows nothing where the box is
 * hidden, motion is reduced or the browser cannot animate.
 */
export function showVoiceTextChange(box: HTMLElement | null, before: string, after: string, dimmedAfter = false): void {
  if (!box || before === after) return;
  keepGrowingFieldInView(box);
  running.get(box)?.();
  if (!box.isConnected || typeof box.animate !== "function") return;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const style = getComputedStyle(box);
  if (style.visibility === "hidden" || style.opacity === "0" || style.display === "none") return;
  // Read now: the computed style is live, and the box's own text turns transparent below.
  const { color, caretColor, fontSize, position, backgroundColor, borderRadius } = style;
  // A box drawing its text transparent already (the composer while recording) has its own copy.
  if (isTransparent(color)) return;
  const host = box.offsetParent instanceof HTMLElement ? box.offsetParent : box.parentElement;
  const changes = voiceTextChanges(before, after);
  if (!host || !changes) return;
  const [full, dim] = [false, true].map((dimmed) => colourOf(box, dimmed));
  const from = box.hasAttribute(VOICE_RAW_ATTRIBUTE) ? dim! : full!;
  const to = dimmedAfter ? dim! : full!;

  const copy = document.createElement("div");
  copy.setAttribute("aria-hidden", "true");
  copy.dataset.testid = "voice-text-swap";
  copyTextStyle(box, copy);
  Object.assign(copy.style, {
    position: "absolute",
    margin: "0",
    overflow: "hidden",
    pointerEvents: "none",
    color: from,
    backgroundColor,
    borderColor: "transparent",
    borderRadius,
  });
  // The Markdown box draws a closing transcription tag muted, so the copy does too.
  const muted = box.hasAttribute("data-rich-text-box") && after.endsWith(`\n${TRANSCRIPTION_TAG}`);
  const mutedColor = style.getPropertyValue("--color-cc-muted").trim() || color;
  // Each run's colour before and after the change: the tag keeps its own, the rest dims or not.
  const colours = new Map<HTMLSpanElement, { from: string; to: string }>();
  const spans = withTrailingTag(changes, muted).map((change) => {
    const span = document.createElement("span");
    span.textContent = change.text;
    span.dataset.voiceChange = change.kind;
    colours.set(span, change.tag ? { from: mutedColor, to: mutedColor } : { from, to });
    if (change.kind === "same") span.style.color = colours.get(span)!.from;
    // A shrinking span must not change its line's height, or the unchanged lines around it would move.
    else span.style.lineHeight = "0";
    if (change.kind === "added") {
      span.style.fontSize = "0px";
      span.style.color = "transparent";
    }
    return span;
  });
  copy.append(...spans);
  // The box keeps its caret and selection on top: a positioned box paints after the copy before it.
  const restore = {
    position: box.style.position,
    caretColor: box.style.caretColor,
    backgroundColor: box.style.backgroundColor,
  };
  if (!position || position === "static") box.style.position = "relative";
  box.style.caretColor = caretColor;
  box.style.backgroundColor = "transparent";
  box.setAttribute(VOICE_SWAP_ATTRIBUTE, "");
  box.before(copy);

  let frame = 0;
  const follow = () => {
    // The box grows or scrolls as its new text lands; the copy keeps its place, size and scroll.
    copyTextStyle(box, copy);
    const at = offsetIn(box, host);
    copy.style.left = `${at.x}px`;
    copy.style.top = `${at.y}px`;
    copy.style.height = getComputedStyle(box).height;
    copy.scrollTop = box.scrollTop;
    frame = requestAnimationFrame(follow);
  };
  follow();

  // Without removed text there is nothing to fade out first.
  const fadeOut = changes.some((change) => change.kind === "removed") ? VOICE_TEXT_FADE_OUT_MS : 0;
  // Removed text closes up and new text opens in one move, with the same timing and easing, so a
  // replaced word goes straight from the old text's width to the new text's: their widths add up
  // to a steady blend of the two. Closing up first and opening after pulled the text after the
  // word left, then pushed it back right (Dec 19, 2026).
  const move = (span: HTMLElement, start: string, end: string) =>
    span.animate([{ fontSize: start }, { fontSize: end }], {
      delay: fadeOut,
      duration: VOICE_TEXT_MOVE_MS,
      easing: "ease-in-out",
      fill: "both",
    });
  const fade = (span: HTMLElement, start: string, end: string, delay: number, duration: number) =>
    span.animate([{ color: start }, { color: end }], { delay, duration, easing: "ease-in-out", fill: "both" });
  const total = fadeOut + VOICE_TEXT_MOVE_MS + VOICE_TEXT_FADE_IN_MS;
  const animations = spans.flatMap((span) => {
    const shown = colours.get(span)!;
    if (span.dataset.voiceChange === "removed")
      return [fade(span, shown.from, "transparent", 0, fadeOut), move(span, fontSize, "0px")];
    if (span.dataset.voiceChange === "added")
      return [
        move(span, "0px", fontSize),
        fade(span, "transparent", shown.to, fadeOut + VOICE_TEXT_MOVE_MS, VOICE_TEXT_FADE_IN_MS),
      ];
    // Unchanged text brightens or dims over the whole change when the raw transcript's dim comes or goes.
    return shown.from === shown.to ? [] : [fade(span, shown.from, shown.to, 0, total)];
  });

  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    running.delete(box);
    cancelAnimationFrame(frame);
    box.removeEventListener("input", finish);
    for (const animation of animations) animation.cancel();
    copy.remove();
    // The box's text comes back at once: a colour transition of its own would fade it in again.
    const transition = box.style.transition;
    box.style.transition = "none";
    box.removeAttribute(VOICE_SWAP_ATTRIBUTE);
    Object.assign(box.style, restore);
    void getComputedStyle(box).color;
    box.style.transition = transition;
  };
  running.set(box, finish);
  box.addEventListener("input", finish);
  void Promise.all(animations.map((animation) => animation.finished)).then(finish, finish);
}

/** `changes` with a closing transcription tag split into a run of its own, marked, when `tagged`. */
function withTrailingTag(changes: VoiceTextChange[], tagged: boolean): (VoiceTextChange & { tag?: true })[] {
  const at = changes.findLastIndex((change) => change.kind !== "removed");
  const last = changes[at];
  if (!tagged || !last?.text.endsWith(TRANSCRIPTION_TAG)) return changes;
  const rest = last.text.slice(0, -TRANSCRIPTION_TAG.length);
  return [
    ...changes.slice(0, at),
    ...(rest ? [{ kind: last.kind, text: rest }] : []),
    { kind: last.kind, text: TRANSCRIPTION_TAG, tag: true as const },
    ...changes.slice(at + 1),
  ];
}

/** The colour `box` draws its text in, with or without the raw transcript's dim. */
function colourOf(box: HTMLElement, dimmed: boolean): string {
  const had = box.hasAttribute(VOICE_RAW_ATTRIBUTE);
  box.toggleAttribute(VOICE_RAW_ATTRIBUTE, dimmed);
  const colour = getComputedStyle(box).color;
  box.toggleAttribute(VOICE_RAW_ATTRIBUTE, had);
  return colour;
}

function isTransparent(colour: string): boolean {
  return colour === "transparent" || /^rgba\(.*,\s*0\)$/.test(colour);
}
