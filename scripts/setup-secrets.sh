#!/usr/bin/env bash
# Creates the private secret files from their templates:
#   .env         (WebPilot)  from .env.example        — every "generate" value gets a random secret
#   twenty/.env  (Twenty)    from twenty/.env.example — the two "replace_me" values get random secrets
# Never prints secrets to the screen. Safe to re-run: existing files are never overwritten.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
umask 077

# ---- Twenty CRM ----
TWENTY_EXAMPLE="$ROOT/twenty/.env.example"
TWENTY_TARGET="$ROOT/twenty/.env"
if [[ -f "$TWENTY_TARGET" ]]; then
  echo "✔ $TWENTY_TARGET already exists — leaving it untouched."
elif [[ -f "$TWENTY_EXAMPLE" ]]; then
  ttmp="$(mktemp)"
  sed -e "s|^PG_DATABASE_PASSWORD=.*|PG_DATABASE_PASSWORD=$(openssl rand -hex 32)|" \
      -e "s|^ENCRYPTION_KEY=.*|ENCRYPTION_KEY=$(openssl rand -base64 32)|" \
      "$TWENTY_EXAMPLE" >"$ttmp"
  mv "$ttmp" "$TWENTY_TARGET"
  chmod 600 "$TWENTY_TARGET"
  echo "✔ Created $TWENTY_TARGET (readable only by you)."
  echo "  Back up this file in your password manager: without ENCRYPTION_KEY, Twenty's data cannot be decrypted."
fi

# ---- WebPilot ----
EXAMPLE="$ROOT/.env.example"
TARGET="$ROOT/.env"

if [[ -f "$TARGET" ]]; then
  echo "✔ $TARGET already exists — leaving it untouched."
  exit 0
fi

tmp="$(mktemp)"
pg_password=""

while IFS= read -r line || [[ -n "$line" ]]; do
  if [[ "$line" =~ ^([A-Z0-9_]+)=generate$ ]]; then
    key="${BASH_REMATCH[1]}"
    value="$(openssl rand -hex 32)"
    [[ "$key" == "POSTGRES_PASSWORD" ]] && pg_password="$value"
    printf '%s=%s\n' "$key" "$value" >>"$tmp"
  else
    printf '%s\n' "$line" >>"$tmp"
  fi
done <"$EXAMPLE"

# Put the generated database password into DATABASE_URL.
sed -i '' "s|POSTGRES_PASSWORD@|${pg_password}@|" "$tmp"

mv "$tmp" "$TARGET"
chmod 600 "$TARGET"
echo "✔ Created $TARGET (readable only by you)."
echo "  Your dashboard password is the OPERATOR_PASSWORD line in that file."
echo "  View it with:  grep OPERATOR_PASSWORD \"$TARGET\""
