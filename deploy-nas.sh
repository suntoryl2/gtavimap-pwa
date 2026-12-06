#!/usr/bin/env bash
# 部署 / 更新到 Synology NAS（Web Station，80/443 由 DSM 自带的 nginx 托管）
#
# 用法：
#   ./deploy-nas.sh                 # 默认用下面的 NAS_HOST / NAS_PATH
#   NAS_HOST=192.168.3.251 ./deploy-nas.sh
#
# 前提：本机已起一个能被 NAS 访问的静态服务（默认 8080），或者直接把本机当源站。
# 原理：NAS 侧用 wget 从本机拉包，避免 sftp 子系统不可用 / 免密未配置的问题。

set -euo pipefail

NAS_HOST="${NAS_HOST:-192.168.3.251}"
NAS_USER="${NAS_USER:-admin}"
NAS_PORT="${NAS_PORT:-22}"

# 优先用 ~/.ssh/config 里名为 nas 的别名；没有就拼 user@host
if ssh -G nas >/dev/null 2>&1 && [ "$(ssh -G nas 2>/dev/null | awk '/^hostname /{print $2}')" = "$NAS_HOST" ]; then
  nas_exec() { ssh nas "$@"; }
else
  nas_exec() { ssh -p "$NAS_PORT" "$NAS_USER@$NAS_HOST" "$@"; }
fi
export -f nas_exec 2>/dev/null || true
NAS_PATH="${NAS_PATH:-/volume1/web/gtavi}"
SRC="${SRC:-http://$(ipconfig getifaddr en0 2>/dev/null || echo 127.0.0.1):8080}"
DIST_PORT="${DIST_PORT:-8081}"
HERE="$(cd "$(dirname "$0")" && pwd)"
TARBALL="gtavimap-site.tgz"

echo "==> [1/5] 打包（排除 tools / 原始备份 / 55MB glb）"
cd "$HERE"
tar --exclude='./tools' --exclude='./index.html.orig' --exclude='./pwa-boot.html' \
    --exclude='.DS_Store' --exclude='./tiles/native-3d-v3/geometry.glb' \
    --exclude='./deploy-nas.sh' \
    -czf "../$TARBALL" .
ls -lh "../$TARBALL"

echo "==> [2/5] 启动分发服务 :$DIST_PORT"
cd ..
lsof -ti:"$DIST_PORT" | xargs kill -9 2>/dev/null || true
nohup python3 -m http.server "$DIST_PORT" --bind 0.0.0.0 >/tmp/nas-dist.log 2>&1 &
DIST_PID=$!
cleanup() { kill -9 "$DIST_PID" 2>/dev/null || true; rm -f "$HERE/../$TARBALL"; }
trap cleanup EXIT
trap 'cleanup; exit 130' INT TERM
sleep 2

echo "==> [3/5] NAS 拉取并解包到 $NAS_PATH"
nas_exec "set -e
  mkdir -p '$NAS_PATH'
  cd '$NAS_PATH'
  wget -q -O site.tgz 'http://$(ipconfig getifaddr en0):$DIST_PORT/$TARBALL'
  tar -xzf site.tgz && rm -f site.tgz
  mkdir -p '$NAS_PATH/tiles/native-3d-v3'
"

echo "==> [4/5] 补齐 3D 几何（55MB，不打包只直传）"
nas_exec "cd '$NAS_PATH/tiles/native-3d-v3' && [ -s geometry.glb ] || wget -q -O geometry.glb '$(echo "$SRC" | sed 's/:8080/:8080/')/tiles/native-3d-v3/geometry.glb'"
nas_exec "cd '$NAS_PATH/tiles/native-3d-v3' && for f in day.json night.json; do wget -q -O \$f '$SRC/tiles/native-3d-v3/'\$f; done"

echo "==> [4.5/5] 统一读权限（Web Station 的 http 用户需要 o+rX）"
nas_exec "chmod -R a+rX '$NAS_PATH'"
nas_exec "cd '$NAS_PATH' && for u in / /index.html /manifest.json /sw.js /pwa-sections.js /icons/icon-192.png /assets/index-DjspRDzV.js /tiles/native-3d-v3/geometry.glb /locales/zh-Hans.json; do printf '%-44s %s\n' \"\$u\" \"\$(curl -s -o /dev/null -w '%{http_code} %{size_download}' http://127.0.0.1/gtavi\$u)\"; done"

echo
echo "完成。访问："
echo "  HTTP  http://$NAS_HOST/gtavi/          （可浏览，PWA 不生效）"
echo "  HTTPS https://$NAS_HOST/gtavi/         （PWA 生效，首次需信任自签跳转）"
echo "  HTTPS https://rwj-220.direct.quickconnect.to/gtavi/   （证书有效，需内网解析）"
