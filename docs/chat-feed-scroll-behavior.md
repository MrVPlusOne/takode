# Chat Feed Scroll Behavior

This file is the source of truth for Takode chat-feed scrolling behavior.

## Goals

- Keep scroll behavior simple and predictable.
- Preserve the user’s reading position when they scroll away from the bottom.
- Follow new content only when the user is at the bottom.

## Canonical Behavior

### 1. Sending a user message

Sending a new user message does not trigger any special user-turn pinning,
runway creation, or top-alignment behavior.

The new user message is appended to the conversation like any other message.

After send, the feed behaves according to the normal bottom-follow rule:

- if the user was at the bottom, keep following the bottom
- if the user was scrolled up, preserve their current reading position

This holds for every way of sending (the composer, comments and quick replies
to questions), in Main and in leader quest threads. People often send while
scrolled up to comment on what they are reading, so the send must not pull them
away; the Go to bottom button and latest pill show that newer content exists.

A scrolled-up reader stays exactly where they are, not just roughly: a send
changes the feed around them, and each change used to move them a little,
in Safari (no CSS scroll anchoring) and often in Chrome too:

- Saving or sending comments adds or removes "Include my comments" on every
  open question card.
- The sent message starts a new turn, which folds the turn before into its
  summary. When that turn is on screen it now stays open instead.
- The message lands and the thread window is refreshed.

So the feed records the reader's place just before a send or a comment change
reaches the page (the message their comments are on, else the message at the
middle of the feed) and holds it there for a few seconds, the way a jump to a
message is held (section 6). Touching or scrolling the feed lets go.

The refreshes after a send and after an answer never take away what the feed
already shows. A feed tells the server which part of the conversation it reads;
when that part reaches the newest messages, it reads through the newest, so the
messages that arrived since (often the answer being read) stay on the page. Before,
the refresh re-sent only the range the feed first loaded: the newest messages
vanished from under a reader who was near the end but not following, the view
jumped back to older messages, and the newer ones came back only after scrolling
down.

There is no dedicated "scroll the new user message to the top" path.

### 2. Bottom-follow rule

The feed maintains a simple sticky-bottom model:

- when the user is at the bottom, new content should keep the feed at the
  bottom
- when the user is anywhere above the bottom, even a few pixels, new content
  should not force the viewport to move

"At the bottom" means the real conversation bottom, excluding trailing space
reserved for overlays and explicit passage navigation. Scrolling up stops
following. Following resumes only when the user scrolls back down to that real
bottom (or uses the jump-to-bottom control); getting close to it is not enough.
Slow scrolls arrive in steps of a few pixels, and content that updates below a
reader every second, such as a waiting worker's live preview in a leader quest
thread, would otherwise pull them back down on every update.

An upward step that still ends at the real bottom does not stop following. The
browser makes such steps itself when content below the viewport shrinks (for
example after Go to bottom replaces an older window with the newest one); treating
them as the reader scrolling up silently turned following off while the view sat
at the bottom.

