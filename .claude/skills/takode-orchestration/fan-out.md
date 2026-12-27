# Fan-out as a Batch

For a worker that owns a quest whose work splits into several similar one-off pieces: per-item reviews or proposals, rewrites, audits, per-item builds or designs. Run the pieces as a **batch** instead of asking your leader for more workers. Takode starts each piece (an item) as a light session as the batch's concurrency and pool allow, sends you each finished item's report, and keeps a manifest. Items use no worker slots and wake your leader only for a prompt one raises.

When a skill for the work's domain says how to run its pieces, follow that skill; this file covers the rest. A handful of same-model pieces can still be your own sub-agents.

## Start a Batch

Your leader starts one for you, or lets you start your own within a budget it set (`takode batch budget q-N` shows it):

```bash
takode batch create q-N --name figures --items items.jsonl --preamble rules.md \
  --backend codex --model <model> --worktree --pool <pool> --concurrency 6
```

- **Items** (`items.jsonl`): one JSON object per line, `{"key": "fig-07", "briefFile": "briefs/fig-07.md"}` (or `"brief"` inline), with `backend`, `model` or `effort` to override the batch's. Keys name the item in commands and its session. Keep briefs, outputs and other wave files outside your checkout.
- **Brief and preamble.** Items never read this file; only their brief reaches them. Put shared rules in `--preamble` (every brief starts with it). Takode already tells each item to stay inside its folder or worktree, to make routine judgment calls but not to guess (it stops with a `Blocked:` report asking its question when the brief is unclear or lacks context in a way that would change the result materially), and to end with a report starting `Done:`, `Blocked:` or `Failed:`; add what your domain needs (what to read, what to produce, how to check it). Never ask an item for a step that needs the user's approval (see below).
- **Where items work.** `--worktree` gives each item its own worktree and branch off your branch (as it is when each item starts), for code changes you merge. Otherwise give items a folder of their own with `--cwd`; they should write only the output files their brief names. Items run on your machine.
- **Pace.** `--concurrency` caps how many run at once; `--pool` makes each running item hold a slot of that lease pool, so the batch shares the machine's budget with other work (your leader sizes the pool). Next rounds (`batch send`) wait for room the same way.
- **Permissions.** Items run with the permission mode of your leader, as its workers do. A question or plan an item raises goes to your leader, who answers it (you can't); a tool permission prompt goes through your leader to the user. Unanswered for 30 minutes, the item fails and frees its slot.
- **Pilot new briefs.** (Unlike `--wake N`, a pilot holds the other items back until you say go.) When the briefs are new (not ones that already worked in an earlier batch), add `--pilot 1` or `--pilot 2`: only those first items start, and their reports reach you as soon as they finish. Check that they understood the brief. If they did, `takode batch release <batch>` starts the rest; if not, cancel the waiting items, fix the brief and add them again (`takode batch add`), or correct the pilot items with a next round.
- **When you hear.** Once, when every item has finished: the right choice for most batches, since each earlier report is a turn in which you usually have nothing to do. To see early that everything works as expected without holding the rest back, start with `--wake 3`: each of the first 3 reports comes as its item finishes, and the rest come once at the end. `--wake each` sends every report as it comes (several in one message when you are busy); use it only when you act on each result while others run, such as merging it. Change your mind at any time with `takode batch wake <batch> done|each|<N>`. A `--deadline` that passes with items unfinished tells you and switches to `each`. Three items that fail one after another reach you at once in every mode, since a shared cause such as a bad brief would sink the rest too. So does a Blocked item, and one whose report does not start with `Done:`, `Blocked:` or `Failed:`: it shows as blocked with a note, for you to mark or answer.

## Steps That Need the User's Approval

An item never launches jobs, writes shared data, sends messages, pushes, opens pull requests, lands, spends more than a little on paid APIs or does anything that cannot be undone, even when a brief asks it to: it stops with a `Blocked:` report saying what should be done. Don't answer such a report with a go-ahead. Ask your leader for the user's approval (`takode notify needs-input`), and once you have it, do the step yourself.

## Work Through the Results

- Each report names the item's branch and commit (or its outputs). Check a result before you merge or use it, as you would a helper's; merge by the commit, which stays reachable after archiving. Then record it: `takode batch mark <batch> <keys> merged|rejected`. It refuses while an item's worktree has uncommitted files or cannot be checked: commit or copy what you need, or add `--discard` to throw them away. That archives the item; Takode keeps its brief and its report, its full transcript until the batch has not run for a month, and its branch's commits under `refs/companion/archived/<branch>`.
- `takode batch show <batch>` lists every item; `--item <key>` shows one item's brief, full report and earlier attempts. A report you read that way is not sent to you again.
- Answer a Blocked item, or give finished items a next round, in their own conversation: `takode batch send <batch> <keys> --message-file -`. Start failed items over in new sessions with `takode batch retry <batch> failed`.
- `takode batch cancel <batch> <keys>` stops items; `takode batch close <batch>` stops what still runs and archives every item when the batch is over. Items with uncommitted work in their worktree, or whose worktree cannot be checked, are only stopped, not archived, so the work stays; the command names them, and the batch stays on the quest's card until you deal with them (commit and merge the work, or archive the item's session).
- While items run you are waiting on the batch: end your turn. A turn that only merged a finished item while others still run can end with a quiet marker.

## Report at Milestones

Report to your leader when the batch starts, when results are merged, and when items fail, not once per item. The quest's card shows the batch's progress and its items, so the user can see what each is doing and open its conversation.
