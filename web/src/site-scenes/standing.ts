/** Which paintings of the landing page's backdrop are in view, from where each part of the page begins. */

/** A stretch of the page with one painting. */
export interface Span<Layer> {
  layer: Layer;
  parts: HTMLElement[];
}

export interface Standing {
  /** Some of it can be seen. */
  seen: boolean;
  /** It covers the window from its top edge down, so nothing of the one before shows. */
  whole: boolean;
  /** Close enough to load, or far enough to give back what it holds. In between, it stays as it is. */
  near: boolean;
  far: boolean;
}

/** How tall the mist between two paintings is, in a window this tall. */
export function edgeAt(height: number): number {
  return Math.round(height * 0.8);
}

/** `edges` are the parts' upper edges in the window, from top to bottom; the first painting is under all others. */
export function standing(edges: readonly number[], height: number, zone: number): Standing[] {
  return edges.map((edge, index) => {
    const next = edges[index + 1] ?? Number.POSITIVE_INFINITY;
    const whole = index === 0 || edge <= -zone / 2;
    const covered = next <= -zone / 2;
    const below = index === 0 ? Number.NEGATIVE_INFINITY : edge - zone / 2 - height;
    const above = -zone / 2 - next;
    const away = Math.max(below, above);
    return { seen: !covered && below < 0, whole, near: away < height, far: away > height * 2 };
  });
}
