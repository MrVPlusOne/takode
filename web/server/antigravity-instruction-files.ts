/**
 * The instruction files an Antigravity session reads, for Session Info: the
 * global rules in `~/.gemini` (the user's own; Takode passes its personal
 * instructions with its own) and the `GEMINI.md`, `AGENTS.md` and
 * `.agents/rules/*.md` files of every folder from the repository root down to
 * the session's folder (agy 1.5.20's documented rule lookup). It runs as one
 * `sh` command on the session's machine, so it works for remote hosts too
 * (and a login zsh never sees the unmatched glob).
 */
const LIST_SCRIPT = `
for f in "$HOME/.gemini/GEMINI.md" "$HOME/.gemini/AGENTS.md" "$HOME/.gemini/config/GEMINI.md" "$HOME/.gemini/config/AGENTS.md"; do
  [ -f "$f" ] && echo "$f"
done
dir=$(pwd -P)
root=$(git --no-optional-locks rev-parse --show-toplevel 2>/dev/null || echo "$dir")
dirs=""
while :; do
  dirs="$dir
$dirs"
  if [ "$dir" = "$root" ] || [ "$dir" = / ]; then break; fi
  dir=$(dirname "$dir")
done
printf '%s' "$dirs" | while IFS= read -r d; do
  for f in "$d/GEMINI.md" "$d/AGENTS.md" "$d"/.agents/rules/*.md; do
    [ -f "$f" ] && echo "$f"
  done
done
exit 0
`;

/** Runs a shell command in a folder on the session's machine and returns its stdout. */
export type RunInFolder = (command: string, cwd: string) => Promise<string>;

/** Antigravity's instruction files for a session in `cwd`: global ones first, then the repository's from its root down. */
export async function listAntigravityInstructionFiles(cwd: string, run: RunInFolder): Promise<string[]> {
  const output = await run(`sh -c '${LIST_SCRIPT.replace(/'/g, `'\\''`)}'`, cwd);
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}
