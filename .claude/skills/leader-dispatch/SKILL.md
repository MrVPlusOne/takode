---
name: leader-dispatch
description: "Dispatch and worker-context workflow for leader/orchestrator sessions. Use when dispatching or assigning a quest, choosing, spawning, or reusing workers, recording or forwarding human feedback, sending phase, correction, or recovery handoffs, spawning a helper session for a step another machine must run, choosing between workers, helpers, batches and sub-agents to split work, splitting one job into many similar pieces, or deciding whether a tiny follow-up qualifies as a direct worker errand. Triggers: 'dispatch', 'send quest', 'assign worker', 'spawn worker', 'which worker', 'reuse or spawn', 'helper session', 'laptop helper', 'fan-out', 'batch', 'split work', 'sub-agents', 'many similar helpers', 'human feedback', 'phase handoff', 'correction', 'recovery steering', 'direct worker errand', 'quick follow-up'."
---

# Leader Dispatch Workflow

Use this skill before choosing a worker, spawning, reusing, queueing, or sending worker context for a quest. Also apply it before recording or forwarding substantive human feedback, sending a phase or correction handoff, steering recovery, or deciding that a tiny context-rich follow-up can bypass quest lifecycle as a direct worker errand.

This is the hot path. Keep intent-first worker context in the quest record, phase-specific behavior in the phase briefs, and CLI mechanics in `takode-orchestration` / `board-usage.md`.

## Read On Demand

This section is the visible reference catalog. Decide whether to open these files from this list; ordinary Markdown reference headings are not loaded until you read the file.

| Source | Read when | Skip when |
|--------|-----------|-----------|
| `references/edge-cases.md` | The dispatch involves human feedback rework, a stale worker/reviewer completion, user screenshots or generated image evidence, 413/payload-size recovery, user-facing links into unported worker/reviewer worktrees, or memory-specific handoff/completion deltas. | Routine quest creation, worker choice, initial Work dispatch, or ordinary phase advancement. |
| `references/phase-handoff-examples.md` | You need concrete wording for a v2 phase handoff, direct worker errand, Work rework instruction, User Checkpoint packet, Memory handoff, or a separate review quest the user asked for. | You can write a short phase-explicit handoff or errand request from the current guidance and quest-specific deltas. |
| `quest-design` | You are creating a quest, refining an `idea` quest, materially changing quest title/description/tags, or checking whether a true follow-up relationship needs approval and persistence. | The quest already exists/refined and you are only choosing a worker, advancing phases, or adding routine phase feedback. |
| `leader-decision-communication` | You will publish a user-facing proposal, approval, choice, clarification, action request, or material status update. | The dispatch has no user-facing decision or action message. |
| `takode-orchestration/quest-journey.md` | You need full v2 Journey transition rules, one-quest design-to-build continuation, phase catalog semantics, Work autonomy, User Checkpoint pause/resume, worker-owned Work -> Memory, final Memory, or legacy-row compatibility behavior. | The current phase leader brief and board row are enough. |
| `takode-orchestration/board-usage.md` | You need uncommon board syntax: proposed rows, promotion, `--wait-for`, `--wait-for-input`, optional checkpoint skip commands, full row detail, or direct board troubleshooting. | Routine `board show`, `board set`, `board advance`, or `board detail` is sufficient. |
| `~/.companion/quest-journey-phases/<phase-id>/leader.md` | Always before advancing, dispatching, or revising a specific phase. Use `takode phases` if you need the exact path. | Never skip for phase transitions. |

Keep the top-level checklist open for routine dispatch. Load references only when their trigger applies.

## Non-Negotiables

