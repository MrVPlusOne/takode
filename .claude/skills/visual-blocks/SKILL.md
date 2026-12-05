---
name: visual-blocks
description: "Use when an answer, report or guided review would explain better with a picture than with prose or a table: a pipeline or flow, how something unfolds over time, states and what moves between them, a search or branch history, who sends what to whom, what the user sees on screen, before/after, nested counts, numbers across runs or steps. Also use when asked for slides, a presentation or a deck. Explains the ```visual block, drawing the subject itself in HTML and SVG (with small scripts for step-throughs and toggles), Takode's optional visual kit and its theme colours, the Mermaid and chart helpers, phone width, light and dark, the required preview with `takode visual preview` before publishing, outside resources, and slide decks (`slides: true` reports shown one slide at a time, with speaker notes that Play reads aloud)."
---

# Visual blocks

A ```visual fence in any Markdown you write (chat answers, `takode report` files, guided-review overviews and stop notes) shows a visual you write in HTML, CSS and SVG, in both themes, at phone and desktop width. Takode runs it in a sandboxed frame, so a mistake can't break the app, but a mistake still makes your answer worse. Preview every visual before you publish it.

## When a visual helps

Draw when the reader needs to see **order or timing** (three or more steps, a pipeline, events on a time axis, a branch history), **states and transitions**, **who talks to whom** (agents, hosts, services), **what the user sees** (a screen, a field, a menu), **containment** (1,600 tasks, 220 of them with a sidecar, 10 that matter), or **numbers across two dimensions** (runs by benchmarks, gains with noise ranges). Don't draw an argument, a tradeoff or a single fact: write a sentence.

- Lead with the one-sentence answer in prose, then the visual, then only what the picture can't say.
- One idea per visual, small enough to take in at once (about a dozen labelled parts). A report with several ideas has several visuals, with prose between them.

## Draw the subject, not boxes of text

The best visual draws the thing it explains, the way someone who knows it well would sketch it on a whiteboard: time runs along an axis, states are nodes joined by labelled arrows, a search is a tree that branches and merges, a screen looks like the screen. Readers then see the structure at a glance, and the words become labels on it.

A row of boxes holding sentences is a list with borders. Check each visual: if its boxes would read the same as bullet points, either write the bullets or draw the real structure. Some shapes that carry more than boxes:

- **Lanes on a time axis:** one lane per actor, events as dots at their times, arrows for what causes what, a shaded band for a gap, a lag or a window. Good for races, delays and "this lands before that".
- **States and transitions:** the states as nodes, transitions as arrows labelled with what triggers them (solid for what a person does, dashed for what arrives later), and the edge where things go wrong in a warning tone.
- **A tree or graph:** a search that branches, with states that merge and the one path that ends in the failure; a branch history as forks and merges (draw dates only when they matter).
- **The screen itself:** the field with its text, the ghost text and the caret, the menu with its items, drawn at a readable size, rather than a description of them. Draw the parts that matter, roughly as they look; it needn't be pixel-exact.
- **A step-through:** when the story is "what happens, step by step", draw every step on one picture (numbered marks on the lanes, the screen before and after), list the steps under it, and add Back and Next that highlight one step and dim the rest. The picture stays complete without a tap.
- **Real proportions:** sizes, durations and counts drawn to scale (bars, areas, a timeline in milliseconds), or a chart (see Helpers).

Write it by hand: you know the subject, so choose the layout that fits it. Hand-placed inline SVG suits drawings with short labels (the kit's SVG classes give themed boxes, arrows and labels ready-made). When boxes must hold sentences that wrap, lay the boxes out in HTML (CSS grid or flex) and draw only the connectors in SVG. Put labels on the drawing next to what they name, with room to spare around lines and arrowheads; keep a small legend only for line styles or colours that need one, and add a caption line for the takeaway. Facts with no shape of their own (a list of PRs, three outcomes) can sit under the drawing as a short list or kit rows; the drawing carries the structure.

## Format

````
```visual
title: Short title shown above the visual
alt: Plain-text version of everything the visual says. Read aloud, copying and search use it, so make it complete.
caption: Optional. One muted line under the visual stating its takeaway.
---
<svg viewBox="0 0 400 220" role="img">...</svg>
```
````

`alt:` is required. The HTML is the body of a page. Takode adds its kit stylesheet, theme and font, so `<style>`, `<svg>`, `<script>` and plain HTML all work as written.

A visual's sandbox can't load local files. For a real photo, screenshot or plot file, don't use a visual: in a `takode report` file (and a deck), write a Markdown image, `![caption](/abs/path/photo.jpg)` or a path relative to the report file. It shows as the picture, read from the machine your session runs on.

## Making it work everywhere

- **Phone first.** A message column is about 400 px wide on a phone and 760 px on a desktop. An SVG with a `viewBox` scales to its width, text included: a drawing 860 units wide shrinks to under half on a phone, and 13 px labels become 6 px. Draw about 400 units wide with labels of 12 or 13 px, so text stays at 11 px or more on a phone, and stack parts top to bottom. Text runs wider than it looks in the source, about 7 px per character at 12 px, so leave room or put long labels on their own line. A long time axis that must stay wide can scroll sideways on purpose: wrap the SVG in `<div style="overflow-x:auto">` and give it a `min-width`.
- **Desktop too.** A drawing sized for the phone doubles on a desktop: wrap the whole visual in `<div style="max-width:560px">` (not on slides, which have room), so blocks under the drawing line up with it. Media queries see the visual's own width, so `@media (min-width: 600px)` can put two stacked parts side by side on a desktop.
- **Light and dark.** Every visual shows in the reader's theme. Take colours from the kit's theme variables, which change with it: `var(--tk-fg)` and `--tk-muted` for text, `--tk-bg`, `--tk-card` and `--tk-code` for fills, `--tk-border` and `--tk-arrow` for lines (too faint for text), the tones for status (`--tk-good`, `--tk-bad`, `--tk-warn`, `--tk-look`, `--tk-decide`, `--tk-checked`, `--tk-primary`) and the roles (`--tk-role-purple`, `blue`, `green`, `orange`, `pink`, `teal`, `grey`). Give each actor (you, an agent, the server, a file) one role colour and keep it in every visual of the page. Tint a fill by mixing a colour into the card: `color-mix(in srgb, var(--tk-role-blue) var(--tk-tint), var(--tk-card))` (or into `transparent` for a faint zone). Prefer these over colours of your own; when none fits, give the colour a dark value in a `<style>` under `html.dark` (or `@media (prefers-color-scheme: dark)`, which follows Takode's theme too). Never write fixed colours like `#fff`, pastel fills or `color: #0f172a` alone: light boxes glare on the dark theme and dark text vanishes on it. Leave the page background transparent; the visual sits on the feed.
- **Tells the story before any tap.** Readers see a still picture first: the visual as it stands once loaded, before anyone taps. On iPhones, a visual with scripts shows only that still picture in the feed, with an Open button that runs it in its own tab. So the loaded state must already explain the point; scripts only highlight, filter or step through what is already drawn.
- **Small, calm scripts.** Add a script only when interaction needs it (a step-through, a toggle); without one, a visual shows the same everywhere and needs no Open on iPhones. Scripts handle taps and keys; nothing loops forever, polls or animates without end. Plain JavaScript in a `<script>` at the end of the body is enough; no frameworks. Plain `<button>`s get Takode's look (`aria-pressed="true"` marks the chosen one). The preview shows only the loaded state and can't press buttons, so keep the logic simple enough to check by reading it.
- **Self-contained.** A visual can't load anything from outside: no scripts, stylesheets, fonts or images from other sites, and no requests from scripts. Draw images as SVG, or embed a small one as a `data:` URL. See Outside resources for the rare exception.
- **Size.** Up to 256 KB of source and 6,000 elements. Keep it to about one phone screen or two; the feed cuts a visual at 2,400 px behind Show all.

