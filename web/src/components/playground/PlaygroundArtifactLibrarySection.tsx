import type { ChatMessage } from "../../types.js";
import {
  formatArtifactPlaceholder,
  type ArtifactMessageMarker,
  type ArtifactSummary,
} from "../../../shared/artifact-library.js";
import { MessageBubble } from "../MessageBubble.js";
import { DraftPostCard } from "../DraftPostCard.js";
import { RedrawnImage } from "../inline-local-images.js";
import { MarkdownContent } from "../MarkdownContent.js";
import { ArtifactCard } from "../library/ArtifactThumbnail.js";
import { Card, Section } from "./shared.js";

const POST: ArtifactMessageMarker = {
  id: "playground-post",
  kind: "post",
  title: "T7 thread update",
  version: 2,
  versionCount: 3,
};

/** An older version: the server sent the collapsed placeholder instead of its drafts. */
const OLDER_VERSION_MESSAGE: ChatMessage = {
  id: "playground-artifact-older",
  role: "assistant",
  timestamp: 0,
  content: `Here's the update, split into three messages. Attach the eval figure to the second and the training figure to the third.\n\n${formatArtifactPlaceholder(POST)}`,
};

/** The newest version: its drafts, a title header (not shown or copied) and its Library link in the card header. */
const NEWEST_VERSION_MESSAGE: ChatMessage = {
  id: "playground-artifact-newest",
  role: "assistant",
  timestamp: 0,
  content: [
    "Here's the T7 progress figure, and the update with it in the first message:",
    "",
    "````draft",
    "title: T7 thread update",
    "---",
    "Quick T7 update (T7 at step ~165, 256K twin at step ~94):",
    "",
    "| Eval | Start | T7 now (iter) |",
    "| --- | --- | --- |",
    "| SB Pro hard | 0.451 | 0.618 (160) |",
    "| DeepSWE v1.1 | 0.159 | 0.230 (152) |",
    "````",
    "",
    "```draft",
    "384K vs 256K twin, evals by checkpoint (attached): so far the twin tracks T7 on every eval.",
    "```",
  ].join("\n"),
  metadata: { artifacts: [{ ...POST, version: 3 }] },
};

/** An earlier copy of the newest version, which a later message sent again unchanged. */
const REPEATED_VERSION_MESSAGE: ChatMessage = {
  id: "playground-artifact-repeated",
  role: "assistant",
  timestamp: 0,
  content: `Here's the DM reworked:\n\n${formatArtifactPlaceholder({ ...POST, version: 3, versionCount: 3, repeated: true })}`,
};

/**
 * A post with two replies and where to post it, revised: reply 1 edited (with its figure attached), a
 * reply dropped. The parts it kept unchanged were copied before, so their Copy buttons are dimmed.
 */
const THREAD_POST_MESSAGE: ChatMessage = {
  id: "playground-artifact-thread-post",
  role: "assistant",
  timestamp: 0,
  content: [
    "Here's the update, reworked around the 384K vs 256K comparison:",
    "",
    "```draft",
    "title: T7 status update before Wednesday",
    "to: [#ws-bc-coding thread](https://microsoft-ai.slack.com/archives/C0BJY99DVGC/p1793138032493319)",
    "---",
    ":update: T7 status ahead of Wednesday's discussion (T7 at step ~340, 256K twin at step ~380, both healthy)",
    "```",
    "",
    "```draft",
    "384K vs 256K: at equal problems trained the twin is level with or slightly ahead of T7 on every eval.",
    "",
    "attach: /home/coder/.companion/artifacts/coding-captain/t7-monitor/t7_vs_twin_evals_by_data.png",
    "```",
    "",
    "```draft",
    "FYI some T7 eval jobs slowed down overnight, but both have recovered.",
    "```",
  ].join("\n"),
  metadata: {
    artifacts: [
      {
        id: "playground-thread-post",
        kind: "post",
        title: "T7 status update before Wednesday",
        version: 2,
        versionCount: 2,
        changes: { parts: ["same", "edited", "same"], removed: [3] },
        copied: [0, 2],
        // Starred in the Library: its More menu offers Unstar.
        starred: true,
      },
    ],
  },
};