- **Leaders do not implement non-trivial changes.** Leaders create quests, dispatch, steer, review, and coordinate. Investigation and research are also worker work.
- **Direct worker errands are narrow non-quest exceptions.** Use them only for one-turn, context-rich, read-only follow-ups that match the checklist below. They create no quest, board row, phase note, Memory closure, or new lifecycle state.
- **Never run `quest claim` for worker work.** Workers claim quests when dispatched; leaders do not become owners of worker quests.
- **Use `/quest-design` before quest creation or refinement.** Before creating a quest or refining an `idea` quest, use that skill to decide whether the quest text needs user confirmation or qualifies for the direct-dispatch path below.
- **Reopen a quest only for its own deliverable.** New quests and threads are for parallel work or a separate deliverable. Work that continues, fixes or refines what a quest set out to deliver (building an approved design, the next step of a staged build, fixing what an investigation found or a bug in what it built) continues in that quest as a later Work occurrence, reopened with `quest reopen` (a new round with its own title, brief and requests) if it already finished, even when that quest was first scoped as design or investigation only. Reopen a finished quest only to fix or refine what it delivered recently, or to build what its accepted scope still lacks; a new capability is a new quest even when it touches the same screen, files or topic, marked `--follow-up-of` when it builds on the earlier quest. Never reopen a quest whose title names a whole area. Takode refuses a new round while the last one is in Memory or Landing: wait for it, or file a new quest. Reusing a worker never requires reusing its quest: dispatch the new quest to the worker that has the context. Sequential Follow-Up Continuity in `takode-orchestration/quest-journey.md` owns the criteria and mechanics.
- **Keep the quest record current when the user changes its scope.** When the user approves a major change to an active quest's scope, target or goal, at a checkpoint or in conversation (following the next run instead of a finished one, building what was a design-only quest, dropping part of the ask), update the quest's title, TLDR and description in the same turn you pass the change to the worker. Retitle when the title names the old target or scope, and replace what no longer holds rather than appending; on a reopened quest, a change that belongs to the open round goes in its title and brief (`quest round edit`). The user's approval of the change covers this edit, so it needs no separate `/quest-design` round. Do not leave it to final Memory: Memory only backstops it, and a long-running quest may not reach Memory for weeks. Changes that leave the record accurate need no edit.
- **Use the three-path dispatch rubric.** Direct create/dispatch is allowed only for clear, low-risk, reversible repo-local work. Pre-dispatch approval is mandatory for risky, ambiguous, externally consequential, shared-resource, security/privacy, product/policy, or user-visible tradeoff work. Use a planned User Checkpoint when early Work is safe but a later decision or externally consequential operation needs user confirmation.
- **Write authorized Journey state to the board before or with dispatch.** Do not rely on chat transcript prose as the durable Journey record.
- **Verify promised durable actions before Ready.** After you say you will create, refine, dispatch, or advance a quest, complete and verify the durable record in that same turn: exact quest ID, board row, needs-input notification, worker send/phase dispatch, Port/push, or other external record as applicable. If the durable action is not complete, mark the thread Waiting or incomplete with what remains instead of Ready.
- **Verify delivery evidence before testability claims.** Apply the delivery-evidence checklist in `takode-orchestration/quest-journey.md` before saying a feature is implemented, available, or ready to test. A selected design, design-only Memory record, probe run, or generic tool output is not delivery evidence; if the checklist is not satisfied, say the feature is not delivered before attempting a test. Tracked Work must attach synchronized selected-target SHAs, or the landing entry of a change submitted to a landing queue (submitted, not yet delivered), during the guarded Work -> Memory transition; final Memory does not first-attach them.
- **Keep setup context targeted.** Avoid broad mixed context dumps as the final step before quest setup or dispatch. Prefer compact targeted checks and perform the durable action once the user request is clear.
- **Keep handoffs natural and minimal.** Do not require a fixed heading, section, or empty-context marker. If the worker already has what it needs, a short phase authorization is enough. Otherwise add only genuinely useful context the worker cannot already access; do not restate available material or prescribe Work. Give what worked, what failed and why as facts, and the user's intent as the goal; keep hard constraints for what the user fixed or safety requires, since stacked rules can leave the worker no good solution. The assignee brief already supplies the phase's duties (phase notes, compact chat handoff, stop boundary, transition mechanics); those duties still apply, so do not repeat them in the handoff.
- **Title quests and rounds by the quest skill's Titles rule:** the subject first, not an instruction to the worker, in 3 to 7 words, one subject per title.
- **Name a reopened quest's round by its title, not its number.** Dispatch "work on q-N's open round, <title>": `quest show` opens at the open round, so a number adds nothing, and a number written from your own count (before `quest reopen` printed the round, or counting a checkpoint's later Work as a round) was wrong in three dispatches on Oct 31-Nov 1. Round links in answers to the user come from the record and stay as they are.
- **Initial dispatch starts authorized Work.** Send the Work brief and quest/source pointers. Understanding and prerequisite checks happen inside Work. Do not require an initial report, stop, or leader acknowledgment; request a non-blocking read-in only when useful. Genuine authority decisions still pause dependent work.
- **Fresh worker by default.** Reuse only when there is a real context advantage. A disconnected or idle worker is not automatically a good reuse target.
- **User waits are scoped.** A `needs-input` prompt blocks only its owning thread, quest, or board row unless the visible prompt explicitly concerns safety, global orchestration, worker-slot scheduling, shared resources, or cross-quest dependency.
- **New blocking prompt means new `needs-input`.** Call `takode notify needs-input` with the self-contained decision text as its context and the decision as its question; existing unresolved prompts do not cover a separate decision.
- **Apply `/leader-decision-communication` before publishing a user-facing decision or material status update.** That focused skill owns decision-first wording and the necessity filter; this dispatch skill retains only dispatch, approval, and board mechanics.
- **Externally consequential User Checkpoints need fresh explicit approval.** A material edit alone is not approval. One fresh reply may make one exact substitution and explicitly approve the resulting packet only when its referent, every unchanged term, dependent parameters, monitor/stop conditions, safety implications, consequences, and tradeoffs remain unchanged and unambiguous, with no question or user choice left. Otherwise fail closed: publish a revised exact packet, keep the board in `USER_CHECKPOINTING`, and obtain fresh explicit approval before external consequences. Harmless typo-only corrections can still proceed when the exact action was explicitly approved and no ambiguity remains.
- **Use shell-safe payload paths.** Prefer a quoted heredoc into `--stdin` or `--*-file -` for one large body. Other modest-size values may use quoted variables captured from quoted heredocs; see the Quest skill's shell-quoting examples and limits. Do not paste shell-sensitive literal payloads directly into double-quoted strings or use `eval`. Retain files when size, fidelity, reuse, or multiple large inputs warrant them.
- **Separate access and authority safety from payload transformation.** Continue to protect credentials, signed URLs, permissions, destructive operations, external publication, source integrity, and shared-resource consequences. A private channel or protected access method does not by itself make the payload secret or authorize redaction, sanitation, filtering, omission, quarantine, rewriting, normalization, or aggressive truncation. Require explicit user direction, project/repository policy, an approved contract, or concrete payload evidence before adding a fidelity-changing transformation; preserve user-declared internal, training-ready, or expected realistic fields unless concrete contradictory evidence appears.
- **Checkpoint material safety-scope expansion.** When a newly discovered safety concern would change artifact fidelity, materially expand scope or cost/runtime, introduce a validator or hard gate, or change acceptance criteria, surface the assumption as an explicit User Checkpoint decision unless existing project/repository policy or an approved contract already covers that exact change. Evidence can justify a transformation; it does not by itself authorize broader scope. Do not bury the decision in quest acceptance, worker instructions, or a long technical packet. Normal non-transforming safeguards remain mandatory.
- **Follow the board-approved Journey.** If risk or scope changes, revise the board explicitly instead of silently skipping phases.

