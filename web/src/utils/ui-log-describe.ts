import { UI_LOG_CONTROL_PATTERN, UI_LOG_ID_PATTERN, type UiBox, type UiControl } from "../../shared/ui-log.js";

/**
 * Names what the user touched for the UI log without any text: the nearest `data-testid` up the
 * tree, plus the IDs the page puts in `data-*` attributes around it. Visible text, `aria-label` and
 * `title` are never read here; anything that doesn't match the ID patterns is left out.
 *
 * Lists and menus that matter describe themselves so the log knows what they offered:
 * `data-ui-list="<name>"` on the list and `data-ui-item="<id>"` (optionally `data-ui-kind`) on each item.
 */
export const UI_LIST_ATTRIBUTE = "data-ui-list";
export const UI_ITEM_ATTRIBUTE = "data-ui-item";
export const UI_KIND_ATTRIBUTE = "data-ui-kind";
/** Elements the UI log leaves out of snapshots (its own indicator and overlay). */
export const UI_LOG_IGNORE_ATTRIBUTE = "data-ui-log-ignore";

const REFERENCES = [
  ["session", "data-session-id"],
  ["thread", "data-thread-key"],
  ["message", "data-message-id"],
  ["quest", "data-quest-id"],
  ["notification", "data-notification-id"],
  ["todo", "data-todo-id"],
] as const;

/** The control an event target belongs to, or null for targets outside the page's elements. */
export function describeControl(target: EventTarget | null): UiControl | null {
  const element = elementOf(target);
  if (!element) return null;
  return { id: controlName(element), ...describeReferences(element) };
}

/** The IDs around an element: thread, message, list item and the like. */
export function describeReferences(element: Element): Omit<UiControl, "id"> {
  const refs: Omit<UiControl, "id"> = {};
  for (const [key, attribute] of REFERENCES) {
    const value = element.closest(`[${attribute}]`)?.getAttribute(attribute);
    if (value && UI_LOG_ID_PATTERN.test(value)) refs[key] = value;
  }
  const item = element.closest(`[${UI_ITEM_ATTRIBUTE}]`);
  const list = (item ?? element).closest(`[${UI_LIST_ATTRIBUTE}]`);
  const listName = list?.getAttribute(UI_LIST_ATTRIBUTE);
  if (list && listName && UI_LOG_CONTROL_PATTERN.test(listName)) {
    refs.list = listName;
    const itemId = item?.getAttribute(UI_ITEM_ATTRIBUTE);
    if (item && itemId && UI_LOG_ID_PATTERN.test(itemId)) refs.item = itemId;
    if (item) {
      const index = listItems(list).indexOf(item);
      if (index >= 0) refs.index = index;
    }
  }
  return refs;
}

/** The items of a list that describes itself, in order (not those of lists nested in it). */
export function listItems(list: Element): Element[] {
  return Array.from(list.querySelectorAll(`[${UI_ITEM_ATTRIBUTE}]`)).filter(
    (item) => item.closest(`[${UI_LIST_ATTRIBUTE}]`) === list,
  );
}

/** The nearest valid `data-testid`, else the tag of the nearest button, link or the element itself. */
export function controlName(element: Element): string {
  for (let node = element.closest("[data-testid]"); node; node = node.parentElement?.closest("[data-testid]") ?? null) {
    const testId = node.getAttribute("data-testid");
    if (testId && UI_LOG_CONTROL_PATTERN.test(testId)) return testId;
  }
  const control = element.closest("button, a, input, textarea, select, [role]") ?? element;
  const tag = control.tagName.toLowerCase();
  return UI_LOG_CONTROL_PATTERN.test(tag) ? tag : "element";
}

/** The element a control is named after, for its box. */
export function namedElement(target: EventTarget | null): Element | null {
  const element = elementOf(target);
  return element?.closest("[data-testid]") ?? element;
}

export function boxOf(element: Element): UiBox {
  const rect = element.getBoundingClientRect();
  return [Math.round(rect.left), Math.round(rect.top), Math.round(rect.width), Math.round(rect.height)];
}

/** Whether two controls are the same one, by name and surrounding IDs. */
export function sameControl(a: UiControl | null | undefined, b: UiControl | null | undefined): boolean {
  if (!a || !b) return a === b;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof UiControl>;
  for (const key of keys) if (a[key] !== b[key]) return false;
  return true;
}

export function elementOf(target: EventTarget | null): Element | null {
  if (!target || typeof Node === "undefined" || !(target instanceof Node)) return null;
  return target instanceof Element ? target : target.parentElement;
}
