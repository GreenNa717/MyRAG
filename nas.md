# 计算机竞赛团队 NAS 智能档案馆与备赛助手
## —— 完整产品需求、技术架构与工程开发规范文档

> **文档版本**：v1.0  
> **适用范围**：团队内部局域网长期自用 / 计算机类竞赛参赛作品开发  
> **文档用途**：可直接作为参赛立项设计说明书，也可作为后续交由 AI 编程工具（Cursor / Claude Code / Windsurf / Trae 等）分阶段编码的“核心宪法文档”。

---

## 目录
1. [项目背景与产品定位](#一-项目背景与产品定位)
2. [产品需求与核心功能模块](#二-产品需求与核心功能模块)
3. [角色权限与状态机规范](#三-角色权限与状态机规范)
4. [全栈技术选型与模型方案](#四-全栈技术选型与模型方案)
5. [系统架构与双链路工作流](#五-系统架构与双链路工作流)
6. [NAS 接入与局域网部署规范](#六-nas-接入与局域网部署规范)
7. [数据库表结构设计（PostgreSQL + pgvector）](#七-数据库表结构设计postgresql--pgvector)
8. [文档与源码解析、切分格式规范](#八-文档与源码解析切分格式规范)
9. [前后端 API 与 SSE 流式协议规范](#九-前后端-api-与-sse-流式协议规范)
10. [工程目录结构与 AI 协作开发规范](#十-工程目录结构与-ai-协作开发规范)
11. [分阶段开发里程碑与验收标准](#十一-分阶段开发里程碑与验收标准)

---

## 一、 项目背景与产品定位

### 1.1 解决的三大现实痛点
1. **资料极度混乱**：往届报告、PPT、源码压缩包散落在四五台电脑里，命名随意（如 `终版_打死不改版`、`新建文件夹2`），存在大量重复文件和残缺版本。
2. **人员流动导致经验断代**：每届队员毕业离队后，留下的代码没人知道是谁写的、哪个版本能跑、哪些坑已经踩过，新人每次备赛都要从头摸索。
3. **传统搜索割裂低效**：只靠文件名搜不到具体技术细节；文档与源码彼此割裂，看懂报告里的算法却找不到对应代码，或者翻到老代码却看不懂当初的设计原理。

### 1.2 产品定位
一款部署在**团队局域网**、对接 **NAS 存储** 的**“竞赛知识资产管家 + 备赛军师”**。它先帮团队把散乱的历史文件自动去重、配对、归档，再将沉淀的报告与源码转化为可互指、可对比、可辅助新赛题开局的团队智库。

---

## 二、 产品需求与核心功能模块

软件界面围绕 **“存 → 管 → 查 → 用”** 闭环，划分为 4 个核心板块：

### 模块一：智能投递与审核台（治乱、去重、配对）
采用 **“队员无脑扔 → AI 做方案 → 人工一键确认”** 的协作模式。
* **日常对话式投递**：队员在网页端将文件/压缩包直接拖给 AI 并附大白话说明（如*“今年省赛代码和报告，小王改完的终版”*），同时保留常规网页表单上传入口。
* **历史冷启动倒库**：在 NAS 中划定只读/待整理入口，将四五台老电脑的历史文件夹一股脑拷入，由后台增量扫描器批量接管。
* **AI 自动开箱与建议单生成**：
  * **精确去重**：通过 `SHA-256` 哈希跳过完全一致的文件。
  * **相似版本比对**：识别高度相似的草稿与终版，并排展示差异，提示哪份最新、哪份最全。
  * **跨电脑文件“认亲”**：即使报告在 A 电脑、源码在 B 电脑，AI 读取内容后自动识别其归属同一项目，建议配对归拢。
  * **自动打标**：识别年份、赛道、核心技术标签，自动记录上传人与时间戳。
* **人工一键审核**：未经审核的文件统一停留在“待审核箱”，绝不污染正式档案馆；管理员确认或微调后一键入库。

### 模块二：团队比赛档案馆（家底总览与资产留痕）
* **项目卡片与资产地图**：以卡片形式展示每个项目（年份、赛道、核心技术、是否含完整源码、归档状态），支持多维筛选及全局技术资产统计看板。
* **完整文件履历**：记录每份文件的上传者、修改者、时间戳与版本演进链路。
* **一键归档锁死**：完赛项目由管理员一键锁定为只读状态，防止误改误删。

### 模块三：文档源码双查助手（日常查找 + 互指 + 对比）
* **精准溯源问答**：自然语言提问，回答必须带引用角标 `[1][2]`，点击可弹出对应报告页码原文或高亮源码片段。
* **文档与源码“互相指路”**：
  * 看报告算法说明时，一键定位并展示对应的源码函数/行号。
  * 看老代码时，一键反查对应技术报告里的原理图与文字说明。
* **多项目横向对比**：支持选中或自动召回 2~3 个相似往届项目，以结构化表格对比技术方案、优缺点与实现差异。

### 模块四：新赛题备赛军师（比赛演示核心亮点）
* **上传新赛题一键出《备赛开局清单》**：
  1. **最相似往届项目**：列出相似度最高的 2~3 个历史项目及原因。
  2. **可复用代码清单**：精确指出哪些现成模块/文件/函数可直接复用改造。
  3. **往年避坑指南**：总结同类历史项目在方案、代码或文档上踩过的坑与易丢分点。

---

## 三、 角色权限与状态机规范

### 3.1 人员角色与状态
| 维度 | 取值 | 权限与行为规范 |
| :--- | :--- | :--- |
| **角色** | `member`（普通队员） | 自由检索、问答、对比、投递待审核文件；仅可修改自己参与的 `draft` 项目。 |
| **角色** | `admin`（队长/管理员） | 拥有全部权限，含：审批入库/合并、归档锁死项目、管理成员状态与毕业归档。 |
| **状态** | `active`（在队） | 正常登录与操作。 |
| **状态** | `graduated`（已毕业/离队） | **禁止登录**，但历史上传的文件与**作者署名永久保留**（UI 展示示例：`24届张三 · 已毕业`）。 |

### 3.2 项目与文件状态机
* **项目状态（Project Status）**：
  * `pending_review`（待审核） → `draft`（备赛中/可修改） → `archived`（已完赛/只读锁死）。
* **文件解析状态（File Index Status）**：
  * `PENDING`（已登记待处理） → `PARSING`（解析切分中） → `EMBEDDING`（向量化中） → `READY`（已就绪可检索） | `FAILED`（失败，记录 `error_msg` 支持重试）。
* **安全铁律**：去重、合并、删除操作仅作用于数据库索引与软删除标记（`is_deleted = TRUE`），**严禁删除 NAS 原始物理文件**。

---

## 四、 全栈技术选型与模型方案

采用 **“Python AI 生态 + 单库二合一 + 容器化极简运维”** 策略，避免过度堆砌中间件。

### 4.1 软件工程技术栈
| 层级 | 推荐选型 | 说明 |
| :--- | :--- | :--- |
| **前端** | Next.js (React) + TypeScript + Tailwind CSS + shadcn/ui | 支持 `fetch-event-source` 处理 SSE、`react-markdown` + `remark-gfm` 渲染回答、`shiki` 高亮源码溯源。 |
| **后端 API** | Python 3.11+ + **FastAPI** + `sse-starlette` | 原生异步，统一承接鉴权、业务管理、NAS 扫描与 SSE 流式问答。 |
| **异步任务队列** | **ARQ** + **Redis** | 轻量纯异步队列，处理耗时的文档解析、AST 切分、Batch 向量化与定时增量扫描。 |
| **数据库（二合一）** | **PostgreSQL 16/17 + `pgvector`** | 一库同时存储用户权限、项目履历、BM25 全文索引与向量数据，彻底消除双写一致性难题。 |
| **文档解析** | **Docling / MinerU**（复杂 PDF） + `pymupdf` / `python-docx`（普通文档） | 保留复杂表格、双栏排版与 LaTeX 公式，统一输出为结构化 Markdown。 |
| **源码切分** | **`tree-sitter`** | 按语法树（Class / Function）边界切分，严禁按固定字数硬截断代码。 |
| **可观测性（可选）** | Langfuse（开源自部署） | 记录改写问题、召回片段、Rerank 分数、Prompt、耗时与 Token 消耗。 |

### 4.2 AI 模型选型（全兼容 OpenAI 协议，支持 `.env` 一键切换）
| 模型角色 | 推荐云端 API（开发/低频首选） | 推荐本地开源私有化（高保密/有显卡） |
| :--- | :--- | :--- |
| **Embedding 向量** | 阿里云百炼 `text-embedding-v4` / OpenAI `text-embedding-3-small` | `Qwen3-Embedding-0.6B/4B` 或 `BGE-M3`（原生支持混合检索） |
| **Reranker 重排** | 百炼 `qwen3-rerank` / 硅基流动 Rerank API | `Qwen3-Reranker-0.6B/4B` 或 `BGE-Reranker-v2-m3` |
| **对话生成 LLM** | DeepSeek-Chat / Qwen3.5 系列（**普通问答关闭 Thinking 模式**） | `Qwen3.5-9B` (16G) / `27B` (24G) / `35B-A3B` (32G+) |
| **OCR / 版面解析** | DeepSeek 文件解析 OCR API / 阿里云文档解析 | 本地 Docker 部署 MinerU / Docling |

---

## 五、 系统架构与双链路工作流

### 5.1 离线入库与增量同步链路（后台异步）
1. **触发**：队员网页投递文件，或定时任务扫描 NAS 只读挂载目录。
2. **指纹校验**：计算文件 `SHA-256` 与 `mtime`，跳过完全重复文件，发现变更则入库 `PENDING`。
3. **双轨解析**：
   * 源码文件 → 过滤垃圾目录 → `tree-sitter` 按函数/类切分 → 注入文件路径与行号头信息。
   * 文档文件 → 解析为保留公式与表格的 Markdown → 按标题层级切分。
   * 项目骨架 → 自动生成目录树 + 合并 `README.md` 作为高权重摘要块。
4. **AI 审核预处理**：识别所属项目/赛道/相似旧版，生成待审核建议单。
5. **人工批准后入库生效**：批量调用 Embedding API，事务写入 `document_chunks` 并置文件状态为 `READY`。

### 5.2 在线问答与溯源链路（实时流式）
1. **鉴权与历史加载**：校验 JWT Token、项目状态（过滤软删除与无权限项），读取最近 3~5 轮对话。
2. **问题改写与路由**：轻量 LLM 结合历史消除指代（“它/上述代码”）；判断意图（常规问答 / 文档源码互指 / 多项目对比 / 赛题分析）。
3. **双路混合检索（Hybrid Search）**：
   * 并发执行 `pgvector` 余弦相似度检索（Top 20）+ PostgreSQL 全文/BM25 关键词检索（Top 20），**均前置带入年份/项目/文件类型等 SQL `WHERE` 过滤**。
   * 使用 RRF（倒数排名融合）合并去重得到候选集。
4. **Rerank 精排与互指扩展**：Reranker 打分，丢弃低分噪音（如 `< 0.35`）；取 Top 5 片段，如启用互指则通过关联表拉取对应的代码函数或文档段落。
5. **LLM 流式推理与 SSE 推流**：按 `status` → `citations` → `delta` → `done` 顺序实时推送前端。
6. **异步落库**：流结束后后台记录问答、命中分块 ID、首字延迟（TTFT）与 Token 消耗。

---

## 六、 NAS 接入与局域网部署规范

### 6.1 NAS 接入方式（禁止在业务代码中写 SMB 客户端）
在运行 Docker 的宿主机上将 NAS 共享目录通过 SMB/NFS 挂载为本地路径（例如 `/mnt/nas/competitions`），然后在 `docker-compose.yml` 中以**只读模式（`:ro`）**映射进后端与 Worker 容器：

```yaml
services:
  backend:
    image: competition-rag-backend:latest
    volumes:
      - /mnt/nas/competitions:/data/nas_archive:ro   # 只读挂载，杜绝误删原始资料
      - ./data/uploads:/data/uploads                 # 网页投递暂存区
```

### 6.2 局域网部署与运维
* 所有容器（`postgres`、`redis`、`backend`、`worker`、`frontend`、`nginx`）由单一 `docker-compose.yml` 编排。
* 通过 Nginx/Caddy 统一暴露局域网入口（如 `http://192.168.1.100`）。
* 备份策略：每日定时执行 `pg_dump` 备份业务表与元数据（向量数据在极端情况下可随时从 NAS 重新扫描重建）。

---

## 七、 数据库表结构设计（PostgreSQL + pgvector）

```sql
-- 启用向量扩展
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 1. 用户表（支持毕业归档）
CREATE TABLE users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username        VARCHAR(64) UNIQUE NOT NULL,
    password_hash   TEXT NOT NULL,
    display_name    VARCHAR(64) NOT NULL,          -- 例如：24届张三
    role            VARCHAR(16) NOT NULL DEFAULT 'member',  -- member | admin
    status          VARCHAR(16) NOT NULL DEFAULT 'active',  -- active | graduated
    cohort_year     INT,                           -- 届别，如 2024
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. 比赛项目表（档案馆卡片）
CREATE TABLE projects (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name            VARCHAR(255) NOT NULL,
    competition     VARCHAR(128),                  -- 比赛名称
    year            INT,                           -- 年份
    track           VARCHAR(64),                   -- 赛道/组别
    summary         TEXT,                          -- AI 生成的项目摘要
    tags            JSONB DEFAULT '[]'::jsonb,     -- 核心技术标签
    status          VARCHAR(24) NOT NULL DEFAULT 'pending_review', -- pending_review | draft | archived
    owner_id        UUID REFERENCES users(id),
    locked_by       UUID REFERENCES users(id),     -- 归档锁定人
    locked_at       TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. 文件资产与履历表
CREATE TABLE files (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id      UUID REFERENCES projects(id) ON DELETE SET NULL,
    source_type     VARCHAR(16) NOT NULL,          -- nas_scan | web_upload
    relative_path   TEXT NOT NULL,                 -- NAS 相对路径或上传路径
    file_name       VARCHAR(255) NOT NULL,
    file_ext        VARCHAR(16) NOT NULL,          -- .py, .cpp, .pdf, .md ...
    doc_type        VARCHAR(16) NOT NULL,          -- code | report | rule | ppt | other
    language        VARCHAR(32),                   -- python, cpp, typescript ...
    sha256_hash     CHAR(64) NOT NULL,             -- 内容指纹，用于精确去重
    file_size       BIGINT NOT NULL,
    mtime           TIMESTAMPTZ,                   -- 文件最后修改时间
    version_no      INT NOT NULL DEFAULT 1,
    parent_file_id  UUID REFERENCES files(id),     -- 版本演进来源
    uploaded_by     UUID REFERENCES users(id),
    index_status    VARCHAR(16) NOT NULL DEFAULT 'PENDING', -- PENDING | PARSING | EMBEDDING | READY | FAILED
    error_msg       TEXT,
    is_deleted      BOOLEAN NOT NULL DEFAULT FALSE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_files_sha256 ON files(sha256_hash);
CREATE INDEX idx_files_project ON files(project_id) WHERE is_deleted = FALSE;

-- 4. 智能入库审核单表
CREATE TABLE review_tasks (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    file_id         UUID REFERENCES files(id) ON DELETE CASCADE,
    submitted_by    UUID REFERENCES users(id),
    user_note       TEXT,                          -- 队员投递时的附言
    ai_suggestion   JSONB NOT NULL,                -- 建议归属项目、重复检测结果、配对建议
    status          VARCHAR(16) NOT NULL DEFAULT 'pending', -- pending | approved | rejected
    reviewed_by     UUID REFERENCES users(id),
    reviewed_at     TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. 分块与向量表（RAG 核心检索表）
CREATE TABLE document_chunks (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id      UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    file_id         UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    chunk_index     INT NOT NULL,
    doc_type        VARCHAR(16) NOT NULL,          -- code | report | rule | summary
    language        VARCHAR(32),
    symbol_name     VARCHAR(255),                  -- 代码函数/类名，或文档章节标题
    start_line      INT,                           -- 源码起始行
    end_line        INT,                           -- 源码结束行
    page_num        INT,                           -- 文档页码
    content         TEXT NOT NULL,                 -- 含上下文头信息的完整分块文本
    embedding       vector(1024),                  -- 按实际向量模型维度调整
    tsv             tsvector,                      -- 全文关键词检索向量
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_chunks_embedding ON document_chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX idx_chunks_tsv ON document_chunks USING gin (tsv);
CREATE INDEX idx_chunks_filter ON document_chunks (project_id, doc_type);

-- 6. 对话会话与消息表
CREATE TABLE chat_sessions (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL REFERENCES users(id),
    title           VARCHAR(255),
    mode            VARCHAR(24) NOT NULL DEFAULT 'qa', -- qa | compare | strategy
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE chat_messages (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id      UUID NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
    role            VARCHAR(16) NOT NULL,          -- user | assistant
    content         TEXT NOT NULL,
    rewritten_query TEXT,
    citations       JSONB DEFAULT '[]'::jsonb,     -- 命中的 chunk_id、页码、行号快照
    latency_ms      INT,
    prompt_tokens   INT,
    completion_tokens INT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

---

## 八、 文档与源码解析、切分格式规范

### 8.1 源码过滤规则（忽略列表）
入库时自动跳过以下目录与文件，严禁污染向量库：
`node_modules/`、`dist/`、`build/`、`__pycache__/`、`.git/`、`venv/`、`.venv/`、二进制可执行文件、图片素材（除非作为文档插图 OCR）、超过 2MB 的纯数据文件（`.csv`/`.json`/`.log`）。

### 8.2 分块（Chunk）标准格式模板
* **源码分块**：使用 `tree-sitter` 按 `class_definition` / `function_definition` 切分，并在顶部强制拼接上下文头：
  ```text
  [项目] 2025国赛A题_智慧调度平台
  [文件] src/algorithm/dijkstra.py (L12-L58)
  [符号] def dijkstra_heap(graph, start)
  ----------------------------------------
  def dijkstra_heap(graph, start):
      ...
  ```
* **文档分块**：使用 Markdown 标题层级切分（单块目标 400~600 字符，重叠 60 字符），顶部拼接章节路径：
  ```text
  [项目] 2025国赛A题_智慧调度平台
  [文档] 技术报告_终版.pdf (第12页)
  [章节] 3. 模型设计 > 3.2 最短路径优化算法
  ----------------------------------------
  本文采用基于最小堆优化的 Dijkstra 算法...
  ```

---

## 九、 前后端 API 与 SSE 流式协议规范

### 9.1 核心 REST 接口清单
| 方法 | 路径 | 功能说明 | 权限 |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/auth/login` | 用户登录获取 JWT（校验 `status != graduated`） | 公开 |
| `POST` | `/api/files/upload` | 网页上传/对话投递文件并附言，生成待审核任务 | `member`+ |
| `POST` | `/api/nas/scan` | 手动触发 NAS 目录增量扫描 | `admin` |
| `GET` | `/api/reviews` | 获取待审核入库建议单列表 | `admin` |
| `POST` | `/api/reviews/{id}/approve` | 批准入库/版本合并/配对，触发异步向量化 | `admin` |
| `GET` | `/api/projects` | 查询档案馆项目卡片列表（支持年份/赛道/标签筛选） | `member`+ |
| `POST` | `/api/projects/{id}/archive` | 一键将完赛项目归档锁死为只读 | `admin` |
| `POST` | `/api/chat/stream` | 流式问答 / 文档源码互指 / 对比 / 赛题作战图 | `member`+ |
| `GET` | `/api/chunks/{id}/preview` | 点击引用角标时拉取原文或源码上下文预览 | `member`+ |

### 9.2 `POST /api/chat/stream` 请求与 SSE 响应协议
**请求体**：
```json
{
  "session_id": "uuid",
  "mode": "qa",
  "filters": { "year": 2025, "project_ids": [], "doc_types": ["code", "report"] },
  "query": "哪个项目实现了堆优化 Dijkstra？源码怎么写的？"
}
```

**SSE 事件流响应**（按顺序推送）：
```text
event: status
data: {"step": "retrieving", "message": "正在检索文档与源码..."}

event: citations
data: [{"index": 1, "chunk_id": "c_01", "project": "2025国赛A题", "doc_type": "code", "path": "src/algorithm/dijkstra.py", "line_range": "L12-L58", "snippet": "def dijkstra_heap..."}]

event: delta
data: {"content": "在 2025 国赛 A 题项目中实现了堆优化 Dijkstra 算法 [1]。"}

event: done
data: {"message_id": "m_99", "latency_ms": 1820, "usage": {"prompt_tokens": 2400, "completion_tokens": 310}}
```

---

## 十、 工程目录结构与 AI 协作开发规范

### 10.1 推荐仓库目录结构
```text
competition-rag/
├── CLAUDE.md                 # AI 编程助手核心规范（技术栈、禁止事项、测试要求）
├── docker-compose.yml        # 一键编排 PG+pgvector / Redis / Backend / Worker / Frontend
├── .env.example              # 所有模型 base_url / api_key / NAS 路径配置模板
├── docs/
│   └── master_spec.md        # 即本文档，每次 AI 开发新模块时作为上下文引用
├── backend/
│   ├── app/
│   │   ├── api/              # FastAPI 路由层（不含复杂业务逻辑）
│   │   ├── core/             # 配置、鉴权、数据库连接、AI Provider 抽象层
│   │   ├── models/           # SQLAlchemy 异步 ORM 模型
│   │   ├── services/         # 扫描器、去重审核、双轨解析、混合检索、Prompt 组装
│   │   └── workers/          # ARQ 异步任务定义
│   └── tests/                # 自动化验收测试
└── frontend/
    └── src/                  # Next.js 页面与组件（投递审核台 / 档案馆 / 双查助手 / 赛题军师）
```

### 10.2 驾驭 AI 写代码的 4 条防崩铁律
1. **单任务单对话**：每次新开对话只让 AI 完成一个小模块（例如“只实现 `nas_scanner.py`”），验收通过并 `git commit` 后再开新对话。
2. **禁止硬编码模型与路径**：所有 LLM / Embedding / Rerank 调用必须统一走 `app/core/ai_client.py`，通过 `.env` 切换。
3. **先 mock 后真接**：前期在项目内建 `mock_nas/` 文件夹放 2~3 个测试比赛包跑通全流程，稳定后再挂载真实 NAS 路径。
4. **强制带测试交付**：每写完一个服务模块，必须要求 AI 同步编写并运行 `tests/test_xxx.py` 验证正常流与异常流。

---

## 十一、 分阶段开发里程碑与验收标准

| 阶段 | 包含模块 | 交付验收标准 |
| :--- | :--- | :--- |
| **M1：底座与扫描审核** | Docker 底座 + 数据库建表 + 人员/状态管理 + NAS 扫描与去重审核台 | 扔入含重复文件和散落报告/源码的测试文件夹，能生成清晰的待审核单；批准后生成项目卡片；毕业账号禁止登录但保留署名；归档项目只读锁死。 |
| **M2：双轨解析入库** | `tree-sitter` 源码切分 + Markdown/PDF 解析 + Batch 向量化 Worker | 导入真实比赛项目，确认源码按完整函数切分且含行号；文档保留表格与章节；异常文件标记 `FAILED` 不阻塞队列。 |
| **M3：核心检索引擎** | 混合检索（向量 + BM25）+ 元数据过滤 + Rerank 精排 + 命令行测试 | CLI 输入 10 个真实问题（含具体函数名与报告细节），Top 5 稳定命中正确答案且不张冠李戴。 |
| **M4：双查助手与前端** | FastAPI SSE 接口 + 聊天页面 + 引用角标源码高亮弹窗 + 多项目对比 | 局域网另一台电脑打开浏览器可流畅流式问答，点击 `[1]` 可查看对应源码高亮或报告原文，支持多项目对比。 |
| **M5：赛题军师与运维** | 上传新赛题生成《备赛开局清单》+ 失败重试与耗时监控看板 | 现场演示丢入新赛题文档，自动输出相似往届项目、可复用代码位置与避坑指南。 |

---

## 十二、当前实现状态与 API 变更（v0.2）

> 本节记录代码与原始设计的差异，作为后续开发的对接基线。部署与运维步骤见 `docs/deploy.md`。

### 12.1 里程碑完成情况

| 阶段 | 状态 | 实现要点 |
| :--- | :--- | :--- |
| M1 底座与扫描审核 | 已完成 | PostgreSQL 建表、JWT 登录、成员管理、NAS 扫描去重、审核台批准/退回、项目归档锁死 |
| M2 双轨解析入库 | 已完成 | 源码走 `tree-sitter` 按函数/类切分并保留行号；PDF 按页、Word 按标题分节（含表格）、PPT 按幻灯片解析，保留页码与章节；`.doc/.ppt` 明确报错提示另存 |
| M3 混合检索 | 已完成 | 关键词 + 向量双通道 → RRF 融合 → Rerank 精排 → 阈值截断；向量暂存 `real[]`，装 pgvector 后执行 `db/migrations/001_vector_upgrade.sql` 原地升级 |
| M4 双查助手 | 已完成 | SSE 流式问答（`status → citations → delta → done`）、角标引用、源码高亮 + 真实行号、报告纯文本对照、多项目对比页 |
| M5 赛题军师与运维 | 已完成 | 《备赛开局清单》生成、索引失败一键重跑、近 7 天索引耗时统计 |

### 12.2 新增页面

| 页面 | 路径 | 说明 |
| :--- | :--- | :--- |
| 项目对比 | `/compare` | 选 2~3 个项目，后端返回维度行 + 差异点，前端不写死列 |
| 备赛军师 | `/strategy` | 粘贴文字或上传赛题文件，输出相似项目 / 可复用片段 / 避坑 / 分阶段清单 |
| 成员管理 | `/members` | 仅管理员：建号、改角色、毕业归档、重置密码 |

对话页顶部原来的「版本对比 / 备赛建议」模式开关已移除，改为独立页面，避免出现没有实际效果的假开关。

### 12.3 新增与变更接口

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| POST | `/api/files/upload` | 网页投递（multipart：`files[]` + `note`），生成待审建议单 |
| GET | `/api/users` | 成员列表（管理员） |
| POST | `/api/users` | 新建成员（管理员） |
| PATCH | `/api/users/{id}` | 改角色 / 毕业归档 / 重置密码（管理员） |
| GET | `/api/compare?project_ids=a,b,c` | 多项目对比，返回 `projects / rows / differences` |
| POST | `/api/strategy/plan` | 粘贴赛题文本生成开局清单 |
| POST | `/api/strategy/plan/file` | 上传赛题文件生成开局清单（只读解析，不落库） |
| POST | `/api/projects/{id}/reindex` | 重跑索引：PENDING/FAILED 文件重置后异步重新解析（管理员） |
| GET | `/api/dashboard/summary` | 新增 `indexing` 字段：近 7 天索引数量、平均耗时、失败项目分布 |

### 12.4 分块格式补充

- 源码分块头：`[项目] / [文件] path (Lx-Ly) / [符号] 函数名`，正文为完整语法树节点；
- 文档分块头：`[项目] / [文档] 文件名 (第N页) / [章节] 标题`，`page_num` 与 `symbol_name` 写入 `document_chunks`；
- 纯文本（`.md/.txt/.tex`）按 Markdown 标题与 700 字目标累积，重叠 60 字。

### 12.5 部署形态

- 本机开发：独立 PostgreSQL 集群（5433）+ uvicorn + `next start`；
- 团队服务器：`docker-compose.yml` 编排 `db`（pgvector/pgvector:pg17）、`backend`、`frontend` 三个容器，NAS 以 `:ro` 只读挂载；
- 备份：`pg_dump -Fc` 每日导出，向量可由 NAS 重扫重建，不进备份包。

### 12.6 v0.3 架构升级：多数据源 + 大文档处理 + 模型/向量解耦

> 背景：NAS 只是可选项，资料可能在云服务器磁盘、U 盘、S3 或数据库里；同时用户可能投递几十万页的投标书/财务报告，必须从结构上支持流式解析与断点续跑。

**四层解耦**

| 层 | 实现 | 说明 |
| :--- | :--- | :--- |
| 数据源层 | `data_sources` + `services/sources/` | `local`（云盘/U 盘/NAS 挂载）、`upload`（网页投递）、`s3`（OSS/S3/MinIO）、`database`（外部只读 SELECT）；统一接口 `check / list_groups / scan_group / read_bytes / materialize`；文件用 `source_id + locator(JSONB)` 定位 |
| 资料与向量层 | PostgreSQL + `chunk_embeddings` | 分块文本与向量分离，向量按 `provider:model:dim` 隔离；装 pgvector 时自动建 `chunk_vectors_<dim>` 表与 HNSW 索引，未装时自动退回应用层余弦；换模型只重嵌入不重切文本 |
| 模型层 | `ai_client.py` 三套独立配置 | `AI_EMBED_* / AI_CHAT_* / AI_RERANK_*` 各自选供应商；支持 `mock / openai-compatible / ollama`，真实调用失败可回退 mock；HTTP 仅用标准库 |
| 权限与工具层 | `permissions.py` + `tools.py` | 数据源级可见性（public/restricted + `data_source_acl`）；工具注册表（search_chunks/get_chunk/list_projects/reindex_project）统一权限校验并写 `tool_audit_logs`；数据源凭据用 `APP_SECRET_KEY` 加密存储 |

**大文档结构（几十万页）**

| 表/机制 | 作用 |
| :--- | :--- |
| `document_pages` | 每个解析单元（PDF 页 / PPT 幻灯片 / 文本章节）一行，记录哈希与状态（OK/EMPTY/OCR_NEEDED/FAILED）；单页失败不拖垮整份文档 |
| `index_jobs` | 持久化任务队列：`kind=ingest/embed`、`cursor`（unit_index/chunk_index）、`progress`、`attempts`、心跳；进程重启或 worker 崩溃后按游标续跑，多 worker 用 `FOR UPDATE SKIP LOCKED` 抢占 |
| 流式解析 | PDF 逐页（优先 PyMuPDF，无则 pypdf）、DOCX 用 XML `iterparse` 流式、PPTX 逐幻灯片 XML、文本按行流式；不整份读入内存 |
| 流式扫描 | 扫描阶段流式算 sha256、只读文件头做预览；压缩包按条目流式展开，嵌套 zip 限 2 层 |
| 流式上传 | 网页上传流式落盘；单文件 >16MB 自动走分片上传（init → PUT chunk → complete），上限默认 2GB，可配 `UPLOAD_MAX_BYTES` |
| 进度字段 | `files.pages_total/pages_done/chunks_count/ocr_needed/parse_engine`，项目详情与数据源页可见 |

**新增/变更接口**

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| GET/POST | `/api/sources` | 数据源列表 / 新建（管理员） |
| PATCH/DELETE | `/api/sources/{id}` | 修改 / 删除（有文件时改为停用） |
| POST | `/api/sources/{id}/test` | 连通性测试 |
| GET | `/api/sources/{id}/groups` | 预览扫描分组 |
| POST | `/api/sources/{id}/scan` | 扫描并生成待审批次（替代旧 `/api/nas/scan`，旧路由保留兼容） |
| GET/PUT | `/api/sources/{id}/acl` | 受限数据源授权（管理员） |
| POST | `/api/files/upload/init`、`PUT .../chunk/{index}`、`POST .../complete` | 大文件分片上传 |
| GET | `/api/system/status` | 模型配置、向量库模式、任务队列概况 |
| POST | `/api/system/reembed` | 换 embedding 模型后批量重嵌入（管理员） |
| GET | `/api/tools`、`POST /api/tools/{name}/run` | 工具列表与调用（权限校验 + 审计） |

**新增配置分组**：`AI_EMBED_*`、`AI_CHAT_*`、`AI_RERANK_*`、`VECTOR_*`、`INDEX_*`、`UPLOAD_MAX_BYTES`、`TEMP_ROOT`、`DB_POOL_*`、`APP_SECRET_KEY`；旧 `AI_PROVIDER` 仍作为三套模型的默认回退。

**迁移**：已有库执行 `db/migrations/002_architecture_upgrade.sql`（幂等），旧 `web_upload/nas_scan` 记录自动归属内置数据源并回填 `locator`。
