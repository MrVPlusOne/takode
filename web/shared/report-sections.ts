import { markdownToPlainText, stripInlineMarkdown } from "./markdown-plain-text.js";
import { shortArtifactId } from "./artifact-library.js";
import { markdownWithVisualFallbacks } from "./visual-block.js";

/**
 * A report's sections, read from its Markdown: what the folded report card lists, what a section
 * link (`artifact:<id>#<heading>`) finds, and how long the report takes to read. Headings inside
 * fenced blocks (code, visuals) are not sections.
 */

interface Heading {
  depth: number;
  title: string;
  /** Line index of the heading. */
  line: number;
}

/** Titles of the report's top-level (`##`) sections, in order. */
export function reportSections(markdown: string): string[] {
  return headings(markdown)
    .filter((heading) => heading.depth === 2)
    .map((heading) => heading.title);
}

const LISTED_SECTION_LINKS = 10;

/**
 * What the commands that put a report in front of the user print after it: its sections as links to
 * paste. Agents often left the links out of the short version when they had to build them.
 */
export function reportSectionLinksNotice(artifactId: string, sections: readonly string[]): string {
  const ask = "Beside it, post a short version the user can act on without opening the report.";
  if (sections.length === 0) return ask;
  const more = sections.length - LISTED_SECTION_LINKS;
  return [
    `${ask} In every point of it, and of a question's context, link the section it rests on:`,
    ...sections.slice(0, LISTED_SECTION_LINKS).map((title) => `  ${formatSectionLink(artifactId, title)}`),
    ...(more > 0 ? [`  ...and ${more} more section${more === 1 ? "" : "s"}, linked the same way.`] : []),
  ].join("\n");
}

/** `[heading](<artifact:<id>#heading>)`, escaped so that no character of the heading ends the link or starts code or math. */
function formatSectionLink(artifactId: string, title: string): string {
  const label = title.replace(/[\\[\]`$*_~<]/g, (char) => `\\${char}`);
  const target = title.replace(/[%`$<>\\|]/g, (char) => encodeURIComponent(char));
  return `[${label}](<artifact:${shortArtifactId(artifactId)}#${target}>)`;
}

/**
 * Whether a heading's text names the section a link asks for. Case, spacing, inline Markdown and a
 * leading number ("3. ", "3、") are ignored, so a link written from the heading as the reader sees it
 * still finds it.
 */
export function headingMatchesSection(headingText: string, section: string): boolean {
  const wanted = normalizeSection(section);
  return wanted !== "" && normalizeSection(headingText) === wanted;
}

/**
 * The section a link names, for a preview that shows it without leaving the reader's place: its
 * heading title and its Markdown up to the next heading of the same or a higher level (so with its
 * subsections), visuals replaced by their text. Null when no heading matches.
 */
export function sectionMarkdown(markdown: string, section: string): { title: string; markdown: string } | null {
  const all = headings(markdown);
  const index = all.findIndex((heading) => headingMatchesSection(heading.title, section));
  if (index < 0) return null;
  const heading = all[index]!;
  const next = all.slice(index + 1).find((later) => later.depth <= heading.depth);
  const body = markdown
    .split("\n")
    .slice(heading.line + 1, next?.line)
    .join("\n");
  return { title: heading.title, markdown: markdownWithVisualFallbacks(body).trim() };
}

/**
 * About how many minutes the report's text takes to read, at least 1: Chinese, Japanese and Korean
 * characters at 400 a minute and other words at 230. Code and visuals are left out.
 */
export function readingMinutes(markdown: string): number {
  const text = markdownToPlainText(withoutFencedBlocks(markdown)).replace(/<[^>]+>/g, " ");
  const cjk = text.match(CJK_CHARACTER) ?? [];
  const words = text.replace(CJK_CHARACTER, " ").match(/[\p{L}\p{N}]+/gu) ?? [];
  return Math.max(1, Math.round(cjk.length / 400 + words.length / 230));
}

const CJK_CHARACTER = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/g;

function headings(markdown: string): Heading[] {
  const result: Heading[] = [];
  let fence: string | null = null;
  markdown.split("\n").forEach((line, index) => {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker && (fence === null || marker.startsWith(fence))) {
      fence = fence === null ? marker : null;
      return;
    }
    if (fence !== null) return;
    const match = /^\s{0,3}(#{1,6})[ \t]+(.+?)[ \t#]*$/.exec(line);
    if (match) result.push({ depth: match[1]!.length, title: stripInlineMarkdown(match[2]!).trim(), line: index });
  });
  return result;
}

function withoutFencedBlocks(markdown: string): string {
  return markdown.replace(/^\s{0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\s{0,3}\1[^\n]*$/gm, "");
}

function normalizeSection(text: string): string {
  return stripInlineMarkdown(text)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/^\s*\d+\s*[.)、]\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
}
