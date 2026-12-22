---
name: takode-orchestration
description: "Cross-session orchestration for Takode. Use when you need to interact with other sessions: listing active sessions, peeking at session activity, reading messages, sending instructions to workers, or spawning new sessions. Triggers: 'check on workers', 'send to session', 'orchestrate', 'coordinate agents', 'list sessions', 'peek at session', 'what are my sessions doing', 'check session status', 'fan-out', 'batch', 'many similar pieces'."
---

# Takode -- Cross-Session CLI Reference

The `takode` CLI lets you interact with other sessions managed by the Companion server. Read-only commands work for all sessions. Mutation commands (send, rename, herd, spawn, interrupt) require the orchestrator role (`TAKODE_ROLE=orchestrator` env var).

## Environment

- `TAKODE_API_PORT` -- the Companion server port (used automatically by the CLI)
- `COMPANION_SESSION_ID` -- your own session ID
- The `takode` command is available at `~/.companion/bin/takode` (or on PATH)
- Works with both **Claude Code** and **Codex** sessions

## Sub-Skill Workflows

Read these files or invoke these skills when performing the corresponding operation:

| Workflow | When to use | Source |
|----------|------------|--------|
| **Dispatching work** | Before choosing a worker, sending a quest, or deciding a tiny follow-up qualifies as a direct worker errand | Invoke `/leader-dispatch` |
| **Quest Journey** | Advancing a quest through Quest Journey v2, including Work autonomy, checkpoint pause/resume, worker-owned Work -> Memory, final Memory, and migration behavior | [quest-journey.md](quest-journey.md) |
| **Work board** | Managing the quest board | [board-usage.md](board-usage.md) |
| **Fan-out as a batch** | A quest's work splits into several similar one-off pieces run as a batch under its owner (`takode batch`) | [fan-out.md](fan-out.md) |

## Key Principles

A leader session's injected instructions carry the core leader rules: role and authority, quests and the Quest Journey, dispatch approval, answer routing, notifications and scoped waits. This skill adds the commands, herd events and the details below.

- **User feedback that changes accepted work gets a full Journey, even for a small fix.** Record the feedback on the quest and follow the rework rules in your leader instructions: the feedback becomes the source of truth, the board goes back to the earliest valid phase, and stale completions from the older scope do not advance the quest. A bounded draft/lookup/explanation errand about accepted work may stay outside Questmaster only when it passes the direct worker errand checklist. See [quest-journey.md](quest-journey.md).
- **Same-thread feedback usually belongs, but verify exceptions.** Treat the current quest thread as strong context, not absolute proof of scope. If a user message in a quest thread appears to describe a separate feature, cross-cutting redesign, or unrelated issue, propose a new quest/Journey and attach the relevant discussion there instead of mutating the current quest until the user confirms. If that separate quest is a true successor to the current quest, propose it as an explicit follow-up and persist the relationship after approval.
- **Make checkpoint choices unambiguous.** Equivalent or no-tradeoff options should say so or be collapsed; a yes/no prompt must make clear what yes authorizes and what no declines; a custom answer to an exact packet is an edit or a new alternative, not approval of the packet; a revised packet needs a fresh notification with the revised context.
- **Withdraw a question the plan has overtaken.** When the user answers around an open question in a way that makes its step wait on new work (they ask for more changes before the Restart Server you asked for, say), resolve that question (`takode notify resolve <id>`) and ask again once the work lands ("both changes are in; restart once to turn them on"), so the user's list and counts don't show a step that isn't theirs yet.

## Herd Events

Events from herded sessions are delivered automatically as `[Herd]` user messages when you go idle. No polling needed.

### Message Source Tags

- **`[User HH:MM id:uN]`** -- human operator; `uN` is the stable session-scoped ID used by answer markers and `takode read <leader-session> uN`
- **`[Timer reminder HH:MM]`** -- one timer firing; it carries no answer ID (see Session Timers for when its result is an answer)
- **`[Herd HH:MM]`** -- automatic event summary from herded sessions
- **`[Agent #N HH:MM]`** -- forwarded from another agent/session
- **`[Leader #N HH:MM]`** -- sent by another leader session with `takode send`; your turn output does not reach it, so reply with `takode send <N> --thread <its thread>` when a reply is needed

### Event Types and Reactions

| Event | Meaning | Action |
|-------|---------|--------|
| `turn_end (✓)` | Worker completed successfully | Peek at output and inspect the board phase. If Work just entered `MEMORY`, confirm tracked Work commits are already structured quest metadata, report the accepted Work outcome, and send final Memory without waiting for closure; missing code evidence returns to Work. In `PLANNING`, this may contain a plain-text alignment read-in that should be reviewed and answered with normal `takode send` rather than `takode answer` |
| `turn_end (✗)` | Worker hit an error | Diagnose the issue, send recovery instructions |
| `turn_end (⊘)` | Worker was interrupted by a user, leader, or system | Check whether it is terminal; system interruptions may still recover |
| `turn_end \| quiet` | Turns the worker marked quiet, mostly periodic timer runs or repeated checks that found nothing for you; they never wake you and arrive only alongside a real event, one line per worker with a count and the latest summary | No reply and no relay to the user needed |
| `notification_needs_input` | A worker asked a question. When it asked during a turn, the question waits for that turn's end (up to 30 seconds) so both arrive together | Answer with `takode answer`, or ask the user |
| `permission_request` | Worker needs approval | For `AskUserQuestion`/`ExitPlanMode`, answer with `takode answer`. **Tool permissions are human-only.** If `(user-initiated)`, don't answer -- the user is handling it |
| `permission_resolved` | Worker was unblocked | No action needed |
| `session_error` | Session-level error | Investigate, decide whether to retry |
| `turn_stalled` | A worker's turn has run 15 minutes with no model message, finished tool call or command output (heartbeats and retries don't count); it names any tool still running and when the model last streamed output. Once per stall; dropped if the worker recovers before you read it | `takode peek` it. A request that hangs or keeps retrying, or a hung command, needs an interrupt and a resend, or a replacement worker; real slow work (a long silent command, a big write) can go on. Commands started with `--notify-after` count as waits until their estimate |
| `user_message [User]` | Human sent directly to worker | May indicate new instructions -- stay aware but don't interfere |
| `notification_dismissed` | The user dismissed your quest question, or a worker's question, without answering; it says when that ended the quest's User Checkpoint | Decide whether to ask again or tell the worker how to continue |
| `message_delivery` | A message you sent while the target was not running was finally delivered, or failed (reason included; it stays queued there) | On failure, fix the cause (relaunch, host) or resend elsewhere; a later delivery still arrives as another `message_delivery` |

### Lifecycle Label Legend

Herd headers keep their stable event type and add short text when a boundary could otherwise resemble a restart:

