# The visual kit

Takode's kit has ready-made shapes in Takode's look for generic content, where drawing your own adds nothing: a row of headline numbers, bars for a few values, a before/after, a short chain of steps with nothing more to draw, a callout. They need no CSS and follow the theme and phone width by themselves. They hold text, so they come after you have decided what to draw, never instead of it: a stack of stage boxes holding sentences is a list with borders. The SVG classes at the end are the part most drawings use.

| Shape | Markup |
|---|---|
| Stat cards | `<div class="tk-stats"><div class="tk-stat" data-tone="decide"><b>5</b><span>decisions</span></div>…</div>` |
| Chain of short steps (arrows between boxes of a few words; stacks top-down on phones) | `<div class="tk-flow">` with `.tk-box`, `.tk-card` or `.tk-stage` children. Add `tk-numbered` to number stages, `tk-down` to always stack. Label the arrow into a box with `<span class="tk-in">case index</span>` as its first child. |
| Stage contents | `<h3>`, `<div class="tk-sub">`, `<div class="tk-steps"><div class="tk-step">Step<small>detail</small></div>…</div>`, `<div class="tk-out"><span>output</span></div>`, `<div class="tk-aside">` for a dashed side note |
| Sequence (who sends what) | `<div class="tk-seq"><div class="tk-msg"><span class="tk-actor" data-tone="look">Worker</span><span class="tk-to"></span><span class="tk-actor">Server</span><span>message</span></div>…</div>`; add `tk-back` to a reply |
| Timeline | `<div class="tk-timeline"><div class="tk-event" data-tone="look"><time>when or lane</time>What happened</div>…</div>` |
| Before / after, side by side | `<div class="tk-compare"><div class="tk-side" data-tone="bad"><h4>Before</h4><ul><li>…</li></ul></div>…</div>` |
| Findings with chips | `<div class="tk-rows"><div class="tk-head">Header</div><div class="tk-row" data-tone="decide"><div>What<small>why</small></div><div class="tk-chips"><span class="tk-chip">area</span></div></div>…</div>` |
| Nested counts | `<div class="tk-nest"><div class="tk-set"><b>1,600</b><span>tasks</span><div class="tk-set" data-tone="look">…</div></div></div>` |
| Bars | `<div class="tk-bars"><div class="tk-bar" data-tone="look"><span>Label</span><i style="--v:.62"></i><b>62%</b></div>…</div>` (`--v` from 0 to 1) |
| Callout | `<div class="tk-note" data-tone="warn"><b>Note:</b> …</div>` |
| Small labels | `.tk-section` (uppercase heading), `.tk-lead`, `.tk-caption`, `.tk-legend > span[data-tone]`, `.tk-badge[data-tone]`, `code` |
| Cards grid | `<div class="tk-grid"><div class="tk-card">…</div></div>` |
| Zone (a machine, layer or team holding boxes) | `<div class="tk-zone" data-role="grey"><h4>DevBox</h4>…boxes or a tk-flow…</div>`; zones can be `tk-flow` children |
| SVG classes | `rect.tk-node` (tinted box), `rect.tk-zone` (dashed region), `path.tk-edge` (a line ending in an arrowhead of its own colour; add `tk-dashed`, `tk-both`), `text.tk-label` (13 px, semibold), `text.tk-small` (11.5 px, muted), `text.tk-zone-label`; `data-role` or `data-tone` colours boxes, regions and edges (the kit's fill beats a plain `fill=` attribute, so colour these through `data-tone`, `data-role` or `style=`). Labels stay in ink: a role never colours text, a tone does (keep that for the one thing to notice), and zone labels are always muted. Set `text-anchor` yourself |
| Numbered marks (a note on a spot of the drawing) | SVG: `<circle class="tk-mark" cx="120" cy="80" data-note="What happens here" data-tone="bad"/>` (radius 10 unless you set `r`); HTML: `<span class="tk-mark" data-note="…"></span>`. The kit numbers them in document order, shows a mark's note on hover, tap or keyboard focus, and writes the numbered key at the end of the visual (inside its one wrapper `div`, if it has one) or into an empty `<ol class="tk-key"></ol>` you place. Still pictures and exports keep the key. Repeat the notes in `alt:`. |

Use colour sparingly (see Colour in SKILL.md): neutral shapes by default, one or two accent hues. Tones colour by status: `data-tone="decide|look|checked|good|bad|warn|muted|primary"`. Roles give actors their colour: `data-role="purple|blue|green|orange|pink|teal|grey"`, with a `tk-legend` once when the drawing doesn't label them. Both work on every kit shape, on the SVG classes and as Mermaid classes.
