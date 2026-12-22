import { apiGet, err } from "./takode-core.js";

interface InstructionSection {
  heading: string;
  text: string;
}

/**
 * `takode info <session> --instructions [<section>|all]`: what Takode told a session. The whole text is
 * tens of thousands of characters, so without a section it prints the outline to pick from.
 */
export async function printSessionInstructions(
  base: string,
  sessionRef: string,
  section: string | true,
): Promise<void> {
  const { prompt, skills, phaseBriefs } = (await apiGet(
    base,
    `/sessions/${encodeURIComponent(sessionRef)}/system-prompt`,
    { auth: "optional" },
  )) as { prompt: string | null; skills: string[]; phaseBriefs: string[] };
  if (!prompt) err(`Session ${sessionRef} has no recorded instructions: it has not started yet.`);
  if (section === "all") return console.log(prompt);
  const sections = splitInstructionSections(prompt);
  if (section !== true) {
    const found = sections.filter(({ heading }) => heading.toLowerCase().includes(section.toLowerCase()));
    if (found.length === 0)
      err(`No section matches "${section}". Sections: ${sections.map((s) => s.heading).join("; ")}`);
    return console.log(found.map(({ text }) => text).join("\n\n"));
  }
  console.log(
    `Instructions Takode gave session ${sessionRef} when its process last started (${prompt.length} characters):`,
  );
  for (const { heading, text } of sections) console.log(`  ${String(text.length).padStart(6)}  ${heading}`);
  console.log(`Skills it opened: ${skills.join(", ") || "none"}`);
  console.log(`Phase briefs it opened: ${phaseBriefs.join(", ") || "none"}`);
  console.log("It also has the user's own instructions and its repository's CLAUDE.md or AGENTS.md.");
  console.log(
    `Read one: takode info ${sessionRef} --instructions "<part of a heading>"; everything: --instructions all`,
  );
}

/** Split at `#` and `##` headings outside code fences; text before the first heading has none. */
export function splitInstructionSections(markdown: string): InstructionSection[] {
  const sections: InstructionSection[] = [];
  let fence: string | null = null;
  for (const line of markdown.split("\n")) {
    const run = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (run && !fence) fence = run;
    else if (run && fence && run.startsWith(fence)) fence = null;
    const heading = fence || run ? undefined : /^#{1,2} (.+)$/.exec(line)?.[1];
    if (heading || sections.length === 0) sections.push({ heading: heading ?? "(start)", text: line });
    else sections.at(-1)!.text += `\n${line}`;
  }
  return sections.map(({ heading, text }) => ({ heading, text: text.trimEnd() }));
}
