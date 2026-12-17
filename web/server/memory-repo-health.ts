import { readFile } from "node:fs/promises";
import { basename, isAbsolute, join, normalize } from "node:path";
import { renderMemoryCatalogView } from "./memory-catalog-view.js";
import { isLegacyTypeFolder, laterDate, localDate } from "./memory-repo-layout.js";
import { MEMORY_NOTE_CHAR_LIMIT, type MemoryCatalog, type MemoryLintIssue } from "./workstream-memory-types.js";

export const FOLDER_MIN_ENTRIES = 5;
export const FOLDER_MAX_ENTRIES = 25;
/** A note folder holds at least two notes; one is just a note. */
export const NOTE_FOLDER_MIN_ENTRIES = 2;
/** A paragraph or list item longer than this is hard to read and to edit; lint suggests breaking it up. */
export const LONG_PARAGRAPH_CHARS = 3_000;
/** Lint warns past ~12k tokens (4 characters per token) so the catalog stays under its ~16k-token target. */
export const CATALOG_WARN_CHARS = 48_000;
const CURRENT_STALE_DAYS = 30;
const PLAIN_PATH_MENTION = /(?<![\w./-])((?:[\w.-]+\/)+[\w.-]+\.md)(?![\w-])/g;
const MARKDOWN_LINK_TARGET = /\]\(([^)\s]+)\)/g;

/**
 * Lint checks only what program logic checks naturally (sizes, links, frontmatter shape, folder
 * counts and kinds, dates). Whether a description routes well or a note says the right thing is
 * left to the memory skill and the agent's own review (the user's rule, Dec 16, 2026).
 *
 * Repo-wide structure checks that complement per-note schema validation: duplicate names,
 * note sizes, folder sizes, kinds and READMEs, legacy folders, stale
 * `current` notes, broken links or stale path mentions, and catalog size. All are warnings;
 * `lintMemory` turns the non-advisory ones about what a commit changes into errors.
 */
export async function checkMemoryRepoHealth(catalog: MemoryCatalog): Promise<MemoryLintIssue[]> {
  const issues: MemoryLintIssue[] = [];
  const notePaths = new Set(catalog.entries.map((entry) => entry.path));
  const folderPaths = new Set(catalog.folders.map((folder) => folder.path));
  const noteFolderPaths = new Set(catalog.folders.filter((folder) => folder.kind === "note").map((f) => f.path));

  const byName = new Map<string, string[]>();
  for (const entry of catalog.entries)
    byName.set(basename(entry.path), [...(byName.get(basename(entry.path)) ?? []), entry.path]);
  for (const paths of byName.values()) {
    if (paths.length < 2) continue;
    for (const path of paths) {
      issues.push({
        severity: "warning",
        path,
        message: `File name is not unique (${paths.join(", ")}); rename one so moved notes stay findable by name.`,
      });
    }
  }

  const today = localDate();
  for (const entry of catalog.entries) {
    const confirmed = staleCurrentSince(entry, today);
    if (confirmed) {
      issues.push({
        severity: "warning",
        advisory: true,
        path: entry.path,
        message: `Current note last updated ${confirmed}; refresh it, confirm it with \`memory verify\`, or remove it if the state no longer applies.`,
      });
    }
    if ((entry.chars ?? 0) > MEMORY_NOTE_CHAR_LIMIT) {
      issues.push({
        severity: "warning",
        rule: "note-size",
        path: entry.path,
        message: `Note has ${entry.chars!.toLocaleString()} characters, over the ${MEMORY_NOTE_CHAR_LIMIT.toLocaleString()} limit; turn it into a note folder (memory skill: "When a note grows too big").`,
      });
    }
  }

  issues.push(...checkFolders(catalog));

  const root = catalog.repo.root;
  for (const entry of catalog.entries) {
    let content: string;
    try {
      content = await readFile(join(root, entry.path), "utf-8");
    } catch {
      continue;
    }
    for (const target of staleMemoryReferences(content, entry.folder, root, notePaths, folderPaths, noteFolderPaths)) {
      const folder = target.replace(/\.md$/, "");
      issues.push({
        severity: "warning",
        path: entry.path,
        relatedPaths: [target],
        message: noteFolderPaths.has(folder)
          ? `Reference to ${target}, which is now the note folder ${folder}/; point it at the folder or one of its notes.`
          : `Reference to missing memory note ${target}; point it at the note's current path.`,
      });
    }
    const long = longParagraphLines(content);
    if (long.length) {
      issues.push({
        severity: "warning",
        advisory: true,
        path: entry.path,
        message: `${long.length === 1 ? "A paragraph or list item" : `${long.length} paragraphs or list items`} over ${LONG_PARAGRAPH_CHARS.toLocaleString()} characters (line ${long.join(", ")}); break ${long.length === 1 ? "it" : "them"} up.`,
      });
    }
  }

  const overview = await renderMemoryCatalogView(catalog, { mode: "overview" }, { storeHandle: false });
  if (overview.text.length > CATALOG_WARN_CHARS) {
    issues.push({
      severity: "warning",
      message: `Catalog is ${overview.text.length.toLocaleString()} characters, past the ~${CATALOG_WARN_CHARS.toLocaleString()}-character warning; merge small folders, then group related folders (see the memory skill).`,
    });
  }
  return issues;
}