A feed at the bottom ends its content above the floating status chips at its
bottom edge (a leader's "Active in" pill, timers, Next), not under them: every
landing at the bottom (following, Go to bottom, restore, send) keeps their
measured height clear, and a following feed moves up by it when the chips first
appear. Without chips the content ends at the feed's edge.

The top works the same way: every feed keeps one row of floating chips' room
above its first content (a quest thread's chips, the Codex subagent control,
live terminal and subagent chips), or the chips' height when they are taller,
so scrolled to the top no chip covers the first line. The room is there even
without chips, so chips that come and go during a turn never move a short
conversation. Mid-scroll the chips float over whatever is under them; scrolling
a little uncovers it. A feed with a pinned quest strip keeps no extra room: its
controls start below the strip.

While the feed follows, the browser's own scroll anchoring is off: the feed keeps
itself at the bottom. When the feed narrows and its text reflows (opening the side
column), anchoring scrolled it, and that scroll read as the reader leaving the
bottom, which ended following some way above it. A reader scrolled up keeps
anchoring, which holds their place through such reflows.

Keeping itself at the bottom covers changes anywhere in the feed, not only in the
newest messages: whatever changed, a following feed goes back to the real bottom.
Content that renders late above the view, such as a report or quest card filling
in after a thread opens, otherwise pushed the newest messages out of view, and the
thread seemed to creep up to an older message by itself.

While the user types in a field inside the feed (an answer, a comment) with a phone's
keyboard up, `keep-typing-in-view.ts` holds the feed at that field: new content does
not scroll it, and its moves are not the reader's, so whether the feed follows stays as
it was. When the keyboard closes, the feed goes back to where it was before.

On desktop, the expanded composer overlays a fixed compact dock. Its measured
overlap adds manual scroll range so the last passage can be read above it;
expanding or collapsing never requests a feed scroll. Retain the greatest measured
overlap while viewing the same destination, including after collapse or draft
shrinkage, so the browser cannot clamp a position reached using that range.
Changing destinations releases that reservation. In-flow touch layouts do not
reserve additional composer space.

### 3. Streaming behavior

During streaming:

- if the user is at the bottom, the feed may keep up with streaming output
  using immediate bottom alignment
- if the user has scrolled up, do not auto-follow continuously

This preserves the previous behavior where streaming does not interrupt manual
reading once the user has moved away from the bottom.

### 4. Jump-to-bottom and latest-indicator behavior

The existing jump-to-bottom button remains the manual way to return to the end
of the conversation.

Clicking it should scroll to the real bottom of the feed so the last rendered
message aligns naturally at the bottom of the viewport, above the floating status
chips there.

The feed may also show a passive "New content below" indicator when:

- the user is no longer sticky to the bottom, and
- newer content has appeared below the last real content bottom they had
  already seen, or
- the feed has restored into an older section window that still has newer
  sections below

Growth alone is not newer content. A report or an image that finishes loading, or
something the user unfolds, makes the feed taller without anything new at its end,
so the indicator also needs the newest message to have changed since the content
bottom was last seen (`newestContentKey`).

The latest indicator is only an affordance to jump back to the real bottom. It
must not change the user’s current scroll position by itself.

Switching away from a session and then back again must not resurrect the latest
indicator purely because the browser restored an older saved baseline. On
session restore, the browser should treat the currently restored content bottom
as the new baseline for that viewing pass.

After a restore, the latest indicator should only appear again when:

- genuinely new content arrives after the restore while the user remains away
  from the bottom, or
- the restored section window still has newer hidden sections below

### 5. Session restore

A conversation (a chat or a leader's thread) goes back to
where it was left only if it is one of the last three places left in this
browser, or was left less than 30 minutes ago. An older one opens at its latest
messages, as Slack does: see "Opening at the latest" below. Each saved position
records when it was left; positions handed over by another browser carry the
time they were left there. The rest of this section is about places that do go
back to where they were left.

Restore a saved stable message and its offset when possible. A turn-only saved
position can restore by that turn; a missing message must not be substituted
with its turn's beginning. An off-window target is looked up through the server,
and unrelated window updates do not establish that the lookup failed.

If the target's authoritative delivery still cannot restore the anchor, go to
latest. Coordinates alone cannot reliably identify a position in a bounded
window, so an unanchored saved position in that mode also falls back to latest.
The unwindowed feed retains its proportional-coordinate restoration. A valid
reading position of a recent place restores regardless of its age. Fresh explicit
navigation takes precedence over restoration and cancels a pending restore.

If the user left at the bottom, restore the real bottom. Latest navigation also
preserves bottom-follow intent while its requested window is loading.

If the user left the session scrolled up, restoring that position must not by
itself imply "new content below". The latest-indicator baseline resets to the
restored content bottom for the new viewing pass.

There is no special anchor-restore path tied to the latest user turn.

#### Opening at the latest

An older place, or one never shown, opens at its latest messages. When thread
status rows sit under the last message (Thread Waiting or Ready, a waiting
worker's live preview), the view lands just above them, with the last message at
the bottom of the view, and holds that spot while the feed finishes rendering
until the reader scrolls. That is a reading position, so new content does not
pull the view down; without such rows the view is at the real bottom and follows
new content.

When unread answers or reports of the conversation sit above the view, a pill at
the top of the feed says how many ("2 unread"); a tap jumps to the nearest one,
which a short blue bar in the left margin marks. Each one leaves the count once it has
been read by its beginning showing in the focused chat. Clicking a thread's tab or opening a topic follows the same rule
even when it has unread results; Next, notifications and message links still
land on their message.

### 6. Jumping to a message

A jump to a message (the attention chip's Next, notification and message
links, search results) centers the target and then keeps it where it landed
while the feed finishes rendering around it: content that mounts late, such as
a quest thread's description and completion cards or images, must not push the
target away. Browsers with CSS scroll anchoring often do this themselves, but
iOS Safari has none, so the feed corrects the scroll position after each size
change of its content. The target lets go as soon as the user touches or
scrolls the feed, navigates elsewhere, switches thread, or after a few seconds.

A held target is a reading place, so nothing but the reader can turn it into
following the bottom. A jump to a message near the end often stops short at the
content's end, and the browser's own scroll anchoring then scrolls the feed as
content renders above; neither scroll is the reader's, and reading them as a
return to the bottom started following, which turned anchoring off and pulled
the view down in steps while the thread finished loading. For the same reason a
scroll of Takode's that the browser stops at either end of the content still
counts as Takode's. When the content under the target gets shorter while it is
held (the full window replacing the jump's first few messages, a later turn
folding), the feed adds room at its end instead of letting the target slide down.

When the loaded window lacks the target, the feed asks the server for the window
around it and shows `Loading conversation...` until that window arrives, instead
of the window it holds (unrelated messages) or nothing but the question card an
open needs-input notification draws on its own. The feed stays blank for the
first quarter second, since most jumps land within half a second. Only the reply
built for the target, which names it, ends the wait: a delivery for something
else that lands first (the latest window the view asked for when it opened)
neither ends the loading state nor abandons the jump. A jump into a conversation
whose first window is still on its way waits for that window and then looks the
target up. A lookup whose reply is lost (the connection dropped, as when a phone
goes to the background) is sent again once the connection is back, or after
about nine seconds without a reply; when that one gets no reply either, or the
reply comes back without the target, the jump lands on the latest turn.

### 7. Returning to a recently viewed session

The last three sessions viewed stay mounted but
hidden, so going back to one shows it exactly as it was left: the same scroll
position, open thread and expanded content, with no reload. A hidden session runs
none of its effects (it sits in a hidden React `Activity`), so it does no work
and never counts as being viewed: it marks nothing read and sends no viewing
signal. Only the session on screen does. Older sessions are rebuilt on return and
open as described above: where they were left if recent, else at the latest.

Whether a report or a long user message is expanded is the session's state,
kept on the server: a reload or another browser shows it the same way.

### 8. Cold session hydration

When switching to a session whose full history is not yet loaded in the browser:

- the feed should show an explicit `Loading conversation...` state instead of
  the normal empty-conversation UI
- the feed should not look empty and then suddenly populate
- the first authoritative history render should not trigger a visible
  top-to-bottom smooth scroll animation

In practice, this means restore/follow logic should wait until the first
history payload has landed for that session.

## Non-goals

- No send-time auto-scroll to place the newest user turn at the top
- No send-time scroll runway or automatic following of overlay clearance
- No special session-restore anchor model for running turns

## Expected UX outcome

- When you are reading at the bottom, the chat keeps up with new content.
- When you scroll up, your position stays stable.
- Switching sessions restores the old scroll position or bottom state without
  extra send/runway behavior interfering.
- Cold session switches show a loading conversation state instead of a blank
  feed, and history should appear without a disorienting scroll-on-appear.
