# Takode Changelog

## December 2026: one list for everything that needs you

Running several leaders used to mean checking several places. Now the sessions panel's Threads view is the one list of what waits on you, across all your leaders, and a bell with a number opens it from anywhere. A single background **assistant** serves every leader: it names threads, writes their news lines and notes the next step each item needs from you. Turn on Assistant Order in Settings → Notifications and the list also reads from top to bottom by what matters: Your turn, To read, FYI, then everything that can wait. Anything you put off with Later stays quiet until its time.

Takode interrupts you less, too. A question rings your phone only when you aren't already in Takode, quiet mode silences every device with one switch, and telling any leader you're going to sleep turns it on by itself. While you're away, agents keep the safe, undoable part of the work going: a question can carry a default answer that its agent goes ahead with, and nothing done that way lands before you have answered.

Leaders also have new ways to put many agents on one problem. For a hard question, an **AI council** has several models answer on their own, read and critique each other, and merge the result. For many small pieces of one job, a **batch** runs them side by side under one worker without waking the leader for each. Claude Opus 5.6 is now the default Opus on GitHub Copilot, and when a model's safety checks refuse ordinary work, the turn carries on with another model instead of leaving the session stuck.

The rest makes Takode nicer to live in. The terminal has a window of its own that survives restarts, Read aloud speaks with Gemini's voices, and dictated text appears about two seconds sooner. Four painted scenes can sit behind your conversations, and a click on Tako clears everything away so you can look at them. Leaders with very long histories open several times faster, sessions on other machines pick up by themselves when their machine returns, and saved conversations hold up better when a machine stops at the wrong moment.

## November 2026: threads, topics and the Scribe