## Pass On the Request; Don't Rewrite It

Forward the user's own words and later corrections (`--forward uN`, or quoted), then add facts the worker cannot find: what already works, what was tried and failed and why, where things are, and what the user wants it for. Do not turn the request into a numbered list of requirements, acceptance checks or steps of your own: a worker treats every line you write as required, and the user finds out only when the work is done. Leave out your ideas about how to do it; if one would save the worker real time, give it one line marked as a suggestion, apart from anything attributed to the user.

Publishing, releasing, sending or deleting goes into a quest only when the user asked for it. Keep every constraint the user did set, also earlier ones and what they rejected. When a choice would change scope, effort or outcome and nobody with the authority has made it, ask the user.

This holds for quest text, feedback recorded on the user's behalf (their words alone; your comment goes in a separate entry of yours), dispatches, corrections, recovery and errands.

## Direct Worker Errands

Before creating or reopening a quest, a leader may send a direct worker errand only when all of these are true:

- An active or recently completed worker has a concrete context advantage over a fresh worker or the leader.
- The request is read-only, bounded, reversible, and expected to complete in one worker turn.
- The deliverable is a draft, explanation, narrow source lookup, translation, formatting pass, or clarification.
- The leader can send the exact request and source pointer directly to the responsible worker.
- The errand will not interrupt unrelated in-progress work or violate one-task-at-a-time discipline.
- No code, config, data, durable state, Slack/external system, credential/security/privacy decision, shared resource, CI/validation run, durable artifact, user checkpoint, independent review, design/policy choice, broad or multi-source investigation, or cross-session handoff is needed.

When the checklist passes, send the exact request/source to the context-rich worker with `takode send` and then translate or forward the result to the user. Do not create or reopen a quest, claim, board row, phase occurrence, Alignment note, Work note, Memory note, completion metadata, or new status. The audit trail is the ordinary session/thread history.

Fail closed. If the worker discovers the request needs broader investigation, implementation, validation, mutation, durable state, ambiguity resolution, multiple turns, external consequences, review, or a durable handoff, it must stop and recommend promotion to a normal quest/Journey instead of silently expanding the errand.

Positive examples:

- After a completed parser-analysis quest, reuse its worker to read one linked Slack thread and draft a reply without posting it.
- Ask a context-rich worker to explain one accepted implementation detail or retrieve one exact source pointer.

Negative examples:

- Any code change, plugin/config edit, CI validation, broad research, multi-source investigation, Slack posting, state mutation, product/design choice, security/credential decision, or deliverable that should survive in durable records.

## Approval Packet

For creation plus dispatch that needs approval, one confirmation can approve the quest text, Journey, and scheduling plan. Apply `/leader-decision-communication` for the complete presentation rule; keep this packet limited to dispatch-specific approval content and put useful source evidence and intent-first worker context into the quest record.

The quest record must still stand alone after the concise approval packet. When the work depends on a prior quest, log, screenshot, or discussion, include enough local background for a new worker or future user to understand the problem, desired outcome, non-obvious terms, user-supplied, confirmed, or mandatory constraints, and how a true follow-up differs from or builds on its predecessor without opening every link. Follow `quest-design`'s authority boundary: useful leader analysis may remain context, but unconfirmed ideas and detailed planning do not become binding scope.

Use this shape as a menu, not a form:

- **Proposed Quest**: title, tags when useful, and true follow-up relationship when relevant.
- **Goal / Acceptance**: the single source of truth for the requested work and user-supplied, confirmed, or mandatory acceptance checks.
- **Context / Evidence**: only details the user needs to approve, correct, or choose. Preserve useful source context in the quest without silently turning it into binding scope.
- **Out Of Scope**: only likely misunderstanding boundaries, and what must stay unchanged.
- **Open Questions**: only questions that materially change the quest or dispatch.
- **Journey**: phase list, with short notes only for non-standard phases or unusual handling.
- **Scheduling**: worker choice or fresh-spawn intent; immediate dispatch vs explicit queueing.
- **Check**: only when a signal applies (Extra Checks, below): what is checked, how it passes, who checks.

To dispatch an existing quest, link it instead of restating its scope; for quest text only, leave out Journey and Scheduling. Do not repeat the same scope as a separate quest description, `Scope`, `The worker should`, or default expected-output section. `quest-design` owns quest text discipline; this skill owns the dispatch decision: direct dispatch, pre-dispatch approval, or delayed approval via User Checkpoint.

## Dispatch Approval Rubric

Direct create/dispatch is allowed only when all of these are true:

