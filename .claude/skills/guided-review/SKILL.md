---
name: guided-review
description: Use only when the user asks for a code review they will read themselves (a guided review of a commit range, branch or pull request in Takode), and when the user's answers to one arrive. Do not use it for reviews agents do for each other or any other review the user won't read. Explains how to write the map for `takode review` and which changes need the user's decision, a careful look, evidence or only a summary, and how to act on the answers.
---

# Guided review

A guided review lets the user review a large change in minutes without giving up the parts only they can judge. You review every line yourself, then publish a **map** with `takode review`. Takode shows the user a walkthrough, one stop at a time: your overview with what you checked and what you summarized listed under it, then each stop with your explanation and an answer field beside the exact code drawn from git, then a wrap-up where the user sends the answers. The full change opens from git with one tap. The user's answers, with an optional message about the whole review and any comments they left on lines of the code, come back to your session as one message.

It is a user-facing feature only: use it when the user asks for a review they will read, not for agent-to-agent reviews such as a reviewer checking a worker's change.

## Workflow

1. Settle the range: `base` and `head` revisions in one repository, usually the commits of the change under review. Line numbers in the map are **new-file line numbers at `head`**. `takode review --outline <base>..<head> [--repo <dir>]` lists each changed file's changed line ranges; read files at `head` (`git show <head>:<path>`) for the code around them.
2. Review the whole change properly before writing anything. Run the tests when you can. When it adds or changes shared code, check whether the default branch already has it (below). The map is a summary of a real review, never a substitute for one.
3. Write the map as a JSON file outside the repository, such as a `reviews/` folder in your home directory (format below, and in `takode review --help`). Its path is shown as the review's source.
4. Check it: `takode review <map.json> --check [--repo <dir>]`. It prints every changed line the map leaves out or claims twice; fix the map until it reports "Map OK".
5. Publish: `takode review <map.json> --thread <main|q-N> [--repo <dir>]`. Leaders publish into the quest's thread. A worker publishes into its own session (`--thread main`) and tells its leader, who shares it where the user reads it (below).
6. When the answers arrive, read them as the user's review, not as orders to implement. They may start with the user's message about the whole review; follow it and the context: whose change it is and what the user asked for. A review of the user's own change often leads to making the changes; a review of someone else's pull request usually does not, and the user may want only your answers, or comments drafted for them to post. When it is unclear what should happen next, ask before acting. Never post to GitHub or message other people as the user.
   Comments on the code come last, under "Comments on the code", each naming the file and lines (numbered as in the file after the change; "removed lines" are numbered as before it), the stop they were made on, the lines quoted as a diff and the comment. Treat each like a review comment on those exact lines, read with the same judgment as the answers: open the file at the head of the range, respond to every comment, and when replying name the file and lines so the user can tell which comment you mean.

## Does the default branch already have it?

A change can add what the project already has, sometimes landed after the change branched. When it adds or changes shared code (code outside the area its authors own, used by others), fetch and search the newest default branch, usually `origin/main` (`git fetch`, then `git grep <term> origin/main`), for functions, settings, hooks or config that already do the job, including sibling methods and base classes of what the change touches. Search by what the code does, not only by its names. Say in one overview sentence what you searched for and whether anything fits. A candidate that fits is a **decide** stop on the new code: whether to use it instead is the user's call. Name candidates you ruled out, and why, in a **checked** stop on the new code, or inside the stop that already shows those lines (two stops can't claim the same lines).

## Sharing a review into another thread

The user reads their leader's threads, not workers' sessions, so a review a worker publishes reaches them only when the leader shares it: `takode review --share <worker session> --thread q-N` (the worker's newest review; `--review <review-id>` picks another). Sharing needs no copy of the repository on the leader's machine: the share keeps the review's saved code, and Full diff still reads git on the machine where it was first published. The share is the same review, not a copy: it has one set of answers, and once shared they come to the leader in that thread wherever the user answers it (the leader's card, the worker's or the Library). The leader passes them to the worker unchanged with `takode send <worker> --forward uN` (the answers message's ID), adding at most a short note. A leader may share from its own session or any session it herds.

## Writing for the reader

Write the review for someone who hasn't read the change and doesn't know the code: the user, or a colleague they show it to. After each page they should know what is going on and what, if anything, they need to decide. They can ask follow-up questions for details, so leave out what doesn't help them follow or decide. Write each stop the way you would answer "what is this, and why should I care?"

- **Explain the few ideas the change rests on, with one name each.** Before writing, name the one to three things a reader must understand to follow the review, such as what the parts are or what a new field or setting does. Explain each in plain words where it first appears, usually the overview, and keep that one name throughout instead of rotating synonyms. When its code identifier shows in a stop's code or a question, tie it to your name once ("the extra instruction, passed as `extra_context`"). Leave out names the reader won't need: lists of configs, class names, call chains.
- **Say why each part is there, and why this way.** When part of the change doesn't follow from its stated goal, say why it is included and whether it could stand alone. When it adds to shared code or a new abstraction where a smaller local change might do, say why the author chose it. If that choice is open, make it the decision, before any question about details inside it.
- **Show behavior with a tiny example.** For a point about behavior, give one small concrete case: an input, and what happens before and after the change.
- **One point per stop, each standing on its own.** Give a stop a plain title naming the choice or risk, not a code label. Open with just enough framing to follow, then say what matters and why, then the evidence. Give a side issue its own stop, or leave it out. Most notes need two to four short paragraphs. Takode shows every decide stop before the check stops, so a stop must not rely on another stop, or on numbered items elsewhere in the review.
- **Questions the reader can answer without the code.** A decide note explains the situation from scratch, says what each answer would mean in practice, and ends with your recommendation and why. Questions and answers name plain outcomes, not internal names.
- **Show only the code that makes the point.** Point a stop at the few lines that show it, and leave forwarding and plumbing to a summary rather than listing many scattered ranges.
- **Keep the numbers and caveats that change a decision**, saying what they mean; drop the rest.
- **Reread it cold before publishing.** Read the overview and each stop as that reader. Fix every term they wouldn't know, sentence that needs the code to make sense, and paragraph that says two things.

