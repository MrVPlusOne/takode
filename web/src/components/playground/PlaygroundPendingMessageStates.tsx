import { useEffect } from "react";
import { useStore } from "../../store.js";
import type { MessageProgress } from "../../../shared/message-progress.js";
import type { PendingCodexInput, PendingUserUpload, SessionState } from "../../types.js";
import { MessageBubble } from "../MessageBubble.js";
import { PendingMessages } from "../PendingMessages.js";
import { Card, Section } from "./shared.js";

const SESSION_ID = "playground-pending-message-states";
/** Has no connection, so its local sends wait for one. */
const OFFLINE_SESSION_ID = "playground-pending-message-states-offline";
const SENT_AT = Date.now() - 24_000;
const PIXEL_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z1WQAAAAASUVORK5CYII=";

const SINGLE_QUEUED: PendingCodexInput[] = [
  {
    id: "playground-single-queued",
    content: "Also make the picker remember the last mic per device, and keep the old Settings reset working.",
    timestamp: 1,
    cancelable: true,
  },
];

const SENDING: PendingUserUpload[] = [
  {
    id: "playground-sending",
    content: "Compare this screenshot with the current mobile header state.",
    timestamp: 1,
    stage: "delivering",
    images: [
      {
        id: "playground-sending-image",
        name: "attachment-1.png",
        base64: PIXEL_PNG,
        mediaType: "image/png",
        status: "ready",
        prepared: { imageRef: { imageId: "playground-sending-image", media_type: "image/png" }, path: "/tmp/a.png" },
      },
    ],
  },
];

const FAILED_LOCAL: PendingUserUpload[] = [
  {
    id: "playground-failed-local",
    content: "Shorten this oversized request before sending it again.",
    timestamp: 1,
    stage: "failed",
    error: "The server couldn't accept this message",
    images: [],
    prepared: { deliveryContent: "Shorten this oversized request before sending it again.", imageRefs: [] },
  },
];

const TAKEN_UP: ReadonlyArray<{ label: string; content: string; progress: Omit<MessageProgress, "messageId"> }> = [
  {
    label: "Delivered to a leader that is on it",
    content: "Approved. Start both, and show me screenshots at the checkpoint.",
    progress: { step: "worker" },
  },
  {
    label: "Delivered while the leader works in another thread",
    content: "Could the search button also sit next to Next?",
    progress: { step: "queued", behind: { threadKey: "q-41", questId: "q-41" } },
  },
];

/** The pending-message states drawn on their own, outside a seeded feed. */
export function PlaygroundPendingMessageStates() {
  useEffect(() => {
    const connectionStatus = new Map(useStore.getState().connectionStatus);
    connectionStatus.set(SESSION_ID, "connected");
    useStore.setState({ connectionStatus });
    useStore.getState().addSession({
      session_id: SESSION_ID,
      isOrchestrator: true,
      leader_message_progress: TAKEN_UP.map(({ label, progress }) => ({ messageId: label, ...progress })),
    } as SessionState);
  }, []);
  return (
    <Section
      title="Pending Messages"
      description="A message not yet delivered shows as the bubble it becomes, at the end of the feed: same backing, size and place, with only its content muted and its status and actions in a pill on its lower edge, so nothing moves when it lands. The common case is one queued Codex message; a local send awaiting the server says Sending, or Waiting for connection while disconnected, and goes out once the connection is back; failures offer Retry and Edit; the first message of a new day already shows that day's divider. Once a leader has the message, the pill says what it is doing, in Takode's words, until it writes in that thread."
    >
      <div className="space-y-4">
        <Card label="One queued Codex message">
          <PendingState codexInputs={SINGLE_QUEUED} />
        </Card>
        <Card label="Sending, awaiting server acknowledgement">
          <PendingState uploads={SENDING} />
        </Card>
        <Card label="Delivered, while its new thread still loads (looks as it will once loaded)">
          <PendingState uploads={SENDING.map((upload) => ({ ...upload, stage: "delivered" }))} />
        </Card>
        <Card label="Local send while disconnected">
          <PendingState uploads={SENDING} sessionId={OFFLINE_SESSION_ID} />
        </Card>
        <Card label="Local send rejected by the server">
          <PendingState uploads={FAILED_LOCAL} />
        </Card>
        <Card label="First message of a new day">
          <PendingState codexInputs={SINGLE_QUEUED} previousTimestamp={-24 * 60 * 60 * 1000} />
        </Card>
        {TAKEN_UP.map(({ label, content }) => (
          <Card key={label} label={label}>
            <div className="max-w-3xl rounded-xl border border-cc-border bg-cc-bg px-2 pb-6 pt-4 sm:px-4">
              <MessageBubble
                message={{ id: label, role: "user", content, timestamp: SENT_AT }}
                sessionId={SESSION_ID}
                showTimestamp
              />
            </div>
          </Card>
        ))}
      </div>
    </Section>
  );
}

function PendingState({
  sessionId = SESSION_ID,
  uploads = [],
  codexInputs = [],
  previousTimestamp,
}: {
  sessionId?: string;
  uploads?: PendingUserUpload[];
  codexInputs?: PendingCodexInput[];
  /** The newest message above the pending ones; a different day shows a day divider. */
  previousTimestamp?: number;
}) {
  return (
    <div className="max-w-3xl rounded-xl border border-cc-border bg-cc-bg px-2 pb-6 pt-4 sm:px-4">
      <PendingMessages
        sessionId={sessionId}
        uploads={uploads}
        codexInputs={codexInputs}
        previousTimestamp={previousTimestamp}
      />
    </div>
  );
}
