/**
 * Voice text change: the three kinds of box voice input fills (the message box, a comment and a
 * needs-input answer) receiving a raw transcript and then its cleaned text, through the same
 * shared change the real boxes use, so the effect can be watched and recorded without speaking.
 */
import { useRef, useState } from "react";
import { addTranscriptionTag } from "../../../shared/transcription-tag.js";
import { replaceEarlyText } from "../../voice-results.js";
import { ChatTextBox } from "../ChatTextBox.js";
import { NEEDS_INPUT_ANSWER_TEXTAREA_CLASS } from "../NeedsInputAnswerField.js";
import { showVoiceTextChange } from "../voice-text-swap.js";
import { Card, PlaygroundSectionGroup, Section } from "./shared.js";

/** Raw transcripts and the cleanup's results for them, from real dictations about Takode. */
const SAMPLES = [
  {
    label: "Cleanup rewrites a lot",
    raw: "嘿，这个我发现一个问题，从你穿始重写之后才有的这个问题，它太容易看出来的问题是重写完之后经常会给我断成几句话，然后这些几句话之间隔一个空行。",
    cleaned:
      "还有，我发现一个问题，是从你开始重写之后才有的。最容易看出来的是，重写完之后经常会把内容断成几句话，然后这几句话之间隔一个空行。",
  },
  {
    label: "A word replaced mid-line",
    raw: "这一版问题有点大呀，后面的文字只往一个方向移动，不会来回晃。",
    cleaned: "这一版问题有点太大了，后面的文字只往一个方向移动，不会来回晃。",
  },
  {
    label: "One character changes",
    raw: "那我要现在 test 一下你这个改进后的版本的 latency 如何，应该怎么 test 比较好？",
    cleaned: "那我要现在 test 一下这个改进后的版本的 latency 如何，应该怎么 test 比较好？",
  },
  {
    label: "English, a few words",
    raw: "so um the context build was taking like five seconds after a restart and uh that's the wait you saw",
    cleaned: "The context build was taking about five seconds after a restart, and that's the wait you saw.",
  },
  {
    label: "Nothing changes",
    raw: "This is already set. Why is this thread not marked as done?",
    cleaned: "This is already set. Why is this thread not marked as done?",
  },
] as const;

const DRAFT = "Before the dictation: ";

const BOXES = [
  {
    key: "composer",
    label: "Message box",
    className:
      "block w-full resize-none bg-transparent px-4 pt-3 pb-1 font-sans-ui text-base text-cc-fg placeholder:text-cc-muted focus:outline-none sm:text-sm",
    frame: "rounded-[14px] border border-cc-border bg-cc-input-bg",
    rows: 3,
  },
  {
    key: "comment",
    label: "Comment",
    className:
      "w-full resize-y rounded-xl border border-cc-border bg-cc-input-bg p-3 text-sm outline-none focus:border-cc-primary",
    frame: "rounded-2xl border border-cc-border bg-cc-card p-3",
    rows: 4,
  },
  {
    key: "answer",
    label: "Answer",
    className: NEEDS_INPUT_ANSWER_TEXTAREA_CLASS,
    frame: "flex rounded-lg border border-cc-border bg-cc-card p-2",
    rows: 3,
  },
] as const;

export function PlaygroundVoiceTextChangeSection() {
  const [sample, setSample] = useState(0);
  const [withDraft, setWithDraft] = useState(false);
  const [texts, setTexts] = useState<Record<string, string>>({});
  /** The raw transcript is in the boxes, dimmed under its sweeping band, waiting for its cleanup. */
  const [raw, setRaw] = useState(false);
  const boxes = useRef<Record<string, HTMLTextAreaElement | null>>({});
  const { raw: rawText, cleaned } = SAMPLES[sample]!;

  // Each box changes the way the real ones do: shown as a change, then given the new text.
  const change = (next: (current: string) => string, dimmedAfter: boolean) => {
    const updated: Record<string, string> = {};
    for (const box of BOXES) {
      const current = texts[box.key] ?? (withDraft ? DRAFT : "");
      updated[box.key] = next(current);
      showVoiceTextChange(boxes.current[box.key] ?? null, current, updated[box.key]!, dimmedAfter);
    }
    setTexts(updated);
    setRaw(dimmedAfter);
  };
  const reset = () => {
    setTexts({});
    setRaw(false);
  };

  return (
    <PlaygroundSectionGroup groupId="interactive">
      <Section
        title="Voice Text Change"
        description="How voice input text lands in every box that takes it: with Show Raw Transcript First the raw transcript arrives dimmed, with a bright band sweeping left to right across the whole box while the cleanup runs, then changes into the cleaned text in half a second. Only what changed moves: removed text fades out, the text around it slides once to its new place, and new text fades in. Text the cleanup kept stays where it is and only brightens. Colours and font sizes animate, never opacity, so the text box gets no layer of its own."
      >
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            aria-label="Voice sample"
            value={sample}
            onChange={(event) => {
              setSample(Number(event.target.value));
              reset();
            }}
            className="rounded-md border border-cc-border bg-cc-input-bg px-2 py-1 text-cc-fg"
          >
            {SAMPLES.map((item, index) => (
              <option key={item.label} value={index}>
                {item.label}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-1 text-cc-muted">
            <input
              type="checkbox"
              checked={withDraft}
              onChange={(event) => {
                setWithDraft(event.target.checked);
                reset();
              }}
            />
            Text already in the box
          </label>
          <button
            type="button"
            data-testid="playground-voice-raw"
            onClick={() => change((current) => addTranscriptionTag(current + rawText), true)}
            className="rounded-md border border-cc-border px-2 py-1 text-cc-fg hover:bg-cc-hover cursor-pointer"
          >
            Raw transcript arrives
          </button>
          <button
            type="button"
            data-testid="playground-voice-cleaned"
            onClick={() => change((current) => replaceEarlyText(current, rawText, cleaned) ?? current, false)}
            className="rounded-md border border-cc-border px-2 py-1 text-cc-fg hover:bg-cc-hover cursor-pointer"
          >
            Cleaned text arrives
          </button>
          <button
            type="button"
            onClick={reset}
            className="rounded-md px-2 py-1 text-cc-muted hover:bg-cc-hover hover:text-cc-fg cursor-pointer"
          >
            Reset
          </button>
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          {BOXES.map((box) => (
            <Card key={box.key} label={box.label}>
              <div className={box.frame}>
                <ChatTextBox
                  ref={(element) => {
                    boxes.current[box.key] = element;
                  }}
                  data-testid={`playground-voice-box-${box.key}`}
                  data-voice-raw={raw ? "" : undefined}
                  value={texts[box.key] ?? (withDraft ? DRAFT : "")}
                  onChange={(event) => setTexts((all) => ({ ...all, [box.key]: event.target.value }))}
                  rows={box.rows}
                  spellCheck={false}
                  aria-label={`${box.label} voice sample`}
                  className={box.className}
                />
              </div>
            </Card>
          ))}
        </div>
      </Section>
    </PlaygroundSectionGroup>
  );
}
