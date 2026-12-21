# Fan-out Inside One Owner

For a worker that owns a quest whose work splits into several similar one-off pieces: per-item reviews or proposals, rewrites, audits, per-item builds or designs. Run the pieces yourself as child runs instead of asking your leader for more workers. Child runs use no worker slots, never wake your leader, and their results come straight to you.

When a skill for the work's domain says how to run its pieces, follow that skill; this file covers the rest.

## Choose How Each Piece Runs

| Piece | Run it as |
|---|---|
| A handful of same-model reviews, rewrites or audits | Your own sub-agents (Claude `Agent` calls, Codex native sub-agents) |
| More pieces, or pieces for another model, one output file each | An agent CLI per piece, in a form you checked on this machine (below) |
| One code change per piece | The same, each child working in its own worktree and committing to its own branch; you merge the branches |

When a piece needs a model you cannot run from this machine, ask your leader for a helper session for it.

## Check One Piece Before a Wave

An agent CLI can fail without saying so. On a machine that cannot run Codex's sandbox, `codex exec -s workspace-write` exits 0 and writes its output file while every command the child ran failed; `claude -p` outside a Takode session may not be logged in. So before starting a wave, run one real piece with the exact command the wave will use, and check that the work happened: the output file holds the deliverable, the piece's commit exists on its branch, and the log shows no sandbox or login error.

Checked on the DevBox in December 2026: `codex exec --dangerously-bypass-approvals-and-sandbox -m <model> -C <piece folder> -o <out-file> - < <brief-file>` works; `-s workspace-write` does not, and `claude -p` is not logged in. Add `--skip-git-repo-check` when the piece folder is not a Git checkout. Such a child runs without a sandbox, so its brief and its folder are its only bounds; the next section says what goes in the brief.

## What a Child May Do

- **Produce files or branches only.** A child takes no step that needs the user's approval or reaches outside the machine: no job launches, writes to shared data, messages to people, pushes, pull requests or landing, and no paid API calls beyond what its brief needs. You take those steps yourself afterwards, under the usual approvals.
- **No Takode commands, no leases.** A child's `takode` and `quest` commands act as you, or as whichever session's saved credentials its folder leads to, and removing environment variables does not stop that: a child taking `agent-browser` would share your one slot with every sibling, and the first one to release would free it under the others. Do steps that need an exclusive resource (a browser, a dev server) yourself, one piece at a time, or leave such pieces to workers.
- **Write these limits into every brief as hard rules.** Children never read this file; only the brief reaches them, and only the brief's rules guard them: "Write only inside <its folder or worktree>. No job launches, shared-data writes, messages, pushes, pull requests, landing, `takode` or `quest` commands, or leases. If you would need any of them, or need to ask, stop and report instead."
- **Never point a child at your own checkout or a shared track checkout.** Give a read-only piece the paths it should read, or a worktree at the base commit; a child working in your checkout could change your work and would act with your saved Takode credentials.

## Pace Them With a Pool, Get Woken Once per Wave

- **One pool slot per piece.** Your leader names the pool for the pieces (ask if it didn't; `takode lease status <pool>` shows its capacity, and an unconfigured pool has one slot). Only the command that starts a child takes it. A piece's own builds or tests use another pool or none: a piece holding a slot that waits for a second slot of the same pool deadlocks once the pieces hold every slot.
- **Wave files outside your checkout.** Keep briefs, outputs, logs, the manifest and piece worktrees in a scratch folder outside your checkout, so none of it is ever committed.
- **One background command per wave**, which waits for every piece and then marks the wave done:

  ```bash
  W=~/scratch/<job>/wave-1   # briefs/, out/, logs/, wt/
  for brief in "$W"/briefs/*.md; do
    name=$(basename "$brief" .md)
    takode lease run <pool> --purpose "wave-1 $name" -- \
      codex exec --dangerously-bypass-approvals-and-sandbox -m <model> -C <piece folder> \
      -o "$W/out/$name.md" - <"$brief" >"$W/logs/$name.log" 2>&1 &
  done
  wait
  touch "$W/done"
  ```

  Pass the brief on standard input (`-`) and give `--purpose` yourself: without it, `takode lease run` uses the command line as the slot's purpose and refuses one over 300 characters, which a brief passed as an argument soon is, and the whole wave then "finishes" at once with nothing done.

  The wave takes about (pieces ÷ pool slots) × time per piece. Run it as `takode run --notify-after <estimate> -- bash wave.sh`. Claude: with `run_in_background: true` and a `timeout` above the expected time; the default 30 minutes kills a longer wave and leaves surviving children running without their slots. Codex: detached, with `takode timer create "Wave 1 done" --every 2m --wake-every <estimate in minutes ÷ 2> --check 'test -f <W>/done'`, so the timer wakes you about once per wave rather than every 20 minutes. Then check every output as in the one-piece check, and rerun failed pieces alone.
- **Why waves.** Every background sub-agent or background task you start on its own starts a new turn of yours when it finishes: an owner that ran its pieces that way was woken 710 times in two days, mostly to do nothing. Use sub-agents for a handful of pieces and command-line children for more, unless your domain's skill says otherwise.
- **Memory.** A wave is one process tree, so if the machine runs short of memory the memory guard stops the whole wave. Keep the pool modest on a shared machine such as the DevBox, and run large waves on a machine meant for heavy work.

## Keep Each Piece Separate

- Give each piece its own brief file and its own output file or branch, so a failed piece can be rerun alone. Keep a small manifest (piece, status, output) in the wave folder.
- Code pieces: create each worktree in the wave folder (`git worktree add -b <branch> "$W/wt/<name>" <base commit>`) and register it right away (`takode worktree register <path> --retention temporary --base <your branch>`). Children commit on their branch; you merge each branch, then remove its worktree and `takode worktree unregister` it.
- Check each result before merging it, as you would a helper's.

## Report at Milestones

Report to your leader when a wave starts, when results are merged, and when pieces fail, not once per piece. A turn that only merged a finished piece while others still run can end with a quiet marker. Running children show under you on the quest's Work card (agent programs, sub-agents, background commands), so the user can see what each is doing.
