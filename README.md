# MyRAG · 通用 RAG 知识库

面向个人、科研与企业的通用 RAG 知识库系统：把散落在本地目录、NAS、云服务器、U 盘、对象存储或数据库里的文档、报告与源码统一接入、自动去重、解析入库，再用带引用的问答、专题规划与对比分析把资料变成可核对的答案。多源接入、混合检索、引用溯源、版本回退与断点续跑是核心能力。

- **存**：网页投递（支持大文件分片、zip 解包）或扫描任意数据源，自动识别归属、判重、配对。默认**直通入库**（自动去重、归入或创建集合并入队索引），也可全局开启 `INGEST_REQUIRE_REVIEW=true` 或按数据源覆写为「人工审核后入库」。
- **管**：在集合详情查看文件履历、历史原文和当前检索版本。新版索引失败时，上一份已就绪版本仍可检索。集合可一键归档锁定，停用账号后保留历史署名。
- **查**：默认「总结归纳 + 强引用核对（`grounded`）」，可前端/接口按次切换「严格逐字引用（`strict_quote`）」。可在同一会话中接着问，也可指定上一轮的引用，如“解释一下引用 [2]”。点击角标查看高亮的文档原句或源码行。资料不足时直接拒答并留空引用列表。
- **溯源**：在文档与源码之间双向跳转，定位到章节、页码、函数和行号。扫描件识别默认关闭，支持 PDF 扫描页、Office 嵌图与多帧 TIFF/GIF 抽样；纯白扫描页记为空白。启用方式和旧库升级见[部署手册](docs/deploy.md#52-ocr版本和源码互指)。
- **专题规划**：输入研究课题、工程需求或业务目标（或上传文档），生成可勾选、可导出的《专题规划 / 调研清单》。参考集合、可复用资料/源码和风险提示均附原文；缺少依据时只给需求建议。
- **对比分析**：手选 2 到 3 个集合并排核对方案与思路、实现细节、实验与结果、局限与风险差异。可只看差异，点文件名核对原句。

技术栈：FastAPI + PostgreSQL（pgvector 默认，缺失时自动回退）+ Next.js 16 / React 19 / Tailwind 4。默认 `AI_PROVIDER=mock`，不配 Key 也能跑通全链路；embed / chat / rerank 三套模型可独立配置。

真实模型链路：对话可接 DeepSeek 官方 `deepseek-flash`（流式），向量与重排可接 Qwen3（如本机 `Qwen3-Embedding-0.6B` + `Qwen3-Reranker-0.6B`，由 `scripts/serve_qwen.py` 提供本地 CUDA 接口）或百炼 API。模型均通过 `.env` 的 `AI_CHAT_*`、`AI_EMBED_*`、`AI_RERANK_*` 切换，调用统一集中在 `backend/app/core/ai_client.py`。示例配置见 [.env.example](.env.example) 和[部署手册](docs/deploy.md#54-真实模型与-pgvector-检索)。

---

## 目录结构

```
├── backend/            # FastAPI 后端
│   ├── app/api/        # 路由：auth/users/projects/files/reviews/scanner/dashboard/chat/compare/strategy
│   ├── app/core/       # 配置、数据库、鉴权、AI 客户端（供应商注册表）
│   ├── app/models/     # SQLAlchemy ORM
│   └── app/services/   # 业务：classify/scanner/review/ingest/parsers/code_splitter/retrieval/strategy
├── frontend/           # Next.js 前端（单文件首页 + 应用各页面 + 对比分析 + 专题规划 + 成员管理）
│   └── src/{app,components,lib}
├── db/                 # schema.sql 与 migrations（pgvector、中文二字词、通用知识库增量迁移）
├── mock_nas/           # 本地演示用示例资料目录（历史演示样本，保持原样）
├── docs/deploy.md      # 部署与运维手册
├── docker-compose.yml  # db + backend + worker + frontend 一键编排
└── nas.md              # 早期产品需求与工程规范（历史归档，核心约束仍可参考）
```

---

## 快速启动（Windows 本机）

```powershell
# 1. 数据库（项目内独立集群，端口 5433）
pg_ctl -D .local/pgdata -o "-p 5433" -l .local/pg.log start
psql -h 127.0.0.1 -p 5433 -U postgres -d myrag -f db/schema.sql              # 仅首次建库
psql -h 127.0.0.1 -p 5433 -U postgres -d myrag -f db/migrations/007_general_rag_defaults.sql  # 旧库升级（幂等）

# 2. 后端（8000）。INDEX_WORKER_ENABLED=false 时由独立 worker 消费队列
cd backend
$env:INDEX_WORKER_ENABLED = 'false'
.\.venv\Scripts\uvicorn.exe app.main:app --host 127.0.0.1 --port 8000
# 另开终端启动独立 worker（每 5 秒扫描一次待处理任务）
.\.venv\Scripts\python.exe -m app.worker

# 3. 前端（3000）
cd frontend
npm install      # 仅首次
$env:NEXT_PUBLIC_API_BASE = 'http://127.0.0.1:8000'
npm run build
npm start
```

浏览器打开 <http://localhost:3000>，默认管理员 `admin / admin123`（首次启动自动创建，登录后请改密码）。默认配置只用于本机演示；对局域网开放前，请替换 `BOOTSTRAP_ADMIN_PASSWORD`、`JWT_SECRET`、`APP_SECRET_KEY`（详见部署手册的安全提醒），并确认资料来源可被对应成员读取。

服务器部署、NAS 只读挂载、备份与 pgvector 升级见 [docs/deploy.md](docs/deploy.md)。

---

## 旧库平滑升级（通用 RAG 改造）

只需执行一次幂等增量迁移，**无需重跑向量化、无需清库、不触碰原始数据源文件**：

```powershell
psql -h 127.0.0.1 -p 5433 -U postgres -d myrag -v ON_ERROR_STOP=1 -f db/migrations/007_general_rag_defaults.sql
```

迁移仅新增可空列：

- `data_sources.require_review`：`NULL` 继承全局默认、`TRUE` 人工审核、`FALSE` 直通入库；
- `chat_messages.answer_mode`：记录单条回复使用的问答模式，旧消息为空兼容读取。

已有集合、文档、分块、`chunk_embeddings` 与 `chunk_vectors_<dim>` 物理向量完全保留；旧枚举值（如 `graduated`、`rule`、`strategy`、`projects.competition/year/track`）在接口与界面映射为中性含义「停用、规范/说明、专题规划、分类/年份/专题」。

### 入库审核策略

- 全局默认：`.env` 中 `INGEST_REQUIRE_REVIEW=false`（直通入库）。
- 数据源覆写：在「数据源」页或 `POST/PATCH /api/sources` 的 `require_review` 字段设置 `null | true | false`。
- 直通入库：上传或扫描完成后自动去重、归入/创建集合并入队索引，同时保留 `UploadBatch` 与 `status='approved'` 的 `ReviewTask` 审计记录；上传支持传入 `project_id`（挂入已有集合）或 `project_name`（新建/复用同名可写集合）。
- 人工审核：数据源开启后，批次进入「入库审核」台，由管理员批准或退回。

### 问答双模式

- 默认 `grounded`（总结归纳 + 强引用核对）：允许基于本轮召回资料总结、归纳、对比，每条结论附 `[编号]` 角标；校验器会核对数值/单位/方向/变化关系必须能在被引用证据正文中找到支撑，过滤无依据或张冠李戴的结论。
- 可选 `strict_quote`（严格逐字引用）：保持逐字严格核对，禁止改写与归纳。
- 配置：`.env` 中 `CHAT_DEFAULT_ANSWER_MODE=grounded|strict_quote`；单次请求在 `POST /api/chat/stream` 传入 `answer_mode`，SSE `done` 事件与消息记录都会回传实际模式。前端对话页顶部可即点即切。

---

## 页面地图

| 页面 | 路径 | 谁能看 | 作用 |
| :--- | :--- | :--- | :--- |
| 首页 | `/` | 所有人 | 产品介绍、七步链路、指标演示 |
| 对话 | `/chat` | 登录用户 | 中文混合检索、多轮追问、归纳引用/严格逐字切换、原文定位与高亮 |
| 知识库 | `/archive` | 登录用户 | 集合卡片筛选、投递资料（加入/新建集合）、集合详情、归档锁定 |
| 数据源 | `/sources` | 全员可读，管理员可编辑 | 本地目录 / S3 / 外部数据库 / 网页投递；入库审核策略、测试、扫描、ACL |
| 对比分析 | `/compare` | 登录用户 | 并排核对 2 到 3 个集合的设计、实现、实验与风险原文 |
| 专题规划 | `/strategy` | 登录用户 | 按课题/需求查找参考资料，勾选并导出调研清单与出处 |
| 仪表盘 | `/dashboard` | 登录用户 | 资产、入库审核、索引健康、问答量与无引用率 |
| 入库审核 | `/review` | 管理员 | 人工审核批次的批准入库 / 退回 / 扫描数据源；保留直通入库审计记录 |
| 成员管理 | `/members` | 管理员 | 建号、改角色、停用/恢复账号、重置密码 |

主要接口（保持向后兼容）：`POST /api/auth/login`、`POST /api/files/upload`（及分片上传 `init/chunk/complete`，支持可选 `project_id`/`project_name`）、`POST /api/reviews/{id}/approve`、`GET/POST/PATCH /api/sources`（支持 `require_review`）、`POST /api/sources/{id}/scan`（默认异步入队）、`GET /api/sources/scan-jobs/{job_id}`（扫描进度）、`GET/POST /api/system/embedding-profiles`、`POST /api/system/embedding-profiles/{id}/switch`（向量模型平滑切换）、`POST /api/chat/stream`（SSE，支持 `answer_mode`）、`GET /api/chunks/{id}/preview`、`GET /api/compare`、`POST /api/strategy/plan`、`POST /api/projects/{id}/reindex`、`GET /api/dashboard/summary`、`GET /api/system/status`、`GET /api/tools`。

---

## 问答、专题规划与对比评测

在仓库根目录运行 `scripts/evaluate.py`。先将 PostgreSQL 工具加入 `PATH` 或设置 `PGBIN`。脚本在临时库扫描、直通入库、索引 `mock_nas` 的示例资料，核对 17 道标注问题的检索排名、答案要点、引用和拒答，并额外验证 `strict_quote` 模式、专题规划、对比分析与来源权限。

```powershell
& '.\backend\.venv\Scripts\python.exe' -B -X utf8 'scripts\evaluate.py'
```

其余离线回归：`scripts/check_ingest.py`（直通入库 / 人工审核双路径、分片上传、并发审批、心跳）、`scripts/check_documents.py`（版本链、OCR、文档源码互指）、`scripts/check_chat.py`（grounded 与 strict_quote 双模式问答）。

默认使用离线模拟模型。配置好对话与向量模型、确认允许将演示资料发给对应服务后，可追加 `--live`。调用可能产生费用。该脚本仅评测 `mock_nas` 演示数据并使用本地回退向量与词面重排，不代表真实数据源的检索效果；真实资料请按部署手册的“真实资料环境”核对当前文件状态、物理向量数量与原文引用。配置和评测口径见[部署手册](docs/deploy.md#53-专题规划对比分析与模型评测)。

## 文档

| 文档 | 内容 |
| :--- | :--- |
| [nas.md](nas.md) | 早期产品需求、技术架构、数据库设计、API 与切分规范（历史归档，核心约束仍可参考） |
| [docs/deploy.md](docs/deploy.md) | 本机开发、旧库升级、Docker 部署、NAS 挂载、备份恢复、故障排查 |
| [HomePromet.md](HomePromet.md) | 首页设计规范（双主题、七光标、链路演示，历史归档） |

---

## 当前状态

- 多源接入、扫描入库、双轨解析（tree-sitter + PDF/Word/PPT）、混合检索与 SSE 问答、引用溯源、版本管理与回退、专题规划、对比分析、入库审核均已可用。
- 混合检索：pgvector HNSW（1024 维）+ 中文二字词 GIN、pg_trgm、英文全文/标识符 + RRF + 真实重排。关键词通道不是严格 BM25；切片按结构化段落约 700 字，不另加固定 60 字重叠。
- 真实资料验收（2026-12-24，旧库数据完整保留）：21 个审核批次程序化批准 16,224 份文件（66 份按规则跳过），全部 READY，151,304 个已发布分块均有 1024 维物理向量；27 轮真实问答及 31 条引用核对通过；四个受限来源均配置了经过实测的示例问题。视频未纳入转录，因此“已索引”指审核通过的文本资料与扫描件，而不是全部原件字节。
- 真实部署默认只监听回环地址，且鉴权密钥仍是开发默认值；没有完成对局域网开放和多人并发验收。正文只做规则式隐私遮蔽，不能保证移除全部敏感信息。
- 默认 mock 模型保证离线可演示；真实模型通过 `.env` 切换，业务代码零改动。
- 已归档集合只读锁定；所有删除只作用于数据库索引，绝不动原始数据源文件。
