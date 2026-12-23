import { useEffect, useRef, useState } from "react";
import type { ComponentProps } from "react";
import {
  CANNOT_DISPLAY,
  createImageRecovery,
  isSameOriginHttp,
  type ImageProblem,
  type ImageRecovery,
} from "../utils/image-recovery.js";

interface RetryingImageProps extends Omit<ComponentProps<"img">, "src" | "onError"> {
  src: string;
  /** The image cannot be shown, and why. A failure that passes never gets here. */
  onError?: (problem: ImageProblem) => void;
  /** The image failed and is being tried again: show it as loading. */
  onRetry?: () => void;
}

/**
 * An `<img>` that loads again by itself when its request failed for a passing reason (see
 * `createImageRecovery`). Use it for every picture this server serves: a plain `<img>` that fails
 * once stays broken until the page reloads.
 */
export function RetryingImage({ src, onError, onRetry, onLoad, ...rest }: RetryingImageProps) {
  // A new element for each try: the browser never asks again for one that failed.
  const [attempt, setAttempt] = useState(0);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const recoveryRef = useRef<ImageRecovery | null>(null);
  const waitingRef = useRef<AbortController | null>(null);
  /** The source whose last try failed and is not settled yet. */
  const failedSrcRef = useRef<string | null>(null);

  const recover = () => {
    if (waitingRef.current) return;
    const controller = new AbortController();
    waitingRef.current = controller;
    recoveryRef.current ??= createImageRecovery(src);
    recoveryRef.current.untilLoadable(controller.signal).then(
      (problem) => {
        if (controller.signal.aborted) return;
        waitingRef.current = null;
        failedSrcRef.current = null;
        if (problem) onErrorRef.current?.(problem);
        else setAttempt((value) => value + 1);
      },
      (error: unknown) => {
        if (!controller.signal.aborted) console.error("[images] Could not check a failed image", src, error);
      },
    );
  };

  useEffect(() => {
    // A kept conversation runs this again when it is shown after being hidden, which stopped the wait.
    if (failedSrcRef.current === src) recover();
    return () => {
      waitingRef.current?.abort();
      waitingRef.current = null;
      recoveryRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);

  return (
    <img
      {...rest}
      key={`${attempt}:${src}`}
      src={src}
      onLoad={(event) => {
        recoveryRef.current = null;
        failedSrcRef.current = null;
        onLoad?.(event);
      }}
      onError={() => {
        // A local preview or another site's image can't be asked about, so its failure is final at once.
        if (!isSameOriginHttp(src)) return onError?.({ missing: false, reason: CANNOT_DISPLAY });
        failedSrcRef.current = src;
        onRetry?.();
        recover();
      }}
    />
  );
}