/**
 * Folder rules. Top-level folders are topic folders (or parent groups of them), holding 5-25
 * entries; a folder inside a topic folder is a note folder (README `kind: note`) holding 2-25.
 * A subfolder counts as one entry of its parent.
 */
function checkFolders(catalog: MemoryCatalog): MemoryLintIssue[] {
  const issues: MemoryLintIssue[] = [];
  const byPath = new Map(catalog.folders.map((folder) => [folder.path, folder]));
  const directNotes = (path: string) => catalog.entries.filter((entry) => entry.folder === path).length;
  for (const folder of catalog.folders) {
    if (isLegacyTypeFolder(folder.path)) {
      issues.push({
        severity: "warning",
        advisory: true,
        path: `${folder.path}/`,
        message:
          "Legacy type folder; move its notes into topic folders (see the curation procedure in the memory skill).",
      });
      continue;
    }
    const parent = folder.path.includes("/")
      ? byPath.get(folder.path.slice(0, folder.path.lastIndexOf("/")))
      : undefined;
    const isNoteFolder = folder.kind === "note";
    if (isNoteFolder && !parent) {
      issues.push({
        severity: "warning",
        path: `${folder.path}/`,
        message:
          "A note folder belongs inside a topic folder; move it there, or drop `kind: note` to make it a topic folder.",
      });
    }
    if (!isNoteFolder && parent && (parent.kind === "note" || directNotes(parent.path) > 0)) {
      issues.push({
        severity: "warning",
        path: `${folder.path}/`,
        message: "A folder inside a topic or note folder is a note folder: add `kind: note` to its README.",
      });
    }
    const entries = directNotes(folder.path) + folder.subfolders.length;
    const min = isNoteFolder ? NOTE_FOLDER_MIN_ENTRIES : FOLDER_MIN_ENTRIES;
    if (entries < min || entries > FOLDER_MAX_ENTRIES) {
      const fix =
        entries < min
          ? isNoteFolder
            ? "turn it back into one note"
            : "merge it into a related folder"
          : isNoteFolder
            ? "group its notes into nested note folders, or make it a topic folder"
            : "split it by subject";
      issues.push({
        severity: "warning",
        // New repos and new folders start small, so only an overfull folder blocks a commit.
        ...(entries < min ? { advisory: true } : {}),
        path: `${folder.path}/`,
        message: `${isNoteFolder ? "Note folder" : "Folder"} has ${entries} ${entries === 1 ? "entry" : "entries"}; keep ${min}-${FOLDER_MAX_ENTRIES} (${fix}).`,
      });
    }
    if (!folder.description) {
      issues.push({
        severity: "warning",
        path: `${folder.path}/`,
        message: isNoteFolder
          ? 'Note folder has no README.md description ("Read when/before/for ..." for the whole folder).'
          : 'Folder has no README.md description ("Read for <subject>: <main subtopics>").',
      });
    }
  }
  return issues;
}

/** 1-based numbers of lines longer than `LONG_PARAGRAPH_CHARS`, outside frontmatter and code fences. */
function longParagraphLines(content: string): number[] {
  const lines = content.split("\n");
  const long: number[] = [];
  let inFence = false;
  const frontmatterEnd = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  lines.forEach((line, index) => {
    if (index <= frontmatterEnd) return;
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (!inFence && [...line].length > LONG_PARAGRAPH_CHARS) long.push(index + 1);
  });
  return long;
}

/**
 * For a `current` note nobody has updated or verified in 30 days, the last date it was; otherwise
 * undefined. Lint flags such notes, and `memory read` asks their readers to verify them.
 */
