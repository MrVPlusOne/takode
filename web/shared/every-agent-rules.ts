/** The leader instructions' section on rules the user states for every agent; other text points to it by name. */
export const EVERY_AGENT_RULES_HEADING = "Rules for Every Agent";

/**
 * Printed after a leader's memory commit. Leaders mostly record a rule the user states right away, in
 * the memory of their own session space, where the others never see it: this is the moment to ask.
 */
export const EVERY_AGENT_RULES_COMMIT_HINT = `Only this session space reads this note. If it holds a rule the user stated for how agents work anywhere, ask them now, unless you already did, whether to write it into their personal instructions (${EVERY_AGENT_RULES_HEADING} in your instructions).`;
