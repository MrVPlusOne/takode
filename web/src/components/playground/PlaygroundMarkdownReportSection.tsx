import { useState } from "react";
import { makeMarkdownReportFixture, makeSharedDraftFixture } from "../../../shared/test-fixtures/markdown-report.js";
import { normalizeHistoryMessageToChatMessages } from "../../utils/history-message-normalization.js";
import { useTextSelection } from "../../hooks/useTextSelection.js";
import { useStore } from "../../store.js";
import { MessageBubble } from "../MessageBubble.js";
import { ComposerAnnotations } from "../ComposerAnnotations.js";
import { SelectionContextMenu } from "../SelectionContextMenu.js";
import type { ChatMessage } from "../../types.js";

const report = makeMarkdownReportFixture();
const [message] = normalizeHistoryMessageToChatMessages(report, 0);
const sharedDraft = makeSharedDraftFixture();
const [sharedDraftMessage] = normalizeHistoryMessageToChatMessages(sharedDraft, 1);
sharedDraftMessage.metadata = {
  ...sharedDraftMessage.metadata,
  artifacts: [{ id: "artifact-draft", kind: "post", title: "Cache rollout update", version: 3, versionCount: 3 }],
};

// A worker's report a leader shared: the report card, naming the worker it came from.
const sharedReport = {
  ...makeMarkdownReportFixture(),
  id: "shared-report-fixture",
  content: "# Print results\n\nThe second print held its dimensions.",
  sharedReport: { artifactId: "artifact-report", version: 2, sessionId: "report-worker", sessionNum: 7 },
};
const [sharedReportMessage] = normalizeHistoryMessageToChatMessages(sharedReport, 2);

// A report in the Library and the short answer beside it, whose links preview and open its sections.
const linkedReport = {
  ...makeMarkdownReportFixture(),
  id: "linked-report-fixture",
  content: [
    "# Garden planner: where it stands",
    "",
    "**In one sentence:** the first plan can be drawn, saved and printed, and the frost warning works.",
    "",
    "## What the task is",
    "",
    "The planner takes the size of a bed and suggests which vegetables fit beside each other.",
    "",
    "## Five concrete examples",
    "",
    "Example 1, a herb box: 6 of 6 plants fit. Example 2, a long bed: the beans end up in the shade.",
    "",
    "## Open decisions",
    "",
    "1. Ask the seed shop to share its calendar. 2. Build the rain check after the first season.",
    "",
    "## Appendix: every bed",
    "",
    "| Bed | Plants that fit |\n| --- | --- |\n| Herb box | 6 of 6 |",
  ].join("\n"),
};
const [linkedReportMessage] = normalizeHistoryMessageToChatMessages(linkedReport, 3);
linkedReportMessage.metadata = {
  ...linkedReportMessage.metadata,
  artifacts: [{ id: "5ec7105e-0000", kind: "report", title: "Garden planner", version: 2, versionCount: 2 }],
};
const shortAnswer: ChatMessage = {
  id: "linked-report-answer",
  role: "assistant",
  timestamp: linkedReport.timestamp + 1,
  content:
    "**The first plan works; you can decide from this alone.** " +
    "Two decisions are open:\n\n" +
    "1. **Seed calendar:** ask the shop first, then try 3 beds. " +
    "[Basis](<artifact:5ec7105e#Open decisions>)\n" +
    "2. **Rain check:** wait for the first season. " +
    "[Examples it would catch](<artifact:5ec7105e#Five concrete examples>)",
};

export function PlaygroundMarkdownReportSection() {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const selection = useTextSelection({ current: root });
  const draft = useStore((state) => state.composerDrafts.get(report.source.sessionId));
  return (
    <section id="markdown-reports" className="space-y-4 scroll-mt-24" data-testid="playground-markdown-reports">
      <h2 className="text-lg font-semibold">Saved Markdown reports</h2>
      <p className="text-sm text-cc-muted">
        Select a passage to add a comment. Comments go to this session. This preview does not send messages.
      </p>
      <div ref={setRoot} data-annotation-preview-session={report.source.sessionId} className="space-y-3">
        <div data-message-id={report.id} data-message-role="assistant">
          <MessageBubble message={message} sessionId={report.source.sessionId} />
        </div>
        <SelectionContextMenu selection={selection} sessionId={report.source.sessionId} onClose={selection.dismiss} />
        <ComposerAnnotations sessionId={report.source.sessionId} threadKey={report.threadKey} />
        {draft?.annotations?.length ? (
          <p className="text-xs text-cc-muted">{draft.annotations.length} saved comment(s).</p>
        ) : null}
      </div>
      <h3 className="text-sm font-semibold">A worker's draft shared into a thread</h3>
      <div data-message-id={sharedDraft.id} data-message-role="assistant" data-testid="playground-shared-draft">
        <MessageBubble message={sharedDraftMessage} sessionId={sharedDraft.source.sessionId} />
      </div>
      <h3 className="text-sm font-semibold">A report with the short answer beside it, linking its sections</h3>
      <div className="space-y-2" data-testid="playground-report-section-links">
        <div data-message-id={linkedReport.id} data-message-role="assistant">
          <MessageBubble message={linkedReportMessage} sessionId={linkedReport.source.sessionId} />
        </div>
        <div data-message-id={shortAnswer.id} data-message-role="assistant">
          <MessageBubble message={shortAnswer} sessionId={linkedReport.source.sessionId} />
        </div>
      </div>
      <h3 className="text-sm font-semibold">A worker's report shared into a thread</h3>
      <div data-message-id={sharedReport.id} data-message-role="assistant" data-testid="playground-shared-report">
        <MessageBubble message={sharedReportMessage} sessionId={sharedReport.source.sessionId} />
      </div>
    </section>
  );
}
