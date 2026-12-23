import {
  councilFocusPrompt,
  type CouncilMemberChoice,
  councilMembersOn,
  councilModelName,
  defaultCouncilMembers,
  nameCouncilMembers,
  normalizeCouncilMembers,
} from "./council-members.js";

const member = (backend: CouncilMemberChoice["backend"], model = "", focus = ""): CouncilMemberChoice => ({
  backend,
  model,
  reasoningEffort: "",
  focus,
});
const names = (...members: CouncilMemberChoice[]) => nameCouncilMembers(members).map(({ key, name }) => [key, name]);

describe("names of council members", () => {
  it("calls a provider's only member by its provider, whatever its model", () => {
    expect(names(member("claude", "fable"), member("codex", "gpt-6.3-astra", "skeptical"))).toEqual([
      ["claude", "Claude"],
      ["codex", "Codex"],
    ]);
  });

  it("tells members of one provider apart by model, then focus, then number", () => {
    expect(names(member("codex", "gpt-6.3-astra"), member("codex", "gpt-6.2-sol"), member("claude"))).toEqual([
      ["gpt-6.3-astra", "GPT-6.3 Astra"],
      ["gpt-6.2-sol", "GPT-6.2 Sol"],
      ["claude", "Claude"],
    ]);
    // A focus in the user's own words makes no name, and neither does one that several share.
    expect(
      names(
        member("claude", "fable", "skeptical"),
        member("claude", "fable", "practical"),
        member("claude", "fable", "practical"),
        member("claude", "fable", "Weigh the cost"),
      ),
    ).toEqual([
      ["skeptical", "Skeptical Fable"],
      ["fable-1", "Fable no. 1"],
      ["fable-2", "Fable no. 2"],
      ["fable-3", "Fable no. 3"],
    ]);
    expect(names(member("claude", "", "skeptical"), member("claude"))).toEqual([
      ["skeptical", "Skeptical Claude"],
      ["claude", "Claude"],
    ]);
  });

  it("keeps keys apart when two models of one provider or two providers have the same focus", () => {
    const keys = nameCouncilMembers([
      member("claude", "fable", "skeptical"),
      member("claude", "fable"),
      member("codex", "gpt-6.3-astra", "skeptical"),
      member("codex", "gpt-6.3-astra"),
    ]).map(({ key }) => key);
    expect(new Set(keys).size).toBe(4);
  });

  it("writes model ids the way people do", () => {
    expect(
      ["claude-fable-5.2", "claude-opus-4-6-20250514", "fable", "gpt-6.3-astra", "gemini-4-neon"].map(councilModelName),
    ).toEqual(["Fable 5.2", "Opus 4.6", "Fable", "GPT-6.3 Astra", "Gemini 4 Neon"]);
  });
});

describe("who takes part", () => {
  it("defaults to one member per provider, or to three with a focus each when there is one provider", () => {
    expect(defaultCouncilMembers(["claude", "codex"]).map(({ backend }) => backend)).toEqual(["claude", "codex"]);
    expect(defaultCouncilMembers(["codex"]).map(({ focus }) => focus)).toEqual([
      "practical",
      "skeptical",
      "exploratory",
    ]);
  });

  it("uses the default members where fewer than two of the user's can run", () => {
    const chosen = [member("claude", "fable"), member("codex"), member("codex", "gpt-6.2-sol")];
    expect(councilMembersOn(["codex"], chosen)).toEqual({ members: chosen.slice(1), left: ["claude"] });
    expect(councilMembersOn(["claude"], chosen)).toEqual({
      members: defaultCouncilMembers(["claude"]),
      left: ["codex"],
    });
  });
});

describe("saved members", () => {
  it("turns the one model per provider of before into members", () => {
    expect(
      normalizeCouncilMembers({
        claude: { model: "fable", reasoningEffort: "xhigh" },
        codex: { model: "gpt-6.3-astra", reasoningEffort: "xhigh" },
        antigravity: { model: "", reasoningEffort: "" },
      }),
    ).toEqual([
      { ...member("claude", "fable"), reasoningEffort: "xhigh" },
      { ...member("codex", "gpt-6.3-astra"), reasoningEffort: "xhigh" },
      member("antigravity"),
    ]);
    // Nothing had been chosen, so Takode goes on picking.
    expect(normalizeCouncilMembers({ claude: { model: "", reasoningEffort: "" } })).toBeNull();
  });

  it("drops members it can't read and efforts a provider lacks", () => {
    expect(
      normalizeCouncilMembers([
        null,
        { backend: "gpt" },
        { backend: "claude", model: "opus", reasoningEffort: "ultra" },
      ]),
    ).toEqual([member("claude", "opus")]);
    expect(normalizeCouncilMembers([])).toBeNull();
    expect(normalizeCouncilMembers(undefined)).toBeNull();
  });
});

it("tells a member its focus in Takode's words or the user's own", () => {
  expect(councilFocusPrompt("")).toBeNull();
  expect(councilFocusPrompt("skeptical")).toMatch(/assume the answer most experts would give is wrong/);
  expect(councilFocusPrompt("Weigh the cost")).toMatch(/Weigh the cost$/);
});
