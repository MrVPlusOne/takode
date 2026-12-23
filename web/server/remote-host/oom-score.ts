import { writeFile } from "node:fs/promises";

/**
 * Make the kernel's OOM killer choose this process, and everything it starts,
 * before the Takode server and node. Any process may raise its own score;
 * lowering the server's would need privileges. Linux only; elsewhere a no-op.
 */
export async function raiseOomScore(pid: number): Promise<void> {
  if (process.platform !== "linux") return;
  await writeFile(`/proc/${pid}/oom_score_adj`, "1000");
}
