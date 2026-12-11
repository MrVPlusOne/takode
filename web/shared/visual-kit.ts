/**
 * Takode's visual kit: the stylesheet and frame script every visual block gets.
 *
 * Agents mostly draw their own HTML and SVG; the kit gives them Takode's theme colours as
 * `--tk-*` variables, plus ready-made shapes in Takode's own look for generic content (pipelines
 * and flows, steps, timelines, before/after, stat cards, rows with chips, nested sets, bars,
 * notes, zones and diagram shapes for hand-laid SVG, numbered marks), in both themes and narrowing to phone
 * widths. Tones (`data-tone="decide|look|checked|good|bad|warn|muted|primary"`) colour by
 * status; roles (`data-role="purple|blue|green|orange|pink|teal|grey"`) give each actor in a
 * picture (you, agents, the server, files) one colour that means nothing else.
 *
 * The frame script reports the frame's height (and, live, a heartbeat and a still copy) to the page, forwards
 * link taps, makes `prefers-color-scheme` follow Takode's theme, reports loads the content
 * security policy blocked, numbers the marks (`.tk-mark`), writes their key and shows a mark's
 * note on hover or tap (in every mode, so still pictures and exports have the key too), and in
 * live mode renders the diagram (`.tk-mermaid`) and chart
 * (`.tk-chart`, Vega-Lite) helpers with Takode's theme. It sets
 * `window.__tkVisual.ready` once the visual has settled, which the server renderer
 * waits for too.
 */

