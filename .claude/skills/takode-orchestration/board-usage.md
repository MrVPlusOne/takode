# Work Board

The work board (`takode board show`) tracks Quest Journey v2 coordination: proposed rows, queued rows, active state, worker assignment, checkpoint waits, timing, and next action.

Active v2 states are:

`PROPOSED`, `QUEUED`, `WORKING`, `USER_CHECKPOINTING`, `MEMORY`, `LANDING`. Existing `PLANNING` occurrences remain readable and keep their approval boundary. `LANDING` belongs to the system-managed Landing phase: Takode adds it after Memory when Work hands a submitted landing-queue change to Memory, and moves the quest there when final Memory completes before the change lands.

Legacy v1 states and phase IDs are historical-read compatibility only.

## Common Commands

Show compact board:

```bash
takode board show
```

Show full row detail:

```bash
takode board detail q-12
```

Create the default active Journey after authorization:

```bash
takode board set q-12 --worker 5 --phases work,memory --preset v2-work
```

Create a proposed approval-hold row:

```bash
takode board propose q-12 --phases work,memory --summary "Goal, key tradeoff, scheduling, and exact approval question."
takode board promote q-12 --worker 5
```

For a multiline approval packet, replace `--summary` with `--summary-file -` and a quoted heredoc. Keep `--phases` inline; only one input field can consume stdin. Saved packets remain supported through `--summary-file <path>`. A single phase note similarly accepts `takode board note q-12 2 --text-file -` or a saved file.

Advance a queued authorized Journey into Work, or resume after a recorded checkpoint:

```bash
takode board advance q-12
```

Worker-owned Work -> Memory transition with synchronized selected-target code commits:

```bash
takode board work-to-memory q-12 --work-note 3 --commits "abc1234,def5678"
```

For a change submitted to the landing queue, with the entry `takode land submit` printed (the quest lands after Memory):

```bash
takode board work-to-memory q-12 --work-note 3 --landing-entry le-1a2b3c4d
```

For genuine zero-git-tracked-change Work only:

```bash
takode board work-to-memory q-12 --work-note 3 --no-code
```

For a direct approved optional checkpoint immediately before Memory, record why its skip condition is satisfied on the same guarded transition:

```bash
takode board work-to-memory q-12 --work-note 3 --no-code --skip-optional-checkpoint "Work confirmed no user-visible tradeoff."
```

Queue pre-active work on dependencies:

```bash
takode board set q-12 --status QUEUED --wait-for q-9,#14,free-worker
```

While a row is in Work, `--wait-for` names helper sessions (`#N`) or quests (`q-N`) its worker waits on, such as a helper on another machine running one step of the quest (see Helper Sessions in `leader-dispatch`):

```bash
takode board set q-12 --wait-for #31   # replaces the list
takode board set q-12 --clear-wait-for
```

While a helper is busy (running, on a timer, a background job or a progressing lease wait) or a waited quest is unfinished, the idle worker is not reported stalled. Once every helper has stopped, `board_stalled` names them, so their result still reaches the worker, even while the worker itself waits on a timer or job of its own. The wait stays through a User Checkpoint and ends when the row leaves Work; queue dependencies never carry into Work. `free-worker` is a queue-only token.

A worker's own `takode exec` commands on other machines need no `--wait-for`: while one runs (usually in the worker's own background shell or terminal) it counts as a background job. While one runs and has written output in the last 30 minutes, the idle worker is not reported stalled; one silent longer is reported like any overdue background job.

A question you post in a quest's thread pauses its Work by itself (see Automatic User Checkpoints in `quest-journey.md`). By hand:

```bash
takode board set q-12 --wait-for-input 7     # make an open question blocking (replaces the list)
takode board set q-12 --clear-wait-for-input # stop its questions blocking; they stay open
takode board set q-12 --status WORKING       # end a checkpoint, planned or added, and resume the Work after it
```

Dropping a link never resolves its question: it stays open for the user, no longer blocking (only promoting a proposal consumes the approval questions it was held on). Resolve one with `takode notify resolve <id>`. A planned checkpoint left while its questions are still open, by `--status WORKING` or by clearing its last links, is not used up: Takode resumes the Work after it and puts the planned checkpoint back after that Work.

## Rules

