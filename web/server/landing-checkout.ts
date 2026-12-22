import { basename, dirname } from "node:path";
import { gitAsync } from "./git-utils.js";

/**
 * The repository's own checkout behind the first of these folders that is in
 * a clone of it, by the name in its `origin` URL; null when none is. A folder
 * inside the checkout or in one of its worktrees leads to the checkout, which
 * landing runs work from.
 */
export async function findRepoCheckout(repo: string, folders: string[]): Promise<string | null> {
  for (const folder of folders) {
    const gitDir = await gitAsync("rev-parse --path-format=absolute --git-common-dir", folder).catch(() => "");
    if (basename(gitDir) !== ".git") continue;
    const url = await gitAsync("remote get-url origin", folder).catch(() => "");
    const name = basename(url.replace(/\/+$/, "")).replace(/\.git$/, "");
    if (name.toLowerCase() === repo.toLowerCase()) return dirname(gitDir);
  }
  return null;
}
