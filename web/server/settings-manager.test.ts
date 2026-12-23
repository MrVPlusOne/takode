import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  getSettings,
  updateSettings,
  getServerName,
  setServerName,
  getServerId,
  getServerSlug,
  initWithPort,
  _resetForTest,
  _flushForTest,
  _getSecretsPathForTest,
  clearLegacyMachineSettings,
  getLegacyMachineSettings,
  getWorkerSlotLimit,
} from "./settings-manager.js";
import { DEFAULT_SESSION_DEFAULTS } from "../shared/session-defaults.js";

let tempDir: string;
let settingsPath: string;
let secretsPath: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "settings-manager-test-"));
  settingsPath = join(tempDir, "settings.json");
  _resetForTest(settingsPath);
  secretsPath = _getSecretsPathForTest(settingsPath);
});

afterEach(async () => {
  await _flushForTest();
  rmSync(tempDir, { recursive: true, force: true });
  _resetForTest();
});

describe("settings-manager", () => {
  // Until December 2026 each provider's council model was saved with the session defaults.
  it("carries council models saved per provider over to the list of members", async () => {
    const choice = { model: "fable", reasoningEffort: "xhigh" };
    writeFileSync(settingsPath, JSON.stringify({ sessionDefaults: { council: { claude: choice } } }), "utf-8");
    _resetForTest(settingsPath);
    expect(getSettings().councilMembers).toMatchObject([
      { backend: "claude", ...choice, focus: "" },
      { backend: "codex", model: "" },
      { backend: "antigravity", model: "" },
    ]);
    // Going back to the default members is remembered over the old values.
    updateSettings({ councilMembers: null });
    await _flushForTest();
    _resetForTest(settingsPath);
    expect(getSettings().councilMembers).toBeNull();
  });

  it("returns defaults when file is missing", () => {
    expect(getSettings()).toEqual({
      serverName: "",
      serverId: "",
      serverSlug: "local",
      serverTimeZone: "",
      restartUpdatesCheckout: true,
      diagnostics: { inputTrace: false, uiLog: false },
      backupRepoUrl: "",
      backupHost: null,
      pushoverUserKey: "",
      pushoverApiToken: "",
      pushoverDelaySeconds: 30,
      pushoverEnabled: true,
      pushoverEventFilters: {
        needsInput: true,
        review: true,
        notifyMe: true,
        error: true,
        urgent: true,
        overdueTodos: true,
      },
      needsInputReminders: { enabled: true, inactivityMinutes: 120, quietStartHour: 23, quietEndHour: 9, dailyMax: 3 },
      pushoverBaseUrl: "",
      codexLeaderContextWindowOverrideTokens: 1_000_000,
      codexNonLeaderAutoCompactThresholdPercent: 90,
      codexLeaderRecycleThresholdTokens: 260_000,
      codexLeaderCompactionMode: "compact",
      maxKeepAlive: 0,
      heavyRepoModeEnabled: false,
      namerConfig: { backend: "claude" },
      autoNamerEnabled: true,
      assistantOrderEnabled: false,
      transcriptionConfig: {
        apiKey: "",
        baseUrl: "https://api.openai.com/v1",
        customVocabulary: "",
        enhancementEnabled: true,
        enhancementMode: "default",
        enhancementInstructions: "",
        enhancementModel: "gpt-5.4",
        sttModel: "gpt-transcribe",
        sttLanguageHints: [],
      },
      editorConfig: { editor: "none" },
      sleepInhibitorDurationMinutes: 5,
      sidebarViewMode: "recent",
      questmasterCompactSort: { column: "updated", direction: "desc" },
      chatMessageLineHeight: 1.45,
      scenicBackground: "off",
      typingEffect: "scenic",
      typingThrows: { light: "sparks", dark: "sparks" },
      sendKeyScheme: "enter",
      remindLaterUnit: "hours",
      leaderProfilePools: { tako: false, shmi: false, animals: true },
      leaderProfileCollapsedPools: undefined,
      shortcutSettings: undefined,
      sessionDefaults: DEFAULT_SESSION_DEFAULTS,
      workerSlotLimits: { claude: 8, codex: 5, antigravity: 8 },
      councilMembers: null,
      assistantBackend: "auto",
      assistantContextLimitTokens: 256_000,
      updatedAt: expect.any(Number),
      codexLeaderRecycleThresholdTokensByModel: {},
    });
  });

  it("normalizes and persists serverSlug", async () => {
    const updated = updateSettings({ serverSlug: "Dev_Custom" });
    expect(updated.serverSlug).toBe("dev_custom");

    await _flushForTest();
    const saved = JSON.parse(readFileSync(settingsPath, "utf-8"));
    expect(saved.serverSlug).toBe("dev_custom");
  });

  it("stores the server time zone by its canonical IANA name and keeps the old one on invalid input", async () => {
    // The route rejects invalid names; the store also refuses them so TZ never receives a non-zone.
    expect(updateSettings({ serverTimeZone: " america/los_angeles " }).serverTimeZone).toBe("America/Los_Angeles");
    expect(updateSettings({ serverTimeZone: "Not/AZone" }).serverTimeZone).toBe("America/Los_Angeles");

    await _flushForTest();
    expect(JSON.parse(readFileSync(settingsPath, "utf-8")).serverTimeZone).toBe("America/Los_Angeles");

    // An empty value returns to the machine's zone.
    expect(updateSettings({ serverTimeZone: "  " }).serverTimeZone).toBe("");
  });

  it("drops an invalid hand-edited server time zone when loading", () => {
    writeFileSync(settingsPath, JSON.stringify({ serverTimeZone: "Mars/Olympus_Mons" }), "utf-8");
    _resetForTest(settingsPath);
    expect(getSettings().serverTimeZone).toBe("");
  });

  it("updates the server checkout before restarts unless turned off", async () => {
    // Defaults on: Restart Server loads the code landed on the checkout's branch.
    expect(getSettings().restartUpdatesCheckout).toBe(true);
    expect(updateSettings({ restartUpdatesCheckout: false }).restartUpdatesCheckout).toBe(false);
    await _flushForTest();
    expect(JSON.parse(readFileSync(settingsPath, "utf-8")).restartUpdatesCheckout).toBe(false);

    // A hand-edited non-boolean falls back to the default.
    writeFileSync(settingsPath, JSON.stringify({ restartUpdatesCheckout: "no" }), "utf-8");
    _resetForTest(settingsPath);
    expect(getSettings().restartUpdatesCheckout).toBe(true);
  });

  it("keeps every diagnostic off unless the user turned it on", async () => {
    // Diagnostics record developer data, so a missing or malformed value must never turn one on.
    expect(getSettings().diagnostics).toEqual({ inputTrace: false, uiLog: false });
    expect(updateSettings({ diagnostics: { inputTrace: true, uiLog: false } }).diagnostics).toEqual({
      inputTrace: true,
      uiLog: false,
    });
    await _flushForTest();
    expect(JSON.parse(readFileSync(settingsPath, "utf-8")).diagnostics).toEqual({ inputTrace: true, uiLog: false });

    writeFileSync(settingsPath, JSON.stringify({ diagnostics: { inputTrace: "yes" } }), "utf-8");
    _resetForTest(settingsPath);
    expect(getSettings().diagnostics).toEqual({ inputTrace: false, uiLog: false });
  });

  it("rejects invalid direct serverSlug updates", () => {
    const before = getSettings().serverSlug;
    const updated = updateSettings({ serverSlug: "bad slug" });
    expect(updated.serverSlug).toBe(before);
  });

  it("updates and persists pushover settings", async () => {
    const updated = updateSettings({ pushoverUserKey: "po-user" });
    expect(updated.pushoverUserKey).toBe("po-user");
    expect(updated.updatedAt).toBeGreaterThan(0);

    await _flushForTest();
    const saved = JSON.parse(readFileSync(settingsPath, "utf-8"));
    expect(saved.pushoverUserKey).toBe("po-user");
  });

  it("normalizes and persists pushover event filters", async () => {
    const updated = updateSettings({
      pushoverEventFilters: {
        needsInput: false,
        review: true,
        notifyMe: true,
        error: false,
        urgent: true,
        overdueTodos: true,
      },
    });
    expect(updated.pushoverEventFilters).toEqual({
      needsInput: false,
      review: true,
      notifyMe: true,
      error: false,
      urgent: true,
      overdueTodos: true,
    });

    await _flushForTest();
    const saved = JSON.parse(readFileSync(settingsPath, "utf-8"));
    expect(saved.pushoverEventFilters).toEqual({
      needsInput: false,
      review: true,
      notifyMe: true,
      error: false,
      urgent: true,
      overdueTodos: true,
    });
  });

  it("persists follow-up reminder settings and replaces invalid stored fields with defaults", async () => {
    const updated = updateSettings({
      needsInputReminders: { enabled: false, inactivityMinutes: 90, quietStartHour: 22, quietEndHour: 7, dailyMax: 5 },
    });
    expect(updated.needsInputReminders).toEqual({
      enabled: false,
      inactivityMinutes: 90,
      quietStartHour: 22,
      quietEndHour: 7,
      dailyMax: 5,
    });
    await _flushForTest();
    expect(JSON.parse(readFileSync(settingsPath, "utf-8")).needsInputReminders.dailyMax).toBe(5);

    // A hand-edited file with out-of-range values keeps the valid ones.
    writeFileSync(settingsPath, JSON.stringify({ needsInputReminders: { enabled: false, quietStartHour: 30 } }));
    _resetForTest(settingsPath);
    expect(getSettings().needsInputReminders).toEqual({
      enabled: false,
      inactivityMinutes: 120,
      quietStartHour: 23,
      quietEndHour: 9,
      dailyMax: 3,
    });
  });

  it.each([
    undefined,
    true,
    false,
  ])("loads and persists Notify Me=%s without resetting existing preferences", async (notifyMe) => {
    // JSON omits undefined, reproducing existing configuration without this field.
    const existing = {
      pushoverEnabled: false,
      pushoverUserKey: "synthetic-user",
      pushoverApiToken: "synthetic-token",
      pushoverDelaySeconds: 73,
      pushoverEventFilters: { needsInput: false, review: false, error: false, notifyMe },
    };
    writeFileSync(settingsPath, JSON.stringify(existing));
    _resetForTest(settingsPath);
    const expected = {
      ...existing,
      pushoverEventFilters: { ...existing.pushoverEventFilters, notifyMe: notifyMe ?? true },
    };
    expect(getSettings()).toMatchObject(expected);
    // An unrelated save persists the normalized value, and a reload preserves it.
    updateSettings({ serverSlug: "test-server" });
    await _flushForTest();
    _resetForTest(settingsPath);
    expect(getSettings()).toMatchObject(expected);
    expect(JSON.parse(readFileSync(settingsPath, "utf-8"))).toMatchObject(expected);
  });

  it("preserves safe future Codex reasoning defaults instead of dropping them", async () => {
    const updated = updateSettings({
      sessionDefaults: {
        ...DEFAULT_SESSION_DEFAULTS,
        codex: { ...DEFAULT_SESSION_DEFAULTS.codex, reasoningEffort: "future_effort" },
      },
    });

    expect(updated.sessionDefaults!.codex.reasoningEffort).toBe("future_effort");

    await _flushForTest();
    _resetForTest(settingsPath);
    expect(getSettings().sessionDefaults!.codex.reasoningEffort).toBe("future_effort");
  });

  it("normalizes and persists enabled leader profile pools", async () => {
    const updated = updateSettings({ leaderProfilePools: { tako: false, shmi: true, animals: false } });
    expect(updated.leaderProfilePools).toEqual({ tako: false, shmi: true, animals: false });

    await _flushForTest();
    const saved = JSON.parse(readFileSync(settingsPath, "utf-8"));
    expect(saved.leaderProfilePools).toEqual({ tako: false, shmi: true, animals: false });

    _resetForTest(settingsPath);
    expect(getSettings().leaderProfilePools).toEqual({ tako: false, shmi: true, animals: false });
  });

  it("persists collapsed portrait picker groups, keeping only known pools in pool order", async () => {
    // Nothing is stored until the user toggles a group, so the picker's defaults apply until then.
    expect(getSettings().leaderProfileCollapsedPools).toBeUndefined();
    // The picker saves the whole list; stale or unknown ids (a removed pool) must not survive a save.
    const updated = updateSettings({
      leaderProfileCollapsedPools: ["animals", "retired-pool", "tako", "animals"] as never,
    });
    expect(updated.leaderProfileCollapsedPools).toEqual(["tako", "animals"]);

    await _flushForTest();
    _resetForTest(settingsPath);
    expect(getSettings().leaderProfileCollapsedPools).toEqual(["tako", "animals"]);

    // Expanding every group saves an empty list rather than being skipped as "no change".
    updateSettings({ leaderProfileCollapsedPools: [] });
    expect(getSettings().leaderProfileCollapsedPools).toEqual([]);
  });

  it("normalizes and persists centralized session defaults", async () => {
    const updated = updateSettings({
      sessionDefaults: {
        ...DEFAULT_SESSION_DEFAULTS,
        codex: {
          model: "gpt-5.4",
          serviceTier: "priority",
          reasoningEffort: "high",
          internetAccess: true,
          maxContextLength: 250_000,
          effectiveContextWindowPercent: 90,
        },
        claude: {
          model: "claude-sonnet-4-5-20250929",
          permissionMode: "acceptEdits",
          reasoningEffort: "max",
          maxContextLength: 1_000_000,
        },
        antigravity: { model: "gemini-4-hydrogen", permissionMode: "bypassPermissions", reasoningEffort: "high" },
      },
    });

    expect(updated.sessionDefaults).toEqual({
      codex: {
        model: "gpt-5.4",
        serviceTier: "priority",
        reasoningEffort: "high",
        internetAccess: true,
        maxContextLength: 250_000,
        effectiveContextWindowPercent: 90,
      },
      claude: {
        model: "claude-sonnet-4-5-20250929",
        permissionMode: "acceptEdits",
        reasoningEffort: "max",
        maxContextLength: 1_000_000,
      },
      antigravity: { model: "gemini-4-hydrogen", permissionMode: "bypassPermissions", reasoningEffort: "high" },
      leader: DEFAULT_SESSION_DEFAULTS.leader,
      leaderUsesWorkerDefaults: true,
    });

    await _flushForTest();
    const saved = JSON.parse(readFileSync(settingsPath, "utf-8"));
    expect(saved.sessionDefaults.codex.serviceTier).toBe("priority");
    expect(saved.sessionDefaults.claude.maxContextLength).toBe(1_000_000);
    expect(saved.sessionDefaults.antigravity.model).toBe("gemini-4-hydrogen");
  });

  it("migrates legacy session defaults to worker values and shared leader behavior", () => {
    writeFileSync(
      settingsPath,
      JSON.stringify({
        sessionDefaults: {
          codex: { model: "legacy-codex", effectiveContextWindowPercent: 91 },
          claude: { model: "legacy-claude", permissionMode: "plan" },
        },
      }),
    );
    _resetForTest(settingsPath);

    const migrated = getSettings().sessionDefaults!;
    expect(migrated).toMatchObject({
      codex: { model: "legacy-codex", effectiveContextWindowPercent: 91 },
      claude: { model: "legacy-claude", permissionMode: "plan" },
      leader: {
        codex: { model: "legacy-codex" },
        claude: { model: "legacy-claude", permissionMode: "plan" },
      },
      leaderUsesWorkerDefaults: true,
    });
  });

  it("stores OpenAI API keys in a separate secrets file", async () => {
    const updated = updateSettings({
      namerConfig: {
        backend: "openai",
        apiKey: "namer-secret",
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o-mini",
      },
      transcriptionConfig: {
        apiKey: "transcription-secret",
        baseUrl: "https://api.openai.com/v1",
        enhancementEnabled: false,
        enhancementModel: "gpt-5-mini",
      },
    });

    expect(updated.namerConfig).toEqual({
      backend: "openai",
      apiKey: "namer-secret",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
    });
    expect(updated.transcriptionConfig.apiKey).toBe("transcription-secret");

    await _flushForTest();

    const savedSettings = JSON.parse(await readFile(settingsPath, "utf-8"));
    expect(savedSettings.namerConfig).toEqual({
      backend: "openai",
      apiKey: "",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
    });
    expect(savedSettings.transcriptionConfig).toEqual({
      apiKey: "",
      baseUrl: "https://api.openai.com/v1",
      enhancementEnabled: false,
      enhancementModel: "gpt-5-mini",
    });
    expect(JSON.stringify(savedSettings)).not.toContain("namer-secret");
    expect(JSON.stringify(savedSettings)).not.toContain("transcription-secret");

    const savedSecrets = JSON.parse(await readFile(secretsPath, "utf-8"));
    expect(savedSecrets).toEqual({
      namerOpenAIApiKey: "namer-secret",
      openAITestApiKey: "",
      geminiApiKey: "",
      geminiTestApiKey: "",
      transcriptionApiKey: "transcription-secret",
    });
  });

  it("stores the agents' OpenAI test key and the Gemini key with the secrets and reloads them", async () => {
    // Neither key may land in the plain settings file, and both must survive a restart.
    updateSettings({
      transcriptionConfig: {
        apiKey: "live-secret",
        testApiKey: "test-secret",
        geminiApiKey: "gemini-secret",
        geminiTestApiKey: "gemini-test-secret",
        baseUrl: "https://api.openai.com/v1",
        enhancementEnabled: true,
        enhancementModel: "gpt-5-mini",
      },
    });
    await _flushForTest();

    const savedSettings = JSON.parse(await readFile(settingsPath, "utf-8"));
    expect(JSON.stringify(savedSettings)).not.toContain("test-secret");
    expect(JSON.stringify(savedSettings)).not.toContain("gemini-secret");
    const savedSecrets = JSON.parse(await readFile(secretsPath, "utf-8"));
    expect(savedSecrets.openAITestApiKey).toBe("test-secret");
    expect(savedSecrets.geminiApiKey).toBe("gemini-secret");
    expect(savedSecrets.geminiTestApiKey).toBe("gemini-test-secret");
    expect(JSON.stringify(savedSettings)).not.toContain("gemini-test-secret");

    _resetForTest(settingsPath);
    expect(getSettings().transcriptionConfig.testApiKey).toBe("test-secret");
    expect(getSettings().transcriptionConfig.geminiApiKey).toBe("gemini-secret");
    expect(getSettings().transcriptionConfig.geminiTestApiKey).toBe("gemini-test-secret");
    expect(getSettings().transcriptionConfig.apiKey).toBe("live-secret");
  });

  it("persists transcription custom vocabulary and enhancer instructions across reloads", async () => {
    updateSettings({
      transcriptionConfig: {
        apiKey: "",
        baseUrl: "https://api.openai.com/v1",
        enhancementEnabled: true,
        enhancementModel: "gpt-5-mini",
        customVocabulary: "Takode, WsBridge, Questmaster",
        enhancementInstructions: "Always translate into English.",
      },
    });

    await _flushForTest();

    const savedSettings = JSON.parse(await readFile(settingsPath, "utf-8"));
    expect(savedSettings.transcriptionConfig).toEqual({
      apiKey: "",
      baseUrl: "https://api.openai.com/v1",
      enhancementEnabled: true,
      enhancementModel: "gpt-5-mini",
      customVocabulary: "Takode, WsBridge, Questmaster",
      enhancementInstructions: "Always translate into English.",
    });

    _resetForTest(settingsPath);

    expect(getSettings().transcriptionConfig).toEqual({
      apiKey: "",
      baseUrl: "https://api.openai.com/v1",
      enhancementEnabled: true,
      showRawTranscriptFirst: true,
      enhancementMode: "default",
      enhancementInstructions: "Always translate into English.",
      enhancementModel: "gpt-5-mini",
      customVocabulary: "Takode, WsBridge, Questmaster",
      sttModel: "gpt-transcribe",
      sttLanguageHints: [],
    });
  });

  it("keeps Show raw transcript first on unless the user turned it off", async () => {
    // On by default since Dec 19, 2026: a settings file without the field (every file saved before
    // then by a user who never turned it on) gets it on, and an explicit off survives a reload.
    const base = { apiKey: "", baseUrl: "https://api.openai.com/v1", enhancementEnabled: true, enhancementModel: "m" };
    updateSettings({ transcriptionConfig: base });
    await _flushForTest();
    _resetForTest(settingsPath);
    expect(getSettings().transcriptionConfig.showRawTranscriptFirst).toBe(true);

    updateSettings({ transcriptionConfig: { ...base, showRawTranscriptFirst: false } });
    await _flushForTest();
    _resetForTest(settingsPath);
    expect(getSettings().transcriptionConfig.showRawTranscriptFirst).toBe(false);

    updateSettings({ transcriptionConfig: { ...base, showRawTranscriptFirst: true } });
    await _flushForTest();
    _resetForTest(settingsPath);
    expect(getSettings().transcriptionConfig.showRawTranscriptFirst).toBe(true);
  });

  it("persists custom STT models across reloads", async () => {
    // Custom OpenAI-compatible transcription providers can expose model names outside the built-in list.
    updateSettings({
      transcriptionConfig: {
        apiKey: "",
        baseUrl: "https://api.openai.com/v1",
        enhancementEnabled: true,
        enhancementModel: "gpt-5-mini",
        sttModel: "whisper-large-v3",
      },
    });

    await _flushForTest();

    const savedSettings = JSON.parse(await readFile(settingsPath, "utf-8"));
    expect(savedSettings.transcriptionConfig.sttModel).toBe("whisper-large-v3");

    _resetForTest(settingsPath);

    expect(getSettings().transcriptionConfig.sttModel).toBe("whisper-large-v3");
  });

  it("persists voiceCaptureMode preference across reloads", async () => {
    // Save a voice capture mode preference (e.g. user switched to "append" during recording)
    updateSettings({
      transcriptionConfig: {
        apiKey: "",
        baseUrl: "https://api.openai.com/v1",
        enhancementEnabled: true,
        enhancementModel: "gpt-5-mini",
        voiceCaptureMode: "append",
      },
    });

    await _flushForTest();

    const savedSettings = JSON.parse(await readFile(settingsPath, "utf-8"));
    expect(savedSettings.transcriptionConfig.voiceCaptureMode).toBe("append");

    // Reload from disk and verify the preference survived
    _resetForTest(settingsPath);

    expect(getSettings().transcriptionConfig.voiceCaptureMode).toBe("append");
  });

  it("drops the retired Questmaster view mode from saved settings", () => {
    // Questmaster once saved a Cards/Compact choice; its layout now follows the
    // viewport, so a value left in an older settings file must not load back.
    writeFileSync(settingsPath, JSON.stringify({ questmasterViewMode: "compact", sidebarViewMode: "recent" }), "utf-8");
    _resetForTest(settingsPath);

    expect(getSettings()).not.toHaveProperty("questmasterViewMode");
    expect(getSettings().sidebarViewMode).toBe("recent");
  });

  it("reads the retired Topics sidebar view as Threads and drops pinned topics", () => {
    // Topics became tags, so the sidebar's Topics view became the Threads view and topic pins went;
    // an older settings file opens on Threads, which took its place.
    writeFileSync(settingsPath, JSON.stringify({ sidebarViewMode: "topics", sidebarPinnedTopics: ["t-1"] }), "utf-8");
    _resetForTest(settingsPath);

    expect(getSettings().sidebarViewMode).toBe("threads");
    expect(getSettings()).not.toHaveProperty("sidebarPinnedTopics");
  });

  it("reads the retired Spaces sidebar view as the Sessions view", () => {
    // Jiayi (Dec 20) hardly used Spaces, so it was retired and the by-recency view (stored as
    // "recent", labelled Sessions) is what an older settings file opens on.
    writeFileSync(settingsPath, JSON.stringify({ sidebarViewMode: "spaces" }), "utf-8");
    _resetForTest(settingsPath);

    expect(getSettings().sidebarViewMode).toBe("recent");
  });

  it("saves the scenic background and reads anything unknown as Off", async () => {
    // The scenic background is an appearance choice kept on the server for every browser:
    // a saved style survives a reload, and a value no build knows (a retired or mistyped style)
    // loads as Off rather than as a broken style.
    expect(getSettings().scenicBackground).toBe("off");
    updateSettings({ scenicBackground: "rain" });
    await _flushForTest();
    _resetForTest(settingsPath);
    expect(getSettings().scenicBackground).toBe("rain");

    // A retired style loads as the one that took its place, not as Off.
    writeFileSync(settingsPath, JSON.stringify({ scenicBackground: "meadow" }), "utf-8");
    _resetForTest(settingsPath);
    expect(getSettings().scenicBackground).toBe("starfall");

    writeFileSync(settingsPath, JSON.stringify({ scenicBackground: "sakura" }), "utf-8");
    _resetForTest(settingsPath);
    expect(getSettings().scenicBackground).toBe("off");
  });

  it("saves the typing effect and reads anything unknown as the default", async () => {
    // The typing effect is kept on the server for every browser. It defaults to playing only with a
    // scenic background, as it did before it had its own setting, and an unknown value loads as that.
    expect(getSettings().typingEffect).toBe("scenic");
    updateSettings({ typingEffect: "always" });
    await _flushForTest();
    _resetForTest(settingsPath);
    expect(getSettings().typingEffect).toBe("always");

    writeFileSync(settingsPath, JSON.stringify({ typingEffect: "sometimes" }), "utf-8");
    _resetForTest(settingsPath);
    expect(getSettings().typingEffect).toBe("scenic");
  });

  it("saves the throw for each theme and reads anything unknown as that theme's default", async () => {
    // Sparks in both themes by default; a saved choice survives a reload, and an unknown one for a
    // theme falls back to that theme's default without touching the other.
    expect(getSettings().typingThrows).toEqual({ light: "sparks", dark: "sparks" });
    updateSettings({ typingThrows: { light: "leaf", dark: "glints" } });
    await _flushForTest();
    _resetForTest(settingsPath);
    expect(getSettings().typingThrows).toEqual({ light: "leaf", dark: "glints" });

    writeFileSync(settingsPath, JSON.stringify({ typingThrows: { light: "petals", dark: "glints" } }), "utf-8");
    _resetForTest(settingsPath);
    expect(getSettings().typingThrows).toEqual({ light: "sparks", dark: "glints" });
  });

  it("persists Questmaster compact sort across reloads", async () => {
    // Compact-table sort is server-owned so browser reloads and tabs converge.
    updateSettings({ questmasterCompactSort: { column: "feedback", direction: "desc" } });

    await _flushForTest();

    const savedSettings = JSON.parse(await readFile(settingsPath, "utf-8"));
    expect(savedSettings.questmasterCompactSort).toEqual({ column: "feedback", direction: "desc" });

    _resetForTest(settingsPath);

    expect(getSettings().questmasterCompactSort).toEqual({ column: "feedback", direction: "desc" });
  });

  it("normalizes invalid Questmaster compact sort to Updated descending", () => {
    writeFileSync(
      settingsPath,
      JSON.stringify({ questmasterCompactSort: { column: "unknown", direction: "sideways" } }),
      "utf-8",
    );
    _resetForTest(settingsPath);

    expect(getSettings().questmasterCompactSort).toEqual({ column: "updated", direction: "desc" });
  });

  it("leaves shortcut settings unset until the server receives an explicit preference", () => {
    expect(getSettings().shortcutSettings).toBeUndefined();
  });

  it("persists shortcut settings across reloads", async () => {
    // Shortcut preferences are server-owned so browser reloads and tabs converge.
    updateSettings({
      shortcutSettings: {
        enabled: true,
        preset: "vscode-light",
        typeToCompose: true,
        openInSideModifier: "shift",
        overrides: { search_session: "Ctrl+L", voice_stop: null },
      },
    });

    await _flushForTest();

    const savedSettings = JSON.parse(await readFile(settingsPath, "utf-8"));
    expect(savedSettings.shortcutSettings).toEqual({
      enabled: true,
      preset: "vscode-light",
      typeToCompose: true,
      openInSideModifier: "shift",
      overrides: { search_session: "Ctrl+L", voice_stop: null },
    });

    _resetForTest(settingsPath);

    expect(getSettings().shortcutSettings).toEqual({
      enabled: true,
      preset: "vscode-light",
      typeToCompose: true,
      openInSideModifier: "shift",
      overrides: { search_session: "Ctrl+L", voice_stop: null },
    });
  });

  it("normalizes invalid persisted shortcut settings", () => {
    writeFileSync(
      settingsPath,
      JSON.stringify({
        shortcutSettings: {
          enabled: "yes",
          preset: "unknown",
          typeToCompose: true,
          openInSideModifier: "shift",
          overrides: { search_session: "Ctrl+L", missing_action: "Ctrl+M", voice_stop: null, voice_start: 42 },
        },
      }),
      "utf-8",
    );
    _resetForTest(settingsPath);

    expect(getSettings().shortcutSettings).toEqual({
      enabled: false,
      preset: "standard",
      typeToCompose: true,
      openInSideModifier: "shift",
      overrides: { search_session: "Ctrl+L", voice_stop: null },
    });
  });

  it("loads existing settings from disk", () => {
    writeFileSync(
      settingsPath,
      JSON.stringify({
        pushoverUserKey: "existing-user",
        pushoverApiToken: "existing-token",
        updatedAt: 123,
      }),
      "utf-8",
    );

    _resetForTest(settingsPath);

    const settings = getSettings();
    expect(settings.pushoverUserKey).toBe("existing-user");
    expect(settings.pushoverApiToken).toBe("existing-token");
    expect(settings.updatedAt).toBe(123);
  });

  it("falls back to defaults for invalid JSON", () => {
    writeFileSync(settingsPath, "not-json", "utf-8");
    _resetForTest(settingsPath);

    expect(getSettings().pushoverEnabled).toBe(true);
  });

  it("ignores undefined patch values without overwriting existing fields", () => {
    updateSettings({ pushoverUserKey: "po-user" });
    const updated = updateSettings({ pushoverApiToken: "po-token" });

    // pushoverUserKey should still be there
    expect(updated.pushoverUserKey).toBe("po-user");
    expect(updated.pushoverApiToken).toBe("po-token");
  });

  it("migrates legacy plaintext API keys out of the settings file", async () => {
    writeFileSync(
      settingsPath,
      JSON.stringify({
        namerConfig: {
          backend: "openai",
          apiKey: "legacy-namer-secret",
          baseUrl: "https://api.openai.com/v1",
          model: "gpt-4.1-mini",
        },
        transcriptionConfig: {
          apiKey: "legacy-transcription-secret",
          baseUrl: "https://example.invalid/v1",
          enhancementEnabled: false,
          enhancementModel: "gpt-4o-mini",
        },
        updatedAt: 123,
      }),
      "utf-8",
    );

    _resetForTest(settingsPath);

    const loaded = getSettings();
    expect(loaded.namerConfig).toEqual({
      backend: "openai",
      apiKey: "legacy-namer-secret",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4.1-mini",
    });
    expect(loaded.transcriptionConfig).toEqual({
      apiKey: "legacy-transcription-secret",
      baseUrl: "https://example.invalid/v1",
      customVocabulary: "",
      enhancementEnabled: false,
      showRawTranscriptFirst: true,
      enhancementMode: "default",
      enhancementInstructions: "",
      enhancementModel: "gpt-4o-mini",
      sttModel: "gpt-transcribe",
      sttLanguageHints: [],
    });

    await _flushForTest();

    const savedSettings = JSON.parse(await readFile(settingsPath, "utf-8"));
    expect(savedSettings.namerConfig.apiKey).toBe("");
    expect(savedSettings.transcriptionConfig.apiKey).toBe("");

    const savedSecrets = JSON.parse(await readFile(secretsPath, "utf-8"));
    expect(savedSecrets).toEqual({
      namerOpenAIApiKey: "legacy-namer-secret",
      openAITestApiKey: "",
      geminiApiKey: "",
      geminiTestApiKey: "",
      transcriptionApiKey: "legacy-transcription-secret",
    });
  });

  it("normalizes malformed file shape to defaults", () => {
    writeFileSync(
      settingsPath,
      JSON.stringify({
        serverName: 123,
        updatedAt: "x",
      }),
      "utf-8",
    );
    _resetForTest(settingsPath);

    expect(getSettings()).toEqual({
      serverName: "",
      serverId: "",
      serverSlug: "local",
      serverTimeZone: "",
      restartUpdatesCheckout: true,
      diagnostics: { inputTrace: false, uiLog: false },
      backupRepoUrl: "",
      backupHost: null,
      pushoverUserKey: "",
      pushoverApiToken: "",
      pushoverDelaySeconds: 30,
      pushoverEnabled: true,
      pushoverEventFilters: {
        needsInput: true,
        review: true,
        notifyMe: true,
        error: true,
        urgent: true,
        overdueTodos: true,
      },
      needsInputReminders: { enabled: true, inactivityMinutes: 120, quietStartHour: 23, quietEndHour: 9, dailyMax: 3 },
      pushoverBaseUrl: "",
      codexLeaderContextWindowOverrideTokens: 1_000_000,
      codexNonLeaderAutoCompactThresholdPercent: 90,
      codexLeaderRecycleThresholdTokens: 260_000,
      codexLeaderCompactionMode: "compact",
      maxKeepAlive: 0,
      heavyRepoModeEnabled: false,
      namerConfig: { backend: "claude" },
      autoNamerEnabled: true,
      assistantOrderEnabled: false,
      transcriptionConfig: {
        apiKey: "",
        baseUrl: "https://api.openai.com/v1",
        customVocabulary: "",
        enhancementEnabled: true,
        enhancementMode: "default",
        enhancementInstructions: "",
        enhancementModel: "gpt-5.4",
        sttModel: "gpt-transcribe",
        sttLanguageHints: [],
      },
      editorConfig: { editor: "none" },
      sleepInhibitorDurationMinutes: 5,
      sidebarViewMode: "recent",
      questmasterCompactSort: { column: "updated", direction: "desc" },
      chatMessageLineHeight: 1.45,
      scenicBackground: "off",
      typingEffect: "scenic",
      typingThrows: { light: "sparks", dark: "sparks" },
      sendKeyScheme: "enter",
      remindLaterUnit: "hours",
      leaderProfilePools: { tako: false, shmi: false, animals: true },
      leaderProfileCollapsedPools: undefined,
      shortcutSettings: undefined,
      sessionDefaults: DEFAULT_SESSION_DEFAULTS,
      workerSlotLimits: { claude: 8, codex: 5, antigravity: 8 },
      councilMembers: null,
      assistantBackend: "auto",
      assistantContextLimitTokens: 256_000,
      updatedAt: 0,
      codexLeaderRecycleThresholdTokensByModel: {},
    });
  });

  it("gives each leader backend its own worker-slot limit", () => {
    // Defaults: 8 for Claude and Antigravity leaders, 5 for Codex. A saved limit that is out of
    // range or missing (files saved before Antigravity had one) falls back to that backend's default,
    // and any other backend counts as Claude.
    expect(getWorkerSlotLimit("claude-sdk")).toBe(8);
    expect(getWorkerSlotLimit(undefined)).toBe(8);
    expect(getWorkerSlotLimit("codex")).toBe(5);
    expect(getWorkerSlotLimit("antigravity")).toBe(8);

    updateSettings({
      workerSlotLimits: { claude: 12, codex: 3, antigravity: 4 },
    });
    expect(getWorkerSlotLimit("claude-sdk")).toBe(12);
    expect(getWorkerSlotLimit("codex")).toBe(3);
    expect(getWorkerSlotLimit("antigravity")).toBe(4);

    writeFileSync(settingsPath, JSON.stringify({ workerSlotLimits: { claude: 0, codex: 6 } }), "utf-8");
    _resetForTest(settingsPath);
    expect(getSettings().workerSlotLimits).toEqual({
      claude: 8,
      codex: 6,
      antigravity: 8,
    });
  });

  it("drops the retired setting that turned Library topics off for leaders", () => {
    // Topics are always on now: an older file's `leaderTopics: false` is read without error and
    // not kept.
    writeFileSync(settingsPath, JSON.stringify({ leaderTopics: false }), "utf-8");
    _resetForTest(settingsPath);
    expect("leaderTopics" in getSettings()).toBe(false);
  });

  it("runs the assistant on the leaders' backend unless Settings name one, carrying over the Scribes' setting", async () => {
    // An unknown saved value falls back to the default; a backend chosen for the retired Scribes
    // carries over, and their "same as the leader" is the default.
    expect(getSettings().assistantBackend).toBe("auto");
    expect(updateSettings({ assistantBackend: "codex" }).assistantBackend).toBe("codex");
    // The save runs in the background: let it finish before the file is replaced.
    await _flushForTest();
    writeFileSync(settingsPath, JSON.stringify({ assistantBackend: "gemini" }), "utf-8");
    _resetForTest(settingsPath);
    expect(getSettings().assistantBackend).toBe("auto");
    writeFileSync(settingsPath, JSON.stringify({ scribeBackend: "codex" }), "utf-8");
    _resetForTest(settingsPath);
    expect(getSettings().assistantBackend).toBe("codex");
    writeFileSync(settingsPath, JSON.stringify({ scribeBackend: "leader" }), "utf-8");
    _resetForTest(settingsPath);
    expect(getSettings().assistantBackend).toBe("auto");
  });

  it("keeps the assistant within 256K of context unless Settings give another limit in range", async () => {
    // The assistant keeps running, so this limit is what bounds its cost. The Scribes' limit carries over.
    expect(getSettings().assistantContextLimitTokens).toBe(256_000);
    expect(updateSettings({ assistantContextLimitTokens: 128_000 }).assistantContextLimitTokens).toBe(128_000);
    await _flushForTest();
    writeFileSync(settingsPath, JSON.stringify({ assistantContextLimitTokens: 10 }), "utf-8");
    _resetForTest(settingsPath);
    expect(getSettings().assistantContextLimitTokens).toBe(100_000);
    writeFileSync(settingsPath, JSON.stringify({ assistantContextLimitTokens: "big" }), "utf-8");
    _resetForTest(settingsPath);
    expect(getSettings().assistantContextLimitTokens).toBe(256_000);
    writeFileSync(settingsPath, JSON.stringify({ scribeContextLimitTokens: 160_000 }), "utf-8");
    _resetForTest(settingsPath);
    expect(getSettings().assistantContextLimitTokens).toBe(160_000);
  });

  it("normalizes per-model Codex leader recycle thresholds from disk", () => {
    writeFileSync(
      settingsPath,
      JSON.stringify({
        codexLeaderRecycleThresholdTokensByModel: {
          " gpt-5.5 ": 320_000,
          "": 111,
          "gpt-5.4": 430_000.9,
          "gpt-5.3-codex": 0,
        },
      }),
      "utf-8",
    );
    _resetForTest(settingsPath);

    expect(getSettings().codexLeaderRecycleThresholdTokensByModel).toEqual({
      "gpt-5.4": 430_000,
      "gpt-5.5": 320_000,
    });
  });

  it("preserves legacy openrouter fields in settings file without crashing", () => {
    // Old settings files may still contain openrouter fields; ensure we don't crash
    writeFileSync(
      settingsPath,
      JSON.stringify({
        openrouterApiKey: "old-key",
        openrouterModel: "openrouter/free",
        serverName: "Legacy",
        updatedAt: 100,
      }),
      "utf-8",
    );
    _resetForTest(settingsPath);

    const settings = getSettings();
    expect(settings.serverName).toBe("Legacy");
  });

  it("loads settings files that still contain retired LLM auto-approval keys", () => {
    // The LLM auto-approval feature was removed; existing settings files may
    // still carry its keys. Loading must keep the other settings and must not
    // surface the retired keys on the normalized settings object.
    writeFileSync(
      settingsPath,
      JSON.stringify({
        serverName: "Legacy",
        heavyRepoModeEnabled: true,
        autoApprovalEnabled: true,
        autoApprovalModel: "haiku",
        autoApprovalMaxConcurrency: 2,
        autoApprovalTimeoutSeconds: 30,
      }),
      "utf-8",
    );
    _resetForTest(settingsPath);

    const settings = getSettings();
    expect(settings.serverName).toBe("Legacy");
    expect(settings.heavyRepoModeEnabled).toBe(true);
    expect(settings).not.toHaveProperty("autoApprovalEnabled");
    expect(settings).not.toHaveProperty("autoApprovalModel");
  });
});

