/**
 * Scenic background fanfares for the two moments worth a show: a quest finishing and a change
 * landing. The completion card already names the quest, so the scene celebrates behind the
 * conversation (`SCENIC_REVEAL_EVENT`), with at most a small flourish at the card's edge. Nothing
 * plays when the setting is Off, with reduced motion, or where the browser cannot animate elements.
 */
import { useStore } from "../store.js";
import { completionSpot, inkSealSvg, playInkCelebration } from "./ink-celebration.js";
import { SCENIC_REVEAL_EVENT, type ScenicStyle, getScenicStyle, scenicMotionAllowed } from "./scenic-styles.js";

export type ScenicMoment = { kind: "quest-complete"; questId: string; title: string } | { kind: "landed" };

/** Plays the active style's fanfare for `moment`, starting from `anchor` (the card or badge). */
export function playScenicMoment(moment: ScenicMoment, anchor: Element | null): void {
  const style = getScenicStyle();
  if (!style || !scenicMotionAllowed() || typeof document.body.animate !== "function") return;
  const dark = useStore.getState().darkMode;
  if (moment.kind === "landed") {
    LANDINGS[style](centerOf(anchor), dark);
    return;
  }
  window.dispatchEvent(new Event(SCENIC_REVEAL_EVENT));
  if (style === "ink") return playInkCelebration(anchor, dark);

  // Rainy Window celebrates in the scene alone.
  if (style === "rain") return;

  // The label already sparkles. Keep the larger motif in a clear patch
  // along the card edge, or leave just the scene on a crowded screen.
  const at = completionSpot(anchor, 64, 52);
  if (!at) return;
  const layer = openLayer(3200);
  if (style === "pond") {
    blossom(layer, at);
  } else {
    starlight(layer, at, dark, 9);
  }
}

type Point = { x: number; y: number };

/** Two whorls of petals opening in succession beside a finished quest. */
function blossom(layer: HTMLElement, at: Point) {
  const head = add(layer, box(at, 36));
  for (let i = 0; i < 14; i++) {
    const petal = add(head, {
      width: "10px",
      height: "18px",
      left: "13px",
      top: "0",
      borderRadius: "95% 8% 95% 8%",
      background: "linear-gradient(30deg,#dda346,#fff9d9 75%)",
      border: "1px solid #a7712f80",
      transformOrigin: "50% 100%",
    });
    const angle = (i * 360) / 7 + (i >= 7 ? 26 : 0);
    const size = i >= 7 ? 0.68 : 1;
    petal.animate(
      [
        { transform: `rotate(${angle - 32}deg) scale(0)`, opacity: 0 },
        { transform: `rotate(${angle}deg) scale(${size})`, opacity: 1, offset: 0.32 },
        { transform: `rotate(${angle + 8}deg) scale(${size})`, opacity: 1, offset: 0.72 },
        { transform: `rotate(${angle + 16}deg) scale(${size}) translateY(-6px)`, opacity: 0 },
      ],
      { duration: 2400, delay: i * 38, easing: "ease-in-out", fill: "both" },
    );
  }
}

function starlight(layer: HTMLElement, at: Point, dark: boolean, count: number) {
  for (let i = 0; i < count; i++) {
    const angle = i * 2.4;
    const radius = 6 + i * 2;
    glint(layer, { x: at.x + Math.cos(angle) * radius, y: at.y + Math.sin(angle) * radius * 0.6 }, dark, i * 120);
  }
}

// ─── Landing ──────────────────────────────────────────────────────────────────

const LANDINGS: Record<ScenicStyle, (at: Point, dark: boolean) => void> = {
  starfall(at, dark) {
    starlight(openLayer(1900), at, dark, 6);
  },
  pond(at, dark) {
    const layer = openLayer(2200);
    for (let i = 0; i < 3; i++) ripple(layer, at, dark ? "#ffdc90" : "#287162", i * 260);
  },
  ink(at, dark) {
    const layer = openLayer(2600);
    const ink = dark ? "rgba(236,231,219,0.7)" : "rgba(31,30,28,0.7)";
    const drop = add(layer, { ...box(at, 10), borderRadius: "50%", background: ink });
    drop.animate(
      [
        { transform: "translateY(-40px) scale(0.6)", opacity: 0 },
        { transform: "translateY(0) scale(1)", opacity: 1, offset: 0.3 },
        { transform: "scale(1.6)", opacity: 0 },
      ],
      { duration: 700, easing: "ease-in", fill: "both" },
    );
    for (let index = 0; index < 2; index++) ripple(layer, at, ink, 220 + index * 240, 1.2);
    const seal = add(layer, { width: "26px", height: "26px", opacity: "0" });
    seal.innerHTML = inkSealSvg(["済"], 26, 26, dark);
    Object.assign(seal.style, { left: `${at.x + 22}px`, top: `${at.y - 13}px` });
    stamp(seal, 520, 1900);
  },
  rain(at, dark) {
    const layer = openLayer(2400);
    for (let index = 0; index < 3; index++)
      ripple(layer, at, dark ? "rgba(240,190,120,0.75)" : "rgba(150,110,70,0.5)", index * 280);
  },
};

