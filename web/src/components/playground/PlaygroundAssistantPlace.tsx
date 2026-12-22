import type { AssistantStatus } from "../../../shared/assistant-status.js";
import type { SessionAttentionReason } from "../../../shared/session-attention-projection.js";
import { AssistantPlaceRow } from "../AssistantPlace.js";
import { Card, Section } from "./shared.js";

const STATES: Array<{
  label: string;
  status: AssistantStatus;
  attention?: SessionAttentionReason;
  current?: boolean;
}> = [
  { label: "Working as it should", status: { paused: false } },
  {
    label: "Its conversation is open",
    status: { paused: false },
    current: true,
  },
  {
    label: "An unread reply to the user",
    status: { paused: false },
    attention: "review",
  },
  { label: "Paused by the user", status: { paused: true } },
  {
    label: "Its last turn failed",
    status: {
      paused: false,
      failing: { retryAt: Date.now() + 5 * 60_000, started: true },
    },
  },
  {
    label: "It could not start",
    status: {
      paused: false,
      failing: { retryAt: Date.now() + 5 * 60_000, started: false },
    },
  },
];

/** The assistant's fixed row in the sessions panel, in every state it names and both layouts. */
export function PlaygroundAssistantPlace() {
  return (
    <Section
      title="Assistant's Place"
      description="The assistant's fixed row: at the bottom of the sessions panel in the Sessions view, last under Leaders in the Threads view. It speaks up only when the Threads list isn't being kept up; hover it for what a state means."
    >
      <div className="grid max-w-3xl gap-3 sm:grid-cols-2">
        {STATES.map(({ label, status, attention, current }) => (
          <Card key={label} label={label}>
            <div className="bg-cc-sidebar p-2">
              <AssistantPlaceRow status={status} attention={attention} current={!!current} />
              <AssistantPlaceRow status={status} attention={attention} current={!!current} amongLeaders />
            </div>
          </Card>
        ))}
      </div>
    </Section>
  );
}