- The user's intent is clear enough to write a narrow quest without a material assumption or product-choice guess.
- The work is reversible and confined to tracked repo/code/docs/prompt/config/test changes or local investigation artifacts.
- There is no destructive operation, irreversible data mutation, external side effect, deployment, expensive run, credential/security/privacy decision, global/shared-resource contention, cross-quest scheduling tradeoff, or user-visible product/policy choice.
- Validation can stay inside Work and Memory under the approved authorization envelope; any authority outside that envelope is gated by User Checkpoint.
- Worker selection is routine: fresh worker or clearly safe reuse with no user-level worker-slot, capacity, archive/replacement, or queueing tradeoff.

Even on direct dispatch:

- Quests remain the unit of work; create/refine the quest with enough worker context.
- Initial new-worker dispatch authorizes Work within the approved quest envelope.
- Write the Journey to the board before or with dispatch.
- Work owns implementation, self-review, validation, sync/push duties when authorized, phase documentation, and transition-time structured code evidence; final Memory still applies and may attach only separate memory-repository commits.
- Add a compact rationale only when the direct choice is non-obvious, for example: `direct dispatch: low-risk reversible docs/tests change; no external side effects`.

Pre-dispatch approval is mandatory when any of these apply:

- The scope is ambiguous, underspecified, or requires a material assumption the user has not already accepted.
- The work is destructive, irreversible, hard to roll back, externally consequential, deployment-like, expensive/long-running, or likely to mutate external/shared state.
- The work touches security, privacy, credentials, permissions, user data, billing, production operations, global/shared resources, cluster/browser/server leases beyond normal worker-owned acquisition, or broad orchestration policy.
- The leader must choose among user-visible product/policy directions, UI/UX behavior changes with meaningful tradeoffs, compatibility commitments, or acceptance criteria not implied by the request.
- Scheduling is a user-level tradeoff: reclaiming/archiving a risky worktree worker, queueing behind a specific busy worker for context, delaying another active quest, or using scarce shared resources in a way that may affect other work.
- The proposed path would skip final Memory, phase docs, required User Checkpoints, strong verification, or another safety requirement.
- The quest is a Takode improvement the user did not ask for: a workflow, design or other problem the leader noticed itself. Keep spotting and proposing these, but before creating or dispatching the quest, explain the problem and why the change is needed, then ask for approval or feedback. Work the user requested, including follow-ups they explicitly asked for, and fixes for bounces or regressions inside an approved quest need no extra approval.

Use delayed approval via User Checkpoint when Work can proceed safely but a later product choice, expensive/external run, security/privacy decision, or policy choice needs user confirmation. Call `takode notify needs-input` in the quest's thread with the self-contained checkpoint packet as its context; Takode pauses the Work occurrence at `USER_CHECKPOINTING` and links the question. Let the same worker continue only after the user explicitly approves the exact packet. If the checkpoint offers shortcuts, the packet must explain each shortcut whose meaning or tradeoff is not obvious from its label and the question; phase notes, labels/buttons, summaries, and "see feedback" references do not substitute for a needed explanation. "Change the batch limit to 120" is edit-only and requires a revised packet plus fresh approval. "Approve the bounded operation with batch limit 120" may approve that exact substitution when the packet referent and every other term and consequence remain unchanged and unambiguous. Questions; vague, conditional, or conflicting approval; ambiguous referents; dependent changes; changed monitor/stop conditions, safety implications, consequences, or tradeoffs; and any remaining user choice all require republishing and reapproval. Harmless typo-only corrections can be recorded and allowed to proceed when the exact action was explicitly approved and no ambiguity remains.

Before the first worker message:

1. The quest exists and is refined, approved, or qualifies for direct low-risk creation/dispatch under the rubric above.
2. The Journey and Scheduling plan are either directly authorized by the rubric or explicitly approved by the user.
3. The authorized Journey is on the board with `takode board set ... --phases ...` or by promoting an approved proposed row.
4. The selected worker/reviewer state matches the board row.

## Worker Selection

Start by reading current state:

```bash
takode board show
takode list
```

Then decide:

| Situation | Action |
|-----------|--------|
| No clear context advantage exists | Spawn fresh |
| Needed context is recoverable from repo, quest, or Takode history | Spawn fresh and point to sources |
| True follow-up or critical context lives mainly in one worker | Reuse that worker |
| Fresh worker is better but old context matters | Spawn fresh and provide source links or ask old worker for a short handoff |
| You intentionally need one busy worker later | Queue with explicit `--wait-for` |

Rules:

- **Disconnected does not mean dead.** Disconnected workers can auto-reconnect when sent a message, but disconnected availability alone is not a reuse reason.
- **Prefer source links over paraphrase.** Link exact sessions, messages, quests, artifacts, or phase notes rather than rewriting their content.
- **Do not reuse just because a worker is idle or available.** Reuse needs a concrete context advantage.
- **Queue only with explicit blockers.** Use `--wait-for #N`, `--wait-for q-N`, `--wait-for free-worker`, or one comma-separated value such as `--wait-for q-1143,#12,free-worker`.
- **Do not leave a queued row without `--wait-for`.** Do not ask workers to queue themselves.

### Work That Claude's Safeguards Stop

The newest Claude models, Opus 5.6 above all, refuse some legitimate work. Anthropic's classifiers check everything in the conversation, tool results included, so one such topic can stop a session's later turns about other things too.

