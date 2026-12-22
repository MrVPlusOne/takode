// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { USER_ACTIVITY_REPORT_INTERVAL_MS, installUserActivityReporter } from "./user-activity.js";

/**
 * Follow-up reminders must not fire while the user is using Takode, but an open
 * window nobody touches is not use. So only real taps and key presses report
 * activity, at most once a minute.
 */
describe("installUserActivityReporter", () => {
  let uninstall: (() => void) | undefined;

  afterEach(() => {
    uninstall?.();
    vi.useRealTimers();
  });

  function userInput(type: "pointerdown" | "keydown" | "wheel") {
    document.body.dispatchEvent(new Event(type, { bubbles: true }));
  }

  it("reports taps and key presses at most once a minute", () => {
    vi.useFakeTimers();
    const report = vi.fn().mockResolvedValue({ ok: true });
    uninstall = installUserActivityReporter(document, report);

    userInput("pointerdown");
    userInput("keydown");
    expect(report).toHaveBeenCalledTimes(1);
    // The report names the kind of device, so agents know where the user was last active.
    expect(report).toHaveBeenCalledWith("desktop");

    vi.advanceTimersByTime(USER_ACTIVITY_REPORT_INTERVAL_MS);
    userInput("keydown");
    expect(report).toHaveBeenCalledTimes(2);
  });

  // Reading a long report on a desktop is scrolling without a press.
  it("counts wheel and trackpad scrolling", () => {
    const report = vi.fn().mockResolvedValue({ ok: true });
    uninstall = installUserActivityReporter(document, report);
    userInput("wheel");
    expect(report).toHaveBeenCalledTimes(1);
  });

  it("ignores a window that only becomes visible or focused", () => {
    const report = vi.fn().mockResolvedValue({ ok: true });
    uninstall = installUserActivityReporter(document, report);

    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));

    expect(report).not.toHaveBeenCalled();
  });
});
