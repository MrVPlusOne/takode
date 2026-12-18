import { useState } from "react";
import { SideChatTitleBar, type ChatChoice } from "../library/ArtifactConversation.js";
import { Card, Section } from "./shared.js";

const WORKER: ChatChoice = { sessionId: "worker", name: "#3911 Game reproduction RL task design", relation: "wrote" };
const SHARER: ChatChoice = { sessionId: "sharer", name: "#2957 DevBox takode", relation: "shared" };
const LEADER: ChatChoice = { sessionId: "leader", name: "#2851 Takode leader", relation: "leads" };

/**
 * The title bar of an artifact's side chat (a report open in its own window or the Library): who the
 * chat is with, and with other sessions tied to the artifact, a menu to switch between them.
 */
export function PlaygroundArtifactSideChatTitle() {
  return (
    <Section
      title="Artifact side chat: who it is with"
      description="A report open on its own has a side chat, with the session that wrote it by default. When other live sessions are tied to it (a leader that shared it into a thread, the writer's leader), the title opens a menu to choose who the chat is with; unsent comments on the report go along, and the choice is remembered per report."
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Card label="Only the writer: no menu">
          <TitleBar choices={[WORKER]} />
        </Card>
        <Card label="The writer and the leader that shared it">
          <TitleBar choices={[WORKER, SHARER]} />
        </Card>
        <Card label="Also the writer's own leader, chosen">
          <TitleBar choices={[WORKER, SHARER, LEADER]} start="leader" />
        </Card>
        <Card label="Narrow column">
          <div className="max-w-[320px]">
            <TitleBar choices={[WORKER, SHARER]} />
          </div>
        </Card>
      </div>
    </Section>
  );
}

function TitleBar({ choices, start }: { choices: ChatChoice[]; start?: string }) {
  const [current, setCurrent] = useState(start ?? choices[0]!.sessionId);
  return (
    <div className="max-w-[440px] overflow-hidden rounded-md border border-cc-border/80 bg-cc-bg">
      <SideChatTitleBar choices={choices} current={current} onChoose={setCurrent} onClose={() => {}} />
    </div>
  );
}
