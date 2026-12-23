"use client";

import { RefObject, useEffect } from "react";

/**
 * 首页展示动效引擎。
 *
 * 说明：
 * - 页面结构由 React 负责 SSR/渲染，本 Hook 只负责挂载后的逐字打字、光标轨迹、
 *   选框勾勒、滚动触发与主题/重播/模拟交互；
 * - 通过 pageRef 限定查询范围，不依赖全局 document.body，卸载时可完整清理；
 * - 动效仍直接操作 DOM（而非每个字符 setState），避免高频重渲染。
 */

type TwElement = HTMLElement & { __twCancel?: (() => void) | null };

interface Agent {
  id: string;
  label: string;
  color: string;
}

interface Stage {
  title: string;
  desc: string;
  io: [string, string][];
  params: [string, string][];
}

interface SectionConfig {
  el: Element;
  agent: string;
  boxes: string[];
  stage?: boolean;
}

const HERO_TARGETS = [
  "#build-eyebrow",
  "#build-title",
  "#build-sub",
  "#build-primary",
  "#build-secondary",
  "#build-window",
];

const AGENTS: Agent[] = [
  { id: "ingest", label: "Ingest", color: "#b9a8f4" },
  { id: "rerank", label: "Rerank", color: "#5aa9ff" },
  { id: "chunk", label: "Chunk", color: "#5eead4" },
  { id: "verify", label: "Verify", color: "#f9a8d4" },
  { id: "cite", label: "Cite", color: "#f0dc8a" },
  { id: "embed", label: "Embed", color: "#6ee7a8" },
  { id: "bm25", label: "BM25", color: "#fdba74" },
];

const SIM_CURSORS = ["ingest", "chunk", "embed", "bm25", "rerank", "verify", "cite"];

const STAGES: Stage[] = [
  {
    title: "01 · Ingest 文档接入",
    desc: "把 NAS 顶层目录或网页投递包变成候选批次，跳过依赖目录、构建产物和加密包。",
    io: [
      ["INPUT", "mock_nas / 2024省赛B题_图像识别"],
      ["OUTPUT", "1 条待审批次 · 6 个候选文件"],
    ],
    params: [
      ["去重", "SHA256 精确指纹"],
      ["过滤", "node_modules / 编译产物"],
      ["边界", "批次 = 审核原子单位"],
    ],
  },
  {
    title: "02 · Chunk 语义切片",
    desc: "按函数边界与章节标题切分正文，为每块记录行号或页码，方便回看原文。",
    io: [
      ["INPUT", "已批准文件的正文"],
      ["OUTPUT", "24 个语义分块"],
    ],
    params: [
      ["切分粒度", "函数 / 章节"],
      ["定位", "L45-L72 · p.12"],
      ["保留", "上下文标题头"],
    ],
  },
  {
    title: "03 · Embed 双索引编码",
    desc: "同一次入库同时写词法索引与语义向量，任何一路失效另一路仍能兜底。",
    io: [
      ["INPUT", "分块正文"],
      ["OUTPUT", "24 × 1024 维向量 + trgm 索引"],
    ],
    params: [
      ["向量维度", "1024（可换真模型）"],
      ["词法", "pg_trgm 三元组"],
      ["状态", "PENDING → READY"],
    ],
  },
  {
    title: "04 · BM25 关键词召回",
    desc: "抽取问题里的术语与函数名，按词覆盖率打分，专治精确标识符查询。",
    io: [
      ["INPUT", "问题关键词（最多 12 个）"],
      ["OUTPUT", "Top-20 词法候选"],
    ],
    params: [
      ["匹配", "ILIKE + 三元组"],
      ["排序", "词覆盖率优先"],
      ["兜底", "同义词不生效时靠语义"],
    ],
  },
  {
    title: "05 · Rerank RRF 融合",
    desc: "把两路候选按排名融合，再做一次轻量重排，压掉关键词堆砌的噪音。",
    io: [
      ["INPUT", "词法 20 + 语义 20"],
      ["OUTPUT", "Top-5 融合结果"],
    ],
    params: [
      ["RRF k", "60"],
      ["权重", "语义 0.55 / 词法 0.45"],
      ["重排", "融合分 + 片段质量"],
    ],
  },
  {
    title: "06 · Verify 边界核验",
    desc: "最高分低于阈值就明确拒答，不拿沾边的资料凑一段看似合理的答案。",
    io: [
      ["INPUT", "Top-5 候选与分数"],
      ["OUTPUT", "可引用片段，或显式拒答"],
    ],
    params: [
      ["阈值 τ", "0.35"],
      ["越界", "直接拒答并说明"],
      ["引用", "必须能打开原文"],
    ],
  },
  {
    title: "07 · Cite 溯源输出",
    desc: "每个结论后挂 [n] 角标，点开即见文件路径与行号；回答与引用一起落库。",
    io: [
      ["INPUT", "命中的分块"],
      ["OUTPUT", "带 [1][2] 的回答 + 引用快照"],
    ],
    params: [
      ["角标", "指向具体 chunk"],
      ["快照", "路径 / 行号 / 页码"],
      ["记录", "首字延迟与 token 估算"],
    ],
  },
];

