import { INPUT_TRACE_HELP } from "./takode-input-trace.js";
import { UI_HELP } from "./takode-ui.js";
import {
  LEASE_ACQUIRE_HELP,
  LEASE_CONFIGURE_HELP,
  LEASE_HELP,
  LEASE_RELEASE_HELP,
  LEASE_RENEW_HELP,
  LEASE_STATUS_HELP,
  LEASE_WAIT_HELP,
} from "./takode-lease.js";
import { LEASE_RUN_HELP } from "./takode-lease-run.js";
import { stripHelpFlags, TIMER_CREATE_GUIDANCE } from "./takode-core.js";
import { SLACK_HELP } from "./takode-misc-commands.js";
import { RECORD_DELIVERY_HELP } from "./takode-record-delivery.js";
import { DELIVERY_TARGET_HELP } from "./takode-delivery-target.js";
import { PORT_HELP } from "./takode-port.js";
import { FILE_RESOLVE_HELP } from "./takode-file-resolve.js";
import { REPORT_HELP } from "./takode-report.js";
import { REVIEW_HELP } from "./takode-review.js";
import { VISUAL_HELP } from "./takode-visual.js";
import { ARTIFACT_HELP } from "./takode-artifact.js";
import { TOPIC_HELP } from "./takode-topic.js";
import { SCRIBE_HELP } from "./takode-scribe.js";
import { YOUR_MOVE_HELP } from "./takode-your-move.js";
import { ATTENTION_HELP } from "./takode-attention.js";
import { THREAD_HANDOFF_HELP } from "./takode-thread-handoff.js";
import {
  BOARD_ADVANCE_HELP,
  BOARD_DETAIL_HELP,
  BOARD_HELP,
  BOARD_NOTE_HELP,
  BOARD_PRESENT_HELP,
  BOARD_PROMOTE_HELP,
  BOARD_PROPOSE_HELP,
  BOARD_REPLACE_WORK_EVIDENCE_HELP,
  BOARD_REVISE_HELP,
  BOARD_RM_HELP,
  BOARD_SET_HELP,
  BOARD_WORK_TO_MEMORY_HELP,
} from "./takode-board.js";
import { SPAWN_FLAG_USAGE } from "./takode-orchestration-commands.js";
import { PERMISSION_GET_HELP, PERMISSION_HELP, PERMISSION_SET_HELP } from "./takode-permission-commands.js";
import { WORKTREE_CLEANUP_HELP } from "./takode-worktree-cleanup.js";
import { WORKTREE_HELP } from "./takode-worktree.js";
import { TRACK_HELP } from "./takode-track.js";
import { BATCH_HELP } from "./takode-batch.js";
import { BUNDLE_HELP } from "./takode-bundle-commands.js";
import { LAND_GATE_HELP, LAND_HELP } from "./takode-land.js";
import { EXEC_HELP } from "./takode-exec.js";
import { RUN_HELP } from "./takode-run.js";

const HOST_HELP = `Usage: takode host <add|list|remove> ...

Register the machines that may run sessions for this Takode server. Each
machine runs \`takode node\`, which connects out to this server.

  takode host add <name> [--coordinator-url <url>] [--json]
      Register a machine and print its token (shown once) and the command
      that starts the helper there.
  takode host list [--json]
      List registered machines with their online status.
  takode host remove <name>
      Remove a machine; its token stops working at once.`;

const USER_CONTENT_HELP = `Usage: takode user-content <status|import|take-over|remove-skills> ...

The user's instructions and skills that Takode keeps once on the coordinator
and delivers to every machine. Load the \`takode-user-content\` skill before
using these; import, take-over and remove-skills change the user's files and
need the user's approval (each replaced or moved entry is backed up).

  takode user-content status [--json]
      Store location; per machine, what waits for approval and what it holds
      that the store lacks; import previews while the store is empty.
  takode user-content import --machine <name>
      Fill the empty store from that machine's files and let Takode manage them.
  takode user-content take-over --machine <name>
      Replace that machine's waiting files and skills with the store's.
  takode user-content remove-skills --machine <name> [<skill>...] [--dangling]
      Move the user's own skill entries (or links that point nowhere) out of
      that machine's skill folders into a backup folder.

<name> is a machine name from takode host list, or "this" for the server's machine.`;

const BACKUP_HELP = `Usage: takode backup <status|set-repo|set-machine|off|run|test|restore> ...

Backups of this server's data (quests, memory, settings, to-dos, the Library,
the user's instructions and skills) about once an hour, to a private Git
repository and/or a Git repository on one of the user's machines (kept up to
date while that machine is online), with a restore test once a week. See
docs/backups.md in the Takode repository; an agent there can set one up.

  takode backup status [--json]
      Destinations, the last backup, machine copy and restore test, failures.
  takode backup set-repo <git-url>
      Back up to this repository (the user's choice); a backup starts.
  takode backup set-machine <machine> <folder>
      Keep a copy in a Git repository at <folder> on a registered machine
      (the user's choice); created there if the folder is new or empty.
  takode backup off [--repo | --machine]
      Stop backing up (to one destination); existing copies are kept.
  takode backup run | test
      Start a backup, or a restore test, now.
  takode backup restore --repo <git-url or path> --to <empty folder> [--slug <server slug>]
      Rebuild a .companion folder and its memory repos from a backup copy,
      without a server. Touches nothing live; docs/backups.md says how to
      put it in place.`;

