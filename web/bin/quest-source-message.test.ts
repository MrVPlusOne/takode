import { describe, expect, it } from "vitest";
import { parseCreateHandoff } from "./quest-source-message.js";
import { formatHandoffResult } from "./thread-handoff-format.js";

describe("quest create --handoff", () => {
  it("hands off the source request, or the requests it names", () => {
    // `--source-message u33 --handoff u34`: the request was already answered and the user's later
    // go-ahead is the open message the new quest takes over.
    expect(parseCreateHandoff(["create", "T", "--source-message", "u33", "--handoff"], "u33")).toEqual({
      userMessageIds: ["u33"],
    });
    expect(parseCreateHandoff(["create", "T", "--source-message", "u33", "--handoff", "u34"], "u33")).toEqual({
      userMessageIds: ["u34"],
    });
    expect(parseCreateHandoff(["create", "--handoff", "u34,u35", "T"], undefined)).toEqual({
      userMessageIds: ["u34", "u35"],
    });
    expect(parseCreateHandoff(["create", "T"], "u33")).toBeUndefined();
    expect(parseCreateHandoff(["create", "--handoff", "T"], undefined)).toMatchObject({ error: expect.any(String) });
  });
});

describe("handoff results", () => {
  it("says a request written in the quest's own thread is already there", () => {
    // A no-op handoff reads as what happened, not as an error or a silent "no changes".
    expect(formatHandoffResult({ questId: "q-3623", alreadyInThreadUserMessageIds: ["u2129"] })).toBe(
      "u2129 is already in q-3623's thread.",
    );
    expect(
      formatHandoffResult({
        questId: "q-7",
        handedOffUserMessageIds: ["u3"],
        alreadyInThreadUserMessageIds: ["u1", "u2"],
      }),
    ).toBe("Handed off to q-7: u3. u1, u2 are already in q-7's thread.");
  });
});
