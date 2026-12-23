const clamp = (v: number) => Math.max(0, Math.min(v, 1));
const smooth = (v: number) => v * v * (3 - 2 * v);

/** 从多边形本身计算每段线长和转角，尺子在顶点转向时，笔尖与线条同时停下。 */
function edgeMotion(shape: SVGPolygonElement, tool: SVGGElement) {
  const points = Array.from(shape.points);
  let perimeter = 0;
  const edges = points.map((point, index) => {
    const next = points[(index + 1) % points.length];
    const dx = next.x - point.x;
    const dy = next.y - point.y;
    const length = Math.hypot(dx, dy);
    const angle = Math.atan2(dy, dx) * 180 / Math.PI;
    const offset = perimeter;
    perimeter += length;
    return { point, dx, dy, length, angle, offset };
  });
  return (progress: number) => {
    const time = progress * (edges.length - 0.25);
    const index = Math.floor(time);
    const edge = edges[index];
    const line = smooth(clamp((time - index) / 0.75));
    const turn = smooth(clamp((time - index - 0.75) * 4));
    const next = edges[(index + 1) % edges.length];
    const angle = edge.angle + ((next.angle - edge.angle + 360) % 360) * turn;
    const x = edge.point.x + edge.dx * line;
    const y = edge.point.y + edge.dy * line;
    tool.setAttribute("transform", `translate(${x} ${y}) rotate(${angle})`);
    return (edge.offset + edge.length * line) / perimeter;
  };
}

function studyMotion(svg: SVGSVGElement) {
  const trace = svg.querySelector<SVGGeometryElement>("[data-trace]")!;
  const tool = svg.querySelector<SVGGElement>("[data-tool]")!;
  const guide = svg.querySelector<SVGGElement>("[data-guide]")!;
  const detail = svg.querySelector<SVGGElement>("[data-detail]")!;
  const arc = svg.dataset.study === "compass" ? 360 : 180;
  const move = trace instanceof SVGPolygonElement ? edgeMotion(trace, tool) : (progress: number) => {
    const angle = smooth(progress);
    tool.setAttribute("transform", `rotate(${360 - arc + arc * angle})`);
    return angle;
  };

  return (time: number, duration: number) => {
    guide.style.opacity = String(0.46 * clamp((time + 160) / 340));
    tool.style.opacity = String(clamp((time + 130) / 130) * clamp((duration + 280 - time) / 280));
    trace.style.strokeDashoffset = String(1 - move(clamp(time / duration)));
    detail.style.opacity = String(clamp((time - duration + 75) / 410));
    svg.style.opacity = String(1 - 0.44 * clamp((time - duration - 130) / 480));
  };
}

export function createDraftingMotion(page: HTMLElement) {
  const layer = page.querySelector<HTMLElement>(".drafting")!;
  const needle = layer.querySelector<SVGGElement>("[data-needle]")!;
  const studies = Array.from(layer.querySelectorAll<SVGSVGElement>("[data-study]"), svg => {
    const name = svg.dataset.study as "compass" | "ruler" | "square" | "protractor";
    const [start, duration] = {
      compass: [250, 1550], ruler: [470, 1720], square: [1130, 1270], protractor: [1400, 1160],
    }[name];
    return { start, duration, render: studyMotion(svg) };
  });
  const end = Math.max(...studies.map(s => s.start + s.duration)) + 620;
  let frame = 0;

  function updateAngle() {
    // 左端为页首，右端为页尾。滚动时只更新指针，不重复播放绘图。
    const range = document.documentElement.scrollHeight - innerHeight;
    const progress = range > 0 ? clamp(scrollY / range) : 0;
    needle.setAttribute("transform", `rotate(${180 + 180 * progress})`);
  }

  function clear() {
    cancelAnimationFrame(frame);
    window.removeEventListener("resize", updateAngle);
    studies.forEach(s => s.render(s.duration + 620, s.duration));
    needle.removeAttribute("transform");
  }

  function play(animate: boolean) {
    updateAngle();
    window.addEventListener("resize", updateAngle);
    if (!animate || !layer.offsetWidth) return;
    const origin = performance.now();
    const tick = (now: number) => {
      const elapsed = now - origin;
      for (const study of studies) study.render(elapsed - study.start, study.duration);
      if (elapsed < end) frame = requestAnimationFrame(tick);
    };
    tick(origin);
  }

  return { play, clear, updateAngle };
}