const OPENAI_TEST_KEY_HELP = `Usage: takode openai-test-key [--json]

Print the OpenAI key for tests and experiments that the user set in Settings >
API Keys > OpenAI Test Key for Agents. Use it for every paid OpenAI call an agent makes
(validation slots, probe scripts, experiments); never use the live server's
key. Pass it straight into the command so it stays out of the transcript:

  OPENAI_API_KEY="$(takode openai-test-key)" bun my-probe.ts

Fails when no test key is set; ask the user to add one rather than falling
back to another key.

Options:
  --json  Print { "apiKey", "baseUrl" } (apiKey null when unset)`;

const GEMINI_TEST_KEY_HELP = `Usage: takode gemini-test-key [--json]

Print the Gemini API key for tests and experiments that the user set in
Settings > API Keys > Gemini Test Key for Agents. Use it for every paid Gemini
call an agent makes (validation slots get it as GEMINI_API_KEY, probe scripts,
experiments); never use the live server's key. Pass it straight into the
command so it stays out of the transcript:

  GEMINI_API_KEY="$(takode gemini-test-key)" bun my-probe.ts

Fails when no test key is set; ask the user to add one rather than falling
back to another key.

Options:
  --json  Print { "apiKey" } (null when unset)`;

const LIST_HELP = `Usage: takode list [--herd|--active|--all] [--tasks] [--json]

List sessions.

Options:
  --herd    Show only sessions herded by you
  --active  Show all unarchived sessions
  --all     Include archived sessions
  --tasks   Include recent task history in each row
  --json    Output JSON
`;

const SEARCH_HELP = `Usage: takode search <query> [--all] [--json]

Search sessions by name, task, branch, path, repo, keyword, and user-message content.

Options:
  --all   Include archived sessions
  --json  Output JSON
`;

const ACTIVITY_HELP = `Usage: takode activity [--since <time>] [--until <time>] [--space <names>|all] [--full] [--json]

Show the user's activity in a time window: every message the user typed by hand and
every final message the user was shown, as one narrative per session thread. A leader's
answers are its explicit answers: those that name the user's messages, and new results
that name none (marked "new result"); elsewhere the last reply of a turn answers the
messages sent during it. Published takode reports are listed as reports. A message
outside the window is still listed when it answers, or is answered by, one inside it.

Each message shows its history index: open it with takode read <session> <index>, and
its quest with quest show q-N. Sessions archived before the server last started are
read from disk, which can take a few seconds.

Options:
  --since <time>    Window start (default: 24h ago)
  --until <time>    Window end (default: now)
                    Times: a duration ago (30m, 6h, 2d), today, yesterday (local midnight),
                    a local date (2026-10-10), a date and time, or epoch milliseconds
  --space <names>   Comma-separated session spaces, or all. From a session, the default is
                    that session's own space; elsewhere, all spaces
  --full            Whole messages instead of the first 1,000 characters
  --json            Structured output: { since, until, spaces, threads: [{ session,
                    sessionId, sessionName, space, thread?, messages: [{ role (user,
                    answer or report), index, at, text, chars? (full length when
                    shortened), images?, to? (indexes an answer answers; absent on a
                    new result and a report) }] }] }
`;

const INFO_HELP = `Usage: takode info <session> [--json] [--details | --include <fields>]

Show detailed metadata for a session, including backend, git, quest, and timer state.

Options:
  --json              Output compact JSON
  --details           With --json, output the full session info payload
  --include <fields>  With --json, include opt-in bulky fields:
                      injectedSystemPrompt, taskHistory, tools, mcpServers, keywords,
                      codexPendingDeliveryDetails, codexContextWindowDiagnostics
`;

const LEADER_CONTEXT_RESUME_HELP = `Usage: takode leader-context-resume <session> [--json]

Recover the minimum leader/orchestrator context needed to resume safely after compaction or interruption.
`;

const TASKS_HELP = `Usage: takode tasks <session> [--json]

Show the high-level task outline for a session's conversation history.
`;

const TIMERS_HELP = `Usage: takode timers <session> [--json]

Show pending timers for a session.
`;

const SCAN_HELP = `Usage: takode scan <session> [--from N] [--until N] [--count N] [--thread main|q-N] [--context] [--json]

Scan session turns as collapsed summaries.

Options:
  --from <turn>   Start at turn N
  --until <turn>  Show turns ending before turn N
  --count <n>     Number of turns to show (default: 50)
  --thread <key>  Show only turns participating in main or q-N
  --context       Include reported usage at turn starts plus compact payload-size navigation hints
  --json          Output JSON
`;

const PEEK_HELP = `Usage: takode peek <session> [--from N] [--until N] [--count N] [--task N] [--turn N] [--turn-containing msg-id] [--thread main|q-N] [--show-tools] [--context] [--detail] [--turns N] [--json]

View session activity with progressive detail.
Turn lookups return up to --count messages (default 60). A containing-message page
includes that message; use the Prev/Next commands to page within the same turn.
Increase --count explicitly for more detail. An unfinished turn ends its navigation
range before the next turn without being marked complete.

Options:
  --context  Include reported usage at message starts plus compact payload-size navigation hints

Examples:
  takode peek 1
  takode peek 1 --turn 5
  takode peek 1 --turn 5 --context
  takode peek 1 --turn-containing 42
  takode peek 1 --thread q-123
  takode peek 1 --from 500 --count 50
  takode peek 1 --detail --turns 3
`;

