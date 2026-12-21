# Antigravity sessions

[Antigravity](https://antigravity.google) is Google's coding agent. Its CLI,
`agy`, is Takode's third session backend, next to Claude Code and Codex: pick
**Antigravity** in New Session and you get an agent running on Gemini models
(Gemini 4 Neon by default), with its commands, edits, questions and permission
requests in the feed like any other session's.

Takode runs Antigravity on the Gemini models of a **GitHub Copilot**
subscription. Antigravity normally signs in to Google; instead, Takode starts
it in its Enterprise Gateway mode and points it at a small gateway inside the
Takode server, which forwards each model request to Copilot with the
coordinator's GitHub sign-in. Antigravity itself needs no Google account and
holds no credentials.

This page is written so you can hand it to an agent: "Set up Antigravity
sessions in Takode by following `docs/antigravity.md`" is enough. Every step
has a check.

## What you need

- **On the coordinator** (the machine that runs the Takode server):
  - The [GitHub CLI](https://cli.github.com) (`gh`), signed in with
    `gh auth login`, as the user the server runs as, to an account whose
    Copilot plan offers Gemini models. All model requests go through this
    sign-in, including those of sessions on other machines.
- **On every machine that runs Antigravity sessions** (the coordinator, a
  [remote host](remote-hosts.md), or both):
  - The `agy` CLI. Takode looks for it in `~/.local/bin`, where its installer
    puts it, and on the `PATH`. Nothing to sign in to.
  - On a remote host only, for web search: `gh` signed in there too (see
    [Web search](#web-search)).

No Takode setting, environment variable or restart is involved.

## Setup

### 1. Check that Copilot serves Gemini models

On the coordinator, list the Google models your account can use:

```bash
printf 'Authorization: Bearer %s\n' "$(gh auth token)" |
  curl -sS -H @- -H 'Copilot-Integration-Id: copilot-developer-cli' \
    https://api.githubcopilot.com/models |
  jq -r '.data[] | select(.vendor == "Google") | "\(.id)  \(.policy.state // "-")"'
```

The token goes to `curl` through standard input, so it stays out of your shell
history and process list. Expect lines such as `gemini-4-neon` and
`gemini-4-hydrogen`. No lines means the signed-in account has no Copilot
Gemini models: enable them in your Copilot settings, ask your organization's
Copilot admin, or `gh auth switch` to the account that has them. A model shown
as `disabled` must be enabled in Copilot's settings before it works.

If you are signed in to several GitHub accounts, Takode uses the active one
(`gh auth status` shows which).

### 2. Install `agy`

On each machine that will run Antigravity sessions:

```bash
curl -fsSL https://antigravity.google/cli/install.sh | bash
~/.local/bin/agy --version
```

The installer downloads the build for your platform (macOS or Linux, x86-64
or ARM), checks its SHA-512 checksum and puts it at `~/.local/bin/agy`. It
then offers to add `~/.local/bin` to your shell's `PATH`; Takode doesn't need
that, because it always looks there. `agy` updates itself in the background.

To install it somewhere else, pass `--dir <path>` (`bash -s -- --dir <path>`
after the pipe) and make sure that directory is on the `PATH` of the Takode
server or `takode node` on that machine; restart it if you changed its
`PATH`.

### 3. Start a session

Open **New Session** and pick the machine. **Antigravity** is now selectable
next to Claude and Codex (it is greyed out, with "Antigravity CLI not found on
<machine>" on hover, while `agy` is missing there; reopen the dialog after
installing). Choose it, then:

- **Model**: the Copilot Gemini models from step 1. Gemini 4 Neon is the
  default. Antigravity sessions offer Google's models only.
- **Reasoning effort** (under *Antigravity options*): the levels the model
  supports (Low to XHigh for Neon), or Default to let Antigravity choose. You
  can change model and effort later from the session's title menu; effort
  applies from the next model request.
- **Permission mode**: *Default* asks before commands and MCP tools, *Accept
  edits* edits files without asking, *Full access* approves everything.

Leaders can start Antigravity workers with
`takode spawn --backend antigravity` (add `--model gemini-4-neon` or
`--reasoning-effort high` as needed; a level the model lacks is lowered to the
nearest one it has).

To change what new Antigravity sessions start with, set the model, permission
mode and reasoning effort under **Settings > Sessions > Session Defaults**, for
workers and leaders separately. **Worker Slots** there has its own limit for
Antigravity leaders. A leader's Scribe runs on Claude when the leader runs on
Antigravity, because Antigravity can't keep to the Scribe context limit.

### 4. Check that it works

Send the new session something that uses a tool, for example "Run
`git status` and tell me the branch". Within a minute or so you should see:

- a **Bash** tool call with its output, then the answer;
- the context meter in Session Info showing the conversation's size against
  the model's window (about 1M tokens for Neon).

On High effort an answer can take 15 to 60 seconds to start: that is Copilot
thinking, not a hang.

## How Antigravity sessions behave

Most of Takode works as it does for Claude and Codex: quests, herd events,
timers, images you attach, screenshots the agent reads, questions (Antigravity's
`ask_question` opens Takode's question card) and permission requests. Some
differences come from Antigravity itself.

### Instructions and skills

- **Your personal instructions:** if Takode manages your instructions
  ([Your instructions and skills](user-instructions-and-skills.md)), every
  Antigravity session gets `all.md` plus an optional `antigravity.md` in full
  with Takode's own instructions. Takode writes no `~/.gemini/AGENTS.md`:
  Antigravity cuts every rule file after 24,000 bytes and leaves your file out
  first when a repository's rules fill its shared rules budget (about 55 KB),
  which Takode's instructions are not subject to. A `~/.gemini/AGENTS.md` you
  keep yourself is still read, with those limits.
  Antigravity also reads `~/.gemini/GEMINI.md`, and `AGENTS.md`, `GEMINI.md`
  and `.agents/rules/*.md` (those need `trigger: always_on` frontmatter) from
  the Git root down to the working folder, each cut at 24,000 bytes.
  Session Info lists the files a session sees.
- **Skills** come from `~/.agents/skills`, the folder Codex uses, so
  Antigravity gets your shared and Codex skills and Takode's own.
- **Takode's instructions** (with your personal instructions from Takode's
  store) are fixed when a conversation begins. When they change later, the
  next message to that session carries a note with the change (an
  "Instructions changed" chip in the feed).

### Web search

Antigravity's own web search needs Google's backend and fails on Copilot, so
each session gets Takode's `web_search` tool instead (the same Copilot web
search Claude sessions on Copilot use). It runs on the session's machine with
that machine's `gh` sign-in, so on a remote host sign in with `gh auth login`
there as well. Without it, everything but web search still works.

### Images and long conversations

Copilot refuses a request larger than 5 MiB, and Antigravity sends the whole
conversation with every request, including the images it has read (sent as
WebP of at most 1568 px). Takode measures each request and has Antigravity
compact the conversation before a request would pass the limit, while it still
fits: before your next message, and within a long turn before its next step
(Takode reports a token count past Antigravity's compaction point, about 512K
for Gemini 4 Neon and Carbon, so Antigravity compacts by itself and keeps
working; the context meter shows that count until the next step). The feed shows
each compaction with Antigravity's summary. A request that still does not fit,
such as a single step that alone outgrows the limit, shows its oldest images
smaller, a step at a time, and leaves the oldest out only if even their smallest
versions do not fit; the model gets a note for each and can read the file
again. In the rare conversation whose text alone is too large, its oldest tool
outputs are left out the same way. Other Gemini models compact within a turn
only by their own token count, so a long turn of images relies on that fitting
until the next message.

### Restarts

Takode cannot take over a running `agy` process after the server restarts.
Restart Server interrupts busy Antigravity sessions and continues them on the
new server; an idle session simply starts again with its next message,
resuming the same conversation.

## Troubleshooting

**Antigravity is greyed out in New Session.** `agy` isn't in `~/.local/bin` or
on the `PATH` of the machine you picked. Install it there (step 2). A session
started anyway fails with "The Antigravity CLI (`agy`) is not installed on the
session's machine".

**The model menu shows only Gemini 4 Neon and Gemini 4 Hydrogen.** Those are
built-in placeholders shown until the server can list Copilot's models, which
means the coordinator's `gh` sign-in isn't working for the server. Check step 1
as the user the server runs as. A server started as a service (systemd,
launchd) must see the same `gh` configuration as your shell: set
`GH_CONFIG_DIR` in its environment if you keep it outside `~/.config/gh`. No
restart is needed after signing in; the server tries again within a minute.

**A reply ends with "⚠" and an error.** Antigravity retries a failed model
request on its own several times, then writes the last error into its reply
and ends the turn. The server log names each failure:
`takode logs --pattern antigravity-gateway --level warn,error`. "Request for
session … failed" means the server could not send the request to Copilot at
all, most often because of its `gh` sign-in (as above); "Copilot answered 400"
(or 403) means Copilot refused it, for example because the model isn't enabled
for your account.

**A phone alert says "Antigravity did not compact when Takode asked".** Takode
reported a token count past Antigravity's compaction point so it would compact
in the middle of a long turn, and it went on without compacting. A newer `agy`
probably compacts at another point. Sessions keep working, but long turns of
images shrink or leave out images instead of compacting until Takode is updated
for the new version. The alert repeats at most every 12 hours; the server log
names each case: `takode logs --pattern "did not compact"`.

**"Retrying model request (n)" shows in the feed.** Copilot refused or dropped
a request and Antigravity is sending it again. A few in a row are normal
under load; a long streak means Copilot keeps failing, see the server log as
above.

**A turn sits silent for a long time.** Long, high-effort Neon answers can
take Copilot over a minute to start. Takode keeps the connection open, so
Antigravity waits instead of giving up, and the log shows "holding
Antigravity's stream open" and later "Held answer … completed after N s". Lower
the effort for faster turns. Antigravity also shows nothing while a
sub-agent works (see below).

**A "Request cut off" notice continues the turn.** Copilot sends a Gemini
tool call only once it is completely written, and it drops an answer that
stays silent for about 5 minutes; a tool call that writes a long file,
especially at high effort, can take longer, and Antigravity would resend it
without end. When Copilot sends nothing for 280 seconds, Takode gives the
request up, lowers the session's effort one level for the rest of the turn
and continues the turn with a notice asking the model to write long files in
smaller parts. After three such restarts in one turn, the next stall ends the
turn. The log line is "giving it up as stalled".

**The session ignores Takode's gateway, model or effort.** Antigravity's
system-wide admin settings (`/etc/antigravity/admin_settings.json`) take
precedence over the environment Takode starts `agy` with. Remove their gateway
entries on machines that run Takode sessions.

**Web search fails on a remote host.** Sign in with `gh auth login` on that
host ([Web search](#web-search)).

For deeper debugging, turn on a protocol recording for the session
(`POST /api/sessions/<id>/recording/start`, see the
[contributor guide](../CLAUDE.md#raw-protocol-recordings)) to see the raw
messages between Takode and `agy`; `agy` writes its own log to
`~/.gemini/antigravity-cli/log/` on the session's machine.

## Current limits

- **Copilot only.** Signing in with a personal Google account or a Gemini API
  key is not supported yet.
- **Gemini models only.** Copilot's Claude models also work through the
  gateway but are not offered: use a Claude session for those. Copilot's GPT
  and MAI models don't work with Antigravity.
- **No thinking text.** Copilot doesn't send Gemini's reasoning, so the feed
  shows only answers and actions.
- **Sub-agents run out of sight.** When Antigravity starts a sub-agent, the
  feed shows the sub-agent's block and only those of its steps that ask for
  permission; the turn waits silently until the sub-agent reports back.
- **No revert, no plan mode.** Antigravity can't resume a conversation from an
  earlier message, so Revert is refused. Plan mode isn't offered. `/compact`
  is passed to Antigravity, which compacts in an ordinary turn.
- New Session can't resume an Antigravity conversation started outside
  Takode.
- The permission card's *Customize* rule editor has no effect, as for Codex.

Takode's Antigravity support was built and tested with `agy` 1.5.20, and a
fresh install of 1.5.22 worked the same way (December 2026).
