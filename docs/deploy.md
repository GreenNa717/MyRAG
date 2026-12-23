# 部署与运维

本文覆盖三种场景：本机开发（Windows，不用 Docker）、团队服务器部署（Docker Compose）、日常备份与升级。
所有可变配置都通过环境变量注入，代码里不存在硬编码路径与密钥。

---

## 1. 部署形态一览

| 场景 | 数据库 | 后端 | 前端 | 适用 |
| :--- | :--- | :--- | :--- | :--- |
| 本机开发 | 项目内独立 PostgreSQL 集群（端口 5433） | uvicorn 直跑（内嵌 worker） | `next start`（端口 3000） | 单人开发、演示 |
| 团队服务器 | `pgvector/pgvector:pg17` 容器 | FastAPI 容器（8000）+ 独立 worker 容器 | Next.js 容器（3000） | 局域网长期使用 |

后台任务（文档解析/向量化/数据源扫描）由持久化队列驱动：API 进程与独立 worker 进程通过 PostgreSQL `FOR UPDATE SKIP LOCKED` 安全抢占任务；同一份代码既可在本机由 API 内嵌运行（`INDEX_WORKER_ENABLED=true`），也可在容器里拆成独立 worker 服务（API 设 `INDEX_WORKER_ENABLED=false`）。

默认 AI 供应商是 `mock`：不填任何 API Key 也能跑通扫描、解析、检索、流式问答全链路。
接入真实模型按需配置 `AI_EMBED_*`、`AI_CHAT_*`、`AI_RERANK_*` 三组变量（各自可选 `mock / openai-compatible / ollama`），无需改代码；未单独配置时回退到 `AI_PROVIDER`。

NAS 不再是必选项：数据源支持本地目录（云服务器磁盘 / U 盘 / 已挂载 NAS）、网页投递、S3 兼容对象存储、外部数据库只读查询，在「数据源」页统一管理。

---

## 2. 本机开发（Windows）

### 2.1 数据库

项目使用独立集群，数据目录在 `.local/pgdata`，不污染系统安装的 PostgreSQL。

```powershell
# 启动（端口 5433）
pg_ctl -D .local/pgdata -o "-p 5433" -l .local/pg.log start

# 首次建表
psql -h 127.0.0.1 -p 5433 -U postgres -d myrag -f db/schema.sql
```

### 2.2 后端

```powershell
cd backend
.\.venv\Scripts\uvicorn.exe app.main:app --host 0.0.0.0 --port 8000
```

依赖升级（使用 uv，比 pip 快且能复用缓存）：

```powershell
uv pip install --python backend\.venv\Scripts\python.exe -r backend\requirements.txt
```

### 2.3 前端

```powershell
cd frontend
npm install          # 首次
npm run build        # 每次改完前端都要重新编译
npm start            # 生产模式，端口 3000
```

浏览器打开 `http://localhost:3000`。首次启动会自动创建管理员：`admin / admin123`，登录后请在成员管理里改密码。

> 注意：Windows 上 `127.0.0.1:3000` 可能被其它程序占用，统一用 `http://localhost:3000` 访问。

---

## 3. 团队服务器部署（Docker Compose）

### 3.1 准备资料目录（NAS 可选）

业务代码不实现 SMB/NFS 客户端，NAS 只是本地目录数据源的一种来源；也可以完全不用 NAS，直接使用服务器磁盘、U 盘挂载点、S3 或外部数据库。

如果确实要挂 NAS，由宿主机把共享挂成本地目录，再只读映射进容器（不配置 `NAS_HOST_PATH` 时使用仓库内 `./mock_nas`）：

```bash
# Debian / Ubuntu 示例：把 NAS 共享挂到 /mnt/nas/competitions
sudo mkdir -p /mnt/nas/competitions
sudo mount -t cifs //192.168.1.10/competitions /mnt/nas/competitions \
  -o username=nas_user,password=nas_password,ro,uid=1000,gid=1000

# 写入 /etc/fstab 实现开机自动挂载（同样带 ro）
```

### 3.2 配置环境变量

在仓库根目录创建 `.env.docker`（参考 `.env.example`，至少改这几项）：

```dotenv
POSTGRES_PASSWORD=换成强密码
JWT_SECRET=用 python -c "import secrets;print(secrets.token_urlsafe(48))" 生成
APP_SECRET_KEY=用同样方法生成（数据源凭据加密密钥）
# 可选：只有需要挂载 NAS 时才填写
NAS_HOST_PATH=/mnt/nas/competitions
NEXT_PUBLIC_API_BASE=http://192.168.1.100:8000
BOOTSTRAP_ADMIN_PASSWORD=首次登录密码
```

> `NEXT_PUBLIC_API_BASE` 是**构建期**变量，决定浏览器直连哪个后端地址，必须是局域网内可访问的地址；
> 改成同源反向代理部署时留空，由 Nginx/Caddy 把 `/api` 转发到 `backend:8000`。