// ─── Pieces ───────────────────────────────────────────────────────────────────

/** A four-point sparkle popping in place. */
function glint(layer: HTMLElement, at: Point, dark: boolean, delay: number): void {
  const piece = add(layer, { ...box(at, 18) });
  const color = dark ? "#ffe5ad" : "#a95a36";
  piece.innerHTML = `<svg viewBox="0 0 20 20" width="18" height="18"><path d="M10 0 Q10 10 20 10 Q10 10 10 20 Q10 10 0 10 Q10 10 10 0Z" fill="${color}"/></svg>`;
  piece.style.filter = `drop-shadow(0 0 4px ${dark ? "rgba(255,183,122,0.7)" : "rgba(255,220,150,0.9)"})`;
  piece.animate(
    [
      { transform: "scale(0) rotate(0deg)", opacity: 0 },
      { transform: "scale(1) rotate(45deg)", opacity: 1, offset: 0.4 },
      { transform: "scale(0) rotate(90deg)", opacity: 0 },
    ],
    { duration: 900, delay, easing: "ease-in-out", fill: "both" },
  );
}

/** A flattened ring spreading like a ripple on water. */
function ripple(layer: HTMLElement, at: Point, color: string, delay: number, thickness = 1.6): void {
  const ring = add(layer, {
    left: `${at.x - 20}px`,
    top: `${at.y - 8}px`,
    width: "40px",
    height: "16px",
    borderRadius: "50%",
    border: `${thickness}px solid ${color}`,
  });
  ring.animate(
    [
      { transform: "scale(0.3)", opacity: 0 },
      { transform: "scale(1)", opacity: 1, offset: 0.2 },
      { transform: "scale(4.5)", opacity: 0 },
    ],
    { duration: 1400, delay, easing: "ease-out", fill: "both" },
  );
}

function stamp(seal: HTMLElement, delay: number, hold = 2200): void {
  seal.animate(
    [
      { transform: "scale(1.8) rotate(-14deg)", opacity: 0 },
      { transform: "scale(0.92) rotate(-6deg)", opacity: 0.95, offset: 0.12 },
      { transform: "scale(1) rotate(-6deg)", opacity: 0.92, offset: 0.18 },
      { transform: "scale(1) rotate(-6deg)", opacity: 0.92, offset: 0.85 },
      { transform: "scale(1) rotate(-6deg)", opacity: 0 },
    ],
    { duration: hold, delay, easing: "ease-out", fill: "both" },
  );
}

// ─── Layer helpers ────────────────────────────────────────────────────────────

/** A full-screen layer above everything, removed after `life` milliseconds. */
function openLayer(life: number): HTMLElement {
  const layer = document.createElement("div");
  layer.setAttribute("aria-hidden", "true");
  layer.dataset.scenicMoment = "true";
  Object.assign(layer.style, {
    position: "fixed",
    inset: "0",
    zIndex: "1400",
    pointerEvents: "none",
    overflow: "hidden",
  });
  document.body.appendChild(layer);
  window.setTimeout(() => layer.remove(), life);
  return layer;
}

function add(parent: HTMLElement, style: Partial<CSSStyleDeclaration>): HTMLElement {
  const element = document.createElement("div");
  element.style.position = "absolute";
  Object.assign(element.style, style);
  parent.appendChild(element);
  return element;
}

function box(at: Point, size: number): Partial<CSSStyleDeclaration> {
  return { left: `${at.x - size / 2}px`, top: `${at.y - size / 2}px`, width: `${size}px`, height: `${size}px` };
}

function centerOf(anchor: Element | null): Point {
  if (anchor instanceof HTMLElement && anchor.offsetWidth > 0) {
    const rect = anchor.getBoundingClientRect();
    return { x: rect.left + Math.min(rect.width / 2, 60), y: rect.top + rect.height / 2 };
  }
  return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
}
