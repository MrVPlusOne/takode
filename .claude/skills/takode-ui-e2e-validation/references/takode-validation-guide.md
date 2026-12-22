# Takode Validation Guide

Use this reference after loading the `takode-ui-e2e-validation` skill when detailed command patterns or workflow heuristics are needed.

## Lease Pattern

Acquire leases before touching shared browser or server resources. Choose the lease scope by the resource you will actually use:

```bash
# Full browser validation normally needs both when it starts or uses a shared
# persistent validation server. Isolated Takode apps also need both:
takode lease acquire dev-server:companion --purpose "Validate q-N UI" --ttl 30m --wait
takode lease acquire agent-browser --purpose "Validate q-N UI" --ttl 20m --wait

# Server-only validation or setup:
takode lease acquire dev-server:companion --purpose "Validate q-N server" --ttl 30m --wait

# Browser-only inspection of an already-authorized server:
takode lease acquire agent-browser --purpose "Inspect q-N UI" --ttl 20m --wait
```

The acquire output names your slot in each pool; the SKILL.md **Lease Slots** table maps it to your ports, state directory and browser session.

Run each acquire as its own command, never chained with work that uses the resource. Exit 0 means you hold the lease. If the command queues behind another holder, it exits 3, prints `QUEUED` with the owner and queue details, and the server sends a Resource Lease message to your session when you are promoted; do not start servers or the browser until then. Do not poll in a loop; use `takode lease status <resource>` only for an intentional manual refresh.

Renew long sessions before leases expire:

```bash
takode lease renew dev-server:companion
takode lease renew agent-browser
```

Release promptly, after stopping what you started (from `web/`):

```bash
agent-browser close
bun --no-install scripts/validation-server.ts stop
takode lease release agent-browser
takode lease release dev-server:companion
```

Close Agent Browser before releasing the browser lease when you opened it during the run. If a lease is held by another session, queue, wait for the Resource Lease promotion message, or choose a documented non-conflicting path. Do not start a competing browser or dev server.

## State Strategy

Choose the state strategy before opening the browser or starting a server. Record the choice in the quest note or final report so future reviewers know what the evidence represents.

Use shared persistent validation state by default for normal Takode UI/E2E checks. Accumulated sessions, long leader histories, Questmaster data, notifications, Work Board/thread state, reconnection artifacts, and other realistic state are useful validation assets rather than noise to discard. The profile must be documented or explicitly authorized for the task, with known URL/ports and state ownership. Persistent validation state is not permission to mutate the live/session server on `:3456`.

Use isolated temp HOME/state only when isolation, resetability, privacy, or destructive testing matters more than representative accumulated state. This is the safer choice for destructive permission flows, cleanup behavior, migration experiments, failure injection, privacy-sensitive data, reset-sensitive scenarios, narrow frontend-only checks, tests that may create harmful or misleading session data, or any run where stale retained state could confuse the result. Use your `dev-server:companion` slot's HOME through `scripts/validation-server.ts start` (`--fresh` for empty state), then record the slot, HOME, backend port, frontend port, and cleanup performed.

Unported worktree code does not automatically justify empty isolated state. Code and state are separable: for pre-Port UI validation, run the worker worktree frontend/backend on safe alternate ports while pointing it at the authorized persistent validation profile when that profile can be reused safely. If direct reuse would risk corrupting or confusing shared state, use a sanitized copied persistent snapshot before falling back to an empty temp HOME. Record which option you chose and why, especially when persistent state cannot safely run the worktree code.

Use Playground or browser fixtures when the target is a frontend-only component state and the behavior does not need real backend/session history. This keeps setup cheap and makes unusual visual states repeatable, especially for message rows, tool blocks, permission banners, composer states, and compacted/streaming examples.