- New plans use `work`, `user-checkpoint`, and `memory`. Existing Alignment occurrences are retained; they cannot be added to new plans.
- The default phase plan is `work,memory`.
- User Checkpoint is a pause/resume state inside Work, linked to its open questions (Takode links your quest-thread questions); do not turn it into `QUEUED`.
- User Checkpoints are required by default. An approved phase note may mark one optional only with a concrete skip condition. A direct `[work,user-checkpoint,memory]` skip uses guarded `work-to-memory ... --skip-optional-checkpoint <reason>`; required or taken checkpoints need a later Work occurrence before Memory, so revise the suffix before entering when necessary.
- Generic `board advance` cannot skip directly from Work into Memory. It may advance or resume repeated plans into a later Work occurrence, including an approved optional skip whose destination is later Work.
- Work owns investigation, implementation, self-review, approved execution, validation, sync/push duties, iterative fixes, and structured target code evidence inside the approved envelope.
- Project-specific safety, permission, durable-data, lease, cluster/job, credential/privacy/security, external-effect, strong verification, and no-force Git rules remain authoritative.
- Memory normally stays with the same worker and completes the quest after durable closure; it may attach separate memory-repository commits but must not first-attach Work code SHAs.
- Landing is never planned by hand, and nobody advances a quest into it. A quest in `LANDING` completes by itself when its change lands. `board advance` moves it on only after its change bounced or was withdrawn, into the Work occurrence Takode added for the fix.
- Independent review is a separate quest, not an embedded board phase.
- Do not create or revise rows with legacy v1 phase IDs such as `implement`, `code-review`, `port`, or `execute`.
- Use `takode board show --full` for full board inspection and `takode board detail q-N` for one row's timing, notes, legacy compatibility labels, and revision details.
- Do not restate current board rows in chat after updating the board; the UI already shows them live.

## Work To Memory Guard

`takode board work-to-memory` is intentionally narrower than generic board mutation. It succeeds only when the caller is the authenticated assigned worker, the quest is claimed by that worker, the row is `WORKING`, a current Work note exists, no unresolved checkpoint is linked, and the request supplies exactly one fresh evidence mode: non-empty `--commit` / `--commits` for synchronized selected-target SHAs, `--landing-entry` for the worker's own waiting (or landed) landing-queue entry of this quest, or `--no-code` for genuine zero-git-tracked-change Work. Do not combine the modes. Older stored commits do not replace fresh evidence for a rework occurrence.

The transition persists normalized code SHAs before entering `MEMORY` and appends only new unique values. With a landing entry, the code evidence follows when the change lands: Takode records the landed commits as this Work occurrence's delivery, and until then the quest still blocks `--wait-for` dependents. A Work note alone is not structured evidence. Leaders can still inspect or intervene, but routine Work completion should not require leader-owned Port/review/Memory dispatch, and final Memory must route missing code evidence back to Work rather than first-attaching it.

## Correcting Invalid Work Evidence

Use the correction-only command when structured Work code evidence is already wrong; never append a valid SHA while leaving known-invalid evidence authoritative:

```bash
takode board replace-work-evidence q-12 --expected-commits "bad1234" --commits "abc1234" --reason "Correct mistyped delivery evidence"
```

The authenticated assigned worker may run it only on the active `WORKING` occurrence with no unresolved User Checkpoint. The expected ordered list must exactly match current storage. Replacement commits must resolve in the configured selected target, remain reachable from its stable branch head, contain at least as many entries as the prior list, and stay within the bounded command limit. The compare-and-swap replacement and its actor, reason, prior/replacement lists, Work occurrence, and verified target head are recorded atomically. The command does not advance the Journey; refresh the current Work note, then use the ordinary guarded `work-to-memory` transition with this occurrence's fresh synchronized code evidence.

## Historical Rows

Existing legacy rows are preserved as stored for compatibility: their phase IDs, notes, timings, statuses, and ownership remain readable and can finish their recorded Journey. New or materially revised rows must use active v2 phases only.

## Stale Rows On Stopped Leaders

A quest handed to another leader can leave a row behind on the old leader's board. While that leader is paused or archived, its rows are ignored whenever a running leader also has a row for the quest, so they never block completion, `--wait-for` dependents or phase notes. Its only row for a quest still counts. To clear an obsolete one, run `takode board rm q-N --leader <session> --reason "<why>"`: the row moves to that leader's board history with your reason, and its pause and held input stay as they are. A running leader's board can only be changed by that leader.

## Independent delivery targets

`takode board approve-delivery-target q-N --target-file <path|->` records an already-authorized independent published target, scoped to the assigned leader, worker and active Work occurrence. `takode board delivery-targets q-N` lists saved IDs; `--target <id>` reveals the full descriptor. The worker supplies `--delivery-target <id>` with the exact approved commits on `record-work-delivery` or `work-to-memory`, without `--no-code`. The approval stays valid when others land on the branch afterwards, as long as it still contains every approved commit, so a moved branch head needs no fresh approval. For Work spanning repositories, approve one target per repository (a target file may hold a JSON list) and the worker names them all (`--delivery-target <id>,<id>`) with every commit in one `--commits`; leftover commits are the inherited target's delivery.

Follow the independent-target recipe in the `/port-changes` [port-tracking reference](../worktree-rules/references/port-tracking.md) for JSON fields, remote verification, recovery and retention limits. A configured-target mismatch is distinct from failed publication; do not republish, move unrelated branches, bypass evidence guards, or repair other live quest records without authority.