- **`waiting for decision; Work preserved`** -- the worker reached a normal approval/input pause; its session and completed Work are intact.
- **`decision resolved; wait ended`** -- an approval or input gate was answered; the later turn boundary confirms whether Work actually resumed.
- **`same Work resumed after decision wait`** -- the first later user/leader turn continued that worker on the same route; this is continuation, not recovery.
- **`context compacted; same Work continued`** -- the backend performed context maintenance inside the same session; this is not a disconnect or process restart.
- **`session disconnected while idle`** -- the backend disconnected without interrupting active Work.
- **`Work interrupted` / `Work failed`** -- a genuine interruption or error boundary; inspect the attached recovery/error detail before steering.
- **`✓` / `✗` / `⊘`** -- secondary shorthand for a normal completed, failed, or interrupted turn. Trust the textual lifecycle label when one is present.

## Session Lifecycle

Workers may register their own additional checkouts with `takode worktree register <path> --retention temporary --base <local-branch>` or `--retention retained`. The shared **Additional Worktrees** launch guidance owns retention selection and safety. `takode worktree list [--session <session>]` exposes compact registrations and cleanup reasons. Leaders may retry one archived temporary registration with `takode worktree retry <path> --session <session>`; retained/shared protection and Git safety checks still apply. Auxiliary cleanup preserves branches; original-worker archive may remove only proven disposable, exclusively owned branch names after saving a recovery tip. Its checkout force-removal remains separate from auxiliary, selected-retry and replacement safeguards. These commands do not adopt historical paths automatically.

Three distinct operations -- never confuse them:

| Command | What it does | Session after |
|---------|-------------|---------------|
| `takode interrupt <N>` | Halts the worker's current turn (SIGTERM) | Active, idle, ready for new work |
| `takode archive <N>` | Removes session from active herd | Archived, history still readable |
| Disconnect (idle manager) | CLI process killed automatically | Disconnected (`✗`), auto-relaunches on `takode send` |

**Key rule:** When you interrupt a worker, say "interrupted" -- never "archived" or "stopped".

## Maintaining Focus

- **When the user is directly steering a herded worker**: stay out of it. Resume normal coordination once the user stops interacting.
- **After context compaction, refresh state.** Run `takode list` to see your herd with each worker's recent task history before making dispatch decisions.

## Leader Thread Routing

Takode's injected leader instructions own answer markers, unread, urgent answers, coverage and Ready. Two cases they leave to this skill:

- **Guided reviews from workers:** a review a worker publishes with `takode review` stays in the worker's session, where the user won't see it. Present it to the user: share it into the quest thread they read with `takode review --share <worker> --thread q-N` (no copy of the repository needed). Like a report, it makes the thread unread. The user's answers come to you as one message, sometimes with a message about the whole review. Don't assume they are changes to implement: decide what should happen from that message and the context, as the guided-review skill describes, and ask the user when it is unclear, before passing them to the worker.
- **Drafts and reports from workers:** a draft a worker writes (its `draft` blocks) or a report it publishes with `takode report` stays in the worker's session, where the user won't see it. Put it in the thread they read with `takode artifact share --from <worker> --thread q-N` (the worker's newest message with drafts or a report; `--title "<title>"` takes that draft's or report's newest version, `--message <index>` one message's, and `takode artifact share <id>` one Library draft or report). A shared report keeps its links and pictures working from the worker's session. Don't copy the worker's blocks into your answer: sharing costs no tokens, can't drift from what the worker wrote, and shows the same Library card, `part:` revisions merged, so Copy and the worker's later versions work as usual. It makes the thread unread like a report; a short preface can stay `:C`. Write the draft yourself only when you change it, or when you asked the worker for raw material rather than a draft.

## Resource Lease Pools and Recovery

Use `takode lease --help` for the shared-resource commands. Normal use is owner acquisition, renewal and release; when another holder is using the resource, coordinate owner release or join the queue. Leaders configure pool capacity with `takode lease configure <resource> --capacity N`; raising works on a busy pool and promotes queued waiters into the new slots, while lowering cannot go below a held slot. With `acquire`, each session holds one returned numbered slot per pool; use the workflow's agreed slot-to-resource mapping. A pool can also be a compute budget shared by many concurrent commands: `takode exec --pool <name>` (on another machine) and `takode lease run <pool> -- <command>` (where the caller runs) hold one slot per running command, so a worker's sub-agents count individually, wait in line without waking anyone, and free their slot when the command ends. For batch workers whose sub-agents run checks or builds on a shared machine, set one budget per machine (`takode lease configure lean-checks@<machine> --capacity N`, sized to its CPUs and the user's budget) and have the workers' wrappers pass `--pool lean-checks` instead of keeping their own slot limits; leave out `--host` to spread over every machine where the pool is configured, which then all need the command's files and tools. Take a pool's slot once per check: a wrapper run under `lease run` or `exec --pool` that itself calls `--pool` on the same pool can deadlock once outer commands hold every slot (the inner call warns; see "Nested slots can deadlock" in `docs/remote-hosts.md`). Raise or lower the capacity as load allows; `takode lease status <pool>` shows each running command and its session. Leaders can use `takode lease release <resource> --force` (with `--slot N` required for multi-slot pools) across this server for abandoned/stale reservations or coordinated handoffs. Apply the judgment-led recovery guidance in the shared **Global Resource Leases** session instructions. Force release preserves queue order and does not stop processes or authorize underlying operations.

Landing on a shared remote branch with a saved landing gate goes through the landing queue (`/port-changes`; `takode land gate list` shows which branches have one). The server holds `port:<repo>:<branch>` in the queue's name (`landing-queue:<repo>:<branch>`) and starts each landing run itself on the machine of the oldest waiting change; it takes back a run that stops reporting within minutes, so force-releasing that lease is rarely needed (check `takode land status` first; a run that lost its lease aborts before pushing, and the next run reconciles). When the queue keeps failing to start or finish runs, you get a Landing Queue message; `takode land run --branch <branch>` from a checkout of the repository starts a runner on your machine by hand. You or the owner can `takode land withdraw <entry-id>` a waiting change. Quests whose worker handed a submitted change to Memory move to the Landing phase after Memory; the Landing leader brief (`~/.companion/quest-journey-phases/landing/leader.md`) covers what that means for workers and bounces. Workers check a change before submitting with `takode land test` on the tests they choose, which takes no pool slot; concurrent full runs (`takode land test --full`, `takode land gate try`) share the per-machine `full-suite:<repo>` pool (for example `full-suite:takode@devbox`); size it per machine with `takode lease configure` within the user's resource budget. Landing runs do not use that pool.

Branches without a saved landing gate (see `takode land gate list`) still land one classic port at a time, each holding the port lease through its own full gate. When ports to such a branch become a bottleneck, such as several workers queued on `takode lease status port:<repo>:<branch>`, long waits, or a worker reporting a slow port, propose the landing queue to the user with `takode notify needs-input`: explain it briefly and offer to have a worker draft and try a gate from the commands the repository already uses for its tests. The user approves the exact gate before it is saved, since it changes how every session lands on that branch. Raise it once per repository and branch; do not repeat it after the user declines. The `/port-changes` reference [landing-gate-setup.md](../worktree-rules/references/landing-gate-setup.md) covers the explanation and the drafting.

## Session Timers

Use `takode timer create "Check build health" --thread q-N --in 30m` to save a leader timer's destination; `--thread main` selects Main explicitly (fine for routine checks, which report as commentary; a result the user should read goes to a quest's or another thread). Without `--thread`, a new leader timer inherits the current active turn's valid route only while the leader is generating. If no active route is available, specify the destination explicitly. The saved destination survives later thread changes and restarts. Existing timers without a saved destination keep their existing behavior.

