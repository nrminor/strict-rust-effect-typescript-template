#!/usr/bin/env bash
#MISE description="Review changes through the decision proxy, or preview with --dry-run"
set -euo pipefail

case ${1:-} in
--dry-run | --help) exec node tools/traits/cli.ts "$@" ;;
esac

: "${TRAITS_PROXY_SESSION:?Run mise run traits:proxy and set TRAITS_PROXY_SESSION}"
exec node_modules/.bin/varlock proxy run --session "$TRAITS_PROXY_SESSION" --inject vars -- \
  node --use-env-proxy tools/traits/cli.ts "$@"
