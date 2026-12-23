---
name: quiz
description: "Use only when the user explicitly asks for a quiz: to be quizzed on a topic, or for quiz questions about some work. Never make one on your own."
---

# Quiz

A quiz is a short set of question/answer pairs stored on a quest. Takode shows it as a card with hidden answers, so the user can test what they learned. It is for the user's active recall, not for future agents.

## Attach it to a quest

Write the items to the quest the topic belongs to (as a worker, normally your own quest), then check them:

```bash
cat >/tmp/quiz.json <<'EOF'
[
  {
    "question": "Why does the retry loop stop after the third failure?",
    "answer": "- The backend marks the job failed after three attempts\n- Further retries would reuse the same expired token",
    "source": "retry design notes"
  }
]
EOF
quest quiz set q-12 --items-file /tmp/quiz.json
quest quiz show q-12
```

`quest quiz set` replaces the quest's whole quiz, and earlier cards then show the new one, so look at an existing one first; `quest quiz clear q-12` removes it. `source` is optional: where the answer comes from.

When no quest fits, don't file one just for the quiz: ask the questions in your reply and give the answers once the user has tried them or asks.

## Show it

Put `{[(Quest Quiz: q-12)]}` on a line of its own, outside any code block, where the card should appear. The line is hidden and the card takes its place. It never replaces the message's own summary or answer. A wrong ID or a quest without a quiz shows nothing.

- **Leaders:** write the answer or completion summary first, and say what the quiz covers. Keep the directive out of it: put it after a `---` line in a separate commentary block (`:C`) of the thread where the user asked, whichever quest holds the quiz, before any `Thread Ready` marker. Check a quiz a worker made with `quest quiz show q-N` before showing it.
- **Workers with a leader:** when the user asked you directly, show it in your own reply. When the request came through your leader, say in your handoff which quest has the quiz and that the `quiz` skill says how to show it.

## Good items

- Make each question self-contained: answerable from the question and the quest record, without remembering side discussions.
- Ask about the topic the user named, or the work they want to be quizzed on, and about what they would not already know: mechanisms, root causes, findings, validation limits, failure modes, procedures, surprising facts and reusable lessons that came out of it.
- Do not ask the user to recall what they requested, chose or approved. Reject "Which option did the checkpoint accept?" or "What should `Thread Ready` do?"; ask "What internal mechanism carries ready-result unread state?" when the answer came from the implementation.
- Leave out facts that only future agents need; those belong in memory notes or instructions.
- Use plain-language answers, with bullets when an answer is a list. Keep the set short, and avoid trivia, fixed quotas and repeating the debrief.
