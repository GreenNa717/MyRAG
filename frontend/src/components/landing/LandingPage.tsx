"use client";

import { CSSProperties, useRef } from "react";
import { useLandingAnimation } from "./useLandingAnimation";

/** 节点颜色通过 CSS 自定义属性传入 */
const nodeStyle = (color: string) => ({ "--c": color }) as CSSProperties;

export default function LandingPage() {
  const pageRef = useRef<HTMLDivElement>(null);
  useLandingAnimation(pageRef);

  return (
    <div className="landing-page js" data-build="idle" ref={pageRef}>
      {/* 图纸导轨与参考线：纯装饰，不拦截鼠标 */}
      <div className="rail rail-l" aria-hidden="true" />
      <div className="rail rail-r" aria-hidden="true" />
      <svg className="geometry" aria-hidden="true" preserveAspectRatio="none">
        <line x1="0" y1="34%" x2="100%" y2="34%" />
        <line x1="0" y1="73%" x2="100%" y2="73%" />
        <line x1="24%" y1="0" x2="24%" y2="100%" />
        <line x1="80%" y1="0" x2="80%" y2="100%" />
      </svg>

      {/* 左右两侧背景几何图形：精简为少量低对比形状 */}
      <div className="geo-bg" aria-hidden="true">
        <span className="shape ring accent-ring g-l1" />
        <span className="shape square g-l2" />
        <span className="shape tri g-l3" />
        <span className="shape hex accent-hex g-r1" />
        <span className="shape ring g-r2" />
        <span className="shape square accent-square g-r3" />
      </div>

      <div className="box-layer" id="box-layer" aria-hidden="true" />
      <div className="cursor-layer" id="cursor-layer" aria-hidden="true" />

      <header className="topbar">
        <a className="brand" data-draw="ingest" href="/" aria-label="析源首页">
          <b>析源</b>
          <span>NAS ARCHIVE · 0.1</span>
        </a>
        <div className="top-actions">
          <nav className="top-links" data-draw="chunk" aria-label="页面导航">
            <a href="#metrics">实测</a>
            <a href="#capabilities">能力</a>
            <a href="#pipeline">链路</a>
            <a href="#themes">主题</a>
          </nav>
          <button className="tbtn" id="btn-theme" data-draw="verify" type="button">
            <span>◐ 宣纸</span>
          </button>
          <a className="tbtn tbtn-primary" data-draw="cite" href="/login">
            进入档案馆 →
          </a>
        </div>
      </header>

      <main>
        {/* 首屏：左文案 + 右产品工作台 */}
        <section className="hero" id="sec-hero">
          <div className="wrap hero-grid">
            <div className="hero-copy">
              <div className="kicker eyebrow" id="build-eyebrow" data-draw="ingest">
                RAG · 可溯源问答
              </div>
              <h1 id="build-title" data-draw="rerank" data-speed="26">每句回答，都有出处</h1>
              <p className="sub" id="build-sub" data-draw="chunk">
                把 NAS、云盘和数据库里的资料，变成可检索、可引用的回答。
              </p>
              <div className="cta">
                <a className="btn btn-solid" id="build-primary" data-draw="verify" href="/login">
                  进入档案馆 →
                </a>
                <a className="btn btn-line" id="build-secondary" data-draw="cite" href="#metrics">
                  查看实测 ↓
                </a>
              </div>
            </div>

            <figure className="preview" id="build-window" data-draw="embed">
              <div className="preview-bar">
                <span className="dots" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                <span className="tab">析源工作台</span>
                <span className="mock-tools">
                  <button
                    className="icon-btn"
                    id="btn-replay"
                    type="button"
                    title="重播"
                    aria-label="重播"
                  >
                    ↻
                  </button>
                </span>
                <span className="hint" id="preview-hint">
                  2 SOURCES
                </span>
              </div>

              <div className="mock-body">
                <aside className="mock-side" data-draw="ingest" aria-label="数据源">
                  <div className="side-item active">NAS 归档</div>
                  <div className="side-item">2024省赛B题</div>
                  <div className="side-item">技术报告.md</div>
                  <div className="side-chip">BM25 + RRF</div>
                </aside>

                <div className="mock-main">
                  <div className="pane-head">
                    <h3>回答 · DRAFT</h3>
                  </div>
                  <div className="draft" id="preview-draft" data-draw="bm25">
                    平均规划耗时 12 ms
                    <span className="cite" data-cite="1" role="button" tabIndex={0}>
                      1
                    </span>
                    ，整机实测功耗 1.6 W
                    <span className="cite" data-cite="2" role="button" tabIndex={0}>
                      2
                    </span>
                    。
                  </div>
                  <div className="checklist" id="preview-checks" data-draw="verify">
                    <div className="check">
                      <span className="verdict v-ok">✓ 支持</span>
                      <span>算法与耗时 — §3.2</span>
                    </div>
                    <div className="check">
                      <span className="verdict v-warn">! 夸大</span>
                      <span>初稿 0.8 W，实测 1.6 W</span>
                    </div>
                  </div>

                  <div className="pane-head" style={{ marginTop: 14 }}>
                    <h3>证据 · SOURCES</h3>
                  </div>
                  <div id="preview-evidence">
                    <article className="evidence" data-evidence="1" data-draw="rerank">
                      <div className="meta">
                        <span>设计说明.md · p.3</span>
                        <span className="score">0.94</span>
                      </div>
                      <p>
                        混合寻路：<mark>A* 静态地图，Dijkstra 动态障碍</mark>，平均 12 ms。
                      </p>
                    </article>
                    <article className="evidence" data-evidence="2" data-draw="cite">
                      <div className="meta">
                        <span>技术报告.md · p.12</span>
                        <span className="score">0.88</span>
                      </div>
                      <p>
                        整机实测：<mark>平均功耗 1.6 W</mark>，与初稿的 0.8 W 不符。
                      </p>
                    </article>
                  </div>
                </div>
              </div>

              <div className="preview-foot">
                <span id="preview-status">BM25 + RRF · 14 ms · 2 anchors</span>
                <span className="live">● 在线</span>
              </div>
            </figure>
          </div>
        </section>

        <div className="divider" aria-hidden="true" />

        {/* 实测数据 */}
        <section id="metrics">
          <div className="wrap">
            <div className="sec-head" data-draw="rerank">
              <div className="kicker tw" data-speed="10">
                实测 · Measured
              </div>
              <h2 className="tw" data-speed="22">
                实测，而非宣称
              </h2>
              <p className="tw" data-speed="7">
                同一批问题、同一套资料的正面对照。
              </p>
            </div>

            <div className="mode-switch" role="group" aria-label="检索模式">
              <button
                className="mode-btn tw"
                data-speed="9"
                type="button"
                data-draw="embed"
                data-metric-mode="hybrid"
                aria-pressed="true"
              >
                混合检索
              </button>
              <button
                className="mode-btn tw"
                data-speed="9"
                type="button"
                data-draw="chunk"
                data-metric-mode="keyword"
                aria-pressed="false"
              >
                纯关键词
              </button>
            </div>

            <div className="metrics-grid" id="metrics-grid">
              <div className="metric" data-draw="bm25">
                <div className="no tw" data-speed="10">
                  01 · 检索耗时
                </div>
                <div className="val tw" data-speed="18" data-val="latency">
                  14<small>ms</small>
                </div>
                <div className="lbl tw" data-speed="8">
                  返回候选
                </div>
                <div className="track">
                  <div className="fill" data-fill="latency" />
                </div>
              </div>
              <div className="metric" data-draw="verify">
                <div className="no tw" data-speed="10">
                  02 · HIT@3
                </div>
                <div className="val tw" data-speed="18" data-val="hit">
                  91.7<small>%</small>
                </div>
                <div className="lbl tw" data-speed="8">
                  召回率
                </div>
                <div className="track">
                  <div className="fill" data-fill="hit" />
                </div>
              </div>
              <div className="metric" data-draw="cite">
                <div className="no tw" data-speed="10">
                  03 · 引用准确率
                </div>
                <div className="val tw" data-speed="18" data-val="cite">
                  96.0<small>%</small>
                </div>
                <div className="lbl tw" data-speed="8">
                  角标支撑结论
                </div>
                <div className="track">
                  <div className="fill" data-fill="cite" />
                </div>
              </div>
              <div className="metric" data-draw="ingest">
                <div className="no tw" data-speed="10">
                  04 · 越界拒答
                </div>
                <div className="val tw" data-speed="18" data-val="refuse">
                  100<small>%</small>
                </div>
                <div className="lbl tw" data-speed="8">
                  资料不足不编造
                </div>
                <div className="track">
                  <div className="fill" data-fill="refuse" />
                </div>
              </div>
            </div>

            <p className="metric-note tw" data-draw="rerank" data-speed="6">
              τ = 0.35 · RRF k = 60 · 示例口径
            </p>
          </div>
        </section>

        <div className="divider" aria-hidden="true" />

        {/* 能力 */}
        <section id="capabilities">
          <div className="wrap">
            <div className="sec-head sec-head-split">
              <div data-draw="ingest">
                <div className="kicker tw" data-speed="10">
                  能力 · Capabilities
                </div>
                <h2 className="tw" data-speed="22">
                  好用，藏在细节里
                </h2>
              </div>
              <p className="tw" data-draw="cite" data-speed="7">
                可查、可审、可控：资料只读，引用可点，越界拒答，模型可换。
              </p>
            </div>

            <div className="bento">
              <article className="bcard w7" data-draw="embed">
                <h3 className="tw" data-speed="14">
                  多源只读接入
                </h3>
                <p className="desc tw" data-speed="7">
                  NAS、对象存储、数据库与上传包统一接入，不移动原始资料。
                </p>
                <div className="viz tw" data-speed="3">
                  <div className="src-row">
                    <span className="src-dot ok" />
                    <span>NAS 归档</span>
                    <span className="src-meta">只读</span>
                  </div>
                  <div className="src-row">
                    <span className="src-dot" />
                    <span>对象存储 S3</span>
                    <span className="src-meta">已连接</span>
                  </div>
                  <div className="src-row">
                    <span className="src-dot" />
                    <span>数据库</span>
                    <span className="src-meta">只读 SELECT</span>
                  </div>
                </div>
              </article>

              <article className="bcard w5" data-draw="chunk">
                <h3 className="tw" data-speed="14">
                  大文档流式处理
                </h3>
                <p className="desc tw" data-speed="7">
                  几十万页也能边解析边入库，支持断点续传与失败重试。
                </p>
                <div className="viz tw" data-speed="3">
                  <div className="page-row">
                    <span>省赛B题.pdf</span>
                    <span className="page-bar">
                      <i style={{ width: "72%" }} />
                    </span>
                    <span>72%</span>
                  </div>
                  <div className="page-row">
                    <span>财务月报.pdf</span>
                    <span className="page-bar">
                      <i style={{ width: "46%" }} />
                    </span>
                    <span>46%</span>
                  </div>
                  <div className="page-row">
                    <span>投标书.docx</span>
                    <span className="page-bar">
                      <i style={{ width: "100%" }} />
                    </span>
                    <span>READY</span>
                  </div>
                </div>
              </article>

              <article className="bcard w5" data-draw="bm25">
                <h3 className="tw" data-speed="14">
                  混合检索与重排
                </h3>
                <p className="desc tw" data-speed="7">
                  BM25 + 向量双路召回，RRF 融合后按阈值核验。
                </p>
                <div className="viz tw" data-speed="3">
                  <div className="score-row">
                    <span>BM25</span>
                    <span className="score-track">
                      <i style={{ width: "42%", background: "var(--orange)" }} />
                    </span>
                    <span className="num">0.42</span>
                  </div>
                  <div className="score-row">
                    <span>VECTOR</span>
                    <span className="score-track">
                      <i style={{ width: "61%", background: "var(--teal)" }} />
                    </span>
                    <span className="num">0.61</span>
                  </div>
                  <div className="score-row">
                    <span>RRF</span>
                    <span className="score-track">
                      <i style={{ width: "78%", background: "var(--blue)" }} />
                    </span>
                    <span className="num">0.78</span>
                  </div>
                </div>
              </article>

              <article className="bcard w7" data-draw="rerank">
                <h3 className="tw" data-speed="14">
                  逐句溯源
                </h3>
                <p className="desc tw" data-speed="7">
                  每个结论挂角标，点开定位原文页码、章节与行号。
                </p>
                <div className="viz tw" data-speed="3">
                  <div className="ans-line">
                    平均规划耗时 12 ms <span className="mini-cite">1</span>，整机功耗 1.6 W{" "}
                    <span className="mini-cite">2</span>。
                  </div>
                  <div className="viz-quote">
                    设计说明.md · p.3 · §3.2 — A* 负责静态地图，Dijkstra 负责动态障碍
                  </div>
                </div>
              </article>

              <article className="bcard w7" data-draw="verify">
                <h3 className="tw" data-speed="14">
                  审核台与权限
                </h3>
                <p className="desc tw" data-speed="7">
                  批次审批后入库，数据源分级授权，关键操作留痕。
                </p>
                <div className="viz tw" data-speed="3">
                  <div className="review-row">
                    <span>2024省赛B题</span>
                    <span className="badge ok">已通过</span>
                    <span>128 分块</span>
                  </div>
                  <div className="review-row">
                    <span>课程设计归档</span>
                    <span className="badge warn">待审核</span>
                    <span>42 分块</span>
                  </div>
                  <div className="review-row">
                    <span>财务月报</span>
                    <span className="badge">仅管理员</span>
                    <span>restricted</span>
                  </div>
                </div>
              </article>

              <article className="bcard w5" data-draw="cite">
                <h3 className="tw" data-speed="14">
                  向量模型热切换
                </h3>
                <p className="desc tw" data-speed="7">
                  新模型后台补齐向量，完成后自动生效；旧向量保留可秒切。
                </p>
                <div className="viz tw" data-speed="3">
                  <div className="page-row">
                    <span>bge-m3</span>
                    <span className="page-bar">
                      <i style={{ width: "100%" }} />
                    </span>
                    <span>100%</span>
                  </div>
                  <div className="page-row">
                    <span>embedding-v4</span>
                    <span className="page-bar">
                      <i style={{ width: "68%" }} />
                    </span>
                    <span>68%</span>
                  </div>
                  <div className="model-note">旧模型向量保留 · 切回即用</div>
                </div>
              </article>
            </div>
          </div>
        </section>

        <div className="divider" aria-hidden="true" />

        {/* 七步链路 */}
        <section id="pipeline">
          <div className="wrap">
            <div className="sec-head" data-draw="rerank">
              <div className="kicker tw" data-speed="10">
                链路 · Pipeline
              </div>
              <h2 className="tw" data-speed="22">
                七步链路，每一环都可查
              </h2>
              <p className="tw" data-speed="7">
                从接入到引用，每一步都能单独检查。
              </p>
              <div className="sec-tools" data-draw="verify">
                <button className="tbtn tw" data-speed="8" id="btn-sim" type="button">
                  ▶ 模拟运行
                </button>
                <span
                  className="tbtn tw"
                  data-speed="8"
                  id="sim-status"
                  style={{ pointerEvents: "none", color: "var(--ink-3)" }}
                >
                  IDLE
                </span>
              </div>
            </div>

            <div className="flow" id="flow">
              <button className="node" type="button" data-index="0" data-draw="ingest" style={nodeStyle("#b9a8f4")}>
                <span className="idx tw" data-speed="10">
                  01 · INGEST
                </span>
                <span className="name tw" data-speed="14">
                  文档接入
                </span>
                <span className="cn tw" data-speed="7">
                  扫描 NAS / 跳过依赖
                </span>
              </button>
              <button className="node" type="button" data-index="1" data-draw="chunk" style={nodeStyle("#5eead4")}>
                <span className="idx tw" data-speed="10">
                  02 · CHUNK
                </span>
                <span className="name tw" data-speed="14">
                  语义切片
                </span>
                <span className="cn tw" data-speed="7">
                  按章节切，保留行号
                </span>
              </button>
              <button className="node" type="button" data-index="2" data-draw="embed" style={nodeStyle("#6ee7a8")}>
                <span className="idx tw" data-speed="10">
                  03 · EMBED
                </span>
                <span className="name tw" data-speed="14">
                  双索引编码
                </span>
                <span className="cn tw" data-speed="7">
                  词法 + 向量同写入库
                </span>
              </button>
              <button className="node" type="button" data-index="3" data-draw="bm25" style={nodeStyle("#fdba74")}>
                <span className="idx tw" data-speed="10">
                  04 · BM25
                </span>
                <span className="name tw" data-speed="14">
                  关键词召回
                </span>
                <span className="cn tw" data-speed="7">
                  术语与函数名匹配
                </span>
              </button>
              <button className="node" type="button" data-index="4" data-draw="rerank" style={nodeStyle("#5aa9ff")}>
                <span className="idx tw" data-speed="10">
                  05 · RERANK
                </span>
                <span className="name tw" data-speed="14">
                  RRF 融合
                </span>
                <span className="cn tw" data-speed="7">
                  两路候选按排名融合
                </span>
              </button>
              <button className="node" type="button" data-index="5" data-draw="verify" style={nodeStyle("#f9a8d4")}>
                <span className="idx tw" data-speed="10">
                  06 · VERIFY
                </span>
                <span className="name tw" data-speed="14">
                  边界核验
                </span>
                <span className="cn tw" data-speed="7">
                  低于阈值直接拒答
                </span>
              </button>
              <button className="node" type="button" data-index="6" data-draw="cite" style={nodeStyle("#f0dc8a")}>
                <span className="idx tw" data-speed="10">
                  07 · CITE
                </span>
                <span className="name tw" data-speed="14">
                  溯源输出
                </span>
                <span className="cn tw" data-speed="7">
                  角标定位原文
                </span>
              </button>
            </div>

            <div className="progress" aria-hidden="true">
              <div className="bar" id="progress-bar" />
            </div>

            <div className="inspector" data-draw="embed">
              <div className="cell">
                <h4 className="tw" data-speed="8">
                  当前阶段
                </h4>
                <div className="insp-body" id="insp-stage" />
              </div>
              <div className="cell">
                <h4 className="tw" data-speed="8">
                  输入 → 输出
                </h4>
                <div className="insp-body" id="insp-io" />
              </div>
              <div className="cell">
                <h4 className="tw" data-speed="8">
                  关键参数
                </h4>
                <div className="insp-body" id="insp-params" />
              </div>
            </div>
          </div>
        </section>

        <div className="divider" aria-hidden="true" />

        {/* 主题 */}
        <section id="themes">
          <div className="wrap">
            <div className="sec-head" data-draw="rerank">
              <div className="kicker tw" data-speed="10">
                主题 · Themes
              </div>
              <h2 className="tw" data-speed="22">
                两套主题，各有其时
              </h2>
              <p className="tw" data-speed="7">
                夜幕适合查代码，宣纸适合读长文。
              </p>
            </div>

            <div className="theme-layout">
              <div className="theme-list">
                <button
                  className="theme-option tw active"
                  data-draw="chunk"
                  data-speed="8"
                  data-theme-option="night"
                  aria-pressed="true"
                  type="button"
                >
                  <span className="theme-name">夜幕 · 深海蓝图</span>
                  <span className="theme-desc">墨蓝底，青蓝主色</span>
                  <span className="theme-dots" aria-hidden="true">
                    <i style={{ background: "#091321" }} />
                    <i style={{ background: "#101d31" }} />
                    <i style={{ background: "#5aa9ff" }} />
                    <i style={{ background: "#ff7a5c" }} />
                  </span>
                </button>
                <button
                  className="theme-option tw"
                  data-draw="verify"
                  data-speed="8"
                  data-theme-option="paper"
                  aria-pressed="false"
                  type="button"
                >
                  <span className="theme-name">宣纸 · 冷调霜白</span>
                  <span className="theme-desc">雾白底，靛蓝主色</span>
                  <span className="theme-dots" aria-hidden="true">
                    <i style={{ background: "#f1f4f8" }} />
                    <i style={{ background: "#e8eef6" }} />
                    <i style={{ background: "#2563eb" }} />
                    <i style={{ background: "#d94f38" }} />
                  </span>
                </button>
              </div>

              <div className="theme-preview" data-draw="cite">
                <div className="preview-bar">
                  <span className="dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                  <span className="tab">theme.rs</span>
                  <span className="hint">LIVE</span>
                </div>
                <div className="theme-code">
                  <div>
                    <span className="code-k">pub const</span>{" "}
                    <span className="code-v">THEME</span> ={" "}
                    <span className="code-s">&quot;current&quot;</span>;
                  </div>
                  <div>
                    <span className="code-k">pub fn</span>{" "}
                    <span className="code-f">answer</span>(q: &amp;str) {"{"}
                  </div>
                  <div className="code-indent">
                    <span className="code-k">let</span> hits = retrieve(q,{" "}
                    <span className="code-n">5</span>);
                  </div>
                  <div className="code-indent">
                    cite(<span className="code-s">&quot;设计说明.md · p.3&quot;</span>)
                  </div>
                  <div>{"}"}</div>
                </div>
                <div className="theme-foot">
                  <span>对比度 ≥ 7:1</span>
                  <span className="live">● 实时切换</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 转化区 */}
        <section id="start" className="start">
          <div className="wrap">
            <div className="cta-card" data-draw="embed">
              <div className="cta-head">
                <div className="kicker tw" data-speed="10">
                  开始使用 · 析源 0.1
                </div>
                <h2 className="tw" data-speed="20">
                  开始使用析源
                </h2>
                <p className="tw" data-speed="7">
                  接入资料源，审核入库，然后直接提问。
                </p>
              </div>
              <div className="start-steps">
                <div className="step" data-draw="ingest">
                  <span className="step-no tw" data-speed="12">
                    01
                  </span>
                  <b className="tw" data-speed="12">
                    接入数据源
                  </b>
                  <p className="tw" data-speed="7">
                    NAS / 云盘 / 数据库 / 上传
                  </p>
                </div>
                <div className="step" data-draw="verify">
                  <span className="step-no tw" data-speed="12">
                    02
                  </span>
                  <b className="tw" data-speed="12">
                    审核入库
                  </b>
                  <p className="tw" data-speed="7">
                    批次审批、解析、向量化
                  </p>
                </div>
                <div className="step" data-draw="cite">
                  <span className="step-no tw" data-speed="12">
                    03
                  </span>
                  <b className="tw" data-speed="12">
                    带引用问答
                  </b>
                  <p className="tw" data-speed="7">
                    混合检索、逐句引用、拒答
                  </p>
                </div>
              </div>
              <div className="cta-actions">
                <a className="btn btn-light tw" data-draw="bm25" data-speed="8" href="/login">
                  进入档案馆 →
                </a>
                <a className="btn btn-ghost tw" data-draw="chunk" data-speed="8" href="/sources">
                  管理数据源
                </a>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer>
        <div className="wrap footer-grid">
          <div className="footer-brand" data-draw="ingest">
            <b className="tw" data-speed="10">
              析源
            </b>
            <span className="tw" data-speed="7">
              资料只读 · 引用可查
            </span>
          </div>
          <div className="footer-links" data-draw="chunk">
            <a className="tw" data-speed="7" href="#metrics">
              实测
            </a>
            <a className="tw" data-speed="7" href="#capabilities">
              能力
            </a>
            <a className="tw" data-speed="7" href="#themes">
              主题
            </a>
            <a className="tw" data-speed="7" href="/login">
              进入档案馆
            </a>
          </div>
          <div className="footer-copy tw" data-draw="cite" data-speed="6">
            FASTAPI · POSTGRESQL · NEXT.JS
          </div>
        </div>
      </footer>
    </div>
  );
}