### 3.3 启动

```bash
docker compose --env-file .env.docker up -d --build
docker compose ps
docker compose logs -f backend worker
```

容器角色：
- `backend`：只处理 HTTP/SSE 请求，默认 `INDEX_WORKER_ENABLED=false`；
- `worker`：执行 `python -m app.worker`，消费索引任务与数据源扫描任务，可用 `INDEX_WORKER_CONCURRENCY`（索引并发）与 `SCAN_WORKER_CONCURRENCY`（扫描并发）调节；
- `uploads_data` / `temp_data` 两个卷在后端与 worker 之间共享，保证上传暂存、S3 大文件落地与分片合并路径一致。

首次启动时 `db` 容器会自动执行 `db/schema.sql` 建表；数据目录已存在时不会重复执行。
浏览器访问 `http://<服务器IP>:3000`。

### 3.4 可选：统一入口与 HTTPS

需要单端口访问时，在宿主机加一层反向代理（不放进 compose，避免多一套配置要维护）：

```caddyfile
:80 {
    handle /api/* {
        reverse_proxy 127.0.0.1:8000
    }
    handle {
        reverse_proxy 127.0.0.1:3000
    }
}
```

此时把 `NEXT_PUBLIC_API_BASE` 置空并重新构建前端镜像即可。

---

## 4. 备份与恢复

备份业务库时保留版本记录、历史分块和引用。NAS 上的文件可能已经换版，重新扫描无法恢复旧版原文。

```bash
# 每日备份（示例：crontab 03:20 执行）
docker compose exec -T db pg_dump -U myrag -d myrag -Fc > /backup/myrag_$(date +%F).dump

# 恢复
docker compose exec -T db pg_restore -U myrag -d myrag --clean --if-exists < /backup/myrag_2026-12-21.dump
```

网页投递的原始文件在 `uploads_data` 卷里，需要一并备份时：

```bash
docker run --rm -v myrag_uploads_data:/data -v /backup:/backup alpine \
  tar czf /backup/uploads_$(date +%F).tar.gz -C /data .
```

---

## 5. 架构升级迁移与 pgvector

已有数据库先执行幂等迁移（新增数据源、页记录、向量隔离、索引任务、扫描任务、向量模型档案等表，并回填旧数据）：

```bash
# 本机
psql -h 127.0.0.1 -p 5433 -U postgres -d myrag -f db/migrations/002_architecture_upgrade.sql
psql -h 127.0.0.1 -p 5433 -U postgres -d myrag -f db/migrations/003_worker_and_scan_jobs.sql
psql -h 127.0.0.1 -p 5433 -U postgres -d myrag -f db/migrations/004_embedding_profiles.sql
psql -h 127.0.0.1 -p 5433 -U postgres -d myrag -f db/migrations/005_ocr_versions_file_links.sql

# 容器
docker compose exec -T db psql -U myrag -d myrag -f - < db/migrations/002_architecture_upgrade.sql
docker compose exec -T db psql -U myrag -d myrag -f - < db/migrations/003_worker_and_scan_jobs.sql
docker compose exec -T db psql -U myrag -d myrag -f - < db/migrations/004_embedding_profiles.sql
docker compose exec -T db psql -U myrag -d myrag -f - < db/migrations/005_ocr_versions_file_links.sql
```

向量库默认 `VECTOR_BACKEND=pg`：后端启动时自动探测 pgvector，可用则创建 `chunk_vectors_<dim>` 表与 HNSW 索引，SQL 侧完成向量检索；未安装时自动退回应用层余弦计算，功能可用但大库性能受限。**几十万页大文档场景请使用 `pgvector/pgvector:pg17` 镜像。**

更换 embedding 模型或维度后，旧向量不会被误用；调用管理员接口重新排队嵌入（只重嵌入，不重切文本）：

```bash
curl -X POST http://<服务器>:8000/api/system/reembed -H "Authorization: Bearer <admin-token>"
```

后台任务消费有两种形态：
- 本机开发：API 进程内嵌 worker（`INDEX_WORKER_ENABLED=true`），启动即消费；
- 容器/多进程：API 设 `INDEX_WORKER_ENABLED=false`，单独运行 `python -m app.worker`（compose 已提供 `worker` 服务；`--once` 可用于定时任务或调试）。

任务持久化在 `index_jobs` 与 `scan_jobs`，重启后按游标/分组续跑。为避免几十万页大文档长期霸占 worker，索引任务按 `INDEX_UNITS_PER_CLAIM`（默认 200 个解析单元）与 `INDEX_EMBED_CHUNKS_PER_CLAIM`（默认 512 个分块）分片执行，达到阈值就保留游标主动让出到队尾，多文件轮转推进。数据源扫描默认异步入队（`POST /api/sources/{id}/scan` 返回 `job_id`，用 `GET /api/sources/scan-jobs/{job_id}` 查询进度；`?async=false` 可走同步模式），同数据源同时只允许一个活跃扫描任务。

