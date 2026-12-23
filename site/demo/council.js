// An AI council, drawn as it goes: one question fans out to several models, each reads what the others
// wrote, and one answer comes out. It plays once, when it comes into view.
// Mount: TakodeCouncil.mount(el), where what appears at each step carries data-at (1 to 4).

(function () {
  // When each step begins, and how long after another its slips follow: nobody writes at the same speed.
  const STEPS = [500, 3300, 6300, 8000];
  const STAGGER = [900, 1500, 1200];

  function mount(root) {
    const svg = root.querySelector(".strokes");
    const ask = root.querySelector(".ask");
    const one = root.querySelector(".one");
    const [answers, critiques] = [...root.querySelectorAll(".row")].map((row) => [...row.children]);
    const others = answers.map((_, i) => answers.filter((__, j) => j !== i));
    // From one slip to another, in the step whose slips it leads to.
    const strokes = [
      ...answers.map((to) => [ask, to, 1]),
      ...critiques.flatMap((to, i) => [[answers[i], to, 2], ...others[i].map((from) => [from, to, 2, "read"])]),
      ...critiques.map((from) => [from, one, 3]),
    ].map(([from, to, step, kind]) => {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("pathLength", 1);
      if (kind) path.classList.add(kind);
      svg.appendChild(path);
      return { from, to, step, path };
    });

    const draw = () => {
      const place = (slip) => {
        // Where it rests, not where it is while it slides in.
        let [x, y] = [slip.offsetWidth / 2, 0];
        for (let at = slip; at !== root; at = at.offsetParent) [x, y] = [x + at.offsetLeft, y + at.offsetTop];
        return { x, top: y, bottom: y + slip.offsetHeight, width: slip.offsetWidth };
      };
      for (const { from, to, step, path } of strokes) {
        const [a, b] = [place(from), place(to)];
        // Strokes from several slips arrive side by side, each on its own side; those to several leave so.
        const lean = Math.abs(b.x - a.x) < 2 ? 0 : Math.sign(b.x - a.x);
        const start = a.x + lean * a.width * (from === ask ? 0.2 : 0.16);
        const end = b.x - lean * b.width * (to === one ? 0.2 : 0.16);
        // They cross soon after they set out, above the words that say what they do.
        const [away, near] = step === 2 ? [0.42, 0.12] : [0.5, 0.5];
        const gap = b.top - a.bottom;
        const turn = `${start} ${a.bottom + gap * away}, ${end} ${a.bottom + gap * near}`;
        path.setAttribute("d", `M${start} ${a.bottom} C${turn}, ${end} ${b.top}`);
      }
    };
    new ResizeObserver(draw).observe(root);

    const play = () => {
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
        for (const el of root.querySelectorAll("[data-at], .slip, path")) el.classList.add("on");
        return;
      }
      STEPS.forEach((begin, index) => {
        const step = index + 1;
        const show = (el, after) => setTimeout(() => el.classList.add("on"), begin + after);
        for (const stroke of strokes) if (stroke.step === step) show(stroke.path, 0);
        for (const el of root.querySelectorAll(`[data-at="${step}"]`))
          if (el.matches(".row")) [...el.children].forEach((slip, i) => show(slip, STAGGER[i]));
          else show(el, el.matches(".slip") ? 900 : 0);
      });
    };
    new IntersectionObserver(
      ([entry], observer) => {
        if (!entry.isIntersecting) return;
        observer.disconnect();
        play();
      },
      { threshold: 0.45 },
    ).observe(root);
  }

  window.TakodeCouncil = { mount };
})();
