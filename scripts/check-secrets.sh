#!/usr/bin/env bash
# Blocks a commit if it would publish a secret. Runs automatically as a git
# pre-commit hook (see scripts/install-git-hooks.sh); you can also run it by hand.
#
# Checks:
#  1. No .env / key files are staged.
#  2. No value from your real .env files appears in any staged file.
#  3. No common secret patterns (private keys, provider tokens) are staged.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
fail=0

staged="$(git diff --cached --name-only --diff-filter=ACMR)"
# Capture the staged diff once. (Piping git into "grep -q" under pipefail can
# report a false "no match" when grep exits early, so never do that.)
diff_file="$(mktemp)"
trap 'rm -f "$diff_file"' EXIT
git diff --cached -U0 >"$diff_file"
[[ -z "$staged" ]] && { echo "check-secrets: nothing staged."; exit 0; }

# 1. Forbidden file names
while IFS= read -r f; do
  case "$f" in
    *.env.example) ;;
    .env|*/.env|.env.*|*/.env.*|*.pem|*.key|*.p12|secrets/*)
      echo "✘ Refusing to commit secret file: $f"; fail=1 ;;
  esac
done <<<"$staged"

# 2. Real secret values from local env files
for envfile in .env twenty/.env; do
  [[ -f "$envfile" ]] || continue
  while IFS= read -r line; do
    [[ "$line" =~ ^([A-Z0-9_]+)=(.+)$ ]] || continue
    name="${BASH_REMATCH[1]}"
    value="${BASH_REMATCH[2]}"
    # Only secret-like keys; URLs such as SERVER_URL=http://localhost:3000 are not secrets.
    [[ "$name" =~ (PASSWORD|PASS|SECRET|KEY|TOKEN) ]] || continue
    value="${value%\"}"; value="${value#\"}"
    (( ${#value} >= 16 )) || continue
    if grep -F -q -- "$value" "$diff_file"; then
      key="$name"
      echo "✘ The value of $key from $envfile appears in staged changes."
      fail=1
    fi
  done <"$envfile"
done

# 3. Generic patterns
patterns='-----BEGIN [A-Z ]*PRIVATE KEY-----|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|ghp_[A-Za-z0-9]{30,}'
if grep -E -q -- "$patterns" "$diff_file"; then
  echo "✘ A private key or provider token pattern appears in staged changes:"
  grep -E -n -- "$patterns" "$diff_file" | head -5 | sed 's/\(.\{12\}\).*/\1… (truncated)/'
  fail=1
fi

if (( fail )); then
  echo "Commit blocked. Remove the secret, then 'git add' again."
  exit 1
fi
echo "✔ check-secrets: no secrets found in staged changes."
