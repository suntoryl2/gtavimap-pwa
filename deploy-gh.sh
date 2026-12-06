#!/usr/bin/env bash
# 同步部署到 GitHub Pages
# 用法：./deploy-gh.sh "提交说明"

set -euo pipefail
MSG="${1:-update $(date +%Y-%m-%d\ %H:%M)}"
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE"

# 改了静态资源必须重建预缓存清单，否则新文件不会进 shell cache
python3 tools/gen_precache.py >/dev/null 2>&1 || true

git add -A
if git diff --cached --quiet; then
  echo "无改动，跳过提交"
else
  git commit -q -m "$MSG"
  git push
  echo "已推送：$(git log --oneline -1)"
fi

echo "Pages: https://suntoryl2.github.io/gtavimap-pwa/"
