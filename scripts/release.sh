#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
MSG=''
DRY_RUN=0
WITH_CONFIG=''
SW_FLAGS=''
SERVER_PID=''
MANIFEST=''
SOURCE_HASH=''
STAGE='测试'
cleanup() {
  if [[ -n "$SERVER_PID" ]]; then kill "$SERVER_PID" 2>/dev/null || true; wait "$SERVER_PID" 2>/dev/null || true; fi
  if [[ -n "$SOURCE_HASH" ]]; then rm -f -- "$SOURCE_HASH"; fi
  if [[ -n "$MANIFEST" ]]; then rm -f -- "$MANIFEST"; fi
}
trap cleanup EXIT
stage_error() {
  case "$STAGE" in
    测试|验收) echo "❌ $STAGE 阶段失败：合格清单未通过，禁止发布" >&2 ;;
    线上验证) echo '❌ 线上验证失败：已推送，请检查报告；不会自动回滚。' >&2 ;;
    *) echo "❌ $STAGE 阶段失败，发布已停止。" >&2 ;;
  esac
}
trap stage_error ERR
while [[ $# -gt 0 ]]; do
  case "$1" in
    -m) [[ $# -ge 2 ]] || { echo '❌ -m 需要发布说明' >&2; exit 1; }; MSG="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --with-config) WITH_CONFIG=1; shift ;;
    --no-sw-bump) SW_FLAGS=1; shift ;;
    --help|-h) echo '发布：npm run release -- -m "发布说明" [--dry-run] [--with-config] [--no-sw-bump]'; exit 0 ;;
    *) echo '❌ 未知发布参数' >&2; exit 1 ;;
  esac
done
if [[ -z "$MSG" && "$DRY_RUN" -eq 0 ]]; then echo '❌ 请用 -m 指定发布说明' >&2; exit 1; fi
SOURCE_HASH="$(mktemp "${TMPDIR:-/tmp}/truck-source.XXXXXX")"
node scripts/release-files.mjs fingerprint "$SOURCE_HASH" ${WITH_CONFIG:+--with-config}
# Existing browser tests use port 5173. Reuse it, or start only our own server.
npm test
if ! node --input-type=module -e 'import net from "node:net"; const s=net.connect(5173,"127.0.0.1");s.setTimeout(1000);s.on("connect",()=>{s.destroy();process.exit(0)});s.on("error",()=>process.exit(1));s.on("timeout",()=>process.exit(1));'; then
  PORT=5173 HTTPS=0 node server.mjs >/dev/null 2>&1 &
  SERVER_PID=$!
  node --input-type=module -e 'for(let i=0;i<50;i++){try{const r=await fetch("http://127.0.0.1:5173/index.html");if(r.ok)process.exit(0)}catch{}await new Promise(r=>setTimeout(r,100))}process.exit(1)'
fi
node --input-type=module -e 'import {verifyLocalServer} from "./acceptance/common.mjs"; try { await verifyLocalServer(); } catch(e) { console.error(`❌ ${e.message}`); process.exit(1); }'
npm run test:browser
STAGE='验收'
npm run acceptance
STAGE='同步'
[[ -d site-deploy/.git ]] || { echo '❌ site-deploy 不是独立发布仓库' >&2; exit 1; }
node scripts/release-files.mjs initial ${WITH_CONFIG:+--with-config}
# Check before syncing, otherwise the previous cache name would be overwritten.
NEW_CACHE="$(node scripts/release-files.mjs cache ${SW_FLAGS:+--no-sw-bump})"
node scripts/release-files.mjs scan ${WITH_CONFIG:+--with-config}
node scripts/release-files.mjs verify-source "$SOURCE_HASH" ${WITH_CONFIG:+--with-config}
if [[ "$DRY_RUN" -eq 1 ]]; then
  node scripts/release-files.mjs plan ${WITH_CONFIG:+--with-config}
  exit 0
