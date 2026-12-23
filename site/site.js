// The landing page: the scenery behind it, day and night, the team diagram and the demo.

// Phones and small machines get fewer pixels and frames; with reduced motion, or a visitor saving
// data, the paintings stand still. ?still and ?live force either one.
const phone = matchMedia("(max-width: 820px), (pointer: coarse)").matches;
const lowPower = (navigator.hardwareConcurrency || 8) <= 2 || (navigator.deviceMemory || 8) <= 2;
const still =
  !location.search.includes("live") &&
  (location.search.includes("still") ||
    matchMedia("(prefers-reduced-motion: reduce)").matches ||
    !!navigator.connection?.saveData ||
    lowPower);
let dark = location.search.includes("night");
const parts = [...document.querySelectorAll("[data-scene]")];
const scenery = document.getElementById("scenery");
const stage = TakodeScenes.mount(
  scenery,
  parts,
  {
    living: !still,
    maxPixels: phone ? 1_400_000 : 4_500_000,
    fps: phone ? 24 : 30,
    // The demo app takes a moment to start, so it goes before the scenery moves.
    onFirstPainting: () => demo.load(),
  },
  dark,
);

// A part's heading appears once it stands near its place in the painting, where there is room for words.
const openings = [...document.querySelectorAll(".opening")];
function showHeadings() {
  for (const opening of openings) {
    const away = opening.getBoundingClientRect().top / innerHeight;
    opening.firstElementChild.classList.toggle("on", away < (phone ? 0.05 : 0.14));
  }
}
addEventListener("scroll", showHeadings, { passive: true });
addEventListener("resize", showHeadings);
showHeadings();

const nightButtons = document.querySelectorAll("[data-night]");
function showTime() {
  document.body.classList.toggle("night", dark);
  for (const button of nightButtons) {
    button.querySelector(".ic").textContent = dark ? "☀" : "☾";
    button.querySelector(".lbl").textContent = dark ? "Day" : "Night";
    button.title = dark ? "Switch to day" : "Switch to night";
  }
  document.querySelector('link[rel="icon"]').href = `./assets/img/favicon${dark ? "-night" : ""}.png`;
  drawStamp();
}
for (const button of nightButtons)
  button.onclick = () => {
    dark = !dark;
    showTime();
    stage.setDark(dark);
    demo.setTheme(dark);
  };

// Looking at the scenery alone, as in the app: the page steps aside, and any click, key or scroll
// brings it back.
const hint = document.getElementById("look-hint");
function look(part) {
  document.body.classList.toggle("looking", !!part);
  hint.classList.remove("on");
  stage.lookAt(part);
  TakodeScenes.setLooking(!!part);
  if (!part) return;
  setTimeout(() => hint.classList.add("on"), 900);
  setTimeout(() => hint.classList.remove("on"), 5000);
  const back = new AbortController();
  const leave = (event) => {
    event.preventDefault();
    back.abort();
    look(null);
  };
  // After the click that opened it.
  setTimeout(() => {
    for (const type of ["click", "keydown", "wheel", "touchmove"])
      addEventListener(type, leave, { signal: back.signal, capture: true, passive: false });
  });
}
for (const button of document.querySelectorAll("[data-look], .seal"))
  button.addEventListener("click", () => look(button.closest("[data-scene]")));

// ---- team diagram ----
const lines = [
  [
    "Read src/import/ofx.ts",
    "Found it: the file is parsed in one pass",
    "Edit ofx.ts: read in batches",
    "Ran import tests · 38 passed",
  ],
  [
    "Measured contrast on 9 screens",
    "Asked you: everywhere or the report page?",
    "Edit theme.css",
    "Checked 9 screens · all pass",
  ],
  [
    "Reproduced: October off by 0.01",
    "Found it: amounts added as decimals",
    "Edit money.ts: add in cents",
    "Ran report tests · 61 passed",
  ],
];
const lives = document.querySelectorAll("[data-live]");
let tick = 0;
function cycle() {
  lives.forEach((el, i) => {
    el.textContent = lines[i][(tick + i) % 4];
    el.classList.remove("flash");
    void el.offsetWidth;
    el.classList.add("flash");
  });
  tick++;
}
cycle();
setInterval(cycle, 2400);

// Brush strokes from the leader's portrait to each slip: curves when they sit side by side,
// a spine down the left edge when the slips are stacked under the portrait (phones).
const art = document.querySelector(".team-art");
function drawStrokes() {
  const box = art.getBoundingClientRect();
  const img = art.querySelector(".leader img").getBoundingClientRect();
  const caption = art.querySelector(".leader figcaption").getBoundingClientRect();
  if (!img.width) return;
  const paths = art.querySelectorAll(".strokes path");
  const slips = [...art.querySelectorAll(".slip")];
  const stacked = img.bottom <= slips[0].getBoundingClientRect().top;
  slips.forEach((slip, i) => {
    // Slips slide in from the right; measure their resting place, not the start of that slide.
    const r = slip.getBoundingClientRect();
    const shift = art.classList.contains("drawn") ? 0 : 16;
    const x1 = r.left - shift - box.left;
    const y1 = r.top + r.height / 2 - box.top;
    let d;
    if (stacked) {
      const x0 = x1 - 16;
      // Start under the caption so the stroke doesn't underline it.
      const y0 = caption.bottom - box.top + 6;
      d = `M${img.left + img.width / 2 - box.left} ${y0} Q ${x0} ${y0}, ${x0} ${y0 + 30} L ${x0} ${y1 - 10} Q ${x0} ${y1}, ${x1} ${y1}`;
    } else {
      const x0 = img.right - box.left - 4;
      const y0 = img.top + img.height / 2 - box.top;
      const mx = (x0 + x1) / 2;
      d = `M${x0} ${y0} C ${mx} ${y0}, ${mx} ${y1}, ${x1} ${y1}`;
    }
    paths[i].setAttribute("d", d);
  });
}
art.querySelector(".leader img").addEventListener("load", drawStrokes);
new IntersectionObserver(
  ([e]) => {
    drawStrokes();
    if (e.isIntersecting) art.classList.add("drawn");
  },
  { threshold: 0.35 },
).observe(art);
addEventListener("resize", drawStrokes);
drawStrokes();

// ---- demo ----
const stamp = document.getElementById("stamp");
function drawStamp() {
  stamp.innerHTML = TakodeScenes.sealSvg(["圆", "满"], 58, 104, dark);
}
showTime();
// Press the app's 圆满 ("perfectly done") seal when the day's work is done.
const demo = TakodeDemoFrame.mount({
  host: document.getElementById("demo"),
  chips: document.getElementById("beats"),
  caption: document.getElementById("caption"),
  dark,
  onEnded: () => stamp.classList.add("on"),
});
for (const chip of document.getElementById("beats").children)
  chip.addEventListener("click", () => stamp.classList.remove("on"));

TakodeLandingQueue.mount(document.getElementById("lq"));
TakodeCouncil.mount(document.getElementById("council"));

document.getElementById("copy").onclick = (e) => {
  navigator.clipboard.writeText(document.querySelector(".code pre").textContent);
  e.target.textContent = "Copied";
};