const READ_HELP = `Usage: takode read <session> <history-index|uN> [--offset N] [--limit N] [--thread main|q-N] [--json]

Read one full message from a session. Leader source-envelope IDs such as u12
(human request) require the leader session argument because they are session-scoped.
`;

const GREP_HELP = `Usage: takode grep <session> <pattern> [--type user|assistant|result] [--count N] [--thread main|q-N] [--json]

Search within a session's messages using JavaScript regex matching.
Matches are listed oldest to newest; past --count (default 50), the newest are kept.
`;

const LOGS_HELP = `Usage: takode logs [--level warn,error] [--component name] [--session <id>] [--pattern text] [--regex] [--since time] [--until time] [--limit N] [--follow] [--json]

Query and tail structured Companion server logs.
`;

const LATENCY_HELP = `Usage: takode latency [--since <duration>] [--limit <n>] [--json]

Audit where time goes in quest, memory and takode CLI commands and in server
core actions such as Codex JSON-RPC requests. Reads this machine's latency logs,
so it works without a running server.

Each command row splits its mean run time into startup (runtime boot and module
load), local (CLI-side work), server (handler time) and transport (request time
outside the handler: connections, network, routing). Rows marked ! spend at
least 25ms on transport and more on transport than on actual work. Rows marked ?
had requests without server timing (an older server), so transport includes
server time there.

Options:
  --since <duration>  Time window, e.g. 1h, 24h or 7d (default 24h)
  --limit <n>         Rows per table (default 20)
  --json              Output all rows as JSON
`;

const EXPORT_HELP = `Usage: takode export <session> <path>

Export a session's full history to a text file.
`;

const SEND_HELP = `Usage: takode send <session> <message> [--forward <uN,...>] [--thread <main|q-N>] [--correction] [--json]
       takode send <session> --stdin [--forward <uN,...>] [--thread <main|q-N>] [--correction] [--json]
       takode send <session> --forward <uN,...> [--thread <main|q-N>] [--correction] [--json]

Send a message to a herded session, or to another leader session.
--forward passes on user messages written to you, by the IDs their tags show (id:uN), after
your optional message: the server inserts each one verbatim, marked as the user's words with
when they were written, with its comments and images. Use it instead of retyping them.
A leader's or a Scribe's busy state does not block delivery, so --correction is not needed for them.
Messages to a leader must name the receiving leader's thread with --thread: the quest the
message is about when that leader runs it or you are handing it over, otherwise main.
A quest that does not exist falls back to Main; the result says which thread was used.
If the session is not running, waits up to 20s for it to start and reports whether
the message was delivered. A message still queued after that shows the reason, and a
message_delivery herd event follows when it is delivered or fails.

Options:
  --stdin       Read the message body from stdin
  --forward     User messages to pass on, such as u12 or u12,u14
  --thread      The receiving leader's thread (main or q-N); required for leaders, not used for workers
  --correction  Send steering input to a currently running session
  --json        Output JSON
`;

const RECONNECT_HELP = `Usage: takode reconnect <session1,session2,...> [--json]
       takode reconnect --all [--json]

Start a fresh bounded process reconnect cycle for selected or all herded workers without sending a task message.
Connected, generating, paused, archived, unowned, and already-reconnecting sessions are safely skipped.

Options:
  --all   Target every worker currently herded by this leader
  --json  Output compact structured per-session results
`;

const PAUSE_HELP = `Usage: takode pause <session> [--json]

Emergency-hold a session. New inbound work is held until \`takode unpause\`.
`;

const UNPAUSE_HELP = `Usage: takode unpause <session> [--json]

Resume a paused session and release held inbound work.
`;

const GOAL_HELP = `Usage: takode goal <session> show|refresh|pause|resume|clear [--json]
       takode goal <session> set --text-file <path|-> [--budget <tokens>] [--replace] [--json]

Show or manually control Codex Goal state for a Codex-backed session.
Use --text-file - with a quoted heredoc to avoid a temporary file.
`;

const THREAD_HELP = `Usage: takode thread new "<name>" [--from <index>] [--topic "<topic>"] [--json]
       takode thread attach <quest-id|t-N> --message <index> [more-indices...] [--json]
       takode thread attach <quest-id|t-N> --range <start-end> [--json]
       takode thread attach <quest-id|t-N> --turn <turn> [--json]

Open a thread of your own (leaders), for a proposal or question that has no thread yet.
--from <index> starts it with the message that prompted it (another leader's, say),
by its index in your history as takode scan/peek/grep show it.

Associate existing history entries, however old, with a quest's or a thread's conversation for context only.
Original persisted messages are preserved; attach does not transfer unfinished responsibility.
Turn numbers match the visible turn numbers from takode scan/peek.
Message indices may be repeated after --message or comma-separated.

${THREAD_HANDOFF_HELP}
`;

const RENAME_HELP = `Usage: takode rename <session> <name> [--json]

Rename a session.
`;

const HERD_HELP = `Usage: takode herd [--force] <session1,session2,...> [--json]

Herd one or more worker sessions into your leader session.
`;

const UNHERD_HELP = `Usage: takode unherd <session> [--json]

Release a worker from your herd.
`;

