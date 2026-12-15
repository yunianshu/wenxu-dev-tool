#!/usr/bin/env bash
# ============================================================================
# OneDeploy 服务器端部署脚本
#
# 由 Windows 客户端经 SFTP 上传到 <部署目录>/deployer/deploy.sh 后通过 SSH 调用。
# 职责（方案 §10.2）：环境检查 / 备份 / 数据库备份 / 解压 / 版本目录管理 /
#   Docker 构建 / 重启 / 健康检查 / 自动回滚 / 清理旧版本与旧备份。
#
# 目录规范（方案 §8）：
#   <home>/
#     ├── current -> releases/<version>   软链接指向当前运行版本
#     ├── releases/  uploads/  backups/  shared/  deployer/
#
# 与客户端的协议：
#   阶段标记  __STAGE__:<name>        （backup-code / backup-db / extract / build / start / health / rollback）
#   结果标记  __DEPLOY_OK__:<msg>     __DEPLOY_FAIL__:<msg>     __DEPLOY_CANCEL__:<msg>
#   子命令 cancel：请求尚未开始切换服务的发布在安全点停止（旧版本保持运行，不回滚），
#                 答复 __CANCEL_OK__ / __CANCEL_PENDING__ / __CANCEL_LATE__ / __CANCEL_NONE__
#   日志等级  [INFO] [OK] [WARN] [ERROR]
# ============================================================================
set -uo pipefail

# ───────────────────────── 日志与标记 ─────────────────────────
log()  { echo "[INFO]  $*"; }
ok()   { echo "[OK]    $*"; }
warn() { echo "[WARN]  $*"; }
err()  { echo "[ERROR] $*"; }
stage() {
  echo "__STAGE__:$1"
  # 记录当前阶段，cancel 子命令据此判断发布是否已开始切换服务。文件放在发布锁目录里，随锁一起清理。
  if [ "$LOCK_ACQUIRED" = "1" ]; then printf '%s\n' "$1" > "$LOCK_DIR/stage" 2>/dev/null || true; fi
}

fail_now() { # 前置检查失败（尚未改动任何服务器状态），直接报告失败
  err "$1"
  echo "__DEPLOY_FAIL__:$1"
  exit 1
}

# ───────────────────────── 参数解析 ─────────────────────────
CMD="deploy"
MODE="docker" APP_NAME="" HOME_DIR="" PACKAGE="" SHA256="" VERSION="" COMPOSE_FILE="docker-compose.yml"
UPGRADE_SCRIPT="upgrade.sh"
RELEASE_ID="" PROJECT_NAME=""
EXPECTED_CURRENT="" CHECK_EXPECTED_CURRENT=0
DATA_SYNC_SCRIPT=""
OPENCLAW_SYNC=0
BACKUP_CODE=1 BACKUP_DB=0 DB_TYPE="postgres" DB_CONTAINER="" DB_SERVICE="" DB_NAME="" DB_USER=""
AUTO_ROLLBACK=1 HEALTH_URL="" HEALTH_TIMEOUT=90 HEALTH_INTERVAL=3
KEEP_RELEASES=10 KEEP_BACKUPS=10 DELETE_UPLOAD=1
KEEP_DB_BACKUPS=""
BOOTSTRAP_JAVA=0 BOOTSTRAP_PGDUMP=0
KEEP_PACKAGE=0

if [ $# -gt 0 ]; then CMD="$1"; shift; fi

while [ $# -gt 0 ]; do
  case "$1" in
    --mode)             MODE="$2"; shift 2 ;;
    --app)          APP_NAME="$2"; shift 2 ;;
    --home)         HOME_DIR="$2"; shift 2 ;;
    --package)      PACKAGE="$2"; shift 2 ;;
    --sha256)       SHA256="$2"; shift 2 ;;
    --compose)      COMPOSE_FILE="$2"; shift 2 ;;
    --upgrade-script) UPGRADE_SCRIPT="$2"; shift 2 ;;
    --version)      VERSION="$2"; shift 2 ;;
    --release-id)   RELEASE_ID="$2"; shift 2 ;;
    --project-name) PROJECT_NAME="$2"; shift 2 ;;
    --expected-current) EXPECTED_CURRENT="$2"; CHECK_EXPECTED_CURRENT=1; shift 2 ;;
    --data-sync-script) DATA_SYNC_SCRIPT="$2"; shift 2 ;;
    --openclaw-sync) OPENCLAW_SYNC=1; shift ;;
    --backup-code)      BACKUP_CODE=1; shift ;;
    --no-backup-code)   BACKUP_CODE=0; shift ;;
    --backup-db)        BACKUP_DB=1; shift ;;
    --no-backup-db)     BACKUP_DB=0; shift ;;
    --db-type)      DB_TYPE="$2"; shift 2 ;;
    --db-container) DB_CONTAINER="$2"; shift 2 ;;
    --db-service)   DB_SERVICE="$2"; shift 2 ;;
    --db-name)      DB_NAME="$2"; shift 2 ;;
    --db-user)      DB_USER="$2"; shift 2 ;;
    --auto-rollback)    AUTO_ROLLBACK=1; shift ;;
    --no-auto-rollback) AUTO_ROLLBACK=0; shift ;;
    --health-url)      HEALTH_URL="$2"; shift 2 ;;
    --health-timeout)  HEALTH_TIMEOUT="$2"; shift 2 ;;
    --health-interval) HEALTH_INTERVAL="$2"; shift 2 ;;
    --no-health)       HEALTH_URL=""; shift ;;
    --keep-releases) KEEP_RELEASES="$2"; shift 2 ;;
    --keep-backups)  KEEP_BACKUPS="$2"; shift 2 ;;
    --keep-db-backups) KEEP_DB_BACKUPS="$2"; shift 2 ;;
    --delete-upload) DELETE_UPLOAD=1; shift ;;
    --keep-upload)   DELETE_UPLOAD=0; shift ;;
    --keep-package)  KEEP_PACKAGE=1; shift ;;
    --bootstrap-java)    BOOTSTRAP_JAVA=1; shift ;;
    --no-bootstrap-java) BOOTSTRAP_JAVA=0; shift ;;
    --bootstrap-pgdump)    BOOTSTRAP_PGDUMP=1; shift ;;
    --no-bootstrap-pgdump) BOOTSTRAP_PGDUMP=0; shift ;;
    *) shift ;;
  esac
