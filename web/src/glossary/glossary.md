# Takode glossary

In Claude Code or the Codex app you talk to one agent and watch it work. In Takode you mostly talk to a **leader**, which turns your requests into **quests**, hands them to **worker** sessions and comes back to you only for decisions and results. Every session is still a real Claude Code, Codex or Antigravity session that you can open and talk to.

## People and roles

- **Session**: one Claude Code, Codex or Antigravity conversation, running on one of your machines.
- **Antigravity**: Google's agent CLI (`agy`), a third backend you can pick in New Session. Takode runs it on your GitHub Copilot Gemini models through its own gateway.
- **Leader**: a session that runs work instead of doing it: it files quests, starts and briefs workers, checks their results and asks you when something needs your call.
- **Worker**: an ordinary session doing one quest, usually in its own git worktree. The sidebar lists a leader's workers under it.
- **Herd**: a leader's workers. The leader hears when they finish a turn or ask a question, and can message, interrupt or archive them.
- **Assistant**: one helper agent for all your leaders that keeps your Threads list in order: it names the threads you start, writes each thread's one-line news, notes what each item needs from you and reminds leaders of what slips. It never does the work itself and never acts for you. It has its own fixed row, last under Leaders in the Threads view and at the bottom of the sessions panel in the Sessions view, which says when it is Paused or Not updating (it failed and Takode is retrying), since your list isn't kept up then. There is always one: right-click the row (long-press on a phone) to pause its updates or start it fresh, which replaces only its conversation and keeps your instructions.
- **Session space**: a separate area, such as work and personal, with its own sessions and memory.

## Talking to a leader

- **Home**: where a leader opens. It lists that leader's threads as the sessions panel's Threads view does: what waits on you first, in the same order, then the rest by when you last dealt with them, and older finished quests further down. Type there to start a new thread.
- **Thread**: one conversation with a leader about one subject, addressed as t-1, t-2 and so on. Threads never need closing.
- **Quest thread**: a thread whose request became a quest, so the conversation and the work stay together. Usually one quest per thread.
- **Side quest**: a quick quest a leader files to help answer something you asked in a thread. Its result comes back as an answer in that thread, which waits for it, so you need not open the side quest; writing in the side quest's own thread makes it an ordinary quest.
- **Answer and commentary**: answers are what the leader writes for you and make a thread unread. Commentary is its working notes, folded into the turn's activity once the leader moves on.
- **Question card**: how a session asks you to decide something, with suggested replies to tap. Its explanation is the message just above it.
- **Continued in**: a note in a thread where an answer or question given in another thread, which took your request over, would stand: what was said, where that thread stands now, and a link to it. "Show here" opens the full text in place.

## Work