const INTERRUPT_HELP = `Usage: takode interrupt <session> [--json]

Interrupt a worker's current turn without archiving it.
`;

const ARCHIVE_HELP = `Usage: takode archive <session> [--json]

Archive a herded session.
`;

const PENDING_HELP = `Usage: takode pending <session> [--json]

Show leader-answerable questions for a herded session, including
\`takode notify needs-input\` prompts and plan approvals.
`;

const ANSWER_HELP = `Usage: takode answer <session> [--message <msg-id> | --target <id> | --thread <main|q-N> | --quest <q-N>] <response> [--json]
       takode answer <session> [target options] --stdin [--json]

Read a multiline response with --stdin and a quoted heredoc, or --stdin < response.md.
Do not combine stdin and positional response text.

Answer a pending question, \`needs-input\` prompt, or approve/reject a pending plan.
`;

const SET_BASE_HELP = `Usage: takode set-base <session> <branch> [--json]

Set the diff base branch for a session.
`;

const REFRESH_BRANCH_HELP = `Usage: takode refresh-branch <session> [--json]

Refresh git branch info for a session after checkout, rebase, or other branch changes.
`;

const NOTIFY_HELP = `Usage: takode notify <category> <summary> [--thread <q-N|t-N> | --quest <q-N>] [--suggest <answer>]... [--json]
       takode notify needs-input <summary> [--context <markdown> | --context-file <path|->] [--answers <u1,u2>] [--no-checkpoint] [--thread <q-N|t-N> | --quest <q-N>] --question <prompt> [--suggest <answer>]... [--question <prompt> ...] [--json]
       takode notify list [--json]
       takode notify resolve <notification-id> [--json]

Categories:
  needs-input  User decision or information required
  waiting      Non-attention waiting or WIP status
  review       Ready for user review
  waiting      Transient non-user wait marker; not listed or resolved

Options:
  --context <markdown> Decision context, shown in the chat as a normal message before the question card
  --context-file <path|-> Read the decision context from a file, or '-' for stdin
  --answers <u1,u2>   Leaders only: earlier user messages the context answers
  --no-checkpoint     Leaders only: a quest question the work does not wait on (no User Checkpoint)
  --suggest <answer>  Suggested answer for needs-input notifications (repeat for each quick reply)
  --question <prompt> Add a separate needs-input question; following --suggest flags apply to that question

A needs-input prompt has two parts. The context (--context or --context-file,
Markdown, optional) explains the situation, findings, options, tradeoffs and
recommendation; it appears in the chat as a normal message right before the
question card. The question card shows only the summary, the --question prompts
and their suggested replies. This call is the whole decision surface: do not
explain the question again in a separate message. Simple questions need no
context. Use --context-file - with a quoted heredoc for multiline or
shell-sensitive text.

Leaders only: when the context responds to earlier user messages, name them with
--answers u12[,u13] so the context counts as your explicit answer to them. Use
it only when the context is the substantive response to that request, not when
requested delivered work is still owed.

Leaders only: a question in a quest's thread, while your board has that quest in
Work, puts the quest into User Checkpoint until all such questions are resolved;
Takode links the question to the board row and returns the quest to Work after
the last one is resolved. Add --no-checkpoint when the work does not wait on the
question: it then shows as an open question without pausing Work. To stop an
already-posted question blocking, run takode board set q-N --clear-wait-for-input
(or --wait-for-input with the questions that should still block); it stays open.
A planned User Checkpoint left that way, or with board set --status WORKING,
while its questions are open is not used up: Takode resumes the Work after it
and puts the planned checkpoint back after that Work.

Whenever you ask the user a question, include concise suggested replies with
--suggest so the UI can render convenient response buttons. When the question
names discrete options, give one reply per named option, including options you
do not recommend, so the buttons match the options described. For a binary
question, provide both choices; for an open question, suggest one or two likely
answers. Each reply must be 32 characters or less, so use a short label that
matches how the context names the option. These are shortcuts, not preselected
answers or authorization; custom replies must remain available, so open-ended
alternatives such as a custom value need no button. With multiple --question
flags, provide replies after each question.
`;

const WORKER_STREAM_HELP = `Usage: takode worker-stream [--text <report> | --text-file <path|->] [--json]

With text, preserve an optional report as phase-scoped agent feedback for your current Work
and notify the leader with a compact preview and source link. No acknowledgment is required.
Reports do not grant approval or complete Work. Use --text-file - with a quoted heredoc for stdin.
Without text, stream the current worker/reviewer turn activity as an internal herd checkpoint.
`;

const PHASES_HELP = `Usage: takode phases [--json]

List available Quest Journey phases from phase metadata, including exact leader/assignee brief paths.
`;

const BRANCH_HELP = `Usage: takode branch <status|set-base> ...

Branch info and management for the current session.

Subcommands:
  status                  Show current branch, diff base, and ahead/behind state
  set-base <branch>       Set the current session's diff base branch
`;

const BRANCH_STATUS_HELP = `Usage: takode branch status [--json]

Show current branch, diff base, and ahead/behind status for the current session.
`;

const BRANCH_SET_BASE_HELP = `Usage: takode branch set-base <branch> [--json]

Set the current session's diff base branch.
`;

