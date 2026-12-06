#!/usr/bin/env bash
# 本地静态服务器：默认 8080 端口。
# Service Worker 需要安全上下文：localhost / 127.0.0.1 可用；局域网 IP 走 http 会被浏览器拒绝，
# 手机调试请用 https 隧道（cloudflared / ngrok）或直接部署到 Pages。
set -euo pipefail
PORT="${1:-8080}"
cd "$(dirname "$0")"
echo "→ http://localhost:${PORT}/"
exec python3 -m http.server "$PORT" --bind 0.0.0.0
