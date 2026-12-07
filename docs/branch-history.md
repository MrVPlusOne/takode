# Branch History Rewrites

Published history on `main` and `jiayi` is normally never rewritten. This page
records the exceptions, so anyone with a local branch can move it onto the new
history.

## `jiayi`, December 6, 2026

The last 10 commits on `jiayi` (from `995eff359` to `4a8b87cb8`) were rewritten
to remove two screenshots that had been committed by mistake
(`web/threads-leader-dark.png` and `web/threads-leader2-dark.png`). Nothing else
changed: every rewritten commit keeps its message, author, dates and all its
other changes, and the files at the tip are the same as before. The last
rewritten commit's message still mentions three removed screenshots; in the new
history it removes only `screenshot.png`, because the other two were never
added. The commit "chore(history): mark the rewrite of jiayi's last 10 commits"
follows them and marks the point.

`main` was not rewritten and stays an ancestor of `jiayi`. If you only use
`main`, you need to do nothing.

### Moving a local branch

If your branch, or a worktree's branch, was based on `jiayi` before this
rewrite, move your own commits onto the new `jiayi` with:

```bash
git fetch origin
git rebase --onto origin/jiayi 4a8b87cb8d3a8708d0fbac3ca3fb697afa79cbc1 <branch>
```

This replays only the commits your branch has that the old `jiayi` tip
(`4a8b87cb8…`) does not, wherever the branch started. A branch with no local
commits simply moves to the new tip.

Do not run a plain `git rebase origin/jiayi` or `git merge origin/jiayi` on a
branch that contains the old commits: Git would replay or merge the old copies
and bring the removed screenshots back.

### Old to new commits

| Old commit | New commit | Subject |
| --- | --- | --- |
| `995eff359d99193b5aa940de812454d89a2d4997` | `bbb09c12a2ea8f0c2aed2fd75c255ca128ed6e11` | feat(sidebar): show leaders' session card in the Threads view and trim raw IDs from it |
| `5f62f8c07a14252cd155852ec332027a90a4be12` | `d8d6e09799aa3135ececf8184638b797e4144270` | feat(session-info): show session IDs and created time in one row of the details panel |
| `75e380fdd866561fa097bf2694ea9bd3c6791347` | `4f1f504b37b705571ac4945a40abbb4f7d0fbb4e` | fix(feed): the waited-on quests card gets paper over a scenic painting |
| `3ddc4afad925cdcd64201393ca46746387673d60` | `495f3e8db83b60544609528bcd187608edce4d8d` | docs(orchestration): keep quest records current whenever the user changes a quest's scope |
| `1a23a8c4f006add7db40db6f5b7f7b4dca1e8d0a` | `782e5301d32c9455423e8cc164e18b6e02dfb550` | feat(visuals): agents draw the subject in free-form HTML/SVG; iPhones run scripted visuals in their own tab |
| `d600691c64b4faa528491aa27c34cf7bc3103cf5` | `42356cf723e6c8b68bcc7b3417450c2c15cf5996` | feat(guided-review): list checked and summarized changes on the overview, keep the wrap-up for answers |
| `3cbbaa9829fec03dd8fe3ce87417d1eb8f27cf14` | `8bc413203af26a6ec9adeaf59ca10117a499909f` | fix(delivery): keep delivery target approvals valid when the published branch moves on |
| `99eeb2e900981e1d9fdbb86ac3f30f5222df3c80` | `e04f08004dec70fdb10e45069a7337cb5932f977` | fix(feed): draft attachment previews show the file as it is now after it is rewritten in place |
| `4cd058280eced1a4f6f9d66c0fa94e01ce280c37` | `d1b85144df7b3960ccb9b5197dce2bb81858a310` | fix(landing): bounce a change the remote or a push hook refuses instead of retrying it forever |
| `4a8b87cb8d3a8708d0fbac3ca3fb697afa79cbc1` | `c63673c2dcc2d1af98c9404a9b7a1fd23bcdf873` | chore(repo): replace internal names, hosts and paths with generic stand-ins |
