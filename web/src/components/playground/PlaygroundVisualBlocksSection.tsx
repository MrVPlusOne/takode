import type { ChatMessage } from "../../types.js";
import { MessageBubble } from "../MessageBubble.js";
import { Card, Section } from "./shared.js";

const fence = (body: string) => `\`\`\`visual\n${body}\n\`\`\``;

/** A kit visual: runs no code, so every device shows it as written. */
const KIT_MESSAGE: ChatMessage = {
  id: "playground-visual-kit",
  role: "assistant",
  timestamp: 0,
  content: `**The agents never talk to each other.** The server's lease and landing queue coordinate them:\n\n${fence(
    [
      "title: One landing run with two workers",
      "alt: Both workers submit and wait for the lease; the server gives it to A, whose landing run tests every waiting change once, pushes and tells both they landed.",
      "---",
      '<div class="tk-stats"><div class="tk-stat" data-tone="look"><b>2</b><span>workers waiting</span></div><div class="tk-stat" data-tone="checked"><b>1</b><span>test run</span></div></div>',
      '<div class="tk-flow tk-numbered"><div class="tk-stage"><h3>Submit</h3><div class="tk-sub">each worker</div></div><div class="tk-stage"><span class="tk-in">lease</span><h3>Land</h3><div class="tk-sub">stack, test once, push</div></div><div class="tk-stage" data-tone="checked"><h3>Landed</h3><div class="tk-sub">both hear it</div></div></div>',
    ].join("\n"),
  )}\n\nA failure bounces only the change that caused it.`,
};

/** Roles, a zone and a caption: one colour per actor, the way design walkthroughs draw architecture. */
const ROLES_MESSAGE: ChatMessage = {
  id: "playground-visual-roles",
  role: "assistant",
  timestamp: 0,
  content: fence(
    [
      "title: Who runs where",
      "alt: You use the browser on your laptop; on the DevBox the leader dispatches workers, and workers write memory notes.",
      "caption: Figure 1. One colour per actor, the same in every figure: you purple, leaders blue, workers orange, files teal.",
      "---",
      '<div class="tk-legend"><span data-role="purple">you</span><span data-role="blue">leader</span><span data-role="orange">workers</span><span data-role="teal">files</span></div>',
      '<div class="tk-flow"><div class="tk-zone" data-role="grey"><h4>Laptop</h4><div class="tk-box" data-role="purple"><h3>You</h3><div class="tk-sub">browser</div></div></div>',
      '<div class="tk-zone"><h4>DevBox</h4><div class="tk-flow tk-down"><div class="tk-box" data-role="blue"><h3>Leader</h3></div><div class="tk-box" data-role="orange"><span class="tk-in">dispatch</span><h3>Workers</h3></div></div></div>',
      '<div class="tk-box" data-role="teal"><span class="tk-in">writes</span><h3>Memory</h3><div class="tk-sub">git notes</div></div></div>',
    ].join("\n"),
  ),
};

/**
 * The default kind of visual: the subject drawn by hand in SVG (lanes on a time axis), with a small
 * step-through script. Desktop Chrome runs it in place; where frames would share Takode's process
 * (Safari, iPhones) it shows the server's still picture with Open, which runs it in its own tab.
 */
const DRAWN_MESSAGE: ChatMessage = {
  id: "playground-visual-drawn",
  role: "assistant",
  timestamp: 0,
  content: fence(
    [
      "title: A refill lands inside the publish lag",
      "alt: Three lanes over time: you, Tako Tab and Accessibility. 1. You type see; Tako Tab sees the keys at once. 2. A refill arrives 18 ms later and Tako Tab reads Accessibility, which still shows the old text. 3. The app publishes your letters at 40 ms, too late.",
      "caption: Nothing is wrong in any one step; the bug is the order.",
      "---",
      "<style>.lane{fill:var(--tk-muted);font-size:12px}.ev{fill:var(--tk-card);stroke:var(--tk-arrow);stroke-width:1.5}.on .ev{stroke:var(--tk-primary);stroke-width:2.5}.dim{opacity:.35}.n{font-size:12px;fill:var(--tk-fg);text-anchor:middle}</style>",
      '<svg viewBox="0 0 400 170" style="width:100%;max-width:560px" role="img">',
      '<rect x="120" y="8" width="170" height="150" rx="6" fill="color-mix(in srgb, var(--tk-warn) 14%, transparent)"/>',
      '<text x="205" y="22" class="lane" text-anchor="middle">publish lag</text>',
      '<text x="4" y="54" class="lane">You</text><text x="4" y="100" class="lane">Tako Tab</text><text x="4" y="146" class="lane">Accessibility</text>',
      '<path d="M90 50H396M90 96H396M90 142H396" stroke="var(--tk-border)"/>',
      '<g data-step="1"><circle class="ev" cx="120" cy="50" r="11"/><text class="n" x="120" y="54">1</text></g>',
      '<g data-step="2"><circle class="ev" cx="205" cy="96" r="11"/><text class="n" x="205" y="100">2</text></g>',
      '<g data-step="3"><circle class="ev" cx="290" cy="142" r="11"/><text class="n" x="290" y="146">3</text></g>',
      "</svg>",
      '<p><button id="next" type="button">Next step</button> <span id="say">All three steps, in order.</span></p>',
      "<script>var steps=['You type “see”: Tako Tab sees the keys at once.','The refill lands and reads Accessibility: still the old text.','The app publishes your letters, too late.'],i=-1;",
      "document.getElementById('next').onclick=function(){i=(i+1)%3;document.querySelectorAll('[data-step]').forEach(function(g,k){g.setAttribute('class',k===i?'on':'dim')});document.getElementById('say').textContent=(i+1)+'. '+steps[i]};</script>",
    ].join("\n"),
  ),
};

