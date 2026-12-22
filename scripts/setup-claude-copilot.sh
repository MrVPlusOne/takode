#!/usr/bin/env bash
# setup-claude-copilot.sh — Route Takode's Claude sessions through GitHub Copilot.
#
# Usage:
#   ./scripts/setup-claude-copilot.sh
#
# Writes two files under ~/.companion/claude-copilot/:
#   settings.json   Claude Code settings for the Copilot gateway, from
#                   scripts/claude-copilot-settings.json.
#   claude-copilot  Launcher that runs your existing `claude` with those
#                   settings. Point Takode's Claude Code binary setting at it.
#
# Prerequisites:
#   - Claude Code (`claude`) on PATH, version MIN_CLAUDE_VERSION or newer
#   - GitHub CLI (`gh`) on PATH and signed in to an account with Copilot access
#   - curl, to check whether that account's Copilot offers Opus 5.6 and Fable
#     (gated access)
#
# Safe to rerun: an existing file that would change is first copied to
# <file>.bak-<timestamp>. Nothing else is modified, and the GitHub token is
# never printed or stored: Claude Code asks `gh auth token` for it on demand.
# See docs/github-copilot.md for details.

set -euo pipefail

# Oldest Claude Code release this setup was verified with. Older releases may
# mishandle the model translations and send settings Copilot rejects.
MIN_CLAUDE_VERSION="2.1.289"
# Copilot answers Fable 5.2 requests from older releases with "400 ... version
# 2.1.290 or newer is required".
MIN_FABLE_CLAUDE_VERSION="2.1.290"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TEMPLATE="$SCRIPT_DIR/claude-copilot-settings.json"
INSTALL_DIR="$HOME/.companion/claude-copilot"
SETTINGS="$INSTALL_DIR/settings.json"
LAUNCHER="$INSTALL_DIR/claude-copilot"

fail() {
  echo "error: $*" >&2
  exit 1
}

# Paths are embedded in JSON and shell text, so allow only characters that
# need no quoting in either.
require_plain_path() {
  [[ "$1" =~ ^[A-Za-z0-9_./+-]+$ ]] || fail "unsupported characters in path: $1"
}

version_at_least() {
  local -a have want
  local i
  IFS=. read -r -a have <<<"$1"
  IFS=. read -r -a want <<<"$2"
  for i in 0 1 2; do
    ((have[i] > want[i])) && return 0
    ((have[i] < want[i])) && return 1
  done
  return 0
}

# Back up a differing existing file, then move the new content into place.
install_file() {
  local new="$1" dest="$2" mode="$3"
  chmod "$mode" "$new"
  if [[ -e "$dest" ]] && cmp -s "$new" "$dest"; then
    rm -f "$new"
    echo "unchanged: $dest"
    return
  fi
  if [[ -e "$dest" ]]; then
    local backup
    backup="$dest.bak-$(date +%Y%m%d%H%M%S)"
    cp -p "$dest" "$backup"
    echo "backed up: $dest -> $backup"
  fi
  mv "$new" "$dest"
  echo "wrote: $dest"
}

claude_bin="$(command -v claude)" || fail "Claude Code (claude) is not on PATH. Install it first: https://code.claude.com/docs"
gh_bin="$(command -v gh)" || fail "GitHub CLI (gh) is not on PATH. Install it first: https://cli.github.com"
require_plain_path "$claude_bin"
require_plain_path "$gh_bin"
require_plain_path "$INSTALL_DIR"

