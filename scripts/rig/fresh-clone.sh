#!/usr/bin/env bash
# Fresh-tester check: does someone with only the repository get a passing demo?
# Puts a copy of the repository in a new directory under <parent-dir>, installs
# from the lockfile as the README says, then runs the doctor and demo:verify on
# shifted ports so it can run beside an existing rig. Afterwards it removes the
# copy's own database container and volume (the copy itself is kept).
#
#   scripts/rig/fresh-clone.sh <parent-dir> [port-offset]
#       clones the committed HEAD (uncommitted work is not included)
#   scripts/rig/fresh-clone.sh --from-working-tree <parent-dir> [port-offset]
#       copies what git would commit now (tracked files plus untracked files
#       that are not ignored), so the check can run before anything is committed
#
# The port offset defaults to 1000.
set -euo pipefail

from_tree=0
if [ "${1:-}" = "--from-working-tree" ]; then
  from_tree=1
  shift
fi
parent=${1:?usage: scripts/rig/fresh-clone.sh [--from-working-tree] <parent-dir> [port-offset]}
offset=${2:-1000}
if ! [[ "$offset" =~ ^[1-9][0-9]*$ ]]; then
  echo "port offset must be a positive whole number (0 would share the main rig's ports and database)" >&2
  exit 2
fi

source_repo=$(cd "$(dirname "$0")/../.." && pwd)
dest="$parent/novagift-fresh-$(date +%Y%m%d-%H%M%S)"
step() { printf '\n== %s\n' "$*"; }
timed() {
  local name=$1 started=$SECONDS
  shift
  if "$@"; then echo "-- $name took $((SECONDS - started)) s"; else echo "-- $name FAILED after $((SECONDS - started)) s"; return 1; fi
}

mkdir -p "$parent"
if [ $from_tree -eq 1 ]; then
  what="the working tree of $source_repo"
  step "copy $what into $dest"
  mkdir -p "$dest"
  git -C "$source_repo" ls-files -z --cached --others --exclude-standard \
    | rsync -a --from0 --files-from=- --ignore-missing-args \
        --exclude .git --exclude node_modules --exclude .rig --exclude dist --exclude test-results \
        "$source_repo/" "$dest/"
else
  commit=$(git -C "$source_repo" rev-parse HEAD)
  what="commit $commit"
  if [ -n "$(git -C "$source_repo" status --porcelain)" ]; then
    echo "note: uncommitted changes in $source_repo are not part of this check (see --from-working-tree)"
  fi
  step "clone $what into $dest"
  git clone --quiet --no-checkout "$source_repo" "$dest"
  git -C "$dest" checkout --quiet --detach "$commit"
fi
cd "$dest"

export RIG_PORT_OFFSET=$offset
status=0
step "npm ci"
timed "npm ci" npm ci --ignore-scripts --no-audit --no-fund || status=1
if [ $status -eq 0 ]; then
  step "prisma generate"
  timed "prisma generate" npx --no-install prisma generate --schema prisma/schema.prisma || status=1
fi
if [ $status -eq 0 ]; then
  step "Playwright's Chromium (downloads once, about 170 MB)"
  timed "playwright install" npx --no-install playwright install chromium || status=1
fi
if [ $status -eq 0 ]; then
  step "npm run doctor"
  timed "doctor" npm run doctor || status=1
fi
if [ $status -eq 0 ]; then
  step "npm run demo:verify (ports shifted by $offset)"
  timed "demo:verify" npm run demo:verify || status=1
fi

step "remove this copy's database container and volume"
node scripts/rig/down.mjs --db || true
# Another checkout may have its own database at this offset, so remove only what carries this copy's mark.
mine() {
  node --input-type=module -e '
    import { inspectContainer, inspectVolume } from "./scripts/rig/lib/docker.mjs";
    const [kind, name] = process.argv.slice(1);
    const found = kind === "volume" ? inspectVolume(name) : inspectContainer(name);
    process.exit(found?.mine ? 0 : 1);
  ' "$1" "$2"
}
container="novagift-orbit-db-$offset"
if mine container "$container"; then docker rm "$container" >/dev/null; fi
volume="novagift-orbit-pgdata-$offset"
if mine volume "$volume"; then docker volume rm "$volume" >/dev/null; fi

echo
if [ $status -eq 0 ]; then
  echo "FRESH CHECK PASSED for $what ($dest, $SECONDS s in total)"
else
  echo "FRESH CHECK FAILED for $what; logs: $dest/.rig/logs/sim-$offset/ and $dest/test-results/"
fi
exit $status
