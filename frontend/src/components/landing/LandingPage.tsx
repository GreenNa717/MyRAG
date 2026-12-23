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

      {/* 左右两侧背景几何图形：圆环、方框、三角、六边形、点阵与十字线 */}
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
          <nav className="top-links" aria-label="页面锚点">
            <a href="#pipeline">全链路</a>
            <a href="#metrics">实测</a>
            <a href="#capabilities">能力</a>
          </nav>
          <button className="tbtn" id="btn-replay" type="button">
            ↻ 重播构建
          </button>
          <button className="tbtn" id="btn-wire" type="button" aria-pressed="false">
            ⊞ 图纸线框
          </button>
          <button className="tbtn" id="btn-theme" type="button">
            <span>◐ 宣纸</span>
          </button>
        </div>
      </header>

      <main>
        {/* 首屏：标题由 Rerank 敲、按钮由 Verify / Cite 敲、预览窗由 Embed 框 */}
        <section className="hero" id="sec-hero">
          <div className="wrap">
            <div className="kicker eyebrow" id="build-eyebrow">
              RAG · 7-Stage Pipeline · Zero-Key · Read-only NAS
            </div>
            <h1 id="build-title">每句回答，都有出处</h1>
            <p className="sub" id="build-sub">
              把散落在 NAS 里的代码、报告与赛题收进一座可检索的档案馆。
              <br />
              提问时只依据真实资料作答，句末标出原文位置与行号。
            </p>
            <div className="cta">
              <a className="btn btn-solid" id="build-primary" href="/login">
                进入档案馆 →
              </a>
              <a className="btn btn-line" id="build-secondary" href="#pipeline">
                看看怎么运转
              </a>
            </div>

            <figure className="preview" id="build-window">
              <div className="preview-bar">
                <span className="dots" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                <span className="tab">2024省赛B题_图像识别 / 设计说明.md</span>
                <span className="hint" id="preview-hint">
                  RAG CHECK · 3 SOURCES
                </span>
              </div>
              <div className="preview-body">
                <div className="pane">
                  <h3>待核查初稿 · DRAFT</h3>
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
                </div>
                <div className="pane">
                  <h3>证据卡 · SOURCES</h3>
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

        <section id="metrics">
          <div className="wrap">
            <div className="sec-head">
              <div className="kicker tw" data-speed="10">
                Measured · 实测口径
              </div>
              <h2 className="tw" data-speed="22">
                不是感觉准，是量出来的
              </h2>
              <p className="tw" data-speed="7">
                同一批问题、同一套资料，混合检索与纯关键词的正面对照（示例数据）。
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

        <section id="capabilities">
          <div className="wrap">
            <div className="sec-head">
              <div className="kicker tw" data-speed="10">
                Capabilities · 不是黑箱
              </div>
              <h2 className="tw" data-speed="22">
                看得见的检索，说得清的拒答
              </h2>
              <p className="tw" data-speed="7">
                四块小样展示了真实链路里的关键判断：分数怎么来、什么时候认输、初稿怎么被证据改写。
              </p>
            </div>

            <div className="bento reveal-box">
              <article className="bcard b8">
                <h3 className="tw" data-speed="14">
                  三路得分，一条融合曲线
                </h3>
                <p className="desc tw" data-speed="7">
                  关键词、向量、RRF 融合的分数并排展示；哪一路把片段顶上来，一眼就能看出来。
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
                  <div style={{ marginTop: 12, color: "var(--ink-3)", fontSize: 9.5 }}>
                    TOP-1 · 技术报告_终版.md · p.12
                  </div>
                </div>
              </article>

              <article className="bcard b4">
                <h3 className="tw" data-speed="14">
                  够不着，就直说
                </h3>
                <p className="desc tw" data-speed="7">
                  最高分低于阈值时显式拒答，不拿不相干的资料凑答案。
                </p>
                <div className="viz tw" data-speed="4">
                  <div className="term-line">
                    <span className="p">&gt;</span>
                    <span>有没有 FPGA 板级功耗测试？</span>
                  </div>
                  <div className="term-line">
                    <span>max_score</span>
                    <span>= 0.21</span>
                  </div>
                  <div className="term-line">
                    <span>τ</span>
                    <span>= 0.35</span>
                  </div>
                  <div className="term-line" style={{ marginTop: 8 }}>
                    <span className="x">×</span>
                    <span>未找到足够依据，拒绝编造。</span>
                  </div>
                </div>
              </article>

              <article className="bcard b6">
                <h3 className="tw" data-speed="14">
                  初稿与证据并排修订
                </h3>
                <p className="desc tw" data-speed="7">
                  每条结论都能落到原文，改稿有据可依。
                </p>
                <div className="viz tw" data-speed="4">
                  <div className="diff-line minus">
                    <span className="sign">-</span>
                    <span>功耗低至 0.8 W</span>
                  </div>
                  <div className="diff-line plus">
                    <span className="sign">+</span>
                    <span>实测 1.6 W（技术报告 p.12）</span>
                  </div>
                  <div className="diff-line minus">
                    <span className="sign">-</span>
                    <span>TensorFlow Lite 部署</span>
                  </div>
                  <div className="diff-line plus">
                    <span className="sign">+</span>
                    <span>ONNX Runtime（detect.py L45）</span>
                  </div>
                </div>
              </article>

              <article className="bcard b6">
                <h3 className="tw" data-speed="14">
                  夜幕与宣纸，同一套骨架
                </h3>
                <p className="desc tw" data-speed="7">
                  白天写报告，夜里查代码；主题切换不影响信息层次。
                </p>
                <div className="viz tw" data-speed="4">
                  <div className="swatches">
                    <div className="swatch">
                      <div className="chip" style={{ background: "#091321" }} />
                      <div className="cap">#091321 · NIGHT</div>
                    </div>
                    <div className="swatch">
                      <div
                        className="chip"
                        style={{ background: "#f1f4f8", borderBottom: "1px solid var(--line)" }}
                      />
                      <div className="cap">#f1f4f8 · PAPER</div>
                    </div>
                  </div>
                  <div
                    style={{
                      marginTop: 12,
                      fontFamily: "var(--serif)",
                      fontSize: 13,
                      color: "var(--ink)",
                    }}
                  >
                    衬线标题 · 等宽角标 · 低饱和点缀
                  </div>
                </div>
              </article>
            </div>
          </div>
        </section>
      </main>

      <footer>
        <div className="wrap reveal-box">
          <span className="tw" data-speed="7">
            析源 · 竞赛团队 NAS 智能档案馆
          </span>
          <span className="mid tw" data-speed="7">
            资料只读 · 引用可查 · 拒答有据
          </span>
          <span className="tw" data-speed="7">
            FASTAPI · POSTGRESQL · NEXT.JS · ZERO-KEY
          </span>
        </div>
      </footer>
    </div>
  );
}
