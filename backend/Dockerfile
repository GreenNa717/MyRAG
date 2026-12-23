# 后端镜像：FastAPI + 双轨解析依赖
#
# 构建上下文是仓库根目录（见 docker-compose.yml），
# 这样 requirements.txt 与 app 的路径都能直接对应，避免多套复制规则。

FROM python:3.12-slim AS runtime

# 解析二进制文档需要的最小系统库：libxml2/libxslt 供 lxml 使用
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        libxml2 libxslt1.1 tesseract-ocr tesseract-ocr-chi-sim tesseract-ocr-eng \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app/backend

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1

# 先装依赖再拷代码，改业务代码时可以复用这一层缓存
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY backend/app ./app

# NAS 只读挂载点与网页投递目录由 docker-compose 注入环境变量
EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