- **What it is:** developing frontier language models, above all pretraining (its data included) and kernels for ML accelerators. Less often, research on breaking cryptography and nearby math (number theory, complexity theory, quantum algorithms). Agentic coding, ordinary machine learning research and reinforcement learning work are fine.
- **Give it a worker of its own on another model from the start:** the newest GPT model with `--backend codex`, else `--backend claude --model claude-opus-5.5`.
- **Keep its raw material out of your conversation.** Don't open the threads, papers, data samples or diffs yourself; have the worker read them and send you the conclusion.
- Biology (virology, toxicology, molecular design) and security work can be stopped as well. Anthropic has verification programs for people who do such work regularly; tell the user when it keeps happening.

**When a session is stopped** ("…'s safeguards stopped this request"), Takode continues the turn on a model Anthropic permits as a fallback and returns to the session's own model a few turns later. Act only when the session stays stopped:

1. Switch it to Opus 5.5, in the session's model menu or with `curl -sS -X PUT -H "x-companion-session-id: $COMPANION_SESSION_ID" -H "x-companion-auth-token: $COMPANION_AUTH_TOKEN" -H 'content-type: application/json' -d '{"model":"claude-opus-5.5"}' "http://127.0.0.1:$COMPANION_PORT/api/sessions/<session-id>/config"`.
2. Have it answer what was refused, or tell it the topic moved elsewhere, then do two or three turns of other work.
3. Switch it back. If it is stopped again, the topic is still too recent: give it more turns first. One short test message proves nothing; real turns do.

Relaunching the session or rewording the message doesn't help. Compacting while the topic is still open makes it worse, because the summary then ends with that topic; afterwards it is fine but not needed.

### Tracks

When two or more quests will change the same code and land somewhere other than your own branch (another project, or parallel lines of work in one repository), declare a track before dispatching the first: `takode track add <name> --repo <path> --branch <integration-branch> [--follows <branch>] [--create]`. Then spawn every worker for that work with `takode spawn --track <name>` (and `--replace-worktree-worker <session> --track <name>` to reuse one). The worker starts from the track's latest commit, diffs against it and lands into it through the normal `/port-changes`, landing queue and delivery recording, so no `approve-delivery-target` is needed. Without a track, each quest branches off whichever branch it needs, nobody can tell which branch is current, the same files change on parallel branches, and nothing picks up the main branch: in November 2026 one leader's formal-verification evals spread over 18 branches in four unconnected lines.

- Use one track per body of shared code, not one per sub-line: lines that share a harness belong on one branch.
- An experiment is a worker on the track that lands back or is dropped. A results-only snapshot branch may stay as a frozen record.
- `takode track list` shows each track's owner, workers and how far behind its followed branch it is. Keep a track current by merging the followed branch into it (never rebase it), as an ordinary small quest, when the gap starts to matter or before a pull request. Opening that pull request is the user's call.
- Any leader may spawn onto a track; only the leader that declared it closes it (`takode track close <name>`), which keeps the branch.
- A leader whose work all lands on its own branch needs no track.
- A branch chosen after the work, such as a one-off clean PR branch the user asks for once the change is done, is not a track: approve it as the quest's delivery target (`takode board approve-delivery-target`, see `/port-changes`). Final completion accepts the worker's checkout once its content is on that published branch, so no override is needed. Use a track when several quests will keep going to the same branch.

### Capacity

Each leader's worker slots are limited by its backend, a Settings value that defaults to 8 for Claude and Antigravity leaders and 5 for Codex leaders; `takode list` and `takode spawn` show your limit. The limit is a ceiling for the worst case, not a reason to parallelize: dispatch in parallel only when work dependencies allow it, and the rules here (fresh worker by default, reclaiming completed workers) apply at any limit. Reviewer sessions do not use worker slots, and archiving reviewers does not free worker capacity.

When all worker slots are used, compare active board work to your herd. If ready work is blocked only by completed/off-board workers waiting in review, do not treat that as a real capacity blocker:

- Prefer `takode spawn --replace-worktree-worker <session> ...` for an owned completed worktree worker when the new worker belongs in the same repo/base-branch worktree. A clean worktree that is only behind the current target/base branch is safe to reclaim when normal capacity rules allow.
- If replacement is ineligible, archive the completed worker least likely to be reused.
- A worker whose only quest waits in Landing (its change submitted, final Memory done) counts as completed: reuse it when its context helps, or replace it. Prefer replacement to archiving while the quest is still in Landing, because Takode records the landed commits' port receipts in that worktree.
- Never archive workers proactively (helpers and checkers are archived once their result is recorded). Archiving a worktree worker deletes unsynced worktree state, so reclaim capacity only after uncommitted changes and commits genuinely ahead of the current target have been committed, ported, or otherwise preserved.
- Do not infer dirty state from the worktree badge or treat every displayed ahead count as proof of unported work. `takode info` and sidebar counts may use a session diff base that differs from the live replacement preflight base. If counts are surprising, use replacement preflight or explicit current target-ref verification as the safety authority; never discard uncertain state.

For approved Work that needs a shared lease, dispatch the worker into Work and let the worker run the documented lease acquire flow. Do not externally queue already-approved Work merely because a lease is currently held.

### Splitting Work

Before you start more than one session for a job, choose how to split it by what each piece is and who needs to see it. Go down the rows and use the first that fits:

