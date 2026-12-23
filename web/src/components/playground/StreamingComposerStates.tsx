import { useState } from "react";
import { ComposerMetaToolbar } from "../ComposerMetaToolbar.js";
import { ComposerPausedLine, ComposerWorkControl } from "../ComposerPause.js";
import { ComposerRecordingBar, ComposerUndoRedoButtons, VoicebackButton } from "../ComposerToolbarControls.js";
import { Card } from "./shared.js";
import { useSendKey } from "../../hooks/useSendKey.js";

const PLAYGROUND_LEVELS = Array.from({ length: 30 }, (_, i) => ({
  time: i,
  level: 0.2 + 0.6 * Math.abs(Math.sin(i / 2)),
}));

/** Streaming composer states: Pause or Stop sits at the far left while mic and send keep their idle slots. */
export function PlaygroundStreamingComposerStates() {
  return (
    <>
      <Card label="Recording: cancel, running time and level take the left of the button row">
        <PlaygroundStreamingComposer initialDraft="Can you check why the keyboard closes?" recording />
      </Card>
      <div className="mt-4" />
      <Card label="Preparing the mic: cancel works already; the time starts once audio flows">
        <PlaygroundStreamingComposer initialDraft="" recording preparing />
      </Card>
      <div className="mt-4" />
      <Card label="Undo and redo after pause (touch screens only; open the Playground on a phone to see them)">
        <PlaygroundStreamingComposer initialDraft="My question" running={false} />
      </Card>
      <div className="mt-4" />
      <Card label="A leader at work: Pause stops it and holds worker events and timers; Resume takes its place">
        <PlaygroundStreamingComposer initialDraft="" leader />
      </Card>
      <div className="mt-4" />
      <Card label="Another session at work: Stop, with an empty draft">
        <PlaygroundStreamingComposer initialDraft="" />
      </Card>
      <div className="mt-4" />
      <Card label="At work, with a sendable follow-up">
        <PlaygroundStreamingComposer initialDraft="Can you refactor the auth module to use JWT?" />
      </Card>
      <div className="mt-4" />
      <Card label="Send pressed while blocked: the reason shows instead of nothing happening">
        <PlaygroundStreamingComposer
          initialDraft="See the attached screenshot"
          blockedNotice="Remove or retry 1 failed image before sending."
        />
      </Card>
      <div className="mt-4" />
      <Card label="Send pressed while an image uploads: a ring circles Send while it waits, and it goes out when the upload finishes">
        <PlaygroundStreamingComposer
          initialDraft="See the attached screenshot"
          queuedNotice="Sends when the image finishes uploading."
        />
      </Card>
    </>
  );
}

function PlaygroundStreamingComposer({
  initialDraft,
  blockedNotice,
  queuedNotice,
  recording = false,
  preparing = false,
  running = !recording,
  leader = false,
}: {
  initialDraft: string;
  blockedNotice?: string;
  queuedNotice?: string;
  recording?: boolean;
  preparing?: boolean;
  running?: boolean;
  leader?: boolean;
}) {
  const [draft, setDraft] = useState(initialDraft);
  // Tap the headphones to see voiceback on, with two replies waiting.
  const [paused, setPaused] = useState(false);
  const [voiceback, setVoiceback] = useState(false);
  const [history, setHistory] = useState<{ past: string[]; future: string[] }>({ past: [], future: [] });
  const changeDraft = (next: string) => {
    setHistory((h) => ({ past: [...h.past, draft], future: [] }));
    setDraft(next);
  };
  const canSend = !blockedNotice && draft.trim().length > 0;
  const sendKey = useSendKey();

  return (
    <div className={`border-t border-cc-border bg-cc-card px-4 py-3 ${blockedNotice || queuedNotice ? "pt-14" : ""}`}>
      <div className="rounded-[14px] border border-cc-border bg-cc-input-bg">
        {paused && (
          <ComposerPausedLine
            pause={{ pausedAt: Date.now(), queuedMessages: [] }}
            heldCount={0}
            resuming={false}
            onResume={() => setPaused(false)}
          />
        )}
        <textarea
          value={draft}
          onChange={(event) => changeDraft(event.target.value)}
          placeholder="Type to toggle Send; the buttons stay put"
          rows={1}
          className="w-full resize-none bg-transparent px-4 pt-3 pb-1 font-sans-ui text-sm text-cc-fg"
          style={{ minHeight: "36px" }}
        />
        <ComposerMetaToolbar
          imageUploadDisabled={false}
          imageUploadTitle="Upload image"
          voicebackControl={
            <VoicebackButton on={voiceback} waiting={voiceback ? 2 : 0} onToggle={() => setVoiceback((on) => !on)} />
          }
          editControls={
            <ComposerUndoRedoButtons
              canUndo={history.past.length > 0}
              canRedo={history.future.length > 0}
              onUndo={() => {
                const previous = history.past.at(-1);
                if (previous === undefined) return;
                setHistory({ past: history.past.slice(0, -1), future: [...history.future, draft] });
                setDraft(previous);
              }}
              onRedo={() => {
                const next = history.future.at(-1);
                if (next === undefined) return;
                setHistory({ past: [...history.past, draft], future: history.future.slice(0, -1) });
                setDraft(next);
              }}
            />
          }
          recordingBar={
            recording ? (
              <ComposerRecordingBar
                preparing={preparing}
                currentLevel={0.5}
                samples={PLAYGROUND_LEVELS}
                onCancel={() => {}}
              />
            ) : undefined
          }
          onOpenFilePicker={() => {}}
          warmMicrophone={() => {}}
          voiceSupported={true}
          toggleVoiceUnsupportedInfo={() => {}}
          handleMicClick={() => {}}
          voiceButtonDisabled={false}
          isPreparing={preparing}
          isRecording={recording && !preparing}
          voiceButtonTitle="Voice input"
          canSend={canSend}
          sendBlocked={!!blockedNotice}
          sendNotice={blockedNotice ?? queuedNotice ?? null}
          sendQueued={!!queuedNotice}
          workControl={
            !recording && (
              <ComposerWorkControl
                leader={leader}
                running={running && !paused}
                paused={paused}
                busy={false}
                onStop={() => {}}
                onTogglePause={() => setPaused((on) => !on)}
              />
            )
          }
          handleSend={() => {}}
          sendButtonTitle={blockedNotice ?? (canSend ? sendKey.hint : "Send message")}
          sendPressing={false}
        />
      </div>
    </div>
  );
}
