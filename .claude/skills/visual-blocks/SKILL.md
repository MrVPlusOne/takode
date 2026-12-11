---
name: visual-blocks
description: "Use whenever you write a long report, a long answer or an explanation (they default to visual explanations wherever a picture explains better than text), and whenever an answer, report or guided review would explain better with a picture: a system and where it breaks, a concrete case happening, a pipeline or flow, how something unfolds over time, states and what moves between them, a search or branch history, who sends what to whom, what the user sees on screen, before/after, nested counts, numbers across runs or steps. Also use when asked for slides, a presentation or a deck. Explains deciding what to draw before writing markup, the ```visual block, drawing the subject itself in HTML and SVG (with numbered marks whose notes show on hover or tap, and small scripts for step-throughs and toggles), Takode's optional visual kit and its theme colours, the Mermaid and chart helpers, phone width, light and dark, the required preview with `takode visual preview` and the self-critique before publishing, outside resources, and slide decks (`slides: true` reports shown one slide at a time, with speaker notes that Play reads aloud)."
---

# Visual blocks

A ```visual fence in any Markdown you write (chat answers, `takode report` files, guided-review overviews and stop notes) shows a visual you write in HTML, CSS and SVG, in both themes, at phone and desktop width. Takode runs it in a sandboxed frame, so a mistake can't break the app, but a mistake still makes your answer worse. Preview every visual before you publish it.

## Visual first

When you write a long report or a long answer, or explain something (how a system works, why something failed, what changed, how a result came about), assume the reader is a visual learner. Plan the explanation around pictures they can walk through, and let prose carry what pictures can't: the answer in a sentence first, then each picture with only the sentences it can't say itself. A good visual explanation is easier to follow than the text it replaces, and more interesting to look at: the reader takes in the whole at a glance, then follows it part by part.

Use a picture only where it explains better than words. Draw when the reader needs to see **order or timing** (three or more steps, a pipeline, events on a time axis, a branch history), **states and transitions**, **who talks to whom** (agents, hosts, services), **what the user sees** (a screen, a field, a menu), **containment** (1,600 tasks, 220 of them with a sidecar, 10 that matter), **a system and where it goes wrong**, **one concrete case happening**, or **numbers across two dimensions** (runs by benchmarks, gains with noise ranges). Keep an argument, a tradeoff, a single fact, and a ranked list or a plan whose only structure is its order in prose. Short replies need no visual.

- One idea per visual, small enough to take in at once (about a dozen labelled parts). A report with several ideas has several visuals, with prose between them.
- Asked to make something you already wrote more visual, don't turn each section of your text into a visual: design the pictures afresh from the subject, and leave the parts that read best as sentences in prose.
- A leader asked for a substantial visual walkthrough, or a report that needs several visuals, may hand it to a focused worker: give it the facts and sources (not a prose draft to re-box), who the reader is and what they should come to understand, and review what comes back. Quick visuals stay inline.

## Decide what to draw before any markup

Before writing markup, settle a short brief for yourself, as if handing the visual to another agent (it stays in your notes, not in the answer):

1. **The question.** What one thing should the reader be able to answer by pointing at the picture? ("Which step writes the file the checker trusts?", "Where does the time go?")
2. **The subject.** What will you draw: the real objects and where things happen (machines, processes, files, screens, people, the steps of one real run), or one concrete case shown happening (a real input, a real run, its actual numbers, or a clearly labelled made-up example when explaining a general mechanism)?
3. **What stays prose.** Which facts have no shape of their own and belong in sentences before or after the picture?
4. **Not a reformat.** Would the picture's labels paste back as the bullets you already wrote? Then you are re-laying your text, not drawing: go back to 2.

Design goals for what you then draw:

- **The structure shows without reading.** Position, arrows, containment, scale and order carry the meaning; words are labels of a few words next to what they name.
- **Problems sit where they happen.** A failure, a risk or a weak spot is marked on the part or the edge where it occurs, not listed beside the picture.
- **Concrete beats generic.** A real case, with its actual names, numbers and screens, teaches more than boxes standing for categories. For an analysis, a good case and a bad case side by side, drawn as the thing itself, often explains best.
- **It can be walked.** The eye has a path through it (left to right, top to bottom, numbered marks, a time axis), and the prose follows the same path.
- **It fits its subject.** Different subjects get different pictures. If every visual you make looks like the same stack of cards, you are not drawing the subjects.

## Draw the subject, not boxes of text

The best visual draws the thing it explains, the way someone who knows it well would sketch it on a whiteboard: time runs along an axis, states are nodes joined by labelled arrows, a search is a tree that branches and merges, a screen looks like the screen. Readers then see the structure at a glance, and the words become labels on it.

A row of boxes holding sentences is a list with borders. Check each visual: if its boxes would read the same as bullet points, either write the bullets or draw the real structure. Some shapes that carry more than boxes:

- **A system map with its weak spots:** machines or containers as regions, the real objects inside them (files, screens, queues, processes), arrows for what flows where and who trusts what, and a numbered mark on the exact part or edge where each thing goes wrong.
- **A concrete case shown happening:** one case followed end to end, or a good case and a bad case side by side, drawn as the thing itself (the window, the file, the field, the numbers), so the reader sees the difference instead of reading about it.
- **Lanes on a time axis:** one lane per actor, events as dots at their times, arrows for what causes what, a shaded band for a gap, a lag or a window. Good for races, delays and "this lands before that".
- **States and transitions:** the states as nodes, transitions as arrows labelled with what triggers them (solid for what a person does, dashed for what arrives later), and the edge where things go wrong in a warning tone.
- **A tree or graph:** a search that branches, with states that merge and the one path that ends in the failure; a branch history as forks and merges (draw dates only when they matter).
- **The screen itself:** the field with its text, the ghost text and the caret, the menu with its items, drawn at a readable size, rather than a description of them. Draw the parts that matter, roughly as they look; it needn't be pixel-exact.
- **A step-through:** when the story is "what happens, step by step", draw every step on one picture (numbered marks on the lanes, the screen before and after), list the steps under it, and add Back and Next that highlight one step and dim the rest. The picture stays complete without a tap.
- **Real proportions:** sizes, durations and counts drawn to scale (bars, areas, a timeline in milliseconds), or a chart (see Helpers).

Write it by hand: you know the subject, so choose the layout that fits it. Hand-placed inline SVG suits drawings with short labels (the kit's SVG classes give themed boxes, regions, arrows and labels ready-made). Put labels on the drawing next to what they name, with room to spare around lines and arrowheads; keep a small legend only for line styles or colours that need one, and add a caption line for the takeaway.

Labels on a drawing are a few words. When a spot needs a sentence, give it a **numbered mark**: `<circle class="tk-mark" cx="120" cy="80" data-note="The script writes the screenshots itself."/>` in SVG, or `<span class="tk-mark" data-note="…"></span>` in HTML, with `data-tone` or `data-role` for its colour. The kit numbers the marks in order, shows a mark's note when the reader hovers over it or taps it, and writes the numbered key under the drawing (or into an empty `<ol class="tk-key"></ol>` where you place one), so still pictures and exports carry every note; repeat the notes in `alt:`. Keep notes to a sentence: the drawing still carries the answer. When something really needs wrapping text (a side-by-side comparison, the rows of a table, a screen or code panel), lay those boxes out in HTML (CSS grid or flex) and draw only the connectors in SVG; don't use them to turn the steps or parts of a system into a stack of text cards. Facts with no shape of their own (a list of PRs, three outcomes) can sit under the drawing as a short list or kit rows; the drawing carries the structure.

## Colour

Most of a good visual is neutral, and the little colour it has means something. Colour that decorates, or a different hue for every box, makes a picture noisy and hard to read, and many hues side by side rarely look good together.

- **Structure in neutrals.** Boxes, regions, lines and words take the kit's card, border, arrow and ink colours. A `tk-node` or `tk-zone` without a role or tone is the normal case.
- **One or two accent hues, each with one meaning,** plus `--tk-bad` for what goes wrong. Give actors role colours only when telling them apart is the point of the picture; otherwise leave them neutral. Keep each colour's meaning the same in every visual of the page.
- **Colour the shapes, not the words.** Labels, titles and values stay in `--tk-fg` and `--tk-muted`; a coloured outline, mark, dot or bar beside them carries the meaning. Colour text only for the one thing the reader must notice, such as a failing number, and then with a tone.
- **Fills stay faint.** Tint boxes with the kit's `--tk-tint` mix; don't place pastel boxes of several hues side by side. Save a solid fill for the few marks that matter, such as a bar or a dot.
- **Tones mean status.** `good`, `bad` and `warn` say how something went; don't use them as one more category colour.
- **Use the kit's colours.** They share one lightness and a moderate saturation, so any two of them sit together calmly in both themes; colours you pick yourself rarely do.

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
- **Light and dark.** Every visual shows in the reader's theme. Take colours from the kit's theme variables, which change with it: `var(--tk-fg)` and `--tk-muted` for text, `--tk-bg`, `--tk-card` and `--tk-code` for fills, `--tk-border` and `--tk-arrow` for lines (too faint for text), the tones for status (`--tk-good`, `--tk-bad`, `--tk-warn`, `--tk-look`, `--tk-decide`, `--tk-checked`, `--tk-primary`) and the roles (`--tk-role-purple`, `blue`, `green`, `orange`, `pink`, `teal`, `grey`). When actors (you, an agent, the server, a file) need telling apart, give each one role colour and keep it in every visual of the page. Tint a fill by mixing a colour into the card: `color-mix(in srgb, var(--tk-role-blue) var(--tk-tint), var(--tk-card))` (or into `transparent` for a faint zone). Prefer these over colours of your own (see Colour for how much to use); when none fits, give the colour a dark value in a `<style>` under `html.dark` (or `@media (prefers-color-scheme: dark)`, which follows Takode's theme too). Never write fixed colours like `#fff`, pastel fills or `color: #0f172a` alone: light boxes glare on the dark theme and dark text vanishes on it. Leave the page background transparent; the visual sits on the feed.
- **Tells the story before any tap.** Readers see a still picture first: the visual as it stands once loaded, before anyone taps. On iPhones, a visual with scripts shows only that still picture in the feed, with an Open button that runs it in its own tab. So the loaded state must already explain the point; scripts only highlight, filter or step through what is already drawn.
- **Small, calm scripts.** Add a script only when interaction needs it (a step-through, a toggle); without one, a visual shows the same everywhere and needs no Open on iPhones. Scripts handle taps and keys; nothing loops forever, polls or animates without end. Plain JavaScript in a `<script>` at the end of the body is enough; no frameworks. Plain `<button>`s get Takode's look (`aria-pressed="true"` marks the chosen one). The preview shows only the loaded state and can't press buttons, so keep the logic simple enough to check by reading it.
- **Self-contained.** A visual can't load anything from outside: no scripts, stylesheets, fonts or images from other sites, and no requests from scripts. Draw images as SVG, or embed a small one as a `data:` URL. See Outside resources for the rare exception.
- **Size.** Up to 256 KB of source and 6,000 elements. Keep it to about one phone screen or two; the feed cuts a visual at 2,400 px behind Show all.