| Mechanism | Use it for | Cost to you |
|-----------|------------|-------------|
| A full worker (its own quest only when it has its own deliverable or approval) | A piece that owns a result: its own deliverable or approval, several rounds of your steering, a long run, or a conversation the user will have with it | A worker slot; wakes you at every turn end |
| Helper session | A step inside one quest that its owner can't do itself: agent work on another machine, a sign-in in the user's browser, computer use from a Codex session (see Helper Sessions) | A worker slot and your wakes until you archive it |
| Batch under the owner | More than a handful of similar one-off pieces of one quest (see Fan-out Work), including pieces that need other backends or models, their own worktree, or that the user wants to open | No worker slots; you wake only for an item's prompt; the owner merges |
| The owner's sub-agents | A handful of short pieces on the owner's own backend whose results it uses at once: reading or checking several files or sources, a few quick drafts | Nothing; but they wake the owner as each finishes, can't be opened afterwards, and stop with the owner's turn |
| AI council (the `ai-council` skill) | The same question put to every backend's model, answers critiqued and merged | No worker slots; you write the brief, wake once and check the answer |
| `takode exec` (`--host`, `--pool`), `takode lease run` | Commands rather than agents: a step on another machine, builds, tests, checks | Nothing; the owner waits on them as background jobs |

- **One owner first.** Splitting happens inside one quest under its owner; batches, sub-agents and helpers serve that owner. Make separate quests only for pieces with their own deliverable or approval.
- **Batch or sub-agents** turns on count, models and who looks. More than a handful of pieces, a mix of backends or models, a worktree per piece, or pieces the user wants to see call for a batch: sub-agents are one backend and wake the owner once per piece (one owner was woken 710 times in 48 hours this way). When you already know the job splits into a few quick pieces, you may add one line to the dispatch that the owner may use its sub-agents (a permission, not a plan): workers usually start them only when asked.
- **The user's words win.** When the user asked for a worker or session per piece, follow that; you may mention that a batch gives each piece a session they can open from the quest's card. A skill for the work's domain still decides how its pieces run.
- **No extra leaders** (`takode spawn --leader`) unless the user asks for one.

### Helper Sessions

A quest keeps one owner. A command that must run on another machine (a cluster node's scheduler, file system or container service, the user's laptop) needs no helper: the owner runs it there with `takode exec --host <machine>`, which waits for the command like a local one; for a long job the owner runs that call with its own background mechanism (Claude `run_in_background`, a Codex background terminal). Don't route other quests' steps through one session on that machine either.

When a step inside the quest's approved scope needs what `takode exec` cannot give, spawn a helper session for that step instead of a second quest: an agent working on that machine (long interactive debugging, judgment over many files there), a sign-in in the user's browser, or computer use from a Codex session:

- In the helper's dispatch, name the quest and its owner and say not to claim the quest. Ask it to record its result on the quest with `quest feedback add q-N --kind artifact`, which works from any machine, and to report back.
- Also ask it to add to that entry, in a line or two and only when it happened, any memory note or instruction that proved stale or wrong, and any step that stalled or took repeated retries or a workaround: what stalled, about how long or how many tries, and the workaround if it found one. The symptom is worth reporting even without a better way: helpers are archived once done, and the owner's Memory phase, which sees the whole quest, can often find one.
- For a Codex computer-use helper, say which app it may control and for what. When the user already approved that in writing (their instructions, a skill, a memory note recording their decision, or one of their messages), point the helper to where it is written, so it can rely on that standing approval instead of asking the user again. Only the user's own words count; your dispatch alone is not approval.
- Record the wait: `takode board set q-N --wait-for #<helper>`. While the helper is busy, the idle owner is not reported stalled; once the helper stops, `board_stalled` names it, so a forgotten result still surfaces. The board shows which quest the helper serves. Clear the wait with `--clear-wait-for` when it no longer applies; it also ends when the row leaves Work.
- When the helper finishes, point the owner at its feedback entry so the Work note links it rather than restating it. The owner still writes the Work note and makes the Work -> Memory transition.
- A helper uses a worker slot like any herded session. Archive it once its result is recorded.

Use a separate quest instead when the work is a parallel piece with its own deliverable, or would carry its own approval or Work note.

### Fan-out Work

When one job splits into several similar one-off pieces, run them as a batch under the quest's owner instead of spawning a worker or helper per piece (exceptions: Splitting Work, above). A piece belongs in a batch when its brief fits in a file, it produces one file or branch, it takes one or two turns, it has several sibling pieces, and one session merges the results: per-item reviewers or designers, rewrites, audits, per-figure or per-module builds. Batch items are light sessions Takode starts and paces: they use no worker slots, report straight to the owner, which merges their results, and wake you only when one raises a prompt. If you run with permission prompts, so do items, and every Claude item then starts in plan mode and waits for you to approve its plan, one wake per item. A worker per piece takes a worker slot, wakes you at every turn end and leaves you relaying its result to whoever merges it: one 28-piece build cost about 100 leader turns over 74 minutes.