describe("server name", () => {
  it("returns empty string by default", () => {
    expect(getServerName()).toBe("");
  });

  it("sets and retrieves server name", () => {
    setServerName("Frontend");
    expect(getServerName()).toBe("Frontend");
  });

  it("persists server name to disk", async () => {
    setServerName("Backend");
    await _flushForTest();
    const saved = JSON.parse(readFileSync(settingsPath, "utf-8"));
    expect(saved.serverName).toBe("Backend");
  });

  it("clears name when set to empty string", () => {
    setServerName("Frontend");
    expect(getServerName()).toBe("Frontend");

    setServerName("");
    expect(getServerName()).toBe("");
  });

  it("trims whitespace from server name", () => {
    setServerName("  My Server  ");
    expect(getServerName()).toBe("My Server");
  });

  it("loads serverName from existing settings file", () => {
    writeFileSync(
      settingsPath,
      JSON.stringify({
        serverName: "Saved Name",
        updatedAt: 0,
      }),
      "utf-8",
    );
    _resetForTest(settingsPath);

    expect(getServerName()).toBe("Saved Name");
  });
});

describe("server ID", () => {
  it("getServerId auto-generates a UUID when missing", () => {
    const id = getServerId();
    expect(id).toBeTruthy();
    expect(typeof id).toBe("string");
  });

  it("getServerId returns the same ID on subsequent calls", () => {
    const first = getServerId();
    const second = getServerId();
    expect(first).toBe(second);
  });

  it("getServerId persists to disk", async () => {
    const id = getServerId();
    await _flushForTest();
    const saved = JSON.parse(readFileSync(settingsPath, "utf-8"));
    expect(saved.serverId).toBe(id);
  });

  it("getServerId preserves existing serverId from disk", () => {
    writeFileSync(
      settingsPath,
      JSON.stringify({
        serverName: "",
        serverId: "my-custom-server-id",
        updatedAt: 0,
      }),
      "utf-8",
    );
    _resetForTest(settingsPath);

    expect(getServerId()).toBe("my-custom-server-id");
  });

  it("server name changes do not affect serverId", () => {
    const id = getServerId();
    setServerName("New Name");
    expect(getServerId()).toBe(id);
  });
});

