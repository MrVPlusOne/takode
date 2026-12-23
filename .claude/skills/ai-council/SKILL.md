---
name: ai-council
description: "Use when the user invokes /ai-council, or asks to brainstorm carefully or deeply or to have several models think a question through, and (leaders only, on their own judgment) when a question is high-stakes or would clearly gain from more diverse ideas: several members (models of Claude, Codex and Gemini, or of one of them) each answer it independently, read and critique each other's answers, and one merges them; you write the brief, check the merged answer and give it to the user. Also use when the user asks who takes part in councils (how many members, their models, efforts and focuses), or wants to change it."
---

# AI Council

Different models notice different things: in side-by-side reviews one was the most accurate and readable, while another covered more ground and caught a real bug the first missed. A council gets that diversity on purpose. Each member answers without seeing the others, so none anchors the rest; each then reads the other answers and writes a final one; one member merges the finals. Takode runs the rounds (`takode council`). Your part is the brief at the start and the check at the end.

It takes two rounds of several strong models and usually tens of minutes, so call one for:
- the user asking for it (`/ai-council <question>`, "brainstorm this carefully");
- high-stakes questions where a missed idea or a wrong call is expensive: an architecture or product direction, a research or training plan, a hard-to-reverse decision;
- open questions where a wider spread of ideas clearly helps.

For an ordinary question, think it through yourself. When you call one on your own judgment, tell the user in a line why. A worker whose quest needs one asks its leader, who gets the answer and passes it on.

## Write the brief

Every member gets the same brief. Keep it short: it says what is asked and where to read, and members read the conversation and files themselves.
- **The question** in a few sentences, and what a good answer covers: options with tradeoffs, a recommendation, risks, open questions, or whatever it calls for.
- **Where to read more:** your session number, the thread it came up in, and the user's requests by ID (`uN`), plus the files, quests, memory notes or links worth reading. Members read the conversation with `takode scan <your session> --thread <thread>` and one message in full with `takode read <your session> <uN or index>`. For an image in a request, give the file path `takode read` shows for it.
- **The language** the user should get the answer in.
- **No leaning of your own.** Leave out the option you favor. The conversation may show your earlier views; members treat them as one opinion to test.

Members already know that their job is to think and report without changing files or acting outside, that they work independently and say what they checked, so the brief need not repeat it.

## Call it

```bash
takode council start --title "Where Takode goes next" --thread t-12 --brief - <<'BRIEF'
<the brief>
BRIEF
```

- `--thread` is the thread the question belongs to (`q-N` or `t-N`); a card there shows each member's progress and opens its conversation. Sessions that are not leaders leave it out.
- `--cwd` sets the folder members start in (default: yours): the repository the question is about.
- Members default to the user's list (see "Who takes part"); `--members claude,codex` takes only some of them. When the command says that a provider on the list is not set up on your machine, tell the user the council went without it.

Then go on with other work; leaders mark the thread `Thread Waiting`. You hear once, when the merged answer is ready. Takode wakes a member that makes no progress for 15 minutes, replaces it once if it gets stuck again, and otherwise goes on without it; the result names a member that is missing. A member whose turn fails goes on in its own session. One that the user stopped by hand stays stopped, and you are told: it goes on when they write to it, or with `takode council continue <council> <member>` once you know they want that. A slow member that makes progress is left alone, because it is usually the one thinking longest: replace it by hand (`takode council replace <council> <member>`) only when you see that it is going nowhere.

### Adding something while it runs

When the user says something that bears on the question, or you find the brief was wrong, pass it on instead of starting over:

```bash
takode council add <council> --forward u14                 # the user's own words, with images and comments
takode council add <council> --message "The deadline is Friday, not next month."
takode council add <council> --member codex --message "Look at the server side; the others cover the UI."
```

- Without `--member`, every member gets it as part of the question, and it counts when they critique each other and merge. With `--member`, only that member gets it, to steer it; use that sparingly, since the members' differences are the point.
- Members at work get it at once. A first answer that is in stays, and its author takes the addition into account in its final. A final that is in is revised, even if the council was already merging, which adds another short round. The command says which applies to each member.
- Once the merged answer is in, add small things to it yourself, or use `takode council ask`.
- Start over (`takode council close`, then a new one) only when the question itself is a different one now.

## Check and publish

The message with the merged answer also has how the other finals ended (what changed, what they still disagree on), and names a member whose part it could not show, for you to read. Before the user sees the answer:
- Check it against the user's request and what you know from the conversation.
- See that no disagreement was dropped or softened. Read a final (`takode council answer <council> --member codex`) only where the merge looks thin, one-sided or wrong.
- The merged answer may end with a few good ideas it left out: keep that list, a line each, and drop what isn't worth the user's second look. When the user wanted a wide spread of ideas, read all the finals too: in a comparison on three past questions, members together raised about twice as many useful ideas as one of them, but merged answers kept about as many as a single careful answer.
- Check the claims marked unverified that the recommendation rests on, yourself or through a worker.
- If a member is missing, make sure the answer says so near the top.

Fix what needs fixing, then give the answer: a short one in chat, a long one as a report (`takode council answer <council> --out merged.md`, then `takode report`) with the short version beside it that `explain-clearly` describes, decisions and your recommendations first. When the council serves a quest, record the answer there too (`quest feedback add <quest> --kind artifact --text-file merged.md`).

For a follow-up question, members keep their context for a day: `takode council ask <council> codex --message "..."` (or `all`), and the replies come to you. Idle members use no slot or memory, and the council closes by itself afterwards, so leave it open; `takode council close <council>` is for stopping one that is no longer wanted.

## Who takes part

The user keeps one list of members, three by default, each with a model, a reasoning effort and, where it helps, a focus. The first one merges. Show it with `takode council members`, and change it for the user when they ask:

```bash
takode council members claude fable --effort xhigh         # change a member
takode council members add codex gpt-6.2-sol --focus skeptical
takode council members remove antigravity
takode council members reset                               # back to the default members
```

Settings > AI Council shows the same list. Commands call a member by the name in front of it in that list and in `takode council show`: `claude` when it is the only Claude member, otherwise its model or focus, such as `skeptical`.

With no list, a council has one member per installed provider, or with only one provider its model three times with a focus each (practical, skeptical, exploratory). In a blind comparison on three past questions (December 2026, no tools), one-provider councils of Claude or GPT held up against the three-provider one, and members that differed only in effort did worst. The same model with different focuses is therefore a good council when the user has one provider; lowering a member's effort for variety is not.

Councils are worth each provider's strongest model, so when a stronger one comes out, suggest it, and change it only when the user agrees.