Use a sanitized copied-live snapshot when a bug is anchored to a specific live session, quest history, or session-store shape that cannot be represented with the shared persistent state or Playground. Copy a session into your slot with `scripts/validation-server.ts add-session` (see **Lease Slots** in the skill), which merges it into the slot without dropping other holders' sessions and makes it unable to run a backend. Copy nothing else by hand, remove secrets or unrelated user data when applicable, run against isolated ports, and remove the copy with `remove-session` when done unless the quest explicitly asks to preserve it.

Curated fixture packs are a later evolution. Do not block current validation on repo-checked fixture packs unless a quest specifically implements them.

## Shared Persistent State Inventory

Before using shared persistent validation state, capture a start-of-test inventory:

- Profile name or state location, if documented.
- Backend and frontend URL/ports.
- Lease owner/status and whether you are reusing an already-running authorized server.
- Known useful scenarios or session/quest IDs you expect to exercise.
- Starting-state caveats that could affect interpretation, such as stale notifications, existing failed runs, large histories, or intentionally retained test data.
- Cleanup and retention expectation for new state created during this run. Useful scenarios should be retained by default with enough provenance for the next tester.

If any of those facts are unknown, write that down before testing. Do not invent missing profile commands, names, ports, owners, or reset policies. If no authorized shared persistent state is available, document that limitation before falling back to isolated state, a Playground/browser fixture, or a sanitized copied-live snapshot.

## Server And Port Safety

Takode agents depend on the live/session server on `:3456`. Never stop, kill, replace, restart, or bind over it during validation.

For normal E2E/browser validation, prefer the authorized shared persistent validation state with documented URL/ports and retention policy. If no such profile is available, fall back to isolated temp state, Playground/browser fixtures, or a sanitized copied-live snapshot and document the limitation.

For isolated validation, start this checkout's backend and Vite on your slot's ports and HOME, from `web/`:

```bash
bun --no-install scripts/validation-server.ts start --fresh
```

It prints your frontend URL, for example `http://127.0.0.1:5182` for slot 2, plus the HOME and log paths; `status` repeats them. Then browse:

```bash
agent-browser --color-scheme dark open http://127.0.0.1:5182
agent-browser set viewport 1440 1000
agent-browser set viewport 430 932
```

Restarting after a code change is `stop` then `start` without `--fresh`, which keeps the scenario you built in the slot HOME. If `start` reports a port in use, find out whose process it is; stop it only if it is yours from an earlier run.

Do not use `make dev` or `scripts/dev-start.sh` for leased validation: their default ports `3457` and `5174` belong to no slot, and `dev-start.sh` may stop processes on those ports.

Do not reset, prune, or clean shared persistent validation state unless the task or documented profile policy authorizes that cleanup. Long-lived validation state is allowed to accumulate useful scenarios, but every retained scenario needs a reason and enough provenance for the next tester to understand it.

## Agent Browser Flow

Run `agent-browser skills get core --full`, `agent-browser --help`, or a subcommand help page if exact syntax is uncertain; the installed wrapper also optimizes screenshot output by default.

If `agent-browser` fails before help or navigation, check local setup before debugging the app:

```bash
command -v agent-browser
agent-browser --version
agent-browser doctor
```

Takode installs a stable wrapper at `~/.companion/bin/agent-browser`; that wrapper expects a real `agent-browser` delegate elsewhere on `PATH`, such as `~/.bun/bin/agent-browser`. The wrapper reports `real agent-browser binary not found outside ~/.companion/bin` when the delegate is missing, and `doctor` reports `No Chrome binary found` when headless Chrome is missing.

Both are machine-level installs, so install them only after the user approves (see **Missing Agent Browser Or Chrome** in the skill). With approval, install the delegate, keeping the dependency policy's 3-day release-age minimum:

```bash
bun add -g agent-browser@0.27.0 --minimum-release-age=259200
```

Then populate the Chrome for Testing cache used by Agent Browser. On Linux, add `--with-deps` so it also installs Chrome's system libraries through `apt` (this needs `sudo`):

