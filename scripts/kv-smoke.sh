#!/usr/bin/env bash
# 科普全链路冒烟（真实 TTS + 真实渲染）：生成 → 确认 → 配音 → 渲染 → 下载校验
#
#   BASE_URL=http://localhost:3100 bash scripts/kv-smoke.sh
#
# 注意（Windows/Git Bash）：请求体一律写入 UTF-8 文件后用 --data @file 传，
# 直接 -d '{"topic":"中文"}' 会被终端代码页转成 GBK，服务端按 UTF-8 解出乱码。
set -euo pipefail

BASE_URL=${BASE_URL:-http://localhost:3100}
USER=${USER_ID:-demo-user}
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

JSON='Content-Type: application/json'
AUTH="X-Dev-User-Id: $USER"

echo "== 1/5 生成分镜 =="
cat > "$TMP/topic.json" <<'JSON'
{"topic":"为什么彩虹是弧形的？","duration":30,"audience":"general","style":"tech"}
JSON
SB=$(curl -s -X POST "$BASE_URL/api/knowledge/generate" -H "$JSON" -H "$AUTH" --data @"$TMP/topic.json" \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.storyboardId))")
echo "storyboard=$SB"

echo "== 2/5 通过核验闸口 =="
curl -s -X POST "$BASE_URL/api/knowledge/confirm" -H "$JSON" -H "$AUTH" \
  -d "{\"storyboardId\":\"$SB\",\"confirmedSceneIds\":[]}" > /dev/null
echo "confirmed"

echo "== 3/5 真实配音 =="
printf '{"storyboardId":"%s","voice":"female-warm","speed":1,"subtitle":true,"idempotencyKey":"smoke-%s"}' "$SB" "$(date +%s)" > "$TMP/body.json"
curl -s -X POST "$BASE_URL/api/knowledge/voice" -H "$JSON" -H "$AUTH" --data @"$TMP/body.json" \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s).data;console.log('billed='+j.billedChars+' align='+j.alignmentErrorSec+' mock='+j.mock)})"

echo "== 4/5 提交渲染 =="
JOB=$(curl -s -X POST "$BASE_URL/api/knowledge/render" -H "$JSON" -H "$AUTH" --data @"$TMP/body.json" \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.jobId))")
echo "job=$JOB"

for i in $(seq 1 60); do
  ST=$(curl -s -H "$AUTH" "$BASE_URL/api/knowledge/jobs/$JOB" \
    | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.status))")
  echo "  poll $i: $ST"
  if [ "$ST" = "completed" ] || [ "$ST" = "failed" ]; then break; fi
  sleep 5
done

echo "== 5/5 鉴权下载 =="
for kind in video audio subtitle; do
  code=$(curl -s -o "$TMP/$kind" -w "%{http_code}" -H "$AUTH" \
    "$BASE_URL/api/knowledge/jobs/$JOB/download?kind=$kind")
  echo "  kind=$kind http=$code bytes=$(wc -c < "$TMP/$kind")"
done

echo "完成：job=$JOB"
