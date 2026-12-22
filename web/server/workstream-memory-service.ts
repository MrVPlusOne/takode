import {
  acquireMemoryLock,
  commitMemory,
  diffMemoryCatalog,
  ensureMemoryRepo,
  getMemoryLock,
  listMemorySpaces,
  lintMemory,
  markMemoryCatalogSeen,
  memoryRecentCommits,
  memoryCommitDiff,
  memoryGitDiff,
  memoryGitStatus,
  readMemoryRecord,
  releaseMemoryLock,
  resolveMemoryOptionsForSpace,
  resolveMemoryRepo,
  scanMemoryCatalog,
  type MemoryCatalogScanRuntime,
} from "./workstream-memory-store.js";
import { keptMemoryCatalog } from "./memory-catalog-cache.js";
import {
  renderMemoryCatalogView,
  type MemoryCatalogViewRequest,
  type MemoryUsageCounts,
} from "./memory-catalog-view.js";
import {
  localDate,
  readHelpfulMarks,
  readVerifiedMarks,
  writeHelpfulMarks,
  writeVerifiedMarks,
} from "./memory-repo-layout.js";
import { recordMemoryUsage, usageEventFields, type MemoryUsageReader } from "./memory-usage-log.js";
import { moveMemoryNotes, type MemoryMove } from "./memory-move.js";
import type { MemoryCommitInput, MemoryLockAcquireInput, MemoryRepoOptions } from "./workstream-memory-types.js";

export class WorkstreamMemoryService {
  resolveRepo(options?: MemoryRepoOptions) {
    return resolveMemoryRepo(options);
  }

  resolveSpaceOptions(input?: { serverSlug?: string; root?: string; expectedSessionSpaceSlugs?: string[] }) {
    return resolveMemoryOptionsForSpace(input);
  }

  ensureRepo(options?: MemoryRepoOptions) {
    return ensureMemoryRepo(options);
  }

  catalog(options?: MemoryRepoOptions, runtime?: MemoryCatalogScanRuntime) {
    return scanMemoryCatalog(options, runtime);
  }

  /** The catalog kept from the last scan unless a memory write made it stale (see `keptMemoryCatalog`). */
  keptCatalog(options?: MemoryRepoOptions, runtime?: MemoryCatalogScanRuntime) {
    return keptMemoryCatalog(options, runtime);
  }

  /** Render a catalog view with handle dedupe and an optional machine line (see `renderMemoryCatalogView`). */
  async catalogView(
    request: MemoryCatalogViewRequest,
    options?: MemoryRepoOptions,
    seen?: string,
    machine?: string,
    usage?: MemoryUsageCounts,
  ) {
    const catalog = await scanMemoryCatalog(options);
    return { catalog, view: await renderMemoryCatalogView(catalog, request, { seen, machine, usage }) };
  }

  /**
   * Record that notes helped today, and why. Marks refresh a note's last-touched date for the
   * recent list; the reason and the reader's quest go to the usage log.
   */
  async markHelpful(paths: string[], why: string, options?: MemoryRepoOptions, reader?: MemoryUsageReader) {
    return this.mark("helpful", paths, why, options, reader);
  }

  /**
   * Record that someone checked notes still hold, and what they checked, without editing them.
   * A verified `current` note counts as fresh for lint and the recent list's pins.
   */
  async markVerified(paths: string[], why: string, options?: MemoryRepoOptions, reader?: MemoryUsageReader) {
    return this.mark("verify", paths, why, options, reader);
  }

  private async mark(
    kind: "helpful" | "verify",
    paths: string[],
    why: string,
    options?: MemoryRepoOptions,
    reader?: MemoryUsageReader,
  ) {
    const catalog = await scanMemoryCatalog(options);
    const known = new Set(catalog.entries.map((entry) => entry.path));
    const unknown = paths.filter((path) => !known.has(path));
    if (unknown.length) throw new Error(`Not a memory note: ${unknown.join(", ")}`);
    const root = catalog.repo.root;
    const marks = kind === "helpful" ? await readHelpfulMarks(root) : await readVerifiedMarks(root);
    const today = localDate();
    for (const path of paths) marks[path] = today;
    await (kind === "helpful" ? writeHelpfulMarks(root, marks) : writeVerifiedMarks(root, marks));
    const at = new Date().toISOString();
    await recordMemoryUsage(
      root,
      paths.map((path) => ({ at, kind, path, why, ...usageEventFields(reader) })),
    );
    return { marked: paths, date: today };
  }

  move(moves: MemoryMove[], options: MemoryRepoOptions = {}) {
    return moveMemoryNotes(options, moves);
  }

  catalogDiff(options?: MemoryRepoOptions) {
    return diffMemoryCatalog(options);
  }

  markCatalogSeen(catalog: Awaited<ReturnType<typeof scanMemoryCatalog>>, options?: MemoryRepoOptions) {
    return markMemoryCatalogSeen(catalog, options);
  }

  lint(options?: MemoryRepoOptions, lintOptions?: Parameters<typeof lintMemory>[1]) {
    return lintMemory(options, lintOptions);
  }

  spaces(options?: MemoryRepoOptions) {
    return listMemorySpaces(options);
  }

  readRecord(path: string, options?: MemoryRepoOptions) {
    return readMemoryRecord(path, options);
  }

  lockStatus(options?: MemoryRepoOptions) {
    return getMemoryLock(options);
  }

  acquireLock(input?: MemoryLockAcquireInput) {
    return acquireMemoryLock(input);
  }

  releaseLock(options?: MemoryRepoOptions & { force?: boolean }) {
    return releaseMemoryLock(options);
  }

  gitStatus(options?: MemoryRepoOptions) {
    return memoryGitStatus(options);
  }

  recentCommits(options?: MemoryRepoOptions, limit?: number) {
    return memoryRecentCommits(options, limit);
  }

  commitDiff(options: MemoryRepoOptions | undefined, sha: string) {
    return memoryCommitDiff(options, sha);
  }

  gitDiff(options?: MemoryRepoOptions) {
    return memoryGitDiff(options);
  }

  commit(input: MemoryCommitInput) {
    return commitMemory(input);
  }
}

export const workstreamMemoryService = new WorkstreamMemoryService();