const TODO_HELP = `Usage: takode todo <command> ...

Personal durable to-dos for the user. This is separate from Questmaster quests and from a model's ephemeral TodoWrite checklist.

Read commands:
  list [--status todo,doing,done] [--category <id|name>] [--search <text>]
       [--completed-on YYYY-MM-DD] [--timezone <IANA>] [--include-archived] [--json]
  show <td-id> [--json]
  find (--link <url> | --quest <q-id>) [--include-archived] [--json]
  category list [--include-archived] [--json]

Mutation commands:
  add [markdown] [--markdown-file <path|->] [--source <where it came from>] [--category <id|name>]
      [--status todo|doing|done] [--due <YYYY-MM-DD[THH:MM]>] [--before <td-id>|--after <td-id>]
      [--authorized-by <human-message-index>] [--json]
  edit <td-id> [--markdown <text> | --markdown-file <path|->] [<approval> | --why <reason>] [--json]
  status <td-id> <todo|doing|done> [<approval> | --why <reason>] [--json]
  due <td-id> (<YYYY-MM-DD> [HH:MM] | clear) [<approval> | --why <reason>] [--json]
  move <td-id> [category] [--before <td-id>|--after <td-id>] [<approval>] [--json]
  archive <td-id> [<approval> | --why <reason>] [--json]
  restore <td-id> [<approval>] [--json]
  link|unlink <td-id> <q-id>... [--json]
  category create|rename|archive|restore ... [<approval>] [--json]
  category move <category> (--before <category> | --after <category>) [<approval>] [--json]

  <approval> is --authorized-by <human-message-index> or --standing-approval "<where it is written>: <the rule>".
  --why "<what made it stale>" marks a stale fix (see Authorization).

Authorization:
  Reads are open to authenticated Takode sessions. Low-risk changes, which cannot make the user lose track of anything, need no approval: adding a to-do, edits that only add text (the title stays and every existing line is kept), giving a to-do its first due date, linking or unlinking quests, setting status to todo or doing, and restoring an archived item or category. An agent adding a to-do on its own must say where it came from with --source, mention it in its report with the printed link, and first check the list, including archived items, so it neither duplicates one nor re-adds one the user archived.
  Every other change is refused unless the user approved it: describe it to them, linking the to-do, and pass their reply's message index with --authorized-by; or, when a written standing approval from the user covers it (in your skill, the user's instructions, or a memory note recording the user's decision), cite it with --standing-approval and mention the change and the approval in your report. Cite only text the user wrote or explicitly approved, never infer one, and never write or widen a standing approval yourself. The citation is recorded with the change and shown to the user. UI actions are user-authorized.
  Stale fixes: when later events clearly made a to-do stale or inaccurate (the plan changed, the deadline moved, it was done or superseded elsewhere), you may reword it, change or clear its due date, mark it Done or archive it without asking, with --why saying what changed. Takode keeps what the change replaced and shows it in the to-do's sheet with an Undo for the user; report each such change to the user with the to-do's link. Be more careful with to-dos the user wrote or edited (show tells who added and last changed one): when anything about what the user meant is ambiguous, ask instead of assuming your reading. Moves, reordering and category changes are not stale fixes.

Due dates:
  A due date, optionally with a time, is in the user's local time zone. Current Todo and Doing items past it are overdue: the UI highlights them and counts them on the To-dos button, and list/show mark them OVERDUE. A date without a time is overdue from the next day. Changing or clearing an existing due date needs approval, unless it is a stale fix (--why).

Links:
  Mention to-dos as \`[title](todo:td-12)\`; the link opens a preview. add and show print ready-to-paste links.

Quest links:
  A to-do can link related quests as metadata (many-to-many). Links are informational only: a quest's progress never changes a to-do's status, so judge whether the to-do is done and change it yourself when authorized. list shows each linked quest's current status, show adds titles, \`find --quest\` lists the to-dos linked to a quest, and \`quest show\` lists them too. Linking and unlinking are low-risk changes an agent may make on its own judgment.

Markdown and ordering:
  Each item is one Markdown body: the first non-empty line is its derived title and later lines are collapsible details. Prefer --markdown-file (use \`-\` for stdin) for links or shell-sensitive content. Legacy --title-file/--details-file inputs remain compatibility aliases. Use --before/--after for active Todo/Doing order; Done remains grouped by completion time. Categories show in the order the user arranged them (category list prints it; Inbox moves like any other). A category can be archived once it has no open to-dos; its Done to-dos stay in it. Default list/find output is compact; show and explicit JSON reveal the raw body and provenance.
`;

const TIMER_HELP = `Usage: takode timer <create|list|cancel> ...

Session-scoped timers for the current session.

Subcommands:
  create <title> [--desc <description> | --desc-file <path|->] [--thread main|q-N] --in|--at|--every <spec> [--check <command> [--host <machine>] [--wake-every <N>]]
  list
  cancel <timer-id>

${TIMER_CREATE_GUIDANCE}
`;

