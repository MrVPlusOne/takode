# Using Takode with GitHub Copilot

Takode's Claude sessions can run on Claude models provided by a GitHub Copilot
subscription instead of an Anthropic account. Claude Code talks to Copilot's
Anthropic-compatible endpoint, and your GitHub sign-in supplies the
credentials.

Antigravity sessions always run on Copilot's Gemini models; their setup is in
[Antigravity sessions](antigravity.md).

With the settings below, the Claude model menu offers **Opus 5.6 (default),
Opus 5.5, Sonnet 5.5 and Haiku 4.5**, and each of them works through Copilot.
These models were tested with Claude Code 2.1.289 and 2.1.311 (Opus 5.6 in
December 2026). If your Copilot account doesn't offer Opus 5.6 yet, Opus 5.5
stays the default (see [Opus](#opus)). If your Copilot account has access to
Fable and your Claude Code is 2.1.290 or newer, the menu also offers **Fable
5.2** (see [Fable](#fable)).

## Requirements

- A GitHub Copilot plan with the Claude models enabled. Your plan or
  organization policy decides which models are available.
- The [GitHub CLI](https://cli.github.com) (`gh`), signed in to that account
  with `gh auth login`. If you're signed in to several accounts, Claude Code
  uses the active one; switch accounts with `gh auth switch`.
- [Claude Code](https://code.claude.com/docs) 2.1.289 or newer, as `claude` on
  your `PATH`. Fable 5.2 needs 2.1.290 or newer.

## Setup

1. From the Takode repository root, run:

   ```bash
   ./scripts/setup-claude-copilot.sh
   ```

   This writes `~/.companion/claude-copilot/settings.json` and a launcher,
   `~/.companion/claude-copilot/claude-copilot`. If either file already exists
   and would change, the script first copies it to `<file>.bak-<timestamp>`.

2. In Takode, open **Settings → Hosts** and set **Claude Code** to the launcher
   path the script printed, for the machine you ran it on: **This machine**
   for the server's own machine, or the remote host.

3. Start a new Claude session. Sessions that are already running switch over
   when they relaunch.

The script changes nothing else: it doesn't touch your global Claude Code
settings, your plain `claude` command or Takode's server.

On a [remote host](remote-hosts.md), run the script on that host and set that
host's **Claude Code** setting. Each machine has its own setting, so this
changes nothing on the others.

## What the settings do

The script installs [`scripts/claude-copilot-settings.json`](../scripts/claude-copilot-settings.json),
with `gh` replaced by its full path:

```json
{
  "model": "claude-opus-5.6",
  "apiKeyHelper": "gh auth token",
  "env": {
    "ANTHROPIC_BASE_URL": "https://api.githubcopilot.com",
    "ANTHROPIC_DEFAULT_OPUS_MODEL": "claude-opus-5.6",
    "ANTHROPIC_DEFAULT_FABLE_MODEL": "claude-fable-5.2",
    "ANTHROPIC_DEFAULT_SONNET_MODEL": "claude-sonnet-5.5",
    "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1"
  },
  "modelOverrides": {
    "claude-haiku-4-5": "claude-haiku-4.5"
  },
  "modelPicker": { "options": [{ "model": "claude-opus-5.5", "label": "Opus 5.5" }] },
  "availableModels": ["opus", "fable", "sonnet", "haiku"]
}
```

- **`ANTHROPIC_BASE_URL` and `apiKeyHelper`** send requests to Copilot. Claude
  Code runs `gh auth token` whenever it needs a token, so the settings never
  contain a token.
- **Model IDs.** Copilot names models with dots (`claude-sonnet-5.5`), while
  Claude Code uses hyphens (`claude-sonnet-5-5`). The `ANTHROPIC_DEFAULT_*_MODEL`
  entries point the Opus, Fable and Sonnet aliases at Copilot's names.
- **Haiku uses `modelOverrides`.** Claude Code doesn't recognize a dotted ID
  such as `claude-haiku-4.5`, so for an env-pinned Haiku it guesses the model's
  features. It then sends a reasoning-effort setting that Haiku 4.5 rejects, and
  every Haiku request fails with `400 ... does not support reasoning effort`.
  `ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES` does not help, because
  Claude Code ignores it for this kind of endpoint. `modelOverrides` keeps
  Claude Code's knowledge of the real Haiku 4.5 while it sends Copilot's ID.
  Opus and Sonnet accept the effort setting, so pinning them through env works.
- **`modelPicker`** adds Opus 5.5 to the model list after the Opus alias moved
  to Opus 5.6, so sessions can still choose the earlier Opus.
- **`availableModels`** limits the model list to these four families. Takode
  builds its Claude model menu from the list Claude Code reports. The setup
  script drops `fable` from it when your account can't use Fable (see
  [Fable](#fable)), so the menu then shows the others.
- **`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`** stops Claude Code from
  contacting Anthropic directly for telemetry, error reporting and update
  checks.

The launcher also clears Anthropic credentials and other provider settings
from its environment, because they would override Copilot. When Takode asks
for streaming output, the launcher adds `--include-partial-messages` so Claude
Code reports progress while it writes a reply. Takode shows each reply once it
is complete, but uses this progress to tell a long reply from a stuck turn.

## Opus

The setup script asks Copilot which models your account can use (as in
[Checking which models Copilot serves](#checking-which-models-copilot-serves)).
When Copilot doesn't serve `claude-opus-5.6`, or the list can't be read, the
script installs Opus 5.5 as the Opus model and the default instead, without
the extra Opus 5.5 entry, and prints a note. Run the script again once your
account offers Opus 5.6.

Opus 5.6 always thinks: Copilot rejects requests that turn thinking off. Opus
5.5 refuses them too, so the same settings work for both (see
[Web search and WebFetch](#web-search-and-webfetch)).

## Fable

Copilot offers Fable only to accounts that were granted access to it; in an
organization's Copilot plan, an administrator grants that access.
Access can take a few days to show up after approval.

The setup script keeps Fable in the model list only when Copilot serves
`claude-fable-5.2`. Copilot also turns away Fable 5.2 requests from Claude
Code before 2.1.290 (`400 ... version 2.1.290 or newer is required`), so the
script leaves Fable out for those releases too. Either way it prints a note,
so the menu never offers a model whose every request fails. Once you have
access, or after `claude update`, run the script again; new sessions then
offer Fable 5.2.

Claude Code (through at least 2.1.311) doesn't know Fable 5.2 yet: its Fable
alias means Fable 5.1. So the Fable alias is pinned to Copilot's ID like Opus
and Sonnet. Claude Code then sends Fable 5.2 the
same thinking and reasoning-effort settings it sends Opus 5.5.

## Web search and WebFetch

Copilot doesn't support Claude's built-in WebSearch tool: every call fails
with `400 The use of the web search tool is not supported`. Takode fixes this
for any Claude session whose `ANTHROPIC_BASE_URL` points at a
`githubcopilot.com` host, whichever settings file or environment sets it.
Sessions on other providers keep their built-in tools.

- **A `web_search` tool** (`mcp__takode-web__web_search`) searches through
  Copilot's own web search, run by a Copilot GPT model (`gpt-6-luna`), and
  answers with the URLs of its sources. Claude starts it on its own machine
  with the same Copilot address and sign-in it uses itself (its
  `apiKeyHelper`, or `ANTHROPIC_AUTH_TOKEN`), so it needs no extra key. A
  search takes about 10 seconds. To use a different Copilot model, set
  `TAKODE_COPILOT_WEB_SEARCH_MODEL` in the environment Claude runs with.
- **WebSearch calls are turned away** with a message pointing Claude at
  `web_search`.
- **WebFetch** summarizes each page with Claude Code's small helper model.
  Without a Haiku model set, Claude Code uses the main model instead, and Opus
  5.5 and 5.6 reject that request (`"thinking.type.disabled" is not supported`).
  Takode sets `ANTHROPIC_DEFAULT_HAIKU_MODEL` to `claude-haiku-4-5` for the
  session, unless `ANTHROPIC_DEFAULT_HAIKU_MODEL` or
  `ANTHROPIC_SMALL_FAST_MODEL` is already set.

## Checking which models Copilot serves

Copilot's model list changes over time. To see the Claude models your account
can use:

```bash
printf 'Authorization: Bearer %s\n' "$(gh auth token)" |
  curl -sS -H @- -H 'Copilot-Integration-Id: copilot-developer-cli' https://api.githubcopilot.com/models |
  jq -r '.data[] | select(.id | startswith("claude")) | "\(.id)  \(.policy.state // "-")"'
```

The token goes to `curl` as a header through standard input, so it doesn't
show up in your shell history or process list. Without the
`Copilot-Integration-Id` header, Copilot lists only a few older GPT models. Models whose state isn't
`enabled` must be enabled in your Copilot settings before they work.

If a model's ID changes, update the matching entry in
`scripts/claude-copilot-settings.json` (or in your installed copy) and start a
new session.

## Undoing the setup

Clear the machine's **Claude Code** field in **Settings → Hosts**, or set it
back to your previous value. To restore an earlier settings file or launcher, copy its
`.bak-<timestamp>` file back over it. Deleting `~/.companion/claude-copilot/`
removes the setup completely.
