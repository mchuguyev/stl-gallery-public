#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")"
echo "Open http://127.0.0.1:4173 in your browser. Press Control-C to stop."
exec python3 server.py "$@"