export const VISUAL_KIT_CSS = String.raw`
:root {
  --tk-bg: #F5F5F0; --tk-card: #FFFFFF; --tk-fg: #1a1a18; --tk-muted: #6f6a60; --tk-border: rgba(0,0,0,0.13);
  --tk-code: #ECE9DF; --tk-arrow: #b3ada2; --tk-primary: #ae5630;
  /* Tones and roles share one lightness and a moderate chroma (OKLCH), so any two sit together
     calmly on the warm page; only --tk-bad is stronger, as the accent for what goes wrong. */
  --tk-decide: #9c5d21; --tk-look: #346ca3; --tk-checked: #3b834e; --tk-good: #347d48; --tk-bad: #b63b35;
  --tk-warn: #875814; --tk-tone-muted: #8f897e;
  --tk-role-purple: #765ca2; --tk-role-blue: #3d6daa; --tk-role-green: #347d48; --tk-role-orange: #a76029;
  --tk-role-pink: #a14f72; --tk-role-teal: #0b7f7f; --tk-role-grey: #726e67;
  --tk-tint: 7%;
  color-scheme: light;
  font: 14.5px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
}
html.dark {
  --tk-bg: #1e1e1e; --tk-card: #181818; --tk-fg: #eeeeee; --tk-muted: #8f8f8f; --tk-border: rgba(255,255,255,0.10);
  --tk-code: #111111; --tk-arrow: #5f5f5f; --tk-primary: #d98a5f;
  --tk-decide: #dd9b5f; --tk-look: #76ace4; --tk-checked: #73bf88; --tk-good: #66ba7f; --tk-bad: #f07e79;
  --tk-warn: #e5c370; --tk-tone-muted: #8a8a8a;
  --tk-role-purple: #b59ce3; --tk-role-blue: #7faee9; --tk-role-green: #73bf88; --tk-role-orange: #e29c65;
  --tk-role-pink: #e590b1; --tk-role-teal: #62c0bc; --tk-role-grey: #9e9b96;
  --tk-tint: 10%;
  /* Scrollbars and form controls inside the visual follow its theme. */
  color-scheme: dark;
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: transparent; color: var(--tk-fg); }
body { overflow-x: auto; overflow-y: hidden; padding: 1px; }
html[data-tk-mode="static"] *, html[data-tk-mode="static"] *::before, html[data-tk-mode="static"] *::after {
  animation: none !important; transition: none !important;
}
p { margin: 0 0 8px; }
h3, h4 { margin: 0; font-size: 15px; font-weight: 650; }
h4 { font-size: 14px; }
small { color: var(--tk-muted); font-size: 12.5px; }
code { font: 12.5px ui-monospace, SFMono-Regular, Menlo, monospace; background: var(--tk-code); padding: 1px 5px; border-radius: 4px; color: var(--tk-primary); }
a { color: var(--tk-primary); text-decoration: none; }
a:hover { text-decoration: underline; }
svg { max-width: 100%; }
/* Buttons for step-throughs and toggles, in Takode's look. */
button { font: inherit; font-size: 13px; color: var(--tk-fg); background: var(--tk-card); border: 1px solid var(--tk-border); border-radius: 8px; padding: 4px 11px; cursor: pointer; }
button:disabled { opacity: 0.45; cursor: default; }
button[aria-pressed="true"] { border-color: var(--tk-primary); box-shadow: inset 0 0 0 1px var(--tk-primary); }

[data-tone] { --tone: var(--tk-tone-muted); }
[data-tone="decide"] { --tone: var(--tk-decide); }
[data-tone="look"] { --tone: var(--tk-look); }
[data-tone="checked"] { --tone: var(--tk-checked); }
[data-tone="good"] { --tone: var(--tk-good); }
[data-tone="bad"] { --tone: var(--tk-bad); }
[data-tone="warn"] { --tone: var(--tk-warn); }
[data-tone="primary"] { --tone: var(--tk-primary); }
/* Roles: one colour per actor, the same in every shape and every visual of a page. */
[data-role="purple"] { --tone: var(--tk-role-purple); }
[data-role="blue"] { --tone: var(--tk-role-blue); }
[data-role="green"] { --tone: var(--tk-role-green); }
[data-role="orange"] { --tone: var(--tk-role-orange); }
[data-role="pink"] { --tone: var(--tk-role-pink); }
[data-role="teal"] { --tone: var(--tk-role-teal); }
[data-role="grey"] { --tone: var(--tk-role-grey); }

.tk-lead { font-size: 16px; margin: 0 0 12px; }
.tk-section { font-size: 11.5px; letter-spacing: .06em; text-transform: uppercase; color: var(--tk-muted); margin: 14px 0 8px; font-weight: 600; }
.tk-section:first-child { margin-top: 0; }
.tk-muted { color: var(--tk-muted); }
.tk-caption { text-align: center; color: var(--tk-muted); font-size: 12.5px; margin: 8px 0 0; }

/* Stat cards */
.tk-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(128px, 1fr)); gap: 8px; margin: 0 0 12px; }
.tk-stat { background: var(--tk-card); border: 1px solid var(--tk-border); border-radius: 10px; padding: 7px 12px; min-width: 0; }
.tk-stat b { display: block; font-size: 21px; font-weight: 650; line-height: 1.25; }
.tk-stat:is([data-tone], [data-role]) b::before { content: ""; display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--tone); margin-right: 7px; vertical-align: middle; }
.tk-stat span { display: block; font-size: 12.5px; color: var(--tk-muted); }

/* Boxes */
.tk-box, .tk-stage, .tk-card { background: var(--tk-card); border: 1px solid var(--tk-border); border-radius: 12px; padding: 10px 13px; min-width: 0; }
.tk-box { border-radius: 9px; padding: 7px 11px; }
.tk-box:is([data-tone], [data-role]), .tk-card:is([data-tone], [data-role]) { border-color: color-mix(in srgb, var(--tone) 55%, transparent); background: color-mix(in srgb, var(--tone) var(--tk-tint), var(--tk-card)); }
.tk-stage > h3, .tk-card > h3 { counter-increment: tk-stage; }
.tk-flow { counter-reset: tk-stage; }
.tk-flow.tk-numbered > .tk-stage > h3::before { content: counter(tk-stage); display: inline-flex; width: 20px; height: 20px; border-radius: 50%; background: var(--tk-fg); color: var(--tk-bg); font-size: 12px; align-items: center; justify-content: center; margin-right: 7px; vertical-align: 1px; }
.tk-sub { color: var(--tk-muted); font-size: 12.5px; margin: 2px 0 8px; }

/* Flows: boxes or stages joined by arrows; a .tk-in span inside a box labels the arrow into it */
.tk-flow { display: flex; align-items: stretch; gap: 34px; margin: 0 0 10px; }
.tk-flow > * { flex: 1 1 0; position: relative; }
.tk-flow > * + *::before { content: ""; position: absolute; left: -31px; top: 50%; width: 26px; height: 2px; background: var(--tk-arrow); }
.tk-flow > * + *::after { content: ""; position: absolute; left: -9px; top: calc(50% - 4px); border-left: 7px solid var(--tk-arrow); border-top: 5px solid transparent; border-bottom: 5px solid transparent; }
.tk-flow.tk-down { flex-direction: column; }
.tk-flow.tk-down { gap: 26px; }
.tk-flow.tk-down > * + *::before { left: calc(50% - 1px); top: -22px; width: 2px; height: 18px; }
.tk-flow.tk-down > * + *::after { left: calc(50% - 5px); top: -8px; border-top: 7px solid var(--tk-arrow); border-left: 5px solid transparent; border-right: 5px solid transparent; border-bottom: 0; }
.tk-in { position: absolute; font: 11px ui-monospace, Menlo, monospace; color: var(--tk-muted); white-space: nowrap; left: -32px; top: calc(50% + 6px); width: 30px; text-align: center; overflow: visible; }
.tk-flow:not(.tk-down) .tk-in { writing-mode: vertical-rl; transform: rotate(180deg); top: auto; bottom: calc(50% + 8px); left: -26px; width: auto; }
.tk-flow.tk-down .tk-in { left: calc(50% + 8px); top: -21px; width: auto; text-align: left; }

/* Steps: a vertical chain inside a stage or on its own */
.tk-steps { display: flex; flex-direction: column; margin: 0; padding: 0; list-style: none; }
.tk-step { border: 1px solid var(--tk-border); border-radius: 8px; padding: 6px 10px; font-size: 13.5px; background: var(--tk-bg); position: relative; }
.tk-step + .tk-step { margin-top: 14px; }
.tk-step + .tk-step::before { content: ""; position: absolute; left: 50%; top: -15px; width: 2px; height: 14px; background: var(--tk-arrow); }
.tk-step small { display: block; }
.tk-step:is([data-tone], [data-role]) { border-color: color-mix(in srgb, var(--tone) 55%, transparent); }
.tk-out { margin-top: 8px; display: flex; flex-wrap: wrap; gap: 6px; }
.tk-out > * { font-size: 12.5px; border: 1px dashed var(--tk-arrow); border-radius: 6px; padding: 2px 8px; color: var(--tk-muted); }
.tk-aside { margin-top: 10px; border: 1.5px dashed var(--tk-arrow); border-radius: 10px; padding: 8px 12px; font-size: 13px; color: var(--tk-muted); }
.tk-aside b { color: var(--tk-fg); font-weight: 600; }

/* Badges and chips */
.tk-badge { display: inline-block; font-size: 12px; line-height: 1.45; border-radius: 10px; padding: 2px 9px; margin-top: 6px; font-weight: 550; color: var(--tone, var(--tk-muted)); background: color-mix(in srgb, var(--tone, var(--tk-muted)) var(--tk-tint), transparent); }
.tk-badge::before { content: ""; display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: currentColor; margin-right: 6px; vertical-align: 1px; }
.tk-badge[data-tone="checked"]::before, .tk-badge[data-tone="good"]::before { content: "\2713"; width: auto; height: auto; background: none; font-size: 11px; }
.tk-badge code { font-size: 11.5px; padding: 0 4px; }
.tk-chips { display: flex; flex-wrap: wrap; gap: 5px; }
.tk-chip { font-size: 12px; border: 1px solid var(--tk-border); border-radius: 6px; padding: 1px 7px; background: var(--tk-bg); white-space: nowrap; }
.tk-chip.tk-wide { border-style: dashed; white-space: normal; }
.tk-legend { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 12.5px; color: var(--tk-muted); margin: 0 0 8px; }
.tk-legend > :is([data-tone], [data-role])::before { content: ""; display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--tone); margin-right: 6px; }

/* Rows: one finding per row, a tone mark, text and chips */
.tk-rows { background: var(--tk-card); border: 1px solid var(--tk-border); border-radius: 12px; overflow: hidden; margin: 0 0 10px; }
.tk-rows > .tk-head { padding: 9px 14px; border-bottom: 1px solid var(--tk-border); font-size: 14px; }
.tk-row { display: grid; grid-template-columns: 14px minmax(0, 1.2fr) minmax(0, 1fr); gap: 10px; padding: 8px 14px; border-bottom: 1px solid var(--tk-border); align-items: center; font-size: 13.5px; }
.tk-row:last-child { border-bottom: none; }
.tk-row::before { content: ""; width: 9px; height: 9px; border-radius: 50%; background: var(--tone, var(--tk-arrow)); }
.tk-row small { display: block; }

/* Sequence: who sends what to whom, in order; one message per row */
.tk-seq { display: grid; grid-template-columns: max-content 18px max-content minmax(0, 1fr); gap: 7px 8px; align-items: baseline; margin: 0 0 10px; font-size: 13.5px; }
.tk-msg { display: contents; }
.tk-msg > :last-child { min-width: 0; }
.tk-actor { font-size: 12.5px; font-weight: 600; border-radius: 6px; padding: 1px 8px; background: color-mix(in srgb, var(--tone, var(--tk-tone-muted)) 16%, transparent); color: var(--tk-fg); white-space: nowrap; justify-self: start; }
.tk-to { color: var(--tk-arrow); text-align: center; }
.tk-to::before { content: "\2192"; }
.tk-msg.tk-back .tk-to::before { content: "\21E2"; }
.tk-seq > .tk-note { grid-column: 1 / -1; margin: 2px 0; }

/* Timeline */
.tk-timeline { position: relative; margin: 0 0 10px; padding-left: 22px; }
.tk-timeline::before { content: ""; position: absolute; left: 6px; top: 6px; bottom: 6px; width: 2px; background: var(--tk-arrow); }
.tk-event { position: relative; padding: 0 0 12px; font-size: 13.5px; }
.tk-event:last-child { padding-bottom: 0; }
.tk-event::before { content: ""; position: absolute; left: -21px; top: 5px; width: 10px; height: 10px; border-radius: 50%; background: var(--tk-card); border: 2px solid var(--tone, var(--tk-arrow)); }
.tk-event:is([data-tone], [data-role])::before { background: var(--tone); }
.tk-event time { display: block; font-size: 12px; color: var(--tk-muted); }
.tk-event[data-tone] > b { color: var(--tone); }

/* Before / after and other side-by-side comparisons */
.tk-compare { display: grid; grid-template-columns: repeat(auto-fit, minmax(0, 1fr)); grid-auto-flow: column; gap: 10px; margin: 0 0 10px; }
.tk-side { background: var(--tk-card); border: 1px solid var(--tk-border); border-radius: 12px; padding: 10px 13px; min-width: 0; }
.tk-side > h4 { margin-bottom: 6px; }
.tk-side:is([data-tone], [data-role]) { border-top: 3px solid var(--tone); }
.tk-side[data-tone] > h4 { color: var(--tone); }
.tk-side ul { margin: 0; padding-left: 18px; font-size: 13.5px; }

/* Nested sets: 1,600 tasks > 100 tested > 10 picked */
.tk-nest { margin: 0 0 10px; }
.tk-set { border: 1.5px solid var(--tone, var(--tk-arrow)); border-radius: 12px; padding: 8px 12px 12px; background: color-mix(in srgb, var(--tone, var(--tk-arrow)) 6%, transparent); }
.tk-set > .tk-set { margin-top: 8px; }
.tk-set > b { font-size: 17px; margin-right: 6px; }
.tk-set > span { color: var(--tk-muted); font-size: 13px; }

/* Bars: label, bar and value; --v is the bar's share of the width, 0 to 1 */
.tk-bars { display: grid; grid-template-columns: max-content 1fr max-content; gap: 6px 10px; align-items: center; margin: 0 0 10px; font-size: 13px; }
.tk-bar { display: contents; }
.tk-bar > i { display: block; height: 12px; border-radius: 3px; background: var(--tone, var(--tk-look)); width: calc(var(--v, 0) * 100%); min-width: 2px; }
.tk-bar > b { font-weight: 600; font-variant-numeric: tabular-nums; }

/* Notes */
.tk-note { border-left: 3px solid var(--tone, var(--tk-primary)); background: color-mix(in srgb, var(--tone, var(--tk-primary)) 8%, transparent); padding: 7px 12px; border-radius: 0 8px 8px 0; font-size: 13.5px; margin: 0 0 10px; }

/* Zones: a dashed region (a machine, a layer, a team) holding boxes or a flow; its h4 names it */
.tk-zone { border: 1.5px dashed color-mix(in srgb, var(--tone, var(--tk-arrow)) 60%, transparent); border-radius: 12px; padding: 8px 12px 12px; background: color-mix(in srgb, var(--tk-fg) 2.5%, transparent); min-width: 0; margin: 0 0 10px; }
.tk-zone > h4 { font-size: 11.5px; letter-spacing: .06em; text-transform: uppercase; color: var(--tk-muted); margin: 0 0 8px; }
.tk-zone > :last-child { margin-bottom: 0; }
.tk-flow > .tk-zone { margin: 0; }

/* Hand-laid SVG diagrams: tinted boxes, dashed zones, arrows and labels in tones or roles.
   Arrows end in the kit's arrowhead; set text-anchor on labels yourself. */
svg .tk-node { fill: color-mix(in srgb, var(--tone, var(--tk-arrow)) var(--tk-tint), var(--tk-card)); stroke: color-mix(in srgb, var(--tone, var(--tk-arrow)) 55%, transparent); stroke-width: 1.2px; rx: 8px; }
svg .tk-zone { fill: color-mix(in srgb, var(--tk-fg) 2.5%, transparent); stroke: color-mix(in srgb, var(--tone, var(--tk-arrow)) 60%, transparent); stroke-width: 1.5px; stroke-dasharray: 6 4; rx: 12px; }
svg .tk-edge { fill: none; stroke: var(--tone, var(--tk-arrow)); stroke-width: 1.5px; marker-end: url(#tk-arrow); }
svg .tk-edge.tk-dashed { stroke-dasharray: 5 4; }
svg .tk-edge.tk-both { marker-start: url(#tk-arrow); }
#tk-arrow path { fill: var(--tk-arrow); fill: context-stroke; }
svg .tk-label { fill: var(--tk-fg); font: 600 13px system-ui, -apple-system, "Segoe UI", sans-serif; }
svg .tk-small { fill: var(--tk-muted); font: 11.5px system-ui, -apple-system, "Segoe UI", sans-serif; }
/* Labels stay in ink: a role colours its shape, never its text. A tone (a status) may colour a label. */
svg :is(.tk-label, .tk-small)[data-tone] { fill: var(--tone); }
svg .tk-zone-label { fill: var(--tk-muted); font: 600 11px system-ui, -apple-system, "Segoe UI", sans-serif; letter-spacing: .06em; text-transform: uppercase; }

/* Numbered marks: a numbered dot on the spot a note is about. The frame script numbers them,
   writes the key under the drawing and shows a mark's note on hover, tap or focus. */
svg circle.tk-mark { fill: var(--tone, var(--tk-primary)); stroke: var(--tk-card); stroke-width: 1.5px; cursor: pointer; }
svg text.tk-mark-n { fill: var(--tk-bg); font: 700 12px system-ui, -apple-system, "Segoe UI", sans-serif; text-anchor: middle; dominant-baseline: central; pointer-events: none; }
.tk-mark:not(circle), .tk-key-n { display: inline-flex; align-items: center; justify-content: center; min-width: 19px; height: 19px; padding: 0 5px; border-radius: 10px; background: var(--tone, var(--tk-primary)); color: var(--tk-bg); font-size: 11.5px; font-weight: 700; line-height: 1; vertical-align: 1px; }
.tk-mark { cursor: pointer; }
.tk-mark:focus { outline: none; }
.tk-mark:focus-visible { outline: 2px solid var(--tk-fg); outline-offset: 2px; }
.tk-key { list-style: none; margin: 10px 0 0; padding: 0; display: grid; gap: 5px; font-size: 13px; }
.tk-key > li { display: grid; grid-template-columns: 24px minmax(0, 1fr); gap: 4px; align-items: baseline; }
.tk-pop { position: fixed; z-index: 10; max-width: min(280px, calc(100vw - 8px)); background: var(--tk-card); color: var(--tk-fg); border: 1px solid var(--tk-arrow); border-radius: 8px; padding: 6px 10px; font-size: 13px; line-height: 1.4; box-shadow: 0 4px 14px rgba(0,0,0,.25); pointer-events: none; }

.tk-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 10px; margin: 0 0 10px; }

/* Helpers */
.tk-mermaid { margin: 0; text-align: center; font-size: 0; overflow-x: auto; }
html[data-tk-mode="live"] .tk-mermaid:not([data-processed]) { visibility: hidden; font-size: 12px; }
.tk-mermaid svg { max-width: none; height: auto; }
.tk-mermaid .node rect, .tk-mermaid .cluster rect { rx: 8px; ry: 8px; }
.tk-mermaid .cluster rect { stroke-dasharray: 6 4; }
.tk-chart-box { width: 100%; }
.tk-chart-box .vega-embed { width: 100%; }
.tk-chart-box .vega-bindings { font-size: 13px; color: var(--tk-muted); margin-bottom: 6px; }
.tk-error { color: var(--tk-bad); font: 12px ui-monospace, Menlo, monospace; white-space: pre-wrap; }

@media (max-width: 560px) {
  .tk-flow:not(.tk-across) { flex-direction: column; gap: 26px; }
  .tk-flow:not(.tk-across) > * + *::before { left: calc(50% - 1px); top: -22px; width: 2px; height: 18px; }
  .tk-flow:not(.tk-across) > * + *::after { left: calc(50% - 5px); top: -8px; border-top: 7px solid var(--tk-arrow); border-left: 5px solid transparent; border-right: 5px solid transparent; border-bottom: 0; }
  .tk-flow:not(.tk-across) .tk-in { writing-mode: horizontal-tb; transform: none; left: calc(50% + 8px); top: -21px; bottom: auto; width: auto; text-align: left; }
  .tk-compare { grid-auto-flow: row; grid-template-columns: 1fr; }
  .tk-seq { grid-template-columns: max-content 18px minmax(0, 1fr); }
  .tk-msg > :last-child { grid-column: 1 / -1; margin: -3px 0 4px; color: var(--tk-muted); }
  .tk-row { grid-template-columns: 14px 1fr; }
  .tk-row > .tk-chips { grid-column: 2; }
  .tk-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .tk-lead { font-size: 15px; }
}
`;

