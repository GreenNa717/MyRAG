# 析源 · 竞赛团队资料智能档案馆

部署在团队局域网里的一套「资料管家 + 备赛军师」：把散落在 NAS、云服务器、U 盘、对象存储或数据库里的往届代码、报告、赛题自动去重配对、解析入库，再用带引用的问答把经验捞出来。

- **存**：网页投递（支持大文件分片）或扫描任意数据源，AI 自动识别归属、判重、配对，人工一键批准才入库。
- **管** 在项目详情查看文件履历、历史原文和当前检索版本。新版索引失败时，上一份已就绪版本仍可检索。项目可一键归档锁定，成员毕业后保留历史署名。
- **查** 可在同一会话中接着问，也可指定上一轮的引用，如“解释一下引用 [2]”。点击角标查看高亮的报告原句或源码行。资料不足时会提示无法确认，并留空引用列表。
- **溯源** 在报告和源码之间双向跳转，定位到章节、页码、函数和行号。扫描件识别默认关闭，支持 PDF 扫描页、Office 嵌图与多帧 TIFF/GIF 抽样；纯白扫描页记为空白。启用方式和旧库升级见[部署手册](docs/deploy.md#52-ocr版本和源码互指)。
- **备赛** 粘贴或上传赛题，按题面要求生成可勾选、可导出的《备赛开局清单》。推荐项目、源码和复盘都附原文。缺少依据时只提供题面建议。
- **对比** 可从军师带入项目，也可手选 2 到 3 个项目，并排查看技术方案、源码实现、效果记录和风险。可只看差异，点文件名核对原句。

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
├── frontend/           # Next.js 前端（单文件首页 + 应用四页 + 对比 + 军师 + 成员管理）
│   └── src/{app,components,lib}
├── db/                 # schema.sql 与 migrations（pgvector 升级）
├── mock_nas/           # 本地演示用 NAS 目录（可替换为真实只读挂载）
├── docs/deploy.md      # 部署与运维手册
├── docker-compose.yml  # db + backend + frontend 一键编排
└── nas.md              # 产品需求与工程规范（核心宪法文档）
```

---

## 快速启动（Windows 本机）

```powershell
# 1. 数据库（项目内独立集群，端口 5433）
pg_ctl -D .local/pgdata -o "-p 5433" -l .local/pg.log start
psql -h 127.0.0.1 -p 5433 -U postgres -d myrag -f db/schema.sql   # 仅首次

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

## 页面地图

| 页面 | 路径 | 谁能看 | 作用 |
| :--- | :--- | :--- | :--- |
| 首页 | `/` | 所有人 | 产品介绍、七步链路、指标演示 |
| 对话 | `/chat` | 登录用户 | 中文混合检索、多轮追问、按结论核对引用、原文定位与高亮 |
| 仪表盘 | `/dashboard` | 登录用户 | 资产、待审、索引健康、问答量与无引用率 |
| 审核台 | `/review` | 管理员 | 建议单批准入库 / 退回 / 扫描数据源 |
| 数据源 | `/sources` | 全员可读，管理员可编辑 | 本地目录 / S3 / 外部数据库 / 网页投递；测试、扫描、ACL |
| 档案馆 | `/archive` | 登录用户 | 项目卡片筛选、投递资料、项目详情、归档锁死 |
| 项目对比 | `/compare` | 登录用户 | 并排核对 2 到 3 个项目的技术原文和档案差异 |
| 备赛军师 | `/strategy` | 登录用户 | 按题面查找往届资料，勾选并导出开局清单与出处 |
| 成员管理 | `/members` | 管理员 | 建号、改角色、毕业归档、重置密码 |

主要接口：`POST /api/auth/login`、`POST /api/files/upload`（及分片上传 `init/chunk/complete`）、`POST /api/reviews/{id}/approve`、`GET/POST /api/sources`、`POST /api/sources/{id}/scan`（默认异步入队）、`GET /api/sources/scan-jobs/{job_id}`（扫描进度）、`GET/POST /api/system/embedding-profiles`、`POST /api/system/embedding-profiles/{id}/switch`（向量模型平滑切换）、`POST /api/chat/stream`（SSE）、`GET /api/chunks/{id}/preview`、`GET /api/compare`、`POST /api/strategy/plan`、`POST /api/projects/{id}/reindex`、`GET /api/dashboard/summary`、`GET /api/system/status`、`GET /api/tools`。

---

## 问答与备赛评测

在仓库根目录运行 `scripts/evaluate.py`。先将 PostgreSQL 工具加入 `PATH` 或设置 `PGBIN`。脚本在临时库扫描、审核并索引 `mock_nas` 的示例资料，核对 17 道标注问题的检索排名、答案要点、引用和拒答，同时检查军师、项目对比与来源权限。

```powershell
& '.\backend\.venv\Scripts\python.exe' -B -X utf8 'scripts\evaluate.py'
```

默认使用离线模拟模型。配置好对话与向量模型、确认允许将演示资料发给对应服务后，可追加 `--live`。调用可能产生费用。该脚本仅评测 `mock_nas` 演示数据并使用本地回退向量与词面重排，不代表真实 NAS 的检索效果；真实资料请按部署手册的“真实资料环境”核对当前文件状态、物理向量数量与原文引用。配置和评测口径见[部署手册](docs/deploy.md#53-备赛军师技术对比与模型评测)。

## 文档

| 文档 | 内容 |
| :--- | :--- |
| [nas.md](nas.md) | 产品需求、技术架构、数据库设计、API 与切分规范、里程碑（核心宪法） |
| [docs/deploy.md](docs/deploy.md) | 本机开发、Docker 部署、NAS 挂载、备份恢复、故障排查 |
| [HomePromet.md](HomePromet.md) | 首页设计规范（双主题、七光标、链路演示） |

---

## 当前状态

- M1 底座与扫描审核、M2 双轨解析（tree-sitter + PDF/Word/PPT）、M3 混合检索与 SSE 问答、M4 引用溯源与多项目对比、M5 备赛军师与失败重试，均已可用。
- 混合检索：pgvector HNSW（1024 维）+ 中文二字词 GIN、pg_trgm、英文全文/标识符 + RRF + 真实重排。关键词通道不是严格 BM25；切片按结构化段落约 700 字，不另加固定 60 字重叠。
- 真实 NAS 验收（2026-12-24）：21 个审核批次程序化批准 16,224 份文件（66 份按规则跳过），全部 READY，151,304 个已发布分块均有 1024 维物理向量；27 轮真实问答及 31 条引用核对通过；四个受限来源均配置了经过实测的示例问题。视频未纳入转录，原始规约约 80 GiB 中约 72.8 GiB 为 MP4，因此“已索引”指审核通过的文本资料与扫描件，而不是全部原件字节。
- 真实部署默认只监听回环地址，且鉴权密钥仍是开发默认值；没有完成对局域网开放和多人并发验收。审批使用已有管理员配置程序化调用业务接口，并非逐批在网页人工点击。正文只做规则式隐私遮蔽，不能保证移除全部敏感信息。
- 默认 mock 模型保证离线可演示；真实模型通过 `.env` 切换，业务代码零改动。
- 已归档项目只读锁死；所有删除只作用于数据库索引，绝不动 NAS 原始文件。