describe("server slug", () => {
  it("defaults prod, dev, and alternate ports to stable slugs", async () => {
    _resetForTest(settingsPath, 3456);
    expect(getServerSlug()).toBe("prod");

    _resetForTest(settingsPath, 3457);
    expect(getServerSlug()).toBe("dev");

    _resetForTest(settingsPath, 3455);
    expect(getServerSlug()).toBe("port-3455");
  });

  it("preserves existing serverSlug from disk", () => {
    writeFileSync(
      settingsPath,
      JSON.stringify({
        serverName: "",
        serverId: "my-custom-server-id",
        serverSlug: "staging",
        updatedAt: 0,
      }),
      "utf-8",
    );
    _resetForTest(settingsPath);

    expect(getServerSlug()).toBe("staging");
  });
});

// Claude/Codex binaries used to be server settings; they are per-machine settings
// now (the host registry). The server moves an older build's values there once,
// so until then the settings file must keep them untouched.
describe("legacy CLI binary settings", () => {
  it("has none to move by default", () => {
    expect(getLegacyMachineSettings()).toBeNull();
    expect(getSettings()).not.toHaveProperty("claudeBinary");
    expect(getSettings().maxKeepAlive).toBe(0);
  });

  it("reads the binaries an older build saved", () => {
    writeFileSync(settingsPath, JSON.stringify({ claudeBinary: "/custom/claude", updatedAt: 0 }), "utf-8");
    _resetForTest(settingsPath);
    expect(getLegacyMachineSettings()).toEqual({ claudeBinary: "/custom/claude", codexBinary: "" });
  });

  // Another settings change before the move must not drop them from the file.
  it("keeps them in the file across other settings writes until cleared", async () => {
    writeFileSync(settingsPath, JSON.stringify({ codexBinary: "/opt/codex/bin/codex", updatedAt: 0 }), "utf-8");
    _resetForTest(settingsPath);
    updateSettings({ maxKeepAlive: 3 });
    await _flushForTest();
    expect(JSON.parse(readFileSync(settingsPath, "utf-8")).codexBinary).toBe("/opt/codex/bin/codex");
  });

  it("removes them from the file once cleared", async () => {
    writeFileSync(settingsPath, JSON.stringify({ claudeBinary: "/usr/local/bin/claude", updatedAt: 0 }), "utf-8");
    _resetForTest(settingsPath);
    clearLegacyMachineSettings();
    await _flushForTest();
    expect(JSON.parse(readFileSync(settingsPath, "utf-8"))).not.toHaveProperty("claudeBinary");
    expect(getLegacyMachineSettings()).toBeNull();
  });
});