```bash
agent-browser install              # macOS
agent-browser install --with-deps  # Linux
```

Confirm with `agent-browser doctor`: its Chrome check and its headless launch test should both pass. The Chrome for Testing cache is `~/.agent-browser/browsers`, for example `~/.agent-browser/browsers/chrome-148.0.7778.97/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing` on macOS arm64, or `~/.agent-browser/browsers/chrome-155.0.8059.39/chrome` on Linux x64.

Typical flow:

```bash
agent-browser --color-scheme dark open http://127.0.0.1:5182
agent-browser set viewport 1440 1000
agent-browser screenshot /tmp/takode-q-N/desktop-initial.png
agent-browser open http://127.0.0.1:5182/#/playground
agent-browser set viewport 430 932
agent-browser screenshot /tmp/takode-q-N/mobile-playground.png
```

The wrapper runs every command in your `agent-browser` slot's session (`takode-browser-N`), so these commands never touch another holder's browser. It leaves an explicit `--session` or `AGENT_BROWSER_SESSION` alone.

Prefer semantic interactions and visible UI checks. Use DOM probes only when they answer an objective question that screenshots or visible interaction cannot, such as bounding boxes, aria state, or exact row counts.

### Screenshots While The Display Sleeps

On macOS, headless Chrome waits for a display frame before capturing, so `agent-browser screenshot` hangs indefinitely while the display is asleep (`open`, `eval` and `snapshot` still work). The Takode wrapper runs `caffeinate -u -t 2` before each screenshot, which wakes the display (the lock screen is enough) and lets the capture finish; the display then sleeps again on its normal idle timer. If you call the real `agent-browser` binary directly, or a capture still hangs, run `caffeinate -u -t 2` yourself and retry. Stop a hung capture by its own PID (`pgrep -fl "agent-browser.*screenshot"`); the wrapper forwards termination signals to it.

### Hover-Only UI In Headless Chrome

Headless Chrome reports no mouse, so `(hover: none)` matches: session hover cards (`hidden-on-touch`) stay hidden and Tailwind `hover:` styles never apply, even after `agent-browser hover`. To check hover cards or hover states, open the browser as one with a mouse: `agent-browser --color-scheme dark --args "--blink-settings=primaryHoverType=2" open <url>` (close it first if it is already open; `--args` splits on commas, so pass only this one setting). Confirm with `agent-browser eval 'matchMedia("(hover: hover)").matches'`. CDP `Emulation.setEmulatedMedia` does not change `hover`.

### Click Targets During Layout Changes

When hover or focus changes layout, validate the complete approach -> transition -> click sequence. Choose the intended click position before the layout-changing approach or focus event, then click that original position without retargeting. Do not silently reposition the pointer, locate the moved control again with a selector, or programmatically focus it to turn a failed interaction into a pass. Verify that the intended action occurred, such as the input receiving focus and accepting typing.

Keep selector-based state checks as useful separate evidence: targeting a control after it moves does not prove the original click target stayed usable. This original-position check applies to layout-changing interactions; semantic selectors remain appropriate for ordinary interactions.

## Agent Browser Cleanup And Display Sleep

At the end of browser validation, close Agent Browser/browser resources you opened before releasing the `agent-browser` lease:

```bash
agent-browser close
takode lease release agent-browser
```

Clean up only resources you own. Do not kill unrelated Chrome, browser, server, or validation-profile processes, and never touch live `:3456` as part of browser cleanup.

On macOS, screenshot or capture work can leave a stale `Google Chrome for Testing` process holding a display-sleep assertion. The observed symptom is a `NoDisplaySleepAssertion` named `Capturing` / `PreventUserIdleDisplaySleep`, which can keep an external display awake long after the capture that needed it has finished. When practical after screenshot/capture-heavy validation, check that no stale Chrome-for-testing display assertion remains:

```bash
pmset -g assertions | rg -i 'PreventUserIdleDisplaySleep|NoDisplaySleepAssertion|Google Chrome for Testing|Capturing'
```