## The kit

The kit gives Takode's `--tk-*` theme colours (above), SVG classes for hand-drawn diagrams (`rect.tk-node`, `rect.tk-zone`, `path.tk-edge`, `text.tk-label`, numbered marks), and ready-made shapes for generic content where drawing your own adds nothing: a row of headline numbers, bars for a few values, a before/after, a callout. `data-tone="decide|look|checked|good|bad|warn|muted|primary"` colours by status and `data-role="purple|blue|green|orange|pink|teal|grey"` gives each actor one colour, on any kit shape, SVG class or Mermaid node. Read `kit.md` in this skill's folder before using any kit shape, SVG class or numbered mark: it has the exact markup and its caveats (the kit's fill beats a plain `fill=` attribute, `tk-edge` draws its own arrowhead, set `text-anchor` yourself). Kit shapes hold text, so they come after you have decided what to draw, never instead of it.

## Helpers

- **Diagrams:** `<pre class="tk-mermaid">flowchart TB …</pre>` renders Mermaid in Takode's theme, when an automatic layout of a larger graph beats placing nodes by hand. Prefer `TB` layouts and short labels; `class nodeId decide` (any tone or role) colours a node. Wide diagrams (sequence diagrams with many participants, gitGraph) scroll sideways on phones: draw those yourself or use `tk-seq`.
- **Charts:** `<script type="application/json" class="tk-chart">{Vega-Lite spec}</script>`. Data inline, units on axes, uncertainty as a labelled range; the width fills the column. Don't set colours.

## Always preview

```bash
takode visual preview visual.txt      # the fence body, or a file with the whole fence
```

It renders the visual on the Takode server at a phone's and a desktop's message width, dark and light, writes four PNGs and `sheet.png` with all four in one image, and prints checks: missing alt text, script errors, sideways scrolling on phones, text under 11 px, bright boxes in the dark theme, text too faint to read, blocked outside resources, too many elements, too tall, slow. The checks cover layout only. **Read the sheet** (open a single PNG when small labels or overlaps are hard to judge there) and judge the content too:

- Can the reader answer your brief's question by pointing at the picture, from its structure and short labels rather than by reading sentences?
- Would its labels read the same as bullet points? Then draw the real structure, or write prose.
- Is colour doing a job: mostly neutral, one or two accent hues that each mean something, words in ink?
- Is the phone version readable, and do both themes look right?

Before publishing, critique it once more: imagine the user replies "this is boxes of text, not illustrative, do better". If you can already see a better picture, draw that one now. Fix what's wrong and preview again before you publish, then paste the same text into the ```visual fence. The preview is for you: don't mention it in the answer.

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