/** A revision that repeats only the part it changes; without its saved version, that part shows alone. */
const PART_REVISION_MESSAGE: ChatMessage = {
  id: "playground-artifact-part-revision",
  role: "assistant",
  timestamp: 0,
  content: [
    "Only the second message changes:",
    "",
    "```draft",
    "title: T7 status update before Wednesday",
    "part: 2",
    "---",
    "384K vs 256K: the twin is level with T7 on every eval, including DeepSWE (0.281 vs 0.288).",
    "```",
  ].join("\n"),
};

/**
 * A draft written in Slack's own syntax: the `<url|name>` link shows and copies as a real link, `•` and `◦`
 * lines as a real list, and the mention tokens, which can't become mentions by pasting, get a warning
 * outside what is copied.
 */
const SLACK_SYNTAX_MESSAGE: ChatMessage = {
  id: "playground-artifact-slack-syntax",
  role: "assistant",
  timestamp: 0,
  content: [
    "```draft",
    "title: Harder FV tasks branch",
    "---",
    "Thanks <@U09FAJKF4H0>! The harder tasks are on <https://github.com/org/repo/tree/jiayi/fv-harder-tasks|jiayi/fv-harder-tasks>, results in <#C01ABCDEF|eval-runs>.",
    "• Problems: 341 known results from graduate courses and research monographs",
    "    ◦ From a one-line lemma up to Brouwer's fixed-point theorem",
    "• Difficulty: between ProofNet and ArxivLean",
    "```",
  ].join("\n"),
};

/** A message mentioning artifacts with Takode artifact links (hover shows a card; click opens the Library). */
const LINK_MESSAGE: ChatMessage = {
  id: "playground-artifact-links",
  role: "assistant",
  timestamp: 0,
  content:
    "The newest numbers are in [T7 vs twin evals by training data](artifact:0f1e2d3c), and the version you posted was [T7 thread update](artifact:7a6b5c4d:v2).",
};

function sampleArtifact(overrides: Partial<ArtifactSummary>): ArtifactSummary {
  const at = Date.now();
  return {
    id: "playground-card",
    kind: "post",
    title: "T7 thread update",
    space: "MSI",
    sessionId: "playground-session",
    threadKey: "q-2713",
    createdAt: at,
    updatedAt: at,
    starred: false,
    versionCount: 1,
    latest: { n: 1, at, bytes: 0, kept: true, source: { sessionId: "s", messageId: "m", threadKey: "q-2713", at } },
    preview: "",
    ...overrides,
  };
}

/** Text kinds draw a miniature from the excerpt sent with the list; pictures come from cached thumbnails. */
const GALLERY_CARDS: ArtifactSummary[] = [
  sampleArtifact({
    id: "card-table",
    kind: "table",
    title: "4 PM T7 update: training is now clearly helping on the SWE benchmarks",
    excerpt:
      "| Benchmark | Start | T7 latest | Change |\n| --- | --- | --- | --- |\n| SWE-bench Verified | 0.512 | 0.574 | +0.06 |\n| SB Pro hard | 0.451 | 0.618 | +0.17 |\n| DeepSWE v1.1 | 0.159 | 0.230 | +0.07 |\n| TB 1015 | 0.38 | 0.41 | +0.03 |",
  }),
  sampleArtifact({
    id: "card-post",
    kind: "post",
    title: "T7 thread update",
    versionCount: 3,
    starred: true,
    excerpt:
      "Quick T7 update (T7 at step ~165, 256K twin at step ~94):\n\n- SB Pro hard 0.451 -> 0.618\n- DeepSWE 0.159 -> 0.230\n\nThe twin tracks T7 on every eval so far.",
  }),
  sampleArtifact({
    id: "card-report",
    kind: "report",
    title: "Why the SD@400 checkpoint scores lower on T7's 384K evals",
    excerpt:
      "# Why SD@400 scores lower\n\nThe gap comes from stricter grading, not the 384K context.\n\n## What we checked\n- Same problems, both graders\n- Rollouts past 256K only",
  }),
  sampleArtifact({
    id: "card-deck",
    kind: "deck",
    title: "Program verification evals in Lean and Rocq",
    versionCount: 5,
    // A presentation's excerpt is its first slide; a title slide is centred like on the stage.
    excerpt: "# Program verification evals in Lean and Rocq\n\n*Where the 77B stands, November 10*",
  }),
  sampleArtifact({
    id: "card-deck-content",
    kind: "deck",
    title: "Program-proof pilot: five tasks up close",
    excerpt: "## Five tasks, three outcomes\n\n- 2 proved outright\n- 2 proved after a hint\n- 1 still open",
  }),
];

