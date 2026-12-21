import { commandLeasePurpose, MAX_LEASE_PURPOSE_LENGTH } from "./resource-lease-purpose.js";

/**
 * Default slot purposes for `takode lease run` and `takode exec --pool` are
 * built from the command line, which can be any length; the lease server
 * refuses purposes over MAX_LEASE_PURPOSE_LENGTH, so the purpose must fit.
 */
describe("commandLeasePurpose", () => {
  it("keeps a short command whole", () => {
    expect(commandLeasePurpose("takode exec x-1", "make test")).toBe("takode exec x-1: make test");
  });

  // Exactly at the limit is accepted by the server, so nothing is cut there;
  // one character over is cut to the limit with "..." marking the cut.
  it("cuts a long command so the whole purpose fits the limit", () => {
    const label = "takode lease run";
    const fits = "a".repeat(MAX_LEASE_PURPOSE_LENGTH - label.length - 2);
    expect(commandLeasePurpose(label, fits)).toBe(`${label}: ${fits}`);

    const purpose = commandLeasePurpose(label, `${fits}b`);
    expect(purpose).toHaveLength(MAX_LEASE_PURPOSE_LENGTH);
    expect(purpose).toBe(`${label}: ${fits.slice(0, -3)}...`);
  });
});
