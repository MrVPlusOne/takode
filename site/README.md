# Takode landing page

A static page that introduces Takode: a demo of a leader at work that doubles as a short tutorial, and the main features, over Takode's own scenic themes, which change as the visitor scrolls.

- `index.html`, `site.css`, `site.js`: the page.
- `demo/takode-demo.js`: the demo window. It holds the real Takode app in a frame (`demo/app/`), loads it once the visitor comes near and pauses it off screen. Its chips and captions walk through a typical day: ask a leader, it files quests, workers run, you decide, changes land, results return, review a change.
- `demo/app/`: the demo app, built from `web/src/site-demo` and not checked in. Build it from `web/`:

  ```bash
  bun --no-install run build:site-demo
  ```

- `demo/landing-queue.*`: the landing-queue animation.
- `demo/council.js`: an AI council drawn as it goes, from one question to one answer. Its words are in `index.html`, so the section reads the same without the script's timing.
- `demo/scenes/`: the scenery behind the page, built from `web/src/site-scenes` with the themes' pictures and not checked in. Build it from `web/`:

  ```bash
  bun --no-install run build:site-scenes
  ```

- `assets/img/`: the app icon, favicons and portraits copied from `web/public`.
- `assets/shots/`: screenshots of the same mock Pocket Ledger project as the README screenshots, cut down to the part each section talks about so they stay readable at page width. Each has a `-dark` twin taken in the app's dark theme, shown when the page is in night mode. `readme-guided-review` is the demo's own last chapter, so the page tells one story. Phones get `readme-quest-journey-phone`, the same quest's Journey as a phone's width shows it, with shorter notes. Retake both when the app's look changes.

## The demo is the real app

The demo is not a mockup. `web/src/site-demo` builds the app itself with a stand-in server (`demo-backend.ts`) in place of the real one: it answers the app's WebSocket and API requests with the same messages a Takode server sends, building conversation windows with the server's shared code. A script (`pocket-ledger.ts`) plays a day of work on Pocket Ledger, a made-up project, by changing the stand-in server's data; the guided review in the last chapter is prepared by the same shared code that publishes real ones (`accent-search-review.ts`). So the demo looks exactly like Takode, and it follows the app as the app changes:

- The demo is built from the same commit as the page, so it always shows the current UI.
- The stand-in server and the story are type-checked with the app.
- `pocket-ledger.test.tsx` plays every chapter, checks the data with the validators the browser applies, and renders each chapter in the real app. It runs in the normal test suite, so a change that breaks the demo fails there.

The story stays made-up and free of private content, and shows no internal labels.

## The scenery

The page has four parts, each marked with the theme it stands on (`data-scene` in `index.html`): Ink & Paper for the introduction and the demo, Jade Pond for a team at work, Rainy Window for what reaches you, Starfall for your machines and getting started. Each part opens on its painting with little more than a heading, then says the rest on sheets of paper in that theme's colors, as messages do in the app.

- **The scenes are the app's own** (`web/src/scenic/living`), so the page follows them as they change. `stage.ts` stacks the paintings in one fixed backdrop and brings the next one up along a drifting edge of mist as the page scrolls.
- **Starting:** the first painting shows at once and stands still. The demo app loads next, and only then does the scenery move, so nothing heavy runs behind a moving picture. The mist is drawn when the scenery is built (`mist-edge.ts`), not in the visitor's browser.
- **Loading:** a painting loads when its part is within a window's height, and gives back what it holds once it is two away. Only what is in view is drawn, at half the frames where sheets cover most of it.
- **Phones** draw fewer pixels and frames. Visitors who prefer reduced motion or save data, and very small machines, get still paintings; `?live` and `?still` force either one, and `?night` starts at night.
- **"Look around"** shows the scenery alone, as looking at the scenery does in the app.

## Previewing

To preview, build the scenery and the demo app, then serve the folder with any static server. Opened from disk, the page shows still paintings: browsers refuse such pictures to WebGL.

## Publishing

The [Landing page workflow](../.github/workflows/pages.yml) publishes the page to GitHub Pages whenever main changes `site/` or `web/`: it builds the demo app and the scenery from that commit and deploys `site/` as it is then.

The repo's format check (`cd web && bun --no-install run format:check`) and the pre-commit hook cover the page's scripts too, all but the built `demo/app/` and `demo/scenes/`. CSS and HTML are not formatted, as in `web/`. The 2000-line file limit applies here as everywhere.