export function PlaygroundArtifactLibrarySection() {
  return (
    <Section
      title="Artifact Library in the Feed"
      description="Drafts, reports, presentations, figures, visuals, tables and guided reviews are saved in the Library with versions. Messages can link to them with artifact: links, and the Library's gallery shows them as cards. A version a newer one replaced, or an earlier copy of a version sent again, collapses to one line whose content was not sent (Show loads it from the backend); the newest carries its Library link in the card header. A draft's title: header names it and is neither shown nor copied."
    >
      <Card label="Older version, collapsed">
        <div className="max-w-[640px]" data-testid="playground-artifact-older">
          <MessageBubble message={OLDER_VERSION_MESSAGE} sessionId="playground-session" />
        </div>
      </Card>
      <Card label="Post with replies: one card, where to post it, marks, attachment, removed reply, copied parts dimmed">
        <div className="max-w-[640px]" data-testid="playground-artifact-thread-post">
          <MessageBubble message={THREAD_POST_MESSAGE} sessionId="playground-session" />
        </div>
      </Card>
      <Card label="Attached figure regenerated at the same path after the draft: current picture, marked Redrawn">
        <div className="max-w-[640px]" data-testid="playground-artifact-redrawn-attachment">
          <DraftPostCard
            title="Model-checking datasets intro"
            parts={[
              {
                text: "The agent chooses its own abstraction: one real run, two models that both pass.",
                label: "Message",
                attachments: [{ path: "/home/coder/figs/own-abstraction.png" }],
              },
            ]}
            renderMarkdown={(text) => <MarkdownContent text={text} />}
            attachments={{
              render: () => (
                <RedrawnImage at={Date.UTC(2026, 11, 6, 20, 9)}>
                  <img src="/app-logo.png" alt="" className="max-h-80 max-w-full rounded-lg border border-cc-border" />
                </RedrawnImage>
              ),
              copySource: () => "/app-logo.png",
            }}
          />
        </div>
      </Card>
      <Card label="Revision naming one part (shown alone until its version loads)">
        <div className="max-w-[640px]" data-testid="playground-artifact-part-revision">
          <MessageBubble message={PART_REVISION_MESSAGE} sessionId="playground-session" />
        </div>
      </Card>
      <Card label="Draft in Slack's own syntax: link and bullets converted, mentions flagged">
        <div className="max-w-[640px]" data-testid="playground-artifact-slack-syntax">
          <MessageBubble message={SLACK_SYNTAX_MESSAGE} sessionId="playground-session" />
        </div>
      </Card>
      <Card label="Earlier copy of a version sent again, collapsed">
        <div className="max-w-[640px]" data-testid="playground-artifact-repeated">
          <MessageBubble message={REPEATED_VERSION_MESSAGE} sessionId="playground-session" />
        </div>
      </Card>
      <Card label="Artifact links (hover for a card; click opens the Library)">
        <div className="max-w-[640px]" data-testid="playground-artifact-links">
          <MessageBubble message={LINK_MESSAGE} sessionId="playground-session" />
        </div>
      </Card>
      <Card label="Gallery cards: table, post, report and presentation miniatures">
        <div className="grid max-w-[700px] grid-cols-2 gap-3 sm:grid-cols-3" data-testid="playground-artifact-cards">
          {GALLERY_CARDS.map((artifact) => (
            <ArtifactCard key={artifact.id} artifact={artifact} showKind showSpace={false} onOpen={() => {}} />
          ))}
        </div>
      </Card>
      <Card label="Newest version, Library link in the card header">
        <div className="max-w-[640px]" data-testid="playground-artifact-newest">
          <MessageBubble message={NEWEST_VERSION_MESSAGE} sessionId="playground-session" />
        </div>
      </Card>
    </Section>
  );
}
