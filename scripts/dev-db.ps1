# =============================================================================
# 本地开发数据库引导脚本
#
# 做什么：
#   1. 在 .local/pgdata 下初始化一个「项目专用」PostgreSQL 集群（不碰你机器上已有实例）
#   2. 以端口 5433 启动它（避开默认 5432 冲突）
#   3. 建库 myrag 并应用 db/schema.sql
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File scripts/dev-db.ps1          # 首次初始化并启动
#   powershell -ExecutionPolicy Bypass -File scripts/dev-db.ps1 -Reset   # 删库重来
#   powershell -ExecutionPolicy Bypass -File scripts/dev-db.ps1 -Stop    # 停止集群
# =============================================================================

param(
    [switch]$Reset,
    [switch]$Stop
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$localDir = Join-Path $repoRoot '.local'
$dataDir  = Join-Path $localDir 'pgdata'
$logFile  = Join-Path $localDir 'pg.log'
$port     = 5433
$dbName   = 'myrag'

# PostgreSQL 二进制位置：优先取环境变量 PGBIN，其次探测常见安装路径
$pgBin = $env:PGBIN
if (-not $pgBin -or -not (Test-Path (Join-Path $pgBin 'pg_ctl.exe'))) {
    $candidates = @(
        'D:\03-Dev-Tool\PostgreSQL\18\bin',
        'C:\Program Files\PostgreSQL\18\bin',
        'C:\Program Files\PostgreSQL\17\bin',
        'C:\Program Files\PostgreSQL\16\bin'
    )
    foreach ($c in $candidates) {
        if (Test-Path (Join-Path $c 'pg_ctl.exe')) { $pgBin = $c; break }
    }
}
if (-not $pgBin) { throw '未找到 PostgreSQL 二进制目录，请设置环境变量 PGBIN 指向 ...\PostgreSQL\xx\bin' }

New-Item -ItemType Directory -Force -Path $localDir | Out-Null

# 判断集群是否在跑：只探测端口，避免调用 pg_ctl 时把服务进程句柄挂住
function Test-ClusterRunning {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $client.Connect('127.0.0.1', $port)
        return $true
    } catch {
        return $false
    } finally {
        $client.Dispose()
    }
}

# ---------- 停止模式 ----------
if ($Stop) {
    if (Test-ClusterRunning) {
        & cmd /c "`"$(Join-Path $pgBin 'pg_ctl.exe')`" -D `"$dataDir`" -m fast stop"
        Write-Host "[dev-db] 集群已停止"
    } else {
        Write-Host "[dev-db] 集群未在运行"
    }
    exit 0
}

# ---------- 重置模式 ----------
if ($Reset) {
    if (Test-ClusterRunning) { & cmd /c "`"$(Join-Path $pgBin 'pg_ctl.exe')`" -D `"$dataDir`" -m immediate stop" }
    if (Test-Path $dataDir) { Remove-Item -Recurse -Force $dataDir }
    Write-Host "[dev-db] 已清空数据目录"
}

# ---------- 初始化 ----------
if (-not (Test-Path (Join-Path $dataDir 'PG_VERSION'))) {
    Write-Host "[dev-db] 初始化集群 -> $dataDir"
    # 显式指定 C locale：中文 Windows 默认 locale 会让 initdb 找不到匹配的全文配置
    & (Join-Path $pgBin 'initdb.exe') -D $dataDir -U postgres -A trust -E UTF8 --locale=C | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'initdb 失败' }
    # 只监听回环地址，本地开发不需要外部访问
    Add-Content -Path (Join-Path $dataDir 'postgresql.conf') -Value @"

# ---- 由 dev-db.ps1 追加 ----
port = $port
listen_addresses = '127.0.0.1'
"@
}

# ---------- 启动 ----------
# 通过 cmd /c 转发：PowerShell 直接调用 pg_ctl 时会把 postgres 子进程的输出句柄挂住，
# 导致脚本永不返回。
if (-not (Test-ClusterRunning)) {
    Write-Host "[dev-db] 启动集群，端口 $port"
    & cmd /c "`"$(Join-Path $pgBin 'pg_ctl.exe')`" -D `"$dataDir`" -l `"$logFile`" -w start"
    if (-not (Test-ClusterRunning)) { throw "启动失败，请查看 $logFile" }
} else {
    Write-Host "[dev-db] 集群已在运行"
}

# ---------- 建库 ----------
$exists = & (Join-Path $pgBin 'psql.exe') -h 127.0.0.1 -p $port -U postgres -d postgres -tAc `
    "SELECT 1 FROM pg_database WHERE datname='$dbName'"
if (("$exists").Trim() -ne '1') {
    Write-Host "[dev-db] 创建数据库 $dbName"
    & (Join-Path $pgBin 'createdb.exe') -h 127.0.0.1 -p $port -U postgres $dbName
}

# ---------- 应用表结构（幂等，可反复执行） ----------
Write-Host "[dev-db] 应用 db/schema.sql"
& (Join-Path $pgBin 'psql.exe') -h 127.0.0.1 -p $port -U postgres -d $dbName `
    -v ON_ERROR_STOP=1 -f (Join-Path $repoRoot 'db\schema.sql') | Out-Null
if ($LASTEXITCODE -ne 0) { throw '建表失败' }

Write-Host "[dev-db] 就绪：postgresql://postgres@127.0.0.1:$port/$dbName"