done
if [ -n "$PROJECT_NAME" ]; then
  [[ "$PROJECT_NAME" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || fail_now "项目标识无效"
  export COMPOSE_PROJECT_NAME="$PROJECT_NAME"
fi
if [ -n "$RELEASE_ID" ]; then [[ "$RELEASE_ID" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.+~-]*$ ]] || fail_now "版本目录无效"; fi
if [ -n "$KEEP_DB_BACKUPS" ]; then
  [[ "$KEEP_DB_BACKUPS" =~ ^([1-9]|[1-4][0-9]|50)$ ]] || fail_now "数据库备份保留数须为 1 到 50"
fi

# ───────────────────────── 全局状态 ─────────────────────────
APP_HOME="$HOME_DIR"
RELEASES="$APP_HOME/releases"
UPLOADS="$APP_HOME/uploads"
BACKUPS="$APP_HOME/backups"
SHARED="$APP_HOME/shared"
CURRENT="$APP_HOME/current"
LOCK_DIR="$APP_HOME/.deploy.lock"
LOCK_ACQUIRED=0
OLD_RELEASE=""
OLD_CURRENT_NAME=""   # 脚本部署：升级前的 CURRENT 指向（回滚目标）
NEW_RELEASE=""
DB_BACKUP_PENDING=""
SCRIPT_DB_KEEP=""
SCRIPT_DB_BACKUPS_BEFORE=""
SCRIPT_UPGRADE_FINISHED=0
TS="$(date +%Y%m%d_%H%M%S)"
SWITCHING=0    # 已开始停止旧容器或执行项目升级脚本：此后被中断必须回滚
BUILD_PID=""   # 后台执行的镜像构建进程
FRESH_RELEASE=0  # NEW_RELEASE 是本次发布刚解压出来的目录（未启用，可以删）；回滚命令里它是已有的目标版本

cleanup() {
  if [ -n "$DB_BACKUP_PENDING" ]; then rm -f -- "$DB_BACKUP_PENDING"; fi
  # 启动失败时先由原流程恢复服务，再核验新备份并轮换。发布锁一直持有。
  if [ "$SCRIPT_UPGRADE_FINISHED" = 1 ]; then
    cleanup_script_db_backups "$SCRIPT_DB_KEEP" "$SCRIPT_DB_BACKUPS_BEFORE"
  fi
  [ "$LOCK_ACQUIRED" = "1" ] && rm -rf "$LOCK_DIR" 2>/dev/null
  return 0
}
trap cleanup EXIT

acquire_lock() {
  if ! mkdir "$LOCK_DIR" 2>/dev/null; then
    local owner=""
    if [ -f "$LOCK_DIR/pid" ]; then read -r owner < "$LOCK_DIR/pid" || true; fi
    if [[ "$owner" =~ ^[1-9][0-9]*$ ]] && { [ -d "/proc/$owner" ] || kill -0 "$owner" 2>/dev/null; }; then
      fail_now "另一个发布正在进行中"
    fi
    # 没有活跃进程的旧锁才可接管。慢构建或慢启动可能耗时超过 30 分钟。
    if [ -n "$(find "$LOCK_DIR" -maxdepth 0 -mmin +30 2>/dev/null)" ]; then
      warn "检测到过期发布锁，自动清理"
      rm -rf "$LOCK_DIR"
      mkdir "$LOCK_DIR" 2>/dev/null || fail_now "无法获取发布锁: $LOCK_DIR"
    else
      fail_now "另一个发布正在进行中（如确认卡死请删除 $LOCK_DIR）"
    fi
  fi
  LOCK_ACQUIRED=1
  printf '%s\n' "$$" > "$LOCK_DIR/pid" || fail_now "无法记录发布锁持有者"
  printf '%s\n' "$CMD" > "$LOCK_DIR/cmd" 2>/dev/null || true
}

check_expected_current() {
  [ "$CHECK_EXPECTED_CURRENT" = 0 ] || [ "$1" = "$EXPECTED_CURRENT" ] \
    || fail_now "目标环境版本已变化，请重新检查后再同步"
}

# 同机环境可能解析出同一个 Compose 项目名。此时 up 会接管另一个环境的容器。
check_compose_owner() {
  [ "$CHECK_EXPECTED_CURRENT" = 1 ] || return 0
  local name owners owner home_real
  name=$(cd "$NEW_RELEASE" && docker compose -f "$COMPOSE_FILE" config | awk '/^name:[[:space:]]/ {sub(/^name:[[:space:]]+/, ""); gsub(/^[\042\047]|[\042\047]$/, ""); print}') \
    || fail_rollback "无法解析目标 Compose 项目名"
  [[ "$name" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || fail_rollback "无法确认目标 Compose 项目名"
  home_real=$(readlink -f -- "$APP_HOME") || fail_rollback "无法确认目标部署目录"
  owners=$(docker ps -a --filter "label=com.docker.compose.project=$name" --format '{{.Label "com.docker.compose.project.working_dir"}}') \
    || fail_rollback "无法检查目标 Compose 项目归属"
  while IFS= read -r owner; do
    case "$owner" in
      ''|"$home_real"/releases/*) ;;
      *) fail_rollback "Compose 项目 $name 已被其他部署目录使用，请为目标环境配置独立的项目名" ;;
    esac
  done <<< "$owners"
}

# ───────────────────────── 环境检查 ─────────────────────────
check_env() {
  command -v docker >/dev/null 2>&1 || fail_now "服务器未安装 docker"
  docker compose version >/dev/null 2>&1 || fail_now "服务器未安装 Docker Compose V2（需要 docker compose 子命令）"
  check_package_tool
  command -v sha256sum >/dev/null 2>&1 || fail_now "服务器未安装 sha256sum"
  if [ -n "$HEALTH_URL" ]; then
    command -v curl >/dev/null 2>&1 || fail_now "启用了健康检查但服务器未安装 curl"
  fi
  ok "服务器环境检查通过（docker/compose/解压工具可用）"
}

# 发布包按类型依赖解压工具：zip 用 unzip，tar 包用 tar（tar 包由环境同步生成）
check_package_tool() {
  case "${PACKAGE,,}" in
    *.tar.gz|*.tgz) command -v tar >/dev/null 2>&1 || fail_now "服务器未安装 tar（.tar.gz 发布包需要）" ;;
    *.zip)          command -v unzip >/dev/null 2>&1 || fail_now "服务器未安装 unzip（如 CentOS: yum install -y unzip）" ;;
    *) fail_now "不支持的发布包类型: $PACKAGE（支持 .tar.gz / .tgz / .zip）" ;;
  esac
}

# 发布包内的文件清单与单文件读取；tar 包成员统一去掉前导 ./，与 zip 条目同形
package_list() {
  case "${PACKAGE,,}" in
    *.tar.gz|*.tgz) tar -tzf "$UPLOADS/$PACKAGE" | sed 's|^\./||' ;;
    *) unzip -Z1 "$UPLOADS/$PACKAGE" ;;
  esac
}
package_print() {
  case "${PACKAGE,,}" in
    *.tar.gz|*.tgz) tar -xzOf "$UPLOADS/$PACKAGE" "./$1" 2>/dev/null || tar -xzOf "$UPLOADS/$PACKAGE" "$1" ;;
    *) unzip -p "$UPLOADS/$PACKAGE" "$1" ;;
  esac
}

# 解压发布包到指定目录：zip 平铺在根目录，tar 包（环境同步生成）同为平铺内容
extract_release() {
  case "${PACKAGE,,}" in
    *.tar.gz|*.tgz) tar -xzf "$UPLOADS/$PACKAGE" -C "$2" ;;
    *.zip)          unzip -q -o "$UPLOADS/$PACKAGE" -d "$2" ;;
  esac
}

# 发布包扩展名（留存原始发布包时沿用）
package_ext() {
  case "${PACKAGE,,}" in
    *.tar.gz) printf 'tar.gz' ;; *.tgz) printf 'tgz' ;; *) printf 'zip' ;; esac
}

# 成功后处理上传包：留存供环境同步使用，或直接删除
dispose_upload() {
  [ "$DELETE_UPLOAD" = "1" ] || return 0
  if [ "$KEEP_PACKAGE" = "1" ]; then
    # 原始发布包按版本目录名留存：环境同步据此原样搬运已验证的版本，不依赖升级后的版本目录
    local kept="$RELEASES/.packages/$1.$(package_ext)"
    mkdir -p -- "$RELEASES/.packages"
    if mv -f -- "$UPLOADS/$PACKAGE" "$kept"; then
      log "已留存原始发布包: releases/.packages/$(basename -- "$kept")"
      return 0
    fi
    warn "留存原始发布包失败，改为删除上传包"
  fi
  rm -f "$UPLOADS/$PACKAGE"
  log "已清理上传包: $PACKAGE"
}

# 清理版本目录已不存在的留存发布包（与版本轮转同步）；只认发布包扩展名，不碰其他文件
cleanup_packages() {
  [ -d "$RELEASES/.packages" ] || return 0
  local file name
  for file in "$RELEASES/.packages"/*; do
    [ -f "$file" ] || continue
    case "$file" in *.zip|*.tar.gz|*.tgz) ;; *) continue ;; esac
    name="$(basename -- "$file")"
    name="${name%.zip}"; name="${name%.tar.gz}"; name="${name%.tgz}"
    [ -d "$RELEASES/$name" ] && continue
    rm -f -- "$file"
    log "清理已下线版本的留存发布包: $(basename -- "$file")"
  done
}

# 脚本部署环境：不需要 docker，按发布包类型要求 tar 或 unzip
check_env_script() {
  command -v sha256sum >/dev/null 2>&1 || fail_now "服务器未安装 sha256sum"
  check_package_tool
  if [ -n "$HEALTH_URL" ]; then
    command -v curl >/dev/null 2>&1 || fail_now "启用了健康检查但服务器未安装 curl"
  fi
  ok "服务器环境检查通过（脚本部署，发布包: $PACKAGE）"
}

# ───────────────────────── 环境引导（脚本部署） ─────────────────────────
# 服务器缺 Java 17 / pg_dump 时自动准备用户态环境（不动系统，产物在 shared/toolbox/ 跨版本共享）：
#   JDK 17：工具箱优先 → 系统 ≥17 直接用 → 从清华 Adoptium 镜像下载 JRE 解压安装
#   pg_dump：工具箱优先 → 系统可用直接用 → 借 postgres:16-alpine 镜像生成 docker 包装脚本
# 导出的 PATH / PG_DUMP 会传给项目升级脚本（backup.sh 认 PG_DUMP 环境变量）。
JRE_MIRROR_BASE='https://mirrors.tuna.tsinghua.edu.cn/Adoptium/17/jre/x64/linux/'

# 从镜像目录页解析最新 JRE17 tar.gz 完整地址（页面不可达时返回空）
pick_jre_url() {
  local page
  page="$(curl -fsSL --max-time 20 "$JRE_MIRROR_BASE" 2>/dev/null)" || return 0
  printf '%s\n' "$page" | grep -o 'OpenJDK17U-jre_x64_linux_hotspot_[^"<>]*\.tar\.gz' | sort -u | tail -1 \
    | while read -r f; do printf '%s%s\n' "$JRE_MIRROR_BASE" "$f"; done
}

# 取 java 主版本号（-version 首行形如 openjdk version "17.0.2" …；java 8 输出 1.8）
java_major() {
  "$1" -version 2>&1 | head -1 | sed 's/.*"\([0-9][0-9]*\).*/\1/' | grep -o '^[0-9]*' || printf 0
}

bootstrap_env_script() {
  local tb="$SHARED/toolbox" sys_major=0
  if command -v java >/dev/null 2>&1; then sys_major="$(java_major java)"; fi

  # ── Java 17 ──
  if [ -x "$tb/jdk/bin/java" ]; then
    export PATH="$tb/jdk/bin:$PATH"
    log "环境引导：使用工具箱 JDK（$("$tb/jdk/bin/java" -version 2>&1 | head -1)）"
  elif [ "$sys_major" -ge 17 ] 2>/dev/null; then
    log "环境引导：系统 Java 版本满足要求（$sys_major）"
  elif [ "$BOOTSTRAP_JAVA" = "1" ]; then
    log "环境引导：系统 Java ${sys_major:-缺失}，从清华镜像下载 JRE 17 → shared/toolbox/jdk ……"
    local url tmp top
    url="$(pick_jre_url)"
    [ -n "$url" ] || fail_now "环境引导失败：无法解析 JRE 下载地址（镜像不可达？可关闭自动安装改为手工安装）"
    mkdir -p -- "$tb"
    ( cd -- "$APP_HOME" && curl -fSL --connect-timeout 15 -o "uploads/.jre17.tar.gz" "$url" ) \
      || fail_now "环境引导失败：JRE 下载失败（$url）"
    tmp="$tb/.jre-incoming.$$"
    rm -rf -- "$tmp"; mkdir -p -- "$tmp"
    if ! tar -xzf "$APP_HOME/uploads/.jre17.tar.gz" -C "$tmp"; then
      rm -rf -- "$tmp" "$APP_HOME/uploads/.jre17.tar.gz"
      fail_now "环境引导失败：JRE 解压失败"
    fi
    rm -f "$APP_HOME/uploads/.jre17.tar.gz"
    top="$(ls -A -- "$tmp")"
    rm -rf -- "$tb/jdk"
    mv -f -- "$tmp/$top" "$tb/jdk"
    rmdir -- "$tmp" 2>/dev/null || true
    [ -x "$tb/jdk/bin/java" ] || fail_now "环境引导失败：解压后未找到 jdk/bin/java"
    "$tb/jdk/bin/java" -version >/dev/null 2>&1 \
      || fail_now "环境引导失败：toolbox JDK 无法执行（glibc 过旧或架构不符？）"
    export PATH="$tb/jdk/bin:$PATH"
    ok "环境引导：JDK 已安装到 shared/toolbox/jdk（$("$tb/jdk/bin/java" -version 2>&1 | head -1)）"
  else
    log "环境引导：系统 Java ${sys_major:-缺失}（未开启自动安装，跳过）"
  fi

  # ── pg_dump ──
  if [ -x "$tb/bin/pg_dump" ]; then
    export PG_DUMP="$tb/bin/pg_dump"
    log "环境引导：PG_DUMP -> $PG_DUMP（工具箱）"
  elif command -v pg_dump >/dev/null 2>&1; then
    log "环境引导：系统 pg_dump 可用"
  elif [ "$BOOTSTRAP_PGDUMP" = "1" ]; then
    command -v docker >/dev/null 2>&1 || fail_now "环境引导失败：pg_dump 自动安装依赖 docker（未安装或当前用户无权限）"
    docker image inspect postgres:16-alpine >/dev/null 2>&1 \
      || docker pull postgres:16-alpine >/dev/null 2>&1 \
      || fail_now "环境引导失败：postgres:16-alpine 镜像不存在且拉取失败"
    mkdir -p -- "$tb/bin"
    cat > "$tb/bin/pg_dump" <<'WRAP'
#!/usr/bin/env bash
# 工具箱 pg_dump：借 postgres:16-alpine 镜像运行客户端（--network host 使 127.0.0.1 直达宿主机端口）
exec docker run --rm -i --network host -e PGPASSWORD postgres:16-alpine pg_dump "$@"
WRAP
    chmod +x "$tb/bin/pg_dump"
    export PG_DUMP="$tb/bin/pg_dump"
    ok "环境引导：pg_dump 已安装到 shared/toolbox/bin/pg_dump（docker 包装）"
  else
    log "环境引导：系统 pg_dump 缺失（未开启自动安装，跳过）"
  fi
}

# 只识别发布包内可静态确定的镜像；变量和显式平台留给项目构建解析。
collect_release_images() {
  local file
  for file in "$NEW_RELEASE/compose.yml" "$NEW_RELEASE/compose.yaml" \
    "$NEW_RELEASE/docker-compose.yml" "$NEW_RELEASE/docker-compose.yaml" "$NEW_RELEASE/$COMPOSE_FILE"; do
    [ -f "$file" ] || continue
    awk '/^[[:space:]]*image[[:space:]]*:/ {
      sub(/^[[:space:]]*image[[:space:]]*:[[:space:]]*/, "")
      sub(/[[:space:]]+#.*/, "")
      gsub(/^[[:space:]\042\047]+|[[:space:]\042\047]+$/, "")
      print
    }' "$file"
  done
  # 运行镜像 image 不包含 Dockerfile 的基础镜像，必须单独处理多阶段 FROM。
  while IFS= read -r -d '' file; do
    awk '{ sub(/\r$/, "") } toupper($1) == "FROM" {
      image = $2
      if (image !~ /^--/ && tolower(image) != "scratch" && !stages[tolower(image)]) print image
      for (i = 3; i < NF; i++) if (toupper($i) == "AS") stages[tolower($(i + 1))] = 1
    }' "$file"
  done < <(find "$NEW_RELEASE" -type f \( -iname Dockerfile -o -iname 'Dockerfile.*' -o -iname '*.Dockerfile' \) -print0)
}

# 只对 Docker Hub 的标签引用生成同一官方仓库直连地址，私有仓库和摘要不回标。
dockerhub_direct_ref() {
  local image="$1" first
  case "$image" in
    *@*) return 1 ;;
    docker.io/*) image="${image#docker.io/}" ;;
    index.docker.io/*) image="${image#index.docker.io/}" ;;
    */*)
      first="${image%%/*}"
      case "$first" in *.*|*:*|localhost) return 1 ;; esac
      ;;
  esac
  [[ "$image" == */* ]] || image="library/$image"
  printf 'registry-1.docker.io/%s\n' "$image"
}

prepare_release_image() {
  local image="$1" attempt pull_error="" direct
  if docker image inspect "$image" >/dev/null 2>&1; then
    log "复用本机已有镜像: $image"
    return 0
  fi
  for attempt in 1 2 3; do
    log "准备发布包镜像: $image（$attempt/3）"
    if pull_error="$(docker pull --quiet "$image" 2>&1)"; then return 0; fi
    [ "$attempt" -lt 3 ] && sleep $((attempt * 10))
  done
  # 捕获错误仅作分类，不回显可能含鉴权信息的完整输出；不重跑有状态的升级脚本。
  if printf '%s' "$pull_error" | grep -Eiq '(^|[^0-9])(502|503|504)([^0-9]|$)|bad gateway|service unavailable|gateway timeout|connection (reset|refused)|timeout|timed out|context deadline exceeded|no such host|network is unreachable'; then
    if direct="$(dockerhub_direct_ref "$image")"; then
      warn "镜像源网络异常，尝试 Docker Hub 官方直连: $image"
      if docker pull --quiet "$direct" >/dev/null 2>&1 \
        && docker tag "$direct" "$image" >/dev/null 2>&1 \
        && docker image inspect "$image" >/dev/null 2>&1; then
        ok "官方直连镜像已就绪: $image"
        return 0
      fi
    fi
  fi
  # 拉取期间也可能有其他进程补齐缓存，最终再核对，不能把缺失缓存说成可沿用。
  if docker image inspect "$image" >/dev/null 2>&1; then
    warn "镜像拉取失败，复用本机已有镜像: $image"
  else
    warn "镜像预拉取失败且本机无缓存: $image；项目升级脚本仍可能失败，请检查镜像源和服务器网络"
  fi
  return 0
}

# 非致命准备：构建和运行镜像都处理，最终发布结果由项目升级脚本与健康检查确认。
prepull_release_images() {
  local image images
  command -v docker >/dev/null 2>&1 || return 0
  images="$(collect_release_images | sort -u)"
  [ -n "$images" ] || return 0
  stage build
  log "预拉取发布包镜像 ……"
  while IFS= read -r image; do
    [[ "$image" =~ ^[a-zA-Z0-9][a-zA-Z0-9._/:@-]*$ ]] || continue
    prepare_release_image "$image"
  done <<< "$images"
  return 0
}

# ───────────────────────── 健康检查 ─────────────────────────
# HTTP 健康检查：总时长约 HEALTH_TIMEOUT 秒，每 HEALTH_INTERVAL 秒探测一次
health_http() {
  interval="$HEALTH_INTERVAL"; [ "$interval" -ge 1 ] 2>/dev/null || interval=3
  tries=$(( HEALTH_TIMEOUT / interval )); [ "$tries" -ge 1 ] 2>/dev/null || tries=1
  log "开始健康检查: $HEALTH_URL（最多 ${tries} 次，间隔 ${interval}s）"
  i=0
  while [ "$i" -lt "$tries" ]; do
    if curl -fsS --max-time 5 "$HEALTH_URL" >/dev/null 2>&1; then
      return 0
    fi
    i=$((i + 1))
    if [ $((i % 10)) -eq 0 ]; then log "健康检查已尝试 ${i}/${tries} 次…"; fi
    sleep "$interval"
  done
  return 1
}

# Docker 容器状态检查：项目内至少一个容器处于 Running。
# 必须在 release 目录内执行：脚本经 SSH exec 运行时 cwd 是用户主目录，
# 相对路径 COMPOSE_FILE 在主目录下不存在，会误判为「无容器」导致健康检查必然失败
health_docker() {
  local dir="$1"
  if [ -n "$PROJECT_NAME" ]; then
    local deadline=$((SECONDS + HEALTH_TIMEOUT)) ids id state healthy all expected count
    expected=$(cd "$dir" && docker compose -f "$COMPOSE_FILE" config --services | wc -l) || return 1
    while [ "$SECONDS" -le "$deadline" ]; do
      ids=$(cd "$dir" && docker compose -f "$COMPOSE_FILE" ps -a -q) || return 1
      all=1; count=0
      for id in $ids; do
        count=$((count + 1))
        state=$(docker inspect -f '{{.State.Running}}' "$id") || return 1
        healthy=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$id") || return 1
        [ "$state" = true ] && { [ "$healthy" = healthy ] || [ "$healthy" = none ]; } || all=0
      done
      if [ "$all" = 1 ] && [ "$count" -ge "$expected" ] && [ "$count" -gt 0 ]; then return 0; fi
      sleep "$HEALTH_INTERVAL"
    done
    return 1
  fi
  total=$(cd "$dir" && docker compose -f "$COMPOSE_FILE" ps -q 2>/dev/null | wc -l)
  [ "$total" -ge 1 ] || return 1
  for id in $(cd "$dir" && docker compose -f "$COMPOSE_FILE" ps -q 2>/dev/null); do
    st=$(docker inspect -f '{{.State.Running}}' "$id" 2>/dev/null || echo "false")
    [ "$st" = "true" ] && return 0
  done
  return 1
}

run_health() {
  local dir="$1"
  if [ -n "$HEALTH_URL" ]; then
    if [ -n "$PROJECT_NAME" ]; then health_docker "$dir" || return 1; fi
    health_http
  else
    health_docker "$dir"
  fi
}

# ───────────────────────── 工具函数 ─────────────────────────
# 切换 current 软链接；兼容历史遗留的实体目录（非软链接）布局
link_current() {
  local target="$1"
  if [ -d "$CURRENT" ] && [ ! -L "$CURRENT" ]; then
    warn "current 为实体目录（非软链接），将移除后重建软链接"
    rm -rf "$CURRENT"
  fi
  ln -sfn "$target" "$CURRENT"
}

# 当前运行版本的真实目录；current 不存在（首次部署）时为空。
# readlink -f 对不存在的路径同样会输出一个路径，直接使用会把首次部署误判成「当前运行版本目录: current」
current_release() {
  [ -e "$CURRENT" ] || return 0
  readlink -f "$CURRENT" 2>/dev/null || echo ""
}

# ───────────────────────── 失败回滚 ─────────────────────────
sync_openclaw() {
  local release="$1"
  if [ "$OPENCLAW_SYNC" != 1 ]; then echo '__STAGE_SKIP__:openclaw'; return 0; fi
  stage openclaw
  local script="$release/.onedeploy-openclaw/sync.sh"
  [ -f "$script" ] && [ ! -L "$script" ] || { err '版本缺少 OpenClaw 同步产物'; echo '__STAGE_FAIL__:openclaw'; return 1; }
  bash "$script" "sync-${TS}-$$" || { echo '__STAGE_FAIL__:openclaw'; return 1; }
  echo '__STAGE_OK__:openclaw'
}

do_rollback() {
  trap '' HUP INT TERM
  local reason="$1"
  stage rollback
  warn "$reason"
  write_history "failed"
  cleanup_backups
  if [ "$AUTO_ROLLBACK" != "1" ]; then
    err "自动回滚未启用，保留新版本运行状态，请人工确认或使用客户端「回滚」按钮"
    echo "__DEPLOY_FAIL__:${reason}（自动回滚未启用，新版本保持运行）"
    exit 1
  fi
  if [ -n "$NEW_RELEASE" ] && [ -d "$NEW_RELEASE" ]; then
    (cd "$NEW_RELEASE" && docker compose -f "$COMPOSE_FILE" down >/dev/null 2>&1) || true
  fi
  if [ -n "$OLD_RELEASE" ] && [ -d "$OLD_RELEASE" ]; then
    link_current "$OLD_RELEASE"
    log "已切回旧版本: $(basename "$OLD_RELEASE")，正在启动…"
    (cd "$OLD_RELEASE" && docker compose -f "$COMPOSE_FILE" up -d >/dev/null 2>&1) || true
    if run_health "$OLD_RELEASE"; then
      ok "旧版本健康检查通过"
      echo "__DEPLOY_FAIL__:${reason}（已自动回滚到 $(basename "$OLD_RELEASE")）"
    else
      warn "旧版本健康检查未通过，请人工确认"
      echo "__DEPLOY_FAIL__:${reason}（已切回旧版本，但恢复健康检查失败）"
    fi
  else
    echo "__DEPLOY_FAIL__:${reason}（无旧版本可回滚）"
  fi
  exit 1
}

# 发布锁目录里的 cancel 文件由 cancel 子命令创建。发布脚本只在还没开始切换服务时检查它。
cancel_requested() { [ -e "$LOCK_DIR/cancel" ]; }

# 结束后台构建：先 TERM，让 compose 通知 BuildKit 取消构建；5 秒内没退出再 KILL。
stop_background_build() {
  local pid="$BUILD_PID" kids="" i
  BUILD_PID=""
  [ -n "$pid" ] || return 0
  kill -0 "$pid" 2>/dev/null || return 0
  kids="$(ps -o pid= --ppid "$pid" 2>/dev/null | tr -s '[:space:]' ' ')"
  kill -TERM $kids "$pid" 2>/dev/null
  for i in 1 2 3 4 5; do
    kill -0 "$pid" 2>/dev/null || return 0
    sleep 1
  done
  kill -KILL $kids "$pid" 2>/dev/null
  return 0
}

# 在不影响运行版本的阶段停止发布。旧版本一直没被碰过，所以不回滚（回滚会把正常的旧版本
# 停掉再启动一遍），只结束构建、清理本次发布的临时产物。
cancel_exit() {
  trap '' HUP INT TERM
  stop_background_build
  write_history "canceled"
  warn "$1"
  cleanup_backups
  if [ "$FRESH_RELEASE" = 1 ] && [ -n "$NEW_RELEASE" ] && [ -d "$NEW_RELEASE" ] && [ "$(readlink -f -- "$NEW_RELEASE" 2>/dev/null)" != "$(current_release)" ]; then
    rm -rf -- "$NEW_RELEASE"
    log "已删除未启用的版本目录: releases/$(basename -- "$NEW_RELEASE")"
  fi
  echo "__DEPLOY_CANCEL__:$1"
  exit 2
}

on_signal() { # SSH 连接被客户端取消/断开，或运维人员手工 kill 时触发
  # 恢复过程中不再接受中断，避免第二次信号打断旧服务恢复。
  trap '' HUP INT TERM
  # 还没开始切换服务：运行中的版本没被碰过，停止并清理即可。
  if [ "$SWITCHING" != 1 ]; then
    cancel_exit "发布被中断，已停止（运行中的版本未受影响）"
  fi
  if [ "$MODE" = "script" ]; then
    do_rollback_script "发布被中断（连接断开/取消）"
  else
    do_rollback "发布被中断（连接断开/取消）"
  fi
}
trap on_signal HUP INT TERM

# ───────────────────────── 备份 ─────────────────────────
backup_code() {
  stage backup-code
  if [ "$BACKUP_CODE" != "1" ]; then warn "已跳过代码备份"; return 0; fi
  if [ -z "$OLD_RELEASE" ] || [ ! -d "$OLD_RELEASE" ]; then
    warn "无当前运行版本，跳过代码备份"
    return 0
  fi
  mkdir -p "$BACKUPS"
  local out="$BACKUPS/app_${TS}.tar.gz"
  local work
  work=$(umask 077; mktemp -d "$BACKUPS/.code-backup.XXXXXX") || fail_rollback "无法创建代码备份临时目录"
  if ! (
    umask 077
    trap 'rm -f -- "$work/archive.tar.gz" "$work/error.log" "$work/entries" "$work/rules.raw" "$work/rules"; rmdir -- "$work"' EXIT
    local -a excludes=()
    # 首次接管时旧目录还没有规则，从本次校验过的发布包读取项目声明。
    if ! package_list > "$work/entries" 2> "$work/error.log"; then
      err "无法读取发布包中的代码备份规则"
      tail -n 12 "$work/error.log" | sed 's/^/[ERROR] /'
      exit 1
    fi
    if grep -Fxq '.backupignore' "$work/entries"; then
      if ! package_print .backupignore > "$work/rules.raw" 2> "$work/error.log"; then
        err "读取 .backupignore 失败"
        tail -n 12 "$work/error.log" | sed 's/^/[ERROR] /'
        exit 1
      fi
      # 使用 tar 排除模式，支持注释、空行与 Windows 换行；不自动猜测数据目录。
      awk '{ sub(/\r$/, ""); if ($0 !~ /^[[:space:]]*(#|$)/) print }' "$work/rules.raw" > "$work/rules" || exit 1
      excludes+=(--exclude-from="$work/rules")
      log "已加载项目代码备份排除规则（数据库备份仍按原配置执行）"
    fi
    if ! tar -czf "$work/archive.tar.gz" "${excludes[@]}" -C "$OLD_RELEASE" . 2> "$work/error.log"; then
      err "代码备份打包失败，旧版本保持运行；错误详情："
      tail -n 12 "$work/error.log" | sed 's/^/[ERROR] /'
      exit 1
    fi
    gzip -t "$work/archive.tar.gz" || { err "代码备份压缩校验失败"; exit 1; }
    mv -- "$work/archive.tar.gz" "$out" || { err "保存代码备份失败"; exit 1; }
  ); then
    fail_rollback "代码备份失败: $out"
  fi
  ok "当前版本已备份: $out"
}

backup_db() {
  stage backup-db
  if [ "$BACKUP_DB" != "1" ]; then return 0; fi
  if [ -n "$DB_SERVICE" ]; then
    backup_compose_db
    return 0
  fi
  [ -n "$DB_CONTAINER" ] || fail_rollback "已启用数据库备份但未配置数据库容器名"
  [ -n "$DB_NAME" ] || fail_rollback "已启用数据库备份但未配置数据库名"
  # 首次发布：数据库容器随本次发布才会创建，没有可备份的数据库（与自动方案的首次发布一致）；
  # 容器已存在时（沿用已有的外部数据库）照常备份
  if [ -z "$OLD_RELEASE" ] && ! docker inspect "$DB_CONTAINER" >/dev/null 2>&1; then
    log "首次发布，数据库容器 $DB_CONTAINER 尚未创建，跳过数据库备份"
    return 0
  fi
  mkdir -p "$BACKUPS"
  local out="$BACKUPS/db_${TS}.sql"
  DB_BACKUP_PENDING="$out.partial"
  case "$DB_TYPE" in
    postgres)
      (umask 077; docker exec "$DB_CONTAINER" pg_dump -U "${DB_USER:-postgres}" "$DB_NAME" > "$DB_BACKUP_PENDING") \
        || fail_rollback "PostgreSQL 备份失败（容器: $DB_CONTAINER 库: $DB_NAME）"
      ;;
    mysql)
      if [ -n "$DB_USER" ]; then
        (umask 077; docker exec "$DB_CONTAINER" mysqldump -u"$DB_USER" "$DB_NAME" > "$DB_BACKUP_PENDING") \
          || fail_rollback "MySQL 备份失败（容器: $DB_CONTAINER 库: $DB_NAME）"
      else
        # 未配置用户时使用容器内 MYSQL_ROOT_PASSWORD 环境变量
        (umask 077; docker exec "$DB_CONTAINER" sh -c 'exec mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" "$0"' "$DB_NAME" > "$DB_BACKUP_PENDING") \
          || fail_rollback "MySQL 备份失败（容器: $DB_CONTAINER 库: $DB_NAME）"
      fi
      ;;
    *) fail_rollback "不支持的数据库类型: $DB_TYPE" ;;
  esac
  mv -T -- "$DB_BACKUP_PENDING" "$out" || fail_rollback "保存数据库备份失败"
  DB_BACKUP_PENDING=""
  ok "数据库已备份: $out"
}

# 自动方案按当前版本服务定位数据库，绝不猜容器名或将密码拼进 SSH 命令。
backup_compose_db() {
  [[ "$DB_SERVICE" =~ ^[a-zA-Z0-9_-]+$ ]] || fail_rollback "数据库服务标识无效"
  if [ -z "$OLD_RELEASE" ] || [ ! -d "$OLD_RELEASE" ]; then
    log "首次发布，没有当前数据库实例，跳过数据库备份"
    return 0
  fi
  local ids container out
  ids=$(cd "$OLD_RELEASE" && docker compose -f "$COMPOSE_FILE" ps -q "$DB_SERVICE") \
    || fail_rollback "无法定位当前版本数据库服务"
  set -- $ids
  [ "$#" = 1 ] || fail_rollback "当前版本数据库服务未运行或存在多个实例，已停止发布"
  container="$1"
  mkdir -p "$BACKUPS"
  out="$BACKUPS/db_${TS}.sql"
  DB_BACKUP_PENDING="$out.partial"
  if ! (umask 077; docker exec -i "$container" sh -s -- "$DB_TYPE" > "$DB_BACKUP_PENDING" <<'DB_BACKUP'
read_setting() {
  value=$(printenv "$1" 2>/dev/null || true)
  if [ -n "$value" ]; then printf '%s' "$value"; return; fi
  file=$(printenv "${1}_FILE" 2>/dev/null || true)
  if [ -n "$file" ]; then cat "$file"; fi
}
case "$1" in
  postgres)
    user=$(read_setting POSTGRES_USER); user=${user:-postgres}
    db=$(read_setting POSTGRES_DB); db=${db:-$user}
    PGPASSWORD=$(read_setting POSTGRES_PASSWORD)
    export PGPASSWORD
    exec pg_dump --username="$user" -- "$db" 2>/dev/null
    ;;
  mysql)
    db=$(read_setting MARIADB_DATABASE); db=${db:-$(read_setting MYSQL_DATABASE)}
    [ -n "$db" ] || { echo '[ERROR] 当前数据库未声明业务库名，请使用项目手动备份配置' >&2; exit 1; }
    user=$(read_setting MARIADB_USER); user=${user:-$(read_setting MYSQL_USER)}
    if [ -n "$user" ]; then
      pass=$(read_setting MARIADB_PASSWORD); pass=${pass:-$(read_setting MYSQL_PASSWORD)}
    else
      user=root
      pass=$(read_setting MARIADB_ROOT_PASSWORD); pass=${pass:-$(read_setting MYSQL_ROOT_PASSWORD)}
    fi
    MYSQL_PWD=$pass; export MYSQL_PWD
    if command -v mariadb-dump >/dev/null 2>&1; then dump=mariadb-dump; else dump=mysqldump; fi
    exec "$dump" --single-transaction --no-tablespaces --user="$user" -- "$db" 2>/dev/null
    ;;
  *) echo '[ERROR] 当前数据库类型不支持自动备份' >&2; exit 1 ;;
esac
DB_BACKUP
  ); then
    fail_rollback "当前项目数据库备份失败，已停止发布（运行版本未变）"
  fi
  mv -T -- "$DB_BACKUP_PENDING" "$out" || fail_rollback "保存数据库备份失败"
  DB_BACKUP_PENDING=""
  ok "当前项目数据库已备份: $out"
}

# 备份阶段失败：尚未改动运行状态，直接失败退出
fail_rollback() {
  err "$1"
  cleanup_backups
  echo "__DEPLOY_FAIL__:$1"
  exit 1
}

validate_data_sync_script() {
  [ -n "$DATA_SYNC_SCRIPT" ] || return 0
  local name="${DATA_SYNC_SCRIPT##*/}"
  [[ "$APP_HOME" = /* && "$name" =~ ^data-sync(-[0-9a-f]{12})?\.sh$ ]] && [ "$DATA_SYNC_SCRIPT" = "$APP_HOME/deployer/$name" ] \
    || fail_rollback "启动前数据同步脚本不属于当前项目部署目录"
  local part="$DATA_SYNC_SCRIPT" actual home_real links
  while [ "$part" != / ]; do
    [ ! -L "$part" ] || fail_rollback "启动前数据同步脚本路径不能经过链接"
    part=$(dirname -- "$part")
  done
  [ -f "$DATA_SYNC_SCRIPT" ] && [ -r "$DATA_SYNC_SCRIPT" ] \
    || fail_rollback "启动前数据同步脚本不存在或不可读取"
  actual=$(readlink -f -- "$DATA_SYNC_SCRIPT") || fail_rollback "无法核验数据同步脚本路径"
  home_real=$(readlink -f -- "$APP_HOME") || fail_rollback "无法核验项目部署目录"
  [ "$actual" = "$home_real/deployer/$name" ] || fail_rollback "启动前数据同步脚本路径越界"
  links=$(stat -c %h -- "$DATA_SYNC_SCRIPT") || fail_rollback "无法核验数据同步脚本文件"
  [ "$links" = 1 ] || fail_rollback "启动前数据同步脚本不能是硬链接"
}

sync_data_before_start() {
  [ -n "$DATA_SYNC_SCRIPT" ] || return 0
  stage datasync
  validate_data_sync_script
  log "镜像构建完成，启动前同步当前项目数据…"
  bash -- "$DATA_SYNC_SCRIPT" || fail_rollback "启动前数据同步失败（旧版本保持运行；已同步文件不会自动撤回）"
  echo '__STAGE_OK__:datasync'
  ok "启动前项目数据同步完成"
}

# ───────────────────────── 清理 ─────────────────────────
cleanup_releases() {
  # 按 mtime 保留最近 KEEP_RELEASES 个版本，当前运行的版本永不删除
  [ -d "$RELEASES" ] || return 0
  local keep_current
  keep_current=$(basename "$(readlink -f "$CURRENT" 2>/dev/null || echo)" 2>/dev/null || echo "")
  local count=0 victim
  ls -1t "$RELEASES" 2>/dev/null | while read -r victim; do
    count=$((count + 1))
    [ "$count" -le "$KEEP_RELEASES" ] && continue
    [ "$victim" = "$keep_current" ] && continue
    rm -rf "$RELEASES/$victim"
    log "清理旧版本: $victim"
  done
}

list_expired_plminsight_images() {
  [ "${APP_NAME,,}" = plminsight ] || return 0
  local release images retained='' current owners owner candidates id ref tags
  local image_pattern='^plminsight-cache-api:[0-9]+(\.[0-9]+){1,3}(-[0-9A-Za-z][0-9A-Za-z.-]*)?-[a-f0-9]{7}$'
  current=$(readlink -f -- "$CURRENT") || return 1
  [ -d "$current" ] && [ "$current" = "$(readlink -f -- "$NEW_RELEASE")" ] || return 1

  # 固定的镜像仓库和 Compose 项目标识属于 PlmInsight 发布链。其他目录运行同名项目时跳过。
  owners=$(docker ps -a --filter 'label=com.docker.compose.project=plminsight' \
    --format '{{.Label "com.docker.compose.project.working_dir"}}') || return 1
  [ -n "$owners" ] || return 1
  while IFS= read -r owner; do
    [ "$(readlink -f -- "$owner")" = "$current" ] || return 1
  done <<< "$owners"

  # 直接读取保留版本实际引用的镜像，兼容同一版本多次发布与带运行 ID 的目录。
  for release in "$RELEASES"/*; do
    [ -d "$release" ] || continue
    [ ! -L "$release" ] && [ -f "$release/$COMPOSE_FILE" ] || return 1
    images=$(cd "$release" && docker compose -f "$COMPOSE_FILE" config --images) || return 1
    printf '%s\n' "$images" | grep -Eq "$image_pattern" || return 1
    retained+="$images"$'\n'
  done
  [ -n "$retained" ] || return 1

  candidates=$(docker image ls --no-trunc --filter 'reference=plminsight-cache-api:*' \
    --filter 'label=com.docker.compose.project=plminsight' \
    --filter 'label=com.docker.compose.service=cache-api' \
    --format '{{.ID}} {{.Repository}}:{{.Tag}}') || return 1
  while read -r id ref; do
    [[ "$id" =~ ^sha256:[a-f0-9]{64}$ && "$ref" =~ $image_pattern ]] || continue
    printf '%s' "$retained" | grep -Fxq -- "$ref" && continue
    tags=$(docker image inspect --format '{{range .RepoTags}}{{println .}}{{end}}' "$id" 2>/dev/null) || continue
    [ "$tags" = "$ref" ] || continue
    printf '%s %s\n' "$id" "$ref"
  done <<< "$candidates"
}

remove_expired_plminsight_images() {
  local id ref containers
  while read -r id ref; do
    [ -n "$id" ] || continue
    containers=$(docker ps -aq --filter "ancestor=$id") || { warn "无法核验镜像引用，跳过 $ref"; continue; }
    [ -z "$containers" ] || continue
    # 用完整镜像 ID，Docker 拒绝移除仍被容器引用或新增别名的镜像。
    if docker image rm --no-prune "$id" >/dev/null; then
      log "已清理过期镜像 $ref"
    else
      warn "清理过期镜像失败 $ref"
    fi
  done
}

log_build_cache_disk_usage() {
  local phase="$1" docker_root="$2" usage line
  if usage=$(LC_ALL=C timeout -k 2s 5s df -kP -- "$docker_root" 2>&1); then
    log "构建缓存清理${phase}磁盘用量（Docker 数据目录所在分区，单位 KiB）"
    while IFS= read -r line; do log "$line"; done <<< "$usage"
  else
    warn "构建缓存清理${phase}磁盘用量读取失败: $usage"
  fi
}

prepare_build_cache_cleanup() {
  local policy="$SHARED/build-cache-cleanup" settings connection context endpoint builder
  local format='^host[[:blank:]]+([1-9][0-9]{0,5}[MG]iB)[[:blank:]]+([1-9][0-9]{0,5}[smh])$'
  if [ ! -e "$policy" ] && [ ! -L "$policy" ]; then
    log '构建缓存清理跳过：未启用主机级策略'
    return 0
  fi
  if [ -L "$SHARED" ] || [ -L "$policy" ] || [ ! -f "$policy" ] || ! settings=$(cat -- "$policy") || ! [[ "$settings" =~ $format ]]; then
    warn '构建缓存清理跳过：shared/build-cache-cleanup 仅支持显式主机策略。单项目清理请使用项目专属定时器，host 会影响其他项目'
    return 0
  fi
  local capacity="${BASH_REMATCH[1]}" retention="${BASH_REMATCH[2]}"
  command -v timeout >/dev/null 2>&1 || { warn '构建缓存清理跳过：服务器缺少 timeout'; return 0; }
  if ! connection=$(cd "$NEW_RELEASE" && timeout -k 2s 5s docker context inspect --format '{{.Name}} {{.Endpoints.docker.Host}}' 2>&1); then
    warn "构建缓存清理跳过：无法读取 Docker 连接信息: $connection"
    return 0
  fi
  read -r context endpoint <<< "$connection"
  if ! [[ "$endpoint" == unix:///* && -S "${endpoint#unix://}" ]]; then
    warn '构建缓存清理跳过：主机级策略要求本机 Docker Unix 套接字'
    return 0
  fi
  if [ "${DOCKER_BUILDKIT:-1}" = 0 ] || ! builder=$(cd "$NEW_RELEASE" && timeout -k 2s 5s docker buildx inspect 2>&1); then
    warn '构建缓存清理跳过：无法确认发布使用的 BuildKit builder'
    return 0
  fi
  local builder_name driver
  builder_name=$(awk '$1 == "Name:" { print $2; exit }' <<< "$builder")
  driver=$(awk '$1 == "Driver:" { print $2; exit }' <<< "$builder")
  if [[ "$driver" != docker || "$builder_name" != "$context" ]]; then
    warn '构建缓存清理跳过：发布使用外置 builder 或无法确认其属于本机 Docker Engine'
    return 0
  fi
  local compose_help
  if ! compose_help=$(cd "$NEW_RELEASE" && timeout -k 2s 5s docker compose build --help 2>&1) || ! grep -q -- '--builder' <<< "$compose_help"; then
    warn '构建缓存清理跳过：当前 Compose 无法显式指定 builder'
    return 0
  fi
  # 构建和清理均使用同一 Unix 套接字上的内置 builder。
  build_docker=(docker --host "$endpoint")
  build_args=(--builder default)
  cache_capacity="$capacity"
  cache_retention="$retention"
}

# 镜像构建放后台执行，期间每秒看一次取消请求，需要停止时就结束构建进程。
# 以前构建是前台命令：客户端取消只断开 SSH 连接，服务器上的构建照常跑完，发布还会继续切换版本；
# 中断信号也要等构建结束才被处理。
run_docker_build() {
  local sleeper="" status=0
  ( cd "$NEW_RELEASE" && "${build_docker[@]}" compose -f "$COMPOSE_FILE" build "${build_args[@]}" ) &
  BUILD_PID=$!
  printf '%s\n' "$BUILD_PID" > "$LOCK_DIR/build-pid" 2>/dev/null || true
  while kill -0 "$BUILD_PID" 2>/dev/null; do
    if cancel_requested; then
      warn "收到取消请求，正在结束镜像构建……"
      stop_background_build
      return 147
    fi
    # 用 wait 等这一秒：中断信号一到就处理，不用等到这一秒结束
    sleep 1 &
    sleeper=$!
    wait "$sleeper"
  done
  wait "$BUILD_PID"
  status=$?
  BUILD_PID=""
  return "$status"
}

# 只在已显式配置主机回收时检查。按实际触发服务的工作目录核对，避免项目重名。
allow_host_cache_cleanup() {
  local timers timer service workdir
  command -v systemctl >/dev/null 2>&1 || return 0
  if ! timers=$(timeout -k 2s 5s systemctl --user list-units --type=timer --state=active --plain --no-legend --no-pager '*-build-cache.timer' 2>/dev/null); then
    warn '主机级构建缓存清理跳过：无法核对当前用户的项目定时器'
    return 1
  fi
  while read -r timer _; do
    [[ "$timer" == *-build-cache.timer ]] || continue
    if ! service=$(timeout -k 2s 5s systemctl --user show --property=Unit --value -- "$timer" 2>/dev/null) ||
       [[ "$service" != *.service ]] ||
       ! workdir=$(timeout -k 2s 5s systemctl --user show --property=WorkingDirectory --value -- "$service" 2>/dev/null) ||
       [[ "$workdir" != /* || ! -d "$workdir" ]]; then
      warn '主机级构建缓存清理跳过：无法核对项目定时器的部署目录'
      return 1
    fi
    if [[ "$workdir" -ef "$APP_HOME" ]]; then
      warn "主机级构建缓存清理跳过：当前部署目录已有项目定时器 $timer，请核对两处策略"
      return 1
    fi
  done <<< "$timers"
  return 0
}

cleanup_build_cache() (
  [ -n "$cache_capacity" ] || return 0
  allow_host_cache_cleanup || return 0
  local docker_root output reclaimed status line
  cd "$NEW_RELEASE" || { warn '构建缓存清理跳过：无法进入新版本目录'; return 0; }
  if ! docker_root=$(timeout -k 2s 5s "${build_docker[@]}" info --format '{{.DockerRootDir}}' 2>&1) || [[ "$docker_root" != /* || "$docker_root" == *$'\n'* ]]; then
    warn "构建缓存清理跳过：无法确认 Docker 数据目录: $docker_root"
    return 0
  fi
  log "触发主机级构建缓存清理：Docker Engine 内置 builder（包含各项目的候选缓存），容量目标 $cache_capacity，保留最近 $cache_retention 用过的缓存"
  log_build_cache_disk_usage 前 "$docker_root"
  # private 是值为空的存在性字段。显式空字符串兼容要求 name=value 的 Buildx 版本。
  # BuildKit 在回收时保护使用中的记录，省略 --all 以保留内部和前端缓存。
  if output=$(LC_ALL=C timeout -k 5s 90s "${build_docker[@]}" buildx prune "${build_args[@]}" --force \
    --filter 'private=""' --filter "until=$cache_retention" --max-used-space "$cache_capacity" 2>&1); then
    reclaimed=$(sed -nE 's/^Total( reclaimed space)?:[[:space:]]+(.+)$/\2/p' <<< "$output" | tail -n 1)
    ok "构建缓存清理完成，Buildx 报告回收 ${reclaimed:-未知}"
  else
    status=$?
    case "$status" in
      124|137) warn '构建缓存清理超时（90 秒），发布保持成功' ;;
      *) warn "构建缓存清理失败（退出码 $status），发布保持成功" ;;
    esac
    tail -n 5 <<< "$output" | while IFS= read -r line; do
      if [ -n "$line" ]; then warn "Buildx: $line"; fi
    done
  fi
  log_build_cache_disk_usage 后 "$docker_root"
  return 0
)

cleanup_backups() {
  [ -d "$BACKUPS" ] || return 0
  ls -1t "$BACKUPS"/app_*.tar.gz 2>/dev/null | tail -n +$((KEEP_BACKUPS + 1)) | while read -r f; do
    rm -f "$f"; log "清理旧代码备份: $(basename "$f")"
  done
  cleanup_db_backups
}

db_backup_keep() {
  local keep="$KEEP_DB_BACKUPS" policy="$SHARED/keep-db-backups"
  # 保留目标机的默认值，兼容仍未传数据库保留参数的发布客户端。
  if [ -z "$keep" ] && { [ -e "$policy" ] || [ -L "$policy" ]; }; then
    if [ -L "$policy" ] || [ ! -f "$policy" ] || ! keep=$(cat -- "$policy") || ! [[ "$keep" =~ ^([1-9]|[1-4][0-9]|50)$ ]]; then
      return 1
    fi
  fi
  printf '%s\n' "$keep"
}

cleanup_db_backups() {
  local keep
  keep=$(db_backup_keep) || { warn "数据库备份保留配置无效，跳过数据库备份清理"; return 0; }
  keep="${keep:-$KEEP_BACKUPS}"
  ls -1t "$BACKUPS"/db_*.sql 2>/dev/null | tail -n +$((keep + 1)) | while IFS= read -r f; do
    if rm -f -- "$f"; then log "清理旧数据库备份: $(basename "$f")"
    else warn "清理旧数据库备份失败: $(basename "$f")"; fi
  done
}

write_history() {
  # 服务器端简易历史（JSONL），客户端另有完整发布历史
  mkdir -p "$APP_HOME"
  printf '{"version":"%s","status":"%s","time":"%s"}\n' \
    "${VERSION:-unknown}" "$1" "$(date '+%Y-%m-%d %H:%M:%S')" \
    >> "$APP_HOME/deploy-history.jsonl" 2>/dev/null
}

# ═════════════════════════ 脚本部署（script 形态） ═════════════════════════
# 面向「项目自带运维脚本」的部署形态（如单 jar + upgrade.sh/start.sh/stop.sh）：
#   版本管理由项目自身负责（releases/<dir> + CURRENT 指针文件，内容 = release 目录名），
#   备份/停旧/切指针/启动/健康/回滚收敛在发布包内的升级脚本（默认 upgrade.sh）。
# 本脚本职责收敛为：校验上传包 → 解压到 releases/ → 以 INSTALL_ROOT 调升级脚本 →
#   （可选）HTTP 健康复查（失败回滚）→ 清理旧版本。

# CURRENT 指针文件原子切换（写临时文件 + mv，与项目脚本同一约定）
set_current() {
  printf '%s\n' "$1" > "$APP_HOME/CURRENT.tmp.$$"
  mv -f -- "$APP_HOME/CURRENT.tmp.$$" "$APP_HOME/CURRENT"
}
get_current() {
  tr -d '[:space:]' 2>/dev/null < "$APP_HOME/CURRENT" || true
}

# 在指定 release 目录内执行脚本（存在才执行；返回实际退出码，缺文件返回 0）
run_release_script() {
  local dir="$1" script="$2"
  [ -f "$dir/$script" ] || return 0
  ( cd "$dir" && INSTALL_ROOT="$APP_HOME" bash "./$script" )
}

# 脚本部署回滚：停新版本 → CURRENT 切回旧版本并重启（旧版本缺失时尽力而为）
do_rollback_script() {
  trap '' HUP INT TERM
  local reason="$1" old="$OLD_CURRENT_NAME" new
  # 升级脚本不一定写 CURRENT，停止本次实际启动的版本，不能误停旧版本。
  new=""
  [ -n "$NEW_RELEASE" ] && new="$(basename "$NEW_RELEASE")"
  stage rollback
  warn "$reason"
  write_history "failed"
  if [ "$AUTO_ROLLBACK" != "1" ]; then
    err "自动回滚未启用，新版本保持运行，请人工确认"
    echo "__DEPLOY_FAIL__:${reason}（自动回滚未启用）"
    exit 1
  fi
  if [ -n "$new" ] && [ -f "$RELEASES/$new/stop.sh" ]; then
    ( cd "$RELEASES/$new" && INSTALL_ROOT="$APP_HOME" bash ./stop.sh ) >/dev/null 2>&1 || true
  fi
  if [ -n "$old" ] && [ -d "$RELEASES/$old" ]; then
    set_current "$old"
    log "CURRENT 切回旧版本: $old，正在重启…"
    if run_release_script "$RELEASES/$old" start.sh >/dev/null 2>&1 && { [ -z "$HEALTH_URL" ] || health_http; }; then
      echo "__DEPLOY_FAIL__:${reason}（已自动回滚到 $old）"
    else
      echo "__DEPLOY_FAIL__:${reason}（已切回旧版本，但恢复启动或健康检查失败）"
    fi
  else
    echo "__DEPLOY_FAIL__:${reason}（无旧版本可回滚，新版本已停止）"
  fi
  exit 1
}

# 脚本部署清理：按 mtime 保留最近 KEEP_RELEASES 个 release，CURRENT 指向的永不删除
cleanup_releases_script() {
  [ -d "$RELEASES" ] || return 0
  local keep count=0 victim
  keep="$(get_current)"
  ls -1t "$RELEASES" 2>/dev/null | while read -r victim; do
    count=$((count + 1))
    [ "$count" -le "$KEEP_RELEASES" ] && continue
    [ "$victim" = "$keep" ] && continue
    rm -rf "$RELEASES/$victim"
    log "清理旧版本: $victim"
  done
}

# 只识别项目脚本生成的完整快照，兼容按发布分组的历史路径。
list_script_db_backups() {
  local root directories relative stamp dir file
  root=$(realpath -e -- "$APP_HOME") || return 1
  [ ! -L "$BACKUPS" ] && [ "$(realpath -e -- "$BACKUPS")" = "$root/backups" ] || return 1
  directories=$(find "$BACKUPS" -xdev -mindepth 1 -maxdepth 2 -type d -printf '%P\n') || return 1
  while IFS= read -r relative; do
    [[ "$relative" =~ ^([[:alnum:]][[:alnum:]_.+-]*/)?([0-9]{14})$ ]] || continue
    stamp="${BASH_REMATCH[2]}"
    dir="$BACKUPS/$relative"
    if [ -L "$dir/clickhouse" ] || [ -e "$dir/INCOMPLETE_DO_NOT_USE_FOR_FULL_RESTORE.txt" ]; then continue; fi
    for file in manifest.json SHA256SUMS postgres.dump shared-files.tar.gz clickhouse/index.json; do
      [[ -f "$dir/$file" && -s "$dir/$file" && ! -L "$dir/$file" ]] || continue 2
    done
    printf '%s %s\n' "$stamp" "$relative"
  done <<< "$directories" | LC_ALL=C sort -r
}

