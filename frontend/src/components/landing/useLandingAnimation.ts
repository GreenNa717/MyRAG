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
  targets: string[];
  agents: string[];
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
    title: "01 · 文档接入",
    desc: "扫描资料源，跳过依赖目录。",
    io: [
      ["输入", "NAS / 投递包"],
      ["输出", "待审批次"],
    ],
    params: [
      ["去重", "SHA256"],
      ["过滤", "node_modules"],
    ],
  },
  {
    title: "02 · 语义切片",
    desc: "按章节与函数切分，保留页码行号。",
    io: [
      ["输入", "已批准文件"],
      ["输出", "语义分块"],
    ],
    params: [
      ["切分", "章节 / 函数"],
      ["定位", "p.12 · L45"],
    ],
  },
  {
    title: "03 · 双索引编码",
    desc: "词法索引与向量同时写入。",
    io: [
      ["输入", "分块正文"],
      ["输出", "1024 维向量"],
    ],
    params: [
      ["向量", "1024 维"],
      ["词法", "pg_trgm"],
    ],
  },
  {
    title: "04 · 关键词召回",
    desc: "按词覆盖率召回术语与函数名。",
    io: [
      ["输入", "问题关键词"],
      ["输出", "Top-20 候选"],
    ],
    params: [
      ["匹配", "ILIKE"],
      ["排序", "词覆盖率"],
    ],
  },
  {
    title: "05 · RRF 融合",
    desc: "两路候选按排名融合。",
    io: [
      ["输入", "词法 + 语义"],
      ["输出", "Top-5 结果"],
    ],
    params: [
      ["RRF k", "60"],
      ["权重", "0.55 / 0.45"],
    ],
  },
  {
    title: "06 · 边界核验",
    desc: "最高分低于阈值就明确拒答。",
    io: [
      ["输入", "Top-5 分数"],
      ["输出", "片段或拒答"],
    ],
    params: [
      ["阈值 τ", "0.35"],
      ["越界", "直接拒答"],
    ],
  },
  {
    title: "07 · 溯源输出",
    desc: "每个结论挂角标，指向原文。",
    io: [
      ["输入", "命中的分块"],
      ["输出", "回答 + 引用"],
    ],
    params: [
      ["角标", "指向分块"],
      ["快照", "路径 / 页码"],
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

const BASE_STATUS = "BM25 + RRF · 14 ms · 2 anchors";
const BASE_HINT = "2 SOURCES";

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
    let guideToken = 0;
    let simToken = 0;
    let hasScrolled = false;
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
       多角色光标：每个区块按浏览进度派出对应角色，一次只服务当前视口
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

    const clearBoxes = () => {
      $$(".selbox").forEach((box) => box.remove());
    };

    /** 把所有光标立即收起，避免上一区块的光标残留在新视口 */
    const resetCursors = () => {
      AGENTS.forEach((agent) => {
        const el = agentById[agent.id];
        if (!el) return;
        el.style.transition = "none";
        el.style.opacity = "0";
      });
    };

    /** 把某个角色光标放到指定位置（无动画） */
    const placeAgent = (agentId: string, x: number, y: number, visible = false) => {
      const el = agentById[agentId];
      if (!el) return;
      el.style.transition = "none";
      el.style.transform = `translate3d(${x}px,${y}px,0)`;
      el.style.opacity = visible ? "1" : "0";
    };

    const pointTo = (agentId: string, x: number, y: number, duration?: number) => {
      const el = agentById[agentId];
      if (!el) return;
      el.style.opacity = "1";
      el.style.transition = `transform ${duration || 900}ms cubic-bezier(.25,.7,.2,1), opacity 650ms ease`;
      el.style.transform = `translate3d(${x}px,${y}px,0)`;
    };

    const hideAgents = () => {
      AGENTS.forEach((agent) => {
        const el = agentById[agent.id];
        if (!el) return;
        el.style.transition = "opacity 1100ms ease";
        el.style.opacity = "0";
      });
    };

    /** 光标勾勒完轮廓后缓慢淡出 */
    const fadeAgent = (agentId: string, delay?: number) => {
      const el = agentById[agentId];
      if (!el) return;
      later(() => {
        el.style.transition = "opacity 1100ms ease";
        el.style.opacity = "0";
      }, delay || 0);
    };

    const createBox = (rect: { left: number; top: number }) => {
      const box = document.createElement("div");
      box.className = "selbox";
      box.style.left = `${Math.max(0, rect.left)}px`;
      box.style.top = `${Math.max(0, rect.top)}px`;
      box.style.width = "0px";
      box.style.height = "0px";
      boxLayer.appendChild(box);
      return box;
    };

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
        `${duration}ms cubic-bezier(.3,.75,.2,1), opacity 1.3s ease`;
      box.style.width = `${width}px`;
      box.style.height = `${height}px`;
      // 等过渡结束后回调，避免逐帧计算尺寸造成额外视觉噪音
      later(() => done?.(), duration);
    };

    const dismissBox = (box: HTMLDivElement) => {
      if (page.classList.contains("wireframe")) return;
      later(() => {
        box.classList.remove("on");
        later(() => {
          box.parentNode?.removeChild(box);
        }, 1500);
      }, 160);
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
       首屏构建：两个角色光标分别勾勒标题与工作台，文案缓慢出现
       ============================================================= */
    const buildHero = () => {
      const token = ++buildToken;
      const cursorToken = ++guideToken;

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

      clearBoxes();
      resetCursors();
      showCursors(true);

      later(() => {
        if (token !== buildToken) return;
        page.setAttribute("data-build", "build");
        page.classList.add("is-drawing");
        later(() => {
          if (token !== buildToken) return;
          page.classList.remove("is-drawing");
          page.setAttribute("data-build", "done");
        }, 1700);

        // 首屏文案逐段缓慢出现
        typeInto($("#build-eyebrow"), 22, () => {
          if (token !== buildToken) return;
          typeInto($("#build-title"), 62, () => {
            if (token !== buildToken) return;
            typeInto($("#build-sub"), 18, () => {
              if (token !== buildToken) return;
              typeInto($("#build-primary"), 22);
              typeInto($("#build-secondary"), 22);
            });
          });
        });
      }, 380);

      const runHeroGuide = (
        agentId: string,
        selector: string,
        startRatio: number,
        delay: number,
        speed: number,
        onDone?: () => void
      ) => {
        const target = $(selector);
        if (!target) {
          onDone?.();
          return;
        }
        const rect = target.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) {
          revealEl(target);
          if (speed > 0) typeInto(target, speed, onDone);
          else onDone?.();
          return;
        }
        const pad = 10;
        const box = createBox({ left: rect.left - pad, top: rect.top - pad });
        const startX = Math.min(
          window.innerWidth - 80,
          Math.max(40, rect.left + rect.width * startRatio)
        );
        const startY = Math.min(window.innerHeight - 60, rect.bottom + 70);
        placeAgent(agentId, startX, startY, false);

        // 被用户滚动打断时，直接显示内容，不留空白
        const finishWithoutGuide = () => {
          box.remove();
          revealEl(target);
          if (speed > 0) typeInto(target, speed, onDone);
          else onDone?.();
        };

        later(() => {
          if (token !== buildToken || cursorToken !== guideToken) {
            finishWithoutGuide();
            return;
          }
          const el = agentById[agentId];
          if (el) {
            el.style.transition = "opacity 650ms ease";
            el.style.opacity = "1";
          }
          later(() => {
            if (token !== buildToken || cursorToken !== guideToken) {
              finishWithoutGuide();
              return;
            }
            pointTo(agentId, rect.left - 4, rect.top - 4, 850);
            later(() => {
              if (token !== buildToken || cursorToken !== guideToken) {
                finishWithoutGuide();
                return;
              }
              drawBox(box, rect.width + pad * 2, rect.height + pad * 2, 750, () => {
                if (token !== buildToken || cursorToken !== guideToken) {
                  finishWithoutGuide();
                  return;
                }
                revealEl(target);
                dismissBox(box);
                fadeAgent(agentId, 220);
                if (speed > 0) typeInto(target, speed, onDone);
                else onDone?.();
              });
            }, 400);
          }, 120);
        }, delay);
      };

      // 两个光标分头缓慢勾勒标题与工作台，其余角色留给下方区块
      runHeroGuide("rerank", "#build-title", 0.68, 360, 0);
      runHeroGuide("embed", "#build-window", 0.72, 620, 9, () => {
        if (token !== buildToken) return;
        $$(".evidence").forEach((el) => el.classList.add("is-typed"));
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
          clearBoxes();
          pointTo(SIM_CURSORS[index], rect.left + rect.width / 2 - 4, rect.top + 6, 700);
          const box = createBox({ left: rect.left - 5, top: rect.top - 5 });
          later(() => {
            if (token !== simToken) return;
            drawBox(box, rect.width + 10, rect.height + 10, 420, () => dismissBox(box));
          }, 420);
          const statusEl = $("#sim-status");
          if (statusEl) statusEl.textContent = `STAGE ${index + 1}/7`;
        }, 240 + index * 900);
      });

      later(() => {
        if (token !== simToken) return;
        const statusEl = $("#sim-status");
        if (statusEl) statusEl.textContent = "DONE · 7/7";
        hideAgents();
      }, 240 + STAGES.length * 900 + 260);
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
      SECTIONS.push({
        el: metricsEl,
        targets: [".metric"],
        agents: ["bm25", "verify", "cite", "ingest"],
      });
    }
    const capabilitiesEl = $("#capabilities");
    if (capabilitiesEl) {
      SECTIONS.push({
        el: capabilitiesEl,
        targets: [".bcard"],
        agents: ["embed", "chunk", "bm25", "rerank", "verify", "cite"],
      });
    }
    const pipelineEl = $("#pipeline");
    if (pipelineEl) {
      SECTIONS.push({
        el: pipelineEl,
        targets: [".node"],
        agents: ["ingest", "chunk", "embed", "bm25", "rerank", "verify", "cite"],
        stage: true,
      });
    }
    const themesEl = $("#themes");
    if (themesEl) {
      SECTIONS.push({
        el: themesEl,
        targets: [
          ".theme-option[data-theme-option='night']",
          ".theme-option[data-theme-option='paper']",
          ".theme-preview",
        ],
        agents: ["chunk", "verify", "cite"],
      });
    }
    const startEl = $("#start");
    if (startEl) {
      SECTIONS.push({
        el: startEl,
        targets: [".step"],
        agents: ["ingest", "verify", "cite"],
      });
    }
    const footerEl = $("footer");
    if (footerEl) {
      SECTIONS.push({
        el: footerEl,
        targets: ["footer .wrap"],
        agents: ["cite"],
      });
    }

    /**
     * 区块内文字异步出现：
     *   * 卡片组内部按 90ms 错峰同时打字，组间再按 90ms 错峰；
     *   * 7 个链路卡片仍并行浮现，但单字节奏放慢，文本量已精简；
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
            const speed = Math.round((Number(el.getAttribute("data-speed")) || 7) * 1.55);
            typeInto(el, speed);
          }, groupIndex * 90 + itemIndex * 90);
        });
      });
      const others = $$(".tw", sectionEl).filter((el) => claimed.indexOf(el) === -1);
      others.forEach((el, index) => {
        later(() => {
          if (token !== buildToken) return;
          if (el.getAttribute("data-tw-done")) return;
          el.setAttribute("data-tw-done", "1");
          const speed = Math.round((Number(el.getAttribute("data-speed")) || 7) * 1.55);
          typeInto(el, speed);
        }, index * 70);
      });
    };

    const revealSection = (sectionEl: Element) => {
      if (sectionEl.getAttribute("data-revealed")) return;
      sectionEl.setAttribute("data-revealed", "1");
      const token = buildToken;
      const cursorToken = ++guideToken;
      let config: SectionConfig | undefined;
      SECTIONS.forEach((item) => {
        if (item.el === sectionEl) config = item;
      });

      const revealSkeletons = () => {
        $$(".reveal-box", sectionEl).forEach(revealEl);
      };

      const startTyping = () => {
        if (token !== buildToken) return;
        typeSectionAsync(sectionEl, token);
        if (config?.stage) {
          later(() => {
            if (token !== buildToken) return;
            selectStage(currentNodeIndex, false);
          }, 520);
        }
      };

      if (!config) {
        revealSkeletons();
        startTyping();
        return;
      }
      const sectionConfig = config;
      const tasks = sectionConfig.targets
        .map((selector, index) => ({
          target: $(selector, sectionEl),
          agent:
            sectionConfig.agents[
              index % Math.max(1, sectionConfig.agents.length)
            ],
        }))
        .filter(
          (task): task is { target: HTMLElement; agent: string } =>
            Boolean(task.target) && Boolean(task.agent)
        );

      if (reduceMotion) {
        revealSkeletons();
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

      if (isMobile() || !tasks.length) {
        revealSkeletons();
        startTyping();
        return;
      }

      // 用户滚动到该区块时，按当前区块派出对应数量的光标，缓慢勾勒各自主块
      clearBoxes();
      resetCursors();
      showCursors(true);

      let completed = 0;
      let typingStarted = false;
      const finishTask = () => {
        completed += 1;
        if (completed < tasks.length || typingStarted) return;
        typingStarted = true;
        revealSkeletons();
        later(startTyping, 420);
      };

      tasks.forEach((task, index) => {
        const rect = task.target.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) {
          finishTask();
          return;
        }
        const pad = 10;
        const box = createBox({ left: rect.left - pad, top: rect.top - pad });
        const startX = Math.min(
          window.innerWidth - 80,
          Math.max(40, rect.left + rect.width * (0.62 + (index % 3) * 0.1))
        );
        const startY = Math.min(
          window.innerHeight - 60,
          rect.bottom + 54 + (index % 2) * 26
        );
        placeAgent(task.agent, startX, startY, false);
        const delay = 120 + index * 85;

        const abort = () => {
          box.remove();
          finishTask();
        };

        later(() => {
          if (token !== buildToken || cursorToken !== guideToken) {
            abort();
            return;
          }
          const el = agentById[task.agent];
          if (el) {
            el.style.transition = "opacity 650ms ease";
            el.style.opacity = "1";
          }
          later(() => {
            if (token !== buildToken || cursorToken !== guideToken) {
              abort();
              return;
            }
            pointTo(task.agent, rect.left - 4, rect.top - 4, 900);
            later(() => {
              if (token !== buildToken || cursorToken !== guideToken) {
                abort();
                return;
              }
              drawBox(box, rect.width + pad * 2, rect.height + pad * 2, 800, () => {
                if (token !== buildToken || cursorToken !== guideToken) {
                  abort();
                  return;
                }
                dismissBox(box);
                fadeAgent(task.agent, 220);
                finishTask();
              });
            }, 460);
          }, 120);
        }, delay);
      });
    };

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          // 首屏尚未滚动时不主动触发下方区块，避免一进入页面就全部勾勒
          if (!hasScrolled && window.scrollY <= 20) return;
          revealSection(entry.target);
        });
      },
      { threshold: 0.18, rootMargin: "0px 0px -8% 0px" }
    );
    SECTIONS.forEach((item) => observer.observe(item.el));

    // 用户一旦开始向下浏览，后续区块才允许被光标勾勒；
    // 同时补触发首屏时已进入视口、但被暂缓的区块
    listen(window, "scroll", () => {
      if (window.scrollY > 20 && !hasScrolled) {
        hasScrolled = true;
        SECTIONS.forEach((item) => {
          if (item.el.getAttribute("data-revealed")) return;
          const r = item.el.getBoundingClientRect();
          if (r.top < window.innerHeight * 0.82 && r.bottom > window.innerHeight * 0.1) {
            revealSection(item.el);
          }
        });
      }
    });

    /* =============================================================
       重置与初始化
       ============================================================= */
    const resetAll = () => {
      buildToken += 1;
      guideToken += 1;
      simToken += 1;
      hasScrolled = false;
      clearTimers();
      typewriters.forEach((cancel) => cancel());
      typewriters.length = 0;
      restoreSnapshots();
      resetRevealState();
      clearBoxes();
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

    // 横竖屏切换后清掉旧选框，避免轮廓停在不正确的位置
    listen(window, "resize", () => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        clearBoxes();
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
