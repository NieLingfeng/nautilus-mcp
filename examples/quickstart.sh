#!/usr/bin/env bash
# 最小启动：MCP + HTTP + 面板
set -euo pipefail
ROOT="${NAUTILUS_ROOT:-$HOME/.nautilus}"
DB="$ROOT/nautilus.db"
TOKEN="${NAUTILUS_TOKEN:-}"
PORT="${NAUTILUS_PORT:-8787}"

mkdir -p "$ROOT"
echo "[1/3] MCP stdio server:"
node "$(dirname "$0")/../bin/nautilus-mcp.js" --root "$ROOT" --db "$DB" <<'JSON' | head -1
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}
JSON
echo "[2/3] HTTP + panel:"
if [ -n "$TOKEN" ]; then
  node "$(dirname "$0")/../bin/nautilus-http.js" --db "$DB" --port "$PORT" --token "$TOKEN" &
else
  node "$(dirname "$0")/../bin/nautilus-http.js" --db "$DB" --port "$PORT" &
fi
sleep 1
echo "   http://127.0.0.1:$PORT/"
echo "[3/3] MCP client config:"
node "$(dirname "$0")/../bin/nautilus-config.js" --root "$ROOT"
