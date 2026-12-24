import { useEffect } from "react";
import { useStore } from "../../store.js";
import type { TurnProgress } from "../../../shared/message-progress.js";
import type { ActiveTurnRoute, ChatMessage, PendingCodexInput, PendingUserUpload, SessionState } from "../../types.js";
import { MessageBubble } from "../MessageBubble.js";
import { PendingMessages } from "../PendingMessages.js";
import { TurnLinePlace } from "../TurnLine.js";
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

/** Delivered messages while the session works, each in a session of its own: `label` is its id. */
const TAKEN_UP: ReadonlyArray<{
  label: string;
  content: string;
  progress: TurnProgress;
  route?: ActiveTurnRoute;
  fromLeader?: boolean;
}> = [
  {
    label: "Delivered to a leader that is on it, or still working after its first answer",
    content: "Approved. Start both, and show me screenshots at the checkpoint.",
    progress: { step: "worker", messages: [] },
  },
  {
    label: "Delivered while the leader works in another thread",
    content: "Could the search button also sit next to Next?",
    progress: {
      step: "worker",
      messages: [
        {
          messageId: "Delivered while the leader works in another thread",
          step: "queued",
          behind: { threadKey: "q-41", questId: "q-41" },
        },
      ],
    },
  },
  {
    label: "Nothing waiting here, and the leader is busy in another thread",
    content: "Looks good, thanks.",
    progress: { step: "tell-worker", messages: [] },
    route: { threadKey: "q-41", questId: "q-41" },
  },
  {
    label: "A leader's message to its worker",
    content: "Work on the search button. Start with the phone layout.",
    progress: { step: "tests", messages: [] },
    fromLeader: true,
  },
];

function takenUpMessage({ label, content, fromLeader }: (typeof TAKEN_UP)[number]): ChatMessage {
  return {
    id: label,
    role: "user",
    content,
    timestamp: SENT_AT,
    ...(fromLeader
      ? { agentSource: { sessionId: "5e55a0b1-0000-4000-8000-000000000000", sessionLabel: "#12 Leader" } }
      : {}),
  };
}

/** The pending-message states drawn on their own, outside a seeded feed. */
export function PlaygroundPendingMessageStates() {
  useEffect(() => {
    const connectionStatus = new Map(useStore.getState().connectionStatus);
    connectionStatus.set(SESSION_ID, "connected");
    useStore.setState({ connectionStatus });
    useStore.getState().addSession({ session_id: SESSION_ID, isOrchestrator: true } as SessionState);
    for (const { label, progress, route, fromLeader } of TAKEN_UP) {
      const store = useStore.getState();
      store.addSession({ session_id: label, isOrchestrator: !fromLeader, turn_progress: progress } as SessionState);
      store.setActiveTurnRoute(label, route ?? { threadKey: "main" });
      useStore.setState({ streamingStartedAt: new Map(store.streamingStartedAt).set(label, SENT_AT) });
    }
  }, []);
  return (
    <Section
      title="Pending Messages"
      description="A message not yet delivered shows as the bubble it becomes, at the end of the feed: same backing, size and place, with only its content muted and its status and actions in a pill on its lower edge, so nothing moves when it lands. The common case is one queued Codex message; a local send awaiting the server says Sending, or Waiting for connection while disconnected, and goes out once the connection is back; failures offer Retry and Edit; the first message of a new day already shows that day's divider. Under the newest delivered message, the pill says what the session is doing right now, in Takode's words."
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
        {TAKEN_UP.map((item) => (
          <Card key={item.label} label={item.label}>
            <div className="max-w-3xl rounded-xl border border-cc-border bg-cc-bg px-2 pb-6 pt-4 sm:px-4">
              <TurnLinePlace messages={[takenUpMessage(item)]} isLeader={!item.fromLeader}>
                <MessageBubble
                  message={takenUpMessage(item)}
                  sessionId={item.label}
                  showTimestamp
                  onSelectThread={() => {}}
                />
              </TurnLinePlace>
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