A firing carries no answer ID: post its result as `[thread:q-N:A]` only when it found something new the user should read, and as commentary otherwise. Do not access another app or start external work merely because a timer fired; existing task authority and permissions still apply.

## Read-Only Commands

These commands work for any session.

### `takode list [--herd] [--active] [--all] [--json]`

List sessions. Default shows all unarchived sessions. Use `--herd` (or just `takode list` as leader) to see only your herded sessions. Use `--all` to include archived.

```bash
takode list          # leader default: herded sessions only
takode list --herd   # explicit: herded sessions only
takode list --active # all unarchived sessions
takode list --all    # include archived
```

Output shows: `#N` session number, status icon, name, role labels, quest status, branch info, last activity.

When referencing a session in chat, use `[#N](session:N)` (example: `[#5](session:5)`).

### `takode search <query> [--all] [--json]`

Search sessions by name, keyword, task title, branch, message, or path.

```bash
takode search auth
takode search jwt --all
```

### Library topics and artifacts

Every leader has Library topics: the broad areas the user would look in later, far fewer than quests. Your Scribe files your quests and threads under them, so leave filing to it: create quests without `--topic`, and the Scribe files each new quest within minutes, keeping the topics few and distinct. Use `--topic` (or `takode topic set`) only when the user names the topic. When the user finds something in the wrong topic, tell your Scribe in one line (`takode send <scribe>`, quoting the user); it redraws the edges between those topics and moves only their quests. Don't reorganize topics yourself. Before answering a question about a past subject ("remind me what we decided about X"), read its page with `takode topic show <topic>`, then the linked messages for detail. `takode artifact list` / `show` find drafts, reports and figures made earlier, with their versions.

#### Scribes

A worker named **Scribe** is in your herd (`[scribe]` in `takode list`) and keeps the topic pages from your activity. It runs continuously in the background: Takode messages it by itself whenever something changes (your quests, the user's messages in their tabs, artifacts saved there), so you need not brief it, and it uses no worker slot.

- **Not a worker for quests.** Never dispatch quest work to it or put it on the board; spawn or reuse a normal worker.
- **What it keeps.** Each topic page opens with where the topic stands, one to three lines the Scribe rewrites on every update, and ends with a quest log Takode builds from finished quests; nothing on a page waits for the user to tick it off. The Scribe reads the user's messages to you and to other leaders, so you need not report what the user resolved there. When something was settled where no message shows it (the user did it offline), add a short note to its quest (`quest feedback add q-N --text "..."`); the Scribe gets it with its next update.
- **Loose ends and joins.** The Scribe's notes reach you with your next herd delivery (or within two hours), as `[Library]` blocks: loose ends it noticed (a request of the user's with no answer or quest, something you said you would do that hasn't happened, the same ask sent to two leaders; one line each, at most 3 such notes a day) and threads it joined onto the conversation they continue. Act on them or ask the user, and skip any already handled; you need not reply to the Scribe.
- **Quiet by default.** Its routine turns don't reach you. It asks you with needs-input only when it is stuck or something is unclear. If it stops twice without finishing, Takode tells you; look with `takode peek`, steer it with `takode send`, or tell the user.
- **Lasting requests go in its instructions.** When the user asks for something from now on, save it rather than sending a message, so the Scribe follows it on every update, also after a restart or compaction. For one topic's page (a section it should keep, such as links to the two newest daily reports): `takode topic instructions <topic> "<text>"`; `takode topic show <topic>` shows the current text. For all your topics (how they are grouped or named, what every page shows): `takode scribe instructions "<text>"`; `takode scribe status` shows the current text. Each replaces the whole text, so start from the current one. A one-off fix for one page is a plain `takode send` to the Scribe, which goes through even while it is busy.
- **Your move.** The Scribe marks threads whose next step is the user's (a result they asked for and still have to answer); `takode your-move` lists the open marks across leaders. When the user tells you one is done, or that they no longer need to read it, clear it yourself, on your thread or another leader's: `takode your-move clear <thread> --why "<the user's words>"`. Only on the user's explicit word; the thread's leader hears who cleared it and why. Clearing marks that other work or outside evidence settled is your Scribe's job (and a checking agent's, such as a daily briefing), not part of your routine. If the user says a mark was cleared wrongly, `takode your-move restore <thread>` puts it back.
- **What waits on the user.** `takode attention list [--leader <session>] [--stale]` lists everything waiting on the user (questions, unread threads, watched results, Your move threads) in the assistant order of their Needs attention list, with each Scribe's label: what it takes (quick, errand, think, or nothing: fyi), what waits on it (or `not-yet`: it waits on agent work) and the next step, in three sections: Your turn (urgent, blocked, then next steps), To read, and Everything else (Later, Waiting on agents, FYI). It works only while the user has the assistant order on (Settings > Notifications); use it when asked what is waiting on the user. When the user tells you to put something off ("later", "not now", "remind me tomorrow"), do it for them, only on their explicit word: `takode attention later <ref> --why "<their words>"` moves it to their Later until something new arrives there; with `--in 2h` or `--at 9am` (the server's time zone) it stays there until then, goes back to its place and their phone is told. `<ref>` is the place's ref from the list (`n-N` for a question, or a thread, which goes whole). Another leader's item tells that leader.
- **Commands.** `takode scribe status` shows what it is doing, the instructions and renames waiting for the user. `takode scribe pause` / `resume` stop and restart its updates. `takode topic` is for the topics themselves.

### `takode activity [--since <time>] [--until <time>] [--space <names>|all] [--full] [--json]`

Show what the user did in a time window (default: the last 24 hours): every message the user typed by hand and every final message the user was shown (answers to those messages, leader answers that name no message, published reports), as one narrative per session thread, with indexes for `takode read`. From a session it covers that session's own space unless `--space` names others. Use it to catch up on activity, for example for a daily briefing.