const METRICS: Record<string, Record<string, [string, string, number]>> = {
  hybrid: {
    latency: ["14", "ms", 100],
    hit: ["91.7", "%", 92],
    cite: ["96.0", "%", 96],
    refuse: ["100", "%", 100],
  },
  keyword: {
    latency: ["8", "ms", 57],
    hit: ["72.3", "%", 72],
    cite: ["81.5", "%", 82],
    refuse: ["65", "%", 65],
  },
};

const BASE_STATUS = "BM25 + RRF · 3 anchors locked · 14 ms · 0 hallucination";
const BASE_HINT = "RAG CHECK · 3 SOURCES";

export function useLandingAnimation(pageRef: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const page = pageRef.current;
    if (!page) return;

    const root = document.documentElement;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let timers: number[] = [];
    let rafs: number[] = [];
    const typewriters: Array<() => void> = [];
    let buildToken = 0;
    let simToken = 0;
    let currentNodeIndex = 0;
    let resizeTimer: number | null = null;
    const snapshots = new Map<HTMLElement, string>();
    const listeners: Array<{ target: EventTarget; type: string; handler: EventListener }> = [];

    const isMobile = () => window.innerWidth <= 960;
    const $ = <T extends Element = HTMLElement>(selector: string, context: ParentNode = page) =>
      context.querySelector<T>(selector);
    const $$ = <T extends Element = HTMLElement>(selector: string, context: ParentNode = page) =>
      Array.from(context.querySelectorAll<T>(selector));
    const later = (fn: () => void, ms: number) => {
      const id = window.setTimeout(fn, ms);
      timers.push(id);
      return id;
    };
    const clearTimers = () => {
      timers.forEach((id) => window.clearTimeout(id));
      timers = [];
    };
    const listen = (target: EventTarget | null, type: string, handler: EventListener) => {
      if (!target) return;
      target.addEventListener(type, handler);
      listeners.push({ target, type, handler });
    };

    /* =============================================================
       双主题：与 Next.js 应用共用 myrag_theme
       ============================================================= */
    const themeBtn = $("#btn-theme");
    const applyTheme = (theme: "night" | "paper", persist: boolean) => {
      root.setAttribute("data-theme", theme);
      const label = themeBtn?.querySelector("span");
      if (label) label.textContent = theme === "night" ? "◐ 宣纸" : "◐ 夜幕";
      // 同步主题展示区的选中状态
      $$("[data-theme-option]").forEach((btn) => {
        const active = btn.dataset.themeOption === theme;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
      });
      if (persist) {
        try {
          localStorage.setItem("myrag_theme", theme);
        } catch {
          /* 忽略隐私模式下的存储异常 */
        }
      }
    };
    try {
      const savedTheme = localStorage.getItem("myrag_theme");
      if (savedTheme === "paper" || savedTheme === "night") applyTheme(savedTheme, false);
    } catch {
      /* 忽略存储读取异常 */
    }
    applyTheme(root.getAttribute("data-theme") === "paper" ? "paper" : "night", false);
    listen(themeBtn, "click", () => {
      applyTheme(root.getAttribute("data-theme") === "night" ? "paper" : "night", true);
    });
    $$("[data-theme-option]").forEach((btn) => {
      listen(btn, "click", () => {
        const theme = btn.dataset.themeOption === "paper" ? "paper" : "night";
        applyTheme(theme, true);
      });
    });

    /* =============================================================
       图纸线框：常驻全部蓝框与尺寸角标
       ============================================================= */
    const wireBtn = $("#btn-wire");
    listen(wireBtn, "click", () => {
      const on = !page.classList.contains("wireframe");
      page.classList.toggle("wireframe", on);
      wireBtn?.setAttribute("aria-pressed", on ? "true" : "false");
    });

    /* =============================================================
       打字机：保留原 DOM 结构，只逐字显示文本节点
       ============================================================= */
    const revealEl = (el: HTMLElement | null) => {
      if (!el) return;
      el.style.opacity = "1";
      if (el.tagName === "A" || el.tagName === "BUTTON") el.style.pointerEvents = "auto";
    };

    const typeInto = (el: HTMLElement | null, speed: number, done?: () => void) => {
      if (!el) {
        done?.();
        return;
      }
      const target = el as TwElement;
      if (target.__twCancel) {
        target.__twCancel();
        target.__twCancel = null;
      }
      revealEl(target);
      if (reduceMotion) {
        done?.();
        return;
      }

      const nodes: Text[] = [];
      const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        if ((node.nodeValue ?? "").replace(/\s/g, "") !== "") nodes.push(node);
      }
      if (!nodes.length) {
        done?.();
        return;
      }

      const texts = nodes.map((node) => node.nodeValue ?? "");
      nodes.forEach((node) => {
        node.nodeValue = "";
      });

      const caret = document.createElement("span");
      caret.className = "tw-caret";
      let nodeIndex = 0;
      let charIndex = 0;
      let live = true;

      const cancel = () => {
        if (!live) return;
        live = false;
        caret.parentNode?.removeChild(caret);
        nodes.forEach((node, index) => {
          node.nodeValue = texts[index];
        });
      };
      target.__twCancel = cancel;
      typewriters.push(cancel);

      const step = () => {
        if (!live) return;
        if (nodeIndex >= nodes.length) {
          live = false;
          caret.parentNode?.removeChild(caret);
          done?.();
          return;
        }
        const node = nodes[nodeIndex];
        const text = texts[nodeIndex];
        if (charIndex === 0 && node.parentNode) {
          node.parentNode.insertBefore(caret, node.nextSibling);
        }
        const ch = text.charAt(charIndex);
        node.nodeValue += ch;
        charIndex += 1;
        if (charIndex >= text.length) {
          charIndex = 0;
          nodeIndex += 1;
        }
        const delay = speed + (/[，。；：！？、,.;:!?]/.test(ch) ? speed * 3 : 0);
        later(step, Math.max(4, delay));
      };
      step();
    };

    /** 直接替换内容并逐字敲出；用于检查器面板的实时刷新 */
    const setTypedHTML = (el: HTMLElement | null, html: string, speed: number) => {
      if (!el) return;
      const target = el as TwElement;
      if (target.__twCancel) {
        target.__twCancel();
        target.__twCancel = null;
      }
      target.innerHTML = html;
      if (speed > 0) typeInto(target, speed);
    };

    /* =============================================================
       快照：重播前先记住原始 DOM，重播时原样恢复
       ============================================================= */
    const snapshot = (el: HTMLElement | null) => {
      if (el && !snapshots.has(el)) snapshots.set(el, el.innerHTML);
    };
    const registerSnapshots = () => {
      $$(".tw").forEach(snapshot);
      HERO_TARGETS.forEach((selector) => snapshot($(selector)));
    };
    const restoreSnapshots = () => {
      snapshots.forEach((html, el) => {
        el.innerHTML = html;
      });
      $$(".tw").forEach((el) => el.removeAttribute("data-tw-done"));
      $$(".evidence").forEach((el) => el.classList.remove("is-typed", "is-linked"));
      $$(".cite").forEach((el) => el.classList.remove("is-linked"));
    };

    /** 重置首屏隐藏状态：让重播时内容重新等待光标画框 */
    const resetRevealState = () => {
      HERO_TARGETS.forEach((selector) => {
        const el = $(selector);
        if (el) {
          el.style.opacity = "";
          el.style.pointerEvents = "";
        }
      });
      ["#insp-stage", "#insp-io", "#insp-params"].forEach((selector) => {
        const el = $(selector);
        if (el) el.style.opacity = "";
      });
      $$(".reveal-box").forEach((el) => {
        el.style.opacity = "";
      });
      $$(".tw").forEach((el) => {
        el.style.opacity = "";
      });
    };

    /* =============================================================
       七名角色光标
       ============================================================= */
    const agentById: Record<string, HTMLElement> = {};
    const cursorLayer = $("#cursor-layer");
    const boxLayer = $("#box-layer");
    if (!cursorLayer || !boxLayer) return;

    const buildCursors = () => {
      cursorLayer.innerHTML = "";
      AGENTS.forEach((agent) => {
        const el = document.createElement("div");
        el.className = "agent";
        el.style.setProperty("--c", agent.color);
        el.innerHTML =
          '<svg viewBox="0 0 16 20" width="16" height="20" aria-hidden="true">' +
          '<path d="M1 1l13 8.6-6.2 1.2 3.5 7.2-2.7 1.3-3.4-7.2-4.2 4.7z" fill="currentColor" stroke="rgba(0,0,0,.28)" stroke-width=".6"/>' +
          '</svg><span class="tag">' +
          agent.label +
          "</span>";
        cursorLayer.appendChild(el);
        agentById[agent.id] = el;
      });
    };

    const showCursors = (on: boolean) => {
      cursorLayer.classList.toggle("on", on);
    };

    /** 光标在底部停机坪一字排开，等待齐射 */
    const standby = () => {
      if (reduceMotion || isMobile()) return;
      showCursors(true);
      const gap = Math.max(70, Math.min(150, (window.innerWidth - 100) / AGENTS.length));
      const total = gap * (AGENTS.length - 1);
      const startX = (window.innerWidth - total) / 2;
      const y = window.innerHeight - 64;
      AGENTS.forEach((agent, index) => {
        const el = agentById[agent.id];
        if (!el) return;
        el.style.transition = "none";
        el.style.transform = `translate3d(${startX + gap * index}px,${window.innerHeight + 26}px,0)`;
        el.style.opacity = "0";
        later(() => {
          el.style.transition =
            "transform 420ms cubic-bezier(.2,.75,.2,1), opacity 200ms ease";
          el.style.transform = `translate3d(${startX + gap * index}px,${y}px,0)`;
          el.style.opacity = "1";
        }, 20 + index * 16);
      });
    };

    const pointTo = (agentId: string, x: number, y: number, duration?: number) => {
      const el = agentById[agentId];
      if (!el) return;
      el.style.opacity = "1";
      el.style.transition = `transform ${duration || 460}ms cubic-bezier(.22,.8,.2,1), opacity 180ms ease`;
      el.style.transform = `translate3d(${x}px,${y}px,0)`;
    };

    const hideAgents = () => {
      AGENTS.forEach((agent) => {
        const el = agentById[agent.id];
        if (!el) return;
        el.style.transition = "opacity 800ms ease";
        el.style.opacity = "0";
      });
    };

    /** 光标勾勒完轮廓后缓慢淡出 */
    const fadeAgent = (agentId: string, delay?: number) => {
      const el = agentById[agentId];
      if (!el) return;
      later(() => {
        el.style.transition = "opacity 900ms ease";
        el.style.opacity = "0";
      }, delay || 0);
    };

    const createBox = (rect: { left: number; top: number }) => {
      const box = document.createElement("div");
      box.className = "selbox";
      box.innerHTML =
        '<i class="anchor a1"></i><i class="anchor a2"></i>' +
        '<i class="anchor a3"></i><i class="anchor a4"></i>';
      box.style.left = `${Math.max(0, rect.left)}px`;
      box.style.top = `${Math.max(0, rect.top)}px`;
      box.style.width = "0px";
      box.style.height = "0px";
      box.setAttribute("data-size", "0 × 0");
      boxLayer.appendChild(box);
      return box;
    };

    /** 从左上角拖向右下角，并实时计算 W × H */
    const drawBox = (
      box: HTMLDivElement,
      width: number,
      height: number,
      duration: number,
      done?: () => void
    ) => {
      box.classList.add("on");
      box.style.transition =
        `width ${duration}ms cubic-bezier(.3,.75,.2,1), height ` +
        `${duration}ms cubic-bezier(.3,.75,.2,1), opacity .9s ease`;
      box.style.width = `${width}px`;
      box.style.height = `${height}px`;
      const started = performance.now();
      const tick = (now: number) => {
        const progress = Math.min(1, (now - started) / duration);
        box.setAttribute(
          "data-size",
          `${Math.round(width * progress)} × ${Math.round(height * progress)}`
        );
        if (progress < 1) {
          rafs.push(requestAnimationFrame(tick));
        } else {
          box.setAttribute("data-size", `${Math.round(width)} × ${Math.round(height)}`);
          done?.();
        }
      };
      rafs.push(requestAnimationFrame(tick));
    };

    const dismissBox = (box: HTMLDivElement) => {
      if (page.classList.contains("wireframe")) return;
      later(() => {
        // 去掉 .on 后由 CSS 的 .9s opacity 过渡缓慢淡出，再移除节点
        box.classList.remove("on");
        later(() => {
          box.parentNode?.removeChild(box);
        }, 1100);
      }, 120);
    };

    /**
     * 单个元素的完整动作：光标飞过去 → 拉框 → 轮廓缓慢淡出 + 文字逐字出现。
     * speed 为 0 时只拉框不敲字（用于预览窗这类容器）。
     */
    const buildElement = (
      agentId: string,
      selector: string,
      speed: number,
      token: number,
      done?: () => void
    ) => {
      const target = $(selector);
      if (!target) {
        done?.();
        return;
      }

      if (reduceMotion || isMobile()) {
        if (speed > 0) typeInto(target, speed, done);
        else done?.();
        return;
      }

      const rect = target.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) {
        done?.();
        return;
      }
      const pad = 7;
      const box = createBox({ left: rect.left - pad, top: rect.top - pad });
      pointTo(agentId, rect.left - 2, rect.top - 2, 360);

      later(() => {
        if (token !== buildToken) return;
        drawBox(box, rect.width + pad * 2, rect.height + pad * 2, 360, () => {
          if (token !== buildToken) return;
          dismissBox(box);
          fadeAgent(agentId, 120);
          if (speed <= 0) {
            done?.();
            return;
          }
          typeInto(target, speed, done);
        });
      }, 330);
    };

    /* =============================================================
       首屏引用双向联动
       ============================================================= */
    const linkEvidence = (key?: string) => {
      if (!key) return;
      const cites = $$(".cite");
      const cards = $$(".evidence");
      const alreadyLinked = cites.some(
        (el) => el.dataset.cite === key && el.classList.contains("is-linked")
      );

      cites.forEach((el) => {
        el.classList.toggle("is-linked", !alreadyLinked && el.dataset.cite === key);
      });
      cards.forEach((el) => {
        el.classList.toggle("is-linked", !alreadyLinked && el.dataset.evidence === key);
      });

      const statusEl = $("#preview-status");
      const hintEl = $("#preview-hint");
      if (alreadyLinked) {
        if (statusEl) statusEl.textContent = BASE_STATUS;
        if (hintEl) hintEl.textContent = BASE_HINT;
        return;
      }

      const card = $('.evidence[data-evidence="' + key + '"]');
      const meta = card ? card.querySelector<HTMLElement>(".meta span") : null;
      const score = card ? card.querySelector<HTMLElement>(".score") : null;
      if (statusEl) {
        statusEl.textContent =
          "锚点 #" + key + " · " + (meta ? meta.textContent : "") + " · " +
          (score ? score.textContent : "");
      }
      if (hintEl) hintEl.textContent = "ANCHOR #" + key + " LOCKED";
    };

    const handleClick = (event: Event) => {
      const target = event.target as HTMLElement | null;
      const cite = target?.closest<HTMLElement>(".cite");
      if (cite) {
        linkEvidence(cite.dataset.cite);
        return;
      }
      const card = target?.closest<HTMLElement>(".evidence");
      if (card) linkEvidence(card.dataset.evidence);
    };
    const handleKeyDown = (event: Event) => {
      const keyEvent = event as KeyboardEvent;
      if (keyEvent.key !== "Enter" && keyEvent.key !== " ") return;
      const target = event.target as HTMLElement | null;
      const cite = target?.closest<HTMLElement>(".cite");
      if (cite) {
        event.preventDefault();
        linkEvidence(cite.dataset.cite);
      }
    };
    listen(page, "click", handleClick);
    listen(page, "keydown", handleKeyDown);

    /* =============================================================
       首屏构建：七光标齐射
       ============================================================= */
    const buildHero = () => {
      const token = ++buildToken;

      // 降低动效偏好：直接展示全部内容，不做等待与逐字动画
      if (reduceMotion) {
        HERO_TARGETS.forEach((selector) => revealEl($(selector)));
        $$(".reveal-box").forEach((el) => revealEl(el));
        $$(".tw").forEach((el) => revealEl(el));
        ["#insp-stage", "#insp-io", "#insp-params"].forEach((selector) => {
          revealEl($(selector));
        });
        page.setAttribute("data-build", "done");
        return;
      }

      standby();

      later(() => {
        if (token !== buildToken) return;
        page.setAttribute("data-build", "build");
        page.classList.add("is-drawing");
        later(() => {
          if (token !== buildToken) return;
          page.classList.remove("is-drawing");
          page.setAttribute("data-build", "done");
        }, 1300);
      }, 260);

      const plans = [
        { agent: "ingest", selector: "#build-eyebrow", speed: 16, at: 340 },
        { agent: "rerank", selector: "#build-title", speed: 48, at: 440 },
        { agent: "chunk", selector: "#build-sub", speed: 12, at: 550 },
        { agent: "verify", selector: "#build-primary", speed: 18, at: 650 },
        { agent: "cite", selector: "#build-secondary", speed: 18, at: 740 },
        { agent: "embed", selector: "#build-window", speed: 0, at: 800 },
      ];

      plans.forEach((plan) => {
        later(() => {
          if (token !== buildToken) return;
          buildElement(plan.agent, plan.selector, plan.speed, token, () => {
            if (plan.agent !== "embed") return;
            if (token !== buildToken) return;
            // 光标画完预览窗外框后再显示骨架，并让窗内所有文字逐字缓慢出现
            revealEl($("#build-window"));
            typeInto($("#build-window"), 6, () => {
              if (token !== buildToken) return;
              $$(".evidence").forEach((el) => el.classList.add("is-typed"));
            });
          });
        }, plan.at);
      });
    };

    /* =============================================================
       七步链路：检查器内容与模拟运行
       ============================================================= */
    const renderPairs = (pairs: [string, string][]) =>
      pairs
        .map(
          (pair) =>
            '<div><span class="k">' +
            pair[0] +
            '</span> <span class="v">' +
            pair[1] +
            "</span></div>"
        )
        .join("");

    /** 切换当前阶段：点亮节点、推进进度条、刷新三栏检查器 */
    const selectStage = (index: number, silent = false) => {
      currentNodeIndex = index;
      const stage = STAGES[index];
      $$(".node").forEach((node) => {
        node.classList.toggle("active", Number(node.dataset.index) === index);
      });

      const bar = $("#progress-bar");
      if (bar) bar.style.width = `${((index + 1) / STAGES.length) * 100}%`;
      if (!stage) return;

      setTypedHTML($("#insp-stage"), "<b>" + stage.title + "</b>" + stage.desc, silent ? 0 : 11);
      setTypedHTML($("#insp-io"), renderPairs(stage.io), silent ? 0 : 9);
      setTypedHTML($("#insp-params"), renderPairs(stage.params), silent ? 0 : 9);
    };

    $$(".node").forEach((node) => {
      listen(node, "click", () => {
        simToken += 1;
        const index = Number(node.dataset.index);
        selectStage(index);
        const statusEl = $("#sim-status");
        if (statusEl) statusEl.textContent = `STAGE ${index + 1}/7`;
      });
    });

    /** 模拟跑一遍：光标依次落在七个节点上，检查器与进度条同步推进 */
    const runSimulation = () => {
      const token = ++simToken;

      if (reduceMotion || isMobile()) {
        const statusMobile = $("#sim-status");
        STAGES.forEach((_, index) => {
          later(() => {
            if (token !== simToken) return;
            selectStage(index);
            if (statusMobile && index === STAGES.length - 1) {
              statusMobile.textContent = "DONE · 7/7";
            }
          }, index * 380);
        });
        return;
      }

      showCursors(true);
      STAGES.forEach((_, index) => {
        later(() => {
          if (token !== simToken) return;
          const node = $('.node[data-index="' + index + '"]');
          if (!node) return;
          selectStage(index);
          const rect = node.getBoundingClientRect();
          pointTo(SIM_CURSORS[index], rect.left + rect.width / 2 - 4, rect.top + 6, 300);
          const box = createBox({ left: rect.left - 5, top: rect.top - 5 });
          drawBox(box, rect.width + 10, rect.height + 10, 240, () => dismissBox(box));
          const statusEl = $("#sim-status");
          if (statusEl) statusEl.textContent = `STAGE ${index + 1}/7`;
        }, 240 + index * 520);
      });

      later(() => {
        if (token !== simToken) return;
        const statusEl = $("#sim-status");
        if (statusEl) statusEl.textContent = "DONE · 7/7";
        hideAgents();
      }, 240 + STAGES.length * 520 + 220);
    };

    const simBtn = $("#btn-sim");
    listen(simBtn, "click", runSimulation);

    /* =============================================================
       实测指标：混合检索 / 纯关键词切换
       ============================================================= */
    const setMetricMode = (mode: string) => {
      const data = METRICS[mode];
      if (!data) return;
      $$("[data-metric-mode]").forEach((btn) => {
        btn.setAttribute(
          "aria-pressed",
          btn.dataset.metricMode === mode ? "true" : "false"
        );
      });
      Object.keys(data).forEach((key) => {
        const valueEl = $('[data-val="' + key + '"]');
        const fillEl = $('[data-fill="' + key + '"]');
        if (valueEl) valueEl.innerHTML = data[key][0] + "<small>" + data[key][1] + "</small>";
        if (fillEl) fillEl.style.width = data[key][2] + "%";
      });
    };

    $$("[data-metric-mode]").forEach((btn) => {
      listen(btn, "click", () => setMetricMode(btn.dataset.metricMode ?? "hybrid"));
    });

    /* =============================================================
       滚动触发：区块进入视口后由光标勾勒轮廓，再逐字缓慢显示内容
       ============================================================= */
    const SECTIONS: SectionConfig[] = [];
    const metricsEl = $("#metrics");
    if (metricsEl) {
      SECTIONS.push({ el: metricsEl, agent: "bm25", boxes: [".mode-switch", ".metrics-grid"] });
    }
    const capabilitiesEl = $("#capabilities");
    if (capabilitiesEl) {
      SECTIONS.push({ el: capabilitiesEl, agent: "embed", boxes: [".bento"] });
    }
    const pipelineEl = $("#pipeline");
    if (pipelineEl) {
      SECTIONS.push({
        el: pipelineEl,
        agent: "ingest",
        boxes: [".flow", ".inspector"],
        stage: true,
      });
    }
    const themesEl = $("#themes");
    if (themesEl) {
      SECTIONS.push({ el: themesEl, agent: "chunk", boxes: [".theme-layout"] });
    }
    const startEl = $("#start");
    if (startEl) {
      SECTIONS.push({ el: startEl, agent: "verify", boxes: [".cta-card"] });
    }
    const footerEl = $("footer");
    if (footerEl) {
      SECTIONS.push({ el: footerEl, agent: "cite", boxes: ["footer .wrap"] });
    }

    /**
     * 区块内文字异步出现：
     *   * 卡片组（七步节点 / 指标块 / 能力卡）内部按 70ms 错峰同时打字；
     *   * 组与组之间再按 70ms 错峰，所以 7 个卡片会几乎同时缓慢浮现，而不是排队等前一个打完；
     *   * 标题、按钮、页脚等散落文字也错峰并行。
     */
    const typeSectionAsync = (sectionEl: Element, token: number) => {
      const claimed: HTMLElement[] = [];
      const groups = $$(".node, .metric, .bcard, .step", sectionEl);
      groups.forEach((group, groupIndex) => {
        $$(".tw", group).forEach((el, itemIndex) => {
          claimed.push(el);
          later(() => {
            if (token !== buildToken) return;
            if (el.getAttribute("data-tw-done")) return;
            el.setAttribute("data-tw-done", "1");
            const speed = Math.round((Number(el.getAttribute("data-speed")) || 7) * 1.3);
            typeInto(el, speed);
          }, groupIndex * 70 + itemIndex * 70);
        });
      });
      const others = $$(".tw", sectionEl).filter((el) => claimed.indexOf(el) === -1);
      others.forEach((el, index) => {
        later(() => {
          if (token !== buildToken) return;
          if (el.getAttribute("data-tw-done")) return;
          el.setAttribute("data-tw-done", "1");
          const speed = Math.round((Number(el.getAttribute("data-speed")) || 7) * 1.3);
          typeInto(el, speed);
        }, index * 55);
      });
    };

    const revealSection = (sectionEl: Element) => {
      if (sectionEl.getAttribute("data-revealed")) return;
      sectionEl.setAttribute("data-revealed", "1");
      const token = buildToken;
      let config: SectionConfig | undefined;
      SECTIONS.forEach((item) => {
        if (item.el === sectionEl) config = item;
      });

      const startTyping = () => {
        if (token !== buildToken) return;
        typeSectionAsync(sectionEl, token);
        if (config?.stage) {
          // 七步节点文字先异步浮现，检查器正文稍后并行逐字刷新
          later(() => {
            if (token !== buildToken) return;
            selectStage(currentNodeIndex, false);
          }, 420);
        }
      };

      if (!config) {
        startTyping();
        return;
      }
      const sectionConfig = config;
      const boxSelectors = sectionConfig.boxes || [];
      const visuals = boxSelectors
        .map((selector) => $(selector, sectionEl))
        .filter((el): el is HTMLElement => Boolean(el));

      if (reduceMotion) {
        visuals.forEach(revealEl);
        $$(".tw", sectionEl).forEach((el) => {
          el.setAttribute("data-tw-done", "1");
          revealEl(el);
        });
        if (sectionConfig.stage) {
          selectStage(currentNodeIndex, true);
          $$(".insp-body", sectionEl).forEach(revealEl);
        }
        return;
      }

      if (isMobile() || !visuals.length) {
        visuals.forEach(revealEl);
        startTyping();
        return;
      }

      // 光标逐个拉出轮廓；每拉完一个轮廓就缓慢淡出并显形容器，全部完成后再逐字显示
      let boxIndex = 0;
      const outlineNext = () => {
        if (token !== buildToken) return;
        if (boxIndex >= visuals.length) {
          fadeAgent(sectionConfig.agent, 150);
          later(startTyping, 180);
          return;
        }
        const visual = visuals[boxIndex];
        boxIndex += 1;
        const rect = visual.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) {
          outlineNext();
          return;
        }
        const box = createBox({ left: rect.left - 8, top: rect.top - 8 });
        pointTo(sectionConfig.agent, rect.left - 2, rect.top - 2, 320);
        later(() => {
          if (token !== buildToken) return;
          drawBox(box, rect.width + 16, rect.height + 16, 320, () => {
            if (token !== buildToken) return;
            revealEl(visual);
            dismissBox(box);
            later(outlineNext, 160);
          });
        }, 260);
      };
      outlineNext();
    };

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) revealSection(entry.target);
        });
      },
      { threshold: 0.12 }
    );
    SECTIONS.forEach((item) => observer.observe(item.el));

    /* =============================================================
       重置与初始化
       ============================================================= */
    const resetAll = () => {
      buildToken += 1;
      simToken += 1;
      clearTimers();
      typewriters.forEach((cancel) => cancel());
      typewriters.length = 0;
      restoreSnapshots();
      resetRevealState();
      $$(".selbox").forEach((box) => box.remove());
      page.classList.remove("is-drawing");
      page.setAttribute("data-build", "idle");
      hideAgents();
      showCursors(false);
      $$(".node").forEach((node) => node.classList.remove("active"));
      selectStage(0, true);
      setMetricMode("hybrid");
      const simStatus = $("#sim-status");
      if (simStatus) simStatus.textContent = "IDLE";
      const statusEl = $("#preview-status");
      if (statusEl) statusEl.textContent = BASE_STATUS;
      const hintEl = $("#preview-hint");
      if (hintEl) hintEl.textContent = BASE_HINT;
      SECTIONS.forEach((item) => item.el.removeAttribute("data-revealed"));
      window.scrollTo({ top: 0, behavior: "auto" });
    };

    const replayBtn = $("#btn-replay");
    listen(replayBtn, "click", () => {
      resetAll();
      later(buildHero, 420);
    });

    // 兜底：若初始化过程出现异常，6 秒后自动显示全部内容，避免一直空白
    const failSafe = window.setTimeout(() => {
      if (page.getAttribute("data-build") === "idle") page.classList.remove("js");
    }, 6000);

    buildCursors();
    registerSnapshots();
    selectStage(0, true);
    setMetricMode("hybrid");
    buildHero();

    // 横竖屏切换后重新摆一次停机坪，避免光标跑出视口
    listen(window, "resize", () => {
      if (reduceMotion || isMobile()) return;
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        if (page.getAttribute("data-build") === "build") standby();
      }, 220);
    });

    return () => {
      window.clearTimeout(failSafe);
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      clearTimers();
      rafs.forEach((id) => cancelAnimationFrame(id));
      rafs = [];
      typewriters.forEach((cancel) => cancel());
      typewriters.length = 0;
      observer.disconnect();
      listeners.forEach(({ target, type, handler }) => {
        target.removeEventListener(type, handler);
      });
      restoreSnapshots();
      resetRevealState();
      $$(".node").forEach((node) => node.classList.remove("active"));
      SECTIONS.forEach((item) => item.el.removeAttribute("data-revealed"));
      page.classList.remove("is-drawing", "wireframe");
      page.setAttribute("data-build", "idle");
      page.querySelectorAll(".selbox").forEach((box) => box.remove());
      cursorLayer.innerHTML = "";
    };
    // pageRef 是稳定引用，仅需在挂载时初始化一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
