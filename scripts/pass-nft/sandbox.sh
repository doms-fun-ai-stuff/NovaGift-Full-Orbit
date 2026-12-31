#!/usr/bin/env bash
# The sandbox that every process of a keepsake NFT run lives in: the rig's servers, the stand-in ledger, the proofs
# and the browser. outside.mjs starts it (README); it speaks to nothing and needs no rights.
#   bash scripts/pass-nft/sandbox.sh <command> [args...]
# Inside there is
#   no network device but a loopback of its own: no address of this machine or beyond it can be reached;
#   no file of this machine but the system's programs (/usr), node, the browser, this checkout and nine entries of
#     /etc (accounts' names, name lookup, the loader's cache, the time zone, fonts, certificates), all read-only;
#   nothing writable but this checkout's three result folders and a private /tmp that ends with the run;
#   for the setup's steps and the Testnet journey only, one private folder from outside this checkout: the chain
#     tool's state, which holds the pilot's two disposable keys (PASS_NFT_STATE_HOME below);
#   no Docker socket, no other project, no home folder, no settings of the shell that started it;
#   a process tree of its own, which the kernel ends as a whole when this script's process ends.
# The database's port comes in through one socket file in .rig (record.mjs), opened by outside.mjs.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")/../.."
ROOT=$PWD
stop() { echo "$1" >&2; exit 1; }
[[ $(git branch --show-current) = experiment/novapass-after-hours-nft && -z $(git remote) ]] || stop "Use the isolated keepsake NFT checkout"
[[ $# -gt 0 ]] || stop "Usage: node scripts/pass-nft/outside.mjs run <proof> (README)"

# Which folders of the machine are shown inside is decided here, not by a setting of the shell that started this.
home=$(getent passwd "$(id -u)" | cut -d: -f6)
NODE_HOME=$(dirname "$(dirname "$(readlink -f "$(command -v node)")")")
MODULES=$(readlink -f node_modules)
BROWSERS=$(readlink -f "$home/.cache/ms-playwright")
[[ $NODE_HOME = "$home"/.nvm/versions/node/v* ]] || stop "node is not the one under .nvm in the home folder. Nothing is started."
[[ $MODULES = "$ROOT"/node_modules || $MODULES = /dev/shm/ngpass-nft/node_modules ]] || stop "node_modules is neither this checkout's own folder nor this pilot's private copy in memory. Nothing is started."
[[ -d $MODULES/@prisma/client && -d $MODULES/.prisma/client && -d $MODULES/.vite-temp ]] || stop "node_modules is missing or incomplete. It is a private copy in memory, linked in by the lead's script: ask for that. Nothing is installed here."
[[ -d $BROWSERS ]] || stop "Playwright's browsers are not on this machine, and nothing here downloads them"

# Bubblewrap would follow a link out of this checkout and make its target writable, so each of these is a folder of
# this checkout itself, and the two files that the run may read but never change are plain files.
for folder in .rig test-results test-results/pass-nft public public/pass-nft; do
  [[ ! -L $folder && ( ! -e $folder || -d $folder ) ]] || stop "$folder is a link or no folder. Nothing is started."
done
umask 077
mkdir -p .rig test-results/pass-nft public/pass-nft
RECORD=$ROOT/.rig/pass-nft-rig-7850.json
SETTINGS=$ROOT/.rig/sim-7850.env
for file in "$RECORD" "$SETTINGS"; do
  [[ -f $file && ! -L $file ]] || stop "${file#"$ROOT"/} is missing or a link: outside.mjs writes it. Nothing is started."
done
etc=()
for entry in passwd group hosts nsswitch.conf ld.so.cache localtime fonts alternatives ssl; do
  [[ -e /etc/$entry ]] && etc+=(--ro-bind "/etc/$entry" "/etc/$entry")
done
scratch=()
if [[ -n ${PASS_NFT_SCRATCH_DB:-} ]]; then
  [[ $PASS_NFT_SCRATCH_DB =~ ^nft_migration_[0-9a-f]{32}$ ]] || stop "The scratch database's name is not one that outside.mjs makes"
  scratch=(--setenv PASS_NFT_SCRATCH_DB "$PASS_NFT_SCRATCH_DB")
fi
# The folder that holds the chain tool's state directory, keys included. Only setup-contact.mjs and the Testnet journey
# name one. It is a real folder of this user's own, closed to everybody else, named by its whole real path, and no
# part of this checkout. A run that only reads it (PASS_NFT_STATE_READONLY=1) cannot change a file in it.
state=()
if [[ -n ${PASS_NFT_STATE_HOME:-} ]]; then
  [[ $PASS_NFT_STATE_HOME = /* && ! -L $PASS_NFT_STATE_HOME && -d $PASS_NFT_STATE_HOME ]] || stop "The state folder is missing, a link or no folder. Nothing is started."
  [[ $(readlink -f -- "$PASS_NFT_STATE_HOME") = "$PASS_NFT_STATE_HOME" ]] || stop "The state folder is not named by its whole real path. Nothing is started."
  [[ $(stat -c '%u %a' -- "$PASS_NFT_STATE_HOME") = "$(id -u) 700" ]] || stop "The state folder is not this user's own with mode 700. Nothing is started."
  [[ $PASS_NFT_STATE_HOME/ != "$ROOT"/* ]] || stop "The state folder lies in this checkout. Nothing is started."
  case ${PASS_NFT_STATE_READONLY:-} in
    1) state=(--ro-bind "$PASS_NFT_STATE_HOME" /run/pass-nft-state) ;;
    '') state=(--bind "$PASS_NFT_STATE_HOME" /run/pass-nft-state) ;;
    *) stop "PASS_NFT_STATE_READONLY is 1 or not set. Nothing is started." ;;
  esac
elif [[ -n ${PASS_NFT_STATE_READONLY:-} ]]; then
  stop "PASS_NFT_STATE_READONLY is set and no state folder is named. Nothing is started."
fi

# Order matters: a later line covers an earlier one. The last line makes the bare root read-only as well, so a write
# anywhere but the three folders and /tmp is refused, not lost.
exec bwrap --die-with-parent --new-session --unshare-net --unshare-pid --unshare-ipc --unshare-uts \
  --clearenv --setenv PATH "$NODE_HOME/bin:/usr/bin:/bin" --setenv HOME /tmp/home --setenv LANG C.UTF-8 \
  --setenv PASS_NFT_SANDBOX 1 --setenv PLAYWRIGHT_BROWSERS_PATH "$BROWSERS" "${scratch[@]}" \
  --setenv NOVAGIFT_PASS_NFT 1 --setenv RIG_MODE sim --setenv RIG_PORT_OFFSET 7850 --setenv RIG_LOOPBACK_ONLY 1 \
  --setenv TICKET_EVENTS 1 --setenv VITE_TICKET_EVENTS true --setenv PASS_NFT 1 \
  --setenv CHECKPOINT_DISABLE 1 --setenv PRISMA_HIDE_UPDATE_MESSAGE 1 --setenv PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD 1 \
  --setenv npm_config_offline true --setenv npm_config_update_notifier false \
  --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 --symlink usr/sbin /sbin \
  "${etc[@]}" --dev /dev --proc /proc --tmpfs /tmp --dir /tmp/home --dir /run --tmpfs /dev/shm \
  --ro-bind "$NODE_HOME" "$NODE_HOME" --ro-bind "$BROWSERS" "$BROWSERS" \
  --ro-bind "$MODULES" "$MODULES" --tmpfs "$MODULES/.vite-temp" \
  --ro-bind "$ROOT" "$ROOT" \
  --bind "$ROOT/.rig" "$ROOT/.rig" --bind "$ROOT/test-results/pass-nft" "$ROOT/test-results/pass-nft" \
  --bind "$ROOT/public/pass-nft" "$ROOT/public/pass-nft" \
  --ro-bind "$RECORD" "$RECORD" --ro-bind "$SETTINGS" "$SETTINGS" "${state[@]}" \
  --remount-ro / --chdir "$ROOT" -- "$@"
