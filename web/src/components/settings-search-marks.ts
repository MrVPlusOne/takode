import { useCallback, useEffect, useRef, type RefObject } from "react";
import { normalizeForSearch } from "../../shared/search-utils.js";
import { noteUiScroll } from "../utils/ui-log-sink.js";

/** Name of the CSS highlight (`::highlight(settings-search)`) on every matched word. */
const HIGHLIGHT_NAME = "settings-search";
/** Marks the setting the page jumped to; styled in index.css. */
const FOUND_ATTRIBUTE = "data-settings-search-found";
/** Typing pauses this long before the page jumps, so it doesn't move with every letter. */
const JUMP_DELAY_MS = 200;
/** How long the found setting stays outlined once the search is cleared. */
const CLEARED_OUTLINE_MS = 4000;
/** The outline goes around a whole row up to this height; in a taller block, around the row of the matched words. */
const MAX_OUTLINE_HEIGHT_PX = 160;

/** One place in the page a search found: the element to show, and how well its words match (0 is best). */
interface SettingsMatch {
  element: HTMLElement;
  rank: number;
}

/**
 * Shows what a settings search found: marks the matched words, scrolls to the best match and
 * outlines it. Search has already hidden the rows that don't match, so this reads what is left on
 * the page, and new settings need nothing extra. A row found by a word it doesn't show (an alias)
 * is outlined as a whole. Clearing the search keeps the found setting in view. Returns a function
 * that goes to the next match, or the previous one.
 */
export function useSettingsSearchMarks(
  scrollRef: RefObject<HTMLElement | null>,
  query: string,
): (step: 1 | -1) => void {
  const matches = useRef<SettingsMatch[]>([]);
  const current = useRef<HTMLElement | null>(null);

  const show = useCallback(
    (element: HTMLElement | null) => {
      current.current?.removeAttribute(FOUND_ATTRIBUTE);
      current.current = element;
      if (!element) return;
      element.setAttribute(FOUND_ATTRIBUTE, "");
      scrollIntoViewIfNeeded(scrollRef.current, element);
    },
    [scrollRef],
  );

  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    const words = searchWords(query);
    if (words.length === 0) {
      highlightWords([], []);
      matches.current = [];
      // The rows that were hidden are back and pushed it away.
      if (current.current) scrollIntoViewIfNeeded(root, current.current);
      const timer = setTimeout(() => show(null), CLEARED_OUTLINE_MS);
      return () => clearTimeout(timer);
    }
    highlightWords(visibleSections(root), words);
    const timer = setTimeout(() => {
      matches.current = findSettingsMatches(root, query);
      const best = matches.current.reduce<SettingsMatch | null>(
        (found, match) => (found && found.rank <= match.rank ? found : match),
        null,
      );
      show(best?.element ?? null);
    }, JUMP_DELAY_MS);
    return () => clearTimeout(timer);
  }, [query, scrollRef, show]);

  useEffect(() => () => highlightWords([], []), []);

  return useCallback(
    (step) => {
      const elements = matches.current.map((match) => match.element);
      if (elements.length === 0) return;
      const at = current.current ? elements.indexOf(current.current) : -1;
      show(elements[(at + step + elements.length) % elements.length]!);
    },
    [show],
  );
}

/** The matches on the page, top to bottom, at most one per outlined place. */
export function findSettingsMatches(root: HTMLElement, query: string): SettingsMatch[] {
  const words = searchWords(query);
  const phrase = normalizeForSearch(query);
  const best = new Map<HTMLElement, number>();
  for (const section of visibleSections(root)) {
    const title = normalizeForSearch(section.querySelector("h2")?.textContent ?? "");
    if (words.every((word) => title.includes(word))) best.set(section, title.includes(phrase) ? 0 : 1);
    const filtered = rowsAreFiltered(section);
    for (const row of visibleRows(section)) {
      const found = textBlocks(row).flatMap((block) => {
        const text = normalizeForSearch(block.textContent ?? "");
        if (!words.every((word) => text.includes(word))) return [];
        const named = block.matches("h2, h3, h4, label, label *, button, button *");
        return [{ element: outlineTarget(block, row), rank: (text.includes(phrase) ? 0 : 1) + (named ? 0 : 2) }];
      });
      for (const { element, rank } of found) best.set(element, Math.min(rank, best.get(element) ?? rank));
      // Search kept this row for a word it doesn't show. The group's description (a paragraph) always stays.
      if (found.length === 0 && filtered && row.tagName !== "P") best.set(row, 4);
    }
    // Found by an alias of its own: nothing in it says the words.
    if (![...best.keys()].some((element) => section.contains(element))) best.set(section, 5);
  }
  return [...best].map(([element, rank]) => ({ element, rank }));
}

function searchWords(query: string): string[] {
  return normalizeForSearch(query).split(/\s+/).filter(Boolean);
}

function visibleSections(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>("[data-settings-section-id]")].filter((section) => !section.hidden);
}

/** The settings a group shows: each row or subsection of its body. */
function visibleRows(section: HTMLElement): HTMLElement[] {
  return ([...(section.lastElementChild?.children ?? [])] as HTMLElement[]).filter((row) => !row.hidden);
}

/** Search hides the rows of a group that don't match, unless only the group itself matched. */
function rowsAreFiltered(section: HTMLElement): boolean {
  return [...(section.lastElementChild?.children ?? [])].some((row) => (row as HTMLElement).hidden);
}

/** Elements with text of their own that the reader sees. Choices inside a closed dropdown don't count. */
function textBlocks(row: HTMLElement): HTMLElement[] {
  const blocks = new Set<HTMLElement>();
  for (const node of textNodes(row)) blocks.add(node.parentElement!);
  return [...blocks];
}

function textNodes(root: HTMLElement): Text[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) => {
    if (node instanceof HTMLElement) {
      return node.hidden || node.matches("select, script, style, .sr-only")
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_SKIP;
    }
    return node.nodeType === Node.TEXT_NODE && node.textContent?.trim()
      ? NodeFilter.FILTER_ACCEPT
      : NodeFilter.FILTER_SKIP;
  });
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  return nodes;
}

/** The largest block around the matched words that still points at one setting. */
function outlineTarget(block: HTMLElement, row: HTMLElement): HTMLElement {
  let target = block;
  while (target !== row && target.parentElement!.getBoundingClientRect().height <= MAX_OUTLINE_HEIGHT_PX) {
    target = target.parentElement!;
  }
  return target;
}

/** Marks every matched word in the groups, without touching their DOM. Older browsers only get the outline. */
function highlightWords(sections: HTMLElement[], words: string[]): void {
  if (typeof CSS === "undefined" || !("highlights" in CSS) || typeof Highlight === "undefined") return;
  const ranges = sections.flatMap(textNodes).flatMap((node) => {
    const text = node.data.toLowerCase();
    return words.flatMap((word) => {
      const found: Range[] = [];
      for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + word.length)) {
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + word.length);
        found.push(range);
      }
      return found;
    });
  });
  if (ranges.length > 0) CSS.highlights.set(HIGHLIGHT_NAME, new Highlight(...ranges));
  else CSS.highlights.delete(HIGHLIGHT_NAME);
}

/** Leaves the page alone when the whole element shows below the search bar already. */
function scrollIntoViewIfNeeded(root: HTMLElement | null, element: HTMLElement): void {
  if (!root) return;
  const view = root.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  const top = view.top + (parseFloat(getComputedStyle(element).scrollMarginTop) || 0);
  if (box.top >= top && box.bottom <= view.bottom) return;
  noteUiScroll(root, "settings-search-match");
  element.scrollIntoView({ block: "start" });
}