```bash
takode activity --since yesterday --until today
takode activity --since 6h --space all --json
```

### `takode info <session> [--json] [--details | --include <fields>]`

Show detailed session metadata: identity, backend, working directory, git state, worktree info, quest claim, metrics, and timestamps.

```bash
takode info 1
takode info 1 --json
takode info 1 --json --include injectedSystemPrompt
```

Human-readable output shows a structured overview with sections for identity (UUID, CLI session ID, PID), backend (type, model, version, permissions), working directory, git state (branch, ahead/behind, diff stats), roles, quest claim, metrics (turns, cost, context usage), MCP servers, and timestamps.

Prefer plain-text for normal inspection. Use compact `--json` only when you need exact structured fields for a programmatic decision. Use `--details` or `--include <field>` for opt-in bulky fields such as `injectedSystemPrompt`, task history, tools, MCP servers, or keywords.

### `takode tasks <session> [--json]`

Show the task outline (table of contents) for a session's conversation history.

```bash
takode tasks 1
```

**Tip:** Run `takode tasks` first when investigating an unfamiliar session -- it gives you a high-level map of what the agent has been working on.

### `takode scan <session> [--from N] [--until N] [--count N] [--json]`

Scan session turns as collapsed summaries. Like a table of contents for the conversation -- shows each turn's trigger (user/herd message), assistant response, message range, duration, and tool count. Scans backward from the end by default (most recent turns first). Paginated by turn number (default: 50 turns per page).

```bash
takode scan 1                       # last 50 turns (most recent)
takode scan 1 --from 0              # turns 0-49 (from the beginning)
takode scan 1 --until 100           # 50 turns ending before turn 100 (turns 50-99)
takode scan 1 --from 50 --count 20  # turns 50-69
```

Each turn shows the trigger message and the assistant's response. Compaction events appear as markers between turns:
```
Turn 42 · [821]-[827] · 18:17-18:17 (15s) · 2 tools · ✓
  user: "check how #89 is doing"
  ...
  asst: "#89 has been idle since 2:02 PM..."
── Context compacted [828] (auto) ──
Turn 43 · [829]-[835] · 18:18-18:19 (45s) · 3 tools · ✓
  user: "run the tests"
  ...
  asst: "All 142 tests passed."
```

Use this to quickly understand what a session worked on across its entire history without reading every message. Drill into interesting turns with `takode peek <session> --turn <N>`.
Prefer the plain-text scan output for this triage workflow; it is optimized for human reading. Use `--json` only if you truly need to branch on structured turn fields.

### `takode peek <session> [--from N] [--until N] [--count N] [--turn N] [--task N] [--detail --turns N] [--json]`

View session activity with progressive detail.

**Default mode** (smart overview) -- shows collapsed recent turns + expanded last turn:
```bash
takode peek 1
```
Collapsed turns include message ranges like `Turn 5 · [42]-[58] · 14:22-14:25 (3s) · ✓ "Done"`, so you can quickly identify which messages belong to which turn.

**Expand a specific turn** -- shows all messages in turn N (0-indexed):
```bash
takode peek 1 --turn 5
```
Use this when you see an interesting collapsed turn and want its full messages without guessing message IDs.

**Range browsing** (paged history by message index):
```bash
takode peek 1 --from 500
takode peek 1 --from 500 --count 50
takode peek 1 --until 500
```

**Task browsing** -- expand messages for a specific task number:
```bash
takode peek 1 --task 3
```

**Detail mode** -- legacy full-detail view of the last N turns:
```bash
takode peek 1 --detail --turns 3
```

#### Navigation Workflow

```
1. takode info 1                          → Session metadata: backend, git, quest, metrics
2. takode tasks 1                         → Table of contents: tasks with msg ranges
3. takode scan 1                          → Turn-level scan (most recent first)
4. takode scan 1 --from 0                 → Scan from the beginning
5. takode peek 1                          → Overview: collapsed turns + expanded last turn
6. takode peek 1 --turn 5                 → Expand turn 5 (use turn number from scan)
7. takode peek 1 --task 3                 → Browse task 3's messages
8. takode peek 1 --from 800              → Browse messages [800]-[860] in detail
9. takode read 1 815                      → Full content of message 815
10. takode grep 1 "query"                 → Search within session messages (regex)
11. takode grep 1 "error" --type user     → Search only user messages
12. takode export 1 /tmp/s1.txt           → Dump full session for offline analysis
```

Default to the plain-text forms above when you are reading for judgment. Switch to `--json` only when you need exact machine fields.

### `takode read <session> <msg-id> [--offset N] [--limit N] [--json]`

Read full content of a specific message, with line numbers and pagination.

```bash
takode read 1 42
takode read 1 42 --offset 0 --limit 50
```

### `takode grep <session> <pattern> [--type user|assistant|result] [--count N] [--json]`

Search within a session's message history. Uses **JS/ERE regex** (case-insensitive). Falls back to literal substring if the pattern is invalid regex. Use `|` for alternation, not `\|` (that's BRE syntax from grep/sed -- in JS regex it matches a literal pipe). Optional `--type` filter restricts matches to a specific message type. Matches are listed oldest to newest; when there are more than `--count` (default 50), the newest are kept.

```bash
takode grep 1 "authentication"
takode grep 1 "q-5[0-9]"                    # regex pattern
takode grep 1 "image|quality"               # alternation (matches either word)
takode grep 1 "error" --type user            # only user messages
takode grep 1 "commit.*synced" --type result  # only result messages
takode grep 1 "reward hacking" --count 20
```

Each match shows `[msg-id] time type turn snippet`. Use `takode read <session> <msg-id>` to see the full message, or `takode peek <session> --turn <N>` for the turn's context.

### `takode export <session> <path>`

Export a session's full conversation history to a text file. The exported file includes turn headers and all message content, suitable for searching with standard tools (grep, etc).

```bash
takode export 1 /tmp/session-1.txt
```

### Main-to-quest handoff

Once a quest is active, transfer its unfinished Main requests explicitly:

1. Select the exact relevant pending source-envelope user IDs (`uN`). Include exact existing decision notification IDs (`n-N`) only when their prompt anchors prove they belong to those requests. Do not infer decision association.
2. Run `takode thread handoff <quest-id> --user u1 u2 [--notification n-1 n-2] [--json]`. Both selectors accept lists, comma-separated values, or repeated flags. `--user` is required; IDs use positive integers without leading zeros. The server rejects unknown, already-covered or in-flight requests, requests not waiting in Main, a thread or another quest's thread, inactive quests, and missing or conflicting prompt anchors. Same-destination retries make no changes, and neither does a request the user wrote in the destination's own thread. If rejected, address the diagnostic before proceeding.
3. After success, publish one brief `[thread:main:C]` notice linking the active quest. Continue quest discussion, progress, waiting, and `needs-input` in `[thread:q-N:C]`. Existing decisions retain their original prompt and notification; a handoff does not copy or recreate them. New blocking questions still require their own `takode notify needs-input` with its decision context.
4. Mark Main Ready only when its existing guards permit it. Transferred requests remain unanswered obligations of the destination quest; unrelated pending Main requests and decisions remain protected. A context attachment, dispatch announcement, or fabricated answer cannot satisfy this transfer. Never move queued inputs.