- **Quest**: a durable task, such as q-42: what was asked, who is doing it, the decisions, the commits and a final summary. Questmaster lists them all.
- **Follow-up quest**: a separate quest for work that grew out of another one. The first quest's thread says "Opened a follow-up quest" with a link, where it happened and also when the leader's activity is folded; the follow-up's own thread starts with a link back.
- **Round**: the next piece of work on a reopened quest. The quest keeps one thread, and its rounds read like small quests in a row.
- **Changes card**: the card in a quest's thread, where each round finished, saying what that round changed in code: files, commits and lines, or "No code changes". Tap it to list the files; tap a file to see its diff.
- **Quest Journey**: the phases a quest goes through. Most go Work, then Memory; a User Checkpoint is added while the quest waits for you, and Landing when its change goes through the landing queue.
- **Work**: the phase where the worker investigates, builds, tests and publishes.
- **User Checkpoint**: the quest is waiting for your answer, usually to a design or approval question.
- **Memory**: the last phase: the worker records what future sessions should know and finishes the quest.
- **Work Board**: a leader's list of active and queued quests, with each one's phase, worker and what it waits on. The Board button in the top bar opens it.
- **Worktree**: a separate git checkout and branch for one worker, so parallel changes don't collide.
- **AI council**: several models (Claude, Codex, Gemini) answer the same question on their own, read each other's answers, and one merges them into one answer for you. Ask for it with `/ai-council` or "brainstorm this carefully"; its card in the thread shows who has answered and opens each model's conversation. Settings > Session Defaults picks each backend's model.
- **Quiz**: a card with a few questions on a quest's topic and hidden answers, to test what you learned. Agents make one only when you ask for it, such as "quiz me on this".
- **Batch**: many similar small pieces of one quest (per-item reviews, rewrites, builds) run side by side for the quest's worker, which gets each piece's report and merges the results. The pieces are light sessions that don't wake the leader; the quest's chip counts finished pieces and its card lists each one, where you can open its conversation.
- **Landing queue**: on a shared branch, waiting changes are tested together and landed, so workers are free as soon as they submit. Settings > Hosts > Landing Tests picks the machine that runs these tests.
- **Memory notes**: Git-tracked Markdown notes that later sessions read before related work. There is no hidden model memory.
- **Timer**: a session's reminder to itself, once or repeating, or a wait for something to happen: your next Restart Server, a quest's change going live, a quest or another session finishing, a machine coming online, or a check command passing. The server does the watching, so a waiting agent costs nothing until then.
- **Model switched**: a note that the session's model refused a request (its safety checks sometimes flag normal work) and Takode continued it on another model. The session goes back to your chosen model by itself after a few turns.
- **Slack updates**: when a Slack conversation an agent read gets new messages, Takode adds them to the next message that agent gets, checking every 10 minutes and again when you start typing to it. It follows the 10 conversations an agent read most recently, for 3 days after each read, and never wakes an agent for them.
- **Lease**: a turn on a shared resource such as a dev server, the browser or a machine's capacity for builds and checks, held by a session or by one of its running commands, so agents don't collide. Leases are customizable: ask a leader or worker to add a new kind, such as one for heavy test runs on a machine, to bound how much runs at once.

## What needs you

