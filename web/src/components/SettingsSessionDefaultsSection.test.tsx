// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { SettingsSessionDefaultsSection } from "./SettingsSessionDefaultsSection.js";
import { DEFAULT_SESSION_DEFAULTS, type SessionDefaultsSettings } from "../../shared/session-defaults.js";

const mockUpdateSettings = vi.hoisted(() => vi.fn());
const mockGetBackendModels = vi.hoisted(() => vi.fn());

vi.mock("../api.js", () => ({
  api: {
    updateSettings: (...args: unknown[]) => mockUpdateSettings(...args),
    getBackendModels: (...args: unknown[]) => mockGetBackendModels(...args),
  },
}));

const loadedDefaults: SessionDefaultsSettings = {
  ...DEFAULT_SESSION_DEFAULTS,
  codex: {
    ...DEFAULT_SESSION_DEFAULTS.codex,
    model: "gpt-5.4",
    serviceTier: "priority",
    reasoningEffort: "high",
    internetAccess: true,
    maxContextLength: 240000,
    effectiveContextWindowPercent: 95,
  },
  claude: {
    ...DEFAULT_SESSION_DEFAULTS.claude,
    model: "claude-sonnet-4-5-20250929",
    permissionMode: "acceptEdits",
    reasoningEffort: "max",
    maxContextLength: 1000000,
  },
  leader: {
    codex: {
      ...DEFAULT_SESSION_DEFAULTS.leader.codex,
      model: "gpt-5.6-sol",
      reasoningEffort: "ultra",
      maxContextLength: 600000,
    },
    claude: {
      ...DEFAULT_SESSION_DEFAULTS.leader.claude,
      model: "claude-opus-4-6",
      permissionMode: "bypassPermissions",
    },
    antigravity: { ...DEFAULT_SESSION_DEFAULTS.leader.antigravity },
  },
  leaderUsesWorkerDefaults: true,
};

describe("SettingsSessionDefaultsSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetBackendModels.mockImplementation(async (backend: string) =>
      backend === "codex"
        ? [
            {
              value: "gpt-5.4",
              label: "GPT-5.4",
              description: "",
              maxContextWindow: 300000,
              effectiveContextWindowPercent: 90,
              serviceTiers: [{ id: "priority", name: "Fast" }],
            },
            {
              value: "gpt-5.6-sol",
              label: "GPT-5.6-Sol",
              description: "",
              supportedReasoningLevels: [
                { effort: "low", description: "Fast responses" },
                { effort: "ultra", description: "Maximum reasoning with delegation" },
              ],
            },
          ]
        : backend === "antigravity"
          ? [
              {
                value: "gemini-4-neon",
                label: "Gemini 4 Neon",
                description: "",
                // Copilot lists levels outside Claude's names too; the gateway takes Claude's only.
                supportedReasoningLevels: [
                  { effort: "minimal", description: "" },
                  { effort: "low", description: "" },
                  { effort: "high", description: "" },
                ],
              },
              { value: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", description: "" },
            ]
          : [
              { value: "claude-sonnet-4-5-20250929", label: "Claude Sonnet 4.5", description: "" },
              { value: "claude-opus-4-6", label: "Claude Opus 4.6", description: "" },
            ],
    );
    mockUpdateSettings.mockImplementation(async (patch) => ({ sessionDefaults: patch.sessionDefaults }));
  });

  it("groups settings in one card per backend and keeps the context estimate global", async () => {
    render(<SettingsSessionDefaultsSection sessionDefaults={loadedDefaults} />);

    expect(await screen.findByRole("heading", { name: "Session Defaults" })).toBeInTheDocument();
    // Each backend has its own card, in the app's usual backend order.
    const cards = screen.getAllByRole("region").map((region) => region.getAttribute("aria-label"));
    expect(cards).toEqual(["Claude defaults", "Codex defaults", "Antigravity defaults"]);
    // Every control has a visible label, not only an accessible name.
    const antigravity = screen.getByRole("region", { name: "Antigravity defaults" });
    expect(within(antigravity).getByText("Model")).toBeInTheDocument();
    expect(within(antigravity).getByText("Reasoning effort")).toBeInTheDocument();
    expect(within(antigravity).getByText("Permission mode")).toBeInTheDocument();
    // The estimate is one value for both roles, inside the Codex card.
    const codex = screen.getByRole("region", { name: "Codex defaults" });
    expect(within(codex).getByLabelText("Codex usable context estimate percent")).toHaveValue(95);
    expect(screen.getByLabelText("Worker defaults Codex model")).toHaveValue("gpt-5.4");
    // Leaders share the worker values here, so there is no second, greyed-out copy of them.
    expect(screen.queryByLabelText("Leader defaults Codex model")).not.toBeInTheDocument();
  });

  it("retains independent leader values while shared defaults are re-enabled", async () => {
    render(<SettingsSessionDefaultsSection sessionDefaults={loadedDefaults} />);
    const shareToggle = screen.getByRole("checkbox", { name: "Use same as worker defaults" });

    fireEvent.click(shareToggle);
    await waitFor(() => expect(screen.getByLabelText("Leader defaults Codex model")).toHaveValue("gpt-5.6-sol"));

    fireEvent.change(screen.getByLabelText("Leader defaults Codex reasoning effort"), { target: { value: "low" } });
    fireEvent.click(shareToggle);
    expect(screen.queryByLabelText("Leader defaults Codex model")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save Defaults" }));
    await waitFor(() =>
      expect(mockUpdateSettings).toHaveBeenCalledWith({
        sessionDefaults: expect.objectContaining({
          leaderUsesWorkerDefaults: true,
          leader: expect.objectContaining({ codex: expect.objectContaining({ reasoningEffort: "low" }) }),
        }),
      }),
    );
    fireEvent.click(shareToggle);

    expect(screen.getByLabelText("Leader defaults Codex model")).toHaveValue("gpt-5.6-sol");
    expect(screen.getByLabelText("Leader defaults Codex reasoning effort")).toHaveValue("low");
  });

  it("persists both profiles, the sharing flag, and a single global context estimate", async () => {
    render(<SettingsSessionDefaultsSection sessionDefaults={loadedDefaults} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Use same as worker defaults" }));
    fireEvent.change(screen.getByLabelText("Leader defaults Claude permission mode"), {
      target: { value: "plan" },
    });
    fireEvent.change(screen.getByLabelText("Codex usable context estimate percent"), { target: { value: "80" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Defaults" }));

    await waitFor(() => {
      expect(mockUpdateSettings).toHaveBeenCalledWith({
        sessionDefaults: expect.objectContaining({
          leaderUsesWorkerDefaults: false,
          codex: expect.objectContaining({ effectiveContextWindowPercent: 80, model: "gpt-5.4" }),
          leader: expect.objectContaining({
            codex: expect.not.objectContaining({ effectiveContextWindowPercent: expect.anything() }),
            claude: expect.objectContaining({ permissionMode: "plan" }),
          }),
        }),
      });
    });
  });

  it("sets each backend's AI council model and effort apart from the worker defaults", async () => {
    render(<SettingsSessionDefaultsSection sessionDefaults={loadedDefaults} />);
    const model = await screen.findByLabelText("AI council Codex model");
    // Unset means the worker default, whatever the backend's own default is called.
    expect(model).toHaveDisplayValue("Same as workers");
    await waitFor(() => expect(within(model).getByRole("option", { name: "GPT-5.6-Sol" })).toBeInTheDocument());
    fireEvent.change(model, { target: { value: "gpt-5.6-sol" } });
    fireEvent.change(screen.getByLabelText("AI council Claude reasoning effort"), { target: { value: "xhigh" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Defaults" }));
    await waitFor(() =>
      expect(mockUpdateSettings).toHaveBeenCalledWith({
        sessionDefaults: expect.objectContaining({
          codex: expect.objectContaining({ model: "gpt-5.4" }),
          council: {
            claude: { model: "", reasoningEffort: "xhigh" },
            codex: { model: "gpt-5.6-sol", reasoningEffort: "" },
            antigravity: { model: "", reasoningEffort: "" },
          },
        }),
      }),
    );
  });

  it("does not overwrite unsaved local edits when a server refresh arrives", async () => {
    // SettingsPage polls for cross-browser consistency; an in-progress local form must not be destructively replaced.
    const { rerender } = render(<SettingsSessionDefaultsSection sessionDefaults={loadedDefaults} />);
    fireEvent.change(await screen.findByLabelText("Worker defaults Codex model"), {
      target: { value: "gpt-5.6-sol" },
    });

    rerender(
      <SettingsSessionDefaultsSection
        sessionDefaults={{
          ...loadedDefaults,
          codex: { ...loadedDefaults.codex, model: "remote-model" },
        }}
      />,
    );

    expect(screen.getByLabelText("Worker defaults Codex model")).toHaveValue("gpt-5.6-sol");
  });

  it("warns instead of blocking when a role-specific Codex context exceeds model metadata", async () => {
    render(
      <SettingsSessionDefaultsSection
        sessionDefaults={{
          ...loadedDefaults,
          codex: { ...loadedDefaults.codex, maxContextLength: 500000 },
        }}
      />,
    );

    // The worker's 500 K exceeds GPT-5.4's metadata; leaders share the worker values, so it shows once.
    const codex = screen.getByRole("region", { name: "Codex defaults" });
    expect(await within(codex).findAllByText(/Selected model metadata reports 300 K tokens raw max/i)).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Save Defaults" })).toBeEnabled();
  });

  it("preserves unknown saved worker Codex model and reasoning strings", async () => {
    render(
      <SettingsSessionDefaultsSection
        sessionDefaults={{
          ...loadedDefaults,
          codex: { ...loadedDefaults.codex, model: "gpt-future", reasoningEffort: "future_effort" },
        }}
      />,
    );

    const workerModel = await screen.findByLabelText("Worker defaults Codex model");
    expect(within(workerModel).getByRole("option", { name: "gpt-future" })).toBeInTheDocument();
    expect(workerModel).toHaveValue("gpt-future");
    expect(
      within(screen.getByLabelText("Worker defaults Codex reasoning effort")).getByRole("option", {
        name: "Future Effort",
      }),
    ).toHaveValue("future_effort");
  });

  it("offers Antigravity defaults from Copilot's Gemini models with Antigravity's own modes and levels", async () => {
    // Antigravity sessions take neither Claude's models nor its Plan or Auto modes, so they get their own card.
    render(<SettingsSessionDefaultsSection sessionDefaults={loadedDefaults} />);
    const model = await screen.findByLabelText("Worker defaults Antigravity model");
    await waitFor(() => expect(within(model).getByRole("option", { name: "Gemini 4 Hydrogen" })).toBeInTheDocument());
    expect(model).toHaveValue("");
    expect(within(model).getByRole("option", { name: "Default (Gemini 4 Neon)" })).toBeInTheDocument();
    expect(within(model).queryByRole("option", { name: "Claude Opus 4.6" })).not.toBeInTheDocument();

    const modes = within(screen.getByLabelText("Worker defaults Antigravity permission mode"))
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(modes).toEqual(["Backend default", "Default", "Accept edits", "Full access"]);

    // The default model's Copilot levels, without the ones the gateway cannot take.
    const efforts = within(screen.getByLabelText("Worker defaults Antigravity reasoning effort"))
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(efforts).toEqual(["Backend default", "Low", "High"]);

    fireEvent.change(model, { target: { value: "gemini-4-hydrogen" } });
    fireEvent.change(screen.getByLabelText("Worker defaults Antigravity permission mode"), {
      target: { value: "acceptEdits" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Defaults" }));
    await waitFor(() =>
      expect(mockUpdateSettings).toHaveBeenCalledWith({
        sessionDefaults: expect.objectContaining({
          antigravity: {
            model: "gemini-4-hydrogen",
            permissionMode: "acceptEdits",
            reasoningEffort: "",
          },
        }),
      }),
    );
  });

  it("explains an empty Codex context capacity once per card, not under each role", async () => {
    // Both roles have no override; the shared explanation is the card's note, and only set values get a preview.
    render(
      <SettingsSessionDefaultsSection
        sessionDefaults={{
          ...loadedDefaults,
          codex: { ...loadedDefaults.codex, maxContextLength: null },
          leader: { ...loadedDefaults.leader, codex: { ...loadedDefaults.leader.codex, maxContextLength: null } },
          leaderUsesWorkerDefaults: false,
        }}
      />,
    );
    const codex = await screen.findByRole("region", { name: "Codex defaults" });
    expect(within(codex).getAllByText(/empty leaves the selected model's usable capacity unchanged/i)).toHaveLength(1);
    expect(within(codex).queryByText(/Targets .* usable capacity/)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Leader defaults Codex usable context capacity"), {
      target: { value: "200000" },
    });
    expect(within(codex).getAllByText(/Targets .* usable capacity/)).toHaveLength(1);
  });
});