Original source messages remain visible in their original Main or quest thread and the destination, with the same identity, content, timestamps, chronology, and existing gray origin tag. This source visibility does not return transferred responsibility, decisions, or waiting to the original thread. Preserve cross-thread answer routing: write each answer once using its exact user IDs, without repeating it in Main or another quest.

A new request the user asks in an older quest's thread, for work that gets its own quest, is handed off the same way (`quest create … --source-message uN --handoff`, or `takode thread handoff q-N --user uN`): only that request moves, and the older quest keeps its thread. When the request was already answered (say the user then confirmed it in a later message), hand off the open message instead: `quest create … --source-message uN --handoff uM`. A request the user wrote in the quest's own thread is already there; handing it off changes nothing.

```bash
takode thread handoff q-941 --user u1 u2 --notification n-1
```

**User threads.** The user starts a thread (New thread, or by writing at your Home, which has no conversation of its own) for a new subject or a side question, keeping it out of the thread they were reading. It is a lightweight conversation, not a topic (topics are tags nobody writes in): its address is `t-N` (such as `t-17`; threads are numbered like quests, across all leaders, and an older `t-N` key still works) and works like a quest's in markers and commands, but its messages arrive tagged `[user thread: "<name>"; started from q-12; filed under topic "<topic>"]` (parts present only when they apply). Your Scribe names a new thread after its subject as soon as the user starts it, so you need not. Topics stay few; a thread grows into them only through events:
- Answer in the thread (`[thread:t-N:A:uN]`); never move the discussion to Main or the thread it was started from, which you may read for context.
- When it turns into work, create the quest with `--source-message uN` (the user's message in the thread) and leave its topic to the Scribe. Takode files the thread under the topic of the first quest started from it, so the user finds both together.
- When that quest is the thread's whole request (the work started from the user's message and covers what they asked), also hand the request off to it with `--handoff`: `quest create … --source-message uN --handoff`, or for an existing quest `quest reopen q-N … --handoff uN`. The handoff happens when `takode board set` puts the quest on your board, which prints it (`takode thread handoff q-N --user uN` does it by hand, as for a Main request). The whole thread then becomes the quest's thread: its earlier messages join the quest, the user's side pane shows the quest, and you answer there from then on (`[thread:q-N:…]`), with later requests following the usual reuse rules. Don't hand off when the thread only asked a question, or when the work covers only part of it (several quests, or a quest that only helps answer): file with `--source-message` alone, keep answering in the thread, and its message links to the quest as a side quest (or with `--own-thread` when you will follow the quest up with the user in its own thread).
- A thread settles when the user reads its last answer; a settled one under no topic goes to your Scribe, which files it only where it plainly belongs. Writing in it again makes it active. Say in your answer when you started a quest from it, so the user notices.
- When a new thread plainly continues an earlier conversation (the user picking up a request again), your Scribe joins it onto that conversation (another thread, or a quest's thread): its messages then read after the earlier ones, with a marker the user can undo, and its address opens that conversation. You hear about it with your next herd delivery; answer there from then on.

**Threads you open.** The user reads you in threads, not in Main. When you have something to propose or ask that belongs to no quest, topic or thread yet (an improvement you noticed, a question about several quests, a result relayed from another leader), open a thread of your own: `takode thread new "<subject>"` (the Scribe files it). It prints the thread's address (`t-17`); write there as a new result (`[thread:t-N:A]`) and ask there (`takode notify needs-input … --thread t-N`). The user finds it under its topic, in your Home and in their attention list, named by its subject. It works like a user thread from then on: quests started from it, handoffs and filing follow the bullets above. When another leader's message prompted it, open it with `--from <index>` (that message's index in your history, from `takode grep <your session> "<words>"` or `takode scan`), so the thread starts with what started the work instead of leaving it behind in Main. Keep one subject per thread, and reuse a thread you opened while its subject is still open.

A thread works like a quest thread everywhere a thread is named: answer coverage, pending requests, `{[(Thread Ready: t-N | …)]}`, unread, `# thread:t-N` shell comments, `takode thread attach` and `takode thread handoff t-N --user uN`. An address no thread has (a typo) is caught: output routed there shows only in All and a thread routing reminder names the closest ones, and `takode thread handoff`/`attach` refuse it with the same list. Main is your log: the user's Home replaces it as a conversation, and they read Main only in the leader log, to check what happened. A request still waiting in Main from before Home (or a reply to an old Main question): hand it to the thread it belongs in (`takode thread handoff q-N|t-N --user uN`, opening a thread with `takode thread new` if needed) and answer there. Put nothing the user should read in Main.

### `takode thread attach <quest-id> --message <index> | --range <start-end>`

Associate existing history with a quest's thread (or a thread, `t-N`) while preserving the original persisted messages. Use this when a quest thread is created after useful context already appeared in Main. This command organizes prior context only; use [Main-to-quest handoff](#main-to-quest-handoff) to transfer unfinished responsibility. Answers automatically follow their referenced prompts and need no separate attachment.

```bash
takode thread attach q-941 --range 120-135
takode thread attach q-941 --message 140
```

### `takode notify <category> <summary> [--suggest <answer>]...`
### `takode notify needs-input <summary> [--context <markdown> | --context-file <path|->] [--answers <u1,u2>] --question <prompt> [--suggest <answer>]... [--question <prompt> ...]`

Alert the user when they need to take action or record a visible non-attention waiting status. Available to all sessions (not orchestrator-only). A `needs-input` prompt has two parts: the context (Markdown explanation: situation, findings, options, tradeoffs, recommendation), which Takode writes into the thread as a normal assistant message right before the question card, and the question card itself, which shows only the summary, `--question` prompts and suggested replies. The call is the whole decision surface, so it stays visible even when no chat text precedes it; do not explain the question again or point to it in chat. Text written before a tool call in the same response may never be shown, so do not rely on it for the decision context. Simple questions need no context. Leaders only: `--answers u1[,u2]` makes the context the explicit answer to those earlier direct user messages (validated like `[thread:...:A:u1]`); use it only when the context is the substantive response to that request, not when requested delivered work is still owed. User waits must use `needs-input`; `waiting` and `Thread Waiting` are only for non-user waits such as workers, reviewers, timers, leases, queued dependencies, or herd events. Pending leader decisions are owner-scoped by default; continue unrelated orchestration unless the prompt explicitly creates a global or cross-quest blocker. The summary is required and should describe the action or status.

Categories: `needs-input`, `waiting`, `review`

Suggested replies are supported only for `needs-input`. Whenever you ask the user a question, include concise suggested replies with `--suggest` for each question. When the question names discrete options, give one suggested reply per named option, including options you do not recommend, so the buttons match the options described; for a binary question, include both choices; for an open question, suggest one or two likely answers. Each reply must be 32 characters or less, so use a short label that matches how the context names the option. These are reply shortcuts, never preselected answers or authorization, and the user can always give a custom response, so open-ended alternatives such as a custom value need no button. Put complete decision context in the context or question prompts, explaining any shortcut whose meaning or tradeoff is not obvious from its label and the question; self-explanatory shortcuts need no separate explanation. For multi-question prompts, each `--suggest` applies to the most recent `--question`; do not mix top-level `--suggest` with `--question`.

For leader thread waiting/ready status, prefer strict standalone inline markers such as `{[(Thread Waiting: q-42 | waiting on reviewer pass)]}` and `{[(Thread Ready: topic:a1b2c3d4 | answered the user)]}`; these are stripped from displayed prose and rendered as status chips. These status markers never route the enclosing message or attached UI; only role-bearing `[thread:main:C]` / `[thread:q-N:C]` commentary prefixes or `[thread:q-N:A:u1,u2]` answer prefixes, the standalone `---` plus immediate role-bearing marker split syntax, and `# thread:...` shell comments control routing. Never use these status markers as the only representation of a user wait.

```bash
takode notify needs-input "Use JWT for q-42 auth?" --context-file - --answers u7 --suggest yes --suggest no <<'CONTEXT'
JWT keeps the API stateless; sessions allow instant revocation. Recommend JWT. Yes = JWT, no = sessions.
CONTEXT
takode notify needs-input "need dispatch decisions" --question "Reuse #12?" --suggest yes --suggest no --question "Run browser validation?" --suggest yes --suggest no
{[(Thread Waiting: q-42 | waiting on reviewer pass)]}
{[(Thread Ready: main | answered the user's question)]}
takode notify review "landing page copy draft is ready for review"
```

### `takode phases [--json]`

List the read-only Quest Journey phase catalog. Available to all sessions. Use this when you need phase descriptions, source metadata, aliases, board states, assignee roles, or the exact `~/.companion/quest-journey-phases/<phase-id>/assignee.md` path to include in a phase dispatch.

```bash
takode phases
takode phases --json
```

### `takode pending <session>`

Show leader-answerable prompts for a session: `AskUserQuestion`, `ExitPlanMode`, and active `takode notify needs-input` questions.

## Orchestrator Commands

These commands require `TAKODE_ROLE=orchestrator`. Non-orchestrator sessions will get a permission error.

### `takode send <session> <message> [--forward <uN,...>] [--thread <main|q-N>] [--correction] [--no-reply]`

Send a message to a **herded** worker session (injected as a user message). Requires herding first.

You can also send to another **leader** session by its session number, without herding. The recipient sees a `[Leader #N HH:MM]` tag, and its busy state does not block delivery. Only leaders can message a leader, and only a worker's own leader can message that worker.

Messages to a leader require `--thread`, the receiving leader's thread the message belongs in. Use `--thread q-N` when the message is about a quest that leader runs or that you are handing over to it; otherwise use `--thread main`, including for news about your own quests and messages that span several quests. Main is the receiving leader's log, which suits coordination between leaders; whatever the receiver should tell the user, it posts in a thread. Name the receiver's thread, not the thread you are working in, and do not put a `[thread:...]` marker in the message text. A quest that does not exist falls back to Main, a thread that became part of another conversation (handed off to a quest, or joined onto an earlier thread) goes to that conversation, and the result says which thread was used and flags a quest that is not on the receiver's board. Workers have no threads, so `--thread` is not used for them.

**Carry another leader's message into the work it starts.** When you open a thread or file a quest because of another leader's message, carry that message into it, so the user sees what started the work where they read it: `takode thread new "<subject>" --from <index>`, or `takode thread attach q-N --message <index>` for a quest (any message, however old). Find the index with `takode grep <your session> "<words>"`.

**Pass the user's messages on with `--forward`, never by retyping them.** When a worker or another leader needs a message the user wrote to you (review answers with line comments, feedback, screenshots, a long request), name it by the `id:uN` its tag shows: `takode send 3 "Apply these review answers" --forward u12`, or `--forward u12,u14` for several. The server inserts each one verbatim after your optional note, marked as the user's words with when they were written, with its comments and images, so it costs you no context and loses nothing. Only messages the user wrote to you can be forwarded. Your note says what to do with them; don't restate them.

**Syntax:** The session ID must always be the **first** argument after `send`. Flags (`--correction`, `--json`) go **after** the message or at the end. Putting flags before the session ID will cause parse errors.

Use `--correction` to send a steering message to a worker that is currently running (without it, sends to running workers are blocked). Messages to leaders and to your Scribe go through whether they are busy or not.

Use `--no-reply` for a note to a worker that needs no answer, such as "you don't need to report each item" or an FYI. The worker sees it tagged `no reply needed`, and a turn that only takes it in may end quietly instead of waking you with an acknowledgment. Leave it off whenever you want the worker to act and report back.

Delivery is reported, not assumed. A message to a running session prints `delivered`. If the target is not running, `takode send` waits up to 20 seconds for it to start, then prints `delivered`, `NOT delivered: <reason>` (exit code 1), or `queued, NOT delivered yet: <reason>`. Only that last case is followed up later, by one `message_delivery` herd event. `takode info <session>` lists messages not yet delivered and the last launch error. `takode answer` reports the same way for needs-input answers.

```bash
takode herd 2
takode send 2 "Please also add tests for the edge cases"
takode send 2 "Actually, skip the auth tests" --correction
takode send 2 "The user's review answers; address them" --forward u12
takode send 2 "No need to report each library; one summary at the end is enough" --no-reply
takode send 7 "FYI for your q-12: the fix it needs landed" --thread q-12
```

**Shell quoting safety.** Do not put complex text payloads directly inside double quotes if they may contain backticks, `$(...)`, quotes, braces, copied CLI output, or other shell-sensitive content. Your shell can execute or corrupt that text locally before the target command receives it. Use Takode's non-inline input paths instead: `takode send --stdin` for sent messages, and `takode spawn --message-file <path>` or `--message-file -` for spawn dispatches.

```bash
takode send 2 --stdin <<'EOF'
Investigate the failing path.
Treat `foo $(bar)` as literal text, not shell.
EOF
takode spawn --message-file - <<'EOF'
Investigate the failing path.
Treat `foo $(bar)` as literal text, not shell.
EOF
```

For direct session messages, use `companion sessions send-message <session> --stdin` with the same quoted-heredoc pattern. An existing file can feed either message command with `--stdin < message.md`. Worker answers similarly accept `takode answer <session> --target <id> --stdin`; preserve the exact pending target.

For quest comments or summaries, prefer one stdin body plus an inline or quoted-variable TLDR. The Quest skill owns the multi-string examples and their size, trailing-newline, leading-option and single-stdin limits. Files remain useful for existing artifacts or multiple large values:

```bash
quest feedback add q-123 --text-file - --tldr 'Verified the requested behavior.' <<'EOF'
Full report:
Treat `foo $(bar)` as literal text, not shell.
EOF
```

### `takode reconnect <session...>` / `takode reconnect --all`

Start a fresh bounded **process reconnect** cycle for selected or all workers currently herded by the leader, without sending a synthetic task message:

```bash
takode reconnect 2
takode reconnect 2,3
takode reconnect --all
takode reconnect --all --json
```

The command is safe to use when a user asks a leader to reconnect its workers. It returns compact per-session results and skips sessions that are archived, unowned, already connected, already reconnecting, paused, or generating. A reconnect cycle can release a retained turn only when Takode's existing history proof says replay is side-effect safe. It does **not** increase the same-turn replay cap, silently change models, or clear result-error held background work that still requires a successful direct recovery probe.

After five failed Codex process attempts, automatic reconnect pauses. Running `takode reconnect ...` starts a new five-attempt process cycle. Use `takode send` instead only when you also intend to give the worker new task or steering text.

### `takode herd <session> [<session> ...]`

Claim worker sessions under your orchestrator. Each session can only have one leader.

```bash
takode herd 2 3 5
```

### `takode spawn [--backend claude|codex] [--count N] [--message "..."] [--message-file <path>|-] [--cwd DIR] [--host NAME] [--no-worktree] [--fixed-name "..."] [--reviewer <session>] [--replace-worktree-worker <session>] [--leader [--session-space <name|id>] [--memory-space <slug>]] [--json] [--details | --include <fields>]`

Create worker sessions and auto-herd them to yourself. **Sessions always use worktrees by default.** Never pass `--no-worktree` unless the user explicitly asks for it or the project's repo instructions require it -- even investigation and debugging tasks should get worktrees since they almost always lead to code changes. Use `--fixed-name` only for reviewer sessions (regular workers get auto-named from their quest). Use `--reviewer <session>` to create a reviewer session linked to a parent worker.

```bash
takode spawn                                                    # worktree session (default)
takode spawn --backend claude --count 3 --cwd ~/repos/app --message "Run tests"
takode spawn --message-file /tmp/dispatch.txt
takode spawn --replace-worktree-worker 5 --message-file /tmp/dispatch.txt
takode spawn --reviewer 5 --no-worktree --fixed-name "Skeptic review of #5" --message-file /tmp/reviewer-dispatch.txt
```

Use `--message` only for short inline text. For multiline or shell-like dispatch bodies, prefer `--message-file <path>` or `--message-file -`.

Use `--replace-worktree-worker <session>` when reclaiming an owned completed worktree worker for a new worker in the same repo/base branch. Replacement preflight inspects the live worktree, refuses uncommitted changes and commits genuinely ahead of the current target/base branch, allows a clean behind-only worktree, resets the recycled worktree to the base branch, and spawns the replacement in that path. Do not treat sidebar or `takode info` ahead/behind counts as the safety authority when they are surprising, because they may use a different session diff base; use replacement preflight or explicit current target-ref verification. It is not compatible with `--count > 1`, `--reviewer`, or `--no-worktree`.

Workers run on your own machine by default, also when you run on a remote host. Use `--host <name> --cwd <checkout on that machine>` to run one on another machine: a registered host (`takode host list`) or the coordinator's machine by its name. Use another machine only when the work needs it. A worker on a machine other than yours gets a worktree from its own clone there, based on your branch, and its port target stays your checkout. When that target is a shared remote branch with a saved landing gate (`takode land gate show`), the worker lands through the landing queue from its own machine (`takode land submit`, see `/port-changes`). Otherwise it does not port: it hands its commits over with `takode bundle send` and reports a bundle ID. Have a worker on your checkout's machine run `takode bundle fetch <id>`, cherry-pick the printed range and land it under the normal port lease, gate and push rules. On your own machine, with or without `--host`, the worker's base and port target are your checkout's branch when it spawns from your checkout, and otherwise the `--cwd` checkout's branch. A `--cwd` in another repository than yours (on any machine) gets that checkout's branch as base and port target too; when that branch is not on `origin` (a repository without a remote, or an unpushed branch), the worker lands its commits in that checkout without a push, and work-to-memory records them there.

With `--track <name>` the worker instead starts from, diffs against and lands into a track's integration branch (`takode track list`; when to declare one is in the leader-dispatch skill, "Tracks"). The track sets the checkout and machine, so `--track` cannot be combined with `--cwd`, `--host`, `--no-worktree` or `--reviewer`; add it to `--replace-worktree-worker` to reuse a worker for track work.

Routine dispatch should use compact plain-text output, not spawn `--json`. If structured spawn output is needed for a script, compact JSON is the default and bulky session fields require `--details` or `--include <field>`.

Use `takode spawn --leader` only when the user asks you to create another leader, such as a replacement leader on another machine. The new leader is your peer, not a herded worker: it gets no worktree and lands in your session space and memory space. `--session-space <name|id>` or `--memory-space <slug>` place it elsewhere. `--host` and `--cwd` work as for workers. It cannot be combined with `--count`, `--reviewer`, `--replace-worktree-worker` or `--fixed-name`. Do not call `/api/sessions/create` directly to create leaders.

### `takode rename <session> <name>`

Rename a session.

```bash
takode rename 5 "Auth refactor worker"
```

### `takode interrupt <session>`

Interrupt a worker's current turn (sends SIGTERM).

**Interrupt ≠ archive.** Interrupting only halts the worker's current turn -- the session stays active, its history and worktree are intact, and you can send it new work immediately. `takode archive` is a completely separate operation that removes the session from your active herd. Never tell the user you "archived" a session when you only interrupted it.

```bash
takode interrupt 2
```

### `takode answer <session> [--message <msg-id> | --target <id>] <response>` / `--stdin`

Answer a worker's pending question, `needs-input` clarification prompt, or plan approval request.

```bash
takode answer 2 --message 41 1                          # pick option 1 for msg [41]
takode answer 2 --message 41 "custom answer"           # free text reply to msg [41]
takode answer 2 --message 52 approve                   # approve the plan shown in msg [52]
takode answer 2 --target req_abc reject "add error handling" # target an exact pending id
```

Use this when a worker or reviewer asked a clarification question through `takode notify needs-input` and is waiting on you. If you can resolve the question from existing context, answer it directly. If the question reveals genuine ambiguity you cannot resolve, ask the user with `takode notify needs-input`, putting the decision context in its context, with a short summary and suggested replies (User notifications in your instructions), and do not advance that quest until the ambiguity is resolved.

### `takode board [show|detail|set|advance|rm]`

Quest Journey work board. See [board-usage.md](board-usage.md) for full usage and coordination patterns.

```bash
takode board show
takode board show --full
takode board detail q-12
takode board set <quest-id> [--worker N] [--status STATE] [--wait-for q-X,#Y,free-worker]
takode board advance <quest-id>
takode board rm <quest-id> [<quest-id> ...]
takode board rm <quest-id> --leader <session> --reason "<why>"   # stale row on a paused/archived leader
```

For queued rows, `--wait-for` accepts one comma-separated value containing multiple blockers, such as `--wait-for q-1143,q-1139` or `--wait-for q-1143,#12,free-worker`. Use that directly when multiple quest, session, or capacity blockers apply.

## Session Identification

Commands accept multiple formats:
- **Integer number**: `1`, `3`, `5` -- the short form from `takode list`
- **UUID prefix**: `abc123` -- first chars of the full UUID
- **Full UUID**: `550e8400-e29b-41d4-a716-446655440000`

Prefer integer numbers -- they're stable within a server session and easy to type.

## Session Naming

Sessions start with random names and auto-rename on first message and turn completion. Quest claiming changes the session name to the quest title and pauses auto-naming while the quest is active. Only use `--fixed-name` for reviewer sessions -- regular workers should rely on auto-naming from their quest.

When referencing sessions, use session numbers (`#107`) which are stable -- names can change.

## Disconnected Sessions

A `✗ disconnected` session just means its CLI process was killed (usually by the idle manager). The session history, worktree, and quest claim are fully intact. **Do not avoid disconnected sessions** -- if one is the right fit for a task, use it. `takode send` auto-relaunches the CLI before delivering the message, so no extra reconnect step is needed.

If a quest is still active on the board and its worker or reviewer is `idle` or `disconnected`, treat that as a potential stall signal rather than an automatic wait state. Check the quest phase and send the next legal instruction if progress has stalled; `takode send` will auto-relaunch disconnected sessions. Idle or disconnected sessions with active timers may still be healthy, so use timer visibility in `takode` outputs as part of that judgment rather than assuming every idle/disconnected row is stalled. An idle Claude worker may also be waiting on its own background command, which resumes it when it finishes. The board's `board_stalled` alert already treats timers, resource-lease queues and background jobs under 30 minutes (or, for a command started with `--notify-after`, until its estimate) as legitimate waits, and names the job when one runs longer.

When a quest in Work has to wait on something no `--wait-for` value covers, such as a machine coming back online, an outside process finishing or a later time, let the assigned worker own the wait: ask it to set its own `takode timer` that checks the condition and reports (with `--check` when a command can test it, so the worker sleeps until it passes), instead of watching with a leader timer. The stall check counts only the worker's own waits, so a worker idling under your timer gets `board_stalled` after a few minutes. If that alert arrives for a quest you know is waiting this way, have the worker take over the timer rather than treating the quest as stuck. When the condition is something only the user can do, such as Restart Server, the timer alone is not enough: also ask the user for it right away with `takode notify needs-input`, naming the quests it blocks. The timer notices when it is done; the prompt makes sure the user knows to do it.

## Archiving Sessions

Keep your herd within your **worker-slot limit**, which depends on your backend and is set in Settings (by default 8 for Claude and Antigravity leaders, 5 for Codex leaders). The limit is a ceiling, not a target: parallelize only when work dependencies allow it. Reviewers can be herded for routing, but they do **not** use worker slots. **Never archive proactively.** Only reclaim capacity when you are at your worker-slot limit AND need to spawn a new worker. Use the worker-slot summary from `takode list` / `takode spawn` directly -- do **not** infer slot usage from the raw total. Archiving reviewers does **not** free worker-slot capacity. Idle and disconnected worker sessions retain valuable context -- keep them until you actually need the slot. Prefer `takode spawn --replace-worktree-worker <session> ...` over archive-then-spawn when replacing an owned completed worktree worker for the same repo/base branch; a clean worktree that is only behind the current target/base branch is reclaimable, while uncommitted changes or commits genuinely ahead of that target must be preserved first. Otherwise choose the worker least likely to be reused -- typically the one whose work is most complete, least related to upcoming tasks, or oldest. Archived sessions' conversation history remains readable via `takode peek`, `takode read`, and the Takode UI, but that history does not preserve uncommitted work from a deleted worktree.

## Tips

- **Use `peek` over `read`** to protect your context window -- peek gives truncated summaries. Drill into specific messages with `read` only when the summary isn't enough. Paginate long messages with `--offset`/`--limit`.
- **Verify spawn settings.** After `takode spawn`, check the output to confirm worktree and other settings match your intent. Never use `--no-worktree` unless the user explicitly requests it or the project instructions require it.
- **Mixed backends work seamlessly.** The `takode` CLI talks to the Companion server, not to any backend directly. You can orchestrate both Claude Code and Codex sessions from either backend.
- **Board immediately.** When you intend to manage a quest (dispatch, review, port), put it on the work board right away (`takode board set`), even if it's QUEUED with `--wait-for`. The board is the tracking mechanism -- never rely on memory for follow-up dispatch. Exception: if the user only asked you to create/file the quest without dispatching, just create it and wait for their go-ahead.
- **Reconcile active rows after restarts/context reloads.** After a server restart, context compaction, or any manual state refresh, immediately compare `takode board show` and `takode list`. If an active board row has an `idle` or `disconnected` worker/reviewer, decide whether the quest is genuinely waiting or whether you need to send the next-phase instruction now.
- **Batch related messages.** If you need to send context + instructions to a worker, send it as one message rather than multiple.
- **Don't interrupt idle workers.** `takode interrupt` halts the worker's current turn. Only use it to redirect active work. Workers that finished a quest are already idle -- don't interrupt them unnecessarily.
- **One task at a time per worker.** Don't send an unrelated new task to a busy worker. Mid-task steering (scope refinement, corrections, urgent interventions) is fine.
- **Don't repeat corrections.** Before sending a correction to a busy worker, check if you already sent one in the current turn. If yes, wait for the turn to end and evaluate whether the worker incorporated it.
- **For urgent mid-turn redirections:** interrupt the worker first (`takode interrupt`), wait for the interruption herd event, check its conversation to understand where it stopped, then send the corrected instructions as a fresh message.