## The overview

The overview is the first thing anyone reads, including people the user shows the review to. It orients the reader; it doesn't hold the review. Keep it to one screen (about 150-250 words), in this order: what the change does and why, in a sentence or two of plain words; the ideas a reader needs to follow the stops; your verdict in a sentence; and the decisions waiting for the user, one plain line each. Findings, evidence and search details go in stops and summaries, beside their code; a validation request goes in the stop whose claim it tests. A caveat with no changed lines of its own, such as results quoted only in the pull request's description, gets one short line in the overview. Takode already shows how many decisions, careful looks, checks and summaries there are, and lists your checked stops and summaries right under the overview, so don't count or restate them. When the change is a system with parts, stages or other code it reaches, draw how it works as a ```visual block (the `visual-blocks` skill) and keep the prose to what the picture can't say; a visual works in stop notes too.

The overview, stop notes and summary texts are Markdown shown the way chat shows it, so refer to quests, sessions, messages, commits and files with Takode link syntax, as in chat: `[q-42](quest:q-42)`, `[#5](session:5)`, `[app.ts:42](file:web/src/app.ts:42)`. A bare `q-42` stays plain text. Titles, questions and answers are plain text, so keep links out of them.

## Choosing tiers

Each stop has a tier. Keep the review short: about 3-12 stops for a change of a few thousand lines.

- **decide**: only the user can choose. Cost (paid APIs, more requests, bigger bills), privacy or data leaving the machine (what is sent where, on whose key), security and authority, data kept or deleted, licences and new dependencies, behavior that changes beyond the feature (shared components, app-wide defaults), anything that departs from what the user asked, existing code on the default branch that already does the job, and anything hard to undo. Write a real question with 2-4 short answers (at most 40 characters each, such as "Keep 4", "Cap at 2", "Ask me").
- **check**: worth the user's careful look, but no decision needed: non-obvious mechanisms, assumptions later changes could break, behavior no test can cover, risky code that is right but subtle.
- **checked**: looked risky, and you verified it is fine. The note is the evidence ("every lookup checks the ID before joining the path; a test sends unsafe IDs").
- **summaries**: everything routine: tests, wiring, renames, plumbing, UI details the user already approved, decisions the user already made (say when: "you approved this licence on Oct 19"). Group files by what they do, one sentence or two per group. Takode lists each summary's files with the lines it covers, counted from the diff, so the text needn't name files or count lines.

Rules that keep summaries honest:

- Never bury in a summary something the decide or check rules name. When in doubt, make it a stop.
- New dependencies, changes to login, routes or permissions, deleted or skipped tests, data migrations, settings and secrets, and edits to components many screens use always get a stop, at least `check`.
- Notes say why something matters in plain words, not what the code says line by line. The user sees the code right below.

## Map format

```json
{
  "base": "<rev>",
  "head": "<rev>",
  "title": "Read aloud for assistant messages and reports",
  "overview": "Markdown: what the change does, how, and what the review found.",
  "stops": [
    {
      "tier": "decide",
      "title": "Up to 4 paid speech requests per piece",
      "note": "Slow pieces are requested again; aborted responses may still be billed.",
      "question": "Keep up to 4 requests per piece?",
      "answers": ["Keep 4", "Cap at 2", "Ask me"],
      "code": [{ "path": "web/server/read-aloud-speech.ts", "lines": [79, 118] }]
    },
    { "tier": "check", "title": "...", "note": "...", "code": [{ "path": "...", "lines": [10, 30] }] },
    { "tier": "checked", "title": "...", "note": "The evidence.", "code": [{ "path": "..." }] }
  ],
  "summaries": [
    { "title": "Tests", "text": "53 new tests covering ...", "paths": ["web/server/read-aloud.test.ts"] }
  ]
}
```

Coverage rule: every added or removed line is in exactly one stop, or in a file listed by exactly one summary. A code entry without `lines` covers the whole file. Two stops may not claim the same line, and a stop range must contain changed lines. A file listed in a summary may also have stops; the summary covers the rest of it. A removed line belongs to the range that contains the new-file line it sat before, or, when none does, to a range ending just above it.

The review keeps only the code your stops show (at most 1 MiB in total), so point stops at the lines that matter and summarize the rest; the user reads summarized code in the full diff, which Takode reads from git. Takode shows about 10 lines of the diff around each stop's lines, read from git when the review is viewed, dimmed, with "Show more" for further lines, so the reader sees where they sit; don't widen a range just for context.