/**
 * Shared SVG definitions every frame gets ahead of the visual: the arrowhead `.tk-edge` lines end
 * in. It takes the line's own colour where the browser supports `context-stroke`.
 */
export const VISUAL_KIT_DEFS =
  '<svg id="tk-defs" width="0" height="0" aria-hidden="true" style="position:absolute"><defs>' +
  '<marker id="tk-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">' +
  '<path d="M0,0 L10,5 L0,10 z"/></marker></defs></svg>';

/** Runs first inside every visual frame. Plain ES2017 so every browser runs it as is. */
export const VISUAL_KIT_BOOTSTRAP = String.raw`(function () {
  var config = window.__tkVisualConfig || {};
  var state = (window.__tkVisual = { ready: false, errors: [] });
  var embedded = window.parent && window.parent !== window;
  function post(message) {
    if (!embedded) return;
    message.takodeVisual = config.id;
    try { window.parent.postMessage(message, "*"); } catch (e) {}
  }
  window.addEventListener("error", function (event) { state.errors.push(String(event.message || event.error)); });
  window.addEventListener("unhandledrejection", function (event) { state.errors.push(String(event.reason)); });

  // Heartbeat with how late the timer fired, so the page can tell a busy or hung visual. A
  // still picture runs no agent code and isn't watched, so it stays quiet.
  if (config.mode === "live") {
    var last = Date.now();
    setInterval(function () {
      var now = Date.now();
      post({ kind: "beat", lag: Math.max(0, now - last - 250) });
      last = now;
    }, 250);
  }

  // The settled visual without scripts: canvases become images, handlers and script tags go.
  // Takode keeps it as a still picture to show instantly whenever the live visual reloads.
  state.snapshot = function () {
    var clone = document.body.cloneNode(true);
    var canvases = document.body.querySelectorAll("canvas");
    clone.querySelectorAll("canvas").forEach(function (canvas, index) {
      var source = canvases[index];
      var img = document.createElement("img");
      try { img.src = source.toDataURL("image/png"); } catch (error) {}
      img.width = source.clientWidth; img.height = source.clientHeight;
      img.style.cssText = source.style.cssText;
      canvas.replaceWith(img);
    });
    clone.querySelectorAll("script, iframe, object, embed, #tk-defs, .tk-pop").forEach(function (node) { node.remove(); });
    clone.querySelectorAll("*").forEach(function (node) {
      node.getAttributeNames().forEach(function (name) { if (/^on/i.test(name)) node.removeAttribute(name); });
    });
    var styles = Array.prototype.map.call(document.querySelectorAll("head style:not(#tk-kit)"), function (s) { return s.outerHTML; }).join("");
    return styles + clone.innerHTML;
  };

  function height() {
    // The body, not the document: the document is at least as tall as the frame, so it could never shrink.
    return document.body ? Math.ceil(document.body.scrollHeight) : 0;
  }
  var lastHeight = 0;
  function reportSize() {
    var h = height();
    if (h !== lastHeight) { lastHeight = h; post({ kind: "size", height: h }); }
  }

  document.addEventListener("click", function (event) {
    // A visual in a page of its own follows its links itself.
    if (!embedded) return;
    var link = event.target && event.target.closest ? event.target.closest("a[href]") : null;
    if (!link) return;
    event.preventDefault();
    post({ kind: "link", href: link.getAttribute("href") });
  });

  var dark = config.theme === "dark";
  function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

  // A visual written with prefers-color-scheme follows Takode's theme, not the device's: in its
  // stylesheets and in matchMedia, the query becomes one that matches exactly when Takode's theme does.
  // (Browsers differ in what a frame reports, and the server's renderer always reports light.)
  function themed(query) {
    return String(query).replace(/\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)/gi, function (match, value) {
      return (value.toLowerCase() === "dark") === dark ? "(min-width: 0px)" : "(max-width: -1px)";
    });
  }
  var nativeMatchMedia = window.matchMedia;
  if (nativeMatchMedia) window.matchMedia = function (query) { return nativeMatchMedia.call(window, themed(query)); };
  function themeRules(rules) {
    for (var i = 0; i < rules.length; i++) {
      var rule = rules[i];
      if (rule.media && /prefers-color-scheme/i.test(rule.media.mediaText)) rule.media.mediaText = themed(rule.media.mediaText);
      if (rule.cssRules) themeRules(rule.cssRules);
    }
  }
  function followTheme() {
    Array.prototype.forEach.call(document.styleSheets, function (sheet) {
      if (sheet.media && /prefers-color-scheme/i.test(sheet.media.mediaText)) sheet.media.mediaText = themed(sheet.media.mediaText);
      // A stylesheet from an external: site can't be read; it keeps the device's scheme.
      try { themeRules(sheet.cssRules); } catch (error) {}
    });
  }
  document.addEventListener("DOMContentLoaded", followTheme);

  // Loads the content security policy blocked: visuals load nothing from outside unless listed.
  document.addEventListener("securitypolicyviolation", function (event) {
    if (event.blockedURI && /^https?:/i.test(event.blockedURI)) {
      state.errors.push("Blocked " + event.blockedURI + " (" + event.effectiveDirective + "): visuals load nothing from outside unless the site is listed under external:");
    }
  });

  // Numbered marks (.tk-mark with a data-note): numbered in order, with a key under the drawing
  // so a still picture or an export carries every note. A still picture is built from a page
  // that already ran this, so marks numbered before and a built key are left as they are.
  function buildMarks() {
    var marks = document.querySelectorAll(".tk-mark");
    if (!marks.length) return;
    var svgNs = "http://www.w3.org/2000/svg";
    var items = [];
    Array.prototype.forEach.call(marks, function (mark, index) {
      var n = mark.getAttribute("data-tk-n");
      if (!n) {
        n = String(index + 1);
        mark.setAttribute("data-tk-n", n);
        mark.setAttribute("tabindex", "0");
        mark.setAttribute("role", "button");
        mark.setAttribute("aria-label", n + ": " + (mark.getAttribute("data-note") || ""));
        if (mark.namespaceURI === svgNs) {
          if (!mark.hasAttribute("r")) mark.setAttribute("r", "10");
          var label = document.createElementNS(svgNs, "text");
          label.setAttribute("class", "tk-mark-n");
          label.setAttribute("x", mark.getAttribute("cx") || "0");
          label.setAttribute("y", mark.getAttribute("cy") || "0");
          if (mark.hasAttribute("transform")) label.setAttribute("transform", mark.getAttribute("transform"));
          label.textContent = n;
          mark.parentNode.insertBefore(label, mark.nextSibling);
        } else {
          mark.textContent = n;
        }
      }
      items.push({ n: n, note: mark.getAttribute("data-note") || "", mark: mark });
    });
    var key = document.querySelector(".tk-key");
    if (key && key.hasAttribute("data-tk-built")) return;
    if (!key) {
      key = document.createElement("ol");
      key.className = "tk-key";
      keyHome().appendChild(key);
    }
    key.setAttribute("data-tk-built", "");
    items.forEach(function (item) {
      var row = document.createElement("li");
      var badge = document.createElement("span");
      badge.className = "tk-key-n";
      ["data-tone", "data-role"].forEach(function (name) {
        if (item.mark.hasAttribute(name)) badge.setAttribute(name, item.mark.getAttribute(name));
      });
      badge.textContent = item.n;
      row.appendChild(badge);
      row.appendChild(document.createTextNode(item.note));
      key.appendChild(row);
    });
  }
  // The key goes at the end of the visual: inside its one wrapper when it has one (such as a
  // max-width div), so it lines up with the drawing. An empty <ol class="tk-key"> places it instead.
  function keyHome() {
    var content = Array.prototype.filter.call(document.body.children, function (element) {
      return element.id !== "tk-defs" && !/^(SCRIPT|STYLE)$/.test(element.tagName);
    });
    return content.length === 1 && content[0].tagName === "DIV" ? content[0] : document.body;
  }

  // A mark's note shows next to it on hover (mouse), on tap (kept until the next tap) and on focus.
  var pop = null;
  var pinned = null;
  function markAt(target) { return target && target.closest ? target.closest(".tk-mark") : null; }
  function showNote(mark) {
    var note = mark.getAttribute("data-note");
    if (!note) return;
    if (!pop) {
      pop = document.createElement("div");
      pop.className = "tk-pop";
      pop.setAttribute("role", "tooltip");
      document.body.appendChild(pop);
    }
    pop.textContent = (mark.getAttribute("data-tk-n") || "") + ". " + note;
    pop.hidden = false;
    var box = mark.getBoundingClientRect();
    var width = pop.offsetWidth, tall = pop.offsetHeight;
    pop.style.left = Math.max(4, Math.min(box.left + box.width / 2 - width / 2, window.innerWidth - width - 4)) + "px";
    pop.style.top = (box.bottom + 6 + tall <= window.innerHeight ? box.bottom + 6 : Math.max(4, box.top - 6 - tall)) + "px";
  }
  function hideNote() {
    pinned = null;
    if (pop) pop.hidden = true;
  }
  document.addEventListener("pointerover", function (event) {
    var mark = markAt(event.target);
    if (mark && event.pointerType === "mouse" && !pinned) showNote(mark);
  });
  document.addEventListener("pointerout", function (event) {
    if (markAt(event.target) && event.pointerType === "mouse" && !pinned) hideNote();
  });
  document.addEventListener("click", function (event) {
    var mark = markAt(event.target);
    if (mark && mark !== pinned) {
      showNote(mark);
      pinned = mark;
    } else if (pop && !pop.hidden) {
      hideNote();
    }
  });
  document.addEventListener("focusin", function (event) {
    var mark = markAt(event.target);
    if (mark) showNote(mark);
  });
  document.addEventListener("focusout", function (event) {
    if (markAt(event.target) && !pinned) hideNote();
  });
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") hideNote();
  });

  function renderMermaid() {
    var blocks = document.querySelectorAll(".tk-mermaid");
    if (!blocks.length || !window.mermaid) return Promise.resolve();
    var narrow = document.body.clientWidth < 560;
    // Mermaid parses colours itself, so mix tints here instead of with CSS color-mix().
    function rgb(hex) { var n = parseInt(hex.replace("#", ""), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
    function tint(tone) {
      var a = rgb(tone), b = rgb(dark ? "#181818" : "#ffffff"), share = dark ? 0.2 : 0.13;
      return "#" + a.map(function (v, i) { return Math.round(v * share + b[i] * (1 - share)).toString(16).padStart(2, "0"); }).join("");
    }
    window.mermaid.initialize({
      startOnLoad: false,
      securityLevel: "antiscript",
      theme: "base",
      fontFamily: "system-ui, -apple-system, sans-serif",
      themeVariables: {
        darkMode: dark, background: "transparent", fontSize: "14px",
        primaryColor: css("--tk-card"), primaryTextColor: css("--tk-fg"), primaryBorderColor: css("--tk-arrow"),
        secondaryColor: css("--tk-bg"), tertiaryColor: css("--tk-bg"), lineColor: css("--tk-arrow"), textColor: css("--tk-fg"),
        clusterBkg: dark ? "#1f1f1f" : "#fbfaf6", clusterBorder: css("--tk-border"), titleColor: css("--tk-muted"),
        actorBkg: css("--tk-card"), actorBorder: css("--tk-arrow"), actorTextColor: css("--tk-fg"),
        signalColor: css("--tk-muted"), signalTextColor: css("--tk-fg"), labelBoxBkgColor: css("--tk-card"),
        noteBkgColor: tint(css("--tk-decide")), noteTextColor: css("--tk-fg"), noteBorderColor: css("--tk-decide"),
        edgeLabelBackground: css("--tk-card"),
        git0: css("--tk-look"), git1: css("--tk-decide"), git2: css("--tk-checked"), git3: css("--tk-primary"),
        gitBranchLabel0: "#111", gitBranchLabel1: "#111", gitBranchLabel2: "#111", gitBranchLabel3: "#fff",
        commitLabelColor: css("--tk-fg"), commitLabelBackground: css("--tk-card"),
        tagLabelBackground: css("--tk-checked"), tagLabelColor: "#fff", tagLabelBorder: css("--tk-checked")
      },
      flowchart: narrow
        ? { useMaxWidth: false, htmlLabels: true, curve: "basis", nodeSpacing: 24, rankSpacing: 36, wrappingWidth: 140, padding: 10 }
        : { useMaxWidth: false, htmlLabels: true, curve: "basis" },
      sequence: { useMaxWidth: false, mirrorActors: false, actorMargin: 28, messageMargin: 26 },
      gitGraph: { useMaxWidth: false, rotateCommitLabel: false },
      timeline: { useMaxWidth: false },
      state: { useMaxWidth: false }
    });
    // Tones and roles work in diagrams too: "class nodeA decide", "class nodeB blue".
    var tones = ["decide", "look", "checked", "good", "bad", "warn", "primary"];
    var roles = ["purple", "blue", "green", "orange", "pink", "teal", "grey"];
    blocks.forEach(function (block) {
      // The page parsed tags written in the diagram (like <br/> in a label) as elements;
      // put them back as text so the diagram source is what the agent wrote.
      block.querySelectorAll("*").forEach(function (element) {
        if (element.parentNode) element.replaceWith(document.createTextNode(element.outerHTML.replace(/<br>/g, "<br/>")));
      });
      var text = block.textContent || "";
      if (/^\s*(flowchart|graph)\b/.test(text)) {
        var classDef = function (name, color) {
          return "classDef " + name + " fill:" + tint(color) + ",stroke:" + color + ",color:" + css("--tk-fg");
        };
        text += "\n" + tones.map(function (tone) { return classDef(tone, css("--tk-" + tone)); })
          .concat(roles.map(function (role) { return classDef(role, css("--tk-role-" + role)); }))
          .join("\n");
      }
      block.textContent = text;
    });
    // One at a time, so a broken diagram shows its error without hiding the others.
    var chain = Promise.resolve();
    blocks.forEach(function (block) {
      chain = chain.then(function () {
        return window.mermaid.run({ nodes: [block] }).catch(function (error) {
          var message = "Diagram: " + (error && error.message ? error.message : error);
          state.errors.push(message);
          var box = document.createElement("div");
          box.className = "tk-error";
          box.textContent = message;
          block.replaceWith(box);
        });
      });
    });
    return chain;
  }

  function renderCharts() {
    var specs = document.querySelectorAll("script.tk-chart");
    if (!specs.length || !window.vegaEmbed) return Promise.resolve();
    var fg = css("--tk-fg"), muted = css("--tk-muted"), grid = css("--tk-border");
    var config = {
      background: null, font: "system-ui, -apple-system, sans-serif",
      view: { stroke: null },
      axis: { labelColor: muted, titleColor: muted, gridColor: grid, domainColor: grid, tickColor: grid, labelFontSize: 12, titleFontSize: 12, titleFontWeight: 500 },
      legend: { labelColor: fg, titleColor: muted, labelFontSize: 12, titleFontSize: 12, orient: "top" },
      title: { color: fg, fontSize: 13, fontWeight: 600, anchor: "start" },
      header: { labelColor: fg, titleColor: muted, labelFontSize: 12 },
      text: { color: fg },
      range: { category: [css("--tk-look"), css("--tk-decide"), css("--tk-checked"), css("--tk-primary"), css("--tk-tone-muted"), css("--tk-bad")] }
    };
    var jobs = [];
    specs.forEach(function (script) {
      var box = document.createElement("div");
      box.className = "tk-chart-box";
      script.parentNode.insertBefore(box, script);
      try {
        var spec = JSON.parse(script.textContent || "{}");
        if (spec.width === undefined) spec.width = "container";
        spec.autosize = spec.autosize || { type: "fit-x", contains: "padding" };
        jobs.push(window.vegaEmbed(box, spec, { renderer: "svg", actions: false, config: config, theme: dark ? "dark" : undefined })
          .catch(function (error) { box.innerHTML = '<div class="tk-error"></div>'; box.firstChild.textContent = "Chart: " + error.message; state.errors.push("Chart: " + error.message); }));
      } catch (error) {
        state.errors.push("Chart: " + error.message);
      }
    });
    return Promise.all(jobs);
  }

  // A diagram a little wider than the frame shrinks to fit (14px text stays at 11px or more);
  // a much wider one keeps its size and scrolls sideways.
  function fitDiagrams() {
    if (!document.body) return;
    var available = document.body.clientWidth - 2;
    document.querySelectorAll(".tk-mermaid svg").forEach(function (svg) {
      var box = svg.viewBox && svg.viewBox.baseVal;
      var natural = box && box.width ? box.width : svg.getBoundingClientRect().width;
      if (!natural) return;
      var scale = Math.min(1, available / natural);
      svg.style.maxWidth = "none";
      svg.style.width = (scale >= 0.78 ? natural * scale : natural) + "px";
      svg.style.height = "auto";
    });
  }
  window.addEventListener("resize", fitDiagrams);

  // Two animation frames let layout settle, but Chrome runs no animation frames in a frame
  // that is off screen (visuals load a little before they scroll in), so a short timer also counts.
  function frame() {
    return new Promise(function (resolve) {
      requestAnimationFrame(function () { requestAnimationFrame(resolve); });
      setTimeout(resolve, 80);
    });
  }

  function settle() {
    // Styles the visual's own scripts added follow the theme too.
    followTheme();
    try { buildMarks(); } catch (error) { state.errors.push("Marks: " + error); }
    var helpers =
      config.mode === "live"
        ? Promise.all([renderMermaid().then(fitDiagrams), renderCharts()])
        : Promise.resolve().then(fitDiagrams);
    return helpers
      .then(function () { return document.fonts && document.fonts.ready; })
      .catch(function (error) { state.errors.push(String(error)); })
      .then(frame)
      .then(function () {
        state.ready = true;
        reportSize();
        if (window.ResizeObserver) new ResizeObserver(reportSize).observe(document.body);
        post({ kind: "ready", height: height(), errors: state.errors.slice(0, 5) });
        if (config.mode === "live" && embedded) {
          try {
            var still = state.snapshot();
            if (still.length <= 1048576) post({ kind: "snapshot", html: still });
          } catch (error) {}
        }
      });
  }
  if (document.readyState === "complete") settle();
  else window.addEventListener("load", settle);
})();`;
