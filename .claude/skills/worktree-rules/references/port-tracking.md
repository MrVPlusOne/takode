# Retain review history and track a port

Use the tracking helper for new private Work. It records review refs and source/target relationships; normal Git commands still perform the rebase, squash, and cherry-pick. It never rewrites an already-landed commit or pushes a branch.

A delivery is one accepted batch ported to the selected target. Cohesive implementation, tests, and review fixes normally become one final commit. Keep independent meaningful changes as separate groups. Later fixes after an earlier port form another delivery, even in the same quest.

## 1. Retain the reviewed private range

First resolve/check the selected target using the main skill. Refresh the relevant remote knowledge for a remote-backed target. Establish the exact private base and commit range from this Work's provenance and prior port receipts. A remote-tracking ref's absence or one matching author is not proof of privacy. Do not include published, mixed-ownership, unrelated, or uncertain commits.

```bash
takode port prepare q-N --base <private-base-sha> --confirm-private
```

`--confirm-private` asserts your verified scope; it is not new user authorization. Preparation requires a clean worker tree, a linear range, and the configured target. It rejects known landed source/review commits, remote-reachable commits, mixed authors, and bypasses of an unresolved earlier preparation. Unsupported cases keep their original commits and require an explicit resolved plan.

Save the returned preparation ID. The default is one cohesive group. To retain meaningful separate final commits, pass their reviewed group tips in order:

```bash
takode port prepare q-N --base <private-base-sha> --group-tips <group-one-tip>,<group-two-tip> --confirm-private
```

The final group must end at worker HEAD. Preparation retains the original commits under create-only `refs/takode/review/<opaque-id>/...` refs in the common repository. It does not change branch history.

## 2. Rebase, review, and package

Rebase only the verified private suffix onto the selected target, in the worker checkout. Use the recorded private base rather than replaying an already-ported prefix with different cherry-picked SHAs:

```bash
git rebase --onto <target-branch> <private-base-sha>
```

Review conflict resolutions and integration changes. If the base or reviewed SHAs changed, refresh the retained series explicitly:

```bash
takode port prepare q-N --base <new-base-sha> --previous <preparation-id> --confirm-private
```

Repeat `--group-tips` with the new group tips when preserving multiple groups. Use the new returned preparation ID. Earlier review snapshots remain retained.

After review, squash each accepted cohesive group with normal Git. For one group covering the complete prepared suffix, the usual form is:

```bash
git reset --soft <prepared-base-sha>
git commit --file <commit-message-file>
```

Always soft-reset to a SHA your commits are built on, never to a remote-tracking name like `origin/<BASE_BRANCH>`: that ref can move under you, and the squash would then silently undo whatever landed in between (see the landing-queue step in the main skill). For multiple groups, use normal interactive rebase to preserve the declared group boundaries. Never bypass commit hooks. Do not mix content changes into packaging; review any new content first. Keep authored/signature or other meaningful boundaries when squashing would misrepresent them.

Then validate the replacement commits against the retained review:

```bash
takode port seal q-N <preparation-id> --commits <final-worker-sha>,<another-final-worker-sha>
```

Sealing requires one commit per group, the expected parent chain, exact per-group resulting-tree equality, and the current target base. It retains the sealed worker commits too, so a changed cherry-pick SHA does not lose its source after cleanup.

Before landing, inspect `takode port status q-N <preparation-id>` and report only its remaining sealed worker commits under **Pending port**. Already-landed groups stay out of that pending batch. Before sealing, remaining review-group tips are provisional review evidence, not final delivery commits. Follow the Work assignee brief's Delivery-batch reporting rules for comparison meaning and historical reports.

## 3. Port and record each landing

Check the target again and perform the existing chronological cherry-picks. For a classic remote-backed port this happens while holding the port lease and after the worktree gate, as the main skill describes; prepare and seal only after taking that lease and rebasing, so the target cannot advance under a sealed preparation. Immediately record each successful target SHA before any subsequent port or cleanup:

```bash
git -C <selected-target-checkout> cherry-pick <final-worker-sha>
takode port landed q-N <preparation-id> --source <final-worker-sha> --target <resulting-target-sha>
takode port status q-N <preparation-id>
```

