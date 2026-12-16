import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import {
  LEGACY_TYPE_FOLDERS,
  MEMORY_NOTE_TYPES,
  type MemoryCatalogEntry,
  type MemoryFolderInfo,
  type MemoryNoteType,
} from "./workstream-memory-types.js";

const FOLDER_README = "README.md";
const HELPFUL_MARKS_FILE = "takode-memory-helpful.json";
const VERIFIED_MARKS_FILE = "takode-memory-verified.json";

/** Markdown files of a memory repo: notes, plus the per-folder README descriptors. */
export interface MemoryRepoFiles {
  notePaths: string[];
  readmePaths: string[];
}

/**
 * List every note and folder README under the repo, skipping dot-directories such as `.git`.
 * A `README.md` describes its folder and is never a note; root-level Markdown other than a
 * README is listed as a (misplaced) note so lint can flag it.
 */
export async function listMemoryRepoFiles(root: string): Promise<MemoryRepoFiles> {
  const files: MemoryRepoFiles = { notePaths: [], readmePaths: [] };
  await collectMarkdown(root, root, files);
  files.notePaths.sort();
  files.readmePaths.sort();
  return files;
}

export function isFolderReadme(repoRelativePath: string): boolean {
  return repoRelativePath === FOLDER_README || repoRelativePath.endsWith(`/${FOLDER_README}`);
}

export function isLegacyTypeFolder(folder: string): folder is keyof typeof LEGACY_TYPE_FOLDERS {
  return Object.hasOwn(LEGACY_TYPE_FOLDERS, folder);
}

/** An explicit valid `type:` wins; otherwise a note directly in a legacy type folder takes that folder's type. */
export function resolveNoteType(repoRelativePath: string, explicitType: string): MemoryNoteType | undefined {
  if (MEMORY_NOTE_TYPES.includes(explicitType as MemoryNoteType)) return explicitType as MemoryNoteType;
  if (explicitType) return undefined;
  const topFolder = repoRelativePath.split("/")[0];
  return isLegacyTypeFolder(topFolder) ? LEGACY_TYPE_FOLDERS[topFolder] : undefined;
}

export function noteFolder(repoRelativePath: string): string {
  const index = repoRelativePath.lastIndexOf("/");
  return index === -1 ? "" : repoRelativePath.slice(0, index);
}

export function topLevelFolder(repoRelativePath: string): string {
  return repoRelativePath.includes("/") ? repoRelativePath.split("/")[0] : "";
}