If a stale assertion remains, first try `agent-browser close` while holding the `agent-browser` lease, then re-check. Escalate rather than force-killing processes unless you can prove the Chrome-for-testing process belongs to your validation run.

## Theme And Viewports

Validate with the Ink & Paper scenic background on, the user's everyday look: dark theme on desktop, light theme for phone-size checks (`takode-mobile-ui-design`). `validation-server.ts start` turns Ink & Paper on in a slot that hasn't chosen a background; if a slot shows another background or theme, switch before taking acceptance screenshots. Slot browsers start with reduced motion, so the painting is a still frame in the same colours (moving, it kept about 6 CPUs busy in headless Chrome); for a check about motion, set `TAKODE_BROWSER_MOTION=1` and reopen the browser. Close it with `agent-browser close` when done.

Use at least:

- Desktop: around `1440x1000` for dense workspaces.
- Mobile: at least `430x932`, matching a normal iPhone Pro/Max-sized screen.

Add narrower or wider viewports only when the changed surface depends on them.

## Screenshot And Artifact Handling

Store transient evidence outside tracked source unless the quest explicitly asks for committed artifacts:

```bash
mkdir -p /tmp/takode-q-N
```

Use descriptive names:

- `desktop-quest-detail-open.png`
- `mobile-permission-banner-denied.png`
- `playground-tool-block-streaming.png`

Takode's `agent-browser screenshot` wrapper preserves the original screenshot and returns an optimized `.takode-agent.` sibling by default. Which of the two to read is in Image Reading in your session instructions; the copy is reduced to at most 1920 px and WebP-compressed to fit model image limits. When your backend needs a reduced copy of another tool's image, make it with:

```bash
quest optimize-image /tmp/takode-q-N/example.png
```

Do not recompress paths that already contain `.takode-agent.`. Clean up large temporary directories when they are no longer useful.

When a report, phase note or question shows a screenshot to its reader, use Markdown image syntax with the absolute path of the original, such as `![mobile, permission denied](/tmp/takode-q-N/mobile-permission-banner-denied.png)`. Takode renders it as a thumbnail with its space held from the start, and as a missing-image tile if the file is gone; a plain path is only a best-effort preview. Opening it shows the original at nearly full quality (re-encoded as WebP to save traffic), so make it worth reading:

- Capture screenshots people will read at device scale 2: `agent-browser set viewport 430 932 2`. At the default scale 1, text looks soft on phone and laptop screens.
- When you combine several screenshots into one comparison image, crop them to the part that matters instead of scaling them down. A collage shrunk to a third of its capture size made the user's design comparison unreadable. If the panels do not fit side by side at full size, show one image per option instead.
- Link files rather than attaching them with `quest feedback --image`; attachments are stored reduced for model reading.

Name screenshots and artifact directories so the state provenance is visible, for example `persistent-profile-desktop-quest-detail.png`, `isolated-home-mobile-permission-denied.png`, or `playground-tool-block-streaming.png`. If screenshots come from a copied snapshot, include the snapshot source and sanitization status in the notes rather than only in the filename.

## Playground Coverage

Update and validate Playground when a changed state belongs to the message/chat flow:

- Message rows and grouping.
- Tool blocks and tool summaries.
- Permission banners and approval states.
- Composer states.
- Streaming, subagent, terminal, or thread-related message states.

The route is `#/playground`. Prefer validating the specific section that represents the changed component state.

For Playground, prefer screenshots first. The page intentionally contains many dense fixtures, so broad deep snapshots can produce huge output and fuzzy clicks can target the wrong repeated label or control. When structure or interaction is needed:

