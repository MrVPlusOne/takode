import type { ReactNode } from "react";
import type { VoiceLevelSample } from "./composer-voice-types.js";
import type { VoiceMicrophoneSelection } from "../utils/voice-microphone.js";
import { RecordingMicrophonePicker } from "./RecordingMicrophonePicker.js";

const VOICE_HISTORY_BAR_COUNT = 40;
const VOICE_LEVEL_CLIPPING_THRESHOLD = 0.95;

export function VoiceRecordingStatus({
  currentLevel,
  samples,
  inputDeviceLabel,
  microphoneSelection,
  prefix,
  className = "",
  waveformClassName = "",
  testId = "voice-recording-status",
  showLevel = true,
}: {
  currentLevel: number;
  samples: VoiceLevelSample[];
  /** Name of the microphone being recorded, shown so a wrong input device is obvious */
  inputDeviceLabel?: string | null;
  microphoneSelection?: VoiceMicrophoneSelection;
  prefix?: ReactNode;
  className?: string;
  waveformClassName?: string;
  testId?: string;
  /** False when the recording indicator and level are shown elsewhere, as in the composer's button row. */
  showLevel?: boolean;
}) {
  return (
    <div data-testid={testId} className={`flex min-w-0 items-center gap-2 text-[11px] text-cc-primary ${className}`}>
      {prefix}
      {showLevel && (
        <>
          <span className="cc-voice-blink h-2 w-2 shrink-0 rounded-full bg-current" />
          <span className="shrink-0 font-medium">Recording</span>
          <VoiceLevelWaveform currentLevel={currentLevel} samples={samples} className={waveformClassName} />
        </>
      )}
      {microphoneSelection ? (
        <RecordingMicrophonePicker label={inputDeviceLabel} selection={microphoneSelection} />
      ) : (
        inputDeviceLabel && (
          <span
            data-testid="voice-input-device-label"
            className="min-w-0 truncate text-cc-muted"
            title={`Microphone: ${inputDeviceLabel}`}
          >
            {inputDeviceLabel}
          </span>
        )
      )}
    </div>
  );
}

/**
 * The level meter. It redraws many times a second for a whole dictation, so its bars are plain boxes
 * that only repaint: positioned or see-through (opacity) bars each became a layer on an iPhone.
 */
export function VoiceLevelWaveform({
  currentLevel,
  samples,
  className = "",
}: {
  currentLevel: number;
  samples: VoiceLevelSample[];
  className?: string;
}) {
  const visibleSamples = samples.slice(-(VOICE_HISTORY_BAR_COUNT - 1));
  const paddedSamples = [
    ...Array.from({ length: Math.max(0, VOICE_HISTORY_BAR_COUNT - 1 - visibleSamples.length) }, () => ({
      kind: "empty" as const,
      level: 0,
      key: "empty",
    })),
    ...visibleSamples.map((sample) => ({
      kind: "history" as const,
      level: clampVoiceLevel(sample.level),
      key: sample.time,
    })),
    { kind: "current" as const, level: clampVoiceLevel(currentLevel), key: "current" },
  ];

  return (
    <div
      data-testid="voice-level-waveform"
      role="img"
      aria-label="Current and recent input level"
      title="Current and recent input level"
      className={`flex h-4 w-[72px] shrink-0 items-center gap-[1px] overflow-hidden rounded-[3px] border border-cc-primary/20 bg-cc-primary/5 bg-[linear-gradient(color-mix(in_srgb,var(--color-cc-primary)_20%,transparent),color-mix(in_srgb,var(--color-cc-primary)_20%,transparent))] bg-[length:calc(100%_-_4px)_1px] bg-center bg-no-repeat px-[2px] py-[2px] sm:w-[112px] ${className}`}
    >
      {paddedSamples.map((sample, index) => {
        const level = sample.level;
        const isClipping = level >= VOICE_LEVEL_CLIPPING_THRESHOLD;
        const strength = sample.kind === "empty" ? 0.12 : Math.max(0.28, 0.38 + level * 0.62);
        return (
          <span
            key={`${sample.key}-${index}`}
            data-current-sample={sample.kind === "current" ? "true" : undefined}
            data-clipping={isClipping ? "true" : undefined}
            data-testid="voice-level-waveform-bar"
            className="min-w-0 flex-1 rounded-full"
            style={{
              height: `${Math.max(2, Math.round(2 + level * 12))}px`,
              backgroundColor: `rgb(${isClipping ? "252 129 129" : "174 86 48"} / ${strength})`,
            }}
          />
        );
      })}
    </div>
  );
}

function clampVoiceLevel(level: number): number {
  return Math.min(1, Math.max(0, level));
}