const TIMER_CREATE_HELP = `Usage: takode timer create <title> [--desc <description> | --desc-file <path|->] [--thread main|q-N] --in|--at|--every <spec> [--check <command> [--host <machine>] [--wake-every <N>]]

Create a session-scoped timer.

Checks (with --every, at least 1m):
  --check <command>   Run this at each tick instead of waking you. Exit 0 wakes you and ends the timer;
                      any other result waits for the next tick. It runs once now: a check that cannot run
                      is refused, and one that already passes creates no timer.
  --host <machine>    Machine the check runs on (default: this session's machine, in its folder).
  --wake-every <N>    Also wake you with the latest result after N checks that did not pass (default 10).
  Checks run in your login shell like takode exec and are stopped after 2 minutes. They run as your session,
  so a check may call takode or quest (takode host list, quest status q-N).

${TIMER_CREATE_GUIDANCE}

Examples:
  takode timer create "Check build health" --desc "Inspect the latest failing shard if red." --in 30m
  takode timer create "Deploy reminder" --at 3pm
  takode timer create "Refresh context" --desc "Summarize new blockers since the last run." --every 10m
  takode timer create "Wave 1 at Harbor" --every 5m --host cobalt --check 'grep -q "harbor: passed" ~/logs/build.log' --desc "Launch the GPT-5.6 run on wave 1."
  takode timer create "Cobalt load high" --every 10m --host cobalt --check 'awk "{exit !(\\$1 > 60)}" /proc/loadavg' --wake-every 12
`;

const TIMER_LIST_HELP = `Usage: takode timer list

List active timers for the current session.
`;

const TIMER_CANCEL_HELP = `Usage: takode timer cancel <timer-id>

Cancel a session-scoped timer.
`;

export function printCommandHelp(command: string, argv: string[]): boolean {
  const args = stripHelpFlags(argv);
  switch (command) {
    case "list":
      console.log(LIST_HELP);
      return true;
    case "search":
      console.log(SEARCH_HELP);
      return true;
    case "activity":
      console.log(ACTIVITY_HELP);
      return true;
    case "artifact":
      console.log(ARTIFACT_HELP);
      return true;
    case "topic":
      console.log(TOPIC_HELP);
      return true;
    case "scribe":
      console.log(SCRIBE_HELP);
      return true;
    case "your-move":
      console.log(YOUR_MOVE_HELP);
      return true;
    case "attention":
      console.log(ATTENTION_HELP);
      return true;
    case "info":
      console.log(INFO_HELP);
      return true;
    case "leader-context-resume":
      console.log(LEADER_CONTEXT_RESUME_HELP);
      return true;
    case "report":
      console.log(REPORT_HELP);
      return true;
    case "review":
      console.log(REVIEW_HELP);
      return true;
    case "visual":
      console.log(VISUAL_HELP);
      return true;
    case "file-resolve":
      console.log(FILE_RESOLVE_HELP);
      return true;
    case "spawn":
      console.log(SPAWN_FLAG_USAGE);
      return true;
    case "tasks":
      console.log(TASKS_HELP);
      return true;
    case "timers":
      console.log(TIMERS_HELP);
      return true;
    case "scan":
      console.log(SCAN_HELP);
      return true;
    case "peek":
      console.log(PEEK_HELP);
      return true;
    case "read":
      console.log(READ_HELP);
      return true;
    case "grep":
      console.log(GREP_HELP);
      return true;
    case "logs":
      console.log(LOGS_HELP);
      return true;
    case "input-trace":
      console.log(INPUT_TRACE_HELP);
      return true;
    case "ui":
      console.log(UI_HELP);
      return true;
    case "latency":
      console.log(LATENCY_HELP);
      return true;
    case "export":
      console.log(EXPORT_HELP);
      return true;
    case "send":
      console.log(SEND_HELP);
      return true;
    case "reconnect":
      console.log(RECONNECT_HELP);
      return true;
    case "pause":
      console.log(PAUSE_HELP);
      return true;
    case "unpause":
      console.log(UNPAUSE_HELP);
      return true;
    case "goal":
      console.log(GOAL_HELP);
      return true;
    case "thread":
      console.log(THREAD_HELP);
      return true;
    case "rename":
      console.log(RENAME_HELP);
      return true;
    case "herd":
      console.log(HERD_HELP);
      return true;
    case "unherd":
      console.log(UNHERD_HELP);
      return true;
    case "interrupt":
      console.log(INTERRUPT_HELP);
      return true;
    case "archive":
      console.log(ARCHIVE_HELP);
      return true;
    case "worktree-cleanup":
      console.log(WORKTREE_CLEANUP_HELP);
      return true;
    case "worktree":
      console.log(WORKTREE_HELP);
      return true;
    case "track":
      console.log(TRACK_HELP);
      return true;
    case "batch":
      console.log(BATCH_HELP);
      return true;
    case "host":
      console.log(HOST_HELP);
      return true;
    case "exec":
      console.log(EXEC_HELP);
      return true;
    case "run":
      console.log(RUN_HELP);
      return true;
    case "bundle":
      console.log(BUNDLE_HELP);
      return true;
    case "user-content":
      console.log(USER_CONTENT_HELP);
      return true;
    case "openai-test-key":
      console.log(OPENAI_TEST_KEY_HELP);
      return true;
    case "gemini-test-key":
      console.log(GEMINI_TEST_KEY_HELP);
      return true;
    case "backup":
      console.log(BACKUP_HELP);
      return true;
    case "land":
      console.log(args[0] === "gate" ? LAND_GATE_HELP : LAND_HELP);
      return true;
    case "pending":
      console.log(PENDING_HELP);
      return true;
    case "answer":
      console.log(ANSWER_HELP);
      return true;
    case "set-base":
      console.log(SET_BASE_HELP);
      return true;
    case "refresh-branch":
      console.log(REFRESH_BRANCH_HELP);
      return true;
    case "notify":
      console.log(NOTIFY_HELP);
      return true;
    case "worker-stream":
      console.log(WORKER_STREAM_HELP);
      return true;
    case "phases":
      console.log(PHASES_HELP);
      return true;
    case "port":
      console.log(PORT_HELP);
      return true;
    case "board": {
      const sub = args[0];
      if (!sub || sub === "show") {
        console.log(BOARD_HELP);
      } else if (sub === "detail") {
        console.log(BOARD_DETAIL_HELP);
      } else if (sub === "set" || sub === "add") {
        console.log(BOARD_SET_HELP);
      } else if (sub === "revise") {
        console.log(BOARD_REVISE_HELP);
      } else if (sub === "propose") {
        console.log(BOARD_PROPOSE_HELP);
      } else if (sub === "present") {
        console.log(BOARD_PRESENT_HELP);
      } else if (sub === "promote") {
        console.log(BOARD_PROMOTE_HELP);
      } else if (sub === "note") {
        console.log(BOARD_NOTE_HELP);
      } else if (sub === "record-work-delivery") {
        console.log(RECORD_DELIVERY_HELP);
      } else if (sub === "approve-delivery-target" || sub === "delivery-targets") {
        console.log(DELIVERY_TARGET_HELP);
      } else if (sub === "work-to-memory") {
        console.log(BOARD_WORK_TO_MEMORY_HELP);
      } else if (sub === "replace-work-evidence") {
        console.log(BOARD_REPLACE_WORK_EVIDENCE_HELP);
      } else if (sub === "advance") {
        console.log(BOARD_ADVANCE_HELP);
      } else if (sub === "advance-no-groom") {
        console.log("`takode board advance-no-groom` was removed. Use the active v2 Work -> Memory flow.");
      } else if (sub === "rm") {
        console.log(BOARD_RM_HELP);
      } else {
        console.log(BOARD_HELP);
      }
      return true;
    }
    case "branch": {
      const sub = args[0];
      if (!sub) {
        console.log(BRANCH_HELP);
      } else if (sub === "status") {
        console.log(BRANCH_STATUS_HELP);
      } else if (sub === "set-base") {
        console.log(BRANCH_SET_BASE_HELP);
      } else {
        console.log(BRANCH_HELP);
      }
      return true;
    }
    case "todo":
      console.log(TODO_HELP);
      return true;
    case "slack":
      console.log(SLACK_HELP);
      return true;
    case "timer": {
      const sub = args[0];
      if (!sub) {
        console.log(TIMER_HELP);
      } else if (sub === "create") {
        console.log(TIMER_CREATE_HELP);
      } else if (sub === "list") {
        console.log(TIMER_LIST_HELP);
      } else if (sub === "cancel") {
        console.log(TIMER_CANCEL_HELP);
      } else {
        console.log(TIMER_HELP);
      }
      return true;
    }
    case "lease": {
      const sub = args[0];
      if (!sub) {
        console.log(LEASE_HELP);
      } else if (sub === "configure") {
        console.log(LEASE_CONFIGURE_HELP);
      } else if (sub === "acquire") {
        console.log(LEASE_ACQUIRE_HELP);
      } else if (sub === "wait") {
        console.log(LEASE_WAIT_HELP);
      } else if (sub === "status" || sub === "list") {
        console.log(LEASE_STATUS_HELP);
      } else if (sub === "renew" || sub === "heartbeat") {
        console.log(LEASE_RENEW_HELP);
      } else if (sub === "release") {
        console.log(LEASE_RELEASE_HELP);
      } else if (sub === "run") {
        console.log(LEASE_RUN_HELP);
      } else {
        console.log(LEASE_HELP);
      }
      return true;
    }
    case "permission": {
      const sub = args[0];
      if (!sub) {
        console.log(PERMISSION_HELP);
      } else if (sub === "get") {
        console.log(PERMISSION_GET_HELP);
      } else if (sub === "set") {
        console.log(PERMISSION_SET_HELP);
      } else {
        console.log(PERMISSION_HELP);
      }
      return true;
    }
    default:
      return false;
  }
}