## The kit

Takode's kit has ready-made shapes in Takode's look for generic content, where drawing your own adds nothing: a row of headline numbers, bars for a few values, a before/after, a simple chain of steps, a callout. They need no CSS and follow the theme and phone width by themselves. They hold text, so they don't replace drawing the subject.

| Shape | Markup |
|---|---|
| Stat cards | `<div class="tk-stats"><div class="tk-stat" data-tone="decide"><b>5</b><span>decisions</span></div>…</div>` |
| Flow or pipeline (arrows between boxes; stacks top-down on phones) | `<div class="tk-flow">` with `.tk-box`, `.tk-card` or `.tk-stage` children. Add `tk-numbered` to number stages, `tk-down` to always stack. Label the arrow into a box with `<span class="tk-in">case index</span>` as its first child. |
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
| SVG classes | `rect.tk-node` (tinted box), `rect.tk-zone` (dashed region), `path.tk-edge` (a line ending in an arrowhead of its own colour; add `tk-dashed`, `tk-both`), `text.tk-label` (13 px, semibold), `text.tk-small` (11.5 px, muted), `text.tk-zone-label`; `data-role` or `data-tone` colours any of them, edges and text included (the kit's fill beats a plain `fill=` attribute, so colour these through `data-tone`, `data-role` or `style=`); set `text-anchor` yourself |

Tones colour by status: `data-tone="decide|look|checked|good|bad|warn|muted|primary"`. Roles give actors their colour: `data-role="purple|blue|green|orange|pink|teal|grey"`, with a `tk-legend` once when the drawing doesn't label them. Both work on every kit shape, on the SVG classes and as Mermaid classes.

## Helpers

- **Diagrams:** `<pre class="tk-mermaid">flowchart TB …</pre>` renders Mermaid in Takode's theme, when an automatic layout of a larger graph beats placing nodes by hand. Prefer `TB` layouts and short labels; `class nodeId decide` (any tone or role) colours a node. Wide diagrams (sequence diagrams with many participants, gitGraph) scroll sideways on phones: draw those yourself or use `tk-seq`.
- **Charts:** `<script type="application/json" class="tk-chart">{Vega-Lite spec}</script>`. Data inline, units on axes, uncertainty as a labelled range; the width fills the column. Don't set colours.

## Always preview

```bash
takode visual preview visual.txt      # the fence body, or a file with the whole fence
```

It renders the visual on the Takode server at a phone's and a desktop's message width, dark and light, writes four PNGs and prints checks: missing alt text, script errors, sideways scrolling on phones, text under 11 px, bright boxes in the dark theme, text too faint to read, blocked outside resources, too many elements, too tall, slow. **Look at all four images.** Ask whether the picture explains the point at a glance, whether the phone version is still readable, and whether both themes look right; fix what's wrong and preview again before you publish. Then paste the same text into the ```visual fence. The preview is for you: don't mention it in the answer.

## Outside resources

Visuals load nothing from other sites, so they look the same everywhere, work offline and don't tell other sites who is reading. When a visual genuinely needs something that can't be inlined, such as a library too big to paste in or a public image the point depends on, list the sites in the header:

```
external: https://cdn.jsdelivr.net https://upload.wikimedia.org
```

Each entry is an `https://` origin; scripts, styles, fonts, images and requests may then come from those sites. The visual then shows correctly only where both the reader's device and the Takode server can reach them, so prefer drawing it yourself.

## Slides

When asked for slides, a presentation or a deck, publish a `takode report` file written as a deck. Takode shows it one slide at a time with each slide's speaker notes under it, previous/next, full screen and Play, which reads each slide's notes aloud where the deck is shown and turns to the next slide when they end. The user can comment on a whole slide or on text in it, and the comment tells you which slide. A PDF export has one slide per page.

**Write the script first.** Decide what you would say, slide by slide, and write it as the slide's notes: complete spoken sentences that carry the explanation. Then put on the slide only what the audience needs to see while hearing it: a short heading, a few words, and a visual, a chart of just the numbers you talk about, or a short code block. Most of the words belong in the notes, very few on the slide. A slide that reads like a page of the report has failed; a slide whose notes repeat it word for word has too.

````markdown
---
slides: true
---

# The deck's title

Notes:

One or two sentences on what this talk covers and why it matters.

---

## Keys use file contents

```visual
...
```

Notes:

What you would say over this slide, as plain sentences. It is read aloud on Play, so write it to be heard: no tables, bullets or code here.
````

- `slides: true` front matter opens the file. A `---` line with a blank line before it starts the next slide (`---` inside a fence, like a visual's header, doesn't).
- `Notes:` alone on a line, with a blank line before it, ends what the slide shows; everything after it, up to the next slide, is the slide's notes. Every slide should have notes. A slide without them is read aloud from its own text on Play.
- A slide that starts with a `#` heading is a title slide and sits in the middle. Give every other slide a `##` heading: it names the slide in the slide list.
- **A slide is one screen.** On wide screens it is a 16:9 slide laid out at 1280x720 with large text; visuals draw half again as large. Aim for a heading, one visual or a code block of up to about 12 lines, and at most a line or two of text. A longer slide shrinks, down to half size, and then scrolls, which reads badly when presenting: split it into two slides, and move words into the notes.
- Keep a minimal style: one idea per slide, no decoration, no text the notes don't talk about, and visuals that show only what the notes discuss.
- On a phone held upright each slide shows as a page at reading size that scrolls, so the same file works there.

## How visuals run

Every visual runs in a sandboxed frame with no access to Takode. Takode stops a visual that hangs, crashes, keeps the processor busy or slows the app, and from then on that device shows it as a still picture (drawn on the server) with a Run button. On iPhones and in Safari, where a frame would share Takode's own process, a visual with scripts shows as the still picture the server drew, with an Open button that runs it in its own browser tab. If the server can't draw it cleanly (a script that loops or errors, or a visual far too big), those readers see its alt text instead.
