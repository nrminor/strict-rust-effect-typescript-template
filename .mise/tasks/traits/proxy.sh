#!/usr/bin/env bash
#MISE description="Start the review proxy; add --with-generation for Traits MCP"
#MISE interactive=true
set -euo pipefail

paths=(--path tools/traits/.env.schema)
if [[ $# == 1 && $1 == --with-generation ]]; then
  paths+=(--path .env.schema)
elif [[ $# != 0 ]]; then
  echo 'Usage: mise run traits:proxy [-- --with-generation]' >&2
  exit 2
fi

exec node_modules/.bin/varlock proxy start "${paths[@]}"
