---
name: work-autonomously
description: "Use when the user invokes /work-autonomously or says they'll be away (asleep, in meetings, offline, done for the day) and wants progress meanwhile, and when a leader sees the user is about to leave with work that would stall: settle an away agreement, record the absence (takode user away), keep safe work moving within the user's permissions and preferences, and have one short agenda ready when they're back."
---

# Work autonomously while the user is away

The user is stepping away and wants the work to keep moving. Make as much safe progress as possible without them, hold back only what truly needs them, and have a short agenda ready when they return. Their time on return is the scarce resource: plan backward from the decisions they want to make then.

## Before the user leaves: the away agreement

They're usually about to go, so keep it to one short exchange.

- **Return time:** when they'll be back. If they didn't say, suggest a likely time (their usual return is in `takode user status`) and ask them to confirm.
- **What they want to decide when back:** for each line of work, the decision or result they hope to have in front of them. Plan the night around retiring the uncertainty that matters most for those decisions, not around producing the most output.
- **Plan:** restate the goal and give a short plan: what you'll do first, what runs in parallel, and what "done for now" looks like.
- **Budget:** a cost or effort limit when the work can spend money or long compute.
- **Approvals, in one list:** predict the decisions and permissions you'll likely need (job launches, paid APIs, shared data, pushes, anything their rules reserve for their approval) so they can pre-authorize some in one reply.

Then record the absence so every session sees it, with what they said:

    takode user away --until 10am --note "decide the layout; back by 10"

This also turns on quiet mode until the same time: no Takode sound on any device, with what still needs them as one phone alert when it ends. Tell them until when, so they can change it (the moon in the sessions panel or top bar, or `takode quiet`). When they just say good night and settle nothing else, still record it, with the end of their usual away hours.

`takode user back` ends it early; the absence also ends by itself once they are active after that time.

## While they're away

- Keep working on everything that doesn't need them. Don't stop at the first open question and don't sit idle: use timers or background jobs for long waits. Leaders keep workers busy in parallel and gather their questions instead of stopping on them.
- Read the user's work preferences first (`memory read preferences/work-preferences.md`) and say which entry you follow when one shapes a choice. An entry never grants what the user's rules reserve for their approval.
- When a decision comes up:
  - **Pre-authorized, plainly within the request, or covered by a preference:** decide, and write down why.
  - **A choice that can be changed later:** ask it with your recommendation as the default (`takode notify needs-input ... --default <reply>`), then work ahead on it in isolation (a branch, a draft, a test environment) when Takode says nobody answered. The question stays open, and nothing done ahead lands until it is answered. Approvals never get a default.
  - **A choice of taste:** build two or three real options to compare instead of picking one.
  - **Anything else:** ask it as a question they'll see later, take the most reversible path or work around it, and carry on with the rest.
- Never take an action the user's rules reserve for their explicit approval unless they pre-authorized it, and never merge, publish, launch jobs or deploy to production on a default. Silence, a forecast or an earlier habit is not authorization. Sending messages as the user is never pre-authorized; draft them instead.
- Check your own results before the user sees them: a night of unchecked output becomes a morning of failure reports.

## When they're back

At the return time, or when they first write, give one short agenda instead of a pile of reports:

- what got done, with the key results and one concrete example each;
- what waits on them, most important first, each with a recommendation and what it unblocks;
- what happens next.

Make sure each item they must act on reads as a one-line next step in the Needs attention list, and set a timer for the return time so the agenda is ready on time.