- Start the batch for the owner (`takode batch create q-N ...`), or let the owner start its own within a budget you set: `takode batch budget q-N --items N --concurrency N`. Point the owner to `fan-out.md` in the `takode-orchestration` skill, which covers items, briefs and working through results. When you start one with new briefs, add `--pilot 1` (or 2) so the owner checks the first results before the rest start.
- Name a pool of its own for the items (for example `fan-out`, never another workflow's pool) and size it yourself within the user's budget and the machine's real limits: `takode lease configure <pool> --capacity N` (`<pool>@<machine>` when the owner runs on another machine). Items run on the owner's machine; the DevBox has 15 CPUs shared with the coordinator, so keep it modest there, and give a large fan-out to an owner on a machine meant for heavy work. Items use no worker slots; the pool bounds the machine's load.
- Items run in your permission mode, as your workers do, and a prompt an item raises comes to you as a Batch message: answer a question or plan with `takode pending` and `takode answer` on the item's session, asking the user first for anything that needs their approval; a tool permission prompt is the user's to grant in the item's chat, so bring it to them. An item never takes such a step itself; the owner asks you for the user's approval and does it.
- Expect the owner's reports at milestones and failures, not per item. The quest's chip in the feed counts the batch's finished items, and its card lists each item with its state, report and session.

## Extra Checks

Takode adds no review step by default: reviewers that ran on everything made work slow, nitpicked details the user did not care about and drove rework that still missed what the user wanted. Raise a check only on a signal, raise it early, and never let it hold up the work.

- **Signals:** the user asked for a check on this kind of work before, or complained about a problem nobody caught ("did no one check this?"); the space's preference note (`preferences/work-preferences.md` in memory) names a check for this kind of work; or a wrong result would be expensive to redo (a long build, the first of a batch of similar pieces, something later steps build on). Use judgment: a signal that does not fit the quest at hand is no reason.
- **After a missed problem, remember.** When the user complains that a problem in some kind of work slipped through, name the check that would have caught it (what it checks, how it passes) and ask once whether such work should get it from now on (`takode notify needs-input --no-checkpoint` when the quest goes on meanwhile). When their message already makes clear they want it caught, skip the question and say in your answer that you are recording it, so they can change it. Record the decision (check, no check, or check with another model) under that kind of work in the space's preference note (`memory read preferences/work-preferences.md`; one bullet per kind, with its source and date), and read that note when filing similar quests instead of asking again.
- **At quest start,** add a one-line **Check** to the approval packet or quest confirmation when a signal applies: what is checked, how it passes (for a course: "a first-time reader can follow every demo in order") and who checks (the worker's own fresh sub-agent, or another model). Write the agreed line into the quest description, where the checker reads it. A check that judges the wrong thing catches nothing, so name the criterion the user cares about. On direct dispatch, mention the suggested check in your dispatch commentary and go ahead: the check runs after the result, so a later answer is still in time.
- **The worker owns the check** under Baselines and checks in the Work assignee brief: result first unless it goes out to others, a checker that reads the user's words and the result rather than the worker's account, and the worker's final judgment over findings, including pushing back on minor ones. Do not pass findings on as orders.
- **Another model:** when the worker asks for it or the quest's Check line names one, spawn a temporary checker: `takode spawn --reviewer <worker> --backend <other> --fixed-name "Check q-N" --message-file -`, with the checker brief from the Work assignee brief filled in with the quest, where the result is and how to use it, and nothing about how the work was done. Forward its report to the worker and archive the checker once the worker has it.
- When a kind of check keeps finding nothing worth fixing, ask the user whether to drop it and update the entry.
- A large independent review the user asks for, such as an audit of a whole subsystem, can still be its own quest.

## Shell-Safe Commands

Use file/stdin paths for dispatches and corrections:

```bash
takode spawn --message-file - <<'EOF'
<dispatch message>
EOF

takode send <session> --stdin <<'EOF'
<phase instruction>
EOF
```

Session message sending is also a common case: `companion sessions send-message <session> --stdin` accepts the same quoted-heredoc pattern, or `--stdin < message.md` for an existing file. Existing target and authorization rules still apply.

Use `--message` for short literal text. For Quest descriptions and feedback, pass one large body through stdin and the separate TLDR inline or via a quoted variable. The Quest skill owns the full multi-string examples and shell/parser limits:

```bash
quest feedback add q-123 --text-file - --tldr 'Verified the requested behavior.' <<'BODY'
The full report can contain literal `code` and $(example).
BODY
```

Never use `--no-worktree` for a worker unless the user explicitly asks for it or repo instructions require it (reviewers and checkers, which only read, may use it). Normal workers, including investigation/debugging workers, get worktrees by default because investigation often leads to tracked changes.

Default to your own backend type unless the user specifies otherwise.

## Work Dispatch

Send this only after authorization and board recording:

```text
Work on [q-XX](quest:q-XX). Load the quest skill, read and claim the quest.

Read this phase brief first, unless you have already read it in this conversation: ~/.companion/quest-journey-phases/work/assignee.md
```

Point to exact user corrections, relevant memory, or other useful sources the worker cannot otherwise recover. When the worker needs a user message itself (review answers, feedback, screenshots), forward it with `takode send <session> --forward uN` instead of retyping or summarizing it; see the takode-orchestration skill. For unaddressed human feedback, tell the worker to read and address it during Work. Do not repeat available context or prescribe a technical plan.

The Work brief owns understanding, exception-based pauses and optional reports. Deliberately requested reports can use `takode worker-stream --text <report>` or `--text-file <path>|-`; receipt is informational and never requires acknowledgment. Do not add this report to every dispatch as boilerplate.

Existing Alignment occurrences retain their original approval boundary and historical brief. Do not silently advance them or add new Alignment occurrences.

## Phase Handoffs

Initial dispatch already authorizes Work within the recorded envelope. Leaders own user intent and corrections, approved scope/Journey, checkpoint state, and genuine Journey revisions; workers own technical Work and the guarded Work -> Memory transition with synchronized selected-target SHAs or explicit zero-code evidence. Escalate to the user only for significant ambiguity, scope change, Journey revision, user-visible tradeoff, or another real blocker.

Do not turn an informational worker report into a second technical Work prompt or routine acknowledgment loop. The worker owns its findings and source reading. Add only new facts and the user's corrections; a report or its review does not create requirements.

When a worker treats something no authority requires as a requirement or blocker, such as a gate, waiting period, extra validation run or approval step it came up with, say so in a sentence and let it continue. Do not turn it into a user decision, and do not add a review or audit step to catch such cases.

A design-selection User Checkpoint pauses the same Work occurrence rather than ending the quest. Its visible packet must say whether each choice continues the build in the same quest (the default to recommend), closes without a build, or files a separate quest, which is right only for parallel work or a genuinely separate deliverable. The leader records and applies the user-approved continuation and any approved scope expansion, bringing the quest record up to date with it before clearing the wait (Keep the quest record current, above). The leader updates the remaining Journey only when needed, clears the checkpoint wait, and returns the current quest to its assigned worker in Work. Same-quest routing continues the build; closing without a build or filing a separate quest settles the current quest's accepted scope before the guarded Work -> Memory transition. Sequential Follow-Up Continuity in `takode-orchestration/quest-journey.md` and the current phase briefs own the complete mechanics.

For read-only implementation follow-ups on active or recently completed quests, route to the context-rich source before re-deriving technical details. Prefer a short Takode follow-up to the responsible worker, or inspect the accepted Work/Memory note, before reopening source yourself. Summarize the answer for the user. Answer directly when accepted durable evidence already states the fact, the worker is unavailable or no longer has relevant context, the question is about leader-owned intent/coordination/authority, urgency makes consultation impractical, or consultation would add latency without a context advantage. If the follow-up is a bounded draft, lookup, formatting pass, translation, explanation, or clarification that satisfies the direct worker errand checklist, use that non-quest path. Do not create a new quest or authorize code changes for a clarification unless the user asks for investigation, implementation, validation, or external action.

Every phase instruction must be phase-explicit:

- Read the exact current phase leader brief yourself.
- Include `Read this phase brief first, unless you have already read it in this conversation:` and the exact assignee brief path from `takode phases`.
- Authorize only the current v2 phase or checkpoint pause.
- Provide only genuinely useful context the assignee cannot infer from the phase brief, quest record, current artifacts, or its own context: accepted refs; user-approved or otherwise authoritative unusual scope boundaries and verification constraints; factual safety warnings; exact prior messages; files or memory decisions already inspected; explicit memory-writing assignments; later user decisions; cross-quest dependencies; external-state changes; scheduling constraints; or authority boundaries. This list creates no new scope (Pass On the Request, above). Do not pass synchronized Work SHAs in a Memory handoff merely so Memory can attach them; the guarded transition must already have done so.
- Leave phase documentation, the compact final chat handoff, and the phase's stop boundary to the assignee brief. Check them when the assignee reports back instead of restating them in the instruction.

Within the dispatched envelope, Work is intentionally broad: the assigned worker may investigate, implement, self-review, run approved operations, sync/push when authorized, iterate, maintain the Work note, and use the worker-owned Work -> Memory transition when its guard conditions are satisfied. That transition requires exactly one fresh evidence mode: synchronized selected-target SHAs with `--commit` / `--commits`, `--landing-entry` for a change submitted to a landing queue, or `--no-code` only for genuine zero-git-tracked-change Work. A direct approved optional `[work,user-checkpoint,memory]` suffix may add `--skip-optional-checkpoint <reason>` only after Work proves its concrete condition. Required or taken checkpoints must resume into later Work before Memory; revise the suffix before entering the checkpoint when necessary. Do not reintroduce embedded v1 review/Port/Execute handoffs. An agreed check runs inside Work (Extra Checks, above).

For recovery of an active Work occurrence, follow the canonical Work leader brief at `~/.companion/quest-journey-phases/work/leader.md`; it owns the complete rule, and recovery instructions must not narrow already-authorized Work.

## Board Commands

Routine dispatch usually needs only:

```bash
takode board show
takode board set <quest-id> --worker <session> --phases work,memory
takode board promote <quest-id> --worker <session>
takode board advance <quest-id>
takode board work-to-memory <quest-id> --work-note <feedback-index> --commits "sha1,sha2"
# Or, for a change submitted to a landing queue:
takode board work-to-memory <quest-id> --work-note <feedback-index> --landing-entry <entry-id>
# Or, only when Work produced zero git-tracked changes:
takode board work-to-memory <quest-id> --work-note <feedback-index> --no-code
takode board detail <quest-id>
```

Use `takode-orchestration/board-usage.md` for proposal rows, `--wait-for`, `--wait-for-input`, optional checkpoint skips, full Journey details, or uncommon board syntax.

## Task Delegation Style

- Describe the requested outcome and why it matters. Mention files or functions only when the user or an applicable authoritative contract fixes them, or when they are useful source or reproduction context; leader familiarity is not authority to prescribe an approach.
- Provide source references the worker cannot infer: user decisions, rejected approaches, related quests, session/message links, screenshots, logs, artifact paths, and reproduction steps.
- Let workers choose the implementation approach unless the user or an applicable authoritative contract already fixes it.
- If the accepted scope needs a plan for the current phase, ask for it explicitly without inventing a separate planning ceremony for every non-trivial implementation.