- **Needs you**: a thread with a question waiting for your answer, shown in amber. A question is anything one reply settles, such as a go-ahead or a pick, so it comes with reply buttons. Your phone rings for it only if you aren't in Takode and haven't seen it, and not in Quiet mode.
- **Unread**: a thread with an answer or result you haven't read, shown in blue. Inside a thread, a short blue bar marks each message from the leader that you haven't seen yet, and turns grey once you have.
- **In progress**: threads where work is running right now, such as a worker on its quest, or that the leader marked Waiting (for example on side quests), shown in green.
- **Waiting check**: Takode's note asking a leader to settle threads it still marks Waiting after what they waited on finished, so they don't stay In progress.
- **Idle**: threads where nothing is running or waited on, finished quests included, shown in grey.
- **Your turn**: a thread whose next step is something you do yourself or react to freely, such as posting a draft, reading a report to discuss, or trying a build. (Something one reply settles comes as a question instead.) The assistant marks it with a note on what you wanted to come back for; it waits quietly, without alerts, until you reply there, comment on the result or tap Dismiss (done with it, or not doing it), or an agent clears it because you said it's done, or the assistant (or a checking agent such as a daily briefing) clears it because it saw you settled it elsewhere, such as in another thread or in Slack (the reason is kept, and an agent can put it back). When it only suspects it's settled, the mark shows "Looks done" with what it saw, beside Dismiss. In the thread itself it is the top line of the message box, in place of the Ready chip, under the same name and in the same words as in the list: with the assistant order on, a step you can skip is called Optional there too, and one you put off Later.
- **Status row**: the row under the top bar for the leader on screen: Home, Idle, In progress, Unread and Needs you. Tap a group to see its threads.
- **Attention list**: the sessions panel's Threads view, whose top rows are every thread with a question, an unread result or your turn. The bell with a number (beside ≡, or top right on a phone) drops this same list down when the panel shows something else; the Next Item Across Sessions shortcut steps through it.
- **Assistant order**: an optional order of the attention list and the Threads view, turned on in Settings > Notifications: the assistant notes what an item needs from you and its next step, and the list reads top to bottom in three sections: Your turn (you need to do something: urgent first, then what holds work or someone up, then your next steps; quick ones first within each, then oldest first), To read (finished results you haven't seen, newest first), and Other (nothing you need to look at now: optional steps, things for later, still in progress or put off, FYI, then the quiet threads). Hover a section's name to see what goes there. Opening an item never moves it; unread ones carry their count. A question you put in Later stops counting until it comes back.
- **Row labels**: in the assistant order, a word before a waiting row's next step says what is pressing or when: under Your turn, Paused (work has stopped until you answer), Reply owed (someone is waiting for a reply or review from you), Urgent, or "by" a time; under Other, "from" a time (can't be done before) or "until" a time (put off). Everything else is a symbol in front of the step: three dots for just arrived and being sorted, a green dot for work still in progress, a clock for put off, three lines for news. A grey step under Other is optional. Hover any of them to see what it means; on a phone, long-press the row and open What this row shows.
- **Dimmed row with a check**: a row of the Threads view that you have just dealt with (read, answered). It keeps its place while you go on to threads below it, then moves down to where it belongs now.
- **Rings and numbers**: in the Threads view, the ring around a row's picture is yellow when a question waits for you, blue for an unread result, green while agents work there, and gray when nothing goes on. The yellow number counts questions, the blue one unread results.
- **Step icons**: in the assistant order, the small icon before a waiting row's next step says what kind of step it is: an eye for a result to glance at (once you have read it, what is left is a reply), a speech bubble for a quick reply, a wrench for an errand (your hands, a device or someone else), a book for something to read before deciding.
- **Later**: in the assistant order, the button on a question or a waiting row that puts it off: until something new arrives in it, or until a time you pick, when it goes back to its place and your phone is told. Until then it is quiet everywhere: no amber, no count, no ring, no reminders. It waits under Later in the list. A leader can do the same for you when you ask it to.
- **Bring back**: in the assistant order, takes an item out of Later, back to its place in the list.
- **Quiet mode**: silences every Takode sound on all your devices for as long as you choose (the moon in the sessions panel's bottom row). It also turns on when you tell an agent you're going to sleep or leaving, until you said you'd be back. Everything still arrives and counts; phone alerts wait and come as one when it ends.
- **Notify Me**: a quest's menu option to be told when it finishes.
- **Remind me later**: without the assistant order, hides a question or result from the attention list until the time you pick.
- **Default answer**: on a question whose answer only changes work that can be undone, the answer the agent goes ahead with if you haven't replied after about 30 minutes; the card shows it and when. **Wait for me** keeps the agent waiting instead, and your answer still counts after it went ahead.
- **Stalled for you**: something that waited on you through about two hours of your time in Takode, or that you put off twice. Its leader is asked once a day to make it easier, for example by shortening the question or doing the part that can be undone.
- **Away**: tell any leader you're leaving and when you'll be back, and every session knows; agents keep the safe work going and have a short list ready when you return.
- **Work preferences**: a note in each space's memory of how you want each kind of work handled, such as what agents may do ahead without asking. Tell any agent to change it; agents say when they act on one.

## Places on screen

- **Sessions panel**: the sidebar. Sessions lists leaders (with their workers) and other sessions by when you used them, and Threads lists every leader's threads, what waits on you first. The counts button beside New opens the Session Spaces menu, where Edit adds, renames, reorders and deletes spaces.
- **Side column**: on wide screens, a temporary workspace beside the conversation. Dock a thread you are waiting on, keep working, and its answer or question appears right there. Its tabs show one kind at a time: Chats, Quests and Pages. In each tab one item is open at a time and fills the column; opening another folds it.
- **Library**: reports, slide decks, figures and drafts that leaders and workers made.
- **Section link**: a link in an answer to one section of a report. Hovering or tapping it shows that section where you are reading; clicking it, or Open in report, opens the report there.
- **Link status**: a small symbol on a link that says whether it still needs you. A question shows a bell and "Your turn", then a green check and "Answered". The icon after a quest link turns into a bell, a Your turn arrow or a blue dot while the quest's thread has something for you. A draft gets a green check once you have copied it. A report shows a blue dot until you open it, then a grey check and "Read"; a new version brings the dot back.
- **Recently viewed**: the clock button, which lists the threads and sessions you looked at last, newest first and the same on every device, whatever waits in them. On a phone it is just left of the Next chip; on a computer it is beside Back and Forward at the top of the sessions panel.
- **Universal Search**: finds threads by name, sessions, quests and messages, including everything you wrote. The search box on a leader's Home opens it on that leader alone; All leaders widens it.
- **Message box**: where you type to a session; threads in the side column, comments and answers to questions use the same box. It shows basic Markdown and quest and session links as you type, while sending exactly the text you typed. Cmd/Ctrl+click a link to open it. Settings > Appearance > Message Box switches it to plain text.
- **Pause**: while a leader works, the button left of the image button in its message box. It stops the leader and holds worker events and timers, so nothing starts it again until you press Resume there; your own messages still go through, and its workers go on. Other sessions have Stop in that place.
- **Terminal**: a shell in a window of its own, which keeps running until you close the window, also while you work in Takode or restart it. The terminal button brings the same window back; Cmd/Ctrl-click it, or New in the window, for another one. On a phone it is a page that keeps its shell when you leave.
- **Scenic background**: an optional painted scene behind the conversation (Ink & Paper, Rainy Window, Jade Pond or Starfall), with a night version for the dark theme. Pick it in Settings > Appearance; it is off unless you turn it on.
- **Typing effect**: while you type, the caret glows like hot iron and each key throws a small burst: sparks, gold glints or gold leaf, chosen for the light and the dark theme separately. By default it plays only with a scenic background. Settings > Appearance > Typing Effect sets when it plays and what it throws, with a box to try each.
- **Coordinator and hosts**: the Takode server you open keeps all sessions, quests and memory; other machines run `takode node` to host sessions near their files.

## Common workflows

- **API keys**: Settings > API Keys holds the OpenAI and Gemini keys that voice input and Read aloud use, and a separate test key for each provider that agents use for their tests and experiments, so that spend stays off your main keys.
- **Backups**: under Settings > Backups, Takode copies quests, memory, settings (without secrets), to-dos, the Library and your instructions and skills to a private Git repository, a folder on one of your machines, or both, about once an hour, and tests a restore once a week.
- **Input trace**: an optional recording under Settings > Diagnostics that automatically saves recent input activity to the Takode server to investigate glitches. It records event names and lengths, never what you type or paste; Report input glitch keeps an extra snapshot.
- **UI log**: an optional recording under Settings > Diagnostics of how you use Takode (which controls you press, where you go, what lists offered, what felt slow), without any text, so agents can find UI problems and design from your real use.
- **Mark moment**: while the UI log is on, a shortcut or the red dot at the screen's right edge keeps the last two minutes and the screen as it is, text included; you can point at what felt wrong, and it goes with your next message.

- **Ask for something new**: type it on a leader's Home. A thread starts, gets a name, and becomes a quest's thread if the leader files one.
- **See what needs you**: the top of the Threads view (or the bell beside ≡) for every leader, or a leader's Needs you group for that leader.
- **Catch up on a leader**: read the news lines on its Home.
- **Wait without stopping**: move the thread you are waiting on into the side column, keep working, and close it once unblocked; Unread brings it back when it finishes.
- **Listen on the go**: turn on Voiceback, the headphones button in the message box, and each new answer or question in the session on screen is read aloud as it arrives, one after another; answers are marked read. It stays on in every session, even after a reload, until you turn it off, and the screen stays on meanwhile.
- **Steer a quest**: reply in its thread and the leader passes it on to the worker, or open the worker session and talk to it directly.
- **Find something from last week**: the sessions panel's Threads view or Universal Search, or just ask a leader to search for you.