describe("editor settings", () => {
  it("defaults editor preference to none", () => {
    expect(getSettings().editorConfig).toEqual({ editor: "none" });
  });

  it("updates and persists editor preference", async () => {
    const updated = updateSettings({ editorConfig: { editor: "cursor" } });
    expect(updated.editorConfig).toEqual({ editor: "cursor" });

    await _flushForTest();
    const saved = JSON.parse(readFileSync(settingsPath, "utf-8"));
    expect(saved.editorConfig).toEqual({ editor: "cursor" });
  });
});

describe("maxKeepAlive settings", () => {
  it("updates and persists maxKeepAlive", async () => {
    const updated = updateSettings({ maxKeepAlive: 5 });
    expect(updated.maxKeepAlive).toBe(5);

    await _flushForTest();
    const saved = JSON.parse(readFileSync(settingsPath, "utf-8"));
    expect(saved.maxKeepAlive).toBe(5);
  });

  it("normalizes negative maxKeepAlive to 0", () => {
    writeFileSync(settingsPath, JSON.stringify({ maxKeepAlive: -3, updatedAt: 0 }), "utf-8");
    _resetForTest(settingsPath);
    expect(getSettings().maxKeepAlive).toBe(0);
  });

  it("normalizes non-integer maxKeepAlive to floor", () => {
    writeFileSync(settingsPath, JSON.stringify({ maxKeepAlive: 3.7, updatedAt: 0 }), "utf-8");
    _resetForTest(settingsPath);
    expect(getSettings().maxKeepAlive).toBe(3);
  });
});

