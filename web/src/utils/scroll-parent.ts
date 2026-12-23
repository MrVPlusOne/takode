/** The nearest ancestor that scrolls vertically, or null for the window. */
export function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(node).overflowY)) return node;
  }
  return null;
}

/**
 * How much larger an element shows on screen than its own CSS pixels, which its scroll offset is
 * in: the app's zoom setting scales the whole page.
 */
export function screenScale(element: HTMLElement): number {
  return element.offsetHeight ? element.getBoundingClientRect().height / element.offsetHeight : 1;
}
