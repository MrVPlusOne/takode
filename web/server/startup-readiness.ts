import type { ensureBuiltInQuestJourneyPhaseData } from "./quest-journey-phases.js";
import type { ensureQuestmasterIntegration } from "./quest-integration.js";
import type { QuestSkillOptions } from "./quest-skill.js";
import type { ensureSkillSymlinks } from "./skill-symlink.js";
import type { ensureTakodeIntegration } from "./takode-integration.js";

export interface PreListenStartupReadinessDeps {
  ensureQuestmasterIntegration: typeof ensureQuestmasterIntegration;
  ensureTakodeIntegration: typeof ensureTakodeIntegration;
  ensureBuiltInQuestJourneyPhaseData: typeof ensureBuiltInQuestJourneyPhaseData;
  ensureSkillSymlinks: typeof ensureSkillSymlinks;
}

export interface PreListenStartupReadinessOptions {
  port: number;
  packageRoot: string;
  startupSkillSlugs: string[];
  /** What the generated quest skill says; a remote node uses the defaults until its coordinator sends the setting. */
  questSkill?: QuestSkillOptions;
}

export async function runPreListenStartupReadiness(
  deps: PreListenStartupReadinessDeps,
  options: PreListenStartupReadinessOptions,
): Promise<void> {
  await deps.ensureQuestmasterIntegration(options.port, options.packageRoot, options.questSkill);
  await deps.ensureTakodeIntegration(options.packageRoot);
  await deps.ensureBuiltInQuestJourneyPhaseData({ packageRoot: options.packageRoot });
  await deps.ensureSkillSymlinks(options.startupSkillSlugs);
}