真实模型遇到 429、5xx 或网络错误时按 `AI_MAX_RETRIES`（默认 3）与 `AI_RETRY_BASE_SECONDS` / `AI_RETRY_MAX_SECONDS` 做指数退避重试。`AI_FALLBACK_TO_MOCK` 允许对话和重排降级。向量写入始终使用目标档案指定的模型，调用失败交给队列重试。补齐任务失败期间，原模型仍可检索。查询向量生成失败时只用关键词召回。

分片上传以初始化返回的 `chunk_size` 为准。每片可发送 `X-Chunk-SHA256`，完成请求可用 `sha256` 提供整个文件的十六进制摘要。服务端检查分片数量、编号、长度及落盘摘要，缺片可按原编号重传。重复完成同一上传会话会返回原审核单。升级前未带校验信息的临时分片需要重传。

扫描和批准按同一数据源内的内容指纹去重。索引期间源文件发生变动时，系统会撤销未完成的分块并标为失败。重新扫描并审核新版本后再入库。只发布 `READY` 文件的分块。

**向量模型平滑切换**：系统把每个 embedding 模型登记为档案（`embedding_profiles`），旧模型向量按 `model_key` 保留不删除。管理员可在数据源页的「向量模型」区域登记新模型并点击切换：
- 目标模型已有完整历史向量（例如切回曾用模型）：立即切换，不触发重嵌入；
- 存在缺失分块：旧模型继续服务问答，后台只补缺失分块，补齐到 100% 后由 worker 自动原子切换；
- 也可修改 `.env` 的 `AI_EMBED_*` 并重启：启动时会检测环境变量变化并走同样的后台补齐流程，不会覆盖接口里切换过的模型；
- 相关接口：`GET/POST /api/system/embedding-profiles`、`POST /api/system/embedding-profiles/{id}/switch`；`POST /api/system/reembed` 保留为当前模型增量补齐入口。

**大文档相关配置**：`UPLOAD_MAX_BYTES`（默认 2GB）、`UPLOAD_CHUNK_SIZE`（默认 8MB）、`INDEX_PAGE_BATCH`（检查点间隔，默认 16 个解析单元）、`INDEX_EMBED_BATCH`（默认 32 条）、`INDEX_UNITS_PER_CLAIM`（单次让出阈值）、`TEMP_ROOT`（S3 落地与压缩包成员抽取临时目录）、`APP_SECRET_KEY`（数据源凭据加密密钥，生产务必更换）。

### 5.1 多轮问答与引用

调用 `POST /api/chat/stream` 时，首问省略 `session_id`，追问带上 `session` 事件返回的 ID。服务最多使用最近四轮有效对话理解指代，每次重新核对当前用户、数据源、项目、年份和文件类型范围。可问“它的阈值是多少？”或“解释一下引用 [2]”。多个项目难以区分时，系统会提示指定项目或引用。历史引用失效后，重新打开会话时会隐藏相应回答。

中文关键词召回保留完整词组、重叠短语和源码标识符，结合 PostgreSQL 的 `ILIKE`、`pg_trgm` 和已有 `tsv` 全文索引。关键词与向量结果经 RRF 融合、重排和正文核对。旧 Markdown 分块在提取原句时按标题区分不同小节，历史分块的行号仍取自原索引。

`mock` 对话模型直接摘录原文。接入其他模型时，每行输出一个结论，末尾空一格再写 `[1]` 或 `[1][2]`，缺少依据时只输出 `NO_EVIDENCE`。服务按完整结论核对角标、关键词、数值、单位和变化方向后才推流，因此第一段要等该行完成。自由改写幅度过大可能被拦下。检索未找到正文依据时跳过回答生成，返回提示和空引用列表，向量和重排请求仍可能发生。

客户端依次处理 `session`、`status`、`citations` 和 `delta`。每次新增引用时都会先发送完整的 `citations` 快照，客户端用它替换上一份列表。角标按本轮实际出现顺序从 1 编号。`done` 包含 `message_id` 和本轮检索问题 `rewritten_query`。`error` 或未收到终态就断流时，界面会提示回答未正常完成。

在项目根目录使用后端虚拟环境运行问答回归。将 PostgreSQL 的 `bin` 目录加入 `PATH` 或设置 `PGBIN`。脚本用 `mock_nas` 副本、本地模拟模型和临时 PostgreSQL 实例验证追问、引用定位与拒答，结束后自动回收临时库。

```powershell
& '.\backend\.venv\Scripts\python.exe' -X utf8 -B 'scripts\check_chat.py'
```

### 5.2 OCR、版本和源码互指