The helper verifies target ancestry, the landed prefix, and the resulting tree. After unrelated target advancement, it may accept an already-performed port only when every changed path, file mode, and before/after blob is identical to the sealed change. This supports disjoint intervening work without using patch similarity; shared-file integration changes remain uncertain and require review. It distinguishes `retained`, `needs-rebase`, `ready-to-port`, `partial`, `landed`, `uncertain`, and `superseded`. Before sealing, remaining entries are review-group tips, not commands to cherry-pick. After sealing, they are exact prepared commits. Read the state and next action together.

A successful target write is a boundary even if validation, push, or metadata recording later fails. The original source SHA may differ from the target SHA. A missing receipt is not evidence that no write happened. If the target advanced after sealing or a partial port changed base, stop further rewriting and reconcile the actual history/receipts; this helper deliberately does not guess equivalence across that uncertainty. Do not erase a journal, discard refs, or start another preparation to bypass it. Preserve any additional worker HEAD changes before reset/cleanup.

## 3a. With the landing queue

On the landing-queue path (see the main skill) you do not cherry-pick or run `landed` yourself. Prepare and seal right before `takode land submit`, and pass `--preparation <id>`. The landing run cherry-picks your sealed commits onto the other waiting changes, so the target usually moves between your seal and the landing; that is expected and does not strand the preparation:

- When the change lands, Takode records each receipt itself, with the queue's landing record as proof, before it attaches the landed commits as the Work delivery. Keep the worktree that holds the preparation until the quest completes: the receipts are written there (without it, the landed commits are recorded without their review provenance and your leader is told). When an earlier change in the same batch touched one of your files, your target commit's file changes differ from the sealed ones; the queue's record of a conflict-free cherry-pick inside a gated, pushed batch is accepted for exactly that receipt, which is marked *integrated* in `takode port status` instead of being refused.
- If your entry bounced or you withdrew it, the queue proves nothing of it landed, so `takode port prepare --previous <id>` accepts the rebased range even though the target advanced after sealing.

Outside the queue the byte-identical rule below is unchanged.

## 4. Verify, publish, and attach delivery evidence

Follow the main skill's remaining gate and publication rules (a remote-backed port was already gated before landing), then perform the normal sync/post-sync checks. Only final target commits enter normal quest code evidence; original review increments remain separate.

```bash
takode board work-to-memory q-N --work-note <index> --commits <target-sha>,<another-target-sha> --preparation <preparation-id>
```

If a specifically authorized earlier delivery is ready while Work must continue, record it without advancing the phase:

```bash
takode board record-work-delivery q-N --work-note <index> --commits <target-sha> --preparation <preparation-id>
```

Both use the guarded owner/Work-note/checkpoint/target evidence path. The later Work-to-Memory transition still requires current evidence and must include subsequent Work. Old deliveries cannot prove new changes. Do not use `--no-code` for a Work occurrence that already recorded tracked changes.

The response supplies an exact delivery ID; `quest show q-N --sections metadata` also lists recent delivery IDs for recovery. Read-only `takode port status` remains available after Work, subject to the journal’s actor/branch/target checks. Include it in the Work handoff with the ordered target SHAs. Leaders obtain stable response chips with:

```bash
quest commit-links q-N --delivery <delivery-id>
```

The optional `--commits` subset selects only commits inside that recorded delivery. The command labels its explicit delivery batch and authors its links; it never sends a message, mutates evidence, or displays today's whole mutable commit list in an old response. Use the ID returned for this landing when introducing new work. Older IDs remain valid for inspecting historical batches. Never fabricate delivery IDs or backfill historical provenance.

Review and sealed refs survive worker reset/removal. They consume local disk, are not backed up by ordinary push, and have no new automatic expiry. Viewing unavailable evidence must remain honest. Never use the invalid-evidence replacement command as a normal many-to-one squash mechanism.

## Independent published targets

An explicitly approved publication may use a separate checkout and remote branches instead of the session's inherited integration target. Do not move that publication onto an unrelated leader branch or push it again to fix internal recording. Keep the publication receipts and original review history. The inherited-target preparation workflow above remains for actual ports; do not manufacture preparation receipts for an independent publication.

The assigned leader can record an already-authorized target for the current worker and Work occurrence:

```bash
takode board approve-delivery-target q-N --target-file /tmp/delivery-target.json
```

The JSON separates publication receipts (`refs`) from the complete ordered final Work commit set (`commitShas`). Establish the set from the accepted Work and publication/landing receipts: include every relevant final target commit, including substantive implementation and follow-up fixes; exclude unrelated ancestors and discarded pre-squash increments. Do not substitute a branch head or automatically expand its ancestry. A head proves where publication landed, not which commits comprise the Work.