describe("heavyRepoModeEnabled settings", () => {
  it("updates and persists heavyRepoModeEnabled", async () => {
    const updated = updateSettings({ heavyRepoModeEnabled: true });
    expect(updated.heavyRepoModeEnabled).toBe(true);

    await _flushForTest();
    const saved = JSON.parse(readFileSync(settingsPath, "utf-8"));
    expect(saved.heavyRepoModeEnabled).toBe(true);
  });

  it("normalizes missing and non-boolean heavyRepoModeEnabled to false", () => {
    writeFileSync(settingsPath, JSON.stringify({ heavyRepoModeEnabled: "true", updatedAt: 0 }), "utf-8");
    _resetForTest(settingsPath);
    expect(getSettings().heavyRepoModeEnabled).toBe(false);
  });
});

describe("chatMessageLineHeight settings", () => {
  it("updates and persists chat message line height", async () => {
    const updated = updateSettings({ chatMessageLineHeight: 1.36 });
    expect(updated.chatMessageLineHeight).toBe(1.36);

    await _flushForTest();
    const saved = JSON.parse(readFileSync(settingsPath, "utf-8"));
    expect(saved.chatMessageLineHeight).toBe(1.36);
  });

  it("normalizes invalid persisted chat message line height to the default", () => {
    writeFileSync(settingsPath, JSON.stringify({ chatMessageLineHeight: 2.2, updatedAt: 0 }), "utf-8");
    _resetForTest(settingsPath);
    expect(getSettings().chatMessageLineHeight).toBe(1.45);
  });
});

