"use client";

import { RefObject, useEffect } from "react";
import { createLandingMotion } from "./landingMotion";

interface Stage {
  title: string;
  desc: string;
  io: [string, string][];
  params: [string, string][];
}

const STAGES: Stage[] = [
  {
    title: "01 · 文档接入",
    desc: "扫描资料源，跳过依赖目录。",
    io: [
      ["输入", "本地文档 / 上传包"],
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
    const motion = createLandingMotion(page);
    let simulation: number | undefined;
    const listeners: Array<{ target: EventTarget; type: string; handler: EventListener }> = [];

    const $ = <T extends Element = HTMLElement>(selector: string, context: ParentNode = page) =>
      context.querySelector<T>(selector);
    const $$ = <T extends Element = HTMLElement>(selector: string, context: ParentNode = page) =>
      Array.from(context.querySelectorAll<T>(selector));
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
      if (label) label.textContent = theme === "night" ? "◐ 浅色" : "◐ 深色";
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
      const stage = STAGES[index];
      $$(".node").forEach((node) => {
        node.classList.toggle("active", Number(node.dataset.index) === index);
      });

      const bar = $("#progress-bar");
      if (bar) bar.style.width = `${((index + 1) / STAGES.length) * 100}%`;
      if (!stage) return;

      const update = (selector: string, html: string) => {
        const el = $(selector);
        if (!el) return;
        el.innerHTML = html;
        if (!silent) motion.typeText(el);
      };
      update("#insp-stage", "<b>" + stage.title + "</b>" + stage.desc);
      update("#insp-io", renderPairs(stage.io));
      update("#insp-params", renderPairs(stage.params));
    };

    const status = $("#sim-status");
    $$(".node").forEach((node) => {
      listen(node, "click", () => {
        window.clearTimeout(simulation);
        const index = Number(node.dataset.index);
        selectStage(index);
        if (status) status.textContent = `STAGE ${index + 1}/7`;
      });
    });

    // 模拟运行复用节点自己的光标，不会打断其他卡片的首次绘制。
    listen($("#btn-sim"), "click", () => {
      window.clearTimeout(simulation);
      const nodes = $$(".node");
      const advance = (index: number) => {
        const node = nodes[index];
        if (!node) {
          if (status) status.textContent = "DONE · 7/7";
          return;
        }
        selectStage(index);
        if (node.hasAttribute("data-shown")) motion.draw(node);
        if (status) status.textContent = `STAGE ${index + 1}/7`;
        simulation = window.setTimeout(() => advance(index + 1), 720);
      };
      advance(0);
    });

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

    // 重播只复位展示状态，不替换整个工作台的 DOM，保留重播按钮和引用的事件绑定。
    const start = (replay = false) => {
      window.clearTimeout(simulation);
      $$(".is-linked").forEach(el => el.classList.remove("is-linked"));
      const foot = $("#preview-status");
      const hint = $("#preview-hint");
      if (foot) foot.textContent = BASE_STATUS;
      if (hint) hint.textContent = BASE_HINT;
      if (status) status.textContent = "IDLE";
      selectStage(0, true);
      setMetricMode("hybrid");
      motion.start(replay);
    };
    listen($("#btn-replay"), "click", () => {
      window.scrollTo({ top: 0, behavior: "instant" });
      start(true);
    });
    start();

    return () => {
      window.clearTimeout(simulation);
      motion.destroy();
      listeners.forEach(({ target, type, handler }) => target.removeEventListener(type, handler));
    };
  }, [pageRef]);
}
