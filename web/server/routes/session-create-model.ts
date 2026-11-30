import { DEFAULT_ANTIGRAVITY_MODEL, getDefaultModelForBackend } from "../../shared/backend-defaults.js";
import {
  resolveModelAuthority,
  type ModelAuthorityCandidate,
  type ModelAuthorityDecision,
  type ModelProvenanceMigration,
} from "../model-identity-contract.js";
import { createModelProvenanceMigration } from "../cli-launcher-model-authority.js";
import type { BackendType } from "../session-types.js";
import { resolveSessionDefaultsForRole } from "../../shared/session-defaults.js";

type SessionCreateModelLauncher = {
  getSession: (sessionId: string) => { backendType?: BackendType; model?: string } | undefined;
  resolveSessionId: (raw: string) => string | null;
};

type ResolveSessionCreateModelOptions = {
  backend: BackendType;
  createdBy?: unknown;
  getClaudeUserDefaultModel: () => Promise<string>;
  /** The model in the user's Codex config, or "" when it sets none. */
  getCodexUserDefaultModel: () => Promise<string>;
  launcher: SessionCreateModelLauncher;
  configuredDefaultModel?: unknown;
  /** An empty string is an explicit "Default" choice, unlike an omitted model. */
  requestedModel?: unknown;
};

type SessionCreateModelBody = {
  createdBy?: unknown;
  model?: unknown;
  role?: unknown;
  isOrchestrator?: unknown;
};

type SessionCreateModelSettings = {
  sessionDefaults?: unknown;
};

type SessionCreateModelResolverDeps = {
  getClaudeUserDefaultModel: () => Promise<string>;
  getCodexUserDefaultModel: () => Promise<string>;
  launcher: SessionCreateModelLauncher;
};

export interface ResolvedSessionCreateModel {
  model?: string;
  modelAuthority?: ModelAuthorityDecision;
  modelProvenanceMigration?: ModelProvenanceMigration;
  modelProvenanceMigrationCreated?: boolean;
}

export async function resolveSessionCreateModel({
  backend,
  createdBy,
  configuredDefaultModel,
  getClaudeUserDefaultModel,
  getCodexUserDefaultModel,
  launcher,
  requestedModel,
}: ResolveSessionCreateModelOptions): Promise<ResolvedSessionCreateModel> {
  const explicitModel = typeof requestedModel === "string" ? requestedModel.trim() : "";
  const creatorId =
    typeof createdBy === "string" && createdBy.trim() ? launcher.resolveSessionId(createdBy.trim()) : null;
  const creator = creatorId ? launcher.getSession(creatorId) : null;
  const creatorModel = typeof creator?.model === "string" ? creator.model.trim() : "";

  if (backend === "codex" && typeof requestedModel === "string" && !explicitModel) {
    // "Default" means Codex's own default, which the picker labels from the same
    // config; saved session defaults and the creator's model must not replace it.
    const codexDefaultModel = (await getCodexUserDefaultModel()).trim();
    const candidates: ModelAuthorityCandidate[] = [
      { source: "managed_fallback", model: getDefaultModelForBackend("codex"), precedence: 100 },
    ];
    if (codexDefaultModel) candidates.push({ source: "codex_default", model: codexDefaultModel, precedence: 400 });
    const modelAuthority = resolveModelAuthority(candidates);
    return { model: modelAuthority.model, modelAuthority };
  }

  if (backend === "codex") {
    const configuredModel = typeof configuredDefaultModel === "string" ? configuredDefaultModel.trim() : "";
    const candidates: ModelAuthorityCandidate[] = [];
    if (explicitModel) candidates.push({ source: "explicit_request", model: explicitModel, precedence: 400 });
    if (configuredModel) candidates.push({ source: "session_default", model: configuredModel, precedence: 300 });
    if (creatorModel && creator?.backendType === backend) {
      candidates.push({ source: "inherited_session", model: creatorModel, precedence: 200 });
    }
    candidates.push({
      source: "managed_fallback",
      model: getDefaultModelForBackend("codex"),
      precedence: 100,
    });
    const modelAuthority = resolveModelAuthority(candidates);
    return { model: modelAuthority.model, modelAuthority };
  }

  if (explicitModel) return { model: explicitModel };
  if (creatorModel && creator?.backendType === backend) return { model: creatorModel };

  if (backend === "claude-sdk") {
    return { model: (await getClaudeUserDefaultModel()) || undefined };
  }
  if (backend === "antigravity") return { model: DEFAULT_ANTIGRAVITY_MODEL };

  return {};
}

/** Bind route dependencies and keep request/default precedence out of the sessions route entrypoint. */
export function createSessionCreateModelResolver({
  getClaudeUserDefaultModel,
  getCodexUserDefaultModel,
  launcher,
}: SessionCreateModelResolverDeps) {
  const resolveForBody = (
    backend: BackendType,
    body: SessionCreateModelBody,
    settings: SessionCreateModelSettings,
    originalRequestedModel: unknown,
  ) =>
    resolveSessionCreateModel({
      backend,
      createdBy: body.createdBy,
      configuredDefaultModel:
        backend === "codex"
          ? resolveSessionDefaultsForRole(
              settings.sessionDefaults,
              body.role === "orchestrator" || body.isOrchestrator === true ? "leader" : "worker",
            ).codex.model
          : undefined,
      getClaudeUserDefaultModel,
      getCodexUserDefaultModel,
      launcher,
      requestedModel: backend === "codex" ? originalRequestedModel : body.model,
    });

  return {
    forCreate: resolveForBody,
    forResume: async (
      backend: BackendType,
      body: SessionCreateModelBody,
      settings: SessionCreateModelSettings,
      originalRequestedModel: unknown,
    ): Promise<ResolvedSessionCreateModel> => {
      if (backend !== "codex") return {};
      const resolved = await resolveForBody(backend, body, settings, originalRequestedModel);
      // An explicit choice, including "Default", is known provenance.
      if (typeof originalRequestedModel === "string" || !resolved.modelAuthority) return resolved;
      return {
        ...resolved,
        modelProvenanceMigration: createModelProvenanceMigration(resolved.modelAuthority, "external_resume"),
        modelProvenanceMigrationCreated: true,
      };
    },
  };
}
