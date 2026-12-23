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

      {/* 左右两侧背景几何图形 */}
      <div className="geo-bg" aria-hidden="true">
        <span className="shape ring accent-ring g-l1" />
        <span className="shape square g-l2" />
        <span className="shape tri accent-tri g-l3" />
        <span className="shape dots g-l4" />
        <span className="shape line g-l5" />
        <span className="shape cross g-l6" />
        <span className="shape line-h g-l7" />
        <span className="shape hex accent-hex g-r1" />
        <span className="shape ring g-r2" />
        <span className="shape square accent-square g-r3" />
        <span className="shape dots g-r4" />
        <span className="shape tri g-r5" />
        <span className="shape cross g-r6" />
        <span className="shape line-h g-r7" />
      </div>

      {/* 选框层与光标层分开：线框模式下选框常驻，光标可退场 */}
      <div className="box-layer" id="box-layer" aria-hidden="true" />
      <div className="cursor-layer" id="cursor-layer" aria-hidden="true" />

      <header className="topbar">
        <a className="brand" href="/" aria-label="析源首页">
          <b>析源</b>
          <span>NAS ARCHIVE · 0.1</span>
        </a>
        <div className="top-actions">
          <nav className="top-links" aria-label="页面导航">
            <a href="#metrics">实测</a>
            <a href="#capabilities">能力</a>
            <a href="#pipeline">链路</a>
            <a href="#themes">主题</a>
          </nav>
          <button className="tbtn" id="btn-theme" type="button">
            <span>◐ 宣纸</span>
          </button>
          <a className="tbtn tbtn-primary" href="/login">
            进入档案馆 →
          </a>
        </div>
      </header>

      <main>
        {/* 首屏：左文案 + 右产品工作台 Mockup */}
        <section className="hero" id="sec-hero">
          <div className="wrap hero-grid">
            <div className="hero-copy">
              <div className="kicker eyebrow" id="build-eyebrow">
                RAG · 7-STAGE PIPELINE · ZERO-KEY · READ-ONLY NAS
              </div>
              <h1 id="build-title">每句回答，都有出处</h1>
              <p className="sub" id="build-sub">
                把散落在 NAS、对象存储与数据库里的代码、报告和赛题，收进一座可检索、可溯源的档案馆。
                <br />
                混合检索、逐句引用、越界拒答，资料只读接入。
              </p>
              <div className="cta">
                <a className="btn btn-solid" id="build-primary" href="/login">
                  进入档案馆 →
                </a>
                <a className="btn btn-line" id="build-secondary" href="#metrics">
                  查看实测 ↓
                </a>
              </div>
            </div>

            <figure className="preview" id="build-window">
              <div className="preview-bar">
                <span className="dots" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                <span className="tab">析源工作台 / 2024省赛B题</span>
                <span className="mock-tools">
                  <button
                    className="icon-btn"
                    id="btn-replay"
                    type="button"
                    title="重播构建"
                    aria-label="重播构建"
                  >
                    ↻
                  </button>
                  <button
                    className="icon-btn"
                    id="btn-wire"
                    type="button"
                    title="图纸线框"
                    aria-label="图纸线框"
                    aria-pressed="false"
                  >
                    ⊞
                  </button>
                </span>
                <span className="hint" id="preview-hint">
                  RAG CHECK · 3 SOURCES
                </span>
              </div>

              <div className="mock-body">
                <aside className="mock-side" aria-label="数据源与检索状态">
                  <div className="side-label">数据源</div>
                  <div className="side-item active">
                    NAS 归档 <span>只读</span>
                  </div>
                  <div className="side-item">
                    2024省赛B题 <span>6 文件</span>
                  </div>
                  <div className="side-item">技术报告_终版.md</div>
                  <div className="side-item">detect.py</div>
                  <div className="side-label" style={{ marginTop: 14 }}>
                    检索
                  </div>
                  <div className="side-chip">BM25 + RRF</div>
                  <div className="side-chip">3 anchors</div>
                </aside>

                <div className="mock-main">
                  <div className="pane-head">
                    <h3>待核查初稿 · DRAFT</h3>
                    <span className="pane-tag">引用已锁定</span>
                  </div>
                  <div className="draft" id="preview-draft">
                    本方案采用 <em>A* 与 Dijkstra 混合寻路</em>，平均规划耗时 12 ms
                    <span className="cite" data-cite="1" role="button" tabIndex={0}>
                      1
                    </span>
                    。整套设备功耗低至 0.8 W
                    <span className="cite" data-cite="2" role="button" tabIndex={0}>
                      2
                    </span>
                    ，并在树莓派上使用 TensorFlow Lite 完成部署
                    <span className="cite" data-cite="3" role="button" tabIndex={0}>
                      3
                    </span>
                    。
                  </div>
                  <div className="checklist" id="preview-checks">
                    <div className="check">
                      <span className="verdict v-ok">✓ 支持</span>
                      <span>算法与耗时 — 设计说明 §3.2</span>
                    </div>
                    <div className="check">
                      <span className="verdict v-warn">! 夸大</span>
                      <span>功耗 0.8 W — 实测均值 1.6 W</span>
                    </div>
                    <div className="check">
                      <span className="verdict v-bad">× 冲突</span>
                      <span>部署方式 — 源码使用 ONNX Runtime</span>
                    </div>
                  </div>

                  <div className="pane-head" style={{ marginTop: 16 }}>
                    <h3>证据卡 · SOURCES</h3>
                    <span className="pane-tag">可点击联动</span>
                  </div>
                  <div id="preview-evidence">
                    <article className="evidence" data-evidence="1">
                      <div className="meta">
                        <span>设计说明.md · p.3 · §3.2</span>
                        <span className="score">score 0.94</span>
                      </div>
                      <p>
                        混合寻路：
                        <mark>A* 负责静态地图，Dijkstra 负责动态障碍</mark>
                        ，单帧规划平均 12 ms。
                      </p>
                    </article>
                    <article className="evidence" data-evidence="2">
                      <div className="meta">
                        <span>技术报告_终版.md · p.12 · 表 4</span>
                        <span className="score">score 0.88</span>
                      </div>
                      <p>
                        整机实测：
                        <mark>平均功耗 1.6 W，峰值 2.3 W</mark>
                        ，与初稿的 0.8 W 不符。
                      </p>
                    </article>
                    <article className="evidence" data-evidence="3">
                      <div className="meta">
                        <span>detect.py · L45-L72</span>
                        <span className="score">score 0.81</span>
                      </div>
                      <p>
                        推理入口为 <mark>load_model(&quot;yolov8n.onnx&quot;)</mark>
                        ，并非 TensorFlow Lite。
                      </p>
                    </article>
                  </div>
                </div>
              </div>

              <div className="preview-foot">
                <span id="preview-status">
                  BM25 + RRF · 3 anchors locked · 14 ms · 0 hallucination
                </span>
                <span className="live">● ARCHIVE ONLINE</span>
              </div>
            </figure>
          </div>
        </section>

        <div className="divider" aria-hidden="true" />

        {/* 实测数据：2×2 大数字卡片 */}
        <section id="metrics">
          <div className="wrap">
            <div className="sec-head">
              <div className="kicker tw" data-speed="10">
                Measured · 实测口径
              </div>
              <h2 className="tw" data-speed="22">
                实测，而非宣称
              </h2>
              <p className="tw" data-speed="7">
                同一批问题、同一套资料，混合检索与纯关键词的正面对照；示例口径可在真实评测集上复测。
              </p>
            </div>

            <div className="mode-switch reveal-box" role="tablist" aria-label="检索模式">
              <button
                className="mode-btn tw"
                data-speed="9"
                type="button"
                data-metric-mode="hybrid"
                aria-pressed="true"
              >
                混合检索 RRF
              </button>
              <button
                className="mode-btn tw"
                data-speed="9"
                type="button"
                data-metric-mode="keyword"
                aria-pressed="false"
              >
                纯关键词 BM25
              </button>
            </div>

            <div className="metrics-grid reveal-box" id="metrics-grid">
              <div className="metric">
                <div className="no tw" data-speed="10">
                  01 · 检索耗时
                </div>
                <div className="val tw" data-speed="18" data-val="latency">
                  14<small>ms</small>
                </div>
                <div className="lbl tw" data-speed="8">
                  从提问到返回候选
                </div>
                <div className="track">
                  <div className="fill" data-fill="latency" />
                </div>
              </div>
              <div className="metric">
                <div className="no tw" data-speed="10">
                  02 · HIT@3 召回率
                </div>
                <div className="val tw" data-speed="18" data-val="hit">
                  91.7<small>%</small>
                </div>
                <div className="lbl tw" data-speed="8">
                  前三名里是否含正确片段
                </div>
                <div className="track">
                  <div className="fill" data-fill="hit" />
                </div>
              </div>
              <div className="metric">
                <div className="no tw" data-speed="10">
                  03 · 引用准确率
                </div>
                <div className="val tw" data-speed="18" data-val="cite">
                  96.0<small>%</small>
                </div>
                <div className="lbl tw" data-speed="8">
                  角标指向的原文是否真支撑结论
                </div>
                <div className="track">
                  <div className="fill" data-fill="cite" />
                </div>
              </div>
              <div className="metric">
                <div className="no tw" data-speed="10">
                  04 · 越界拒答率
                </div>
                <div className="val tw" data-speed="18" data-val="refuse">
                  100<small>%</small>
                </div>
                <div className="lbl tw" data-speed="8">
                  资料不足时是否明确说找不到
                </div>
                <div className="track">
                  <div className="fill" data-fill="refuse" />
                </div>
              </div>
            </div>

            <p className="metric-note tw" data-speed="6">
              τ = 0.35 · RRF k = 60 · 样本：近 30 天 240 次提问
            </p>
          </div>
        </section>

        <div className="divider" aria-hidden="true" />

        {/* 能力：两列不规则卡片 + 线框小样 */}
        <section id="capabilities">
          <div className="wrap">
            <div className="sec-head sec-head-split">
              <div>
                <div className="kicker tw" data-speed="10">
                  Capabilities · 不是黑箱
                </div>
                <h2 className="tw" data-speed="22">
                  好用，藏在细节里
                </h2>
              </div>
              <p className="tw" data-speed="7">
                从多源接入到逐句溯源，每一项能力都围绕“可查、可审、可控”打磨：资料只读、引用可点、越界拒答、模型可换。
              </p>
            </div>

            <div className="bento reveal-box">
              <article className="bcard w7">
                <h3 className="tw" data-speed="14">
                  多源只读接入
                </h3>
                <p className="desc tw" data-speed="7">
                  NAS、对象存储、数据库与网页投递包走同一套适配器；凭据加密保存，目录只读，不移动原始资料。
                </p>
                <div className="viz tw" data-speed="3">
                  <div className="src-row">
                    <span className="src-dot ok" />
                    <span>NAS 归档</span>
                    <span className="src-meta">只读 · 32,161 文件</span>
                  </div>
                  <div className="src-row">
                    <span className="src-dot" />
                    <span>对象存储 S3</span>
                    <span className="src-meta">只读 · 已连接</span>
                  </div>
                  <div className="src-row">
                    <span className="src-dot" />
                    <span>数据库 MySQL</span>
                    <span className="src-meta">只读 SELECT</span>
                  </div>
                  <div className="src-row">
                    <span className="src-dot" />
                    <span>上传投递包</span>
                    <span className="src-meta">分片上传 · 断点续传</span>
                  </div>
                </div>
              </article>

              <article className="bcard w5">
                <h3 className="tw" data-speed="14">
                  大文档流式处理
                </h3>
                <p className="desc tw" data-speed="7">
                  几十万页投标书、财务报告也能边解析边入库：页级进度、断点续传、失败重试，任务可让出队列不饿死其他文件。
                </p>
                <div className="viz tw" data-speed="3">
                  <div className="page-row">
                    <span>2024省赛B题.pdf</span>
                    <span className="page-bar">
                      <i style={{ width: "72%" }} />
                    </span>
                    <span>1,248 页</span>
                  </div>
                  <div className="page-row">
                    <span>财务月报_Q3.pdf</span>
                    <span className="page-bar">
                      <i style={{ width: "46%" }} />
                    </span>
                    <span>3,860 页</span>
                  </div>
                  <div className="page-row">
                    <span>投标书_终版.docx</span>
                    <span className="page-bar">
                      <i style={{ width: "100%" }} />
                    </span>
                    <span>READY</span>
                  </div>
                </div>
              </article>

              <article className="bcard w5">
                <h3 className="tw" data-speed="14">
                  混合检索与重排
                </h3>
                <p className="desc tw" data-speed="7">
                  BM25 关键词 + 向量语义双路召回，RRF 融合后按阈值核验；精确函数名和模糊描述都能命中。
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
                  <div style={{ marginTop: 12, color: "var(--ink-3)", fontSize: 10.5 }}>
                    TOP-1 · 技术报告_终版.md · p.12
                  </div>
                </div>
              </article>

              <article className="bcard w7">
                <h3 className="tw" data-speed="14">
                  逐句溯源
                </h3>
                <p className="desc tw" data-speed="7">
                  每个结论挂 [n] 角标，点开直接定位原文页码、章节与行号；回答和引用一起保存，方便复核。
                </p>
                <div className="viz tw" data-speed="3">
                  <div className="ans-line">
                    平均规划耗时 12 ms <span className="mini-cite">1</span>，整机实测功耗 1.6 W{" "}
                    <span className="mini-cite">2</span>。
                  </div>
                  <div className="ans-line dim">
                    推理入口为 load_model(&quot;yolov8n.onnx&quot;){" "}
                    <span className="mini-cite">3</span>。
                  </div>
                  <div className="viz-quote">
                    设计说明.md · p.3 · §3.2 — A* 负责静态地图，Dijkstra 负责动态障碍
                  </div>
                </div>
              </article>

              <article className="bcard w7">
                <h3 className="tw" data-speed="14">
                  审核台与权限
                </h3>
                <p className="desc tw" data-speed="7">
                  数据源按 public / restricted 分级，审批通过才入库；批次、文件、用户权限和工具调用都有审计记录。
                </p>
                <div className="viz tw" data-speed="3">
                  <div className="review-row">
                    <span>2024省赛B题</span>
                    <span className="badge ok">已通过</span>
                    <span>6 文件 · 128 分块</span>
                  </div>
                  <div className="review-row">
                    <span>课程设计归档</span>
                    <span className="badge warn">待审核</span>
                    <span>12 文件 · 42 分块</span>
                  </div>
                  <div className="review-row">
                    <span>财务月报</span>
                    <span className="badge">仅管理员</span>
                    <span>restricted</span>
                  </div>
                </div>
              </article>

              <article className="bcard w5">
                <h3 className="tw" data-speed="14">
                  向量模型热切换
                </h3>
                <p className="desc tw" data-speed="7">
                  模型档案按 provider:model:dim 隔离；切到新模型时后台自动补齐向量，完成后自动生效，旧模型向量保留可秒切。
                </p>
                <div className="viz tw" data-speed="3">
                  <div className="page-row">
                    <span>bge-m3 · 1024</span>
                    <span className="page-bar">
                      <i style={{ width: "100%" }} />
                    </span>
                    <span>100%</span>
                  </div>
                  <div className="page-row">
                    <span>text-embedding-v4</span>
                    <span className="page-bar">
                      <i style={{ width: "68%" }} />
                    </span>
                    <span>68% 补齐中</span>
                  </div>
                  <div className="model-note">旧模型向量保留 · 切回即用</div>
                </div>
              </article>
            </div>
          </div>
        </section>

        <div className="divider" aria-hidden="true" />

        {/* 七步链路：保留可交互检查器 */}
        <section id="pipeline">
          <div className="wrap">
            <div className="sec-head">
              <div className="kicker tw" data-speed="10">
                Pipeline · 七步链路
              </div>
              <h2 className="tw" data-speed="22">
                从一份压缩包，到一句有出处的回答
              </h2>
              <p className="tw" data-speed="7">
                扫描、审核、切片、编码、召回、融合、核验——每一环都能单独检查，也能整体重放。
              </p>
              <div className="sec-tools">
                <button className="tbtn tw" data-speed="8" id="btn-sim" type="button">
                  ▶ 模拟跑一遍全链路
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

            <div className="flow reveal-box" id="flow">
              <button className="node" type="button" data-index="0" style={nodeStyle("#b9a8f4")}>
                <span className="idx tw" data-speed="10">
                  01 · INGEST
                </span>
                <span className="name tw" data-speed="14">
                  文档接入
                </span>
                <span className="cn tw" data-speed="7">
                  扫描 NAS / 收投递包，跳过依赖目录
                </span>
              </button>
              <button className="node" type="button" data-index="1" style={nodeStyle("#5eead4")}>
                <span className="idx tw" data-speed="10">
                  02 · CHUNK
                </span>
                <span className="name tw" data-speed="14">
                  语义切片
                </span>
                <span className="cn tw" data-speed="7">
                  按函数与章节切，保留行号页码
                </span>
              </button>
              <button className="node" type="button" data-index="2" style={nodeStyle("#6ee7a8")}>
                <span className="idx tw" data-speed="10">
                  03 · EMBED
                </span>
                <span className="name tw" data-speed="14">
                  双索引编码
                </span>
                <span className="cn tw" data-speed="7">
                  词法三元组 + 语义向量同写入库
                </span>
              </button>
              <button className="node" type="button" data-index="3" style={nodeStyle("#fdba74")}>
                <span className="idx tw" data-speed="10">
                  04 · BM25
                </span>
                <span className="name tw" data-speed="14">
                  关键词召回
                </span>
                <span className="cn tw" data-speed="7">
                  词覆盖率打分，专治函数名与术语
                </span>
              </button>
              <button className="node" type="button" data-index="4" style={nodeStyle("#5aa9ff")}>
                <span className="idx tw" data-speed="10">
                  05 · RERANK
                </span>
                <span className="name tw" data-speed="14">
                  RRF 融合
                </span>
                <span className="cn tw" data-speed="7">
                  k=60，语义 0.55 + 词法 0.45
                </span>
              </button>
              <button className="node" type="button" data-index="5" style={nodeStyle("#f9a8d4")}>
                <span className="idx tw" data-speed="10">
                  06 · VERIFY
                </span>
                <span className="name tw" data-speed="14">
                  边界核验
                </span>
                <span className="cn tw" data-speed="7">
                  最低分阈值 0.35，越界直接拒答
                </span>
              </button>
              <button className="node" type="button" data-index="6" style={nodeStyle("#f0dc8a")}>
                <span className="idx tw" data-speed="10">
                  07 · CITE
                </span>
                <span className="name tw" data-speed="14">
                  溯源输出
                </span>
                <span className="cn tw" data-speed="7">
                  每个结论挂角标，点开看原文
                </span>
              </button>
            </div>

            <div className="progress" aria-hidden="true">
              <div className="bar" id="progress-bar" />
            </div>

            <div className="inspector reveal-box">
              <div className="cell">
                <h4 className="tw" data-speed="8">
                  当前阶段
                </h4>
                <div className="insp-body" id="insp-stage" />
              </div>
              <div className="cell">
                <h4 className="tw" data-speed="8">
                  Input → Output
                </h4>
                <div className="insp-body" id="insp-io" />
              </div>
              <div className="cell">
                <h4 className="tw" data-speed="8">
                  关键参数与防幻觉
                </h4>
                <div className="insp-body" id="insp-params" />
              </div>
            </div>
          </div>
        </section>

        <div className="divider" aria-hidden="true" />

        {/* 主题展示：左列表 + 右实时预览 */}
        <section id="themes">
          <div className="wrap">
            <div className="sec-head">
              <div className="kicker tw" data-speed="10">
                Themes · 两套主题
              </div>
              <h2 className="tw" data-speed="22">
                两套主题，各有其时
              </h2>
              <p className="tw" data-speed="7">
                夜幕是深海蓝图，适合夜里查代码；宣纸是冷调霜白，适合白天写报告。同一套信息层次，切换不改变阅读节奏。
              </p>
            </div>

            <div className="theme-layout reveal-box">
              <div className="theme-list">
                <button
                  className="theme-option tw active"
                  data-speed="8"
                  data-theme-option="night"
                  aria-pressed="true"
                  type="button"
                >
                  <span className="theme-name">夜幕 · 深海蓝图</span>
                  <span className="theme-desc">墨蓝底 + 青蓝主色，默认深色，沉静耐看</span>
                  <span className="theme-dots" aria-hidden="true">
                    <i style={{ background: "#091321" }} />
                    <i style={{ background: "#101d31" }} />
                    <i style={{ background: "#5aa9ff" }} />
                    <i style={{ background: "#ff7a5c" }} />
                  </span>
                </button>
                <button
                  className="theme-option tw"
                  data-speed="8"
                  data-theme-option="paper"
                  aria-pressed="false"
                  type="button"
                >
                  <span className="theme-name">宣纸 · 冷调霜白</span>
                  <span className="theme-desc">雾白底 + 靛蓝主色，冷调纸感，适合长文阅读</span>
                  <span className="theme-dots" aria-hidden="true">
                    <i style={{ background: "#f1f4f8" }} />
                    <i style={{ background: "#e8eef6" }} />
                    <i style={{ background: "#2563eb" }} />
                    <i style={{ background: "#d94f38" }} />
                  </span>
                </button>
              </div>

              <div className="theme-preview">
                <div className="preview-bar">
                  <span className="dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                  <span className="tab">theme.rs · 当前主题</span>
                  <span className="hint">LIVE PREVIEW</span>
                </div>
                <div className="theme-code">
                  <div>
                    <span className="code-k">pub const</span>{" "}
                    <span className="code-v">THEME</span>: &amp;str ={" "}
                    <span className="code-s">&quot;current&quot;</span>;
                  </div>
                  <div>
                    <span className="code-k">pub fn</span>{" "}
                    <span className="code-f">answer</span>(q: &amp;str) -&gt; Answer {"{"}
                  </div>
                  <div className="code-indent">
                    <span className="code-k">let</span> hits = retrieve(q,{" "}
                    <span className="code-n">5</span>);
                  </div>
                  <div className="code-indent">
                    <span className="code-k">verify</span>(&amp;hits,{" "}
                    <span className="code-n">0.35</span>)?;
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

        {/* 最终转化区 */}
        <section id="start" className="start">
          <div className="wrap">
            <div className="cta-card reveal-box">
              <div className="cta-head">
                <div className="kicker tw" data-speed="10">
                  Start · 析源 0.1
                </div>
                <h2 className="tw" data-speed="20">
                  开始使用析源
                </h2>
                <p className="tw" data-speed="7">
                  接入现有资料源，审核入库，然后直接提问。无需搬动原始文件，引用随时可查。
                </p>
              </div>
              <div className="start-steps">
                <div className="step">
                  <span className="step-no tw" data-speed="12">
                    01
                  </span>
                  <b className="tw" data-speed="12">
                    接入数据源
                  </b>
                  <p className="tw" data-speed="7">
                    NAS / 对象存储 / 数据库 / 上传，只读接入
                  </p>
                </div>
                <div className="step">
                  <span className="step-no tw" data-speed="12">
                    02
                  </span>
                  <b className="tw" data-speed="12">
                    审核并入库
                  </b>
                  <p className="tw" data-speed="7">
                    批次审批、权限分级、流式解析与向量化
                  </p>
                </div>
                <div className="step">
                  <span className="step-no tw" data-speed="12">
                    03
                  </span>
                  <b className="tw" data-speed="12">
                    带引用问答
                  </b>
                  <p className="tw" data-speed="7">
                    混合检索、逐句引用、越界拒答
                  </p>
                </div>
              </div>
              <div className="cta-actions">
                <a className="btn btn-light tw" data-speed="8" href="/login">
                  进入档案馆 →
                </a>
                <a className="btn btn-ghost tw" data-speed="8" href="/sources">
                  管理数据源
                </a>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer>
        <div className="wrap reveal-box footer-grid">
          <div className="footer-brand">
            <b className="tw" data-speed="10">
              析源
            </b>
            <span className="tw" data-speed="7">
              把散落的资料，变成有出处的回答。
            </span>
          </div>
          <div className="footer-links">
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
          <div className="footer-copy tw" data-speed="6">
            FASTAPI · POSTGRESQL · NEXT.JS · ZERO-KEY
          </div>
        </div>
      </footer>
    </div>
  );
}