fi
MANIFEST="$(mktemp "${TMPDIR:-/tmp}/truck-release.XXXXXX")"
node scripts/release-files.mjs verify-source "$SOURCE_HASH" ${WITH_CONFIG:+--with-config}
node scripts/release-files.mjs sync "$MANIFEST" ${WITH_CONFIG:+--with-config}
git -C site-deploy add --pathspec-from-file="$MANIFEST" --pathspec-file-nul
node scripts/release-files.mjs staged "$MANIFEST" "$SOURCE_HASH" ${WITH_CONFIG:+--with-config}
node scripts/release-files.mjs check ${WITH_CONFIG:+--with-config}
STAGE='提交'
[[ "$(git -C site-deploy branch --show-current)" == main ]] || { echo '❌ 发布分支必须是 main' >&2; exit 1; }
if ! git -C site-deploy rev-parse --verify '@{u}' >/dev/null 2>&1; then
  echo '❌ 发布分支没有上游，拒绝推送' >&2; exit 1
fi
[[ -z "$(git -C site-deploy rev-list '@{u}..HEAD')" ]] || { echo '❌ 发布仓库已有未推送提交，请先单独处理' >&2; exit 1; }
git -C site-deploy commit -m "$MSG"
STAGE='推送'
[[ "$(git -C site-deploy branch --show-current)" == main ]] || { echo '❌ 发布分支必须是 main' >&2; exit 1; }
echo '本次刚通过验收，仅此 git push 设置 ACCEPTANCE_SKIP=1，避免钩子重复验收。'
ACCEPTANCE_SKIP=1 git -C site-deploy push
STAGE='线上验证' 
echo '正在等待线上服务缓存更新（最多约 4 分钟）…'
if ! ACCEPT_CACHE="$NEW_CACHE" ACCEPT_MANIFEST="$MANIFEST" node --input-type=module -e '
import fs from "node:fs";
import {createHash} from "node:crypto";
const base=process.env.ACCEPT_URL||"https://wxb3527830-cmyk.github.io/la-truck-map/";
const hash=b=>createHash("sha256").update(b).digest("hex");
const runtime=new Set(["index.html","app.js","core.js","viewport.js","storage.js","style.css","sw.js","manifest.webmanifest","config.js"]);
const files=fs.readFileSync(process.env.ACCEPT_MANIFEST,"utf8").split("\0").filter(f=>runtime.has(f)||/^(vendor|icons|data)\//.test(f));
const expected=new Map(files.map(f=>[f,hash(fs.readFileSync(f))]));
const end=Date.now()+240000;
while(Date.now()<end){
  try{
    const url=f=>{const u=new URL(f,base.endsWith("/")?base:base+"/");u.searchParams.set("accept",String(Date.now()));return u};
    const r=await fetch(url("sw.js"),{signal:AbortSignal.timeout(7000),cache:"no-store"});const text=await r.text();const current=text.match(/\bconst\s+CACHE\s*=\s*[\x27\x22]([^\x27\x22]+)[\x27\x22]/)?.[1];
    if(r.ok&&current===process.env.ACCEPT_CACHE){
      const checks=await Promise.all(files.map(async f=>{const response=await fetch(url(f),{signal:AbortSignal.timeout(7000),cache:"no-store"});return response.ok&&hash(Buffer.from(await response.arrayBuffer()))===expected.get(f)}));
      if(checks.every(Boolean))process.exit(0);
    }
  }catch{}
  await new Promise(r=>setTimeout(r,5000));
}process.exit(1);'; then
  echo '❌ 已推送，但线上新版本等待超时，发布验收未完成！' >&2; exit 1
fi
if ! node acceptance/run.mjs --target live --live-geocode --strict; then
  echo '❌ 已推送，但线上合格清单失败！请立即检查报告；本脚本不会自动回滚。' >&2; exit 1
fi
echo '✅ 发布完成，线上合格清单已通过。'
