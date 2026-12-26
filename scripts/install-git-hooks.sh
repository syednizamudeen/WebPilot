#!/usr/bin/env bash
# Turns on the secret-scanning pre-commit hook for this repository only.
set -euo pipefail
cd "$(dirname "$0")/.."
chmod +x .githooks/pre-commit scripts/*.sh
git config core.hooksPath .githooks
echo "✔ Pre-commit secret check enabled for this repository."