describe("remindLaterUnit settings", () => {
  it("starts at hours, keeps the user's last choice, and reads anything else as hours", async () => {
    // Jiayi (Oct 31): Remind me later's custom unit started at minutes and forgot her choice; it now
    // starts at hours and the server remembers the unit she last picked, for every device.
    expect(getSettings().remindLaterUnit).toBe("hours");
    expect(updateSettings({ remindLaterUnit: "minutes" }).remindLaterUnit).toBe("minutes");
    await _flushForTest();
    expect(JSON.parse(readFileSync(settingsPath, "utf-8")).remindLaterUnit).toBe("minutes");
    writeFileSync(settingsPath, JSON.stringify({ remindLaterUnit: "days", updatedAt: 0 }), "utf-8");
    _resetForTest(settingsPath);
    expect(getSettings().remindLaterUnit).toBe("hours");
  });
});

describe("sendKeyScheme settings", () => {
  // Enter-to-send stays the default so existing users keep their current keybindings.
  it("defaults to enter and persists an explicit mod-enter choice", async () => {
    expect(getSettings().sendKeyScheme).toBe("enter");
    const updated = updateSettings({ sendKeyScheme: "mod-enter" });
    expect(updated.sendKeyScheme).toBe("mod-enter");

    await _flushForTest();
    const saved = JSON.parse(readFileSync(settingsPath, "utf-8"));
    expect(saved.sendKeyScheme).toBe("mod-enter");
  });

  it("normalizes unknown persisted schemes to the default", () => {
    writeFileSync(settingsPath, JSON.stringify({ sendKeyScheme: "ctrl-enter", updatedAt: 0 }), "utf-8");
    _resetForTest(settingsPath);
    expect(getSettings().sendKeyScheme).toBe("enter");
  });
});

