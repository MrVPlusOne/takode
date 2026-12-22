import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Batch, BatchBudget } from "../shared/batches.js";

const BATCHES_DIR = join(homedir(), ".companion", "batches");

interface BatchFile {
  version: 1;
  batches: Batch[];
  budgets: BatchBudget[];
}

/**
 * Batches and the budgets leaders give owners, one JSON file per server. The
 * manager keeps the loaded objects and mutates them in place; `save` writes the
 * current state, chained so writes land in order, through a temporary file so
 * a crash mid-write never leaves half a file.
 */
export class BatchStore {
  private readonly filePath: string;
  private data: BatchFile | null = null;
  private pendingWrite: Promise<void> = Promise.resolve();

  constructor(
    namespace = "default",
    private readonly baseDir = BATCHES_DIR,
  ) {
    this.filePath = join(baseDir, `${namespace.trim().replace(/[^a-zA-Z0-9._-]/g, "-") || "default"}.json`);
  }

  async load(): Promise<BatchFile> {
    if (this.data) return this.data;
    try {
      const raw = JSON.parse(await readFile(this.filePath, "utf-8")) as Partial<BatchFile>;
      this.data = {
        version: 1,
        batches: Array.isArray(raw.batches) ? raw.batches : [],
        budgets: Array.isArray(raw.budgets) ? raw.budgets : [],
      };
    } catch (error) {
      // An unreadable file must not read as "no batches": the next save would overwrite it.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new Error(`Cannot read the batches in ${this.filePath}: ${error}`);
      }
      this.data = { version: 1, batches: [], budgets: [] };
    }
    return this.data;
  }

  /** Write the current state; resolves once this and every earlier write landed. */
  save(): Promise<void> {
    if (!this.data) return this.pendingWrite;
    const serialized = JSON.stringify(this.data, null, 2);
    const temporary = `${this.filePath}.tmp`;
    this.pendingWrite = this.pendingWrite
      .catch(() => undefined)
      .then(async () => {
        await mkdir(this.baseDir, { recursive: true });
        await writeFile(temporary, serialized, "utf-8");
        await rename(temporary, this.filePath);
      });
    return this.pendingWrite;
  }
}