export function printUsage(): void {
  console.log(`
Usage: takode <command> [options]

Commands:
  list     List sessions (--active: all, --herd: herded only, --all: include archived)
  search   Search sessions via server-side ranking (available to all sessions)
  activity The user's messages and the answers to them in a time window
  info     Show detailed metadata for a session
  leader-context-resume  Recover compact leader/orchestrator context for a session
  file-resolve  Resolve paths or file links against a session filesystem context
  report        Publish an exact Markdown file as an annotatable chat report
  review        Publish a guided review of a git range (questions first, then a tour)
  visual        Preview a visual block at phone and desktop size before publishing it
  artifact      List and read saved artifacts (drafts, reports, figures, visuals, reviews) and their versions
  topic         Library topics: file quests by subject and read topic pages
  scribe        The leader's Scribe that keeps topic pages: status, instructions, pause
  your-move     Threads whose next step is the user's, across leaders; clear one once it's settled, list cleared ones
  attention     Everything waiting on the user, in the assistant order of their Needs attention list
  spawn    Create and auto-herd new worker sessions
  tasks    Show a session task outline (available to all sessions)
  timers   Inspect pending timers for a session
  scan     Scan session turns (collapsed summaries, paginated)
  peek     View session activity (available to all sessions)
  read     Read a full message (available to all sessions)
  grep     Search within a session's messages (JS regex, case-insensitive)
  logs     Query and tail structured server logs
  input-trace  Read automatically saved input diagnostics
  ui       How the user uses the UI: steps, counts and marked moments from the UI log
  latency  Audit CLI command and server action latency (startup, work, transport)
  export   Export full session history to a text file
  send     Send a message to a herded session
  reconnect  Reconnect selected or all herded workers without sending messages
  pause    Emergency-hold new inbound work for a session
  unpause  Resume a paused session and release held work
  goal     Show or manually control Codex Goal state
  thread          Attach prior context or hand off Main obligations to a quest
  rename   Rename a session (e.g. takode rename 5 My Session Name)
  herd     Herd sessions (e.g. takode herd 5,6,7 or takode herd --force 5)
  unherd   Release a session from your herd (e.g. takode unherd 5)
  interrupt  Interrupt a worker's current turn (e.g. takode interrupt 5)
  archive  Archive a herded session (e.g. takode archive 5)
  port             Track private review, squashed commits, and exact port receipts
  worktree-cleanup  List or retry archived worktree cleanup
  worktree         Register and inspect auxiliary worktree retention
  track            Lines of work with their own integration branch (takode track list|add)
  batch            Many similar pieces of a quest run under its owner (takode batch create|show|mark)
  host             Register machines that run sessions for this server (takode host add <name>)
  exec             Run a command on another machine (takode exec --host <machine> -- <command>)
  run              Run a command here and wake this session if it runs long (takode run --notify-after 10m -- <command>)
  user-content     The user's instructions and skills on every machine (status, import, take-over)
  openai-test-key  OpenAI key for agent tests and experiments (never use the live key)
  gemini-test-key  Gemini key for agent tests and experiments (never use the live key)
  backup           Back up this server's data (status, set-repo, set-machine, run, restore)
  bundle           Carry commits to the machine of your port target (takode bundle send|fetch)
  land             Land changes on a shared remote branch through the landing queue (takode land test|submit|finish|gate)
  pending  Show pending questions/plans from a herded session
  answer   Answer a pending question or approve/reject a plan
  set-base       Set the diff base branch for a session
  refresh-branch Refresh git branch info for a session after checkout/rebase
  branch         Branch info and management for the current session
  notify         Alert the user (e.g. takode notify review "ready for verification")
  worker-stream  Stream a worker/reviewer checkpoint to the leader
  phases        List Quest Journey phases and exact phase brief paths
  board          Quest Journey work board (e.g. takode board show, takode board advance q-12)
  todo           Personal durable to-dos (read, add, or change with the user's approval)
  timer          Session-scoped timers (create, list, cancel)
  slack          Slack conversations this session gets Slack updates from (list, stop)
  lease          Resource pools (configure, acquire, run, status, renew, release, wait)
  permission     Inspect or update session permission modes
  help           Show detailed help for a command or nested subcommand

Peek modes:
  takode peek 1                    Smart overview (collapsed turns + expanded last turn)
  takode peek 1 --from 500         Browse messages starting at index 500
  takode peek 1 --until 530 --count 50  Browse backward ending at message 530 (inclusive)
  takode peek 1 --turn-containing 42  Show the turn containing message 42
  takode peek 1 --turn 5 --context  Show reported usage and payload navigation hints
  takode peek 1 --detail --turns 3 Full detail on last 3 turns

Global options:
  --port <n>    Override API port (default: TAKODE_API_PORT or 3456)
  --json        Output in JSON format

Examples:
  takode list
  takode list --herd
  takode list --all
  takode search "auth"
  takode search "jwt" --all
  takode info 1
  takode info 1 --json
  takode leader-context-resume 1
  takode file-resolve --session 1 artifacts/preview.png file:artifacts/preview.png
  takode spawn --backend claude-sdk --count 2
  takode spawn --backend codex --count 3 --message "Check flaky tests"
  takode spawn --message-file /tmp/dispatch.txt
  takode tasks 1
  takode timers 1
  takode todo list
  takode todo add --markdown-file - --category Inbox --authorized-by 42
  takode scan 1
  takode scan 1 --from 50 --count 20
  takode peek 1
  takode peek 1 --from 200
  takode peek 1 --until 530 --count 30
  takode peek 1 --turn-containing 42
  takode peek 1 --detail --turns 3
  takode read 1 42
  takode grep 1 "authentication"
  takode logs --level warn,error --component ws-bridge
  takode logs --session abc123 --pattern reconnect --follow
  takode latency --since 7d
  takode export 1 /tmp/session-1.txt
  takode send 2 "Please add tests for the edge cases"
  takode send 2 "The user's review answers; address them" --forward u12
  takode reconnect 2,3
  takode reconnect --all
  printf 'Line 1\\nLine 2 with $HOME and \`code\`\\n' | takode send 2 --stdin
  takode set-base 1 origin/main
  takode refresh-branch 1
  takode branch status
  takode branch set-base origin/main
  takode worker-stream
  takode worktree-cleanup list
  takode worktree-cleanup retry 5
  takode phases
  takode board --help
  takode board advance q-12
  takode thread attach q-12 --message 42
  takode thread handoff q-12 --user u1 u2 --notification n-1
  takode help timer create
  takode lease acquire dev-server:companion --purpose "Run E2E checks" --ttl 30m
  takode permission get 2
  takode permission set 2 full-access
`);
}