describe("initWithPort", () => {
  let portDir: string;

  beforeEach(() => {
    portDir = mkdtempSync(join(tmpdir(), "settings-port-test-"));
  });

  afterEach(() => {
    rmSync(portDir, { recursive: true, force: true });
    _resetForTest();
  });

  /**
   * Helper: patches homedir() so initWithPort writes to our temp directory
   * instead of the real ~/.companion/.
   */
  function initWithPortInDir(port: number, dir: string): string {
    // initWithPort builds the path from homedir(), so we simulate by
    // calling _resetForTest with the expected port-scoped path.
    const portPath = join(dir, `settings-${port}.json`);
    _resetForTest(portPath);
    return portPath;
  }

  it("uses port-scoped file path", async () => {
    const portPath = join(portDir, "settings-9999.json");
    _resetForTest(portPath);

    setServerName("Port Test");
    await _flushForTest();
    expect(existsSync(portPath)).toBe(true);

    const saved = JSON.parse(readFileSync(portPath, "utf-8"));
    expect(saved.serverName).toBe("Port Test");
  });

  it("migrates settings from legacy file when port-scoped file is missing", () => {
    // Write a "legacy" settings file
    const legacyPath = join(portDir, "settings.json");
    writeFileSync(
      legacyPath,
      JSON.stringify({
        serverName: "Legacy Server",
        serverId: "old-shared-id",
        pushoverUserKey: "po-user-key",
        pushoverApiToken: "po-api-token",
        pushoverDelaySeconds: 45,
        pushoverEnabled: false,
        pushoverBaseUrl: "http://example.com",
        updatedAt: 1000,
      }),
      "utf-8",
    );

    // Simulate initWithPort migration by checking file creation
    const portPath = join(portDir, "settings-3456.json");
    // initWithPort would normally check LEGACY_PATH, but since we can't override
    // homedir() easily, test the migration logic directly:
    // read legacy, write port-scoped with cleared serverId
    const raw = readFileSync(legacyPath, "utf-8");
    const legacy = JSON.parse(raw);
    const migrated = { ...legacy, serverId: "", updatedAt: Date.now() };
    writeFileSync(portPath, JSON.stringify(migrated, null, 2), "utf-8");

    _resetForTest(portPath);

    // Pushover settings should be preserved
    const s = getSettings();
    expect(s.pushoverUserKey).toBe("po-user-key");
    expect(s.pushoverApiToken).toBe("po-api-token");
    expect(s.pushoverDelaySeconds).toBe(45);
    expect(s.pushoverEnabled).toBe(false);
    expect(s.pushoverBaseUrl).toBe("http://example.com");
    expect(s.serverName).toBe("Legacy Server");
  });

  it("clears serverId during migration so each instance gets a unique one", () => {
    // Create port-scoped file with cleared serverId (simulating migration)
    const portPath = join(portDir, "settings-3456.json");
    writeFileSync(portPath, JSON.stringify({ serverName: "Migrated", serverId: "", updatedAt: 100 }), "utf-8");
    _resetForTest(portPath);

    // getServerId should auto-generate a new UUID
    const id = getServerId();
    expect(id).toBeTruthy();
    expect(id).not.toBe("old-shared-id");
  });

  it("does not overwrite existing port-scoped file on subsequent starts", () => {
    const portPath = join(portDir, "settings-3456.json");
    writeFileSync(
      portPath,
      JSON.stringify({
        serverName: "Already Configured",
        serverId: "unique-port-id",
        updatedAt: 500,
      }),
      "utf-8",
    );
    _resetForTest(portPath);

    expect(getServerName()).toBe("Already Configured");
    expect(getServerId()).toBe("unique-port-id");
  });

  it("two ports get independent settings", async () => {
    const port3456Path = join(portDir, "settings-3456.json");
    const port3457Path = join(portDir, "settings-3457.json");

    // Set up port 3456
    _resetForTest(port3456Path);
    setServerName("Production");
    const prodId = getServerId();
    await _flushForTest();

    // Set up port 3457
    _resetForTest(port3457Path);
    setServerName("Development");
    const devId = getServerId();
    await _flushForTest();

    // Verify they're independent
    expect(prodId).not.toBe(devId);

    // Re-read from disk via async readFile to avoid NFS close-to-open race
    // (readFileSync after _resetForTest can see stale data on NFS)
    const saved3456 = JSON.parse(await readFile(port3456Path, "utf-8"));
    expect(saved3456.serverName).toBe("Production");

    const saved3457 = JSON.parse(await readFile(port3457Path, "utf-8"));
    expect(saved3457.serverName).toBe("Development");
  });

  it("works cleanly on fresh install with no legacy file", async () => {
    const portPath = join(portDir, "settings-3456.json");
    _resetForTest(portPath);

    // No legacy file, no port-scoped file — should start with defaults
    expect(getServerName()).toBe("");
    expect(getSettings().pushoverUserKey).toBe("");

    // getServerId creates the file and generates a UUID
    const id = getServerId();
    expect(id).toBeTruthy();
    await _flushForTest();
    expect(existsSync(portPath)).toBe(true);
  });
});
