import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { type CouncilBackend, type CouncilAnswerKind, councilFileName } from "../shared/council.js";

const COUNCILS_DIR = join(homedir(), ".companion", "batches", "councils");

/**
 * The full text of every answer council members handed in, one Markdown file
 * each under `~/.companion/batches/councils/<council>/` on the server. They stay
 * when the council's record is dropped a month after it ended.
 */
export class CouncilAnswers {
  constructor(private readonly baseDir = COUNCILS_DIR) {}

  path(councilId: string, member: CouncilBackend, round: CouncilAnswerKind): string {
    return join(this.baseDir, councilId.replace(/[^A-Za-z0-9-]/g, "-"), councilFileName(member, round));
  }

  async write(councilId: string, member: CouncilBackend, round: CouncilAnswerKind, text: string): Promise<void> {
    const path = this.path(councilId, member, round);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, text, "utf-8");
  }

  read(councilId: string, member: CouncilBackend, round: CouncilAnswerKind): Promise<string> {
    return readFile(this.path(councilId, member, round), "utf-8");
  }
}