/**
 * A system map with numbered marks: the kit numbers them, shows a mark's note on hover or tap
 * and writes the key under the drawing, so still pictures and exports keep every note. Runs no
 * code of its own, so every device shows it in place.
 */
const MARKS_MESSAGE: ChatMessage = {
  id: "playground-visual-marks",
  role: "assistant",
  timestamp: 0,
  content: fence(
    [
      "title: Who makes the files the checker trusts",
      "alt: The runner's task script writes output files and the checker's matcher trusts them. 1. The task script can write into output directly, so it can make the evidence itself. 2. The checker never asks who wrote a file.",
      "---",
      '<div style="max-width:560px"><svg viewBox="0 0 400 190" role="img">',
      '<rect class="tk-zone" x="6" y="10" width="180" height="170" data-role="orange"/><text class="tk-zone-label" x="18" y="30" data-role="orange">Runner</text>',
      '<rect class="tk-node" x="24" y="48" width="140" height="40" data-role="orange"/><text class="tk-label" x="94" y="73" text-anchor="middle">task script</text>',
      '<rect class="tk-node" x="24" y="124" width="140" height="40" data-role="teal"/><text class="tk-label" x="94" y="149" text-anchor="middle">output/</text>',
      '<path class="tk-edge" d="M94 88 V122" data-tone="bad"/>',
      '<circle class="tk-mark" cx="114" cy="105" data-tone="bad" data-note="The task script can write into output/ directly, so it can make the evidence itself."/>',
      '<rect class="tk-zone" x="214" y="10" width="180" height="170" data-role="blue"/><text class="tk-zone-label" x="226" y="30" data-role="blue">Checker</text>',
      '<rect class="tk-node" x="234" y="124" width="140" height="40" data-role="blue"/><text class="tk-label" x="304" y="149" text-anchor="middle">matcher</text>',
      '<path class="tk-edge" d="M166 144 H232"/>',
      '<circle class="tk-mark" cx="200" cy="144" data-tone="bad" data-note="The checker never asks who wrote a file."/>',
      "</svg></div>",
    ].join("\n"),
  ),
};

/** A source over the size limit: shown as its plain-text version, never drawn. */
const TOO_LARGE_MESSAGE: ChatMessage = {
  id: "playground-visual-too-large",
  role: "assistant",
  timestamp: 0,
  content: fence(
    `title: An oversized table\nalt: Every row of the export, as a table.\n---\n<table>${"<tr><td>row</td></tr>".repeat(14000)}</table>`,
  ),
};

export function PlaygroundVisualBlocksSection() {
  return (
    <Section
      title="Visual Blocks"
      description="A ```visual fence: the agent's own HTML and SVG, with Takode's kit and theme, in a sandboxed frame. Visuals load one at a time near the viewport; one that hangs or slows Takode is stopped and, on that device, shown as a still picture with Run. Where frames would share Takode's process (Safari, iPhones), a visual with scripts shows the server's still picture with Open, which runs it in its own tab. Diagram and chart helpers and the server's still pictures need the backend."
    >
      <Card label="Drawn by hand: lanes on a time axis, with a step-through">
        <div className="max-w-[640px]" data-testid="playground-visual-drawn">
          <MessageBubble message={DRAWN_MESSAGE} sessionId="playground-visuals" />
        </div>
      </Card>
      <Card label="Numbered marks: hover or tap a number for its note; the key is written under the drawing">
        <div className="max-w-[640px]" data-testid="playground-visual-marks">
          <MessageBubble message={MARKS_MESSAGE} sessionId="playground-visuals" />
        </div>
      </Card>
      <Card label="Kit visual in an answer (no scripts)">
        <div className="max-w-[640px]" data-testid="playground-visual-kit">
          <MessageBubble message={KIT_MESSAGE} sessionId="playground-visuals" />
        </div>
      </Card>
      <Card label="Roles, a zone and a caption">
        <div className="max-w-[640px]" data-testid="playground-visual-roles">
          <MessageBubble message={ROLES_MESSAGE} sessionId="playground-visuals" />
        </div>
      </Card>
      <Card label="Too large to show: its plain-text version instead">
        <div className="max-w-[430px]" data-testid="playground-visual-too-large">
          <MessageBubble message={TOO_LARGE_MESSAGE} sessionId="playground-visuals" />
        </div>
      </Card>
    </Section>
  );
}