**升级已有库**。按第 5 节执行 `005_ocr_versions_file_links.sql`，已装过早期关系表的库也应再执行一次，补齐 `files.version_group` 和 `file_links.anchors`。全新库使用 `db/schema.sql`。切换到新代码后，可任选下列对应命令，从已发布分块生成旧项目的互指关系。该操作不读取 NAS，也无需重建向量。

```powershell
# Windows，在 backend 目录下执行
.\.venv\Scripts\python.exe -m app.services.file_links
```

```bash
# Docker，在仓库根目录下执行
docker compose exec -T backend python -m app.services.file_links
```

**识别扫描件**。默认 `OCR_ENABLED=false`。Windows 先按 `backend/requirements.txt` 安装依赖，安装 Tesseract 和 `chi_sim`、`eng` 语言包，把可执行文件加入 `PATH` 或在 `.env` 指定 `OCR_COMMAND`。用 `tesseract --list-langs` 检查语言包，必要时为服务进程设置指向语言包目录的 `TESSDATA_PREFIX`。容器镜像构建时安装中英文语言包。开启 `OCR_ENABLED=true` 后，重启本机 API 和索引进程，或用 `docker compose up -d --build backend worker` 更新容器。

`OCR_LANGUAGES` 默认 `chi_sim+eng`，`OCR_DPI` 默认 220，`OCR_TIMEOUT` 默认每次 120 秒。`OCR_MAX_PIXELS` 默认 1600 万像素。PDF 渲染前会缩放，独立图片超限会提示缩小后重试。支持 PNG、JPEG、WebP 和多帧 TIFF。PDF 优先使用文字层，无文字且含图片的页才尝试识别，空白页记为 `EMPTY`。含可选页眉和扫描正文的页面、复杂表格和低清晰度扫描件可能提取不全。

管理员在未归档项目中点击「重试索引与补识别」。已就绪的混合文档只补 `OCR_NEEDED` 页，已有分块和引用 ID 保持不变。整份没有可索引文字的文档会标记失败，重试时重新解析。关闭 OCR 时跳过的独立图片需要在启用后重新扫描或投递。识别在索引阶段执行，问答可直接引用识别文字和页码。

**版本和原文**。同一项目、同一来源按逻辑路径串联新版，网页投递忽略系统生成的批次目录与随机前缀，数据库来源按记录主键区分。同源内容指纹相同会跳过。批准时 `parent_file_id` 指向上一版，后续版本通过 `version_group` 继承首版 ID。项目清单显示最新批准版，检索使用最近一份 `READY` 版本。新版未就绪或失败时旧版继续可查。文件履历展示提交人、时间和已知的页数、行数、符号数变化，历史原文入口打开已发布的首个片段。NAS 原件保持只读，网页上传原件保留在上传目录。升级前没有记录的版本关系不会自动猜测合并。

索引发布后，系统根据报告、规则文档和演示文稿正文中的文件名、符号、术语与参数匹配同项目源码。每对文件最多保存 24 个定位点。点击项目清单、履历或引用预览中的关联按钮可在报告和源码间跳转。两个端点都需符合当前数据源权限，关联仅供导航。对应接口为 `GET /api/files/{file_id}/versions` 和 `GET /api/files/{file_id}/links`。

**大文档续跑**。文本及超限源码从检查点恢复流位置、行号和章节，旧任务兼容顺序跳过。PDF 可按页读取，DOCX 按段落和表格行释放节点，恢复时仍需顺序解析前面的 XML。`INDEX_EMBED_BATCH` 同时约束超长单页产生的每批分块数。运行 `scripts/check_documents.py` 可在临时 PostgreSQL 集群验证，先设置 `PGBIN` 或将 PostgreSQL 工具加入 `PATH`。默认模拟识别，设置 `MYRAG_OCR_FONT` 为中文字体文件路径后使用真实 Tesseract。

---

## 6. 常见问题

| 现象 | 原因与处理 |
| :--- | :--- |
| 打开页面空白 / 接口 401 | 后端未启动或 `NEXT_PUBLIC_API_BASE` 写错；先访问 `/api/health` 确认。 |
| 端口 3000 被占用 | Windows 上常见，改用 `http://localhost:3000`，或改 `FRONTEND_PORT` 后重启。 |
| 上传后项目里没有文件 | 文件停在待审队列，需要管理员在审核台批准，批准后才会切分入库。 |
| 文件索引失败 | 项目详情里能看到失败原因；仪表盘「索引健康」卡片可直接重试。 |
| 提示「旧版 Word 无法解析」 | `.doc/.ppt` 二进制格式无可靠纯 Python 解析器，请另存为 `.docx/.pptx` 后重新投递。 |
| 问答总说找不到资料 | 检查项目状态是否为 `draft/archived`（待审项目不参与检索），以及文件是否为 `READY`。 |
