---
name: confirm
description: Confirm the user's intent before doing any work. Invoke this skill whenever the user includes /confirm anywhere in their message -- even mid-sentence, even if it looks like conversational agreement (e.g. "/confirm Yes, do it"). The /confirm token is always a skill invocation, never conversational. Do not take action on the specific instruction or change request under /confirm until the confirm workflow completes.
---

# Confirm

Use this skill whenever the user includes `/confirm` anywhere in their message, even mid-sentence, even if it looks like conversational agreement (e.g. "/confirm Yes, do it"). The `/confirm` token is always a skill invocation, never conversational.

The purpose is to eliminate ambiguity before execution begins.
The pause is instruction-scoped: it applies to the request being confirmed, not to unrelated work that is already underway.

## Core Rules

- Do not start the specific task or change request under `/confirm` yet.
- Do not make edits, launch jobs, or take any irreversible action for that gated instruction before explicit user confirmation.
- Do not treat `/confirm` as an implicit pause on unrelated active work.
- Be concise, but thorough enough to remove ambiguity.
- Prefer easy-to-read bullet points over long paragraphs.
- Put major assumptions and important non-goals directly in `Understanding` when misunderstanding them could materially change the outcome.
- Ask the most important clarification questions first. A second round is fine when the first answers expose deeper ambiguity.
- Put the detailed confirmation text in the `needs-input` context; do not split it between chat and the notification.

## Required Response Structure

Always structure the confirmation with these 2 sections in this order:

### Understanding

- Restate the user's intended goal, deliverable, scope, constraints, and expected next step.
- Include major assumptions inline instead of creating a separate assumptions section.
- Include what you believe you should and should not do if that distinction matters.
- Keep this section compact. Do not repeat the same idea in multiple bullets.

### Clarification Questions

- Ask only the highest-leverage questions needed to eliminate ambiguity.
- Prefer a short first batch over every conceivable question.
- If nothing remains unclear, say `- None.`
- Fold any ambiguity into the questions instead of creating a separate ambiguities section.

Deliver the confirmation through a notification instead of chat text that precedes a tool call, because text written before a tool call in the same response may never be shown:

- Run `takode notify needs-input "<brief summary>" --context-file -` with the full two-section confirmation as the context (quoted heredoc) and the confirmation as its question. Takode shows the context right before the question card; do not repeat it in chat. Leaders add `--answers uN` for the user message being confirmed.
- Keep the notification summary short and specific to the decision or confirmation needed.
- Include suggested replies for each question or confirmation, as the User notifications rules in your instructions describe.
- Do not use suggested answers instead of writing the full confirmation context and questions.
- Do not add a final one-sentence confirmation prompt such as `Please confirm or correct.`
- Do not add a horizontal divider for a final confirmation sentence.
- After the notification, end the turn with at most a brief text-only line; leaders mark it as commentary (`[thread:main:C]` or `[thread:q-N:C]`).

## Question Prioritization

Prioritize questions in this order:

1. Goal-changing ambiguity
2. Scope boundaries
3. Deliverable format
4. Execution-affecting constraints
5. Non-goals that could cause expensive misunderstandings
6. Secondary preferences

## After the User Responds

- If the user corrects or clarifies the request and ambiguity remains, produce the same response structure again with the updated understanding as the context of a fresh `takode notify needs-input` notification.
- If the user confirms the understanding, proceed with execution following that confirmed understanding.

## Quality Bar

A good `/confirm` response:

- makes the intended work legible
- exposes risky assumptions early
- asks only the questions that matter
- is concise enough that the user can scan it quickly
- leaves no important ambiguity before execution starts