/** Local calendar date as YYYY-MM-DD, the format of `updated:` and helpful marks. */
export function localDate(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Last commit date per path, from one `git log` pass. Only used as the fallback for notes
 * that have no `updated:` yet (repos from before topic folders).
 */
export async function readGitLastCommitDates(root: string, signal?: AbortSignal): Promise<Map<string, string>> {
  const dates = new Map<string, string>();
  let stdout: string;
  try {
    // Bound on use, not at import: modules that only need the layout helpers load without child_process.
    ({ stdout } = await promisify(execFile)(
      "git",
      ["--no-optional-locks", "-C", root, "log", "--format=@%ct", "--name-only", "--no-renames"],
      { maxBuffer: 20 * 1024 * 1024, signal },
    ));
  } catch (error) {
    if (signal?.aborted) throw error;
    return dates; // No commits yet, or not a Git repo: notes simply have no fallback date.
  }
  let date = "";
  for (const line of String(stdout).split("\n")) {
    if (line.startsWith("@")) {
      date = localDate(new Date(Number(line.slice(1)) * 1000));
    } else if (line.trim() && date && !dates.has(line.trim())) {
      dates.set(line.trim(), date);
    }
  }
  return dates;
}

/** Latest helpful-mark date per note path. Stored locally under `.git`; never committed. */
export function readHelpfulMarks(root: string): Promise<Record<string, string>> {
  return readDateMarks(join(root, ".git", HELPFUL_MARKS_FILE));
}

export function writeHelpfulMarks(root: string, marks: Record<string, string>): Promise<void> {
  return writeDateMarks(join(root, ".git", HELPFUL_MARKS_FILE), marks);
}

/** Latest `memory verify` date per note path, kept beside the helpful marks. */
export function readVerifiedMarks(root: string): Promise<Record<string, string>> {
  return readDateMarks(join(root, ".git", VERIFIED_MARKS_FILE));
}

export function writeVerifiedMarks(root: string, marks: Record<string, string>): Promise<void> {
  return writeDateMarks(join(root, ".git", VERIFIED_MARKS_FILE), marks);
}

/**
 * Apply `change` to both per-note mark files (helpful and verified), writing only the files it
 * changed. `memory mv` uses it to follow moved notes and `memory rm` to drop removed ones.
 */
export async function updateNoteMarks(root: string, change: (marks: Record<string, string>) => boolean): Promise<void> {
  for (const file of [HELPFUL_MARKS_FILE, VERIFIED_MARKS_FILE]) {
    const path = join(root, ".git", file);
    const marks = await readDateMarks(path);
    if (change(marks)) await writeDateMarks(path, marks);
  }
}

/**
 * Set a top-level scalar frontmatter field, replacing an existing line or inserting it after
 * `description:`. Content without frontmatter is returned unchanged.
 */
export function setFrontmatterField(content: string, key: string, value: string): string {
  const lines = content.split("\n");
  if (lines[0]?.replace(/\r$/, "") !== "---") return content;
  const end = lines.findIndex((line, index) => index > 0 && line.replace(/\r$/, "") === "---");
  if (end < 0) return content;
  const existing = lines.findIndex((line, index) => index > 0 && index < end && line.startsWith(`${key}:`));
  if (existing >= 0) {
    lines[existing] = `${key}: ${value}`;
    return lines.join("\n");
  }
  const description = lines.findIndex((line, index) => index > 0 && index < end && line.startsWith("description:"));
  lines.splice(description >= 0 ? description + 1 : 1, 0, `${key}: ${value}`);
  return lines.join("\n");
}

/** Later of two YYYY-MM-DD dates ("" sorts first). */
export function laterDate(a: string, b: string): string {
  return a > b ? a : b;
}

/**
 * Folder summaries for every folder that holds notes or a README. A folder's version covers
 * exactly what its catalog lines show, so a dedupe handle reprints a line when it changes.
 */
export function buildMemoryFolderInfos(
  entries: MemoryCatalogEntry[],
  readmes: Map<string, { description: string; kind?: "note" }>,
): MemoryFolderInfo[] {
  const folders = new Set<string>();
  const addWithAncestors = (folder: string) => {
    const parts = folder.split("/");
    for (let index = 1; index <= parts.length; index++) folders.add(parts.slice(0, index).join("/"));
  };
  for (const entry of entries) if (entry.folder) addWithAncestors(entry.folder);
  for (const folder of readmes.keys()) if (folder) addWithAncestors(folder);

  return [...folders].sort().map((path) => {
    const prefix = `${path}/`;
    const inside = entries.filter((entry) => entry.path.startsWith(prefix));
    const noteCount = inside.length;
    const chars = inside.reduce((sum, entry) => sum + (entry.chars ?? 0), 0);
    const subfolders = [...folders].filter(
      (other) => other.startsWith(prefix) && !other.slice(prefix.length).includes("/"),
    );
    const readme = readmes.get(path);
    const description = readme?.description ?? "";
    const kind = readme?.kind;
    const version = createHash("sha256")
      .update(JSON.stringify([description, noteCount, subfolders, kind ?? "", kind ? sizeLabel(chars) : ""]))
      .digest("hex")
      .slice(0, 16);
    return { path, description, noteCount, subfolders, ...(kind ? { kind } : {}), chars, version };
  });
}

/**
 * The outermost note folder holding `path` (a note or folder path), or undefined when none does.
 * Notes inside a note folder belong to it, including notes in note folders nested in it.
 */
export function enclosingNoteFolder(path: string, folders: readonly MemoryFolderInfo[]): MemoryFolderInfo | undefined {
  const byPath = new Map(folders.map((folder) => [folder.path, folder]));
  const parts = path.split("/");
  for (let index = 1; index < parts.length; index++) {
    const folder = byPath.get(parts.slice(0, index).join("/"));
    if (folder?.kind === "note") return folder;
  }
  return undefined;
}

/** A note's size for catalog lines, in thousands of characters: "12 KB", or "<1 KB". */
export function sizeLabel(chars: number): string {
  return chars < 500 ? "<1 KB" : `${Math.round(chars / 1000)} KB`;
}

export function repoRelativePath(root: string, path: string): string {
  return relative(root, path).split(sep).join("/");
}

async function readDateMarks(path: string): Promise<Record<string, string>> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf-8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

async function writeDateMarks(path: string, marks: Record<string, string>): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(marks, null, 2), "utf-8");
}

async function collectMarkdown(root: string, dir: string, files: MemoryRepoFiles): Promise<void> {
  for (const entry of await safeReaddir(dir)) {
    if (entry.name.startsWith(".")) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectMarkdown(root, path, files);
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    if (entry.name === FOLDER_README) files.readmePaths.push(path);
    else files.notePaths.push(path);
  }
}

async function safeReaddir(dir: string): Promise<Dirent<string>[]> {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}
