// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { type CouncilMemberChoice, type CouncilMembersView, nameCouncilMembers } from "../../shared/council-members.js";

const mockApi = vi.hoisted(() => ({
  getCouncilMembers: vi.fn(),
  setCouncilMembers: vi.fn(),
  getBackendModels: vi.fn(),
}));
vi.mock("../api.js", () => ({ api: mockApi }));

import { SettingsCouncilSection } from "./SettingsCouncilSection.js";

const member = (rest: Partial<CouncilMemberChoice>): CouncilMemberChoice => ({
  backend: "claude",
  model: "",
  reasoningEffort: "",
  focus: "",
  ...rest,
});

function view(members: CouncilMemberChoice[], rest: Partial<CouncilMembersView> = {}): CouncilMembersView {
  const names = nameCouncilMembers(members);
  return {
    members: members.map((choice, index) => ({ ...choice, ...names[index]! })),
    custom: true,
    installed: ["claude", "codex"],
    ...rest,
  };
}

/** The list the last change saved, without the names the server gives members. */
const saved = () =>
  mockApi.setCouncilMembers.mock.lastCall![0]?.map(
    ({ backend, model, reasoningEffort, focus }: CouncilMemberChoice) => ({
      backend,
      model,
      reasoningEffort,
      focus,
    }),
  );

const fable = member({ model: "fable", reasoningEffort: "xhigh" });
const codex = member({ backend: "codex", model: "gpt-6.3-astra", reasoningEffort: "ultra" });

beforeEach(() => {
  vi.clearAllMocks();
  mockApi.getCouncilMembers.mockResolvedValue(view([fable, codex, member({ focus: "Weigh the cost" })]));
  // The server names the members it saves and sends them back.
  mockApi.setCouncilMembers.mockImplementation(async (members: CouncilMemberChoice[] | null) =>
    members ? view(members) : view([member({}), member({ backend: "codex" })], { custom: false }),
  );
  mockApi.getBackendModels.mockImplementation(async (backend: string) =>
    backend === "claude"
      ? [{ value: "claude-opus-5.6", label: "Opus 5.6", supportedReasoningLevels: [{ effort: "high" }] }]
      : [{ value: "gpt-6.3-astra", label: "GPT-6.3-Astra", supportedReasoningLevels: [{ effort: "ultra" }] }],
  );
});

describe("AI council members in Settings", () => {
  it("offers every installed provider's models in one list, and clears an effort the new model lacks", async () => {
    render(<SettingsCouncilSection />);
    const model = await screen.findByLabelText("Member 2 model");
    await waitFor(() => expect(model).toHaveDisplayValue("GPT-6.3-Astra"));
    // A short model name the catalog does not list still shows.
    expect(screen.getByLabelText("Member 1 model")).toHaveDisplayValue("Fable");
    expect(within(model).queryByRole("option", { name: /Gemini/ })).toBeNull();

    fireEvent.change(model, { target: { value: "claude:claude-opus-5.6" } });
    await waitFor(() => expect(model).toHaveDisplayValue("Opus 5.6"));
    // Codex's ultra is no Claude effort.
    expect(saved()![1]).toEqual(member({ model: "claude-opus-5.6" }));
  });

  it("adds a member like the last one, removes one, and changes who merges", async () => {
    render(<SettingsCouncilSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Move member 2 up" }));
    await waitFor(() => expect(screen.getByLabelText("Member 1 model")).toHaveDisplayValue("GPT-6.3-Astra"));
    fireEvent.click(screen.getByRole("button", { name: "Remove member 3" }));
    await waitFor(() => expect(screen.queryByLabelText("Member 3 model")).toBeNull());
    // Two is the fewest a council can have.
    expect(screen.getByRole("button", { name: "Remove member 2" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Add member" }));
    await screen.findByLabelText("Member 3 model");
    expect(saved()).toEqual([codex, fable, fable]);
  });

  it("takes a focus from the list or in the user's own words, saved when the field is left", async () => {
    render(<SettingsCouncilSection />);
    expect(await screen.findByLabelText("Member 3 focus in your own words")).toHaveValue("Weigh the cost");
    fireEvent.change(screen.getByLabelText("Member 1 focus"), { target: { value: "skeptical" } });
    await waitFor(() => expect(saved()![0].focus).toBe("skeptical"));

    fireEvent.change(screen.getByLabelText("Member 2 focus"), { target: { value: "own" } });
    const own = await screen.findByLabelText("Member 2 focus in your own words");
    fireEvent.change(own, { target: { value: "Think of new users" } });
    expect(mockApi.setCouncilMembers).toHaveBeenCalledTimes(1);
    fireEvent.blur(own);
    await waitFor(() => expect(saved()![1].focus).toBe("Think of new users"));
  });

  it("goes back to the default members", async () => {
    render(<SettingsCouncilSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Reset to default" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Reset to default" })).toBeNull());
    expect(mockApi.setCouncilMembers).toHaveBeenCalledWith(null);
  });

  // The Settings page has no session socket, so it asks again; an answer from before a save must not undo it.
  it("follows changes made elsewhere, without undoing one made here meanwhile", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<SettingsCouncilSection />);
      await screen.findByLabelText("Member 3 model");
      mockApi.getCouncilMembers.mockResolvedValue(view([fable, codex]));
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(screen.queryByLabelText("Member 3 model")).toBeNull();

      let answer: (value: CouncilMembersView) => void = () => {};
      mockApi.getCouncilMembers.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      fireEvent.click(screen.getByRole("button", { name: "Add member" }));
      await screen.findByLabelText("Member 3 model");
      await act(async () => answer(view([fable, codex])));
      expect(screen.getByLabelText("Member 3 model")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the saved list and says why when a change is refused", async () => {
    mockApi.setCouncilMembers.mockRejectedValue(new Error("GPT-6.3 Astra has no such effort"));
    render(<SettingsCouncilSection />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove member 1" }));
    expect(await screen.findByText("GPT-6.3 Astra has no such effort")).toBeInTheDocument();
    expect(screen.getByLabelText("Member 1 model")).toHaveDisplayValue("Fable");
  });
});