```json
{
  "checkoutPath": "/absolute/independent-checkout",
  "remote": "origin",
  "repositoryUrl": "https://example.com/team/project.git",
  "refs": [
    { "ref": "refs/heads/user/change", "sha": "<published head SHA>" }
  ],
  "commitShas": ["<implementation SHA>", "<follow-up SHA>", "<final correction SHA>"]
}
```

`checkoutPath` names a checkout on the machine holding the worker's port target: for a worker whose target is on a remote host, a path on that host. Takode runs the Git checks there. Use full lowercase SHAs and a unique list of 1-100 final commits. The leader reviews completeness and relevance against the Work evidence; Git verifies each selected commit exists and is reachable from the approved published branches as they are on the remote now. The approval binds both lists. The `refs` SHAs record the heads the leader saw, not a pin: when others land on a branch after approval (a busy main or merge queue), the approval stays valid while the branch still contains every approved commit, and is refused only when a branch is gone or rewritten without them. This command records existing approval; it does not grant permission for new external operations, infer authorship or move/push any ref. Only the leader owning the unique active assignment can approve. Approval alone does not attach code evidence.

The worker supplies the returned approval ID and exactly `commitShas` in its approved order, not the `refs` head list:

```bash
takode board work-to-memory q-N --work-note <index> --commits <implementation-sha>,<follow-up-sha>,<final-correction-sha> --delivery-target <approval-id>
```

A specifically authorized earlier delivery can use the same flags with `record-work-delivery`. Do not combine `--delivery-target` with `--no-code`. Worker ownership, current Work note, checkpoint, feedback and transition guards still apply; the published branches are read again and every approved commit must still be reachable from them before evidence is recorded; a branch head missing from the checkout is fetched as objects only, writing no ref. The delivery records the heads it verified, which may be ahead of the approved ones; do not ask for a fresh approval just because the branch moved on. Newly recorded batches contain only selected commits not already recorded; earlier delivery links remain fixed, and retries do not republish old batches as new. The descriptor preserves the approved commit set and every ref with its verified head, with the final listed branch as the delivery's primary branch. An existing session can use this path without rebinding its inherited target.

### Work spanning several repositories

When one quest's Work lands in more than one repository (for example code on the inherited target plus a skill in a personal skills repo, or two published repos), record it all in one call. The leader approves one target per published repository; a target file holding a JSON list approves them together, each with its own approval ID, and records none unless all verify:

```bash
takode board approve-delivery-target q-N --target-file /tmp/delivery-targets.json   # [ {...code repo...}, {...skills repo...} ]
```

The worker names every approval and lists all of the Work's commits:

```bash
takode board work-to-memory q-N --work-note <index> --commits <code-sha-1>,<code-sha-2>,<skill-sha> --delivery-target <skills-approval-id>
```

Each approval takes its own commits out of `--commits`; they must be its complete approved set in order, exactly as with a single target. The commits left over are the inherited target's delivery, verified as an ordinary port (with `--preparation` when port tracking was used). Every repository is verified before anything is recorded, and each becomes its own delivery with its own commit links (`quest commit-links q-N --delivery <id>` per delivery). A commit claimed by two approvals is rejected. With `--landing-entry`, `--commits` lists only the approvals' commits; the entry carries the inherited target's. `--delivery-target` takes a comma-separated list or may repeat.

Recover approval IDs with `takode board delivery-targets q-N`; the compact view distinguishes ref and commit counts, and `--target <approval-id>` reveals the complete persisted descriptor. Approvals are immutable and scoped to their leader, worker and Work occurrence. A changed assignment, new Work occurrence, different repository, different branch names or changed commit set requires a fresh leader approval (a branch that only moved forward does not) within the existing authorized scope. Preserved head-only approvals have no complete-set authority for new recording: obtain a fresh approval instead of rewriting them. Historical deliveries and their fixed links remain unchanged. Read-only range browsing is historical inspection, not a recording substitute or backfill. This path does not repair terminal Journey routing or old live quest records automatically.

A target mismatch requires reconciling the intended repository/refs; a remote-read failure requires restoring access and repeating read-only verification. Neither means successful publication was undone. Retain the independent checkout/objects for later diffs; this path does not import, retain, or backfill private port-review refs into a separate clone. Missing objects remain honestly unavailable.