- Take scoped snapshots around the relevant section instead of full-page high-depth snapshots.
- Use lower snapshot depth unless the deeper tree is specifically needed.
- Prefer section-specific DOM probes for objective checks such as bounding boxes, text presence, aria state, or row counts.
- After a fresh scoped snapshot, interact through deterministic refs or selectors. Avoid relying on fuzzy clicks for deep fixtures with repeated buttons, labels, or controls.
- If navigation changes the URL but the visible route appears stale, reload before capturing acceptance screenshots and document the reload.

## Surface Heuristics

Questmaster:

- Check both list/card state and detail-panel state when the change affects quest metadata, review state, verification items, or feedback.
- Be careful with mutable quest actions. In shared persistent validation state, prefer read-only visual checks or clearly labeled validation quests unless the quest explicitly authorizes broader state changes. If a created quest becomes a useful scenario, retain it intentionally and document why; otherwise remove or mark it according to the profile policy.

Work Board and thread tabs:

- Verify status movement, attention/read indicators, thread selection, and persistence after navigation.
- Use screenshots before and after tab/session switches when the bug involves stale state.

Chat/message feed:

- Verify streaming, completed, compacted, and tool-result states as applicable.
- Check that messages do not overlap fixed composer or sidebar regions on mobile.
- If a component state cannot be naturally produced, represent it in Playground and validate there.

Permission/tool blocks:

- Exercise pending, approved, denied, cancelled, collapsed, and expanded states when touched by the change.
- Keep permission actions local and reversible. Do not approve externally consequential tools just to get a screenshot.

## Scenario Labels And Handoff

Treat validation state as shared evidence. For each scenario you reuse or create, record a short label in the quest note, such as `large leader history`, `quest detail with User Checkpoint feedback`, `pending permission banner`, or `restored session after reconnect`. Include the session IDs, quest IDs, routes, or screenshot names needed to find it again when those identifiers exist.

At the end of testing, decide what happens to new state:

- Retain representative scenarios that are likely to help future UI validation, and document the label, provenance, and reason for retention. This is the default for useful conversations, sessions, quests, and scenarios created during shared-state validation.
- Remove or mark throwaway state when it is noisy, misleading, sensitive, or created only to exercise a destructive path.
- Leave pre-existing shared profile state alone unless cleanup is authorized and you understand the ownership.
- Close Agent Browser/browser resources, release leases, and stop only the resources you started or are explicitly responsible for. Never kill a server just because it is on a familiar port.
- After screenshot/capture runs on macOS, when practical, verify no stale `Google Chrome for Testing` display-sleep assertion remains; if one remains, close only your owned browser resources and document any residual.

## Phase Note Template

Use this structure in the Work note when browser evidence matters:

```markdown
Validation method: agent-browser workflow using <shared persistent validation state | isolated temp state | Playground/browser fixture | sanitized copied-live snapshot>.
State provenance: <profile name/state location/snapshot source/temp HOME; starting-state caveats; sanitized status when applicable>.
Resources: <leases held, owner handoff, whether an already-running authorized server was reused>; did not touch :3456.
URL/ports/viewports: <backend/frontend URLs and ports>; <desktop/mobile viewport sizes>; dark theme status.
Scenarios: reused <labels/session IDs/quest IDs/routes>; created <new sessions/quests/state and labels>.
Coverage: <workflow steps and expected result>.
Evidence: <original screenshot paths or artifact inventory>.
Cleanup/retention: <what was removed>; <what was retained and why>; <state handoff for the next tester>.
Agent Browser cleanup: <browser closed/released>; <macOS display-sleep assertion check if screenshot/capture made it practical>.
Skipped: <checks not run and why>.
Risk: <remaining uncertainty, stale-state caveats, or guidance gaps>.
```

## Extending This Skill

Add new generalized lessons when a quest reveals repeatable Takode validation friction. Keep `SKILL.md` lean; place detailed workflow notes in this reference or a sibling reference. Add scripts only when they remove a repeated, deterministic source of mistakes.

Create a new quest instead of opportunistically expanding this skill when the change is broad, controversial, or motivated by one major workflow that needs its own design discussion.
