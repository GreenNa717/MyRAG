import { createDraftingMotion } from "./draftingMotion";

const roles = {
  ingest: ["Ingest", "#b9a8f4"],
  chunk: ["Chunk", "#5eead4"],
  embed: ["Embed", "#6ee7a8"],
  bm25: ["BM25", "#fdba74"],
  rerank: ["Rerank", "#5aa9ff"],
  verify: ["Verify", "#f9a8d4"],
  cite: ["Cite", "#f0dc8a"],
} as const;

interface Drawing {
  cursor: HTMLElement;
  box: HTMLElement;
  start: number;
  header: boolean;
  nested: boolean;
  launchSlot?: number;
  outlined?: number;
}

const clamp = (n: number) => Math.max(0, Math.min(1, n));
const ease = (n: number) => n * n * (3 - 2 * n);
const EARLY_ENTRY = 0.15;
const CARD_ENTRY = 0.55;
const DOCK_HOLD = 340;

/** 每个 data-draw 目标独立拥有一支光标。相邻两行可同时绘制，同色角色也不会抢占。 */
export function createLandingMotion(page: HTMLElement) {
  const cursorLayer = page.querySelector<HTMLElement>("#cursor-layer")!;
  const boxLayer = page.querySelector<HTMLElement>("#box-layer")!;
  const targets = Array.from(page.querySelectorAll<HTMLElement>("[data-draw]"));
  const drafting = createDraftingMotion(page);
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const active = new Map<HTMLElement, Drawing>();
  const typing = new Map<Text, { range: Range; start: number; step: number }>();
  const hidden = typeof Highlight !== "undefined" && CSS.highlights ? new Highlight() : null;
  const highlightName = "landing-pending";
  let frame = 0;
  let browsing = false;
  let launchTime = 0;

  // 隐藏尚未打出的字，保留原文本的换行、按钮宽度和事件绑定。长段落与各行并行显示。
  function typeText(target: HTMLElement) {
    if (!hidden || motion.matches) return;
    const owner = target.closest("[data-draw]");
    if (!owner?.hasAttribute("data-shown")) return;
    const groups = new Map<HTMLElement, Text[]>();
    const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const text = walker.currentNode as Text;
      const parent = text.parentElement!;
      if (!text.data.trim() || parent.closest("[data-draw]") !== owner) continue;
      const group = parent.closest<HTMLElement>(".tw, .insp-body, [data-draw]") ?? target;
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group)!.push(text);
    }

    let delay = 0;
    for (const [group, texts] of groups) {
      const length = texts.reduce((sum, text) => sum + text.length, 0);
      const step = Math.min(Number(group.dataset.speed) || 8, 320 / length);
      let start = performance.now() + delay;
      for (const text of texts) {
        const range = new Range();
        range.selectNodeContents(text);
        hidden.add(range);
        typing.set(text, { range, start, step });
        start += step * text.length;
      }
      delay = Math.min(72, delay + 24);
    }
    schedule();
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(paint);
  }

  function remove(target: HTMLElement) {
    const drawing = active.get(target);
    if (!drawing) return;
    drawing.cursor.remove();
    drawing.box.remove();
    active.delete(target);
  }

  function draw(target: HTMLElement, order = 0, launchSlot?: number) {
    if (motion.matches || active.has(target)) return;
    const role = target.dataset.draw as keyof typeof roles;
    const [label, color] = roles[role];
    const header = Boolean(target.closest("header"));
    const nested = Boolean(target.parentElement?.closest("[data-draw]"));
    const cursor = document.createElement("div");
    cursor.className = "agent";
    cursor.dataset.role = role;
    if (launchSlot !== undefined) cursor.dataset.launch = "";
    cursor.style.setProperty("--c", color);
    cursor.innerHTML = '<svg viewBox="0 0 16 20" width="16" height="20"><path d="M1 1l13 8.6-6.2 1.2 3.5 7.2-2.7 1.3-3.4-7.2-4.2 4.7z" fill="currentColor" stroke="#122033" stroke-width=".8"/></svg>';
    if (!header && !target.matches(".mode-btn, .metric-note, .sec-tools, .footer-grid > *")) {
      const tag = document.createElement("span");
      tag.className = "tag";
      tag.textContent = label;
      cursor.append(tag);
    }
    const box = document.createElement("div");
    box.className = "selbox";
    cursorLayer.append(cursor);
    boxLayer.append(box);
    active.set(target, {
      cursor, box, header, nested, launchSlot,
      start: launchSlot !== undefined ? launchTime : performance.now() + Math.min(order, 8) * 28,
    });
    schedule();
  }

  function finishIntro() {
    page.dataset.build = "done";
    page.classList.remove("is-drawing");
  }

  function reveal(target: HTMLElement) {
    observer?.unobserve(target);
    target.dataset.shown = "";
    typeText(target);
    // 工作台等复合区块先完成外框，再让视口内的子卡片各自勾勒。
    target.querySelectorAll<HTMLElement>("[data-draw]").forEach(child => {
      if (child.parentElement?.closest("[data-draw]") === target) observer?.observe(child);
    });
    if (target.id === "build-title") finishIntro();
  }

  function paint(now: number) {
    frame = 0;
    const dockWidth = Math.min(innerWidth - 48, 980);
    const dockY = innerHeight - Math.min(72, Math.max(54, innerHeight * 0.075));
    // 同一帧先读完布局，再写入动画层。滚动或缩放时始终以目标的最新坐标为准。
    const views = Array.from(active, ([target, drawing]) => ({
      target, drawing, rect: target.getBoundingClientRect(),
    }));
    for (const { target, drawing, rect } of views) {
      const { cursor, box, header, nested, start, launchSlot } = drawing;
      const elapsed = now - start;
      if (elapsed < 0) continue;
      if (!rect.width || !rect.height || rect.bottom <= (header ? 0 : 60) || rect.top >= innerHeight) {
        // 导航在窄屏下会被 CSS 收起，重新展开后仍需可用。
        if (header) target.dataset.shown = "";
        remove(target);
        continue;
      }

      const opening = launchSlot !== undefined;
      const slot = launchSlot ?? 0.5;
      // 先让整排光标在底边停稳。工作台内部的光标晚半拍出发，抵达时外框已经闭合。
      const departure = opening ? DOCK_HOLD + (nested ? 450 : 0) + Math.abs(slot - 0.5) * 190 : 0;
      const approach = opening ? (header ? 620 : 510) : (nested ? 165 : 235);
      const duration = (header ? 170 : nested ? 205 : 270) + Math.min(160, rect.width * 0.26);
      const flight = 1 - ease(clamp((elapsed - departure) / approach));
      const parentReady = !nested || target.parentElement?.closest("[data-draw]")?.hasAttribute("data-shown");
      // 首屏外框被滚动或慢帧推迟时，子光标在起笔点等待，保留完整的画框时间。
      if (!parentReady && flight === 0) drawing.start = now - departure - approach;
      const drag = parentReady ? ease(clamp((elapsed - departure - approach) / duration)) : 0;
      const pad = header || nested ? 2 : 4;
      const x = rect.left - pad;
      const y = rect.top - pad;
      const width = (rect.width + 2 * pad) * drag;
      const height = (rect.height + 2 * pad) * drag;
      const fade = drawing.outlined === undefined ? 0 : clamp((now - drawing.outlined - 65) / 620);
      const dockX = innerWidth / 2 + (slot - 0.5) * dockWidth;
      const bend = Math.min(135, innerWidth * 0.095) * (slot - 0.5) * 4 * flight * (1 - flight);
      const dx = opening ? (dockX - x) * flight + bend : Math.min(72, rect.width * 0.45) * flight;
      const dy = opening ? (dockY - y) * flight : 44 * flight;
      // 先绕箭头尖端旋转，再平移。独立的 CSS rotate 会连带改变整段位移的方向。
      const tilt = opening ? (25 + (slot - 0.5) * 30) * flight : 0;
      if (opening && flight === 0) cursor.removeAttribute("data-launch");
      cursor.style.transform = `translate3d(${x + width + dx - 1}px,${y + height + dy - 1}px,0) rotate(${tilt}deg)`;
      cursor.style.opacity = String(clamp(elapsed / 110) * (1 - fade));
      box.style.transform = `translate3d(${x}px,${y}px,0)`;
      box.style.width = `${width}px`;
      box.style.height = `${height}px`;
      box.style.opacity = String(clamp(drag * 8) * (1 - fade));

      // 至少绘制一帧完整选框，下一帧才允许内容出现。中途离屏的任务不标记完成。
      if (drag === 1) {
        drawing.outlined ??= now;
        if (now - drawing.outlined >= 32 && !target.hasAttribute("data-shown")) reveal(target);
        if (fade === 1) remove(target);
      }
    }

    for (const [text, { range, start, step }] of typing) {
      const count = Math.max(0, Math.floor((now - start) / step));
      if (count >= text.length || !text.isConnected || range.startContainer !== text) {
        hidden?.delete(range);
        typing.delete(text);
      } else if (count !== range.startOffset) {
        range.setStart(text, count);
      }
    }
    if (active.size || typing.size) schedule();
  }

  function onVisibility(entries: IntersectionObserverEntry[]) {
    let order = 0;
    for (const entry of entries) {
      const target = entry.target as HTMLElement;
      if (target.hasAttribute("data-shown")) continue;
      if (!entry.isIntersecting) {
        remove(target);
        continue;
      }
      // 普通卡片等到大半入屏再画。大容器先画外框，避免屏内的子卡片一直等候。
      const tall = entry.boundingClientRect.height > (entry.rootBounds?.height ?? innerHeight) * 0.75;
      const early = tall || target.closest(".hero") || target.querySelector("[data-draw]");
      const threshold = early ? EARLY_ENTRY : CARD_ENTRY;
      if (entry.intersectionRatio >= threshold) draw(target, order++);
    }
  }

  const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(
    onVisibility,
    { rootMargin: "-60px 0px -8px 0px", threshold: [0, EARLY_ENTRY, CARD_ENTRY] }
  );

  function observeSections() {
    if (motion.matches) return;
    drafting.updateAngle();
    if (browsing || window.scrollY <= 0) return;
    browsing = true;
    finishIntro();
    for (const target of targets) {
      if (!target.closest("header, .hero") && !target.parentElement?.closest("[data-draw]")) {
        observer?.observe(target);
      }
    }
  }

  function clear() {
    drafting.clear();
    observer?.disconnect();
    observer?.takeRecords();
    cancelAnimationFrame(frame);
    frame = 0;
    browsing = false;
    active.forEach((_, target) => remove(target));
    typing.clear();
    hidden?.clear();
    page.classList.remove("is-drawing");
  }

  function start(replay = false) {
    clear();
    if (motion.matches || !observer) {
      targets.forEach(target => target.dataset.shown = "");
      page.dataset.build = "done";
      return;
    }
    page.dataset.build = "build";
    page.classList.toggle("is-drawing", window.scrollY === 0);
    const opening = window.scrollY === 0 && (replay || !location.hash);
    const launch: { target: HTMLElement; rect: DOMRect }[] = [];
    targets.forEach(target => {
      delete target.dataset.shown;
      const header = target.closest("header");
      if (!header && !target.closest(".hero")) return;
      const rect = target.getBoundingClientRect();
      if (header && (!opening || !rect.width)) {
        target.dataset.shown = "";
        return;
      }
      if (!header && !target.parentElement?.closest("[data-draw]")) observer.observe(target);
      const visible = Math.min(innerHeight - 8, rect.bottom) - Math.max(60, rect.top);
      if (opening && (header || (rect.width && rect.height && visible >= rect.height * EARLY_ENTRY))) {
        launch.push({ target, rect });
      }
    });
    // 按目标在页面上的左右顺序排队，避免飞行轨迹互相交叉。滚动区块仍在原地起笔。
    launch.sort((a, b) => a.rect.left - b.rect.left || a.rect.top - b.rect.top);
    launchTime = performance.now();
    launch.forEach(({ target }, i) => draw(target, 0, (i + 0.5) / launch.length));
    drafting.play(opening);
    if (!opening) finishIntro();
    observeSections();
  }

  const onMotionChange = () => start();
  if (hidden) CSS.highlights.set(highlightName, hidden);
  window.addEventListener("scroll", observeSections, { passive: true });
  motion.addEventListener("change", onMotionChange);
  return {
    start, typeText, draw,
    destroy() {
      clear();
      window.removeEventListener("scroll", observeSections);
      motion.removeEventListener("change", onMotionChange);
      if (hidden) CSS.highlights.delete(highlightName);
    },
  };
}