export function staleCurrentSince(
  entry: { type?: string; updated: string; verified?: string },
  today = localDate(),
): string | undefined {
  const confirmed = laterDate(entry.updated, entry.verified ?? "");
  return entry.type === "current" && confirmed && daysBetween(confirmed, today) > CURRENT_STALE_DAYS
    ? confirmed
    : undefined;
}

/** Catalog size line for `memory lint`. */
export async function memoryHealthSummary(catalog: MemoryCatalog): Promise<string> {
  const overview = await renderMemoryCatalogView(catalog, { mode: "overview" }, { storeHandle: false });
  const topFolders = catalog.folders.filter((folder) => !folder.path.includes("/")).length;
  const tokens = Math.round(overview.text.length / 4);
  return `${catalog.entries.length} notes, ${topFolders} top-level folders, catalog ${overview.text.length.toLocaleString()} characters (~${tokens.toLocaleString()} tokens; target under ~16,000).`;
}

/**
 * Memory paths a note refers to that no longer exist: Markdown link targets resolving inside the
 * repo, absolute paths under the repo root, and plain repo-relative mentions whose first segment
 * is a memory folder. Project-repo `file:` links (relative) are not memory references.
 */
export function staleMemoryReferences(
  content: string,
  noteFolder: string,
  root: string,
  notePaths: ReadonlySet<string>,
  folderPaths: ReadonlySet<string>,
  noteFolderPaths: ReadonlySet<string> = new Set(),
): string[] {
  const missing = new Set<string>();
  const exists = (path: string) => notePaths.has(path) || path === "README.md" || path.endsWith("/README.md");
  const rootPrefix = `${root.replace(/\/+$/, "")}/`;

  const memoryFolders = new Set([...folderPaths].map((path) => path.split("/")[0]));
  const isMemoryPath = (path: string) => {
    const first = path.split("/")[0];
    return memoryFolders.has(first) || isLegacyTypeFolder(first);
  };

  for (const match of content.matchAll(MARKDOWN_LINK_TARGET)) {
    const target = stripLinkSuffix(match[1]);
    if (!target.endsWith(".md")) continue;
    let resolved: string | undefined;
    if (target.startsWith(`file:${rootPrefix}`)) resolved = target.slice(`file:${rootPrefix}`.length);
    else if (target.startsWith(rootPrefix)) resolved = target.slice(rootPrefix.length);
    else if (!target.startsWith("file:") && !target.includes(":") && !isAbsolute(target)) {
      // Note-relative first; repo-root-relative mentions are a common older style.
      const fromNote = normalize(join(noteFolder || ".", target));
      const fromRoot = normalize(target);
      if (exists(fromNote) || exists(fromRoot)) continue;
      if (!fromNote.startsWith("..") && (folderPaths.has(dirnameOf(fromNote)) || isMemoryPath(fromNote))) {
        resolved = fromNote;
      } else if (isMemoryPath(fromRoot)) resolved = fromRoot;
    }
    if (resolved && !exists(resolved)) missing.add(resolved);
  }

  // A plain mention is only treated as stale when a note with that file name exists elsewhere
  // (it was moved) or the note became a note folder; other paths, such as files inside
  // skills, are not memory references.
  const noteNames = new Set([...notePaths].map((path) => path.slice(path.lastIndexOf("/") + 1)));
  for (const match of content.matchAll(PLAIN_PATH_MENTION)) {
    const path = match[1];
    const name = path.slice(path.lastIndexOf("/") + 1);
    const grewIntoFolder = noteFolderPaths.has(path.slice(0, -".md".length));
    if (isMemoryPath(path) && !exists(path) && (noteNames.has(name) || grewIntoFolder)) missing.add(path);
  }
  for (const match of content.matchAll(new RegExp(`${escapeRegExp(rootPrefix)}([\\w./-]+\\.md)`, "g"))) {
    if (!exists(match[1])) missing.add(match[1]);
  }
  return [...missing].sort();
}

function dirnameOf(path: string): string {
  const index = path.lastIndexOf("/");
  return index === -1 ? "" : path.slice(0, index);
}

function stripLinkSuffix(target: string): string {
  return target.replace(/(\.md)(?::[\d:-]+|#.*)$/, "$1");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function daysBetween(from: string, to: string): number {
  return (Date.parse(`${to}T00:00:00`) - Date.parse(`${from}T00:00:00`)) / 86_400_000;
}
