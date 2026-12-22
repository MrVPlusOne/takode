import { afterEach, describe, expect, it, vi } from "vitest";
import type { BatchManager } from "./batch-manager.js";
import { configureBatches, noteBatchTurnEnded } from "./batch-registry.js";

/** How a turn end the bridge reports reaches the batch manager: councils treat a stop by hand apart. */
describe("noteBatchTurnEnded", () => {
  afterEach(() => configureBatches(null));

  it("tells a stop by the user or a leader from Takode's own interrupts, restarts and errors", () => {
    const onTurnEnded = vi.fn();
    configureBatches({ onTurnEnded } as unknown as BatchManager);
    const outcomeOf = (data: Parameters<typeof noteBatchTurnEnded>[1]) => {
      noteBatchTurnEnded("s", data);
      return onTurnEnded.mock.lastCall![1];
    };
    for (const interrupt_source of ["user", "leader"]) {
      expect(outcomeOf({ interrupted: true, interrupt_source })).toMatchObject({ unfinished: true, byHand: true });
    }
    expect(outcomeOf({ interrupted: true, interrupt_source: "system" })).toMatchObject({
      unfinished: true,
      byHand: false,
    });
    expect(
      outcomeOf({ interrupted: true, interrupt_source: "leader", interrupt_origin: "restart_prep" }),
    ).toMatchObject({ restart: true, byHand: false });
    expect(outcomeOf({ is_error: true })).toMatchObject({ unfinished: true, byHand: false });
    expect(outcomeOf({})).toMatchObject({ unfinished: false, byHand: false });
  });
});
