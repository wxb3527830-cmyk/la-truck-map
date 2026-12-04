#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
HOOK="$ROOT/site-deploy/.git/hooks/pre-push"
[[ -d "$ROOT/site-deploy/.git/hooks" ]] || { echo '❌ 找不到发布仓库的钩子目录' >&2; exit 1; }
if git -C "$ROOT/site-deploy" config --get core.hooksPath >/dev/null; then
  echo '❌ 仓库设置了自定义 hooksPath，请人工合并钩子；本次未安装。' >&2; exit 1
fi
[[ ! -L "$HOOK" && ! -L "$(dirname "$HOOK")" ]] || { echo '❌ 钩子路径不得是符号链接' >&2; exit 1; }
if [[ -e "$HOOK" ]] && ! grep -q 'TRUCK_ACCEPTANCE_HOOK' "$HOOK"; then
  echo '❌ 已有其他 pre-push 钩子，请先人工合并，未覆盖。' >&2; exit 1
fi
TEMP_HOOK="$(mktemp "$(dirname "$HOOK")/.pre-push.XXXXXX")"
trap 'rm -f -- "$TEMP_HOOK"' EXIT
{
  echo '#!/usr/bin/env bash'
  echo '# TRUCK_ACCEPTANCE_HOOK'
  echo 'set -euo pipefail'
  echo 'export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"'
  echo 'if [[ "${ACCEPTANCE_SKIP:-}" == "1" ]]; then echo "⚠ 已显式跳过合格清单推送门禁" >&2; exit 0; fi'
  printf 'cd %q\n' "$ROOT"
  echo 'if ! npm run acceptance; then echo "❌ 合格清单未通过，禁止发布" >&2; exit 1; fi'
} > "$TEMP_HOOK"
chmod +x "$TEMP_HOOK"
mv -f -- "$TEMP_HOOK" "$HOOK"
echo '✅ 已安装发布仓库 pre-push 钩子。钩子不随 Git 保存；换机器后须重新安装。'