Every conversation with a leader is now a thread. A leader opens on Home, which lists its threads with a line of news each and pins anything waiting for you on top; the sessions panel's Threads view does the same across all your leaders, and the side column is a temporary workspace where you dock a thread you are waiting on while you keep working elsewhere. Each leader's Scribe, an agent working in the background, names new threads and files them under a few broad topics. The [release note](docs/release-notes/threads-and-topics.md) explains the idea, common workflows and why it works this way, and the dated entries below list each change. (Since December, one assistant for all your leaders does the Scribes' work, and topics are retired.)

## October 2026 release: one Takode across your machines

Until this release, every Takode session ran on the machine that hosted the Takode server. That works until the code you care about lives somewhere else: a cloud workspace, a GPU box, a second computer under your desk. The headline of this release is that one Takode now spans all of them. The server becomes the **coordinator**, which keeps your sessions, quests, work boards and memory in one place, and any machine you register as a **host** can run sessions for it. You keep one browser tab and one session list, and your leaders can start workers wherever the code and the hardware are.

Adding a machine takes two steps: register it with `takode host add` or in Settings → Hosts, then run `takode node` on it. The node dials out to the coordinator, so the host needs no open inbound ports. It signs in with its own token and keeps its own Claude Code and Codex logins. Everything that touches files runs where the files are: Git status, diffs, file previews, worktrees and terminals for a session all run on its machine. The new-session dialog has a machine picker that browses that machine's folders and branches, every remote session carries a chip naming its machine, and a leader can place a worker on a particular machine with `takode spawn --host`. Agents on a host use quests, memory and the Takode commands just as they do locally. All of their reads and writes go through the coordinator, so your data never splits into diverging copies. The [remote hosts guide](docs/remote-hosts.md) walks through the setup, including tunnels and shared machines.

Working across machines also made sessions sturdier everywhere. Sessions now keep running while you restart the Takode server, both on hosts and on the coordinator's own machine, and the restarted server picks them up where they were, pending permission requests included. Restart Server first brings the server's checkout up to date with the branch it tracks, and hosts started with `--auto-update` follow the coordinator onto the new build. When a turn loses its connection to the model API, it now pauses and continues on its own once the network is back instead of failing. If you outgrow a machine, you can move the whole coordinator to another one; the [coordinator move guide](docs/moving-the-coordinator.md) covers rehearsal, cutover and rollback. For reaching Takode from other machines, an optional browser login password guards the app, and a separate token-only host port keeps a tunnel on a shared machine from exposing your server.

The rest of the release is about spending less effort keeping up with your agents. Unsent drafts, including composer text, attached images, comments and half-answered questions, are kept by the server and follow you between your laptop and your phone. An attention list in the top bar gathers every question, Notify Me result and unread result across your sessions, and Next steps through them in priority order. Leader threads show a live preview of the worker they are waiting on, open with a card describing the quest and close with its final summary, and a Board button opens the work board from any thread. Agent activity between messages collapses into compact cards with a one-line summary, and a needs-input question now arrives as an ordinary explanation followed by a short question card, which you can snooze until later. Phone alerts can also go through Web Push, alongside Pushover.

Under the hood, Claude sessions now run only through the Claude Agent SDK, with Claude's native Auto permission mode, a reasoning effort picker and the model list Claude Code itself reports. Teams that share a branch can turn on a landing queue that tests waiting changes together and lands them, so workers are free as soon as they submit. Switching sessions over a slow connection is much faster thanks to compressed traffic and a reused connection. The dated entries below list every notable change.

## [0.47.0](https://github.com/MrVPlusOne/takode/compare/the-companion-v0.46.0...the-companion-v0.47.0) (2026-12-24)


### Features

* **antigravity:** alert when Antigravity skips the compaction Takode asked for ([b32fdfe](https://github.com/MrVPlusOne/takode/commit/b32fdfe328fae7895e2bfad45cbd03ffd607e7fc))
* **antigravity:** compact before a message would overflow Copilot's request limit ([5e672d3](https://github.com/MrVPlusOne/takode/commit/5e672d3db8600e3faa0b6cc0a51df4544bfde7c7))
* **antigravity:** compact within a long turn before a request would overflow ([342624a](https://github.com/MrVPlusOne/takode/commit/342624a6251936f512d0569d74262f7008bd94a1))
* **antigravity:** offer Antigravity in Settings session defaults and worker slots ([9c67df6](https://github.com/MrVPlusOne/takode/commit/9c67df6b0d24291e454ae27dc7d93b36f34404c9))
* **antigravity:** personal instructions and instruction-change notes ([c1c809f](https://github.com/MrVPlusOne/takode/commit/c1c809f76354ef5132921d9209c1e9d8407151d6))
* **appearance:** a bigger Tako in the app icon, and warm moonlight on the night one ([d712707](https://github.com/MrVPlusOne/takode/commit/d712707eaf6bcd03ce436e0e97170580ec2b865c))
* **appearance:** a glowing vermilion caret and a forged caret in the Typing Feel demo ([8f2f534](https://github.com/MrVPlusOne/takode/commit/8f2f53485792981114952541c4770a975d8daa2b))
* **appearance:** a new app icon in the Ink & Paper style, with a night version for the dark theme ([2b275f1](https://github.com/MrVPlusOne/takode/commit/2b275f1f3bf52fd7c9db9774418621017566445f))
* **appearance:** a sea of clouds drifting through the Ink & Paper valleys ([1b59c7f](https://github.com/MrVPlusOne/takode/commit/1b59c7ff1eb76eec3eae80c95e55fc136b900d34))
* **appearance:** a Typing Effect setting, and the caret's glow follows the caret ([7d5a564](https://github.com/MrVPlusOne/takode/commit/7d5a564cf66f2779ad9bd8da9ac1cb5227f87fdb))
* **appearance:** chat inputs get the forged caret, fireflies and petals, and composing pinyin reads at night ([032a326](https://github.com/MrVPlusOne/takode/commit/032a326fb9c704e860d366a3f23861b2737f0399))
* **appearance:** each message on its own sheet over the scenic painting ([476930f](https://github.com/MrVPlusOne/takode/commit/476930faa58cd7d5e45b53ad9f87797611b3f9dc))
* **appearance:** every typed character throws its own small burst, with day throws to compare ([222a917](https://github.com/MrVPlusOne/takode/commit/222a91714c1f94ccfb4f4fc0f240ea136ad79ed1))
* **appearance:** fireflies and day drifters for the forged caret in the Typing Feel demo ([e4b6ab9](https://github.com/MrVPlusOne/takode/commit/e4b6ab947bad6fb1e792059ff2cc8f1081a06913))
* **appearance:** four forge spark variants with the warm edge in the Typing Feel demo ([1d84802](https://github.com/MrVPlusOne/takode/commit/1d84802b81d5690f2a882f4aa6d28764fcc92977))
* **appearance:** gold leaf drifts out like a falling leaf, some night sparks float on as red embers ([a5083fd](https://github.com/MrVPlusOne/takode/commit/a5083fdba4717008db3d4b37a7281c4dc3f9043f))
* **appearance:** Ink & Paper celebrates a finished quest with ink fireworks and a seal ([ae44de3](https://github.com/MrVPlusOne/takode/commit/ae44de3bc34a4c09d452feeb87dc014f95219265))
* **appearance:** Ink & Paper is the colour version; a crisp edge on the paper sheet ([77748bf](https://github.com/MrVPlusOne/takode/commit/77748bf53d0905247ab530ab2423612e8c3bbb16))
* **appearance:** ink-wash leader portraits for Ink & Paper, and a third as many cats ([cc937af](https://github.com/MrVPlusOne/takode/commit/cc937af0ec6d67a283767baa2347e9fa9695a1e6))
* **appearance:** living water, swaying pines and an Ink & Colour choice ([b1601c7](https://github.com/MrVPlusOne/takode/commit/b1601c743e4feb293305dfb4874b2d889ff744a7))
* **appearance:** new answers arrive like ink, and a Playground demo of typing feels ([29acc72](https://github.com/MrVPlusOne/takode/commit/29acc720a5ff73feb2acfc1b097dfc31f0e5752d))
* **appearance:** paper and silk textures for the Ink & Paper UI ([05313d2](https://github.com/MrVPlusOne/takode/commit/05313d26a4cba8f340680992d4d2180221d72cc7))
* **appearance:** pick the typing effect for each theme, sparks by default, and try it in Settings ([8ed422a](https://github.com/MrVPlusOne/takode/commit/8ed422a80c5976fa05dc32f50537bfc4864a5660))
* **appearance:** Rainy Window, Jade Pond and Starfall replace Summer Meadow and Seaside Town ([5828d40](https://github.com/MrVPlusOne/takode/commit/5828d405195888e31339d1cef753762bea97a33a))
* **appearance:** the Typing Feel demo tries caret styles that add no typing latency ([3aa839f](https://github.com/MrVPlusOne/takode/commit/3aa839f5b85b5082a95d3c8bbd78a9aca5ee692e))
* **assistant:** carry the user's instructions for each Scribe over to that leader's items ([1db492f](https://github.com/MrVPlusOne/takode/commit/1db492fc7e907a9a58fd4dea134d5faff0dfb696))
* **assistant:** one assistant keeps the Threads list in order, replacing the leaders' Scribes ([04f434d](https://github.com/MrVPlusOne/takode/commit/04f434df61605be399f83824eae200ec8e6213bb))
* **assistant:** pass items stalled on the user to the assistant, which reminds their leader ([e1cb994](https://github.com/MrVPlusOne/takode/commit/e1cb994cde93398ee4e01d8df969f3b99fb5128d))
* **assistant:** start the assistant with the user's saved instructions, and say how to handle direct requests ([84046b0](https://github.com/MrVPlusOne/takode/commit/84046b0ef5fb4a634db965b498f27e09653017c9))
* **attention:** a thread's step waits while its work runs, unless the assistant says it is ready ([e808a5a](https://github.com/MrVPlusOne/takode/commit/e808a5a53bf2610173796eb64674c3dd550e3b7f))
* **attention:** attention order v2 ([2762057](https://github.com/MrVPlusOne/takode/commit/2762057abc5accc78aea0bcd1f198dcfc3c1caa1))
* **attention:** count a stated time's lead in hours the user is usually around ([861fe50](https://github.com/MrVPlusOne/takode/commit/861fe50bec460cd615c6811182d229031a442d9b))
* **attention:** label what waits on the user within seconds ([e511ec8](https://github.com/MrVPlusOne/takode/commit/e511ec817bdde6c5c475546a038763f2522b57a5))
* **attention:** leaders can answer quietly, without making the thread unread ([6c93d7b](https://github.com/MrVPlusOne/takode/commit/6c93d7b92c285f7edc906c17ac73826c820b959a))
* **attention:** leaders put a question away when the user says it can wait ([71ad033](https://github.com/MrVPlusOne/takode/commit/71ad03329a92b4dacf5669984ecc26d7e052c8bb))
* **attention:** one list to go through from top to bottom, and fewer messages in it ([08e887c](https://github.com/MrVPlusOne/takode/commit/08e887c19d4868b564c6ba4c053dd0f1d896ac4f))
* **attention:** open Needs attention rows on tap instead of a Go to button ([94ead3e](https://github.com/MrVPlusOne/takode/commit/94ead3e4a53eb47bf0633de8d908ad2e77097519))
* **attention:** opt-in assistant order for the Needs attention lists ([5c18e10](https://github.com/MrVPlusOne/takode/commit/5c18e10b00b6a8671ad5fd8958574fd145f500e6))
* **attention:** read the assistant order top to bottom in three sections ([e2a37b6](https://github.com/MrVPlusOne/takode/commit/e2a37b69cbbb556fb0c0ff94882c59061cf5badb))
* **attention:** say that a question put off still goes ahead on its default ([9aabe43](https://github.com/MrVPlusOne/takode/commit/9aabe430a54cf5b3a022d9d77683ad577a1e5848))
* **attention:** steps possible only later wait in Everything else; urgency by how long a step takes ([68ec156](https://github.com/MrVPlusOne/takode/commit/68ec15677bdc12283a214a2ccca51aa555307615))
* **attention:** the Threads list is the one attention list, opened by a bell count ([2f724f0](https://github.com/MrVPlusOne/takode/commit/2f724f08b6af5fd87657302cd7a172a40c636033))
* **attention:** Your move line on a thread's unread row; snooze it with the thread ([fe0de41](https://github.com/MrVPlusOne/takode/commit/fe0de41ad422476289d4719dbb2ed672e6736206))
* **attention:** Your move threads the Scribe marks for the user's next step ([cacf44a](https://github.com/MrVPlusOne/takode/commit/cacf44aefdce406f8bdefe4f6ffd4d378094733a))
* **backends:** add Antigravity as a session backend on GitHub Copilot ([23d28b5](https://github.com/MrVPlusOne/takode/commit/23d28b51518075db24bed20f3b3d5356c5483409))
* **batches:** run many similar pieces of a quest as a batch under its owner ([756eee6](https://github.com/MrVPlusOne/takode/commit/756eee6640b06c3ca2d91747689214f009fed31d))
* **batches:** wake the owner once when a batch is done, and let it change that ([0521c5d](https://github.com/MrVPlusOne/takode/commit/0521c5dc323a5371cddbf4876c033ac80ec7615f))
* **bridge:** remind a session that drifted out of the user's language ([6a08bce](https://github.com/MrVPlusOne/takode/commit/6a08bceb3617b789b187260502e0a7e79544beca))
* **chat:** show on-demand browser and app previews in worker and leader threads ([ea1f5b6](https://github.com/MrVPlusOne/takode/commit/ea1f5b6c5f22478fe74a52df416ff68b6713b284))
* **claude:** a turn the model's safeguards refuse continues on another model ([8693533](https://github.com/MrVPlusOne/takode/commit/8693533fc82fd24e140fe9de746de164ccbe72f4))
* **claude:** compact for images only when a request would not upload in time ([7642467](https://github.com/MrVPlusOne/takode/commit/76424674d98537c8b58fb2ed65c4ee9d28ee7b7a))
* **claude:** keep image-heavy Claude sessions under Copilot's request limit ([31ccec6](https://github.com/MrVPlusOne/takode/commit/31ccec62f7c607994767b0901a665e7f9de53538))
* **claude:** let sessions on a server coordinator hold 10 MB of images before compacting ([503229e](https://github.com/MrVPlusOne/takode/commit/503229e2c75f616f2dca6464666e4dc8d95da23f))
* **claude:** lower effort and continue when Copilot cuts a 10-minute request ([6a55eb6](https://github.com/MrVPlusOne/takode/commit/6a55eb66f3324a59f394c2bfcc20d7f73df7370b))
* **claude:** turn Claude Code's own auto memory off in Takode sessions ([0729628](https://github.com/MrVPlusOne/takode/commit/072962834eaff7aee6fb192c2e6afbd070028ab2))
* **cli:** read what a session was told with takode info --instructions ([3194aa4](https://github.com/MrVPlusOne/takode/commit/3194aa4b042ce92be26b35076b1ec0d1d70223ab))
* **composer:** a leader pauses instead of stopping ([ef059fe](https://github.com/MrVPlusOne/takode/commit/ef059fee55ef49c7b99a29bfb1d743a70849c093))
* **composer:** a ring circles Send while a send waits for uploads ([b31e7f7](https://github.com/MrVPlusOne/takode/commit/b31e7f75ebf4ebd2523302c6f6ec98f749911ff7))
* **composer:** comment chips float above the message box, with a +N list ([a06b599](https://github.com/MrVPlusOne/takode/commit/a06b599d756efe0231172820c1b592e29638c397))
* **composer:** go to an open question from the message box, and back ([ac3431e](https://github.com/MrVPlusOne/takode/commit/ac3431ea8c88df7d28211116351c1a2fd54d08c3))
* **composer:** keep a plain Tab inside message boxes ([cfed51b](https://github.com/MrVPlusOne/takode/commit/cfed51b1e6cd6f586890cd3afef7208c35f5b42c))
* **composer:** keep the thread's next step and open questions at the message box ([c04e914](https://github.com/MrVPlusOne/takode/commit/c04e914072f22ed5794ecd8f999c8956fec31847))
* **composer:** Markdown box for every chat input, with quest and session links ([9b570e4](https://github.com/MrVPlusOne/takode/commit/9b570e4e2ae270d4d3fca9a7c49336052cd2fb72))
* **composer:** Markdown message box by default, with link cards and Cmd/Ctrl+click ([cc0072a](https://github.com/MrVPlusOne/takode/commit/cc0072a68e8a5115bb10eac2d17f96998092197d))
* **composer:** preview rich-text message boxes behind a Settings switch ([54ad2e1](https://github.com/MrVPlusOne/takode/commit/54ad2e13caf5cbccf3d70fbf42d7a1f0233b0872))
* **copilot:** offer Fable 5.2 to Claude sessions when Copilot serves it ([8ff238c](https://github.com/MrVPlusOne/takode/commit/8ff238c6b9edd190a4a1ffc7c82eb92a368e9dc5))
* **copilot:** offer Opus 5.6 as the default Opus, with Opus 5.5 still listed ([9e55614](https://github.com/MrVPlusOne/takode/commit/9e556149c3b980071e54e65d1aa1661139b8dc29))
* **copy:** underline in drafts, and Slack copies in Slack's own clipboard format ([db73997](https://github.com/MrVPlusOne/takode/commit/db7399757a3d74cc8a9600065c8d420f69c44ae9))
* **council:** /ai-council asks several models, has them critique each other and merges ([ef79e93](https://github.com/MrVPlusOne/takode/commit/ef79e937b8773efca3a74bb589e03cbfc877ffe9))
* **council:** choose who takes part in AI councils in Settings ([34e9212](https://github.com/MrVPlusOne/takode/commit/34e9212ba1dd3a184250e8bb888d6400a0b7705f))
* **council:** merged answers end with the good ideas they left out ([fcc7bd7](https://github.com/MrVPlusOne/takode/commit/fcc7bd791f3c3db1d79f5bd547904a7f5f97059d))
* **councils:** add to a running council, for every member or just one ([8f46a84](https://github.com/MrVPlusOne/takode/commit/8f46a8497da22058e07bccb9379302c70fd0acdb))
* **diagnostics:** the UI log notices flicker by itself, and two connection notices stop blinking ([3da381b](https://github.com/MrVPlusOne/takode/commit/3da381bce5daf74f11e4508aabba7108fb16b8e8))
* **dispatch:** pass the user's request on in their words, with facts instead of rules ([0b949a0](https://github.com/MrVPlusOne/takode/commit/0b949a0a077ff3ef241610620fe4c5122a0b2348))
* **exec:** wake agents when commands run past a soft notify-after limit ([66658cb](https://github.com/MrVPlusOne/takode/commit/66658cb6fdcc38a9fd387f7388daf8c2c2131667))
* **feed:** changes card for each finished quest round ([964071c](https://github.com/MrVPlusOne/takode/commit/964071ca64664ee03a17097415958388490f2cff))
* **feed:** list waited-on quests instead of their workers in a quest tab ([96df65a](https://github.com/MrVPlusOne/takode/commit/96df65abf52d5f913c70098e63ebc6d716ccfc6e))
* **feed:** on phones a user message's time starts its bubble's header ([ea6614c](https://github.com/MrVPlusOne/takode/commit/ea6614ca2157dbf0f509e7a3452c591a69d5e722))
* **feed:** show an answer that moved to another thread as a short note ([2c2a343](https://github.com/MrVPlusOne/takode/commit/2c2a3439b388ac1fa2e1459888049191b7c4868f))
* **feed:** show the worker chip in the worker activity preview ([71c5475](https://github.com/MrVPlusOne/takode/commit/71c54758aaadc9e509f0bbfffef1c8d71e223ff5))
* **feed:** the newest message always shows what the session is doing, in every session ([d322931](https://github.com/MrVPlusOne/takode/commit/d32293137a2e1820614393795b67c7d9e1b2dfbc))
* **feed:** timers and background work move to one small chip at the top ([57dc364](https://github.com/MrVPlusOne/takode/commit/57dc364f458e4763e78b9eaeafee0151d7cba36b))
* **guided-review:** list checked and summarized changes on the overview, keep the wrap-up for answers ([42356cf](https://github.com/MrVPlusOne/takode/commit/42356cf723e6c8b68bcc7b3417450c2c15cf5996))
* **herd:** stop waking workers and leaders for news-free notices ([a605e3a](https://github.com/MrVPlusOne/takode/commit/a605e3acbc128590c4f366ae0b7bbee4beb24600))
* **home:** list a leader's Home with the shared Threads list ([c74c511](https://github.com/MrVPlusOne/takode/commit/c74c511611f35b5de9403387fdd3274f1bd6ea17))
* **hosts:** copy files between machines with takode cp ([e460496](https://github.com/MrVPlusOne/takode/commit/e460496c6edc5eee3869588c8d1278a4536e00b5))
* **hosts:** keep two CPUs free for the server from what sessions run ([6f7e3aa](https://github.com/MrVPlusOne/takode/commit/6f7e3aae4e238b259dc7d00f8b1da1c2c1948c2e))
* **image-viewer:** download images from the image viewers, GIFs included ([5c923df](https://github.com/MrVPlusOne/takode/commit/5c923df31dfce19f4b61acfbbb28e01b7d787750))
* **image-viewer:** star a Library figure from the image viewer ([4c89cfd](https://github.com/MrVPlusOne/takode/commit/4c89cfd28b756d38973ff0a7908ac6e6c647c53a))
* **instructions:** give leaders and workers only their own rules ([43366b8](https://github.com/MrVPlusOne/takode/commit/43366b8855ca4638b8aa18b7020e63e91be7134d))
* **instructions:** leaders ask once whether a rule the user states should reach every agent ([ff4a70c](https://github.com/MrVPlusOne/takode/commit/ff4a70c106a395b655f92e048475697df33f7f22))
* **instructions:** one short section on how the user wants text written ([e5ff082](https://github.com/MrVPlusOne/takode/commit/e5ff0825cc27176c860331b2fc98059624fc4d17))
* **landing:** always run a branch's guard tests before submitting ([91c6b20](https://github.com/MrVPlusOne/takode/commit/91c6b20dc57efe791f008bd182028eb9364a12cd))
* **landing:** choose which machine runs a branch's landing tests ([d71fcad](https://github.com/MrVPlusOne/takode/commit/d71fcad387c3e2b2330231e112259c1ad49085fa))
* **landing:** run workers' pre-submit checks on the landing machine ([4844919](https://github.com/MrVPlusOne/takode/commit/4844919bdef91681b520cb8d7e80aea047afc5a8))
* **leader-threads:** ask leaders to settle Waiting threads whose wait ended ([6def4ec](https://github.com/MrVPlusOne/takode/commit/6def4ec4d3bd2cdebf5ee2d1d1dc1d413beac2e3))
* **leader:** reload only the core of the leader skills, and leave worker screenshots to workers ([44c823a](https://github.com/MrVPlusOne/takode/commit/44c823a2536b0e9f298e0065af9059d7d32c01b2))
* **library:** choose who an artifact's side chat is with ([36715b9](https://github.com/MrVPlusOne/takode/commit/36715b9d11fe2d30a5031008da08411d92ff5af9))
* **library:** publish PowerPoint decks to the Library from any machine ([1487394](https://github.com/MrVPlusOne/takode/commit/14873948755e38c989a5b18147983c4a01e0c1ae))
* **library:** slide decks get their own Slides kind in the Library ([c6dc434](https://github.com/MrVPlusOne/takode/commit/c6dc43432425514f74fe14b2c74abadeb195c00a))
* **links:** show on a link whether it still needs you, and never a tooltip over a preview ([6a23bea](https://github.com/MrVPlusOne/takode/commit/6a23bea841d360871fde138ae383ad3ba99bb1e2))
* **links:** show whether a linked report was read ([0b46510](https://github.com/MrVPlusOne/takode/commit/0b465100efe798dcd4ee5c4e382085e7dd0ff635))
* **markdown:** fold GitHub-style &lt;details&gt; sections ([88f6164](https://github.com/MrVPlusOne/takode/commit/88f6164e2402743851c3785d3eb17a9e957fccb0))
* **memory:** ask readers to verify stale current notes and leave description wording to instructions ([c000224](https://github.com/MrVPlusOne/takode/commit/c00022498d8c74bfbb6b921df3135900fd4b871d))
* **memory:** grow big notes into note folders and make memory use measurable ([80cdb7b](https://github.com/MrVPlusOne/takode/commit/80cdb7b8a9d5ca09a5dd8cc4eb3e27c37ac8fa46))
* **models:** ask Claude Code for its model list when none is known ([4402df6](https://github.com/MrVPlusOne/takode/commit/4402df6344f870a78f3d44a990b6799cf87c966f))
* **navigation:** one Recently viewed list on every device, and a search box on a leader's Home ([c09f63a](https://github.com/MrVPlusOne/takode/commit/c09f63a3d09b53263abfd0b4e609a461f3a0c06e))
* **needs-input:** include pending comments with a question-card reply by default ([4dce1a8](https://github.com/MrVPlusOne/takode/commit/4dce1a81e861ced4c09a56e44badcad8cb5f3ee8))
* **needs-input:** the open-question reminder goes to the leader only, not the feed ([d708985](https://github.com/MrVPlusOne/takode/commit/d7089858b80d5de5bebf09528e5f32f480130b29))
* **notifications:** quiet mode, one switch that silences Takode on every device ([12c60db](https://github.com/MrVPlusOne/takode/commit/12c60dbbaa6c204477b79087d032dfa1931745cd))
* **orchestration:** alert leaders to stalled turns and tell sessions about stopped commands ([8548808](https://github.com/MrVPlusOne/takode/commit/85488088c113365dfdb22ca040c5d72ad6669934))
* **orchestration:** keep safe work moving while the user is away ([effc776](https://github.com/MrVPlusOne/takode/commit/effc776ffc7692cd7f2cbf2143d56a1da860fc30))
* **orchestration:** raise extra checks only on a signal and keep the worker's judgment ([55b2a62](https://github.com/MrVPlusOne/takode/commit/55b2a62dda9fb877355c8654921525372c98c334))
* **orchestration:** replace an open question instead of asking a second one ([a1d8e5b](https://github.com/MrVPlusOne/takode/commit/a1d8e5ba03657c052978e21079aff7dcfe1d83be))
* **quest-journey:** record Work delivered to several repositories in one call ([5e3243b](https://github.com/MrVPlusOne/takode/commit/5e3243b5610dc5355d3708b12df20d2bb88bd8bf))
* **quest-thread:** quest card lists every worker on the quest ([907fc63](https://github.com/MrVPlusOne/takode/commit/907fc6341fc161b66123dafe0fd9e9400bcb2817))
* **questions:** ring the phone only when the user is away, and make Later quiet everywhere ([aad17d1](https://github.com/MrVPlusOne/takode/commit/aad17d12bd6cb3751c07d630282e360a12abce14))
* **quest:** list the helpers a worker runs inside itself in the quest card and waiting preview ([fa5c525](https://github.com/MrVPlusOne/takode/commit/fa5c525109b420a9faf856ab40e2f579b21059f8))
* **quests:** add a Quest Quizzes setting, off by default ([f63e7e0](https://github.com/MrVPlusOne/takode/commit/f63e7e0459356107160e015c8267f91f88a9f20d))
* **quests:** help leaders record where a quest came from ([8e50ca7](https://github.com/MrVPlusOne/takode/commit/8e50ca723bb77313a905ceb19b9d4435337691b4))
* **quests:** quizzes only when the user asks, from a quiz skill ([a1188ad](https://github.com/MrVPlusOne/takode/commit/a1188ad79ae4f475abc6681a7e438be45d5904ba))
* **read-aloud:** Gemini voices by default, with OpenAI as fallback and choice ([001d0ab](https://github.com/MrVPlusOne/takode/commit/001d0aba4cc70c72a9645cdd31fca6c02d161b2d))
* **read-aloud:** voice input pauses read aloud, and it stays paused when dictation ends ([dd0811a](https://github.com/MrVPlusOne/takode/commit/dd0811a7e894e17f7bf3c1e83b21d5ba684565e5))
* **reports:** print a report's section links to paste beside it ([d14b797](https://github.com/MrVPlusOne/takode/commit/d14b797890a5fd59e5abac35636eae57c86e1bad))
* **reports:** short version beside reports, section links with in-place preview, card outline ([1fc4748](https://github.com/MrVPlusOne/takode/commit/1fc4748ec61074fb48424425d5cd6f6c4addd966))
* **review:** guided review stops show more lines above and below separately ([f09e802](https://github.com/MrVPlusOne/takode/commit/f09e80278b96aa2bc7bbff20196788c4de50f16e))
* **review:** the send key moves to the next guided review stop, and the progress rail opens the overview and wrap-up ([ce0c600](https://github.com/MrVPlusOne/takode/commit/ce0c6008c863e37cc0cd67b5751bba46da473d93))
* **scenic:** Ink & Paper becomes Lantern Valley, a finer ink landscape that lives while you look ([eaf89cd](https://github.com/MrVPlusOne/takode/commit/eaf89cdd528aa43dd382badaf132833fbc781768))
* **scenic:** look at the scenery behind Takode, and Starfall comes alive while you do ([5495542](https://github.com/MrVPlusOne/takode/commit/54955429c6e7dbaa7f19e20bab06f8b84ad5468d))
* **scripts:** recover archived session histories that were saved as empty ([76f9570](https://github.com/MrVPlusOne/takode/commit/76f95700dc432a6c38447938452d2ab893f24723))
* **session-info:** show session IDs and created time in one row of the details panel ([d8d6e09](https://github.com/MrVPlusOne/takode/commit/d8d6e09799aa3135ececf8184638b797e4144270))
* **settings:** move the model-provider API keys into their own API Keys group ([cba42f6](https://github.com/MrVPlusOne/takode/commit/cba42f6075f03c22b72b3f523475a8a997e958ff))
* **settings:** one card per backend for session defaults, workers and leaders side by side ([c11c658](https://github.com/MrVPlusOne/takode/commit/c11c65876a2041d7caf0b636b93731aeb4e59d99))
* **side-column:** chats always open one at a time ([d83497e](https://github.com/MrVPlusOne/takode/commit/d83497e4b2c7dadd455d65d544b194dd3e69fd4a))
* **side-column:** let Back and Forward move the focused side pane ([29c31a1](https://github.com/MrVPlusOne/takode/commit/29c31a16512cb2a33406603702ecc25e903b2e9f))
* **side-column:** tabs instead of a scrolling column ([7e5b8e3](https://github.com/MrVPlusOne/takode/commit/7e5b8e32ef2ea979bd41c9e61beace368e6f0f0d))
* **side-column:** the Library's gallery button in the open column's top row ([005cb1a](https://github.com/MrVPlusOne/takode/commit/005cb1ab1dc6d80ea097fd438f5a4124f0399dfc))
* **side-quests:** results return to the asking thread, which waits for them ([4391407](https://github.com/MrVPlusOne/takode/commit/4391407a49b3bf0856aff055f968df4cdba98a68))
* **sidebar:** give the assistant one fixed place with its own menu ([4464a30](https://github.com/MrVPlusOne/takode/commit/4464a308e7965468b61151d131c431081bd37684))
* **sidebar:** order the Threads view like the attention list when Assistant Order is on ([97f4511](https://github.com/MrVPlusOne/takode/commit/97f45117aa3b55d2230b323c32e60ee3ed7854b7))
* **sidebar:** Sessions and Threads views, Leaders folded on phones, spaces managed from the spaces menu ([66d16b6](https://github.com/MrVPlusOne/takode/commit/66d16b6d7d6a0d5dac5860be6dad7c6b16d02636))
* **sidebar:** show leaders' session card in the Threads view and trim raw IDs from it ([bbb09c1](https://github.com/MrVPlusOne/takode/commit/bbb09c12a2ea8f0c2aed2fd75c255ca128ed6e11))
* **sidebar:** show work only as the thread ring and drop unread totals in the Threads view ([49fd5d2](https://github.com/MrVPlusOne/takode/commit/49fd5d2c2b5f940f4428ef8149757011058d41e3))
* **site:** a landing page with the Ink & Paper painting and a demo that plays the real Takode app ([85bd742](https://github.com/MrVPlusOne/takode/commit/85bd742a0045ac5805b7fa3bfff50267da75b951))
* **site:** phones get a quest record they can read ([bf1029d](https://github.com/MrVPlusOne/takode/commit/bf1029ddeb06ecbd4b7e8dc26fbbdb6d3b5c8efc))
* **site:** the demo moves in on the five-bug request ([659b51b](https://github.com/MrVPlusOne/takode/commit/659b51b32c4398d7ea33d434bf5ed885e11fc482))
* **site:** the landing page changes its scenic theme as you scroll ([6c2319b](https://github.com/MrVPlusOne/takode/commit/6c2319bb4ff345e310d9dcbdbe778f4913b9cded))
* **site:** the page draws how an AI council reaches one answer ([69b9cdc](https://github.com/MrVPlusOne/takode/commit/69b9cdcc031a71e6dd2e7085e6e30fb638f674a0))
* **slack-updates:** compact repeated Slack update notices ([fc05b37](https://github.com/MrVPlusOne/takode/commit/fc05b37530fb6fe3146cb55f561cf40511fa18a1))
* **slack-updates:** follow thread replies in watched DMs and group DMs ([4be8de0](https://github.com/MrVPlusOne/takode/commit/4be8de097dd271a8631fae10e5e017f253c2bf29))
* **slack-updates:** fresh updates while typing, group DMs and concise reads ([e088f62](https://github.com/MrVPlusOne/takode/commit/e088f62626e295d544cb8f5bfc0454360dbf0145))
* **slack-updates:** group thread replies and give dates once in Slack updates ([966a21a](https://github.com/MrVPlusOne/takode/commit/966a21a1e8563f3f7c8027d2a5b4ca10b13e4307))
* **slack-updates:** link each conversation in a Slack update to Slack ([62f99ad](https://github.com/MrVPlusOne/takode/commit/62f99ad4d178740ead4b092f19bb96164ba6794a))
* **takode:** forward the user's messages to another session with takode send --forward ([d0ddacb](https://github.com/MrVPlusOne/takode/commit/d0ddacb3bfbb37189e2d4c16a740109a55dc26d2))
* **terminal:** the terminal opens in a window of its own and keeps its shell ([dca3d27](https://github.com/MrVPlusOne/takode/commit/dca3d27af42e459a68a1a63bf94d7114bb42a67f))
* **threads:** a row dealt with leaves the list as soon as another thread is opened ([38fb5a8](https://github.com/MrVPlusOne/takode/commit/38fb5a8673f7d74dc0b688662b474ee4ee4e71bc))
* **threads:** attach any message, and open a thread with the message that prompted it ([27678f7](https://github.com/MrVPlusOne/takode/commit/27678f7081164aaee5ea447a2ee729402d6c37c0))
* **threads:** count a thread the leader marked Waiting as In progress ([fd6d2f0](https://github.com/MrVPlusOne/takode/commit/fd6d2f09eedd4304cf74d62cfef70cc849c995ec))
* **threads:** FYI gets a section and a tab of its own, and running rows all say Working ([056f69f](https://github.com/MrVPlusOne/takode/commit/056f69f721318cfa7579a1af2258a03843bcc89c))
* **threads:** keep unread results on top of the Threads view and Home ([bfae582](https://github.com/MrVPlusOne/takode/commit/bfae5829f470039813a678d239c6f04c9de005a0))
* **threads:** make the three sections mean what they say, and explain every label ([e6f61df](https://github.com/MrVPlusOne/takode/commit/e6f61df9daa83a655e1169f3cbfd239adddb42d5))
* **threads:** name follow-up quests where a thread opened them ([e527186](https://github.com/MrVPlusOne/takode/commit/e527186d00cd047eb35c2e518e6c026018e1a09f))
* **threads:** name the Threads list's third section Other ([ed10016](https://github.com/MrVPlusOne/takode/commit/ed1001617e225f66e1e668ec7d8370758bf43d48))
* **threads:** one name per state in the list and the thread, quieter rows, and rows that change once dealt with ([cfdb8ce](https://github.com/MrVPlusOne/takode/commit/cfdb8ce73eb0599e34edeeaeb2e7ebb69ca32ee1))
* **threads:** retire Library topics, keeping the leaders' threads ([44acc91](https://github.com/MrVPlusOne/takode/commit/44acc91470e822f81c6db81bcae617464ab80d95))
* **threads:** show under your message what the leader is doing ([dedb086](https://github.com/MrVPlusOne/takode/commit/dedb0860dfe50168f376e3cc8d422dc7959328e5))
* **threads:** show what kind of step a waiting row asks as an icon ([7237eb6](https://github.com/MrVPlusOne/takode/commit/7237eb66ecea41f34709a38815734bf455184a85))
* **threads:** show Your move at the bottom of the thread in place of the Ready chip ([fa28c24](https://github.com/MrVPlusOne/takode/commit/fa28c245c5f5507f242b64a970f83667aeda111f))
* **threads:** show Your move with the Scribe's note in a leader's thread group lists ([af71064](https://github.com/MrVPlusOne/takode/commit/af7106472e42aad921b6693d232596deda96499d))
* **timers:** wake a session when a named event happens ([b7ed310](https://github.com/MrVPlusOne/takode/commit/b7ed310f884bac1cfdd0dfa5b0086a227483181d))
* **todos:** count to-dos due today on the To-dos button with overdue ones ([bfce8c8](https://github.com/MrVPlusOne/takode/commit/bfce8c85711356154afe704f2abe4184c1bdf9f3))
* **todos:** let agents fix stale to-dos with a reason the user can undo ([28cd825](https://github.com/MrVPlusOne/takode/commit/28cd825ece685c546cd801c7d5860a4f6b0d35a1))
* **todos:** show due-today dates and the to-do count in orange, overdue stays red ([d032c99](https://github.com/MrVPlusOne/takode/commit/d032c99449a0522ee2c05ed246ff439232e521ae))
* **transcription:** drop the Gemini backend and default the cleanup model to gpt-5.4 ([827970a](https://github.com/MrVPlusOne/takode/commit/827970aef958cedb2e8f99f61249ee6857e469fe))
* **transcription:** learn phrases speech recognition keeps mishearing from past dictations ([9279135](https://github.com/MrVPlusOne/takode/commit/9279135b6105d09e55c4a22103cf8d92bb18f38d))
* **transcription:** send the cleanup pass on OpenAI's flex tier ([0fdf462](https://github.com/MrVPlusOne/takode/commit/0fdf462ec8aa845ccde75f728d393bf596814a4c))
* **ui-log:** record how the UI is used, mark moments, and read both with takode ui ([7c44093](https://github.com/MrVPlusOne/takode/commit/7c440934ade87d74206ae38a9a504208992b5cbf))
* **ui-log:** say who moved every scroll and why, and time every thread switch ([b2ce850](https://github.com/MrVPlusOne/takode/commit/b2ce85067c5d64596e1d644d57b99ba93fc79a72))
* **visuals:** agents draw the subject in free-form HTML/SVG; iPhones run scripted visuals in their own tab ([782e530](https://github.com/MrVPlusOne/takode/commit/782e5301d32c9455423e8cc164e18b6e02dfb550))
* **visuals:** calmer, harmonious visual colours: one-lightness palette, ink labels, neutral zones and colour guidance ([aac3b39](https://github.com/MrVPlusOne/takode/commit/aac3b394ea0862af1042939ce8b1d05e0d8002d5))
* **visuals:** visual-first explanations, a design brief before markup, numbered marks with notes on hover, and a one-image preview sheet ([f1089b2](https://github.com/MrVPlusOne/takode/commit/f1089b2f443dab88316d9d740cbc90f7f586b39a))
* **voice:** a bright band sweeps across the raw transcript while it is cleaned up ([e951854](https://github.com/MrVPlusOne/takode/commit/e951854f128ec9a7c069c376bffc7df2a3cf1400))
* **voice:** dictation cleanup sees the screenshots attached to the message ([7061389](https://github.com/MrVPlusOne/takode/commit/7061389f20109e26ffbbefbad0618846fd0cce07))
* **voice:** optionally show the raw transcript while the cleanup runs ([5b902f5](https://github.com/MrVPlusOne/takode/commit/5b902f5ac28d971bfae6a770389a09e0557a9b18))
* **voice:** Show Raw Transcript First is on by default ([1cad82f](https://github.com/MrVPlusOne/takode/commit/1cad82fb98486d50a4c28bb4e0f616cfbd040861))
* **voice:** voice text lands as a change, with only what differs moving ([0a21d88](https://github.com/MrVPlusOne/takode/commit/0a21d88e05a5d8faf7c6e1c238d9cf71fbed8bdb))
* **your-move:** clear marks settled outside Takode, note likely-done ones, rename Done to Dismiss ([57ab41b](https://github.com/MrVPlusOne/takode/commit/57ab41ba1d07425e8353bf7d85b226b874f1f425))
* **your-move:** let any agent clear a Your move mark on the user's word ([206f19c](https://github.com/MrVPlusOne/takode/commit/206f19cce93b7413454806962e4b23f09f7a3582))
* **your-move:** the Scribe clears settled marks; list cleared marks for the briefing ([cdd7852](https://github.com/MrVPlusOne/takode/commit/cdd7852403f6009e23e08e35cfbd60f90bd91b25))


### Bug Fixes

* **antigravity:** always give Antigravity sessions the user's full instructions ([f57cf2d](https://github.com/MrVPlusOne/takode/commit/f57cf2d3495158ad51a174ffc930cdc8fc1f71eb))
* **antigravity:** context meter, instruction files, MCP list and slow-gateway retries ([398cb43](https://github.com/MrVPlusOne/takode/commit/398cb4304d95eec23bfd253a073ed5fea7a99c52))
* **antigravity:** fixes from the backend reviews ([d6f1290](https://github.com/MrVPlusOne/takode/commit/d6f12902b98b7f4f4a1500da57ae81d4411dfec0))
* **antigravity:** Gemini-only models and display fixes from end-to-end runs ([5c25f7d](https://github.com/MrVPlusOne/takode/commit/5c25f7defdcf2071d39ef89aec7e6aeca96a066e))
* **antigravity:** give up Copilot answers silent for nearly 5 minutes and continue the turn at a lower effort ([adac5de](https://github.com/MrVPlusOne/takode/commit/adac5de649ca0b8f1d9fccd85ce4d433db187b26))
* **antigravity:** keep gateway requests within Copilot's 5 MiB body limit ([57bd8c8](https://github.com/MrVPlusOne/takode/commit/57bd8c88076b3f136a605a98b07ecc8eff933234))
* **antigravity:** send the Copilot CLI integration id so gh tokens reach Gemini models ([b220986](https://github.com/MrVPlusOne/takode/commit/b2209861bb6b3190ddbe999ad06b499a12b7c8d1))
* **antigravity:** show the model images read_file reads ([fc67e24](https://github.com/MrVPlusOne/takode/commit/fc67e24687b386f06ba492c52d024fb0b7c0c57c))
* **appearance:** a caret glow that stays off the letters, petals blown out fast, and forge sparks at night ([8b00473](https://github.com/MrVPlusOne/takode/commit/8b00473229c3dd2738510a174be35f9a99f9e95b))
* **appearance:** a worker's activity keeps its sheet when its leader's messages arrive mid-turn ([e699e33](https://github.com/MrVPlusOne/takode/commit/e699e336736aa55aac0c18a7cf5961f2b962a38e))
* **appearance:** cranes, the boat and fireworks pass behind Ink & Paper's near pines ([b5ae8fc](https://github.com/MrVPlusOne/takode/commit/b5ae8fc398abc1239ccc6a79f1824a106a0c0d1c))
* **appearance:** every key throws even when the air is full, and day throws stay on their line ([78c0901](https://github.com/MrVPlusOne/takode/commit/78c0901b256edd752b8e1e0e54dcc3885b15b7dc))
* **appearance:** fireflies keep low on later lines, petals are larger, and two typing feels remain ([7aa192a](https://github.com/MrVPlusOne/takode/commit/7aa192ab73f5f8a2fb0a434a64bb44d4adbedd89))
* **appearance:** forge sparks fade cleanly by day, start clear of the caret, and Flare is dropped ([86f874d](https://github.com/MrVPlusOne/takode/commit/86f874dc59f29a957d091600a6847de70dff6233))
* **appearance:** forge sparks start softly and strike at most every 400 ms, and the caret light centres on the caret ([6e02827](https://github.com/MrVPlusOne/takode/commit/6e02827f2071dfd2697e2cbd4f524b9650c26e62))
* **appearance:** gold leaf falls into the composer's empty strip, a few at a time, and night embers glow ([f9d5a9d](https://github.com/MrVPlusOne/takode/commit/f9d5a9d9bf7564f4157474ffd063ca5cba819fda))
* **appearance:** Ink & Paper's living painting comes back after a lost WebGL context or a failed load ([4830bcf](https://github.com/MrVPlusOne/takode/commit/4830bcf0865b0b4e77bd81bacccb8f64343cf80c))
* **appearance:** ink portraits keep their own colours so leaders are easy to tell apart ([02ff5b5](https://github.com/MrVPlusOne/takode/commit/02ff5b5ddbc718fd6c7eccf27556b43646f77de0))
* **appearance:** ink-edged composing pinyin, fireflies that fade before the box's top, larger petals ([c6266a3](https://github.com/MrVPlusOne/takode/commit/c6266a34bb686daa9e6201873d3e820d5537ce56))
* **appearance:** keep message times inside the paper column with a scenic background ([c3f0162](https://github.com/MrVPlusOne/takode/commit/c3f0162fc280a6c73aaef44c770e47c0db7ebf8f))
* **appearance:** leave no Ink & Paper loop running after a quick theme switch ([1dde5c8](https://github.com/MrVPlusOne/takode/commit/1dde5c847599a785ab895449ef2a8986a6bff090))
* **appearance:** no faint box around the boat and cranes ([515f5e5](https://github.com/MrVPlusOne/takode/commit/515f5e531f814a9754904baca7d04f496192398f))
* **appearance:** scenic styles keep the app's fonts ([f3cbd99](https://github.com/MrVPlusOne/takode/commit/f3cbd991c7b19b9e7490c06d7e9af425c72b5235))
* **appearance:** the turn summary heads its message sheet in scenic styles ([baacb4f](https://github.com/MrVPlusOne/takode/commit/baacb4fbf738e5bd125c9b1cdd8f03a4bf01afc2))
* **appearance:** the typing glow and its throws stay on the real caret in a scrolled text box ([1039d9f](https://github.com/MrVPlusOne/takode/commit/1039d9f2ccae5ebb9db2af82aa68e8f487340659))
* **appearance:** typing after dictating still throws gold leaves ([204114f](https://github.com/MrVPlusOne/takode/commit/204114fca262f260ada006e646a822fa6db68b52))
* **appearance:** your messages stand out in the side chat ([03e4cb9](https://github.com/MrVPlusOne/takode/commit/03e4cb9589b9277bcebc74f830f82ff1a886865e))
* **assistant:** keep its turns quiet, follow the leaders' backend and bound its messages ([b0c1b16](https://github.com/MrVPlusOne/takode/commit/b0c1b16ac043532fbea731d22b84981070e40ccb))
* **assistant:** let leaders message the assistant outside their herd ([6f84e1b](https://github.com/MrVPlusOne/takode/commit/6f84e1b1e66cde5194d21b8640e75b46c0a315c6))
* **assistant:** put a given-up message back as unsent and never lose a stalled item ([1ed36b4](https://github.com/MrVPlusOne/takode/commit/1ed36b4a6f2cccc789670a327b577d3ab86fde68))
* **assistant:** resend instructions after a restart and free nudges once it can't start ([5c0f6c1](https://github.com/MrVPlusOne/takode/commit/5c0f6c1d7163375aec331b751e06b397390455a2))
* **assistant:** send the user's instructions again after the assistant compacts ([231bad6](https://github.com/MrVPlusOne/takode/commit/231bad6b03d9fc23350ca44681c8b1640d7beed3))
* **attention:** a leader going quiet no longer shows up in To read ([f9de09f](https://github.com/MrVPlusOne/takode/commit/f9de09fe1235996ec5d17c1eb7fb99b954236a3b))
* **attention:** have Scribes label the waiting backlog when the assistant order starts ([3c76630](https://github.com/MrVPlusOne/takode/commit/3c7663068c09880cb66a332e137a024f2726282e))
* **attention:** keep batch items and council members from alerting the user ([dfbf0e9](https://github.com/MrVPlusOne/takode/commit/dfbf0e9a137e078da19a9a6f48380045e36425c5))
* **attention:** lay the Your move chip out for phones ([3564c1c](https://github.com/MrVPlusOne/takode/commit/3564c1cd11fdd9f32d5d105078a34cae4494c997))
* **attention:** leave Notify Me threads without a result out of the Threads list ([7c835a0](https://github.com/MrVPlusOne/takode/commit/7c835a0698ad6fc7b8a8ac50db091f284c1233e7))
* **attention:** name each Threads group once, and call the quiet group FYI ([a203515](https://github.com/MrVPlusOne/takode/commit/a2035153ec3fed1bcbe6f98758622a4e0b1b54d4))
* **attention:** no Your move while a question waits; Scribe marks steps only the user can take ([ca8230d](https://github.com/MrVPlusOne/takode/commit/ca8230dae55480082b66c33b94845fb2bb7eb762))
* **attention:** nudge questions that pause work, straight to their session, and let a timed Later win over a deadline ([f8da4cf](https://github.com/MrVPlusOne/takode/commit/f8da4cf8bcdea512a8167bfadcdafac9ac226bd6))
* **attention:** reopen a looked-at thread where the user left it, and say what the set-aside line holds ([a6d8629](https://github.com/MrVPlusOne/takode/commit/a6d8629959894e02a9bdbededeabb901ebe999fc))
* **attention:** show a To read row's newest result age, document report section links and the quick-first order ([da2e8db](https://github.com/MrVPlusOne/takode/commit/da2e8db97a8956b4048dddbf8dc4fc13dce92d8c))
* **attention:** sound FYI results only once they need reading ([aa32a9c](https://github.com/MrVPlusOne/takode/commit/aa32a9c1a7bd8888f5a8ab9510b6e5584a6c8243))
* **attention:** unread results never sit in Other with their thread's put-off question ([744b884](https://github.com/MrVPlusOne/takode/commit/744b8844b52ef0caa29ce4235513d7325d2c40b3))
* **auth:** refuse archived session tokens and drop the saved-token CLI fallback ([2997ba8](https://github.com/MrVPlusOne/takode/commit/2997ba873d2bdccc6e21df2256f72ba341c265fc))
* **backup:** keep tool caches out and commit every file the manifest lists ([b64fc2c](https://github.com/MrVPlusOne/takode/commit/b64fc2c264ffad30aec1ad1200fa06f199423020))
* **batches:** ask the owner about a report that names no outcome ([968c101](https://github.com/MrVPlusOne/takode/commit/968c10135c671f70d3c460127938b13efe5ed69c))
* **batches:** don't fail an item whose backend is still starting when the running state is reverted ([ed5843e](https://github.com/MrVPlusOne/takode/commit/ed5843e8d7dff0b507fe070fc1b592d301bd537e))
* **batches:** don't stop an item that waits in line for a slot ([221e757](https://github.com/MrVPlusOne/takode/commit/221e75743f0d95276c5390cd2541e94578c55344))
* **batches:** forget an item's old report once its owner has dealt with it ([58dd88b](https://github.com/MrVPlusOne/takode/commit/58dd88bcf99c847e5f5c60712f3f4ef44c7ccdb4))
* **batches:** keep a copy of Antigravity items' transcripts too ([a23711b](https://github.com/MrVPlusOne/takode/commit/a23711b7398f4c7b4cf4008b6ebbcc80a6c64f00))
* **batches:** never archive an item whose uncommitted work could be lost ([e0488b0](https://github.com/MrVPlusOne/takode/commit/e0488b0e83ea21ff454dc9a5bc985ccf9ea8ee25))
* **board:** say why Work-to-Memory refuses a named Work note ([9ff8251](https://github.com/MrVPlusOne/takode/commit/9ff8251f544d0d1a574b8c07c1afeadd58fab5e3))
* **board:** show the worker of a waited-on quest in the worker preview ([332d9d0](https://github.com/MrVPlusOne/takode/commit/332d9d0f23a41f2b2ebeceaeba77d4814fc06dd8))
* **chat:** a message being sent keeps the shape it will have once delivered ([086b3d2](https://github.com/MrVPlusOne/takode/commit/086b3d2eaeb08df8b9e4cf4591b8a2520569c3a3))
* **chat:** every feed keeps a row of room at its top for the floating chips ([71d9333](https://github.com/MrVPlusOne/takode/commit/71d9333684f2cf3685101bd244f1e45811ee42e1))
* **chat:** keep a feed at its bottom clear of the floating status chips ([ca8b377](https://github.com/MrVPlusOne/takode/commit/ca8b377a7c5eaac8049f6864b5297d7375e0a292))
* **chat:** keep a following feed at its newest content when earlier content renders late ([b54f276](https://github.com/MrVPlusOne/takode/commit/b54f2769b2cd88df115757aee8df92eca186b8c4))
* **chat:** more room above the floating status chips, and the activity pill's timer on one line ([ae1fb73](https://github.com/MrVPlusOne/takode/commit/ae1fb73e8c5e95aaee741b1b1acdb6147c0a3c29))
* **claude:** a model the running Claude Code refuses no longer shows as switched ([f895e74](https://github.com/MrVPlusOne/takode/commit/f895e743e51d669ad4ed33353a1e13ebcab1aaae))
* **claude:** a safeguard fallback never ends on a retired model ([86d83f6](https://github.com/MrVPlusOne/takode/commit/86d83f61241a9df2ee8f58ec956479c1d145a8bf))
* **claude:** keep a retried request's status until the model answers, and time results correctly ([dcd4de2](https://github.com/MrVPlusOne/takode/commit/dcd4de2324050a57f84d655b6941532ee7085a39))
* **claude:** launch Claude models in the catalog's spelling so Copilot's full window applies ([8fe7e1a](https://github.com/MrVPlusOne/takode/commit/8fe7e1a891cd163c672c7975d3027f09f78c24eb))
* **claude:** show when Claude Code is retrying a failed model request ([d03c604](https://github.com/MrVPlusOne/takode/commit/d03c6046364e326fc174918f861901e3d1292fe6))
* **cli:** reach the server by its IPv4 address ([0f1dbd8](https://github.com/MrVPlusOne/takode/commit/0f1dbd8d7adc1098fab97ec6d3bfec9cd5fa0082))
* **codex:** compact image-heavy threads before Copilot's 50-image cap ([59b14c1](https://github.com/MrVPlusOne/takode/commit/59b14c171870fc5c5f50e220311cc199dddfbd69))
* **codex:** delete an archived session's diagnostic log ([cd556f2](https://github.com/MrVPlusOne/takode/commit/cd556f2af94dd700ef5897e867fb6faf645292fc))
* **codex:** delete an archived session's plugin copy ([790b8d4](https://github.com/MrVPlusOne/takode/commit/790b8d44df9d64f6d43372485cefbf01444e693f))
* **codex:** keep requests under Copilot's size limit and revive stuck threads ([66f0180](https://github.com/MrVPlusOne/takode/commit/66f018082a70a6f5a5b50d785efc09d0fd05f105))
* **codex:** send the Codex CLI's User-Agent token so Copilot serves GPT-6.3 Astra ([72cbc45](https://github.com/MrVPlusOne/takode/commit/72cbc451bf26e1972e1c3a848e71496514663359))
* **codex:** stop reporting silent Codex worker turns as interrupted ([6af21b7](https://github.com/MrVPlusOne/takode/commit/6af21b7eb0142092c43c0e9edf522724723b5aaf))
* **codex:** tell a resumed Codex conversation how Takode's instructions changed ([7d921b5](https://github.com/MrVPlusOne/takode/commit/7d921b51f9769fb7e2baf99eead4bc25cc0beb0a))
* **codex:** turn Fast off and re-run the turn when the provider rejects it ([fb3eb13](https://github.com/MrVPlusOne/takode/commit/fb3eb1385e2ead2f87d91bdc8546bc6a727ee12c))
* **composer:** a wrapped quote in the message box stays one quoted block ([e6aa383](https://github.com/MrVPlusOne/takode/commit/e6aa3836ed024050b6324f9be8231d1a13b4d815))
* **composer:** comment chips float over the feed on phones, with matching scroll room ([c2f81a0](https://github.com/MrVPlusOne/takode/commit/c2f81a09981c286db94467ea5f9e29a03019374c))
* **composer:** draw the composer as one layer, so an iPhone cannot lose its box ([e4e81f9](https://github.com/MrVPlusOne/takode/commit/e4e81f9d631d62541f63a6d382434c14b8126884))
* **composer:** Markdown preview styles keep text in place and read calmer ([62c9b47](https://github.com/MrVPlusOne/takode/commit/62c9b4736f3e5d1872b2b44938e3af4c030104eb))
* **composer:** never lose a plain message sent into a dead connection ([c9bb7e2](https://github.com/MrVPlusOne/takode/commit/c9bb7e2459113dfd76cc1389c073a6629621a22d))
* **composer:** send pending messages again once the connection is back ([78ad1e8](https://github.com/MrVPlusOne/takode/commit/78ad1e82c2621927b1ca904e0f99b9a73fbc5972))
* **composer:** start one thread per send when a new thread's start is slow ([346e4db](https://github.com/MrVPlusOne/takode/commit/346e4db473a448feafcd6ab618a52031c597a45b))
* **composer:** the waiting-to-send notice sits above the draft's text ([a5a43d3](https://github.com/MrVPlusOne/takode/commit/a5a43d3569df766657d55db03ca636ce8f08049a))
* **copilot:** offer Fable 5.2 only to Claude Code 2.1.290 or newer ([c02c201](https://github.com/MrVPlusOne/takode/commit/c02c2017e0119e7788faa4f79923ef7a2afdeb99))
* **council:** a running council's card shows where its thread waits, and never folds away ([eb1bc6c](https://github.com/MrVPlusOne/takode/commit/eb1bc6c7ea0a8229f70f472418e8f6c7adf72420))
* **councils:** say plainly that members think and report ([056cbb1](https://github.com/MrVPlusOne/takode/commit/056cbb18b23db87fee353aea7fa083263b63cea5))
* **delivery:** keep delivery target approvals valid when the published branch moves on ([8bc4132](https://github.com/MrVPlusOne/takode/commit/8bc413203af26a6ec9adeaf59ca10117a499909f))
* **deps:** update Vite and five runtime and rendering dependencies ([0a5fbec](https://github.com/MrVPlusOne/takode/commit/0a5fbecf685d8d25218e5401b2499a0cc859cf39))
* **exec:** keep a finished command until its caller has read it ([34d16c4](https://github.com/MrVPlusOne/takode/commit/34d16c415d069fca45a8e133b7a5c3251905e6f2))
* **exec:** keep a stopped pooled command stopped and clear unfinished record saves ([55e2554](https://github.com/MrVPlusOne/takode/commit/55e2554d0376ce445cfcce00ec8a434540c64cfa))
* **exec:** match a stopped command's job id in timer checks as a whole word ([43221ae](https://github.com/MrVPlusOne/takode/commit/43221ae8684951def576ec95d88bbd2436a8af5e))
* **exec:** match a stopped command's timers by whole paths it uses ([8268eba](https://github.com/MrVPlusOne/takode/commit/8268ebad87b1fc2dbaededa08a9facd78f9fc6d1))
* **exec:** session CLIs refuse to run inside takode exec ([dd54313](https://github.com/MrVPlusOne/takode/commit/dd5431377913c53db0392d28d88ed2a95defbd6c))
* **feed:** answers, a thread's status and running helpers no longer blink ([ad0b7f7](https://github.com/MrVPlusOne/takode/commit/ad0b7f7c52fa7486eabc85133821e053940fa859))
* **feed:** draft attachment previews show the file as it is now after it is rewritten in place ([e04f080](https://github.com/MrVPlusOne/takode/commit/e04f08004dec70fdb10e45069a7337cb5932f977))
* **feed:** hold a message jump still while the thread finishes loading ([486f539](https://github.com/MrVPlusOne/takode/commit/486f53928d63b19273ec11565e9585db45f3d462))
* **feed:** keep a jump's full thread window when a second partial window arrives ([5a10a37](https://github.com/MrVPlusOne/takode/commit/5a10a3764431b26b3b2e812c76fd1443a1fc2940))
* **feed:** keep the newest messages through refreshes when not following ([27afd8e](https://github.com/MrVPlusOne/takode/commit/27afd8ee1540c553e14e2269f0542667d6149524))
* **feed:** mark every leader message the user hasn't seen yet, not only answers ([f870c09](https://github.com/MrVPlusOne/takode/commit/f870c09646390eab455c5fb30de4961116815e57))
* **feed:** no "New content below" when nothing below is new ([c933dab](https://github.com/MrVPlusOne/takode/commit/c933dabdc7c4010f7ba199a19567fb1c7fb0f22a))
* **feed:** show a loading state while a jump waits for the messages around its target ([2db2c01](https://github.com/MrVPlusOne/takode/commit/2db2c01f4631ebd3f6b965bd18cc8825389ded51))
* **feed:** show councils and timers above the message box only where they belong ([2abb89e](https://github.com/MrVPlusOne/takode/commit/2abb89ea61ef206692cb6f5946cba856e8a51cd8))
* **feed:** show Read tool image previews from remote-host sessions ([43c8c98](https://github.com/MrVPlusOne/takode/commit/43c8c987e0c0c70a7ab2d43e3274e48647519711))
* **feed:** stay at the message a link opened when draft comments arrive ([c6c38cb](https://github.com/MrVPlusOne/takode/commit/c6c38cb1323002efe1d46d90b350fc62e827f2b2))
* **feed:** takode send --forward shows as a sent message ([023575c](https://github.com/MrVPlusOne/takode/commit/023575cd3e2c3baddab02912184f8f75601f7a58))
* **feed:** the waited-on quests card gets paper over a scenic painting ([4f1f504](https://github.com/MrVPlusOne/takode/commit/4f1f504b37b705571ac4945a40abbb4f7d0fbb4e))
* **feed:** time labels break between day and time; the status row floats over a scenic painting ([24f66b7](https://github.com/MrVPlusOne/takode/commit/24f66b7707f355e1fcfd1da348bec5f407c7789f))
* **file-preview:** let a previewed page load its own assets while browser login is on ([cce7fae](https://github.com/MrVPlusOne/takode/commit/cce7fae9281063f49bd511cbc167ed0373243ec4))
* **file-viewer:** play linked videos in place and save them on phones without leaving Takode ([e62576c](https://github.com/MrVPlusOne/takode/commit/e62576ccbf5f163099c3cca21e7d599fa6fb3a37))
* **files:** videos play on the iPhone, stream from any machine and download with progress ([68e4e89](https://github.com/MrVPlusOne/takode/commit/68e4e89850cdab568943b91a7b893b4648adef7a))
* **guidance:** say when a checker may skip its worktree, that a space's preference note may not exist yet, and how retained missing checkouts go ([d2df8aa](https://github.com/MrVPlusOne/takode/commit/d2df8aa7004aab5f8719c8f522d2891d1a29989a))
* **guided-review:** let a tall stop panel scroll on its own ([efd80bc](https://github.com/MrVPlusOne/takode/commit/efd80bce6ae50e5e9c27b87dbec41952c91b654b))
* **guided-review:** one set of answers per review, sent from any window ([e0f8e0d](https://github.com/MrVPlusOne/takode/commit/e0f8e0d6d80c54b0af16a2a7d92d9127c531bd6c))
* **herd:** address review of the no-news wake changes ([6729623](https://github.com/MrVPlusOne/takode/commit/6729623bfd59af3310c57fcc3f287e78f9be689f))
* **home:** date a quest asked for in another thread at the user's request ([7e8c7ba](https://github.com/MrVPlusOne/takode/commit/7e8c7baa6be560612ef1bb70d1da61a4cf0dab9e))
* **home:** drop the empty status rings from a leader's Home rows ([a76b01a](https://github.com/MrVPlusOne/takode/commit/a76b01a085fbf56b00b611f7cbb17555e330ccec))
* **home:** list a leader's finished quests that fell out of its 50 latest quest threads ([3f3743d](https://github.com/MrVPlusOne/takode/commit/3f3743d1e2f6b8f3b86d201c954a778e2b9f393d))
* **home:** list a thread whose quest Home leaves out under its own name ([709c7f3](https://github.com/MrVPlusOne/takode/commit/709c7f3c2f235b4eb0fc56beebfeeb01499b89bc))
* **home:** list unread results at their time so Home never hides them ([e410279](https://github.com/MrVPlusOne/takode/commit/e4102796c88a961bf359be21af66b3823e50d469))
* **home:** put a leader's Home on a sheet over scenic backgrounds ([e6ecc3d](https://github.com/MrVPlusOne/takode/commit/e6ecc3d7d09cb307d1e8ea6f63fe696d05009f50))
* **hosts:** keep bulk data from taking a machine offline ([fb471f2](https://github.com/MrVPlusOne/takode/commit/fb471f2077d2cea115918e975433d4cef58df675))
* **hosts:** start waiting sessions once their machine is back ([ddf5508](https://github.com/MrVPlusOne/takode/commit/ddf5508efedeba4f6e63d7fec095c1db56d0ddbb))
* **images:** load a picture again after a passing failure ([1128797](https://github.com/MrVPlusOne/takode/commit/1128797786f09d36db89ccaf793b84367f829d50))
* **instructions:** keep answering the user in the language they write in ([4b26523](https://github.com/MrVPlusOne/takode/commit/4b26523e1f6b06c4a11164818e57d52bba7f9a73))
* **landing:** a stopped check goes no further and leaves no checkout behind ([41825e6](https://github.com/MrVPlusOne/takode/commit/41825e6b36116d26c94f812694f331109d24a6b4))
* **landing:** bounce a change the remote or a push hook refuses instead of retrying it forever ([d1b8514](https://github.com/MrVPlusOne/takode/commit/d1b85144df7b3960ccb9b5197dce2bb81858a310))
* **landing:** check work done ahead without a session list in minimal route contexts ([1abb74c](https://github.com/MrVPlusOne/takode/commit/1abb74c7c4b0d17ccc64397c5751835d7a725eb2))
* **landing:** keep a bounced change's memory commits when its fix completes the quest ([fbd0107](https://github.com/MrVPlusOne/takode/commit/fbd0107f0e7f82353a2902fe39ae62b68dad6b3b))
* **landing:** let a push that fails on login or connection wait instead of bouncing ([63b763e](https://github.com/MrVPlusOne/takode/commit/63b763e16ef863e007692016480f22762e5fb21f))
* **landing:** name failing tests in bounces, even when the run dies before its report ([483acfe](https://github.com/MrVPlusOne/takode/commit/483acfe092ba7fde2489181957c28792424dec6e))
* **leader-threads:** send Waiting checks with the leader's news instead of separately ([386669a](https://github.com/MrVPlusOne/takode/commit/386669aa1b358d75874a6d7b392effb895e2015c))
* **leader:** answer replies to leader questions with the result they unblock ([faaec06](https://github.com/MrVPlusOne/takode/commit/faaec06100f43fbc1de159387ccbe3033d968831))
* **leases:** keep command purposes within the lease server's limit ([e980fa9](https://github.com/MrVPlusOne/takode/commit/e980fa9b4fe3e49230ef660376f4e8954b041ef2))
* **library:** let a worker's report opened on its own take comments ([85751de](https://github.com/MrVPlusOne/takode/commit/85751de65919e132625ac975832b5b87e824d196))
* **markdown:** end a message's quote or list item at a line typed without its mark ([766fb3c](https://github.com/MrVPlusOne/takode/commit/766fb3c85ff2ebaa3ad5b3ae544ea3e7c46d3792))
* **markdown:** join wrapped lines in reports and other Markdown files ([2b5d8c5](https://github.com/MrVPlusOne/takode/commit/2b5d8c5b87f339d760e22f2f34e47c25c013765e))
* **markdown:** keep a document in place while its image viewer opens and closes ([e1a703c](https://github.com/MrVPlusOne/takode/commit/e1a703ced8d95200d2e11a119aa4fcafd7c3e97b))
* **markdown:** keep links and emphasis between currency amounts ([aec3f8d](https://github.com/MrVPlusOne/takode/commit/aec3f8d1800047032b5afabeacf01c834def7cf7))
* **markdown:** put table buttons on their own line on touch screens ([28aaa63](https://github.com/MrVPlusOne/takode/commit/28aaa63c9be476932087285ed623ee4bae9815da))
* **memory:** let reference fixes through the size gate and keep corrections off the quest's own team ([51a1f95](https://github.com/MrVPlusOne/takode/commit/51a1f9539cd04497e61cbc0fedce1f0000e9d8b4))
* **memory:** only the holder releases the memory lock; --force breaks it and tells the holder ([a9448e5](https://github.com/MrVPlusOne/takode/commit/a9448e58424c3f6905027a87c73074fa87f9c3eb))
* **mobile:** keep the field being typed in above the phone's keyboard ([cd331ab](https://github.com/MrVPlusOne/takode/commit/cd331ab8242610b09d3fa391a5faa61ee0bb0bd8))
* **mobile:** make room for the keyboard ourselves once an iPhone was turned ([14c4fb3](https://github.com/MrVPlusOne/takode/commit/14c4fb3770a0ef6ef5cb413d02cbcdb07d54f442))
* **models:** keep the Claude model catalog across server restarts ([5b97ec9](https://github.com/MrVPlusOne/takode/commit/5b97ec9c883146b8c64d46ed190060824555e068))
* **navigation:** choosing a thread closes a page open over the chat ([d1568a0](https://github.com/MrVPlusOne/takode/commit/d1568a0e9b56e814953eb040d1a1b5c3877bd1fe))
* **needs-input:** the include-comments checkbox names the count even for one comment ([08b3014](https://github.com/MrVPlusOne/takode/commit/08b301422f08a19c587d0710da71855be1a23695))
* **orchestration:** address review of stalled-turn alerts and stopped-command notices ([d495cf9](https://github.com/MrVPlusOne/takode/commit/d495cf935bbfed142ebb8ede92b28a27b466f59b))
* **orchestration:** close the gaps in default answers and the working-ahead guard ([6a42d51](https://github.com/MrVPlusOne/takode/commit/6a42d5198b36733df4ddb66eaf8cc038ddcfac72))
* **orchestration:** close the re-check gaps in the working-ahead guard ([05e96fe](https://github.com/MrVPlusOne/takode/commit/05e96feaba1a4a70909f4a6688a4903257d9527f))
* **orchestration:** fit stalled nudges and set-aside questions to the three-section order ([cefe91a](https://github.com/MrVPlusOne/takode/commit/cefe91a53477b78be28352e0a0cadcdc9719692e))
* **orchestration:** keep the landing block and checkpoint across --replaces ([97db9e6](https://github.com/MrVPlusOne/takode/commit/97db9e65a841936c38d97c100ac950ce1d49e942))
* **orchestration:** keep work done ahead from landing before the user answers ([ede4426](https://github.com/MrVPlusOne/takode/commit/ede442678909d1bff3e1b6a6879b61fb6e7c4830))
* **quest:** keep the helpers route from loading process and host-update code at import ([70a3f0b](https://github.com/MrVPlusOne/takode/commit/70a3f0bf7de114265394bbc835b68d116ebc2b4c))
* **quest:** name a read command for the user message a quest started from ([ee7ae63](https://github.com/MrVPlusOne/takode/commit/ee7ae6390def11762b284f9c6ac70d831a9054d6))
* **quests:** keep --own-thread, and hand off requests asked in another quest's thread ([b04fd99](https://github.com/MrVPlusOne/takode/commit/b04fd99fe1a6ec9762a4a69a7197c780796cdfc8))
* **quiet:** ring once for everything that waited when quiet mode ends ([f327407](https://github.com/MrVPlusOne/takode/commit/f327407437b34ea296b700e5501bae8425396eef))
* **read-aloud:** hyphenate Chinese names so the voice says pinyin syllables ([46ac815](https://github.com/MrVPlusOne/takode/commit/46ac81551cfad272297c8a1ca4e5f7304f05d496))
* **read-aloud:** keep one accent through a Chinese reading, and pause between its parts ([13bc34b](https://github.com/MrVPlusOne/takode/commit/13bc34bef52848a0c444b6643acd5416e592fd27))
* **read-aloud:** request speech pieces as playback needs them ([758ca24](https://github.com/MrVPlusOne/takode/commit/758ca242038fc86a81b1c0f6fad1fb79481c14c0))
* **read-aloud:** size speech pieces by how long they take to say, and give Gemini a steadier hedge ([f4f943b](https://github.com/MrVPlusOne/takode/commit/f4f943b94611a5aada9faef10bad7e35def2c0d8))
* **read-aloud:** stop making audio as soon as a reading is stopped ([0defd47](https://github.com/MrVPlusOne/takode/commit/0defd47fb632acc5e07aee1d6eb7184591c512f1))
* **read-aloud:** write Chinese names in Chinese characters for the voice ([39eba51](https://github.com/MrVPlusOne/takode/commit/39eba51bae4ccd743a826806035a96648df70ca6))
* **relay:** accept a state folder that inherited setgid ([7797d96](https://github.com/MrVPlusOne/takode/commit/7797d9697122471641500cd66076ecf6520ea38c))
* **reminders:** correct leaders only when something is really missing ([e7d83ee](https://github.com/MrVPlusOne/takode/commit/e7d83ee91e521565d7d4523d31c15cc04ab64f2f))
* **reply-language:** don't take named English titles for prose, or weeks-old words for the user's language ([b81dc87](https://github.com/MrVPlusOne/takode/commit/b81dc87a2cdd21e87a4a89de6d8b587f7cfd4250))
* **reply-language:** judge drift per thread and show the reminder where it happened ([c41f045](https://github.com/MrVPlusOne/takode/commit/c41f0457abcd282a11f8e3704a42a18c1595f720))
* **reports:** a thread always shows the newest version of its report or draft ([cadc6e2](https://github.com/MrVPlusOne/takode/commit/cadc6e29a0e14a98f1234f83863b063753d5daeb))
* **scenic:** a scene starts without holding up the page ([fece5f4](https://github.com/MrVPlusOne/takode/commit/fece5f4a54c5242e24888ccc14fa2ca2849be77f))
* **scenic:** a scene that steps down draws again at once instead of flashing black ([ad6a803](https://github.com/MrVPlusOne/takode/commit/ad6a803a5a5a9badeb94b3371e3a4ec692e38da5))
* **scenic:** Starfall's snowflakes no longer blink out, and near ones look like snow ([f2e8202](https://github.com/MrVPlusOne/takode/commit/f2e8202110d6d4df4946232e67fc6aa55375e541))
* **scenic:** the scenery opens and closes in one slow move, with no edge in sight ([25cb943](https://github.com/MrVPlusOne/takode/commit/25cb943d0f79d757929dc12905380231bd7ba1a4))
* **scribe:** show the Scribe every new result and the end of each, so decisions left to the user get marked Your move ([58c6def](https://github.com/MrVPlusOne/takode/commit/58c6def281382f47210b58d18fde1ed9a100211e))
* **session-history-recovery:** apply only at server start, merge model messages, keep every backup ([d0d1a7e](https://github.com/MrVPlusOne/takode/commit/d0d1a7e272161b7bab782d42187240a228f915f2))
* **session-history-recovery:** write through a store of its own, go on past failed sessions ([d4e2269](https://github.com/MrVPlusOne/takode/commit/d4e2269f5d3a04be32b20071710295257ebaf6bc))
* **session-store:** add kept archive fields only to the written session file ([05c07f7](https://github.com/MrVPlusOne/takode/commit/05c07f726f43fbe7710f075027289d386cea2d9d))
* **session-store:** load archived history before unarchive, refuse unloaded work, keep archive fields ([8773541](https://github.com/MrVPlusOne/takode/commit/8773541798a5270176722fea4347eb2748d738af))
* **session-store:** never save an archived session's unloaded history placeholder ([1e59f5d](https://github.com/MrVPlusOne/takode/commit/1e59f5dbd46cf62274fc038a6767b276f165bde8))
* **sessions:** a planned restart no longer reports a message's new turn as interrupted ([582000b](https://github.com/MrVPlusOne/takode/commit/582000b004a134216fc695727f382f5706417e57))
* **sessions:** keep a smaller session's history whole when a save is cut short ([e4d21bd](https://github.com/MrVPlusOne/takode/commit/e4d21bd1fc4f55f9dae44cca1e6cae03d1dae860))
* **sessions:** keep idle sessions with running background work, and fire live timers for open quests ([6deaa04](https://github.com/MrVPlusOne/takode/commit/6deaa0440b58d740ff9b0f9c790e51b165081df9))
* **sessions:** never take a short read of a saved history for all of it ([fa4298c](https://github.com/MrVPlusOne/takode/commit/fa4298cd75485fad3fc90832bb8896b38c798352))
* **sessions:** session [#0](https://github.com/MrVPlusOne/takode/issues/0) keeps its number, agent-browser skips every Takode wrapper, previews read as plain text ([3b03ade](https://github.com/MrVPlusOne/takode/commit/3b03aded257adaa4c91ebb3d95bc44f402c00834))
* **settings:** search scrolls to the setting it found and marks it ([623ae88](https://github.com/MrVPlusOne/takode/commit/623ae8808fa4c2e6222d445659f3fd195bbfa8d5))
* **side-column:** a side chat with no window yet asks again when its leader's connection opens ([504f579](https://github.com/MrVPlusOne/takode/commit/504f5798374f9504b4877e9347127950a3c7ad7d))
* **side-column:** start each new thread empty instead of reusing an abandoned draft ([df1d6b5](https://github.com/MrVPlusOne/takode/commit/df1d6b5808918c7f12a841b85bbcc63c7e01ca1a))
* **side-quests:** refuse a Ready the side quest's result is owed to, instead of recording Waiting ([7c92366](https://github.com/MrVPlusOne/takode/commit/7c923667509f3098a9fd107ffd53254c8352b1a5))
* **site:** the first painting shows at once, and moves once everything is ready ([4f6198e](https://github.com/MrVPlusOne/takode/commit/4f6198e8957d5f45c84b6d63193ed672e494bcfe))
* **slack-updates:** watch conversations the user links, record concise thread reads, stop command ([172f626](https://github.com/MrVPlusOne/takode/commit/172f6262db9512628a7c8529abd7ad309fc486e6))
* **slack:** show Slack updates' messages as Slack shows them ([d83eabd](https://github.com/MrVPlusOne/takode/commit/d83eabdbe094780e77ec932736c1428cb96e293a))
* **slides:** settle every measured deck size so a slide can't flicker between two layouts ([aac6674](https://github.com/MrVPlusOne/takode/commit/aac667461aaf87371140f9be0f037e4bd078e7d3))
* **spawn:** deliver a spawn's first message from the server so slow creates keep it ([bd376c6](https://github.com/MrVPlusOne/takode/commit/bd376c634a533187944e9fafcc678d83047b76a8))
* **spawn:** give a worker in another repository its own checkout as port target ([49ec34a](https://github.com/MrVPlusOne/takode/commit/49ec34ae951585880883cbbe19e064861a722977))
* **takode:** read archived sessions' saved history in peek, scan, read, grep and export ([791d74c](https://github.com/MrVPlusOne/takode/commit/791d74c7ded1e6a0ece5a2cc3f205487011a216c))
* **takode:** report pictures, shared reports, credentialed timer checks, declared waits ([26a0768](https://github.com/MrVPlusOne/takode/commit/26a0768032bf2b704a28a47009f31b04b3b1fdcc))
* **terminal:** a command that fills the memory goes before the Takode server ([8faa797](https://github.com/MrVPlusOne/takode/commit/8faa797cbd2917f9a1b1b76ef13dfca7891ccf8d))
* **threads:** give a leader's thread list twice the room and log what no longer fits ([75e8771](https://github.com/MrVPlusOne/takode/commit/75e8771f08fcd0e84fbb678978a938b083c16a9a))
* **threads:** keep a leader's thread list under its size limit by leaving out the oldest tabs ([9502078](https://github.com/MrVPlusOne/takode/commit/95020789c9562280f4e16d4c121963a28946151c))
* **threads:** keep a sent message on screen while its new thread loads ([27f8232](https://github.com/MrVPlusOne/takode/commit/27f823231faa7d3d4d2f2bd54cfd35df9111492a))
* **threads:** keep long Your-move result IDs from blanking a leader's thread list ([856934f](https://github.com/MrVPlusOne/takode/commit/856934f78096ce30d873605649413d2026fa9bd0))
* **threads:** keep the end-of-waiting line under the open thread's held row ([8e178ab](https://github.com/MrVPlusOne/takode/commit/8e178abe376a8e4ce02a67358e356ea45e2b8ca8))
* **threads:** keep the row just pressed in place while reading down the list ([1fa34cf](https://github.com/MrVPlusOne/takode/commit/1fa34cf57bc60a9d43e61184bf486bfb9f106a12))
* **threads:** messages sent to a thread that became a quest's show in the quest ([c70d65d](https://github.com/MrVPlusOne/takode/commit/c70d65de709de7145d4e012e5a63edce401bb633))
* **threads:** open a retired topic's old address read-only, and tidy what topics left ([ede4ab9](https://github.com/MrVPlusOne/takode/commit/ede4ab92942632b6fbb8876a80f226943cd7ca02))
* **threads:** read line markers with invisible characters at their edges ([6fcb290](https://github.com/MrVPlusOne/takode/commit/6fcb290dddadf4b255a53e3579f3a0d55db70bde))
* **threads:** show a picture for every session's row ([7266313](https://github.com/MrVPlusOne/takode/commit/72663135a7471e60ddeb23bde5ca94e92976f25a))
* **threads:** show the leader's newer Waiting words in thread previews ([fc370cb](https://github.com/MrVPlusOne/takode/commit/fc370cb0ce24e53b7a8fd59dfa82b432a19eeff3))
* **transcription:** build the space's terms while the user speaks, never after ([f5f6e2c](https://github.com/MrVPlusOne/takode/commit/f5f6e2cbd1592c6bb8645fd263744cccca236c5b))
* **transcription:** list a misheard phrase's heard forms only when two dictations share them ([5b66868](https://github.com/MrVPlusOne/takode/commit/5b66868da441d53e6a7c3abc0b9ae93dec0be921))
* **ui-log:** name every control apart, attribute reorders and scrolls correctly, send list changes only ([4b355b9](https://github.com/MrVPlusOne/takode/commit/4b355b92c4cd83f77b217b0a223661b442a08d4e))
* **ui:** drop hover tooltips that only repeat a visible label ([8083a9a](https://github.com/MrVPlusOne/takode/commit/8083a9a55e714b78913d353b88a9d7ef7507f83e))
* **ui:** name a handed-off thread's messages by the conversation they belong to now ([4233175](https://github.com/MrVPlusOne/takode/commit/4233175b3dca1e7f2e57951876cf48ff83fd842d))
* **ui:** plain labels instead of internal ones in quest details, side quests, thread status, topics and Memory ([ac0dc84](https://github.com/MrVPlusOne/takode/commit/ac0dc84ff0f34e88747682c79b4f4ed5e5291ac8))
* **ui:** previews and menus leave with a conversation that is kept hidden ([bc0b69c](https://github.com/MrVPlusOne/takode/commit/bc0b69c51c8fbfb353bc9668900ce591e9fd6ecc))
* **user-content:** stop writing ~/.gemini/AGENTS.md ([6fe5d9b](https://github.com/MrVPlusOne/takode/commit/6fe5d9bc656c235b3175410791482f14afb2dd35))
* **validation:** start validation browsers with reduced motion ([91dd9b3](https://github.com/MrVPlusOne/takode/commit/91dd9b34767b7e8cab0e9b7a65fa4747e57684f7))
* **validation:** validation servers listen on loopback only ([b6cfc5b](https://github.com/MrVPlusOne/takode/commit/b6cfc5b473e52e139166578dd8234905bb482356))
* **visuals:** stop the visual renderer's Chrome from leaving folders in /tmp ([9e6c46f](https://github.com/MrVPlusOne/takode/commit/9e6c46f322a4e2e32a8dd44af27437fcd0f141cb))
* **visuals:** wait the whole start budget for a slow Chrome to open its DevTools port ([89eb8f5](https://github.com/MrVPlusOne/takode/commit/89eb8f539b80f5b0eadc664a2c545fbde1f9a6c2))
* **voice:** calmer raw-to-cleaned swap and no blank lines in cleaned dictation ([7a16b0a](https://github.com/MrVPlusOne/takode/commit/7a16b0ac2ede8d75670dbe244f291bc658f31605))
* **voice:** fade the raw transcript by text colour, not opacity ([6c54d50](https://github.com/MrVPlusOne/takode/commit/6c54d50abfc0c468abe750cf4458e0bb3a796fae))
* **voice:** keep the iPhone level meter live by suspending the alert sound context between alerts ([7cf986c](https://github.com/MrVPlusOne/takode/commit/7cf986cb60f6fb453d1b17c5a788eb18337bd1e0))
* **voice:** keep the speaker's wording when cleanup fixes misheard terms ([c3a7392](https://github.com/MrVPlusOne/takode/commit/c3a7392d7f3e2b798289f2aae0bde68fbd92cd80))
* **voice:** paint the raw transcript's band on each line, so long transcripts stop flickering on iPhone ([dba8dc5](https://github.com/MrVPlusOne/takode/commit/dba8dc5839e52dbbe4c2640fa6856a53f0e7b642))
* **voice:** send dictation screenshots as stored, so names in phone screenshots are readable ([662997a](https://github.com/MrVPlusOne/takode/commit/662997ad3be8afc92cb2db2227250a352383b53d))
* **voice:** the raw transcript's sweep shows its text on iPhone ([dd49a94](https://github.com/MrVPlusOne/takode/commit/dd49a94afa36262e4ed1818bfd1336cc4da0306f))
* **worktrees:** count built files as rebuildable when deciding cleanup ([c165048](https://github.com/MrVPlusOne/takode/commit/c1650488a5aafe33a5afba7bdd90ae01917a7520))
* **worktrees:** judge rebuildable folder names only for whole ignored folders ([6039103](https://github.com/MrVPlusOne/takode/commit/6039103cba7e879e5f2233109349dc8a10c33e96))
* **worktrees:** let temporary auxiliary checkouts actually get cleaned up ([4c67d5f](https://github.com/MrVPlusOne/takode/commit/4c67d5f7334f7d381731692250dfe67a444dcc1f))
* **worktrees:** retry only blocks caused by others, and keep checkouts holding outputs ([7e29f25](https://github.com/MrVPlusOne/takode/commit/7e29f25e00cfe1d4505f29103e772aeb95775869))


### Performance Improvements

* **assistant:** send the assistant only what changed, and start it with only what its job uses ([f9e0221](https://github.com/MrVPlusOne/takode/commit/f9e022170247dc62a88260f50cc80929b3ebbcbd))
* **projections:** publish synced projection changes at most every 100 ms ([525283b](https://github.com/MrVPlusOne/takode/commit/525283bd80c3781df36531c93048e9c719bfcb20))
* **server:** keep per-message caches on the messages instead of in WeakMaps ([4efc3b0](https://github.com/MrVPlusOne/takode/commit/4efc3b0ddd6f0ea085802e8490f5d9662a524bfc))
* **server:** stop Home's thread lines and exec records from blocking the coordinator ([d1893fc](https://github.com/MrVPlusOne/takode/commit/d1893fc1747aa06a8e4d2738d598189f7a8a6610))
* **sessions:** count turns of a grown history from where the last count stopped ([bfe8b64](https://github.com/MrVPlusOne/takode/commit/bfe8b647bc2fc6a4e0f1860e71881e0e07bab420))
* **sessions:** open a big leader in steps ([2b504b9](https://github.com/MrVPlusOne/takode/commit/2b504b9bd9ff66f3d09d1f48ec69da3cf977a346))
* **sessions:** open a big leader's Home in half the time ([cb3b99d](https://github.com/MrVPlusOne/takode/commit/cb3b99d14165cf47abe659a21b962ddb87e65112))
* **sessions:** read long histories in linear time and append the first save after a restart ([87c2aa6](https://github.com/MrVPlusOne/takode/commit/87c2aa6653431f8914b73a1338dd574b2ffc2e8d))
* **sessions:** save a big leader without holding the server ([97f4d5a](https://github.com/MrVPlusOne/takode/commit/97f4d5a8066a9ad8deccc8d419272e1e25b86a9c))
* **sessions:** write a broadcast out only for sessions with a browser ([f6700be](https://github.com/MrVPlusOne/takode/commit/f6700bea37442d9f8d85b8b7883d40bca4915850))
* **threads:** open a leader's thread by reading that thread, not its whole history ([d789355](https://github.com/MrVPlusOne/takode/commit/d789355584603457146b59bbbca558b49b40f19d))
* **threads:** show a waiting thread's result the moment it is pressed ([2b5a585](https://github.com/MrVPlusOne/takode/commit/2b5a5851aece6d7151a000eb1ac8d26c0b7b12db))


### Reverts

* **needs-input:** show the needs-input reminder row in the feed again ([f937c5b](https://github.com/MrVPlusOne/takode/commit/f937c5bb5a20333eb6820a2aa7bfe0adebe23554))
* **needs-input:** undo the restored queued Codex reminder test ([9a8b9fe](https://github.com/MrVPlusOne/takode/commit/9a8b9fee951c8be8b117de67aed35e5c5b54f670))

## 2026-12-24

### Added

- **What it is doing now** -- A small line under the newest message always shows what the session is doing, such as "Filing a quest 25s", until its turn ends. A leader busy elsewhere shows "Busy in" that thread, and a press takes you there. It works in workers and ordinary sessions too, with Claude, Codex and Antigravity. When the message is out of view, a chip at the bottom left says the same.
- **Go to an open question and back** -- Press the message box's question line to go to the question where it was asked, and Back to return to where you were reading. Answer still answers it right there.
- **Dictation reads your screenshots** -- The cleanup after dictation sees up to three screenshots attached to the message, so names and terms visible in them come out right.

### Changed

- **One chip for what runs in the background** -- Timers, background jobs, running commands and sub-agents share one small chip with a count at the top right of the conversation, which opens their list. The bottom of the conversation is left to what is for you.
- **Videos and large files** -- Linked videos play on the iPhone, and files on another machine stream as you watch instead of loading whole first. Downloads on phones and from another machine show their progress.

### Fixed

- **Unread results stay in view** -- An unread result no longer hides in Other because a question in the same thread was put off or waits for a later day. Its thread shows in To read or FYI until you have read it.
- **Council cards stay on screen** -- A running AI council's card stays at the end of its thread instead of disappearing once the leader answers.
- **Less flicker** -- Answers keep their "Answers the message above" lines while you send a message, and a thread's status and a worker's running helpers no longer blink.

## 2026-12-23

### Added

- **Look at the scenery** -- With a scenic background on, click or tap Tako at the top of the sessions panel (or hold a bare spot of the painting) and Takode glides out of the way until the painting fills the window and comes alive. Any click, tap or key brings everything back, and what arrived meanwhile is still unread.
- **Pause for leaders** -- A leader's message box has Pause in place of Stop. It stops the turn and holds worker events, timers and other agents' messages until you press Resume in the same spot, so nothing starts the leader again. Your own messages still go through, its workers go on, and the message box says what is held. The button is hidden while you dictate. Other sessions keep Stop.
- **A terminal window of its own** -- On a computer, the terminal opens in its own window, and its shell lives as long as that window: through sleep, dropped connections, reloads and Takode restarts. The terminal button brings the same window back, and Cmd/Ctrl-click or New opens another. On a phone it stays a page that keeps its shell.
- **Refused turns continue on another model** -- When the model's safety checks refuse a turn, which happens to ordinary work too, Takode continues it on a fallback model Anthropic permits, with one notice in the thread, and returns to the session's own model after a few turns. Before, one refused request could make every later message fail. A fallback that can't take the request hands it to the next permitted model.
- **Choose who sits on an AI council** -- Settings → AI Council sets two to six members, each with a model, a reasoning effort and a focus such as practical, skeptical or your own words. A council also works with a single provider, and merged answers now end with up to five good ideas they left out.
- **Quiet answers** -- A leader can answer something like "got it" without making the thread unread or sending an alert.
- **Screen previews** -- While a Codex agent uses a browser or an app, its latest screenshot shows in its thread and in its leader's, with its age. Tap it to enlarge or fold it away.
- **Follow-up quests in the thread** -- A thread says where it opened a follow-up quest, with a link, and the follow-up's own thread starts with a link back.
- **Always-run landing tests** -- A branch's landing gate can name tests that every pre-submit check includes, such as rules over the whole repository, so a change that breaks one fails before it reaches the queue. When a branch has a landing machine, `takode land test` runs its check there too, and locally when that machine is away or busy.

### Changed

- **One list, top to bottom** -- With Assistant Order on, FYI has its own section and tab after To read, in a lighter blue and without a sound, so To read holds only what is worth reading. A small Keep going group on top shows what came back in threads you wrote in during the last half hour. The status row's Your turn, To read and FYI tabs show the same rows in the same order for one leader, and Next goes through them one by one, then offers the other leaders'.
- **Lantern Valley** -- Ink & Paper is painted anew as a river valley at sunrise, and by lantern light in the dark theme. When you look at it, the river, falls and mist move, cranes pass behind the peaks and a boatman rows by. Starfall has a scene of its own for looking: a turning observatory dome, moving clouds and aurora, and birds. Scenes also start without holding up the page, and never flash black.
- **Quizzes only when you ask** -- Agents make a quest quiz only when you ask for one ("quiz me on this"), so instructions about quizzes no longer reach every session.
- **Moved answers become short notes** -- When another thread took over your request, an answer given there shows in the old thread as a two-line note: where it continued, how that thread stands and what was said. Show here opens the full text in place.
- **A mark on every message you haven't seen** -- The blue bar now marks everything a leader wrote that you haven't seen yet, not only answers, and what you have seen is remembered on all your devices.
- **Images no longer cause early compaction** -- Claude sessions on GitHub Copilot used to compact at a fixed amount of images. Takode now learns each machine's upload speed and compacts only when the next request would not upload in time.
- **Dealt-with rows leave sooner** -- In the Threads view, a row you have read or answered moves to its new place as soon as you open another thread.
- **Settings search** -- Search jumps to the setting it found and outlines it, marks the matching words, and goes to the next match on Enter.
- **The UI log notices flicker** -- While the optional UI log is on, it records anything on screen that vanishes and comes back within about two seconds. Two connection notices it caught no longer blink.
- **The public page follows its scenery** -- Takode's landing page moves through the four scenic themes as you scroll, runs the app's own scenes, and shows its first painting at once. It also draws how an AI council reaches one answer.

### Fixed

- **Faster big leaders** -- Leaders with tens of thousands of messages open a thread in about a sixth of the time and their Home in about half, and saving or opening one no longer holds up everyone else. The first threads in your list are loaded ahead, so a waiting result shows the moment you press it.
- **New threads don't blank** -- The first message of a new thread stays on screen while the thread loads, also when the thread becomes a quest's.
- **Steadier Threads list** -- The row you just pressed keeps its place while you read down the list, a leader that merely went quiet no longer shows as something to read, and every session's row has a picture.
- **Staying where you are** -- A link's message stays in view when draft comments arrive from another browser, and "New content below" shows only when something below is new.
- **Codex threads with large images** -- Codex sessions on GitHub Copilot no longer get stuck on "413 Payload Too Large": Takode measures what the next request carries and compacts in time, and a thread already over the limit has its oldest images set aside so it can continue. `/compact` now works in Codex sessions.
- **Read aloud** -- A Chinese reading keeps one accent throughout and pauses between its parts, and closing the player stops making audio at once.
- **Sessions on returning machines** -- When a machine comes back online, every session there with a message or an unfinished turn waiting starts by itself.
- **Idle sessions with work running** -- The keep-alive limit no longer stops an idle session whose background commands or sub-agents still run.
- **Histories survive a cut-short save** -- A session's history stays readable when Takode or the machine stops in the middle of saving it.
- **A busy machine doesn't starve the server** -- On a Linux server, what sessions run leaves two CPUs free for Takode, and a terminal command that fills the memory is stopped before the server is.
- **Pictures load again after a hiccup** -- A picture whose request failed during a brief connection drop loads by itself instead of staying "Image missing".
- **Stopped landing checks clean up** -- Stopping `takode land test` while it runs on the landing machine leaves no checkout behind there.
- **Relay tunnel folders** -- The relay tunnel supervisor starts where new folders inherit their parent's group, instead of refusing its own state folder.
- **Updated dependencies** -- Vite, Hono, the MCP SDK, Zod, shell-quote and KaTeX are on versions with their known security fixes.
- **One alert after quiet mode** -- Everything that waited while quiet mode was on rings as a single alert when it ends.

## 2026-12-22

### Added

- **Quiet mode** -- A moon in the sessions panel and in Settings, or `takode quiet`, silences every Takode sound on every computer and phone for as long as you choose. Telling an agent you're going to sleep or leaving turns it on until you said you'd be back. Questions and results still arrive; phone alerts wait until it ends.
- **Rainy Window, Jade Pond and Starfall** -- Three scenic backgrounds join Ink & Paper, each with day and night versions, quiet motion and its own moment when a quest finishes: rain on a window over a blurred street, koi in a lily pond, and snow and aurora around a mountain observatory. They replace Summer Meadow and Seaside Town, whose users get Starfall and Jade Pond.
- **What the leader is doing** -- A small line under your message says that the leader has it and what it is doing: reading, thinking, filing a quest, starting a worker, or up next after another thread.
- **Next step at the message box** -- A thread's next step for you, or its open questions, now sits as the top line of the message box, in view wherever you scroll. Answer unfolds the question right there, and an arrow steps through several.
- **Recently viewed** -- A clock button lists the threads and sessions you looked at last, newest first and the same on every device. Phones have it beside the Next chip.
- **Search on Home** -- A leader's Home has a search box for its threads and everything you wrote to it, one press away from searching all leaders.
- **Links show whether they need you** -- A link to a question shows whether it is waiting, answered or put off, a quest link whether its thread wants something, a draft's link whether you copied it, and a report's link whether you have read its newest version.
- **Add to a running council** -- `takode council add` passes on something you said after an AI council began, to every member or just one, without starting over.
- **See what a session was told** -- `takode info --instructions` prints the instructions a session started with, by section, and names the skills it opened.
- **Rules for every agent** -- When you tell a leader a rule that sounds general, it asks once whether the rule should reach every agent.

### Changed

- **Your phone rings only when you're away** -- A question rings the phone once, and only when you haven't been in Takode for five minutes and haven't seen it; several ring as one. Every other phone alert waits the same way.
- **Later is quiet everywhere** -- A question put off with Later has no color, count, ring or reminder on any device until its time or something new. It is now the one button for putting a question off, and Mark handled is now Dismiss.
- **Your move is now Your turn** -- The list, chips, menus, Settings and glossary use one name for a step only you can take, and one name per state everywhere.
- **Calmer rows that explain themselves** -- In the Threads view, a small icon says what kind of step a row asks for (a glance, a quick reply, an errand, a longer read), quiet states are symbols, and a row you have dealt with gets a check, dims and moves away once you leave it. Every section, label, ring and number says in plain words what it means, on hover or in the row's menu on a phone.
- **A fixed place for the assistant** -- The assistant has its own row at the end of the leaders, with a menu to pause it or start it fresh, and says when it isn't keeping your list up to date.
- **Plainer agents, lighter instructions** -- Agents follow one short guide on how to write for you, leaders pass your request on in your own words, and leaders and workers get only their own rules. Reminders correct a leader only when something is really missing, and three review skills no workflow used any more are gone.
- **Report links ready to paste** -- `takode report` prints a link for each section of the report, so an answer can link the part each point rests on.
- **Takode memory only** -- Claude Code's own auto memory is off in Takode sessions, so what agents learn goes into the memory every session can read. Files it wrote earlier are left alone.
- **Batches report once** -- A batch wakes its owner once, when every item has finished, unless the owner asks for each report. Several failures in a row reach the owner early.

### Fixed

- **iPhone keyboard after turning the phone** -- Turning an iPhone sideways and back no longer leaves the page the wrong size when the keyboard opens.
- **Busy leaders keep their list** -- A busy leader's thread list has twice the room, so its rows no longer lose their second line.
- **Codex follows new instructions** -- A resumed Codex conversation is told what changed in Takode's instructions since it began.
- **Councils and timers stay in their thread** -- The chip above the message box shows only the open thread's timers and no longer runs off a phone's screen.
- **No tooltip over a preview** -- Hovering a link shows its preview or its tooltip, never both.
- **Smaller fixes** -- Starfall's snowflakes no longer blink out, switching scenic themes quickly leaves nothing running, and reminders about the reply language no longer mistake an English title for an English answer.

## 2026-12-21

### Added

- **One assistant for all your leaders** -- A single background assistant replaces each leader's Scribe. It names the threads you start, writes each thread's news line, notes what each item needs from you, clears steps you settled elsewhere and reminds leaders of what slips. It never does the work itself or acts for you. Settings → Sessions has its backend and your lasting instructions for it; what you had told a leader's Scribe carries over.
- **AI councils** -- Ask for `/ai-council`, or to have something brainstormed carefully, and several models answer the same question on their own, read and critique each other, and merge their answers into one that the leader checks before giving it to you. A card in the thread shows who has answered and opens each model's conversation.
- **Batches** -- A quest with many similar pieces (reviews, rewrites, builds) can run them as a batch: light sessions that Takode starts and paces under the quest's worker, which gets their reports. They take no worker slots, stay out of the sidebar, and show on the quest's card with their progress. `takode batch` can run a few pieces first as a trial.
- **Working ahead while you're away** -- Tell any leader when you'll be back and every session knows. Agents keep reversible work going instead of waiting: a question can carry a default answer the agent goes ahead with after about 30 minutes, with Wait for me on the card to stop it. Nothing done ahead lands before you answer. How you want each kind of work handled is kept in a note you can have any agent change.
- **Later** -- With Assistant Order on, a Later button puts an item off until something new arrives or until a time you pick, when it returns to its place and your phone is told once. A leader can do it for you when you ask.
- **Gemini voices** -- Read aloud speaks with Gemini voices when a Gemini API key is set, and with OpenAI's otherwise; the player's voice menu offers both. Audio is made as playback needs it, so stopping early costs less.
- **Claude Opus 5.6** -- The GitHub Copilot setup offers Opus 5.6 as the default Opus, with Opus 5.5 still listed, and no longer leaves Fable out of the list.
- **Short versions and section links** -- Agents put a short version beside each report, with links to the sections it rests on. Hovering or tapping such a link shows that section where you are, and long report cards show their reading time and a menu of sections.
- **Wait for an event** -- `takode timer create --when` wakes a session when a named event happens: the next restart, a quest's change going live, a quest or session finishing, or a machine coming online.
- **Copy files between machines** -- `takode cp` copies files and folders between your machines in checked parts that survive dropped connections and restarts.
- **Choose the landing machine** -- Settings → Hosts → Landing Tests picks which machine runs a shared branch's landing tests, with a fallback when it is offline.
- **Stalled turns reach the leader** -- A leader is told when a worker's turn shows no progress for 15 minutes, and a session is told when its running commands were stopped.

### Changed

- **The list in sections** -- Assistant Order now reads from top to bottom in sections: Your turn, To read, then Other. Each row says why it is where it is, and opening one never moves it. A step you can take only later waits until then, a stated time becomes urgent only as far ahead as the step takes, and a step in a thread whose work still runs waits until it settles. FYI results make no sound.
- **Topics retired** -- Topic pages and By topic are gone, since the thread list and search do their job. Old topic conversations still open from links and history.
- **API Keys in one place** -- Settings has an API Keys group with every OpenAI and Gemini key, each saying what uses it, plus separate test keys for agents.
- **Newest version in every thread** -- A thread that shows a report or draft always has its newest version, even when that version was made in another session.
- **Lighter leaders** -- After a compaction, a leader reloads about half as much of its instructions, and notices without news no longer wake leaders and workers.
- **Extra checks when they pay off** -- Agents add an independent check only when you asked for one or a wrong result would be expensive, and deliver first when the result stays with you.
- **Temporary checkouts are cleaned up** -- Extra checkouts agents make for themselves are removed after their session is archived, once nothing in them would be lost.

### Fixed

- **Saved histories are protected** -- An archived session's history can no longer be overwritten with an empty one, histories an earlier version had emptied can be recovered, and a history that cannot be read in full is refused with an explanation instead of being cut short or keeping the server from starting. `takode peek`, `scan`, `read` and `grep` read archived sessions again after a restart.
- **iPhone message box** -- The message box no longer loses its background while you dictate, and any field you type in stays above the keyboard, with its buttons.
- **Machines stay online under heavy output** -- A command that prints a lot no longer makes its machine look offline, and a new command waits briefly for a machine whose connection just dropped.
- **Jumps hold still** -- Opening a thread at a message stays there while the rest of the thread loads.
- **Archived Codex sessions free their disk space** -- Archiving a Codex session deletes its copy of the plugin catalog and its diagnostic log, which had grown to tens of gigabytes; conversations stay.
- **Agent identity** -- An archived session's token no longer works, and the command-line tools no longer pick up a saved token from the folder they run in.
- **Batches and councils don't alert you** -- Their sessions' results no longer count as unread or ring; only a question or result meant for you does.
- **Smaller fixes** -- A planned restart no longer reports a new turn as interrupted, bounced landings name the failing tests, long commands get their turn in a lease pool, and only the holder can release the memory lock.

## 2026-12-20

### Changed

- **Home is the same list** -- A leader's Home uses the Threads list's order, rows and menus for that leader, with older finished quests further down, and sits on a sheet of its own over scenic backgrounds.
- **Sessions and Threads** -- The sessions panel has two views, Sessions and Threads. On phones the logo, search and close share one row and the leaders start folded, so threads get the height. Spaces are created, renamed, reordered and deleted from the menu beside New; the separate Spaces view, with its bulk organize and drag reordering, is gone.
- **Who works on a quest** -- A quest's card lists the sub-agents, background commands and other agents its worker runs inside itself, with their latest step.
- **Side quests stay quiet** -- Leaders are reminded to record which of your messages a quest came from, so a quest filed on the side no longer marks its thread unread when it completes.

### Fixed

- **Long Gemini answers** -- An Antigravity request that GitHub Copilot leaves silent for nearly five minutes is given up and continued at a lower effort, instead of being resent without end.
- **Silent Codex turns** -- A Codex worker writing a long file is no longer reported to its leader as interrupted.
- **Opening a question** -- Opening a thread at a question no longer lands at the top of the thread.
- **Dictation on iPhone** -- The raw transcript stays visible and doesn't flicker while it is cleaned up, and the Your move note fits a phone.

## 2026-12-19

### Added

- **One attention list behind a bell** -- The sessions panel's Threads view is now the one list of what waits on you. A bell with a number drops that same list down when the panel shows something else, in place of the top bar's separate Needs attention list, and holds everything that waits, including sessions without a leader.
- **Reply language reminder** -- When a session drifts out of the language you write in, for example after a compaction, Takode reminds it with its next input.

### Changed

- **Dictation that settles in place** -- The raw transcript now shows first by default, with a band of light passing over it while it is cleaned up, and then only the words that differ change. It works in the message box, comments and answers to questions. Show Raw Transcript First in Settings → Voice turns it off.
- **Assistant Order in the Threads view** -- With the order on, the Threads view uses it too, new items are sorted within seconds, and what you looked at and left makes way for what is new.
- **Settled steps clear themselves** -- A Your move mark goes away when there is clear evidence you settled it elsewhere, with the reason kept so it can be put back, and shows "looks done" when that is only likely. Done is now Dismiss.
- **Every worker on the quest card** -- A quest's card in its leader's thread names the helper sessions it waits on as well as its worker.

### Fixed

- **Threads open where you left them** -- A waiting thread jumps to its question or result only until you have been there; after that it opens where you left it.
- **One thread per send** -- Pressing Enter again while a new thread starts no longer creates more threads.
- **Quests asked for elsewhere** -- A quest you asked for in another thread is dated by your request instead of sinking below older threads.

## 2026-12-18

### Added

- **Assistant Order** -- An optional order for what needs your attention (Settings → Notifications, off by default): each item is labeled with the effort it takes and its next step, and the list is grouped by that.
- **See the raw transcript first** -- A Voice setting shows what you said as soon as speech recognition finishes, about two seconds sooner, and swaps in the cleaned-up text when it is ready.
- **UI log and Mark moment** -- An optional log (Settings → Diagnostics, off by default) records how you use Takode, without any text, so agents can find UI problems from real use with `takode ui`. Mark moment keeps the last two minutes and the screen as it is, text included, and attaches them to your next message.

### Changed

- **Agents keep to-dos current** -- Agents may reword, complete or archive a to-do that later events made stale, with a reason you can see and an Undo.
- **To-do dates** -- To-dos due today and the to-do count show in orange; overdue stays red.
- **Fewer tooltips** -- Tooltips that only repeat a label you can already read are gone.

### Fixed

- **Faster first dictation** -- The first dictation after a restart no longer waits several seconds, and cleaned-up dictation no longer contains blank lines.
- **Following a conversation** -- A conversation you follow stays at its newest message when something earlier in it finishes loading.
- **Reports hold still** -- Opening or closing a picture in a long report no longer throws you back toward its top.
- **Names of moved threads** -- Messages of a thread that became a quest's, or was joined to another, carry the name of the conversation they belong to now.

## 2026-12-17

### Added

- **Choose who you discuss a report with** -- The chat beside a report has a menu of the sessions tied to it: the one that wrote it, the leader that shared it, and the writer's leader. Comments follow your choice.
- **Clear a step by telling any agent** -- Tell any agent that a Your move thread is done and it can clear the mark, keeping your words as the reason.

### Fixed

- **Nothing missing from Home** -- Home lists all of a leader's finished quests, long lists no longer come up empty, and a thread whose quest was cancelled or belongs to another leader appears under its own name.
- **First messages to slow workers** -- A worker whose checkout takes minutes to create still gets its first message.

## 2026-12-16

### Changed

- **Memory that stays readable** -- A memory note that grows too long becomes a folder of smaller notes with an index. Takode records which notes sessions read and found helpful, asks readers to confirm notes nobody has checked in a month, and tells running sessions when a note they read was corrected.

### Fixed

- **Gemini models through GitHub Copilot** -- Antigravity sessions signed in with a GitHub CLI token reach Gemini models again.
- **Previews leave with their conversation** -- A preview or menu left open when you switch leaders no longer stays on screen until a reload.
- **Memory commits after a bounced landing** -- A quest whose change bounced from the landing queue keeps its earlier memory commits when the fix completes it.

## 2026-12-15

### Changed

- **Your move at the end of the thread** -- The Your move note shows in full at the end of the conversation, where the Ready chip was, with Done and Remind me later on it.
- **To-dos due today** -- The To-dos button counts what is due today as well as what is overdue.
- **Comments go with your answer** -- Answering a question card sends your pending comments along by default.

### Fixed

- **Visuals on a busy server** -- Visuals no longer fail when the server's Chrome is slow to start, and the renderer no longer leaves folders behind in the temporary directory.

## 2026-12-14

### Changed

- **Your move in thread lists** -- Idle threads waiting on your next step show their Your move mark and the Scribe's note in the status row's thread lists too, as on Home (not while a Remind me later waits).

### Fixed

- **The Scribe sees every result** -- A leader's Scribe now sees every new result, including its end, where leaders put what is left to you, so a decision left to you at the end of a long answer, or an answer followed a minute later by its quest finishing, gets marked Your move.

## 2026-12-12

### Fixed

- **GPT-6.3 Astra in Codex sessions** -- Codex sessions on GitHub Copilot can use GPT-6.3 Astra, which Copilot serves only to the Codex CLI's own User-Agent; every turn on it used to fail with `model_not_supported`.

## 2026-12-11

### Added

- **Changes card for each quest round** -- Each finished round of a quest gets a changes card in the quest's thread, where the round finished, with its files, commits and lines changed; it expands to each changed file, and tapping a file opens the diff there. A round without code says "No code changes".

### Changed

- **Your move on unread threads** -- A thread that is both unread and your move shows once, as its unread row with a quiet Your move line, and moves to the Your move section once its results are read. Remind me later on such a row keeps the mark through the snooze, and reminders now work for plain threads too.
- **Visual-first explanations** -- Agents' long reports, answers and explanations now default to visuals wherever a picture explains better. Visuals can carry numbered marks whose notes show on hover or tap, with the key written under the drawing, and use a calmer palette with labels in ink; `takode visual preview` writes one sheet with all four renders.

### Fixed

- **Your move and open questions** -- A thread with an unanswered question no longer also gets a Your move mark, and results that hand you a step only you can take (try a build, pick a version) now get one.
- **Links between currency amounts** -- Links and emphasis between two dollar amounts in a message render normally instead of the text between them showing as raw Markdown.

## 2026-12-10

### Added

- **Your move** -- A result you asked for and still have to respond to, such as research or a brainstorm, gets a Your move mark from the leader's Scribe, with a note on what you wanted to come back for. It comes last in the attention list, counts in the pill and is visited by Next, but stays quiet: grey, no sound, no phone alert. It also shows on the thread's strip and on Home. Reading doesn't end it; replying in the thread, commenting on its messages or tapping Done does, and Remind me later hides it until a chosen time. `takode your-move` lists open marks.

### Changed

- **Attention rows open on tap** -- Tapping anywhere on a row in the attention list opens its item, replacing the Go to button; right-click and long-press still open the row's menu.
- **Leaders answer with the result** -- A reply to a leader's question or a go-ahead is now answered by the result it unblocks, instead of a restatement of the decision that marked the thread unread with nothing new to read.

## 2026-12-09

### Changed

- **Cheaper voice cleanup** -- The cleanup pass after voice transcription goes to OpenAI's flex tier, which bills the same model at half price. When flex refuses or fails, or hasn't answered within 4 seconds, the standard tier answers instead, so dictation is no slower.

## 2026-12-08

### Added

- **Antigravity compacts before Copilot's request limit** -- Takode measures each Antigravity request and has Antigravity compact before a new message or a long turn would pass Copilot's 5 MiB request limit, then carries on. The feed shows every compaction with its summary, including those Antigravity starts itself, and a phone alert says when Antigravity skips a compaction Takode asked for.

### Changed

- **Unread results on top** -- The Threads view and Home share one order: questions, then unread results, each by when it came, then every other thread by when you last used it.
- **Table buttons on touch screens** -- On phones, a table's Copy and View table buttons sit on their own line above it instead of covering its header.

### Fixed

- **Long Antigravity conversations with images** -- Requests no longer fail with 413 once a conversation with images grows: images get only the room the text leaves, newest first, older ones are shown smaller step by step, and re-added images are about half their former size.
- **Landing pushes that can't log in or connect** -- A landing push that fails because Git couldn't sign in or connect waits for the next run instead of bouncing the first change of the batch.

## 2026-12-07

### Fixed

- **iPhone voice level meter** -- On iPhone, the microphone level meter no longer shows silence for whole recordings: the alert sound's audio, which could keep iOS's shared audio output stalled, now rests between alerts.
- **New threads start empty** -- New thread and Ask in new thread in the side column start with an empty draft instead of bringing back passages taken along days earlier and never sent.

## 2026-12-06

### Fixed

- **Pictures redrawn in place** -- A figure regenerated at the same path shows its new version instead of the one the browser loaded first. A picture rewritten after the message showing it is labelled Redrawn, and Copy image copies the current file.
- **Refused landing pushes** -- A change the remote or a push hook refuses (push protection, for example) now bounces with the refusal as its details while the changes ahead of it land, instead of being retried on every run and holding up the queue.

## 2026-12-05

### Changed

- **Visuals draw the subject** -- Agents draw visuals as free-form HTML and SVG of the subject itself (time axes, states, the screen, step-throughs) instead of boxes of text, and visuals follow Takode's light or dark theme. A visual loads nothing from outside except Takode's helpers and the sites it lists. On iPhones and in Safari, a scripted visual shows as a still picture with Open, which runs it in its own tab, instead of running inside Takode.
- **Guided review overview** -- A guided review lists what the reviewer checked and summarized right under its overview, and ends with a wrap-up for sending your answers.

## 2026-12-04

### Added

- **Waiting on card** -- A quest tab whose quest waits on other quests shows an amber Waiting on card listing each with its title, phase and worker, each opening that quest's thread, in place of the idle owner's activity. Over a scenic background it gets a paper sheet, like the worker preview.
- **Leaders settle finished waits** -- Threads a leader marked Waiting stayed that way for weeks once the work they waited on ended elsewhere. Takode now asks the leader to settle a Waiting thread whose quest finished, whose question was answered or that nothing backs any more, along with the leader's next news, and wakes an idle leader only when nothing else will carry the ask. Takode never changes the status itself. Landing-queue notices go to the quest's thread instead of Main, and `takode leader-context-resume` lists the leader's Waiting threads.

### Changed

- **Session cards** -- Leader rows in the sidebar's Threads view open the same session hover card as the other views. The card no longer shows session IDs or the created time, and a worker's quest shows by title; the session details panel has the IDs (copied whole on click) and the created time in one row at its foot.

## 2026-12-03

### Added

- **Share a worker's report in a leader's thread** -- `takode artifact share` posts a worker's report or slide deck into a leader's thread as the same Library item; its links and pictures resolve through the session that wrote it, and the card names that session.

### Changed

- **Message times on phones** -- In a narrow feed (a phone, or a desktop feed squeezed by side panels), a user message's time moves into its bubble's header instead of taking width beside it, so long messages keep their width.
- **Antigravity gets your full instructions** -- Antigravity sessions now receive your personal instructions in full along with Takode's own, instead of reading `~/.gemini/AGENTS.md`, which Antigravity cut after 24,000 bytes or left out when a repository's rules filled its budget. Takode no longer writes that file and removes the copy it wrote before (backed up); a file you made yourself is left alone.

### Fixed

- **Messages sent into a dropped connection** -- A message sent just as the connection dropped, or into one that had died unnoticed, is no longer lost or stuck at "Sending…". Every message keeps a pending copy until the server confirms it, is sent again after reconnecting, shows "Waiting for connection" with Cancel while offline, and offers Retry and Edit if it still isn't delivered. When the server hasn't answered a send within 15 seconds, the browser reconnects.
- **Unread results on Home** -- A thread with an unread result, such as a daily briefing a leader's timer starts, is listed on Home at that result's time instead of sinking behind the "N older" cut.
- **Own-thread quests and handoffs** -- Quests filed with `--own-thread` keep their own thread instead of staying side quests, and a request asked in an older quest's thread can be handed off to a new quest.
- **Workers in another repository** -- A worker started on another machine in a different repository gets its own checkout and branch as its port target instead of its leader's, so its diff base and recorded commits are right; when that branch is not on a remote, its commits land in the checkout without a push.
- **Pictures in reports** -- Markdown images with local paths in reports, slide decks and Markdown files show as pictures, with relative paths resolved beside the file, read from the machine of the session that wrote them.
- **Timer checks and long commands** -- A timer's `--check` command runs with its session's Takode identity, so it can call `takode` or `quest`, and commands started with `--notify-after` count as expected background work, so the work board's stall check waits for them.
- **Codex threads full of images** -- GitHub Copilot rejects requests with more than 50 images, which left a computer-use session stuck. Codex sessions now compact a thread once it holds 40 images, before a turn or in the middle of one, and carry on. Session Info labels these compactions "too many images".

## 2026-12-02

### Added

- **Wake-up for commands that run long** -- `takode run --notify-after <duration> -- <command>` and `takode exec --notify-after` wake the agent when a command is still running past its own estimate, and again each time its run time doubles, while the command keeps going. Agents are told to set it on long commands, so a hung or overrunning command no longer goes unnoticed until its hard timeout.
- **Antigravity setup guide** -- The [Antigravity sessions](docs/antigravity.md) guide walks through installing Antigravity and running it on a GitHub Copilot plan, written so you can hand it to an agent, with a check for every step.
- **Antigravity in Settings** -- Settings > Sessions has Antigravity defaults for workers and leaders (model, permission mode, reasoning effort), applied when a session starts and shown in New Session, and a worker-slot limit for Antigravity leaders.

### Changed

- **Session defaults by backend** -- Settings shows one card per backend, with workers and leaders side by side and every control labelled; on narrow screens each role gets its own line so long model names fit.
- **Worker chip in the worker preview** -- The preview of the worker a leader thread waits on names it with the same Worker chip as the quest's Journey card, which opens the session's details card on hover; helper tabs show that card too.
- **Tab stays in the message box** -- A plain Tab that no completion menu takes no longer moves focus out of a message box, so a screen-wide autocomplete tool's Tab with no suggestion leaves you typing where you were.

### Fixed

- **Antigravity Session Info and slow answers** -- An Antigravity session's context meter works from its first turn, and Session Info lists the AGENTS.md, GEMINI.md and `.agents/rules` files Antigravity reads (opened read-only in the file viewer) and the MCP servers Takode starts it with. A long, high-effort answer that Copilot is slow to start no longer loops silently: the gateway answers Antigravity within 15 seconds and keeps the stream alive, and when Antigravity does retry a request the feed shows "Retrying model request (attempt n)".
- **Tall guided review panels** -- In a guided review, a stop's right-hand panel taller than the window scrolls on its own, so its answer box comes into view, instead of the wheel moving the code.

## 2026-12-01

### Added

- **Personal instructions for Antigravity** -- Takode's managed user instructions now also write `~/.gemini/AGENTS.md`, which Antigravity reads: the shared instructions followed by an optional Antigravity-only part, under the same ownership, backup and approval rules as the Claude and Codex files. Antigravity keeps the instructions its conversation began with, so when they change, a resumed session gets a note with the change on its next input, shown as an "Instructions changed" chip, and Session Info shows the instructions the conversation holds.

### Changed

- **Side Chat retired** -- The read-only Side Chat forked from one assistant reply is gone, along with its reply menu entries and panel; threads, which can be docked in the side column, cover the same need. Existing Side Chat sessions are archived at server start, keeping their history.
- **Thread previews show what the leader is waiting on** -- When a leader marks a thread Waiting on new work, the thread's Latest line shows those newer words with the In progress dot, instead of still telling the last finished request.

### Fixed

- **Antigravity sessions** -- Antigravity agents now see the images they read with `read_file`, your attachments included, which Copilot's protocol had dropped. Healthy long turns are no longer cut off as stuck, Restart Server interrupts and continues busy Antigravity sessions, a failed resume is retried instead of starting a new conversation, and Antigravity gets its own permission modes, with Revert and the Claude usage bar hidden.

## 2026-11-30

### Added

- **Antigravity sessions** -- New Session can start Antigravity sessions (Google's agent CLI) running on your GitHub Copilot Gemini models. Replies, tool calls, edit diffs, task lists, permissions, questions, interrupts, mid-turn steering and resume work as in Claude and Codex sessions. Model requests go through a gateway on the coordinator, which signs them in with the coordinator's Copilot login from any machine and applies the session's reasoning effort, and Antigravity sessions get Takode's web search.

## 2026-11-29

### Fixed

- **Chinese names in Read aloud** -- Read aloud now writes Chinese names in Chinese characters before the voice speaks them (the person's own characters when the conversation shows them), so a name like Xiaoming or Ceyuan is said the Mandarin way instead of with English spelling rules, in English and Chinese text alike.

## 2026-11-25

### Changed

- **Waiting threads count as In progress** -- A thread the leader marked Waiting, for example on a side quest, now counts as In progress in the status row and the Threads view instead of Idle.

### Fixed

- **Slack messages in Slack updates** -- Messages in Slack updates no longer appear inside two quotes with their reply counts and reactions in the text, and code blocks, links, mentions, channels and bold read as they do in Slack.
- **Replies in your language** -- Sessions keep answering in the language you write in, also on turns started by agents or timers and after compaction, instead of drifting into English.
- **Comments on worker reports** -- A worker's report opened on its own (in its own window or the Library) now takes comments, which go into that session's message box as when commenting in its conversation. A report from an archived session says why it takes none.

## 2026-11-24

### Added

- **Effort steps down when Copilot cuts a long request** -- Copilot ends any streamed response about 10 minutes after the request, and Claude Code used to retry such a request from scratch, only to be cut again. Takode now lowers the session's effort one level and continues the turn, shown in the feed as a chip naming the change; the session's own effort comes back when the turn ends.

### Changed

- **Image-heavy Claude sessions stay under Copilot's request limit** -- Images a Claude session reads are re-encoded as WebP (about a fifth of a PNG's size), and once the images in a session's context pass 5 MB, Takode compacts it before the next turn, so sessions full of renders no longer fail on Copilot's 60-second request timeout.

### Fixed

- **Wrapped lines in reports and Markdown files** -- Reports, the file viewer, Library reports, memory notes and the changelog join a Markdown file's wrapped lines into one paragraph, as standard Markdown does, instead of breaking sentences mid-line. Chat messages and typed text still show each newline as a line break.
- **Quotes and list items in sent messages** -- A line typed after a quote or list item without its mark now stays outside it in the sent message, as the message box shows it.
- **Image previews from other machines** -- The Read tool's image preview and image paths in agent messages load from the session's own machine, so sessions on another host show their images, and a file that cannot be loaded says so.
- **Retry status that stays** -- "Retrying model request" stays until the model actually answers, so a turn on its second or third attempt no longer looks like ordinary thinking, and turn end times in peeks and leader summaries come from when Takode received the result.
- **Newest messages kept after sending** -- A feed scrolled a little up from the bottom keeps the newest messages through the refresh after a send or an answer, instead of jumping back to older ones.
- **Codex Fast on providers that refuse it** -- When a provider such as GitHub Copilot rejects the Fast tier, Takode turns Fast off for the session and re-runs the turn.

## 2026-11-23

### Added

- **Model request retries in the feed** -- When Claude Code retries a failed model request, the feed status says "Retrying model request (n of m)" with the HTTP status in its tooltip, and `takode info` shows it, instead of the turn looking like the model thinking.

### Changed

- **OpenAI-only voice transcription** -- Voice input now always uses OpenAI-compatible speech-to-text: the Gemini backend is gone, so a `GOOGLE_API_KEY` alone no longer turns voice input on. The cleanup pass after transcription defaults to gpt-5.4 for new settings; a model you already chose is kept.
- **Work in the Threads view** -- In the sessions panel's Threads view, running work shows only as the green portrait ring, which now wins over blue, without a green count. The status button and its space menu no longer show unread totals there, since those counted sessions rather than threads.

### Fixed

- **Claude sessions compacting early** -- A Claude model requested with dashes in its ID (such as `claude-fable-5-2`) launches under the catalog's spelling, so the session gets Copilot's full context window instead of compacting at about 174K tokens.

## 2026-11-21

### Changed

- **Thread replies in Slack updates** -- A watched direct message or group DM now includes the discussions held in its threads, which Slack's history leaves out. Replies follow the message that started their thread, each thread is named once, and times show the date and time zone only when they change.

## 2026-11-20

### Changed

- **Typing effect for each theme** -- Settings > Appearance > Typing Effect now also chooses what each key throws in the light and in the dark theme: Sparks (the new default in both, vermilion by day and forge sparks at night), Gold glints or Gold leaf. A box beside each choice, drawn in that theme, lets you type to try it, and the choice is saved for every browser.

## 2026-11-19

### Added

- **Download from the image viewer** -- The image viewer and the Lightbox have a Download button that saves the original file rather than the compressed copy shown, so a GIF stays animated and a plot keeps its resolution. Phones save through the share sheet, and images on another machine download from there.

### Changed

- **Dictation learns misheard phrases** -- Voice transcription learns the phrases speech recognition keeps mishearing from your recent dictations, such as "tool call" heard as "two-core", from the cases where the cleanup pass fixed them. It gives them to speech-to-text as keywords and tells the cleanup what they tend to be heard as, so they come out right far more often.

### Fixed

- **Comment chips on phones** -- On a phone, the comment chips above the message box float over the feed, and the feed gets matching room to scroll past them.

## 2026-11-18

### Added

- **Open in Slack** -- Each conversation in a Slack update in the feed ends with an "Open in Slack" link to its first new message, opened in its thread for a reply.

### Changed

- **Comment chips above the message box** -- Comments attached to a draft now sit in one row just above the message box, whether it is collapsed or expanded. Each chip starts with its comment's text and opens the comment at its passage, and comments that don't fit are counted on a "+N" chip that lists them all.
- **Side quest results come back to you** -- When a leader files a side quest to help answer something you asked, its result now arrives as an answer in the thread where you asked, which waits for it, so you no longer have to open the side quest. Writing in the side quest's own thread makes it an ordinary quest.

## 2026-11-17

### Fixed

- **Ink & Paper comes back to life** -- After a lost WebGL context (on a Mac after sleep) or a painting layer that failed to load, the living painting starts again by itself instead of staying a still picture until a reload.
- **Side chats stuck loading** -- A side chat opened together with a switch to its leader no longer stays on "Loading conversation..." forever.
- **Wrapped quotes in the message box** -- A wrapped line of a quote stays inside its quote instead of running under the bar, and nested quotes get a bar for each level.

## 2026-11-16

### Added

- **Typing Effect setting** -- Settings > Appearance > Typing Effect chooses when chat inputs get the typing feel: Off, With Background (only while a scenic background is on, the default) or Always. Without a scenic background the box edge takes the theme's accent and the gold leaf is finer and brighter. The caret's glow now follows the caret when you click, use the arrow keys or scroll, and goes out over a selection.
- **Starring a figure from the image viewer** -- An image an agent showed in the chat, which the Library keeps as a figure, shows its star beside Copy path and Copy image in the image viewer, so it can be starred without opening the Library.
- **Back and Forward in a side pane** -- While a side pane has focus, the browser's Back and Forward keys and the mouse's side buttons step through what that pane showed before, instead of moving the main view.

### Changed

- **Voice input pauses Read aloud** -- Starting voice input pauses a read that is playing or about to play, and it stays paused when dictation ends. No read starts by itself while you dictate, and with Voiceback on, the next reply that arrives is read once dictation ends.

### Fixed

- **Message times that wrap** -- A message time too wide for its space breaks between the day and the time ("Yesterday" / "11:49 PM") instead of inside the time.
- **Status row over a scenic painting** -- With a scenic background, the thread status chip sits on its own slip of paper instead of a full-width sheet, and a waiting worker's preview card gets a sheet of its own.

## 2026-11-15

### Added

- **Videos in the file viewer** -- Tapping a link to a video or audio file plays it in Takode's file viewer, seeking included, instead of offering only a download. On a phone, Save opens the share sheet, so Save Video puts a video in Photos; before, a download in the Home Screen app replaced Takode with iOS's file page and no way back. Pages previewed from file links can play their own videos too.
- **The message that started a thread** -- `takode thread attach` and `takode thread handoff` take any message, however old, and `takode thread new --from <index>` opens a thread with the message that prompted it, so a leader can show the user what started its work.

### Changed

- **Markdown as you type** -- The message box, side chats, comments and answers to questions now show basic Markdown as you type (bold, italic, code, links, headings, quotes, lists and code blocks) while sending exactly the text you typed. Styles never change the width of the text, so nothing moves while you type, and pasted text arrives without its colours or fonts. Quest and session links are highlighted in the text: hover one for its card, or Cmd/Ctrl+click to open it. Settings > Appearance > Message Box switches back to plain text.
- **Sending while images upload** -- A thin ring turns around Send while a send waits for its images to finish uploading.
- **Slack links you send** -- Sending a session a link to a Slack direct message, group DM or thread starts watching it from that moment, even when a worker does the reading. `takode slack list` and `takode slack stop` let a session see and end its watches, and concise reads of a thread are now recorded.

### Fixed

- **Model switches Claude Code refuses** -- Switching a running Claude session to a model its Claude Code can't run, such as Fable 5.2 on an older release, no longer shows as switched while the old model keeps running: the session says why, keeps the new model for its next launch and restarts on the current Claude Code at its first idle moment. An accepted switch takes the model's context window from Claude Code instead of guessing 200K from its name.
- **Messages to a thread that became a quest** -- A message another leader sends to a thread after it became part of a quest shows in the quest, and a quest also shows earlier messages filed under the threads that joined it.
- **Typing glow in a scrolled box** -- The typing glow and what it throws stay on the real caret in a text box that has scrolled or wrapped, instead of showing a second caret a word early.
- **Waiting-to-send notice on a phone** -- The notice above Send no longer lets the draft's text show through it.

## 2026-11-14

### Added

- **Forwarding your messages** -- `takode send --forward <uN>` passes one of your messages on to another session word for word, with its comments and images, instead of the leader retyping it. The feed shows it as a sent message.
- **Ink-wash leader portraits** -- With Ink & Paper on, every leader portrait shows a matching ink-wash painting, each on a wash of its original portrait's colour so leaders stay easy to tell apart.

### Changed

- **Sparks and gold leaf as you type** -- Every typed character throws its own small burst: forge sparks at night, some floating on as glowing red embers, and by day a flake of gold leaf that drifts out and sinks like a falling leaf into the composer's empty strip. They fade before the box's edges and buttons, and the caret's light stays off the letters around it.
- **Side column tabs** -- The side column shows one tab at a time, Chats, Quests and Pages (each with its count) and Topic, with one item open in each tab filling the column, so the column itself never scrolls. While another tab is open, the Chats tab shows a question bell, "N new" or a green dot while a leader is writing.
- **Guided review stops** -- A stop shows more lines above and below separately, the send key moves to the next stop, and the progress rail opens the overview and the wrap-up.
- **Fresher Slack updates** -- Writing a draft or opening a question checks the session's watched Slack conversations (each at most once a minute), so the updates attached to what you send are current. Group DMs are watched like direct messages, concise reads count, and a session watches its 10 most recently read conversations for 3 days after the last read (was 7 days).
- **Fewer cat portraits** -- The Tako and Shmi portrait sets keep 16 cats each instead of 48, one per pose or idea; a leader whose cat was retired gets the closest one kept.

### Fixed

- **Claude models after a restart** -- The New Session model menu keeps the model list Claude Code reported across server restarts, and on a new install Takode asks this machine's Claude Code for it, instead of showing generic names that hid models such as Fable 5.2.
- **Fable 5.2 needs a newer Claude Code** -- The Claude Code Copilot setup offers Fable 5.2 only to Claude Code 2.1.290 or newer, which Copilot requires, and asks you to update older ones.
- **Guided review answers** -- A shared guided review is the same review as the one it came from, so it has one set of answers, sent to the latest sharer's thread from any card, even with another session on screen. A failed send says what happened and keeps the answers.
- **Jumping to a question** -- Jumping to a needs-input question from a notification, phone alert or link shows a loading state until the messages around it arrive, instead of the question card alone or the latest messages, and asks again if the reply is lost.
- **Room for the floating chips** -- Every feed keeps a row of room at its top, so a running turn's chips no longer cover the first line.
- **Typing after dictating** -- Typing on after dictating throws sparks and gold leaf again.
- **Include-comments count** -- The checkbox that adds comments to an answer names the count even for one comment.
- **Backups** -- Backups leave tool caches out and commit every file they list, which had made the weekly restore test fail.

## 2026-11-13

### Added

- **Typing feel** -- With a scenic background on, chat inputs (the message box, side chats, comments and answers to questions) get a forged caret that heats from dark red to white-gold as you type faster, a warm edge on the box, and fireflies at night or plum petals by day drifting out beside the caret, without adding typing latency. In the dark theme, pinyin being composed gets an ink edge so it reads on Chrome's yellow highlight.
- **Landing page** -- Takode has a [landing page](https://mrvplusone.github.io/takode/) with the living Ink & Paper painting and a demo that plays the real app through a day on a sample project. The README's walkthrough now shows a guided review in its review step.

### Fixed

- **Floating status chips** -- A feed at its bottom keeps its last row clear of the floating "Active in" pill and the chips beside it, opening the side column no longer stops a feed following its bottom, and the pill's timer stays on one line.
- **Previewed pages with browser login** -- An HTML page opened from a file link loads its own stylesheets, scripts and images while browser login is on. Changing the password or signing out other devices now also ends preview links.

## 2026-11-12

### Added

- **Ink fireworks for a finished quest** -- In Ink & Paper, a finished quest sets off three ink fireworks that burst in the painting between the message sheets, never across text, and a vermilion seal is pressed onto the completion card where it covers no writing. The celebration plays in the pane that holds the card, a side chat included, and is gone after about four and a half seconds.
- **Answers arrive like ink** -- With a scenic background on, a new answer spreads in from its centre like an ink blot.
- **The Library from the side column** -- The open side column's top row has the same gallery button as the folded rail, opening the Library in one click.
- **New app icon** -- Tako now peeks over an ink mountain under a red sun, and the browser tab gets a simplified mark of his head. In the dark theme the sidebar, login and tab icons switch to a moonlit night version.

### Changed

- **Plain labels** -- Quest details, phase notes, side quests, the thread status chip, topic pages and the Memory page show plain words instead of internal keys and indexes, and Memory badges read in both themes.
- **README** -- The README leads with leaders, quests and memory, and every screenshot is retaken from a demo project in the current UI.

### Fixed

- **Scenic fonts** -- Scenic styles keep the app's fonts: Ink & Paper no longer sets a serif on headings, so answers with Markdown headings match the rest.
- **Cranes behind the pines** -- In Ink & Paper, cranes, the boat and the quest fireworks pass behind the near cliffs and pines instead of showing through their pale parts.
- **Session #0** -- The first session on a fresh install keeps its number instead of showing as #?, and new installs start numbering at 1.
- **Plain previews** -- Live worker cards, sessions' last-message lines and side chat names show links as plain text instead of raw Markdown.
- **Flickering slides** -- A slide or deck whose size depends on its own layout settles on one size instead of flipping between two.
- **Sheets in scenic styles** -- The turn summary heads its message sheet, and a worker's activity keeps its sheet when its leader's messages arrive mid-turn.
- **Your messages in the side chat** -- In the side column, your messages and their times take a deeper tone of the bubble, so they no longer blend into Ink & Paper's or Seaside's paper.
- **Choosing a thread over an open page** -- Choosing a thread while Settings, Questmaster or the Library is open over the chat closes the page, so on a phone the tap no longer seems to do nothing.
- **Session commands inside `takode exec`** -- `quest`, `takode`, `memory` and `stream` run through `takode exec` stop with a clear message that it carries no session identity, instead of failing with "command not found" or a bare 401.
- **Why Work-to-Memory refuses a note** -- When `takode board work-to-memory` refuses the Work note it was given, it names the rule the note breaks (kind, author, phase, occurrence or length) and how to add one that qualifies.

## 2026-11-11

### Added

- **Ink & Paper's sea of clouds and water** -- A sea of clouds now streams through Ink & Paper's valleys, lit silver by the moon at night, over a lake of real water that mirrors the peaks, clouds and sky, with ripples, short glints and a path of sun or moonlight. The pines sway in the same breeze and the boat bobs gently. The painting is glazed in light ochre and blue by day and stays ink at night, and switching sessions keeps the living scene running instead of restarting it.
- **Paper and silk** -- With Ink & Paper on, the interface itself is made of paper and silk, like a painting mounted as a scroll: your messages are painting silk, the composer, menus and cards are mulberry paper, and the top bar, tab bar and banners are mounting silk. The textures are still images that load only while Ink & Paper is on.
- **Slide decks in the Library** -- Reports published with `slides: true` are saved as slide decks, with their own Slides kind, a first-slide thumbnail and one history with the report they came from.
- **PowerPoint decks** -- `takode artifact publish` uploads a `.pptx`, with optional per-slide pictures, from whichever machine the session runs on. The Library keeps it as a slide deck versioned by title, searches its slide text and speaker notes, and shows it slide by slide with notes, full screen and a Download .pptx button.
- **Folded sections** -- `<details>` and `<summary>` render as a folded toggle with Markdown inside, in messages, reports and drafts (`<details open>` starts unfolded). Copy for Slack unfolds a section into a bold title and its text, and Read aloud says only a folded section's title.
- **Underline and Slack's own paste format** -- Drafts can mark underline with `<u>text</u>`. Copy for Slack now writes Slack desktop's own clipboard format, so drafts paste into Slack with underline, links, code, nested lists, quotes and code blocks as written.
- **Work delivered to several repositories** -- `takode board work-to-memory` and delivery recording accept several approved delivery targets, one per repository: each takes its own commits and is verified against its repository, and nothing is recorded unless every repository verifies.
- **Fable 5.2 through Copilot** -- The Claude Code Copilot setup offers Fable 5.2 to Claude sessions when the account's Copilot serves it, and leaves it out with a note when it doesn't.

### Changed

- **Each message on its own sheet** -- With a scenic background, each answer, card and activity group sits on its own sheet of paper instead of one opaque column, so the painting shows between them, and small labels on the painting (times, activity summaries, live lines) get a slip of paper. Message times stay inside the column.
- **Chats always one at a time** -- The side column always opens one chat at a time: opening a chat folds the others, and they share one height. The switch and the limit of three open conversations are gone, and a column saved with several chats open starts with one.
- **Compact Slack updates** -- A repeated Slack update notice carries little more than the new messages: a conversation's title and the thread it was read in appear only in its first notice, and the chip names who wrote.
- **Misheard names in dictation** -- Voice cleanup fixes misheard names using fuller context while keeping the speaker's wording: comment voice input gets its thread's conversation as dictation does, leader threads keep every agent reply in that context, and speech-to-text gets up to 48 key terms, your Settings vocabulary first. Transcription Detail shows the key term list.

### Fixed

- **A message being sent** -- A message still being sent looks as it will once delivered, with the day divider and time labels, so it no longer changes shape or moves when it lands; with a scenic background it is no longer wrapped in a dark oval.
- **Server stalls** -- A `quest list --text` search no longer freezes the server for up to a minute on large quest stores, and leader turns, the session list's refresh and topic saves take far less work, as does memory cleanup with long histories.
- **Faster restarts** -- Startup reads long session histories in linear time, and each session's first save after a restart adds to its history file instead of rewriting all of it, which took seconds for the largest sessions.

## 2026-11-10

### Added

- **Slack updates** -- When an agent reads a Slack thread or a direct-message conversation, the server checks it every 10 minutes with Claude Code's read-only Slack login and attaches new messages to the agent's next input. It never wakes the agent, and it stops watching a conversation a week after the last read. When the login has expired, Takode has Claude Code renew it.
- **Living Ink & Paper** -- Ink & Paper becomes a living ink painting drawn with WebGL: layered peaks with mist and clouds flowing between them, wet ink that slowly flows, a lake that mirrors the peaks, a drifting boat and, every few quiet minutes, cranes flying across. The scene hushes while you type, scroll or a reply arrives, steps down on a slow GPU, shows its still painting without WebGL, and draws a single still frame with reduced motion.
- **Threads in Universal Search** -- Universal Search lists every leader's threads whose name matches above the tab's results, and the threads you dealt with or viewed last when nothing is typed.

### Changed

- **Viewing a thread moves it up** -- A thread on screen in a focused chat for 2 seconds, in the main view or the side column, counts as dealing with it, so the Threads view and Home list it near the top on every device. Side column views also go into the Recently viewed list.
- **Scenic backgrounds stay put** -- No scenic background follows the mouse any more, and with one on, the conversation sits on a paper column so answers read as cleanly as your own messages.
- **New spinner and painted Tako** -- Every spinner is one thin ring, the dot beside live statuses breathes and then holds, disconnected sessions show a hollow ring instead of a plug, and the empty conversation and the no-sessions page show a painting of Tako asleep in place of the old cat art.
- **Fading scroll bars** -- Scroll bars appear while you scroll or hover them and fade shortly after, one at a time, so the side column and a pane inside it never show two side by side.
- **Idle pages stay idle** -- Status glows and pulses breathe three times and then hold, and spinners turn in steps, so a page with running sessions no longer redraws every frame.
- **Closing a side chat** -- Closing the open side chat opens the chat below it, else the one above, so closing chats one by one reads them top to bottom.
- **Status dots for plain threads** -- In the side column, a plain thread shows its status dot, grey when idle, instead of the thread icon.

### Fixed

- **Unread results in quest threads** -- Unread results no longer disappear from quest threads when a leader's idle group gets busy again.
- **Shift-click on a message link** -- Opening a message link in the other column opens the message's thread there, scrolled to the message, instead of the leader's Home, and a plain click on such a link in a side pane opens it in that pane.
- **Slack paste from plain text** -- Copy for Slack's plain text is Markdown, so Slack keeps links and lists when it formats the paste itself.
- **Stalls with many sessions** -- The server no longer rewrites every session's launch instructions on each state change, which with hundreds of sessions stalled requests and chat switches.
- **Landing across a restart** -- A landing gate that passes while the server restarts keeps its result instead of running again.

## 2026-11-09

### Added

- **Scenic backgrounds** -- Settings → Appearance can put a painted landscape behind the conversation: Summer Meadow, Seaside Town or Ink & Paper (off by default). Each style has day and night paintings for the light and dark themes and taller ones for phones, drifting clouds, haze or mist, and a reading veil that keeps text legible. Finishing a quest briefly lifts the veil with a fanfare, and a landing gets a small one; reduced motion keeps the painting still and skips the fanfares.

### Changed

- **Waiting for a pool slot** -- `takode lease run` and `takode exec --pool` print a line every 10 minutes while they wait, with the wait so far, the place in line and who holds the slots, and `takode exec status` shows the same. Starting a pooled command from one that already holds a slot of the same pool warns that it can deadlock, and the work board's alert for a worker stuck waiting for a lease says how long it has waited.

### Fixed

- **Selecting draft and visual titles** -- The titles of draft cards and visuals can be selected and copied.
- **Memory limits on macOS** -- `takode exec --memory-limit` on a Mac counts memory macOS has compressed (the footprint Activity Monitor shows), so a command can no longer grow far past its limit unseen.
- **Runaway visuals** -- A visual that eats memory is stopped and reported as crashed even when its page settles between two memory checks, instead of coming back fine.
- **Keychain dialogs on a Mac** -- The headless Chrome that draws visuals no longer touches the Mac keychain, so it can't pop up "Keychain Not Found" dialogs.
- **Artifacts beside their side chat** -- Opening an artifact's side chat keeps the artifact's own width, so a slide deck keeps its 16:9 stage; when the window is too narrow for both, the chat opens over the artifact's right side, and on a phone it still sits under it.
- **Steady slides** -- A slide whose notes about fill the column no longer flickers, a slide too tall for the stage always settles on the same zoom, and code blocks on a slide show whole.

## 2026-11-08

### Added

- **Shared compute budgets** -- A lease pool can be shared by many commands of one session, such as a worker's sub-agents. `takode exec --pool <name>` and `takode lease run <pool> -- <command>` hold a slot only while their command runs, wait in line quietly when the pool is full and free the slot when the command ends; without `--host`, `takode exec --pool` runs on whichever machine with that pool frees a slot first.
- **Timers that check before waking** -- A recurring timer created with `--check '<command>'` runs the command on the session's machine (or `--host`) at each tick and wakes the session only when it succeeds, which ends the timer. Every `--wake-every` failed checks (10 by default) it also wakes the session with the latest result, so a wrong check can't keep it asleep. Creating one runs the check once and refuses a check that can't run; the waiting list and Active Timers page show each check's latest result.
- **Stopped sub-agents** -- When a Claude session's process ends (a node update, an idle stop, the memory guard or a crash), the session is told which background sub-agents and commands stopped with it so it can resume them. The notice starts the session again, survives a server restart and shows as a collapsed chip; a session someone stopped on purpose stays stopped and is told when it next starts.

### Changed

- **Notify Me at a glance** -- While Notify Me is on or a reminder is set, the Notify button is a tinted pill with a filled target and a label, instead of looking the same as off.
- **Fewer node restarts** -- Restart Server restarts this machine's `takode node`, which ends its sessions' processes and their sub-agents, only when the code that node loaded changed, a few percent of commits. Nodes on other machines still follow every new build.

## 2026-11-06

### Added

- **Backups** -- The server backs up its data about once an hour: quests, memory with its full Git history, settings without secrets, to-dos, the Library, your instructions and skills, and the session list. Choose a private Git repository and/or a copy on one of your registered machines in Settings → Backups or with `takode backup`. Nothing is force-pushed, a weekly restore test checks the latest backup, repeated failures alert your phone, and `takode backup restore` rebuilds a `.companion` folder without a server.
- **Memory limits for remote commands** -- `takode exec --memory-limit 64G` kills the command and everything it started once together they use more memory than that, and its outcome says so. A node that can't enforce the limit refuses the option rather than running uncapped.
- **Other leaders' messages** -- In a leader's conversation, a message from another leader shows as a muted collapsed line with the sender's portrait, name and first line, opening to the full text on click, so your own messages stand out.

### Changed

- **Side column groups** -- The side column groups what you put in it by kind, above the followed topic page: chats, quest pages and other pages (artifacts, Homes, pinned topic pages) each fold on their own, and opening something unfolds only its group. Chats fold from a fixed Chats button in the top row; folded, a bar names each chat with its status dot, asking and unread first, after the bell and unread count. Pages get slim bars naming their kind while open and their title while folded.
- **One file per quest** -- Questmaster keeps each quest in its own file, so a quest change no longer rewrites the whole store, which took over a second on large stores. The server moves an existing store at startup after a verified backup and refuses quest changes until a failed move succeeds on a later start. Questmaster's local backup snapshots keep each quest version once and share the rest.
- **`takode exec` waits for long commands** -- `takode exec` always waits for its command, like a local command, and no longer fails after about two minutes. The command stops with its caller (an interrupt, a tool timeout, or nobody asking about it for five minutes). `--background` is retired, so finished remote commands no longer wake sessions for nothing, and Claude's Bash calls can ask for timeouts of up to a day.

### Fixed

- **Pasting into the composer** -- Pasted text goes into the composer even when the browser's own paste stops short. With the input trace on, recordings are saved to the server automatically (`takode input-trace` lists them) rather than only when you report a glitch.
- **Long sleeps** -- A Claude session's own long `sleep` is refused by a hook instead of interrupting its turn, so running sub-agents keep going, and sub-agents' sleeps are left alone.
- **Slack lists from drafts** -- Draft lines written with `•` bullets show as a list, and Copy pastes them into Slack as a real list.
- **Memory guard under Slurm** -- The memory guard reads cgroup v1 memory limits such as a Slurm job's, so it acts before the job's own out-of-memory killer.
- **Disconnected label** -- A Claude session relaunched while you watch no longer keeps a Disconnected label while it works.
- **Topic page intros** -- A topic page's intro renders as Markdown with working links, and Update no longer stays lit after an update; while a page is open, its waiting events reach the Scribe within three minutes.
- **Home and artifact chat drafts** -- Unsent text in a leader's Home box or an artifact's chat survives reconnects, such as switching apps on an iPhone.
- **Worker reports** -- Reports a worker sends with `takode worker-stream` from a turn started by a timer or a finished command reach its quest instead of being refused.
- **Board rows** -- `takode board set` refuses an archived, unknown or unherded worker, and a wait on an unknown or archived session, before changing anything.
- **Freezes with large data** -- Saving a very large session no longer blocks the server for hundreds of milliseconds after tool results or during long Codex turns, a quest store whose notes link many quests no longer blocks it for over a minute, and the memory catalog given to new sessions is kept ready instead of being scanned under a time limit that a busy server could miss.

## 2026-11-05

### Added

- **Reports in the side panel** -- On wide screens, the expand button on a report, draft or visual opens it in the resizable panel that slides in from the right, like images and files, so you choose its line length. Phones keep the full-window view, and slide decks keep their own full screen.
- **To-do category order** -- To-do categories keep the order you arrange (drag a header's handle, or Move up and down in its menu on touch), and a category whose to-dos are all Done can be archived.
- **New, deleted and renamed files** -- Guided reviews and diffs label files a change added, deleted or renamed.

### Changed

- **Voiceback reads questions** -- Voiceback also reads every new question: its explanation, then the question and its suggested answers. It is now a mode of the device rather than of one session: it follows the session on screen and comes back on after a reload.

### Fixed

- **Restarts with nodes** -- After Restart Server, a node on an older build is updated before its sessions are taken over, so they no longer load their history twice. Busy sessions on nodes updated right away are interrupted and continued, as sessions without a node are, and a session running outdated instructions restarts at its first idle moment instead of being cut off mid-turn.
- **Codex resume freezes** -- Resuming a long Codex session no longer freezes the server for 15 to 40 seconds, long enough to show it as unreachable.
- **Comments stay in their thread** -- Unsent comments you start in one of a leader's threads stay with that thread instead of following you to others and being sent there.
- **Plain thread status chips** -- A plain thread shows its Ready or Waiting chip in its own feed, however old it is.
- **Answers resent after a reminder** -- An answer a leader resends to its thread after a routing reminder stays visible there instead of folding into the activity.
- **Scribes of archived leaders** -- Archiving a leader archives its Scribe too, and no new Scribe starts for an archived leader.
- **Completing published work** -- Final completion accepts a change delivered to an approved published branch, instead of needing the leader's override.
- **Slack links with code labels** -- Copy for Slack keeps a link whose label is inline code as a link.

## 2026-11-04

### Added

- **Voiceback** -- A composer toggle reads each new final message aloud as it arrives: a leader's answers and reports, or the message another session's turn ends on. Arrivals play one after another, a leader's result read to its end is marked read, and the screen stays awake while it is on. Pausing other input sources moves to Session Info, and the paused banner gains Resume.
- **Drafts read aloud** -- Read aloud reads drafts in full after a short introduction, from the whole message or from a speaker in each draft card's header.
- **Download** -- The file viewer's Download saves a file's original bytes, from remote hosts too, with the PDF, image and web page exports beside it for Markdown files; a file link's menu offers Download for files that open outside the viewer. Report, slide deck, draft and visual cards list Download (their Markdown as written) beside Export, and the Library gives reports, tables and figures the same menu.
- **A chat in both views** -- Clicking move-to-side or Open in the main view while holding the Open in the Other Column key (Shift by default, in Settings → Keyboard) keeps the chat in both views, so it can be scrolled to two places at once.

### Changed

- **Message times on the tag line** -- A message's time shares a line with the answer tag, and your own messages' times sit beside the bubble.
- **Slide deck controls** -- A deck's controls are one centered group under the slide, in the card and in full screen alike. Play reads the deck aloud right in the card, a click on a slide turns to the next one and a right-click to the previous one (a tap on the left third on touch screens), and Space pauses and resumes the reading.
- **Guided review walkthrough** -- The walkthrough shows the code on the left and the explanation on the right, next to Back and Next.
- **Sending while images upload** -- Send pressed while an attached image is still uploading waits and sends once every image is ready, instead of being refused.
- **Keep-alive and keep-awake per machine** -- Each machine enforces Max Keep-Alive on its own sessions, with a per-machine override under Settings → Hosts, and each Mac keeps itself awake while its own sessions are mid-turn, switchable per machine.
- **Copy on draft cards** -- A draft card's copy button is called Copy, since drafts aren't only for Slack.

### Fixed

- **Notify Me after reading** -- Reading a tracked thread's answer acknowledges its Notify Me result, so Next no longer takes you back to it.

## 2026-11-03

### Added

- **Glossary** -- "Takode at a glance" explains Takode's terms for people coming from Claude Code or the Codex app, with a diagram of how leaders, quests, workers and the Scribe fit together. A Glossary link beside the sidebar's build label opens it and is highlighted until you first open it.
- **Attention cues** -- When a new question arrives its bell rings, and when new answers arrive their unread count pops, in the side column, the Threads view and the top bar.
- **Right-click menus everywhere** -- To-do rows open Takode's menu on right-click or long-press (status, due date, add below, move, copy, archive), and category headers get their own. Home rows, Questmaster and board rows, quest links in messages and topic pages, Library and topic artifact cards and side column headers also open Takode's menus instead of the browser's.
- **Integration tracks** -- A leader can declare a track (`takode track add`), an integration branch for a parallel line of work. `takode spawn --track` starts workers from it and makes it their landing target, and `takode track list` shows each track's workers and how far it is behind the branch it follows.
- **Sharing a worker's draft** -- `takode artifact share` posts a worker's Library draft into a leader's thread as the same draft card, with its versions, and makes the thread unread.

### Changed

- **Message times at the start** -- A message's time sits at its start instead of its lower-right corner: in the left margin where there's room, otherwise on a small line just above it. In a quick run of messages, times within three minutes of the first are left out.
- **One title per thread** -- Each thread shows one title, its quest's or its own name, followed in the strip, side title bars, Home rows and the Threads view by its news line, marked as an update. Round titles leave thread lists.
- **A news line for every result** -- The Scribe rewrites a thread's news line for every new answer, report or finished quest, saying what the newest result is about.
- **Threads view rows** -- Rows lead with the leader's portrait, ringed in the thread's status colour, with the update starting at the row's left edge, and hovering a row shows a hover card.
- **Home's Next chip** -- A leader's Home shows its Next chip at the lower right, as a conversation does.
- **Reporting input glitches** -- Input glitches are reported from Settings → Diagnostics or the shortcut; the sidebar button is gone.
- **Wider side column** -- The side column can widen until the main view reaches its minimum width.
- **Host offline alerts** -- A host going offline alerts only for sessions it actually stalls (mid-turn or with queued input), and the back-online event stays quiet when none of them needs resuming.

### Fixed

- **Leader answers with tool calls** -- A Claude leader's answer followed by a tool call in the same response counts as the answer instead of folding away, and a leader is reminded when it leaves a draft, image, table, visual or long result as commentary.
- **Board ownership** -- `takode board set` refuses a quest another active leader runs unless given `--take-over`, and removing such a quest leaves no trace in the leader's threads or Next.
- **Slash commands in threads** -- A slash command sent in a thread stays in that thread.
- **Slack syntax in drafts** -- Draft cards turn Slack's `<url|name>` links into real links, so Copy pastes working links, and warn about `<@U…>` mentions, which paste as plain text.
- **Thread counts** -- A leader's sidebar row counts threads as its status row does, and a Notify Me result isn't counted as unread in the Threads view.
- **Side pane on the main view's thread** -- A side pane showing the same thread as the main view reads and marks its own unread answers.
- **Closing the open chat** -- With chats one at a time, closing the open chat opens another.
- **Takeovers after a restart** -- A session whose process ended while the restarted server was taking it over starts afresh, instead of looking connected while its messages go nowhere, and a Claude turn that gets no output at all restarts its backend.

## 2026-11-02

### Added

- **Input trace** -- Settings gains a Diagnostics section. Its input trace, off by default, keeps the last hour of input activity in the browser (never the characters typed), and Report input glitch, a sidebar button while it records, in Settings or on a shortcut, sends it to the server log for diagnosis.
- **One chat at a time** -- The side column has a one-at-a-time mode for chats: opening one folds the others and it takes their shared height, while the column scrolls as before.
- **Quest chips in side conversations** -- A quest's side conversation shows its quest chips and the side-quest mark, as the main view does.
- **Tooltips on every button** -- Takode draws button tooltips itself, and every icon button has one.
- **Cleaning up worktree registrations** -- `takode worktree unregister` drops a registration without touching files, `takode worktree list` marks checkouts that no longer exist, and archive cleanup drops temporary registrations whose checkout is gone instead of reporting them blocked.

### Changed

- **Unread bars** -- Each unread answer gets a short blue bar beside its first line, in the left margin, so nothing shifts when it appears or goes. Once the answer is read the bar stretches briefly and turns grey, staying until the chat loses focus.
- **News on topic pages** -- Each open quest on a topic page shows its news line, and Home's By topic view shows every running, unread or asking thread of a topic, not only three.
- **Needs attention by thread** -- The attention list, its Next order and its counts go by thread rather than by Library topic.
- **Faster Home** -- Returning to a leader's Home shows its news lines and workers' latest steps at once.

### Fixed

- **First paste on a Mac** -- The first Cmd+V with nothing focused pastes into the composer instead of only focusing it.
- **Artifact side chats** -- An artifact's side chat shows the leader's answer as it arrives instead of staying on "Sending...".
- **Comment chips in side panes** -- A comment chip in a side pane opens the comment there, and an open comment holds back only its own composer's Send.
- **Answers in joined threads** -- A thread joined onto a quest shows all its answers, so they can be read and its "N new" clears.
- **Duplicate leader answers** -- Reminders to answer wait until a Claude leader is idle and are checked again before sending, so a leader no longer answers the same request twice.

## 2026-11-01

### Added

- **One side column for every leader** -- What you put in the side column stays when the main view switches to another leader or to a worker's session; each pane names its leader with its portrait and keeps working over that leader's connection. The leaders' separate columns merge on first load. A leader's Home can open in the column as a switcher: a click in it opens the thread in the main view and the Home stays.
- **At most three open side conversations** -- Opening a fourth conversation in the side column folds the one used least recently, which stops loading its live messages until you unfold it, where it catches up at the same place. Pages, artifacts and quest details don't count. A new thread starts at the height you last gave a side conversation, and the arrow beside New thread shows the portrait of the leader a plain New thread goes to.
- **Searching your own messages** -- Typing in Universal Search's Recent tab searches every message you wrote, in every session, archived ones included. The Messages tab becomes Assistant: one leader's replies and events, starting on the leader you are viewing.
- **A side chat about an artifact** -- In the Library, an artifact pane in the side column or an artifact's own window, a leader's artifact has a button that opens a chat with that leader about it, and commenting on its text opens the chat too. It sits beside the artifact on wide screens and under it otherwise, the leader is told which artifact and version it is about, and reopening the artifact shows the same thread.
- **Starring from the feed** -- Reports, slide decks, drafts, visuals and guided reviews in a conversation have Star or Unstar in their More menu, the same star as the Library's, kept in step on every device.
- **Scribe context limit** -- Scribes keep running instead of being replaced after a day, and Settings → Sessions → Topics and Scribes sets how much context a Scribe keeps before compacting (256K tokens by default). A change restarts running Scribes so it applies at once, and Session Info measures a Claude Scribe against its limit.
- **Lean 4 and Rocq highlighting** -- Fenced `lean`/`lean4` and `rocq`/`coq` code blocks and `.lean`/`.v` files are highlighted.
- **Memory guard on hosts** -- On Linux machines, `takode node` watches memory every 2 seconds and, at 90% of the machine's or container's limit, stops the largest process tree its sessions started and tells that session why, so a runaway job can't take down Takode itself. Each machine also gets a Note for agents setting, added to the instructions of every session that runs there.
- **Checkouts on other machines** -- `takode worktree register --host <machine>` records a checkout that lives on another machine, such as one made with `takode exec --host`; its checks and its removal at archive run on that machine, and nothing is removed while the machine is offline.

### Changed

- **Home lists each thread once** -- A leader's Home lists its threads like the sessions panel's Threads view: questions pinned on top, then by when you last dealt with each thread, with All, Needs you, New and Running filters and a By topic view of the same list. Rows use Home's width for the thread's news line, the question it asks, a running quest's worker and latest step, or a finished quest's commits, and Home widens with the main view.
- **Threads view by your last interaction** -- The sessions panel's Threads view lists threads by when you last wrote in them or read or dismissed their results and questions, with questions pinned on top; an unread result no longer moves a row. Rows drop the quest number so titles get the room (hover shows it), and right-click or long-press opens Takode's menus: rename and archive on leader rows, and open, open in the side column, open quest or worker, mark read or unread, remind me later and copy link on thread rows. New with a leader opens its Home ready to type.
- **Status row** -- The status row's groups run Home · Idle · In progress · Unread · Needs you, the urgent ones nearest the bell, and on desktop the row is slimmer. When the thread on screen changes group, a floating tab naming it glides from the old group to the new one. A second press on an open group closes its list. Cancelled quests are left out of the row and the Threads view.
- **One quest chip** -- An unfinished quest's chips in its feed fold into its phase chip at the top right, on desktop and phones alike: one tap opens the Journey with the worker, reviewer, commits, changes and waits under it. The feed keeps room above its first message so the chip never covers it.
- **The Scribe names new threads** -- A new thread reaches the leader's Scribe at once, which names it before or right after the leader's first answer. Whether a thread continues an earlier conversation is asked only once it settles, a thread whose request went to a quest joins only that quest, and the Scribe can undo a wrong join of its own.
- **Short thread addresses** -- Threads get short numbers like quests (t-1, t-2, ...), which leaders use to route answers, questions and handoffs.
- **Folded leader turns** -- In a leader thread that is not Ready, the latest turn folds the activity before its newest final message (an answer, a result, a question, a report or the quest's completion card) and keeps what came after it open.
- **New markers** -- When unread answers are scattered among read ones (after the Scribe joins a thread onto an older conversation), each gets its own small New tag, and the unread pill steps through them. A reply that arrives while you are watching the chat gets no New marker.
- **Scrolling a chat focuses it** -- A wheel, trackpad or touch scroll inside a chat focuses it, in the main view and side panes alike, as a click does.
- **Reopened quests by their newest round** -- Thread rows, quest strips and side column titles name a reopened quest by its newest round, with the quest number and title second.
- **Code around a guided review stop** -- The code around each stop is read from git when the stop is viewed, with Show more adding 20 lines at a time; when it can't be read, the stop says so with Retry.
- **Every transcript enhanced** -- With transcript enhancement on, every voice transcript goes through it, however short and with or without conversation context.
- **Hosts follow the coordinator's build** -- `takode node` updates itself to the coordinator's build by default; start it with `--no-auto-update` to opt out.
- **Even Home rows** -- Home's rows are three lines high: the title, a one-line news line whose full text unfolds on hover or long-press, and the status.

### Fixed

- **Thread names everywhere** -- Started-from links, Recent rows, search results and answer alerts name a thread, or the conversation it joined, instead of showing its internal address.
- **Merging keeps your place** -- When the thread on screen is handed to a quest or joined onto an earlier thread, the view switches to that conversation at the same messages, still following a reply that is streaming in.
- **Results read in side panes** -- A focused side pane reads its thread's finished-quest results, so its "N new" no longer stays lit.
- **Scrolling over code blocks** -- A code block that shows all its lines passes the wheel on to the page, and a capped one scrolls until its edge and then lets the page scroll.
- **Report bars in quest threads** -- A report's pinned collapse bar sits flush with the top of a quest thread's feed.
- **Handed-off messages** -- A message moved into a quest names the quest once, not in both its label and its Continued in row.
- **Leader activity groups** -- A leader's note sent with its first command no longer splits one run of commands into two groups.
- **Voice edits in comments** -- A voice edit in a comment editor shows the composer's preview with the changed words highlighted, Undo and Accept.
- **iPhone voice level meter** -- The level meter no longer stays flat for whole recordings on iPhones.
- **Completing landed work** -- Final Memory recognizes commits the landing queue already landed after rebasing them, instead of refusing until the worker resets its checkout.
- **Stopping remote commands** -- `takode exec kill` also stops processes that left the command's process group, such as `timeout` pipelines, and a worker disconnected while its command runs is no longer flagged as stalled.
- **HTML files on remote hosts** -- HTML file links from a session on a remote host open, with the page and its assets read through that host.
- **Visuals in the dark theme** -- Sessions outside the Takode repo now get the visual-blocks skill, so their visuals no longer use fixed light colours that glare on the dark theme, and `takode visual preview` flags light boxes and low-contrast text.
- **Replies in side panes** -- A reply that begins with thinking keeps its place in a side pane instead of jumping to the end of the feed, and a side pane's refreshes send the newest messages once you are back at them.

## 2026-10-31

### Added

- **Threads by status** -- A leader's threads are now the one place to see what needs you. A status row under the top bar groups every thread of the leader, quest threads and its other threads alike, as Needs you, Unread, In progress and Idle: a thread is In progress only while work goes on in it, and a running thread with an unread result shows under both. The Board button returns to the top bar.
- **Home** -- A leader opens on Home instead of its Main conversation: its threads, each with a line of news written by the leader's Scribe (or, until it writes one, the latest summary an agent wrote), a line counting what changed since you last looked, and a message box that starts a new thread. Main's own messages are read in the leader log.
- **Threads view in the sessions panel** -- A Threads view replaces the Topics view: every leader's threads in one list with their leader's portrait, a line of news and amber, blue and green counts, then the leaders and other sessions in folding groups. When the panel is narrow, the view switch becomes a dropdown.
- **Threads joined by the Scribe** -- The Scribe joins a new thread onto the earlier conversation it plainly continues. Its messages then read there after a marker naming the earlier conversation, with Undo, and its address opens that conversation.
- **Leaders open threads** -- A leader can open a thread of its own for a proposal or question that belongs to no quest or thread yet, so it shows by name under Needs you.
- **Side chats with another leader** -- A chooser beside New thread in the side column starts a thread with any leader, which that leader answers and files.
- **Running commands on any machine** -- `takode exec --host <machine> -- <command>` lets sessions run a command on a registered host or the coordinator's machine, in the user's own login shell, with its output and exit code. Long commands run in the background and tell their session when they end; Settings → Hosts can turn it off per machine.
- **One focused chat** -- Among the main view and side panes one chat is focused: typing goes to its composer, a click focuses a chat, and an answer arriving in a chat that isn't focused stays unread until you look at it. A thin line marks the focused chat while side panes share the screen.
- **Code around a guided review stop** -- Each stop's code shows the code around its lines, dimmed.

### Changed

- **Topics become tags** -- Topic conversations, the breadcrumb, the Overview menu, the side column's overview and Recent list and the sessions panel's Topics view are retired. Topics stay for browsing: topic pages open beside a conversation and from Home's By topic view.
- **Every leader has topics** -- Library topics can no longer be turned off, and the older tab row, tab closing and Main/All toggle go with that mode.
- **Thread strips and quest chips** -- A thread's strip holds its name, Notify Me and, on desktop, a button that moves the thread to the side column. A quest's phase, worker, reviewer, waits and commits float as chips at the top of its feed. Threads don't close; Home in the status row is the way back.
- **Side chats are threads** -- Side chats are called threads throughout. When the leader hands a thread's request to a quest, the thread becomes the quest's thread, and its pane turns into the quest's conversation in place. A link clicked in a side pane opens in that pane, and the open-in-side click opens it in the main view.
- **A scrolling side column** -- Every section of the side column folds on its own, any number can be open, the column scrolls, and dragging an open section's bottom edge sets its height. A strip beside each section's content scrolls the whole column.
- **Status colours** -- Every thread status mark uses its group's colour and no other: amber needs you, blue unread, green in progress, grey idle. A side row's question shows the amber bell, and its quest number is a quest link.
- **Questions and answers stay out of Main** -- Leaders ask and answer in the thread a matter belongs to, or a new thread, instead of Main, which is now only the leader's log.
- **Replying reads earlier answers** -- Sending a message or answering a question in a leader's thread marks the thread's earlier unread answers and results as read.
- **Read aloud starts sooner** -- Read aloud starts playing as soon as the first sentences are spoken instead of waiting for the whole message.
- **Faster restarts** -- Session history files load about four times faster when the server starts.
- **Remind me later in hours** -- Remind me later's custom amount starts in hours and remembers the unit you last chose, on every device.
- **Composer on phones** -- The collapsed composer sits a little higher above a phone's bottom edge.

### Fixed

- **Crash from full browser storage** -- A full browser storage no longer crashes the app on every load, and the crash screen has a button that resets this browser's saved Takode state.
- **Remembered folds** -- Every collapsible section remembers whether it is folded, including the archive, Scheduled Runs and Memory folders, without one tab overwriting another's choice.
- **Holding still while scrolled up** -- Sending a message or saving a comment while scrolled up keeps the view exactly where it was.
- **Merging threads in place** -- A thread handed to a quest or joined onto another conversation turns into it in place, without a loading page.
- **Side panes** -- Messages in a side pane show the same Side quest and Continued in rows as in the main view, a new thread's page names its leader, and answer state stays current after a refresh.
- **Turns cut off by a restart** -- Sessions whose turn was cut off by Restart Server continue it, instead of stopping until their next message.
- **Workers waiting on a landing** -- A quest waiting in the landing queue no longer keeps its worker from claiming the next quest.
- **Quests without a checkout** -- A quest that changed no code completes for a worker that works outside a git checkout.
- **Underscores in titles** -- Titles and summaries keep the underscores in identifiers such as `EVAL_SETS_1031`.
- **Reminder times on a strip** -- A Notify Me reminder's time stays on one line on a thread's strip.

## 2026-10-30

### Added

- **Slide decks** -- A report whose Markdown opens with `slides: true` shows one slide at a time, with a slide list, swipes, a full-screen Present and a PDF export with one page per slide. A `Notes:` line starts a slide's speaker notes, Play reads them aloud while it turns the slides, and a comment can be made on a whole slide.
- **Artifacts in their own window** -- Cmd-click (Ctrl-click off Mac) on an artifact link or gallery card, or Open in new window in a card's menu, opens the artifact in a window of its own that keeps up with new versions.
- **Leader overview** -- The side column opens with the leader's overview, what needs you and what runs now across its topics, and the top bar's Working on picker becomes an Overview menu with the same lists, one line per row, ordered by the leader's Scribe.
- **Topics view in the sessions panel** -- A third view beside Spaces and Recent lists every leader's topics and side chats, each with its leader's portrait and counts of questions, new results and running quests; hovering a row lists them.
- **Resizable secondary view** -- The view holding Artifacts, Questmaster, Settings and Memory has a draggable edge, and its width is kept as a share of the window.
- **Report visuals** -- The visual kit adds a colour per actor, dashed zones and captions. Table buttons show on hover, and full-screen reports with four or more sections list them at the top.

### Changed

- **The Scribe as background support** -- Topic pages drop the Now list and its tick buttons. Each leader's Scribe instead keeps one to three lines of where the topic stands at the top of the page, rewritten on every update; a quest log lists the topic's finished quests with their wrap-ups; and the Scribe can tell its leader about loose ends. Each page opens with a sentence saying what belongs in it, and the Scribe checks new filings and redraws topic edges with one Undo.
- **Pictures on topic pages** -- A topic page shows when each picture was redrawn and says when the pictures are newer than its text, and the Scribe brings the text up to date.
- **Topic conversations** -- Interleaved progress of quests running in parallel folds into one Progress card, and a request sits under the strip of the quest it continued in, also when that quest is under another topic.
- **Tabs stay open** -- Leaders on the breadcrumb no longer close tabs. The breadcrumb's "Not in a topic" lists every quest of the leader that has no topic, and right-click or long-press on the Next chip opens the conversation's attention list.
- **Session hover cards** -- Active quest rows in a session's hover card open that quest's thread.

### Fixed

- **Leaving a quest** -- The × on a quest's breadcrumb band goes to its topic's conversation, and a leader left on a topic's conversation reopens there.
- **Open in the side column** -- The open-in-side click never opens a new browser window. It opens in the side column what a plain click opens, including a quest's details and another session's conversation, and scrolling a side feed no longer moves the main chat.
- **Comments with a side chat open** -- Comments, reply quotes and edits go to the message box of the conversation they were made in, which also takes the focus.
- **Side chats after a reconnect** -- A side chat catches up with the replies written while the phone was locked, and a request handed off from it shows where it continues.
- **User Checkpoints are not running** -- A quest waiting at a User Checkpoint counts as a question, not as running.
- **Pasted images and browser storage** -- Pasted screenshots no longer fill the browser's storage and crash the app.

## 2026-10-29

### Added

- **Breadcrumb and side column** -- Leaders with topics navigate by a breadcrumb under the top bar, on desktop and phones alike: its first part picks the place (Main, all threads, a topic, quests under no topic), its second the quest or thread. Beside the conversation, a side column (a sheet on phones) stacks the topic page with side chats, other conversations, topic pages and Library artifacts. Shift-click opens a link there (another modifier can be chosen in Settings → Keyboard), and Ask in side chat starts a side chat about a selected passage. Side chats replace the Threads menu, and their drafts sync between devices.
- **Topics for every leader** -- Library topics and Scribes are on for every leader by default, with a Settings switch to turn them off. Topics are kept broad and few: the Scribe checks each new topic and merges the quietest ones once a leader has more than about 15.
- **Titles on pinned report bars** -- Deep in a long expanded report, the pinned Show less bar names the report.

### Changed

- **Main names each request's quest** -- In Main, a strip naming the topic, quest and status sits above each request that moved into a quest and sticks while that part is read.
- **Where conversations open** -- A conversation returns to where you left it only if it is one of the last three places you left or you left it within 30 minutes. Otherwise it opens at its latest messages, with a pill counting the unread answers above.
- **Next chip on desktop** -- The Next chip sits at the feed's lower right, as on phones, and the top bar's navigation keeps its place whatever the session name's length.

### Fixed

- **Rejected messages** -- A message the server can't accept says so, with Retry and Edit, instead of staying at "Sending..."; a thread whose first message never arrived can be removed; and the Scribe's filings show at once.
- **Continued in after a handoff** -- A request handed off to a quest shows where it continues, as one filed from it does.
- **Quest link icons** -- A quest link's thread icon always jumps to the thread, and previews open next to their link.

## 2026-10-28

### Added

- **Folding the desktop sessions panel** -- A lock button beside "Search everything" unlocks the desktop sessions panel. Unlocked, it folds up to its top row in the top bar's line, so the conversation gets the full width, and drops down over the chat when the mouse rests on that row. A tap toggles it on a touch screen.
- **Exporting reports** -- A report card's More menu holds Open in Library, Copy Markdown and Export as Markdown, PDF, image or web page; PDFs and images are drawn by the server from a clean light page of the report. Drafts and visuals keep their Library link, source and exports in the same menu.
- **Copied drafts** -- Copy for Slack dims the button of each part already copied, on every device and after reloads, and a new version keeps that mark only for parts that did not change.
- **Threads** -- A leader with Library topics gets a Threads menu next to Topics. New thread starts a lightweight conversation with the leader that is not a topic, and Ask in new thread on selected text starts one with the passage attached. Reading a thread's last answer settles it, and the leader's Scribe files a settled thread under an existing topic where it plainly belongs. Recent lists every thread you have read, newest first, with a search box; Working on still lists only quests.
- **More to say on a reply card** -- A needs-input reply card has an Additional comments box for anything beyond the answers to its questions.

### Changed

- **One amber signal per place** -- On a desktop leader's top bar, Topics and Working on no longer carry a bell: the Next chip carries this conversation's next question or unread result, and the attention count carries every session's. The Next chip sits right after Topics.
- **Leader tabs in the top bar on desktop** -- A desktop leader with topics on has no separate tab row: Main, All and Topics sit in the top bar after the session name, and the Next chip and a Working on menu (which now also opens the work board) sit before the attention bell. The model and access line moves to the session name's tooltip.
- **One-line quest strip** -- A leader's quest strip shows the topic, quest and title, the Notify Me icon, the phase pill and the close button on one line. Worker, reviewer and commits move into the phase pill's card, where a quest's recorded commits and its worker's uncommitted changes are separate chips that open their part of the diff. Notify Me also sits beside Open Thread in the quest preview and quest view, and the quest view counts memory commits apart.

### Fixed

- **Opening unread results** -- Next and the attention lists open a topic's first unread answer, and a Notify Me result opens at the answer it reports, never at the commentary around it. The Topics tab's bell lights only for what its list marks.
- **Quest strips in topic conversations** -- A topic conversation shows a quest's strip only above a turn with a final message (your message, an answer, a report or a question); a run of working steps from another quest gets a small quest label instead.
- **Top-bar navigation after switching leaders** -- Desktop leaders' top-bar controls no longer show twice after switching to another leader and back.
- **Threads by name** -- Ask in new thread delivers its first message. Threads show their name, not an internal key, in the attention list, phone alerts, the search scope and message labels, and open the thread. The Next chip counts unread answers in threads and topic conversations, and a question asked in a thread no longer opens a tab.
- **Selection menus across chats** -- A text selection menu left open no longer stays over the next chat after switching chats with a shortcut or a notification.
- **Search arrow keys** -- Arrow keys in search step from the row shown as selected while new results are still arriving.
- **First visual after a restart** -- The server's Chrome starting up no longer counts against a visual's render time limit.

## 2026-10-27

### Added

- **Posts with replies** -- A drafted Slack post and its thread replies show as one card, each part with its own Copy for Slack plus Copy all. A part can attach files, shown under it with Copy image. A revision can repeat only the parts it changes, and the card marks parts that are new or edited and lists removed ones.
- **Where a draft goes** -- A draft can name the Slack channel, thread or pull request it is for; the card shows a "Post in ..." link that opens it, kept across revisions.
- **Reading full screen** -- Report, post and visual cards open full screen over the whole window, with the same controls, and comments made there highlight in the feed too.
- **Type anywhere to write** -- On desktop, typing or pasting with nothing else focused opens the composer with that text, and Enter opens it empty; Escape collapses it and keeps the draft. A switch in Settings → Keyboard turns it off. Switching sessions no longer opens the composer by itself.
- **Urgent answers** -- A leader can mark an answer urgent. It gets its own section in the attention list right after the questions, turns the attention pill red, always sounds and sends an "Urgent result" phone alert while unread, with its own phone alert switch.
- **Searching topics** -- A search box in the Topics list and the topic panel filters a leader's topics by name and latest update.

### Changed

- **Message times with their day** -- Message times say how old they are ("Yesterday 2:13 PM", "Mon 2:13 PM", "Oct 19, 2:13 PM") and roll over at midnight. While you scroll an older stretch, a small pill names its day and how long ago it was, then fades.
- **Shorter composer** -- The collapsed composer is about a quarter shorter.
- **Topics have their own thread** -- Messages written in a topic conversation go to the topic's own thread, where the leader answers them or moves them to a quest, as with quest threads. Answers, unread, reminders and reports work there too, and the topic's messages seen elsewhere are labelled with its name.
- **Quest link previews** -- Hovering a quest link's text opens the full quest preview; hovering the thread icon shows only the title, so clicking the icon always jumps to the thread.
- **Desktop feed controls** -- The feed's navigation buttons fade after scrolling stops, and a desktop leader's Next chip sits right after the thread tabs instead of over the text.

### Fixed

- **Repeated draft versions** -- When a leader sends the newest version of a draft again, earlier copies collapse like older versions. The Library link moves into the draft's own card header.
- **Tab spinners** -- Only one tab spins for a leader's writing, and none for writing already on screen.
- **Quest strips mid-turn** -- A topic conversation starts a quest's strip wherever the conversation moves to that quest, also inside a turn.
- **Controls under pinned strips** -- The feed's top controls and a report's collapse bar sit below a pinned quest strip instead of behind it, without an empty band above the strip.
- **Image viewer in background chats** -- A chat kept loaded in the background no longer leaves its full-screen image viewer over the next chat, and its thumbnails still open.
- **Mistyped topic names** -- A leader that writes to a topic that does not exist is told so, with the closest topics, and handing a Main request to a topic's thread works.

## 2026-10-26

### Added

- **Sending comments with an answer** -- When you have unsent comments, needs-input question cards offer "Include my N comments", which sends them with the answer.

### Changed

- **Topic-first tabs** -- A leader with topics on has three tabs: Main, Working on (its unfinished quests) and Topics, which holds every quest tab, with each topic's row showing work in progress, new answers and Notify Me. Leaders with topics off keep the status groups.
- **Unread per message** -- Answers and reports count as read once they have been on screen for a second in any view, with a "New" line above the first unread one. Counts show places rather than messages: each question, each watched result and each topic (or quest or Main) with new answers counts once.
- **One attention order** -- The attention list is one order that Next walks: questions, reminders that came due, unread answers grouped by topic, then watched results. Any question or unread answer can be reminded later (30 minutes, 2 hours or tomorrow at 9 AM).
- **Topic pages as dashboards** -- Topic pages track the topic's current state, every section folds and remembers it, and each page ends with the topic's latest artifacts and all its quests. Quest views name the quest's topic in place of its tags and open the topic's conversation where the quest was last discussed.
- **Scribes in the sidebar** -- A leader's Scribe sits last in its herd with its own icon, and the herd summary names it instead of counting it as a worker.
- **Faster large leaders** -- Long leader sessions no longer stall the server when they are opened, saved or searched, and quest writes no longer serialize the whole quest store. A jump to a message shows it and its surroundings first, before the rest of the window.

### Fixed

- **Library captures** -- Drafts, tables and reports in a Claude message whose text arrived after its thinking are saved to the Library, and history skipped that way is read again once.
- **Messages queued during a turn** -- A message sent while Claude runs a turn and answered in the next turn no longer counts as unanswered in between, so leaders are not reminded to answer it twice.
- **Scribe status** -- A Scribe that finishes its work after stopping early no longer stays marked as stopped.

## 2026-10-25

### Added

- **Topics tab group** -- Leaders with topics on get a Topics group right after Main, listing every topic by recent activity with its latest update and what waits on you; choosing one reads it as one conversation. A topic's name above a quest's strip, a "Part of" line at the start of its conversation, and the topic page's "Read all N quests" open that conversation, and a quest tab can zoom out to its topic and back without losing your place.
- **Now on topic pages** -- A topic's Now is a list of entries in fixed groups (waiting on you, waiting on someone, in progress, next, to try), which Scribes add and remove and which show at once. Each leader's own entries come first, and an entry can be marked done with Undo. Waiting on you lists the topic's open questions.
- **Requests for a topic page** -- Lasting requests for one topic's page, or for how topics are grouped, are saved as instructions the Scribe keeps following.
- **Quest rounds** -- A quest reopened for each step of sequential work reads as a series of rounds, each with its own title, brief, requests and outcome. Quest details show the open round first and earlier rounds one line each, and round links open one round.
- **Recording controls** -- While recording, the composer's button row shows a cancel button, the running time and the input level. On touch screens, undo and redo buttons cover typing, pastes, transcripts and drafts synced from another device.
- **Copy image** -- Both image viewers have a Copy image button that puts the image itself on the clipboard, so it pastes into Slack and other apps as an image.

### Changed

- **Search everything replaces Find** -- The tab bar's Find is gone. Search everything's Messages lists every message newest first when there is no query, and each quest in Quests mode has a Tab button that opens its tab in its leader.
- **Topic pages** -- Pages pick sections by what a topic is about around Now and History; Main's topic list shows what moved, newest activity first, with each topic's latest update. Scribes get updates within seconds after a quiet spell and in 30-second batches during a burst, back off after failed turns, and start on their leader's machine.
- **Phone mic with AirPods** -- On an iPhone with AirPods connected, voice input records with the phone's own mic so it starts at once, and the recording bar shows "Preparing mic..." until audio flows. "Mic with a headset" in Settings keeps the headset mic instead.
- **Session rows** -- Swiping the phone sessions panel left closes it, rows no longer archive on a swipe, and double-clicking a row no longer renames it; both stay in the row's menu.
- **Images in Markdown** -- Every image embedded in Markdown opens full size in the image viewer, and plots on topic pages refresh when their file is rewritten.

### Fixed

- **Crash after an update** -- A page that crashes after a server update reloads into the new version by itself.
- **Topic conversations** -- A topic conversation catches up on what arrived while the phone was away, opens without stalling the server on large topics, and the topic panel keeps one width across leaders.

## 2026-10-24

### Added

- **Topic conversations** -- A quest tab whose topic holds other quests can open the whole topic as one conversation, the quests' threads stitched in time order, each quest's strip pinned while its part is read. Live work and local images show there too.

### Changed

- **Topic pages lead with what is going on** -- A topic page opens with what the topic covers and a Now section (waiting on you, in progress, next and limits), built from what its quests left open, then its history. The panel lists open quests and the newest artifacts, and topics can be turned on per leader with `takode topic on`. On phones the topic panel slides in from the right and closes with a swipe.
- **Notes in the Journey timeline** -- Quest notes recorded outside any phase sit in the Quest Detail Journey timeline where their time falls, as one-line rows that expand.
- **Quest quizzes when they help** -- Quests get a quiz only when you asked for one, when the quest answered a request for an explanation or research, or, rarely, when something is especially important to know.

### Fixed

- **Quest link hover cards** -- A quest link's hover card closes after the link was clicked, including after switching windows.
- **Guided reviews in the Library** -- A guided review opened from the Library shows the review card with Start the review, as in chat.

## 2026-10-23

### Added

- **Library** -- Takode saves what agents make for you (drafts and posts, reports, guided reviews, visuals, tables and figures) in a Library, with revisions grouped as versions; older versions collapse to one line in the conversation. The gallery shows one kind at a time with search, filters and stars, and opens an artifact large with Copy for Slack and a link to its message. Agents can link artifacts in messages, with a hover card.
- **Topics and Scribes** -- Leaders can turn on topics (off by default). Each quest is filed under a topic in your words, and a Scribe, a quiet background worker in each leader's herd, keeps a page per topic up to date from the leader's activity. Topic pages live in a panel beside the conversation that follows the quest tab on screen. Renaming a topic you named is only ever a suggestion.
- **Visuals in answers** -- Agents can draw diagrams, timelines, comparisons, charts and other visuals in any answer, report or guided review, in Takode's look and both themes. Each runs sandboxed, so a broken visual cannot hang Takode: one that hangs or slows the page is stopped and shown as a still picture with Run. Scrolling past visuals shows no blanks or redraws.
- **File viewer** -- Every file link opens inside Takode, read on the machine that holds the file: folders with image thumbnails, code with line numbers and the linked lines marked, logs at their end. Open in VS Code (and Cursor) is a button there, using Remote-SSH for machines set up in Settings → Hosts.
- **Comments on code in guided reviews** -- Select lines of a stop's code to comment on them; comments go to the agent with the file, lines and quoted code.
- **`takode read --raw` and `--quote`** -- Print a message's exact text, or a Markdown quote of it with its sender, time and link, so leaders can carry your exact words into quests.

### Changed

- **System theme** -- The theme setting offers Light, Dark and System, which follows the device and switches live. The VS Code theme is retired; a browser that used it starts on Dark.
- **Jump to a quest's thread** -- The icon after a quest link opens the quest's thread tab, on phones too; hovering it still previews the quest.
- **Two Next shortcuts** -- Next Item in This Session and Next Item Across Sessions are separate shortcuts, and stepping no longer shows a banner saying where it went.
- **Image viewer** -- The image viewer shows the file's size and download progress, dims the previous image while the next loads, and opens large screenshots at once instead of waiting for a compressed copy.
- **To-do sheet** -- The to-do sheet has the list's check circle beside the title, with fireworks on completion and Undo on a second tap.

### Fixed

- **All Threads history** -- All Threads keeps loading older history on busy leaders, where it could stop after one page.
- **To-do editing on phones** -- The keyboard no longer closes while editing a to-do, and completing a to-do in its sheet no longer moves the title.
- **Commands in crowded folders** -- Takode commands start just as fast from folders with hundreds of thousands of entries, and Settings → Hosts names any remaining folder that slows a machine down.

## 2026-10-22

### Added

- **Guided review walkthrough** -- A guided review walks through one stop at a time: an overview with counts of decisions, careful looks, checks and summaries, then each stop with its explanation and code side by side on wide screens, then a wrap-up with your answers and an optional message about the whole review. It uses the whole window on desktop, and Back, Next, the arrow keys or a swipe move between steps. Leaders can share a worker's review into their own thread, and treat answers as feedback rather than orders to implement.
- **Alert sound sets** -- Each device picks its alert sounds in Settings → Notifications: Classic, Singing Bowl, Lounge Piano or your own uploaded sounds, so people sharing a room can tell whose alert rang.
- **Animal portraits** -- A new Animals set of leader portraits is the default, offered once to existing users, with a larger desktop picker whose groups collapse. Leader portraits are a quarter larger in the desktop sidebar.
- **Instant return to recent chats** -- The last few chats you viewed stay loaded in the background, so going back to one is instant and exact. Expanded reports and long messages are kept on the server, so they stay expanded in every browser.

### Changed

- **Message search order** -- Message search ranks the exact phrase first, then whole words, then partial words, newest first within each, and finds the text of comments sent on answers.
- **Worker preview in every active phase** -- A quest tab shows its worker preview whenever the quest is in an active phase.
- **Transcription keywords** -- Workspace terms of one or two characters, and terms already in your custom vocabulary, are left out of transcription keywords.
- **Quest handoff rows** -- "Work continued" handoff labels are gone from the feed, since the "Continued in" row under your message shows where a request went; a new row sweeps a sheen across itself once so it is noticed.
- **Leaders acknowledge first** -- A leader that needs tool work before replying starts with a short line saying what it is about to do.

### Fixed

- **Dialogs and text selection** -- Selecting text in a dialog and letting go over its backdrop no longer closes the dialog.
- **Keyboard shortcut settings** -- Off turns a preset shortcut off, Next Item Needing Attention keeps its custom keys, and recording a shortcut another action uses, or one the browser keeps, says why it was refused.
- **Finished quest results** -- Opening a finished quest's unread result lands on its Quest complete card, or on the unread answer next to it.
- **Links inside guided reviews** -- Session and message links inside a guided review close the review and open their target.

## 2026-10-21

### Added

- **Guided reviews** -- Agents can publish a guided review of a set of commits with `takode review`, covering every changed line: the stops that need your decision or a careful look come with their code and an answer field, followed by what the agent checked and summarized, and the full diff is a tap away. Answers sync across devices and go back to the agent as one message.
- **Copy for Slack** -- Assistant messages and selections have Copy → For Slack, which keeps the formatting Slack supports and turns tables into aligned code blocks. Each table has its own Copy menu (for Slack and spreadsheets, as a code block or as Markdown).
- **Draft cards** -- Agents hand over message drafts as cards that show the draft as it will look, with a Copy for Slack button that copies exactly the draft.
- **MCP sign-in** -- The MCP panel can sign in to servers that need it, including ones provided by Codex plugins, also from a phone by pasting the address the sign-in ended on. Claude sessions show live MCP status with tools and can sign in, reconnect and turn servers on or off.
- **Remind me later for threads** -- The Notify button in a quest's strip, and a new one for Main, can bring the thread back later (1, 6 or 24 hours, a custom amount or a day and time); a due reminder alerts like a Notify Me result.

### Changed

- **Alerts open at the message** -- Phone alerts open at the exact question or result, and opening an unread thread lands on its first unread result.
- **Skill change notices** -- A small change to a skill a session loaded arrives as a diff against the version that session saw.
- **Find** -- Find's Messages list pages back to the session's first message, and a second click on an open tab group opens its first tab.
- **Worker preview** -- A quest tab's worker preview also shows helper sessions and what the worker waits for.
- **Portraits** -- Tapping a leader's portrait in the sidebar opens the session; the portrait picker is in Session Info.
- **Transcription keywords** -- Automatic transcription keywords leave out everyday spoken words and repeats.

### Fixed

- **Phone selection menu** -- The selection menu opens clear of iOS's own edit menu, and tapping Copy shows its formats.
- **HTML links in the Home Screen app** -- In the iPhone Home Screen app, links to Takode-hosted pages open in an in-app sheet instead of replacing the app.
- **Voice level meter** -- The level meter keeps working when Safari pauses its audio during a recording.
- **Notify Me on side quests** -- Turning on Notify Me for a side quest no longer surfaces its old result.

## 2026-10-20

### Added

- **Side quests** -- Quests whose answer comes back where they were asked are marked as side quests with a small icon in the tab lists and quest header. Writing in a side quest's tab, answering a question there, or a leader answer or report there makes it a full quest.
- **Transcription knows your workspace** -- Voice transcription also gets recent terms, quest titles and activity from the whole session space, so names used elsewhere are heard correctly.
- **OpenAI test key** -- Settings → Voice has a separate OpenAI key for agents' tests and validation servers, keeping their spend off the main key.

### Changed

- **Faster Read aloud** -- Read aloud starts in seconds, replays recorded audio for a message read before, reads published reports, and mentions links and commits naturally. Copy items in the message menu sit in one Copy submenu.
- **Long code blocks** -- Long code blocks show in a scrollable window with their line count and an expand button.
- **Markdown as typed** -- Headings in your messages stay as typed, while dividers, tables and images render as in replies.
- **Images at full quality** -- The image viewer shows screenshots at full quality, compressed as high-quality WebP to cut traffic, and every image copy Takode makes (uploads, thumbnails, agent copies) uses WebP.
- **Codex sessions follow your Codex setup** -- Codex sessions get your Codex settings, plugins, hooks, developer instructions and provider key, rebuilt at every launch.
- **Faster `takode activity`** -- `takode activity` reads only the recent part of each history and reads archived sessions from records saved at archive time.

### Fixed

- **Dictation never lost** -- A dictation that finishes after you switched sessions, reloaded or the phone suspended is kept for its draft and applied once by the next browser that shows it.
- **Sending while scrolled up** -- Sending a message while reading older content keeps your place.
- **Codex internet toggle and Revert** -- The internet access toggle controls Codex's web search, and Revert works with current Codex.
- **To-do send keys** -- Adding and editing to-dos follows the send-key setting, and the quick-add box has an Add button.

## 2026-10-19

### Added

- **Read aloud** -- Assistant messages can be read aloud, rewritten for listening first, with a player for seeking, speed and voice.
- **Back, Forward and Recently viewed** -- The desktop sidebar header has Back and Forward buttons and a list of recently viewed sessions and tabs.
- **Quiet worker turns** -- A worker can mark a turn quiet when it holds nothing its leader needs; the leader is not woken for it and sees it folded into the next real event.
- **Waiting on a helper** -- A quest in Work can wait on a helper session, such as one that runs a step on another machine, without tripping the stall alert.
- **Small celebrations** -- Completing a to-do sets off a small burst of fireworks, a freshly finished quest's card twinkles and a landed change pops a check, and tabs glide visibly into their new group. Nothing plays with reduced motion.

### Changed

- **Calmer quote previews** -- With a mouse, each line quoted above an answer has a small "open" link that previews just that message; tapping on touch screens opens them in full as before.
- **To-do sheet on desktop** -- On desktop the to-do sheet opens as a wide dialog with the text on the left and every control on the right.
- **Lighter reconnects** -- A phone returning to Takode downloads only what changed while it was away.
- **Report cards** -- Every Markdown report shows as a clipped card, also in expanded turns.

### Fixed

- **Following the conversation** -- Only reaching the real bottom resumes following new messages, so a worker preview's updates never pull you down while reading.
- **Comment editor on iPhone** -- The comment editor stays above the iPhone keyboard.
- **AirPods recordings** -- Recordings on an iPhone with AirPods are no longer near-silent.
- **Message corner times** -- The message options button takes clicks under the corner time, and on phones a short answer's time gets its own line.

## 2026-10-18

### Added

- **Message times** -- Every message in the feed shows its time in its lower-right corner, hidden when the next one on that side follows within 3 minutes.
- **Pending messages in place** -- Messages waiting to be delivered show as faded bubbles where they will land.
- **What an answer answers** -- Each leader answer quotes the message it answers, which opens in full on hover or tap, in Main and All Threads too. The Quest complete card sits at the moment the quest completed.
- **Self-improvement skill** -- Every session gets a skill for turning a correction or repeated mistake into a proposed fix to instructions, skills or code.

### Changed

- **Questmaster list** -- Questmaster is one list that adapts to the screen: sortable columns on desktop and two-line rows on phones, with a status bar of counts.
- **To-dos page** -- The to-dos page is lighter: a one-row header, quiet rows that open the shared to-do sheet, swipe to complete or for more actions on touch screens, quick due dates, and categories that collapse.
- **Search everything** -- The sidebar's search field spans the header as "Search everything" and shares its sheet with the leader's Find.
- **Quests started from a message** -- Under your message, every quest filed from it shows as "Continued in" or "Side quest" with its title, which opens its thread.
- **Codex leaders compact** -- New Codex leaders use Codex's built-in compaction instead of recycling; recycling stays available in Settings.
- **Fewer invented precautions** -- Agents keep gates, waits and extra checks they come up with out of what they ask you to approve, treat a standing grant as covering later actions of that kind, and ask you right away when work waits on something only you can do.
- **Host updates without long interruptions** -- Hosts updating to the coordinator's build get ready first, including commits the coordinator never pushed, and stop their sessions only once ready.
- **Raising lease pools** -- A lease pool's capacity can be raised while its slots are held.

### Fixed

- **Sent messages** -- Every `takode send`, including leader-to-leader sends, shows as a sent message.
- **Codex prompt on Copilot** -- Codex sessions on providers without a model cache get Codex's own built-in prompt.
- **Needs-input cards** -- A needs-input card shows wherever its explanation is shown.
- **Voice rerun mode** -- A voice rerun's chosen mode is remembered for the next voice input.

## 2026-10-17

### Added

- **Transcription instructions** -- Settings → Voice takes custom instructions for the transcription cleanup, such as an output style or a language to always translate into, and the cleaned text is used as returned.

### Changed

- **Alert sounds from every session** -- New questions and newly unread tabs sound from any session, unless that tab is already on screen in a focused window.
- **Side quests stay quiet** -- A quest filed from a request that stays in its thread no longer makes its own tab unread when it completes; the leader answers where you asked, and your message shows the quest's progress.
- **Messages between leaders** -- `takode send` to a leader names the receiving thread, so messages between leaders land in the right tab.
- **Codex models** -- Codex model pickers list the models your account offers, in Codex's order, and a chosen model or Default survives relaunch.
- **Smaller updates** -- Notification, attention and session-group lists are sent as changes rather than whole lists.

### Fixed

- **Read markers** -- Leader read markers no longer show as question-like chips in the feed, and unread rows and previews name the actual result in plain text.
- **Reconnecting in the background** -- A phone app woken briefly by an alert no longer downloads the whole session state just before sleeping again.
- **Expanded report cards** -- An expanded report has a collapse control pinned on screen, and comments on a report show its file name.
- **Back and forward to Main** -- Browser back and forward reach Main again.
- **Handoffs and quest strips** -- "Continued in" shows as soon as a request moves to its quest, and the quest strip's close button stays at the top right.
- **Codex leaders on hosts** -- Codex leaders on remote hosts reach the Takode API through their host.
- **Delivery from existing checkouts** -- Sessions started on an existing checkout can record quest deliveries.

## 2026-10-16

### Added

- **New results** -- A leader can post a result nobody asked for, and it makes its thread unread like an answer; publishing a report does too. `takode activity` lists both.
- **Cleaner phone alerts** -- Tapping a Takode alert clears outdated ones, and the app icon's badge counts the questions waiting.
- **To-do status on links** -- To-do links show each to-do's live status: Todo, Doing, Done, overdue, archived or gone.
- **Quest links to their source** -- A quest's thread links back to the message it was filed from.
- **Find lists messages** -- A leader's Find lists Messages and Tabs, both newest first.
- **Skill change notices** -- After a restart onto new code, a session is told which of the skills it loaded have changed.

### Changed

- **Commit diffs on phones** -- The commit diff view has finger-sized controls on phones and wraps code lines behind a remembered Wrap toggle.
- **Next chip on desktop** -- The session's Next chip sits at the feed's top right on desktop.
- **Lighter saves and traffic** -- Large sessions save without stalling the server, and unchanged session lists and completed boards are no longer sent again.

### Fixed

- **New instructions after a restart** -- Relaunched Claude sessions, and processes kept running across a restart, get Takode's current instructions.
- **Stale board rows** -- A row left on a paused or archived leader's board no longer blocks the quest for the leader running it, and leaders can clear it.
- **Feed stability** -- Answer thumbnails no longer reload when you send a message, answered questions keep their context in collapsed turns, and worker questions fold into worker-event groups.
- **Other leaders' messages** -- Messages from other leaders start their own turn in Main and All Threads too.
- **Copying Takode links** -- Copying text turns links back to Takode into plain text instead of localhost URLs.

## 2026-10-15

### Added

- **To-do due dates** -- Personal to-dos can have a due date and time. Overdue to-dos show in red with a count on the To-dos button and send one phone alert, with its own switch in phone alert settings.
- **Acting from a to-do link** -- A to-do link's preview can change its status, edit it and set its due date.
- **Naming a new session** -- The New Session dialog has an optional Name field.

### Changed

- **Unread from results** -- A leader thread becomes unread for a new answer or a finished quest, not for every status update, and messages from other leaders start their own turn.
- **Direct to-do adds** -- Agents add to-dos directly and say where each came from; to-do proposals are retired. Changes that could lose track of something still need your approval in the session or a written standing approval, and previews show who added a to-do and what authorized the last change.
- **Waiting chip** -- Timers, jobs, landing runs and queues share one waiting chip with an icon per kind.
- **Small touches** -- The `[transcribed]` tag sits on its own last line, saving a comment with the send key returns to the composer, and session cards show the backend icon first.

### Fixed

- **Alerts open the right tab** -- A phone alert opens the exact leader tab it came from, also after the app was asleep.
- **Timer chip on desktop** -- The timer chip and other floating controls stay visible above the expanded desktop composer, and `takode timer list` shows the time left.

## 2026-10-14

### Added

- **Reminders about waiting questions** -- When questions stay unanswered while you are away, Takode sends one summary reminder through Pushover and Web Push after 2 hours without activity, then at doubling gaps, at most 3 a day and never during quiet hours (11 PM to 9 AM). Activity means a message, an answer, or a tap or key press in a Takode window; an open screen alone does not count. The reminder opens the attention list, and all of it is configurable in Settings next to the phone alert rules.

### Changed

- **Pages and viewers float over the app** -- The side-by-side mode is retired. Pages, quest details, files and diffs opened from the chat always slide in from the right over the whole app, sized to their content. The app behind stays inert while one is open, Escape closes the top one, and opening a session from quest details or a file closes them.
- **Quest view actions** -- Add Feedback is a filled button on the right, the action row keeps Edit and Delete on the left and the status and Finish Quest on the right, and Delete confirms in place. The manual Assign and Rework buttons are gone. On phones, Open Worker and Open Thread sit in a pinned footer within thumb reach, in the quest view and in the quest preview sheet.
- **Instant session revisits** -- Going back to a recently viewed session shows it at once from what the browser holds, without downloading unchanged data again.
- **Real worktree folders in Settings** -- Settings → Hosts shows each machine's actual default worktree folder, from the home directory the machine reports.

### Fixed

- **Status-bar blur on iPhone** -- iOS no longer leaves its blurred status-bar band over the Home Screen app's top bar after a full-screen preview closes.
- **Pages scrolling the app** -- Scrolling past the end of a page that floats over the app no longer scrolls the whole app.
- **Answered questions in Main** -- Answered questions that belong to a quest thread no longer repeat in Main.
- **Recreating a vanished worktree** -- A worktree recorded through a symlinked folder, such as macOS's `/var`, is recreated on its session's own branch.

## 2026-10-13

### Added

- **Conversation stays loaded under pages** -- Questmaster, Memory, Settings and the other pages open as a view over the current session instead of replacing it, so the conversation stays loaded and comes back instantly at the same scroll position. The address keeps the session and adds the page, and old page links open over the current session.
- **Session settings in the title** -- The session title shows model, effort and access on one line, and a tap opens Session Info, which starts with a settings menu for model, effort, Codex speed and access. Session Info also shows the session's leader, workers or reviewers as chips and its quests, current one first. The composer's separate control row is gone.
- **Recent sidebar view** -- The sidebar can list sessions by most recent interaction across session spaces, each card keeping its herd.
- **Reopening closed quest tabs** -- Find lists a leader's closed quest tabs and reopens them.
- **Microphone choice** -- Voice input can use a microphone chosen while recording, and Takode remembers the order you prefer them in.
- **To-do and proposal links** -- Agents can link a to-do or a to-do proposal in a message. Tapping one opens a preview, where a pending proposal can be approved or rejected, and a small marker shows each link's kind and each proposal's status. Proposals now only add to-dos; agents make changes that cannot lose track of anything (adding text, quest links, Todo or Doing, restoring) directly, and everything else still needs your approval.
- **Recovering sessions after a host moves** -- When a host comes back on a new machine, its sessions relaunch: a missing worktree is recreated on the session's own branch, and a Claude conversation that is gone continues in a fresh one. The session is told what was kept and what was lost before any other input. Each machine can set its worktree folder in Settings → Hosts, so worktrees on storage that outlives the machine survive the move.
- **Host outage alerts** -- When a remote host goes silent, a leader gets one alert per host listing its affected sessions (mid-turn, with input waiting or working an active quest) and a note when the host is back. Messages to a session on an offline host wait for the host instead of being reported delivered, and herd events for a leader on an offline host arrive once it returns.
- **Press feedback** -- Every control responds visibly to a press, buttons that call the server show a pending state, and Send and Reply squish when pressed. A Send press that cannot send now says why next to the button, and a message that cannot reach the server keeps its draft and says so.
- **Web search for Claude on GitHub Copilot** -- Claude sessions served through GitHub Copilot get a working web search tool backed by Copilot's own search, and WebFetch works there too.
- **Changes in the Restart section** -- Settings → Restart lists the commits Restart Server would load and the commits the current build brought in, with when each landed.
- **macOS places in the folder picker** -- On a Mac, the folder picker offers Home, iCloud Drive, Desktop, Documents and Downloads.

### Changed

- **One attention list** -- Muted questions and tracked Notify Me tasks move into the top-bar attention list, replacing the separate needs-input and Notify Me menus. The sidebar's top row holds just search and Quests, and the amber attention chip counts only the open questions.
- **Takode messages as chips** -- Every message Takode injects into a conversation, including landing-queue notices, reminders and recovery notices, shows as one family of collapsed chips with a one-line summary instead of a full message bubble. The full text is a tap away, and the agent still receives it unchanged.
- **Reports in collapsed turns** -- A collapsed leader turn shows the reports it published as a clipped preview that expands in place.
- **Report comments** -- Comments on a published report go to the session showing it, like any other comment, and can be mixed with other comments, images and replies. They name the report's file instead of internal IDs.
- **Tab order follows your chats** -- Inside a status group, a tab also moves up when you write in it or the leader answers you there. Background activity does not move tabs.

### Fixed

- **Restart, PATH and shutdown regressions** -- The previous release accidentally shipped without three earlier fixes: Restart Server updating its checkout first (and its "Update the checkout before restarting" setting), sessions getting the machine's login-shell `PATH`, and the bounded wait that lets restarts always finish. All three are back.
- **Backends on the selected machine** -- The new-session dialog offers the backends the selected machine actually has, instead of checking the coordinator's machine.
- **Memory edits** -- `memory write` refuses to save over a note that changed since the session last read it, and asks the agent to read and merge first.
- **Jumping to a message** -- A message reached by a jump stays in place while images and cards load around it, including on iOS Safari.
- **File links with spaces** -- File links whose paths contain spaces, such as iCloud Drive's, render as links, and single tildes in prose stay literal.
- **Activity and turn durations** -- Activity group headers span from the first call's start to the last call's end instead of summing call times, and every turn summary shows its duration up to the agent's last activity.

## 2026-10-12

### Added

- **Thread tab status groups** -- Leader thread tabs show as one row of status groups on every screen size, replacing the tab strip: Main, then Needs you, In progress, New results and Done, each with its count, and Find to search every tab by title or quest number. A group of one opens its tab on a tap and a larger group opens its list; a long-press or right-click opens any group's list. Inside a group the tab that joined it most recently comes first, and the tab on screen glides into its new group when it moves.
- **Closing the tab on screen** -- The quest strip ends with a close button for the tab on screen. Closing slides it away and opens the next tab in the same group, or Main when the group is empty. A small spinner marks where the leader is writing.
- **Images in agent messages** -- Image paths render as file-name links that open the image viewer at that image, and the viewer shows the full path with a Copy button. `![caption](/path/to/image.png)` reserves its thumbnail from the first render and shows "Image missing" when the file cannot be fetched, including files on a remote host.
- **Swiping between images** -- A sideways swipe on an unzoomed image moves to the previous or next image in the viewer.
- **Markdown files inside Takode** -- Tapping a Markdown file link opens it in an in-app viewer, read on the linking session's machine, instead of an editor link that phones and remote files cannot open. Relative links inside it open further files.
- **Worker limit per leader backend** -- The number of workers a leader may run is a Settings value per leader backend, 8 for Claude leaders and 5 for Codex leaders by default.

### Changed

- **Quest view header on phones** -- The full quest view's header is compact on phones, with tags, commits and related quests in one wrapping row of chips that expand.
- **Quest status labels** -- The quest preview and the quest view show the same status (the active Journey phase, else Idea, Refined, In Progress, Done or Cancelled) and the same section names.
- **Inline quest links** -- The preview eye after a quest link sits in the text like a glyph, and is hidden on touch phones, where tapping the link already opens the preview.
- **Needs-input reminders** -- Needs-input reminders in the feed start collapsed as a readable one-line chip in both themes.
- **Next on the attention chip** -- The feed's attention chip reads "Next" instead of naming the item's kind.
- **Sidebar timer badge** -- A waiting leader's timer shows as a small clock on its portrait's corner instead of timer text.
- **Composer buttons** -- The collapse-all and minimize buttons are removed; the composer still collapses on a press outside it.
- **Commit attribution** -- Claude sessions no longer add "Co-Authored-By: Claude" or "Generated with Claude Code" lines to commits and pull requests.
- **Proposed improvement quests** -- Leaders propose quests for problems they notice themselves and wait for your approval before filing or dispatching them.

### Fixed

- **User Checkpoints ended by hand** -- Ending a checkpoint by hand keeps its questions open as non-blocking questions, and a planned checkpoint that a side question used up is put back. User Checkpoint dots use a real amber in the light theme.
- **Results read only when seen** -- A thread's results count as read only after it has been on screen for two seconds with the page visible, so a quest no longer moves to Done while its answer flashed by unseen.
- **Leader view after reconnect** -- After a reconnect or a move from Main to a quest thread, a leader's live view stays on the thread it shows.
- **Feed without late jumps** -- Notifications and thumbnails this browser already loaded appear with the conversation instead of pushing messages down a moment later.
- **Menus and popovers on touch** -- A second tap closes a menu or popover opened by a tap, including the session info panel, and popovers close as soon as a finger lands outside them.
- **Open Thread right after dispatch** -- Quest previews and views find a dispatched quest's leader before its worker claims it.
- **Quest complete card** -- The Quest complete card stays at the turn where the quest completed instead of moving to the latest turn.

## 2026-10-11

### Added

- **Your instructions and skills on every machine** -- Takode can keep your personal instructions (for all agents, Claude only or Codex only) and skills once on the coordinator and deliver them to `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md` and the Claude and agent skill folders on every machine, so plain and Takode sessions read the same copy. Either store may link into a Git checkout. Setup and migration run as an agent task: Settings shows each machine's state and hands the job to a session you pick, which uses the new `takode user-content` commands. Files Takode did not write are replaced only with your approval, everything replaced is backed up, and Takode's own skills win a name clash. The [user instructions and skills guide](docs/user-instructions-and-skills.md) has the details.
- **Questions put quests in User Checkpoint** -- A leader's question in a quest's thread moves the quest into User Checkpoint on the work board until its last question is resolved, then back to Work with the same worker, so Work time excludes waiting on you. Leaders can mark a question non-blocking with `--no-checkpoint`, and dismissing a question tells the leader.
- **Quest previews on touch** -- Tapping a quest link in a message on a phone opens the quest preview sheet over the conversation, with an Open button for the full view; the back gesture closes it.
- **Open Worker and Open Thread** -- The quest preview and the full quest view start with buttons to the quest's worker session and its thread tab in the leader session, each showing its session number.
- **Linked to-dos** -- Personal to-dos can link related quests with `takode todo link`. Links never change a to-do's status, and the To-dos list shows each linked quest as a status chip that opens it.
- **`takode activity`** -- Lists the messages you typed in a time window and the final answers to them, as one narrative per session thread.
- **Transcribed tag** -- Dictated composer messages, needs-input answers and comments end with a `[transcribed]` tag you can delete, shown as a small mic marker, so agents know the text may hold transcription errors and ask when one matters.
- **More snooze choices** -- Remind me later offers 1, 6 and 24 hours, a custom amount and a day-and-time picker for snoozing until a chosen day.
- **Worker preview timer** -- The live worker preview in leader threads shows how long the worker's current turn has run.
- **Close tab and go to next** -- On a closable thread tab, long-press or right-click the feed chip's Next button to close the tab and go straight to the next item.

### Changed

- **Faster loading** -- Browsers keep the app's build files between visits, rarely used pages load on first use (the startup script shrinks from about 1,065 KB to 766 KB compressed), and the feed no longer redraws every message on other sessions' updates or on each new message. A tab left on an older build after a restart offers Reload when a page cannot load.
- **Quest preview** -- The quest preview's summary and latest progress are in full-size text, the worker and leader appear only on their buttons, and a cached preview opens at once and refreshes in place.
- **One-handed replies** -- Needs-input reply controls sit at the right edge with the send button last, within a right thumb's reach.
- **Paw marker** -- The newest answer in the feed keeps its paw and older answers rest as dots; when a new answer arrives live, the paw walks down to it.

### Fixed

- **New-session folders on the right machine** -- The new-session dialog checks a remembered folder on the selected machine, replaces one that is not there, and shows the full path with its machine. Recent folders list only folders that exist on the machine being browsed, and a remote session whose folder is missing on its host is refused before it is created.
- **Unread answers across tabs** -- Reading a leader answer in any quest tab that shows it marks it read there, and an answer shown in several tabs counts as unread only in its own thread.
- **Recording on a phone** -- Voice input keeps the screen awake while recording, so the phone's auto-lock no longer cuts off a long dictation, and the composer stays expanded when a transcription finishes.
- **Feed stays put on send** -- Visible turns no longer reload, and their images no longer flash, each time a new message arrives.
- **Terminal paste on touch** -- A long-press over the terminal on a touch screen offers Paste.
- **Multi-question answers** -- Answers to several needs-input questions are numbered once, and multi-line answers stay inside their item.
- **Quest previews without a summary** -- A quest without a TLDR shows the start of its description and closing note, and cancelled quests are labelled Cancelled instead of Completed.
- **Takode development skills** -- When Takode runs from its own repository, only the skills sessions need everywhere are linked into the global skill folders; the skills for developing Takode stay inside the repository.

## 2026-10-10

### Added

- **Drafts on every device** -- Unsent composer text, comments, report recipients, partly answered needs-input questions and uploaded composer images are kept by the server and appear in every browser, surviving reloads, including iOS reloading the Home Screen app. The last saved change wins, and a tab never loses its own unsent edit to another browser's change. Uploads still in progress stay in their tab.
- **Attention list** -- The top-bar attention control opens a list of everything that needs you across sessions, grouped by priority, with Go to on each row and a Next step with its own shortcut. Each chat's attention chip steps to that session's next item on tap and opens its list on long-press or right-click. Both keep their place as items are answered or added.
- **Peer leaders** -- `takode spawn --leader` lets a leader start another leader session in its own session space and memory space, optionally on another machine. The new leader is not herded under its creator, and a new session whose session space and memory space disagree is refused instead of being split.
- **Attention row details and actions** -- Rows name the thread tab and quest they belong to. Right-click or long-press a row for actions that fit it: mute, remind me later, acknowledge, mark as read, or close the thread tab, including another leader's closable tab.

### Changed

- **Board button** -- The work board button shows one phase-colored dot per active quest instead of a count, at a fixed size; the count and phase breakdown are in its tooltip.
- **Diffs from the quest banner** -- The top-bar Diff button is gone. The quest banner chip opens a quest's recorded commits and its worker's changes, labelled in plain text such as "2 commits · +120 -8", with a switch between commits and worker changes. Worker sessions show the same chip, and sessions without a quest get it while they have changes.
- **Machine chips** -- Machine chips use one neutral style and mark only hosts that cannot be reached, with an unplugged icon and a tooltip saying when the host was last seen.
- **Session cards** -- The archive button is removed from session cards. Archive from the card's long-press or right-click menu, or by swiping.
- **Worker preview header** -- The live worker preview in leader threads shows only a status dot, the worker number and Open session; a pulsing dot marks a working worker.
- **Terminal page** -- One compact row names the machine and folder, and a machine menu moves the terminal to any connected machine.

### Fixed

- **Unread results from quest tabs** -- Going to Main's unread result from a quest tab opens Main at its newest Ready result instead of returning to the quest tab.
- **Ready turns stay collapsed** -- A leader turn collapses again on each new Ready result, even after it was opened from a notification or expanded earlier in the quest.
- **Go to bottom** -- Jumping to the bottom from an older part of a conversation no longer restores an older saved reading position.
- **Resuming after restarts** -- After Takode interrupts a turn to restart or update itself, the resumed session is told that Takode, not the user, cut off the tool call and that the call may have partly run.
- **Session PATH** -- Sessions get the machine's real login-shell `PATH` instead of a guessed list of directories.
- **Landing gate errors** -- The landing queue checks unhandled test errors against the base commit like failing tests, so an existing leak no longer bounces unrelated changes while a new reproducible one still blocks.

## 2026-10-09

### Added

- **Landing queue** -- A shared branch can opt into a landing queue by saving a gate for it with `takode land gate`. Workers check their change with `takode land test` and hand it off with `takode land submit`. The server then stacks waiting changes on the branch tip, runs the gate once for the batch and pushes it. A change that conflicts or brings new failures bounces to its owner, while failures that also occur on the base commit do not block. Workers are free once they submit, and the quest completes when its change lands.
- **Server time zone** -- Settings has a server time zone, applied at every server start, for chat timestamps, herd events and timers on a server whose machine runs in another zone.
- **Host updates after Restart Server** -- After Restart Server, auto-updating hosts move to the new build right away instead of waiting until they are idle. Interrupted turns continue once their host is back, and Settings shows each host's progress.
- **Quests led by another leader** -- A quest tab handed to another leader is muted and marked "Led by #N", and the quest header links to that leader. Quests on no board read "Not on board".
- **Board button** -- Leaders open their work board from a Board button in the top bar on any thread and at every width. The board opens in place with its own Active / Completed switch and is easier to read, especially in the light theme.
- **Session attention chip** -- Each chat's lower-right chip counts that session's questions, Notify Me results and unread results and opens them one at a time.
- **Coordinator move guide** -- A guide covers moving the coordinator to another machine: what moves, rehearsal on a copy, cutover, verification and rollback. The remote hosts guide lists the Git version hosts need and how immediate host updates work.

### Changed

- **Restart Server follows its branch** -- Before restarting, a production server fetches the branch its checkout tracks, fast-forwards and reinstalls dependencies. When the checkout cannot simply follow, for example because of local changes, the restart stops before interrupting anything and says why. Settings shows the commit the server runs, warns when a restart would load older code, and can turn the update off. Restart Server asks for confirmation in the page and shows its progress.
- **Faster switching over slow connections** -- Switching sessions and thread tabs over a remote connection sends far fewer bytes and round trips. The browser keeps one connection across switches, large messages are compressed, including for Safari and iPhone, unchanged session-list polls return nothing, and opaque thinking signatures are no longer sent to browsers.
- **Faster host connections** -- Traffic between hosts and the coordinator, and agent command answers on hosts, are compressed.
- **Remote agents use the coordinator's data** -- Agent commands on a host never fall back to that machine's own Takode files, and the stream command also runs through the coordinator.
- **Agent waiting** -- Agents end their turn instead of chaining sleeps: Claude sessions wait for a background command's completion notice, and Codex sessions use a timer. The work board does not report such workers as stalled.
- **Running activity time** -- An activity card's heading counts the total time of running tools live.
- **Lease wait time** -- The lease chip shows how long a session waited for its lease.
- **Quest header on phones** -- The quest header chip drops its phase total on phones, and finished quests read "Done".
- **Permission rules** -- Takode no longer re-applies Claude Code `settings.json` allow rules itself; Claude Code applies its own rules. Requests go through hard denies, the permission mode, then you.

### Fixed

- **Phone session lists** -- Compressed API answers are sent whole, so session lists no longer show empty through proxies that speak HTTP/1.0.
- **Restarts always finish** -- Server shutdown waits at most 30 seconds for accepted work, logs what it waited on, and no longer hangs on a host that cannot reconnect.
- **Hosts stuck mid-update** -- A host whose update fails is reported and released, and creating a session on an offline or updating host fails at once with its name instead of hanging.
- **Claude login in launched sessions** -- A server or node started from inside a Claude Code session no longer passes that session's login to the agents it launches, which made them report "Not logged in".
- **Host CLI tokens** -- `takode host` and server management commands work from sessions on a remote host.
- **Turn errors** -- A failed turn's error stays in its own turn and thread instead of following later turns in Main.
- **Installs through registry proxies** -- The Claude Agent SDK is pinned to a version that npm registry proxies already serve, so frozen installs no longer fail with 404s.

## 2026-10-08

### Added

- **Moving the coordinator** -- A coordinator handoff tool moves a whole coordinator to a machine that already runs its sessions as a host, with checksums for every file. The old machine becomes a host, a rehearsal mode packages a copy without stopping anything, and the old machine is fenced off until it is explicitly reclaimed for a rollback.
- **Next and a cleaner top bar** -- A Next button opens the next item that needs you. The session top bar keeps only the sidebar toggle, the session title, Next and Diffs; the sessions panel opens with a search field for Universal Search and chips for needs input, Notify Me and Quests on desktop and phone. Universal Search can show leaders only and include archived sessions.
- **Waiting workers** -- Idle workers that wait on a background job, a lease or a landing run show what they wait for in the sidebar, the work board and the top bar instead of a plain idle dot, and the board no longer reports workers queued for a lease as stalled.
- **Host port** -- The coordinator also listens on a token-only host port (main port + 1000) for hosts and their agents, so a tunnel on a shared machine does not open the server to other users there. The remote hosts guide covers forward tunnels and loopback-only coordinators.
- **Machines on memory notes** -- Memory notes record which machines wrote them, and the memory catalog and Memory page show it.

### Changed

- **Claude Agent SDK 0.3** -- Claude sessions run on the Claude Code bundled with Agent SDK 0.3, which reads `AGENTS.md`.
- **Sessions survive restarts by default** -- The server always runs this machine's sessions under its own node, so they keep running across restarts. A deliberate server stop still stops them.
- **Focused pre-submit checks** -- `takode land test` runs typecheck and format in full but only the tests chosen for the change, with `--full` for the whole gate. Stopping a run frees its test slot at once.
- **Workers' questions stay with their leader** -- Questions from herded workers stay out of the global needs-input count, title count and Next, and stay answerable by their leader until answered.
- **Lease exit codes** -- `takode lease acquire` exits non-zero when it only joins the queue.

### Fixed

- **Comment drafts** -- Clicking outside the comment editor saves a non-empty comment instead of discarding it.
- **Comment-only requests** -- Answer labels preview requests sent only as comments.
- **Memory locks** -- A memory lock held by a session that has exited is taken over, and only the lock's holder can write.
- **Delivery checks on hosts** -- Commit evidence for quests is checked on the machine that holds the checkout.

## 2026-10-07

### Added

- **Sessions on other machines** -- Register a machine with `takode host add` and run `takode node` on it to run Claude Code and Codex sessions there, while the coordinator keeps sessions, quests, boards and memory. Git status, diffs, file previews, worktrees and terminals run on the session's machine, and agents there use quests, memory and Takode commands unchanged.
- **Workers on any machine** -- `takode spawn --host` starts a worker on a registered machine, and workers start on their leader's machine by default. A worker on another machine than its port target hands its commits back as a Git bundle. Each host has its own pool of machine-local leases, while port leases for a branch are shared across machines.
- **Machines in the UI** -- Settings → Hosts registers and removes machines, names them, and sets which Claude Code and Codex each one runs. The new-session dialog picks a machine and browses its folders and branches. Remote sessions show their machine across the sidebar, top bar, hover cards and board, and `takode list` marks them.
- **Sessions survive server restarts** -- Sessions on hosts keep running while the coordinator restarts, and a setting does the same for this machine's sessions. The restarted server reattaches to them with their pending permission requests.
- **Host auto-update** -- Hosts report their Takode build, and a node started with `--auto-update` follows the coordinator's commit when its sessions are idle.
- **Machine names on quest notes** -- Every machine keeps a stable name, sessions are told which machine they run on, and quest notes are stamped with the machine they were written on.
- **Network outage recovery** -- When a Claude turn cannot reach the model API, it waits for the connection instead of failing and continues on its own once the network is back, with at most five automatic continues per outage.
- **Browser login** -- An optional password can guard the app's API, live connections and file previews. Agents and hosts keep using their tokens.
- **Remind me later** -- Needs-input questions can be snoozed until a chosen time and come back as fresh alerts.
- **Leader-to-leader messages** -- `takode send` can message another leader session directly.
- **Delivery status for sent messages** -- `takode send` and `takode answer` report whether a message was delivered, failed or is still queued, and the sender is told when a queued message is finally delivered.
- **Quest cards in leader threads** -- Quest threads open with a card describing the quest, also when the thread has no messages yet, and completed quests end with a card showing the final summary.
- **Long-press menus** -- Thread tabs, session rows, file links, the session title and Session Space headers share one native-style long-press menu on touch screens, and thread tabs get a menu with Close tab and Notify Me.
- **Image zoom** -- Image previews zoom with pinch, drag, mouse wheel and double-tap.
- **Notification links** -- Agents can link to a needs-input question; the link previews it on hover and jumps to its card.
- **Collapsible quizzes** -- Quest quizzes in the chat can be collapsed.
- **Command latency log** -- `takode latency` summarizes how long Takode commands and Codex requests take and where the time goes.

### Changed

- **Settings groups** -- Settings is reorganized into clearer groups, with switches, a visible theme picker and steppers.
- **LLM auto-approval removed** -- Takode's model-based permission approver is retired now that Claude Code and Codex have their own auto-approval modes. Saved rules stay on disk untouched.
- **Quest and memory writes go through the server** -- Quest and memory commands no longer write files directly, so a command on another machine cannot create a diverging copy.
- **Faster quest commands** -- Quest reads are served from memory, so quest commands and the board answer much faster.
- **Shorter source tags** -- Messages from leaders and agents are tagged only with session numbers.
- **Rejected leader messages** -- A leader message rejected for a bad thread tag collapses into a compact row that expands to the original.
- **Session cards** -- The permission shield icon is removed from session cards; the permission mode stays in the composer.
- **README** -- The README now leads with leader-driven session management, presents sessions on several machines and has refreshed screenshots.

### Fixed

- **Claude status chip** -- The generation chip stays visible while Claude waits on the model, and its timer no longer restarts mid-turn.
- **Microphone choice** -- Dictation records from the microphone the system has selected and shows its name, and iPhones no longer repeat or silently deny microphone prompts.
- **Faster startup** -- Large chunked session histories load about ten times faster at startup.
- **Claude processes end with their session** -- Killing or archiving a Claude session ends its process.
- **Stale tool progress** -- Opening a running session no longer shows finished tools as still running.
- **Leader answers for mid-turn input** -- A Claude leader's answer to a message sent mid-turn is accepted, and network errors no longer trigger routing reminders.
- **Removed project skills** -- Skills removed from the repository are uninstalled at startup instead of leaving dangling links.

## 2026-10-06

### Added

- **Send key setting** -- Comment, quest feedback, Side Chat and answer boxes use the composer's send key, and a new setting makes Enter add a newline and Cmd+Enter (Ctrl+Enter) send.
- **Screenshots in decisions** -- Local image paths render as file links, and visual decisions show their screenshots inline.

### Changed

- **Needs-input explanations in the conversation** -- The explanation for a needs-input question is written into the thread as an ordinary message, and the card, phone alerts and attention panels show only the question.
- **Activity cards** -- Activity cards collapse to their heading once later text follows them, and their lines show skill names, shortened file paths and MCP server and tool names.
- **Thread links** -- A message from another thread shows a clickable link to the one thread it was written in.
- **Collapsed turns** -- A collapsed leader turn without an answer shows its last message.
- **Memory page** -- Memory folders start collapsed, like a table of contents.
- **Memory reading** -- Agents read memory through the catalog and folders; the weighted memory recall command and the Codex `memory_recall` tool are retired.

### Fixed

- **Activity grouping** -- Thinking stays inside activity cards, and cards no longer add an empty Needs input chip below a question.

## 2026-10-05

### Added

- **Web Push phone alerts** -- Phone alerts can go through Web Push alongside Pushover, with the same delay and filters. Devices enroll from Settings (on iPhone from the Home Screen app), and alerts skip a device that has Takode on screen.
- **Claude Auto mode** -- Claude sessions offer Claude's own Auto permission mode, and permission mode changes apply to the running Claude process.
- **Claude reasoning effort** -- Claude sessions get the Model and Effort menu, taken from Claude Code's model catalog and applied without a relaunch.
- **Live worker preview** -- A leader quest thread waiting on its worker shows the worker's latest actions in the conversation, with an edge colored by the worker's status.
- **Copilot setup guide** -- A guide and setup script run Takode's Claude sessions on Claude models served by a GitHub Copilot subscription.

### Changed

- **Claude runs through the Agent SDK only** -- Claude Code's current versions reject the native WebSocket backend, so Claude sessions run only through the Agent SDK. Saved Claude sessions resume through it, and Claude sessions in containers are refused.
- **Compact activity cards** -- All agent activity between two pieces of text forms one card with a summary heading of failures, counts and total time over its newest lines. A single tool shows as one light line with its description, and Claude commands group like Codex commands.
- **Complete messages** -- Assistant text appears once each message is complete instead of streaming into the browser.
- **Needs-input cards** -- Question cards show their decision context, use a neutral style with full-width option rows, and their text can be commented on or copied.
- **Lease waits** -- Sessions queued for a resource lease show as waiting, naming the pool, instead of idle.
- **Memory folders** -- Memory notes live in topic folders, and the catalog shows recent notes plus one line per folder so it stays small. The Memory page groups notes by folder.
- **Quests start in Work** -- Quest Journeys start in Work, and workers send optional reports instead of waiting for an initial approval.
- **Large session histories** -- Large histories are saved incrementally instead of rewriting a full snapshot on every save, with bounded memory use and saves committed in order.
- **Claude model list** -- The Claude model menu lists the models Claude Code itself reports, including the running model.

### Fixed

- **Claude turn control** -- Interrupts end turns Claude never received, queued input reaches resumed sessions, and a Claude process that ends unexpectedly is reported instead of stalling the server.
- **Claude status readouts** -- Live context usage uses the window Claude reports, long-running tools keep one progress entry, the turn timer keeps its start when a session is opened, and a session created with a permission mode keeps it.
- **Claude leader routing** -- Thread markers in Claude leader messages that follow a thinking block are routed.
- **Composer buttons** -- The microphone and send buttons stay in place while a reply streams, with Stop at the far left.
- **Thread handoffs** -- Requests handed to a quest thread stay there after a server restart.
- **Restart Server checks** -- Restart Server checks that the backend loads with installed dependencies before shutting down.
- **Shutdown keeps pending work** -- Server shutdown stops taking new work and finishes work it already accepted before exiting.
- **Build time** -- The sidebar build time uses the browser's time zone.
- **Dependency security updates** -- hono, sharp and shell-quote are updated for security advisories.

## 2026-10-03

### Added

- **Markdown reports** -- `takode report` publishes a Markdown file as a fixed snapshot in the chat. Passages can be commented on and the comments sent to the session or its worker, with drafts kept across reloads.

## 2026-10-02

### Fixed

- **Quest detail editing** -- Quest details loaded on demand stay editable.

## Earlier history

Changes from September 2026 are in the [September 2026 changelog](docs/changelog/2026-09.md), changes from August 2026 are in the [August 2026 changelog](docs/changelog/2026-08.md), changes from July 2026 are in the [July 2026 changelog](docs/changelog/2026-07.md), and changes from April 10 to June 30, 2026 are in the [April to June 2026 changelog](docs/changelog/2026-04-to-06.md).