claude_version="$("$claude_bin" --version 2>/dev/null | awk '{print $1}')" || true
[[ "$claude_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "could not read the Claude Code version from '$claude_bin --version'"
version_at_least "$claude_version" "$MIN_CLAUDE_VERSION" ||
  fail "Claude Code $claude_version is too old; update to $MIN_CLAUDE_VERSION or newer (for example: claude update)"

"$gh_bin" auth token >/dev/null 2>&1 || fail "GitHub CLI is not signed in. Run: gh auth login"

# Ask Copilot which models this account can use, so the model menu never
# offers a model whose every request fails. Copilot lists its Claude models only
# to clients that name themselves; without Copilot-Integration-Id it returns a
# short legacy list. The token goes to curl through standard input, never on a
# command line.
opus_model="$(sed -n 's/.*"ANTHROPIC_DEFAULT_OPUS_MODEL": "\([^"]*\)".*/\1/p' "$TEMPLATE")"
older_opus_model="$(sed -n 's/.*"modelPicker".*"model": "\([^"]*\)".*/\1/p' "$TEMPLATE")"
fable_model="$(sed -n 's/.*"ANTHROPIC_DEFAULT_FABLE_MODEL": "\([^"]*\)".*/\1/p' "$TEMPLATE")"
copilot_models="$("$gh_bin" auth token | sed 's/^/Authorization: Bearer /' |
  curl -fsS --max-time 30 -H @- -H 'Copilot-Integration-Id: copilot-developer-cli' \
    https://api.githubcopilot.com/models 2>/dev/null)" || copilot_models=""

# The newest Opus is the default, with the one before it also in the menu. An
# account whose Copilot doesn't offer the newest one yet keeps the older one as
# its only Opus.
opus_filter=""
opus_models="Opus 5.6 (default), Opus 5.5"
if [[ "$copilot_models" != *"\"id\":\"$opus_model\""* ]]; then
  opus_filter="s/\"$opus_model\"/\"$older_opus_model\"/; /\"modelPicker\"/d"
  opus_models="Opus 5.5 (default)"
  if [[ -z "$copilot_models" ]]; then
    echo "note: could not read Copilot's model list, so Opus 5.5 stays the default. Rerun this script to check again."
  else
    echo "note: your Copilot account doesn't offer $opus_model yet, so Opus 5.5 stays the default. Rerun this script once it does."
  fi
fi

# Copilot offers Fable only to accounts granted gated access, and only to recent
# Claude Code releases. List it only when both hold.
fable_filter=""
models="$opus_models, Fable 5.2, Sonnet 5.5 and Haiku 4.5"
if [[ "$copilot_models" != *"\"id\":\"$fable_model\""* ]] ||
  ! version_at_least "$claude_version" "$MIN_FABLE_CLAUDE_VERSION"; then
  fable_filter='s/"fable", //'
  models="$opus_models, Sonnet 5.5 and Haiku 4.5"
  if [[ "$copilot_models" == *"\"id\":\"$fable_model\""* ]]; then
    echo "note: Copilot serves $fable_model only to Claude Code $MIN_FABLE_CLAUDE_VERSION or newer, so Fable is left out. Update Claude Code (claude update), then rerun this script."
  elif [[ -z "$copilot_models" ]]; then
    echo "note: could not read Copilot's model list, so Fable is left out. Rerun this script to check again."
  else
    echo "note: your Copilot account doesn't offer $fable_model, so Fable is left out. Rerun this script once you have access."
  fi
fi

mkdir -p "$INSTALL_DIR"
chmod 700 "$INSTALL_DIR"

# Use the absolute gh path: Takode may start Claude with a narrower PATH.
sed -e "s|\"gh auth token\"|\"$gh_bin auth token\"|" -e "$opus_filter" -e "$fable_filter" "$TEMPLATE" >"$SETTINGS.new"
install_file "$SETTINGS.new" "$SETTINGS" 600

cat >"$LAUNCHER.new" <<EOF
#!/bin/sh
# Generated by Takode scripts/setup-claude-copilot.sh. Runs Claude Code with the
# GitHub Copilot settings next to this file.
# Other credentials or providers in the environment would override Copilot.
unset ANTHROPIC_AUTH_TOKEN ANTHROPIC_API_KEY CLAUDE_CODE_OAUTH_TOKEN
unset CLAUDE_CODE_USE_BEDROCK CLAUDE_CODE_USE_VERTEX CLAUDE_CODE_USE_FOUNDRY
# Ask for partial messages so Claude Code reports progress while it writes.
# Takode shows each reply once complete, but uses this progress to tell a long
# reply from a stuck turn.
previous=
for argument do
  if [ "\$previous" = "--output-format" ] && [ "\$argument" = "stream-json" ]; then
    set -- --include-partial-messages "\$@"
    break
  fi
  previous=\$argument
done
exec "$claude_bin" --settings "$SETTINGS" "\$@"
EOF
install_file "$LAUNCHER.new" "$LAUNCHER" 755

cat <<EOF

Done. Next, in Takode open Settings -> Hosts and, for the machine you ran this
on (This machine, or the remote host), set "Claude Code" to:
  $LAUNCHER
New Claude sessions then run through GitHub Copilot with $models.
Running sessions switch when they relaunch.
EOF
