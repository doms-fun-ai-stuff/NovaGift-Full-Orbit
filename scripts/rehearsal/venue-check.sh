#!/usr/bin/env bash
# Run only against a fresh local simulator. Never inherit environment credentials.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
if [[ $# -lt 2 || ! "$1" =~ ^[1-9][0-9]{3,4}$ || "$1" -gt 20000 ]]; then
  echo 'usage: bash scripts/rehearsal/venue-check.sh OFFSET {browser|failures|SIZE {burst|staggered} [--single] [--no-reauth]}' >&2
  exit 2
fi
offset=$1
shift
case "$1" in
  browser|failures) [[ $# -eq 1 ]] || exit 2
    script="venue-$1.mjs"
    shift ;;
  12|30|60|61|100|200|500|1000) script=venue.mjs ;;
  *) echo 'Unknown local scenario' >&2; exit 2 ;;
esac
exec env -i HOME="$HOME" USER="$USER" PATH="$PATH" NO_COLOR=1 \
  RIG_PORT_OFFSET="$offset" SIM_SUBMISSION_DELAY_MS=5000 \
  CHECKPOINT_DISABLE=1 npm_config_offline=true \
  NODE_OPTIONS="--require=\"$PWD/scripts/rehearsal/venue-local.cjs\"" \
  node "scripts/rehearsal/$script" "$@"