cleanup_script_db_backups() {
  local keep="$1" before="$2" after latest added missing retained snapshot dir unexpected
  [ -n "$keep" ] || return 0
  after=$(list_script_db_backups) || { warn "无法核对脚本备份，保留现有备份"; return 0; }
  [ -n "$after" ] || return 0
  retained=$(printf '%s\n' "$after" | wc -l)
  latest=${after%%$'\n'*}
  latest=${latest#* }
  added=$(LC_ALL=C comm -13 <(printf '%s\n' "$before" | LC_ALL=C sort) <(printf '%s\n' "$after" | LC_ALL=C sort))
  missing=$(LC_ALL=C comm -23 <(printf '%s\n' "$before" | sed '/^$/d' | LC_ALL=C sort) <(printf '%s\n' "$after" | LC_ALL=C sort))
  if [ -n "$missing" ] || [ "$added" != "${after%%$'\n'*}" ]; then
    if [ "$retained" -gt "$keep" ]; then warn "无法确认本次新增的唯一完整备份，保留现有备份"; fi
    return 0
  fi
  dir="$BACKUPS/$latest"
  # 校验清单仅读取快照内的常规文件。完整性失败保留原恢复点。
  if ! unexpected=$(find "$dir" -xdev ! -type f ! -type d -print -quit) || [ -n "$unexpected" ] || ! (
    cd -- "$dir" &&
    listed=$(awk '
      length($1) != 64 || $1 !~ /^[0-9a-f]+$/ || NF != 2 { exit 1 }
      { p=$2; sub(/^\*/, "", p); sub(/^\.\//, "", p) }
      p !~ /^(manifest\.json|postgres\.dump|shared-files\.tar\.gz|clickhouse\/[A-Za-z0-9_./-]+)$/ || p ~ /(^|\/)\.\.?($|\/)/ { exit 1 }
      seen[p]++ { exit 1 }
      { print p }
      END { if (!(seen["manifest.json"] && seen["postgres.dump"] && seen["shared-files.tar.gz"] && seen["clickhouse/index.json"])) exit 1 }
    ' SHA256SUMS) &&
    actual=$(find . -xdev -type f ! -path './SHA256SUMS' -printf '%P\n' | LC_ALL=C sort) &&
    [ "$(printf '%s\n' "$listed" | LC_ALL=C sort)" = "$actual" ] &&
    sha256sum --check --quiet --strict SHA256SUMS
  ); then
    if [ "$(realpath -e -- "$dir")" = "$(realpath -e -- "$BACKUPS")/$latest" ]; then
      (set -o noclobber; printf '%s\n' 'OneDeploy 校验未通过，请核对校验和及文件清单。' > "$dir/INCOMPLETE_DO_NOT_USE_FOR_FULL_RESTORE.txt") || true
    fi
    warn "新脚本备份 $latest 校验失败，保留现有备份"
    return 0
  fi
  [ "$retained" -gt "$keep" ] || return 0

  while IFS= read -r snapshot; do
    snapshot=${snapshot#* }
    dir="$BACKUPS/$snapshot"
    if [ "$(realpath -e -- "$dir")" = "$(realpath -e -- "$BACKUPS")/$snapshot" ] &&
       ! mountpoint -q -- "$dir" 2>/dev/null && rm -r --one-file-system -- "$dir"; then
      log "已淘汰旧数据库备份: $snapshot"
      if [[ "$snapshot" == */* ]]; then rmdir -- "$BACKUPS/${snapshot%/*}" 2>/dev/null || true; fi
    else
      warn "清理旧数据库备份失败: $snapshot"
    fi
  done < <(printf '%s\n' "$after" | tail -n +$((keep + 1)))
}

do_deploy_script() {
  [ -n "$APP_NAME" ] || fail_now "缺少 --app"
  [ -n "$HOME_DIR" ] || fail_now "缺少 --home"
  [ -n "$VERSION" ]  || fail_now "缺少 --version"
  [ -n "$PACKAGE" ]  || fail_now "缺少 --package"

  mkdir -p "$RELEASES" "$UPLOADS" "$BACKUPS" "$SHARED"
  [ -w "$APP_HOME" ] || fail_now "部署目录不可写: $APP_HOME"
  acquire_lock
  check_env_script

  # 校验上传包
  local pkg="$UPLOADS/$PACKAGE"
  [ -f "$pkg" ] || fail_now "发布包不存在: $pkg"
  if [ -n "$SHA256" ]; then
    local remote_sha
    remote_sha=$(sha256sum "$pkg" | awk '{print $1}')
    [ "$remote_sha" = "$SHA256" ] || fail_now "发布包校验失败（期望 $SHA256 实际 $remote_sha）"
    ok "发布包 SHA256 校验通过"
  fi

  OLD_CURRENT_NAME="$(get_current)"
  check_expected_current "$OLD_CURRENT_NAME"
  [ -n "$OLD_CURRENT_NAME" ] && log "当前运行版本目录: $OLD_CURRENT_NAME" || log "首次部署，无旧版本"

  # 解压到暂存目录，要求单一顶层目录（发布包结构约定）
  stage extract
  local incoming="$RELEASES/.incoming.$$" entries n
  rm -rf -- "$incoming"
  mkdir -p -- "$incoming"
  case "${PACKAGE,,}" in
    *.tar.gz|*.tgz) tar -xzf "$pkg" -C "$incoming" || { rm -rf -- "$incoming"; fail_rollback "解压失败: $pkg"; } ;;
    *.zip)          unzip -q -o "$pkg" -d "$incoming" || { rm -rf -- "$incoming"; fail_rollback "解压失败: $pkg"; } ;;
  esac
  entries=$(ls -A -- "$incoming")
  n=$(printf '%s\n' "$entries" | grep -c . || true)
  if [ "$n" != "1" ] || [ ! -d "$incoming/$entries" ]; then
    rm -rf -- "$incoming"
    fail_rollback "发布包必须只含一个顶层目录（实际 ${n} 项）"
  fi
  NEW_RELEASE="$RELEASES/$entries"
  FRESH_RELEASE=1
  # 同版本守卫：线上正运行同一 release 目录时，继续会删除并覆盖运行中版本，
  # 项目升级脚本也会拒绝重复升级——在改动任何服务器状态前直接失败
  if [ -n "$OLD_CURRENT_NAME" ] && [ "$OLD_CURRENT_NAME" = "$entries" ]; then
    rm -rf -- "$incoming"
    fail_now "线上已运行同一版本目录（releases/$entries），重复发布同一发布包无意义，请重新打包生成新版本发布包"
  fi
  rm -rf -- "$NEW_RELEASE"
  mv -f -- "$incoming/$entries" "$NEW_RELEASE"
  rmdir -- "$incoming" 2>/dev/null || true
  chmod +x "$NEW_RELEASE"/*.sh 2>/dev/null || true
  ok "新版本已解压: releases/$entries"
  [ -f "$NEW_RELEASE/$UPGRADE_SCRIPT" ] || fail_rollback "发布包缺少升级脚本: $UPGRADE_SCRIPT"
  [ -f "$NEW_RELEASE/start.sh" ] || fail_rollback "发布包缺少 start.sh（回滚依赖）"

  # 环境引导：调项目升级脚本前就绪 java/pg_dump（升级脚本与失败兜底都依赖）
  bootstrap_env_script

  # 发布前先探测一次 HTTP 健康地址：升级前就不可达的地址（端口未监听/配置错误）
  # 从未有效过，升级后复查失败时不能作为回滚依据
  PRE_HEALTH_OK=1
  if [ -n "$HEALTH_URL" ]; then
    if curl -fsS --max-time 5 "$HEALTH_URL" >/dev/null 2>&1; then
      log "发布前健康探测可达: $HEALTH_URL"
    else
      PRE_HEALTH_OK=0
      warn "发布前健康探测不可达: $HEALTH_URL（若升级后复查仍失败，将按地址配置问题处理，不回滚）"
    fi
  fi

  # 备份/停旧/切指针/启动/健康检查/失败回滚 均由项目升级脚本负责
  prepull_release_images
  stage start
  # 升级脚本会停止旧版本：这是最后一个可以安全停止的位置，此后被中断必须回滚。
  if cancel_requested; then cancel_exit "发布已取消：升级脚本尚未执行，运行中的版本未受影响"; fi
  SWITCHING=1
  log "执行升级脚本 $UPGRADE_SCRIPT（INSTALL_ROOT=$APP_HOME）…"
  local uprc=0 cur backup_candidates snapshot
  if ! SCRIPT_DB_KEEP=$(db_backup_keep); then
    warn "数据库备份保留配置无效，跳过数据库备份清理"
  elif [ -n "$SCRIPT_DB_KEEP" ]; then
    if SCRIPT_DB_BACKUPS_BEFORE=$(list_script_db_backups); then
      backup_candidates=$(printf '%s\n' "$SCRIPT_DB_BACKUPS_BEFORE" | sed '/^$/d' | tail -n +"$SCRIPT_DB_KEEP")
      while IFS= read -r snapshot; do
        [ -n "$snapshot" ] && log "新备份校验通过后将淘汰: ${snapshot#* }"
      done <<< "$backup_candidates"
    else
      warn "无法登记升级前的备份，跳过本次备份清理"
      SCRIPT_DB_KEEP=""
    fi
  fi
  ( cd "$NEW_RELEASE" && INSTALL_ROOT="$APP_HOME" bash "./$UPGRADE_SCRIPT" ) || uprc=$?
  SCRIPT_UPGRADE_FINISHED=1
  if [ "$uprc" -ne 0 ]; then
    err "升级脚本执行失败（退出码 $uprc）"
    # 升级脚本可能已自行回滚；这里再按 CURRENT 幂等拉起一次当前版本兜底
    cur="$(get_current)"
    if [ -n "$cur" ] && [ -f "$RELEASES/$cur/start.sh" ]; then
      log "尽力恢复当前版本 $cur ……"
      run_release_script "$RELEASES/$cur" start.sh >/dev/null 2>&1 || true
    fi
    write_history "failed"
    echo "__DEPLOY_FAIL__:升级脚本执行失败（详见日志；已尽力恢复 CURRENT 指向的版本）"
    exit 1
  fi
  ok "升级脚本执行完成: releases/$entries"

  # 可选 HTTP 健康复查（升级脚本内部已有健康检查；配置了地址时再确认一次）。
  # 发布前就不可达的地址复查仍失败时只提示不回滚——回滚会用一条从未有效的信号
  # 否定升级脚本已确认成功的发布，把健康的新版本退回去
  if [ -n "$HEALTH_URL" ]; then
    stage health
    if health_http; then ok "健康检查通过: $HEALTH_URL"
    elif [ "${PRE_HEALTH_OK:-1}" = 0 ]; then
      warn "HTTP 健康检查地址发布前后均不可达: $HEALTH_URL（升级脚本自身校验已通过，不回滚；请在部署设置中核对健康检查地址的端口与路径）"
    else do_rollback_script "健康检查失败: $HEALTH_URL"; fi
  fi

  # 版本指针：本工具是 CURRENT 的负责人（回滚、"线上版本"查询、清理旧版本都读它）。
  # 兼容项目脚本自己也会写 CURRENT 的情况——值都是 release 目录名，重复写等价；
  # 但项目脚本不写时（多数项目）必须由这里补上，否则首次发布后没有任何"当前版本"记录。
  set_current "$entries"
  ok "CURRENT -> $entries"

  cleanup_releases_script
  cleanup_packages
  dispose_upload "$entries"
  find "$UPLOADS" -maxdepth 1 -name '*.zip' -mmin +60 -delete 2>/dev/null
  find "$UPLOADS" -maxdepth 1 -name '*.tar.gz' -mmin +60 -delete 2>/dev/null
  write_history "success"

  echo "__DEPLOY_OK__:$VERSION"
  exit 0
}

# ═════════════════════════ 子命令: deploy ═════════════════════════
do_deploy() {
  [ -n "$APP_NAME" ] || fail_now "缺少 --app"
  [ -n "$HOME_DIR" ] || fail_now "缺少 --home"
  [ -n "$VERSION" ]  || fail_now "缺少 --version"
  [ -n "$PACKAGE" ]  || fail_now "缺少 --package"
  validate_data_sync_script

  mkdir -p "$RELEASES" "$UPLOADS" "$BACKUPS" "$SHARED"
  [ -w "$APP_HOME" ] || fail_now "部署目录不可写: $APP_HOME"
  acquire_lock
  check_env

  # 校验上传包（方案 §27 SftpUploader：上传后校验）
  local pkg="$UPLOADS/$PACKAGE"
  [ -f "$pkg" ] || fail_now "发布包不存在: $pkg"
  if [ -n "$SHA256" ]; then
    local remote_sha
    remote_sha=$(sha256sum "$pkg" | awk '{print $1}')
    [ "$remote_sha" = "$SHA256" ] || fail_now "发布包校验失败（期望 $SHA256 实际 $remote_sha）"
    ok "发布包 SHA256 校验通过"
  fi

  # 记录旧版本（方案 §11.2）
  OLD_RELEASE="$(current_release)"
  check_expected_current "${OLD_RELEASE##*/}"
  [ -n "$OLD_RELEASE" ] && log "当前运行版本目录: $(basename "$OLD_RELEASE")" || log "首次发布，无旧版本"

  backup_code
  backup_db

  # 解压新版本（方案 §11.4）
  stage extract
  NEW_RELEASE="$RELEASES/${RELEASE_ID:-$VERSION}"
  if [ -n "$OLD_RELEASE" ] && [ "$OLD_RELEASE" = "$NEW_RELEASE" ]; then fail_now "当前版本目录正在运行，请生成新的发布版本"; fi
  rm -rf "$NEW_RELEASE"
  mkdir -p "$NEW_RELEASE"
  FRESH_RELEASE=1
  extract_release "$pkg" "$NEW_RELEASE" || fail_rollback "解压失败: $pkg"
  ok "新版本已解压: releases/$VERSION"

  # 共享配置（方案 §11.5）：.env 由 shared 目录软链，不随版本删除
  if [ -f "$SHARED/.env" ] && [ ! -e "$NEW_RELEASE/.env" ]; then
    if [ -n "$PROJECT_NAME" ]; then cp "$SHARED/.env" "$NEW_RELEASE/.env"; chmod 600 "$NEW_RELEASE/.env"; else ln -s "$SHARED/.env" "$NEW_RELEASE/.env"; fi
    ok "已链接共享配置 shared/.env"
  fi
  # compose 文件在子目录时（如 deploy/docker-compose.yml），
  # docker compose 的变量替换读取该子目录下的 .env，需一并软链
  local compose_dir
  compose_dir="$(dirname "$COMPOSE_FILE")"
  if [ "$compose_dir" != "." ] && [ -f "$SHARED/.env" ] && [ ! -e "$NEW_RELEASE/$compose_dir/.env" ]; then
    mkdir -p "$NEW_RELEASE/$compose_dir"
    ln -s "$SHARED/.env" "$NEW_RELEASE/$compose_dir/.env"
    ok "已链接共享配置到 $compose_dir/.env"
  fi

  # Docker 构建（方案 §12）
  stage build
  (cd "$NEW_RELEASE" && docker compose -f "$COMPOSE_FILE" config --quiet) || fail_rollback "Compose 配置校验失败"
  check_compose_owner
  local build_docker=(docker) build_args=()
  local cache_capacity="" cache_retention=""
  prepare_build_cache_cleanup
  if cancel_requested; then cancel_exit "发布已取消（镜像构建尚未开始），运行中的版本未受影响"; fi
  log "Docker 镜像构建中（docker compose build）…"
  local build_rc=0
  run_docker_build || build_rc=$?
  [ "$build_rc" -ne 147 ] || cancel_exit "发布已取消：镜像构建已停止，运行中的版本未受影响"
  [ "$build_rc" -eq 0 ] || fail_rollback "Docker 镜像构建失败（旧版本保持运行）"
  ok "Docker 镜像构建完成"
  if cancel_requested; then cancel_exit "发布已取消：新版本尚未启用，运行中的版本未受影响"; fi
  sync_data_before_start
  if cancel_requested; then cancel_exit "发布已取消：新版本尚未启用，运行中的版本未受影响"; fi

  # 启动服务：先停旧容器释放端口，再启动新版本
  stage start
  # 从停止旧容器开始会改动运行中的服务，此后被中断必须回滚；这是最后一个可以安全停止的位置。
  if cancel_requested; then cancel_exit "发布已取消：新版本尚未启用，运行中的版本未受影响"; fi
  SWITCHING=1
  if [ -n "$OLD_RELEASE" ] && [ -d "$OLD_RELEASE" ]; then
    log "停止旧版本容器…"
    (cd "$OLD_RELEASE" && docker compose -f "$COMPOSE_FILE" down >/dev/null 2>&1) || true
  fi
  (cd "$NEW_RELEASE" && docker compose -f "$COMPOSE_FILE" up -d) \
    || do_rollback "Docker 服务启动失败"
  ok "Docker 服务已启动"

  # 健康检查（方案 §13）：容器存活 + 业务 HTTP
  stage health
  if run_health "$NEW_RELEASE"; then
    if [ -z "$HEALTH_URL" ]; then ok "容器状态健康（未配置 HTTP 健康检查）"
    else ok "健康检查通过: $HEALTH_URL"; fi
  else
    log '构建缓存清理跳过：新版本健康检查未通过'
    if [ -z "$HEALTH_URL" ]; then do_rollback "容器启动状态异常"
    else do_rollback "健康检查失败: $HEALTH_URL"; fi
  fi

  # 切换 current 软链接 → 新版本生效
  sync_openclaw "$NEW_RELEASE" || do_rollback 'OpenClaw 插件或 Skill 同步失败'
  link_current "$NEW_RELEASE" || do_rollback '当前版本切换失败'
  ok "current -> releases/$VERSION"

  cleanup_releases
  local expired_images
  if expired_images=$(list_expired_plminsight_images); then
    remove_expired_plminsight_images <<< "$expired_images"
  else
    warn "无法完整确认 PlmInsight 的可回滚镜像，跳过镜像清理"
  fi
  cleanup_backups
  cleanup_packages
  dispose_upload "${RELEASE_ID:-$VERSION}"
  # 顺带清理历史失败遗留的上传包（1 小时前的旧包）
  find "$UPLOADS" -maxdepth 1 -name '*.zip' -mmin +60 -delete 2>/dev/null
  find "$UPLOADS" -maxdepth 1 -name '*.tar.gz' -mmin +60 -delete 2>/dev/null
  write_history "success"
  # 版本已生效，清理期间断开连接也无需回滚业务版本。
  trap 'warn "发布已生效，构建缓存清理期间收到中断信号"' HUP INT TERM
  cleanup_build_cache

  echo "__DEPLOY_OK__:$VERSION"
  exit 0
}

# ═════════════════════════ 子命令: rollback ═════════════════════════
do_rollback_cmd() {
  [ -n "$HOME_DIR" ] || fail_now "缺少 --home"
  [ -n "$VERSION" ]  || fail_now "缺少 --version"
  # 回滚从第一步起就在切换版本：被中断时要恢复操作前的版本，不能按「还没切换」直接退出
  SWITCHING=1

  [ -d "$RELEASES/$VERSION" ] || fail_now "目标版本不存在: releases/$VERSION"
  acquire_lock

  local target="$RELEASES/$VERSION"
  if [ "$OPENCLAW_SYNC" = 1 ] && [ ! -f "$target/.onedeploy-openclaw/sync.sh" ]; then
    fail_now '目标旧版本缺少 OpenClaw 同步产物，无法保证插件和 Skill 一起回滚'
  fi
  OLD_RELEASE="$(current_release)"
  # 手动回滚失败也必须恢复操作前的可用服务。
  NEW_RELEASE="$target"
  AUTO_ROLLBACK=1

  stage start
  if [ -n "$OLD_RELEASE" ] && [ -d "$OLD_RELEASE" ] && [ "$OLD_RELEASE" != "$(readlink -f "$target")" ]; then
    log "停止当前版本容器…"
    (cd "$OLD_RELEASE" && docker compose -f "$COMPOSE_FILE" down >/dev/null 2>&1) || true
  fi
  link_current "$target"
  log "current -> releases/$VERSION，正在启动…"
  (cd "$target" && docker compose -f "$COMPOSE_FILE" up -d) \
    || do_rollback "目标版本启动失败: releases/$VERSION"

  stage health
  if [ -n "$HEALTH_URL" ]; then
    run_health "$target" || do_rollback "回滚后健康检查失败: $HEALTH_URL"
  else
    health_docker "$target" || do_rollback "回滚后容器状态异常"
  fi
  sync_openclaw "$target" || do_rollback '目标版本的 OpenClaw 同步失败'
  ok "回滚完成，当前版本: $VERSION"
  write_history "rollback"

  echo "__DEPLOY_OK__:$VERSION"
  exit 0
}

# ═════════════════════════ 子命令: rollback（脚本部署） ═════════════════════════
# --version 传 release 目录名；停当前版本 → CURRENT 切目标 → 启动目标并健康检查
do_rollback_cmd_script() {
  [ -n "$HOME_DIR" ] || fail_now "缺少 --home"
  [ -n "$VERSION" ]  || fail_now "缺少 --version"
  [ -d "$RELEASES/$VERSION" ] || fail_now "目标版本不存在: releases/$VERSION"
  [ -f "$RELEASES/$VERSION/start.sh" ] || fail_now "目标版本缺少 start.sh"
  SWITCHING=1  # 同 do_rollback_cmd：回滚全程都在切换版本，被中断时恢复操作前的版本
  acquire_lock
  bootstrap_env_script

  local target="$RELEASES/$VERSION" cur
  cur="$(get_current)"
  OLD_CURRENT_NAME="$cur"
  NEW_RELEASE="$target"
  AUTO_ROLLBACK=1

  stage start
  if [ -n "$cur" ] && [ "$cur" != "$VERSION" ] && [ -f "$RELEASES/$cur/stop.sh" ]; then
    log "停止当前版本 $cur ……"
    ( cd "$RELEASES/$cur" && INSTALL_ROOT="$APP_HOME" bash ./stop.sh ) || log "旧服务停止返回非零，继续"
  fi
  set_current "$VERSION"
  log "CURRENT -> $VERSION，正在启动…"
  if ! run_release_script "$target" start.sh; then
    do_rollback_script "回滚启动失败: releases/$VERSION"
  fi

  if [ -n "$HEALTH_URL" ]; then
    stage health
    health_http || do_rollback_script "回滚后健康检查失败: $HEALTH_URL"
  fi
  ok "回滚完成，当前版本: $VERSION"
  write_history "rollback"

  echo "__DEPLOY_OK__:$VERSION"
  exit 0
}

# ═════════════════════════ 子命令: cancel ═════════════════════════
# 请求正在进行的发布在安全点停止。只有尚未开始切换服务的发布可以取消：那时运行中的版本没有被
# 碰过，发布脚本结束构建、清理临时产物后退出，不回滚。已开始切换的发布答复「无法取消」，客户端如实
# 显示并继续等待发布完成或自动回滚。
cancel_too_late() { case "$1" in start|health|openclaw|rollback) return 0 ;; esac; return 1; }

cancel_stage_label() {
  case "$1" in
    backup-code|backup-db) printf '备份' ;;
    extract) printf '解压新版本' ;;
    datasync) printf '数据同步' ;;
    *) printf '镜像构建' ;;
  esac
}

do_cancel() {
  [ -n "$HOME_DIR" ] || fail_now "缺少 --home"
  local pid="" current=""
  if [ -f "$LOCK_DIR/pid" ]; then read -r pid < "$LOCK_DIR/pid" || pid=""; fi
  if ! [[ "$pid" =~ ^[1-9][0-9]*$ ]] || ! kill -0 "$pid" 2>/dev/null; then
    echo "__CANCEL_NONE__:服务器上没有正在进行的发布"
    exit 0
  fi
  if [ "$(cat -- "$LOCK_DIR/cmd" 2>/dev/null || true)" != deploy ]; then
    echo "__CANCEL_LATE__:服务器上正在执行回滚，无法取消；请等待回滚完成"
    exit 3
  fi
  current="$(cat -- "$LOCK_DIR/stage" 2>/dev/null || true)"
  if cancel_too_late "$current"; then
    echo "__CANCEL_LATE__:发布已开始切换服务，无法取消；本次发布会继续完成，失败时自动回滚"
    exit 3
  fi
  : > "$LOCK_DIR/cancel" || fail_now "无法写入取消请求: $LOCK_DIR/cancel"
  # 构建阶段每秒检查一次请求；其他阶段的当前步骤结束后才会看到。按墙钟时间最多等 15 秒。
  local deadline=$(( SECONDS + 15 ))
  while [ "$SECONDS" -lt "$deadline" ]; do
    kill -0 "$pid" 2>/dev/null || { echo "__CANCEL_OK__:发布已取消，运行中的版本未受影响"; exit 0; }
    current="$(cat -- "$LOCK_DIR/stage" 2>/dev/null || true)"
    if cancel_too_late "$current"; then
      rm -f -- "$LOCK_DIR/cancel"
      echo "__CANCEL_LATE__:发布已开始切换服务，无法取消；本次发布会继续完成，失败时自动回滚"
      exit 3
    fi
    sleep 0.5
  done
  echo "__CANCEL_PENDING__:已请求取消，服务器会在当前步骤（$(cancel_stage_label "$current")）结束后停止；运行中的版本未受影响"
  exit 4
}

case "$CMD" in
  deploy)   if [ "$MODE" = "script" ]; then do_deploy_script; else do_deploy; fi ;;
  rollback) if [ "$MODE" = "script" ]; then do_rollback_cmd_script; else do_rollback_cmd; fi ;;
  cancel)   do_cancel ;;
  *) fail_now "未知子命令: $CMD（支持 deploy / rollback / cancel）" ;;
esac
